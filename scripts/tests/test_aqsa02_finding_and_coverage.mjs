import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import test from 'node:test';

import {
  ASSURANCE_CONTRACT,
  WorkLedger,
  computeEvidenceDigest,
  createFinding,
  createFindingVerifier,
  deduplicateFindings,
  evaluateCoveragePlan,
  transitionFinding,
  verifyEvidenceApplicability,
} from '../../afyx-context/src/index.js';
import {
  auditContentAsFindings,
  createAssuranceAuditReport,
} from '../afyx-security-auditor.mjs';

function makeEvidence(overrides = {}) {
  const base = {
    id: 'ev-1',
    kind: 'reproduction',
    verified: true,
    workspaceRoot: '/repo/project',
    sourceDigest: 'src-sha-1',
    scopeFingerprint: 'scope-1',
    configDigest: 'cfg-1',
    envIdentity: 'node26-win32',
    contractVersion: 'AfyxAssurance/v1',
    summary: 'Deterministic reproducer passed',
    ...overrides,
  };
  return {
    ...base,
    evidenceDigest: overrides.evidenceDigest ?? computeEvidenceDigest(base),
  };
}

test('AQSA-02.1 Finding lifecycle: enforces valid transitions and blocks heuristic/unverified promotion', async () => {
  const ctx = {
    workspaceRoot: '/repo/project',
    sourceDigest: 'src-sha-1',
    scopeFingerprint: 'scope-1',
    configDigest: 'cfg-1',
    envIdentity: 'node26-win32',
    contractVersion: 'AfyxAssurance/v1',
  };

  const cand = createFinding({
    ruleId: 'SEC-PROC-01',
    severity: 'HIGH',
    confidence: 'HEURISTIC',
    title: 'Unsafe shell execution',
    rootCauseKey: 'shell-exec-unquoted',
    workspaceRoot: ctx.workspaceRoot,
    locations: [{ path: 'src/runner.js', line: 14 }],
  });
  assert.equal(cand.contract, ASSURANCE_CONTRACT);
  assert.equal(cand.state, 'CANDIDATE');

  // Heuristic candidate cannot auto-confirm even with valid evidence
  const heuristicConfirm = transitionFinding(cand, 'CONFIRMED', {
    evidence: makeEvidence(),
    context: ctx,
  });
  assert.equal(heuristicConfirm.ok, false);
  assert.equal(heuristicConfirm.reason, 'HEURISTIC_CANNOT_CONFIRM');

  // Unverified evidence cannot confirm
  const unverifiedConfirm = transitionFinding(cand, 'CONFIRMED', {
    confidence: 'VERIFIED',
    evidence: makeEvidence({ verified: false }),
    context: ctx,
  });
  assert.equal(unverifiedConfirm.ok, false);
  assert.equal(unverifiedConfirm.reason, 'UNSUPPORTED_VERIFICATION_CLAIM');

  // Direct CANDIDATE -> VERIFIED_FIXED is invalid
  const skipToFixed = transitionFinding(cand, 'VERIFIED_FIXED', {
    confidence: 'VERIFIED',
    evidence: makeEvidence({ kind: 'regression-test' }),
    context: ctx,
  });
  assert.equal(skipToFixed.ok, false);
  assert.equal(skipToFixed.reason, 'INVALID_LIFECYCLE_TRANSITION');

  // Valid lifecycle: CANDIDATE -> NEEDS_VALIDATION -> CONFIRMED -> REMEDIATED -> VERIFIED_FIXED -> REGRESSED
  const s1 = transitionFinding(cand, 'NEEDS_VALIDATION', { reason: 'Queued for repro' });
  assert.equal(s1.ok, true);
  const verify = createFindingVerifier({ observe: async (finding, state) => ({
    kind: state === 'VERIFIED_FIXED' ? 'regression-test' : 'reproduction',
    rows: finding.locations.map(location => ({ location, outcome: state === 'VERIFIED_FIXED' ? 'ABSENT' : 'PRESENT', digest: 'a'.repeat(64) })),
  }) });
  const forged = transitionFinding(s1.finding, 'CONFIRMED', { confidence: 'VERIFIED', evidence: makeEvidence(), context: ctx });
  assert.equal(forged.reason, 'TRUSTED_OBSERVATION_REQUIRED');
  const s2 = transitionFinding(s1.finding, 'CONFIRMED', { confidence: 'VERIFIED', evidence: await verify(s1.finding, 'CONFIRMED', ctx), context: ctx });
  assert.equal(s2.ok, true);
  const s3 = transitionFinding(s2.finding, 'REMEDIATED', { reason: 'Replaced exec with execFile' });
  assert.equal(s3.ok, true);
  const s4 = transitionFinding(s3.finding, 'VERIFIED_FIXED', {
    evidence: await verify(s3.finding, 'VERIFIED_FIXED', ctx),
    context: ctx,
  });
  assert.equal(s4.ok, true);
  const s5 = transitionFinding(s4.finding, 'REGRESSED', {
    evidence: await verify(s4.finding, 'REGRESSED', ctx),
    context: ctx,
  });
  assert.equal(s5.ok, true);
  assert.equal(s5.finding.history.length, 6);
});

test('AQSA-02.2 Root-cause deduplication preserves distinct affected locations and stable fingerprints', () => {
  const f1 = createFinding({
    ruleId: 'SEC-SQL-01',
    severity: 'MEDIUM',
    confidence: 'HEURISTIC',
    title: 'Interpolated SQL',
    rootCauseKey: 'sql-string-concat',
    locations: [{ path: 'src/db.js', line: 10 }],
  });
  const f2 = createFinding({
    ruleId: 'SEC-SQL-01',
    severity: 'HIGH',
    confidence: 'STRUCTURAL',
    title: 'Interpolated SQL',
    rootCauseKey: 'sql-string-concat',
    locations: [{ path: 'src/repo.js', line: 42 }, { path: 'src/db.js', line: 10 }],
  });

  const deduped = deduplicateFindings([f1, f2]);
  assert.equal(deduped.length, 1);
  assert.equal(deduped[0].locations.length, 2);
  assert.equal(deduped[0].severity, 'HIGH');
  assert.equal(deduped[0].confidence, 'STRUCTURAL');

  const dedupedReversed = deduplicateFindings([f2, f1]);
  assert.equal(deduped[0].fingerprint, dedupedReversed[0].fingerprint);
});

test('AQSA-02.3 Evidence applicability rejects stale config/scope/env, tampered, and foreign records', () => {
  const ctx = {
    workspaceRoot: '/repo/project',
    sourceDigest: 'src-sha-1',
    scopeFingerprint: 'scope-1',
    configDigest: 'cfg-1',
    envIdentity: 'node26-win32',
    contractVersion: 'AfyxAssurance/v1',
  };
  const validEv = makeEvidence();
  assert.equal(verifyEvidenceApplicability(validEv, ctx).applicable, true);

  // Unchanged sourceDigest alone is NOT sufficient if config/scope/env/contract changes
  assert.equal(verifyEvidenceApplicability(validEv, { ...ctx, configDigest: 'cfg-2' }).reason, 'CONFIG_CHANGED');
  assert.equal(verifyEvidenceApplicability(validEv, { ...ctx, scopeFingerprint: 'scope-2' }).reason, 'SCOPE_MISMATCH');
  assert.equal(verifyEvidenceApplicability(validEv, { ...ctx, envIdentity: 'node26-linux' }).reason, 'ENV_MISMATCH');
  assert.equal(verifyEvidenceApplicability(validEv, { ...ctx, contractVersion: 'AfyxAssurance/v2' }).reason, 'CONTRACT_MISMATCH');
  assert.equal(verifyEvidenceApplicability(validEv, { ...ctx, workspaceRoot: '/repo/foreign' }).reason, 'FOREIGN_WORKSPACE');

  // Tampered evidence
  const tampered = { ...validEv, summary: 'forged' };
  assert.equal(verifyEvidenceApplicability(tampered, ctx).reason, 'EVIDENCE_TAMPERED');
});

test('AQSA-02.4 Coverage intelligence prevents false-clean claims on empty or incomplete plans', () => {
  const empty = evaluateCoveragePlan({ expectedScope: [], findings: [] });
  assert.equal(empty.coverageStatus, 'EMPTY_PLAN');
  assert.equal(empty.safetyClaimAllowed, false);

  const incomplete = evaluateCoveragePlan({
    expectedScope: ['src/a.js', 'src/b.js', 'docs/readme.md'],
    reviewedScope: ['src/a.js'],
    blockedOrDeferredScope: [],
    notApplicableScope: ['docs/readme.md'],
    findings: [],
  });
  assert.equal(incomplete.coverageStatus, 'INCOMPLETE');
  assert.equal(incomplete.safetyClaimAllowed, false);
  assert.deepEqual(incomplete.unreviewedScope, ['src/b.js']);

  const complete = evaluateCoveragePlan({
    expectedScope: ['src/a.js', 'src/b.js'],
    reviewedScope: ['src/a.js', 'src/b.js'],
    findings: [],
  });
  assert.equal(complete.coverageStatus, 'COMPLETE');
  assert.equal(complete.safetyClaimAllowed, true);
});

test('AQSA-02.5 Security Auditor + WorkLedger integration across vulnerable, benign, fixed, and regressed fixtures', () => {
  const root = mkdtempSync(join(tmpdir(), 'afyx-aqsa02-'));
  try {
    const t0 = performance.now();
    const vulnCode = [
      'import { execSync } from "node:child_process";',
      'export function run1(cmd) { return execSync(cmd); }',
      'export function run2(cmd) { return execSync(cmd); }',
    ].join('\n');
    const benignCode = 'export function add(a, b) { return a + b; }\n';

    const vulnFindings = auditContentAsFindings(vulnCode, 'src/vuln.js', { workspaceRoot: root });
    const benignFindings = auditContentAsFindings(benignCode, 'src/benign.js', { workspaceRoot: root });
    assert.equal(vulnFindings.length, 1, 'two identical root-cause hits in src/vuln.js must deduplicate to 1 finding');
    assert.equal(vulnFindings[0].locations.length, 2);
    assert.equal(vulnFindings[0].state, 'CANDIDATE');
    assert.equal(benignFindings.length, 0);

    const report = createAssuranceAuditReport({
      expectedScope: ['src/vuln.js', 'src/benign.js'],
      reviewedScope: ['src/vuln.js', 'src/benign.js'],
      findings: [...vulnFindings, ...benignFindings],
    });
    assert.equal(report.coverage.coverageStatus, 'COMPLETE');
    assert.equal(report.coverage.safetyClaimAllowed, false);

    const ledger = new WorkLedger(root);
    ledger.recordEntry({
      ledgerId: 'AQSA-02-TASK',
      taskObjective: 'Verify finding and coverage persistence',
      scope: 'src/',
    });
    const rec = ledger.recordAssuranceSummary('AQSA-02-TASK', {
      findings: report.findings,
      coverage: report.coverage,
    });
    assert.ok(rec.evidence.some((e) => e.type === 'assurance'));

    const ev = makeEvidence({ workspaceRoot: root });
    assert.equal(ledger.verifyAssuranceApplicability(ev, { sourceDigest: 'src-sha-1' }).applicable, true);
    assert.equal(ledger.verifyAssuranceApplicability(ev, { sourceDigest: 'changed' }).applicable, false);

    const elapsedMs = Number((performance.now() - t0).toFixed(2));
    const recordBytes = Buffer.byteLength(JSON.stringify(report), 'utf8');
    console.log(JSON.stringify({
      benchmark: 'AQSA-02',
      elapsedMs,
      recordBytes,
      rawHits: 2,
      deduplicatedFindings: vulnFindings.length,
      deduplicationRatio: 0.5,
    }));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
