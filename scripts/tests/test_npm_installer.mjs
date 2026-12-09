import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { delimiter, dirname, join, normalize } from 'node:path';
import './test_macos_installer_parity.mjs';
import {
  getPackageVersion,
  getHelpText,
  parseCliArgs,
  buildSubprocessCall,
  subprocessEnvironment,
  COMMAND_ALLOWED_OPTIONS,
  PACKAGE_ROOT,
} from '../afyx-npm-installer.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

function installerTestEnvironment(env = process.env) {
  const windows = process.platform === 'win32';
  const isPath = key => windows ? key.toLowerCase() === 'path' : key === 'PATH';
  const entries = Object.entries(env);
  const pathValues = entries.filter(([key]) => isPath(key));
  if (pathValues.length === 0) return { ...env };
  const unique = new Map();
  for (const [, value] of pathValues) {
    for (const part of value.split(delimiter)) {
      const unquoted = windows && part.startsWith('"') && part.endsWith('"') ? part.slice(1, -1) : part;
      if (!unquoted.trim() || /[\r\n\0]/.test(unquoted)) continue;
      const directory = normalize(unquoted);
      const key = windows ? directory.toLowerCase() : directory;
      if (!unique.has(key)) unique.set(key, directory);
    }
  }
  return { ...Object.fromEntries(entries.filter(([key]) => !isPath(key))), PATH: [...unique.values()].join(delimiter) };
}

test('installer child PATH deduplicates without removing space-containing or missing directories', (t) => {
  const entries = [dirname(process.execPath), join(dirname(process.execPath), 'not installed yet')];
  const advertised = [...Array(300).fill(entries[0]), '', 'bad\nentry', entries[1]].join(delimiter);
  const parent = { ...process.env };
  for (const name of Object.keys(parent)) {
    if (name.toLowerCase() === 'path') delete parent[name];
  }
  parent.PATH = advertised;
  const child = installerTestEnvironment(parent);
  assert.equal(parent.PATH, advertised);
  assert.deepEqual(child.PATH.split(delimiter), entries.map(normalize));
  assert.equal(child.PATHEXT, parent.PATHEXT);
  const probe = spawnSync('node', ['--version'], { env: child, encoding: 'utf8', timeout: 10000 });
  assert.equal(probe.status, 0, probe.error?.message ?? probe.stderr);
  assert.equal(probe.stdout.trim(), process.version);
  t.diagnostic(`PATH bytes ${Buffer.byteLength(advertised)} → ${Buffer.byteLength(child.PATH)}; node ${process.version}`);
  assert.deepEqual(installerTestEnvironment({ PATH: entries[0] }), { PATH: normalize(entries[0]) });
  assert.deepEqual(installerTestEnvironment({}), {});
});

test('Node installer rejects repeated singleton options without invoking lifecycle', () => {
  for (const args of [['--skills-root', 'a', '--skills-root', 'b'],
    ['--preset', 'minimal', '--preset=full'], ['--skills-root']]) {
    assert.ok(parseCliArgs(['install', ...args]).errors.length > 0);
  }
  assert.deepEqual(parseCliArgs(['install', '--preset', 'custom', '--custom-component', 'afyx-context',
    '--custom-component', 'afyx-forge']).errors, []);
});

test('Windows PowerShell fallback resolves native modules without changing the parent environment', () => {
  const env = { SystemRoot: 'C:/Windows', PSModulePath: 'C:/Program Files/PowerShell/7/Modules;D:/owner-modules' };
  const adjusted = subprocessEnvironment('powershell.exe', env);
  assert.match(adjusted.PSModulePath.split(';')[0], /Windows[\\/]System32[\\/]WindowsPowerShell[\\/]v1\.0[\\/]Modules$/);
  assert.ok(adjusted.PSModulePath.includes('D:/owner-modules'));
  assert.equal(env.PSModulePath, 'C:/Program Files/PowerShell/7/Modules;D:/owner-modules');
  assert.equal(subprocessEnvironment('pwsh', env), env);
});
const CLI_BIN = join(PACKAGE_ROOT, 'bin', 'afyx-engineering-kit.mjs');

test('Windows PowerShell fallback consolidates case variants of the module path', () => {
  const env = { SYSTEMROOT: 'C:/Windows', PSMODULEPATH: 'C:/Program Files/PowerShell/7/Modules;D:/owner-modules', psModulePath: 'E:/extra-modules' };
  const adjusted = subprocessEnvironment('powershell.exe', env);
  assert.deepEqual(Object.keys(adjusted).filter((key) => key.toLowerCase() === 'psmodulepath'), ['PSModulePath']);
  assert.match(adjusted.PSModulePath.split(';')[0], /Windows[\\/]System32[\\/]WindowsPowerShell[\\/]v1\.0[\\/]Modules$/);
  assert.ok(adjusted.PSModulePath.includes('D:/owner-modules'));
  assert.ok(adjusted.PSModulePath.includes('E:/extra-modules'));
  assert.equal(env.PSMODULEPATH, 'C:/Program Files/PowerShell/7/Modules;D:/owner-modules');
  assert.equal(env.PSModulePath, undefined);
});

test('real Windows PowerShell can hash with an uppercase inherited module path', { skip: process.platform !== 'win32' }, () => {
  const env = Object.fromEntries(Object.entries(process.env).map(([key, value]) => [key.toUpperCase(), value]));
  const result = spawnSync('powershell.exe', ['-NoProfile', '-Command',
    "$ErrorActionPreference='Stop'; (Get-FileHash -Algorithm SHA256 -LiteralPath $env:AFYX_HASH_FIXTURE).Hash"], {
    encoding: 'utf8', timeout: 15_000,
    env: subprocessEnvironment('powershell.exe', { ...env, AFYX_HASH_FIXTURE: fileURLToPath(import.meta.url) }),
  });
  assert.equal(result.status, 0, `${result.error || ''}\n${result.stdout}\n${result.stderr}`);
  assert.match(result.stdout.trim(), /^[0-9A-F]{64}$/);
});

test('getPackageVersion returns non-empty semver string', () => {
  const version = getPackageVersion();
  assert.ok(typeof version === 'string' && version.length > 0);
  assert.match(version, /^\d+\.\d+\.\d+/);
});

test('getHelpText contains canonical usage and all supported commands', () => {
  const help = getHelpText();
  assert.ok(help.includes('afyx-engineering-kit <command>'));
  assert.ok(help.includes('install'));
  assert.ok(help.includes('verify'));
  assert.ok(help.includes('doctor'));
  assert.ok(help.includes('update'));
  assert.ok(help.includes('uninstall'));
  assert.ok(help.includes('--preset'));
  assert.ok(help.includes('--dry-run'));
});

test('parseCliArgs handles help and version flags', () => {
  assert.equal(parseCliArgs([]).showHelp, true);
  assert.equal(parseCliArgs(['--help']).showHelp, true);
  assert.equal(parseCliArgs(['-h']).showHelp, true);
  assert.equal(parseCliArgs(['help']).showHelp, true);

  assert.equal(parseCliArgs(['--version']).showVersion, true);
  assert.equal(parseCliArgs(['-v']).showVersion, true);
  assert.equal(parseCliArgs(['version']).showVersion, true);
});

test('parseCliArgs identifies supported commands correctly', () => {
  for (const cmd of ['install', 'verify', 'doctor', 'update', 'uninstall']) {
    const res = parseCliArgs([cmd]);
    assert.equal(res.command, cmd);
    assert.equal(res.errors.length, 0);
  }
});

test('parseCliArgs rejects unknown commands or dangling flags', () => {
  const unk = parseCliArgs(['nonexistent']);
  assert.equal(unk.command, null);
  assert.ok(unk.errors.length > 0);
  assert.match(unk.errors[0], /Unknown command/);

  const missing = parseCliArgs(['--unknown']);
  assert.equal(missing.command, null);
  assert.ok(missing.errors.length > 0);
});

test('parseCliArgs parses common boolean and value options', () => {
  const res = parseCliArgs([
    'install',
    '--preset', 'recommended',
    '--provider', 'codex,antigravity',
    '--provider-scope', 'workspace',
    '--workspace-root', '/tmp/ws',
    '--dry-run',
    '--validate-only',
    '--offline',
    '--non-interactive',
    '--custom-component', 'comp-a',
    '--custom-component', 'comp-b',
  ]);

  assert.equal(res.command, 'install');
  assert.equal(res.options.preset, 'recommended');
  assert.equal(res.options.provider, 'codex,antigravity');
  assert.equal(res.options.providerScope, 'workspace');
  assert.equal(res.options.workspaceRoot, '/tmp/ws');
  assert.equal(res.options.dryRun, true);
  assert.equal(res.options.validateOnly, true);
  assert.equal(res.options.offline, true);
  assert.equal(res.options.nonInteractive, true);
  assert.deepEqual(res.options.customComponents, ['comp-a', 'comp-b']);
});

test('parseCliArgs enforces explicit per-command option allowlist', () => {
  // doctor does not support --preset or --dry-run
  const badDoc = parseCliArgs(['doctor', '--preset', 'minimal']);
  assert.ok(badDoc.errors.length > 0);
  assert.match(badDoc.errors[0], /Option "--preset" is not supported for command "doctor"/);

  // verify does not support --remove-afyx-graph
  const badVerify = parseCliArgs(['verify', '--remove-afyx-graph']);
  assert.ok(badVerify.errors.length > 0);
  assert.match(badVerify.errors[0], /Option "--remove-afyx-graph" is not supported for command "verify"/);

  // uninstall does not support --preset
  const badUninst = parseCliArgs(['uninstall', '--preset', 'full']);
  assert.ok(badUninst.errors.length > 0);
  assert.match(badUninst.errors[0], /Option "--preset" is not supported for command "uninstall"/);
});

test('parseCliArgs rejects conflicting option combinations', () => {
  const conflict = parseCliArgs(['install', '--skip-provider-configuration', '--provider', 'codex']);
  assert.ok(conflict.errors.length > 0);
  assert.match(conflict.errors[0], /cannot be used together/);
});

test('parseCliArgs detects missing option values', () => {
  const res = parseCliArgs(['install', '--preset']);
  assert.ok(res.errors.length > 0);
  assert.match(res.errors[0], /--preset requires a value/);
});

test('parseCliArgs rejects flag-swallowing when option values are missing or flag tokens', () => {
  for (const flag of ['--skills-root', '--workspace-root', '--graph-runtime-root']) {
    const res = parseCliArgs(['install', flag, '--dry-run']);
    assert.ok(res.errors.length > 0, `Expected error for ${flag} --dry-run`);
    assert.match(res.errors[0], new RegExp(`${flag} requires a value`));
    assert.equal(res.options.dryRun, undefined, `dryRun should not be set for failed parse`);
  }
});

test('buildSubprocessCall maps Windows arguments to PowerShell', () => {
  const call = buildSubprocessCall('install', {
    preset: 'full',
    dryRun: true,
    nonInteractive: true,
  }, 'win32', '/pkg');

  assert.equal(call.executable, 'pwsh');
  assert.equal(call.fallbackExecutable, 'powershell.exe');
  assert.ok(call.args.includes('-File'));
  assert.ok(call.args.includes('-Preset'));
  assert.ok(call.args.includes('full'));
  assert.ok(call.args.includes('-WhatIf'));
  assert.equal(call.env.CI, '1');
  assert.equal(call.args.includes('-Confirm:$false'), false);
});

test('buildSubprocessCall handles Windows graph-runtime-root via environment variable', () => {
  const call = buildSubprocessCall('install', {
    graphRuntimeRoot: 'C:\\custom\\graph\\root',
  }, 'win32', '/pkg');

  assert.equal(call.env.AFYX_GRAPH_RUNTIME_ROOT, 'C:\\custom\\graph\\root');
  assert.equal(call.args.includes('-GraphRuntimeRoot'), false);
});

test('ARBP-05: packaged update targets the bundled version and its help says so', () => {
  const help = getHelpText();
  const updateLine = help.split('\n').find((line) => /^\s+update\s/.test(line));
  assert.doesNotMatch(updateLine, /latest/i, 'npm update has no network self-update to reach a latest revision');
  assert.match(updateLine, /bundled in this package/);
  assert.match(help, /npx afyx-engineering-kit@<version> update/);
  // Outside a git checkout, update delegates to the bundled installer, never to an updater or npm.
  const win = buildSubprocessCall('update', {}, 'win32', '/pkg');
  const posix = buildSubprocessCall('update', {}, 'linux', '/pkg');
  assert.ok(win.args.some((arg) => /install\.ps1$/.test(arg)) && win.args.includes('-UpdateInstalled'));
  assert.ok(posix.args.some((arg) => /install\.sh$/.test(arg)) && posix.args.includes('--update-installed'));
  for (const call of [win, posix]) {
    assert.ok(!call.args.some((arg) => /update\.(ps1|sh)$|^npm|AllowDowngrade|allow-downgrade/i.test(arg)));
  }
  assert.ok(buildSubprocessCall('update', { allowDowngrade: true }, 'win32', '/pkg').args.includes('-AllowDowngrade'));
});

test('buildSubprocessCall preserves update --dry-run and --non-interactive on Windows', () => {
  const call = buildSubprocessCall('update', {
    dryRun: true,
    nonInteractive: true,
    preset: 'recommended',
  }, 'win32', '/pkg');

  assert.ok(call.args.includes('-WhatIf'));
  assert.equal(call.env.CI, '1');
  assert.equal(call.args.includes('-Confirm:$false'), false);
  assert.ok(call.args.includes('-Preset'));
});

test('buildSubprocessCall maps Linux/macOS arguments to Bash and sets CI=1 for non-interactive', () => {
  const call = buildSubprocessCall('install', {
    preset: 'minimal',
    dryRun: true,
    offline: true,
    nonInteractive: true,
    graphRuntimeRoot: '/opt/afyx/graph',
  }, 'linux', '/pkg');

  assert.equal(call.executable, 'bash');
  assert.ok(call.args[0].endsWith('install.sh'));
  assert.ok(call.args.includes('--preset'));
  assert.ok(call.args.includes('minimal'));
  assert.ok(call.args.includes('--dry-run'));
  assert.ok(call.args.includes('--offline'));
  assert.equal(call.args.includes('--non-interactive'), false);
  assert.equal(call.env.CI, '1');
  assert.equal(call.env.AFYX_GRAPH_RUNTIME_ROOT, '/opt/afyx/graph');
});

test('buildSubprocessCall routes doctor to afyx-doctor script', () => {
  const win = buildSubprocessCall('doctor', { project: '/my/proj' }, 'win32', '/pkg');
  assert.ok(win.scriptPath.endsWith(join('scripts', 'afyx-doctor.ps1')));
  assert.ok(win.args.includes('-ProjectPath'));
  assert.ok(win.args.includes('/my/proj'));

  const unix = buildSubprocessCall('doctor', { project: '/my/proj' }, 'linux', '/pkg');
  assert.ok(unix.scriptPath.endsWith(join('scripts', 'afyx-doctor.sh')));
  assert.ok(unix.args.includes('--project'));
  assert.ok(unix.args.includes('/my/proj'));
});

test('CLI executable responds to --version and exits 0', () => {
  const run = spawnSync(process.execPath, [CLI_BIN, '--version'], { encoding: 'utf8' });
  assert.equal(run.status, 0);
  assert.match(run.stdout, /afyx-engineering-kit v\d+\.\d+\.\d+/);
});

test('CLI executable responds to --help and exits 0', () => {
  const run = spawnSync(process.execPath, [CLI_BIN, '--help'], { encoding: 'utf8' });
  assert.equal(run.status, 0);
  assert.match(run.stdout, /AFYX Engineering Kit/);
  assert.match(run.stdout, /Commands:/);
});

test('CLI executable rejects unknown command with exit code 1', () => {
  const run = spawnSync(process.execPath, [CLI_BIN, 'unrecognized-verb'], { encoding: 'utf8' });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /Unknown command/);
});

test('CLI executable rejects unsupported option for command with exit code 1', () => {
  const run = spawnSync(process.execPath, [CLI_BIN, 'doctor', '--preset', 'minimal'], { encoding: 'utf8' });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /Option "--preset" is not supported for command "doctor"/);
});

test('D9: provider lists normalize comma, PowerShell-shim space, and duplicate forms for every lifecycle command', () => {
  // The npm PowerShell shim forwards `--provider codex,antigravity,claude` as "codex antigravity claude".
  // install.ps1 matches ids case-insensitively; the wrapper must not reject what it accepts.
  const forms = ['codex,antigravity,claude', 'codex antigravity claude', 'codex, antigravity ,claude', 'codex,antigravity,claude,codex',
    'Codex,ANTIGRAVITY,claude,codex'];
  for (const command of ['install', 'update', 'verify', 'uninstall']) {
    for (const value of forms) {
      const parsed = parseCliArgs([command, '--provider', value]);
      assert.deepEqual(parsed.errors, [], `${command} ${JSON.stringify(value)}`);
      assert.equal(parsed.options.provider, 'codex,antigravity,claude');
      const win = buildSubprocessCall(command, parsed.options, 'win32');
      const winArgs = win.args ?? win.invocationArgs;
      assert.equal(winArgs[winArgs.indexOf('-Provider') + 1], 'codex,antigravity,claude');
      const posix = buildSubprocessCall(command, parsed.options, 'linux');
      assert.equal(posix.args[posix.args.indexOf('--provider') + 1], 'codex,antigravity,claude');
    }
  }
  assert.equal(parseCliArgs(['install', '--provider', 'claude-desktop']).options.provider, 'claude-desktop');
  assert.equal(parseCliArgs(['install', '--provider=codex claude']).options.provider, 'codex,claude');
});

test('D9: unknown or empty provider lists fail before any lifecycle script runs', () => {
  const unknown = parseCliArgs(['install', '--provider', 'codex bogus']);
  assert.equal(unknown.errorExitCode, 2);
  assert.match(unknown.errors.join('\n'), /Unknown provider\(s\): bogus\. Expected: codex, antigravity, claude, claude-desktop/);
  assert.match(parseCliArgs(['install', '--provider', ' , ']).errors.join('\n'), /--provider requires a value/);
  // Shell metacharacters are never interpreted: they make the token an unknown id.
  for (const value of ['codex;calc', 'codex$(calc)', 'codex&calc']) {
    assert.equal(parseCliArgs(['install', '--provider', value]).errorExitCode, 2, value);
  }
  const run = spawnSync(process.execPath, [CLI_BIN, 'verify', '--provider', 'codex bogus'], { encoding: 'utf8' });
  assert.equal(run.status, 2);
  assert.match(run.stderr, /Unknown provider\(s\): bogus/);
});

test('POSIX Bash installer does not throw unbound variable for claude_vscode_detected under set -u', () => {
  const bashPaths = [
    'bash',
    'C:\\Program Files\\Git\\bin\\bash.exe',
    'C:\\Program Files\\Git\\usr\\bin\\bash.exe',
  ];
  let bashExe = null;
  for (const candidate of bashPaths) {
    const probe = spawnSync(candidate, ['-c', 'echo ok'], { encoding: 'utf8' });
    if (!probe.error && probe.status === 0) {
      bashExe = candidate;
      break;
    }
  }

  if (!bashExe) {
    // Skip if bash is unavailable in this test environment
    return;
  }

  const installSh = join(PACKAGE_ROOT, 'install.sh');
  const run = spawnSync(
    bashExe,
    [installSh, '--dry-run', '--preset', 'recommended', '--provider', 'claude', '--validate-only'],
    {
      encoding: 'utf8',
      cwd: PACKAGE_ROOT,
      env: installerTestEnvironment({ ...process.env, CI: '1', NO_COLOR: '1' }),
    }
  );

  assert.equal(run.status, 0, `install.sh failed with status ${run.status}: ${run.stderr}`);
  assert.doesNotMatch(run.stderr, /unbound variable/i);
  assert.match(run.stdout, /Claude Code/);
});
