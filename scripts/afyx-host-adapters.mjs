/**
 * Real Installed Host Component Adapters for Afyx Universal Interoperability.
 *
 * Connects the host-neutral Afyx capability orchestrator to actual installed
 * component runtimes, MCP servers, CLIs, and skill surfaces in the target environment.
 *
 * Implements genuine host wiring:
 * - Afyx Graph: Dispatches to installed afyx-graph.js runtime on target project
 * - Afyx Context: Invokes installed afyx-context CLI / bridge for bounded reduction & recovery
 * - Afyx Forge: Queries installed afyx-forge.js for assistive guidance (blocks autonomous unless A8)
 * - Skills (Odoo, Expert, Efficient Coding): Reads authoritative installed SKILL.md & reference manifests
 * - Codex Usage Tracking: Invokes passive PowerShell telemetry module where supported and authorized
 */

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadExpertGuidance } from './afyx-expert-guidance.mjs';

export const AFYX_HOST_ADAPTERS_CONTRACT = 'AfyxHostAdapters/v1';

/**
 * Safely extracts structured graph evidence (symbols, declarations, calls)
 * from afyx-graph stdout so that downstream host models (Codex, Antigravity)
 * receive explicit, structured evidence in the JSON payload without relying
 * solely on raw unparsed text or falling victim to host string truncation.
 *
 * @param {string} stdout - Raw stdout from afyx-graph CLI execution
 * @param {boolean} [isInventory=false] - Whether the execution was an inventory command
 * @param {string} [projectRoot=null] - Target project root
 * @returns {Array<Object>} Structured evidence entries
 */
export function extractGraphEvidence(stdout, isInventory = false, projectRoot = null) {
  const evidence = [];
  if (typeof stdout !== 'string' || !stdout.trim()) {
    return evidence;
  }

  try {
    if (isInventory) {
      const declRegex = /^-\s+`([A-Za-z0-9_]+)`\s+—\s+`([^:]+):(\d+)`\s+—\s+module\s+`([^`]+)`\s+—\s+values\s+`([^`]+)`/gm;
      let match;
      while ((match = declRegex.exec(stdout)) !== null) {
        evidence.push({
          kind: 'graph-declaration',
          symbol: match[1],
          file: match[2],
          line: Number(match[3]),
          module: match[4],
          value: match[5],
        });
      }
      const matchCount = stdout.match(/\*\*Matches:\*\*\s+(\d+)\s+declarations/);
      if (matchCount) {
        evidence.push({
          kind: 'graph-inventory-summary',
          matchCount: Number(matchCount[1]),
        });
      }
      return evidence;
    }

    // 1. Files and symbol declarations from header: **`file`** — Sym1(kind), Sym2(kind)
    const fileDeclRegex = /^\*\*`([^`]+)`\*\*\s+—\s+(.+)$/gm;
    let fileMatch;
    const fileSymbolsMap = new Map();
    while ((fileMatch = fileDeclRegex.exec(stdout)) !== null) {
      const file = fileMatch[1];
      const declsStr = fileMatch[2];
      const symbols = [];
      const symRegex = /([A-Za-z0-9_]+)(?:\(([^)]+)\))?/g;
      let symMatch;
      while ((symMatch = symRegex.exec(declsStr)) !== null) {
        symbols.push({ name: symMatch[1], type: symMatch[2] || 'unknown' });
      }
      fileSymbolsMap.set(file, symbols);
    }

    // 2. Blast radius items: - `Sym` (file:line) — callers/references
    const blastRegex = /^-\s+`([A-Za-z0-9_]+)`\s+\(([^:]+):(\d+)\)\s+—\s+(.+)$/gm;
    let blastMatch;
    const symbolMap = new Map();
    while ((blastMatch = blastRegex.exec(stdout)) !== null) {
      const sym = blastMatch[1];
      const file = blastMatch[2];
      const line = Number(blastMatch[3]);
      const details = blastMatch[4].trim();
      const key = `${file}:${sym}`;
      const item = {
        kind: 'graph-symbol',
        symbol: sym,
        file,
        line,
        details,
      };
      symbolMap.set(key, item);
    }

    // 3. Reconcile symbols from file declarations
    for (const [file, symbols] of fileSymbolsMap.entries()) {
      for (const s of symbols) {
        const key = `${file}:${s.name}`;
        if (symbolMap.has(key)) {
          const existing = symbolMap.get(key);
          if (s.type && s.type !== 'unknown') {
            existing.type = s.type;
          }
        } else {
          const item = {
            kind: 'graph-symbol',
            symbol: s.name,
            type: s.type,
            file,
            line: null,
          };
          symbolMap.set(key, item);
        }
      }
    }

    // Add all unique symbols to evidence
    for (const item of symbolMap.values()) {
      evidence.push(item);
    }

    // 5. Explicit relationship lines: - caller → callee
    const relCallsRegex = /^-\s+([A-Za-z0-9_]+)\s+→\s+([A-Za-z0-9_]+)/gm;
    let relMatch;
    while ((relMatch = relCallsRegex.exec(stdout)) !== null) {
      evidence.push({
        kind: 'graph-relationship',
        caller: relMatch[1],
        callee: relMatch[2],
      });
    }

    // Cap evidence count to prevent unbounded memory or payload inflation
    if (evidence.length > 200) {
      evidence.length = 200;
    }
  } catch {
    // If parsing fails for any reason, do not fail execution
  }

  return evidence;
}

function assertSafeGraphCliArg(value, label, maxLen = 256) {
  if (typeof value !== 'string') return { ok: false, reason: `INVALID_GRAPH_ARGUMENT: ${label} must be a string` };
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > maxLen) return { ok: false, reason: `INVALID_GRAPH_ARGUMENT: ${label} must be 1..${maxLen} characters` };
  if (trimmed.startsWith('-')) return { ok: false, reason: `INVALID_GRAPH_ARGUMENT: ${label} cannot start with '-'` };
  if (/[\x00-\x1f\x7f]/.test(trimmed)) return { ok: false, reason: `INVALID_GRAPH_ARGUMENT: ${label} contains control characters` };
  return { ok: true, value: trimmed };
}

function isNonEmptyString(val) {
  return typeof val === 'string' && val.trim().length > 0;
}

const CONTEXT_OUTPUT_LIMIT_BYTES = 1_048_576;

/**
 * Context execution route. `in-process` (default since the TP03 gates passed) runs the installed
 * engine module inside this process; `subprocess` spawns the installed CLI per call for callers
 * that need process isolation (AFYX_CONTEXT_EXECUTION=subprocess). Other values use the default.
 */
export const CONTEXT_EXECUTION_DEFAULT = 'in-process';
export function resolveContextExecutionMode(environment) {
  const requested = String(environment?.AFYX_CONTEXT_EXECUTION ?? '').trim().toLowerCase();
  return requested === 'in-process' || requested === 'subprocess' ? requested : CONTEXT_EXECUTION_DEFAULT;
}

/**
 * Runs one bounded reduction with the installed engine module in this process. Returns
 * { unavailable } when the module cannot be loaded (nothing executed, so the subprocess route is
 * a safe fallback), otherwise { stdout } or { failure } exactly as the CLI route would report it.
 */
async function reduceContextInProcess(moduleDir, input, { state, owner, session, timeoutMs, signal }) {
  const engineFile = join(moduleDir, 'engine.js');
  const errorsFile = join(moduleDir, 'errors.js');
  if (!existsSync(engineFile) || !existsSync(errorsFile)) return { unavailable: 'CONTEXT_ENGINE_MODULE_NOT_FOUND' };
  let engineModule, errorsModule;
  try {
    [engineModule, errorsModule] = await Promise.all([import(pathToFileURL(engineFile).href), import(pathToFileURL(errorsFile).href)]);
  } catch {
    return { unavailable: 'CONTEXT_ENGINE_MODULE_UNLOADABLE' };
  }
  const { AfyxContextEngine, validateContextRequest } = engineModule;
  const { AceError } = errorsModule;
  if (typeof AfyxContextEngine !== 'function' || typeof validateContextRequest !== 'function' || typeof AceError !== 'function') {
    return { unavailable: 'CONTEXT_ENGINE_MODULE_INCOMPATIBLE' };
  }
  if (signal?.aborted) return { failure: 'CONTEXT_REDUCTION_CANCELLED' };
  try {
    const request = JSON.parse(input);
    validateContextRequest(request);
    // The lock wait is the only blocking wait in a reduction; bound it by the request budget.
    const engine = new AfyxContextEngine({ stateDir: state, ownerId: owner, sessionId: session, deferInitialization: true,
      lockTimeoutMs: Math.max(1, Math.min(timeoutMs, 5_000)) });
    const stdout = `${JSON.stringify(engine.reduce(request))}\n`;
    if (Buffer.byteLength(stdout, 'utf8') > CONTEXT_OUTPUT_LIMIT_BYTES) {
      return { failure: `CONTEXT_REDUCTION_FAILED: output exceeds the ${CONTEXT_OUTPUT_LIMIT_BYTES} byte limit` };
    }
    return { stdout };
  } catch (error) {
    const code = error instanceof AceError ? error.code : 'INTERNAL';
    const message = error instanceof Error ? error.message : String(error);
    return { failure: `CONTEXT_REDUCTION_FAILED: afyx-context: ${code}: ${message}` };
  }
}

function requestTimeout(request, ceilingMs) {
  const requested = request?.budgetLimits?.maxExecutionMs;
  return Number.isSafeInteger(requested) && requested > 0
    ? Math.min(requested, ceilingMs)
    : ceilingMs;
}

/**
 * Creates genuine host-wired adapters for all installed components in a pilot root.
 *
 * @param {Object} options
 * @param {string} options.installRoot - Root directory where components are installed (e.g. install-root)
 * @param {string} options.projectRoot - Target project directory containing the codebase
 * @param {string} [options.stateRoot] - Context state directory (e.g. context-state)
 * @param {string} [options.codexToolsRoot] - Directory for codex usage tools
 * @param {string} [options.nodePath] - Path to node executable
 * @returns {Object} Map of component adapters { [componentId]: (request) => Promise<result> }
 */
/** Graph prints JSON indented for people. Drop only the indentation: hosts truncate or offload large tool results. */
export function compactJsonText(stdout) {
  try { return JSON.stringify(JSON.parse(stdout)); } catch { return stdout; }
}

const COMPACT_GRAPH_OMISSIONS = 'node ids, edge columns, and the confidence and resolver of edges at 0.9 or more';
/** What qualifies an edge: doubt, provenance, and every metadata or edge field not known to be redundant. */
function edgeQualifiers({ source, target, kind, line, column, provenance, metadata, ...unknown }, targetName) {
  const { confidence, resolvedBy, refName, ...facts } = metadata && typeof metadata === 'object' ? metadata : { ...(metadata ? { metadata } : {}) };
  const certain = typeof confidence === 'number' && confidence >= 0.9;
  return [
    // Containment is structure, not an inferred relationship, so Graph records no confidence for it.
    certain || (confidence === undefined && kind === 'contains') ? null : `confidence ${confidence ?? 'not recorded'}`,
    certain || !resolvedBy ? null : `resolvedBy ${resolvedBy}`,
    provenance,
    ...Object.entries({ ...(refName === targetName ? {} : { refName }), ...facts, ...unknown })
      .filter(([, value]) => value !== null && value !== undefined)
      .map(([name, value]) => `${name} ${typeof value === 'string' ? value : JSON.stringify(value)}`),
  ].filter(Boolean).join(', ');
}

/**
 * Compact form of `callers` and `impact` JSON. The CLI states every dependent twice and links
 * edges by 40-character ids. This groups dependents by file and names what each one uses, so
 * only COMPACT_GRAPH_OMISSIONS are dropped. A shape it does not recognise is returned as is.
 */
export function compactGraphResult(stdout) {
  let value;
  try { value = JSON.parse(stdout); } catch { return stdout; }
  const list = ['affected', 'callers'].find((key) => Array.isArray(value?.[key]));
  if (!list || !Array.isArray(value.definitions) || !value.definitions.length
      || !value.definitions.every((item) => item?.definition && Array.isArray(item[list]))) return stdout;
  const key = (node) => JSON.stringify([node.name, node.kind, node.filePath, node.startLine]);
  const detailed = new Set(value.definitions.flatMap((item) => item[list].map(key)));
  const defined = new Set(value.definitions.map((item) => key(item.definition)));
  // The flat lists must add nothing: every entry and the stated total are in the definitions.
  if (!(value.targets ?? []).every((node) => defined.has(key(node))) || !value[list].every((node) => detailed.has(key(node))) || (value.total > detailed.size && value.truncated !== true)) return stdout;
  const withoutId = ({ id, ...node }) => node;
  const bounds = ({ limit, truncated, ...rest }) => (truncated === true ? { ...rest, limit, truncated } : rest);
  const definitions = value.definitions.map(({ definition, roots, edges = [], [list]: nodes, ...rest }) => {
    const byId = new Map([definition, ...nodes].map((node) => [node.id, node]));
    const named = new Map();
    for (const node of byId.values()) named.set(node.name, (named.get(node.name) ?? 0) + 1);
    const uses = new Map();
    for (const edge of edges) {
      const target = byId.get(edge.target);
      if (!target || !byId.has(edge.source)) return null;
      const label = named.get(target.name) > 1 ? `${target.name} (${target.filePath}:${target.startLine})` : target.name;
      const note = edgeQualifiers(edge, target.name);
      const text = `${edge.kind} ${label}${edge.line ? ` at line ${edge.line}` : ''}${note ? ` (${note})` : ''}`;
      uses.set(edge.source, [...(uses.get(edge.source) ?? []), text]);
    }
    const files = Object.create(null);
    for (const node of nodes) {
      const { filePath, ...entry } = withoutId(node);
      (files[filePath] ??= []).push({ ...entry, ...(uses.has(node.id) ? { uses: uses.get(node.id) } : {}) });
    }
    return { definition: withoutId(definition), ...bounds(rest), [list]: files };
  });
  if (definitions.includes(null)) return stdout;
  const { [list]: flat, targets, ...head } = value;
  const compact = JSON.stringify({ ...bounds(head), definitions });
  return Buffer.byteLength(compact) < Buffer.byteLength(stdout) ? compact : stdout;
}

function parseGraphContractEvidence(stdout) {
  if (Buffer.byteLength(stdout, 'utf8') > 30000) return null;
  try {
    const value = JSON.parse(stdout);
    return value?.contract === 'AfyxCrossRepoContractImpact/v1' && Array.isArray(value.links) ? value : null;
  } catch {
    return null;
  }
}

export function createInstalledHostAdapters({
  installRoot,
  projectRoot,
  graphIndexRoot = null,
  stateRoot = null,
  codexToolsRoot = null,
  skillRoots = {},
  nodePath = process.execPath,
  environment = process.env,
  trustedCapabilities = {},
  compactGraphResults = false,
} = {}) {
  if (!isNonEmptyString(installRoot) || !isNonEmptyString(projectRoot)) {
    throw new TypeError('installRoot and projectRoot are required non-empty paths');
  }
  const resolvedInstallRoot = resolve(installRoot);
  const resolvedProjectRoot = resolve(projectRoot);
  const resolvedStateRoot = stateRoot ? resolve(stateRoot) : null;

  // Path resolution for installed artifacts
  const graphEntrypoint = join(resolvedInstallRoot, 'graph', 'current', 'lib', 'dist', 'bin', 'afyx-graph.js');
  const contextCliEntrypoint = join(resolvedInstallRoot, 'context', 'current', 'dist', 'cli.js');
  const contextModuleDir = join(resolvedInstallRoot, 'context', 'current', 'dist');
  const forgeEntrypoint = join(resolvedInstallRoot, 'forge', 'current', 'bin', 'afyx-forge.js');
  const odooSkillDir = skillRoots['odoo-engineering'] ?? skillRoots['afyx-odoo-engineering'] ?? (existsSync(join(resolvedInstallRoot, 'skills', 'afyx-odoo-engineering')) ? join(resolvedInstallRoot, 'skills', 'afyx-odoo-engineering') : join(resolvedInstallRoot, 'skills', 'odoo-engineering'));
  const uiSkillDir = skillRoots['afyx-ui-architect'] ?? join(resolvedInstallRoot, 'skills', 'afyx-ui-architect');
  let uiContextSession;
  let uiDescriptor;
  const expertSkillDir = skillRoots['afyx-engineering-expert'] ?? join(resolvedInstallRoot, 'skills', 'afyx-engineering-expert');
  const efficientSkillDir = skillRoots['efficient-coding'] ?? skillRoots['afyx-efficient-coding'] ?? (existsSync(join(resolvedInstallRoot, 'skills', 'afyx-efficient-coding')) ? join(resolvedInstallRoot, 'skills', 'afyx-efficient-coding') : join(resolvedInstallRoot, 'skills', 'efficient-coding'));
  const codexToolFile = codexToolsRoot ? join(resolve(codexToolsRoot), 'CodexUsage.psm1') : null;

  let documentationCatalog, usageAnalytics, nativeExecution, githubReader;
  const success = (data, capability, evidence = []) => ({ status: 'SUCCESS', output: data, capability,
    evidence, outputBytes: Buffer.byteLength(JSON.stringify(data)), followUpRequests: [] });
  return Object.freeze({

    'afyx-native-execution': async (request, { signal } = {}) => {
      const { createNativeExecution } = await import('./afyx-native-execution.mjs');
      nativeExecution ??= createNativeExecution({ projectRoot: resolvedProjectRoot, ...trustedCapabilities.nativeExecution, environment });
      const result = await nativeExecution.execute(request.payload ?? { capabilityId: 'node-version', arguments: {} }, { signal });
      // A settled promise is not a settled process tree: carry the receipt's settlement upward.
      const unsettledExecution = result.receipt?.settlement === 'UNSETTLED';
      return { ...success(result, 'validated-local-execution'), status: result.status === 'SUCCESS' ? 'SUCCESS' : 'FAILED', reason: result.receipt?.reason,
        ...(unsettledExecution ? { unsettledExecution: true, settlementReason: result.receipt.settlementReason } : {}) };
    },
    'afyx-native-github': async (request, { signal } = {}) => {
      if (!trustedCapabilities.github) return { status: 'FAILED', reason: 'GITHUB_HOST_SCOPE_REQUIRED', output: null };
      const { createGitHubReader } = await import('./afyx-native-github.mjs');
      githubReader ??= createGitHubReader(trustedCapabilities.github);
      const result = await githubReader.read(request.payload, { signal });
      return { ...success(result, 'scoped-github-evidence'), status: result.status === 'SUCCESS' ? 'SUCCESS' : 'FAILED', reason: result.code };
    },
    'afyx-security-auditor': async (request) => {
      if (request?.uiAssurance === true) {
        const { executeUiAssuranceRequest } = await import('./afyx-ui-assurance.mjs');
        return executeUiAssuranceRequest(request, resolvedProjectRoot);
      }
      const { auditDirectory } = await import('./afyx-security-auditor.mjs');
      return success(auditDirectory(resolvedProjectRoot, trustedCapabilities.securityAudit), 'source-security-candidates');
    },

    /**
     * Real host adapter for Afyx Graph
     */
    'afyx-graph': async (request) => {
      if (!existsSync(graphEntrypoint)) {
        return { status: 'FAILED', reason: 'GRAPH_ENTRYPOINT_NOT_FOUND', output: null };
      }

      const SUPPORTED_GRAPH_OPERATIONS = new Set(['callers', 'impact', 'inventory', 'files', 'explore']);
      const explicitOperation = request.payload?.operation ?? request.operation ?? null;

      if (request.payload?.operation && request.operation && request.payload.operation !== request.operation) {
        return {
          status: 'FAILED',
          reason: 'AMBIGUOUS_OPERATION: Conflicting payload and request operations',
          output: null,
        };
      }

      if (explicitOperation !== null && explicitOperation !== undefined) {
        if (typeof explicitOperation !== 'string' || !SUPPORTED_GRAPH_OPERATIONS.has(explicitOperation.trim().toLowerCase())) {
          return {
            status: 'FAILED',
            reason: `UNSUPPORTED_OPERATION: ${String(explicitOperation)}`,
            output: null,
          };
        }
      }

      const intent = String(request.intent || '').toLowerCase();
      const taskType = String(request.taskType || '').toLowerCase();
      const isInventory = request.taskType === 'odoo-impact-analysis';
      const isFileInventory = !isInventory && (intent.includes('inventory') || taskType === 'files' || taskType === 'file-inventory');

      const targetPath = graphIndexRoot ? resolve(graphIndexRoot) : resolvedProjectRoot;
      let runArgs = [];

      const operation = explicitOperation ? explicitOperation.trim().toLowerCase() : (
        isInventory ? 'inventory' :
        isFileInventory ? 'files' :
        taskType === 'callers' || taskType === 'caller-analysis' || (intent.startsWith('callers') && !intent.includes('explore')) ? 'callers' :
        taskType === 'impact' || taskType === 'symbol-impact' || (intent.startsWith('impact') && !intent.includes('explore') && !intent.includes('analysis')) ? 'impact' :
        'explore'
      );

      if (operation === 'callers') {
        const cleanIntent = request.intent ? request.intent.replace(/^callers?\s+/i, '').trim() : '';
        const rawSymbol = request.payload?.symbol || request.symbol || cleanIntent.replace(/[^a-zA-Z0-9_]/g, ' ').trim().split(/\s+/)[0] || 'action_post';
        const checked = assertSafeGraphCliArg(rawSymbol, 'symbol');
        if (!checked.ok) return { status: 'FAILED', reason: checked.reason, output: null };
        // The CLI lists 20 callers by default. Compact entries are small enough to answer "who calls X" in full.
        runArgs = [graphEntrypoint, 'callers', checked.value, '--path', targetPath, '--json', ...(compactGraphResults ? ['--limit', '200'] : [])];
      } else if (operation === 'impact') {
        const cleanIntent = request.intent ? request.intent.replace(/^impact\s+/i, '').trim() : '';
        const rawSymbol = request.payload?.symbol || request.symbol || cleanIntent.replace(/[^a-zA-Z0-9_]/g, ' ').trim().split(/\s+/)[0] || 'SaleOrder';
        const checked = assertSafeGraphCliArg(rawSymbol, 'symbol');
        if (!checked.ok) return { status: 'FAILED', reason: checked.reason, output: null };
        runArgs = [graphEntrypoint, 'impact', checked.value, '--path', targetPath, '--json'];
      } else if (operation === 'inventory') {
        const rawDecl = request.payload?.declaration || '_inherit';
        const rawVal = request.payload?.value || 'sale.order';
        const checkedDecl = assertSafeGraphCliArg(rawDecl, 'declaration');
        const checkedVal = assertSafeGraphCliArg(rawVal, 'value');
        if (!checkedDecl.ok) return { status: 'FAILED', reason: checkedDecl.reason, output: null };
        if (!checkedVal.ok) return { status: 'FAILED', reason: checkedVal.reason, output: null };
        runArgs = [graphEntrypoint, 'inventory', checkedDecl.value, checkedVal.value, '--path', targetPath];
      } else if (operation === 'files') {
        runArgs = [graphEntrypoint, 'files', '--format', 'tree', '--max-depth', '2', '--path', targetPath];
      } else {
        const rawQuery = request.payload?.query || request.intent?.replace(/[^a-zA-Z0-9_]/g, ' ').trim() || 'OrderService';
        const checkedQuery = assertSafeGraphCliArg(rawQuery, 'query');
        if (!checkedQuery.ok) return { status: 'FAILED', reason: checkedQuery.reason, output: null };
        runArgs = [graphEntrypoint, 'explore', checkedQuery.value, '--path', targetPath];
      }

      const peers = request.payload?.peerProjectPaths;
      if (peers !== undefined) {
        const approved = trustedCapabilities.graph?.peerProjectPaths;
        const checkedFile = assertSafeGraphCliArg(request.payload.file, 'file', 1024);
        if (!['callers', 'impact'].includes(operation) || !Array.isArray(peers) ||
            peers.length === 0 || peers.length > 8 || !Array.isArray(approved) ||
            !peers.every(peer => typeof peer === 'string' && peer.length <= 1024 &&
              !peer.includes(',') && approved.includes(peer)) ||
            !checkedFile.ok) {
          return { status: 'FAILED', reason: 'GRAPH_PEER_SCOPE_NOT_AUTHORIZED', output: null };
        }
        runArgs.push('--file', checkedFile.value, '--peer-roots', peers.join(','));
        if (operation === 'impact' && Number.isSafeInteger(request.payload.depth)) {
          runArgs.push('--depth', String(request.payload.depth));
        }
      }

      const execResult = spawnSync(nodePath, runArgs, {
        cwd: targetPath,
        encoding: 'utf8',
        timeout: requestTimeout(request, 10_000),
        windowsHide: true,
        env: {
          ...process.env,
          ...(environment ?? {}),
        },
      });

      let stdout = runArgs.includes('--json') ? compactJsonText(execResult.stdout || '') : execResult.stdout || '';
      const stderr = execResult.stderr || '';

      if (execResult.status !== 0 || execResult.error) {
        return {
          status: 'FAILED',
          reason: `GRAPH_EXECUTION_ERROR: ${execResult.error?.message || stderr.trim() || 'Exit code ' + execResult.status}`,
          output: null,
        };
      }

      if (!stdout || !stdout.trim()) {
        return {
          status: 'FAILED',
          reason: 'GRAPH_OUTPUT_EMPTY',
          output: null,
        };
      }

      // Check if output is large enough to benefit from context reduction
      if (peers !== undefined) {
        const evidence = parseGraphContractEvidence(stdout);
        return evidence?.producer
          ? success(evidence, 'cross-repo-contract', [{ kind: 'graph-tool', command: operation }])
          : { status: 'FAILED', reason: 'GRAPH_PRODUCER_CONTRACT_NOT_VERIFIED', output: null };
      }
      const fullText = stdout;
      if (compactGraphResults && runArgs.includes('--json')) stdout = compactGraphResult(stdout);
      const outputBytes = Buffer.byteLength(stdout, 'utf8');
      const followUpRequests = [];
      if (outputBytes > 20_000) {
        followUpRequests.push({
          targetComponentId: 'afyx-context',
          invocationReason: 'Compress large graph evidence payload',
        });
      }

      const structuredEvidence = isFileInventory ? [] : extractGraphEvidence(stdout, isInventory, resolvedProjectRoot);

      return {
        status: 'SUCCESS',
        output: stdout,
        contextBytes: outputBytes,
        evidence: [
          { kind: 'graph-tool', command: operation },
          { kind: 'graph-source-root', path: graphIndexRoot ?? resolvedProjectRoot },
          ...(stdout === fullText ? [] : [{ kind: 'graph-compact-result', fullBytes: Buffer.byteLength(fullText, 'utf8'),
            fullSha256: createHash('sha256').update(fullText).digest('hex'),
            // The full JSON is not kept. A repeated query is a new observation, and detail "full" lists fewer callers.
            fullStored: false, query: [operation, ...runArgs.slice(runArgs.indexOf('--json'))].join(' '), omits: COMPACT_GRAPH_OMISSIONS }]),
          ...structuredEvidence,
        ],
        followUpRequests,
      };
    },

    /**
     * Real host adapter for Afyx Context Engine
     */
    'afyx-context': async (request, { signal } = {}) => {
      if (['documentation-search', 'documentation-research', 'usage-analytics'].includes(request.taskType)) {
        const contextModule = await import(pathToFileURL(join(resolvedInstallRoot, 'context', 'current', 'dist', 'index.js')).href);
        if (request.taskType === 'usage-analytics') {
          usageAnalytics ??= contextModule.createUsageAnalytics(trustedCapabilities.usage);
          for (const event of trustedCapabilities.usage?.events ?? []) usageAnalytics.record(event);
          return success(usageAnalytics.summarize(request.payload ?? {}), 'bounded-context-optimization');
        }
        documentationCatalog ??= contextModule.createDocumentationCatalog({ projectRoot: resolvedProjectRoot,
          sources: [{ id: 'readme', path: 'README.md', domain: 'engineering' }], ...trustedCapabilities.documentation });
        const result = documentationCatalog.search(request.payload ?? { query: request.task?.intent ?? request.intent });
        return success(result, 'bounded-context-optimization', result.items.map((item) => ({ kind: 'documentation-source', path: item.path, sha256: item.sha256 })));
      }

      // Check for explicit OFF environment variable
      if (String(environment?.AFYX_CONTEXT_OPT_IN ?? '').trim() === '0') {
        return { status: 'FAILED', reason: 'EXPLICITLY_DISABLED', output: null };
      }

      const executionMode = resolveContextExecutionMode(environment);
      if (!existsSync(contextCliEntrypoint) && !(executionMode === 'in-process' && existsSync(join(contextModuleDir, 'engine.js')))) {
        return { status: 'FAILED', reason: 'CONTEXT_ENTRYPOINT_NOT_FOUND', output: null };
      }

      const source = request.sourceResult;
      if (source?.componentId === 'afyx-graph' && source.status === 'EXECUTED' &&
          source.output?.contract === 'AfyxCrossRepoContractImpact/v1') {
        const { packContractEvidence } = await import(pathToFileURL(join(resolvedInstallRoot, 'context', 'current', 'dist', 'index.js')).href);
        return success(packContractEvidence(source.output, {
          maxBytes: Math.min(8000, request.budgetLimits.maxContextBytes),
          maxTokens: 2000,
        }), 'bounded-context-optimization');
      }
      // taskText is the text field that the afyx_workflow schema offers.
      const standaloneContent = [request.payload, request.payload?.taskText, request.text, request.input]
        .find((value) => typeof value === 'string') ?? null;
      const contentToReduce = (source?.componentId === 'afyx-graph' && source.status === 'EXECUTED' && typeof source.output === 'string')
        ? source.output
        : standaloneContent;

      if (!contentToReduce) {
        return { status: 'FAILED', reason: 'GRAPH_EVIDENCE_NOT_AVAILABLE', output: null };
      }
      const sourceBytes = Buffer.byteLength(contentToReduce, 'utf8');
      if (sourceBytes > 1_048_576) {
        return { status: 'FAILED', reason: 'GRAPH_EVIDENCE_BUDGET_EXCEEDED', output: null };
      }
      const digest = createHash('sha256').update(contentToReduce).digest('hex');
      const session = `graph-${digest.slice(0, 24)}`;
      const owner = `afyx-host-${createHash('sha256').update(resolvedProjectRoot).digest('hex').slice(0, 24)}`;
      const contextState = resolvedStateRoot ?? join(tmpdir(), 'afyx-host-context', owner);

      // Preserve Context Engine's diagnostic/security protection:
      // Content classified as security or diagnostic must not be forcibly compressed.
      const isSecurity = request.classification === 'security' ||
        request.taskType === 'security' ||
        Boolean(request.task?.securityFinding) ||
        source?.evidence?.some((e) => ['security-finding', 'security-alert', 'vulnerability'].includes(e.kind));
      const isDiagnostic = request.classification === 'diagnostic' ||
        request.taskType === 'diagnostic' ||
        Boolean(request.task?.diagnosticContent) ||
        source?.evidence?.some((e) => e.kind === 'diagnostic');
      const segmentClassification = isSecurity ? 'security' : (isDiagnostic ? 'diagnostic' : 'normal');
      if (isSecurity || isDiagnostic || sourceBytes <= 160) {
        return {
          status: 'SUCCESS',
          output: {
            mode: 'passthrough',
            reason: isSecurity || isDiagnostic ? 'protected-content-passthrough' : 'no-net-reduction',
            renderedContext: contentToReduce,
            metrics: { rawChars: contentToReduce.length, outputChars: contentToReduce.length, savedChars: 0, reductionRatio: 0 },
          },
          contextBytes: sourceBytes,
          evidence: [{ kind: 'graph-result-digest', value: digest }, { kind: 'context-mode', value: 'passthrough' }],
          followUpRequests: [],
        };
      }

      const input = JSON.stringify({
        benefitAware: true,
        // ACO: positively eligible structured output gains a bounded readable projection.
        projection: true,
        budgetChars: Math.max(1_024, Math.min(16_000, Math.ceil(contentToReduce.length / 2))),
        segments: [{
          id: 'graph-structure', content: contentToReduce,
          classification: segmentClassification,
          provenance: { sourceComponent: source?.componentId ?? 'standalone-context', sourceDigest: digest,
            projectRoot: resolvedProjectRoot, sourceIdentity: source?.provenance?.componentSourceIdentity ?? null },
        }],
      });
      const timeoutMs = requestTimeout(request, 5_000);
      let route = 'subprocess';
      let stdout;
      if (executionMode === 'in-process') {
        const inProcess = await reduceContextInProcess(contextModuleDir, input, { state: contextState, owner, session, timeoutMs, signal });
        if (inProcess.failure) return { status: 'FAILED', reason: inProcess.failure, output: null };
        if (inProcess.stdout !== undefined) {
          route = 'in-process';
          stdout = inProcess.stdout;
        } else if (!existsSync(contextCliEntrypoint)) {
          return { status: 'FAILED', reason: inProcess.unavailable, output: null };
        }
        // Otherwise the engine module was unavailable and nothing ran: the CLI route is safe.
      }
      if (route === 'subprocess') {
        if (signal?.aborted) return { status: 'FAILED', reason: 'CONTEXT_REDUCTION_CANCELLED', output: null };
        const runResult = spawnSync(nodePath, [contextCliEntrypoint, 'reduce',
          '--state', contextState, '--owner', owner, '--session', session, '--input', '-'], {
          input,
          encoding: 'utf8',
          timeout: timeoutMs,
          windowsHide: true,
          maxBuffer: CONTEXT_OUTPUT_LIMIT_BYTES,
        });
        if (runResult.status !== 0 || runResult.error) {
          return { status: 'FAILED', reason: `CONTEXT_REDUCTION_FAILED: ${runResult.error?.message || runResult.stderr?.trim() || runResult.status}`, output: null };
        }
        stdout = runResult.stdout;
      }
      let reduced;
      try { reduced = JSON.parse(stdout); } catch {
        return { status: 'FAILED', reason: 'CONTEXT_RESULT_INVALID', output: null };
      }
      if (reduced.contract !== 'ace.result/v1' || typeof reduced.renderedContext !== 'string') {
        return { status: 'FAILED', reason: 'CONTEXT_RESULT_INVALID', output: null };
      }
      return {
        status: 'SUCCESS',
        output: { mode: reduced.mode, renderedContext: reduced.renderedContext,
          items: reduced.items, metrics: reduced.metrics, recovery: { stateRoot: contextState, owner, session } },
        contextBytes: Buffer.byteLength(reduced.renderedContext, 'utf8'),
        evidence: [{ kind: 'graph-result-digest', value: digest },
          { kind: 'context-mode', value: reduced.mode }, { kind: 'context-execution', value: route }],
        followUpRequests: [],
      };
    },

    /**
     * Real host adapter for Afyx Forge Core
     */
    'afyx-forge': async (request) => {
      if (request.payload?.peerProjectPaths !== undefined) {
        const evidence = request.sourceResult?.output;
        if (!evidence?.producer) return { status: 'FAILED', reason: 'GRAPH_CONTRACT_EVIDENCE_NOT_AVAILABLE', output: null };
        const forge = await import(pathToFileURL(join(resolvedInstallRoot, 'forge', 'current', 'src', 'index.js')).href);
        return success(forge.createContractImpactPlan(evidence, request.budgetLimits), 'adaptive-engineering-policy');
      }
      if (['workflow-execution', 'multi-agent-workflow'].includes(request.taskType)) {
        if (!trustedCapabilities.forge) return { status: 'FAILED', reason: 'FORGE_HOST_ADAPTERS_REQUIRED', output: null };
        const forge = await import(pathToFileURL(join(resolvedInstallRoot, 'forge', 'current', 'src', 'index.js')).href);
        const result = await forge.executeForgeWorkflow(request.payload, trustedCapabilities.forge);
        return { ...success(result, 'adaptive-engineering-policy'), status: result.status === 'SUCCESS' ? 'SUCCESS' : 'FAILED' };
      }

      if (!existsSync(forgeEntrypoint)) {
        return { status: 'FAILED', reason: 'FORGE_ENTRYPOINT_NOT_FOUND', output: null };
      }

      // Strict A8 governance: check if request demands autonomous execution
      const isAutonomous = request.intent?.includes('autonomous') ||
        request.taskType?.includes('campaign') ||
        request.taskType?.includes('autonomous');

      if (isAutonomous) {
        return {
          status: 'FAILED',
          reason: 'FORGE_A8_REQUIRED: Autonomous campaign execution strictly blocked',
          output: null,
        };
      }

      const payload = request.payload;
      if (payload && typeof payload === 'object' && Object.hasOwn(payload, 'task')) {
        return {
          status: 'FAILED',
          reason: Object.hasOwn(payload, 'taskText') ? 'FORGE_TASK_TEXT_CONFLICT' : 'FORGE_TASK_TEXT_REQUIRED',
          output: null,
        };
      }
      // Existing intent-only callers carry their task in intent. The orchestrator
      // also uses intent for routing, so never substitute a bare route label.
      const legacyIntent = payload == null && request.intent !== request.taskType && request.intent !== 'generic'
        ? request.intent : undefined;
      const taskText = payload == null ? legacyIntent : payload.taskText;
      if (typeof taskText !== 'string' || !taskText.trim() || taskText.length > 65536) {
        return {
          status: 'FAILED',
          reason: taskText === undefined ? 'FORGE_TASK_TEXT_REQUIRED' : 'FORGE_TASK_TEXT_INVALID',
          output: null,
        };
      }
      const runResult = spawnSync(nodePath, [forgeEntrypoint, 'plan', '--stdin', '--format', 'json'], {
        input: taskText,
        encoding: 'utf8',
        timeout: requestTimeout(request, 5_000),
        maxBuffer: 1024 * 1024,
        windowsHide: true,
      });
      if (runResult.status !== 0 || runResult.error) {
        return { status: 'FAILED', reason: 'FORGE_EXECUTION_ERROR', output: null };
      }
      let plan;
      try {
        plan = JSON.parse(runResult.stdout);
      } catch {
        return { status: 'FAILED', reason: 'FORGE_PLAN_INVALID', output: null };
      }
      if (plan?.contract !== 'afyx-forge-plan/v1') {
        return { status: 'FAILED', reason: 'FORGE_PLAN_INVALID', output: null };
      }
      return success(plan, 'adaptive-engineering-policy');
    },

    /**
     * Real host adapter for Afyx Odoo Engineering (Skill)
     */
    'odoo-engineering': async (request) => {
      const skillFile = join(odooSkillDir, 'SKILL.md');
      if (!existsSync(skillFile)) {
        return { status: 'FAILED', reason: 'ODOO_SKILL_FILE_NOT_FOUND', output: null };
      }

      const skillContent = readFileSync(skillFile, 'utf8');
      const lines = skillContent.split('\n');
      const titleLine = lines.find((l) => l.startsWith('#')) || '# Odoo Engineering';

      // Check if project has models/ directory and suggest Graph follow-up for relational analysis
      const followUpRequests = [];
      const modelsDir = join(resolvedProjectRoot, 'addons');
      if (existsSync(modelsDir)) {
        followUpRequests.push({
          targetComponentId: 'afyx-graph',
          invocationReason: 'Inspect Odoo addon model inheritance relationships',
        });
      }

      return {
        status: 'SUCCESS',
        output: {
          authority: 'odoo-framework-authority',
          versionScope: '10-20',
          skillTitle: titleLine.replace(/^#\s*/, '').trim(),
        },
        contextBytes: 256,
        evidence: [
          { kind: 'skill-manifest', path: skillFile },
          { kind: 'skill-size-bytes', value: statSync(skillFile).size },
        ],
        followUpRequests,
      };
    },

    /**
     * Real host adapter for Afyx Engineering Expert (Skill)
     */
    'afyx-ui-architect': async (request) => {
      const authorize = trustedCapabilities.ui?.authorize;
      if (trustedCapabilities.skills?.disabled?.includes('afyx-ui-architect')) {
        return { status: 'FAILED', reason: 'UI_SKILL_DISABLED', output: null };
      }
      if (request.permissions?.authorized !== true || typeof authorize !== 'function') {
        return { status: 'FAILED', reason: 'UI_SKILL_HOST_AUTHORIZATION_REQUIRED', output: null };
      }
      const catalog = await import('./afyx-skill-catalog.mjs');
      uiContextSession ??= catalog.createSkillContextSession();
      uiDescriptor ??= catalog.discoverSkillDescriptors({
        ...trustedCapabilities.skills, roots: [resolve(uiSkillDir, '..')],
      }).items.find((item) => item.manifest === join(uiSkillDir, 'SKILL.md'));
      if (!uiDescriptor || uiDescriptor.metadataSha256 !== request.sourceIdentity) {
        return { status: 'FAILED', reason: 'UI_SKILL_UNAVAILABLE', output: null };
      }
      return success(catalog.loadSkillContext(uiDescriptor, { authorize, session: uiContextSession }), 'ui-engineering');
    },

    'afyx-engineering-expert': async (request) => {
      if (['skill-discovery', 'skill-refinement', 'skill-composition'].includes(request.taskType)) {
        const catalog = await import('./afyx-skill-catalog.mjs');
        if (request.taskType === 'skill-refinement') return success(catalog.refineSkillSpecification(request.payload), 'cross-disciplinary-expertise');
        if (request.taskType === 'skill-composition') return success(catalog.composeSkillSpecifications(request.payload?.skills), 'cross-disciplinary-expertise');
        const result = catalog.discoverSkillDescriptors({ roots: [resolve(expertSkillDir, '..')], ...trustedCapabilities.skills });
        return success(result, 'cross-disciplinary-expertise');
      }

      return loadExpertGuidance({ skillRoot: expertSkillDir, request,
        hostOptions: trustedCapabilities.expert });
    },

    /**
     * Real host adapter for Afyx Efficient Coding (Skill)
     */
    'efficient-coding': async (request) => {
      const skillFile = join(efficientSkillDir, 'SKILL.md');
      if (!existsSync(skillFile)) {
        return { status: 'FAILED', reason: 'EFFICIENT_CODING_SKILL_FILE_NOT_FOUND', output: null };
      }

      return {
        status: 'SUCCESS',
        output: {
          authority: 'focused-coding-discipline',
          discipline: 'Inspect -> Minimal Change -> Scoped Verification',
        },
        contextBytes: 128,
        evidence: [
          { kind: 'skill-manifest', path: skillFile },
          { kind: 'skill-size-bytes', value: statSync(skillFile).size },
        ],
        followUpRequests: [],
      };
    },

    /**
     * Real host adapter for Codex Usage Tracking (Tool)
     */
    'codex-usage-tracking': async (request) => {
      // Permission and provider gated
      const provider = request.candidateProviders?.[0] || 'codex';
      if (provider !== 'codex') {
        return { status: 'FAILED', reason: 'UNAUTHORIZED_ON_NON_CODEX_PROVIDER', output: null };
      }

      const toolExists = codexToolFile && existsSync(codexToolFile);
      if (!toolExists) {
        return { status: 'FAILED', reason: 'USAGE_TRACKING_TOOL_NOT_FOUND', output: null };
      }
      return {
        status: 'SUCCESS',
        output: {
          telemetryRecorded: false,
          provider: 'codex',
          toolAvailable: true,
          mode: 'PASSIVE_OBSERVABILITY_ONLY',
        },
        contextBytes: 64,
        evidence: [
          { kind: 'telemetry-mode', value: 'PASSIVE_NON_BLOCKING' },
          { kind: 'telemetry-tool', value: 'TOOL_PRESENT' },
        ],
        followUpRequests: [],
      };
    },

    /**
     * Universal provider-agnostic host adapter for Afyx Usage Intelligence.
     */
    'afyx-usage-intelligence': async (request) => {
      const provider = request.candidateProviders?.[0] || 'unknown';
      const usageCandidatePaths = [
        join(resolvedInstallRoot, 'context', 'current', 'src', 'usage.js'),
        fileURLToPath(new URL('./afyx-context/src/usage.js', import.meta.url)),
        fileURLToPath(new URL('../afyx-context/src/usage.js', import.meta.url)),
      ];
      const usageModulePath = usageCandidatePaths.find((candidate) => existsSync(candidate)) ?? null;
      let taskSummary = { status: 'NOT_MEASURED' };
      const payload = request.payload && typeof request.payload === 'object' ? request.payload : {};
      if (usageModulePath && (payload.taskOutcome || Array.isArray(payload.taskOutcomes))) {
        const { createUsageAnalytics } = await import(pathToFileURL(usageModulePath).href);
        const analytics = createUsageAnalytics();
        if (payload.taskOutcome) analytics.recordTaskOutcome(payload.taskOutcome);
        if (Array.isArray(payload.taskOutcomes)) {
          for (const item of payload.taskOutcomes) analytics.recordTaskOutcome(item);
        }
        taskSummary = analytics.summarizeTasks();
      }
      const codexToolReady = provider === 'codex' && Boolean(codexToolFile && existsSync(codexToolFile));
      const telemetryStatus = provider === 'codex'
        ? (codexToolReady ? 'PASSIVE_OBSERVABILITY_ONLY' : 'TOOL_NOT_INSTALLED')
        : 'NOT_AVAILABLE';
      return {
        status: 'SUCCESS',
        output: {
          contract: 'afyx-usage/v1',
          component: 'afyx-usage-intelligence',
          provider,
          telemetryRecorded: false,
          telemetryStatus,
          toolAvailable: codexToolReady,
          mode: 'PASSIVE_OBSERVABILITY_ONLY',
          taskAttribution: taskSummary,
        },
        contextBytes: 96,
        evidence: [
          { kind: 'telemetry-mode', value: 'PASSIVE_NON_BLOCKING' },
          { kind: 'provider-coverage', value: `${provider}:${telemetryStatus}` },
        ],
        followUpRequests: [],
      };
    },
  });
}

