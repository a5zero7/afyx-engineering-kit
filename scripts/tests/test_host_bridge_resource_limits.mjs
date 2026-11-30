import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const HOST_BRIDGE = join(REPO_ROOT, 'scripts', 'afyx-host-bridge.mjs');

function startBridge(installRoot, projectRoot) {
  const child = spawn(process.execPath, [
    HOST_BRIDGE, 'serve', '--mcp',
    '--install-root', installRoot,
    '--project-root', projectRoot,
  ], {
    cwd: projectRoot,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });

  const responses = [];
  let buf = '';
  const waiters = [];
  child.stdout.on('data', (chunk) => {
    buf += chunk.toString('utf8');
    let nl;
    while ((nl = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      responses.push(msg);
      while (waiters.length) {
        const w = waiters.shift();
        w();
      }
    }
  });

  const waitForCount = (count, timeoutMs = 5000) => new Promise((resolveWait, rejectWait) => {
    if (responses.length >= count) return resolveWait();
    const timer = setTimeout(() => rejectWait(new Error(`Timed out waiting for ${count} responses (got ${responses.length})`)), timeoutMs);
    const check = () => {
      if (responses.length >= count) {
        clearTimeout(timer);
        resolveWait();
      } else {
        waiters.push(check);
      }
    };
    waiters.push(check);
  });

  return { child, responses, waitForCount };
}

test('HB-01/02/03: incremental stdin framing rejects oversized unterminated frame, handles chunked UTF-8, and recovers', async () => {
  const root = mkdtempSync(join(tmpdir(), 'afyx-hb-limits-'));
  try {
    const installRoot = join(root, 'install');
    const projectRoot = join(root, 'project');
    mkdirSync(installRoot, { recursive: true });
    mkdirSync(projectRoot, { recursive: true });
    const bridge = startBridge(installRoot, projectRoot);

    try {
      // HB-03: Split a multibyte UTF-8 JSON-RPC request across two chunks
      const initReq = Buffer.from(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { clientInfo: { name: 'uji-\u2713-\u{1F680}' } } })}\n`, 'utf8');
      const splitAt = initReq.indexOf(0xe2) + 1; // split inside 3-byte UTF-8 sequence
      bridge.child.stdin.write(initReq.subarray(0, splitAt));
      bridge.child.stdin.write(initReq.subarray(splitAt));
      await bridge.waitForCount(1);
      assert.equal(bridge.responses[0].id, 1);
      assert.ok(bridge.responses[0].result);

      // HB-02: Send >2 MiB without newline -> must reject immediately before newline arrives
      const oversizedChunk = Buffer.alloc(2 * 1024 * 1024 + 64, 0x61); // 'a'
      bridge.child.stdin.write(oversizedChunk);
      await bridge.waitForCount(2);
      assert.equal(bridge.responses[1].error.code, -32600);
      assert.match(bridge.responses[1].error.message, /REQUEST_TOO_LARGE/);

      // Finish the discarded oversized line with '\n', then send a valid request to prove recovery
      bridge.child.stdin.write('\n');
      bridge.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' })}\n`);
      await bridge.waitForCount(3);
      assert.equal(bridge.responses[2].id, 2);
      assert.ok(Array.isArray(bridge.responses[2].result.tools));
    } finally {
      bridge.child.stdin.end();
      await new Promise((r) => bridge.child.once('close', r));
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('HB-04/05/06: bounded request queue handles burst within capacity and rejects queue overflow', async () => {
  const { PassThrough } = await import('node:stream');
  const { serveHostMcpBridge } = await import('../afyx-host-bridge.mjs');
  const root = mkdtempSync(join(tmpdir(), 'afyx-hb-queue-'));
  try {
    const installRoot = join(root, 'install');
    const projectRoot = join(root, 'project');
    mkdirSync(installRoot, { recursive: true });
    mkdirSync(projectRoot, { recursive: true });

    const input = new PassThrough();
    const output = new PassThrough();
    const responses = [];
    let buf = '';
    const waiters = [];
    output.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      let nl;
      while ((nl = buf.indexOf('\n')) !== -1) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        responses.push(JSON.parse(line));
        for (const w of waiters.splice(0)) w();
      }
    });
    const waitForCount = (count, timeoutMs = 5000) => new Promise((resolveWait, rejectWait) => {
      if (responses.length >= count) return resolveWait();
      const timer = setTimeout(() => rejectWait(new Error(`Timed out waiting for ${count} responses (got ${responses.length})`)), timeoutMs);
      const check = () => {
        if (responses.length >= count) { clearTimeout(timer); resolveWait(); }
        else waiters.push(check);
      };
      waiters.push(check);
    });

    writeFileSync(join(projectRoot, 'a.md'), '# hello\n');
    const bridge = serveHostMcpBridge({
      installRoot,
      projectRoot,
      input,
      output,
      exitOnShutdown: false,
      trustedCapabilities: {
        document: { enabled: true },
      },
    });

    try {
      // Send 24 requests back-to-back: 4 active + 16 queued = 20 admitted, 4 overflow with SERVER_BUSY (-32001)
      let payload = '';
      for (let i = 1; i <= 24; i += 1) {
        payload += `${JSON.stringify({ jsonrpc: '2.0', id: i, method: 'tools/call', params: { name: 'afyx_document', arguments: { action: 'convert', path: 'missing.md' } } })}\n`;
      }
      input.write(payload);
      await waitForCount(24, 5000);
      const busy = responses.filter((r) => r.error?.code === -32001);
      assert.ok(busy.length >= 1, `expected queue overflow SERVER_BUSY responses, got ${JSON.stringify(responses.map((r) => r.error?.code || 'ok'))}`);
      const ids = new Set(responses.map((r) => r.id));
      assert.equal(ids.size, 24, 'all 24 request IDs must receive responses');
    } finally {
      bridge.close();
      input.end();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
