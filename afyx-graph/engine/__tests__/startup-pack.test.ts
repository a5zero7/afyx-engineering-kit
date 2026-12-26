import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
// The production helper is plain ESM so the release scripts can run it directly.
// @ts-expect-error JavaScript module has no declaration file.
import { verifyStartupPack, writeStartupPack } from '../scripts/startup-pack.mjs';

const MODULES: Record<string, string> = {
  'mcp/early-ppid.js': '"use strict"; globalThis.order = ["ppid"]; exports.instance = {};',
  'bin/afyx-graph.js': `#!/usr/bin/env node
"use strict";
globalThis.order.push("cli");
const ppid = require("../mcp/early-ppid");
const a = require("../a"), dir = require("../dir");
const failures = [];
for (const load of [() => require("../throws"), () => require("../throws"), () => require("../missing")]) {
  try { load(); } catch (error) { failures.push(error.code || error.message); }
}
Promise.resolve().then(() => require("../lazy")).then((lazy) => console.log(JSON.stringify({
  strict: (function () { return this === undefined; })(), order: globalThis.order, samePpid: ppid.instance === a.ppid.instance,
  cycle: a.fromB(), dir: dir.name, file: __filename, where: a.where, json: a.version, lazy: lazy.name, failures, args: process.argv.slice(2),
})));
//# sourceMappingURL=afyx-graph.js.map`,
  'a.js': `"use strict";
exports.early = "early";
const b = require("./b");
exports.ppid = require("./mcp/early-ppid.js");
exports.fromB = () => b.read();
exports.where = [__dirname, __filename];
exports.version = require("../package.json").version;
//# sourceMappingURL=a.js.map`,
  'b.js': '"use strict"; const a = require("./a"); const seen = Object.keys(a); exports.read = () => [seen, typeof a.fromB];',
  'dir/index.js': 'exports.name = require("node:path").basename(__dirname);',
  'lazy.js': 'exports.name = "lazy";',
  'throws.js': 'globalThis.thrown = (globalThis.thrown || 0) + 1; throw new Error("load " + globalThis.thrown);',
};

describe('startup pack', () => {
  let root: string;
  let dist: string;
  const put = (name: string, text: string) => {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), text);
  };
  const run = () => {
    const result = spawnSync(process.execPath, [join(dist, 'bin', 'afyx-graph.js'), 'one', 'two'], { encoding: 'utf8' });
    expect(result.stderr).toBe('');
    return JSON.parse(result.stdout);
  };

  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'afyx-pack-'))); // Node names a program by its real path
    dist = join(root, 'dist');
    put('package.json', '{"version":"9.8.7"}');
    for (const [name, code] of Object.entries(MODULES)) put(`dist/${name}`, code);
    put('dist/bin/afyx-graph.js.map', '{}');
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it('runs the same program from one file', () => {
    const cli = readFileSync(join(dist, 'bin/afyx-graph.js'), 'utf8');
    // The loader reads early-ppid first; the compiled CLI does so in its first import.
    writeFileSync(join(dist, 'bin/afyx-graph.js'), cli.replace('"use strict";', '"use strict"; require("../mcp/early-ppid");'));
    const separate = run();
    expect(verifyStartupPack(dist)).toBe(false);

    writeStartupPack(dist);
    expect(verifyStartupPack(dist)).toBe(true);
    for (const name of ['a', 'b', 'lazy', 'throws', 'dir/index']) rmSync(join(dist, `${name}.js`));
    expect(run()).toEqual(separate);
    expect(separate).toMatchObject({
      strict: true, order: ['ppid', 'cli'], samePpid: true, cycle: [['early'], 'function'], dir: 'dir', json: '9.8.7', lazy: 'lazy',
      failures: ['load 1', 'load 2', 'MODULE_NOT_FOUND'], args: ['one', 'two'],
      file: join(dist, 'bin', 'afyx-graph.js'), where: [dist, join(dist, 'a.js')],
    });
    expect(existsSync(join(dist, 'bin/afyx-graph.js.map'))).toBe(false);
  });

  it.each([
    ['a module that was compiled again', () => appendFileSync(join(dist, 'b.js'), '\nexports.more = 1;\n')],
    ['a changed pack', () => appendFileSync(join(dist, 'startup-pack.js'), '\n')],
    ['a missing pack', () => rmSync(join(dist, 'startup-pack.js'))],
  ])('rejects %s', (_name, damage) => {
    writeStartupPack(dist);
    damage();
    expect(() => verifyStartupPack(dist)).toThrow(/does not match the compiled modules/);
  });

  it('is out of use after a plain compile', () => {
    writeStartupPack(dist);
    put('dist/bin/afyx-graph.js', MODULES['bin/afyx-graph.js']);
    expect(verifyStartupPack(dist)).toBe(false);
  });
});
