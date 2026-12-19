/** Which definition a Python `self.m()` or bare `m()` call belongs to when several share the name. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { AfyxGraph } from '../src';

const FILES: Record<string, string> = {
  'tax.py': 'def normalize(x):\n    return x\n',
  'order.py': [
    'from tax import normalize', '', '',
    'class Order:',
    '    def total(self):', '        return 1', '',
    '    def normalize(self):', '        return 2', '',
    '    def save(self):', '        self.total()', '        return self.normalize()', '',
    '    def bare(self):', '        return normalize(3)', '',
    '    async def later(self):', '        def inner():', '            return self.total()', '        return inner()', '', '',
    'class Invoice:',
    '    def total(self):', '        return 0', '',
    '    def close(self):', '        return self.total()', '', '',
    'class Child(Order):',
    '    def again(self):', '        return self.save()', '',
  ].join('\n'),
  'other.py': 'class Remote:\n    def fetch_all(self):\n        return 1\n',
  'use.py': 'from vendor import fetch_all\n\n\ndef run(fetch_one):\n    fetch_all()\n    return fetch_one()\n',
  'geometry/plots.py': 'class Plot:\n    def f(self):\n        return 1\n',
  'bench/speed.py': 'def f(x):\n    return x\n',
  'geometry/maths.py': 'def solve(f):\n    return f(1)\n',
  'geometry/imports_f.py': 'from bench.speed import f\n\n\ndef apply():\n    return f(1)\n',
  'typed.py': 'from typing import overload\n\n\n@overload\ndef fetch(x: int) -> int: ...\n@overload\ndef fetch(x: str) -> str: ...\ndef fetch(x):\n    return x\n',
  'api.py': 'from typed import fetch\n\n\nclass Api:\n    def fetch(self):\n        return fetch(1)\n',
  'geometry/missing_f.py': 'from vendor.maths import f\n\n\ndef guess():\n    return f(1)\n',
  'remote_one.py': 'class One:\n    def fetch_one(self):\n        return 1\n',
  // The shape ANTLR generates: one context class per rule, nested in the parser,
  // each with an accessor named like the parser's own rule method.
  'parser.py': [
    'class Parser:',
    '    class StatContext:',
    '        def expr(self):', '            return 1', '',
    '    def stat(self):', '        return self.expr()', '',
    '    def expr(self):', '        return 2', '',
    '    class ExprContext:',
    '        def expr(self):', '            return 3', '',
    '        def inner(self):', '            return self.expr()', '',
  ].join('\n'),
};

describe('Python call targets', () => {
  let dir: string;
  let graph: AfyxGraph;
  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'afyx-graph-self-'));
    for (const [name, text] of Object.entries(FILES)) {
      fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
      fs.writeFileSync(path.join(dir, name), text);
    }
    graph = await AfyxGraph.init(dir, { index: true });
  });
  afterEach(() => { graph.close(); fs.rmSync(dir, { recursive: true, force: true }); });

  const callersOf = (file: string, qualifiedName: string) => {
    const target = graph.getNodesInFile(file).find((node) => node.qualifiedName === qualifiedName)!;
    expect(target, `${file} ${qualifiedName}`).toBeDefined();
    return graph.getCallers(target.id).filter(({ edge }) => edge.kind === 'calls').map(({ node }) => node.name).sort();
  };

  it('links self.m() to the class that encloses the call', () => {
    expect(callersOf('order.py', 'Invoice::total')).toEqual(['close']);
    expect(callersOf('order.py', 'Order::total')).toContain('save');
    expect(callersOf('order.py', 'Order::total')).not.toContain('close');
  });

  it('prefers the own method over an imported function, and keeps the bare call on the import', () => {
    expect(callersOf('order.py', 'Order::normalize')).toEqual(['save']);
    expect(callersOf('tax.py', 'normalize')).toEqual(['bare']);
  });

  it('links self.m() to the class itself, not to a same-named method of a class nested in it', () => {
    const expr = graph.getNodesInFile('parser.py').filter((node) => node.kind === 'method' && node.name === 'expr')
      .sort((a, b) => a.startLine - b.startLine);
    expect(expr.map((node) => node.startLine)).toEqual([3, 9, 13]);
    const callers = (line: number) => graph.getCallers(expr.find((node) => node.startLine === line)!.id)
      .filter(({ edge }) => edge.kind === 'calls').map(({ node }) => node.name);
    expect(callers(9)).toEqual(['stat']);
    expect(callers(13)).not.toContain('stat');
    expect(callers(3)).not.toContain('stat');
  });

  it('still finds an inherited method by name', () => {
    expect(callersOf('order.py', 'Order::save')).toEqual(['again']);
  });

  it('never links a bare call to a method of another file', () => {
    expect(callersOf('other.py', 'Remote::fetch_all')).toEqual([]);
    expect(callersOf('remote_one.py', 'One::fetch_one')).toEqual([]);
  });

  it('follows the import when a method of the calling file has the same name', () => {
    const targets = graph.getNodesInFile('typed.py').filter((node) => node.name === 'fetch');
    expect(targets.flatMap((node) => graph.getCallers(node.id)).filter(({ edge }) => edge.kind === 'calls').map(({ node }) => node.qualifiedName)).toEqual(['Api::fetch']);
    expect(callersOf('api.py', 'Api::fetch')).toEqual([]);
  });

  it('does not replace a rejected method with an unrelated function of the same name', () => {
    expect(callersOf('geometry/plots.py', 'Plot::f')).toEqual([]);
    expect(callersOf('bench/speed.py', 'f')).toEqual(['apply']);
  });
});
