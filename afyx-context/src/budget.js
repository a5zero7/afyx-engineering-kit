import { sha256Bytes } from './artifact-lineage.js';

/** AFYX bounded context selection. Token counts are estimates, not provider telemetry. */
export const DEFAULT_CONTEXT_BUDGET = Object.freeze({ maxTokens: 4000, maxBytes: 16000, maxLines: 250 });
export function estimateTokens(text) {
  if (!text) return 0;
  const value = typeof text === 'string' ? text : JSON.stringify(text);
  return Math.max(value.split(/\s+/).filter(Boolean).length, Math.ceil(value.length / 4));
}
export function estimateBytes(text) {
  if (!text) return 0;
  return Buffer.byteLength(typeof text === 'string' ? text : JSON.stringify(text), 'utf8');
}
export function detectRedundancy(lines, { minRepeatCount = 3 } = {}) {
  const counts = new Map();
  for (const line of lines) { const value = line.trim(); if (value.length > 10) counts.set(value, (counts.get(value) || 0) + 1); }
  return new Set([...counts].filter(([, count]) => count >= minRepeatCount).map(([line]) => line));
}
// Incremental measurement for compressContextItems: `rendered + "\n\n" + candidate` is measured in
// O(1) from running stats and code-point prefix sums instead of re-joining and re-measuring all
// rendered text on every binary-search step. Results are identical to full re-measurement.
const WS = new Set([0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x20, 0xa0, 0x1680, 0x2028, 0x2029, 0x202f, 0x205f, 0x3000, 0xfeff]);
const isWs = (cp) => WS.has(cp) || (cp >= 0x2000 && cp <= 0x200a);
const utf8Len = (cp) => (cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4);
const EMPTY = Object.freeze({ b: 0, u: 0, nl: 0, r: 0, cp: 0, empty: true, fw: false, lw: false });

function ofStr(s) {
  if (!s) return EMPTY;
  let b = 0, u = 0, nl = 0, r = 0, count = 0, fw = false, prev = true, first = true;
  for (const ch of s) {
    const cp = ch.codePointAt(0);
    const ws = isWs(cp);
    if (first) { fw = ws; first = false; }
    b += utf8Len(cp); u += ch.length; count += 1; if (cp === 10) nl += 1;
    if (!ws && prev) r += 1;
    prev = ws;
  }
  return { b, u, nl, r, cp: count, empty: false, fw, lw: prev };
}
function cat(a, z) {
  if (a.empty) return z;
  if (z.empty) return a;
  return { b: a.b + z.b, u: a.u + z.u, nl: a.nl + z.nl, r: a.r + z.r - (!a.lw && !z.fw ? 1 : 0), empty: false, fw: a.fw, lw: z.lw };
}
const measure = (s) => (s.empty ? { bytes: 0, tokens: 0, lines: 0 } : { bytes: s.b, tokens: Math.max(s.r, Math.ceil(s.u / 4)), lines: s.nl + 1 });
const MIN_TRUNCATION_MARKER = ofStr('\n<!-- AFYX-TRUNCATED: 0 characters omitted -->\n');

function prefix(chars) {
  const n = chars.length;
  const ws = new Uint8Array(n), pb = new Float64Array(n + 1), pu = new Float64Array(n + 1), pn = new Float64Array(n + 1), pr = new Float64Array(n + 1);
  for (let i = 0; i < n; i += 1) {
    const cp = chars[i].codePointAt(0);
    ws[i] = isWs(cp) ? 1 : 0;
    pb[i + 1] = pb[i] + utf8Len(cp); pu[i + 1] = pu[i] + chars[i].length; pn[i + 1] = pn[i] + (cp === 10 ? 1 : 0);
    pr[i + 1] = pr[i] + (!ws[i] && (i === 0 || ws[i - 1]) ? 1 : 0);
  }
  return {
    head(k) { return k === 0 ? EMPTY : { b: pb[k], u: pu[k], nl: pn[k], r: pr[k], empty: false, fw: ws[0] === 1, lw: ws[k - 1] === 1 }; },
    tail(t) {
      if (t === 0) return EMPTY;
      const s = n - t, carry = s > 0 && !ws[s] && !ws[s - 1] ? 1 : 0;
      return { b: pb[n] - pb[s], u: pu[n] - pu[s], nl: pn[n] - pn[s], r: pr[n] - pr[s] + carry, empty: false, fw: ws[s] === 1, lw: ws[n - 1] === 1 };
    },
  };
}
const SEP = ofStr('\n\n');

export function compressContextItems(items, budget = {}, { allowPartial = true } = {}) {
  const limits = {};
  for (const [key, fallback] of Object.entries(DEFAULT_CONTEXT_BUDGET)) {
    limits[key] = budget[key] ?? fallback;
    if (!Number.isSafeInteger(limits[key]) || limits[key] < 1) throw new Error(`Invalid context budget: ${key}`);
  }
  if (!Array.isArray(items) || items.some((item) => !item || typeof item.id !== 'string' || !item.id || typeof item.text !== 'string')) throw new Error('Context items require a non-empty id and text string');
  const admitted = [], truncated = [], omitted = [];
  const preservedReferences = new Set();
  let rendered = EMPTY;
  const fits = (cand) => { const size = measure(admitted.length ? cat(cat(rendered, SEP), cand) : cand); return size.bytes <= limits.maxBytes && size.tokens <= limits.maxTokens && size.lines <= limits.maxLines; };
  for (const item of [...items].sort((a, b) => (b.priority || 0) - (a.priority || 0))) {
    const originalBytes = Buffer.byteLength(item.text, 'utf8');
    const availableBytes = limits.maxBytes - rendered.b - (admitted.length ? SEP.b : 0);
    if (originalBytes > availableBytes && (!allowPartial || !fits(MIN_TRUNCATION_MARKER))) {
      omitted.push({ id: item.id, originalBytes, references: item.references || [] });
      continue;
    }
    const orig = ofStr(item.text);
    let text = item.text, textStats = orig, status = 'FULL';
    if (!fits(orig)) {
      if (!allowPartial) { omitted.push({ id: item.id, originalBytes: orig.b, references: item.references || [] }); continue; }
      // Size is monotone non-decreasing in `keep` (each kept character adds at least as much as
      // the marker's digit count can shrink, and the newline-delimited marker never merges word
      // runs), so when the bare marker does not fit, no truncation fits: omit without slicing.
      if (!item.text || !fits(ofStr(`\n<!-- AFYX-TRUNCATED: ${orig.cp} characters omitted -->\n`))) {
        omitted.push({ id: item.id, originalBytes, references: item.references || [] });
        continue;
      }
      const chars = Array.from(item.text);
      const p = prefix(chars);
      let low = 0, high = chars.length - 1, selected = null;
      while (low <= high) {
        const keep = Math.floor((low + high) / 2), head = Math.ceil(keep / 2), tail = Math.floor(keep / 2);
        const cand = cat(cat(p.head(head), ofStr(`\n<!-- AFYX-TRUNCATED: ${chars.length - keep} characters omitted -->\n`)), p.tail(tail));
        if (fits(cand)) { selected = { head, tail, keep, cand }; low = keep + 1; } else high = keep - 1;
      }
      if (selected === null) { omitted.push({ id: item.id, originalBytes: orig.b, references: item.references || [] }); continue; }
      text = chars.slice(0, selected.head).join('') + `\n<!-- AFYX-TRUNCATED: ${chars.length - selected.keep} characters omitted -->\n` + (selected.tail ? chars.slice(-selected.tail).join('') : '');
      textStats = selected.cand; status = 'PARTIAL'; truncated.push(item.id);
    }
    const references = Array.isArray(item.references) ? [...new Set(item.references.filter((ref) => typeof ref === 'string'))] : [];
    admitted.push({ id: item.id, text, status, references, originalBytes: orig.b, originalTokens: measure(orig).tokens, ...(status === 'PARTIAL' ? { compressedBytes: textStats.b } : {}) });
    for (const reference of references) preservedReferences.add(reference);
    rendered = admitted.length > 1 ? cat(cat(rendered, SEP), textStats) : cat(rendered, textStats);
  }
  const size = measure(rendered);
  return { contract: 'afyx-context-budget-v1', budget: limits,
    metrics: { totalOriginalItems: items.length, admittedItemsCount: admitted.length, truncatedItemsCount: truncated.length, omittedItemsCount: omitted.length, consumedBytes: size.bytes, consumedTokens: size.tokens, consumedLines: size.lines },
    admitted, truncated, omitted, preservedReferences: [...preservedReferences] };
}

function sliceUtf8Safe(text, maxBytes) {
  if (maxBytes <= 0 || !text) return '';
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text;
  let bytes = 0, end = 0;
  for (const ch of text) {
    const n = utf8Len(ch.codePointAt(0));
    if (bytes + n > maxBytes) break;
    bytes += n; end += ch.length;
  }
  return text.slice(0, end);
}

/**
 * Bounded water-fill UTF-8 byte allocation across composite sections.
 * Reserves critical sections first, redistributes unused budget from small sections
 * to larger sections, preserves UTF-8 code-point boundaries, and records recovery metadata.
 */
export function allocateWaterFillBudgets(sections, options = {}) {
  if (!Array.isArray(sections)) {
    throw new TypeError('sections must be an array.');
  }
  const maxBytes = Number.isSafeInteger(options.maxBytes) && options.maxBytes > 0
    ? options.maxBytes
    : DEFAULT_CONTEXT_BUDGET.maxBytes;

  const normalized = sections.map((sec, idx) => {
    if (!sec || typeof sec.id !== 'string' || !sec.id || typeof sec.text !== 'string') {
      throw new Error(`Invalid section at index ${idx}: requires non-empty id and text string.`);
    }
    const rawBuf = Buffer.from(sec.text, 'utf8');
    return {
      index: idx,
      id: sec.id,
      text: sec.text,
      originalBytes: rawBuf.length,
      originalSha256: sha256Bytes(rawBuf),
      priority: Number.isFinite(sec.priority) ? sec.priority : 0,
      critical: sec.critical === true,
      references: Array.isArray(sec.references) ? [...new Set(sec.references.filter((r) => typeof r === 'string'))] : [],
    };
  });

  const allocations = new Map();
  let remaining = maxBytes;

  // Phase 1: Critical sections (errors, security warnings, critical diagnostics)
  const criticals = normalized.filter((s) => s.critical).sort((a, b) => b.priority - a.priority || a.index - b.index);
  for (const sec of criticals) {
    if (remaining <= 0) {
      allocations.set(sec.id, 0);
      continue;
    }
    const grant = Math.min(sec.originalBytes, remaining);
    allocations.set(sec.id, grant);
    remaining -= grant;
  }

  // Phase 2: Iterative water-fill redistribution among non-critical sections
  let pool = normalized.filter((s) => !s.critical).sort((a, b) => b.priority - a.priority || a.index - b.index);
  while (pool.length > 0 && remaining > 0) {
    const share = Math.floor(remaining / pool.length);
    if (share <= 0) {
      for (const sec of pool) {
        if (remaining <= 0) break;
        const extra = Math.min(sec.originalBytes - (allocations.get(sec.id) || 0), remaining);
        if (extra > 0) {
          allocations.set(sec.id, (allocations.get(sec.id) || 0) + extra);
          remaining -= extra;
        }
      }
      break;
    }
    const nextPool = [];
    let progressed = false;
    for (const sec of pool) {
      const current = allocations.get(sec.id) || 0;
      const need = sec.originalBytes - current;
      if (need <= share) {
        allocations.set(sec.id, current + need);
        remaining -= need;
        progressed = true;
      } else {
        allocations.set(sec.id, current + share);
        remaining -= share;
        nextPool.push(sec);
        progressed = true;
      }
    }
    pool = nextPool;
    if (!progressed) break;
  }

  const outputSections = [];
  const omitted = [];
  const recoveryReferences = [];
  let consumedBytes = 0;
  let fullCount = 0;
  let partialCount = 0;

  for (const sec of normalized) {
    const budgetBytes = allocations.get(sec.id) || 0;
    if (budgetBytes <= 0 && sec.originalBytes > 0) {
      omitted.push({
        id: sec.id,
        originalBytes: sec.originalBytes,
        originalSha256: sec.originalSha256,
        references: sec.references,
        reason: 'BUDGET_EXHAUSTED',
      });
      for (const ref of sec.references) recoveryReferences.push(ref);
      continue;
    }
    if (sec.originalBytes <= budgetBytes) {
      consumedBytes += sec.originalBytes;
      fullCount += 1;
      outputSections.push({
        id: sec.id,
        status: 'FULL',
        text: sec.text,
        bytes: sec.originalBytes,
        originalBytes: sec.originalBytes,
        originalSha256: sec.originalSha256,
        references: sec.references,
      });
    } else {
      const marker = `\n<!-- AFYX-TRUNCATED: ${sec.originalBytes}B original; sha256=${sec.originalSha256.slice(0, 12)} -->`;
      const markerBytes = Buffer.byteLength(marker, 'utf8');
      if (budgetBytes <= markerBytes + 8) {
        omitted.push({
          id: sec.id,
          originalBytes: sec.originalBytes,
          originalSha256: sec.originalSha256,
          references: sec.references,
          reason: 'BUDGET_BELOW_MIN_SLICE',
        });
        for (const ref of sec.references) recoveryReferences.push(ref);
        continue;
      }
      const head = sliceUtf8Safe(sec.text, budgetBytes - markerBytes);
      const boundedText = head + marker;
      const actualBytes = Buffer.byteLength(boundedText, 'utf8');
      consumedBytes += actualBytes;
      partialCount += 1;
      outputSections.push({
        id: sec.id,
        status: 'PARTIAL',
        text: boundedText,
        bytes: actualBytes,
        originalBytes: sec.originalBytes,
        originalSha256: sec.originalSha256,
        references: sec.references,
      });
      omitted.push({
        id: sec.id,
        originalBytes: sec.originalBytes,
        retainedBytes: Buffer.byteLength(head, 'utf8'),
        originalSha256: sec.originalSha256,
        references: sec.references,
        reason: 'WATER_FILL_TRUNCATED',
      });
      for (const ref of sec.references) recoveryReferences.push(ref);
    }
  }

  return {
    contract: 'afyx-water-fill-budget-v1',
    budget: { maxBytes },
    metrics: {
      totalSections: normalized.length,
      fullCount,
      partialCount,
      omittedCount: omitted.length,
      consumedBytes,
      utilizationRatio: maxBytes > 0 ? Number((consumedBytes / maxBytes).toFixed(4)) : 0,
    },
    sections: outputSections,
    omitted,
    recoveryReferences: [...new Set(recoveryReferences)],
  };
}
