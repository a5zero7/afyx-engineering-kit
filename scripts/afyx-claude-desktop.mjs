/** Claude Desktop configuration paths and owned MCP registration. */
import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { probeMcp } from './afyx-mcp-integration.mjs';
import { createConfigurationBackup, rollbackConfiguration, updateKnownState } from './afyx-provider-backup.mjs';

const provider = 'claude-desktop';
const configName = 'claude_desktop_config.json';
const providers = new Set(['afyx_graph', 'afyx_workflow']);

function safeFile(path) {
  let first = true;
  for (let current = path; ; current = dirname(current)) {
    try {
      const stat = lstatSync(current);
      if (stat.isSymbolicLink() || (first ? !stat.isFile() || stat.nlink !== 1 : !stat.isDirectory())) {
        throw new Error('Unsafe Claude Desktop configuration path');
      }
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    if (dirname(current) === current) return;
    first = false;
  }
}
function rooted(path) {
  if (!path || !isAbsolute(path)) throw new Error('Claude Desktop requires an absolute profile path');
  return resolve(path);
}

export function claudeDesktopConfig({ platform = process.platform, env = process.env,
  home = env.HOME || env.USERPROFILE || homedir() } = {}) {
  const base = rooted(home);
  if (platform === 'win32') {
    const roaming = rooted(env.APPDATA || join(base, 'AppData', 'Roaming'));
    const appdata = rooted(env.LOCALAPPDATA || join(base, 'AppData', 'Local'));
    const packages = join(appdata, 'Packages');
    const standard = join(roaming, 'Claude', configName);
    safeFile(standard);
    const candidates = [];
    if (existsSync(standard)) candidates.push(standard);
    safeFile(join(packages, configName));
    if (existsSync(packages)) {
      const names = readdirSync(packages).filter(name => /^(?:Claude(?:Desktop)?|Anthropic\.Claude(?:Desktop)?)_[a-z0-9]+$/i.test(name));
      if (names.length > 128) throw new Error('Too many Claude Desktop MSIX configuration candidates');
      for (const name of names) {
        const target = join(packages, name, 'LocalCache', 'Roaming', 'Claude', configName);
        safeFile(target);
        if (existsSync(target)) candidates.push(target);
      }
    }
    if (candidates.length > 1) throw new Error('Ambiguous Claude Desktop configuration: standard and/or MSIX files coexist');
    return candidates[0] ?? standard;
  }
  if (platform === 'darwin') {
    // macOS exposes these system directories through fixed aliases.
    const alias = ['/var', '/tmp'].find(path => base === path || base.startsWith(path + '/'));
    const resolvedBase = alias && realpathSync(alias) === '/private' + alias ? '/private' + base : base;
    return join(resolvedBase, 'Library', 'Application Support', 'Claude', configName);
  }
  return join(rooted(env.XDG_CONFIG_HOME || join(base, '.config')), 'Claude', configName);
}

function read(file) {
  safeFile(file);
  if (!existsSync(file)) return {};
  if (lstatSync(file).size > 1024 * 1024) throw new Error('Claude Desktop configuration exceeds 1 MiB');
  const document = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(file)));
  if (!document || typeof document !== 'object' || Array.isArray(document)) throw new Error('Invalid Claude Desktop JSON object');
  return document;
}

function jsonTable(value) {
  if (value === undefined) return {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid Claude Desktop MCP table');
  return value;
}

function atomic(file, content) {
  safeFile(file);
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  safeFile(file);
  const temporary = file + '.' + randomUUID() + '.tmp';
  try {
    writeFileSync(temporary, content, { flag: 'wx', mode: 0o600 });
    renameSync(temporary, file);
  } finally { rmSync(temporary, { force: true }); }
}

export function inspectClaudeDesktop(options) {
  if (options.scope && options.scope !== 'global') throw new Error('Claude Desktop supports global MCP configuration only');
  const config = claudeDesktopConfig(options.desktopHost);
  const ownership = config + '.afyx-ownership.json';
  const document = read(config);
  const marker = read(ownership);
  const server = options.server || 'afyx_graph';
  if (!providers.has(server)) throw new Error('Unsupported Claude Desktop server');
  const servers = jsonTable(document.mcpServers);
  const entries = jsonTable(marker.entries);
  if (Object.keys(marker).length && (marker.schemaVersion !== 1 || marker.provider !== provider)) {
    throw new Error('Unknown Claude Desktop ownership receipt');
  }
  const actual = servers[server];
  const claim = entries[server];
  const owned = Boolean(claim && (actual === undefined || isDeepStrictEqual(claim, actual)));
  return { base: dirname(config), config, ownership, document, marker, server, actual, owned };
}

function desiredEntry(options, server) {
  const command = rooted(options.node), entry = rooted(options.entry);
  const entryName = server === 'afyx_graph' ? 'afyx-graph.js' : 'afyx-host-bridge.mjs';
  if (basename(entry) !== entryName) throw new Error('Unexpected Claude Desktop MCP entry identity');
  const args = [entry, 'serve', '--mcp'];
  if (server === 'afyx_workflow') {
    args.push('--install-root', rooted(options.installRoot), '--provider', 'claude',
      '--authorize', options.authorize || 'afyx-graph,afyx-context');
  }
  return { command, args };
}

export async function integrateClaudeDesktop(options) {
  const result = { provider, changed: false };
  try {
    const info = inspectClaudeDesktop(options);
    const { config, ownership, document, marker, server, actual, owned } = info;
    result.configPath = config;
    const blocked = reason => ({ ...result, status: 'BLOCKED', reason });
    const uninstall = options.uninstall || options.operation === 'uninstall';
    if (actual !== undefined && !owned) return blocked('FOREIGN_ENTRY');
    if (uninstall && !owned) return { ...result, status: 'UNAVAILABLE' };
    if (options.operation === 'verify' && !existsSync(config)) return blocked('MCP_NOT_CONFIGURED');
    if (!uninstall && !existsSync(config) && options.operation !== 'apply') {
      return { ...result, status: 'DETECTED', detail: 'Claude Desktop configuration is absent' };
    }

    const { command, args } = uninstall ? {} : desiredEntry(options, server);
    const desired = uninstall ? undefined : { command, args };
    const inSync = isDeepStrictEqual(actual, desired);
    if (options.operation === 'verify' || (options.apply && !uninstall)) {
      if (options.operation === 'verify' && (!owned || !inSync)) return blocked('MCP_CONFIGURATION_MISMATCH');
      const probe = await probeMcp(command, args[0], { args, tool: server === 'afyx_graph' ? 'afyx_graph_explore' : server });
      if (!probe.ok) return blocked('MCP_HANDSHAKE_FAILED');
    }
    const ready = { ...result, status: 'CONFIGURED_RESTART_REQUIRED', detail: 'Restart Claude Desktop to load managed MCP configuration.' };
    if (!options.apply || (!uninstall && inSync)) {
      return inSync && !uninstall ? ready : { ...result, status: 'DETECTED' };
    }

    const before = JSON.stringify(info);
    const backup = createConfigurationBackup({ provider, configPath: config, operation: uninstall ? 'remove' : 'register' });
    if (JSON.stringify(inspectClaudeDesktop(options)) !== before) return blocked('CONCURRENT_MODIFICATION_DETECTED');
    const servers = { ...document.mcpServers };
    const entries = { ...marker.entries };
    if (uninstall) {
      delete servers[server];
      delete entries[server];
    } else {
      servers[server] = desired;
      entries[server] = desired;
    }
    const next = { ...document, mcpServers: servers };
    try {
      if (!inSync) {
        atomic(config, JSON.stringify(next, null, 2) + '\n');
        updateKnownState(backup);
      }
      atomic(ownership, JSON.stringify({ schemaVersion: 1, provider, entries }, null, 2) + '\n');
    } catch {
      const restored = rollbackConfiguration(backup, { reason: 'Claude Desktop ownership write failed' });
      return { ...result, status: 'BLOCKED', changed: !restored.restored, reason: restored.reason || 'OWNERSHIP_WRITE_FAILED' };
    }
    return { ...ready, changed: true, status: uninstall ? 'UNAVAILABLE' : ready.status };
  } catch (error) {
    return { ...result, status: 'BLOCKED', reason: 'CLAUDE_DESKTOP_CONFIGURATION_FAILED', detail: error.message };
  }
}
