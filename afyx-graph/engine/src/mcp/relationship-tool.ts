import type { Edge, Node } from '../types';
import { isSourceGroundedRelationship } from '../graph/relationship-presentation';
import { clamp } from '../utils';
import { boundToolOutput, MAX_OUTPUT_LENGTH, TRUNCATION_MARKER } from './tool-output';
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
const MAX_LIMIT = 100;
/** A caller list cut short reads as complete, so callers default to the maximum. */
const DEFAULT_LIMIT: Record<RelationshipDirection, number> = { callers: MAX_LIMIT, callees: 20 };

export interface RelationshipToolSource {
  resolveSymbols(symbol: string): { nodes: Node[]; note: string };
  groupDefinitions(nodes: Node[], fileFilter?: string): { groups: Node[][]; filteredOut: boolean };
  getCallers(nodeId: string): Array<{ node: Node; edge: Edge }>;
  getCallees(nodeId: string): Array<{ node: Node; edge: Edge }>;
}

interface CollectedRelationships {
  nodes: Node[];
  labels: Map<string, string>;
  /** `file:line` of calls outside any function: no caller to name, but a change still reaches them. */
  moduleCalls: string[];
}

const MODULE_CALLS_SHOWN = 20;

/** A module is not an executable caller, so its calls stay out of the list and its count. */
function moduleCall({ node, edge }: { node: Node; edge: Edge }): string | null {
  if (node.kind !== 'file' || (edge.kind !== 'calls' && edge.kind !== 'instantiates')) return null;
  return edge.line ? `${node.filePath}:${edge.line}` : node.filePath;
}

function moduleCallsNote(calls: string[]): string {
  if (calls.length === 0) return '';
  const more = calls.length > MODULE_CALLS_SHOWN ? `, +${calls.length - MODULE_CALLS_SHOWN} more` : '';
  return `\n\n> Also called at module level, outside any function: ${calls.slice(0, MODULE_CALLS_SHOWN).join(', ')}${more}`;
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
  const limit = clamp((request.limit as number) || DEFAULT_LIMIT[direction], 1, MAX_LIMIT);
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
    const collected = groups.map((group) => collectCallerLevels(source, group, depth));
    const note = fileFilter && !filteredOut ? '' : allMatches.note;
    return textToolResult(fitRelationships(limit, (shown, fitted) =>
      collected.map((levels) => formatCallerLevels(levels, depth, shown, fitted)).join('\n\n') + note + filterNote));
  }

  const collect = (definitionNodes: Node[]): CollectedRelationships => {
    const seen = new Set<string>();
    const nodes: Node[] = [];
    const labels = new Map<string, string>();
    const moduleCalls = new Set<string>();

    for (const definition of definitionNodes) {
      const relationships = direction === 'callers'
        ? source.getCallers(definition.id)
        : source.getCallees(definition.id);
      for (const relationship of relationships) {
        const outside = direction === 'callers' ? moduleCall(relationship) : null;
        if (outside) moduleCalls.add(outside);
        if (!isSourceGroundedRelationship(relationship)) continue;
        if (!seen.has(relationship.node.id)) {
          seen.add(relationship.node.id);
          nodes.push(relationship.node);
          const label = edgeLabel(relationship.edge);
          if (label) labels.set(relationship.node.id, label);
        }
      }
    }
    return { nodes, labels, moduleCalls: [...moduleCalls] };
  };

  const noun = direction;
  const title = direction === 'callers' ? `Callers of ${symbol}` : `Callees of ${symbol}`;
  if (groups.length === 1) {
    const collected = collect(groups[0]!);
    if (collected.nodes.length === 0) {
      const none = collected.moduleCalls.length > 0 ? `No function calls "${symbol}"` : `No ${noun} found for "${symbol}"`;
      return textToolResult(`${none}${moduleCallsNote(collected.moduleCalls)}${allMatches.note}${filterNote}`);
    }
    const note = fileFilter && !filteredOut ? '' : allMatches.note;
    const total = collected.nodes.length;
    return textToolResult(fitRelationships(limit, (shown, fitted) =>
      formatNodeList(collected.nodes.slice(0, shown), title, collected.labels, total)
      + (total > shown ? `\n\n> Showing ${shown} of ${total} ${noun}; ${cutReason(shown, fitted)}.` : '')
      + moduleCallsNote(collected.moduleCalls) + note + filterNote));
  }

  const heading = direction === 'callers' ? 'Callers of' : 'Callees of';
  const collectedGroups = groups.map((group) => ({ group, collected: collect(group) }));
  const render = (shown: number, fitted: boolean): string => {
    const lines: string[] = [
      `**${heading} ${symbol} — ${groups.length} distinct definitions (narrow with \`file\`)**`,
    ];
    for (const { group, collected } of collectedGroups) {
      lines.push('', definitionHeading(group));
      const outside = moduleCallsNote(collected.moduleCalls).trim();
      if (outside) lines.push(outside);
      if (collected.nodes.length === 0) {
        if (!outside) lines.push(`- (no ${noun})`);
        continue;
      }
      for (const relatedNode of collected.nodes.slice(0, shown)) {
        const location = relatedNode.startLine ? `:${relatedNode.startLine}` : '';
        const label = collected.labels.get(relatedNode.id);
        lines.push(
          `- ${relatedNode.name} (${relatedNode.kind}) - ${relatedNode.filePath}${location}`
          + `${label ? ` — via ${label}` : ''}`,
        );
      }
      if (collected.nodes.length > shown) {
        const reason = (fitted || shown === MAX_LIMIT)
          ? cutReason(shown, fitted)
          : 'pass `limit` to widen';
        lines.push(`- … +${collected.nodes.length - shown} more (${reason})`);
      }
    }
    return lines.join('\n') + filterNote;
  };
  return textToolResult(fitRelationships(limit, render));
}

/**
 * Render at most `limit` relationships per definition, fewer when the text would not
 * fit. Cutting the finished text instead would drop its last lines: the count
 * of what is missing, and whole definitions.
 */
function fitRelationships(limit: number, render: (shown: number, fitted: boolean) => string): string {
  const text = render(limit, false);
  if (text.length <= MAX_OUTPUT_LENGTH) return text;
  let fits = 0;
  let tooMany = limit;
  while (tooMany - fits > 1) {
    const middle = (fits + tooMany) >> 1;
    if (render(middle, true).length <= MAX_OUTPUT_LENGTH) fits = middle;
    else tooMany = middle;
  }
  return fits > 0 ? render(fits, true) + TRUNCATION_MARKER : boundToolOutput(text);
}

function cutReason(shown: number, fitted: boolean): string {
  if (fitted) return 'the rest does not fit in one answer';
  return shown < MAX_LIMIT ? 'pass `limit` (up to 100) to widen' : '100 is the most one call returns';
}

interface LeveledCaller {
  node: Node;
  /** Every reached symbol this caller calls directly, with its edge label. */
  targets: Map<string, string>;
}

interface CallerLevels {
  head: Node;
  levels: LeveledCaller[][];
  total: number;
  /** The last level has callers of its own that were not followed. */
  deeper: boolean;
  moduleCalls: string[];
}

/**
 * Breadth-first callers of one definition. A caller sits at its shortest level
 * but keeps every link into the reached set, so a reader can apply a narrower
 * rule (for example "do not expand through methods") from the answer alone.
 * Only calls and instantiations are followed further: a reference is listed
 * where it occurs, but does not show that its container runs the symbol.
 */
function collectCallerLevels(
  source: RelationshipToolSource,
  definitions: Node[],
  depth: number,
): CallerLevels {
  const roots = new Set(definitions.map((node) => node.id));
  const reached = new Map<string, LeveledCaller>();
  const followed = new Set<string>();
  const levels: LeveledCaller[][] = [];
  const moduleCalls = new Set<string>();
  let frontier = definitions;
  for (let level = 1; level <= depth && frontier.length > 0; level++) {
    const found: LeveledCaller[] = [];
    const next: Node[] = [];
    for (const target of frontier) {
      for (const relationship of source.getCallers(target.id)) {
        const outside = moduleCall(relationship);
        if (outside) moduleCalls.add(roots.has(target.id) ? outside : `${outside} → ${target.qualifiedName}`);
        const { node, edge } = relationship;
        if (!isSourceGroundedRelationship(relationship) || roots.has(node.id)) continue;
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

  const deeper = frontier.some((last) => source.getCallers(last.id).some((relationship) =>
    isSourceGroundedRelationship(relationship) && !roots.has(relationship.node.id) && !reached.has(relationship.node.id)));
  return { head: definitions[0]!, levels, total: reached.size, deeper, moduleCalls: [...moduleCalls] };
}

function formatCallerLevels({ head, levels, total, deeper, moduleCalls }: CallerLevels, depth: number, limit: number, fitted: boolean): string {
  const lines = [
    `**Callers of ${head.qualifiedName}** (${head.kind}) — ${head.filePath}:${head.startLine} — ${total} within ${depth} levels`,
  ];
  const outside = moduleCallsNote(moduleCalls);
  if (total === 0) return lines[0] + (outside || '\n- (no callers)');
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
  if (total > limit) {
    lines.push('', `> Showing ${limit} of ${total} callers, nearest levels first; ${!fitted && limit < MAX_LIMIT ? 'raise `limit` (up to 100) or ' : ''}lower \`depth\`, then query a caller by name.`);
  }
  if (deeper) {
    lines.push('', `> More callers exist beyond level ${depth}${depth < MAX_CALLER_DEPTH ? `; ask for up to ${MAX_CALLER_DEPTH} levels` : ''}.`);
  }
  return lines.join('\n') + outside;
}

function definitionHeading(group: Node[]): string {
  const head = group[0]!;
  const line = head.startLine ? `:${head.startLine}` : '';
  return `**${head.qualifiedName}** (${head.kind}) — ${head.filePath}${line}`;
}

function formatNodeList(nodes: Node[], title: string, labels: Map<string, string>, total = nodes.length): string {
  const lines: string[] = [`**${title} (${total} found)**`, ''];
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
