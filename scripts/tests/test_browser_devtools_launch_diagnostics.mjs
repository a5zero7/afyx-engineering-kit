import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { AfyxBrowserSession, FIRST_REPLY_TIMEOUT_MS, classifyLaunchFailure, findChromeBinary, sanitizeLaunchStderr } from '../afyx-browser-devtools.mjs';

const KEYS = ['contract', 'outcome', 'classification', 'phase', 'executable', 'pid', 'spawnErrorCode', 'exitCode', 'signal',
  'processAlive', 'firstReplyTimeoutMs', 'firstReplyMs', 'readyMs', 'elapsedMs', 'browser', 'stderrTail'];

async function failedLaunch(session) {
  const error = await session.launch().then(() => null, (failure) => failure);
  assert.ok(error, 'launch must fail');
  assert.deepEqual(Object.keys(error.launchDiagnostics), KEYS);
  assert.equal(session.process, null, 'the owned process is released');
  return error;
}

function assertNoLocalPaths(diagnostics, profile) {
  const text = JSON.stringify(diagnostics);
  for (const path of [homedir(), profile].filter(Boolean)) {
    assert.equal(text.includes(path) || text.includes(path.replaceAll('\\', '/')) || text.includes(JSON.stringify(path).slice(1, -1)), false, 'no local path');
  }
}

test('launch failures are classified from the error and the owned process', () => {
  const cases = [
    [new Error('BROWSER_PROCESS_ERROR'), { spawnErrorCode: 'ENOENT' }, 'EXECUTABLE_UNAVAILABLE'],
    [new Error('BROWSER_PROCESS_ERROR'), { spawnErrorCode: 'EACCES' }, 'EXECUTABLE_UNAVAILABLE'],
    [new Error('BROWSER_PROCESS_ERROR'), { spawnErrorCode: 'EAGAIN' }, 'SPAWN_FAILED'],
    [new Error('BROWSER_PROCESS_EXITED'), { exitCode: 9, signal: null, phase: 'first-reply' }, 'EXITED_DURING_STARTUP'],
    [new Error('BROWSER_PROCESS_EXITED'), { exitCode: null, signal: 'SIGKILL', phase: 'first-reply' }, 'EXITED_DURING_STARTUP'],
    [new Error('BROWSER_CDP_TIMEOUT:Browser.getVersion'), { exitCode: null, signal: null, phase: 'first-reply' }, 'STARTUP_TIMEOUT'],
    [new Error('BROWSER_CDP_TIMEOUT:Target.getTargets'), { exitCode: null, signal: null, phase: 'session-setup' }, 'SETUP_TIMEOUT'],
    [new Error('BROWSER_LAUNCH_FAILED'), { exitCode: null, signal: null, phase: 'spawn' }, 'SPAWN_FAILED'],
    [new Error('BROWSER_CDP_DISCONNECTED'), { exitCode: null, signal: null, phase: 'session-setup' }, 'CDP_DISCONNECTED'],
    [new Error('unexpected'), { exitCode: null, signal: null, phase: 'session-setup' }, 'SETUP_FAILED'],
  ];
  for (const [error, diagnostics, expected] of cases) assert.equal(classifyLaunchFailure(error, diagnostics), expected, `${error.message} ${JSON.stringify(diagnostics)}`);
  assert.equal(FIRST_REPLY_TIMEOUT_MS, 25000, 'the startup budget is unchanged');
});

test('stderr is bounded and keeps no local path, credential, or URL query', () => {
  const profile = join(tmpdir(), 'afyx-browser-session-abc');
  const raw = [
    `[123:ERROR] Failed to open ${profile}${'\\'}Default${'\\'}Cookies`,
    `[124:ERROR] Failed to open ${profile.replaceAll('\\', '/')}/Default/Cookies`,
    `home ${homedir()} token=supersecretvalue1234 Authorization: Bearer abcdefghijklmnop`,
    'fetch https://user:pass@example.test/path?session=abc123#frag failed',
    'ghp_ABCDEFGHIJKLMNOPQRSTUV0123 \u0007bell',
  ].join('\n');
  const clean = sanitizeLaunchStderr(raw, [[profile, '<profile>'], [homedir(), '<home>']]);
  for (const leaked of [profile, profile.replaceAll('\\', '/'), homedir(), 'supersecretvalue1234', 'abcdefghijklmnop', 'session=abc123', 'user:pass', 'ghp_ABCDEFGHIJKLMNOPQRSTUV0123', '\u0007']) {
    assert.equal(clean.includes(leaked), false, `leaked ${JSON.stringify(leaked)}`);
  }
  assert.match(clean, /<profile>/);
  assert.match(clean, /<home>/);
  assert.match(clean, /https:\/\/example\.test\/path/);
  assert.ok(sanitizeLaunchStderr('x'.repeat(10_000)).length <= 2048);
});

test('a Windows profile path is removed in any letter case and with mixed separators', { skip: process.platform !== 'win32' }, () => {
  const profile = 'C:\\Users\\Runner\\AppData\\Local\\Temp\\afyx-browser-session-xyz';
  const raw = [
    `open ${profile.toUpperCase()}\\Default\\Cookies`,
    `open ${profile.toLowerCase().replaceAll('\\', '/')}/Default`,
    'open c:/users\\RUNNER/appdata\\local/temp\\AFYX-browser-session-xyz\\Local State',
    `keep ${profile}2\\other`,
  ].join('\n');
  const clean = sanitizeLaunchStderr(raw, [[profile, '<profile>']]);
  assert.equal(/afyx-browser-session-xyz(?!2)/i.test(clean), false, clean);
  assert.equal(clean.match(/<profile>/g)?.length, 3, clean);
  assert.match(clean, /afyx-browser-session-xyz2/i, 'a longer sibling name is not a match');
});

test('a profile path is also removed as the file system resolves it', (t) => {
  const real = mkdtempSync(join(tmpdir(), 'afyx-sanitize-real-'));
  const link = `${real}-link`;
  try {
    try { symlinkSync(real, link, 'junction'); } catch (error) { t.skip(`no link: ${error.code}`); return; }
    const resolved = realpathSync.native(link);
    const raw = `open ${resolved}/Default and ${link}/Default and ${resolved.replaceAll('\\', '/')}/x`;
    const clean = sanitizeLaunchStderr(raw, [[link, '<profile>']]);
    assert.equal(clean.includes(resolved), false, clean);
    assert.equal(clean.includes(resolved.replaceAll('\\', '/')), false, clean);
    assert.equal(clean.match(/<profile>/g)?.length, 3, clean);
  } finally {
    rmSync(link, { force: true, recursive: false });
    rmSync(real, { recursive: true, force: true });
  }
});

test('a missing executable is reported as EXECUTABLE_UNAVAILABLE', async () => {
  const session = new AfyxBrowserSession({ chromePath: join(tmpdir(), 'afyx-no-such-browser', process.platform === 'win32' ? 'chrome.exe' : 'chrome') });
  const error = await failedLaunch(session);
  const diagnostics = error.launchDiagnostics;
  assert.equal(diagnostics.outcome, 'FAILED');
  assert.equal(diagnostics.classification, 'EXECUTABLE_UNAVAILABLE');
  assert.equal(diagnostics.spawnErrorCode, 'ENOENT');
  assert.equal(diagnostics.executable, process.platform === 'win32' ? 'chrome.exe' : 'chrome');
  assert.equal(diagnostics.firstReplyMs, null);
  assertNoLocalPaths(diagnostics);
});

test('a process that exits during startup is reported with its exit code and sanitized stderr', async () => {
  // Node rejects Chromium's flags and exits at once, which stands in for a browser that dies on startup.
  const session = new AfyxBrowserSession({ chromePath: process.execPath });
  const error = await failedLaunch(session);
  const diagnostics = error.launchDiagnostics;
  assert.equal(diagnostics.classification, 'EXITED_DURING_STARTUP');
  assert.equal(typeof diagnostics.pid, 'number');
  assert.notEqual(diagnostics.exitCode, 0);
  assert.equal(diagnostics.processAlive, false);
  assert.match(diagnostics.stderrTail, /remote-debugging-pipe/);
  assert.ok(diagnostics.elapsedMs >= 0 && diagnostics.elapsedMs < FIRST_REPLY_TIMEOUT_MS);
  assertNoLocalPaths(diagnostics);
});

test('a live browser that does not answer the first command is a STARTUP_TIMEOUT', async (t) => {
  const browser = findChromeBinary();
  if (!browser) { t.skip('NOT_TESTED: Chromium browser unavailable'); return; }
  const session = new AfyxBrowserSession({ chromePath: browser });
  const send = session.send.bind(session);
  // Stand in for the 25 s timer: the browser is running, only its first reply never arrives.
  session.send = (method, ...rest) => method === 'Browser.getVersion'
    ? new Promise((_, reject) => setTimeout(() => reject(new Error('BROWSER_CDP_TIMEOUT:Browser.getVersion')), 50))
    : send(method, ...rest);
  const error = await failedLaunch(session);
  const diagnostics = error.launchDiagnostics;
  assert.equal(error.message, 'BROWSER_CDP_TIMEOUT:Browser.getVersion', 'the error itself is unchanged');
  assert.equal(diagnostics.classification, 'STARTUP_TIMEOUT');
  assert.equal(diagnostics.phase, 'first-reply');
  assert.equal(diagnostics.processAlive, true);
  assert.equal(diagnostics.exitCode, null);
  assert.equal(diagnostics.firstReplyTimeoutMs, 25000);
  assert.equal(typeof diagnostics.pid, 'number');
  assertNoLocalPaths(diagnostics);
});

test('a successful launch records its timeline and returns the same result as before', async (t) => {
  const browser = findChromeBinary();
  if (!browser) { t.skip('NOT_TESTED: Chromium browser unavailable'); return; }
  const session = new AfyxBrowserSession({ chromePath: browser });
  t.after(() => session.close());
  const result = await session.launch();
  assert.deepEqual(Object.keys(result), ['transport', 'browser', 'protocolVersion', 'pageId', 'profile', 'budget']);
  const diagnostics = session.launchDiagnostics;
  assert.deepEqual(Object.keys(diagnostics), KEYS);
  assert.equal(diagnostics.outcome, 'READY');
  assert.equal(diagnostics.classification, 'READY');
  assert.equal(diagnostics.browser, result.browser);
  assert.ok(diagnostics.firstReplyMs > 0 && diagnostics.firstReplyMs <= diagnostics.readyMs);
  assert.equal(diagnostics.stderrTail, '', 'stderr is not retained after a successful launch');
  assert.equal(session.process.spawnargs.includes('--disable-features=MacAppCodeSignClone'), process.platform === 'darwin');
  assertNoLocalPaths(diagnostics, session.userDataDir);
});

test('an owned browser on macOS makes no copy of its app bundle', { skip: process.platform !== 'darwin', timeout: 60_000 }, async (t) => {
  const browser = findChromeBinary();
  if (!browser) { t.skip('NOT_TESTED: Chromium browser unavailable'); return; }
  // Chrome puts the copies beside the temporary folder: /private/var/folders/<id>/X/com.google.Chrome.code_sign_clone/.
  const root = join(realpathSync(tmpdir()), '..', 'X');
  const copies = () => (existsSync(root) ? readdirSync(root) : []).filter((name) => name.endsWith('.code_sign_clone'))
    .flatMap((name) => readdirSync(join(root, name)).map((copy) => `${name}/${copy}`));
  const before = copies();
  const session = new AfyxBrowserSession({ chromePath: browser });
  t.after(() => session.close());
  await session.launch();
  await new Promise((done) => setTimeout(done, 1500)); // Chrome makes the copy in the background after it starts.
  assert.deepEqual(copies().filter((copy) => !before.includes(copy)), []);
});
