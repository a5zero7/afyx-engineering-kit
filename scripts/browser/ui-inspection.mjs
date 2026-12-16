import { setTimeout as delay } from 'node:timers/promises';

/**
 * Bounded runtime UI inspection (AUA-04) for a page the session already owns.
 *
 * Everything runs in an isolated world of the main frame, so page scripts are neither called nor
 * visible. Form values and page text are never returned. Results are measurements, not a WCAG
 * conformance claim: what cannot be measured is UNRESOLVED or NOT_TESTED, never PASS.
 */
export const UI_RUNTIME_CONTRACT = 'AfyxUiRuntime/v1';
const DEFAULT_CHECKS = ['names', 'contrast', 'targets', 'actionability', 'overflow'];
/** These change viewport or focus for a moment, or wait for metrics, so they are requested explicitly. */
const OPT_IN_CHECKS = ['responsive', 'keyboard', 'performance'];
const DEFAULT_VIEWPORTS = [{ width: 320, height: 640 }, { width: 768, height: 1024 }, { width: 1280, height: 800 }];
const MAX_ELEMENTS = 5000;
const MAX_ISSUES = 25;
const SEVERITY = {
  NAME_MISSING: 'HIGH', NAME_FROM_PLACEHOLDER: 'HIGH', CONTRAST_LOW: 'HIGH', TARGET_TOO_SMALL: 'MEDIUM', TARGET_OBSCURED: 'HIGH',
  POINTER_EVENTS_NONE: 'MEDIUM', HORIZONTAL_OVERFLOW: 'MEDIUM', REFLOW_REQUIRED: 'HIGH', TEXT_CLIPPED: 'MEDIUM',
  FOCUS_NOT_VISIBLE: 'HIGH', FOCUS_TRAP: 'HIGH', FOCUS_UNREACHABLE: 'HIGH',
};

/* The functions below are serialized into the isolated world and must stay self-contained. */

function scanPage({ maxElements, limit, minTarget }) {
  const visible = (element) => element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
  const describe = (element) => {
    const path = [];
    for (let at = element; at && at !== document.documentElement && path.length < 4; at = at.parentElement ?? at.getRootNode().host) {
      const same = at.parentElement ? [...at.parentElement.children].filter((item) => item.localName === at.localName) : [at];
      path.unshift(at.localName + (same.length > 1 ? `:nth-of-type(${same.indexOf(at) + 1})` : ''));
      if (at.id) break;
    }
    return { tag: element.localName, path: path.join(' > ').slice(0, 200), id: element.id ? String(element.id).slice(0, 64) : undefined,
      testId: element.getAttribute('data-testid')?.slice(0, 64) || undefined, role: element.getAttribute('role')?.slice(0, 32) || undefined };
  };
  const elements = [];
  let truncated = false, frames = 0;
  const walk = (root) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (elements.length >= maxElements) { truncated = true; return; }
      elements.push(node);
      if (node.localName === 'iframe') frames++;
      if (node.shadowRoot) walk(node.shadowRoot);
    }
  };
  if (document.body) walk(document.body);
  const interactive = 'a[href],button,input:not([type=hidden]),select,textarea,summary,[role=button],[role=link],[role=checkbox],[role=radio],[role=switch],[role=tab],[role=menuitem],[role=option],[role=combobox],[role=textbox],[contenteditable=""],[contenteditable=true],[tabindex]:not([tabindex^="-"])';
  const all = elements.filter((element) => element.matches(interactive) && visible(element) && !element.closest('[aria-hidden="true"],[inert]'));
  const controls = all.slice(0, limit);
  const boxes = controls.map((element) => element.getBoundingClientRect());
  // A point scrolled out of its own scroll container is out of view, not covered: scrolling brings it back.
  const scrolledAway = (element, x, y) => {
    let position = getComputedStyle(element).position;
    for (let parent = element.parentElement; parent && position !== 'fixed'; parent = parent.parentElement) {
      const style = getComputedStyle(parent);
      if (position === 'absolute' && style.position === 'static') continue;
      const box = parent.getBoundingClientRect(), scrolls = (value) => value === 'auto' || value === 'scroll';
      if (scrolls(style.overflowY) && parent.scrollHeight > parent.clientHeight && (y < box.top || y >= box.bottom)) return true;
      if (scrolls(style.overflowX) && parent.scrollWidth > parent.clientWidth && (x < box.left || x >= box.right)) return true;
      position = style.position;
    }
    return false;
  };
  const look = (element) => {
    const read = (target, pseudo) => {
      const s = getComputedStyle(target, pseudo);
      return [s.outlineStyle === 'none' ? '' : `${s.outlineWidth} ${s.outlineStyle} ${s.outlineColor}`, s.boxShadow, s.border, s.backgroundColor,
        s.backgroundImage, s.textDecorationLine, s.color, s.transform, s.opacity].join('|');
    };
    return [read(element), read(element, '::before'), read(element, '::after'), element.parentElement ? read(element.parentElement) : ''].join('\n');
  };
  globalThis.__afyxUi = { controls, look, resting: controls.map(look), describe };

  const rows = controls.map((element, index) => {
    const box = boxes[index], style = getComputedStyle(element);
    const disabled = element.matches(':disabled') || Boolean(element.closest('[aria-disabled="true"]'));
    const row = { ...describe(element), disabled, width: Math.round(box.width * 10) / 10, height: Math.round(box.height * 10) / 10 };
    const labelled = element.labels?.length || element.hasAttribute('aria-label') || element.hasAttribute('aria-labelledby') || element.title;
    if (element.matches('input,textarea') && element.placeholder && !labelled) row.placeholderOnly = true;
    if (box.width < minTarget || box.height < minTarget) {
      const centre = (b) => [b.x + b.width / 2, b.y + b.height / 2];
      const [x, y] = centre(box);
      const crowded = boxes.some((other, at) => {
        if (at === index || controls[at].contains(element) || element.contains(controls[at])) return false;
        const small = other.width < 24 || other.height < 24, [ox, oy] = centre(other);
        if (small && Math.hypot(ox - x, oy - y) < 24) return true;
        return Math.hypot(Math.max(other.x - x, 0, x - other.right), Math.max(other.y - y, 0, y - other.bottom)) < 12;
      });
      const inText = style.display === 'inline' && [...(element.parentElement?.childNodes ?? [])].some((node) => node.nodeType === 3 && node.data.trim());
      const label = [...(element.labels ?? [])].some((item) => { const b = item.getBoundingClientRect(); return b.width >= minTarget && b.height >= minTarget; });
      row.small = inText ? 'INLINE_TEXT' : label ? 'LABEL_TARGET'
        : element.matches('input[type=checkbox],input[type=radio]') && style.appearance !== 'none' ? 'USER_AGENT_CONTROL'
          : minTarget === 24 && !crowded && all.length === controls.length ? 'SPACING' : 'FAIL';
    }
    if (!disabled) {
      const x = box.x + box.width / 2, y = box.y + box.height / 2;
      if (style.pointerEvents === 'none') row.pointer = 'POINTER_EVENTS_NONE';
      else if (!box.width || !box.height || x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) row.pointer = 'OUTSIDE_VIEWPORT';
      else if (scrolledAway(element, x, y)) row.pointer = 'OUTSIDE_VIEWPORT';
      else {
        const hit = element.getRootNode().elementFromPoint?.(x, y) ?? null;
        const labels = [...(element.labels ?? [])];
        row.pointer = hit && (element.contains(hit) || (hit.contains(element) && hit.matches('label,a,button')) || labels.some((item) => item.contains(hit))) ? 'HIT' : 'TARGET_OBSCURED';
      }
    }
    return row;
  });

  const parse = (text) => {
    const m = /^rgba?\(([\d.]+), ([\d.]+), ([\d.]+)(?:, ([\d.]+))?\)$/.exec(text);
    return m ? [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])] : null;
  };
  const over = (top, base) => [0, 1, 2].map((i) => top[i] * top[3] + base[i] * (1 - top[3])).concat(1);
  const luminance = (c) => {
    const [r, g, b] = c.map((v) => { const s = v / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const contrast = { tested: 0, unresolved: 0, unresolvedReasons: {}, groups: {} };
  const clipped = [];
  for (const element of elements) {
    if (['script', 'style', 'noscript', 'option', 'svg', 'title', 'textarea'].includes(element.localName)) continue;
    if (![...element.childNodes].some((node) => node.nodeType === 3 && node.data.trim()) || !visible(element)) continue;
    const style = getComputedStyle(element), box = element.getBoundingClientRect();
    if (box.width <= 2 || box.height <= 2) continue; // visually hidden text
    const clips = (value) => ['hidden', 'clip'].includes(value);
    if ((clips(style.overflowX) && element.scrollWidth > element.clientWidth + 1 && style.textOverflow !== 'ellipsis')
      || (clips(style.overflowY) && element.scrollHeight > element.clientHeight + Math.max(2, parseFloat(style.fontSize) * 0.5) && style.webkitLineClamp === 'none')) clipped.push(describe(element));
    if (element.closest(':disabled,[aria-disabled="true"]')) continue;
    let reason = null, solid = null, floating = false;
    const layers = [];
    for (let at = element; at; at = at.parentElement ?? at.getRootNode().host) {
      const s = at === element ? style : getComputedStyle(at);
      if (s.opacity !== '1' || s.filter !== 'none' || s.mixBlendMode !== 'normal') { reason = 'EFFECT'; break; }
      if (s.backgroundImage !== 'none' || (s.backdropFilter && s.backdropFilter !== 'none') || s.backgroundClip === 'text') { reason = 'BACKGROUND_IMAGE'; break; }
      const color = parse(s.backgroundColor);
      if (!color) { reason = 'COLOR_FORMAT'; break; }
      if (color[3] > 0) layers.push(color);
      if (color[3] === 1) { solid = color; break; }
      if (['absolute', 'fixed', 'sticky'].includes(s.position)) floating = true;
    }
    const foreground = parse(style.color);
    if (!reason && (!foreground || style.webkitTextFillColor !== style.color)) reason = 'COLOR_FORMAT';
    if (!reason && !solid && getComputedStyle(document.documentElement).colorScheme.includes('dark')) reason = 'CANVAS_COLOR';
    if (!reason && floating) reason = 'POSITIONED_OVER_OTHER_CONTENT';
    if (!reason) {
      const x = box.x + box.width / 2, y = box.y + Math.min(box.height / 2, parseFloat(style.fontSize));
      const stack = x >= 0 && y >= 0 && x < innerWidth && y < innerHeight ? element.getRootNode().elementsFromPoint?.(x, y) ?? [] : [];
      const index = stack.indexOf(element);
      // Something painted between the text and the background that was assumed for it.
      const between = index === -1 ? [] : stack.slice(index + 1).filter((other) => !other.contains(element) && !element.contains(other));
      if (between.some((other) => getComputedStyle(other).backgroundColor !== 'rgba(0, 0, 0, 0)') && !solid) reason = 'POSITIONED_OVER_OTHER_CONTENT';
    }
    if (reason) {
      contrast.unresolved++;
      contrast.unresolvedReasons[reason] = (contrast.unresolvedReasons[reason] ?? 0) + 1;
      continue;
    }
    let background = [255, 255, 255, 1];
    for (const layer of layers.reverse()) background = over(layer, background);
    const text = over(foreground, background), a = luminance(text.slice(0, 3)), b = luminance(background.slice(0, 3));
    const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05), size = parseFloat(style.fontSize);
    const required = size >= 24 || (size >= 18.66 && Number(style.fontWeight) >= 700) ? 3 : 4.5;
    contrast.tested++;
    if (ratio >= required) continue;
    const base = background.slice(0, 3).map(Math.round).join(', ');
    const group = contrast.groups[`${style.color} ${base} ${required}`] ??= { ...describe(element), ratio: Math.floor(ratio * 100) / 100, required, foreground: style.color, background: `rgb(${base})`, occurrences: 0 };
    group.occurrences++;
  }
  return { url: location.href, viewport: { width: innerWidth, height: innerHeight }, scanned: elements.length, truncated, frames, totalControls: all.length, rows,
    contrast: { ...contrast, groups: Object.values(contrast.groups).sort((a, b) => a.ratio - b.ratio) }, clipped };
}

function measureOverflow({ maxElements }) {
  const root = document.scrollingElement ?? document.documentElement, width = document.documentElement.clientWidth;
  const overflow = root.scrollWidth - width;
  const causes = [];
  if (overflow > 1) {
    const past = (node) => node.getBoundingClientRect().right + scrollX > width + 1;
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT);
    let scanned = 0;
    for (let node = walker.nextNode(); node && scanned++ < maxElements && causes.length < 5; node = walker.nextNode()) {
      if (!past(node) || getComputedStyle(node).position === 'fixed') continue;
      let contained = false;
      for (let up = node.parentElement; up && up !== document.body; up = up.parentElement) if (getComputedStyle(up).overflowX !== 'visible') { contained = true; break; }
      if (!contained && ![...node.children].some(past)) causes.push({ tag: node.localName, id: node.id ? String(node.id).slice(0, 64) : undefined, testId: node.getAttribute('data-testid')?.slice(0, 64) || undefined });
    }
  }
  // Data tables, code and media may need two-dimensional scrolling.
  const twoDimensional = causes.length > 0 && causes.every((cause) => ['table', 'td', 'th', 'pre', 'canvas', 'svg', 'video', 'img'].includes(cause.tag));
  return { width: innerWidth, overflowPx: Math.max(0, Math.round(overflow)), causes, twoDimensional };
}

function focusState(action) {
  const state = globalThis.__afyxUi;
  let active = document.activeElement;
  if (action === 'start') { state.before = { active, x: scrollX, y: scrollY }; active?.blur?.(); return null; }
  if (action === 'end') {
    document.activeElement?.blur?.();
    if (state.before.active !== document.body) state.before.active?.focus?.({ preventScroll: true });
    scrollTo(state.before.x, state.before.y);
    return null;
  }
  while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
  if (!active || active === document.body || active === document.documentElement) return { index: -1, body: true };
  const index = state.controls.indexOf(active);
  return { index, body: false, visible: index === -1 ? null : state.look(active) !== state.resting[index],
    element: index === -1 ? state.describe(active) : undefined, group: active.matches('input[type=radio]') ? active.name : undefined };
}

function tabbable() {
  return globalThis.__afyxUi.controls.map((element) => element.tabIndex >= 0 && !element.matches(':disabled') && !element.closest('[inert]')
    ? { tab: true, radio: element.matches('input[type=radio]') ? element.name : undefined } : { tab: false });
}

function settle() {
  return new Promise((done) => {
    const timer = setTimeout(done, 250);
    requestAnimationFrame(() => requestAnimationFrame(() => { clearTimeout(timer); done(); }));
  });
}

function forget() { delete globalThis.__afyxUi; }

async function labMetrics() {
  const read = (type) => new Promise((done) => {
    const entries = [];
    try {
      const observer = new PerformanceObserver((list) => entries.push(...list.getEntries()));
      observer.observe({ type, buffered: true });
      setTimeout(() => { observer.disconnect(); done(entries); }, 150);
    } catch { done(null); }
  });
  const [paint, lcp, shifts] = await Promise.all(['paint', 'largest-contentful-paint', 'layout-shift'].map(read));
  const navigation = performance.getEntriesByType('navigation')[0];
  return {
    firstContentfulPaintMs: paint?.find((entry) => entry.name === 'first-contentful-paint')?.startTime ?? null,
    largestContentfulPaintMs: lcp?.at(-1)?.startTime ?? null,
    cumulativeLayoutShift: shifts ? shifts.filter((entry) => !entry.hadRecentInput).reduce((sum, entry) => sum + entry.value, 0) : null,
    domContentLoadedMs: navigation?.domContentLoadedEventEnd || null, loadMs: navigation?.loadEventEnd || null,
  };
}

/* Host side. */

const bounded = (value, fallback, min, max) => {
  const number = value ?? fallback;
  if (!Number.isSafeInteger(number) || number < min || number > max) throw Error('BROWSER_INVALID_LIMIT');
  return number;
};

/** `helpers`: { redact, safeUrl, restoreViewport } supplied by the owning session. */
export async function inspectUi(session, { checks = DEFAULT_CHECKS, viewports = DEFAULT_VIEWPORTS, limit, timeoutMs, minTargetPx, signal } = {}, { redact, safeUrl, restoreViewport }) {
  if (!Array.isArray(checks) || !checks.length || checks.some((check) => !DEFAULT_CHECKS.includes(check) && !OPT_IN_CHECKS.includes(check))) throw Error('BROWSER_INVALID_UI_CHECK');
  if (!Array.isArray(viewports) || !viewports.length || viewports.length > 5) throw Error('BROWSER_INVALID_VIEWPORTS');
  viewports = viewports.map((item) => ({ width: bounded(item?.width, undefined, 240, 3840), height: bounded(item?.height, 800, 240, 2160) }));
  limit = bounded(limit, 100, 1, 250);
  minTargetPx = bounded(minTargetPx, 24, 24, 96);
  const deadline = performance.now() + bounded(timeoutMs, 15_000, 100, 60_000);
  const page = session._page();
  if (session.dialog?.sessionId === page) throw Error('BROWSER_DIALOG_REQUIRES_DECISION');
  const wanted = new Set(checks), results = {};
  const objectGroup = 'afyx-ui-inspection';
  const guard = () => {
    if (signal?.aborted) throw Error('BROWSER_INSPECTION_ABORTED');
    if (performance.now() > deadline) throw Error('BROWSER_INSPECTION_DEADLINE');
  };
  const { frameTree } = await session.send('Page.getFrameTree', {}, page);
  session._allowed(frameTree.frame.url);
  const { executionContextId: contextId } = await session.send('Page.createIsolatedWorld', { frameId: frameTree.frame.id, worldName: objectGroup }, page);
  const run = async (fn, argument, cleanup = false) => {
    if (!cleanup) guard();
    const response = await session.send('Runtime.evaluate', { expression: `(${fn})(${JSON.stringify(argument) ?? ''})`, contextId, returnByValue: true, awaitPromise: true, timeout: 5000 }, page);
    if (response.exceptionDetails) throw Error('BROWSER_UI_INSPECTION_FAILED');
    return response.result?.value;
  };
  const element = ({ tag, path, id, testId, role }) => Object.fromEntries(Object.entries({ tag, path, id, testId, role })
    .filter(([, value]) => value !== undefined).map(([key, value]) => [key, redact(value)]));
  const result = (issues, extra = {}, incomplete = null) => ({ status: issues.length ? 'FAIL' : incomplete ? 'UNRESOLVED' : 'PASS', ...(incomplete ? { incomplete } : {}), ...extra,
    issues: issues.slice(0, MAX_ISSUES).map((issue) => ({ ...issue, severity: SEVERITY[issue.code] })), totalIssues: issues.length });
  const attempt = async (name, work) => {
    if (!wanted.has(name)) return;
    try { results[name] = await work(); }
    catch (error) {
      if (error.message !== 'BROWSER_INSPECTION_DEADLINE') throw error;
      results[name] = { status: 'NOT_TESTED', reason: 'DEADLINE' };
    }
  };

  let scan;
  try {
    scan = await run(scanPage, { maxElements: MAX_ELEMENTS, limit, minTarget: minTargetPx });
    session._allowed(scan.url);
    const scope = scan.truncated ? 'ELEMENT_LIMIT' : scan.totalControls > scan.rows.length ? 'CONTROL_LIMIT' : null;

    await attempt('names', () => names(scope));
    await attempt('contrast', () => {
      const { groups, tested, unresolved, unresolvedReasons } = scan.contrast;
      return result(groups.map(({ ratio, required, foreground, background, occurrences, ...item }) => ({ code: 'CONTRAST_LOW', ratio, required, foreground, background, occurrences, element: element(item) })),
        { tested, unresolved, unresolvedReasons }, scan.truncated ? 'ELEMENT_LIMIT' : unresolved ? 'BACKGROUND_NOT_MEASURABLE' : null);
    });
    await attempt('targets', () => {
      const exempt = {};
      for (const row of scan.rows) if (row.small && row.small !== 'FAIL') exempt[row.small] = (exempt[row.small] ?? 0) + 1;
      const small = scan.rows.filter((row) => row.small === 'FAIL' && !row.disabled);
      return result(small.map((row) => ({ code: 'TARGET_TOO_SMALL', width: row.width, height: row.height, minimum: minTargetPx, element: element(row) })), { tested: scan.rows.length, exempt }, scope);
    });
    await attempt('actionability', () => {
      const outside = scan.rows.filter((row) => row.pointer === 'OUTSIDE_VIEWPORT').length;
      return result(scan.rows.filter((row) => ['TARGET_OBSCURED', 'POINTER_EVENTS_NONE'].includes(row.pointer)).map((row) => ({ code: row.pointer, element: element(row) })),
        { tested: scan.rows.filter((row) => row.pointer && row.pointer !== 'OUTSIDE_VIEWPORT').length, outsideViewport: outside }, scope ?? (outside ? 'OUTSIDE_VIEWPORT' : null));
    });
    const overflowIssue = (measured, code) => ({ code, width: measured.width, overflowPx: measured.overflowPx, causes: measured.causes.map(element) });
    await attempt('overflow', async () => {
      const measured = await run(measureOverflow, { maxElements: MAX_ELEMENTS });
      return result([...(measured.overflowPx > 1 ? [overflowIssue(measured, 'HORIZONTAL_OVERFLOW')] : []),
        ...scan.clipped.map((item) => ({ code: 'TEXT_CLIPPED', element: element(item) }))], {}, scan.truncated ? 'ELEMENT_LIMIT' : null);
    });
    await attempt('performance', async () => ({ status: 'MEASURED', basis: 'SINGLE_LAB_LOAD', metrics: await run(labMetrics) }));
    await attempt('keyboard', () => keyboard(scope));
    await attempt('responsive', async () => {
      const issues = [], measured = [];
      try {
        for (const viewport of viewports) {
          guard();
          await session.send('Emulation.setDeviceMetricsOverride', { ...viewport, deviceScaleFactor: 1, mobile: false }, page);
          await run(settle);
          const at = await run(measureOverflow, { maxElements: MAX_ELEMENTS });
          measured.push({ width: at.width, height: viewport.height, overflowPx: at.overflowPx, ...(at.twoDimensional ? { exempt: 'TWO_DIMENSIONAL_CONTENT' } : {}) });
          if (at.overflowPx > 1 && !at.twoDimensional) issues.push(overflowIssue(at, viewport.width <= 320 ? 'REFLOW_REQUIRED' : 'HORIZONTAL_OVERFLOW'));
        }
      } finally { await restoreViewport(); }
      return result(issues, { viewports: measured });
    });
    const now = (await session.send('Page.getFrameTree', {}, page)).frameTree.frame;
    if (now.loaderId !== frameTree.frame.loaderId) throw Error('BROWSER_PAGE_CHANGED_DURING_INSPECTION');
  } finally {
    await session.send('Runtime.releaseObjectGroup', { objectGroup }, page).catch(() => {});
    await run(forget, undefined, true).catch(() => {});
  }
  const states = Object.values(results).map((item) => item.status);
  const skipped = [...DEFAULT_CHECKS, ...OPT_IN_CHECKS].filter((name) => !wanted.has(name));
  return {
    contract: UI_RUNTIME_CONTRACT, kind: 'UNTRUSTED_PAGE_DATA', url: safeUrl(scan.url), viewport: scan.viewport,
    status: states.includes('FAIL') ? 'FAIL' : states.some((state) => ['UNRESOLVED', 'NOT_TESTED'].includes(state)) ? 'INCOMPLETE' : 'PASS',
    checks: { ...results, ...Object.fromEntries(skipped.map((name) => [name, { status: 'NOT_TESTED', reason: 'NOT_REQUESTED' }])) },
    coverage: { elements: scan.scanned, elementLimit: scan.truncated, controls: scan.rows.length, totalControls: scan.totalControls,
      childFrames: scan.frames, childFramesStatus: scan.frames ? 'NOT_TESTED' : 'NOT_APPLICABLE' },
    wcagConformance: 'NOT_CLAIMED',
  };

  /** Computed names from the browser's own accessibility tree. The name text stays on the page. */
  async function names(scope) {
    const { result: list } = await session.send('Runtime.evaluate', { expression: 'globalThis.__afyxUi.controls', contextId, objectGroup }, page);
    const { result: properties } = await session.send('Runtime.getProperties', { objectId: list.objectId, ownProperties: true }, page);
    const issues = [];
    let tested = 0, unresolved = 0;
    for (const handle of properties.filter((item) => /^\d+$/.test(item.name))) {
      guard();
      const row = scan.rows[Number(handle.name)];
      let node;
      try { node = (await session.send('Accessibility.getPartialAXTree', { objectId: handle.value.objectId, fetchRelatives: false }, page)).nodes[0]; } catch { /* counted below */ }
      if (!node || node.ignored) { unresolved++; continue; }
      tested++;
      const role = node.role?.value;
      if (!String(node.name?.value ?? '').trim()) { if (role !== 'generic') issues.push({ code: 'NAME_MISSING', axRole: role, element: element(row) }); }
      else if (row.placeholderOnly) issues.push({ code: 'NAME_FROM_PLACEHOLDER', axRole: role, element: element(row) });
    }
    return result(issues, { tested, unresolved, source: 'ACCESSIBILITY_TREE' }, scope ?? (unresolved ? 'AX_NODE_UNAVAILABLE' : null));
  }

  /** Walks the page with real Tab presses; the previous focus and scroll position are restored. */
  async function keyboard(scope) {
    const stops = await run(tabbable), seen = new Map(), issues = [];
    const expected = stops.filter((item) => item.tab).length;
    let cycled = false, stuck = null, last = null, repeats = 0, presses = 0;
    await session.send('Emulation.setFocusEmulationEnabled', { enabled: true }, page);
    try {
      await run(focusState, 'start');
      for (const maximum = Math.min(expected * 2 + 12, 300); presses < maximum && !cycled && !stuck; presses++) {
        guard();
        for (const type of ['rawKeyDown', 'keyUp']) await session.send('Input.dispatchKeyEvent', { type, key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 }, page);
        await delay(5);
        const at = await run(focusState, 'read');
        if (at.body) { cycled = seen.size > 0; continue; }
        const key = at.index === -1 ? JSON.stringify(at.element) : at.index;
        repeats = key === last ? repeats + 1 : 0;
        last = key;
        if (repeats >= 2) { stuck = at; break; }
        const known = seen.get(key);
        if (!known) {
          seen.set(key, { ...at, visits: 1 });
          if (at.visible === false) issues.push({ code: 'FOCUS_NOT_VISIBLE', element: element(scan.rows[at.index]) });
        } else if (repeats === 0 && ++known.visits > 2) stuck = at; // Focus circles inside a subset.
      }
    } finally {
      await run(focusState, 'end', true).catch(() => {});
      await session.send('Emulation.setFocusEmulationEnabled', { enabled: false }, page).catch(() => {});
    }
    const groups = new Set([...seen.values()].map((item) => item.group).filter(Boolean));
    const missed = stops.flatMap((item, index) => item.tab && !seen.has(index) && !(item.radio && groups.has(item.radio)) ? [index] : []);
    if (missed.length && stuck) issues.push({ code: 'FOCUS_TRAP', unreached: missed.length, element: element(stuck.index === -1 ? stuck.element : scan.rows[stuck.index]) });
    if (missed.length && (stuck || cycled)) for (const index of missed.slice(0, 10)) issues.push({ code: 'FOCUS_UNREACHABLE', element: element(scan.rows[index]) });
    return result(issues, { tested: seen.size, expected, presses }, scope ?? (missed.length && !stuck && !cycled ? 'TAB_LIMIT' : null));
  }
}
