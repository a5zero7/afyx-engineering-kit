/**
 * Depth-bounded relations, checked against distances computed a different way: relax every
 * edge until nothing changes. A walk that reaches a node by a long route first must still
 * report everything within the limit, and nothing beyond it.
 */
import { describe, expect, it } from 'vitest';
import { GraphTraverser } from '../src/graph';
import type { Edge } from '../src/types';
import { createFakeStore, GraphWorld, type World } from './graph-contract/fake-store';
import { GRAPH_WORLDS } from './graph-contract/worlds';
import { EXTRA_WORLDS } from './graph-contract/extra-worlds';

const CALLING = new Set(['calls', 'references', 'imports', 'instantiates', 'navigates']);
const MEMBER_HOLDERS = new Set(['class', 'interface', 'struct', 'union', 'trait', 'protocol', 'module', 'enum']);

const text = (edge: Edge): string => `${edge.source}>${edge.target}:${edge.kind}@${edge.line}`;

/** Distance from `start` along `[from, to, cost]` steps; a node at the limit is not opened. */
function distances(start: string, steps: Array<[string, string, number]>, limit: number): Map<string, number> {
  const found = new Map([[start, 0]]);
  for (let changed = true; changed;) {
    changed = false;
    for (const [from, to, cost] of steps) {
      const reached = found.get(from) ?? Infinity;
      const next = reached < limit ? reached + cost : Infinity;
      if (next < (found.get(to) ?? Infinity)) { found.set(to, next); changed = true; }
    }
  }
  return found;
}

/** Small dense graphs with cycles and classes, where short and long routes to a node are common. */
function randomWorld(seed: number): World {
  let state = seed;
  const pick = (size: number): number => { state = (state * 48271) % 2147483647; return state % size; };
  const world = new GraphWorld();
  for (let index = 0; index < 12; index += 1) world.node(index % 4 === 0 ? 'class' : 'function', `n${index}`);
  for (let index = 0; index < 22; index += 1) {
    const kind = (['calls', 'references', 'extends', 'contains'] as const)[pick(4)]!;
    world.edge(`n${pick(12)}`, `n${pick(12)}`, kind, index + 1);
  }
  return world.world();
}
const RANDOM_WORLDS = Object.fromEntries(Array.from({ length: 40 }, (_, index) => [`random ${index + 1}`, () => randomWorld(index + 1)]));

describe('depth-bounded relations match shortest distances', () => {
  for (const [name, make] of Object.entries({ ...GRAPH_WORLDS, ...EXTRA_WORLDS, ...RANDOM_WORLDS })) {
    it(name, () => {
      const world = make();
      const traverser = new GraphTraverser(createFakeStore(world));
      const kinds = new Map(world.nodes.map((node) => [node.id, node.kind as string]));
      const edges = world.edges.filter((edge) => kinds.has(edge.source) && kinds.has(edge.target));
      const up = edges.filter((edge) => CALLING.has(edge.kind)).map((edge): [string, string, number] => [edge.target, edge.source, 1]);
      const down = up.map(([target, source]): [string, string, number] => [source, target, 1]);
      const affected = edges.flatMap((edge): Array<[string, string, number]> => edge.kind !== 'contains' ? [[edge.target, edge.source, 1]]
        : MEMBER_HOLDERS.has(kinds.get(edge.source)!) ? [[edge.source, edge.target, 0]] : []);
      const ids = [...kinds.keys()].slice(0, 60);
      for (const id of ids) {
        for (const depth of [1, 2, 3, 5]) {
          const within = (steps: Array<[string, string, number]>, self: boolean) => [...distances(id, steps, depth).keys()].filter((other) => self || other !== id).sort();
          const reached = traverser.getImpactRadius(id, depth);
          expect([id, depth, traverser.getCallers(id, depth).map(({ node }) => node.id).sort()]).toEqual([id, depth, within(up, false)]);
          expect([id, depth, traverser.getCallees(id, depth).map(({ node }) => node.id).sort()]).toEqual([id, depth, within(down, false)]);
          expect([id, depth, [...reached.nodes.keys()].sort()]).toEqual([id, depth, within(affected, true)]);
          // Every dependency of an opened node is listed once.
          const opened = distances(id, affected, depth);
          const listed = reached.edges.filter((edge) => edge.kind !== 'contains').map(text).sort();
          expect([id, depth, listed]).toEqual([id, depth, edges.filter((edge) => edge.kind !== 'contains' && opened.get(edge.target)! < depth).map(text).sort()]);
        }
      }
    });
  }
});
