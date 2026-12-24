/**
 * Direct mode answers `tools/list` before it opens the project. Codex gives an
 * optional MCP server one second; past that its tools are missing for the turn.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { pathToFileURL } from 'url';
import { AfyxGraph } from '../src';
import type { MCPEngine } from '../src/mcp/engine';
import { MCPSession } from '../src/mcp/session';
import type { JsonRpcTransport, MessageHandler } from '../src/mcp/transport';

let dir: string;
let log: string[];
let opened: boolean;
let openError: Error | null;
let receive: MessageHandler;
const sent = new Map<unknown, any>();

function start(): void {
  log = []; opened = false; openError = null; sent.clear();
  const transport = {
    start: (handler: MessageHandler) => { receive = handler; },
    stop: () => undefined, notify: () => undefined, send: () => undefined,
    request: async () => ({ roots: [] }),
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
  new MCPSession(transport, engine).start();
}
const initialize = (withRoot = true) => receive({
  jsonrpc: '2.0', id: 0, method: 'initialize',
  params: { protocolVersion: '2025-06-18', capabilities: {}, ...(withRoot ? { rootUri: pathToFileURL(dir).href } : {}) },
});
const list = () => receive({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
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
  it('waits for the list when the client names an indexed root', async () => {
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
    expect(log.slice(2)).toEqual([`open:${path.basename(dir)}`]);
    // Open now: the handler's own list is used again.
    await list();
    expect(log).toContain('getTools');
  });

  it('answers first when the root comes from the working directory', async () => {
    index();
    vi.spyOn(process, 'cwd').mockReturnValue(dir);
    await initialize(false);
    await list();
    expect(log).toEqual(['reply:0', 'reply:1']);
    await settle();
    expect(log[2]).toBe(`open:${path.basename(dir)}`);
  });

  it('opens before a call that arrives without a list', async () => {
    index();
    await initialize();
    await receive({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'afyx_graph_callers', arguments: { symbol: 'x' } } });
    expect(log.indexOf(`open:${path.basename(dir)}`)).toBeLessThan(log.indexOf('execute'));
    expect(log.indexOf(`open:${path.basename(dir)}`)).toBeGreaterThan(0);
  });

  it('still opens for a client that neither lists nor calls', async () => {
    index();
    vi.useFakeTimers();
    await initialize();
    await vi.advanceTimersByTimeAsync(1999);
    expect(log).toEqual(['reply:0']);
    await vi.advanceTimersByTimeAsync(1);
    expect(log).toEqual(['reply:0', `open:${path.basename(dir)}`]);
  });

  it('survives a failing open and lets the next call report it', async () => {
    index();
    openError = new Error('open failed');
    const rejected = vi.fn();
    process.on('unhandledRejection', rejected);
    try {
      vi.spyOn(process, 'cwd').mockReturnValue(dir);
      await initialize(false);
      await list();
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
