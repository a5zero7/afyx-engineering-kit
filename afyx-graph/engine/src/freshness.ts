/**
 * Index freshness — a cheap, read-only answer to "can I trust this index right now?".
 *
 * After every successful index/sync the engine records a tiny sidecar,
 * `<state-dir>/freshness.json`:
 *   { "schema_version": 1, "indexed_at": ISO-8601, "git_head": "<sha>"|null, "tracked_clean": true|false|null,
 *     "embedded_git_heads": { "<embedded-root>/": "<sha>"|"" } | null,
 *     "embedded_git_policy": { "<embedded-root>/": "<sha256 info/exclude|->:<sha256 config|->" } | null,
 *     "gitlinks": <count of tracked gitlinks>|null }
 *
 * `git_head` and `embedded_git_heads` are the commits the index was built
 * from, captured before any file was read. `embedded_git_heads` covers the
 * embedded repositories inside the project (AFYX-427); a sidecar without it
 * predates them and proves nothing about them.
 *
 * `embedded_git_policy` fingerprints each embedded repository's
 * `info/exclude` and `config`: they decide which files git reports, and an
 * edit to them made while no watcher ran changes no HEAD and no tracked file.
 * `gitlinks` counts tracked submodule gitlinks (mode 160000); the index does
 * not prove a submodule's contents, so any gitlink keeps the verdict UNKNOWN.
 * Submodule indexing is out of scope for 2.0.0 (AFYX-427).
 *
 * `getFreshness` compares that record with the working tree using only local
 * git and never opens the database, so it is safe for doctors, status and
 * hooks.
 *
 *   MISSING  no database
 *   INVALID  database is not a SQLite file, or the sidecar is unreadable
 *   UNKNOWN  no sidecar yet, not a git working tree, no recorded head, no recorded embedded repository state,
 *            a tracked gitlink, or an embedded repository's info/exclude or config changed
 *   STALE    a HEAD moved, tracked files changed, a recorded embedded repository is gone, or the index was built from uncommitted edits
 *   FRESH    same HEADs, clean tracked trees, and the index was built from clean trees
 *
 * scripts/afyx-doctor.{ps1,sh} implement the same rules over the same file.
 */

import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { execFileSync } from 'child_process';
import { COMPATIBILITY_GENERATION, GENERATION_META_FILE_NAME, getAfyxGraphDir, getDatabasePath } from './directory';
import { getGitChangedFiles, readGitStatus } from './extraction';

export type FreshnessState = 'MISSING' | 'FRESH' | 'STALE' | 'INVALID' | 'UNKNOWN';

export interface FreshnessReport {
  state: FreshnessState;
  detail: string;
}

export const FRESHNESS_FILE_NAME = 'freshness.json';
const SQLITE_HEADER_MAGIC = 'SQLite format 3\0';
const SCHEMA_VERSION = 1;
const GIT_TIMEOUT_MS = 10_000;

interface FreshnessRecord {
  schema_version: number;
  writer_generation?: string;
  indexed_at: string;
  git_head: string | null;
  tracked_clean: boolean | null;
  embedded_git_heads?: Record<string, string> | null;
  embedded_git_policy?: Record<string, string> | null;
  gitlinks?: number | null;
}

/** What an index or sync was built from, as the engine captured it before reading files. */
export interface FreshnessEvidence {
  /** Root HEAD the index was built from (null: no commits). Omitted: read now. */
  gitHead?: string | null;
  /** False when a tracked source file was already modified when the build began. */
  trackedClean?: boolean;
  /** Commit of each embedded repository the index was built from; null when unknown. */
  embeddedGitHeads: Readonly<Record<string, string>> | null;
}

function runGit(rootDir: string, args: string[]): string | null {
  try {
    return execFileSync('git', args, {
      cwd: rootDir,
      encoding: 'utf-8',
      timeout: GIT_TIMEOUT_MS,
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
    });
  } catch {
    return null;
  }
}

function currentGitHead(rootDir: string): string | null {
  const out = runGit(rootDir, ['rev-parse', 'HEAD']);
  const trimmed = out?.trim();
  return trimmed || null;
}

/** True when no tracked file differs from HEAD; null when git cannot say. */
function isTrackedTreeClean(rootDir: string): boolean | null {
  const out = runGit(rootDir, ['status', '--porcelain', '--untracked-files=no']);
  return out === null ? null : out.trim().length === 0;
}

/** Tracked gitlinks (submodules) in the root index; null when git cannot say. */
function trackedGitlinkCount(rootDir: string): number | null {
  try {
    const out = execFileSync('git', ['ls-files', '--stage', '-z'], {
      cwd: rootDir, encoding: 'utf-8', timeout: GIT_TIMEOUT_MS, maxBuffer: 512 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true,
    });
    return out.split('\0').filter((entry) => entry.startsWith('160000 ')).length;
  } catch {
    return null;
  }
}

/** The directory holding a repository's shared `config` and `info/exclude`; null when unresolvable. */
function gitCommonDir(repoDir: string): string | null {
  const dotGit = path.join(repoDir, '.git');
  try {
    let gitDir = dotGit;
    if (fs.lstatSync(dotGit).isFile()) {
      const match = /^gitdir:[ \t]*(.+?)[ \t]*$/m.exec(fs.readFileSync(dotGit, 'utf-8'));
      if (!match) return null;
      gitDir = path.resolve(repoDir, match[1]!);
    }
    const commonFile = path.join(gitDir, 'commondir');
    return fs.existsSync(commonFile) ? path.resolve(gitDir, fs.readFileSync(commonFile, 'utf-8').trim()) : gitDir;
  } catch {
    return null;
  }
}

/**
 * `<sha256 info/exclude>:<sha256 config>` for one repository, `-` for an absent
 * file; null when the git directory cannot be resolved. The doctors compute the
 * same value from the same bytes.
 */
export function gitPolicyFingerprint(repoDir: string): string | null {
  const commonDir = gitCommonDir(repoDir);
  if (commonDir === null) return null;
  const digest = (file: string): string => {
    try {
      return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return '-';
      throw error;
    }
  };
  try {
    return `${digest(path.join(commonDir, 'info', 'exclude'))}:${digest(path.join(commonDir, 'config'))}`;
  } catch {
    return null;
  }
}

function isInsideGitTree(rootDir: string): boolean {
  return fs.existsSync(path.join(rootDir, '.git'));
}

function freshnessSidecarPath(rootDir: string): string {
  return path.join(getAfyxGraphDir(rootDir), FRESHNESS_FILE_NAME);
}

function writeAtomically(targetPath: string, content: string): void {
  const tempPath = `${targetPath}.${process.pid}.tmp`;
  fs.writeFileSync(tempPath, content);
  fs.renameSync(tempPath, targetPath);
}

/** Embedded repository roots and their HEADs right now (no evidence from a build). */
function currentEmbeddedHeads(rootDir: string): Record<string, string> | null {
  const status = getGitChangedFiles(rootDir);
  if (!status) return null;
  return Object.fromEntries(status.repos.map((prefix) => [prefix, currentGitHead(path.join(rootDir, prefix)) ?? '']));
}

function parseGenerationOrdinal(generation: unknown): number | null {
  if (typeof generation !== 'string') return null;
  const match = /^g(\d+)$/.exec(generation.trim());
  return match ? Number(match[1]) : null;
}

function isWriteFencedByGeneration(afyxGraphDir: string, sidecarPath: string): boolean {
  try {
    const genPath = path.join(afyxGraphDir, GENERATION_META_FILE_NAME);
    if (fs.existsSync(genPath)) {
      const genMeta = JSON.parse(fs.readFileSync(genPath, 'utf-8')) as { generation?: unknown };
      if (typeof genMeta.generation === 'string' && genMeta.generation !== COMPATIBILITY_GENERATION) {
        return true;
      }
    }
  } catch {
    /* ignore unreadable generation metadata */
  }
  try {
    if (fs.existsSync(sidecarPath)) {
      const existing = JSON.parse(fs.readFileSync(sidecarPath, 'utf-8')) as Partial<FreshnessRecord>;
      const existingGen = existing?.writer_generation;
      if (typeof existingGen === 'string' && existingGen !== COMPATIBILITY_GENERATION) {
        const currentOrd = parseGenerationOrdinal(COMPATIBILITY_GENERATION);
        const existingOrd = parseGenerationOrdinal(existingGen);
        if (existingOrd === null || currentOrd === null || existingOrd > currentOrd) {
          return true;
        }
      }
    }
  } catch {
    /* allow active generation to repair corrupt sidecar */
  }
  return false;
}

/**
 * Withdraw the freshness record before a full index rewrites the database. A run that is
 * killed part-way leaves a truncated index; without this, the record of the previous complete
 * index would still prove it FRESH. A record of a newer generation is left alone, as in
 * writeFreshness. Best effort: the index state marker still reports the truncation.
 */
export function invalidateFreshness(rootDir: string): void {
  try {
    const sidecarPath = freshnessSidecarPath(rootDir);
    if (!fs.existsSync(sidecarPath) || isWriteFencedByGeneration(getAfyxGraphDir(rootDir), sidecarPath)) return;
    fs.unlinkSync(sidecarPath);
  } catch {
    /* freshness is advisory */
  }
}

/**
 * Record what the index was just built from. Best effort: never throws, never
 * fails an index. `evidence` is the build's own snapshot; without it the
 * current state is recorded.
 */
export function writeFreshness(rootDir: string, evidence?: FreshnessEvidence): void {
  try {
    const afyxGraphDir = getAfyxGraphDir(rootDir);
    if (!fs.existsSync(afyxGraphDir)) return;
    const sidecarPath = freshnessSidecarPath(rootDir);
    if (isWriteFencedByGeneration(afyxGraphDir, sidecarPath)) return;

    const inGitTree = isInsideGitTree(rootDir);
    const embedded = inGitTree ? (evidence ? evidence.embeddedGitHeads : currentEmbeddedHeads(rootDir)) : null;
    let clean: boolean | null = inGitTree ? isTrackedTreeClean(rootDir) : null;
    if (clean === true && evidence?.trackedClean === false) clean = false;
    for (const prefix of Object.keys(embedded ?? {})) {
      if (clean !== true) break;
      clean = isTrackedTreeClean(path.join(rootDir, prefix));
    }
    let policy: Record<string, string> | null = embedded ? {} : null;
    for (const prefix of Object.keys(embedded ?? {})) {
      const fingerprint = gitPolicyFingerprint(path.join(rootDir, prefix));
      if (fingerprint === null) { policy = null; break; }
      policy![prefix] = fingerprint;
    }
    const record: FreshnessRecord = {
      schema_version: SCHEMA_VERSION,
      writer_generation: COMPATIBILITY_GENERATION,
      indexed_at: new Date().toISOString(),
      git_head: inGitTree ? (evidence && evidence.gitHead !== undefined ? evidence.gitHead : currentGitHead(rootDir)) : null,
      tracked_clean: clean,
      embedded_git_heads: embedded ? { ...embedded } : null,
      embedded_git_policy: policy,
      gitlinks: inGitTree ? trackedGitlinkCount(rootDir) : null,
    };
    writeAtomically(sidecarPath, JSON.stringify(record, null, 2) + '\n');
  } catch {
    /* freshness is advisory */
  }
}

function fileStartsWithSqliteHeader(filePath: string): boolean {
  let fd: number | undefined;
  try {
    fd = fs.openSync(filePath, 'r');
    const header = Buffer.alloc(SQLITE_HEADER_MAGIC.length);
    const bytesRead = fs.readSync(fd, header, 0, header.length, 0);
    return bytesRead === header.length && header.toString('latin1') === SQLITE_HEADER_MAGIC;
  } catch {
    return false;
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        /* ignore */
      }
    }
  }
}

function readSidecarRecord(sidecarPath: string): { record: Partial<FreshnessRecord> } | { error: FreshnessReport } {
  let raw: string;
  try {
    raw = fs.readFileSync(sidecarPath, 'utf-8');
  } catch {
    return { error: { state: 'UNKNOWN', detail: 'index metadata not recorded yet; run "afyx-graph sync"' } };
  }
  let parsed: Partial<FreshnessRecord>;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { error: { state: 'INVALID', detail: 'freshness.json is not valid JSON' } };
  }
  if (!parsed || parsed.schema_version !== SCHEMA_VERSION) {
    return { error: { state: 'INVALID', detail: 'freshness.json has an unsupported schema' } };
  }
  return { record: parsed };
}

/** Read-only freshness verdict for a project root. */
export function getFreshness(rootDir: string): FreshnessReport {
  return evaluateFreshness(rootDir, null);
}

/** What {@link getFreshnessObserved} read from git on the way to its verdict. */
export interface FreshnessObservation {
  /** Root HEAD; undefined when the verdict came before HEAD was read. */
  gitHead?: string;
  /** Root `readGitStatus` output; undefined when it was not read. */
  gitStatus?: string;
}

/**
 * {@link getFreshness}, plus the root HEAD and `git status` it read. A command
 * that goes on to detect changes (`afyx-graph status`) passes them on instead
 * of asking git again (AFYX-425). The verdict is the same as getFreshness's.
 */
export function getFreshnessObserved(rootDir: string): { report: FreshnessReport } & FreshnessObservation {
  const observed: FreshnessObservation = {};
  return { report: evaluateFreshness(rootDir, observed), ...observed };
}

/**
 * Whether no tracked file differs from HEAD, from the full status change
 * detection reads next. `-uall` reports every change `--untracked-files=no`
 * does, plus untracked files: an output of untracked entries only proves the
 * tracked tree clean. Anything else, or a failed read, is decided by
 * {@link isTrackedTreeClean} exactly as before.
 */
function observedTrackedTreeClean(rootDir: string, observed: FreshnessObservation): boolean | null {
  let status: string;
  try {
    status = readGitStatus(rootDir);
  } catch {
    return isTrackedTreeClean(rootDir);
  }
  observed.gitStatus = status;
  const onlyUntracked = status.split('\0').every((entry) => entry === '' || entry.startsWith('?? '));
  return onlyUntracked ? true : isTrackedTreeClean(rootDir);
}

function evaluateFreshness(rootDir: string, observed: FreshnessObservation | null): FreshnessReport {
  const dbPath = getDatabasePath(rootDir);
  if (!fs.existsSync(dbPath)) {
    return { state: 'MISSING', detail: 'no Afyx Graph database; run "afyx-graph init"' };
  }
  if (!fileStartsWithSqliteHeader(dbPath)) {
    return { state: 'INVALID', detail: 'database is not a SQLite file' };
  }

  const sidecarPath = freshnessSidecarPath(rootDir);
  if (!fs.existsSync(sidecarPath)) {
    return { state: 'UNKNOWN', detail: 'index metadata not recorded yet; run "afyx-graph sync"' };
  }
  const sidecar = readSidecarRecord(sidecarPath);
  if ('error' in sidecar) return sidecar.error;
  const meta = sidecar.record;
  // Only a record that names its writer's compatibility generation can prove freshness. A g2
  // record without it was written before writer fencing and stays UNKNOWN until a current sync
  // rewrites it. The field names a generation, not a runtime version.
  if (meta.writer_generation === undefined) {
    return { state: 'UNKNOWN', detail: 'index metadata predates writer generations; run "afyx-graph sync"' };
  }
  if (typeof meta.writer_generation !== 'string') {
    return { state: 'INVALID', detail: 'freshness.json has an invalid writer_generation' };
  }
  if (meta.writer_generation !== COMPATIBILITY_GENERATION) {
    return { state: 'UNKNOWN', detail: 'index metadata belongs to an incompatible generation; run "afyx-graph sync"' };
  }

  if (!isInsideGitTree(rootDir)) {
    return { state: 'UNKNOWN', detail: 'not a git working tree; freshness cannot be proven cheaply' };
  }
  const recordedHead = typeof meta.git_head === 'string' ? meta.git_head : '';
  if (!recordedHead) return { state: 'UNKNOWN', detail: 'index metadata has no git head' };

  const currentHead = currentGitHead(rootDir);
  if (currentHead === null) return { state: 'UNKNOWN', detail: 'git could not report HEAD' };
  if (observed) observed.gitHead = currentHead;
  if (currentHead !== recordedHead) return { state: 'STALE', detail: 'git HEAD changed since the last index' };

  const treeIsCleanNow = observed ? observedTrackedTreeClean(rootDir, observed) : isTrackedTreeClean(rootDir);
  if (treeIsCleanNow === null) return { state: 'UNKNOWN', detail: 'git could not report the working tree state' };
  if (!treeIsCleanNow) return { state: 'STALE', detail: 'tracked files changed since the last index' };
  if (meta.tracked_clean !== true) {
    return { state: 'STALE', detail: 'the index was built while tracked files had uncommitted changes' };
  }
  // HEAD and the tracked tree are unchanged, so the gitlinks are the ones recorded.
  if (typeof meta.gitlinks !== 'number') {
    return { state: 'UNKNOWN', detail: 'submodule gitlink state not recorded; run "afyx-graph sync"' };
  }
  if (meta.gitlinks > 0) {
    return { state: 'UNKNOWN', detail: 'the repository tracks submodule gitlinks; their contents are not proven fresh' };
  }
  return embeddedFreshness(rootDir, meta.embedded_git_heads, meta.embedded_git_policy)
    ?? { state: 'FRESH', detail: 'matches git HEAD with a clean tracked tree' };
}

/**
 * Whether an embedded repository's `info/exclude` or `config` differs from what
 * the last index recorded, or was never recorded. Change detection then scans
 * in full instead of trusting `git status` under a changed ignore policy.
 */
export function embeddedGitPolicyChanged(rootDir: string): boolean {
  try {
    const sidecar = readSidecarRecord(freshnessSidecarPath(rootDir));
    if ('error' in sidecar) return true;
    const heads = sidecar.record.embedded_git_heads;
    if (!heads || typeof heads !== 'object') return true;
    const prefixes = Object.keys(heads);
    if (prefixes.length === 0) return false;
    const policy = sidecar.record.embedded_git_policy;
    if (!policy || typeof policy !== 'object' || Array.isArray(policy)) return true;
    return prefixes.some((prefix) => !isSafePrefix(prefix)
      || (policy as Record<string, unknown>)[prefix] !== gitPolicyFingerprint(path.join(rootDir, prefix)));
  } catch {
    return true;
  }
}

function isSafePrefix(prefix: string): boolean {
  return prefix.endsWith('/') && !path.isAbsolute(prefix) && !prefix.split('/').includes('..');
}

/** Null when every recorded embedded repository still matches; otherwise the verdict. */
function embeddedFreshness(rootDir: string, recorded: unknown, recordedPolicy: unknown): FreshnessReport | null {
  if (recorded === undefined || recorded === null) {
    return { state: 'UNKNOWN', detail: 'embedded repository state not recorded; run "afyx-graph sync"' };
  }
  if (typeof recorded !== 'object' || Array.isArray(recorded)) {
    return { state: 'INVALID', detail: 'freshness.json has malformed embedded repository state' };
  }
  const entries = Object.entries(recorded as Record<string, unknown>);
  for (const [prefix, head] of entries) {
    if (typeof head !== 'string' || !isSafePrefix(prefix)) {
      return { state: 'INVALID', detail: 'freshness.json has malformed embedded repository state' };
    }
  }
  if (entries.length && (!recordedPolicy || typeof recordedPolicy !== 'object' || Array.isArray(recordedPolicy))) {
    return { state: 'UNKNOWN', detail: 'embedded repository ignore policy not recorded; run "afyx-graph sync"' };
  }
  for (const [prefix, head] of entries as Array<[string, string]>) {
    const dir = path.join(rootDir, prefix);
    if (!fs.existsSync(path.join(dir, '.git'))) {
      return { state: 'STALE', detail: `embedded repository ${prefix} was removed or moved since the last index` };
    }
    if ((currentGitHead(dir) ?? '') !== head) {
      return { state: 'STALE', detail: `git HEAD of embedded repository ${prefix} changed since the last index` };
    }
    const clean = isTrackedTreeClean(dir);
    if (clean === null) return { state: 'UNKNOWN', detail: `git could not report the working tree state of ${prefix}` };
    if (!clean) return { state: 'STALE', detail: `tracked files in embedded repository ${prefix} changed since the last index` };
    if ((recordedPolicy as Record<string, unknown>)[prefix] !== gitPolicyFingerprint(dir)) {
      return { state: 'UNKNOWN', detail: `info/exclude or config of embedded repository ${prefix} changed since the last index` };
    }
  }
  return null;
}
