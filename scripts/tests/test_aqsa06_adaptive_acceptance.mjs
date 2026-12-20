import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import {
  executeAfyxCapabilityRoute,
  resolveAfyxCapabilityRoute,
  resolveAssuranceLevel,
} from '../afyx-capability-orchestrator.mjs';
import { runSemanticAssurance } from '../afyx-security-auditor.mjs';

test('AQSA-06.1 Adaptive L0-L4 level selection preserves simple-task bypass and overrides unsafe L0 on high risk', () => {
  const l0 = resolveAfyxCapabilityRoute({
    provider: 'codex',
    task: { taskType: 'simple-edit', intent: 'Fix typo in README.md', filePath: 'README.md' },
  });
  assert.equal(l0.directSourceFastPath, true);
  assert.equal(l0.assuranceLevel, 'L0');

  const l2 = resolveAfyxCapabilityRoute({
    provider: 'antigravity',
    task: { taskType: 'architecture', intent: 'Review module structure' },
  });
  assert.equal(l2.assuranceLevel, 'L2');

  const l3 = resolveAfyxCapabilityRoute({
    provider: 'claude',
    task: { taskType: 'security-audit', risk: 'high', intent: 'Audit credential handling' },
  });
  assert.equal(l3.assuranceLevel, 'L3');

  const l4 = resolveAfyxCapabilityRoute({
    provider: 'codex',
    task: { taskType: 'security-audit', comprehensiveAudit: true, intent: 'Full coverage audit' },
  });
  assert.equal(l4.assuranceLevel, 'L4');

  assert.equal(resolveAssuranceLevel({ assuranceLevel: 'L0' }, { riskLevel: 'HIGH' }), 'L3');
});

test('AQSA-06.2 Provider-neutral security-audit routing across Antigravity, Codex, and Claude Code honors explicit OFF', async () => {
  const readyStates = (enabled = true) => ({
    'afyx-security-auditor': {
      installed: true,
      enabled,
      healthy: true,
      authorized: true,
      compatible: true,
      fresh: true,
      version: '1.0.0',
      sourceIdentity: 'afyx-security-auditor@1.0.0',
    },
  });

  for (const provider of ['antigravity', 'codex', 'claude']) {
    const res = await executeAfyxCapabilityRoute({
      provider,
      task: {
        id: `aqsa06-${provider}`,
        taskType: 'security-audit',
        intent: 'Audit fixture file',
        payload: {
          graphFresh: false,
          files: [{ path: 'src/sample.js', content: 'export const ok = 1;\n' }],
        },
      },
      componentStates: readyStates(true),
    });
    const sec = res.results.find((r) => r.componentId === 'afyx-security-auditor');
    assert.equal(sec.status, 'EXECUTED', `expected EXECUTED for ${provider}`);
    assert.equal(sec.output.graphUsed, false);
    assert.equal(sec.output.graphFallbackReason, 'GRAPH_UNAVAILABLE_OR_STALE');
    assert.equal(sec.output.coverage.safetyClaimAllowed, true);
  }

  const offRun = await executeAfyxCapabilityRoute({
    provider: 'codex',
    task: { id: 'aqsa06-off', taskType: 'security-audit', intent: 'Audit disabled' },
    componentStates: readyStates(false),
  });
  assert.ok(offRun.degradations.some((d) => d.componentId === 'afyx-security-auditor'));

  const forgedOffOptions = {
    provider: 'codex',
    task: { id: 'aqsa06-forged-off', taskType: 'security-audit', intent: 'Audit disabled' },
    componentStates: readyStates(false),
  };
  const forgedClassification = { directSource: true, securityAudit: false, riskLevel: 'LOW', manualSelection: [] };
  const forgedRoute = resolveAfyxCapabilityRoute(forgedOffOptions, forgedClassification);
  assert.ok(forgedRoute.degradations.some((d) => d.componentId === 'afyx-security-auditor'));
  const forgedRun = await executeAfyxCapabilityRoute(forgedOffOptions, forgedClassification);
  assert.ok(forgedRun.degradations.some((d) => d.componentId === 'afyx-security-auditor'));
});

test('AQSA-06.3 Bounded AFYX self-assurance on assurance.js reports 0 critical/high findings', () => {
  const content = readFileSync('afyx-context/src/assurance.js', 'utf8');
  const res = runSemanticAssurance([{ path: 'afyx-context/src/assurance.js', content }], { graphFresh: false });
  assert.equal(res.coverage.coverageStatus, 'COMPLETE');
  const severe = res.findings.filter((f) => f.severity === 'CRITICAL' || f.severity === 'HIGH');
  assert.equal(severe.length, 0);
});
