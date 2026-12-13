import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { createInstalledAfyxRuntime } from '../afyx-universal-runtime.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '..', '..');
const GRAPH_ENTRY = resolve(REPO_ROOT, 'afyx-graph', 'engine', 'dist', 'bin', 'afyx-graph.js');
const COMPONENTS = JSON.parse(readFileSync(resolve(REPO_ROOT, 'scripts', 'components.json'), 'utf8')).components;

function makeTempDir(t, prefix) {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function makeFakeInstallWithRealGraph(root) {
  const installRoot = join(root, 'afyx-install');
  const graphRoot = join(installRoot, 'graph');
  const comp = COMPONENTS.find((c) => c.id === 'afyx-graph');
  const platReq = process.platform === 'win32' ? comp.required_files_windows : comp.required_files_unix;
  const reqFiles = [comp.required_files, platReq].filter(Boolean).flatMap((v) => v.split(';')).filter(Boolean);
  for (const rel of new Set(reqFiles)) {
    const p = join(graphRoot, ...rel.split('/'));
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, rel.endsWith('.json') ? '{}' : '', 'utf8');
  }
  const binDir = join(graphRoot, 'current', 'lib', 'dist', 'bin');
  mkdirSync(binDir, { recursive: true });
  const shimEntry = join(binDir, 'afyx-graph.js');
  // Forward all CLI invocations to the real compiled Graph entrypoint (CommonJS-safe)
  writeFileSync(
    shimEntry,
    `const { spawnSync } = require('node:child_process');\nconst r = spawnSync(process.execPath, [${JSON.stringify(GRAPH_ENTRY)}, ...process.argv.slice(2)], { stdio: 'inherit', env: { ...process.env, AFYX_GRAPH_NO_DAEMON: '1', AFYX_GRAPH_NO_WATCH: '1' } });\nprocess.exit(r.status ?? 1);\n`,
    'utf8',
  );
  writeFileSync(
    join(graphRoot, 'metadata.json'),
    JSON.stringify({ product_name: 'Afyx Graph', version: '1.2.1', source_revision: 'ia02-test-rev' }),
    'utf8',
  );
  return installRoot;
}

function runSqliteMutation(dbPath, sql) {
  const db = new DatabaseSync(dbPath);
  try {
    db.exec(sql);
  } finally {
    db.close();
  }
}

test('IA-02: Graph internal index readiness contract (complete, missing metadata, incompatible extraction, pending changes, parent-index, sibling isolation)', (t) => {
  if (!existsSync(GRAPH_ENTRY)) {
    t.skip('afyx-graph/engine/dist/bin/afyx-graph.js not built in zero-build CI job; covered by graph-build.yml');
    return;
  }

  const root = makeTempDir(t, 'afyx-ia02-');
  const installRoot = makeFakeInstallWithRealGraph(root);
  const workspace = join(root, 'workspace');
  const projectA = join(workspace, 'project-a');
  const projectB = join(workspace, 'project-b');
  mkdirSync(projectA, { recursive: true });
  mkdirSync(projectB, { recursive: true });
  writeFileSync(join(projectA, 'service.py'), 'def calc(x):\n    return x * 2\n\ndef run():\n    return calc(21)\n', 'utf8');
  writeFileSync(join(projectB, 'other.py'), 'def other():\n    return 99\n', 'utf8');

  const env = { ...process.env, AFYX_GRAPH_NO_DAEMON: '1', AFYX_GRAPH_NO_WATCH: '1' };

  // 1. Official init on projectA -> complete compatible index (indexReady: true, indexFresh: true)
  const initRes = spawnSync(process.execPath, [GRAPH_ENTRY, 'init', projectA, '--yes'], { cwd: projectA, encoding: 'utf8', env, timeout: 25000 });
  assert.equal(initRes.status, 0, initRes.stderr);

  const probeState = (proj) => createInstalledAfyxRuntime({
    installRoot,
    projectRoot: proj,
    authorizations: { 'afyx-graph': true },
    env,
  }).componentStates['afyx-graph'];

  const readyState = probeState(projectA);
  assert.equal(readyState.indexReady, true);
  assert.equal(readyState.indexFresh, true);

  // 2. Pending source changes -> indexFresh becomes false
  writeFileSync(join(projectA, 'service.py'), 'def calc(x):\n    return x * 3\n\ndef run():\n    return calc(21)\n', 'utf8');
  const pendingState = probeState(projectA);
  assert.equal(pendingState.indexFresh, false);

  // Re-sync cleanly
  const syncRes = spawnSync(process.execPath, [GRAPH_ENTRY, 'sync', projectA], { cwd: projectA, encoding: 'utf8', env, timeout: 25000 });
  assert.equal(syncRes.status, 0, syncRes.stderr);
  assert.equal(probeState(projectA).indexFresh, true);

  const dbPath = join(projectA, '.afyx-graph', 'g2', 'afyx-graph.db');

  // 3. Incompatible extraction version -> fail closed (indexReady: false, indexFresh: false)
  runSqliteMutation(dbPath, "UPDATE project_metadata SET value = '28' WHERE key = 'indexed_with_extraction_version'");
  const oldVerState = probeState(projectA);
  assert.equal(oldVerState.indexReady, false);
  assert.equal(oldVerState.indexFresh, false);

  // 4. Missing extraction metadata -> fail closed
  runSqliteMutation(dbPath, "DELETE FROM project_metadata WHERE key = 'indexed_with_extraction_version'");
  const missingExtState = probeState(projectA);
  assert.equal(missingExtState.indexReady, false);
  assert.equal(missingExtState.indexFresh, false);

  // 5. Missing completeness (index_state) metadata -> fail closed
  runSqliteMutation(dbPath, "DELETE FROM project_metadata WHERE key = 'index_state'");
  const missingCompleteState = probeState(projectA);
  assert.equal(missingCompleteState.indexReady, false);
  assert.equal(missingCompleteState.indexFresh, false);

  // 6. Sibling projectB has NO index of its own and cannot use projectA's index
  const siblingState = probeState(projectB);
  assert.equal(siblingState.indexReady, false);

  // 7. Authorized parent-index layout (workspace indexed -> child projectB is scoped and ready)
  const parentInit = spawnSync(process.execPath, [GRAPH_ENTRY, 'init', workspace, '--yes'], { cwd: workspace, encoding: 'utf8', env, timeout: 25000 });
  assert.equal(parentInit.status, 0, parentInit.stderr);
  const parentScopedState = probeState(projectB);
  assert.equal(parentScopedState.indexReady, true);
  assert.equal(parentScopedState.indexFresh, true);
});
