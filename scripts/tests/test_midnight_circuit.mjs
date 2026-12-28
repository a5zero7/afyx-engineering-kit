import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { stripVTControlCharacters } from 'node:util';
import { parseCliArgs } from '../afyx-npm-installer.mjs';
import { hostOption, presetComponents, providerSelectable, renderFrame, runMidnightCircuit, runtimeSupport, terminalMode, tidyHome } from '../afyx-midnight-circuit.mjs';

// The installer keeps its logs in the temporary folder; these runs must not leave any behind.
const logs = mkdtempSync(join(tmpdir(), 'afyx-midnight-circuit-test-'));
for (const name of ['TMPDIR', 'TEMP', 'TMP']) process.env[name] = logs;
test.after(() => rmSync(logs, { recursive: true, force: true }));

function fakeTerminal(keys) {
  const input = new EventEmitter();
  input.isTTY = true;
  input.rawMode = false;
  input.setRawMode = (enabled) => { input.rawMode = enabled; };
  input.resume = () => {};
  input.pause = () => {};
  const sendNext = () => {
    const name = keys.shift();
    if (name === undefined) { input.emit('end'); return; }
    input.emit('keypress', '', { name });
    // Navigation keys remain in the same choose() call; Enter creates the
    // next listener, whose newListener event schedules its own first key.
    if (input.listenerCount('keypress')) setImmediate(sendNext);
  };
  input.on('newListener', (name) => {
    if (name === 'keypress') setImmediate(sendNext);
  });
  const output = new EventEmitter();
  output.isTTY = true;
  output.columns = 100;
  output.rows = 30;
  output.text = '';
  output.write = (text) => { output.text += text; };
  return { input, output, environment: {
    os: { name: 'Fixture OS' }, architecture: 'x64', invokingShell: { name: 'Fixture shell' },
    terminal: { name: 'Unknown' }, backendShell: { name: 'Unknown' },
    package: { version: '0.1.0-alpha.12', sourceRevision: 'a'.repeat(40) },
  } };
}

function backendFixture() {
  const plan = { schema: 'AfyxInstallPlan/v1', fingerprint: 'fixture-plan', blockers: [], components: [{
    id: 'efficient-coding', name: 'Efficient Coding', desired: true, backendAction: 'install',
    currentState: 'NOT INSTALLED', target: '/isolated/skills/efficient-coding', ownership: 'NONE',
    version: '', availableVersion: '1.2.2', compatibility: 'SUPPORTED', detail: 'not installed',
  }] };
  return { plan: () => plan, verify: () => ({ rows: [], exitCode: 0 }) };
}

test('custom provider keyboard selection cannot include detected unsupported products', { timeout: 5000 }, async () => {
  const terminal = fakeTerminal(['down', 'down', 'return', 'return', 'return']);
  const hosts = [
    { id: 'codex', name: 'Codex', supported: true, products: [{ type: 'CLI' }] },
    { id: 'opencode', name: 'OpenCode', supported: false, products: [{ type: 'CLI' }] },
  ];
  const result = await runMidnightCircuit({ ...terminal, hosts, backend: backendFixture() });
  assert.equal(result.provider, 'codex');
  assert.equal(result.skipProviderConfiguration, false);
  assert.match(stripVTControlCharacters(terminal.output.text), /OpenCode +found, support coming soon/);
  assert.equal(terminal.input.rawMode, false);
});

test('ready hosts start selected and clearing them all skips host setup', { timeout: 5000 }, async () => {
  const terminal = fakeTerminal(['space', 'return', 'return', 'return']);
  const result = await runMidnightCircuit({ ...terminal, hosts: [{ id: 'codex', name: 'Codex', products: [{ type: 'CLI' }] }], backend: backendFixture() });
  assert.equal(result.provider, '');
  assert.equal(result.skipProviderConfiguration, true);
});

test('only a Claude Code selection offers the workspace scope', { timeout: 5000 }, async () => {
  const claude = { id: 'claude', name: 'Claude Code', products: [{ type: 'CLI' }] };
  const alone = fakeTerminal(['return', 'down', 'return', 'return', 'return']);
  assert.equal((await runMidnightCircuit({ ...alone, hosts: [claude], backend: backendFixture() })).providerScope, 'workspace');
  const both = fakeTerminal(['return', 'return', 'return']);
  const result = await runMidnightCircuit({ ...both, hosts: [claude, { id: 'codex', name: 'Codex', products: [{ type: 'CLI' }] }], backend: backendFixture() });
  assert.deepEqual([result.provider, result.providerScope], ['claude,codex', 'global']);
});

test('a custom kit needs a component and keeps the choice when stepping back', { timeout: 5000 }, async () => {
  const terminal = fakeTerminal(['return', 'end', 'return', 'return', 'space', 'return', 'escape', 'return', 'return']);
  const result = await runMidnightCircuit({ ...terminal, hosts: [], platform: 'win32', arch: 'x64', backend: backendFixture() });
  assert.deepEqual(result.customComponents, ['afyx-efficient-coding']);
  assert.match(terminal.output.text, /Choose at least one component to continue/);
});

test('a blocked plan cannot be approved, can be checked again, and explains the reason', { timeout: 5000 }, async () => {
  const terminal = fakeTerminal(['return', 'return', 'return', 'down', 'return']);
  const base = backendFixture().plan();
  let plans = 0;
  const result = await runMidnightCircuit({ ...terminal, hosts: [], backend: { plan: async () => { plans++; return { ...base, blockers: ['Git is missing'] }; } } });
  assert.equal(result, null);
  assert.equal(plans, 2);
  assert.match(stripVTControlCharacters(terminal.output.text), /BLOCK: Git is missing/);
  assert.doesNotMatch(terminal.output.text, /Approve and install/);
});

test('reading a component or scrolling its details never approves the plan', { timeout: 5000 }, async () => {
  const terminal = fakeTerminal(['return', 'return', 'down', 'down', 'return', 'tab', 'down', 'return', 'home', 'return']);
  terminal.output.columns = 80; terminal.output.rows = 24;
  const result = await runMidnightCircuit({ ...terminal, hosts: [], backend: backendFixture() });
  assert.equal(result.expectedPlan, 'fixture-plan');
  assert.equal(result.skipProviderConfiguration, true);
  assert.match(terminal.output.text, /back to the list/);
  assert.equal(terminal.input.rawMode, false);
});

test('quitting the host screen never starts installation planning', { timeout: 5000 }, async () => {
  const terminal = fakeTerminal(['tab', 'down', 'tab', 'escape']);
  let plans = 0;
  const result = await runMidnightCircuit({ ...terminal,
    hosts: [{ id: 'codex', name: 'Codex', supported: true, products: [{ type: 'CLI', version: '1.0.0' }] }],
    backend: { plan: async () => { plans++; throw new Error('Planning must remain idle'); } },
  });
  assert.equal(result, null);
  assert.equal(plans, 0);
  assert.equal(terminal.input.rawMode, false);
});

test('asynchronous planning keeps feedback alive and releases animation and signal handlers on failure', async () => {
  const terminal = fakeTerminal(['return', 'return']);
  const before = ['SIGINT', 'SIGTERM'].map((name) => process.listenerCount(name));
  let observedSignal;
  await assert.rejects(runMidnightCircuit({ ...terminal, hosts: [], backend: {
    plan: async (_, { signal }) => {
      observedSignal = signal;
      await new Promise((resolve) => setTimeout(resolve, 190));
      throw new Error('Reproduced planning failure');
    },
  } }), /Backend plan failed/);
  assert.ok(observedSignal instanceof AbortSignal);
  assert.match(terminal.output.text, /Working 00:00/);
  assert.match(terminal.output.text, /FAILED/);
  assert.doesNotMatch(terminal.output.text, /installed and verified/);
  assert.equal(terminal.input.rawMode, false);
  assert.deepEqual(['SIGINT', 'SIGTERM'].map((name) => process.listenerCount(name)), before);
  const final = terminal.output.text;
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(terminal.output.text, final);
});

test('stale plans require another review and can be cancelled before any apply', async () => {
  const terminal = fakeTerminal(['return', 'return', 'return', 'down', 'return']);
  const base = backendFixture().plan();
  let plans = 0;
  const result = await runMidnightCircuit({ ...terminal, hosts: [], backend: {
    plan: async () => ({ ...base, fingerprint: ++plans === 1 ? 'old' : 'new' }),
  } });
  assert.equal(result, null);
  assert.equal(plans, 3);
  assert.match(terminal.output.text, /PLAN CHANGED/);
  assert.doesNotMatch(terminal.output.text, /installed and verified/);
});

test('malformed or completed progress cannot override failed backend verification', async () => {
  const terminal = fakeTerminal(['return', 'return', 'return']);
  const base = backendFixture().plan();
  let plans = 0;
  const candidate = await runMidnightCircuit({ ...terminal, hosts: [], backend: {
    plan: async () => ++plans > 2 ? { ...base, components: base.components.map((item) => ({ ...item, currentState: 'HEALTHY' })) } : base,
    verify: async () => ({ rows: [{ name: 'Core readiness', state: 'FAILED' }], exitCode: 1 }),
  } });
  const event = 'AFYX_PROGRESS ' + JSON.stringify({ contract: 'AfyxInstallerProgress/v1', operationId: 'test:install',
    componentId: 'efficient-coding', phase: 'install', state: 'completed', completed: 1, total: 1, message: 'Installed' });
  candidate.onOutput(event.slice(0, 30));
  candidate.onOutput(event.slice(30) + '\nAFYX_PROGRESS {invalid}\n');
  terminal.input.isTTY = false;
  candidate.startProgress();
  assert.equal(await candidate.finish(0), 1);
  assert.match(terminal.output.text, /FAILED/);
  assert.doesNotMatch(terminal.output.text, /installed and verified/);
  const final = terminal.output.text;
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(terminal.output.text, final);
});

test('ASCII fallback contains no ANSI or unsupported glyphs and NO_COLOR presence is honored', () => {
  const screen = renderFrame({ ascii: true, title: 'Ready — value…', rows: [{ label: 'Codex', mark: '✓', cursor: true }], keys: [['↑↓', 'move']], action: 'Next →' });
  assert.match(screen, /Ready - value\./);
  assert.match(screen, /> x Codex/);
  assert.match(screen, /\^v move +enter  Next >/);
  assert.doesNotMatch(screen, /[^\x20-\x7e\n]/);
  assert.equal(terminalMode({ input: { isTTY: true }, output: { isTTY: true, columns: 100, rows: 30 }, env: { NO_COLOR: '' } }), 'plain');
});

test('plain numbered menus expose every option including Finish after long component names', async () => {
  const input = new PassThrough(); input.isTTY = true;
  const output = new EventEmitter(); output.isTTY = true; output.columns = 80; output.rows = 24;
  output.text = '';
  output.write = (text) => {
    output.text += text;
    if (text.startsWith('Select number')) setImmediate(() => input.write('\n'));
  };
  const backend = backendFixture();
  const base = backend.plan(); base.components[0].name = 'Long component '.repeat(40);
  backend.plan = async () => base;
  const selection = await runMidnightCircuit({ input, output, hosts: [], backend, plain: true });
  assert.equal(await selection.finish(0), 1);
  assert.match(output.text, /1\. Finish - FAILED/);
  assert.doesNotMatch(output.text, /\x1b/);
  input.destroy();
});

test('plain receipt prints a chosen row and stays open until Finish', { timeout: 10000 }, async () => {
  const input = new PassThrough(); input.isTTY = true;
  const output = new EventEmitter(); output.isTTY = true; output.columns = 80; output.rows = 24; output.text = '';
  const answers = ['', '', '1', '2', '3', '1'];
  output.write = (text) => { output.text += text; if (text.startsWith('Select number')) setImmediate(() => input.write(`${answers.shift()}\n`)); };
  const backend = backendFixture();
  const selection = await runMidnightCircuit({ input, output, hosts: [], backend, plain: true });
  backend.verify = () => ({ rows: [{ name: 'Core readiness', state: 'FAIL', detail: 'Reason only in the list.' }], exitCode: 1 });
  assert.equal(await selection.finish(1), 1);
  assert.equal(answers.length, 0, 'the receipt closed before Finish was chosen');
  assert.match(output.text, /Reason only in the list/);
  assert.match(output.text, /\/isolated\/skills\/efficient-coding/);
  input.destroy();
});

test('Enter pressed while the plan is prepared cannot approve it', { timeout: 10000 }, async () => {
  const input = new PassThrough(); input.isTTY = true; input.setRawMode = () => {};
  const output = new EventEmitter(); output.isTTY = true; output.columns = 100; output.rows = 30; output.text = '';
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  output.write = (text) => { output.text += text; };
  const backend = backendFixture(); const { plan } = backend; let plans = 0;
  backend.plan = async () => { plans++; input.write('\r\r'); await wait(20); return plan(); };
  let settled = false;
  const run = runMidnightCircuit({ input, output, hosts: [], backend, environment: fakeTerminal([]).environment }).then((value) => { settled = true; return value; });
  await wait(50); input.write('\r'); await wait(50); input.write('\r'); await wait(500);
  assert.equal(settled, false);
  assert.equal(plans, 1, 'the unread plan was approved');
  assert.match(output.text, /Ready to install\?/);
  input.write('\x1b[B\r');
  assert.equal(await run, null);
  input.destroy();
});

test('only the home folder itself is shortened in a path', () => {
  const home = process.platform === 'win32' ? 'C:\\Users\\a' : '/home/a';
  assert.equal(tidyHome(home, home), '~');
  assert.equal(tidyHome(`${home}/x`, home), '~/x');
  assert.equal(tidyHome(`${home}-work/x`, home), `${home}-work/x`);
});

test('terminal selection respects TTY, CI, plain output, width, and explicit TUI', () => {
  const input = { isTTY: true };
  const output = { isTTY: true, columns: 120 };
  assert.equal(terminalMode({ input, output, env: { TERM: 'xterm-256color' } }), 'tui');
  assert.equal(terminalMode({ input, output, env: { CI: '1', TERM: 'xterm' } }), 'plain');
  assert.equal(terminalMode({ input, output, env: { NO_COLOR: '1', TERM: 'xterm' } }), 'plain');
  assert.equal(terminalMode({ input, output: { ...output, columns: 45 }, env: { TERM: 'xterm' } }), 'plain');
  assert.throws(() => terminalMode({ input: { isTTY: false }, output, env: {}, requested: 'tui' }), /interactive ANSI terminal/);
});

test('UI option is limited to install and validates its values', () => {
  assert.equal(parseCliArgs(['install', '--ui', 'plain']).options.ui, 'plain');
  assert.equal(parseCliArgs(['install', '--ui=tui']).options.ui, 'tui');
  assert.ok(parseCliArgs(['verify', '--ui=tui']).errors.length);
  assert.ok(parseCliArgs(['install', '--ui=unknown']).errors.length);
});

test('presets derive membership from components.json and unsupported Full is explicit', () => {
  assert.deepEqual(presetComponents('minimal'), ['afyx-efficient-coding']);
  assert.deepEqual(presetComponents('recommended'), ['afyx-efficient-coding', 'afyx-graph', 'afyx-context', 'afyx-forge', 'afyx-usage-intelligence']);
  assert.equal(presetComponents('full').length, 8);
  assert.ok(presetComponents('full').includes('afyx-graph'));
  assert.ok(presetComponents('full').includes('afyx-odoo-engineering'));
  assert.ok(presetComponents('full').includes('afyx-ui-architect'));
  assert.deepEqual(presetComponents('custom', ['afyx-context']), ['afyx-context']);
  assert.equal(runtimeSupport('full', 'darwin', 'arm64').supported, true);
  assert.equal(runtimeSupport('full', 'darwin', 'x64').supported, true);
  assert.equal(runtimeSupport('full', 'darwin', 'unknown').supported, false);
  assert.equal(runtimeSupport('full', 'linux', 'arm64').supported, false);
  assert.equal(runtimeSupport('full', 'linux', 'x64').supported, true);
});

test('provider selection distinguishes supported hosts from extension-only Antigravity', () => {
  assert.equal(providerSelectable({ id: 'antigravity', products: [{ type: 'VS Code Extension' }] }, 'linux'), false);
  assert.equal(providerSelectable({ id: 'antigravity', products: [{ type: 'CLI' }] }, 'linux'), true);
  assert.equal(providerSelectable({ id: 'antigravity', products: [{ type: 'IDE/Desktop' }] }, 'win32'), true);
  assert.equal(providerSelectable({ id: 'codex', products: [{ type: 'VS Code Extension' }] }, 'win32'), false);
  assert.equal(providerSelectable({ id: 'codex', products: [{ type: 'CLI' }] }, 'win32'), true);
  assert.equal(providerSelectable({ id: 'opencode', products: [{ type: 'CLI' }] }, 'linux'), false);
});

test('wide screens put details beside the list and narrow screens put them below', () => {
  const args = { step: 1, title: 'Question', rows: [{ label: 'Choice', cursor: true }], detail: ['Explanation'] };
  assert.match(renderFrame({ ...args, width: 120 }), /› +Choice.*│ +Explanation/);
  const narrow = renderFrame({ ...args, width: 65 });
  assert.ok(narrow.indexOf('Choice') < narrow.indexOf('Explanation'));
  assert.doesNotMatch(narrow, /│/);
});

test('several installations of one host stay on one row with every version', () => {
  const option = hostOption({ id: 'claude', name: 'Claude Code', supported: true, products: [
    { type: 'VS Code Extension', version: '2.1.300' }, { type: 'VS Code Extension', version: '2.1.322' }] });
  assert.equal(option.meta, 'VS Code 2.1.300 2.1.322');
});

test('long details remain scrollable and a long list keeps the cursor visible within 24 rows', () => {
  const args = { width: 80, height: 24, step: 2, title: 'Review', detail: Array.from({ length: 24 }, (_, index) => `detail-${index}`),
    rows: Array.from({ length: 40 }, (_, index) => ({ label: `component ${index}`, cursor: index === 30 })) };
  const first = renderFrame(args);
  const later = renderFrame({ ...args, detailOffset: 8, detailFocus: true });
  assert.equal(first.split('\n').length, 24);
  assert.match(first, /component 30/);
  assert.match(first, /tab  more \(1–/);
  assert.match(later, /detail-8/);
  assert.doesNotMatch(later, /detail-0/);
});

test('a terminal resized below the supported dimensions can still cancel safely', async () => {
  const terminal = fakeTerminal(['escape']);
  terminal.output.columns = 60;
  assert.equal(await runMidnightCircuit({ ...terminal, hosts: [], backend: backendFixture() }), null);
  assert.match(terminal.output.text, /Resize the terminal/);
  assert.equal(terminal.input.rawMode, false);
});

test('cancellation restores terminal mode before any platform installer call', async () => {
  const terminal = fakeTerminal(['escape']);
  assert.equal(await runMidnightCircuit({ ...terminal, hosts: [] }), null);
  assert.equal(terminal.input.rawMode, false);
});

test('Ctrl+C restores terminal mode and reports cancellation', async () => {
  const terminal = fakeTerminal(['c']);
  terminal.input.on('newListener', (name) => {
    if (name === 'keypress') setImmediate(() => terminal.input.emit('keypress', '', { name: 'c', ctrl: true }));
  });
  await assert.rejects(() => runMidnightCircuit({ ...terminal, hosts: [] }), /Ctrl\+C/);
  assert.equal(terminal.input.rawMode, false);
});

test('four-step flow without a host returns explicit safe backend options', async () => {
  const terminal = fakeTerminal(['return', 'return', 'return']);
  const result = await runMidnightCircuit({ ...terminal, hosts: [], backend: backendFixture() });
  assert.equal(result.preset, 'recommended');
  assert.equal(result.provider, '');
  assert.equal(result.skipProviderConfiguration, true);
  assert.equal(result.nonInteractive, true);
  assert.equal(result.expectedPlan, 'fixture-plan');
  assert.equal(terminal.input.rawMode, false);
});

test('a changed backend fingerprint requires a second explicit confirmation', async () => {
  const terminal = fakeTerminal(Array(4).fill('return'));
  const backend = backendFixture();
  const original = backend.plan();
  let calls = 0;
  backend.plan = () => ({ ...original, fingerprint: ++calls === 1 ? 'old' : 'new' });
  const result = await runMidnightCircuit({ ...terminal, hosts: [], backend });
  assert.equal(result.expectedPlan, 'new');
  assert.equal(calls, 4);
});

test('Finish fails when verification finds an unhealthy component despite installer exit zero', async () => {
  const terminal = fakeTerminal(Array(3).fill('return'));
  const backend = backendFixture();
  const result = await runMidnightCircuit({ ...terminal, hosts: [], backend });
  terminal.input.isTTY = false;
  assert.equal(await result.finish(0), 1);
});

test('Finish exposes the specific failed readiness row and preserves failure despite healthy components', async () => {
  const terminal = fakeTerminal(Array(3).fill('return'));
  const backend = backendFixture();
  const original = backend.plan();
  const result = await runMidnightCircuit({ ...terminal, hosts: [], backend });
  backend.plan = () => ({ ...original, components: original.components.map((item) => ({ ...item, currentState: 'HEALTHY' })) });
  backend.verify = () => ({ rows: [
    { name: 'Afyx Graph MCP', state: 'OK', detail: 'ready' },
    { name: 'Claude Code host', state: 'FAIL', detail: 'Install the supported host before verifying again.' },
    { name: 'Provider skill/efficient-coding', state: 'FAIL', detail: 'AFYX_OWNED_MODIFIED; preserve user changes.' },
    { name: 'Core readiness', state: 'FAIL', detail: '' },
  ], exitCode: 1 });
  terminal.input.isTTY = false;
  assert.equal(await result.finish(0), 1);
  const text = terminal.output.text.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '');
  assert.match(text, /FAILED CHECK: Claude Code host/);
  assert.match(text, /Install the supported host/);
  assert.match(text, /AFYX_OWNED_MODIFIED/);
  assert.match(text, /Verification log:/);
  assert.match(text, /Preserve user changes/);
  assert.doesNotMatch(text, /installed and verified/);
});

test('Finish consumes backend states and verification before offering a successful receipt', async () => {
  const terminal = fakeTerminal(Array(4).fill('return'));
  const backend = backendFixture();
  const original = backend.plan();
  const result = await runMidnightCircuit({ ...terminal, hosts: [], backend });
  backend.plan = () => ({ ...original, components: original.components.map((item) => ({ ...item, currentState: 'HEALTHY', version: '1.2.2', ownership: 'AFYX', backendAction: 'skip' })) });
  backend.verify = () => ({ rows: [{ name: 'Core readiness', state: 'OK', detail: 'verified' }], exitCode: 0 });
  assert.equal(await result.finish(0), 0);
  assert.match(terminal.output.text.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, ''), /Finish — PASS/);
  assert.equal(terminal.input.rawMode, false);
});

test('the palette paints the AFYX canvas and cursor row in 24-bit colour with a 16-colour fallback', () => {
  const args = { width: 100, height: 26, title: 'Question', rows: [{ label: 'Recommended', mark: '✓', cursor: true }] };
  const truecolor = renderFrame({ ...args, color: 24 });
  assert.match(truecolor, /38;2;34;211;238;48;2;11;16;32m/);
  assert.match(truecolor, /\x1b\[1;38;2;229;242;255;48;2;27;40;68mRecommended/);
  const ansi16 = renderFrame({ ...args, color: 16 });
  assert.doesNotMatch(ansi16, /[34]8;2;/);
  assert.match(ansi16, /\x1b\[1;46;30mRecommended/);
  for (const frame of [truecolor, ansi16]) assert.equal(stripVTControlCharacters(frame), renderFrame(args));
});
