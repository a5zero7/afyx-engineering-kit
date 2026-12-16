import { Worker } from 'worker_threads';
import * as path from 'path';
import { ansiColorsEnabled } from './color';
import { getGlyphs, type Glyphs } from './glyphs';
import type { ShimmerMainMessage, ShimmerWorkerMessage } from './types';

const PHASE_LABELS: Readonly<Record<string, string>> = {
  scanning: 'Scanning files',
  parsing: 'Parsing code',
  storing: 'Storing data',
  resolving: 'Resolving refs',
  linking: 'Linking dynamic dispatch',
  finalizing: 'Finalizing index',
};

const STOP_TIMEOUT_MS = 2_000;

export interface IndexProgress {
  phase: string;
  current: number;
  total: number;
}

/** How the run that owned the progress line ended. */
export type ProgressOutcome = 'completed' | 'failed' | 'cancelled';

export interface ShimmerProgress {
  onProgress: (progress: IndexProgress) => void;
  /** Ends the display. Anything but `completed` marks the current stage as unfinished. */
  stop: (outcome?: ProgressOutcome) => Promise<void>;
}

const DEFAULT_COLUMNS = 80;

class PhaseJournal {
  private phase = '';
  private label = '';
  private percent = -1;
  private count = 0;
  private total = 0;

  constructor(
    private readonly glyphs: Glyphs,
    private readonly color: boolean,
  ) {}

  update(progress: IndexProgress): ShimmerWorkerMessage {
    if (this.phase && this.phase !== progress.phase) this.flush();
    this.phase = progress.phase;
    this.label = PHASE_LABELS[progress.phase] ?? progress.phase;
    this.percent = progress.total > 0
      // Rounding up would show 100% while work remains.
      ? Math.min(100, Math.floor((progress.current / progress.total) * 100))
      : -1;
    this.total = Math.max(0, progress.total);
    this.count = Math.max(0, progress.current);
    return {
      type: 'update',
      phase: this.phase,
      phaseName: this.label,
      percent: this.percent,
      count: this.count,
      total: this.total,
      columns: process.stdout.columns || DEFAULT_COLUMNS,
    };
  }

  flush(outcome: ProgressOutcome = 'completed'): void {
    if (!this.label) return;
    const tone = this.color ? (outcome === 'completed' ? '\x1b[32m' : outcome === 'failed' ? '\x1b[31m' : '\x1b[33m') : '';
    const reset = this.color ? '\x1b[0m' : '';
    const mark = outcome === 'completed' ? this.glyphs.ok : outcome === 'failed' ? this.glyphs.err : this.glyphs.warn;
    const units = this.total > 0
      ? `${this.count.toLocaleString()}/${this.total.toLocaleString()}`
      : this.count > 0 ? `${this.count.toLocaleString()} found` : '';
    const words = outcome === 'completed' ? [units || 'done'] : [outcome, units];
    const detail = ` ${this.glyphs.dash} ${words.filter(Boolean).join(' at ')}`;
    process.stdout.write(
      `\r\x1b[K${tone}${mark}${reset} ${this.label}${detail}\n`,
    );
    this.label = '';
    this.percent = -1;
    this.count = 0;
    this.total = 0;
  }
}

class AnimationWorker {
  private closed = false;
  private stopRequested = false;
  private readonly completion: Promise<void>;
  private finish!: () => void;
  private timer: NodeJS.Timeout | undefined;

  constructor(private readonly worker: Worker) {
    this.completion = new Promise<void>((resolve) => {
      this.finish = resolve;
    });
    worker.on('message', (message: ShimmerMainMessage) => {
      if (message.type === 'stopped') void this.terminate();
    });
    worker.on('error', () => void this.terminate());
    worker.on('exit', () => this.settle());
  }

  send(message: ShimmerWorkerMessage): void {
    if (!this.closed && !this.stopRequested) this.worker.postMessage(message);
  }

  stop(): Promise<void> {
    if (this.closed || this.stopRequested) return this.completion;
    this.stopRequested = true;
    this.timer = setTimeout(() => void this.terminate(), STOP_TIMEOUT_MS);
    try {
      this.worker.postMessage({ type: 'stop' } satisfies ShimmerWorkerMessage);
    } catch {
      void this.terminate();
    }
    return this.completion;
  }

  private async terminate(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    try {
      await this.worker.terminate();
    } finally {
      this.settle();
    }
  }

  private settle(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    this.closed = true;
    this.finish();
  }
}

function createInteractiveProgress(): ShimmerProgress {
  const color = ansiColorsEnabled();
  const journal = new PhaseJournal(getGlyphs(), color);
  const animation = new AnimationWorker(new Worker(path.join(__dirname, 'shimmer-worker.js'), {
    workerData: { startTime: Date.now(), colors: color, reducedMotion: process.env.AFYX_GRAPH_REDUCED_MOTION === '1' },
  }));
  let stopResult: Promise<void> | undefined;

  return {
    onProgress(progress) {
      animation.send(journal.update(progress));
    },
    stop(outcome) {
      stopResult ??= animation.stop().then(() => journal.flush(outcome));
      return stopResult;
    },
  };
}

function createPlainProgress(): ShimmerProgress {
  let previousPhase = '';
  let stopped = false;
  return {
    onProgress(progress) {
      if (progress.phase === previousPhase) return;
      previousPhase = progress.phase;
      process.stdout.write(`${PHASE_LABELS[progress.phase] ?? progress.phase}...\n`);
    },
    async stop(outcome = 'completed') {
      if (stopped) return;
      stopped = true;
      if (outcome !== 'completed' && previousPhase) {
        process.stdout.write(`${PHASE_LABELS[previousPhase] ?? previousPhase} ${outcome}\n`);
      }
    },
  };
}

export function createShimmerProgress(): ShimmerProgress {
  // A dumb terminal cannot clear a line, so it gets the same output as a pipe.
  return process.stdout.isTTY === true && process.env.TERM !== 'dumb' ? createInteractiveProgress() : createPlainProgress();
}
