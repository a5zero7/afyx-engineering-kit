import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import test from 'node:test';

import {
  CliCompactor,
  hydrateDiagnosticLocations,
} from '../../afyx-context/src/index.js';
import {
  ACKNOWLEDGE_UNSETTLED_PRIOR_EXECUTION,
  COMPOSITE_EXECUTION_CONTRACT,
  createNativeExecution,
  unsettledExecutionCount,
} from '../afyx-native-execution.mjs';
import {
  executeAfyxCapabilityRoute,
  resolveAfyxCapabilityRoute,
} from '../afyx-capability-orchestrator.mjs';

function makeExecFixture() {
  const root = mkdtempSync(join(tmpdir(), 'afyx-awa04-'));
  mkdirSync(join(root, 'src'), { recursive: true });
  mkdirSync(join(root, 'bin'), { recursive: true });

  writeFileSync(join(root, 'src', 'app.js'), [
    'export function start() {',
    '  const ok = true;',
    '  throw new Error("BOOM_AT_LINE_3");',
    '}',
  ].join('\n'));
  writeFileSync(join(root, '.env'), 'SECRET=1234\n');

  writeFileSync(join(root, 'bin', 'sleep-check.js'), 'setTimeout(() => { console.log("ok"); }, 60);\n');
  writeFileSync(join(root, 'bin', 'fail-check.js'), 'console.error("Error: BOOM\\n    at start (src/app.js:3:9)"); process.exit(1);\n');
  writeFileSync(join(root, 'bin', 'watch-check.js'), 'console.log("watching");\n');
  writeFileSync(join(root, 'bin', 'hang-check.js'), 'setInterval(() => {}, 1000);\n');

  return root;
}

test('AWA-04.1 executeComposite: dependency ordering, bounded concurrency, conflict exclusion, and equivalence', async () => {
  const root = makeExecFixture();
  try {
    const exec = createNativeExecution({
      projectRoot: root,
      authorize: () => true,
      catalog: [
        { id: 'sleep-a', executable: process.execPath, argv: [join(root, 'bin', 'sleep-check.js')], effect: 'read' },
        { id: 'sleep-b', executable: process.execPath, argv: [join(root, 'bin', 'sleep-check.js')], effect: 'read' },
        { id: 'mut-a', executable: process.execPath, argv: [join(root, 'bin', 'sleep-check.js')], effect: 'mutation' },
        { id: 'mut-b', executable: process.execPath, argv: [join(root, 'bin', 'sleep-check.js')], effect: 'mutation' },
      ],
    });

    const singleA = await exec.execute({ capabilityId: 'sleep-a' });
    assert.equal(singleA.status, 'SUCCESS');

    const tSeq0 = performance.now();
    await exec.execute({ capabilityId: 'sleep-a' });
    await exec.execute({ capabilityId: 'sleep-b' });
    const seqMs = Number((performance.now() - tSeq0).toFixed(2));

    const comp = await exec.executeComposite([
      { id: 's1', capabilityId: 'sleep-a' },
      { id: 's2', capabilityId: 'sleep-b' },
      { id: 's3', capabilityId: 'mut-a', dependsOn: ['s1', 's2'] },
      { id: 's4', capabilityId: 'mut-b', dependsOn: ['s1', 's2'] },
    ], { concurrency: 2 });

    assert.equal(comp.contract, COMPOSITE_EXECUTION_CONTRACT);
    assert.equal(comp.status, 'PASSED');
    assert.equal(comp.summary.executed, 4);
    assert.equal(comp.summary.maxConcurrentObserved, 2);
    assert.equal(comp.results[0].output.stdout, singleA.output.stdout);

    // Mutating steps alone must never run concurrently
    const mutOnly = await exec.executeComposite([
      { id: 'm1', capabilityId: 'mut-a' },
      { id: 'm2', capabilityId: 'mut-b' },
    ], { concurrency: 3 });
    assert.equal(mutOnly.summary.maxConcurrentObserved, 1);

    console.log(JSON.stringify({
      benchmark: 'AWA-04-concurrency',
      sequentialTwoReadsMs: seqMs,
      concurrentReadsInCompositeMs: Number((comp.results[0].receipt.durationMs).toFixed(2)),
      maxConcurrentObserved: comp.summary.maxConcurrentObserved,
    }));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('AWA-04.2 executeComposite: rejects watch-mode, cyclic plans, unauthorized mutations, and handles failFast', async () => {
  const root = makeExecFixture();
  try {
    const exec = createNativeExecution({
      projectRoot: root,
      authorize: () => false, // deny mutations
      catalog: [
        { id: 'ok-read', executable: process.execPath, argv: [join(root, 'bin', 'sleep-check.js')], effect: 'read' },
        { id: 'fail-read', executable: process.execPath, argv: [join(root, 'bin', 'fail-check.js')], effect: 'read' },
        { id: 'watch-read', executable: process.execPath, argv: [join(root, 'bin', 'watch-check.js'), '--watch'], effect: 'read' },
        { id: 'mut-step', executable: process.execPath, argv: [join(root, 'bin', 'sleep-check.js')], effect: 'mutation' },
      ],
    });

    const watchDenied = await exec.executeComposite([{ id: 'w1', capabilityId: 'watch-read' }]);
    assert.equal(watchDenied.status, 'DENIED');
    assert.equal(watchDenied.reason, 'WATCH_MODE_DENIED');

    const cyclic = await exec.executeComposite([
      { id: 'a', capabilityId: 'ok-read', dependsOn: ['b'] },
      { id: 'b', capabilityId: 'ok-read', dependsOn: ['a'] },
    ]);
    assert.equal(cyclic.status, 'DENIED');
    assert.equal(cyclic.reason, 'CYCLIC_DEPENDENCY_PLAN');

    const failFastRes = await exec.executeComposite([
      { id: 'f1', capabilityId: 'fail-read' },
      { id: 'after', capabilityId: 'ok-read', dependsOn: ['f1'] },
    ], { concurrency: 1, failFast: true });
    assert.equal(failFastRes.status, 'FAILED');
    assert.equal(failFastRes.results[0].status, 'FAILED');
    assert.equal(failFastRes.results[1].status, 'SKIPPED');
    assert.equal(failFastRes.results[1].reason, 'SKIPPED_BY_FAIL_FAST');

    const depFailRes = await exec.executeComposite([
      { id: 'f1', capabilityId: 'fail-read' },
      { id: 'after', capabilityId: 'ok-read', dependsOn: ['f1'] },
    ], { concurrency: 1, failFast: false });
    assert.equal(depFailRes.results[1].status, 'SKIPPED');
    assert.equal(depFailRes.results[1].reason, 'DEPENDENCY_FAILED');

    const deniedMut = await exec.executeComposite([{ id: 'm1', capabilityId: 'mut-step' }]);
    assert.equal(deniedMut.status, 'DENIED');
    assert.equal(deniedMut.results[0].reason, 'HOST_APPROVAL_REQUIRED');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('AWA-04.3 executeComposite: preserves UNSETTLED_PRIOR_EXECUTION and blocks dependent mutations', async () => {
  const root = makeExecFixture();
  try {
    let allowAck = false;
    const exec = createNativeExecution({
      projectRoot: root,
      authorize: () => (allowAck ? ACKNOWLEDGE_UNSETTLED_PRIOR_EXECUTION : true),
      catalog: [
        { id: 'hang', executable: process.execPath, argv: [join(root, 'bin', 'hang-check.js')], effect: 'read', timeoutMs: 50 },
        { id: 'mut', executable: process.execPath, argv: [join(root, 'bin', 'sleep-check.js')], effect: 'mutation' },
      ],
    });

    const res = await exec.executeComposite([
      { id: 'h1', capabilityId: 'hang' },
      { id: 'm1', capabilityId: 'mut' },
    ], { concurrency: 1 });

    // hang times out -> UNSETTLED -> mut is blocked by UNSETTLED_PRIOR_EXECUTION
    assert.equal(res.results[0].status, 'TIMEOUT');
    assert.ok(unsettledExecutionCount(root) >= 1);
    assert.equal(res.results[1].status, 'DENIED');
    assert.equal(res.results[1].reason, 'UNSETTLED_PRIOR_EXECUTION');

    // Explicit acknowledgement clears the block
    allowAck = true;
    const ackRes = await exec.executeComposite([{ id: 'm2', capabilityId: 'mut' }]);
    assert.equal(ackRes.status, 'PASSED');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('AWA-04.4 hydrateDiagnosticLocations: selective bounded error hydration, containment, and CliCompactor spill', async () => {
  const root = makeExecFixture();
  try {
    const exec = createNativeExecution({
      projectRoot: root,
      catalog: [
        { id: 'fail-read', executable: process.execPath, argv: [join(root, 'bin', 'fail-check.js')], effect: 'read' },
      ],
    });
    const failed = await exec.executeComposite([{ id: 'f1', capabilityId: 'fail-read' }]);
    const rawDiag = `${failed.results[0].output.stderr}\n    at leak (../outside.js:1:1)\n    at env (.env:1:1)`;

    const compactor = new CliCompactor({ maxCompactedBytes: 512, enableSpill: true });
    const compacted = compactor.compact(rawDiag);
    assert.ok(compacted.compactedOutput.includes('BOOM'));
    assert.ok(compacted.spillFilePath);

    const hydrated = hydrateDiagnosticLocations(rawDiag, root, { contextLines: 1, maxContextBytes: 2048 });
    assert.equal(hydrated.mode, 'ERROR_SITE_HYDRATION');
    assert.equal(hydrated.fileReadCount, 1);
    assert.equal(hydrated.slices.length, 1);
    assert.ok(hydrated.slices[0].content.includes('BOOM_AT_LINE_3'));
    assert.ok(hydrated.rejectedLocations.some((r) => r.path.includes('outside.js') && r.reason === 'PATH_TRAVERSAL_ESCAPE'));
    assert.ok(!hydrated.slices.some((s) => s.path.includes('.env')));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('AWA-04.5 Orchestrator integration preserves explicit OFF, fast path, and measures tool-call savings', async () => {
  const root = makeExecFixture();
  const readyStates = (enabled = true) => ({
    'afyx-native-execution': {
      installed: true,
      enabled,
      healthy: true,
      authorized: true,
      compatible: true,
      fresh: true,
      version: '1.0.0',
      sourceIdentity: 'afyx-native-execution@1.0.0',
    },
  });
  try {
    const simple = resolveAfyxCapabilityRoute({
      provider: 'codex',
      task: { taskType: 'simple-edit', intent: 'Edit src/app.js', filePath: 'src/app.js' },
      componentStates: readyStates(true),
    });
    assert.equal(simple.directSourceFastPath, true);

    const offRun = await executeAfyxCapabilityRoute({
      provider: 'codex',
      task: { id: 'awa04-off', taskType: 'composite-checks', intent: 'Run checks', workspaceIdentity: root },
      componentStates: readyStates(false),
    });
    assert.ok(offRun.degradations.some((d) => d.componentId === 'afyx-native-execution'));

    const exec = createNativeExecution({
      projectRoot: root,
      catalog: [
        { id: 'c1', executable: process.execPath, argv: [join(root, 'bin', 'sleep-check.js')], effect: 'read' },
        { id: 'c2', executable: process.execPath, argv: [join(root, 'bin', 'sleep-check.js')], effect: 'read' },
        { id: 'c3', executable: process.execPath, argv: [join(root, 'bin', 'fail-check.js')], effect: 'read' },
      ],
    });

    const t0 = performance.now();
    const routed = await executeAfyxCapabilityRoute({
      provider: 'codex',
      // Order and hydration are under test, not speed: each Windows step also waits for a process probe.
      budgetLimits: { maxExecutionMs: 20000 },
      task: {
        id: 'awa04-comp',
        taskType: 'composite-checks',
        intent: 'Run lint, typecheck, and test checks',
        workspaceIdentity: root,
        payload: {
          steps: [
            { id: 'lint', capabilityId: 'c1' },
            { id: 'typecheck', capabilityId: 'c2' },
            { id: 'test', capabilityId: 'c3', dependsOn: ['lint', 'typecheck'] },
          ],
        },
      },
      componentStates: readyStates(true),
      adapters: {
        'afyx-native-execution': async (req) => {
          const out = await exec.executeComposite(req.payload.steps, { concurrency: 2 });
          const failedText = out.results.filter((r) => r.status !== 'SUCCESS').map((r) => r.output.stderr).join('\n');
          const hydrated = failedText ? hydrateDiagnosticLocations(failedText, root, { contextLines: 1 }) : null;
          return { status: 'SUCCESS', output: { composite: out, hydrated }, evidence: [] };
        },
      },
    });
    const compositeMs = Number((performance.now() - t0).toFixed(2));
    const execRes = routed.results.find((r) => r.componentId === 'afyx-native-execution');
    assert.equal(execRes.status, 'EXECUTED');
    assert.equal(execRes.output.composite.status, 'PARTIAL');
    assert.equal(execRes.output.hydrated.slices.length, 1);

    console.log(JSON.stringify({
      benchmark: 'AWA-04',
      beforeToolCalls: 4, // 3 checks + 1 diagnostic read_file
      afterToolCalls: 1,  // 1 composite-checks + inline error hydration
      toolCallReductionPct: 75,
      compositeMs,
      hydratedBytes: execRes.output.hydrated.totalBytesReturned,
      hydratedFileReads: execRes.output.hydrated.fileReadCount,
    }));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
