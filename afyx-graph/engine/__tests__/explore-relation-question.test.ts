/**
 * An explore query that only asks who depends on one named symbol gets the
 * caller list, one that asks for more as well gets the list and the source.
 * Every other query keeps the ranked source answer.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import AfyxGraph from '../src/index';
import { parseRelationQuestion, wordBeforePath } from '../src/mcp/relation-question';
import { AFYX_MCP_TOOL_CATALOG } from '../src/mcp/tool-catalog';
import { ToolHandler } from '../src/mcp/tools';

const SYMBOLS = new Set(['parse_unit', 'loadUser', 'render', 'Store.save', 'saveUser', 'budget', 'open', 'close', 'find']);
const parse = (query: string) => parseRelationQuestion(query, (token) => SYMBOLS.has(token));
/** One query per entry, with S for the symbol. */
const each = (text: string) => text.split(/[|\n]/).map((query) => query.trim());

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
    expect(parse(query)).toEqual({ symbol, depth, only: true });
  });

  /** Wordings by the depth they ask for. */
  const ABOUT_CALLS: Record<number, string> = {
    1: `which functions call S|functions that call S()|list every function that calls S|callers of the S function|callers of function S|S callers|direct callers of S
      who invokes S|who is calling S|where is S() called from|where S gets called|usages of S|call sites of S|S call sites|invocations of S|S invocations|which modules import and call S
      does anything call S|how many functions call S|S: who calls it?|S who calls|siapa memanggil S|pemanggil dari S|S dipanggil dari mana saja|cek pemanggil S`,
    2: 'callers of S and callers of those callers|S callers, 2 levels',
    3: `callers of S depth 3|callers of S (depth 3)|callers of S, depth=3|3-level callers of S|callers of S three levels deep|what functions can reach S within three call levels?
      what can reach S within 3 levels|upstream callers of S|pemanggil S sampai kedalaman 3`,
    5: `transitive callers of S|functions that call S directly or indirectly|callers of S recursively|everything that ends up calling S|full caller tree of S|incoming call hierarchy for S|all ancestors of S in the call graph
      who ultimately calls S|pemanggil langsung dan tidak langsung dari S`,
  };
  /** With "logging" for S these may ask about the subject, so a plain word gets the source as well. */
  const ABOUT_USE: Record<number, string> = {
    1: `who uses S|where is S used|uses of S|S usages|references to S|S references|which files use S|functions using S|is S used|fungsi yang memakai S|siapa yang pakai S`,
    3: `what can reach S|what depends on S|dependents of S|blast radius of S|impact analysis for S|S impact|what breaks if S changes|who would break if S changed|effect of changing S|if I rename S, what breaks?
      dampak perubahan S|apa saja yang terdampak bila S berubah|kalau S diubah, apa yang rusak`,
  };
  it.each(['parse_unit', 'open'])('knows the callers question in its usual wordings, for a name like %s', (symbol) => {
    for (const [table, only] of [[ABOUT_CALLS, true], [ABOUT_USE, symbol === 'parse_unit']] as const) {
      for (const [depth, wordings] of Object.entries(table)) {
        for (const wording of each(wordings)) {
          expect(parse(wording.replace(/\bS\b/, symbol)), wording).toEqual({ symbol, depth: Number(depth), only });
        }
      }
    }
  });

  it('asks for the source too when the question is about more than who calls', () => {
    for (const wording of each(`callers of S that pass null|which callers of S ignore the result|callers of S and what they pass|what happens when S is called|rename S and update its callers|add a caller of S
      show S and who calls it|S code and callers|what does S do and who calls it|what is S and who calls it|where is S used for logging|S return type used by callers|what is S called with|callers of S in the api layer`)) {
      expect(parse(wording.replace(/\bS\b/, 'parse_unit')), wording).toEqual({ symbol: 'parse_unit', depth: 1, only: false });
    }
    // Harmless words around the question, also in another sentence or next to a joined one.
    for (const wording of ['callers of parse_unit all over the project', 'list the callers of parse_unit, find every one']) {
      expect(parse(wording), wording).toEqual({ symbol: 'parse_unit', depth: 1, only: true });
    }
    // Only the sentence that asks is weighed.
    expect(parse('parse_unit fails on empty input. Who calls it?')?.only).toBe(true);
    expect(parse('Who calls parse_unit? Do they handle an empty result from callers?')?.only).toBe(false);
  });

  it('takes a plain word for the symbol only where it can be nothing else', () => {
    for (const prose of each(`which functions open files|callers that open files|which callers open a file|calls to open files|impact of open files on callers|who calls to open the file|which methods open callers|open calls per file
      what can reach an open port|open questions about the call graph|usages of the word open in comments|which modules open every file callers need`)) {
      expect(parse(prose), prose).toBeNull();
    }
    // Next to these words it is the symbol whatever else is asked, also when it is an everyday word.
    expect(parse('callers of open that pass null')).toEqual({ symbol: 'open', depth: 1, only: false });
    expect(parse('who calls find')).toEqual({ symbol: 'find', depth: 1, only: true });
    expect(parse('which functions call `find`')).toEqual({ symbol: 'find', depth: 1, only: true });
    expect(parse('which functions call find()')).toEqual({ symbol: 'find', depth: 1, only: true });
    expect(parse('find callers of parse_unit')).toEqual({ symbol: 'parse_unit', depth: 1, only: true });
  });

  it.each(['open.*parse_unit', 'open.*close', 'parse_unit.*loadUser'])('does not answer for one of two names (%s)', (names) => {
    const [first, second] = names.split('.*');
    for (const joined of [`${first} and ${second}`, `${first}, ${second}`, `${second} or ${first}`, `${second} dan ${first}`]) {
      expect(parse(`who calls ${joined}`), joined).toBeNull();
      expect(parse(`callers of ${joined}`), joined).toBeNull();
    }
  });

  it('finds the plain word next to the path of its file', () => {
    for (const query of ['who opens render in src/view.ts', 'who opens `render` from src/view.ts', 'render (src/view.ts)', 'render src/view.ts', 'render() in `src/view.ts`', 'render di src/view.ts']) {
      expect(wordBeforePath(query), query).toBe('render');
    }
    expect(wordBeforePath('who calls render')).toBeNull();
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
    'calls inside parse_unit',
    'what parse_unit references',
    'what does parse_unit call and who calls parse_unit',
    'call path from render to parse_unit',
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

  it('reads the file in every usual notation', async () => {
    for (const query of ['who calls parseUnit (src/unit.ts)?', 'callers of src/unit.ts:parseUnit', 'src/unit.ts::parseUnit callers', 'parseUnit in src/unit.ts: who calls it?', 'who calls parseUnit, defined in src/unit.ts:1?']) {
      const text = await explore(query);
      expect(text, query).toMatch(/^\*\*Callers of parseUnit \(9 found\)/);
      expect(text, query).not.toContain('otherCaller');
    }
    for (const query of ['callers of open (src/door.ts)', 'src/door.ts:open callers', 'I will change the plain function open in src/door.ts, who calls it and is that all?']) {
      const text = await explore(query);
      expect(text, query).toMatch(/\*\*Callers of open \(1 found\)/);
    }
  });

  it('gives the whole caller list and the source when the question needs both', async () => {
    const text = await explore('callers of parseUnit in src/unit.ts that pass an empty string');
    expect(text).toContain('**Exploration:');
    expect(text).toContain('**Callers of parseUnit (9 found)**');
    for (let i = 0; i < 9; i++) expect(text).toContain(`direct${i} (function)`);
    expect(text.indexOf('**Callers of')).toBeLessThan(text.indexOf('**Source Code**'));
    expect(text).toContain('export function parseUnit(text: string) { return text.length; }');
    expect(text).toContain('For source, query explore with the names you need.');
    expect(text.length).toBeLessThanOrEqual(25_000);
  });

  it('says when callers continue beyond the levels it followed', async () => {
    expect(await explore('callers of parseUnit in src/unit.ts within 1 level')).not.toContain('beyond level');
    expect(await explore('transitive callers of open in src/door.ts')).toMatch(/2 within 5 levels(?![^]*beyond level)/);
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
