// B03: every backup resolver refuses the real profile store inside a test runner, and every
// non-Node test entrypoint that executes a backup writer declares an isolation mechanism.
// Resolution-only probes: nothing here creates a backup.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const TESTS = join(ROOT, 'scripts', 'tests');

function cleanEnv(extra) {
  const env = { ...process.env };
  for (const key of ['NODE_TEST_CONTEXT', 'PYTEST_CURRENT_TEST', 'VITEST', 'AFYX_TEST_RUNNER',
    'AFYX_BACKUP_ROOT', 'AFYX_ALLOW_PRODUCTION_BACKUP_IN_TEST']) delete env[key];
  return { ...env, ...extra };
}

function withTempHome(t) {
  const home = mkdtempSync(join(tmpdir(), 'afyx-b03-home-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  return home;
}

// A HOME outside the child's effective temporary directory, without touching a real
// profile: both are disposable, and the child's TEMP/TMP/TMPDIR point at the sibling.
function productionLike(t) {
  const home = withTempHome(t);
  const temp = withTempHome(t);
  return { USERPROFILE: home, HOME: home, TEMP: temp, TMP: temp, TMPDIR: temp };
}

test('B03 Node resolver: generic AFYX_TEST_RUNNER marker refuses a non-temporary default store', (t) => {
  const moduleUrl = pathToFileURL(join(ROOT, 'scripts', 'afyx-provider-backup.mjs')).href;
  const probe = (env) => spawnSync(process.execPath, ['--input-type=module', '-e',
    `import { getProviderBackupRoot } from ${JSON.stringify(moduleUrl)}; console.log(getProviderBackupRoot());`],
  { encoding: 'utf8', env: cleanEnv(env) });
  const home = withTempHome(t);
  const outside = productionLike(t);

  const refused = probe({ AFYX_TEST_RUNNER: '1', ...outside });
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /BACKUP_TEST_ISOLATION_REQUIRED/);
  const temporary = probe({ AFYX_TEST_RUNNER: '1', USERPROFILE: home, HOME: home });
  assert.equal(temporary.status, 0, temporary.stderr);
  assert.equal(temporary.stdout.trim().toLowerCase(), join(home, '.afyx', 'backups').toLowerCase());
  const explicit = probe({ AFYX_TEST_RUNNER: '1', ...outside, AFYX_BACKUP_ROOT: join(home, 'explicit') });
  assert.equal(explicit.status, 0, explicit.stderr);
  // Outside a test runner the production default is untouched.
  const production = probe(outside);
  assert.equal(production.status, 0, production.stderr);
});

test('B03 PowerShell resolver: Get-AfyxBackupRoot enforces the same contract', (t) => {
  const shell = ['pwsh', 'powershell'].find((candidate) => !spawnSync(candidate, ['-NoProfile', '-Command', 'exit 0']).error);
  if (!shell) { t.skip('PowerShell unavailable'); return; }
  const home = withTempHome(t);
  const modulePath = join(ROOT, 'scripts', 'lib', 'AfyxSkillLifecycle.psm1').replace(/'/g, "''");
  const probe = (env) => spawnSync(shell, ['-NoProfile', '-NonInteractive', '-Command',
    `$m = Import-Module '${modulePath}' -Force -PassThru -DisableNameChecking; & $m { Get-AfyxBackupRoot }`],
  { encoding: 'utf8', env: cleanEnv(env) });

  const outside = productionLike(t);

  const refused = probe({ AFYX_TEST_RUNNER: '1', ...outside });
  assert.notEqual(refused.status, 0);
  assert.match(refused.stdout + refused.stderr, /BACKUP_TEST_ISOLATION_REQUIRED/);
  for (const marker of ['NODE_TEST_CONTEXT', 'PYTEST_CURRENT_TEST', 'VITEST']) {
    assert.notEqual(probe({ [marker]: 'x', ...outside }).status, 0, marker);
  }
  const temporary = probe({ AFYX_TEST_RUNNER: '1', USERPROFILE: home, HOME: home });
  assert.equal(temporary.status, 0, temporary.stderr);
  assert.equal(temporary.stdout.trim().toLowerCase(), join(home, '.afyx', 'backups').toLowerCase());
  assert.equal(probe({ AFYX_TEST_RUNNER: '1', ...outside, AFYX_BACKUP_ROOT: join(home, 'x') }).status, 0);
  assert.equal(probe(outside).status, 0);
});

test('B03 Bash resolver: backup and purge paths enforce the same contract', (t) => {
  const bash = (process.platform === 'win32'
    ? ['C:\\Program Files\\Git\\bin\\bash.exe', 'C:\\Program Files\\Git\\usr\\bin\\bash.exe'] : ['bash'])
    .find((candidate) => { const p = spawnSync(candidate, ['-c', 'true']); return !p.error && p.status === 0; });
  if (!bash) { t.skip('bash unavailable'); return; }
  const lib = readFileSync(join(ROOT, 'scripts', 'lib', 'afyx-skill-lifecycle.sh'), 'utf8');
  for (const fn of ['afyx_backup_skill', 'afyx_purge_skill_backups']) {
    const body = lib.slice(lib.indexOf(`${fn}() (`), lib.indexOf('\n)', lib.indexOf(`${fn}() (`)));
    assert.match(body, /afyx_assert_backup_isolation \|\| exit 1/, `${fn} must assert isolation before touching the store`);
  }
  const libPath = join(ROOT, 'scripts', 'lib', 'afyx-skill-lifecycle.sh').replace(/\\/g, '/');
  const probe = (home, extra = {}) => spawnSync(bash, ['-c', `. "${libPath}" && afyx_assert_backup_isolation`],
    { encoding: 'utf8', env: cleanEnv({ HOME: home, ...extra }) });
  const refused = probe('/home/afyx-production-like', { AFYX_TEST_RUNNER: '1' });
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /BACKUP_TEST_ISOLATION_REQUIRED/);
  assert.equal(probe('/tmp/afyx-b03-home', { AFYX_TEST_RUNNER: '1' }).status, 0);
  assert.equal(probe('/home/afyx-production-like', { AFYX_TEST_RUNNER: '1', AFYX_BACKUP_ROOT: '/tmp/afyx-b03-explicit' }).status, 0);
  assert.equal(probe('/home/afyx-production-like').status, 0);
});

// Non-Node entrypoints have no native runner marker: each one that executes a backup writer
// must declare isolation itself, or be listed here with the reason it cannot write.
const EXECUTES_WRITER = /(?:subprocess|spawnSync|execFile|&\s*["'$(]|\bbash\b|\bpwsh\b|powershell)[\s\S]*?(?:install|uninstall|update)\.(?:ps1|sh)|afyx-(?:mcp|provider|claude|claude-desktop|workflow)-integration\.mjs|AfyxSkillLifecycle|afyx-skill-lifecycle\.sh|afyx-provider-backup\.mjs/;
const DECLARES_ISOLATION = /AFYX_BACKUP_ROOT|backupRoot|USERPROFILE|["']HOME["']|\bHOME=|\$env:HOME|HOME\s*:/;
const READ_ONLY_ENTRYPOINTS = new Map([
  ['test_claude_installer_detection.ps1', 'runs install.ps1 only with -WhatIf'],
  ['test_tb7_platform_contract.py', 'imports adapter metadata; lifecycle probe asserts changed=false for unknown/duplicate providers'],
  ['test_context_companion_contract.py', 'reads installer source text only'],
  ['test_provider_toml_differential.py', 'imports the pure parseToml function only; no backup is created'],
]);

test('B03 contract: every non-Node test entrypoint that executes a backup writer declares isolation', () => {
  const offenders = [];
  for (const name of readdirSync(TESTS).filter((entry) => /^test_.*\.(py|ps1|sh)$/.test(entry)).sort()) {
    const text = readFileSync(join(TESTS, name), 'utf8');
    if (!EXECUTES_WRITER.test(text) || DECLARES_ISOLATION.test(text)) continue;
    if (!READ_ONLY_ENTRYPOINTS.has(name)) offenders.push(name);
  }
  assert.deepEqual(offenders, [], 'declare AFYX_BACKUP_ROOT or a temporary HOME/USERPROFILE, or document why the entrypoint cannot write');
  for (const name of READ_ONLY_ENTRYPOINTS.keys()) {
    assert.ok(readdirSync(TESTS).includes(name), `stale read-only exemption: ${name}`);
  }
});

test('B03 contract: CI workflows running non-Node installer tests export the generic test marker', () => {
  for (const workflow of ['ci.yml', 'installer-ux.yml']) {
    const text = readFileSync(join(ROOT, '.github', 'workflows', workflow), 'utf8');
    assert.match(text, /^env:\n(?:  .*\n)*?  AFYX_TEST_RUNNER: '1'$/m, workflow);
  }
});
