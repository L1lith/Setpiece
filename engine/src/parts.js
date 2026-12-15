// Parts: the addressable units of a built scene, and the transform deltas that
// animate them.
//
// A part is any node carrying an id or an inkscape:label. The scene tree is
// already the object-space representation of the document: every node stores
// `local`, the factor that turns its parent's matrix into its own, so a part
// transform is an extra factor inserted between a node and its parent and the
// chain is recomposed. Nothing is written into geometry, and recomposition
// always starts from `local` rather than from the previous matrix, so applying
// the same delta twice is idempotent instead of cumulative.
//
// Recomposing is one tree walk plus a 2x3 multiply per node — microseconds
// against a compile pass of milliseconds and a raster pass of hundreds. That is
// why this is enough to animate against the CPU reference now; the display list
// still bakes to device space and moves to object space when a backend needs to
// keep buffers across frames.
import * as M from './matrix.js';
import * as M4 from './mat4.js';

const isElement = (node) => node && (node.kind === 'group' || node.kind === 'shape' ||
  node.kind === 'image' || node.kind === 'text');

/** The name a caller uses to address a node. */
export function partKey(node) {
  return node.id || node.label || null;
}

/**
 * Flatten the scene into addressable parts, parents before children.
 * `path` is the chain of keys from the root, which stays unambiguous when two
 * siblings share a label.
 */
export function collectParts(scene) {
  const parts = [];
  const walk = (node, depth, path, parentKey) => {
    if (!isElement(node)) return;
    const key = partKey(node);
    const nextPath = key ? [...path, key] : path;
    // A shape is wrapped in a group built from the same element, so the two
    // share an id. The wrapper is the part; the inner node is an alias of it.
    if (key && key !== parentKey) {
      parts.push({
        key,
        path: nextPath,
        id: node.id,
        label: node.label,
        tag: node.tag,
        kind: node.kind,
        depth,
        parentKey: parentKey || null,
        translate: [node.matrix[4], node.matrix[5]],
        // Local bounds only: shape nodes carry theirs, groups do not.
        bounds: node.bounds || null,
      });
    }
    for (const child of node.children || []) walk(child, depth + 1, nextPath, key || parentKey);
  };
  for (const child of scene.children || []) walk(child, 0, [], null);
  return parts;
}

/** Keys of parts that can be addressed with applyPartTransforms. */
export function partKeys(scene) {
  return [...new Set(collectParts(scene).map((part) => part.key))];
}

/**
 * Insert per-part deltas and recompose the matrix chain.
 *
 * `deltas` maps a part key to a transform applied in that part's *parent*
 * space, which is what "move this part" means: the delta does not depend on the
 * part's existing transform, so a rotate about the part's own origin does not
 * accumulate from frame to frame.
 *
 * A key that matches both a wrapper and the shape it wraps is applied once: the
 * wrapper is outermost, and its inner node is an alias with an identity local.
 *
 * @returns {{applied: string[], missing: string[]}}
 */
export function applyPartTransforms(scene, deltas = {}) {
  const applied = new Set();
  const seen = new Set();
  const rootMatrix = scene.rootMatrix || scene.matrix || M.identity();
  const walk = (node, parentMatrix, parentKey) => {
    if (!isElement(node)) return;
    const key = partKey(node);
    if (key) seen.add(key);
    const delta = key && key !== parentKey ? deltas[key] : undefined;
    let matrix;
    if (delta) {
      matrix = M.multiply(M.multiply(parentMatrix, delta), node.local || M.identity());
      applied.add(key);
    } else {
      matrix = M.multiply(parentMatrix, node.local || M.identity());
    }
    node.matrix = matrix;
    for (const child of node.children || []) walk(child, matrix, key || parentKey);
  };
  for (const child of scene.children || []) walk(child, rootMatrix, null);
  const missing = Object.keys(deltas).filter((key) => !seen.has(key));
  return { applied: [...applied], missing };
}

/**
 * Apply editor part appearance overrides onto a built user-space scene tree.
 *
 * `visibility` maps a part key to false to hide its subtree; `opacity` maps a
 * key to 0..1 and is wrapped as one opacity layer around that part's subtree so
 * overlapping children composite as a group, exactly like an SVG `opacity`.
 * Visibility inherits down the element chain (parent hidden => descendants
 * hidden), matching scene groups. The flags are reset on every call so an
 * override removal restores the authored appearance without rebuilding the
 * scene. Compile reads `node.partHidden` / `node.partOpacity`.
 */
export function applyPartOverrides(scene, { visibility = null, opacity = null } = {}) {
  const hiddenMap = visibility && typeof visibility === 'object' ? visibility : {};
  const opacityMap = opacity && typeof opacity === 'object' ? opacity : {};
  if (!scene) return;
  const walk = (node, parentKey, parentHidden) => {
    if (!isElement(node)) return;
    const key = partKey(node);
    const primary = Boolean(key && key !== parentKey);
    let hidden = parentHidden;
    let ownOpacity = null;
    if (primary) {
      if (hiddenMap[key] === false || hiddenMap[key] === 0) hidden = true;
      const numeric = Number(opacityMap[key]);
      if (Number.isFinite(numeric)) ownOpacity = Math.max(0, Math.min(1, numeric));
    }
    if (hidden) node.partHidden = true;
    else delete node.partHidden;
    if (ownOpacity != null && ownOpacity < 0.999) node.partOpacity = ownOpacity;
    else delete node.partOpacity;
    for (const child of node.children || []) walk(child, key || parentKey, hidden);
  };
  for (const child of scene.children || []) walk(child, null, false);
}

/**
 * Effective static override for every keyed part node: hidden includes hidden
 * ancestors; opacity is that part's own layer opacity (nested parts composite
 * through nested layers). Used for plan quad opacity/visibility and picks.
 */
export function partStatesForScene(scene, { visibility = null, opacity = null } = {}) {
  const hiddenMap = visibility && typeof visibility === 'object' ? visibility : {};
  const opacityMap = opacity && typeof opacity === 'object' ? opacity : {};
  const out = {};
  if (!scene) return out;
  const walk = (node, parentKey, parentHidden) => {
    if (!isElement(node)) return;
    const key = partKey(node);
    const primary = Boolean(key && key !== parentKey);
    const hidden = parentHidden || (primary && (hiddenMap[key] === false || hiddenMap[key] === 0));
    if (primary) {
      const numeric = Number(opacityMap[key]);
      out[key] = {
        hidden,
        opacity: Number.isFinite(numeric) ? Math.max(0, Math.min(1, numeric)) : 1,
      };
    }
    for (const child of node.children || []) walk(child, key || parentKey, hidden);
  };
  for (const child of scene.children || []) walk(child, null, false);
  return out;
}

/**
 * Self-check: recomposing with no deltas must reproduce every built matrix
 * bit-for-bit. Any node where it does not has a `local` that is not the true
 * parent-to-node factor, and animating it would drift.
 *
 * @returns {{checked: number, mismatched: {path: string, delta: number}[]}}
 */
export function verifyLocals(scene) {
  const mismatched = [];
  let checked = 0;
  const walk = (node, parentMatrix, path) => {
    if (!isElement(node)) return;
    const key = partKey(node);
    const nextPath = key ? [...path, key] : path;
    const recomposed = M.multiply(parentMatrix, node.local || M.identity());
    let worst = 0;
    for (let i = 0; i < 6; i++) worst = Math.max(worst, Math.abs(recomposed[i] - node.matrix[i]));
    checked++;
    if (worst > 1e-12) mismatched.push({ path: nextPath.join(' > ') || '(anonymous)', delta: worst });
    for (const child of node.children || []) walk(child, node.matrix, nextPath);
  };
  for (const child of scene.children || []) walk(child, scene.rootMatrix || scene.matrix || M.identity(), []);
  return { checked, mismatched };
}

/**
 * Local bounds including the visible stroke reach. A scaled part transform
 * scales its stroke as well (stroke outlines are expanded in local space and
 * then transformed), so geometry-only bounds clipped the thick outer stroke
 * once a part was expanded several times: the DeepSand logo shackle at 10x has
 * a 57-unit stroke extending 28.5 units beyond its path bounds while the
 * default safety margin was 6. Miter joins can reach strokeWidth/2 * miterLimit.
 */
export function visualNodeBounds(node) {
  const base = node?.bounds;
  if (!Array.isArray(base)) return null;
  const style = node.style;
  if (node.kind !== 'shape' || !style) return base;
  const stroked = style.strokePaint && style.strokePaint.type !== 'none' && style.strokeWidth > 0;
  if (!stroked) return base;
  const join = style['stroke-linejoin'] || 'miter';
  const limit = Math.max(1, Math.min(4, Number(style['stroke-miterlimit']) || 4));
  const pad = (Number(style.strokeWidth) / 2) * (join === 'miter' ? limit : 1);
  return [base[0] - pad, base[1] - pad, base[2] + pad, base[3] + pad];
}

const partPivotCache = new WeakMap();

/**
 * Pivot for a part's animation rotation/scale, in that part's parent (delta)
 * coordinate space. Geometry in that space is the part subtree transformed by
 * the part node's own local matrix; its bounding centre is the point a rotation
 * or scale must preserve so a part turns in place instead of orbiting the
 * document origin. Cached per scene tree: node locals never change after build.
 */
export function partRestPivot(scene, key) {
  if (!scene || !key) return null;
  let cache = partPivotCache.get(scene);
  if (!cache) {
    cache = new Map();
    partPivotCache.set(scene, cache);
  }
  if (cache.has(key)) return cache.get(key);
  let found = null;
  const find = (node, parentKey) => {
    if (!isElement(node) || found) return;
    const nodeKey = partKey(node);
    if (nodeKey && nodeKey !== parentKey && nodeKey === key) {
      found = node;
      return;
    }
    for (const child of node.children || []) find(child, nodeKey || parentKey);
  };
  for (const child of scene.children || []) find(child, null);
  if (!found) {
    cache.set(key, null);
    return null;
  }
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const visit = (node, matrix) => {
    if (!isElement(node)) return;
    const bounds = visualNodeBounds(node);
    if (bounds) {
      const [x0, y0, x1, y1] = bounds;
      for (const [x, y] of [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]) {
        const [px, py] = M.apply(matrix, x, y);
        if (px < minX) minX = px;
        if (px > maxX) maxX = px;
        if (py < minY) minY = py;
        if (py > maxY) maxY = py;
      }
    }
    for (const child of node.children || []) visit(child, M.multiply(matrix, child.local || M.identity()));
  };
  visit(found, found.local || M.identity());
  const pivot = Number.isFinite(minX) ? [(minX + maxX) / 2, (minY + maxY) / 2] : null;
  cache.set(key, pivot);
  return pivot;
}

/**
 * Device-space bounds of a part's subtree under the current matrices.
 * Used by tooling to report what a part occupies and by editor overlays /
 * alignment. `visual` expands each shape by its stroke reach, matching what
 * the renderer paints.
 */
export function partBounds(scene, key, { visual = false } = {}) {
  let found = null;
  const find = (node) => {
    if (!isElement(node) || found) return;
    if (partKey(node) === key) found = node;
    for (const child of node.children || []) find(child);
  };
  for (const child of scene.children || []) find(child);
  if (!found) return null;
  let minX = Infinity; let minY = Infinity; let maxX = -Infinity; let maxY = -Infinity;
  const visit = (node) => {
    const bounds = visual ? visualNodeBounds(node) : node.bounds;
    if (bounds) {
      const [x0, y0, x1, y1] = bounds;
      for (const [x, y] of [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]) {
        const [dx, dy] = M.apply(node.matrix, x, y);
        if (dx < minX) minX = dx;
        if (dx > maxX) maxX = dx;
        if (dy < minY) minY = dy;
        if (dy > maxY) maxY = dy;
      }
    }
    for (const child of node.children || []) visit(child);
  };
  visit(found);
  return Number.isFinite(minX) ? [minX, minY, maxX, maxY] : null;
}

/**
 * Recompute every node's world matrix as a 4x4, optionally inserting a 3D
 * placement at named parts.
 *
 * A part's placement is applied in its parent's space, exactly like a 2D delta,
 * so `M4.rotateY(30)` on a group tilts that group's plane and carries its
 * children with it. Nodes without a placement stay in the parent's plane
 * (`local` lifts into z = 0), which is why a document with no 3D input produces
 * world matrices whose z row is trivial and can be ignored by the 2D path.
 */
export function applyWorldTransforms(scene, places = {}) {
  const seen = new Set();
  const root = scene.rootWorld || M4.identity();
  const walk = (node, parentWorld, parentKey) => {
    if (!isElement(node)) return;
    const key = partKey(node);
    if (key) seen.add(key);
    const place = key && key !== parentKey ? places[key] : null;
    const local = M4.lift(node.local || M.identity());
    node.world = M4.multiply(M4.multiply(parentWorld, place || M4.identity()), local);
    for (const child of node.children || []) walk(child, node.world, key || parentKey);
  };
  for (const child of scene.children || []) walk(child, root, null);
  return { missing: Object.keys(places).filter((key) => !seen.has(key)) };
}
