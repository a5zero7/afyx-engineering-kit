/**
 * The git questions a reconcile asks about a repository.
 *
 * Change detection, the file scan, the scope matcher and the freshness record
 * all work from the same few listings. Each answer costs a process (60-120 ms
 * on Windows), so asking one after another, some of them three times, took most
 * of a session's first tool call. {@link withGitReads} asks each question at
 * most once per evaluation; {@link readGitTogether} asks the ones a full
 * reconcile or a change check needs at the same time.
 */

import * as fs from 'fs';
import * as path from 'path';
import { execFile, execFileSync } from 'child_process';

interface GitQuestion {
  readonly args: readonly string[];
  readonly timeout: number;
  /** Git answers it without a repository too. */
  readonly anywhere?: true;
}

/** Read-only, and no answer depends on another. */
export const GIT = {
  head: { args: ['rev-parse', 'HEAD'], timeout: 5_000 },
  /** The top directory, then the way down from it: an empty line there. */
  topLevel: { args: ['rev-parse', '--show-toplevel', '--show-prefix'], timeout: 5_000 },
  /** Exits 1 when unset, which reads as a failure like any other. */
  excludesFile: { args: ['config', '--get', 'core.excludesFile'], timeout: 5_000, anywhere: true },
  status: { args: ['status', '--porcelain', '--no-renames', '-z', '-uall'], timeout: 10_000 },
  tracked: { args: ['ls-files', '-z', '-s'], timeout: 30_000 },
  /** What `status` calls untracked, named from the directory asked about. Walks the tree again, as does the next. */
  untracked: { args: ['ls-files', '-z', '-o', '--exclude-standard'], timeout: 30_000 },
  ignoredDirs: { args: ['ls-files', '-z', '-o', '-i', '--exclude-standard', '--directory'], timeout: 60_000 },
} as const satisfies Record<string, GitQuestion>;

/** Just under the longest string V8 can hold; a listing that large is read rather than refused. */
const MAX_OUTPUT_BYTES = 512 * 1024 * 1024 - 1024;

/** Answers by repository and question. A question git failed holds its error. */
export type GitReads = Map<string, string | Error>;

let current: GitReads | null = null;

function readKey(repoDir: string, question: GitQuestion): string {
  return [path.resolve(repoDir), ...question.args].join('\0');
}

function execOptions(repoDir: string, question: GitQuestion) {
  return { cwd: repoDir, encoding: 'utf-8' as const, timeout: question.timeout, maxBuffer: MAX_OUTPUT_BYTES, windowsHide: true };
}

/**
 * Run `fn` with every git question in it asked at most once, starting from the
 * answers in `reads`. `fn` must be synchronous: nothing else can run while the
 * answers are shared, and a long-lived process sees a later change on its next
 * evaluation.
 */
export function withGitReads<T>(fn: () => T, reads: GitReads = current ?? new Map()): T {
  const outer = current;
  current = reads;
  try { return fn(); } finally { current = outer; }
}

/**
 * Whether git could find a repository from `dir`: a `.git` there or above, by
 * the name given or the physical one, or one named by the environment. Asking
 * git itself costs a process, which a synchronous caller waits for.
 */
function hasRepository(dir: string): boolean {
  if (process.env.GIT_DIR !== undefined) return true;
  let physical = dir;
  try { physical = fs.realpathSync(dir); } catch { /* git fails on a missing directory */ }
  for (const start of new Set([path.resolve(dir), physical])) {
    for (let at = start; ; at = path.dirname(at)) {
      if (fs.existsSync(path.join(at, '.git'))) return true;
      if (path.dirname(at) === at) break;
    }
  }
  return false;
}

/** stdout of one git question about `repoDir`. Throws when git fails, or has no repository to ask about. */
export function gitRead(repoDir: string, question: GitQuestion): string {
  const key = readKey(repoDir, question);
  let answer = current?.get(key);
  if (answer === undefined) {
    try {
      if (!question.anywhere && !hasRepository(repoDir)) throw new Error(`no git repository at ${repoDir}`);
      answer = execFileSync('git', question.args, { ...execOptions(repoDir, question), stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (error) {
      answer = error instanceof Error ? error : new Error(String(error));
    }
    current?.set(key, answer);
  }
  if (typeof answer !== 'string') throw answer;
  return answer;
}

/** stdout of a question git has already answered in this evaluation; null otherwise. */
export function gitAnswered(repoDir: string, question: GitQuestion): string | null {
  const answer = current?.get(readKey(repoDir, question));
  return typeof answer === 'string' ? answer : null;
}

/**
 * Ask what a full reconcile of `repoDir` needs, all at the same time. Never
 * rejects: a failed question fails again, without a new process, where it is
 * asked. The answers describe the moment they were read, so a caller watching
 * the tree must be watching before it calls this.
 */
export async function readGitTogether(repoDir: string): Promise<GitReads> {
  const reads: GitReads = new Map();
  const questions: GitQuestion[] = [GIT.excludesFile];
  if (hasRepository(repoDir)) questions.push(GIT.head, GIT.topLevel, GIT.status, GIT.tracked);
  // Below the top of a repository, `status` cannot stand in for it.
  if (questions.length > 1 && !fs.existsSync(path.join(repoDir, '.git'))) questions.push(GIT.untracked);
  await Promise.all(questions.map((question) => new Promise<void>((resolve) => {
    execFile('git', question.args, execOptions(repoDir, question), (error, stdout) => {
      reads.set(readKey(repoDir, question), error ?? stdout);
      resolve();
    });
  })));
  return reads;
}
