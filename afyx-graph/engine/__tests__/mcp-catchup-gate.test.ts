/**
 * MCP catch-up gate — first tool call blocks on the engine's post-open
 * filesystem reconcile so it never serves rows for files that were
 * deleted (or edited) while no MCP server was running.
 *
 * Background: `MCPEngine.catchUpSync()` fires `cg.sync()` in the background.
 * Before this fix it was fire-and-forget — a tool call could race past it
 * and return rows for files that no longer exist on disk. The per-file
 * staleness banner (`withStalenessNotice`) couldn't help, because
 * `getPendingFiles()` is populated by the watcher, not by catch-up.
 *
 * The fix: `catchUpSync()` pushes its promise into the `ToolHandler` via
 * `setCatchUpGate(p)`; every `execute()` call that arrives before it settles
 * awaits the gate, which is then cleared. These tests exercise the gate directly (deterministic) and
 * the engine-driven path (proves the engine actually pokes the gate).
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import AfyxGraph from '../src/index';
import { ToolHandler } from '../src/mcp/tools';
import { MCPEngine } from '../src/mcp/engine';
import { getAfyxGraphDir } from '../src/directory';

describe('MCP catch-up gate', () => {
  let testDir: string;
  let cg: AfyxGraph;
  let handler: ToolHandler;

  beforeEach(async () => {
    testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'afyx-graph-catchup-gate-'));
    fs.mkdirSync(path.join(testDir, 'src'));
    fs.writeFileSync(
      path.join(testDir, 'src', 'survivor.ts'),
      'export function survivor() { return 1; }\n',
    );
    fs.writeFileSync(
      path.join(testDir, 'src', 'deleted-later.ts'),
      'export function deletedLater() { return 2; }\n',
    );

    cg = AfyxGraph.initSync(testDir, { config: { include: ['**/*.ts'], exclude: [] } });
    await cg.indexAll();
    handler = new ToolHandler(cg);
  });

  afterEach(() => {
    try { cg.unwatch(); } catch { /* ignore */ }
    try { cg.close(); } catch { /* ignore */ }
    if (fs.existsSync(testDir)) fs.rmSync(testDir, { recursive: true, force: true });
  });

  it('awaits the gate before serving the first tool call', async () => {
    let gateResolved = false;
    const gate = new Promise<void>((resolve) => {
      setTimeout(() => { gateResolved = true; resolve(); }, 80);
    });
    handler.setCatchUpGate(gate);

    const res = await handler.execute('afyx_graph_search', { query: 'survivor' });
    expect(gateResolved).toBe(true);
    expect(res.isError).toBeFalsy();
    expect(res.content[0].text).toMatch(/survivor/);
  });

  it('drops the gate after first await — second call does not re-wait', async () => {
    let awaitCount = 0;
    const gate = new Promise<void>((resolve) => {
      awaitCount++;
      setTimeout(resolve, 20);
    });
    handler.setCatchUpGate(gate);

    await handler.execute('afyx_graph_search', { query: 'survivor' });
    const before = awaitCount;
    await handler.execute('afyx_graph_search', { query: 'survivor' });
    // The promise body runs once when constructed; second execute never
    // resubscribes to a fresh promise because the gate field was nulled.
    expect(awaitCount).toBe(before);
  });

  it('catch-up reconciles a deleted file before the first tool call sees it', async () => {
    // Simulate the empty-project / deleted-files startup case: file is in
    // the DB (we indexed it above) but vanishes from disk before the MCP
    // server's first query. The catch-up sync, awaited via the gate,
    // must remove the row so the first tool call returns no hit.
    fs.unlinkSync(path.join(testDir, 'src', 'deleted-later.ts'));

    // Push the actual catch-up sync as the gate — same flow the MCP engine
    // uses (`cg.sync()` returns a Promise<SyncResult>, the wrapper voids it).
    handler.setCatchUpGate(cg.sync().then(() => undefined));

    const res = await handler.execute('afyx_graph_search', { query: 'deletedLater' });
    expect(res.isError).toBeFalsy();
    const text = res.content[0].text;
    expect(text).not.toMatch(/src\/deleted-later\.ts/);
  });

  it('catch-up that converges the project to 0 files clears all rows', async () => {
    // Worst case: every source file is gone between sessions. Without the
    // gate, the first tool call serves whatever was in the DB. With the
    // gate + the orchestrator's filesystem reconcile, the DB drains.
    fs.unlinkSync(path.join(testDir, 'src', 'survivor.ts'));
    fs.unlinkSync(path.join(testDir, 'src', 'deleted-later.ts'));

    handler.setCatchUpGate(cg.sync().then(() => undefined));

    const res = await handler.execute('afyx_graph_search', { query: 'survivor' });
    expect(res.isError).toBeFalsy();
    expect(cg.getStats().fileCount).toBe(0);
  });

  it('does not hang the first call when catch-up runs past the timeout (#905)', async () => {
    // The issue #905 hang: on a huge repo the post-open reconcile takes minutes,
    // and gating the first tool call on all of it reads as a multi-minute hang.
    // With the time-box, the call is served promptly and the reconcile finishes
    // in the background.
    const prev = process.env.AFYX_GRAPH_CATCHUP_GATE_TIMEOUT_MS;
    process.env.AFYX_GRAPH_CATCHUP_GATE_TIMEOUT_MS = '50';
    let timer: NodeJS.Timeout | undefined;
    try {
      let gateResolved = false;
      let finishGate = () => {};
      const gate = new Promise<void>((resolve) => {
        finishGate = () => { gateResolved = true; resolve(); };
        timer = setTimeout(finishGate, 5000);
      });
      handler.setCatchUpGate(gate);

      const started = Date.now();
      const res = await handler.execute('afyx_graph_search', { query: 'survivor' });
      const elapsed = Date.now() - started;

      expect(res.isError).toBeFalsy();
      expect(res.content[0].text).toMatch(/survivor/);
      // Must never present a pre-sync result as current: caller sees an explicit staleness notice.
      expect(res.content[0].text).toMatch(/may be out of date/i);
      expect(res.content[0].text).toMatch(/configured wait limit \(50ms\)/i);
      // Served on the timeout (~50ms), NOT after the 5s reconcile.
      expect(gateResolved).toBe(false);
      expect(elapsed).toBeLessThan(2000);

      // A follow-up call while catch-up is still unfinished keeps the caller-visible warning.
      const resStillPending = await handler.execute('afyx_graph_search', { query: 'survivor' });
      expect(resStillPending.content[0].text).toMatch(/may be out of date/i);

      // Once catch-up finishes in the background, the notice clears.
      finishGate();
      await gate;
      const resAfterDone = await handler.execute('afyx_graph_search', { query: 'survivor' });
      expect(resAfterDone.content[0].text).not.toMatch(/configured wait limit/i);
    } finally {
      if (timer) clearTimeout(timer);
      if (prev === undefined) delete process.env.AFYX_GRAPH_CATCHUP_GATE_TIMEOUT_MS;
      else process.env.AFYX_GRAPH_CATCHUP_GATE_TIMEOUT_MS = prev;
    }
  });

  it('AFYX_GRAPH_CATCHUP_GATE_TIMEOUT_MS=0 restores the unbounded wait', async () => {
    const prev = process.env.AFYX_GRAPH_CATCHUP_GATE_TIMEOUT_MS;
    process.env.AFYX_GRAPH_CATCHUP_GATE_TIMEOUT_MS = '0';
    try {
      let gateResolved = false;
      const gate = new Promise<void>((resolve) => {
        setTimeout(() => { gateResolved = true; resolve(); }, 80);
      });
      handler.setCatchUpGate(gate);

      const res = await handler.execute('afyx_graph_search', { query: 'survivor' });
      // With the time-box disabled, the call waits for the full reconcile.
      expect(gateResolved).toBe(true);
      expect(res.isError).toBeFalsy();
    } finally {
      if (prev === undefined) delete process.env.AFYX_GRAPH_CATCHUP_GATE_TIMEOUT_MS;
      else process.env.AFYX_GRAPH_CATCHUP_GATE_TIMEOUT_MS = prev;
    }
  });

  it('concurrent first calls all await the gate', async () => {
    let gateResolved = false;
    handler.setCatchUpGate(new Promise<void>((resolve) => {
      setTimeout(() => { gateResolved = true; resolve(); }, 80);
    }));
    const settledAtServe = await Promise.all([1, 2, 3].map(async () => {
      const res = await handler.execute('afyx_graph_search', { query: 'survivor' });
      expect(res.isError).toBeFalsy();
      return gateResolved;
    }));
    expect(settledAtServe).toEqual([true, true, true]);
  });

  it('by default never answers before the sync is done: it waits, then says so', async () => {
    let finish = () => {};
    handler.setCatchUpGate(new Promise<void>((resolve) => { finish = resolve; }));
    vi.useFakeTimers();
    try {
      let answer: string | null = null;
      const first = handler.execute('afyx_graph_search', { query: 'survivor' })
        .then((res) => { answer = res.content[0].text; return res; });
      await vi.advanceTimersByTimeAsync(29_999);
      expect(answer).toBeNull();
      await vi.advanceTimersByTimeAsync(1);
      expect((await first).isError).toBeFalsy();
      expect(answer).toContain('still bringing its index up to date');
      expect(answer).not.toContain('survivor');

      // The gate stays armed: the retry waits too, and is served once it opens.
      const retry = handler.execute('afyx_graph_search', { query: 'survivor' });
      finish();
      expect((await retry).content[0].text).toContain('survivor');
    } finally {
      vi.useRealTimers();
    }
  });

  it('a timed-out gate is dropped, so later calls do not pay the wait again', async () => {
    vi.stubEnv('AFYX_GRAPH_CATCHUP_GATE_TIMEOUT_MS', '300');
    try {
      handler.setCatchUpGate(new Promise<void>(() => { /* never settles */ }));
      await handler.execute('afyx_graph_search', { query: 'survivor' });
      const started = Date.now();
      await handler.execute('afyx_graph_search', { query: 'survivor' });
      expect(Date.now() - started).toBeLessThan(250);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('gate that rejects does not break the tool call', async () => {
    // A catch-up sync failure (lock contention, transient FS error) must
    // not poison tool dispatch — the engine logs it, the handler proceeds.
    handler.setCatchUpGate(Promise.reject(new Error('simulated sync failure')));

    const res = await handler.execute('afyx_graph_search', { query: 'survivor' });
    expect(res.isError).toBeFalsy();
    expect(res.content[0].text).toMatch(/survivor/);
  });
});

/** Drives the engine's deferred start with a stub graph, so each failure order is exact. */
describe('MCP deferred live sync lifecycle', () => {
  const nextTurn = () => new Promise<void>((resolve) => setImmediate(() => setImmediate(resolve)));

  function deferredEngine(graph: { watch: () => boolean; sync: () => Promise<unknown> }) {
    const engine = new MCPEngine();
    const internals = engine as unknown as { cg: unknown; deferLiveSync(): void };
    internals.cg = { close: vi.fn(), ...graph };
    const gates: Array<Promise<void> | null> = [];
    vi.spyOn(engine.getToolHandler(), 'setCatchUpGate').mockImplementation((gate) => { gates.push(gate); });
    return { engine, internals, gates };
  }

  const synced = { filesAdded: 0, filesModified: 0, filesRemoved: 0 };
  let stderr: ReturnType<typeof vi.spyOn>;
  beforeEach(() => { stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true); });
  afterEach(() => { vi.restoreAllMocks(); });

  it('arms one gate before any watcher or sync work, and settles it only after the sync', async () => {
    const order: string[] = [];
    let finishSync = () => {};
    const { engine, internals, gates } = deferredEngine({
      watch: () => { order.push('watch'); return true; },
      sync: () => { order.push('sync'); return new Promise((resolve) => { finishSync = () => resolve(synced); }); },
    });
    internals.deferLiveSync();
    expect(gates).toHaveLength(1);
    expect(order).toEqual([]);
    let settled = false;
    void gates[0]!.then(() => { settled = true; });
    await nextTurn();
    expect(order).toEqual(['watch', 'sync']);
    expect(settled).toBe(false);
    finishSync();
    await gates[0];
    expect(gates).toHaveLength(1);
    engine.stop();
  });

  it('a throwing watcher is reported and catch-up still runs and settles the gate', async () => {
    const sync = vi.fn(async () => synced);
    const { engine, internals, gates } = deferredEngine({ watch: () => { throw new Error('watch boom'); }, sync });
    internals.deferLiveSync();
    await gates[0];
    expect(sync).toHaveBeenCalledTimes(1);
    expect(stderr.mock.calls.map((call) => String(call[0])).join('')).toContain('File watcher failed to start: watch boom');
    engine.stop();
  });

  it('a failing catch-up is reported and settles the gate without rejecting', async () => {
    const { engine, internals, gates } = deferredEngine({
      watch: () => true, sync: async () => { throw new Error('sync boom'); },
    });
    internals.deferLiveSync();
    await expect(gates[0]).resolves.toBeUndefined();
    expect(stderr.mock.calls.map((call) => String(call[0])).join('')).toContain('Catch-up sync failed: sync boom');
    engine.stop();
  });

  it('a sync blocked by the index lock is never silent: the answer warns, and the next call retries', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'afyx-graph-catchup-lock-'));
    fs.writeFileSync(path.join(dir, 'a.ts'), 'export function target() { return 1; }\n');
    const cg = AfyxGraph.initSync(dir, { config: { include: ['**/*.ts'], exclude: [] } });
    await cg.indexAll();
    fs.writeFileSync(path.join(dir, 'b.ts'), 'export function addedOffline() { return 2; }\n');
    // Another live process owns the lock record: this test's parent.
    const lock = path.join(getAfyxGraphDir(dir), 'afyx-graph.lock');
    fs.writeFileSync(lock, String(process.ppid));

    const engine = new MCPEngine({ watch: false });
    try {
      const internals = engine as unknown as { cg: AfyxGraph; deferLiveSync(): void };
      internals.cg = cg;
      const tools = engine.getToolHandler();
      tools.setDefaultAfyxGraph(cg);
      internals.deferLiveSync();
      const ask = async (name: string) => (await tools.execute(name, { query: 'addedOffline' })).content[0].text;

      for (const name of ['afyx_graph_search', 'afyx_graph_status']) {
        const blocked = await ask(name);
        expect(blocked).toContain('may be out of date');
        expect(blocked).toContain('locked by another process');
      }
      expect(fs.readFileSync(lock, 'utf8')).toBe(String(process.ppid));

      fs.unlinkSync(lock);
      const answers = await Promise.all([ask('afyx_graph_search'), ask('afyx_graph_search')]);
      for (const answer of answers) {
        expect(answer).toContain('b.ts');
        expect(answer).not.toContain('may be out of date');
      }
    } finally {
      engine.stop();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('stop() before the deferred turn starts neither watcher nor sync, and releases the gate', async () => {
    const watch = vi.fn(() => true);
    const sync = vi.fn(async () => synced);
    const { engine, internals, gates } = deferredEngine({ watch, sync });
    internals.deferLiveSync();
    engine.stop();
    await gates[0];
    expect(watch).not.toHaveBeenCalled();
    expect(sync).not.toHaveBeenCalled();
  });
});
