// B03: every backup resolver refuses the real profile store inside a test runner, and every
// non-Node test entrypoint that executes a backup writer declares an isolation mechanism.
// Resolution-only probes: nothing here creates a backup.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, unlinkSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const TESTS = join(ROOT, 'scripts', 'tests');

function cleanEnv(extra) {
  const env = { ...process.env };
  for (const key of ['NODE_TEST_CONTEXT', 'PYTEST_CURRENT_TEST', 'VITEST', 'AFYX_TEST_RUNNER',
    'AFYX_BACKUP_ROOT', 'AFYX_ALLOW_PRODUCTION_BACKUP_IN_TEST']) delete env[key];
  return { ...env, ...extra };
}

// Filesystem identity of a possibly not-yet-created path: the deepest existing ancestor is
// resolved natively (long names, junctions/symlinks), then case-folded on Windows.
function pathIdentity(path) {
  let ancestor = resolve(path);
  const rest = [];
  while (!existsSync(ancestor) && dirname(ancestor) !== ancestor) {
    rest.unshift(basename(ancestor));
    ancestor = dirname(ancestor);
  }
  const physical = join(realpathSync.native(ancestor), ...rest);
  return process.platform === 'win32' ? physical.toLowerCase() : physical;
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
  assert.equal(pathIdentity(temporary.stdout.trim()), pathIdentity(join(home, '.afyx', 'backups')));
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
  // .NET expands 8.3 short names (runner~1 -> runneradmin): compare filesystem identity.
  assert.equal(pathIdentity(temporary.stdout.trim()), pathIdentity(join(home, '.afyx', 'backups')));
  // A junction is an alias of the same directory, like an 8.3 spelling: same identity.
  const alias = join(withTempHome(t), 'alias');
  symlinkSync(home, alias, 'junction');
  t.after(() => { try { unlinkSync(alias); } catch { /* not created */ } });
  const aliased = probe({ AFYX_TEST_RUNNER: '1', USERPROFILE: alias, HOME: alias });
  assert.equal(aliased.status, 0, aliased.stderr);
  assert.equal(pathIdentity(aliased.stdout.trim()), pathIdentity(join(home, '.afyx', 'backups')));
  assert.equal(probe({ AFYX_TEST_RUNNER: '1', ...outside, AFYX_BACKUP_ROOT: join(home, 'x') }).status, 0);
  assert.equal(probe(outside).status, 0);
});

// C1: the guard compares filesystem identity, never spelling. A HOME spelled inside the
// child's TEMP but aliased (junction/symlink) to a directory outside it is refused, and a
// drive/filesystem root is never accepted as a temporary boundary. Both directories are
// disposable; the child's TEMP/TMP/TMPDIR point at the first one only.
function aliasedEscape(t) {
  const temp = withTempHome(t);
  const outside = withTempHome(t);
  const home = join(temp, 'alias-home');
  symlinkSync(outside, home, 'junction');
  t.after(() => { try { unlinkSync(home); } catch { /* not created */ } });
  return { escape: { USERPROFILE: home, HOME: home, TEMP: temp, TMP: temp, TMPDIR: temp },
    inside: { USERPROFILE: join(temp, 'home'), HOME: join(temp, 'home'), TEMP: temp, TMP: temp, TMPDIR: temp } };
}

function driveRootTemp(t) {
  const home = withTempHome(t);
  // Both separators: with only '/', a Windows path never matched and TEMP became empty.
  const root = resolve(home).slice(0, resolve(home).length - resolve(home).replace(/^([A-Za-z]:)?[\\/]/, '').length);
  return { USERPROFILE: home, HOME: home, TEMP: root, TMP: root, TMPDIR: root };
}

test('C1 Node resolver: identity comparison refuses aliased escapes and drive-root temp', (t) => {
  const moduleUrl = pathToFileURL(join(ROOT, 'scripts', 'afyx-provider-backup.mjs')).href;
  const probe = (env) => spawnSync(process.execPath, ['--input-type=module', '-e',
    `import { getProviderBackupRoot } from ${JSON.stringify(moduleUrl)}; console.log(getProviderBackupRoot());`],
  { encoding: 'utf8', env: cleanEnv({ AFYX_TEST_RUNNER: '1', ...env }) });
  const { escape, inside } = aliasedEscape(t);
  const escaped = probe(escape);
  assert.notEqual(escaped.status, 0, 'junction spelled under TEMP but resolving outside it');
  assert.match(escaped.stderr, /BACKUP_TEST_ISOLATION_REQUIRED/);
  assert.equal(probe(inside).status, 0, 'a plain HOME under TEMP stays accepted');
  const rooted = probe(driveRootTemp(t));
  assert.notEqual(rooted.status, 0, 'a filesystem root is never a temporary boundary');
  assert.match(rooted.stderr, /BACKUP_TEST_ISOLATION_REQUIRED/);
});

test('C1 PowerShell resolver: identity comparison refuses aliased escapes and drive-root temp', (t) => {
  const shells = ['pwsh', 'powershell'].filter((candidate) => !spawnSync(candidate, ['-NoProfile', '-Command', 'exit 0']).error);
  if (!shells.length) { t.skip('PowerShell unavailable'); return; }
  const modulePath = join(ROOT, 'scripts', 'lib', 'AfyxSkillLifecycle.psm1').replace(/'/g, "''");
  const { escape, inside } = aliasedEscape(t);
  const rooted = driveRootTemp(t);
  // Containment: a PowerShell child that cannot use TEMP falls back to its working
  // directory, so every probe runs from a disposable cwd and never from the repository.
  const cwd = withTempHome(t);
  for (const shell of shells) {
    const probe = (env) => spawnSync(shell, ['-NoProfile', '-NonInteractive', '-Command',
      `$m = Import-Module '${modulePath}' -Force -PassThru -DisableNameChecking; & $m { Get-AfyxBackupRoot }`],
    { encoding: 'utf8', cwd, env: cleanEnv({ AFYX_TEST_RUNNER: '1', ...env }) });
    const escaped = probe(escape);
    assert.notEqual(escaped.status, 0, `${shell}: junction spelled under TEMP but resolving outside it`);
    assert.match(escaped.stdout + escaped.stderr, /BACKUP_TEST_ISOLATION_REQUIRED/, shell);
    const accepted = probe(inside);
    assert.equal(accepted.status, 0, `${shell}: ${accepted.stderr}`);
    const root = probe(rooted);
    assert.notEqual(root.status, 0, `${shell}: a filesystem root is never a temporary boundary`);
    assert.match(root.stdout + root.stderr, /BACKUP_TEST_ISOLATION_REQUIRED/, shell);
  }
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

// Git Bash receives HOME in drive form (/c/...) when it is not under the /tmp mount
// spelling, e.g. GitHub runners where TEMP is an 8.3 short name; TEMP/TMP stay /tmp or
// native C:\. Variables are exported inside the shell so MSYS startup conversion cannot
// normalize them away; they are passed as arguments, never interpolated.
test('B03 Bash resolver: path identity across Windows/MSYS spellings and boundaries', (t) => {
  const bash = (process.platform === 'win32'
    ? ['C:\\Program Files\\Git\\bin\\bash.exe', 'C:\\Program Files\\Git\\usr\\bin\\bash.exe'] : ['bash'])
    .find((candidate) => { const p = spawnSync(candidate, ['-c', 'true']); return !p.error && p.status === 0; });
  if (!bash) { t.skip('bash unavailable'); return; }
  const libPath = join(ROOT, 'scripts', 'lib', 'afyx-skill-lifecycle.sh').replace(/\\/g, '/');
  const script = 'unset AFYX_BACKUP_ROOT AFYX_ALLOW_PRODUCTION_BACKUP_IN_TEST TMPDIR; '
    + 'export AFYX_TEST_RUNNER=1 HOME="$2" TEMP="$3" TMP="$3"; . "$1" && afyx_assert_backup_isolation';
  const guard = (home, temp) => spawnSync(bash, ['-c', script, 'afyx-b03', libPath, home, temp],
    { encoding: 'utf8', env: cleanEnv({}) });
  const expectGuard = (label, home, temp, accepted) => {
    const result = guard(home, temp);
    assert.equal(result.status, accepted ? 0 : 1, `${label}: HOME=${home} TEMP=${temp}\n${result.stderr}`);
    if (!accepted) assert.match(result.stderr, /BACKUP_TEST_ISOLATION_REQUIRED/, label);
  };

  const base = mkdtempSync(join(tmpdir(), 'afyx b03 identity '));
  const alias = join(base, 'alias');
  t.after(() => {
    try { unlinkSync(alias); } catch { /* not created */ }
    // Never recurse while the link to the repository could still be followed.
    if (!existsSync(alias)) rmSync(base, { recursive: true, force: true });
  });
  mkdirSync(join(base, 'home'));
  symlinkSync(ROOT, alias, process.platform === 'win32' ? 'junction' : 'dir');
  // Boundary cases need roots outside every system temporary directory: the repository
  // hosts them as never-created paths (identity resolution only; nothing is written).
  const fakeTemp = join(ROOT, 'scripts');
  const outsideHome = (name) => join(ROOT, name, 'home');

  if (process.platform === 'win32') {
    const drive = (path) => `/${path[0].toLowerCase()}${path.slice(2).replace(/\\/g, '/')}`;
    const temp = tmpdir();
    expectGuard('CI shape: drive HOME, mount TEMP', `${drive(base)}/home`, '/tmp', true);
    expectGuard('drive HOME, native TEMP', `${drive(base)}/home`, temp, true);
    expectGuard('native HOME with spaces, mount TEMP', join(base, 'home'), '/tmp', true);
    expectGuard('case-different drive HOME', `${drive(base).toUpperCase().replace(/^\/C\//, '/c/')}/home`, '/tmp', true);
    expectGuard('case-different native TEMP', `${drive(base)}/home`, temp.toUpperCase(), true);
    expectGuard('missing HOME leaf under TEMP', `${drive(base)}/not-created/yet`, temp, true);
    expectGuard('TEMP root itself with a missing leaf', drive(outsideHome('scripts/not-created')), fakeTemp, true);
    expectGuard('similar-prefix sibling outside TEMP', drive(outsideHome('scripts-evil')), fakeTemp, false);
    expectGuard('parent traversal out of TEMP', `${drive(base)}/home/${'../'.repeat(12)}Windows`, temp, false);
    expectGuard('traversal through a missing component', `${drive(base)}/missing/../../x`, temp, false);
    expectGuard('junction alias escaping TEMP', `${drive(base)}/alias/home`, temp, false);
    expectGuard('missing TEMP root is not trusted', outsideHome('missing-temp'), join(ROOT, 'missing-temp'), false);
    expectGuard('drive root is never a temporary root', drive(outsideHome('x')), `${ROOT[0]}:\\`, false);
    expectGuard('production profile', drive(homedir()), temp, false);
    expectGuard('relative HOME fails closed', 'relative/home', temp, false);
  } else {
    expectGuard('HOME under TEMP', join(base, 'home'), tmpdir(), true);
    expectGuard('missing HOME leaf under TEMP', join(base, 'not-created', 'yet'), tmpdir(), true);
    expectGuard('TEMP root itself with a missing leaf', join(fakeTemp, 'not-created', 'home'), fakeTemp, true);
    expectGuard('similar-prefix sibling outside TEMP', outsideHome('scripts-evil'), fakeTemp, false);
    expectGuard('parent traversal out of TEMP', `${base}/home/${'../'.repeat(12)}etc`, fakeTemp, false);
    expectGuard('traversal through a missing component', `${fakeTemp}/missing/../../x`, fakeTemp, false);
    expectGuard('symlink alias escaping TEMP', join(alias, 'home'), base, false);
    expectGuard('missing TEMP root is not trusted', outsideHome('missing-temp'), join(ROOT, 'missing-temp'), false);
    expectGuard('filesystem root is never a temporary root', outsideHome('x'), '/', false);
    // macOS volumes are case-insensitive by default, so only Linux asserts case sensitivity.
    if (process.platform === 'linux') expectGuard('POSIX paths stay case sensitive', join(fakeTemp.toUpperCase(), 'home'), fakeTemp, false);
    expectGuard('relative HOME fails closed', 'relative/home', fakeTemp, false);
  }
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

// Workflow-level (top-level `env:`) declaration, independent of the checkout's line endings.
function declaresWorkflowTestMarker(text) {
  return /^env:\n(?:  .*\n)*?  AFYX_TEST_RUNNER: '1'$/m.test(text.replace(/\r\n?/g, '\n'));
}

test('B03 contract: workflow marker detection is line-ending independent and exact', () => {
  const lf = "name: x\npermissions:\n  contents: read\nenv:\n  # comment\n  AFYX_TEST_RUNNER: '1'\njobs: {}\n";
  assert.equal(declaresWorkflowTestMarker(lf), true, 'LF');
  assert.equal(declaresWorkflowTestMarker(lf.replace(/\n/g, '\r\n')), true, 'CRLF');
  assert.equal(declaresWorkflowTestMarker(lf.replace("  AFYX_TEST_RUNNER: '1'\n", '')), false, 'missing marker');
  for (const value of ["'0'", "'11'", "''", 'true', "'1' # x"]) {
    assert.equal(declaresWorkflowTestMarker(lf.replace("'1'", value)), false, `incorrect value ${value}`);
  }
  const jobLevel = "name: x\njobs:\n  a:\n    env:\n      AFYX_TEST_RUNNER: '1'\n";
  assert.equal(declaresWorkflowTestMarker(jobLevel), false, 'job-level env is not workflow-level');
});

test('B03 contract: CI workflows running non-Node installer tests export the generic test marker', () => {
  for (const workflow of ['ci.yml', 'installer-ux.yml']) {
    const text = readFileSync(join(ROOT, '.github', 'workflows', workflow), 'utf8');
    assert.equal(declaresWorkflowTestMarker(text), true, workflow);
  }
});
