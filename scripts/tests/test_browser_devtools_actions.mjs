import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, writeFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { AfyxBrowserSession, findChromeBinary } from '../afyx-browser-devtools.mjs';

const html = [
  '<style>#cover{position:fixed;inset:0;background:white;z-index:10}</style>',
  '<button hidden id="hidden">Hidden</button><button disabled id="disabled">Disabled</button>',
  '<input readonly id="read"><input id="text"><input id="date" type="date">',
  '<input id="check" type="checkbox"><input id="radio" type="radio"><input id="file" type="file">',
  '<select id="select"><option value="1">A</option><option value="2">B</option></select>',
  '<input id="search"><section id="results"></section><button id="save">Save</button><button id="dest">End</button>',
  '<div id="cover"></div><script>',
  'document.querySelector("#search").addEventListener("input",()=>setTimeout(()=>{document.querySelector("#results").innerHTML="<button id=option>Acme</button>";document.querySelector("#option").onclick=()=>{document.querySelector("#search").value="Acme"}},60));',
  'globalThis.saved=0;document.querySelector("#save").onclick=()=>saved++;',
  '</script>',
].join('');

test('BD-05 to BD-09: actionability and single-dispatch controls', { timeout: 90_000 }, async t => {
  const browser = findChromeBinary();
  if (!browser) { t.skip('NOT_TESTED: Chromium browser unavailable'); return; }
  const server = createServer((_req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end(html);
  });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const uploadRoot = mkdtempSync(join(realpathSync(tmpdir()), 'afyx-browser-action-'));
  const file = join(uploadRoot, 'fixture.txt');
  writeFileSync(file, 'fixture');
  const session = new AfyxBrowserSession({ allowedOrigins: [origin], allowEvaluation: true, chromePath: browser, uploadRoot });
  t.after(async () => {
    try { await session.close(); } finally { server.close(); rmSync(file, { force: true }); rmSync(uploadRoot, { force: true, recursive: true }); }
  });
  await session.launch();
  await session.navigate(origin);
  const quick = { timeoutMs: 90 };
  await assert.rejects(session.click('#hidden', quick), /ELEMENT_NOT_VISIBLE/);
  await assert.rejects(session.click('#disabled', quick), /ELEMENT_DISABLED/);
  await assert.rejects(session.control('text', '#read', { value: 'sample', ...quick }), /ELEMENT_NOT_EDITABLE/);
  await assert.rejects(session.click('#save', { timeoutMs: 2500 }), /ELEMENT_OBSCURED_BY_OVERLAY/);
  await session.evaluate('document.querySelector("#cover").remove()');
  await session.click('#save');
  assert.equal(await session.evaluate('saved'), 1);

  const resolve = session.locators.resolve.bind(session.locators);
  session.locators.resolve = async (...args) => {
    const selected = await resolve(...args);
    await session._eval('document.querySelector("#save").remove()');
    return selected;
  };
  await assert.rejects(session.click('#save', quick), /ELEMENT_DETACHED/);
  session.locators.resolve = resolve;
  await session.evaluate('document.body.insertAdjacentHTML("beforeend","<button id=save>Save</button>")');
  const dispatch = session._mouse;
  let count = 0;
  session._mouse = async () => { count++; throw Error('Fixture transport disconnected after dispatch'); };
  await assert.rejects(session.click('#save'), /UNCERTAIN_MUTATION_OUTCOME/);
  assert.equal(count, 1);
  session._mouse = dispatch;

  await session.control('text', '#text', { value: 'Partner' });
  await session.control('select', '#select', { value: '2' });
  await session.control('check', '#check');
  assert.equal(await session.evaluate('document.querySelector("#check").checked'), true);
  await session.control('uncheck', '#check');
  await session.control('check', '#radio');
  await session.control('date', '#date', { value: '2026-12-02' });
  await session.control('autocomplete', '#search', { value: 'Ac', optionLocator: { text: 'Acme' } });
  await session.control('upload', '#file', { path: file });
  await session.control('press', '#text', { key: 'Control+A' });
  assert.equal((await session.drag('#save', '#dest')).dragged, true);
  assert.deepEqual(await session.evaluate('["text","select","date","search","file"].map(id=>{const e=document.getElementById(id);return e.files?e.files[0].name:e.value})'),
    ['Partner', '2', '2026-12-02', 'Acme', 'fixture.txt']);
  assert.equal(await session.evaluate('document.querySelector("#radio").checked && !document.querySelector("#check").checked'), true);
  await session.navigate(origin + '/page');
  assert.equal((await session.history('back')).url, origin + '/');
  for (let i = 0; i < 50 && (await session.inspectPage()).url !== origin + '/'; i++) await new Promise(done => setTimeout(done, 20));
  assert.equal((await session.history('forward')).url, origin + '/page');
  for (let i = 0; i < 50 && (await session.inspectPage()).url !== origin + '/page'; i++) await new Promise(done => setTimeout(done, 20));
  assert.equal((await session.history('reload')).url, origin + '/page');
});
