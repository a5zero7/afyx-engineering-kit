/**
 * AFYX Composite Source Intelligence (AfyxSourceIntelligence/v1).
 *
 * Original AFYX-native, dependency-free, workspace-contained implementation for:
 * - Bounded multi-query composite source search (text, regex, glob, symbol)
 * - Lightweight stateless multi-language source outlining with optional verified Graph reuse
 * - Symbol-to-range resolution supporting unified retrieveLineRanges()
 */

import { closeSync, existsSync, fstatSync, openSync, readdirSync, readSync, realpathSync } from 'node:fs';
import { extname, join, relative, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { sha256Bytes } from './artifact-lineage.js';
import { MassiveContextNavigator } from './massive-context.js';
import { assertPathContained } from './path-containment.js';

export const SOURCE_INTELLIGENCE_CONTRACT = 'AfyxSourceIntelligence/v1';

const DEFAULT_IGNORE_DIRS = new Set([
  '.git',
  'node_modules',
  '.afyx',
  '.afyx-graph',
  '.afyx-graph-g2',
  '.afyx-ledger',
  '.next',
  '.nuxt',
  '.venv',
  'venv',
  '__pycache__',
  'dist',
  'build',
  'coverage',
  'target',
]);

const PRIVATE_FILE = /^(?:\.env(?:\..*)?|id_(?:rsa|ed25519))|(?:\.pem|\.key)$/i;
const PRIVATE_DIRECTORY = /^(?:\.afyx(?:-.*)?|\.codex|\.claude|\.gemini|\.agents|\.ssh)$/i;

const HARD_MAX_FILES_VISITED = 10_000;
const HARD_MAX_FILE_BYTES = 8 * 1024 * 1024;
const HARD_MAX_TOTAL_READ_BYTES = 32 * 1024 * 1024;
const HARD_MAX_QUERIES = 16;
const HARD_MAX_OUTLINE_FILES = 40;
const DEFAULT_MAX_CONTEXT_BYTES = 16_384;
const DEFAULT_MAX_TRAVERSAL_MS = 8_000;
const DEFAULT_MAX_RESULTS_PER_QUERY = 25;

const LANGUAGE_BY_EXT = new Map([
  ['.js', 'javascript'],
  ['.mjs', 'javascript'],
  ['.cjs', 'javascript'],
  ['.jsx', 'javascript'],
  ['.ts', 'typescript'],
  ['.mts', 'typescript'],
  ['.cts', 'typescript'],
  ['.tsx', 'typescript'],
  ['.py', 'python'],
  ['.go', 'go'],
  ['.rs', 'rust'],
  ['.c', 'c-family'],
  ['.h', 'c-family'],
  ['.cpp', 'c-family'],
  ['.hpp', 'c-family'],
  ['.java', 'c-family'],
  ['.cs', 'c-family'],
  ['.md', 'markdown'],
  ['.markdown', 'markdown'],
  ['.json', 'json'],
  ['.yml', 'yaml'],
  ['.yaml', 'yaml'],
]);

function toPosix(relPath) {
  return relPath.replace(/\\/g, '/');
}

function isPrivateRelativePath(relPath) {
  const parts = toPosix(relPath).split('/').filter(Boolean);
  if (parts.length === 0) return false;
  if (PRIVATE_FILE.test(parts[parts.length - 1])) return true;
  return parts.slice(0, -1).some((part) => PRIVATE_DIRECTORY.test(part));
}

function resolveCanonicalRoots(workspaceRoot) {
  if (typeof workspaceRoot !== 'string' || !workspaceRoot.trim()) {
    const err = new TypeError('workspaceRoot must be a non-empty string.');
    err.code = 'INVALID_WORKSPACE_ROOT';
    throw err;
  }
  const logicalRoot = resolve(workspaceRoot);
  if (!existsSync(logicalRoot)) {
    const err = new Error(`Workspace root does not exist: ${workspaceRoot}`);
    err.code = 'WORKSPACE_NOT_FOUND';
    throw err;
  }
  const canonicalRoot = realpathSync.native(logicalRoot);
  return { logicalRoot, canonicalRoot };
}

function readContainedTextFile(logicalRoot, canonicalRoot, relOrAbsPath, limits) {
  let canonical;
  try {
    const opts = { expectFile: true, mustExist: true };
    const logicalCandidate = assertPathContained(resolve(logicalRoot, relOrAbsPath), logicalRoot, opts);
    canonical = assertPathContained(logicalCandidate, canonicalRoot, opts);
  } catch (err) {
    return { ok: false, reason: err?.code || 'PATH_NOT_CONTAINED' };
  }

  const relPath = toPosix(relative(canonicalRoot, canonical));
  if (!relPath || isPrivateRelativePath(relPath)) {
    return { ok: false, reason: 'PRIVATE_PATH_EXCLUDED', path: relPath || relOrAbsPath };
  }

  let fd = null;
  try {
    fd = openSync(canonical, 'r');
    const st = fstatSync(fd);
    if (!st.isFile()) return { ok: false, reason: 'NOT_A_FILE', path: relPath };
    if (limits.rejectHardlinks !== false && st.nlink > 1) {
      return { ok: false, reason: 'HARDLINK_REJECTED', path: relPath };
    }
    if (st.size > limits.maxFileBytes) {
      return { ok: false, reason: 'FILE_TOO_LARGE', path: relPath, sizeBytes: st.size };
    }
    if (limits.totalBytesRead + st.size > limits.maxTotalReadBytes) {
      return { ok: false, reason: 'AGGREGATE_READ_BUDGET_EXCEEDED', path: relPath, sizeBytes: st.size };
    }
    const buf = Buffer.alloc(st.size);
    let offset = 0;
    while (offset < st.size) {
      const n = readSync(fd, buf, offset, st.size - offset, offset);
      if (n <= 0) break;
      offset += n;
    }
    if (offset !== st.size) {
      return { ok: false, reason: 'FILE_MUTATED_DURING_READ', path: relPath };
    }
    if (buf.includes(0)) {
      return { ok: false, reason: 'BINARY_FILE_UNSUPPORTED', path: relPath };
    }
    limits.totalBytesRead += offset;
    limits.fileReadCount += 1;
    return {
      ok: true,
      path: relPath,
      bytes: offset,
      sha256: sha256Bytes(buf),
      text: buf.toString('utf8'),
    };
  } catch (err) {
    return { ok: false, reason: err?.code || 'READ_FAILED', path: relPath };
  } finally {
    if (fd !== null) {
      try { closeSync(fd); } catch { /* ignore */ }
    }
  }
}

function globToRegExp(globPattern) {
  const normalized = toPosix(globPattern.trim());
  let regex = '^';
  let i = 0;
  while (i < normalized.length) {
    const ch = normalized[i];
    if (ch === '*') {
      if (normalized[i + 1] === '*') {
        if (normalized[i + 2] === '/') {
          regex += '(?:.*/)?';
          i += 3;
          continue;
        }
        regex += '.*';
        i += 2;
        continue;
      }
      regex += '[^/]*';
      i += 1;
    } else if (ch === '?') {
      regex += '[^/]';
      i += 1;
    } else {
      regex += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
      i += 1;
    }
  }
  regex += '$';
  return new RegExp(regex);
}

function findBraceBlockEnd(lines, startIdx) {
  let depth = 0;
  let seenOpen = false;
  for (let i = startIdx; i < lines.length; i++) {
    const line = lines[i];
    for (let j = 0; j < line.length; j++) {
      const ch = line[j];
      if (ch === '{') {
        depth += 1;
        seenOpen = true;
      } else if (ch === '}') {
        depth -= 1;
        if (seenOpen && depth <= 0) return i + 1;
      }
    }
    if (!seenOpen && i > startIdx + 2) break;
  }
  return startIdx + 1;
}

function findIndentBlockEnd(lines, startIdx) {
  const headerLine = lines[startIdx];
  const baseIndent = headerLine.match(/^(\s*)/)?.[1].length ?? 0;
  let lastNonEmpty = startIdx + 1;
  for (let i = startIdx + 1; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim() || /^\s*#/.test(line)) continue;
    const indent = line.match(/^(\s*)/)?.[1].length ?? 0;
    if (indent <= baseIndent) return lastNonEmpty;
    lastNonEmpty = i + 1;
  }
  return lastNonEmpty;
}

/**
 * Extract lightweight structural symbols from source text without persistent indexes.
 * Reports unsupported languages honestly.
 */
export function extractSourceOutline(text, filePath, options = {}) {
  if (typeof text !== 'string') {
    throw new TypeError('text must be a string.');
  }
  const ext = extname(String(filePath || '')).toLowerCase();
  const language = LANGUAGE_BY_EXT.get(ext) || null;
  const lines = text.split(/\r?\n/);

  if (!language) {
    return {
      status: 'UNSUPPORTED',
      reason: 'UNSUPPORTED_LANGUAGE',
      language: null,
      totalLines: lines.length,
      symbols: [],
      source: 'stateless-parser',
    };
  }

  const maxSymbols = Number.isSafeInteger(options.maxSymbols) && options.maxSymbols > 0
    ? options.maxSymbols
    : 200;
  const symbols = [];
  let truncated = false;

  const pushSymbol = (kind, name, startLine, endLine, signature) => {
    if (symbols.length >= maxSymbols) {
      truncated = true;
      return false;
    }
    symbols.push({
      kind,
      name,
      startLine,
      endLine: Math.max(startLine, endLine),
      signature: signature.trim().slice(0, 180),
      source: 'stateless-parser',
    });
    return true;
  };

  if (language === 'javascript' || language === 'typescript') {
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) continue;

      let m = trimmed.match(/^(?:export\s+(?:default\s+)?)?(?:async\s+)?function\s*\*?\s+([A-Za-z_$][\w$]*)\s*\(/);
      if (m) {
        if (!pushSymbol('function', m[1], i + 1, findBraceBlockEnd(lines, i), trimmed)) break;
        continue;
      }
      m = trimmed.match(/^(?:export\s+(?:default\s+)?)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/);
      if (m) {
        if (!pushSymbol('class', m[1], i + 1, findBraceBlockEnd(lines, i), trimmed)) break;
        continue;
      }
      if (language === 'typescript') {
        m = trimmed.match(/^(?:export\s+)?(interface|type|enum)\s+([A-Za-z_$][\w$]*)/);
        if (m) {
          const end = m[1] === 'type' && !trimmed.includes('{') ? i + 1 : findBraceBlockEnd(lines, i);
          if (!pushSymbol(m[1], m[2], i + 1, end, trimmed)) break;
          continue;
        }
      }
      m = trimmed.match(/^(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s+)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/);
      if (m) {
        const end = trimmed.includes('{') ? findBraceBlockEnd(lines, i) : i + 1;
        if (!pushSymbol('function', m[1], i + 1, end, trimmed)) break;
      }
    }
  } else if (language === 'python') {
    for (let i = 0; i < lines.length; i++) {
      const trimmed = lines[i].trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const m = trimmed.match(/^(?:async\s+)?(def|class)\s+([A-Za-z_]\w*)/);
      if (m) {
        const kind = m[1] === 'class' ? 'class' : 'function';
        if (!pushSymbol(kind, m[2], i + 1, findIndentBlockEnd(lines, i), trimmed)) break;
      }
    }
  } else if (language === 'go' || language === 'rust') {
    for (let i = 0; i < lines.length; i++) {
      const trimmed = lines[i].trim();
      if (!trimmed || trimmed.startsWith('//')) continue;
      const m = language === 'go'
        ? trimmed.match(/^func\s+(?:\([^)]+\)\s*)?([A-Za-z_]\w*)\s*\(|^type\s+([A-Za-z_]\w*)\s+(struct|interface)/)
        : trimmed.match(/^(?:pub(?:\([^)]+\))?\s+)?(?:async\s+)?(fn|struct|enum|trait|impl)\s+([A-Za-z_]\w*)/);
      if (m) {
        const kind = language === 'go' ? (m[3] || 'function') : (m[1] === 'fn' ? 'function' : m[1]);
        const name = language === 'go' ? (m[1] || m[2]) : m[2];
        if (!pushSymbol(kind, name, i + 1, findBraceBlockEnd(lines, i), trimmed)) break;
      }
    }
  } else if (language === 'c-family') {
    for (let i = 0; i < lines.length; i++) {
      const trimmed = lines[i].trim();
      if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('/*')) continue;
      let m = trimmed.match(/^(?:public|private|protected|internal|static|final|abstract|\s)*(class|struct|interface|enum)\s+([A-Za-z_]\w*)/);
      if (m) {
        if (!pushSymbol(m[1], m[2], i + 1, findBraceBlockEnd(lines, i), trimmed)) break;
        continue;
      }
      m = trimmed.match(/^(?:[\w:<>*&\s]+?)\s+([A-Za-z_]\w*)\s*\([^;]*\)\s*(?:\{|$)/);
      if (m && !/^(?:if|for|while|switch|catch|return)$/.test(m[1])) {
        if (!pushSymbol('function', m[1], i + 1, findBraceBlockEnd(lines, i), trimmed)) break;
      }
    }
  } else if (language === 'markdown') {
    for (let i = 0; i < lines.length; i++) {
      const m = lines[i].match(/^(#{1,6})\s+(.+)$/);
      if (m) {
        if (!pushSymbol(`h${m[1].length}`, m[2].trim(), i + 1, i + 1, lines[i])) break;
      }
    }
  } else if (language === 'json') {
    try {
      const parsed = JSON.parse(text);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        for (const key of Object.keys(parsed)) {
          const idx = lines.findIndex((ln) => ln.includes(`"${key}"`));
          const lineNo = idx >= 0 ? idx + 1 : 1;
          if (!pushSymbol('key', key, lineNo, lineNo, key)) break;
        }
      }
    } catch {
      return {
        status: 'PARTIAL',
        reason: 'JSON_PARSE_FAILED',
        language,
        totalLines: lines.length,
        symbols: [],
        source: 'stateless-parser',
      };
    }
  } else if (language === 'yaml') {
    for (let i = 0; i < lines.length; i++) {
      const m = lines[i].match(/^([A-Za-z0-9_.-]+)\s*:/);
      if (m) {
        if (!pushSymbol('key', m[1], i + 1, i + 1, lines[i])) break;
      }
    }
  }

  return {
    status: truncated ? 'PARTIAL' : 'OK',
    reason: truncated ? 'MAX_SYMBOLS_REACHED' : null,
    language,
    totalLines: lines.length,
    symbols,
    source: 'stateless-parser',
  };
}

/**
 * Generate bounded multi-file source outlines on demand, reusing verified fresh Graph symbols
 * when supplied by the caller or falling back to scoped stateless parsing.
 */
export function outlineSources(workspaceRoot, filePaths, options = {}) {
  if (!Array.isArray(filePaths) || filePaths.length === 0) {
    throw new TypeError('filePaths must be a non-empty array.');
  }
  const { logicalRoot, canonicalRoot } = resolveCanonicalRoots(workspaceRoot);
  const maxContextBytes = Number.isSafeInteger(options.maxContextBytes) && options.maxContextBytes > 0
    ? options.maxContextBytes
    : DEFAULT_MAX_CONTEXT_BYTES;
  const limits = {
    maxFileBytes: Number.isSafeInteger(options.maxFileBytes) && options.maxFileBytes > 0
      ? Math.min(options.maxFileBytes, HARD_MAX_FILE_BYTES)
      : 2 * 1024 * 1024,
    maxTotalReadBytes: Number.isSafeInteger(options.maxTotalReadBytes) && options.maxTotalReadBytes > 0
      ? Math.min(options.maxTotalReadBytes, HARD_MAX_TOTAL_READ_BYTES)
      : HARD_MAX_TOTAL_READ_BYTES,
    rejectHardlinks: options.rejectHardlinks !== false,
    totalBytesRead: 0,
    fileReadCount: 0,
  };

  const uniquePaths = [];
  const seenInputs = new Set();
  for (const item of filePaths) {
    if (typeof item !== 'string' || !item.trim()) continue;
    const trimmed = item.trim();
    if (!seenInputs.has(trimmed)) {
      seenInputs.add(trimmed);
      uniquePaths.push(trimmed);
    }
  }

  const boundedPaths = uniquePaths.slice(0, HARD_MAX_OUTLINE_FILES);
  const omittedFiles = Math.max(0, uniquePaths.length - boundedPaths.length);
  const graphVerified = options.graphFresh === true && options.graphSymbolsByFile && typeof options.graphSymbolsByFile === 'object'
    ? options.graphSymbolsByFile
    : null;

  const outlines = [];
  const errors = [];
  let usedBytes = 0;
  let truncated = omittedFiles > 0;
  const seenCanonicalPaths = new Set();

  for (const reqPath of boundedPaths) {
    if (usedBytes >= maxContextBytes) {
      truncated = true;
      break;
    }
    const readRes = readContainedTextFile(logicalRoot, canonicalRoot, reqPath, limits);
    if (!readRes.ok) {
      errors.push({ path: reqPath, reason: readRes.reason });
      continue;
    }
    if (seenCanonicalPaths.has(readRes.path)) continue;
    seenCanonicalPaths.add(readRes.path);

    let outline;
    if (graphVerified && Array.isArray(graphVerified[readRes.path])) {
      outline = {
        status: 'OK',
        reason: null,
        language: LANGUAGE_BY_EXT.get(extname(readRes.path).toLowerCase()) || null,
        totalLines: readRes.text.split(/\r?\n/).length,
        symbols: graphVerified[readRes.path].map((sym) => ({ ...sym, source: 'graph-verified' })),
        source: 'graph-verified',
      };
    } else {
      outline = extractSourceOutline(readRes.text, readRes.path, options);
    }

    const entry = {
      path: readRes.path,
      fileSha256: readRes.sha256,
      ...outline,
    };
    const entryBytes = Buffer.byteLength(JSON.stringify(entry), 'utf8');
    if (usedBytes + entryBytes > maxContextBytes && outlines.length > 0) {
      truncated = true;
      break;
    }
    usedBytes += entryBytes;
    outlines.push(entry);
  }

  return {
    contract: SOURCE_INTELLIGENCE_CONTRACT,
    mode: 'LIGHTWEIGHT_OUTLINE',
    filesRequested: uniquePaths.length,
    fileReadCount: limits.fileReadCount,
    totalBytesRead: limits.totalBytesRead,
    totalBytesReturned: usedBytes,
    withinBudget: usedBytes <= maxContextBytes,
    truncated,
    omittedFiles,
    outlines,
    errors,
  };
}

function walkScopedFiles(logicalRoot, canonicalRoot, subPath, limits, startMs) {
  let startDir = canonicalRoot;
  if (subPath) {
    const opts = { mustExist: true };
    const logicalCandidate = assertPathContained(resolve(logicalRoot, subPath), logicalRoot, opts);
    startDir = assertPathContained(logicalCandidate, canonicalRoot, opts);
  }

  const collected = [];
  let truncated = false;
  let truncationReason = null;
  const stack = [startDir];

  while (stack.length > 0) {
    if (performance.now() - startMs > limits.maxTraversalMs) {
      truncated = true;
      truncationReason = 'TRAVERSAL_TIME_BUDGET_EXCEEDED';
      break;
    }
    const dir = stack.pop();
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (collected.length >= limits.maxFilesVisited) {
        truncated = true;
        truncationReason = 'MAX_FILES_VISITED_EXCEEDED';
        break;
      }
      if (entry.isSymbolicLink()) continue;
      const fullPath = join(dir, entry.name);
      const rel = toPosix(relative(canonicalRoot, fullPath));
      if (!rel || isPrivateRelativePath(rel)) continue;
      if (entry.isDirectory()) {
        if (!DEFAULT_IGNORE_DIRS.has(entry.name)) stack.push(fullPath);
        continue;
      }
      if (entry.isFile()) {
        collected.push(rel);
      }
    }
    if (truncated) break;
  }

  return { files: collected, truncated, truncationReason };
}

/**
 * Bounded multi-query composite source search supporting text, regex, glob, and symbol queries.
 * Deduplicates traversal and file reads across queries while preserving per-query results and errors.
 */
export function compositeSearchSources(workspaceRoot, queries, options = {}) {
  if (!Array.isArray(queries) || queries.length === 0) {
    throw new TypeError('queries must be a non-empty array.');
  }
  const startMs = performance.now();
  const { logicalRoot, canonicalRoot } = resolveCanonicalRoots(workspaceRoot);

  const maxContextBytes = Number.isSafeInteger(options.maxContextBytes) && options.maxContextBytes > 0
    ? options.maxContextBytes
    : DEFAULT_MAX_CONTEXT_BYTES;
  const maxFilesVisited = Number.isSafeInteger(options.maxFilesVisited) && options.maxFilesVisited > 0
    ? Math.min(options.maxFilesVisited, HARD_MAX_FILES_VISITED)
    : 2000;
  const maxTraversalMs = Number.isSafeInteger(options.maxTraversalMs) && options.maxTraversalMs > 0
    ? Math.min(options.maxTraversalMs, 30_000)
    : DEFAULT_MAX_TRAVERSAL_MS;

  const limits = {
    maxFilesVisited,
    maxTraversalMs,
    maxFileBytes: Number.isSafeInteger(options.maxFileBytes) && options.maxFileBytes > 0
      ? Math.min(options.maxFileBytes, HARD_MAX_FILE_BYTES)
      : 1024 * 1024,
    maxTotalReadBytes: Number.isSafeInteger(options.maxTotalReadBytes) && options.maxTotalReadBytes > 0
      ? Math.min(options.maxTotalReadBytes, HARD_MAX_TOTAL_READ_BYTES)
      : HARD_MAX_TOTAL_READ_BYTES,
    rejectHardlinks: options.rejectHardlinks !== false,
    totalBytesRead: 0,
    fileReadCount: 0,
  };

  const boundedQueries = queries.slice(0, HARD_MAX_QUERIES);
  const omittedQueries = Math.max(0, queries.length - boundedQueries.length);
  const scopeCache = new Map();
  const fileCache = new Map();
  const globalMatchKeys = new Set();

  const getScopedFiles = (subPath) => {
    const key = subPath ? subPath.trim() : '';
    if (!scopeCache.has(key)) {
      scopeCache.set(key, walkScopedFiles(logicalRoot, canonicalRoot, key || null, limits, startMs));
    }
    return scopeCache.get(key);
  };

  const getFile = (relPath) => {
    if (!fileCache.has(relPath)) {
      fileCache.set(relPath, readContainedTextFile(logicalRoot, canonicalRoot, relPath, limits));
    }
    return fileCache.get(relPath);
  };

  const queryResults = [];
  let usedBytes = 0;
  let truncated = omittedQueries > 0;
  let deduplicatedHits = 0;

  for (let qi = 0; qi < boundedQueries.length; qi++) {
    const q = boundedQueries[qi];
    const queryId = q?.id || `q${qi + 1}`;
    const type = q?.type;
    const pattern = typeof q?.pattern === 'string' ? q.pattern : '';
    const maxResults = Number.isSafeInteger(q?.maxResults) && q.maxResults > 0
      ? Math.min(q.maxResults, 100)
      : DEFAULT_MAX_RESULTS_PER_QUERY;

    if (!q || typeof q !== 'object' || !['text', 'regex', 'glob', 'symbol'].includes(type) || !pattern) {
      queryResults.push({
        id: queryId,
        type: type || null,
        pattern,
        status: 'ERROR',
        error: 'INVALID_QUERY',
        results: [],
        limitations: [],
      });
      continue;
    }

    let scoped;
    try {
      scoped = getScopedFiles(q.path);
    } catch (err) {
      queryResults.push({
        id: queryId,
        type,
        pattern,
        status: 'ERROR',
        error: err?.code || 'PATH_NOT_CONTAINED',
        results: [],
        limitations: [],
      });
      continue;
    }

    const fileGlobRe = typeof q.glob === 'string' && q.glob.trim() ? globToRegExp(q.glob) : null;
    const candidateFiles = fileGlobRe ? scoped.files.filter((f) => fileGlobRe.test(f)) : scoped.files;
    const limitations = [];
    if (scoped.truncated) limitations.push(scoped.truncationReason);

    let regexRe = null;
    if (type === 'regex') {
      if (pattern.length > 512) {
        queryResults.push({
          id: queryId,
          type,
          pattern,
          status: 'ERROR',
          error: 'REGEX_TOO_LONG',
          results: [],
          limitations,
        });
        continue;
      }
      try {
        regexRe = new RegExp(pattern, q.caseSensitive === false ? 'i' : '');
      } catch {
        queryResults.push({
          id: queryId,
          type,
          pattern,
          status: 'ERROR',
          error: 'REGEX_INVALID',
          results: [],
          limitations,
        });
        continue;
      }
    }

    const matches = [];
    let queryTruncated = false;

    if (type === 'glob') {
      const targetGlobRe = globToRegExp(pattern);
      for (const relPath of candidateFiles) {
        if (!targetGlobRe.test(relPath)) continue;
        if (matches.length >= maxResults) {
          queryTruncated = true;
          break;
        }
        const dedupeToken = `glob:${relPath}`;
        if (globalMatchKeys.has(dedupeToken)) {
          deduplicatedHits += 1;
        } else {
          globalMatchKeys.add(dedupeToken);
        }
        matches.push({ path: relPath });
      }
    } else {
      const needle = q.caseSensitive === false ? pattern.toLowerCase() : pattern;
      for (const relPath of candidateFiles) {
        if (matches.length >= maxResults || usedBytes >= maxContextBytes) {
          queryTruncated = true;
          break;
        }
        if (performance.now() - startMs > maxTraversalMs) {
          queryTruncated = true;
          limitations.push('EXECUTION_TIME_BUDGET_EXCEEDED');
          break;
        }
        const fileData = getFile(relPath);
        if (!fileData.ok) continue;

        if (type === 'symbol') {
          const outline = extractSourceOutline(fileData.text, relPath);
          for (const sym of outline.symbols) {
            const symName = q.caseSensitive === false ? sym.name.toLowerCase() : sym.name;
            if (symName !== needle && !symName.includes(needle)) continue;
            const dedupeToken = `loc:${relPath}:${sym.startLine}`;
            const duplicate = globalMatchKeys.has(dedupeToken);
            if (duplicate) deduplicatedHits += 1;
            else globalMatchKeys.add(dedupeToken);
            matches.push({
              path: relPath,
              line: sym.startLine,
              endLine: sym.endLine,
              kind: sym.kind,
              symbol: sym.name,
              preview: sym.signature,
              deduplicatedAcrossQueries: duplicate,
            });
            if (matches.length >= maxResults) {
              queryTruncated = true;
              break;
            }
          }
          continue;
        }

        const lines = fileData.text.split(/\r?\n/);
        for (let ln = 0; ln < lines.length; ln++) {
          const rawLine = lines[ln];
          const matched = type === 'text'
            ? (q.caseSensitive === false ? rawLine.toLowerCase().includes(needle) : rawLine.includes(needle))
            : regexRe.test(rawLine);
          if (!matched) continue;
          const lineNo = ln + 1;
          const dedupeToken = `loc:${relPath}:${lineNo}`;
          const duplicate = globalMatchKeys.has(dedupeToken);
          if (duplicate) deduplicatedHits += 1;
          else globalMatchKeys.add(dedupeToken);
          matches.push({
            path: relPath,
            line: lineNo,
            preview: rawLine.trim().slice(0, 180),
            deduplicatedAcrossQueries: duplicate,
          });
          if (matches.length >= maxResults) {
            queryTruncated = true;
            break;
          }
        }
      }
    }

    const entry = {
      id: queryId,
      type,
      pattern,
      status: queryTruncated || scoped.truncated ? 'PARTIAL' : 'OK',
      truncated: queryTruncated || scoped.truncated,
      matchCount: matches.length,
      results: matches,
      limitations,
    };

    const entryBytes = Buffer.byteLength(JSON.stringify(entry), 'utf8');
    if (usedBytes + entryBytes > maxContextBytes && queryResults.length > 0) {
      truncated = true;
      break;
    }
    usedBytes += entryBytes;
    if (entry.truncated) truncated = true;
    queryResults.push(entry);
  }

  return {
    contract: SOURCE_INTELLIGENCE_CONTRACT,
    mode: 'COMPOSITE_SOURCE_SEARCH',
    queriesReceived: queries.length,
    queriesExecuted: queryResults.length,
    omittedQueries,
    fileReadCount: limits.fileReadCount,
    uniqueFilesCached: fileCache.size,
    totalBytesRead: limits.totalBytesRead,
    totalBytesReturned: usedBytes,
    deduplicatedHits,
    withinBudget: usedBytes <= maxContextBytes,
    truncated,
    elapsedMs: Number((performance.now() - startMs).toFixed(2)),
    queryResults,
  };
}

/**
 * Extract, deduplicate, and selectively hydrate bounded source locations from
 * untrusted subprocess diagnostic output using MassiveContextNavigator.
 */
export function hydrateDiagnosticLocations(diagnosticsText, workspaceRoot, options = {}) {
  if (typeof diagnosticsText !== 'string') {
    throw new TypeError('diagnosticsText must be a string.');
  }
  const { logicalRoot, canonicalRoot } = resolveCanonicalRoots(workspaceRoot);
  const contextLines = Number.isSafeInteger(options.contextLines) && options.contextLines >= 0
    ? Math.min(options.contextLines, 10)
    : 2;
  const maxLocations = Number.isSafeInteger(options.maxLocations) && options.maxLocations > 0
    ? Math.min(options.maxLocations, 20)
    : 8;
  const maxContextBytes = Number.isSafeInteger(options.maxContextBytes) && options.maxContextBytes > 0
    ? options.maxContextBytes
    : 4096;

  const locationMap = new Map();
  const rejectedLocations = [];
  const patterns = [
    /(?:^|[\s(])((?:[A-Za-z]:[\\/])?[^\s():"']+\.(?:js|mjs|cjs|jsx|ts|mts|cts|tsx|py|go|rs|c|h|cpp|hpp|java|cs|json|yml|yaml)):(\d+)(?::\d+)?/g,
    /File\s+"([^"]+)",\s+line\s+(\d+)/g,
  ];

  const lines = diagnosticsText.split(/\r?\n/);
  for (const rawLine of lines) {
    if (locationMap.size >= maxLocations) break;
    for (const re of patterns) {
      re.lastIndex = 0;
      let match;
      while ((match = re.exec(rawLine)) !== null) {
        if (locationMap.size >= maxLocations) break;
        const rawPath = match[1];
        const lineNo = Math.max(1, Number.parseInt(match[2], 10) || 1);
        if (rawPath.includes('node_modules')) continue;
        let canonical;
        try {
          const opts = { expectFile: true, mustExist: true };
          const logicalCandidate = assertPathContained(resolve(logicalRoot, rawPath), logicalRoot, opts);
          canonical = assertPathContained(logicalCandidate, canonicalRoot, opts);
        } catch (err) {
          rejectedLocations.push({ path: rawPath, line: lineNo, reason: err?.code || 'PATH_NOT_CONTAINED' });
          continue;
        }
        const relPath = toPosix(relative(canonicalRoot, canonical));
        if (!relPath || isPrivateRelativePath(relPath)) {
          rejectedLocations.push({ path: rawPath, line: lineNo, reason: 'PRIVATE_PATH_EXCLUDED' });
          continue;
        }
        const key = `${relPath}:${lineNo}`;
        if (locationMap.has(key)) continue;
        locationMap.set(key, { path: relPath, line: lineNo });
      }
    }
  }

  if (locationMap.size === 0) {
    return {
      contract: SOURCE_INTELLIGENCE_CONTRACT,
      mode: 'ERROR_SITE_HYDRATION',
      locationsExtracted: 0,
      fileReadCount: 0,
      slices: [],
      rejectedLocations,
      truncated: false,
    };
  }

  const byFile = new Map();
  for (const loc of locationMap.values()) {
    if (!byFile.has(loc.path)) byFile.set(loc.path, []);
    byFile.get(loc.path).push([Math.max(1, loc.line - contextLines), loc.line + contextLines]);
  }

  const requests = [...byFile.entries()].map(([path, ranges]) => ({ path, ranges }));
  const nav = new MassiveContextNavigator(canonicalRoot);
  const retrieved = nav.retrieveLineRanges(requests, { maxContextBytes, mergeGap: 1 });

  return {
    contract: SOURCE_INTELLIGENCE_CONTRACT,
    mode: 'ERROR_SITE_HYDRATION',
    locationsExtracted: locationMap.size,
    fileReadCount: retrieved.fileReadCount,
    totalBytesReturned: retrieved.totalBytesReturned,
    withinBudget: retrieved.withinBudget,
    truncated: retrieved.truncated,
    slices: retrieved.slices,
    omittedSlices: retrieved.omittedSlices,
    rejectedLocations,
    errors: retrieved.errors,
  };
}
