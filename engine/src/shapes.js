// Basic shape geometry, expressed as the same segment records as path data.

import { LINE, QUAD, CUBIC, arcToCubics } from './path.js';

const KAPPA = 0.5522847498307936; // 4/3*tan(pi/8): circle quadrant control distance

const seg = (kind, p0, p1, p2, p3) => ({ kind, p0, p1, p2, p3 });

function collect(segments) {
  const subpaths = [];
  let start = 0;
  let currentStart = null;
  for (let i = 0; i < segments.length; i++) {
    const s = segments[i];
    if (currentStart === null) currentStart = s.p0;
    const closes = i === segments.length - 1;
    if (closes) subpaths.push({ start, end: i + 1, closed: true, startPoint: currentStart });
  }
  if (!subpaths.length && segments.length) {
    subpaths.push({ start: 0, end: segments.length, closed: false, startPoint: segments[0].p0 });
  }
  return subpaths;
}

export function rectSegments(x, y, w, h, rx = 0, ry = 0) {
  if (!(w > 0) || !(h > 0)) return null;
  let radX = Math.max(0, rx);
  let radY = Math.max(0, ry);
  if (radX > w / 2) radX = w / 2;
  if (radY > h / 2) radY = h / 2;
  if (radX === 0 && radY !== 0) radX = radY;
  if (radY === 0 && radX !== 0) radY = radX;
  if (radX === 0) {
    const p = [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
    return [
      seg(LINE, p[0], p[1], p[1], p[1]),
      seg(LINE, p[1], p[2], p[2], p[2]),
      seg(LINE, p[2], p[3], p[3], p[3]),
      seg(LINE, p[3], p[0], p[0], p[0]),
    ];
  }
  const kx = radX * KAPPA;
  const ky = radY * KAPPA;
  const x0 = x;
  const y0 = y;
  const x1 = x + w;
  const y1 = y + h;
  const out = [];
  const line = (a, b) => out.push(seg(LINE, a, b, b, b));
  const curve = (a, c1, c2, b) => out.push(seg(CUBIC, a, c1, c2, b));
  line([x0 + radX, y0], [x1 - radX, y0]);
  curve([x1 - radX, y0], [x1 - radX + kx, y0], [x1, y0 + radY - ky], [x1, y0 + radY]);
  line([x1, y0 + radY], [x1, y1 - radY]);
  curve([x1, y1 - radY], [x1, y1 - radY + ky], [x1 - radX + kx, y1], [x1 - radX, y1]);
  line([x1 - radX, y1], [x0 + radX, y1]);
  curve([x0 + radX, y1], [x0 + radX - kx, y1], [x0, y1 - radY + ky], [x0, y1 - radY]);
  line([x0, y1 - radY], [x0, y0 + radY]);
  curve([x0, y0 + radY], [x0, y0 + radY - ky], [x0 + radX - kx, y0], [x0 + radX, y0]);
  return out;
}

export function ellipseSegments(cx, cy, rx, ry) {
  if (!(rx > 0) || !(ry > 0)) return null;
  const kx = rx * KAPPA;
  const ky = ry * KAPPA;
  return [
    seg(CUBIC, [cx + rx, cy], [cx + rx, cy + ky], [cx + kx, cy + ry], [cx, cy + ry]),
    seg(CUBIC, [cx, cy + ry], [cx - kx, cy + ry], [cx - rx, cy + ky], [cx - rx, cy]),
    seg(CUBIC, [cx - rx, cy], [cx - rx, cy - ky], [cx - kx, cy - ry], [cx, cy - ry]),
    seg(CUBIC, [cx, cy - ry], [cx + kx, cy - ry], [cx + rx, cy - ky], [cx + rx, cy]),
  ];
}

export function polylineSegments(points, closed) {
  if (points.length < 2) {
    // A single point is not a subpath for filling, but a dot for caps.
    return null;
  }
  const out = [];
  for (let i = 1; i < points.length; i++) {
    out.push(seg(LINE, points[i - 1], points[i], points[i], points[i]));
  }
  if (closed) {
    const last = points[points.length - 1];
    const first = points[0];
    if (last[0] !== first[0] || last[1] !== first[1]) {
      out.push(seg(LINE, last, first, first, first));
    }
  }
  return out;
}

export function lineSegments(x1, y1, x2, y2) {
  return [seg(LINE, [x1, y1], [x2, y2], [x2, y2], [x2, y2])];
}

/** Wrap a segment list with subpath metadata. */
export function withSubpaths(segments, closed = true) {
  if (!segments || !segments.length) return null;
  return { segments, subpaths: collect(segments), closed, bounds: controlBounds(segments) };
}

/** Bounds that include control points: safe for culling and clip regions. */
export function controlBounds(segments) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const s of segments) {
    for (const p of [s.p0, s.p1, s.p2, s.p3]) {
      if (!p) continue;
      if (p[0] < minX) minX = p[0];
      if (p[1] < minY) minY = p[1];
      if (p[0] > maxX) maxX = p[0];
      if (p[1] > maxY) maxY = p[1];
    }
  }
  if (!Number.isFinite(minX)) return [0, 0, 0, 0];
  return [minX, minY, maxX, maxY];
}

/** Transform a segment list by an affine matrix, returning new records. */
export function transformSegments(segments, m) {
  const [a, b, c, d, e, f] = m;
  const tx = (p) => [a * p[0] + c * p[1] + e, b * p[0] + d * p[1] + f];
  const out = new Array(segments.length);
  for (let i = 0; i < segments.length; i++) {
    const s = segments[i];
    out[i] = {
      kind: s.kind,
      p0: tx(s.p0),
      p1: tx(s.p1),
      p2: tx(s.p2),
      p3: tx(s.p3),
    };
  }
  return out;
}
