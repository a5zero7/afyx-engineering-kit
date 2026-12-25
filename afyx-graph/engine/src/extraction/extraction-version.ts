/**
 * Extraction version
 *
 * A monotonically-increasing integer that identifies the *shape and depth* of
 * what the extractor writes into the graph. Unlike `CURRENT_SCHEMA_VERSION`
 * (which tracks the SQLite table layout and is migrated in place), this tracks
 * the EXTRACTED CONTENT — node kinds, edges, synthesizers, resolver coverage.
 *
 * When an index was built by an older engine whose `EXTRACTION_VERSION` is
 * below the running engine's, the data on disk is structurally fine but
 * *stale*: it's missing whatever a newer extractor would now produce. A schema
 * migration can't backfill that — only a re-index can. So this is the signal
 * `afyx-graph status` uses to recommend a re-index, and the reason `afyx-graph
 * upgrade` reminds users to refresh their projects.
 *
 * BUMP THIS when a release changes extraction output enough that existing
 * indexes should be rebuilt to benefit — e.g. a new language/framework
 * extractor, a new dynamic-dispatch synthesizer, a new node/edge kind, or a
 * resolver fix that materially changes which edges exist. Do NOT bump for
 * pure bug fixes, CLI/UX changes, or schema-only migrations. Over-bumping
 * turns the re-index hint into noise — keep it honest (see CLAUDE.md, "Honesty
 * in the product is load-bearing").
 */
// v27: long single-line JavaScript bundles that previously exhausted the parse
// budget now contribute their nodes/edges, so existing indexes may be missing
// material extracted content and should be rebuilt.
// v28: supported Python class-level static string assignments now contribute
// source-located property facts for exact structural inventories.
// v29: added native Odoo security and configuration asset extractors:
// __manifest__.py (module metadata & dependencies), ir.model.access.csv (ACL
// model grants), and security XML (record rules, security groups & category definitions).
// v30: remove fabricated Python methods and unrelated imported-call targets;
// existing indexes may retain those false nodes and edges until rebuilt.
// v31: link indexed GraphQL and Protobuf declarations to static server
// bindings and index inline gRPC handler implementations.
// v32: add qualified polyglot schema dispatch and bounded reflection edges.
// v33: Python `async def`, wrapped signatures and column-zero comments no longer cut a function
// short. Older indexes miss or misattribute the calls inside those functions until rebuilt.
// v34: resolve direct local Python constructors and simple f-string calls.
// v35: scan Python f-string replacement expressions and nested format fields.
// v36: retain direct zero-argument constructor-method calls inside Python f-strings.
// v37: drop Python call edges from member calls on literals and subscripts, from
// external module-qualified calls, from parameter/local shadowing, and from unrelated
// receivers; existing indexes keep those false edges until rebuilt.
// v38: `self.m()` in a Python class no longer resolves to a same-named method of a
// class nested inside it; existing indexes keep those wrong-class edges until rebuilt.
// v39: JS/TS method calls on runtime globals, external imports and built-in collections no
// longer resolve to a project method that merely shares a name; existing indexes keep those
// false edges until rebuilt.
// v40: a Python name re-exported by a package `__init__.py` resolves to its declaration, for
// `from pkg import name` and `pkg.name()`; older indexes miss those calls or link them to an
// unrelated symbol that shares the name. TS/JS: calls inside template literals and with type
// arguments are recorded, and `export * as ns` exports the name `ns`, not the members of its
// module; older indexes miss most calls through such a namespace or link them to a wrong one.
export const EXTRACTION_VERSION = 40;
