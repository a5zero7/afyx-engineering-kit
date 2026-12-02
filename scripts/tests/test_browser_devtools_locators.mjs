import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import test from 'node:test';
import { AfyxBrowserSession, findChromeBinary } from '../afyx-browser-devtools.mjs';

async function fixture(t) {
  const browser = findChromeBinary();
  if (!browser) { t.skip('NOT_TESTED: Chromium browser unavailable'); return null; }
  const inner = '<button>Inside frame</button>';
  const foreign = createServer((_req, res) => res.end(inner));
  await new Promise(done => foreign.listen(0, '127.0.0.1', done));
  const other = 'http://127.0.0.1:' + foreign.address().port;
  const server = createServer((req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end(req.url === '/frame' ? inner : '<main><form><label for="account">Account number</label><input id="account"><label>Reference code<input id="ref"></label><span id="alias">Shipping city</span><input aria-labelledby="alias"><input aria-label="Invoice city"><button type="button" id="save">Save order</button><button type="button">Approve</button><button type="button">Approve</button></form><p>Delivery summary</p><div hidden>Secret hidden message</div><iframe id="same" src="/frame"></iframe><iframe id="other" src="' + other + '"></iframe></main>');
  });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const session = new AfyxBrowserSession({ chromePath: browser, allowedOrigins: [origin, other], allowEvaluation: true });
  t.after(async () => {
    try { await session.close(); } finally { server.close(); foreign.close(); }
  });
  await session.launch();
  await session.navigate(origin);
  return { session, origin };
}

test('BD-01 and BD-02: semantic locators resolve unique elements and reject ambiguity', { timeout: 60_000 }, async t => {
  const f = await fixture(t);
  if (!f) return;
  const { session } = f;
  for (const [locator, tag] of [
    [{ role: 'button', name: 'Save order' }, 'button'],
    [{ role: 'button', name: '^Save.*$', match: 'regex' }, 'button'],
    [{ label: 'Account number' }, 'input'], [{ label: 'Reference code' }, 'input'],
    [{ label: 'Shipping city' }, 'input'], [{ label: 'Invoice city' }, 'input'],
    [{ text: 'Delivery summary' }, 'p'], [{ css: '#save' }, 'button'],
  ]) assert.equal((await session.locate(locator)).tag, tag, JSON.stringify(locator));
  await assert.rejects(session.locate({ text: 'Secret hidden message' }), /ELEMENT_NOT_FOUND/);
  await assert.rejects(session.locate({ role: 'button', name: '(Save|Archive)', match: 'regex' }), /BROWSER_INVALID_LOCATOR_PATTERN/);
  const approve = { role: 'button', name: 'Approve' };
  await assert.rejects(session.locate(approve), /AMBIGUOUS_LOCATOR: 2 matches/);
  assert.equal((await session.locate({ ...approve, index: 1 })).tag, 'button');
});

test('BD-03 and BD-04: refs are scoped to a live epoch and frames require same origin', { timeout: 60_000 }, async t => {
  const f = await fixture(t);
  if (!f) return;
  const { session, origin } = f;
  const snapshot = await session.snapshot();
  const snapshotRef = snapshot.nodes.find(node => node.name === 'Save order').ref;
  assert.equal((await session.locate({ snapshotRef })).tag, 'button');
  await session.evaluate('document.getElementById("save").replaceWith(document.createElement("button"))');
  await assert.rejects(session.locate({ snapshotRef }), /STALE_SNAPSHOT_REF/);
  const frameScope = { selector: '#same' };
  const scoped = await session.locate({ role: 'button', name: 'Inside frame' }, { frameScope });
  assert.equal(scoped.tag, 'button');
  assert.equal((await session.locate({ css: 'button' }, { frameScope: { frameId: scoped.frameId } })).tag, 'button');
  await assert.rejects(session.locate({ css: 'button' }, { frameScope: { selector: '#other' } }), /FRAME_ORIGIN_DENIED|FRAME_NOT_FOUND/);
  const next = await session.snapshot({ frameScope });
  const inside = next.nodes.find(node => node.name === 'Inside frame').ref;
  await session.navigate(origin + '/frame');
  await assert.rejects(session.locate({ snapshotRef: inside }), /STALE_SNAPSHOT_REF/);
});
