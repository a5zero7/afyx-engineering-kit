import { describe, expect, it } from 'vitest';
import { extractNativeFacts } from '../src/extraction/native/fact-extractor';
import { AfyxGraph } from '../src';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

describe('Python f-string call extraction', () => {
  it('extracts replacement expressions with source positions and ignores literal text', () => {
    const lines = [
      'def render(self, value):',
      '    a = f"literal fake() {{escaped()}} {format_value(value)!r}"',
      '    b = f"{self.total():.2f}"',
      '    c = "ordinary {not_called()}"',
      '    d = f"{outer(inner())}"',
      '    e = f"{value:{width()}}"',
      '    return f"{value}{format_value(value)}"',
    ];
    const facts = extractNativeFacts('sample.py', lines.join('\n'), 'python');
    const calls = facts.unresolvedReferences.filter(ref => ref.referenceKind === 'calls');
    expect(calls.map(ref => [ref.referenceName, ref.line, ref.column])).toEqual([
      ['format_value', 2, lines[1]!.indexOf('format_value')],
      ['total', 3, lines[2]!.indexOf('self.total')],
      ['outer', 5, lines[4]!.indexOf('outer')],
      ['inner', 5, lines[4]!.indexOf('inner')],
      ['width', 6, lines[5]!.indexOf('width')],
      ['format_value', 7, lines[6]!.indexOf('format_value')],
    ]);
  });

  it('supports raw prefixes, nested delimiters, strings, debug equals and multiline fields', () => {
    const lines = [
      'def render():',
      '    a = rf"{helper()}"',
      '    b = Fr"{a.b()=!s:{width()}}"',
      '    c = f"""{ {"key": [helper()]}["key"]!r}',
      '    {(x := helper())} {fn("not_called()")} {f\'{nested()}\'}"""',
      '    d = br"{byte_literal()}"',
      '    e = suffixf"{bad_prefix()}"',
      '    z = f"{{escaped()}} {left() != right()}"',
      '    fmt = f"{value:=not_called()}"',
      '    return actual()',
    ];
    const calls = extractNativeFacts('sample.py', lines.join('\n'), 'python').unresolvedReferences
      .filter(ref => ref.referenceKind === 'calls');
    expect(calls.map(ref => [ref.referenceName, ref.line])).toEqual([
      ['helper', 2], ['a.b', 3], ['width', 3], ['helper', 4],
      ['helper', 5], ['fn', 5], ['nested', 5], ['left', 8], ['right', 8], ['actual', 10],
    ]);
  });

  it('links imported functions and self methods inside simple f-strings', async () => {
    const root = mkdtempSync(join(tmpdir(), 'afyx-fstring-'));
    let graph: AfyxGraph | undefined;
    try {
      writeFileSync(join(root, 'formatting.py'), 'def format_value(value):\n    return value\n');
      writeFileSync(join(root, 'order.py'), [
        'from formatting import format_value', '', 'class Order:',
        '    def total(self):', '        return 1', '',
        '    def render(self, value):', '        return f"{self.total()} {format_value(value)}"', '',
      ].join('\n'));
      graph = AfyxGraph.initSync(root);
      await graph.indexAll();
      for (const [file, name] of [['formatting.py', 'format_value'], ['order.py', 'Order::total']]) {
        const target = graph.getNodesInFile(file!).find(node => node.qualifiedName === name)!;
        expect(target).toBeDefined();
        expect(graph.getCallers(target.id).filter(({ edge }) => edge.kind === 'calls')
          .map(({ node }) => node.name)).toContain('render');
      }
    } finally {
      graph?.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('retains direct constructed-method calls with AST-derived positions and owners', async () => {
    const lines = [
      'class Order:', '    def save(self):', '        return 1', '',
      'class Invoice:', '    def save(self):', '        return 2', '',
      'def submit():', '    return f"{Order().save()}"', '',
      'def format_order(value):', '    return f"{value:{Order().save()}}"', '',
      'def repeated():', '    return f"{Order().save()} {Order().save()}"', '',
      'def nested():', '    return f"""{(Order()', '        .save())!r}"""', '',
      'def entry():', '    return submit()', '',
    ];
    const source = lines.join('\n');
    const facts = extractNativeFacts('orders.py', source, 'python');
    // Python ast.Call.func identifies Order and Order().save at the same
    // receiver position (including the multiline Attribute expression).
    const expected = [
      ['submit', 10, lines[9]!.indexOf('Order')],
      ['format_order', 13, lines[12]!.indexOf('Order')],
      ['repeated', 16, lines[15]!.indexOf('Order')],
      ['repeated', 16, lines[15]!.lastIndexOf('Order')],
      ['nested', 19, lines[18]!.indexOf('Order')],
    ];
    const calls = facts.unresolvedReferences.filter(ref => ref.referenceKind === 'calls');
    const methodFacts = calls.filter(ref => ref.referenceName === 'Order().save');
    expect.soft(methodFacts.map(ref => [facts.nodes.find(node => node.id === ref.fromNodeId)?.name, ref.line, ref.column]))
      .toEqual(expected);
    expect(calls.filter(ref => ref.referenceName === 'Order').map(ref => [ref.line, ref.column]))
      .toEqual(expected.map(([, line, column]) => [line, column]));

    const root = mkdtempSync(join(tmpdir(), 'afyx-fstring-chain-'));
    let graph: AfyxGraph | undefined;
    try {
      writeFileSync(join(root, 'orders.py'), source);
      graph = AfyxGraph.initSync(root);
      await graph.indexAll();
      const nodes = graph.getNodesInFile('orders.py');
      const order = nodes.find(node => node.qualifiedName === 'Order::save')!;
      const invoice = nodes.find(node => node.qualifiedName === 'Invoice::save')!;
      const callers = (id: string, depth = 1) => graph!.getCallers(id, depth)
        .filter(({ edge }) => edge.kind === 'calls').map(({ node }) => node.name).sort();
      expect.soft(callers(order.id)).toEqual(['format_order', 'nested', 'repeated', 'submit']);
      expect(callers(invoice.id)).toEqual([]);
      expect(callers(order.id, 2)).toContain('entry');
      expect([...graph.getImpactRadius(order.id, 2).nodes.values()].map(node => node.name)).toContain('entry');
      const repeated = nodes.find(node => node.name === 'repeated')!;
      expect(graph.getOutgoingEdges(repeated.id).filter(edge => edge.kind === 'calls' && edge.target === order.id)
        .map(edge => [edge.line, edge.column]).sort((a, b) => a[1]! - b[1]!))
        .toEqual([[16, 14], [16, 31]]);
    } finally {
      graph?.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('keeps ambiguous receivers, argumentful constructors and literal text outside exact method resolution', async () => {
    const plain = ['class Order:', '    def save(self):', '        return 1'];
    const invoice = ['class Invoice:', '    def save(self):', '        return 2'];
    const cases = [
      { name: 'shadowed', lines: [...plain, '', 'def submit(Order):', '    return f"{Order().save()}"'] },
      { name: 'rebound', lines: [...plain, '', 'Order = factory', '', 'def submit():', '    return f"{Order().save()}"'] },
      { name: 'decorated', lines: ['@factory', ...plain, '', 'def submit():', '    return f"{Order().save()}"'] },
      { name: 'inherited', lines: ['class Order(Base):', ...plain.slice(1), '', 'def submit():', '    return f"{Order().save()}"'] },
      { name: 'argumentful', lines: [...plain, '', 'def submit():', '    return f"{Order(1).save()}"'] },
      { name: 'qualified', lines: [...plain, '', 'def submit():', '    return f"{factory.Order().save()}"'] },
      { name: 'dynamic', lines: [...plain, '', 'def submit():', '    return f"{factory().Order().save()}"'] },
      { name: 'returned', lines: [...plain, '', 'def submit():', '    return f"{factory()().save()}"'] },
      { name: 'comprehension', lines: [...plain, '', 'def submit():', '    return f"{[Order().save() for _, Order in pairs]}"'] },
      { name: 'lambda', lines: [...plain, '', 'def submit():', '    return f"{(lambda Order: Order().save())(Invoice)}"'] },
      { name: 'nested_scope', lines: [...plain, '', 'def submit():', '    return f"{[f\'{Order().save()}\' for _, Order in pairs]}"'] },
      { name: 'escaped', lines: [...plain, '', 'def submit():', '    return f"{{Order().save()}}"'] },
      { name: 'literal', lines: [...plain, '', 'def submit():', '    return f"{\'Order().save()\'}"'] },
      { name: 'malformed', lines: [...plain, '', 'def submit():', '    return f"{Order().save(}"'] },
    ];
    const root = mkdtempSync(join(tmpdir(), 'afyx-fstring-negative-'));
    let graph: AfyxGraph | undefined;
    try {
      for (const { name, lines } of cases) {
        const source = [...invoice, '', ...lines, ''].join('\n');
        const file = `${name}.py`;
        writeFileSync(join(root, file), source);
        const constructed = extractNativeFacts(file, source, 'python').unresolvedReferences
          .filter(ref => ref.referenceKind === 'calls' && ref.referenceName === 'Order().save');
        // The resolver alone decides whether a syntactically direct call has
        // a trustworthy class binding. Other receiver shapes never enter it.
        expect(constructed, name).toHaveLength(['shadowed', 'rebound', 'decorated', 'inherited'].includes(name) ? 1 : 0);
      }
      graph = AfyxGraph.initSync(root);
      await graph.indexAll();
      for (const { name } of cases) {
        const submit = graph.getNodesInFile(`${name}.py`).find(node => node.name === 'submit')!;
        expect(submit, name).toBeDefined();
        expect(graph.getCallees(submit.id).filter(({ edge, node }) => edge.kind === 'calls' && node.name === 'save'), name)
          .toEqual([]);
      }
    } finally {
      graph?.close();
      rmSync(root, { recursive: true, force: true });
    }
  });
});
