import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { performance } from 'node:perf_hooks';
import { createIncrementalAssurance } from '../afyx-security-auditor.mjs';
import { createFinding, createFindingVerifier, transitionFinding } from '../../afyx-context/src/assurance.js';
import { WorkLedger } from '../../afyx-context/src/work-ledger.js';

const digest = value => createHash('sha256').update(value).digest('hex');
const suspect = 'export const flag = 1;\nif (flag == 1) {}\n';
function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'aqsa04-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return { root, put: (file, content) => writeFileSync(join(root, file), content) };
}

test('Reviu inkremental setara dengan reviu cakupan penuh dan merambat ke dependensi transitif', t => {
  const { root, put } = fixture(t);
  const paths = ['a.js', 'b.js', 'c.js', 'other.js'];
  let edges = [['a.js',['b.js']], ['b.js',['c.js']], ['c.js',[]], ['other.js',[]]];
  for (const path of paths) put(path, suspect);
  put('package.json', '{"type":"module"}');
  const host = createIncrementalAssurance({ workspaceRoot: root, readGraph: ctx => ({ ...ctx, edges, complete: true, state: 'FRESH' }) });
  const input = { paths, configPaths: ['package.json'] };
  assert.equal(host.review(input).metrics.analyzed, 4);
  const start = performance.now();
  for (let n = 0; n < 6; n++) assert.equal(host.review(input).metrics.reused, 4);
  const unchangedMs = (performance.now() - start) / 6;
  put('c.js', suspect + '// updated\n');
  const inc = host.review(input);
  assert.deepEqual(inc.changes.modified, ['c.js']);
  assert.equal(inc.metrics.analyzed, 3);
  assert.equal(inc.metrics.reused, 1);
  const fullStart = performance.now();
  let full;
  for (let n = 0; n < 6; n++) full = host.review({ ...input, full: true });
  const fullMs = (performance.now() - fullStart) / 6;
  const stable = result => result.findings.map(({ fingerprint, state, locations }) => ({ fingerprint, state, locations }));
  assert.deepEqual(stable(inc), stable(full));
  assert.deepEqual(inc.coverage, full.coverage);
  t.diagnostic(JSON.stringify({ files: 4, samples: 6, unchangedMs, fullMs, bytesRead: inc.metrics.bytesRead }));
  put('package.json', '{"type":"commonjs"}');
  assert.equal(host.review(input).metrics.analyzed, 4);
  renameSync(join(root, 'c.js'), join(root, 'new.js'));
  edges = [['a.js',['b.js']], ['b.js',['new.js']], ['new.js',[]], ['other.js',[]]];
  const renamed = host.review({ ...input, paths: ['a.js','b.js','new.js','other.js'] });
  assert.deepEqual(renamed.changes.renamed, [{ from: 'c.js', to: 'new.js' }]);
  assert.equal(renamed.metrics.reused, 1);
  rmSync(join(root, 'new.js'));
  put('added.js', suspect);
  edges = [['a.js',['b.js']], ['b.js',[]], ['added.js',[]], ['other.js',[]]];
  const changed = host.review({ ...input, paths: ['a.js','b.js','added.js','other.js'] });
  assert.deepEqual(changed.changes.deleted, ['new.js']);
  assert.deepEqual(changed.changes.added, ['added.js']);
  assert.equal(changed.metrics.analyzed, 3);
});

test('OFF dan cakupan parsial gagal tertutup, Graph asing atau usang memakai direct source', t => {
  assert.equal(createIncrementalAssurance({ enabled: false }).review().status, 'DISABLED');
  const { root, put } = fixture(t);
  put('a.js', suspect);
  put('b.js', suspect);
  const host = createIncrementalAssurance({ workspaceRoot: root,
    readGraph: ctx => ({ ...ctx, workspaceRoot: tmpdir(), complete: true, state: 'FRESH', edges: [] }) });
  assert.equal(host.review({ paths: ['a.js','b.js'] }).graphUsed, false);
  put('b.js', '// changed');
  assert.equal(host.review({ paths: ['a.js','b.js'] }).metrics.analyzed, 2);
  const missing = host.review({ paths: ['a.js','missing.js'] });
  assert.equal(missing.status, 'INCOMPLETE');
  assert.equal(missing.coverage.safetyClaimAllowed, false);
  assert.throws(() => host.review({ paths: ['../external.js'] }), /INVALID_REVIEW_PATH/);
});

test('Observasi wajib terikat ke transisi, workspace, revisi dan semua lokasi', async () => {
  const context = { workspaceRoot: '/workspace', sourceDigest: 'r', scopeFingerprint: 's',
    configDigest: 'c', envIdentity: 'e', contractVersion: 'AfyxAssurance/v1' };
  const finding = createFinding({ title: 'Kontrak', ruleId: 'R', workspaceRoot: '/workspace',
    locations: [{ path: 'a.js', line: 1 }, { path: 'b.js', line: 1 }] });
  const row = location => ({ location, outcome: 'PRESENT', digest: digest('observed') });
  const partial = createFindingVerifier({ observe: async f => ({ kind: 'reproduction', rows: [row(f.locations[0])] }) });
  assert.equal(await partial(finding, 'CONFIRMED', context), null);
  const verify = createFindingVerifier({ observe: async f => ({ kind: 'reproduction', rows: f.locations.map(row) }) });
  const evidence = await verify(finding, 'CONFIRMED', context);
  const attempt = (ev, ctx) => transitionFinding(finding, 'CONFIRMED', { evidence: ev, context: ctx, confidence: 'VERIFIED' });
  assert.equal(attempt({ ...evidence }, context).reason, 'TRUSTED_OBSERVATION_REQUIRED');
  assert.equal(attempt(evidence, { ...context, sourceDigest: 'next' }).reason, 'STALE_SOURCE_DIGEST');
  assert.equal(attempt(evidence, { ...context, workspaceRoot: '/foreign' }).reason, 'FOREIGN_WORKSPACE');
  assert.equal(attempt(evidence, {}).reason, 'INCOMPLETE_CONTEXT');
  assert.equal(attempt(evidence, context).ok, true);
});

test('Verifikasi native membaca hasil observasi, memverifikasi perbaikan dan mendeteksi regresi', async t => {
  const { root, put } = fixture(t);
  const bad = 'eval(source);\n';
  put('a.js', bad);
  put('observe.cjs', "const bytes=require('fs').readFileSync('a.js','utf8');console.log(bytes.includes('eval(')?'PRESENT':'ABSENT')");
  let allowed = false, ignoreObservation = false;
  const ledger = new WorkLedger(root);
  ledger.recordEntry({ ledgerId: 'AQSA-04', taskObjective: 'Verifikasi fixture', scope: 'a.js' });
  const host = createIncrementalAssurance({ workspaceRoot: root,
    ledger,
    catalog: [{ id: 'observe', executable: process.execPath, effect: 'read',
      argv: [join(root, 'observe.cjs')] }],
    authorize: () => allowed,
    verificationPlan: finding => ({
      steps: [{ id: 'read', capabilityId: 'observe' }],
      inspect: execution => ({ kind: 'differential-test', rows: ignoreObservation ? [] : [{
        location: finding.locations[0], outcome: execution.results[0].output.stdout.trim(),
        digest: digest(execution.results[0].output.stdout),
      }] }),
    }),
  });
  const scan = () => host.review({ paths: ['a.js'], ledgerId: 'AQSA-04' });
  const finding = scan().findings.find(item => item.locations[0].path === 'a.js');
  assert.ok(finding, 'Fixture menghasilkan kandidat');
  const id = finding.id;
  assert.equal((await host.verify(id, 'CONFIRMED')).reason, 'NO_AUTHORIZED_READ_ONLY_VERIFICATION_PLAN');
  allowed = true;
  ignoreObservation = true;
  assert.equal((await host.verify(id, 'CONFIRMED')).reason, 'INDEPENDENT_VERIFICATION_INCONCLUSIVE');
  ignoreObservation = false;
  assert.equal((await host.verify(id, 'CONFIRMED')).finding.state, 'CONFIRMED');
  assert.equal(host.markRemediated(id).finding.state, 'REMEDIATED');
  assert.equal((await host.verify(id, 'VERIFIED_FIXED')).ok, false);
  put('a.js', 'const value = 1;\n');
  assert.equal((await host.verify(id, 'VERIFIED_FIXED')).reason, 'VERIFICATION_SCOPE_OR_SOURCE_CHANGED');
  assert.equal(scan().coverage.safetyClaimAllowed, false);
  assert.equal((await host.verify(id, 'VERIFIED_FIXED')).finding.state, 'VERIFIED_FIXED');
  assert.equal(scan().findings.find(item => item.id === id).state, 'VERIFIED_FIXED');
  put('a.js', bad);
  assert.equal(scan().findings.find(item => item.id === id).origin, 'POSSIBLE_REGRESSION');
  assert.equal((await host.verify(id, 'REGRESSED')).finding.state, 'REGRESSED');
  assert.ok(ledger.getLedger('AQSA-04').evidence.some(entry => entry.detail?.findingFingerprints?.some(
    item => item.state === 'REGRESSED' && item.verification?.observationDigest)));
});
