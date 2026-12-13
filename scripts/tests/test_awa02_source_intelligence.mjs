import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import test from 'node:test';

import {
  MassiveContextNavigator,
  compositeSearchSources,
  extractSourceOutline,
  outlineSources,
} from '../../afyx-context/src/index.js';
import {
  executeAfyxCapabilityRoute,
  resolveAfyxCapabilityRoute,
} from '../afyx-capability-orchestrator.mjs';

function makeFixtureWorkspace() {
  const root = mkdtempSync(join(tmpdir(), 'afyx-awa02-'));
  mkdirSync(join(root, 'src'), { recursive: true });
  mkdirSync(join(root, 'py'), { recursive: true });
  mkdirSync(join(root, 'docs'), { recursive: true });
  mkdirSync(join(root, '.afyx-graph'), { recursive: true });

  writeFileSync(join(root, 'src', 'engine.js'), [
    'export function computeBudget(limit, used) {',
    '  if (limit <= 0) return 0;',
    '  return Math.max(0, limit - used);',
    '}',
    '',
    'export class SessionRunner {',
    '  runTask(name) {',
    '    return computeBudget(100, name.length);',
    '  }',
    '}',
  ].join('\n'));

  writeFileSync(join(root, 'py', 'worker.py'), [
    'class TaskQueue:',
    '    def enqueue(self, item):',
    '        return item',
    '',
    'async def drain_queue(q):',
    '    return q',
  ].join('\n'));

  writeFileSync(join(root, 'docs', 'guide.md'), '# AWA Guide\n\n## Overview\ncomputeBudget details.\n');
  writeFileSync(join(root, 'README.unknownext'), 'opaque custom format');
  writeFileSync(join(root, 'binary.bin'), Buffer.from([0x00, 0x01, 0x02, 0x03]));
  writeFileSync(join(root, '.env'), 'SECRET_TOKEN=do_not_expose\n');
  writeFileSync(join(root, '.afyx-graph', 'internal.txt'), 'computeBudget internal\n');

  return root;
}

test('AWA-02.1 compositeSearchSources: equivalent multi-query search, single file read, and deduplication', () => {
  const root = makeFixtureWorkspace();
  try {
    const res = compositeSearchSources(root, [
      { id: 'q-text', type: 'text', pattern: 'computeBudget' },
      { id: 'q-regex', type: 'regex', pattern: 'computeBudget\\(' },
      { id: 'q-glob', type: 'glob', pattern: 'src/**/*.js' },
      { id: 'q-sym', type: 'symbol', pattern: 'SessionRunner' },
    ]);

    assert.equal(res.queriesExecuted, 4);
    assert.equal(res.withinBudget, true);
    assert.equal(res.fileReadCount, 4); // 4 readable text files read once each (binary.bin excluded)
    assert.equal(res.uniqueFilesCached, 5); // 4 text + 1 binary cached so binary is never re-opened
    assert.ok(res.deduplicatedHits >= 1, 'overlapping line hits across queries should be marked deduplicated');

    const textRes = res.queryResults.find((q) => q.id === 'q-text');
    assert.equal(textRes.status, 'OK');
    assert.ok(textRes.results.some((r) => r.path === 'src/engine.js' && r.line === 1));
    assert.ok(!textRes.results.some((r) => r.path.includes('.env') || r.path.includes('.afyx-graph')));

    const globRes = res.queryResults.find((q) => q.id === 'q-glob');
    assert.deepEqual(globRes.results.map((r) => r.path), ['src/engine.js']);

    const symRes = res.queryResults.find((q) => q.id === 'q-sym');
    assert.equal(symRes.results[0].symbol, 'SessionRunner');
    assert.equal(symRes.results[0].kind, 'class');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('AWA-02.2 compositeSearchSources: preserves per-query errors, budget limits, and blocks escapes', () => {
  const root = makeFixtureWorkspace();
  const outside = mkdtempSync(join(tmpdir(), 'afyx-awa02-out-'));
  try {
    writeFileSync(join(outside, 'secret.txt'), 'computeBudget outside\n');
    try {
      symlinkSync(join(outside, 'secret.txt'), join(root, 'src', 'escape.js'));
    } catch {
      // Symlink creation may require privilege on some Windows hosts; traversal check still runs below.
    }

    const res = compositeSearchSources(root, [
      { id: 'bad-regex', type: 'regex', pattern: '[' },
      { id: 'bad-escape', type: 'text', pattern: 'computeBudget', path: '../' },
      { id: 'valid-text', type: 'text', pattern: 'computeBudget', maxResults: 1 },
    ], { maxContextBytes: 4096 });

    assert.equal(res.queryResults.find((q) => q.id === 'bad-regex').error, 'REGEX_INVALID');
    assert.ok(res.queryResults.find((q) => q.id === 'bad-escape').error);
    const valid = res.queryResults.find((q) => q.id === 'valid-text');
    assert.equal(valid.status, 'PARTIAL');
    assert.equal(valid.matchCount, 1);
    assert.ok(!valid.results.some((r) => r.path.includes('escape.js')));
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});

test('AWA-02.3 outlineSources: multi-language outlines, verified Graph reuse, and honest unsupported/binary reporting', () => {
  const root = makeFixtureWorkspace();
  try {
    const stateless = outlineSources(root, [
      'src/engine.js',
      'py/worker.py',
      'docs/guide.md',
      'README.unknownext',
      'binary.bin',
    ]);

    assert.equal(stateless.fileReadCount, 4); // binary.bin fails before counting as text read
    const jsOutline = stateless.outlines.find((o) => o.path === 'src/engine.js');
    assert.equal(jsOutline.status, 'OK');
    assert.equal(jsOutline.source, 'stateless-parser');
    assert.ok(jsOutline.symbols.some((s) => s.name === 'computeBudget' && s.startLine === 1 && s.endLine === 4));

    const pyOutline = stateless.outlines.find((o) => o.path === 'py/worker.py');
    assert.equal(pyOutline.language, 'python');
    assert.ok(pyOutline.symbols.some((s) => s.name === 'TaskQueue' && s.kind === 'class'));

    const unsupported = stateless.outlines.find((o) => o.path === 'README.unknownext');
    assert.equal(unsupported.status, 'UNSUPPORTED');
    assert.equal(unsupported.reason, 'UNSUPPORTED_LANGUAGE');

    assert.ok(stateless.errors.some((e) => e.path === 'binary.bin' && e.reason === 'BINARY_FILE_UNSUPPORTED'));

    const withGraph = outlineSources(root, ['src/engine.js'], {
      graphFresh: true,
      graphSymbolsByFile: {
        'src/engine.js': [{ kind: 'function', name: 'computeBudget', startLine: 1, endLine: 4 }],
      },
    });
    assert.equal(withGraph.outlines[0].source, 'graph-verified');

    const partial = extractSourceOutline('export function a() {}\nexport function b() {}\n', 'a.js', { maxSymbols: 1 });
    assert.equal(partial.status, 'PARTIAL');
    assert.equal(partial.reason, 'MAX_SYMBOLS_REACHED');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('AWA-02.4 retrieveLineRanges: unified symbol + range coalescing with single read and recovery metadata', () => {
  const root = makeFixtureWorkspace();
  try {
    const nav = new MassiveContextNavigator(root);
    const out = nav.retrieveLineRanges([
      { path: 'src/engine.js', ranges: [[2, 5]], symbols: ['computeBudget', 'missingSymbol'] },
    ], { mergeGap: 1 });

    assert.equal(out.fileReadCount, 1);
    assert.equal(out.slicesCount, 1, 'overlapping symbol [1..4] and range [2..5] must coalesce into 1 slice');
    assert.equal(out.slices[0].startLine, 1);
    assert.equal(out.slices[0].endLine, 5);
    assert.deepEqual(out.unresolvedSymbols, [
      { path: 'src/engine.js', symbol: 'missingSymbol', reason: 'SYMBOL_NOT_FOUND' },
    ]);

    const truncated = nav.retrieveLineRanges([
      { path: 'src/engine.js', ranges: [[1, 4], [6, 10]] },
    ], { maxContextBytes: 140, mergeGap: 0 });
    assert.equal(truncated.truncated, true);
    assert.ok(truncated.omittedSlices.length >= 1);
    assert.ok(truncated.omittedSlices[0].fileSha256);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('AWA-02.5 Native orchestrator integration preserves direct-source fast path and explicit OFF', async () => {
  const root = makeFixtureWorkspace();
  const readyStates = (contextEnabled = true) => ({
    'afyx-context': { installed: true, enabled: contextEnabled, healthy: true, authorized: true, compatible: true, fresh: true, version: '1.0.0', sourceIdentity: 'afyx-context@0.1.0' },
  });
  try {
    const simpleRoute = resolveAfyxCapabilityRoute({
      provider: 'codex',
      task: { taskType: 'simple-edit', intent: 'Fix typo in src/engine.js', filePath: 'src/engine.js' },
      componentStates: readyStates(true),
    });
    assert.equal(simpleRoute.directSourceFastPath, true);

    const disabledRes = await executeAfyxCapabilityRoute({
      provider: 'codex',
      task: {
        id: 'awa02-off',
        taskType: 'composite-search',
        intent: 'Find computeBudget',
        workspaceIdentity: root,
        payload: { queries: [{ type: 'text', pattern: 'computeBudget' }] },
      },
      componentStates: readyStates(false),
    });
    assert.ok(disabledRes.degradations.length > 0 || disabledRes.results.every((r) => r.componentId !== 'afyx-context'));

    const t0 = performance.now();
    const searchRun = await executeAfyxCapabilityRoute({
      provider: 'codex',
      task: {
        id: 'awa02-search',
        taskType: 'composite-search',
        intent: 'Search computeBudget and SessionRunner',
        workspaceIdentity: root,
        payload: {
          queries: [
            { id: 'q1', type: 'text', pattern: 'computeBudget' },
            { id: 'q2', type: 'symbol', pattern: 'SessionRunner' },
          ],
        },
      },
      componentStates: readyStates(true),
    });
    const outlineRun = await executeAfyxCapabilityRoute({
      provider: 'codex',
      task: {
        id: 'awa02-outline',
        taskType: 'source-outline',
        intent: 'Outline src/engine.js and py/worker.py',
        workspaceIdentity: root,
        payload: { paths: ['src/engine.js', 'py/worker.py'] },
      },
      componentStates: readyStates(true),
    });
    const sliceRun = await executeAfyxCapabilityRoute({
      provider: 'codex',
      task: {
        id: 'awa02-slice',
        taskType: 'massive-context',
        intent: 'Read computeBudget symbol and lines 6-10',
        workspaceIdentity: root,
        payload: { files: [{ path: 'src/engine.js', symbols: ['computeBudget'], ranges: [[6, 10]] }] },
      },
      componentStates: readyStates(true),
    });
    const elapsedMs = Number((performance.now() - t0).toFixed(2));

    const searchMc = searchRun.results.find((r) => r.componentId === 'afyx-context');
    const outlineMc = outlineRun.results.find((r) => r.componentId === 'afyx-context');
    const sliceMc = sliceRun.results.find((r) => r.componentId === 'afyx-context');
    assert.ok(searchMc, `searchRun missing afyx-context: ${JSON.stringify(searchRun)}`);
    assert.ok(outlineMc, `outlineRun missing afyx-context: ${JSON.stringify(outlineRun)}`);
    assert.ok(sliceMc, `sliceRun missing afyx-context: ${JSON.stringify(sliceRun)}`);
    assert.equal(searchMc.status, 'EXECUTED');
    assert.equal(outlineMc.status, 'EXECUTED');
    assert.equal(sliceMc.status, 'EXECUTED');
    assert.equal(sliceMc.output.fileReadCount, 1);

    const beforeToolCalls = 6; // 2 individual searches + 2 file outline reads + 2 slice/range reads
    const afterToolCalls = 3;  // 1 composite-search + 1 source-outline + 1 unified retrieveLineRanges
    console.log(JSON.stringify({
      benchmark: 'AWA-02',
      beforeToolCalls,
      afterToolCalls,
      toolCallReductionPct: Number((((beforeToolCalls - afterToolCalls) / beforeToolCalls) * 100).toFixed(1)),
      elapsedMs,
      searchOutputBytes: searchMc.output.totalBytesReturned,
      outlineOutputBytes: outlineMc.output.totalBytesReturned,
      sliceOutputBytes: sliceMc.output.totalBytesReturned,
    }));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
