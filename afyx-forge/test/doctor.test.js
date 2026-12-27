import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { runDoctor } from '../src/doctor.js';

describe('Afyx Forge Core — Doctor Diagnostic', () => {
  it('returns valid diagnostic structure with governance gate', () => {
    const doc = runDoctor();
    assert.equal(doc.forgeCoreVersion, '1.0.0');
    assert.ok(doc.runtime.nodeVersion.startsWith('v'));
    assert.ok(doc.runtime.platform);
    assert.ok(typeof doc.agentSurfaces === 'object');
    assert.ok(typeof doc.afyxComponents === 'object');
    assert.ok(typeof doc.skills === 'object');

    // Governance gate verification
    assert.equal(doc.governance.gate, 'A8_FORMAL_CAMPAIGN');
    assert.ok(doc.governance.status.includes('EVALUATION_GATED'));
    assert.equal(doc.governance.localDecision, 'GO_OWNER_APPROVED_LOCAL_SCOPE');
    assert.equal(doc.governance.formalCampaign, 'WAIVED_BY_OWNER_NOT_RUN');
    assert.equal(doc.governance.autonomousExecutionAllowed, false);
    assert.equal(doc.governance.uncontrolledModelCost, false);
    assert.equal(doc.governance.runtimeMode, 'ASSISTIVE_GUIDANCE_ONLY');
  });
});


it('finds known executables in paths with spaces and shell metacharacters without running them', (t) => {
  const fixture = mkdtempSync(join(tmpdir(), 'afyx forge & probe-'));
  t.after(() => rmSync(fixture, { recursive: true, force: true }));
  const win = process.platform === 'win32';
  writeFileSync(join(fixture, win ? 'codex.cmd' : 'codex'), 'unexecuted fixture', { mode: 0o755 });
  const doctor = new URL('../src/doctor.js', import.meta.url).href;
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toLowerCase() !== 'path'));
  const locatorPath = win ? '' : delimiter + '/usr/bin' + delimiter + '/bin';
  const result = spawnSync(process.execPath, ['--input-type=module', '-e',
    'const { runDoctor } = await import(process.argv[1]); console.log(JSON.stringify(runDoctor().agentSurfaces));',
    doctor], { cwd: fixture, env: { ...env, HOME: fixture, USERPROFILE: fixture, PATH: fixture + locatorPath }, encoding: 'utf8', timeout: 15000 });
  assert.equal(result.status, 0, result.stderr);
  const surfaces = JSON.parse(result.stdout);
  assert.equal(surfaces.codex, 'DETECTED');
  assert.equal(surfaces.claude, 'UNAVAILABLE');
});

it('reports skills under the names and folders that the installers use', (t) => {
  const fixture = mkdtempSync(join(tmpdir(), 'afyx-forge-skills-'));
  t.after(() => rmSync(fixture, { recursive: true, force: true }));
  const doctor = new URL('../src/doctor.js', import.meta.url).href;
  const inspect = (home, claudeHome = '') => {
    const result = spawnSync(process.execPath, ['--input-type=module', '-e',
      'const { runDoctor } = await import(process.argv[1]); console.log(JSON.stringify(runDoctor().skills));',
      doctor], { env: { ...process.env, HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: claudeHome }, encoding: 'utf8', timeout: 15000 });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  const report = (state) => ({ efficientCoding: state, odooEngineering: state, engineeringExpert: state });
  const install = (folder, names) => names.forEach((name) => mkdirSync(join(folder, name), { recursive: true }));

  const shipped = ['afyx-efficient-coding', 'afyx-odoo-engineering', 'afyx-engineering-expert'];
  // The installers copy these folders by name, so a rename under skills/ has to reach the doctor too.
  for (const name of shipped) assert.ok(existsSync(new URL(`../../skills/${name}/SKILL.md`, import.meta.url)), name);

  const empty = join(fixture, 'empty');
  assert.deepEqual(inspect(empty), report('NOT_FOUND'));
  for (const folder of ['.agents/skills', '.gemini/config/skills', '.claude/skills']) {
    const home = mkdtempSync(join(fixture, 'home-'));
    install(join(home, folder), shipped);
    assert.deepEqual(inspect(home), report('INSTALLED'), folder);
  }
  const claudeHome = join(fixture, 'claude-config');
  install(join(claudeHome, 'skills'), shipped);
  assert.deepEqual(inspect(empty, claudeHome), report('INSTALLED'), 'CLAUDE_CONFIG_DIR');

  // Kits up to 0.1.0-alpha.8 installed two of the three without the afyx- prefix.
  const old = join(fixture, 'old');
  install(join(old, '.agents', 'skills'), ['efficient-coding', 'odoo-engineering']);
  assert.deepEqual(inspect(old), { ...report('INSTALLED'), engineeringExpert: 'NOT_FOUND' });
});
