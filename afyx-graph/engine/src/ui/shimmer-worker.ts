import { writeSync } from 'fs';
import { parentPort, workerData } from 'worker_threads';
import { getRawWriteGlyphs, type Glyphs } from './glyphs';
import { layoutProgress, type ProgressFrame } from './progress-line';
import type { ShimmerWorkerMessage } from './types';

const FRAME_INTERVAL_MS = 80;
const REDUCED_MOTION_INTERVAL_MS = 1_000;
const ANIMATION_STEP_MS = 160;

interface WorkerOptions {
  startTime: number;
  colors?: boolean;
  reducedMotion?: boolean;
}

class TerminalPainter {
  private frame: ProgressFrame | undefined;
  private painted = '';

  constructor(
    private readonly glyphs: Glyphs,
    private readonly startedAt: number,
    private readonly colors: boolean,
    private readonly reducedMotion: boolean,
  ) {}

  update(message: Extract<ShimmerWorkerMessage, { type: 'update' }>): void {
    this.frame = { label: message.phaseName, percent: message.percent, count: message.count, total: message.total, columns: message.columns };
  }

  draw(): void {
    if (!this.frame) return;
    const elapsed = Date.now() - this.startedAt;
    const animationFrame = this.reducedMotion ? 0 : Math.floor(elapsed / ANIMATION_STEP_MS);
    const spinnerIndex = Math.floor(animationFrame / 3) % this.glyphs.spinner.length;
    const spinner = this.glyphs.spinner[spinnerIndex] ?? this.glyphs.spinner[0] ?? '.';
    const reset = this.colors ? '\x1b[0m' : '';
    const { label, bar, detail } = layoutProgress(this.frame, elapsed);
    const body = [
      `${this.accent(animationFrame)}${spinner}${reset} ${label}`,
      bar ? this.progressBar(animationFrame, bar.filled, bar.empty) : '',
      detail,
    ].filter(Boolean).join('  ');
    if (body === this.painted) return;
    this.painted = body;
    writeSync(1, `\r\x1b[K${body}`);
  }

  erase(): void {
    if (!this.frame) return;
    writeSync(1, '\r\x1b[K');
    this.frame = undefined;
    this.painted = '';
  }

  /** Pulses between the primary colour for light and for dark pages: work in progress, not a warning. */
  private accent(frame: number): string {
    if (!this.colors) return '';
    const pulse = (Math.sin(frame * 2 * Math.PI / 13) + 1) / 2;
    return `${this.rgb(12, 110, 137, 34, 211, 238, pulse)}\x1b[1m`;
  }

  private progressBar(frame: number, filled: number, empty: number): string {
    const dim = this.colors ? '\x1b[2m' : '';
    const reset = this.colors ? '\x1b[0m' : '';
    if (filled === 0) return `${dim}${this.glyphs.barEmpty.repeat(empty)}${reset}`;

    const shimmer = ((frame % 24) / 24) * (filled + 6) - 3;
    let result = '';
    for (let column = 0; column < filled; column += 1) {
      if (!this.colors || this.reducedMotion) {
        result += this.glyphs.barFilled;
        continue;
      }
      const intensity = Math.max(0, 1 - Math.abs(column - shimmer) / 3);
      result += `${this.rgb(12, 110, 137, 34, 211, 238, intensity)}\x1b[1m${this.glyphs.barFilled}`;
    }
    return `${result}${reset}${dim}${this.glyphs.barEmpty.repeat(empty)}${reset}`;
  }

  private rgb(
    redStart: number,
    greenStart: number,
    blueStart: number,
    redEnd: number,
    greenEnd: number,
    blueEnd: number,
    position: number,
  ): string {
    const blend = (start: number, end: number): number => Math.round(start + (end - start) * position);
    return `\x1b[38;2;${blend(redStart, redEnd)};${blend(greenStart, greenEnd)};${blend(blueStart, blueEnd)}m`;
  }
}

if (!parentPort) throw new Error('shimmer worker requires a parent message port');
const channel = parentPort;

const options = workerData as WorkerOptions;
const painter = new TerminalPainter(
  getRawWriteGlyphs(),
  options.startTime,
  options.colors !== false,
  options.reducedMotion === true,
);
let stopped = false;
const ticker = setInterval(() => painter.draw(), options.reducedMotion ? REDUCED_MOTION_INTERVAL_MS : FRAME_INTERVAL_MS);

const shutdown = (): void => {
  if (stopped) return;
  stopped = true;
  clearInterval(ticker);
  painter.erase();
  channel.postMessage({ type: 'stopped' });
  channel.close();
};

channel.on('message', (message: ShimmerWorkerMessage) => {
  if (message.type === 'update') painter.update(message);
  else shutdown();
});
channel.on('close', () => {
  clearInterval(ticker);
  stopped = true;
});
