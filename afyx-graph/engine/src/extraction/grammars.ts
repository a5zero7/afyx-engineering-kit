/**
 * Language detection and native extraction support.
 *
 * Production extraction is Afyx-native. This module intentionally owns no
 * parser runtime, grammar cache, or grammar asset resolution.
 */

import { LANGUAGES, Language } from '../types';
import { isOdooAccessCsv } from './odoo';
import { isConfigFile } from './config-extractor';
import { isDockerRelatedFile } from './docker-extractor';
import { isCicdFile } from './cicd-extractor';
import { isSqlFile } from './sql-extractor';
import { isOpenApiFile } from './openapi-extractor';
import { isKubernetesFile } from './k8s-extractor';
import { isGraphQLFile } from './graphql-extractor';
import { isProtobufFile } from './protobuf-extractor';
import { isTerraformFile } from './terraform-extractor';
import { isAnsibleFile } from './ansible-extractor';
import { isSchemaFile } from './schema-extractor';

/**
 * File extension to Language mapping
 */
export const EXTENSION_MAP: Record<string, Language> = {
  // Universal file catalog entries. These are metadata-only: no Markdown/JSON
  // prose or values enter structural nodes or FTS. Shopify template JSON keeps
  // its existing Liquid route through isShopifyLiquidJson() below.
  '.md': 'markdown',
  '.markdown': 'markdown',
  '.json': 'json',
  '.ts': 'typescript',
  '.tsx': 'tsx',
  // ESM/CJS TypeScript module extensions — parsed as TS (no JSX). (#366)
  '.mts': 'typescript',
  '.cts': 'typescript',
  // ArkTS (HarmonyOS / OpenHarmony) — a TypeScript superset with declarative
  // UI (`@Component struct` + `build()`). Own grammar (a tree-sitter-typescript
  // -style fork); plain `.ts` in an ArkTS project stays TypeScript. (#648)
  '.ets': 'arkts',
  '.js': 'javascript',
  '.mjs': 'javascript',
  '.cjs': 'javascript',
  // SAP HANA XS Classic server-side JavaScript. (#556)
  '.xsjs': 'javascript',
  '.xsjslib': 'javascript',
  '.jsx': 'jsx',
  '.py': 'python',
  '.sh': 'shell',
  '.bash': 'shell',
  '.zsh': 'shell',
  '.ps1': 'powershell',
  '.psm1': 'powershell',
  '.psd1': 'powershell',
  '.pyw': 'python',
  '.go': 'go',
  '.rs': 'rust',
  '.java': 'java',
  '.c': 'c',
  '.h': 'c', // Could also be C++, defaulting to C
  '.cpp': 'cpp',
  '.cc': 'cpp',
  '.cxx': 'cpp',
  '.hpp': 'cpp',
  '.hxx': 'cpp',
  '.cs': 'csharp',
  // ASP.NET Razor / Blazor markup — custom RazorExtractor (links @model/@inject/
  // component tags to their C# types; markup isn't a tree-sitter grammar).
  '.cshtml': 'razor',
  '.razor': 'razor',
  '.php': 'php',
  // Drupal-specific PHP file extensions
  '.module': 'php',
  '.install': 'php',
  '.theme': 'php',
  '.inc': 'php',
  // YAML (used for Drupal routing files; no symbol extraction, file-level tracking only)
  '.yml': 'yaml',
  '.yaml': 'yaml',
  // Twig templates (file-level tracking only, no symbol extraction)
  '.twig': 'twig',
  '.rb': 'ruby',
  '.rake': 'ruby',
  '.swift': 'swift',
  '.kt': 'kotlin',
  '.kts': 'kotlin',
  '.dart': 'dart',
  '.liquid': 'liquid',
  '.svelte': 'svelte',
  '.vue': 'vue',
  '.astro': 'astro',
  '.r': 'r',
  '.pas': 'pascal',
  '.dpr': 'pascal',
  '.dpk': 'pascal',
  '.lpr': 'pascal',
  '.dfm': 'pascal',
  '.fmx': 'pascal',
  '.scala': 'scala',
  '.sc': 'scala',
  '.lua': 'lua',
  '.luau': 'luau',
  '.m': 'objc',
  '.mm': 'objc',
  '.sol': 'solidity',
  // CFML: .cfc/.cfm parse with the tag-aware `cfml` grammar (custom CfmlExtractor
  // dialect-switches to cfscript for bare-script content); .cfs is pure CFScript.
  '.cfc': 'cfml',
  '.cfm': 'cfml',
  '.cfs': 'cfscript',
  // Metal Shading Language ≈ C++14: the C++ grammar extracts its functions,
  // structs, and calls. MSL-specific `[[attribute]]` annotations are blanked
  // pre-parse for `.metal` files (see blankMetalAttributes in c-cpp.ts). (#1121)
  '.metal': 'cpp',
  // CUDA ≈ C++ plus execution-space specifiers (`__global__` …) and
  // `<<<grid, block>>>` kernel-launch syntax: the C++ grammar extracts its
  // functions/structs/classes/calls once blankCudaConstructs (pre-parse; gated
  // by these extensions OR by content for CUDA living in `.h`/`.hpp` headers —
  // see c-cpp.ts) blanks the CUDA-only tokens. (#387)
  '.cu': 'cpp',
  '.cuh': 'cpp',
  '.nix': 'nix',
  // XML: file-level tracking; the MyBatis extractor matches `<mapper namespace="...">`
  // shape and emits SQL-statement nodes (other XML returns empty).
  '.xml': 'xml',
  // COBOL: programs (.cbl/.cob) and copybooks (.cpy). Vendored grammar
  // (patched yutaro-sakamoto/tree-sitter-cobol) handles fixed-format column
  // rules, EXEC CICS/SQL blocks, and standalone copybook fragments.
  '.cbl': 'cobol',
  '.cob': 'cobol',
  '.cobol': 'cobol',
  '.cpy': 'cobol',
  // Track C Wave 3B Polyglot Language Expansion (AFYX-225 & AFYX-226)
  '.groovy': 'groovy',
  '.gvy': 'groovy',
  '.gy': 'groovy',
  '.gsh': 'groovy',
  '.ex': 'elixir',
  '.exs': 'elixir',
  '.zig': 'zig',
  '.fs': 'fsharp',
  '.fsi': 'fsharp',
  '.fsx': 'fsharp',
  '.clj': 'clojure',
  '.cljs': 'clojure',
  '.cljc': 'clojure',
  '.edn': 'clojure',
  '.hs': 'haskell',
  '.lhs': 'haskell',
  '.ml': 'ocaml',
  '.mli': 'ocaml',
  '.jl': 'julia',
  '.pl': 'perl',
  '.pm': 'perl',
  '.t': 'perl',
  // VB.NET: Afyx-native scanner/fact extraction for the bounded semantic
  // contract; no external parser grammar participates in production routing.
  '.vb': 'vbnet',
  // Erlang: modules (.erl) and header files (.hrl). Vendored WhatsApp/
  // tree-sitter-erlang grammar (the ELP grammar).
  '.erl': 'erlang',
  '.hrl': 'erlang',
  // escripts parse natively — the grammar has a first-class `shebang` node.
  // (`.app`/`.app.src` resource files route via isErlangAppFile below: their
  // last-dot extension is too generic for this map.)
  '.escript': 'erlang',
  // Spring config: `application.properties` / `application-*.properties`. Same
  // shape as the `.yml` variants — the YAML/properties extractor emits one node
  // per leaf key, and the Spring resolver links `@Value("${k}")` references.
  '.properties': 'properties',
  // GraphQL SDL & documents
  '.graphql': 'json',
  '.gql': 'json',
  // Protocol Buffers
  '.proto': 'properties',
  // Apache Avro
  '.avsc': 'json',
  // Terraform / OpenTofu / HCL config — tree-sitter-terraform dialect of HCL.
  '.tf': 'terraform',
  '.tfvars': 'terraform',
  '.tofu': 'terraform',
  // SQL schema & queries
  '.sql': 'cfquery',
  // Configuration formats
  '.toml': 'properties',
  '.ini': 'properties',
};

/**
 * Whether a file is one Afyx Graph can parse, based purely on its extension.
 * This is the single source of truth for "should we index this file" — derived
 * from EXTENSION_MAP so parser support and indexing selection never drift.
 *
 * `overrides` is the project's validated custom extension → language map (from
 * `afyx-graph.json`); when present its extensions count as indexable in addition
 * to the built-ins. Omitting it is byte-identical to the zero-config behavior.
 */
export function isSourceFile(filePath: string, overrides?: Record<string, Language>): boolean {
  // The extension settles nearly every source file; a scan asks about all of them.
  const dot = filePath.lastIndexOf('.');
  const ext = dot < 0 ? '' : filePath.slice(dot).toLowerCase();
  if (ext && (ext in EXTENSION_MAP || (!!overrides && ext in overrides))) return true;
  if (isOdooAccessCsv(filePath)) return true; // Odoo access-control CSV files
  if (isPlayRoutesFile(filePath)) return true; // Play `conf/routes` is extensionless
  if (isShopifyLiquidJson(filePath)) return true; // Shopify OS 2.0 JSON templates / section groups
  if (isErlangAppFile(filePath)) return true; // OTP `.app`/`.app.src` resource files
  if (isDockerRelatedFile(filePath)) return true;
  if (isCicdFile(filePath)) return true;
  if (isOpenApiFile(filePath)) return true;
  if (isKubernetesFile(filePath)) return true;
  if (isGraphQLFile(filePath)) return true;
  if (isProtobufFile(filePath)) return true;
  if (isTerraformFile(filePath)) return true;
  if (isAnsibleFile(filePath)) return true;
  if (isSchemaFile(filePath)) return true;
  if (isSqlFile(filePath)) return true;
  return isConfigFile(filePath);
}

/**
 * Shopify OS 2.0 JSON template (`templates/*.json`) or section group
 * (`sections/*.json`) — these reference sections by `"type"`, so the Liquid
 * extractor links them. (config/ + locales/ JSON have no section refs.)
 */
export function isShopifyLiquidJson(filePath: string): boolean {
  // Allow nested template dirs (`templates/customers/login.json`), not just
  // top-level (`templates/product.json`).
  return /(^|\/)(templates|sections)\/.+\.json$/i.test(filePath);
}

/**
 * OTP application resource file: `<app>.app.src` (checked into every rebar3/
 * erlang.mk app) or its compiled `<app>.app`. Erlang TERMS, not forms — the
 * grammar parses them as top-level expressions, and the Erlang extractor's
 * application-tuple handler turns `{mod, {Mod, _}}` and `{applications, […]}`
 * into entry-module and dependency edges. Routed by full suffix because the
 * last-dot extension (`.src`) is far too generic for EXTENSION_MAP.
 */
export function isErlangAppFile(filePath: string): boolean {
  return /\.app(?:\.src)?$/i.test(filePath);
}

/**
 * Play Framework routes file: the extensionless `conf/routes` (and included
 * `conf/*.routes`). No grammar — route extraction is done by the Play framework
 * resolver, so it's processed through the no-grammar (`yaml`-style) path.
 */
export function isPlayRoutesFile(filePath: string): boolean {
  return (
    filePath === 'conf/routes' ||
    filePath.endsWith('/conf/routes') ||
    filePath.endsWith('.routes')
  );
}

/**
 * Detect language from file extension.
 *
 * `overrides` is the project's validated custom extension → language map (from
 * `afyx-graph.json`); when present its mappings take precedence over the built-in
 * `EXTENSION_MAP`. Omitting it is byte-identical to the zero-config behavior.
 */
export function detectLanguage(filePath: string, source?: string, overrides?: Record<string, Language>): Language {
  if (isOdooAccessCsv(filePath)) return 'csv';
  // Play `conf/routes` has no grammar — route through the no-symbol path; the
  // Play framework resolver extracts route nodes from it.
  if (isPlayRoutesFile(filePath)) return 'yaml';
  const ext = filePath.substring(filePath.lastIndexOf('.')).toLowerCase();
  // Shopify OS 2.0 JSON templates / section groups → the Liquid extractor (it
  // links each section `"type"` to its `sections/<type>.liquid`).
  if (isShopifyLiquidJson(filePath)) return 'liquid';
  // OTP `.app`/`.app.src` resource files — Erlang terms the grammar parses as
  // top-level expressions (last-dot ext `.src` is too generic for the map).
  if (isErlangAppFile(filePath)) return 'erlang';
  if (isDockerRelatedFile(filePath)) return 'yaml';
  if (isKubernetesFile(filePath, source)) return 'yaml';
  if (isGraphQLFile(filePath)) return 'json';
  if (isProtobufFile(filePath)) return 'properties';
  if (isTerraformFile(filePath)) return 'terraform';
  if (isAnsibleFile(filePath, source)) return 'yaml';
  if (isSchemaFile(filePath, source)) return (filePath.endsWith('.yaml') || filePath.endsWith('.yml')) ? 'yaml' : 'json';
  if (isSqlFile(filePath)) return 'cfquery';
  if (isOpenApiFile(filePath, source)) return filePath.endsWith('.json') ? 'json' : 'yaml';
  if (isCicdFile(filePath)) return filePath.endsWith('.json') ? 'json' : 'yaml';
  if (isConfigFile(filePath)) {
    if (ext === '.json' || ext === '.jsonc') return 'json';
    return 'properties';
  }
  const lang = (overrides && overrides[ext]) || EXTENSION_MAP[ext] || 'unknown';

  // .h files could be C, C++, or Objective-C — check source content
  if (lang === 'c' && ext === '.h' && source) {
    if (looksLikeCpp(source)) return 'cpp';
    if (looksLikeObjc(source)) return 'objc';
  }

  return lang;
}

/**
 * A class/struct BASE CLAUSE — `struct Derived : Base {`, `class Foo final :
 * public Bar, private Baz {`, `struct D : ns::B<T> {` — which is never valid
 * C. In C the only thing that can follow `struct <tag>` is `{`, `;`, `*`, an
 * identifier (declarator), or a closing `)`: a bit-field's `:` sits after a
 * member NAME inside the body (`unsigned a : 3;`), a ternary's `:` is
 * separated from the tag by `)` / `*` / a declarator (`sizeof(struct foo) :
 * 0`), and a label such as `struct_end:` has no whitespace after `struct`. An
 * optional access specifier / `virtual` after the colon and an optional
 * `final` before it cover the spelled-out forms; the base may be scoped
 * (`ns::Base`) and carry template arguments, and must be followed by the
 * body's `{` or a `,` introducing the next base — prose like
 * `struct timeval: seconds and microseconds` inside a string never has that
 * terminator. Comments are stripped before the scan (see `looksLikeCpp`).
 */
const CPP_BASE_CLAUSE_RE =
  /\b(?:class|struct)\s+\w+\s*(?:final\s*)?:\s*(?:(?:public|protected|private|virtual)\s+)*[A-Za-z_][\w:]*(?:\s*<[^{};]*>)?\s*[{,]/;

/** Block and line comments, for a code-only scan. Lazy block match → linear. */
const C_COMMENT_RE = /\/\*[\s\S]*?\*\/|\/\/[^\n]*/g;

/**
 * Heuristic: does a .h file contain C++ constructs?
 *
 * Two passes. The first checks the first ~8KB for patterns that are unique to
 * C++ and never valid C. The second scans the FULL source for a class/struct
 * base clause (`CPP_BASE_CLAUSE_RE`): a large header with a long C-compatible
 * preamble — include guards, `#define`s, plain C typedefs — can put its only
 * C++ signal past the sample, and the cost of that miss is the C extractor
 * (classTypes: []) dropping the derived type entirely and minting a phantom
 * `function Base` from the base clause instead (#1592). The base-clause regex
 * is anchored on a `struct`/`class` keyword followed by a tag and a colon, a
 * shape with no C reading, so widening it to the whole file cannot drag a C
 * header over to C++.
 */
function looksLikeCpp(source: string): boolean {
  const sample = source.substring(0, 8192);
  // The `class MACRO Name : Base` / `class MACRO Name { … }` branch mirrors what
  // `blankCppExportMacros` recovers: an ALL-CAPS export/visibility macro
  // (`ENGINE_API`, `MYMODULE_API`, `*_EXPORT`, …) sitting between `class`/`struct`
  // and the type name. Without it, a header whose ONLY C++ signal is such a
  // macro-annotated class — common for lean Unreal-Engine types that carry just
  // `GENERATED_BODY()` and no explicit `public:`/`virtual` — is misdetected as C,
  // routed through the C extractor (which extracts no classes), and its class
  // definition silently vanishes. The two-token shape (`<KW> <MACRO> <Name>`
  // before a `[:{]`) never occurs in valid C, so this can't misclassify C headers.
  if (/\bnamespace\b|\bclass\s+\w+\s*[:{]|\b(?:class|struct)\s+[A-Z][A-Z0-9_]+\s+\w+\s*(?:final\s*)?[:{]|\btemplate\s*<|\b(?:public|private|protected)\s*:|\bvirtual\b|\busing\s+(?:namespace\b|\w+\s*=)/.test(sample)) {
    return true;
  }
  // Plain `struct Derived : Base` (no export macro, no `class` keyword, no
  // explicit access section) — the #1159 branch above only recognizes the
  // macro-annotated form. Scanned over the whole file, not the sample, with
  // comments removed so a doc comment's prose (`struct foo: x, y`) can't
  // flip a C header.
  return CPP_BASE_CLAUSE_RE.test(source.replace(C_COMMENT_RE, ' '));
}

/**
 * Heuristic: does a .h file contain Objective-C constructs?
 */
function looksLikeObjc(source: string): boolean {
  const sample = source.substring(0, 8192);
  return /@(?:interface|implementation|protocol|synthesize)\b/.test(sample);
}

/**
 * Check if a language is supported by Afyx-native extraction.
 */
export function isLanguageSupported(language: Language): boolean {
  return language !== 'unknown' && (LANGUAGES as readonly string[]).includes(language);
}

/**
 * Languages tracked at the file-record level only: parsing emits zero symbol
 * nodes, but the file is still stored (and framework resolvers may add per-file
 * references later, e.g. Drupal routing yml, Spring `@Value` against
 * application.properties). This is the canonical set behind the no-symbol
 * branch in `tree-sitter.ts`; `xml` is intentionally excluded because its
 * MyBatis extractor emits a file node. Callers use this to count such files as
 * indexed rather than skipped, so it must stay in sync with that branch.
 */
export function isFileLevelOnlyLanguage(language: Language): boolean {
  return language === 'yaml' || language === 'twig' || language === 'properties' ||
    language === 'markdown' || language === 'json';
}

/**
 * Get all languages supported by Afyx-native extraction.
 */
export function getSupportedLanguages(): Language[] {
  return LANGUAGES.filter((language) => language !== 'unknown');
}

/**
 * Get language display name
 */
export function getLanguageDisplayName(language: Language): string {
  const names: Record<Language, string> = {
    typescript: 'TypeScript',
    javascript: 'JavaScript',
    tsx: 'TypeScript (TSX)',
    jsx: 'JavaScript (JSX)',
    python: 'Python',
    go: 'Go',
    rust: 'Rust',
    r: 'R',
    java: 'Java',
    c: 'C',
    cpp: 'C++',
    csharp: 'C#',
    razor: 'Razor/Blazor',
    php: 'PHP',
    ruby: 'Ruby',
    swift: 'Swift',
    kotlin: 'Kotlin',
    dart: 'Dart',
    svelte: 'Svelte',
    vue: 'Vue',
    astro: 'Astro',
    liquid: 'Liquid',
    pascal: 'Pascal / Delphi',
    scala: 'Scala',
    lua: 'Lua',
    luau: 'Luau',
    objc: 'Objective-C',
    solidity: 'Solidity',
    nix: 'Nix',
    yaml: 'YAML',
    twig: 'Twig',
    xml: 'XML',
    properties: 'Java properties',
    cfml: 'CFML',
    cfscript: 'CFScript',
    cfquery: 'CFQuery (SQL)',
    cobol: 'COBOL',
    vbnet: 'Visual Basic .NET',
    erlang: 'Erlang',
    terraform: 'Terraform',
    markdown: 'Markdown',
    json: 'JSON',
    csv: 'CSV',
    arkts: 'ArkTS',
    unknown: 'Unknown',
    shell: 'POSIX Shell',
    powershell: 'PowerShell',
    groovy: 'Groovy',
    elixir: 'Elixir',
    zig: 'Zig',
    fsharp: 'F#',
    clojure: 'Clojure',
    haskell: 'Haskell',
    ocaml: 'OCaml',
    julia: 'Julia',
    perl: 'Perl',
  };
  return names[language] || language;
}
