/** Claude Desktop configuration paths and owned MCP registration. */
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { probeMcp } from './afyx-mcp-integration.mjs';
import { createConfigurationBackup, rollbackConfiguration, updateKnownState } from './afyx-provider-backup.mjs';

const provider = 'claude-desktop';
const configName = 'claude_desktop_config.json';
const providers = new Set(['afyx_graph', 'afyx_workflow']);

function samePath(left, right) {
  return process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right;
}

// Links at or above the trusted home belong to the system layout (for example
// /home -> /var/home on Fedora Silverblue) and are not checked; anything between
// home and the configuration file must be a real directory.
function safeFile(path, trusted = null) {
  let first = true;
  for (let current = path; ; current = dirname(current)) {
    if (trusted && samePath(current, trusted)) return;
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
    safeFile(standard, base);
    const candidates = [];
    if (existsSync(standard)) candidates.push(standard);
    safeFile(join(packages, configName), base);
    if (existsSync(packages)) {
      const names = readdirSync(packages).filter(name => /^(?:Claude(?:Desktop)?|Anthropic\.Claude(?:Desktop)?)_[a-z0-9]+$/i.test(name));
      if (names.length > 128) throw new Error('Too many Claude Desktop MSIX configuration candidates');
      for (const name of names) {
        const target = join(packages, name, 'LocalCache', 'Roaming', 'Claude', configName);
        safeFile(target, base);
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

/** Compare SemVer strings: strip +build metadata, compare numeric core, rank stable above prerelease. */
export function compareVersions(left, right) {
  const parse = value => {
    const withoutBuild = String(value).split('+', 1)[0];
    const dash = withoutBuild.indexOf('-');
    const coreStr = dash === -1 ? withoutBuild : withoutBuild.slice(0, dash);
    const preStr = dash === -1 ? '' : withoutBuild.slice(dash + 1);
    const core = coreStr.split('.').map(part => Number.parseInt(part, 10) || 0);
    const pre = preStr ? preStr.split('.').filter(Boolean) : [];
    return { core, pre };
  };
  const a = parse(left), b = parse(right);
  for (let index = 0; index < Math.max(a.core.length, b.core.length); index++) {
    if ((a.core[index] ?? 0) !== (b.core[index] ?? 0)) return (a.core[index] ?? 0) - (b.core[index] ?? 0);
  }
  if (a.pre.length === 0 && b.pre.length === 0) return 0;
  if (a.pre.length === 0) return 1;
  if (b.pre.length === 0) return -1;
  for (let index = 0; index < Math.max(a.pre.length, b.pre.length); index++) {
    if (index >= a.pre.length) return -1;
    if (index >= b.pre.length) return 1;
    const pa = a.pre[index], pb = b.pre[index];
    const na = /^\d+$/.test(pa), nb = /^\d+$/.test(pb);
    if (na && nb) {
      const diff = Number(pa) - Number(pb);
      if (diff !== 0) return diff;
    } else if (na !== nb) {
      return na ? -1 : 1;
    } else if (pa !== pb) {
      return pa < pb ? -1 : 1;
    }
  }
  return 0;
}

function isDirectory(path) {
  try { return lstatSync(path).isDirectory(); } catch { return false; }
}

/**
 * Installed Claude Desktop applications. The app-data directory that holds
 * claude_desktop_config.json counts too, which also covers community Linux builds.
 */
export function claudeDesktopInstallations({ platform = process.platform, env = process.env,
  home = env.HOME || env.USERPROFILE || homedir() } = {}) {
  const found = [];
  const base = rooted(home);
  if (platform === 'win32') {
    const local = rooted(env.LOCALAPPDATA || join(base, 'AppData', 'Local'));
    const squirrel = join(local, 'AnthropicClaude');
    if (isDirectory(squirrel)) found.push({ kind: 'installer', path: squirrel });
    const packages = join(local, 'Packages');
    if (isDirectory(packages)) {
      for (const name of readdirSync(packages).slice(0, 4096)) {
        if (/^(?:Claude(?:Desktop)?|Anthropic\.Claude(?:Desktop)?)_[a-z0-9]+$/i.test(name)) found.push({ kind: 'msix', path: join(packages, name) });
      }
    }
  } else if (platform === 'darwin') {
    for (const app of ['/Applications/Claude.app', join(base, 'Applications', 'Claude.app')]) {
      if (isDirectory(app)) found.push({ kind: 'app', path: app });
    }
  }
  try {
    const dataDir = dirname(claudeDesktopConfig({ platform, env, home }));
    if (isDirectory(dataDir)) found.push({ kind: 'app-data', path: dataDir });
  } catch { /* An ambiguous configuration is reported by the inventory. */ }
  return found;
}

/**
 * The Claude Code runtime that Claude Desktop downloads for its Code tab, if present:
 * `<app data>/claude-code/<version>/claude(.exe)`, newest version first. It is used
 * only when it is a regular, contained, executable file — never guessed.
 */
export function claudeDesktopCodeCli({ platform = process.platform, env = process.env,
  home = env.HOME || env.USERPROFILE || homedir() } = {}) {
  let root;
  try { root = join(dirname(claudeDesktopConfig({ platform, env, home })), 'claude-code'); } catch { return null; }
  if (!isDirectory(root)) return null;
  const versions = readdirSync(root).filter(name => /^\d+(?:\.\d+){1,3}$/.test(name)).sort(compareVersions).reverse();
  for (const version of versions.slice(0, 32)) {
    const candidate = join(root, version, platform === 'win32' ? 'claude.exe' : 'claude');
    try {
      const file = lstatSync(candidate);
      if (!file.isFile() || file.isSymbolicLink() || (platform !== 'win32' && !(file.mode & 0o111))) continue;
      const actual = realpathSync.native(candidate);
      if (dirname(dirname(actual)) !== realpathSync.native(root)) continue;
      return actual;
    } catch { /* unreadable candidate */ }
  }
  return null;
}

/**
 * Whether the Claude Desktop app is running (true/false), or null when it cannot be
 * determined. The Desktop executable is told apart from the Claude Code CLI by path.
 */
export function claudeDesktopRunning({ platform = process.platform, procRoot = '/proc' } = {}) {
  try {
    if (platform === 'win32') {
      const query = "Get-CimInstance Win32_Process -Filter \"Name='claude.exe'\" | ForEach-Object { $_.ExecutablePath }";
      const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', query],
        { encoding: 'utf8', timeout: 8_000, windowsHide: true, maxBuffer: 1024 * 1024 });
      if (result.status !== 0 || result.error) return null;
      return result.stdout.split(/\r?\n/).some(path => /\\AnthropicClaude\\|\\WindowsApps\\(?:Anthropic\.)?Claude/i.test(path));
    }
    if (platform === 'darwin') {
      const result = spawnSync('ps', ['-axo', 'comm='], { encoding: 'utf8', timeout: 5_000, maxBuffer: 4 * 1024 * 1024 });
      if (result.status !== 0 || result.error) return null;
      return result.stdout.split('\n').some(line => line.trim().endsWith('/Claude.app/Contents/MacOS/Claude'));
    }
    if (platform === 'linux') {
      if (!isDirectory(procRoot)) return null;
      const isDesktopPath = value =>
        value.startsWith('/') && (
          /\/(?:claude-desktop|AnthropicClaude)(?:\/|$|\.AppImage)/i.test(value)
          || /\/Claude\.app\/Contents\/MacOS\/Claude/i.test(value)
          || /\/claude-desktop\/.*app\.asar/i.test(value)
        );
      for (const entry of readdirSync(procRoot)) {
        if (!/^\d+$/.test(entry)) continue;
        try {
          try {
            const exe = readlinkSync(join(procRoot, entry, 'exe'));
            if (isDesktopPath(exe)) return true;
          } catch { /* exe may be unreadable or absent in fixtures */ }
          const cmdline = readFileSync(join(procRoot, entry, 'cmdline'), 'utf8');
          if (cmdline.split('\0').slice(0, 2).some(arg => arg && isDesktopPath(arg))) return true;
        } catch { /* process may exit concurrently */ }
      }
      return false;
    }
  } catch { /* fall through */ }
  return null;
}

function read(file, trusted = null) {
  safeFile(file, trusted);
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

function atomic(file, content, trusted = null) {
  safeFile(file, trusted);
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  safeFile(file, trusted);
  const temporary = file + '.' + randomUUID() + '.tmp';
  try {
    writeFileSync(temporary, content, { flag: 'wx', mode: 0o600 });
    renameSync(temporary, file);
  } finally { rmSync(temporary, { force: true }); }
}

export function inspectClaudeDesktop(options) {
  if (options.scope && options.scope !== 'global') throw new Error('Claude Desktop supports global MCP configuration only');
  const config = claudeDesktopConfig(options.desktopHost);
  const trusted = rooted(options.desktopHost?.home ?? (options.desktopHost?.env ?? process.env).HOME
    ?? (options.desktopHost?.env ?? process.env).USERPROFILE ?? homedir());
  const ownership = config + '.afyx-ownership.json';
  const document = read(config, trusted);
  const marker = read(ownership, trusted);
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
  return { base: dirname(config), config, ownership, document, marker, server, actual, owned, trusted };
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
    const { config, ownership, document, marker, server, actual, owned, trusted } = info;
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
    // Claude Desktop rewrites its configuration from memory, so a change made while it
    // runs can be silently discarded. Refuse to mutate until it has fully quit.
    let running;
    if (options.apply && (uninstall || !inSync)) {
      running = Object.hasOwn(options, 'desktopRunning') && options.desktopRunning !== undefined
        ? options.desktopRunning
        : claudeDesktopRunning({ platform: options.desktopHost?.platform });
      if (running === true) {
        return { ...blocked('CLAUDE_DESKTOP_RUNNING'),
          detail: 'Quit Claude Desktop completely (including the tray or menu-bar icon), then run this step again.' };
      }
    }
    if (options.operation === 'verify' || (options.apply && !uninstall)) {
      if (options.operation === 'verify' && (!owned || !inSync)) return blocked('MCP_CONFIGURATION_MISMATCH');
      const probe = await probeMcp(command, args[0], { args, tool: server === 'afyx_graph' ? 'afyx_graph_explore' : server });
      if (!probe.ok) return blocked('MCP_HANDSHAKE_FAILED');
    }
    const unverifiedRunning = options.apply && (uninstall || !inSync) && running === null;
    const ready = {
      ...result,
      status: 'CONFIGURED_RESTART_REQUIRED',
      detail: unverifiedRunning
        ? 'running state unverified; quit Claude Desktop first'
        : 'Restart Claude Desktop to load managed MCP configuration.',
    };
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
        atomic(config, JSON.stringify(next, null, 2) + '\n', trusted);
        updateKnownState(backup);
      }
      atomic(ownership, JSON.stringify({ schemaVersion: 1, provider, entries }, null, 2) + '\n', trusted);
    } catch {
      const restored = rollbackConfiguration(backup, { reason: 'Claude Desktop ownership write failed' });
      return { ...result, status: 'BLOCKED', changed: !restored.restored, reason: restored.reason || 'OWNERSHIP_WRITE_FAILED' };
    }
    return { ...ready, changed: true, status: uninstall ? 'UNAVAILABLE' : ready.status };
  } catch (error) {
    return { ...result, status: 'BLOCKED', reason: 'CLAUDE_DESKTOP_CONFIGURATION_FAILED', detail: error.message };
  }
}
