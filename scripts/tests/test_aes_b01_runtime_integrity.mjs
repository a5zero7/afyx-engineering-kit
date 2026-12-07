import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { MassiveContextNavigator } from '../../afyx-context/src/massive-context.js';
import { WorkLedger } from '../../afyx-context/src/work-ledger.js';
import { executeAfyxCapabilityRoute } from '../afyx-capability-orchestrator.mjs';

const HEALTHY = (id) => ({
  [id]: {
    installed: true,
    enabled: true,
    healthy: true,
    compatible: true,
    authorized: true,
    sourceIdentity: 'b01-test-rev',
    indexReady: true,
    indexFresh: true,
  },
});

test('B01/A05: universal subcapability is not shadowed by host component adapter', async (t) => {
  const ws = mkdtempSync(join(tmpdir(), 'afyx-b01-a05-'));
  t.after(() => rmSync(ws, { recursive: true, force: true }));
  let genericContextCalled = false;
  const res = await executeAfyxCapabilityRoute({
    task: {
      id: 't-a05',
      taskType: 'work-ledger',
      capability: 'afyx-work-ledger',
      workspaceIdentity: ws,
      payload: { ledgerId: 'L-A05', taskObjective: 'Dispatch subcapability', evidence: [{ type: 'test', summary: 'ok' }] },
    },
    provider: 'codex',
    componentStates: HEALTHY('afyx-context'),
    adapters: {
      'afyx-context': async () => {
        genericContextCalled = true;
        return { status: 'SUCCESS', output: { shadowed: true } };
      },
    },
  });
  assert.equal(genericContextCalled, false);
  assert.equal(res.executionStatus, 'EXECUTED');
  assert.equal(res.results[0].capability, 'afyx-work-ledger');
  assert.equal(res.results[0].output.ledgerId, 'L-A05');
});

test('B01/A09/C05: remaining context budget is propagated and oversized envelope is blocked', async (t) => {
  const ws = mkdtempSync(join(tmpdir(), 'afyx-b01-a09-'));
  t.after(() => rmSync(ws, { recursive: true, force: true }));
  let seenMaxContextBytes = null;
  const res = await executeAfyxCapabilityRoute({
    task: {
      id: 't-a09',
      taskType: 'impact-analysis',
      needsRelationalEvidence: true,
      workspaceIdentity: ws,
    },
    provider: 'codex',
    componentStates: HEALTHY('afyx-graph'),
    budgetLimits: { maxContextBytes: 512, maxExecutionMs: 2000 },
    adapters: {
      'afyx-graph': async (req) => {
        seenMaxContextBytes = req.budgetLimits.maxContextBytes;
        return { status: 'SUCCESS', output: 'X'.repeat(1024), contextBytes: 1024 };
      },
    },
  });
  assert.equal(seenMaxContextBytes, 512);
  assert.equal(res.metrics.contextBudgetExceeded, true);
  assert.ok(res.metrics.envelopeBytes <= 512, `Expected bounded envelope <= 512 bytes, got ${res.metrics.envelopeBytes}`);
  assert.ok(res.results[0].output === null || res.results[0].output?.truncated === true);
});

test('B01/A10: timeout records truthful cancellation signal without unhandled rejection', async (t) => {
  const ws = mkdtempSync(join(tmpdir(), 'afyx-b01-a10-'));
  t.after(() => rmSync(ws, { recursive: true, force: true }));
  let abortedObserved = false;
  const res = await executeAfyxCapabilityRoute({
    task: { id: 't-a10', taskType: 'impact-analysis', needsRelationalEvidence: true, workspaceIdentity: ws },
    provider: 'codex',
    componentStates: HEALTHY('afyx-graph'),
    budgetLimits: { maxExecutionMs: 25 },
    adapters: {
      'afyx-graph': async (_req, { signal }) => {
        signal.addEventListener('abort', () => { abortedObserved = true; });
        await new Promise((r) => setTimeout(r, 120));
        return { status: 'SUCCESS', output: 'late' };
      },
    },
  });
  assert.equal(abortedObserved, true);
  assert.equal(res.results[0].status, 'FAILED');
  assert.equal(res.results[0].reason, 'EXECUTION_TIME_BUDGET_EXHAUSTED');
  assert.equal(res.results[0].cancellationTruth, 'TIMEOUT_SIGNAL_SENT_UNSETTLED');
});

test('B01/B01..B05: WorkLedger idempotency, untrusted VERIFIED rejection, receipt binding, and collision-free IDs', (t) => {
  const ws = mkdtempSync(join(tmpdir(), 'afyx-b01-ledger-'));
  t.after(() => rmSync(ws, { recursive: true, force: true }));
  const ledger = new WorkLedger(ws);

  // B05: 'a/b' and 'a:b' must not collide
  ledger.recordEntry({ ledgerId: 'a/b', taskObjective: 'first', evidence: [{ type: 'test', summary: 's1' }] });
  const second = ledger.recordEntry({ ledgerId: 'a:b', taskObjective: 'second', evidence: [{ type: 'test', summary: 's2' }] });
  assert.equal(second.evidence.length, 1);
  assert.equal(ledger.getLedger('a/b').taskObjective, 'first');
  assert.equal(ledger.getLedger('a:b').taskObjective, 'second');

  // B01: repeated identical evidence is deduplicated
  ledger.recordEntry({ ledgerId: 'a/b', taskObjective: 'first', evidence: [{ type: 'test', summary: 's1' }] });
  assert.equal(ledger.getLedger('a/b').evidence.length, 1);

  // B02: untrusted caller cannot elevate to VERIFIED; no-evidence VERIFIED is downgraded
  const claimedNoEv = ledger.recordEntry({ ledgerId: 'c1', taskObjective: 'claim', verificationState: 'VERIFIED' });
  assert.equal(claimedNoEv.verificationState, 'PENDING');
  assert.equal(claimedNoEv.claimedVerificationState, 'VERIFIED');
  assert.equal(claimedNoEv.evidenceTier, 'CLAIMED');

  const untrustedWithEv = ledger.recordEntry({
    ledgerId: 'c2',
    taskObjective: 'untrusted',
    verificationState: 'VERIFIED',
    trustBoundary: 'untrusted',
    evidence: [{ type: 'claim', summary: 'self-attested' }],
  });
  assert.equal(untrustedWithEv.verificationState, 'PENDING');

  // B03/B04/R01: caller-controlled trustedVerifier/verificationProof in params cannot manufacture VERIFIED_ACCEPTANCE
  const observed = ledger.recordEntry({
    ledgerId: 'obs-1',
    taskObjective: 'Observed run',
    verificationState: 'VERIFIED',
    trustedVerifier: true,
    verificationProof: { authority: 'self-spoofed' },
    evidence: [{ type: 'test', summary: 'passed' }],
  });
  const receipt = ledger.createReceipt('obs-1');
  const insp = WorkLedger.inspectReceipt(receipt, observed);
  assert.equal(insp.integrityValid, true);
  assert.equal(insp.provenanceBound, true);
  assert.equal(insp.verifiedAcceptance, false);
  assert.equal(insp.classification, 'OBSERVED_LEDGER_BOUND');

  // Host-supplied trusted options (2nd arg) produces VERIFIED_ACCEPTANCE
  const trusted = ledger.recordEntry({
    ledgerId: 'trusted-1',
    taskObjective: 'Trusted run',
    verificationState: 'VERIFIED',
    evidence: [{ type: 'test', summary: 'passed' }],
  }, { trustedVerifier: true });
  assert.equal(WorkLedger.inspectReceipt(ledger.createReceipt('trusted-1'), trusted).verifiedAcceptance, true);
  assert.equal(ledger.getResumeState('trusted-1').resumable, false);

  // R01: idempotent non-material update preserves VERIFIED_ACCEPTANCE
  const idempotent = ledger.recordEntry({
    ledgerId: 'trusted-1',
    taskObjective: 'Trusted run',
    evidence: [{ type: 'test', summary: 'passed' }],
  });
  assert.equal(idempotent.evidenceTier, 'VERIFIED_ACCEPTANCE');

  // R01: material caller-controlled mutation invalidates prior VERIFIED_ACCEPTANCE unless revalidated
  const mutated = ledger.recordEntry({
    ledgerId: 'trusted-1',
    taskObjective: 'Mutated objective without trusted revalidation',
    verificationState: 'VERIFIED',
    evidence: [{ type: 'test', summary: 'passed' }],
  });
  assert.equal(mutated.verificationState, 'PENDING');
  assert.equal(mutated.evidenceTier, 'OBSERVED');
  assert.equal(WorkLedger.inspectReceipt(ledger.createReceipt('trusted-1'), mutated).verifiedAcceptance, false);
  assert.equal(ledger.getResumeState('trusted-1').resumable, true);

  // R01: trusted revalidation establishes new VERIFIED_ACCEPTANCE
  const revalidated = ledger.recordEntry({
    ledgerId: 'trusted-1',
    taskObjective: 'Mutated objective without trusted revalidation',
    verificationState: 'VERIFIED',
    evidence: [{ type: 'test', summary: 'passed' }],
  }, { trustedVerifier: true });
  assert.equal(revalidated.verificationState, 'VERIFIED');
  assert.equal(revalidated.evidenceTier, 'VERIFIED_ACCEPTANCE');
  assert.equal(WorkLedger.inspectReceipt(ledger.createReceipt('trusted-1'), revalidated).verifiedAcceptance, true);

  // Tampering taskObjective on ledger invalidates provenanceBound
  const tamperedLedger = { ...observed, taskObjective: 'Altered objective' };
  assert.equal(WorkLedger.verifyReceipt(receipt, tamperedLedger), false);
});

test('B01/C02/C03: MassiveContextNavigator enforces maxBytes on first segment and rejects stale modified slices', (t) => {
  const ws = mkdtempSync(join(tmpdir(), 'afyx-b01-nav-'));
  t.after(() => rmSync(ws, { recursive: true, force: true }));
  const target = join(ws, 'big.txt');
  writeFileSync(target, 'alpha_keyword ' + 'Z'.repeat(1500) + '\n', 'utf8');

  const nav = new MassiveContextNavigator(ws, { chunkSizeBytes: 2048 });
  nav.indexWorkspace();

  // C02: first segment larger than maxContextBytes=300 must not exceed 300 bytes
  const bounded = nav.retrieveContext('alpha_keyword', { maxContextBytes: 300, maxSegments: 4 });
  assert.equal(bounded.withinBudget, true);
  assert.ok(bounded.totalBytesReturned <= 300);
  assert.equal(bounded.truncated, true);

  // C03: modifying file on disk after indexing causes stale slice rejection
  writeFileSync(target, 'alpha_keyword ' + 'M'.repeat(1600) + '\n', 'utf8');
  const staleRes = nav.retrieveContext('alpha_keyword', { maxContextBytes: 1024, maxSegments: 4 });
  assert.equal(staleRes.segmentsCount, 0);
  assert.ok(staleRes.staleRejected >= 1);
});

test('F01: long-path Unicode envelope and extreme minimum budget fail truthfully within serialized byte limits', async (t) => {
  const ws = mkdtempSync(join(tmpdir(), 'afyx-f01-long-path-unicode-'));
  t.after(() => rmSync(ws, { recursive: true, force: true }));

  // 1. Long workspace path + multi-byte UTF-8 + escaped quotes still bounded <= 512 bytes
  const resLong = await executeAfyxCapabilityRoute({
    task: {
      id: 't-f01-unicode-long-task-identifier',
      taskType: 'impact-analysis',
      needsRelationalEvidence: true,
      workspaceIdentity: `${ws}\\nested\\${'segment_'.repeat(12)}`,
    },
    provider: 'codex',
    componentStates: HEALTHY('afyx-graph'),
    budgetLimits: { maxContextBytes: 512, maxExecutionMs: 2000 },
    adapters: {
      'afyx-graph': async () => ({
        status: 'SUCCESS',
        output: '🚀"escaped"\\' + 'é'.repeat(400),
        contextBytes: 900,
      }),
    },
  });
  assert.equal(resLong.metrics.contextBudgetExceeded, true);
  assert.ok(resLong.metrics.envelopeBytes <= 512, `Expected <= 512 bytes, got ${resLong.metrics.envelopeBytes}`);
  if (typeof resLong.results[0]?.output?.preview === 'string') {
    assert.equal(resLong.results[0].output.preview.includes('\uFFFD'), false);
  }

  // 2. Extreme small budget (< minimum metadata) never appends oversized result as bounded success
  const resTiny = await executeAfyxCapabilityRoute({
    task: {
      id: 't-f01-tiny',
      taskType: 'impact-analysis',
      needsRelationalEvidence: true,
      workspaceIdentity: ws,
    },
    provider: 'codex',
    componentStates: HEALTHY('afyx-graph'),
    budgetLimits: { maxContextBytes: 64, maxExecutionMs: 2000 },
    adapters: {
      'afyx-graph': async () => ({ status: 'SUCCESS', output: 'payload', contextBytes: 128 }),
    },
  });
  assert.equal(resTiny.metrics.contextBudgetExceeded, true);
  assert.ok(resTiny.metrics.envelopeBytes <= 64, `Expected <= 64 bytes, got ${resTiny.metrics.envelopeBytes}`);
  assert.ok(resTiny.diagnostics.some((d) => d.code === 'RESULT_ENVELOPE_EXCEEDS_MINIMUM_BUDGET'));
});
