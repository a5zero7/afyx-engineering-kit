import { randomUUID } from 'node:crypto';

const MAX_CANDIDATES = 250;
const normalize = value => String(value ?? '').trim().replace(/\s+/gu, ' ');

function matcher(value, mode) {
  if (typeof value !== 'string' || value.length > 160) throw Error('BROWSER_INVALID_LOCATOR');
  if (mode === 'exact') return input => normalize(input) === normalize(value);
  if (mode === 'substring') return input => normalize(input).includes(normalize(value));
  // A bounded subset: literals, anchors, and a single wildcard run.
  if (mode !== 'regex' || !/^\^?[\p{L}\p{N} _-]*(?:\.\*[\p{L}\p{N} _-]*)?\$?$/u.test(value) || !value) {
    throw Error('BROWSER_INVALID_LOCATOR_PATTERN');
  }
  const pattern = new RegExp(value, 'u');
  return input => pattern.test(normalize(input).slice(0, 512));
}

function descendants(tree) {
  return [tree.frame, ...(tree.childFrames ?? []).flatMap(descendants)];
}

// Runs in the isolated world of the selected frame. Only bounded metadata, never input values.
function documentState() {
  if (!globalThis.__afyxDocumentEpoch) {
    const state = { revision: 0 };
    new MutationObserver(() => { state.revision++; })
      .observe(document, { subtree: true, childList: true, characterData: true, attributes: true });
    globalThis.__afyxDocumentEpoch = state;
  }
  return { origin: location.origin, revision: globalThis.__afyxDocumentEpoch.revision };
}

function describeElement() {
  const box = this.getBoundingClientRect();
  const style = getComputedStyle(this);
  const visible = Boolean(box.width && box.height && style.visibility === 'visible'
    && Number(style.opacity) > 0 && this.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }));
  const explicit = this.getAttribute('aria-label') ?? '';
  const byId = (this.getAttribute('aria-labelledby') ?? '').split(/\s+/u).filter(Boolean).slice(0, 16)
    .map(id => this.ownerDocument.getElementById(id)?.textContent?.slice(0, 512) ?? '').join(' ');
  const labels = Array.from(this.labels ?? []).slice(0, 16).map(label => label.textContent?.slice(0, 512) ?? '');
  const input = this.matches('input,textarea,[contenteditable]');
  return { attached: this.isConnected, visible, tag: this.localName,
    text: visible && !input ? (this.innerText ?? '').slice(0, 512) : '',
    childText: visible ? Array.from(this.children).slice(0, 40)
      .filter(child => child.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }))
      .map(child => (child.innerText ?? '').slice(0, 512)) : [],
    label: (byId || explicit || labels.join(' ')).slice(0, 512) };
}

// Run the same text and label matching logic in the isolated world to bound CDP
// handles without dropping transformed text or counting hidden matches.
function prefilterElements(kind, value, mode, limit, maxScan, stopAfter, describe, match) {
  const matches = match(value, mode);
  const stripWsLower = s => String(s ?? '').replace(/\s+/gu, '').toLowerCase();
  const needleStripped = stripWsLower(value);
  const stage1Pattern = mode === 'regex' ? value.replace(/^\^|\$$/gu, '').replace(/\s+/gu, '') : '';
  const stage1Regex = mode === 'regex' && stage1Pattern ? new RegExp(stage1Pattern, 'iu') : null;
  const stage1Match = input => {
    const compact = stripWsLower(input);
    if (mode === 'regex') return stage1Regex ? stage1Regex.test(compact) : true;
    return compact.includes(needleStripped);
  };
  const cheapLabel = element => {
    const explicit = element.getAttribute('aria-label') ?? '';
    const byId = (element.getAttribute('aria-labelledby') ?? '').split(/\s+/u).filter(Boolean).slice(0, 16)
      .map(id => element.ownerDocument.getElementById(id)?.textContent?.slice(0, 512) ?? '').join(' ');
    const labels = Array.from(element.labels ?? []).slice(0, 16).map(label => label.textContent?.slice(0, 512) ?? '');
    return (byId || explicit || labels.join(' ')).slice(0, 512);
  };
  const found = [];
  const root = kind === 'label' ? document.documentElement : document.body;
  if (!root) return found;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
  let scanned = 0;
  for (let element = kind === 'text' ? walker.nextNode() : walker.currentNode; element; element = walker.nextNode()) {
    if (++scanned > maxScan) return null;
    if (kind === 'label') {
      if (!element.matches('input,select,textarea,button,[aria-label],[aria-labelledby]')) continue;
      if (!stage1Match(cheapLabel(element))) continue;
    } else if (!stage1Match(element.textContent)) {
      continue;
    }
    const info = describe.call(element);
    if (!matches(info[kind]) || (kind === 'text' && (!info.visible || info.childText.some(matches)))) continue;
    found.push(element);
    if (found.length >= stopAfter) break;
  }
  return found;
}

export class BrowserLocators {
  #session;
  #snapshot;
  #epoch = 0;
  #id = randomUUID();

  constructor(session) { this.#session = session; }

  async #frame(scope) {
    const sessionId = this.#session._page();
    const send = (method, params = {}) => this.#session.send(method, params, sessionId);
    const { frameTree } = await send('Page.getFrameTree');
    const top = frameTree.frame;
    let frameId = scope?.frameId ?? top.id;
    if (scope?.selector !== undefined) {
      if (scope.frameId !== undefined) throw Error('BROWSER_INVALID_FRAME_SCOPE');
      const { root } = await send('DOM.getDocument', { depth: 0 });
      const { nodeIds } = await send('DOM.querySelectorAll', { nodeId: root.nodeId, selector: this.#selector(scope.selector) });
      if (nodeIds.length !== 1) throw Error(nodeIds.length ? 'AMBIGUOUS_FRAME_SCOPE' : 'FRAME_NOT_FOUND');
      const { node } = await send('DOM.describeNode', { nodeId: nodeIds[0], depth: 1 });
      if (!['IFRAME', 'FRAME'].includes(node.nodeName)) throw Error('BROWSER_INVALID_FRAME_SCOPE');
      frameId = node.frameId ?? node.contentDocument?.frameId;
      if (!frameId) throw Error('FRAME_ORIGIN_DENIED');
    }
    const frame = descendants(frameTree).find(item => item.id === frameId);
    if (!frame) throw Error('FRAME_NOT_FOUND');
    if (frame.id !== top.id && (!top.securityOrigin || frame.securityOrigin !== top.securityOrigin)) throw Error('FRAME_ORIGIN_DENIED');
    this.#session._allowed(frame.url);
    const { executionContextId } = await send('Page.createIsolatedWorld', { frameId, worldName: 'afyx-locators-' + this.#id });
    const evaluate = async (expression, returnByValue = true) => {
      let reply;
      try {
        reply = await send('Runtime.evaluate', { expression, contextId: executionContextId, returnByValue, timeout: 2500 });
      } catch (error) {
        if (/timeout|timed out/iu.test(String(error?.message ?? error))) throw Error('BROWSER_LOCATOR_TIMEOUT');
        throw error;
      }
      if (reply.exceptionDetails) {
        const detail = String(reply.exceptionDetails.exception?.description ?? reply.exceptionDetails.text ?? '');
        if (/terminated|timeout/iu.test(detail)) throw Error('BROWSER_LOCATOR_TIMEOUT');
        throw Error('BROWSER_LOCATOR_CONTEXT_UNAVAILABLE');
      }
      return reply.result;
    };
    const current = (await evaluate('(' + documentState + ')()')).value;
    if ((frame.id !== top.id && current.origin !== top.securityOrigin)
      || (/^https?:/i.test(frame.url) && current.origin !== new URL(frame.url).origin)) throw Error('FRAME_ORIGIN_DENIED');
    return { send, evaluate, sessionId, frameId, executionContextId, loaderId: frame.loaderId, revision: current.revision };
  }

  #selector(value) {
    if (typeof value !== 'string' || !value.trim() || value.length > 512) throw Error('BROWSER_INVALID_LOCATOR');
    return value;
  }

  async #query(frame, selector) {
    await frame.send('DOM.getDocument', { depth: 0 });
    const { objectId } = await frame.evaluate('document', false);
    try {
      const { nodeId } = await frame.send('DOM.requestNode', { objectId });
      const { nodeIds } = await frame.send('DOM.querySelectorAll', { nodeId, selector });
      if (nodeIds.length > MAX_CANDIDATES) throw Error('BROWSER_LOCATOR_CANDIDATE_LIMIT');
      return nodeIds;
    } finally { await frame.send('Runtime.releaseObject', { objectId }).catch(() => {}); }
  }

  // Map the isolated-world prefilter result to backend node ids, releasing every handle.
  // DOM.requestNode would push every ancestor's children to the client: megabytes
  // of node descriptions on a page with tens of thousands of siblings.
  async #prefiltered(frame, kind, value, mode, stopAfter = MAX_CANDIDATES + 1) {
    matcher(value, mode); // Validates the locator before any page work.
    await frame.send('DOM.getDocument', { depth: 0 });
    const expression = '(() => { const normalize = ' + normalize + '; return (' + prefilterElements + ')('
      + [kind, value, mode, MAX_CANDIDATES, 100000, stopAfter].map(item => JSON.stringify(item)).join(',')
      + ',' + describeElement + ',' + matcher + '); })()';
    const list = await frame.evaluate(expression, false);
    if (list?.subtype === 'null') throw Error('BROWSER_LOCATOR_SCAN_LIMIT');
    if (!list?.objectId) return [];
    const handles = [];
    try {
      const { result } = await frame.send('Runtime.getProperties', { objectId: list.objectId, ownProperties: true });
      const elements = result.filter(property => /^\d+$/u.test(property.name) && property.value?.objectId);
      handles.push(...elements.map(property => property.value.objectId));
      if (elements.length > MAX_CANDIDATES) throw Error('BROWSER_LOCATOR_CANDIDATE_LIMIT');
      const ids = [];
      for (const property of elements) {
        const { node } = await frame.send('DOM.describeNode', { objectId: property.value.objectId, depth: 0 });
        ids.push(node.backendNodeId);
      }
      return ids;
    } finally {
      for (const objectId of [list.objectId, ...handles]) await frame.send('Runtime.releaseObject', { objectId }).catch(() => {});
    }
  }

  async describe(frame, target) {
    const { object } = await frame.send('DOM.resolveNode', { ...target, executionContextId: frame.executionContextId });
    try {
      const reply = await frame.send('Runtime.callFunctionOn', { objectId: object.objectId,
        functionDeclaration: describeElement.toString(), returnByValue: true });
      if (reply.exceptionDetails || !reply.result?.value?.attached) throw Error('ELEMENT_DETACHED');
      return reply.result.value;
    } finally { await frame.send('Runtime.releaseObject', { objectId: object.objectId }).catch(() => {}); }
  }

  async snapshot(scope, limit) {
    const frame = await this.#frame(scope);
    const { nodes } = await frame.send('Accessibility.getFullAXTree', { depth: 8, frameId: frame.frameId });
    const epoch = ++this.#epoch;
    const refs = new Map();
    this.#snapshot = { ...frame, epoch, refs };
    const tagged = nodes.filter(node => !node.ignored).slice(0, limit).map((node, index) => {
      if (!node.backendDOMNodeId) return node;
      const ref = this.#id + ':' + epoch + ':' + index;
      refs.set(ref, node.backendDOMNodeId);
      return { ...node, ref };
    });
    return { nodes: tagged, epoch, total: nodes.length,
      identity: JSON.stringify([frame.sessionId, frame.frameId, frame.loaderId, frame.executionContextId]) };
  }

  async resolve(locator, { frameScope, all = false } = {}) {
    if (typeof locator === 'string') locator = { css: locator };
    if (!locator || typeof locator !== 'object' || Array.isArray(locator)) throw Error('BROWSER_INVALID_LOCATOR');
    const keys = ['role', 'label', 'text', 'css', 'snapshotRef'].filter(key => Object.hasOwn(locator, key));
    if (keys.length !== 1 || (locator.index !== undefined && (!Number.isSafeInteger(locator.index) || locator.index < 0))) {
      throw Error('BROWSER_INVALID_LOCATOR');
    }
    const [key] = keys;
    const frame = await this.#frame(frameScope);
    let candidates;
    let truncated = false;
    if (key === 'snapshotRef') {
      const previous = this.#snapshot;
      const backendNodeId = previous?.refs.get(locator.snapshotRef);
      if (!backendNodeId || ['sessionId', 'frameId', 'executionContextId', 'loaderId', 'revision']
        .some(field => previous[field] !== frame[field])) throw Error('STALE_SNAPSHOT_REF');
      candidates = [{ backendNodeId }];
    } else if (key === 'role') {
      if (typeof locator.role !== 'string' || !/^[a-zA-Z][a-zA-Z0-9]{0,63}$/u.test(locator.role)) throw Error('BROWSER_INVALID_LOCATOR');
      const matches = locator.name === undefined ? () => true : matcher(locator.name, locator.match ?? 'exact');
      const { nodes } = await frame.send('Accessibility.getFullAXTree', { frameId: frame.frameId });
      candidates = nodes.filter(node => !node.ignored && node.backendDOMNodeId && node.role?.value === locator.role && matches(node.name?.value))
        .map(node => ({ backendNodeId: node.backendDOMNodeId }));
      if (candidates.length > MAX_CANDIDATES) throw Error('BROWSER_LOCATOR_CANDIDATE_LIMIT');
    } else {
      const mode = locator.match ?? (key === 'label' ? 'exact' : 'substring');
      const stopAfter = (!all && locator.index === undefined && locator.strict !== false)
        ? 2
        : MAX_CANDIDATES + 1;
      const ids = key === 'css' ? await this.#query(frame, this.#selector(locator.css))
        : await this.#prefiltered(frame, key, locator[key], mode, stopAfter);
      truncated = key !== 'css' && stopAfter === 2 && ids.length >= 2;
      candidates = ids.map(id => key === 'css' ? { nodeId: id } : { backendNodeId: id });
    }
    if (all) return { frame, targets: candidates };
    if (locator.index === undefined && locator.strict !== false && candidates.length > 1) {
      const summaries = await Promise.all(candidates.slice(0, 5).map(async target => ({ tag: (await this.describe(frame, target)).tag })));
      const countLabel = truncated ? '>=2' : String(candidates.length);
      throw Error('AMBIGUOUS_LOCATOR: ' + countLabel + ' matches ' + JSON.stringify(summaries));
    }
    const target = candidates[locator.index ?? 0];
    if (!target) throw Error('ELEMENT_NOT_FOUND');
    return { frame, target };
  }
}
