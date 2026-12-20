/**
 * Freshness of embedded git repositories (AFYX-427).
 *
 * The git fast path recorded only the root repository's commit, so a commit,
 * checkout or reset inside an embedded repository made while no watcher ran
 * left the index stale while status reported CURRENT (and FRESH for a
 * committed root). Each embedded repository now has its own recorded commit.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import AfyxGraph, { getFreshness } from '../src';
import { hashContent } from '../src/extraction/content-hash';
import { FRESHNESS_FILE_NAME, getFreshnessObserved } from '../src/freshness';
import { getAfyxGraphDir } from '../src/directory';

let root: string;

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args], {
    cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function write(rel: string, text: string): void {
  const file = path.join(root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

const source = (name: string): string => `export function ${name}(x: number): number {\n  return x + 1;\n}\n`;

function embeddedRepo(rel: string, name: string): void {
  write(`${rel}/s.ts`, source(name));
  git(path.join(root, rel), 'init', '-q');
  git(path.join(root, rel), 'add', '.');
  git(path.join(root, rel), 'commit', '-q', '-m', 'c1');
}

function commitEmbedded(rel: string, name: string): void {
  write(`${rel}/s.ts`, source(name));
  git(path.join(root, rel), 'commit', '-q', '-am', name);
}

async function indexProject(): Promise<void> {
  const cg = await AfyxGraph.init(root);
  await cg.indexAll();
  cg.close();
}

async function syncProject(): Promise<void> {
  const cg = await AfyxGraph.open(root);
  try { await cg.sync(); } finally { cg.close(); }
}

/** Pending changes, plus whether the indexed bytes of `rel` match the file on disk. */
async function inspect(rel: string): Promise<{ pending: number; modified: string[]; indexedMatches: boolean; found: boolean }> {
  const cg = await AfyxGraph.open(root);
  try {
    const changes = cg.getChangedFiles();
    const record = cg.getFile(rel);
    const indexedMatches = record?.contentHash === hashContent(fs.readFileSync(path.join(root, rel), 'utf8'));
    const found = cg.searchNodes('subV2').some((r) => r.node.filePath === rel);
    return { pending: changes.added.length + changes.modified.length + changes.removed.length, modified: changes.modified, indexedMatches, found };
  } finally { cg.close(); }
}

function setIndexedRepos(repos: unknown): void {
  const cg = AfyxGraph.openSync(root);
  try {
    const queries = (cg as unknown as { queries: { getMetadata(k: string): string | null; setMetadata(k: string, v: string): void } }).queries;
    const state = JSON.parse(queries.getMetadata('indexed_dirty_paths') ?? '{}');
    if (repos === undefined) delete state.repos; else state.repos = repos;
    queries.setMetadata('indexed_dirty_paths', JSON.stringify(state));
  } finally { cg.close(); }
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'afyx-graph-embedded-fresh-'));
});

afterEach(() => {
  try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); } catch { /* Windows may hold handles briefly */ }
});

// Each case runs several real git commands plus full index/sync passes; under a
// loaded full local suite that exceeded the 10 s default, and a timed-out case
// kept running against the next case's fixture through the shared `root`.
describe('embedded repository freshness', { timeout: 120_000 }, () => {
  describe.each(['unborn', 'committed'] as const)('with a %s root repository', (rootState) => {
    beforeEach(() => {
      git(root, 'init', '-q');
      write('a.ts', source('rootA'));
      if (rootState === 'committed') {
        git(root, 'add', 'a.ts');
        git(root, 'commit', '-q', '-m', 'r1');
      }
      embeddedRepo('sub', 'subV1');
    });

    it('the HEAD and git status that status read for freshness give the same verdict and pending changes (AFYX-425)', async () => {
      await indexProject();
      // Clean tracked tree plus an untracked file: the shared status proves it clean.
      write('untracked.ts', source('loose'));
      let seen = getFreshnessObserved(root);
      expect(seen.report).toEqual(getFreshness(root));
      if (rootState === 'committed') {
        expect(seen.report.state).toBe('FRESH');
        expect(seen.gitHead).toBe(git(root, 'rev-parse', 'HEAD'));
        expect(seen.gitStatus).toContain('?? untracked.ts');
      } else {
        // An unborn root has no HEAD to record, so freshness stops before reading git.
        expect(seen.gitHead).toBeUndefined();
        expect(seen.gitStatus).toBeUndefined();
      }
      let cg = await AfyxGraph.open(root);
      try {
        expect(cg.getChangedFiles({ gitHead: seen.gitHead, gitStatus: seen.gitStatus })).toEqual(cg.getChangedFiles());
      } finally { cg.close(); }

      // Tracked and embedded changes.
      write('a.ts', source('rootB'));
      if (rootState === 'committed') git(root, 'commit', '-q', '-am', 'r2');
      commitEmbedded('sub', 'subV2');
      seen = getFreshnessObserved(root);
      expect(seen.report).toEqual(getFreshness(root));
      cg = await AfyxGraph.open(root);
      try {
        const reused = cg.getChangedFiles({ gitHead: seen.gitHead, gitStatus: seen.gitStatus });
        expect(reused).toEqual(cg.getChangedFiles());
        expect(reused.modified.sort()).toEqual(['a.ts', 'sub/s.ts']);
      } finally { cg.close(); }
    });

    it('a tracked edit is STALE through the shared status read as well (AFYX-425)', async () => {
      if (rootState === 'unborn') return;
      await indexProject();
      write('a.ts', source('rootDirty'));
      const seen = getFreshnessObserved(root);
      expect(seen.report).toEqual({ state: 'STALE', detail: 'tracked files changed since the last index' });
      expect(seen.report).toEqual(getFreshness(root));
    });

    it('reports a commit made inside an embedded repository while no watcher ran', async () => {
      await indexProject();
      expect((await inspect('sub/s.ts')).pending).toBe(0);

      commitEmbedded('sub', 'subV2');
      const stale = await inspect('sub/s.ts');
      expect(stale.indexedMatches).toBe(false);
      expect(stale.modified).toEqual(['sub/s.ts']);

      await syncProject();
      const synced = await inspect('sub/s.ts');
      expect(synced).toMatchObject({ pending: 0, indexedMatches: true, found: true });
    });

    it('reports checkout and reset inside an embedded repository', async () => {
      git(path.join(root, 'sub'), 'checkout', '-q', '-b', 'alt');
      commitEmbedded('sub', 'subV2');
      git(path.join(root, 'sub'), 'checkout', '-q', '-');
      await indexProject();

      git(path.join(root, 'sub'), 'checkout', '-q', 'alt');
      expect((await inspect('sub/s.ts')).modified).toEqual(['sub/s.ts']);
      await syncProject();
      git(path.join(root, 'sub'), 'reset', '-q', '--hard', 'HEAD~1');
      expect((await inspect('sub/s.ts')).modified).toEqual(['sub/s.ts']);
    });
  });

  describe('freshness sidecar', () => {
    beforeEach(() => {
      git(root, 'init', '-q');
      write('a.ts', source('rootA'));
      git(root, 'add', 'a.ts');
      git(root, 'commit', '-q', '-m', 'r1');
      embeddedRepo('sub', 'subV1');
    });

    it('is STALE after an embedded commit and FRESH again after a sync', async () => {
      await indexProject();
      expect(getFreshness(root).state).toBe('FRESH');
      commitEmbedded('sub', 'subV2');
      expect(getFreshness(root)).toEqual({ state: 'STALE', detail: 'git HEAD of embedded repository sub/ changed since the last index' });
      await syncProject();
      expect(getFreshness(root).state).toBe('FRESH');
    });

    it('never proves freshness from a sidecar written before embedded repositories were recorded', async () => {
      await indexProject();
      const file = path.join(getAfyxGraphDir(root), FRESHNESS_FILE_NAME);
      const record = JSON.parse(fs.readFileSync(file, 'utf8'));
      delete record.embedded_git_heads;
      fs.writeFileSync(file, JSON.stringify(record));
      expect(getFreshness(root).state).toBe('UNKNOWN');
    });

    it('never proves freshness from a sidecar without gitlink or ignore-policy state', async () => {
      await indexProject();
      const file = path.join(getAfyxGraphDir(root), FRESHNESS_FILE_NAME);
      const record = JSON.parse(fs.readFileSync(file, 'utf8'));
      expect(record.gitlinks).toBe(0);
      expect(Object.keys(record.embedded_git_policy)).toEqual(['sub/']);
      fs.writeFileSync(file, JSON.stringify({ ...record, gitlinks: undefined }));
      expect(getFreshness(root).state).toBe('UNKNOWN');
      fs.writeFileSync(file, JSON.stringify({ ...record, embedded_git_policy: null }));
      expect(getFreshness(root).state).toBe('UNKNOWN');
    });

    it('a complete record that lacks only writer_generation is UNKNOWN until a current sync rewrites it (AFYX-427)', async () => {
      await indexProject();
      const file = path.join(getAfyxGraphDir(root), FRESHNESS_FILE_NAME);
      const record = JSON.parse(fs.readFileSync(file, 'utf8'));
      expect(getFreshness(root).state).toBe('FRESH');
      const { writer_generation: generation, ...legacy } = record;
      expect(generation).toBe('g2');
      fs.writeFileSync(file, JSON.stringify(legacy, null, 2) + '\n');
      expect(getFreshness(root)).toEqual({ state: 'UNKNOWN', detail: 'index metadata predates writer generations; run "afyx-graph sync"' });
      for (const malformed of [2, null, { name: 'g2' }]) {
        fs.writeFileSync(file, JSON.stringify({ ...record, writer_generation: malformed }));
        expect(getFreshness(root)).toEqual({ state: 'INVALID', detail: 'freshness.json has an invalid writer_generation' });
      }
      fs.writeFileSync(file, JSON.stringify(legacy, null, 2) + '\n');
      await syncProject();
      expect(JSON.parse(fs.readFileSync(file, 'utf8')).writer_generation).toBe('g2');
      expect(getFreshness(root).state).toBe('FRESH');
    });

    it('a full index withdraws the previous record before it rewrites the database (AFYX-427)', async () => {
      await indexProject();
      const file = path.join(getAfyxGraphDir(root), FRESHNESS_FILE_NAME);
      expect(getFreshness(root).state).toBe('FRESH');
      const during: string[] = [];
      const cg = await AfyxGraph.open(root);
      try {
        await cg.indexAll({ onProgress: () => { if (!during.length) during.push(fs.existsSync(file) ? 'present' : getFreshness(root).state); } });
      } finally { cg.close(); }
      // While the database is rewritten, an interrupted run could not be proven fresh.
      expect(during).toEqual(['UNKNOWN']);
      expect(getFreshness(root).state).toBe('FRESH');
    });

    it('records writer_generation and refuses to overwrite or trust an incompatible generation', async () => {
      await indexProject();
      const stateDir = getAfyxGraphDir(root);
      const file = path.join(stateDir, FRESHNESS_FILE_NAME);
      const record = JSON.parse(fs.readFileSync(file, 'utf8'));
      expect(record.writer_generation).toBe('g2');

      // Incompatible writer_generation in freshness.json must never report FRESH.
      fs.writeFileSync(file, JSON.stringify({ ...record, writer_generation: 'g1' }));
      expect(getFreshness(root)).toEqual({
        state: 'UNKNOWN',
        detail: 'index metadata belongs to an incompatible generation; run "afyx-graph sync"',
      });

      // Newer generation sidecar or generation.json fences writeFreshness from downgrading it.
      const newerRecord = { ...record, writer_generation: 'g3', indexed_at: '2099-01-01T00:00:00.000Z' };
      fs.writeFileSync(file, JSON.stringify(newerRecord));
      await syncProject();
      expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual(newerRecord);

      fs.writeFileSync(file, JSON.stringify(record));
      fs.writeFileSync(path.join(stateDir, 'generation.json'), JSON.stringify({ schema_version: 1, generation: 'g3' }));
      await syncProject();
      expect(JSON.parse(fs.readFileSync(file, 'utf8')).indexed_at).toBe(record.indexed_at);
    });

    it.each([
      ['info/exclude', 'info/exclude', 'extra.ts\n'],
      ['config', 'config', '[core]\n\texcludesFile = elsewhere\n'],
    ])('is UNKNOWN, not FRESH, after the embedded %s changed while no watcher ran', async (_label, rel, text) => {
      await indexProject();
      expect(getFreshness(root).state).toBe('FRESH');
      fs.appendFileSync(path.join(root, 'sub', '.git', rel), text);
      expect(getFreshness(root)).toEqual({ state: 'UNKNOWN', detail: 'info/exclude or config of embedded repository sub/ changed since the last index' });
      await syncProject();
      expect(getFreshness(root).state).toBe('FRESH');
    });

    it('falls back to the full scan when an embedded info/exclude hides an indexed file', async () => {
      write('sub/extra.ts', source('extraV1'));
      await indexProject();
      expect((await inspect('sub/s.ts')).pending).toBe(0);
      fs.appendFileSync(path.join(root, 'sub', '.git', 'info', 'exclude'), 'extra.ts\n');
      const cg = await AfyxGraph.open(root);
      try {
        expect(cg.getChangedFiles().removed).toEqual(['sub/extra.ts']);
      } finally { cg.close(); }
    });

    it('is UNKNOWN, not FRESH, while the root repository tracks a submodule gitlink', async () => {
      const dep = fs.mkdtempSync(path.join(os.tmpdir(), 'afyx-graph-gitlink-'));
      try {
        fs.writeFileSync(path.join(dep, 'd.ts'), source('dep'));
        git(dep, 'init', '-q');
        git(dep, 'add', '.');
        git(dep, 'commit', '-q', '-m', 'd1');
        const sha = git(dep, 'rev-parse', 'HEAD');
        // An uninitialised submodule is an empty directory in the working tree.
        fs.mkdirSync(path.join(root, 'vendor', 'dep'), { recursive: true });
        git(root, 'update-index', '--add', '--cacheinfo', `160000,${sha},vendor/dep`);
        git(root, 'commit', '-q', '-m', 'gitlink');
        await indexProject();
        expect(getFreshness(root)).toEqual({ state: 'UNKNOWN', detail: 'the repository tracks submodule gitlinks; their contents are not proven fresh' });
        git(root, 'rm', '-q', '--cached', 'vendor/dep');
        git(root, 'commit', '-q', '-m', 'drop gitlink');
        await syncProject();
        expect(getFreshness(root).state).toBe('FRESH');
      } finally {
        try { fs.rmSync(dep, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); } catch { /* Windows may hold handles briefly */ }
      }
    });
  });

  describe('fails closed on index metadata it cannot trust', () => {
    beforeEach(() => {
      git(root, 'init', '-q');
      write('a.ts', source('rootA'));
      embeddedRepo('sub', 'subV1');
    });

    it.each([
      ['missing (an index written before embedded repositories were recorded)', undefined],
      ['malformed', { 'sub/': 'not-a-commit' }],
      ['escaping the project', { '../sub/': '' }],
    ])('%s embedded commits fall back to the full scan', async (_label, repos) => {
      await indexProject();
      setIndexedRepos(repos);
      commitEmbedded('sub', 'subV2');
      expect((await inspect('sub/s.ts')).modified).toEqual(['sub/s.ts']);
      // An ordinary sync records them again.
      await syncProject();
      expect((await inspect('sub/s.ts')).pending).toBe(0);
    });

    it('a removed, moved or newly added embedded repository is not CURRENT', async () => {
      await indexProject();
      fs.renameSync(path.join(root, 'sub'), path.join(root, 'moved'));
      embeddedRepo('late', 'lateV1');
      const cg = await AfyxGraph.open(root);
      try {
        const changes = cg.getChangedFiles();
        expect(changes.removed).toEqual(['sub/s.ts']);
        expect(changes.added.sort()).toEqual(['late/s.ts', 'moved/s.ts']);
      } finally { cg.close(); }
    });
  });
});
