// Screen picking for the 3D editor.
//
// A click is unprojected onto every candidate shape's own plane and tested
// against that shape's local bounds. This works for any camera because it uses
// the same project/ray pair as the renderer: no projection matrix, no special
// case for fisheye. Coplanar shapes all report the same plane distance, so ties
// fall back to document order — the one painted last is the one on top.
import { planeUnprojector } from './camera.js';
import { projectPoint, planeDepth } from './project.js';
import { partKey } from './parts.js';

const isShape = (node) => node && node.kind === 'shape' && node.bounds;

/**
 * @param {object} scene built scene with `world` matrices (camera path)
 * @param {object} camera
 * @param {number} px screen pixel
 * @param {number} py screen pixel
 * @returns {{key: string, node: object, depth: number}|null}
 */
export function pickPart(scene, camera, px, py) {
  if (!scene || !camera) return null;
  let best = null;
  let sequence = 0;
  const visit = (node) => {
    if (!node) return;
    if (isShape(node) && node.world) {
      sequence++;
      const bounds = node.bounds;
      const unproject = planeUnprojector(camera, node.world);
      const hit = unproject ? unproject(px, py) : null;
      if (hit && hit[0] >= bounds[0] && hit[0] <= bounds[2] &&
          hit[1] >= bounds[1] && hit[1] <= bounds[3]) {
        const depth = planeDepth(node.world, camera);
        const key = partKey(node);
        if (!key) return;
        if (!best || depth < best.depth - 1e-6 ||
            (Math.abs(depth - best.depth) <= 1e-6 && sequence > best.sequence)) {
          best = { key, node, depth, sequence };
        }
      }
    }
    for (const child of node.children || []) visit(child);
  };
  for (const child of scene.children || []) visit(child);
  return best ? { key: best.key, node: best.node, depth: best.depth } : null;
}

/**
 * Screen-space bounds of a part's geometry, for the editor's selection box.
 * Uses each descendant shape's own world matrix, so a group selection covers
 * the tilted parts it actually contains rather than a box around its origin.
 *
 * @returns {[number, number, number, number] | null} [minX, minY, maxX, maxY]
 */
export function partScreenBounds(scene, camera, key) {
  if (!scene || !camera || !key) return null;
  const node = findPart(scene, key);
  if (!node) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const visit = (current) => {
    if (!current) return;
    if (isShape(current) && current.world) {
      const [x0, y0, x1, y1] = current.bounds;
      for (const [x, y] of [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]) {
        const p = projectPoint(x, y, current.world, camera);
        if (!p) continue;
        if (p[0] < minX) minX = p[0];
        if (p[0] > maxX) maxX = p[0];
        if (p[1] < minY) minY = p[1];
        if (p[1] > maxY) maxY = p[1];
      }
    }
    for (const child of current.children || []) visit(child);
  };
  visit(node);
  return Number.isFinite(minX) ? [minX, minY, maxX, maxY] : null;
}

/** Map a screen pixel to a point in a node's local object space. */
export function partPlanePoint(camera, node, px, py) {
  if (!camera || !node || !node.world) return null;
  const unproject = planeUnprojector(camera, node.world);
  return unproject ? unproject(px, py) : null;
}

function findPart(scene, key) {
  let found = null;
  const visit = (node) => {
    if (!node || found) return;
    if ((node.kind === 'group' || node.kind === 'shape' || node.kind === 'image') && partKey(node) === key) {
      found = node;
      return;
    }
    for (const child of node.children || []) visit(child);
  };
  for (const child of scene.children || []) visit(child);
  return found;
}
