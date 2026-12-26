import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';

import { claudeDesktopConfig } from '../afyx-claude-desktop.mjs';
import { reconcileDesktopSkills } from '../afyx-desktop-skills.mjs';
import { runGlobalRouting } from '../afyx-global-routing.mjs';
import { detectClaudeHost, discoverProviderInventory, selectableProviderIds } from '../afyx-provider-inventory.mjs';
import { runProviderLifecycle } from '../afyx-provider-integration.mjs';
import { renameFolder } from '../afyx-skill-engineering.mjs';

function fixture(t) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'afyx-v135-desktop-'));
  const backupRoot = join(root, 'backups');
  const profile = {
    HOME: root, USERPROFILE: root, APPDATA: join(root, 'roaming'),
    LOCALAPPDATA: join(root, 'local'), XDG_CONFIG_HOME: join(root, 'config'),
    CLAUDE_CONFIG_DIR: join(root, '.claude'), AFYX_BACKUP_ROOT: backupRoot,
    AFYX_VSCODE_EXTENSIONS_DIR: join(root, 'extensions'), VSCODE_EXTENSIONS: join(root, 'extensions'),
  };
  const previous = Object.fromEntries(Object.keys(profile).map(key => [key, process.env[key]]));
  Object.assign(process.env, profile);
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(root, { recursive: true, force: true });
  });
  return { root, backupRoot, profile };
}

function write(path, contents) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, typeof contents === 'string' || Buffer.isBuffer(contents) ? contents : JSON.stringify(contents));
}

function fixtureServer(path) {
  write(path, [
    "const readline = require('node:readline');",
    'readline.createInterface({ input: process.stdin }).on("line", line => {',
    '  const { id, method } = JSON.parse(line);',
    '  if (method === "initialize") console.log(JSON.stringify({ jsonrpc: "2.0", id, result: {',
    '    protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "fixture", version: "1" }',
    '  } }));',
    '  if (method === "tools/list") console.log(JSON.stringify({ jsonrpc: "2.0", id, result: {',
    '    tools: [{ name: "afyx_graph_explore" }, { name: "afyx_workflow" }]',
    '  } }));',
    '});',
  ].join('\n').replace("const readline = require('node:readline');", path.endsWith('.mjs')
    ? "import readline from 'node:readline';" : "const readline = require('node:readline');"));
  return path;
}

function serverOptions(root) {
  const graph = fixtureServer(join(root, 'graph', 'current', 'lib', 'dist', 'bin', 'afyx-graph.js'));
  const workflow = fixtureServer(join(root, 'bridge', 'current', 'afyx-host-bridge.mjs'));
  return {
    graph: { entry: graph },
    workflow: { entry: workflow, server: 'afyx_workflow', mode: 'workflow', installRoot: join(root, 'afyx') },
  };
}

const json = path => JSON.parse(readFileSync(path, 'utf8'));
const confidence = result => JSON.stringify(result);
const foreign = { command: 'fixture-foreign', args: ['foreign-value'] };
const desktopFile = 'claude_desktop_config.json';

for (const target of ['windows', 'msix', 'macos', 'linux']) {
  test('A4-17: Claude Desktop owns only its own MCP entries on ' + target, async t => {
    const { root, backupRoot, profile } = fixture(t);
    const platform = { windows: 'win32', msix: 'win32', macos: 'darwin', linux: 'linux' }[target];
    const config = {
      windows: join(profile.APPDATA, 'Claude', desktopFile),
      msix: join(profile.LOCALAPPDATA, 'Packages', 'Claude_fixture123', 'LocalCache', 'Roaming', 'Claude', desktopFile),
      macos: join(root, 'Library', 'Application Support', 'Claude', desktopFile),
      linux: join(profile.XDG_CONFIG_HOME, 'Claude', desktopFile),
    }[target];
    const original = { mcpServers: { foreign }, preferences: { fixtureOnly: true } };
    write(config, original);
    const desktopHost = { home: root, platform, env: profile };
    assert.equal(claudeDesktopConfig(desktopHost), config);
    const { graph, workflow } = serverOptions(root);
    const base = { providers: ['claude-desktop'], scope: 'global', workspaceRoot: root, node: process.execPath, desktopHost };
    const ready = 'CONFIGURED_RESTART_REQUIRED';
    for (const server of [graph, workflow]) {
      const installed = await runProviderLifecycle({ ...base, ...server, apply: true });
      assert.equal(installed.status, ready, confidence(installed));
      const verified = await runProviderLifecycle({ ...base, ...server, verify: true });
      assert.equal(verified.status, ready, confidence(verified));
      const repeated = await runProviderLifecycle({ ...base, ...server, apply: true });
      assert.equal(repeated.providers[0].changed, false, confidence(repeated));
    }
    const ownership = json(config + '.afyx-ownership.json');
    assert.deepEqual(Object.keys(ownership.entries).sort(), ['afyx_graph', 'afyx_workflow']);
    assert.ok(existsSync(backupRoot));
    assert.ok(readdirSync(backupRoot, { recursive: true }).some(name => String(name).endsWith('.json')));
    assert.deepEqual(json(config).mcpServers.foreign, foreign);
    for (const server of [graph, workflow]) {
      const removed = await runProviderLifecycle({ ...base, ...server, uninstall: true, apply: true });
      assert.equal(removed.status, 'READY', confidence(removed));
    }
    assert.deepEqual(json(config), original);
  });
}

test('A4-17: missing, ambiguous, redirected and foreign Desktop configurations fail closed', async t => {
  const { root, profile } = fixture(t);
  const desktopHost = { home: root, platform: 'win32', env: profile };
  const config = join(profile.APPDATA, 'Claude', desktopFile);
  const options = { providers: ['claude-desktop'], scope: 'global', workspaceRoot: root, node: process.execPath, desktopHost, ...serverOptions(root).graph };
  const absent = await runProviderLifecycle({ ...options, verify: true });
  assert.equal(absent.providers[0].reason, 'MCP_NOT_CONFIGURED', confidence(absent));
  write(config, { mcpServers: { afyx_graph: foreign } });
  const before = readFileSync(config);
  const conflict = await runProviderLifecycle({ ...options, apply: true });
  assert.equal(conflict.providers[0].reason, 'FOREIGN_ENTRY', confidence(conflict));
  assert.deepEqual(readFileSync(config), before);
  const msixDir = join(profile.LOCALAPPDATA, 'Packages', 'Claude_fixture123', 'LocalCache', 'Roaming', 'Claude');
  write(join(msixDir, desktopFile), {});
  assert.throws(() => claudeDesktopConfig(desktopHost), /Ambiguous/);
  rmSync(join(msixDir, desktopFile));
  const redirected = join(profile.LOCALAPPDATA, 'Packages', 'Claude_redirected');
  symlinkSync(root, redirected, process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => claudeDesktopConfig(desktopHost), /Unsafe/);
});

test('A4-17: per-skill ZIP contains the skill and required assets and refuses foreign bytes', t => {
  const { root } = fixture(t);
  const sourceRoot = join(root, 'skills');
  const installRoot = join(root, 'install');
  const id = 'afyx-efficient-coding';
  write(join(sourceRoot, id, 'SKILL.md'), '# Fixture skill\n');
  write(join(sourceRoot, id, 'references', 'guide.md'), '# Fixture reference\n');
  const options = { installRoot, sourceRoot, ids: [id] };
  const installed = reconcileDesktopSkills({ ...options, operation: 'apply' });
  const archive = join(installed.path, id + '.zip');
  const bytes = readFileSync(archive);
  assert.equal(bytes.readUInt32LE(0), 0x04034b50);
  assert.equal(bytes.readUInt32LE(bytes.length - 22), 0x06054b50);
  assert.equal(bytes.readUInt16LE(bytes.length - 12), 2);
  assert.ok(bytes.includes(Buffer.from(id + '/SKILL.md')));
  assert.ok(bytes.includes(Buffer.from(id + '/references/guide.md')));
  assert.ok(bytes.includes(Buffer.from('# Fixture reference\n')));
  assert.equal(reconcileDesktopSkills({ ...options, operation: 'verify' }).count, 1);
  reconcileDesktopSkills({ ...options, operation: 'uninstall' });
  assert.equal(existsSync(archive), false);
  write(archive, 'foreign archive');
  assert.throws(() => reconcileDesktopSkills({ ...options, operation: 'apply' }), /foreign|modified/i);
  assert.equal(readFileSync(archive, 'utf8'), 'foreign archive');
});

test('A4-18: inventory discovers configured Claude extension roots consistently', t => {
  const { root, profile } = fixture(t);
  const roots = ['.vscode', '.vscode-insiders', '.cursor', '.windsurf', '.vscode-oss'];
  for (const ide of roots) {
    write(join(root, ide, 'extensions', 'anthropic.claude-code-2.1.0', 'package.json'),
      { publisher: 'anthropic', name: 'claude-code', version: '2.1.0' });
  }
  const options = { home: root, env: { ...profile, PATH: '' } };
  const host = detectClaudeHost(options);
  assert.equal(host.extensions.length, roots.length);
  assert.equal(host.configurationSupported, true);
  for (const ide of roots) assert.ok(host.extensions.some(entry => entry.path.split(/[\\/]/).includes(ide)));
  assert.ok(selectableProviderIds(discoverProviderInventory(options)).includes('claude'));
});

test('A4-19/A4-20: Code tab and portable Claude workspace support owned lifecycle after relocation', async t => {
  const { root, profile } = fixture(t);
  write(join(profile.CLAUDE_CONFIG_DIR, 'settings.json'), { fixture: true });
  // ~/.claude/settings.json alone is a usable but weak profile signal; Desktop app data is strong.
  const profileOnly = detectClaudeHost({ home: root, env: { ...profile, PATH: '' } });
  assert.equal(profileOnly.state, 'CLAUDE_DESKTOP_CODE_CONFIG_PRESENT');
  assert.equal(profileOnly.hostEvidence, 'profile-only');
  assert.equal(profileOnly.desktopAppDetected, false);
  mkdirSync(dirname(claudeDesktopConfig({ home: root, env: profile })), { recursive: true });
  const host = detectClaudeHost({ home: root, env: { ...profile, PATH: '' } });
  assert.equal(host.state, 'CLAUDE_DESKTOP_CODE_CONFIG_PRESENT');
  assert.equal(host.hostEvidence, 'desktop-app');
  assert.equal(host.cliPresent, false);
  assert.equal(host.configurationSupported, true);
  const workspace = join(root, 'workspace');
  write(join(workspace, '.mcp.json'), { mcpServers: { foreign } });
  const { graph, workflow } = serverOptions(root);
  const base = { providers: ['claude'], node: process.execPath, workspaceRoot: workspace, scope: 'workspace',
    claudeExtension: true, portableWorkspace: true, claudeConfigDir: profile.CLAUDE_CONFIG_DIR };
  // Portable placeholders only work when real Claude sessions define them; until then the
  // result is an explicit follow-up action, never READY.
  const required = new Map();
  for (const server of [graph, workflow]) {
    const applied = await runProviderLifecycle({ ...base, ...server, apply: true });
    assert.equal(applied.status, 'CONFIGURED_ACTION_REQUIRED', confidence(applied));
    assert.equal(applied.providers[0].reason, 'ENV_REQUIRED');
    for (const [, name, value] of applied.providers[0].detail.matchAll(/(AFYX_[A-Z_]+)=(.+?)(?=, AFYX_|\. Set them)/g)) {
      required.set(name, value);
    }
  }
  assert.deepEqual([...required.keys()].sort(), ['AFYX_GRAPH_RUNTIME_ROOT', 'AFYX_HOST_BRIDGE_RUNTIME_ROOT', 'AFYX_INSTALL_ROOT']);
  const previous = Object.fromEntries([...required.keys()].map(name => [name, process.env[name]]));
  t.after(() => {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
  });
  const document = json(join(workspace, '.mcp.json'));
  assert.deepEqual(document.mcpServers.afyx_graph, {
    type: 'stdio', command: 'node', args: ['${AFYX_GRAPH_RUNTIME_ROOT}/current/lib/dist/bin/afyx-graph.js', 'serve', '--mcp'],
  });
  assert.ok(document.mcpServers.afyx_workflow.args.includes('${AFYX_HOST_BRIDGE_RUNTIME_ROOT}/current/afyx-host-bridge.mjs'));
  assert.deepEqual(document.mcpServers.afyx_workflow.args.slice(5, 7), ['--project-root', '.']);
  const claim = json(join(workspace, '.claude', '.afyx-provider-ownership.json'));
  assert.ok(Object.values(claim.entries).every(item => item.configPath === '.mcp.json'));
  const relocated = join(root, 'relocated');
  renameFolder(workspace, relocated);
  for (const server of [graph, workflow]) {
    // Read-only verification recognizes the existing portable entry without the flag.
    const { portableWorkspace, ...unflagged } = { ...base, ...server, workspaceRoot: relocated };
    assert.equal(portableWorkspace, true);
    const missing = await runProviderLifecycle({ ...unflagged, verify: true });
    assert.equal(missing.status, 'CONFIGURED_ACTION_REQUIRED', confidence(missing));
  }
  for (const [name, value] of required) process.env[name] = value;
  for (const server of [graph, workflow]) {
    const options = { ...base, ...server, workspaceRoot: relocated };
    const verified = await runProviderLifecycle({ ...options, verify: true });
    assert.equal(verified.status, 'READY', confidence(verified));
    const removed = await runProviderLifecycle({ ...options, uninstall: true, apply: true });
    assert.equal(removed.status, 'READY', confidence(removed));
  }
  assert.deepEqual(json(join(relocated, '.mcp.json')), { mcpServers: { foreign } });
});

test('A4-21: Claude routing preserves outside bytes across apply, update, migration and uninstall', t => {
  const { root, profile } = fixture(t);
  const file = join(profile.CLAUDE_CONFIG_DIR, 'CLAUDE.md');
  const user = Buffer.from('\uFEFF# Owner notes\r\nBatas yang tetap berlaku.');
  write(file, user);
  const options = { providers: ['claude'], roots: { home: root, claudeHome: profile.CLAUDE_CONFIG_DIR } };
  const apply = () => runGlobalRouting({ ...options, operation: 'apply', apply: true });
  const remove = () => runGlobalRouting({ ...options, operation: 'uninstall', apply: true });
  assert.equal(apply().changed, true);
  const installed = readFileSync(file, 'utf8');
  assert.ok(installed.startsWith('\uFEFF<!-- AFYX:BEGIN -->\r\n'));
  assert.equal(apply().changed, false);
  assert.equal(runGlobalRouting({ ...options, operation: 'verify' }).providers[0].status, 'IN_SYNC');
  write(file, installed.replace('\r\n<!-- AFYX:END -->', '\r\nstale text\r\n<!-- AFYX:END -->'));
  assert.equal(apply().changed, true);
  assert.equal(readFileSync(file, 'utf8'), installed);
  assert.equal(remove().changed, true);
  assert.deepEqual(readFileSync(file), user);
  const prefix = '# Before\r\n';
  const suffix = '\r\n# After\r\n';
  write(file, prefix + '<!-- AFYX-ADAPTIVE-ROUTING:START v1 -->\r\nold\r\n<!-- AFYX-ADAPTIVE-ROUTING:END v1 -->' + suffix);
  assert.equal(apply().changed, true);
  assert.ok(readFileSync(file, 'utf8').startsWith(prefix + '<!-- AFYX:BEGIN -->'));
  assert.equal(remove().changed, true);
  assert.equal(readFileSync(file, 'utf8'), prefix + suffix);
});
