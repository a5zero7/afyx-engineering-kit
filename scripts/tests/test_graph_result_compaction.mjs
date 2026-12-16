import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { compactGraphResult, compactJsonText, createInstalledHostAdapters } from '../afyx-host-adapters.mjs';
import { projectWorkflowEnvelope } from '../afyx-host-bridge.mjs';

const value = { symbol: 'a "quoted" name', affected: [{ filePath: 'src/a b.js', startLine: 2 }], note: 'two  spaces\nand a line', empty: [], none: null };

test('only indentation is removed, and text that is not JSON is left alone', () => {
  const compact = compactJsonText(`${JSON.stringify(value, null, 2)}\n`);
  assert.deepEqual(JSON.parse(compact), value);
  assert.equal(compact, JSON.stringify(value));
  for (const text of ['', '{"cut": ', 'No callers found']) assert.equal(compactJsonText(text), text);
});

test('the installed Graph adapter returns the compact form for impact and callers', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'afyx-compact-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const entry = join(root, 'graph/current/lib/dist/bin/afyx-graph.js');
  mkdirSync(dirname(entry), { recursive: true });
  writeFileSync(entry, `process.stdout.write(JSON.stringify(${JSON.stringify(value)}, null, 2) + '\\n');\n`);
  const adapter = createInstalledHostAdapters({ installRoot: root, projectRoot: root, environment: {} })['afyx-graph'];
  for (const taskType of ['impact', 'callers']) {
    const result = await adapter({ taskType, payload: { symbol: 'a' } });
    assert.equal(result.status, 'SUCCESS', result.reason);
    assert.equal(result.output, JSON.stringify(value));
    assert.equal(result.contextBytes, Buffer.byteLength(result.output));
  }
});

const node = (id, name, filePath, startLine, kind = 'function') => ({ id, name, kind, filePath, startLine });
const base = node('function:b', 'price', 'src/base.ts', 1);
const [one, two, nested] = [node('function:1', 'render', 'src/a.ts', 2), node('function:2', 'render', 'src/b.ts', 2), node('function:3', 'page', 'src/a.ts', 9)];
const flat = ({ id, ...rest }) => rest;
const edge = (source, target, extra = {}) => ({ source: source.id, target: target.id, kind: 'calls', metadata: { confidence: 0.9 }, line: 5, column: 4, provenance: null, ...extra });
const impact = (over = {}) => ({ symbol: 'price', depth: 2, targets: [base], ambiguous: false, filteredOut: false,
  definitions: [{ definition: base, roots: [base.id], nodeCount: 4, edgeCount: 3, affected: [base, one, two, nested],
    edges: [edge(one, base), edge(two, base, { metadata: { confidence: 0.5 }, provenance: 'heuristic' }), edge(nested, two)] }],
  nodeCount: 4, edgeCount: 3, affected: [one, two, nested].map(flat), ...over });

test('compact impact keeps every dependent, what it uses, and doubtful edges, without ids or repeats', () => {
  const text = compactGraphResult(JSON.stringify(impact()));
  const result = JSON.parse(text);
  assert.equal(text.includes('function:'), false);
  assert.equal('affected' in result, false);
  assert.deepEqual([result.symbol, result.depth, result.ambiguous, result.filteredOut, result.nodeCount, result.edgeCount], ['price', 2, false, false, 4, 3]);
  assert.deepEqual(result.definitions[0].affected, {
    'src/base.ts': [{ name: 'price', kind: 'function', startLine: 1 }],
    'src/a.ts': [{ name: 'render', kind: 'function', startLine: 2, uses: ['calls price at line 5'] },
      { name: 'page', kind: 'function', startLine: 9, uses: ['calls render (src/b.ts:2) at line 5'] }],
    'src/b.ts': [{ name: 'render', kind: 'function', startLine: 2, uses: ['calls price at line 5 (confidence 0.5, heuristic)'] }],
  });
});

test('compact callers list every caller once and keep a truncation notice', () => {
  const value = { symbol: 'price', targets: [base], ambiguous: false, definitions: [{ definition: base, roots: [base.id], callers: [one, two, nested] }],
    callers: [flat(one)], total: 3, limit: 200, truncated: false };
  const result = JSON.parse(compactGraphResult(JSON.stringify(value)));
  assert.equal(Object.values(result.definitions[0].callers).flat().length, 3);
  assert.equal(result.total, 3);
  assert.equal('truncated' in result || 'limit' in result, false);
  // A list that is itself incomplete keeps its notice; an unexplained gap is not compacted.
  const cut = JSON.parse(compactGraphResult(JSON.stringify({ ...value, total: 9, limit: 1, truncated: true })));
  assert.deepEqual([cut.total, cut.limit, cut.truncated], [9, 1, true]);
  const gap = JSON.stringify({ ...value, total: 9, truncated: false });
  assert.equal(compactGraphResult(gap), gap);
});

test('a result that would lose information is returned unchanged', () => {
  const extra = node('function:x', 'other', 'src/c.ts', 3);
  for (const value of [impact({ affected: [flat(extra)] }), impact({ targets: [extra] }), impact({ definitions: [] }), { symbol: 'price', affected: [] }]) {
    assert.equal(compactGraphResult(JSON.stringify(value)), JSON.stringify(value));
  }
  const broken = impact(); broken.definitions[0].edges.push(edge(extra, base));
  assert.equal(compactGraphResult(JSON.stringify(broken)), JSON.stringify(broken));
  assert.equal(compactGraphResult('No callers found'), 'No callers found');
});

test('the adapter compacts only when asked, and names the full result', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'afyx-compact-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const entry = join(root, 'graph/current/lib/dist/bin/afyx-graph.js');
  mkdirSync(dirname(entry), { recursive: true });
  writeFileSync(entry, `process.stdout.write(JSON.stringify(${JSON.stringify(impact())}, null, 2));\n`);
  const run = (compactGraphResults) => createInstalledHostAdapters({ installRoot: root, projectRoot: root, environment: {}, compactGraphResults })['afyx-graph']({ taskType: 'impact', payload: { symbol: 'price' } });
  const full = await run(false), compact = await run(true), full64 = createHash('sha256').update(full.output).digest('hex');
  assert.equal(full.output, JSON.stringify(impact()));
  assert.equal(full.evidence.some((item) => item.kind === 'graph-compact-result'), false);
  assert.equal(compact.output, compactGraphResult(full.output));
  const note = compact.evidence.find((item) => item.kind === 'graph-compact-result');
  assert.deepEqual([note.fullBytes, note.fullSha256], [Buffer.byteLength(full.output), full64]);
  // Nothing was stored, so the result never promises that the original can be fetched again.
  assert.equal(note.fullStored, false);
  assert.equal(note.query, 'impact --json');
  assert.match(note.omits, /node ids.*edge columns.*confidence/);
  assert.equal('fullResult' in note, false);
});

test('compact edges keep dynamic-dispatch evidence, missing confidence, and fields nobody declared', () => {
  const edges = [
    edge(one, base, { provenance: 'heuristic', metadata: { synthesizedBy: 'event-emitter', event: 'paid', registeredAt: 'src/a.ts:4' } }),
    edge(two, base, { metadata: { confidence: 0.6, resolvedBy: 'name-match', refName: 'cost' }, access: { policy: 'protected' } }),
    edge(nested, two, { kind: 'contains', metadata: null }), edge(nested, base, { metadata: 'opaque' }),
    edge(nested, one, { metadata: { confidence: 0.95, resolvedBy: 'import', refName: 'render', futureFlag: false } }),
  ];
  const value = impact(); value.definitions[0].edges = edges;
  const files = JSON.parse(compactGraphResult(JSON.stringify(value))).definitions[0].affected;
  assert.deepEqual(files['src/a.ts'][0].uses, ['calls price at line 5 (confidence not recorded, heuristic, synthesizedBy event-emitter, event paid, registeredAt src/a.ts:4)']);
  assert.deepEqual(files['src/b.ts'][0].uses, ['calls price at line 5 (confidence 0.6, resolvedBy name-match, refName cost, access {"policy":"protected"})']);
  assert.deepEqual(files['src/a.ts'][1].uses, ['contains render (src/b.ts:2) at line 5', 'calls price at line 5 (confidence not recorded, metadata opaque)',
    'calls render (src/a.ts:2) at line 5 (futureFlag false)']);
});

test('the compact envelope delivers the compact Graph result as a value; full and other output stay text', () => {
  const output = compactGraphResult(JSON.stringify(impact()));
  const results = [{ componentId: 'afyx-graph', output, evidence: [{ kind: 'graph-compact-result' }] }, { componentId: 'afyx-graph', output: '{"a":1}', evidence: [] }];
  assert.deepEqual(projectWorkflowEnvelope({ results }, 'compact').results.map((item) => item.output), [JSON.parse(output), '{"a":1}']);
  assert.equal(projectWorkflowEnvelope({ results }, 'full').results, results);
});
