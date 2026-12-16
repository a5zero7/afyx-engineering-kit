import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { AfyxBrowserSession, PipeTransport, findChromeBinary, removeProfile } from '../afyx-browser-devtools.mjs';
import { createOptionalCapabilityHost } from '../afyx-optional-capabilities.mjs';

test('BD-18 and BD-20: discovery is lazy and overriding host settings is refused', async () => {
  const host = createOptionalCapabilityHost({ browser: { enabled: true } });
  const report = host.discover({ intent: 'browser' });
  assert.match(JSON.stringify(report), /AfyxBrowser\/v1/);
  for (const options of [{ userDataDir: 'fixture-only' }, { allowedOrigins: ['http://127.0.0.1:1'] },
    { captureEvidence: true }, { uploadRoot: '.' }]) {
    await assert.rejects(host.call('afyx_browser', { action: 'launch', options }), /BROWSER_HOST_POLICY_OVERRIDE_DENIED/);
  }
  assert.equal((await host.call('afyx_browser', { action: 'close' })).started, false);
  assert.throws(() => new AfyxBrowserSession({ userDataDir: '' }), /BROWSER_EXTERNAL_ATTACH_DENIED/);
  await host.close();
});

// Records every cleanup the session starts on its own (watchdog, exit and CDP-disconnect
// handlers call this._close()). Installed after launch, before any test action.
function observeCleanupAttempts(session) {
  const attempts = [];
  const close = session._close.bind(session);
  session._close = () => { const attempt = close(); attempts.push(attempt); return attempt; };
  return attempts;
}

async function assertAutonomousCleanup(attempts, source) {
  assert.ok(attempts.length >= 1, `${source} must start cleanup without a host close()`);
  // The handlers discard rejections; a failed first attempt must fail this test instead.
  const first = await attempts[0];
  assert.deepEqual([first.processExited, first.profileRemoved], [true, true], `${source} cleanup result`);
}

test('BD-21 oracle: missing, failed or incomplete autonomous cleanup cannot pass', async () => {
  await assert.rejects(assertAutonomousCleanup([], 'fixture'), /must start cleanup/);
  const failed = Promise.reject(new Error('ENOTEMPTY: profile still in use'));
  failed.catch(() => {});
  await assert.rejects(assertAutonomousCleanup([failed, Promise.resolve({ processExited: true, profileRemoved: true })], 'fixture'), /ENOTEMPTY/);
  await assert.rejects(assertAutonomousCleanup([Promise.resolve({ processExited: true, profileRemoved: false })], 'fixture'), /cleanup result/);
  const fake = { calls: 0, _close() { this.calls++; return Promise.resolve({ processExited: true, profileRemoved: true }); } };
  const attempts = observeCleanupAttempts(fake);
  await fake._close();
  assert.deepEqual([fake.calls, attempts.length], [1, 1]);
});

test('BD-21: a profile written back by a surviving helper after a crash is removed, and never reported as removed while present', async t => {
  const profile = mkdtempSync(join(realpathSync(tmpdir()), 'afyx-browser-session-'));
  t.after(() => rmSync(profile, { recursive: true, force: true }));
  const session = new AfyxBrowserSession();
  session.userDataDir = profile;
  const helper = setTimeout(() => { mkdirSync(join(profile, 'Default'), { recursive: true }); writeFileSync(join(profile, 'Default', 'late'), 'x'); }, 80);
  t.after(() => clearTimeout(helper));
  assert.equal((await session.close()).profileRemoved, true);
  await new Promise(done => setTimeout(done, 120));
  assert.equal(existsSync(profile), false);

  const busy = setInterval(() => mkdirSync(profile, { recursive: true }), 20);
  try { assert.equal(await removeProfile(profile, 300, 600), false); } finally { clearInterval(busy); }
});

test('BD-19 and BD-21: unauthorized origin, bounded output, timeout and crash cleanup', { timeout: 60_000 }, async t => {
  const browser = findChromeBinary();
  if (!browser) { t.skip('NOT_TESTED: Chromium browser unavailable'); return; }
  const hits = [];
  const server = createServer((_req, res) => { hits.push(1); res.end('fixture'); });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  t.after(() => server.close());
  const origin = 'http://127.0.0.1:' + server.address().port;
  const session = new AfyxBrowserSession({ chromePath: browser, allowEvaluation: true, sessionTimeoutMs: 650 });
  t.after(() => session.close());
  await session.launch();
  const profile = session.userDataDir;
  const timeoutCleanup = observeCleanupAttempts(session);
  await assert.rejects(session.navigate(origin), /ORIGIN_NOT_AUTHORIZED/);
  assert.equal(hits.length, 0);
  await assert.rejects(session.evaluate('"x".repeat(140000)'), /BROWSER_OUTPUT_BUDGET_EXCEEDED/);
  // Passive oracle: the test never closes the session. Only the watchdog may start cleanup,
  // and its first attempt (bounded by Browser.close/SIGTERM/SIGKILL) must itself succeed.
  await session._processExited;
  await assertAutonomousCleanup(timeoutCleanup, 'session watchdog');
  assert.equal(session.budgetDiagnostics.closureReason, 'TIMEOUT');
  assert.equal(existsSync(profile), false);
  const crashed = new AfyxBrowserSession({ chromePath: browser });
  t.after(() => crashed.close());
  await crashed.launch();
  const crashProfile = crashed.userDataDir;
  const crashCleanup = observeCleanupAttempts(crashed);
  crashed.process.kill();
  await crashed._processExited;
  await assertAutonomousCleanup(crashCleanup, 'crash handler');
  assert.equal(existsSync(crashProfile), false);
  assert.match(crashed.budgetDiagnostics.closureReason, /PROCESS_EXIT|CDP_DISCONNECTED/);
});

test('F-07: PipeTransport enforces 64 MiB backpressure cap and session enforces 200,000 internal command budget', async () => {
  const { EventEmitter } = await import('node:events');
  const writable = Object.assign(new EventEmitter(), {
    writableLength: 64 * 1024 * 1024,
    ended: false,
    write() { return true; },
    end() { this.ended = true; },
  });
  const readable = new EventEmitter();
  const pipe = new PipeTransport(writable, readable);
  assert.throws(() => pipe.send('{"id":1}'), /BROWSER_PIPE_BACKPRESSURE_EXCEEDED/);
  assert.equal(pipe.readyState, 3);
  assert.equal(writable.ended, true);

  const session = new AfyxBrowserSession();
  session.ws = { readyState: 1, send() {} };
  session.internalCommandCount = 200_000;
  await assert.rejects(session.send('Fetch.continueRequest', {}, undefined, { internal: true }), /BROWSER_INTERNAL_BUDGET_EXHAUSTED/);
});
