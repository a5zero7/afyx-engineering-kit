import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { AfyxBrowserSession, findChromeBinary } from '../afyx-browser-devtools.mjs';

const client = [
  'const form = document.querySelector("form");',
  'const selection = document.querySelector("#selection");',
  'document.querySelector("#open").onclick = () => document.querySelector("#modal").showModal();',
  'document.querySelector("#dismiss").onclick = () => document.querySelector("#modal").close();',
  'document.querySelector("#typed").oninput = () => setTimeout(() => {',
  '  const option = document.createElement("button"); option.type = "button"; option.setAttribute("role","option"); option.textContent = "Acme";',
  '  option.onclick = () => { selection.textContent = "Acme"; document.querySelector("#choices").replaceChildren(); };',
  '  document.querySelector("#choices").replaceChildren(option);',
  '}, 50);',
  'form.onsubmit = async event => { event.preventDefault();',
  ' const partner = selection.textContent;',
  ' const reply = await fetch("/web/dataset/call_kw/res.partner/write", {method:"POST",body:JSON.stringify({jsonrpc:"2.0",params:{partner}})}).then(r=>r.json());',
  ' const status = document.createElement("p"); status.id = "status"; status.textContent = reply.error ? "Invalid partner" : "Saved";',
  ' document.querySelector("#status").replaceWith(status);',
  ' if (reply.error) console.error("Fixture validation");',
  '};',
  '//# sourceMappingURL=client.js.map',
].join('\n');

test('BD-26 to BD-28: local Odoo protocol UI and owned browser lifecycle', { timeout: 90_000 }, async t => {
  const binary = findChromeBinary();
  if (!binary) { t.skip('NOT_TESTED: no native Chromium executable on ' + process.platform); return; }
  const root = mkdtempSync(join(tmpdir(), 'afyx-browser-odoo-'));
  const exports = join(root, 'exports');
  mkdirSync(exports);
  writeFileSync(join(root, 'client.js'), client);
  writeFileSync(join(root, 'component.js'), '/* fixture component */\n');
  writeFileSync(join(root, 'client.js.map'), JSON.stringify({ version: 3, sources: ['component.js'], names: [], mappings: Array(client.split('\n').length).fill('AAAA').join(';') }));
  writeFileSync(join(root, 'partner.py'), 'class Partner(models.Model):\n    _inherit = "res.partner"\n    def write(self, values):\n        return True\n');
  let saved = 0, attempts = 0;
  const server = createServer(async (req, res) => {
    if (req.url === '/client.js') { res.setHeader('Content-Type', 'text/javascript'); res.end(client); return; }
    if (req.url === '/web/dataset/call_kw/res.partner/write') {
      attempts++;
      let body = '';
      for await (const chunk of req) body += chunk;
      const ok = JSON.parse(body).params.partner === 'Acme';
      if (ok) saved++;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ jsonrpc: '2.0', ...(ok ? { result: true } : { error: { code: 200,
        message: 'Partner required', data: { name: 'odoo.exceptions.ValidationError' } } }) }));
      return;
    }
    if (req.url === '/report.csv' || req.url === '/report.pdf') {
      res.setHeader('Content-Disposition', 'attachment; filename=' + req.url.slice(1));
      res.setHeader('Content-Type', 'application/octet-stream');
      res.end(req.url.endsWith('csv') ? 'partner,status\nAcme,Saved\n' : '%PDF-1.4\n%%EOF\n');
      return;
    }
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end('<form><label for="typed">Partner</label><input id="typed"><div id="choices" role="listbox"></div><span id="selection"></span>'
      + '<button id="save" type="submit">Save</button><button id="open" type="button">Open dialog</button></form>'
      + '<dialog id="modal"><button id="dismiss">Dismiss</button></dialog><p id="status"></p>'
      + '<a id="csv" href="/report.csv">CSV</a><a id="pdf" href="/report.pdf">PDF</a><script src="/client.js"></script>');
  });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const session = new AfyxBrowserSession({ chromePath: binary, allowedOrigins: [origin], inspectRpc: true,
    sourceMapRoot: root, exportRoot: exports, allowDownloads: true });
  t.after(async () => {
    try { await session.close(); } finally { server.close(); rmSync(root, { recursive: true, force: true }); }
  });
  const runtime = await session.launch();
  const profile = session.userDataDir;
  await session.navigate(origin);
  await session.click('#open');
  await assert.rejects(session.click('#save', { timeoutMs: 100 }), /ELEMENT_OBSCURED_BY_OVERLAY/);
  await session.click('#dismiss');
  await session.click('#save');
  assert.equal((await session.assert({ action: 'assertText', locator: '#status', expected: 'Invalid partner' })).status, 'PASS');
  assert.equal((await session.assert({ action: 'assertNoFailedRpc', timeoutMs: 100 })).status, 'FAIL');
  const proof = await session.correlate();
  assert.equal(proof.confidence, 'VERIFIED');
  assert.ok(proof.frontend.some(row => row.file === 'component.js'));
  assert.deepEqual(proof.backend.map(({ model, method, file, line }) => [model, method, file, line]), [['res.partner','write','partner.py',3]]);
  await session.control('autocomplete', { label: 'Partner' }, { value: 'Ac', optionLocator: { role: 'option', name: 'Acme' } });
  const mouse = session._mouse.bind(session);
  let releaseCount = 0;
  session._mouse = async params => {
    await mouse(params);
    if (params.type === 'mouseReleased') { releaseCount++; throw Error('Fixture acknowledgement lost'); }
  };
  await assert.rejects(session.click('#save'), /UNCERTAIN_MUTATION_OUTCOME/);
  session._mouse = mouse;
  assert.equal(releaseCount, 1);
  assert.equal((await session.assert({ action: 'assertText', locator: '#status', expected: 'Saved' })).status, 'PASS');
  assert.equal(attempts, 2);
  assert.equal(saved, 1);
  for (const kind of ['csv','pdf']) assert.equal((await session.download({ kind, path: 'result.' + kind, locator: '#' + kind })).kind, kind);
  assert.deepEqual(await session.close(), { closed: true, processExited: true, profileRemoved: true });
  assert.equal(existsSync(profile), false);
  t.diagnostic(JSON.stringify({ platform: process.platform, browser: runtime.browser, attempts, saved, profileRemoved: true }));
});
