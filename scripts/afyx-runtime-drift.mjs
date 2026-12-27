import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { HOST_BRIDGE_FILES } from './afyx-host-bridge-lifecycle.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const paths = {
  // Derived from the bridge's own bundle manifest, so the two lists cannot drift apart.
  'afyx-host-bridge': HOST_BRIDGE_FILES.map((file) => (file.startsWith('afyx-context/') ? file : `scripts/${file}`)),
  'afyx-graph': ['afyx-graph/afyx-graph.json', 'afyx-graph/engine/src', 'afyx-graph/engine/package.json',
    'afyx-graph/engine/package-lock.json', 'afyx-graph/engine/tsconfig.json', 'afyx-graph/engine/scripts'],
  'afyx-context': ['afyx-context/src', 'afyx-context/bin', 'afyx-context/contracts',
    'afyx-context/package.json', 'afyx-context/afyx-context.json'],
  'afyx-forge': ['afyx-forge/src', 'afyx-forge/bin', 'afyx-forge/contracts',
    'afyx-forge/package.json', 'afyx-forge/afyx-forge.json'],
};
const revisionPattern = /^[0-9a-f]{40}$/;
const digestPattern = /^[0-9a-f]{64}$/;

function git(repo, args, cache = null) {
  const key = cache ? repo + '\0' + args.join('\0') : null;
  if (key && cache.has(key)) return cache.get(key);
  const result = spawnSync('git', ['-C', repo, ...args], {
    encoding: 'utf8', timeout: 10_000, maxBuffer: 8 * 1024 * 1024, windowsHide: true,
  });
  if (result.error || result.status !== 0) throw new Error('Git could not resolve component source identity');
  if (key) cache.set(key, result.stdout);
  return result.stdout;
}

export function componentSource(id, repo = root, commit = 'HEAD', cache = null) {
  const scope = paths[id];
  if (!scope || (commit !== 'HEAD' && !revisionPattern.test(commit))) throw new Error('Invalid component source selector');
  const revision = git(repo, ['log', '-1', '--format=%H', commit, '--', ...scope], cache).trim();
  if (!revisionPattern.test(revision)) throw new Error('Component source revision is unavailable');
  if (commit !== 'HEAD') return { revision, dirtyDigest: null };
  const status = git(repo, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--', ...scope], cache);
  if (!status) return { revision, dirtyDigest: null };
  const tracked = git(repo, ['diff', '--binary', '--no-ext-diff', '--no-textconv', 'HEAD', '--', ...scope], cache);
  const untracked = git(repo, ['ls-files', '-z', '--others', '--exclude-standard', '--', ...scope], cache).split('\0').filter(Boolean);
  const hash = createHash('sha256').update(tracked);
  for (const path of untracked.sort()) {
    const full = join(repo, path);
    const stat = lstatSync(full);
    if (!stat.isFile()) throw new Error('Untracked component source is not a regular file');
    hash.update('\0' + path + '\0' + fileDigest(full));
  }
  return { revision: revision + '+dirty', dirtyDigest: hash.digest('hex') };
}

function fileDigest(path) {
  if (!lstatSync(path).isFile()) throw new Error('Runtime artifact member is not a regular file');
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

function graphPayloadDigest(bundle) {
  const directory = join(bundle, 'lib', 'dist');
  if (realpathSync.native(directory) !== join(realpathSync.native(bundle), 'lib', 'dist')) {
    throw new Error('Graph runtime dist must be contained without links');
  }
  const hash = createHash('sha256');
  let count = 0;
  function visit(current, prefix) {
    for (const entry of readdirSync(current).sort()) {
      const path = join(current, entry);
      const relative = prefix + entry;
      if (lstatSync(path).isDirectory()) visit(path, relative + '/');
      else {
        hash.update(relative + '\0' + fileDigest(path) + '\0');
        count++;
      }
    }
  }
  visit(directory, '');
  if (!count) throw new Error('Graph runtime dist is empty');
  return hash.digest('hex');
}

function strictMetadata(file) {
  if (!lstatSync(file).isFile()) throw new Error('Runtime receipt must be a regular file');
  const record = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  if (!record || typeof record !== 'object' || Array.isArray(record)) throw new Error('Runtime receipt must be a JSON object');
  return record;
}

function matchesPayloadManifest(runtime, expected) {
  const manifest = join(runtime, 'integrity.sha256');
  if (!digestPattern.test(expected ?? '') || fileDigest(manifest) !== expected) return false;
  const installedRoot = realpathSync.native(runtime);
  const entries = readFileSync(manifest, 'utf8').trimEnd().split(/\r?\n/u);
  return entries.every(line => {
    const match = /^([a-f0-9]{64})  (current\/[A-Za-z0-9._/-]+)$/u.exec(line);
    if (!match || match[2].split('/').some(part => !part || part === '.' || part === '..')) return false;
    const file = join(installedRoot, match[2]);
    return existsSync(file) && realpathSync.native(file) === file && fileDigest(file) === match[1];
  });
}

export function observeRuntimeDrift(id, runtime, expectedRelease = '', repo = root, cache = null) {
  const state = (State, Detail) => ({ State, Detail });
  try {
    const receipt = strictMetadata(join(runtime, 'metadata.json'));
    if (id === 'afyx-graph' && receipt.artifact_digest !== undefined) {
      if (!digestPattern.test(receipt.artifact_digest)) return state('UNKNOWN', 'Graph artifact digest in receipt is invalid');
      if (graphPayloadDigest(join(runtime, 'current')) !== receipt.artifact_digest) {
        return state('DRIFTED', 'Graph artifact digest differs from the installation receipt');
      }
    }
    if ((id === 'afyx-context' || id === 'afyx-forge') &&
        (!existsSync(join(runtime, 'integrity.sha256')) || !matchesPayloadManifest(runtime, receipt.artifact_digest))) {
      return state('DRIFTED', 'Runtime payload differs from the installed integrity manifest or receipt');
    }
    if (!revisionPattern.test(receipt.source_revision ?? '')) {
      return state('DRIFTED', 'Installed source_revision is missing or invalid');
    }
    if (!existsSync(join(repo, '.git'))) {
      if (!revisionPattern.test(expectedRelease)) return state('UNKNOWN', 'Packaged source revision is unavailable');
      if (receipt.source_revision !== expectedRelease) {
        return state('DRIFTED', 'Installed source_revision differs from the packaged runtime');
      }
      return state('HEALTHY', 'Packaged runtime source revision matches');
    }
    const desired = componentSource(id, repo, 'HEAD', cache);
    if (desired.dirtyDigest) {
      if (receipt.component_revision === desired.revision && receipt.component_dirty_digest === desired.dirtyDigest) {
        return state('HEALTHY', 'Installed local artifact matches the approved dirty component source');
      }
      return state('DRIFTED', 'Component source has uncommitted edits (' + desired.revision + ')');
    }
    if (receipt.component_dirty_digest) return state('DRIFTED', 'Installed artifact came from dirty component source');
    let recorded;
    try {
      recorded = componentSource(id, repo, receipt.source_revision, cache).revision;
    } catch {
      return state('DRIFTED', 'Installed source revision is unavailable in this checkout');
    }
    return recorded === desired.revision
      ? state('HEALTHY', 'Component-scoped source revision matches (' + recorded + ')')
      : state('DRIFTED', 'Component-scoped source revision differs (' + recorded + ' != ' + desired.revision + ')');
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return state('UNKNOWN', `Runtime metadata, artifact digest, or component source revision could not be verified: ${reason.slice(0, 200)}`);
  }
}

export function recordRuntimeIdentity(id, stagingRoot, localBuild = false, repo = root) {
  const file = join(stagingRoot, 'metadata.json');
  const receipt = strictMetadata(file);
  if (id === 'afyx-graph') receipt.artifact_digest = graphPayloadDigest(stagingRoot);
  if (localBuild && existsSync(join(repo, '.git')) && receipt.source_revision === git(repo, ['rev-parse', 'HEAD']).trim()) {
    const revision = id === 'afyx-graph' && receipt.build_provenance !== 'LOCAL_SOURCE_DIRTY'
      ? receipt.source_revision : 'HEAD';
    const source = componentSource(id, repo, revision);
    receipt.component_revision = source.revision;
    if (source.dirtyDigest) receipt.component_dirty_digest = source.dirtyDigest;
    else delete receipt.component_dirty_digest;
  }
  writeFileSync(file, JSON.stringify(receipt, null, 2) + '\n', 'utf8');
}

function isMainModule() {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); }
  catch { return false; }
}

if (isMainModule()) {
  try {
    const [command, id, target, option] = process.argv.slice(2);
    if (command === 'observe' && paths[id] && target) {
      const result = observeRuntimeDrift(id, target, option);
      console.log(result.State + '\t' + result.Detail);
    } else if (command === 'source' && paths[id]) {
      console.log(componentSource(id).revision);
    } else if (command === 'record' && paths[id] && target) {
      recordRuntimeIdentity(id, target, option === '--local');
    } else {
      throw new Error('Usage: afyx-runtime-drift.mjs observe|source|record COMPONENT [PATH] [OPTION]');
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
