/**
 * Nested client root under a parent index: every read tool must stay inside
 * the authorized scope prefix, including relationships that cross into a
 * sibling directory, and concurrent scoped/unscoped calls must not bleed.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import AfyxGraph from '../src/index';
import { ToolHandler } from '../src/mcp/tools';

const SIBLING_MARKER = 'payrollSiblingSecretMarker';
// Leak evidence must be data the caller never typed: a body-only token and the sibling path.
const SIBLING_BODY_TOKEN = 'zqSiblingBodyOnlyToken';
const SIBLING_PATH = /other[\\/]src[\\/]payroll/;

function text(result: { content?: Array<{ text?: string }> }): string {
  return (result.content ?? []).map((part) => part.text ?? '').join('\n');
}

describe('scoped parent-index isolation', () => {
  let workspace: string;
  let cg: AfyxGraph;
  let handler: ToolHandler;
  const scoped = (args: Record<string, unknown>) => ({ ...args, __authorizedScopePrefix: 'repo' });

  beforeAll(async () => {
    workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'afyx-scope-'));
    fs.mkdirSync(path.join(workspace, 'repo', 'src'), { recursive: true });
    fs.mkdirSync(path.join(workspace, 'other', 'src'), { recursive: true });
    fs.writeFileSync(path.join(workspace, 'repo', 'src', 'billing.ts'), [
      'export function roundCurrency(value: number): number {',
      '  return Math.round(value * 100) / 100;',
      '}',
      '',
      'export function computeInvoiceTotal(lines: number[]): number {',
      '  return roundCurrency(lines.reduce((sum, line) => sum + line, 0));',
      '}',
      '',
    ].join('\n'));
    fs.writeFileSync(path.join(workspace, 'other', 'src', 'payroll.ts'), [
      "import { computeInvoiceTotal } from '../../repo/src/billing';",
      '',
      `export function ${SIBLING_MARKER}(hours: number[]): number {`,
      '  const zqSiblingBodyOnlyToken = 2;',
      '  return computeInvoiceTotal(hours) * zqSiblingBodyOnlyToken;',
      '}',
      '',
    ].join('\n'));
    cg = AfyxGraph.initSync(workspace, { config: { include: ['**/*.ts'], exclude: [] } });
    await cg.indexAll();
    handler = new ToolHandler(cg);
  }, 60000);

  afterAll(() => {
    cg?.close();
    fs.rmSync(workspace, { recursive: true, force: true });
  });

  it('keeps the sibling out of explore, search, callers, impact, node, and files', async () => {
    const calls: Array<[string, Record<string, unknown>]> = [
      ['afyx_graph_explore', { query: `${SIBLING_MARKER} computeInvoiceTotal payroll`, maxFiles: 8 }],
      ['afyx_graph_search', { query: SIBLING_MARKER }],
      ['afyx_graph_callers', { symbol: 'computeInvoiceTotal' }],
      ['afyx_graph_impact', { symbol: 'computeInvoiceTotal', depth: 3 }],
      ['afyx_graph_node', { symbol: SIBLING_MARKER }],
      ['afyx_graph_files', {}],
    ];
    for (const [tool, args] of calls) {
      const output = text(await handler.execute(tool, scoped(args)));
      expect(output, tool).not.toContain(SIBLING_BODY_TOKEN);
      expect(output, tool).not.toMatch(SIBLING_PATH);
    }
  }, 60000);

  it('still answers in-scope questions (scoped search is not empty)', async () => {
    const output = text(await handler.execute('afyx_graph_search', scoped({ query: 'computeInvoiceTotal' })));
    expect(output).toContain('computeInvoiceTotal');
    expect(output).toMatch(/repo[\\/]src[\\/]billing\.ts/);
  }, 60000);

  it('refuses absolute and traversal paths in scoped calls', async () => {
    for (const file of ['../other/src/payroll.ts', '/etc/passwd', 'C:/Windows/win.ini', 'repo/../other/src/payroll.ts']) {
      const output = text(await handler.execute('afyx_graph_node', scoped({ symbol: SIBLING_MARKER, file })));
      expect(output, file).toContain('outside the authorized workspace scope');
    }
  }, 60000);

  it('does not let concurrent scoped and unscoped calls observe each other\'s scope', async () => {
    const rounds = await Promise.all(Array.from({ length: 6 }, (_, index) => (index % 2 === 0
      ? handler.execute('afyx_graph_search', scoped({ query: SIBLING_MARKER }))
      : handler.execute('afyx_graph_search', { query: SIBLING_MARKER }))));
    rounds.forEach((result, index) => {
      const output = text(result);
      if (index % 2 === 0) expect(output, `scoped #${index}`).not.toMatch(SIBLING_PATH);
      else expect(output, `unscoped #${index}`).toMatch(SIBLING_PATH);
    });
  }, 60000);
});
