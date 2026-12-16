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
export const SERVER_INSTRUCTIONS = `# Afyx Graph — code relationship index (30+ languages)

## How to query
- Use it when the answer spans files: who calls X, what changing X affects, how A reaches B (including callbacks and JSX), or where an unfamiliar feature lives → \`afyx_graph_explore\` with symbol or file names, or a question. One call returns current numbered source, call paths and blast radius.
- Exact Python class-assignment lists, such as Odoo \`_inherit\` → \`afyx_graph_inventory\`; read every page.
- For a file you already know or one plain text search, your own tools are cheaper.

## Trust
- Do not present ranked/capped results as exhaustive. Use direct source inspection where coverage is stale, failed, skipped or unsupported.
- A ⚠️ banner names files that changed: \`Read\` those. If it says auto-sync is DISABLED, \`Read\` every file you rely on.
- \`*\` runs are masked credentials: \`Read\` the line before \`Edit\`.
- No index → use built-in tools; the user decides \`afyx-graph init\`.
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
