// Copyright (c) 2026 Afyx
// Crash-state recovery for every lock primitive: the states a real crash leaves
// (empty directory, empty or truncated file) — not only well-formed dead owners.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { StateCoordinator } from '../../afyx-context/src/coordination.js';
import { recordInvocationTrace } from '../../afyx-context/src/invocation-trace.js';
import { sha256 } from '../../afyx-context/src/storage.js';
import { integrate as integrateCodex } from '../afyx-mcp-integration.mjs';

function tempDir(t, prefix) {
  const dir = mkdtempSync(join(realpathSync.native(tmpdir()), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 20 }));
  return dir;
}

function age(path, seconds) {
  const when = new Date(Date.now() - seconds * 1000);
  utimesSync(path, when, when);
}

function coordinator(stateDir) {
  return new StateCoordinator({ stateDir, ownerHash: sha256('owner-crash'), lockTimeoutMs: 300, lockRetryMs: 20 });
}

test('StateCoordinator recovers an old EMPTY lock directory (crash right after mkdir)', (t) => {
  const stateDir = tempDir(t, 'afyx-crash-coord-empty-');
  const lockDir = join(stateDir, '.ace-lock');
  mkdirSync(lockDir);
  age(lockDir, 120);
  assert.equal(coordinator(stateDir).withLock(({ recovered }) => recovered), true);
  assert.equal(existsSync(lockDir), false);
  assert.deepEqual(readdirSync(stateDir).filter((name) => name.startsWith('.ace-lock')), []);
});

test('StateCoordinator recovers an old TRUNCATED owner temp (crash while writing)', (t) => {
  const stateDir = tempDir(t, 'afyx-crash-coord-trunc-');
  const lockDir = join(stateDir, '.ace-lock');
  mkdirSync(lockDir);
  const temp = join(lockDir, `.owner.${randomUUID()}.tmp`);
  writeFileSync(temp, '{"format":"ace.lock/v1","tok', 'utf8');
  age(temp, 120);
  age(lockDir, 120);
  assert.equal(coordinator(stateDir).withLock(({ recovered }) => recovered), true);
  assert.equal(existsSync(lockDir), false);
});

test('StateCoordinator never recovers a YOUNG empty lock directory (live acquirer window)', (t) => {
  const stateDir = tempDir(t, 'afyx-crash-coord-young-');
  const lockDir = join(stateDir, '.ace-lock');
  mkdirSync(lockDir);
  assert.throws(() => coordinator(stateDir).withLock(() => true), /LOCK|coordination/i);
  assert.equal(existsSync(lockDir), true, 'a young lock directory must be left in place');
});

test('StateCoordinator cleans a leftover incomplete-recovery remnant instead of failing forever', (t) => {
  const stateDir = tempDir(t, 'afyx-crash-coord-remnant-');
  const token = randomUUID();
  const remnant = join(stateDir, `.ace-lock.abandoned.${token}`);
  mkdirSync(remnant);
  writeFileSync(join(remnant, 'recovery.json'), JSON.stringify({
    format: 'ace.lock-claim/v1', token, stateRootHash: sha256(stateDir), ownerHash: sha256('owner-crash'),
    host: hostname(), pid: 99999999, createdAt: new Date().toISOString(),
  }), 'utf8');
  writeFileSync(join(remnant, `.owner.${randomUUID()}.tmp`), '', 'utf8');
  assert.equal(coordinator(stateDir).withLock(() => 'ran'), 'ran');
  assert.equal(existsSync(remnant), false);
});

test('Trace lock: old EMPTY lock and old EMPTY recovery claim are reclaimed; young empty lock is not', (t) => {
  const dir = tempDir(t, 'afyx-crash-trace-');
  const traceFile = join(dir, 'invocations.jsonl');
  const lockPath = `${traceFile}.lock`;
  const claimPath = `${lockPath}.recovery`;
  writeFileSync(lockPath, '', 'utf8');
  writeFileSync(claimPath, '', 'utf8');
  age(lockPath, 120);
  age(claimPath, 120);
  const recorded = recordInvocationTrace({ component: 'afyx-context', operation: 'reduce', status: 'success' }, { enabled: true, traceFile });
  assert.equal(recorded.recorded, true);
  assert.equal(existsSync(claimPath), false);

  writeFileSync(lockPath, '', 'utf8');
  const blocked = recordInvocationTrace({ component: 'afyx-context', operation: 'reduce', status: 'success' }, {
    enabled: true, traceFile, lockTimeoutMs: 60, lockRetryMs: 15,
  });
  assert.equal(blocked.recorded, false, 'a young empty lock may belong to a live writer');
  assert.equal(existsSync(lockPath), true);
});

test('Trace lock: a recovery claim held by a live process is never removed', (t) => {
  const dir = tempDir(t, 'afyx-crash-trace-live-');
  const traceFile = join(dir, 'invocations.jsonl');
  const lockPath = `${traceFile}.lock`;
  const claimPath = `${lockPath}.recovery`;
  writeFileSync(lockPath, JSON.stringify({ format: 'afyx.trace-lock/v1', token: randomUUID(), pid: 99999999, host: hostname() }), 'utf8');
  const liveClaim = JSON.stringify({ format: 'afyx.trace-lock/v1', token: randomUUID(), pid: process.pid, host: hostname() });
  writeFileSync(claimPath, liveClaim, 'utf8');
  const blocked = recordInvocationTrace({ component: 'afyx-context', operation: 'reduce', status: 'success' }, {
    enabled: true, traceFile, lockTimeoutMs: 60, lockRetryMs: 15,
  });
  assert.equal(blocked.recorded, false);
  assert.equal(existsSync(claimPath), true);
});

test('Codex legacy lock: the EMPTY file older versions wrote is migrated; a young one is reported as held', async (t) => {
  const dir = tempDir(t, 'afyx-crash-codex-');
  const codexHome = join(dir, 'codex-home');
  mkdirSync(codexHome);
  const lockFile = join(codexHome, '.afyx-codex-mcp.lock');
  const options = { codexHome, apply: true, node: process.execPath, entry: join(dir, 'missing.js') };

  writeFileSync(lockFile, '', 'utf8');
  const young = await integrateCodex(options);
  assert.equal(young.reason, 'MCP_LOCK_HELD');

  age(lockFile, 600);
  const migrated = await integrateCodex(options);
  assert.notEqual(migrated.reason, 'MCP_LOCK_OWNERSHIP_UNKNOWN');
  assert.notEqual(migrated.reason, 'MCP_LOCK_HELD');
});

test('Codex legacy lock: a stale .migrate claim left by a crash does not block forever', async (t) => {
  const dir = tempDir(t, 'afyx-crash-codex-claim-');
  const codexHome = join(dir, 'codex-home');
  mkdirSync(codexHome);
  const lockFile = join(codexHome, '.afyx-codex-mcp.lock');
  writeFileSync(lockFile, '99999999', 'utf8');
  writeFileSync(`${lockFile}.migrate`, '', 'utf8');
  age(`${lockFile}.migrate`, 600);
  const result = await integrateCodex({ codexHome, apply: true, node: process.execPath, entry: join(dir, 'missing.js') });
  assert.notEqual(result.reason, 'MCP_LOCK_HELD');
  assert.equal(existsSync(`${lockFile}.migrate`), false);
});
