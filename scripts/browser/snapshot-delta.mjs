// Unchanged nodes get fresh references without repeating their semantic attributes.
export function snapshotPayload(current, previous, mode) {
  if (mode === 'full') return current;
  const compact = nodes => nodes.map(({ nodeId: id, role, name, ref }) => ({
    id, ...(role ? { role } : {}), ...(name ? { name } : {}), ...(ref ? { ref } : {}),
  }));
  if (mode === 'compact' || !previous) return { ...current, mode: 'compact', nodes: compact(current.nodes) };
  const old = new Map(previous.nodes.map(node => [node.nodeId, node]));
  const refs = Object.create(null);
  const changed = [];
  for (const node of current.nodes) {
    const prior = old.get(node.nodeId);
    old.delete(node.nodeId);
    if (!prior || node.role !== prior.role || node.name !== prior.name
      || JSON.stringify(node.childIds) !== JSON.stringify(prior.childIds)) changed.push(node);
    else if (node.ref) refs[node.nodeId] = node.ref;
  }
  return { kind: current.kind, mode: 'delta', fromEpoch: previous.epoch, epoch: current.epoch,
    nodes: compact(changed), removed: [...old.keys()], refs, truncated: current.truncated };
}
