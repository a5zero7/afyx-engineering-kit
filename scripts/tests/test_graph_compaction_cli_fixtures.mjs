// Compact Graph results against real `afyx-graph callers|impact --json` output.
// Fixture provenance: scripts/tests/fixtures/graph-compaction-b1.json (provenance block).
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';

import { compactGraphResult, createInstalledHostAdapters } from '../afyx-host-adapters.mjs';

const bundle = JSON.parse(readFileSync(new URL('./fixtures/graph-compaction-b1.json', import.meta.url), 'utf8'));
const sha256 = (text) => createHash('sha256').update(text).digest('hex');
const raw = (name) => {
  assert.ok(bundle.outputs[name], `fixture ${name}`);
  return JSON.stringify(bundle.outputs[name]);
};
const key = (node, file = node.filePath) => `${file}:${node.startLine}:${node.kind}:${node.name}`;

/** Full and compact of the same query and limit must describe the same dependents and relations. */
function assertEquivalent(name, compact = compactGraphResult) {
  const full = raw(name);
  const value = JSON.parse(full);
  const text = compact(full);
  assert.notEqual(text, full, `${name}: expected a compact form`);
  const result = JSON.parse(text);
  const list = Array.isArray(value.affected) ? 'affected' : 'callers';
  assert.equal(/"id":/.test(text), false, 'no node id remains');
  for (const field of ['symbol', 'ambiguous', 'aggregation', 'total', 'depth', 'nodeCount', 'edgeCount', 'note', 'filteredOut']) {
    if (value[field] !== undefined) assert.deepEqual(result[field], value[field], `${name}: ${field}`);
  }
  if (value.truncated === true) assert.deepEqual([result.total, result.limit, result.truncated], [value.total, value.limit, true]);
  else assert.ok(!('truncated' in result) || result.truncated === false);
  assert.equal(result.definitions.length, value.definitions.length);
  value.definitions.forEach((definition, index) => {
    const compacted = result.definitions[index];
    const { id, ...withoutId } = definition.definition;
    assert.deepEqual(compacted.definition, withoutId, 'definition kept except its id');
    if (definition.truncated === true) {
      assert.deepEqual([compacted.total, compacted.limit, compacted.truncated], [definition.total, definition.limit, true]);
    } else if (definition.total !== undefined) assert.equal(compacted.total, definition.total);
    const expected = definition[list].map((node) => key(node)).sort();
    const actual = Object.entries(compacted[list]).flatMap(([file, nodes]) => nodes.map((node) => key(node, file))).sort();
    assert.deepEqual(actual, expected, `${name}: dependents of definition ${index}`);
    const byId = new Map([definition.definition, ...definition[list]].map((node) => [node.id, node]));
    const uses = new Map();
    for (const [file, nodes] of Object.entries(compacted[list])) for (const node of nodes) uses.set(key(node, file), [...(node.uses ?? [])]);
    assert.equal([...uses.values()].reduce((sum, items) => sum + items.length, 0), definition.edges.length, `${name}: one entry per edge`);
    for (const edge of definition.edges) {
      const source = byId.get(edge.source), target = byId.get(edge.target);
      assert.ok(source && target, 'both ends of an edge are listed in the full result');
      const pool = uses.get(key(source));
      const at = pool.findIndex((item) => item.startsWith(`${edge.kind} ${target.name}`) && (!edge.line || item.includes(`at line ${edge.line}`)));
      assert.ok(at >= 0, `${name}: ${source.name} ${edge.kind} ${target.name} at line ${edge.line}`);
      const [entry] = pool.splice(at, 1);
      const confidence = edge.metadata?.confidence;
      if (!(typeof confidence === 'number' && confidence >= 0.9) && edge.kind !== 'contains') assert.match(entry, /confidence/);
      if (edge.provenance) assert.ok(entry.includes(edge.provenance), 'provenance kept');
    }
  });
  return { fullBytes: Buffer.byteLength(full), compactBytes: Buffer.byteLength(text) };
}

test('fixture outputs match their recorded hashes', () => {
  assert.equal(bundle.provenance.contract, 'afyx-graph-compaction-fixture/v1');
  for (const [name, recorded] of Object.entries(bundle.provenance.files)) assert.equal(sha256(raw(name)), recorded.minifiedSha256, name);
  assert.deepEqual(Object.keys(bundle.provenance.files).sort(), Object.keys(bundle.outputs).sort());
});

test('40 callers at the same limit: compact keeps every caller and relation, and states the truncation', () => {
  const at20 = assertEquivalent('callers-hub-limit20');
  const at200 = assertEquivalent('callers-hub-limit200');
  const cut = JSON.parse(compactGraphResult(raw('callers-hub-limit20')));
  assert.deepEqual([cut.total, cut.limit, cut.truncated], [40, 20, true]);
  assert.deepEqual([cut.definitions[0].total, cut.definitions[0].limit, cut.definitions[0].truncated], [40, 20, true]);
  const whole = JSON.parse(compactGraphResult(raw('callers-hub-limit200')));
  assert.equal(Object.values(whole.definitions[0].callers).flat().length, 40);
  assert.equal('truncated' in whole, false);
  assert.ok(at20.compactBytes < at20.fullBytes && at200.compactBytes < at200.fullBytes);
});

test('impact over two levels and a name defined in two modules are equivalent in compact form', () => {
  assertEquivalent('impact-caller_01');
  assertEquivalent('callers-dupname-limit20');
  assertEquivalent('impact-dupname');
  const ambiguous = JSON.parse(compactGraphResult(raw('callers-dupname-limit20')));
  assert.equal(ambiguous.ambiguous, true);
  assert.equal(ambiguous.definitions.length, 2);
});

test('a single root is dropped with the ids; several roots keep the full result', () => {
  const single = JSON.parse(raw('callers-hub-limit20'));
  assert.ok(single.definitions.every((item) => item.roots.length === 1 && item.roots[0] === item.definition.id));
  assert.equal('roots' in JSON.parse(compactGraphResult(raw('callers-hub-limit20'))).definitions[0], false);
  for (const name of ['callers-ovl-limit20', 'impact-ovl', 'callers-fmt-limit20', 'impact-fmt']) {
    const full = raw(name);
    const value = JSON.parse(full);
    assert.ok(value.definitions.some((item) => item.roots.length > 1), `${name} has several roots`);
    // The extra overload is only in `targets`; dropping it would lose its location.
    assert.ok(value.targets.some((target) => !value.definitions.some((item) => item.definition.id === target.id)));
    assert.equal(compactGraphResult(full), full, `${name} is returned unchanged`);
  }
});

test('a result that compaction cannot represent is returned unchanged', () => {
  for (const text of ['not json', '{"a":1}', '[]', '{"definitions":[],"callers":[]}']) assert.equal(compactGraphResult(text), text);
  const uncounted = JSON.parse(raw('callers-hub-limit20'));
  uncounted.total = 99; uncounted.truncated = false;
  assert.equal(compactGraphResult(JSON.stringify(uncounted)), JSON.stringify(uncounted));
  const dangling = JSON.parse(raw('callers-hub-limit20'));
  dangling.definitions[0].edges.push({ ...dangling.definitions[0].edges[0], source: 'function:not-listed' });
  assert.equal(compactGraphResult(JSON.stringify(dangling)), JSON.stringify(dangling));
});

test('the equivalence checks reject a lossy compact form', () => {
  const mutate = (change) => (full) => { const value = JSON.parse(compactGraphResult(full)); change(value); return JSON.stringify(value); };
  const first = (value) => Object.values(value.definitions[0].callers)[0][0];
  const broken = {
    'one relation dropped': mutate((value) => { first(value).uses.pop(); }),
    'one caller dropped': mutate((value) => { Object.values(value.definitions[0].callers)[0].shift(); }),
    'truncation hidden': mutate((value) => { delete value.truncated; delete value.limit; }),
    'relation line changed': mutate((value) => { const node = first(value); node.uses[0] = node.uses[0].replace(/at line \d+/, 'at line 999'); }),
  };
  for (const [label, compact] of Object.entries(broken)) assert.throws(() => assertEquivalent('callers-hub-limit20', compact), undefined, label);
});

test('the adapter sends full by default and the projection of the 200-caller query on request', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'afyx-compact-cli-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const entry = join(root, 'graph/current/lib/dist/bin/afyx-graph.js');
  mkdirSync(dirname(entry), { recursive: true });
  const outputs = { 'callers:20': bundle.outputs['callers-hub-limit20'], 'callers:200': bundle.outputs['callers-hub-limit200'], 'impact:': bundle.outputs['impact-caller_01'] };
  // Stands in for the CLI: prints the recorded output for the operation and --limit it receives, indented like the CLI.
  writeFileSync(entry, `const outputs = ${JSON.stringify(outputs)}; const a = process.argv.slice(2); const i = a.indexOf('--limit');
const key = a[0] + ':' + (a[0] === 'callers' ? (i >= 0 ? a[i + 1] : '20') : '');
if (!outputs[key]) { process.stderr.write('unexpected ' + a.join(' ')); process.exit(2); }
process.stdout.write(JSON.stringify(outputs[key], null, 2));\n`);
  const run = (compactGraphResults, taskType, symbol) => createInstalledHostAdapters({ installRoot: root, projectRoot: root, environment: {}, compactGraphResults })['afyx-graph']({ taskType, payload: { symbol } });
  const full = await run(false, 'callers', 'hub');
  assert.equal(full.status, 'SUCCESS');
  assert.equal(full.output, raw('callers-hub-limit20'), 'full is the default 20-caller query, unchanged');
  assert.equal(full.evidence.some((item) => item.kind === 'graph-compact-result'), false);
  const compact = await run(true, 'callers', 'hub');
  assert.equal(compact.output, compactGraphResult(raw('callers-hub-limit200')));
  const note = compact.evidence.find((item) => item.kind === 'graph-compact-result');
  assert.deepEqual([note.fullBytes, note.fullSha256, note.fullStored, note.query],
    [Buffer.byteLength(raw('callers-hub-limit200')), sha256(raw('callers-hub-limit200')), false, 'callers --json --limit 200']);
  const impact = await run(true, 'impact', 'caller_01');
  assert.equal(impact.output, compactGraphResult(raw('impact-caller_01')));
});
