/**
 * MCP `notifications/cancelled` handling and AbortSignal propagation across
 * initialization, catch-up gating, and queued worker jobs (MASTER 02).
 */
import { describe, expect, it } from 'vitest';
import { MCPSession } from '../src/mcp/session';
import { ToolHandler, getToolAbortSignal } from '../src/mcp/tools';
import { QueryPool, type PoolWorker } from '../src/mcp/query-pool';
import type { JsonRpcNotification, JsonRpcRequest, JsonRpcTransport } from '../src/mcp/transport';
import type { MCPEngine } from '../src/mcp/engine';

function createFakeWorker(): {
  worker: PoolWorker;
  posted: Array<Record<string, unknown>>;
  emit: (event: 'message' | 'error' | 'exit', payload: unknown) => void;
} {
  const listeners = new Map<string, Array<(p: unknown) => void>>();
  const posted: Array<Record<string, unknown>> = [];
  const worker: PoolWorker = {
    postMessage(msg: unknown) {
      posted.push(msg as Record<string, unknown>);
    },
    terminate() {},
    on(event: 'message' | 'error' | 'exit', cb: (p: any) => void) {
      const list = listeners.get(event) ?? [];
      list.push(cb);
      listeners.set(event, list);
    },
  };
  return {
    worker,
    posted,
    emit(event, payload) {
      for (const cb of listeners.get(event) ?? []) cb(payload);
    },
  };
}

describe('MCP notifications/cancelled', () => {
  it('suppresses responses for cancelled in-flight tools/call while serving uncancelled requests', async () => {
    let onMessage!: (msg: JsonRpcRequest | JsonRpcNotification) => Promise<void>;
    const results: Array<{ id: string | number; result: unknown }> = [];
    const errors: Array<{ id: string | number; code: number; message: string }> = [];

    const transport = {
      start(handler: (msg: JsonRpcRequest | JsonRpcNotification) => Promise<void>) {
        onMessage = handler;
      },
      stop() {},
      sendResult(id: string | number, result: unknown) {
        results.push({ id, result });
      },
      sendError(id: string | number, code: number, message: string) {
        errors.push({ id, code, message });
      },
    } as unknown as JsonRpcTransport;

    let releaseFirst!: () => void;
    let markFirstStarted!: () => void;
    const firstGate = new Promise<void>((r) => { releaseFirst = r; });
    const firstStarted = new Promise<void>((r) => { markFirstStarted = r; });
    const receivedSignals: Array<AbortSignal | undefined> = [];
    const engine = {
      hasDefaultAfyxGraph: () => true,
      getProjectPath: () => process.cwd(),
      ensureInitialized: async () => {},
      retryInitializeSync: () => {},
      getToolHandler: () => ({
        executeRuntime: async (name: string, args: Record<string, unknown>) => {
          receivedSignals.push(getToolAbortSignal());
          if (args.query === 'slow') {
            markFirstStarted();
            await firstGate;
          }
          return { content: [{ type: 'text', text: `ok:${name}:${String(args.query ?? '')}` }] };
        },
      }),
    } as unknown as MCPEngine;

    const session = new MCPSession(transport, engine, { explicitProjectPath: process.cwd() });
    session.start();

    const p1 = onMessage({
      jsonrpc: '2.0',
      id: 10,
      method: 'tools/call',
      params: { name: 'afyx_graph_explore', arguments: { query: 'slow' } },
    });
    await firstStarted;
    // Cancel request 10 while it is in-flight.
    await onMessage({
      jsonrpc: '2.0',
      method: 'notifications/cancelled',
      params: { requestId: 10, reason: 'client cancelled' },
    });
    expect(receivedSignals[0]?.aborted).toBe(true);

    // A second uncancelled request succeeds normally.
    const p2 = onMessage({
      jsonrpc: '2.0',
      id: 11,
      method: 'tools/call',
      params: { name: 'afyx_graph_explore', arguments: { query: 'fast' } },
    });

    releaseFirst();
    await Promise.all([p1, p2]);

    expect(errors).toEqual([]);
    expect(results.map((r) => r.id)).toEqual([11]);
    session.stop();
  });

  it('aborts dispatch before executeRuntime when cancelled during initialization', async () => {
    let onMessage!: (msg: JsonRpcRequest | JsonRpcNotification) => Promise<void>;
    const results: Array<{ id: string | number }> = [];
    let executed = 0;

    const transport = {
      start(handler: (msg: JsonRpcRequest | JsonRpcNotification) => Promise<void>) { onMessage = handler; },
      stop() {},
      sendResult(id: string | number) { results.push({ id }); },
      sendError() {},
    } as unknown as JsonRpcTransport;

    let ready = false;
    let releaseInit!: () => void;
    const initGate = new Promise<void>((r) => { releaseInit = r; });
    const engine = {
      hasDefaultAfyxGraph: () => ready,
      getProjectPath: () => null,
      ensureInitialized: async () => {
        await initGate;
        ready = true;
      },
      retryInitializeSync: () => {},
      getToolHandler: () => ({
        executeRuntime: async () => {
          executed++;
          return { content: [{ type: 'text', text: 'should-not-run' }] };
        },
      }),
    } as unknown as MCPEngine;

    const session = new MCPSession(transport, engine);
    session.start();

    const p = onMessage({
      jsonrpc: '2.0',
      id: 20,
      method: 'tools/call',
      params: { name: 'afyx_graph_explore', arguments: { query: 'pre-dispatch' } },
    });
    await onMessage({
      jsonrpc: '2.0',
      method: 'notifications/cancelled',
      params: { requestId: 20, reason: 'cancelled before dispatch' },
    });
    releaseInit();
    await p;

    expect(executed).toBe(0);
    expect(results).toEqual([]);
    session.stop();
  });

  it('aborts waiting on ToolHandler catch-up gate immediately without releasing the gate for other calls', async () => {
    let readCount = 0;
    const fakeGraph = {
      getProjectRoot: () => process.cwd(),
      reopenIfReplaced: () => false,
      getStats: () => ({ fileCount: 1, nodeCount: 1, edgeCount: 0, languages: {} }),
    } as any;
    const handler = new ToolHandler(fakeGraph);
    handler.executeReadTool = async () => {
      readCount++;
      return { content: [{ type: 'text', text: 'read-ran' }] };
    };

    let releaseGate!: () => void;
    const gate = new Promise<void>((r) => { releaseGate = r; });
    handler.setCatchUpGate(gate);

    const ac = new AbortController();
    const cancelledCall = handler.executeRuntime('afyx_graph_explore', { query: 'foo' }, ac.signal);
    const waitingCall = handler.executeRuntime('afyx_graph_explore', { query: 'bar' });

    ac.abort();
    const cancelledRes = await cancelledCall;
    expect(cancelledRes.content[0]?.text).toMatch(/cancelled/i);
    // Gate must still be armed for waitingCall, so readCount is still 0.
    expect(readCount).toBe(0);

    releaseGate();
    const okRes = await waitingCall;
    expect(readCount).toBe(1);
    expect(okRes.content[0]?.text).toContain('read-ran');
  });

  it('dequeues cancelled QueryPool jobs before worker dispatch and does not retry aborted jobs', async () => {
    const fake = createFakeWorker();
    const pool = new QueryPool({
      root: process.cwd(),
      size: 1,
      softTimeoutMs: 5_000,
      createWorker: () => fake.worker,
    });
    fake.emit('message', { type: 'ready', ok: true });

    // Occupy the single worker with job 1.
    const job1 = pool.run('afyx_graph_explore', { query: 'first' });
    expect(fake.posted).toHaveLength(1);
    const job1Id = fake.posted[0]!.id;

    // Queue job 2 behind job 1, then cancel it before it ever dispatches.
    const ac = new AbortController();
    const job2 = pool.run('afyx_graph_explore', { query: 'second' }, ac.signal);
    ac.abort();
    const res2 = await job2;
    expect(res2.content[0]?.text).toMatch(/cancelled/i);

    // Finish job 1; job 2 must never have been posted to the worker.
    fake.emit('message', {
      type: 'result',
      id: job1Id,
      result: { content: [{ type: 'text', text: 'first-ok' }] },
    });
    const res1 = await job1;
    expect(res1.content[0]?.text).toBe('first-ok');
    expect(fake.posted).toHaveLength(1);

    await pool.destroy();
  });
});
