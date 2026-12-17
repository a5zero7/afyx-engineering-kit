import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { AfyxGraph } from '../src';
import { extractNativeFacts } from '../src/extraction/native/fact-extractor';
import { matchPythonConstructedMethod } from '../src/resolution/name-matcher';
import type { ResolutionContext, UnresolvedRef } from '../src/resolution/types';

describe('Python constructed method calls', () => {
  let root: string;
  let graph: AfyxGraph | undefined;
  beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'afyx-constructed-')); });
  afterEach(() => { graph?.close(); fs.rmSync(root, { recursive: true, force: true }); });

  it('links a direct constructor call to its own method without linking a different class', async () => {
    fs.writeFileSync(path.join(root, 'orders.py'), [
      'class Order:', '    def save(self):', '        return 1', '',
      'class Invoice:', '    def save(self):', '        return 2', '',
      'def submit():', '    return Order().save()', '',
    ].join('\n'));
    graph = AfyxGraph.initSync(root);
    await graph.indexAll();
    const callers = (name: string) => {
      const method = graph!.getNodesInFile('orders.py').find(n => n.qualifiedName === name)!;
      expect(method).toBeDefined();
      return graph!.getCallers(method.id).filter(({ edge }) => edge.kind === 'calls').map(({ node }) => node.name);
    };
    expect(callers('Order::save')).toContain('submit');
    expect(callers('Invoice::save')).not.toContain('submit');
  });

  it('does not infer through shadowed, decorated or inherited constructors', () => {
    const variants = [
      ['class Order:', '    def save(self):', '        pass', '', 'def submit(Order):', '    return Order().save()'],
      ['@factory', 'class Order:', '    def save(self):', '        pass', '', 'def submit():', '    return Order().save()'],
      ['class Order(Base):', '    def save(self):', '        pass', '', 'def submit():', '    return Order().save()'],
      ['from factory import Order', '', 'def submit():', '    return Order().save()'],
      ['class Order:', '    def save(self):', '        pass', '', 'class Order:', '    def save(self):', '        pass'],
    ];
    for (const lines of variants) {
      const source = lines.join('\n');
      const nodes = extractNativeFacts('orders.py', source, 'python').nodes;
      const context = { getNodesInFile: () => nodes, readFile: () => source } as unknown as ResolutionContext;
      const ref = { language: 'python', referenceKind: 'calls', referenceName: 'Order().save', filePath: 'orders.py' } as UnresolvedRef;
      expect(matchPythonConstructedMethod(ref, context)).toBeNull();
    }
  });

  it('keeps argumentful constructors and textual shadow signals outside exact resolution', () => {
    const source = 'class Order:\n    def save(self):\n        pass\n\ndef submit():\n    # Order = factory\n    return Order().save()';
    const nodes = extractNativeFacts('orders.py', source, 'python').nodes;
    const context = { getNodesInFile: () => nodes, readFile: () => source } as unknown as ResolutionContext;
    const ref = { language: 'python', referenceKind: 'calls', referenceName: 'Order().save', filePath: 'orders.py' } as UnresolvedRef;
    expect(matchPythonConstructedMethod(ref, context)).toBeNull();
    expect(matchPythonConstructedMethod({ ...ref, referenceName: 'Order(arg).save' }, context)).toBeNull();
  });
});
