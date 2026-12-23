/**
 * AFYX Engineering Kit - JavaScript and TypeScript Builtin Classifications
 *
 * Provides authoritative definitions for standard global symbols, runtime objects,
 * and primitive types to filter out standard library calls from internal project graphs.
 */

/** Standard runtime global symbols and built-in constructor names. */
export const JS_BUILT_INS: ReadonlySet<string> = new Set<string>([
  'console',
  'window',
  'document',
  'global',
  'process',
  'Promise',
  'Array',
  'Object',
  'String',
  'Number',
  'Boolean',
  'Date',
  'Math',
  'JSON',
  'RegExp',
  'Error',
  'Map',
  'Set',
  'WeakMap',
  'WeakSet',
  'setTimeout',
  'setInterval',
  'clearTimeout',
  'clearInterval',
  'fetch',
  'require',
  'module',
  'exports',
  '__dirname',
  '__filename',
]);

/**
 * Methods the language itself (ES2023) defines on strings, arrays, collections,
 * regular expressions, promises, functions, dates and numbers. A fixed list, not
 * the running engine's prototypes, so an index does not depend on the Node version.
 */
export const JS_BUILT_IN_METHODS: ReadonlySet<string> = new Set<string>([
  // String
  'charAt', 'charCodeAt', 'codePointAt', 'endsWith', 'localeCompare', 'match', 'matchAll', 'normalize',
  'padEnd', 'padStart', 'repeat', 'replace', 'replaceAll', 'search', 'split', 'startsWith', 'substring',
  'substr', 'toLowerCase', 'toUpperCase', 'toLocaleLowerCase', 'toLocaleUpperCase', 'trim', 'trimStart', 'trimEnd',
  // Array (several shared with String and the typed arrays)
  'at', 'concat', 'copyWithin', 'entries', 'every', 'fill', 'filter', 'find', 'findIndex', 'findLast',
  'findLastIndex', 'flat', 'flatMap', 'forEach', 'includes', 'indexOf', 'join', 'keys', 'lastIndexOf', 'map',
  'pop', 'push', 'reduce', 'reduceRight', 'reverse', 'shift', 'slice', 'some', 'sort', 'splice',
  'toReversed', 'toSorted', 'toSpliced', 'unshift', 'values', 'with',
  // Map, Set, WeakMap, WeakSet
  'add', 'clear', 'delete', 'get', 'has', 'set',
  // RegExp, Promise, Function
  'exec', 'test', 'then', 'catch', 'finally', 'apply', 'bind', 'call',
  // Object, Date, Number
  'hasOwnProperty', 'isPrototypeOf', 'propertyIsEnumerable', 'toLocaleString', 'toString', 'valueOf',
  'getTime', 'toISOString', 'toJSON', 'toLocaleDateString', 'toLocaleTimeString', 'toFixed', 'toPrecision', 'toExponential',
]);

/** Canonical TypeScript language primitive types. */
export const TS_PRIMITIVE_TYPES: ReadonlySet<string> = new Set<string>([
  'string',
  'number',
  'boolean',
  'bigint',
  'symbol',
  'void',
  'undefined',
  'null',
  'never',
  'unknown',
  'any',
  'object',
]);
