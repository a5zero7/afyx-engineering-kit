/** Calls to a Python name that a package `__init__.py` passes on belong to its declaration. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { AfyxGraph } from '../src';
import { ToolHandler } from '../src/mcp/tools';

const FILES: Record<string, string> = {
  'lib/core/impl.py': 'def scale(x):\n    return x\n\n\ndef only_scripts():\n    return 0\n',
  'lib/core/data.py': 'class Data:\n    @classmethod\n    def load_all(cls):\n        return cls()\n',
  'lib/core/__init__.py': 'from .data import Data\nfrom .impl import (  # public names\n    scale, only_scripts,\n)\nfrom .impl import scale as resize\n',
  'lib/__init__.py': 'from .core import scale\n',
  'deep.py': 'def inner():\n    return 1\n\n\ndef outer():\n    return inner()\n',
  'lib/loop_a.py': 'from .loop_b import ghost\n',
  'lib/loop_b.py': 'from .loop_a import ghost\n',
  // Same name, unrelated: every wrong guess lands here.
  'other/shapes.py': 'def scale(x):\n    return 0\n\n\ndef resize(x):\n    return 0\n\n\ndef ghost():\n    return 0\n',
  'app.py': [
    'import lib', 'from lib import core, loop_a', 'from lib.core import scale', 'from lib.core import resize', '', '',
    'def through_name():', '    return scale(1)', '', '',
    'def through_alias():', '    return resize(1)', '', '',
    'def through_package():', '    return core.scale(1)', '', '',
    'def through_two_packages():', '    return lib.scale(1)', '', '',
    'def through_cycle():', '    return loop_a.ghost()', '', '',
    'def through_class():', '    return core.Data.load_all()', '', '',
    'class Box:', '    def scale(self):', '        return scale(2)', '',
  ].join('\n'),
  'run.py': 'from lib.core import scale, only_scripts; from deep import outer\n\nscale(3)\nif __name__ == "__main__":\n    only_scripts()\nouter()\n',
};

describe('Python package re-exports', () => {
  let dir: string;
  let graph: AfyxGraph;
  let tool: (name: string, args: Record<string, unknown>) => Promise<string>;
  const callers = (name: string, file: string): string[] => {
    const target = graph.getNodesByName(name).find((node) => node.filePath === file)!;
    return graph.getCallers(target.id).filter(({ edge }) => edge.kind === 'calls').map(({ node }) => node.name).sort();
  };

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'afyx-graph-reexport-'));
    for (const [name, text] of Object.entries(FILES)) {
      fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
      fs.writeFileSync(path.join(dir, name), text);
    }
    graph = await AfyxGraph.init(dir, { index: true });
    const handler = new ToolHandler(graph);
    tool = async (name, args) => (await handler.execute(name, args)).content[0]!.text;
  });
  afterAll(() => { graph.close(); fs.rmSync(dir, { recursive: true, force: true }); });

  it('follows the name, an alias, the package and a chain of packages to the declaration', () => {
    expect(callers('scale', 'lib/core/impl.py')).toEqual(
      ['run.py', 'scale', 'through_alias', 'through_name', 'through_package', 'through_two_packages']);
  });

  it('never links them to an unrelated symbol of the same name', () => {
    expect(callers('scale', 'other/shapes.py')).toEqual([]);
    expect(callers('resize', 'other/shapes.py')).toEqual([]);
    expect(callers('scale', 'app.py')).toEqual([]);
  });

  it('does not stop at a re-exported class when one of its methods is called', () => {
    expect(callers('load_all', 'lib/core/data.py')).toEqual(['through_class']);
  });

  it('stops on an import cycle', () => expect(callers('ghost', 'other/shapes.py')).not.toContain('app.py'));

  it('reports calls outside any function apart from the callers', async () => {
    const one = await tool('afyx_graph_callers', { symbol: 'scale', file: 'lib/core/impl.py' });
    expect(one).toContain('(5 found)');
    expect(one).toContain('> Also called at module level, outside any function: run.py:3');
    expect(await tool('afyx_graph_callers', { symbol: 'scale', file: 'lib/core/impl.py', depth: 3 }))
      .toContain('outside any function: run.py:3');
    // Reached through another function: the note names the function that is called.
    expect(await tool('afyx_graph_callers', { symbol: 'inner', depth: 3 })).toContain('run.py:6 → outer');
    expect(await tool('afyx_graph_callers', { symbol: 'scale' })).toContain('run.py:3');
    expect(await tool('afyx_graph_callees', { symbol: 'through_name' })).not.toContain('module level');
  });

  it('does not say "no callers" about a function only a script calls', async () => {
    for (const args of [{}, { depth: 3 }]) {
      const text = await tool('afyx_graph_callers', { symbol: 'only_scripts', ...args });
      expect(text).toContain('run.py:5');
      expect(text.toLowerCase()).not.toContain('no callers');
    }
    expect(await tool('afyx_graph_explore', { query: 'who calls only_scripts' })).toContain('run.py:5');
  });

  it('takes a plain word as the symbol for certain only next to the file that defines it', async () => {
    const answer = await tool('afyx_graph_explore', { query: 'Which functions are affected if scale in lib/core/impl.py changes?' });
    expect(answer).toContain('**Callers of scale**');
    expect(answer).toContain('through_package');
    for (const query of ['What is affected if scale changes?', 'What is affected if anything in lib/core/impl.py changes?', 'What is affected if scale in lib/core/data.py changes?']) {
      expect(await tool('afyx_graph_explore', { query })).toContain('**Exploration:');
    }
    // "scale" may be the subject or the function: the callers come with the explore answer.
    expect(await tool('afyx_graph_explore', { query: 'What is affected if scale changes?' })).toMatch(/Exploration:[^]*Callers of scale[^]*through_package[^]*Source Code/);
  });
});
