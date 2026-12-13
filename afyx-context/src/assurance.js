/**
 * AFYX Unified Finding, Evidence & Coverage Intelligence (AfyxAssurance/v1).
 *
 * Original AFYX-native contract providing:
 * - Stable finding identity, fingerprint, root-cause grouping, and distinct locations
 * - Fail-closed finding lifecycle transitions (blocking heuristic auto-confirmation)
 * - Coverage unit tracking distinguishing expected, reviewed, blocked/deferred, unreviewed, and N/A
 * - Multi-dimensional evidence applicability (sourceDigest, scope, config, env, contract, integrity)
 */

import { sha256Bytes } from './artifact-lineage.js';

export const ASSURANCE_CONTRACT = 'AfyxAssurance/v1';

export const FINDING_STATES = Object.freeze([
  'CANDIDATE',
  'NEEDS_VALIDATION',
  'CONFIRMED',
  'REJECTED',
  'REMEDIATED',
  'VERIFIED_FIXED',
  'REGRESSED',
]);

export const FINDING_SEVERITIES = Object.freeze(['CRITICAL', 'HIGH', 'MEDIUM', 'LOW']);
export const FINDING_CONFIDENCES = Object.freeze(['HEURISTIC', 'STRUCTURAL', 'VERIFIED']);
export const VERIFIED_EVIDENCE_KINDS = new Set([
  'reproduction',
  'differential-test',
  'regression-test',
  'static-proof',
]);

const SEVERITY_RANK = Object.freeze({ CRITICAL: 4, HIGH: 3, MEDIUM: 2, LOW: 1 });
const CONFIDENCE_RANK = Object.freeze({ VERIFIED: 3, STRUCTURAL: 2, HEURISTIC: 1 });

const ALLOWED_TRANSITIONS = Object.freeze({
  CANDIDATE: new Set(['NEEDS_VALIDATION', 'CONFIRMED', 'REJECTED']),
  NEEDS_VALIDATION: new Set(['CONFIRMED', 'REJECTED']),
  CONFIRMED: new Set(['REMEDIATED', 'REJECTED']),
  REMEDIATED: new Set(['VERIFIED_FIXED', 'REGRESSED']),
  VERIFIED_FIXED: new Set(['REGRESSED']),
  REGRESSED: new Set(['REMEDIATED', 'CONFIRMED']),
  REJECTED: new Set([]),
});

function digestJson(value) {
  return sha256Bytes(Buffer.from(JSON.stringify(value), 'utf8'));
}

function normPath(value) {
  return String(value || '').replace(/\\/g, '/').trim();
}

export function computeFindingFingerprint({ ruleId, rootCauseKey, locations = [] }) {
  const canonicalLocations = [...locations]
    .map((loc) => `${normPath(loc.path)}:${loc.line || 0}:${loc.symbol || ''}`)
    .sort();
  return digestJson({
    ruleId: String(ruleId || 'UNKNOWN'),
    rootCauseKey: String(rootCauseKey || ''),
    locations: canonicalLocations,
  }).slice(0, 32);
}

export function computeEvidenceDigest(evidence) {
  return digestJson({
    id: evidence.id,
    kind: evidence.kind,
    verified: evidence.verified === true,
    sourceDigest: evidence.sourceDigest,
    scopeFingerprint: evidence.scopeFingerprint,
    configDigest: evidence.configDigest,
    envIdentity: evidence.envIdentity,
    contractVersion: evidence.contractVersion,
    summary: evidence.summary || '',
  });
}

export function createFinding(input) {
  if (!input || typeof input !== 'object') {
    throw new TypeError('Finding input must be an object.');
  }
  const ruleId = String(input.ruleId || '').trim();
  const title = String(input.title || '').trim();
  const rootCauseKey = String(input.rootCauseKey || `${ruleId}:${normPath(input.locations?.[0]?.path || '')}`).trim();
  if (!ruleId || !title) {
    throw new Error('Finding requires non-empty ruleId and title.');
  }
  const severity = FINDING_SEVERITIES.includes(input.severity) ? input.severity : 'MEDIUM';
  const confidence = FINDING_CONFIDENCES.includes(input.confidence) ? input.confidence : 'HEURISTIC';
  const locations = Array.isArray(input.locations)
    ? input.locations.map((loc) => ({
      path: normPath(loc.path),
      line: Number.isSafeInteger(loc.line) && loc.line > 0 ? loc.line : 1,
      ...(Number.isSafeInteger(loc.endLine) && loc.endLine >= (loc.line || 1) ? { endLine: loc.endLine } : {}),
      ...(typeof loc.symbol === 'string' && loc.symbol ? { symbol: loc.symbol } : {}),
    }))
    : [];

  // Heuristic candidates must never start as CONFIRMED or VERIFIED_FIXED.
  const initialState = input.state && FINDING_STATES.includes(input.state) ? input.state : 'CANDIDATE';
  if (initialState !== 'CANDIDATE' && initialState !== 'NEEDS_VALIDATION') {
    throw new Error(`UNSUPPORTED_INITIAL_STATE: findings must enter lifecycle as CANDIDATE or NEEDS_VALIDATION, got ${initialState}`);
  }

  const fingerprint = input.fingerprint || computeFindingFingerprint({ ruleId, rootCauseKey, locations });
  const finding = {
    contract: ASSURANCE_CONTRACT,
    id: input.id || `finding-${fingerprint.slice(0, 12)}`,
    fingerprint,
    ruleId,
    category: String(input.category || 'GENERAL'),
    title,
    rootCauseKey,
    severity,
    confidence,
    state: initialState,
    sourceIdentity: input.sourceIdentity || null,
    workspaceRoot: input.workspaceRoot ? normPath(input.workspaceRoot) : null,
    locations,
    evidence: [],
    history: [{
      from: null,
      to: initialState,
      at: input.createdAt || new Date().toISOString(),
      reason: 'INITIAL_DETECTION',
    }],
  };
  return finding;
}

export function verifyEvidenceApplicability(evidence, currentContext = {}) {
  if (!evidence || typeof evidence !== 'object') {
    return { applicable: false, reason: 'MALFORMED_RECORD' };
  }
  const required = ['id', 'kind', 'sourceDigest', 'scopeFingerprint', 'configDigest', 'envIdentity', 'contractVersion', 'evidenceDigest'];
  for (const field of required) {
    if (typeof evidence[field] !== 'string' || !evidence[field].trim()) {
      return { applicable: false, reason: 'MALFORMED_RECORD', field };
    }
  }
  const expectedDigest = computeEvidenceDigest(evidence);
  if (evidence.evidenceDigest !== expectedDigest) {
    return { applicable: false, reason: 'EVIDENCE_TAMPERED' };
  }
  if (currentContext.workspaceRoot && evidence.workspaceRoot && normPath(evidence.workspaceRoot) !== normPath(currentContext.workspaceRoot)) {
    return { applicable: false, reason: 'FOREIGN_WORKSPACE' };
  }
  if (currentContext.sourceDigest && evidence.sourceDigest !== currentContext.sourceDigest) {
    return { applicable: false, reason: 'STALE_SOURCE_DIGEST' };
  }
  if (currentContext.scopeFingerprint && evidence.scopeFingerprint !== currentContext.scopeFingerprint) {
    return { applicable: false, reason: 'SCOPE_MISMATCH' };
  }
  if (currentContext.configDigest && evidence.configDigest !== currentContext.configDigest) {
    return { applicable: false, reason: 'CONFIG_CHANGED' };
  }
  if (currentContext.envIdentity && evidence.envIdentity !== currentContext.envIdentity) {
    return { applicable: false, reason: 'ENV_MISMATCH' };
  }
  if (currentContext.contractVersion && evidence.contractVersion !== currentContext.contractVersion) {
    return { applicable: false, reason: 'CONTRACT_MISMATCH' };
  }
  return { applicable: true, reason: 'APPLICABLE' };
}

/**
 * Transition a finding through the AfyxAssurance/v1 lifecycle.
 * Rejects invalid transitions, heuristic auto-confirmation, and unverified/stale/tampered evidence.
 */
export function transitionFinding(finding, nextState, { reason = '', evidence = null, context = {}, confidence = null, at = null } = {}) {
  if (!finding || !FINDING_STATES.includes(finding.state)) {
    return { ok: false, reason: 'INVALID_FINDING_RECORD' };
  }
  if (!FINDING_STATES.includes(nextState)) {
    return { ok: false, reason: 'INVALID_TARGET_STATE' };
  }
  const allowed = ALLOWED_TRANSITIONS[finding.state];
  if (!allowed || !allowed.has(nextState)) {
    return { ok: false, reason: 'INVALID_LIFECYCLE_TRANSITION', from: finding.state, to: nextState };
  }

  const effectiveConfidence = confidence && FINDING_CONFIDENCES.includes(confidence) ? confidence : finding.confidence;

  if (nextState === 'CONFIRMED' || nextState === 'VERIFIED_FIXED') {
    if (effectiveConfidence === 'HEURISTIC') {
      return { ok: false, reason: 'HEURISTIC_CANNOT_CONFIRM' };
    }
    if (!evidence || evidence.verified !== true || !VERIFIED_EVIDENCE_KINDS.has(evidence.kind)) {
      return { ok: false, reason: 'UNSUPPORTED_VERIFICATION_CLAIM' };
    }
    const app = verifyEvidenceApplicability(evidence, context);
    if (!app.applicable) {
      return { ok: false, reason: app.reason };
    }
  }

  if (nextState === 'REGRESSED' && evidence) {
    const app = verifyEvidenceApplicability(evidence, context);
    if (!app.applicable) {
      return { ok: false, reason: app.reason };
    }
  }

  const nextEvidence = evidence ? [...finding.evidence, evidence] : [...finding.evidence];
  const nextHistory = [
    ...finding.history,
    {
      from: finding.state,
      to: nextState,
      at: at || new Date().toISOString(),
      reason: String(reason || `TRANSITION_${nextState}`),
      ...(evidence?.id ? { evidenceId: evidence.id } : {}),
    },
  ];

  return {
    ok: true,
    finding: {
      ...finding,
      confidence: effectiveConfidence,
      state: nextState,
      evidence: nextEvidence,
      history: nextHistory,
    },
  };
}

/**
 * Deduplicate findings by (ruleId, rootCauseKey) while preserving all distinct affected locations.
 */
export function deduplicateFindings(findings) {
  if (!Array.isArray(findings)) {
    throw new TypeError('findings must be an array.');
  }
  const grouped = new Map();
  for (const item of findings) {
    const key = `${item.ruleId}::${item.rootCauseKey}`;
    if (!grouped.has(key)) {
      grouped.set(key, {
        ...item,
        locations: [...(item.locations || [])],
        evidence: [...(item.evidence || [])],
        history: [...(item.history || [])],
      });
      continue;
    }
    const existing = grouped.get(key);
    const seenLocs = new Set(existing.locations.map((l) => `${normPath(l.path)}:${l.line}:${l.symbol || ''}`));
    for (const loc of item.locations || []) {
      const token = `${normPath(loc.path)}:${loc.line}:${loc.symbol || ''}`;
      if (!seenLocs.has(token)) {
        seenLocs.add(token);
        existing.locations.push(loc);
      }
    }
    if ((SEVERITY_RANK[item.severity] || 0) > (SEVERITY_RANK[existing.severity] || 0)) {
      existing.severity = item.severity;
    }
    if ((CONFIDENCE_RANK[item.confidence] || 0) > (CONFIDENCE_RANK[existing.confidence] || 0)) {
      existing.confidence = item.confidence;
    }
    existing.fingerprint = computeFindingFingerprint(existing);
  }
  return [...grouped.values()];
}

/**
 * Build bounded coverage intelligence distinguishing expected, reviewed,
 * blocked/deferred, unreviewed, and not-applicable scope.
 */
export function evaluateCoveragePlan({
  expectedScope = [],
  reviewedScope = [],
  blockedOrDeferredScope = [],
  notApplicableScope = [],
  findings = [],
} = {}) {
  const normList = (list) => [...new Set((Array.isArray(list) ? list : []).map(normPath).filter(Boolean))].sort();
  const expected = normList(expectedScope);
  const notApplicable = new Set(normList(notApplicableScope));
  const applicableExpected = expected.filter((u) => !notApplicable.has(u));
  const reviewedSet = new Set(normList(reviewedScope).filter((u) => applicableExpected.includes(u)));
  const blockedSet = new Set(normList(blockedOrDeferredScope).filter((u) => applicableExpected.includes(u) && !reviewedSet.has(u)));
  const unreviewed = applicableExpected.filter((u) => !reviewedSet.has(u) && !blockedSet.has(u));

  const coverageStatus = applicableExpected.length === 0
    ? 'EMPTY_PLAN'
    : (unreviewed.length === 0 && blockedSet.size === 0 ? 'COMPLETE' : 'INCOMPLETE');

  const unresolvedFindings = (Array.isArray(findings) ? findings : []).filter((f) =>
    ['CANDIDATE', 'NEEDS_VALIDATION', 'CONFIRMED', 'REGRESSED'].includes(f.state)
  );

  // Never treat empty plan, incomplete coverage, or absence of findings alone as proof of safety.
  const safetyClaimAllowed = coverageStatus === 'COMPLETE' && unresolvedFindings.length === 0;

  return {
    contract: ASSURANCE_CONTRACT,
    coverageStatus,
    safetyClaimAllowed,
    counts: {
      expected: applicableExpected.length,
      reviewed: reviewedSet.size,
      blockedOrDeferred: blockedSet.size,
      unreviewed: unreviewed.length,
      notApplicable: notApplicable.size,
      unresolvedFindings: unresolvedFindings.length,
    },
    expectedScope: applicableExpected,
    reviewedScope: [...reviewedSet].sort(),
    blockedOrDeferredScope: [...blockedSet].sort(),
    unreviewedScope: unreviewed,
    notApplicableScope: [...notApplicable].sort(),
  };
}
