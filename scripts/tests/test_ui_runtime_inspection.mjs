import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import test from 'node:test';
import { AfyxBrowserSession, findChromeBinary } from '../afyx-browser-devtools.mjs';

const CANARY = 'CANARY-p4ssw0rd-9931';
const page = (head, body) => `<!doctype html><html lang="en"><head><title>t</title><meta name="viewport" content="width=device-width"><style>
body{margin:8px;font:16px sans-serif;background:#fff;color:#111}button,input{min-width:60px;min-height:30px}${head}</style></head><body>${body}</body></html>`;
const PAGES = {
  '/good': page('', `<main><h1>Orders</h1><label>Name <input name="n" value="${CANARY}"></label>
    <label>Password <input type="password" value="${CANARY}"></label><button id="save">Save</button> <a href="/good">Orders list</a></main>`),
  '/bad': page(`#faint{color:#999}#img{background:linear-gradient(#000,#fff)}.tiny{min-width:0;min-height:0;width:12px;height:12px;padding:0;border:0}
    #cover{position:absolute;left:0;top:300px;width:200px;height:60px;background:#eee}#under{position:absolute;left:10px;top:310px}
    #wide{width:1800px;height:5px}#clip{width:40px;overflow:hidden;white-space:nowrap}#ghost:focus{outline:none}`, `
    <button id="icon"><svg width="10" height="10"></svg></button><input id="ph" placeholder="Email" value="${CANARY}">
    <p id="faint">Faint copy</p><p id="img">Over gradient</p>
    <button class="tiny" id="t1" aria-label="a"></button><button class="tiny" id="t2" aria-label="b"></button>
    <button id="under">Under</button><div id="cover"></div><div id="wide"></div><p id="clip">Clipped text is long</p><button id="ghost">Ghost</button>
    <div id="secret" data-testid="token=${CANARY}">x</div>`),
  '/trap': page('', `<button id="a">A</button><input id="b" aria-label="b" onkeydown="if(event.key==='Tab'){event.preventDefault()}"><button id="c">C</button>`),
  '/reflow': page('#w{min-width:700px;height:20px;background:#ddd}', '<div id="w">Wide card</div>'),
  '/scroller': page('#list{margin-top:80px;height:120px;overflow:auto}#list button{display:block;height:40px}#over{position:absolute;left:8px;top:150px;width:200px;height:40px;background:#eee}',
    `<div id="list">${Array.from({ length: 12 }, (_, i) => `<button id="r${i}">Row ${i}</button>`).join('')}</div><div id="over"></div><script>document.getElementById('list').scrollTop=80</script>`),
  '/hostile': page('', `<button>Ok</button><script>window.__calls=0;Element.prototype.getBoundingClientRect=function(){window.__calls++;return {x:0,y:0,width:999,height:999,right:0,bottom:0}};
    document.title='x';</script>`),
  '/empty': '<!doctype html><title>e</title>',
};

test('runtime UI inspection on real pages', { timeout: 90_000 }, async (t) => {
  const chromePath = findChromeBinary();
  if (!chromePath) { t.skip('NOT TESTED: compatible Chrome unavailable'); return; }
  const server = createServer((request, response) => { response.setHeader('content-type', 'text/html'); response.end(PAGES[request.url] ?? ''); });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const session = new AfyxBrowserSession({ chromePath, allowedOrigins: [origin], allowEvaluation: true });
  const codes = (check) => check.issues.map((issue) => `${issue.code}:${issue.element?.id ?? issue.causes?.map((cause) => cause.id).join() ?? ''}`).sort();
  try {
    await session.launch();

    await t.test('a sound page passes every requested check and leaks no value', async () => {
      await session.navigate(`${origin}/good`);
      const report = await session.inspectUi({ checks: ['names', 'contrast', 'targets', 'actionability', 'overflow', 'keyboard', 'responsive', 'performance'] });
      for (const name of ['names', 'contrast', 'targets', 'actionability', 'overflow', 'keyboard', 'responsive']) assert.equal(report.checks[name].status, 'PASS', `${name} ${JSON.stringify(report.checks[name])}`);
      assert.equal(report.status, 'PASS');
      assert.equal(report.checks.performance.status, 'MEASURED');
      assert.ok(report.checks.performance.metrics.loadMs > 0);
      assert.equal(report.checks.keyboard.tested, 4);
      assert.equal(report.wcagConformance, 'NOT_CLAIMED');
      assert.ok(!JSON.stringify(report).includes('CANARY'));
    });

    await t.test('defects are located and unmeasurable contrast stays unresolved', async () => {
      await session.navigate(`${origin}/bad`);
      const report = await session.inspectUi({ checks: ['names', 'contrast', 'targets', 'actionability', 'overflow', 'keyboard'] });
      assert.deepEqual(codes(report.checks.names), ['NAME_FROM_PLACEHOLDER:ph', 'NAME_MISSING:icon']);
      assert.deepEqual(codes(report.checks.contrast), ['CONTRAST_LOW:faint']);
      assert.equal(report.checks.contrast.issues[0].ratio, 2.84);
      assert.equal(report.checks.contrast.unresolvedReasons.BACKGROUND_IMAGE, 1);
      assert.deepEqual(codes(report.checks.targets), ['TARGET_TOO_SMALL:t1', 'TARGET_TOO_SMALL:t2']);
      assert.deepEqual(codes(report.checks.actionability), ['TARGET_OBSCURED:under']);
      assert.deepEqual(codes(report.checks.overflow), ['HORIZONTAL_OVERFLOW:wide', 'TEXT_CLIPPED:clip']);
      assert.deepEqual(codes(report.checks.keyboard), ['FOCUS_NOT_VISIBLE:ghost']);
      assert.equal(report.checks.responsive.reason, 'NOT_REQUESTED');
      assert.equal(report.status, 'FAIL');
      assert.ok(!JSON.stringify(report).includes('CANARY'));
    });

    await t.test('keyboard trap, reflow, and restoration of viewport and focus', async () => {
      await session.navigate(`${origin}/trap`);
      const trap = (await session.inspectUi({ checks: ['keyboard'] })).checks.keyboard;
      assert.deepEqual(codes(trap), ['FOCUS_TRAP:b', 'FOCUS_UNREACHABLE:c']);
      await session.navigate(`${origin}/reflow`);
      await session.emulate({ width: 900, height: 700 });
      const reflow = (await session.inspectUi({ checks: ['responsive'] })).checks.responsive;
      assert.deepEqual(codes(reflow), ['REFLOW_REQUIRED:w']);
      assert.equal(await session.evaluate('innerWidth'), 900);
      assert.equal(await session.evaluate('typeof globalThis.__afyxUi'), 'undefined');
    });

    await t.test('a row scrolled out of its container is out of view, a covered row is still obscured', async () => {
      await session.navigate(`${origin}/scroller`);
      const check = (await session.inspectUi({ checks: ['actionability'] })).checks.actionability;
      assert.deepEqual(codes(check), ['TARGET_OBSCURED:r4']);
      assert.ok(check.outsideViewport >= 8);
    });

    await t.test('page scripts cannot observe or falsify the measurement', async () => {
      await session.navigate(`${origin}/hostile`);
      const report = await session.inspectUi();
      assert.equal(report.checks.names.status, 'PASS');
      assert.equal(await session.evaluate('window.__calls'), 0);
    });

    await t.test('limits, cancellation, and deadlines fail truthfully', async () => {
      await session.navigate(`${origin}/good`);
      const limited = await session.inspectUi({ limit: 1 });
      assert.equal(limited.checks.names.status, 'UNRESOLVED');
      assert.equal(limited.checks.names.incomplete, 'CONTROL_LIMIT');
      assert.equal(limited.status, 'INCOMPLETE');
      await assert.rejects(session.inspectUi({ signal: AbortSignal.abort() }), /INSPECTION_ABORTED/);
      await assert.rejects(session.inspectUi({ checks: ['wcag'] }), /INVALID_UI_CHECK/);
      await assert.rejects(session.inspectUi({ limit: 9999 }), /INVALID_LIMIT/);
      await assert.rejects(session.inspectUi({ viewports: [{ width: 10 }] }), /INVALID_LIMIT/);
      assert.equal((await session.inspectUi({ checks: ['names'] })).status, 'PASS', 'the session stays usable');
      await session.navigate(`${origin}/empty`);
      assert.equal((await session.inspectUi()).coverage.controls, 0);
    });
  } finally {
    await session.close();
    await new Promise((done) => server.close(done));
  }
});
