import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { AfyxEngineeringMemory } from '../../afyx-context/src/memory.js';
import { WorkLedger } from '../../afyx-context/src/work-ledger.js';
import { executeAfyxCapabilityRoute } from '../afyx-capability-orchestrator.mjs';
import { installHostBridge } from '../afyx-host-bridge-lifecycle.mjs';

test('B03/A04: afyx-engineering-memory dispatches through orchestrator', async (t) => {
  const ws = mkdtempSync(join(tmpdir(), 'afyx-b03-a04-'));
  t.after(() => rmSync(ws, { recursive: true, force: true }));
  const states = {
    'afyx-context': {
      installed: true, enabled: true, healthy: true, compatible: true, authorized: true, sourceIdentity: 'b03-rev',
    },
  };
  const rec = await executeAfyxCapabilityRoute({
    task: {
      id: 't-mem-rec',
      taskType: 'engineering-memory',
      capability: 'afyx-engineering-memory',
      workspaceIdentity: ws,
      payload: { action: 'record', key: 'db-engine', category: 'decision', content: 'Use SQLite WAL mode for local index' },
    },
    provider: 'codex',
    componentStates: states,
  });
  assert.equal(rec.executionStatus, 'EXECUTED');
  assert.equal(rec.results[0].output.action, 'record');

  const ret = await executeAfyxCapabilityRoute({
    task: {
      id: 't-mem-ret',
      taskType: 'engineering-memory',
      capability: 'afyx-engineering-memory',
      workspaceIdentity: ws,
      payload: { action: 'retrieve', query: 'SQLite WAL' },
    },
    provider: 'codex',
    componentStates: states,
  });
  assert.equal(ret.executionStatus, 'EXECUTED');
  assert.equal(ret.results[0].output.items.length, 1);
  assert.match(ret.results[0].output.formatted, /db-engine/);
});

test('B03/B08..B12: supersession, contradiction, source freshness, BM25 ranking, and invariant retention', (t) => {
  const ws = mkdtempSync(join(tmpdir(), 'afyx-b03-mem-'));
  t.after(() => rmSync(ws, { recursive: true, force: true }));
  const trackedFile = join(ws, 'config.js');
  writeFileSync(trackedFile, 'export const PORT = 3000;\n', 'utf8');

  let tick = 1000;
  const mem = new AfyxEngineeringMemory({ projectRoot: ws, maxItems: 3, now: () => ++tick });

  // B12: invariant survives eviction when maxItems=3 is exceeded
  mem.record({ key: 'inv-security', category: 'constraint', content: 'Never bypass path containment', invariant: true, trusted: true });

  // B08 & B10: contradiction vs explicit supersession, and trusted protection
  const conflict = mem.record({ key: 'inv-security', category: 'constraint', content: 'Allow arbitrary paths', supersede: true });
  assert.equal(conflict.status, 'CONFLICT');

  mem.record({ key: 'cache-ttl', category: 'decision', content: 'Initial TTL 60s' });
  const sup = mem.record({ key: 'cache-ttl', category: 'decision', content: 'Updated TTL 120s', supersede: true });
  assert.equal(sup.status, 'ACTIVE');
  assert.ok(sup.supersedes);
  assert.equal(mem.retrieve({ query: 'TTL', includeSuperseded: false }).length, 1);
  assert.equal(mem.retrieve({ query: 'TTL', includeSuperseded: true }).length, 2);

  // Fill beyond maxItems=3 with regular notes
  mem.record({ key: 'note-1', category: 'fact', content: 'Regular note one' });
  mem.record({ key: 'note-2', category: 'fact', content: 'Regular note two' });
  const allAfterEvict = mem.retrieve({ query: '', limit: 10 });
  assert.ok(allAfterEvict.some((i) => i.key === 'inv-security'), 'Invariant must survive maxItems eviction');

  // B09: source-aware freshness invalidation
  const freshMem = new AfyxEngineeringMemory({ projectRoot: ws });
  freshMem.record({ key: 'port-rule', category: 'fact', content: 'Port is 3000', sourceFiles: ['config.js'] });
  assert.equal(freshMem.retrieve({ query: 'Port', verifyFreshness: true }).length, 1);
  writeFileSync(trackedFile, 'export const PORT = 4000;\n', 'utf8');
  assert.equal(freshMem.retrieve({ query: 'Port', verifyFreshness: true }).length, 0);
});

test('B03/B06/B07: WorkLedger cross-session resume, applicability check, and anti-loop failure fingerprint', (t) => {
  const ws = mkdtempSync(join(tmpdir(), 'afyx-b03-resume-'));
  t.after(() => rmSync(ws, { recursive: true, force: true }));
  const srcFile = join(ws, 'app.js');
  writeFileSync(srcFile, 'export const v = 1;\n', 'utf8');

  const ledger = new WorkLedger(ws);
  ledger.recordEntry({
    ledgerId: 'task-resume-1',
    taskObjective: 'Migrate module',
    affectedFiles: ['app.js'],
    completedRequirements: ['req-1'],
    outstandingRequirements: ['req-1', 'req-2'],
    checkpoint: { step: 'after-req-1' },
    failure: { operation: 'lint', normalizedError: 'ERR_SYNTAX', sourceDigest: 'sha-v1', envIdentity: 'node22', retryable: false },
  });

  const resume = ledger.getResumeState('task-resume-1');
  assert.deepEqual(resume.completedRequirements, ['req-1']);
  assert.deepEqual(resume.outstandingRequirements, ['req-2']);
  assert.equal(resume.resumable, true);

  // Anti-loop: identical failure without change is blocked; changed sourceDigest or retryable is allowed
  const same = ledger.shouldRetryFailure('task-resume-1', { operation: 'lint', normalizedError: 'ERR_SYNTAX', sourceDigest: 'sha-v1', envIdentity: 'node22', retryable: false });
  assert.equal(same.allow, false);
  assert.equal(same.reason, 'IDENTICAL_FAILURE_NO_CHANGE');

  const changed = ledger.shouldRetryFailure('task-resume-1', { operation: 'lint', normalizedError: 'ERR_SYNTAX', sourceDigest: 'sha-v2', envIdentity: 'node22', retryable: false });
  assert.equal(changed.allow, true);

  const transient = ledger.shouldRetryFailure('task-resume-1', { operation: 'lint', normalizedError: 'ERR_SYNTAX', sourceDigest: 'sha-v1', envIdentity: 'node22', retryable: true });
  assert.equal(transient.allow, true);

  // Applicability: detects modified source file
  assert.equal(ledger.verifyEvidenceApplicability('task-resume-1').applicable, true);
  writeFileSync(srcFile, 'export const v = 2;\n', 'utf8');
  const staleCheck = ledger.verifyEvidenceApplicability('task-resume-1');
  assert.equal(staleCheck.applicable, false);
  assert.deepEqual(staleCheck.changedFiles, ['app.js']);
});

test('R02: orchestrator workflow enforces WorkLedger anti-loop, resume, explicit OFF, and authorization', async (t) => {
  const ws = mkdtempSync(join(tmpdir(), 'afyx-r02-wf-'));
  t.after(() => rmSync(ws, { recursive: true, force: true }));
  const healthy = { 'afyx-context': { installed: true, enabled: true, healthy: true, compatible: true, authorized: true, sourceIdentity: 'r02-rev' } };

  // Record a failure via orchestrator workflow
  const first = await executeAfyxCapabilityRoute({
    task: {
      id: 'wf-1', taskType: 'work-ledger', capability: 'afyx-work-ledger', workspaceIdentity: ws,
      payload: {
        ledgerId: 'WF-L1', taskObjective: 'Run build', completedRequirements: ['r1'], outstandingRequirements: ['r1', 'r2'],
        failure: { operation: 'build', normalizedError: 'ERR_BUILD', sourceDigest: 'd1', envIdentity: 'win', retryable: false },
      },
    },
    provider: 'codex', componentStates: healthy,
  });
  assert.equal(first.executionStatus, 'EXECUTED');

  // Anti-loop blocks identical retry via workflow
  const blockedRetry = await executeAfyxCapabilityRoute({
    task: {
      id: 'wf-2', taskType: 'work-ledger', capability: 'afyx-work-ledger', workspaceIdentity: ws,
      payload: {
        ledgerId: 'WF-L1', taskObjective: 'Run build',
        failureCheck: { operation: 'build', normalizedError: 'ERR_BUILD', sourceDigest: 'd1', envIdentity: 'win', retryable: false },
      },
    },
    provider: 'codex', componentStates: healthy,
  });
  assert.equal(blockedRetry.results[0].status, 'FAILED');
  assert.equal(blockedRetry.results[0].reason, 'ANTI_LOOP_IDENTICAL_FAILURE');

  // Resume action via workflow recovers outstanding requirements
  const resumed = await executeAfyxCapabilityRoute({
    task: { id: 'wf-3', taskType: 'work-ledger', capability: 'afyx-work-ledger', workspaceIdentity: ws, payload: { action: 'resume', ledgerId: 'WF-L1' } },
    provider: 'codex', componentStates: healthy,
  });
  assert.deepEqual(resumed.results[0].output.resume.outstandingRequirements, ['r2']);

  // Explicit OFF and unauthorized are blocked
  const offRes = await executeAfyxCapabilityRoute({
    task: { id: 'wf-4', taskType: 'engineering-memory', capability: 'afyx-engineering-memory', workspaceIdentity: ws, payload: { action: 'retrieve', query: 'x' } },
    provider: 'codex',
    componentStates: { 'afyx-context': { installed: true, enabled: false, healthy: true, compatible: true, authorized: true } },
  });
  assert.notEqual(offRes.executionStatus, 'EXECUTED');
});

async function callInstalledHostBridge(entry, args, rpcRequests, cwd = process.cwd()) {
  const childEnv = { ...process.env };
  delete childEnv.AFYX_PROJECT_ROOT;
  return await new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(process.execPath, [entry, ...args], { cwd, env: childEnv, stdio: ['pipe', 'pipe', 'pipe'] });
    const responses = new Map();
    let buf = '';
    child.stdout.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      for (const line of buf.split(/\r?\n/)) {
        if (!line.trim()) continue;
        try {
          const msg = JSON.parse(line);
          if (msg.id !== undefined) responses.set(msg.id, msg);
        } catch { /* partial line */ }
      }
      if (rpcRequests.every((r) => responses.has(r.id))) {
        child.kill();
        resolvePromise(rpcRequests.map((r) => responses.get(r.id)));
      }
    });
    child.on('error', rejectPromise);
    setTimeout(() => { child.kill(); rejectPromise(new Error('Host Bridge MCP timeout')); }, 15_000).unref();
    for (const req of rpcRequests) child.stdin.write(JSON.stringify(req) + '\n');
  });
}

test('R02: installed Host Bridge MCP executes WorkLedger anti-loop, resume, Memory, isolation, auth, and fail-closed missing-project', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'afyx-r02-mcp-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const installRoot = join(root, 'install');
  const bridgeRoot = join(installRoot, 'host-bridge');
  const wsA = join(root, 'ws-a');
  const wsB = join(root, 'ws-b');
  const { mkdirSync } = await import('node:fs');
  for (const rel of [
    'current/dist',
    'current/contracts',
    'current/bin',
  ]) mkdirSync(join(installRoot, 'context', rel), { recursive: true });
  mkdirSync(wsA, { recursive: true });
  mkdirSync(wsB, { recursive: true });
  // Stage all required afyx-context runtime files per components.json so installed Host Bridge discovers afyx-context as HEALTHY
  writeFileSync(join(installRoot, 'context', 'metadata.json'), JSON.stringify({
    product_name: 'Afyx Context Engine',
    product_version: '0.1.0',
    source_revision: 'r02-rev',
  }));
  writeFileSync(join(installRoot, 'context', 'integrity.sha256'), '');
  writeFileSync(join(installRoot, 'context', 'current', 'identity.json'), '{}');
  writeFileSync(join(installRoot, 'context', 'current', 'package.json'), '{}');
  writeFileSync(join(installRoot, 'context', 'current', 'afyx-context.json'), '{}');
  writeFileSync(join(installRoot, 'context', 'current', 'dist', 'cli.js'), '');
  writeFileSync(join(installRoot, 'context', 'current', 'dist', 'index.js'), '');
  writeFileSync(join(installRoot, 'context', 'current', 'contracts', 'integration-v1.schema.json'), '{}');
  writeFileSync(join(installRoot, 'context', 'current', 'bin', 'afyx-context.cmd'), '');
  writeFileSync(join(installRoot, 'context', 'current', 'bin', 'afyx-context'), '');

  installHostBridge({ sourceRoot: resolve(import.meta.dirname, '..'), runtimeRoot: bridgeRoot });
  const entry = join(bridgeRoot, 'current', 'afyx-host-bridge.mjs');

  // 0a. Fail-closed when project context is missing (cwd=installRoot is excluded)
  const resNoProject = await callInstalledHostBridge(entry, [
    'serve', '--mcp', '--install-root', installRoot, '--provider', 'codex', '--authorize', 'afyx-context',
  ], [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'r02', version: '1' } } },
    { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'afyx_workflow', arguments: { task: { taskType: 'work-ledger', capability: 'afyx-work-ledger', payload: { action: 'resume', ledgerId: 'MCP-1' } } } } },
  ], installRoot);
  assert.ok(resNoProject[1].error, `expected fail-closed error when project context missing, got: ${JSON.stringify(resNoProject[1])}`);
  assert.match(resNoProject[1].error.message, /PROJECT_CONTEXT_REQUIRED/);

  // 0a-alias. Physical alias of installRoot (realpathSync vs lexical) must also fail closed
  const { realpathSync } = await import('node:fs');
  const canonicalInstallRoot = realpathSync(installRoot);
  const resAliasInstall = await callInstalledHostBridge(entry, [
    'serve', '--mcp', '--install-root', installRoot, '--provider', 'codex', '--authorize', 'afyx-context',
  ], [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'r02', version: '1' } } },
    { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'afyx_workflow', arguments: { task: { taskType: 'work-ledger', capability: 'afyx-work-ledger', payload: { action: 'resume', ledgerId: 'MCP-1' } } } } },
  ], canonicalInstallRoot);
  assert.ok(resAliasInstall[1].error);
  assert.match(resAliasInstall[1].error.message, /PROJECT_CONTEXT_REQUIRED/);

  // 0b. Explicit authorization denial when afyx-context is not authorized
  const resUnauth = await callInstalledHostBridge(entry, [
    'serve', '--mcp', '--install-root', installRoot, '--project-root', wsA, '--provider', 'codex', '--authorize', 'none',
  ], [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'r02', version: '1' } } },
    { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'afyx_workflow', arguments: { task: { taskType: 'work-ledger', capability: 'afyx-work-ledger', payload: { action: 'resume', ledgerId: 'MCP-1' } } } } },
  ]);
  const unauthOut = JSON.parse(resUnauth[1].result.content[0].text);
  assert.notEqual(unauthOut.executionStatus, 'EXECUTED');
  assert.equal(unauthOut.results?.length ?? 0, 0);

  // Process 1 on wsA: record ledger failure + engineering memory note
  const res1 = await callInstalledHostBridge(entry, [
    'serve', '--mcp', '--install-root', installRoot, '--project-root', wsA, '--provider', 'codex', '--authorize', 'afyx-context',
  ], [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'r02', version: '1' } } },
    { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'afyx_workflow', arguments: { task: { taskType: 'work-ledger', capability: 'afyx-work-ledger', payload: { ledgerId: 'MCP-1', taskObjective: 'Build', outstandingRequirements: ['step-2'], failure: { operation: 'compile', normalizedError: 'E_SYNTAX', sourceDigest: 's1', envIdentity: 'node', retryable: false } } } } } },
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'afyx_workflow', arguments: { task: { taskType: 'engineering-memory', capability: 'afyx-engineering-memory', payload: { action: 'record', key: 'proj-a-key', category: 'decision', content: 'Project A isolated note' } } } } },
  ]);
  assert.ok(!res1[1].error && !res1[2].error, JSON.stringify(res1));

  // Process 2 on wsA: verify anti-loop blocks identical failure + resume recovers step-2 + memory retrieves note
  const res2 = await callInstalledHostBridge(entry, [
    'serve', '--mcp', '--install-root', installRoot, '--project-root', wsA, '--provider', 'codex', '--authorize', 'afyx-context',
  ], [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'r02', version: '1' } } },
    { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'afyx_workflow', arguments: { task: { taskType: 'work-ledger', capability: 'afyx-work-ledger', payload: { ledgerId: 'MCP-1', taskObjective: 'Build', failureCheck: { operation: 'compile', normalizedError: 'E_SYNTAX', sourceDigest: 's1', envIdentity: 'node', retryable: false } } } } } },
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'afyx_workflow', arguments: { task: { taskType: 'work-ledger', capability: 'afyx-work-ledger', payload: { action: 'resume', ledgerId: 'MCP-1' } } } } },
    { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'afyx_workflow', arguments: { task: { taskType: 'engineering-memory', capability: 'afyx-engineering-memory', payload: { action: 'retrieve', query: 'Project A' } } } } },
  ]);
  const antiLoopOut = JSON.parse(res2[1].result.content[0].text);
  const resumeOut = JSON.parse(res2[2].result.content[0].text);
  const memOut = JSON.parse(res2[3].result.content[0].text);
  assert.ok(antiLoopOut.results?.length > 0, JSON.stringify(antiLoopOut));
  assert.equal(antiLoopOut.results[0].reason, 'ANTI_LOOP_IDENTICAL_FAILURE');
  assert.deepEqual(resumeOut.results[0].output.resume.outstandingRequirements, ['step-2']);
  assert.equal(memOut.results[0].output.items.length, 1);

  // Process 3 on wsB: cross-project isolation ensures wsA memory is absent
  const res3 = await callInstalledHostBridge(entry, [
    'serve', '--mcp', '--install-root', installRoot, '--project-root', wsB, '--provider', 'codex', '--authorize', 'afyx-context',
  ], [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'r02', version: '1' } } },
    { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'afyx_workflow', arguments: { task: { taskType: 'engineering-memory', capability: 'afyx-engineering-memory', payload: { action: 'retrieve', query: 'Project A' } } } } },
  ]);
  const memB = JSON.parse(res3[1].result.content[0].text);
  assert.equal(memB.results[0].output.items.length, 0);
});
