// Paint server resolution: solid colours, linear/radial gradients, patterns.
//
// Everything is resolved into *device space* so a backend never has to know
// about gradientUnits, objectBoundingBox or gradientTransform. A gradient that
// was authored as a unit-square radial keeps its affine inverse, which is what
// lets a shader evaluate a transformed circle exactly instead of approximating
// it with a stretched sprite.

import { attr } from './xml.js';
import { parseColor } from './colors.js';
import * as M from './matrix.js';
import { parseLength, resolveLength, parseNumber } from './units.js';

/** Follow xlink:href chains to find the element that actually defines a value. */
export function effectiveAttr(el, name, idMap, seen = new Set()) {
  const direct = attr(el.attrs, name);
  if (direct !== undefined) return direct;
  if (seen.has(el)) return undefined;
  seen.add(el);
  const href = attr(el.attrs, 'href') || attr(el.attrs, 'xlink:href');
  if (!href) return undefined;
  const id = href.replace(/^#/, '');
  const ref = idMap.get(id);
  if (!ref) return undefined;
  return effectiveAttr(ref, name, idMap, seen);
}

function stopList(el, idMap) {
  const seen = new Set();
  let node = el;
  const collect = (element) => {
    const out = [];
    for (const child of element.children) {
      if (child.kind !== 'element' || child.local !== 'stop') continue;
      const styleText = child.attrs.style || '';
      const declarations = Object.create(null);
      for (const part of styleText.split(';')) {
        const at = part.indexOf(':');
        if (at === -1) continue;
        declarations[part.slice(0, at).trim()] = part.slice(at + 1).trim();
      }
      const offsetRaw = attr(child.attrs, 'offset') || '0';
      let offset = offsetRaw.trim().endsWith('%')
        ? Number.parseFloat(offsetRaw) / 100
        : Number.parseFloat(offsetRaw);
      if (!Number.isFinite(offset)) offset = 0;
      const colorText = declarations['stop-color'] || attr(child.attrs, 'stop-color') || 'black';
      const opacityText = declarations['stop-opacity'] || attr(child.attrs, 'stop-opacity') || '1';
      const color = parseColor(colorText) || [0, 0, 0, 1];
      const alpha = Number.parseFloat(opacityText);
      out.push({
        offset,
        color: [color[0], color[1], color[2], color[3] * (Number.isFinite(alpha) ? alpha : 1)],
      });
    }
    return out;
  };
  let stops = [];
  while (node && !seen.has(node)) {
    seen.add(node);
    stops = collect(node);
    if (stops.length) break;
    const href = attr(node.attrs, 'href') || attr(node.attrs, 'xlink:href');
    if (!href) break;
    node = idMap.get(href.replace(/^#/, ''));
  }
  if (!stops.length) stops = [{ offset: 0, color: [0, 0, 0, 0] }, { offset: 1, color: [0, 0, 0, 0] }];
  // Offsets clamp to [0,1] and must be non-decreasing (SVG 1.1 fixup).
  let last = 0;
  for (const stop of stops) {
    stop.offset = Math.max(0, Math.min(1, stop.offset));
    if (stop.offset < last) stop.offset = last;
    last = stop.offset;
  }
  return stops;
}

function coordinate(el, name, idMap, units, viewport, fallback) {
  const raw = effectiveAttr(el, name, idMap);
  if (raw == null) return fallback;
  const len = parseLength(raw);
  if (!len) return fallback;
  if (units === 'objectBoundingBox') {
    return len.unit === '%' ? len.value / 100 : len.value;
  }
  return resolveLength(len, {
    percentBasis: name === 'y1' || name === 'y2' || name === 'cy' || name === 'fy' || name === 'y'
      ? viewport.height
      : viewport.width,
  }, fallback);
}

export function sampleStops(stops, t) {
  if (t <= stops[0].offset) return stops[0].color;
  const last = stops[stops.length - 1];
  if (t >= last.offset) return last.color;
  for (let i = 1; i < stops.length; i++) {
    const b = stops[i];
    if (t <= b.offset) {
      const a = stops[i - 1];
      const span = b.offset - a.offset;
      const f = span <= 0 ? 0 : (t - a.offset) / span;
      return [
        a.color[0] + (b.color[0] - a.color[0]) * f,
        a.color[1] + (b.color[1] - a.color[1]) * f,
        a.color[2] + (b.color[2] - a.color[2]) * f,
        a.color[3] + (b.color[3] - a.color[3]) * f,
      ];
    }
  }
  return last.color;
}

/** Map a raw gradient parameter to the painted region for pad/reflect/repeat. */
export function applySpread(t, spread) {
  if (spread === 'repeat') return t - Math.floor(t);
  if (spread === 'reflect') {
    const m = t - 2 * Math.floor(t / 2);
    return m > 1 ? 2 - m : m;
  }
  return t < 0 ? 0 : t > 1 ? 1 : t;
}

/**
 * Resolve a paint reference into a backend-ready description.
 * @returns {object|null} paint
 */
export function resolvePaint(paintRef, options) {
  const { style, idMap, matrix, bounds, viewport } = options;
  if (!paintRef || paintRef.type === 'none') return null;
  if (paintRef.type === 'color') {
    return { kind: 'solid', color: paintRef.color };
  }
  if (paintRef.type !== 'url') return null;

  const el = idMap.get(paintRef.id);
  if (!el) {
    return paintRef.fallback ? { kind: 'solid', color: paintRef.fallback } : null;
  }

  const href = attr(el.attrs, 'href') || attr(el.attrs, 'xlink:href');
  const hrefId = href ? href.replace(/^#/, '') : null;

  if (el.local === 'linearGradient' || el.local === 'radialGradient') {
    const units = effectiveAttr(el, 'gradientUnits', idMap) || 'objectBoundingBox';
    const spread = effectiveAttr(el, 'spreadMethod', idMap) || 'pad';
    const gradientTransform = M.parseTransform(effectiveAttr(el, 'gradientTransform', idMap) || '');
    // Geometry bounds are [minX, minY, maxX, maxY]; objectBoundingBox needs
    // the size, so the extent is derived rather than destructured.
    const [bx, by, maxX, maxY] = bounds;
    const bw = maxX - bx;
    const bh = maxY - by;
    const unitsMatrix = units === 'objectBoundingBox' ? [bw, 0, 0, bh, bx, by] : M.identity();
    // gradientTransform acts inside the gradient's coordinate system, which
    // gradientUnits defines; for objectBoundingBox that is the unit square, so
    // it composes before the unit->user mapping. Measured against Inkscape
    // 1.4.2 rather than assumed: see corpus/gradients and corpus/probe.
    const total = M.multiply(matrix, M.multiply(unitsMatrix, gradientTransform));
    const stops = stopList(el, idMap);

    if (el.local === 'linearGradient') {
      const x1 = coordinate(el, 'x1', idMap, units, viewport, 0);
      const y1 = coordinate(el, 'y1', idMap, units, viewport, 0);
      const x2 = coordinate(el, 'x2', idMap, units, viewport, 1);
      const y2 = coordinate(el, 'y2', idMap, units, viewport, 0);
      const p0 = M.apply(total, x1, y1);
      const p1 = M.apply(total, x2, y2);
      const dx = p1[0] - p0[0];
      const dy = p1[1] - p0[1];
      const len2 = dx * dx + dy * dy;
      if (len2 === 0) {
        return { kind: 'solid', color: sampleStops(stops, 1) };
      }
      return {
        kind: 'linear',
        stops,
        spread,
        x0: p0[0],
        y0: p0[1],
        x1: p1[0],
        y1: p1[1],
        matrix: total,
        bboxMatrix: unitsMatrix,
        deviceBounds: gradientDeviceBounds([p0, p1], spread, stops),
      };
    }

    let cx = coordinate(el, 'cx', idMap, units, viewport, 0.5);
    let cy = coordinate(el, 'cy', idMap, units, viewport, 0.5);
    let r = coordinate(el, 'r', idMap, units, viewport, 0.5);
    let fx = coordinate(el, 'fx', idMap, units, viewport, cx);
    let fy = coordinate(el, 'fy', idMap, units, viewport, cy);
    if (!(r > 0)) return { kind: 'solid', color: sampleStops(stops, 1) };
    // A focal point outside the circle is undefined; clamp it to the rim.
    const dxf = fx - cx;
    const dyf = fy - cy;
    const dist = Math.hypot(dxf, dyf);
    if (dist >= r) {
      const s = (r * 0.999) / dist;
      fx = cx + dxf * s;
      fy = cy + dyf * s;
    }
    const inv = M.invert(total);
    if (!inv) return { kind: 'solid', color: sampleStops(stops, 0) };
    const center = M.apply(total, cx, cy);
    const edge = M.apply(total, cx + r, cy);
    return {
      kind: 'radial',
      stops,
      spread,
      inv,
      cx: inv ? cx : 0,
      cy: inv ? cy : 0,
      r,
      fx,
      fy,
      centerX: center[0],
      centerY: center[1],
      radiusDevice: Math.hypot(edge[0] - center[0], edge[1] - center[1]),
      matrix: total,
      bboxMatrix: unitsMatrix,
    };
  }

  if (el.local === 'pattern') {
    const units = effectiveAttr(el, 'patternUnits', idMap) || 'objectBoundingBox';
    const contentUnits = effectiveAttr(el, 'patternContentUnits', idMap) || 'userSpaceOnUse';
    const patternTransform = M.parseTransform(effectiveAttr(el, 'patternTransform', idMap) || '');
    const [bx, by, maxX, maxY] = bounds;
    const bw = maxX - bx;
    const bh = maxY - by;
    const unitsMatrix = units === 'objectBoundingBox' ? [bw, 0, 0, bh, bx, by] : M.identity();
    const total = M.multiply(matrix, M.multiply(unitsMatrix, patternTransform));
    const w = coordinate(el, 'width', idMap, units, viewport, 0);
    const h = coordinate(el, 'height', idMap, units, viewport, 0);
    if (!(w > 0) || !(h > 0)) return null;
    const x = coordinate(el, 'x', idMap, units, viewport, 0);
    const y = coordinate(el, 'y', idMap, units, viewport, 0);
    const viewBox = options.parseViewBox ? options.parseViewBox(effectiveAttr(el, 'viewBox', idMap)) : null;
    // Content coordinates -> tile-local pattern space. Both spaces are in the
    // units the tile is declared in, so the pattern's own units matrix cancels
    // the content one: content is objectBoundingBox when the tile is, and user
    // space when the tile is. They only differ when the two unit attributes
    // disagree, which is legal and does happen.
    const contentUnitsMatrix = contentUnits === 'objectBoundingBox' ? [bw, 0, 0, bh, bx, by] : M.identity();
    const unitsInverse = M.invert(unitsMatrix) || M.identity();
    let contentToTile = M.multiply(M.translate(-x, -y), M.multiply(unitsInverse, contentUnitsMatrix));
    const tileMatrix = M.multiply(total, M.translate(x, y));
    if (viewBox) {
      const { viewBoxTransform, parsePreserveAspectRatio } = options;
      const par = parsePreserveAspectRatio(effectiveAttr(el, 'preserveAspectRatio', idMap));
      contentToTile = M.multiply(contentToTile, viewBoxTransform(viewBox, w, h, par));
    }
    return {
      kind: 'pattern',
      element: el,
      tileWidth: w,
      tileHeight: h,
      // Tile-local pattern space -> device, for one tile at the origin.
      matrix: tileMatrix,
      // Content space -> tile-local space. The tile texture is rasterized with
      // this, so it must not contain the element transform or the
      // patternTransform: both are applied when the tile is sampled.
      contentMatrix: contentToTile,
      bboxMatrix: unitsMatrix,
      hrefId,
    };
  }

  if (paintRef.fallback) return { kind: 'solid', color: paintRef.fallback };
  return null;
}

function gradientDeviceBounds(points, spread, stops) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of points) {
    if (p[0] < minX) minX = p[0];
    if (p[1] < minY) minY = p[1];
    if (p[0] > maxX) maxX = p[0];
    if (p[1] > maxY) maxY = p[1];
  }
  return [minX, minY, maxX, maxY];
}
