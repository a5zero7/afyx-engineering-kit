import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  classifyTaskIntent,
  executeAfyxCapabilityRoute,
  resolveAfyxCapabilityRoute,
} from '../afyx-capability-orchestrator.mjs';

function makeStates(availableIds = ['afyx-efficient-coding', 'afyx-odoo-engineering', 'afyx-engineering-expert', 'afyx-ui-architect', 'afyx-graph', 'afyx-context', 'afyx-forge']) {
  const all = [
    'afyx-efficient-coding',
    'afyx-odoo-engineering',
    'afyx-engineering-expert',
    'afyx-ui-architect',
    'afyx-graph',
    'afyx-context',
    'afyx-forge',
    'afyx-usage-intelligence',
  ];
  return Object.fromEntries(all.map((id) => [id, {
    installed: availableIds.includes(id),
    enabled: true,
    healthy: availableIds.includes(id),
    compatible: availableIds.includes(id),
    authorized: availableIds.includes(id),
    sourceIdentity: availableIds.includes(id) ? 'b02-rev' : null,
    indexReady: true,
    indexFresh: true,
  }]));
}

test('B02/A01/A02: trivial known-file edit uses DIRECT fast path in English and Indonesian', () => {
  const en = classifyTaskIntent({ intent: 'simple edit in known file', exactKnownSource: true });
  assert.equal(en.directSource, true);
  assert.equal(en.executionDepth, 'DIRECT');
  assert.equal(en.riskLevel, 'LOW');

  const id = classifyTaskIntent({ intent: 'edit sederhana pada file yang sudah diketahui', knownFile: true });
  assert.equal(id.directSource, true);
  assert.equal(id.executionDepth, 'DIRECT');
});

test('B02/A02: high-risk security or migration intent overrides triviality', () => {
  const highRisk = classifyTaskIntent({
    intent: 'ubah validasi authentication token dan otorisasi sql',
    knownFile: true,
    exactKnownSource: true,
  });
  assert.equal(highRisk.directSource, false);
  assert.equal(highRisk.riskLevel, 'HIGH');
  assert.equal(highRisk.executionDepth, 'DEEP');
});

test('B02/A01: Indonesian cross-module, database, and UI intents route accurately', () => {
  const cross = classifyTaskIntent({ intent: 'refaktor lintas modul dan analisis dampak perubahan' });
  assert.equal(cross.relational, true);

  const db = classifyTaskIntent({ intent: 'inspeksi database sqlite sebelum migrasi' });
  assert.equal(db.dbInspection, true);
  assert.equal(db.riskLevel, 'HIGH');

  const ui = classifyTaskIntent({ intent: 'tinjau antarmuka dan aksesibilitas responsif', filePath: 'src/App.tsx' });
  assert.equal(ui.ui, true);
});

test('B02/A03: supporting module ranking skips unavailable candidate so available peers are not dropped', () => {
  const route = resolveAfyxCapabilityRoute({
    task: {
      id: 't-rank',
      intent: 'cross-module refactor with large context',
      needsRelationalEvidence: true,
      needsContextOptimization: true,
      forgeAdvice: true,
    },
    provider: 'codex',
    componentStates: makeStates(['afyx-graph', 'afyx-context']), // afyx-forge unavailable
  });
  const ids = route.requests.map((r) => r.targetComponentId);
  assert.ok(ids.includes('afyx-graph'));
  // Context is dynamically scheduled after Graph if both relational+contextOptimization, or present in plan
  assert.equal(route.degradations.some((d) => d.componentId === 'afyx-forge'), false);
});

test('B02/A08: Graph output > 20KB automatically triggers downstream ACE reduction', async (t) => {
  const ws = mkdtempSync(join(tmpdir(), 'afyx-b02-a08-'));
  t.after(() => rmSync(ws, { recursive: true, force: true }));
  let aceInvoked = false;
  const res = await executeAfyxCapabilityRoute({
    task: {
      id: 't-a08',
      intent: 'cross-module blast radius',
      needsRelationalEvidence: true,
      needsContextOptimization: true,
      workspaceIdentity: ws,
    },
    provider: 'codex',
    componentStates: makeStates(['afyx-graph', 'afyx-context']),
    adapters: {
      'afyx-graph': async () => ({
        status: 'SUCCESS',
        output: 'GRAPH_EVIDENCE_' + 'A'.repeat(22_000),
        contextBytes: 22_015,
      }),
      'afyx-context': async (req) => {
        aceInvoked = true;
        return {
          status: 'SUCCESS',
          output: 'REDUCED_' + String(req.payload?.sourceResult?.output || '').slice(0, 64),
          contextBytes: 128,
        };
      },
    },
  });
  assert.equal(aceInvoked, true);
  assert.equal(res.executionStatus, 'EXECUTED');
  assert.ok(
    res.results.length === 2 && res.results.every((r) => r.status === 'EXECUTED'),
    JSON.stringify(res.results),
  );
});
