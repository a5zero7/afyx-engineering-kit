import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { classifyTaskIntent, executeAfyxCapabilityRoute, resolveAfyxCapabilityRoute } from '../afyx-capability-orchestrator.mjs';
import { invokeHostWorkflow } from '../afyx-host-bridge.mjs';
import { HOST_BRIDGE_FILES } from '../afyx-host-bridge-lifecycle.mjs';
import { deliverUiReport, exceptionDigest, parseDesignContract, runUiAssurance } from '../afyx-ui-assurance.mjs';
import { evaluateUiRules, UI_RULES } from '../afyx-ui-rules.mjs';
import { readUiSource } from '../afyx-ui-source.mjs';
import { compareUiWiring } from '../afyx-ui-wiring.mjs';

const html = (body) => `<!doctype html><html lang="en"><body>\n${body}\n</body></html>`;
const hits = (path, source, options) => {
  const report = evaluateUiRules(readUiSource(source, path), options);
  return { found: report.findings.map((item) => `${item.ruleId}:${item.line}`).sort().join(' '), open: [...new Set(report.unresolved.map((item) => item.ruleId))].sort().join(' ') };
};
const changes = (path, before, after, options = {}) => compareUiWiring({ baseline: [{ path, content: before }], candidate: [{ path, content: after }], ...options })
  .differences.map((item) => `${item.classification}:${item.kind}`).sort().join(' ');

function workspace(t, files) {
  const root = mkdtempSync(join(tmpdir(), 'afyx-ui-assurance-'));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
  const write = (path, content) => { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), content); };
  for (const [path, content] of Object.entries(files)) write(path, content);
  return { root, write };
}

test('rules separate defects, dynamic values and sound markup', () => {
  for (const [path, source, found, options] of [
    ['a.html', html('<button><svg></svg></button>\n<button>Save</button>'), 'UI-NAME-01:2'],
    ['a.html', html('<input placeholder="Email">\n<label>Name <input></label>'), 'UI-LABEL-01:2'],
    ['a.html', html('<a href="#gone">x</a>\n<p id="a"></p><p id="a"></p>'), 'UI-ID-01:3 UI-REF-01:2'],
    ['a.html', html('<div onclick="go()">x</div>\n<div onclick="event.stopPropagation()">x</div>'), 'UI-KEY-01:2'],
    ['a.html', html('<!-- <img src="x"> -->\n<script>var a = "<button></button>";</script>'), ''],
    ['a.css', 'a:focus{outline:none}\n.b:focus{outline:0}\n.b:focus-visible{outline:2px solid}', 'UI-FOCUS-01:1'],
    ['a.jsx', 'const A = () => <button onClick={x}><CloseIcon/></button>;', 'UI-NAME-01:1'],
    ['a.xml', '<odoo><template id="p">\n<span t-raw="x"/></template></odoo>', 'ODOO-QWEB-01:2'],
    ['a.xml', '<odoo><record id="v" model="ir.ui.view"><field name="arch" type="xml">\n<tree/></field></record></odoo>', 'ODOO-VIEW-01:2', { odooVersion: '18.0' }],
    ['a.xml', '<odoo><record id="v" model="ir.ui.view"><field name="arch" type="xml">\n<tree/></field></record></odoo>', '', { odooVersion: '16.0' }],
  ]) assert.equal(hits(path, source, options).found, found, source);
  assert.deepEqual(hits('a.jsx', 'const A = () => <button>{label}</button>;'), { found: '', open: 'UI-NAME-01' });
  assert.deepEqual(hits('a.xml', '<odoo><record id="v" model="ir.ui.view"><field name="arch" type="xml"><tree/></field></record></odoo>'), { found: '', open: 'ODOO-VIEW-01' });
  for (const rule of UI_RULES) assert.ok(/^\d+\.\d+\.\d+$/.test(rule.version) && rule.remediation && Object.isFrozen(rule), rule.id);
});

test('dialects come from structure, and hostile input is bounded', () => {
  assert.equal(readUiSource('<root><button/></root>', 'a.xml').reason, 'UNVERIFIED_XML_DIALECT');
  assert.equal(readUiSource('<button/>', 'a.vue').status, 'UNSUPPORTED');
  assert.equal(readUiSource('const a = 1 < 2;', 'a.js').dialect, 'script');
  assert.equal(readUiSource('<div>'.repeat(50_000), 'a.html').status, 'BLOCKED');
  assert.equal(readUiSource(html('<div><button>'), 'a.html').malformed, true);
  const started = performance.now();
  for (const text of ['<', '<a b="', '{', 'a(', 'const a = (', 'return <a b={', '(<A<']) for (const path of ['a.html', 'a.jsx', 'a.css', 'a.ts']) readUiSource(text.repeat(Math.floor(200_000 / text.length)), path);
  assert.ok(performance.now() - started < 20_000, 'pathological input must stay near linear');
});

test('wiring proves regressions, keeps redesigns quiet and never guesses', () => {
  const base = `import {api} from './api';
export function A() {
  const save = async () => { await fetch('/a'); };
  const del = () => { remove(1); };
  return (<form onSubmit={save}><input name="email" type="email" required/><button type="button" data-testid="d" onClick={del}>Del</button><a href="/x">x</a></form>);
}`;
  const redesigned = base.replace('<form', '<Card><form className="x"').replace('</form>', '</form></Card>').replace('>Del<', '>Delete<').replace("'/a'", '"/a"');
  for (const [after, expected] of [
    [redesigned, ''],
    [base.replace('  const del = () => { remove(1); };\n', ''), 'VERIFIED_REGRESSION:handler'],
    [base.replace('onClick={del}', 'onClick={save}'), 'STRUCTURAL_CANDIDATE:handler'],
    [base.replace('remove(1)', 'remove(2)'), 'STRUCTURAL_CANDIDATE:handler-body'],
    [base.replace("'/a'", "'/b'"), 'STRUCTURAL_CANDIDATE:api'],
    [base.replaceAll('del', 'erase'), 'AMBIGUOUS:handler'],
    [base.replace('"/x"', '{url}'), 'AMBIGUOUS:route'],
    [base.replace('name="email"', 'name="mail"'), 'STRUCTURAL_CANDIDATE:field'],
    [base.replace(' required', ''), 'STRUCTURAL_CANDIDATE:validation'],
    [base.replace('"d"', '"e"'), 'STRUCTURAL_CANDIDATE:test-id'],
  ]) assert.equal(changes('a.jsx', base, after), expected, after);
  const moved = compareUiWiring({ baseline: [{ path: 'a.jsx', content: base }], candidate: [{ path: 'b.jsx', content: base }] });
  assert.equal(moved.status, 'NO_STRUCTURAL_DIFFERENCE');
  const swap = (a, b) => `const A = () => { const s = () => x(1), d = () => x(2); return <p><button onClick={${a}}>Save</button><button onClick={${b}}>Delete</button></p>; }`;
  assert.equal(changes('a.jsx', swap('s', 'd'), swap('d', 's')), 'STRUCTURAL_CANDIDATE:handler STRUCTURAL_CANDIDATE:handler');
  const object = (name) => `const ui = { ${name}() { x(); } }; const A = () => <button onClick={go}>Go</button>;`;
  assert.equal(changes('a.jsx', `function go() { x(); } ${object('other')}`, object('go')), 'AMBIGUOUS:handler', 'an unfollowed binding is not proof');
  assert.equal(changes('a.vue', '<a @click="x">a</a>', '<a @click="y">a</a>'), 'UNSUPPORTED:handler');
  assert.equal(changes('a.jsx', 'const A=()=><C {...one}/>;', 'const A=()=><C {...two}/>;'), 'AMBIGUOUS:props');

  const renamed = base.replace('name="email"', 'name="mail"'), authorizedChanges = [{ kind: 'field', from: 'email', to: 'mail' }];
  assert.equal(changes('a.jsx', base, renamed, { authorizedChanges }), 'AUTHORIZED_CHANGE:field');
  assert.equal(changes('a.jsx', base, renamed, { authorizedChanges, protectedInvariants: [{ kind: 'field', value: 'email' }] }), 'VERIFIED_REGRESSION:field', 'authorization never waives an invariant');
});

test('Odoo wiring covers CSRF, access groups, inheritance and button methods', () => {
  const form = (token) => `<odoo><template id="p"><form method="post" action="/p">${token}<input name="e"/></form></template></odoo>`;
  const token = '<input type="hidden" name="csrf_token" t-att-value="request.csrf_token()"/>';
  assert.equal(changes('p.xml', form(token), form('')), 'VERIFIED_REGRESSION:csrf');
  assert.equal(changes('p.xml', form(token), form(''), { authorizedChanges: [{ kind: 'csrf', from: 'csrf_token', to: null }] }), 'VERIFIED_REGRESSION:csrf');
  const view = '<odoo><record id="v" model="ir.ui.view"><field name="inherit_id" ref="sale.f"/><field name="arch" type="xml"><xpath expr="//x" position="after"><button name="go" type="object" groups="base.g"/><field name="a" readonly="1"/></xpath></field></record></odoo>';
  for (const [from, to, expected] of [[' groups="base.g"', '', 'STRUCTURAL_CANDIDATE:odoo-access'], ['//x', '//y', 'STRUCTURAL_CANDIDATE:odoo-inherit'],
    ['sale.f', 'sale.g', 'STRUCTURAL_CANDIDATE:odoo-inherit'], [' readonly="1"', '', 'STRUCTURAL_CANDIDATE:odoo-field'], ['name="go"', 'name="run"', 'STRUCTURAL_CANDIDATE:odoo-button']]) {
    assert.equal(changes('v.xml', view, view.replace(from, to)), expected);
  }
  const model = (name) => ({ path: 'm.py', content: `class A(models.Model):\n    def ${name}(self):\n        pass\n` });
  const result = compareUiWiring({ baseline: [{ path: 'v.xml', content: view }, model('go')], candidate: [{ path: 'v.xml', content: view }, model('run')] });
  assert.deepEqual(result.differences.map((item) => [item.classification, item.reason]), [['VERIFIED_REGRESSION', 'BUTTON_METHOD_MISSING']]);
});

test('design contract exceptions cannot waive protected rules', () => {
  const digest = exceptionDigest('.a{color:#f00}');
  const entry = (ruleId, extra = {}) => ({ ruleId, path: 'a.css', reason: 'campaign', approvedBy: 'Owner', digest, ...extra });
  const parsed = parseDesignContract({ contract: 'AfyxDesignContract/v1', tokens: { color: { danger: '#f00' } }, exceptions: [entry('UI-TOKEN-01'), entry('UI-FOCUS-01'), entry('ODOO-FORM-01'), entry('UI-PERF-01', { expires: '2020-01-01' }), entry('NOPE')] });
  assert.deepEqual(parsed.exceptions.map((item) => item.ruleId), ['UI-TOKEN-01']);
  assert.deepEqual(parsed.rejected.map((item) => item.reason), ['PROTECTED_RULE', 'PROTECTED_RULE', 'EXPIRED', 'UNKNOWN_RULE']);
  for (const bad of ['{', {}, { contract: 'AfyxDesignContract/v1', extra: 1 }, { contract: 'AfyxDesignContract/v1', accessibility: { minTargetPx: 8 } }, { contract: 'AfyxDesignContract/v1', exceptions: [{ ruleId: 'UI-TOKEN-01' }] }]) {
    assert.throws(() => parseDesignContract(bad), /INVALID_DESIGN_CONTRACT/);
  }
});

test('incremental review equals a full review and invalidates on every input', (t) => {
  const { root, write } = workspace(t, { 'a.jsx': 'const A = () => <button onClick={x}/>;', 'b.css': '.a{color:#f00}\n.b:focus{outline:none}', 'm/__manifest__.py': "{'version': '16.0.1.0.0'}",
    'm/v.xml': '<odoo><record id="v" model="ir.ui.view"><field name="arch" type="xml"><tree/></field></record></odoo>', 'theme.css': ':root{}' });
  const payload = { paths: ['a.jsx', 'b.css', 'm/v.xml'], configPaths: ['theme.css'] };
  const run = (extra) => runUiAssurance({ workspaceRoot: root, payload: { ...payload, ...extra }, environment: {} });
  const key = (report) => report.findings.map((item) => `${item.ruleId}:${item.locations.map((at) => `${at.path}:${at.line}`)}`).sort();
  const same = () => { const now = run(); assert.deepEqual(key(now), key(run({ full: true }))); return now; };
  assert.equal(run().metrics.analyzed, 3);
  assert.deepEqual(run().metrics.reused, 3);
  write('a.jsx', 'const A = () => <button onClick={x}/>;\nconst B = () => <img src="a"/>;');
  let report = run();
  assert.deepEqual([report.metrics.analyzed, report.metrics.reused], [1, 2]);
  assert.equal(report.findings.find((item) => item.ruleId === 'UI-ALT-01').origin, 'INTRODUCED_CANDIDATE');
  same();
  write('theme.css', ':root{--x:1}');
  assert.equal(run().metrics.analyzed, 3, 'theme and configuration');
  write('m/__manifest__.py', "{'version': '18.0.1.0.0'}");
  report = run();
  assert.ok(key(report).includes('ODOO-VIEW-01:m/v.xml:1'), 'target version');
  write('afyx-design.json', JSON.stringify({ contract: 'AfyxDesignContract/v1', tokens: { color: { danger: '#f00' } } }));
  report = run();
  assert.equal(report.metrics.analyzed, 3, 'design contract');
  assert.ok(key(report).includes('UI-TOKEN-01:b.css:1'));
  write('afyx-design.json', JSON.stringify({ contract: 'AfyxDesignContract/v1', tokens: { color: { danger: '#f00' } }, exceptions: [
    { ruleId: 'UI-TOKEN-01', path: 'b.css', reason: 'r', approvedBy: 'Owner', digest: exceptionDigest('.a{color:#f00}') }, { ruleId: 'UI-FOCUS-01', path: 'b.css', reason: 'r', approvedBy: 'Owner', digest: exceptionDigest('.b:focus{outline:none}') }] }));
  report = same();
  assert.deepEqual(report.waived.map((item) => [item.ruleId, item.exception.approvedBy]), [['UI-TOKEN-01', 'Owner']]);
  assert.ok(key(report).some((item) => item.startsWith('UI-FOCUS-01')), 'the protected finding stays');
  assert.equal(report.design.rejectedExceptions[0].reason, 'PROTECTED_RULE');
  write('b.css', '.a{color:#f00 }\n');
  assert.equal(run().waived.length, 0, 'editing the line ends the approval');
});

test('scope is explicit, contained and truthful about coverage', (t) => {
  const { root, write } = workspace(t, { 'a.html': html('<button></button>'), 'c.vue': '<a/>', 'r.md': 'x', 'broken.html': '<div><button>' });
  const run = (payload, environment = {}) => runUiAssurance({ workspaceRoot: root, payload, environment });
  assert.equal(run({}).reason, 'NO_EXPLICIT_SCOPE');
  assert.equal(run({ paths: ['r.md'] }).status, 'NOT_APPLICABLE');
  assert.equal(run({ paths: ['a.html'], enabled: false }).status, 'DISABLED');
  assert.equal(run({ paths: ['a.html'] }, { AFYX_UI_ASSURANCE: '0' }).status, 'DISABLED');
  const mixed = run({ paths: ['a.html', 'c.vue', 'r.md', 'missing.css'] });
  assert.equal(mixed.status, 'INCOMPLETE');
  assert.deepEqual([mixed.coverage.unanalyzed[0].status, mixed.coverage.blocked.sort(), mixed.coverage.notApplicable], ['UNSUPPORTED', ['c.vue', 'missing.css'], ['r.md']]);
  const broken = run({ paths: ['broken.html'] });
  assert.deepEqual([broken.status, broken.coverage.malformed, broken.findings[0]?.confidence], ['INCOMPLETE', ['broken.html'], 'HEURISTIC']);
  for (const path of ['../x.html', '.git/x.html', 'C:/Windows/x.html']) assert.throws(() => run({ paths: [path] }), /INVALID_REVIEW_PATH/);
  assert.throws(() => run({ paths: ['a.html'], odooVersion: 'latest' }), /INVALID_ODOO_VERSION/);
  assert.throws(() => run({ paths: 'a.html' }), /INVALID_REVIEW_PATH/);
  assert.throws(() => run({ paths: ['a.html'], baselineRef: '--upload-pack=x' }), /INVALID_BASELINE_REF/);

  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { cwd: root, stdio: 'pipe' });
  git('init', '-q'); git('add', '-A'); git('commit', '-qm', 'base');
  write('a.html', html('<a href="/new">n</a>'));
  rmSync(join(root, 'broken.html'));
  write('form.html', html('<a href="/b">n</a>'));
  const wired = run({ paths: ['a.html', 'broken.html', 'form.html'], baselineRef: 'HEAD' });
  assert.match(wired.wiring.baseline, /^[a-f0-9]{40}$/);
  assert.deepEqual(wired.coverage.deleted, ['broken.html']);
  assert.throws(() => run({ paths: ['a.html'], baselineRef: 'nope' }), /BASELINE_REF_NOT_FOUND/);
});

test('bounded delivery drops the least severe rows first and counts every omission', (t) => {
  const body = Array.from({ length: 150 }, (_, i) => `<img src="${i}" alt="">\n<button id="b${i}"></button>`).join('\n');
  const { root } = workspace(t, { 'a.html': html(body) });
  const full = runUiAssurance({ workspaceRoot: root, payload: { paths: ['a.html'] }, maxBytes: 1e6, environment: {} });
  assert.equal(full.omitted, undefined);
  const high = full.findings.filter((item) => item.severity === 'HIGH').length;
  const bounded = deliverUiReport({ ...full }, 60_000);
  assert.ok(Buffer.byteLength(JSON.stringify(bounded)) <= 60_000);
  assert.equal(bounded.findings.filter((item) => item.severity === 'HIGH').length, high, 'HIGH rows stay while LOW rows can leave');
  const tight = deliverUiReport({ ...full }, 8_000);
  assert.ok(Buffer.byteLength(JSON.stringify(tight)) <= 8_000);
  assert.equal(tight.omitted.mandatoryOmitted, true);
  assert.equal(tight.status, 'INCOMPLETE');
  assert.equal(tight.findings.length + Object.values(tight.omitted.findings).reduce((a, b) => a + b, 0), full.findings.length);
});

test('routing activates only for a UI task with files and respects OFF', async (t) => {
  const ui = (task) => classifyTaskIntent(task).uiAssurance ?? false;
  assert.equal(ui({ taskType: 'ui-review', payload: { paths: ['a.tsx'] } }), true);
  assert.equal(ui({ filePath: 'a.tsx', intent: 'Review accessibility' }), true);
  for (const task of [{ taskType: 'ui-review' }, { taskType: 'ui-review', payload: { paths: ['a.py'] } }, { taskType: 'ui-review', payload: { paths: ['a.tsx'], enabled: false } },
    { taskType: 'ui-review', uiAssurance: false, payload: { paths: ['a.tsx'] } }, { taskType: 'implementation', payload: { paths: ['a.tsx'] } }, { filePath: 'a.tsx', intent: 'Rename a parameter' },
    { taskType: 'security-audit', domain: 'ui', payload: { paths: ['a.tsx'] } }]) assert.equal(ui(task), false, JSON.stringify(task));
  assert.equal(classifyTaskIntent({ taskType: 'ui-review', payload: { paths: ['a.tsx'] } }).assuranceLevel, 'L1');
  assert.equal(classifyTaskIntent({ taskType: 'ui-review', payload: { paths: ['a.tsx'], baselineRef: 'HEAD' } }).assuranceLevel, 'L2');

  const { root } = workspace(t, { 'a.html': html('<button></button>') });
  const auditor = { installed: true, healthy: true, compatible: true, authorized: true, sourceIdentity: 'fixture' };
  const task = { taskType: 'ui-review', workspaceIdentity: root, payload: { paths: ['a.html'] } };
  const result = await executeAfyxCapabilityRoute({ task, provider: 'codex', componentStates: { 'afyx-security-auditor': auditor } });
  assert.equal(result.results[0].output.findings[0].ruleId, 'UI-NAME-01', JSON.stringify(result.results));
  const inferred = resolveAfyxCapabilityRoute({ task: { filePath: 'a.html', intent: 'Review accessibility' }, provider: 'codex', componentStates: { 'afyx-security-auditor': { ...auditor, authorized: false } } });
  assert.ok(inferred.diagnostics.some((item) => item.code === 'UI_ASSURANCE_UNAVAILABLE'));
  assert.ok(!inferred.degradations.some((item) => item.componentId === 'afyx-security-auditor'));
  const named = resolveAfyxCapabilityRoute({ task, provider: 'codex', componentStates: { 'afyx-security-auditor': { ...auditor, authorized: false } } });
  assert.ok(named.degradations.some((item) => item.componentId === 'afyx-security-auditor'));
});

test('mandatory findings reach the delivered envelope of every host and detail level', async (t) => {
  const { root } = workspace(t, { 'a.html': html('<form method="post"><button></button></form>') });
  const ask = (provider, detail, task = { taskType: 'ui-review', payload: { paths: ['a.html'] } }) => invokeHostWorkflow({ installRoot: root, projectRoot: root, provider, detail, task,
    authorizations: { 'afyx-security-auditor': true }, providerPermissions: { 'afyx-security-auditor': true } });
  for (const provider of ['antigravity', 'codex', 'claude']) {
    for (const detail of ['full', 'compact']) {
      const envelope = await ask(provider, detail);
      const report = envelope.results.find((item) => item.componentId === 'afyx-security-auditor')?.output;
      assert.equal(report?.findings?.[0].ruleId, 'UI-NAME-01', `${provider} ${detail} ${JSON.stringify(envelope).slice(0, 400)}`);
      assert.equal(report.coverage.status, 'COMPLETE');
      assert.equal(report.runtime.status, 'NOT_TESTED');
    }
  }
  const failed = await ask('codex', 'compact', { taskType: 'ui-review', payload: { paths: ['../x.html'] } });
  assert.match(JSON.stringify(failed.results), /INVALID_REVIEW_PATH/);
});

test('every UI module ships with the host bridge', () => {
  for (const file of ['afyx-ui-source.mjs', 'afyx-ui-rules.mjs', 'afyx-ui-wiring.mjs', 'afyx-ui-assurance.mjs', 'browser/ui-inspection.mjs', 'afyx-incremental-review.mjs']) assert.ok(HOST_BRIDGE_FILES.includes(file), file);
});
