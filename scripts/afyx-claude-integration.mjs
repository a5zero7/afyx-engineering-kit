/** Consent-safe Claude Code MCP registration through the native `claude mcp` CLI. */
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, extname, isAbsolute, relative, resolve } from 'node:path';
import { homedir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { detectClaudeHost } from './afyx-provider-inventory.mjs';
import { probeMcp } from './afyx-mcp-integration.mjs';
import { isAfyxServerEntry } from './afyx-provider-integration.mjs';
import {
  createConfigurationBackup,
  updateKnownState,
  rollbackConfiguration,
} from './afyx-provider-backup.mjs';

const MAX_DIAGNOSTIC = 2_000;

function serverName(options) {
  return options.server || 'afyx_graph';
}

function launchArgs(options) {
  if (Array.isArray(options.args)) return options.args.map(String);
  if (options.mode === 'workflow') {
    const args = [
      canonicalPath(options.entry), 'serve', '--mcp',
      '--install-root', canonicalPath(options.installRoot),
    ];
    if (options.scope === 'workspace' && options.workspaceRoot) {
      args.push('--project-root', canonicalPath(options.workspaceRoot));
    }
    args.push(
      '--provider', 'claude',
      '--authorize', options.authorize || 'afyx-graph,afyx-context',
    );
    return args;
  }
  return [canonicalPath(options.entry), 'serve', '--mcp'];
}

function expectedTool(options) {
  return options.tool || (options.mode === 'workflow' ? 'afyx_workflow' : 'afyx_graph_explore');
}

function same(left, right) {
  return JSON.stringify(left) === JSON.stringify(right);
}

function canonicalPath(value) {
  const absolute = resolve(String(value || ''));
  return existsSync(absolute) ? realpathSync.native(absolute) : absolute;
}

function normalizedPath(value) {
  const absolute = canonicalPath(value);
  return process.platform === 'win32' ? absolute.toLowerCase() : absolute;
}

function entryEquivalent(actual, expected) {
  return actual && typeof actual === 'object' && !Array.isArray(actual)
    && (actual.type === undefined || actual.type === 'stdio')
    && typeof actual.command === 'string'
    && normalizedPath(actual.command) === normalizedPath(expected.command)
    && Array.isArray(actual.args) && actual.args.length === expected.args.length
    && actual.args.every((value, index) => typeof value === 'string'
      && (isAbsolute(expected.args[index])
        ? isAbsolute(value) && normalizedPath(value) === normalizedPath(expected.args[index])
        : value === expected.args[index]));
}

function inside(base, candidate) {
  const rel = relative(resolve(base), resolve(candidate));
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

function assertSafePath(base, candidate) {
  if (!inside(base, candidate)) throw new Error(`PROVIDER_PATH_OUTSIDE_SCOPE: ${candidate}`);
  const boundary = resolve(base);
  let cursor = resolve(candidate);
  for (;;) {
    if (existsSync(cursor) && lstatSync(cursor).isSymbolicLink()) {
      throw new Error(`PROVIDER_PATH_REPARSE_BLOCKED: ${cursor}`);
    }
    if (cursor === boundary) break;
    const parent = dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }
}

function parseObject(file) {
  if (!existsSync(file)) return {};
  let value;
  try {
    value = JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    throw new Error(`PROVIDER_INVALID_JSON: ${file}: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!value || Array.isArray(value) || typeof value !== 'object') {
    throw new Error(`PROVIDER_INVALID_JSON_ROOT: ${file}`);
  }
  return value;
}

function atomicJson(file, value) {
  mkdirSync(dirname(file), { recursive: true });
  const temporary = `${file}.afyx-tmp-${process.pid}-${Date.now()}`;
  try {
    writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, { encoding: 'utf8', flag: 'wx' });
    renameSync(temporary, file);
  } finally {
    rmSync(temporary, { force: true });
  }
}

function snapshot(file) {
  return existsSync(file) ? readFileSync(file) : null;
}

function sameBytes(left, right) {
  if (left === null || right === null) return left === right;
  return left.equals(right);
}

function restore(file, bytes) {
  if (bytes === null) rmSync(file, { force: true });
  else {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, bytes);
  }
}

function restoreGuarded(file, before, lastKnown) {
  if (!sameBytes(snapshot(file), lastKnown)) return false;
  restore(file, before);
  return sameBytes(snapshot(file), before);
}

function workspaceLaunch(options) {
  if (options.scope !== 'workspace' || !options.portableWorkspace || Array.isArray(options.args)) return null;
  const actual = launchArgs(options);
  if (options.mode === 'workflow') {
    const installation = canonicalPath(options.installRoot);
    const suffix = '/current/afyx-host-bridge.mjs';
    const normalized = actual[0].replaceAll('\\', '/');
    if (!normalized.endsWith(suffix)) throw new Error('Unexpected portable Claude host bridge entry');
    const args = ['${AFYX_HOST_BRIDGE_RUNTIME_ROOT}' + suffix, 'serve', '--mcp',
      '--install-root', '${AFYX_INSTALL_ROOT}', '--project-root', '.', ...actual.slice(7)];
    return { args, environment: { AFYX_INSTALL_ROOT: installation, AFYX_HOST_BRIDGE_RUNTIME_ROOT: normalized.slice(0, -suffix.length) },
      expanded: [actual[0], ...args.slice(1).map(value => value === '${AFYX_INSTALL_ROOT}' ? installation : value)] };
  }
  const suffix = '/current/lib/dist/bin/afyx-graph.js';
  const normalized = actual[0].replaceAll('\\', '/');
  if (!normalized.endsWith(suffix)) throw new Error('Unexpected portable Claude Graph entry');
  return { args: ['${AFYX_GRAPH_RUNTIME_ROOT}' + suffix, 'serve', '--mcp'], expanded: actual,
    environment: { AFYX_GRAPH_RUNTIME_ROOT: normalized.slice(0, -suffix.length) } };
}

function expectedEntry(options) {
  const portable = workspaceLaunch(options);
  if (portable) return { type: 'stdio', command: 'node', args: portable.args };
  return {
    type: 'stdio',
    command: canonicalPath(options.node),
    args: launchArgs(options),
  };
}

function claudePaths(options) {
  const scope = options.scope || 'global';
  const configured = options.claudeConfigDir ?? process.env.CLAUDE_CONFIG_DIR;
  if (configured !== undefined && (!String(configured).trim() || !isAbsolute(String(configured)))) {
    throw new Error('PROVIDER_CLAUDE_CONFIG_DIR_MUST_BE_ABSOLUTE');
  }
  const overridden = configured !== undefined;
  const configDir = overridden ? resolve(String(configured)) : resolve(homedir(), '.claude');
  const stateConfig = overridden
    ? resolve(configDir, '.claude.json')
    : resolve(homedir(), '.claude.json');
  const workspace = resolve(options.workspaceRoot);
  if (scope === 'workspace') {
    return {
      base: workspace,
      config: resolve(workspace, '.mcp.json'),
      ownership: resolve(workspace, '.claude', '.afyx-provider-ownership.json'),
      nativeScope: 'project',
      configDir,
      configDirOverridden: overridden,
      stateConfig,
      workspace,
    };
  }
  if (scope !== 'global') throw new Error(`PROVIDER_SCOPE_UNSUPPORTED: ${scope}`);
  return {
    base: overridden ? configDir : resolve(homedir()),
    config: stateConfig,
    ownership: resolve(configDir, '.afyx-provider-ownership.json'),
    nativeScope: 'user',
    configDir,
    configDirOverridden: overridden,
    stateConfig,
    workspace,
  };
}

function mcpServers(document, file) {
  if (document.mcpServers !== undefined && (!document.mcpServers || Array.isArray(document.mcpServers) || typeof document.mcpServers !== 'object')) {
    throw new Error(`PROVIDER_INVALID_MCP_SERVERS: ${file}`);
  }
  return document.mcpServers || {};
}

function localEntry(stateDocument, stateConfig, workspace, server) {
  if (stateDocument.projects === undefined) return null;
  if (!stateDocument.projects || Array.isArray(stateDocument.projects) || typeof stateDocument.projects !== 'object') {
    throw new Error(`PROVIDER_INVALID_PROJECTS: ${stateConfig}`);
  }
  for (const [projectPath, project] of Object.entries(stateDocument.projects)) {
    if (normalizedPath(projectPath) !== normalizedPath(workspace)) continue;
    if (!project || Array.isArray(project) || typeof project !== 'object') {
      throw new Error(`PROVIDER_INVALID_PROJECT_ENTRY: ${stateConfig}`);
    }
    return mcpServers(project, stateConfig)[server] ?? null;
  }
  return null;
}

export function inspectClaude(options) {
  const server = serverName(options);
  const paths = claudePaths(options);
  assertSafePath(paths.base, paths.config);
  assertSafePath(paths.base, paths.ownership);
  assertSafePath(paths.configDirOverridden ? paths.configDir : resolve(homedir()), paths.stateConfig);
  const document = parseObject(paths.config);
  const stateDocument = paths.stateConfig === paths.config ? document : parseObject(paths.stateConfig);
  const projectConfig = resolve(paths.workspace, '.mcp.json');
  const projectDocument = projectConfig === paths.config ? document : parseObject(projectConfig);
  const targetServers = mcpServers(document, paths.config);
  const user = mcpServers(stateDocument, paths.stateConfig)[server] ?? null;
  const project = mcpServers(projectDocument, projectConfig)[server] ?? null;
  const local = localEntry(stateDocument, paths.stateConfig, paths.workspace, server);
  const effective = local ? { scope: 'local', entry: local }
    : project ? { scope: 'project', entry: project }
      : user ? { scope: 'user', entry: user } : null;
  const precedence = { local: 0, project: 1, user: 2 };
  const higherPrecedence = effective !== null
    && precedence[effective.scope] < precedence[paths.nativeScope];
  const marker = parseObject(paths.ownership);
  const actual = targetServers[server] ?? null;
  const expected = expectedEntry(options);
  const claim = marker.entries?.[server] ?? null;
  const claimValid = claim?.provider === 'claude'
    && claim.scope === paths.nativeScope
    && ((paths.nativeScope === 'project' && claim.configPath === '.mcp.json')
      || (typeof claim.configPath === 'string' && isAbsolute(claim.configPath) && resolve(claim.configPath) === paths.config));
  let state = 'MCP_NOT_CONFIGURED';
  let owned = false;
  if (actual) {
    const isAfyx = isAfyxServerEntry(server, actual);
    const claimed = claimValid && same(claim.entry, actual);
    if (entryEquivalent(actual, expected)) {
      state = claimed ? 'MCP_CONFIGURED' : 'MCP_CONFIGURED_UNOWNED';
      owned = claimed;
    } else if (claimed || isAfyx) {
      state = 'MCP_STALE_OWNED';
      owned = true;
    } else {
      state = 'MCP_BLOCKED';
    }
  }
  return {
    paths, document, stateDocument, projectDocument, marker, actual, expected,
    claim, claimValid, state, owned, effective, higherPrecedence, server,
  };
}

function planForClaude(options, inspection) {
  const action = options.uninstall
    ? (inspection.state === 'MCP_NOT_CONFIGURED' ? (inspection.claimValid ? 'REMOVE_MARKER' : 'NONE') : inspection.owned ? 'REMOVE' : 'PRESERVE_FOREIGN')
    : (inspection.state === 'MCP_NOT_CONFIGURED' ? 'CREATE' : inspection.state === 'MCP_STALE_OWNED' ? 'UPDATE' : 'NONE');
  return {
    provider: 'claude',
    scope: options.scope,
    nativeScope: inspection.paths.nativeScope,
    configPath: inspection.paths.config,
    ownershipPath: inspection.paths.ownership,
    state: inspection.state,
    effectiveScope: inspection.effective?.scope ?? null,
    action,
  };
}

const cmdMetaCharacters = /([()\][%!^"`<>&|;, *?])/g;

function escapeCmdCommand(value) {
  return String(value).replace(cmdMetaCharacters, '^$1');
}

function escapeCmdArgument(value) {
  let escaped = String(value)
    .replace(/(?=(\\+?)?)\1"/g, '$1$1\\"')
    .replace(/(?=(\\+?)?)\1$/, '$1$1');
  escaped = `"${escaped}"`.replace(cmdMetaCharacters, '^$1');
  return escaped.replace(cmdMetaCharacters, '^$1');
}

export function shouldUseClaudeCli(options) {
  if (options.claude !== undefined && options.claude !== null && String(options.claude).trim() !== '') {
    return true;
  }
  return false;
}

/** Whether the workspace `.mcp.json` already holds a portable `${AFYX_*}` entry for this server. */
function portableEntryPresent(options) {
  if (options.scope !== 'workspace' || !options.workspaceRoot) return false;
  try {
    const entry = mcpServers(parseObject(resolve(options.workspaceRoot, '.mcp.json')), '.mcp.json')[serverName(options)];
    return Array.isArray(entry?.args) && typeof entry.args[0] === 'string' && entry.args[0].startsWith('${AFYX_');
  } catch {
    return false;
  }
}

/** Portable placeholders that the real Claude session environment does not define. */
function missingPortableEnvironment(options) {
  const portable = workspaceLaunch(options);
  if (!portable) return [];
  return Object.entries(portable.environment)
    .filter(([name]) => !String(process.env[name] ?? '').trim())
    .map(([name, value]) => `${name}=${value}`);
}

// `injectPortableEnvironment` is used only to register or remove entries. Verification
// runs with the caller's real environment, exactly as a Claude session would see it.
function claudeRun(options, args, { injectPortableEnvironment = true } = {}) {
  const claude = options.claude;
  const paths = claudePaths(options);
  const isWindowsCmd = process.platform === 'win32' && extname(claude).toLowerCase() === '.cmd';
  const command = isWindowsCmd ? (process.env.ComSpec || process.env.COMSPEC || 'cmd.exe') : claude;
  const commandArgs = isWindowsCmd
    ? ['/d', '/s', '/c', `"${[escapeCmdCommand(claude), ...args.map(escapeCmdArgument)].join(' ')}"`]
    : args;
  const configuredTimeout = Number(options.providerTimeoutMs);
  const timeout = Number.isSafeInteger(configuredTimeout) && configuredTimeout > 0
    ? Math.min(configuredTimeout, 60_000) : 15_000;
  const env = { ...process.env, ...(injectPortableEnvironment ? workspaceLaunch(options)?.environment : undefined) };
  if (paths.configDirOverridden) env.CLAUDE_CONFIG_DIR = paths.configDir;
  else delete env.CLAUDE_CONFIG_DIR;
  return spawnSync(command, commandArgs, {
    cwd: resolve(options.workspaceRoot),
    encoding: 'utf8',
    env,
    timeout,
    maxBuffer: 1024 * 1024,
    windowsHide: true,
    windowsVerbatimArguments: isWindowsCmd,
  });
}

function diagnostic(result) {
  return String(result.stderr || result.stdout || result.error?.message || '').trim().slice(0, MAX_DIAGNOSTIC);
}

function requireClaudeSuccess(result, action) {
  if (result.error?.code === 'ETIMEDOUT' || result.signal === 'SIGTERM') {
    throw new Error(`${action} timed out within the bounded provider execution window.`);
  }
  if (result.error || result.status === null) {
    throw new Error(`${action} could not launch Claude Code CLI: ${diagnostic(result) || 'unknown launch failure'}`);
  }
  if (result.status !== 0) {
    throw new Error(`${action} failed with exit code ${result.status}: ${diagnostic(result) || 'no diagnostic output'}`);
  }
}

export function parseClaudeMcpGet(stdout, name) {
  const body = String(stdout ?? '').trim().replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '');
  if (body.startsWith('{')) {
    try {
      const value = JSON.parse(body);
      if (value.name !== name || typeof value.scope !== 'string' || !value.entry
          || typeof value.entry !== 'object' || Array.isArray(value.entry)) return null;
      return { name, scope: value.scope, connected: value.connected !== false, entry: value.entry };
    } catch { return null; }
  }
  const [header, ...lines] = body.split(/\r?\n/);
  if (header.trim() !== name + ':') return null;
  const fields = new Map();
  for (const line of lines) {
    const match = /^\s+(Scope|Status|Type|Command|Args):[ \t]*(.*)$/.exec(line);
    if (!match) continue;
    if (fields.has(match[1])) return null;
    fields.set(match[1], match[2]);
  }
  if (!['Scope', 'Status', 'Command', 'Args'].every(key => fields.has(key))) return null;
  const scopeText = fields.get('Scope');
  const scope = /^User config\b/i.test(scopeText) ? 'user'
    : /^Project config\b/i.test(scopeText) ? 'project'
      : /^Local config\b/i.test(scopeText) ? 'local' : null;
  // Status glyphs vary by terminal and platform (✔, ✔️, ✓, √); the word decides.
  const status = fields.get('Status').trim();
  const negative = /\b(?:fail(?:ed|ure)?|error|disconnected|not connected|needs?)\b/i.test(status);
  const pending = !negative && /\b(?:pending|approval)\b/i.test(status);
  const trustRequired = !negative && !pending && /\b(?:not checked|folder not trusted|untrusted)\b/i.test(status);
  const connected = !negative && !pending && !trustRequired && /(?:^|[\s✓✔√️])connected\s*$/i.test(status);
  return { name, scope, connected, pending, trustRequired, type: fields.get('Type'),
    command: fields.get('Command'), argsText: fields.get('Args') };
}

function withoutAfyxServer(document, server) {
  const copy = JSON.parse(JSON.stringify(document));
  if (copy.mcpServers) {
    delete copy.mcpServers[server];
    if (Object.keys(copy.mcpServers).length === 0) delete copy.mcpServers;
  }
  return copy;
}

// The first Claude Code command in a new configuration also writes the host's own bookkeeping (start time,
// machine id, migration version). New top-level keys are therefore accepted; every value that was already there,
// and the complete list of other MCP servers, must be unchanged.
export function changedUnrelatedKeys(beforeDocument, afterDocument, server) {
  const before = withoutAfyxServer(beforeDocument, server);
  const after = withoutAfyxServer(afterDocument, server);
  return [...new Set([...Object.keys(before), 'mcpServers'])].filter((key) => !same(after[key] ?? null, before[key] ?? null));
}

function assertUnrelatedPreserved(before, after, server, action) {
  const changed = changedUnrelatedKeys(before, after, server);
  if (changed.length) {
    throw new Error(`Claude Code configuration mutation changed unrelated configuration during ${action}. Changed: ${changed.slice(0, 5).join(', ')}. Start Claude Code once so it can finish its own updates, then try again.`);
  }
}

function writeClaim(inspection) {
  inspection.marker.schemaVersion = 1;
  inspection.marker.entries ||= {};
  inspection.marker.entries[inspection.server] = {
    provider: 'claude',
    scope: inspection.paths.nativeScope,
    configPath: inspection.paths.nativeScope === 'project' ? '.mcp.json' : inspection.paths.config,
    entry: inspection.expected,
  };
  atomicJson(inspection.paths.ownership, inspection.marker);
}

function removeClaim(inspection) {
  if (inspection.marker.entries) {
    delete inspection.marker.entries[inspection.server];
    if (Object.keys(inspection.marker.entries).length === 0) delete inspection.marker.entries;
  }
  if (inspection.marker.entries) atomicJson(inspection.paths.ownership, inspection.marker);
  else rmSync(inspection.paths.ownership, { force: true });
}

async function verifyClaude(options, inspection, result) {
  if (inspection.higherPrecedence) {
    return { ...result, status: 'BLOCKED', reason: 'HIGHER_PRECEDENCE_ENTRY', detail: `Claude Code ${inspection.effective.scope}-scope entry overrides the managed ${inspection.paths.nativeScope}-scope entry.` };
  }
  if (!inspection.actual || !entryEquivalent(inspection.actual, inspection.expected)
      || inspection.effective?.scope !== inspection.paths.nativeScope
      || !entryEquivalent(inspection.effective?.entry, inspection.expected)) {
    return { ...result, status: 'BLOCKED', reason: 'MCP_CONFIGURATION_MISMATCH', detail: 'The effective Claude Code MCP entry does not match the approved Afyx Graph runtime and scope.' };
  }
  // A portable `.mcp.json` only works when each Claude session defines these variables.
  const missingEnvironment = missingPortableEnvironment(options);
  const environmentRequired = () => ({
    ...result,
    status: 'CONFIGURED_ACTION_REQUIRED',
    reason: 'ENV_REQUIRED',
    detail: `Portable workspace MCP entry needs these variables in every Claude session environment: ${missingEnvironment.join(', ')}. `
      + 'Set them persistently (user environment or shell profile), then restart the Claude host.',
  });
  if (shouldUseClaudeCli(options)) {
    const native = claudeRun(options, ['mcp', 'get', inspection.server], { injectPortableEnvironment: false });
    try {
      requireClaudeSuccess(native, 'Claude Code MCP verification');
    } catch (error) {
      if (missingEnvironment.length) return environmentRequired();
      return { ...result, status: 'BLOCKED', reason: 'CLAUDE_RUNTIME_UNVERIFIED', detail: error instanceof Error ? error.message : String(error) };
    }
    const reported = parseClaudeMcpGet(native.stdout, inspection.server);
    if (!reported) {
      if (missingEnvironment.length) return environmentRequired();
      return { ...result, status: 'UNVERIFIED', reason: 'CLAUDE_EFFECTIVE_ENTRY_UNPROVEN', detail: 'Claude Code CLI succeeded but did not provide recognizable effective-entry identity evidence.' };
    }
    if (reported.pending) {
      return {
        ...result,
        status: 'CONFIGURED_ACTION_REQUIRED',
        reason: 'APPROVAL_REQUIRED',
        detail: 'The project .mcp.json server is configured and awaits per-project approval. Approve it when Claude Code prompts, or through /mcp.',
      };
    }
    if (reported.trustRequired) {
      const probe = await probeMcp(resolve(options.node), resolve(options.entry), {
        args: launchArgs(options), tool: expectedTool(options),
      });
      if (!probe.ok) return { ...result, status: 'BLOCKED', reason: 'MCP_HANDSHAKE_FAILED', detail: probe.detail };
      if (missingEnvironment.length) return environmentRequired();
      return {
        ...result,
        status: 'CONFIGURED_ACTION_REQUIRED',
        reason: 'WORKSPACE_TRUST_REQUIRED',
        detail: `${probe.detail} Claude Code CLI did not check MCP status because the workspace folder is not trusted yet; approve workspace trust in Claude Code / IDE.`,
      };
    }
    if (!reported.connected) {
      if (missingEnvironment.length) return environmentRequired();
      return { ...result, status: 'BLOCKED', reason: 'CLAUDE_NOT_CONNECTED', detail: 'Claude Code CLI did not report the approved server as connected.' };
    }
    const portable = workspaceLaunch(options);
    const effective = portable ? { ...inspection.expected, args: portable.expanded } : null;
    const candidateEntries = [inspection.expected, effective].filter(Boolean);
    const matches = candidateEntries.some(candidate => reported.entry ? entryEquivalent(reported.entry, candidate)
      : (reported.type === undefined || reported.type === 'stdio')
        && reported.command === candidate.command && reported.argsText === candidate.args.join(' '));
    if (reported.scope !== inspection.paths.nativeScope || !matches) {
      return { ...result, status: 'BLOCKED', reason: 'CLAUDE_EFFECTIVE_ENTRY_MISMATCH', detail: 'Claude Code CLI reported an effective entry that differs from the approved scope or runtime.' };
    }
  }
  const probe = await probeMcp(resolve(options.node), resolve(options.entry), {
    args: launchArgs(options), tool: expectedTool(options),
  });
  if (!probe.ok) return { ...result, status: 'BLOCKED', reason: 'MCP_HANDSHAKE_FAILED', detail: probe.detail };
  if (shouldUseClaudeCli(options)) {
    return { ...result, status: 'READY', detail: `${probe.detail} Claude Code CLI confirmed the configured server.` };
  }
  // Without a CLI, the handshake proves the runtime, not that sessions can expand placeholders.
  if (missingEnvironment.length) return environmentRequired();
  return { ...result, status: 'READY', detail: `${probe.detail} Extension-only MCP configuration verified; server verified via handshake (extension session connects on next IDE start).` };
}

export async function integrateClaude(options) {
  // PowerShell may resolve `claude` to npm's claude.ps1 shim, which Node cannot spawn.
  // Use the sibling .exe/.cmd launcher when present; otherwise fall back as if no CLI.
  if (shouldUseClaudeCli(options) && extname(String(options.claude)).toLowerCase() === '.ps1') {
    const stem = String(options.claude).slice(0, -4);
    const sibling = ['.exe', '.cmd'].map(extension => stem + extension).find(path => existsSync(path));
    options = { ...options, claude: sibling };
  }
  const extensionHost = options.extensionOnly || options.claudeExtension;
  if (!shouldUseClaudeCli(options) && extensionHost) {
    const bundledCliPath = detectClaudeHost().bundledCliPath;
    if (bundledCliPath) options = { ...options, claude: bundledCliPath };
  }
  // Portable placeholders are an explicit install choice. Read-only operations recognize
  // an existing portable entry instead of requiring the caller to repeat the flag.
  if (options.scope === 'workspace' && !options.portableWorkspace && !options.apply && !options.uninstall
      && portableEntryPresent(options)) {
    options = { ...options, portableWorkspace: true };
  }
  const directFallback = extensionHost && !shouldUseClaudeCli(options);
  const warnFallback = () => {
    if (directFallback) console.warn('Claude Code CLI unavailable. Close active Claude Code sessions before using direct configuration updates.');
  };
  let inspection;
  try {
    inspection = inspectClaude(options);
  } catch (error) {
    return { provider: 'claude', status: 'BLOCKED', changed: false, reason: 'INSPECTION_FAILED', detail: error instanceof Error ? error.message : String(error) };
  }
  const plan = planForClaude(options, inspection);
  const result = { ...plan, status: 'DETECTED', changed: false, reason: '', detail: '' };
  if (inspection.state === 'MCP_BLOCKED') {
    return { ...result, status: 'BLOCKED', reason: 'FOREIGN_ENTRY', detail: 'Existing unowned afyx_graph entry was preserved.' };
  }
  if (inspection.higherPrecedence && !options.uninstall) {
    return { ...result, status: 'BLOCKED', reason: 'HIGHER_PRECEDENCE_ENTRY', detail: `Claude Code ${inspection.effective.scope}-scope entry overrides the managed ${inspection.paths.nativeScope}-scope entry; no mutation was attempted.` };
  }
  if (options.operation === 'inspect') return { ...result, detail: 'Claude Code configuration was inspected without mutation.' };
  if (options.operation === 'verify') return verifyClaude(options, inspection, result);
  if (!options.apply && !options.uninstall) {
    return {
      ...result,
      status: ['MCP_CONFIGURED', 'MCP_CONFIGURED_UNOWNED'].includes(inspection.state) ? 'CONFIGURED' : 'DETECTED',
      detail: inspection.state === 'MCP_CONFIGURED' || inspection.state === 'MCP_CONFIGURED_UNOWNED'
        ? 'Claude Code configuration already matches; no runtime process was started during planning.'
        : 'Claude Code configuration change is planned but not consented.',
    };
  }
  if (options.uninstall) {
    if (inspection.state === 'MCP_NOT_CONFIGURED' && !inspection.claimValid) {
      return { ...result, status: 'UNAVAILABLE', detail: 'No Claude Code provider entry is configured.' };
    }
    if (inspection.actual && !inspection.owned) {
      return { ...result, status: 'BLOCKED', reason: 'UNOWNED_ENTRY', detail: 'Matching but unowned entry was preserved.' };
    }
    if (!options.apply) return { ...result, status: 'CONFIGURED', detail: 'Removal is planned but not consented.' };
    const backup = createConfigurationBackup({
      provider: 'claude',
      configPath: inspection.paths.config,
      operation: 'claude-mcp-remove',
    });
    const markerBefore = snapshot(inspection.paths.ownership);
    let markerKnown = markerBefore;
    try {
      if (inspection.actual) {
        if (shouldUseClaudeCli(options)) {
          requireClaudeSuccess(
            claudeRun(options, ['mcp', 'remove', inspection.server, '--scope', inspection.paths.nativeScope]),
            'Claude Code MCP removal',
          );
          updateKnownState(backup);
        } else {
          warnFallback();
          const doc = parseObject(inspection.paths.config);
          if (doc.mcpServers && doc.mcpServers[inspection.server]) {
            delete doc.mcpServers[inspection.server];
            if (Object.keys(doc.mcpServers).length === 0) delete doc.mcpServers;
            atomicJson(inspection.paths.config, doc);
          }
          updateKnownState(backup);
        }
      }
      removeClaim(inspection);
      markerKnown = snapshot(inspection.paths.ownership);
      const after = inspectClaude(options);
      if (after.actual) throw new Error('Claude Code provider removal read-back failed.');
      assertUnrelatedPreserved(inspection.document, after.document, inspection.server, 'removal');
      if (after.effective) {
        return { ...result, status: 'BLOCKED', changed: true, reason: 'EFFECTIVE_ENTRY_REMAINS', detail: `Owned ${inspection.paths.nativeScope}-scope entry was removed, but a ${after.effective.scope}-scope entry with the same name remains effective.` };
      }
      return { ...result, status: 'UNAVAILABLE', changed: true, detail: 'Owned Claude Code entry removed; unrelated configuration preserved.' };
    } catch (error) {
      const rollback = rollbackConfiguration(backup, { reason: error instanceof Error ? error.message : String(error) });
      const markerRestored = restoreGuarded(inspection.paths.ownership, markerBefore, markerKnown);
      const restored = rollback.restored && markerRestored;
      return {
        ...result,
        status: 'BLOCKED',
        changed: !restored,
        reason: rollback.conflict ? 'CONCURRENT_MODIFICATION_DETECTED' : (restored ? 'ROLLBACK_COMPLETED' : 'ROLLBACK_INCOMPLETE'),
        detail: `${error instanceof Error ? error.message : String(error)}${restored ? ' (configuration restored safely)' : (rollback.conflict ? '; ' + rollback.reason : '; rollback was incomplete')}`,
      };
    }
  }
  if (!existsSync(options.node) || !existsSync(options.entry)) {
    return { ...result, status: 'BLOCKED', reason: 'MCP_RUNTIME_UNAVAILABLE', detail: 'Absolute Node.js or MCP entry is unavailable.' };
  }
  const probe = await probeMcp(resolve(options.node), resolve(options.entry), {
    args: launchArgs(options), tool: expectedTool(options),
  });
  if (!probe.ok) return { ...result, status: 'BLOCKED', reason: 'MCP_HANDSHAKE_FAILED', detail: probe.detail };
  if (['MCP_NOT_CONFIGURED', 'MCP_STALE_OWNED'].includes(inspection.state)) {
    const backup = createConfigurationBackup({
      provider: 'claude',
      configPath: inspection.paths.config,
      operation: 'claude-mcp-register',
    });
    const markerBefore = snapshot(inspection.paths.ownership);
    let markerKnown = markerBefore;
    try {
      if (shouldUseClaudeCli(options)) {
        if (inspection.state === 'MCP_STALE_OWNED') {
          requireClaudeSuccess(
            claudeRun(options, ['mcp', 'remove', inspection.server, '--scope', inspection.paths.nativeScope]),
            'Claude Code stale MCP removal',
          );
          updateKnownState(backup);
        }
        requireClaudeSuccess(
          claudeRun(options, ['mcp', 'add-json', inspection.server, JSON.stringify(inspection.expected), '--scope', inspection.paths.nativeScope]),
          'Claude Code MCP registration',
        );
        updateKnownState(backup);
      } else {
        warnFallback();
        const doc = parseObject(inspection.paths.config);
        doc.mcpServers = mcpServers(doc, inspection.paths.config);
        doc.mcpServers[inspection.server] = inspection.expected;
        atomicJson(inspection.paths.config, doc);
        updateKnownState(backup);
      }
      writeClaim(inspection);
      markerKnown = snapshot(inspection.paths.ownership);
      const after = inspectClaude(options);
      if (after.state !== 'MCP_CONFIGURED' || !after.owned) throw new Error('Claude Code provider configuration read-back failed.');
      assertUnrelatedPreserved(inspection.document, after.document, inspection.server, 'registration');
      result.changed = true;
      inspection = after;
    } catch (error) {
      const rollback = rollbackConfiguration(backup, { reason: error instanceof Error ? error.message : String(error) });
      const markerRestored = restoreGuarded(inspection.paths.ownership, markerBefore, markerKnown);
      const restored = rollback.restored && markerRestored;
      return {
        ...result,
        status: 'BLOCKED',
        changed: !restored,
        reason: rollback.conflict ? 'CONCURRENT_MODIFICATION_DETECTED' : (restored ? 'ROLLBACK_COMPLETED' : 'ROLLBACK_INCOMPLETE'),
        detail: `${error instanceof Error ? error.message : String(error)}${restored ? ' (configuration restored safely)' : (rollback.conflict ? '; ' + rollback.reason : '; rollback was incomplete')}`,
      };
    }
  }
  return verifyClaude(options, inspection, result);
}
