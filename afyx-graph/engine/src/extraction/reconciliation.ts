import type { FileRecord } from '../types';

export interface SourceStat {
  size: number;
  mtimeMs: number;
  /** Change time. Every write moves it and, unlike the modification time, tools cannot set it back. */
  ctimeMs: number;
}

/**
 * Whether a file can be taken as unchanged without reading it. Archives and
 * copy tools restore modification times, so equal size and time are not enough:
 * a file whose change time is later than its index record has to be hashed.
 */
export function isUnchangedByStat(stat: SourceStat, record: Pick<FileRecord, 'size' | 'modifiedAt' | 'indexedAt'>): boolean {
  return stat.size === record.size
    && Math.floor(stat.mtimeMs) === Math.floor(record.modifiedAt)
    && Math.floor(stat.ctimeMs) <= record.indexedAt;
}

export interface ReconciliationIO {
  exists(filePath: string): boolean;
  stat(filePath: string): SourceStat;
  read(filePath: string): string;
}

export interface ReconciliationInput {
  currentFiles: readonly string[];
  trackedFiles: readonly FileRecord[];
  filesChecked: number;
  io: ReconciliationIO;
  hash(content: string): string;
  onRemove(file: FileRecord): void;
  /**
   * Same size and hash, other times (a copied or checked-out project). `stat` was
   * read before the content, so a write in between is still seen next time.
   */
  onTimeChanged?(filePath: string, stat: SourceStat): void;
  onReadFailure?(filePath: string, operation: 'stat' | 'read', error: unknown): void;
  yieldEvery?: number;
  yieldControl?(): Promise<void>;
}

export interface ReconciliationResult {
  filesChecked: number;
  filesAdded: number;
  filesModified: number;
  filesRemoved: number;
  filesToIndex: string[];
  changedFilePaths: string[];
  failedFilePaths: string[];
}

/**
 * Reconcile filesystem evidence with persisted extraction file records.
 *
 * Git and watcher events may narrow `currentFiles`, but neither decides the
 * result. The filesystem plus stored hash remains authoritative. Persistence
 * effects for removals stay behind `onRemove`, keeping this module independent
 * from the frozen database and Resolution implementations.
 */
export async function reconcileSources(input: ReconciliationInput): Promise<ReconciliationResult> {
  const currentSet = new Set(input.currentFiles);
  const trackedMap = new Map(input.trackedFiles.map((file) => [file.path, file]));
  const filesToIndex: string[] = [];
  const changedFilePaths: string[] = [];
  const failedFilePaths: string[] = [];
  let filesAdded = 0;
  let filesModified = 0;
  let filesRemoved = 0;
  let checks = 0;

  const maybeYield = async () => {
    checks++;
    if (input.yieldEvery && checks % input.yieldEvery === 0) {
      await input.yieldControl?.();
    }
  };

  for (const tracked of input.trackedFiles) {
    if (!currentSet.has(tracked.path)) {
      input.onRemove(tracked);
      filesRemoved++;
    }
    await maybeYield();
  }

  for (const filePath of input.currentFiles) {
    await maybeYield();
    const tracked = trackedMap.get(filePath);
    let stat: SourceStat | undefined;

    if (tracked) {
      try {
        stat = input.io.stat(filePath);
        if (isUnchangedByStat(stat, tracked)) continue;
      } catch (error) {
        if ((error as NodeJS.ErrnoException)?.code === 'ENOENT' || !input.io.exists(filePath)) {
          input.onRemove(tracked);
          filesRemoved++;
          continue;
        }
        input.onReadFailure?.(filePath, 'stat', error);
        failedFilePaths.push(filePath);
        continue;
      }
    }

    let content: string;
    try {
      content = input.io.read(filePath);
    } catch (error) {
      if (tracked && ((error as NodeJS.ErrnoException)?.code === 'ENOENT' || !input.io.exists(filePath))) {
        input.onRemove(tracked);
        filesRemoved++;
        continue;
      }
      input.onReadFailure?.(filePath, 'read', error);
      failedFilePaths.push(filePath);
      continue;
    }

    if (!tracked) {
      filesToIndex.push(filePath);
      changedFilePaths.push(filePath);
      filesAdded++;
    } else if (tracked.contentHash !== input.hash(content)) {
      filesToIndex.push(filePath);
      changedFilePaths.push(filePath);
      filesModified++;
    } else if (stat?.size === tracked.size) {
      input.onTimeChanged?.(filePath, stat);
    }
  }

  return {
    filesChecked: input.filesChecked,
    filesAdded,
    filesModified,
    filesRemoved,
    filesToIndex,
    changedFilePaths,
    failedFilePaths,
  };
}

/** Definition names whose per-file presence changed during a sync. */
export function definitionDelta(before: ReadonlySet<string>, after: ReadonlySet<string>): string[] {
  const names = new Set<string>();
  const nameOf = (pair: string) => pair.slice(pair.indexOf('\0') + 1);
  for (const pair of before) if (!after.has(pair)) names.add(nameOf(pair));
  for (const pair of after) if (!before.has(pair)) names.add(nameOf(pair));
  return [...names];
}
