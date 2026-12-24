/**
 * Direct mode answers `tools/list` without opening the project; the first tool
 * call opens it. Codex gives an optional MCP server one second to list its
 * tools, and most sessions never call one.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { pathToFileURL } from 'url';
import { AfyxGraph } from '../src';
import { MCPEngine } from '../src/mcp/engine';
import { MCPSession } from '../src/mcp/session';
import type { JsonRpcTransport, MessageHandler } from '../src/mcp/transport';

let dir: string;
let log: string[];
let opened: boolean;
let openError: Error | null;
let receive: MessageHandler;
const sent = new Map<unknown, any>();

function start(roots: string[] = []): void {
  log = []; opened = false; openError = null; sent.clear();
  const transport = {
    start: (handler: MessageHandler) => { receive = handler; },
    stop: () => undefined, notify: () => undefined, send: () => undefined,
    request: async () => ({ roots: roots.map((uri) => ({ uri })) }),
    sendResult: (id: unknown, result: unknown) => { log.push(`reply:${id}`); sent.set(id, result); },
    sendError: (id: unknown) => { log.push(`error:${id}`); },
  } as unknown as JsonRpcTransport;
  const handler = {
    getTools: () => { log.push('getTools'); return [{ name: 'from_handler' }]; },
    executeRuntime: async () => { log.push('execute'); return { content: [{ type: 'text', text: 'ok' }] }; },
  };
  const engine = {
    hasDefaultAfyxGraph: () => opened,
    getProjectPath: () => null,
    getToolHandler: () => handler,
    ensureInitialized: async (root: string) => { log.push(`open:${path.basename(root)}`); if (openError) throw openError; opened = true; },
    retryInitializeSync: () => { log.push('retry'); if (openError) throw openError; },
  } as unknown as MCPEngine;
  new MCPSession(transport, engine, { beforeToolCall: () => { log.push('guard'); } }).start();
}
const initialize = (withRoot = true) => receive({
  jsonrpc: '2.0', id: 0, method: 'initialize',
  params: { protocolVersion: '2025-06-18', capabilities: {}, ...(withRoot ? { rootUri: pathToFileURL(dir).href } : {}) },
});
const list = () => receive({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
const call = (id: number) => receive({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'afyx_graph_callers', arguments: { symbol: 'x' } } });
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'afyx-list-first-')));
  start();
});
afterEach(() => {
  vi.useRealTimers(); vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});
const index = () => AfyxGraph.initSync(dir).close();

describe('tools/list before the project opens', () => {
  it('waits for a call when the client names an indexed root', async () => {
    index();
    await initialize();
    await settle();
    expect(log).toEqual(['reply:0']);
    await list();
    expect(log).toEqual(['reply:0', 'reply:1']);
    expect(sent.get(1).tools.map((tool: { name: string }) => tool.name).slice(0, 3))
      .toEqual(['afyx_graph_inventory', 'afyx_graph_callers', 'afyx_graph_explore']);
    expect(sent.get(1).tools[1].inputSchema.required).toEqual(['symbol']);
    await settle();
    expect(log).toHaveLength(2);
    await Promise.all([call(2), call(3)]);
    expect(log.slice(2)).toEqual([
      'guard', `open:${path.basename(dir)}`, 'guard', 'execute', 'execute', 'reply:2', 'reply:3',
    ]);
    // Open now: the handler's own list is used again.
    await list();
    expect(log).toContain('getTools');
  });

  it('waits for a call when the root comes from the working directory', async () => {
    index();
    vi.spyOn(process, 'cwd').mockReturnValue(dir);
    await initialize(false);
    await list();
    await settle();
    expect(log).toEqual(['reply:0', 'reply:1']);
    await call(2);
    expect(log.slice(2, 5)).toEqual(['guard', `open:${path.basename(dir)}`, 'execute']);
  });

  it('waits for a call when the root comes from the client\'s roots', async () => {
    index();
    const outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'afyx-list-cwd-')));
    try {
      start([pathToFileURL(dir).href]);
      vi.spyOn(process, 'cwd').mockReturnValue(outside);
      await receive({ jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: { roots: {} } } });
      await list();
      await settle();
      expect(log).toEqual(['reply:0', 'reply:1']);
      await call(2);
      expect(log.slice(2, 5)).toEqual(['guard', `open:${path.basename(dir)}`, 'execute']);
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });

  it('opens before a call that arrives without a list', async () => {
    index();
    await initialize();
    await receive({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'afyx_graph_callers', arguments: { symbol: 'x' } } });
    expect(log.indexOf(`open:${path.basename(dir)}`)).toBeLessThan(log.indexOf('execute'));
    expect(log.indexOf(`open:${path.basename(dir)}`)).toBeGreaterThan(0);
  });

  it('never opens for a client that makes no call', async () => {
    index();
    vi.useFakeTimers();
    await initialize();
    await list();
    await vi.advanceTimersByTimeAsync(600_000);
    expect(log).toEqual(['reply:0', 'reply:1']);
  });

  it('runs the guard before the engine opens a project, on both open paths', async () => {
    index();
    const quiet = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    for (const open of [
      (engine: MCPEngine) => engine.ensureInitialized(dir),
      (engine: MCPEngine) => engine.retryInitializeSync(dir),
    ]) {
      // A guard that throws leaves the project closed only if it ran first.
      const guard = vi.fn(() => { throw new Error('guard'); });
      const engine = new MCPEngine({ watch: false, beforeOpen: guard });
      await open(engine);
      expect(guard).toHaveBeenCalledTimes(1);
      expect(engine.hasDefaultAfyxGraph()).toBe(false);
      engine.stop();
    }
    quiet.mockRestore();
  });

  it('survives a failing open and retries it on the call', async () => {
    index();
    openError = new Error('open failed');
    const rejected = vi.fn();
    process.on('unhandledRejection', rejected);
    try {
      vi.spyOn(process, 'cwd').mockReturnValue(dir);
      await initialize(false);
      await list();
      await call(2).catch(() => undefined);
      await settle();
      expect(log).toContain('retry');
      expect(rejected).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', rejected);
    }
  });

  it('keeps the old order when the root has no index', async () => {
    await initialize();
    expect(log).toContain(`open:${path.basename(dir)}`);
    await list();
    expect(log).toContain('getTools');
  });
});
