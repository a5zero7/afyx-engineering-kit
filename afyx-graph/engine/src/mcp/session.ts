/**
 * MCP per-connection session — speaks the JSON-RPC protocol (initialize,
 * tools/list, tools/call) over a single {@link JsonRpcTransport}. It owns
 * per-client state only (which protocol version the client asked for, whether
 * it advertised `roots`, the one-shot roots/list latch); the heavyweight
 * resources (Afyx Graph, watcher, ToolHandler) live in the shared
 * {@link MCPEngine} so daemon mode can collapse N inotify sets / DB handles
 * to one.
 *
 * The state-machine itself mirrors what `MCPServer` used to do inline before
 * issue #411 split it out — the same regression tests in
 * `__tests__/mcp-initialize.test.ts` still drive this code path.
 */

import { realpathSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validatePathWithinRoot, validateProjectPath } from '../utils';
import { JsonRpcRequest, JsonRpcNotification, JsonRpcTransport, ErrorCodes } from './transport';
import { MCPEngine } from './engine';
import { parseToolCallParams } from './tool-registry';
import { getStaticTools, runWithToolAbortSignal, type ToolDefinition } from './tools';
import { SERVER_INSTRUCTIONS, SERVER_INSTRUCTIONS_NO_ROOT_INDEX } from './server-instructions';
import { AfyxGraphPackageVersion } from './version';
import { findNearestAfyxGraphRoot, resolveServerRoot } from '../directory';
import { AfyxSessionContext } from './session-context';
import { MCP_SERVER_NAME } from '../product';
import { McpAceRuntime, ACE_RECOVERY_TOOL, ACE_RECOVERY_DEFINITION } from './ace-runtime';

/**
 * MCP Server Info — kept on the session because some clients log it. The
 * version tracks the real package version (was a hard-coded '0.1.0').
 */
// Exported so the proxy can answer `initialize` locally with the IDENTICAL
// payload the daemon would send — no drift between the two handshake paths.
export const SERVER_INFO = {
  name: MCP_SERVER_NAME,
  version: AfyxGraphPackageVersion,
};

/** MCP Protocol Version (latest the server claims). */
export const PROTOCOL_VERSION = '2024-11-05';

/**
 * How long to wait for the client's `roots/list` response before giving up
 * and falling back to the process cwd.
 */
const ROOTS_LIST_TIMEOUT_MS = 5000;

/**
 * Convert a file:// URI to a filesystem path. Handles URL encoding and
 * Windows drive letter paths.
 */
function fileUriToPath(uri: string): string | null {
  if (Buffer.byteLength(uri, 'utf8') > 32767) return null;
  try {
    const url = new URL(uri);
    if (url.protocol !== 'file:' || url.hostname || url.username || url.password || url.search || url.hash) return null;
    const root = fileURLToPath(url);
    return !root.includes('\0') && validateProjectPath(root) === null ? root : null;
  } catch {
    return null;
  }
}

function clientRootPaths(result: unknown): string[] {
  if (!result || typeof result !== 'object') return [];
  const roots = (result as { roots?: unknown }).roots;
  if (!Array.isArray(roots)) return [];
  return roots.flatMap((root: { uri?: unknown } | null) => {
    const path = typeof root?.uri === 'string' ? fileUriToPath(root.uri) : null;
    return path === null ? [] : [path];
  });
}

export interface MCPSessionOptions {
  /**
   * Explicit project path from the `--path` CLI flag. When set, the session
   * will not bother asking the client for `roots/list` — we already know
   * where the project lives.
   */
  explicitProjectPath?: string | null;
  /** Runs before a tool call does any work. Must be idempotent. */
  beforeToolCall?: () => void;
}

/**
 * One MCP client's view of the server. Created fresh per stdio launch
 * (direct mode) or per socket connection (daemon mode).
 */
export class MCPSession {
  private clientSupportsRoots = false;
  private rootsAttempted = false;
  private resolvePromise: Promise<void> | null = null;
  private explicitProjectPath: string | null;
  private projectRoots: string[] = [];
  /** Per-client runtime state. A reconnect receives a fresh context. */
  private readonly context = new AfyxSessionContext();
  private readonly ace = new McpAceRuntime();
  /**
   * Whether this session listed the recovery tool. The proxy answers `tools/list`
   * without it, so a daemon session must not shorten an answer: its client could
   * not ask for the original.
   */
  private recoveryOffered = false;
  /** Whether the root predicted at `initialize` has an index (picks the instructions variant too). */
  private rootIndexed = false;
  /** Indexed root whose open waits for the first tool call; null once started. */
  private postponedRoot: string | null = null;
  private readonly beforeToolCall: (() => void) | undefined;
  /** Track active AbortControllers for in-flight requests to support MCP `notifications/cancelled`. */
  private readonly inFlightControllers = new Map<string | number, AbortController>();

  constructor(
    private transport: JsonRpcTransport,
    private engine: MCPEngine,
    opts: MCPSessionOptions = {},
  ) {
    this.explicitProjectPath = opts.explicitProjectPath ?? null;
    this.beforeToolCall = opts.beforeToolCall;
  }

  /**
   * Start handling messages from the transport. Returns immediately — the
   * session lives for as long as the transport is open.
   */
  start(): void {
    this.transport.start(this.handleMessage.bind(this));
  }

  /**
   * Tear down the session. Does NOT touch the engine (the engine may serve
   * other sessions) or call `process.exit` (the daemon decides when to exit).
   */
  stop(): void {
    for (const controller of this.inFlightControllers.values()) controller.abort();
    this.inFlightControllers.clear();
    this.transport.stop();
  }

  /** Underlying transport — exposed for daemon-side close hooks. */
  getTransport(): JsonRpcTransport {
    return this.transport;
  }

  /** Exposed for focused ownership diagnostics; never shared with another session. */
  getContext(): AfyxSessionContext {
    return this.context;
  }

  private async handleMessage(message: JsonRpcRequest | JsonRpcNotification): Promise<void> {
    const isRequest = 'id' in message;
    switch (message.method) {
      case 'initialize':
        if (isRequest) await this.handleInitialize(message as JsonRpcRequest);
        break;
      case 'initialized':
        // Notification that client has finished initialization — no action needed.
        break;
      case 'notifications/cancelled': {
        const reqId = (message.params as { requestId?: unknown } | undefined)?.requestId;
        if (typeof reqId === 'string' || typeof reqId === 'number') {
          this.inFlightControllers.get(reqId)?.abort();
        }
        break;
      }
      case 'tools/list':
        if (isRequest) await this.handleToolsList(message as JsonRpcRequest);
        break;
      case 'tools/call':
        if (isRequest) await this.handleToolsCall(message as JsonRpcRequest);
        break;
      case 'ping':
        if (isRequest) this.transport.sendResult((message as JsonRpcRequest).id, {});
        break;
      case 'resources/list':
        // We expose no MCP resources, but some clients (opencode, Codex) probe
        // for them on connect; reply with an empty list instead of a
        // MethodNotFound error that surfaces as a scary `-32601` log line. (#621)
        if (isRequest) this.transport.sendResult((message as JsonRpcRequest).id, { resources: [] });
        break;
      case 'resources/templates/list':
        if (isRequest) this.transport.sendResult((message as JsonRpcRequest).id, { resourceTemplates: [] });
        break;
      case 'prompts/list':
        // Likewise — no prompts exposed, but answer the probe cleanly. (#621)
        if (isRequest) this.transport.sendResult((message as JsonRpcRequest).id, { prompts: [] });
        break;
      default:
        if (isRequest) {
          this.transport.sendError(
            (message as JsonRpcRequest).id,
            ErrorCodes.MethodNotFound,
            `Method not found: ${message.method}`,
          );
        }
    }
  }

  private async handleInitialize(request: JsonRpcRequest): Promise<void> {
    const params = request.params as {
      rootUri?: string;
      workspaceFolders?: Array<{ uri: string; name: string }>;
      capabilities?: { roots?: unknown };
    } | undefined;

    this.clientSupportsRoots = !!params?.capabilities?.roots;

    // The explicit host path has priority over client workspace hints.
    let explicitPath = this.explicitProjectPath;
    const clientUri = params?.rootUri ?? params?.workspaceFolders?.[0]?.uri;
    if (!explicitPath && typeof clientUri === 'string') explicitPath = fileUriToPath(clientUri);

    // Pick the instructions variant by the root's index state — synchronous
    // and bounded (an existsSync walk-up plus, when that misses, the depth- and
    // count-bounded workspace down-scan; no DB open, so the #172 respond-fast
    // contract holds). This is the SAME resolution the engine's doInitialize
    // runs (#1606), so the variant matches what the engine will actually adopt
    // — a workspace whose single indexed sub-project becomes the default gets
    // the full single-project playbook, race-free by construction (both sides
    // compute it independently; no ordering between handshake and engine init
    // is assumed). When the root ISN'T indexed (and nothing was adopted), send
    // the per-project variant (tools are still exposed — see handleToolsList):
    // it tells the agent there is no default project and to pass `projectPath`
    // to any project that has a `.afyx-graph/`. Gating tool AVAILABILITY on
    // whether `./` is indexed was the #964 bug — it broke monorepos (only
    // sub-projects indexed) and never surfaced the tools after a mid-session
    // `afyx-graph init`. When no explicit path is known yet (roots/list dance
    // pending), cwd is the best predictor of where the default will resolve.
    const indexed = resolveServerRoot(explicitPath ?? process.cwd()).root !== null;
    this.rootIndexed = indexed;

    // Respond to the handshake BEFORE doing any heavy init — see issue #172.
    this.transport.sendResult(request.id, {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: { tools: {} },
      serverInfo: SERVER_INFO,
      instructions: indexed ? SERVER_INSTRUCTIONS : SERVER_INSTRUCTIONS_NO_ROOT_INDEX,
    });

    if (explicitPath) {
      // Keep authorized query scope strictly at the requested workspace root;
      // never widen authorization up to a shared parent index storage root.
      this.projectRoots = [resolve(explicitPath)];
      // An indexed project is opened by the first tool call: most sessions
      // never make one, and the open brings a watcher and a catch-up sync. If
      // another session in the same daemon already opened it,
      // `ensureInitialized` is a ~free no-op. Without an index there is nothing
      // to open; this only records the root and its indexed sub-projects.
      if (indexed && !this.engine.hasDefaultAfyxGraph()) this.postponedRoot = explicitPath;
      else this.resolvePromise = this.engine.ensureInitialized(explicitPath);
    }
  }

  private async handleToolsList(request: JsonRpcRequest): Promise<void> {
    const controller = new AbortController();
    this.inFlightControllers.set(request.id, controller);
    try {
      if (!this.rootIndexed) await this.retryInitIfNeeded(false);
      if (controller.signal.aborted) return;
      if (this.rootIndexed && !this.engine.hasDefaultAfyxGraph()) {
        // Same static list the daemon proxy answers with; opening the project
        // adds only an advisory call estimate to it.
        this.transport.sendResult(request.id, { tools: this.listedTools(getStaticTools()) });
        return;
      }
      this.transport.sendResult(request.id, { tools: this.listedTools(this.engine.getToolHandler().getTools()) });
    } finally {
      if (this.inFlightControllers.get(request.id) === controller) {
        this.inFlightControllers.delete(request.id);
      }
    }
  }

  private listedTools(tools: ToolDefinition[]): unknown[] {
    this.recoveryOffered = this.ace.recoveryAvailable();
    return this.recoveryOffered ? [...tools, ACE_RECOVERY_DEFINITION] : tools;
  }

  private async handleToolsCall(request: JsonRpcRequest): Promise<void> {
    this.beforeToolCall?.();
    const controller = new AbortController();
    this.inFlightControllers.set(request.id, controller);
    try {
      // Recovery is an optional provider-visible surface, not a Graph query or
      // shared ToolHandler route. It never invokes ACE when explicitly disabled.
      const params = request.params as { name?: unknown; arguments?: unknown } | undefined;
      if (params?.name === ACE_RECOVERY_TOOL) {
        const args = params.arguments as { reference?: unknown; projectPath?: unknown } | undefined;
        const result = await this.ace.recover(args?.reference, args?.projectPath);
        if (!controller.signal.aborted) {
          this.transport.sendResult(request.id, result);
        }
        return;
      }
      const parsed = parseToolCallParams(request.params);
      if (!parsed.ok) {
        if (!controller.signal.aborted) {
          this.transport.sendError(request.id, ErrorCodes.InvalidParams, parsed.message);
        }
        return;
      }
      const { name: toolName, args: toolArgs } = parsed.call;

      if (process.env.AFYX_GRAPH_MCP_DEBUG) process.stderr.write(`[mcp-debug] toolsCall ${toolName} id=${String(request.id)} pre-init\n`);
      await this.retryInitIfNeeded();
      if (controller.signal.aborted) return;

      if (process.env.AFYX_GRAPH_MCP_DEBUG) process.stderr.write(`[mcp-debug] toolsCall ${toolName} id=${String(request.id)} dispatch\n`);
      const requestedPath = toolArgs.projectPath;
      const hasRequestedPath = typeof requestedPath === 'string' && requestedPath.length > 0;
      const projectPath = hasRequestedPath
        ? resolve(requestedPath)
        : (this.projectRoots[0] ?? this.engine.getProjectPath());
      const authScope = projectPath && (hasRequestedPath || this.projectRoots.length > 0)
        ? this.authorizeProjectScope(projectPath)
        : { authorized: true, scopePrefix: '' };
      if (!authScope.authorized) {
        if (!controller.signal.aborted) {
          this.transport.sendError(request.id, ErrorCodes.InvalidParams, 'Project path is outside the MCP session workspace roots.');
        }
        return;
      }

      const sanitizedArgs: Record<string, unknown> = { ...toolArgs };
      delete sanitizedArgs.__authorizedScopePrefix;
      if (authScope.scopePrefix) {
        sanitizedArgs.__authorizedScopePrefix = authScope.scopePrefix;
      }

      const handler = this.engine.getToolHandler();
      const result = await runWithToolAbortSignal(controller.signal, () =>
        this.context.execute(
          toolName,
          sanitizedArgs,
          (name, args) => handler.executeRuntime(name, args),
        ),
      );
      if (controller.signal.aborted) return;
      if (process.env.AFYX_GRAPH_MCP_DEBUG) process.stderr.write(`[mcp-debug] toolsCall ${toolName} id=${String(request.id)} done\n`);
      const publicResult = this.recoveryOffered
        ? await this.ace.maybeOptimize(toolName, sanitizedArgs, result, this.engine.getProjectPath() ?? this.explicitProjectPath)
        : result;
      if (!controller.signal.aborted) {
        this.transport.sendResult(request.id, publicResult);
      }
    } finally {
      if (this.inFlightControllers.get(request.id) === controller) {
        this.inFlightControllers.delete(request.id);
      }
    }
  }

  private canonicalPath(target: string): string {
    const resolved = resolve(target);
    try { return realpathSync(resolved); } catch { return resolved; }
  }

  private authorizeProjectScope(projectPath: string): { authorized: boolean; scopePrefix: string } {
    const fallbackRoot = this.engine.getProjectPath() ?? (resolveServerRoot(process.cwd()).root ?? process.cwd());
    const roots = this.projectRoots.length > 0
      ? this.projectRoots
      : [fallbackRoot];
    for (const root of roots) {
      if (validatePathWithinRoot(root, projectPath) === null) continue;
      const indexRoot = findNearestAfyxGraphRoot(projectPath);
      if (indexRoot === null || validatePathWithinRoot(root, indexRoot) !== null) {
        return { authorized: true, scopePrefix: '' };
      }
      const realRoot = this.canonicalPath(root);
      const realIndex = this.canonicalPath(indexRoot);
      const parentOfRoot = this.canonicalPath(dirname(realRoot));
      const sameParent = process.platform === 'win32'
        ? realIndex.toLowerCase() === parentOfRoot.toLowerCase()
        : realIndex === parentOfRoot;
      if (sameParent) {
        const rel = relative(realIndex, realRoot).replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
        if (rel && !rel.startsWith('..')) {
          return { authorized: true, scopePrefix: rel };
        }
      }
    }
    return { authorized: false, scopePrefix: '' };
  }

  /**
   * Lazy default-project resolution. Three layers:
   *   1. await the in-flight init kicked off from `handleInitialize` (if any);
   *   2. if still uninitialized and we never asked the client for its roots,
   *      do so now (one-shot); fall back to cwd if the client lacks roots;
   *   3. last-resort: re-walk from the best candidate — picks up projects
   *      that were `afyx-graph init`'d *after* the server started.
   *
   * With `open` false (listing tools) the root is resolved the same way, but an
   * indexed one is only noted; the first tool call opens it.
   */
  private async retryInitIfNeeded(open = true): Promise<void> {
    if (open && this.postponedRoot !== null) {
      this.resolvePromise = this.engine.ensureInitialized(this.postponedRoot);
      this.postponedRoot = null;
    }
    if (this.resolvePromise) {
      try { await this.resolvePromise; } catch { /* fall through to retry */ }
      this.resolvePromise = null;
    }

    if (this.engine.hasDefaultAfyxGraph()) return;

    const hint = this.explicitProjectPath ?? this.engine.getProjectPath();
    if (!hint && !this.rootsAttempted) {
      this.rootsAttempted = true;
      this.resolvePromise = this.clientSupportsRoots
        ? this.initFromRoots(open)
        : this.engine.ensureInitialized(process.cwd());
      try { await this.resolvePromise; } catch { /* fall through */ }
      this.resolvePromise = null;
      if (this.engine.hasDefaultAfyxGraph()) return;
    }

    // Last resort: walk from the best candidate (sync open). Picks up
    // projects that appeared after the server started.
    const candidate = this.projectRoots[0] ?? hint ?? process.cwd();
    if (!open && resolveServerRoot(candidate).root !== null) {
      this.postponedRoot = candidate;
      this.rootIndexed = true;
      return;
    }
    this.engine.retryInitializeSync(candidate);
  }

  /**
   * Ask the client for its workspace root via `roots/list` and open the
   * first one. Falls back to `process.cwd()` on timeout or empty answer.
   * With `open` false an indexed root is left for the caller to postpone.
   */
  private async initFromRoots(open: boolean): Promise<void> {
    let target = process.cwd();
    try {
      const result = await this.transport.request('roots/list', undefined, ROOTS_LIST_TIMEOUT_MS);
      this.projectRoots = clientRootPaths(result);
      const rootPath = this.projectRoots[0];
      if (rootPath) {
        target = rootPath;
      } else {
        process.stderr.write('[Afyx Graph MCP] Client returned no workspace roots; falling back to process cwd.\n');
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      process.stderr.write(`[Afyx Graph MCP] roots/list request failed (${msg}); falling back to process cwd.\n`);
    }
    if (!open && resolveServerRoot(target).root !== null) return;
    await this.engine.ensureInitialized(target);
  }
}
