#!/usr/bin/env node
// Read-only inventory for installer presentation. Provider configuration remains
// owned by afyx-provider-integration.mjs.
import { lstatSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { claudeDesktopCodeCli, claudeDesktopConfig, claudeDesktopInstallations, compareVersions } from './afyx-claude-desktop.mjs';

const catalog = [
  { id: 'antigravity', name: 'Antigravity', supported: true, commands: ['agy', 'antigravity'], extension: 'google.google-antigravity' },
  { id: 'claude', name: 'Claude Code', supported: true, commands: ['claude'], extension: 'anthropic.claude-code' },
  { id: 'claude-desktop', name: 'Claude Desktop', supported: true, commands: [] },
  { id: 'codex', name: 'Codex', supported: true, commands: ['codex'], extension: 'openai.chatgpt' },
  { id: 'cursor', name: 'Cursor', supported: false, future: true, commands: ['cursor'] },
  { id: 'opencode', name: 'OpenCode', supported: false, future: true, commands: ['opencode'] },
];

function commandPath(name, env, platform) {
  const suffixes = platform === 'win32' ? ['.exe', '.cmd', '.bat'] : [''];
  for (const directory of (env.PATH || '').split(delimiter).filter(Boolean).slice(0, 128)) {
    for (const suffix of suffixes) {
      const candidate = join(directory, name + suffix);
      try {
        if (!statSync(candidate).isFile()) continue;
        if (platform !== 'win32' && !(statSync(candidate).mode & 0o111)) continue;
        if (platform !== 'win32' && (candidate.toLowerCase().endsWith('.exe') || /^\/mnt\/[a-z]\//i.test(candidate))) continue;
        return resolve(candidate);
      } catch { /* absent PATH entry */ }
    }
  }
  return null;
}

function resolveExtensionDirectories(home, platform, env = process.env, extraDirs = []) {
  const dirs = [];
  const addDir = (value) => {
    if (!value || typeof value !== 'string') return;
    const resolved = resolve(value);
    if (!dirs.some((existing) => existing.toLowerCase() === resolved.toLowerCase())) dirs.push(resolved);
  };
  for (const configured of [env?.AFYX_VSCODE_EXTENSIONS_DIR, env?.VSCODE_EXTENSIONS]) {
    if (!configured) continue;
    for (const part of String(configured).split(delimiter).map((v) => v.trim()).filter(Boolean)) addDir(part);
  }
  for (const extra of extraDirs || []) addDir(extra);
  const roots = ['.vscode', '.vscode-insiders', '.cursor', '.windsurf', '.vscode-oss', '.vscode-server'];
  for (const root of roots) addDir(join(home, root, 'extensions'));
  return dirs;
}

function readObsoleteExtensions(directory) {
  try {
    const raw = readFileSync(join(directory, '.obsolete'), 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return new Set(Object.entries(parsed).filter(([, v]) => Boolean(v)).map(([k]) => k.toLowerCase()));
    }
  } catch { /* no .obsolete file */ }
  return new Set();
}

function scanExtensions(home, platform, env = process.env, extraDirs = []) {
  const found = [];
  const unverified = [];
  const obsolete = [];
  const directories = resolveExtensionDirectories(home, platform, env, extraDirs);
  for (const directory of directories) {
    let names;
    try { names = readdirSync(directory); } catch { continue; }
    const obsoleteSet = readObsoleteExtensions(directory);
    for (const name of names.sort().slice(0, 512)) {
      const prefixMatch = /^(openai\.chatgpt|anthropic\.claude-code|google\.google-antigravity)-/i.exec(name);
      if (!prefixMatch) continue;
      const expectedId = prefixMatch[1].toLowerCase();
      const location = join(directory, name);
      try {
        if (!statSync(location).isDirectory()) continue;
      } catch { continue; }
      if (obsoleteSet.has(name.toLowerCase())) {
        obsolete.push({ id: expectedId, path: location, reason: 'EXTENSION_OBSOLETE' });
        continue;
      }
      try {
        const manifestPath = join(location, 'package.json');
        const st = statSync(manifestPath);
        if (!st.isFile() || st.size > 65536) {
          unverified.push({ id: expectedId, path: location, reason: 'MANIFEST_INVALID_OR_OVERSIZED' });
          continue;
        }
        const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
        const id = `${manifest.publisher}.${manifest.name}`.toLowerCase();
        const version = typeof manifest.version === 'string' ? manifest.version.trim() : '';
        if (id !== expectedId || !version) {
          unverified.push({ id: expectedId, path: location, reason: 'MANIFEST_IDENTITY_MISMATCH' });
          continue;
        }
        found.push({ id, path: location, version });
      } catch {
        unverified.push({ id: expectedId, path: location, reason: 'MANIFEST_UNREADABLE' });
      }
    }
  }
  return { found, unverified, obsolete };
}

function extensionProducts(home, platform, env = process.env, extraDirs = []) {
  return scanExtensions(home, platform, env, extraDirs).found;
}

function bundledClaudeCli(extensions, platform) {
  // Newest extension first: lexical order would pick 2.0.10 before 2.0.9.
  const ordered = [...extensions].sort((a, b) => compareVersions(b.version, a.version));
  for (const { path: root } of ordered) {
    const candidate = join(root, 'resources', 'native-binary', platform === 'win32' ? 'claude.exe' : 'claude');
    try {
      if (!lstatSync(root).isDirectory() || !lstatSync(join(root, 'resources')).isDirectory()
          || !lstatSync(join(root, 'resources', 'native-binary')).isDirectory()) continue;
      const file = lstatSync(candidate);
      if (!file.isFile() || (platform !== 'win32' && !(file.mode & 0o111))) continue;
      const actual = realpathSync.native(candidate);
      const rel = relative(realpathSync.native(root), actual);
      if (rel && !isAbsolute(rel) && !rel.startsWith('..')) return actual;
    } catch { /* bundled CLI absent or unreadable; do not execute it */ }
  }
  return null;
}

export function detectClaudeHost({
  platform = process.platform,
  env = process.env,
  home = env.HOME || env.USERPROFILE || homedir(),
  extensionsDirs = [],
  probe = null,
} = {}) {
  const cliPath = probe?.claude !== undefined
    ? (probe.claude || null)
    : commandPath('claude', env, platform);
  const scan = probe?.extensions !== undefined
    ? {
      found: (probe.extensions || []).filter((e) => e.id?.toLowerCase() === 'anthropic.claude-code'),
      unverified: (probe.unverified || []).filter((e) => e.id?.toLowerCase() === 'anthropic.claude-code'),
      obsolete: (probe.obsolete || []).filter((e) => e.id?.toLowerCase() === 'anthropic.claude-code'),
    }
    : scanExtensions(home, platform, env, extensionsDirs);
  const claudeExtensions = scan.found.filter((e) => e.id === 'anthropic.claude-code');
  const claudeUnverified = scan.unverified.filter((e) => e.id === 'anthropic.claude-code');
  const claudeObsolete = scan.obsolete.filter((e) => e.id === 'anthropic.claude-code');
  const configDir = resolve(env.CLAUDE_CONFIG_DIR || join(home, '.claude'));
  let configDirPresent = false;
  try { configDirPresent = statSync(configDir).isDirectory(); } catch { configDirPresent = false; }

  // Desktop app evidence (installation or app data) is strong; a lone
  // ~/.claude/settings.json is weak (any Claude Code surface writes it) but still a
  // usable profile for workspace skills. `hostEvidence` reports which one applies.
  let desktopAppDetected = false;
  let desktopCliPath = null;
  if (probe?.desktop !== undefined) {
    desktopAppDetected = Boolean(probe.desktop?.installed);
    desktopCliPath = probe.desktop?.cliPath ?? null;
  } else {
    try {
      desktopAppDetected = claudeDesktopInstallations({ platform, env, home }).length > 0;
      desktopCliPath = desktopAppDetected ? claudeDesktopCodeCli({ platform, env, home }) : null;
    } catch { /* inaccessible Desktop data stays undetected here; the inventory reports it */ }
  }
  let profileSettingsPresent = false;
  try {
    const settings = join(configDir, 'settings.json');
    const stat = lstatSync(settings);
    if (stat.isFile() && stat.size <= 65536) {
      const parsed = JSON.parse(readFileSync(settings, 'utf8'));
      profileSettingsPresent = Boolean(parsed && typeof parsed === 'object' && !Array.isArray(parsed));
    }
  } catch { /* no verified local Code settings */ }
  const desktopCodeConfigured = desktopAppDetected || profileSettingsPresent;
  const hostEvidence = cliPath ? 'cli' : claudeExtensions.length ? 'extension'
    : desktopAppDetected ? 'desktop-app' : profileSettingsPresent ? 'profile-only' : 'none';
  let state = 'CLAUDE_HOST_NOT_FOUND';
  if (cliPath && claudeExtensions.length > 0) state = 'CLAUDE_CLI_AND_EXTENSION_PRESENT';
  else if (cliPath) state = 'CLAUDE_CLI_PRESENT';
  else if (claudeExtensions.length > 0) state = 'CLAUDE_VSCODE_EXTENSION_PRESENT';
  else if (desktopCodeConfigured) state = 'CLAUDE_DESKTOP_CODE_CONFIG_PRESENT';
  else if (claudeUnverified.length > 0 || claudeObsolete.length > 0) state = 'CLAUDE_HOST_DETECTION_UNVERIFIED';

  return {
    provider: 'claude',
    extensionId: 'anthropic.claude-code',
    state,
    cliPresent: Boolean(cliPath),
    cliPath,
    bundledCliPath: bundledClaudeCli(claudeExtensions, platform) ?? desktopCliPath,
    desktopCliPath,
    desktopAppDetected,
    hostEvidence,
    extensionPresent: claudeExtensions.length > 0,
    extensions: claudeExtensions,
    unverifiedCandidates: claudeUnverified,
    obsoleteCandidates: claudeObsolete,
    configDir,
    configDirPresent,
    desktopCodeConfigured,
    configurationSupported: Boolean(cliPath) || claudeExtensions.length > 0 || desktopCodeConfigured,
    runtimeAuthenticated: false,
  };
}

function knownDesktopPaths(env, platform) {
  if (platform === 'darwin') return { antigravity: ['/Applications/Antigravity.app/Contents/MacOS/Antigravity', join(env.HOME || homedir(), 'Applications/Antigravity.app/Contents/MacOS/Antigravity')], cursor: ['/Applications/Cursor.app/Contents/MacOS/Cursor'] };
  if (platform !== 'win32') return { antigravity: [], cursor: [] };
  const appPath = (executable) => {
    const reg = join(env.SystemRoot || 'C:\\Windows', 'System32', 'reg.exe');
    for (const hive of ['HKCU', 'HKLM']) {
      const key = `${hive}\\Software\\Microsoft\\Windows\\CurrentVersion\\App Paths\\${executable}`;
      const result = spawnSync(reg, ['query', key, '/ve'], { timeout: 1200,
        maxBuffer: 8192, encoding: 'utf8', windowsHide: true });
      if (result.status !== 0) continue;
      const path = result.stdout.match(/REG_(?:EXPAND_)?SZ\s+([^\r\n]+)/)?.[1]?.trim();
      if (path) return path;
    }
    return null;
  };
  return {
    antigravity: [
      env.LOCALAPPDATA && join(env.LOCALAPPDATA, 'Programs', 'Antigravity', 'Antigravity.exe'),
      env.LOCALAPPDATA && join(env.LOCALAPPDATA, 'Programs', 'Google Antigravity', 'Antigravity.exe'),
      env.ProgramFiles && join(env.ProgramFiles, 'Google', 'Antigravity', 'Antigravity.exe'),
      appPath('Antigravity.exe'),
    ].filter(Boolean),
    cursor: [env.LOCALAPPDATA && join(env.LOCALAPPDATA, 'Programs', 'cursor', 'Cursor.exe'),
      appPath('Cursor.exe')].filter(Boolean),
  };
}

export function discoverProviderInventory({ platform = process.platform, env = process.env,
  home = env.HOME || env.USERPROFILE || homedir(), extensionsDirs = [], probe = null } = {}) {
  const commands = probe?.commands || null;
  const extensions = probe?.extensions || extensionProducts(home, platform, env, extensionsDirs);
  const desktops = probe?.desktops || knownDesktopPaths(env, platform);
  const isFile = probe ? (path) => (probe.files || []).includes(path) : (path) => {
    try { return statSync(path).isFile(); } catch { return false; }
  };
  const inventory = [];
  for (const entry of catalog) {
    const products = [];
    if (entry.id === 'claude-desktop') {
      try {
        const config = claudeDesktopConfig({ home, platform, env });
        // A fresh Desktop install has no configuration file yet; the app itself counts.
        const installed = probe ? [] : claudeDesktopInstallations({ platform, env, home });
        if (isFile(config) || installed.length) products.push({ type: 'IDE/Desktop', name: entry.name,
          path: isFile(config) ? config : installed[0].path, version: null, mcp: true, configuration: 'NOT_VERIFIED' });
      } catch (error) {
        // Ambiguous (standard + MSIX) or unsafe paths are surfaced, never silently hidden.
        products.push({ type: 'IDE/Desktop', name: entry.name, path: '', version: null, mcp: true,
          configuration: 'UNVERIFIED', detail: error instanceof Error ? error.message : String(error) });
      }
    }
    for (const command of entry.commands) {
      let location = commands ? commands[command] : commandPath(command, env, platform);
      if (!commands && !location && entry.id === 'antigravity' && command === 'agy') {
        const bundled = join(home, '.gemini', 'bin', platform === 'win32' ? 'agy.exe' : 'agy');
        try {
          const info = statSync(bundled);
          if (info.isFile() && (platform === 'win32' || (info.mode & 0o111))) location = bundled;
        } catch { /* optional extension-installed CLI is absent */ }
      }
      if (!location) continue;
      if (platform !== 'win32' && (location.toLowerCase().endsWith('.exe') || /^\/mnt\/[a-z]\//i.test(location))) continue;
      products.push({ type: 'CLI', name: `${entry.name} CLI`, path: location,
        version: null, mcp: entry.supported, configuration: 'NOT_VERIFIED' });
      break; // aliases identify one product
    }
    for (const location of desktops[entry.id] || []) {
      if (isFile(location) && !products.some((product) => product.path.toLowerCase() === location.toLowerCase())) {
        products.push({ type: 'IDE/Desktop', name: entry.name, path: location,
          version: null, mcp: false, configuration: 'NOT_VERIFIED' });
      }
    }
    for (const extension of extensions) {
      if (extension.id?.toLowerCase() !== entry.extension) continue;
      if (products.some((product) => product.path.toLowerCase() === extension.path.toLowerCase())) continue;
      products.push({ type: 'VS Code Extension', name: entry.name, path: extension.path,
        version: extension.version || null, mcp: entry.id === 'claude', configuration: 'NOT_VERIFIED' });
    }
    if (entry.id === 'claude' && !products.length) {
      const host = detectClaudeHost({ platform, home, env, probe: { claude: null, extensions: [] } });
      if (host.desktopCodeConfigured) products.push({ type: 'Local Code Configuration', name: entry.name,
        path: host.configDir, version: null, mcp: true, configuration: 'NOT_VERIFIED' });
    }
    if (!entry.supported && !products.length) continue;
    inventory.push({ id: entry.id, name: entry.name, supported: entry.supported,
      status: entry.supported ? 'SUPPORTED' : entry.future ? 'COMING SOON' : 'UNSUPPORTED', installed: products.length > 0,
      products });
  }
  return inventory.sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }));
}

export function formatProviderInventory(inventory) {
  const lines = [];
  for (const provider of inventory.filter((item) => item.supported)) {
    lines.push(provider.name);
    if (!provider.products.length) lines.push('  - Unavailable');
    for (const product of provider.products) lines.push(`  + ${product.type} · Installed${product.version ? ` · ${product.version}` : ''}`);
  }
  const other = inventory.filter((item) => !item.supported && item.installed);
  if (other.length) {
    lines.push('OTHER DETECTED');
    for (const provider of other) lines.push(`  - ${provider.name} · ${provider.status}`);
  }
  return lines;
}

export function selectableProviderIds(inventory) {
  return inventory.filter((provider) => provider.supported && provider.products.some((product) =>
    product.type === 'CLI' || ((provider.id === 'claude' && ['VS Code Extension', 'Local Code Configuration'].includes(product.type)) || (provider.id === 'claude-desktop' && product.type === 'IDE/Desktop'))))
    .map((provider) => provider.id);
}

function isMainModule() {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); }
  catch { return false; }
}

if (isMainModule()) {
  if (process.argv.includes('--claude-host')) {
    process.stdout.write(JSON.stringify(detectClaudeHost()) + '\n');
  } else {
    const inventory = discoverProviderInventory();
    if (process.argv.includes('--lines')) process.stdout.write(formatProviderInventory(inventory).join('\n') + '\n');
    else if (process.argv.includes('--selected')) process.stdout.write(selectableProviderIds(inventory).join(',') + '\n');
    else process.stdout.write(JSON.stringify(inventory) + '\n');
  }
}
