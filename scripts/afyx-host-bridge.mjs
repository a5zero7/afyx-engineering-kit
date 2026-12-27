#!/usr/bin/env node

/**
 * Provider-neutral host bridge connecting AI coding hosts (Antigravity, Codex, Claude)
 * to the AFYX Universal Interoperability Runtime.
 *
 * Implements supported, verifiable host entrypoints:
 * 1. Programmatic API: invokeHostWorkflow(options)
 * 2. CLI Entrypoint: node scripts/afyx-host-bridge.mjs --task '<json>' ...
 * 3. JSON-RPC 2.0 Stdio MCP Server: node scripts/afyx-host-bridge.mjs serve --mcp
 */

import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { homedir, tmpdir } from 'node:os';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  runInstalledAfyxWorkflow,
} from './afyx-universal-runtime.mjs';
import { createOptionalCapabilityHost } from './afyx-optional-capabilities.mjs';
import { createInstalledHostAdapters } from './afyx-host-adapters.mjs';

export const AFYX_HOST_BRIDGE_CONTRACT = 'AfyxHostBridge/v1';

/**
 * Normalizes host invocation options and runs the installed AFYX workflow.
 *
 * @param {Object} options
 * @param {Object|string} options.task - Engineering task specification
 * @param {string} [options.projectRoot] - Root directory of the target project
 * @param {string} [options.installRoot] - Root directory where AFYX components are installed
 * @param {string} [options.provider] - Host provider: 'antigravity', 'codex', or 'claude'
 * @param {Object} [options.authorizations] - Map of authorized component IDs
 * @param {Object} [options.providerPermissions] - Map of provider permissions
 * @param {Object} [options.budgetLimits] - Budget limits override
 * @param {Object} [options.environment] - Environment variables
 * @param {Object} [options.trustedSkillEngineering] - Host-supplied plan and approval callback; never MCP tool input
 * @param {'compact'|'full'} [options.detail] - Envelope detail; defaults to AFYX_WORKFLOW_DETAIL, then 'full' (the v1 contract)
 * @returns {Promise<Object>} Workflow execution result with host bridge envelope
 */
export async function invokeHostWorkflow({
  task = {},
  projectRoot = process.cwd(),
  installRoot = process.env.AFYX_INSTALL_ROOT || null,
  provider = 'antigravity',
  authorizations = {},
  providerPermissions = null,
  budgetLimits = undefined,
  hostTimeoutMs,
  environment = process.env,
  trustedSkillEngineering = null,
  trustedCapabilities = {},
  hostMetadata = {},
  loadCapabilityDetails,
  detail = resolveWorkflowDetail(environment),
} = {}) {
  if (!WORKFLOW_DETAIL_LEVELS.includes(detail)) {
    throw new TypeError(`INVALID_DETAIL: detail must be one of ${WORKFLOW_DETAIL_LEVELS.join(', ')}`);
  }
  const parsedTask = typeof task === 'string' ? JSON.parse(task) : task;
  if (invalidGraphSymbol(parsedTask)) {
    throw new TypeError('INVALID_GRAPH_SYMBOL: task.payload.symbol must be a non-empty string');
  }
  const resolvedProjectRoot = resolve(projectRoot);
  const resolvedInstallRoot = installRoot ? resolve(installRoot) : null;
  const permissions = providerPermissions ?? authorizations;

  const scopedTask = parsedTask && typeof parsedTask === 'object' && !Array.isArray(parsedTask)
    ? { ...parsedTask, workspaceIdentity: resolvedProjectRoot }
    : parsedTask;

  const workflowResult = await runInstalledAfyxWorkflow({
    task: scopedTask,
    projectRoot: resolvedProjectRoot,
    installRoot: resolvedInstallRoot,
    provider,
    authorizations,
    providerPermissions: permissions,
    budgetLimits,
    hostTimeoutMs,
    environment,
    trustedSkillEngineering,
    trustedCapabilities,
    hostMetadata,
    loadCapabilityDetails,
    compactGraphResults: detail === 'compact',
  });

  return {
    ...projectWorkflowEnvelope(workflowResult, detail),
    bridgeContract: AFYX_HOST_BRIDGE_CONTRACT,
    host: {
      provider,
      projectRoot: resolvedProjectRoot,
      timestamp: new Date().toISOString(),
    },
  };
}

export const WORKFLOW_DETAIL_LEVELS = Object.freeze(['compact', 'full']);

/** Host-wide opt-in. The complete envelope stays the default because v1 consumers may read any of it. */
export function resolveWorkflowDetail(environment) {
  return String(environment?.AFYX_WORKFLOW_DETAIL ?? '').trim().toLowerCase() === 'compact' ? 'compact' : 'full';
}

function involvedComponentIds(result) {
  const ids = new Set();
  const add = (value) => { if (typeof value === 'string' && value) ids.add(value); };
  for (const request of result.requests ?? []) add(request?.targetComponentId);
  for (const entry of [...(result.results ?? []), ...(result.degradations ?? []), ...(result.diagnostics ?? [])]) add(entry?.componentId);
  for (const value of Object.values(result.domainAuthorities ?? {})) add(value);
  for (const key of ['selectedTools', 'invokedTools', 'loadedTools']) for (const value of result.metrics?.[key] ?? []) add(value);
  add(result.classification?.customComponentId);
  for (const value of result.classification?.manualSelection ?? []) add(value);
  return ids;
}

function withoutLongText(value) {
  if (typeof value === 'string') return value.length > 256 ? `[${value.length} characters, as sent]` : value;
  if (!value || typeof value !== 'object') return value;
  return Array.isArray(value) ? value.map(withoutLongText)
    : Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, withoutLongText(entry)]));
}

/**
 * Opt-in delivery projection of the workflow envelope (TP03 Phase D).
 * Compact keeps every top-level key and the discovery shape, but lists only the
 * components this task involved (with registered/available/omitted counts),
 * replaces per-tool inventories with counts, states a uniform observationSource
 * once, regroups Graph callers/impact by file without repeated lists and node ids,
 * omits null fields and classification flags that hold their default
 * (false/null/empty) value, rounds millisecond timings to microseconds, and
 * gives only the length of a long text that the caller sent in the payload.
 * `detail: 'full'` returns the workflow result unchanged.
 */
export function projectWorkflowEnvelope(result, detail = 'full') {
  if (detail !== 'compact' || !result || typeof result !== 'object') return result;
  const projected = { ...result, envelopeDetail: 'compact' };
  if (Array.isArray(result.requests)) {
    projected.requests = result.requests.map((request) => (request?.payload === undefined ? request
      : { ...request, payload: withoutLongText(request.payload) }));
  }
  if (Array.isArray(result.results)) {
    // A JSON text inside JSON escapes every quote; the compact Graph result is delivered as the value itself.
    projected.results = result.results.map((item) => (typeof item?.output === 'string'
      && item.evidence?.some?.((entry) => entry?.kind === 'graph-compact-result') ? { ...item, output: JSON.parse(item.output) } : item));
  }
  const discovery = result.discovery;
  if (discovery && typeof discovery === 'object' && discovery.capabilities && typeof discovery.capabilities === 'object') {
    const involved = involvedComponentIds(result);
    const entries = Object.entries(discovery.capabilities);
    const available = entries.filter(([, entry]) => entry?.available === true).length;
    const kept = entries.filter(([id]) => involved.has(id));
    const sources = new Set(kept.map(([, entry]) => entry?.observationSource));
    const sharedSource = sources.size === 1 && typeof [...sources][0] === 'string' ? [...sources][0] : null;
    projected.discovery = {
      ...discovery,
      // componentId equals its key; a uniform observationSource is stated once.
      ...(sharedSource ? { observationSource: sharedSource } : {}),
      capabilities: Object.fromEntries(kept.map(([id, entry]) => {
        if (!entry || typeof entry !== 'object') return [id, entry];
        const { componentId, observationSource, ...rest } = entry;
        return [id, {
          ...(componentId === id ? {} : { componentId }),
          ...Object.fromEntries(Object.entries(rest).filter(([, value]) => value !== null)),
          ...(sharedSource ? {} : { observationSource }),
        }];
      })),
      summary: { registered: entries.length, available, omitted: entries.length - kept.length },
    };
  }
  if (result.metrics && typeof result.metrics === 'object') {
    const { registeredTools, discoveredTools, ...metrics } = result.metrics;
    // Millisecond timings keep microsecond resolution; the dropped digits are float noise.
    for (const [key, value] of Object.entries(metrics)) {
      if (key.endsWith('Ms') && typeof value === 'number' && Number.isFinite(value)) metrics[key] = Math.round(value * 1000) / 1000;
    }
    projected.metrics = {
      ...metrics,
      ...(Array.isArray(registeredTools) ? { registeredToolCount: registeredTools.length } : {}),
      ...(Array.isArray(discoveredTools) ? { discoveredToolCount: discoveredTools.length } : {}),
    };
  }
  if (result.classification && typeof result.classification === 'object') {
    projected.classification = Object.fromEntries(Object.entries(result.classification)
      .filter(([key, value]) => value !== false && value !== null && value !== undefined && !(Array.isArray(value) && value.length === 0)
        && !(key === 'assuranceLevel' && value === result.assuranceLevel)));
  }
  return projected;
}

function parseFileUri(uri) {
  if (typeof uri !== 'string' || !uri.startsWith('file://')) return null;
  try {
    return fileURLToPath(uri);
  } catch {
    return null;
  }
}

function canonicalizeExistingPath(value) {
  const resolved = resolve(value);
  if (!existsSync(resolved)) return resolved;
  try {
    return typeof realpathSync.native === 'function' ? realpathSync.native(resolved) : realpathSync(resolved);
  } catch {
    return resolved;
  }
}

function normalizePathForComparison(value) {
  const canonical = canonicalizeExistingPath(value);
  return process.platform === 'win32' ? canonical.toLowerCase() : canonical;
}

function isWithinPath(parent, child) {
  const rel = relative(normalizePathForComparison(parent), normalizePathForComparison(child));
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

function isUnscopedHostDirectory(candidate, installRoot = null) {
  const canonical = canonicalizeExistingPath(candidate);
  const norm = normalizePathForComparison(canonical);
  if (dirname(canonical) === canonical) return true;
  const blocked = [homedir(), tmpdir()];
  if (process.platform === 'win32') {
    const winDir = process.env.SystemRoot || process.env.WINDIR || 'C:\\Windows';
    blocked.push(winDir, resolve(winDir, 'System32'));
  }
  for (const dir of blocked) {
    if (!dir) continue;
    if (norm === normalizePathForComparison(dir)) return true;
  }
  // A directory that contains the home directory (a drive root or the users directory)
  // spans other profiles and credential stores; it is never a project scope.
  const home = homedir();
  if (home && normalizePathForComparison(home) !== norm && isWithinPath(canonical, home)) return true;
  if (installRoot && isWithinPath(installRoot, canonical)) return true;
  return false;
}

export function resolveMcpProjectRoot({
  pinnedProjectRoot = null,
  clientRoot = null,
  envProjectRoot = null,
  cwd = process.cwd(),
  installRoot = null,
} = {}) {
  if (pinnedProjectRoot) {
    const resolved = resolve(pinnedProjectRoot);
    let stat;
    try {
      stat = lstatSync(resolved);
    } catch {
      throw new Error(`PROJECT_CONTEXT_REQUIRED: Pinned project root does not exist or is not a directory: ${resolved}`);
    }
    if (!stat.isDirectory() || stat.isSymbolicLink()) {
      throw new Error(`PROJECT_CONTEXT_REQUIRED: Pinned project root does not exist or is not a directory: ${resolved}`);
    }
    try {
      realpathSync(resolved);
    } catch {
      throw new Error(`PROJECT_CONTEXT_REQUIRED: Pinned project root cannot be canonicalized safely: ${resolved}`);
    }
    return resolved;
  }
  const candidates = [
    { source: 'mcp-client-root', value: clientRoot },
    { source: 'env', value: envProjectRoot },
    { source: 'cwd', value: cwd },
  ];
  for (const candidate of candidates) {
    if (typeof candidate.value !== 'string' || !candidate.value.trim()) continue;
    const resolved = resolve(candidate.value);
    if (!existsSync(resolved)) continue;
    let stat;
    try { stat = lstatSync(resolved); } catch { continue; }
    if (!stat.isDirectory() || stat.isSymbolicLink()) continue;
    try {
      realpathSync(resolved);
    } catch {
      continue;
    }
    // Client- and environment-provided roots get the same scope check as cwd:
    // a filesystem-root client URI, a home directory, or a root AFYX_PROJECT_ROOT must never
    // become the boundary for document, browser, or workflow capabilities.
    if (isUnscopedHostDirectory(resolved, installRoot)) {
      continue;
    }
    return resolved;
  }
  throw new Error('PROJECT_CONTEXT_REQUIRED: Global MCP server cannot determine an active project workspace; launch with an active project working directory, MCP rootUri, or AFYX_PROJECT_ROOT.');
}

/**
 * Runs a lightweight stdio MCP server for host environments that interact via MCP.
 *
 * @param {Object} [serverOptions]
 * @param {string} [serverOptions.installRoot]
 * @param {string} [serverOptions.projectRoot]
 * @param {string} [serverOptions.provider]
 */
const MAX_MCP_LINE_BYTES = 2 * 1024 * 1024;
const MAX_CONCURRENT_REQUESTS = 4;
const MAX_QUEUED_REQUESTS = 16;
const MAX_QUEUED_BYTES = 4 * 1024 * 1024;
const SHUTDOWN_TIMEOUT_MS = 5000;

const graphQueries = ['callers', 'caller-analysis', 'impact', 'symbol-impact'];
function invalidGraphSymbol(task) {
  const symbol = task?.payload?.symbol;
  return graphQueries.includes(task?.taskType) && symbol !== undefined &&
    (typeof symbol !== 'string' || !symbol.trim());
}

function invalidWorkflowField(task) {
  const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
  if (!object(task)) return 'task (required object)';
  if (task.taskType !== undefined && typeof task.taskType !== 'string') return 'task.taskType';
  if (graphQueries.includes(task.taskType) && task.payload !== undefined && !object(task.payload)) return 'task.payload';
  if (invalidGraphSymbol(task)) return 'task.payload.symbol';
  const text = task.payload?.taskText;
  if (text !== undefined && (typeof text !== 'string' || !text.length || [...text].length > 65536)) return 'task.payload.taskText';
}

export function serveHostMcpBridge(serverOptions = {}) {
  const inputStream = serverOptions.input ?? process.stdin;
  const outputStream = serverOptions.output ?? process.stdout;
  const exitOnShutdown = serverOptions.exitOnShutdown ?? true;
  let clientWorkspaceRoot = null;
  const invokeWorkflow = serverOptions.invokeWorkflow ?? invokeHostWorkflow;
  // The default registration does not authorize Forge; offering it there only invites a refused call.
  const offersForge = (serverOptions.providerPermissions ?? serverOptions.authorizations)?.['afyx-forge'] === true;
  const maxConcurrent = serverOptions.maxConcurrentRequests ?? MAX_CONCURRENT_REQUESTS;
  if (!Number.isSafeInteger(maxConcurrent) || maxConcurrent < 1 || maxConcurrent > MAX_CONCURRENT_REQUESTS) {
    throw new TypeError('Invalid MCP concurrency limit');
  }
  const shutdownTimeoutMs = serverOptions.shutdownTimeoutMs ?? SHUTDOWN_TIMEOUT_MS;
  if (!Number.isSafeInteger(shutdownTimeoutMs) || shutdownTimeoutMs < 1 || shutdownTimeoutMs > SHUTDOWN_TIMEOUT_MS) {
    throw new TypeError('Invalid MCP shutdown timeout');
  }
  let activeRequests = 0;
  let queuedBytes = 0;
  const pendingQueue = [];
  const resolveSessionProjectRoot = () => resolveMcpProjectRoot({
    pinnedProjectRoot: serverOptions.projectRoot,
    clientRoot: clientWorkspaceRoot,
    envProjectRoot: (serverOptions.environment ?? process.env)?.AFYX_PROJECT_ROOT,
    cwd: process.cwd(),
    installRoot: serverOptions.installRoot,
  });
  const optional = serverOptions.optionalHost ?? createOptionalCapabilityHost({
    projectRoot: serverOptions.projectRoot || undefined,
    resolveProjectRoot: resolveSessionProjectRoot,
    browser: serverOptions.trustedCapabilities?.browser,
    document: serverOptions.trustedCapabilities?.document,
    browserGraphLookup: serverOptions.installRoot && (serverOptions.providerPermissions ?? serverOptions.authorizations)?.['afyx-graph'] === true
      ? async ({ model }, projectRoot) => {
          const adapters = createInstalledHostAdapters({ installRoot: serverOptions.installRoot, projectRoot });
          const output = await adapters['afyx-graph']({ payload: { operation: 'inventory', declaration: '_inherit', value: model }, timeoutMs: 2000 });
          return output.status === 'SUCCESS' ? output.evidence : [];
        }
      : null,
  });

  let writeTail = Promise.resolve();
  let writeFailure = false;
  const onOutputError = () => { writeFailure = true; };
  outputStream.on('error', onOutputError);
  let shuttingDown = false;
  let closing;
  let resolveIdle;
  // Ids of in-flight requests that already received a reply: a handler that throws
  // after answering must not produce a second (internal error) reply for the same id.
  const answeredInFlight = new Set();
  const inFlightIds = new Set();
  const sendResponse = (response) => {
    if (inFlightIds.has(response.id)) answeredInFlight.add(response.id);
    const line = JSON.stringify(response) + "\n";
    writeTail = writeTail.then(async () => {
      if (writeFailure) return;
      let drained;
      const cancelDrain = new AbortController();
      const written = new Promise((resolve, reject) => {
        if (!outputStream.write(line, error => error ? reject(error) : resolve())) {
          inputStream.pause?.();
          const wait = { signal: cancelDrain.signal };
          drained = Promise.race([once(outputStream, 'drain', wait), once(outputStream, 'close', wait)]);
        }
      });
      try { await Promise.all([written, drained]); }
      finally { cancelDrain.abort(); }
      if (drained && !shuttingDown) inputStream.resume?.();
    }).catch(() => { writeFailure = true; });
    return writeTail;
  };

  const shutdown = () => {
    if (closing) return closing;
    shuttingDown = true;
    inputStream.pause?.();
    for (const { request } of pendingQueue.splice(0)) {
      sendResponse({ jsonrpc: '2.0', id: request.id, error: { code: -32001, message: 'SHUTTING_DOWN' } });
    }
    queuedBytes = 0;
    const idle = activeRequests ? new Promise(resolve => { resolveIdle = resolve; }) : Promise.resolve();
    let deadline;
    const timeout = new Promise(resolve => { deadline = setTimeout(() => resolve('TIMEOUT'), shutdownTimeoutMs); });
    const cleanup = idle.then(async () => {
      await writeTail;
      await optional.close();
      return writeFailure ? 'FAILED' : 'CLOSED';
    });
    closing = Promise.race([cleanup, timeout]).catch(() => 'FAILED').then(async outcome => {
      clearTimeout(deadline);
      // onOutputError stays attached: a late write error after destroy() must never be unhandled.
      if (outcome === 'TIMEOUT') {
        // The host stopped reading or a request hung: stop waiting for 'drain' and still
        // release browser/document resources, bounded so shutdown always completes.
        try { outputStream.destroy?.(); } catch { /* already closed */ }
        let closeDeadline;
        await Promise.race([
          Promise.resolve().then(() => optional.close()).catch(() => {}),
          new Promise(resolve => { closeDeadline = setTimeout(resolve, 2_000); }),
        ]);
        clearTimeout(closeDeadline);
      }
      if (exitOnShutdown) {
        process.removeListener('SIGTERM', shutdown);
        process.removeListener('SIGINT', shutdown);
        if (outcome !== 'CLOSED') process.stderr.write('AFYX_OPTIONAL_CLEANUP_' + outcome + '\n');
        // Supervisors must see an unclean shutdown when replies or cleanup were lost.
        process.exit(outcome === 'CLOSED' ? 0 : 1);
      }
      return outcome;
    });
    return closing;
  };
  if (exitOnShutdown) {
    process.once('SIGTERM', shutdown);
    process.once('SIGINT', shutdown);
  }

  const dispatchRequest = async (request) => {
    const { id, method, params } = request;
    activeRequests += 1;
    inFlightIds.add(id);
    answeredInFlight.delete(id);
    try {

    switch (method) {
      case 'initialize': {
        const rootFromInit = parseFileUri(params?.rootUri)
          || parseFileUri(params?.workspaceFolders?.[0]?.uri)
          || (typeof params?.rootPath === 'string' && params.rootPath.trim() ? params.rootPath.trim() : null);
        if (rootFromInit) clientWorkspaceRoot = resolve(rootFromInit);
        sendResponse({
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion: '2024-11-05',
            capabilities: {
              tools: {},
            },
            serverInfo: {
              name: 'afyx-universal-host-bridge',
              version: '1.0.0',
            },
            // Hosts that defer tools show only the first line (Codex: 250 characters).
            instructions: 'Afyx workflow: one call that picks and runs the right AFYX component: callers and impact from the project index, links between repositories, shorter views of large or repeated output. Not needed for a known file or a local edit.',
          },
        });
        break;
      }

      case 'tools/list': {
        sendResponse({
          jsonrpc: '2.0',
          id,
          result: {
            tools: [
              {
                name: 'afyx_workflow',
                description: `Answer questions that span many files from the project index: who calls a symbol, what a change to it affects, links between repositories. Also ${offersForge ? 'plans complex work (Forge) and ' : ''}shortens large or repeated output (Context). For a known file, a local edit or one text search, use your own tools.`,
                inputSchema: {
                  type: 'object',
                  properties: {
                    task: {
                      type: 'object',
                      description: 'Relationships: {"taskType":"impact" or "callers","payload":{"symbol":"createProject"}}. The symbol is a non-empty string.',
                      properties: {
                        taskType: { type: 'string' },
                        payload: {
                          ...(offersForge ? { description: 'Forge advice: taskType "forge-advice", with the full request and its constraints in taskText.' } : {}),
                          properties: { taskText: { type: 'string', minLength: 1, maxLength: 65536 } },
                        },
                      },
                      allOf: [{
                    if: { properties: { taskType: { enum: graphQueries } }, required: ['taskType'] },
                        then: { properties: { payload: { type: 'object', properties: { symbol: { type: 'string', minLength: 1 } } } } },
                      }],
                    },
                    detail: {
                      type: 'string',
                      enum: ['compact', 'full'],
                      description: 'Prefer compact: only the components involved, nothing repeated, up to 200 callers. full (the default) adds discovery, tool inventories and raw Graph JSON, with 20 callers.',
                    },
                  },
                  required: ['task'],
                },
              },
              { name: 'afyx_capabilities', description: 'List the optional capabilities this host authorized (browser, document-conversion): canonical tool names, supported actions and argument schemas. Starts nothing.',
                inputSchema: { type: 'object', additionalProperties: false, properties: { intent: { type: 'string', enum: ['browser', 'document-conversion'] } }, required: ['intent'] } },
              ...optional.tools(),
            ],
          },
        });
        break;
      }

      case 'tools/call': {
        if (params?.name === 'afyx_capabilities' || params?.name === 'afyx_browser' || params?.name === 'afyx_document') {
          try {
            const value = params.name === 'afyx_capabilities'
              ? { capabilities: optional.discover(params.arguments), started: false }
              : await optional.call(params.name, params.arguments);
            let structured = value && typeof value === 'object' && !Array.isArray(value) ? value : { result: value };
            const images = [];
            if (params.name === 'afyx_browser' && params.arguments?.action === 'screenshot' && typeof value?.screenshotBase64 === 'string') {
              const bytes = Buffer.from(value.screenshotBase64, 'base64');
              structured = { screenshot: { mimeType: 'image/png', bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') } };
              images.push({ type: 'image', mimeType: 'image/png', data: value.screenshotBase64 });
            }
            const output = { ...structured, contentTrust: 'untrusted-data' };
            sendResponse({ jsonrpc: '2.0', id, result: { structuredContent: output, content: [{ type: 'text', text: JSON.stringify(output) }, ...images] } });
          } catch (error) {
            sendResponse({ jsonrpc: '2.0', id, result: { isError: true, content: [{ type: 'text', text: error instanceof Error ? error.message : String(error) }] } });
          }
          break;
        }

        if (params?.name !== 'afyx_workflow') {
          let hint = '';
          if (typeof params?.name === 'string') {
            if (params.name.startsWith('afyx_browser_') || params.name.startsWith('browser_')) {
              const guessedAction = params.name.replace(/^(?:afyx_)?browser_/, '');
              hint = ` Did you mean the canonical tool 'afyx_browser' with { action: '${guessedAction}' }?`;
            } else if (params.name.startsWith('afyx_document_') || params.name.startsWith('document_')) {
              hint = " Did you mean the canonical tool 'afyx_document' with an 'action' parameter?";
            }
          }
          sendResponse({
            jsonrpc: '2.0',
            id,
            error: { code: -32601, message: hint ? `Unknown tool: ${params?.name}.${hint}` : `Unknown tool: ${params?.name}` },
          });
          break;
        }

        try {
          const args = params.arguments || {};
            const invalid = invalidWorkflowField(args.task)
              ?? (args.detail !== undefined && !WORKFLOW_DETAIL_LEVELS.includes(args.detail) ? 'detail must be compact or full' : null);
            if (invalid) {
              sendResponse({ jsonrpc: '2.0', id, error: { code: -32602, message: 'Invalid afyx_workflow parameter: ' + invalid } });
              break;
            }
          const effectiveProjectRoot = resolveMcpProjectRoot({
            pinnedProjectRoot: serverOptions.projectRoot,
            clientRoot: clientWorkspaceRoot,
            envProjectRoot: (serverOptions.environment ?? process.env)?.AFYX_PROJECT_ROOT,
            cwd: process.cwd(),
            installRoot: serverOptions.installRoot,
          });
          const result = await invokeWorkflow({
            task: args.task,
            ...serverOptions,
            ...(args.detail !== undefined ? { detail: args.detail } : {}),
            projectRoot: effectiveProjectRoot,
          });

          sendResponse({
            jsonrpc: '2.0',
            id,
            result: {
              structuredContent: result,
              content: [
                {
                  type: 'text',
                  // Same JSON value as structuredContent; indentation only added bytes.
                  text: JSON.stringify(result),
                },
              ],
            },
          });
        } catch (err) {
          sendResponse({
            jsonrpc: '2.0',
            id,
            error: {
              code: -32000,
              message: err instanceof Error ? err.message : String(err),
            },
          });
        }
        break;
      }

      default: {
        sendResponse({
          jsonrpc: '2.0',
          id,
          error: { code: -32601, message: `Method not found: ${method}` },
        });
        break;
      }
    }
    } catch {
      if (!answeredInFlight.has(id)) sendResponse({ jsonrpc: '2.0', id, error: { code: -32603, message: 'Internal error' } });
    } finally {
      inFlightIds.delete(id);
      answeredInFlight.delete(id);
      activeRequests--;
      if (!activeRequests) resolveIdle?.();
      if (!shuttingDown && pendingQueue.length > 0 && activeRequests < maxConcurrent) {
        const next = pendingQueue.shift();
        queuedBytes = Math.max(0, queuedBytes - next.frameBytes);
        void dispatchRequest(next.request);
      }
    }
  };

  const handleFrame = (frameBuf) => {
    const trimmed = frameBuf.toString('utf8').trim();
    if (!trimmed) return;
    let request;
    try {
      request = JSON.parse(trimmed);
    } catch {
      sendResponse({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32700, message: 'Parse error: invalid JSON' },
      });
      return;
    }
    if (!request || typeof request !== 'object' || Array.isArray(request)
        || request.jsonrpc !== '2.0' || typeof request.method !== 'string'
        || (request.id !== undefined && request.id !== null && !['string', 'number'].includes(typeof request.id))) {
      // Echo a usable id so a client waiting on it gets an answer instead of hanging.
      const echoed = request && typeof request === 'object' && !Array.isArray(request)
        && ['string', 'number'].includes(typeof request.id) ? request.id : null;
      sendResponse({ jsonrpc: '2.0', id: echoed, error: { code: -32600, message: 'Invalid Request' } });
      return;
    }
    const { id } = request;
    if (id === undefined || id === null) {
      return;
    }
    const frameBytes = frameBuf.length;
    if (activeRequests >= maxConcurrent) {
      if (pendingQueue.length >= MAX_QUEUED_REQUESTS || queuedBytes + frameBytes > MAX_QUEUED_BYTES) {
        sendResponse({
          jsonrpc: '2.0',
          id,
          error: { code: -32001, message: 'SERVER_BUSY: MCP request queue limit exceeded' },
        });
        return;
      }
      pendingQueue.push({ request, frameBytes });
      queuedBytes += frameBytes;
      return;
    }
    void dispatchRequest(request);
  };

  let frameChunks = [];
  let frameBytes = 0;
  let discardingOversized = false;

  inputStream.on('data', (rawChunk) => {
    if (shuttingDown) return;
    let buf = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk);
    while (buf.length > 0) {
      const nlIndex = buf.indexOf(0x0a);
      if (nlIndex === -1) {
        if (discardingOversized) return;
        if (frameBytes + buf.length > MAX_MCP_LINE_BYTES) {
          frameChunks = [];
          frameBytes = 0;
          discardingOversized = true;
          sendResponse({
            jsonrpc: '2.0',
            id: null,
            error: { code: -32600, message: `REQUEST_TOO_LARGE: JSON-RPC payload exceeds ${MAX_MCP_LINE_BYTES} bytes` },
          });
          return;
        }
        frameChunks.push(buf);
        frameBytes += buf.length;
        return;
      }
      const segment = buf.subarray(0, nlIndex);
      buf = buf.subarray(nlIndex + 1);
      if (discardingOversized) {
        discardingOversized = false;
        continue;
      }
      if (frameBytes + segment.length > MAX_MCP_LINE_BYTES) {
        frameChunks = [];
        frameBytes = 0;
        sendResponse({
          jsonrpc: '2.0',
          id: null,
          error: { code: -32600, message: `REQUEST_TOO_LARGE: JSON-RPC payload exceeds ${MAX_MCP_LINE_BYTES} bytes` },
        });
        continue;
      }
      const complete = frameChunks.length === 0 ? segment : Buffer.concat([...frameChunks, segment]);
      frameChunks = [];
      frameBytes = 0;
      handleFrame(complete);
    }
  });
  const onInputEnd = () => {
    if (!shuttingDown && !discardingOversized && frameBytes > 0) {
      handleFrame(Buffer.concat(frameChunks, frameBytes));
    }
    frameChunks = [];
    frameBytes = 0;
    return shutdown();
  };
  inputStream.once('end', onInputEnd);
  inputStream.once('close', onInputEnd);
  inputStream.resume?.();

  return { close: shutdown };
}

function trustedLaunchCapabilities() {
  const repositories = (argumentValue('--github-repositories') || '').split(',').filter(Boolean);
  const enabled = new Set((argumentValue('--capabilities') || '').split(',').filter(Boolean));
  for (const item of enabled) if (!['browser', 'document'].includes(item)) throw new Error('UNKNOWN_OPTIONAL_CAPABILITY');
  const capabilities = {};
  if (repositories.length) {
    capabilities.github = { allowedRepositories: repositories };
    capabilities.githubExecutable = argumentValue('--github-gh-executable');
  }
  if (enabled.has('document')) capabilities.document = { enabled: true };
  const browserTimeoutArg = argumentValue('--browser-session-timeout-ms');
  let browserSessionTimeoutMs;
  if (browserTimeoutArg !== null) {
    browserSessionTimeoutMs = Number(browserTimeoutArg);
    if (!Number.isSafeInteger(browserSessionTimeoutMs) || browserSessionTimeoutMs < 300_000 || browserSessionTimeoutMs > 1_800_000) {
      throw new TypeError('--browser-session-timeout-ms must be an integer between 300000 and 1800000');
    }
  }
  if (enabled.has('browser')) capabilities.browser = { enabled: true,
    allowedOrigins: (argumentValue('--browser-origins') || '').split(',').filter(Boolean),
    allowEvaluation: process.argv.includes('--browser-evaluation'),
    uploadRoot: argumentValue('--browser-upload-root'), exportRoot: argumentValue('--browser-export-root'),
    inspectRpc: process.argv.includes('--browser-inspect-rpc'),
    allowDownloads: process.argv.includes('--browser-downloads'),
    captureEvidence: process.argv.includes('--browser-capture-evidence'),
    sourceMapRoot: argumentValue('--browser-source-map-root'),
    ...(browserSessionTimeoutMs !== undefined ? { sessionTimeoutMs: browserSessionTimeoutMs } : {}) };
  return capabilities;
}

function argumentValue(flag) {
  const index = process.argv.indexOf(flag);
  return index >= 0 && index + 1 < process.argv.length ? process.argv[index + 1] : null;
}

async function main() {
  const trustedCapabilities = trustedLaunchCapabilities();
  const timeoutArg = argumentValue('--host-timeout-ms');
  const hostTimeoutMs = timeoutArg === null ? undefined : Number(timeoutArg);
  if (hostTimeoutMs !== undefined && (!Number.isSafeInteger(hostTimeoutMs) || hostTimeoutMs < 1 || hostTimeoutMs > 60_000)) {
    throw new TypeError('--host-timeout-ms must be an integer between 1 and 60000');
  }
  if (trustedCapabilities.githubExecutable) {
    const { createGhRequest } = await import('./afyx-native-github.mjs');
    trustedCapabilities.github.request = createGhRequest({ executable: trustedCapabilities.githubExecutable,
      projectRoot: resolve(argumentValue('--project-root') || process.cwd()) });
    trustedCapabilities.github.authMode = 'HOST_GH_SESSION';
    delete trustedCapabilities.githubExecutable;
  }

  if (process.argv.includes('--mcp') || (process.argv.includes('serve') && process.argv.includes('--mcp'))) {
    const installRoot = argumentValue('--install-root');
    const projectRoot = argumentValue('--project-root');
    const provider = argumentValue('--provider') || 'antigravity';
    const authorizedIds = new Set((argumentValue('--authorize') ?? '').split(',').filter(Boolean));
    const authorizations = Object.fromEntries([...authorizedIds].map((id) => [id, true]));
    serveHostMcpBridge({
      hostTimeoutMs,
      trustedCapabilities,
      installRoot,
      projectRoot,
      provider,
      authorizations,
      providerPermissions: authorizations,
    });
    return;
  }

  const installRoot = argumentValue('--install-root') || process.env.AFYX_INSTALL_ROOT;
  const projectRoot = argumentValue('--project-root') || process.cwd();
  const provider = argumentValue('--provider') || 'antigravity';
  const taskArg = argumentValue('--task');
  const taskFile = argumentValue('--task-file');
  const authorizedIds = new Set((argumentValue('--authorize') ?? '').split(',').filter(Boolean));

  let task = null;
  if (taskArg) {
    task = JSON.parse(taskArg);
  } else if (taskFile) {
    // JSON.parse refuses the byte order mark that Windows PowerShell 5.1 writes.
    task = JSON.parse(readFileSync(taskFile === '-' ? 0 : resolve(taskFile), 'utf8').replace(/^\uFEFF/, ''));
  } else {
    throw new Error('Either --task <json> or --task-file <file> is required');
  }

  const authorizations = Object.fromEntries([...authorizedIds].map((id) => [id, true]));
  const result = await invokeHostWorkflow({
    hostTimeoutMs,
    trustedCapabilities,
    installRoot,
    projectRoot,
    task,
    provider,
    authorizations,
    detail: argumentValue('--detail') ?? undefined,
  });

  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  if (result.status === 'FAILED' || result.status === 'BLOCKED') {
    process.exitCode = 2;
  }
}

function isMainModule() {
  if (!process.argv[1]) return false;
  try { return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(resolve(process.argv[1])); }
  catch { return false; }
}

if (isMainModule()) {
  main().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
