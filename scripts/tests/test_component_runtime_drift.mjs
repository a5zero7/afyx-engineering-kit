import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { componentSource, observeRuntimeDrift, recordRuntimeIdentity } from '../afyx-runtime-drift.mjs';

for (const id of ['afyx-context', 'afyx-forge']) {
  test(id + ' checks the staged integrity receipt and installed payload', (t) => {
    const runtime = mkdtempSync(join(tmpdir(), 'afyx-payload-drift-fixture-'));
    t.after(() => rmSync(runtime, { recursive: true, force: true }));
    const revision = 'a'.repeat(40);
    const digest = value => createHash('sha256').update(value).digest('hex');
    const content = 'export {};\n';
    const manifest = digest(content) + '  current/index.js\n';
    const payload = join(runtime, 'current', 'index.js');
    mkdirSync(dirname(payload));
    writeFileSync(payload, content);
    writeFileSync(join(runtime, 'integrity.sha256'), manifest);
    const metadata = join(runtime, 'metadata.json');
    writeFileSync(metadata, JSON.stringify({ source_revision: revision, artifact_digest: digest(manifest) }));
    recordRuntimeIdentity(id, runtime, false);
    const observe = () => observeRuntimeDrift(id, runtime, revision, runtime).State;
    assert.equal(observe(), 'HEALTHY');
    writeFileSync(payload, 'export const changed = true;\n');
    assert.equal(observe(), 'DRIFTED');
    writeFileSync(payload, content);
    writeFileSync(join(runtime, 'integrity.sha256'), manifest + '\n');
    assert.equal(observe(), 'DRIFTED');
  });
}

test('Graph drift skips docs commits, detects dirty changes, and verifies the installed payload', (t) => {
  const fixture = mkdtempSync(join(tmpdir(), 'afyx-v135-drift-'));
  t.after(() => rmSync(fixture, { recursive: true, force: true }));
  const repo = join(fixture, 'source');
  const runtime = join(fixture, 'installed');
  const graphSource = join(repo, 'afyx-graph', 'engine', 'src', 'example.ts');
  const entry = join(runtime, 'current', 'lib', 'dist', 'bin', 'afyx-graph.js');
  mkdirSync(dirname(graphSource), { recursive: true });
  mkdirSync(dirname(entry), { recursive: true });
  const git = (...args) => execFileSync('git', ['-C', repo, ...args], {
    input: '', encoding: 'utf8', timeout: 10_000,
  }).trim();
  git('init', '--quiet');
  const commit = (message, ...paths) => {
    git('add', '--', ...paths);
    const parent = git('rev-list', '--all', '--max-count=1');
    const args = ['commit-tree', git('write-tree'), '-m', message];
    if (parent) args.push('-p', parent);
    const sha = git('-c', 'user.name=AFYX fixture', '-c', 'user.email=fixture@example.invalid', ...args);
    git('update-ref', '--no-deref', 'HEAD', sha);
    return sha;
  };
  writeFileSync(graphSource, 'export const original = 1;\n');
  const original = commit('Graph component', 'afyx-graph');
  writeFileSync(entry, 'const original = 1;\n');
  writeFileSync(join(runtime, 'current', 'metadata.json'), JSON.stringify({ source_revision: original }));
  function installReceipt() {
    recordRuntimeIdentity('afyx-graph', join(runtime, 'current'), true, repo);
    const receipt = readFileSync(join(runtime, 'current', 'metadata.json'));
    writeFileSync(join(runtime, 'metadata.json'), receipt);
    return JSON.parse(receipt);
  }
  const first = installReceipt();
  const observe = () => observeRuntimeDrift('afyx-graph', runtime, '', repo);
  const receiptFile = join(runtime, 'metadata.json');
  writeFileSync(receiptFile, JSON.stringify({ ...first, source_revision: 'f'.repeat(40) }));
  assert.deepEqual(observe(), { State: 'DRIFTED', Detail: 'Installed source revision is unavailable in this checkout' });
  writeFileSync(receiptFile, JSON.stringify(first));
  writeFileSync(join(repo, 'README.md'), '# Documentation only\n');
  assert.notEqual(commit('Docs only', 'README.md'), original);
  assert.equal(componentSource('afyx-graph', repo).revision, original);
  assert.equal(observe().State, 'HEALTHY');

  writeFileSync(graphSource, 'export const original = 2;\n');
  assert.equal(componentSource('afyx-graph', repo).revision, original + '+dirty');
  assert.equal(observe().State, 'DRIFTED');
  writeFileSync(join(runtime, 'current', 'metadata.json'), JSON.stringify({ source_revision: git('rev-parse', 'HEAD'), build_provenance: 'LOCAL_CLEAN_BUILD' }));
  assert.equal(installReceipt().component_dirty_digest, undefined);
  assert.equal(observe().State, 'DRIFTED');
  writeFileSync(entry, 'const original = 2;\n');
  writeFileSync(join(runtime, 'current', 'metadata.json'), JSON.stringify({ source_revision: git('rev-parse', 'HEAD'), build_provenance: 'LOCAL_SOURCE_DIRTY' }));
  assert.notEqual(installReceipt().artifact_digest, first.artifact_digest);
  assert.equal(observe().State, 'HEALTHY');
  writeFileSync(graphSource, 'export const original = 3;\n');
  assert.equal(observe().State, 'DRIFTED');
  writeFileSync(graphSource, 'export const original = 2;\n');
  writeFileSync(entry, 'const unexpectedlyChanged = true;\n');
  assert.match(observe().Detail, /artifact digest differs/);

  writeFileSync(join(runtime, 'metadata.json'), '{invalid');
  assert.equal(observe().State, 'UNKNOWN');
});

test('Host bridge drift is tracked over exactly its bundled source files', (t) => {
  const fixture = mkdtempSync(join(tmpdir(), 'afyx-bridge-drift-'));
  t.after(() => rmSync(fixture, { recursive: true, force: true }));
  const repo = join(fixture, 'source');
  const git = (...args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();
  mkdirSync(join(repo, 'scripts', 'browser'), { recursive: true });
  execFileSync('git', ['init', '-q', repo]);
  git('config', 'user.email', 'fixture@example.invalid'); git('config', 'user.name', 'fixture');
  writeFileSync(join(repo, 'scripts', 'afyx-host-bridge.mjs'), 'export {};\n');
  writeFileSync(join(repo, 'README.md'), 'docs\n');
  git('add', '-A'); git('commit', '-qm', 'bridge');
  const bridgeRevision = git('rev-parse', 'HEAD');
  writeFileSync(join(repo, 'README.md'), 'docs changed\n');
  git('commit', '-qam', 'docs only');
  // A docs-only commit does not move the bridge's component revision.
  assert.equal(componentSource('afyx-host-bridge', repo).revision, bridgeRevision);
  writeFileSync(join(repo, 'scripts', 'browser', 'locators.mjs'), 'export {};\n');
  git('add', '-A'); git('commit', '-qm', 'browser module');
  assert.notEqual(componentSource('afyx-host-bridge', repo).revision, bridgeRevision, 'bundled browser modules count');
  const runtime = join(fixture, 'bridge');
  mkdirSync(runtime);
  writeFileSync(join(runtime, 'metadata.json'), JSON.stringify({ source_revision: bridgeRevision }));
  assert.equal(observeRuntimeDrift('afyx-host-bridge', runtime, '', repo).State, 'DRIFTED');
});
