import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { createInterface } from 'node:readline';
import { mkdtempSync, writeFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { FIRST_REPLY_TIMEOUT_MS, findChromeBinary } from '../afyx-browser-devtools.mjs';
import { HOST_BRIDGE_FILES, installHostBridge, uninstallHostBridge } from '../afyx-host-bridge-lifecycle.mjs';

async function client(entry, args) {
  const child = spawn(process.execPath, [entry, 'serve', '--mcp', ...args], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  const waiting = new Map(); let id = 0, diagnostics = '';
  child.stderr.on('data', (chunk) => { diagnostics = (diagnostics + chunk).slice(-4000); });
  createInterface({ input: child.stdout }).on('line', (line) => {
    const value = JSON.parse(line); const item = waiting.get(value.id);
    if (item) { clearTimeout(item.timer); waiting.delete(value.id); item.resolve(value); }
  });
  return {
    rpc(method, params, limitMs = 8000) { return new Promise((resolve, reject) => {
      const requestId = ++id;
      const request = [method, params?.name, params?.arguments?.action ?? params?.arguments?.task?.taskType, params?.arguments?.detail].filter(Boolean).join(' ');
      const timer = setTimeout(() => { waiting.delete(requestId); reject(new Error(`MCP timeout after ${limitMs} ms: ${request} (request ${requestId}): ${diagnostics}`)); }, limitMs);
      waiting.set(requestId, { resolve, timer });
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: requestId, method, params })}\n`);
    }); },
    async close() {
      child.stdin.end();
      if (child.exitCode !== null) return;
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => { child.kill(); reject(new Error('MCP cleanup timeout')); }, 8000);
        child.once('exit', (code) => { clearTimeout(timer); code === 0 ? resolve() : reject(new Error(`MCP exit ${code}: ${diagnostics}`)); });
      });
    },
  };
}

test('installed bridge preserves workflow and lazily exposes only host-authorized document tools', async () => {
  const root = mkdtempSync(join(tmpdir(), 'afyx-installed-optional-'));
  const runtimeRoot = join(root, 'runtime'); let active;
  try {
    const installed = installHostBridge({ sourceRoot: resolve('scripts'), runtimeRoot, sourceRevision: 'mb18-fixture' });
    assert.equal(installed.status, 'READY');
    writeFileSync(join(root, 'facts.json'), '{"name":"installed-conversion-proof"}');
    active = await client(installed.entry, ['--project-root', root]);
    const base = await active.rpc('tools/list', {});
    assert.deepEqual(base.result.tools.map((tool) => tool.name), ['afyx_workflow', 'afyx_capabilities']);
    const denied = await active.rpc('tools/call', { name: 'afyx_document', arguments: { action: 'convert_document', path: 'facts.json', enabled: true } });
    assert.equal(denied.result.isError, true);
    await active.close(); active = undefined;
    active = await client(installed.entry, ['--project-root', root, '--capabilities', 'document']);
    const enabled = await active.rpc('tools/list', {});
    assert.deepEqual(enabled.result.tools.map((tool) => tool.name), ['afyx_workflow', 'afyx_capabilities', 'afyx_document']);
    const discovery = await active.rpc('tools/call', { name: 'afyx_capabilities', arguments: { intent: 'source-code' } });
    assert.deepEqual(discovery.result.structuredContent.capabilities, []);
    const converted = await active.rpc('tools/call', { name: 'afyx_document', arguments: { action: 'convert_document', path: 'facts.json' } });
    assert.equal(converted.result.structuredContent.status, 'SUCCEEDED');
    assert.match(converted.result.structuredContent.markdown, /installed-conversion-proof/);
    assert.equal(converted.result.structuredContent.contentTrust, 'untrusted-data');
    await active.close(); active = undefined;
    assert.equal(uninstallHostBridge(runtimeRoot).status, 'NOT_INSTALLED');
  } finally { if (active) await active.close(); rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); }
});

test('installed MCP executable starts through an ancestor alias instead of silently importing as a library', () => {
  const root = mkdtempSync(join(tmpdir(), 'afyx-mcp-entry-alias-'));
  try {
    const runtimeRoot = join(root, 'runtime');
    installHostBridge({ sourceRoot: resolve('scripts'), runtimeRoot, sourceRevision: 'alias-fixture' });
    symlinkSync(runtimeRoot, join(root, 'alias'), process.platform === 'win32' ? 'junction' : 'dir');
    const messages = [{ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} },
      { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }];
    const result = spawnSync(process.execPath, [join(root, 'alias', 'current', 'afyx-host-bridge.mjs'), 'serve', '--mcp', '--project-root', root],
      { encoding: 'utf8', input: messages.map((message) => JSON.stringify(message)).join('\n') + '\n', timeout: 5000, windowsHide: true });
    assert.equal(result.status, 0, result.stderr);
    const responses = result.stdout.trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
    assert.deepEqual(responses.map((message) => message.id), [1, 2]);
    assert.equal(responses[1].result.tools[0].name, 'afyx_workflow');
  } finally { rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); }
});

test('installed bridge delivers UI assurance for every provider and inspects a page it opened', { timeout: 120_000 }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'afyx-installed-ui-'));
  const runtimeRoot = join(root, 'runtime'); let active, server;
  const page = '<!doctype html><html lang="en"><head><title>t</title></head><body><button></button></body></html>';
  try {
    const installed = installHostBridge({ sourceRoot: resolve('scripts'), runtimeRoot, sourceRevision: 'aua-fixture' });
    // Every staged library must resolve its imports from the installed layout, not only from the checkout.
    for (const file of HOST_BRIDGE_FILES.filter((name) => name.endsWith('.mjs') && !name.endsWith('-worker.mjs'))) {
      await import(pathToFileURL(join(runtimeRoot, 'current', file)).href);
    }
    writeFileSync(join(root, 'page.html'), page);
    const task = { taskType: 'ui-review', payload: { paths: ['page.html'] } };
    for (const provider of ['antigravity', 'codex', 'claude']) {
      active = await client(installed.entry, ['--install-root', root, '--project-root', root, '--provider', provider, '--authorize', 'afyx-security-auditor']);
      for (const detail of ['full', 'compact']) {
        const { result } = await active.rpc('tools/call', { name: 'afyx_workflow', arguments: { task, detail } });
        const report = result.structuredContent.results.find((item) => item.componentId === 'afyx-security-auditor');
        assert.equal(report?.output?.findings?.[0]?.ruleId, 'UI-NAME-01', `${provider} ${detail}: ${JSON.stringify(result).slice(0, 600)}`);
      }
      await active.close(); active = undefined;
    }
    if (!findChromeBinary()) { t.diagnostic('inspectUi over MCP NOT TESTED: compatible Chrome unavailable'); return; }
    server = createServer((request, response) => { response.setHeader('content-type', 'text/html'); response.end(page); });
    await new Promise((done) => server.listen(0, '127.0.0.1', done));
    const origin = `http://127.0.0.1:${server.address().port}`;
    active = await client(installed.entry, ['--project-root', root, '--capabilities', 'browser', '--browser-origins', origin]);
    // AFYX gives a browser 25 s to start and then says why it did not. Wait longer than that, or a busy machine hides the reason.
    const browser = (args) => active.rpc('tools/call', { name: 'afyx_browser', arguments: args }, FIRST_REPLY_TIMEOUT_MS + 15_000);
    const opened = await browser({ action: 'navigate', url: `${origin}/` });
    assert.ok(opened.result && !opened.result.isError, JSON.stringify(opened).slice(0, 1500));
    const inspected = await browser({ action: 'inspectUi' });
    assert.equal(inspected.result.structuredContent?.checks?.names.issues[0].code, 'NAME_MISSING', JSON.stringify(inspected).slice(0, 600));
    await browser({ action: 'close' });
  } finally {
    if (active) await active.close();
    if (server) await new Promise((done) => server.close(done));
    rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  }
});
