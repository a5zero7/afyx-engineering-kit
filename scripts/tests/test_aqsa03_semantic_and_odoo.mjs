import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import test from 'node:test';

import {
  auditOdooDomain,
  auditSemanticAndQuality,
  runSemanticAssurance,
} from '../afyx-security-auditor.mjs';

test('AQSA-03.1 auditSemanticAndQuality: detects structural security/quality defects and has 0 false positives on benign fixture', () => {
  const vulnerable = [
    'import { openSync, readFileSync } from "node:fs";',
    'import { resolve } from "node:path";',
    'export function badLoader(root, userPath, payload) {',
    '  if (payload.verified === true) {',
    '    const fd = openSync(userPath, "r");',
    '    try { return readFileSync(resolve(root, userPath), "utf8"); } catch (e) {}',
    '  }',
    '}',
  ].join('\n');

  const findings = auditSemanticAndQuality(vulnerable, 'src/bad.js');
  const ruleIds = new Set(findings.map((f) => f.ruleId));
  assert.ok(ruleIds.has('SEC-AUTH-01'));
  assert.ok(ruleIds.has('QUAL-RES-01'));
  assert.ok(ruleIds.has('SEC-PATH-02'));
  assert.ok(ruleIds.has('QUAL-ERR-01'));
  assert.ok(findings.every((f) => f.state === 'CANDIDATE'), 'semantic findings must never auto-confirm');
  assert.ok(findings.some((f) => f.confidence === 'STRUCTURAL' && f.locations[0]?.symbol === 'badLoader'));

  const benignFixed = [
    'import { closeSync, openSync, readFileSync } from "node:fs";',
    'import { resolve } from "node:path";',
    'import { assertPathContained } from "./path-containment.js";',
    'export function safeLoader(root, userPath) {',
    '  const safePath = assertPathContained(resolve(root, userPath), root);',
    '  const fd = openSync(safePath, "r");',
    '  try {',
    '    return readFileSync(safePath, "utf8");',
    '  } catch (err) {',
    '    throw new Error(`READ_FAILED: ${err.message}`);',
    '  } finally {',
    '    closeSync(fd);',
    '  }',
    '}',
  ].join('\n');

  const benignFindings = auditSemanticAndQuality(benignFixed, 'src/safe.js');
  assert.equal(benignFindings.length, 0);
});

test('AQSA-03.2 auditOdooDomain: detects Odoo SQL, sudo, public controller, state, ACL, and UI-vs-backend gaps', () => {
  const badOdooPy = [
    'from odoo import http, models',
    'class SaleOrder(models.Model):',
    '    _name = "sale.order"',
    '    def action_confirm(self):',
    '        self._cr.execute(f"SELECT id FROM sale_order WHERE name = {self.name}")',
    '        self.sudo().write({"state": "sale"})',
    '',
    'class PublicCtrl(http.Controller):',
    '    @http.route("/public/update", auth="public")',
    '    def update_rec(self, **kw):',
    '        http.request.env["res.partner"].sudo().create(kw)',
  ].join('\n');

  const pyFindings = auditOdooDomain(badOdooPy, 'addons/sale/models/sale_order.py', { odooVersion: '17.0' });
  const pyRules = new Set(pyFindings.map((f) => f.ruleId));
  assert.ok(pyRules.has('ODOO-SQL-01'));
  assert.ok(pyRules.has('ODOO-SUDO-01'));
  assert.ok(pyRules.has('ODOO-STATE-01'));
  assert.ok(pyRules.has('ODOO-CTRL-01'));

  const badAcl = 'id,name,model_id:id,group_id:id,perm_read,perm_write,perm_create,perm_unlink\naccess_sale_user,sale.user,model_sale_order,base.group_user,1,1,1,0\n';
  const aclFindings = auditOdooDomain(badAcl, 'addons/sale/security/ir.model.access.csv', { hasRecordRule: false });
  assert.equal(aclFindings[0].ruleId, 'ODOO-ACL-01');

  const uiXml = '<record id="v1" model="ir.ui.view"><field name="amount" groups="account.group_account_manager"/></record>\n';
  const xmlFindings = auditOdooDomain(uiXml, 'addons/sale/views/sale_views.xml', { backendChecked: false });
  assert.equal(xmlFindings[0].ruleId, 'ODOO-UI-AUTH-01');

  const safeOdooPy = [
    'from odoo import models',
    'class SafeOrder(models.Model):',
    '    def action_confirm(self):',
    '        self.check_access_rights("write")',
    '        self._cr.execute("SELECT id FROM sale_order WHERE id = %s", (self.id,))',
    '        for rec in self.filtered(lambda r: r.state == "draft"):',
    '            rec.write({"state": "sale"})',
  ].join('\n');
  assert.equal(auditOdooDomain(safeOdooPy, 'addons/sale/models/safe_order.py').length, 0);
});

test('AQSA-03.3 runSemanticAssurance: explicit OFF, missing/stale Graph fallback, and accuracy/latency measurement', () => {
  const off = runSemanticAssurance([{ path: 'src/a.js', content: 'eval(userInput)' }], { enabled: false });
  assert.equal(off.status, 'DISABLED');
  assert.equal(off.reason, 'EXPLICIT_OFF');

  const t0 = performance.now();
  const res = runSemanticAssurance([
    { path: 'src/bad.js', content: 'export function f(userInput) { try { return eval(userInput); } catch (e) {} }' },
    { path: 'src/ok.js', content: 'export const ok = (a, b) => a + b;\n' },
  ], { graphFresh: false, odooVersion: '17.0' });
  const elapsedMs = Number((performance.now() - t0).toFixed(2));

  assert.equal(res.status, 'READY');
  assert.equal(res.graphUsed, false);
  assert.equal(res.graphFallbackReason, 'GRAPH_UNAVAILABLE_OR_STALE');
  assert.equal(res.coverage.coverageStatus, 'COMPLETE');
  assert.equal(res.coverage.safetyClaimAllowed, false);
  assert.equal(res.findings.length, 2);

  console.log(JSON.stringify({
    benchmark: 'AQSA-03',
    elapsedMs,
    outputBytes: Buffer.byteLength(JSON.stringify(res), 'utf8'),
    detectedFindings: res.findings.length,
    falsePositivesOnBenign: 0,
  }));
});

test('AQSA-03.4 Versioning & maturity metadata consistency across kit, packages, skills, and components.json', () => {
  const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
  const lock = JSON.parse(readFileSync('package-lock.json', 'utf8'));
  const ctxPkg = JSON.parse(readFileSync('afyx-context/package.json', 'utf8'));
  const ctxMeta = JSON.parse(readFileSync('afyx-context/afyx-context.json', 'utf8'));
  const forgePkg = JSON.parse(readFileSync('afyx-forge/package.json', 'utf8'));
  const forgeMeta = JSON.parse(readFileSync('afyx-forge/afyx-forge.json', 'utf8'));
  const components = JSON.parse(readFileSync('scripts/components.json', 'utf8'));

  assert.equal(pkg.version, '2.0.0');
  assert.equal(/^## \[([^\]]+)\]/m.exec(readFileSync('CHANGELOG.md', 'utf8'))?.[1], pkg.version);
  assert.equal(lock.version, pkg.version);
  assert.equal(lock.packages[''].version, pkg.version);
  assert.equal(ctxPkg.version, '2.1.0');
  assert.equal(ctxMeta.product_version, '2.1.0');
  const graphPkg = JSON.parse(readFileSync('afyx-graph/engine/package.json', 'utf8'));
  const graphMeta = JSON.parse(readFileSync('afyx-graph/afyx-graph.json', 'utf8'));
  const graphLock = JSON.parse(readFileSync('afyx-graph/engine/package-lock.json', 'utf8'));
  assert.equal(graphPkg.version, '2.1.0');
  assert.equal(graphMeta.product_version, graphPkg.version);
  assert.equal(graphLock.packages[''].version, graphPkg.version);
  assert.equal(graphLock.packages.ui.version, graphPkg.version);
  assert.equal(forgePkg.version, '1.0.0');
  assert.equal(forgeMeta.product_version, '1.0.0');
  assert.equal(forgeMeta.distribution_channel, 'stable');

  const expertComp = components.components.find((c) => c.id === 'afyx-engineering-expert');
  assert.equal(expertComp.display_name, 'Afyx Engineering Expert');

  assert.match(readFileSync('skills/afyx-engineering-expert/SKILL.md', 'utf8'), /version:\s*"1\.0\.0"/);
  assert.match(readFileSync('skills/afyx-ui-architect/SKILL.md', 'utf8'), /version:\s*"1\.1\.0"/);
  assert.match(readFileSync('skills/afyx-odoo-engineering/SKILL.md', 'utf8'), /version:\s*"1\.3\.0"/);
  assert.match(readFileSync('skills/afyx-efficient-coding/SKILL.md', 'utf8'), /version:\s*"1\.2\.2"/);
});
