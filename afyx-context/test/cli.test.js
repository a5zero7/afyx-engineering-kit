import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));

function run(args, input) {
  return spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', input });
}

test('CLI reduces JSON from stdin and retrieves its stable reference', (t) => {
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'afyx-context-cli-'));
  t.after(() => fs.rmSync(state, { recursive: true, force: true }));
  const content = 'CLI original content '.repeat(30);
  const input = JSON.stringify({ segments: [{ id: 'a', content }, { id: 'b', content }] });
  const reduced = run(['reduce', '--state', state, '--owner', 'cli-owner', '--session', 'cli-session', '--input', '-'], input);
  assert.equal(reduced.status, 0, reduced.stderr);
  const result = JSON.parse(reduced.stdout);
  assert.equal(result.items[1].disposition, 'reference');

  const restored = run(['get', '--state', state, '--owner', 'cli-owner', '--session', 'cli-session', '--reference', result.items[1].reference]);
  assert.equal(restored.status, 0, restored.stderr);
  assert.equal(restored.stdout, content);
});

test('CLI reports bounded validation failure without falling back to another state', () => {
  const result = run(['reduce', '--state', 'relative', '--owner', 'owner', '--session', 'session', '--input', '-'], '{"segments":[{"id":"one","content":"valid"}]}');
  assert.equal(result.status, 2);
  assert.match(result.stderr, /UNSAFE_STATE_PATH/);
});

test('CLI rejects oversized file input before creating state', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'afyx-context-cli-limit-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const state = path.join(root, 'state');
  const input = path.join(root, 'oversized.json');
  fs.writeFileSync(input, '');
  fs.truncateSync(input, 10_485_761);
  const result = run(['reduce', '--state', state, '--owner', 'owner', '--session', 'session', '--input', input]);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /RESOURCE_LIMIT/);
  assert.equal(fs.existsSync(state), false);
});

test('CLI reports missing input without creating state', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'afyx-context-cli-missing-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const state = path.join(root, 'state');
  const result = run(['reduce', '--state', state, '--owner', 'owner', '--session', 'session', '--input', path.join(root, 'missing.json')]);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /INVALID_INPUT/);
  assert.equal(fs.existsSync(state), false);
});

for (const via of ['file', 'stdin']) {
  test(`CLI accepts one leading byte order mark from ${via} and keeps marks inside content`, (t) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'afyx-context-cli-bom-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const state = path.join(root, 'state');
    const file = path.join(root, 'request.json');
    const content = '\ufeffid,value\r\n\ufeff1,exact\r\n'.repeat(30);
    // Windows PowerShell 5.1 writes these bytes for `Set-Content -Encoding UTF8`.
    const bytes = Buffer.from('\ufeff' + JSON.stringify({ segments: [{ id: 'a', content }, { id: 'b', content }] }));
    fs.writeFileSync(file, bytes);
    const identity = ['--state', state, '--owner', 'owner', '--session', 'session'];
    const reduced = run(['reduce', ...identity, '--input', via === 'file' ? file : '-'], via === 'stdin' ? bytes : undefined);
    assert.equal(reduced.status, 0, reduced.stderr);
    const { items } = JSON.parse(reduced.stdout);
    assert.equal(items[0].content, content);
    assert.equal(items[1].disposition, 'reference');

    const restored = run(['get', ...identity, '--reference', items[1].reference]);
    assert.equal(restored.status, 0, restored.stderr);
    assert.equal(restored.stdout, content);
  });

  test(`CLI rejects ${via} input that is not UTF-8 JSON without creating state`, (t) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'afyx-context-cli-encoding-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const state = path.join(root, 'state');
    const file = path.join(root, 'request.json');
    const json = '{"segments":[{"id":"one","content":"caf\u00e9"}]}';
    const inputs = {
      'Windows-1252 bytes': Buffer.from(json, 'latin1'),
      'UTF-16LE': Buffer.from('\ufeff' + json, 'utf16le'),
      'UTF-16BE': Buffer.from('\ufeff' + json, 'utf16le').swap16(),
      'UTF-16LE without a mark': Buffer.from(json, 'utf16le'),
      'two byte order marks': Buffer.from('\ufeff\ufeff' + json),
    };
    for (const [name, bytes] of Object.entries(inputs)) {
      fs.writeFileSync(file, bytes);
      const result = run(['reduce', '--state', state, '--owner', 'owner', '--session', 'session', '--input', via === 'file' ? file : '-'], via === 'stdin' ? bytes : undefined);
      assert.equal(result.status, 2, name);
      assert.match(result.stderr, /INVALID_INPUT/, name);
      assert.equal(fs.existsSync(state), false, name);
    }
  });
}
