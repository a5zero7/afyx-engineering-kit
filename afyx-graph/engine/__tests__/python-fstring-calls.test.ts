import { describe, expect, it } from 'vitest';
import { extractNativeFacts } from '../src/extraction/native/fact-extractor';
import { AfyxGraph } from '../src';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

describe('Python f-string call extraction', () => {
  it('extracts simple expressions with source positions and ignores literal or unsupported text', () => {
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
    const relevant = calls.filter(ref => ['format_value', 'total', 'fake', 'escaped', 'not_called', 'outer', 'inner', 'width'].includes(ref.referenceName));
    expect(relevant.map(ref => [ref.referenceName, ref.line, ref.column])).toEqual([
      ['format_value', 2, lines[1]!.indexOf('format_value')],
      ['total', 3, lines[2]!.indexOf('self.total')],
      ['format_value', 7, lines[6]!.indexOf('format_value')],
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
});
