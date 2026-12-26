// Windows refuses to rename a folder while a file in it is open. Another program, such as a virus scanner, may open new files
// for a moment: 13 of 960 installations of the host bridge failed on one busy machine.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { installHostBridge, renameFolder as renameForBridge, verifyHostBridge } from '../afyx-host-bridge-lifecycle.mjs';
import { applySkillInstall, packageSkill, previewSkillInstall, renameFolder as renameForSkills } from '../afyx-skill-engineering.mjs';

const SCRIPTS = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const windows = { skip: process.platform === 'win32' ? false : 'only Windows refuses this rename', timeout: 60000 };

/** A disposable folder, and other programs working in it. They end before the folder is removed. */
function lab(t) {
  const root = mkdtempSync(join(realpathSync.native(tmpdir()), 'afyx-folder-move-')), others = [];
  t.after(async () => {
    for (const child of others) if (child.exitCode === null) { const closed = once(child, 'close'); child.kill(); await closed; }
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });
  return { root, other: async (code, ...args) => {
    const child = spawn(process.execPath, ['-e', `const fs = require('fs'), path = require('path'), args = process.argv.slice(1), ready = () => process.stdout.write('ready'); ${code}`, ...args], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    others.push(child);
    await once(child.stdout, 'data');
  } };
}

/** Opens `first` in the folder with this prefix as soon as it exists, and closes it 200 ms after `last` was written. */
const SCANNER = `
  const [parent, prefix, first, last] = args, until = Date.now() + 30000; let dir, file;
  ready();
  while (file === undefined && Date.now() < until) try {
    dir = fs.readdirSync(parent).find((name) => name.startsWith(prefix));
    if (dir) file = fs.openSync(path.join(parent, dir, first), 'r');
  } catch {}
  while (Date.now() < until && !fs.existsSync(path.join(parent, dir, last))) {}
  setTimeout(() => fs.closeSync(file), 200);`;

for (const [user, renameFolder] of [['host bridge', renameForBridge], ['skills', renameForSkills]]) {
  test(`${user}: a folder moves once the other program has closed the file`, windows, async (t) => {
    const { root, other } = lab(t), from = join(root, 'stage'), to = join(root, 'current');
    mkdirSync(from);
    writeFileSync(join(from, 'a.txt'), 'a');
    await other("const file = fs.openSync(args[0], 'r'); ready(); setTimeout(() => fs.closeSync(file), 400);", join(from, 'a.txt'));
    assert.throws(() => renameSync(from, to), { code: 'EPERM' }, 'the premise: a plain rename is refused');
    renameFolder(from, to);
    assert.deepEqual([existsSync(from), readdirSync(to)], [false, ['a.txt']]);
  });

  test(`${user}: a folder that stays in use is reported, and nothing is moved`, windows, async (t) => {
    const { root, other } = lab(t), from = join(root, 'stage'), to = join(root, 'current');
    mkdirSync(from);
    writeFileSync(join(from, 'a.txt'), 'a');
    await other("fs.openSync(args[0], 'r'); ready(); setInterval(() => {}, 1000);", join(from, 'a.txt'));
    assert.throws(() => renameFolder(from, to), { code: 'EPERM' });
    assert.deepEqual([existsSync(to), readdirSync(from)], [false, ['a.txt']]);
  });

  test(`${user}: any other error is reported at once`, () => {
    const started = performance.now(), missing = join(tmpdir(), 'afyx-no-such-folder');
    assert.throws(() => renameFolder(join(missing, 'a'), join(missing, 'b')), { code: 'ENOENT' });
    assert.ok(performance.now() - started < 500);
  });
}

test('the host bridge installs while its new files are being scanned', windows, async (t) => {
  const { root, other } = lab(t), runtimeRoot = join(root, 'host-bridge');
  mkdirSync(runtimeRoot);
  await other(SCANNER, runtimeRoot, '.stage-', 'afyx-host-bridge.mjs', 'afyx-ui-assurance.mjs');
  assert.equal(installHostBridge({ sourceRoot: SCRIPTS, runtimeRoot, sourceRevision: 'test' }).status, 'READY');
  assert.deepEqual(readdirSync(runtimeRoot).sort(), ['current', 'integrity.json', 'metadata.json']);
});

test('the previous host bridge comes back when the new one can neither be moved nor removed', windows, async (t) => {
  const { root, other } = lab(t), runtimeRoot = join(root, 'host-bridge');
  installHostBridge({ sourceRoot: SCRIPTS, runtimeRoot, sourceRevision: 'before' });
  await other(`
    const until = Date.now() + 30000; let dir;
    ready();
    while (!dir && Date.now() < until) dir = fs.readdirSync(args[0]).find((name) => name.startsWith('.stage-'));
    process.chdir(path.join(args[0], dir)); // a working folder can be neither renamed nor removed
    setInterval(() => {}, 1000);`, runtimeRoot);
  assert.throws(() => installHostBridge({ sourceRoot: SCRIPTS, runtimeRoot, sourceRevision: 'after' }));
  assert.equal(readdirSync(runtimeRoot).filter((name) => name.startsWith('.stage-')).length, 1, 'the premise: the folder in use is still there');
  const { status, sourceRevision } = verifyHostBridge(runtimeRoot);
  assert.deepEqual([status, sourceRevision], ['READY', 'before']);
});

test('a skill installs while its new files are being scanned', windows, async (t) => {
  const { root, other } = lab(t), skillsRoot = join(root, 'skills'), source = join(root, 'source', 'afyx-test-skill');
  mkdirSync(skillsRoot);
  mkdirSync(join(source, 'references'), { recursive: true });
  writeFileSync(join(source, 'SKILL.md'), '---\nname: afyx-test-skill\ndescription: Test skill\n---\n# Test\n');
  for (let i = 0; i < 40; i++) writeFileSync(join(source, 'references', `r${i}.md`), `# ${i}\n`);
  const bytes = packageSkill(source), preview = previewSkillInstall(bytes, { provider: 'codex', scope: 'workspace', skillsRoot });
  await other(SCANNER, skillsRoot, '.afyx-test-skill.afyx-stage', 'SKILL.md', '.afyx-skill-ownership.json');
  assert.equal(applySkillInstall(bytes, preview, { authorize: () => true }).status, 'VERIFIED');
  assert.deepEqual(readdirSync(skillsRoot), ['afyx-test-skill']);
});
