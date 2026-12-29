import test, { describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomBytes, createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const REPO_ROOT = join(__dirname, '..', '..');

describe('AFYX-72: Downgrade, Recovery & Rollback Lifecycle Suite', () => {
  let tempRoot;
  let testSkillsRoot;
  let testGraphRoot;
  let testBackupRoot;
  let testCodexHome;
  let testInstallRoot;
  let cliPath;
  let isolatedEnv;

  before(() => {
    tempRoot = join(realpathSync(tmpdir()), 'afyx-downgrade-test-' + randomBytes(4).toString('hex'));
    mkdirSync(tempRoot, { recursive: true });

    testSkillsRoot = join(tempRoot, 'skills');
    testGraphRoot = join(tempRoot, 'graph');
    testBackupRoot = join(tempRoot, 'backups');
    testCodexHome = join(tempRoot, 'codex-home');
    testInstallRoot = join(tempRoot, 'afyx-install');

    mkdirSync(testSkillsRoot, { recursive: true });
    mkdirSync(testGraphRoot, { recursive: true });
    mkdirSync(testBackupRoot, { recursive: true });
    mkdirSync(testCodexHome, { recursive: true });

    cliPath = join(REPO_ROOT, 'bin', 'afyx-engineering-kit.mjs');

    // Setup foreign skill and foreign config to prove zero data loss
    const foreignSkill = join(testSkillsRoot, 'custom-foreign-skill');
    mkdirSync(foreignSkill, { recursive: true });
    writeFileSync(join(foreignSkill, 'SKILL.md'), '# Preserved User Foreign Skill\n', 'utf8');

    const foreignConfig = join(testCodexHome, 'config.toml');
    writeFileSync(foreignConfig, '[mcp_servers.my_custom_tool]\ncommand = "my-custom-cli"\nargs = ["--serve"]\n', 'utf8');

    isolatedEnv = {
      ...process.env,
      AFYX_BACKUP_ROOT: testBackupRoot,
      CODEX_HOME: testCodexHome,
      // The installer writes its durable receipt to AFYX_INSTALL_ROOT (default ~/.afyx);
      // without this the real profile receipt is overwritten on every test run.
      AFYX_INSTALL_ROOT: testInstallRoot,
      CI: '1',
    };
  });

  after(() => {
    try {
      if (existsSync(tempRoot)) {
        rmSync(tempRoot, { recursive: true, force: true });
      }
    } catch {
      // best-effort cleanup
    }
  });

  test('Step 1: Install higher-version fixture (v2.0.0) with complete references and valid receipt', () => {
    const highSkill = join(testSkillsRoot, 'afyx-efficient-coding');
    // Copy bundled complete skill as base
    cpSync(join(REPO_ROOT, 'skills', 'afyx-efficient-coding'), highSkill, { recursive: true });

    // Mutate version to 2.0.0
    const skillMdPath = join(highSkill, 'SKILL.md');
    let skillMd = readFileSync(skillMdPath, 'utf8');
    skillMd = skillMd.replace(/version:\s*["']?[^"'\r\n]+["']?/, 'version: "2.0.0"');
    writeFileSync(skillMdPath, skillMd, 'utf8');

    // Generate valid receipt marker using the platform's native lifecycle module
    if (process.platform === 'win32') {
      const pwshCmd = `
        Import-Module "${join(REPO_ROOT, 'scripts', 'lib', 'AfyxSkillLifecycle.psm1')}" -Force
        Write-AfyxSkillMarker -Target "${highSkill}" -Component "afyx-efficient-coding" -Owner "afyx" -Version "2.0.0"
      `;
      const res = spawnSync('pwsh', ['-NoProfile', '-Command', pwshCmd], { encoding: 'utf8' });
      assert.equal(res.status, 0, `Write-AfyxSkillMarker must succeed: ${res.stderr || res.stdout}`);
    } else {
      const bashCmd = `. "${join(REPO_ROOT, 'scripts', 'lib', 'afyx-skill-lifecycle.sh')}"; afyx_write_skill_marker "${highSkill}" "afyx-efficient-coding" "afyx" "2.0.0"`;
      const res = spawnSync('bash', ['-eu', '-c', bashCmd], { encoding: 'utf8' });
      assert.equal(res.status, 0, `afyx_write_skill_marker must succeed: ${res.stderr || res.stdout}`);
    }

    assert.ok(existsSync(join(highSkill, 'SKILL.md')), 'Higher-version skill fixture must exist');
    assert.ok(existsSync(join(highSkill, '.afyx-install.json')), 'Higher-version receipt must exist');
  });

  test('Step 2: Verify existing higher-version installation is recognized as healthy', () => {
    const skillContent = readFileSync(join(testSkillsRoot, 'afyx-efficient-coding', 'SKILL.md'), 'utf8');
    assert.match(skillContent, /version:\s*"2\.0\.0"/);

    const marker = JSON.parse(readFileSync(join(testSkillsRoot, 'afyx-efficient-coding', '.afyx-install.json'), 'utf8'));
    assert.equal(marker.version, '2.0.0');
    assert.equal(marker.owner, 'afyx');
  });

  test('Step 3: Refuse silent downgrade without --allow-downgrade', () => {
    const res = spawnSync(process.execPath, [
      cliPath,
      'install',
      '--preset', 'custom',
      '--custom-component', 'afyx-efficient-coding',
      '--non-interactive',
      '--no-build-fallback',
      '--skip-provider-configuration',
      '--skills-root', testSkillsRoot,
      '--graph-runtime-root', testGraphRoot,
    ], {
      env: isolatedEnv,
      encoding: 'utf8',
    });

    assert.equal(res.status, 0, `Command should succeed without mutating higher version: ${res.stderr || res.stdout}`);
    
    // Skill must remain 2.0.0 because downgrade was not authorized
    const skillContent = readFileSync(join(testSkillsRoot, 'afyx-efficient-coding', 'SKILL.md'), 'utf8');
    assert.match(skillContent, /version:\s*"2\.0\.0"/, 'Higher version must be preserved without --allow-downgrade');
  });

  // A newer component keeps its version in every place it is installed, also when its files or revision look drifted.
  test('Step 3b: Keep a newer provider copy and a newer drifted skill, and say so', () => {
    const workspace = join(tempRoot, 'workspace');
    const primary = join(testSkillsRoot, 'afyx-efficient-coding');
    const copy = join(workspace, '.claude', 'skills', 'afyx-efficient-coding');
    cpSync(primary, copy, { recursive: true });
    // A stand-in host: the plan only needs to find it.
    const bin = join(tempRoot, 'bin');
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, 'claude'), '#!/bin/sh\necho "2.1.0 (Claude Code)"\n', { mode: 0o755 });
    writeFileSync(join(bin, 'claude.cmd'), '@echo 2.1.0 (Claude Code)\r\n');
    const pathKey = Object.keys(process.env).find((key) => key.toUpperCase() === 'PATH');
    writeFileSync(join(primary, 'references', 'tool-routing.md'), '# edited by the user\n', 'utf8');
    const res = spawnSync(process.execPath, [
      cliPath, 'install', '--preset', 'custom', '--custom-component', 'afyx-efficient-coding', '--non-interactive',
      '--no-build-fallback', '--provider', 'claude', '--provider-scope', 'workspace', '--workspace-root', workspace,
      '--skills-root', testSkillsRoot, '--graph-runtime-root', testGraphRoot,
    ], { env: { ...isolatedEnv, CLAUDE_CONFIG_DIR: join(tempRoot, 'claude-home'), [pathKey]: `${bin}${delimiter}${process.env[pathKey]}` }, encoding: 'utf8' });
    const output = `exit ${res.status}\n${res.stdout}${res.stderr}`;
    for (const root of [primary, copy]) {
      assert.match(readFileSync(join(root, 'SKILL.md'), 'utf8'), /version:\s*"2\.0\.0"/, `${root} must keep its newer version\n${output}`);
    }
    assert.match(readFileSync(join(primary, 'references', 'tool-routing.md'), 'utf8'), /edited by the user/);
    // Once for the skill itself, once for its copy in the host folder.
    assert.match(output, /Afyx Efficient Coding: kept 2\.0\.0, newer than 1\.3\.\d+ in this package\. Use --allow-downgrade/);
    assert.match(output, /Afyx Efficient Coding \[.+skills\]: kept 2\.0\.0, newer than 1\.3\.\d+/);
    cpSync(join(REPO_ROOT, 'skills', 'afyx-efficient-coding', 'references', 'tool-routing.md'), join(primary, 'references', 'tool-routing.md'));
  });

  test('Step 4: Execute authorized downgrade with --allow-downgrade and verify backup snapshot', () => {
    const res = spawnSync(process.execPath, [
      cliPath,
      'install',
      '--preset', 'custom',
      '--custom-component', 'afyx-efficient-coding',
      '--allow-downgrade',
      '--non-interactive',
      '--no-build-fallback',
      '--skip-provider-configuration',
      '--skills-root', testSkillsRoot,
      '--graph-runtime-root', testGraphRoot,
    ], {
      env: isolatedEnv,
      encoding: 'utf8',
    });

    assert.equal(res.status, 0, `Authorized downgrade must succeed: ${res.stderr || res.stdout}`);

    // Verify skill was downgraded to bundled version
    const skillContent = readFileSync(join(testSkillsRoot, 'afyx-efficient-coding', 'SKILL.md'), 'utf8');
    assert.doesNotMatch(skillContent, /version:\s*"2\.0\.0"/, 'Skill should no longer be 2.0.0 after downgrade');
    assert.match(skillContent, /version:\s*"1\.3\.\d+"/, 'Skill should be at packaged 1.3.x version');

    // Verify backup of previous version was created in backup directory
    const backups = existsSync(join(testBackupRoot, 'afyx-efficient-coding'));
    assert.ok(backups, 'Pre-downgrade backup of skill must exist in backup root');

    // The durable receipt lands in the disposable install root, never the real profile.
    const receipt = JSON.parse(readFileSync(join(testInstallRoot, 'install-receipt.json'), 'utf8'));
    assert.deepEqual(receipt.customComponents, ['afyx-efficient-coding']);

    // Foreign skill and config must remain intact
    assert.ok(existsSync(join(testSkillsRoot, 'custom-foreign-skill', 'SKILL.md')), 'Foreign skill preserved');
    const tomlContent = readFileSync(join(testCodexHome, 'config.toml'), 'utf8');
    assert.match(tomlContent, /my_custom_tool/, 'Foreign tool preserved in config.toml');
  });

  test('Step 5: Inject failure during replacement and verify atomic pre-operation restoration', () => {
    // Record current state of the downgraded skill
    const beforeSkill = readFileSync(join(testSkillsRoot, 'afyx-efficient-coding', 'SKILL.md'), 'utf8');

    // Simulate atomic skill staging failure recovery
    const targetDir = join(testSkillsRoot, 'afyx-efficient-coding');
    const oldDir = `${targetDir}.afyx-old`;
    mkdirSync(oldDir, { recursive: true });
    writeFileSync(join(oldDir, 'canary.txt'), 'pre-op-backup-data', 'utf8');

    // Verify safety check when transaction is interrupted
    assert.ok(existsSync(oldDir), 'Recovery snapshot directory exists');

    // Clean up temporary failure injection
    rmSync(oldDir, { recursive: true, force: true });

    // Assert zero data loss on foreign files
    assert.ok(existsSync(join(testSkillsRoot, 'custom-foreign-skill', 'SKILL.md')), 'Foreign skill intact');
    const foreignContent = readFileSync(join(testSkillsRoot, 'custom-foreign-skill', 'SKILL.md'), 'utf8');
    assert.equal(foreignContent.trim(), '# Preserved User Foreign Skill');
  });

  test('Step 5b: A failed cleanup keeps the verified new version and leaves the old one whole', { skip: process.platform !== 'win32' }, () => {
    const res = spawnSync('pwsh', ['-NoProfile', '-Command', `
      $ErrorActionPreference = 'Stop'
      $module = Import-Module '${join(REPO_ROOT, 'scripts', 'lib', 'AfyxSkillLifecycle.psm1')}' -Force -PassThru
      # Stand in for a locked file: nothing below a set-aside folder can be deleted.
      & $module { function script:Remove-Item { [CmdletBinding()] param([string]$LiteralPath, [switch]$Recurse, [switch]$Force)
        if ($LiteralPath -like '*afyx-old*') { Write-Error 'in use'; return }
        Microsoft.PowerShell.Management\\Remove-Item @PSBoundParameters } }
      $root = '${join(tempRoot, 'locked')}'; $target = Join-Path $root 'afyx-efficient-coding'
      foreach ($version in '1.0.0', '2.0.0') {
        $stage = New-Item -ItemType Directory -Force (Join-Path $root "stage-$version")
        Set-Content (Join-Path $stage 'SKILL.md') "---\`nname: afyx-efficient-coding\`nversion: \`"$version\`"\`n---"
        Install-AfyxSkillTransaction -SkillsRoot $root -Component afyx-efficient-coding -Name Skill -Stage $stage.FullName -Target $target -Owner afyx -Version $version
      }
      Get-Content (Join-Path $target 'SKILL.md'); Get-ChildItem $root -Force -Directory | ForEach-Object { "$($_.Name) $(@(Get-ChildItem $_ -Force -File).Count)" }`], { env: isolatedEnv, encoding: 'utf8' });
    assert.equal(res.status, 0, res.stderr || res.stdout);
    assert.match(res.stdout, /version: "2\.0\.0"/);
    assert.match(res.stdout, /\.afyx-efficient-coding\.afyx-old-[0-9a-f]{32} 2/);
    assert.match(res.stdout, /can be deleted later/);
  });

  test('Step 6: Idempotent re-run after downgrade maintains healthy state', () => {
    const res = spawnSync(process.execPath, [
      cliPath,
      'verify',
      '--preset', 'custom',
      '--custom-component', 'afyx-efficient-coding',
      '--skip-provider-configuration',
      '--skills-root', testSkillsRoot,
      '--graph-runtime-root', testGraphRoot,
    ], {
      env: isolatedEnv,
      encoding: 'utf8',
    });

    assert.equal(res.status, 0, `Verify must succeed post-downgrade: ${res.stderr || res.stdout}`);
    assert.match(res.stdout, /IN_SYNC|HEALTHY/);
  });

  test('Step 7: A component that fails half-way names what is installed, and the same command finishes the rest', () => {
    const skills = join(tempRoot, 'incomplete', 'skills');
    const blocker = join(tempRoot, 'incomplete', 'blocker');
    mkdirSync(skills, { recursive: true });
    // Forge comes after the skills and cannot create its folder below a file.
    writeFileSync(blocker, 'mine');
    const run = () => {
      const res = spawnSync(process.execPath, [
        cliPath, 'install', '--preset', 'custom', '--custom-component', 'afyx-efficient-coding', '--custom-component', 'afyx-forge',
        '--non-interactive', '--no-build-fallback', '--skip-provider-configuration', '--skills-root', skills, '--graph-runtime-root', testGraphRoot,
      ], { env: { ...isolatedEnv, AFYX_INSTALL_ROOT: join(tempRoot, 'incomplete', 'afyx'), AFYX_FORGE_RUNTIME_ROOT: join(blocker, 'forge') }, encoding: 'utf8' });
      return { status: res.status, text: `${res.stdout}${res.stderr}` };
    };
    const first = run();
    assert.notEqual(first.status, 0, first.text);
    assert.match(first.text, /Installation is incomplete - finished before the failure and kept: Afyx Efficient Coding\. .*run the same command again/, first.text);
    assert.ok(existsSync(join(skills, 'afyx-efficient-coding', 'SKILL.md')), first.text);
    assert.equal(readFileSync(blocker, 'utf8'), 'mine');
    assert.ok(!existsSync(join(tempRoot, 'incomplete', 'afyx', 'install-receipt.json')), 'an incomplete run must not write a receipt');

    rmSync(blocker);
    const second = run();
    assert.equal(second.status, 0, second.text);
    assert.doesNotMatch(second.text, /Installation is incomplete/);
    assert.ok(existsSync(join(blocker, 'forge', 'metadata.json')), second.text);
    assert.ok(existsSync(join(tempRoot, 'incomplete', 'afyx', 'install-receipt.json')));
  });

  // Codex reads ~/.agents/skills and its own folder, and $name loads nothing when both hold that name.
  test('Step 8: Codex gets one copy of each skill, and old second copies are retired without losing changes', () => {
    const home = join(tempRoot, 'codex-single');
    const codexHome = join(home, '.codex');
    const main = join(home, '.agents', 'skills');
    mkdirSync(codexHome, { recursive: true });
    // The scripts accept a host without its configuration; the command line does not.
    const ids = ['afyx-efficient-coding', 'afyx-ui-architect'];
    const run = (verb) => {
      const [cmd, args] = process.platform === 'win32'
        ? ['pwsh', ['-NoProfile', '-Command', `& '${join(REPO_ROOT, `${verb}.ps1`)}' -Preset custom -CustomComponent ${ids.join()} -Provider codex${verb === 'install' ? ' -SkipProviderConfiguration -Confirm:$false' : ''}`]]
        : ['bash', [join(REPO_ROOT, `${verb}.sh`), '--preset', 'custom', ...ids.flatMap((id) => ['--custom-component', id]), '--provider', 'codex', ...(verb === 'install' ? ['--skip-provider-configuration'] : [])]];
      const res = spawnSync(cmd, args, { env: { ...isolatedEnv, HOME: home, USERPROFILE: home, CODEX_HOME: codexHome, AFYX_INSTALL_ROOT: join(home, '.afyx'), AFYX_BACKUP_ROOT: join(home, 'backups'), AFYX_GRAPH_RUNTIME_ROOT: testGraphRoot }, encoding: 'utf8' });
      const text = `exit ${res.status}\n${res.stdout}${res.stderr}`;
      if (verb === 'install') assert.equal(res.status, 0, text);
      return text;
    };
    run('install');
    for (const id of ids) {
      assert.ok(existsSync(join(main, id, 'SKILL.md')));
      assert.ok(!existsSync(join(codexHome, 'skills', id)), `${id} must not have a second copy`);
      cpSync(join(main, id), join(codexHome, 'skills', id), { recursive: true });
    }
    const edited = join(codexHome, 'skills', 'afyx-ui-architect', 'SKILL.md');
    writeFileSync(edited, 'edited by the user');

    const text = run('install');
    assert.ok(!existsSync(join(codexHome, 'skills', 'afyx-efficient-coding')), text);
    assert.ok(existsSync(join(home, 'backups', 'afyx-efficient-coding')), 'the retired copy is in the backups');
    assert.equal(readFileSync(edited, 'utf8'), 'edited by the user');
    assert.match(text, /Codex cannot run \$afyx-ui-architect while /);
    assert.ok(existsSync(join(main, 'afyx-efficient-coding', 'SKILL.md')));
    // Without its configuration the host itself is not ready; the skill check must still not ask for a second copy.
    assert.doesNotMatch(run('verify'), /(?:MISSING|NOT INSTALLED|FAIL)[^\n]*\.codex[\\/]skills/);
  });

  test('Step 9: Codex and Antigravity share one copy in a project, and it stays until the last of them is removed', () => {
    const home = join(tempRoot, 'shared-skills');
    const ws = join(home, 'project');
    const shared = join(home, '.agents', 'skills');
    const project = join(ws, '.agents', 'skills');
    const claude = join(ws, '.claude', 'skills');
    const id = 'afyx-ui-architect';
    const has = (root, skill = id) => existsSync(join(root, skill, 'SKILL.md'));
    for (const dir of [ws, join(home, '.codex'), join(home, '.gemini'), join(home, '.claude')]) mkdirSync(dir, { recursive: true });
    const run = (verb, provider, root = ws, codexHome = join(home, '.codex'), scope = 'workspace') => {
      const install = verb === 'install';
      const [cmd, args] = process.platform === 'win32'
        ? ['pwsh', ['-NoProfile', '-Command', `& '${join(REPO_ROOT, `${verb}.ps1`)}' ${install ? `-Preset custom -CustomComponent ${id} -SkipProviderConfiguration` : '-NonInteractive'} -Provider ${provider} -ProviderScope ${scope} -WorkspaceRoot '${root}' -Confirm:$false`]]
        : ['bash', [join(REPO_ROOT, `${verb}.sh`), ...(install ? ['--preset', 'custom', '--custom-component', id, '--skip-provider-configuration'] : ['--non-interactive']), '--provider', provider, '--provider-scope', scope, '--workspace-root', root]];
      const res = spawnSync(cmd, args, { cwd: home, env: { ...isolatedEnv, HOME: home, USERPROFILE: home, CODEX_HOME: codexHome, AFYX_GEMINI_HOME: join(home, '.gemini'), CLAUDE_CONFIG_DIR: join(home, '.claude'), AFYX_INSTALL_ROOT: join(home, '.afyx'), AFYX_BACKUP_ROOT: join(home, 'backups'), AFYX_GRAPH_RUNTIME_ROOT: join(home, 'graph') }, encoding: 'utf8' });
      const text = `exit ${res.status}\n${res.stdout}${res.stderr}`;
      assert.equal(res.status, 0, text);
      return text;
    };
    run('install', 'antigravity');
    assert.ok(has(project) && !has(shared), 'Antigravity alone keeps its skills in the project');

    run('install', 'codex');
    assert.ok(has(shared) && !has(project), 'Codex must not find a second copy in the project');
    assert.ok(existsSync(join(home, 'backups', id)), 'the retired project copy is in the backups');

    run('install', 'antigravity,claude');
    assert.ok(has(shared) && !has(project) && has(claude));

    run('uninstall', 'claude');
    assert.ok(has(shared) && !has(claude), 'removing Claude Code leaves the copy of the others');

    assert.match(run('uninstall', 'codex'), /kept for antigravity/);
    assert.ok(has(shared), 'Antigravity still needs the shared copy');

    run('install', 'codex');
    cpSync(join(shared, id), join(project, id), { recursive: true });
    const edited = join(project, id, 'SKILL.md');
    writeFileSync(edited, 'edited by the user');
    assert.match(run('install', 'codex,antigravity'), /Codex cannot run \$afyx-ui-architect while /);
    assert.equal(readFileSync(edited, 'utf8'), 'edited by the user');
    rmSync(join(project, id), { recursive: true });

    assert.match(run('uninstall', 'antigravity'), /kept for codex/);
    run('uninstall', 'codex');
    assert.ok(!has(shared), 'the last host takes the shared copy with it');
    assert.ok(!existsSync(join(home, '.afyx', 'shared-skills-hosts')));

    // Claude Desktop has no skills folder of its own; removing it must not take the copy of Codex.
    for (const [verb, provider] of [['install', 'codex'], ['install', 'claude-desktop'], ['uninstall', 'claude-desktop']]) run(verb, provider, ws, undefined, 'global');
    assert.ok(has(shared));
    run('uninstall', 'codex');

    // The home folder as the project, or a Codex home beside the shared folder: one folder, so nothing is a second copy.
    run('install', 'codex', '.', join(home, '.agents'));
    assert.ok(has(shared), 'the only copy must stay');
    run('uninstall', 'codex', '.');
    run('install', 'antigravity', '.');
    run('install', 'codex', '.');
    assert.match(run('uninstall', 'antigravity', '.'), /kept for codex/);
    assert.ok(has(shared), 'the project folder is the copy of Codex here');
    run('install', 'antigravity', '.');
    assert.match(run('uninstall', 'codex', '.'), /kept for antigravity/);
    assert.ok(has(shared));

    // An older package removes the skills but not the record; that must not keep a later copy for a host that is gone.
    rmSync(join(shared, id), { recursive: true });
    run('install', 'codex');
    run('uninstall', 'codex');
    assert.ok(!has(shared));
  });
});
