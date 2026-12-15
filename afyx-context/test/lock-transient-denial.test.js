import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { StateCoordinator } from '../src/coordination.js';

const OWNER = 'a'.repeat(64);

function withMkdirDenials(count, action) {
  const original = fs.mkdirSync;
  let remaining = count;
  fs.mkdirSync = (target, options) => {
    if (String(target).endsWith('.ace-lock') && remaining > 0) {
      remaining -= 1;
      throw Object.assign(new Error(`EPERM: operation not permitted, mkdir '${target}'`), { code: 'EPERM' });
    }
    return original(target, options);
  };
  try { return action(); } finally { fs.mkdirSync = original; }
}

test('Windows delete-pending lock denial is retried within the lock timeout', { skip: process.platform !== 'win32' }, () => {
  const stateDir = mkdtempSync(join(tmpdir(), 'afyx-lock-denial-'));
  try {
    const coordinator = new StateCoordinator({ stateDir, ownerHash: OWNER, lockTimeoutMs: 2_000, lockRetryMs: 5 });
    const value = withMkdirDenials(3, () => coordinator.withLock(() => 'acquired'));
    assert.equal(value, 'acquired');
    assert.equal(fs.existsSync(join(stateDir, '.ace-lock')), false);
  } finally {
    rmSync(stateDir, { recursive: true, force: true });
  }
});

test('a persistent lock denial is reported truthfully after the timeout', { skip: process.platform !== 'win32' }, () => {
  const stateDir = mkdtempSync(join(tmpdir(), 'afyx-lock-denial-'));
  try {
    const coordinator = new StateCoordinator({ stateDir, ownerHash: OWNER, lockTimeoutMs: 60, lockRetryMs: 5 });
    assert.throws(() => withMkdirDenials(Infinity, () => coordinator.withLock(() => 'never')), (e) => e.code === 'EPERM');
  } finally {
    rmSync(stateDir, { recursive: true, force: true });
  }
});

test('lock denial fails immediately where delete-pending does not apply', { skip: process.platform === 'win32' }, () => {
  const stateDir = mkdtempSync(join(tmpdir(), 'afyx-lock-denial-'));
  try {
    const coordinator = new StateCoordinator({ stateDir, ownerHash: OWNER, lockTimeoutMs: 2_000, lockRetryMs: 5 });
    assert.throws(() => withMkdirDenials(1, () => coordinator.withLock(() => 'never')), (e) => e.code === 'EPERM');
  } finally {
    rmSync(stateDir, { recursive: true, force: true });
  }
});
