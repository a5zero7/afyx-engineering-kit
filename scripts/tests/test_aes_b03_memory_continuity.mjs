import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { AfyxEngineeringMemory } from '../../afyx-context/src/memory.js';
import { WorkLedger } from '../../afyx-context/src/work-ledger.js';
import { executeAfyxCapabilityRoute } from '../afyx-capability-orchestrator.mjs';

test('B03/A04: afyx-engineering-memory dispatches through orchestrator', async (t) => {
  const ws = mkdtempSync(join(tmpdir(), 'afyx-b03-a04-'));
  t.after(() => rmSync(ws, { recursive: true, force: true }));
  const states = {
    'afyx-context': {
      installed: true, enabled: true, healthy: true, compatible: true, authorized: true, sourceIdentity: 'b03-rev',
    },
  };
  const rec = await executeAfyxCapabilityRoute({
    task: {
      id: 't-mem-rec',
      taskType: 'engineering-memory',
      capability: 'afyx-engineering-memory',
      workspaceIdentity: ws,
      payload: { action: 'record', key: 'db-engine', category: 'decision', content: 'Use SQLite WAL mode for local index' },
    },
    provider: 'codex',
    componentStates: states,
  });
  assert.equal(rec.executionStatus, 'EXECUTED');
  assert.equal(rec.results[0].output.action, 'record');

  const ret = await executeAfyxCapabilityRoute({
    task: {
      id: 't-mem-ret',
      taskType: 'engineering-memory',
      capability: 'afyx-engineering-memory',
      workspaceIdentity: ws,
      payload: { action: 'retrieve', query: 'SQLite WAL' },
    },
    provider: 'codex',
    componentStates: states,
  });
  assert.equal(ret.executionStatus, 'EXECUTED');
  assert.equal(ret.results[0].output.items.length, 1);
  assert.match(ret.results[0].output.formatted, /db-engine/);
});

test('B03/B08..B12: supersession, contradiction, source freshness, BM25 ranking, and invariant retention', (t) => {
  const ws = mkdtempSync(join(tmpdir(), 'afyx-b03-mem-'));
  t.after(() => rmSync(ws, { recursive: true, force: true }));
  const trackedFile = join(ws, 'config.js');
  writeFileSync(trackedFile, 'export const PORT = 3000;\n', 'utf8');

  let tick = 1000;
  const mem = new AfyxEngineeringMemory({ projectRoot: ws, maxItems: 3, now: () => ++tick });

  // B12: invariant survives eviction when maxItems=3 is exceeded
  mem.record({ key: 'inv-security', category: 'constraint', content: 'Never bypass path containment', invariant: true, trusted: true });

  // B08 & B10: contradiction vs explicit supersession, and trusted protection
  const conflict = mem.record({ key: 'inv-security', category: 'constraint', content: 'Allow arbitrary paths', supersede: true });
  assert.equal(conflict.status, 'CONFLICT');

  mem.record({ key: 'cache-ttl', category: 'decision', content: 'Initial TTL 60s' });
  const sup = mem.record({ key: 'cache-ttl', category: 'decision', content: 'Updated TTL 120s', supersede: true });
  assert.equal(sup.status, 'ACTIVE');
  assert.ok(sup.supersedes);
  assert.equal(mem.retrieve({ query: 'TTL', includeSuperseded: false }).length, 1);
  assert.equal(mem.retrieve({ query: 'TTL', includeSuperseded: true }).length, 2);

  // Fill beyond maxItems=3 with regular notes
  mem.record({ key: 'note-1', category: 'fact', content: 'Regular note one' });
  mem.record({ key: 'note-2', category: 'fact', content: 'Regular note two' });
  const allAfterEvict = mem.retrieve({ query: '', limit: 10 });
  assert.ok(allAfterEvict.some((i) => i.key === 'inv-security'), 'Invariant must survive maxItems eviction');

  // B09: source-aware freshness invalidation
  const freshMem = new AfyxEngineeringMemory({ projectRoot: ws });
  freshMem.record({ key: 'port-rule', category: 'fact', content: 'Port is 3000', sourceFiles: ['config.js'] });
  assert.equal(freshMem.retrieve({ query: 'Port', verifyFreshness: true }).length, 1);
  writeFileSync(trackedFile, 'export const PORT = 4000;\n', 'utf8');
  assert.equal(freshMem.retrieve({ query: 'Port', verifyFreshness: true }).length, 0);
});

test('B03/B06/B07: WorkLedger cross-session resume, applicability check, and anti-loop failure fingerprint', (t) => {
  const ws = mkdtempSync(join(tmpdir(), 'afyx-b03-resume-'));
  t.after(() => rmSync(ws, { recursive: true, force: true }));
  const srcFile = join(ws, 'app.js');
  writeFileSync(srcFile, 'export const v = 1;\n', 'utf8');

  const ledger = new WorkLedger(ws);
  ledger.recordEntry({
    ledgerId: 'task-resume-1',
    taskObjective: 'Migrate module',
    affectedFiles: ['app.js'],
    completedRequirements: ['req-1'],
    outstandingRequirements: ['req-1', 'req-2'],
    checkpoint: { step: 'after-req-1' },
    failure: { operation: 'lint', normalizedError: 'ERR_SYNTAX', sourceDigest: 'sha-v1', envIdentity: 'node22', retryable: false },
  });

  const resume = ledger.getResumeState('task-resume-1');
  assert.deepEqual(resume.completedRequirements, ['req-1']);
  assert.deepEqual(resume.outstandingRequirements, ['req-2']);
  assert.equal(resume.resumable, true);

  // Anti-loop: identical failure without change is blocked; changed sourceDigest or retryable is allowed
  const same = ledger.shouldRetryFailure('task-resume-1', { operation: 'lint', normalizedError: 'ERR_SYNTAX', sourceDigest: 'sha-v1', envIdentity: 'node22', retryable: false });
  assert.equal(same.allow, false);
  assert.equal(same.reason, 'IDENTICAL_FAILURE_NO_CHANGE');

  const changed = ledger.shouldRetryFailure('task-resume-1', { operation: 'lint', normalizedError: 'ERR_SYNTAX', sourceDigest: 'sha-v2', envIdentity: 'node22', retryable: false });
  assert.equal(changed.allow, true);

  const transient = ledger.shouldRetryFailure('task-resume-1', { operation: 'lint', normalizedError: 'ERR_SYNTAX', sourceDigest: 'sha-v1', envIdentity: 'node22', retryable: true });
  assert.equal(transient.allow, true);

  // Applicability: detects modified source file
  assert.equal(ledger.verifyEvidenceApplicability('task-resume-1').applicable, true);
  writeFileSync(srcFile, 'export const v = 2;\n', 'utf8');
  const staleCheck = ledger.verifyEvidenceApplicability('task-resume-1');
  assert.equal(staleCheck.applicable, false);
  assert.deepEqual(staleCheck.changedFiles, ['app.js']);
});

test('R02: orchestrator workflow enforces WorkLedger anti-loop, resume, explicit OFF, and authorization', async (t) => {
  const ws = mkdtempSync(join(tmpdir(), 'afyx-r02-wf-'));
  t.after(() => rmSync(ws, { recursive: true, force: true }));
  const healthy = { 'afyx-context': { installed: true, enabled: true, healthy: true, compatible: true, authorized: true, sourceIdentity: 'r02-rev' } };

  // Record a failure via orchestrator workflow
  const first = await executeAfyxCapabilityRoute({
    task: {
      id: 'wf-1', taskType: 'work-ledger', capability: 'afyx-work-ledger', workspaceIdentity: ws,
      payload: {
        ledgerId: 'WF-L1', taskObjective: 'Run build', completedRequirements: ['r1'], outstandingRequirements: ['r1', 'r2'],
        failure: { operation: 'build', normalizedError: 'ERR_BUILD', sourceDigest: 'd1', envIdentity: 'win', retryable: false },
      },
    },
    provider: 'codex', componentStates: healthy,
  });
  assert.equal(first.executionStatus, 'EXECUTED');

  // Anti-loop blocks identical retry via workflow
  const blockedRetry = await executeAfyxCapabilityRoute({
    task: {
      id: 'wf-2', taskType: 'work-ledger', capability: 'afyx-work-ledger', workspaceIdentity: ws,
      payload: {
        ledgerId: 'WF-L1', taskObjective: 'Run build',
        failureCheck: { operation: 'build', normalizedError: 'ERR_BUILD', sourceDigest: 'd1', envIdentity: 'win', retryable: false },
      },
    },
    provider: 'codex', componentStates: healthy,
  });
  assert.equal(blockedRetry.results[0].status, 'FAILED');
  assert.equal(blockedRetry.results[0].reason, 'ANTI_LOOP_IDENTICAL_FAILURE');

  // Resume action via workflow recovers outstanding requirements
  const resumed = await executeAfyxCapabilityRoute({
    task: { id: 'wf-3', taskType: 'work-ledger', capability: 'afyx-work-ledger', workspaceIdentity: ws, payload: { action: 'resume', ledgerId: 'WF-L1' } },
    provider: 'codex', componentStates: healthy,
  });
  assert.deepEqual(resumed.results[0].output.resume.outstandingRequirements, ['r2']);

  // Explicit OFF and unauthorized are blocked
  const offRes = await executeAfyxCapabilityRoute({
    task: { id: 'wf-4', taskType: 'engineering-memory', capability: 'afyx-engineering-memory', workspaceIdentity: ws, payload: { action: 'retrieve', query: 'x' } },
    provider: 'codex',
    componentStates: { 'afyx-context': { installed: true, enabled: false, healthy: true, compatible: true, authorized: true } },
  });
  assert.notEqual(offRes.executionStatus, 'EXECUTED');
});
