/**
 * JS/TS method calls resolve from what the receiver IS, not from what it is
 * called. `tableCache.get()` on a module-level `new WeakMap()` used to become a
 * caller of the project's own `LRUCache.get` because both contain "cache".
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { AfyxGraph } from '../src';

const CLASSES = `
export class LRUCache<K, V> {
  get(key: K): V | undefined { return undefined; }
  set(key: K, value: V): void {}
}
export class Settings {
  get(key: string): string { return key; }
  set(key: string, value: string): void {}
}
export class Adapter { map(input: string): string { return input; } }
export class Daemon { now(): number { return 0; } }
export class SourceReader { existsSync(file: string): boolean { return !!file; } }
export class UserRepo { find(id: string): string { return id; } }
export class Walker { getCallers(id: string): string { return id; } }
`;

describe('JS/TS receiver bindings', () => {
  let dir: string;
  let cg: AfyxGraph | undefined;

  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'afyx-js-receiver-')); });
  afterEach(() => {
    cg?.close();
    cg = undefined;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  /** Qualified names of the project methods `caller` calls in main.ts. */
  async function calls(main: string, callers: string[]): Promise<Record<string, string[]>> {
    fs.writeFileSync(path.join(dir, 'classes.ts'), CLASSES);
    fs.writeFileSync(path.join(dir, 'main.ts'), main);
    cg = await AfyxGraph.init(dir, { index: true });
    cg.resolveReferences();
    return Object.fromEntries(callers.map((name) => {
      const node = cg!.getNodesByName(name).find((n) => n.kind === 'function' && n.filePath === 'main.ts');
      expect(node, name).toBeDefined();
      return [name, cg!.getCallees(node!.id)
        .filter(({ edge, node: target }) => edge.kind === 'calls' && target.kind === 'method')
        .map(({ node: target }) => target.qualifiedName).sort()];
    }));
  }

  it('keeps built-in collections declared outside the caller off project methods', async () => {
    expect(await calls(`
const tableCache = new WeakMap<object, string>();
const bridgeCache: Map<string, string> = new Map();
const LIMIT = 4;
export function moduleLevel(key: object) { return tableCache.get(key); }
export function annotated(key: string) {
  if (bridgeCache.size > LIMIT) {
    bridgeCache.set(key, key);
  }
  return bridgeCache.get(key);
}
export function outer(keys: string[]) {
  const taskCache = new Map<string, string>();
  function inner(key: string) { taskCache.set(key, key); return taskCache.get(key); }
  return keys.length ? inner(keys[0]!) : '';
}
`, ['moduleLevel', 'annotated', 'inner'])).toEqual({ moduleLevel: [], annotated: [], inner: [] });
  });

  it('resolves project types declared outside the caller', async () => {
    expect(await calls(`
import { LRUCache, Settings } from './classes';
const nodes = new LRUCache<string, string>();
const options: Settings = new Settings();
export function moduleLevel() { nodes.set('a', 'b'); return nodes.get('a'); }
export function annotated() { return options.get('a'); }
export function outer() {
  const seen = new LRUCache<string, string>();
  function inner() { return seen.get('a'); }
  return inner();
}
`, ['moduleLevel', 'annotated', 'inner'])).toEqual({
      moduleLevel: ['LRUCache::get', 'LRUCache::set'],
      annotated: ['Settings::get'],
      inner: ['LRUCache::get'],
    });
  });

  it('lets the nearest declaration win over a same-named outer one', async () => {
    expect(await calls(`
import { LRUCache } from './classes';
const cache = new Map<string, string>();
export function typedParameter(cache: LRUCache<string, string>) { return cache.get('a'); }
export function ownLocal() { const cache = new LRUCache<string, string>(); return cache.get('a'); }
export function outer() {
  const cache = new LRUCache<string, string>();
  function inner() { return cache.get('a'); }
  return inner();
}
export function sibling() {
  function other() { const cache = new LRUCache<string, string>(); return cache; }
  function reader() { return cache.get('a'); }
  return [other(), reader()];
}
`, ['typedParameter', 'ownLocal', 'inner', 'reader'])).toEqual({
      typedParameter: ['LRUCache::get'],
      ownLocal: ['LRUCache::get'],
      inner: ['LRUCache::get'],
      reader: [],
    });
  });

  it('does not take a type from an outer declaration that may be shadowed', async () => {
    // Untyped here, so the receiver-name heuristic still applies as before; the
    // outer Map must not be used as proof that the call is external.
    expect(await calls(`
const cache = new Map<string, string>();
export function parameter(cache) { return cache.get('a'); }
export function destructured(options) { const { cache } = options; return cache.get('a'); }
export function callback(all) { return all.forEach((cache) => { cache.get('a'); }); }
`, ['parameter', 'destructured', 'callback'])).toEqual({
      parameter: ['LRUCache::get'],
      destructured: ['LRUCache::get'],
      callback: ['LRUCache::get'],
    });
  });

  it('declines runtime globals and imports from outside the project', async () => {
    expect(await calls(`
import * as fs from 'fs';
import { existsSync as sync } from 'node:fs';
export function stamp() { return Date.now(); }
export function onDisk(file: string) { return fs.existsSync(file) || sync(file); }
`, ['stamp', 'onDisk'])).toEqual({ stamp: [], onDisk: [] });
  });

  it('treats require() as an import and reads module bindings from class methods', async () => {
    fs.writeFileSync(path.join(dir, 'helpers.js'), `
export class LRUCache { get(key) { return key; } set(key, value) {} }
export class Settings { get(key) { return key; } set(key, value) {} }
export class SourceReader { existsSync(file) { return !!file; } }
`);
    fs.writeFileSync(path.join(dir, 'legacy.js'), `
const fs = require('fs');
const seenCache = new Map();
class Reader {
  load(file) { seenCache.set(file, 1); return fs.existsSync(file) && seenCache.get(file); }
}
[1].map((fs) => fs);
`);
    await calls('export const unused = 1;\n', []);
    const load = cg!.getNodesByName('load').find((n) => n.filePath === 'legacy.js')!;
    expect(load).toBeDefined();
    expect(cg!.getCallees(load.id).filter(({ edge }) => edge.kind === 'calls')).toEqual([]);
  });

  it('still resolves a project value that reuses a global or package name', async () => {
    expect(await calls(`
import * as fs from 'fs';
import { Daemon, SourceReader } from './classes';
export function stamp() { const Date = new Daemon(); return Date.now(); }
export function onDisk(fs: SourceReader) { return fs.existsSync('a'); }
export const keep = fs;
`, ['stamp', 'onDisk'])).toEqual({ stamp: ['Daemon::now'], onDisk: ['SourceReader::existsSync'] });
  });

  it('needs more than a built-in method name to link an untyped receiver', async () => {
    expect(await calls(`
export function builtin(rows) { return rows.map(String); }
export function related(userRepo) { return userRepo.find('a'); }
export function projectOnly(graph) { return graph.getCallers('a'); }
`, ['builtin', 'related', 'projectOnly'])).toEqual({
      builtin: [],
      related: ['UserRepo::find'],
      projectOnly: ['Walker::getCallers'],
    });
  });

  it('drops the edge when a module-level declaration changes to a built-in', async () => {
    const main = (type: string) => `
import { LRUCache } from './classes';
const cache = new ${type}<string, string>();
export function read() { return cache.get('a'); }
export type Keep = LRUCache<string, string>;
`;
    expect(await calls(main('LRUCache'), ['read'])).toEqual({ read: ['LRUCache::get'] });
    fs.writeFileSync(path.join(dir, 'main.ts'), main('Map'));
    await cg!.sync();
    const read = cg!.getNodesByName('read').find((n) => n.kind === 'function')!;
    expect(cg!.getCallees(read.id).filter(({ edge }) => edge.kind === 'calls')).toEqual([]);
  });
});
