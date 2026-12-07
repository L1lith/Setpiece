// SVG path data: grammar, subpath tracking, and arc conversion.
//
// Segment kinds mirror ProGPU's Segment.segmentType so the same geometry can
// be uploaded to its WGSL rasterizer unchanged:
//   0 line, 1 quadratic, 2 cubic (3 arc, 4 conic, 5 rational cubic unused here)
//
// Arcs are converted to cubic Beziers here because Inkscape's display path is
// Cairo, and Cairo converts elliptical arcs to Beziers before rasterizing.
// Matching that conversion is a parity decision, not a shortcut.

export const LINE = 0;
export const QUAD = 1;
export const CUBIC = 2;
export const ARC = 3;

const MAX_CUBICS_PER_ARC = 4;

function line(p0, p1) {
  return { kind: LINE, p0, p1, p2: p1, p3: p1 };
}
function quad(p0, p2, p3) {
  return { kind: QUAD, p0, p1: p2, p2: p3, p3 };
}
function cubic(p0, p1, p2, p3) {
  return { kind: CUBIC, p0, p1, p2, p3 };
}

/**
 * Convert one SVG endpoint-parameterised arc into cubic segments.
 * Algorithm: F.6.5 endpoint -> centre conversion from the SVG 1.1 spec,
 * then split into <=90 degree spans (Cairo's tolerance behaviour).
 * @returns {Array} cubic segments, possibly empty for degenerate arcs
 */
export function arcToCubics(p0, rx, ry, xAxisRotation, largeArc, sweep, p1) {
  let [x1, y1] = p0;
  let [x2, y2] = p1;
  if (x1 === x2 && y1 === y2) return [];
  rx = Math.abs(rx);
  ry = Math.abs(ry);
  if (rx === 0 || ry === 0) return [line(p0, p1)];

  const phi = ((xAxisRotation % 360) * Math.PI) / 180;
  const cosPhi = Math.cos(phi);
  const sinPhi = Math.sin(phi);

  // Step 1: compute (x1', y1').
  const dx2 = (x1 - x2) / 2;
  const dy2 = (y1 - y2) / 2;
  const x1p = cosPhi * dx2 + sinPhi * dy2;
  const y1p = -sinPhi * dx2 + cosPhi * dy2;

  // Correct out-of-range radii (F.6.6).
  const lambda = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry);
  if (lambda > 1) {
    const s = Math.sqrt(lambda);
    rx *= s;
    ry *= s;
  }

  const rx2 = rx * rx;
  const ry2 = ry * ry;
  const num = rx2 * ry2 - rx2 * y1p * y1p - ry2 * x1p * x1p;
  const den = rx2 * y1p * y1p + ry2 * x1p * x1p;
  let coef = den === 0 ? 0 : Math.sqrt(Math.max(0, num / den));
  if (largeArc === sweep) coef = -coef;

  const cxp = (coef * rx * y1p) / ry;
  const cyp = (-coef * ry * x1p) / rx;
  const cx = cosPhi * cxp - sinPhi * cyp + (x1 + x2) / 2;
  const cy = sinPhi * cxp + cosPhi * cyp + (y1 + y2) / 2;

  const angle = (ux, uy, vx, vy) => {
    const dot = ux * vx + uy * vy;
    const len = Math.hypot(ux, uy) * Math.hypot(vx, vy);
    let a = Math.acos(Math.max(-1, Math.min(1, len === 0 ? 1 : dot / len)));
    if (ux * vy - uy * vx < 0) a = -a;
    return a;
  };

  const theta1 = angle(1, 0, (x1p - cxp) / rx, (y1p - cyp) / ry);
  let delta = angle(
    (x1p - cxp) / rx,
    (y1p - cyp) / ry,
    (-x1p - cxp) / rx,
    (-y1p - cyp) / ry,
  );
  if (!sweep && delta > 0) delta -= 2 * Math.PI;
  else if (sweep && delta < 0) delta += 2 * Math.PI;

  const count = Math.max(1, Math.ceil(Math.abs(delta) / (Math.PI / 2)));
  const step = delta / count;
  // Control-point distance for a unit arc span, 4/3*tan(span/4).
  const alpha = (4 / 3) * Math.tan(step / 4);

  const pointAt = (t) => {
    const ct = Math.cos(t);
    const st = Math.sin(t);
    return [cx + rx * ct * cosPhi - ry * st * sinPhi, cy + rx * ct * sinPhi + ry * st * cosPhi];
  };
  const tangentAt = (t) => {
    const ct = Math.cos(t);
    const st = Math.sin(t);
    return [-rx * st * cosPhi - ry * ct * sinPhi, -rx * st * sinPhi + ry * ct * cosPhi];
  };

  const out = [];
  let t = theta1;
  let from = p0;
  for (let k = 0; k < count; k++) {
    const t2 = t + step;
    const end = k === count - 1 ? p1 : pointAt(t2);
    const tan1 = tangentAt(t);
    const tan2 = tangentAt(t2);
    out.push(cubic(
      from,
      [from[0] + alpha * tan1[0], from[1] + alpha * tan1[1]],
      [end[0] - alpha * tan2[0], end[1] - alpha * tan2[1]],
      end,
    ));
    from = end;
    t = t2;
  }
  return out;
}

const NUM_AT = /[+-]?(?:\d*\.\d+|\d+\.?)(?:[eE][+-]?\d+)?/y;
const WSP = /[\s,]*/y;

/**
 * Tokenise and execute path data into segments plus subpath bookkeeping.
 * @param {string} d
 * @returns {{segments: Array, subpaths: Array<{start:number, end:number, closed:boolean}>, bbox: number[]}}
 */
export function parsePath(d) {
  const segments = [];
  const subpaths = [];
  const src = String(d ?? '');
  let i = 0;
  const len = src.length;
  let cmd = '';
  let x = 0;
  let y = 0;
  let startX = 0;
  let startY = 0;
  // Reflection state for S/T shorthand.
  let prevCubicCtrl = null;
  let prevQuadCtrl = null;
  let currentSubpath = null;
  let bbox = [Infinity, Infinity, -Infinity, -Infinity];

  const grow = (px, py) => {
    if (px < bbox[0]) bbox[0] = px;
    if (py < bbox[1]) bbox[1] = py;
    if (px > bbox[2]) bbox[2] = px;
    if (py > bbox[3]) bbox[3] = py;
  };
  const pushSegment = (seg) => {
    if (!currentSubpath) {
      currentSubpath = { start: segments.length, end: segments.length, closed: false };
      subpaths.push(currentSubpath);
    }
    segments.push(seg);
    currentSubpath.end = segments.length;
  };

  const skip = () => {
    WSP.lastIndex = i;
    WSP.exec(src);
    i = WSP.lastIndex;
  };
  const readNumber = () => {
    skip();
    NUM_AT.lastIndex = i;
    const m = NUM_AT.exec(src);
    if (!m) return null;
    i = NUM_AT.lastIndex;
    return Number.parseFloat(m[0]);
  };
  const readFlag = () => {
    skip();
    const c = src[i];
    if (c === '0' || c === '1') { i++; return c === '1'; }
    return null;
  };

  while (i < len) {
    skip();
    if (i >= len) break;
    const ch = src[i];
    if (/[a-zA-Z]/.test(ch)) { cmd = ch; i++; }
    else if (!cmd) { i++; continue; } // garbage before any command
    const rel = cmd === cmd.toLowerCase();
    const up = cmd.toUpperCase();
    let emitted = false;

    if (up === 'Z') {
      if (currentSubpath) {
        if (x !== startX || y !== startY) pushSegment(line([x, y], [startX, startY]));
        currentSubpath.closed = true;
        currentSubpath = null;
      }
      x = startX;
      y = startY;
      prevCubicCtrl = null;
      prevQuadCtrl = null;
      continue;
    }

    if (up === 'M') {
      const nx = readNumber();
      const ny = readNumber();
      if (nx === null || ny === null) break;
      x = rel ? x + nx : nx;
      y = rel ? y + ny : ny;
      startX = x;
      startY = y;
      grow(x, y);
      currentSubpath = { start: segments.length, end: segments.length, closed: false };
      subpaths.push(currentSubpath);
      prevCubicCtrl = null;
      prevQuadCtrl = null;
      // Subsequent coordinate pairs are implicit linetos.
      cmd = rel ? 'l' : 'L';
      continue;
    }

    if (up === 'L' || up === 'H' || up === 'V') {
      let nx;
      let ny;
      if (up === 'L') {
        const a = readNumber();
        const b = readNumber();
        if (a === null || b === null) break;
        nx = rel ? x + a : a;
        ny = rel ? y + b : b;
      } else if (up === 'H') {
        const a = readNumber();
        if (a === null) break;
        nx = rel ? x + a : a;
        ny = y;
      } else {
        const b = readNumber();
        if (b === null) break;
        nx = x;
        ny = rel ? y + b : b;
      }
      pushSegment(line([x, y], [nx, ny]));
      grow(nx, ny);
      x = nx;
      y = ny;
      prevCubicCtrl = null;
      prevQuadCtrl = null;
      emitted = true;
    } else if (up === 'C' || up === 'S') {
      let c1;
      let c2;
      let end;
      if (up === 'C') {
        const a = readNumber();
        const b = readNumber();
        const c = readNumber();
        const dd = readNumber();
        const e = readNumber();
        const f = readNumber();
        if ([a, b, c, dd, e, f].some((v) => v === null)) break;
        c1 = rel ? [x + a, y + b] : [a, b];
        c2 = rel ? [x + c, y + dd] : [c, dd];
        end = rel ? [x + e, y + f] : [e, f];
      } else {
        const c = readNumber();
        const dd = readNumber();
        const e = readNumber();
        const f = readNumber();
        if ([c, dd, e, f].some((v) => v === null)) break;
        c1 = prevCubicCtrl ? [2 * x - prevCubicCtrl[0], 2 * y - prevCubicCtrl[1]] : [x, y];
        c2 = rel ? [x + c, y + dd] : [c, dd];
        end = rel ? [x + e, y + f] : [e, f];
      }
      pushSegment(cubic([x, y], c1, c2, end));
      grow(end[0], end[1]);
      prevCubicCtrl = c2;
      prevQuadCtrl = null;
      x = end[0];
      y = end[1];
      emitted = true;
    } else if (up === 'Q' || up === 'T') {
      let ctrl;
      let end;
      if (up === 'Q') {
        const a = readNumber();
        const b = readNumber();
        const c = readNumber();
        const dd = readNumber();
        if ([a, b, c, dd].some((v) => v === null)) break;
        ctrl = rel ? [x + a, y + b] : [a, b];
        end = rel ? [x + c, y + dd] : [c, dd];
      } else {
        const c = readNumber();
        const dd = readNumber();
        if ([c, dd].some((v) => v === null)) break;
        ctrl = prevQuadCtrl ? [2 * x - prevQuadCtrl[0], 2 * y - prevQuadCtrl[1]] : [x, y];
        end = rel ? [x + c, y + dd] : [c, dd];
      }
      pushSegment(quad([x, y], ctrl, end));
      grow(end[0], end[1]);
      prevQuadCtrl = ctrl;
      prevCubicCtrl = null;
      x = end[0];
      y = end[1];
      emitted = true;
    } else if (up === 'A') {
      const rx = readNumber();
      const ry = readNumber();
      const rot = readNumber();
      const large = readFlag();
      const sweep = readFlag();
      const ex = readNumber();
      const ey = readNumber();
      if ([rx, ry, rot, ex, ey].some((v) => v === null) || large === null || sweep === null) break;
      const end = rel ? [x + ex, y + ey] : [ex, ey];
      for (const seg of arcToCubics([x, y], rx, ry, rot, large, sweep, end)) pushSegment(seg);
      grow(end[0], end[1]);
      x = end[0];
      y = end[1];
      prevCubicCtrl = null;
      prevQuadCtrl = null;
      emitted = true;
    } else {
      i++; // unknown command letter
      continue;
    }

    if (!emitted) break;
  }

  if (!Number.isFinite(bbox[0])) bbox = [0, 0, 0, 0];
  for (const sp of subpaths) {
    if (sp.end === sp.start) continue;
  }
  return { segments, subpaths, bbox };
}

/** Serialise segments back to path data (used by tests and diagnostics). */
export function segmentsToPath(segments) {
  const fmt = (v) => (Math.round(v * 1e6) / 1e6).toString();
  let out = '';
  // null means "no current point", which forces a moveto before the first
  // drawing command. A path that starts with C/Q/L is invalid SVG and
  // consumers fill in (0,0) as the current point, opening a spur to the
  // origin, so the moveto must be checked against p0 for every segment kind.
  let cx = null;
  let cy = null;
  for (const s of segments) {
    if (s.kind === LINE && s.p0[0] === s.p1[0] && s.p0[1] === s.p1[1]) continue;
    if (cx === null || s.p0[0] !== cx || s.p0[1] !== cy) {
      out += `M${fmt(s.p0[0])} ${fmt(s.p0[1])}`;
      cx = s.p0[0];
      cy = s.p0[1];
    }
    if (s.kind === LINE) {
      out += `L${fmt(s.p1[0])} ${fmt(s.p1[1])}`;
      cx = s.p1[0];
      cy = s.p1[1];
    } else if (s.kind === QUAD) {
      out += `Q${fmt(s.p1[0])} ${fmt(s.p1[1])} ${fmt(s.p2[0])} ${fmt(s.p2[1])}`;
      cx = s.p2[0];
      cy = s.p2[1];
    } else {
      out += `C${fmt(s.p1[0])} ${fmt(s.p1[1])} ${fmt(s.p2[0])} ${fmt(s.p2[1])} ${fmt(s.p3[0])} ${fmt(s.p3[1])}`;
      cx = s.p3[0];
      cy = s.p3[1];
    }
  }
  return out;
}

/** Tight bounds of the curve itself (not the control hull). */
export function exactBounds(segments) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const grow = (p) => {
    if (p[0] < minX) minX = p[0];
    if (p[1] < minY) minY = p[1];
    if (p[0] > maxX) maxX = p[0];
    if (p[1] > maxY) maxY = p[1];
  };
  for (const s of segments) {
    grow(s.p0);
    grow(s.p3 ?? s.p1);
    if (s.kind === QUAD) {
      grow(s.p1);
      grow(s.p2);
    } else if (s.kind === CUBIC) {
      grow(s.p1);
      grow(s.p2);
      for (const t of cubicExtrema(s.p0, s.p1, s.p2, s.p3)) {
        grow(cubicPoint(s.p0, s.p1, s.p2, s.p3, t));
      }
    }
  }
  if (!Number.isFinite(minX)) return [0, 0, 0, 0];
  return [minX, minY, maxX, maxY];
}

export function cubicPoint(p0, p1, p2, p3, t) {
  const mt = 1 - t;
  const a = mt * mt * mt;
  const b = 3 * mt * mt * t;
  const c = 3 * mt * t * t;
  const d = t * t * t;
  return [
    a * p0[0] + b * p1[0] + c * p2[0] + d * p3[0],
    a * p0[1] + b * p1[1] + c * p2[1] + d * p3[1],
  ];
}

export function cubicDerivative(p0, p1, p2, p3, t) {
  const mt = 1 - t;
  return [
    3 * mt * mt * (p1[0] - p0[0]) + 6 * mt * t * (p2[0] - p1[0]) + 3 * t * t * (p3[0] - p2[0]),
    3 * mt * mt * (p1[1] - p0[1]) + 6 * mt * t * (p2[1] - p1[1]) + 3 * t * t * (p3[1] - p2[1]),
  ];
}

/** Parameters where a cubic's derivative is zero on either axis. */
function cubicExtrema(p0, p1, p2, p3) {
  const roots = [];
  for (let axis = 0; axis < 2; axis++) {
    // Derivative is quadratic: at^2 + bt + c.
    const a = 3 * (-p0[axis] + 3 * p1[axis] - 3 * p2[axis] + p3[axis]);
    const b = 6 * (p0[axis] - 2 * p1[axis] + p2[axis]);
    const c = 3 * (p1[axis] - p0[axis]);
    if (Math.abs(a) < 1e-12) {
      if (Math.abs(b) > 1e-12) roots.push(-c / b);
      continue;
    }
    const disc = b * b - 4 * a * c;
    if (disc < 0) continue;
    const sq = Math.sqrt(disc);
    roots.push((-b + sq) / (2 * a), (-b - sq) / (2 * a));
  }
  return roots.filter((t) => t > 0 && t < 1);
}
