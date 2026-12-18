import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { runProviderLifecycle } from '../afyx-provider-integration.mjs';
import { validateRemoteReleaseCache } from '../resolve-git-release-artifacts.mjs';

// Fixture provider backups must never enter (or evict entries from) the real profile backup store.
const isolatedBackupRoot = process.env.AFYX_BACKUP_ROOT ? null : mkdtempSync(join(tmpdir(), 'afyx-test-backups-'));
if (isolatedBackupRoot) {
  process.env.AFYX_BACKUP_ROOT = isolatedBackupRoot;
  process.once('exit', () => rmSync(isolatedBackupRoot, { recursive: true, force: true }));
}

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '..', '..');

function makeTempDir(prefix) {
  return mkdtempSync(join(tmpdir(), prefix));
}

function sha256(content) {
  return createHash('sha256').update(content).digest('hex');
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
      "      if (msg.method === 'initialize') {",
      "        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'afyx-graph', version: '1.2.1' } } }) + '\\n');",
      "      } else if (msg.method === 'tools/list') {",
      "        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { tools: [{ name: 'afyx_graph_inventory' }, { name: 'afyx_graph_explore' }] } }) + '\\n');",
      "      }",
      "    } catch {}",
      "  }",
      "  buf = '';",
      "});",
    ].join('\n'),
    'utf8',
  );
  return entry;
}

test('N10: validateRemoteReleaseCache rejects staging, revision mismatch, and corrupted checksum, accepts committed valid cache', () => {
  const root = makeTempDir('afyx-b03-n10-');
  try {
    const cacheDir = join(root, 'release-cache');
    mkdirSync(cacheDir, { recursive: true });
    const rev = '0123456789abcdef0123456789abcdef01234567';
    const fileA = join(cacheDir, 'install.mjs');
    const contentA = 'console.log("ok");\n';
    writeFileSync(fileA, contentA, 'utf8');
    writeFileSync(join(cacheDir, 'RELEASE-MANIFEST.json'), JSON.stringify({ source_revision: rev }), 'utf8');
    const metaPath = join(cacheDir, '.afyx-remote-release-cache.json');

    // Missing metadata -> invalid
    assert.equal(validateRemoteReleaseCache(cacheDir, rev).valid, false);

    // STAGING state -> invalid
    writeFileSync(metaPath, JSON.stringify({
      status: 'STAGING',
      sourceRevision: rev,
      artifacts: { 'install.mjs': sha256(contentA) },
    }), 'utf8');
    assert.equal(validateRemoteReleaseCache(cacheDir, rev).valid, false);

    // COMMITTED with wrong revision -> invalid
    writeFileSync(metaPath, JSON.stringify({
      status: 'COMMITTED',
      sourceRevision: 'ffffffffffffffffffffffffffffffffffffffff',
      artifacts: { 'install.mjs': sha256(contentA) },
    }), 'utf8');
    assert.equal(validateRemoteReleaseCache(cacheDir, rev).valid, false);

    // COMMITTED with corrupted checksum -> invalid
    writeFileSync(metaPath, JSON.stringify({
      status: 'COMMITTED',
      sourceRevision: rev,
      artifacts: { 'install.mjs': '0'.repeat(64) },
    }), 'utf8');
    assert.equal(validateRemoteReleaseCache(cacheDir, rev).valid, false);

    // COMMITTED with matching revision and checksum -> valid
    writeFileSync(metaPath, JSON.stringify({
      status: 'COMMITTED',
      sourceRevision: rev,
      artifacts: { 'install.mjs': sha256(contentA) },
    }), 'utf8');
    assert.equal(validateRemoteReleaseCache(cacheDir, rev).valid, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('N12: malformed historical .agents/mcp_config.json does not crash global Antigravity lifecycle and blocks migration safely', async () => {
  const root = makeTempDir('afyx-b03-n12-');
  try {
    const workspaceRoot = join(root, 'workspace');
    const geminiHome = join(root, 'gemini-home');
    const entry = makeFakeGraphEntry(root);
    const malformedDir = join(workspaceRoot, '.agents');
    const malformedPath = join(malformedDir, 'mcp_config.json');
    const malformedRaw = '{ "mcpServers": { "afyx_graph": [broken json';
    mkdirSync(malformedDir, { recursive: true });
    mkdirSync(geminiHome, { recursive: true });
    writeFileSync(malformedPath, malformedRaw, 'utf8');

    const baseOpts = {
      providers: ['antigravity'],
      scope: 'global',
      workspaceRoot,
      geminiHome,
      codexHome: join(root, 'codex-home'),
      node: process.execPath,
      entry,
      server: 'afyx_graph',
      mode: 'graph',
    };

    // Global plan must succeed cleanly and report HISTORICAL_MALFORMED
    const plan = await runProviderLifecycle({ ...baseOpts, apply: false });
    assert.equal(plan.providers[0].historicalWorkspace?.state, 'HISTORICAL_MALFORMED');
    assert.equal(readFileSync(malformedPath, 'utf8'), malformedRaw);

    // Global apply without migration must configure global MCP while preserving malformed historical file
    const applied = await runProviderLifecycle({ ...baseOpts, apply: true });
    assert.equal(applied.status, 'CONFIGURED_RESTART_REQUIRED');
    assert.equal(applied.providers[0].historicalWorkspace?.state, 'HISTORICAL_MALFORMED');
    assert.equal(readFileSync(malformedPath, 'utf8'), malformedRaw);

    // Explicit migration of malformed historical workspace must fail closed and preserve exact bytes
    const migrated = await runProviderLifecycle({ ...baseOpts, apply: true, migrateHistoricalWorkspace: true });
    assert.equal(migrated.status, 'BLOCKED');
    assert.equal(migrated.providers[0].reason, 'HISTORICAL_MALFORMED');
    assert.equal(readFileSync(malformedPath, 'utf8'), malformedRaw);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('N8 & N11 & verify.sh: installer/uninstaller/verifier lifecycle contracts and PowerShell syntax integrity', () => {
  const uninstallPs1 = readFileSync(join(REPO_ROOT, 'uninstall.ps1'), 'utf8');
  const uninstallSh = readFileSync(join(REPO_ROOT, 'uninstall.sh'), 'utf8');
  const verifySh = readFileSync(join(REPO_ROOT, 'verify.sh'), 'utf8');
  const lifecyclePs = readFileSync(join(REPO_ROOT, 'scripts', 'lib', 'AfyxSkillLifecycle.psm1'), 'utf8');
  const lifecycleSh = readFileSync(join(REPO_ROOT, 'scripts', 'lib', 'afyx-skill-lifecycle.sh'), 'utf8');

  // N8: graceful Codex CLI absence handling in both PowerShell and Bash uninstallers
  assert.match(uninstallPs1, /codexRemovalBlocked/);
  assert.match(uninstallPs1, /Codex MCP: skipped/);
  assert.match(uninstallSh, /codex_removal_blocked/);
  assert.match(uninstallSh, /Codex MCP removal skipped/);
  // Provider and workflow removal run the Node found once (node or node.exe), never a bare `node`.
  const providerRemoval = uninstallSh.slice(uninstallSh.indexOf('node_cmd="$(command -v node || command -v node.exe'),
    uninstallSh.indexOf('if ! "$uninstall_all" && "$codex_removal_blocked"'));
  assert.ok(providerRemoval.length > 1000, 'provider removal block found');
  assert.doesNotMatch(providerRemoval, /(?:^[ \t]*|\|[ \t]*|\$\()node\s/m);
  assert.match(providerRemoval, /\| "\$node_cmd" -e "/);

  // N11: explicit rollback state tracking and restored ownership verification
  assert.match(lifecyclePs, /movedToOld/);
  assert.match(lifecyclePs, /rollbackOk/);
  assert.match(lifecycleSh, /previous skill restored safely/);
  assert.match(lifecycleSh, /rollback verification was incomplete; protected backup preserved/);

  // verify.sh: Claude Code MCP verification parity
  assert.match(verifySh, /Claude Code MCP/);
  assert.match(verifySh, /--providers claude/);

  // PowerShell AST syntax check on modified PS1/PSM1 files (Windows only)
  if (process.platform === 'win32') {
    const psFiles = [
      join(REPO_ROOT, 'uninstall.ps1'),
      join(REPO_ROOT, 'scripts', 'lib', 'AfyxSkillLifecycle.psm1'),
    ];
    for (const file of psFiles) {
      assert.equal(existsSync(file), true);
      const out = execFileSync(
        'pwsh',
        [
          '-NoProfile',
          '-Command',
          `$errors = $null; [System.Management.Automation.Language.Parser]::ParseFile('${file.replace(/'/g, "''")}', [ref]$null, [ref]$errors) | Out-Null; if ($errors.Count -gt 0) { $errors | ForEach-Object { Write-Error $_.Message }; exit 1 }; Write-Output 'OK'`,
        ],
        { encoding: 'utf8', timeout: 15000 },
      );
      assert.equal(out.trim(), 'OK');
    }
  }
});
