/**
 * Afyx Graph Utilities
 *
 * Common utility functions for memory management, concurrency, batching,
 * and security validation.
 *
 * @module utils
 *
 * @example
 * ```typescript
 * import { Mutex, processInBatches, MemoryMonitor, validatePathWithinRoot } from 'afyx-graph';
 *
 * // Use mutex for concurrent safety
 * const mutex = new Mutex();
 * await mutex.withLock(async () => {
 *   await performCriticalOperation();
 * });
 *
 * // Process items in batches to manage memory
 * const results = await processInBatches(items, 100, async (item) => {
 *   return await processItem(item);
 * });
 *
 * // Monitor memory usage
 * const monitor = new MemoryMonitor(512, (usage) => {
 *   console.warn(`Memory usage exceeded 512MB: ${usage / 1024 / 1024}MB`);
 * });
 * monitor.start();
 * ```
 */

import * as fs from 'fs';
import { randomBytes } from 'node:crypto';
import * as path from 'path';

// ============================================================
// SECURITY UTILITIES
// ============================================================

/**
 * Sensitive system directories that should never be used as project roots.
 * Checked on all platforms; non-applicable paths are harmlessly skipped.
 */
const SENSITIVE_PATHS = new Set([
  '/', '/etc', '/usr', '/bin', '/sbin', '/var', '/tmp', '/dev', '/proc', '/sys',
  '/root', '/boot', '/lib', '/lib64', '/opt',
  'c:\\', 'c:\\windows', 'c:\\windows\\system32',
]);

/**
 * Config "languages" whose nodes are pure key/value DATA lifted from a config
 * file (e.g. Spring `application.{yml,properties}`), not source code.
 */
export const CONFIG_LEAF_LANGUAGES: ReadonlySet<string> = new Set(['yaml', 'properties']);

/**
 * A config-leaf node is a single key lifted out of a pure config/data file —
 * `kind: 'constant'` in a {@link CONFIG_LEAF_LANGUAGES} language. Its on-disk
 * line is `key = <value>`, and that value is routinely a secret (DB password,
 * API key, JDBC URL with embedded creds). Afyx Graph must surface the KEY only
 * and never read/return the value, or it pushes secrets into agent context
 * unbidden — the value isn't needed for resolution, and an agent that genuinely
 * needs it can read the file directly. (#383)
 */
export function isConfigLeafNode(node: { kind: string; language?: string }): boolean {
  return node.kind === 'constant' && !!node.language && CONFIG_LEAF_LANGUAGES.has(node.language);
}

/**
 * Whether `child` is `parent` itself or sits underneath it. Case-insensitive on
 * Windows — NTFS is case-insensitive, and realpathSync can hand back a different
 * case than the lexical root, which would otherwise false-reject a valid file.
 */
export function isInsideRoot(parent: string, child: string): boolean {
  let c = child;
  let p = parent;
  if (process.platform === 'win32') {
    c = c.toLowerCase();
    p = p.toLowerCase();
  }
  const relative = path.relative(p, c);
  return relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep));
}

/**
 * The lexical half of {@link validatePathWithinRoot}, on its own.
 *
 * Returns the resolved absolute path when `filePath` stays inside
 * `projectRoot` after `../` segments are applied, or null when it escapes.
 * No filesystem access — for callers on a hot path that only need to refuse a
 * lexical escape, and for which the realpath half would be both unnecessary
 * and far too expensive (the existence probe in resolution's `fileExists`,
 * #1631: two `realpathSync` calls per probe made it ~70x slower).
 *
 * This is NOT a substitute for `validatePathWithinRoot` on any path whose
 * contents get served — those must keep the symlink-aware check (#527).
 */
export function lexicalPathWithinRoot(projectRoot: string, filePath: string): string | null {
  const resolved = path.resolve(projectRoot, filePath);
  return isInsideRoot(path.resolve(projectRoot), resolved) ? resolved : null;
}

// Mirrors afyx-context/src/privacy.js; both are pinned by
// scripts/contracts/afyx-secret-policy-corpus-v1.json so the copies cannot drift.
const SENSITIVE_FILE_BASENAMES = new Set([
  '.env', '.npmrc', '.netrc', '.pypirc', '.pgpass', '.git-credentials', '.htpasswd',
  'id_rsa', 'id_dsa', 'id_ecdsa', 'id_ed25519', 'auth.json',
  'credentials', 'credentials.json', 'secrets.json', 'secrets.yaml', 'secrets.yml', 'secrets.toml',
]);
const SENSITIVE_DIRECTORY_SEGMENTS = new Set(['.ssh', '.aws', '.gnupg', '.codex', '.docker', '.kube', '.azure', '.gcloud']);
const SAFE_ENV_TEMPLATES = new Set(['.env.example', '.env.sample', '.env.template']);

/** Whether a path names a credential file or lies inside a credential directory. */
export function isSensitiveFilePath(filePath: string): boolean {
  if (typeof filePath !== 'string' || !filePath.trim()) return false;
  const segments = filePath.replace(/\\/g, '/').trim().toLowerCase().split('/')
    // Windows ignores trailing dots and spaces, so `id_rsa.` names `id_rsa`.
    .map((segment) => segment.replace(/[. ]+$/, ''))
    .filter(Boolean);
  const base = segments.pop();
  if (!base) return false;
  if (segments.some((segment) => SENSITIVE_DIRECTORY_SEGMENTS.has(segment))) return true;
  if (SENSITIVE_FILE_BASENAMES.has(base)) return true;
  if (/^(?:credentials|secrets)(?:[._-][a-z0-9_-]{1,64})?\.(?:json|ya?ml|toml|ini|conf|cfg|env|properties|xml)$/.test(base)) return true;
  if (base.startsWith('.env.') && !SAFE_ENV_TEMPLATES.has(base)) return true;
  return /\.(?:pem|key|p12|pfx|jks|keystore)$/.test(base);
}

const SECRET_KEY_SUFFIX = '(?:PASSWORD|PASSWD|SECRET|TOKEN|CREDENTIALS?|(?:API|SECRET|SIGNING|ENCRYPTION|ACCESS|PRIVATE|MASTER)[_-]?KEY|AUTH[_-]?TOKEN|CLIENT[_-]?SECRET|DATABASE[_-]?URL)';
const SECRET_IDENTIFIER = `(?:[A-Za-z0-9_-]{0,64}?${SECRET_KEY_SUFFIX}|(?:[A-Za-z0-9]{1,32}[_-])?(?:PASS|PWD))`;

/** Whether a value is base64 of `user:password`, the shape of HTTP Basic credentials. */
function isBasicCredential(value: string): boolean {
  if (value.length % 4 !== 0) return false;
  return /^[\x21-\x7e][\x20-\x7e]{0,511}:[\x20-\x7e]{0,512}$/.test(Buffer.from(value, 'base64').toString('latin1'));
}

/** Whether a quoted literal looks like a real secret rather than prose, a placeholder, or a template. */
function isSecretLiteral(value: string): boolean {
  if (value.length < 8 || value.length > 4096) return false;
  if (/\s/.test(value)) return false;
  return !/^(?:\$\{|\{\{|%\(|<[^>]*>$|process\.env|os\.environ|changeme$|example|placeholder|your[_-])/i.test(value);
}

/**
 * Mask credential-like literals while preserving code syntax and line structure.
 * Masks are `*` runs of the original length so line/column positions stay valid.
 * Every quantifier is bounded so adversarial input stays linear in practice.
 */
export function redactSourceLiterals(text: string): string {
  const quotedAssignment = new RegExp(
    String.raw`((?:\b|["'])${SECRET_IDENTIFIER}["']?[ \t]{0,16}[:=][ \t]{0,16})(["'\x60])((?:\\[^\r\n]|(?!\2)[^\\\r\n]){0,4096})\2`,
    'gi',
  );
  const envUnquotedAssignment = new RegExp(
    String.raw`^([ \t]{0,64}(?:export[ \t]{1,16})?(?=[A-Z])[A-Z0-9_]{0,64}?(?:${SECRET_KEY_SUFFIX}|_PASS|_PWD)[ \t]{0,16}=[ \t]{0,16})([^\s,;'"\x60#{}()[\].]{4,4096})(?=[ \t]*(?:#.*)?$)`,
    'gm',
  );
  // Only token-shaped credentials: long enough and containing a digit or '=' —
  // never prose such as "Basic implementation" or "Bearer authentication".
  const bearerBasic = /\b(Bearer|Basic)([ \t]{1,16})(?=[A-Za-z0-9._~+/=-]{0,1024}[0-9=])([A-Za-z0-9._~+/=-]{8,1024})/g;
  // An explicit Authorization header makes any value a credential; elsewhere a digit-free
  // Basic value counts only when it is base64 of `user:password`.
  const authContext = /(\b(?:Proxy-)?Authorization["']?[ \t]{0,16}[:=][ \t]{0,16}["']?(?:Bearer|Basic)[ \t]{1,16})([A-Za-z0-9._~+/=-]{4,1024})/gi;
  const basicCredential = /\b(Basic[ \t]{1,16})([A-Za-z0-9+/]{8,1024}={0,2})(?![A-Za-z0-9._~+/=-])/gi;
  const credUrl = /(\b(?:https?|postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|amqp):\/\/)([^\s"'<>:@/]{1,256}:[^\s"'<>@/]{1,256})(@[^\s"'<>]{1,512})/gi;
  const knownToken = /(?:\b(?:AKIA[A-Z0-9]{16}|gh[pousr]_[A-Za-z0-9]{16,255}|github_pat_[A-Za-z0-9_]{20,255}|sk-(?:proj-|ant-)?[A-Za-z0-9_-]{12,512}|xox[baprs]-[A-Za-z0-9-]{12,255}|AIza[0-9A-Za-z_-]{35}|glpat-[A-Za-z0-9_-]{20,255}|npm_[A-Za-z0-9]{20,255})(?![A-Za-z0-9_-])|(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{10,4096}\.eyJ[A-Za-z0-9_-]{10,4096}\.[A-Za-z0-9_-]{10,4096}(?![A-Za-z0-9_-]))/g;
  const privateKeyLine = /-----BEGIN (?:[A-Z0-9]{1,16} ){0,4}PRIVATE KEY(?: BLOCK)?-----/g;

  return text
    .replace(privateKeyLine, (match) => '*'.repeat(match.length))
    .replace(credUrl, (_m, scheme: string, creds: string, host: string) => scheme + '*'.repeat(creds.length) + host)
    .replace(authContext, (_m, prefix: string, val: string) => prefix + '*'.repeat(val.length))
    .replace(bearerBasic, (_m, scheme: string, ws: string, val: string) => scheme + ws + '*'.repeat(val.length))
    .replace(basicCredential, (match, prefix: string, val: string) => (isBasicCredential(val) ? prefix + '*'.repeat(val.length) : match))
    .replace(knownToken, (match) => '*'.repeat(match.length))
    .replace(quotedAssignment, (match, prefix: string, quote: string, value: string) =>
      isSecretLiteral(value) ? prefix + quote + '*'.repeat(value.length) + quote : match)
    .replace(envUnquotedAssignment, (_match, prefix: string, value: string) =>
      prefix + '*'.repeat(value.length));
}

/** Resolve a path and require its canonical existing ancestor to stay inside the root. */
export function validatePathWithinRoot(projectRoot: string, filePath: string): string | null {
  const resolved = lexicalPathWithinRoot(projectRoot, filePath);
  if (resolved === null) return null;

  try {
    const root = path.resolve(projectRoot);
    const realRoot = fs.realpathSync(root);
    let ancestor = resolved;
    const missing: string[] = [];
    while (true) {
      try {
        const candidate = path.join(fs.realpathSync(ancestor), ...missing);
        return isInsideRoot(realRoot, candidate) ? candidate : null;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || ancestor === root) return null;
        // A dangling symlink is different from a missing path component.
        if (fs.lstatSync(ancestor, { throwIfNoEntry: false })) return null;
        missing.unshift(path.basename(ancestor));
        ancestor = path.dirname(ancestor);
      }
    }
  } catch {
    return null;
  }
}

/**
 * Validate that a path is a safe project root directory.
 *
 * Rejects sensitive system directories and ensures the path is
 * a real, existing directory. Used at MCP and API entry points
 * to prevent arbitrary directory access.
 *
 * @param dirPath - The path to validate
 * @returns An error message if invalid, or null if valid
 */
export function validateProjectPath(dirPath: string): string | null {
  const resolved = path.resolve(dirPath);

  const homeDir = require('os').homedir();
  const privateRoots = ['.ssh', '.gnupg', '.aws', '.config', '.codex', '.claude', '.gemini', '.afyx', '.agents']
    .map((dir) => path.join(homeDir, dir));
  const windowsRoot = process.platform === 'win32' ? process.env.SystemRoot ?? 'C:\\Windows' : null;
  const blocked = (target: string) => {
    const normalized = process.platform === 'win32' ? target.toLowerCase() : target;
    if (SENSITIVE_PATHS.has(normalized) || (windowsRoot && isInsideRoot(windowsRoot, target))) {
      return 'Refusing to operate on sensitive system directory: ' + target;
    }
    return privateRoots.some((root) => isInsideRoot(root, target))
      ? 'Refusing to operate on sensitive directory: ' + target
      : null;
  };
  const lexicalDenial = blocked(resolved);
  if (lexicalDenial) return lexicalDenial;

  try {
    const canonical = fs.realpathSync(resolved);
    const canonicalDenial = blocked(canonical);
    if (canonicalDenial) return canonicalDenial;
    if (!fs.statSync(canonical).isDirectory()) return 'Path is not a directory: ' + resolved;
  } catch {
    return 'Path does not exist or is not accessible: ' + resolved;
  }

  return null;
}

/**
 * Safely parse JSON with a fallback value.
 * Prevents crashes from corrupted database metadata.
 */
export function safeJsonParse<T>(value: string, fallback: T): T {
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

/**
 * Clamp a numeric value to a range.
 * Used to enforce sane limits on MCP tool inputs.
 */
export function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/**
 * Normalize a file path to use forward slashes.
 * Fixes Windows backslash paths so glob matching works consistently.
 */
export function normalizePath(filePath: string): string {
  return filePath.replace(/\\/g, '/');
}

/**
 * Cross-process file lock using a lock file with PID tracking.
 *
 * Prevents multiple processes (e.g., git hooks, CLI, MCP server) from
 * writing to the same database simultaneously.
 */
// `wx` creates a lock or claim before its owner text is written, so an empty or
// malformed record can belong to a live writer for milliseconds; older ones are
// crash remnants that would otherwise block the database forever.
const INCOMPLETE_LOCK_STALE_MS = 30_000;

export class FileLock {
  private lockPath: string;
  private owner: string | null = null;

  constructor(lockPath: string) {
    this.lockPath = lockPath;
  }

  private readOwner(): string {
    const fd = fs.openSync(this.lockPath, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
    try {
      const stat = fs.fstatSync(fd);
      if (!stat.isFile() || stat.nlink !== 1 || stat.size > 128) throw new Error('Unsafe lock record');
      const buffer = Buffer.alloc(129);
      const size = fs.readSync(fd, buffer, 0, buffer.length, 0);
      if (size !== stat.size) throw new Error('Lock record changed');
      return buffer.subarray(0, size).toString('utf8').trim();
    } finally {
      fs.closeSync(fd);
    }
  }

  /**
   * Judge a lock or recovery-claim record. A record names a PID; it is stale
   * only when that PID is confirmed dead (ESRCH). An empty or malformed record
   * is a crash remnant only once it is older than the write window — `wx`
   * creates the file before its owner text is written.
   */
  private judgeRecord(file: string): { verdict: 'stale' | 'live' | 'unknown'; raw: string } {
    const stat = fs.lstatSync(file);
    if (stat.isSymbolicLink() || !stat.isFile() || stat.nlink !== 1 || stat.size > 128) return { verdict: 'unknown', raw: '' };
    const raw = fs.readFileSync(file, 'utf8');
    const match = /^([1-9][0-9]{0,9})(?: [a-f0-9]{32})?$/.exec(raw.trim());
    if (!match) {
      return { verdict: Date.now() - stat.mtimeMs >= INCOMPLETE_LOCK_STALE_MS ? 'stale' : 'unknown', raw };
    }
    const pid = Number(match[1]);
    if (pid > 0x7fffffff) return { verdict: 'unknown', raw };
    try {
      process.kill(pid, 0);
      return { verdict: 'live', raw };
    } catch (error) {
      return { verdict: (error as NodeJS.ErrnoException).code === 'ESRCH' ? 'stale' : 'unknown', raw };
    }
  }

  /** Compare-and-swap removal: move aside, verify the judged bytes, restore anything newer. */
  private removeJudged(file: string, judgedRaw: string): boolean {
    const moved = `${file}.abandoned.${randomBytes(8).toString('hex')}`;
    try {
      fs.renameSync(file, moved);
    } catch {
      return false;
    }
    let movedRaw: string | null = null;
    try { movedRaw = fs.readFileSync(moved, 'utf8'); } catch { movedRaw = null; }
    if (movedRaw !== judgedRaw) {
      try { fs.linkSync(moved, file); } catch { /* a newer record already took the name */ }
      try { fs.unlinkSync(moved); } catch { /* best effort */ }
      return false;
    }
    try { fs.unlinkSync(moved); } catch { /* best effort */ }
    return true;
  }

  /** Acquire exclusively. Only confirmed dead owners or old crash remnants are recovered. */
  acquire(): void {
    const owner = String(process.pid) + ' ' + randomBytes(16).toString('hex');
    const blocked = () => new Error('Afyx Graph database is locked by another process or has an unverified owner. Run afyx-graph unlock to inspect stale locks.');
    const tryCreate = (): boolean => {
      try {
        fs.writeFileSync(this.lockPath, owner, { flag: 'wx', mode: 0o600 });
        this.owner = owner;
        return true;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        return false;
      }
    };
    if (tryCreate()) return;

    const claim = this.lockPath + '.recovery';
    const claimOwner = String(process.pid) + ' ' + randomBytes(16).toString('hex');
    let claimHeld = false;
    try {
      for (let attempt = 0; attempt < 2 && !claimHeld; attempt++) {
        try {
          fs.writeFileSync(claim, claimOwner, { flag: 'wx', mode: 0o600, encoding: 'utf8' });
          claimHeld = true;
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw blocked();
          const judged = this.judgeRecord(claim);
          if (judged.verdict !== 'stale' || !this.removeJudged(claim, judged.raw)) throw blocked();
        }
      }
      if (!claimHeld) throw blocked();
      let judged: { verdict: 'stale' | 'live' | 'unknown'; raw: string };
      try {
        judged = this.judgeRecord(this.lockPath);
      } catch (error) {
        // The owner released between our EEXIST and this read: just take it.
        if ((error as NodeJS.ErrnoException).code === 'ENOENT' && tryCreate()) return;
        throw blocked();
      }
      if (judged.verdict !== 'stale' || !this.removeJudged(this.lockPath, judged.raw)) throw blocked();
      if (!tryCreate()) throw blocked();
    } catch {
      throw blocked();
    } finally {
      if (claimHeld) {
        // Remove only our own claim; never a claim another recoverer created.
        try {
          if (fs.readFileSync(claim, 'utf8') === claimOwner) fs.unlinkSync(claim);
        } catch { /* already removed */ }
      }
    }
  }

  /** Release only the receipt created by this instance. */
  release(): void {
    if (this.owner === null) return;
    try {
      if (this.readOwner() === this.owner) fs.unlinkSync(this.lockPath);
    } catch {
      // No matching regular lock remains to release.
    } finally {
      this.owner = null;
    }
  }

  /**
   * Execute a function while holding the lock
   */
  withLock<T>(fn: () => T): T {
    this.acquire();
    try {
      return fn();
    } finally {
      this.release();
    }
  }

  /**
   * Execute an async function while holding the lock
   */
  async withLockAsync<T>(fn: () => Promise<T>): Promise<T> {
    this.acquire();
    try {
      return await fn();
    } finally {
      this.release();
    }
  }

  /**
   * Check if a process is still running
   */

}

/**
 * Process items in batches to manage memory
 *
 * @param items - Array of items to process
 * @param batchSize - Number of items per batch
 * @param processor - Function to process each item
 * @param onBatchComplete - Optional callback after each batch
 * @returns Array of results
 */
export async function processInBatches<T, R>(
  items: T[],
  batchSize: number,
  processor: (item: T, index: number) => Promise<R>,
  onBatchComplete?: (completed: number, total: number) => void
): Promise<R[]> {
  const results: R[] = [];

  for (let i = 0; i < items.length; i += batchSize) {
    const batch = items.slice(i, Math.min(i + batchSize, items.length));
    const batchResults = await Promise.all(
      batch.map((item, idx) => processor(item, i + idx))
    );
    results.push(...batchResults);

    if (onBatchComplete) {
      onBatchComplete(Math.min(i + batchSize, items.length), items.length);
    }

    // Allow GC between batches
    if (global.gc) {
      global.gc();
    }
  }

  return results;
}

/**
 * Simple mutex lock for preventing concurrent operations
 */
export class Mutex {
  private locked = false;
  private waitQueue: Array<() => void> = [];

  /**
   * Acquire the lock
   *
   * @returns A release function to call when done
   */
  async acquire(): Promise<() => void> {
    while (this.locked) {
      await new Promise<void>((resolve) => {
        this.waitQueue.push(resolve);
      });
    }

    this.locked = true;

    return () => {
      this.locked = false;
      const next = this.waitQueue.shift();
      if (next) {
        next();
      }
    };
  }

  /**
   * Execute a function while holding the lock
   */
  async withLock<T>(fn: () => Promise<T> | T): Promise<T> {
    const release = await this.acquire();
    try {
      return await fn();
    } finally {
      release();
    }
  }

  /**
   * Check if the lock is currently held
   */
  isLocked(): boolean {
    return this.locked;
  }
}

/**
 * Chunked file reader for large files
 *
 * Reads a file in chunks to avoid loading entire file into memory.
 */
export async function* readFileInChunks(
  filePath: string,
  chunkSize: number = 64 * 1024
): AsyncGenerator<string, void, undefined> {
  const fs = await import('fs');

  const fd = fs.openSync(filePath, 'r');
  const buffer = Buffer.alloc(chunkSize);

  try {
    let bytesRead: number;
    while ((bytesRead = fs.readSync(fd, buffer, 0, chunkSize, null)) > 0) {
      yield buffer.toString('utf-8', 0, bytesRead);
    }
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Debounce a function
 *
 * @param fn - Function to debounce
 * @param delay - Delay in milliseconds
 * @returns Debounced function
 */
export function debounce<T extends (...args: unknown[]) => unknown>(
  fn: T,
  delay: number
): (...args: Parameters<T>) => void {
  let timeoutId: ReturnType<typeof setTimeout> | null = null;

  return (...args: Parameters<T>) => {
    if (timeoutId) {
      clearTimeout(timeoutId);
    }
    timeoutId = setTimeout(() => {
      fn(...args);
      timeoutId = null;
    }, delay);
  };
}

/**
 * Throttle a function
 *
 * @param fn - Function to throttle
 * @param limit - Minimum time between calls in milliseconds
 * @returns Throttled function
 */
export function throttle<T extends (...args: unknown[]) => unknown>(
  fn: T,
  limit: number
): (...args: Parameters<T>) => void {
  let lastCall = 0;
  let timeoutId: ReturnType<typeof setTimeout> | null = null;

  return (...args: Parameters<T>) => {
    const now = Date.now();
    const remaining = limit - (now - lastCall);

    if (remaining <= 0) {
      if (timeoutId) {
        clearTimeout(timeoutId);
        timeoutId = null;
      }
      lastCall = now;
      fn(...args);
    } else if (!timeoutId) {
      timeoutId = setTimeout(() => {
        lastCall = Date.now();
        timeoutId = null;
        fn(...args);
      }, remaining);
    }
  };
}

/**
 * Estimate memory usage of an object (rough approximation)
 *
 * @param obj - Object to measure
 * @returns Approximate size in bytes
 */
export function estimateSize(obj: unknown): number {
  const seen = new WeakSet();

  function sizeOf(value: unknown): number {
    if (value === null || value === undefined) {
      return 0;
    }

    switch (typeof value) {
      case 'boolean':
        return 4;
      case 'number':
        return 8;
      case 'string':
        return 2 * (value as string).length;
      case 'object':
        if (seen.has(value as object)) {
          return 0;
        }
        seen.add(value as object);

        if (Array.isArray(value)) {
          return value.reduce((acc: number, item) => acc + sizeOf(item), 0);
        }

        return Object.entries(value as object).reduce(
          (acc, [key, val]) => acc + sizeOf(key) + sizeOf(val),
          0
        );
      default:
        return 0;
    }
  }

  return sizeOf(obj);
}

/**
 * Memory monitor for tracking usage during operations
 */
export class MemoryMonitor {
  private checkInterval: ReturnType<typeof setInterval> | null = null;
  private peakUsage = 0;
  private threshold: number;
  private onThresholdExceeded?: (usage: number) => void;

  constructor(
    thresholdMB: number = 500,
    onThresholdExceeded?: (usage: number) => void
  ) {
    this.threshold = thresholdMB * 1024 * 1024;
    this.onThresholdExceeded = onThresholdExceeded;
  }

  /**
   * Start monitoring memory usage
   */
  start(intervalMs: number = 1000): void {
    this.stop();
    this.peakUsage = 0;

    this.checkInterval = setInterval(() => {
      const usage = process.memoryUsage().heapUsed;
      if (usage > this.peakUsage) {
        this.peakUsage = usage;
      }
      if (usage > this.threshold && this.onThresholdExceeded) {
        this.onThresholdExceeded(usage);
      }
    }, intervalMs);
  }

  /**
   * Stop monitoring
   */
  stop(): void {
    if (this.checkInterval) {
      clearInterval(this.checkInterval);
      this.checkInterval = null;
    }
  }

  /**
   * Get peak memory usage in bytes
   */
  getPeakUsage(): number {
    return this.peakUsage;
  }

  /**
   * Get current memory usage in bytes
   */
  getCurrentUsage(): number {
    return process.memoryUsage().heapUsed;
  }
}
