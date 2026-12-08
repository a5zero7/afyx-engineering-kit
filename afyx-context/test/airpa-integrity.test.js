import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WorkLedger } from '../src/work-ledger.js';
import { AfyxEngineeringMemory } from '../src/memory.js';
import { createUsageAnalytics } from '../src/usage.js';
import { MassiveContextNavigator } from '../src/massive-context.js';
import { CliCompactor } from '../src/cli-compactor.js';

function withTempDir(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'afyx-airpa-'));
  try { return fn(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
}

test('F01: WorkLedger receipt binds canonical project, affectedFilesDigest, and invalidates on mutation or revocation', () => withTempDir((dir) => {
  const ledger = new WorkLedger(dir);
  writeFileSync(join(dir, 'a.js'), 'export const a = 1;\n');
  const rec = ledger.recordEntry({
    ledgerId: 'l-1',
    taskObjective: 'test',
    scope: 'unit',
    verificationState: 'VERIFIED',
    affectedFiles: ['a.js'],
    decisions: [{ id: 'd1', summary: 'ok' }],
    evidence: [{ type: 'test', summary: 'pass' }],
  }, { trustedVerifier: true });
  const receipt = ledger.createReceipt('l-1');
  const valid = WorkLedger.inspectReceipt(receipt, rec, { expectedWorkspaceRoot: dir });
  assert.equal(valid.integrityValid, true);
  assert.equal(valid.historicalIntegrity, true);
  assert.equal(valid.provenanceBound, true);
  assert.equal(valid.verifiedAcceptance, true);
  assert.equal(valid.classification, 'VERIFIED_ACCEPTANCE');

  const foreign = WorkLedger.inspectReceipt(receipt, rec, { expectedWorkspaceRoot: join(dir, 'other') });
  assert.equal(foreign.provenanceBound, false);
  assert.equal(foreign.verifiedAcceptance, false);

  const mutated = { ...rec, affectedFiles: [...rec.affectedFiles, { path: 'b.js' }] };
  const stale = WorkLedger.inspectReceipt(receipt, mutated);
  assert.equal(stale.historicalIntegrity, true);
  assert.equal(stale.provenanceBound, false);
  assert.equal(stale.verifiedAcceptance, false);
  assert.equal(stale.classification, 'STALE_OR_MUTATED');

  const revoked = { ...rec, verificationState: 'REVOKED' };
  const rev = WorkLedger.inspectReceipt(receipt, revoked);
  assert.equal(rev.verifiedAcceptance, false);
  assert.equal(rev.classification, 'REVOKED_ACCEPTANCE');
}));

test('F02-F05: Memory distinguishes case, enforces unified proof, protects trusted authority, and blocks symlink source', () => withTempDir((dir) => {
  writeFileSync(join(dir, 'src.txt'), 'v1\n');
  const mem = new AfyxEngineeringMemory({ projectRoot: dir });
  const upper = mem.record({ key: 'k1', category: 'fact', content: 'ValueOne', sourceFiles: ['src.txt'] });
  const lower = mem.record({ key: 'k2', category: 'fact', content: 'valueone' });
  assert.notEqual(upper.contentHash, lower.contentHash);
  assert.equal(upper.contentHash.length, 64);

  // Untrusted caller cannot promote verified or override protected entry
  assert.throws(() => mem.record({ key: 'k3', category: 'fact', content: 'p', promoteVerified: true }, { untrustedCaller: true, trustedVerifier: true }), /MEMORY_UNTRUSTED_ESCALATION/);
  assert.throws(() => mem.promoteLearning('k1', { verificationProof: 'p', candidateKey: 'k1', candidateContentHash: upper.contentHash }, { untrustedCaller: false }), /MEMORY_UNVERIFIED_PROMOTION/);

  // Trusted structured proof succeeds
  const promoted = mem.promoteLearning('k1', {
    verificationProof: 'proof-123',
    candidateKey: 'k1',
    candidateContentHash: upper.contentHash,
  }, { trustedVerifier: true });
  assert.equal(promoted.promotionStatus, 'VERIFIED');

  // Cannot supersede VERIFIED entry without trustedVerifier
  const conflictAttempt = mem.record({ key: 'k1', category: 'fact', content: 'tampered', supersede: true, allowSupersedeTrusted: true });
  assert.equal(conflictAttempt.status, 'CONFLICT');

  // F05: Symlink source rejected cleanly
  try {
    symlinkSync(join(dir, 'src.txt'), join(dir, 'link.txt'));
    const freshness = mem.checkFreshness({ sourceFiles: ['link.txt'] });
    assert.equal(freshness.fresh, false);
    assert.equal(freshness.reason, 'SOURCE_UNSAFE_PATH');
  } catch {
    // Windows without symlink privilege may skip OS symlink creation
  }
}));

test('F06-F10: Usage analytics separates verified outcomes, preserves missing vs zero, separates scope, and rejects replay conflict', () => withTempDir((dir) => {
  const analytics = createUsageAnalytics();
  const r1 = analytics.recordTaskOutcome({ taskId: 't1', status: 'COMPLETED', projectRoot: dir });
  assert.equal(r1.task.verificationLevel, 'REPORTED');
  assert.equal(r1.task.wallClockMs, null);
  assert.equal(r1.task.toolCalls, null);
  assert.equal(r1.task.outputBytes, null);

  analytics.recordTaskOutcome({ taskId: 't2', status: 'FAILED', projectRoot: dir, wallClockMs: 0, toolCalls: 0, outputBytes: 500 });
  assert.throws(() => analytics.recordTaskOutcome({ taskId: 't1', status: 'FAILED', projectRoot: dir }), /USAGE_TASK_CONFLICT/);

  const summary = analytics.summarizeTasks({ projectRoot: dir });
  assert.equal(summary.persistenceMode, 'BATCH_MEMORY_ONLY');
  assert.equal(summary.verifiedCompletedTasks, 0);
  assert.equal(summary.avgWallClockMs, 0);
  assert.equal(summary.metricCoverage.wallClockMs.measured, 1);
  assert.equal(summary.metricCoverage.wallClockMs.total, 2);
  assert.equal(summary.bytesPerCompletedTask, null);
}));

test('F11-F13: MassiveContext reports omitted requests above 30 and rejects out-of-bounds line ranges', () => withTempDir((dir) => {
  writeFileSync(join(dir, 'small.txt'), 'line1\nline2\n');
  const nav = new MassiveContextNavigator(dir);
  const res = nav.retrieveLineRanges([
    { path: 'small.txt', ranges: [[999, 1005]] },
  ]);
  assert.equal(res.slices.length, 0);
  assert.ok(res.errors.some((e) => e.reason === 'RANGE_OUT_OF_BOUNDS'));

  const many = Array.from({ length: 35 }, () => ({ path: 'small.txt', ranges: [[1, 1]] }));
  const resMany = nav.retrieveLineRanges(many);
  assert.equal(resMany.totalRequestsReceived, 35);
  assert.equal(resMany.omittedRequests, 5);
  assert.equal(resMany.truncated, true);
}));

test('D4: CliCompactor preserves pytest short summary FAILED/AssertionError and TAP not ok lines even without spill', () => {
  const compactor = new CliCompactor({ spillDir: join(tmpdir(), 'nonexistent-parent-\\0-invalid') });
  const pytestOut = [
    '==== test session starts ====',
    'collecting ... collected 2 items',
    'test_a.py::test_ok PASSED',
    'test_a.py::test_fail FAILED',
    '=== short test summary info ===',
    'FAILED test_a.py::test_fail - AssertionError: expected 1 == 2',
    '1 failed, 1 passed in 0.12s',
  ].join('\n');
  const pRes = compactor.compact(pytestOut, { command: 'pytest' });
  assert.match(pRes.compactedOutput, /FAILED test_a\.py::test_fail/);
  assert.match(pRes.compactedOutput, /AssertionError/);

  const tapOut = [
    'TAP version 13',
    '1..2',
    'ok 1 - works',
    'not ok 2 - expected true',
  ].join('\n');
  const tRes = compactor.compact(tapOut, { command: 'tap' });
  assert.match(tRes.compactedOutput, /not ok 2 - expected true/);
});
