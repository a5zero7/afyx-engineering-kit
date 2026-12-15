import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { executeAfyxCapabilityRoute } from '../afyx-capability-orchestrator.mjs';
import { createInstalledHostAdapters } from '../afyx-host-adapters.mjs';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SOURCE = join(REPO, 'afyx-context', 'src');
const sha256 = (text) => createHash('sha256').update(text).digest('hex');
const bytes = (value) => Buffer.byteLength(JSON.stringify(value), 'utf8');

// ~25 KB of Graph `callers --json` shaped evidence.
const GRAPH_JSON = JSON.stringify({ symbol: 'OrderService.submit', callers: Array.from({ length: 285 }, (_, i) => ({
  file: `src/orders/handler${i}.ts`, line: 10 + i, caller: `handle${i}`, confidence: i === 199 ? 'stale index entry' : 'exact' })) });
const GRAPH_PROSE = `**Exploration**\n${Array.from({ length: 400 }, (_, i) => `The service at step ${i} delegates to the repository layer.`).join('\n')}`;

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'afyx-supersede-'));
  const installRoot = join(root, 'install');
  const projectRoot = join(root, 'project');
  const dist = join(installRoot, 'context', 'current', 'dist');
  mkdirSync(projectRoot, { recursive: true });
  cpSync(SOURCE, dist, { recursive: true });
  return { root, installRoot, projectRoot, cli: join(dist, 'cli.js') };
}

async function graphThenContext(fx, graphOutput, mode) {
  const installed = createInstalledHostAdapters({ installRoot: fx.installRoot, projectRoot: fx.projectRoot,
    stateRoot: join(fx.root, `state-${mode}`), environment: { AFYX_CONTEXT_EXECUTION: mode } });
  const ready = { installed: true, enabled: true, healthy: true, compatible: true, authorized: true, sourceIdentity: 'test' };
  return executeAfyxCapabilityRoute({
    task: { id: 'tp03-c2', intent: 'OrderService refactor', taskType: 'feature-refactor',
      needsRelationalEvidence: true, needsContextOptimization: true },
    provider: 'codex',
    componentStates: { 'afyx-graph': { ...ready, indexReady: true, indexFresh: true }, 'afyx-context': ready },
    adapters: {
      'afyx-graph': () => ({ status: 'SUCCESS', output: graphOutput, contextBytes: Buffer.byteLength(graphOutput) }),
      'afyx-context': installed['afyx-context'],
    },
  });
}

for (const mode of ['in-process', 'subprocess']) {
  test(`${mode}: an ACO projection supersedes the raw Graph payload with exact recovery`, async () => {
    const fx = fixture();
    try {
      const result = await graphThenContext(fx, GRAPH_JSON, mode);
      const [graph, context] = result.results;
      assert.equal(result.executionStatus, 'EXECUTED');
      assert.equal(graph.componentId, 'afyx-graph');
      assert.equal(graph.status, 'EXECUTED');
      assert.equal(context.componentId, 'afyx-context');
      assert.deepEqual(context.evidence.at(-1), { kind: 'context-execution', value: mode });

      const item = context.output.items.find((entry) => entry.projection);
      assert.ok(item, 'Context delivered a readable projection');
      assert.deepEqual(graph.output, { supersededBy: { componentId: 'afyx-context', capability: context.capability },
        sha256: sha256(GRAPH_JSON), bytes: Buffer.byteLength(GRAPH_JSON), reference: item.reference });
      assert.match(context.output.renderedContext, /\[projection json: \d+ of 285 records shown/);
      assert.match(context.output.renderedContext, /"caller":"handle199","confidence":"stale index entry"/, 'anomaly kept');
      assert.equal(result.metrics.graphPayloadsSuperseded, 1);

      const { stateRoot, owner, session } = context.output.recovery;
      const got = spawnSync(process.execPath, [fx.cli, 'get', '--state', stateRoot, '--owner', owner, '--session', session,
        '--reference', graph.output.reference], { encoding: 'utf8', windowsHide: true });
      assert.equal(got.status, 0, got.stderr);
      assert.equal(got.stdout, GRAPH_JSON, 'the superseded Graph payload recovers byte for byte');

      // Net envelope: one representation instead of raw Graph plus Context.
      const additive = bytes([{ ...graph, output: GRAPH_JSON }, context]);
      const superseded = bytes(result.results);
      assert.ok(superseded <= additive * 0.7, `net saving ${(1 - superseded / additive).toFixed(3)} must be >= 30%`);
      assert.ok(superseded < bytes({ ...graph, output: GRAPH_JSON }), 'smaller than the raw Graph result alone');
      assert.equal(result.metrics.contextBytes, result.results.reduce((sum, entry) => sum + entry.contextBytes, 0));
    } finally {
      rmSync(fx.root, { recursive: true, force: true });
    }
  });
}

test('without a readable projection the Graph payload stays inline (no supersede)', async () => {
  const fx = fixture();
  try {
    const result = await graphThenContext(fx, GRAPH_PROSE, 'in-process');
    const [graph, context] = result.results;
    assert.equal(graph.output, GRAPH_PROSE);
    assert.equal(context.output.items.some((entry) => entry.projection), false);
    assert.equal(result.metrics.graphPayloadsSuperseded, undefined);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});
