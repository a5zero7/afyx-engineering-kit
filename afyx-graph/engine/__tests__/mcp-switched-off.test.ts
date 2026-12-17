/** `AFYX_GRAPH_OPT_IN=0` is the documented way to turn Graph off: the server must then expose and start nothing. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { spawn } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { AfyxGraph } from '../src';

const BIN = path.resolve(__dirname, '../dist/bin/afyx-graph.js');
type Reply = { id: number; result?: Record<string, any>; error?: { code: number; message: string } };

/** One session: the handshake, a tool list, a call, a ping, then stdin closes. */
function session(cwd: string, optIn: string | undefined): Promise<{ replies: Map<number, Reply>; code: number | null; stderr: string }> {
  return new Promise((resolve, reject) => {
    const env: NodeJS.ProcessEnv = { ...process.env, AFYX_GRAPH_OPT_IN: optIn };
    // The shared daemon is left allowed when off: not starting it is part of the contract.
    if (optIn?.trim() === '0') delete env.AFYX_GRAPH_NO_DAEMON; else env.AFYX_GRAPH_NO_DAEMON = '1';
    if (optIn === undefined) delete env.AFYX_GRAPH_OPT_IN;
    const child = spawn(process.execPath, [BIN, 'serve', '--mcp'], { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
    const replies = new Map<number, Reply>(), timer = setTimeout(() => { child.kill(); reject(new Error('timeout')); }, 20000);
    let buffer = '', stderr = '';
    child.stderr.on('data', (d) => { stderr += d; });
    child.stdout.on('data', (d) => {
      buffer += d;
      const lines = buffer.split('\n'); buffer = lines.pop()!;
      for (const line of lines) if (line.trim()) { const reply = JSON.parse(line) as Reply; replies.set(reply.id, reply); }
      if (replies.size === 4) child.stdin.end();
    });
    child.on('close', (code) => { clearTimeout(timer); resolve({ replies, code, stderr }); });
    const send = (id: number, method: string, params: unknown = {}) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    send(1, 'initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'test', version: '0' } });
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
    send(2, 'tools/list');
    send(3, 'tools/call', { name: 'afyx_graph_explore', arguments: { query: 'pay' } });
    send(4, 'ping');
  });
}

describe('Graph MCP server with AFYX_GRAPH_OPT_IN', () => {
  let dir: string;
  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'afyx-graph-off-'));
    fs.writeFileSync(path.join(dir, 'pay.ts'), 'export function pay(): number { return 1; }\n');
    (await AfyxGraph.init(dir, { index: true })).close();
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it.each(['0', ' 0 '])('%j: valid handshake, nothing exposed, nothing started', async (value) => {
    const state = () => fs.readdirSync(dir, { recursive: true }).map(String).sort();
    const before = state();
    const { replies, code, stderr } = await session(dir, value);
    expect(replies.get(1)!.result!.serverInfo.name).toBeTruthy();
    expect(replies.get(1)!.result).not.toHaveProperty('instructions');
    expect(replies.get(2)!.result).toEqual({ tools: [] });
    expect(replies.get(3)!.error!.message).toContain('AFYX_GRAPH_OPT_IN=0');
    expect(replies.get(4)!.result).toEqual({});
    expect(code).toBe(0);
    expect(stderr).toBe('');
    expect(state()).toEqual(before);
  });

  it.each([undefined, '1', ''])('%j: the tools stay available', async (value) => {
    const { replies } = await session(dir, value);
    expect(replies.get(1)!.result!.instructions).toContain('Afyx Graph');
    expect(replies.get(2)!.result!.tools.map((tool: { name: string }) => tool.name)).toContain('afyx_graph_explore');
    expect(replies.get(3)!.error).toBeUndefined();
  });
});
