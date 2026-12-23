import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, renameSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { assertQuiescent, refusalReason } from '../afyx-graph-quiescence.mjs';

test('Graph menolak inventaris kosong dan jalur ambigu', () => {
  const root = resolve('fixture');
  assert.throws(() => assertQuiescent(root, []));
  assert.throws(() => assertQuiescent(root, ['afyx-graph-quiescence.mjs','node afyx-graph.js serve']));
});

test('Proses lama masih bisa menulis setelah pemindahan, aktivasi harus menunggu', async () => {
  const dir = mkdtempSync(join(tmpdir(),'afyx-fence-'));
  const root = join(dir,'graph'), backup = root+'.afyx-old';
  const bin = join(root,'current/lib/dist/bin');
  mkdirSync(bin,{recursive:true});
  const entry = join(bin,'afyx-graph.js');
  writeFileSync(entry,"process.send('ready');process.once('message',()=>{require('node:fs').writeFileSync('sidecar','legacy');process.disconnect()})");
  const child = spawn(process.execPath,[entry,'serve','--mcp'],{cwd:dir,stdio:['ignore','ignore','inherit','ipc']});
  const check = () => spawnSync(process.execPath,['scripts/afyx-graph-quiescence.mjs',root],{encoding:'utf8',timeout:40000});
  try {
    await once(child,'message');
    renameSync(root,backup);
    const blocked = check();
    assert.equal(blocked.status,1);
    assert.match(blocked.stderr,/GRAPH_RESTART_REQUIRED/);
    const exit = once(child,'exit');
    child.send('write');
    await exit;
    assert.equal(readFileSync(join(dir,'sidecar'),'utf8'),'legacy');
    const ready = check();
    assert.equal(ready.status,0,ready.stderr);
  } finally {
    if (child.connected) child.disconnect();
    rmSync(dir,{recursive:true,force:true});
  }
});

test('Proses yang baris perintahnya tidak terbaca selalu ditolak', () => {
  const root = resolve('fixture'), self = 'node scripts/afyx-graph-quiescence.mjs fixture';
  assert.doesNotThrow(() => assertQuiescent(root, [self, 'node other.js']));
  assert.throws(() => assertQuiescent(root, [self, '']), /inventory/);
});

test('Penolakan menyebut sebabnya dan tidak pernah dianggap aman', () => {
  assert.match(refusalReason(Error('writer')), /still running/);
  assert.match(refusalReason(Object.assign(Error('spawnSync'), { code:'ETIMEDOUT' })), /in time/);
  assert.match(refusalReason(Error('inventory')), /could not be read/);
  assert.match(refusalReason(undefined), /could not be read/);
});
