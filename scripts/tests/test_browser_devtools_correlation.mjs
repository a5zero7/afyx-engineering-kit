import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { correlateBrowserEvidence } from '../browser/code-correlation.mjs';

test('BD-24 and BD-25: source evidence verifies matches and reports ambiguity honestly', async t => {
  const root = mkdtempSync(join(tmpdir(), 'afyx-browser-correlation-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const source = 'class Partner(models.Model):\n    _inherit = "res.partner"\n    def save_fixture(self):\n        return True\n';
  writeFileSync(join(root, 'partner.py'), source);
  const console = [{ stack: [{ functionName: 'savePartner', sourceMapResolved: true,
    source: { file: 'src/partner.js', line: 10, column: 2 } }] }];
  const network = [{ url: 'http://127.0.0.1/web/dataset/call_kw/res.partner/save_fixture', rpcError: { code: 200 } }];
  const graphLookup = () => [{ file: 'partner.py', line: 3, symbol: 'save_fixture' }];
  const exact = await correlateBrowserEvidence({ network, console, root, graphLookup });
  assert.equal(exact.confidence, 'VERIFIED');
  assert.deepEqual(exact.frontend[0], { file: 'src/partner.js', line: 10, column: 2, symbol: 'savePartner', confidence: 'VERIFIED' });
  assert.deepEqual(exact.backend[0], { model: 'res.partner', method: 'save_fixture', file: 'partner.py',
    line: 3, symbol: 'save_fixture', confidence: 'VERIFIED', graphCorroborated: true });
  assert.equal(exact.advisory.execution, 'PROPOSED_NOT_EXECUTED');
  writeFileSync(join(root, 'duplicate.py'), source);
  const ambiguous = await correlateBrowserEvidence({ network, console: [], root });
  assert.equal(ambiguous.confidence, 'AMBIGUOUS');
  assert.equal(ambiguous.backend[0].file, undefined);
  assert.equal(ambiguous.backend[0].line, undefined);
  const absent = await correlateBrowserEvidence({ network, console: [{ stack: [{ url: 'bundle.js', sourceMapResolved: false }] }] });
  assert.equal(absent.confidence, 'UNKNOWN');
  assert.equal(absent.backend[0].line, undefined);
  assert.deepEqual(absent.frontend, []);
});
