// Object space -> screen, through a camera.
//
// This is where 3D geometry meets the rasteriser, and it exists because of a
// property of non-projective lenses: a straight edge in the world is a curve on
// a fisheye screen, so a path cannot be projected vertex by vertex at its
// object-space resolution. Flattening happens in two stages — curves to
// polylines in object space, then *chords* subdivided until the projected
// midpoint of each chord is within a fraction of a pixel of the chord itself.
// That second stage is what keeps fisheye and wide perspective sharp instead of
// faceted, and it is driven by measured error rather than by a guess.
//
// Near-plane clipping happens in view space before the divide, because a point
// with z <= 0 has no projection: dividing there yields infinities and silently
// enormous polygons. Closed contours are clipped as polygons (Sutherland–Hodgman,
// which inserts the cut edge); open polylines are split into runs, because a
// stroked run must not be joined across the cut.
import * as M4 from './mat4.js';

const MAX_SPLIT_DEPTH = 7;

/**
 * Split chords whose projected midpoint leaves the projected chord.
 * Returns object-space points and their view-space images, interleaved.
 */
function refineChords(points, closed, m, camera, tolerancePx) {
  const toView = (x, y) => [
    m[0] * x + m[4] * y + m[12],
    m[1] * x + m[5] * y + m[13],
    m[2] * x + m[6] * y + m[14],
  ];
  const viewPts = points.map((p) => toView(p[0], p[1]));
  const near = camera.near;
  const clipNear = camera.nearClip !== false;
  const outPts = [];
  const outView = [];
  const push = (p, v) => {
    if (outPts.length) {
      const last = outPts[outPts.length - 1];
      if (Math.abs(last[0] - p[0]) < 1e-12 && Math.abs(last[1] - p[1]) < 1e-12) return;
    }
    outPts.push(p);
    outView.push(v);
  };
  const split = (ax, ay, va, bx, by, vb, depth) => {
    if (depth < MAX_SPLIT_DEPTH) {
      const mx = (ax + bx) / 2;
      const my = (ay + by) / 2;
      const vm = toView(mx, my);
      const inFront = !clipNear || (va[2] > near && vb[2] > near && vm[2] > near);
      let needsSplit = !inFront;
      if (inFront) {
        const pa = camera.projectView(va[0], va[1], va[2]);
        const pb = camera.projectView(vb[0], vb[1], vb[2]);
        const pm = camera.projectView(vm[0], vm[1], vm[2]);
        const dx = pb[0] - pa[0];
        const dy = pb[1] - pa[1];
        const len = Math.hypot(dx, dy);
        if (len > 1e-9) {
          needsSplit = Math.abs((pm[0] - pa[0]) * dy - (pm[1] - pa[1]) * dx) / len > tolerancePx;
        } else {
          needsSplit = true;
        }
      }
      if (needsSplit) {
        split(ax, ay, va, mx, my, vm, depth + 1);
        split(mx, my, vm, bx, by, vb, depth + 1);
        return;
      }
    }
    push([bx, by], vb);
  };
  push([points[0][0], points[0][1]], viewPts[0]);
  for (let i = 0; i < points.length - 1; i++) {
    split(points[i][0], points[i][1], viewPts[i],
      points[i + 1][0], points[i + 1][1], viewPts[i + 1], 0);
  }
  if (closed) {
    const n = points.length - 1;
    split(points[n][0], points[n][1], viewPts[n], points[0][0], points[0][1], viewPts[0], 0);
  }
  return { points: outPts, view: outView };
}

function projectViewPoints(viewPts, camera, out) {
  for (const v of viewPts) {
    const s = camera.projectView(v[0], v[1], v[2]);
    if (Number.isFinite(s[0]) && Number.isFinite(s[1])) out.push([s[0], s[1]]);
  }
}

/** Clip a closed view-space polygon against z >= near, inserting the cut edge. */
function clipPolygonNear(viewPts, near) {
  const out = [];
  const n = viewPts.length;
  if (!n) return out;
  for (let i = 0; i < n; i++) {
    const a = viewPts[i];
    const b = viewPts[(i + 1) % n];
    const ain = a[2] > near;
    const bin = b[2] > near;
    if (ain) out.push(a);
    if (ain !== bin) {
      const t = (near - a[2]) / (b[2] - a[2]);
      out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, near]);
    }
  }
  return out;
}

/**
 * Project one object-space contour.
 *
 * @param {number[][]} points object-space points, one contour
 * @param {boolean} closed
 * @param {number[]} world 4x4 object -> world
 * @param {object} camera from camera.js
 * @param {number} tolerancePx projected error that triggers a split
 * @returns {number[][][]} screen-space runs; a closed contour yields at most one
 */
export function projectContour(points, closed, world, camera, tolerancePx = 0.15) {
  if (points.length < 2) return [];
  const m = M4.multiply(camera.view, world);
  const refined = refineChords(points, closed, m, camera, tolerancePx);
  const near = camera.near;
  const clipNear = camera.nearClip !== false;
  if (!clipNear) {
    // A lens that sees behind the camera has no meaningful near plane. Project
    // the refined contour directly; the radial mapping is what places back
    // hemisphere geometry in the outer disc.
    const run = [];
    projectViewPoints(refined.view, camera, run);
    if (closed) return run.length >= 3 ? [run] : [];
    return run.length >= 2 ? [run] : [];
  }
  if (closed) {
    const polygon = clipPolygonNear(refined.view, near);
    if (polygon.length < 3) return [];
    const run = [];
    projectViewPoints(polygon, camera, run);
    return run.length >= 3 ? [run] : [];
  }
  const runs = [];
  let current = [];
  for (let i = 0; i < refined.view.length; i++) {
    const v = refined.view[i];
    if (v[2] > near) {
      current.push(v);
      continue;
    }
    const prev = refined.view[i - 1];
    if (prev && prev[2] > near) {
      const t = (near - prev[2]) / (v[2] - prev[2]);
      current.push([prev[0] + (v[0] - prev[0]) * t, prev[1] + (v[1] - prev[1]) * t, near]);
    }
    if (current.length >= 2) {
      const run = [];
      projectViewPoints(current, camera, run);
      if (run.length >= 2) runs.push(run);
    }
    current = [];
    const next = refined.view[i + 1];
    if (next && next[2] > near) {
      const t = (near - v[2]) / (next[2] - v[2]);
      current.push([v[0] + (next[0] - v[0]) * t, v[1] + (next[1] - v[1]) * t, near]);
    }
  }
  if (current.length >= 2) {
    const run = [];
    projectViewPoints(current, camera, run);
    if (run.length >= 2) runs.push(run);
  }
  return runs;
}

/** Project a single object-space point to a pixel, or null if not visible. */
export function projectPoint(x, y, world, camera) {
  const m = M4.multiply(camera.view, world);
  const v = [
    m[0] * x + m[4] * y + m[12],
    m[1] * x + m[5] * y + m[13],
    m[2] * x + m[6] * y + m[14],
  ];
  if (camera.nearClip !== false && !(v[2] > camera.near)) return null;
  const s = camera.projectView(v[0], v[1], v[2]);
  return Number.isFinite(s[0]) && Number.isFinite(s[1]) ? [s[0], s[1]] : null;
}

/**
 * Perpendicular distance from the camera to a node's plane, in world units.
 *
 * Painter ordering by the mean depth of a part's geometry is wrong for a flat
 * artwork seen at an angle: every shape lies on the same plane, but their
 * centroids sit at different depths, so a background plate centred at the
 * origin would be painted over a badge near its top edge. The plane itself has
 * one distance, and every coplanar node — regardless of its 2D transform —
 * computes the same value. Placed parts get their own plane and therefore a
 * different value, which is exactly the distinction depth ordering needs.
 *
 * The normal is not sign-corrected: a part rotated 180 degrees is still drawn
 * two-sided, and only the magnitude matters for ordering parallel planes.
 */
export function planeDepth(world, camera) {
  if (!world) return 0;
  const invView = M4.invert(camera.view);
  if (!invView) return 0;
  const eye = [invView[12], invView[13], invView[14]];
  const p = [world[12], world[13], world[14]];
  const nx = world[8];
  const ny = world[9];
  const nz = world[10];
  const len = Math.hypot(nx, ny, nz);
  if (len < 1e-12) return 0;
  return Math.abs((nx * (p[0] - eye[0]) + ny * (p[1] - eye[1]) + nz * (p[2] - eye[2])) / len);
}

/**
 * Pixels per object unit near a point, from finite differences on the plane.
 * Used to choose a flattening tolerance: if curves are flattened too coarsely
 * before projection, chord refinement cannot recover them.
 */
export function planeScaleAt(x, y, world, camera) {
  const m = M4.multiply(camera.view, world);
  const h = 0.5;
  const project = (px, py) => {
    const v = [m[0] * px + m[4] * py + m[12], m[1] * px + m[5] * py + m[13], m[2] * px + m[6] * py + m[14]];
    if (camera.nearClip !== false && !(v[2] > camera.near)) return null;
    const s = camera.projectView(v[0], v[1], v[2]);
    return Number.isFinite(s[0]) && Number.isFinite(s[1]) ? s : null;
  };
  const c = project(x, y);
  if (!c) return null;
  const dx = project(x + h, y);
  const dy = project(x, y + h);
  if (!dx || !dy) return null;
  return Math.max(Math.hypot(dx[0] - c[0], dx[1] - c[1]), Math.hypot(dy[0] - c[0], dy[1] - c[1])) / h;
}

/**
 * Turn projected runs into the line geometry the rasteriser consumes.
 * Each run becomes its own subpath so a clip cannot join runs with a chord.
 */
export function toLineGeometry(runs, closed) {
  const segments = [];
  const subpaths = [];
  for (const run of runs) {
    if (!run || run.length < 2) continue;
    const start = segments.length;
    for (let i = 0; i < run.length - 1; i++) {
      const a = run[i];
      const b = run[i + 1];
      segments.push({ kind: 0, p0: a, p1: b, p2: b, p3: b });
    }
    if (segments.length > start) subpaths.push({ start, end: segments.length, closed: Boolean(closed) });
  }
  return segments.length ? { segments, subpaths } : null;
}
