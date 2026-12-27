import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createInstalledHostAdapters, resolveContextExecutionMode } from '../afyx-host-adapters.mjs';
import { invokeHostWorkflow } from '../afyx-host-bridge.mjs';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SOURCE = join(REPO, 'afyx-context', 'src');
const CONTENT = Array.from({ length: 400 }, (_, i) => `symbol Service.method${i % 37} (src/mod${i % 5}.ts:${i + 10}) calls Repo.save${i % 7}`).join('\n');

function fixture({ engineModule = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'afyx-context-route-'));
  const installRoot = join(root, 'install'), projectRoot = join(root, 'project');
  const dist = join(installRoot, 'context', 'current', 'dist');
  mkdirSync(projectRoot, { recursive: true });
  if (engineModule) {
    cpSync(SOURCE, dist, { recursive: true });
  } else {
    mkdirSync(dist, { recursive: true });
    writeFileSync(join(dist, 'cli.js'), `import(${JSON.stringify(pathToFileURL(join(SOURCE, 'cli.js')).href)});\n`);
  }
  return { root, installRoot, projectRoot, cli: join(dist, 'cli.js') };
}

const run = (fx, mode, extra = {}, { payload = CONTENT, ...options } = {}) => createInstalledHostAdapters({
  installRoot: fx.installRoot, projectRoot: fx.projectRoot, stateRoot: join(fx.root, `state-${mode}`),
  environment: { AFYX_CONTEXT_EXECUTION: mode, ...extra }, ...options,
})['afyx-context']({ taskType: 'context-optimization', payload }, options.call ?? {});

test('route selection honours explicit values and keeps the default otherwise', () => {
  assert.equal(resolveContextExecutionMode({ AFYX_CONTEXT_EXECUTION: 'in-process' }), 'in-process');
  assert.equal(resolveContextExecutionMode({ AFYX_CONTEXT_EXECUTION: ' Subprocess ' }), 'subprocess');
  assert.equal(resolveContextExecutionMode({}), 'in-process');
  assert.equal(resolveContextExecutionMode({ AFYX_CONTEXT_EXECUTION: 'bogus' }), 'in-process');
});

test('in-process and subprocess routes deliver identical reductions with exact recovery', async () => {
  const fx = fixture();
  try {
    const inProcess = await run(fx, 'in-process');
    const subprocess = await run(fx, 'subprocess');
    assert.equal(inProcess.status, 'SUCCESS');
    assert.equal(subprocess.status, 'SUCCESS');
    assert.deepEqual(inProcess.evidence.at(-1), { kind: 'context-execution', value: 'in-process' });
    assert.deepEqual(subprocess.evidence.at(-1), { kind: 'context-execution', value: 'subprocess' });
    const strip = ({ recovery, ...rest }) => rest;
    assert.deepEqual(strip(inProcess.output), strip(subprocess.output));
    const { stateRoot, owner, session } = inProcess.output.recovery;
    for (const item of inProcess.output.items.filter((entry) => entry.reference)) {
      const got = spawnSync(process.execPath, [fx.cli, 'get', '--state', stateRoot, '--owner', owner, '--session', session, '--reference', item.reference], { encoding: 'utf8', windowsHide: true });
      assert.equal(got.status, 0, got.stderr);
      assert.equal(got.stdout, CONTENT);
    }
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test('afyx_workflow takes a long text to an installed Context under each of its names', async () => {
  const root = mkdtempSync(join(tmpdir(), 'afyx-context-named-'));
  const installRoot = join(root, 'install'), projectRoot = join(root, 'project'), context = join(installRoot, 'context');
  try {
    mkdirSync(projectRoot);
    const prepared = spawnSync(process.execPath, [join(REPO, 'scripts', 'afyx-context-artifact.mjs'), 'prepare', '--source', join(REPO, 'afyx-context'), '--target', join(context, 'current'),
      '--metadata', join(context, 'metadata.json'), '--manifest', join(context, 'integrity.sha256'), '--revision', '0'.repeat(40)], { encoding: 'utf8', windowsHide: true });
    assert.equal(prepared.status, 0, prepared.stderr);
    for (const taskType of ['large-context', 'context', 'context-optimization']) {
      const { results } = await invokeHostWorkflow({ task: { taskType, payload: { taskText: CONTENT } }, projectRoot, installRoot, provider: 'claude', authorizations: { 'afyx-context': true }, environment: {}, detail: 'compact' });
      assert.deepEqual(results.map((item) => [item.componentId, item.executionStatus]), [['afyx-context', 'EXECUTED']], taskType);
      assert.ok(results[0].output.renderedContext.length < CONTENT.length / 2, taskType);
      rmSync(results[0].output.recovery.stateRoot, { recursive: true, force: true });
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('taskText, the text field that afyx_workflow offers, is reduced like a plain payload', async () => {
  const fx = fixture();
  try {
    const { output: { recovery, ...plain } } = await run(fx, 'in-process');
    rmSync(recovery.stateRoot, { recursive: true, force: true });
    const result = await run(fx, 'in-process', {}, { payload: { taskText: CONTENT } });
    assert.equal(result.status, 'SUCCESS', result.reason);
    const { recovery: _, ...output } = result.output;
    assert.deepEqual(output, plain);
    const none = await run(fx, 'in-process', {}, { payload: { target: 'src' } });
    assert.equal(none.reason, 'GRAPH_EVIDENCE_NOT_AVAILABLE');
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test('falls back to the CLI only when the engine module is not installed', async () => {
  const fx = fixture({ engineModule: false });
  try {
    const result = await run(fx, 'in-process');
    assert.equal(result.status, 'SUCCESS');
    assert.deepEqual(result.evidence.at(-1), { kind: 'context-execution', value: 'subprocess' });
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test('an in-process engine failure is reported and never retried through the CLI', async () => {
  const fx = fixture();
  try {
    writeFileSync(join(fx.root, 'state-in-process'), 'not a directory');
    const result = await run(fx, 'in-process', {}, { nodePath: join(fx.root, 'no-such-node.exe') });
    assert.equal(result.status, 'FAILED');
    assert.match(result.reason, /^CONTEXT_REDUCTION_FAILED: afyx-context: UNSAFE_STATE_PATH: /);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test('a cancelled request performs no reduction and writes no state', async () => {
  const fx = fixture();
  try {
    const controller = new AbortController();
    controller.abort();
    for (const mode of ['in-process', 'subprocess']) {
      const result = await run(fx, mode, {}, { call: { signal: controller.signal } });
      assert.equal(result.status, 'FAILED');
      assert.equal(result.reason, 'CONTEXT_REDUCTION_CANCELLED');
      assert.equal(existsSync(join(fx.root, `state-${mode}`)), false);
    }
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test('explicit Context OFF wins over the in-process route', async () => {
  const fx = fixture();
  try {
    const result = await run(fx, 'in-process', { AFYX_CONTEXT_OPT_IN: '0' });
    assert.equal(result.reason, 'EXPLICITLY_DISABLED');
    assert.deepEqual(readdirSync(fx.root).filter((name) => name.startsWith('state-')), []);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});
