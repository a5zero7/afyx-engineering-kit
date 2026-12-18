import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import AfyxGraph from '../src/index';

describe('Python false-edge guards: member calls, external aliases, shadowing, ambiguous receivers', () => {
  let temp: string;
  let graph: AfyxGraph | undefined;

  beforeEach(() => {
    temp = fs.mkdtempSync(path.join(os.tmpdir(), 'afyx-py-false-edge-'));
  });

  afterEach(() => {
    graph?.close();
    fs.rmSync(temp, { recursive: true, force: true });
  });

  it('does not link non-identifier member calls (string literal, subscript) to same-named module functions', async () => {
    fs.writeFileSync(path.join(temp, 'defs.py'), [
      'def join(items): return ",".join(items)',
      'def get(key): return key',
      'def lower(text): return text',
    ].join('\n'));
    fs.writeFileSync(path.join(temp, 'caller.py'), [
      'def run(data, text):',
      '    a = "\\n".join(["x", "y"])',
      '    b = data["k"].get("v")',
      '    c = text[-1].lower()',
      '    return a, b, c',
    ].join('\n'));

    graph = AfyxGraph.initSync(temp);
    await graph.indexAll();
    const runNode = graph.searchNodes('run').map((r) => r.node).find((n) => n.filePath === 'caller.py');
    expect(runNode).toBeDefined();
    const callees = graph.getCallees(runNode!.id).map((c) => c.node.name);
    expect(callees).not.toContain('join');
    expect(callees).not.toContain('get');
    expect(callees).not.toContain('lower');
  });

  it('blocks external/stdlib module-qualified calls while preserving in-repo imported aliases', async () => {
    fs.writeFileSync(path.join(temp, 'math_local.py'), 'def seed(x): return x + 1\ndef array(x): return [x]\n');
    fs.writeFileSync(path.join(temp, 'local_mod.py'), 'def compute(v): return v * 2\n');
    fs.writeFileSync(path.join(temp, 'app.py'), [
      'import random',
      'import numpy as np',
      'import local_mod as lm',
      '',
      'def execute(val):',
      '    random.seed(42)',
      '    arr = np.array([val])',
      '    return lm.compute(val)',
    ].join('\n'));

    graph = AfyxGraph.initSync(temp);
    await graph.indexAll();
    const execNode = graph.searchNodes('execute').map((r) => r.node).find((n) => n.filePath === 'app.py');
    expect(execNode).toBeDefined();
    const callees = graph.getCallees(execNode!.id).map((c) => c.node.name);
    expect(callees).toContain('compute');
    expect(callees).not.toContain('seed');
    expect(callees).not.toContain('array');
  });

  it('prevents cross-file leakage on parameter/local shadowing while keeping nested functions and constructors', async () => {
    fs.writeFileSync(path.join(temp, 'other.py'), [
      'def field(x): return x',
      'def transform(x): return x',
      'class UnrelatedWidget:',
      '    def render_badge(self): return "badge"',
    ].join('\n'));
    fs.writeFileSync(path.join(temp, 'main.py'), [
      'class LocalBox:',
      '    def open_box(self): return 1',
      '',
      'def shadowed_param(field):',
      '    return field(1)',
      '',
      'def shadowed_local():',
      '    transform = lambda v: v',
      '    return transform(2)',
      '',
      'def with_nested_and_ctor(mystery):',
      '    def inner_helper(): return 3',
      '    a = inner_helper()',
      '    b = LocalBox().open_box()',
      '    c = mystery.render_badge()',
      '    return a, b, c',
    ].join('\n'));

    graph = AfyxGraph.initSync(temp);
    await graph.indexAll();

    const pNode = graph.searchNodes('shadowed_param').map((r) => r.node).find((n) => n.filePath === 'main.py');
    expect(graph.getCallees(pNode!.id).map((c) => c.node.name)).not.toContain('field');

    const lNode = graph.searchNodes('shadowed_local').map((r) => r.node).find((n) => n.filePath === 'main.py');
    expect(graph.getCallees(lNode!.id).map((c) => c.node.name)).not.toContain('transform');

    const nNode = graph.searchNodes('with_nested_and_ctor').map((r) => r.node).find((n) => n.filePath === 'main.py');
    const nCallees = graph.getCallees(nNode!.id).map((c) => c.node.name);
    expect(nCallees).toContain('inner_helper');
    expect(nCallees).toContain('open_box');
    expect(nCallees).not.toContain('render_badge');
  });
});
