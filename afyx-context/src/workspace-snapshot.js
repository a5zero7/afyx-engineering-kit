/**
 * AFYX Adaptive Workspace Orientation Snapshot (AfyxWorkspaceSnapshot/v1).
 *
 * Lightweight, read-only, on-demand workspace orientation using bounded filesystem
 * metadata (project manifests, Git HEAD, Graph g2/legacy freshness, and ledger presence)
 * without spawning subprocesses, triggering Graph indexing, or reading secrets.
 */

import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { canonicalizePath } from './path-containment.js';

export const WORKSPACE_SNAPSHOT_CONTRACT = 'AfyxWorkspaceSnapshot/v1';

const DEFAULT_TTL_MS = 5_000;
const DEFAULT_MAX_SNAPSHOT_BYTES = 4_096;
const MAX_CACHED_WORKSPACES = 8;
const MAX_TOP_ENTRIES = 40;
const IGNORE_DIRS = new Set(['.git', 'node_modules', '.afyx', '.afyx-graph', '.afyx-graph-g2', '.afyx-ledger']);

const snapshotCache = new Map();

function safeReadText(filePath, maxBytes = 16_384) {
  try {
    const st = statSync(filePath);
    if (!st.isFile() || st.size > maxBytes) return null;
    return readFileSync(filePath, 'utf8');
  } catch {
    return null;
  }
}

function safeMtimeMs(filePath) {
  try {
    return statSync(filePath).mtimeMs;
  } catch {
    return 0;
  }
}

function inspectGitState(canonicalRoot) {
  const dotGit = join(canonicalRoot, '.git');
  if (!existsSync(dotGit)) {
    return { present: false, head: null, branch: null, worktree: false, staleLock: false };
  }
  let gitDir = dotGit;
  let worktree = false;
  try {
    const st = lstatSync(dotGit);
    if (st.isFile()) {
      const ptr = safeReadText(dotGit, 2048);
      const m = ptr?.match(/^gitdir:\s*(.+)$/im);
      if (m) {
        gitDir = resolve(canonicalRoot, m[1].trim());
        worktree = true;
      }
    }
  } catch {
    return { present: false, head: null, branch: null, worktree: false, staleLock: false };
  }

  const headRaw = safeReadText(join(gitDir, 'HEAD'), 1024)?.trim() || null;
  let branch = null;
  if (headRaw?.startsWith('ref:')) {
    branch = headRaw.replace(/^ref:\s*refs\/heads\//i, '').trim();
  }
  const staleLock = existsSync(join(gitDir, 'index.lock'));
  return {
    present: true,
    branch,
    head: headRaw,
    worktree,
    staleLock,
  };
}

function inspectGraphFreshness(canonicalRoot) {
  const g2Dir = join(canonicalRoot, '.afyx-graph-g2');
  const legacyDir = join(canonicalRoot, '.afyx-graph');
  const activeDir = existsSync(g2Dir) ? g2Dir : (existsSync(legacyDir) ? legacyDir : null);
  if (!activeDir) {
    return { initialized: false, generation: null, freshness: 'NOT_INITIALIZED' };
  }
  const generation = activeDir === g2Dir ? 'g2' : 'legacy';
  const dbExists = existsSync(join(activeDir, 'afyx-graph.db'));
  const freshnessText = safeReadText(join(activeDir, 'freshness.json'), 32_768);
  let freshness = dbExists ? 'UNKNOWN' : 'NOT_INITIALIZED';
  if (freshnessText) {
    try {
      const parsed = JSON.parse(freshnessText);
      if (typeof parsed?.status === 'string') freshness = parsed.status;
      else if (typeof parsed?.freshness === 'string') freshness = parsed.freshness;
    } catch {
      freshness = 'INVALID';
    }
  }
  return {
    initialized: dbExists,
    generation,
    freshness,
  };
}

function inspectContinuityPresence(canonicalRoot) {
  const ledgerDir = join(canonicalRoot, '.afyx-ledger');
  if (!existsSync(ledgerDir)) {
    return { ledgerPresent: false, entryCount: 0 };
  }
  try {
    const entries = readdirSync(ledgerDir, { withFileTypes: true })
      .filter((e) => e.isFile() && e.name.endsWith('.json'));
    return { ledgerPresent: true, entryCount: entries.length };
  } catch {
    return { ledgerPresent: true, entryCount: 0 };
  }
}

function inspectProjectManifests(canonicalRoot) {
  const detected = [];
  const manifests = ['package.json', 'pyproject.toml', 'Cargo.toml', 'go.mod', 'tsconfig.json', 'afyx-graph.json'];
  for (const name of manifests) {
    if (existsSync(join(canonicalRoot, name))) detected.push(name);
  }
  let packageScripts = [];
  let packageName = null;
  if (detected.includes('package.json')) {
    const pkgText = safeReadText(join(canonicalRoot, 'package.json'), 65_536);
    if (pkgText) {
      try {
        const pkg = JSON.parse(pkgText);
        if (typeof pkg.name === 'string') packageName = pkg.name;
        if (pkg.scripts && typeof pkg.scripts === 'object') {
          packageScripts = Object.keys(pkg.scripts).slice(0, 12);
        }
      } catch {
        // Ignore malformed package.json
      }
    }
  }
  return { manifests: detected, packageName, packageScripts };
}

function computeFingerprint(canonicalRoot, gitState) {
  const rootMtime = safeMtimeMs(canonicalRoot);
  const g2Mtime = safeMtimeMs(join(canonicalRoot, '.afyx-graph-g2', 'freshness.json'));
  const legMtime = safeMtimeMs(join(canonicalRoot, '.afyx-graph', 'freshness.json'));
  const ledgerMtime = safeMtimeMs(join(canonicalRoot, '.afyx-ledger'));
  return `${rootMtime}|${gitState.head || ''}|${g2Mtime}|${legMtime}|${ledgerMtime}`;
}

export function clearWorkspaceSnapshotCache() {
  snapshotCache.clear();
}

/**
 * Capture a bounded, read-only workspace orientation snapshot on demand.
 */
export function captureWorkspaceSnapshot(workspaceRoot, options = {}) {
  const startMs = performance.now();
  if (options.enabled === false || process.env.AFYX_WORKSPACE_SNAPSHOT === '0') {
    return {
      contract: WORKSPACE_SNAPSHOT_CONTRACT,
      status: 'DISABLED',
      reason: 'EXPLICIT_OFF',
      cacheHit: false,
      elapsedMs: Number((performance.now() - startMs).toFixed(2)),
      snapshot: null,
    };
  }

  if (typeof workspaceRoot !== 'string' || !workspaceRoot.trim()) {
    const err = new TypeError('workspaceRoot must be a non-empty string.');
    err.code = 'INVALID_WORKSPACE_ROOT';
    throw err;
  }

  const logicalRoot = resolve(workspaceRoot);
  if (!existsSync(logicalRoot)) {
    const err = new Error(`Workspace root does not exist: ${workspaceRoot}`);
    err.code = 'WORKSPACE_NOT_FOUND';
    throw err;
  }
  const canonicalRoot = canonicalizePath(logicalRoot);
  const ttlMs = Number.isSafeInteger(options.ttlMs) && options.ttlMs >= 0 ? options.ttlMs : DEFAULT_TTL_MS;
  const maxContextBytes = Number.isSafeInteger(options.maxContextBytes) && options.maxContextBytes > 0
    ? options.maxContextBytes
    : DEFAULT_MAX_SNAPSHOT_BYTES;

  const git = inspectGitState(canonicalRoot);
  const fingerprint = computeFingerprint(canonicalRoot, git);
  const nowMs = Date.now();
  const cached = snapshotCache.get(canonicalRoot);

  if (!options.forceRefresh && cached && cached.fingerprint === fingerprint && (nowMs - cached.capturedAtMs) <= ttlMs) {
    return {
      ...cached.payload,
      cacheHit: true,
      elapsedMs: Number((performance.now() - startMs).toFixed(2)),
    };
  }

  let topEntries = [];
  let truncatedEntries = false;
  try {
    const rawEntries = readdirSync(canonicalRoot, { withFileTypes: true })
      .filter((e) => !e.isSymbolicLink() && !IGNORE_DIRS.has(e.name) && !/^(?:\.env(?:\..*)?|id_(?:rsa|ed25519))|(?:\.pem|\.key)$/i.test(e.name))
      .sort((a, b) => a.name.localeCompare(b.name));
    if (rawEntries.length > MAX_TOP_ENTRIES) truncatedEntries = true;
    topEntries = rawEntries.slice(0, MAX_TOP_ENTRIES).map((e) => (e.isDirectory() ? `${e.name}/` : e.name));
  } catch {
    topEntries = [];
  }

  const project = inspectProjectManifests(canonicalRoot);
  const graph = inspectGraphFreshness(canonicalRoot);
  const continuity = inspectContinuityPresence(canonicalRoot);

  const snapshot = {
    workspaceRoot: canonicalRoot,
    platform: process.platform,
    nodeVersion: process.version,
    git,
    project,
    graph,
    continuity,
    topEntries,
    truncatedEntries,
  };

  let serialized = JSON.stringify(snapshot);
  let budgetTruncated = false;
  if (Buffer.byteLength(serialized, 'utf8') > maxContextBytes) {
    budgetTruncated = true;
    snapshot.topEntries = snapshot.topEntries.slice(0, 10);
    snapshot.truncatedEntries = true;
    serialized = JSON.stringify(snapshot);
  }

  const bytes = Buffer.byteLength(serialized, 'utf8');
  const payload = {
    contract: WORKSPACE_SNAPSHOT_CONTRACT,
    status: 'READY',
    cacheHit: false,
    bytes,
    withinBudget: bytes <= maxContextBytes,
    budgetTruncated,
    elapsedMs: Number((performance.now() - startMs).toFixed(2)),
    snapshot,
  };

  if (ttlMs > 0) {
    if (snapshotCache.size >= MAX_CACHED_WORKSPACES) {
      snapshotCache.delete(snapshotCache.keys().next().value);
    }
    snapshotCache.set(canonicalRoot, {
      fingerprint,
      capturedAtMs: nowMs,
      payload,
    });
  }

  return payload;
}
