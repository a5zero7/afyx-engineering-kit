import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { compactJsonText, createInstalledHostAdapters } from '../afyx-host-adapters.mjs';

const value = { symbol: 'a "quoted" name', affected: [{ filePath: 'src/a b.js', startLine: 2 }], note: 'two  spaces\nand a line', empty: [], none: null };

test('only indentation is removed, and text that is not JSON is left alone', () => {
  const compact = compactJsonText(`${JSON.stringify(value, null, 2)}\n`);
  assert.deepEqual(JSON.parse(compact), value);
  assert.equal(compact, JSON.stringify(value));
  for (const text of ['', '{"cut": ', 'No callers found']) assert.equal(compactJsonText(text), text);
});

test('the installed Graph adapter returns the compact form for impact and callers', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'afyx-compact-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const entry = join(root, 'graph/current/lib/dist/bin/afyx-graph.js');
  mkdirSync(dirname(entry), { recursive: true });
  writeFileSync(entry, `process.stdout.write(JSON.stringify(${JSON.stringify(value)}, null, 2) + '\\n');\n`);
  const adapter = createInstalledHostAdapters({ installRoot: root, projectRoot: root, environment: {} })['afyx-graph'];
  for (const taskType of ['impact', 'callers']) {
    const result = await adapter({ taskType, payload: { symbol: 'a' } });
    assert.equal(result.status, 'SUCCESS', result.reason);
    assert.equal(result.output, JSON.stringify(value));
    assert.equal(result.contextBytes, Buffer.byteLength(result.output));
  }
});
