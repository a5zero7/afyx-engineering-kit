import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import { isAbsolute, join, relative, sep } from 'node:path';
import { isSensitiveFilePath } from '../afyx-context-source.mjs';

function pythonFiles(root) {
  const dirs = [root], files = [];
  let visited = 0, bytes = 0;
  while (dirs.length) {
    const directory = dirs.pop();
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (++visited > 4000) return { files, complete: false };
      if (entry.name.startsWith('.') || ['node_modules', '__pycache__', 'vendor', 'dist'].includes(entry.name)) continue;
      const path = join(directory, entry.name);
      if (entry.isSymbolicLink() || isSensitiveFilePath(path)) continue;
      if (entry.isDirectory()) dirs.push(path);
      else if (entry.isFile() && entry.name.endsWith('.py')) {
        const stat = lstatSync(path);
        if (!stat.isFile() || stat.nlink !== 1) continue;
        bytes += stat.size;
        if (files.length >= 128 || bytes > 8_000_000 || stat.size > 262144) return { files, complete: false };
        files.push(path);
      }
    }
  }
  return { files: files.sort(), complete: true };
}

function exactMethods(path, root, model, method) {
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > 262144) return [];
  const lines = readFileSync(path, 'utf8').split(/\r?\n/u);
  const classes = lines.flatMap((text, index) => /^\S/u.test(text) && !text.startsWith('#') ? [index] : []);
  const found = [];
  for (const [index, start] of classes.entries()) {
    if (!/^class\s+[A-Za-z_]\w*(?:\([^\r\n]*\))?\s*:/u.test(lines[start])) continue;
    const body = lines.slice(start + 1, classes[index + 1] ?? lines.length);
    const declaration = body.map(line => /^( +)_(?:name|inherit)\s*=\s*(['"])([a-z_][a-z0-9_.]{0,100})\2\s*(?:#.*)?$/u.exec(line))
      .find(match => match?.[3] === model);
    if (!declaration) continue;
    for (const [offset, text] of body.entries()) {
      if (!text.startsWith(declaration[1])) continue;
      const definition = /^(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(/u.exec(text.slice(declaration[1].length));
      if (definition?.[1] === method) found.push({ file: relative(root, path).split(sep).join('/'), line: start + offset + 2, symbol: method });
    }
  }
  return found;
}

export async function correlateBrowserEvidence({ console, network, root, graphLookup }) {
  const frontend = console.flatMap(row => (row.stack ?? []).filter(frame => frame.sourceMapResolved && frame.source)
    .map(frame => ({ ...frame.source, symbol: frame.functionName || null, confidence: 'VERIFIED' }))).slice(0, 24);
  const failures = network.flatMap(row => {
    if (!(row.rpcError || row.failed || row.status >= 400)) return [];
    try {
      const match = /^\/web\/dataset\/call_kw\/([a-z_][a-z0-9_.]{0,100})\/([a-zA-Z_]\w{0,100})\/?$/u.exec(new URL(row.url).pathname);
      return match ? [{ model: match[1], method: match[2] }] : [];
    } catch { return []; }
  }).slice(-16);
  const inventory = root ? pythonFiles(root) : { files: [], complete: false };
  const backend = [];
  let graphBudget = 2;
  for (const { model, method } of failures) {
    const candidates = inventory.files.flatMap(path => exactMethods(path, root, model, method));
    if (candidates.length > 1) {
      backend.push({ model, method, confidence: 'AMBIGUOUS', candidates: candidates.slice(0, 8) });
      continue;
    }
    if (!inventory.complete || candidates.length !== 1) {
      backend.push({ model, method, confidence: 'UNKNOWN' });
      continue;
    }
    const [candidate] = candidates;
    let graphMatch = false;
    if (typeof graphLookup === 'function' && graphBudget > 0) {
      graphBudget--;
      try {
        const indexed = await graphLookup({ model, method });
        graphMatch = Array.isArray(indexed) && indexed.some(entry =>
          typeof entry.file === 'string' && !isAbsolute(entry.file) && entry.file.replaceAll('\\', '/') === candidate.file
          && (entry.kind === 'graph-declaration' ? entry.value === model : entry.line === candidate.line && entry.symbol === candidate.symbol));
      } catch { /* optional corroboration has no effect on the source result */ }
    }
    backend.push({ model, method, ...candidate, confidence: 'VERIFIED', ...(graphMatch ? { graphCorroborated: true } : {}) });
  }
  const confidence = backend.some(row => row.confidence === 'AMBIGUOUS') ? 'AMBIGUOUS'
    : (frontend.length || backend.length) && backend.every(row => row.confidence === 'VERIFIED') ? 'VERIFIED' : 'UNKNOWN';
  return { confidence, frontend, backend, advisory: { execution: 'PROPOSED_NOT_EXECUTED', steps: ['analysis', 'verification', 'report'] } };
}
