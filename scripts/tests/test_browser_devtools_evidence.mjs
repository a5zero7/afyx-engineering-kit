import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { crc32 } from '../afyx-document-archive.mjs';
import { AfyxBrowserSession, findChromeBinary } from '../afyx-browser-devtools.mjs';

function zipFixture(files) {
  const parts = [], central = [];
  let cursor = 0, size = 0;
  for (const [name, text] of Object.entries(files)) {
    const file = Buffer.from(name), body = Buffer.from(text);
    const local = Buffer.alloc(30), record = Buffer.alloc(46);
    local.writeUInt32LE(0x04034b50);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(crc32(body), 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(body.length, 22);
    local.writeUInt16LE(file.length, 26);
    record.writeUInt32LE(0x02014b50);
    record.writeUInt16LE(20, 4);
    local.copy(record, 6, 4, 28);
    record.writeUInt32LE(cursor, 42);
    parts.push(local, file, body);
    central.push(record, file);
    cursor += local.length + file.length + body.length;
    size += record.length + file.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(central.length / 2, 8);
  end.writeUInt16LE(central.length / 2, 10);
  end.writeUInt32LE(size, 12);
  end.writeUInt32LE(cursor, 16);
  return Buffer.concat([...parts, ...central, end]);
}

test('BD-15 to BD-17: screenshot masking, scoped evidence, and authorized business downloads', { timeout: 90_000 }, async t => {
  const browser = findChromeBinary();
  if (!browser) { t.skip('NOT_TESTED: Chromium browser unavailable'); return; }
  const scratch = mkdtempSync(join(tmpdir(), 'afyx-browser-evidence-'));
  const root = join(scratch, 'exports'), other = join(scratch, 'other');
  mkdirSync(root);
  mkdirSync(other);
  symlinkSync(other, join(root, 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
  const files = {
    pdf: Buffer.from('%PDF-1.4\n% fixture only\n%%EOF\n'),
    csv: Buffer.from('name,note\r\nAcme,"line one\nline two"\r\n'),
    xlsx: zipFixture({ '[Content_Types].xml': '<Types/>', '_rels/.rels': '<Relationships/>',
      'xl/workbook.xml': '<workbook/>', 'xl/worksheets/sheet1.xml': '<worksheet/>' }),
  };
  const server = createServer((req, res) => {
    const kind = req.url.slice(1);
    if (Object.hasOwn(files, kind)) {
      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader('Content-Disposition', 'attachment; filename=report.' + kind);
      res.end(files[kind]);
      return;
    }
    res.setHeader('Content-Type', 'text/html');
    res.end('<div id="mask" style="width:100px;height:60px;background:rgb(255,0,0)">Private placeholder</div>'
      + '<a id="pdf" href="/pdf">PDF</a><a id="csv" href="/csv">CSV</a><a id="xlsx" href="/xlsx">XLSX</a>');
  });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const session = new AfyxBrowserSession({ allowedOrigins: [origin], chromePath: browser, exportRoot: root,
    captureEvidence: true, allowDownloads: true, allowEvaluation: true });
  t.after(async () => {
    try { await session.close(); } finally { server.close(); rmSync(scratch, { recursive: true, force: true }); }
  });
  await session.launch();
  await session.navigate(origin);
  const sha = bytes => createHash('sha256').update(bytes).digest('hex');
  const element = await session.captureScreenshot({ path: 'element.png', locator: '#mask', maskSelectors: ['#mask'] });
  const full = await session.captureScreenshot({ path: 'full.png', fullPage: true, maskSelectors: ['#mask'], maskBoxes: [[0, 0, 4, 4]] });
  assert.equal(sha(readFileSync(element.path)), element.sha256);
  assert.equal(sha(readFileSync(full.path)), full.sha256);
  assert.equal(element.masked, 1);
  assert.equal(full.masked, 2);
  const data = readFileSync(element.path).toString('base64');
  const color = await session.evaluate('new Promise(done=>{const image=new Image;image.onload=()=>{const c=document.createElement("canvas").getContext("2d");c.drawImage(image,0,0);done([...c.getImageData(45,30,1,1).data])};image.src="data:image/png;base64,' + data + '"})');
  assert.deepEqual(color, [0, 0, 0, 255]);
  await assert.rejects(session.captureScreenshot({ path: '../escaped.png' }), /PATH_TRAVERSAL_DENIED/);
  await assert.rejects(session.download({ path: 'linked/escaped.csv', kind: 'csv', locator: '#csv' }), /PATH_TRAVERSAL_DENIED/);
  for (const [kind, expected] of Object.entries(files)) {
    const result = await session.download({ path: 'report.' + kind, locator: '#' + kind, kind });
    assert.equal(result.sha256, sha(expected));
    assert.deepEqual(readFileSync(result.path), expected);
    if (kind === 'csv') assert.equal(result.rows, 2);
  }
  await assert.rejects(session.download({ path: 'over-limit.csv', locator: '#csv', kind: 'csv', maxBytes: 1 }), /BROWSER_DOWNLOAD_SIZE_DENIED/);
});
