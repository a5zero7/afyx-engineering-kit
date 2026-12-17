import { EXTRACTION_VERSION } from '../src/extraction/extraction-version';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import AfyxGraph from '../src/index';
import { extractNativeFacts } from '../src/extraction/native/fact-extractor';

const wizard = [
  'from odoo import _, models',
  'class Wizard(models.Model):',
  '    def notify(self, shortage):',
  '        return {',
  '            "title": _("Incomplete") if shortage else _("Complete"),',
  '            "next": {"type": "close"},',
  '        }',
].join('\n');

describe('Python imported translation function and class declarations', () => {
  it('does not extract a conditional translation call followed by a dict as a method', () => {
    const result = extractNativeFacts('wizard.py', wizard, 'python');
    expect(result.nodes).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'class', name: 'Wizard', startLine: 2 }),
      expect.objectContaining({ kind: 'method', name: 'notify', startLine: 3 }),
    ]));
    expect(result.nodes.filter(node => node.kind === 'method' && node.name === '_')).toEqual([]);
  });

  it('keeps real decorated, async, nested, and underscore-named definitions', () => {
    const source = [
      'class Outer:',
      '    @decorator',
      '    def normal(self):',
      '        return {"message": _("x"), "next": {"type": "close"}}',
      '    async def async_method(self):',
      '        return await fetch()',
      '    def _(self):',
      '        return 1',
      '    class Inner:',
      '        def nested(self):',
      '            return 2',
    ].join('\n');
    const result = extractNativeFacts('positive.py', source, 'python');
    for (const [name, line] of [['normal', 3], ['async_method', 5], ['_', 7], ['nested', 10]] as const) {
      expect(result.nodes).toContainEqual(expect.objectContaining({ kind: 'method', name, startLine: line }));
    }
    expect(result.nodes.filter(node => node.kind === 'method' && node.name === '_')).toHaveLength(1);
  });
});

describe('Graph resolution for imported external translation', () => {
  let temp: string;
  let graph: AfyxGraph | undefined;
  beforeEach(() => { temp = fs.mkdtempSync(path.join(os.tmpdir(), 'afyx-python-translation-')); });
  afterEach(() => { graph?.close(); fs.rmSync(temp, { recursive: true, force: true }); });

  it('does not link imported Odoo translation to a synthetic declaration in another file', async () => {
    fs.writeFileSync(path.join(temp, 'wizard.py'), wizard);
    fs.writeFileSync(path.join(temp, 'partner.py'), [
      'from odoo import _, models',
      'class Partner(models.Model):',
      '    def helper(self):',
      '        return True',
      '    def create(self):',
      '        if self.helper():',
      '            return _("forbidden")',
    ].join('\n'));
    graph = AfyxGraph.initSync(temp);
    await graph.indexAll();
    const target = graph.searchNodes('create').map(result => result.node).find(node => node.name === 'create' && node.filePath === 'partner.py');
    expect(target).toBeDefined();
    const callees = graph.getCallees(target!.id).map(item => item.node.name);
    expect(callees).toContain('helper');
    expect(callees).not.toContain('_');
  });

  it('does not link imported Odoo translation to a genuine unrelated class method', async () => {
    fs.writeFileSync(path.join(temp, 'unrelated.py'), [
      'class Unrelated:',
      '    def _(self, value):',
      '        return value',
    ].join('\n'));
    fs.writeFileSync(path.join(temp, 'partner.py'), [
      'from odoo import _, models',
      'class Partner(models.Model):',
      '    def create(self):',
      '        return _("forbidden")',
    ].join('\n'));
    graph = AfyxGraph.initSync(temp);
    await graph.indexAll();
    const target = graph.searchNodes('create').map(result => result.node).find(node => node.name === 'create' && node.filePath === 'partner.py');
    expect(target).toBeDefined();
    const callees = graph.getCallees(target!.id).map(item => item.node.name);
    expect(callees).not.toContain('_');
  });

  it('does not link imported Odoo translation to a genuine unrelated module function', async () => {
    fs.writeFileSync(path.join(temp, 'unrelated.py'), 'def _(value):\n    return value\n');
    fs.writeFileSync(path.join(temp, 'partner.py'), [
      'from odoo import _',
      'class Partner:',
      '    def create(self):',
      '        return _("forbidden")',
    ].join('\n'));
    graph = AfyxGraph.initSync(temp);
    await graph.indexAll();
    const target = graph.searchNodes('create').map(result => result.node).find(node => node.name === 'create' && node.filePath === 'partner.py');
    expect(target).toBeDefined();
    expect(graph.getCallees(target!.id).map(item => item.node.name)).not.toContain('_');
  });

  it('does not link an aliased external import to an unrelated same-name function', async () => {
    fs.writeFileSync(path.join(temp, 'unrelated.py'), 'def translate(value):\n    return value\n');
    fs.writeFileSync(path.join(temp, 'partner.py'), [
      'from odoo import _ as translate',
      'class Partner:',
      '    def create(self):',
      '        return translate("forbidden")',
    ].join('\n'));
    graph = AfyxGraph.initSync(temp);
    await graph.indexAll();
    const target = graph.searchNodes('create').map(result => result.node).find(node => node.name === 'create' && node.filePath === 'partner.py');
    expect(target).toBeDefined();
    expect(graph.getCallees(target!.id).map(item => item.node.name)).not.toContain('translate');
  });

  it('keeps a resolvable in-repository Python import', async () => {
    fs.writeFileSync(path.join(temp, 'helpers.py'), 'def translate(value):\n    return value\n');
    fs.writeFileSync(path.join(temp, 'partner.py'), [
      'from helpers import translate',
      'class Partner:',
      '    def create(self):',
      '        return translate("value")',
    ].join('\n'));
    graph = AfyxGraph.initSync(temp);
    await graph.indexAll();
    const target = graph.searchNodes('create').map(result => result.node).find(node => node.name === 'create' && node.filePath === 'partner.py');
    expect(target).toBeDefined();
    expect(graph.getCallees(target!.id).map(item => [item.node.name, item.node.filePath])).toContainEqual(['translate', 'helpers.py']);
  });

  it('keeps a same-file definition that shadows an earlier external import', async () => {
    fs.writeFileSync(path.join(temp, 'partner.py'), [
      'from odoo import _',
      'def _(value):',
      '    return value',
      'class Partner:',
      '    def create(self):',
      '        return _("value")',
    ].join('\n'));
    graph = AfyxGraph.initSync(temp);
    await graph.indexAll();
    const target = graph.searchNodes('create').map(result => result.node).find(node => node.name === 'create' && node.filePath === 'partner.py');
    expect(target).toBeDefined();
    expect(graph.getCallees(target!.id).map(item => [item.node.name, item.node.filePath])).toContainEqual(['_', 'partner.py']);
  });

  it('keeps an in-repository import re-exported by a Python package', async () => {
    fs.mkdirSync(path.join(temp, 'helpers'));
    fs.writeFileSync(path.join(temp, 'helpers', '__init__.py'), 'from .core import translate\n');
    fs.writeFileSync(path.join(temp, 'helpers', 'core.py'), 'def translate(value):\n    return value\n');
    fs.writeFileSync(path.join(temp, 'partner.py'), [
      'from helpers import translate',
      'class Partner:',
      '    def create(self):',
      '        return translate("value")',
    ].join('\n'));
    graph = AfyxGraph.initSync(temp);
    await graph.indexAll();
    const target = graph.searchNodes('create').map(result => result.node).find(node => node.name === 'create' && node.filePath === 'partner.py');
    expect(target).toBeDefined();
    expect(graph.getCallees(target!.id).map(item => [item.node.name, item.node.filePath])).toContainEqual(['translate', 'helpers/core.py']);
  });

  it('keeps a local Odoo add-on imported through the odoo.addons namespace', async () => {
    fs.mkdirSync(path.join(temp, 'ijp_helpers'));
    fs.writeFileSync(path.join(temp, 'ijp_helpers', 'models.py'), 'def translate(value):\n    return value\n');
    fs.writeFileSync(path.join(temp, 'partner.py'), [
      'from odoo.addons.ijp_helpers.models import translate',
      'class Partner:',
      '    def create(self):',
      '        return translate("value")',
    ].join('\n'));
    graph = AfyxGraph.initSync(temp);
    await graph.indexAll();
    const target = graph.searchNodes('create').map(result => result.node).find(node => node.name === 'create' && node.filePath === 'partner.py');
    expect(target).toBeDefined();
    expect(graph.getCallees(target!.id).map(item => [item.node.name, item.node.filePath])).toContainEqual(['translate', 'ijp_helpers/models.py']);
  });

  it('marks an Alpha.8 extraction-v29 index stale until it is rebuilt', async () => {
    fs.writeFileSync(path.join(temp, 'wizard.py'), wizard);
    graph = AfyxGraph.initSync(temp);
    await graph.indexAll();
    (graph as any).queries.setMetadata('indexed_with_extraction_version', '29');
    await graph.close();
    graph = await AfyxGraph.open(temp);
    expect(graph.getIndexBuildInfo().extractionVersion).toBe(29);
    expect(graph.isIndexStale()).toBe(true);
    await graph.indexAll();
    expect(graph.getIndexBuildInfo().extractionVersion).toBe(EXTRACTION_VERSION);
    expect(graph.isIndexStale()).toBe(false);
  });
});

describe('Python strings and wrapped imports', () => {
  let temp: string;
  let graph: AfyxGraph | undefined;
  beforeEach(() => { temp = fs.mkdtempSync(path.join(os.tmpdir(), 'afyx-python-source-')); });
  afterEach(() => { graph?.close(); fs.rmSync(temp, { recursive: true, force: true }); });
  const functions = (source: string) => extractNativeFacts('strings.py', source, 'python').nodes
    .filter((node) => node.kind === 'function' || node.kind === 'method').map((node) => node.name);

  it('keeps every definition after strings that look like comments or quotes', () => {
    expect(functions([
      'class Card:', '    """', '    Internal URLs like "http://0.0.0.0:8001/" or "http://localhost/" are wrong. Don\'t use them.', '    """',
      '    def first(self):', "        '''It's a \"half\" quote: \" and /* not a comment '''", '        return 7 // 2', '',
      'def second(x):', '    pattern = r"\\"', '    text = "a\\', 'def not_code(): b"', '    return text', '',
      'def third():', '    broken = "unfinished', '',
      'def fourth():', '    return """', 'def also_not_code():', '"""', '',
    ].join('\n'))).toEqual(['first', 'second', 'third', 'fourth']);
  });

  it('links wrapped imports and dotted module calls to the module they name', async () => {
    fs.mkdirSync(path.join(temp, 'pkg'));
    fs.writeFileSync(path.join(temp, 'pkg', '__init__.py'), '');
    fs.writeFileSync(path.join(temp, 'pkg', 'utils.py'), 'def now():\n    return 1\n');
    fs.writeFileSync(path.join(temp, 'pkg', 'other.py'), 'def now():\n    return 2\n');
    fs.writeFileSync(path.join(temp, 'wrapped.py'), ['from pkg.utils import (', '    missing,  # kept (for now), see', '    now,', ')', '', 'def wrapped():', '    return now()', ''].join('\n'));
    fs.writeFileSync(path.join(temp, 'continued.py'), ['from pkg.utils import missing, \\', '    now as clock', '', 'def continued():', '    return clock()', ''].join('\n'));
    fs.writeFileSync(path.join(temp, 'dotted.py'), ['import pkg', 'import pkg.other', 'import pkg as p', '', 'def dotted():', '    return pkg.utils.now()', '',
      'def aliased():', '    return p.utils.now()', '', 'def unknown():', '    return pkg.absent.now()', '', 'def late():', '    import pkg.utils as u', '    return u.now()', '', 'def other():', '    return pkg.other.now()', ''].join('\n'));
    graph = AfyxGraph.initSync(temp);
    await graph.indexAll();
    const callers = (file: string) => {
      const target = graph!.searchNodes('now').map((result) => result.node).find((node) => node.name === 'now' && node.filePath === file)!;
      return graph!.getCallers(target.id).filter(({ edge }) => edge.kind === 'calls').map(({ node }) => node.name).sort();
    };
    expect(callers('pkg/utils.py')).toEqual(['aliased', 'continued', 'dotted', 'late', 'wrapped']);
    expect(callers('pkg/other.py')).toEqual(['other']);
  });
});

describe('Depth-bounded relations', () => {
  let temp: string;
  let graph: AfyxGraph | undefined;
  beforeEach(() => { temp = fs.mkdtempSync(path.join(os.tmpdir(), 'afyx-depth-')); });
  afterEach(() => { graph?.close(); fs.rmSync(temp, { recursive: true, force: true }); });

  it('never loses a caller because a longer route reached it first', async () => {
    // target <- long <- shared <- top <- beyond, and target <- shared directly: top is two hops away.
    fs.writeFileSync(path.join(temp, 'chain.py'), [
      'def target():', '    return 1', '', 'def long():', '    return target()', '',
      'def shared():', '    long()', '    return target()', '', 'def top():', '    return shared()', '', 'def beyond():', '    return top()', '',
    ].join('\n'));
    graph = AfyxGraph.initSync(temp);
    await graph.indexAll();
    const target = graph.searchNodes('target').map((result) => result.node).find((node) => node.name === 'target')!;
    const callers = (depth: number) => graph!.getCallers(target.id, depth).map(({ node }) => node.name).filter((name) => !name.endsWith('.py')).sort();
    const impact = (depth: number) => [...graph!.getImpactRadius(target.id, depth).nodes.values()].map((node) => node.name).filter((name) => !name.endsWith('.py')).sort();
    expect(callers(1)).toEqual(['long', 'shared']);
    expect(callers(2)).toEqual(['long', 'shared', 'top']);
    expect(callers(3)).toEqual(['beyond', 'long', 'shared', 'top']);
    expect(impact(1)).toEqual(['long', 'shared', 'target']);
    expect(impact(2)).toEqual(['long', 'shared', 'target', 'top']);
    expect(impact(3)).toEqual(['beyond', 'long', 'shared', 'target', 'top']);
  });
});

describe('Python function extent', () => {
  let temp: string;
  let graph: AfyxGraph | undefined;
  beforeEach(() => { temp = fs.mkdtempSync(path.join(os.tmpdir(), 'afyx-python-extent-')); });
  afterEach(() => { graph?.close(); fs.rmSync(temp, { recursive: true, force: true }); });

  it('attributes calls to the function that makes them, whatever its layout', async () => {
    fs.writeFileSync(path.join(temp, 'base.py'), 'def target(x):\n    return x\n');
    fs.writeFileSync(path.join(temp, 'use.py'), [
      'from base import target', '', '',
      'async def plain_async(x):', '    return target(x)', '', '',
      'def wrapped(', '    x,', '    y=(1, 2),', ') -> int:', '    value = target(x)', '    return value', '', '',
      '@router.post("/x")', 'async def wrapped_async(', '    x,', '):', '    return target(x)', '', '',
      'def commented(x):', '    y = x', '# disabled = 1', '    return target(y)', '', '',
      '# Belongs to the next function.', 'def documented(x):', '    return target(x)', '', '',
      'class Service:', '    async def method(self, x):', '        async def inner():', '            return target(x)', '', '        return {"seconds": dict(seconds=target(x))}', '',
      '    def wrapped_method(', '        self,', '        x,', '    ):', '        return target(x)', '',
      '    limit = 1', '', '',
      'def outside():', '    return 1', '',
    ].join('\n'));
    graph = AfyxGraph.initSync(temp);
    await graph.indexAll();
    const target = graph.searchNodes('target').map((result) => result.node).find((node) => node.filePath === 'base.py')!;
    const callers = graph.getCallers(target.id).filter(({ edge }) => edge.kind === 'calls').map(({ node }) => `${node.kind} ${node.name}`).sort();
    expect(callers).toEqual(['function commented', 'function documented', 'function plain_async', 'function wrapped', 'function wrapped_async',
      'method inner', 'method method', 'method wrapped_method']);
    const extent = (name: string) => { const node = graph!.searchNodes(name).map((result) => result.node).find((item) => item.name === name)!; return [node.startLine, node.endLine]; };
    expect(extent('wrapped')).toEqual([8, 13]);
    expect(extent('commented')).toEqual([23, 26]);
    expect(extent('Service')).toEqual([34, 47]);
  });
});
