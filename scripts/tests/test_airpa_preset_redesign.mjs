import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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

  // A peer-impact route plans a later request after Graph, so the rejection is observable;
  // the previous impact-analysis route never planned the dependent peer and passed vacuously.
  let dependentCalled = false;
  const res = await executeAfyxCapabilityRoute({
    provider: 'codex',
    componentStates,
    authorizations: Object.fromEntries(SEVEN_REGISTERED_COMPONENT_IDS.map((id) => [id, true])),
    providerPermissions: Object.fromEntries(SEVEN_REGISTERED_COMPONENT_IDS.map((id) => [id, true])),
    task: {
      id: 'r04-unsettled',
      taskType: 'impact',
      objective: 'analyze peer contract impact',
      payload: { peerProjectPaths: ['fixture/peer'] },
      workspaceIdentity: 'fixture/repo',
      sourceRevision: 'abc123',
    },
    budgetLimits: { maxContextBytes: 16384, maxExecutionMs: 35, maxToolCalls: 4 },
    adapters: {
      'afyx-graph': async () => new Promise(() => {}),
      'efficient-coding': async () => {
        dependentCalled = true;
        return { status: 'EXECUTED', output: { ok: true } };
      },
    },
  });
  assert.equal(dependentCalled, false, 'Dependent peer must not execute after unsettled timeout');
  const timedOut = res.results.find((r) => r.componentId === 'afyx-graph');
  assert.equal(timedOut.cancellationTruth, 'TIMEOUT_SIGNAL_SENT_UNSETTLED');
  const blocked = res.results.find((r) => r.componentId === 'efficient-coding');
  assert.ok(blocked, 'the dependent request must be planned so its rejection is observable');
  assert.equal(blocked.status, 'BLOCKED');
  assert.equal(blocked.reason, 'UNSETTLED_PRIOR_EXECUTION');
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

test('D12: receipt rows distinguish installed, updated, current, skipped, and genuinely unselected', (t) => {
  if (process.platform !== 'win32') return;
  const module = join(ROOT, 'scripts', 'lib', 'AfyxTerminal.psm1');
  const cases = [
    // [name, action, componentState, desired (null = no plan), expected id, expected status]
    ['Afyx Universal Host Bridge', 'current', '', ['afyx-graph'], 'Afyx Universal Host Bridge', 'NO_CHANGE'],
    ['Afyx Context Companion [C:\\p\\skills]', 'skipped', 'HEALTHY', ['afyx-context'], 'Afyx Context Companion [C:\\p\\skills]', 'NO_CHANGE'],
    ['Afyx Forge Companion [C:\\p\\skills]', 'skipped', 'HEALTHY', ['afyx-forge'], 'Afyx Forge Companion [C:\\p\\skills]', 'NO_CHANGE'],
    ['Afyx Efficient Coding [C:\\p\\skills]', 'replaced', 'HEALTHY', ['afyx-efficient-coding'], 'Afyx Efficient Coding [C:\\p\\skills]', 'UPDATED'],
    ['Afyx Graph', 'install', '', ['afyx-graph'], 'afyx-graph', 'INSTALLED'],
    ['Afyx Context Engine', 'update', 'HEALTHY', ['afyx-context'], 'afyx-context', 'UPDATED'],
    ['Afyx Forge Core', 'repair', 'DRIFTED', ['afyx-forge'], 'afyx-forge', 'UPDATED'],
    ['Afyx Odoo Engineering', 'skipped', '', ['afyx-efficient-coding'], 'afyx-odoo-engineering', 'NOT_SELECTED'],
    ['Afyx Efficient Coding', 'skipped', 'MISSING', ['afyx-efficient-coding'], 'afyx-efficient-coding', 'SKIPPED'],
    ['Afyx Odoo Engineering', 'skipped', '', null, 'afyx-odoo-engineering', 'SKIPPED'],
    ['Afyx Context Companion [C:\\p\\skills]', 'skipped', '', ['afyx-efficient-coding'], 'Afyx Context Companion [C:\\p\\skills]', 'NOT_SELECTED'],
    ['codex MCP', 'READY', '', ['afyx-graph'], 'codex MCP', 'READY'],
  ];
  const script = [
    `Import-Module '${module}' -Force`,
    `$cases = '${JSON.stringify(cases).replace(/'/g, "''")}' | ConvertFrom-Json`,
    '$out = foreach ($c in $cases) {',
    '  $status = Get-AfyxOutcomeStatus -ComponentState ([string]$c[2]) -Action ([string]$c[1])',
    '  $desired = if ($null -eq $c[3]) { $null } else { [string[]]@($c[3]) }',
    '  $row = ConvertTo-AfyxReceiptComponent -Name ([string]$c[0]) -Status $status -Detail "outcome=$($c[1])" -DesiredComponents $desired',
    '  [pscustomobject]@{ id = $row.id; status = $row.status; owner = (Get-AfyxSummaryComponentId -Name ([string]$c[0])) }',
    '}',
    '$out | ConvertTo-Json -Compress -Depth 3',
  ].join('\n');
  const res = runPwsh(script);
  assert.equal(res.status, 0, res.stderr);
  const rows = JSON.parse(res.stdout);
  cases.forEach(([name, , , , id, status], index) => {
    assert.deepEqual({ id: rows[index].id, status: rows[index].status }, { id, status }, name);
  });
  assert.equal(rows[1].owner, 'afyx-context');
  assert.equal(rows[0].owner, '');
});

test('D12: no-change reinstall records effective selection and a receipt write failure is surfaced, not fatal', (t) => {
  if (process.platform !== 'win32') return;
  const root = mkdtempSync(join(tmpdir(), 'afyx-d12-receipt-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const installRoot = join(root, 'afyx');
  const args = (target) => [
    `& '${join(ROOT, 'install.ps1')}'`,
    '-Preset custom -CustomComponent afyx-efficient-coding',
    `-SkillsRoot '${join(root, 'skills')}'`,
    `-AfyxInstallRoot '${target}'`,
    `-GraphRuntimeRoot '${join(installRoot, 'graph')}'`,
    `-ContextRuntimeRoot '${join(installRoot, 'context')}'`,
    `-ForgeRuntimeRoot '${join(installRoot, 'forge')}'`,
    '-SkipProviderConfiguration -Confirm:$false',
  ].join(' ');
  const env = { CODEX_HOME: join(root, 'codex'), AFYX_BACKUP_ROOT: join(root, 'backups') };
  for (let run = 0; run < 2; run++) {
    const res = runPwsh(args(installRoot), env);
    assert.equal(res.status, 0, res.stdout + '\n' + res.stderr);
  }
  const receipt = JSON.parse(readFileSync(join(installRoot, 'install-receipt.json'), 'utf8').replace(/^\uFEFF/, ''));
  assert.equal(receipt.preset, 'custom');
  assert.deepEqual(receipt.effectiveComponents, ['afyx-efficient-coding']);
  assert.deepEqual(receipt.customComponents, ['afyx-efficient-coding']);
  assert.equal(receipt.components.find((c) => c.id === 'afyx-efficient-coding').status, 'NO_CHANGE');
  assert.equal(receipt.components.find((c) => c.id === 'afyx-graph').status, 'NOT_SELECTED');

  // A directory squatting on the receipt path makes persistence fail.
  const blocked = join(root, 'blocked');
  mkdirSync(join(blocked, 'install-receipt.json'), { recursive: true });
  const res = runPwsh(args(blocked), env);
  assert.equal(res.status, 0, res.stdout + '\n' + res.stderr);
  assert.match(res.stdout + res.stderr, /Durable install receipt was not written/);
  assert.deepEqual(readdirSync(blocked).filter((name) => name.includes('.tmp.')), []);
  assert.deepEqual(readdirSync(join(blocked, 'install-receipt.json')), [], 'receipt must not be moved inside the squatting directory');
});

test('D12: Bash receipt keeps an empty preset empty, rejects a directory path, and warns without failing', (t) => {
  // Git Bash on Windows (never the WSL launcher); the system bash elsewhere.
  const bashExe = (process.platform === 'win32'
    ? ['C:\\Program Files\\Git\\bin\\bash.exe', 'C:\\Program Files\\Git\\usr\\bin\\bash.exe'] : ['bash'])
    .find((candidate) => { const p = spawnSync(candidate, ['-c', 'true']); return !p.error && p.status === 0; });
  if (!bashExe) { t.skip('bash unavailable'); return; }
  const source = readFileSync(join(ROOT, 'install.sh'), 'utf8').replace(/\r\n/g, '\n');
  const start = source.indexOf('if [[ "$dry_run" != true && "$validate_only" != true && ( "$update_installed" != true || -n "$preset" ) ]]; then\n  receipt_dir=');
  const end = source.indexOf('\nfi\n', start);
  assert.ok(start > 0 && end > start, 'receipt block must be locatable in install.sh');
  const root = mkdtempSync(join(tmpdir(), 'afyx-d12-bash-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const block = join(root, 'block.sh');
  writeFileSync(block, ['set -euo pipefail', 'dry_run=false validate_only=false kit_pkg_version=0.0.0 preset="" provider_list=codex',
    'update_installed=false provider_scope=global workspace_root="$PWD" custom_component_list="" skill_providers=codex',
    'skip_provider_configuration=false skip_graph_mcp=false portable_workspace=false',
    'PACKAGE_ROOT="' + ROOT.replace(/\\/g, '/') + '"',
    'efficient_result=installed odoo_result=skipped expert_result=installed ui_architect_result=skipped',
    'graph_result=installed context_result=installed forge_result=installed',
    source.slice(start, end + 4), 'echo completed', ''].join('\n'));
  const run = (target) => spawnSync(bashExe, [block.replace(/\\/g, '/')],
    { encoding: 'utf8', env: { ...process.env, AFYX_INSTALL_ROOT: target.replace(/\\/g, '/') } });

  const ok = run(join(root, 'ok'));
  assert.equal(ok.status, 0, ok.stderr);
  const receipt = JSON.parse(readFileSync(join(root, 'ok', 'install-receipt.json'), 'utf8'));
  assert.match(receipt.installBinding, /^[a-f0-9]{64}$/);
  assert.equal(receipt.preset, '', 'an absent preset must not be recorded as custom');
  assert.deepEqual(readdirSync(join(root, 'ok')), ['install-receipt.json']);

  const blocked = join(root, 'blocked');
  mkdirSync(join(blocked, 'install-receipt.json'), { recursive: true });
  const res = run(blocked);
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /completed/);
  assert.match(res.stderr, /durable install receipt was not written/);
  assert.deepEqual(readdirSync(blocked), ['install-receipt.json']);
  assert.deepEqual(readdirSync(join(blocked, 'install-receipt.json')), [], 'receipt must not be moved inside the squatting directory');
});
