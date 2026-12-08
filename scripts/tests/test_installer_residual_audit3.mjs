import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { applySkillInstall, packageSkill, previewSkillInstall, rollbackSkillInstall } from '../afyx-skill-engineering.mjs';
import { inspectAntigravity, runProviderLifecycle } from '../afyx-provider-integration.mjs';
import { inspectClaude, integrateClaude } from '../afyx-claude-integration.mjs';

// Fixture provider backups must never enter (or evict entries from) the real profile backup store.
const isolatedBackupRoot = process.env.AFYX_BACKUP_ROOT ? null : mkdtempSync(join(tmpdir(), 'afyx-test-backups-'));
if (isolatedBackupRoot) {
  process.env.AFYX_BACKUP_ROOT = isolatedBackupRoot;
  process.once('exit', () => rmSync(isolatedBackupRoot, { recursive: true, force: true }));
}

const REPO_ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));

function makeTempDir(prefix) {
  return realpathSync.native(mkdtempSync(join(tmpdir(), prefix)));
}

test('IN-02: Claude global/user afyx_workflow omits --project-root, workspace retains it, and stale global entry is repaired', async () => {
  const root = makeTempDir('afyx-in02-claude-');
  try {
    const installRoot = join(root, 'afyx-install');
    const workspace = join(root, 'workspace-a');
    const claudeConfigDir = join(root, 'claude-cfg');
    const entry = join(installRoot, 'host-bridge', 'current', 'afyx-host-bridge.mjs');
    const fakeClaude = join(root, process.platform === 'win32' ? 'claude.cmd' : 'claude');
    mkdirSync(join(installRoot, 'host-bridge', 'current'), { recursive: true });
    mkdirSync(workspace, { recursive: true });
    mkdirSync(claudeConfigDir, { recursive: true });
    writeFileSync(entry, `
      import readline from 'node:readline';
      const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
      rl.on('line', (line) => {
        if (!line.trim()) return;
        const msg = JSON.parse(line);
        if (msg.method === 'initialize') {
          console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2024-11-05', capabilities: {}, serverInfo: { name: 'stub', version: '1.0' } } }));
        } else if (msg.method === 'tools/list') {
          console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { tools: [{ name: 'afyx_workflow' }] } }));
        }
      });
    `);

    // Fake claude CLI that manages <claudeConfigDir>/.claude.json
    const cliScript = join(root, 'fake-claude.mjs');
    writeFileSync(cliScript, `
      import { readFileSync, writeFileSync, existsSync } from 'node:fs';
      import { join } from 'node:path';
      const cfgPath = join(${JSON.stringify(claudeConfigDir)}, '.claude.json');
      const args = process.argv.slice(2);
      const readDoc = () => existsSync(cfgPath) ? JSON.parse(readFileSync(cfgPath, 'utf8')) : {};
      if (args[0] === 'mcp' && args[1] === 'add-json') {
        const sIdx = args.indexOf('--scope');
        const scope = sIdx >= 0 ? args[sIdx + 1] : 'local';
        const name = args[2];
        const payload = JSON.parse(args[3]);
        const doc = readDoc();
        if (scope === 'user') {
          doc.mcpServers = doc.mcpServers || {};
          doc.mcpServers[name] = payload;
        }
        writeFileSync(cfgPath, JSON.stringify(doc, null, 2));
        process.exit(0);
      }
      if (args[0] === 'mcp' && args[1] === 'remove') {
        const name = args[args.length - 1];
        const doc = readDoc();
        if (doc.mcpServers) delete doc.mcpServers[name];
        writeFileSync(cfgPath, JSON.stringify(doc, null, 2));
        process.exit(0);
      }
      if (args[0] === 'mcp' && args[1] === 'get') {
        const name = args[2];
        const doc = readDoc();
        const entry = doc.mcpServers?.[name];
        if (!entry) process.exit(1);
        console.log(JSON.stringify({ name, scope: 'user', entry }));
        process.exit(0);
      }
      process.exit(0);
    `);
    if (process.platform === 'win32') {
      writeFileSync(fakeClaude, `@echo off\r\n"${process.execPath}" "${cliScript}" %*\r\n`);
    } else {
      writeFileSync(fakeClaude, `#!/bin/sh\nexec "${process.execPath}" "${cliScript}" "$@"\n`, { mode: 0o755 });
    }

    // Seed stale global afyx_workflow with fixed --project-root
    const claudeJsonPath = join(claudeConfigDir, '.claude.json');
    writeFileSync(claudeJsonPath, JSON.stringify({
      mcpServers: {
        foreign_tool: { command: 'node', args: ['foreign.js'] },
        afyx_workflow: {
          command: process.execPath,
          args: [entry, 'serve', '--mcp', '--install-root', installRoot, '--project-root', workspace, '--provider', 'claude', '--authorize', 'afyx-graph,afyx-context'],
        },
      },
    }));

    const globalOpts = {
      scope: 'global',
      workspaceRoot: workspace,
      installRoot,
      claudeConfigDir,
      claude: fakeClaude,
      node: process.execPath,
      entry,
      server: 'afyx_workflow',
      mode: 'workflow',
      tool: 'afyx_workflow',
      authorize: 'afyx-graph,afyx-context',
      apply: true,
    };
    const before = inspectClaude(globalOpts);
    assert.equal(before.state, 'MCP_STALE_OWNED');

    const applied = await integrateClaude(globalOpts);
    assert.equal(applied.status, 'READY', JSON.stringify(applied));
    const docAfter = JSON.parse(readFileSync(claudeJsonPath, 'utf8'));
    assert.deepEqual(docAfter.mcpServers.foreign_tool, { command: 'node', args: ['foreign.js'] });
    assert.equal(docAfter.mcpServers.afyx_workflow.args.includes('--project-root'), false, 'global Claude afyx_workflow must omit --project-root');

    // Workspace scope retains --project-root
    const wsInspect = inspectClaude({ ...globalOpts, scope: 'workspace' });
    assert.equal(wsInspect.expected.args.includes('--project-root'), true, 'workspace Claude afyx_workflow must retain --project-root');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('N11: rollbackSkillInstall performs 3-step rotation (target -> retired, backup -> target, retired -> backup)', () => {
  const root = makeTempDir('afyx-n11-rollback-');
  try {
    const skillsRoot = join(root, 'skills');
    mkdirSync(skillsRoot, { recursive: true });
    const v1 = join(root, 'src-v1', 'afyx-test-skill');
    const v2 = join(root, 'src-v2', 'afyx-test-skill');
    for (const [dir, ver] of [[v1, '1.0.0'], [v2, '2.0.0']]) {
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'SKILL.md'), `---\nname: afyx-test-skill\ndescription: Test skill ${ver}\n---\n# ${ver}\n`);
    }
    const auth = () => true;
    const pkg1 = packageSkill(v1);
    const prev1 = previewSkillInstall(pkg1, { provider: 'codex', scope: 'workspace', skillsRoot });
    applySkillInstall(pkg1, prev1, { authorize: auth });
    const pkg2 = packageSkill(v2);
    const prev2 = previewSkillInstall(pkg2, { provider: 'codex', scope: 'workspace', skillsRoot });
    applySkillInstall(pkg2, prev2, { authorize: auth });

    const rolled = rollbackSkillInstall({ provider: 'codex', skillsRoot, name: 'afyx-test-skill' }, { authorize: auth });
    assert.equal(rolled.status, 'ROLLED_BACK');
    const activeSkill = readFileSync(join(skillsRoot, 'afyx-test-skill', 'SKILL.md'), 'utf8');
    const backupSkill = readFileSync(join(skillsRoot, '.afyx-test-skill.afyx-rollback', 'SKILL.md'), 'utf8');
    assert.match(activeSkill, /1\.0\.0/, 'target must now hold v1');
    assert.match(backupSkill, /2\.0\.0/, 'backup must now hold displaced v2');
    assert.equal(existsSync(join(skillsRoot, '.afyx-test-skill.afyx-retired-rollback')), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('N12: Antigravity uninstall requires verified ownership claim and preserves lookalike/unowned entries', async () => {
  const root = makeTempDir('afyx-n12-agy-');
  try {
    const geminiHome = join(root, '.gemini');
    const configDir = join(geminiHome, 'config');
    mkdirSync(configDir, { recursive: true });
    const configPath = join(configDir, 'mcp_config.json');
    const lookalike = { command: 'node', args: ['afyx-graph.js', 'serve', '--mcp'] };
    writeFileSync(configPath, JSON.stringify({ mcpServers: { afyx_graph: lookalike } }, null, 2));

    const opts = {
      scope: 'global',
      workspaceRoot: root,
      geminiHome,
      node: process.execPath,
      entry: join(root, 'afyx-graph.js'),
      uninstall: true,
      apply: true,
    };
    const inspection = inspectAntigravity(opts);
    assert.equal(inspection.owned, false, 'unowned lookalike entry must not be marked owned on uninstall');

    const res = await runProviderLifecycle({ ...opts, providers: ['antigravity'] });
    assert.equal(res.providers[0].status, 'BLOCKED');
    assert.equal(res.providers[0].reason, 'FOREIGN_ENTRY');
    const preserved = JSON.parse(readFileSync(configPath, 'utf8'));
    assert.deepEqual(preserved.mcpServers.afyx_graph, lookalike);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('IN-01: install.ps1 detects same-semver runtime source_revision drift as DRIFTED instead of IN_SYNC', () => {
  if (process.platform !== 'win32') return;
  const root = makeTempDir('afyx-in01-ps-');
  try {
    const skillsRoot = join(root, 'skills');
    mkdirSync(skillsRoot, { recursive: true });
    const graphRoot = join(root, 'graph');
    const contextRoot = join(root, 'context');
    const forgeRoot = join(root, 'forge');
    const codexHome = join(root, 'codex');
    mkdirSync(join(graphRoot, 'current', 'bin'), { recursive: true });
    mkdirSync(join(graphRoot, 'current', 'lib', 'dist', 'bin'), { recursive: true });
    mkdirSync(skillsRoot, { recursive: true });
    mkdirSync(contextRoot, { recursive: true });
    mkdirSync(forgeRoot, { recursive: true });
    mkdirSync(codexHome, { recursive: true });

    const graphMeta = {
      product_name: 'Afyx Graph',
      product_version: '1.2.1',
      source_revision: '56f046638570a86b5228efd01bfdba20d392c845',
    };
    writeFileSync(join(graphRoot, 'metadata.json'), JSON.stringify(graphMeta));
    writeFileSync(join(graphRoot, 'current', 'lib', 'package.json'), JSON.stringify({ name: '@a5zero7/afyx-graph', version: '1.2.1' }));
    writeFileSync(join(graphRoot, 'current', 'lib', 'dist', 'bin', 'afyx-graph.js'), '// stub\n');
    const cmdPath = join(graphRoot, 'current', 'bin', 'afyx-graph.cmd');
    writeFileSync(cmdPath, '@echo off\r\n');

    const res = spawnSync('pwsh', [
      '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(REPO_ROOT, 'install.ps1'),
      '-Preset', 'full', '-PlanJson', '-SkipProviderConfiguration',
      '-SkillsRoot', skillsRoot, '-GraphRuntimeRoot', graphRoot,
      '-ContextRuntimeRoot', contextRoot, '-ForgeRuntimeRoot', forgeRoot,
      '-WorkspaceRoot', REPO_ROOT,
    ], {
      cwd: REPO_ROOT,
      env: { ...process.env, CODEX_HOME: codexHome },
      encoding: 'utf8',
    });
    assert.equal(res.status, 0, `install.ps1 -PlanJson failed: ${res.stderr}\n${res.stdout}`);
    const match = /AFYX_CONTRACT=([A-Za-z0-9+/=]+)/.exec(res.stdout);
    assert.ok(match, `PlanJson output missing AFYX_CONTRACT: ${res.stdout}`);
    const plan = JSON.parse(Buffer.from(match[1], 'base64').toString('utf8'));
    const graphRow = plan.components.find((c) => c.id === 'afyx-graph');
    assert.ok(graphRow, 'afyx-graph row must exist in PlanJson');
    assert.equal(graphRow.currentState, 'DRIFTED', 'same-semver stale source_revision must classify as DRIFTED');
    assert.equal(graphRow.backendAction, 'repair', 'drifted runtime must plan repair instead of skip');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('IN-01 behavioral: same-semver Context runtime with stale source_revision is replaced on disk', () => {
  if (process.platform !== 'win32') return;
  const root = makeTempDir('afyx-in01-behav-');
  try {
    const contextRoot = join(root, 'context');
    const staleSource = join(root, 'stale-src');
    const staleRev = '56f046638570a86b5228efd01bfdba20d392c845';
    // Create a genuine integrity-valid stale Context source & install it
    const copyRes = spawnSync('pwsh', [
      '-NoProfile', '-Command',
      `Copy-Item -LiteralPath '${join(REPO_ROOT, 'afyx-context')}' -Destination '${staleSource}' -Recurse -Force`,
    ], { encoding: 'utf8' });
    assert.equal(copyRes.status, 0);
    writeFileSync(join(staleSource, 'src', 'stale-marker.js'), '// stale revision marker\n');
    mkdirSync(contextRoot, { recursive: true });
    const prep = spawnSync(process.execPath, [
      join(REPO_ROOT, 'scripts', 'afyx-context-artifact.mjs'), 'prepare',
      '--source', staleSource,
      '--target', join(contextRoot, 'current'),
      '--metadata', join(contextRoot, 'metadata.json'),
      '--manifest', join(contextRoot, 'integrity.sha256'),
      '--revision', staleRev,
      '--provenance', 'LOCAL_SOURCE_CHECKOUT',
    ], { cwd: REPO_ROOT, encoding: 'utf8' });
    assert.equal(prep.status, 0, `prepare stale context failed: ${prep.stderr}\n${prep.stdout}`);
    const meta1 = JSON.parse(readFileSync(join(contextRoot, 'metadata.json'), 'utf8'));
    assert.equal(meta1.source_revision, staleRev);

    const r2 = spawnSync('pwsh', [
      '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(REPO_ROOT, 'scripts', 'install-afyx-context.ps1'),
      '-RuntimeRoot', contextRoot, '-Update',
    ], { cwd: REPO_ROOT, encoding: 'utf8' });
    assert.equal(r2.status, 0, `context update failed: ${r2.stderr}\n${r2.stdout}`);
    const meta2 = JSON.parse(readFileSync(join(contextRoot, 'metadata.json'), 'utf8'));
    assert.notEqual(meta2.source_revision, staleRev, 'installed Context metadata.json must replace stale source_revision');
    assert.match(meta2.source_revision, /^[0-9a-f]{40}$/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('R01: install-codex-usage-tracker.ps1 handles non-canonical/relative CodexHome paths cleanly', () => {
  if (process.platform !== 'win32') return;
  const root = makeTempDir('afyx-r01-usage-');
  try {
    const codexHome = join(root, 'sub', '..', '.codex');
    mkdirSync(join(root, '.codex'), { recursive: true });
    const hooksPath = join(root, '.codex', 'hooks.json');
    const tasksPath = join(root, 'tasks.json');
    const res = spawnSync('pwsh', [
      '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(REPO_ROOT, 'scripts', 'install-codex-usage-tracker.ps1'),
      '-CodexHome', codexHome, '-HooksPath', hooksPath, '-VSCodeUserTasksPath', tasksPath, '-SkipVSCodeTask',
    ], { cwd: REPO_ROOT, encoding: 'utf8' });
    assert.equal(res.status, 0, `usage tracker install failed: ${res.stderr}\n${res.stdout}`);
    const hooks = JSON.parse(readFileSync(hooksPath, 'utf8'));
    const stopCmd = hooks.hooks.Stop[0].hooks[0].commandWindows;
    assert.match(stopCmd, /codex-usage-stop\.ps1/);
    assert.equal(stopCmd.includes('..'), false, 'installed hook command must use canonical path');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
