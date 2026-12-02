import { readFileSync, lstatSync } from 'node:fs';
import { SourceMap } from 'node:module';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';

export function stackFrames(stack, safeUrl, redact) {
  return (stack?.callFrames ?? []).slice(0, 24).map(frame => ({
    functionName: redact(frame.functionName).slice(0, 120),
    scriptId: /^\d{1,16}$/u.test(frame.scriptId ?? '') ? frame.scriptId : null,
    url: safeUrl(frame.url),
    line: Number.isSafeInteger(frame.lineNumber) ? frame.lineNumber + 1 : null,
    column: Number.isSafeInteger(frame.columnNumber) ? frame.columnNumber + 1 : null,
  }));
}

export function isRpcEndpoint(value) {
  try { return /\/(?:web\/dataset\/call_kw|jsonrpc|rpc)(?:\/|$)/u.test(new URL(value).pathname); }
  catch { return false; }
}

export async function captureRpcFailure(send, item, encodedLength, redact) {
  if (!item || !isRpcEndpoint(item.url) || item.method !== 'POST'
    || !Number.isFinite(encodedLength) || encodedLength < 0 || encodedLength > 65_536) return;
  try {
    const body = await send('Network.getResponseBody', { requestId: item.requestId }, item.pageSession);
    if (typeof body.body !== 'string' || body.body.length > 90_000) return;
    const bytes = Buffer.from(body.body, body.base64Encoded ? 'base64' : 'utf8');
    if (bytes.length > 65_536) return;
    const data = JSON.parse(bytes.toString('utf8'));
    if (!data?.error || typeof data.error !== 'object') return;
    const error = data.error;
    item.rpcError = { code: Number.isSafeInteger(error.code) ? error.code : null,
      message: redact(error.message).slice(0, 512), name: redact(error.data?.name).slice(0, 160) };
    if (typeof error.data?.debug === 'string') item.rpcError.traceback = redact(error.data.debug).slice(0, 2048);
  } catch { /* missing or non-JSON response has no proven error envelope */ }
}

// Resolve only adjacent project-owned source maps for scripts on an authorized origin.
export function mapStackFrame(frame, root, allowed, scopedPath, loadedSource) {
  const { scriptId, ...publicFrame } = frame;
  const unresolved = { ...publicFrame, sourceMapResolved: false };
  if (!root || !Number.isSafeInteger(frame.line) || !Number.isSafeInteger(frame.column) || frame.line < 1 || frame.column < 1) return unresolved;
  try {
    const url = new URL(frame.url);
    if (!['http:', 'https:'].includes(url.protocol) || !allowed(url.href)) return unresolved;
    function read(file, limit) {
      const target = scopedPath(root, file);
      const stat = lstatSync(target);
      if (!stat.isFile() || stat.size > limit) throw Error('BROWSER_SOURCE_MAP_SIZE');
      return readFileSync(target, 'utf8');
    }
    const member = decodeURIComponent(url.pathname).replace(/^\/+/u, '');
    const script = scopedPath(root, resolve(root, member));
    const code = read(script, 1_048_576);
    if (typeof loadedSource !== 'string' || code !== loadedSource) return unresolved;
    const reference = /(?:^|\n)\/\/[#@] sourceMappingURL=([^\r\n]{1,512})\s*$/u.exec(code)?.[1].trim();
    if (!reference || isAbsolute(reference) || /[:?#\\]/u.test(reference)) return unresolved;
    const mapFile = scopedPath(root, resolve(dirname(script), reference));
    const data = JSON.parse(read(mapFile, 1_048_576));
    if (data.version !== 3 || data.sections || !Array.isArray(data.sources) || data.sources.length > 1000
      || typeof data.mappings !== 'string' || /[:\\]/u.test(data.sourceRoot ?? '')) return unresolved;
    const entry = new SourceMap({ ...data, sourceRoot: '' }).findEntry(frame.line - 1, frame.column - 1);
    if (!entry?.originalSource || /[:\\]/u.test(entry.originalSource) || isAbsolute(entry.originalSource)) return unresolved;
    const file = scopedPath(root, resolve(dirname(mapFile), data.sourceRoot ?? '', entry.originalSource));
    const relativePath = relative(root, file).split(sep).join('/');
    return { ...publicFrame, sourceMapResolved: true, source: { file: relativePath, line: entry.originalLine + 1, column: entry.originalColumn + 1 } };
  } catch { return unresolved; }
}

export function installLabObservers() {
  if (globalThis.__afyxLab) return;
  const state = { lcp: null, cls: 0, window: 0, first: null, last: null, longTasks: [] };
  Object.defineProperty(globalThis, '__afyxLab', { value: state });
  const collect = (type, handler) => {
    try { new PerformanceObserver(list => list.getEntries().forEach(handler)).observe({ type, buffered: true }); } catch {}
  };
  collect('largest-contentful-paint', entry => { state.lcp = entry.startTime; });
  collect('layout-shift', entry => {
    if (entry.hadRecentInput) return;
    if (state.first === null || entry.startTime - state.last > 1000 || entry.startTime - state.first > 5000) {
      state.first = entry.startTime;
      state.window = 0;
    }
    state.last = entry.startTime;
    state.window += entry.value;
    state.cls = Math.max(state.window, state.cls);
  });
  collect('longtask', entry => {
    if (state.longTasks.length < 256) state.longTasks.push([entry.startTime, entry.duration]);
    else state.truncated = true;
  });
}

export function labMetrics() {
  const state = globalThis.__afyxLab;
  const fcp = performance.getEntriesByName('first-contentful-paint', 'paint')[0]?.startTime;
  const supported = PerformanceObserver.supportedEntryTypes;
  return {
    synthetic: true, type: 'BOUNDED_LAB_OBSERVATION', measuredFromNavigation: true,
    measuredThroughMs: performance.now(), lcpMs: state?.lcp ?? null,
    cls: supported.includes('layout-shift') ? state?.cls ?? null : null,
    tbtThroughCaptureMs: fcp === undefined || !state || state.truncated || !supported.includes('longtask') ? null
      : state.longTasks.filter(([start]) => start >= fcp).reduce((total, [, duration]) => total + Math.max(0, duration - 50), 0),
  };
}
