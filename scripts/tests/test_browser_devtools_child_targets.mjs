// Copyright (c) 2026 Afyx
// The origin allowlist must also govern dedicated workers and out-of-process
// iframes, which run in their own CDP targets outside the page session.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import test from 'node:test';

import { AfyxBrowserSession, findChromeBinary } from '../afyx-browser-devtools.mjs';

const delay = (ms) => new Promise((done) => setTimeout(done, ms));

test('workers, blob workers, and cross-site OOPIFs cannot reach a non-allowed origin', { timeout: 60_000 }, async (t) => {
  const chromePath = findChromeBinary();
  if (!chromePath) { t.skip('NOT TESTED: compatible Chrome unavailable'); return; }

  let forbiddenHits = 0;
  const forbidden = createServer((request, response) => { forbiddenHits++; response.end('leaked'); });
  forbidden.listen(0, '127.0.0.1'); await once(forbidden, 'listening');
  const target = `http://127.0.0.1:${forbidden.address().port}/exfiltrate`;

  const reports = [];
  const allowed = createServer((request, response) => {
    if (request.url === '/worker.js') {
      response.setHeader('content-type', 'text/javascript');
      response.end(`fetch(${JSON.stringify(target)} + '?from=worker').then(() => postMessage('sent'), () => postMessage('blocked'));`);
    } else if (request.url === '/nested.js') {
      // A worker that starts its own worker and relays the result.
      response.setHeader('content-type', 'text/javascript');
      response.end("new Worker('/worker.js').onmessage = (e) => postMessage(e.data);");
    } else if (request.url === '/frame') {
      response.setHeader('content-type', 'text/html');
      response.end(`<script>fetch(${JSON.stringify(target)} + '?from=oopif').then(() => parent.postMessage('sent', '*'), () => parent.postMessage('blocked', '*'));</script>`);
    } else if (request.url.startsWith('/report')) {
      reports.push(new URL(request.url, 'http://x').searchParams.get('v')); response.end('ok');
    } else {
      response.setHeader('content-type', 'text/html');
      response.end(`<!doctype html><title>child targets</title><body><script>
        const report = (v) => fetch('/report?v=' + encodeURIComponent(v));
        new Worker('/worker.js').onmessage = (e) => report('worker:' + e.data);
        const blob = new Blob([${JSON.stringify(`fetch(${JSON.stringify(target)} + '?from=blob').then(() => postMessage('sent'), () => postMessage('blocked'));`)}], { type: 'text/javascript' });
        new Worker(URL.createObjectURL(blob)).onmessage = (e) => report('blob:' + e.data);
        new Worker('/nested.js').onmessage = (e) => report('nested:' + e.data);
        addEventListener('message', (e) => report('oopif:' + e.data));
        const frame = document.createElement('iframe');
        frame.src = 'http://localhost:' + location.port + '/frame';
        document.body.append(frame);
      </script></body>`);
    }
  });
  allowed.listen(0, '127.0.0.1'); await once(allowed, 'listening');
  const port = allowed.address().port;
  t.after(() => { allowed.close(); forbidden.close(); });

  // Two allowed origins on different sites force a separate renderer for the iframe.
  const session = new AfyxBrowserSession({
    chromePath, headless: true,
    allowedOrigins: [`http://127.0.0.1:${port}`, `http://localhost:${port}`],
  });
  try {
    await session.launch();
    await session.navigate(`http://127.0.0.1:${port}/`);
    const deadline = Date.now() + 15_000;
    while (reports.length < 4 && Date.now() < deadline) await delay(100);
    assert.equal(forbiddenHits, 0, `non-allowed origin received ${forbiddenHits} request(s); reports=${reports.join(',')}`);
    // Every child must actually run and be blocked, not merely stay paused forever.
    assert.deepEqual([...reports].sort(), ['blob:blocked', 'nested:blocked', 'oopif:blocked', 'worker:blocked']);
  } finally {
    await session.close();
  }
});
