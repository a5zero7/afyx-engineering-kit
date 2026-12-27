import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PACKAGE_ROOT, subprocessEnvironment } from '../afyx-npm-installer.mjs';
import { decodeContract } from '../afyx-install-contract.mjs';

// The usage tracker runs on PowerShell 7 only and is the last stage of an installation. Windows
// PowerShell 5.1 used to fail there, with every other component installed and no receipt.
const skip = process.platform !== 'win32' && 'Windows PowerShell 5.1 exists on Windows only';
const REQUIRED = /Afyx Usage Intelligence requires PowerShell 7/;

/** A home of its own, so that nothing of the real installation is read or written. */
function sandbox(t) {
  const root = mkdtempSync(join(tmpdir(), 'afyx-ps7-'));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const afyx = join(root, '.afyx'), skills = join(root, '.agents', 'skills');
  const env = {
    ...process.env, HOME: root, USERPROFILE: root, CODEX_HOME: join(root, '.codex'), CLAUDE_CONFIG_DIR: join(root, '.claude'),
    APPDATA: join(root, 'AppData', 'Roaming'), LOCALAPPDATA: join(root, 'AppData', 'Local'), AFYX_GEMINI_HOME: join(root, '.gemini'),
    AFYX_INSTALL_ROOT: afyx, AFYX_GRAPH_RUNTIME_ROOT: join(afyx, 'graph'), AFYX_CONTEXT_RUNTIME_ROOT: join(afyx, 'context'),
    AFYX_FORGE_RUNTIME_ROOT: join(afyx, 'forge'), AFYX_HOST_BRIDGE_RUNTIME_ROOT: join(afyx, 'host-bridge'), CI: '1', NO_COLOR: '1',
  };
  const run = (shell, script, ...args) => {
    const result = spawnSync(shell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', join(PACKAGE_ROOT, script), ...args],
      { cwd: root, encoding: 'utf8', timeout: 120_000, windowsHide: true, env: subprocessEnvironment(shell, env) });
    return { status: result.status, stdout: result.stdout, output: result.stdout + result.stderr };
  };
  return { root, afyx, skills, run };
}

const select = (preset) => ['-Preset', preset, '-Provider', 'codex', '-SkipProviderConfiguration'];

test('Windows PowerShell 5.1 is refused before anything changes', { skip }, (t) => {
  const { root, afyx, skills, run } = sandbox(t), refused = run('powershell.exe', 'install.ps1', ...select('recommended'));
  assert.notEqual(refused.status, 0, refused.output);
  assert.match(refused.output.replace(/\s+/g, ' '), REQUIRED);
  for (const path of [afyx, skills, join(root, '.codex')]) assert.equal(existsSync(path), false, path);
});

test('the install plan names the blocker, and only where it applies', { skip }, (t) => {
  for (const [shell, preset, blocked] of [['powershell.exe', 'recommended', true], ['powershell.exe', 'minimal', false], ['pwsh', 'recommended', false]]) {
    const plan = sandbox(t).run(shell, 'install.ps1', ...select(preset), '-PlanJson');
    assert.equal(plan.status, 0, plan.output);
    assert.equal(decodeContract(plan.stdout, 'AfyxInstallPlan/v1').blockers.some((text) => REQUIRED.test(text)), blocked, `${shell} ${preset}`);
  }
});

test('doctor runs to its verdict without -SkillsRoot and looks for leftovers in the default folder', { skip }, (t) => {
  const { skills, run } = sandbox(t);
  mkdirSync(join(skills, '.afyx-forge.afyx-stage'), { recursive: true });
  for (const shell of ['powershell.exe', 'pwsh']) {
    const { status, output } = run(shell, 'scripts/afyx-doctor.ps1');
    assert.equal(status, 1, `${shell}\n${output}`);
    assert.match(output, /\[WARN\] Skill transaction remnant/, shell);
    assert.match(output, /\nPROJECT\r?\n[\s\S]*\nNOT READY/, shell);
  }
});
