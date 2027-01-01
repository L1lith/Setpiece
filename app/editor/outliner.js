// Outliner tree ordering and drop validation.
//
// Ordering is authored data (`order` within parentId/groupId), separate from
// render priority. Pure functions over the editor state let the outliner DOM,
// drag/drop and the test API share one definition of "children of a parent".

export function groupById(state, id) {
  return state.groups.find((group) => group.id === id) || null;
}

export function groupIsDescendantOf(state, groupId, ancestorId) {
  let group = groupById(state, groupId);
  const seen = new Set();
  while (group && !seen.has(group.id)) {
    if (group.id === ancestorId) return true;
    seen.add(group.id);
    group = group.parentId ? groupById(state, group.parentId) : null;
  }
  return false;
}

export function canDropListPayload(state, payload, targetGroupId) {
  if (!payload) return false;
  if (targetGroupId && !groupById(state, targetGroupId)) return false;
  // Cameras are scene-root records, not groupable objects; dragging a camera
  // only reorders the camera rows at the top of the outliner.
  if (payload.kind === 'camera') return !targetGroupId;
  if (payload.kind === 'group') {
    if (payload.id === targetGroupId) return false;
    if (targetGroupId && groupIsDescendantOf(state, targetGroupId, payload.id)) return false;
  }
  return true;
}

export function nodeParentId(kind, node) {
  return (kind === 'group' ? node.parentId : node.groupId) || null;
}

export function ensureNodeOrders(state) {
  const parents = new Set([null, ...state.groups.map((group) => group.id)]);
  for (const parentId of parents) {
    const key = parentId || null;
    const entries = [
      ...state.groups
        .filter((group) => (group.parentId || null) === key)
        .map((group) => ({ kind: 'group', node: group })),
      ...state.objects
        .filter((object) => (object.groupId || null) === key)
        .map((object) => ({ kind: 'object', node: object })),
    ];
    const seen = new Set();
    let valid = entries.length > 0;
    for (const entry of entries) {
      if (!Number.isFinite(entry.node.order) || seen.has(entry.node.order)) {
        valid = false;
        break;
      }
      seen.add(entry.node.order);
    }
    if (valid) continue;
    const ordered = entries
      .map((entry, index) => ({ entry, index }))
      .sort((a, b) => {
        const ao = Number.isFinite(a.entry.node.order) ? a.entry.node.order : Infinity;
        const bo = Number.isFinite(b.entry.node.order) ? b.entry.node.order : Infinity;
        return ao === bo ? a.index - b.index : ao - bo;
      });
    ordered.forEach((item, index) => {
      item.entry.node.order = index;
    });
  }
}

export function childrenOf(state, parentId, { skipEnsure = false } = {}) {
  if (!skipEnsure) ensureNodeOrders(state);
  const key = parentId || null;
  return [
    ...state.groups
      .filter((group) => (group.parentId || null) === key)
      .map((group) => ({ kind: 'group', node: group })),
    ...state.objects
      .filter((object) => (object.groupId || null) === key)
      .map((object) => ({ kind: 'object', node: object })),
  ].sort((a, b) => a.node.order - b.node.order);
}

export function nextOrder(state, parentId) {
  ensureNodeOrders(state);
  const children = childrenOf(state, parentId, { skipEnsure: true });
  return children.length ? children[children.length - 1].node.order + 1 : 0;
}

export function orderedEntryIndex(state, parentId, kind, id) {
  return childrenOf(state, parentId).findIndex(
    (entry) => entry.kind === kind && entry.node.id === id,
  );
}

export function groupMembers(state, groupId, { onlyVisible = false, isVisible = () => true } = {}) {
  const members = [];
  const seen = new Set();
  const walk = (parentId) => {
    if (seen.has(parentId)) return;
    seen.add(parentId);
    for (const entry of childrenOf(state, parentId)) {
      if (entry.kind === 'group') walk(entry.node.id);
      else if (!onlyVisible || isVisible(entry.node)) members.push(entry.node);
    }
  };
  walk(groupId);
  return members;
}

export function groupChain(state, object) {
  const chain = [];
  const seen = new Set();
  let group = object?.groupId ? groupById(state, object.groupId) : null;
  while (group && !seen.has(group.id)) {
    chain.push(group);
    seen.add(group.id);
    group = group.parentId ? groupById(state, group.parentId) : null;
  }
  return chain;
}

export function pruneEmptyGroups(state) {
  const hasContent = (groupId, seen = new Set()) => {
    if (seen.has(groupId)) return false;
    seen.add(groupId);
    if (state.objects.some((object) => object.groupId === groupId)) return true;
    return state.groups.some((group) => group.parentId === groupId && hasContent(group.id, seen));
  };
  state.groups = state.groups.filter((group) => hasContent(group.id));
}
