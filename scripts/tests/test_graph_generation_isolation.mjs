import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '../..');
const ENGINE_DIST = join(REPO_ROOT, 'afyx-graph/engine/dist/index.js');
const ENGINE_BIN = join(REPO_ROOT, 'afyx-graph/engine/dist/bin/afyx-graph.js');
const LEGACY_SHA = 'd76907578fb0532e46075173e4b34506ef7562f0';

function git(cwd, args) {
  return execFileSync('git', ['-C', cwd, ...args], {
    encoding: 'utf8',
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function initGitProject(dir, fileName = 'app.ts', content = 'export function legacyPreservedSymbol(): number { return 42; }\n') {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, fileName), content, 'utf8');
  git(dir, ['init', '-q']);
  git(dir, ['config', 'user.name', 'afyx-test']);
  git(dir, ['config', 'user.email', 'afyx-test@example.invalid']);
  git(dir, ['config', 'commit.gpgsign', 'false']);
  git(dir, ['add', '.']);
  git(dir, ['commit', '-q', '-m', 'init']);
}

function extractLegacyDist(targetDir) {
  mkdirSync(targetDir, { recursive: true });
  const archive = execFileSync(
    'git',
    [
      '-C',
      REPO_ROOT,
      'archive',
      LEGACY_SHA,
      'afyx-graph/engine/src',
      'afyx-graph/engine/tsconfig.json',
      'afyx-graph/engine/package.json',
    ],
    { maxBuffer: 64 * 1024 * 1024, windowsHide: true },
  );
  const tarPath = join(targetDir, 'legacy.tar');
  writeFileSync(tarPath, archive);
  execFileSync('tar', ['-xf', tarPath, '-C', targetDir], { windowsHide: true });

  const legacyEngine = join(targetDir, 'afyx-graph/engine');
  const candidateNodeModules = join(REPO_ROOT, 'afyx-graph/engine/node_modules');
  symlinkSync(candidateNodeModules, join(legacyEngine, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');

  const tsc = join(candidateNodeModules, 'typescript/bin/tsc');
  execFileSync(
    process.execPath,
    [tsc, '-p', join(legacyEngine, 'tsconfig.json'), '--outDir', join(legacyEngine, 'dist')],
    { cwd: legacyEngine, windowsHide: true, stdio: 'pipe' },
  );
  mkdirSync(join(legacyEngine, 'dist/db'), { recursive: true });
  copyFileSync(join(legacyEngine, 'src/db/schema.sql'), join(legacyEngine, 'dist/db/schema.sql'));

  return {
    legacyBin: join(legacyEngine, 'dist/bin/afyx-graph.js'),
    legacyFreshness: join(legacyEngine, 'dist/freshness.js'),
  };
}

function runNode(script, args, cwd, extraEnv = {}) {
  return spawnSync(process.execPath, [script, ...args], {
    cwd,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 60_000,
    env: {
      ...process.env,
      AFYX_GRAPH_NO_DAEMON: '1',
      AFYX_GRAPH_NO_WATCH: '1',
      DO_NOT_TRACK: '1',
      NO_COLOR: '1',
      ...extraEnv,
    },
  });
}

test('M02-R2 compatibility-generation state isolation against actual d769075 legacy writer (Scenarios A-H)', async () => {
  const lab = mkdtempSync(join(tmpdir(), 'afyx-m02-r2-'));
  try {
    const legacyRoot = join(lab, 'legacy-install');
    const { legacyBin, legacyFreshness } = extractLegacyDist(legacyRoot);

    const mod = await import(pathToFileURL(ENGINE_DIST).href);
    const { AfyxGraph, getAfyxGraphDir, getDatabasePath, isInitialized, COMPATIBILITY_GENERATION } =
      mod.default ?? mod;
    assert.equal(COMPATIBILITY_GENERATION, 'g2');

    // Scenario A: Cross-installation existing legacy writer (d769075)
    const projA = join(lab, 'proj-a');
    initGitProject(projA);
    const legInit = runNode(legacyBin, ['init', projA, '--yes'], projA);
    assert.equal(legInit.status, 0, legInit.stderr + legInit.stdout);
    assert.equal(existsSync(join(projA, '.afyx-graph/afyx-graph.db')), true);

    // Candidate activates and initializes g2
    const candInit = runNode(ENGINE_BIN, ['init', projA, '--yes'], projA);
    assert.equal(candInit.status, 0, candInit.stderr + candInit.stdout);
    const g2FreshPath = join(projA, '.afyx-graph-g2/freshness.json');
    assert.equal(existsSync(g2FreshPath), true);
    const g2FreshBefore = JSON.parse(readFileSync(g2FreshPath, 'utf8'));
    assert.equal(Object.hasOwn(g2FreshBefore, 'embedded_git_heads'), true);

    // Existing d769075 writer writes freshness from legacy root
    const legWrite = runNode(
      '-e',
      [],
      projA,
    );
    void legWrite;
    const legTrigger = spawnSync(
      process.execPath,
      ['-e', `require(${JSON.stringify(legacyFreshness)}).writeFreshness(${JSON.stringify(projA)})`],
      { cwd: projA, encoding: 'utf8', windowsHide: true },
    );
    assert.equal(legTrigger.status, 0, legTrigger.stderr);

    // Legacy freshness has no embedded_git_heads, but g2 freshness is untouched!
    const legacyFreshAfter = JSON.parse(readFileSync(join(projA, '.afyx-graph/freshness.json'), 'utf8'));
    assert.equal(Object.hasOwn(legacyFreshAfter, 'embedded_git_heads'), false);
    const g2FreshAfter = JSON.parse(readFileSync(g2FreshPath, 'utf8'));
    assert.equal(Object.hasOwn(g2FreshAfter, 'embedded_git_heads'), true);
    // F2: the older writer cannot rewrite the g2 record in its own format (AFYX-427).
    assert.deepEqual(g2FreshAfter, g2FreshBefore);
    assert.equal(g2FreshAfter.gitlinks, 0);

    const statusA = runNode(ENGINE_BIN, ['status', '--json'], projA);
    assert.equal(statusA.status, 0, statusA.stderr);
    const parsedStatusA = JSON.parse(statusA.stdout);
    assert.equal(parsedStatusA.initialized, true);
    assert.equal(parsedStatusA.health.gitFreshness.state, 'FRESH');

    // Scenario A2 (M02-R3A): Legacy d769075 uninit deletes .afyx-graph/ but CANNOT delete .afyx-graph-g2/
    const legUninitA = runNode(legacyBin, ['uninit', projA, '-f'], projA);
    assert.equal(legUninitA.status, 0, legUninitA.stderr + legUninitA.stdout);
    assert.equal(existsSync(join(projA, '.afyx-graph')), false);
    assert.equal(existsSync(join(projA, '.afyx-graph-g2/afyx-graph.db')), true);
    assert.equal(existsSync(g2FreshPath), true);
    const statusAfterLegUninit = JSON.parse(runNode(ENGINE_BIN, ['status', '--json'], projA).stdout);
    assert.equal(statusAfterLegUninit.initialized, true);
    assert.equal(statusAfterLegUninit.health.gitFreshness.state, 'FRESH');

    // Scenario B: Delayed legacy writer started AFTER candidate activation
    const projB = join(lab, 'proj-b');
    initGitProject(projB);
    assert.equal(runNode(ENGINE_BIN, ['init', projB, '--yes'], projB).status, 0);
    const g2FreshB = readFileSync(join(projB, '.afyx-graph-g2/freshness.json'), 'utf8');
    const lateLegacy = runNode(legacyBin, ['init', projB, '--yes'], projB);
    assert.equal(lateLegacy.status, 0, lateLegacy.stderr + lateLegacy.stdout);
    assert.equal(existsSync(join(projB, '.afyx-graph/afyx-graph.db')), true);
    assert.equal(readFileSync(join(projB, '.afyx-graph-g2/freshness.json'), 'utf8'), g2FreshB);
    const statusB = JSON.parse(runNode(ENGINE_BIN, ['status', '--json'], projB).stdout);
    assert.equal(statusB.health.gitFreshness.state, 'FRESH');

    // Scenario C: Compatible concurrent new-generation writers
    const [r1, r2] = await Promise.all([
      Promise.resolve().then(() => runNode(ENGINE_BIN, ['sync', '--quiet'], projB)),
      Promise.resolve().then(() => runNode(ENGINE_BIN, ['sync', '--quiet'], projB)),
    ]);
    assert.equal(r1.status, 0, r1.stderr);
    assert.equal(r2.status, 0, r2.stderr);

    // Scenario D: Shared project aliases, AFYX_GRAPH_DIR, and symlink rejection
    if (process.platform === 'win32') {
      const upper = projB.toUpperCase();
      assert.equal(isInitialized(upper), true);
    }
    const prevGraphDir = process.env.AFYX_GRAPH_DIR;
    try {
      process.env.AFYX_GRAPH_DIR = '.custom-graph';
      assert.equal(getAfyxGraphDir(projB), join(projB, '.custom-graph-g2'));
      assert.equal(getDatabasePath(projB), join(projB, '.custom-graph-g2/afyx-graph.db'));
    } finally {
      if (prevGraphDir === undefined) delete process.env.AFYX_GRAPH_DIR;
      else process.env.AFYX_GRAPH_DIR = prevGraphDir;
    }

    const projSymlink = join(lab, 'proj-symlink');
    mkdirSync(projSymlink, { recursive: true });
    const fakeTarget = join(lab, 'fake-target');
    mkdirSync(fakeTarget, { recursive: true });
    try {
      symlinkSync(fakeTarget, join(projSymlink, '.afyx-graph-g2'), 'dir');
      assert.equal(isInitialized(projSymlink), false);
      await assert.rejects(() => AfyxGraph.init(projSymlink, { index: false }), /symbolic link|reparse/i);
    } catch (err) {
      // On Windows without Developer Mode / admin, dir symlink creation may EPERM
      if (err?.code !== 'EPERM') throw err;
    }

    // Scenario E: Interrupted migration staging never exposes incomplete state
    const projE = join(lab, 'proj-e');
    initGitProject(projE);
    assert.equal(runNode(legacyBin, ['init', projE, '--yes'], projE).status, 0);
    mkdirSync(join(projE, '.afyx-graph-g2.staging.99999.1'), { recursive: true });
    writeFileSync(join(projE, '.afyx-graph-g2.staging.99999.1/afyx-graph.db'), 'partial');
    assert.equal(isInitialized(projE), false);

    // Scenario F: Data & query preservation via `afyx-graph sync` on legacy-only project
    const syncE = runNode(ENGINE_BIN, ['sync', '--quiet'], projE);
    assert.equal(syncE.status, 0, syncE.stderr + syncE.stdout);
    assert.equal(isInitialized(projE), true);
    assert.equal(existsSync(join(projE, '.afyx-graph-g2.staging.99999.1')), false);
    assert.equal(existsSync(join(projE, '.afyx-graph-g2/generation.json')), true);
    const cgE = AfyxGraph.openSync(projE);
    try {
      assert.ok(cgE.searchNodes('legacyPreservedSymbol').length > 0);
    } finally {
      cgE.close();
    }

    // Scenario G: Recovery / Downgrade (legacy .afyx-graph/afyx-graph.db preserved; uninit keeps legacy)
    assert.equal(existsSync(join(projE, '.afyx-graph/afyx-graph.db')), true);
    const uninitE = runNode(ENGINE_BIN, ['uninit', projE, '-f'], projE);
    assert.equal(uninitE.status, 0, uninitE.stderr + uninitE.stdout);
    assert.equal(isInitialized(projE), false);
    assert.equal(existsSync(join(projE, '.afyx-graph/afyx-graph.db')), true);

    // Scenario H: Foreign state is never adopted or modified
    const projH = join(lab, 'proj-h');
    mkdirSync(join(projH, '.foreign-state'), { recursive: true });
    writeFileSync(join(projH, '.foreign-state/index.db'), 'foreign', 'utf8');
    assert.equal(isInitialized(projH), false);
    const cgH = AfyxGraph.initSync(projH);
    cgH.close();
    assert.equal(readFileSync(join(projH, '.foreign-state/index.db'), 'utf8'), 'foreign');
  } finally {
    rmSync(lab, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});
