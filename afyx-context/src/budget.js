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
export function compressContextItems(items, budget = {}, { allowPartial = true } = {}) {
  const limits = {};
  for (const [key, fallback] of Object.entries(DEFAULT_CONTEXT_BUDGET)) {
    limits[key] = budget[key] ?? fallback;
    if (!Number.isSafeInteger(limits[key]) || limits[key] < 1) throw new Error(`Invalid context budget: ${key}`);
  }
  if (!Array.isArray(items) || items.some((item) => !item || typeof item.id !== 'string' || !item.id || typeof item.text !== 'string')) throw new Error('Context items require a non-empty id and text string');
  const admitted = [], truncated = [], omitted = [];
  const preservedReferences = new Set();
  let rendered = '';
  const measure = (text) => ({ bytes: estimateBytes(text), tokens: estimateTokens(text), lines: text ? text.split('\n').length : 0 });
  const fits = (text) => { const size = measure((admitted.length ? `${rendered}\n\n` : '') + text); return size.bytes <= limits.maxBytes && size.tokens <= limits.maxTokens && size.lines <= limits.maxLines; };
  for (const item of [...items].sort((a, b) => (b.priority || 0) - (a.priority || 0))) {
    let text = item.text, status = 'FULL';
    if (!fits(text)) {
      if (!allowPartial) {
        omitted.push({ id: item.id, originalBytes: estimateBytes(text), references: item.references || [] });
        continue;
      }
      const chars = Array.from(text);
      let low = 0, high = chars.length - 1, selected = null;
      // Slice code points so UTF-8 never contains a split surrogate.
      while (low <= high) {
        const keep = Math.floor((low + high) / 2), head = Math.ceil(keep / 2), tail = Math.floor(keep / 2);
        const candidate = chars.slice(0, head).join('') + `\n<!-- AFYX-TRUNCATED: ${chars.length - keep} characters omitted -->\n` + (tail ? chars.slice(-tail).join('') : '');
        if (fits(candidate)) { selected = candidate; low = keep + 1; } else high = keep - 1;
      }
      if (selected === null) { omitted.push({ id: item.id, originalBytes: estimateBytes(item.text), references: item.references || [] }); continue; }
      text = selected; status = 'PARTIAL'; truncated.push(item.id);
    }
    const references = Array.isArray(item.references) ? [...new Set(item.references.filter((ref) => typeof ref === 'string'))] : [];
    admitted.push({ id: item.id, text, status, references, originalBytes: estimateBytes(item.text), originalTokens: estimateTokens(item.text), ...(status === 'PARTIAL' ? { compressedBytes: estimateBytes(text) } : {}) });
    for (const reference of references) preservedReferences.add(reference);
    rendered += (admitted.length > 1 ? '\n\n' : '') + text;
  }
  const size = measure(rendered);
  return { contract: 'afyx-context-budget-v1', budget: limits,
    metrics: { totalOriginalItems: items.length, admittedItemsCount: admitted.length, truncatedItemsCount: truncated.length, omittedItemsCount: omitted.length, consumedBytes: size.bytes, consumedTokens: size.tokens, consumedLines: size.lines },
    admitted, truncated, omitted, preservedReferences: [...preservedReferences] };
}

function sliceUtf8Safe(text, maxBytes) {
  if (maxBytes <= 0 || !text) return '';
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text;
  const chars = Array.from(text);
  let low = 0;
  let high = chars.length;
  let best = '';
  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    const candidate = chars.slice(0, mid).join('');
    if (Buffer.byteLength(candidate, 'utf8') <= maxBytes) {
      best = candidate;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return best;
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
