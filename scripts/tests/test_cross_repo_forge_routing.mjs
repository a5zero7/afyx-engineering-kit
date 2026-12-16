import assert from 'node:assert/strict';
import test from 'node:test';
import { executeAfyxCapabilityRoute, resolveAfyxCapabilityRoute } from '../afyx-capability-orchestrator.mjs';

const IDS = ['afyx-graph', 'afyx-context', 'afyx-forge'];
const ready = (overrides = {}) => Object.fromEntries(IDS.map((id) => [id, {
  installed: true, enabled: true, healthy: true, compatible: true, authorized: true,
  sourceIdentity: 'fixture', indexReady: true, indexFresh: true, ...overrides[id],
}]));
const task = (extra = {}) => ({ taskType: 'impact', forgeAdvice: true, needsRelationalEvidence: true,
  payload: { file: 'schema.graphql', symbol: 'Query.lookup', peerProjectPaths: ['/peer'] }, ...extra });
const route = (options = {}) => resolveAfyxCapabilityRoute({ provider: 'codex', task: task(), componentStates: ready(),
  environment: {}, providerPermissions: { 'afyx-forge': true }, ...options });
const targets = (value) => value.requests.map((item) => item.targetComponentId);

test('a cross-repository request that asks for advice schedules Graph and Forge on every provider', () => {
  for (const provider of ['codex', 'claude', 'antigravity']) {
    const value = route({ provider });
    assert.deepEqual(targets(value), ['afyx-graph', 'afyx-forge'], provider);
    assert.equal(value.status, 'READY');
    assert.equal(value.diagnostics.some((item) => item.code === 'SUPPORTING_LIMIT_REACHED'), false);
  }
});

test('Forge stays idle when advice was not asked for, and on the direct-source path', () => {
  assert.deepEqual(targets(route({ task: task({ forgeAdvice: undefined }) })), ['afyx-graph']);
  const direct = route({ task: { taskType: 'simple-edit', knownFile: true, filePath: 'src/a.js' } });
  assert.equal(direct.directSourceFastPath, true);
  assert.deepEqual(targets(direct), []);
});

for (const [name, options, reason] of [
  ['not installed', { componentStates: ready({ 'afyx-forge': { installed: false } }) }, 'NOT_INSTALLED'],
  ['not authorized', { componentStates: ready({ 'afyx-forge': { authorized: false } }), providerPermissions: {} }, null],
  ['explicitly OFF', { environment: { AFYX_FORGE_OPT_IN: '0' } }, 'EXPLICITLY_DISABLED'],
]) {
  test(`Forge ${name}: Graph still runs and the gap is reported`, () => {
    const value = route(options);
    assert.deepEqual(targets(value), ['afyx-graph']);
    const gap = value.degradations.find((item) => item.componentId === 'afyx-forge');
    assert.ok(gap, JSON.stringify(value.degradations));
    if (reason) assert.equal(gap.reason, reason);
    assert.equal(value.status, 'DEGRADED');
  });
}

test('Context OFF is reported and does not cost Forge its place', () => {
  const value = route({ environment: { AFYX_CONTEXT_OPT_IN: '0' } });
  assert.deepEqual(targets(value), ['afyx-graph', 'afyx-forge']);
  assert.equal(value.degradations.find((item) => item.componentId === 'afyx-context')?.reason, 'EXPLICITLY_DISABLED');
});

test('autonomous execution stays blocked', () => {
  assert.equal(route({ task: task({ autonomousExecution: true }) }).status, 'BLOCKED');
});

test('Forge receives executed Graph evidence and runs once', async () => {
  const calls = [];
  const evidence = { contract: 'AfyxCrossRepoContractImpact/v1', producer: { repository: 'producer' } };
  const result = await executeAfyxCapabilityRoute({ provider: 'codex', task: task(), componentStates: ready(), environment: {},
    providerPermissions: { 'afyx-forge': true }, adapters: {
      'afyx-graph': () => { calls.push('graph'); return { status: 'SUCCESS', output: evidence }; },
      'afyx-context': () => { calls.push('context'); return { status: 'SUCCESS', output: {} }; },
      'afyx-forge': (request) => { calls.push('forge'); assert.equal(request.sourceResult.output.contract, evidence.contract); return { status: 'SUCCESS', output: { mode: 'PLAN' } }; },
    } });
  assert.deepEqual(calls.filter((item) => item !== 'context'), ['graph', 'forge']);
  assert.equal(result.metrics.unnecessaryInvocationCount, 0);
});

test('outside cross-repository requests the limit of two holds and a lost request is named', () => {
  const value = resolveAfyxCapabilityRoute({ provider: 'codex', componentStates: ready(), environment: {}, providerPermissions: { 'afyx-forge': true },
    task: { taskType: 'relationship-analysis', needsRelationalEvidence: true, needsContextOptimization: true, forgeAdvice: true } });
  assert.equal(targets(value).includes('afyx-forge'), false);
  assert.ok(value.diagnostics.some((item) => item.code === 'SUPPORTING_LIMIT_REACHED' && item.severity === 'INFO'));
});
