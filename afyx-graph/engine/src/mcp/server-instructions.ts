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
 * The FIRST LINE must say when to use the server, in at most 250 characters.
 * Hosts that defer MCP tools show only that much until the agent looks the
 * tools up (Codex 0.177.3: first line of the namespace description, capped at
 * MAX_NAMESPACE_DESCRIPTION_CHARS = 250), so a bare title hides the routing.
 *
 * Keep it tight. The agent reads this every session, and Codex repeats all of
 * it for each tool a lookup returns. The default MCP surface is `afyx_graph_inventory`,
 * `afyx_graph_callers` and `afyx_graph_explore` (see tool-registry.ts). The
 * other tools (node/search/impact/…) stay defined and are re-enablable via
 * AFYX_GRAPH_MCP_TOOLS, but they are NOT listed to agents, so don't name them.
 */
export const SERVER_INSTRUCTIONS = `Afyx Graph, a code index for answers that span files: who calls a symbol (direct or through several levels), what a change affects, how A reaches B, where a feature lives. For one known file or a text search, your own tools are cheaper.

- Who calls X, or what can reach X → \`afyx_graph_callers\`; \`depth\` adds callers of callers. Call paths (including callbacks and JSX), or source for an unfamiliar feature → \`afyx_graph_explore\`. Exact Python class assignments, such as Odoo \`_inherit\` → \`afyx_graph_inventory\`; read every page.
- Do not present ranked/capped results as exhaustive. Use direct source inspection where coverage is stale, failed, skipped or unsupported. \`Read\` the files a ⚠️ banner names, or every file you rely on if it says auto-sync is DISABLED.
- \`*\` runs are masked credentials: \`Read\` the line before \`Edit\`. No index → use built-in tools; the user decides \`afyx-graph init\`.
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
export const SERVER_INSTRUCTIONS_NO_ROOT_INDEX = `Afyx Graph, a code index for answers that span files: who calls a symbol, what a change affects, how A reaches B. No index at this root, so it works per-project; pass projectPath.

\`afyx_graph_callers\` lists callers by level; \`afyx_graph_explore\` returns current line-numbered source and call paths; \`afyx_graph_inventory\` lists exact supported declarations.

No index exists at the server root, so pass \`projectPath\` to any indexed project (the nearest \`.afyx-graph-g2/\` or \`.afyx-graph/\` at/above that path is resolved live). Do not present ranked/capped results as exhaustive; use direct source inspection for unindexed projects (user decides \`afyx-graph init\`).
`;
