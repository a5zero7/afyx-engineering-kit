import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { PACKAGE_ROOT, subprocessEnvironment } from '../afyx-npm-installer.mjs';

const MODULE = join(PACKAGE_ROOT, 'scripts/lib/AfyxSkillLifecycle.psm1');
// The first start of each shell in a fresh CI job (runtime, JIT, module import)
// took 12-20 s while every later probe took about 1 s, so one cold start hit
// the 20 s probe cap (Installer UX, 8d48739). Each shell is started once,
// importing the same module, under its own cap; the probes keep 20 s, so a
// probe that hangs still fails.
const warmed = new Set();
const warmUp = (t, shell) => {
  if (warmed.has(shell)) return;
  const started = performance.now();
  const result = spawnSync(shell, ['-NoProfile', '-Command', `Import-Module '${MODULE.replace(/'/g, "''")}' -Force -DisableNameChecking`], {
    encoding: 'utf8', timeout: 120_000, windowsHide: true, env: subprocessEnvironment(shell),
  });
  t.diagnostic(JSON.stringify({ shell, warmUpMs: Math.round(performance.now() - started), status: result.status, error: result.error?.code }));
  assert.ifError(result.error);
  assert.equal(result.status, 0, `${shell} warm-up: ${result.stderr}`);
  warmed.add(shell);
};

for (const format of ['canonical', 'legacy-nls']) {
  test(`PS5.1/7 ${format} ownership stays valid without rewriting markers; changed files still fail`,
    { skip: process.platform !== 'win32', timeout: 300_000 }, (t) => {
      const root = mkdtempSync(join(realpathSync(tmpdir()), 'afyx-skill-digest-parity-'));
      t.after(() => rmSync(root, { recursive: true, force: true }));
      const skill = join(root, 'skill'); mkdirSync(join(skill, 'references'), { recursive: true });
      const unmarked = join(root, 'legacy'); mkdirSync(join(unmarked, 'references'), { recursive: true });
      const paths = ['references/data-engineer.md', 'references/database-administrator.md', 'SKILL.md'];
      for (const path of paths) {
        writeFileSync(join(skill, path), `AFYX owned fixture: ${path}\n`);
        writeFileSync(join(unmarked, path), readFileSync(join(skill, path)));
      }
      const hash = (data) => createHash('sha256').update(data).digest('hex');
      const digest = (order) => hash(order.map((path) => `${hash(readFileSync(join(skill, path))).toUpperCase()}  ./${path}`).join('\n') + '\n');
      const canonical = digest(paths), legacy = digest([paths[1], paths[0], paths[2]]);
      assert.notEqual(canonical, legacy);
      const marker = join(skill, '.afyx-install.json');
      const originalMarker = Buffer.from(JSON.stringify({ schema: 1, product: 'Afyx Codex Engineering Kit',
        component: 'afyx-engineering-expert', owner: 'afyx', version: '1.0.0',
        content_sha256: format === 'canonical' ? canonical : legacy }) + '\r\n');
      writeFileSync(marker, originalMarker);
      const probe = join(root, 'probe.ps1');
      writeFileSync(probe, `param([string]$Module,[string]$Skill,[string]$Unmarked)\n$ErrorActionPreference='Stop'\nImport-Module $Module -Force -DisableNameChecking\n` +
        `$marker=Get-Content (Join-Path $Skill '.afyx-install.json') -Raw | ConvertFrom-Json\n` +
        `[ordered]@{canonical=(Get-AfyxSkillDigest -Directory $Skill);legacy=(Get-AfyxSkillDigest -Directory $Skill -LegacyNls);ownership=(Get-AfyxSkillOwnership -Target $Skill -Component afyx-engineering-expert -ExpectedOwner afyx);provenance=(Get-AfyxLegacySkillProvenance -Target $Unmarked -Component afyx-engineering-expert -Owner afyx -LegacyContentSha256 $marker.content_sha256)}|ConvertTo-Json -Compress\n`);
      const inspect = (expected) => {
        for (const shell of ['powershell.exe', 'pwsh.exe']) {
          warmUp(t, shell);
          const started = performance.now();
          const result = spawnSync(shell, ['-NoProfile', '-File', probe, '-Module', MODULE, '-Skill', skill, '-Unmarked', unmarked], {
            encoding: 'utf8', timeout: 20_000, windowsHide: true, env: subprocessEnvironment(shell),
          });
          t.diagnostic(JSON.stringify({ shell, format, expected, elapsedMs: Math.round(performance.now() - started),
            status: result.status, signal: result.signal, error: result.error?.code }));
          assert.ifError(result.error);
          assert.equal(result.status, 0, `${shell}: ${result.stdout}\n${result.stderr}`);
          const actual = JSON.parse(result.stdout);
          assert.equal(actual.ownership, expected, `${shell}: ${JSON.stringify(actual)}`);
          if (expected === 'AFYX_OWNED_UNMODIFIED') {
            assert.equal(actual.canonical, canonical);
            assert.equal(actual.legacy, legacy);
            assert.equal(actual.provenance, 'MATCH');
          } else {
            assert.notEqual(actual.provenance, 'MATCH');
          }
          assert.deepEqual(readFileSync(marker), originalMarker);
        }
      };
      inspect('AFYX_OWNED_UNMODIFIED');
      const changed = Buffer.from(readFileSync(join(skill, paths[0]), 'utf8') + 'User modification must survive.\n');
      writeFileSync(join(skill, paths[0]), changed);
      writeFileSync(join(unmarked, paths[0]), changed);
      inspect('AFYX_OWNED_MODIFIED');
      assert.deepEqual(readFileSync(join(skill, paths[0])), changed);
    });
}
