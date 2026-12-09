// C2: a failed ProviderAdapter/v1 transaction is diagnosable from installer output alone.
// Format-AfyxProviderDiagnostics emits one sanitized line per unsuccessful provider and
// nothing for a successful transaction. Pure formatting probe: no provider state is touched.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const MODULE = join(ROOT, 'scripts', 'lib', 'AfyxTerminal.psm1').replace(/'/g, "''");

function format(t, cases) {
  const shell = ['pwsh', 'powershell'].find((candidate) => !spawnSync(candidate, ['-NoProfile', '-Command', 'exit 0']).error);
  if (!shell) { t.skip('PowerShell unavailable'); return null; }
  const script = [
    'Set-StrictMode -Version Latest',
    `Import-Module '${MODULE}' -Force`,
    `$cases = '${JSON.stringify(cases.map((item) => ({ exit: 0, json: '', raw: '', ...item }))).replace(/'/g, "''")}' | ConvertFrom-Json`,
    '$out = foreach ($c in $cases) {',
    '  $result = if ($c.json) { $c.json | ConvertFrom-Json } else { $null }',
    "  (@(Format-AfyxProviderDiagnostics -Stage 'Graph MCP' -Result $result -ExitCode ([int]$c.exit) -Raw ([string]$c.raw)) -join [char]0x1E)",
    '}',
    'ConvertTo-Json -InputObject @($out) -Compress',
  ].join('\n');
  const run = spawnSync(shell, ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  // One record per case; lines are joined with the ASCII record separator.
  return JSON.parse(run.stdout).map((joined) => (joined ? joined.split('\u001e') : []));
}

test('C2 provider diagnostics: blocked providers are named with reason, change, recovery and sanitized detail', (t) => {
  const esc = '\u001b';
  const cases = [
    { exit: 2, json: JSON.stringify({ status: 'BLOCKED', recovery: { status: 'NOT_REQUIRED' }, providers: [
      { provider: 'codex', status: 'BLOCKED', changed: false, reason: 'MCP_HANDSHAKE_FAILED',
        detail: `${esc}[31mprobe failed${esc}[0m\ntoken=abc123 Authorization: Bearer xyz at C:\\x` },
      { provider: 'claude', status: 'READY', changed: true },
      { provider: 'antigravity', status: 'BLOCKED', recovery: { status: 'INCOMPLETE' } },
    ] }) },
    { exit: 1, json: '', raw: `[provider-integration] boom${esc}[2K\nstack` },
    { exit: 2, json: JSON.stringify({ status: 'BLOCKED', providers: [{ provider: 'codex', status: 'READY', changed: false }] }) },
    { exit: 0, json: JSON.stringify({ status: 'CONFIGURED_RESTART_REQUIRED', providers: [
      { provider: 'codex', status: 'READY' }, { provider: 'antigravity', status: 'CONFIGURED_RESTART_REQUIRED' }] }) },
    { exit: 0, json: JSON.stringify({ unexpected: true }) },
  ];
  const results = format(t, cases);
  if (!results) return;
  const [blocked, unreadable, aggregate, success, malformed] = results;

  assert.equal(blocked.length, 2, 'only unsuccessful providers are reported');
  assert.match(blocked[0], /^Provider diagnostic: stage=Graph MCP; provider=codex; status=BLOCKED; reason=MCP_HANDSHAKE_FAILED; changed=False; recovery=NOT_REQUIRED; detail=probe failed /);
  assert.doesNotMatch(blocked[0], /abc123|xyz/, 'credential-like values are redacted');
  assert.match(blocked[0], /token=<redacted>/);
  assert.match(blocked[1], /provider=antigravity; status=BLOCKED; reason=UNSPECIFIED; changed=unknown; recovery=INCOMPLETE; detail=-$/);
  for (const line of results.flat()) {
    assert.doesNotMatch(line, /[\u0000-\u001f\u007f]/, 'control and ANSI sequences are stripped');
  }
  assert.deepEqual(unreadable, ['Provider diagnostic: stage=Graph MCP; provider=*; status=UNREADABLE; reason=PROVIDER_OUTPUT_UNPARSEABLE; changed=unknown; recovery=unknown; exit=1; detail=[provider-integration] boom stack']);
  assert.deepEqual(aggregate, ['Provider diagnostic: stage=Graph MCP; provider=*; status=BLOCKED; reason=AGGREGATE_FAILURE; changed=unknown; recovery=NOT_REPORTED; exit=2; detail=-']);
  assert.deepEqual(success, [], 'a successful transaction emits no diagnostics');
  assert.equal(malformed.length, 1);
  assert.match(malformed[0], /reason=PROVIDER_OUTPUT_UNPARSEABLE/);
});

test('C2 provider diagnostics: install.ps1 reports both provider stages before failing', async () => {
  const { readFileSync } = await import('node:fs');
  const installer = readFileSync(join(ROOT, 'install.ps1'), 'utf8');
  for (const stage of ['Graph MCP', 'Workflow MCP']) {
    const call = installer.indexOf(`Format-AfyxProviderDiagnostics -Stage '${stage}'`);
    const failure = installer.indexOf(`$providerFailures += "${stage} (`);
    assert.ok(call > 0, `${stage} diagnostics are formatted`);
    assert.ok(failure > call, `${stage} diagnostics precede the recorded failure`);
  }
});
