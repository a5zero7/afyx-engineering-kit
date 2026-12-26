import type { ExploreEmission } from './explore-session-state';

/**
 * Behavioral hints advertised alongside Afyx Graph MCP tools so clients
 * operating in strict read-only modes can invoke query tools without prompts.
 */
export interface ToolAnnotations {
  /** Human-readable title for the tool. */
  title?: string;
  /** If true, the tool never modifies workspace state. */
  readOnlyHint?: boolean;
  /** Applicable only when readOnlyHint is false. */
  destructiveHint?: boolean;
  /** If true, repeated invocations with identical inputs have no extra effect. */
  idempotentHint?: boolean;
  /** If true, the tool interacts with external/unbounded systems. */
  openWorldHint?: boolean;
}

export interface PropertySchema {
  type: string;
  items?: { type: string };
  description: string;
  enum?: string[];
  default?: unknown;
}

/**
 * Declarative MCP tool contract definition exposed via tools/list.
 */
export interface ToolDefinition {
  name: string;
  description: string;
  inputSchema: {
    type: 'object';
    properties: Record<string, PropertySchema>;
    required?: string[];
  };
  annotations?: ToolAnnotations;
  _meta?: Record<string, unknown>;
}

/**
 * Standard MCP tool execution payload returned across runtime and wire layers.
 */
export interface ToolResult {
  content: Array<{
    type: 'text';
    text: string;
  }>;
  isError?: boolean;
  _afyxExploreEmission?: ExploreEmission;
}

const projectPathProperty: PropertySchema = {
  type: 'string',
  description: 'Indexed project absolute path (defaults to server root).',
};

const READ_ONLY_ANNOTATIONS: ToolAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};

function readOnlyTool(
  name: string,
  description: string,
  properties: Record<string, PropertySchema>,
  required?: string[],
  meta?: Record<string, unknown>,
): ToolDefinition {
  const inputSchema: ToolDefinition['inputSchema'] = required === undefined
    ? { type: 'object', properties }
    : { type: 'object', properties, required };
  const def: ToolDefinition = {
    name,
    description,
    inputSchema,
    annotations: READ_ONLY_ANNOTATIONS,
  };
  if (meta) def._meta = meta;
  return def;
}

/**
 * Canonical public wire schema catalog for Afyx Graph MCP tools.
 * Protocol fields retain their compatibility contract. Descriptive guidance is
 * authored for AFYX and versioned separately from technical schema constraints.
 */
export const AFYX_MCP_TOOL_CATALOG: ToolDefinition[] = [
  readOnlyTool(
    'afyx_graph_search',
    'Find ranked indexed symbols by name (bounded; use afyx_graph_explore for source/context, afyx_graph_inventory for exhaustive listings).',
    {
      query: { type: 'string', description: 'Symbol name fragment.' },
      kind: {
        type: 'string',
        description: 'Filter by node category.',
        enum: ['function', 'method', 'class', 'interface', 'type', 'variable', 'route', 'component'],
      },
      limit: { type: 'number', description: 'Max matches (default 10, max 100).', default: 10 },
      projectPath: projectPathProperty,
    },
    ['query'],
  ),
  readOnlyTool(
    'afyx_graph_inventory',
    'Enumerate indexed class assignments for an exact key/value with explicit pagination and completeness.',
    {
      declaration: { type: 'string', description: 'Assignment key (e.g. _inherit, _name).' },
      value: { type: 'string', description: 'Exact string value (e.g. sale.order).' },
      path: { type: 'string', description: 'Optional repo-relative subtree.' },
      offset: { type: 'number', description: 'Pagination offset (default 0).', default: 0 },
      limit: { type: 'number', description: 'Page size (default 100, max 200).', default: 100 },
      projectPath: projectPathProperty,
    },
    ['declaration', 'value'],
  ),
  readOnlyTool(
    'afyx_graph_callers',
    'List what calls a symbol: file, line and qualified name. With depth, also the callers of those callers, grouped by level, each with the call that links it.',
    {
      symbol: { type: 'string', description: 'Target definition name.' },
      file: { type: 'string', description: 'Repo path/suffix to disambiguate.' },
      limit: { type: 'number', description: 'Max callers (default 100, the maximum).', default: 100 },
      depth: { type: 'number', description: 'Call levels to follow (default 1, max 5).' },
      peerProjectPaths: {
        type: 'array',
        items: { type: 'string' },
        description: 'Host-authorized sibling roots. Requires an exact contract file and qualified symbol.',
      },
      autoDiscoverPeers: {
        type: 'boolean',
        description: 'Discover peers only within the host-configured boundary. An explicit peer list disables discovery unless this option is true.',
      },
      projectPath: projectPathProperty,
    },
    ['symbol'],
  ),
  readOnlyTool(
    'afyx_graph_callees',
    'List bounded outgoing call relationships from a symbol.',
    {
      symbol: { type: 'string', description: 'Target definition name.' },
      file: { type: 'string', description: 'Repo path/suffix to disambiguate.' },
      limit: { type: 'number', description: 'Max callees (default 20).', default: 20 },
      projectPath: projectPathProperty,
    },
    ['symbol'],
  ),
  readOnlyTool(
    'afyx_graph_impact',
    'Trace bounded dependency reach from a symbol.',
    {
      symbol: { type: 'string', description: 'Starting definition name.' },
      file: { type: 'string', description: 'Repo path/suffix to disambiguate.' },
      depth: { type: 'number', description: 'Traversal depth (default 2).', default: 2 },
      peerProjectPaths: {
        type: 'array',
        items: { type: 'string' },
        description: 'Host-authorized sibling roots. Requires an exact contract file and qualified symbol.',
      },
      autoDiscoverPeers: {
        type: 'boolean',
        description: 'Discover peers only within the host-configured boundary. An explicit peer list disables discovery unless this option is true.',
      },
      projectPath: projectPathProperty,
    },
    ['symbol'],
  ),
  readOnlyTool(
    'afyx_graph_node',
    'Read numbered file source (up to 2000 lines) or inspect a named definition.',
    {
      symbol: { type: 'string', description: 'Definition name (omit to read file).' },
      includeCode: { type: 'boolean', description: 'Include source for symbol queries (default false).', default: false },
      file: { type: 'string', description: 'Repo file path or basename.' },
      offset: { type: 'number', description: '1-based start line for file reads.' },
      limit: { type: 'number', description: 'Max lines for file reads (<=2000).' },
      symbolsOnly: { type: 'boolean', description: 'Return symbol outline and dependents only (default false).', default: false },
      line: { type: 'number', description: 'Source line to disambiguate symbol.' },
      projectPath: projectPathProperty,
    },
    [],
  ),
  readOnlyTool(
    'afyx_graph_explore',
    'Ask "who calls X in PATH" or "what can reach X in PATH within N levels" for the indexed callers of one symbol, by level. For any other question, symbols or files: current line-numbered source, call paths, and blast radius (ranked/capped; not exhaustive).',
    {
      query: { type: 'string', description: 'Question, symbol names, or file paths.' },
      maxFiles: { type: 'number', description: 'Max source files (default 12).', default: 12 },
      projectPath: projectPathProperty,
    },
    ['query'],
    { 'anthropic/alwaysLoad': true },
  ),
  readOnlyTool(
    'afyx_graph_status',
    'Inspect index counts and readiness.',
    { projectPath: projectPathProperty },
  ),
  readOnlyTool(
    'afyx_graph_files',
    'Browse indexed repository paths (filesystem tools remain authoritative for unindexed paths).',
    {
      path: { type: 'string', description: 'Repo-relative directory filter.' },
      pattern: { type: 'string', description: 'Path glob filter.' },
      format: {
        type: 'string',
        description: 'Output style (default tree).',
        enum: ['tree', 'flat', 'grouped'],
        default: 'tree',
      },
      includeMetadata: { type: 'boolean', description: 'Attach language and symbol counts (default true).', default: true },
      maxDepth: { type: 'number', description: 'Max tree depth.' },
      projectPath: projectPathProperty,
    },
  ),
];
