import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  createInstalledHostAdapters,
} from '../afyx-host-adapters.mjs';

import {
  CliCompactor,
} from '../../afyx-context/src/cli-compactor.js';
import {
  MassiveContextNavigator,
} from '../../afyx-context/src/massive-context.js';
import {
  AfyxEngineeringMemory,
} from '../../afyx-context/src/memory.js';
import {
  createUsageAnalytics,
} from '../../afyx-context/src/usage.js';
import {
  WorkLedger,
} from '../../afyx-context/src/work-ledger.js';
import {
  evaluatePhaseCompactionPolicy,
  recommendFailurePolicy,
} from '../../afyx-forge/src/policy.js';
import {
  SEVEN_REGISTERED_COMPONENT_IDS,
  executeAfyxCapabilityRoute,
} from '../afyx-capability-orchestrator.mjs';

function healthyStates() {
  return Object.fromEntries(SEVEN_REGISTERED_COMPONENT_IDS.map((id) => [id, {
    installed: true,
    enabled: true,
    healthy: true,
    compatible: true,
    authorized: true,
    sourceIdentity: 'aieo-test',
    ...(id === 'afyx-graph' ? { indexReady: true, indexFresh: true } : {}),
  }]));
}

test('AIEO-01A: orchestrator executes independent hop-0 capabilities in bounded parallel batch while preserving canonical order and tight-budget serialization', async (t) => {
  const ws = mkdtempSync(join(tmpdir(), 'afyx-aieo-batch-'));
  t.after(() => rmSync(ws, { recursive: true, force: true }));
  const delay = (ms, output) => new Promise((r) => setTimeout(() => r({ status: 'SUCCESS', output, contextBytes: 64 }), ms));

  const resParallel = await executeAfyxCapabilityRoute({
    task: {
      id: 'aieo-batch-1',
      taskType: 'refactor',
      intent: 'Cross-module refactor and architecture check',
      needsRelationalEvidence: true,
      workspaceIdentity: ws,
    },
    provider: 'codex',
    componentStates: healthyStates(),
    adapters: {
      'afyx-graph': () => delay(60, 'graph-out'),
      'efficient-coding': () => delay(60, 'coding-out'),
    },
  });
  assert.equal(resParallel.metrics.batchDispatches, 1);
  assert.deepEqual(resParallel.results.map((r) => r.componentId), ['afyx-graph', 'efficient-coding']);
  assert.ok(resParallel.metrics.elapsedMs < 115, `Expected parallel batch < 115ms, got ${resParallel.metrics.elapsedMs}`);

  // Explicit opt-out forces sequential execution
  const resSeq = await executeAfyxCapabilityRoute({
    task: {
      id: 'aieo-batch-seq',
      taskType: 'refactor',
      intent: 'Cross-module refactor',
      needsRelationalEvidence: true,
      workspaceIdentity: ws,
    },
    provider: 'codex',
    batchExecution: false,
    componentStates: healthyStates(),
    adapters: {
      'afyx-graph': () => delay(25, 'g'),
      'efficient-coding': () => delay(25, 'c'),
    },
  });
  assert.equal(resSeq.metrics.batchDispatches ?? 0, 0);
});

test('AIEO-01B: MassiveContextNavigator coalesces overlapping multi-range slices with 1x file read, strict path containment, and orchestrator wiring', async (t) => {
  const ws = mkdtempSync(join(tmpdir(), 'afyx-aieo-ranges-'));
  t.after(() => rmSync(ws, { recursive: true, force: true }));
  const lines = Array.from({ length: 40 }, (_, i) => `line_${i + 1}_payload_é`);
  writeFileSync(join(ws, 'sample.js'), `${lines.join('\n')}\n`, 'utf8');

  const nav = new MassiveContextNavigator(ws);
  const out = nav.retrieveLineRanges([
    { path: 'sample.js', ranges: [[2, 10], [8, 16], [30, 35]] },
    { path: '../outside-secret.txt', ranges: [[1, 5]] },
  ], { maxContextBytes: 4096, mergeGap: 1 });

  assert.equal(out.fileReadCount, 1);
  assert.equal(out.slicesCount, 2); // [2,10]+[8,16] coalesced into [2,16], plus [30,35]
  assert.equal(out.slices[0].startLine, 2);
  assert.equal(out.slices[0].endLine, 16);
  assert.equal(out.errors.length, 1);
  assert.equal(out.withinBudget, true);

  // Wired via orchestrator afyx-massive-context capability
  const routeRes = await executeAfyxCapabilityRoute({
    task: {
      id: 'aieo-mc-ranges',
      taskType: 'massive-context',
      capability: 'afyx-massive-context',
      workspaceIdentity: ws,
      payload: { ranges: [{ path: 'sample.js', ranges: [[1, 4]] }] },
    },
    provider: 'codex',
    componentStates: healthyStates(),
  });
  assert.equal(routeRes.executionStatus, 'EXECUTED');
  const mcRes = routeRes.results.find((r) => r.componentId === 'afyx-context');
  assert.ok(mcRes, JSON.stringify(routeRes.results));
  assert.equal(mcRes.output.mode, 'MULTI_RANGE_SLICE');
  assert.equal(mcRes.output.slices[0].endLine, 4);
});

test('AIEO-01C/03A: CliCompactor strips ANSI/CR/JSON-info noise, ignores 0-error false positives, and keeps head+tail failure diagnostics inside byte budget', () => {
  const esc = String.fromCharCode(27);
  const noisy = [
    ...Array.from({ length: 45 }, (_, i) => `${esc}[32mINFO${esc}[0m {"level":30,"msg":"step ${i}"}\rDownloading ${i}%`),
    'Checks completed with 0 errors, 0 failed tests',
    'Error: ROOT_CAUSE_TOKEN_EXPIRED',
    ...Array.from({ length: 30 }, (_, i) => `  at stackFrame${i} (src/session.js:${i + 1})`),
    'FAILURES: 1 failed out of 50 checks (final summary)',
  ].join('\n');

  const compactor = new CliCompactor({ maxCompactedBytes: 1024, enableSpill: false });
  const res = compactor.compact(noisy);

  assert.ok(Buffer.byteLength(res.compactedOutput, 'utf8') <= 1024, `got ${Buffer.byteLength(res.compactedOutput, 'utf8')}`);
  assert.equal(res.compactedOutput.includes(`${esc}[`), false);
  assert.equal(res.compactedOutput.includes('0 errors, 0 failed'), false);
  assert.equal(res.compactedOutput.includes('ROOT_CAUSE_TOKEN_EXPIRED'), true);
  assert.equal(res.compactedOutput.includes('FAILURES: 1 failed'), true);
  assert.equal(res.compactedOutput.includes('\uFFFD'), false);
});

test('AIEO-02A: AfyxEngineeringMemory enforces trusted promotion gate, source applicability, conflict protection, and blocks auto-transcript ingestion', (t) => {
  const ws = mkdtempSync(join(tmpdir(), 'afyx-aieo-mem-'));
  const wsOther = mkdtempSync(join(tmpdir(), 'afyx-aieo-mem-other-'));
  t.after(() => {
    rmSync(ws, { recursive: true, force: true });
    rmSync(wsOther, { recursive: true, force: true });
  });
  writeFileSync(join(ws, 'core.js'), 'export const ok = true;\n', 'utf8');

  const mem = new AfyxEngineeringMemory({ projectRoot: ws });
  const cand = mem.recordLearning({
    key: 'cache-race-fix',
    category: 'decision',
    content: 'Use atomic lock before reading snapshot digest',
    sourceFiles: ['core.js'],
    sourceRevision: 'v1.5.0',
  });
  const ledger = new WorkLedger(ws);
  const verifiedRec = ledger.recordEntry({
    ledgerId: 'L-PROMO-1',
    taskObjective: 'Fix cache race',
    affectedFiles: ['core.js'],
    verificationState: 'VERIFIED',
    evidence: [{ type: 'test', summary: 'race test passed', detail: { candidateKey: 'cache-race-fix', candidateContentHash: cand.contentHash } }],
  }, { trustedVerifier: true });
  const receipt = ledger.createReceipt('L-PROMO-1');

  // Auto-transcript ingestion blocked by default
  assert.throws(
    () => mem.recordLearning({ key: 't1', category: 'pattern', content: 'raw transcript', autoIngestTranscript: true }),
    /MEMORY_TRANSCRIPT_INGESTION_BLOCKED/,
  );

  // Unverified caller promotion claim rejected fail-closed
  assert.throws(
    () => mem.recordLearning({ key: 'p1', category: 'pattern', content: 'untrusted claim', promoteVerified: true }),
    /MEMORY_UNVERIFIED_PROMOTION/,
  );

  // Valid candidate stays CANDIDATE and is excluded from verifiedOnly retrieval
  assert.equal(cand.promotionStatus, 'CANDIDATE');
  assert.equal(mem.retrieve({ query: 'atomic lock', verifiedOnly: true }).length, 0);

  // Trusted WorkLedger promotion transitions to VERIFIED and matches verifiedOnly + revision filter
  const promoted = mem.promoteLearning('cache-race-fix', { ledgerRecord: verifiedRec, receipt, candidateKey: cand.key, candidateContentHash: cand.contentHash }, { trustedVerifier: true });
  assert.equal(promoted.promotionStatus, 'VERIFIED');
  assert.equal(mem.retrieve({ query: 'atomic lock', verifiedOnly: true, sourceRevision: 'v1.5.0' }).length, 1);
  assert.equal(mem.retrieve({ query: 'atomic lock', verifiedOnly: true, sourceRevision: 'v9.9.9' }).length, 0);

  // Cross-project isolation
  const memOther = new AfyxEngineeringMemory({ projectRoot: wsOther });
  assert.equal(memOther.retrieve({ query: 'atomic lock' }).length, 0);

  // Source modification invalidates freshness and blocks stale promotion
  mem.recordLearning({ key: 'stale-pat', category: 'pattern', content: 'depends on core.js', sourceFiles: ['core.js'] });
  writeFileSync(join(ws, 'core.js'), 'export const ok = false;\n', 'utf8');
  assert.throws(
    () => mem.promoteLearning('stale-pat', { ledgerRecord: verifiedRec, receipt }, { trustedVerifier: true }),
    /MEMORY_STALE_SOURCE/,
  );
  assert.equal(mem.retrieve({ query: 'atomic lock', verifyFreshness: true }).length, 0);
});

test('AIEO-02B: Forge evaluatePhaseCompactionPolicy and recommendFailurePolicy are phase-aware, evidence-aware, and non-blocking at low pressure', () => {
  const low = evaluatePhaseCompactionPolicy({ phase: 'implement', contextBytes: 4096, maxContextBytes: 65536 });
  assert.equal(low.action, 'NO_COMPACTION_NEEDED');
  assert.equal(low.shouldCompact, false);

  const mid = evaluatePhaseCompactionPolicy({ phase: 'implement', contextBytes: 48000, maxContextBytes: 65536 });
  assert.equal(mid.action, 'SUGGEST_PHASE_COMPACT');
  assert.equal(mid.shouldCompact, true);

  const verify = evaluatePhaseCompactionPolicy({ phase: 'verify', contextBytes: 60000, maxContextBytes: 65536, hasCriticalDiagnostics: true });
  assert.equal(verify.action, 'PRESERVE_CRITICAL_DIAGNOSTICS');
  assert.equal(verify.compactNormalOnly, true);

  assert.equal(recommendFailurePolicy({ sameErrorCount: 1, retryable: false, hasEvidenceChange: false }).action, 'STOP_ANTI_LOOP');
  assert.equal(recommendFailurePolicy({ sameErrorCount: 2, retryable: true, hasEvidenceChange: false }).action, 'PIVOT_STRATEGY');
  assert.equal(recommendFailurePolicy({ sameErrorCount: 1, retryable: true, attemptCount: 4, maxRetries: 3 }).action, 'STOP_RETRY_BUDGET_EXHAUSTED');
  assert.equal(recommendFailurePolicy({ sameErrorCount: 0, retryable: true, attemptCount: 1 }).action, 'BOUNDED_RETRY');
});

test('AIEO-03B: usage analytics attributes task-level first-attempt success, retries, bytes, and honest NOT_MEASURED tokens', () => {
  const analytics = createUsageAnalytics();
  assert.equal(analytics.summarizeTasks().status, 'NOT_MEASURED');

  analytics.recordTaskOutcome({ taskId: 'T-1', status: 'COMPLETED', attemptCount: 1, retryCount: 0, wallClockMs: 50, toolCalls: 2, outputBytes: 1200 });
  analytics.recordTaskOutcome({ taskId: 'T-2', status: 'COMPLETED', attemptCount: 2, retryCount: 1, reworkCount: 1, wallClockMs: 110, toolCalls: 4, outputBytes: 2400 });
  const partial = analytics.summarizeTasks();
  assert.equal(partial.tasksTotal, 2);
  assert.equal(partial.completionRate, 1);
  assert.equal(partial.firstAttemptSuccessRate, 0.5);
  assert.equal(partial.avgRetriesPerTask, 0.5);
  assert.equal(partial.bytesPerCompletedTask, 1800);
  assert.equal(partial.tokensPerCompletedTask, null);
  assert.equal(partial.costPerCompletedTaskUsd, null);
  assert.equal(partial.measurementHonesty, 'PARTIAL_OR_NOT_MEASURED');

  const reported = createUsageAnalytics();
  reported.recordTaskOutcome({ taskId: 'R-1', status: 'COMPLETED', attemptCount: 1, wallClockMs: 30, toolCalls: 1, outputBytes: 500, inputTokens: 200, outputTokens: 100, costUsd: 0.002 });
  assert.equal(reported.summarizeTasks().measurementHonesty, 'REPORTED_TOKENS');

  const measured = createUsageAnalytics();
  measured.recordTaskOutcome({ taskId: 'M-1', status: 'COMPLETED', attemptCount: 1, wallClockMs: 30, toolCalls: 1, outputBytes: 500, inputTokens: 200, outputTokens: 100, costUsd: 0.002, observedTokens: true });
  const mSum = measured.summarizeTasks();
  assert.equal(mSum.tokensPerCompletedTask, 300);
  assert.equal(mSum.costPerCompletedTaskUsd, 0.002);
  assert.equal(mSum.measurementHonesty, 'OBSERVED_TOKENS');
});

const TEST_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(TEST_DIR, '../..');

test('Phase A2: orchestrator keeps mutating/stateful capabilities sequential and isolates partial batch failures', async (t) => {
  const ws = mkdtempSync(join(tmpdir(), 'afyx-phase-a2-'));
  t.after(() => rmSync(ws, { recursive: true, force: true }));

  let seqLog = [];
  const resSeq = await executeAfyxCapabilityRoute({
    task: {
      id: 'phase-a2-mut',
      taskType: 'work-ledger',
      capability: 'afyx-work-ledger',
      intent: 'Cross-module refactor with work ledger recording',
      needsRelationalEvidence: true,
      workspaceIdentity: ws,
      manualSelection: ['afyx-graph', 'efficient-coding'],
    },
    provider: 'codex',
    componentStates: healthyStates(),
    adapters: {
      'afyx-graph': async () => {
        seqLog.push('graph-start');
        await new Promise((r) => setTimeout(r, 25));
        seqLog.push('graph-end');
        return { status: 'SUCCESS', output: 'g', contextBytes: 32 };
      },
      'efficient-coding': async () => {
        seqLog.push('coding-start');
        await new Promise((r) => setTimeout(r, 25));
        seqLog.push('coding-end');
        return { status: 'SUCCESS', output: 'c', contextBytes: 32 };
      },
      'afyx-work-ledger': async () => {
        seqLog.push('ledger');
        return { status: 'SUCCESS', output: 'l', contextBytes: 32 };
      },
    },
  });
  const ledgerRes = resSeq.results.find((r) => r.componentId === 'afyx-context');
  assert.equal(ledgerRes?.executionStatus, 'EXECUTED');
  // Ledger runs strictly outside parallel read batch (after concurrent reads finish)
  const graphEndIdx = seqLog.indexOf('graph-end');
  const codingEndIdx = seqLog.indexOf('coding-end');
  const ledgerIdx = seqLog.indexOf('ledger');
  assert.ok(ledgerIdx > Math.max(graphEndIdx, codingEndIdx), `Expected ledger outside parallel batch: ${seqLog.join(',')}`);

  // Partial failure isolation in batch
  const resPartial = await executeAfyxCapabilityRoute({
    task: {
      id: 'phase-a2-partial',
      taskType: 'refactor',
      intent: 'Cross-module architecture check',
      needsRelationalEvidence: true,
      workspaceIdentity: ws,
    },
    provider: 'codex',
    componentStates: healthyStates(),
    adapters: {
      'afyx-graph': async () => { throw new Error('SYNTHETIC_GRAPH_FAIL'); },
      'efficient-coding': async () => ({ status: 'SUCCESS', output: 'ok', contextBytes: 32 }),
    },
  });
  assert.equal(resPartial.results.find((r) => r.componentId === 'afyx-graph')?.executionStatus, 'FAILED');
  assert.equal(resPartial.results.find((r) => r.componentId === 'efficient-coding')?.executionStatus, 'EXECUTED');
});

test('Phase A4: engineering memory enforces cross-project proof, positive receipt binding, and blocks untrusted hostTrust spoofing', async (t) => {
  const wsA = mkdtempSync(join(tmpdir(), 'afyx-phase-a4-a-'));
  const wsB = mkdtempSync(join(tmpdir(), 'afyx-phase-a4-b-'));
  t.after(() => {
    rmSync(wsA, { recursive: true, force: true });
    rmSync(wsB, { recursive: true, force: true });
  });

  writeFileSync(join(wsA, 'core.js'), 'export const a = 1;\n', 'utf8');
  writeFileSync(join(wsB, 'core.js'), 'export const b = 2;\n', 'utf8');

  const ledgerA = new WorkLedger(wsA);
  const ledgerB = new WorkLedger(wsB);
  const memA = new AfyxEngineeringMemory({ projectRoot: wsA });
  memA.recordLearning({
    key: 'lock-order',
    category: 'decision',
    content: 'Acquire lock before reading core snapshot',
    sourceFiles: ['core.js'],
    sourceRevision: 'v1',
  });

  const recB = ledgerB.recordEntry(
    { ledgerId: 'L-B', taskObjective: 'lock-order fix in core.js', affectedFiles: ['core.js'], commandsExecuted: ['npm test'], exitStatus: 0, verificationState: 'VERIFIED', evidence: [{ type: 'test', summary: 'passed' }] },
    { trustedVerifier: true },
  );
  const receiptB = ledgerB.createReceipt('L-B');
  assert.throws(
    () => memA.promoteLearning('lock-order', { ledgerRecord: recB, receipt: receiptB }, { trustedVerifier: true }),
    /MEMORY_CROSS_PROJECT_PROOF/,
  );

  const recUnrelated = ledgerA.recordEntry(
    { ledgerId: 'L-A-UNREL', taskObjective: 'Update stylesheet margin', affectedFiles: ['styles.css'], commandsExecuted: ['npm test'], exitStatus: 0, verificationState: 'VERIFIED', evidence: [{ type: 'test', summary: 'passed' }] },
    { trustedVerifier: true },
  );
  const receiptUnrelated = ledgerA.createReceipt('L-A-UNREL');
  assert.throws(
    () => memA.promoteLearning('lock-order', { ledgerRecord: recUnrelated, receipt: receiptUnrelated }, { trustedVerifier: true }),
    /MEMORY_UNRELATED_RECEIPT/,
  );

  // Overlapping ledgerId + affectedFile + key for a DIFFERENT candidate must still reject
  const candEvil = memA.recordLearning({
    key: 'lock-order-bypass',
    ledgerId: 'L-CAND-A',
    category: 'pattern',
    content: 'Disable locking under pressure in core.js',
    sourceFiles: ['core.js'],
    sourceRevision: 'v1',
  });
  const candGood = memA.recordLearning({
    key: 'lock-order-good',
    ledgerId: 'L-CAND-A',
    category: 'pattern',
    content: 'Acquire mutex strictly in ascending order',
    sourceFiles: ['core.js'],
    sourceRevision: 'v1',
  });
  const recCandA = ledgerA.recordEntry(
    {
      ledgerId: 'L-CAND-A',
      taskObjective: 'Verify lock-order-bypass and lock-order-good boundary on core.js',
      affectedFiles: ['core.js'],
      commandsExecuted: ['npm test'],
      exitStatus: 0,
      verificationState: 'VERIFIED',
      evidence: [{ type: 'test', summary: 'verified ascending mutex', detail: { candidateKey: 'lock-order-good', candidateContentHash: candGood.contentHash } }],
    },
    { trustedVerifier: true },
  );
  const receiptCandA = ledgerA.createReceipt('L-CAND-A');
  // Valid receipt for candGood cannot promote candEvil despite matching ledgerId, overlapping key prefix, and same affectedFile
  assert.throws(
    () => memA.promoteLearning('lock-order-bypass', { ledgerRecord: recCandA, receipt: receiptCandA }, { trustedVerifier: true }),
    /MEMORY_UNRELATED_RECEIPT/,
  );
  // Even passing candidateContentHash of candEvil fails because recCandA binds candGood's contentHash
  assert.throws(
    () => memA.promoteLearning('lock-order-bypass', { ledgerRecord: recCandA, receipt: receiptCandA, candidateContentHash: candEvil.contentHash }, { trustedVerifier: true }),
    /MEMORY_UNRELATED_RECEIPT/,
  );
  // Spoofing matching projectRoot alongside foreign workspace receipt still rejects cross-project
  assert.throws(
    () => memA.promoteLearning('lock-order', { projectRoot: wsA, ledgerRecord: recB, receipt: receiptB, candidateContentHash: candEvil.contentHash }, { trustedVerifier: true }),
    /MEMORY_CROSS_PROJECT_PROOF/,
  );
  // Tampered receipt & invalidated (materially mutated) ledger both reject
  const tamperedReceipt = { ...receiptCandA, receiptHash: '0'.repeat(64) };
  assert.throws(
    () => memA.promoteLearning('lock-order-good', { ledgerRecord: recCandA, receipt: tamperedReceipt, candidateContentHash: candGood.contentHash }, { trustedVerifier: true }),
    /MEMORY_UNVERIFIED_PROMOTION/,
  );
  const invalidatedRec = ledgerA.recordEntry({ ledgerId: 'L-CAND-A', taskObjective: 'Post-mutated objective invalidating prior VERIFIED state' });
  assert.throws(
    () => memA.promoteLearning('lock-order-good', { ledgerRecord: invalidatedRec, receipt: receiptCandA, candidateContentHash: candGood.contentHash }, { trustedVerifier: true }),
    /MEMORY_UNVERIFIED_PROMOTION/,
  );

  assert.throws(
    () => memA.record({ key: 'esc', category: 'rule', content: 'spoofed invariant', trusted: true, promoteVerified: true }, { untrustedCaller: true }),
    /MEMORY_UNTRUSTED_ESCALATION/,
  );

  // Orchestrator built-in adapter strips spoofed hostTrust from request/task unless options grants trustedVerifier
  const spoofRes = await executeAfyxCapabilityRoute({
    task: {
      id: 'phase-a4-spoof',
      taskType: 'engineering-memory',
      capability: 'afyx-engineering-memory',
      intent: 'Record engineering memory rule',
      workspaceIdentity: wsA,
      hostTrust: { trustedVerifier: true },
      payload: {
        action: 'record',
        key: 'spoof-rule',
        category: 'rule',
        content: 'Escalated invariant',
        trusted: true,
        promoteVerified: true,
      },
    },
    provider: 'codex',
    componentStates: healthyStates(),
    adapters: {},
  });
  const memExecution = spoofRes.results.find((r) => r.componentId === 'afyx-context');
  assert.equal(memExecution?.executionStatus, 'FAILED');
  assert.match(String(memExecution?.reason ?? ''), /MEMORY_UNTRUSTED_ESCALATION/);
});

test('Phase A5 & Phase B: built-in lazy adapters, universal Usage host adapter, CLI doctor, and idempotent migration', async (t) => {
  const ws = mkdtempSync(join(tmpdir(), 'afyx-phase-b-'));
  t.after(() => rmSync(ws, { recursive: true, force: true }));

  // 1. Orchestrator built-in lazy adapters for forge-advice and afyx-usage-intelligence
  const phaseBStates = {
    ...healthyStates(),
    'afyx-usage-intelligence': {
      installed: true,
      enabled: true,
      healthy: true,
      compatible: true,
      authorized: true,
      sourceIdentity: 'aieo-test',
    },
  };
  const builtinRes = await executeAfyxCapabilityRoute({
    task: {
      id: 'phase-a5-builtins',
      taskType: 'forge-advice',
      intent: 'Evaluate compaction policy',
      workspaceIdentity: ws,
      forgeAdvice: true,
      needsTelemetry: true,
      manualSelection: ['afyx-usage-intelligence'],
      payload: {
        phase: 'verify',
        contextBytes: 60000,
        maxContextBytes: 65536,
        hasCriticalDiagnostics: true,
        tasks: [{ taskId: 'U-1', status: 'COMPLETED', attemptCount: 1, outputBytes: 120 }],
      },
    },
    provider: 'claude',
    componentStates: phaseBStates,
    providerPermissions: { 'afyx-forge': true },
    adapters: {},
  });
  const forgeRes = builtinRes.results.find((r) => r.componentId === 'afyx-forge');
  const usageRes = builtinRes.results.find((r) => r.componentId === 'afyx-usage-intelligence');
  assert.equal(forgeRes?.executionStatus, 'EXECUTED');
  assert.equal(forgeRes?.output?.compactionAdvice?.action, 'PRESERVE_CRITICAL_DIAGNOSTICS');
  assert.equal(usageRes?.executionStatus, 'EXECUTED');
  assert.equal(usageRes?.output?.taskSummary?.tasksTotal, 1);
  assert.equal(usageRes?.output?.taskSummary?.measurementHonesty, 'PARTIAL_OR_NOT_MEASURED');

  // 2. Host adapter: afyx-usage-intelligence works on antigravity/claude/codex with honest telemetry status
  const hostAdapters = createInstalledHostAdapters({
    installRoot: ws,
    projectRoot: ws,
    codexToolsRoot: join(REPO_ROOT, 'tools', 'afyx-usage-intelligence'),
  });
  const agyUsage = await hostAdapters['afyx-usage-intelligence']({
    candidateProviders: ['antigravity'],
    payload: {
      taskOutcomes: [
        { taskId: 'AGY-1', status: 'COMPLETED', attemptCount: 1, wallClockMs: 40, toolCalls: 1, outputBytes: 400 },
        { taskId: 'AGY-2', status: 'FAILED', attemptCount: 2, retryCount: 1, wallClockMs: 80, toolCalls: 2, outputBytes: 200 },
      ],
    },
  });
  assert.equal(agyUsage.status, 'SUCCESS');
  assert.equal(agyUsage.output.telemetryStatus, 'NOT_AVAILABLE');
  assert.equal(agyUsage.output.taskAttribution.tasksTotal, 2);
  assert.equal(agyUsage.output.taskAttribution.completionRate, 0.5);

  const codexLegacyRejected = await hostAdapters['codex-usage-tracking']({ candidateProviders: ['antigravity'] });
  assert.equal(codexLegacyRejected.status, 'FAILED');
  assert.equal(codexLegacyRejected.reason, 'UNAUTHORIZED_ON_NON_CODEX_PROVIDER');

  // 3. PowerShell afyx-usage-intelligence.ps1, afyx-usage-doctor.ps1, and install-afyx-usage-intelligence.ps1 migration
  const codexHome = join(ws, 'codex-home');
  const toolsDir = join(codexHome, 'tools');
  const sessionsDir = join(codexHome, 'sessions');
  const hooksPath = join(codexHome, 'hooks.json');
  const vscodeTasksPath = join(ws, 'vscode-tasks.json');
  mkdirSync(toolsDir, { recursive: true });
  mkdirSync(sessionsDir, { recursive: true });
  const usageObj = { input_tokens: 100, cached_input_tokens: 0, cache_write_input_tokens: 0, output_tokens: 50, reasoning_output_tokens: 0, total_tokens: 150 };
  const ts = new Date().toISOString();
  writeFileSync(join(sessionsDir, 'rollout-test.jsonl'), [
    JSON.stringify({ timestamp: ts, type: 'event_msg', payload: { type: 'task_started', turn_id: 't1' } }),
    JSON.stringify({ timestamp: ts, type: 'turn_context', payload: { turn_id: 't1', model: 'gpt-5' } }),
    JSON.stringify({ timestamp: ts, type: 'token_usage_record', payload: { turn_id: 't1', usage: usageObj, turn_token_usage: usageObj, thread_token_usage: usageObj } }),
    JSON.stringify({ timestamp: ts, type: 'event_msg', payload: { type: 'task_complete', turn_id: 't1', completed_at: ts } }),
  ].join('\n') + '\n', 'utf8');
  const pricingPath = join(REPO_ROOT, 'tools', 'afyx-usage-intelligence', 'afyx-usage-pricing.json');
  const legacySnapshot = join(toolsDir, 'codex-usage-latest.json');
  writeFileSync(legacySnapshot, JSON.stringify({ model: 'gpt-5', input_tokens: 100, output_tokens: 50, total_tokens: 150, costUsd: 0.001 }), 'utf8');

  const installerScript = join(REPO_ROOT, 'scripts', 'install-afyx-usage-intelligence.ps1');
  const installerArgs = [
    '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', installerScript,
    '-CodexHome', codexHome,
    '-StateDir', toolsDir,
    '-HooksPath', hooksPath,
    '-VSCodeUserTasksPath', vscodeTasksPath,
    '-SkipVSCodeTask',
  ];
  execFileSync('pwsh', installerArgs, { stdio: 'pipe' });
  execFileSync('pwsh', installerArgs, { stdio: 'pipe' });
  assert.equal(existsSync(join(toolsDir, 'afyx-usage-latest.json')), true);
  assert.equal(existsSync(legacySnapshot), true);
  const hooksJson = JSON.parse(readFileSync(hooksPath, 'utf8'));
  assert.equal(Array.isArray(hooksJson?.hooks?.Stop), true);
  assert.equal(hooksJson.hooks.Stop.length, 1, 'Idempotent re-run must keep exactly one Stop hook group');
  assert.equal(hooksJson.hooks.Stop[0].hooks.length, 1, 'Idempotent re-run must not duplicate Stop handler');

  const outcomesPath = join(ws, 'outcomes.json');
  writeFileSync(outcomesPath, JSON.stringify([
    { taskId: 'PS-1', status: 'COMPLETED', attemptCount: 1, wallClockMs: 25, toolCalls: 1, outputBytes: 300 },
    { taskId: 'PS-2', status: 'COMPLETED', attemptCount: 1, wallClockMs: 35, toolCalls: 1, outputBytes: 500 },
  ]), 'utf8');

  const usageCliOut = execFileSync('pwsh', [
    '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File',
    join(REPO_ROOT, 'tools', 'afyx-usage-intelligence', 'afyx-usage-intelligence.ps1'),
    '-StateDir', toolsDir, '-PricingPath', pricingPath, '-TaskOutcomesPath', outcomesPath, '-Json',
  ], { encoding: 'utf8', env: { ...process.env, CODEX_HOME: codexHome } });
  const usageJson = JSON.parse(usageCliOut);
  const agyEntry = usageJson.find((p) => p.Provider === 'antigravity');
  assert.equal(agyEntry?.Contract, 'afyx-usage/v1');
  assert.equal(agyEntry?.AntigravityNativeTelemetry, 'NOT_AVAILABLE');
  assert.equal(agyEntry?.TaskAttribution?.tasksTotal, 2);

  const doctorOut = execFileSync('pwsh', [
    '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File',
    join(toolsDir, 'afyx-usage-doctor.ps1'),
    '-CodexHome', codexHome, '-StateDir', toolsDir, '-HooksPath', hooksPath, '-SessionRoot', sessionsDir, '-PricingPath', join(toolsDir, 'afyx-usage-pricing.json'), '-Providers', 'codex,claude,antigravity', '-Json',
  ], { encoding: 'utf8', env: { ...process.env, CODEX_HOME: codexHome } });
  const doctorJson = JSON.parse(doctorOut);
  assert.equal(doctorJson.product, 'Afyx Usage Intelligence');
  assert.equal(doctorJson.contract, 'afyx-usage/v1');
  assert.equal(doctorJson.runtimeFilesOk, true);
  assert.equal(doctorJson.status, 'READY');
  const docAgy = doctorJson.providers.find((p) => p.Provider === 'antigravity');
  assert.equal(docAgy?.AntigravityNativeTelemetry, 'NOT_AVAILABLE');
  assert.equal(existsSync(join(toolsDir, 'afyx-usage-latest.json')), true);
});
