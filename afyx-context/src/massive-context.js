/**
 * AFYX Out-of-Core Massive Context Navigator (AFYX-241 / AFYX-244 / AfyxMassiveContext/v1).
 *
 * Provides scalable, out-of-core context indexing and progressive coarse-to-fine
 * retrieval for large document archives, research notes, datasets, and monorepos.
 *
 * Hardened Capabilities:
 * - Strict workspace path containment and symlink escape prevention
 * - Bounded streaming indexing via chunked buffer reads (no full-file readFileSync)
 * - Byte-accurate offset reads using direct handle readSync for minimal memory footprint
 * - Proper multibyte UTF-8 boundary and LF/CRLF handling
 * - Stale-index invalidation on file modification or deletion
 * - Content-addressed segment identity (SHA-256 chunk hash)
 * - Strict per-task byte and token budgeting (default 16KB / ~4000 tokens)
 * - Clean-room original AFYX-native JavaScript implementation
 */

import { createArtifactLineage, sha256Bytes as sha256 } from './artifact-lineage.js';
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  openSync,
  readdirSync,
  readSync,
  statSync,
} from 'node:fs';
import { basename, extname, join, relative, resolve } from 'node:path';
import { assertPathContained, checkPathContainment } from './path-containment.js';
import { extractSourceOutline } from './source-intelligence.js';

export const MASSIVE_CONTEXT_CONTRACT = 'AfyxMassiveContext/v1';

const PRIVATE_FILE = /^(?:\.env|id_(?:rsa|ed25519))|(?:\.pem|\.key)$/i;
const PRIVATE_DIRECTORY = /^(?:\.afyx(?:-.*)?|\.codex|\.claude|\.gemini|\.agents|\.ssh)$/i;

function privatePath(path) {
  const parts = path.split(/[\\/]/);
  return PRIVATE_FILE.test(parts.at(-1)) || parts.slice(0, -1).some((part) => PRIVATE_DIRECTORY.test(part));
}

const BINARY_EXTENSIONS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.ico', '.pdf', '.zip', '.tar', '.gz',
  '.exe', '.dll', '.so', '.dylib', '.bin', '.iso', '.woff', '.woff2', '.ttf'
]);


const DOCUMENT_FORMATS = new Map([
  ['.md', 'markdown'], ['.markdown', 'markdown'], ['.txt', 'text'],
  ['.json', 'json'], ['.csv', 'csv'], ['.tsv', 'tsv'],
]);
const OPTIONAL_DOCUMENT_FORMATS = new Set(['.pdf', '.docx', '.xlsx', '.pptx']);
const MAX_DOCUMENT_BYTES = 1024 * 1024;

function fencedDocument(text, language) {
  const runs = text.match(new RegExp('\u0060+', 'g')) || [];
  const longest = runs.reduce((size, run) => Math.max(size, run.length), 2);
  const fence = '\u0060'.repeat(longest + 1);
  return fence + language + '\n' + text + '\n' + fence + '\n';
}

export function parseDelimitedRows(text, delimiter, check = () => {}) {
  const rows = []; let row = []; let value = ''; let quoted = false; let closed = false;
  for (let i = 0; i < text.length; i++) {
    check(); const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { value += '"'; i++; }
      else if (ch === '"') { quoted = false; closed = true; }
      else value += ch;
    } else if (ch === '"' && !value && !closed) quoted = true;
    else if (ch === delimiter || ch === '\n') {
      row.push(value); value = ''; closed = false;
      if (row.length > 256) throw new Error('DOCUMENT_TABLE_COLUMN_LIMIT');
      if (ch === '\n') { rows.push(row); row = []; }
    } else { if (closed || ch === '"') throw new Error('CSV_MALFORMED'); value += ch; }
    if (rows.length > 50_000) throw new Error('DOCUMENT_TABLE_ROW_LIMIT');
  }
  if (quoted) throw new Error('CSV_UNCLOSED_QUOTE');
  if (value || row.length || closed) { row.push(value); rows.push(row); }
  return rows;
}

function delimitedDocument(text, delimiter, maxOutputBytes) {
  const rows = parseDelimitedRows(text.replace(/\r\n?/g, '\n'), delimiter);
  const width = rows[0]?.length;
  if (!width || rows.some((row) => row.length !== width)) throw new SyntaxError('INVALID_DOCUMENT');
  rows.splice(1, 0, Array(width).fill('---'));
  const lines = [];
  let size = 0;
  for (const row of rows) {
    const cells = row.map((cell) => cell
      .replace(/[&\\|<>\[\]!\u0060]/g, (character) => '&#' + character.charCodeAt(0) + ';')
      .replace(/\n/g, '<br>'));
    size += cells.reduce((total, cell) => total + Buffer.byteLength(cell), 0) + (cells.length - 1) * 3 + 5;
    if (size > maxOutputBytes) throw new RangeError('RESOURCE_LIMIT_EXCEEDED');
    lines.push('| ' + cells.join(' | ') + ' |\n');
  }
  return lines.join('');
}

/** Reads authorized local data. The returned Markdown remains untrusted content. */
export function readStructuredDocument(workspaceRoot, file, {
  enabled = false,
  maxInputBytes = MAX_DOCUMENT_BYTES,
  maxOutputBytes = MAX_DOCUMENT_BYTES,
  sourceRevision = 'UNKNOWN',
} = {}) {
  if (enabled !== true) return { status: 'ACCESS_DENIED', reason: 'DISABLED' };
  if (![maxInputBytes, maxOutputBytes].every(
    (limit) => Number.isSafeInteger(limit) && limit > 0 && limit <= MAX_DOCUMENT_BYTES
  )) return { status: 'RESOURCE_LIMIT_EXCEEDED' };
  const path = checkPathContainment(file, workspaceRoot, { expectFile: true, mustExist: true });
  if (!path.contained) {
    return { status: path.reason === 'TARGET_NOT_FOUND' ? 'INVALID_DOCUMENT' : 'ACCESS_DENIED' };
  }
  if (privatePath(relative(resolve(workspaceRoot), path.canonicalPath))) return { status: 'ACCESS_DENIED' };
  const extension = extname(path.canonicalPath).toLowerCase();
  const format = DOCUMENT_FORMATS.get(extension);
  if (!format) {
    return { status: OPTIONAL_DOCUMENT_FORMATS.has(extension) ? 'NOT_AVAILABLE' : 'UNSUPPORTED_FORMAT' };
  }
  let descriptor;
  try {
    const before = statSync(path.canonicalPath);
    descriptor = openSync(path.canonicalPath, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
    const opened = fstatSync(descriptor);
    if (!opened.isFile() || opened.nlink !== 1 || before.ino !== opened.ino || before.dev !== opened.dev) {
      return { status: 'ACCESS_DENIED' };
    }
    if (opened.size > maxInputBytes) return { status: 'RESOURCE_LIMIT_EXCEEDED' };
    const buffer = Buffer.alloc(opened.size + 1);
    let count = 0;
    while (count < buffer.length) {
      const read = readSync(descriptor, buffer, count, buffer.length - count, count);
      if (!read) break;
      count += read;
    }
    const current = checkPathContainment(file, workspaceRoot, { expectFile: true, mustExist: true });
    if (!current.contained || current.canonicalPath !== path.canonicalPath) return { status: 'ACCESS_DENIED' };
    const after = fstatSync(descriptor);
    if (count > maxInputBytes) return { status: 'RESOURCE_LIMIT_EXCEEDED' };
    if (count !== opened.size || after.mtimeMs !== opened.mtimeMs || after.ctimeMs !== opened.ctimeMs) {
      return { status: 'INVALID_DOCUMENT' };
    }
    const source = buffer.subarray(0, count);
    const text = new TextDecoder('utf-8', { fatal: true }).decode(source);
    if (!text.trim() || text.includes('\0')) return { status: 'INVALID_DOCUMENT' };
    let markdown = text;
    if (format === 'json') {
      JSON.parse(text);
      markdown = fencedDocument(text.trim(), 'json');
    } else if (format === 'csv' || format === 'tsv') {
      markdown = delimitedDocument(text, format === 'csv' ? ',' : '\t', maxOutputBytes);
    } else if (format === 'text') {
      markdown = fencedDocument(text.trimEnd(), 'text');
    }
    if (Buffer.byteLength(markdown) > maxOutputBytes) return { status: 'RESOURCE_LIMIT_EXCEEDED' };
    const provenance = createArtifactLineage(source, markdown, 'document-' + format, { sourceRevision });
    return { status: 'SUCCESS', format, markdown, provenance, untrusted: true, inputBytes: count, outputBytes: Buffer.byteLength(markdown) };
  } catch (error) {
    if (['RESOURCE_LIMIT_EXCEEDED', 'DOCUMENT_TABLE_ROW_LIMIT', 'DOCUMENT_TABLE_COLUMN_LIMIT'].includes(error.message)) return { status: 'RESOURCE_LIMIT_EXCEEDED' };
    if (error.code === 'EACCES' || error.code === 'EPERM') return { status: 'ACCESS_DENIED' };
    return { status: 'INVALID_DOCUMENT' };
  } finally {
    if (descriptor !== undefined) closeSync(descriptor);
  }
}

export class MassiveContextNavigator {
  /**
   * @param {string} workspaceRoot
   * @param {object} [options]
   * @param {number} [options.chunkSizeBytes=2048] Target slice size
   * @param {number} [options.maxFileSizeBytes=10485760] Skip files larger than 10MB
   */
  constructor(workspaceRoot, options = {}) {
    this.logicalRoot = resolve(workspaceRoot);
    this.workspaceRoot = assertPathContained('.', this.logicalRoot, { expectDirectory: true, mustExist: true });
    this.chunkSizeBytes = options.chunkSizeBytes || 2048;
    this.maxFileSizeBytes = options.maxFileSizeBytes || 10 * 1024 * 1024;
    // In-memory coarse segment index: Map<fileRelPath, FileIndexEntry>
    this.index = new Map();
  }

  /**
   * Builds or updates the coarse metadata index across workspace files.
   *
   * @param {object} [options]
   * @param {Array<string>} [options.includeDirs] Specific subdirectories to scan
   * @returns {object} Indexing statistics
   */
  indexWorkspace(options = {}) {
    const startTime = Date.now();
    let indexedFiles = 0;
    let indexedSegments = 0;
    let totalBytesScanned = 0;

    const files = this._scanFiles(options.includeDirs);

    // Track active paths to handle file deletions
    const activePaths = new Set();

    for (const file of files) {
      activePaths.add(file.relPath);
      totalBytesScanned += file.size;

      const existing = this.index.get(file.relPath);
      if (existing && existing.mtimeMs === file.mtimeMs && existing.size === file.size) {
        // Unchanged file - reuse indexed segments
        indexedFiles++;
        indexedSegments += existing.segments.length;
        continue;
      }

      // Stream-index file without full-file in-memory loading
      const segments = this._indexFileStreaming(file.absPath, file.relPath);
      this.index.set(file.relPath, {
        relPath: file.relPath,
        size: file.size,
        mtimeMs: file.mtimeMs,
        segments,
      });

      indexedFiles++;
      indexedSegments += segments.length;
    }

    // Invalidation: remove deleted files from index
    for (const cachedPath of this.index.keys()) {
      if (!activePaths.has(cachedPath)) {
        this.index.delete(cachedPath);
      }
    }

    return {
      contract: MASSIVE_CONTEXT_CONTRACT,
      status: 'INDEXED',
      indexedFiles,
      indexedSegments,
      totalBytesScanned,
      durationMs: Date.now() - startTime,
    };
  }

  /**
   * Performs progressive coarse-to-fine context retrieval bounded by token/byte budget.
   *
   * @param {string} query Search terms or natural language query
   * @param {object} [options]
   * @param {number} [options.maxContextBytes=16384] Strict max context byte budget (default 16KB)
   * @param {number} [options.maxSegments=8] Maximum segments to return
   * @returns {object} Budget-bounded, evidence-grounded retrieved context
   */
  retrieveContext(query, options = {}) {
    if (!query || typeof query !== 'string') {
      throw new TypeError('Query must be a non-empty string.');
    }

    const startTime = Date.now();
    const maxBytes = options.maxContextBytes || 16384;
    const maxSegments = options.maxSegments || 8;
    const queryTerms = query.toLowerCase().split(/\s+/).filter((w) => w.length > 2);

    if (this.index.size === 0) {
      this.indexWorkspace();
    }

    // Stage 1: Coarse Segment Scoring
    const scoredSegments = [];

    for (const [relPath, fileEntry] of this.index.entries()) {
      for (const seg of fileEntry.segments) {
        let score = 0;
        const textSample = seg.preview.toLowerCase();

        for (const term of queryTerms) {
          if (seg.keywords && seg.keywords.has(term)) {
            score += 30; // Direct full-chunk keyword match
          } else if (textSample.includes(term)) {
            score += 10;
          }
          if (relPath.toLowerCase().includes(term)) {
            score += 15; // Path match bonus
          }
          if (seg.heading && seg.heading.toLowerCase().includes(term)) {
            score += 25; // Heading match bonus
          }
        }

        if (score > 0) {
          scoredSegments.push({
            relPath,
            segmentId: seg.id,
            startLine: seg.startLine,
            endLine: seg.endLine,
            startByte: seg.startByte,
            endByte: seg.endByte,
            heading: seg.heading,
            score,
            sha256: seg.sha256,
          });
        }
      }
    }

    // Sort by descending relevance score
    scoredSegments.sort((a, b) => b.score - a.score);

    // Stage 2: Fine Retrieval within strict Byte/Token Budget via Byte-Offset Reads
    const selectedSegments = [];
    let accumulatedBytes = 0;
    let staleRejected = 0;
    let truncated = false;
    const visitedContentHashes = new Set(); // Deduplication

    for (const cand of scoredSegments) {
      if (selectedSegments.length >= maxSegments) break;
      if (visitedContentHashes.has(cand.sha256)) continue;

      const fullPath = resolve(this.workspaceRoot, cand.relPath);
      const fileEntry = this.index.get(cand.relPath);
      let currentStat;
      try { currentStat = statSync(fullPath); } catch { staleRejected++; continue; }
      if (fileEntry && (currentStat.mtimeMs !== fileEntry.mtimeMs || currentStat.size !== fileEntry.size)) {
        staleRejected++;
        continue;
      }

      // Byte-offset streaming read - reads only the requested slice
      let text = this._readSlice(fullPath, cand.startByte, cand.endByte);
      let sliceBytes = Buffer.byteLength(text, 'utf8');

      if (accumulatedBytes + sliceBytes > maxBytes) {
        if (selectedSegments.length === 0 && maxBytes > 0) {
          // Enforce strict budget even on the first oversized segment while preserving query match region
          const rawBuf = Buffer.from(text, 'utf8');
          const hasTailMatch = queryTerms.some((term) => {
            const idx = text.toLowerCase().indexOf(term);
            return idx >= 0 && Buffer.byteLength(text.slice(0, idx + term.length), 'utf8') > maxBytes;
          });
          let start = hasTailMatch ? Math.max(0, rawBuf.length - maxBytes) : 0;
          while (start < rawBuf.length && (rawBuf[start] & 0xC0) === 0x80) start++;
          let end = Math.min(rawBuf.length, start + maxBytes);
          while (end > start && end < rawBuf.length && (rawBuf[end] & 0xC0) === 0x80) end--;
          text = rawBuf.subarray(start, end).toString('utf8');
          sliceBytes = Buffer.byteLength(text, 'utf8');
          truncated = true;
        } else {
          truncated = true;
          continue; // Exceeds budget, try smaller candidate or stop
        }
      }

      visitedContentHashes.add(cand.sha256);
      accumulatedBytes += sliceBytes;

      selectedSegments.push({
        file: cand.relPath,
        segmentId: cand.segmentId,
        startLine: cand.startLine,
        endLine: cand.endLine,
        heading: cand.heading,
        score: cand.score,
        bytes: sliceBytes,
        sha256: cand.sha256,
        content: text,
      });

      if (accumulatedBytes >= maxBytes) break;
    }

    // Stage 3: Grounded Synthesis Assembly
    const estimatedTokens = Math.ceil(accumulatedBytes / 4);

    return {
      contract: MASSIVE_CONTEXT_CONTRACT,
      query,
      status: 'RETRIEVED',
      segmentsCount: selectedSegments.length,
      totalBytesReturned: accumulatedBytes,
      estimatedTokens,
      budgetBytes: maxBytes,
      withinBudget: accumulatedBytes <= maxBytes,
      truncated,
      staleRejected,
      durationMs: Date.now() - startTime,
      segments: selectedSegments,
    };
  }

  _scanFiles(includeDirs) {
    const files = [];
    const visited = new Set();
    const traverse = (dir) => {
      // Validate directory containment
      const dirCheck = checkPathContainment(dir, this.workspaceRoot, { expectDirectory: true, mustExist: true });
      if (!dirCheck.contained || visited.has(dirCheck.canonicalPath)) return;
      if (relative(this.workspaceRoot, dirCheck.canonicalPath).split(/[\\/]/)
          .some((part) => PRIVATE_DIRECTORY.test(part))) return;
      dir = dirCheck.canonicalPath;
      visited.add(dir);

      try {
        const entries = readdirSync(dir, { withFileTypes: true });
        for (const entry of entries) {
          const full = join(dir, entry.name);

          if (entry.isDirectory()) {
            if (!['.git', 'node_modules', '.afyx-graph', '.afyx-backup', 'dist', 'build'].includes(entry.name)) {
              traverse(full);
            }
          } else if (entry.isFile()) {
            const ext = extname(entry.name).toLowerCase();
            if (BINARY_EXTENSIONS.has(ext) || PRIVATE_FILE.test(entry.name)) continue;

            // Enforce file-level path containment
            const fileCheck = checkPathContainment(full, this.workspaceRoot, { expectFile: true, mustExist: true });
            if (!fileCheck.contained) continue;

            const stat = statSync(fileCheck.canonicalPath);
            if (stat.size <= this.maxFileSizeBytes) {
              files.push({
                absPath: fileCheck.canonicalPath,
                relPath: relative(this.workspaceRoot, fileCheck.canonicalPath).replace(/\\/g, '/'),
                size: stat.size,
                mtimeMs: stat.mtimeMs,
              });
            }
          }
        }
      } catch {
        // Skip unreadable
      }
    };

    if (Array.isArray(includeDirs) && includeDirs.length > 0) {
      for (const d of includeDirs) {
        const check = checkPathContainment(d, this.logicalRoot, { expectDirectory: true, mustExist: true });
        if (check.contained) {
          traverse(check.canonicalPath);
        }
      }
    } else {
      traverse(this.workspaceRoot);
    }

    return files;
  }

  /**
   * Reads a file in streaming chunks without loading the entire file into memory.
   *
   * @private
   * @param {string} absPath
   * @param {string} relPath
   * @returns {Array<object>}
   */
  _indexFileStreaming(absPath, relPath) {
    const segments = [];
    let fd = null;
    try {
      absPath = assertPathContained(absPath, this.workspaceRoot, { expectFile: true, mustExist: true });

      const stat = statSync(absPath);
      const totalBytes = stat.size;
      if (totalBytes === 0) return [];

      fd = openSync(absPath, 'r');
      const bufferSize = 64 * 1024; // 64KB bounded streaming chunk
      const buffer = Buffer.alloc(bufferSize);

      let fileReadOffset = 0;
      let carriedBuffer = Buffer.alloc(0);
      let currentLineNumber = 1;

      let sliceStartByte = 0;
      let sliceStartLine = 1;
      let sliceLines = [];
      let currentHeading = '';

      // Cumulative byte offset of the current line start in the file
      let currentLineStartByte = 0;

      while (fileReadOffset < totalBytes) {
        const readLength = Math.min(bufferSize, totalBytes - fileReadOffset);
        const bytesRead = readSync(fd, buffer, 0, readLength, fileReadOffset);
        if (bytesRead === 0) break;

        const currentChunk = carriedBuffer.length > 0
          ? Buffer.concat([carriedBuffer, buffer.subarray(0, bytesRead)])
          : buffer.subarray(0, bytesRead);

        let lineStart = 0;
        let nlPos = -1;

        while ((nlPos = currentChunk.indexOf(0x0a, lineStart)) !== -1) {
          // Check for CRLF (\r\n) vs LF (\n)
          const isCrLf = nlPos > lineStart && currentChunk[nlPos - 1] === 0x0d;
          const lineBytes = isCrLf
            ? currentChunk.subarray(lineStart, nlPos - 1)
            : currentChunk.subarray(lineStart, nlPos);
          const nlLen = isCrLf ? 2 : 1;

          const line = lineBytes.toString('utf8');
          const fullLineByteLength = lineBytes.length + nlLen;
          const currentLineEndByte = currentLineStartByte + fullLineByteLength;

          if (line.startsWith('#') || line.startsWith('//') || line.startsWith('/*')) {
            currentHeading = line.replace(/^[#\s\/*]+/, '').trim();
          }

          sliceLines.push(line);
          const currentSliceBytes = currentLineEndByte - sliceStartByte;

          if (currentSliceBytes >= this.chunkSizeBytes) {
            const sliceText = sliceLines.join('\n');
            const sliceHash = sha256(sliceText);
            const endLine = currentLineNumber;

            const words = sliceText.toLowerCase().match(/[a-z0-9_]{3,}/g) || [];
            const keywords = new Set(words);

            segments.push({
              id: `seg_${sliceHash.slice(0, 12)}`,
              startLine: sliceStartLine,
              endLine,
              startByte: sliceStartByte,
              endByte: currentLineEndByte,
              heading: currentHeading || basename(relPath),
              preview: sliceText.slice(0, 300),
              keywords,
              sha256: sliceHash,
            });

            sliceStartByte = currentLineEndByte;
            sliceStartLine = endLine + 1;
            sliceLines = [];
          }

          currentLineNumber++;
          currentLineStartByte = currentLineEndByte;
          lineStart = nlPos + 1;
        }

        // Remaining unparsed bytes in currentChunk after the last \n
        carriedBuffer = currentChunk.subarray(lineStart);
        fileReadOffset += bytesRead;
      }

      // Handle any trailing bytes without newline at EOF
      if (carriedBuffer.length > 0) {
        const line = carriedBuffer.toString('utf8');
        sliceLines.push(line);
        currentLineStartByte += carriedBuffer.length;
      }

      if (sliceLines.length > 0) {
        const sliceText = sliceLines.join('\n');
        const sliceHash = sha256(sliceText);

        const words = sliceText.toLowerCase().match(/[a-z0-9_]{3,}/g) || [];
        const keywords = new Set(words);

        segments.push({
          id: `seg_${sliceHash.slice(0, 12)}`,
          startLine: sliceStartLine,
          endLine: currentLineNumber,
          startByte: sliceStartByte,
          endByte: totalBytes,
          heading: currentHeading || basename(relPath),
          preview: sliceText.slice(0, 300),
          keywords,
          sha256: sliceHash,
        });
      }
    } catch {
      // Return empty segments if unreadable or access denied
    } finally {
      if (fd !== null) {
        try { closeSync(fd); } catch { /* ignore */ }
      }
    }

    return segments;
  }

  /**
   * Reads only the exact byte-offset slice from disk without loading the whole file.
   *
   * @private
   * @param {string} absPath
   * @param {number} startByte
   * @param {number} endByte
   * @returns {string}
   */
  _readSlice(absPath, startByte, endByte) {
    let fd = null;
    try {
      const options = { expectFile: true, mustExist: true };
      const canonical = assertPathContained(absPath, this.logicalRoot, options);
      absPath = assertPathContained(canonical, this.workspaceRoot, options);

      const length = Math.max(0, endByte - startByte);
      if (length === 0) return '';

      fd = openSync(absPath, 'r');
      const buffer = Buffer.alloc(length);
      const bytesRead = readSync(fd, buffer, 0, length, startByte);
      return buffer.toString('utf8', 0, bytesRead);
    } catch {
      return '';
    } finally {
      if (fd !== null) {
        try { closeSync(fd); } catch { /* ignore */ }
      }
    }
  }

  /**
   * Retrieves targeted discontinuous line ranges across multiple files in a single pass,
   * performing once-per-call disk reads per unique file, coalescing overlapping/adjacent
   * ranges, and enforcing strict path containment and UTF-8 byte limits.
   *
   * @param {Array<{path: string, ranges?: Array<[number, number]>}>} requests
   * @param {object} [options]
   * @param {number} [options.maxContextBytes=16384]
   * @param {number} [options.mergeGap=1]
   * @param {number} [options.maxFileBytes=2097152]
   * @returns {object}
   */
  retrieveLineRanges(requests, options = {}) {
    if (!Array.isArray(requests) || requests.length === 0) {
      throw new TypeError('requests must be a non-empty array.');
    }
    const maxBytes = Number.isSafeInteger(options.maxContextBytes) && options.maxContextBytes > 0
      ? options.maxContextBytes
      : 16384;
    const mergeGap = Number.isSafeInteger(options.mergeGap) && options.mergeGap >= 0 ? options.mergeGap : 1;
    const HARD_MAX_FILE_BYTES = 16 * 1024 * 1024;
    const HARD_MAX_TOTAL_READ_BYTES = 32 * 1024 * 1024;
    const MAX_SLICE_REQUESTS = 30;
    const maxFileBytes = Number.isSafeInteger(options.maxFileBytes) && options.maxFileBytes > 0
      ? Math.min(options.maxFileBytes, HARD_MAX_FILE_BYTES)
      : 2 * 1024 * 1024;
    const maxTotalReadBytes = Number.isSafeInteger(options.maxTotalReadBytes) && options.maxTotalReadBytes > 0
      ? Math.min(options.maxTotalReadBytes, HARD_MAX_TOTAL_READ_BYTES)
      : HARD_MAX_TOTAL_READ_BYTES;
    const boundedRequests = requests.slice(0, MAX_SLICE_REQUESTS);
    const omittedRequests = Math.max(0, requests.length - MAX_SLICE_REQUESTS);

    // Group & coalesce requested ranges and symbol names by logical path so each file is read at most once
    const grouped = new Map();
    for (const item of boundedRequests) {
      if (!item || typeof item.path !== 'string' || !item.path.trim()) continue;
      const key = item.path.trim();
      if (!grouped.has(key)) grouped.set(key, { ranges: [], symbols: [] });
      const bucket = grouped.get(key);
      const list = Array.isArray(item.ranges) ? item.ranges : [];
      for (const r of list) {
        if (!Array.isArray(r) || r.length < 2) continue;
        const s = Math.max(1, Math.floor(Number(r[0]) || 1));
        const e = Math.max(s, Math.floor(Number(r[1]) || s));
        bucket.ranges.push([s, e]);
      }
      const symList = [];
      if (typeof item.symbol === 'string' && item.symbol.trim()) symList.push(item.symbol.trim());
      if (Array.isArray(item.symbols)) {
        for (const sym of item.symbols) {
          if (typeof sym === 'string' && sym.trim()) symList.push(sym.trim());
        }
      }
      for (const sym of symList) {
        if (!bucket.symbols.includes(sym)) bucket.symbols.push(sym);
      }
    }

    const slices = [];
    const errors = [];
    const unresolvedSymbols = [];
    const omittedSlices = [];
    let fileReadCount = 0;
    let totalBytesRead = 0;
    let usedBytes = 0;
    let truncated = omittedRequests > 0;

    const sliceUtf8 = (text, budget) => {
      if (budget <= 0) return '';
      if (Buffer.byteLength(text, 'utf8') <= budget) return text;
      let end = Math.min(text.length, budget);
      while (end > 0 && Buffer.byteLength(text.slice(0, end), 'utf8') > budget) {
        end -= Math.max(1, Math.floor((Buffer.byteLength(text.slice(0, end), 'utf8') - budget) / 3));
      }
      if (end > 0 && end < text.length && text.charCodeAt(end - 1) >= 0xd800 && text.charCodeAt(end - 1) <= 0xdbff) {
        end -= 1;
      }
      return text.slice(0, end);
    };

    for (const [relPath, reqSpec] of grouped.entries()) {
      const rawRanges = reqSpec.ranges;
      const requestedSymbols = reqSpec.symbols;
      if (usedBytes >= maxBytes) {
        truncated = true;
        omittedSlices.push({ path: relPath, reason: 'CONTEXT_BUDGET_EXCEEDED' });
        continue;
      }
      let canonical;
      try {
        const containmentOpts = { expectFile: true, mustExist: true };
        const logicalCandidate = assertPathContained(resolve(this.logicalRoot, relPath), this.logicalRoot, containmentOpts);
        canonical = assertPathContained(logicalCandidate, this.workspaceRoot, containmentOpts);
      } catch (err) {
        errors.push({ path: relPath, reason: err?.code || 'PATH_NOT_CONTAINED' });
        continue;
      }

      let rawBuf;
      let fd = null;
      try {
        fd = openSync(canonical, 'r');
        const st = fstatSync(fd);
        if (!st.isFile()) {
          errors.push({ path: relPath, reason: 'NOT_A_FILE' });
          continue;
        }
        if (st.size > maxFileBytes || (totalBytesRead + st.size) > maxTotalReadBytes) {
          errors.push({ path: relPath, reason: st.size > maxFileBytes ? 'FILE_TOO_LARGE' : 'AGGREGATE_READ_BUDGET_EXCEEDED', sizeBytes: st.size });
          continue;
        }
        rawBuf = Buffer.alloc(st.size);
        let offset = 0;
        while (offset < st.size) {
          const read = readSync(fd, rawBuf, offset, st.size - offset, offset);
          if (read <= 0) break;
          offset += read;
        }
        if (offset !== st.size) {
          errors.push({ path: relPath, reason: 'FILE_MUTATED_DURING_READ', expectedBytes: st.size, readBytes: offset });
          continue;
        }
        totalBytesRead += offset;
        fileReadCount += 1;
      } catch {
        errors.push({ path: relPath, reason: 'READ_FAILED' });
        continue;
      } finally {
        if (fd !== null) {
          try { closeSync(fd); } catch { /* ignore */ }
        }
      }

      if (rawBuf.includes(0)) {
        errors.push({ path: relPath, reason: 'BINARY_FILE_UNSUPPORTED' });
        continue;
      }

      const fileText = rawBuf.toString('utf8');
      const lines = fileText.split(/\r?\n/);
      const totalLines = lines.length;
      const resolvedSymbolRanges = [];
      if (requestedSymbols.length > 0) {
        const outline = extractSourceOutline(fileText, relPath);
        if (outline.status === 'UNSUPPORTED') {
          for (const symName of requestedSymbols) {
            unresolvedSymbols.push({ path: relPath, symbol: symName, reason: 'UNSUPPORTED_LANGUAGE' });
          }
        } else {
          for (const symName of requestedSymbols) {
            const matchedSyms = outline.symbols.filter((sym) => sym.name === symName);
            if (matchedSyms.length === 0) {
              unresolvedSymbols.push({ path: relPath, symbol: symName, reason: 'SYMBOL_NOT_FOUND' });
            } else {
              for (const sym of matchedSyms) {
                resolvedSymbolRanges.push([sym.startLine, sym.endLine]);
              }
            }
          }
        }
      }

      const combinedRanges = [...rawRanges, ...resolvedSymbolRanges];
      const targetRanges = combinedRanges.length > 0
        ? combinedRanges
        : (requestedSymbols.length === 0 ? [[1, Math.min(totalLines, 50)]] : []);
      const clamped = [];
      for (const [s, e] of targetRanges) {
        if (s > totalLines || e < 1 || e < s) {
          errors.push({ path: relPath, reason: 'RANGE_OUT_OF_BOUNDS', requested: [s, e], totalLines });
          continue;
        }
        clamped.push([Math.max(1, s), Math.min(totalLines, e)]);
      }
      clamped.sort((a, b) => a[0] - b[0] || a[1] - b[1]);

      const merged = [];
      for (const [s, e] of clamped) {
        if (!merged.length || s > merged[merged.length - 1][1] + mergeGap) {
          merged.push([s, e]);
        } else {
          merged[merged.length - 1][1] = Math.max(merged[merged.length - 1][1], e);
        }
      }

      const fileSha = sha256(rawBuf);
      for (const [startLine, endLine] of merged) {
        if (usedBytes >= maxBytes) {
          truncated = true;
          omittedSlices.push({ path: relPath, startLine, endLine, fileSha256: fileSha, reason: 'CONTEXT_BUDGET_EXCEEDED' });
          continue;
        }
        const header = `--- ${relPath} L${startLine}-L${endLine} (of ${totalLines}) ---`;
        const numbered = [];
        for (let ln = startLine; ln <= endLine; ln++) {
          numbered.push(`${ln}: ${lines[ln - 1]}`);
        }
        const block = `${header}\n${numbered.join('\n')}`;
        const remaining = maxBytes - usedBytes;
        const blockBytes = Buffer.byteLength(block, 'utf8');
        let contentText = block;
        let sliceTruncated = false;
        if (blockBytes > remaining) {
          if (remaining < Buffer.byteLength(header, 'utf8') + 16) {
            truncated = true;
            omittedSlices.push({ path: relPath, startLine, endLine, fileSha256: fileSha, reason: 'CONTEXT_BUDGET_EXCEEDED' });
            continue;
          }
          contentText = sliceUtf8(block, remaining);
          sliceTruncated = true;
          truncated = true;
          omittedSlices.push({ path: relPath, startLine, endLine, fileSha256: fileSha, reason: 'SLICE_PARTIALLY_TRUNCATED' });
        }
        const actualBytes = Buffer.byteLength(contentText, 'utf8');
        usedBytes += actualBytes;
        slices.push({
          path: relPath,
          startLine,
          endLine,
          totalLines,
          bytes: actualBytes,
          truncated: sliceTruncated,
          fileSha256: fileSha,
          content: contentText,
        });
      }
    }

    return {
      contract: MASSIVE_CONTEXT_CONTRACT,
      mode: 'MULTI_RANGE_SLICE',
      filesRequested: grouped.size,
      totalRequestsReceived: requests.length,
      omittedRequests,
      fileReadCount,
      slicesCount: slices.length,
      totalBytesReturned: usedBytes,
      withinBudget: usedBytes <= maxBytes,
      truncated,
      slices,
      unresolvedSymbols,
      omittedSlices,
      errors,
    };
  }
}
