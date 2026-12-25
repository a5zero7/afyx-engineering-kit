/** Calls in template literals, with type arguments, and through re-exported namespaces. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { AfyxGraph } from '../src';
import { extractNativeFacts } from '../src/extraction/native/fact-extractor';
import { scanSource } from '../src/extraction/native/scanner';

const calls = (source: string, file = 'a.ts', language: 'typescript' | 'javascript' = 'typescript') =>
  extractNativeFacts(file, source, language).unresolvedReferences
    .filter((ref) => ref.referenceKind === 'calls')
    .map((ref) => `${ref.referenceName}@${ref.line}:${ref.column}`);

describe('template literals', () => {
  it('reads calls inside substitutions at their own position', () => {
    expect(calls('function f(a) {\n  return `x ${join(a)} y\n${ util.show(a) }`;\n}\n')).toEqual(['join@2:14', 'util.show@3:3']);
  });
  it('reads nested templates, strings, comments and regular expressions', () => {
    const source = 'function f(a) {\n  return `${a.map((x) => `<${one(x)}>`).join("}`")} ${two(/[`}]/, "\\"}") /* } */} ${{ k: three() }.k}`;\n}\nfunction g() { four(); }\n';
    const names = calls(source).map((call) => call.split('@')[0]);
    for (const name of ['a.map', 'one', 'two', 'three', 'four']) expect(names.filter((n) => n === name)).toHaveLength(1);
  });
  it('finds the end of an expression past braces that are not code', () => {
    for (const inner of ['`}` + f(a)', 's.replace(/[/}]/, "") + f(a)', '/* } */ f(a)', '"}" + f(a)', '// }\n f(a)']) {
      const names = calls(`function g(a, s) {\n  return \`\${${inner}} no()\`;\n}\nfunction h() { after(); }\n`).map((call) => call.split('@')[0]);
      expect(names.filter((name) => name !== 's.replace'), inner).toEqual(expect.arrayContaining(['f', 'after']));
      expect(names, inner).not.toContain('no');
    }
  });
  it('keeps positions exact in a nested template', () => {
    expect(calls('function g(b) {\n  return `${a(`${b(1)}`)}`;\n}\n').sort()).toEqual(['a@2:12', 'b@2:17']);
  });
  it('leaves escaped substitutions, plain text and keywords alone', () => {
    expect(calls('function f() {\n  return `\\${no()} nope() ${typeof (1)}`;\n}\n')).toEqual([]);
  });
  it('keeps the plain reading of an unterminated template', () => {
    const scan = scanSource('const a = `x ${ b `; c();', { javascriptRegex: true });
    expect(scan.tokens.map((token) => token.text)).toContain('c');
  });
  it('stays fast and does not fail on deep or unclosed templates', () => {
    const started = Date.now();
    for (const source of ['`${'.repeat(20000), '`${'.repeat(20000) + 'f()' + '}`'.repeat(20000), '`${ a \n'.repeat(20000)]) {
      expect(() => calls(source)).not.toThrow();
    }
    expect(Date.now() - started).toBeLessThan(5000);
  });
  it('assigns the call to the enclosing function', () => {
    const { nodes, unresolvedReferences } = extractNativeFacts('a.ts', 'export function f() { return `${g()}`; }\n', 'typescript');
    const ref = unresolvedReferences.find((r) => r.referenceName === 'g' && r.referenceKind === 'calls');
    expect(nodes.find((node) => node.id === ref?.fromNodeId)?.name).toBe('f');
  });
});

describe('calls with type arguments', () => {
  it('reads simple, nested and object type arguments', () => {
    const names = calls('function f(a) {\n  one<T>(a);\n  two<Map<string, Set<T>>>(a);\n  util.three<{ a: string; b: () => void }>(a);\n  four<string[]>(a);\n}\n').map((call) => call.split('@')[0]);
    expect(names).toEqual(expect.arrayContaining(['one', 'two', 'util.three', 'four']));
  });
  it('does not read comparisons, declarations or JavaScript as such calls', () => {
    expect(calls('function f(a, b, c) {\n  if (a < b && c > (1)) return 1;\n  return a <b> (c);\n}\n')).toEqual([]);
    expect(calls('function f(a, b, c) {\n  return a <b>(c);\n}\n')).toEqual([]);
    expect(calls('function f(a, b, c) {\n  return a<b> (c);\n}\n')).toEqual([]);
    expect(calls('function f() {\n  return { make<T>(x: T) { return x; }, plain<T>(x: T): T { return x; } };\n}\n')).toEqual([]);
    expect(calls('function f(a, k) {\n  switch (k) { case one<T>(a): return k ? two<T>(a) : 0; }\n}\n').map((call) => call.split('@')[0])).toEqual(['one', 'two']);
    expect(calls('interface I {\n  make<T>(x: T): T;\n}\nabstract class B {\n  abstract make<T>(x: T): T;\n}\n')).toEqual([]);
    expect(calls('class A {\n  make<T>(x: T) { return x; }\n}\nfunction g<T>(x: T) { return x; }\n')).toEqual([]);
    expect(calls('function f(a, b, c) {\n  return h(a<b, c>(1));\n}\n', 'a.js', 'javascript').map((call) => call.split('@')[0])).toEqual(['h']);
  });
});

const FILES: Record<string, string> = {
  'core/util.ts': 'export function join(a: string[]) { return a.length; }\nexport /*@__PURE__*/ function derive<T>(a: T) { return a; }\n',
  'core/regexes.ts': 'export function date() { return 1; }\n',
  'core/checks.ts': 'export function _gte() { return 1; }\n',
  'core/index.ts': 'export * as util from "./util";\nexport * as regexes from "./regexes";\nexport { _gte as gte } from "./checks";\n',
  'schemas.ts': 'export function date() { return 2; }\n',
  'external.ts': 'export * from "./schemas";\nexport * as core from "./core/index";\n',
  'index.ts': 'import * as z from "./external";\nexport { z, z as zed };\nexport default z;\n',
  'other.ts': 'export function join() { return 0; }\nexport function gte() { return 0; }\nexport function derive() { return 0; }\n',
  'app.ts': [
    'import { util } from "./core/index";', 'import * as core from "./core/index";', 'import { z } from "./index";', 'import y, { zed } from "./index";', '',
    'export function direct(a: string[]) { return `${util.join(a)}`; }',
    'export function generic() { return util.derive<number>(1); }',
    'export function named() { return core.gte(); }',
    'export function nested(a: string[]) { return core.util.join(a); }',
    'export function wrapped() { return z.date(); }',
    'export function byDefault() { return y.date(); }',
    'export function renamed() { return zed.date(); }',
    'export function untyped(a: any) { return a.util.join(1); }',
    'export function second() { return core.regexes.date(); }',
    'export function absent() { return core.date(); }', '',
  ].join('\n'),
};

describe('re-exported namespaces', () => {
  let dir: string;
  let graph: AfyxGraph;
  const callers = (name: string, file: string): string[] =>
    graph.getCallers(graph.getNodesByName(name).find((node) => node.filePath === file)!.id)
      .filter(({ edge }) => edge.kind === 'calls').map(({ node }) => node.name).sort();

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'afyx-graph-ts-forms-'));
    for (const [name, text] of Object.entries(FILES)) {
      fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
      fs.writeFileSync(path.join(dir, name), text);
    }
    graph = await AfyxGraph.init(dir);
    await graph.indexAll();
  });
  afterAll(() => {
    graph?.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('follows `export * as ns` and a named re-export', () => {
    expect(callers('join', 'core/util.ts')).toEqual(['direct', 'nested']);
    expect(callers('derive', 'core/util.ts')).toEqual(['generic']);
    expect(callers('_gte', 'core/checks.ts')).toEqual(['named']);
  });
  it('follows an imported namespace that is exported again', () => {
    expect(callers('date', 'schemas.ts')).toEqual(['byDefault', 'renamed', 'wrapped']);
  });
  it('does not lend a namespace\'s members to its module', () => {
    expect(callers('date', 'core/regexes.ts')).toEqual(['second']);
    for (const name of ['join', 'gte', 'derive']) expect(callers(name, 'other.ts')).toEqual([]);
  });
});
