#!/usr/bin/env node
/**
 * AFYX Engineering Kit - Native Read-Only Security Auditor
 *
 * Deterministic, source-grounded static security analysis for codebases.
 * Audits source code for high-risk execution flaws:
 * - Unsafe Subprocess Execution (arbitrary shell injection)
 * - Hardcoded Secrets & Cryptographic Keys
 * - Path Traversal & Unvalidated File Operations
 * - Insecure Deserialization & Dynamic Code Evaluation
 *
 * Read-only by design; produces verifiable line-level evidence without mutation.
 */

import { readdirSync, lstatSync, realpathSync, openSync, readSync, closeSync, fstatSync, constants, existsSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { extname, join, relative, resolve, isAbsolute, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import {
  ASSURANCE_CONTRACT,
  createFinding,
  deduplicateFindings,
  evaluateCoveragePlan,
  extractSourceOutline,
} from './afyx-context-source.mjs';
import { createIncrementalReviewHost } from './afyx-incremental-review.mjs';

/** Instans per workspace dengan scope dan kebijakan verifikasi milik host. */
export function createIncrementalAssurance({ odoo = true, odooVersion = null, ...host } = {}) {
  return createIncrementalReviewHost({
    ...host,
    policyIdentity: JSON.stringify(['AQSA-04', odoo, odooVersion, host.policyIdentity ?? null]),
    analyze: (content, path) => [
      ...auditContentAsFindings(content, path),
      ...auditSemanticAndQuality(content, path),
      ...(odoo ? auditOdooDomain(content, path, { odooVersion }) : []),
    ],
    report: createAssuranceAuditReport,
  });
}

export const SECURITY_AUDITOR_CONTRACT = 'afyx-security-audit-v1';

export const RISK_LEVELS = Object.freeze({
  CRITICAL: 'CRITICAL',
  HIGH: 'HIGH',
  MEDIUM: 'MEDIUM',
  LOW: 'LOW',
});

const SQL_CTE_PREFIX = '(?:\\(\\s*)*(?:WITH\\s+(?:RECURSIVE\\s+)?[\\w$"]+\\s*(?:\\([^()]{1,200}\\)\\s*)?AS\\s*\\([^()]{1,400}\\)\\s*)?';
const sqlStartFor = (charClass) =>
  `\\s*${SQL_CTE_PREFIX}(?:SELECT\\b${charClass}+\\bFROM|INSERT(?:\\s+OR\\s+\\w+)?\\s+INTO|UPDATE(?:\\s+OR\\s+\\w+)?\\s+\\S${charClass}*\\bSET|DELETE\\s+FROM)\\b`;
// The value can sit where the clause keyword would be: "SELECT " + column + " FROM t".
// Upper-case keywords identify SQL on their own; other spellings need the clause later on the line.
const SQL_KEYWORD = '(?:SELECT|INSERT|UPDATE|DELETE)\\s';
const SQL_CONCATENATED_VALUE = '(?:\\s*\\+\\s*[\'"`][^\'"`\\r\\n]*[\'"`])*\\s*\\+\\s*(?![\'"`])\\S';
const sqlSplitByValue = ['"', "'", '`'].flatMap((quote) => {
  const text = `[^${quote}\\r\\n]*`;
  const opening = `${quote}\\s*(?:EXPLAIN\\s[^${quote}\\r\\n]{0,40})?${SQL_KEYWORD}${text}${quote}${SQL_CONCATENATED_VALUE}`;
  const interpolated = quote === '`'
    ? `${quote}(?=${text}\\$\\{[^}\\r\\n]+\\})`
    : `\\b(?:f|rf|fr)${quote}(?=${text}\\{[^}\\r\\n]+\\})`;
  return [
    new RegExp(opening),
    new RegExp(`${opening}[^\\r\\n]*\\b(?:FROM|SET)\\b`, 'i'),
    new RegExp(`${interpolated}${text}\\b${SQL_KEYWORD}`),
  ];
});
const SQL_MULTILINE_START = new RegExp(`^${sqlStartFor('[\\s\\S]')}`, 'i');

/**
 * Deterministic detection signatures.
 */
export const AUDIT_RULES = Object.freeze([
  {
    id: 'SEC-PROC-01',
    category: 'UNSAFE_PROCESS_EXECUTION',
    severity: RISK_LEVELS.HIGH,
    title: 'Unsafe Subprocess Shell Invocation',
    description: 'Direct invocation of system shell with potential command injection risks.',
    patterns: [
      /\bchild_process\s*\.\s*(?:exec|execSync)\s*\(/i,
      /\b(?:cp|childProcess)\s*\.\s*(?:exec|execSync)\s*\(/i,
      /\bexecSync\s*\([^,)]*shell\s*:\s*true/i,
      /\bsubprocess\s*\.\s*(?:Popen|call|run|check_call|check_output)\s*\([^)]*shell\s*=\s*True/i,
      /\bos\s*\.\s*system\s*\(/i,
    ],
    remediation: 'Use argument-array based subprocess invocation without shell: true (e.g. execFile or execFileSync).',
  },
  {
    id: 'SEC-SECRET-01',
    category: 'HARDCODED_SECRET',
    severity: RISK_LEVELS.CRITICAL,
    title: 'Hardcoded Private Key or Cryptographic Secret',
    description: 'Embedded private cryptographic key or token detected in source or configuration.',
    patterns: [
      /-----BEGIN (?:(?:RSA |DSA |EC |OPENSSH |ENCRYPTED )?PRIVATE KEY|PGP PRIVATE KEY BLOCK)-----/,
      /\b(?:AKIA[A-Z0-9]{16}|ghp_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{75,}|sk-[A-Za-z0-9_-]{24,}|xox[baprs]-[A-Za-z0-9-]{12,})\b/,
      /\beyJ[a-zA-Z0-9_-]{10,}\.eyJ[a-zA-Z0-9_-]{10,}\.[a-zA-Z0-9_-]{10,}\b/,
      /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis):\/\/[^\s"'@/:]*:[^\s"'@/]+@[^\s"'@/]+/i,
    ],
    remediation: 'Extract credentials to environment variables or local secure vault; never commit secrets in code.',
  },
  {
    id: 'SEC-EVAL-01',
    category: 'INSECURE_EVAL_DESERIALIZE',
    severity: RISK_LEVELS.CRITICAL,
    title: 'Dynamic Code Evaluation or Insecure Deserialization',
    description: 'Execution of dynamic strings as code or unsafe deserialization of untrusted payloads.',
    patterns: [
      /\beval\s*\([^)]{3,}\)/,
      /\bnew\s+Function\s*\([^)]*\)/,
      /\bpickle\s*\.\s*loads?\s*\(/,
      /\byaml\s*\.\s*load\s*\((?![^#)\r\n]*,\s*(?:Loader\s*=\s*)?(?:yaml\s*\.\s*)?(?:CSafeLoader|SafeLoader)\s*\))/,
    ],
    remediation: 'Use safe parsing (JSON.parse, ast.literal_eval, yaml.safe_load) rather than dynamic code execution.',
  },
  {
    id: 'SEC-SQL-01',
    category: 'DYNAMIC_SQL',
    severity: RISK_LEVELS.HIGH,
    title: 'Interpolated SQL Statement',
    description: 'A SQL statement contains inline interpolation or concatenation.',
    patterns: [
      new RegExp(`\\b(?:f|rf|fr)"(?=[^"\\r\\n]*\\{[^}\\r\\n]+\\})${sqlStartFor('[^"\\r\\n]')}[^"\\r\\n]*"`, 'i'),
      new RegExp(`\\b(?:f|rf|fr)'(?=[^'\\r\\n]*\\{[^}\\r\\n]+\\})${sqlStartFor("[^'\\r\\n]")}[^'\\r\\n]*'`, 'i'),
      new RegExp('`(?=[^`\\r\\n]*\\$\\{[^}\\r\\n]+\\})' + sqlStartFor('[^`\\r\\n]') + '[^`\\r\\n]*`', 'i'),
      new RegExp(`"${sqlStartFor('[^"\\r\\n]')}[^"\\r\\n]*"(?:\\s*\\+\\s*['"\`][^'"\`\\r\\n]*['"\`])*\\s*\\+\\s*(?!['"\`])\\S`, 'i'),
      new RegExp(`'${sqlStartFor("[^'\\r\\n]")}[^'\\r\\n]*'(?:\\s*\\+\\s*['"\`][^'"\`\\r\\n]*['"\`])*\\s*\\+\\s*(?!['"\`])\\S`, 'i'),
      new RegExp('`' + sqlStartFor('[^`\\r\\n]') + '[^`\\r\\n]*`(?:\\s*\\+\\s*[\'"`][^\'"`\\r\\n]*[\'"`])*\\s*\\+\\s*(?![\'"`])\\S', 'i'),
      new RegExp(`"(?=[^"\\r\\n]*%(?:\\([^)]+\\))?[sdfr])${sqlStartFor('[^"\\r\\n]')}[^"\\r\\n]*"\\s*%\\s*\\S`, 'i'),
      new RegExp(`'(?=[^'\\r\\n]*%(?:\\([^)]+\\))?[sdfr])${sqlStartFor("[^'\\r\\n]")}[^'\\r\\n]*'\\s*%\\s*\\S`, 'i'),
      new RegExp(`"(?=[^"\\r\\n]*\\{[^}\\r\\n]*\\})${sqlStartFor('[^"\\r\\n]')}[^"\\r\\n]*"\\s*\\.\\s*format\\s*\\(`, 'i'),
      new RegExp(`'(?=[^'\\r\\n]*\\{[^}\\r\\n]*\\})${sqlStartFor("[^'\\r\\n]")}[^'\\r\\n]*'\\s*\\.\\s*format\\s*\\(`, 'i'),
      ...sqlSplitByValue,
    ],
    remediation: 'Use parameterized queries or trusted static query fragments.',
  },
  {
    id: 'SEC-PATH-01',
    category: 'PATH_TRAVERSAL',
    severity: RISK_LEVELS.MEDIUM,
    title: 'Potential Path Traversal Pattern',
    description: 'Unvalidated relative path concatenation containing upward traversal indicators.',
    patterns: [
      /(?:readFile|createReadStream|open|unlink)\s*\([^)]*\.\.\//,
      /(?:readFileSync|writeFileSync)\s*\([^)]*\.\.\//,
    ],
    remediation: 'Normalize paths using path.resolve and validate containment within authorized target root.',
  },
]);

const SCANNABLE_EXTENSIONS = new Set([
  '.js', '.mjs', '.cjs', '.ts', '.tsx', '.py', '.sh', '.ps1', '.json', '.yaml', '.yml', '.toml', '.ini', '.cfg', '.tf', '.properties', '.xml'
]);

const IGNORED_DIRECTORIES = new Set([
  'node_modules', '.git', '.afyx-graph', '.coverage', '__pycache__'
]);

/**
 * Scans a single text content for security violations.
 */
export function auditContent(content, filePath = 'unknown') {
  const findings = [];
  const lines = content.split(/\r?\n/);
  const secretRule = AUDIT_RULES.find((rule) => rule.id === 'SEC-SECRET-01');
  const pathFixture = /(?:^|\/)(?:(?:__tests__|tests?)\/(?:[^/]+\/)*fixtures|test-fixtures)\//.test(filePath.replaceAll('\\', '/'));
  const shellNames = new Set(['exec', 'execSync']);
  const spawnNames = new Set(['spawn', 'spawnSync', 'execFile', 'execFileSync']);
  const imports = /(?:import\s*\{([^}]+)\}\s*from\s*|(?:const|let|var)\s*\{([^}]+)\}\s*=\s*require\(\s*)['"](?:node:)?child_process['"]/g;
  for (const match of content.matchAll(imports)) {
    for (const binding of (match[1] ?? match[2]).split(',')) {
      const entry = /^\s*([\w$]+)(?:\s*(?:as|:)\s*([\w$]+))?\s*$/.exec(binding);
      if (!entry) continue;
      if (shellNames.has(entry[1])) shellNames.add(entry[2] ?? entry[1]);
      if (spawnNames.has(entry[1])) spawnNames.add(entry[2] ?? entry[1]);
    }
  }
  const dynamicShell = new RegExp('(?:^|[^\\w$.])(?:' + [...shellNames].map(n => n.replaceAll('$', '\\$')).join('|') + ')\\s*\\(\\s*[^\\s\'"\\x60]');
  const shellSpawn = new RegExp('(?:^|[^\\w$.])(?:' + [...spawnNames].map(n => n.replaceAll('$', '\\$')).join('|') + ')\\s*\\([^\\n]*\\bshell\\s*:\\s*true\\b');
  const interpolatedShell = new RegExp('(?:^|[^\\w$.])(?:' + [...shellNames].map(n => n.replaceAll('$', '\\$')).join('|') + ')\\s*\\(\\s*\\x60[^\\x60]*\\$\\{');
  const shellCommand = new RegExp('(?:^|[^\\w$.])(?:' + [...spawnNames].map(n => n.replaceAll('$', '\\$')).join('|') +
    ')\\s*\\(\\s*[\'" ](?:[\\w/.-]*/)?(?:sh|bash|zsh|cmd(?:\\.exe)?|powershell(?:\\.exe)?|pwsh)[\'"]\\s*,\\s*\\[\\s*[\'"](?:-c|/c|-command)[\'"]', 'i');
  const assignment = /\b(password|client[_-]?secret|aws_secret_access_key|api[_-]?key|secret[_-]?token|auth[_-]?token|token|secret)\b['"]?\s*[:=]\s*(?:"([^"\r\n]+)"|'([^'\r\n]+)'|([A-Za-z0-9_+/=-]{12,})(?=\s*(?:[#;,]|$)))/i;
  const configSecret = ['.toml', '.tf'].includes(extname(filePath).toLowerCase());
  const placeholder = /^(?:example|sample|placeholder|dummy|redacted|changeme|your[-_]|insert[-_]|\$\{|<|\*+|xxx)/i;
  for (const [index, line] of lines.entries()) {
    const trimmed = line.trim();
    const assigned = assignment.exec(trimmed);
    const value = assigned?.slice(2).find(part => part !== undefined);
    const generic = /^(?:token|secret)$/i.test(assigned?.[1] ?? '');
    const secret = secretRule.patterns.some(pattern => pattern.test(trimmed))
      || (value && (configSecret || (!generic && value.length >= 12)) && !placeholder.test(value));
    const comment = /^(?:\/\/|#|\*)/.test(trimmed);
    const processSignature = /^(?:exec|execSync)\s*\(\s*(?:[\w$]+\s*:\s*[^)]+\)|[\w$]*\s*\)\s*\{)/.test(trimmed);
    for (const rule of AUDIT_RULES) {
      const matches = rule === secretRule ? secret : !comment &&
        !(rule.id === 'SEC-PATH-01' && pathFixture) &&
        (rule.patterns.some(pattern => pattern.test(trimmed))
          || (rule.id === 'SEC-PROC-01' && !processSignature && (dynamicShell.test(trimmed) || interpolatedShell.test(trimmed) || shellSpawn.test(trimmed) || shellCommand.test(trimmed))));
      if (!matches) continue;
      findings.push({
        ruleId: rule.id,
        category: rule.category,
        severity: rule.severity,
        title: rule.title,
        filePath,
        lineNumber: index + 1,
        snippet: '[REDACTED: source line]',
        verification: 'HEURISTIC_CANDIDATE',
        remediation: rule.remediation,
      });
    }
  }
  // Bounded multiline scan for SEC-SQL-01 (JS template literals and Python triple-quoted queries).
  const sqlRule = AUDIT_RULES.find((rule) => rule.id === 'SEC-SQL-01');
  if (sqlRule) {
    const sqlLines = new Set(findings.filter((f) => f.ruleId === 'SEC-SQL-01').map((f) => f.lineNumber));
    const lineAtOffset = (offset) => content.slice(0, offset).split(/\r?\n/).length;
    const isCommentLine = (lineNo) => /^(?:\/\/|#|\*)/.test((lines[lineNo - 1] ?? '').trim());
    const multilineSpecs = [
      { regex: /`([^`]{1,4000})`/g, interp: /\$\{[^}\r\n]+\}/ },
      { regex: /\b(?:f|rf|fr)"""([\s\S]{1,4000}?)"""/g, interp: /\{[^}\r\n]+\}/ },
      { regex: /\b(?:f|rf|fr)'''([\s\S]{1,4000}?)'''/g, interp: /\{[^}\r\n]+\}/ },
      { regex: /"""([\s\S]{1,4000}?)"""\s*%\s*\S/g, interp: /%(?:\([^)]+\))?[sdfr]/ },
      { regex: /'''([\s\S]{1,4000}?)'''\s*%\s*\S/g, interp: /%(?:\([^)]+\))?[sdfr]/ },
      { regex: /"""([\s\S]{1,4000}?)"""\s*\.\s*format\s*\(/g, interp: /\{[^}\r\n]*\}/ },
      { regex: /'''([\s\S]{1,4000}?)'''\s*\.\s*format\s*\(/g, interp: /\{[^}\r\n]*\}/ },
    ];
    for (const { regex, interp } of multilineSpecs) {
      for (const match of content.matchAll(regex)) {
        const body = match[1];
        if (!body.includes('\n') && !body.includes('\r')) continue;
        if (!SQL_MULTILINE_START.test(body) || !interp.test(body)) continue;
        const lineNumber = lineAtOffset(match.index ?? 0);
        if (isCommentLine(lineNumber) || sqlLines.has(lineNumber)) continue;
        sqlLines.add(lineNumber);
        findings.push({
          ruleId: sqlRule.id,
          category: sqlRule.category,
          severity: sqlRule.severity,
          title: sqlRule.title,
          filePath,
          lineNumber,
          snippet: '[REDACTED: source line]',
          verification: 'HEURISTIC_CANDIDATE',
          remediation: sqlRule.remediation,
        });
      }
    }
  }
  return findings;
}

/**
 * Convert heuristic auditContent() matches into AfyxAssurance/v1 CANDIDATE findings
 * grouped by root cause while preserving distinct affected locations.
 */
export function auditContentAsFindings(content, filePath = 'unknown', options = {}) {
  const raw = auditContent(content, filePath);
  const candidates = raw.map((hit) => createFinding({
    ruleId: hit.ruleId,
    category: hit.category,
    severity: hit.severity,
    confidence: 'HEURISTIC',
    state: 'CANDIDATE',
    title: hit.title,
    rootCauseKey: options.rootCauseKey || `${hit.ruleId}:${hit.category}`,
    workspaceRoot: options.workspaceRoot || null,
    sourceIdentity: options.sourceIdentity || null,
    locations: [{ path: hit.filePath, line: hit.lineNumber }],
  }));
  return deduplicateFindings(candidates);
}

/**
 * Assemble a unified AfyxAssurance/v1 audit report with coverage intelligence.
 */
export function createAssuranceAuditReport({
  expectedScope = [],
  reviewedScope = [],
  blockedOrDeferredScope = [],
  notApplicableScope = [],
  findings = [],
} = {}) {
  const deduplicated = deduplicateFindings(findings);
  const coverage = evaluateCoveragePlan({
    expectedScope,
    reviewedScope,
    blockedOrDeferredScope,
    notApplicableScope,
    findings: deduplicated,
  });
  return {
    contract: ASSURANCE_CONTRACT,
    findings: deduplicated,
    coverage,
  };
}

function findEnclosingSymbol(symbols, lineNumber) {
  for (const sym of symbols || []) {
    if (lineNumber >= sym.startLine && lineNumber <= sym.endLine) return sym;
  }
  return null;
}

/**
 * Semantic and structural quality/security checks using stateless outlines and
 * optional verified fresh Graph evidence (falls back gracefully if Graph is unavailable/stale).
 */
export function auditSemanticAndQuality(content, filePath = 'unknown', options = {}) {
  const normFile = String(filePath).replaceAll('\\', '/');
  const lines = content.split(/\r?\n/);
  const outline = extractSourceOutline(content, normFile);
  const symbols = outline.symbols || [];
  const findings = [];

  // 1. Reuse base rules and enrich with enclosing symbol context
  const baseFindings = auditContentAsFindings(content, normFile, options);
  for (const f of baseFindings) {
    const firstLoc = f.locations[0];
    const sym = firstLoc ? findEnclosingSymbol(symbols, firstLoc.line) : null;
    findings.push({
      ...f,
      confidence: sym ? 'STRUCTURAL' : f.confidence,
      locations: f.locations.map((loc) => {
        const locSym = findEnclosingSymbol(symbols, loc.line);
        return locSym ? { ...loc, symbol: locSym.name } : loc;
      }),
    });
  }

  // 2. Empty catch / swallowed error block (QUAL-ERR-01)
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (/catch\s*\([^)]*\)\s*\{\s*\}/.test(trimmed) || /catch\s*\{\s*\}/.test(trimmed)) {
      const sym = findEnclosingSymbol(symbols, i + 1);
      findings.push(createFinding({
        ruleId: 'QUAL-ERR-01',
        category: 'ERROR_HANDLING',
        severity: RISK_LEVELS.MEDIUM,
        confidence: 'STRUCTURAL',
        state: 'CANDIDATE',
        title: 'Swallowed Exception in Empty Catch Block',
        rootCauseKey: `QUAL-ERR-01:${normFile}:${sym?.name || i + 1}`,
        workspaceRoot: options.workspaceRoot || null,
        sourceIdentity: options.sourceIdentity || null,
        locations: [{ path: normFile, line: i + 1, ...(sym ? { symbol: sym.name } : {}) }],
      }));
    }
  }

  // 3. Unclosed file descriptor resource lifecycle (QUAL-RES-01)
  if (/\bopenSync\s*\(/.test(content) && !/\bcloseSync\s*\(/.test(content)) {
    const idx = lines.findIndex((ln) => /\bopenSync\s*\(/.test(ln));
    const sym = findEnclosingSymbol(symbols, idx + 1);
    findings.push(createFinding({
      ruleId: 'QUAL-RES-01',
      category: 'RESOURCE_LIFECYCLE',
      severity: RISK_LEVELS.MEDIUM,
      confidence: 'STRUCTURAL',
      state: 'CANDIDATE',
      title: 'File Descriptor Opened Without Matching closeSync Cleanup',
      rootCauseKey: `QUAL-RES-01:${normFile}:${sym?.name || 'module'}`,
      workspaceRoot: options.workspaceRoot || null,
      sourceIdentity: options.sourceIdentity || null,
      locations: [{ path: normFile, line: idx + 1, ...(sym ? { symbol: sym.name } : {}) }],
    }));
  }

  // 4. Uncontained path sink (SEC-PATH-02): resolve/join with variable input passed to fs read/write without containment guard
  const hasContainment = /\b(?:assertPathContained|checkPathContainment|isInside|inside\s*\()\b/.test(content);
  if (!hasContainment && /\b(?:readFileSync|writeFileSync|unlinkSync|rmSync)\s*\(\s*(?:resolve|join)\s*\(/.test(content)) {
    const idx = lines.findIndex((ln) => /\b(?:readFileSync|writeFileSync|unlinkSync|rmSync)\s*\(\s*(?:resolve|join)\s*\(/.test(ln));
    const sym = findEnclosingSymbol(symbols, idx + 1);
    findings.push(createFinding({
      ruleId: 'SEC-PATH-02',
      category: 'PATH_CONTAINMENT',
      severity: RISK_LEVELS.HIGH,
      confidence: 'STRUCTURAL',
      state: 'CANDIDATE',
      title: 'Filesystem Sink Uses resolve/join Without Workspace Containment Check',
      rootCauseKey: `SEC-PATH-02:${normFile}:${sym?.name || 'module'}`,
      workspaceRoot: options.workspaceRoot || null,
      sourceIdentity: options.sourceIdentity || null,
      locations: [{ path: normFile, line: idx + 1, ...(sym ? { symbol: sym.name } : {}) }],
    }));
  }

  // 5. Untrusted caller-supplied verified/trust flag accepted directly (SEC-AUTH-01)
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (/(?:req\.body|payload|input)\.(?:verified|isAdmin|trusted)\s*(?:===?\s*true|&&|\|\|)/.test(trimmed)
      && !/signature|hmac|digest|authorize/i.test(content)) {
      const sym = findEnclosingSymbol(symbols, i + 1);
      findings.push(createFinding({
        ruleId: 'SEC-AUTH-01',
        category: 'TRUST_BOUNDARY',
        severity: RISK_LEVELS.HIGH,
        confidence: 'STRUCTURAL',
        state: 'CANDIDATE',
        title: 'Caller-Supplied Trust/Verification Flag Accepted Without Independent Proof',
        rootCauseKey: `SEC-AUTH-01:${normFile}:${sym?.name || i + 1}`,
        workspaceRoot: options.workspaceRoot || null,
        sourceIdentity: options.sourceIdentity || null,
        locations: [{ path: normFile, line: i + 1, ...(sym ? { symbol: sym.name } : {}) }],
      }));
    }
  }

  return deduplicateFindings(findings);
}

/**
 * Version-aware Odoo domain security and business-logic checks for Python, XML, and ir.model.access.csv.
 */
export function auditOdooDomain(content, filePath = 'unknown', options = {}) {
  const normFile = String(filePath).replaceAll('\\', '/');
  const ext = extname(normFile).toLowerCase();
  const lines = content.split(/\r?\n/);
  const findings = [];
  const baseName = normFile.split('/').pop() || '';

  if (baseName === 'ir.model.access.csv') {
    for (let i = 0; i < lines.length; i++) {
      const cols = lines[i].split(',');
      if (cols.length < 8) continue;
      const groupId = cols[3]?.trim() || '';
      const permWrite = cols[5]?.trim() === '1';
      const permCreate = cols[6]?.trim() === '1';
      const permUnlink = cols[7]?.trim() === '1';
      if ((groupId === 'base.group_user' || groupId === 'base.group_portal') && (permWrite || permCreate || permUnlink) && options.hasRecordRule !== true) {
        findings.push(createFinding({
          ruleId: 'ODOO-ACL-01',
          category: 'ODOO_ACCESS_CONTROL',
          severity: RISK_LEVELS.HIGH,
          confidence: 'STRUCTURAL',
          state: 'NEEDS_VALIDATION',
          title: `Broad Write/Create/Unlink ACL for ${groupId} Without Verified Record Rule`,
          rootCauseKey: `ODOO-ACL-01:${normFile}:${groupId}`,
          workspaceRoot: options.workspaceRoot || null,
          locations: [{ path: normFile, line: i + 1 }],
        }));
      }
    }
    return deduplicateFindings(findings);
  }

  if (ext === '.xml') {
    for (let i = 0; i < lines.length; i++) {
      if (/<(?:field|button)\b[^>]*\b(?:groups|invisible)=/.test(lines[i]) && options.backendChecked === false) {
        findings.push(createFinding({
          ruleId: 'ODOO-UI-AUTH-01',
          category: 'ODOO_UI_VS_BACKEND',
          severity: RISK_LEVELS.MEDIUM,
          confidence: 'STRUCTURAL',
          state: 'NEEDS_VALIDATION',
          title: 'UI Visibility/Groups Attribute Relied Upon Without Verified Backend Authorization',
          rootCauseKey: `ODOO-UI-AUTH-01:${normFile}`,
          workspaceRoot: options.workspaceRoot || null,
          locations: [{ path: normFile, line: i + 1 }],
        }));
      }
    }
    return deduplicateFindings(findings);
  }

  if (ext !== '.py') return [];

  const outline = extractSourceOutline(content, normFile);
  const symbols = outline.symbols || [];
  const hasAccessGuard = /\b(?:check_access_rights|check_access_rule|has_group|company_id)\b/.test(content);

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    const sym = findEnclosingSymbol(symbols, i + 1);

    // ODOO-SQL-01: cr.execute with f-string / % / .format / +
    if (/(?:self\._cr|cr)\.execute\s*\(\s*(?:f['"]|[^,)]*['"]\s*(?:%|\.format\s*\(|\+))/.test(trimmed)) {
      findings.push(createFinding({
        ruleId: 'ODOO-SQL-01',
        category: 'ODOO_SQL_SAFETY',
        severity: RISK_LEVELS.CRITICAL,
        confidence: 'STRUCTURAL',
        state: 'CANDIDATE',
        title: 'Unsafe Interpolated SQL in Odoo cr.execute()',
        rootCauseKey: `ODOO-SQL-01:${normFile}:${sym?.name || i + 1}`,
        workspaceRoot: options.workspaceRoot || null,
        locations: [{ path: normFile, line: i + 1, ...(sym ? { symbol: sym.name } : {}) }],
      }));
    }

    // ODOO-SUDO-01: .sudo() without ACL/company guard
    if (/\.sudo\s*\(/.test(trimmed) && !hasAccessGuard) {
      findings.push(createFinding({
        ruleId: 'ODOO-SUDO-01',
        category: 'ODOO_PRIVILEGE_BOUNDARY',
        severity: RISK_LEVELS.HIGH,
        confidence: 'STRUCTURAL',
        state: 'NEEDS_VALIDATION',
        title: 'Odoo .sudo() Escalation Without Explicit ACL or Multi-Company Guard',
        rootCauseKey: `ODOO-SUDO-01:${normFile}:${sym?.name || i + 1}`,
        workspaceRoot: options.workspaceRoot || null,
        locations: [{ path: normFile, line: i + 1, ...(sym ? { symbol: sym.name } : {}) }],
      }));
    }

    // ODOO-CTRL-01: @http.route(..., auth='public'|'none') performing mutation
    if (/@http\.route\s*\([^)]*auth\s*=\s*['"](?:public|none)['"]/.test(trimmed)) {
      const blockEnd = Math.min(lines.length, i + 15);
      const block = lines.slice(i, blockEnd).join('\n');
      if (/\.(?:create|write|unlink)\s*\(/.test(block)) {
        findings.push(createFinding({
          ruleId: 'ODOO-CTRL-01',
          category: 'ODOO_CONTROLLER_BOUNDARY',
          severity: RISK_LEVELS.HIGH,
          confidence: 'STRUCTURAL',
          state: 'CANDIDATE',
          title: 'Public/Unauthenticated Odoo Controller Route Performs Model Mutation',
          rootCauseKey: `ODOO-CTRL-01:${normFile}:${i + 1}`,
          workspaceRoot: options.workspaceRoot || null,
          locations: [{ path: normFile, line: i + 1 }],
        }));
      }
    }

    // ODOO-STATE-01: action_* transition writing state without checking prior state
    if (/def\s+(action_\w+)\s*\(/.test(trimmed)) {
      const end = sym?.endLine ? Math.min(lines.length, sym.endLine) : Math.min(lines.length, i + 15);
      const body = lines.slice(i + 1, end).join('\n');
      if (/write\s*\(\s*\{[^}]*['"]state['"]/.test(body) && !/\b(?:state\s*(?:==|!=|in|not in)|filtered)\b/.test(body)) {
        findings.push(createFinding({
          ruleId: 'ODOO-STATE-01',
          category: 'ODOO_BUSINESS_STATE',
          severity: RISK_LEVELS.MEDIUM,
          confidence: 'STRUCTURAL',
          state: 'CANDIDATE',
          title: 'Odoo State Transition Action Writes State Without Prior State Guard',
          rootCauseKey: `ODOO-STATE-01:${normFile}:${sym?.name || i + 1}`,
          workspaceRoot: options.workspaceRoot || null,
          locations: [{ path: normFile, line: i + 1, ...(sym ? { symbol: sym.name } : {}) }],
        }));
      }
    }
  }

  return deduplicateFindings(findings);
}

/**
 * Run bounded semantic, quality, and Odoo domain assurance across scoped files.
 * Honors explicit OFF and degrades gracefully when Graph index is missing or stale.
 */
export function runSemanticAssurance(files, options = {}) {
  if (options.enabled === false) {
    return {
      contract: ASSURANCE_CONTRACT,
      status: 'DISABLED',
      reason: 'EXPLICIT_OFF',
      graphUsed: false,
      findings: [],
      coverage: evaluateCoveragePlan({ expectedScope: [], findings: [] }),
    };
  }
  const graphUsed = options.graphFresh === true && Boolean(options.graphEvidence);
  const graphFallbackReason = graphUsed ? null : 'GRAPH_UNAVAILABLE_OR_STALE';
  const expectedScope = (Array.isArray(files) ? files : []).map((f) => f.path);
  const reviewedScope = [];
  const allFindings = [];

  for (const file of Array.isArray(files) ? files : []) {
    if (!file || typeof file.path !== 'string' || typeof file.content !== 'string') continue;
    reviewedScope.push(file.path);
    allFindings.push(...auditSemanticAndQuality(file.content, file.path, options));
    if (options.odoo !== false) {
      allFindings.push(...auditOdooDomain(file.content, file.path, options));
    }
  }

  const report = createAssuranceAuditReport({
    expectedScope,
    reviewedScope,
    blockedOrDeferredScope: options.blockedOrDeferredScope || [],
    notApplicableScope: options.notApplicableScope || [],
    findings: allFindings,
  });

  return {
    ...report,
    status: 'READY',
    graphUsed,
    graphFallbackReason,
    odooVersion: options.odooVersion || null,
  };
}

export function loadDispositionLedger(ledgerPath) {
  if (!ledgerPath || !existsSync(ledgerPath)) return null;
  try {
    const raw = JSON.parse(readFileSync(ledgerPath, 'utf8'));
    if (!Array.isArray(raw?.entries)) return null;
    const ledger = new Map();
    for (const entry of raw.entries) {
      if (!entry.filePath || !entry.lineNumber || !entry.ruleId || !entry.contextDigest) continue;
      const normPath = entry.filePath.replaceAll('\\', '/');
      // Enforce fail-closed boundary: waivers cannot apply to production sources
      if (!/(?:^|\/)(?:tests?|__tests__|scripts\/tests)\//.test(normPath)) continue;
      const key = `${normPath}:${entry.lineNumber}:${entry.ruleId}`;
      ledger.set(key, entry);
    }
    return ledger;
  } catch {
    return null;
  }
}

/**
 * Recursively audits a directory tree.
 */
export function auditDirectory(rootDir, { failOnSeverity = null, maxFiles = 5000, maxDepth = 20,
  maxFileBytes = 1048576, maxTotalBytes = 67108864, maxFindings = 5000, maxDurationMs = 30000, exclusions = [],
  dispositionPath = undefined, dispositionLedger = undefined } = {}) {
  for (const value of [maxFiles, maxDepth, maxFileBytes, maxTotalBytes, maxFindings, maxDurationMs]) {
    if (!Number.isSafeInteger(value) || value < 1) throw new Error('AUDIT_INVALID_LIMIT');
  }
  let resolvedRoot = resolve(rootDir);
  // macOS /var aliases (and trusted parent aliases) resolve before containment.
  // The selected root itself must still be an ordinary directory.
  try { if (!lstatSync(resolvedRoot).isSymbolicLink()) resolvedRoot = realpathSync(resolvedRoot); } catch { /* reported below */ }
  const excluded = exclusions.map(value => {
    const path = value.replaceAll('\\', '/').replace(/\/$/, '');
    if (!path || isAbsolute(path) || path.includes(':') || path.split('/').some(part => !part || part === '..' || part === '.')) {
      throw new Error('AUDIT_INVALID_EXCLUSION');
    }
    return path;
  });
  if (dispositionLedger === undefined) {
    dispositionLedger = dispositionPath ? loadDispositionLedger(resolve(resolvedRoot, dispositionPath)) : null;
  }
  const findings = [], diagnostics = [], visited = new Set();
  let scannedFilesCount = 0, totalBytes = 0;
  const started = Date.now();
  const diagnostic = (code, file = '') => { if (diagnostics.length < 100) diagnostics.push({ code, path: file }); };
  const within = (file) => { const rel = relative(resolvedRoot, file); return rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel); };
  function walk(dir, depth = 0) {
    if (Date.now() - started >= maxDurationMs || depth > maxDepth) { diagnostic('SCAN_LIMIT'); return; }
    let entries;
    try { const real = realpathSync(dir); if (!within(real) || visited.has(real)) { diagnostic('PATH_BOUNDARY'); return; }
      visited.add(real); entries = readdirSync(dir).sort(); }
    catch { diagnostic('UNREADABLE_DIRECTORY', relative(resolvedRoot, dir)); return; }
    for (const name of entries) {
      if (IGNORED_DIRECTORIES.has(name)) continue;
      if (scannedFilesCount >= maxFiles || totalBytes >= maxTotalBytes || findings.length >= maxFindings || Date.now() - started >= maxDurationMs) { diagnostic('SCAN_LIMIT'); break; }
      const full = join(dir, name), rel = relative(resolvedRoot, full);
      const portable = rel.split(sep).join('/');
      if (excluded.some(path => portable === path || portable.startsWith(path + '/'))) continue;
      let stat;
      try { stat = lstatSync(full); } catch { diagnostic('UNREADABLE_ENTRY', rel); continue; }
      if (stat.isSymbolicLink()) { diagnostic('SYMLINK_SKIPPED', rel); continue; }
      if (stat.isDirectory()) { walk(full, depth + 1); continue; }
      if (!stat.isFile() || !(SCANNABLE_EXTENSIONS.has(extname(name).toLowerCase()) || /^\.env/i.test(name))) continue;
      if (stat.nlink > 1 || stat.size > maxFileBytes || totalBytes + stat.size > maxTotalBytes) { diagnostic('FILE_LIMIT', rel); continue; }
      let fd;
      try {
        if (!within(realpathSync(full))) { diagnostic('PATH_BOUNDARY', rel); continue; }
        fd = openSync(full, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0));
        const opened = fstatSync(fd);
        if (!opened.isFile() || opened.nlink > 1 || opened.ino !== stat.ino || opened.dev !== stat.dev) { diagnostic('FILE_CHANGED', rel); continue; }
        const bytes = Buffer.alloc(Math.min(maxFileBytes, stat.size) + 1);
        const count = readSync(fd, bytes, 0, bytes.length, 0);
        const closedSnapshot = fstatSync(fd);
        if (count !== opened.size || opened.size !== stat.size || closedSnapshot.size !== opened.size ||
            closedSnapshot.mtimeMs !== opened.mtimeMs || closedSnapshot.ctimeMs !== opened.ctimeMs) {
          diagnostic('FILE_CHANGED', rel);
          continue;
        }
        totalBytes += count; scannedFilesCount++;
        const contentStr = bytes.subarray(0, count).toString('utf8');
        const found = auditContent(contentStr, rel);
        if (dispositionLedger && found.length > 0) {
          const lines = contentStr.split(/\r?\n/);
          for (const item of found) {
            const key = `${item.filePath.replaceAll('\\', '/')}:${item.lineNumber}:${item.ruleId}`;
            const waiver = dispositionLedger.get(key);
            if (waiver && waiver.disposition !== 'REMEDIATED') {
              const lineText = lines[item.lineNumber - 1] ?? '';
              const digest = createHash('sha256').update(lineText.trim()).digest('hex');
              if (digest === waiver.contextDigest) {
                item.waived = true;
                item.waiverId = waiver.id;
                item.classification = waiver.classification;
                item.rationale = waiver.rationale;
                item.disposition = waiver.disposition;
              }
            }
          }
        }
        const available = maxFindings - findings.length;
        findings.push(...found.slice(0, available));
        if (found.length > available) diagnostic('FINDING_LIMIT', rel);
      } catch { diagnostic('UNREADABLE_FILE', rel); }
      finally { if (fd !== undefined) closeSync(fd); }
    }
  }
  try {
    if (lstatSync(resolvedRoot).isSymbolicLink() || realpathSync(resolvedRoot) !== resolvedRoot) diagnostic('UNSAFE_ROOT');
    else if (!lstatSync(resolvedRoot).isDirectory()) diagnostic('INVALID_ROOT');
    else walk(resolvedRoot);
  } catch { diagnostic('UNREADABLE_ROOT'); }
  const activeFindings = findings.filter((f) => !f.waived);
  const waivedFindings = findings.filter((f) => f.waived);
  const summary = Object.fromEntries(Object.entries(RISK_LEVELS).map(([key, level]) => [key.toLowerCase(), activeFindings.filter((f) => f.severity === level).length]));
  const waivedSummary = Object.fromEntries(Object.entries(RISK_LEVELS).map(([key, level]) => [key.toLowerCase(), waivedFindings.filter((f) => f.severity === level).length]));
  const failing = failOnSeverity === 'HIGH' ? summary.critical + summary.high > 0 : summary.critical > 0;
  return { contract: SECURITY_AUDITOR_CONTRACT, targetRoot: resolvedRoot, scannedFilesCount, totalBytes,
    status: failing ? 'FAIL' : diagnostics.length ? 'INCOMPLETE' : activeFindings.length ? 'WARNING' : 'PASS',
    summary, waivedSummary, findings: activeFindings, waivedFindings, diagnostics,
    coverage: diagnostics.length ? 'PARTIAL' : 'COMPLETE_WITHIN_RULES',
    verification: 'HEURISTIC_CANDIDATES_NOT_CONFIRMED_VULNERABILITIES' };
}

function isMainModule() {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); }
  catch { return false; }
}

if (isMainModule()) {
  try {
    const args = parseArgs({ allowPositionals: true, tokens: true, options: {
      help: { type: 'boolean', short: 'h' },
      json: { type: 'boolean' },
      format: { type: 'string' },
      'max-files': { type: 'string' },
      exclude: { type: 'string', multiple: true },
      disposition: { type: 'string' },
      'no-disposition': { type: 'boolean' },
    } });
    const { values, positionals, tokens } = args;
    const seen = new Set();
    for (const token of tokens) {
      if (token.kind !== 'option' || token.name === 'exclude') continue;
      if (seen.has(token.name)) throw new Error('AUDIT_DUPLICATE_OPTION');
      seen.add(token.name);
    }
    const format = values.format ?? (values.json ? 'json' : 'text');
    if (positionals.length > 1 || (values.json && values.format !== undefined) || !['json', 'text'].includes(format)) {
      throw new Error('AUDIT_INVALID_ARGUMENTS');
    }
    if (values['max-files'] !== undefined && !/^[1-9][0-9]*$/.test(values['max-files'])) {
      throw new Error('AUDIT_INVALID_LIMIT');
    }
    const maxFiles = values['max-files'] === undefined ? undefined : Number(values['max-files']);
    if (maxFiles !== undefined && !Number.isSafeInteger(maxFiles)) throw new Error('AUDIT_INVALID_LIMIT');
    if (values.help) {
      console.log('Usage: node scripts/afyx-security-auditor.mjs [ROOT] [--json | --format json|text] [--max-files N] [--exclude RELATIVE_PATH ...] [--disposition PATH] [--no-disposition]');
    } else {
      const dispositionPath = values['no-disposition'] ? '' : values.disposition;
      const report = auditDirectory(positionals[0] ?? process.cwd(), { maxFiles, exclusions: values.exclude, dispositionPath });
      if (format === 'json') console.log(JSON.stringify(report, null, 2));
      else {
        console.log(`[security-audit] ${report.status} (${report.scannedFilesCount} files, ${report.coverage})`);
        for (const item of report.findings) console.log(`[${item.severity}] ${item.ruleId} ${item.filePath}:${item.lineNumber}`);
        for (const item of report.diagnostics) console.log(`[coverage] ${item.code} ${item.path}`);
        if (report.waivedFindings?.length > 0) {
          console.log(`[security-audit] Waived test fixtures/false positives: ${report.waivedFindings.length}`);
        }
      }
      if (report.status === 'FAIL' || report.coverage === 'PARTIAL' || report.status === 'INCOMPLETE') process.exitCode = 1;
    }
  } catch {
    console.error('[security-audit] Invalid options. See --help.');
    process.exitCode = 2;
  }
}
