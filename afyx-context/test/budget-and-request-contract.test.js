import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AfyxContextEngine, validateContextRequest } from '../src/engine.js';
import { AceError } from '../src/errors.js';
import { compressContextItems, estimateBytes, estimateTokens } from '../src/budget.js';

const CLI = fileURLToPath(new URL('../src/cli.js', import.meta.url));

// Reference: the previous full re-measurement algorithm (kept here as the equivalence oracle).
function referenceCompress(items, budget = {}, { allowPartial = true } = {}) {
  const limits = { maxTokens: budget.maxTokens ?? 4000, maxBytes: budget.maxBytes ?? 16000, maxLines: budget.maxLines ?? 250 };
  const admitted = [], truncated = [], omitted = []; const preserved = new Set(); let rendered = '';
  const measure = (t) => ({ bytes: estimateBytes(t), tokens: estimateTokens(t), lines: t ? t.split('\n').length : 0 });
  const fits = (t) => { const s = measure((admitted.length ? `${rendered}\n\n` : '') + t); return s.bytes <= limits.maxBytes && s.tokens <= limits.maxTokens && s.lines <= limits.maxLines; };
  for (const item of [...items].sort((a, b) => (b.priority || 0) - (a.priority || 0))) {
    let text = item.text, status = 'FULL';
    if (!fits(text)) {
      if (!allowPartial) { omitted.push({ id: item.id, originalBytes: estimateBytes(text), references: item.references || [] }); continue; }
      const chars = Array.from(text); let low = 0, high = chars.length - 1, selected = null;
      while (low <= high) {
        const keep = Math.floor((low + high) / 2), head = Math.ceil(keep / 2), tail = Math.floor(keep / 2);
        const c = chars.slice(0, head).join('') + `\n<!-- AFYX-TRUNCATED: ${chars.length - keep} characters omitted -->\n` + (tail ? chars.slice(-tail).join('') : '');
        if (fits(c)) { selected = c; low = keep + 1; } else high = keep - 1;
      }
      if (selected === null) { omitted.push({ id: item.id, originalBytes: estimateBytes(item.text), references: item.references || [] }); continue; }
      text = selected; status = 'PARTIAL'; truncated.push(item.id);
    }
    const references = Array.isArray(item.references) ? [...new Set(item.references.filter((r) => typeof r === 'string'))] : [];
    admitted.push({ id: item.id, text, status, references, originalBytes: estimateBytes(item.text), originalTokens: estimateTokens(item.text), ...(status === 'PARTIAL' ? { compressedBytes: estimateBytes(text) } : {}) });
    for (const r of references) preserved.add(r);
    rendered += (admitted.length > 1 ? '\n\n' : '') + text;
  }
  const size = measure(rendered);
  return { contract: 'afyx-context-budget-v1', budget: limits,
    metrics: { totalOriginalItems: items.length, admittedItemsCount: admitted.length, truncatedItemsCount: truncated.length, omittedItemsCount: omitted.length, consumedBytes: size.bytes, consumedTokens: size.tokens, consumedLines: size.lines },
    admitted, truncated, omitted, preservedReferences: [...preserved] };
}

function rng(seed) { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; }
const ALPHABET = ['a', 'b', ' ', '  ', '\n', '\t', 'é', '日本', '🚀', '\u00a0', '\u2028', 'word ', 'x\r\n', '\ufeff'];

test('incremental compressContextItems matches full re-measurement exactly', () => {
  const r = rng(42);
  for (let k = 0; k < 120; k += 1) {
    const items = Array.from({ length: 1 + Math.floor(r() * 7) }, (_, i) => {
      let text = ''; const len = Math.floor(r() * 900);
      while (text.length < len) text += ALPHABET[Math.floor(r() * ALPHABET.length)];
      return { id: `i${i}`, text, ...(r() < 0.5 ? { priority: Math.floor(r() * 3) } : {}), ...(r() < 0.3 ? { references: ['a', 'a', 3] } : {}) };
    });
    const budget = [{ maxBytes: 300 }, { maxTokens: 40 }, { maxLines: 4 }, { maxBytes: 60, maxLines: 2 }, {}][k % 5];
    const opts = { allowPartial: k % 9 !== 0 };
    assert.deepEqual(compressContextItems(items, budget, opts), referenceCompress(items, budget, opts), `fixture ${k}`);
  }
});

test('reduce(null) is rejected as INVALID_INPUT, not an internal runtime error', () => {
  assert.throws(() => validateContextRequest(null), (e) => e instanceof AceError && e.code === 'INVALID_INPUT');
  const stateDir = mkdtempSync(join(tmpdir(), 'afyx-null-request-'));
  try {
    const engine = new AfyxContextEngine({ stateDir, ownerId: 'owner', sessionId: 'session' });
    assert.throws(() => engine.reduce(null), (e) => e instanceof AceError && e.code === 'INVALID_INPUT');
    const cli = spawnSync(process.execPath, [CLI, 'reduce', '--state', stateDir, '--owner', 'o', '--session', 's', '--input', '-'], { input: 'null', encoding: 'utf8', windowsHide: true });
    assert.equal(cli.status, 2);
    assert.equal(cli.stderr, 'afyx-context: INVALID_INPUT: request must be an object\n');
  } finally {
    rmSync(stateDir, { recursive: true, force: true });
  }
});
