import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AfyxContextEngine } from '../src/engine.js';

const content = Array.from({ length: 400 }, (_, i) => `Plain paragraph ${i} describing the module layout.`).join('\n');
const request = { benefitAware: true, budgetChars: 2_000, segments: [{ id: 'a', content }] };

function withRoot(run) {
  const root = mkdtempSync(join(tmpdir(), 'afyx-defer-'));
  try { return run(root); } finally { rmSync(root, { recursive: true, force: true }); }
}

test('deferred initialization produces the same result, state and recovery as eager construction', () => withRoot((root) => {
  const engineFor = (name, deferInitialization) => new AfyxContextEngine({ stateDir: join(root, name), ownerId: 'o', sessionId: 's', deferInitialization });
  const eager = engineFor('eager', false);
  const deferred = engineFor('deferred', true);
  assert.equal(existsSync(join(root, 'eager', 'state.json')), true);
  assert.equal(existsSync(join(root, 'deferred', 'state.json')), false);
  const a = eager.reduce(request);
  const b = deferred.reduce(request);
  assert.deepEqual(b, a);
  assert.equal(deferred.store.retrieve(b.items[0].reference), content);
  assert.deepEqual(readdirSync(join(root, 'deferred')).sort(), readdirSync(join(root, 'eager')).sort());
}));

test('deferred initialization still refuses foreign and ambiguous state before writing content', () => withRoot((root) => {
  const foreign = join(root, 'foreign');
  new AfyxContextEngine({ stateDir: foreign, ownerId: 'someone-else', sessionId: 's' });
  assert.throws(() => new AfyxContextEngine({ stateDir: foreign, ownerId: 'o', sessionId: 's', deferInitialization: true }).reduce(request), { code: 'FOREIGN_STATE' });
  assert.deepEqual(readdirSync(join(foreign, 'content')), []);

  const ambiguous = join(root, 'ambiguous');
  mkdirSync(ambiguous);
  writeFileSync(join(ambiguous, 'user-file.txt'), 'keep');
  const engine = new AfyxContextEngine({ stateDir: ambiguous, ownerId: 'o', sessionId: 's', deferInitialization: true });
  assert.throws(() => engine.reduce(request), { code: 'AMBIGUOUS_STATE' });
  // A failed initialization stays pending: a retry is refused again instead of proceeding.
  assert.throws(() => engine.reduce(request), { code: 'AMBIGUOUS_STATE' });
  assert.deepEqual(readdirSync(ambiguous), ['user-file.txt']);
}));
