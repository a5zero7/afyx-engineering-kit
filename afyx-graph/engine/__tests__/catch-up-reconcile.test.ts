/**
 * The reconcile a session runs before its first answer. It always checks every
 * file; these tests pin what it may leave out to be quick (asking git twice,
 * folding an empty WAL, detecting frameworks nobody uses) and what it may not.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as cp from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { AfyxGraph } from '../src';
import { WalCheckpointValve } from '../src/db/wal-valve';
import { scanDirectory } from '../src/extraction';
import { readGitTogether, withGitReads } from '../src/extraction/git-reads';
import { getFreshness } from '../src/freshness';
import { detectFrameworks } from '../src/resolution/frameworks';
import { FileWatcher } from '../src/sync/watcher';
import { setFsWatchImplForTests } from '../src/sync/fs-watch-adapter';

vi.mock('child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('child_process')>();
  return { ...actual, execFileSync: vi.fn(actual.execFileSync), execFile: vi.fn(actual.execFile), spawnSync: vi.fn(actual.spawnSync) };
});
vi.mock('../src/resolution/frameworks', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/resolution/frameworks')>();
  return { ...actual, detectFrameworks: vi.fn(actual.detectFrameworks) };
});

const linkType = process.platform === 'win32' ? 'junction' : 'dir';

describe('catch-up reconcile', () => {
  let base: string;
  let root: string;
  let cg: AfyxGraph | null;
  let realExecFile: typeof cp.execFile;

  const git = (cwd: string, ...args: string[]) => cp.execFileSync('git', [
    '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'core.autocrlf=false', '-c', 'protocol.file.allow=always', ...args,
  ], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const write = (name: string, symbol: string) => {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), `export function ${symbol}() { return 1; }\n`);
  };
  const finds = (name: string) => cg!.searchNodes(name).some(({ node }) => node.name === name);
  const index = async () => {
    cg = AfyxGraph.initSync(root);
    expect((await cg.indexAll()).success).toBe(true);
  };
  /** The git questions asked while `run` ran, as `cwd> arguments`. */
  const gitQuestions = async (run: () => unknown) => {
    const calls = [vi.mocked(cp.execFile), vi.mocked(cp.execFileSync), vi.mocked(cp.spawnSync)];
    for (const call of calls) call.mockClear();
    await run();
    return calls.flatMap((call) => call.mock.calls as unknown[][])
      .filter(([command]) => command === 'git')
      .map(([, args, options]) => `${path.relative(root, String((options as cp.ExecFileOptions).cwd))}> ${(args as string[]).join(' ')}`);
  };
  /** Run `change` once git has answered everything the next sync starts from. */
  const afterGitAnswers = (change: () => void) => {
    let open = 0;
    vi.mocked(cp.execFile).mockImplementation(((file: string, args: string[], options: cp.ExecFileOptions, done: (...result: unknown[]) => void) => {
      open++;
      return (realExecFile as unknown as (...call: unknown[]) => cp.ChildProcess)(file, args, options, (...result: unknown[]) => {
        if (--open === 0) change();
        done(...result);
      });
    }) as unknown as typeof cp.execFile);
  };

  beforeEach(async () => {
    realExecFile = (await vi.importActual<typeof import('child_process')>('child_process')).execFile;
    base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'afyx-catch-up-')));
    root = path.join(base, 'project');
    cg = null;
    fs.mkdirSync(root);
    git(root, 'init', '-q');
    fs.writeFileSync(path.join(root, '.gitignore'), '.afyx-graph/\nbuilt/\n');
    write('src/a.ts', 'alpha');
    write('src/b.ts', 'beta');
    git(root, 'add', '-A');
    git(root, 'commit', '-qm', 'start');
  });
  afterEach(() => {
    cg?.close();
    setFsWatchImplForTests(null);
    vi.restoreAllMocks();
    vi.mocked(cp.execFile).mockImplementation(realExecFile);
    fs.rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });

  describe('what git is asked', () => {
    it('is asked once each when nothing changed, whether or not the tree is clean', async () => {
      await index();
      for (const change of [() => {}, () => write('src/a.ts', 'dirty'), () => write('src/new.ts', 'untracked')]) {
        change();
        await cg!.sync();
        const filesChecked = scanDirectory(root).length;
        const questions = await gitQuestions(async () => {
          expect(await cg!.sync()).toMatchObject({ filesChecked, filesAdded: 0, filesModified: 0, filesRemoved: 0 });
        });
        expect(new Set(questions).size).toBe(questions.length);
        expect(questions).toHaveLength(5);
      }
    });

    it('is asked no more of a repository opened under another name', async () => {
      await index();
      cg!.close();
      const link = path.join(base, 'linked');
      fs.symlinkSync(root, link, linkType);
      const names = [link];
      // An editor may give the drive letter in the other case than git does.
      if (process.platform === 'win32') names.push(root.replace(/^[a-z]/i, (drive) => (drive === drive.toLowerCase() ? drive.toUpperCase() : drive.toLowerCase())));
      for (const name of names) {
        cg = await AfyxGraph.open(name);
        await cg.sync();
        expect(await gitQuestions(() => cg!.sync())).toHaveLength(5);
        cg.close();
      }
      cg = null;
    });

    it('settles freshness and pending changes too, without another question', async () => {
      await index();
      for (const expected of [
        { state: 'FRESH', added: [], modified: [] },
        { state: 'FRESH', added: ['src/new.ts'], modified: [] },
        { state: 'STALE', added: ['src/new.ts'], modified: ['src/a.ts'] },
      ]) {
        for (const file of [...expected.added, ...expected.modified]) write(file, 'changed');
        const reads = await readGitTogether(root);
        const questions = await gitQuestions(() => withGitReads(() => {
          expect(getFreshness(root).state).toBe(expected.state);
          expect(cg!.getChangedFiles()).toEqual({ added: expected.added, modified: expected.modified, removed: [] });
        }, reads));
        expect(questions).toEqual([]);
      }
    });

    it('is asked again after a file was read, so the closing records describe the index', async () => {
      await index();
      const original = fs.readFileSync(path.join(root, 'src/b.ts'));
      afterGitAnswers(() => write('src/b.ts', 'editedAfterGitAnswered'));
      expect(await cg!.sync()).toMatchObject({ filesModified: 1 });
      expect(finds('editedAfterGitAnswered')).toBe(true);

      // Back to the committed content: git calls the tree clean, the index is not at that content.
      vi.mocked(cp.execFile).mockImplementation(realExecFile);
      fs.writeFileSync(path.join(root, 'src/b.ts'), original);
      expect(cg!.getChangedFiles().modified).toEqual(['src/b.ts']);
      expect(getFreshness(root).state).not.toBe('FRESH');
    });

    it('is asked again after a file was removed', async () => {
      await index();
      afterGitAnswers(() => fs.rmSync(path.join(root, 'src/b.ts')));
      expect(await cg!.sync()).toMatchObject({ filesRemoved: 1 });
      vi.mocked(cp.execFile).mockImplementation(realExecFile);
      write('src/b.ts', 'beta');
      expect(cg!.getChangedFiles().added.concat(cg!.getChangedFiles().modified)).toEqual(['src/b.ts']);
    });

    it('has no part in finding an edit that kept size and modification time', async () => {
      const file = path.join(root, 'src/a.ts');
      const wholeSecond = new Date('2026-01-02T03:04:05Z'); // restored without rounding
      fs.utimesSync(file, wholeSecond, wholeSecond);
      await index();
      await new Promise((resolve) => setTimeout(resolve, 20));
      write('src/a.ts', 'gamma');
      fs.utimesSync(file, wholeSecond, wholeSecond);
      expect(await cg!.sync()).toMatchObject({ filesModified: 1 });
      expect(finds('gamma')).toBe(true);
    });

    it('answers for a project below the top of the repository', async () => {
      const top = root;
      root = path.join(top, 'src');
      write('sub/new file.ts', 'untracked');
      write('../outside.ts', 'outside');
      expect(scanDirectory(root).sort()).toEqual(['a.ts', 'b.ts', 'sub/new file.ts']);
      await index();
      write('a.ts', 'changed');
      write('sub/other.ts', 'second');
      expect(await cg!.sync()).toMatchObject({ filesChecked: 4, filesAdded: 1, filesModified: 1, filesRemoved: 0 });
      root = top;
    });

    it('names every untracked file, whatever its name, and no ignored one', () => {
      const names = ['plain.ts', 'with space.ts', 'ünï.ts', 'deep/er/x.ts', '[id]/page.ts', '#hash.ts', '!bang.ts', process.platform === 'win32' ? "quo'te.ts" : 'quo"te.ts'];
      for (const name of [...names, 'built/no.ts', 'deep/built/no.ts']) write(name, 'fresh');
      git(root, 'add', '-N', 'plain.ts'); // announced, not added: git lists it as tracked
      expect(scanDirectory(root).sort()).toEqual([...names, 'src/a.ts', 'src/b.ts'].sort());
    });

    it('falls back to the file walk without a repository', async () => {
      fs.rmSync(path.join(root, '.git'), { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
      await index();
      write('src/a.ts', 'walked');
      fs.rmSync(path.join(root, 'src/b.ts'));
      write('src/c.ts', 'created');
      expect(await cg!.sync()).toMatchObject({ filesAdded: 1, filesModified: 1, filesRemoved: 1 });
      // A repository has nothing to say here; only the user's own excludes apply.
      const questions = await gitQuestions(async () => {
        await cg!.sync();
        cg!.getChangedFiles();
        new FileWatcher(root, async () => ({ filesChanged: 0, durationMs: 0 }), { inertForTests: true }).start();
      });
      expect(new Set(questions)).toEqual(new Set(['> config --get core.excludesFile']));
    });

    it('is not used where a repository above ignores the whole project', async () => {
      write('built/inner/x.ts', 'inner');
      root = path.join(root, 'built/inner');
      expect(scanDirectory(root)).toEqual(['x.ts']);
      await index();
      expect(await cg!.sync()).toMatchObject({ filesChecked: 1, filesRemoved: 0 });
    });

    it('is asked through a link to a folder of a repository', async () => {
      write('pkg/inner/x.ts', 'inner');
      fs.appendFileSync(path.join(root, '.gitignore'), 'skipped.ts\n');
      write('pkg/inner/skipped.ts', 'skipped');
      const link = path.join(base, 'linked');
      fs.symlinkSync(path.join(root, 'pkg/inner'), link, linkType);
      expect(scanDirectory(link)).toEqual(['x.ts']);
    });
  });

  it('gives a submodule with an untracked file the same verdict from either git status', async () => {
    const dep = path.join(base, 'dep');
    fs.mkdirSync(dep);
    git(dep, 'init', '-q');
    fs.writeFileSync(path.join(dep, 'lib.ts'), 'export const lib = 1;\n');
    git(dep, 'add', '-A');
    git(dep, 'commit', '-qm', 'dep');
    git(root, 'submodule', '--quiet', 'add', dep, 'vendored');
    git(root, 'commit', '-qm', 'submodule');
    await index();
    await cg!.sync();
    fs.writeFileSync(path.join(root, 'vendored', 'untracked.ts'), 'export const extra = 1;\n');
    expect(getFreshness(root).state).toBe('UNKNOWN');
    const reads = await readGitTogether(root);
    expect(withGitReads(() => getFreshness(root), reads)).toEqual(getFreshness(root));
  });

  it.each(['git', 'the file walk'])('keeps one physical name per linked file and none from outside, listed by %s', (listing) => {
    fs.mkdirSync(path.join(base, 'elsewhere'));
    fs.writeFileSync(path.join(base, 'elsewhere', 'x.ts'), 'export const x = 1;\n');
    if (listing !== 'git') fs.rmSync(path.join(root, '.git'), { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    // Git follows a junction on Windows and lists a link as a file elsewhere.
    fs.symlinkSync(path.join(root, 'src'), path.join(root, 'alias'), linkType);
    fs.symlinkSync(path.join(base, 'elsewhere'), path.join(root, 'src', 'outside'), linkType);
    try { fs.symlinkSync(path.join(root, 'src/a.ts'), path.join(root, 'aaa.ts'), 'file'); } catch { /* needs a privilege on Windows */ }
    try { fs.symlinkSync(path.join(base, 'elsewhere/x.ts'), path.join(root, 'x.ts'), 'file'); } catch { /* same */ }
    expect(scanDirectory(root).sort()).toEqual(['src/a.ts', 'src/b.ts']);
  });

  describe('directories git ignores', () => {
    beforeEach(() => {
      fs.writeFileSync(path.join(root, '.gitignore'), '.afyx-graph/\n/logs/\n/\\[id\\]/\n');
      fs.mkdirSync(path.join(root, 'pkg'));
      fs.writeFileSync(path.join(root, 'pkg/.gitignore'), 'gen/\n');
      for (const name of ['logs/run.ts', '[id]/tmp.ts', 'pkg/gen/out.ts']) write(name, 'ignored');
      for (const name of ['src/logs/kept.ts', 'i/kept.ts', 'gen/kept.ts', 'pkg/logs/kept.ts']) write(name, 'kept');
    });

    it('hide only themselves, not others of the same name', async () => {
      const kept = ['gen/kept.ts', 'i/kept.ts', 'pkg/logs/kept.ts', 'src/a.ts', 'src/b.ts', 'src/logs/kept.ts'];
      expect(scanDirectory(root).sort()).toEqual(kept);
      git(root, 'add', '-A');
      expect(scanDirectory(root).sort()).toEqual(kept);

      await index();
      for (const name of kept) write(name, 'edited');
      expect(cg!.getChangedFiles().modified.sort()).toEqual(kept);
      expect(await cg!.sync({ paths: [...kept, 'logs/run.ts', '[id]/tmp.ts', 'pkg/gen/out.ts'] })).toMatchObject({ filesModified: kept.length, filesAdded: 0, filesRemoved: 0 });
    });

    it('and files a nested rule covers stay out when they appear later', async () => {
      fs.writeFileSync(path.join(root, 'pkg/.gitignore'), 'gen/\nlater/\n*.gen.ts\n');
      fs.writeFileSync(path.join(root, 'afyx-graph.json'), '{"include":["pkg/wanted.gen.ts"],"includeIgnored":["nested/"]}');
      // A repository inside this one keeps its own rules, also where this one ignores it.
      fs.appendFileSync(path.join(root, '.gitignore'), 'nested/\n');
      write('nested/first.ts', 'first');
      git(path.join(root, 'nested'), 'init', '-q');
      fs.writeFileSync(path.join(root, 'nested/.gitignore'), 'private.ts\n');
      await index();
      await cg!.sync();
      const scope = (cg as any).orchestrator.currentScope();
      expect(scope.ignores('pkg/later/x.ts')).toBe(false); // git has not seen the directory yet

      const events = ['pkg/later/x.ts', 'pkg/y.gen.ts', 'pkg/wanted.gen.ts', 'pkg/new.ts', 'y.gen.ts', 'nested/private.ts', 'nested/open.ts'];
      for (const name of events) write(name, 'late');
      expect(await cg!.sync({ paths: events })).toMatchObject({ filesChecked: events.length, filesAdded: 4 });
      const indexed = events.filter((name) => (cg as any).queries.getFileByPath(name));
      expect(indexed).toEqual(['pkg/wanted.gen.ts', 'pkg/new.ts', 'y.gen.ts', 'nested/open.ts']);
      expect(await cg!.sync()).toMatchObject({ filesAdded: 0, filesModified: 0, filesRemoved: 0 });
      expect(scope.ignores('pkg/later/z.ts')).toBe(true); // so the watcher drops the rest itself

      // One question about new files, and no second walk of the tree.
      const asked = async (file: string) => (await gitQuestions(async () => {
        write(file, 'again');
        await cg!.sync({ paths: [file] });
        (cg as any).orchestrator.currentScope().ignores('pkg/other.ts');
      })).filter((question) => /check-ignore|--directory/.test(question));
      await asked('pkg/new.ts');
      const always = await asked('pkg/new.ts'); // the search for repositories this one ignores
      expect(always.some((question) => question.includes('check-ignore'))).toBe(false);
      expect(await asked('pkg/z.gen.ts')).toEqual([...always, '> check-ignore -z --stdin']);
    });

    it('are asked for when an event depends on them, once', async () => {
      await index();
      await cg!.sync();
      const scope = (cg as any).orchestrator.currentScope();
      const questions = await gitQuestions(() => {
        expect(scope.ignores('src/a.ts')).toBe(false);
        expect(scope.ignores('pkg/gen/out.ts')).toBe(true);
        expect(scope.ignores('pkg/gen/')).toBe(true);
        expect(scope.ignores('logs/run.ts')).toBe(true);
        expect(scope.ignores('src/logs/kept.ts')).toBe(false);
      });
      expect(questions).toEqual(['> ls-files -z -o -i --exclude-standard --directory']);
    });
  });

  describe('the scope shared with the watcher', () => {
    const scope = () => (cg as any).orchestrator;

    it('is the one the last full reconcile used, and not one from before a scope change', async () => {
      await index();
      await cg!.sync();
      expect(scope().currentScope().ignores('built/x.ts')).toBe(true);
      expect(scope().currentScope().ignores('src/a.ts')).toBe(false);

      // The change arrives while a full reconcile already works from older answers.
      afterGitAnswers(() => {
        fs.writeFileSync(path.join(root, '.gitignore'), '.afyx-graph/\nbuilt/\nsrc/b.ts\n');
        scope().forgetScope();
      });
      await cg!.sync();
      expect(scope().currentScope()).toBeNull();

      vi.mocked(cp.execFile).mockImplementation(realExecFile);
      await cg!.sync();
      expect(scope().currentScope()).not.toBeNull();
    });

    it('costs the watcher no git call of its own where one recursive watch covers the project', async () => {
      await index();
      setFsWatchImplForTests((() => ({ on: () => undefined, close: () => undefined })) as any);
      const recursive = process.platform === 'win32' || process.platform === 'darwin';
      const questions = await gitQuestions(() => expect(cg!.watch({ debounceMs: 60_000 })).toBe(true));
      expect(questions.length === 0).toBe(recursive);
      cg!.unwatch();
    });

    it.runIf(process.platform === 'win32' || process.platform === 'darwin')('lets every event count until the indexer has a scope', () => {
      setFsWatchImplForTests((() => ({ on: () => undefined, close: () => undefined })) as any);
      let current: { ignores(path: string): boolean } | null = null;
      const forget = vi.fn(() => { current = null; });
      const watcher = new FileWatcher(root, async () => ({ filesChanged: 0, durationMs: 1 }), { debounceMs: 60_000 },
        { current: () => current as any, forget });
      expect(watcher.start()).toBe(true);
      expect(forget).toHaveBeenCalledTimes(1);

      watcher.ingestEventForTests('built/x.ts');
      expect(watcher.getPendingFiles().map((file) => file.path)).toEqual(['built/x.ts']);
      current = { ignores: (file) => file.startsWith('built/') };
      watcher.ingestEventForTests('built/y.ts');
      watcher.ingestEventForTests('src/a.ts');
      expect(watcher.getPendingFiles().map((file) => file.path)).toEqual(['built/x.ts', 'src/a.ts']);

      watcher.ingestEventForTests('.gitignore');
      expect(forget).toHaveBeenCalledTimes(2);
      watcher.stop();
    });

    it('drops an out-of-scope event that arrived before the scope was known', async () => {
      await index();
      write('built/x.ts', 'generated');
      expect(await cg!.sync({ paths: ['built/x.ts', 'src/a.ts'] })).toMatchObject({ filesChecked: 2, filesAdded: 0 });
      expect(finds('generated')).toBe(false);
    });
  });

  describe('work that only a change needs', () => {
    it('folds the WAL after a sync that stored something and leaves it alone otherwise', async () => {
      await index();
      const fold = vi.spyOn((cg as any).db, 'checkpointWalPassive');
      await cg!.sync();
      expect(fold).not.toHaveBeenCalled();
      write('src/a.ts', 'changed');
      await cg!.sync();
      expect(fold).toHaveBeenCalled();
    });

    it('detects frameworks when a reference needs them, from the project as it is then', async () => {
      await index();
      cg!.close();
      vi.mocked(detectFrameworks).mockClear();
      cg = await AfyxGraph.open(root);
      await cg.sync();
      expect(detectFrameworks).not.toHaveBeenCalled();

      fs.writeFileSync(path.join(root, 'package.json'), '{"dependencies":{"express":"^4.0.0"}}');
      write('src/a.ts', 'changed');
      await cg.sync();
      expect(cg.getDetectedFrameworks()).toContain('express');
      cg.getDetectedFrameworks();
      expect(vi.mocked(detectFrameworks).mock.calls.filter(([context]) => context === (cg as any).resolver.context)).toHaveLength(1);
    });
  });

  describe('the write lock', () => {
    const locked = () => fs.existsSync(path.join(root, '.afyx-graph', 'afyx-graph.lock'));

    it.each([
      ['a failed setup', () => vi.spyOn((cg as any).db, 'getJournalMode').mockImplementationOnce(() => { throw new Error('disk I/O error'); })],
      ['a failed teardown', () => vi.spyOn(WalCheckpointValve.prototype, 'drain').mockRejectedValueOnce(new Error('disk I/O error'))],
    ])('is released after %s, and the next run works', async (_name, fail) => {
      await index();
      const interval = (cg as any).db.getWalAutocheckpoint();
      for (const run of [() => cg!.sync(), () => cg!.indexAll()]) {
        fail();
        await expect(run()).rejects.toThrow('disk I/O error');
        expect(locked()).toBe(false);
        expect((cg as any).db.getWalAutocheckpoint()).toBe(interval);
        write('src/a.ts', `after${Date.now()}`);
        expect(await cg!.sync()).toMatchObject({ filesModified: 1 });
      }
    });
  });
});
