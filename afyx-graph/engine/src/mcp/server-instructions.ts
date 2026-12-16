/**
 * Server-level instructions emitted in the MCP `initialize` response.
 *
 * MCP clients (Claude Code, Cursor, opencode, LangChain, OpenAI Agent
 * SDK, …) surface this text in the agent's system prompt automatically,
 * giving the agent a high-level playbook for the afyx-graph toolset
 * before it sees individual tool descriptions.
 *
 * Goals when editing this:
 *   - Route exact inventories separately from ranked relational exploration
 *   - Make index freshness and unsupported coverage explicit
 *   - Keep source-backed fallback available when the index cannot prove an answer
 *
 * Keep it tight. The agent reads this every session — long instructions
 * burn tokens. The default MCP surface is `afyx_graph_inventory` plus
 * `afyx_graph_explore` (see tool-registry.ts). The other
 * tools (node/search/callers/…) stay defined and are re-enablable via
 * AFYX_GRAPH_MCP_TOOLS, but they are NOT listed to agents, so don't name them.
 */
export const SERVER_INSTRUCTIONS = `# Afyx Graph — SQLite code intelligence (30+ languages)

Pre-computed symbols, edges, and files. Use direct source inspection when index scope, freshness, or extraction support cannot prove a fact.

## Default tools
- \`afyx_graph_inventory\`: exact supported Python class-assignment lists/counts with pagination, freshness, exclusions, failures, and unresolved expressions. A partial page is not a complete inventory.
- \`afyx_graph_explore\`: ranked relational context, call paths (including dynamic-dispatch hops like callbacks/React/JSX), blast radius, and current \`<n>\\t<line>\` source (credential-like literals masked as \`*\` runs; \`Read\` a masked line before \`Edit\`). Ranking/caps are not exhaustive inventory.

## How to query
- Architecture, "how/what/where is X", bugs, or reading/editing named symbols/files → \`afyx_graph_explore\` with a question or symbol/file names (returns current source; suggested call counts are advisory, not a quota).
- Exact class-assignment counts → \`afyx_graph_inventory\` (page through all results and preserve coverage warnings). Hybrid requests: inventory first, then explore.
- Flow from X to Y → \`afyx_graph_explore\` naming endpoint symbols (e.g. \`mutateElement renderScene\`). Named-symbol call paths require exact matches (supports \`.\`, \`::\`, \`/\`); query did-you-mean suggestions explicitly.

## Rules & freshness
- Never present ranked/capped results as exhaustive; fall back to direct source when inventory reports stale, failed, skipped, unsupported, unresolved, or excluded coverage.
- Staleness banners: "⚠️ Some files referenced below were edited…" → \`Read\` listed files (unlisted files stay fresh). "⚠️ Afyx Graph auto-sync is DISABLED…" → \`Read\` files directly until resolved. "⚠ changed on disk…" → if source was omitted, \`Read\` that file (line numbers elsewhere may shift).
- Source is re-served per call by default; cross-call dedup requires \`AFYX_GRAPH_EXPLORE_DEDUP=1\` ("Already sent earlier in this conversation" = reuse prior copy).
- No index (\`.afyx-graph-g2/\`, or \`.afyx-graph/\` from Graph 1.x) → stop calling afyx-graph for that project and use built-in tools (user decides \`afyx-graph init\`). Index lags writes by ~1s; cross-file calls are best-effort; not a compiler/test/linter replacement.
`;

/**
 * Instructions variant sent when the server's own root has NO afyx-graph index.
 *
 * The tools are still exposed (gating tool availability on whether `./` has an
 * index is the bug behind #964: it breaks monorepos where only sub-projects are
 * indexed, and a server that started before `afyx-graph init` never surfaces the
 * tools afterward). Instead of an "inactive" note, this variant tells the agent
 * afyx-graph works **per project**: there's no default project to query, so pass
 * a `projectPath` to any project that HAS a `.afyx-graph/`. The full single-
 * project playbook ({@link SERVER_INSTRUCTIONS}) is sent instead when the root
 * IS indexed, so the common case stays tight.
 */
export const SERVER_INSTRUCTIONS_NO_ROOT_INDEX = `# Afyx Graph — available (per-project; pass projectPath)

SQLite knowledge graph (30+ languages). \`afyx_graph_explore\` returns current line-numbered source, call paths, and blast radius in one call; \`afyx_graph_inventory\` lists exact supported declarations.

No index exists at the server root, so pass \`projectPath\` to any indexed project (the nearest \`.afyx-graph-g2/\` or \`.afyx-graph/\` at/above that path is resolved live). Do not present ranked/capped results as exhaustive; use direct source inspection for unindexed projects (user decides \`afyx-graph init\`).
`;
