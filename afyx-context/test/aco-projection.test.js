import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AfyxContextEngine } from '../src/engine.js';
import { detectStructure, projectStructuredContent } from '../src/projection.js';

const CLI = fileURLToPath(new URL('../src/cli.js', import.meta.url));

function withEngine(run) {
  const root = mkdtempSync(join(tmpdir(), 'afyx-aco-'));
  try {
    return run(new AfyxContextEngine({ stateDir: join(root, 'state'), ownerId: 'aco-owner', sessionId: 'aco-session' }), root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const reduceOne = (engine, content, extra = {}) => engine.reduce({
  benefitAware: true,
  budgetChars: Math.max(1_024, Math.ceil(content.length / 2)),
  segments: [{ id: 'tool-output', content }],
  ...extra,
});

const callersJson = (count = 300) => JSON.stringify({ symbol: 'f1', callers: Array.from({ length: count },
  (_, i) => ({ file: `src/m${i}.js`, line: i + 1, caller: `fn${i}`, kind: i === 150 ? 'deprecated alias' : 'call' })) });
const searchLines = (count = 200) => Array.from({ length: count }, (_, i) => `src/file${i}.ts:${i + 3}:  const value${i} = compute(${i}); // ünïcødé 🚀`).join('\n');
const logLines = (count = 200) => Array.from({ length: count }, (_, i) =>
  `2026-12-15T10:${String(i % 60).padStart(2, '0')}:00Z INFO request ${i} served in ${i % 17} ms${i === 77 ? ' after retry' : ''}`).join('\n');
const csvTable = (count = 200) => ['id,name,amount_idr', ...Array.from({ length: count }, (_, i) => `${i},item-${i},${i * 1000}`)].join('\n');

/** Lines of the projection body that are records (not summary, header or gap markers). */
function projectionRecords(rendered) {
  return rendered.split('\n').slice(2).filter((line) => !line.startsWith('… [') && !line.startsWith('JSON object') && !line.startsWith('JSON array'));
}

test('ACO is opt-in: without projection the reference line is unchanged', () => withEngine((engine) => {
  const content = callersJson();
  const plain = reduceOne(engine, content);
  assert.equal(plain.mode, 'optimized');
  assert.equal(plain.items[0].projection, undefined);
  assert.equal(plain.renderedContext, `[tool-output] budgeted ${plain.items[0].reference}`);
}));

test('JSON, search, log and table output project to bounded, ordered, recoverable views', () => withEngine((engine) => {
  const cases = {
    json: callersJson(),
    search: searchLines(),
    log: logLines(),
    table: csvTable(),
  };
  for (const [kind, content] of Object.entries(cases)) {
    const budgetChars = Math.max(1_024, Math.ceil(content.length / 2));
    const result = reduceOne(engine, content, { projection: true });
    const [item] = result.items;
    assert.equal(result.mode, 'optimized', kind);
    assert.ok(result.renderedContext.length <= budgetChars, `${kind} stays within budget`);
    assert.equal(item.disposition, 'reference', kind);
    assert.equal(item.projection.kind, kind);
    assert.equal(item.projection.shownRecords + item.projection.omittedRecords, item.projection.totalRecords, kind);
    assert.ok(item.projection.omittedRecords > 0, kind);
    assert.match(result.renderedContext, new RegExp(`^\\[tool-output\\] budgeted ${item.reference}\\n\\[projection ${kind}: ${item.projection.shownRecords} of ${item.projection.totalRecords} records shown, ${item.projection.omittedRecords} omitted, \\d+ anomalies kept; full original: ${item.reference}\\]`));
    // Every omitted run is counted, and the counts add up to the omitted total.
    const gaps = [...result.renderedContext.matchAll(/^… \[(\d+) records omitted\]$/gm)].reduce((sum, match) => sum + Number(match[1]), 0);
    assert.equal(gaps, item.projection.omittedRecords, kind);
    // Kept line records are byte-exact originals in original order.
    if (kind !== 'json') {
      const originals = content.split('\n');
      let cursor = -1;
      for (const line of projectionRecords(result.renderedContext)) {
        const at = originals.indexOf(line, cursor + 1);
        assert.ok(at > cursor, `${kind}: kept record appears in original order`);
        cursor = at;
      }
    }
    assert.equal(engine.store.retrieve(item.reference), content, `${kind} original recovers exactly`);
  }
}));

test('anomalies and focus terms are kept; unfittable anomalies fall back to the plain reference', () => withEngine((engine) => {
  const json = reduceOne(engine, callersJson(), { projection: { focus: ['"fn242"'] } });
  assert.match(json.renderedContext, /"caller":"fn150","kind":"deprecated alias"/);
  assert.match(json.renderedContext, /"caller":"fn242"/);
  assert.equal(json.items[0].projection.anomalies, 1);
  const log = reduceOne(engine, logLines(), { projection: true });
  assert.match(log.renderedContext, /request 77 served in 9 ms after retry/);

  const noisy = Array.from({ length: 400 }, (_, i) => `2026-12-15T10:00:00Z INFO job ${i} skipped by policy`).join('\n');
  assert.equal(projectStructuredContent(noisy, { reference: 'ace:ref', maxChars: 2_000 }), null);
  const fallback = reduceOne(engine, noisy, { projection: true });
  assert.equal(fallback.items[0].projection, undefined);
  assert.equal(fallback.renderedContext, `[tool-output] budgeted ${fallback.items[0].reference}`);
}));

test('eligibility is positive and structural; absence of keywords is not enough', () => {
  const prose = Array.from({ length: 60 }, (_, i) => `Paragraph ${i} explains the design choices in plain words, without any data.`).join('\n');
  const source = Array.from({ length: 60 }, (_, i) => `export function f${i}(x) { return x + ${i}; }`).join('\n');
  const markdown = Array.from({ length: 60 }, (_, i) => `- item ${i}: description`).join('\n');
  const short = JSON.stringify([1, 2, 3]);
  const bigInt = JSON.stringify(Array.from({ length: 20 }, (_, i) => ({ id: i }))).replace('{"id":0}', '{"id":12345678901234567890}');
  const decimal = JSON.stringify(Array.from({ length: 20 }, (_, i) => ({ v: i }))).replace('{"v":0}', '{"v":1.0}');
  const duplicateKey = JSON.stringify(Array.from({ length: 20 }, (_, i) => ({ a: i }))).replace('{"a":0}', '{"a":0,"a":5}');
  const integerKeys = `[${Array.from({ length: 20 }, () => '{"2":"b","1":"a"}').join(',')}]`;
  const multilineCsv = ['id,note', ...Array.from({ length: 20 }, (_, i) => `${i},"line one\nline two"`)].join('\n');
  for (const [name, text] of Object.entries({ prose, source, markdown, short, bigInt, decimal, duplicateKey, integerKeys, multilineCsv })) {
    assert.equal(detectStructure(text), null, name);
  }
  assert.equal(detectStructure(JSON.stringify(Array.from({ length: 20 }, (_, i) => ({ a: i, nested: { a: i } })))).kind, 'json');
  assert.equal(detectStructure(['| a | b |', '|---|---|', ...Array.from({ length: 20 }, (_, i) => `| ${i} | v${i} |`)].join('\n')).kind, 'table');
});

test('protected and repeated content is never projected', () => withEngine((engine) => {
  const diagnostic = `${logLines()}\nTypeError: boom\n    at run (src/a.js:1:1)`;
  const protectedResult = reduceOne(engine, diagnostic, { projection: true });
  assert.equal(protectedResult.mode, 'passthrough');
  assert.ok(protectedResult.renderedContext.includes('TypeError: boom'));

  const content = searchLines();
  const first = reduceOne(engine, content, { projection: true });
  assert.ok(first.items[0].projection);
  const second = reduceOne(engine, content, { projection: true });
  assert.equal(second.items[0].reason, 'repeated');
  assert.equal(second.items[0].projection, undefined);
}));

test('invalid projection options are rejected as INVALID_INPUT in-process and by the CLI', () => withEngine((engine, root) => {
  for (const projection of [null, 1, 'yes', [], { focus: 'x' }, { focus: [''] }, { maxChars: 10 }, { maxChars: 16_001 }, { focus: Array(17).fill('x') }]) {
    assert.throws(() => reduceOne(engine, csvTable(), { projection }), { code: 'INVALID_INPUT' });
  }
  const run = spawnSync(process.execPath, [CLI, 'reduce', '--state', join(root, 'cli'), '--owner', 'o', '--session', 's', '--input', '-'], {
    input: JSON.stringify({ projection: 'yes', segments: [{ id: 'a', content: 'x' }] }), encoding: 'utf8',
  });
  assert.equal(run.status, 2);
  assert.match(run.stderr, /^afyx-context: INVALID_INPUT: projection must be a boolean or an object\n$/);
}));

test('in-process and CLI produce the same projected result', () => withEngine((engine, root) => {
  const request = { benefitAware: true, budgetChars: 4_000, projection: { focus: ['fn9'] }, segments: [{ id: 'graph', content: callersJson(120) }] };
  const inProcess = engine.reduce(request);
  const cliState = join(root, 'cli');
  const run = spawnSync(process.execPath, [CLI, 'reduce', '--state', cliState, '--owner', 'aco-owner', '--session', 'aco-session', '--input', '-'], {
    input: JSON.stringify(request), encoding: 'utf8',
  });
  assert.equal(run.status, 0, run.stderr);
  const viaCli = JSON.parse(run.stdout);
  assert.equal(viaCli.items[0].projection.shownRecords, inProcess.items[0].projection.shownRecords);
  assert.equal(viaCli.renderedContext.split('\n').slice(1).join('\n'), inProcess.renderedContext.split('\n').slice(1).join('\n').replaceAll(inProcess.items[0].reference, viaCli.items[0].reference));
}));
