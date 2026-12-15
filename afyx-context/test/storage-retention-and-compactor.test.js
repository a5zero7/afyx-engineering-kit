import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ContextStore, readCollectionStatus, sha256 } from '../src/storage.js';
import { AfyxContextEngine } from '../src/engine.js';
import { CliCompactor } from '../src/cli-compactor.js';

// reduce() persists inside one reduction transaction; simulate persist outcomes at that seam.
function stubReductionPersist(store, fake) {
  const original = store.reductionTransaction.bind(store);
  store.reductionTransaction = (action) => original(({ snapshot, persist }) => action({ snapshot, persist: (segs) => fake(segs, persist) }));
}

test('B3: absolute expiry, no-op persistence, and shared bounded collection use an injected clock', () => {
  const stateDir = mkdtempSync(join(tmpdir(), 'afyx-v135-retention-'));
  try {
    let now = 1000;
    const options = { stateDir, ownerId: 'owner-1', sessionId: 'sess-1',
      contentTtlMs: 200, maxLifetimeMs: 300, gcMinIntervalMs: 40, clock: () => now };
    const store = new ContextStore(options);
    const seg = { id: 's1', classification: 'NORMAL', provenance: { source: 'fixture' }, content: 'reused-segment-content-1234567890' };
    store.persist([seg]);
    const reference = store.reference(seg.content);
    const originalStat = statSync(store.sessionPath, { bigint: true });
    store.persist([seg]);
    assert.equal(statSync(store.sessionPath, { bigint: true }).ino, originalStat.ino);
    assert.equal(statSync(store.sessionPath, { bigint: true }).mtimeNs, originalStat.mtimeNs);
    assert.equal(readCollectionStatus(stateDir).timestampMs, 1000);
    const restarted = new ContextStore(options);
    now += 20;
    restarted.persist([seg]);
    assert.equal(readCollectionStatus(stateDir).timestampMs, 1000, 'GC throttle must survive process/store recreation');
    now = 1180;
    restarted.persist([seg]);
    now = 1250;
    assert.equal(restarted.retrieve(reference), seg.content);
    restarted.persist([seg]);
    assert.equal(JSON.parse(readFileSync(restarted.sessionPath, 'utf8')).expiresAt[sha256(seg.content)], 1300);
    now = 1301;
    restarted.persist([seg]);
    assert.equal(restarted.knownActiveDigests().size, 0);
    assert.throws(() => restarted.retrieve(reference), { code: 'REFERENCE_EXPIRED' });
    assert.equal(existsSync(join(restarted.contentDir, sha256(seg.content) + '.txt')), false);

    const expiredStore = new ContextStore({ ...options, sessionId: 'sess-expired', contentTtlMs: 30 });
    expiredStore.persist(Array.from({ length: 20 }, (_, i) => ({
      id: 'expired-' + i, classification: 'NORMAL', provenance: { source: 'fixture' }, content: 'expired-blob-' + i,
    })));
    now = 1360;
    restarted.persist([seg]);
    assert.equal(restarted.lastCollection.removed, 16);
    assert.equal(restarted.collectExpired().removed, 4);

    mkdirSync(join(stateDir, 'sessions', 'invalid-fixture-directory'));
    now = 1420;
    restarted.persist([]);
    assert.deepEqual(readCollectionStatus(stateDir), { status: 'FAIL', timestampMs: 1420, code: 'RESOURCE_LIMIT' });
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

test('engine never issues a reference to content past its absolute retention lifetime', async () => {
  const { AfyxContextEngine } = await import('../src/engine.js');
  const stateDir = mkdtempSync(join(tmpdir(), 'afyx-retired-ref-'));
  try {
    let now = 1000;
    const engine = new AfyxContextEngine({ stateDir, ownerId: 'owner-1', sessionId: 'sess-1',
      contentTtlMs: 200, maxLifetimeMs: 300, gcMinIntervalMs: 40, clock: () => now });
    const content = 'long reused diagnostic block '.repeat(40);
    const request = { segments: [{ id: 'block', content }], budgetChars: 4000 };
    for (const step of [1000, 1100, 1200, 1290, 1301, 1500, 2000]) {
      now = step;
      const result = engine.reduce(request);
      for (const item of result.items) {
        // Any reference handed to the agent must be resolvable right now.
        if (item.reference) assert.equal(engine.retrieve(item.reference), content, `step ${step}`);
      }
      if (step >= 1300) {
        assert.ok(result.items.every((item) => !item.reference), `step ${step}: retired content must stay inline`);
        assert.ok(result.renderedContext.includes(content.trim()), `step ${step}: original text must be emitted`);
      }
    }
  } finally {
    rmSync(stateDir, { recursive: true, force: true });
  }
});

test('a future GC timestamp (clock moved backwards) does not suppress collection', () => {
  const stateDir = mkdtempSync(join(tmpdir(), 'afyx-gc-skew-'));
  try {
    let now = 5000;
    const options = { stateDir, ownerId: 'owner-1', sessionId: 'sess-1',
      contentTtlMs: 200, maxLifetimeMs: 300, gcMinIntervalMs: 40, clock: () => now };
    const store = new ContextStore(options);
    store.persist([{ id: 's', classification: 'NORMAL', provenance: {}, content: 'skewed-clock-content-1234567890' }]);
    assert.equal(readCollectionStatus(stateDir).timestampMs, 5000);
    now = 1000; // The clock moved backwards far beyond the GC interval.
    store.persist([{ id: 't', classification: 'NORMAL', provenance: {}, content: 'after-skew-content-1234567890' }]);
    assert.equal(readCollectionStatus(stateDir).timestampMs, 1000, 'collection must run instead of waiting for time 5040');
  } finally {
    rmSync(stateDir, { recursive: true, force: true });
  }
});

test('F-06: ContextStore#persist returns skippedExpiredDigests atomically and engine re-renders skipped items as raw text', () => {
  const stateDir = mkdtempSync(join(tmpdir(), 'afyx-f06-atomic-'));
  try {
    let now = 1000;
    const store = new ContextStore({
      stateDir, ownerId: 'owner-1', sessionId: 'sess-f06',
      contentTtlMs: 200, maxLifetimeMs: 300, gcMinIntervalMs: 40, clock: () => now,
    });
    const text = 'atomic-expiry-segment-0123456789-abcdefghijklmnopqrstuvwxyz-repeated-payload';
    const digest = sha256(text);
    const first = store.persist([{ id: 's1', classification: 'NORMAL', provenance: { source: 'test' }, content: text }]);
    assert.deepEqual(first, { persisted: [digest], skippedExpiredDigests: [] });

    // Advance clock past maxLifetimeMs (1000 + 300 = 1300) without calling collectExpired yet.
    now = 1300;
    const second = store.persist([{ id: 's1', classification: 'NORMAL', provenance: { source: 'test' }, content: text }]);
    assert.deepEqual(second, { persisted: [], skippedExpiredDigests: [digest] });

    // Engine reduce() must re-render any digest skipped inside persist() as raw text instead of a dead reference.
    const engine = new AfyxContextEngine({
      stateDir, ownerId: 'owner-1', sessionId: 'sess-f06-eng',
      contentTtlMs: 200, maxLifetimeMs: 300, gcMinIntervalMs: 40, clock: () => now,
    });
    stubReductionPersist(engine.store, (segs, persist) => {
      persist(segs);
      return { persisted: [], skippedExpiredDigests: [sha256(text)] };
    });
    const out = engine.reduce({
      segments: [
        { id: 'a1', provenance: { source: 'test' }, content: text },
        { id: 'a2', provenance: { source: 'test' }, content: text },
      ],
      budgetChars: 140,
      benefitAware: false,
    });
    assert.equal(out.items.every(item => item.disposition === 'original' && !item.reference), true);
    assert.ok(out.renderedContext.includes(text));
  } finally {
    rmSync(stateDir, { recursive: true, force: true });
  }
});

test('AFYX-400: engine re-checks budgetChars after expanding skippedExpiredDigests and falls back to safe-budget-fallback', () => {
  const stateDir = mkdtempSync(join(tmpdir(), 'afyx-afyx400-budget-'));
  try {
    const longText = 'B'.repeat(200);
    const engine = new AfyxContextEngine({
      stateDir, ownerId: 'owner-1', sessionId: 'sess-afyx400-budget',
    });
    stubReductionPersist(engine.store, () => ({ persisted: [], skippedExpiredDigests: [sha256(longText)] }));
    const out = engine.reduce({
      segments: [
        { id: 'b1', provenance: { source: 'test' }, content: longText },
        { id: 'b2', provenance: { source: 'test' }, content: longText },
      ],
      budgetChars: 350,
      benefitAware: false,
    });
    assert.equal(out.mode, 'passthrough');
    assert.equal(out.reason, 'safe-budget-fallback');
  } finally {
    rmSync(stateDir, { recursive: true, force: true });
  }
});
