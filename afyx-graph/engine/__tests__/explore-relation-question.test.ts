/**
 * An explore query that only asks who depends on one named symbol gets the
 * caller list. Every other query keeps the ranked source answer.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import AfyxGraph from '../src/index';
import { parseRelationQuestion } from '../src/mcp/relation-question';
import { AFYX_MCP_TOOL_CATALOG } from '../src/mcp/tool-catalog';
import { ToolHandler } from '../src/mcp/tools';

const SYMBOLS = new Set(['parse_unit', 'loadUser', 'render', 'Store.save', 'saveUser', 'budget']);
const parse = (query: string) => parseRelationQuestion(query, (token) => SYMBOLS.has(token));

describe('parseRelationQuestion', () => {
  it.each([
    ['who calls parse_unit', 'parse_unit', 1],
    ['callers of `render`', 'render', 1],
    ['who calls render?', 'render', 1],
    ['direct callers of Store.save', 'Store.save', 1],
    ['List every function that uses loadUser', 'loadUser', 1],
    ['where is loadUser used', 'loadUser', 1],
    ['loadUser is called by which functions', 'loadUser', 1],
    ['what breaks if parse_unit changes', 'parse_unit', 3],
    ['which functions would break when parse_unit changes', 'parse_unit', 3],
    ['impact of changing parse_unit', 'parse_unit', 3],
    ['impact of changing parse_unit on other modules', 'parse_unit', 3],
    ['Which functions are affected, through two levels of callers, if parse_unit changes?', 'parse_unit', 2],
    ['parse_unit will raise. List what can reach it within 4 call levels', 'parse_unit', 4],
    ['who calls parse_unit up to 99 levels', 'parse_unit', 99],
    ['siapa yang memanggil parse_unit', 'parse_unit', 1],
    ['dampak perubahan parse_unit sampai dua tingkat', 'parse_unit', 2],
  ])('%s', (query, symbol, depth) => {
    expect(parse(query)).toEqual({ symbol, depth });
  });

  it.each([
    'parse_unit', // a bare name: source is wanted too
    'how does parse_unit affect the callers', // explanation
    'show the source of every caller of parse_unit',
    'what does parse_unit call', // outgoing
    'what does parse_unit depend on',
    'functions called by parse_unit',
    'what affects parse_unit',
    'callees of parse_unit',
    'impact of the new parser on parse_unit',
    'impact on parse_unit',
    'all calls parse_unit makes',
    'line breaks in parse_unit',
    'who calls parse_unit and loadUser', // two symbols
    'call path between loadUser and saveUser',
    'what is affected by the new budget rules', // a plain word that happens to be a symbol
    'who calls missing_symbol',
    'where do users log in',
  ])('keeps the full answer: %s', (query) => {
    expect(parse(query)).toBeNull();
  });
});

describe('afyx_graph_explore relation questions', () => {
  let dir: string;
  let cg: AfyxGraph;
  let handler: ToolHandler;
  const explore = async (query: string) => (await handler.execute('afyx_graph_explore', { query })).content[0]!.text;

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'afyx-graph-relation-'));
    const write = (file: string, text: string) => {
      fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
      fs.writeFileSync(path.join(dir, file), text);
    };
    write('src/unit.ts', 'export function parseUnit(text: string) { return text.length; }\nexport function idleUnit() { return 0; }\n');
    write('src/other.ts', 'export function parseUnit(text: string) { return text; }\nexport function otherCaller() { return parseUnit("x"); }\n');
    write('src/door.ts', 'export function open() { return 1; }\nexport function enter() { return open(); }\nexport function visit() { return enter(); }\n');
    for (let i = 0; i < 9; i++) {
      write(`src/direct${i}.ts`, `import { parseUnit } from './unit';\nexport function direct${i}() { return parseUnit('a'); }\n`);
      write(`src/outer${i}.ts`, `import { direct${i} } from './direct${i}';\nexport function outer${i}() { return direct${i}(); }\n`);
    }
    cg = AfyxGraph.initSync(dir, { config: { include: ['**/*.ts'], exclude: [] } });
    await cg.indexAll();
    handler = new ToolHandler(cg);
  });
  afterAll(() => {
    cg?.destroy();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('names every caller, and only those of the file the query names', async () => {
    const text = await explore('who calls parseUnit in src/unit.ts');
    for (let i = 0; i < 9; i++) expect(text).toContain(`direct${i}`);
    expect(text).not.toContain('otherCaller');
    expect(text).not.toContain('outer0');
    expect(text).not.toContain('```');
  });

  it('follows levels for an impact question, exactly like afyx_graph_callers', async () => {
    const text = await explore('what is affected if parseUnit in src/unit.ts changes, within two levels?');
    const callers = await handler.execute('afyx_graph_callers', { symbol: 'parseUnit', file: 'src/unit.ts', depth: 2 });
    expect(text.startsWith(callers.content[0]!.text)).toBe(true);
    expect(text).toContain('outer8');
  });

  it('answers with the caller list in the exact wordings its description teaches, also for a plain word', async () => {
    const taught = [...AFYX_MCP_TOOL_CATALOG.find((tool) => tool.name === 'afyx_graph_explore')!.description.matchAll(/"([^"]+)"/g)].map((match) => match[1]!);
    expect(taught).toHaveLength(2);
    for (const wording of taught) {
      const text = await explore(wording.replace('X', 'open').replace('PATH', 'src/door.ts').replace('N', '2'));
      expect(text, wording).toMatch(/^\*\*Callers of open/);
      expect(text).toContain('enter');
      expect(text.includes('visit')).toBe(wording.includes('N levels'));
    }
  });

  it('keeps same-named definitions apart when no file is given', async () => {
    const text = await explore('who calls parseUnit');
    expect(text).toContain('2 distinct definitions');
    expect(text).toContain('otherCaller');
  });

  it('keeps the source answer for a bare name, an explanation, and a symbol without known callers', async () => {
    for (const query of ['parseUnit', 'how do callers use parseUnit', 'who calls idleUnit']) {
      expect(await explore(query)).toContain('**Exploration:');
    }
  });
});
