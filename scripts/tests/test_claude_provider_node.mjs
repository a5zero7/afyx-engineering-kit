import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseClaudeMcpGet } from '../afyx-claude-integration.mjs';
import { pathToFileURL, fileURLToPath } from 'node:url';

const moduleUrl = new URL('../afyx-claude-integration.mjs', import.meta.url).href;
const profileKeys = ['HOME', 'USERPROFILE', 'AFYX_VSCODE_EXTENSIONS_DIR', 'VSCODE_EXTENSIONS', 'AFYX_BACKUP_ROOT'];

describe('Claude Code Provider Integration (Node.js)', () => {
  let tempRoot;
  let mockBinDir;
  let mockClaudeScript;
  let fakeServerScript;
  let mockClaudeCmd;
  let previousProfile;

  beforeEach(() => {
    tempRoot = mkdtempSync(join(tmpdir(), 'afyx-claude-test-'));
    previousProfile = Object.fromEntries(profileKeys.map(key => [key, process.env[key]]));
    for (const key of profileKeys) process.env[key] = tempRoot;
    process.env.AFYX_BACKUP_ROOT = join(tempRoot, 'backups');
    mockBinDir = join(tempRoot, 'bin');
    mkdirSync(mockBinDir, { recursive: true });

    fakeServerScript = join(tempRoot, 'fake-server.js');
    writeFileSync(
      fakeServerScript,
      `const readline = require('node:readline');
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  try {
    const msg = JSON.parse(line);
    if (msg.id === 1) {
      console.log(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { protocolVersion: '2025-11-25', capabilities: {}, serverInfo: { name: 'afyx_graph', version: '1.0.0' } } }));
    } else if (msg.id === 2) {
      console.log(JSON.stringify({ jsonrpc: '2.0', id: 2, result: { tools: [{ name: 'afyx_graph_explore' }, { name: 'afyx_workflow' }] } }));
    }
  } catch (e) {}
});\n`,
      'utf8'
    );

    mockClaudeScript = join(tempRoot, 'mock-claude.js');
    writeFileSync(
      mockClaudeScript,
      `const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const args = process.argv.slice(2);
const overridden = Object.hasOwn(process.env, 'CLAUDE_CONFIG_DIR');
const configDir = overridden ? path.resolve(process.env.CLAUDE_CONFIG_DIR) : path.join(os.homedir(), '.claude');
const userConfig = overridden ? path.join(configDir, '.claude.json') : path.join(os.homedir(), '.claude.json');
const projectConfig = path.join(process.cwd(), '.mcp.json');

const read = (file) => fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
const write = (file, val) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(val, null, 2) + '\\n'); };
const scope = () => { const idx = args.indexOf('--scope'); return idx >= 0 ? args[idx + 1] : 'user'; };
const fileFor = (val) => val === 'project' ? projectConfig : userConfig;
const report = (name, scope, entry) => {
  const testState = read(path.join(configDir, 'fixture-get-state.json'));
  const scopeLabel = testState.scope || (scope === 'user' ? 'User' : 'Project');
  console.log([name + ':', '  Scope: ' + scopeLabel + ' config',
    '  Status: ' + (testState.status || '✔ Connected'), '  Type: stdio',
    '  Command: ' + (testState.command || entry.command), '  Args: ' + (testState.args || entry.args.join(' '))].join('\\n'));
};

if (args[0] !== 'mcp') { process.exit(1); }
if (args[1] === 'get') {
  const name = args[2];
  const u = read(userConfig); const p = read(projectConfig);
  if (p.mcpServers && p.mcpServers[name]) {
    report(name, 'project', p.mcpServers[name]);
    process.exit(0);
  }
  if (u.mcpServers && u.mcpServers[name]) {
    report(name, 'user', u.mcpServers[name]);
    process.exit(0);
  }
  process.exit(1);
}
if (args[1] === 'add-json') {
  const name = args[2];
  const entry = JSON.parse(args[3]);
  const f = fileFor(scope());
  const doc = read(f);
  doc.mcpServers = doc.mcpServers || {};
  doc.mcpServers[name] = entry;
  write(f, doc);
  console.log('Added');
  process.exit(0);
}
if (args[1] === 'remove') {
  const name = args[2];
  const f = fileFor(scope());
  const doc = read(f);
  if (doc.mcpServers && doc.mcpServers[name]) {
    delete doc.mcpServers[name];
    if (Object.keys(doc.mcpServers).length === 0) delete doc.mcpServers;
    write(f, doc);
  }
  console.log('Removed');
  process.exit(0);
}
process.exit(1);\n`,
      'utf8'
    );

    if (process.platform === 'win32') {
      mockClaudeCmd = join(mockBinDir, 'claude.cmd');
      writeFileSync(mockClaudeCmd, `@node "${mockClaudeScript}" %*\r\n`, 'utf8');
    } else {
      mockClaudeCmd = join(mockBinDir, 'claude');
      writeFileSync(mockClaudeCmd, `#!/bin/sh\nexec node "${mockClaudeScript}" "$@"\n`, { mode: 0o755 });
    }
  });

  afterEach(() => {
    for (const [key, value] of Object.entries(previousProfile)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    if (tempRoot && existsSync(tempRoot)) {
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it('requires correct plain-text connection, scope, command, args and server', async () => {
    const { integrateClaude } = await import(moduleUrl);
    const claudeConfigDir = join(tempRoot, 'claude-profile');
    const workspaceRoot = join(tempRoot, 'workspace');
    mkdirSync(claudeConfigDir);
    mkdirSync(workspaceRoot);
    const options = { claude: mockClaudeCmd, claudeConfigDir, workspaceRoot, scope: 'global',
      node: process.execPath, entry: fakeServerScript };
    assert.equal((await integrateClaude({ ...options, apply: true })).status, 'READY');
    const config = join(claudeConfigDir, '.claude.json');
    const unchanged = readFileSync(config);
    const state = join(claudeConfigDir, 'fixture-get-state.json');
    for (const [fields, reason] of [
      [{ status: '✗ Disconnected' }, 'CLAUDE_NOT_CONNECTED'],
      [{ status: 'Not connected' }, 'CLAUDE_NOT_CONNECTED'],
      [{ scope: 'Project' }, 'CLAUDE_EFFECTIVE_ENTRY_MISMATCH'],
      [{ command: 'wrong-node' }, 'CLAUDE_EFFECTIVE_ENTRY_MISMATCH'],
      [{ args: 'wrong.js serve --mcp' }, 'CLAUDE_EFFECTIVE_ENTRY_MISMATCH'],
    ]) {
      writeFileSync(state, JSON.stringify(fields));
      const result = await integrateClaude({ ...options, operation: 'verify' });
      assert.equal(result.status, 'BLOCKED');
      assert.equal(result.reason, reason);
      assert.deepEqual(readFileSync(config), unchanged);
    }
    writeFileSync(state, JSON.stringify({ status: '⏸ Pending approval' }));
    const pending = await integrateClaude({ ...options, operation: 'verify' });
    assert.equal(pending.status, 'CONFIGURED_ACTION_REQUIRED');
    assert.equal(pending.reason, 'APPROVAL_REQUIRED');
    assert.deepEqual(readFileSync(config), unchanged);
    assert.equal(parseClaudeMcpGet('No MCP server named afyx_graph', 'afyx_graph'), null);
    assert.equal(parseClaudeMcpGet('other:\n  Scope: User config\n  Status: ✔ Connected', 'afyx_graph'), null);
    assert.equal(parseClaudeMcpGet(JSON.stringify({ name: 'afyx_graph', scope: 'user',
      connected: false, entry: { command: 'node', args: [] } }), 'afyx_graph').connected, false);
    // Real CLI status glyphs vary by terminal; the status word decides.
    const statusOf = status => parseClaudeMcpGet(
      `afyx_graph:\r\n  Scope: Project config (shared via .mcp.json)\r\n  Status: ${status}\r\n  Type: stdio\r\n  Command: node\r\n  Args: a.js serve --mcp\r\n`,
      'afyx_graph');
    for (const status of ['✔ Connected', '✔️ Connected', '✓ Connected', '√ Connected', 'Connected']) {
      assert.deepEqual([statusOf(status).connected, statusOf(status).pending], [true, false], status);
    }
    for (const status of ['⏸ Pending approval', 'Pending approval']) {
      assert.deepEqual([statusOf(status).connected, statusOf(status).pending], [false, true], status);
    }
    for (const status of ['✘ Failed to connect', '✗ Disconnected', 'Not connected', '△ Needs authentication']) {
      assert.deepEqual([statusOf(status).connected, statusOf(status).pending], [false, false], status);
    }
    assert.equal(statusOf('✔ Connected').scope, 'project');
  });

  it('rejects foreign literal arguments that only look equivalent after path normalization', async () => {
    const { integrateClaude, inspectClaude } = await import(moduleUrl);
    for (const scope of ['global', 'workspace']) {
      const claudeConfigDir = join(tempRoot, `literal-${scope}`);
      const workspaceRoot = join(tempRoot, `literal-workspace-${scope}`);
      mkdirSync(claudeConfigDir, { recursive: true });
      mkdirSync(workspaceRoot, { recursive: true });
      const config = scope === 'global' ? join(claudeConfigDir, '.claude.json') : join(workspaceRoot, '.mcp.json');
      const options = { claudeConfigDir, workspaceRoot, scope, extensionOnly: true,
        node: process.execPath, entry: fakeServerScript };
      const variants = [[fakeServerScript, './serve', '--mcp'],
        [fakeServerScript, 'serve', './--mcp'], [fakeServerScript, 'serve', { flag: '--mcp' }]];
      if (process.platform === 'win32') variants.push([fakeServerScript, 'SERVE', '--MCP']);
      for (const args of variants) {
        writeFileSync(config, JSON.stringify({ mcpServers: { afyx_graph: { type: 'stdio', command: process.execPath, args } } }));
        const before = readFileSync(config);
        assert.equal(inspectClaude(options).state, 'MCP_BLOCKED');
        const result = await integrateClaude({ ...options, operation: 'verify' });
        assert.equal(result.status, 'BLOCKED');
        assert.equal(result.reason, 'FOREIGN_ENTRY');
        assert.deepEqual(readFileSync(config), before);
      }
    }
  });

  it('performs complete Claude Code lifecycle: inspect, plan, register, verify, uninstall', async () => {
    const { integrateClaude, inspectClaude } = await import(moduleUrl);

    const claudeConfigDir = join(tempRoot, 'claude-profile');
    const workspaceRoot = join(tempRoot, 'workspace');
    mkdirSync(claudeConfigDir, { recursive: true });
    mkdirSync(workspaceRoot, { recursive: true });

    const baseOptions = {
      claude: mockClaudeCmd,
      claudeConfigDir,
      workspaceRoot,
      node: process.execPath,
      entry: fakeServerScript,
      scope: 'global',
      server: 'afyx_graph',
      tool: 'afyx_graph_explore',
    };

    // 1. Initial inspect -> NOT_CONFIGURED
    const initialInspect = inspectClaude(baseOptions);
    assert.equal(initialInspect.state, 'MCP_NOT_CONFIGURED');
    assert.equal(initialInspect.owned, false);

    // 2. Plan (apply: false)
    const planResult = await integrateClaude({ ...baseOptions, apply: false });
    assert.equal(planResult.status, 'DETECTED');
    assert.equal(planResult.action, 'CREATE');
    assert.equal(planResult.changed, false);

    // 3. Register (apply: true)
    const registerResult = await integrateClaude({ ...baseOptions, apply: true });
    assert.equal(registerResult.status, 'READY');
    assert.equal(registerResult.changed, true);

    // 4. Verify idempotency
    const verifyResult = await integrateClaude({ ...baseOptions, operation: 'verify' });
    assert.equal(verifyResult.status, 'READY');

    // 5. Read back inspect -> MCP_CONFIGURED, owned
    const postInspect = inspectClaude(baseOptions);
    assert.equal(postInspect.state, 'MCP_CONFIGURED');
    assert.equal(postInspect.owned, true);

    // 6. Uninstall
    const uninstallResult = await integrateClaude({ ...baseOptions, uninstall: true, apply: true });
    assert.equal(uninstallResult.status, 'UNAVAILABLE');
    assert.equal(uninstallResult.changed, true);

    // 7. Verify post-uninstall state
    const finalInspect = inspectClaude(baseOptions);
    assert.equal(finalInspect.state, 'MCP_NOT_CONFIGURED');
    assert.equal(finalInspect.owned, false);
  });

  it('supports project/workspace scope (.mcp.json) configuration and rollback', async () => {
    const { integrateClaude, inspectClaude } = await import(moduleUrl);

    const claudeConfigDir = join(tempRoot, 'claude-profile');
    const workspaceRoot = join(tempRoot, 'workspace');
    mkdirSync(claudeConfigDir, { recursive: true });
    mkdirSync(workspaceRoot, { recursive: true });

    const workspaceOptions = {
      claude: mockClaudeCmd,
      claudeConfigDir,
      workspaceRoot,
      node: process.execPath,
      entry: fakeServerScript,
      scope: 'workspace',
      server: 'afyx_graph',
      tool: 'afyx_graph_explore',
    };

    // Register at workspace scope
    const regResult = await integrateClaude({ ...workspaceOptions, apply: true });
    assert.equal(regResult.status, 'READY');
    assert.equal(regResult.nativeScope, 'project');

    // Check .mcp.json exists in workspaceRoot
    const mcpJson = join(workspaceRoot, '.mcp.json');
    assert.ok(existsSync(mcpJson));
    const doc = JSON.parse(readFileSync(mcpJson, 'utf8'));
    assert.ok(doc.mcpServers?.afyx_graph);

    // Clean up via uninstall
    const unResult = await integrateClaude({ ...workspaceOptions, uninstall: true, apply: true });
    assert.equal(unResult.status, 'UNAVAILABLE');
    assert.equal(unResult.changed, true);

    const afterDoc = JSON.parse(readFileSync(mcpJson, 'utf8'));
    assert.equal(afterDoc.mcpServers?.afyx_graph, undefined);
  });

  it('uses the bundled Claude CLI of a verified Insiders extension for add, verify and remove', async (t) => {
    const { integrateClaude } = await import(moduleUrl);
    const profile = join(tempRoot, 'insiders-profile');
    const extension = join(profile, '.vscode-insiders', 'extensions', 'anthropic.claude-code-2.1.333');
    const bin = join(extension, 'resources', 'native-binary');
    const launcher = process.platform === 'win32' ? 'claude.exe' : 'claude';
    const config = join(profile, '.claude');
    const workspaceRoot = join(tempRoot, 'workspace');
    for (const dir of [bin, config, workspaceRoot]) mkdirSync(dir, { recursive: true });
    writeFileSync(join(extension, 'package.json'), JSON.stringify({ publisher: 'anthropic', name: 'claude-code', version: '2.1.333' }));
    copyFileSync(process.execPath, join(bin, launcher));
    const preload = join(tempRoot, 'bundled-fixture.cjs');
    writeFileSync(preload, [
      'if (require("node:path").basename(process.execPath) === ' + JSON.stringify(launcher) + ') {',
      'process.argv[1] = require("node:path").basename(process.argv[1]);',
      'process.argv.splice(1, 0, "fixture");',
      'require("node:fs").appendFileSync(' + JSON.stringify(join(config, 'cli.log')) + ', process.argv[3] + "\\n");',
      'require(' + JSON.stringify(mockClaudeScript) + ');',
      '}',
    ].join('\n'));
    const restore = {};
    for (const [key, value] of Object.entries({ HOME: profile, USERPROFILE: profile,
      CLAUDE_CONFIG_DIR: config, AFYX_VSCODE_EXTENSIONS_DIR: '', VSCODE_EXTENSIONS: '',
      NODE_OPTIONS: '--require ' + JSON.stringify(preload) })) {
      restore[key] = process.env[key];
      process.env[key] = value;
    }
    t.after(() => {
      for (const [key, previous] of Object.entries(restore)) {
        if (previous === undefined) delete process.env[key];
        else process.env[key] = previous;
      }
    });
    const opts = { extensionOnly: true, claudeConfigDir: config, workspaceRoot, scope: 'global',
      node: process.execPath, entry: fakeServerScript };
    const installed = await integrateClaude({ ...opts, apply: true });
    assert.equal(installed.status, 'READY', JSON.stringify(installed));
    assert.equal((await integrateClaude({ ...opts, operation: 'verify' })).status, 'READY');
    const removed = await integrateClaude({ ...opts, apply: true, uninstall: true });
    assert.equal(removed.status, 'UNAVAILABLE', JSON.stringify(removed));
    assert.deepEqual(readFileSync(join(config, 'cli.log'), 'utf8').trim().split(/\r?\n/),
      ['add-json', 'get', 'get', 'remove']);
  });

  it('supports extension-only mode: standalone CLI absent, direct transactional MCP update, probe verify, and uninstall', async () => {
    const { integrateClaude, inspectClaude } = await import(moduleUrl);

    const claudeConfigDir = join(tempRoot, 'claude-ext-profile');
    const workspaceRoot = join(tempRoot, 'workspace-ext');
    mkdirSync(claudeConfigDir, { recursive: true });
    mkdirSync(workspaceRoot, { recursive: true });

    // Note: claude is undefined/omitted -> extension-only direct transactional mode
    const extOptions = {
      claudeConfigDir,
      workspaceRoot,
      node: process.execPath,
      entry: fakeServerScript,
      scope: 'global',
      server: 'afyx_graph',
      tool: 'afyx_graph_explore',
      extensionOnly: true,
    };

    // 1. Inspect without CLI
    const inspect1 = inspectClaude(extOptions);
    assert.equal(inspect1.state, 'MCP_NOT_CONFIGURED');
    assert.equal(inspect1.owned, false);

    // 2. Register in extension-only mode
    const regResult = await integrateClaude({ ...extOptions, apply: true });
    assert.equal(regResult.status, 'READY');
    assert.equal(regResult.changed, true);
    assert.match(regResult.detail, /Extension-only MCP configuration verified/);

    // 3. Inspect read-back
    const inspect2 = inspectClaude(extOptions);
    assert.equal(inspect2.state, 'MCP_CONFIGURED');
    assert.equal(inspect2.owned, true);

    // 4. Verify probe without CLI
    const verifyResult = await integrateClaude({ ...extOptions, operation: 'verify' });
    assert.equal(verifyResult.status, 'READY');
    assert.match(verifyResult.detail, /Extension-only MCP configuration verified/);

    // 5. Reinstall/Update in extension-only mode (idempotent when already configured)
    const updateResult = await integrateClaude({ ...extOptions, apply: true });
    assert.equal(updateResult.status, 'READY');

    // 6. Uninstall in extension-only mode
    const unResult = await integrateClaude({ ...extOptions, uninstall: true, apply: true });
    assert.equal(unResult.status, 'UNAVAILABLE');
    assert.equal(unResult.changed, true);

    // Post-uninstall inspect
    const inspect3 = inspectClaude(extOptions);
    assert.equal(inspect3.state, 'MCP_NOT_CONFIGURED');
  });

  it('preserves foreign MCP servers and blocks unowned entries in extension-only mode', async () => {
    const { integrateClaude, inspectClaude } = await import(moduleUrl);

    const claudeConfigDir = join(tempRoot, 'claude-foreign-profile');
    const workspaceRoot = join(tempRoot, 'workspace-foreign');
    mkdirSync(claudeConfigDir, { recursive: true });
    mkdirSync(workspaceRoot, { recursive: true });

    const globalConfigFile = join(claudeConfigDir, '.claude.json');
    // Pre-populate with unrelated foreign MCP server
    writeFileSync(
      globalConfigFile,
      JSON.stringify({
        customSetting: 'preserve-me',
        mcpServers: {
          sqlite_viewer: {
            command: 'sqlite-server',
            args: ['--db', 'app.db'],
          },
        },
      }, null, 2),
      'utf8'
    );

    const extOptions = {
      claudeConfigDir,
      workspaceRoot,
      node: process.execPath,
      entry: fakeServerScript,
      scope: 'global',
      server: 'afyx_graph',
      tool: 'afyx_graph_explore',
      extensionOnly: true,
    };

    // 1. Register AFYX
    const regResult = await integrateClaude({ ...extOptions, apply: true });
    assert.equal(regResult.status, 'READY');

    // Verify foreign setting and server are intact
    const docAfter = JSON.parse(readFileSync(globalConfigFile, 'utf8'));
    assert.equal(docAfter.customSetting, 'preserve-me');
    assert.deepEqual(docAfter.mcpServers.sqlite_viewer, {
      command: 'sqlite-server',
      args: ['--db', 'app.db'],
    });
    assert.ok(docAfter.mcpServers.afyx_graph);

    // 2. Uninstall AFYX
    const unResult = await integrateClaude({ ...extOptions, uninstall: true, apply: true });
    assert.equal(unResult.status, 'UNAVAILABLE');

    // Verify foreign setting and server remain after uninstall
    const docFinal = JSON.parse(readFileSync(globalConfigFile, 'utf8'));
    assert.equal(docFinal.customSetting, 'preserve-me');
    assert.deepEqual(docFinal.mcpServers.sqlite_viewer, {
      command: 'sqlite-server',
      args: ['--db', 'app.db'],
    });
    assert.equal(docFinal.mcpServers.afyx_graph, undefined);

    // 3. Test unowned foreign conflict
    writeFileSync(
      globalConfigFile,
      JSON.stringify({
        mcpServers: {
          afyx_graph: { command: 'foreign-binary', args: [] },
        },
      }, null, 2),
      'utf8'
    );
    const inspectForeign = inspectClaude(extOptions);
    assert.equal(inspectForeign.state, 'MCP_BLOCKED');
    const blockedResult = await integrateClaude({ ...extOptions, apply: true });
    assert.equal(blockedResult.status, 'BLOCKED');
    assert.equal(blockedResult.reason, 'FOREIGN_ENTRY');
  });

  it('fails closed on malformed configuration file', async () => {
    const { integrateClaude } = await import(moduleUrl);

    const claudeConfigDir = join(tempRoot, 'claude-malformed-profile');
    const workspaceRoot = join(tempRoot, 'workspace-malformed');
    mkdirSync(claudeConfigDir, { recursive: true });
    mkdirSync(workspaceRoot, { recursive: true });

    const globalConfigFile = join(claudeConfigDir, '.claude.json');
    writeFileSync(globalConfigFile, '{ malformed json: not valid', 'utf8');

    const extOptions = {
      claudeConfigDir,
      workspaceRoot,
      node: process.execPath,
      entry: fakeServerScript,
      scope: 'global',
      server: 'afyx_graph',
      tool: 'afyx_graph_explore',
      extensionOnly: true,
    };

    const result = await integrateClaude({ ...extOptions, apply: true });
    assert.equal(result.status, 'BLOCKED');
    assert.equal(result.reason, 'INSPECTION_FAILED');
  });
});

it('host bookkeeping is accepted, while existing values and other servers stay protected', async () => {
  const { changedUnrelatedKeys } = await import('../afyx-claude-integration.mjs');
  const foreign = { command: 'x', args: [] };
  const before = { mcpServers: { foreign }, theme: 'dark' };
  const ours = { command: 'node' };
  // What Claude Code 2.1.346 adds on the first command in a configuration that was never started.
  const after = { ...before, mcpServers: { foreign, afyx_graph: ours }, firstStartTime: 't', machineID: 'm', migrationVersion: 15 };
  assert.deepEqual(changedUnrelatedKeys(before, after, 'afyx_graph'), []);
  assert.deepEqual(changedUnrelatedKeys({}, { mcpServers: { afyx_graph: ours }, userID: 'u' }, 'afyx_graph'), []);
  assert.deepEqual(changedUnrelatedKeys(before, { ...after, theme: 'light' }, 'afyx_graph'), ['theme']);
  assert.deepEqual(changedUnrelatedKeys(before, { mcpServers: after.mcpServers }, 'afyx_graph'), ['theme']);
  for (const servers of [{ afyx_graph: ours }, { foreign: { command: 'y' }, afyx_graph: ours }, { foreign, other: ours, afyx_graph: ours }]) {
    assert.deepEqual(changedUnrelatedKeys(before, { ...after, mcpServers: servers }, 'afyx_graph'), ['mcpServers']);
  }
  assert.deepEqual(changedUnrelatedKeys({}, { mcpServers: { other: ours } }, 'afyx_graph'), ['mcpServers']);
});
