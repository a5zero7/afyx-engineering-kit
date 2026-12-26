import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gunzipSync, gzipSync } from 'node:zlib';
import { restoreExecutableModes } from '../lib/npm-tar-modes.mjs';

function entry(name, body, { mode = '000644', prefix = '' } = {}) {
  const header = Buffer.alloc(512);
  header.write(name, 0);
  header.write(`${mode} \0`, 100);
  header.write(`${body.length.toString(8).padStart(11, '0')}\0`, 124);
  header.write('0', 156);
  header.write('ustar\0' + '00', 257, 'latin1');
  header.write(prefix, 345);
  header.fill(0x20, 148, 156);
  header.write(`${header.reduce((a, b) => a + b, 0).toString(8).padStart(6, '0')} \0`, 148, 'latin1');
  const data = Buffer.alloc(Math.ceil(body.length / 512) * 512);
  data.write(body);
  return Buffer.concat([header, data]);
}
const tgz = (...entries) => gzipSync(Buffer.concat([...entries, Buffer.alloc(1024)]), { level: 9 });
const windows = (mode) => tgz(entry('package/a.sh', 'x'.repeat(700), { mode }), entry('package/a.txt', 'y'),
  entry('run.sh', '', { mode, prefix: 'package/deep' }));

test('restores exactly the recorded executables, with valid checksums', () => {
  const fixed = restoreExecutableModes(windows('000644'), ['a.sh', 'deep/run.sh', 'not-packaged.sh']);
  assert.deepEqual(gunzipSync(fixed), gunzipSync(windows('000755')));
  assert.equal(fixed[9], 0xff);
});

test('leaves a tarball that already has the right modes untouched', () => {
  const linux = windows('000755');
  assert.equal(restoreExecutableModes(linux, ['a.sh', 'deep/run.sh']), linux);
});
