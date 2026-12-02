import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import test from 'node:test';
import { AfyxBrowserSession, findChromeBinary } from '../afyx-browser-devtools.mjs';

test('BD-22 and BD-23: standalone snapshots and measured compact/delta output', { timeout: 60_000 }, async t => {
  const browser = findChromeBinary();
  if (!browser) { t.skip('NOT_TESTED: Chromium browser unavailable'); return; }
  const fixture = '<main>' + Array.from({length: 36}, (_, i) => '<button id="row' + i + '">Workspace result ' + i + '</button>').join('') + '</main>';
  const server = createServer((_req,res) => { res.setHeader('Content-Type','text/html'); res.end(fixture); });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const session = new AfyxBrowserSession({ chromePath: browser, allowedOrigins: [origin], allowEvaluation: true });
  t.after(async () => { try { await session.close(); } finally { server.close(); } });
  await session.launch();
  await session.navigate(origin);
  async function measure(options) {
    const start = performance.now(), before = session.commandCount;
    let peak = process.memoryUsage.rss();
    const timer = setInterval(() => { peak = Math.max(peak, process.memoryUsage.rss()); }, 5);
    let snapshot;
    try { snapshot = await session.snapshot(options); } finally { clearInterval(timer); }
    peak = Math.max(peak, process.memoryUsage.rss());
    const bytes = Buffer.byteLength(JSON.stringify(snapshot));
    return { snapshot, sample: { bytes, estimatedTokens: Math.ceil(bytes / 4),
      elapsedMs: Number((performance.now() - start).toFixed(2)), sampledNodePeakRssMiB: Number((peak / 1048576).toFixed(2)),
      browserToolCalls: 1, cdpCommands: session.commandCount - before } };
  }
  const full = await measure({ mode: 'full' });
  const compact = await measure({ mode: 'compact' });
  await session.evaluate('document.querySelector("#row0").textContent = "Result changed"');
  const delta = await measure({ mode: 'delta', sinceEpoch: compact.snapshot.epoch });
  assert.equal(delta.snapshot.mode, 'delta');
  assert.ok(delta.snapshot.nodes.some(node => node.name === 'Result changed'));
  const changed = delta.snapshot.nodes.find(node => node.name === 'Result changed' && node.role === 'button');
  assert.equal((await session.locate({ snapshotRef: changed.ref })).tag, 'button');
  const prior = compact.snapshot.nodes.find(node => node.name === 'Workspace result 1' && node.role === 'button');
  assert.equal((await session.locate({ snapshotRef: delta.snapshot.refs[prior.id] })).tag, 'button');
  assert.ok(compact.sample.bytes < full.sample.bytes && delta.sample.bytes < full.sample.bytes);
  t.diagnostic(JSON.stringify({ fixture: '36 controls, one changed', scope: 'Node RSS sampled every 5 ms, excludes Chromium processes',
    full: full.sample, compact: compact.sample, delta: delta.sample }));
});
