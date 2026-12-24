import type { Edge, Node } from '../types';
import { isSourceGroundedRelationship } from '../graph/relationship-presentation';
import { clamp } from '../utils';
import { boundToolOutput } from './tool-output';
import { textToolResult, type ToolResult } from './tool-results';

export type RelationshipDirection = 'callers' | 'callees';

export interface RelationshipToolRequest {
  symbol: string;
  file?: unknown;
  limit?: unknown;
  /** Caller levels to follow. Ignored for callees. */
  depth?: unknown;
}

export const MAX_CALLER_DEPTH = 5;

export interface RelationshipToolSource {
  resolveSymbols(symbol: string): { nodes: Node[]; note: string };
  groupDefinitions(nodes: Node[], fileFilter?: string): { groups: Node[][]; filteredOut: boolean };
  getCallers(nodeId: string): Array<{ node: Node; edge: Edge }>;
  getCallees(nodeId: string): Array<{ node: Node; edge: Edge }>;
}

interface CollectedRelationships {
  nodes: Node[];
  labels: Map<string, string>;
}

/**
 * Adapt an already symbol-validated MCP relationship request to the frozen
 * symbol-resolution, definition-grouping, and Graph relationship APIs.
 */
export function executeRelationshipTool(
  source: RelationshipToolSource,
  request: RelationshipToolRequest,
  direction: RelationshipDirection,
): ToolResult {
  const { symbol } = request;
  const limit = clamp((request.limit as number) || 20, 1, 100);
  const fileFilter = typeof request.file === 'string' ? request.file : undefined;
  const allMatches = source.resolveSymbols(symbol);

  if (allMatches.nodes.length === 0) {
    return textToolResult(`Symbol "${symbol}" not found in the codebase${allMatches.note}`);
  }

  const { groups, filteredOut } = source.groupDefinitions(allMatches.nodes, fileFilter);
  const filterNote = filteredOut
    ? `\n\n> **Note:** no definition of "${symbol}" matches file "${fileFilter}" — showing all definitions instead.`
    : '';
  const depth = direction === 'callers' ? clamp(Math.trunc(Number(request.depth)) || 1, 1, MAX_CALLER_DEPTH) : 1;
  if (depth > 1) {
    const levelLimit = clamp((request.limit as number) || 100, 1, 100);
    const sections = groups.map((group) => formatCallerLevels(source, group, depth, levelLimit));
    const note = fileFilter && !filteredOut ? '' : allMatches.note;
    return textToolResult(boundToolOutput(sections.join('\n\n') + note + filterNote));
  }

  const collect = (definitionNodes: Node[]): CollectedRelationships => {
    const seen = new Set<string>();
    const nodes: Node[] = [];
    const labels = new Map<string, string>();

    for (const definition of definitionNodes) {
      const relationships = (direction === 'callers'
        ? source.getCallers(definition.id)
        : source.getCallees(definition.id)).filter(isSourceGroundedRelationship);
      for (const relationship of relationships) {
        if (!seen.has(relationship.node.id)) {
          seen.add(relationship.node.id);
          nodes.push(relationship.node);
          const label = edgeLabel(relationship.edge);
          if (label) labels.set(relationship.node.id, label);
        }
      }
    }
    return { nodes, labels };
  };

  const noun = direction;
  const title = direction === 'callers' ? `Callers of ${symbol}` : `Callees of ${symbol}`;
  if (groups.length === 1) {
    const collected = collect(groups[0]!);
    if (collected.nodes.length === 0) {
      return textToolResult(`No ${noun} found for "${symbol}"${allMatches.note}${filterNote}`);
    }
    const note = fileFilter && !filteredOut ? '' : allMatches.note;
    const cut = collected.nodes.length > limit
      ? `\n\n> Showing ${limit} of ${collected.nodes.length} ${noun}; pass \`limit\` (up to 100) to widen.`
      : '';
    const formatted = formatNodeList(collected.nodes.slice(0, limit), title, collected.labels)
      + cut + note + filterNote;
    return textToolResult(boundToolOutput(formatted));
  }

  const heading = direction === 'callers' ? 'Callers of' : 'Callees of';
  const lines: string[] = [
    `**${heading} ${symbol} — ${groups.length} distinct definitions (narrow with \`file\`)**`,
  ];
  for (const group of groups) {
    const collected = collect(group);
    lines.push('', definitionHeading(group));
    if (collected.nodes.length === 0) {
      lines.push(`- (no ${noun})`);
      continue;
    }
    for (const relatedNode of collected.nodes.slice(0, limit)) {
      const location = relatedNode.startLine ? `:${relatedNode.startLine}` : '';
      const label = collected.labels.get(relatedNode.id);
      lines.push(
        `- ${relatedNode.name} (${relatedNode.kind}) - ${relatedNode.filePath}${location}`
        + `${label ? ` — via ${label}` : ''}`,
      );
    }
    if (collected.nodes.length > limit) {
      lines.push(`- … +${collected.nodes.length - limit} more (pass \`limit\` to widen)`);
    }
  }
  return textToolResult(boundToolOutput(lines.join('\n') + filterNote));
}

interface LeveledCaller {
  node: Node;
  /** Every reached symbol this caller calls directly, with its edge label. */
  targets: Map<string, string>;
}

/**
 * Breadth-first callers of one definition. A caller sits at its shortest level
 * but keeps every link into the reached set, so a reader can apply a narrower
 * rule (for example "do not expand through methods") from the answer alone.
 * Only calls and instantiations are followed further: a reference is listed
 * where it occurs, but does not show that its container runs the symbol.
 */
function formatCallerLevels(
  source: RelationshipToolSource,
  definitions: Node[],
  depth: number,
  limit: number,
): string {
  const roots = new Set(definitions.map((node) => node.id));
  const reached = new Map<string, LeveledCaller>();
  const followed = new Set<string>();
  const levels: LeveledCaller[][] = [];
  let frontier = definitions;
  for (let level = 1; level <= depth && frontier.length > 0; level++) {
    const found: LeveledCaller[] = [];
    const next: Node[] = [];
    for (const target of frontier) {
      for (const { node, edge } of source.getCallers(target.id).filter(isSourceGroundedRelationship)) {
        if (roots.has(node.id)) continue;
        let caller = reached.get(node.id);
        if (!caller) {
          caller = { node, targets: new Map() };
          reached.set(node.id, caller);
          found.push(caller);
        }
        const label = edgeLabel(edge);
        const name = target.qualifiedName;
        // A call outranks a weaker link between the same two symbols.
        if (!label || !caller.targets.has(name)) caller.targets.set(name, label ?? '');
        if ((edge.kind === 'calls' || edge.kind === 'instantiates') && !followed.has(node.id)) {
          followed.add(node.id);
          next.push(node);
        }
      }
    }
    if (found.length > 0) levels.push(found);
    frontier = next;
  }

  const head = definitions[0]!;
  const lines = [
    `**Callers of ${head.qualifiedName}** (${head.kind}) — ${head.filePath}:${head.startLine} — ${reached.size} within ${depth} levels`,
  ];
  if (reached.size === 0) return `${lines[0]}\n- (no callers)`;
  let remaining = limit;
  for (const [index, found] of levels.entries()) {
    lines.push('', `**Level ${index + 1} (${found.length})**`);
    const byFile = new Map<string, LeveledCaller[]>();
    for (const caller of found.slice(0, remaining)) {
      const list = byFile.get(caller.node.filePath) ?? [];
      list.push(caller);
      byFile.set(caller.node.filePath, list);
    }
    remaining = Math.max(0, remaining - found.length);
    for (const [file, callers] of byFile) {
      lines.push(file);
      for (const { node, targets } of callers) {
        const links = [...targets].map(([name, label]) => label ? `${name} (${label})` : name);
        // Level 1 always links to the symbol itself; repeat it only when it says more.
        const via = index === 0 && links.length === 1 && links[0] === head.qualifiedName ? '' : ` → ${links.join(', ')}`;
        lines.push(`- ${node.qualifiedName}:${node.startLine} (${node.kind})${via}`);
      }
    }
  }
  if (reached.size > limit) {
    lines.push('', `> Showing ${limit} of ${reached.size} callers, nearest levels first; ${limit < 100 ? 'raise `limit` (up to 100) or ' : ''}lower \`depth\`, then query a caller by name.`);
  }
  return lines.join('\n');
}

function definitionHeading(group: Node[]): string {
  const head = group[0]!;
  const line = head.startLine ? `:${head.startLine}` : '';
  return `**${head.qualifiedName}** (${head.kind}) — ${head.filePath}${line}`;
}

function formatNodeList(nodes: Node[], title: string, labels: Map<string, string>): string {
  const lines: string[] = [`**${title} (${nodes.length} found)**`, ''];
  for (const node of nodes) {
    const location = node.startLine ? `:${node.startLine}` : '';
    const label = labels.get(node.id);
    lines.push(
      `- ${node.name} (${node.kind}) - ${node.filePath}${location}`
      + `${label ? ` — via ${label}` : ''}`,
    );
  }
  return lines.join('\n');
}

function edgeLabel(edge: Edge): string | null {
  if (edge.kind === 'calls') return null;
  if (edge.metadata?.fnRef === true) return 'callback registration';
  if (edge.kind === 'instantiates') return 'instantiation';
  if (edge.kind === 'imports') return 'import';
  if (edge.kind === 'references') return 'reference';
  return edge.kind;
}
