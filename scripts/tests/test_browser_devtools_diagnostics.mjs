import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { AfyxBrowserSession, findChromeBinary } from '../afyx-browser-devtools.mjs';
import { redactSensitiveText } from '../afyx-context-source.mjs';

test('trace finalization failure closes the session and discards partial evidence', async () => {
  const session = new AfyxBrowserSession();
  session.trace = { active: true, events: [], page: 'fixture' };
  let closed = false;
  session._close = async () => { closed = true; };
  session.send = async (method) => {
    if (method === 'Tracing.end') {
      session._handleMessage({ method: 'Tracing.tracingComplete' });
      return {};
    }
    throw new Error('fixture CDP failure');
  };
  await assert.rejects(session.traceStop(), /fixture CDP failure/);
  assert.equal(closed, true);
  await assert.rejects(session.exportTrace('unused'), /BROWSER_COMPLETED_TRACE_REQUIRED/);
});

test('trace expiry sends one stop even when public operations are busy', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const session = new AfyxBrowserSession();
  session._page = () => 'fixture';
  let endCount = 0;
  session.send = async (method) => {
    if (method === 'Tracing.end') {
      endCount++;
      session._handleMessage({ method: 'Tracing.tracingComplete' });
    }
    if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'fixture' } } };
    if (method === 'Runtime.evaluate') return { result: { value: [] } };
    return {};
  };
  await session.traceStart();
  let finishOperation;
  session._queue = new Promise(done => { finishOperation = done; });
  const stop = session.traceStop();
  t.mock.timers.tick(10_000);
  assert.equal(endCount, 1);
  finishOperation();
  await stop;
  await session._queue;
  assert.equal(endCount, 1);
});

test('BD-12 to BD-14: redacted diagnostics, verified source map and synthetic lab metrics', { timeout: 90_000 }, async t => {
  const browser = findChromeBinary();
  if (!browser) { t.skip('NOT_TESTED: Chromium browser unavailable'); return; }
  const root = mkdtempSync(join(tmpdir(), 'afyx-browser-diagnostics-'));
  const script = 'console.error("Authorization: Bearer fixture12345 Cookie=sampleCookie9 API_KEY=sampleKey9");\n//# sourceMappingURL=bundle.js.map\n';
  writeFileSync(join(root, 'bundle.js'), script);
  mkdirSync(join(root, 'src'));
  writeFileSync(join(root, 'src', 'component.js'), 'console.error("fixture");\n');
  writeFileSync(join(root, 'bundle.js.map'), JSON.stringify({
    version: 3, sources: ['src/component.js'], names: [], mappings: 'AAAA',
  }));
  const server = createServer((req, res) => {
    if (req.url === '/bundle.js') { res.setHeader('Content-Type', 'text/javascript'); res.end(script); return; }
    if (req.url === '/web/dataset/call_kw/res.partner/save') {
      res.setHeader('Content-Type', 'application/json');
      res.setHeader('Set-Cookie', 'session_id=fixtureOutgoing9');
      res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: 200, message: 'Validation failed token=fixtureRpcSecret9',
        data: { name: 'odoo.exceptions.ValidationError', debug: 'Test traceback password=fixtureDebug9' } } }));
      return;
    }
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end('<h1>Partner fixture</h1><script src="/bundle.js"></script>'
      + '<script>fetch("/web/dataset/call_kw/res.partner/save",{method:"POST",headers:{Authorization:"Bearer requestSecret123"}});</script>');
  });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const session = new AfyxBrowserSession({ chromePath: browser, allowedOrigins: [origin], sourceMapRoot: root, inspectRpc: true });
  t.after(async () => {
    try { await session.close(); } finally { server.close(); rmSync(root, { recursive: true, force: true }); }
  });
  await session.launch();
  await session.traceStart({ cpuRate: 2, latencyMs: 10, downloadBytes: 250000, uploadBytes: 250000 });
  await session.navigate(origin);
  for (let attempt = 0; attempt < 200; attempt++) {
    const ready = session.getNetworkRequests().some(
      row => row.rpcError?.name === 'odoo.exceptions.ValidationError' && Number.isFinite(row.durationMs)
    );
    if (ready) break;
    await delay(25);
  }
  const network = session.getNetworkRequests();
  assert.ok(network.some(row => row.rpcError?.name === 'odoo.exceptions.ValidationError' && Number.isFinite(row.durationMs)));
  const console = await session.consoleEvidence();
  const app = console.find(row => row.text.startsWith('Authorization'));
  assert.ok(app?.stack.some(frame => frame.sourceMapResolved && frame.source.file === 'src/component.js' && frame.source.line === 1), JSON.stringify(console));
  assert.doesNotMatch(JSON.stringify({ network, console }), /fixture12345|sampleCookie9|sampleKey9|fixtureOutgoing9|fixtureRpcSecret9|fixtureDebug9|requestSecret123/);
  rmSync(join(root, 'bundle.js.map'));
  const unresolved = await session.consoleEvidence();
  assert.ok(unresolved.some(row => row.stack?.some(frame => frame.url.endsWith('/bundle.js') && frame.sourceMapResolved === false)));
  const trace = await session.traceStop();
  assert.equal(trace.throttle.cpuRate, 2);
  assert.equal(trace.throttle.latencyMs, 10);
  assert.equal(trace.metrics.synthetic, true);
  assert.equal(trace.metrics.type, 'BOUNDED_LAB_OBSERVATION');
  assert.ok(Array.isArray(trace.slowest) && trace.resources.some(resource => resource.name.endsWith('/bundle.js')));
  assert.ok(trace.eventCount > 0);
});

test('concurrent and delayed RPC loadingFinished events preserve every redacted rpcError and reject invalid bodies', async () => {
  const session = new AfyxBrowserSession({ inspectRpc: true });
  session.send = async (method, params) => {
    if (method !== 'Network.getResponseBody') return {};
    if (params.requestId === 'rpc-1') {
      await delay(30);
      return { body: JSON.stringify({ jsonrpc: '2.0', error: { code: 200, message: 'fail token=secretA', data: { name: 'odoo.exceptions.ValidationError', debug: 'password=secretB' } } }), base64Encoded: false };
    }
    if (params.requestId === 'rpc-2') {
      await delay(10);
      return { body: JSON.stringify({ jsonrpc: '2.0', error: { code: 400, message: 'bad user', data: { name: 'odoo.exceptions.UserError' } } }), base64Encoded: false };
    }
    if (params.requestId === 'rpc-invalid') {
      return { body: 'not-json', base64Encoded: false };
    }
    throw new Error('non-rpc body should not be fetched');
  };

  session._handleMessage({ method: 'Network.requestWillBeSent', sessionId: 'p1', params: { requestId: 'asset-1', request: { url: 'http://127.0.0.1/bundle.js', method: 'GET' }, type: 'Script', timestamp: 1.0 } });
  session._handleMessage({ method: 'Network.loadingFinished', sessionId: 'p1', params: { requestId: 'asset-1', timestamp: 1.01, encodedDataLength: 50 } });
  session._handleMessage({ method: 'Network.requestWillBeSent', sessionId: 'p1', params: { requestId: 'rpc-1', request: { url: 'http://127.0.0.1/web/dataset/call_kw/a/b', method: 'POST' }, type: 'Fetch', timestamp: 1.0 } });
  session._handleMessage({ method: 'Network.requestWillBeSent', sessionId: 'p1', params: { requestId: 'rpc-2', request: { url: 'http://127.0.0.1/web/dataset/call_kw/c/d', method: 'POST' }, type: 'Fetch', timestamp: 1.0 } });
  session._handleMessage({ method: 'Network.requestWillBeSent', sessionId: 'p1', params: { requestId: 'rpc-invalid', request: { url: 'http://127.0.0.1/web/dataset/call_kw/e/f', method: 'POST' }, type: 'Fetch', timestamp: 1.0 } });
  session._handleMessage({ method: 'Network.loadingFinished', sessionId: 'p1', params: { requestId: 'rpc-1', timestamp: 1.05, encodedDataLength: 200 } });
  session._handleMessage({ method: 'Network.loadingFinished', sessionId: 'p1', params: { requestId: 'rpc-2', timestamp: 1.08, encodedDataLength: 200 } });
  session._handleMessage({ method: 'Network.loadingFinished', sessionId: 'p1', params: { requestId: 'rpc-invalid', timestamp: 1.09, encodedDataLength: 50 } });

  await Promise.all([...(session._rpcPending ?? [])]);
  const rows = session.getNetworkRequests();
  const r1 = rows.find(r => r.requestId === 'rpc-1');
  const r2 = rows.find(r => r.requestId === 'rpc-2');
  const rInvalid = rows.find(r => r.requestId === 'rpc-invalid');
  assert.equal(r1?.rpcError?.name, 'odoo.exceptions.ValidationError');
  assert.ok(Number.isFinite(r1?.durationMs));
  assert.doesNotMatch(JSON.stringify(r1), /secretA|secretB/);
  assert.equal(r2?.rpcError?.name, 'odoo.exceptions.UserError');
  assert.ok(Number.isFinite(r2?.durationMs));
  assert.equal(rInvalid?.rpcError, undefined);
});

// Credentials without digits: the shared policy leaves prose such as "Bearer authentication" alone,
// so the browser's own stricter pass must run first. No Chromium is needed.
const digitFree = ['Authorization: Bearer alphaOnlySecret', 'Authorization: Basic dXNlcjpwYXNz', 'retry with Bearer alphaOnlySecret now', 'authorization=Basic dXNlcjpwYXNz'];
const leaked = /alphaOnlySecret|dXNlcjpwYXNz/;

test('the shared policy keeps prose and removes digit-free credentials on its own', () => {
  assert.equal(redactSensitiveText('Use Bearer authentication for the gateway'), 'Use Bearer authentication for the gateway');
  assert.equal(redactSensitiveText('Basic implementation of the parser'), 'Basic implementation of the parser');
  // Header and assignment forms; a bare `Bearer word` cannot be told from prose, so the browser pass covers it.
  for (const value of digitFree.filter((item) => /authorization/i.test(item))) assert.doesNotMatch(redactSensitiveText(value), leaked, value);
});

test('console evidence redacts digit-free Bearer and Basic credentials', async () => {
  const session = new AfyxBrowserSession();
  session._page = () => 'page';
  for (const value of digitFree) session._handleMessage({ method: 'Runtime.consoleAPICalled', sessionId: 'page', params: { type: 'error', args: [{ type: 'string', value }] } });
  session._handleMessage({ method: 'Runtime.exceptionThrown', sessionId: 'page', params: { exceptionDetails: { text: 'Uncaught', exception: { description: 'Error: Authorization: Bearer alphaOnlySecret' } } } });
  const rows = await session.consoleEvidence({ limit: 8 });
  assert.equal(rows.length, digitFree.length + 1);
  assert.doesNotMatch(JSON.stringify(rows), leaked);
  assert.deepEqual(rows.slice(0, 2).map((row) => row.text), ['Authorization: [REDACTED]', 'Authorization: [REDACTED]']);
});

test('RPC failure capture redacts digit-free Bearer and Basic credentials', async () => {
  const session = new AfyxBrowserSession({ inspectRpc: true });
  const body = JSON.stringify({ error: { code: 200, message: 'Authorization: Bearer alphaOnlySecret', data: { name: 'Basic dXNlcjpwYXNz', debug: 'Traceback\nheaders Authorization: Basic dXNlcjpwYXNz' } } });
  session.send = async (method) => { assert.equal(method, 'Network.getResponseBody'); return { body, base64Encoded: false }; };
  session._handleMessage({ method: 'Network.requestWillBeSent', sessionId: 'page', params: { requestId: 'r1', timestamp: 1, request: { url: 'https://erp.example.test/web/dataset/call_kw/res.partner/save', method: 'POST' } } });
  session._handleMessage({ method: 'Network.loadingFinished', sessionId: 'page', params: { requestId: 'r1', timestamp: 2, encodedDataLength: body.length } });
  await Promise.all([...session._rpcPending]);
  const [item] = session.getNetworkRequests({ limit: 1 });
  assert.equal(item.rpcError.code, 200);
  assert.doesNotMatch(JSON.stringify(item.rpcError), leaked);
  assert.equal(item.rpcError.message, 'Authorization: [REDACTED]');
});
