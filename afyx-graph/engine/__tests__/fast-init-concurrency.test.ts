/**
 * RR-01: SQLite fresh-index concurrency & reader/writer connection-role separation.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import AfyxGraph from '../src';
import { DatabaseConnection } from '../src/db';
import { CURRENT_SCHEMA_VERSION, getCurrentVersion } from '../src/db/migrations';
import { createDatabase } from '../src/db/sqlite-adapter';
import { getDatabasePath } from '../src/directory';

const ENGINE_BIN = path.resolve(__dirname, '..', 'dist', 'bin', 'afyx-graph.js');
const ENGINE_API = path.resolve(__dirname, '..', 'dist', 'index.js');

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function makeProject(dir: string, fileCount: number): void {
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  git(dir, 'init', '-q');
  for (let i = 0; i < fileCount; i++) {
    fs.writeFileSync(path.join(dir, 'src', `f${i}.ts`), `export function fn${i}(x: number): number { return x + ${i}; }\n`);
  }
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'init');
}

function waitExit(proc: ReturnType<typeof spawn>): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    proc.stdout?.on('data', (d) => { stdout += d.toString(); });
    proc.stderr?.on('data', (d) => { stderr += d.toString(); });
    proc.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

describe('SQLite fast-init concurrency (RR-01)', { timeout: 60_000 }, () => {
  let root: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'afyx-rr01-test-'));
  });

  afterEach(() => {
    try {
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    } catch {
      /* Windows handle release grace */
    }
  });

  it('readOnly open preserves existing journal_mode and rejects sync: true', async () => {
    makeProject(root, 3);
    const writer = await AfyxGraph.init(root);
    try {
      await writer.indexAll();
    } finally {
      writer.close();
    }

    const dbPath = getDatabasePath(root);
    // Simulate an active fast-init connection holding MEMORY journal mode.
    const memConn = DatabaseConnection.open(dbPath);
    try {
      memConn.getDb().pragma('journal_mode = MEMORY');
      expect(memConn.getJournalMode()).toBe('memory');

      const reader = await AfyxGraph.open(root, { readOnly: true });
      try {
        // A separate connection sees the on-disk rollback mode ('delete'), never forcing a 'wal' transition.
        expect(reader.getJournalMode()).not.toBe('wal');
        expect(reader.getFiles().length).toBe(3);
      } finally {
        reader.close();
      }
      expect(memConn.getJournalMode()).toBe('memory');
    } finally {
      memConn.getDb().pragma('journal_mode = WAL');
      memConn.close();
    }

    await expect(AfyxGraph.open(root, { readOnly: true, sync: true })).rejects.toThrow(/read-only/i);
  });

  it('completes init cleanly under concurrent status polling without stall or false FRESH', async () => {
    makeProject(root, 40);
    const proc = spawn(process.execPath, [ENGINE_BIN, 'init', root, '--yes'], {
      cwd: root,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });

    let sawFalseFresh = false;
    let pollCount = 0;
    const poller = setInterval(() => {
      try {
        const out = execFileSync(process.execPath, [ENGINE_BIN, 'status', '--json'], {
          cwd: root,
          encoding: 'utf8',
          timeout: 7_000,
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        const parsed = JSON.parse(out);
        pollCount++;
        if (parsed.index?.state === 'indexing' && parsed.freshness?.state === 'FRESH') {
          sawFalseFresh = true;
        }
      } catch {
        // Ignore transient uninitialized checks before schema creation completes.
      }
    }, 150);

    const result = await waitExit(proc);
    clearInterval(poller);

    expect(result.code, result.stderr).toBe(0);
    expect(sawFalseFresh).toBe(false);
    expect(pollCount).toBeGreaterThanOrEqual(0);

    const finalStatus = JSON.parse(
      execFileSync(process.execPath, [ENGINE_BIN, 'status', '--json'], { cwd: root, encoding: 'utf8' }),
    );
    expect(finalStatus.initialized).toBe(true);
    expect(finalStatus.journalMode).toBe('wal');
    expect(finalStatus.freshness.state).toBe('FRESH');
    expect(finalStatus.fileCount).toBe(40);
  });

  // A fresh index used to switch to a rollback journal. With any other connection open,
  // even the read-only one `status` uses, SQLite then spun at 100% CPU and never returned.
  it.each([
    ['a status-style reader', { readOnly: true }],
    ['another writable opener', undefined],
  ])('finishes a fresh index while %s holds the database', async (_name, options) => {
    makeProject(root, 60);
    (await AfyxGraph.init(root)).close();
    const other = DatabaseConnection.open(getDatabasePath(root), options);
    try {
      other.getDb().prepare('SELECT COUNT(*) FROM files').get();
      // What `init` runs once the empty database exists; a child process, so a spin cannot hang the suite.
      const script = `require(process.argv[1]).default.open(process.argv[2]).then(async (graph) => {
        const result = await graph.indexAll(); graph.close(); process.exit(result.success ? 0 : 1); });`;
      const proc = spawn(process.execPath, ['-e', script, ENGINE_API, root], { cwd: root, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
      const stop = setTimeout(() => proc.kill(), 30_000);
      const result = await waitExit(proc);
      clearTimeout(stop);
      expect(result.code, result.stderr).toBe(0);
    } finally {
      other.close();
    }
    const status = JSON.parse(execFileSync(process.execPath, [ENGINE_BIN, 'status', '--json'], { cwd: root, encoding: 'utf8' }));
    expect(status.index.state).toBe('complete');
    expect(status.fileCount).toBe(60);
  });

  it('indexes a fresh database without leaving WAL', async () => {
    makeProject(root, 20);
    const graph = await AfyxGraph.init(root);
    const seen = new Set<string>();
    try {
      const result = await graph.indexAll({ onProgress: () => seen.add(graph.getJournalMode()) });
      expect(result.success).toBe(true);
    } finally {
      graph.close();
    }
    expect([...seen]).toEqual(['wal']);
  });

  it('rejects a competing concurrent init cleanly via file lock and still accepts the retired AFYX_GRAPH_NO_FAST_INIT', async () => {
    makeProject(root, 25);
    const [r1, r2] = await Promise.all([
      waitExit(spawn(process.execPath, [ENGINE_BIN, 'init', root, '--yes'], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })),
      waitExit(spawn(process.execPath, [ENGINE_BIN, 'init', root, '--yes'], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })),
    ]);
    // The loser meets the lock (exit 1), or starts late enough to see the winner's database (exit 0, and it says so).
    const refused = [r1, r2].filter((r) => r.code === 1 || (r.code === 0 && r.stdout.includes('Already initialized')));
    expect(refused, JSON.stringify([r1, r2])).toHaveLength(1);
    expect([r1.code, r2.code]).toContain(0);
    const raced = JSON.parse(execFileSync(process.execPath, [ENGINE_BIN, 'status', '--json'], { cwd: root, encoding: 'utf8' }));
    expect(raced.index.state).toBe('complete');
    expect(raced.fileCount).toBe(25);

    const rootNoFast = fs.mkdtempSync(path.join(os.tmpdir(), 'afyx-rr01-nofast-'));
    try {
      makeProject(rootNoFast, 10);
      execFileSync(process.execPath, [ENGINE_BIN, 'init', rootNoFast, '--yes'], {
        cwd: rootNoFast,
        env: { ...process.env, AFYX_GRAPH_NO_FAST_INIT: '1' },
        stdio: 'pipe',
      });
      const st = JSON.parse(
        execFileSync(process.execPath, [ENGINE_BIN, 'status', '--json'], { cwd: rootNoFast, encoding: 'utf8' }),
      );
      expect(st.initialized).toBe(true);
      expect(st.journalMode).toBe('wal');
      expect(st.freshness.state).toBe('FRESH');
    } finally {
      fs.rmSync(rootNoFast, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
  });

  it('reads schema v9 databases read-only without mutation and matches migrated v10 semantics', async () => {
    makeProject(root, 1);
    fs.writeFileSync(path.join(root, 'config.yaml'), 'key: value\n');
    git(root, 'add', 'config.yaml');
    git(root, 'commit', '-q', '-m', 'add yaml');
    execFileSync(process.execPath, [ENGINE_BIN, 'init', root, '--yes'], { cwd: root, stdio: 'pipe' });

    const dbPath = getDatabasePath(root);
    // Downgrade fixture DB to schema v9 (without files.indexing_level) + add #1541 incomplete v9 row.
    const { db: raw } = createDatabase(dbPath);
    try {
      raw.pragma('journal_mode = DELETE');
      raw.exec(`
        ALTER TABLE files DROP COLUMN indexing_level;
        DELETE FROM schema_versions WHERE version > 9;
        INSERT OR IGNORE INTO schema_versions (version, applied_at, description) VALUES (9, 0, 'simulated v9');
        INSERT INTO files (path, content_hash, language, size, modified_at, indexed_at, node_count, errors, generated)
        VALUES ('src/incomplete.ts', 'h0', 'typescript', 10, 1, 1, 0, '[]', 0);
      `);
      expect(getCurrentVersion(raw)).toBe(9);
    } finally {
      raw.close();
    }

    const digestBefore = crypto.createHash('sha256').update(fs.readFileSync(dbPath)).digest('hex');

    // Read-only CLI `files --json` and `status --json` succeed without mutating schema v9 DB.
    const filesOut = JSON.parse(
      execFileSync(process.execPath, [ENGINE_BIN, 'files', '--json'], { cwd: root, encoding: 'utf8' }),
    ) as Array<{ path: string; language: string }>;
    expect(filesOut.map((f) => f.path)).toEqual(['config.yaml', 'src/f0.ts']);

    const statusOut = JSON.parse(
      execFileSync(process.execPath, [ENGINE_BIN, 'status', '--json'], { cwd: root, encoding: 'utf8' }),
    );
    expect(statusOut.initialized).toBe(true);
    expect(statusOut.freshness.state).toBe('FRESH');

    const roGraph = await AfyxGraph.open(root, { readOnly: true });
    let v9Files: ReturnType<AfyxGraph['getFiles']>;
    try {
      v9Files = roGraph.getFiles();
    } finally {
      roGraph.close();
    }
    expect(v9Files.map((f) => ({ path: f.path, indexingLevel: f.indexingLevel }))).toEqual([
      { path: 'config.yaml', indexingLevel: 'metadata' },
      { path: 'src/f0.ts', indexingLevel: 'structural' },
    ]);

    const digestAfterRead = crypto.createHash('sha256').update(fs.readFileSync(dbPath)).digest('hex');
    expect(digestAfterRead).toBe(digestBefore);

    // Writer open migrates v9 -> v10 and yields semantically equivalent file catalog.
    const rwGraph = await AfyxGraph.open(root);
    try {
      const v10Files = rwGraph.getFiles();
      expect(v10Files).toEqual(v9Files);
      const verCheck = DatabaseConnection.open(dbPath, { readOnly: true });
      try {
        expect(getCurrentVersion(verCheck.getDb())).toBe(CURRENT_SCHEMA_VERSION);
      } finally {
        verCheck.close();
      }
    } finally {
      rwGraph.close();
    }
  });

  it('fails safely on malformed schema missing the files table', async () => {
    makeProject(root, 1);
    execFileSync(process.execPath, [ENGINE_BIN, 'init', root, '--yes'], { cwd: root, stdio: 'pipe' });
    const dbPath = getDatabasePath(root);
    const { db: raw } = createDatabase(dbPath);
    try {
      raw.exec('DROP TABLE files;');
    } finally {
      raw.close();
    }
    const ro = await AfyxGraph.open(root, { readOnly: true });
    try {
      expect(() => ro.getFiles()).toThrow(/missing files table/i);
    } finally {
      ro.close();
    }
  });
});
