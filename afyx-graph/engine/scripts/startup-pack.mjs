/**
 * dist/startup-pack.js: every module the CLI can load, in one file.
 *
 * Node looks up, opens and reads one module at a time. Starting the engine
 * takes about 300 of them, 0.3 s on Windows, and the shared daemon starts inside
 * a session's first tool call. So the build also writes the compiled modules,
 * unchanged, into one file, and makes dist/bin/afyx-graph.js load that file.
 *
 * The separate files stay for worker threads and library users. Everything
 * reachable from the CLI is in the pack: a module read from disk by a packed one
 * would bring its own second copy of shared state.
 *
 * A plain `tsc` run replaces the loader with the compiled CLI again, so a
 * development build runs its own files and never an older pack.
 */
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, posix } from 'node:path';

const PACK = 'startup-pack.js';
const ENTRY = 'bin/afyx-graph.js';
/** Read from disk before the pack: it records the parent process, which must not wait (#1185). */
const FIRST = 'mcp/early-ppid.js';

const LOADER = `#!/usr/bin/env node
'use strict';
// Written by scripts/startup-pack.mjs. The compiled CLI is in ../${PACK}.
require('../${FIRST}');
try {
  if (process.env.AFYX_GRAPH_STATE_DIR === undefined) require('node:module').enableCompileCache?.();
} catch { /* the cache is best effort */ }
require('../${PACK}')('${ENTRY}');
`;

const HEAD = `'use strict';
// Written by scripts/startup-pack.mjs: the modules of this directory, as compiled.
const path = require('node:path');
const fromDisk = require;
const loaded = new Map();

function load(name) {
  const known = loaded.get(name);
  if (known) return known.exports;
  const module = { id: name, exports: {} };
  loaded.set(name, module);
  const file = path.join(__dirname, name);
  const require = (request) => {
    if (!request.startsWith('.')) return fromDisk(request);
    const target = path.posix.join(path.posix.dirname(name), request);
    const packed = [target, target + '.js', target + '/index.js'].find((candidate) => Object.hasOwn(modules, candidate));
    return packed ? load(packed) : fromDisk(path.resolve(path.dirname(file), request));
  };
  try {
    modules[name].call(module.exports, module.exports, require, module, file, path.dirname(file));
  } catch (error) {
    loaded.delete(name);
    throw error;
  }
  return module.exports;
}
module.exports = load;

// In parentheses so that V8 compiles each module with the file and keeps it in the compile cache.
const modules = {
`;
const opening = (name) => `${JSON.stringify(name)}: (function (exports, require, module, __filename, __dirname) {`;
const CLOSING = '\n}), // end of module\n';
const TAIL = '};\n';

/** A module as the pack holds it: a shebang is only valid, and a source map only right, in the file itself. */
function packable(code) {
  return code.replace(/^#!.*/, '').replace(/\n\/\/# sourceMappingURL=.*\s*$/, '');
}

/** The pack for the modules in `dist`, with `entryCode` as the CLI. */
function packText(dist, entryCode) {
  const modules = new Map([[ENTRY, packable(entryCode)]]);
  const read = (name) => packable(readFileSync(join(dist, name), 'utf8'));
  for (const [name, code] of modules) { // grows while it is walked
    for (const [, , request] of code.matchAll(/\brequire\((["'])(\.[^"'\n]*)\1\)/g)) {
      const target = posix.join(posix.dirname(name), request);
      const found = [target, `${target}.js`, `${target}/index.js`]
        .find((candidate) => candidate.endsWith('.js') && existsSync(join(dist, candidate)));
      if (found && found !== FIRST && !modules.has(found)) modules.set(found, read(found));
    }
  }
  const [entry, ...rest] = [...modules].map(([name, code]) => opening(name) + code + CLOSING);
  return HEAD + entry + rest.sort().join('') + TAIL;
}

/** Turn a compiled `dist` into one that starts from a pack. */
export function writeStartupPack(dist) {
  const entry = join(dist, ENTRY);
  writeFileSync(join(dist, PACK), packText(dist, readFileSync(entry, 'utf8')), 'utf8');
  writeFileSync(entry, LOADER, 'utf8');
  rmSync(`${entry}.map`, { force: true });
}

/**
 * Whether `dist` starts from a pack. Throws when it does and the pack is not
 * exactly the modules next to it.
 */
export function verifyStartupPack(dist) {
  if (readFileSync(join(dist, ENTRY), 'utf8') !== LOADER) return false;
  const pack = existsSync(join(dist, PACK)) ? readFileSync(join(dist, PACK), 'utf8') : '';
  const start = HEAD.length + opening(ENTRY).length;
  const entryCode = pack.slice(start, pack.indexOf(CLOSING, start));
  if (pack !== packText(dist, entryCode)) throw new Error(`dist/${PACK} does not match the compiled modules`);
  return true;
}
