/**
 * AFYX UI source reader (AUA-02).
 *
 * Bounded, dependency-free structural reader for HTML, JSX/TSX, Odoo XML and CSS/SCSS.
 * It keeps what UI assurance needs (elements, attributes, static text, CSS declarations,
 * local functions) and records dynamic values as dynamic instead of guessing them.
 * It never executes source and is not a conformance parser: malformed input is flagged.
 */
import { extname } from 'node:path';

const MAX_STEPS = 6_000_000;
const MAX_NODES = 20_000;
const MAX_DEPTH = 400;
const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);
const RAW_TEXT = new Set(['script', 'style', 'textarea', 'title']);
// Opening one of these closes a same-kind open sibling, unless a boundary element is in between.
const IMPLIED_END = {
  li: [['li'], ['ul', 'ol', 'menu']], option: [['option'], ['select', 'datalist', 'optgroup']],
  tr: [['tr', 'td', 'th'], ['table']], td: [['td', 'th'], ['tr', 'table']], th: [['td', 'th'], ['tr', 'table']],
  dt: [['dt', 'dd'], ['dl']], dd: [['dt', 'dd'], ['dl']],
  tbody: [['thead', 'tbody', 'tr', 'td', 'th'], ['table']], tfoot: [['thead', 'tbody', 'tr', 'td', 'th'], ['table']],
};
const TEMPLATE_EXPRESSION = /\{\{|\{%|<%|\$\{|#\{/;
const DYNAMIC_TEXT_ATTRIBUTES = new Set(['t-esc', 't-out', 't-raw', 't-field', 't-call', 't-slot', 't-component', 't-call-slot',
  'v-html', 'v-text', 'x-text', 'x-html', 'ng-bind', 'innerhtml', 'textcontent', 'dangerouslysetinnerhtml']);

const blank = (text) => !text.replace(/&(?:nbsp|#160|#xa0|ensp|emsp|thinsp|zwnj|zwj|#8203);/gi, ' ').replace(/[\s ​]+/gu, '');
export const isBlank = blank;

export function lineIndex(text) {
  const starts = [0];
  for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) starts.push(i + 1);
  return (offset) => {
    let lo = 0, hi = starts.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (starts[mid] <= offset) lo = mid; else hi = mid - 1; }
    return lo + 1;
  };
}

/** Framework spellings of one attribute collapse to its HTML name; bindings become dynamic. */
function normalizeAttribute(name, dialect) {
  const lower = name.toLowerCase();
  if (dialect === 'jsx') {
    if (name === 'className') return { name: 'class' };
    if (name === 'htmlFor') return { name: 'for' };
    return { name: lower };
  }
  let match;
  if (lower === 't-att' || lower === 'v-bind') return { spread: true };
  if ((match = /^t-attf?-(.+)$/.exec(lower))) return { name: match[1], dynamic: true };
  if ((match = /^t-on-([a-z]+)/.exec(lower))) return { name: 'on' + match[1] };
  if ((match = /^(?:@|v-on:)([a-z]+)/.exec(lower))) return { name: 'on' + match[1] };
  if ((match = /^\(([a-z]+)/.exec(lower))) return { name: 'on' + match[1] };
  if ((match = /^(?::|v-bind:)([\w-]+)/.exec(lower))) return { name: match[1], dynamic: true };
  if ((match = /^\[(?:attr\.)?([\w-]+)\]$/.exec(lower))) return { name: match[1], dynamic: true };
  return { name: lower };
}

function createNode(doc, { raw, offset, parent, component }) {
  const node = { raw, tag: raw.toLowerCase(), component, attrs: new Map(), spread: false, spreads: [], line: doc.lineOf(offset), offset,
    parent, children: [], content: [], dynamicContent: false };
  doc.nodes.push(node);
  if (parent) { parent.children.push(node); parent.content.push(node); }
  return node;
}

function setAttribute(node, rawName, value, dynamic, dialect, line) {
  const normalized = normalizeAttribute(rawName, dialect);
  if (normalized.spread) { node.spread = true; node.spreads.push(value ?? ''); return; }
  if (DYNAMIC_TEXT_ATTRIBUTES.has(normalized.name)) node.dynamicContent = true;
  if (node.attrs.has(normalized.name) && !normalized.dynamic) return;
  node.attrs.set(normalized.name, { value: value ?? '', dynamic: Boolean(dynamic || normalized.dynamic), bare: value === null, raw: rawName, line });
}

export class UiSourceLimit extends Error {}

function newDocument(text, kind) {
  let steps = 0;
  return { kind, text, nodes: [], styles: [], malformed: false, complete: false, lineOf: lineIndex(text),
    step(count = 1) {
      steps += count;
      if (steps > MAX_STEPS || this.nodes.length > MAX_NODES) throw new UiSourceLimit('UI_SOURCE_LIMIT');
    } };
}

/* ---------------------------------------------------------------- HTML and XML */

function parseMarkup(text, kind) {
  const doc = newDocument(text, kind);
  const xml = kind === 'xml';
  const stack = [];
  const top = () => stack[stack.length - 1] ?? null;
  const addText = (value, offset) => {
    const parent = top();
    if (!parent || !value) return;
    if (TEMPLATE_EXPRESSION.test(value)) {
      parent.dynamicContent = true;
      value = value.replace(/\{\{[\s\S]*?\}\}|\{%[\s\S]*?%\}|<%[\s\S]*?%>/g, ' ');
    }
    if (!blank(value)) parent.content.push({ text: value, offset });
  };
  let i = 0;
  while (i < text.length) {
    doc.step();
    const open = text.indexOf('<', i);
    if (open === -1) { addText(text.slice(i), i); break; }
    if (open > i) addText(text.slice(i, open), i);
    if (text.startsWith('<!--', open)) {
      const end = text.indexOf('-->', open + 4);
      if (end === -1) { doc.malformed = true; break; }
      i = end + 3; continue;
    }
    if (text.startsWith('<![CDATA[', open)) {
      const end = text.indexOf(']]>', open + 9);
      if (end === -1) { doc.malformed = true; break; }
      addText(text.slice(open + 9, end), open); i = end + 3; continue;
    }
    if (text.startsWith('<%', open)) {
      const end = text.indexOf('%>', open + 2);
      if (top()) top().dynamicContent = true;
      i = end === -1 ? text.length : end + 2; continue;
    }
    if (text[open + 1] === '!' || text[open + 1] === '?') {
      const end = text.indexOf('>', open); i = end === -1 ? text.length : end + 1; continue;
    }
    const close = /^<\/([A-Za-z][\w:.-]*)\s*>?/.exec(text.slice(open, open + 160));
    if (close) {
      const name = xml ? close[1] : close[1].toLowerCase();
      let at = stack.length - 1;
      while (at >= 0 && (xml ? stack[at].raw : stack[at].tag) !== name) at--;
      if (at < 0) doc.malformed = true;
      else { if (at !== stack.length - 1) doc.malformed ||= !stack.slice(at + 1).every((node) => IMPLIED_END[node.tag] || node.tag === 'p'); stack.length = at; }
      i = open + close[0].length; continue;
    }
    const start = /^<([A-Za-z][\w:.-]*)/.exec(text.slice(open, open + 160));
    if (!start) { addText('<', open); i = open + 1; continue; }
    const raw = start[1], tag = raw.toLowerCase();
    if (!xml && IMPLIED_END[tag]) {
      const [closes, boundary] = IMPLIED_END[tag];
      let at = stack.length - 1;
      while (at >= 0 && !boundary.includes(stack[at].tag) && !closes.includes(stack[at].tag)) at--;
      if (at >= 0 && closes.includes(stack[at].tag)) {
        while (at > 0 && closes.includes(stack[at - 1].tag)) at--;
        stack.length = at;
      }
    }
    if (stack.length > MAX_DEPTH) throw new UiSourceLimit('UI_SOURCE_LIMIT');
    const node = createNode(doc, { raw, offset: open, parent: top(), component: xml ? /^[A-Z]/.test(raw) : raw.includes('-') });
    let at = open + start[0].length, selfClosing = false, ended = false;
    while (at < text.length) {
      doc.step();
      const skip = /^[\s]+/.exec(text.slice(at, at + 4096));
      if (skip) { at += skip[0].length; continue; }
      if (text[at] === '>') { at++; ended = true; break; }
      if (text[at] === '/' && text[at + 1] === '>') { at += 2; selfClosing = true; ended = true; break; }
      if (text[at] === '/') { at++; continue; }
      if (text[at] === '<') { doc.malformed = true; ended = true; break; }
      if (text.startsWith('{{', at) || text.startsWith('{%', at)) {
        const end = text.indexOf(text[at + 1] === '{' ? '}}' : '%}', at);
        node.spread = true; at = end === -1 ? text.length : end + 2; continue;
      }
      const name = /^[^\s=>/]+/.exec(text.slice(at, at + 512));
      if (!name) { at++; continue; }
      const nameAt = at;
      at += name[0].length;
      const equals = /^\s*=\s*/.exec(text.slice(at, at + 512));
      let value = null;
      if (equals) {
        at += equals[0].length;
        const quote = text[at];
        if (quote === '"' || quote === "'") {
          const end = text.indexOf(quote, at + 1);
          if (end === -1) { doc.malformed = true; value = ''; at = text.length; }
          else { value = text.slice(at + 1, end); at = end + 1; }
        } else {
          const bare = /^[^\s>]+/.exec(text.slice(at, at + 4096));
          value = bare ? bare[0] : ''; at += value.length;
        }
      }
      setAttribute(node, name[0], value, value !== null && TEMPLATE_EXPRESSION.test(value), kind, doc.lineOf(nameAt));
    }
    if (!ended) doc.malformed = true;
    i = at;
    if (selfClosing && (xml || VOID.has(tag) || node.component || inSvg(node))) continue;
    if (!xml && VOID.has(tag)) continue;
    if (!xml && RAW_TEXT.has(tag)) {
      const end = text.slice(i).search(new RegExp(`</${tag}\\s*>`, 'i'));
      const body = end === -1 ? text.slice(i) : text.slice(i, i + end);
      if (tag === 'style') doc.styles.push({ text: body, line: doc.lineOf(i) });
      else if (tag === 'script') node.script = { text: body, line: doc.lineOf(i) };
      else if (!blank(body)) node.content.push({ text: body, offset: i });
      if (end === -1) { doc.malformed = true; break; }
      i += end + /^<\/[^>]*>/.exec(text.slice(i + end))[0].length; continue;
    }
    stack.push(node);
  }
  if (stack.length) doc.malformed ||= stack.some((node) => !IMPLIED_END[node.tag] && !['p', 'html', 'body'].includes(node.tag));
  if (!xml) doc.complete = doc.nodes.some((node) => node.tag === 'html' || node.tag === 'body');
  return doc;
}

function inSvg(node) {
  for (let current = node; current; current = current.parent) if (current.tag === 'svg') return true;
  return false;
}

/* ---------------------------------------------------------------- JavaScript and JSX */

const EXPRESSION_PREFIX = new Set([...'(,=:[!&|?{};>+']);
const EXPRESSION_WORDS = new Set(['return', 'default', 'case', 'yield', 'await', 'typeof', 'in', 'of', 'else', 'do']);

/** Returns the offset after a string, template, comment or regex starting at `i`, or -1. */
function skipLiteral(text, i, previous, word, onHole) {
  const c = text[i];
  if (c === '"' || c === "'") {
    let j = i + 1;
    while (j < text.length && text[j] !== c && text[j] !== '\n') j += text[j] === '\\' ? 2 : 1;
    return Math.min(text.length, j + 1);
  }
  if (c === '`') {
    let j = i + 1;
    while (j < text.length && text[j] !== '`') {
      if (text[j] === '\\') { j += 2; continue; }
      if (text[j] === '$' && text[j + 1] === '{') { j = onHole(j + 2); continue; }
      j++;
    }
    return Math.min(text.length, j + 1);
  }
  if (c !== '/') return -1;
  if (text[i + 1] === '/') { const end = text.indexOf('\n', i); return end === -1 ? text.length : end; }
  if (text[i + 1] === '*') { const end = text.indexOf('*/', i + 2); return end === -1 ? text.length : end + 2; }
  if (!previous || EXPRESSION_PREFIX.has(previous) || EXPRESSION_WORDS.has(word)) {
    let j = i + 1, inClass = false;
    while (j < text.length && text[j] !== '\n') {
      if (text[j] === '\\') { j += 2; continue; }
      if (text[j] === '[') inClass = true;
      else if (text[j] === ']') inClass = false;
      else if (text[j] === '/' && !inClass) return j + 1;
      j++;
    }
  }
  return -1;
}

function literalValue(expression) {
  const text = expression.trim();
  let match;
  if ((match = /^(["'])((?:\\.|(?!\1)[^\\])*)\1$/s.exec(text))) return match[2];
  if ((match = /^`([^`$\\]*)`$/s.exec(text))) return match[1];
  if (/^-?\d+(?:\.\d+)?$/.test(text) || text === 'true' || text === 'false') return text;
  return null;
}

/** What remains of a child expression once its JSX elements are replaced by a marker. */
function residualIsElementsOnly(residual) {
  const text = residual.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '').trim();
  const value = '\\(?\\s*(?:\u0001|null|undefined|false)\\s*\\)?';
  return new RegExp(`^${value}$`).test(text)
    || new RegExp(`&&\\s*${value}$`).test(text) && !/["'`]/.test(text.slice(text.lastIndexOf('&&')))
    || new RegExp(`\\?\\s*${value}\\s*:\\s*${value}$`).test(text)
    || new RegExp(`=>\\s*(?:\\{[\\s\\S]*return\\s*)?${value}\\s*;?\\s*\\}?\\s*\\)$`).test(text);
}

function parseScript(text) {
  const doc = newDocument(text, 'jsx');

  // Walks JavaScript until the matching closer (or EOF); elements found become children of `parent`.
  function code(i, closer, parent, ranges, depth) {
    if (depth > MAX_DEPTH) throw new UiSourceLimit('UI_SOURCE_LIMIT');
    const nesting = [];
    let previous = '', word = '';
    while (i < text.length) {
      doc.step();
      const c = text[i];
      if (/\s/.test(c)) { i++; continue; }
      const literal = skipLiteral(text, i, previous, word, (at) => code(at, '}', parent, null, depth + 1));
      if (literal !== -1) {
        if (!(c === '/' && (text[i + 1] === '/' || text[i + 1] === '*'))) { previous = '"'; word = ''; }
        i = literal; continue;
      }
      if (!nesting.length && c === closer) return i + 1;
      if (c === '<' && /[A-Za-z>]/.test(text[i + 1] ?? '') && (!previous || EXPRESSION_PREFIX.has(previous) || EXPRESSION_WORDS.has(word))) {
        const nodeCount = doc.nodes.length, childCount = parent?.children.length, contentCount = parent?.content.length;
        const end = element(i, parent, depth + 1);
        if (end !== -1) { ranges?.push([i, end]); i = end; previous = ')'; word = ''; continue; }
        doc.nodes.length = nodeCount;
        if (parent) { parent.children.length = childCount; parent.content.length = contentCount; }
      }
      if (/[A-Za-z_$]/.test(c)) {
        const match = /^[\w$]+/.exec(text.slice(i, i + 256));
        word = match[0]; previous = 'a'; i += word.length; continue;
      }
      if (c === '(' || c === '[' || c === '{') nesting.push(c);
      else if (c === ')' || c === ']' || c === '}') nesting.pop();
      previous = c; word = ''; i++;
    }
    return i;
  }

  function element(open, parent, depth) {
    if (depth > MAX_DEPTH) throw new UiSourceLimit('UI_SOURCE_LIMIT');
    const start = /^<([A-Za-z][\w.:-]*)?/.exec(text.slice(open, open + 256));
    const raw = start[1] ?? '';
    let at = open + start[0].length;
    const fragment = raw === '';
    const node = fragment ? parent : createNode(doc, { raw, offset: open, parent, component: /^[A-Z]|\./.test(raw) });
    let selfClosing = false;
    for (;;) {
      if (at >= text.length) return -1;
      doc.step();
      const c = text[at];
      if (/\s/.test(c)) { at++; continue; }
      if (c === '>') { at++; break; }
      if (c === '/' && text[at + 1] === '>') { at += 2; selfClosing = true; break; }
      if (c === '/' && (text[at + 1] === '*' || text[at + 1] === '/')) { at = skipLiteral(text, at, '', '', (n) => n); continue; }
      if (c === '{') {
        const from = at + 1;
        at = code(from, '}', null, null, depth + 1);
        if (node) { node.spread = true; node.spreads.push(text.slice(from, at - 1)); }
        continue;
      }
      if (c === '<' && raw && !node.attrs.size) { // Explicit type arguments: <Table<Row> ...>
        const end = text.indexOf('>', at); if (end === -1) return -1; at = end + 1; continue;
      }
      const name = /^[A-Za-z_][\w:.-]*/.exec(text.slice(at, at + 256));
      if (!name || fragment) return -1;
      if (name[0] === 'extends') return -1;
      const nameAt = at;
      at += name[0].length;
      const equals = /^\s*=\s*/.exec(text.slice(at, at + 256));
      let value = null, dynamic = false;
      if (equals) {
        at += equals[0].length;
        if (text[at] === '"' || text[at] === "'") {
          const end = text.indexOf(text[at], at + 1);
          if (end === -1) return -1;
          value = text.slice(at + 1, end); at = end + 1;
        } else if (text[at] === '{') {
          const end = code(at + 1, '}', null, null, depth + 1);
          const expression = text.slice(at + 1, end - 1).trim();
          const fixed = literalValue(expression);
          value = fixed ?? expression; dynamic = fixed === null; at = end;
        } else return -1;
      }
      setAttribute(node, name[0], value, dynamic, 'jsx', doc.lineOf(nameAt));
    }
    if (selfClosing) return at;
    let textStart = at;
    const flush = (end) => {
      const value = text.slice(textStart, end);
      if (node && !blank(value)) node.content.push({ text: value, offset: textStart });
    };
    while (at < text.length) {
      doc.step();
      const c = text[at];
      if (c === '{') {
        flush(at);
        const ranges = [];
        const end = code(at + 1, '}', node, ranges, depth + 1);
        const expression = text.slice(at + 1, end - 1);
        const fixed = literalValue(expression);
        if (node) {
          if (fixed !== null) { if (!blank(fixed) && !/^(?:true|false)$/.test(fixed)) node.content.push({ text: fixed, offset: at }); }
          else if (expression.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '').trim()) {
            let residual = '', from = at + 1;
            for (const [a, b] of ranges) { residual += text.slice(from, a) + '\u0001'; from = b; }
            residual += text.slice(from, end - 1);
            if (!ranges.length || !residualIsElementsOnly(residual)) node.dynamicContent = true;
          }
        }
        at = end; textStart = at; continue;
      }
      if (c === '<') {
        if (text[at + 1] === '/') {
          const close = /^<\/\s*([\w.:-]*)\s*>/.exec(text.slice(at, at + 256));
          flush(at);
          if (!close) { doc.malformed = true; return text.length; }
          if (close[1] === raw) return at + close[0].length;
          doc.malformed = true;
          for (let up = node?.parent; up; up = up.parent) if (up.raw === close[1]) return at;
          at += close[0].length; textStart = at; continue;
        }
        if (/[A-Za-z>]/.test(text[at + 1] ?? '')) {
          flush(at);
          const end = element(at, node, depth + 1);
          if (end === -1) return -1;
          at = end; textStart = at; continue;
        }
      }
      at++;
    }
    flush(at);
    doc.malformed = true;
    return /^[A-Z]$/.test(raw) ? -1 : at; // `<T>(value)` is a generic, not an element.
  }

  code(0, null, null, null, 0);
  return doc;
}

/** Blanks comments, and unless `keepStrings` also strings and regexes; offsets are preserved. */
export function maskScript(text, { keepStrings = false } = {}) {
  const out = text.split(''); // UTF-16 units, so offsets stay valid for any input
  const blankOut = (a, b) => { for (let k = a; k < b; k++) if (out[k] !== '\n') out[k] = ' '; };
  const run = (i, closer) => {
    let previous = '', word = '', depth = 0;
    while (i < text.length) {
      const c = text[i];
      if (/\s/.test(c)) { i++; continue; }
      let hidden = i;
      const comment = c === '/' && (text[i + 1] === '/' || text[i + 1] === '*');
      const hide = keepStrings && !comment ? () => {} : blankOut;
      const end = skipLiteral(text, i, previous, word, (at) => { hide(hidden, at); const next = run(at, '}'); hidden = next - 1; return next; });
      if (end !== -1) { hide(hidden, end); if (!comment) { previous = '"'; word = ''; } i = end; continue; }
      if (depth === 0 && c === closer) return i + 1;
      if (c === '{') depth++; else if (c === '}') depth--;
      if (/[\w$]/.test(c)) { word = /^[\w$]+/.exec(text.slice(i, i + 256))[0]; previous = 'a'; i += word.length; continue; }
      previous = c; word = ''; i++;
    }
    return i;
  };
  run(0, null);
  return out.join('');
}

/** Closing position of every bracket, found in one pass so unbalanced input stays linear. */
export function bracketPairs(masked) {
  const pairs = new Map(), open = { '{': [], '(': [], '[': [] }, closes = { '}': '{', ')': '(', ']': '[' };
  for (let i = 0; i < masked.length; i++) {
    const c = masked[i];
    if (open[c]) open[c].push(i);
    else if (closes[c] && open[closes[c]].length) pairs.set(open[closes[c]].pop(), i);
  }
  return pairs;
}

/** Named functions with their parameters and body text, plus imported and declared names. */
export function readFunctions(text) {
  const masked = maskScript(text);
  const lineOf = lineIndex(text), pairs = bracketPairs(masked);
  const functions = new Map(), imports = new Map(), declared = new Set();
  const add = (name, at, paramsAt, arrow) => {
    if (functions.has(name)) return;
    let params = '', cursor = paramsAt;
    if (masked[cursor] === '(') {
      const end = pairs.get(cursor);
      if (end === undefined) return;
      params = text.slice(cursor + 1, end); cursor = end + 1;
    } else { const simple = /^[\w$]+/.exec(masked.slice(cursor, cursor + 128)); params = simple?.[0] ?? ''; cursor += params.length; }
    let open;
    if (arrow) {
      const match = /^\s*(?::[^=]*?)?=>\s*/.exec(masked.slice(cursor, cursor + 512));
      if (!match) return;
      open = cursor + match[0].length;
    } else {
      open = masked.indexOf('{', cursor);
      if (open === -1 || /[;)]/.test(masked.slice(cursor, open))) return;
    }
    let end;
    if (masked[open] === '{') end = (pairs.get(open) ?? -1) + 1;
    else {
      let depth = 0; end = open;
      while (end < masked.length) {
        const c = masked[end];
        if ('([{'.includes(c)) depth++;
        else if (')]}'.includes(c)) { if (--depth < 0) break; }
        else if (depth === 0 && (c === ';' || c === ',' || (c === '\n' && !/^\s*[.?:&|+]/.test(masked.slice(end + 1, end + 80))))) break;
        end++;
      }
    }
    if (end <= open) return;
    functions.set(name, { name, line: lineOf(at), params: params.trim(), body: text.slice(open, end), maskedBody: masked.slice(open, end) });
  };
  for (const m of masked.matchAll(/\bfunction\s*\*?\s+([\w$]+)\s*(?:<[^>(]*>)?\s*\(/g)) add(m[1], m.index, m.index + m[0].length - 1, false);
  for (const m of masked.matchAll(/(?:\b(?:const|let|var)\s+|,\s*|^[ \t]*(?:static\s+)?)([\w$]+)\s*(?::[^=\n]+)?=\s*(?:(?:React\s*\.\s*)?useCallback\s*(?:<[^(]*>)?\(\s*)?(?:async\b\s*)?(?:function\s*\*?\s*[\w$]*\s*(\()|(?:<[^>(]*>\s*)?(\(|[\w$]+\s*=>))/gm)) {
    const at = m[2] ? m.index + m[0].length - 1 : m.index + m[0].length - m[3].length;
    add(m[1], m.index, at, !m[2]);
  }
  for (const m of masked.matchAll(/^[ \t]+(?:(?:async|static|public|private|protected)\s+)*([\w$]+)\s*\([^)]*\)\s*(?::[^{\n]+)?\{/gm)) {
    if (!/^(?:if|for|while|switch|catch|function|return|with)$/.test(m[1])) add(m[1], m.index, m.index + m[0].indexOf('('), false);
  }
  for (const m of text.matchAll(/^[ \t]*import\s+(?:type\s+)?([^;'"]+?)\s+from\s*['"]([^'"]+)['"]/gm)) {
    const [, clause, source] = m;
    const named = /\{([^}]*)\}/.exec(clause);
    for (const part of named ? named[1].split(',') : []) {
      const entry = /^\s*(?:type\s+)?([\w$]+)(?:\s+as\s+([\w$]+))?\s*$/.exec(part);
      if (entry) imports.set(entry[2] ?? entry[1], { source, imported: entry[1] });
    }
    for (const part of clause.replace(/\{[^}]*\}/, '').split(',')) {
      const entry = /^\s*(?:\*\s+as\s+)?([\w$]+)\s*$/.exec(part);
      if (entry) imports.set(entry[1], { source, imported: part.includes('*') ? '*' : 'default' });
    }
  }
  for (const m of masked.matchAll(/\b(?:const|let|var)\s+([\w$]+)/g)) declared.add(m[1]);
  for (const m of masked.matchAll(/,\s*([\w$]+)\s*=(?![=>])/g)) declared.add(m[1]); // const a = 1, b = 2
  const bind = (from, to) => {
    for (const m of masked.slice(from, to).matchAll(/([\w$]+)\s*(?=[,}\])=?:]|$)/g)) declared.add(m[1]);
  };
  for (const m of masked.matchAll(/\b(?:const|let|var)\s+(?=[[{])/g)) {
    const at = m.index + m[0].length;
    if (pairs.has(at)) bind(at + 1, pairs.get(at));
  }
  for (const m of masked.matchAll(/\b(?:function|class)\s*\*?\s+([\w$]+)/g)) declared.add(m[1]);
  // Parameters of every function, including callbacks that have no name of their own.
  const openings = new Map([...pairs].map(([from, to]) => [to, from]));
  for (const m of masked.matchAll(/\bfunction\b[^(){}]{0,200}\(/g)) { const at = m.index + m[0].length - 1; if (pairs.has(at)) bind(at + 1, pairs.get(at)); }
  for (const m of masked.matchAll(/(?:([\w$]+)|\))[ \t]*(?::[^=(){};\n]{1,120})?=>/g)) {
    if (m[1]) declared.add(m[1]);
    else if (openings.has(m.index)) bind(openings.get(m.index) + 1, m.index);
  }
  for (const fn of functions.values()) for (const name of fn.params.match(/[\w$]+/g) ?? []) declared.add(name);
  return { functions, imports, declared, masked };
}

/* ---------------------------------------------------------------- CSS and SCSS */

function splitTopLevel(text, separator) {
  const parts = [];
  let depth = 0, from = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '(' || text[i] === '[') depth++;
    else if (text[i] === ')' || text[i] === ']') depth--;
    else if (text[i] === separator && depth === 0) { parts.push(text.slice(from, i)); from = i + 1; }
  }
  parts.push(text.slice(from));
  return parts.map((part) => part.trim()).filter(Boolean);
}

/** Flat rule list. Each rule keeps its resolved selectors, enclosing at-rules and own declarations. */
export function parseStyles(text, { scss = false, lineOffset = 1 } = {}) {
  const clean = text.replace(scss ? /\/\*[\s\S]*?\*\/|(?<![:\w'"(])\/\/[^\n]*/g : /\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));
  const lineOf = lineIndex(clean);
  const rules = [];
  const stack = [{ selectors: [], at: [], declarations: [], line: lineOffset }];
  let from = 0, quote = '', paren = 0, steps = 0;
  const declare = (end) => {
    const chunk = clean.slice(from, end);
    const offset = from + (/^\s*/.exec(chunk)[0].length);
    const match = /^\s*([$\w-]+)\s*:\s*([\s\S]+?)\s*$/.exec(chunk);
    if (match) stack.at(-1).declarations.push({ property: match[1].toLowerCase(), value: match[2], line: lineOf(offset) + lineOffset - 1 });
  };
  for (let i = 0; i < clean.length; i++) {
    if (++steps > MAX_STEPS) throw new UiSourceLimit('UI_SOURCE_LIMIT');
    const c = clean[i];
    if (quote) { if (c === '\\') i++; else if (c === quote || c === '\n') quote = ''; continue; }
    if (c === '"' || c === "'") { quote = c; continue; }
    if (c === '(') { paren++; continue; }
    if (c === ')') { paren = Math.max(0, paren - 1); continue; }
    if (paren) continue;
    if (c === ';') { declare(i); from = i + 1; continue; }
    if (c === '{') {
      if (clean[i - 1] === '#') { const end = clean.indexOf('}', i); if (end !== -1) i = end; continue; }
      const prelude = clean.slice(from, i).trim();
      const parent = stack.at(-1);
      const line = lineOf(from + /^\s*/.exec(clean.slice(from, i))[0].length) + lineOffset - 1;
      const rule = prelude.startsWith('@')
        ? { selectors: parent.selectors, at: [...parent.at, prelude], declarations: [], line }
        : { selectors: splitTopLevel(prelude, ',').flatMap((own) => parent.selectors.length
          ? parent.selectors.map((base) => own.includes('&') ? own.replaceAll('&', base) : `${base} ${own}`) : [own]).slice(0, 256),
        at: parent.at, declarations: [], line };
      if (stack.length > MAX_DEPTH) throw new UiSourceLimit('UI_SOURCE_LIMIT');
      stack.push(rule); rules.push(rule); from = i + 1; continue;
    }
    if (c === '}') { declare(i); if (stack.length > 1) stack.pop(); from = i + 1; }
  }
  return { rules, malformed: stack.length !== 1 };
}

/* ---------------------------------------------------------------- Entry point */

const ODOO_ROOTS = new Set(['odoo', 'openerp', 'data', 'templates']);

/**
 * Read one UI source file. The dialect comes from verified structure: an XML file is Odoo only
 * when its root says so, and a script is JSX only when elements were actually parsed.
 */
export function readUiSource(text, path) {
  if (typeof text !== 'string') throw new TypeError('text must be a string');
  const ext = extname(String(path)).toLowerCase();
  const base = { path, ext, status: 'SUPPORTED', reason: null, dialect: null, nodes: [], styles: [], complete: false, malformed: false, script: null };
  try {
    if (ext === '.css' || ext === '.scss') {
      const { rules, malformed } = parseStyles(text, { scss: ext === '.scss' });
      return { ...base, dialect: 'css', styles: rules, malformed };
    }
    if (ext === '.html' || ext === '.htm') {
      const doc = parseMarkup(text, 'html');
      const sheets = doc.styles.map((style) => parseStyles(style.text, { lineOffset: style.line }));
      return { ...base, dialect: 'html', nodes: doc.nodes, styles: sheets.flatMap((sheet) => sheet.rules), complete: doc.complete,
        malformed: doc.malformed || sheets.some((sheet) => sheet.malformed), lineOf: doc.lineOf };
    }
    if (ext === '.xml') {
      const doc = parseMarkup(text, 'xml');
      const root = doc.nodes[0];
      if (!root || !ODOO_ROOTS.has(root.raw)) return { ...base, status: 'UNSUPPORTED', reason: 'UNVERIFIED_XML_DIALECT' };
      return { ...base, dialect: 'odoo', nodes: doc.nodes, malformed: doc.malformed, lineOf: doc.lineOf };
    }
    if (['.jsx', '.tsx', '.js', '.ts', '.mjs', '.cjs', '.mts'].includes(ext)) {
      const typed = ext === '.ts' || ext === '.mts'; // `<T>value` casts make JSX illegal in plain TypeScript.
      const doc = typed ? { nodes: [], malformed: false } : parseScript(text);
      const script = readFunctions(text);
      return { ...base, dialect: doc.nodes.length ? 'jsx' : 'script', nodes: doc.nodes, malformed: doc.malformed, script, lineOf: lineIndex(text) };
    }
  } catch (error) {
    if (error instanceof UiSourceLimit || error instanceof RangeError) return { ...base, status: 'BLOCKED', reason: 'UI_SOURCE_LIMIT' };
    throw error;
  }
  return { ...base, status: 'UNSUPPORTED', reason: 'UNSUPPORTED_UI_LANGUAGE' };
}
