// Copyright (c) 2026 Afyx
import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { PassThrough, Writable } from 'node:stream';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, parse } from 'node:path';
import test from 'node:test';

import { resolveMcpProjectRoot, serveHostMcpBridge } from '../afyx-host-bridge.mjs';

test('host bridge refuses unscoped client and environment roots, not only cwd', (t) => {
  const project = mkdtempSync(join(realpathSync.native(tmpdir()), 'afyx-root-scope-'));
  t.after(() => rmSync(project, { recursive: true, force: true }));
  const driveRoot = parse(homedir()).root;
  const unscoped = [homedir(), driveRoot, dirname(homedir()), tmpdir()];

  for (const root of unscoped) {
    assert.throws(() => resolveMcpProjectRoot({ clientRoot: root, cwd: driveRoot }), /PROJECT_CONTEXT_REQUIRED/, `client root ${root}`);
    assert.throws(() => resolveMcpProjectRoot({ envProjectRoot: root, cwd: driveRoot }), /PROJECT_CONTEXT_REQUIRED/, `env root ${root}`);
    // An unscoped client root falls through to the next scoped candidate.
    assert.equal(resolveMcpProjectRoot({ clientRoot: root, cwd: project }), project, `fallback after ${root}`);
  }

  assert.equal(resolveMcpProjectRoot({ clientRoot: project, cwd: driveRoot }), project);
  assert.equal(resolveMcpProjectRoot({ envProjectRoot: project, cwd: driveRoot }), project);
  // An explicitly pinned root is an operator decision and stays authoritative.
  assert.equal(resolveMcpProjectRoot({ pinnedProjectRoot: project }), project);
});

function rpc(id, method, params) {
  return JSON.stringify({ jsonrpc: '2.0', id, method, params });
}

test('host bridge rejects invalid JSON-RPC values and processes a final EOF frame', { timeout: 10_000 }, async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  let transcript = '';
  output.on('data', chunk => { transcript += chunk; });
  const server = serveHostMcpBridge({ input, output, exitOnShutdown: false });
  input.end('null\n[]\n42\n' + rpc(4, 'tools/list'));
  await once(input, 'end');
  assert.equal(await server.close(), 'CLOSED');
  const lines = transcript.trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(lines.slice(0, 3).map(message => message.error.code), [-32600, -32600, -32600]);
  assert.equal(lines[3].id, 4);
  assert.ok(lines[3].result.tools.some(tool => tool.name === 'afyx_workflow'));
});

test('host bridge rejects only queued requests and drains the active response before shutdown', { timeout: 10_000 }, async (t) => {
  const project = mkdtempSync(join(realpathSync.native(tmpdir()), 'afyx-v135-bridge-'));
  t.after(() => rmSync(project, { recursive: true, force: true }));
  const input = new PassThrough();
  const responses = [];
  const received = new EventEmitter();
  const output = new Writable({
    highWaterMark: 1,
    write(chunk, encoding, callback) {
      responses.push(JSON.parse(chunk.toString()));
      received.emit('response', callback);
    },
  });
  let resolveActive;
  const active = new Promise(resolve => { resolveActive = resolve; });
  let count = 0;
  const server = serveHostMcpBridge({
    input, output, projectRoot: project, maxConcurrentRequests: 1, exitOnShutdown: false,
    invokeWorkflow: () => { count++; return active; },
  });
  const params = { name: 'afyx_workflow', arguments: { task: { taskType: 'status' } } };
  input.write([1, 2, 3].map(id => rpc(id, 'tools/call', params)).join('\n') + '\n');
  assert.equal(count, 1);
  const rejectedFirst = once(received, 'response');
  const closing = server.close();
  const [finishFirst] = await rejectedFirst;
  assert.equal(responses.length, 1, 'a blocked write must pause response emission');
  assert.deepEqual(responses[0].error, { code: -32001, message: 'SHUTTING_DOWN' });
  const rejectedSecond = once(received, 'response');
  finishFirst();
  const [finishSecond] = await rejectedSecond;
  assert.deepEqual(responses.map(message => message.id), [2, 3]);
  assert.equal(responses[1].error.code, -32001);
  const activeResponse = once(received, 'response');
  resolveActive({ status: 'fixture completed' });
  finishSecond();
  const [finishActive] = await activeResponse;
  assert.equal(responses[2].id, 1);
  assert.equal(responses[2].result.structuredContent.status, 'fixture completed');
  finishActive();
  assert.equal(await closing, 'CLOSED');
  assert.equal(count, 1);
});

test('Invalid Request replies echo a usable id so the client is not left waiting', { timeout: 10_000 }, async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  let transcript = '';
  output.on('data', chunk => { transcript += chunk; });
  const server = serveHostMcpBridge({ input, output, exitOnShutdown: false });
  input.end(JSON.stringify({ jsonrpc: '2.0', id: 7 }) + '\n' + JSON.stringify({ jsonrpc: '1.0', id: 'abc', method: 'tools/list' }) + '\n');
  await once(input, 'end');
  assert.equal(await server.close(), 'CLOSED');
  const replies = transcript.trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(replies.map(reply => [reply.id, reply.error.code]), [[7, -32600], ['abc', -32600]]);
});

test('a shutdown timeout still releases optional capabilities and reports TIMEOUT', { timeout: 10_000 }, async (t) => {
  const project = mkdtempSync(join(realpathSync.native(tmpdir()), 'afyx-bridge-timeout-'));
  t.after(() => rmSync(project, { recursive: true, force: true }));
  const input = new PassThrough();
  // An output the host never drains: every write stays pending.
  const output = new Writable({ highWaterMark: 1, write() {} });
  let closed = 0;
  const optionalHost = { tools: () => [], has: () => false, close: async () => { closed++; } };
  const server = serveHostMcpBridge({
    input, output, projectRoot: project, exitOnShutdown: false, shutdownTimeoutMs: 200, optionalHost,
    invokeWorkflow: () => new Promise(() => {}),
  });
  const params = { name: 'afyx_workflow', arguments: { task: { taskType: 'status' } } };
  input.write(rpc(1, 'tools/call', params) + '\n');
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(await server.close(), 'TIMEOUT');
  assert.equal(closed >= 1, true, 'optional capabilities must be closed even when shutdown times out');
  assert.equal(output.destroyed, true, 'a stalled output must be released');
});
