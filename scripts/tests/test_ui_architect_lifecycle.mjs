import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const windows = process.platform === 'win32';
const evidenceRoot = process.env.AFYX_UI_ARCHITECT_EVIDENCE_ROOT;
const fixtureBase = evidenceRoot ? resolve(evidenceRoot) : tmpdir();
if (!existsSync(fixtureBase)) mkdirSync(fixtureBase, { recursive: true });
const fixtureRoot = join(realpathSync(fixtureBase), `lifecycle-${process.pid}`);
const commands = [];

function sha256(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

function run(script, args, env, label) {
  const absoluteScript = join(repoRoot, script);
  const executable = windows ? 'pwsh' : 'bash';
  const argv = windows
    ? ['-NoProfile', '-NonInteractive', '-File', absoluteScript, ...args]
    : [absoluteScript, ...args];
  const result = spawnSync(executable, argv, {
    cwd: repoRoot,
    env,
    encoding: 'utf8',
    timeout: 60_000,
    windowsHide: true,
  });
  const record = {
    label,
    command: [executable, ...argv],
    status: result.status,
    signal: result.signal,
    error: result.error?.message,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
  };
  commands.push(record);
  const logs = join(fixtureRoot, 'command-logs');
  mkdirSync(logs, { recursive: true });
  const serial = String(commands.length).padStart(2, '0');
  writeFileSync(join(logs, `${serial}-${label.replace(/[^a-z0-9]+/gi, '-')}.stdout.txt`), record.stdout);
  writeFileSync(join(logs, `${serial}-${label.replace(/[^a-z0-9]+/gi, '-')}.stderr.txt`), record.stderr);
  if (result.error) throw result.error;
  return record;
}

function installArgs(skillsRoot, components) {
  if (windows) return [
    '-SkillsRoot', skillsRoot,
    '-Preset', 'custom',
    '-CustomComponent', components.join(','),
    '-Provider', 'codex,antigravity,claude',
    '-ProviderScope', 'global',
    '-WorkspaceRoot', join(fixtureRoot, 'workspace'),
    '-SkipProviderConfiguration', '-Offline', '-NoBuildFallback', '-AllowDirtySource', '-SkipGraphPathUpdate',
  ];
  return [
    '--skills-root', skillsRoot,
    '--preset', 'custom',
    ...components.flatMap((id) => ['--custom-component', id]),
    '--provider', 'codex,antigravity,claude',
    '--provider-scope', 'global',
    '--workspace-root', join(fixtureRoot, 'workspace'),
    '--skip-provider-configuration', '--offline', '--no-build-fallback',
  ];
}

function verifyArgs(skillsRoot, components) {
  if (windows) return [
    '-SkillsRoot', skillsRoot,
    '-Preset', 'custom',
    '-CustomComponent', components.join(','),
    '-Provider', 'codex,antigravity,claude',
    '-ProviderScope', 'global',
    '-WorkspaceRoot', join(fixtureRoot, 'workspace'),
    '-SkipProviderConfiguration',
  ];
  return [
    '--skills-root', skillsRoot,
    '--preset', 'custom',
    ...components.flatMap((id) => ['--custom-component', id]),
    '--provider', 'codex,antigravity,claude',
    '--provider-scope', 'global',
    '--workspace-root', join(fixtureRoot, 'workspace'),
    '--skip-provider-configuration',
  ];
}

function environment(profile, temp) {
  const gemini = join(profile, '.gemini');
  const claude = join(profile, '.claude');
  return {
    ...process.env,
    HOME: profile,
    USERPROFILE: profile,
    APPDATA: join(profile, 'AppData', 'Roaming'),
    LOCALAPPDATA: join(profile, 'AppData', 'Local'),
    XDG_CONFIG_HOME: join(profile, '.config'),
    XDG_DATA_HOME: join(profile, '.local', 'share'),
    XDG_STATE_HOME: join(profile, '.local', 'state'),
    CODEX_HOME: join(profile, '.codex'),
    AFYX_GEMINI_HOME: gemini,
    CLAUDE_CONFIG_DIR: claude,
    AFYX_INSTALL_ROOT: join(profile, '.afyx'),
    AFYX_GRAPH_RUNTIME_ROOT: join(profile, '.afyx', 'graph'),
    AFYX_CONTEXT_RUNTIME_ROOT: join(profile, '.afyx', 'context'),
    AFYX_FORGE_RUNTIME_ROOT: join(profile, '.afyx', 'forge'),
    AFYX_HOST_BRIDGE_RUNTIME_ROOT: join(profile, '.afyx', 'host-bridge'),
    AFYX_BACKUP_ROOT: join(fixtureRoot, 'backups'),
    AFYX_CONTEXT_OPT_IN: '0',
    TEMP: temp,
    TMP: temp,
    TMPDIR: temp,
    CI: '1',
  };
}

function skillRoots(profile, canonical) {
  return [
    canonical,
    join(profile, '.codex', 'skills'),
    join(profile, '.gemini', 'config', 'skills'),
    join(profile, '.gemini', 'antigravity-cli', 'skills'),
    join(profile, '.gemini', 'antigravity', 'skills'),
    join(profile, '.claude', 'skills'),
  ];
}

function assertCommand(result, expected, context) {
  assert.equal(result.status, expected, `${context}\nexit=${result.status}\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`);
}

test('selected UI Architect install, verification, repair/update, projections, and safe uninstall', { timeout: 180_000 }, (t) => {
  assert.equal(existsSync(fixtureRoot), false, `Refusing to reuse an existing task fixture: ${fixtureRoot}`);
  mkdirSync(fixtureRoot, { recursive: true });
  if (!evidenceRoot) t.after(() => rmSync(fixtureRoot, { recursive: true, force: true }));

  const profile = join(fixtureRoot, 'profile');
  const temp = join(fixtureRoot, 'temp');
  const workspace = join(fixtureRoot, 'workspace');
  const canonical = join(fixtureRoot, 'skills');
  for (const path of [profile, temp, workspace, canonical]) mkdirSync(path, { recursive: true });
  const env = environment(profile, temp);
  const foreignSkill = join(canonical, 'foreign-skill', 'SKILL.md');
  const foreignConfig = [
    join(profile, '.codex', 'config.toml'),
    join(profile, '.gemini', 'antigravity', 'mcp_config.json'),
    join(profile, '.claude', '.claude.json'),
  ];
  for (const path of foreignConfig) {
    mkdirSync(dirname(path), { recursive: true });
    const content = path.endsWith('.toml')
      ? '# synthetic foreign provider configuration\n[mcp_servers.foreign]\ncommand = "foreign"\n'
      : JSON.stringify({ mcpServers: { foreign: { command: 'foreign', args: [] } } }, null, 2) + '\n';
    writeFileSync(path, content);
  }
  mkdirSync(dirname(foreignSkill), { recursive: true });
  writeFileSync(foreignSkill, '# Synthetic foreign skill\n');
  const protectedHashes = new Map([...foreignConfig, foreignSkill].map((path) => [path, sha256(path)]));
  const roots = skillRoots(profile, canonical);
  const selected = ['afyx-efficient-coding', 'afyx-ui-architect'];

  const install = run('install.' + (windows ? 'ps1' : 'sh'), installArgs(canonical, selected), env, 'custom install with explicit UI Architect selection');
  assertCommand(install, 0, 'Selected UI Architect install must succeed');
  const source = join(repoRoot, 'skills', 'afyx-ui-architect', 'SKILL.md');
  const sourceDigest = sha256(source);
  for (const root of roots) {
    const target = join(root, 'afyx-ui-architect');
    assert.equal(existsSync(join(target, 'SKILL.md')), true, `Missing provider projection: ${target}`);
    assert.equal(sha256(join(target, 'SKILL.md')), sourceDigest, `Content mismatch at ${target}`);
    assert.equal(existsSync(join(target, '.afyx-install.json')), true, `Missing AFYX ownership marker: ${target}`);
  }

  const verify = run('verify.' + (windows ? 'ps1' : 'sh'), verifyArgs(canonical, selected), env, 'verification with identical effective custom selection');
  assertCommand(verify, 0, 'Selected UI Architect verify must succeed');
  assert.match(verify.stdout + verify.stderr, /Afyx UI Architect/);

  const beforeRepair = roots.map((root) => sha256(join(root, 'afyx-ui-architect', 'SKILL.md')));
  for (const root of roots) rmSync(join(root, 'afyx-ui-architect'), { recursive: true, force: true });
  const missingVerify = run('verify.' + (windows ? 'ps1' : 'sh'), verifyArgs(canonical, selected), env, 'selected UI Architect removed to prove verification fails closed');
  assert.notEqual(missingVerify.status, 0, 'Selected missing UI Architect must fail verification');
  assert.match(missingVerify.stdout + missingVerify.stderr, /afyx-ui-architect|UI Architect/i);

  const updateArgs = windows
    ? ['-SkillsRoot', canonical, '-SkipSelfUpdate', '-Preset', 'custom', '-CustomComponent', selected.join(','),
      '-Provider', 'codex,antigravity,claude', '-ProviderScope', 'global', '-WorkspaceRoot', workspace,
      '-SkipProviderConfiguration', '-Offline', '-NoBuildFallback', '-AllowDirtySource', '-SkipGraphPathUpdate']
    : ['--skills-root', canonical, '--skip-self-update', '--preset', 'custom', ...selected.flatMap((id) => ['--custom-component', id]),
      '--provider', 'codex,antigravity,claude', '--provider-scope', 'global', '--workspace-root', workspace,
      '--skip-provider-configuration', '--offline', '--no-build-fallback'];
  const repaired = run('update.' + (windows ? 'ps1' : 'sh'), updateArgs, env, 'selected missing UI Architect repair through update lifecycle');
  assertCommand(repaired, 0, 'Update must restore the selected UI Architect skill and projections');
  assertCommand(run('verify.' + (windows ? 'ps1' : 'sh'), verifyArgs(canonical, selected), env, 'verify after update repair'), 0, 'Verify after update repair must pass');
  assert.deepEqual(roots.map((root) => sha256(join(root, 'afyx-ui-architect', 'SKILL.md'))), beforeRepair, 'Repair must restore identical content in every provider root');

  const idempotent = run('install.' + (windows ? 'ps1' : 'sh'), installArgs(canonical, selected), env, 'repeated install is idempotent');
  assertCommand(idempotent, 0, 'Repeated install must pass');
  assert.deepEqual(roots.map((root) => sha256(join(root, 'afyx-ui-architect', 'SKILL.md'))), beforeRepair, 'Repeated install must not duplicate or drift projections');

  const targetedUninstallArgs = windows
    ? ['-SkillsRoot', canonical, '-SelectedComponent', 'afyx-ui-architect', '-Provider', 'codex,antigravity,claude', '-ProviderScope', 'global', '-WorkspaceRoot', workspace, '-NonInteractive']
    : ['--skills-root', canonical, '--component', 'afyx-ui-architect', '--provider', 'codex,antigravity,claude', '--provider-scope', 'global', '--workspace-root', workspace, '--non-interactive'];
  assertCommand(run('uninstall.' + (windows ? 'ps1' : 'sh'), targetedUninstallArgs, env, 'targeted UI Architect uninstall'), 0, 'Targeted UI Architect uninstall must pass');
  for (const root of roots) assert.equal(existsSync(join(root, 'afyx-ui-architect')), false, `UI Architect remains at ${root}`);
  assert.equal(existsSync(join(canonical, 'afyx-efficient-coding', 'SKILL.md')), true, 'Targeted uninstall must preserve another AFYX skill');
  for (const [path, digest] of protectedHashes) assert.equal(sha256(path), digest, `Foreign file changed: ${path}`);

  const restore = run('install.' + (windows ? 'ps1' : 'sh'), installArgs(canonical, selected), env, 'restore before full-uninstall acceptance');
  assertCommand(restore, 0, 'Restore selected skills before full uninstall must pass');
  const fullUninstallArgs = windows
    ? ['-SkillsRoot', canonical, '-All', '-Provider', 'codex,antigravity,claude', '-ProviderScope', 'global', '-WorkspaceRoot', workspace, '-NonInteractive']
    : ['--skills-root', canonical, '--all', '--provider', 'codex,antigravity,claude', '--provider-scope', 'global', '--workspace-root', workspace, '--non-interactive'];
  const fullUninstall = run('uninstall.' + (windows ? 'ps1' : 'sh'), fullUninstallArgs, env, 'full authorized uninstall in synthetic isolated profiles');
  assertCommand(fullUninstall, 0, 'Full isolated uninstall must pass');
  for (const root of roots) {
    assert.equal(existsSync(join(root, 'afyx-ui-architect')), false, `Full uninstall left UI Architect in ${root}`);
    assert.equal(existsSync(join(root, 'afyx-efficient-coding')), false, `Full uninstall left Efficient Coding in ${root}`);
  }
  for (const [path, digest] of protectedHashes) assert.equal(sha256(path), digest, `Full uninstall changed foreign file: ${path}`);

  const receipt = {
    schema: 'afyx-ui-architect-lifecycle-acceptance/v1',
    platform: process.platform,
    sourceRevision: spawnSync('git', ['rev-parse', 'HEAD'], { cwd: repoRoot, encoding: 'utf8' }).stdout.trim(),
    selectedComponents: selected,
    providerRoots: roots,
    uiSkillSourceSha256: sourceDigest,
    providerSkillSha256: beforeRepair,
    foreignFileSha256: Object.fromEntries(protectedHashes),
    commands: commands.map(({ label, command, status, signal, error }) => ({ label, command, status, signal, error })),
  };
  writeFileSync(join(fixtureRoot, 'lifecycle-acceptance.json'), JSON.stringify(receipt, null, 2) + '\n');
  for (const [index, command] of commands.entries()) {
    writeFileSync(join(fixtureRoot, `command-${String(index + 1).padStart(2, '0')}.stdout.txt`), command.stdout);
    writeFileSync(join(fixtureRoot, `command-${String(index + 1).padStart(2, '0')}.stderr.txt`), command.stderr);
  }
});

test('unselected optional UI Architect stays absent and is non-fatal to verify and doctor', { timeout: 90_000 }, (t) => {
  const root = join(fixtureRoot, 'optional-ui-architect');
  mkdirSync(root, { recursive: true });
  if (!evidenceRoot) t.after(() => rmSync(root, { recursive: true, force: true }));
  const profile = join(root, 'profile'); const temp = join(root, 'temp'); const skills = join(root, 'skills');
  for (const path of [profile, temp, skills, join(root, 'workspace')]) mkdirSync(path, { recursive: true });
  const env = environment(profile, temp);
  const installOptions = windows
    ? ['-SkillsRoot', skills, '-Preset', 'minimal', '-SkipProviderConfiguration', '-Offline', '-NoBuildFallback', '-AllowDirtySource']
    : ['--skills-root', skills, '--preset', 'minimal', '--skip-provider-configuration', '--offline', '--no-build-fallback'];
  assertCommand(run('install.' + (windows ? 'ps1' : 'sh'), installOptions, env, 'minimal installation without UI Architect selection'), 0, 'Minimal install must pass without implicitly selecting UI Architect');
  const verifyOptions = windows
    ? ['-SkillsRoot', skills, '-Preset', 'minimal', '-SkipProviderConfiguration']
    : ['--skills-root', skills, '--preset', 'minimal', '--skip-provider-configuration'];
  const verify = run('verify.' + (windows ? 'ps1' : 'sh'), verifyOptions, env, 'minimal verify with optional UI Architect absent');
  assertCommand(verify, 0, 'Optional UI Architect absence must not fail verify');
  assert.equal(existsSync(join(skills, 'afyx-ui-architect')), false, 'Minimal preset must not install opt-in UI Architect');
  assert.match(verify.stdout + verify.stderr, /Afyx UI Architect.*not installed \(optional\)/i);
  const doctorArgs = windows ? ['-SkillsRoot', skills] : ['--skills-root', skills];
  const doctor = run(windows ? 'scripts/afyx-doctor.ps1' : 'scripts/afyx-doctor.sh', doctorArgs, env, 'doctor with optional UI Architect absent');
  assertCommand(doctor, 0, 'Doctor must treat absent optional UI Architect as informational');
  assert.match(doctor.stdout + doctor.stderr, /Afyx UI Architect.*not installed \(optional\)/i);
});

// pyenv-win exposes only a python.bat shim, which spawn cannot start; ask the shell for the real interpreter.
function windowsPython() {
  if (!spawnSync('python.exe', ['--version'], { windowsHide: true }).error) return 'python.exe';
  const probe = spawnSync('cmd.exe', ['/d', '/c', 'python -c "import sys; print(sys.executable)"'],
    { encoding: 'utf8', windowsHide: true, windowsVerbatimArguments: true });
  return probe.stdout?.trim() || 'python.exe';
}

test('automated TUI custom selection installs and verifies only UI Architect', { timeout: 120_000 }, (t) => {
  if (!evidenceRoot) t.after(() => rmSync(fixtureRoot, { recursive: true, force: true }));
  const output = join(fixtureRoot, 'tui'); mkdirSync(output, { recursive: true });
  const python = process.env.PYTHON_EXECUTABLE || (process.platform === 'win32' ? windowsPython() : 'python3');
  const args = ['scripts/tests/run_installer_acceptance.py', '--output', output, '--source', repoRoot, '--cases', 'custom-ui'];
  const result = spawnSync(python, args, { cwd: repoRoot, env: process.env, encoding: 'utf8', timeout: 90_000, windowsHide: true });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, `TUI PTY acceptance failed\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`);
  const acceptancePath = join(output, 'acceptance-result.json');
  assert.equal(existsSync(acceptancePath), true, 'PTY acceptance receipt must exist');
  const receipt = JSON.parse(readFileSync(acceptancePath, 'utf8'));
  assert.equal(receipt.cases[0].case, 'custom-ui');
  assert.deepEqual(receipt.cases[0].selectedComponents, ['afyx-ui-architect']);
  assert.match(receipt.cases[0].status, /PASS|SUCCESS/i);
});
