import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { canonicalizePath } from '../../afyx-context/src/path-containment.js';
import { WorkLedger } from '../../afyx-context/src/work-ledger.js';
import { AfyxEngineeringMemory } from '../../afyx-context/src/memory.js';
import { executeAfyxCapabilityRoute } from '../afyx-capability-orchestrator.mjs';
import { renameFolder } from '../afyx-skill-engineering.mjs';

const id = 'apcec-task';
const record = { ledgerId: id, taskObjective: 'Validate parser continuity' };
const failure = { operation: 'build', normalizedError: 'UNRESOLVED_IMPORT', sourceDigest: 'source', envIdentity: 'env', retryable: false };
const states = { 'afyx-context': { installed: true, enabled: true, healthy: true, compatible: true, authorized: true, sourceIdentity: 'apcec-test' } };
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const ledgerPath = (dir, ledgerId = id) => join(dir, '.afyx-ledger', `ledger_${ledgerId}.json`);

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'afyx-apcec-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function state(dir) {
  return Object.fromEntries(readdirSync(dir, { withFileTypes: true }).map((entry) => {
    const path = join(dir, entry.name);
    const stat = statSync(path);
    return [entry.name, entry.isDirectory()
      ? { mtimeMs: stat.mtimeMs, entries: state(path) }
      : { mtimeMs: stat.mtimeMs, size: stat.size, sha256: digest(readFileSync(path)) }];
  }));
}

async function workflow(workspaceIdentity, payload, provider = 'codex') {
  const result = await executeAfyxCapabilityRoute({
    task: { taskType: 'work-ledger', capability: 'afyx-work-ledger', workspaceIdentity, payload },
    provider, componentStates: states,
  });
  return result.results[0];
}

test('O1: copied ledgers cannot contribute acceptance, decisions, failure history or a receipt in B', (t) => {
  const root = fixture(t);
  const a = join(root, 'a');
  const b = join(root, 'b');
  mkdirSync(a);
  mkdirSync(join(b, '.afyx-ledger'), { recursive: true });
  for (const dir of [a, b]) writeFileSync(join(dir, 'parser.js'), 'valid source');
  const owner = new WorkLedger(a);
  const foreign = new WorkLedger(b);
  const source = owner.recordEntry({
    ...record, affectedFiles: ['parser.js'], verificationState: 'VERIFIED',
    evidence: [{ summary: 'verified parser' }], decisions: [{ decision: 'keep signature' }],
    completedRequirements: ['R1'], checkpoint: { id: 'CP-2' }, failure,
  }, { trustedVerifier: true });
  const receipt = owner.createReceipt(id);
  assert.equal(owner.getResumeState(id).verifiedAcceptance, true);
  assert.equal(WorkLedger.inspectReceipt(receipt, source, { expectedWorkspaceRoot: a }).verifiedAcceptance, true);
  assert.equal(WorkLedger.inspectReceipt(receipt, source, { expectedWorkspaceRoot: b }).provenanceBound, false);
  assert.equal(foreign.getLedger(id), null);
  copyFileSync(ledgerPath(a), ledgerPath(b));

  for (const bytes of ['valid source', 'different source']) {
    writeFileSync(join(b, 'parser.js'), bytes);
    const before = state(b);
    for (const call of [
      () => foreign.getLedger(id),
      () => foreign.getResumeState(id),
      () => foreign.verifyEvidenceApplicability(id),
      () => foreign.shouldRetryFailure(id, failure),
      () => foreign.shouldRetryFailure(id, { ...failure, retryable: true }),
      () => foreign.createReceipt(id),
      () => foreign.recordEntry({ ...record, decisions: [{ decision: 'other' }] }),
    ]) assert.throws(call, /LEDGER_FOREIGN_WORKSPACE/);
    assert.deepEqual(state(join(b, '.afyx-ledger')), before['.afyx-ledger'].entries);
    assert.equal(digest(readFileSync(ledgerPath(a))), digest(readFileSync(ledgerPath(b))));
  }
});

test('O1: canonical aliases and legacy filenames retain same-project receipts and custom storage', (t) => {
  const root = fixture(t);
  const project = join(root, 'Project');
  const alias = join(root, 'alias');
  const ledgerDir = join(root, 'custom');
  mkdirSync(project);
  symlinkSync(project, alias, process.platform === 'win32' ? 'junction' : 'dir');
  const owner = new WorkLedger(project, { ledgerDir });
  const ledgerId = 'legacy/task';
  const raw = owner.recordEntry({ ...record, ledgerId });
  const before = owner.createReceipt(ledgerId);
  const file = readdirSync(ledgerDir).find((name) => name.endsWith('.json'));
  renameSync(join(ledgerDir, file), join(ledgerDir, 'ledger_legacy_task.json'));
  const linked = new WorkLedger(alias, { ledgerDir });
  assert.deepEqual(linked.getLedger(ledgerId), raw);
  assert.equal(linked.recordEntry({ ...record, ledgerId: 'alias-new' }).workspace.root, raw.workspace.root);
  assert.equal(linked.createReceipt(ledgerId).receiptHash, before.receiptHash);
  assert.ok(WorkLedger.inspectReceipt(before, raw, { expectedWorkspaceRoot: alias }).provenanceBound);
  if (process.platform === 'win32') {
    assert.deepEqual(new WorkLedger(join(root, 'PROJECT'), { ledgerDir }).getLedger(ledgerId), raw);
  }
  const sharedLink = join(root, 'ledger-link');
  symlinkSync(ledgerDir, sharedLink, process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => new WorkLedger(project, { ledgerDir: sharedLink }).getLedger(ledgerId), /LEDGER_DIRECTORY_UNSAFE/);
});

test('O1: unbound, relative, malformed and relocated identities cannot be promoted or rewritten', (t) => {
  const root = fixture(t);
  const project = join(root, 'project');
  mkdirSync(project);
  const ledger = new WorkLedger(project);
  const raw = ledger.recordEntry({ ...record, verificationState: 'VERIFIED', evidence: [{ summary: 'observed' }] }, { trustedVerifier: true });
  const receipt = ledger.createReceipt(id);
  const invalidRoots = [undefined, {}, { root: 123 }, { root: '' }, { root: './project' }, { root: join(project, 'missing') }];
  if (process.platform === 'win32') invalidRoots.push({ root: project.slice(2) });
  for (const workspace of invalidRoots) {
    const invalid = { ...raw, workspace };
    writeFileSync(ledgerPath(project), JSON.stringify(invalid));
    const before = state(project);
    assert.throws(() => ledger.getLedger(id), /LEDGER_WORKSPACE_UNVERIFIABLE/);
    assert.throws(() => ledger.recordEntry(record), /LEDGER_WORKSPACE_UNVERIFIABLE/);
    assert.equal(WorkLedger.inspectReceipt(receipt, invalid, { expectedWorkspaceRoot: project }).provenanceBound, false);
    assert.deepEqual(state(join(project, '.afyx-ledger')), before['.afyx-ledger'].entries);
  }
  const unbound = JSON.parse(receipt.provenancePayload);
  delete unbound.workspace;
  delete unbound.workspaceRoot;
  const provenancePayload = JSON.stringify(unbound);
  const legacy = { ...receipt, workspaceRoot: undefined, provenancePayload, receiptHash: digest(provenancePayload) };
  assert.equal(WorkLedger.inspectReceipt(legacy, raw).historicalIntegrity, true);
  assert.equal(WorkLedger.inspectReceipt(legacy, raw).provenanceBound, false);
  const misleadingPayload = JSON.stringify({ ...JSON.parse(receipt.provenancePayload), workspace: { root } });
  const misleading = { ...receipt, provenancePayload: misleadingPayload, receiptHash: digest(misleadingPayload) };
  assert.equal(WorkLedger.inspectReceipt(misleading, raw).provenanceBound, false);
  writeFileSync(ledgerPath(project), JSON.stringify(raw));
  const relocated = join(root, 'relocated');
  renameFolder(project, relocated);
  assert.throws(() => new WorkLedger(relocated).getLedger(id), /LEDGER_WORKSPACE_UNVERIFIABLE/);
});

test('O5: malformed and conflicting actions cannot create or modify state', async (t) => {
  const dir = fixture(t);
  const cases = [
    [{ action: 'unknown', ...record }, 'LEDGER_ACTION_UNSUPPORTED'],
    [{ action: 'Resume', ...record }, 'LEDGER_ACTION_UNSUPPORTED'],
    [{ action: 'resume', taskObjective: record.taskObjective }, 'LEDGER_ID_REQUIRED'],
    [{ action: 'resume', ledgerId: id, failureCheck: failure }, 'LEDGER_ACTION_CONFLICT'],
    [{ action: 'record', ...record, failureCheck: failure }, 'LEDGER_ACTION_CONFLICT'],
    [{ action: 'resume', ...record, evidence: [] }, 'LEDGER_ACTION_CONFLICT'],
    [{ ...record, action: null }, 'LEDGER_ACTION_UNSUPPORTED'],
    [{ ...record, verificationState: 'UNKNOWN' }, 'LEDGER_RECORD_INVALID'],
    [{ ...record, failureCheck: [] }, 'LEDGER_FAILURE_CHECK_INVALID'],
    [{ ...record, failureCheck: { ...failure, retryable: 'true' } }, 'LEDGER_FAILURE_CHECK_INVALID'],
    [{ ...record, ledgerId: 1 }, 'LEDGER_ID_REQUIRED'],
    [{ action: 'record', ledgerId: id }, 'LEDGER_RECORD_INVALID'],
    [{ ...record, affectedFiles: [null] }, 'LEDGER_RECORD_INVALID'],
    [[], 'LEDGER_PAYLOAD_INVALID'],
    [undefined, 'LEDGER_PAYLOAD_INVALID'],
  ];
  for (const [payload, reason] of cases) {
    const result = await workflow(dir, payload);
    assert.equal(result.status, 'FAILED');
    assert.match(result.reason, new RegExp(reason));
    assert.equal(existsSync(join(dir, '.afyx-ledger')), false);
  }
  new WorkLedger(dir).recordEntry(record);
  const before = state(dir);
  for (const [payload] of cases) {
    const result = await workflow(dir, payload);
    assert.equal(result.status, 'FAILED');
    assert.deepEqual(state(dir), before);
  }
});

test('O5: record is explicit or legacy; resume and all retry decisions are read-only across providers', async (t) => {
  const dir = fixture(t);
  const missing = await workflow(dir, { ledgerId: id, failureCheck: failure });
  assert.equal(missing.output.reason, 'NO_PRIOR_FAILURE');
  assert.deepEqual(state(dir), {});
  const initial = await workflow(dir, { action: 'record', ...record, failure, outstandingRequirements: ['R2'] });
  assert.equal(initial.status, 'EXECUTED');
  assert.equal(initial.output.receipt.ledgerId, id);
  const updated = await workflow(dir, { ...record, completedRequirements: ['R1'] }, 'claude');
  assert.deepEqual(updated.output.completedRequirements, ['R1']);
  const before = state(dir);
  const resumed = await workflow(dir, { action: 'resume', ledgerId: id }, 'antigravity');
  assert.deepEqual(resumed.output.resume.outstandingRequirements, ['R2']);
  for (const [probe, expected, allow] of [
    [failure, 'IDENTICAL_FAILURE_NO_CHANGE', false],
    [{ ...failure, sourceDigest: 'changed' }, 'CONDITIONS_CHANGED', true],
    [{ ...failure, envIdentity: 'changed' }, 'CONDITIONS_CHANGED', true],
    [{ ...failure, normalizedError: 'different' }, 'CONDITIONS_CHANGED', true],
    [{ ...failure, retryable: true }, 'TRANSIENT_RETRYABLE', true],
  ]) {
    const result = await workflow(dir, { ...record, failureCheck: probe }, 'codex');
    assert.equal(result.output.allow, allow);
    assert.equal(result.output.reason, expected);
    assert.equal(result.status, allow ? 'EXECUTED' : 'FAILED');
    assert.equal(result.output.receipt, undefined);
    if (!allow) assert.equal(result.reason, 'ANTI_LOOP_IDENTICAL_FAILURE');
    assert.deepEqual(state(dir), before);
  }
});

test('O1: concurrent process updates preserve the bound ledger and all observations', async (t) => {
  const dir = fixture(t);
  const ledger = new WorkLedger(dir);
  ledger.recordEntry(record);
  const originalRoot = ledger.getLedger(id).workspace.root;
  const moduleUrl = new URL('../../afyx-context/src/work-ledger.js', import.meta.url).href;
  const write = promisify(execFile);
  const program = `
    const { WorkLedger } = await import(process.argv[1]);
    const ledger = new WorkLedger(process.argv[2]);
    const params = JSON.parse(process.argv[3]);
    for (let n = 0; n < 4; n++) {
      ledger.recordEntry({ ...params, evidence: [{ summary: process.argv[4] + ':' + n }] });
    }
  `;
  const workers = await Promise.allSettled(Array.from({ length: 4 }, (_, worker) =>
    write(process.execPath, ['--input-type=module', '-e', program, moduleUrl, dir, JSON.stringify(record), String(worker)], { timeout: 15_000 })));
  for (const result of workers) if (result.status === 'rejected') throw result.reason;
  const saved = ledger.getLedger(id);
  assert.equal(saved.workspace.root, originalRoot);
  assert.equal(new Set(saved.evidence.map(item => item.summary)).size, 16);
  assert.deepEqual(readdirSync(join(dir, '.afyx-ledger')), [`ledger_${id}.json`]);
  assert.equal(WorkLedger.inspectReceipt(ledger.createReceipt(id), saved, { expectedWorkspaceRoot: dir }).provenanceBound, true);
});

test('O1: WorkLedger and AfyxEngineeringMemory interoperate across case, alias, and 8.3 paths', async (t) => {
  const dir = fixture(t);
  const srcFile = join(dir, 'parser.js');
  writeFileSync(srcFile, 'export const v = 1;\n');
  const altCaseDir = process.platform === 'win32' ? dir.toLowerCase() : dir;

  const baseMem = new AfyxEngineeringMemory({ projectRoot: altCaseDir });
  const baseCand = baseMem.recordLearning({
    key: 'o1-interop-bound',
    category: 'fact',
    content: 'Interoperability preserved across physical path aliases.',
    sourceFiles: ['parser.js'],
  });
  const ledger = new WorkLedger(altCaseDir);
  const saved = ledger.recordEntry({
    ...record,
    affectedFiles: ['parser.js'],
    completedRequirements: ['R1: parser works; AC: unit test passes'],
    verificationState: 'VERIFIED',
    evidence: [{ type: 'test', summary: 'passed', detail: { exitCode: 0, candidateKey: baseCand.key, candidateContentHash: baseCand.contentHash } }],
  }, { trustedVerifier: true });
  assert.equal(saved.workspace.root, canonicalizePath(dir).replace(/\\/g, '/'));
  const receipt = ledger.createReceipt(id);

  // Same physical project accessed through canonical/junction/8.3 spellings must interoperate
  const aliases = [altCaseDir, dir];
  const aliasDir = join(fixture(t), 'link-alias');
  symlinkSync(dir, aliasDir, process.platform === 'win32' ? 'junction' : 'dir');
  aliases.push(aliasDir);
  if (process.platform === 'win32') {
    const execAsync = promisify(execFile);
    try {
      const { stdout } = await execAsync('cmd.exe', ['/d', '/c', `for %I in ("${dir}") do @echo %~sI`]);
      const shortPath = stdout.trim();
      if (shortPath && shortPath !== dir && existsSync(shortPath)) aliases.push(shortPath);
    } catch { /* 8.3 disabled on volume */ }
  }

  for (const projectRoot of aliases) {
    const aliasLedger = new WorkLedger(projectRoot);
    const aliasSaved = aliasLedger.getLedger(id);
    const aliasReceipt = aliasLedger.createReceipt(id);
    const mem = new AfyxEngineeringMemory({ projectRoot: dir });
    const promoted = mem.promoteLearning(
      baseCand.key,
      { receipt: aliasReceipt, ledgerRecord: aliasSaved, projectRoot },
      { trustedVerifier: true, receipt: aliasReceipt, ledgerRecord: aliasSaved },
    );
    assert.equal(promoted.promotionStatus, 'VERIFIED');
    assert.equal(WorkLedger.inspectReceipt(aliasReceipt, aliasSaved, { expectedWorkspaceRoot: projectRoot }).verifiedAcceptance, true);
  }
  // Alternate-case & 8.3 short-path projectRoot directly on AfyxEngineeringMemory also interoperate
  for (const directRoot of aliases.filter((p) => p !== aliasDir)) {
    const directMem = new AfyxEngineeringMemory({ projectRoot: directRoot });
    const directPromoted = directMem.promoteLearning(
      baseCand.key,
      { receipt, ledgerRecord: saved },
      { trustedVerifier: true, receipt, ledgerRecord: saved },
    );
    assert.equal(directPromoted.promotionStatus, 'VERIFIED');
  }

  // Genuine foreign root with identical relative file bytes must be rejected
  const foreignDir = fixture(t);
  writeFileSync(join(foreignDir, 'parser.js'), 'export const v = 1;\n');
  const foreignMem = new AfyxEngineeringMemory({ projectRoot: foreignDir });
  const foreignCand = foreignMem.recordLearning({
    key: 'o1-foreign-reject',
    category: 'fact',
    content: 'Foreign ledger proof must never promote.',
    sourceFiles: ['parser.js'],
  });
  assert.throws(() => foreignMem.promoteLearning(
    foreignCand.key,
    { receipt, ledgerRecord: saved },
    { trustedVerifier: true, receipt, ledgerRecord: saved },
  ), /MEMORY_CROSS_PROJECT_PROOF/);
});
