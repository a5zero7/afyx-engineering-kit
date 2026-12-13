/**
 * AFYX Universal Work & Evidence Ledger (AfyxWorkLedger/v1).
 *
 * Universal task, decision, and evidence tracking engine.
 * - Works standalone in any workspace, directory, or document tree without Git or Jira.
 * - Uses a shared SHA-256 digest for local integrity checks.
 * - Records actual evidence only; never stores secrets or raw user prompts by default.
 * - Atomic file writes, deterministic receipt generation, idempotent updates.
 */

import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, isAbsolute, join, relative, resolve } from 'node:path';
import { sha256Bytes as sha256 } from './artifact-lineage.js';
import { evaluateCoveragePlan, verifyEvidenceApplicability } from './assurance.js';
import { StateCoordinator } from './coordination.js';
import { canonicalizePath, checkPathContainment } from './path-containment.js';
import { redactSensitiveRecord, redactSensitiveText } from './privacy.js';
import { atomicText } from './storage.js';

export const WORK_LEDGER_CONTRACT = 'AfyxWorkLedger/v1';
export const WORK_LEDGER_RECEIPT_CONTRACT = 'AfyxWorkLedgerReceipt/v1';

function sanitizeText(value) {
  return typeof value === 'string' ? redactSensitiveText(value) : '';
}

function canonicalWorkspace(root) {
  if (typeof root !== 'string' || !isAbsolute(root)) return null;
  if (process.platform === 'win32' && !/^(?:[a-z]:[\\/]|[\\/]{2})/i.test(root)) return null;
  try {
    const canonical = canonicalizePath(root);
    return statSync(canonical).isDirectory() ? canonical : null;
  } catch {
    return null;
  }
}

const sanitizeRecord = redactSensitiveRecord;

function hashFileContent(filePath) {
  try {
    if (!existsSync(filePath)) return null;
    const content = readFileSync(filePath);
    return {
      path: filePath.replace(/\\/g, '/'),
      sizeBytes: content.length,
      sha256: sha256(content),
    };
  } catch {
    return null;
  }
}

export class WorkLedger {
  /**
   * @param {string} workspaceRoot
   * @param {object} [options]
   * @param {string} [options.ledgerDir] Custom storage directory (.afyx-ledger by default)
   */
  constructor(workspaceRoot, options = {}) {
    this.workspaceRoot = resolve(workspaceRoot);
    this.ledgerDir = resolve(options.ledgerDir || join(this.workspaceRoot, '.afyx-ledger'));
  }

  _ensureDir() {
    mkdirSync(this.ledgerDir, { recursive: true, mode: 0o700 });
    const stat = lstatSync(this.ledgerDir);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('LEDGER_DIRECTORY_UNSAFE');
  }

  _getLedgerPath(ledgerId) {
    const id = String(ledgerId);
    if (/^[a-zA-Z0-9_\-]{1,64}$/.test(id)) {
      return join(this.ledgerDir, `ledger_${id}.json`);
    }
    const safePrefix = id.replace(/[^a-zA-Z0-9_\-]/g, '_').slice(0, 48) || 'entry';
    return join(this.ledgerDir, `ledger_${safePrefix}_${sha256(id).slice(0, 16)}.json`);
  }

  _getLegacyLedgerPath(ledgerId) {
    const safeId = String(ledgerId).replace(/[^a-zA-Z0-9_\-]/g, '_');
    return join(this.ledgerDir, `ledger_${safeId}.json`);
  }

  /**
   * Records or updates a work ledger entry.
   *
   * @param {object} params
   * @param {string} params.ledgerId Unique ledger/task ID
   * @param {string} params.taskObjective Primary goal
   * @param {string} params.scope Boundaries and components
   * @param {Array<object>} [params.decisions] Rationale and architectural choices
   * @param {Array<string>} [params.affectedFiles] Files modified or verified
   * @param {string} [params.verificationState='PENDING'] PENDING | VERIFIED | FAILED
   * @param {Array<object>} [params.evidence] Test results, measurements, diagnostics
   * @param {string} [params.gitCommit] Optional Git commit SHA
   * @param {string} [params.jiraIssue] Optional Jira issue key
   * @returns {object} Updated ledger record
   */
  recordEntry(params, options = {}) {
    if (!params || !params.ledgerId || !params.taskObjective) {
      throw new TypeError('ledgerId and taskObjective are required.');
    }

    const workspaceRoot = canonicalWorkspace(this.workspaceRoot);
    if (!workspaceRoot) throw new Error('LEDGER_WORKSPACE_UNVERIFIABLE');
    this._ensureDir();
    const stateDir = realpathSync(this.ledgerDir);
    const lock = new StateCoordinator({ stateDir, ownerHash: sha256(stateDir) });
    return lock.withLock(() => this._recordEntry(params, options, workspaceRoot));
  }

  _recordEntry(params, options, workspaceRoot) {
    const filePath = this._getLedgerPath(params.ledgerId);
    const existing = this.getLedger(params.ledgerId);

    const now = new Date().toISOString();
    const affectedFilesHashes = [];

    if (Array.isArray(params.affectedFiles)) {
      for (const relOrAbs of params.affectedFiles) {
        const target = checkPathContainment(relOrAbs, this.workspaceRoot, { mustExist: true, expectFile: true });
        const fileInfo = target.contained ? hashFileContent(target.canonicalPath) : null;
        if (fileInfo) fileInfo.path = relative(this.workspaceRoot, resolve(this.workspaceRoot, relOrAbs)).replace(/\\/g, '/');
        if (fileInfo) {
          affectedFilesHashes.push(fileInfo);
        } else {
          affectedFilesHashes.push({
            path: relOrAbs.replace(/\\/g, '/'),
            sizeBytes: 0,
            sha256: 'FILE_NOT_FOUND_OR_UNREADABLE',
          });
        }
      }
    }

    // Merge decisions idempotently
    const combinedDecisions = existing?.decisions ? [...existing.decisions] : [];
    if (Array.isArray(params.decisions)) {
      for (const d of params.decisions) {
        const textDec = sanitizeText(d.decision || String(d));
        if (!combinedDecisions.some((cd) => cd.decision === textDec)) {
          combinedDecisions.push({
            decision: textDec,
            rationale: sanitizeText(d.rationale || ''),
            timestamp: d.timestamp || now,
          });
        }
      }
    }

    // Merge evidence idempotently using deterministic content digest
    const combinedEvidence = existing?.evidence ? [...existing.evidence] : [];
    const seenEvidenceDigests = new Set(combinedEvidence.map((e) => (
      e.evidenceDigest || sha256(JSON.stringify({ type: e.type || 'observation', summary: e.summary || '', detail: e.detail ?? '' }))
    )));
    if (Array.isArray(params.evidence)) {
      for (const ev of params.evidence) {
        const type = ev.type || 'observation';
        const summary = sanitizeText(ev.summary || String(ev));
        const detail = typeof ev.detail === 'object' ? ev.detail : sanitizeText(String(ev.detail || ''));
        const evidenceDigest = sha256(JSON.stringify({ type, summary, detail }));
        if (!seenEvidenceDigests.has(evidenceDigest)) {
          seenEvidenceDigests.add(evidenceDigest);
          combinedEvidence.push({
            type,
            summary,
            detail,
            evidenceDigest,
            timestamp: ev.timestamp || now,
          });
        }
      }
    }

    const completedRequirements = Array.isArray(params.completedRequirements)
      ? [...new Set([...(existing?.completedRequirements || []), ...params.completedRequirements.map((r) => sanitizeText(String(r)))])]
      : (existing?.completedRequirements || []);
    const completedSet = new Set(completedRequirements);
    const rawOutstanding = Array.isArray(params.outstandingRequirements)
      ? params.outstandingRequirements.map((r) => sanitizeText(String(r)))
      : (existing?.outstandingRequirements || []);
    const outstandingRequirements = [...new Set(rawOutstanding)].filter((r) => !completedSet.has(r));

    const nextObjective = sanitizeText(params.taskObjective);
    const nextScope = sanitizeText(params.scope || 'universal');
    const nextFiles = affectedFilesHashes.length > 0 ? affectedFilesHashes : (existing?.affectedFiles || []);
    const nextGitCommit = params.gitCommit || existing?.gitCommit || null;
    const nextJiraIssue = params.jiraIssue || existing?.jiraIssue || null;
    const materialChange = Boolean(existing) && (
      nextObjective !== existing.taskObjective ||
      nextScope !== existing.scope ||
      JSON.stringify(nextFiles) !== JSON.stringify(existing.affectedFiles || []) ||
      combinedDecisions.length !== (existing.decisions?.length || 0) ||
      combinedEvidence.length !== (existing.evidence?.length || 0) ||
      nextGitCommit !== (existing.gitCommit || null) ||
      nextJiraIssue !== (existing.jiraIssue || null) ||
      outstandingRequirements.some((r) => !(existing.outstandingRequirements || []).includes(r))
    );

    const requestedState = params.verificationState;
    const isUntrustedCaller = params.trustBoundary === 'untrusted' || params.untrustedCaller === true;
    // Trusted verification authority must come from trusted host options, never from caller-controlled params.
    const hasTrustedProof = Boolean(
      options?.trustedVerifier === true ||
      (options?.verificationProof && typeof options.verificationProof === 'object' && options.verificationProof.authority)
    );
    let verificationState = existing?.verificationState || 'PENDING';
    let claimedVerificationState = existing?.claimedVerificationState || null;
    let evidenceTier = existing?.evidenceTier || 'CLAIMED';

    if (materialChange && !hasTrustedProof && existing?.verificationState === 'VERIFIED') {
      // Material caller-controlled mutations invalidate prior verified acceptance unless revalidated by a trusted verifier.
      verificationState = requestedState === 'FAILED' ? 'FAILED' : 'PENDING';
      evidenceTier = combinedEvidence.length > 0 ? 'OBSERVED' : 'CLAIMED';
      if (requestedState === 'VERIFIED') claimedVerificationState = 'VERIFIED';
    } else if (requestedState === 'VERIFIED') {
      if (isUntrustedCaller || combinedEvidence.length === 0) {
        claimedVerificationState = 'VERIFIED';
        verificationState = existing?.verificationState === 'VERIFIED' && !materialChange ? 'VERIFIED' : 'PENDING';
        evidenceTier = existing?.evidenceTier || 'CLAIMED';
      } else {
        verificationState = 'VERIFIED';
        evidenceTier = hasTrustedProof ? 'VERIFIED_ACCEPTANCE' : 'OBSERVED';
      }
    } else if (requestedState === 'PENDING' || requestedState === 'FAILED') {
      verificationState = requestedState;
      evidenceTier = combinedEvidence.length > 0 ? 'OBSERVED' : 'CLAIMED';
    } else if (combinedEvidence.length > 0 && evidenceTier === 'CLAIMED') {
      evidenceTier = 'OBSERVED';
    }

    const failedApproaches = existing?.failedApproaches ? [...existing.failedApproaches] : [];
    if (params.failure && typeof params.failure === 'object') {
      const f = params.failure;
      const normalizedError = sanitizeText(String(f.normalizedError || f.error || 'UNKNOWN_ERROR'));
      const operation = sanitizeText(String(f.operation || 'unknown'));
      const sourceDigest = String(f.sourceDigest || '');
      const envIdentity = String(f.envIdentity || '');
      const retryable = f.retryable === true;
      const fingerprint = sha256(JSON.stringify({ ledgerId: params.ledgerId, operation, normalizedError, sourceDigest, envIdentity }));
      const existingFail = failedApproaches.find((item) => item.fingerprint === fingerprint);
      if (existingFail) {
        existingFail.count = (existingFail.count || 1) + 1;
        existingFail.lastSeenAt = now;
      } else {
        failedApproaches.push({
          fingerprint,
          operation,
          normalizedError,
          sourceDigest,
          envIdentity,
          retryable,
          count: 1,
          firstSeenAt: now,
          lastSeenAt: now,
        });
      }
    }

    const record = sanitizeRecord({
      contract: WORK_LEDGER_CONTRACT,
      ledgerId: params.ledgerId,
      workspace: existing?.workspace ?? {
        root: workspaceRoot.replace(/\\/g, '/'),
        name: basename(workspaceRoot),
      },
      taskObjective: sanitizeText(params.taskObjective),
      scope: sanitizeText(params.scope || 'universal'),
      verificationState,
      ...(claimedVerificationState ? { claimedVerificationState } : {}),
      evidenceTier,
      decisions: combinedDecisions,
      affectedFiles: affectedFilesHashes.length > 0 ? affectedFilesHashes : (existing?.affectedFiles || []),
      evidence: combinedEvidence,
      completedRequirements,
      outstandingRequirements,
      checkpoint: params.checkpoint !== undefined ? params.checkpoint : (existing?.checkpoint || null),
      failedApproaches,
      gitCommit: params.gitCommit || existing?.gitCommit || null,
      jiraIssue: params.jiraIssue || existing?.jiraIssue || null,
      createdAt: existing?.createdAt || now,
      updatedAt: now,
    });

    atomicText(filePath, JSON.stringify(record, null, 2));

    return record;
  }

  /**
   * Retrieves an existing ledger entry.
   *
   * @param {string} ledgerId
   * @returns {object|null}
   */
  getLedger(ledgerId) {
    const directory = lstatSync(this.ledgerDir, { throwIfNoEntry: false });
    if (!directory) return null;
    if (!directory.isDirectory() || directory.isSymbolicLink()) throw new Error('LEDGER_DIRECTORY_UNSAFE');
    let filePath = this._getLedgerPath(ledgerId);
    let stat;
    try { stat = lstatSync(filePath); } catch (error) {
      if (error.code === 'ENOENT') {
        const legacyPath = this._getLegacyLedgerPath(ledgerId);
        if (legacyPath === filePath) return null;
        try {
          stat = lstatSync(legacyPath);
          filePath = legacyPath;
        } catch (legacyError) {
          if (legacyError.code === 'ENOENT') return null;
          throw legacyError;
        }
      } else {
        throw error;
      }
    }
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > 16 * 1024 * 1024) {
      throw new Error('LEDGER_FILE_UNSAFE');
    }
    const record = JSON.parse(readFileSync(filePath, 'utf8'));
    if (record?.contract !== WORK_LEDGER_CONTRACT || !Array.isArray(record.evidence) ||
        !Array.isArray(record.decisions) || !Array.isArray(record.affectedFiles)) {
      throw new Error('LEDGER_CORRUPTED');
    }
    if (record.ledgerId !== ledgerId) return null;
    const recordedRoot = canonicalWorkspace(record.workspace?.root);
    const activeRoot = canonicalWorkspace(this.workspaceRoot);
    if (!recordedRoot || !activeRoot) throw new Error('LEDGER_WORKSPACE_UNVERIFIABLE');
    if (recordedRoot !== activeRoot) throw new Error('LEDGER_FOREIGN_WORKSPACE');
    return record;
  }

  /**
   * Generates a deterministic integrity digest for a ledger entry.
   *
   * @param {string} ledgerId
   * @returns {object} Receipt with cryptographic hash
   */
  createReceipt(ledgerId) {
    const ledger = this.getLedger(ledgerId);
    if (!ledger) {
      throw new Error(`Ledger entry '${ledgerId}' does not exist.`);
    }

    const decisionsDigest = sha256(JSON.stringify(ledger.decisions));
    const evidenceDigest = sha256(JSON.stringify(ledger.evidence));
    const affectedFilesDigest = sha256(JSON.stringify(ledger.affectedFiles || []));
    const requirementsDigest = sha256(JSON.stringify({
      completed: ledger.completedRequirements || [],
      outstanding: ledger.outstandingRequirements || [],
    }));
    const workspaceRoot = canonicalWorkspace(ledger.workspace.root);
    if (!workspaceRoot) throw new Error('LEDGER_WORKSPACE_UNVERIFIABLE');
    const payload = JSON.stringify({
      ledgerId: ledger.ledgerId,
      workspace: ledger.workspace,
      workspaceRoot,
      taskObjective: ledger.taskObjective,
      scope: ledger.scope,
      verificationState: ledger.verificationState,
      evidenceTier: ledger.evidenceTier || 'OBSERVED',
      decisionsDigest,
      evidenceDigest,
      affectedFilesDigest,
      requirementsDigest,
      decisionsCount: ledger.decisions.length,
      evidenceCount: ledger.evidence.length,
      affectedFiles: ledger.affectedFiles,
      gitCommit: ledger.gitCommit,
      jiraIssue: ledger.jiraIssue,
      updatedAt: ledger.updatedAt,
    });

    const receiptHash = sha256(payload);

    return {
      contract: WORK_LEDGER_RECEIPT_CONTRACT,
      receiptId: `rcpt_${ledger.ledgerId.replace(/[^a-zA-Z0-9_\-]/g, '_')}_${receiptHash.slice(0, 16)}`,
      ledgerId: ledger.ledgerId,
      workspaceRoot,
      verificationState: ledger.verificationState,
      evidenceTier: ledger.evidenceTier || 'OBSERVED',
      filesCount: ledger.affectedFiles.length,
      decisionsCount: ledger.decisions.length,
      evidenceCount: ledger.evidence.length,
      affectedFilesDigest,
      receiptHash,
      issuedAt: new Date().toISOString(),
      provenancePayload: payload,
    };
  }

  /**
   * Inspects receipt integrity separately from ledger provenance and acceptance truth.
   *
   * @param {object} receipt
   * @param {object|null} [ledger=null]
   * @param {object} [options={}]
   * @returns {object}
   */
  static inspectReceipt(receipt, ledger = null, options = {}) {
    if (!receipt || typeof receipt.provenancePayload !== 'string' || typeof receipt.receiptHash !== 'string') {
      return { integrityValid: false, historicalIntegrity: false, provenanceBound: false, verifiedAcceptance: false, classification: 'INVALID' };
    }
    if (sha256(receipt.provenancePayload) !== receipt.receiptHash) {
      return { integrityValid: false, historicalIntegrity: false, provenanceBound: false, verifiedAcceptance: false, classification: 'DIGEST_MISMATCH' };
    }
    let payload;
    try { payload = JSON.parse(receipt.provenancePayload); } catch {
      return { integrityValid: false, historicalIntegrity: false, provenanceBound: false, verifiedAcceptance: false, classification: 'MALFORMED_PAYLOAD' };
    }
    const fieldsMatch = Boolean(
      payload &&
      payload.ledgerId === receipt.ledgerId &&
      payload.verificationState === receipt.verificationState &&
      Array.isArray(payload.affectedFiles) &&
      payload.affectedFiles.length === receipt.filesCount &&
      (!receipt.workspaceRoot || !payload.workspaceRoot || receipt.workspaceRoot === payload.workspaceRoot) &&
      (!receipt.affectedFilesDigest || !payload.affectedFilesDigest || receipt.affectedFilesDigest === payload.affectedFilesDigest)
    );
    if (!fieldsMatch) {
      return { integrityValid: false, historicalIntegrity: false, provenanceBound: false, verifiedAcceptance: false, classification: 'FIELD_MISMATCH' };
    }
    const payloadRoot = canonicalWorkspace(payload.workspaceRoot);
    const embeddedRoot = payload.workspace === undefined ? payloadRoot : canonicalWorkspace(payload.workspace?.root);
    const expectedRoot = canonicalWorkspace(options.expectedWorkspaceRoot);
    const expectedMatches = options.expectedWorkspaceRoot === undefined || (expectedRoot && payloadRoot === expectedRoot);
    let provenanceBound = false;
    let staleOrMutated = false;
    if (ledger) {
      const ledgerRoot = canonicalWorkspace(ledger.workspace?.root);
      const rootMatches = payloadRoot && embeddedRoot === payloadRoot && ledgerRoot === payloadRoot && expectedMatches;
      const filesDigestMatches = !payload.affectedFilesDigest
        || payload.affectedFilesDigest === sha256(JSON.stringify(ledger.affectedFiles || []));
      const reqDigestMatches = !payload.requirementsDigest
        || payload.requirementsDigest === sha256(JSON.stringify({
          completed: ledger.completedRequirements || [],
          outstanding: ledger.outstandingRequirements || [],
        }));
      const stateMatches = payload.verificationState === ledger.verificationState
        && payload.evidenceTier === (ledger.evidenceTier || 'OBSERVED')
        && payload.updatedAt === ledger.updatedAt;
      provenanceBound = Boolean(
        rootMatches &&
        filesDigestMatches &&
        reqDigestMatches &&
        stateMatches &&
        payload.ledgerId === ledger.ledgerId &&
        payload.taskObjective === ledger.taskObjective &&
        payload.scope === ledger.scope &&
        payload.decisionsDigest === sha256(JSON.stringify(ledger.decisions)) &&
        payload.evidenceDigest === sha256(JSON.stringify(ledger.evidence))
      );
      staleOrMutated = !provenanceBound;
    } else if (expectedRoot && payloadRoot && !expectedMatches) {
      return { integrityValid: true, historicalIntegrity: true, provenanceBound: false, verifiedAcceptance: false, classification: 'FOREIGN_WORKSPACE' };
    }
    const revoked = ledger?.verificationState === 'REVOKED' || payload.verificationState === 'REVOKED';
    const verifiedAcceptance = !revoked && provenanceBound && payload.verificationState === 'VERIFIED' && payload.evidenceTier === 'VERIFIED_ACCEPTANCE';
    const classification = revoked
      ? 'REVOKED_ACCEPTANCE'
      : (verifiedAcceptance ? 'VERIFIED_ACCEPTANCE' : (provenanceBound ? 'OBSERVED_LEDGER_BOUND' : (staleOrMutated ? 'STALE_OR_MUTATED' : 'DIGEST_SELF_CONSISTENT_ONLY')));
    return {
      integrityValid: true,
      historicalIntegrity: true,
      provenanceBound,
      verifiedAcceptance,
      classification,
    };
  }

  /**
   * Validates a receipt against its provenance payload (and optional ledger).
   *
   * @param {object} receipt
   * @param {object|null} [ledger=null]
   * @returns {boolean}
   */
  static verifyReceipt(receipt, ledger = null) {
    const inspection = WorkLedger.inspectReceipt(receipt, ledger);
    if (!inspection.integrityValid) return false;
    return ledger ? inspection.provenanceBound : true;
  }

  /** Returns cross-session resume state for a ledger entry. */
  getResumeState(ledgerId) {
    return this._resumeState(this.getLedger(ledgerId));
  }

  /** Uses one validated ledger snapshot for both resume and evidence applicability. */
  resumeWithApplicability(ledgerId) {
    const ledger = this.getLedger(ledgerId);
    return { resume: this._resumeState(ledger), applicability: this._evidenceApplicability(ledger) };
  }

  _resumeState(ledger) {
    if (!ledger) return null;
    const outstanding = Array.isArray(ledger.outstandingRequirements) ? ledger.outstandingRequirements : [];
    const completed = Array.isArray(ledger.completedRequirements) ? ledger.completedRequirements : [];
    const verifiedAcceptance = ledger.verificationState === 'VERIFIED' && ledger.evidenceTier === 'VERIFIED_ACCEPTANCE';
    return {
      ledgerId: ledger.ledgerId,
      verificationState: ledger.verificationState,
      evidenceTier: ledger.evidenceTier || 'CLAIMED',
      verifiedAcceptance,
      completedRequirements: completed,
      outstandingRequirements: outstanding,
      checkpoint: ledger.checkpoint ?? null,
      failedApproaches: ledger.failedApproaches || [],
      resumable: outstanding.length > 0 || !verifiedAcceptance,
    };
  }

  /** Checks whether recorded file evidence is still applicable against current disk files. */
  verifyEvidenceApplicability(ledgerId) {
    return this._evidenceApplicability(this.getLedger(ledgerId));
  }

  _evidenceApplicability(ledger) {
    if (!ledger) return { applicable: false, reason: 'LEDGER_NOT_FOUND', changedFiles: [] };
    const changedFiles = [];
    for (const file of ledger.affectedFiles || []) {
      const target = checkPathContainment(file.path, this.workspaceRoot, { mustExist: true, expectFile: true });
      if (!target.contained) {
        changedFiles.push(file.path);
        continue;
      }
      const current = hashFileContent(target.canonicalPath);
      if (current?.sha256 !== file.sha256) changedFiles.push(file.path);
    }
    return { applicable: changedFiles.length === 0, reason: changedFiles.length === 0 ? 'EVIDENCE_CURRENT' : 'SOURCE_CHANGED', changedFiles };
  }

  /** Anti-loop policy: blocks identical non-retryable failures when conditions have not changed. */
  shouldRetryFailure(ledgerId, { operation = 'unknown', normalizedError = 'UNKNOWN_ERROR', sourceDigest = '', envIdentity = '', retryable = false } = {}) {
    const ledger = this.getLedger(ledgerId);
    if (retryable === true) return { allow: true, reason: 'TRANSIENT_RETRYABLE' };
    if (!ledger || !Array.isArray(ledger.failedApproaches)) return { allow: true, reason: 'NO_PRIOR_FAILURE' };
    const fingerprint = sha256(JSON.stringify({ ledgerId, operation, normalizedError, sourceDigest, envIdentity }));
    const hit = ledger.failedApproaches.find((f) => f.fingerprint === fingerprint);
    if (hit) return { allow: false, reason: 'IDENTICAL_FAILURE_NO_CHANGE', fingerprint, count: hit.count };
    return { allow: true, reason: 'CONDITIONS_CHANGED', fingerprint };
  }

  /**
   * Attach bounded AfyxAssurance/v1 finding & coverage summary to an existing WorkLedger entry
   * without creating a separate persistence store.
   */
  recordAssuranceSummary(ledgerId, { findings = [], coverage = null, applicabilityContext = null } = {}) {
    const ledger = this.getLedger(ledgerId);
    if (!ledger) throw new Error(`LEDGER_NOT_FOUND: ${ledgerId}`);
    const evaluatedCoverage = coverage || evaluateCoveragePlan({ findings });
    const summary = {
      contract: 'AfyxAssurance/v1',
      coverageStatus: evaluatedCoverage.coverageStatus,
      safetyClaimAllowed: evaluatedCoverage.safetyClaimAllowed,
      counts: evaluatedCoverage.counts,
      findingFingerprints: findings.map((f) => ({
        id: f.id,
        fingerprint: f.fingerprint,
        state: f.state,
        severity: f.severity,
        confidence: f.confidence,
        locationCount: Array.isArray(f.locations) ? f.locations.length : 0,
        ...(f.evidence?.at(-1)?.observationDigest ? {
          verification: {
            id: f.evidence.at(-1).id,
            digest: f.evidence.at(-1).evidenceDigest,
            observationDigest: f.evidence.at(-1).observationDigest,
          },
        } : {}),
      })),
      applicabilityContext: applicabilityContext || null,
      recordedAt: new Date().toISOString(),
    };
    return this.recordEntry({
      ledgerId: ledger.ledgerId,
      taskObjective: ledger.taskObjective,
      scope: ledger.scope,
      evidence: [{
        type: 'assurance',
        summary: `AfyxAssurance/v1 coverage=${summary.coverageStatus} findings=${summary.findingFingerprints.length}`,
        detail: summary,
      }],
    });
  }

  /** Verify whether an attached assurance evidence item remains applicable under currentContext. */
  verifyAssuranceApplicability(evidence, currentContext = {}) {
    return verifyEvidenceApplicability(evidence, { ...currentContext, workspaceRoot: this.workspaceRoot });
  }
}
