import test from 'node:test';
import assert from 'node:assert/strict';
import { parseClaudeMcpGet } from '../afyx-claude-integration.mjs';
import { getHelpText, parseCliArgs } from '../afyx-npm-installer.mjs';
import { SEVEN_REGISTERED_COMPONENT_IDS, executeAfyxCapabilityRoute } from '../afyx-capability-orchestrator.mjs';

test('D1: parseClaudeMcpGet distinguishes workspace trust required from disconnected', () => {
  const out = [
    'afyx-graph:',
    '  Scope: User config (C:\\Users\\test\\.claude.json)',
    '  Status: Not checked (folder not trusted)',
    '  Type: stdio',
    '  Command: node',
    '  Args: server.js',
  ].join('\n');
  const parsed = parseClaudeMcpGet(out, 'afyx-graph');
  assert.ok(parsed);
  assert.equal(parsed.connected, false);
  assert.equal(parsed.pending, false);
  assert.equal(parsed.trustRequired, true);
});

test('D6: getHelpText clearly separates CLI commands from library/Host Bridge capabilities', () => {
  const help = getHelpText();
  assert.match(help, /Universal Native Capabilities \(library \/ Host Bridge APIs/);
  const parsed = parseCliArgs(['afyx-work-ledger']);
  assert.ok(parsed.errors.length > 0);
});

test('F14: Orchestrator partitions concurrent context budget across hop-0 batch', async () => {
  const componentStates = Object.fromEntries(SEVEN_REGISTERED_COMPONENT_IDS.map((id) => [id, {
    installed: true,
    enabled: true,
    healthy: true,
    compatible: true,
    authorized: true,
    sourceIdentity: 'airpa-test',
    ...(id === 'afyx-graph' ? { indexReady: true, indexFresh: true } : {}),
  }]));

  const observedBudgets = [];
  const res = await executeAfyxCapabilityRoute({
    provider: 'codex',
    componentStates,
    authorizations: Object.fromEntries(SEVEN_REGISTERED_COMPONENT_IDS.map((id) => [id, true])),
    providerPermissions: Object.fromEntries(SEVEN_REGISTERED_COMPONENT_IDS.map((id) => [id, true])),
    task: {
      id: 't-batch',
      taskType: 'refactor',
      intent: 'Cross-module refactor and architecture check',
      needsRelationalEvidence: true,
      workspaceIdentity: 'fixture/repository',
      sourceRevision: 'abc123',
    },
    budgetLimits: { maxContextBytes: 8192, maxExecutionMs: 2000, maxToolCalls: 4 },
    adapters: {
      'afyx-graph': async (req) => { observedBudgets.push(req.budgetLimits.maxContextBytes); return { status: 'EXECUTED', output: { ok: true } }; },
      'afyx-efficient-coding': async (req) => { observedBudgets.push(req.budgetLimits.maxContextBytes); return { status: 'EXECUTED', output: { ok: true } }; },
      'afyx-odoo-engineering': async (req) => { observedBudgets.push(req.budgetLimits.maxContextBytes); return { status: 'EXECUTED', output: { ok: true } }; },
      'afyx-forge': async (req) => { observedBudgets.push(req.budgetLimits.maxContextBytes); return { status: 'EXECUTED', output: { ok: true } }; },
    },
  });
  assert.ok(observedBudgets.length >= 2, `Expected >= 2 concurrent adapters, got ${observedBudgets.length}`);
  assert.ok(observedBudgets.every((b) => b <= 4096), `Expected partitioned budget <= 4096, got ${JSON.stringify(observedBudgets)}`);
  assert.ok(res.results.length >= 2);
});

test('F15: Orchestrator reports unsettled execution on timeout', async () => {
  const componentStates = Object.fromEntries(SEVEN_REGISTERED_COMPONENT_IDS.map((id) => [id, {
    installed: true,
    enabled: true,
    healthy: true,
    compatible: true,
    authorized: true,
    sourceIdentity: 'airpa-test',
    ...(id === 'afyx-graph' ? { indexReady: true, indexFresh: true } : {}),
  }]));

  const res = await executeAfyxCapabilityRoute({
    provider: 'codex',
    componentStates,
    authorizations: Object.fromEntries(SEVEN_REGISTERED_COMPONENT_IDS.map((id) => [id, true])),
    providerPermissions: Object.fromEntries(SEVEN_REGISTERED_COMPONENT_IDS.map((id) => [id, true])),
    task: {
      id: 't-timeout',
      taskType: 'impact-analysis',
      objective: 'analyze cross-module architecture dependencies',
      workspaceIdentity: 'fixture/repository',
      sourceRevision: 'abc123',
      payloadSizeBytes: 30000,
    },
    budgetLimits: { maxContextBytes: 8192, maxExecutionMs: 30, maxToolCalls: 4 },
    adapters: {
      'afyx-graph': async () => new Promise(() => {}), // intentionally never settles
    },
  });
  const graphRes = res.results.find((r) => r.componentId === 'afyx-graph');
  assert.ok(graphRes);
  assert.equal(graphRes.status, 'FAILED');
  assert.equal(graphRes.cancellationTruth, 'TIMEOUT_SIGNAL_SENT_UNSETTLED');
  assert.equal(graphRes.unsettledExecution, true);
});
