/**
 * AFYX semantic wiring integrity (AUA-03).
 *
 * Compares what the interface is connected to before and after a change: handlers, routes, form
 * fields, validation, API calls, component props, test ids and Odoo view bindings. Elements are
 * paired across the whole scope, so moving or restyling them is not a difference.
 *
 * It proves only what static source proves. No difference means "no structural difference found",
 * never functional equivalence.
 */
import { maskScript, bracketPairs, readFunctions, readUiSource } from './afyx-ui-source.mjs';

export const UI_WIRING_CONTRACT = 'AfyxUiWiring/v1';
export const WIRING_VERSION = '1.0.0';
export const WIRING_KINDS = Object.freeze(['handler', 'handler-body', 'route', 'field', 'validation', 'api', 'props', 'test-id',
  'odoo-field', 'odoo-button', 'odoo-inherit', 'odoo-access', 'csrf']);

const MAX_FILES = 128;
const MAX_FILE_CHARS = 256 * 1024;
const MAX_TOTAL_CHARS = 8 * 1024 * 1024;
const MAX_ELEMENTS = 4000;
const MAX_DIFFERENCES = 512;
const CONTROLS = new Set(['input', 'select', 'textarea']);
const FIELD_COMPONENT = /(?:Input|Field|Select|Checkbox|Radio|TextArea|Textarea|Switch|Picker|Autocomplete)$/;
const VALIDATION = ['type', 'required', 'pattern', 'min', 'max', 'minlength', 'maxlength', 'step', 'novalidate', 'formnovalidate'];
const TEST_ID = ['data-testid', 'data-test-id', 'data-test', 'data-cy', 'data-qa'];
const BINDINGS = ['value', 'checked', 'defaultvalue', 'defaultchecked', 't-model', 'v-model', 'ng-model'];
const VISUAL_PROPS = new Set(['class', 'classname', 'classes', 'style', 'sx', 'css', 'variant', 'size', 'color', 'key', 'id', 'elevation', 'spacing', 'align', 'justify', 'gap', 'padding', 'margin', 'fullwidth', 'rounded', 'icon', 'theme', 'as']);
const TEXT_PROPS = new Set(['label', 'title', 'subtitle', 'heading', 'description', 'placeholder', 'text', 'alt', 'caption', 'helpertext', 'tooltip', 'aria-label']);
const ODOO_BEHAVIOUR = ['readonly', 'required', 'invisible', 'domain', 'context', 'options', 'attrs', 'states', 'column_invisible', 'on_change'];
const ODOO_BUTTON = ['type', 'context', 'confirm', 'special', 'args', 'invisible', 'attrs', 'states'];
const CSRF_NAMES = new Set(['csrf_token', 'csrfmiddlewaretoken', '_token', 'authenticity_token']);
const PRINCIPAL = ['field', 'odoo-button', 'odoo-field', 'odoo-inherit', 'route', 'handler', 'props', 'validation', 'test-id', 'odoo-access', 'csrf'];
/** An addition of these on an existing element changes behaviour; other additions are only listed. */
const ADDITION_MATTERS = new Set(['validation', 'odoo-access', 'odoo-field', 'odoo-button', 'odoo-inherit']);

const API_CALL = /(?<![\w$.])(?:fetch|axios(?:\s*\.\s*\w+)?|(?:\$|jQuery)\s*\.\s*(?:ajax|get|post|getJSON)|(?:this\s*\.\s*)?(?:\w+\s*\.\s*)?(?:api|client|http|apiClient|httpClient)\s*\.\s*(?:get|post|put|patch|delete|request)|(?:this\s*\.\s*)?(?:env\s*\.\s*services\s*\.\s*)?(?:orm\s*\.\s*\w+|rpc|jsonrpc)|navigator\s*\.\s*sendBeacon|new\s+(?:EventSource|WebSocket))\s*(?:<[^>()]*>)?\s*\(/g;
const ROUTE_CALL = /(?<![\w$.])(?:navigate|redirect|(?:this\s*\.\s*)?(?:props\s*\.\s*)?(?:router|history|navigation)\s*\.\s*(?:push|replace|navigate)|(?:window\s*\.\s*)?location\s*\.\s*(?:assign|replace))\s*\(/g;
const ROUTE_ASSIGN = /(?<![\w$.])(?:window\s*\.\s*)?location(?:\s*\.\s*href)?\s*=(?!=)\s*/g;
const LISTENER = /(?:[\w$.]+|\))\s*\.\s*(?:addEventListener|on)\s*\(\s*(?=["'`])/g;
const ID_LOOKUP = /getElementById\(\s*["']([^"']+)["']\s*\)|querySelector(?:All)?\(\s*["']#([\w-]+)["']\s*\)|\$\(\s*["']#([\w-]+)["']\s*\)/g;

/** Formatting differences (whitespace, quotes, trailing commas, arrow parentheses) are not changes. */
export function normalizeExpression(text) {
  const source = String(text).replace(/&quot;/g, '"').replace(/&apos;|&#39;/g, "'").replace(/&amp;/g, '&').replace(/&gt;/g, '>').replace(/&lt;/g, '<');
  const clean = maskScript(source, { keepStrings: true }), masked = maskScript(source);
  let out = '';
  for (let i = 0; i < clean.length; i++) {
    const c = clean[i];
    if (/\s/.test(c) && masked[i] === c) {
      let j = i;
      while (j < clean.length && /\s/.test(clean[j]) && /\s/.test(masked[j]) && !/["'`]/.test(source[j])) j++;
      if (j === i) j = i + 1;
      if (/[\w$]/.test(out.at(-1) ?? '') && /[\w$]/.test(clean[j] ?? '')) out += ' ';
      i = j - 1; continue;
    }
    out += c;
  }
  return out.replace(/'((?:[^'"\\\n]|\\.)*)'/g, '"$1"').replace(/,(?=[)\]}])/g, '').replace(/;(?=\}|$)/g, '').replace(/\(([\w$]+)\)=>/g, '$1=>').trim();
}

const simpleReference = (text) => /^(?:this\.)?[\w$]+(?:\??\.[\w$]+)*$/.test(text);
/** Static enough to say what changed: a literal, a reference, or a function written in place. */
const readable = (fact) => !fact.dynamic || (fact.kind === 'handler' && (simpleReference(fact.value) || /^(?:async\b\s*)?(?:function\b|\([^()]*\)=>|[\w$]+=>|\(\{[^()]*\}\)=>)/.test(fact.value) && !/\[[^\]]*\]\(/.test(fact.value)));
const called = (text) => [...maskScript(text).matchAll(/(?<![.\w$])([\w$]+)\s*\(/g)].map((match) => match[1])
  .filter((name) => !/^(?:if|for|while|switch|catch|function|return|async|await|typeof)$/.test(name));

/** Local names a handler expression depends on. */
function targetsOf(expression) {
  const text = expression.trim();
  const direct = /^(?:this\s*\.\s*)?([\w$]+)(?:\s*\.\s*bind\s*\([^)]*\))?$/.exec(text);
  if (direct) return [{ name: direct[1], member: /^this\b/.test(text) }];
  const members = [...maskScript(text).matchAll(/\bthis\s*\.\s*([\w$]+)\s*\(/g)].map((match) => ({ name: match[1], member: true }));
  return [...called(text).map((name) => ({ name, member: false })), ...members];
}

const text = (node) => {
  const parts = [];
  const visit = (current, depth) => {
    for (const part of current.content) {
      if (typeof part.text === 'string') parts.push(part.text);
      else if (depth < 12) visit(part, depth + 1);
    }
  };
  visit(node, 0);
  return (parts.join(' ') || node.attrs.get('aria-label')?.value || node.attrs.get('string')?.value || '').replace(/\s+/g, ' ').trim().slice(0, 120).toLowerCase();
};
const ancestor = (node, test) => { for (let up = node.parent; up; up = up.parent) if (test(up)) return up; return null; };

function readElement(node, doc) {
  const facts = new Map();
  const value = (name) => node.attrs.get(name);
  const put = (slot, kind, entry, extra = {}) => {
    if (!entry) return;
    const raw = entry.bare ? 'true' : entry.value;
    facts.set(slot, { slot, kind, raw, value: normalizeExpression(raw) || raw.trim(), dynamic: entry.dynamic === true, attribute: entry.raw, line: node.line, ...extra });
  };
  const { tag, component } = node;
  const odoo = doc.dialect === 'odoo';
  if (tag === 'input' && CSRF_NAMES.has(value('name')?.value)) return facts; // judged on its form
  const locator = odoo && value('position') && tag !== 'xpath';
  if (odoo && node.parent?.tag === 'record' && tag === 'field') {
    if (value('name')?.value === 'inherit_id') put('inherit', 'odoo-inherit', value('ref') ?? value('eval'));
    if (/^groups?_ids?$/.test(value('name')?.value ?? '')) put('groups', 'odoo-access', value('eval') ?? value('ref'));
    return facts;
  }
  if (node.spreads.length) put('spread', 'props', { value: node.spreads.join(', '), dynamic: true, raw: '...' });
  for (const name of TEST_ID) if (value(name)) { put('test-id', 'test-id', value(name)); break; }
  for (const [name, entry] of node.attrs) {
    if (/^on[a-z]/.test(name) && (!component || /^(?:on[A-Z]|@|v-on|t-on|\()/.test(entry.raw)) && name !== 'on_change') put(`handler:${name.slice(2)}`, 'handler', { ...entry, dynamic: entry.dynamic || odoo });
  }
  if (odoo) {
    put('groups', 'odoo-access', value('groups'));
    put('inherit', 'odoo-inherit', value('inherit_id') ?? value('t-inherit'));
    put('output', 'odoo-field', value('t-field') ?? value('t-esc') ?? value('t-out') ?? value('t-raw'), { dynamic: false });
    if (tag === 'xpath') { put('xpath', 'odoo-inherit', value('expr')); put('position', 'odoo-inherit', value('position')); return facts; }
    if (locator) {
      put('position', 'odoo-inherit', value('position'));
      put('locator', 'odoo-inherit', { value: `${tag}[${value('name')?.value ?? ''}]`, raw: 'locator' });
      return facts;
    }
    if (tag === 'field') {
      put('field', 'odoo-field', value('name'));
      for (const name of ODOO_BEHAVIOUR) put(`field@${name}`, 'odoo-field', value(name));
      return facts;
    }
    if (tag === 'button' && (['object', 'action'].includes(value('type')?.value) || value('special') || ancestor(node, (up) => up.tag === 'record'))) {
      put('button', 'odoo-button', value('name'));
      for (const name of ODOO_BUTTON) put(`button@${name}`, 'odoo-button', value(name));
      return facts;
    }
    if (tag === 'template' || tag === 't') return facts;
    for (const name of ['invisible', 'attrs', 'states']) put(`node@${name}`, 'odoo-field', value(name));
  }
  const href = value('href');
  if ((tag === 'a' || component) && href && href.value.trim() !== '#' && !/^\s*javascript:/i.test(href.value)) put('route', 'route', href);
  if (component && value('to')) put('route', 'route', value('to'));
  if (component && /Route$/.test(node.raw) && value('path')) put('route', 'route', value('path'));
  if (tag === 'form' && !component) {
    put('route', 'route', value('action'));
    if (value('method')) put('method', 'route', { ...value('method'), value: value('method').value.toLowerCase() });
    put('validation@novalidate', 'validation', value('novalidate'));
  }
  if (value('formaction')) put('formaction', 'route', value('formaction'));
  const control = (CONTROLS.has(tag) && !component) || (component && FIELD_COMPONENT.test(node.raw));
  const type = value('type')?.value.toLowerCase();
  if (control) {
    put('field', 'field', value('name'));
    if (!['submit', 'button', 'reset'].includes(type)) {
      for (const name of BINDINGS) put(`field@${name}`, 'field', value(name));
    }
    for (const name of VALIDATION) if (!(name === 'type' && type === 'text')) put(`validation@${name}`, 'validation', value(name));
  } else if (tag === 'button' && !component) {
    put('field', 'field', value('name'));
    if (ancestor(node, (up) => up.tag === 'form')) put('validation@type', 'validation', value('type') ?? null);
  } else if (tag === 'option' && !component) put('field@value', 'field', value('value'));
  if (component) {
    for (const [name, entry] of node.attrs) {
      if (facts.has('route') && ['href', 'to', 'path'].includes(name)) continue;
      if (/^on[a-z]/.test(name) || TEST_ID.includes(name) || VISUAL_PROPS.has(name) || name.startsWith('aria-')) continue;
      if (TEXT_PROPS.has(name) && !entry.dynamic) continue;
      if (control && (name === 'name' || BINDINGS.includes(name) || VALIDATION.includes(name))) continue;
      put(`props@${name}`, 'props', entry);
    }
  }
  return facts;
}

function callsIn(source, masked, pairs) {
  const calls = [];
  const scan = (pattern, kind) => {
    for (const match of masked.matchAll(pattern)) {
      const open = match.index + match[0].length - 1, end = pairs.get(open);
      if (end === undefined || /\bfunction\s+$/.test(masked.slice(Math.max(0, match.index - 12), match.index))) continue;
      calls.push({ kind, at: match.index, end: end + 1, callee: normalizeExpression(masked.slice(match.index, open)), args: source.slice(open + 1, end) });
    }
  };
  scan(API_CALL, 'api');
  scan(ROUTE_CALL, 'route');
  for (const match of masked.matchAll(ROUTE_ASSIGN)) {
    const at = match.index + match[0].length, end = at + /^[^;\n}]*/.exec(source.slice(at))[0].length;
    calls.push({ kind: 'route', at: match.index, end, callee: 'location=', args: source.slice(at, end) });
  }
  return calls.sort((a, b) => a.at - b.at).filter((call, index, all) => !index || call.at >= all[index - 1].end || call.kind !== all[index - 1].kind);
}

/** Removes API and navigation calls, which are compared on their own. */
function withoutCalls(source) {
  const masked = maskScript(source), calls = callsIn(source, masked, bracketPairs(masked));
  let out = '', from = 0;
  for (const call of calls) { if (call.at < from) continue; out += `${source.slice(from, call.at)}\u0002${call.kind}`; from = call.end; }
  return normalizeExpression(out + source.slice(from));
}

function readSide(files, side) {
  if (!Array.isArray(files) || files.length > MAX_FILES) throw new TypeError('UI_WIRING_SCOPE_LIMIT');
  let total = 0;
  const model = { side, docs: new Map(), elements: [], calls: [], methods: new Set(), hasPython: false, incomplete: [], lookups: new Map(), spreads: new Map(), ids: new Set(), dynamicIds: false };
  for (const file of files) {
    if (typeof file?.path !== 'string' || typeof file.content !== 'string') throw new TypeError('UI_WIRING_FILE_INVALID');
    const { path, content } = file;
    if (model.docs.has(path)) throw new TypeError('UI_WIRING_DUPLICATE_PATH');
    total += content.length;
    if (content.length > MAX_FILE_CHARS || total > MAX_TOTAL_CHARS) {
      model.docs.set(path, { status: 'BLOCKED', reason: 'UI_WIRING_SIZE_LIMIT', content }); continue;
    }
    if (/\.py$/i.test(path)) {
      model.hasPython = true;
      for (const match of content.matchAll(/^[ \t]+(?:async\s+)?def\s+(\w+)\s*\(/gm)) model.methods.add(match[1]);
      model.docs.set(path, { status: 'SUPPORTED', dialect: 'python', content }); continue;
    }
    const doc = readUiSource(content, path);
    doc.content = content;
    model.docs.set(path, doc);
    if (doc.status !== 'SUPPORTED') continue;
    if (doc.malformed) model.incomplete.push(path);
    const scripts = doc.script ? [{ text: content, line: 1 }] : doc.nodes.filter((node) => node.script && !/json|template/i.test(node.attrs.get('type')?.value ?? '')).map((node) => node.script);
    doc.local = doc.script ?? readFunctions(scripts.map((script) => script.text).join('\n;\n'));
    for (const script of scripts) readScript(script, path);
    for (const node of doc.nodes) {
      const id = node.attrs.get('id');
      if (id?.dynamic || node.spread) model.dynamicIds = true; else if (id) model.ids.add(id.value);
      const facts = readElement(node, doc);
      if (node.spread) { const key = `${path}:${node.tag}`; model.spreads.set(key, (model.spreads.get(key) ?? 0) + 1); }
      if (node.tag === 'form' && !node.component && node.attrs.get('method')?.value.toLowerCase() === 'post') {
        const inside = doc.nodes.filter((item) => item !== node && ancestor(item, (up) => up === node));
        const present = inside.some((item) => CSRF_NAMES.has(item.attrs.get('name')?.value)) || /\{%\s*csrf_token|csrf_field|@csrf/.test(content.slice(node.offset, (node.offset + 4000)));
        const dynamic = inside.some((item) => item.attrs.has('t-call') || item.dynamicContent && item.tag === 't');
        facts.set('csrf', { slot: 'csrf', kind: 'csrf', raw: present ? 'csrf_token' : '', value: present ? 'PRESENT' : 'ABSENT', dynamic: !present && dynamic, attribute: 'csrf_token', line: node.line });
      }
      if (facts.size) {
        const strong = [TEST_ID.map((name) => node.attrs.get(name)?.value).find(Boolean), id?.value, node.attrs.get('name')?.value && `${node.attrs.get('name').value}=${['radio', 'checkbox'].includes(node.attrs.get('type')?.value) ? node.attrs.get('value')?.value ?? '' : ''}`];
        model.elements.push({ path, node, tag: node.raw, line: node.line, facts, spread: node.spread, label: text(node), strong,
          signature: JSON.stringify([...facts.values()].map((fact) => [fact.slot, fact.value]).sort()), mate: null });
      }
    }
  }
  if (model.elements.length > MAX_ELEMENTS) throw new TypeError('UI_WIRING_ELEMENT_LIMIT');
  return model;

  function readScript(script, path) {
    const lineAt = (offset) => script.line + (script.text.slice(0, offset).match(/\n/g)?.length ?? 0);
    const masked = maskScript(script.text), pairs = bracketPairs(masked);
    for (const call of callsIn(script.text, masked, pairs)) {
      const raw = script.text.slice(call.at, call.end), first = call.args.trim();
      if (!first) continue;
      const argument = /^(["'`])([^"'`]*)\1/.exec(first);
      model.calls.push({ kind: call.kind, path, line: lineAt(call.at), callee: call.callee, raw, value: normalizeExpression(raw), argument: argument?.[2] ?? null, dynamic: !/^["'`{]/.test(first), mate: null });
    }
    const clean = maskScript(script.text, { keepStrings: true });
    for (const match of clean.matchAll(LISTENER)) {
      const open = clean.indexOf('(', match.index + match[0].lastIndexOf('(')), end = pairs.get(open);
      if (end === undefined || !/["'`]\s*,/.test(clean.slice(open, end))) continue;
      const raw = script.text.slice(open + 1, end);
      const listener = raw.slice(raw.indexOf(',') + 1).trim();
      model.calls.push({ kind: 'handler', path, line: lineAt(match.index), callee: normalizeExpression(script.text.slice(match.index, open)) + raw.slice(0, raw.indexOf(',')), raw: listener, value: normalizeExpression(listener), argument: null, dynamic: false, mate: null });
    }
    for (const match of clean.matchAll(ID_LOOKUP)) model.lookups.set(match[1] ?? match[2] ?? match[3], { path, line: lineAt(match.index) });
  }
}

/** Pairs elements by the strongest evidence first. Counts or names alone never prove equality. */
function pairElements(before, after) {
  const open = (list) => list.filter((item) => !item.mate);
  const equalFacts = (a, b) => { let n = 0; for (const [slot, fact] of a.facts) if (b.facts.get(slot)?.value === fact.value) n++; return n; };
  const sharedSlots = (a, b) => [...a.facts.keys()].some((slot) => b.facts.has(slot));
  const pass = (keysOf, accept = sharedSlots) => {
    const index = new Map();
    for (const item of open(after)) for (const key of keysOf(item)) { if (!index.has(key)) index.set(key, []); index.get(key).push(item); }
    for (const item of open(before)) {
      let best = null, score = -1;
      for (const key of keysOf(item)) for (const other of (index.get(key) ?? []).slice(0, 400)) {
        if (other.mate || !accept(item, other)) continue;
        const points = equalFacts(item, other) * 4 + (other.path === item.path ? 2 : 0) + (other.tag === item.tag ? 1 : 0);
        if (points > score) { best = other; score = points; }
      }
      if (best) { item.mate = best; best.mate = item; }
    }
  };
  const strong = (item) => item.strong.flatMap((key, index) => key ? [`${index}:${key}`] : []);
  pass((item) => [JSON.stringify([item.signature, item.label, item.strong])]);
  pass((item) => [JSON.stringify([item.signature, item.strong.filter(Boolean)])], (a, b) => strong(a).length > 0 && sharedSlots(a, b));
  pass((item) => strong(item));
  pass((item) => item.label ? [item.label] : []);
  pass((item) => [item.signature]);
  pass((item) => [...item.facts.values()].map((fact) => JSON.stringify([fact.slot, fact.value])), (a, b) => equalFacts(a, b) > 0);
  pass((item) => [JSON.stringify([item.path, item.node.tag, [...item.facts.keys()].filter((slot) => !slot.includes('@')).sort()])]);
}

function pairCalls(before, after) {
  for (const key of [(c) => [c.kind, c.value, c.callee, c.path], (c) => [c.kind, c.value, c.callee], (c) => [c.kind, c.callee, c.argument ?? c.value], (c) => [c.kind, c.argument ?? c.value], (c) => [c.kind, c.callee, c.path], (c) => [c.kind, c.path]]) {
    const index = new Map();
    for (const call of after) if (!call.mate) { const k = JSON.stringify(key(call)); if (!index.has(k)) index.set(k, []); index.get(k).push(call); }
    for (const call of before) {
      if (call.mate) continue;
      const other = index.get(JSON.stringify(key(call)))?.shift();
      if (other) { call.mate = other; other.mate = call; }
    }
  }
}

const forms = (fact, value) => {
  if (value === null || value === undefined) return [];
  return [value, `${fact.attribute ?? ''}=${JSON.stringify(value)}`, `${fact.attribute ?? ''}=${value}`, `${fact.attribute ?? ''}={${value}}`, `{${value}}`, JSON.stringify(value)].map(normalizeExpression);
};

/**
 * Compare wiring of `baseline` and `candidate` file sets ({ path, content }).
 * `authorizedChanges`: [{ kind, from, to }] approved by the caller. `protectedInvariants`:
 * [{ kind, value }] that must survive; neither authorization nor redesign waives them.
 */
export function compareUiWiring({ baseline, candidate, authorizedChanges = [], protectedInvariants = [] } = {}) {
  for (const [list, name] of [[authorizedChanges, 'authorizedChanges'], [protectedInvariants, 'protectedInvariants']]) {
    if (!Array.isArray(list) || list.length > 256 || list.some((item) => !WIRING_KINDS.includes(item?.kind))) throw new TypeError(`UI_WIRING_INVALID_${name.toUpperCase()}`);
  }
  const before = readSide(baseline, 'baseline'), after = readSide(candidate, 'candidate');
  pairElements(before.elements, after.elements);
  pairCalls(before.calls, after.calls);
  const differences = [], additions = [], unresolved = [];
  const add = (classification, kind, from, to, extra = {}) => differences.push({ classification, kind,
    from: from ? { path: from.path, line: from.line, text: from.text } : null, to: to ? { path: to.path, line: to.line, text: to.text } : null, ...extra });
  const place = (owner, fact) => ({ path: owner.path, line: fact.line ?? owner.line, text: fact.raw });
  const partial = (path) => after.incomplete.includes(path);

  const knows = (model, path, { name, member }) => {
    const local = model.docs.get(path)?.local;
    const dialect = model.docs.get(path)?.dialect;
    if (local && (local.functions.has(name) || (!member && (local.imports.has(name) || local.declared.has(name))))) return true;
    // Inline HTML handlers and OWL templates resolve in the scripts of the scope, not in their own file.
    return dialect !== 'jsx' && dialect !== 'script' && [...model.docs.values()].some((doc) => doc.local?.functions.has(name));
  };
  const bodyOf = (model, path, name) => {
    const own = model.docs.get(path)?.local?.functions.get(name);
    if (own) return { path, fn: own };
    const imported = model.docs.get(path)?.local?.imports.get(name);
    for (const [other, doc] of model.docs) {
      if (imported && !other.replace(/\.[^.]+$/, '').endsWith(imported.source.replace(/^(?:\.{1,2}\/|@\/|~\/)+/, '').replace(/\.[cm]?[jt]sx?$/, ''))) continue;
      if (!imported && doc.dialect !== 'script') continue;
      const fn = doc.local?.functions.get(imported && imported.imported !== 'default' ? imported.imported : name);
      if (fn) return { path: other, fn };
    }
    return null;
  };
  const bodyKey = (found) => found && `${normalizeExpression(found.fn.params)}=>${withoutCalls(found.fn.body)}`;

  function handlerChange(from, to, oldFact, newFact) {
    const oldTargets = targetsOf(oldFact.raw);
    const broken = targetsOf(newFact.raw).find((target) => !knows(after, to.path, target)
      && (knows(before, from.path, target) || (oldTargets.length === 1 && !target.member && knows(before, from.path, oldTargets[0]) && !GLOBALS.has(target.name))));
    if (broken) {
      // A name still bound in a form this reader does not follow is a doubt, not proof.
      const bound = new RegExp(`(?<![.\\w$])${broken.name.replaceAll('$', '\\$')}\\s*(?:=(?![=>])|:|\\([^()]*\\)\\s*\\{)`).test(after.docs.get(to.path)?.local?.masked ?? '');
      add(bound || partial(to.path) ? 'AMBIGUOUS' : 'VERIFIED_REGRESSION', 'handler', place(from, oldFact), place(to, newFact), { reason: 'HANDLER_TARGET_MISSING', target: broken.name });
      return;
    }
    if (oldFact.value === newFact.value) return;
    const newTargets = targetsOf(newFact.raw);
    if (withoutCalls(oldFact.raw) === withoutCalls(newFact.raw)) return; // reported as an api or route change
    const renamed = oldTargets.length === 1 && newTargets.length === 1 && oldTargets[0].name !== newTargets[0].name
      && bodyKey(bodyOf(before, from.path, oldTargets[0].name)) !== null
      && bodyKey(bodyOf(before, from.path, oldTargets[0].name)) === bodyKey(bodyOf(after, to.path, newTargets[0].name));
    const classification = renamed || !readable(oldFact) || !readable(newFact) ? 'AMBIGUOUS' : 'STRUCTURAL_CANDIDATE';
    add(classification, 'handler', place(from, oldFact), place(to, newFact), renamed ? { reason: 'RENAMED_WITH_IDENTICAL_BODY' } : {});
  }

  for (const from of before.elements) {
    const to = from.mate;
    if (!to) {
      const lost = [...from.facts.values()].filter((fact) => !(fact.kind === 'csrf' && fact.value === 'ABSENT'));
      const main = lost.sort((a, b) => PRINCIPAL.indexOf(a.kind) - PRINCIPAL.indexOf(b.kind) || a.slot.length - b.slot.length)[0];
      if (!main || !after.docs.has(from.path) && after.docs.size === 0) continue;
      // A new spread on the same kind of element may now supply the attributes that disappeared.
      const key = `${from.path}:${from.node.tag}`, spread = (after.spreads.get(key) ?? 0) > (before.spreads.get(key) ?? 0);
      add(partial(from.path) || spread ? 'AMBIGUOUS' : 'STRUCTURAL_CANDIDATE', main.kind, place(from, main), null,
        { reason: 'ELEMENT_REMOVED', ...(lost.length > 1 ? { alsoLost: lost.slice(1).map((fact) => `${fact.kind}:${fact.raw}`.slice(0, 120)) } : {}) });
      continue;
    }
    for (const [slot, oldFact] of from.facts) {
      const newFact = to.facts.get(slot);
      if (slot === 'csrf') {
        if (oldFact.value === 'PRESENT' && newFact?.value === 'ABSENT') add(newFact.dynamic || partial(to.path) ? 'AMBIGUOUS' : 'VERIFIED_REGRESSION', 'csrf', place(from, oldFact), { path: to.path, line: to.line, text: null });
        continue;
      }
      if (!newFact) {
        add((to.spread && !from.spread) || partial(to.path) ? 'AMBIGUOUS' : 'STRUCTURAL_CANDIDATE', oldFact.kind, place(from, oldFact), { path: to.path, line: to.line, text: null });
        continue;
      }
      if (oldFact.kind === 'handler') { handlerChange(from, to, oldFact, newFact); continue; }
      const method = slot === 'button' && from.node.attrs.get('type')?.value === 'object';
      if (method && before.hasPython && after.hasPython && before.methods.has(oldFact.value) && oldFact.value === newFact.value && !after.methods.has(newFact.value)) {
        add('VERIFIED_REGRESSION', 'odoo-button', place(from, oldFact), place(to, newFact), { reason: 'BUTTON_METHOD_MISSING', target: newFact.value });
        continue;
      }
      if (oldFact.value === newFact.value && oldFact.dynamic === newFact.dynamic) continue;
      const clear = readable(oldFact) && readable(newFact) && oldFact.dynamic === newFact.dynamic;
      add(clear ? 'STRUCTURAL_CANDIDATE' : 'AMBIGUOUS', oldFact.kind, place(from, oldFact), place(to, newFact));
    }
    for (const [slot, fact] of to.facts) {
      if (from.facts.has(slot)) continue;
      if (ADDITION_MATTERS.has(fact.kind)) add(from.spread && !to.spread ? 'AMBIGUOUS' : 'STRUCTURAL_CANDIDATE', fact.kind, { path: from.path, line: from.line, text: null }, place(to, fact));
      else if (fact.kind !== 'csrf') additions.push({ kind: fact.kind, ...place(to, fact) });
    }
  }
  for (const to of after.elements) if (!to.mate) for (const fact of to.facts.values()) if (fact.kind !== 'csrf') additions.push({ kind: fact.kind, ...place(to, fact) });

  for (const from of before.calls) {
    const to = from.mate, old = { path: from.path, line: from.line, text: from.raw };
    if (!to) { add(partial(from.path) ? 'AMBIGUOUS' : 'STRUCTURAL_CANDIDATE', from.kind, old, null); continue; }
    const now = { path: to.path, line: to.line, text: to.raw };
    if (from.kind === 'handler') { handlerChange(from, to, { ...from, kind: 'handler' }, { ...to, kind: 'handler' }); continue; }
    if (from.value === to.value) continue;
    add(from.dynamic || to.dynamic ? 'AMBIGUOUS' : 'STRUCTURAL_CANDIDATE', from.kind, old, now, { argument: [from.argument, to.argument] });
  }
  for (const to of after.calls) if (!to.mate) additions.push({ kind: to.kind, path: to.path, line: to.line, text: to.raw });

  // Bodies of functions that a surviving handler still reaches on both sides.
  const visited = new Set();
  const follow = (fromPath, toPath, name, depth) => {
    const old = bodyOf(before, fromPath, name), now = bodyOf(after, toPath, name);
    if (!old) {
      const imported = before.docs.get(fromPath)?.local?.imports.get(name);
      if (imported) unresolved.push({ kind: 'handler-body', path: fromPath, target: name, reason: 'IMPORTED_TARGET_OUT_OF_SCOPE' });
      return;
    }
    const key = `${old.path}:${old.fn.name}`;
    if (!now || visited.has(key) || depth > 6) return;
    visited.add(key);
    if (bodyKey(old) !== bodyKey(now)) {
      add(partial(now.path) ? 'AMBIGUOUS' : 'STRUCTURAL_CANDIDATE', 'handler-body', { path: old.path, line: old.fn.line, text: name }, { path: now.path, line: now.fn.line, text: name }, { target: name, body: [old.fn.body, now.fn.body] });
    }
    const inner = targetsOf(`(()=>${old.fn.body})`);
    for (const target of inner) if (target.name !== name) follow(old.path, now.path, target.name, depth + 1);
  };
  for (const from of before.elements) {
    if (!from.mate) continue;
    for (const [slot, fact] of from.facts) {
      const next = from.mate.facts.get(slot);
      if (fact.kind !== 'handler' || !next) continue;
      const kept = new Set(targetsOf(next.raw).map((target) => target.name));
      for (const target of targetsOf(fact.raw)) if (kept.has(target.name)) follow(from.path, from.mate.path, target.name, 0);
    }
  }
  for (const from of before.calls) if (from.kind === 'handler' && from.mate) for (const target of targetsOf(from.raw)) follow(from.path, from.mate.path, target.name, 0);

  if (!after.dynamicIds) {
    for (const [id, at] of after.lookups) {
      if (before.lookups.has(id) && before.ids.has(id) && !after.ids.has(id)) add('STRUCTURAL_CANDIDATE', 'handler', { ...before.lookups.get(id), text: `#${id}` }, { ...at, text: null }, { reason: 'SCRIPT_TARGET_ID_MISSING' });
    }
  }
  unsupported();
  authorize();
  protect();
  const limited = differences.length > MAX_DIFFERENCES;
  const order = ['VERIFIED_REGRESSION', 'UNSUPPORTED', 'AMBIGUOUS', 'STRUCTURAL_CANDIDATE', 'AUTHORIZED_CHANGE'];
  differences.sort((a, b) => order.indexOf(a.classification) - order.indexOf(b.classification));
  const counts = Object.fromEntries(order.map((name) => [name, differences.filter((item) => item.classification === name).length]));
  for (const item of differences) { delete item.body; delete item.argument; }
  return {
    contract: UI_WIRING_CONTRACT, version: WIRING_VERSION,
    status: counts.VERIFIED_REGRESSION ? 'REGRESSION' : differences.length > counts.AUTHORIZED_CHANGE ? 'REVIEW_REQUIRED' : differences.length ? 'AUTHORIZED_CHANGES_ONLY' : 'NO_STRUCTURAL_DIFFERENCE',
    differences: limited ? differences.slice(0, MAX_DIFFERENCES) : differences, omittedDifferences: limited ? differences.length - MAX_DIFFERENCES : 0,
    counts, additions: additions.slice(0, 64), additionCount: additions.length,
    unresolved: unresolved.slice(0, 64), unresolvedCount: unresolved.length,
    coverage: { baselineElements: before.elements.length, candidateElements: after.elements.length, malformed: after.incomplete, pythonMethodsChecked: before.hasPython && after.hasPython },
    graphUsed: false,
    limitation: 'STATIC_SOURCE_ONLY: conditional rendering, imported targets outside the scope and server-side authorization are not proven.',
  };

  function unsupported() {
    for (const [path, old] of before.docs) {
      const now = after.docs.get(path);
      if (old.status === 'SUPPORTED' && (!now || now.status === 'SUPPORTED')) continue;
      if (now && old.content === now.content) continue;
      const hints = new Set();
      if (now && old.status === 'UNSUPPORTED' && old.content.length < MAX_FILE_CHARS && now.content.length < MAX_FILE_CHARS) {
        // Lexical hint only: it names which kind of wiring text changed, not whether behaviour did.
        const read = (content) => readUiSource(content, `${path}.html`);
        const list = (doc) => doc.nodes.flatMap((node) => [...readElement(node, doc).values()].map((fact) => JSON.stringify([fact.kind, fact.slot, fact.value]))).sort();
        const a = list(read(old.content)), b = list(read(now.content));
        for (const entry of [...a.filter((item) => !b.includes(item)), ...b.filter((item) => !a.includes(item))]) hints.add(JSON.parse(entry)[0]);
      }
      for (const kind of hints.size ? hints : [null]) add('UNSUPPORTED', kind, { path, line: 1, text: null }, now ? { path, line: 1, text: null } : null, { reason: now?.reason ?? old.reason });
    }
  }

  function authorize() {
    const rules = authorizedChanges.map((rule) => ({ ...rule, used: false }));
    const texts = (item, side) => {
      const entry = side ? item.to : item.from;
      const values = entry?.text === null || entry?.text === undefined ? [] : forms({}, entry.text);
      if (item.argument?.[side] != null) values.push(...forms({}, item.argument[side]));
      if (item.body) values.push(normalizeExpression(item.body[side]));
      if (entry?.text) for (const fact of (side ? after : before).elements.filter((element) => element.path === entry.path && element.line === entry.line).flatMap((element) => [...element.facts.values()])) if (fact.raw === entry.text) values.push(...forms(fact, entry.text));
      return values;
    };
    const matches = (expected, item, side) => expected === null || expected === undefined ? !(side ? item.to : item.from)?.text : texts(item, side).includes(normalizeExpression(expected));
    const usable = (kind) => differences.filter((item) => item.kind === kind && ['STRUCTURAL_CANDIDATE', 'AMBIGUOUS'].includes(item.classification));
    for (const rule of rules) {
      const hit = usable(rule.kind).find((item) => matches(rule.from, item, 0) && matches(rule.to, item, 1));
      if (hit) { hit.classification = 'AUTHORIZED_CHANGE'; rule.used = true; continue; }
      if (rule.from !== null && rule.from !== undefined) continue;
      const at = additions.findIndex((item) => item.kind === rule.kind && forms({}, item.text).includes(normalizeExpression(rule.to)));
      if (at !== -1) { const [item] = additions.splice(at, 1); add('AUTHORIZED_CHANGE', item.kind, null, item); rule.used = true; }
    }
    for (const rule of rules) if (!rule.used) unresolved.push({ kind: rule.kind, reason: 'AUTHORIZATION_NOT_MATCHED' });
  }

  function protect() {
    for (const invariant of protectedInvariants) {
      const wanted = normalizeExpression(invariant.value);
      const holds = (model) => invariant.kind === 'handler-body' ? [...model.docs.values()].some((doc) => doc.local?.functions.has(wanted)) ? 1 : 0
        : [...model.elements.flatMap((element) => [...element.facts.values()]), ...model.calls].filter((fact) => fact.kind === invariant.kind && fact.value !== 'ABSENT' && satisfies(fact)).length;
      const satisfies = (fact) => forms(fact, fact.raw).includes(wanted) || fact.argument === invariant.value || fact.attribute?.toLowerCase() === wanted.toLowerCase()
        || (fact.kind === 'handler' && targetsOf(fact.raw).some((target) => target.name === wanted)) || (fact.kind === 'csrf' && fact.value === 'PRESENT');
      const had = holds(before), has = holds(after);
      if (!had) { unresolved.push({ kind: invariant.kind, reason: 'INVARIANT_NOT_IN_BASELINE', target: invariant.value }); continue; }
      const touched = differences.filter((item) => item.kind === invariant.kind && item.from?.text != null
        && satisfies({ kind: item.kind, raw: item.from.text, value: item.from.text, argument: item.argument?.[0], attribute: attributeOf(item) })
        && !(item.to?.text != null && satisfies({ kind: item.kind, raw: item.to.text, value: item.to.text, argument: item.argument?.[1] }) && item.kind !== 'handler-body'));
      if (has >= had && invariant.kind !== 'handler-body') continue;
      if (touched.length) for (const item of touched) { item.classification = 'VERIFIED_REGRESSION'; item.reason = 'PROTECTED_INVARIANT_VIOLATED'; }
      else if (has < had) add('VERIFIED_REGRESSION', invariant.kind, { ...locate(invariant, satisfies), text: invariant.value }, null, { reason: 'PROTECTED_INVARIANT_VIOLATED' });
    }
  }
  function attributeOf(item) {
    return before.elements.find((element) => element.path === item.from.path && element.line === item.from.line)?.facts.values().find((fact) => fact.kind === item.kind && fact.raw === item.from.text)?.attribute;
  }
  function locate(invariant, satisfies) {
    for (const element of before.elements) for (const fact of element.facts.values()) if (fact.kind === invariant.kind && satisfies(fact)) return { path: element.path, line: element.line };
    return { path: before.docs.keys().next().value ?? '', line: 1 };
  }
}

const GLOBALS = new Set(['alert', 'confirm', 'prompt', 'fetch', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Number', 'String', 'Boolean', 'parseInt', 'parseFloat',
  'requestAnimationFrame', 'queueMicrotask', 'encodeURIComponent', 'decodeURIComponent', 'Date', 'Promise', 'Array', 'Object', 'JSON', 'Math', 'require', 'import', 'event', 'window', 'document', 'history', 'location', 'navigator', 'print', 'open', 'close', 'scrollTo']);
