const BAR_WIDTH = 20;
const MIN_BAR_WIDTH = 8;

export interface ProgressFrame {
  label: string;
  percent: number;
  count: number;
  total: number;
  columns: number;
}

export interface ProgressSegments {
  label: string;
  /** Filled and empty cells, or null when the total is unknown or there is no room. */
  bar: { filled: number; empty: number } | null;
  detail: string;
}

/**
 * Fit one progress line into the terminal. A line wider than the terminal wraps,
 * and the next redraw can only clear its last row, so every frame would leave
 * residue behind. Optional parts are dropped first: elapsed time, then the unit
 * count, then the bar. The stage and its percentage stay.
 */
export function layoutProgress(frame: ProgressFrame, elapsedMs: number): ProgressSegments {
  // Spinner, its space, and one spare column: writing the last column wraps on some terminals.
  const room = Math.max(10, frame.columns - 3);
  const units = frame.total > 0
    ? `${frame.count.toLocaleString()}/${frame.total.toLocaleString()}`
    : frame.count > 0 ? `${frame.count.toLocaleString()} found` : '';
  const percent = frame.percent >= 0 ? `${frame.percent}%` : '';
  const details = [
    [percent, units, formatElapsed(elapsedMs)],
    [percent, units],
    [percent || units],
  ].map((parts) => parts.filter(Boolean).join('  '));

  for (const detail of details) {
    const free = room - frame.label.length - (detail ? detail.length + 2 : 0);
    if (frame.percent < 0) {
      if (free >= 0) return { label: frame.label, bar: null, detail };
      continue;
    }
    const width = Math.min(BAR_WIDTH, free - 2);
    if (width < MIN_BAR_WIDTH) continue;
    const filled = Math.floor((width * frame.percent) / 100);
    return { label: frame.label, bar: { filled, empty: width - filled }, detail };
  }

  const detail = percent;
  const labelRoom = room - (detail ? detail.length + 2 : 0);
  return { label: frame.label.length <= labelRoom ? frame.label : frame.label.slice(0, Math.max(1, labelRoom)), bar: null, detail };
}

export function formatElapsed(milliseconds: number): string {
  const seconds = Math.floor(Math.max(0, milliseconds) / 1000);
  return `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
}
