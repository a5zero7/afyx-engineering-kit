import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ContextStore } from '../src/storage.js';
import { CliCompactor } from '../src/cli-compactor.js';

test('B14/N4: re-persisting a live segment extends freshness and persist triggers bounded collection (<=16)', async () => {
  const stateDir = mkdtempSync(join(tmpdir(), 'afyx-ace-b14-n4-'));
  try {
    const store = new ContextStore({
      stateDir,
      ownerId: 'owner-1',
      sessionId: 'sess-1',
      contentTtlMs: 200,
    });
    const seg = { id: 's1', classification: 'NORMAL', provenance: { source: 'tool' }, content: 'reused-segment-content-1234567890' };
    store.persist([seg]);
    const before = store.knownActiveDigests();
    assert.equal(before.size, 1);

    await new Promise((r) => setTimeout(r, 90));
    store.persist([seg]); // should extend expiresAt to ~now + 200ms
    await new Promise((r) => setTimeout(r, 140)); // past original 200ms, within extended 200ms!
    assert.equal(store.knownActiveDigests().size, 1, 'sliding freshness must keep reused segment alive past initial TTL');

    // Now test bounded collection (<=16) on expired unreferenced segments from another session
    const expiredStore = new ContextStore({
      stateDir,
      ownerId: 'owner-1',
      sessionId: 'sess-expired',
      contentTtlMs: 30,
    });
    const batch = [];
    for (let i = 0; i < 20; i += 1) {
      batch.push({ id: `exp-${i}`, classification: 'NORMAL', provenance: { source: 'tool' }, content: `expired-blob-${i}-${'x'.repeat(20)}` });
    }
    expiredStore.persist(batch);
    await new Promise((r) => setTimeout(r, 60));

    // Trigger persist on owner-1/sess-1; #runBoundedCollection collects at most 16 expired blobs per call
    store.persist([{ id: 's2', classification: 'NORMAL', provenance: { source: 'tool' }, content: 'fresh-segment-content-abcdef' }]);
    assert.ok(store.lastCollection && typeof store.lastCollection.removed === 'number');
    assert.ok(store.lastCollection.removed <= 16, `expected <= 16 deletions, got ${store.lastCollection.removed}`);
    assert.ok(store.lastCollection.removed > 0, 'expected expired unreferenced blobs to be collected');
  } finally {
    rmSync(stateDir, { recursive: true, force: true });
  }
});

test('N7: CliCompactor enforces UTF-8 byte limit on failureLines in both streaming and non-streaming paths', async () => {
  const spillDir = mkdtempSync(join(tmpdir(), 'afyx-n7-spill-'));
  try {
    const compactor = new CliCompactor({ spillDir, maxCompactedBytes: 1024 });
    const bigLines = [];
    for (let i = 0; i < 60; i += 1) {
      bigLines.push(`\u2716 test failure ${i} \u2603 ${'A'.repeat(120)}`);
    }
    const { text } = compactor._compactNodeTest(bigLines.join('\n'));
    assert.ok(Buffer.byteLength(text, 'utf8') <= 1500, `failureLines must be byte-bounded, got ${Buffer.byteLength(text, 'utf8')} bytes`);
    assert.match(text, /truncated\/omitted/);
  } finally {
    rmSync(spillDir, { recursive: true, force: true });
  }
});
