import { AsyncLocalStorage } from 'async_hooks';
import { existsSync, readFileSync } from 'fs';
import { relative as relativePath, resolve as resolvePath } from 'path';
import type AfyxGraph from '../index';
import { findNearestAfyxGraphRoot } from '../directory';
import { PathRefusalError } from '../errors';
import { findAllSymbols } from '../graph/named-symbol-flow';
import { groupDefinitions, matchesSymbol } from '../graph/symbol-lookup';
import {
  detectWorktreeIndexMismatch,
  worktreeMismatchNotice,
  worktreeMismatchWarning,
  type WorktreeIndexMismatch,
} from '../sync/worktree';
import type { Edge, Node, NodeKind } from '../types';
import { clamp, isSensitiveFilePath, redactSourceLiterals, validatePathWithinRoot, validateProjectPath } from '../utils';
import { describeSynthesizedEdge, type SynthesizedEdgeNote } from './dynamic-edge-notes';
import { executeExploreTool, getExploreBudget } from './explore-tool';
import { executeFilesTool } from './files-tool';
import {
  DiskDriftMonitor,
  attachFreshnessNotices,
  formatLineNumberedSource,
  prependToolNotice,
} from './freshness-notices';
import { executeImpactTool, type ImpactToolSource } from './impact-tool';
import { executeInventoryTool } from './inventory-tool';
import { executeNodeTool, resolveNodeSymbolMatches } from './node-tool';
import type { QueryPool } from './query-pool';
import { executeRelationshipTool, MAX_CALLER_DEPTH, type RelationshipToolSource } from './relationship-tool';
import { executeSearchTool } from './search-tool';
import { executeStatusTool } from './status-tool';
import {
  AFYX_MCP_TOOL_CATALOG,
  type ToolDefinition,
  type ToolResult,
} from './tool-catalog';
import { dispatchReadTool, type ReadToolHandlers } from './tool-dispatch';
import {
  isToolEnabled,
  omitPeerArguments,
  peersConfigured,
  requireProjectPath,
  resolveToolRoute,
  selectToolDefinitions,
} from './tool-registry';
import {
  NotIndexedError,
  classifyToolFailure,
  errorToolResult,
  stripInternalToolResult,
  textToolResult,
} from './tool-results';

function normalizeScopePrefix(prefix: string): string {
  return prefix.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
}

function isFileWithinScope(filePath: string | undefined | null, scopePrefix: string): boolean {
  if (!scopePrefix) return true;
  if (typeof filePath !== 'string' || !filePath) return false;
  const norm = filePath.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '');
  const prefix = normalizeScopePrefix(scopePrefix);
  if (process.platform === 'win32') {
    const ln = norm.toLowerCase();
    const lp = prefix.toLowerCase();
    return ln === lp || ln.startsWith(`${lp}/`);
  }
  return norm === prefix || norm.startsWith(`${prefix}/`);
}

const OUT_OF_SCOPE = Symbol('afyx-graph-out-of-scope');
const MAX_SCRUB_DEPTH = 12;

/** Methods whose first argument is a starting node id: refused when it lies outside the scope. */
const NODE_START_METHODS = new Set([
  'getContext', 'traverse', 'getCallGraph', 'getTypeHierarchy', 'findUsages', 'getCallers', 'getCallees',
  'getImpactRadius', 'getAncestors', 'getChildren', 'getNodeMetrics', 'getCode', 'getOutgoingEdges',
  'getIncomingEdges', 'getUnresolvedReferencesFrom',
]);
/** Methods whose first argument is a starting file path: refused when it lies outside the scope. */
const FILE_START_METHODS = new Set([
  'getNodesInFile', 'getFile', 'getFileDependencies', 'getFileDependents', 'getUnresolvedReferencesInFile',
  'extractFromSource', 'getCrossRepoContractImpact',
]);

/**
 * Scope a parent-index graph to a nested client root. Every returned value is
 * scrubbed recursively by default — nodes, search results, refs, edges (by both
 * endpoints), subgraph maps, file records, id/path strings — so methods that
 * are not listed here cannot leak sibling directories. Starting-point methods
 * are refused up front when their node or file lies outside the scope.
 */
function createScopedGraphProxy(cg: AfyxGraph, scopePrefix: string): AfyxGraph {
  const prefix = normalizeScopePrefix(scopePrefix);
  if (!prefix) return cg;
  const nodeVerdicts = new Map<string, boolean>();
  const nodeInScope = (id: string): boolean | null => {
    const cached = nodeVerdicts.get(id);
    if (cached !== undefined) return cached;
    let node: Node | null | undefined = null;
    try { node = cg.getNode(id); } catch { node = null; }
    if (!node) return null;
    const verdict = isFileWithinScope(node.filePath, prefix);
    nodeVerdicts.set(id, verdict);
    return verdict;
  };
  const stringInScope = (value: string): boolean => {
    const asNode = nodeInScope(value);
    if (asNode !== null) return asNode;
    // Only path-shaped strings are judged; names and identifiers pass through.
    return /[\\/]/.test(value) ? isFileWithinScope(value, prefix) : true;
  };
  // `inCollection`: strings are judged only as collection members (ids, paths),
  // never as free text such as source code, signatures, or docstrings.
  const scrub = (value: unknown, depth: number, inCollection = false): unknown => {
    if (value === null || value === undefined) return value;
    if (typeof value === 'string') {
      if (!inCollection || value.length > 1024 || value.includes('\n')) return value;
      return stringInScope(value) ? value : OUT_OF_SCOPE;
    }
    if (typeof value !== 'object' || depth > MAX_SCRUB_DEPTH) return value;
    if (Array.isArray(value)) {
      return value.map((item) => scrub(item, depth + 1, true)).filter((item) => item !== OUT_OF_SCOPE);
    }
    if (value instanceof Map) {
      const out = new Map();
      for (const [key, entry] of value) {
        if (typeof key === 'string' && !stringInScope(key)) continue;
        const scrubbed = scrub(entry, depth + 1, true);
        if (scrubbed !== OUT_OF_SCOPE) out.set(key, scrubbed);
      }
      return out;
    }
    if (value instanceof Set) {
      const out = new Set();
      for (const entry of value) {
        const scrubbed = scrub(entry, depth + 1, true);
        if (scrubbed !== OUT_OF_SCOPE) out.add(scrubbed);
      }
      return out;
    }
    const record = value as Record<string, unknown>;
    // Located records (nodes, file records, refs with a file) are kept or dropped whole.
    if (typeof record.filePath === 'string') {
      return isFileWithinScope(record.filePath, prefix) ? value : OUT_OF_SCOPE;
    }
    if (typeof record.path === 'string' && ('contentHash' in record || 'language' in record)) {
      return isFileWithinScope(record.path, prefix) ? value : OUT_OF_SCOPE;
    }
    if (typeof record.source === 'string' && typeof record.target === 'string' && 'kind' in record) {
      return nodeInScope(record.source) === false || nodeInScope(record.target) === false ? OUT_OF_SCOPE : value;
    }
    if (Object.getPrototypeOf(record) !== Object.prototype) return value;
    // Containers (subgraphs, contexts, search hits, refs) are rebuilt from scoped parts.
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(record)) {
      const scrubbed = scrub(entry, depth + 1, false);
      if (scrubbed === OUT_OF_SCOPE) {
        // A required anchor (a hit's or ref's node, a context's focal node) removes the record.
        if (key === 'node' || key === 'focal' || key === 'edge') return OUT_OF_SCOPE;
        continue;
      }
      out[key] = scrubbed;
    }
    return out;
  };
  const finish = (result: unknown): unknown => {
    const scrubbed = scrub(result, 0);
    return scrubbed === OUT_OF_SCOPE ? null : scrubbed;
  };
  return new Proxy(cg, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver);
      if (typeof value !== 'function') return value;
      if (prop === 'getProjectRoot' || prop === 'close' || prop === 'constructor') return value.bind(target);
      return (...args: unknown[]) => {
        const first = args[0];
        if (typeof prop === 'string' && typeof first === 'string') {
          if (NODE_START_METHODS.has(prop) && nodeInScope(first) === false) return null;
          if (FILE_START_METHODS.has(prop) && !isFileWithinScope(first, prefix)) return null;
        }
        const result = value.apply(target, args);
        if (result && typeof (result as Promise<unknown>).then === 'function') {
          return (result as Promise<unknown>).then(finish);
        }
        return finish(result);
      };
    },
  });
}

export { PathRefusalError } from '../errors';
export {
  EXPLORE_ALLOCATION,
  RELEVANCE_KIND_WEIGHT,
  allocateExploreBudget,
  biasHeaderSymbols,
  formatGapMarker,
  getExploreBudget,
  getExploreOutputBudget,
  joinPartsWithNamedGaps,
  normalizeQuerySpelling,
  symbolsBetweenRanges,
  symbolsNotInRanges,
  type ExploreAllocation,
  type ExploreAllocationCandidate,
  type ExploreOutputBudget,
} from './explore-tool';
export { formatDegradedBanner, formatStaleBanner, formatStaleFooter } from './freshness-notices';
export type { ToolAnnotations, ToolDefinition, ToolResult } from './tool-catalog';
export { NotIndexedError } from './tool-results';

const requestSignalStore = new AsyncLocalStorage<AbortSignal>();

/** Bind an AbortSignal to the current async call chain without altering ToolHandler.executeRuntime's 2-arg contract. */
export function runWithToolAbortSignal<T>(signal: AbortSignal, fn: () => T): T {
  return requestSignalStore.run(signal, fn);
}

/** Read the active MCP request AbortSignal for the current async execution chain, if any. */
export function getToolAbortSignal(): AbortSignal | undefined {
  return requestSignalStore.getStore();
}

/** Canonical MCP tool definition list exported for server and contract checks. */
export const tools: ToolDefinition[] = AFYX_MCP_TOOL_CATALOG;

type AfyxGraphCtor = typeof import('../index').default;

let injectedGraphCtor: AfyxGraphCtor | null = null;

/** Test hook to inject an already-loaded AfyxGraph class for cross-project opens. */
export function __setLoadAfyxGraphForTests(cls: AfyxGraphCtor | null): void {
  injectedGraphCtor = cls;
}

function loadGraphClass(): AfyxGraphCtor {
  if (injectedGraphCtor) return injectedGraphCtor;
  return (require('../index') as typeof import('../index')).default;
}

const MAX_TEXT_ARG_LENGTH = 10_000;
const MAX_PATH_ARG_LENGTH = 4_096;
/** Below the tool timeout of the hosts we support, so the agent gets an answer. */
const DEFAULT_CATCHUP_WAIT_MS = 30_000;
const TINY_REPO_THRESHOLD = 500;

const TINY_REPO_TOOL_NAMES = new Set([
  'afyx_graph_inventory',
  'afyx_graph_callers',
  'afyx_graph_explore',
  'afyx_graph_search',
  'afyx_graph_node',
]);

const CONTAINER_KINDS = new Set<NodeKind>([
  'class',
  'struct',
  'union',
  'interface',
  'trait',
  'protocol',
  'enum',
  'namespace',
  'module',
]);

/** The wait the user configured, or null when there is none. */
function readCatchUpTimeoutMs(): number | null {
  const configured = process.env.AFYX_GRAPH_CATCHUP_GATE_TIMEOUT_MS;
  if (!configured) return null;
  const parsed = Number(configured);
  if (!Number.isFinite(parsed) || parsed < 0) return null;
  return Math.floor(parsed);
}

/** Static tool surface exposed prior to opening any workspace index. */
export function getStaticTools(): ToolDefinition[] {
  const visible = selectToolDefinitions(tools, process.env.AFYX_GRAPH_MCP_TOOLS);
  return peersConfigured(process.env) ? visible : omitPeerArguments(visible);
}

/**
 * Coordinates MCP tool validation, routing, project graph resolution,
 * worker offloading, and freshness/worktree notices.
 */
export class ToolHandler {
  private readonly projectCache = new Map<string, AfyxGraph>();
  private readonly worktreeMismatchCache = new Map<string, WorktreeIndexMismatch | null>();
  private readonly driftMonitor = new DiskDriftMonitor(2_000);

  private defaultProjectHint: string | null = null;
  private knownSubprojects: string[] = [];
  private knownSubprojectsBase: string | null = null;
  private catchUpGate: Promise<void> | null = null;
  /** Set while a custom-timeout catch-up sync is still finishing in the background. */
  private catchUpPending: { gate: Promise<void>; timeoutMs: number } | null = null;
  /** Set while the last catch-up sync failed: answers say so, and the next call retries it. */
  private catchUpFailure: { reason: string; retry: () => Promise<void> } | null = null;
  private queryPool: QueryPool | null = null;

  private readonly readToolHandlers: ReadToolHandlers = {
    search: (args) => this.handleSearch(args),
    inventory: (args) => this.handleInventory(args),
    callers: (args) => this.handleCallers(args),
    callees: (args) => this.handleCallees(args),
    impact: (args) => this.handleImpact(args),
    explore: (args) => this.handleExplore(args),
    node: (args) => this.handleNode(args),
    files: (args) => this.handleFiles(args),
  };

  constructor(private cg: AfyxGraph | null) {}

  setQueryPool(pool: QueryPool | null): void {
    this.queryPool = pool;
  }

  setDefaultAfyxGraph(cg: AfyxGraph): void {
    this.cg = cg;
  }

  setCatchUpGate(gate: Promise<void> | null): void {
    this.catchUpGate = gate;
    if (this.catchUpPending && this.catchUpPending.gate !== gate) {
      this.catchUpPending = null;
    }
  }

  setCatchUpFailure(reason: string, retry: () => Promise<void>): void {
    this.catchUpFailure = { reason, retry };
  }

  setDefaultProjectHint(searchedPath: string): void {
    this.defaultProjectHint = searchedPath;
  }

  setKnownSubprojects(roots: string[], base: string): void {
    this.knownSubprojects = roots;
    this.knownSubprojectsBase = base;
  }

  hasDefaultAfyxGraph(): boolean {
    return this.cg !== null;
  }

  getTools(): ToolDefinition[] {
    let visible = getStaticTools();
    if (!this.cg) return requireProjectPath(visible);

    try {
      const stats = this.cg.getStats();
      const budget = getExploreBudget(stats.fileCount);
      if (stats.fileCount < TINY_REPO_THRESHOLD) {
        visible = visible.filter((def) => TINY_REPO_TOOL_NAMES.has(def.name));
      }
      const advice =
        ` Source-selection estimate (advisory only, NOT a quota): ${budget} focused calls for ${stats.fileCount.toLocaleString()} indexed files. Further calls remain available.`;
      return visible.map((def) =>
        def.name === 'afyx_graph_explore'
          ? { ...def, description: `${def.description}${advice}` }
          : def,
      );
    } catch {
      return visible;
    }
  }

  closeAll(): void {
    for (const graph of this.projectCache.values()) {
      graph.close();
    }
    this.projectCache.clear();
    this.worktreeMismatchCache.clear();
    this.driftMonitor.clear();
  }

  async execute(toolName: string, args: Record<string, unknown>): Promise<ToolResult> {
    return stripInternalToolResult(await this.executeRuntime(toolName, args));
  }

  async executeRuntime(toolName: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<ToolResult> {
    const activeSignal = signal ?? requestSignalStore.getStore();
    try {
      if (activeSignal?.aborted) return textToolResult('Request cancelled.');
      const notReady = await this.flushCatchUpGate(activeSignal);
      if (notReady) return notReady;
      if (activeSignal?.aborted) return textToolResult('Request cancelled.');

      if (!isToolEnabled(toolName, process.env.AFYX_GRAPH_MCP_TOOLS)) {
        return this.errorResult(`Tool ${toolName} is disabled via AFYX_GRAPH_MCP_TOOLS`);
      }

      const validationErr = this.validateSharedPathArgs(args);
      if (validationErr) return validationErr;

      if (resolveToolRoute(toolName) === 'status') {
        return this.withCatchUpNotice(await this.handleStatus(args), args.projectPath as string | undefined);
      }

      const scopePrefix = typeof args.__authorizedScopePrefix === 'string'
        ? normalizeScopePrefix(args.__authorizedScopePrefix)
        : '';
      if (scopePrefix) {
        for (const key of ['file', 'path'] as const) {
          const val = args[key];
          if (typeof val === 'string' && val.trim()) {
            const norm = val.replace(/\\/g, '/').replace(/^\.\//, '');
            // Scoped calls take workspace-relative paths only: no traversal, no
            // POSIX or drive-letter absolute paths that could name a sibling.
            if (norm.split('/').includes('..') || norm.startsWith('/') || /^[A-Za-z]:\//.test(norm)) {
              return this.errorResult('Requested path is outside the authorized workspace scope.');
            }
          }
        }
      }

      if (activeSignal?.aborted) return textToolResult('Request cancelled.');
      // The scope travels with this async call chain, so concurrent calls from
      // other sessions sharing this handler can never observe or reset it.
      const raw: ToolResult = await this.scopeStore.run(scopePrefix, () =>
        !scopePrefix && this.queryPool?.healthy && this.queryPool.ready
          ? this.queryPool.run(toolName, args, activeSignal)
          : this.executeReadTool(toolName, args));
      if (activeSignal?.aborted) return textToolResult('Request cancelled.');

      const projectPath = args.projectPath as string | undefined;
      return this.withStalenessNotice(
        this.withWorktreeNotice(raw, projectPath),
        projectPath,
      );
    } catch (err) {
      return classifyToolFailure(err);
    }
  }

  async executeReadTool(toolName: string, args: Record<string, unknown>): Promise<ToolResult> {
    return dispatchReadTool(toolName, args, this.readToolHandlers);
  }

  matchesSymbol(node: Node, symbol: string): boolean {
    return matchesSymbol(node, symbol);
  }

  findSymbolMatches(cg: AfyxGraph, symbol: string): Node[] {
    return resolveNodeSymbolMatches(cg, symbol);
  }

  /**
   * Wait for the sync that follows the open. A user who configured a time limit
   * asked to be served anyway when it runs out; without one, a call is never
   * answered from an index that has not caught up, and gets the returned notice.
   */
  private async flushCatchUpGate(signal?: AbortSignal): Promise<ToolResult | null> {
    if (signal?.aborted) return textToolResult('Request cancelled.');
    if (!this.catchUpGate && this.catchUpFailure) {
      const { retry } = this.catchUpFailure;
      this.catchUpFailure = null;
      this.catchUpGate = retry();
    }
    const pending = this.catchUpGate;
    if (!pending) return null;
    // Stay armed until it settles or times out: calls that arrive together all
    // wait, instead of only the first one while the rest read a stale index.
    const release = () => { if (this.catchUpGate === pending) this.catchUpGate = null; };

    let onAbort: (() => void) | undefined;
    const aborted = signal
      ? new Promise<'aborted'>((resolve) => {
          if (signal.aborted) { resolve('aborted'); return; }
          onAbort = () => resolve('aborted');
          signal.addEventListener('abort', onAbort, { once: true });
        })
      : null;

    const configuredMs = readCatchUpTimeoutMs();
    const timeoutMs = configuredMs ?? DEFAULT_CATCHUP_WAIT_MS;
    if (timeoutMs <= 0) {
      try {
        if (aborted) {
          const outcome = await Promise.race([
            pending.then(() => 'settled' as const, () => 'settled' as const),
            aborted,
          ]);
          if (outcome === 'aborted') return textToolResult('Request cancelled.');
        } else {
          try {
            await pending;
          } catch {
            // Reconcile errors are logged by the engine; continue with best-effort reads.
          }
        }
        release();
        return null;
      } finally {
        if (signal && onAbort) signal.removeEventListener('abort', onAbort);
      }
    }

    let timer: NodeJS.Timeout | undefined;
    const deadline = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => resolve('timeout'), timeoutMs);
      timer.unref?.();
    });

    try {
      const racers: Array<Promise<'settled' | 'timeout' | 'aborted'>> = [
        pending.then(() => 'settled' as const, () => 'settled' as const),
        deadline,
      ];
      if (aborted) racers.push(aborted);
      const result = await Promise.race(racers);
      if (result === 'aborted') return textToolResult('Request cancelled.');
      if (result === 'timeout' && configuredMs === null) {
        return textToolResult(
          'Afyx Graph is still bringing its index up to date with the files on disk, so it has no answer yet. ' +
            'Retry this call shortly, or use your own tools for this step.',
        );
      }
      release();
      if (result === 'timeout') {
        this.catchUpPending = { gate: pending, timeoutMs };
        void pending.then(
          () => { if (this.catchUpPending?.gate === pending) this.catchUpPending = null; },
          () => { if (this.catchUpPending?.gate === pending) this.catchUpPending = null; },
        );
        process.stderr.write(
          `[Afyx Graph MCP] Catch-up reconciliation exceeded the wait window of ${timeoutMs}ms; ` +
            'serving this tool call now with a caller-visible staleness notice and finishing the reconcile in the background. ' +
            'Use AFYX_GRAPH_CATCHUP_GATE_TIMEOUT_MS=0 when reconciliation must complete before serving.\n',
        );
      }
    } finally {
      if (timer) clearTimeout(timer);
      if (signal && onAbort) signal.removeEventListener('abort', onAbort);
    }
    return null;
  }

  private validateSharedPathArgs(args: Record<string, unknown>): ToolResult | null {
    for (const field of ['projectPath', 'path', 'pattern'] as const) {
      const checked = this.validateOptionalPath(args[field], field);
      if (typeof checked === 'object') return checked;
    }
    return null;
  }

  private validateString(
    value: unknown,
    name: string,
    maxLength: number = MAX_TEXT_ARG_LENGTH,
  ): string | ToolResult {
    if (typeof value !== 'string' || value.length === 0) {
      return this.errorResult(`${name} must be a non-empty string`);
    }
    if (value.length > maxLength) {
      return this.errorResult(
        `${name} exceeds maximum length of ${maxLength} characters (got ${value.length})`,
      );
    }
    return value;
  }

  private validateOptionalPath(value: unknown, name: string): string | undefined | ToolResult {
    if (value === undefined || value === null) return undefined;
    if (typeof value !== 'string') {
      return this.errorResult(`${name} must be a string`);
    }
    if (value.length > MAX_PATH_ARG_LENGTH) {
      return this.errorResult(
        `${name} exceeds maximum length of ${MAX_PATH_ARG_LENGTH} characters (got ${value.length})`,
      );
    }
    return value;
  }

  private formatSubprojectHint(): string {
    if (this.knownSubprojects.length === 0) return '';
    const base = this.knownSubprojectsBase;
    const displayPaths = this.knownSubprojects.map((root) =>
      base ? relativePath(base, root) || '.' : root,
    );
    return (
      `Indexed sub-projects were found below it: ${displayPaths.join(', ')} — ` +
      'Select one with projectPath; use an absolute path or resolve it from the discovery directory.\n'
    );
  }

  private buildMissingDefaultError(): NotIndexedError {
    const searched = this.defaultProjectHint ?? process.cwd();
    const guidance = [
      'No Afyx Graph project is loaded for this session.',
      `Root discovery started at: ${searched}`,
      this.formatSubprojectHint().trimEnd(),
      'The launch directory may lack an index, or the client may not have supplied its workspace root.',
      'Pass projectPath to select an indexed project explicitly. An absolute directory avoids ambiguity; relative paths use the server root.',
      'For a fixed server project, configure arguments such as ["serve", "--mcp", "--path", "/absolute/project"].',
      'Use built-in tools (Read/Grep/Glob) for source that has no index. A user can prepare one with afyx-graph init.',
      'The same session can query another indexed project by supplying its projectPath.',
    ];
    return new NotIndexedError(guidance.filter(Boolean).join('\n'));
  }

  private readonly scopeStore = new AsyncLocalStorage<string>();

  private get activeScopePrefix(): string {
    return this.scopeStore.getStore() ?? '';
  }

  private getAfyxGraph(projectPath?: string): AfyxGraph {
    const wrap = (graph: AfyxGraph) => this.activeScopePrefix
      ? createScopedGraphProxy(graph, this.activeScopePrefix)
      : graph;
    if (!projectPath) {
      if (!this.cg) throw this.buildMissingDefaultError();
      return wrap(this.reopenIfReplaced(this.cg));
    }

    if (existsSync(projectPath)) {
      const refusal = validateProjectPath(projectPath);
      if (refusal) throw new PathRefusalError(refusal);
    }

    const indexRoot = findNearestAfyxGraphRoot(projectPath);
    if (!indexRoot) {
      throw new NotIndexedError(
        `The project at ${projectPath} isn't indexed with afyx-graph (no .afyx-graph-g2/ or .afyx-graph/ directory found ` +
          'walking up from it), so afyx-graph cannot query it. Use your built-in tools (Read/Grep/Glob) ' +
          "for that codebase instead, and don't call afyx-graph for it again this session. " +
          "Indexing is the user's decision — they can run 'afyx-graph init' in that project to enable it.",
      );
    }

    if (this.cg && this.cg.getProjectRoot() === indexRoot) {
      return wrap(this.reopenIfReplaced(this.cg));
    }

    const existing = this.projectCache.get(indexRoot);
    if (existing) return wrap(this.reopenIfReplaced(existing));

    const opened = loadGraphClass().openSync(indexRoot);
    this.projectCache.set(indexRoot, opened);
    return wrap(opened);
  }

  private reopenIfReplaced(graph: AfyxGraph): AfyxGraph {
    try {
      if (graph.reopenIfReplaced()) {
        process.stderr.write(
          '[Afyx Graph MCP] A replacement index was detected for this project root; ' +
            'the active database connection was reopened.\n',
        );
      }
    } catch {
      // Best-effort refresh; preserve existing handle on failure.
    }
    return graph;
  }

  private preferWatchedDefault(resolved: AfyxGraph): AfyxGraph {
    if (!this.cg || resolved === this.cg) return resolved;
    try {
      if (resolvePath(this.cg.getProjectRoot()) === resolvePath(resolved.getProjectRoot())) {
        return this.cg;
      }
    } catch {
      // Handle may have been closed; keep caller-supplied graph.
    }
    return resolved;
  }

  private worktreeMismatchFor(projectPath?: string): WorktreeIndexMismatch | null {
    const startPath = projectPath ?? this.defaultProjectHint ?? process.cwd();
    let indexRoot: string;
    try {
      indexRoot = this.getAfyxGraph(projectPath).getProjectRoot();
    } catch {
      return null;
    }

    const cacheKey = `${startPath}\u0000${indexRoot}`;
    const cached = this.worktreeMismatchCache.get(cacheKey);
    if (cached !== undefined) return cached;

    const mismatch = detectWorktreeIndexMismatch(startPath, indexRoot);
    this.worktreeMismatchCache.set(cacheKey, mismatch);
    return mismatch;
  }

  private withWorktreeNotice(result: ToolResult, projectPath?: string): ToolResult {
    if (result.isError) return result;
    const mismatch = this.worktreeMismatchFor(projectPath);
    return mismatch ? prependToolNotice(result, worktreeMismatchNotice(mismatch)) : result;
  }

  private withStalenessNotice(result: ToolResult, projectPath?: string): ToolResult {
    if (result.isError) return result;
    let graph: AfyxGraph;
    try {
      graph = this.getAfyxGraph(projectPath);
    } catch {
      return result;
    }
    return this.withCatchUpNotice(attachFreshnessNotices(result, this.preferWatchedDefault(graph)), projectPath);
  }

  /** Say so when the index could not be synced (or is still catching up after a custom timeout); only the default project has that sync. */
  private withCatchUpNotice(result: ToolResult, projectPath?: string): ToolResult {
    if ((!this.catchUpFailure && !this.catchUpPending) || result.isError || !this.cg) return result;
    if (this.preferWatchedDefault(this.getAfyxGraph(projectPath)) !== this.cg) return result;
    if (this.catchUpFailure) {
      return prependToolNotice(
        result,
        `⚠️ This answer may be out of date: Afyx Graph could not sync its index with the files on disk (${this.catchUpFailure.reason}). ` +
          'Files changed since the last sync may be missing or wrong here, so check them directly. The next call tries the sync again.',
      );
    }
    return prependToolNotice(
      result,
      `⚠️ This answer may be out of date: initial index synchronization exceeded the configured wait limit (${this.catchUpPending!.timeoutMs}ms) and is still finishing in the background. ` +
        'Files changed before this session may be missing or stale here; retry shortly or set AFYX_GRAPH_CATCHUP_GATE_TIMEOUT_MS=0 to wait for completion.',
    );
  }

  private isFileStaleOnDisk(cg: AfyxGraph, relPath: string, content?: string): boolean {
    return this.driftMonitor.isDrifted(cg, relPath, content);
  }

  private synthEdgeNote(edge: Edge | null): SynthesizedEdgeNote | null {
    return describeSynthesizedEdge(edge);
  }

  private groupDefinitions(
    nodes: Node[],
    fileFilter: string | undefined,
  ): { groups: Node[][]; filteredOut: boolean } {
    return groupDefinitions(nodes, fileFilter);
  }

  private findAllSymbols(cg: AfyxGraph, symbol: string): { nodes: Node[]; note: string } {
    return findAllSymbols(cg, symbol);
  }

  private relationshipToolSource(cg: AfyxGraph): RelationshipToolSource {
    return {
      resolveSymbols: (symbol) => this.findAllSymbols(cg, symbol),
      groupDefinitions: (nodes, fileFilter) => this.groupDefinitions(nodes, fileFilter),
      getCallers: (nodeId) => cg.getCallers(nodeId),
      getCallees: (nodeId) => cg.getCallees(nodeId),
      findUsages: (nodeId) => cg.findUsages(nodeId),
    };
  }

  private impactToolSource(cg: AfyxGraph): ImpactToolSource {
    return {
      resolveSymbols: (symbol) => this.findAllSymbols(cg, symbol),
      groupDefinitions: (nodes, fileFilter) => this.groupDefinitions(nodes, fileFilter),
      getImpactRadius: (nodeId, depth) => cg.getImpactRadius(nodeId, depth),
    };
  }

  private async handleSearch(args: Record<string, unknown>): Promise<ToolResult> {
    const query = this.validateString(args.query, 'query');
    if (typeof query !== 'string') return query;
    const cg = this.getAfyxGraph(args.projectPath as string | undefined);
    return executeSearchTool(cg, {
      query,
      kind: args.kind as string | undefined,
      limit: args.limit,
    });
  }

  private async handleInventory(args: Record<string, unknown>): Promise<ToolResult> {
    const declaration = this.validateString(args.declaration, 'declaration');
    if (typeof declaration !== 'string') return declaration;
    const value = this.validateString(args.value, 'value');
    if (typeof value !== 'string') return value;
    const cg = this.getAfyxGraph(args.projectPath as string | undefined);
    return executeInventoryTool(cg, {
      declaration,
      value,
      path: args.path as string | undefined,
      offset: args.offset,
      limit: args.limit,
    });
  }

  private peerContractResult(
    cg: AfyxGraph, symbol: string, args: Record<string, unknown>, depth: number,
  ): ToolResult | undefined {
    const discoveryRoot = process.env.AFYX_GRAPH_PEER_DISCOVERY_ROOT;
    if (args.peerProjectPaths === undefined && args.autoDiscoverPeers !== true &&
        (!discoveryRoot || args.autoDiscoverPeers === false || typeof args.file !== 'string')) return;
    let approved: unknown;
    try {
      approved = JSON.parse(process.env.AFYX_GRAPH_PEER_ROOTS ?? '[]');
    } catch {
      return this.errorResult('Invalid host peer configuration');
    }
    const peers = args.peerProjectPaths;
    if (!Array.isArray(approved) ||
        (peers !== undefined && (!Array.isArray(peers) || peers.length > 8 ||
          !peers.every(peer => typeof peer === 'string' && approved.includes(peer)))) ||
        (args.autoDiscoverPeers !== undefined && typeof args.autoDiscoverPeers !== 'boolean') ||
        (args.autoDiscoverPeers === true && !discoveryRoot) ||
        typeof args.file !== 'string' || !args.file) return this.errorResult('Peer scope requires host authorization and exact file');
    return { content: [{ type: 'text', text: JSON.stringify(cg.getCrossRepoContractImpact(
      args.file, symbol, peers, depth, { autoDiscoverPeers: args.autoDiscoverPeers, discoveryRoot },
    )) }] };
  }

  private async handleCallers(args: Record<string, unknown>): Promise<ToolResult> {
    const symbol = this.validateString(args.symbol, 'symbol');
    if (typeof symbol !== 'string') return symbol;
    const cg = this.getAfyxGraph(args.projectPath as string | undefined);
    const peers = this.peerContractResult(cg, symbol, args, clamp(Number(args.depth) || 1, 1, MAX_CALLER_DEPTH));
    if (peers) return peers;
    return executeRelationshipTool(
      this.relationshipToolSource(cg),
      { symbol, file: args.file, limit: args.limit, depth: args.depth },
      'callers',
    );
  }

  private async handleCallees(args: Record<string, unknown>): Promise<ToolResult> {
    const symbol = this.validateString(args.symbol, 'symbol');
    if (typeof symbol !== 'string') return symbol;
    const cg = this.getAfyxGraph(args.projectPath as string | undefined);
    return executeRelationshipTool(
      this.relationshipToolSource(cg),
      { symbol, file: args.file, limit: args.limit },
      'callees',
    );
  }

  private async handleImpact(args: Record<string, unknown>): Promise<ToolResult> {
    const symbol = this.validateString(args.symbol, 'symbol');
    if (typeof symbol !== 'string') return symbol;
    const cg = this.getAfyxGraph(args.projectPath as string | undefined);
    const peers = this.peerContractResult(cg, symbol, args, Number(args.depth ?? 2));
    if (peers) return peers;
    return executeImpactTool(this.impactToolSource(cg), {
      symbol,
      depth: args.depth,
      file: args.file,
    });
  }

  private async handleExplore(args: Record<string, unknown>): Promise<ToolResult> {
    const rawQuery = this.validateString(args.query, 'query');
    if (typeof rawQuery !== 'string') return rawQuery;
    const cg = this.getAfyxGraph(args.projectPath as string | undefined);
    return executeExploreTool(cg, rawQuery, args, {
      isFileStaleOnDisk: (graph, filePath, content) => this.isFileStaleOnDisk(graph, filePath, content),
      numberSourceLines: formatLineNumberedSource,
      synthEdgeNote: (edge) => this.synthEdgeNote(edge),
      relationships: this.relationshipToolSource(cg),
    });
  }

  private async handleNode(args: Record<string, unknown>): Promise<ToolResult> {
    const cg = this.getAfyxGraph(args.projectPath as string | undefined);
    return executeNodeTool(cg, args, {
      validateSymbol: (value) => this.validateString(value, 'symbol'),
      isFileStale: (filePath) => this.isFileStaleOnDisk(cg, filePath),
      readCurrentFile: (filePath) => {
        if (isSensitiveFilePath(filePath)) return null;
        if (this.activeScopePrefix && !isFileWithinScope(filePath, this.activeScopePrefix)) return null;
        const absolute = validatePathWithinRoot(cg.getProjectRoot(), filePath);
        if (!absolute) return null;
        try {
          const source = readFileSync(absolute, 'utf-8');
          return source.includes('\0') ? null : redactSourceLiterals(source);
        } catch {
          return null;
        }
      },
      numberSourceLines: formatLineNumberedSource,
      synthEdgeLabel: (edge) => this.synthEdgeNote(edge)?.compact ?? null,
      isContainerKind: (kind) => CONTAINER_KINDS.has(kind),
    });
  }

  private async handleStatus(args: Record<string, unknown>): Promise<ToolResult> {
    const projectPath = args.projectPath as string | undefined;
    const graph = this.preferWatchedDefault(this.getAfyxGraph(projectPath));
    const mismatch = this.worktreeMismatchFor(projectPath);
    return executeStatusTool(graph, {
      worktreeWarning: mismatch ? worktreeMismatchWarning(mismatch) : undefined,
      nowMs: Date.now(),
    });
  }

  private async handleFiles(args: Record<string, unknown>): Promise<ToolResult> {
    const cg = this.getAfyxGraph(args.projectPath as string | undefined);
    let scopedPath = args.path as string | undefined;
    if (this.activeScopePrefix) {
      if (!scopedPath) scopedPath = this.activeScopePrefix;
      else if (!isFileWithinScope(scopedPath, this.activeScopePrefix)) {
        scopedPath = `${this.activeScopePrefix}/${scopedPath.replace(/^\/+/, '')}`;
      }
    }
    return executeFilesTool(cg, {
      path: scopedPath,
      pattern: args.pattern as string | undefined,
      format: args.format,
      includeMetadata: args.includeMetadata,
      maxDepth: args.maxDepth,
    });
  }

  private errorResult(message: string): ToolResult {
    return errorToolResult(message);
  }
}
