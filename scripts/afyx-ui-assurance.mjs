/**
 * AFYX adaptive UI/UX assurance (AUA).
 *
 * Connects the UI rules and wiring comparison to what already exists: findings use the
 * AfyxAssurance/v1 contract, evidence reuse and invalidation belong to the incremental review host.
 * Read-only. Runs only for an explicit file scope and never starts a browser by itself.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, realpathSync } from 'node:fs';
import { extname, isAbsolute, join, posix, relative, resolve, sep } from 'node:path';
import { ASSURANCE_CONTRACT, createFinding } from './afyx-context-source.mjs';
import { createIncrementalReviewHost, readSource, scopedPath } from './afyx-incremental-review.mjs';
import { createAssuranceAuditReport } from './afyx-security-auditor.mjs';
import { evaluateUiRules, getUiRule, UI_RULESET_DIGEST, WAIVABLE_CLASSES } from './afyx-ui-rules.mjs';
import { readUiSource } from './afyx-ui-source.mjs';
import { compareUiWiring } from './afyx-ui-wiring.mjs';

export const UI_ASSURANCE_CONTRACT = 'AfyxUiAssurance/v1';
export const DESIGN_CONTRACT = 'AfyxDesignContract/v1';
export const DESIGN_CONTRACT_FILE = 'afyx-design.json';
const UI_EXTENSIONS = new Set(['.html', '.htm', '.jsx', '.tsx', '.js', '.ts', '.mjs', '.cjs', '.mts', '.css', '.scss', '.xml', '.vue', '.svelte', '.astro', '.less', '.sass']);
const DEFAULT_OUTPUT_BYTES = 24_000;
const SEVERITY = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'];
const digest = (value) => createHash('sha256').update(value).digest('hex');
const plain = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const shortText = (value, max = 200) => typeof value === 'string' && value.trim() !== '' && value.length <= max && !/[\x00-\x1f]/.test(value);

/** Digest an exception is bound to, so editing the line ends the approval. */
export const exceptionDigest = (line) => digest(line.trim());

/**
 * Validate a project design contract. Exceptions can cover only advisory and performance rules;
 * one for a functional, security, accessibility or compatibility rule is rejected and reported.
 */
export function parseDesignContract(source, { now = new Date() } = {}) {
  const fail = (reason) => { throw new TypeError(`INVALID_DESIGN_CONTRACT: ${reason}`); };
  let data;
  try { data = typeof source === 'string' ? JSON.parse(source) : source; } catch { fail('JSON'); }
  if (!plain(data) || data.contract !== DESIGN_CONTRACT) fail('contract');
  const allowed = new Set(['contract', 'version', 'brand', 'tokens', 'components', 'accessibility', 'terminology', 'exceptions', '$schema']);
  for (const key of Object.keys(data)) if (!allowed.has(key)) fail(`unknown field ${key.slice(0, 40)}`);
  const color = data.tokens?.color ?? {};
  if (!plain(data.tokens ?? {}) || !plain(color) || Object.keys(color).length > 512 || Object.values(color).some((value) => !shortText(value, 120))) fail('tokens.color');
  const components = new Map();
  for (const [name, mapping] of Object.entries(data.components ?? {})) {
    if (!/^[A-Z][\w.]{0,80}$/.test(name) || !plain(mapping) || !['control', 'field'].includes(mapping.kind) || !Array.isArray(mapping.nameProps)
      || mapping.nameProps.length > 16 || mapping.nameProps.some((prop) => !/^[\w-]{1,60}$/.test(prop))) fail('components');
    components.set(name, { kind: mapping.kind, nameProps: [...mapping.nameProps] });
  }
  if (components.size > 256) fail('components');
  const minTargetPx = data.accessibility?.minTargetPx ?? 24;
  if (!plain(data.accessibility ?? {}) || !Number.isFinite(minTargetPx) || minTargetPx < 24 || minTargetPx > 96) fail('accessibility.minTargetPx must be 24-96');
  const terminology = data.terminology ?? [];
  if (!Array.isArray(terminology) || terminology.length > 128 || terminology.some((term) => !plain(term) || !shortText(term.avoid, 80) || !shortText(term.prefer, 80))) fail('terminology');
  if (data.brand !== undefined && (!plain(data.brand) || Object.values(data.brand).some((value) => !shortText(value)))) fail('brand');
  if (!Array.isArray(data.exceptions ?? []) || (data.exceptions ?? []).length > 256) fail('exceptions');
  const exceptions = [], rejected = [];
  for (const entry of data.exceptions ?? []) {
    if (!plain(entry) || !shortText(entry.ruleId, 40) || !shortText(entry.path, 1024) || !shortText(entry.reason, 400) || !shortText(entry.approvedBy, 120)
      || !/^[a-f0-9]{64}$/.test(entry.digest ?? '') || (entry.expires !== undefined && Number.isNaN(Date.parse(entry.expires)))) fail('exceptions entry');
    const rule = getUiRule(entry.ruleId);
    const reason = !rule ? 'UNKNOWN_RULE' : !WAIVABLE_CLASSES.has(rule.class) ? 'PROTECTED_RULE' : entry.expires && Date.parse(entry.expires) <= now.getTime() ? 'EXPIRED' : null;
    if (reason) rejected.push({ ruleId: entry.ruleId, path: entry.path, reason }); else exceptions.push(entry);
  }
  return { brand: data.brand ?? null, tokens: { color: { ...color } }, components: Object.fromEntries(components), accessibility: { minTargetPx }, terminology, exceptions, rejected };
}

function classify(rule, confidence) {
  if (rule.class === 'AESTHETIC') return 'AESTHETIC_ADVISORY';
  if (confidence === 'HEURISTIC') return 'HEURISTIC_CANDIDATE';
  return rule.class === 'ACCESSIBILITY' ? 'ACCESSIBILITY_CONCERN' : 'STRUCTURAL_FINDING';
}

/** Analyze one file into AfyxAssurance/v1 findings plus a note of what could not be decided. */
export function analyzeUiSource(content, path, { odooVersion = null, design = null } = {}) {
  const doc = readUiSource(content, path);
  if (doc.status !== 'SUPPORTED') return { findings: [], blocked: true, note: { status: doc.status, reason: doc.reason } };
  const { findings, unresolved } = evaluateUiRules(doc, { odooVersion, design });
  const lines = findings.length && design?.exceptions.length ? content.split('\n') : [];
  return {
    findings: findings.map((hit) => {
      const rule = getUiRule(hit.ruleId);
      // Structure read from malformed markup is a lead, not structural proof.
      const confidence = doc.malformed ? 'HEURISTIC' : hit.confidence ?? rule.confidence;
      const approval = lines.length && design.exceptions.find((entry) => entry.ruleId === rule.id && entry.path === path && entry.digest === exceptionDigest(lines[hit.line - 1] ?? ''));
      return {
        ...createFinding({ ruleId: rule.id, category: rule.class, severity: rule.severity, confidence, title: rule.title,
          rootCauseKey: `${rule.id}:${path}:${hit.anchor}${approval ? ':approved' : ''}`.slice(0, 512), locations: [{ path, line: hit.line }] }),
        ruleVersion: rule.version, classification: classify(rule, confidence), ...(hit.detail ? { detail: hit.detail } : {}),
        ...(approval ? { exception: { reason: approval.reason, approvedBy: approval.approvedBy, ...(approval.expires ? { expires: approval.expires } : {}) } } : {}),
      };
    }),
    note: unresolved.length || doc.malformed || doc.dialect === 'script'
      ? { dialect: doc.dialect, ...(doc.malformed ? { malformed: true } : {}), unresolved } : undefined,
  };
}

/** Odoo target version from the nearest manifest, for example '17.0.1.0.0' gives '17.0'. */
function odooManifest(root, path) {
  for (let dir = posix.dirname(path); ; dir = posix.dirname(dir)) {
    const manifest = dir === '.' ? '__manifest__.py' : `${dir}/__manifest__.py`;
    if (existsSync(join(root, manifest))) {
      try {
        const match = /['"]version['"]\s*:\s*['"](\d{2}\.\d)(?:\.\d+){1,3}['"]/.exec(readSource(root, manifest).buffer.toString('utf8'));
        return { manifest, version: match?.[1] ?? null };
      } catch { return { manifest, version: null }; }
    }
    if (dir === '.' || dir === '/') return null;
  }
}

/**
 * UI review bound to one workspace. Repeated reviews reuse evidence for unchanged files; a change to
 * the design contract, a manifest, `configPaths`, the ruleset or the Odoo version invalidates it.
 */
export function createUiAssurance({ workspaceRoot, odooVersion = null, ledger } = {}) {
  if (typeof workspaceRoot !== 'string' || !isAbsolute(workspaceRoot) || !lstatSync(workspaceRoot).isDirectory()) throw new Error('TRUSTED_PROJECT_ROOT_REQUIRED');
  const root = realpathSync(workspaceRoot);
  let design = null, versions = new Map(), approvals = '';
  const host = createIncrementalReviewHost({
    workspaceRoot: root, ledger,
    policyIdentity: digest(JSON.stringify(['AUA', UI_RULESET_DIGEST, odooVersion])),
    analyze: (content, path) => analyzeUiSource(content, path, { odooVersion: versions.get(path) ?? null, design }),
    report: createAssuranceAuditReport,
    // Rules judge one file at a time; imported handlers are reported unresolved instead of followed.
    readGraph: (binding) => ({ ...binding, state: 'FRESH', complete: true, edges: current.map((path) => [path, []]) }),
  });
  let current = [];

  function review({ paths, configPaths = [], designContract, full = false, ledgerId = null }) {
    const config = new Set(configPaths.map(scopedPath));
    const contractPath = designContract === undefined ? (existsSync(join(root, DESIGN_CONTRACT_FILE)) ? DESIGN_CONTRACT_FILE : null) : designContract && scopedPath(designContract);
    let before = null;
    design = null;
    if (contractPath) {
      before = readSource(root, contractPath);
      design = parseDesignContract(before.buffer.toString('utf8'));
      config.add(contractPath);
    }
    versions = new Map();
    for (const path of paths) {
      if (extname(path).toLowerCase() !== '.xml') continue;
      const found = odooVersion ? null : odooManifest(root, path);
      if (found) config.add(found.manifest);
      versions.set(path, odooVersion ?? found?.version ?? null);
    }
    // An exception can expire without any file changing.
    const active = JSON.stringify(design?.exceptions ?? []);
    const expired = active !== approvals && approvals !== '';
    approvals = active;
    current = [...new Set(paths)].sort((a, b) => a < b ? -1 : a > b ? 1 : 0);
    const result = host.review({ paths: current, configPaths: [...config].filter((path) => !current.includes(path)), full: full || expired, ledgerId });
    if (before && readSource(root, contractPath).digest !== before.digest) throw new Error('DESIGN_CONTRACT_CHANGED_DURING_REVIEW');
    const { graphUsed, limitation, ...rest } = result;
    return { ...rest, graphUsed: false, limitation: 'FILE_LOCAL_RULES: imported handlers and runtime styles are not resolved.',
      design: design ? { path: contractPath, minTargetPx: design.accessibility.minTargetPx, rejectedExceptions: design.rejected } : null,
      odooVersions: Object.fromEntries([...versions].filter(([, version]) => version)) };
  }
  return Object.freeze({ review });
}

const sessions = new Map();
function session(workspaceRoot, odooVersion) {
  const key = `${workspaceRoot}\0${odooVersion ?? ''}`;
  const found = sessions.get(key) ?? createUiAssurance({ workspaceRoot, odooVersion });
  sessions.delete(key);
  sessions.set(key, found);
  if (sessions.size > 4) sessions.delete(sessions.keys().next().value);
  return found;
}

/** Baseline blobs from Git objects; no checkout, filter or hook runs. */
function gitBaseline(root, ref, paths) {
  if (typeof ref !== 'string' || !/^[A-Za-z0-9][\w./~^-]{0,120}$/.test(ref)) throw new TypeError('INVALID_BASELINE_REF');
  const git = (args, input) => execFileSync('git', args, { cwd: root, input, timeout: 15_000, maxBuffer: 40 * 1024 * 1024, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
  let commit;
  try { commit = git(['rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`]).toString().trim(); } catch { throw new TypeError('BASELINE_REF_NOT_FOUND'); }
  const output = git(['cat-file', '--batch'], paths.map((path) => `${commit}:./${path}\n`).join(''));
  const files = [];
  let at = 0;
  for (const path of paths) {
    const end = output.indexOf(10, at), header = output.subarray(at, end).toString();
    at = end + 1;
    const match = / blob (\d+)$/.exec(header);
    if (!match) continue;
    files.push({ path, content: output.subarray(at, at + Number(match[1])).toString('utf8') });
    at += Number(match[1]) + 1;
  }
  return { commit, files };
}

const rank = (finding) => SEVERITY.indexOf(finding.severity) * 10 + (finding.confidence === 'HEURISTIC' ? 5 : 0) + (finding.classification === 'AESTHETIC_ADVISORY' ? 3 : 0);

/**
 * Fit a report into `maxBytes` without hiding anything: the least severe rows leave first and every
 * omission is counted by severity. `mandatoryOmitted` is set when a HIGH row or a regression had to go.
 */
export function deliverUiReport(report, maxBytes = DEFAULT_OUTPUT_BYTES) {
  const size = (value) => Buffer.byteLength(JSON.stringify(value));
  const rows = [...report.findings].sort((a, b) => rank(a) - rank(b));
  const groups = { waived: report.waived, unresolved: report.unresolved, additions: report.wiring?.additions ?? [] };
  const differences = report.wiring?.differences ?? [];
  const build = (findingCount, differenceCount, extra) => {
    const kept = rows.slice(0, findingCount), gone = rows.slice(findingCount);
    const omitted = { findings: Object.fromEntries(SEVERITY.map((level) => [level, gone.filter((row) => row.severity === level).length]).filter(([, count]) => count)),
      wiring: differences.length - differenceCount, details: extra ? 0 : Object.values(groups).reduce((sum, list) => sum + list.length, 0) };
    const any = gone.length || omitted.wiring || omitted.details;
    const mandatory = gone.some((row) => SEVERITY.indexOf(row.severity) <= 1) || differences.slice(differenceCount).some((row) => row.classification !== 'AUTHORIZED_CHANGE');
    return { ...report, ...(mandatory ? { status: 'INCOMPLETE' } : {}), rules: Object.fromEntries([...new Set(kept.map((row) => row.ruleId))].map((id) => { const rule = getUiRule(id); return [id, { version: rule.version, title: rule.title, remediation: rule.remediation }]; })),
      findings: kept, waived: extra ? groups.waived : [], unresolved: extra ? groups.unresolved : [],
      ...(report.wiring ? { wiring: { ...report.wiring, differences: differences.slice(0, differenceCount), additions: extra ? groups.additions : [] } } : {}),
      ...(any ? { omitted: { ...omitted, mandatoryOmitted: mandatory, recovery: 'Repeat the review with fewer paths to receive every row.' } } : {}) };
  };
  let result = build(rows.length, differences.length, true);
  if (size(result) <= maxBytes) return result;
  let low = 0, high = rows.length + differences.length;
  // Regressions and findings share one priority line: differences are kept before findings.
  while (low < high) {
    const middle = Math.ceil((low + high) / 2), wired = Math.min(differences.length, middle);
    if (size(build(middle - wired, wired, false)) <= maxBytes) low = middle; else high = middle - 1;
  }
  const wired = Math.min(differences.length, low);
  return build(low - wired, wired, false);
}

const row = ({ id, ruleId, severity, confidence, classification, state, origin, detail, locations, exception }) => ({ id, ruleId, severity, confidence, classification, state, origin,
  ...(detail ? { detail } : {}), locations: locations.map(({ path, line }) => ({ path, line })), ...(exception ? { exception } : {}) });

export const uiAssuranceEnabled = (payload = {}, environment = process.env) => payload?.enabled !== false && !/^(?:0|off|false)$/i.test(String(environment?.AFYX_UI_ASSURANCE ?? ''));

/**
 * Route entry point. `payload`: { paths | files, configPaths?, designContract?, odooVersion?, baselineRef? | baseline?,
 * authorizedChanges?, protectedInvariants?, full? }. Paths are relative to the workspace root.
 */
export function runUiAssurance({ workspaceRoot, payload = {}, maxBytes = DEFAULT_OUTPUT_BYTES, environment = process.env } = {}) {
  const head = { contract: UI_ASSURANCE_CONTRACT, assuranceContract: ASSURANCE_CONTRACT };
  if (!uiAssuranceEnabled(payload, environment)) return { ...head, status: 'DISABLED', reason: 'EXPLICIT_OFF', findings: [] };
  if (payload.odooVersion != null && !/^\d{2}\.\d$/.test(payload.odooVersion)) throw new TypeError('INVALID_ODOO_VERSION');
  if (![payload.paths, payload.files, payload.configPaths].every((list) => list === undefined || Array.isArray(list))) throw new TypeError('INVALID_REVIEW_PATH');
  const root = realpathSync(workspaceRoot);
  const requested = (payload.paths ?? payload.files ?? []).map((entry) => {
    const path = typeof entry === 'string' ? entry : entry?.path;
    if (typeof path !== 'string') throw new TypeError('INVALID_REVIEW_PATH');
    return scopedPath((isAbsolute(path) ? relative(root, resolve(path)) : path).split(sep).join('/').replace(/\\/g, '/').replace(/^\.\//, ''));
  });
  const paths = [...new Set(requested)];
  if (paths.length > 120) throw new TypeError('REVIEW_SCOPE_LIMIT');
  const applicable = paths.filter((path) => UI_EXTENSIONS.has(extname(path).toLowerCase()));
  const notApplicable = paths.filter((path) => !applicable.includes(path));
  if (!applicable.length) return { ...head, status: 'NOT_APPLICABLE', reason: paths.length ? 'NO_UI_FILES_IN_SCOPE' : 'NO_EXPLICIT_SCOPE', notApplicable, findings: [] };

  let baseline = null;
  if (payload.baselineRef) baseline = gitBaseline(root, payload.baselineRef, paths);
  else if (Array.isArray(payload.baseline)) baseline = { commit: null, files: payload.baseline };
  const known = new Set(baseline?.files.map((file) => file.path));
  const deleted = applicable.filter((path) => known.has(path) && !existsSync(join(root, path)));
  const reviewed = session(root, payload.odooVersion ?? null).review({ paths: applicable.filter((path) => !deleted.includes(path)),
    configPaths: payload.configPaths, designContract: payload.designContract, full: payload.full === true });

  let wiring = null;
  if (baseline) {
    const candidate = [], unreadable = [];
    for (const path of paths) {
      if (!existsSync(join(root, path))) continue;
      try { candidate.push({ path, content: readSource(root, path).buffer.toString('utf8') }); } catch { unreadable.push(path); }
    }
    wiring = { baseline: baseline.commit ?? 'CALLER_SUPPLIED', ...compareUiWiring({ baseline: baseline.files.filter((file) => !unreadable.includes(file.path)), candidate,
      authorizedChanges: payload.authorizedChanges, protectedInvariants: payload.protectedInvariants }) };
    if (unreadable.length) wiring.coverage.unreadable = unreadable;
    if (payload.authorizedChanges?.length) wiring.authorizationSource = 'CALLER_DECLARED';
  }
  const notes = Object.entries(reviewed.notes ?? {});
  const unresolved = notes.flatMap(([path, note]) => note.unresolved?.length ? [{ path, items: note.unresolved.map((item) => `${item.ruleId}:${item.line}:${item.reason}`) }] : []);
  const malformed = notes.filter(([, note]) => note.malformed).map(([path]) => path);
  const unanalyzed = notes.filter(([, note]) => note.status).map(([path, note]) => ({ path, status: note.status, reason: note.reason }));
  const complete = reviewed.status === 'READY' && !malformed.length && !wiring?.coverage.unreadable;
  return deliverUiReport({
    ...head, status: complete ? 'READY' : 'INCOMPLETE', ruleset: UI_RULESET_DIGEST.slice(0, 16),
    findings: reviewed.findings.filter((finding) => !finding.exception).map(row), waived: reviewed.findings.filter((finding) => finding.exception).map(row), unresolved,
    coverage: { status: complete ? 'COMPLETE' : 'INCOMPLETE', reviewed: reviewed.coverage.reviewedScope ?? applicable.length, blocked: reviewed.coverage.blockedOrDeferredScope ?? [],
      unanalyzed, malformed, notApplicable, deleted },
    design: reviewed.design, odooVersions: reviewed.odooVersions, changes: reviewed.changes, metrics: reviewed.metrics, limitation: reviewed.limitation,
    ...(wiring ? { wiring } : {}),
    runtime: { status: 'NOT_TESTED', followUp: 'afyx_browser action inspectUi on the rendered page, when runtime behaviour matters' },
  }, maxBytes);
}

/** Adapter for an orchestrator request. Invalid input fails with its reason instead of an empty report. */
export function executeUiAssuranceRequest(request, workspaceRoot) {
  // Leave room for the result envelope, so the router never has to cut the report itself.
  const available = (request.budgetLimits?.maxContextBytes ?? DEFAULT_OUTPUT_BYTES + 2048) - 2048;
  try {
    const output = runUiAssurance({ workspaceRoot, payload: request.payload, maxBytes: Math.min(DEFAULT_OUTPUT_BYTES, Math.max(1024, available)) });
    return { status: 'SUCCESS', output, contextBytes: Buffer.byteLength(JSON.stringify(output)),
      evidence: [{ kind: 'ui-assurance', status: output.status, ruleset: output.ruleset ?? null }] };
  } catch (error) {
    const known = /^(?:INVALID_|REVIEW_|UI_WIRING_|BASELINE_|DESIGN_CONTRACT_)/.test(error?.message ?? '');
    return { status: 'FAILED', reason: known ? error.message.slice(0, 200) : 'UI_ASSURANCE_FAILED', output: null };
  }
}
