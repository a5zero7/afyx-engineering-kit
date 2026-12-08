import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { installHostBridge } from '../afyx-host-bridge-lifecycle.mjs';
import { runUnifiedLifecycleProbe } from '../afyx-lifecycle-probe.mjs';
import { runProviderLifecycle } from '../afyx-provider-integration.mjs';

// Fixture provider backups must never enter (or evict entries from) the real profile backup store.
const isolatedBackupRoot = process.env.AFYX_BACKUP_ROOT ? null : mkdtempSync(join(tmpdir(), 'afyx-test-backups-'));
if (isolatedBackupRoot) {
  process.env.AFYX_BACKUP_ROOT = isolatedBackupRoot;
  process.once('exit', () => rmSync(isolatedBackupRoot, { recursive: true, force: true }));
}

const PROBE_SCRIPT = resolve(import.meta.dirname, '..', 'afyx-lifecycle-probe.mjs');

test('afyx-lifecycle-probe exits 2 on unknown CLI flag', () => {
  const res = spawnSync(process.execPath, [PROBE_SCRIPT, '--unknown-flag'], {
    encoding: 'utf8',
    timeout: 10_000,
  });
  assert.equal(res.status, 2);
  assert.match(res.stderr, /Unknown flag: --unknown-flag/);
});

test('afyx-lifecycle-probe --json defaults all 4 runtime roots from AFYX_INSTALL_ROOT', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'afyx-probe-roots-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const dir of ['afyx-graph', 'afyx-context', 'afyx-forge', 'host-bridge']) {
    mkdirSync(join(root, dir), { recursive: true });
  }
  const stdout = execFileSync(process.execPath, [PROBE_SCRIPT, '--json'], {
    encoding: 'utf8',
    env: { ...process.env, AFYX_INSTALL_ROOT: root },
    timeout: 15_000,
  });
  const parsed = JSON.parse(stdout);
  assert.deepEqual(
    Object.keys(parsed.runtimeDrift).sort(),
    ['afyx-context', 'afyx-forge', 'afyx-graph', 'afyx-host-bridge'],
  );
  assert.ok(parsed.hostBridge);
});

test('runProviderLifecycle normalizes array authorize and runUnifiedLifecycleProbe returns READY workflowVerify', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'afyx-probe-ready-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const installRoot = join(root, 'install');
  const hostBridgeRoot = join(installRoot, 'host-bridge');
  const geminiHome = join(root, 'gemini');
  const workspaceRoot = join(root, 'workspace');
  mkdirSync(geminiHome, { recursive: true });
  mkdirSync(workspaceRoot, { recursive: true });
  installHostBridge({ sourceRoot: resolve(import.meta.dirname, '..'), runtimeRoot: hostBridgeRoot });

  const antigravity = await runProviderLifecycle({
    providers: ['antigravity'],
    scope: 'global',
    workspaceRoot,
    geminiHome,
    node: process.execPath,
    entry: join(hostBridgeRoot, 'current', 'afyx-host-bridge.mjs'),
    server: 'afyx_workflow',
    mode: 'workflow',
    tool: 'afyx_workflow',
    installRoot,
    authorize: ['afyx-graph', 'afyx-context'],
    apply: true,
    verify: false,
  });
  assert.equal(antigravity.status, 'CONFIGURED_RESTART_REQUIRED', JSON.stringify(antigravity));

  const probe = await runUnifiedLifecycleProbe({
    providers: ['antigravity'],
    scope: 'global',
    workspaceRoot,
    geminiHome,
    node: process.execPath,
    installRoot,
    hostBridgeRoot,
  });
  assert.equal(probe.hostBridge.status, 'READY');
  assert.equal(probe.workflowVerify.status, 'CONFIGURED_RESTART_REQUIRED');
  assert.equal(probe.workflowVerify.providers[0].status, 'CONFIGURED_RESTART_REQUIRED');
});
