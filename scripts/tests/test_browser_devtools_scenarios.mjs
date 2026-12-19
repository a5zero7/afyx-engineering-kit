import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import test from 'node:test';
import { AfyxBrowserSession, findChromeBinary } from '../afyx-browser-devtools.mjs';

test('BD-10 and BD-11: scenario receipts are deterministic and failures stop later dispatch', { timeout: 60_000 }, async t => {
  const browser = findChromeBinary();
  if (!browser) { t.skip('NOT_TESTED: Chromium browser unavailable'); return; }
  const server = createServer((_req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end('<input id="name"><button id="save" title="Save locally">Save</button><span id="status" hidden></span>'
      + '<script>document.querySelector("#save").onclick=()=>{const status=document.querySelector("#status");status.hidden=false;status.textContent="Saved"}</script>');
  });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const session = new AfyxBrowserSession({ chromePath: browser, allowedOrigins: [origin] });
  t.after(async () => { try { await session.close(); } finally { server.close(); } });
  await session.launch();
  const steps = [
    { action: 'navigate', url: origin },
    { action: 'assertUrl', expected: origin + '/' },
    { action: 'assertHidden', locator: '#status' },
    { action: 'control', kind: 'text', locator: '#name', value: 'Fixture' },
    { action: 'assertValue', locator: '#name', expected: 'Fixture' },
    { action: 'assertAttribute', locator: '#save', attribute: 'title', expected: 'Save locally' },
    { action: 'assertCount', locator: { role: 'button' }, expected: 1 },
    { action: 'click', locator: { role: 'button', name: 'Save' } },
    { action: 'assertText', locator: '#status', expected: 'Saved' },
    { action: 'assertVisible', locator: '#status' },
    { action: 'assertNoConsoleErrors' },
    { action: 'assertNoFailedRpc' },
  ];
  const passed = await session.runScenario({ steps });
  assert.equal(passed.status, 'PASS', `Scenario failed steps: ${JSON.stringify(passed.steps.filter(step => step.status !== 'PASS'))}`);
  assert.ok(passed.steps.every(step => step.status === 'PASS'), `Non-PASS steps: ${JSON.stringify(passed.steps.filter(step => step.status !== 'PASS'))}`);
  assert.equal(passed.json.steps.length, steps.length);
  assert.match(passed.markdown, /\| 9 \| assertText \| PASS \|/);
  assert.deepEqual(await session.runScenario({ steps }), passed);

  const failed = await session.runScenario({ steps: [
    { action: 'assertText', locator: '#status', expected: 'Draft', timeoutMs: 50 },
    { action: 'navigate', url: origin + '/should-not-open' },
  ] });
  assert.deepEqual(failed.json, { status: 'FAIL', steps: [
    { step: 1, action: 'assertText', status: 'FAIL', diff: { expected: 'Draft', actual: 'Saved' } },
    { step: 2, action: 'navigate', status: 'NOT_TESTED' },
  ] });
  assert.match(failed.markdown, /\| "Draft" \| "Saved" \|/);
  assert.equal((await session.inspectPage()).url, origin + '/');
});
