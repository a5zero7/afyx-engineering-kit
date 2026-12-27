#!/usr/bin/env node

/**
 * AFYX Browser DevTools — Native Browser Engineering & Diagnostics Engine
 *
 * Provides lightweight, zero-third-party Chrome DevTools Protocol (CDP) orchestration
 * for web application debugging, live DOM inspection, console/network telemetry,
 * JavaScript evaluation, and visual snapshotting.
 *
 * Architecture Principles:
 * - Standalone by Design: Independent lifecycle manager decoupled from heavy automation frameworks (no Puppeteer/Playwright dependency).
 * - Integrated by Contract: Exposes standard MCP and CLI contracts for universal agent host compatibility.
 * - Activated by Need: Lazy process activation with deterministic teardown and strict profile isolation.
 * - Security & Privacy: Never touches personal browser profiles; runs in isolated ephemeral sandbox by default.
 *
 * Part of AFYX Engineering Kit (AFYX-190, AFYX-105, AFYX-320).
 */

import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdtempSync, opendirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, hostname, tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BrowserLocators } from './browser/locators.mjs';
import { actionable, dispatchOnce } from './browser/actionability.mjs';
import { runControl } from './browser/controls.mjs';
import { assertBrowser, runScenario } from './browser/scenario-runner.mjs';
import { captureRpcFailure, installLabObservers, isRpcEndpoint, labMetrics, mapStackFrame, stackFrames } from './browser/diagnostics.mjs';
import { redactSensitiveText } from './afyx-context-source.mjs';
import { collectEditableBackendNodeIds, exportDownload, hideEditableNode, prepareMask, restoreEditableNode, saveScreenshot } from './browser/evidence.mjs';
import { snapshotPayload } from './browser/snapshot-delta.mjs';
import { correlateBrowserEvidence } from './browser/code-correlation.mjs';
import { inspectUi } from './browser/ui-inspection.mjs';

// =============================================================================
// CDP Pipe Transport
// =============================================================================

// `--remote-debugging-pipe` gives the owning process the only CDP channel: no TCP
// port exists for other local processes to discover, and Chromium exits when the
// pipe closes, so a killed host never leaves an attachable browser behind.
const MAX_CDP_MESSAGE_BYTES = 128 * 1024 * 1024;
const MAX_PIPE_BACKPRESSURE_BYTES = 64 * 1024 * 1024;
const MAX_INTERNAL_COMMANDS = 200_000;

export class PipeTransport {
  #chunks = [];
  #bytes = 0;
  #open = true;

  constructor(writable, readable) {
    this.out = writable;
    this.onmessage = null;
    this.onclose = null;
    readable.on('data', (chunk) => this.#data(chunk));
    readable.on('close', () => this.#closed());
    readable.on('error', () => this.#closed());
    writable.on('error', () => this.#closed());
  }

  get readyState() { return this.#open ? 1 : 3; }

  #data(chunk) {
    let start = 0;
    for (let end = chunk.indexOf(0); end !== -1; end = chunk.indexOf(0, start)) {
      this.#chunks.push(chunk.subarray(start, end));
      const text = Buffer.concat(this.#chunks).toString('utf8');
      this.#chunks = []; this.#bytes = 0; start = end + 1;
      try { this.onmessage?.(text); } catch { /* A malformed message must not stop the reader. */ }
    }
    if (start < chunk.length) {
      this.#bytes += chunk.length - start;
      if (this.#bytes > MAX_CDP_MESSAGE_BYTES) { this.close(); return; }
      this.#chunks.push(chunk.subarray(start));
    }
  }

  #closed() {
    if (!this.#open) return;
    this.#open = false; this.#chunks = []; this.#bytes = 0;
    this.onclose?.();
  }

  send(text) {
    if (!this.#open) throw new Error('BROWSER_CDP_DISCONNECTED');
    const payload = `${text}\0`;
    if ((this.out.writableLength ?? 0) + Buffer.byteLength(payload, 'utf8') > MAX_PIPE_BACKPRESSURE_BYTES) {
      this.close();
      throw new Error('BROWSER_PIPE_BACKPRESSURE_EXCEEDED');
    }
    this.out.write(payload);
  }

  close() {
    if (!this.#open) return;
    try { this.out.end(); } catch { /* Already closed. */ }
    this.#closed();
  }
}

// =============================================================================
// Chrome Binary Detection
// =============================================================================

export function findChromeBinary(platform = process.platform, env = process.env, exists = existsSync) {
  if (env.CHROME_BIN && exists(env.CHROME_BIN)) {
    return env.CHROME_BIN;
  }
  if (env.CHROME_PATH && exists(env.CHROME_PATH)) {
    return env.CHROME_PATH;
  }

  const candidates = [];

  if (platform === 'win32') {
    const prefixes = [
      env['PROGRAMFILES(X86)'],
      env.PROGRAMFILES,
      env.LOCALAPPDATA,
    ].filter(Boolean);

    for (const prefix of prefixes) {
      candidates.push(
        join(prefix, 'Google', 'Chrome', 'Application', 'chrome.exe'),
        join(prefix, 'Google', 'Chrome Beta', 'Application', 'chrome.exe'),
        join(prefix, 'Chromium', 'Application', 'chrome.exe'),
        join(prefix, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        join(prefix, 'Google', 'Chrome SxS', 'Application', 'chrome.exe'),
        join(prefix, 'Microsoft', 'Edge Beta', 'Application', 'msedge.exe'),
        join(prefix, 'Microsoft', 'Edge Dev', 'Application', 'msedge.exe')
      );
    }
  } else if (platform === 'darwin') {
    candidates.push(
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      // Per-user installs live under ~/Applications.
      ...['Google Chrome.app/Contents/MacOS/Google Chrome', 'Chromium.app/Contents/MacOS/Chromium',
        'Microsoft Edge.app/Contents/MacOS/Microsoft Edge'].map((app) => join(env.HOME || homedir(), 'Applications', app))
    );
  } else {
    // Linux / POSIX
    candidates.push(
      '/usr/bin/google-chrome',
      '/usr/bin/google-chrome-stable',
      '/usr/bin/chromium',
      '/usr/bin/chromium-browser',
      '/snap/bin/chromium',
      '/opt/google/chrome/chrome',
      '/usr/bin/microsoft-edge',
      '/usr/bin/microsoft-edge-stable',
      '/opt/microsoft/msedge/msedge'
    );
  }

  for (const candidate of candidates) {
    if (exists(candidate)) {
      return candidate;
    }
  }

  return null;
}

const delay = (ms) => new Promise((done) => setTimeout(done, ms));
export const AFYX_BROWSER_CONTRACT = 'AfyxBrowser/v1';
const LIMIT = 256;
const diagnosticSessions = new WeakMap();
const sensitive = /(?:authorization|cookie|password|passwd|secret|token|api.?key|credential)/i;
function redact(value) {
  return String(value ?? '')
    .replace(/-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?-----END (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----/g, '[REDACTED_PRIVATE_KEY]')
    .replace(/-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----/g, '[REDACTED_PRIVATE_KEY]')
    .replace(/\b(?:Bearer|Basic)\s+[^\s,;'"`]+/gi, '[REDACTED]')
    .replace(/\b(?:https?|postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|amqp):\/\/[^\s"'<>:@/]+:[^\s"'<>@/]+@([^\s"'<>]+)/gi, '[REDACTED_URL]@$1')
    .replace(/\b(?:AKIA[A-Z0-9]{16}|gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{20,}|sk-(?:proj-|ant-)?[A-Za-z0-9_-]{12,}|xox[baprs]-[A-Za-z0-9-]{12,}|AIza[0-9A-Za-z_-]{35}|glpat-[A-Za-z0-9_-]{20,}|npm_[A-Za-z0-9]{20,}|eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})\b/g, '[REDACTED_TOKEN]')
    .replace(/(\b(?:[A-Z0-9_]*?(?:PASSWORD|PASSWD|SECRET|TOKEN|CREDENTIAL|API[_-]?KEY|PRIVATE[_-]?KEY|CLIENT[_-]?SECRET|DATABASE[_-]?URL)|password|passwd|secret|token|api[_-]?key|credential|authorization|cookie)\s*["']?\s*[=:]\s*)(?:"[^"\r\n]+"|'[^'\r\n]+'|`[^`\r\n]+`|[^\s,;'"`]+)/gi, '$1[REDACTED]')
    .slice(0, 4096);
}
// The first CDP reply includes cold Chromium startup on loaded hosts.
export const FIRST_REPLY_TIMEOUT_MS = 25000;
const STDERR_TAIL_CHARS = 2048;
const MISSING_EXECUTABLE = new Set(['ENOENT', 'EACCES', 'EPERM', 'ENOTDIR', 'EISDIR', 'ENOEXEC']);

/** Name why a launch failed, from the error and what the owned process did. */
export function classifyLaunchFailure(error, diagnostics = {}) {
  const message = String(error?.message ?? error ?? '');
  if (diagnostics.spawnErrorCode) return MISSING_EXECUTABLE.has(diagnostics.spawnErrorCode) ? 'EXECUTABLE_UNAVAILABLE' : 'SPAWN_FAILED';
  if (diagnostics.exitCode !== null && diagnostics.exitCode !== undefined) return 'EXITED_DURING_STARTUP';
  if (diagnostics.signal) return 'EXITED_DURING_STARTUP';
  if (message.startsWith('BROWSER_CDP_TIMEOUT:')) return diagnostics.phase === 'first-reply' ? 'STARTUP_TIMEOUT' : 'SETUP_TIMEOUT';
  if (message === 'BROWSER_LAUNCH_FAILED' && diagnostics.phase === 'spawn') return 'SPAWN_FAILED';
  if (message === 'BROWSER_CDP_DISCONNECTED') return 'CDP_DISCONNECTED';
  return 'SETUP_FAILED';
}

/** Chromium stderr, bounded, without local paths, credentials, or URL queries. */
export function sanitizeLaunchStderr(text, paths = []) {
  let value = String(text ?? '');
  for (const [path, label] of paths) {
    if (!path) continue;
    for (const pattern of localPathPatterns(path)) value = value.replace(pattern, label);
  }
  // The local pass first: it removes a whole `Bearer <token>`, which the shared pass reduces to its key.
  value = redactSensitiveText(redact(value.replace(/\b(https?|wss?|file):\/\/[^\s"'<>]+/gi, (url) => safeUrl(url))))
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '');
  return value.length > STDERR_TAIL_CHARS ? value.slice(-STDERR_TAIL_CHARS) : value;
}

/**
 * Patterns for one local path as Chromium may print it: either separator, the
 * path as given and as the file system resolves it (a Windows 8.3 short name or
 * a macOS /var -> /private/var link), and on Windows in any letter case. A
 * match must end where a path segment ends, so `C:\\Users\\a` keeps `C:\\Users\\ab`.
 */
function localPathPatterns(path) {
  const forms = new Set([path]);
  try { forms.add(realpathSync.native(path)); } catch { /* a path that does not exist is matched as given */ }
  const flags = process.platform === 'win32' ? 'gi' : 'g';
  return [...forms]
    .map((form) => form.replace(/[\\/]+$/, ''))
    .filter(Boolean)
    .sort((a, b) => b.length - a.length)
    .map((form) => new RegExp(form.split(/[\\/]+/).map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[\\\\/]+')
      + '(?![A-Za-z0-9_-])', flags));
}

function safeUrl(value) {
  try { const url = new URL(value); url.username = ''; url.password = ''; url.search = ''; url.hash = ''; return url.href; }
  catch { return '[invalid-url]'; }
}
function integer(value, fallback, maximum = 30_000) {
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value) || value < 1 || value > maximum) throw new Error('BROWSER_INVALID_LIMIT');
  return value;
}
function scopedPath(root, target, mustExist = true) {
  if (!root || !isAbsolute(target)) throw new Error('BROWSER_FILE_SCOPE_REQUIRED');
  const resolvedRoot = realpathSync(root);
  const delta = relative(resolvedRoot, resolve(target));
  if (!delta || isAbsolute(delta) || delta === '..' || delta.startsWith('..\\') || delta.startsWith('../')) throw new Error('BROWSER_PATH_OUTSIDE_SCOPE');
  let current = resolvedRoot;
  const parts = delta.split(/[\\/]/);
  for (let i = 0; i < parts.length; i++) {
    current = join(current, parts[i]);
    if (!existsSync(current)) {
      if (mustExist || i !== parts.length - 1) throw new Error('BROWSER_FILE_NOT_FOUND');
    } else if (lstatSync(current).isSymbolicLink()) throw new Error('BROWSER_SYMLINK_DENIED');
  }
  return current;
}

/** One owned CDP session manager. Constructor options are trusted host policy,
 * never options taken from model-supplied command JSON. No attach API exists. */
const PROFILE_RECEIPT = '.afyx-browser-owner.json';
// Both owner PIDs must also be confirmed dead (ESRCH), so this only shields a
// profile whose receipt is still being written; it does not need to be long.
const PROFILE_TTL_MS = 10 * 60 * 1000;
const MAX_TEMP_ENTRIES_SCANNED = 100_000;
const MAX_PROFILES_PER_SWEEP = 256;

function deadProfileProcess(pid) {
  if (!Number.isInteger(pid) || pid < 1 || pid > 0x7fffffff) return false;
  try { process.kill(pid, 0); return false; } catch (error) { return error.code === 'ESRCH'; }
}

/** Another process may be deleting the same files: a browser that was just stopped, or
 * a helper that outlived it and writes the profile back. On Linux, Node's recursive
 * rmSync can then return without an error while files are left (AFYX-428). Delete until
 * the profile has stayed gone for `quietMs`. */
export async function removeProfile(directory, quietMs, limitMs = 3000) {
  const limit = Date.now() + limitMs;
  let goneSince = null;
  for (;;) {
    const found = lstatSync(directory, { throwIfNoEntry: false });
    if (found) {
      if (found.isSymbolicLink()) throw new Error('BROWSER_PROFILE_OWNERSHIP_FAILED');
      rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      goneSince = null;
    }
    goneSince ??= Date.now();
    if (Date.now() - goneSince >= quietMs) return !existsSync(directory);
    if (Date.now() >= limit) return false;
    await delay(25);
  }
}

export function collectStaleProfiles(root) {
  const entries = opendirSync(root);
  try {
    // Count AFYX profiles, not every temp entry: a busy %TEMP% must not hide orphans.
    let scanned = 0;
    let matched = 0;
    while (scanned < MAX_TEMP_ENTRIES_SCANNED && matched < MAX_PROFILES_PER_SWEEP) {
      const entry = entries.readSync();
      if (!entry) break;
      scanned++;
      if (!entry.isDirectory() || !/^afyx-browser-session-[A-Za-z0-9]{6}$/.test(entry.name)) continue;
      matched++;
      const directory = join(root, entry.name);
      try {
        const stat = lstatSync(directory);
        const marker = join(directory, PROFILE_RECEIPT);
        const note = lstatSync(marker);
        if (!stat.isDirectory() || stat.isSymbolicLink() || !note.isFile() ||
            note.isSymbolicLink() || note.nlink !== 1 || note.size > 4096) continue;
        if (typeof process.getuid === 'function' && (stat.uid !== process.getuid() || note.uid !== stat.uid)) continue;
        const raw = readFileSync(marker, 'utf8');
        const receipt = JSON.parse(raw);
        if (receipt.schema !== 'afyx-browser-profile/v1' || receipt.host !== hostname() ||
            receipt.name !== entry.name || receipt.inode !== stat.ino || receipt.createdAt !== stat.birthtimeMs ||
            Date.now() - stat.birthtimeMs < PROFILE_TTL_MS ||
            !deadProfileProcess(receipt.hostPid) || !deadProfileProcess(receipt.browserPid)) continue;
        const current = lstatSync(directory);
        if (current.isSymbolicLink() || current.ino !== stat.ino || current.birthtimeMs !== stat.birthtimeMs ||
            readFileSync(marker, 'utf8') !== raw) continue;
        rmSync(directory, { recursive: true, force: true });
      } catch {
        // Preserve ambiguous, live, or unreadable profiles.
      }
    }
  } finally {
    entries.closeSync();
  }
}

export class AfyxBrowserSession {
  #closing = null;

  constructor(options = {}) {
    this.chromePath = options.chromePath || findChromeBinary();
    this.headless = options.headless !== false;
    if (['port', 'wsUrl', 'userDataDir'].some(key => Object.hasOwn(options, key))) throw new Error('BROWSER_EXTERNAL_ATTACH_DENIED');
    const origins = (options.allowedOrigins ?? []).map((value) => {
      const url = new URL(value);
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.href !== `${url.origin}/`) throw new Error('BROWSER_EXACT_ORIGIN_REQUIRED');
      return url.origin;
    });
    this.policy = Object.freeze({ origins: Object.freeze(origins), allowEvaluation: options.allowEvaluation === true,
      fileRoot: options.fileRoot ? realpathSync(options.fileRoot) : null,
      uploadRoot: options.uploadRoot ? realpathSync(options.uploadRoot) : null,
      exportRoot: options.exportRoot ? realpathSync(options.exportRoot) : null,
      inspectRpc: options.inspectRpc === true,
      captureEvidence: options.captureEvidence === true,
      allowDownloads: options.allowDownloads === true,
      sourceMapRoot: options.sourceMapRoot ? realpathSync(options.sourceMapRoot) : null,
      maxCommands: integer(options.maxCommands, 2000, 10000),
      sessionTimeoutMs: integer(options.sessionTimeoutMs, 300000, 1800000),
      maxTraceBytes: integer(options.maxTraceBytes, 2_000_000, 8_000_000) });
    this.process = null; this.userDataDir = null; this.ws = null; this.port = 0; this.wsUrl = null;
    this.isAttached = false; this.pendingCallbacks = new Map(); this.messageId = 1; this.launchDiagnostics = null;
    this.pages = new Map(); this.selectedPage = null; this.consoleLogs = []; this.networkRequests = [];
    this.locators = new BrowserLocators(this);
    this.dialog = null; this.trace = null; this.commandCount = 0; this._queue = Promise.resolve();
    this.interceptionDiagnostics = { staleRequests: 0, closedPageSessions: 0, fatalErrors: 0 };
    this.budgetDiagnostics = {
      sessionTimeoutMs: this.policy.sessionTimeoutMs,
      startedAt: null,
      deadline: null,
      closureReason: null,
      interruptionSource: null,
    };
    // Serialize public operations so page selection/navigation cannot race.
    for (const name of ['launch', 'close', 'listPages', 'newPage', 'selectPage', 'closePage', 'navigate', 'waitFor',
      'evaluate', 'inspectPage', 'snapshot', 'findElements', 'click', 'clickAt', 'drag', 'hover', 'fillForm', 'typeText', 'pressKey', 'handleDialog',
      'uploadFile', 'getComputedStyles', 'takeScreenshot', 'resourceTiming', 'performanceMetrics', 'traceStart', 'traceStop', 'exportTrace', 'emulate', 'locate', 'control', 'history', 'assert', 'runScenario', 'consoleEvidence', 'captureScreenshot', 'download', 'inspectUi']) {
      const operation = this[name].bind(this);
      this[name] = (...args) => { const next = this._queue.then(() => operation(...args)); this._queue = next.catch(() => {}); return next; };
    }
  }

  _allowed(value) {
    const url = new URL(value);
    if (url.href === 'about:blank') return true;
    if (url.protocol === 'file:' && this.policy.fileRoot) { scopedPath(this.policy.fileRoot, fileURLToPath(url)); return true; }
    if (!['http:', 'https:'].includes(url.protocol)) throw new Error('Invalid URL scheme: BROWSER_URL_DENIED');
    if (url.username || url.password || !this.policy.origins.includes(url.origin)) throw new Error('BROWSER_ORIGIN_DENIED: ORIGIN_NOT_AUTHORIZED');
    return true;
  }

  async launch() {
    if (this.process || this.#closing) throw new Error('BROWSER_ALREADY_RUNNING');
    if (!this.chromePath) throw new Error('BROWSER_EXECUTABLE_NOT_FOUND');
    this.commandCount = 0; this.consoleLogs = []; this.networkRequests = []; this.dialog = null; this.trace = null;
    this.interceptionDiagnostics = { staleRequests: 0, closedPageSessions: 0, fatalErrors: 0 };
    this.budgetDiagnostics.startedAt = Date.now();
    this.budgetDiagnostics.deadline = this.budgetDiagnostics.startedAt + this.policy.sessionTimeoutMs;
    this.budgetDiagnostics.closureReason = null;
    this.budgetDiagnostics.interruptionSource = null;
    const tempRoot = realpathSync(tmpdir());
    // What the launch did, kept on the session and attached to a launch error. Paths, environment
    // and page content are never recorded; stderr is kept only until the browser is ready.
    const diagnostics = this.launchDiagnostics = { contract: 'afyx-browser-launch/v1', outcome: 'STARTING', classification: null,
      phase: 'spawn', executable: basename(this.chromePath), pid: null, spawnErrorCode: null, exitCode: null, signal: null,
      processAlive: null, firstReplyTimeoutMs: FIRST_REPLY_TIMEOUT_MS, firstReplyMs: null, readyMs: null, elapsedMs: null,
      browser: null, stderrTail: '' };
    const launchStarted = performance.now();
    const sinceLaunch = () => Math.round(performance.now() - launchStarted);
    let stderrTail = '';
    let ownedChild = null;
    try { collectStaleProfiles(tempRoot); } catch { /* Cleanup is best effort. */ }
    this.userDataDir = mkdtempSync(join(tempRoot, 'afyx-browser-session-'));
    const flags = ['--remote-debugging-pipe', `--user-data-dir=${this.userDataDir}`,
      '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--disable-default-apps',
      '--disable-sync', '--disable-component-update', '--disable-extensions', '--disable-domain-reliability',
      '--disable-client-side-phishing-detection', '--safebrowsing-disable-auto-update',
      '--force-webrtc-ip-handling-policy=disable_non_proxied_udp', '--window-size=1280,800',
      // Edge 158+ otherwise relaunches itself through a compatibility layer: the launcher exits 0
      // and the real browser runs outside the owned process without the CDP pipe. Chromium
      // builds without this switch ignore it.
      '--edge-skip-compat-layer-relaunch'];
    // On macOS Chrome copies its app bundle at every start and deletes the copy about a second after it
    // quits. The copy shares the main executable, so a browser started in that second can be resolved to
    // the half-deleted copy and dies in dyld. The copy only serves self-updates; Chrome for Testing omits it.
    if (process.platform === 'darwin') flags.push('--disable-features=MacAppCodeSignClone');
    if (this.headless) flags.push('--headless=new');
    flags.push('about:blank');
    try {
      // fd 3 carries commands to Chromium and fd 4 carries its replies.
      // stderr is drained for the whole session so Chromium never blocks on a full pipe.
      this.process = spawn(this.chromePath, flags, { stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'], windowsHide: true });
      ownedChild = this.process;
      diagnostics.pid = ownedChild.pid ?? null;
      ownedChild.once('error', (error) => { diagnostics.spawnErrorCode = typeof error?.code === 'string' ? error.code : 'UNKNOWN'; });
      // Only an exit before the launch settles is the browser's own; a later one is the session closing it.
      ownedChild.once('exit', (code, signal) => { if (diagnostics.outcome === 'STARTING') { diagnostics.exitCode = code; diagnostics.signal = signal; } });
      const stderr = ownedChild.stdio?.[2];
      if (stderr) {
        stderr.setEncoding('utf8');
        stderr.on('data', (chunk) => { if (diagnostics.outcome === 'STARTING') stderrTail = (stderrTail + chunk).slice(-4 * STDERR_TAIL_CHARS); });
        stderr.on('error', () => {});
        stderr.unref?.();
      }
      const profileStat = lstatSync(this.userDataDir);
      try {
        writeFileSync(join(this.userDataDir, PROFILE_RECEIPT), JSON.stringify({
          schema: 'afyx-browser-profile/v1',
          host: hostname(),
          hostPid: process.pid,
          browserPid: ownedChild.pid,
          name: basename(this.userDataDir),
          inode: profileStat.ino,
          createdAt: profileStat.birthtimeMs,
        }), { flag: 'wx', mode: 0o600 });
      } catch { /* A profile without a receipt remains ineligible for stale cleanup. */ }
      this._processExited = new Promise((done) => {
        this.process.once('exit', () => { if (!this.#closing && !this.budgetDiagnostics.closureReason) {
          this.budgetDiagnostics.closureReason = 'PROCESS_EXIT';
          this.budgetDiagnostics.interruptionSource = 'CHROMIUM';
        }
        this.isAttached = false; this._rejectPending('BROWSER_PROCESS_EXITED'); done();
          if (this.process === ownedChild) void this._close().catch(() => {}); });
        this.process.once('error', () => { this.isAttached = false; this._rejectPending('BROWSER_PROCESS_ERROR'); done(); });
      });
      if (!this.process.stdio?.[3] || !this.process.stdio?.[4]) throw new Error('BROWSER_LAUNCH_FAILED');
      this.ws = new PipeTransport(this.process.stdio[3], this.process.stdio[4]);
      await this._connect();
      diagnostics.phase = 'first-reply';
      // The first reply proves Chromium is serving CDP on the owned pipe.
      const version = await Promise.race([
        this.send('Browser.getVersion'),
        this._processExited.then(() => { throw new Error('BROWSER_LAUNCH_FAILED'); }),
      ]);
      diagnostics.firstReplyMs = sinceLaunch(); diagnostics.browser = version.product ?? null; diagnostics.phase = 'session-setup';
      await this.send('Browser.setDownloadBehavior', { behavior: 'deny' });
      await this.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true });
      const targets = await this.send('Target.getTargets');
      for (const target of targets.targetInfos.filter((item) => item.type === 'page')) {
        if (!this.pages.has(target.targetId)) {
          const { sessionId } = await this.send('Target.attachToTarget', { targetId: target.targetId, flatten: true });
          await this._attach(sessionId, target);
        }
      }
      await this._settleAttachments();
      this.selectedPage = this.pages.keys().next().value;
      this._expiry = setTimeout(() => {
        this.budgetDiagnostics.closureReason = 'TIMEOUT';
        this.budgetDiagnostics.interruptionSource = 'AFYX_SESSION_TIMEOUT';
        void this._close();
      }, this.policy.sessionTimeoutMs); this._expiry.unref();
      this._exitCleanup = () => { this.process?.kill(); };
      process.once('exit', this._exitCleanup);
      diagnosticSessions.set(this, { child: this.process, socket: this.ws, profile: this.userDataDir });
      Object.assign(diagnostics, { outcome: 'READY', classification: 'READY', phase: 'ready', processAlive: true, readyMs: sinceLaunch(), elapsedMs: sinceLaunch() });
      return { transport: 'pipe', browser: version.product, protocolVersion: version.protocolVersion,
        pageId: this.selectedPage, profile: 'ISOLATED_EPHEMERAL',
        budget: { sessionTimeoutMs: this.policy.sessionTimeoutMs, maxCommands: this.policy.maxCommands } };
    } catch (error) {
      // A browser that dies closes its pipe before Node reports the exit; wait briefly so the exit is seen.
      if (ownedChild && ownedChild.exitCode === null && ownedChild.signalCode === null && !String(error?.message).startsWith('BROWSER_CDP_TIMEOUT:')) {
        await Promise.race([this._processExited, delay(500)]);
      }
      diagnostics.processAlive = ownedChild ? ownedChild.exitCode === null && ownedChild.signalCode === null : false;
      Object.assign(diagnostics, { outcome: 'FAILED', elapsedMs: sinceLaunch(), classification: classifyLaunchFailure(error, diagnostics),
        stderrTail: sanitizeLaunchStderr(stderrTail, [[this.userDataDir, '<profile>'], [tempRoot, '<tmp>'], [homedir(), '<home>']]) });
      await this._close();
      if (error && typeof error === 'object') error.launchDiagnostics = { ...diagnostics };
      throw error;
    }
  }

  async _connect() {
    const transport = this.ws;
    if (!transport || transport.readyState !== 1) throw new Error('BROWSER_CONNECT_FAILED');
    transport.onclose = () => {
      this.isAttached = false;
      this._rejectPending('BROWSER_CDP_DISCONNECTED');
      if (!this.#closing) {
        this.budgetDiagnostics.closureReason ??= 'CDP_DISCONNECTED';
        this.budgetDiagnostics.interruptionSource ??= 'CHROMIUM';
        void this._close().catch(() => {});
      }
    };
    transport.onmessage = (data) => { try { this._handleMessage(JSON.parse(data)); } catch {} };
    this.isAttached = true;
  }

  _rejectPending(reason) { for (const entry of this.pendingCallbacks.values()) { clearTimeout(entry.timer); entry.reject(new Error(reason)); } this.pendingCallbacks.clear(); }

  // `internal` commands are the session's own plumbing (request interception and
  // child-target setup). Page traffic drives them, so they use a separate, larger
  // bound instead of consuming the agent's command budget.
  async send(method, params = {}, sessionId = undefined, { internal = false } = {}) {
    if (!this.ws || this.ws.readyState !== 1) throw new Error('BROWSER_CDP_DISCONNECTED');
    if (internal) {
      this.internalCommandCount = (this.internalCommandCount ?? 0) + 1;
      if (this.internalCommandCount > MAX_INTERNAL_COMMANDS) throw new Error('BROWSER_INTERNAL_BUDGET_EXHAUSTED');
    } else if (++this.commandCount > this.policy.maxCommands) throw new Error('BROWSER_COMMAND_BUDGET_EXHAUSTED');
    const id = this.messageId++;
    const timeoutMs = method === 'Browser.getVersion' ? FIRST_REPLY_TIMEOUT_MS : method === 'Tracing.start' ? 20000 : 10000;
    return new Promise((resolveCommand, reject) => {
      const timer = setTimeout(() => { this.pendingCallbacks.delete(id); reject(new Error(`BROWSER_CDP_TIMEOUT:${method}`)); }, timeoutMs);
      this.pendingCallbacks.set(id, { resolve: resolveCommand, reject, timer });
      try { this.ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })); }
      catch (error) { clearTimeout(timer); this.pendingCallbacks.delete(id); reject(error); }
    });
  }

  _handleMessage(message) {
    if (message.id && this.pendingCallbacks.has(message.id)) {
      const entry = this.pendingCallbacks.get(message.id); clearTimeout(entry.timer); this.pendingCallbacks.delete(message.id);
      if (message.error) {
        const error = new Error(`BROWSER_CDP_ERROR:${message.error.code}`);
        error.cdpCode = message.error.code; error.cdpMessage = message.error.message;
        entry.reject(error);
      } else entry.resolve(message.result ?? {});
      return;
    }
    const event = message.params ?? {};
    if (message.method === 'Target.attachedToTarget') {
      // Events from a page/frame session describe its workers and out-of-process
      // frames; only browser-level events describe new top-level targets.
      const promise = (message.sessionId
        ? this._attachChild(event.sessionId, event.targetInfo)
        : this._attach(event.sessionId, event.targetInfo)).catch(() => { void this._close(); });
      this._attachments ??= new Set(); this._attachments.add(promise); void promise.finally(() => this._attachments.delete(promise));
    } else if (message.method === 'Target.detachedFromTarget') {
      for (const [id, page] of this.pages) if (page.sessionId === event.sessionId) this.pages.delete(id);
      this.childSessions?.delete(event.sessionId);
    } else if (message.method === 'Fetch.requestPaused') {
      try { this._allowed(event.request.url); void this.send('Fetch.continueRequest', { requestId: event.requestId }, message.sessionId, { internal: true }).catch((error) => this._interceptionFailure(error, message.sessionId)); }
      catch { void this.send('Fetch.failRequest', { requestId: event.requestId, errorReason: 'BlockedByClient' }, message.sessionId, { internal: true }).catch((error) => this._interceptionFailure(error, message.sessionId)); }
    } else if (message.method === 'Page.javascriptDialogOpening') {
      this.dialog = { type: event.type, message: redact(event.message), sessionId: message.sessionId };
      for (const done of this._dialogWaiters ?? []) done();
    } else if (message.method === 'Runtime.consoleAPICalled' || message.method === 'Runtime.exceptionThrown') {
      const text = message.method === 'Runtime.exceptionThrown' ? event.exceptionDetails?.text
        : event.args?.map((arg) => typeof arg.value === 'string' ? arg.value : arg.type === 'number' ? arg.value : `[${arg.type}]`).join(' ');
      const exception = event.exceptionDetails;
      this.consoleLogs.push({ type: event.type ?? 'error',
        // The local pass first: the shared policy rewrites `Authorization: Bearer x` so the scheme no longer matches.
        text: redactSensitiveText(redact(String(exception?.exception?.description ?? text ?? '').slice(0, 16_384))),
        timestamp: event.timestamp ?? null, stack: stackFrames(exception?.stackTrace ?? event.stackTrace, safeUrl, redactSensitiveText),
        pageSession: message.sessionId });
      if (this.consoleLogs.length > LIMIT) this.consoleLogs.shift();
    } else if (message.method === 'Network.requestWillBeSent') {
      this.networkRequests.push({ requestId: event.requestId, pageSession: message.sessionId, url: safeUrl(event.request?.url),
        method: event.request?.method, type: event.type, timestamp: event.timestamp, redirected: Boolean(event.redirectResponse) });
      if (this.networkRequests.length > LIMIT) this.networkRequests.shift();
    } else if (message.method === 'Network.responseReceived' || message.method === 'Network.loadingFailed') {
      const item = this.networkRequests.findLast((value) => value.requestId === event.requestId && value.pageSession === message.sessionId);
      if (item) Object.assign(item, event.response ? { status: event.response.status, mimeType: event.response.mimeType,
        protocol: event.response.protocol, responseMs: Math.max(0, (event.timestamp - item.timestamp) * 1000) } : { failed: true, error: redact(event.errorText), blockedReason: event.blockedReason });
    } else if (message.method === 'Network.loadingFinished') {
      const item = this.networkRequests.findLast(value => value.requestId === event.requestId && value.pageSession === message.sessionId);
      if (item) {
        item.durationMs = Math.max(0, (event.timestamp - item.timestamp) * 1000);
        if (this.policy.inspectRpc && isRpcEndpoint(item.url) && item.method === 'POST') {
          this._rpcPending ??= new Set();
          if (this._rpcPending.size < 16) {
            let pending;
            pending = captureRpcFailure(this.send.bind(this), item, event.encodedDataLength, value => redactSensitiveText(redact(value)))
              .finally(() => { this._rpcPending.delete(pending); });
            this._rpcPending.add(pending);
          }
        }
      }
    } else if (message.method === 'Browser.downloadWillBegin' || message.method === 'Browser.downloadProgress') {
      this._downloadEvent?.(message.method, event);
    } else if (message.method === 'Tracing.dataCollected' && this.trace?.active) {
      for (const item of event.value ?? []) {
        const clean = { name: redact(item.name), cat: redact(item.cat), ph: item.ph, ts: item.ts, dur: item.dur, pid: item.pid, tid: item.tid };
        const bytes = Buffer.byteLength(JSON.stringify(clean));
        if (this.trace.bytes + bytes > this.policy.maxTraceBytes) { this.trace.truncated = true; break; }
        this.trace.events.push(clean); this.trace.bytes += bytes;
      }
    } else if (message.method === 'Tracing.tracingComplete') { this.trace?.complete?.(); }
  }

  _interceptionFailure(error, sessionId) {
    // These exact responses were reproduced against owned Chrome: canceled
    // requests cannot be resumed, and closed page sessions no longer exist.
    // Neither response disables Fetch or authorizes another request. Keep all
    // other protocol errors, timeouts and budget failures fail-closed.
    if (error?.cdpCode === -32602 && error.cdpMessage === 'Invalid InterceptionId.') {
      this.interceptionDiagnostics.staleRequests++; return;
    }
    if (error?.cdpCode === -32001 && error.cdpMessage === 'Session with given id not found.') {
      this.interceptionDiagnostics.closedPageSessions++;
      for (const [id, page] of this.pages) if (page.sessionId === sessionId) {
        this.pages.delete(id); if (this.selectedPage === id) this.selectedPage = this.pages.keys().next().value;
      }
      return;
    }
    this.interceptionDiagnostics.fatalErrors++;
    void this._close().catch(() => {});
  }

  async _attach(sessionId, target) {
    if (target.type !== 'page') { await this.send('Target.closeTarget', { targetId: target.targetId }); return; }
    if (this.pages.has(target.targetId)) return;
    if (this.pages.size >= 8) { await this.send('Target.closeTarget', { targetId: target.targetId }); return; }
    this.pages.set(target.targetId, { sessionId, ready: false });
    for (const method of ['Page.enable', 'Runtime.enable', 'Network.enable', 'DOM.enable']) await this.send(method, {}, sessionId);
    if (this.policy.sourceMapRoot) await this.send('Debugger.enable', {}, sessionId);
    if (this.policy.inspectRpc) await this.send('Network.enable', { maxTotalBufferSize: 262144, maxResourceBufferSize: 65536 }, sessionId);
    await this.send('Network.setCacheDisabled', { cacheDisabled: true }, sessionId);
    await this.send('Network.setBypassServiceWorker', { bypass: true }, sessionId);
    await this.send('Network.setBlockedURLs', { urls: ['ws://*', 'wss://*', 'ftp://*'] }, sessionId);
    await this.send('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Request' }] }, sessionId);
    // Workers and out-of-process frames run in their own targets, outside this
    // page session's Fetch interception. Attach them paused so the origin policy
    // is installed before any of their code can issue a request.
    await this.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }, sessionId);
    await this.send('Runtime.runIfWaitingForDebugger', {}, sessionId);
    const page = this.pages.get(target.targetId); if (page) page.ready = true;
  }

  async _attachChild(sessionId, target) {
    const kind = target?.type;
    // Service and shared workers outlive pages and bypass page-scoped policy: refuse them.
    if (!['worker', 'iframe'].includes(kind)) {
      await this.send('Target.closeTarget', { targetId: target.targetId }, undefined, { internal: true }).catch(() => {});
      return;
    }
    this.childSessions ??= new Map();
    if (this.childSessions.size >= 64) return; // Left paused: a bounded number of children may run.
    // Dedicated workers expose no Fetch domain; once attached through the owning
    // page session, their requests pause in that page's Fetch interception
    // (verified by test_browser_devtools_child_targets.mjs). Only "method not
    // found" is tolerated; every other failure leaves the child paused.
    const optional = async (method, params = {}) => {
      try { await this.send(method, params, sessionId, { internal: true }); }
      catch (error) { if (error?.cdpCode !== -32601) throw error; }
    };
    try {
      if (kind === 'iframe') {
        for (const method of ['Page.enable', 'Runtime.enable', 'Network.enable']) await this.send(method, {}, sessionId, { internal: true });
        await this.send('Network.setBypassServiceWorker', { bypass: true }, sessionId, { internal: true });
        await this.send('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Request' }] }, sessionId, { internal: true });
      } else {
        await optional('Network.enable');
        await optional('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Request' }] });
      }
      await optional('Network.setBlockedURLs', { urls: ['ws://*', 'wss://*', 'ftp://*'] });
      await optional('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true });
    } catch {
      // Fail closed: without interception the child stays paused and can make no request.
      return;
    }
    this.childSessions.set(sessionId, kind);
    await this.send('Runtime.runIfWaitingForDebugger', {}, sessionId, { internal: true });
  }
  async _settleAttachments() { await Promise.all([...(this._attachments ?? [])]); }
  _page() {
    if (this.budgetDiagnostics.closureReason === 'TIMEOUT') {
      throw new Error(`BROWSER_PAGE_NOT_AVAILABLE: Session terminated due to session timeout (${this.policy.sessionTimeoutMs}ms reached)`);
    }
    const page = this.pages.get(this.selectedPage); if (!page?.ready) throw new Error('BROWSER_PAGE_NOT_AVAILABLE'); return page.sessionId;
  }
  // Hide editable values across main document, open/closed shadow roots, same-origin
  // iframes, and attached child frame sessions via CDP DOM.getDocument({ pierce: true }).
  // Any target that cannot be resolved or masked fails the capture closed.
  async _hideEditableEverywhere(id) {
    this._hiddenEditable ??= new Map();
    const recorded = [];
    this._hiddenEditable.set(id, recorded);
    const sessions = [{ sessionId: this._page(), internal: true }];
    for (const [sessionId, kind] of this.childSessions ?? []) {
      if (kind === 'iframe') sessions.push({ sessionId, internal: true });
    }
    try {
      const sessionResults = await Promise.allSettled(sessions.map(async ({ sessionId, internal }) => {
        const doc = await this.send('DOM.getDocument', { depth: -1, pierce: true }, sessionId, { internal });
        const backendIds = collectEditableBackendNodeIds(doc?.root);
        const nodeResults = await Promise.allSettled(backendIds.map(async (backendNodeId) => {
          const resolved = await this.send('DOM.resolveNode', { backendNodeId }, sessionId, { internal });
          const objectId = resolved?.object?.objectId;
          if (!objectId) throw new Error('BROWSER_MASK_FAILED');
          const reply = await this.send('Runtime.callFunctionOn', {
            objectId,
            functionDeclaration: hideEditableNode.toString(),
            returnByValue: true,
          }, sessionId, { internal });
          if (reply.exceptionDetails || !reply.result?.value) {
            await this.send('Runtime.releaseObject', { objectId }, sessionId, { internal }).catch(() => {});
            throw new Error('BROWSER_MASK_FAILED');
          }
          recorded.push({
            sessionId,
            internal,
            objectId,
            value: reply.result.value.value,
            priority: reply.result.value.priority,
          });
        }));
        if (nodeResults.some(result => result.status === 'rejected')) throw new Error('BROWSER_MASK_FAILED');
      }));
      if (sessionResults.some(result => result.status === 'rejected')) throw new Error('BROWSER_MASK_FAILED');
    } catch {
      await this._restoreEditableEverywhere(id).catch(() => {});
      throw new Error('BROWSER_MASK_FAILED');
    }
  }
  async _restoreEditableEverywhere(id) {
    const recorded = this._hiddenEditable?.get(id);
    if (!recorded) return;
    this._hiddenEditable.delete(id);
    const results = await Promise.allSettled(recorded.map(async ({ sessionId, internal, objectId, value, priority }) => {
      try {
        const reply = await this.send('Runtime.callFunctionOn', {
          objectId,
          functionDeclaration: restoreEditableNode.toString(),
          arguments: [{ value: value ?? '' }, { value: priority ?? '' }],
          returnByValue: true,
        }, sessionId, { internal });
        if (reply?.exceptionDetails) throw new Error('BROWSER_MASK_FAILED');
      } finally {
        await this.send('Runtime.releaseObject', { objectId }, sessionId, { internal }).catch(() => {});
      }
    }));
    if (results.some(result => result.status === 'rejected')) throw new Error('BROWSER_MASK_FAILED');
  }
  async _eval(expression) {
    if (this.dialog?.sessionId === this._page()) throw new Error('BROWSER_DIALOG_REQUIRES_DECISION');
    const response = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, timeout: 5000 }, this._page());
    if (response.exceptionDetails) throw new Error('BROWSER_EVALUATION_FAILED');
    const value = response.result?.value;
    if (Buffer.byteLength(JSON.stringify(value) ?? '') > 131072) throw new Error('BROWSER_OUTPUT_BUDGET_EXCEEDED');
    return value;
  }

  async listPages() {
    const { targetInfos } = await this.send('Target.getTargets');
    return targetInfos.filter((item) => this.pages.has(item.targetId)).map((item) => ({ pageId: item.targetId,
      selected: item.targetId === this.selectedPage, url: safeUrl(item.url), title: redact(item.title) }));
  }
  async newPage(url = 'about:blank') {
    this._allowed(url); if (this.pages.size >= 8) throw new Error('BROWSER_PAGE_LIMIT');
    const { targetId } = await this.send('Target.createTarget', { url: 'about:blank' });
    const deadline = Date.now() + 5000;
    while (!this.pages.get(targetId)?.ready) { if (Date.now() > deadline) throw new Error('BROWSER_PAGE_ATTACH_TIMEOUT'); await delay(20); }
    this.selectedPage = targetId;
    if (url !== 'about:blank') await this._navigate(url);
    return { pageId: targetId };
  }
  async selectPage(pageId) { if (!this.pages.get(pageId)?.ready) throw new Error('BROWSER_PAGE_NOT_AVAILABLE'); this.selectedPage = pageId; return { pageId }; }
  async closePage(pageId = this.selectedPage) {
    if (!this.pages.has(pageId)) throw new Error('BROWSER_PAGE_NOT_AVAILABLE');
    await this.send('Target.closeTarget', { targetId: pageId }); this.pages.delete(pageId);
    if (pageId === this.selectedPage) this.selectedPage = this.pages.keys().next().value;
    return { closed: pageId };
  }
  async _navigate(url, { waitUntil = 'load', timeoutMs = 10000 } = {}) {
    this._allowed(url); integer(timeoutMs, 10000);
    if (!['load', 'domcontentloaded', 'none'].includes(waitUntil)) throw new Error('BROWSER_INVALID_WAIT');
    const result = await this.send('Page.navigate', { url }, this._page());
    if (result.errorText) throw new Error(`BROWSER_NAVIGATION_FAILED:${redact(result.errorText)}`);
    if (waitUntil !== 'none') {
      const deadline = Date.now() + timeoutMs;
      while (true) {
        const state = await this._eval('({ready:document.readyState,url:location.href})');
        this._allowed(state.url);
        if ((waitUntil === 'load' && state.ready === 'complete') || (waitUntil === 'domcontentloaded' && state.ready !== 'loading')) break;
        if (Date.now() > deadline) throw new Error('BROWSER_NAVIGATION_TIMEOUT'); await delay(50);
      }
    }
    return { frameId: result.frameId, url: safeUrl(url) };
  }
  async navigate(url, options) { return this._navigate(url, options); }
  async evaluate(expression) {
    if (!this.policy.allowEvaluation) throw new Error('BROWSER_EVALUATION_HOST_AUTHORIZATION_REQUIRED');
    if (typeof expression !== 'string' || expression.length > 16384) throw new Error('BROWSER_INVALID_EXPRESSION');
    return this._eval(expression);
  }
  _selector(selector) { if (typeof selector !== 'string' || !selector.trim() || selector.length > 1024) throw new Error('BROWSER_INVALID_SELECTOR'); return JSON.stringify(selector); }
  async waitFor(selector, { timeoutMs = 5000 } = {}) {
    integer(timeoutMs, 5000); const code = this._selector(selector); const deadline = Date.now() + timeoutMs;
    while (!await this._eval(`Boolean(document.querySelector(${code}))`)) { if (Date.now() > deadline) throw new Error('BROWSER_ELEMENT_TIMEOUT'); await delay(50); }
    return { found: true };
  }
  async findElements(selector) {
    const elements = await this._eval(`Array.from(document.querySelectorAll(${this._selector(selector)})).slice(0,100).map((e)=>({tag:e.tagName,id:e.id,role:e.getAttribute('role'),text:e.matches('input,textarea,[contenteditable]')?'[REDACTED_INPUT]':(e.textContent||'').slice(0,256),disabled:!!e.disabled}))`);
    return elements.map((item) => ({ ...item, text: redact(item.text) }));
  }
  async _element(selector) {
    const result = await this._eval(`(()=>{const e=document.querySelector(${this._selector(selector)});if(!e||!e.isConnected)return null;e.scrollIntoView({block:'center'});const r=e.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2,width:r.width,height:r.height,disabled:!!e.disabled};})()`);
    if (!result || !result.width || !result.height || result.disabled) throw new Error('BROWSER_ELEMENT_MISSING_OR_DETACHED'); return result;
  }
  async _mouse(params) {
    let opened;
    const dialog = new Promise((done) => { opened = done; });
    this._dialogWaiters ??= new Set(); this._dialogWaiters.add(opened);
    const command = this.send('Input.dispatchMouseEvent', params, this._page());
    try { await Promise.race([command, dialog]); }
    finally { this._dialogWaiters.delete(opened); }
  }
  async click(locator, options) {
    let point;
    try { point = await actionable(this.locators, locator, options); }
    catch (error) {
      if (typeof locator === 'string' && !options && error.message === 'ELEMENT_NOT_FOUND') {
        throw Error('BROWSER_ELEMENT_MISSING_OR_DETACHED', { cause: error });
      }
      throw error;
    }
    const { x, y } = point;
    await dispatchOnce(async () => {
      for (const type of ['mousePressed', 'mouseReleased']) await this._mouse({ type, x, y, button: 'left', clickCount: 1 });
    });
    return { clicked: true, dialogOpen: Boolean(this.dialog) };
  }
  async control(kind, locator, options = {}) {
    return runControl(this, kind, locator, options, {
      scopedPath: path => {
        const file = scopedPath(this.policy.uploadRoot, path);
        const stat = lstatSync(file);
        // A hard link inside the upload root can name a file that lives outside it.
        if (stat.isFile() && stat.nlink !== 1) throw Error('BROWSER_UPLOAD_HARDLINK_DENIED');
        if (!stat.isFile() || stat.size > 10_000_000) throw Error('BROWSER_UPLOAD_SIZE_DENIED');
        // Chromium reads the file later; refuse if it was swapped since the check.
        const confirmed = lstatSync(file);
        if (confirmed.ino !== stat.ino || confirmed.dev !== stat.dev || confirmed.nlink !== 1) throw Error('BROWSER_UPLOAD_CHANGED');
        return { path: file, bytes: stat.size };
      },
      click: (target, configuration) => AfyxBrowserSession.prototype.click.call(this, target, configuration),
    });
  }
  async history(direction) {
    if (!['back', 'forward', 'reload'].includes(direction)) throw Error('BROWSER_INVALID_HISTORY_DIRECTION');
    const page = this._page();
    const { entries, currentIndex } = await this.send('Page.getNavigationHistory', {}, page);
    const entry = entries[currentIndex + (direction === 'back' ? -1 : direction === 'forward' ? 1 : 0)];
    if (!entry) throw Error('BROWSER_HISTORY_ENTRY_UNAVAILABLE');
    this._allowed(entry.url);
    await dispatchOnce(() => direction === 'reload'
      ? this.send('Page.reload', {}, page)
      : this.send('Page.navigateToHistoryEntry', { entryId: entry.id }, page));
    return { direction, url: safeUrl(entry.url) };
  }
  async clickAt(x, y) {
    if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0 || x > 3840 || y > 2160) throw new Error('BROWSER_INVALID_COORDINATES');
    for (const type of ['mousePressed', 'mouseReleased']) await this._mouse({ type, x, y, button: 'left', clickCount: 1 });
    return { clicked: true };
  }
  async drag(from, to, options) {
    const end = await actionable(this.locators, to, options);
    const start = await actionable(this.locators, from, options);
    const send = params => this.send('Input.dispatchMouseEvent', params, this._page());
    await dispatchOnce(async () => {
      await send({ type: 'mousePressed', x: start.x, y: start.y, button: 'left', clickCount: 1 });
      for (let step = 1; step <= 8; step++) {
        await send({ type: 'mouseMoved', x: start.x + (end.x - start.x) * step / 8,
          y: start.y + (end.y - start.y) * step / 8, button: 'left', buttons: 1 });
      }
      await send({ type: 'mouseReleased', x: end.x, y: end.y, button: 'left', clickCount: 1 });
    });
    return { dragged: true, assurance: 'POINTER_DRAG_NOT_HTML5_DATA_TRANSFER' };
  }
  async hover(selector) { const { x, y } = await this._element(selector); await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y }, this._page()); return { hovered: true }; }
  async typeText(selector, text) {
    await AfyxBrowserSession.prototype.control.call(this, 'text', selector, { value: text });
    return { entered: true, characters: text.length };
  }
  async fillForm(fields) {
    if (!Array.isArray(fields) || fields.length < 1 || fields.length > 32 || fields.some((field) => !field || typeof field.selector !== 'string'
      || typeof field.value !== 'string' || field.value.length > 16384)) throw new Error('BROWSER_INVALID_FORM');
    // Validation is complete before changing any field; no claim of transactionality.
    for (const field of fields) this._selector(field.selector);
    let filled = 0;
    for (const field of fields) {
      // Call the original implementation to keep this one serialized operation.
      await AfyxBrowserSession.prototype.typeText.call(this, field.selector, field.value); filled++;
    }
    return { filled, atomic: false };
  }
  async pressKey(key) {
    const keys = { Enter: 13, Tab: 9, Escape: 27, Backspace: 8, ArrowDown: 40, ArrowUp: 38, ArrowLeft: 37, ArrowRight: 39 };
    if (!(key in keys)) throw new Error('BROWSER_UNSUPPORTED_KEY');
    for (const type of ['keyDown', 'keyUp']) await this.send('Input.dispatchKeyEvent', { type, key, windowsVirtualKeyCode: keys[key] }, this._page()); return { pressed: key };
  }
  async handleDialog({ accept = false, promptText = '' } = {}) {
    if (!this.dialog || this.dialog.sessionId !== this._page()) throw new Error('BROWSER_NO_DIALOG');
    if (typeof accept !== 'boolean' || typeof promptText !== 'string' || promptText.length > 4096) throw new Error('BROWSER_INVALID_DIALOG_INPUT');
    await this.send('Page.handleJavaScriptDialog', { accept, promptText }, this._page()); this.dialog = null; return { handled: true };
  }
  async uploadFile(selector, path) {
    return AfyxBrowserSession.prototype.control.call(this, 'upload', selector, { path });
  }
  async inspectPage() {
    const page = await this._eval('({url:location.href,title:document.title,summary:{links:document.links.length,forms:document.forms.length,buttons:document.querySelectorAll("button").length}})');
    page.url = safeUrl(page.url); page.title = redact(page.title); return { ...page, summary: { ...page.summary, consoleMessages: this.consoleLogs.length, networkRequests: this.networkRequests.length } };
  }
  async assert(step) { return assertBrowser(this, step, redact); }
  async runScenario(scenario) {
    return runScenario(this, scenario, async step => {
      const api = AfyxBrowserSession.prototype;
      if (step.action === 'click') await api.click.call(this, step.locator, step);
      else if (step.action === 'control') await api.control.call(this, step.kind, step.locator, step);
      else if (step.action === 'navigate') await api.navigate.call(this, step.url, step);
      else await api.history.call(this, step.direction);
      return { status: 'PASS' };
    }, redact);
  }
  async locate(locator, options = {}) {
    const { frame, target } = await this.locators.resolve(locator, options);
    const { tag, visible } = await this.locators.describe(frame, target);
    return { found: true, frameId: frame.frameId, tag, visible };
  }
  async snapshot({ limit = 100, frameScope, mode = 'full', sinceEpoch } = {}) {
    integer(limit, 100, 200);
    if (!['full', 'compact', 'delta'].includes(mode)) throw Error('BROWSER_INVALID_SNAPSHOT_MODE');
    const { nodes, epoch, total, identity } = await this.locators.snapshot(frameScope, limit);
    const current = { kind: 'ACCESSIBILITY_SNAPSHOT_UNTRUSTED_PAGE_DATA', nodes: nodes.slice(0, limit).map((node) => ({ nodeId: node.nodeId,
      role: node.role?.value, name: node.role?.value === 'textbox' || sensitive.test(node.name?.value ?? '') ? '[REDACTED_INPUT]' : redact(node.name?.value),
      childIds: node.childIds?.slice(0, 30), ...(node.ref ? { ref: node.ref } : {}) })), epoch, truncated: total > limit };
    const previous = this._snapshotHistory;
    this._snapshotHistory = { identity, limit, current };
    return snapshotPayload(current, previous?.identity === identity && previous.limit === limit
      && previous.current.epoch === sinceEpoch ? previous.current : null, mode);
  }
  async getComputedStyles(selector, properties = ['display', 'color', 'background-color', 'font-size', 'width', 'height']) {
    if (!Array.isArray(properties) || properties.length > 32 || properties.some((value) => typeof value !== 'string' || !/^[a-z-]{1,64}$/.test(value))) throw new Error('BROWSER_INVALID_STYLE_PROPERTIES');
    return this._eval(`(()=>{const e=document.querySelector(${this._selector(selector)});if(!e)return null;const s=getComputedStyle(e);return Object.fromEntries(${JSON.stringify(properties)}.map(p=>[p,s.getPropertyValue(p).slice(0,256)]));})()`);
  }
  async takeScreenshot({ format = 'png', quality = 80 } = {}) {
    if (!['png', 'jpeg'].includes(format)) throw new Error('BROWSER_INVALID_SCREENSHOT_FORMAT');
    integer(quality, 80, 100);
    // Mask editable values before capture; arbitrary visible page text remains
    // sensitive page data and requires the host's explicit capture decision.
    const styleId = `afyx-capture-${randomUUID()}`;
    try {
      await this._hideEditableEverywhere(styleId);
      const response = await this.send('Page.captureScreenshot', { format, ...(format === 'jpeg' ? { quality } : {}), captureBeyondViewport: false }, this._page());
      if (!response.data || response.data.length > 4_000_000) throw new Error('BROWSER_SCREENSHOT_BUDGET_EXCEEDED'); return response.data;
    } finally { await this._restoreEditableEverywhere(styleId); }
  }
  async captureScreenshot({ path, locator, fullPage = false, maskSelectors = [], maskBoxes = [] } = {}) {
    if (!this.policy.captureEvidence) throw Error('BROWSER_SCREENSHOT_EXPORT_NOT_AUTHORIZED');
    const output = this._evidencePath(path);
    if (!Array.isArray(maskSelectors) || maskSelectors.length > 24
      || !maskSelectors.every(selector => typeof selector === 'string' && selector.length > 0 && selector.length <= 256)
      || !Array.isArray(maskBoxes) || maskBoxes.length > 24
      || !maskBoxes.every(box => Array.isArray(box) && box.length === 4 && box.every(v => Number.isFinite(v) && v >= 0 && v <= 16384))
      || typeof fullPage !== 'boolean' || (fullPage && locator)) throw Error('BROWSER_INVALID_MASK_OPTIONS');
    const page = this._page();
    let clip;
    if (locator) {
      const { frame, target } = await this.locators.resolve(locator);
      const { model } = await frame.send('DOM.getBoxModel', target);
      const [x, y] = model.border;
      clip = { x, y, width: model.width, height: model.height, scale: 1 };
    } else if (fullPage) {
      const { cssContentSize: bounds } = await this.send('Page.getLayoutMetrics', {}, page);
      clip = { x: 0, y: 0, width: bounds.width, height: bounds.height, scale: 1 };
    }
    if (clip && (clip.x < 0 || clip.y < 0 || !clip.width || !clip.height || clip.width * clip.height > 12_000_000)) {
      throw Error('BROWSER_SCREENSHOT_BUDGET_EXCEEDED');
    }
    const id = 'afyx-mask-' + randomUUID();
    const encoded = JSON.stringify([id, maskSelectors, maskBoxes]);
    try {
      await this._hideEditableEverywhere(id);
      const masks = await this._eval('(' + prepareMask.toString() + ')(...' + encoded + ')');
      if (!masks) throw Error('BROWSER_MASK_FAILED');
      const { data } = await this.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: Boolean(clip), ...(clip ? { clip } : {}) }, page);
      if (typeof data !== 'string' || data.length > 4_000_000) throw Error('BROWSER_SCREENSHOT_BUDGET_EXCEEDED');
      const count = await this._eval('document.querySelectorAll(' + JSON.stringify('[data-afyx-mask="' + id + '"]') + ').length');
      if (count !== masks.count) throw Error('BROWSER_MASK_CHANGED');
      return { ...saveScreenshot(this._evidencePath(output), data), masked: count, fullPage };
    } finally {
      await this._eval('document.getElementById(' + JSON.stringify(id) + ')?.remove();document.querySelectorAll('
        + JSON.stringify('[data-afyx-mask="' + id + '"]') + ').forEach(node=>node.remove());true').catch(() => {});
      await this._restoreEditableEverywhere(id);
    }
  }
  // Client-generated downloads (blob:/data:) carry no network request. A blob: URL
  // names its creating origin, which must be allowed; data: is accepted only because
  // the caller has already tied the download to a frame of the clicked page.
  _downloadUrlAllowed(value) {
    const url = new URL(value);
    if (url.protocol === 'data:') return true;
    if (url.protocol === 'blob:') {
      const origin = new URL(url.pathname).origin;
      if (!this.policy.origins.includes(origin)) throw new Error('BROWSER_ORIGIN_DENIED: ORIGIN_NOT_AUTHORIZED');
      return true;
    }
    return this._allowed(value);
  }
  _evidencePath(path) {
    if (typeof path !== 'string' || path.split(/[\\/]/u).includes('..') || /:/u.test(path.replace(/^[A-Za-z]:[\\/]/u, ''))) {
      throw Error('PATH_TRAVERSAL_DENIED');
    }
    const target = this.policy.exportRoot && !isAbsolute(path) ? resolve(this.policy.exportRoot, path) : path;
    try { return scopedPath(this.policy.exportRoot, target, false); }
    catch (error) {
      if (/PATH_OUTSIDE_SCOPE|SYMLINK_DENIED/u.test(error.message)) throw Error('PATH_TRAVERSAL_DENIED', { cause: error });
      throw error;
    }
  }
  async download({ path, kind, locator, maxBytes = 2_000_000, timeoutMs = 5000 } = {}) {
    if (!this.policy.allowDownloads || !this.userDataDir) throw Error('BROWSER_DOWNLOAD_NOT_AUTHORIZED');
    const output = this._evidencePath(path);
    integer(maxBytes, 2_000_000, 10_000_000);
    integer(timeoutMs, 5000, 10_000);
    if (!['pdf', 'xlsx', 'csv'].includes(kind)) throw Error('BROWSER_UNSUPPORTED_DOWNLOAD_FORMAT');
    const dir = mkdtempSync(join(this.userDataDir, 'download-'));
    // Download behavior is browser-wide, so accept only a download that starts in a
    // frame of the page being clicked; a download from another page cannot win.
    const frames = new Set();
    const collect = (node) => { if (node?.frame?.id) frames.add(node.frame.id); for (const child of node?.childFrames ?? []) collect(child); };
    collect((await this.send('Page.getFrameTree', {}, this._page())).frameTree);
    let guid, timer;
    const event = new Promise((done, fail) => {
      timer = setTimeout(() => fail(Error('BROWSER_DOWNLOAD_TIMEOUT')), timeoutMs);
      this._downloadEvent = (method, payload) => {
        if (method === 'Browser.downloadWillBegin') {
          try {
            if (!frames.has(payload.frameId)) throw Error('BROWSER_UNEXPECTED_DOWNLOAD');
            this._downloadUrlAllowed(payload.url);
            if (guid || !/^[0-9a-f-]{36}$/iu.test(payload.guid ?? '')) throw Error('BROWSER_UNEXPECTED_DOWNLOAD');
            guid = payload.guid;
          } catch (error) { fail(error); }
        } else if (payload.guid === guid) {
          if (payload.totalBytes > maxBytes || payload.receivedBytes > maxBytes) fail(Error('BROWSER_DOWNLOAD_SIZE_DENIED'));
          else if (payload.state === 'canceled') fail(Error('BROWSER_DOWNLOAD_CANCELLED'));
          else if (payload.state === 'completed') done();
        }
      };
    });
    void event.catch(() => {});
    try {
      await this.send('Browser.setDownloadBehavior', { behavior: 'allowAndName', downloadPath: dir, eventsEnabled: true });
      await AfyxBrowserSession.prototype.click.call(this, locator, { timeoutMs: Math.min(timeoutMs, 5000) });
      await event;
      const file = scopedPath(dir, join(dir, guid));
      return exportDownload(file, this._evidencePath(output), kind, maxBytes);
    } finally {
      clearTimeout(timer);
      this._downloadEvent = undefined;
      if (guid) await this.send('Browser.cancelDownload', { guid }).catch(() => {});
      await this.send('Browser.setDownloadBehavior', { behavior: 'deny' }).catch(() => this._close());
      // Chromium may still write or drop the cancelled partial file here, so a
      // first removal can meet ENOTEMPTY. Retry, and never let cleanup replace
      // the result or the download's own error: the directory lies inside the
      // session profile, whose removal on close is checked.
      try { rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); } catch { /* removed with the profile */ }
    }
  }
  async readDiagnostics({ relevant = false, optIn = false, authorize, limit = 25 } = {}) {
    if (relevant !== true || optIn !== true || typeof authorize !== 'function' ||
        authorize(Object.freeze({ action: 'READ_BROWSER_DIAGNOSTICS' })) !== true) {
      return { status: 'DENIED', reason: 'BROWSER_DIAGNOSTICS_OPT_IN_REQUIRED' };
    }
    if (!this.chromePath) return { status: 'NOT_AVAILABLE' };
    const owned = diagnosticSessions.get(this);
    if (!owned || !this.isAttached || owned.child !== this.process ||
        owned.socket !== this.ws || owned.profile !== this.userDataDir || !this.selectedPage) {
      return { status: 'DENIED', reason: 'ISOLATED_BROWSER_SESSION_REQUIRED' };
    }
    integer(limit, 25, LIMIT);
    return {
      status: 'SUCCESS',
      dom: await this.snapshot({ limit }),
      console: this.getConsoleMessages({ limit }),
      network: this.getNetworkRequests({ limit }),
    };
  }

  getConsoleMessages({ limit = 100 } = {}) {
    integer(limit, 100, LIMIT);
    return this.consoleLogs.slice(-limit).map(({ pageSession, stack, ...item }) => ({
      ...item, ...(stack ? { stack: stack.map(({ scriptId, ...frame }) => frame) } : {}),
    }));
  }
  async consoleEvidence({ limit = 8 } = {}) {
    integer(limit, 8, 16);
    const source = this.consoleLogs.slice(-limit);
    const publicRows = this.getConsoleMessages({ limit });
    const page = this._page();
    const cache = new Map();
    let budget = 12;
    for (const [index, row] of source.entries()) {
      if (!row.stack) continue;
      publicRows[index].stack = [];
      for (const frame of row.stack) {
        if (this.policy.sourceMapRoot && row.pageSession === page && frame.scriptId && !cache.has(frame.scriptId) && budget > 0) {
          budget--;
          const reply = await this.send('Debugger.getScriptSource', { scriptId: frame.scriptId }, page).catch(() => null);
          cache.set(frame.scriptId, reply?.scriptSource?.length <= 1_048_576 ? reply.scriptSource : null);
        }
        publicRows[index].stack.push(mapStackFrame(frame, this.policy.sourceMapRoot, this._allowed.bind(this), scopedPath, cache.get(frame.scriptId)));
      }
    }
    return publicRows;
  }
  async correlate(graphLookup) {
    const console = await this.consoleEvidence();
    return correlateBrowserEvidence({ console, network: this.getNetworkRequests(), root: this.policy.sourceMapRoot, graphLookup });
  }
  getNetworkRequests({ limit = 100, filter = '', failedOnly = false } = {}) {
    integer(limit, 100, LIMIT); if (typeof filter !== 'string' || filter.length > 256) throw new Error('BROWSER_INVALID_FILTER');
    return this.networkRequests.filter((item) => (!failedOnly || item.failed) && item.url.includes(filter)).slice(-limit).map(({ pageSession, ...item }) => ({ ...item }));
  }
  getNetworkRequest(requestId) {
    if (typeof requestId !== 'string' || requestId.length > 256) throw new Error('BROWSER_INVALID_REQUEST_ID');
    const item = this.getNetworkRequests({ limit: LIMIT }).findLast((entry) => entry.requestId === requestId);
    if (!item) throw new Error('BROWSER_NETWORK_REQUEST_NOT_FOUND'); return item;
  }
  async resourceTiming() {
    const entries = await this._eval(`performance.getEntriesByType('resource').slice(-100).map(e=>({name:e.name,duration:e.duration,transferSize:e.transferSize,initiatorType:e.initiatorType}))`);
    return entries.map((entry) => ({ ...entry, name: safeUrl(entry.name) }));
  }
  async performanceMetrics() { await this.send('Performance.enable', {}, this._page()); const { metrics } = await this.send('Performance.getMetrics', {}, this._page()); return metrics.filter((item) => /^(Timestamp|Documents|Frames|Nodes|JSHeapUsedSize|JSHeapTotalSize|TaskDuration|ScriptDuration|LayoutDuration|RecalcStyleDuration)$/.test(item.name)); }
  async emulate({ width = 1280, height = 800, deviceScaleFactor = 1, mobile = false, offline = false } = {}) {
    integer(width, 1280, 3840); integer(height, 800, 2160);
    if (!Number.isFinite(deviceScaleFactor) || deviceScaleFactor < 0.5 || deviceScaleFactor > 3 || typeof mobile !== 'boolean' || typeof offline !== 'boolean') throw new Error('BROWSER_INVALID_EMULATION');
    await this.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor, mobile }, this._page());
    this.pages.get(this.selectedPage).metrics = { width, height, deviceScaleFactor, mobile };
    await this.send('Network.emulateNetworkConditions', { offline, latency: 0, downloadThroughput: -1, uploadThroughput: -1 }, this._page()); return { width, height, mobile, offline };
  }
  /** Read-only runtime UI checks on the selected page; limits are in browser/ui-inspection.mjs. */
  async inspectUi(options) {
    const sessionId = this._page(), page = this.pages.get(this.selectedPage);
    return inspectUi(this, options, { redact, safeUrl, restoreViewport: () => page.metrics
      ? this.send('Emulation.setDeviceMetricsOverride', page.metrics, sessionId) : this.send('Emulation.clearDeviceMetricsOverride', {}, sessionId) });
  }
  async traceStart({ cpuRate = 1, latencyMs = 0, downloadBytes = -1, uploadBytes = -1 } = {}) {
    if (!Number.isFinite(cpuRate) || cpuRate < 1 || cpuRate > 20 || !Number.isFinite(latencyMs) || latencyMs < 0 || latencyMs > 5000
      || ![downloadBytes, uploadBytes].every(value => Number.isSafeInteger(value) && value >= -1 && value <= 100_000_000)) throw Error('BROWSER_INVALID_THROTTLE');
    if (this.trace?.active) throw new Error('BROWSER_TRACE_ALREADY_ACTIVE');
    const page = this._page();
    const source = '(' + installLabObservers.toString() + ')()';
    try {
      const { identifier } = await this.send('Page.addScriptToEvaluateOnNewDocument', { source, worldName: 'afyx-lab', runImmediately: true }, page);
      await this.send('Emulation.setCPUThrottlingRate', { rate: cpuRate }, page);
      await this.send('Network.emulateNetworkConditions', { offline: false, latency: latencyMs, downloadThroughput: downloadBytes, uploadThroughput: uploadBytes }, page);
      this.trace = { active: true, events: [], bytes: 0, truncated: false, page, identifier, throttle: { cpuRate, latencyMs, downloadBytes, uploadBytes } };
      await this.send('Tracing.start', {
        traceConfig: { recordMode: 'recordUntilFull', traceBufferSizeInKb: 8192, includedCategories: ['devtools.timeline', 'blink.user_timing'] },
        transferMode: 'ReportEvents',
      });
    } catch (error) {
      this.trace = null;
      await this._close();
      throw error;
    }
    const trace = this.trace;
    this._traceExpiry = setTimeout(() => {
      // End recording independently of a potentially busy public operation queue.
      void this.#endTrace(trace).catch(() => this._close()).catch(() => {});
      void this.traceStop().catch(() => {});
    }, 10000);
    this._traceExpiry.unref();
    return { recording: true, maxDurationMs: 10000, maxBytes: this.policy.maxTraceBytes };
  }
  #endTrace(trace) {
    trace.ending ??= (async () => {
      let timer;
      const completed = new Promise((done, fail) => {
        trace.complete = done;
        // Chromium flushes trace events asynchronously after recording ends.
        timer = setTimeout(() => fail(new Error('BROWSER_TRACE_STOP_TIMEOUT')), 15000);
      });
      void completed.catch(() => {});
      try {
        await this.send('Tracing.end');
        await completed;
      } finally {
        clearTimeout(timer);
        delete trace.complete;
      }
    })();
    return trace.ending;
  }
  async traceStop({ includeEvents = false } = {}) {
    if (typeof includeEvents !== 'boolean') throw new Error('BROWSER_INVALID_TRACE_OPTIONS');
    if (!this.trace?.active) throw new Error('BROWSER_TRACE_NOT_ACTIVE');
    clearTimeout(this._traceExpiry);
    const trace = this.trace;
    let metrics;
    let resources;
    try {
      await this.#endTrace(trace);
      const { frameTree } = await this.send('Page.getFrameTree', {}, trace.page);
      const { executionContextId } = await this.send('Page.createIsolatedWorld', { frameId: frameTree.frame.id, worldName: 'afyx-lab' }, trace.page);
      metrics = await this.send('Runtime.evaluate', { expression: '(' + labMetrics.toString() + ')()', contextId: executionContextId, returnByValue: true }, trace.page);
      await this.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: trace.identifier }, trace.page);
      await this.send('Emulation.setCPUThrottlingRate', { rate: 1 }, trace.page);
      await this.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 }, trace.page);
      resources = await AfyxBrowserSession.prototype.resourceTiming.call(this);
    } catch (error) {
      this.trace = null;
      await this._close();
      throw error;
    } finally {
      trace.active = false;
    }
    const slowest = resources.slice().sort((a, b) => b.duration - a.duration).slice(0, 5);
    const longTasks = this.trace.events.filter((item) => item.dur > 50000).length;
    return { ...(includeEvents ? { events: this.trace.events } : {}), eventCount: this.trace.events.length,
      truncated: this.trace.truncated, bytes: this.trace.bytes, throttle: this.trace.throttle, metrics: metrics.result?.value ?? null, resources, slowest, analysis: { longTasks,
      assurance: 'BOUNDED_CDP_EVENTS_NOT_FULL_PERFORMANCE_AUDIT' } };
  }
  async exportTrace(path) {
    if (!this.trace || this.trace.active) throw new Error('BROWSER_COMPLETED_TRACE_REQUIRED');
    const file = this._evidencePath(path);
    const body = JSON.stringify({ traceEvents: this.trace.events, truncated: this.trace.truncated });
    writeFileSync(file, body, { flag: 'wx', mode: 0o600 }); return { path: file, bytes: Buffer.byteLength(body) };
  }
  _close() {
    this.#closing ??= Promise.resolve().then(() => this.#release()).finally(() => {
      this.#closing = null;
    });
    return this.#closing;
  }

  async #release() {
    clearTimeout(this._expiry); clearTimeout(this._traceExpiry);
    if (this._exitCleanup) process.removeListener('exit', this._exitCleanup);
    if (!this.budgetDiagnostics.closureReason) {
      this.budgetDiagnostics.closureReason = 'CLOSED';
      this.budgetDiagnostics.interruptionSource = 'HOST_REQUEST';
    }
    diagnosticSessions.delete(this);
    const child = this.process;
    let closedItself = false;
    // Let Chromium close its helper processes and flush the owned profile before
    // deleting it. The fallback only signals the child launched by this session.
    if (child && child.exitCode === null && child.signalCode === null && this.isAttached) {
      await Promise.race([this.send('Browser.close').catch(() => {}), this._processExited, delay(500)]);
      await Promise.race([this._processExited, delay(1500)]);
      closedItself = child.exitCode === 0;
    }
    this.process = null;
    this.ws?.close(); this.ws = null; this.isAttached = false; this._rejectPending('BROWSER_SESSION_CLOSED');
    if (child && child.exitCode === null && child.signalCode === null) {
      // On Windows, TerminateProcess stops only chrome.exe itself. End its whole tree
      // while it is still alive, so the PID cannot yet belong to an unrelated process.
      if (process.platform === 'win32' && child.pid) {
        spawnSync(join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe'), ['/PID', String(child.pid), '/T', '/F'],
          { stdio: 'ignore', windowsHide: true, timeout: 5000 });
      } else {
        child.kill();
      }
      await Promise.race([this._processExited, delay(3000)]);
      if (child.exitCode === null && child.signalCode === null) {
        child.kill('SIGKILL');
        await Promise.race([this._processExited, delay(2000)]);
      }
    }
    if (child && child.exitCode === null && child.signalCode === null) { this.process = child; throw new Error('BROWSER_PROCESS_STOP_FAILED'); }
    if (this.userDataDir) {
      const owned = this.userDataDir;
      if (dirname(owned) !== realpathSync(tmpdir()) || !owned.includes('afyx-browser-session-') || lstatSync(owned, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error('BROWSER_PROFILE_OWNERSHIP_FAILED');
      if (!await removeProfile(owned, closedItself ? 0 : 300)) throw new Error('BROWSER_PROFILE_REMOVE_FAILED');
      this.userDataDir = null;
    }
    this.pages.clear(); this.selectedPage = null;
    this._snapshotHistory = undefined;
    return { closed: true, processExited: true, profileRemoved: this.userDataDir === null };
  }
  async close() { return this._close(); }
}

// =============================================================================
// Standalone CLI Runner
// =============================================================================

async function runCli() {
  const args = process.argv.slice(2);

  if (args.includes('--help') || args.includes('-h')) {
    console.log(`
AFYX Browser DevTools — Native Browser Engineering & Diagnostics

Usage:
  node scripts/afyx-browser-devtools.mjs [options]

Commands & Options:
  --detect             Detect available Chrome/Chromium installation on host
  --inspect <url>      Launch isolated session, navigate, and print diagnostics
  --screenshot <url>   Capture screenshot of target URL to output file
  --out <file>         Destination file path for screenshot
  --allow-origin <url> Explicit trusted HTTP(S) origin (repeatable); other origins denied
  --session-timeout-ms <ms> Session lifetime budget in ms (300000..1800000, default: 300000)
  --headless           Run in headless mode (default: true)
  --no-headless        Run with visible browser window
  --version            Display version information
`);
    process.exit(0);
  }

  if (args.includes('--detect')) {
    const found = findChromeBinary();
    if (found) {
      console.log(`[DETECT] Compatible browser binary: ${found}`);
      process.exit(0);
    } else {
      console.error('[DETECT] No compatible Chrome/Chromium executable detected on host.');
      process.exit(1);
    }
  }

  const inspectIdx = args.indexOf('--inspect');
  const allowedOrigins = args.flatMap((value, index) => value === '--allow-origin' ? [args[index + 1]] : []);
  // The CLI exposes only the documented operator range; the API also accepts short test budgets.
  const timeoutIdx = args.indexOf('--session-timeout-ms');
  let sessionTimeoutMs;
  if (timeoutIdx !== -1) {
    sessionTimeoutMs = Number(args[timeoutIdx + 1]);
    if (!Number.isSafeInteger(sessionTimeoutMs) || sessionTimeoutMs < 300000 || sessionTimeoutMs > 1800000) {
      console.error('--session-timeout-ms must be an integer from 300000 through 1800000');
      process.exit(2);
    }
  }
  if (inspectIdx !== -1 && args[inspectIdx + 1]) {
    const targetUrl = args[inspectIdx + 1];
    const session = new AfyxBrowserSession({ headless: !args.includes('--no-headless'), allowedOrigins, sessionTimeoutMs });
    try {
      console.log(`Launching isolated AFYX browser session...`);
      const info = await session.launch();
      console.log(`Connected to ${info.browser} over a private CDP pipe`);
      console.log(`Navigating to ${targetUrl}...`);
      await session.navigate(targetUrl);
      const inspection = await session.inspectPage();
      console.log('\n--- Page Inspection ---');
      console.log(`URL:   ${inspection.url}`);
      console.log(`Title: ${inspection.title}`);
      console.log(`DOM:   ${JSON.stringify(inspection.summary)}`);
      console.log(`\nConsole logs captured: ${session.getConsoleMessages().length}`);
      console.log(`Network requests captured: ${session.getNetworkRequests().length}`);
      await session.close();
      console.log('Session closed cleanly.');
    } catch (err) {
      await session.close();
      console.error(`Browser inspection failed: ${err.message}`);
      process.exit(1);
    }
    process.exit(0);
  }

  const screenIdx = args.indexOf('--screenshot');
  if (screenIdx !== -1 && args[screenIdx + 1]) {
    const targetUrl = args[screenIdx + 1];
    const outIdx = args.indexOf('--out');
    const outFile = outIdx !== -1 && args[outIdx + 1] ? args[outIdx + 1] : 'screenshot.png';

    const session = new AfyxBrowserSession({ headless: true, allowedOrigins, sessionTimeoutMs });
    try {
      await session.launch();
      await session.navigate(targetUrl);
      const b64 = await session.takeScreenshot();
      writeFileSync(outFile, Buffer.from(b64, 'base64'), { flag: 'wx', mode: 0o600 });
      console.log(`Screenshot saved to ${outFile}`);
      await session.close();
    } catch (err) {
      await session.close();
      console.error(`Screenshot failed: ${err.message}`);
      process.exit(1);
    }
    process.exit(0);
  }

  console.log('AFYX Browser DevTools engine ready. Run with --help for available options.');
}

if (process.argv[1] && process.argv[1].endsWith('afyx-browser-devtools.mjs')) {
  runCli().catch((err) => {
    console.error(`Fatal: ${err.message}`);
    process.exit(1);
  });
}
