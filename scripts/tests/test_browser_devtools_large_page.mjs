// Copyright (c) 2026 Afyx
// Text and label locators must work on realistic pages with thousands of nodes,
// and the isolated-world prefilter must never drop a match the host would accept.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { hostname, tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { AfyxBrowserSession, collectStaleProfiles, findChromeBinary } from '../afyx-browser-devtools.mjs';

test('CLI rejects session budgets outside the operator range', () => {
  const cli = fileURLToPath(new URL('../afyx-browser-devtools.mjs', import.meta.url));
  for (const value of ['5', '299999', '1800001']) {
    const result = spawnSync(process.execPath, [cli, '--inspect', 'about:blank', '--session-timeout-ms', value],
      { timeout: 5000, encoding: 'utf8' });
    assert.equal(result.status, 2, result.stderr);
    assert.match(result.stderr, /must be an integer from 300000 through 1800000/);
  }
});

test('trace export rejects alternate stream and traversal paths', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'afyx-trace-path-fixture-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const session = new AfyxBrowserSession({ exportRoot: root });
  session.trace = { active: false, events: [], truncated: false };
  for (const path of [root + '/trace.json:stream', root + '/../trace.json']) {
    await assert.rejects(session.exportTrace(path), /PATH_TRAVERSAL_DENIED/);
  }
});

test('scenario validation rejects sensitive attribute reads before browser dispatch', async () => {
  const session = new AfyxBrowserSession();
  for (const attribute of ['csrf', 'nonce', 'content']) {
    const steps = [{ action: 'assertAttribute', locator: { css: 'meta' }, attribute, expected: 'fixture' }];
    await assert.rejects(session.runScenario({ steps }), /BROWSER_INVALID_ASSERTION_ATTRIBUTE/);
  }
});

test('browser discovery covers alternate channels without host path dependencies', () => {
  const prefix = join(tmpdir(), 'afyx-browser-discovery');
  for (const [platform, env, candidate] of [
    ['win32', { LOCALAPPDATA: prefix }, join(prefix, 'Google', 'Chrome SxS', 'Application', 'chrome.exe')],
    ['win32', { PROGRAMFILES: prefix }, join(prefix, 'Microsoft', 'Edge Beta', 'Application', 'msedge.exe')],
    ['win32', { PROGRAMFILES: prefix }, join(prefix, 'Microsoft', 'Edge Dev', 'Application', 'msedge.exe')],
    ['darwin', { HOME: prefix }, join(prefix, 'Applications', 'Google Chrome.app', 'Contents', 'MacOS', 'Google Chrome')],
    ['linux', {}, '/opt/google/chrome/chrome'],
    ['linux', {}, '/usr/bin/microsoft-edge'],
  ]) {
    assert.equal(findChromeBinary(platform, env, path => path === candidate), candidate);
  }
});

test('stale profile sweep counts matching profile directories only', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'afyx-stale-profile-fixture-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (let index = 0; index < 300; index++) mkdirSync(join(root, '000-unrelated-' + index));
  const profile = join(root, 'afyx-browser-session-Ab1234');
  mkdirSync(profile);
  const stat = lstatSync(profile);
  writeFileSync(join(profile, '.afyx-browser-owner.json'), JSON.stringify({
    schema: 'afyx-browser-profile/v1', host: hostname(), name: basename(profile),
    inode: stat.ino, createdAt: stat.birthtimeMs, hostPid: 123, browserPid: 124,
  }));
  t.mock.method(Date, 'now', () => stat.birthtimeMs + 11 * 60 * 1000);
  const probe = t.mock.method(process, 'kill', (pid, signal) => {
    assert.ok([123, 124].includes(pid));
    assert.equal(signal, 0);
    throw Object.assign(new Error('fixture process exited'), { code: 'ESRCH' });
  });
  collectStaleProfiles(root);
  assert.equal(probe.mock.callCount(), 2);
  assert.equal(existsSync(profile), false);
  assert.equal(existsSync(join(root, '000-unrelated-299')), true);
});

test('stale profile sweep keeps a profile it cannot prove is its own and abandoned (AFYX-428)', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'afyx-stale-profile-keep-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const make = (name, receipt) => {
    const profile = join(root, name);
    mkdirSync(profile);
    const stat = lstatSync(profile);
    if (receipt) writeFileSync(join(profile, '.afyx-browser-owner.json'), JSON.stringify({ schema: 'afyx-browser-profile/v1',
      host: hostname(), name: basename(profile), inode: stat.ino, createdAt: stat.birthtimeMs, hostPid: 123, browserPid: 124, ...receipt }));
    return { profile, born: stat.birthtimeMs };
  };
  const abandoned = make('afyx-browser-session-Aa0001', {});
  const kept = [
    make('afyx-browser-session-Aa0002'), // no ownership marker
    make('afyx-browser-session-Aa0003', { hostPid: 777 }), // host process still alive
    make('afyx-browser-session-Aa0004', { browserPid: 777 }), // browser process still alive
    make('afyx-browser-session-Aa0005', { host: hostname() + '-other' }), // another machine
    make('afyx-browser-session-Aa0006', { name: 'afyx-browser-session-Zz9999' }), // marker copied from another profile
  ];
  const born = Math.max(abandoned.born, ...kept.map((item) => item.born));
  t.mock.method(process, 'kill', (pid, signal) => {
    assert.equal(signal, 0);
    if (pid === 777) return true;
    throw Object.assign(new Error('fixture process exited'), { code: 'ESRCH' });
  });
  const clock = t.mock.method(Date, 'now', () => born + 60 * 1000);
  collectStaleProfiles(root);
  for (const item of [abandoned, ...kept]) assert.equal(existsSync(item.profile), true, 'too young: ' + item.profile);
  clock.mock.mockImplementation(() => born + 11 * 60 * 1000);
  collectStaleProfiles(root);
  assert.equal(existsSync(abandoned.profile), false, 'the abandoned own profile is the control and must go');
  for (const item of kept) assert.equal(existsSync(item.profile), true, item.profile);
});

test('text and label locators resolve on a page with thousands of nodes', { timeout: 60_000 }, async (t) => {
  const browser = findChromeBinary();
  if (!browser) { t.skip('NOT_TESTED: Chromium browser unavailable'); return; }
  const filler = Array.from({ length: 3000 }, (_, i) => `<div class="row"><span>Line ${i}</span></div>`).join('');
  const page = '<main>' + filler
    + '<form><label for="email">Customer email</label><input id="email"></form>'
    + '<p style="text-transform:uppercase">approve this order</p>'
    + '<section><h2>Save</h2><button type="button">save draft</button></section>'
    + '<div><span>Totals</span> <span>ready</span></div>'
    + '</main>';
  const server = createServer((request, response) => {
    response.setHeader('Content-Type', 'text/html; charset=utf-8');
    response.end(page);
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const session = new AfyxBrowserSession({ chromePath: browser, allowedOrigins: [origin] });
  t.after(async () => { try { await session.close(); } finally { server.close(); } });
  await session.launch();
  await session.navigate(origin);

  // Previously refused outright with BROWSER_LOCATOR_CANDIDATE_LIMIT on any large page.
  assert.equal((await session.locate({ label: 'Customer email' })).tag, 'input');
  assert.equal((await session.locate({ text: 'Line 2999' })).tag, 'span');
  // innerText applies text-transform; the prefilter must still let it through.
  assert.equal((await session.locate({ text: 'APPROVE THIS ORDER', match: 'exact' })).tag, 'p');
  // A case-sensitive host match on the parent must not be lost because a child
  // contains the same letters in a different case.
  assert.equal((await session.locate({ text: 'Save', match: 'exact' })).tag, 'h2');
  // Text split across inline elements still matches its owning element.
  assert.equal((await session.locate({ text: 'Totals ready' })).tag, 'div');
  await assert.rejects(session.locate({ text: 'No such text anywhere' }), /ELEMENT_NOT_FOUND/);
});

test('capture masking reaches open shadow roots and same-origin iframes, then restores them', { timeout: 60_000 }, async (t) => {
  const browser = findChromeBinary();
  if (!browser) { t.skip('NOT_TESTED: Chromium browser unavailable'); return; }
  const server = createServer((request, response) => {
    response.setHeader('Content-Type', 'text/html; charset=utf-8');
    if (request.url === '/frame') { response.end('<input id="framed" value="frame-secret">'); return; }
    response.end('<input id="plain" value="plain-secret" style="visibility:visible">'
      + '<div id="host"></div><iframe id="same" src="/frame"></iframe>'
      + '<script>document.getElementById("host").attachShadow({ mode: "open" }).innerHTML = \'<input id="shadowed" value="shadow-secret">\';</script>');
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const session = new AfyxBrowserSession({ chromePath: browser, allowedOrigins: [origin], allowEvaluation: true });
  t.after(async () => { try { await session.close(); } finally { server.close(); } });
  await session.launch();
  await session.navigate(origin);
  await session.waitFor('#same');
  await new Promise((done) => setTimeout(done, 300));
  const state = () => session._eval(`({
    plain: getComputedStyle(document.getElementById('plain')).visibility,
    shadowed: getComputedStyle(document.getElementById('host').shadowRoot.getElementById('shadowed')).visibility,
    framed: getComputedStyle(document.getElementById('same').contentDocument.getElementById('framed')).visibility,
    plainInline: document.getElementById('plain').style.getPropertyValue('visibility') })`);
  await session._hideEditableEverywhere('mask-test');
  assert.deepEqual(await state(), { plain: 'hidden', shadowed: 'hidden', framed: 'hidden', plainInline: 'hidden' });
  await session._restoreEditableEverywhere('mask-test');
  // The original inline style is restored exactly, not just removed.
  assert.deepEqual(await state(), { plain: 'visible', shadowed: 'visible', framed: 'visible', plainInline: 'visible' });
  assert.ok((await session.takeScreenshot()).length > 0);
});

test('F-01/F-08: capture masking covers closed shadow roots even when Element.prototype.matches is overridden', { timeout: 60_000 }, async (t) => {
  const browser = findChromeBinary();
  if (!browser) { t.skip('NOT_TESTED: Chromium browser unavailable'); return; }
  const server = createServer((request, response) => {
    response.setHeader('Content-Type', 'text/html; charset=utf-8');
    response.end('<input id="plain" value="plain-secret" style="visibility:visible">'
      + '<div id="closedHost"></div>'
      + '<script>'
      + 'const closedRoot = document.getElementById("closedHost").attachShadow({ mode: "closed" });'
      + 'closedRoot.innerHTML = \'<input id="closedInput" value="closed-secret" style="visibility:visible">\';'
      + 'window.__checkClosed = () => getComputedStyle(closedRoot.getElementById("closedInput")).visibility;'
      + 'Element.prototype.matches = () => false;'
      + '</script>');
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const session = new AfyxBrowserSession({ chromePath: browser, allowedOrigins: [origin], allowEvaluation: true });
  t.after(async () => { try { await session.close(); } finally { server.close(); } });
  await session.launch();
  await session.navigate(origin);
  const state = () => session._eval('({ plain: getComputedStyle(document.getElementById("plain")).visibility, closed: window.__checkClosed() })');
  assert.deepEqual(await state(), { plain: 'visible', closed: 'visible' });
  await session._hideEditableEverywhere('closed-mask');
  assert.deepEqual(await state(), { plain: 'hidden', closed: 'hidden' });
  await session._restoreEditableEverywhere('closed-mask');
  assert.deepEqual(await state(), { plain: 'visible', closed: 'visible' });
});

test('F-01/F-08: 60,000-node page masks cleanly without BROWSER_MASK_FAILED', { timeout: 60_000 }, async (t) => {
  const browser = findChromeBinary();
  if (!browser) { t.skip('NOT_TESTED: Chromium browser unavailable'); return; }
  const filler = Array.from({ length: 30_000 }, (_, i) => `<div><span>N${i}</span></div>`).join('');
  const page = '<main>' + filler + '<input id="tail" value="secret-tail" style="visibility:visible"></main>';
  const server = createServer((request, response) => {
    response.setHeader('Content-Type', 'text/html; charset=utf-8');
    response.end(page);
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const session = new AfyxBrowserSession({ chromePath: browser, allowedOrigins: [origin], allowEvaluation: true });
  t.after(async () => { try { await session.close(); } finally { server.close(); } });
  await session.launch();
  await session.navigate(origin);
  await session._hideEditableEverywhere('large-mask');
  assert.equal(await session._eval('getComputedStyle(document.getElementById("tail")).visibility'), 'hidden');
  await session._restoreEditableEverywhere('large-mask');
  assert.equal(await session._eval('getComputedStyle(document.getElementById("tail")).visibility'), 'visible');
});

test('F-02/OPT-02: 50,000-node page resolves text and label locators under 2000ms and maps timeout to BROWSER_LOCATOR_TIMEOUT', { timeout: 60_000 }, async (t) => {
  const browser = findChromeBinary();
  if (!browser) { t.skip('NOT_TESTED: Chromium browser unavailable'); return; }
  const filler = Array.from({ length: 25_000 }, (_, i) => `<div><span>Row ${i}</span></div>`).join('');
  const page = '<main>' + filler
    + '<form><label for="targetEmail">Billing email</label><input id="targetEmail"></form>'
    + '<p>Final invoice total</p>'
    + '</main>';
  const server = createServer((request, response) => {
    response.setHeader('Content-Type', 'text/html; charset=utf-8');
    response.end(page);
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const session = new AfyxBrowserSession({ chromePath: browser, allowedOrigins: [origin] });
  t.after(async () => { try { await session.close(); } finally { server.close(); } });
  await session.launch();
  await session.navigate(origin);

  const pushedNodeLists = [];
  const handleMessage = session._handleMessage.bind(session);
  session._handleMessage = (message) => {
    if (message.method === 'DOM.setChildNodes') pushedNodeLists.push(message.params?.nodes?.length ?? 0);
    return handleMessage(message);
  };

  const t0 = performance.now();
  assert.equal((await session.locate({ text: 'Final invoice total' })).tag, 'p');
  const textMs = performance.now() - t0;
  assert.equal((await session.locate({ label: 'Billing email' })).tag, 'input');
  const elapsedMs = performance.now() - t0;
  t.diagnostic(`text locator ${textMs.toFixed(1)}ms, label locator ${(elapsedMs - textMs).toFixed(1)}ms`);
  assert.ok(elapsedMs < 2000, `Expected < 2000ms on 50k-node page, got ${elapsedMs.toFixed(1)}ms`);
  // Resolving a match must not copy the 25,000 sibling rows to the client.
  assert.deepEqual(pushedNodeLists, []);

  // Verify Runtime.evaluate timeout maps distinctly to BROWSER_LOCATOR_TIMEOUT.
  const origSend = session.send.bind(session);
  session.send = async (method, params, sessionId, options) => {
    if (method === 'Runtime.evaluate' && params?.expression?.includes('prefilterElements')) {
      return { exceptionDetails: { text: 'Uncaught', exception: { description: 'Execution was terminated' } } };
    }
    return origSend(method, params, sessionId, options);
  };
  await assert.rejects(session.locate({ text: 'Final invoice total' }), /BROWSER_LOCATOR_TIMEOUT/);
});

test('AFYX-398: 600-input masking uses <= 10 agent commands and restore failure throws BROWSER_MASK_FAILED', { timeout: 60_000 }, async (t) => {
  const browser = findChromeBinary();
  if (!browser) { t.skip('NOT_TESTED: Chromium browser unavailable'); return; }
  const inputs = Array.from({ length: 600 }, (_, i) => `<input id="in-${i}" value="secret-${i}">`).join('');
  const server = createServer((request, response) => {
    response.setHeader('Content-Type', 'text/html; charset=utf-8');
    response.end('<form>' + inputs + '</form>');
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const session = new AfyxBrowserSession({ chromePath: browser, allowedOrigins: [origin], allowEvaluation: true });
  t.after(async () => { try { await session.close(); } finally { server.close(); } });
  await session.launch();
  await session.navigate(origin);
  const beforeCommands = session.commandCount;
  const screenshot = await session.takeScreenshot();
  assert.ok(screenshot.length > 0);
  const deltaCommands = session.commandCount - beforeCommands;
  assert.ok(deltaCommands <= 10, `Expected <= 10 agent commands for 600 inputs, got ${deltaCommands}`);
  assert.equal(await session._eval('getComputedStyle(document.getElementById("in-599")).visibility'), 'visible');

  // Verify restore failure fails closed with BROWSER_MASK_FAILED.
  await session._hideEditableEverywhere('restore-fail');
  const origSend = session.send.bind(session);
  session.send = async (method, params, sessionId, options) => {
    if (method === 'Runtime.callFunctionOn' && params?.functionDeclaration?.includes('restoreEditableNode')) {
      return { exceptionDetails: { text: 'Injected restore failure' } };
    }
    return origSend(method, params, sessionId, options);
  };
  await assert.rejects(session._restoreEditableEverywhere('restore-fail'), /BROWSER_MASK_FAILED/);
});

test('AFYX-398: stage-1 prefilter superset matches split spans/anchors and reports >=2 matches when truncated', { timeout: 60_000 }, async (t) => {
  const browser = findChromeBinary();
  if (!browser) { t.skip('NOT_TESTED: Chromium browser unavailable'); return; }
  const server = createServer((request, response) => {
    response.setHeader('Content-Type', 'text/html; charset=utf-8');
    response.end('<main>'
      + '<div id="split"><span>Hello</span> <span>World</span></div>'
      + '<div id="tight"><span>Alpha</span><span>Beta</span></div>'
      + '<button class="dup">Save item</button><button class="dup">Save item</button><button class="dup">Save item</button>'
      + '</main>');
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const session = new AfyxBrowserSession({ chromePath: browser, allowedOrigins: [origin] });
  t.after(async () => { try { await session.close(); } finally { server.close(); } });
  await session.launch();
  await session.navigate(origin);
  assert.equal((await session.locate({ text: 'Hello World', match: 'exact' })).tag, 'div');
  assert.equal((await session.locate({ text: '^Hello World$', match: 'regex' })).tag, 'div');
  await assert.rejects(session.locate({ text: 'Save item' }), /AMBIGUOUS_LOCATOR: >=2 matches/);
});
