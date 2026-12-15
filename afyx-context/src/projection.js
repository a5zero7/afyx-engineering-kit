/**
 * ACO — bounded, recoverable projection of large structured tool output (TP03 Phase E).
 *
 * Runs inside the ACE reduction only, for a `normal` segment whose original has
 * just been stored behind a reference. Eligibility is positive and structural:
 * valid JSON, a uniform delimited table, path:line search results or prefixed log
 * lines. Anything else (prose, source, markdown, unknown shapes) is not projected.
 *
 * A projection never rewrites a record: kept line records are byte-exact copies and
 * kept JSON records are value-exact compact serializations (only when every number
 * round-trips), in original order; omitted records are counted and the full
 * original stays recoverable through the segment reference.
 */
import { AceError } from './errors.js';
import { parseDelimitedRows } from './massive-context.js';

export const PROJECTION_LIMITS = Object.freeze({
  minRecords: 8,
  defaultMaxChars: 4_000,
  minMaxChars: 256,
  maxMaxChars: 16_000,
  maxFocusTerms: 16,
  maxFocusChars: 128,
  maxRecordChars: 1_024,
  maxStructureChars: 2_097_152,
});

// Weaker anomaly signals that survive engine classification as `normal`. Records
// carrying them are always kept; if they cannot all be shown, nothing is projected.
const ANOMALY = /\b(?:WARN(?:ING|INGS)?|TIME[ -]?OUT|TIMED OUT|DEPRECATED|RETR(?:Y|IED|IES|YING)|SKIPPED|REFUSED|UNAVAILABLE|DEGRADED|BLOCKED|REJECTED|MISSING|INVALID|STALE|PARTIAL|TRUNCATED)\b/i;
const SEARCH_LINE = /^[^\s:]{1,1024}:\d{1,9}(?::\d{1,9})?[:-]/;
const LOG_LINE = /^\[?(?:\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}|\d{2}:\d{2}:\d{2}|(?:TRACE|DEBUG|INFO|NOTICE|WARN(?:ING)?|ERROR)\b)/i;

/** Validates and normalizes the optional `projection` request field. */
export function normalizeProjectionOption(value) {
  if (value === undefined || value === false) return null;
  if (value === true) return { focus: [], maxChars: PROJECTION_LIMITS.defaultMaxChars };
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new AceError('INVALID_INPUT', 'projection must be a boolean or an object');
  }
  const { focus = [], maxChars = PROJECTION_LIMITS.defaultMaxChars } = value;
  if (!Array.isArray(focus) || focus.length > PROJECTION_LIMITS.maxFocusTerms ||
      focus.some((term) => typeof term !== 'string' || term.trim() === '' || term.length > PROJECTION_LIMITS.maxFocusChars)) {
    throw new AceError('INVALID_INPUT', `projection.focus must hold at most ${PROJECTION_LIMITS.maxFocusTerms} non-empty strings of ${PROJECTION_LIMITS.maxFocusChars} characters`);
  }
  if (!Number.isSafeInteger(maxChars) || maxChars < PROJECTION_LIMITS.minMaxChars || maxChars > PROJECTION_LIMITS.maxMaxChars) {
    throw new AceError('INVALID_INPUT', `projection.maxChars must be an integer from ${PROJECTION_LIMITS.minMaxChars} to ${PROJECTION_LIMITS.maxMaxChars}`);
  }
  return { focus: focus.map((term) => term.toLowerCase()), maxChars };
}

function nonEmptyLines(text) {
  return text.split('\n').map((line) => (line.endsWith('\r') ? line.slice(0, -1) : line)).filter((line) => line.trim() !== '');
}

/**
 * True when JSON.parse would not preserve an object's keys in already-valid JSON text:
 * a repeated key (only the last survives) or an integer-like key (moved to the front).
 */
function hasUnfaithfulJsonKey(text) {
  const scopes = [];
  let index = 0;
  while (index < text.length) {
    const ch = text[index];
    if (ch === '"') {
      let end = index + 1;
      while (text[end] !== '"') end += text[end] === '\\' ? 2 : 1;
      let next = end + 1;
      while (next < text.length && ' \t\r\n'.includes(text[next])) next += 1;
      const scope = scopes.at(-1);
      if (text[next] === ':' && scope) {
        const key = JSON.parse(text.slice(index, end + 1));
        if (scope.has(key) || /^(?:0|[1-9]\d*)$/.test(key)) return true;
        scope.add(key);
      }
      index = end + 1;
      continue;
    }
    if (ch === '{') scopes.push(new Set());
    else if (ch === '[') scopes.push(null);
    else if (ch === '}' || ch === ']') scopes.pop();
    index += 1;
  }
  return false;
}

function jsonStructure(text) {
  const trimmed = text.trim();
  if (!(trimmed.startsWith('[') || trimmed.startsWith('{'))) return null;
  // Records are re-serialized, so every number literal must round-trip exactly
  // (no precision loss such as 64-bit ids, no 1.0 -> 1). Unknown source text fails closed.
  let faithful = true;
  let value;
  try {
    value = JSON.parse(trimmed, function revive(key, item, context) {
      if (typeof item === 'number' && (typeof context?.source !== 'string' || JSON.stringify(item) !== context.source)) faithful = false;
      return item;
    });
  } catch { return null; }
  if (!faithful || hasUnfaithfulJsonKey(trimmed)) return null;
  if (Array.isArray(value)) {
    return { kind: 'json', header: `JSON array of ${value.length} items`, records: value.map((item) => JSON.stringify(item)) };
  }
  if (!value || typeof value !== 'object') return null;
  // A wrapper object around one dominant array (e.g. {"symbol":…,"callers":[…]}).
  const arrays = Object.entries(value).filter(([, item]) => Array.isArray(item));
  const [key, list] = arrays.sort((a, b) => b[1].length - a[1].length)[0] ?? [];
  if (list && list.length >= PROJECTION_LIMITS.minRecords) {
    const wrapper = JSON.stringify({ ...value, [key]: `<${list.length} items below>` });
    return { kind: 'json', header: `JSON object ${wrapper}`, records: list.map((item) => JSON.stringify(item)) };
  }
  return { kind: 'json', header: `JSON object with ${Object.keys(value).length} keys`,
    records: Object.entries(value).map(([name, item]) => `${JSON.stringify(name)}: ${JSON.stringify(item)}`) };
}

function tableStructure(lines, text) {
  for (const delimiter of ['\t', ',', '|']) {
    if (!lines[0].includes(delimiter)) continue;
    let rows;
    if (delimiter === '|') {
      rows = lines.map((line) => line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|'));
    } else {
      try { rows = parseDelimitedRows(text.replace(/\r\n/g, '\n').replace(/\n+$/, ''), delimiter).filter((row) => row.some((cell) => cell.trim() !== '')); } catch { continue; }
      // A quoted field spanning lines would make line records unfaithful to rows.
      if (rows.length !== lines.length) continue;
    }
    const width = rows[0].length;
    // A header of short, non-empty, non-sentence cells separates tables from comma-bearing prose.
    const header = rows[0].map((cell) => cell.trim());
    const tabular = header.every((cell) => cell !== '' && cell.length <= 64 && !/[.!?]$/.test(cell));
    if (width >= 2 && tabular && rows.every((row) => row.length === width)) {
      return { kind: 'table', header: lines[0], records: lines.slice(1), headerIsRecord: true };
    }
  }
  return null;
}

/** Returns the structural shape of content, or null when it is not positively eligible. */
export function detectStructure(text) {
  if (text.length > PROJECTION_LIMITS.maxStructureChars) return null;
  const json = jsonStructure(text);
  if (json) return json.records.length >= PROJECTION_LIMITS.minRecords ? json : null;
  const lines = nonEmptyLines(text);
  if (lines.length < PROJECTION_LIMITS.minRecords + 1) return null;
  const share = (pattern) => lines.filter((line) => pattern.test(line)).length / lines.length;
  // Timestamps also look like path:line:, so log shape is decided first.
  if (share(LOG_LINE) >= 0.9) return { kind: 'log', header: null, records: lines };
  if (share(SEARCH_LINE) >= 0.9) return { kind: 'search', header: null, records: lines };
  return tableStructure(lines, text);
}

/**
 * Projects `text` into at most `maxChars` characters. Returns null (plain reference)
 * when the content is ineligible, an anomaly record cannot be shown, or nothing is saved.
 */
export function projectStructuredContent(text, { reference, focus = [], maxChars }) {
  const shape = detectStructure(text);
  if (!shape) return null;
  const { records } = shape;
  const keep = new Array(records.length).fill(false);
  const lengthOf = (index) => records[index].length + 1;
  const headerText = shape.header === null ? '' : `${shape.header}\n`;
  const summary = (shown, anomalies) => `[projection ${shape.kind}: ${shown} of ${records.length} records shown, ${records.length - shown} omitted, ${anomalies} anomalies kept; full original: ${reference}]\n`;
  // Reserve the widest possible summary and gap markers before choosing records.
  const gapCost = (count) => `… [${count} records omitted]\n`.length;
  // Every kept record may open one gap, plus one trailing gap.
  let budget = maxChars - summary(records.length, records.length).length - headerText.length - gapCost(records.length);
  if (budget <= 0) return null;
  const take = (index) => {
    if (keep[index] || records[index].length > PROJECTION_LIMITS.maxRecordChars) return false;
    const cost = lengthOf(index) + gapCost(records.length);
    if (cost > budget) return false;
    keep[index] = true;
    budget -= cost;
    return true;
  };
  let anomalies = 0;
  for (let index = 0; index < records.length; index += 1) {
    if (!ANOMALY.test(records[index])) continue;
    anomalies += 1;
    if (!take(index)) return null;
  }
  if (focus.length > 0) {
    for (let index = 0; index < records.length; index += 1) {
      const lower = records[index].toLowerCase();
      if (focus.some((term) => lower.includes(term))) take(index);
    }
  }
  for (let index = 0; index < records.length; index += 1) {
    if (!keep[index] && !take(index)) break;
  }
  const shown = keep.filter(Boolean).length;
  if (shown === records.length) return null;
  let body = '';
  let gap = 0;
  for (let index = 0; index < records.length; index += 1) {
    if (keep[index]) {
      if (gap) body += `… [${gap} records omitted]\n`;
      gap = 0;
      body += `${records[index]}\n`;
    } else {
      gap += 1;
    }
  }
  if (gap) body += `… [${gap} records omitted]\n`;
  const projected = `${summary(shown, anomalies)}${headerText}${body}`.replace(/\n$/, '');
  if (projected.length > maxChars || projected.length >= text.length) return null;
  return {
    text: projected,
    meta: { kind: shape.kind, totalRecords: records.length, shownRecords: shown, omittedRecords: records.length - shown, anomalies },
  };
}
