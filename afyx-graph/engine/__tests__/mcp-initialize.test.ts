/**
 * MCP `initialize` handshake regression tests.
 *
 * Issue #172: on slow filesystems (Docker Desktop VirtioFS on macOS, WSL2),
 * MCP server was blocking the initialize response on heavy graph startup,
 * which could exceed Claude Code's ~30s handshake timeout. The child process stayed alive and
 * had received the request, but never sent a response, so tools never
 * appeared in the client. The fix sends the initialize response before
 * kicking off the heavy init in the background. These tests guard the
 * contract that initialize is fast regardless of how much work init does.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawn, ChildProcessWithoutNullStreams } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { AfyxGraph } from '../src';

const BIN = path.resolve(__dirname, '../dist/bin/afyx-graph.js');

function spawnServer(cwd: string): ChildProcessWithoutNullStreams {
  return spawn(process.execPath, [BIN, 'serve', '--mcp'], {
    cwd,
    stdio: ['pipe', 'pipe', 'pipe'],
    // Pin to direct (in-process) mode. #172 is a contract about the in-process
    // server's init ordering — the "File watcher active" log this test observes
    // is emitted in-process. In daemon mode the watcher runs in the detached
    // daemon (logging to .afyx-graph/daemon.log, not the child's stderr); the
    // same response-before-init guarantee lives in the shared session code and
    // is covered by mcp-daemon.test.ts. Direct mode also avoids leaking a
    // detached daemon from this suite.
    env: { ...process.env, AFYX_GRAPH_NO_DAEMON: '1' },
  }) as ChildProcessWithoutNullStreams;
}

function sendInitialize(child: ChildProcessWithoutNullStreams, projectPath: string) {
  const msg = JSON.stringify({
    jsonrpc: '2.0',
    id: 0,
    method: 'initialize',
    params: {
      protocolVersion: '2025-11-25',
      capabilities: {},
      clientInfo: { name: 'test', version: '0.0.0' },
      rootUri: `file://${projectPath}`,
    },
  });
  child.stdin.write(msg + '\n');
}

/**
 * Collect stdout lines and stderr text from the child, tagging each piece
 * with a monotonic sequence number. Lets us assert ordering between the
 * JSON-RPC response (stdout) and side-effect logs (stderr).
 */
function tagStreams(child: ChildProcessWithoutNullStreams) {
  const events: Array<{ seq: number; stream: 'stdout' | 'stderr'; text: string }> = [];
  let seq = 0;
  let stdoutBuf = '';
  let stderrBuf = '';
  child.stdout.on('data', (chunk) => {
    stdoutBuf += chunk.toString('utf8');
    let idx;
    while ((idx = stdoutBuf.indexOf('\n')) !== -1) {
      const line = stdoutBuf.slice(0, idx);
      stdoutBuf = stdoutBuf.slice(idx + 1);
      events.push({ seq: seq++, stream: 'stdout', text: line });
    }
  });
  child.stderr.on('data', (chunk) => {
    stderrBuf += chunk.toString('utf8');
    let idx;
    while ((idx = stderrBuf.indexOf('\n')) !== -1) {
      const line = stderrBuf.slice(0, idx);
      stderrBuf = stderrBuf.slice(idx + 1);
      events.push({ seq: seq++, stream: 'stderr', text: line });
    }
  });
  return events;
}

function waitFor<T>(
  events: ReadonlyArray<{ seq: number; stream: string; text: string }>,
  predicate: (e: { seq: number; stream: string; text: string }) => boolean,
  timeoutMs: number,
): Promise<{ seq: number; stream: string; text: string }> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const tick = () => {
      const hit = events.find(predicate);
      if (hit) return resolve(hit);
      if (Date.now() - started > timeoutMs) {
        return reject(new Error(`Timed out waiting for predicate. Events: ${JSON.stringify(events)}`));
      }
      setTimeout(tick, 20);
    };
    tick();
  });
}

describe('MCP initialize handshake (issue #172)', () => {
  let tempDir: string;
  let child: ChildProcessWithoutNullStreams | null = null;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'afyx-graph-mcp-init-'));
  });

  afterEach(async () => {
    if (child && child.exitCode === null && child.signalCode === null) {
      const closed = new Promise<void>((resolve) => child!.once('close', () => resolve()));
      child.kill('SIGKILL');
      await closed;
    }
    child = null;
    fs.rmSync(tempDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });

  it('responds to initialize quickly when no .afyx-graph exists in cwd', async () => {
    child = spawnServer(tempDir);
    const events = tagStreams(child);
    sendInitialize(child, tempDir);
    const response = await waitFor(events, (e) => e.stream === 'stdout', 5000);
    const json = JSON.parse(response.text);
    expect(json.jsonrpc).toBe('2.0');
    expect(json.id).toBe(0);
    expect(json.result.protocolVersion).toBeDefined();
    expect(json.result.capabilities.tools).toBeDefined();
  }, 10000);

  it('sends initialize response BEFORE the project opens, which waits for a tool call', async () => {
    // Seed a real .afyx-graph so the open runs its full body: AfyxGraph.open()
    // and then startWatching() (which logs "File watcher active" to stderr). On
    // any platform, that stderr log is observable evidence that the project is
    // open. The contract we're protecting: the JSON-RPC response on stdout must
    // arrive BEFORE that stderr log, and a client that only connects pays for
    // no open at all.
    const cg = await AfyxGraph.init(tempDir);
    cg.close();

    child = spawnServer(tempDir);
    const events = tagStreams(child);
    sendInitialize(child, tempDir);

    const response = await waitFor(events, (e) => e.stream === 'stdout', 10000);
    await new Promise((resolve) => setTimeout(resolve, 3000));
    expect(events.filter((e) => e.stream === 'stderr')).toEqual([]);
    child.stdin.write(JSON.stringify({
      jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'afyx_graph_status', arguments: {} },
    }) + '\n');
    const watcherLog = await waitFor(
      events,
      (e) => e.stream === 'stderr' && e.text.includes('File watcher active'),
      10000,
    );
    expect(response.seq).toBeLessThan(watcherLog.seq);
    const json = JSON.parse(response.text);
    expect(json.id).toBe(0);
    expect(json.result.serverInfo.name).toBe('afyx_graph');
  }, 20000);

  it('answers tools/list without watcher setup or catch-up, and concurrent first calls await one catch-up', async () => {
    // Hosts that register a server's tools once at session start (Codex exec)
    // dropped Afyx Graph entirely while tools/list waited ~2.7 s on a 1.6k-file
    // index: the watcher setup and the catch-up sync blocked the event loop
    // inline with the open that tools/list awaits. They now wait for the first
    // tool call. The catch-up gate must still hold: files added, changed or
    // deleted while the server sat idle have to be right in the first answers.
    fs.writeFileSync(path.join(tempDir, 'early.ts'), 'export function earlyMarker(): number { return 1; }\n');
    fs.writeFileSync(path.join(tempDir, 'gone.ts'), 'export function goneMarker(): number { return 1; }\n');
    const cg = await AfyxGraph.init(tempDir);
    await cg.indexAll();
    cg.close();
    child = spawnServer(tempDir);
    const events = tagStreams(child);
    // No rootUri and no roots capability: the default project is the process
    // cwd, the shape Codex uses.
    child.stdin.write(JSON.stringify({
      jsonrpc: '2.0', id: 0, method: 'initialize',
      params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0.0.0' } },
    }) + '\n');
    const replyFor = async (id: number, timeoutMs: number) => {
      const ev = await waitFor(events, (e) => {
        if (e.stream !== 'stdout') return false;
        try { return JSON.parse(e.text).id === id; } catch { return false; }
      }, timeoutMs);
      return { seq: ev.seq, json: JSON.parse(ev.text) };
    };
    await replyFor(0, 10000);
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }) + '\n');

    const list = await replyFor(1, 10000);
    const names = (list.json.result.tools as Array<{ name: string }>).map((t) => t.name);
    expect(names).toContain('afyx_graph_explore');
    await new Promise((resolve) => setTimeout(resolve, 3000));
    expect(events.filter((e) => e.stream === 'stderr')).toEqual([]);

    fs.writeFileSync(path.join(tempDir, 'late.ts'), 'export function lateArrivalMarker(): number { return 2; }\n');
    fs.writeFileSync(path.join(tempDir, 'early.ts'), 'export function editedMarker(): number { return 11; }\n');
    fs.rmSync(path.join(tempDir, 'gone.ts'));
    const queries = ['lateArrivalMarker', 'editedMarker', 'earlyMarker', 'goneMarker'];
    child.stdin.write(queries.map((query, i) => JSON.stringify({
      jsonrpc: '2.0', id: 2 + i, method: 'tools/call', params: { name: 'afyx_graph_search', arguments: { query } },
    }) + '\n').join(''));
    const texts: string[] = [];
    for (let i = 0; i < queries.length; i++) {
      const call = await replyFor(2 + i, 20000);
      expect(call.json.error).toBeUndefined();
      texts.push((call.json.result.content as Array<{ text: string }>).map((c) => c.text).join('\n'));
    }
    expect(texts[0]).toContain('late.ts');
    expect(texts[1]).toContain('early.ts');
    expect(texts[2]).not.toContain('early.ts');
    expect(texts[3]).not.toContain('gone.ts');
    // One open, one watcher, one sync for all of them.
    const logged = (text: string) => events.filter((e) => e.stream === 'stderr' && e.text.includes(text)).length;
    expect(logged('File watcher active')).toBe(1);
    expect(logged('Caught up')).toBe(1);
  }, 40000);

  it('answers resources/list and prompts/list with empty lists, not -32601 (issue #621)', async () => {
    child = spawnServer(tempDir);
    const events = tagStreams(child);
    sendInitialize(child, tempDir);
    await waitFor(events, (e) => e.stream === 'stdout', 5000); // initialize reply

    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'resources/list', params: {} }) + '\n');
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'prompts/list', params: {} }) + '\n');

    const replyFor = async (id: number) => {
      const ev = await waitFor(events, (e) => {
        if (e.stream !== 'stdout') return false;
        try { return JSON.parse(e.text).id === id; } catch { return false; }
      }, 5000);
      return JSON.parse(ev.text);
    };

    const resources = await replyFor(1);
    expect(resources.error).toBeUndefined();
    expect(resources.result.resources).toEqual([]);

    const prompts = await replyFor(2);
    expect(prompts.error).toBeUndefined();
    expect(prompts.result.prompts).toEqual([]);
  }, 15000);
});
