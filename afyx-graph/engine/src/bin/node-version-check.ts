/**
 * Node.js version compatibility check.
 *
 * Kept side-effect-free so it is safe to import from tests without triggering
 * CLI bootstrap.
 */

/**
 * Lowest supported Node.js version. Matches the `engines` range in package.json.
 * Below this, and in the 23 line below 23.4.0, `node:sqlite` exists only behind a
 * flag, so no index can be opened. `engines` alone only
 * *warns* on install (unless the user set `engine-strict`), so the CLI bootstrap
 * also hard-blocks here to actually enforce the floor.
 */
export const MIN_NODE_VERSION = '22.13.0';

/** Return whether a Node version provides `node:sqlite` without a flag. */
export function isSupportedNodeVersion(nodeVersion: string): boolean {
  const match = /^(\d+)\.(\d+)\.\d+/.exec(nodeVersion);
  if (!match) return false;
  const major = Number(match[1]), minor = Number(match[2]);
  return major >= 24 || (major === 23 && minor >= 4) || (major === 22 && minor >= 13);
}

/**
 * Build the bordered banner shown when Afyx Graph detects a Node.js version below
 * {@link MIN_NODE_VERSION}. Pinned via unit test so the recovery commands and the
 * override env var can't be silently stripped by future edits.
 *
 * Uses ASCII glyphs to stay readable on Windows OEM-codepage consoles
 * (see ../ui/glyphs.ts for the rationale).
 */
export function buildNodeTooOldBanner(nodeVersion: string): string {
  const sep = '-'.repeat(72);
  return [
    sep,
    `[Afyx Graph] Unsupported Node.js version: ${nodeVersion}`,
    sep,
    `Afyx Graph requires Node.js ${MIN_NODE_VERSION} or newer (23.4.0 or newer in`,
    'the 23 line). Other versions cannot load node:sqlite without a flag, so',
    'no index can be opened.',
    '',
    'Fix: install Node.js 22 LTS:',
    '  nvm install 22 && nvm use 22                          # nvm',
    '  brew install node@22 && brew link --overwrite --force node@22  # Homebrew',
    '',
    'To override (NOT recommended - unsupported):',
    '  AFYX_GRAPH_ALLOW_UNSAFE_NODE=1 afyx-graph ...',
    sep,
  ].join('\n');
}
