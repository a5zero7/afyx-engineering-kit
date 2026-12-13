import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import test from 'node:test';

import {
  allocateWaterFillBudgets,
  captureWorkspaceSnapshot,
  clearWorkspaceSnapshotCache,
  compressContextItems,
} from '../../afyx-context/src/index.js';
import {
  executeAfyxCapabilityRoute,
  resolveAfyxCapabilityRoute,
} from '../afyx-capability-orchestrator.mjs';

function makeSnapshotFixture() {
  const root = mkdtempSync(join(tmpdir(), 'afyx-awa03-'));
  mkdirSync(join(root, '.git'), { recursive: true });
  mkdirSync(join(root, '.afyx-graph-g2'), { recursive: true });
  mkdirSync(join(root, '.afyx-ledger'), { recursive: true });
  mkdirSync(join(root, 'src'), { recursive: true });

  writeFileSync(join(root, '.git', 'HEAD'), 'ref: refs/heads/dev\n');
  writeFileSync(join(root, '.afyx-graph-g2', 'afyx-graph.db'), '');
  writeFileSync(join(root, '.afyx-graph-g2', 'freshness.json'), JSON.stringify({ status: 'FRESH' }));
  writeFileSync(join(root, '.afyx-ledger', 'task-1.json'), '{}');
  writeFileSync(join(root, 'package.json'), JSON.stringify({
    name: 'awa03-fixture',
    scripts: { test: 'node --test', lint: 'eslint .' },
  }));
  writeFileSync(join(root, 'src', 'app.js'), 'export const x = 1;\n');
  writeFileSync(join(root, '.env'), 'API_KEY=secret\n');
  return root;
}

test('AWA-03.1 captureWorkspaceSnapshot: cold/warm cache, fingerprint invalidation, privacy, and explicit OFF', () => {
  clearWorkspaceSnapshotCache();
  const root = makeSnapshotFixture();
  try {
    const disabled = captureWorkspaceSnapshot(root, { enabled: false });
    assert.equal(disabled.status, 'DISABLED');
    assert.equal(disabled.reason, 'EXPLICIT_OFF');

    const prevEnv = process.env.AFYX_WORKSPACE_SNAPSHOT;
    process.env.AFYX_WORKSPACE_SNAPSHOT = '0';
    try {
      const envDisabled = captureWorkspaceSnapshot(root);
      assert.equal(envDisabled.status, 'DISABLED');
    } finally {
      if (prevEnv === undefined) delete process.env.AFYX_WORKSPACE_SNAPSHOT;
      else process.env.AFYX_WORKSPACE_SNAPSHOT = prevEnv;
    }

    const cold = captureWorkspaceSnapshot(root);
    assert.equal(cold.status, 'READY');
    assert.equal(cold.cacheHit, false);
    assert.equal(cold.withinBudget, true);
    assert.equal(cold.snapshot.git.branch, 'dev');
    assert.equal(cold.snapshot.graph.generation, 'g2');
    assert.equal(cold.snapshot.graph.freshness, 'FRESH');
    assert.equal(cold.snapshot.continuity.entryCount, 1);
    assert.equal(cold.snapshot.project.packageName, 'awa03-fixture');
    assert.ok(!cold.snapshot.topEntries.includes('.env'));

    const warm = captureWorkspaceSnapshot(root);
    assert.equal(warm.cacheHit, true);

    // Mutate git HEAD -> invalidates warm cache automatically
    writeFileSync(join(root, '.git', 'HEAD'), 'ref: refs/heads/feature/awa03\n');
    const invalidated = captureWorkspaceSnapshot(root);
    assert.equal(invalidated.cacheHit, false);
    assert.equal(invalidated.snapshot.git.branch, 'feature/awa03');

    // Tight budget truncation
    const tight = captureWorkspaceSnapshot(root, { forceRefresh: true, maxContextBytes: 256 });
    assert.equal(tight.budgetTruncated, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('AWA-03.2 allocateWaterFillBudgets: redistributes unused budget, preserves critical & UTF-8, and records recovery', () => {
  const sections = [
    { id: 'err-critical', text: 'CRITICAL_ERROR: auth token invalid', critical: true, priority: 10, references: ['log://1'] },
    { id: 'small-info', text: 'ok: 12 bytes', priority: 1 },
    { id: 'large-body', text: 'αβγδε🚀'.repeat(120), priority: 2, references: ['file://src/app.js#L1-L50'] },
  ];

  const wf = allocateWaterFillBudgets(sections, { maxBytes: 600 });
  assert.equal(wf.contract, 'afyx-water-fill-budget-v1');
  assert.ok(wf.metrics.consumedBytes <= 600);

  const errOut = wf.sections.find((s) => s.id === 'err-critical');
  const smallOut = wf.sections.find((s) => s.id === 'small-info');
  const largeOut = wf.sections.find((s) => s.id === 'large-body');

  assert.equal(errOut.status, 'FULL');
  assert.equal(smallOut.status, 'FULL');
  assert.equal(largeOut.status, 'PARTIAL');
  assert.ok(largeOut.bytes > 400, 'unused bytes from small-info must be redistributed to large-body');
  assert.ok(!largeOut.text.includes('\uFFFD'), 'UTF-8 multibyte slicing must not produce replacement chars');
  assert.ok(wf.omitted.some((o) => o.id === 'large-body' && o.originalSha256));
  assert.ok(wf.recoveryReferences.includes('file://src/app.js#L1-L50'));

  // Backward compatibility with compressContextItems
  const legacy = compressContextItems([{ id: 'c1', text: 'hello world' }]);
  assert.equal(legacy.contract, 'afyx-context-budget-v1');
  assert.equal(legacy.admitted.length, 1);
});

test('AWA-03.3 Orchestrator routing, simple-task bypass, and cold/warm comparative telemetry', async () => {
  clearWorkspaceSnapshotCache();
  const root = makeSnapshotFixture();
  const readyStates = {
    'afyx-context': {
      installed: true,
      enabled: true,
      healthy: true,
      authorized: true,
      compatible: true,
      fresh: true,
      version: '1.0.0',
      sourceIdentity: 'afyx-context@0.1.0',
    },
  };
  try {
    const tSimple0 = performance.now();
    const simpleRoute = resolveAfyxCapabilityRoute({
      provider: 'codex',
      task: { taskType: 'simple-edit', intent: 'Rename variable in src/app.js', filePath: 'src/app.js' },
      componentStates: readyStates,
    });
    const simpleOverheadMs = Number((performance.now() - tSimple0).toFixed(3));
    assert.equal(simpleRoute.directSourceFastPath, true);
    assert.equal(simpleRoute.requests.length, 0);

    const coldRun = await executeAfyxCapabilityRoute({
      provider: 'codex',
      task: {
        id: 'awa03-snap-cold',
        taskType: 'workspace-snapshot',
        intent: 'Orient in workspace',
        workspaceIdentity: root,
      },
      componentStates: readyStates,
    });
    const warmRun = await executeAfyxCapabilityRoute({
      provider: 'codex',
      task: {
        id: 'awa03-snap-warm',
        taskType: 'workspace-snapshot',
        intent: 'Orient in workspace again',
        workspaceIdentity: root,
      },
      componentStates: readyStates,
    });

    const coldOut = coldRun.results.find((r) => r.componentId === 'afyx-context').output;
    const warmOut = warmRun.results.find((r) => r.componentId === 'afyx-context').output;
    assert.equal(coldOut.status, 'READY');
    assert.equal(coldOut.cacheHit, false);
    assert.equal(warmOut.cacheHit, true);

    const wfBench = allocateWaterFillBudgets([
      { id: 's1', text: 'short', priority: 1 },
      { id: 's2', text: 'data '.repeat(200), priority: 2, references: ['ref://s2'] },
    ], { maxBytes: 800 });

    console.log(JSON.stringify({
      benchmark: 'AWA-03',
      coldSnapshotMs: coldOut.elapsedMs,
      warmSnapshotMs: warmOut.elapsedMs,
      snapshotBytes: coldOut.bytes,
      discoveryCallsBefore: 4, // git + manifest + graph status + ledger check
      discoveryCallsAfter: 1,  // single workspace-snapshot
      waterFillUtilizationRatio: wfBench.metrics.utilizationRatio,
      simpleTaskBypassMs: simpleOverheadMs,
    }));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
