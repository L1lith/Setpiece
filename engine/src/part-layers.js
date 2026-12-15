// Split an SVG scene tree into retained, independently transformable layers
// around a set of animated parts.
//
// Re-rasterising a whole complex SVG on every animation frame (or dropping the
// texture resolution to afford it) is the wrong trade for cut-out animation: the
// static artwork does not change, and a part transform is an affine motion of a
// fixed subtree. This module analyses a user-space scene into ordered static
// segments and animated part subtrees, so a retained backend can bake each once
// at full resolution and animate only the quad models.
import * as M from './matrix.js';
import { partKey, visualNodeBounds } from './parts.js';

function emptyBounds() {
  return [Infinity, Infinity, -Infinity, -Infinity];
}

function unionBounds(target, bounds) {
  if (!bounds) return;
  if (bounds[0] < target[0]) target[0] = bounds[0];
  if (bounds[1] < target[1]) target[1] = bounds[1];
  if (bounds[2] > target[2]) target[2] = bounds[2];
  if (bounds[3] > target[3]) target[3] = bounds[3];
}

function finiteBounds(bounds) {
  return bounds && bounds[0] <= bounds[2] && bounds[1] <= bounds[3];
}

function leafUserBounds(node) {
  if (!node) return null;
  if (node.kind === 'image') {
    // Image node bounds are already absolute scene coordinates (the builder
    // computes them from its rect matrix).
    return Array.isArray(node.bounds) ? node.bounds.slice() : null;
  }
  if (node.kind === 'shape') {
    const local = visualNodeBounds(node);
    if (!local) return null;
    const [x0, y0, x1, y1] = local;
    const bounds = emptyBounds();
    for (const [x, y] of [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]) {
      const [px, py] = M.apply(node.matrix, x, y);
      unionBounds(bounds, [px, py, px, py]);
    }
    return bounds;
  }
  return null;
}

export function nodeHasLayerEffect(node) {
  if (!node || node.kind !== 'group') return false;
  if (node.clipRef || node.maskRef || node.filterRef) return true;
  const alpha = node.style && node.style.opacity != null
    ? node.style.opacity
    : (node.opacity == null ? 1 : node.opacity);
  const blend = node.blend || 'normal';
  return Number(alpha) < 0.999 || (blend && blend !== 'normal');
}

export function preorderSceneNodes(scene) {
  const nodes = [];
  const walk = (node) => {
    nodes.push(node);
    for (const child of node.children || []) walk(child);
  };
  for (const child of scene.children || []) walk(child);
  return nodes;
}

/**
 * Analyse a user-space scene for the requested animated part keys.
 * Returns ordered static segments and part subtrees with user-space bounds.
 */
export function analyzePartLayers(scene, requestedKeys = []) {
  if (!scene) return { ok: false, reason: 'no-scene' };
  const requested = new Set((requestedKeys || []).filter(Boolean));
  if (!requested.size) return { ok: false, reason: 'no-parts' };
  const records = [];
  const keyMatches = new Map();
  const keyedRecords = [];
  let order = 0;

  const walk = (node, parentKey, parentAbs, ancestors) => {
    const index = order++;
    const key = partKey(node);
    const local = node.local || M.identity();
    const abs = M.multiply(parentAbs, local);
    const record = {
      node,
      index,
      key,
      parentKey,
      abs,
      parentAbs,
      ancestors,
      end: index,
      hidden: Boolean(node.partHidden),
      leafBounds: node.partHidden ? null : leafUserBounds(node),
      hasFilter: !node.partHidden && Boolean(node.filterRef),
    };
    records.push(record);
    if (key && key !== parentKey && requested.has(key)) {
      keyedRecords.push(record);
      if (!keyMatches.has(key)) keyMatches.set(key, []);
      keyMatches.get(key).push(record);
    }
    for (const child of node.children || []) {
      walk(child, key || parentKey, abs, [...ancestors, node]);
    }
    record.end = order - 1;
    return index;
  };

  const rootAbs = M.identity();
  for (const child of scene.children || []) {
    walk(child, null, rootAbs, []);
  }

  // Prefix union by order span: records are in preorder, so a subtree is a
  // contiguous [index, end] slice.
  const spanBounds = (start, end) => {
    const bounds = emptyBounds();
    for (let i = start; i <= end; i++) {
      const record = records[i];
      if (!record || record.hidden) continue;
      if (record.node.kind === 'group') continue;
      unionBounds(bounds, record.leafBounds);
    }
    return finiteBounds(bounds) ? bounds : null;
  };
  const spanHasFilter = (start, end) => {
    for (let i = start; i <= end; i++) {
      if (!records[i]?.hidden && records[i]?.hasFilter) return true;
    }
    return false;
  };

  for (const key of requested) {
    const matches = keyMatches.get(key) || [];
    if (!matches.length) return { ok: false, reason: `missing-part:${key}` };
    if (matches.length > 1) return { ok: false, reason: `duplicate-part:${key}` };
    const record = matches[0];
    if (record.hidden) continue;
    for (const ancestor of record.ancestors) {
      if (nodeHasLayerEffect(ancestor)) {
        return { ok: false, reason: `part-in-layer:${key}` };
      }
    }
    if (spanHasFilter(record.index, record.end)) {
      return { ok: false, reason: `part-has-filter:${key}` };
    }
  }

  const intervals = [];
  for (const key of requested) {
    const record = keyMatches.get(key)[0];
    if (!record || record.hidden) continue;
    const bounds = spanBounds(record.index, record.end);
    if (!bounds) return { ok: false, reason: `empty-part:${key}` };
    intervals.push({
      type: 'part',
      key,
      start: record.index,
      end: record.end,
      bounds,
      parentMatrix: record.parentAbs.slice(),
    });
  }
  intervals.sort((a, b) => a.start - b.start);
  for (let i = 1; i < intervals.length; i++) {
    if (intervals[i].start <= intervals[i - 1].end) {
      return { ok: false, reason: 'nested-parts' };
    }
  }

  const animatedOrder = new Uint8Array(records.length);
  for (const part of intervals) {
    for (let i = part.start; i <= part.end; i++) animatedOrder[i] = 1;
  }
  const orderEnd = records.map((record) => record.end);

  const items = [];
  let cursor = 0;
  const pushStatic = (start, end) => {
    if (start > end) return true;
    if (spanHasFilter(start, end)) return false;
    const bounds = spanBounds(start, end);
    if (bounds) items.push({ type: 'static', start, end, bounds });
    return true;
  };
  for (const part of intervals) {
    if (!pushStatic(cursor, part.start - 1)) return { ok: false, reason: 'static-has-filter' };
    items.push(part);
    cursor = part.end + 1;
  }
  if (!pushStatic(cursor, records.length - 1)) return { ok: false, reason: 'static-has-filter' };

  return {
    ok: true,
    nodeCount: records.length,
    orderEnd,
    hiddenOrder: Uint8Array.from(records, (record) => (record.hidden ? 1 : 0)),
    animatedOrder,
    items,
    parts: Object.fromEntries(intervals.map((part) => [part.key, part])),
  };
}

/** Prune a freshly built scene (same tree shape) to one layer plan item. */
export function buildLayerScene(freshScene, plan, item) {
  if (!freshScene || !plan?.ok || !item) return null;
  if (item.type === 'part') {
    const nodes = preorderSceneNodes(freshScene);
    if (nodes.length !== plan.nodeCount) return null;
    const node = nodes[item.start];
    if (!node) return null;
    return { ...freshScene, children: [node] };
  }
  let index = 0;
  const prune = (node) => {
    const order = index;
    if (plan.hiddenOrder?.[order]) {
      index = Math.max(index + 1, (plan.orderEnd[order] ?? order) + 1);
      return null;
    }
    if (plan.animatedOrder[order]) {
      index = Math.max(index + 1, (plan.orderEnd[order] ?? order) + 1);
      return null;
    }
    index += 1;
    if (node.kind !== 'group') {
      return order >= item.start && order <= item.end ? node : null;
    }
    const children = [];
    for (const child of node.children || []) {
      const kept = prune(child);
      if (kept) children.push(kept);
    }
    if (!children.length) return null;
    return { ...node, children };
  };
  const children = [];
  for (const child of freshScene.children || []) {
    const kept = prune(child);
    if (kept) children.push(kept);
  }
  if (index !== plan.nodeCount) return null;
  return children.length ? { ...freshScene, children } : null;
}
