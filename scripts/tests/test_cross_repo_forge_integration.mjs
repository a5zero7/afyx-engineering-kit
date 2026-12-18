import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { createRequire } from 'node:module';
import { createInstalledHostAdapters } from '../afyx-host-adapters.mjs';
import { executeAfyxCapabilityRoute } from '../afyx-capability-orchestrator.mjs';
import { inspectGraphIndex } from '../afyx-universal-runtime.mjs';

const require = createRequire(import.meta.url);
const engine = new URL('../../afyx-graph/engine/dist/index.js', import.meta.url);
const { AfyxGraph } = require(fileURLToPath(engine));

test('installed Graph → Context → Forge and bounded Context OFF fallback', { timeout: 45000 }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'afyx-cross-repo-forge-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const installRoot = join(root, 'install');
  const write = (folder, file, text) => {
    const path = join(folder, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  };
  const init = async (name, files, consumes = []) => {
    const folder = join(root, name);
    for (const [file, source] of Object.entries(files)) write(folder, file, source);
    write(folder, 'afyx-contracts.json', JSON.stringify({ repository: name, consumes }));
    const git = (...args) => execFileSync('git', args, { cwd: folder, stdio: 'ignore' });
    git('init', '-q');
    git('add', '.');
    git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'fixture');
    const graph = AfyxGraph.initSync(folder);
    try { assert.ok((await graph.indexAll()).success); } finally { graph.close(); }
    return folder;
  };
  const producer = await init('producer', { 'schema.graphql': 'type Query {\n lookup: String\n}' });
  const count = 60;
  const consumerNames = Array.from({ length: count }, (_, i) => 'lookupFromConsumer' + i);
  const consumer = await init('consumer', {
    'use.ts': consumerNames.map(name => 'export function ' + name + '() {}').join('\n'),
  }, consumerNames.map(symbol => ({ producer:'producer',
    contract:{ file:'schema.graphql', symbol:'Query.lookup' }, consumer:{ file:'use.ts', symbol },
  })));
  const graphCLI = new URL('../../afyx-graph/engine/dist/bin/afyx-graph.js', import.meta.url);
  write(installRoot, 'graph/current/lib/dist/bin/afyx-graph.js', 'import(' + JSON.stringify(graphCLI.href) + ')');
  write(installRoot, 'context/current/dist/cli.js', '');
  write(installRoot, 'context/current/dist/index.js', 'export * from ' + JSON.stringify(new URL('../../afyx-context/src/index.js', import.meta.url).href));
  write(installRoot, 'forge/current/src/index.js', 'export * from ' + JSON.stringify(new URL('../../afyx-forge/src/index.js', import.meta.url).href));
  write(installRoot, 'package.json', '{"type":"module"}');

  for (const enabled of [true, false]) {
    const environment = { ...process.env, AFYX_CONTEXT_OPT_IN: enabled ? '1' : '0', AFYX_GRAPH_ALLOW_UNSAFE_NODE: '1' };
    const componentStates = Object.fromEntries(['afyx-graph', 'afyx-context', 'afyx-forge'].map(id => [id, {
      installed: true, enabled: true, healthy: true, compatible: true, authorized: true,
      sourceIdentity: 'fixture', indexReady: true, indexFresh: true,
    }]));
    const adapters = createInstalledHostAdapters({
      installRoot, projectRoot: producer, environment, trustedCapabilities: { graph: { peerProjectPaths: [consumer] } },
    });
    const task = { taskType:'impact', forgeAdvice:true, needsRelationalEvidence:true,
      payload:{ file:'schema.graphql', symbol:'Query.lookup', peerProjectPaths:[consumer] },
    };
    const result = await executeAfyxCapabilityRoute({
      task, provider:'codex', componentStates, adapters, environment, providerPermissions: { 'afyx-forge': true },
      budgetLimits:{ maxExecutionMs:20000 },
    });
    const executed = result.results.filter(item => item.status === 'EXECUTED');
    assert.deepEqual(executed.map(item => item.componentId),
      enabled ? ['afyx-graph', 'afyx-context', 'afyx-forge'] : ['afyx-graph', 'afyx-forge'],
      JSON.stringify(result.results.map(item => [item.componentId, item.status, item.reason])));
    const plan = executed.at(-1).output;
    assert.equal(plan.mode, enabled ? 'CONTEXT_DIGEST' : 'BOUNDED_GRAPH_EVIDENCE');
    assert.equal(plan.stages[1].scope[0].repository, 'consumer');
    if (enabled) {
      assert.ok(executed[1].output.truncated);
      assert.ok(executed[1].output.citations.includes('producer/schema.graphql:2'));
    }
    const refused = await adapters['afyx-graph']({ taskType:'impact',
      payload:{ ...task.payload, peerProjectPaths:[join(root, 'unauthorized')] } });
    assert.equal(refused.reason, 'GRAPH_PEER_SCOPE_NOT_AUTHORIZED');
  }
});

test('uncommitted edits that are indexed stay usable; content the index has not seen never does', { timeout: 60000 }, async (t) => {
  // The index must be found from a canonical path (macOS and Windows temp roots are aliases).
  const project = realpathSync.native(mkdtempSync(join(tmpdir(), 'afyx-freshness-')));
  t.after(() => rmSync(project, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }));
  const write = (file, text) => writeFileSync(join(project, file), text);
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'core.autocrlf=false', ...args], { cwd: project, stdio: 'ignore' });
  const environment = { ...process.env, AFYX_GRAPH_ALLOW_UNSAFE_NODE: '1', AFYX_GRAPH_NO_DAEMON: '1' };
  const cli = fileURLToPath(new URL('../../afyx-graph/engine/dist/bin/afyx-graph.js', import.meta.url));
  const graph = (...args) => execFileSync(process.execPath, [cli, ...args], { cwd: project, env: environment, stdio: 'ignore' });
  const fresh = () => {
    const state = inspectGraphIndex(project, cli, process.execPath, environment, 30_000);
    assert.equal(state.indexReady, true, JSON.stringify(state));
    return state.indexFresh;
  };
  write('.gitignore', '.afyx-graph*/\n');
  write('base.js', 'export function base() { return 1; }\n');
  write('use.js', "import { base } from './base.js';\nexport function use() { return base(); }\n");
  git('init', '-q'); git('add', '.'); git('commit', '-qm', 'one');
  graph('init', project);
  assert.equal(fresh(), true, 'clean tree');

  write('use.js', "import { base } from './base.js';\nexport function use() { return base() + 1; }\n");
  assert.equal(fresh(), false, 'edited, not indexed');
  graph('sync', project);
  assert.equal(fresh(), true, 'edited and indexed');

  write('late.js', 'export function late() {}\n');
  assert.equal(fresh(), false, 'new untracked file');
  graph('sync', project);
  assert.equal(fresh(), true);

  git('add', '.'); git('commit', '-qm', 'two');
  assert.equal(fresh(), true, 'committing indexed content changes nothing');
  git('checkout', '-q', 'HEAD~1');
  assert.equal(fresh(), false, 'another commit with other content');
  git('checkout', '-q', '-');
  assert.equal(fresh(), true, 'back to the indexed content');
  rmSync(join(project, 'late.js'));
  assert.equal(fresh(), false, 'deleted file');
});

test('compact callers: counts, ambiguity, the 200 limit, and what its evidence can and cannot recover', { timeout: 120000 }, async (t) => {
  const project = realpathSync.native(mkdtempSync(join(tmpdir(), 'afyx-compact-real-')));
  t.after(() => rmSync(project, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }));
  const installRoot = join(project, '.afyx-install');
  const stateRoot = join(project, '.afyx-state');
  const write = (file, text) => { const path = join(project, file); mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text); };
  const source = (path) => JSON.stringify(new URL(path, import.meta.url).href);
  const environment = { ...process.env, AFYX_GRAPH_ALLOW_UNSAFE_NODE: '1', AFYX_GRAPH_NO_DAEMON: '1' };
  const cli = fileURLToPath(new URL('../../afyx-graph/engine/dist/bin/afyx-graph.js', import.meta.url));
  const graph = (...args) => execFileSync(process.execPath, [cli, ...args], { cwd: project, env: environment, encoding: 'utf8', maxBuffer: 1e8 });
  const callers = (file, symbol, prefix, count) => Array.from({ length: count }, (_, i) => write(`src/${prefix}/${prefix}-module-number-${i}.js`,
    `import { ${symbol} } from '../${file}';\nexport function ${prefix}CallerNumber${i}() { return ${symbol}(); }\n`));
  write('.gitignore', '.afyx*/\n');
  write('.afyx-install/package.json', '{"type":"module"}');
  write('.afyx-install/graph/current/lib/dist/bin/afyx-graph.js', `import(${source('../../afyx-graph/engine/dist/bin/afyx-graph.js')})`);
  for (const name of ['engine', 'errors']) write(`.afyx-install/context/current/dist/${name}.js`, `export * from ${source(`../../afyx-context/src/${name}.js`)}`);
  write('src/few.js', 'export function few() { return 1; }\n'); callers('few.js', 'few', 'few', 25);
  write('src/many.js', 'export function many() { return 1; }\n'); callers('many.js', 'many', 'many', 203);
  write('src/one.js', 'export function twice() { return 1; }\n'); callers('one.js', 'twice', 'left', 2);
  write('src/two.js', 'export function twice() { return 2; }\n'); callers('two.js', 'twice', 'right', 3);
  graph('init', project);

  const adapters = (compactGraphResults, env = environment) => createInstalledHostAdapters({ installRoot, projectRoot: project, stateRoot, environment: env, compactGraphResults });
  const ask = async (symbol, compact) => { const result = await adapters(compact)['afyx-graph']({ taskType: 'callers', payload: { symbol } }); assert.equal(result.status, 'SUCCESS', result.reason); return result; };
  const listed = (value) => value.definitions.map((item) => Object.values(item.callers).flat().length);
  const sha = (text) => createHash('sha256').update(text).digest('hex');
  const note = (result) => result.evidence.find((item) => item.kind === 'graph-compact-result');

  const full = await ask('few', false), compact = await ask('few', true);
  assert.deepEqual([JSON.parse(full.output).callers.length, JSON.parse(full.output).limit, JSON.parse(full.output).truncated], [20, 20, true], 'the public full contract');
  assert.deepEqual([listed(JSON.parse(compact.output)), JSON.parse(compact.output).total], [[25], 25]);
  assert.notEqual(sha(full.output), note(compact).fullSha256, 'detail full is another query, not the hashed original');
  const rerun = () => sha(JSON.stringify(JSON.parse(graph('callers', 'few', '--path', project, ...note(compact).query.split(' ').slice(1)))));
  assert.equal(note(compact).query, 'callers --json --limit 200');
  assert.equal(rerun(), note(compact).fullSha256, 'the named query repeats it while the index is unchanged');
  write('src/few/late.js', "import { few } from '../few.js';\nexport function late() { return few(); }\n");
  graph('sync', project);
  assert.notEqual(rerun(), note(compact).fullSha256, 'and no longer does once the index moved');

  const twice = JSON.parse((await ask('twice', true)).output);
  assert.equal(twice.ambiguous, true);
  assert.deepEqual(Object.fromEntries(twice.definitions.map((item) => [item.definition.filePath, Object.values(item.callers).flat().length])), { 'src/one.js': 2, 'src/two.js': 3 });

  const many = await ask('many', true), value = JSON.parse(many.output);
  assert.deepEqual([listed(value), value.total, value.limit, value.truncated], [[200], 203, 200, true]);
  assert.ok(Buffer.byteLength(many.output) > 20_000);

  // Activation: nothing for a known edit, Graph alone for a bounded answer, Graph then Context for a large one.
  const run = async (task, env = environment, off = []) => {
    const componentStates = Object.fromEntries(['afyx-graph', 'afyx-context'].map((id) => [id, { installed: true, enabled: !off.includes(id), healthy: true, compatible: true, authorized: true, sourceIdentity: 'fixture', indexReady: true, indexFresh: true }]));
    const result = await executeAfyxCapabilityRoute({ task, provider: 'codex', componentStates, adapters: adapters(true, env), environment: env, budgetLimits: { maxExecutionMs: 30_000 } });
    return { result, ran: result.results.filter((item) => item.status === 'EXECUTED').map((item) => item.componentId) };
  };
  assert.deepEqual((await run({ taskType: 'string-replacement', exactKnownSource: true })).ran, []);
  assert.deepEqual((await run({ taskType: 'callers', payload: { symbol: 'few' } })).ran, ['afyx-graph']);
  const large = { taskType: 'callers', payload: { symbol: 'many' } };
  assert.deepEqual((await run(large, { ...environment, AFYX_CONTEXT_OPT_IN: '0' })).ran, ['afyx-graph'], 'Context OFF leaves the Graph answer');
  assert.deepEqual((await run(large, environment, ['afyx-graph'])).ran, [], 'Graph OFF runs nothing');
  const composed = await run(large);
  assert.deepEqual(composed.ran, ['afyx-graph', 'afyx-context']);
  const reduced = composed.result.results.find((item) => item.componentId === 'afyx-context');
  const { AfyxContextEngine } = await import(new URL('../../afyx-context/src/engine.js', import.meta.url).href);
  const { stateRoot: stateDir, owner: ownerId, session: sessionId } = reduced.output.recovery;
  const reference = reduced.output.items.find((item) => item.reference).reference;
  assert.equal(new AfyxContextEngine({ stateDir, ownerId, sessionId }).retrieve(reference), many.output, 'Context stored the delivered compact result exactly');
});

test('compact callers and impact on real Python: 40 callers, a redefinition, and a caller the index has not seen', { timeout: 120000 }, async (t) => {
  const project = realpathSync.native(mkdtempSync(join(tmpdir(), 'afyx-compact-python-')));
  t.after(() => rmSync(project, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }));
  const installRoot = join(project, '.afyx-install');
  const write = (file, text) => { const path = join(project, file); mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text); };
  const environment = { ...process.env, AFYX_GRAPH_ALLOW_UNSAFE_NODE: '1', AFYX_GRAPH_NO_DAEMON: '1' };
  const cli = fileURLToPath(new URL('../../afyx-graph/engine/dist/bin/afyx-graph.js', import.meta.url));
  const graph = (...args) => execFileSync(process.execPath, [cli, ...args], { cwd: project, env: environment, encoding: 'utf8', maxBuffer: 1e8 });
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'core.autocrlf=false', ...args], { cwd: project, stdio: 'ignore' });
  write('.gitignore', '.afyx*/\n');
  write('.afyx-install/package.json', '{"type":"module"}');
  write('.afyx-install/graph/current/lib/dist/bin/afyx-graph.js', `import(${JSON.stringify(new URL('../../afyx-graph/engine/dist/bin/afyx-graph.js', import.meta.url).href)})`);
  // The B1 audit fixture: 40 callers of hub in 8 files, one second-level caller per file, and a redefined ovl.
  write('py/single/hub.py', 'def hub(x):\n    if x > 0:\n        return hub(x - 1)\n    return x\n');
  for (let f = 1; f <= 8; f++) {
    let text = 'from py.single.hub import hub\n';
    for (let i = 1; i <= 5; i++) text += `def caller_${String((f - 1) * 5 + i).padStart(2, '0')}(v):\n    return hub(v)\n\n`;
    write(`py/single/c${f}.py`, `${text}def mid_${f}(v):\n    return caller_${String((f - 1) * 5 + 1).padStart(2, '0')}(v)\n`);
  }
  write('py/overload/ov.py', 'def ovl(x):\n    return x\n\ndef ovl(x, y=0):\n    return x + y\n');
  write('py/overload/use.py', 'from py.overload.ov import ovl\n' + [1, 2, 3].map((i) => `def ov_user_${i}(v):\n    return ovl(v)\n`).join('\n'));
  git('init', '-q'); git('add', '.'); git('commit', '-qm', 'fixture');
  graph('init', project);

  const adapter = (compactGraphResults) => createInstalledHostAdapters({ installRoot, projectRoot: project, stateRoot: join(project, '.afyx-state'), environment, compactGraphResults })['afyx-graph'];
  const ask = async (taskType, symbol, compact = true) => { const result = await adapter(compact)({ taskType, payload: { symbol } }); assert.equal(result.status, 'SUCCESS', result.reason); return result; };
  const note = (result) => result.evidence.find((item) => item.kind === 'graph-compact-result');
  const names = (value, list) => value.definitions.flatMap((item) => (Array.isArray(item[list]) ? item[list] : Object.values(item[list]).flat()).map((node) => node.name)).sort();
  const sizes = {};

  // 40 callers at the same limit: the same callers, counts, and no node ids.
  const hubFull = JSON.parse(graph('callers', 'hub', '--path', project, '--json', '--limit', '200'));
  const hub = await ask('callers', 'hub'), hubCompact = JSON.parse(hub.output);
  assert.deepEqual([hubCompact.total, hubFull.total, 'truncated' in hubCompact], [40, 40, false]);
  assert.deepEqual(names(hubCompact, 'callers'), names(hubFull, 'callers'));
  assert.equal(names(hubCompact, 'callers').filter((name) => /^caller_\d\d$/.test(name)).length, 40);
  assert.equal(/"id":/.test(hub.output), false);
  assert.equal(note(hub).query, 'callers --json --limit 200');
  sizes.callersFull = note(hub).fullBytes; sizes.callersCompact = Buffer.byteLength(hub.output);
  assert.ok(sizes.callersCompact < sizes.callersFull);

  const impactFull = JSON.parse(graph('impact', 'hub', '--path', project, '--json'));
  const impact = await ask('impact', 'hub'), impactCompact = JSON.parse(impact.output);
  assert.deepEqual(names(impactCompact, 'affected'), names(impactFull, 'affected'));
  assert.ok(names(impactCompact, 'affected').includes('mid_8'), 'second-level callers are kept');
  sizes.impactFull = note(impact).fullBytes; sizes.impactCompact = Buffer.byteLength(impact.output);

  // A redefinition gives one definition two roots: the full result is delivered, at the compact limit.
  const ovlFull = JSON.parse(graph('callers', 'ovl', '--path', project, '--json', '--limit', '200'));
  assert.ok(ovlFull.definitions.some((item) => item.roots.length > 1), 'the fixture still has several roots');
  const ovl = await ask('callers', 'ovl');
  assert.deepEqual(JSON.parse(ovl.output), ovlFull, 'every overload location stays');
  assert.equal(note(ovl), undefined, 'no compact evidence for a result that was not compacted');

  // Caller 41 written but not indexed: status reports the index stale and routing does not use Graph.
  write('py/single/c9.py', 'from py.single.hub import hub\ndef caller_41(v):\n    return hub(v)\n');
  const stale = inspectGraphIndex(project, cli, process.execPath, environment, 30_000);
  assert.deepEqual([stale.indexReady, stale.indexFresh], [true, false]);
  const componentStates = { 'afyx-graph': { installed: true, enabled: true, healthy: true, compatible: true, authorized: true, sourceIdentity: 'fixture', indexReady: stale.indexReady, indexFresh: stale.indexFresh } };
  const route = await executeAfyxCapabilityRoute({ task: { taskType: 'callers', payload: { symbol: 'hub' } }, provider: 'codex', componentStates, adapters: { 'afyx-graph': adapter(true) }, environment, budgetLimits: { maxExecutionMs: 30_000 } });
  assert.equal(route.results.some((item) => item.componentId === 'afyx-graph' && item.status === 'EXECUTED'), false, 'a stale index is not used');
  graph('sync', project);
  assert.equal(inspectGraphIndex(project, cli, process.execPath, environment, 30_000).indexFresh, true);
  const after = await ask('callers', 'hub');
  assert.equal(JSON.parse(after.output).total, 41);
  assert.ok(names(JSON.parse(after.output), 'callers').includes('caller_41'));
  assert.notEqual(note(after).fullSha256, note(hub).fullSha256, 'the earlier hash does not match the new index');
  t.diagnostic(`bytes ${JSON.stringify(sizes)}`);
});
