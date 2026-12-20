/**
 * Git metadata of embedded repositories in watcher scope (AEO-02).
 *
 * A workspace that holds an embedded repository saw every git command inside
 * it as a watcher event under `<repo>/.git/`. Git's `index.lock` is created and
 * removed again, so the watcher took the vanished path for a removed directory
 * and scheduled a full reconcile; that reconcile's own git calls recreated the
 * lock, and one `git status` kept the watcher syncing for as long as it ran.
 */

import { describe, it, expect, afterEach, vi } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { EventEmitter } from 'events';
import { FileWatcher, __emitWatchEventForTests } from '../src/sync/watcher';
import { setFsWatchImplForTests, supportsRecursiveWatch } from '../src/sync/fs-watch-adapter';
import { classify, shouldIgnoreDir } from '../src/sync/watcher-scope';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(condition: () => boolean, timeoutMs = 3000): Promise<void> {
  const started = Date.now();
  while (!condition()) {
    if (Date.now() - started > timeoutMs) throw new Error('waitFor timed out');
    await sleep(15);
  }
}

describe('embedded repository git metadata in watcher scope', () => {
  let dir = '';

  afterEach(() => {
    setFsWatchImplForTests(null);
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
    dir = '';
  });

  const workspace = (withEmbeddedGit: boolean): string => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'afyx-graph-embedded-git-'));
    fs.mkdirSync(path.join(dir, 'sub', 'src'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'sub', 'src', 'a.ts'), 'export const a = 1;\n');
    if (withEmbeddedGit) fs.mkdirSync(path.join(dir, 'sub', '.git'));
    return dir;
  };

  it('ignores everything inside any .git but keeps the embedded .git entry and source visible', () => {
    const root = workspace(true);
    expect(classify('.git/index.lock', null, root).kind).toBe('always-ignored');
    expect(classify('.git', null, root).kind).toBe('always-ignored');
    expect(classify('.git/info/exclude', null, root).kind).toBe('scope-refresh');
    expect(classify('sub/.git/index.lock', null, root).kind).toBe('always-ignored');
    expect(classify('sub/.git/objects/ab/cdef', null, root).kind).toBe('always-ignored');
    expect(classify('.git/FETCH_HEAD', null, root).kind).toBe('always-ignored');
    expect(classify('sub/.git/FETCH_HEAD', null, root).kind).toBe('always-ignored');
    // Scope-defining git metadata of the root or an embedded repository rebuilds scope.
    expect(classify('a/b/.git/info/exclude', null, root).kind).toBe('scope-refresh');
    expect(classify('sub/.git/config', null, root).kind).toBe('scope-refresh');
    expect(classify('.git/config', null, root).kind).toBe('scope-refresh');
    expect(classify('sub/.git/config.lock', null, root).kind).toBe('always-ignored');
    expect(classify('sub/.git/info/exclude.bak', null, root).kind).toBe('always-ignored');
    expect(classify('sub/.git', null, root).kind).toBe('non-source');
    expect(classify('sub/src/a.ts', null, root).kind).toBe('source-change');
    expect(classify('.github/workflows/check.ts', null, root).kind).toBe('source-change');

    expect(shouldIgnoreDir('.git', null)).toBe(true);
    expect(shouldIgnoreDir('sub/.git', null)).toBe(true);
    expect(shouldIgnoreDir('sub/.git/objects', null)).toBe(true);
    expect(shouldIgnoreDir('sub', null)).toBe(false);
    expect(shouldIgnoreDir('.github', null)).toBe(false);
  });

  it('a vanished lock inside an embedded .git never schedules a sync', async () => {
    const root = workspace(true);
    const syncFn = vi.fn().mockResolvedValue({ filesChanged: 0, durationMs: 1 });
    const watcher = new FileWatcher(root, syncFn, { inertForTests: true, debounceMs: 50 });
    watcher.start();
    try {
      // Neither path exists on disk, exactly as after git removed its lock.
      expect(__emitWatchEventForTests(root, 'sub/.git/index.lock')).toBe(true);
      __emitWatchEventForTests(root, 'sub/.git/ORIG_HEAD.lock');
      await sleep(600);
      expect(syncFn).not.toHaveBeenCalled();
    } finally {
      watcher.stop();
    }
  });

  it('removing an embedded repository .git still reconciles the whole tree', async () => {
    const root = workspace(false);
    const syncFn = vi.fn().mockResolvedValue({ filesChanged: 0, durationMs: 1 });
    const watcher = new FileWatcher(root, syncFn, { inertForTests: true, debounceMs: 50 });
    watcher.start();
    try {
      __emitWatchEventForTests(root, 'sub/.git');
      await waitFor(() => syncFn.mock.calls.length === 1);
      expect(syncFn).toHaveBeenCalledWith(undefined);
    } finally {
      watcher.stop();
    }
  });

  it.skipIf(!supportsRecursiveWatch())('an overflowed recursive watcher (no filename) reconciles the whole tree', async () => {
    const root = workspace(true);
    let listener: ((event: string, filename: string | null) => void) | undefined;
    setFsWatchImplForTests(((_root: string, _options: unknown, cb: typeof listener) => {
      listener = cb;
      return Object.assign(new EventEmitter(), { close() {} });
    }) as unknown as typeof fs.watch);
    const syncFn = vi.fn().mockResolvedValue({ filesChanged: 0, durationMs: 1 });
    const watcher = new FileWatcher(root, syncFn, { debounceMs: 50 });
    watcher.start();
    try {
      expect(listener).toBeDefined();
      // A large delete overflows the OS buffer: dropped events arrive as one event without a path.
      listener!('change', null);
      await waitFor(() => syncFn.mock.calls.length === 1);
      expect(syncFn).toHaveBeenCalledWith(undefined);
    } finally {
      watcher.stop();
    }
  });
});
