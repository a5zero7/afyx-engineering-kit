/**
 * stop() while the project open is still in flight.
 *
 * The engine's own reference to the graph is assigned only after `open()`
 * resolves, so a stop() that runs first has nothing to close. The connection
 * that arrives afterwards must be closed by the pending init, and must not
 * start a watcher, take the writer lock or run catch-up. The first two cases
 * drive the BUILT engine in-process with a real index and a held `open()`, so
 * the order is exact; the last one checks the real process.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { spawn } from 'child_process';
import { createRequire } from 'module';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const load = createRequire(__filename);
const DIST = path.resolve(__dirname, '../dist');
const Graph = load(path.join(DIST, 'index.js')).default;
const { MCPEngine } = load(path.join(DIST, 'mcp/engine.js'));
const { getAfyxGraphDir } = load(path.join(DIST, 'directory.js'));

describe('MCP engine stop() before open() completes', () => {
  let dir: string;
  let stderr: string[];

  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'afyx-graph-stop-open-'));
    fs.writeFileSync(path.join(dir, 'a.ts'), 'export function first() { return 1; }\n');
    const cg = await Graph.init(dir);
    await cg.indexAll();
    cg.close();
    stderr = [];
  });

  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  /** Real open() whose result is held back until `release()`. */
  function holdOpen() {
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => { stderr.push(String(chunk)); return true; });
    const realOpen = Graph.open.bind(Graph);
    let release = () => {};
    const held = new Promise<void>((resolve) => { release = resolve; });
    let markOpened: (cg: any) => void = () => {};
    const opened = new Promise<any>((resolve) => { markOpened = resolve; });
    const open = vi.spyOn(Graph, 'open').mockImplementation(async (root: unknown) => {
      const cg = await realOpen(root);
      vi.spyOn(cg, 'close');
      vi.spyOn(cg, 'watch');
      vi.spyOn(cg, 'sync');
      markOpened(cg);
      await held;
      return cg;
    });
    return { open, opened, release };
  }

  const writerPid = () => path.join(getAfyxGraphDir(dir), 'writer.pid');
  const nextTurns = () => new Promise<void>((resolve) => setImmediate(() => setImmediate(resolve)));

  it('closes the late connection and starts no watcher, writer lock, sync or worker pool', async () => {
    const { open, opened, release } = holdOpen();
    const engine = new MCPEngine({ queryPool: true });
    const pending = [engine.ensureInitialized(dir), engine.ensureInitialized(dir)];
    const cg = await opened;

    engine.stop();
    expect(cg.close).not.toHaveBeenCalled();
    release();
    await Promise.all(pending);
    await nextTurns();

    expect(open).toHaveBeenCalledTimes(1);
    expect(cg.close).toHaveBeenCalledTimes(1);
    expect(cg.watch).not.toHaveBeenCalled();
    expect(cg.sync).not.toHaveBeenCalled();
    expect(engine.hasDefaultAfyxGraph()).toBe(false);
    expect(fs.existsSync(writerPid())).toBe(false);
    expect(stderr.join('')).toBe('');

    // The stopped engine stays stopped, and the index is usable by the next owner.
    await engine.ensureInitialized(dir);
    expect(open).toHaveBeenCalledTimes(1);
    vi.restoreAllMocks();
    const next = await Graph.open(dir);
    expect(next.searchNodes('first').length).toBeGreaterThan(0);
    next.close();
  });

  it('an open() that fails after stop() still settles the pending init', async () => {
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => { stderr.push(String(chunk)); return true; });
    let fail = () => {};
    vi.spyOn(Graph, 'open').mockImplementation(() => new Promise((_, reject) => { fail = () => reject(new Error('open boom')); }));
    const engine = new MCPEngine();
    const pending = engine.ensureInitialized(dir);
    engine.stop();
    fail();
    await expect(pending).resolves.toBeUndefined();
    expect(engine.hasDefaultAfyxGraph()).toBe(false);
    expect(fs.existsSync(writerPid())).toBe(false);
  });

  it.each([0, 1500])('a server whose client disconnects %i ms after initialize exits and leaves no lock', async (delay) => {
    const child = spawn(process.execPath, [path.join(DIST, 'bin/afyx-graph.js'), 'serve', '--mcp', '--path', dir], {
      cwd: dir,
      stdio: ['pipe', 'ignore', 'ignore'],
      env: { ...process.env, AFYX_GRAPH_NO_DAEMON: '1' },
    });
    const exited = new Promise<{ code: number | null; signal: string | null }>((resolve) =>
      child.once('exit', (code, signal) => resolve({ code, signal })));
    child.stdin.write(JSON.stringify({
      jsonrpc: '2.0', id: 0, method: 'initialize',
      params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'test', version: '0' } },
    }) + '\n');
    await new Promise((resolve) => setTimeout(resolve, delay));
    child.stdin.end();
    const timer = setTimeout(() => child.kill('SIGKILL'), 20_000);
    const result = await exited;
    clearTimeout(timer);
    expect(result).toEqual({ code: 0, signal: null });
    // -wal/-shm would show the database was abandoned instead of closed.
    expect(fs.readdirSync(getAfyxGraphDir(dir)).filter((name) => /\.(pid|lock)$|-(wal|shm)$/.test(name))).toEqual([]);
  }, 30_000);
});
