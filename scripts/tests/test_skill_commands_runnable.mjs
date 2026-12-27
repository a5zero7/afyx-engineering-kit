// Skills tell agents which commands to run. The installer puts neither Context nor Forge on PATH and copies no
// scripts/ folder, so every command is run here exactly as written, in a home that holds only the installed runtimes.
import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { installHostBridge } from '../afyx-host-bridge-lifecycle.mjs';

const REPO = resolve(import.meta.dirname, '..', '..');
const SKILLS = join(REPO, 'skills');
const WINDOWS = process.platform === 'win32';
const BASH = WINDOWS ? join(process.env.ProgramFiles || 'C:/Program Files', 'Git', 'bin', 'bash.exe') : 'bash';
const text = (file) => readFileSync(join(SKILLS, file), 'utf8').replaceAll('\r\n', '\n');

const root = mkdtempSync(join(tmpdir(), 'afyx-skill-commands-'));
const home = join(root, 'home with space');
const project = join(root, 'project');
const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^AFYX_/i.test(name)));
Object.assign(env, { HOME: home, USERPROFILE: home });

function command(file, args, options = {}) {
  const result = spawnSync(file, args, { cwd: project, env, encoding: 'utf8', windowsHide: true, timeout: 60_000, ...options });
  assert.equal(result.status, 0, `${args.at(-1)}\n${result.error ?? ''}${result.stderr}${result.stdout}`);
  return result.stdout;
}
const bash = (line, options) => command(BASH, ['-c', line], options);
const powershell = (line) => command('powershell', ['-NoProfile', '-NonInteractive', '-Command', `${line}; exit $LASTEXITCODE`]);

test.before(() => {
  mkdirSync(project, { recursive: true });
  const revision = '0'.repeat(40), context = join(home, '.afyx', 'context');
  command(process.execPath, [join(REPO, 'scripts', 'afyx-forge-artifact.mjs'), '--source-root', join(REPO, 'afyx-forge'), '--stage-dir', join(home, '.afyx', 'forge'), '--revision', revision]);
  command(process.execPath, [join(REPO, 'scripts', 'afyx-context-artifact.mjs'), 'prepare', '--source', join(REPO, 'afyx-context'), '--target', join(context, 'current'),
    '--metadata', join(context, 'metadata.json'), '--manifest', join(context, 'integrity.sha256'), '--revision', revision]);
  installHostBridge({ sourceRoot: join(REPO, 'scripts'), runtimeRoot: join(home, '.afyx', 'host-bridge'), sourceRevision: revision });
});
test.after(() => rmSync(root, { recursive: true, force: true }));

/** Commands in a skill that need the AFYX source tree, or a program on PATH that the installer does not put there. */
function unrunnable(content) {
  const FENCE = /^[ \t]*(```|~~~)[^\n]*\n([\s\S]*?)^[ \t]*\1/gm;
  const fenced = [...content.matchAll(FENCE)].flatMap((block) => block[2].split('\n'));
  const inline = [...content.replaceAll(FENCE, '').matchAll(/`([^`\n]+)`/g)].map((span) => span[1]);
  const bare = (line) => line.match(/^afyx-(?!graph\b)[a-z]+(?=\s+\S)/)?.[0];
  const clean = (line) => line.replace(/^\s*(?:(?:\$|>|PS[^>]*>)\s+)?/, '');
  // A short form in the text is fine once the same file has said where the program is.
  return [...fenced.map(clean).filter(bare), ...inline.map(clean).filter((line) => bare(line) && !content.includes(`/bin/${bare(line)}"`)),
    ...[...fenced, ...inline].map(clean).filter((line) => /^(?:node|python3?|bash|sh|pwsh|powershell)\s+(?:-\S+\s+)*"?(?:\.[\\/])?scripts[\\/]/.test(line))];
}

test('no skill teaches a command that only works in the AFYX source tree or on PATH', () => {
  const skills = readdirSync(SKILLS, { recursive: true }).filter((name) => name.endsWith('.md'));
  assert.deepEqual(skills.flatMap((file) => unrunnable(text(file)).map((line) => `${file}: ${line}`)), []);
  for (const sample of ['Run `afyx-forge doctor` first.', '```console\n$ afyx-context reduce --state x\n```', '~~~\nafyx-forge plan\n~~~',
    '```console\nnode scripts/afyx-security-auditor.mjs .\n```', '1. Run it:\n   ```powershell\n   node .\\scripts\\afyx-doctor.mjs\n   ```']) {
    assert.equal(unrunnable(sample).length, 1, sample);
  }
});

test('Forge commands of the skill run as written', () => {
  const skill = text('afyx-forge/SKILL.md');
  const lines = skill.match(/```bash\n([\s\S]*?)```/)[1].split('\n').filter((line) => line && !line.startsWith('#'));
  assert.equal(lines.length, 3);
  writeFileSync(join(project, 'task.md'), 'Move the retry policy of the billing worker into its own module without changing behaviour.\n');
  for (const line of lines) assert.notEqual(bash(line).trim(), '', line);
  assert.match(readFileSync(join(project, 'plan.md'), 'utf8'), /^# /m);
  if (WINDOWS) assert.match(powershell(skill.match(/`(& "\$env:USERPROFILE\\[^`]+afyx-forge\.cmd" doctor)`/)[1]), /Forge/);
});

test('the auditor command of the expert review runs as written', () => {
  const workflow = text('afyx-engineering-expert/workflows/review-audit.md');
  const folder = join(project, 'audited');
  mkdirSync(folder);
  writeFileSync(join(folder, 'run.py'), 'import subprocess\nsubprocess.run(command, shell=True)\n');
  const line = workflow.match(/`(node [^`]*afyx-security-auditor\.mjs" <targetDirectory>)`/)[1];
  assert.match(bash(line.replace('<targetDirectory>', 'audited')), /run\.py/);
  if (WINDOWS) assert.match(powershell(workflow.match(/`(node "\$env:USERPROFILE\\[^`]+ <targetDirectory>)`/)[1].replace('<targetDirectory>', 'audited')), /run\.py/);
});

test('the Context example is accepted, stays readable and gives back the exact original', () => {
  const skill = text('afyx-context/SKILL.md');
  const launcher = skill.match(/`("\$\{AFYX_CONTEXT_RUNTIME_ROOT[^`]+)`/)[1];
  const fill = (template, values) => values.reduce((line, value) => line.replace(/<[^>]+>/, value), template).replace('afyx-context', () => launcher);
  const reduce = skill.match(/`(afyx-context reduce [^`]+)`/)[1], get = skill.match(/`(afyx-context get [^`]+)`/)[1];
  const example = JSON.parse(skill.match(/`(\{"budgetChars"[^`]+\})`/)[1]);
  const focus = JSON.parse(`{${skill.match(/`("projection":\{[^`]+\})`/)[1]}}`);
  const state = `'${join(root, 'state')}'`;
  const run = (request) => JSON.parse(bash(fill(reduce, [state, 'owner', 'session', '-']), { input: JSON.stringify(request) }));

  assert.match(run(example).renderedContext, /<exact output>/);

  const content = Array.from({ length: 900 }, (_, i) => `2026-12-01T10:${String(i % 60).padStart(2, '0')}:00 INFO request ${i} on worker-${i % 45}`).join('\n');
  const [segment] = example.segments;
  const result = run({ ...example, ...focus, segments: [{ ...segment, content }] });
  assert.ok(result.renderedContext.length <= example.budgetChars);
  assert.match(result.renderedContext, /request 862 on worker-7/);
  const original = bash(fill(get, [state, 'owner', 'session', result.items[0].reference]));
  assert.equal(original, content);

  if (WINDOWS) {
    const file = join(project, 'request.json');
    writeFileSync(file, JSON.stringify(example));
    const program = skill.match(/`(& "\$env:USERPROFILE\\[^`]+afyx-context\.cmd")`/)[1];
    assert.match(powershell(fill(reduce, [state, 'owner', 'session', `'${file}'`]).replace(launcher, () => program)), /exact output/);
  }
});

// Skills, documents, the installer and the hosts start these programs by path, and that path may lead through a link: a
// linked home folder, /var on macOS, a junction on Windows. Node resolves the link in import.meta.url but not in argv[1],
// so a program that compares the two as they are does nothing and still reports success.
// Program: [part of its answer, ...arguments]. None of these calls changes anything.
const ANSWERS = {
  'scripts/afyx-desktop-skills.mjs': ['Claude Desktop skills:'],
  'scripts/afyx-global-routing.mjs': ['UNSUPPORTED_PROVIDER', '--providers', 'none'],
  'scripts/afyx-graph-artifact.mjs': ['[artifact] usage:'],
  'scripts/afyx-graph-quiescence.mjs': ['GRAPH_RESTART_REQUIRED'],
  'scripts/afyx-host-bridge-lifecycle.mjs': ['NOT_INSTALLED'],
  'scripts/afyx-install-contract.mjs': ['Unknown install contract operation'],
  'scripts/afyx-installer-core.mjs': ['Unknown afyx-installer-core command'],
  'scripts/afyx-lifecycle-probe.mjs': ['Unknown flag: --none', '--none'],
  'scripts/afyx-local-link-ownership.mjs': ['NOT_INSTALLED', REPO, project],
  'scripts/afyx-mcp-integration.mjs': ['MCP_BLOCKED'],
  'scripts/afyx-modular-runtime.mjs': ['AfyxModularRuntimeActivation/v1'],
  'scripts/afyx-native-github.mjs': ['AfyxGitHub/v1', '--repositories', 'owner/repo'],
  'scripts/afyx-provider-backup.mjs': ['Provider backup cleanup', 'prune-owned'],
  'scripts/afyx-provider-integration.mjs': ['UNKNOWN_PROVIDER', '--providers', 'none'],
  'scripts/afyx-provider-inventory.mjs': ['anthropic.claude-code', '--claude-host'],
  'scripts/afyx-runtime-drift.mjs': ['Usage: afyx-runtime-drift.mjs'],
  'scripts/afyx-security-auditor.mjs': ['Usage: node scripts/afyx-security-auditor.mjs', '--help'],
  'scripts/afyx-universal-runtime.mjs': ['--install-root'],
  'scripts/afyx-update-preferences.mjs': ['AFYX_RECEIPT_UNVERIFIED'],
  'scripts/resolve-git-release-artifacts.mjs': ['[artifact-resolver]'],
  'scripts/dogfood_engineering_comparison.mjs': ['Penggunaan: node scripts/dogfood_engineering_comparison.mjs'],
  'scripts/phase8-paired-evidence.mjs': ['Usage: node scripts/phase8-paired-evidence.mjs'],
  'scripts/phase8-session-recorder.mjs': ['Phase 8 capture rejected'],
  'scripts/prepare-interactive-dogfood-session.mjs': ['--graph-archive', '--help'],
  'scripts/verify-upstream-provenance.mjs': ['provenance PASS'],
  'afyx-graph/engine/scripts/deterministic-archive.mjs': ['[archive]'],
  'afyx-graph/engine/scripts/distribution-contract.mjs': ['[distribution] usage:'],
};
// Outside a Git checkout this one would really prepare a package.
if (existsSync(join(REPO, '.git'))) ANSWERS['scripts/prepare-g6-package.mjs'] = ['Packing a Git checkout'];

test('a program started through a linked folder answers instead of doing nothing', () => {
  const link = join(root, 'linked kit');
  const alone = { ...env, PATH: project, NODE_OPTIONS: '--import=data:text/javascript,globalThis.fetch=null' }; // no Git, no host, no network
  symlinkSync(REPO, link, 'junction'); // needs no administrator rights on Windows; other systems ignore the type
  try {
    const silent = [];
    for (const [program, [answer, ...args]] of Object.entries(ANSWERS)) {
      const { status, stdout, stderr } = spawnSync(process.execPath, [join(link, program), ...args], { cwd: project, env: alone, encoding: 'utf8', windowsHide: true, timeout: 60_000 });
      if (!`${stdout}${stderr}`.includes(answer)) silent.push(`${program}: exit ${status}, output ${JSON.stringify(`${stdout}${stderr}`)}`);
    }
    assert.deepEqual(silent, []);
  } finally { unlinkSync(link); } // the link alone, before the folder around it is removed
});
