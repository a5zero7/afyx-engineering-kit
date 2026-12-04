import { createHash } from 'node:crypto';
import { readFileSync, lstatSync, writeFileSync } from 'node:fs';
import { readArchive } from '../afyx-document-archive.mjs';

const receipt = (bytes, kind, path) => ({ kind, path, bytes: bytes.length,
  sha256: createHash('sha256').update(bytes).digest('hex') });

export function saveScreenshot(path, data) {
  const bytes = Buffer.from(data, 'base64');
  if (bytes.length > 3_000_000 || !bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) {
    throw Error('BROWSER_INVALID_SCREENSHOT');
  }
  writeFileSync(path, bytes, { flag: 'wx', mode: 0o600 });
  return receipt(bytes, 'png', path);
}

function csvRows(bytes) {
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  let quoted = false, closedQuote = false, fieldStart = true, rows = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') i++;
      else if (c === '"') { quoted = false; closedQuote = true; }
    } else if (c === ',' || c === '\n' || c === '\r') {
      if (c !== ',') { rows++; if (c === '\r' && text[i + 1] === '\n') i++; }
      fieldStart = true;
      closedQuote = false;
    } else {
      if (closedQuote || c === '\0' || (c === '"' && !fieldStart)) throw Error('BROWSER_INVALID_CSV');
      quoted = c === '"';
      fieldStart = false;
    }
  }
  if (quoted || !text.length) throw Error('BROWSER_INVALID_CSV');
  return rows + (/\r$|\n$/u.test(text) ? 0 : 1);
}

export function exportDownload(temporary, output, kind, maximum) {
  const stat = lstatSync(temporary);
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > maximum || stat.size === 0) throw Error('BROWSER_DOWNLOAD_FILE_DENIED');
  const bytes = readFileSync(temporary);
  if (bytes.length !== stat.size) throw Error('BROWSER_DOWNLOAD_FILE_CHANGED');
  let rows;
  if (kind === 'pdf') {
    if (bytes.subarray(0, 5).toString() !== '%PDF-' || !bytes.subarray(-1024).includes(Buffer.from('%%EOF'))) throw Error('BROWSER_INVALID_PDF');
  } else if (kind === 'xlsx') {
    const entries = readArchive(bytes, { maxEntries: 256, maxInputBytes: maximum, maxInflatedBytes: 8_000_000, maxEntryBytes: 2_000_000 }, () => {});
    if (!['[Content_Types].xml', '_rels/.rels', 'xl/workbook.xml'].every(name => entries.has(name))
      || ![...entries.keys()].some(name => /^xl\/worksheets\/sheet\d+\.xml$/u.test(name))) throw Error('BROWSER_INVALID_XLSX');
  } else if (kind === 'csv') rows = csvRows(bytes);
  else throw Error('BROWSER_UNSUPPORTED_DOWNLOAD_FORMAT');
  writeFileSync(output, bytes, { flag: 'wx', mode: 0o600 });
  return { ...receipt(bytes, kind, output), ...(rows !== undefined ? { rows } : {}) };
}

export function prepareMask(id, selectors, boxes) {
  const style = document.createElement('style');
  style.id = id;
  const masks = [];
  try {
    for (const selector of ['input,textarea,[contenteditable]', ...selectors]) {
      const nodes = document.querySelectorAll(selector);
      if (nodes.length > 250) throw Error('BROWSER_MASK_LIMIT');
      masks.push(...nodes);
    }
    style.textContent = 'input,textarea,[contenteditable]{visibility:hidden!important}';
    document.documentElement.append(style);
    for (const box of [...masks.map(node => {
      const r = node.getBoundingClientRect();
      // Preserve the layout. Rectangular overlays cover the entire rendered box.
      return [r.x + scrollX, r.y + scrollY, r.width, r.height];
    }), ...boxes]) {
      if (!box[2] || !box[3]) continue;
      const div = document.createElement('div');
      div.setAttribute('data-afyx-mask', id);
      for (const [key, value] of Object.entries({ position: 'absolute', left: box[0] + 'px', top: box[1] + 'px',
        width: box[2] + 'px', height: box[3] + 'px', background: 'black', 'z-index': '2147483647', 'pointer-events': 'none',
        opacity: '1', visibility: 'visible', display: 'block' })) div.style.setProperty(key, value, 'important');
      document.documentElement.append(div);
    }
    return { count: document.querySelectorAll('[data-afyx-mask="' + id + '"]').length };
  } catch {
    style.remove();
    document.querySelectorAll('[data-afyx-mask="' + id + '"]').forEach(node => node.remove());
    return null;
  }
}

/**
 * Hide every editable value before a capture: document, open shadow roots, and
 * same-origin iframes. Inline styles apply across shadow boundaries, unlike an
 * injected stylesheet. Runs in the page; restoreEditable() undoes it by id.
 */
export function hideEditable(id) {
  const selector = 'input,textarea,select,[contenteditable]:not([contenteditable="false"])';
  const hidden = [];
  (window.__afyxHiddenEditable ??= new Map()).set(id, hidden);
  const queue = [document];
  let visited = 0;
  for (let index = 0; index < queue.length; index++) {
    const root = queue[index];
    const all = root.querySelectorAll('*');
    for (const node of all) {
      if (++visited > 50_000) return false;
      if (node.matches(selector)) {
        hidden.push([node, node.style.getPropertyValue('visibility'), node.style.getPropertyPriority('visibility')]);
        node.style.setProperty('visibility', 'hidden', 'important');
      }
      if (node.shadowRoot) queue.push(node.shadowRoot);
      if (node.tagName === 'IFRAME' || node.tagName === 'FRAME') {
        try { if (node.contentDocument) queue.push(node.contentDocument); } catch { /* cross-origin: its own target */ }
      }
    }
  }
  return true;
}

export function restoreEditable(id) {
  const hidden = window.__afyxHiddenEditable?.get(id) ?? [];
  for (const [node, value, priority] of hidden) {
    if (value) node.style.setProperty('visibility', value, priority);
    else node.style.removeProperty('visibility');
  }
  window.__afyxHiddenEditable?.delete(id);
  return hidden.length;
}

const EDITABLE_NODE_NAMES = new Set(['INPUT', 'TEXTAREA', 'SELECT']);

function isEditableCdpNode(node) {
  if (!node || node.nodeType !== 1 || !node.backendNodeId) return false;
  if (EDITABLE_NODE_NAMES.has(node.nodeName)) return true;
  const attrs = node.attributes;
  if (!Array.isArray(attrs)) return false;
  for (let i = 0; i < attrs.length; i += 2) {
    if (String(attrs[i]).toLowerCase() === 'contenteditable') {
      return String(attrs[i + 1] ?? '').toLowerCase() !== 'false';
    }
  }
  return false;
}

/**
 * Walk a CDP DOM tree (including open/closed shadowRoots and same-origin
 * contentDocument subtrees) in Node.js and collect backendNodeIds of editable nodes.
 */
export function collectEditableBackendNodeIds(root, result = []) {
  if (!root) return result;
  const stack = [root];
  while (stack.length > 0) {
    const node = stack.pop();
    if (!node) continue;
    if (isEditableCdpNode(node)) result.push(node.backendNodeId);
    if (Array.isArray(node.children)) {
      for (let i = node.children.length - 1; i >= 0; i--) stack.push(node.children[i]);
    }
    if (Array.isArray(node.shadowRoots)) {
      for (let i = node.shadowRoots.length - 1; i >= 0; i--) stack.push(node.shadowRoots[i]);
    }
    if (node.contentDocument) stack.push(node.contentDocument);
  }
  return result;
}

export function hideEditableNode() {
  const value = this.style.getPropertyValue('visibility');
  const priority = this.style.getPropertyPriority('visibility');
  this.style.setProperty('visibility', 'hidden', 'important');
  return { value, priority };
}

export function restoreEditableNode(value, priority) {
  if (value) this.style.setProperty('visibility', value, priority || '');
  else this.style.removeProperty('visibility');
  return true;
}
