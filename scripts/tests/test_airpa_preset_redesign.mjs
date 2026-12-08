import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SEVEN_REGISTERED_COMPONENT_IDS, executeAfyxCapabilityRoute } from '../afyx-capability-orchestrator.mjs';

const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));

function runPwsh(command, envExtra = {}) {
  const exe = process.platform === 'win32' ? 'pwsh.exe' : 'pwsh';
  return spawnSync(exe, ['-NoProfile', '-NonInteractive', '-Command', command], {
    cwd: ROOT,
    env: { ...process.env, ...envExtra },
    encoding: 'utf8',
    timeout: 60_000,
  });
}

test('R08: components.json defines canonical 1 / 5 / 8 universal preset contract', () => {
  const reg = JSON.parse(readFileSync(join(ROOT, 'scripts', 'components.json'), 'utf8'));
  const byPreset = (p) => reg.components
    .filter((c) => (c.presets || '').split(';').includes(p))
    .map((c) => c.id);

  assert.deepEqual(byPreset('minimal'), ['afyx-efficient-coding']);
  assert.deepEqual(byPreset('recommended'), [
    'afyx-efficient-coding',
    'afyx-graph',
    'afyx-context',
    'afyx-forge',
    'afyx-usage-intelligence',
  ]);
  assert.deepEqual(byPreset('full'), [
    'afyx-efficient-coding',
    'afyx-odoo-engineering',
    'afyx-engineering-expert',
    'afyx-ui-architect',
    'afyx-graph',
    'afyx-context',
    'afyx-forge',
    'afyx-usage-intelligence',
  ]);
});

test('R08: upgrade from v1.6.0 Recommended preserves previously installed Odoo Engineering as EXTRA without removal', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'afyx-r08-upgrade-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const skills = join(root, 'skills');
  const odooDir = join(skills, 'afyx-odoo-engineering');
  mkdirSync(join(odooDir, 'references'), { recursive: true });
  writeFileSync(join(odooDir, 'SKILL.md'), '---\nname: afyx-odoo-engineering\nmetadata:\n  version: "1.2.0"\n---\n');
  for (const rel of ['common.md', 'version-detection.md', 'reference-schema.md', 'odoo-10.md', 'odoo-11.md', 'odoo-12.md', 'odoo-13.md', 'odoo-14.md', 'odoo-15.md', 'odoo-16.md', 'odoo-17.md', 'odoo-18.md', 'odoo-19.md', 'odoo-20.md']) {
    writeFileSync(join(odooDir, 'references', rel), 'ok\n');
  }

  const ps = [
    `Import-Module '${join(ROOT, 'scripts', 'lib', 'AfyxComponents.psm1')}' -Force`,
    `$ctx = New-AfyxComponentContext -SkillsRoot '${skills}' -GraphRoot '${join(root, 'graph')}' -ContextRoot '${join(root, 'context')}' -ForgeRoot '${join(root, 'forge')}' -CodexHome '${join(root, 'codex')}' -Platform 'linux'`,
    `$plan = Get-AfyxControlPlan -Preset recommended -Provider codex -Context $ctx`,
    `$plan.Components | ConvertTo-Json -Compress`,
  ].join('; ');
  const res = runPwsh(ps);
  assert.equal(res.status, 0, res.stderr);
  const items = JSON.parse(res.stdout.trim());
  const odoo = items.find((i) => i.Id === 'afyx-odoo-engineering');
  assert.equal(odoo.Desired, false);
  assert.equal(odoo.Drift, 'EXTRA');
  assert.equal(odoo.Repair, 'NONE');

  // Platform gating on Linux: afyx-usage-intelligence is NOT_APPLICABLE, not IN_SYNC
  const usage = items.find((i) => i.Id === 'afyx-usage-intelligence');
  assert.equal(usage.Desired, true);
  assert.equal(usage.Drift, 'NOT_APPLICABLE');
});

test('R04: Orchestrator blocks dependent/mutating follow-up when prior execution remains unsettled', async () => {
  const componentStates = Object.fromEntries(SEVEN_REGISTERED_COMPONENT_IDS.map((id) => [id, {
    installed: true,
    enabled: true,
    healthy: true,
    compatible: true,
    authorized: true,
    sourceIdentity: 'airpa-r04',
    ...(id === 'afyx-graph' ? { indexReady: true, indexFresh: true } : {}),
  }]));

  let forgeCalled = false;
  const res = await executeAfyxCapabilityRoute({
    provider: 'codex',
    componentStates,
    authorizations: Object.fromEntries(SEVEN_REGISTERED_COMPONENT_IDS.map((id) => [id, true])),
    providerPermissions: Object.fromEntries(SEVEN_REGISTERED_COMPONENT_IDS.map((id) => [id, true])),
    task: {
      id: 'r04-unsettled',
      taskType: 'impact-analysis',
      objective: 'analyze cross-module architecture and plan migration',
      needsForge: true,
      workspaceIdentity: 'fixture/repo',
      sourceRevision: 'abc123',
    },
    budgetLimits: { maxContextBytes: 16384, maxExecutionMs: 35, maxToolCalls: 4 },
    adapters: {
      'afyx-graph': async () => new Promise(() => {}),
      'afyx-forge': async () => {
        forgeCalled = true;
        return { status: 'EXECUTED', output: { ok: true } };
      },
    },
  });
  assert.equal(forgeCalled, false, 'Dependent peer must not execute after unsettled timeout');
  const blocked = res.results.find((r) => r.componentId === 'afyx-forge');
  if (blocked) {
    assert.equal(blocked.status, 'BLOCKED');
    assert.equal(blocked.reason, 'UNSETTLED_PRIOR_EXECUTION');
  }
});

test('A1/D7: install.ps1 persists bounded durable install-receipt.json with canonical statuses', (t) => {
  if (process.platform !== 'win32') return;
  const root = mkdtempSync(join(tmpdir(), 'afyx-a1-receipt-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const skills = join(root, 'skills');
  const installRoot = join(root, 'afyx');
  const cmd = [
    `& '${join(ROOT, 'install.ps1')}'`,
    `-Preset minimal`,
    `-SkillsRoot '${skills}'`,
    `-AfyxInstallRoot '${installRoot}'`,
    `-GraphRuntimeRoot '${join(installRoot, 'graph')}'`,
    `-ContextRuntimeRoot '${join(installRoot, 'context')}'`,
    `-ForgeRuntimeRoot '${join(installRoot, 'forge')}'`,
    `-SkipProviderConfiguration`,
    `-Confirm:$false`,
  ].join(' ');
  const res = runPwsh(cmd, { CODEX_HOME: join(root, 'codex') });
  assert.equal(res.status, 0, res.stdout + '\n' + res.stderr);
  const receiptPath = join(installRoot, 'install-receipt.json');
  const receipt = JSON.parse(readFileSync(receiptPath, 'utf8'));
  assert.equal(receipt.schema, 1);
  assert.equal(receipt.contract, 'AfyxInstallReceipt/v1');
  assert.equal(receipt.owner, 'afyx');
  assert.equal(receipt.preset, 'minimal');
  assert.ok(Array.isArray(receipt.components) && receipt.components.length >= 1);
  const eff = receipt.components.find((c) => c.id === 'afyx-efficient-coding');
  assert.ok(eff && eff.status === 'INSTALLED', `Got eff=${JSON.stringify(eff)}, all=${JSON.stringify(receipt.components)}`);
  const odoo = receipt.components.find((c) => c.id === 'afyx-odoo-engineering');
  assert.ok(odoo && odoo.status === 'NOT_SELECTED', `Got odoo=${JSON.stringify(odoo)}`);
});
