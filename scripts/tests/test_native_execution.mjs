import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync, symlinkSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createNativeExecution, terminateWindowsTree, TREE_TERMINATION_BOUND_MS, ACKNOWLEDGE_UNSETTLED_PRIOR_EXECUTION,
  unsettledExecutionCount } from '../afyx-native-execution.mjs';
import { createInstalledHostAdapters } from '../afyx-host-adapters.mjs';
import { SEVEN_REGISTERED_COMPONENT_IDS, executeAfyxCapabilityRoute } from '../afyx-capability-orchestrator.mjs';

// Fixture processes must outlive the bounded Windows tree probe (3 s), or a slow host
// observes a tree that has already ended and the scenario under test never happens.
const DESCENDANT_LIFETIME_MS = TREE_TERMINATION_BOUND_MS + 1500;
let root; let script; let outside;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'afyx-native-execution-'));
  outside = mkdtempSync(join(tmpdir(), 'afyx-native-external-'));
  script = join(root, 'fixture.cjs');
  writeFileSync(script, `const mode=process.argv[2];
if(mode==='echo') console.log(process.argv.slice(3).join('|'));
if(mode==='flood'){process.stdout.write('x'.repeat(8192));process.stderr.write('y'.repeat(8192));}
if(mode==='sleep') setTimeout(()=>console.log('late'),2000);
if(mode==='fail') process.exitCode=7;
if(mode==='env') console.log(JSON.stringify({secret:process.env.SECRET_TOKEN??null,nodeOptions:process.env.NODE_OPTIONS??null}));
if(mode.startsWith('tree')){const marker=process.argv[3];
 const g=require('node:child_process').spawn(process.execPath,['-e',"const fs=require('fs');fs.writeFileSync(process.argv[1]+'.started','');setTimeout(()=>fs.writeFileSync(process.argv[1],'acted'),${DESCENDANT_LIFETIME_MS})",marker],
  {stdio:mode.includes('detached')?'ignore':'inherit',
   // Windows kills a non-detached Node child with its parent; an orphan must break away to outlive the root.
   detached:mode.includes('detached')||(mode.includes('orphan')&&process.platform==='win32')});
 if(mode.includes('orphan')) g.unref(); else setTimeout(()=>{},30000);
 if(mode.includes('flood')) process.stdout.write('z'.repeat(8192));}
`);
});
afterEach(() => { rmSync(root, { recursive: true, force: true }); rmSync(outside, { recursive: true, force: true }); });
const spec = (mode = 'echo', extra = {}) => ({ id: 'fixture', executable: process.execPath, argv: [script, mode], effect: 'read', ...extra });

test('default capability is native Node version and discovery invokes nothing', async () => {
  const executor = createNativeExecution({ projectRoot: root });
  assert.deepEqual(executor.discover().map((item) => item.id), ['node-version']);
  const result = await executor.execute({ capabilityId: 'node-version' });
  assert.equal(result.status, 'SUCCESS'); assert.equal(result.receipt.exitCode, 0);
  assert.equal(result.output.stdout.trim(), process.version); assert.ok(Object.isFrozen(result.receipt));
});
test('structured strings remain literal argv, not shell instructions', async () => {
  const executor = createNativeExecution({ projectRoot: root, catalog: [spec('echo', { argv: [script, 'echo', { parameter: 'message' }], parameters: { message: { type: 'string' } } })] });
  const input = 'hello; $(whoami) & echo unsafe';
  const result = await executor.execute({ capabilityId: 'fixture', arguments: { message: input } });
  assert.equal(result.status, 'SUCCESS'); assert.equal(result.output.stdout.trim(), input);
  assert.equal(result.receipt.argvDigest.length, 64); assert.ok(!JSON.stringify(result.receipt).includes(input));
});
test('enum and integer constraints reject before process execution', async () => {
  const executor = createNativeExecution({ projectRoot: root, catalog: [spec('echo', {
    argv: [script, 'echo', { parameter: 'count' }, { parameter: 'mode' }],
    parameters: { count: { type: 'integer', min: 1, max: 3 }, mode: { type: 'enum', values: ['safe'] } },
  })] });
  for (const arguments_ of [{ count: 0, mode: 'safe' }, { count: 1, mode: 'unsafe' }, { count: 1 }, { count: 1, mode: 'safe', extra: true }]) {
    assert.equal((await executor.execute({ capabilityId: 'fixture', arguments: arguments_ })).status, 'DENIED');
  }
  assert.equal((await executor.execute({ capabilityId: 'fixture', arguments: { count: 2, mode: 'safe' } })).output.stdout.trim(), '2|safe');
});
test('model-supplied approval, executable and environment fields cannot grant authority', async () => {
  const executor = createNativeExecution({ projectRoot: root });
  for (const field of ['approved', 'authorize', 'executable', 'env']) {
    assert.equal((await executor.execute({ capabilityId: 'node-version', [field]: true })).reason, 'INVALID_REQUEST');
  }
  assert.equal((await executor.execute({ capabilityId: 'missing' })).reason, 'CAPABILITY_UNAVAILABLE');
});
test('mutation and privileged capabilities each require host authorization', async () => {
  for (const extra of [{ effect: 'mutation' }, { privileged: true }]) {
    const catalog = [spec('echo', extra)];
    assert.equal((await createNativeExecution({ projectRoot: root, catalog }).execute({ capabilityId: 'fixture' })).reason, 'HOST_APPROVAL_REQUIRED');
    let approvals = 0;
    const allowed = createNativeExecution({ projectRoot: root, catalog, authorize: (proposal) => { approvals++; return proposal.capabilityId === 'fixture'; } });
    assert.equal((await allowed.execute({ capabilityId: 'fixture' })).status, 'SUCCESS'); assert.equal(approvals, 1);
  }
});
test('cwd traversal and physical junction escape are rejected', async () => {
  symlinkSync(outside, join(root, 'escape'), process.platform === 'win32' ? 'junction' : 'dir');
  const executor = createNativeExecution({ projectRoot: root });
  for (const cwd of [outside, 'escape']) assert.equal((await executor.execute({ capabilityId: 'node-version', cwd })).reason, 'CWD_OUTSIDE_ROOT');
  assert.throws(() => createNativeExecution({ projectRoot: join(root, 'escape') }), /TRUSTED_PROJECT_ROOT_REQUIRED/);
});
test('environment excludes credentials and NODE_OPTIONS; known secrets are redacted from output', async () => {
  const environment = { ...process.env, SECRET_TOKEN: 'secret-fixture-value', NODE_OPTIONS: '--bad-node-option' };
  const executor = createNativeExecution({ projectRoot: root, catalog: [spec('env')], environment });
  assert.deepEqual(JSON.parse((await executor.execute({ capabilityId: 'fixture' })).output.stdout), { secret: null, nodeOptions: null });
  const echo = createNativeExecution({ projectRoot: root, environment, catalog: [spec('echo', { argv: [script, 'echo', 'secret-fixture-value'] })] });
  const result = await echo.execute({ capabilityId: 'fixture' });
  assert.equal(result.output.stdout.trim(), '[REDACTED]'); assert.ok(!JSON.stringify(result).includes('secret-fixture-value'));
});
test('unsafe catalog interpreter commands and environment grants fail closed', () => {
  assert.throws(() => createNativeExecution({ projectRoot: root, catalog: [spec('echo', { argv: ['--eval', 'process.exit()'] })] }), /INTERPRETER_COMMAND_DENIED/);
  assert.throws(() => createNativeExecution({ projectRoot: root, catalog: [spec('echo', { environmentKeys: ['SECRET_TOKEN'] })] }), /UNSAFE_ENVIRONMENT/);
  assert.throws(() => createNativeExecution({ projectRoot: root, catalog: [spec(), spec()] }), /DUPLICATE_CAPABILITY/);
});
test('model arguments cannot become interpreter options or executable script entrypoints', async () => {
  const marker = join(root, 'model-code-executed');
  const injection = `--eval=require('node:fs').writeFileSync(${JSON.stringify(marker)},'MODEL_CODE_EXECUTED')`;
  assert.throws(() => createNativeExecution({ projectRoot: root, catalog: [spec('echo', {
    argv: [{ parameter: 'script' }], parameters: { script: { type: 'string' } },
  })] }), /INTERPRETER_ENTRYPOINT_REQUIRED/);
  const executor = createNativeExecution({ projectRoot: root, catalog: [spec('echo', {
    argv: [script, 'echo', { parameter: 'message' }], parameters: { message: { type: 'string' } },
  })] });
  for (const message of [injection, '-p', '--print=process.version', '/c']) {
    const result = await executor.execute({ capabilityId: 'fixture', arguments: { message } });
    assert.equal(result.status, 'DENIED'); assert.equal(result.output.stdout, '');
  }
  assert.equal(existsSync(marker), false);
  for (const argument of ['--eval=process.exit()', '--print=process.version', '-p']) {
    assert.throws(() => createNativeExecution({ projectRoot: root, catalog: [spec('echo', { argv: [argument] })] }), /INTERPRETER_COMMAND_DENIED/);
  }
});
test('combined output is bounded and child is stopped on overflow', async () => {
  const executor = createNativeExecution({ projectRoot: root, catalog: [spec('flood', { maxOutputBytes: 2048 })] });
  const result = await executor.execute({ capabilityId: 'fixture' });
  assert.equal(result.status, 'OUTPUT_LIMIT');
  assert.ok(Buffer.byteLength(result.output.stdout + result.output.stderr) <= 2048);
  assert.ok(result.receipt.stdoutBytes + result.receipt.stderrBytes > 2048);
});
test('truncated output never returns a prefix of a known secret', async () => {
  const secret = 'synthetic-secret-do-not-use';
  const executor = createNativeExecution({ projectRoot: root, environment: { ...process.env, AFYX_TEST_TOKEN: secret },
    catalog: [spec('echo', { argv: [script, 'echo', secret], maxOutputBytes: 8 })] });
  const result = await executor.execute({ capabilityId: 'fixture' });
  assert.equal(result.status, 'OUTPUT_LIMIT'); assert.equal(result.receipt.truncated, true);
  assert.equal(result.output.stdout, ''); assert.equal(result.output.stderr, '');
  assert.ok(!JSON.stringify(result).includes('syntheti'));
});
test('timeout and cancellation stop owned native child and preserve truthful status', async () => {
  const executor = createNativeExecution({ projectRoot: root, catalog: [spec('sleep', { timeoutMs: 50 })] });
  assert.equal((await executor.execute({ capabilityId: 'fixture' })).status, 'TIMEOUT');
  const controller = new AbortController(); controller.abort();
  assert.equal((await executor.execute({ capabilityId: 'fixture' }, { signal: controller.signal })).status, 'CANCELLED');
  const live = new AbortController(); const pending = executor.execute({ capabilityId: 'fixture' }, { signal: live.signal });
  live.abort(); assert.equal((await pending).status, 'CANCELLED');
});
test('nonzero native exit is FAILED, never a successful receipt', async () => {
  const executor = createNativeExecution({ projectRoot: root, catalog: [spec('fail')] });
  const result = await executor.execute({ capabilityId: 'fixture' });
  assert.equal(result.status, 'FAILED'); assert.equal(result.receipt.exitCode, 7);
});
test('TERM-resistant native child cannot extend the timeout indefinitely', async () => {
  writeFileSync(script, `process.on('SIGTERM',()=>{});setTimeout(()=>process.exit(0),${DESCENDANT_LIFETIME_MS});console.log('ready');`);
  const executor = createNativeExecution({ projectRoot: root, catalog: [spec('sleep', { timeoutMs: 200 })] });
  const started = performance.now();
  const result = await executor.execute({ capabilityId: 'fixture' });
  // Windows enumerates and terminates the owned ancestry tree within a fixed bound.
  const ceiling = process.platform === 'win32' ? 200 + TREE_TERMINATION_BOUND_MS + 300 : 1500;
  assert.equal(result.status, 'TIMEOUT'); assert.ok(performance.now() - started < ceiling);
  assert.equal(result.output.stdout, ''); assert.equal(result.receipt.terminationGraceMs, 150);
  // The root was terminated while alive, not observed after its own exit.
  if (process.platform === 'win32') assert.equal(result.receipt.processTree.rootObserved, true);
  assert.equal(result.receipt.processTree.remaining, 0);
});

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const markerState = (marker) => ({ started: existsSync(`${marker}.started`), acted: existsSync(marker) });

test('normal and nonzero completion settle without a forced-termination claim', async () => {
  const executor = createNativeExecution({ projectRoot: root, catalog: [spec('echo'), { ...spec('fail'), id: 'failing' }] });
  const ok = await executor.execute({ capabilityId: 'fixture' });
  assert.equal(ok.receipt.settlement, 'COMPLETED'); assert.equal(ok.receipt.settlementReason, null);
  assert.equal(ok.receipt.processTree.remaining, 0); assert.ok(Object.isFrozen(ok.receipt.processTree));
  // COMPLETED is claimed only after the owned tree was actually observed empty.
  assert.equal(ok.receipt.processTree.linkable, true);
  assert.equal(unsettledExecutionCount(root), 0);
  const failed = await executor.execute({ capabilityId: 'failing' });
  assert.equal(failed.status, 'FAILED'); assert.equal(failed.receipt.settlement, 'COMPLETED');
});

for (const [mode, status, extra] of [
  ['tree', 'TIMEOUT', { timeoutMs: 400 }],
  ['tree-flood', 'OUTPUT_LIMIT', { maxOutputBytes: 1024 }],
  ['tree-orphan', 'TIMEOUT', { timeoutMs: 400 }],
]) {
  test(`${mode}: owned descendants cannot act after a ${status} settlement`, async () => {
    const marker = join(root, `${mode}.marker`);
    const executor = createNativeExecution({ projectRoot: root, catalog: [spec(mode, { argv: [script, mode, marker], ...extra })] });
    const result = await executor.execute({ capabilityId: 'fixture' });
    assert.equal(result.status, status);
    // Termination of the observed tree never proves that nothing escaped it.
    assert.equal(result.receipt.settlement, 'UNSETTLED');
    assert.equal(result.receipt.settlementReason, 'UNOBSERVABLE_DESCENDANTS_NOT_EXCLUDED');
    assert.equal(result.receipt.processTree.remaining, 0);
    if (process.platform === 'win32') {
      // The descendant was found by ancestry; for the orphan, after its root had already exited.
      assert.ok(result.receipt.processTree.terminated >= 1);
      if (mode === 'tree-orphan') assert.equal(result.receipt.processTree.rootObserved, false);
    }
    assert.ok(result.receipt.durationMs < (extra.timeoutMs ?? 5000) + TREE_TERMINATION_BOUND_MS + 1000, 'cleanup is bounded');
    const atSettle = markerState(marker);
    await sleep(DESCENDANT_LIFETIME_MS + 600);
    assert.equal(!atSettle.acted && existsSync(marker), false, 'descendant acted after settlement');
  });
}

test('cancellation terminates the owned tree and remains unsettled', async () => {
  const marker = join(root, 'cancel.marker');
  const executor = createNativeExecution({ projectRoot: root, catalog: [spec('tree', { argv: [script, 'tree', marker], timeoutMs: 20_000 })] });
  const controller = new AbortController();
  setTimeout(() => controller.abort(), 400);
  const result = await executor.execute({ capabilityId: 'fixture' }, { signal: controller.signal });
  assert.equal(result.status, 'CANCELLED'); assert.equal(result.receipt.settlement, 'UNSETTLED');
  const atSettle = markerState(marker); await sleep(DESCENDANT_LIFETIME_MS + 600);
  assert.equal(!atSettle.acted && existsSync(marker), false);
});

test('detached descendant is never reported as settled', async () => {
  const marker = join(root, 'detached.marker');
  const executor = createNativeExecution({ projectRoot: root, catalog: [spec('tree-detached', { argv: [script, 'tree-detached', marker], timeoutMs: 400 })] });
  const result = await executor.execute({ capabilityId: 'fixture' });
  assert.equal(result.status, 'TIMEOUT'); assert.equal(result.receipt.settlement, 'UNSETTLED');
  const atSettle = markerState(marker); await sleep(DESCENDANT_LIFETIME_MS + 600);
  // Windows ancestry still links a detached child; a POSIX setsid child leaves the owned group.
  if (process.platform === 'win32') assert.equal(!atSettle.acted && existsSync(marker), false);
});

test('Windows: a breakaway descendant that outlives a normal exit is never reported COMPLETED', { skip: process.platform !== 'win32' }, async () => {
  const marker = join(root, 'breakaway.marker');
  const executor = createNativeExecution({ projectRoot: root, catalog: [spec('tree-detached-orphan', { argv: [script, 'tree-detached-orphan', marker] })] });
  const result = await executor.execute({ capabilityId: 'fixture' });
  assert.equal(result.status, 'SUCCESS');
  assert.equal(result.receipt.settlement, 'UNSETTLED'); assert.equal(result.receipt.settlementReason, 'OWNED_DESCENDANTS_REMAIN');
  assert.ok(result.receipt.processTree.remaining >= 1);
  assert.equal(unsettledExecutionCount(root), 1);
  // Observation never terminates: the descendant's own lifetime ends it before cleanup.
  await sleep(DESCENDANT_LIFETIME_MS + 600);
  assert.equal(existsSync(marker), true);
});

test('Windows: an unavailable descendant observation is never reported as a verified COMPLETED', { skip: process.platform !== 'win32' }, async () => {
  // Without SystemRoot the ancestry probe cannot run; the command itself still succeeds.
  const environment = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(systemroot|windir)$/i.test(key)));
  const executor = createNativeExecution({ projectRoot: root, environment, catalog: [spec('echo')] });
  const result = await executor.execute({ capabilityId: 'fixture' });
  assert.equal(result.status, 'SUCCESS');
  assert.equal(result.receipt.settlement, 'UNSETTLED');
  assert.equal(result.receipt.settlementReason, 'DESCENDANT_OBSERVATION_UNAVAILABLE');
  assert.equal(result.receipt.processTree.linkable, null);
  assert.equal(unsettledExecutionCount(root), 1);
});

test('an unsettled execution blocks later mutations across executors until the host acknowledges it', async () => {
  const catalog = [spec('tree', { argv: [script, 'tree', join(root, 'scope.marker')], timeoutMs: 300 }),
    { ...spec('echo'), id: 'writer', effect: 'mutation' }, { ...spec('echo'), id: 'reader' }];
  const approvals = [];
  const blanket = (approval) => { approvals.push(approval); return true; };
  const first = createNativeExecution({ projectRoot: root, catalog, authorize: blanket });
  assert.equal((await first.execute({ capabilityId: 'fixture' })).receipt.settlement, 'UNSETTLED');
  assert.equal(unsettledExecutionCount(root), 1);
  // A new workflow builds a new executor; the host-process record still applies to the same root.
  const next = createNativeExecution({ projectRoot: root, catalog, authorize: blanket });
  const blocked = await next.execute({ capabilityId: 'writer' });
  assert.equal(blocked.status, 'DENIED'); assert.equal(blocked.reason, 'UNSETTLED_PRIOR_EXECUTION');
  assert.equal(approvals.at(-1).unsettledPriorExecutions, 1);
  assert.equal((await next.execute({ capabilityId: 'reader' })).status, 'SUCCESS', 'read-only work is not gated');
  // Recovery: an explicit trusted acknowledgment releases the record exactly once.
  const acknowledging = createNativeExecution({ projectRoot: root, catalog, authorize: () => ACKNOWLEDGE_UNSETTLED_PRIOR_EXECUTION });
  const released = await acknowledging.execute({ capabilityId: 'writer' });
  assert.equal(released.status, 'SUCCESS'); assert.equal(released.receipt.acknowledgedUnsettledExecutions, 1);
  assert.equal(unsettledExecutionCount(root), 0);
  assert.equal((await next.execute({ capabilityId: 'writer' })).status, 'SUCCESS');
  // Another project root is never blocked by this one.
  const otherRoot = mkdtempSync(join(tmpdir(), 'afyx-native-other-'));
  try { assert.equal(unsettledExecutionCount(otherRoot), 0); } finally { rmSync(otherRoot, { recursive: true, force: true }); }
});

test('Windows tree termination never touches an unrelated or reused-identity process', { skip: process.platform !== 'win32' }, async (t) => {
  const unrelated = spawn(process.execPath, ['-e', 'setTimeout(()=>{},20000)'], { stdio: 'ignore' });
  t.after(() => { try { unrelated.kill(); } catch { /* already stopped */ } });
  await sleep(300);
  // Identity created before the execution window: not the owned root.
  const stale = await terminateWindowsTree(unrelated.pid, false, Date.now() + 60_000);
  assert.deepEqual([stale.linkable, stale.rootObserved, stale.observed, stale.terminated], [false, false, 0, 0]);
  // Root reported exited while a live process holds that PID: a reused PID is never adopted.
  const reused = await terminateWindowsTree(unrelated.pid, true, Date.now() - 60_000);
  assert.deepEqual([reused.linkable, reused.rootObserved, reused.observed, reused.terminated], [false, false, 0, 0]);
  // Observe-only mode on the same stale identity also links and terminates nothing.
  const observed = await terminateWindowsTree(unrelated.pid, true, Date.now() - 60_000, process.env, false);
  assert.deepEqual([observed.linkable, observed.observed, observed.terminated], [false, 0, 0]);
  assert.equal(unrelated.exitCode, null); assert.equal(unrelated.signalCode, null);
});

test('forced stop leaves unrelated sibling processes running', async (t) => {
  const sibling = spawn(process.execPath, ['-e', 'setTimeout(()=>{},20000)'], { stdio: 'ignore' });
  t.after(() => { try { sibling.kill(); } catch { /* already stopped */ } });
  const executor = createNativeExecution({ projectRoot: root, catalog: [spec('tree', { argv: [script, 'tree', join(root, 'sib.marker')], timeoutMs: 300 })] });
  assert.equal((await executor.execute({ capabilityId: 'fixture' })).status, 'TIMEOUT');
  await sleep(200);
  assert.equal(sibling.exitCode, null); assert.equal(sibling.signalCode, null);
});

test('unsettled native execution propagates through the host adapter and blocks dependent work', async () => {
  const adapters = createInstalledHostAdapters({ installRoot: root, projectRoot: root, trustedCapabilities: {
    nativeExecution: { catalog: [spec('tree', { argv: [script, 'tree', join(root, 'adapter.marker')], timeoutMs: 300 })] } } });
  const raw = await adapters['afyx-native-execution']({ payload: { capabilityId: 'fixture' } });
  assert.equal(raw.status, 'FAILED'); assert.equal(raw.unsettledExecution, true);
  assert.equal(raw.settlementReason, 'UNOBSERVABLE_DESCENDANTS_NOT_EXCLUDED');
  const settledRaw = await createInstalledHostAdapters({ installRoot: root, projectRoot: root })['afyx-native-execution']({});
  assert.equal(settledRaw.status, 'SUCCESS'); assert.equal(settledRaw.unsettledExecution, undefined);

  const componentStates = Object.fromEntries(SEVEN_REGISTERED_COMPONENT_IDS.map((id) => [id, {
    installed: true, enabled: true, healthy: true, compatible: true, authorized: true, sourceIdentity: 'arbp-01',
    ...(id === 'afyx-graph' ? { indexReady: true, indexFresh: true } : {}),
  }]));
  // A peer-impact route sequences every later request on the first evidence result.
  const runRoute = async (firstResult) => {
    let dependentCalls = 0;
    const route = await executeAfyxCapabilityRoute({
      provider: 'codex', componentStates,
      authorizations: Object.fromEntries(SEVEN_REGISTERED_COMPONENT_IDS.map((id) => [id, true])),
      providerPermissions: Object.fromEntries(SEVEN_REGISTERED_COMPONENT_IDS.map((id) => [id, true])),
      task: { id: 'arbp-01', taskType: 'impact', objective: 'analyze peer contract impact',
        payload: { peerProjectPaths: [join(root, 'peer')] }, workspaceIdentity: 'fixture/repo', sourceRevision: 'abc123' },
      budgetLimits: { maxContextBytes: 16384, maxExecutionMs: 4000, maxToolCalls: 4 },
      adapters: {
        // Resolves promptly, so promise settlement alone would have treated it as settled.
        'afyx-graph': async () => firstResult,
        'efficient-coding': async () => { dependentCalls += 1; return { status: 'EXECUTED', output: { ok: true } }; },
      },
    });
    return { route, dependentCalls };
  };
  const { route, dependentCalls } = await runRoute(raw);
  const unsettled = route.results.find((item) => item.componentId === 'afyx-graph');
  assert.equal(unsettled.unsettledExecution, true); assert.equal(unsettled.cancellationTruth, 'TERMINATION_NOT_ESTABLISHED');
  assert.ok(route.diagnostics.some((item) => item.code === 'EXECUTION_UNSETTLED_AFTER_TERMINATION'));
  const blocked = route.results.find((item) => item.componentId === 'efficient-coding');
  assert.ok(blocked, 'dependent request must be planned so its rejection is observable');
  assert.equal(blocked.status, 'BLOCKED'); assert.equal(blocked.reason, 'UNSETTLED_PRIOR_EXECUTION');
  assert.equal(dependentCalls, 0);
  // Control: the same failed outcome without an unsettled tree does not block dependent work.
  const control = await runRoute({ status: 'FAILED', output: {} });
  assert.equal(control.dependentCalls, 1);
  assert.ok(!control.route.results.some((item) => item.reason === 'UNSETTLED_PRIOR_EXECUTION'));
});
