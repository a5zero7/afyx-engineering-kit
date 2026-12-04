import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { AfyxBrowserSession, PipeTransport, findChromeBinary } from '../afyx-browser-devtools.mjs';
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
  await assert.rejects(session.navigate(origin), /ORIGIN_NOT_AUTHORIZED/);
  assert.equal(hits.length, 0);
  await assert.rejects(session.evaluate('"x".repeat(140000)'), /BROWSER_OUTPUT_BUDGET_EXCEEDED/);
  for (let i = 0; i < 80 && existsSync(profile); i++) await delay(50);
  assert.equal(session.budgetDiagnostics.closureReason, 'TIMEOUT');
  assert.equal(existsSync(profile), false);
  const crashed = new AfyxBrowserSession({ chromePath: browser });
  t.after(() => crashed.close());
  await crashed.launch();
  const crashProfile = crashed.userDataDir;
  crashed.process.kill();
  for (let i = 0; i < 80 && existsSync(crashProfile); i++) await delay(50);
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
