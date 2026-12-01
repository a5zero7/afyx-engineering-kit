import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('../../', import.meta.url));
const windows = process.platform === 'win32';
function fixture(t) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'afyx-v135-native-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const profile = join(root, 'profile');
  const skills = join(profile, 'skills');
  const codex = join(profile, '.codex');
  const installRoot = join(profile, '.afyx');
  mkdirSync(codex, { recursive: true });
  mkdirSync(skills);
  const toolRoot = name => {
    const search = join(process.env.SystemRoot, 'System32', 'where.exe');
    const probe = spawnSync(search, [name + '.exe'], { encoding: 'utf8', timeout: 5000 });
    assert.equal(probe.status, 0, name + ' not available');
    return dirname(probe.stdout.trim().split(/\r?\n/)[0]);
  };
  const system = windows ? [join(process.env.SystemRoot, 'System32'),
    join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0'), toolRoot('git'), toolRoot('pwsh')]
    : ['/usr/bin', '/bin'];
  const env = { ...Object.fromEntries(['SystemRoot', 'ComSpec', 'PATHEXT'].filter(k => process.env[k]).map(k => [k, process.env[k]])),
    PATH: [dirname(process.execPath), ...system].join(delimiter), HOME: profile, USERPROFILE: profile,
    APPDATA: join(profile, 'AppData', 'Roaming'), LOCALAPPDATA: join(profile, 'AppData', 'Local'),
    AFYX_INSTALL_ROOT: installRoot, AFYX_CONTEXT_RUNTIME_ROOT: join(installRoot, 'context'),
    AFYX_GRAPH_RUNTIME_ROOT: join(installRoot, 'graph'), AFYX_FORGE_RUNTIME_ROOT: join(installRoot, 'forge'),
    AFYX_HOST_BRIDGE_RUNTIME_ROOT: join(installRoot, 'host-bridge'), AFYX_BACKUP_ROOT: join(root, 'backups'),
    CLAUDE_CONFIG_DIR: join(profile, '.claude'), AFYX_VSCODE_EXTENSIONS_DIR: join(profile, 'extensions'),
    CODEX_HOME: codex, CI: '1', NO_COLOR: '1', TEMP: root, TMP: root, TMPDIR: root,
  };
  const run = (script, args = [], legacy = false) => {
    const shell = windows ? legacy ? 'powershell.exe' : 'pwsh.exe' : 'bash';
    const command = join(repo, script + (windows ? '.ps1' : '.sh'));
    const result = spawnSync(shell, [...(windows ? ['-NoProfile', '-NonInteractive', '-File'] : []), command, ...args],
      { cwd: root, env, encoding: 'utf8', timeout: 90_000, maxBuffer: 2 * 1024 * 1024 });
    assert.ifError(result.error);
    return { status: result.status, output: result.stdout + '\n' + result.stderr };
  };
  return { root, skills, codex, env, run };
}

test('full uninstall continues core cleanup and reports partial when Codex CLI is absent', { timeout: 120_000 }, t => {
  const { root, skills, codex, env, run } = fixture(t);
  const selection = windows ? ['-Preset', 'custom', '-CustomComponent', 'afyx-efficient-coding,afyx-context',
    '-SkillsRoot', skills, '-SkipProviderConfiguration', '-Offline', '-SkipGraphPathUpdate'] :
    ['--preset', 'custom', '--custom-component', 'afyx-efficient-coding', '--custom-component', 'afyx-context',
      '--skills-root', skills, '--skip-provider-configuration', '--offline'];
  const installed = run('install', selection);
  assert.equal(installed.status, 0, installed.output);
  assert.ok(existsSync(env.AFYX_CONTEXT_RUNTIME_ROOT));
  const ownedSkill = join(skills, 'afyx-efficient-coding', 'SKILL.md');
  assert.ok(existsSync(ownedSkill));
  if (!windows) {
    const metadata = join(env.AFYX_CONTEXT_RUNTIME_ROOT, 'metadata.json');
    const originalReceipt = readFileSync(metadata);
    const receipt = JSON.parse(originalReceipt);
    receipt.source_revision = 'invalid-fixture-revision';
    writeFileSync(metadata, JSON.stringify(receipt));
    const verification = run('verify', ['--skills-root', skills, '--skip-provider-configuration']);
    assert.match(verification.output, /\[WARN\] Afyx Context Engine.*DRIFTED/i);
    writeFileSync(metadata, originalReceipt);
  }
  const codexConfig = join(codex, 'config.toml');
  const original = '[mcp_servers.afyx_graph]\ncommand = "fixture"\n\n[mcp_servers.foreign]\ncommand = "foreign"\n';
  writeFileSync(codexConfig, original);
  const args = windows ? ['-All', '-Provider', 'codex', '-SkillsRoot', skills, '-WorkspaceRoot', root, '-NonInteractive'] :
    ['--all', '--provider', 'codex', '--skills-root', skills, '--workspace-root', root, '--non-interactive'];
  const removed = run('uninstall', args);
  assert.notEqual(removed.status, 0, removed.output);
  assert.match(removed.output.replace(/\r?\n\s*\|\s*/g, ' '), /PARTIAL:[\s\S]*?independent\s+cleanup\s+completed/i);
  assert.equal(existsSync(ownedSkill), false);
  assert.equal(existsSync(env.AFYX_CONTEXT_RUNTIME_ROOT), false);
  assert.equal(readFileSync(codexConfig, 'utf8'), original);
});

test('PowerShell installer falls back to a Claude command when the Node probe fails', { skip: !windows }, t => {
  const { root, skills, env, run } = fixture(t);
  const bin = join(root, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'claude.cmd'), '@echo Claude Code fixture 2.1.333\r\n');
  writeFileSync(join(bin, 'node.cmd'), '@echo off\r\nif "%~2"=="--claude-host" exit /b 1\r\n"' + process.execPath + '" %*\r\n');
  env.PATH = bin + delimiter + env.PATH;
  const result = run('install', ['-Preset', 'minimal', '-Provider', 'claude', '-SkillsRoot', skills, '-ValidateOnly'], true);
  assert.equal(result.status, 0, result.output);
  assert.match(result.output, /\[HEALTHY\].*Claude.*CLI.*claude\.cmd/i);
});

test('A4-19/A4-20: native lifecycle projects workspace skills with only local Claude Code settings', { timeout: 120_000 }, t => {
  const { root, skills, env, run } = fixture(t);
  mkdirSync(env.CLAUDE_CONFIG_DIR, { recursive: true });
  writeFileSync(join(env.CLAUDE_CONFIG_DIR, 'settings.json'), '{}\n');
  const workspace = join(root, 'workspace');
  mkdirSync(workspace);
  const selection = windows
    ? ['-Provider', 'claude', '-ProviderScope', 'workspace', '-WorkspaceRoot', workspace, '-SkillsRoot', skills]
    : ['--provider', 'claude', '--provider-scope', 'workspace', '--workspace-root', workspace, '--skills-root', skills];
  const preset = windows ? ['-Preset', 'custom', '-CustomComponent', 'afyx-efficient-coding']
    : ['--preset', 'custom', '--custom-component', 'afyx-efficient-coding'];
  const installed = run('install', [...selection, ...preset, ...(windows
    ? ['-SkipGraphMcp', '-SkipGraphPathUpdate', '-Offline'] : ['--skip-graph-mcp', '--offline'])]);
  assert.equal(installed.status, 0, installed.output);
  const projected = join(workspace, '.claude', 'skills', 'afyx-efficient-coding', 'SKILL.md');
  assert.ok(existsSync(projected));
  const verified = run('verify', [...selection, ...preset]);
  assert.equal(verified.status, 0, verified.output);
  const removed = run('uninstall', [...selection, ...(windows
    ? ['-Component', 'afyx-efficient-coding', '-RemoveProviderConfiguration', '-NonInteractive']
    : ['--component', 'afyx-efficient-coding', '--remove-provider-configuration', '--non-interactive'])]);
  assert.equal(removed.status, 0, removed.output);
  assert.equal(existsSync(projected), false);
  assert.equal(readFileSync(join(env.CLAUDE_CONFIG_DIR, 'settings.json'), 'utf8'), '{}\n');
});
