import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { createHash } from 'node:crypto';
import { ASSURANCE_CONTRACT, computeEvidenceDigest, createFindingVerifier, transitionFinding,
  verifyEvidenceApplicability } from './afyx-context-source.mjs';
import { createNativeExecution, unsettledExecutionCount } from './afyx-native-execution.mjs';

const MAX_FILES = 128;
const MAX_FILE_BYTES = 256 * 1024;
const MAX_TOTAL_BYTES = 4 * 1024 * 1024;
const MAX_FINDINGS = 512;
const digest = data => createHash('sha256').update(data).digest('hex');
const hash = value => digest(JSON.stringify(value));
const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const ordered = values => [...values].sort(compare);
const off = enabled => enabled === false;
const tally = findings => Object.fromEntries(Object.entries(Object.groupBy(findings, finding => finding.state))
  .map(([state, rows]) => [state, rows.length]));

export function scopedPath(path) {
  if (typeof path !== 'string' || !path || path.length > 1024 || /[\\:\x00-\x1f]/.test(path) ||
    path.split('/').some(part => !part || part === '.' || part === '..' || part === '.git' ||
      part === 'node_modules' || part.startsWith('.afyx-graph'))) throw new TypeError('INVALID_REVIEW_PATH');
  return path;
}

export function readSource(root, path, remaining = MAX_FILE_BYTES) {
  const full = resolve(root, path);
  const canonical = realpathSync(full);
  const rel = relative(root, canonical).split(sep).join('/');
  if (isAbsolute(rel) || rel !== path) throw new Error('REVIEW_PATH_ALIAS');
  const entry = lstatSync(full);
  if (!entry.isFile() || entry.nlink !== 1 || entry.size > Math.min(remaining, MAX_FILE_BYTES)) throw new Error('REVIEW_FILE_LIMIT');
  const fd = openSync(full, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0));
  try {
    const before = fstatSync(fd);
    if (!before.isFile() || before.nlink !== 1 || before.dev !== entry.dev ||
      before.ino !== entry.ino || before.size !== entry.size || realpathSync(full) !== canonical) throw new Error('REVIEW_SOURCE_CHANGED');
    const bytes = Buffer.alloc(before.size + 1);
    let count = 0;
    while (count < bytes.length) {
      const n = readSync(fd, bytes, count, bytes.length - count, count);
      if (!n) break;
      count += n;
    }
    const after = fstatSync(fd);
    if (count !== before.size || after.size !== before.size || after.mtimeMs !== before.mtimeMs ||
      after.ctimeMs !== before.ctimeMs || realpathSync(full) !== canonical) throw new Error('REVIEW_SOURCE_CHANGED');
    const buffer = bytes.subarray(0, count);
    return { digest: digest(buffer), bytes: count, buffer };
  } finally {
    closeSync(fd);
  }
}

function snapshot(root, paths, config) {
  const files = new Map();
  const blocked = new Set();
  let bytes = 0;
  for (const path of new Set([...config, ...paths])) {
    try {
      const result = readSource(root, path, MAX_TOTAL_BYTES - bytes);
      bytes += result.bytes;
      // File konfigurasi dapat berupa biner. Unit analisis wajib berupa teks UTF-8.
      if (paths.includes(path)) {
        result.content = new TextDecoder('utf-8', { fatal: true }).decode(result.buffer);
        if (result.content.includes('\0')) throw new Error('BINARY_SOURCE');
      }
      files.set(path, { digest: result.digest, content: result.content });
    } catch {
      blocked.add(path);
    }
  }
  const entries = list => list.map(path => [path, files.get(path)?.digest ?? null]);
  return { files, blocked, bytes, configDigest: hash(entries(config)), sourceDigest: hash(entries(ordered(new Set([...paths, ...config])))) };
}

function dependencyMap(graph, source, paths) {
  if (graph?.state !== 'FRESH' || graph.complete !== true || graph.sourceDigest !== source.sourceDigest ||
    graph.workspaceRoot !== source.workspaceRoot || !Array.isArray(graph.edges) ||
    graph.edges.length !== paths.length) return null;
  const all = new Set(paths);
  const edges = new Map();
  for (const row of graph.edges) {
    if (!Array.isArray(row) || row.length !== 2 || !all.has(row[0]) || edges.has(row[0]) ||
      !Array.isArray(row[1]) || row[1].length > MAX_FILES || row[1].some(dep => !all.has(dep))) return null;
    edges.set(row[0], row[1]);
  }
  return edges;
}

function transitive(path, edges) {
  const scope = new Set([path]);
  for (const item of scope) for (const dependency of edges.get(item)) scope.add(dependency);
  return ordered(scope);
}

function changesBetween(before, after) {
  const modified = [], added = [], deleted = [], renamed = [];
  for (const [path, item] of after) {
    if (!before.has(path)) added.push(path);
    else if (before.get(path).digest !== item.digest) modified.push(path);
  }
  for (const path of before.keys()) if (!after.has(path)) deleted.push(path);
  for (const from of [...deleted]) {
    const old = before.get(from).digest;
    const matches = added.filter(to => after.get(to).digest === old);
    if (matches.length !== 1 || deleted.filter(path => before.get(path).digest === old).length !== 1) continue;
    const to = matches[0];
    renamed.push({ from, to });
    deleted.splice(deleted.indexOf(from), 1);
    added.splice(added.indexOf(to), 1);
  }
  return { modified, added, deleted, renamed };
}

/** API host internal. Scope dan adaptor berasal dari host, bukan argumen MCP. */
export function createIncrementalReviewHost({ workspaceRoot, analyze, report, readGraph, ledger,
  catalog, verificationPlan, authorize, enabled = true, policyIdentity = 'aqsa-04' }) {
  if (off(enabled)) return Object.freeze({
    review: () => ({ contract: ASSURANCE_CONTRACT, status: 'DISABLED', reason: 'EXPLICIT_OFF' }),
    verify: async () => ({ ok: false, reason: 'EXPLICIT_OFF' }),
  });
  if (!isAbsolute(workspaceRoot) || !lstatSync(workspaceRoot).isDirectory() || typeof policyIdentity !== 'string' ||
    !policyIdentity || policyIdentity.length > 128) throw new Error('TRUSTED_PROJECT_ROOT_REQUIRED');
  const root = realpathSync(workspaceRoot);
  if (ledger && realpathSync(ledger.workspaceRoot) !== root) throw new Error('FOREIGN_WORKSPACE');
  const envIdentity = hash([process.platform, process.arch, process.version, policyIdentity]);
  const executor = catalog && verificationPlan && authorize ? createNativeExecution({ projectRoot: root, catalog, authorize }) : null;
  let previousFiles = new Map();
  let previousUnits = new Map();
  let history = new Map();
  let current;

  function review({ paths, configPaths = [], ledgerId = null, full = false }) {
    if (!Array.isArray(paths) || !Array.isArray(configPaths) || paths.length + configPaths.length > MAX_FILES) {
      throw new TypeError('REVIEW_SCOPE_LIMIT');
    }
    paths = ordered(new Set(paths.map(scopedPath)));
    configPaths = ordered(new Set(configPaths.map(scopedPath)));
    const source = snapshot(root, paths, configPaths);
    const diff = changesBetween(previousFiles, source.files);
    // File yang gagal dibaca bukan penghapusan terkonfirmasi.
    diff.deleted = diff.deleted.filter(path => !source.blocked.has(path));
    diff.renamed = diff.renamed.filter(({ from, to }) => {
      if (!source.blocked.has(from)) return true;
      diff.added.push(to);
      return false;
    });
    const binding = { workspaceRoot: root, sourceDigest: source.sourceDigest, configDigest: source.configDigest,
      scopeFingerprint: hash([paths, configPaths]), envIdentity, contractVersion: ASSURANCE_CONTRACT };
    let edges;
    try { edges = dependencyMap(readGraph?.(Object.freeze({ ...binding })), binding, paths); } catch { edges = null; }
    const units = new Map();
    const blocked = configPaths.some(path => source.blocked.has(path)) ? [...paths] : [...source.blocked];
    const fallback = hash([binding.scopeFingerprint, source.sourceDigest]);
    const removedFromScope = [];
    diff.deleted = diff.deleted.filter(path => {
      try {
        lstatSync(resolve(root, path));
        removedFromScope.push(path);
        return false;
      } catch (error) {
        if (error.code === 'ENOENT') return true;
        removedFromScope.push(path);
        return false;
      }
    });
    let analyzed = 0, reused = 0, totalFindings = 0;
    const notes = [];
    for (const path of paths) {
      if (blocked.includes(path)) continue;
      const scope = edges ? transitive(path, edges) : paths;
      const context = { ...binding,
        sourceDigest: edges ? hash(scope.map(file => [file, source.files.get(file)?.digest ?? null])) : source.sourceDigest,
        scopeFingerprint: edges ? hash([scope.map(file => [file, ordered(new Set(edges.get(file)))]), configPaths]) : fallback };
      if (scope.some(file => source.blocked.has(file))) { blocked.push(path); continue; }
      const cached = previousUnits.get(path);
      const applicable = cached && (ledger
        ? ledger.verifyAssuranceApplicability(cached.evidence, context)
        : verifyEvidenceApplicability(cached.evidence, context)).applicable;
      if (!full && applicable && totalFindings + cached.findings.length <= MAX_FINDINGS) {
        units.set(path, cached);
        totalFindings += cached.findings.length;
        reused++;
        continue;
      }
      // Analyzer boleh mengembalikan daftar temuan, atau { findings, note, blocked } agar hasil yang belum
      // terselesaikan ikut tersimpan bersama unitnya dan unit yang tidak teranalisis tidak dihitung ditinjau.
      const output = analyze(source.files.get(path).content, path);
      const raw = Array.isArray(output) ? output : output.findings;
      const note = Array.isArray(output) ? undefined : output.note;
      if (output.blocked) {
        blocked.push(path);
        if (note) notes.push([path, note]);
        continue;
      }
      if (totalFindings + raw.length > MAX_FINDINGS) {
        blocked.push(path);
        continue;
      }
      totalFindings += raw.length;
      const findings = raw.map(finding => ({ ...finding, workspaceRoot: root }));
      const evidence = { ...context, id: 'scope-' + hash([path, context]).slice(0, 24), kind: 'scoped-analysis',
        observationDigest: hash(note ? [findings, note] : findings) };
      evidence.evidenceDigest = computeEvidenceDigest(evidence);
      units.set(path, { evidence, findings, note });
      analyzed++;
    }
    const oldFindings = new Map([...previousUnits.values()].flatMap(unit => unit.findings)
      .map(finding => [finding.fingerprint, finding]));
    const findings = [...units.values()].flatMap(unit => unit.findings).map(finding => {
      const prior = oldFindings.get(finding.fingerprint);
      const location = finding.locations[0]?.path;
      let origin = 'PRE_EXISTING';
      if (!prior) {
        if (!previousUnits.size) origin = 'PRE_EXISTING_UNKNOWN';
        else if (diff.modified.includes(location) || diff.added.includes(location)) origin = 'INTRODUCED_CANDIDATE';
        else if (previousUnits.has(location) && previousUnits.get(location) !== units.get(location) &&
          previousFiles.get(location)?.digest === source.files.get(location)?.digest) origin = 'EXPOSED_CANDIDATE';
        else origin = 'NEWLY_DETECTED';
      }
      return { ...finding, origin };
    });
    for (const [path, unit] of units) if (unit.note) notes.push([path, unit.note]);
    const grouped = report({ expectedScope: paths, reviewedScope: [...units.keys()], blockedOrDeferredScope: blocked, findings });
    const keyFor = finding => JSON.stringify([finding.ruleId, finding.rootCauseKey]);
    const nextHistory = new Map();
    const present = new Map(grouped.findings.map(finding => [keyFor(finding), finding]));
    for (const [key, record] of history) {
      if (record.finding.locations.every(loc => paths.includes(loc.path) && units.has(loc.path))) nextHistory.set(key, record);
    }
    const reconciled = grouped.findings.map(finding => {
      const record = nextHistory.get(keyFor(finding));
      if (!record) return finding;
      const applicable = record.evidence && verifyEvidenceApplicability(record.evidence, binding).applicable;
      if (applicable && record.finding.fingerprint === finding.fingerprint) return record.finding;
      return { ...finding, origin: record.finding.state === 'VERIFIED_FIXED' ? 'POSSIBLE_REGRESSION'
        : record.finding.state === 'REJECTED' ? 'REOPENED_CANDIDATE' : 'PRE_EXISTING' };
    });
    for (const [key, record] of nextHistory) {
      if (present.has(key)) continue;
      const applicable = record.evidence && verifyEvidenceApplicability(record.evidence, binding).applicable;
      reconciled.push(applicable ? record.finding : { ...record.finding, state: 'NEEDS_VALIDATION', origin: 'HISTORICAL_EVIDENCE_STALE' });
    }
    const result = report({ expectedScope: paths, reviewedScope: [...units.keys()], blockedOrDeferredScope: blocked, findings: reconciled });
    const closure = { ...result, status: result.coverage.coverageStatus === 'COMPLETE' ? 'READY' : 'INCOMPLETE',
      findingStates: tally(result.findings),
      graphUsed: Boolean(edges), limitation: edges ? null : 'BOUNDED_DIRECT_SCOPE_NO_VERIFIED_RELATIONSHIPS',
      ...(notes.length ? { notes: Object.fromEntries(notes) } : {}),
      changes: { ...diff, removedFromScope }, metrics: { analyzed, reused, bytesRead: source.bytes },
      applicabilityContext: binding };
    if (ledger && ledgerId) ledger.recordAssuranceSummary(ledgerId, closure);
    previousFiles = source.files;
    previousUnits = units;
    history = nextHistory;
    current = { paths, configPaths, binding, closure, ledgerId };
    return structuredClone(closure);
  }

  async function verify(findingId, nextState, { signal } = {}) {
    if (!executor || !current || current.closure.status !== 'READY' || unsettledExecutionCount(root)) {
      return { ok: false, reason: 'VERIFICATION_UNAVAILABLE' };
    }
    const start = current;
    const detected = start.closure.findings.find(item => item.id === findingId);
    if (!detected) return { ok: false, reason: 'FINDING_NOT_IN_SCOPE' };
    const key = JSON.stringify([detected.ruleId, detected.rootCauseKey]);
    if (!history.has(key) && history.size >= MAX_FINDINGS) return { ok: false, reason: 'VERIFICATION_HISTORY_LIMIT' };
    const prior = history.get(key)?.finding;
    const usePrior = (nextState === 'REGRESSED' && prior?.state === 'VERIFIED_FIXED') ||
      (nextState === 'VERIFIED_FIXED' && prior?.state === 'REMEDIATED');
    const finding = usePrior ? { ...prior, locations: detected.locations } : detected;
    const unchanged = () => {
      if (start !== current) return false;
      const now = snapshot(root, start.paths, start.configPaths);
      return !now.blocked.size && now.sourceDigest === start.binding.sourceDigest;
    };
    if (!Array.isArray(finding?.locations) || finding.locations.some(loc => !start.paths.includes(loc.path)) || !unchanged()) {
      return { ok: false, reason: 'VERIFICATION_SCOPE_OR_SOURCE_CHANGED' };
    }
    let plan;
    try { plan = verificationPlan(structuredClone(finding), nextState); }
    catch { return { ok: false, reason: 'INVALID_VERIFICATION_PLAN' }; }
    const capabilities = executor.discover();
    const allowed = capabilityId => {
      try { return authorize(Object.freeze({ capabilityId, workspaceRoot: root, effect: 'read' })) === true; }
      catch { return false; }
    };
    if (!plan || !Array.isArray(plan.steps) || !plan.steps.length || plan.steps.length > 16 ||
      typeof plan.inspect !== 'function' || plan.steps.some(step => !capabilities.some(
        cap => cap.id === step.capabilityId && cap.effect === 'read' && !cap.privileged) ||
        !allowed(step.capabilityId))) {
      return { ok: false, reason: 'NO_AUTHORIZED_READ_ONLY_VERIFICATION_PLAN' };
    }
    const attest = createFindingVerifier({ observe: async () => {
      const execution = await executor.executeComposite(plan.steps, { concurrency: 1, failFast: true, signal });
      if (execution.status !== 'PASSED' || execution.results.some(step =>
        step.receipt?.settlement !== 'COMPLETED' || step.receipt.truncated) ||
        signal?.aborted || unsettledExecutionCount(root) || !unchanged()) return null;
      try { return await plan.inspect(execution); } catch { return null; }
    } });
    const evidence = await attest(finding, nextState, start.binding);
    if (!evidence || signal?.aborted || unsettledExecutionCount(root) || !unchanged()) {
      return { ok: false, reason: 'INDEPENDENT_VERIFICATION_INCONCLUSIVE' };
    }
    const result = transitionFinding(finding, nextState, { evidence, context: start.binding, confidence: 'VERIFIED' });
    if (result.ok) {
      const findings = start.closure.findings.map(item => item.id === findingId ? result.finding : item);
      const closure = { ...start.closure, ...report({ ...start.closure.coverage, findings }), findingStates: tally(findings) };
      if (ledger && start.ledgerId) ledger.recordAssuranceSummary(start.ledgerId, closure);
      history.set(key, { evidence, finding: result.finding });
      current = { ...start, closure };
      return structuredClone(result);
    }
    return result;
  }

  function markRemediated(findingId) {
    const finding = current?.closure.findings.find(item => item.id === findingId);
    const key = finding && JSON.stringify([finding.ruleId, finding.rootCauseKey]);
    const record = history.get(key);
    const result = transitionFinding(record?.finding, 'REMEDIATED');
    if (result.ok) {
      const findings = current.closure.findings.map(item => item.id === findingId ? result.finding : item);
      const closure = { ...current.closure, ...report({ ...current.closure.coverage, findings }), findingStates: tally(findings) };
      if (ledger && current.ledgerId) ledger.recordAssuranceSummary(current.ledgerId, closure);
      history.set(key, { finding: result.finding, evidence: record.evidence });
      current = { ...current, closure };
    }
    return structuredClone(result);
  }

  return Object.freeze({ review, verify, markRemediated });
}
