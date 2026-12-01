import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { detectClaudeHost, discoverProviderInventory, selectableProviderIds } from '../afyx-provider-inventory.mjs';
import { providerExtensionOnly, providerSelectable } from '../afyx-midnight-circuit.mjs';
import { runProviderLifecycle } from '../afyx-provider-integration.mjs';

function makeTempDir(t, prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function writeExtension(extRoot, folderName, manifest) {
  const dir = join(extRoot, folderName);
  mkdirSync(dir, { recursive: true });
  if (manifest !== null) {
    writeFileSync(
      join(dir, 'package.json'),
      typeof manifest === 'string' ? manifest : JSON.stringify(manifest),
      'utf8',
    );
  }
  return dir;
}

function makeFakeGraphEntry(root) {
  const entry = join(root, 'fake-graph-entry.mjs');
  writeFileSync(
    entry,
    [
      "if (process.argv.includes('--version')) { console.log('1.2.1'); process.exit(0); }",
      "process.stdin.setEncoding('utf8');",
      "let buf = '';",
      "process.stdin.on('data', (chunk) => {",
      "  buf += chunk;",
      "  for (const line of buf.split(/\\r?\\n/)) {",
      "    if (!line.trim()) continue;",
      "    try {",
      "      const msg = JSON.parse(line);",
      "      if (msg.method === 'initialize') process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'afyx-graph', version: '1.2.1' } } }) + '\\n');",
      "      else if (msg.method === 'tools/list') process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { tools: [{ name: 'afyx_graph_inventory' }, { name: 'afyx_graph_explore' }] } }) + '\\n');",
      "    } catch {}",
      "  }",
      "  buf = '';",
      "});",
    ].join('\n'),
    'utf8',
  );
  return entry;
}

test('RT-05: Claude host detection distinguishes all 5 states, custom dir, invalid/obsolete/similar dirs, and ~/.claude config-only', (t) => {
  const root = makeTempDir(t, 'afyx-rt05-detect-');
  const emptyEnv = { PATH: '' };

  // 1. Neither available
  const homeNone = join(root, 'home-none');
  mkdirSync(homeNone, { recursive: true });
  const none = detectClaudeHost({ home: homeNone, env: emptyEnv, probe: { claude: null } });
  assert.equal(none.state, 'CLAUDE_HOST_NOT_FOUND');
  assert.equal(none.configurationSupported, false);
  assert.equal(none.runtimeAuthenticated, false);

  // 2. ~/.claude configuration directory only -> NOT falsely reported as installed
  const homeCfgOnly = join(root, 'home-cfg-only');
  mkdirSync(join(homeCfgOnly, '.claude'), { recursive: true });
  const cfgOnly = detectClaudeHost({ home: homeCfgOnly, env: emptyEnv, probe: { claude: null } });
  assert.equal(cfgOnly.state, 'CLAUDE_HOST_NOT_FOUND');
  assert.equal(cfgOnly.configDirPresent, true);
  assert.equal(cfgOnly.extensionPresent, false);

  // 3. Similar extension directory name -> NOT accepted as exact anthropic.claude-code
  const homeSimilar = join(root, 'home-similar');
  writeExtension(join(homeSimilar, '.vscode', 'extensions'), 'anthropic.claude-code-helper-1.0.0', {
    publisher: 'anthropic',
    name: 'claude-code-helper',
    version: '1.0.0',
  });
  const similar = detectClaudeHost({ home: homeSimilar, env: emptyEnv, probe: { claude: null } });
  assert.equal(similar.extensionPresent, false);
  assert.notEqual(similar.state, 'CLAUDE_VSCODE_EXTENSION_PRESENT');

  // 4. Invalid/malformed extension manifest -> CLAUDE_HOST_DETECTION_UNVERIFIED
  const homeInvalid = join(root, 'home-invalid');
  writeExtension(join(homeInvalid, '.vscode', 'extensions'), 'anthropic.claude-code-2.0.0', '{ broken json');
  const invalid = detectClaudeHost({ home: homeInvalid, env: emptyEnv, probe: { claude: null } });
  assert.equal(invalid.state, 'CLAUDE_HOST_DETECTION_UNVERIFIED');
  assert.equal(invalid.extensionPresent, false);
  assert.equal(invalid.unverifiedCandidates.length, 1);

  // 5. Disabled/stale (.obsolete) extension -> CLAUDE_HOST_DETECTION_UNVERIFIED
  const homeObsolete = join(root, 'home-obsolete');
  const obsRoot = join(homeObsolete, '.vscode', 'extensions');
  writeExtension(obsRoot, 'anthropic.claude-code-2.0.1', {
    publisher: 'anthropic',
    name: 'claude-code',
    version: '2.0.1',
  });
  writeFileSync(join(obsRoot, '.obsolete'), JSON.stringify({ 'anthropic.claude-code-2.0.1': true }), 'utf8');
  const obsolete = detectClaudeHost({ home: homeObsolete, env: emptyEnv, probe: { claude: null } });
  assert.equal(obsolete.state, 'CLAUDE_HOST_DETECTION_UNVERIFIED');
  assert.equal(obsolete.extensionPresent, false);
  assert.equal(obsolete.obsoleteCandidates.length, 1);

  // 6. Valid extension, CLI absent -> CLAUDE_VSCODE_EXTENSION_PRESENT and selectable in inventory + Midnight Circuit
  const homeExt = join(root, 'home-ext');
  writeExtension(join(homeExt, '.vscode', 'extensions'), 'anthropic.claude-code-2.1.5', {
    publisher: 'anthropic',
    name: 'claude-code',
    version: '2.1.5',
  });
  const extOnly = detectClaudeHost({ home: homeExt, env: emptyEnv, probe: { claude: null } });
  assert.equal(extOnly.state, 'CLAUDE_VSCODE_EXTENSION_PRESENT');
  assert.equal(extOnly.cliPresent, false);
  assert.equal(extOnly.extensionPresent, true);
  assert.equal(extOnly.configurationSupported, true);
  assert.equal(extOnly.runtimeAuthenticated, false);

  const invExt = discoverProviderInventory({ home: homeExt, env: emptyEnv, probe: { commands: {}, desktops: {} } });
  assert.deepEqual(selectableProviderIds(invExt), ['claude']);
  const claudeEntry = invExt.find((item) => item.id === 'claude');
  assert.equal(providerExtensionOnly(claudeEntry), true);
  assert.equal(providerSelectable(claudeEntry), true);

  // 7. Valid CLI, extension absent -> CLAUDE_CLI_PRESENT
  const cliOnly = detectClaudeHost({ home: homeNone, env: emptyEnv, probe: { claude: '/usr/local/bin/claude' } });
  assert.equal(cliOnly.state, 'CLAUDE_CLI_PRESENT');
  assert.equal(cliOnly.cliPresent, true);
  assert.equal(cliOnly.extensionPresent, false);

  // 8. Both available -> CLAUDE_CLI_AND_EXTENSION_PRESENT without duplicate registration
  const both = detectClaudeHost({ home: homeExt, env: emptyEnv, probe: { claude: '/usr/local/bin/claude' } });
  assert.equal(both.state, 'CLAUDE_CLI_AND_EXTENSION_PRESENT');
  assert.equal(both.cliPresent, true);
  assert.equal(both.extensionPresent, true);

  // 9. Custom extension directory via AFYX_VSCODE_EXTENSIONS_DIR
  const customExtDir = join(root, 'custom-vscode-ext');
  writeExtension(customExtDir, 'anthropic.claude-code-2.2.0', {
    publisher: 'anthropic',
    name: 'claude-code',
    version: '2.2.0',
  });
  const custom = detectClaudeHost({
    home: homeNone,
    env: { PATH: '', AFYX_VSCODE_EXTENSIONS_DIR: customExtDir },
    probe: { claude: null },
  });
  assert.equal(custom.state, 'CLAUDE_VSCODE_EXTENSION_PRESENT');
  assert.equal(custom.extensions[0].version, '2.2.0');
});

test('RT-05: Claude extension-only lifecycle is idempotent, preserves foreign MCP config, and removes only AFYX-owned entries', async (t) => {
  const root = makeTempDir(t, 'afyx-rt05-lifecycle-');
  for (const key of ['HOME', 'USERPROFILE', 'AFYX_VSCODE_EXTENSIONS_DIR', 'VSCODE_EXTENSIONS', 'AFYX_BACKUP_ROOT']) {
    const previous = process.env[key];
    process.env[key] = key === 'AFYX_BACKUP_ROOT' ? join(root, 'backups') : root;
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
  }
  const workspaceRoot = join(root, 'workspace');
  const claudeConfigDir = join(root, 'claude-config');
  mkdirSync(workspaceRoot, { recursive: true });
  mkdirSync(claudeConfigDir, { recursive: true });

  // Pre-seed foreign MCP entry in workspace .mcp.json
  const mcpPath = join(workspaceRoot, '.mcp.json');
  writeFileSync(mcpPath, JSON.stringify({
    mcpServers: {
      foreign_server: { type: 'stdio', command: 'node', args: ['foreign.js'] },
    },
  }, null, 2), 'utf8');

  const entry = makeFakeGraphEntry(root);
  const baseOpts = {
    providers: ['claude'],
    scope: 'workspace',
    workspaceRoot,
    claudeConfigDir,
    claudeExtension: true,
    extensionOnly: true,
    node: process.execPath,
    entry,
    server: 'afyx_graph',
    mode: 'graph',
  };

  // First apply
  const first = await runProviderLifecycle({ ...baseOpts, apply: true });
  assert.ok(['READY', 'CONFIGURED_RESTART_REQUIRED'].includes(first.status));
  assert.equal(first.providers[0].changed, true);

  // Second apply -> idempotent (changed: false)
  const second = await runProviderLifecycle({ ...baseOpts, apply: true });
  assert.ok(['READY', 'CONFIGURED_RESTART_REQUIRED'].includes(second.status));
  assert.equal(second.providers[0].changed, false);

  // Verify foreign entry preserved alongside AFYX entry
  const afterApply = JSON.parse(readFileSync(mcpPath, 'utf8'));
  assert.ok(afterApply.mcpServers.foreign_server);
  assert.ok(afterApply.mcpServers.afyx_graph);

  // Targeted uninstall -> removes ONLY AFYX entry, preserves foreign entry
  const removed = await runProviderLifecycle({ ...baseOpts, uninstall: true, apply: true });
  assert.equal(removed.status, 'READY');
  const afterUninstall = JSON.parse(readFileSync(mcpPath, 'utf8'));
  assert.ok(afterUninstall.mcpServers.foreign_server);
  assert.equal(afterUninstall.mcpServers.afyx_graph, undefined);
});
