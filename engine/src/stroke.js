// Stroke geometry: flattening, dashing, and outline construction.
//
// Strokes become filled outlines in user space, then get transformed with the
// rest of the geometry. Doing it this way (rather than stroking after the
// transform) is what makes a non-uniform scale produce an elliptical pen, as
// Cairo does, instead of a widened round one.
//
// Outline construction follows the standard annulus technique: walk the left
// offset forward, the right offset backward, and fill the result non-zero. Inner
// joins are allowed to fold, because a fold is exactly a zero-area overlap that
// non-zero winding already handles.

const EPS = 1e-9;

export function flattenSubpaths(segments, subpaths, tolerance) {
  const polys = [];
  let index = 0;
  for (const sp of subpaths) {
    if (sp.end <= sp.start) continue;
    const points = [];
    const first = segments[sp.start].p0;
    points.push([first[0], first[1]]);
    for (let i = sp.start; i < sp.end; i++) {
      const seg = segments[i];
      flattenSegment(seg, tolerance, points);
    }
    // Merge an explicit closing point with the first point.
    if (points.length > 1) {
      const a = points[0];
      const b = points[points.length - 1];
      if (Math.abs(a[0] - b[0]) < EPS && Math.abs(a[1] - b[1]) < EPS) points.pop();
    }
    // Last-resort guard: a subpath that flattens past this is a degenerate
    // transform, not artwork, and it must not stall the frame.
    if (points.length > 40000) points.length = 40000;
    if (points.length) polys.push({ points, closed: !!sp.closed });
    index++;
  }
  return polys;
}

function flattenSegment(seg, tolerance, out) {
  const { kind, p0, p1, p2, p3 } = seg;
  if (kind === 0) {
    out.push([p1[0], p1[1]]);
    return;
  }
  if (kind === 1) {
    flattenQuad(p0, p1, p2, tolerance, out);
    return;
  }
  flattenCubic(p0, p1, p2, p3, tolerance, out, 0);
}

function flattenQuad(p0, p1, p2, tolerance, out, depth = 0) {
  // Distance of the control point from the chord bounds the curve error.
  const dx = p2[0] - p0[0];
  const dy = p2[1] - p0[1];
  const d = Math.abs((p1[0] - p2[0]) * dy - (p1[1] - p2[1]) * dx);
  const len2 = dx * dx + dy * dy;
  const chord = Math.sqrt(len2);
  const rel = chord > 0 ? d <= chord * chord * 0.005 : false;
  if (depth >= 14 || (len2 > 0 && (d * d) <= tolerance * tolerance * len2) || rel) {
    out.push([p2[0], p2[1]]);
    return;
  }
  const m01 = [(p0[0] + p1[0]) / 2, (p0[1] + p1[1]) / 2];
  const m12 = [(p1[0] + p2[0]) / 2, (p1[1] + p2[1]) / 2];
  const mid = [(m01[0] + m12[0]) / 2, (m01[1] + m12[1]) / 2];
  flattenQuad(p0, m01, mid, tolerance, out, depth + 1);
  flattenQuad(mid, m12, p2, tolerance, out, depth + 1);
}

function flattenCubic(p0, p1, p2, p3, tolerance, out, depth) {
  // Flatness: max distance of both controls from the chord.
  const dx = p3[0] - p0[0];
  const dy = p3[1] - p0[1];
  const len2 = dx * dx + dy * dy;
  let flat;
  if (len2 < EPS) {
    flat = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) + Math.hypot(p2[0] - p0[0], p2[1] - p0[1]);
  } else {
    const d1 = Math.abs((p1[0] - p3[0]) * dy - (p1[1] - p3[1]) * dx) / Math.sqrt(len2);
    const d2 = Math.abs((p2[0] - p3[0]) * dy - (p2[1] - p3[1]) * dx) / Math.sqrt(len2);
    flat = Math.max(d1, d2);
  }
  const chord = Math.sqrt(len2);
  // Accept when within the absolute tolerance, or within 0.5% of the chord
  // (a relative bound keeps huge transformed curves from exploding).
  if (depth >= 14 || flat <= tolerance || (chord > 0 && flat <= chord * 0.005)) {
    out.push([p3[0], p3[1]]);
    return;
  }
  const p01 = mid(p0, p1);
  const p12 = mid(p1, p2);
  const p23 = mid(p2, p3);
  const p012 = mid(p01, p12);
  const p123 = mid(p12, p23);
  const p0123 = mid(p012, p123);
  flattenCubic(p0, p01, p012, p0123, tolerance, out, depth + 1);
  flattenCubic(p0123, p123, p23, p3, tolerance, out, depth + 1);
}

const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];

function dist(a, b) { return Math.hypot(b[0] - a[0], b[1] - a[1]); }

function cleanPoints(points, closed) {
  const out = [];
  for (const p of points) {
    if (!out.length || dist(out[out.length - 1], p) > EPS) out.push(p);
  }
  if (closed && out.length > 1 && dist(out[0], out[out.length - 1]) <= EPS) out.pop();
  return out;
}

/**
 * Split polylines against a dash pattern.
 * @returns {Array<{points: number[][], closed: boolean}>} open runs
 */
export function applyDash(polylines, dashArray, dashOffset) {
  if (!dashArray || !dashArray.length) return polylines;
  const pattern = dashArray;
  const total = pattern.reduce((a, b) => a + b, 0);
  if (!(total > 0)) return polylines;

  const out = [];
  for (const poly of polylines) {
    const pts = poly.points;
    if (pts.length < 2) { out.push(poly); continue; }
    const walk = poly.closed ? pts.concat([pts[0]]) : pts.slice();

    // Normalise the offset into the pattern (SVG shifts the pattern start back).
    let offset = dashOffset % total;
    if (offset < 0) offset += total;
    let patternIndex = 0;
    let phase = pattern[0];
    while (offset >= phase) {
      offset -= phase;
      patternIndex = (patternIndex + 1) % pattern.length;
      phase = pattern[patternIndex];
    }
    let remaining = phase - offset;
    let on = patternIndex % 2 === 0;

    let current = null;
    const beginRun = (at) => { current = { points: [[at[0], at[1]]], closed: false }; };
    const finishRun = (at) => {
      if (!current) return;
      current.points.push([at[0], at[1]]);
      if (current.points.length >= 2) out.push(current);
      current = null;
    };

    if (on) beginRun(walk[0]);
    let cursor = walk[0];
    for (let i = 1; i < walk.length; i++) {
      let target = walk[i];
      let segLen = dist(cursor, target);
      while (segLen > remaining) {
        const t = remaining / segLen;
        const cut = [cursor[0] + (target[0] - cursor[0]) * t, cursor[1] + (target[1] - cursor[1]) * t];
        if (on) finishRun(cut);
        else beginRun(cut);
        on = !on;
        cursor = cut;
        segLen = dist(cursor, target);
        patternIndex = (patternIndex + 1) % pattern.length;
        remaining = pattern[patternIndex];
        if (remaining === 0) { remaining = EPS; }
      }
      remaining -= segLen;
      if (on && current) current.points.push([target[0], target[1]]);
      cursor = target;
    }
    if (on) finishRun(cursor);

    // A closed path whose first and last runs are both "on" is one run across
    // the seam: merge them so the join there is not painted as two caps.
    if (poly.closed && out.length >= 2) {
      const last = out[out.length - 1];
      const first = out[0];
      if (last.points.length > 1 && first.points.length > 1) {
        const merged = { points: last.points.concat(first.points), closed: false };
        out[out.length - 1] = merged;
        out.shift();
        out.push(merged);
      }
    }
  }
  return out;
}

const leftNormal = (d) => [-d[1], d[0]];
const normalize = (v) => {
  const len = Math.hypot(v[0], v[1]);
  return len < EPS ? [0, 0] : [v[0] / len, v[1] / len];
};

/**
 * Build a filled outline for one polyline.
 * @param {number[][]} points
 * @param {boolean} closed
 * @param {object} opts { halfWidth, cap, join, miterLimit }
 * @returns {Array<{kind:number, p0:number[], p1:number[]}>|null}
 */
function outlinePolyline(points, closed, opts) {
  const { halfWidth: h, cap, join, miterLimit } = opts;
  const pts = cleanPoints(points, closed);
  if (pts.length < 2) {
    if (closed) return null;
    // A zero-length subpath is a dot under round/square caps.
    if (pts.length === 1) {
      if (cap === 'round') return circlePolygon(pts[0], h);
      if (cap === 'square') return squarePolygon(pts[0], h);
    }
    return null;
  }

  const n = pts.length;
  const dirs = [];
  const segCount = closed ? n : n - 1;
  for (let i = 0; i < segCount; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % n];
    dirs.push(normalize([b[0] - a[0], b[1] - a[1]]));
  }

  const left = [];
  const right = [];
  const pushJoin = (arr, vertex, d0, d1, sideSign) => {
    const n0 = mul(leftNormal(d0), sideSign);
    const n1 = mul(leftNormal(d1), sideSign);
    const a = add(vertex, mul(n0, h));
    const b = add(vertex, mul(n1, h));
    const cross = d0[0] * d1[1] - d0[1] * d1[0];
    const dot = d0[0] * d1[0] + d0[1] * d1[1];
    // Outer side of the turn: for the left offset that is a right turn.
    const outer = sideSign > 0 ? cross < -EPS : cross > EPS;
    if (Math.abs(cross) < EPS && dot > 0) { arr.push(a); return; }
    if (!outer) { arr.push(a); arr.push(b); return; }
    if (join === 'round') {
      arr.push(a);
      const a0 = Math.atan2(n0[1], n0[0]);
      const a1 = Math.atan2(n1[1], n1[0]);
      let delta = a1 - a0;
      while (delta > Math.PI) delta -= 2 * Math.PI;
      while (delta < -Math.PI) delta += 2 * Math.PI;
      const steps = Math.max(1, Math.ceil(Math.abs(delta) / (Math.PI / 8)));
      for (let k = 1; k < steps; k++) {
        const ang = a0 + (delta * k) / steps;
        arr.push([vertex[0] + Math.cos(ang) * h, vertex[1] + Math.sin(ang) * h]);
      }
      arr.push(b);
      return;
    }
    if (join === 'miter' || join === 'miter-clip') {
      const denom = d0[0] * d1[1] - d0[1] * d1[0];
      if (Math.abs(denom) > EPS) {
        const diff = [b[0] - a[0], b[1] - a[1]];
        const t = (diff[0] * d1[1] - diff[1] * d1[0]) / denom;
        const p = [a[0] + d0[0] * t, a[1] + d0[1] * t];
        const ratio = dist(p, vertex) / h;
        if (ratio <= miterLimit) { arr.push(p); return; }
      }
      arr.push(a); arr.push(b);
      return;
    }
    arr.push(a); arr.push(b);
  };

  if (closed) {
    for (let i = 0; i < n; i++) {
      const d0 = dirs[(i - 1 + n) % n];
      const d1 = dirs[i % n];
      pushJoin(left, pts[i], d0, d1, 1);
      pushJoin(right, pts[i], d0, d1, -1);
    }
  } else {
    left.push(add(pts[0], mul(leftNormal(dirs[0]), h)));
    left[right.length] ; // no-op to keep intent obvious
    for (let i = 1; i < n - 1; i++) {
      pushJoin(left, pts[i], dirs[i - 1], dirs[i], 1);
      pushJoin(right, pts[i], dirs[i - 1], dirs[i], -1);
    }
    left.push(add(pts[n - 1], mul(leftNormal(dirs[n - 2]), h)));
    right.push(add(pts[n - 1], mul(leftNormal(dirs[n - 2]), -h)));
    // The right side was also seeded above by pushJoin for interior vertices.
  }
  if (!closed) {
    // right[0] must be the start vertex's right offset.
    right.unshift(add(pts[0], mul(leftNormal(dirs[0]), -h)));
  }

  const contour = [];
  for (const p of left) contour.push(p);
  if (closed) {
    // Walk the left offsets all the way round (including the closing edge),
    // seam across to the right offsets, and come back round those. Simply
    // concatenating left with reversed(right) leaves out the offsets of the
    // segment from pts[n-1] back to pts[0]: the join points at its two ends
    // are joined by radial seams instead, so the stroke vanishes along the
    // edge that `Z` closes. On the DeepSand logo that erased the top of the
    // shackle; on a stroked triangle it erases one whole side.
    const ring = [...left, left[0], right[0], ...right.slice(1).reverse(), right[0]];
    return polygonToSegments(ring, true);
  }

  // End cap.
  appendCap(contour, pts[n - 1], dirs[n - 2], h, cap, false);
  for (let i = right.length - 1; i >= 0; i--) contour.push(right[i]);
  // Start cap.
  appendCap(contour, pts[0], dirs[0], h, cap, true);
  return polygonToSegments(contour, true);
}

function appendCap(contour, at, dir, h, cap, atStart) {
  const nLeft = mul(leftNormal(dir), 1);
  const nRight = mul(leftNormal(dir), -1);
  const outward = atStart ? mul(dir, -1) : dir;
  if (cap === 'square') {
    const from = atStart ? nRight : nLeft;
    const to = atStart ? nLeft : nRight;
    contour.push(add(at, add(mul(from, h), mul(outward, h))));
    contour.push(add(at, add(mul(to, h), mul(outward, h))));
    return;
  }
  if (cap === 'round') {
    const fromVector = atStart ? nRight : nLeft;
    const toVector = atStart ? nLeft : nRight;
    const fromAngle = Math.atan2(fromVector[1], fromVector[0]);
    const toAngle = Math.atan2(toVector[1], toVector[0]);
    // A half turn is ambiguous in atan2: both +pi and -pi reach the target.
    // Pick the one whose midpoint points outward, or the cap folds back into
    // the stroke and paints a bow-tie.
    let delta = toAngle - fromAngle;
    while (delta > Math.PI) delta -= 2 * Math.PI;
    while (delta <= -Math.PI) delta += 2 * Math.PI;
    const outwardAngle = Math.atan2(outward[1], outward[0]);
    let mid = fromAngle + delta / 2;
    let diff = Math.abs(((mid - outwardAngle + Math.PI * 3) % (Math.PI * 2)) - Math.PI);
    if (diff > Math.PI / 2) {
      delta = delta > 0 ? delta - 2 * Math.PI : delta + 2 * Math.PI;
    }
    const steps = Math.max(2, Math.ceil(Math.abs(delta) / (Math.PI / 8)));
    for (let k = 1; k < steps; k++) {
      const ang = fromAngle + (delta * k) / steps;
      contour.push([at[0] + Math.cos(ang) * h, at[1] + Math.sin(ang) * h]);
    }
    return;
  }
  // butt: straight across, nothing to add.
}

function mul(v, s) { return [v[0] * s, v[1] * s]; }
function add(a, b) { return [a[0] + b[0], a[1] + b[1]]; }

function circlePolygon(center, r) {
  const pts = [];
  const steps = Math.max(8, Math.ceil(Math.PI * 2 * r / 0.5));
  for (let i = 0; i < steps; i++) {
    const a = (i / steps) * Math.PI * 2;
    pts.push([center[0] + Math.cos(a) * r, center[1] + Math.sin(a) * r]);
  }
  return polygonToSegments(pts, true);
}

function squarePolygon(center, r) {
  const pts = [
    [center[0] - r, center[1] - r],
    [center[0] + r, center[1] - r],
    [center[0] + r, center[1] + r],
    [center[0] - r, center[1] + r],
  ];
  return polygonToSegments(pts, true);
}

function polygonToSegments(ring, closed) {
  const segments = [];
  const n = ring.length;
  if (n < 3) return null;
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const a = ring[i];
    const b = ring[(i + 1) % n];
    if (dist(a, b) <= EPS) continue;
    segments.push({ kind: 0, p0: a, p1: b, p2: b, p3: b });
  }
  return segments.length ? segments : null;
}

/**
 * Convert stroke style into one outline segment list.
 * @param {Array<{points,closed}>} polylines flattened geometry in user space
 * @param {object} stroke { width, cap, join, miterLimit, dashArray, dashOffset }
 */
export function strokeToOutline(polylines, stroke) {
  const halfWidth = stroke.width / 2;
  if (!(halfWidth > 0)) return null;
  const opts = {
    halfWidth,
    cap: stroke.cap || 'butt',
    join: stroke.join || 'miter',
    miterLimit: stroke.miterLimit == null ? 4 : stroke.miterLimit,
  };
  const pieces = stroke.dashArray && stroke.dashArray.length
    ? applyDash(polylines, stroke.dashArray, stroke.dashOffset || 0)
    : polylines;
  const segments = [];
  const subpaths = [];
  for (const piece of pieces) {
    const segs = outlinePolyline(piece.points, piece.closed, opts);
    if (!segs) continue;
    const start = segments.length;
    for (const s of segs) segments.push(s);
    // Each dash, cap dot and cap end is its own closed contour; merging them
    // would make the rasterizer bridge the gaps between dashes.
    subpaths.push({ start, end: segments.length, closed: true });
  }
  return segments.length ? { segments, subpaths } : null;
}
