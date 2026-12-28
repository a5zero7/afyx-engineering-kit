/**
 * `afyx_graph_callers` with `depth`: callers grouped by their shortest level,
 * each with every link into the reached set. Also pins the first line of the
 * server instructions, the only part some hosts show before a tool lookup.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { AfyxGraph } from '../src';
import { SERVER_INSTRUCTIONS, SERVER_INSTRUCTIONS_NO_ROOT_INDEX } from '../src/mcp/server-instructions';
import { ToolHandler } from '../src/mcp/tools';

let dir: string;
let cg: AfyxGraph;
let handler: ToolHandler;
const callers = async (args: Record<string, unknown>) => {
  const result = await handler.execute('afyx_graph_callers', args);
  return result.content[0]!.text;
};
const level = (text: string, n: number) => text.split(`**Level ${n} `)[1]?.split('**Level ')[0] ?? '';

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'afyx-caller-depth-'));
  fs.mkdirSync(path.join(dir, 'app'));
  fs.writeFileSync(path.join(dir, 'app', '__init__.py'), '');
  fs.writeFileSync(path.join(dir, 'app', 'core.py'), 'def target(v):\n    return int(v)\n\n\ndef lonely():\n    return 1\n\n\ndef popular(v):\n    return v\n');
  fs.writeFileSync(path.join(dir, 'app', 'one.py'), [
    'from app.core import target', '',
    'def direct(v):', '    return target(v)', '',
    'class Box:', '    def hold(self, v):', '        return target(v)', '',
  ].join('\n'));
  fs.writeFileSync(path.join(dir, 'app', 'two.py'), [
    'from app.core import target', 'from app.one import direct', '',
    'def second(v):', '    return direct(v)', '',
    'def both(v):', '    return target(v) + second(v)', '',
    'def ping(v):', '    return pong(v) if v else second(v)', '',
    'def pong(v):', '    return ping(v)', '',
  ].join('\n'));
  fs.writeFileSync(path.join(dir, 'app', 'many.py'),
    'from app.core import popular\n\ndef near(v):\n    return popular(v)\n\n' + Array.from({ length: 120 }, (_, i) => `def bulk_${i}(v):\n    return near(v)\n`).join('\n'));
  fs.writeFileSync(path.join(dir, 'app', 'other.py'), 'def direct(v):\n    return v\n\n\ndef uses_other(v):\n    return direct(v)\n');
  fs.writeFileSync(path.join(dir, 'app', 'chain.py'),
    'def step0(v):\n    return v\n\n' + Array.from({ length: 6 }, (_, i) => `def step${i + 1}(v):\n    return step${i}(v)\n`).join('\n'));
  cg = AfyxGraph.initSync(dir);
  await cg.indexAll();
  handler = new ToolHandler(cg);
});
afterAll(() => { cg.destroy(); fs.rmSync(dir, { recursive: true, force: true }); });

describe('afyx_graph_callers depth', () => {
  it('leaves the one-level answer as it was', async () => {
    const plain = await callers({ symbol: 'target' });
    expect(plain).toMatch(/^\*\*Callers of target \(3 found\)\*\*/);
    expect(plain).not.toContain('Level');
    for (const depth of [1, 0, -2, 'x', null]) expect(await callers({ symbol: 'target', depth })).toBe(plain);
  });

  it('puts each caller at its shortest level and names the call that links it', async () => {
    const out = await callers({ symbol: 'second', depth: 3 });
    expect(level(out, 1)).toMatch(/- both:\d+ \(function\), calls at 8\n/);
    expect(level(out, 1)).toMatch(/- ping:\d+ \(function\) → second \(line 11\), pong \(line 11\)\n/);
    expect(level(out, 2)).toMatch(/- pong:\d+ \(function\) → ping \(line 14\)/);
    expect(out).toContain('3 within 3 levels');
    expect(out).not.toContain('Level 3');
  });

  it('qualifies methods and keeps links that skip a level', async () => {
    const out = await callers({ symbol: 'target', depth: 3 });
    expect(level(out, 1)).toContain('app/one.py');
    expect(level(out, 1)).toMatch(/- Box::hold:\d+ \(method\)/);
    // `both` is a direct caller that also reaches the target through `second`.
    expect(level(out, 1)).toMatch(/- both:\d+ \(function\) → target \(line 8\), second \(line 8\)/);
    expect(level(out, 2)).toMatch(/- second:\d+ \(function\) → direct \(line 5\)/);
    expect(level(out, 3)).toMatch(/- ping:\d+/);
    expect(level(out, 3)).not.toContain('both');
    expect(out).not.toContain('uses_other');
  });

  it('says when more callers exist beyond the last level, and only then', async () => {
    const note = /> More callers exist beyond level (\d)(; ask for up to 5 levels)?\.$/m;
    expect((await callers({ symbol: 'target', depth: 2 })).match(note)?.slice(1)).toEqual(['2', '; ask for up to 5 levels']);
    expect(await callers({ symbol: 'target', depth: 3 })).toMatch(note); // `pong` calls `ping`, found at level 3
    for (const depth of [4, 5]) expect(await callers({ symbol: 'target', depth })).not.toContain('beyond level');
    // `ping` and `pong` call each other: callers already listed are not "more".
    expect(await callers({ symbol: 'second', depth: 2 })).not.toContain('beyond level');
    expect((await callers({ symbol: 'step0', depth: 5 })).match(note)?.slice(1)).toEqual(['5', undefined]);
  });

  it('says what the limit hid, nearest levels first', async () => {
    const out = await callers({ symbol: 'popular', depth: 2 });
    expect(level(out, 1)).toMatch(/- near:/);
    expect(out).toContain('121 within 2 levels');
    expect(out).toMatch(/> Showing 100 of 121 callers, nearest levels first; lower `depth`/);
    expect(out.match(/^- /gm)).toHaveLength(100);
    expect(await callers({ symbol: 'popular', depth: 2, limit: 4 })).toMatch(/Showing 4 of 121 callers.*raise `limit`/);
  });

  it('keeps same-named definitions apart and honours file', async () => {
    const all = await callers({ symbol: 'direct', depth: 2 });
    expect(all.match(/\*\*Callers of direct\*\*/g)).toHaveLength(2);
    const one = await callers({ symbol: 'direct', file: 'app/other.py', depth: 5 });
    expect(one).toContain('uses_other');
    expect(one).not.toContain('second');
  });

  it('reports no callers and unknown symbols plainly', async () => {
    expect(await callers({ symbol: 'lonely', depth: 3 })).toMatch(/0 within 3 levels\n- \(no callers\)/);
    expect(await callers({ symbol: 'does_not_exist', depth: 3 })).toContain('not found');
  });

  it('caps depth at five', async () => {
    expect(await callers({ symbol: 'lonely', depth: 99 })).toContain('within 5 levels');
  });
});

describe('first line of the server instructions', () => {
  it.each([['indexed', SERVER_INSTRUCTIONS], ['no root index', SERVER_INSTRUCTIONS_NO_ROOT_INDEX]])(
    'says when to use the server within the 250 characters a deferring host shows (%s)', (_, text) => {
      const first = text.split('\n')[0]!;
      expect(first.length).toBeLessThanOrEqual(250);
      expect(first).not.toMatch(/^#/);
      expect(first).toMatch(/who calls a symbol/);
      expect(first).toMatch(/what a change affects/);
    });

  it('keeps the native-tools bypass where the host shows it', () => {
    expect(SERVER_INSTRUCTIONS.split('\n')[0]).toMatch(/your own tools are cheaper/);
  });
});
