import test, { describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, isAbsolute, join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const REPO_ROOT = join(__dirname, '..', '..');
const windows = process.platform === 'win32';
const providerSelection = ['--provider', 'codex,antigravity,claude', '--provider-scope', 'global'];
const standaloneSelection = ['--skip-provider-configuration'];
const installSafety = ['--skip-graph-path-update', '--offline', '--no-build-fallback', '--non-interactive'];

// The latest published release, from which users upgrade and to which they roll back.
const previousTarball = process.env.AFYX_NPM_PREVIOUS_TARBALL;
const previousSha256 = 'ba0f6f73a85349a1c669fb8b78d5b7d02282ee3c8a7ddd017ff0dc5e4f85e784';

function findWindowsTool(name) {
  return execFileSync(join(process.env.SystemRoot, 'System32', 'where.exe'), [name], {
    encoding: 'utf8',
    timeout: 10_000,
  }).trim().split(/\r?\n/)[0];
}

function systemTools() {
  const roots = windows
    ? [
        dirname(process.execPath),
        join(process.env.SystemRoot, 'System32'),
        join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0'),
        dirname(findWindowsTool('git.exe')),
        dirname(findWindowsTool('pwsh.exe')),
      ]
    : [dirname(process.execPath), '/usr/bin', '/bin', '/usr/sbin', '/sbin'];
  const providerNames = ['codex', 'agy', 'antigravity', 'claude'];
  const extensions = windows ? ['', '.exe', '.cmd', '.bat', '.ps1', '.com'] : [''];
  for (const root of roots) {
    for (const name of providerNames) {
      for (const extension of extensions) {
        assert.ok(!existsSync(join(root, name + extension)), 'Provider executable in tool-only PATH: ' + join(root, name + extension));
      }
    }
  }
  return [...new Set(roots)];
}

function providerSkillRoots(profile) {
  return ['.codex/skills', '.gemini/config/skills', '.gemini/antigravity-cli/skills',
    '.gemini/antigravity/skills', '.claude/skills'].map(path => join(profile, path));
}

function fixture(root, tools, mockBin, integrated = false) {
  const profile = join(root, 'profile');
  const installRoot = join(profile, '.afyx');
  const skills = join(installRoot, 'skills');
  const workspace = join(root, 'workspace');
  const temp = join(root, 'temp');
  const extensions = join(profile, '.vscode', 'extensions');
  for (const path of [skills, workspace, temp, extensions]) mkdirSync(path, { recursive: true });
  const inherited = Object.fromEntries(['SystemRoot', 'SystemDrive', 'windir', 'ComSpec', 'PATHEXT', 'ProgramFiles', 'ProgramFiles(x86)', 'ProgramData', 'PROCESSOR_ARCHITECTURE'].filter(key => process.env[key]).map(key => [key, process.env[key]]));
  const env = {
    ...inherited,
    PATH: [mockBin, ...tools].filter(Boolean).join(delimiter),
    HOME: profile,
    USERPROFILE: profile,
    APPDATA: join(profile, 'AppData', 'Roaming'),
    LOCALAPPDATA: join(profile, 'AppData', 'Local'),
    CODEX_HOME: join(profile, '.codex'),
    AFYX_GEMINI_HOME: join(profile, '.gemini'),
    CLAUDE_CONFIG_DIR: join(profile, '.claude'),
    AFYX_VSCODE_EXTENSIONS_DIR: extensions,
    AFYX_INSTALL_ROOT: installRoot,
    AFYX_GRAPH_RUNTIME_ROOT: join(installRoot, 'graph'),
    AFYX_CONTEXT_RUNTIME_ROOT: join(installRoot, 'context'),
    AFYX_FORGE_RUNTIME_ROOT: join(installRoot, 'forge'),
    AFYX_HOST_BRIDGE_RUNTIME_ROOT: join(installRoot, 'host-bridge'),
    AFYX_BACKUP_ROOT: join(root, 'backups'),
    AFYX_GRAPH_BIN_DIR: join(root, 'bin'),
    AFYX_CONTEXT_OPT_IN: '1',
    XDG_CONFIG_HOME: join(profile, '.config'),
    XDG_DATA_HOME: join(profile, '.local', 'share'),
    XDG_STATE_HOME: join(profile, '.local', 'state'),
    NPM_CONFIG_CACHE: join(root, 'npm-cache'),
    NPM_CONFIG_USERCONFIG: join(root, 'empty-user.npmrc'),
    NPM_CONFIG_GLOBALCONFIG: join(root, 'empty-global.npmrc'),
    TEMP: temp,
    TMP: temp,
    TMPDIR: temp,
    CI: '1',
  };
  for (const name of ['NPM_CONFIG_USERCONFIG', 'NPM_CONFIG_GLOBALCONFIG']) writeFileSync(env[name], '');
  if (integrated) {
    const claudeExtension = join(extensions, 'anthropic.claude-code-2.0.1');
    mkdirSync(claudeExtension);
    writeFileSync(join(claudeExtension, 'package.json'), JSON.stringify({
      publisher: 'anthropic', name: 'claude-code', version: '2.0.1',
    }));
  }
  return { env, profile, skills, workspace, temp, cwd: workspace };
}

function writeExecutable(bin, name, script) {
  writeFileSync(join(bin, name + '.cjs'), script);
  if (windows) {
    writeFileSync(join(bin, name + '.cmd'), '@echo off\r\nnode "%~dp0' + name + '.cjs" %*\r\n');
  } else {
    writeFileSync(join(bin, name), '#!/bin/sh\nexec node "$(dirname "$0")/' + name + '.cjs" "$@"\n', { mode: 0o755 });
  }
}

function windowsUserPath(f) {
  if (!windows) return null;
  const result = spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-Command',
    '[Environment]::GetEnvironmentVariable("Path", "User")'], { ...f, encoding: 'utf8', timeout: 30_000 });
  assert.equal(result.status, 0, 'Could not read Windows User PATH: ' + result.stderr);
  return result.stdout;
}

function digest(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function provisionForeignFiles(f) {
  const files = new Map();
  const names = [
    [join(f.skills, 'custom-foreign-skill', 'SKILL.md'), '# Preserved Foreign Skill\n'],
    [join(f.env.CODEX_HOME, 'AGENTS.md'), '# Foreign Codex instructions\n'],
    [join(f.env.AFYX_GEMINI_HOME, 'config', 'GEMINI.md'), '# Foreign Antigravity instructions\n'],
    [join(f.env.CLAUDE_CONFIG_DIR, 'CLAUDE.md'), '# Foreign Claude instructions\n'],
  ];
  const toml = '[mcp_servers.foreign]\ncommand = "foreign"\nargs = ["fixture"]\n';
  const foreign = { command: 'foreign', args: ['fixture'] };
  const paths = {
    codex: join(f.env.CODEX_HOME, 'config.toml'),
    antigravity: join(f.env.AFYX_GEMINI_HOME, 'config', 'mcp_config.json'),
    claude: join(f.env.CLAUDE_CONFIG_DIR, '.claude.json'),
  };
  for (const [path, content] of [...names, [paths.codex, toml],
    [paths.antigravity, JSON.stringify({ mcpServers: { foreign } }) + '\n'],
    [paths.claude, JSON.stringify({ mcpServers: { foreign } }) + '\n']]) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
    files.set(path, digest(content));
  }
  return (integrated) => {
    // Integration adds managed entries to shared files. Check the foreign
    // entries there and compare all unowned files byte for byte.
    for (const [path, expected] of files) {
      if (integrated && Object.values(paths).includes(path)) continue;
      if (integrated && path === join(f.env.CLAUDE_CONFIG_DIR, 'CLAUDE.md')) {
        const text = readFileSync(path, 'utf8');
        const outside = text.replace(/<!-- AFYX:BEGIN -->[\s\S]*?<!-- AFYX:END -->\r?\n?/, '');
        assert.equal(digest(outside), expected, 'Foreign CLAUDE.md content changed');
        continue;
      }
      assert.equal(digest(readFileSync(path)), expected, 'Foreign file changed: ' + path);
    }
    if (integrated) {
      assert.ok(readFileSync(paths.codex, 'utf8').includes(toml), 'Foreign Codex TOML block changed');
      for (const path of [paths.antigravity, paths.claude]) {
        assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')).mcpServers.foreign, foreign, 'Foreign MCP entry changed: ' + path);
      }
    }
  };
}

const codexFixture = String.raw`const fs = require('node:fs');
const path = require('node:path');
const [scope, action, name] = process.argv.slice(2);
if (scope === '--version' || scope === '-v') {
  console.log('codex-cli 0.1.0-test-mock');
  process.exit(0);
}
if (scope !== 'mcp' || action !== 'get' || !['afyx_graph', 'afyx_workflow'].includes(name)) process.exit(64);
const config = path.join(process.env.CODEX_HOME, 'config.toml');
const content = fs.existsSync(config) ? fs.readFileSync(config, 'utf8') : '';
const section = content.split('[mcp_servers.' + name + ']')[1]?.split(/\r?\n\s*\[/)[0];
const command = section?.match(/^command = (.+)$/m);
const args = section?.match(/^args = (.+)$/m);
if (!command || !args) {
  console.error('no mcp server named ' + name);
  process.exit(1);
}
console.log(JSON.stringify({ transport: { type: 'stdio', command: JSON.parse(command[1]), args: JSON.parse(args[1]) } }));
`;

describe('AFYX Universal npm Package Disposable Smoke Suite', () => {
  let tempRoot;
  let pkgDir;
  let cliPath;
  let isoSkills;
  let optionalSkills;
  let foreignDir;
  let mockBinDir;
  let isolatedEnv;
  let mockHostEnv;

  let baseFixture;
  let beforeUserPath;
  let tools;

  before(() => {
    // macOS reports its temporary directory through the /var symlink, which the installer refuses by design.
    // Windows keeps the reported spelling, so the runner's 8.3 path stays covered.
    tempRoot = mkdtempSync(join(windows ? tmpdir() : realpathSync(tmpdir()), 'afyx-npm-smoke-test-'));

    const supplied = process.env.AFYX_NPM_RELEASE_TARBALL;
    if (Object.hasOwn(process.env, 'AFYX_NPM_RELEASE_TARBALL')) {
      assert.ok(supplied && isAbsolute(supplied), 'The supplied tarball path must be absolute');
    }
    const packOut = supplied ? null : execFileSync(process.execPath, ['scripts/stage-npm-release.mjs', '--output-dir', tempRoot], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      env: { ...process.env, AFYX_BUILD_FROM_SOURCE: '1' },
      timeout: 600_000,
    });
    const tarballPath = supplied ?? JSON.parse(packOut).candidate;
    assert.ok(existsSync(tarballPath), 'Tarball must exist at ' + tarballPath);
    assert.ok(statSync(tarballPath).size > 100000, 'Tarball size must be substantial (>100KB)');
    const bytes = readFileSync(tarballPath);
    const sha256 = digest(bytes);
    const sha512 = createHash('sha512').update(bytes).digest('hex');

    const extractDir = join(tempRoot, 'extracted');
    mkdirSync(extractDir, { recursive: true });
    // Git Bash may put GNU tar first, where a Windows drive prefix denotes a remote host.
    const tar = windows ? join(process.env.SystemRoot, 'System32', 'tar.exe') : 'tar';
    execFileSync(tar, ['-xzf', tarballPath, '-C', extractDir], { timeout: 30_000 });
    pkgDir = join(extractDir, 'package');
    assert.ok(existsSync(pkgDir), 'Missing extracted package: ' + pkgDir);
    const source = readFileSync(join(pkgDir, '.afyx-source-revision'), 'utf8').trim();
    assert.match(source, /^[a-f0-9]{40}$/);
    console.log('Acceptance source: ' + source + '; supplied tarball: ' + Boolean(supplied) +
      '; SHA-256: ' + sha256 + '; SHA-512: ' + sha512);

    cliPath = join(pkgDir, 'bin', 'afyx-engineering-kit.mjs');
    assert.ok(existsSync(cliPath), 'Missing CLI entrypoint: ' + cliPath);
    for (const excluded of ['scripts/tests', 'afyx-context/test', 'afyx-context/test-fixtures', 'afyx-context/benchmark', 'afyx-forge/test', 'tools/codex-usage/tests']) {
      assert.ok(!existsSync(join(pkgDir, excluded)), 'Development fixture must not ship: ' + excluded);
    }

    tools = systemTools();
    mockBinDir = join(tempRoot, 'mock-bin');
    mkdirSync(mockBinDir);
    // Mirror the existing Codex fixture's readback of actual TOML writes.
    // The real installer still probes its packaged MCP endpoints.
    writeExecutable(mockBinDir, 'codex', codexFixture);
    writeExecutable(mockBinDir, 'agy', 'if (process.argv[2] !== "--version") process.exit(64); console.log("Antigravity 1.0.0-test-mock");');

    baseFixture = fixture(join(tempRoot, 'baseline'), tools, mockBinDir);
    isoSkills = baseFixture.skills;
    optionalSkills = join(baseFixture.env.AFYX_INSTALL_ROOT, 'optional-skills');
    foreignDir = join(isoSkills, 'custom-foreign-skill');
    mkdirSync(optionalSkills);
    mkdirSync(foreignDir);
    writeFileSync(join(foreignDir, 'SKILL.md'), '# Preserved Foreign Skill\n');
    isolatedEnv = { ...baseFixture.env, PATH: tools.join(delimiter) };
    mockHostEnv = baseFixture.env;
    beforeUserPath = windowsUserPath(baseFixture);
  });

  after(() => {
    try {
      if (beforeUserPath !== undefined) {
        assert.equal(windowsUserPath(baseFixture), beforeUserPath, 'Acceptance changed Windows User PATH');
      }
    } finally {
      if (tempRoot) rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  test('packaged tarball does not contain git metadata', () => {
    assert.equal(existsSync(join(pkgDir, '.git')), false);
  });

  test('packaged CLI responds to --version with expected semver', () => {
    const res = spawnSync(process.execPath, [cliPath, '--version'], { encoding: 'utf8', env: isolatedEnv, cwd: baseFixture.cwd, timeout: 120_000 });
    assert.equal(
      res.status,
      0,
      `Exit: ${res.status}\nSTDOUT:\n${res.stdout}\nSTDERR:\n${res.stderr}`
    );
    assert.match(res.stdout, /afyx-engineering-kit v\d+\.\d+\.\d+/);
  });

  test('packaged CLI responds to --help with canonical usage', () => {
    const res = spawnSync(process.execPath, [cliPath, '--help'], { encoding: 'utf8', env: isolatedEnv, cwd: baseFixture.cwd, timeout: 120_000 });
    assert.equal(
      res.status,
      0,
      `Exit: ${res.status}\nSTDOUT:\n${res.stdout}\nSTDERR:\n${res.stderr}`
    );
    assert.match(res.stdout, /^AFYX Engineering Kit v\S+ — Quality First\. Efficiency by Design\.\r?\n/);
    assert.match(res.stdout, /Commands:/);
  });

  test('packaged CLI rejects unsupported command option before launching subprocess', () => {
    const res = spawnSync(process.execPath, [cliPath, 'doctor', '--preset', 'minimal'], { encoding: 'utf8', env: isolatedEnv, cwd: baseFixture.cwd, timeout: 120_000 });
    assert.equal(res.status, 1);
    assert.match(res.stderr, /Option "--preset" is not supported for command "doctor"/);
  });

  test('packaged CLI install --dry-run performs non-mutating preview', () => {
    const res = spawnSync(process.execPath, [
      cliPath,
      'install',
      '--dry-run',
      '--preset', 'minimal',
      '--skills-root', isoSkills,
      '--skip-provider-configuration',
    ], { encoding: 'utf8', env: isolatedEnv, cwd: baseFixture.cwd, timeout: 120_000 });

    assert.equal(
      res.status,
      0,
      `Exit: ${res.status}\nSTDOUT:\n${res.stdout}\nSTDERR:\n${res.stderr}`
    );
    const combined = res.stdout + res.stderr;
    assert.match(combined, /whatif|planned|dry[- ]?run/i);
    // Ensure no skills were installed during dry-run
    assert.equal(existsSync(join(isoSkills, 'afyx-efficient-coding')), false);
  });

  test('packaged CLI update --dry-run fails closed without receipt and previews after install', () => {
    const unverified = spawnSync(process.execPath, [
      cliPath,
      'update',
      '--dry-run',
      '--skills-root', isoSkills,
      '--skip-provider-configuration',
    ], { encoding: 'utf8', env: isolatedEnv, cwd: baseFixture.cwd, timeout: 120_000 });
    assert.notEqual(unverified.status, 0);
    assert.match(unverified.stdout + unverified.stderr, /AFYX_RECEIPT_UNVERIFIED/);
  });

  test('packaged CLI performs actual isolated installation and respects foreign files', () => {
    const res = spawnSync(process.execPath, [
      cliPath,
      'install',
      '--preset', 'custom',
      '--custom-component', 'afyx-efficient-coding',
      '--custom-component', 'afyx-odoo-engineering',
      '--custom-component', 'afyx-ui-architect',
      '--skip-provider-configuration',
      '--skills-root', isoSkills,
      '--non-interactive',
    ], { encoding: 'utf8', env: isolatedEnv, cwd: baseFixture.cwd, timeout: 120_000 });

    assert.equal(
      res.status,
      0,
      `Exit: ${res.status}\nSTDOUT:\n${res.stdout}\nSTDERR:\n${res.stderr}`
    );
    assert.ok(existsSync(join(isoSkills, 'afyx-efficient-coding')), 'afyx-efficient-coding must be installed');
    assert.ok(existsSync(join(isoSkills, 'afyx-odoo-engineering')), 'afyx-odoo-engineering must be installed');
    assert.ok(existsSync(join(isoSkills, 'afyx-ui-architect')), 'selected afyx-ui-architect must be installed');
    assert.ok(existsSync(join(foreignDir, 'SKILL.md')), 'Foreign skill must be preserved untouched');

    const updatePreview = spawnSync(process.execPath, [
      cliPath,
      'update',
      '--dry-run',
      '--skills-root', isoSkills,
      '--skip-provider-configuration',
    ], { encoding: 'utf8', env: isolatedEnv, cwd: baseFixture.cwd, timeout: 120_000 });
    assert.equal(
      updatePreview.status,
      0,
      `Exit: ${updatePreview.status}\nSTDOUT:\n${updatePreview.stdout}\nSTDERR:\n${updatePreview.stderr}`
    );
    assert.match(updatePreview.stdout + updatePreview.stderr, /whatif|planned|dry[- ]?run/i);
  });

  test('packaged CLI verify checks installed isolated state with isolated mock host', () => {
    const res = spawnSync(process.execPath, [
      cliPath,
      'verify',
      '--preset', 'custom',
      '--custom-component', 'afyx-efficient-coding',
      '--custom-component', 'afyx-odoo-engineering',
      '--custom-component', 'afyx-ui-architect',
      '--skills-root', isoSkills,
      '--skip-provider-configuration',
    ], {
      encoding: 'utf8',
      env: mockHostEnv, cwd: baseFixture.cwd, timeout: 120_000,
    });

    assert.equal(
      res.status,
      0,
      `Exit: ${res.status}\nSTDOUT:\n${res.stdout}\nSTDERR:\n${res.stderr}`
    );

    const combined = res.stdout + res.stderr;
    assert.ok(
      combined.includes('OK') || combined.includes('HEALTHY') || combined.includes('PASS') || combined.includes('Verified'),
      `Expected healthy verification output, got:\n${combined}`
    );
    // Assert that mock host was detected
    assert.ok(
      combined.includes('codex-cli 0.1.0-test-mock'),
      `Expected exact mock Codex host identity in verify output, got:\n${combined}`
    );
    assert.ok(combined.includes('Afyx UI Architect'), `Expected selected UI Architect verification, got:\n${combined}`);
  });

  test('packaged CLI preserves UI Architect opt-in behavior when unselected', () => {
    const install = spawnSync(process.execPath, [
      cliPath, 'install', '--preset', 'minimal', '--skip-provider-configuration', '--skills-root', optionalSkills, '--non-interactive',
    ], { encoding: 'utf8', env: isolatedEnv, cwd: baseFixture.cwd, timeout: 120_000 });
    assert.equal(install.status, 0, `Exit: ${install.status}\nSTDOUT:\n${install.stdout}\nSTDERR:\n${install.stderr}`);
    assert.equal(existsSync(join(optionalSkills, 'afyx-ui-architect')), false, 'Minimal preset must preserve UI Architect opt-in');

    const verify = spawnSync(process.execPath, [
      cliPath, 'verify', '--preset', 'minimal', '--skip-provider-configuration', '--skills-root', optionalSkills,
    ], { encoding: 'utf8', env: mockHostEnv, cwd: baseFixture.cwd, timeout: 120_000 });
    assert.equal(verify.status, 0, `Exit: ${verify.status}\nSTDOUT:\n${verify.stdout}\nSTDERR:\n${verify.stderr}`);
    assert.match(verify.stdout + verify.stderr, /Afyx UI Architect.*not installed \(optional\)/i);

    const doctor = spawnSync(process.execPath, [cliPath, 'doctor', '--skills-root', optionalSkills], {
      encoding: 'utf8', env: isolatedEnv,
    });
    assert.equal(doctor.status, 0, `Exit: ${doctor.status}\nSTDOUT:\n${doctor.stdout}\nSTDERR:\n${doctor.stderr}`);
    assert.match(doctor.stdout + doctor.stderr, /Afyx UI Architect.*not installed \(optional\)/i);
  });

  function fullSelection() {
    const platform = windows ? 'windows' : process.platform;
    const manifest = JSON.parse(readFileSync(join(pkgDir, 'scripts', 'components.json'), 'utf8'));
    const components = manifest.components
      .filter(component => component.presets.split(';').includes('full'))
      .filter(component => component.platforms === 'all' || component.platforms.split(';').includes(platform))
      .map(component => component.id);
    assert.ok(components.includes('afyx-graph'), 'Complete selection must exercise Graph');
    return [...new Set([...components, 'afyx-ui-architect'])].flatMap(id => ['--custom-component', id]);
  }

  function runLifecycle(f, command, args, expectedExit = 0, entry = cliPath) {
    const result = spawnSync(process.execPath, [entry, command, ...args], {
      env: f.env, cwd: f.cwd, encoding: 'utf8', timeout: 240_000, maxBuffer: 2 * 1024 * 1024,
    });
    const output = (result.stdout ?? '') + (result.stderr ?? '');
    assert.ifError(result.error);
    assert.equal(result.status, expectedExit, command + ' failed:\n' + output);
    return output;
  }

  function assertOwnedUiArchitect(roots) {
    const source = readFileSync(join(pkgDir, 'skills', 'afyx-ui-architect', 'SKILL.md'));
    const version = source.toString('utf8').match(/^\s+version:\s*["']?([0-9.]+)["']?\s*$/m)?.[1];
    assert.ok(version, 'Packaged UI Architect version is missing');
    return roots.map(root => {
      const target = join(root, 'afyx-ui-architect');
      assert.deepEqual(readFileSync(join(target, 'SKILL.md')), source, 'Content mismatch at ' + target);
      const marker = JSON.parse(readFileSync(join(target, '.afyx-install.json'), 'utf8'));
      assert.equal(marker.schema, 1);
      assert.equal(marker.product, 'Afyx Codex Engineering Kit');
      assert.equal(marker.owner, 'afyx');
      assert.equal(marker.component, 'afyx-ui-architect');
      assert.equal(marker.version, version);
      assert.match(marker.content_sha256, /^[a-f0-9]{64}$/);
      return marker.content_sha256;
    });
  }

  function fullArgs(f) {
    return ['--preset', 'custom', ...fullSelection(), '--skills-root', f.skills, '--workspace-root', f.workspace];
  }

  test('complete platform full selection plus explicit UI Architect installs standalone without provider projections', () => {
    const f = fixture(join(tempRoot, 'full-standalone'), tools, mockBinDir);
    const assertForeign = provisionForeignFiles(f);
    const args = [...fullArgs(f), ...standaloneSelection];
    runLifecycle(f, 'install', [...args, ...installSafety]);
    assertOwnedUiArchitect([f.skills]);
    assert.match(runLifecycle(f, 'verify', args), /Afyx UI Architect.*optional skill valid/i);
    for (const root of providerSkillRoots(f.profile)) {
      assert.ok(!existsSync(join(root, 'afyx-ui-architect')), 'Unexpected standalone projection under ' + root);
    }
    assertForeign(false);
  });

  test('complete platform full selection plus UI Architect integrates fixture providers through repair and uninstall', () => {
    const f = fixture(join(tempRoot, 'full-integrated'), tools, mockBinDir, true);
    const assertForeign = provisionForeignFiles(f);
    const desktopSelection = ['--provider', 'codex,antigravity,claude,claude-desktop', '--provider-scope', 'global'];
    const args = [...fullArgs(f), ...desktopSelection];
    const desktopBase = windows ? f.env.APPDATA : process.platform === 'darwin'
      ? join(f.profile, 'Library', 'Application Support') : f.env.XDG_CONFIG_HOME;
    const desktop = join(desktopBase, 'Claude', 'claude_desktop_config.json');
    const foreignDesktop = { command: 'foreign', args: ['desktop-fixture'] };
    mkdirSync(dirname(desktop), { recursive: true });
    writeFileSync(desktop, JSON.stringify({ mcpServers: { foreign: foreignDesktop } }));
    const roots = [f.skills, ...providerSkillRoots(f.profile)];
    runLifecycle(f, 'install', [...args, ...installSafety]);
    const desktopServers = JSON.parse(readFileSync(desktop, 'utf8')).mcpServers;
    assert.deepEqual(desktopServers.foreign, foreignDesktop);
    assert.ok(desktopServers.afyx_graph && desktopServers.afyx_workflow, 'Desktop Graph and Workflow selection was incomplete');
    const desktopZip = join(f.env.AFYX_INSTALL_ROOT, 'desktop-skills', 'afyx-ui-architect.zip');
    assert.ok(readFileSync(desktopZip).includes(Buffer.from('afyx-ui-architect/SKILL.md')));
    const original = assertOwnedUiArchitect(roots);
    assert.match(runLifecycle(f, 'verify', args), /Afyx UI Architect/i);
    const doctor = runLifecycle(f, 'doctor', ['--skills-root', f.skills]);
    assert.match(doctor, /^READY\b/m);
    assert.match(doctor, /VS Code extension detected \(CLI absent; configuration supported, runtime\/auth unverified\)/i);
    assertForeign(true);

    for (const [index, root] of roots.entries()) {
      renameSync(join(root, 'afyx-ui-architect'), join(f.temp, 'missing-ui-' + index));
    }
    const missing = runLifecycle(f, 'verify', args, 1);
    assert.match(missing, /(?:afyx-ui-architect|Afyx UI Architect).*MISSING|Afyx UI Architect.*not installed/i);
    for (let round = 0; round < 2; round += 1) {
      runLifecycle(f, 'update', [...args, ...installSafety]);
      runLifecycle(f, 'verify', args);
      assert.deepEqual(assertOwnedUiArchitect(roots), original, 'Repair failed to restore identical owned skill contents');
      assertForeign(true);
    }

    const retainedSkills = new Map(roots.map(root => {
      const skill = join(root, 'afyx-efficient-coding', 'SKILL.md');
      return [skill, digest(readFileSync(skill))];
    }));
    runLifecycle(f, 'uninstall', ['--skills-root', f.skills, '--workspace-root', f.workspace, ...desktopSelection,
      '--component', 'afyx-ui-architect', '--non-interactive']);
    assert.equal(existsSync(desktopZip), false, 'Desktop UI Architect archive was left behind');
    for (const root of roots) {
      assert.ok(!existsSync(join(root, 'afyx-ui-architect')), 'Uninstall left UI Architect under ' + root);
    }
    for (const [skill, expected] of retainedSkills) {
      assert.equal(digest(readFileSync(skill)), expected, 'Uninstall changed a different skill: ' + skill);
    }
    assertForeign(true);
    runLifecycle(f, 'uninstall', ['--skills-root', f.skills, '--workspace-root', f.workspace,
      '--provider', 'claude-desktop', '--remove-provider-configuration', '--component', 'afyx-ui-architect', '--non-interactive']);
    assert.deepEqual(JSON.parse(readFileSync(desktop, 'utf8')), { mcpServers: { foreign: foreignDesktop } });
  });

  test('packaged CLI verify fails without a detectable fixture host', () => {
    const f = fixture(join(tempRoot, 'no-host'), tools);
    runLifecycle(f, 'install', ['--preset', 'minimal', '--skills-root', f.skills, ...standaloneSelection, ...installSafety]);
    const output = runLifecycle(f, 'verify', ['--preset', 'minimal', '--skills-root', f.skills], 1);
    assert.match(output, /FAIL|not found|BLOCKED/i);
  });

  test('packaged Claude workspace installation keeps MCP runtime configuration portable', () => {
    const f = fixture(join(tempRoot, 'claude-workspace'), tools, mockBinDir, true);
    const config = join(f.workspace, '.mcp.json');
    const foreign = { type: 'stdio', command: 'foreign', args: ['workspace-fixture'] };
    const scope = ['--provider', 'claude', '--provider-scope', 'workspace', '--workspace-root', f.workspace, '--skills-root', f.skills];
    const selection = ['--preset', 'custom', '--custom-component', 'afyx-efficient-coding', '--custom-component', 'afyx-graph'];
    writeFileSync(config, JSON.stringify({ mcpServers: { foreign } }));
    runLifecycle(f, 'install', [...scope, ...selection, '--portable-workspace', ...installSafety]);
    const installed = JSON.parse(readFileSync(config, 'utf8')).mcpServers;
    assert.deepEqual(installed.foreign, foreign);
    assert.equal(installed.afyx_graph.command, 'node');
    assert.ok(installed.afyx_graph.args[0].startsWith('${AFYX_GRAPH_RUNTIME_ROOT}/'));
    assert.ok(installed.afyx_workflow.args[0].startsWith('${AFYX_HOST_BRIDGE_RUNTIME_ROOT}/'));
    assert.equal(installed.afyx_workflow.args[installed.afyx_workflow.args.indexOf('--project-root') + 1], '.');
    assert.ok(existsSync(join(f.workspace, '.claude', 'skills', 'afyx-efficient-coding', 'SKILL.md')));
    const claimFile = join(f.workspace, '.claude', '.afyx-provider-ownership.json');
    assert.equal(JSON.parse(readFileSync(claimFile, 'utf8')).entries.afyx_graph.configPath, '.mcp.json');
    runLifecycle(f, 'verify', [...scope, ...selection]);
    runLifecycle(f, 'uninstall', [...scope, '--remove-provider-configuration', '--component', 'afyx-efficient-coding', '--non-interactive']);
    assert.deepEqual(JSON.parse(readFileSync(config, 'utf8')), { mcpServers: { foreign } });
    assert.equal(existsSync(join(f.workspace, '.claude', 'skills', 'afyx-efficient-coding', 'SKILL.md')), false);
  });

  test('packaged Claude integration moves from every project to one project and back', () => {
    const f = fixture(join(tempRoot, 'native-first'), tools, mockBinDir, true);
    const claude = f.env.CLAUDE_CONFIG_DIR, globalSkills = join(claude, 'skills'), projectSkills = join(f.workspace, '.claude', 'skills');
    const owned = root => (existsSync(root) ? readdirSync(root) : []).filter(name => name.startsWith('afyx-')).sort();
    const companions = ['afyx-context', 'afyx-forge'], all = ['afyx-context', 'afyx-efficient-coding', 'afyx-forge'];
    const runtimes = ['AFYX_CONTEXT_RUNTIME_ROOT', 'AFYX_FORGE_RUNTIME_ROOT', 'AFYX_GRAPH_RUNTIME_ROOT'].map(name => join(f.env[name], 'current'));
    mkdirSync(join(globalSkills, 'mine'), { recursive: true });
    writeFileSync(join(globalSkills, 'mine', 'SKILL.md'), 'my own skill');
    writeFileSync(join(claude, 'CLAUDE.md'), '# My rules\n');
    const selection = ['--preset', 'custom', ...['afyx-efficient-coding', 'afyx-graph', 'afyx-context', 'afyx-forge'].flatMap(id => ['--custom-component', id])];
    const everywhere = ['--provider', 'claude', '--provider-scope', 'global'];
    const here = ['--provider', 'claude', '--provider-scope', 'workspace', '--workspace-root', f.workspace];
    const assertGlobal = present => {
      assert.deepEqual(owned(globalSkills), present ? all : []);
      const rules = readFileSync(join(claude, 'CLAUDE.md'), 'utf8');
      assert.equal(rules.includes('AFYX:BEGIN'), present);
      if (present) assert.ok(rules.includes('# My rules')); else assert.equal(rules, '# My rules\n');
      assert.equal(readFileSync(join(globalSkills, 'mine', 'SKILL.md'), 'utf8'), 'my own skill');
      for (const runtime of runtimes) assert.ok(existsSync(runtime), 'Runtime was removed: ' + runtime);
    };

    runLifecycle(f, 'install', [...everywhere, ...selection, ...installSafety]);
    assertGlobal(true);
    // Naming one component removes only that one; the companions belong to runtimes that stay registered here.
    runLifecycle(f, 'uninstall', [...everywhere, '--component', 'afyx-efficient-coding', '--non-interactive']);
    assert.deepEqual(owned(globalSkills), companions);
    runLifecycle(f, 'uninstall', [...everywhere, '--remove-provider-configuration', '--dry-run']);
    assert.deepEqual(owned(globalSkills), companions, 'A dry run removed a skill');
    runLifecycle(f, 'uninstall', [...everywhere, '--remove-provider-configuration', '--non-interactive']);
    assertGlobal(false);

    runLifecycle(f, 'install', [...here, ...selection, ...installSafety]);
    assertGlobal(false);
    assert.deepEqual(owned(projectSkills), all);
    assert.deepEqual(Object.keys(JSON.parse(readFileSync(join(f.workspace, '.mcp.json'), 'utf8')).mcpServers).sort(),
      ['afyx_graph', 'afyx_workflow']);
    runLifecycle(f, 'verify', [...here, ...selection]);
    runLifecycle(f, 'uninstall', [...here, '--remove-provider-configuration', '--non-interactive']);
    assert.deepEqual(owned(projectSkills), []);
    runLifecycle(f, 'install', [...everywhere, ...selection, ...installSafety]);
    assertGlobal(true);
  });

  test('packaged CLI doctor runs diagnostic checks with isolated mock host', () => {
    const res = spawnSync(process.execPath, [
      cliPath,
      'doctor',
      '--skills-root', isoSkills,
    ], {
      encoding: 'utf8',
      env: mockHostEnv, cwd: baseFixture.cwd, timeout: 120_000,
    });

    assert.equal(
      res.status,
      0,
      `Exit: ${res.status}\nSTDOUT:\n${res.stdout}\nSTDERR:\n${res.stderr}`
    );

    const combined = res.stdout + res.stderr;
    assert.ok(combined.includes('READY'), `Expected READY diagnostic, got:\n${combined}`);
    // Assert that mock host was detected
    assert.ok(
      combined.includes('codex-cli 0.1.0-test-mock'),
      `Expected exact mock Codex host identity in doctor output, got:\n${combined}`
    );
    assert.ok(combined.includes('Afyx UI Architect'), `Expected doctor to report UI Architect, got:\n${combined}`);
  });

  test('packaged CLI idempotent reinstall maintains healthy state', () => {
    const res = spawnSync(process.execPath, [
      cliPath,
      'install',
      '--preset', 'custom',
      '--custom-component', 'afyx-efficient-coding',
      '--custom-component', 'afyx-odoo-engineering',
      '--custom-component', 'afyx-ui-architect',
      '--skip-provider-configuration',
      '--skills-root', isoSkills,
      '--non-interactive',
    ], { encoding: 'utf8', env: isolatedEnv, cwd: baseFixture.cwd, timeout: 120_000 });

    assert.equal(
      res.status,
      0,
      `Exit: ${res.status}\nSTDOUT:\n${res.stdout}\nSTDERR:\n${res.stderr}`
    );
    assert.ok(existsSync(join(isoSkills, 'afyx-efficient-coding')));
    assert.ok(existsSync(join(isoSkills, 'afyx-odoo-engineering')));
    assert.ok(existsSync(join(isoSkills, 'afyx-ui-architect')));
  });

  test('packaged CLI uninstall removes targeted component and preserves unmanaged files', () => {
    const res = spawnSync(process.execPath, [
      cliPath,
      'uninstall',
      '--component', 'afyx-ui-architect',
      '--skills-root', isoSkills,
      '--non-interactive',
    ], { encoding: 'utf8', env: isolatedEnv, cwd: baseFixture.cwd, timeout: 120_000 });

    assert.equal(
      res.status,
      0,
      `Exit: ${res.status}\nSTDOUT:\n${res.stdout}\nSTDERR:\n${res.stderr}`
    );
    assert.ok(existsSync(join(isoSkills, 'afyx-efficient-coding')), 'afyx-efficient-coding must remain installed');
    assert.ok(existsSync(join(isoSkills, 'afyx-odoo-engineering')), 'unselected afyx-odoo-engineering must remain installed');
    assert.equal(existsSync(join(isoSkills, 'afyx-ui-architect')), false, 'selected afyx-ui-architect must be removed');
    assert.ok(existsSync(join(foreignDir, 'SKILL.md')), 'Foreign skill must remain untouched');
  });

  test('packaged CLI names the way forward from a 1.8.0 receipt, and a complete uninstall drops the receipt', () => {
    const f = fixture(join(tempRoot, 'legacy-receipt'), tools, mockBinDir);
    const selection = ['--preset', 'recommended', '--provider', 'codex', '--provider-scope', 'global', '--skills-root', f.skills, '--workspace-root', f.workspace];
    for (let round = 0; round < 2; round += 1) runLifecycle(f, 'install', [...selection, ...installSafety]);
    const backups = () => readdirSync(f.env.AFYX_BACKUP_ROOT, { recursive: true }).filter(name => name.endsWith('.afyx-backup'));
    assert.ok(backups().some(name => /afyx-(?:context|forge)/.test(name)), 'The second installation must retain companion backups');
    const file = join(f.env.AFYX_INSTALL_ROOT, 'install-receipt.json');
    const receipt = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    // 1.8.0 wrote neither the scope nor the opt-outs.
    for (const key of ['installBinding', 'providerScope', 'skipProviderConfiguration', 'skipGraphMcp', 'portableWorkspace', 'skipGraphPathUpdate']) delete receipt[key];
    writeFileSync(file, JSON.stringify({ ...receipt, kitVersion: '1.8.0' }));
    const refused = runLifecycle(f, 'update', ['--skills-root', f.skills, ...installSafety], 2);
    assert.match(refused, /AFYX_RECEIPT_UNVERIFIED: this installation was made by version 1\.8\.0/);
    assert.match(refused, /install --preset recommended --provider codex /);
    const removed = runLifecycle(f, 'uninstall', ['--all', '--purge-backups', '--provider', 'codex', '--provider-scope', 'global',
      '--skills-root', f.skills, '--workspace-root', f.workspace, '--non-interactive']);
    assert.deepEqual(backups(), [], 'Verified backups survived the purge');
    assert.equal(existsSync(file), false, 'Receipt survived a complete uninstall');
    assert.doesNotMatch(removed, /For a complete wipe, run/);
  });

  test('published 1.8.0 upgrades to the candidate, rolls back, and uninstalls without touching user data', {
    skip: previousTarball ? false : 'AFYX_NPM_PREVIOUS_TARBALL is not set',
  }, () => {
    assert.equal(digest(readFileSync(previousTarball)), previousSha256, 'Unexpected 1.8.0 package');
    const previousDir = join(tempRoot, 'previous');
    mkdirSync(previousDir);
    const tar = windows ? join(process.env.SystemRoot, 'System32', 'tar.exe') : 'tar';
    execFileSync(tar, ['-xzf', previousTarball, '-C', previousDir], { timeout: 30_000 });
    const previousCli = join(previousDir, 'package', 'bin', 'afyx-engineering-kit.mjs');

    const f = fixture(join(tempRoot, 'upgrade'), tools, mockBinDir);
    const assertForeign = provisionForeignFiles(f);
    const source = join(f.workspace, 'a.js');
    writeFileSync(source, 'export function alpha() { return beta(); }\nexport function beta() { return 1; }\n');
    const sourceDigest = digest(readFileSync(source));
    const provider = ['--provider', 'codex', '--provider-scope', 'global'];
    const roots = ['--skills-root', f.skills, '--workspace-root', f.workspace];
    const selection = ['--preset', 'recommended', ...provider, ...roots];
    const graph = (command) => runLifecycle(f, command, [f.workspace], 0,
      join(f.env.AFYX_GRAPH_RUNTIME_ROOT, 'current', 'lib', 'dist', 'bin', 'afyx-graph.js'));
    const oldIndex = join(f.workspace, '.afyx-graph', 'afyx-graph.db');
    const newIndex = join(f.workspace, '.afyx-graph-g2', 'afyx-graph.db');
    const receipt = join(f.env.AFYX_INSTALL_ROOT, 'install-receipt.json');

    runLifecycle(f, 'install', [...selection, ...installSafety], 0, previousCli);
    graph('init');
    const oldIndexDigest = digest(readFileSync(oldIndex));
    const oldReceipt = digest(readFileSync(receipt));

    assert.match(runLifecycle(f, 'update', [...roots, ...installSafety], 2), /AFYX_RECEIPT_UNVERIFIED/);
    assert.equal(digest(readFileSync(receipt)), oldReceipt, 'A refused update changed the installation');

    runLifecycle(f, 'install', [...selection, ...installSafety]);
    runLifecycle(f, 'verify', selection);
    graph('sync');
    assert.ok(existsSync(newIndex), 'The candidate did not build its own index');
    assert.equal(digest(readFileSync(oldIndex)), oldIndexDigest, 'The candidate changed the 1.8.0 index');
    runLifecycle(f, 'update', [...roots, ...installSafety]);
    assertForeign(true);

    const newIndexDigest = digest(readFileSync(newIndex));
    runLifecycle(f, 'install', [...selection, ...installSafety], 0, previousCli);
    graph('status');
    assert.equal(digest(readFileSync(newIndex)), newIndexDigest, 'Rollback changed the candidate index');
    assertForeign(true);

    runLifecycle(f, 'install', [...selection, ...installSafety]);
    runLifecycle(f, 'uninstall', ['--all', '--purge-backups', ...provider, ...roots, '--non-interactive']);
    assert.equal(existsSync(receipt), false, 'Receipt survived a complete uninstall');
    assert.ok(existsSync(oldIndex) && existsSync(newIndex), 'Uninstall removed project indexes');
    assert.equal(digest(readFileSync(source)), sourceDigest, 'Project source changed');
    assertForeign(true);
  });
});
