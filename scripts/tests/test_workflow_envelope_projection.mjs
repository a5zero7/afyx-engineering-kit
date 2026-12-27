import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';

import { invokeHostWorkflow, projectWorkflowEnvelope, resolveWorkflowDetail, serveHostMcpBridge } from '../afyx-host-bridge.mjs';

const entry = (componentId, overrides = {}) => ({
  componentId, capability: `${componentId}-capability`, installed: true, enabled: true, healthy: true,
  compatible: true, authorized: false, available: false, reason: 'UNAUTHORIZED_OR_UNVERIFIED',
  sourceIdentity: null, observationSource: 'NATIVE_FILESYSTEM_DISCOVERY', ...overrides,
});

function rawResult() {
  return {
    contract: 'AfyxUniversalInterop/v1',
    status: 'DEGRADED',
    assuranceLevel: 'L1',
    classification: { directSource: false, relational: true, assuranceLevel: 'L1', riskLevel: 'LOW', customComponentId: null, manualSelection: [] },
    domainAuthorities: { 'repository-graph-evidence': 'afyx-graph' },
    requests: [{ targetComponentId: 'afyx-context' }],
    degradations: [{ componentId: 'efficient-coding', reason: 'UNAUTHORIZED_OR_UNVERIFIED' }],
    diagnostics: [],
    results: [{ componentId: 'afyx-graph', status: 'COMPLETED' }],
    discovery: {
      contract: 'AfyxUniversalInterop/v1', provider: 'codex', providerKnown: true,
      capabilities: Object.fromEntries(['afyx-graph', 'afyx-context', 'efficient-coding', 'afyx-forge', 'afyx-ui-architect']
        .map((id, index) => [id, entry(id, index === 0 ? { available: true, authorized: true, reason: 'AVAILABLE', sourceIdentity: 'sha256:abc' } : {})])),
    },
    metrics: { registeredTools: ['a', 'b', 'c'], discoveredTools: ['a'], selectedTools: ['afyx-ui-architect'], toolCalls: 0, planningMs: 1.2289999999999992 },
  };
}

test('compact keeps every top-level key and lists only involved components with counts', () => {
  const raw = rawResult();
  const compact = projectWorkflowEnvelope(raw, 'compact');
  assert.deepEqual(Object.keys(compact).filter((key) => key !== 'envelopeDetail'), Object.keys(raw));
  assert.equal(compact.envelopeDetail, 'compact');
  assert.deepEqual(Object.keys(compact.discovery.capabilities).sort(),
    ['afyx-context', 'afyx-graph', 'afyx-ui-architect', 'efficient-coding']);
  assert.deepEqual(compact.discovery.summary, { registered: 5, available: 1, omitted: 1 });
  assert.equal(compact.discovery.observationSource, 'NATIVE_FILESYSTEM_DISCOVERY');
  assert.deepEqual(compact.discovery.capabilities['afyx-graph'], {
    capability: 'afyx-graph-capability', installed: true, enabled: true, healthy: true, compatible: true,
    authorized: true, available: true, reason: 'AVAILABLE', sourceIdentity: 'sha256:abc',
  });
  assert.equal(compact.discovery.capabilities['afyx-context'].available, false);
  assert.equal('sourceIdentity' in compact.discovery.capabilities['afyx-context'], false);
  assert.equal(compact.metrics.registeredToolCount, 3);
  assert.equal(compact.metrics.discoveredToolCount, 1);
  assert.equal('registeredTools' in compact.metrics, false);
  assert.equal(compact.metrics.toolCalls, 0);
  assert.equal(compact.metrics.planningMs, 1.229);
  assert.deepEqual(compact.classification, { relational: true, riskLevel: 'LOW' });
  assert.deepEqual(raw, rawResult(), 'projection must not mutate the workflow result');
});

test('compact does not send a long text of the payload back', () => {
  const text = 'x'.repeat(5000);
  const raw = { ...rawResult(), requests: [
    { targetComponentId: 'afyx-context', payload: { taskText: text, target: 'src/a.js', paths: ['src', text] } },
    { targetComponentId: 'afyx-graph', payload: text },
  ] };
  const before = structuredClone(raw);
  const sent = '[5000 characters, as sent]';
  assert.deepEqual(projectWorkflowEnvelope(raw, 'compact').requests, [
    { targetComponentId: 'afyx-context', payload: { taskText: sent, target: 'src/a.js', paths: ['src', sent] } },
    { targetComponentId: 'afyx-graph', payload: sent },
  ]);
  assert.deepEqual(raw, before, 'projection must not mutate the workflow result');
  assert.equal(projectWorkflowEnvelope(raw).requests[1].payload, text);
});

test('mixed observation sources and foreign component ids stay explicit per entry', () => {
  const raw = rawResult();
  raw.discovery.capabilities['afyx-context'].observationSource = 'HOST_REPORTED';
  raw.discovery.capabilities['afyx-graph'].componentId = 'afyx-graph-alias';
  const compact = projectWorkflowEnvelope(raw, 'compact');
  assert.equal('observationSource' in compact.discovery, false);
  assert.equal(compact.discovery.capabilities['afyx-context'].observationSource, 'HOST_REPORTED');
  assert.equal(compact.discovery.capabilities['afyx-graph'].componentId, 'afyx-graph-alias');
});

test('full detail is the default and returns the workflow result unchanged', () => {
  const raw = rawResult();
  assert.equal(projectWorkflowEnvelope(raw), raw);
  assert.equal(projectWorkflowEnvelope(raw, 'full'), raw);
  assert.equal(resolveWorkflowDetail({}), 'full');
  assert.equal(resolveWorkflowDetail({ AFYX_WORKFLOW_DETAIL: 'bogus' }), 'full');
  assert.equal(resolveWorkflowDetail({ AFYX_WORKFLOW_DETAIL: ' Compact ' }), 'compact');
});

test('invokeHostWorkflow keeps the documented v1 envelope by default and compacts on request', async () => {
  const root = mkdtempSync(join(tmpdir(), 'afyx-envelope-'));
  try {
    const home = join(root, 'home');
    const project = join(root, 'project');
    mkdirSync(join(home, 'install', 'components'), { recursive: true });
    mkdirSync(project, { recursive: true });
    writeFileSync(join(project, 'a.js'), 'export const a = 1;\n');
    const options = {
      task: { taskType: 'general', payload: { taskText: 'Write a short greeting message' } },
      projectRoot: project,
      installRoot: join(home, 'install'),
      environment: { ...process.env, HOME: home, USERPROFILE: home, AFYX_TRACE_ENABLED: '0' },
    };
    const full = await invokeHostWorkflow(options);
    const compact = await invokeHostWorkflow({ ...options, detail: 'compact' });
    const optedIn = { ...options, environment: { ...options.environment, AFYX_WORKFLOW_DETAIL: 'compact' } };
    assert.equal((await invokeHostWorkflow(optedIn)).envelopeDetail, 'compact');
    assert.equal('envelopeDetail' in await invokeHostWorkflow({ ...optedIn, detail: 'full' }), false);
    // Metrics named by docs/AFYX_SMART_SCOPING_CONTRACT.md.
    for (const key of ['registeredTools', 'discoveredTools', 'selectedTools', 'loadedTools', 'invokedTools', 'schemaBytes',
      'schemaLatencyMs', 'planningMs', 'contextBytes', 'elapsedMs', 'unnecessaryInvocationCount', 'blockedOutOfScopeRequests']) {
      assert.ok(key in full.metrics, key);
    }
    assert.equal(compact.envelopeDetail, 'compact');
    assert.equal('envelopeDetail' in full, false);
    assert.ok(Array.isArray(full.metrics.registeredTools));
    assert.equal(compact.metrics.registeredToolCount, full.metrics.registeredTools.length);
    assert.equal(compact.discovery.summary.registered, Object.keys(full.discovery.capabilities).length);
    assert.equal(compact.status, full.status);
    assert.deepEqual(compact.degradations, full.degradations);
    assert.ok(Buffer.byteLength(JSON.stringify(compact)) < Buffer.byteLength(JSON.stringify(full)));
    await assert.rejects(invokeHostWorkflow({ ...options, detail: 'verbose' }), /INVALID_DETAIL/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('MCP forwards detail, rejects invalid detail and keeps structuredContent with text', async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const calls = [];
  let raw = '';
  output.on('data', (chunk) => { raw += chunk; });
  serveHostMcpBridge({ input, output, exitOnShutdown: false, projectRoot: tmpdir(),
    invokeWorkflow: async (options) => { calls.push(options.detail); return { status: 'COMPLETED' }; } });
  const task = { taskType: 'general', payload: { taskText: 'hello' } };
  [{ task }, { task, detail: 'full' }, { task, detail: 'compact' }, { task, detail: 'all' }]
    .forEach((args, id) => input.write(JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'afyx_workflow', arguments: args } }) + '\n'));
  input.end();
  await new Promise((resolve) => setImmediate(resolve));
  const replies = raw.trim().split('\n').map((line) => JSON.parse(line));
  assert.deepEqual(calls, [undefined, 'full', 'compact']);
  assert.equal(replies.find((row) => row.id === 3).error?.code, -32602);
  const first = replies.find((row) => row.id === 0).result;
  assert.deepEqual(first.structuredContent, { status: 'COMPLETED' });
  assert.equal(first.content[0].text, JSON.stringify(first.structuredContent));
});
