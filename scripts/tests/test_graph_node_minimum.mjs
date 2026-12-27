import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { PACKAGE_ROOT, subprocessEnvironment } from '../afyx-npm-installer.mjs';
import { decodeContract } from '../afyx-install-contract.mjs';
import { componentSource } from '../afyx-runtime-drift.mjs';

// Graph cannot open an index where node:sqlite needs a flag: before Node 22.13.0 and, in the 23 line, before 23.4.0.
const windows = process.platform === 'win32';
const REQUIRED = /Afyx Graph requires Node\.js 22\.13\.0 or newer/;

/** A home of its own, and a `node` that reports `version` and, for old versions, has no node:sqlite. */
function sandbox(t, version, sqlite) {
  const root = mkdtempSync(join(tmpdir(), 'afyx-node-minimum-'));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const bin = join(root, 'bin'), skills = join(root, 'skills'), graph = join(root, 'graph');
  mkdirSync(bin);
  if (windows) {
    writeFileSync(join(bin, 'node.cmd'), `@echo off\r\nif "%~1"=="--version" (echo ${version}& exit /b 0)\r\n${sqlite ? '' : 'if "%~1"=="-e" exit /b 1\r\n'}"${process.execPath}" %*\r\n`);
  } else {
    writeFileSync(join(bin, 'node'), `#!/bin/sh\n[ "$1" != --version ] || { echo ${version}; exit 0; }\n${sqlite ? '' : '[ "$1" != -e ] || exit 1\n'}exec "${process.execPath}" "$@"\n`, { mode: 0o755 });
  }
  const pathKey = Object.keys(process.env).find((key) => key.toLowerCase() === 'path') ?? 'PATH';
  const env = {
    ...process.env, HOME: root, USERPROFILE: root, CI: '1', NO_COLOR: '1',
    AFYX_INSTALL_ROOT: join(root, '.afyx'), AFYX_GRAPH_RUNTIME_ROOT: graph,
    AFYX_CONTEXT_RUNTIME_ROOT: join(root, '.afyx', 'context'), AFYX_FORGE_RUNTIME_ROOT: join(root, '.afyx', 'forge'),
    AFYX_HOST_BRIDGE_RUNTIME_ROOT: join(root, '.afyx', 'host-bridge'),
    [pathKey]: `${bin}${delimiter}${process.env[pathKey]}`,
  };
  const run = (script, preset, { planJson = false, reportJson = false } = {}) => {
    const [command, args] = windows
      ? ['pwsh', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(PACKAGE_ROOT, `${script}.ps1`), '-Preset', preset, '-SkillsRoot', skills, '-SkipProviderConfiguration',
        ...(planJson ? ['-PlanJson'] : []), ...(reportJson ? ['-ReportJson'] : [])]]
      : ['bash', [join(PACKAGE_ROOT, `${script}.sh`), '--preset', preset, '--skills-root', skills, '--skip-provider-configuration',
        ...(script === 'install' ? ['--offline'] : []), ...(planJson ? ['--plan-json'] : []), ...(reportJson ? ['--report-json'] : [])]];
    const result = spawnSync(command, args, { encoding: 'utf8', timeout: 120_000, windowsHide: true, env: windows ? subprocessEnvironment('pwsh', env) : env });
    return { status: result.status, output: result.stdout + result.stderr, stdout: result.stdout };
  };
  return { root, skills, graph, run };
}

test('an install that includes Graph is refused before anything changes', (t) => {
  const { root, skills, graph, run } = sandbox(t, 'v22.12.0', false);
  const refused = run('install', 'recommended');
  assert.notEqual(refused.status, 0, refused.output);
  assert.match(refused.output.replace(/\s+/g, ' '), REQUIRED);
  for (const path of [skills, graph, join(root, '.afyx')]) assert.equal(existsSync(path), false, path);
});

test('the install plan names the blocker, and only where it applies', (t) => {
  for (const [version, sqlite, blocked] of [['v22.12.0', false, true], ['v23.3.0', false, true], ['v22.13.0', true, false]]) {
    const { run } = sandbox(t, version, sqlite), plan = run('install', 'recommended', { planJson: true });
    assert.equal(plan.status, 0, plan.output);
    assert.equal(decodeContract(plan.stdout, 'AfyxInstallPlan/v1').blockers.some((text) => REQUIRED.test(text)), blocked, version);
  }
});

test('verify fails when Graph is installed but this Node cannot open an index', (t) => {
  const { skills, graph, run } = sandbox(t, 'v22.12.0', false);
  const bin = join(graph, 'current', 'bin'), source = componentSource('afyx-graph');
  mkdirSync(bin, { recursive: true });
  if (windows) writeFileSync(join(bin, 'afyx-graph.cmd'), '@echo 2.1.0\r\n');
  else writeFileSync(join(bin, 'afyx-graph'), '#!/bin/sh\necho 2.1.0\n', { mode: 0o755 });
  writeFileSync(join(graph, 'metadata.json'), JSON.stringify({
    product_name: 'Afyx Graph', product_version: '2.1.0', ownership_class: 'AFYX',
    source_revision: execFileSync('git', ['-C', PACKAGE_ROOT, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
    component_revision: source.revision, ...(source.dirtyDigest ? { component_dirty_digest: source.dirtyDigest } : {}),
  }));
  const installed = run('install', 'minimal'); // the skills, so that only Graph can make verify fail
  assert.equal(installed.status, 0, installed.output);
  assert.ok(existsSync(skills));
  const verified = run('verify', 'minimal', { reportJson: true });
  assert.notEqual(verified.status, 0, verified.output);
  const row = decodeContract(verified.stdout, 'AfyxVerification/v1').rows.find(({ name }) => name === 'Afyx Graph');
  assert.equal(row?.state, 'FAIL', verified.output);
  assert.match(row.detail, /cannot load node:sqlite/);
});
