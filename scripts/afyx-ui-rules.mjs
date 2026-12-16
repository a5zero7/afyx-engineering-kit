/**
 * AFYX deterministic UI/UX rules (AUA-02).
 *
 * A registry of native rules over `afyx-ui-source` structure. Every rule states its class,
 * severity, confidence and remediation. Results are either a finding or an explicit
 * `unresolved` entry; a dynamic value is never counted as a defect or as a pass.
 */
import { createHash } from 'node:crypto';
import { isBlank } from './afyx-ui-source.mjs';

/** Only these classes may carry an approved project exception. */
export const WAIVABLE_CLASSES = new Set(['PERFORMANCE', 'AESTHETIC']);

const rule = (id, ruleClass, severity, confidence, title, remediation, frameworks = ['html', 'jsx', 'odoo']) =>
  Object.freeze({ id, version: '1.0.0', class: ruleClass, severity, confidence, title, remediation, frameworks: Object.freeze(frameworks) });

export const UI_RULES = Object.freeze([
  rule('UI-NAME-01', 'ACCESSIBILITY', 'HIGH', 'STRUCTURAL', 'Interactive control has no accessible name', 'Add visible text, aria-label, or a text alternative on the icon.'),
  rule('UI-LABEL-01', 'ACCESSIBILITY', 'HIGH', 'STRUCTURAL', 'Form control has no programmatic label', 'Associate a <label>, or add aria-label/aria-labelledby. A placeholder is not a label.'),
  rule('UI-REF-01', 'FUNCTIONAL', 'MEDIUM', 'STRUCTURAL', 'Reference points to an id that does not exist', 'Point the reference at an existing id or remove it.', ['html']),
  rule('UI-ID-01', 'FUNCTIONAL', 'MEDIUM', 'STRUCTURAL', 'Duplicate id in one document', 'Give every element a unique id.', ['html']),
  rule('UI-ALT-01', 'ACCESSIBILITY', 'MEDIUM', 'STRUCTURAL', 'Image has no alt attribute', 'Describe the image in alt, or use alt="" when it is decorative.'),
  rule('UI-KEY-01', 'ACCESSIBILITY', 'HIGH', 'STRUCTURAL', 'Click handler on a non-interactive element is not keyboard operable', 'Use a <button> or <a href>, or add role, tabindex and a keyboard handler.'),
  rule('UI-KEY-02', 'ACCESSIBILITY', 'MEDIUM', 'STRUCTURAL', 'Positive tabindex overrides the natural focus order', 'Use tabindex 0 or -1 and order the DOM instead.'),
  rule('UI-KEY-03', 'ACCESSIBILITY', 'MEDIUM', 'STRUCTURAL', 'Anchor used as a button without a real destination', 'Use a <button>, or give the anchor a real href.'),
  rule('UI-FOCUS-01', 'ACCESSIBILITY', 'HIGH', 'STRUCTURAL', 'Focus outline removed without a visible replacement', 'Keep the outline or add a visible :focus-visible style.', ['css', 'html']),
  rule('UI-ZOOM-01', 'ACCESSIBILITY', 'HIGH', 'STRUCTURAL', 'Viewport prevents zooming', 'Remove user-scalable=no and maximum-scale below 2.'),
  rule('UI-LANG-01', 'ACCESSIBILITY', 'MEDIUM', 'STRUCTURAL', 'Document language is not declared', 'Set lang on <html>.'),
  rule('UI-NEST-01', 'FUNCTIONAL', 'MEDIUM', 'STRUCTURAL', 'Interactive element nested in another interactive element', 'Separate the controls; nested activation is undefined.'),
  rule('UI-ARIA-01', 'ACCESSIBILITY', 'MEDIUM', 'STRUCTURAL', 'Unknown ARIA role or attribute', 'Use a role and aria-* attribute defined by WAI-ARIA.'),
  rule('UI-HIDDEN-01', 'ACCESSIBILITY', 'HIGH', 'STRUCTURAL', 'Focusable element is hidden from assistive technology', 'Remove aria-hidden, or make the element unfocusable.'),
  rule('UI-FORM-01', 'FUNCTIONAL', 'MEDIUM', 'STRUCTURAL', 'Button with a click handler submits its form implicitly', 'Declare type="button" (or type="submit" when intended).'),
  rule('UI-CONTENT-01', 'FUNCTIONAL', 'LOW', 'STRUCTURAL', 'Placeholder copy left in the interface', 'Replace the filler text with real content.'),
  rule('UI-REFLOW-01', 'ACCESSIBILITY', 'MEDIUM', 'HEURISTIC', 'Fixed width may prevent reflow on narrow viewports', 'Use max-width or a responsive unit; confirm with a runtime reflow check.', ['css', 'html']),
  rule('UI-MOTION-01', 'ACCESSIBILITY', 'LOW', 'HEURISTIC', 'Endless animation without a reduced-motion alternative', 'Disable it under prefers-reduced-motion: reduce.', ['css', 'html']),
  rule('UI-PERF-01', 'PERFORMANCE', 'LOW', 'HEURISTIC', 'Image has no intrinsic size and may shift layout', 'Set width and height, or reserve space with aspect-ratio.'),
  rule('UI-PERF-02', 'PERFORMANCE', 'LOW', 'HEURISTIC', 'Transition animates layout properties', 'Transition transform or opacity, and name properties explicitly.', ['css', 'html']),
  rule('UI-STATE-01', 'FUNCTIONAL', 'MEDIUM', 'HEURISTIC', 'Async interaction has no visible failure handling', 'Handle rejection and show an error state.', ['jsx']),
  rule('UI-TOKEN-01', 'AESTHETIC', 'LOW', 'STRUCTURAL', 'Literal color bypasses the project design tokens', 'Use the declared token.', ['css', 'html']),
  rule('UI-TERM-01', 'AESTHETIC', 'LOW', 'STRUCTURAL', 'Wording conflicts with the project terminology', 'Use the preferred term.'),
  rule('ODOO-VIEW-01', 'COMPATIBILITY', 'HIGH', 'STRUCTURAL', 'View syntax was removed in the target Odoo version', 'Use direct invisible/readonly/required expressions (17+) and <list> (18+).', ['odoo']),
  rule('ODOO-QWEB-01', 'SECURITY', 'HIGH', 'STRUCTURAL', 'QWeb t-raw renders unescaped output', 'Use t-out with trusted Markup, or t-esc.', ['odoo']),
  rule('ODOO-XPATH-01', 'FUNCTIONAL', 'HIGH', 'STRUCTURAL', 'View inheritance selects by the translatable string attribute', 'Select by name, id, or structure.', ['odoo']),
  rule('ODOO-FORM-01', 'SECURITY', 'HIGH', 'STRUCTURAL', 'QWeb POST form has no csrf_token', 'Add a hidden csrf_token input with t-att-value="request.csrf_token()".', ['odoo']),
]);

const RULE_BY_ID = new Map(UI_RULES.map((entry) => [entry.id, entry]));
export const getUiRule = (id) => RULE_BY_ID.get(id) ?? null;
/** Changes whenever a rule or its version changes, so stored evidence is invalidated. */
export const UI_RULESET_DIGEST = createHash('sha256').update(JSON.stringify(UI_RULES)).digest('hex');

const words = (text) => new Set(text.trim().split(/\s+/));
const INTERACTIVE = words('a button input select textarea summary details label option iframe form body html audio video embed object');
const CONTROLS = words('input select textarea');
const OUTLINE_TAGS = words('a button input select textarea');
const ROLES = words(`alert alertdialog application article banner blockquote button caption cell checkbox code columnheader combobox
  comment complementary contentinfo definition deletion dialog directory document emphasis feed figure form generic grid gridcell group
  heading img image insertion link list listbox listitem log main mark marquee math menu menubar menuitem menuitemcheckbox menuitemradio
  meter navigation none note option paragraph presentation progressbar radio radiogroup region row rowgroup rowheader scrollbar search
  searchbox sectionfooter sectionheader separator slider spinbutton status strong subscript suggestion superscript switch tab table
  tablist tabpanel term text textbox time timer toolbar tooltip tree treegrid treeitem`);
const ARIA = words(`activedescendant atomic autocomplete braillelabel brailleroledescription busy checked colcount colindex colindextext
  colspan controls current describedby description details disabled dropeffect errormessage expanded flowto grabbed haspopup hidden invalid
  keyshortcuts label labelledby level live modal multiline multiselectable orientation owns placeholder posinset pressed readonly relevant
  required roledescription rowcount rowindex rowindextext rowspan selected setsize sort valuemax valuemin valuenow valuetext`);
const LAYOUT_PROPERTY = /^(?:all|width|height|top|left|right|bottom|margin(?:-[\w-]+)?|padding(?:-[\w-]+)?)$/;
const REPLACEMENT_PROPERTY = /^(?:outline(?:-.+)?|box-shadow|border(?:-.+)?|background(?:-.+)?|text-decoration(?:-.+)?)$/;
const INVISIBLE_VALUE = /^(?:none|0(?:px)?|transparent|inherit|initial|unset|0(?:px)?\s+none|none\s+0(?:px)?)$/i;
const COLOR = /#[0-9a-f]{3,8}\b|\b(?:rgb|hsl|oklch|lab|lch)a?\([^)]*\)/gi;
const FOCUS = /:focus(?:-visible)?(?![\w-])/;
const ASYNC_WORK = /\bawait\b|\bfetch\s*\(/;
const HANDLED = /\btry\b|\.\s*catch\s*\(/;

const attr = (node, name) => node.attrs.get(name);
const fixed = (node, name) => { const entry = node.attrs.get(name); return entry && !entry.dynamic ? entry.value : null; };
const filled = (entry) => {
  if (!entry) return 'NO';
  if (entry.dynamic) return 'DYNAMIC';
  return isBlank(entry.value) ? 'NO' : 'YES';
};
function lineageOf(node) {
  const list = [];
  for (let up = node; up; up = up.parent) list.push(up);
  return list;
}
const isSet = (node, name) => node.attrs.has(name) && !attr(node, name).dynamic && fixed(node, name) !== 'false';
const hiddenSelf = (node) => isSet(node, 'hidden') || fixed(node, 'aria-hidden') === 'true';
const decorative = (node) => ['presentation', 'none'].includes(fixed(node, 'role'));
const keyHandler = (node) => ['onkeydown', 'onkeyup', 'onkeypress'].some((name) => node.attrs.has(name));
const typeOf = (node) => fixed(node, 'type')?.toLowerCase() ?? null;
/** `<button position="attributes">` in an inherited view locates a node; it is not a control. */
const locatorOnly = (node) => ['inside', 'after', 'before', 'replace', 'attributes', 'move'].includes(fixed(node, 'position'));

function ownName(node) {
  let dynamic = false;
  for (const name of ['aria-label', 'aria-labelledby', 'title']) {
    const state = filled(attr(node, name));
    if (state === 'YES') return 'YES';
    if (state === 'DYNAMIC') dynamic = true;
  }
  return dynamic ? 'DYNAMIC' : 'NO';
}

/** Accessible name from content: YES, NO, DYNAMIC (cannot be decided) or ICON (an icon component only). */
function contentName(node, odoo) {
  let result = node.dynamicContent ? 'DYNAMIC' : 'NO';
  for (const part of node.content) {
    if (typeof part.text === 'string') return 'YES';
    if (hiddenSelf(part)) continue;
    let state = ownName(part);
    if (state === 'NO') {
      if (part.tag === 'img' || (part.tag === 'input' && typeOf(part) === 'image')) state = part.spread ? 'DYNAMIC' : filled(attr(part, 'alt'));
      else if (part.component) state = /Icon$/.test(part.raw) && !part.content.length && !part.dynamicContent ? 'ICON' : 'DYNAMIC';
      else if (part.tag === 'slot' || (odoo && ['field', 'widget'].includes(part.tag))) state = 'DYNAMIC';
      else if (CONTROLS.has(part.tag) || part.tag === 'style' || part.tag === 'script') state = 'NO';
      else state = contentName(part, odoo);
    }
    if (state === 'YES') return 'YES';
    if (state === 'DYNAMIC' || (state === 'ICON' && result === 'NO')) result = state;
  }
  return result;
}

function onlyStopsEvent(entry) {
  const body = entry.value.trim().replace(/^(?:async\s+)?(?:\([^)]*\)|[\w$]+)\s*=>\s*/, '').replace(/^\{([\s\S]*)\}$/, '$1');
  const statements = body.split(/[;\n]/).map((part) => part.trim()).filter(Boolean);
  // Covers `@click.stop` without a handler and an empty arrow function.
  if (!statements.length) return true;
  return statements.every((part) => /^[\w$]+\s*\.\s*(?:stopPropagation|preventDefault|stopImmediatePropagation)\(\)$/.test(part));
}

const compound = (selector) => selector.trim().split(/\s*[>+~]\s*|\s+/).at(-1) ?? '';
const compoundTag = (selector) => /^[a-z][\w-]*/i.exec(compound(selector))?.[0].toLowerCase() ?? null;

/**
 * Evaluate every applicable rule on one parsed source.
 * Returns `findings` ({ ruleId, line, anchor, detail?, confidence? }) and `unresolved` ({ ruleId, line, reason }).
 */
export function evaluateUiRules(doc, { odooVersion = null, design = null } = {}) {
  const findings = [], unresolved = [], seen = new Set();
  const report = (ruleId, line, anchor, extra = {}) => {
    const key = `${ruleId}:${line}`;
    if (seen.has(key)) return;
    seen.add(key);
    findings.push({ ruleId, line, anchor, ...extra });
  };
  const unknown = (ruleId, line, reason) => { unresolved.push({ ruleId, line, reason }); };
  const odoo = doc.dialect === 'odoo';
  const major = odooVersion ? Number.parseInt(odooVersion, 10) : null;
  const ids = new Set(), labels = new Map(), firstId = new Set();
  let dynamicIds = false, dynamicLabels = false;

  for (const node of doc.nodes) {
    const id = attr(node, 'id');
    if (id?.dynamic || node.spread) dynamicIds = true;
    else if (id?.value) ids.add(id.value);
    if (node.tag === 'a' && fixed(node, 'name')) ids.add(fixed(node, 'name'));
    if (node.tag === 'label' || (node.component && /Label$/.test(node.raw))) {
      const target = attr(node, 'for');
      if (target) labels.set((target.dynamic ? '{}' : '') + target.value, node);
      if (target?.dynamic || (!target && node.spread)) dynamicLabels = true;
    }
  }
  for (const node of doc.nodes) {
    if (node.component) { mappedComponent(node); continue; }
    if (odoo) odooNode(node);
    if (odoo && (locatorOnly(node) || ['field', 'xpath', 'attribute', 'record', 'template', 't'].includes(node.tag))) continue;
    element(node);
  }
  copy();
  styles();
  return { findings, unresolved };

  function describe(node) {
    const id = fixed(node, 'data-testid') || fixed(node, 'id') || fixed(node, 'name');
    return `${node.raw}${id ? `#${id}` : ''}`;
  }

  function element(node) {
    const { tag, line } = node;
    const anchor = describe(node), lineage = lineageOf(node), above = lineage.slice(1);
    const hidden = lineage.some(hiddenSelf);
    const role = fixed(node, 'role'), click = attr(node, 'onclick'), href = attr(node, 'href');
    const type = typeOf(node);
    const tabindex = fixed(node, 'tabindex') === null ? null : Number.parseInt(fixed(node, 'tabindex'), 10);
    const decide = (ruleId, extra) => { if (node.spread) unknown(ruleId, line, 'SPREAD_ATTRIBUTES'); else report(ruleId, line, anchor, extra); };
    const interactive = tag === 'button' || (tag === 'a' && Boolean(href)) || (CONTROLS.has(tag) && type !== 'hidden');

    const needsName = tag === 'button' || tag === 'summary' || (tag === 'a' && href) || role === 'button' || role === 'link' || (tag === 'input' && type === 'image');
    if (needsName && !hidden) {
      let state = ownName(node);
      const sources = [odoo ? filled(attr(node, 'string')) : 'NO', tag === 'input' ? filled(attr(node, type === 'image' ? 'alt' : 'value')) : 'NO', contentName(node, odoo)];
      for (const source of sources) {
        if (state === 'YES') break;
        if (source === 'YES' || state === 'NO') state = source;
      }
      if (node.spread && state !== 'YES') state = 'DYNAMIC';
      if (state === 'NO') report('UI-NAME-01', line, anchor);
      else if (state === 'ICON') report('UI-NAME-01', line, anchor, { confidence: 'HEURISTIC', detail: 'ICON_COMPONENT_ONLY' });
      else if (state === 'DYNAMIC') unknown('UI-NAME-01', line, 'DYNAMIC_NAME');
    }

    if (CONTROLS.has(tag) && !hidden && !(tag === 'input' && ['hidden', 'submit', 'button', 'reset', 'image'].includes(type))) {
      const state = labelState(node, above);
      if (state === 'NO') decide('UI-LABEL-01');
      else if (state === 'DYNAMIC') unknown('UI-LABEL-01', line, 'DYNAMIC_LABEL');
    }

    if (doc.complete) documentReferences(node, anchor, above, href);

    if (tag === 'img') {
      if (!node.attrs.has('alt') && !decorative(node) && !hidden && !node.attrs.has('aria-label')) decide('UI-ALT-01');
      const style = attr(node, 'style');
      const sized = (node.attrs.has('width') && node.attrs.has('height'))
        || (style && /(?:^|[^-\w])(?:width|height|aspect-?ratio)\s*:/i.test(style.value));
      if (!sized) {
        if (node.spread || style?.dynamic || node.attrs.has('class')) unknown('UI-PERF-01', line, 'SIZE_MAY_COME_FROM_STYLES');
        else report('UI-PERF-01', line, anchor);
      }
    }

    if (click && !INTERACTIVE.has(tag) && !hidden && !decorative(node) && !onlyStopsEvent(click)
      && !(node.attrs.has('role') && node.attrs.has('tabindex') && keyHandler(node))) decide('UI-KEY-01');
    if (tabindex > 0) report('UI-KEY-02', line, anchor);
    if (tag === 'a' && click && !hidden) {
      const inert = !href || (!href.dynamic && (href.value.trim() === '#' || /^\s*javascript:/i.test(href.value)));
      if (inert && !(role === 'button' && node.attrs.has('tabindex') && keyHandler(node))) decide('UI-KEY-03');
    }

    if (tag === 'meta' && fixed(node, 'name')?.toLowerCase() === 'viewport') {
      const content = fixed(node, 'content') ?? '';
      const scale = /maximum-scale\s*=\s*([\d.]+)/i.exec(content);
      if (/user-scalable\s*=\s*(?:no|0)\b/i.test(content) || (scale && Number(scale[1]) < 2)) report('UI-ZOOM-01', line, 'viewport');
    }
    if (tag === 'html' && filled(attr(node, 'lang')) === 'NO') decide('UI-LANG-01');

    if (interactive && above.some((up) => !up.component && !locatorOnly(up) && (up.tag === 'button' || (up.tag === 'a' && up.attrs.has('href'))))) {
      report('UI-NEST-01', line, anchor);
    }

    const badRole = role && role.trim().split(/\s+/).some((value) => value && !ROLES.has(value) && !/^(?:doc|graphics)-[a-z]+$/.test(value));
    const badAttribute = [...node.attrs.keys()].find((name) => name.startsWith('aria-') && !ARIA.has(name.slice(5)));
    if (badRole || badAttribute) report('UI-ARIA-01', line, `${anchor}:${badRole ? `role=${role}` : badAttribute}`);

    if (lineage.some((up) => fixed(up, 'aria-hidden') === 'true') && (interactive || tabindex >= 0 && tabindex !== null)
      && !lineage.some((up) => up.attrs.has('inert') || isSet(up, 'hidden')) && !(tabindex < 0) && !isSet(node, 'disabled')) {
      if (attr(node, 'disabled')?.dynamic || attr(node, 'tabindex')?.dynamic) unknown('UI-HIDDEN-01', line, 'DYNAMIC_FOCUSABILITY');
      else decide('UI-HIDDEN-01');
    }

    if (tag === 'button' && click && !node.attrs.has('type') && above.some((up) => up.tag === 'form' && !up.component)) decide('UI-FORM-01');
    if (doc.dialect === 'jsx') asyncState(node, anchor);
  }

  function labelState(node, above) {
    const own = ownName(node);
    if (own !== 'NO') return own;
    const id = attr(node, 'id');
    const label = id && labels.get((id.dynamic ? '{}' : '') + id.value);
    if (label) return label.component ? 'DYNAMIC' : contentName(label, odoo) === 'NO' && ownName(label) === 'NO' ? 'NO' : 'YES';
    for (const up of above) {
      if (up.tag === 'label' && !up.component) { if (contentName(up, odoo) !== 'NO') return 'YES'; break; }
      if (up.component && (/(?:Label|Field|FormControl|FormItem|FormGroup)$/.test(up.raw) || up.attrs.has('label'))) return 'DYNAMIC';
    }
    return id && (id.dynamic || dynamicLabels) ? 'DYNAMIC' : 'NO';
  }

  /** Only a complete document proves that an id is missing or repeated. */
  function documentReferences(node, anchor, above, href) {
    const id = fixed(node, 'id');
    if (id && node.tag !== 'template' && !above.some((up) => up.tag === 'template')) {
      if (firstId.has(id)) report('UI-ID-01', node.line, `id=${id}`);
      else firstId.add(id);
    }
    const targets = ['aria-labelledby', 'aria-describedby', 'aria-controls'].flatMap((name) => (fixed(node, name) ?? '').split(/\s+/).filter(Boolean));
    if (node.tag === 'label' && fixed(node, 'for')) targets.push(fixed(node, 'for'));
    if (href && !href.dynamic && /^#[^/!]/.test(href.value) && href.value.toLowerCase() !== '#top') {
      let target = href.value.slice(1);
      try { target = decodeURIComponent(target); } catch { /* keep the literal id */ }
      targets.push(target);
    }
    const missing = targets.find((target) => !ids.has(target));
    if (!missing) return;
    if (dynamicIds) unknown('UI-REF-01', node.line, 'DYNAMIC_IDS');
    else report('UI-REF-01', node.line, `${anchor}->${missing}`);
  }

  /** Custom components are judged only through an explicit mapping in the design contract. */
  function mappedComponent(node) {
    const mapping = design?.components?.[node.raw];
    if (!mapping || lineageOf(node).some(hiddenSelf)) return;
    const states = mapping.nameProps.map((name) => filled(attr(node, name.toLowerCase())));
    if (states.includes('YES') || node.content.length) return;
    const ruleId = mapping.kind === 'field' ? 'UI-LABEL-01' : 'UI-NAME-01';
    if (states.includes('DYNAMIC') || node.dynamicContent || node.spread) unknown(ruleId, node.line, 'DYNAMIC_NAME');
    else report(ruleId, node.line, describe(node), { detail: 'DESIGN_CONTRACT_COMPONENT' });
  }

  function asyncState(node, anchor) {
    const { functions, imports, declared } = doc.script;
    for (const name of ['onclick', 'onsubmit']) {
      const entry = attr(node, name);
      if (!entry?.dynamic || HANDLED.test(entry.value)) continue;
      if (ASYNC_WORK.test(entry.value)) { report('UI-STATE-01', node.line, `${anchor}:${name}`); continue; }
      const direct = /^(?:this\.)?([\w$]+)(?:\.bind\(this\))?$/.exec(entry.value);
      const called = direct ? [direct[1]] : [...entry.value.matchAll(/(?:\bthis\.|(?<![.\w$]))([\w$]+)\s*\(/g)].map((match) => match[1]);
      for (const target of called) {
        const fn = functions.get(target);
        if (fn) { if (ASYNC_WORK.test(fn.maskedBody) && !HANDLED.test(fn.maskedBody)) report('UI-STATE-01', node.line, `${anchor}:${target}`); }
        else if (imports.has(target) && !declared.has(target)) unknown('UI-STATE-01', node.line, 'IMPORTED_HANDLER');
      }
    }
  }

  function odooNode(node) {
    const { tag, line } = node;
    const legacy = node.attrs.has('attrs') || node.attrs.has('states');
    const treeRoot = tag === 'tree' && (!node.parent || node.parent.tag === 'field');
    if ((legacy && major >= 17) || (treeRoot && major >= 18)) report('ODOO-VIEW-01', line, describe(node), { detail: `ODOO_${major}` });
    else if (major === null && (legacy || treeRoot)) unknown('ODOO-VIEW-01', line, 'ODOO_VERSION_UNKNOWN');
    if (node.attrs.has('t-raw')) report('ODOO-QWEB-01', line, `t-raw=${attr(node, 't-raw').value}`);
    if (tag === 'xpath' && /@string\b/.test(attr(node, 'expr')?.value ?? '')) report('ODOO-XPATH-01', line, `xpath=${attr(node, 'expr').value}`);
    if (tag !== 'form' || fixed(node, 'method')?.toLowerCase() !== 'post') return;
    const action = attr(node, 'action');
    const local = !action || /^\s*['"]?\/(?!\/)/.test(action.value) || (!action.dynamic && !/^\s*(?:[a-z][\w+.-]*:)?\/\//i.test(action.value));
    const inside = doc.nodes.filter((item) => item !== node && lineageOf(item).includes(node));
    if (inside.some((item) => fixed(item, 'name') === 'csrf_token')) return;
    if (!local && action.dynamic) unknown('ODOO-FORM-01', line, 'DYNAMIC_ACTION');
    else if (local && inside.some((item) => item.attrs.has('t-call'))) unknown('ODOO-FORM-01', line, 'TOKEN_MAY_COME_FROM_T_CALL');
    else if (local) report('ODOO-FORM-01', line, describe(node));
  }

  function copy() {
    for (const node of doc.nodes) {
      const text = node.content.filter((part) => typeof part.text === 'string').map((part) => part.text).join(' ');
      if (!text || ['script', 'style'].includes(node.tag)) continue;
      if (/lorem\s+ipsum/i.test(text) && !lineageOf(node).some((up) => isSet(up, 'hidden'))) report('UI-CONTENT-01', node.line, describe(node));
      for (const term of design?.terminology ?? []) {
        const pattern = new RegExp(`(?<![\\p{L}\\p{N}])${term.avoid.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}])`, 'iu');
        if (pattern.test(text)) report('UI-TERM-01', node.line, `${describe(node)}:${term.avoid}`, { detail: `PREFER:${term.prefer}` });
      }
    }
  }

  function styles() {
    const reduced = doc.styles.some((entry) => entry.at.some((at) => /prefers-reduced-motion/.test(at)));
    const visible = (entry) => entry.declarations.some(({ property, value }) => REPLACEMENT_PROPERTY.test(property)
      && !/^(?:outline|border)-(?:offset|radius|collapse|spacing)/.test(property) && !INVISIBLE_VALUE.test(value.replace(/\s*!important\s*$/i, '').trim()));
    const baseOf = (selector) => selector.replace(/:focus(?:-visible)?(?![\w-])/g, '').trim() || '*';
    const replaced = new Set(doc.styles.filter(visible).flatMap((entry) => entry.selectors.filter((selector) => FOCUS.test(selector)).map(baseOf)));
    const palette = new Map(Object.entries(design?.tokens?.color ?? {}).map(([name, value]) => [value.toLowerCase().replace(/\s+/g, ''), name]));
    const losesFocus = (selector) => {
      if (/:focus:not\(\s*:focus-visible\s*\)/.test(selector)) return false;
      const focus = FOCUS.test(selector);
      if (!focus && !/^\*(?![\w-])/.test(compound(selector)) && !OUTLINE_TAGS.has(compoundTag(selector))) return false;
      // A global :focus-visible style outranks a bare element selector.
      return !replaced.has(baseOf(selector)) && !(!focus && replaced.has('*') && /^(?:\*|[a-z]+)$/i.test(selector));
    };
    for (const entry of doc.styles) {
      const scoped = entry.at.some((at) => /^@(?:media|container|page|font-face|(?:-webkit-)?keyframes)/i.test(at));
      const label = entry.selectors.join(',').slice(0, 160) || entry.at.at(-1) || '';
      for (const { property, value, line } of entry.declarations) {
        const clean = value.replace(/\s*!important\s*$/i, '').trim();
        if (/^outline(?:-style|-width)?$/.test(property) && INVISIBLE_VALUE.test(clean) && !/^(?:inherit|initial|unset|transparent)$/i.test(clean)
          && !visible(entry) && entry.selectors.some(losesFocus)) report('UI-FOCUS-01', line, label);
        if ((property === 'width' || property === 'min-width') && !scoped) {
          const size = /^(\d+(?:\.\d+)?)px$/.exec(clean);
          const exempt = entry.selectors.length > 0 && entry.selectors.every((selector) => ['table', 'pre', 'svg', 'canvas'].includes(compoundTag(selector)));
          if (size && Number(size[1]) >= 600 && !exempt && !entry.declarations.some((other) => other.property === 'max-width')) report('UI-REFLOW-01', line, label);
        }
        if (/^(?:-webkit-)?animation(?:-iteration-count)?$/.test(property) && /\binfinite\b/.test(clean) && !reduced) report('UI-MOTION-01', line, label);
        if (/^(?:-webkit-)?transition(?:-property)?$/.test(property)
          && clean.replace(/\([^)]*\)/g, '').split(/[\s,]+/).some((token) => LAYOUT_PROPERTY.test(token))) report('UI-PERF-02', line, label);
        if (palette.size && !/^(?:--|\$)/.test(property)) {
          for (const [color] of clean.matchAll(COLOR)) {
            const token = palette.get(color.toLowerCase().replace(/\s+/g, ''));
            report('UI-TOKEN-01', line, label, { detail: token ? `TOKEN:${token}` : 'NO_MATCHING_TOKEN' });
          }
        }
      }
    }
  }
}
