// Copyright (c) 2026 Afyx
// Claude Desktop detection, running-app safety, trusted-root paths, bundled CLI
// selection, and Desktop skill archive verification.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';

import {
  claudeDesktopCodeCli, claudeDesktopConfig, claudeDesktopInstallations, claudeDesktopRunning, compareVersions, inspectClaudeDesktop,
  integrateClaudeDesktop,
} from '../afyx-claude-desktop.mjs';
import { reconcileDesktopSkills } from '../afyx-desktop-skills.mjs';
import { detectClaudeHost } from '../afyx-provider-inventory.mjs';

// Fixture provider backups must never enter (or evict entries from) the real profile backup store.
const isolatedBackupRoot = process.env.AFYX_BACKUP_ROOT ? null : mkdtempSync(join(tmpdir(), 'afyx-test-backups-'));
if (isolatedBackupRoot) {
  process.env.AFYX_BACKUP_ROOT = isolatedBackupRoot;
  process.once('exit', () => rmSync(isolatedBackupRoot, { recursive: true, force: true }));
}

function sandbox(t) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'afyx-desktop-detect-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = { HOME: root, USERPROFILE: root, APPDATA: join(root, 'roaming'), LOCALAPPDATA: join(root, 'local'),
    XDG_CONFIG_HOME: join(root, 'config'), CLAUDE_CONFIG_DIR: join(root, '.claude'),
    AFYX_VSCODE_EXTENSIONS_DIR: join(root, 'extensions'), PATH: '' };
  return { root, env };
}

function file(path, contents = '', mode) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, contents, mode ? { mode } : undefined);
}

const binary = process.platform === 'win32' ? 'claude.exe' : 'claude';

test('versions compare numerically, not lexically', () => {
  assert.ok(compareVersions('2.0.10', '2.0.9') > 0);
  assert.ok(compareVersions('2.1.334', '2.1.333') > 0);
  assert.equal(compareVersions('1.2', '1.2.0'), 0);
});

test('Desktop app evidence comes from the app or its data directory, not ~/.claude/settings.json', (t) => {
  const { root, env } = sandbox(t);
  file(join(env.CLAUDE_CONFIG_DIR, 'settings.json'), '{}');
  assert.deepEqual(claudeDesktopInstallations({ home: root, env }), []);
  const profileOnly = detectClaudeHost({ home: root, env });
  assert.equal(profileOnly.desktopAppDetected, false);
  assert.equal(profileOnly.hostEvidence, 'profile-only');

  mkdirSync(dirname(claudeDesktopConfig({ home: root, env })), { recursive: true });
  assert.ok(claudeDesktopInstallations({ home: root, env }).some((item) => item.kind === 'app-data'));
  const desktop = detectClaudeHost({ home: root, env });
  assert.equal(desktop.state, 'CLAUDE_DESKTOP_CODE_CONFIG_PRESENT');
  assert.equal(desktop.desktopAppDetected, true);
  assert.equal(desktop.hostEvidence, 'desktop-app');
});

test('the Desktop Code runtime is used only when present, newest version first', (t) => {
  const { root, env } = sandbox(t);
  const codeRoot = join(dirname(claudeDesktopConfig({ home: root, env })), 'claude-code');
  assert.equal(claudeDesktopCodeCli({ home: root, env }), null);
  file(join(codeRoot, '2.0.9', binary), 'old', 0o755);
  file(join(codeRoot, '2.0.10', binary), 'new', 0o755);
  file(join(codeRoot, 'not-a-version', binary), 'ignored', 0o755);
  assert.equal(claudeDesktopCodeCli({ home: root, env }), realpathSync.native(join(codeRoot, '2.0.10', binary)));
  const host = detectClaudeHost({ home: root, env });
  assert.equal(host.desktopCliPath, realpathSync.native(join(codeRoot, '2.0.10', binary)));
  assert.equal(host.bundledCliPath, host.desktopCliPath, 'without an extension, the Desktop runtime is the bundled CLI');
});

test('the VS Code extension CLI is chosen by semantic version', (t) => {
  const { root, env } = sandbox(t);
  for (const version of ['2.0.9', '2.0.10']) {
    const dir = join(env.AFYX_VSCODE_EXTENSIONS_DIR, `anthropic.claude-code-${version}`);
    file(join(dir, 'package.json'), JSON.stringify({ publisher: 'anthropic', name: 'claude-code', version }));
    file(join(dir, 'resources', 'native-binary', binary), version, 0o755);
  }
  const host = detectClaudeHost({ home: root, env });
  assert.ok(host.bundledCliPath.includes('anthropic.claude-code-2.0.10'), host.bundledCliPath);
});

test('a running Claude Desktop is never reconfigured', async (t) => {
  const { root, env } = sandbox(t);
  const config = claudeDesktopConfig({ home: root, env, platform: process.platform });
  file(config, JSON.stringify({ mcpServers: {} }));
  const entry = join(root, 'runtime', 'afyx-graph.js');
  file(entry, '');
  const before = readFileSync(config, 'utf8');
  const result = await integrateClaudeDesktop({
    desktopHost: { home: root, env }, server: 'afyx_graph', node: process.execPath, entry,
    apply: true, operation: 'apply', desktopRunning: true,
  });
  assert.equal(result.status, 'BLOCKED');
  assert.equal(result.reason, 'CLAUDE_DESKTOP_RUNNING');
  assert.equal(readFileSync(config, 'utf8'), before);
  assert.equal(existsSync(config + '.afyx-ownership.json'), false);
});

test('system links above the home directory do not block Desktop configuration', (t) => {
  const { root } = sandbox(t);
  const real = join(root, 'var-home');
  mkdirSync(join(real, 'user'), { recursive: true });
  const link = join(root, 'home-link');
  symlinkSync(real, link, process.platform === 'win32' ? 'junction' : 'dir');
  const home = join(link, 'user');
  const env = { HOME: home, USERPROFILE: home, APPDATA: join(home, 'AppData', 'Roaming'),
    LOCALAPPDATA: join(home, 'AppData', 'Local'), XDG_CONFIG_HOME: join(home, '.config') };
  const config = claudeDesktopConfig({ home, env });
  file(config, JSON.stringify({ mcpServers: {} }));
  const info = inspectClaudeDesktop({ desktopHost: { home, env } });
  assert.equal(info.config, config);
});

test('Desktop skill archive verification fails when nothing is recorded or an archive is stale', (t) => {
  const { root } = sandbox(t);
  const installRoot = join(root, 'afyx');
  const sourceRoot = join(root, 'skills');
  file(join(sourceRoot, 'demo-skill', 'SKILL.md'), '---\nname: demo-skill\ndescription: Demo skill.\n---\n\nVersion one.\n');
  assert.throws(() => reconcileDesktopSkills({ installRoot, operation: 'verify', ids: [], sourceRoot }), /No Claude Desktop skill archives/);
  reconcileDesktopSkills({ installRoot, operation: 'apply', ids: ['demo-skill'], sourceRoot });
  assert.equal(reconcileDesktopSkills({ installRoot, operation: 'verify', ids: ['demo-skill'], sourceRoot }).count, 1);
  file(join(sourceRoot, 'demo-skill', 'SKILL.md'), '---\nname: demo-skill\ndescription: Demo skill.\n---\n\nVersion two.\n');
  assert.throws(() => reconcileDesktopSkills({ installRoot, operation: 'verify', ids: ['demo-skill'], sourceRoot }), /Stale Claude Desktop skill archive/);
  assert.ok(existsSync(join(installRoot, 'desktop-skills', 'demo-skill.zip')));
});

test('F-03: compareVersions strips +build metadata and ranks stable releases above prereleases', () => {
  assert.ok(compareVersions('2.1.0-beta.1', '2.1.0') < 0);
  assert.ok(compareVersions('2.1.0', '2.1.0-beta.1') > 0);
  assert.equal(compareVersions('2.1.0+build1', '2.1.0'), 0);
  assert.ok(compareVersions('2.1.0-alpha.1', '2.1.0-alpha.2') < 0);
  assert.ok(compareVersions('2.1.0-1', '2.1.0-beta') < 0);
});

test('F-05: claudeDesktopRunning inspects /proc/[pid]/exe and cmdline on Linux and unknown running state fails closed with detail', async (t) => {
  const { root, env } = sandbox(t);
  const procDir = join(root, 'proc');
  file(join(procDir, '101', 'comm'), 'claude\n');
  file(join(procDir, '101', 'cmdline'), '/usr/local/bin/claude\0--version\0');
  file(join(procDir, '102', 'cmdline'), '/usr/bin/node\0/tmp/afyx-provider-integration.mjs\0--providers\0claude-desktop\0');
  assert.equal(claudeDesktopRunning({ platform: 'linux', procRoot: procDir }), false);
  file(join(procDir, '202', 'cmdline'), '/opt/claude-desktop/claude-desktop\0');
  assert.equal(claudeDesktopRunning({ platform: 'linux', procRoot: procDir }), true);
  assert.equal(claudeDesktopRunning({ platform: 'linux', procRoot: join(root, 'missing-proc') }), null);

  const config = claudeDesktopConfig({ home: root, env, platform: process.platform });
  file(config, JSON.stringify({ mcpServers: {} }));
  const entry = join(root, 'runtime', 'afyx-graph.js');
  file(entry, "const rl=require('node:readline').createInterface({input:process.stdin,crlfDelay:Infinity});rl.on('line',l=>{const {id,method}=JSON.parse(l);if(method==='initialize')console.log(JSON.stringify({jsonrpc:'2.0',id,result:{protocolVersion:'2024-11-05',capabilities:{tools:{}},serverInfo:{name:'fixture',version:'1'}}}));if(method==='tools/list')console.log(JSON.stringify({jsonrpc:'2.0',id,result:{tools:[{name:'afyx_graph_explore'}]}}));});");
  const result = await integrateClaudeDesktop({
    desktopHost: { home: root, env }, server: 'afyx_graph', node: process.execPath, entry,
    apply: true, operation: 'apply', desktopRunning: null,
  });
  assert.equal(result.status, 'CONFIGURED_RESTART_REQUIRED');
  assert.equal(result.detail, 'running state unverified; quit Claude Desktop first');
});

test('F-04: uninstall.ps1 and uninstall.sh continue core cleanup when -All/--all hits a blocked provider and exit PARTIAL', () => {
  const ps1 = readFileSync(new URL('../../uninstall.ps1', import.meta.url), 'utf8');
  const sh = readFileSync(new URL('../../uninstall.sh', import.meta.url), 'utf8');
  assert.match(ps1, /\$providerRemovalBlocked\s*=\s*\$true/);
  assert.match(ps1, /if \(\$codexRemovalBlocked -or \$providerRemovalBlocked\)/);
  assert.match(sh, /provider_removal_blocked=true/);
  assert.match(sh, /if "\$codex_removal_blocked" \|\| "\$provider_removal_blocked"/);
});

test('AFYX-400: root .ps1 scripts containing non-ASCII bytes preserve UTF-8 BOM', () => {
  for (const name of ['install.ps1', 'uninstall.ps1', 'update.ps1', 'verify.ps1']) {
    const bytes = readFileSync(new URL(`../../${name}`, import.meta.url));
    const hasNonAscii = bytes.some((b) => b > 127);
    if (hasNonAscii) {
      assert.ok(
        bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf,
        `${name} contains non-ASCII bytes and must have UTF-8 BOM`,
      );
    }
  }
});
