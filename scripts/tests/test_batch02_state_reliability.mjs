import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';

import { ContextStore, sha256 } from '../../afyx-context/src/storage.js';
import { StateCoordinator } from '../../afyx-context/src/coordination.js';
import { recordInvocationTrace, readInvocationTraces } from '../../afyx-context/src/invocation-trace.js';
import { CliCompactor } from '../../afyx-context/src/cli-compactor.js';
import { integrate as integrateCodex } from '../afyx-mcp-integration.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '..', '..');
const GRAPH_UTILS = pathToFileURL(resolve(REPO_ROOT, 'afyx-graph', 'engine', 'dist', 'utils.js')).href;

function tempDir(t, prefix) {
  const dir = mkdtempSync(join(realpathSync.native(tmpdir()), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 20 }));
  return dir;
}

test('N4: ACE retention works beyond 128 sessions, never extends live TTL indefinitely, and preserves live refs', (t) => {
  const stateDir = tempDir(t, 'afyx-b02-n4-');
  const ownerId = 'owner-n4';
  const liveStore = new ContextStore({ stateDir, ownerId, sessionId: 'session-live', contentTtlMs: 60_000 });
  const sharedContent = 'shared-live-segment-content';
  const expiredContent = 'expired-only-segment-content';

  liveStore.persist([{ id: 's1', classification: 'normal', content: sharedContent, provenance: { source: 'test' } }]);
  const sessionPath = liveStore.sessionPath;
  const firstExpiry = JSON.parse(readFileSync(sessionPath, 'utf8')).expiresAt[sha256(sharedContent)];
  // B14/N4 amendment (#11535): re-persisting a live segment applies bounded sliding freshness (contentTtlMs).
  liveStore.persist([{ id: 's1', classification: 'normal', content: sharedContent, provenance: { source: 'test' } }]);
  const secondExpiry = JSON.parse(readFileSync(sessionPath, 'utf8')).expiresAt[sha256(sharedContent)];
  assert.ok(secondExpiry >= firstExpiry, 'sliding freshness must never shorten existing live TTL');
  assert.ok(secondExpiry <= Date.now() + 60_000, 'sliding freshness must stay bounded by contentTtlMs');

  // Create 135 sessions (> 128 old limit) and one expired content entry
  const expiredStore = new ContextStore({ stateDir, ownerId, sessionId: 'session-expired', contentTtlMs: 60_000 });
  expiredStore.persist([{ id: 'e1', classification: 'normal', content: expiredContent, provenance: { source: 'test' } }]);
  const expDoc = JSON.parse(readFileSync(expiredStore.sessionPath, 'utf8'));
  expDoc.expiresAt[sha256(expiredContent)] = 1; // already expired
  writeFileSync(expiredStore.sessionPath, JSON.stringify(expDoc, null, 2), 'utf8');

  const sessionsRoot = dirname(liveStore.sessionDir);
  for (let i = 0; i < 135; i++) {
    const h = sha256(`extra-session-${i}`);
    const d = join(sessionsRoot, h);
    mkdirSync(d, { recursive: true });
    writeFileSync(join(d, 'session.json'), JSON.stringify({
      format: 'ace.session/v1',
      ownerHash: liveStore.ownerHash,
      sessionHash: h,
      content: [],
      records: {},
    }), 'utf8');
  }

  const collected = liveStore.collectExpired({ maxDeletes: 64 });
  assert.equal(collected.removed, 1);
  assert.ok(collected.sessionsScanned >= 137);
  assert.equal(existsSync(join(stateDir, 'content', `${sha256(expiredContent)}.txt`)), false);
  assert.equal(existsSync(join(stateDir, 'content', `${sha256(sharedContent)}.txt`)), true, 'live ref must be preserved');
});

test('N4: collection fails closed above 4096 sessions and leaves expired bytes intact', (t) => {
  const stateDir = tempDir(t, 'afyx-b02-n4-cap-');
  const store = new ContextStore({ stateDir, ownerId: 'owner-n4', sessionId: 'session-n4' });
  const content = 'synthetic expired original';
  store.persist([{ id: 'expired', classification: 'normal', content, provenance: { source: 'test' } }]);
  const session = JSON.parse(readFileSync(store.sessionPath, 'utf8'));
  session.expiresAt[sha256(content)] = 1;
  writeFileSync(store.sessionPath, JSON.stringify(session));
  assert.throws(() => store.retrieve(store.reference(content)), { code: 'REFERENCE_EXPIRED' });

  const sessionsRoot = dirname(store.sessionDir);
  for (let i = 0; i < 4096; i += 1) {
    mkdirSync(join(sessionsRoot, sha256('synthetic-session-' + i)));
  }
  assert.throws(() => store.collectExpired(), { code: 'RESOURCE_LIMIT' });
  assert.equal(readFileSync(join(stateDir, 'content', sha256(content) + '.txt'), 'utf8'), content);
});

test('N5: Trace lock recovers dead owner and dead recovery claim while refusing live owner', (t) => {
  const dir = tempDir(t, 'afyx-b02-n5-');
  const traceFile = join(dir, 'invocations.jsonl');
  const lockPath = `${traceFile}.lock`;
  const claimPath = `${lockPath}.recovery`;
  const deadPid = 99999999;

  // Dead lock + dead recovery claim must both be safely reclaimed
  writeFileSync(lockPath, JSON.stringify({
    format: 'afyx.trace-lock/v1', token: randomUUID(), pid: deadPid, host: hostname(), createdAt: new Date().toISOString(),
  }), 'utf8');
  writeFileSync(claimPath, JSON.stringify({
    format: 'afyx.trace-lock/v1', token: randomUUID(), pid: deadPid, host: hostname(),
  }), 'utf8');

  const rec = recordInvocationTrace({ component: 'afyx-context', operation: 'reduce', status: 'success', durationMs: 5 }, {
    enabled: true, traceFile,
  });
  assert.equal(rec.recorded, true);
  assert.equal(existsSync(claimPath), false);
  const read = readInvocationTraces({ traceFile });
  assert.equal(read.count, 1);

  // Live lock (current PID) must NEVER be reclaimed
  writeFileSync(lockPath, JSON.stringify({
    format: 'afyx.trace-lock/v1', token: randomUUID(), pid: process.pid, host: hostname(), createdAt: new Date().toISOString(),
  }), 'utf8');
  const blocked = recordInvocationTrace({ component: 'afyx-context', operation: 'reduce', status: 'success' }, {
    enabled: true, traceFile, lockTimeoutMs: 60, lockRetryMs: 15,
  });
  assert.equal(blocked.recorded, false);
});

test('StateCoordinator recovers abandoned incomplete .owner.<uuid>.tmp from a dead PID', (t) => {
  const stateDir = tempDir(t, 'afyx-b02-coord-');
  const ownerHash = sha256('owner-coord');
  const stateRootHash = sha256(stateDir);
  const lockDir = join(stateDir, '.ace-lock');
  mkdirSync(lockDir, { recursive: true });
  const tok = randomUUID();
  writeFileSync(join(lockDir, `.owner.${tok}.tmp`), JSON.stringify({
    format: 'ace.lock/v1',
    token: tok,
    stateRootHash,
    ownerHash,
    host: hostname(),
    pid: 99999999,
    createdAt: new Date().toISOString(),
  }), 'utf8');

  const coord = new StateCoordinator({ stateDir, ownerHash, lockTimeoutMs: 1000, lockRetryMs: 20 });
  const ran = coord.withLock(({ recovered }) => recovered);
  assert.equal(ran, true);
  assert.equal(existsSync(lockDir), false);
});

test('N6: Legacy Codex file lock migrates safely when PID is dead and refuses live or foreign lock', async (t) => {
  const dir = tempDir(t, 'afyx-b02-n6-');
  const codexHome = join(dir, 'codex-home');
  mkdirSync(codexHome, { recursive: true });
  const lockFile = join(codexHome, '.afyx-codex-mcp.lock');

  // Foreign unparseable file lock must fail closed
  writeFileSync(lockFile, 'not-a-pid-foreign-data', 'utf8');
  const foreignRes = await integrateCodex({ codexHome, apply: true, node: process.execPath, entry: join(dir, 'e.js') });
  assert.equal(foreignRes.reason, 'MCP_LOCK_OWNERSHIP_UNKNOWN');

  // Live PID file lock must NOT be reclaimed
  writeFileSync(lockFile, String(process.pid), 'utf8');
  const liveRes = await integrateCodex({ codexHome, apply: true, node: process.execPath, entry: join(dir, 'e.js') });
  assert.equal(liveRes.reason, 'MCP_LOCK_HELD');

  // Dead PID file lock migrates cleanly to directory lock
  writeFileSync(lockFile, '99999999', 'utf8');
  const deadRes = await integrateCodex({ codexHome, apply: true, node: process.execPath, entry: join(dir, 'missing.js') });
  assert.notEqual(deadRes.reason, 'MCP_LOCK_OWNERSHIP_UNKNOWN');
  assert.notEqual(deadRes.reason, 'MCP_LOCK_HELD');
});

test('N7: Compactor bounds massive output and only claims losslessRecovery with verified spill', async (t) => {
  const spillDir = tempDir(t, 'afyx-b02-n7-');
  const compactor = new CliCompactor({ spillDir, maxCompactedBytes: 2048 });
  const hugeFailure = Array.from({ length: 400 }, (_, i) => `FAIL test_${i}: AssertionError expected true to equal false ${'x'.repeat(60)}`).join('\n');

  const syncRes = compactor.compact(hugeFailure, { command: 'vitest', exitCode: 1 });
  assert.equal(syncRes.outputBounded, true);
  assert.ok(syncRes.compactedBytes <= 4096, `compactedBytes should be bounded, got ${syncRes.compactedBytes}`);
  assert.equal(syncRes.losslessRecovery, true);
  assert.ok(syncRes.spillHash && syncRes.spillFilePath);

  const noSpill = new CliCompactor({ enableSpill: false, maxCompactedBytes: 2048 });
  const noSpillRes = noSpill.compact(hugeFailure, { command: 'vitest', exitCode: 1 });
  assert.equal(noSpillRes.losslessRecovery, false);
  assert.equal(noSpillRes.outputBounded, true);

  const streamRes = await compactor.compactStream(Readable.from([hugeFailure]), { command: 'vitest', exitCode: 1 });
  assert.equal(streamRes.outputBounded, true);
  assert.equal(streamRes.losslessRecovery, true);
});

test('N9: Graph FileLock recovers stale .recovery claim from dead PID and blocks live claim', async (t) => {
  const graphUtilsPath = resolve(REPO_ROOT, 'afyx-graph', 'engine', 'dist', 'utils.js');
  if (!existsSync(graphUtilsPath)) {
    t.skip('afyx-graph/engine/dist/utils.js not built in zero-build CI job; covered by graph-build.yml');
    return;
  }
  const dir = tempDir(t, 'afyx-b02-n9-');
  const { FileLock } = await import(GRAPH_UTILS);
  const lockPath = join(dir, 'graph.lock');
  const claimPath = `${lockPath}.recovery`;

  // Dead lock + dead .recovery claim -> recovers cleanly
  writeFileSync(lockPath, '99999999 deadbeefdeadbeefdeadbeefdeadbeef', 'utf8');
  writeFileSync(claimPath, '99999999 0123456789abcdef0123456789abcdef', 'utf8');
  const lock = new FileLock(lockPath);
  lock.acquire();
  lock.release();
  assert.equal(existsSync(lockPath), false);
  assert.equal(existsSync(claimPath), false);

  // Dead lock + LIVE .recovery claim -> fails closed
  writeFileSync(lockPath, '99999999 deadbeefdeadbeefdeadbeefdeadbeef', 'utf8');
  writeFileSync(claimPath, `${process.pid} 0123456789abcdef0123456789abcdef`, 'utf8');
  const lock2 = new FileLock(lockPath);
  assert.throws(() => lock2.acquire(), /locked by another process/i);
});
