import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = fileURLToPath(new URL('../../', import.meta.url));

test('POSIX installer and uninstaller wire the workflow only to supported scopes', {
  skip: process.platform === 'win32',
  timeout: 60_000,
}, (t) => {
  const temp = mkdtempSync(join(tmpdir(), 'afyx-posix-workflow-'));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const home = join(temp, 'home');
  const bin = join(temp, 'bin');
  const graph = join(temp, 'graph');
  const entryDir = join(graph, 'current', 'lib', 'dist', 'bin');
  const log = join(temp, 'calls');
  for (const dir of [home, bin, entryDir]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(entryDir, 'afyx-graph.js'), 'export {};\n');
  // Exercise the real bridge lifecycle while recording provider calls without
  // invoking real host CLIs or changing a user's configuration.
  const shim = join(bin, 'node');
  writeFileSync(shim, `#!/usr/bin/env bash
if [[ "$1" == */afyx-provider-integration.mjs ]]; then
  printf '%s\\n' "$*" >> "$AFYX_TEST_LOG"
  if [[ "\${AFYX_TEST_FAIL_WORKFLOW:-}" == 1 && "$*" == *"--mode workflow"* ]]; then
    printf '{"status":"BLOCKED"}\\n'
    exit 2
  fi
  printf '{"status":"READY","providers":[]}\\n'
else
  exec "$AFYX_TEST_NODE" "$@"
fi
`);
  chmodSync(shim, 0o755);
  for (const name of ['claude', 'codex', 'agy', 'antigravity']) {
    const path = join(bin, name);
    writeFileSync(path, '#!/bin/sh\necho "1.0.0"\n');
    chmodSync(path, 0o755);
  }
  const env = {
    ...process.env, HOME: home, USERPROFILE: home, CI: '1',
    PATH: `${bin}:${process.env.PATH}`, CODEX_HOME: join(home, '.codex'),
    CODEX_SKILLS_ROOT: join(home, '.agents', 'skills'),
    CLAUDE_CONFIG_DIR: join(home, '.claude'), AFYX_GEMINI_HOME: join(home, '.gemini'),
    AFYX_INSTALL_ROOT: join(home, '.afyx'), AFYX_GRAPH_RUNTIME_ROOT: graph,
    AFYX_CONTEXT_RUNTIME_ROOT: join(home, '.afyx', 'context'),
    AFYX_FORGE_RUNTIME_ROOT: join(home, '.afyx', 'forge'),
    AFYX_BACKUP_ROOT: join(temp, 'backups'),
    AFYX_TEST_NODE: process.execPath, AFYX_TEST_LOG: log,
  };
  delete env.AFYX_HOST_BRIDGE_RUNTIME_ROOT;
  const run = (script, args, overrides = {}, expectedStatus = 0) => {
    const result = spawnSync('bash', [join(root, script), ...args], {
      cwd: root, env: { ...env, ...overrides }, encoding: 'utf8', timeout: 40_000,
    });
    assert.equal(result.status, expectedStatus, `${script}: ${result.error || ''}\n${result.stdout}\n${result.stderr}`);
  };
  const calls = () => existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean) : [];
  const install = ['--component', 'afyx-graph=skip', '--provider', 'claude',
    '--provider-scope', 'workspace', '--workspace-root', join(temp, 'project')];
  run('install.sh', install);
  const workflow = calls().find(line => line.includes('--mode workflow'));
  assert.ok(workflow?.includes('--providers claude --scope workspace'));
  assert.ok(workflow.includes('--server afyx_workflow'));
  assert.ok(existsSync(join(home, '.afyx', 'host-bridge', 'current', 'afyx-host-bridge.mjs')));

  writeFileSync(log, '');
  run('uninstall.sh', ['--remove-provider-configuration', '--non-interactive',
    '--provider', 'claude', '--provider-scope', 'workspace', '--workspace-root', join(temp, 'project')]);
  assert.ok(calls().some(line => line.includes('--mode workflow') && line.includes('--uninstall')));
  assert.ok(existsSync(join(home, '.afyx', 'host-bridge')), 'scoped removal must keep shared bridge');

  writeFileSync(log, '');
  run('install.sh', ['--component', 'afyx-graph=skip', '--provider', 'codex,antigravity,claude',
    '--provider-scope', 'global']);
  assert.ok(calls().some(line => line.includes('--providers claude,codex,antigravity --scope global') && line.includes('--mode workflow')));
  const workspaceProviders = ['--provider', 'codex,antigravity', '--provider-scope', 'workspace',
    '--workspace-root', join(temp, 'project')];
  writeFileSync(log, '');
  run('install.sh', ['--component', 'afyx-graph=skip', ...workspaceProviders], {}, 1);
  run('install.sh', ['--component', 'afyx-graph=skip', '--skip-graph-mcp', ...workspaceProviders]);
  assert.ok(!calls().some(line => line.includes('--mode workflow')), 'install must respect workspace scope');
  writeFileSync(log, '');
  run('uninstall.sh', ['--remove-provider-configuration', '--non-interactive', ...workspaceProviders]);
  assert.ok(!calls().some(line => line.includes('--mode workflow')), 'uninstall must respect workspace scope');
  writeFileSync(log, '');
  run('install.sh', [...install, '--skip-graph-mcp']);
  assert.ok(!calls().some(line => line.includes('--mode workflow')), 'explicit MCP skip must be respected');
  run('uninstall.sh', ['--remove-provider-configuration', '--non-interactive',
    '--provider', 'claude', '--provider-scope', 'workspace', '--workspace-root', join(temp, 'project')],
    { AFYX_TEST_FAIL_WORKFLOW: '1' }, 1);
  assert.ok(existsSync(join(home, '.afyx', 'host-bridge')), 'failed removal must retain the bridge');
});

test('uninstall --all runs provider and bridge removal with the Node it found, even when only node.exe exists', {
  skip: process.platform === 'win32',
  timeout: 90_000,
}, (t) => {
  // macOS tmpdir() is under /var, a symlink; installers refuse runtime paths that traverse one.
  const temp = realpathSync(mkdtempSync(join(tmpdir(), 'afyx-posix-node-cmd-')));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const home = join(temp, 'home');
  const project = join(temp, 'project');
  const installBin = join(temp, 'install-bin');
  const onlyExe = join(temp, 'only-exe-bin');
  const graph = join(temp, 'graph');
  const log = join(temp, 'calls');
  for (const dir of [home, project, installBin, onlyExe, join(graph, 'current', 'lib', 'dist', 'bin')]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(graph, 'current', 'lib', 'dist', 'bin', 'afyx-graph.js'), 'export {};\n');
  // One recording shim: provider registration is answered here, everything else runs the real Node.
  const shim = `#!/usr/bin/env bash
if [[ "$1" == */afyx-provider-integration.mjs ]]; then
  printf 'provider %s\\n' "$*" >> "$AFYX_TEST_LOG"
  if [[ "\${AFYX_TEST_BLOCK_PROVIDER:-}" == 1 && "$*" != *"--mode workflow"* ]]; then
    printf '{"providers":[{"provider":"claude","status":"BLOCKED","reason":"HOST_RUNNING"}]}\\n'
    exit 2
  fi
  printf '{"status":"READY","providers":[]}\\n'
  exit 0
fi
[[ "$1" == */afyx-host-bridge-lifecycle.mjs ]] && printf 'bridge %s\\n' "$*" >> "$AFYX_TEST_LOG"
exec "$AFYX_TEST_NODE" "$@"
`;
  for (const [dir, name] of [[installBin, 'node'], [onlyExe, 'node.exe']]) {
    writeFileSync(join(dir, name), shim);
    chmodSync(join(dir, name), 0o755);
    for (const host of ['claude', 'codex', 'agy', 'antigravity']) { writeFileSync(join(dir, host), '#!/bin/sh\necho "1.0.0"\n'); chmodSync(join(dir, host), 0o755); }
  }
  // The uninstall PATH keeps system tools but no directory that holds a `node`.
  const withoutNode = (process.env.PATH ?? '').split(':').filter((dir) => dir && !existsSync(join(dir, 'node')));
  const env = {
    ...process.env, HOME: home, USERPROFILE: home, CI: '1', CODEX_HOME: join(home, '.codex'),
    CODEX_SKILLS_ROOT: join(home, '.agents', 'skills'), CLAUDE_CONFIG_DIR: join(home, '.claude'),
    AFYX_GEMINI_HOME: join(home, '.gemini'), AFYX_INSTALL_ROOT: join(home, '.afyx'),
    AFYX_CONTEXT_RUNTIME_ROOT: join(home, '.afyx', 'context'), AFYX_FORGE_RUNTIME_ROOT: join(home, '.afyx', 'forge'),
    AFYX_BACKUP_ROOT: join(temp, 'backups'), AFYX_TEST_NODE: process.execPath, AFYX_TEST_LOG: log,
  };
  delete env.AFYX_HOST_BRIDGE_RUNTIME_ROOT;
  const run = (script, args, overrides) => spawnSync('bash', [join(root, script), ...args], {
    cwd: root, env: { ...env, ...overrides }, encoding: 'utf8', timeout: 60_000 });
  const scope = ['--provider-scope', 'workspace', '--workspace-root', project];
  const installed = run('install.sh', ['--component', 'afyx-graph=skip', '--provider', 'claude', ...scope],
    { PATH: `${installBin}:${process.env.PATH}`, AFYX_GRAPH_RUNTIME_ROOT: graph });
  assert.equal(installed.status, 0, installed.stderr);
  const bridge = join(home, '.afyx', 'host-bridge');
  assert.ok(existsSync(join(bridge, 'current', 'afyx-host-bridge.mjs')));
  const uninstallEnv = { PATH: [onlyExe, ...withoutNode].join(':'), AFYX_GRAPH_RUNTIME_ROOT: join(temp, 'no-graph') };
  assert.equal(spawnSync('bash', ['-c', 'command -v node'], { env: { ...env, ...uninstallEnv } }).status, 1, 'no node on the uninstall PATH');

  // A blocked provider: its JSON is summarized by node.exe, and the shared bridge stays.
  writeFileSync(log, '');
  const blocked = run('uninstall.sh', ['--all', '--non-interactive', '--provider', 'claude', ...scope], { ...uninstallEnv, AFYX_TEST_BLOCK_PROVIDER: '1' });
  assert.equal(blocked.status, 1, blocked.stderr);
  assert.match(blocked.stderr, /provider removal blocked\/partial \(claude:BLOCKED:HOST_RUNNING\)/);
  assert.ok(existsSync(bridge), 'a blocked removal keeps the bridge');
  assert.ok(!readFileSync(log, 'utf8').includes('bridge '), 'no bridge removal while blocked');

  // Unscoped --all: provider and workflow entries go, then node.exe removes the bridge.
  writeFileSync(log, '');
  const all = run('uninstall.sh', ['--all', '--non-interactive', ...scope], uninstallEnv);
  assert.equal(all.status, 0, `${all.stdout}\n${all.stderr}`);
  const calls = readFileSync(log, 'utf8');
  assert.match(calls, /provider .*--mode workflow.*--uninstall/);
  assert.match(calls, /bridge .*afyx-host-bridge-lifecycle\.mjs --runtime-root .* --uninstall/);
  assert.equal(existsSync(join(bridge, 'current')), false, 'bridge removed');
});
