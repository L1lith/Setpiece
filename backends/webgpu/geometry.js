// Display list -> retained WebGPU path records.
//
// The GPU rasterizer consumes flattened line segments. Flattening happens once
// at bake time with the same 0.12 tolerance as the CPU reference's drawFill(),
// so both rasterizers start from identical vertices. Curves stay analytic in
// ProGPU's reference; moving that curve winding here is a later milestone and
// would not change any output pixel at this tolerance.
//
// Each fill is split into horizontal bands. A band's PathRecord owns only the
// segments whose Y range can cross that band, so the shader's inner loop is
// bounded by local geometry rather than by every segment in the artwork.

import { flattenSubpaths } from '../../engine/src/stroke.js';
import { controlBounds } from '../../engine/src/shapes.js';

export const BAND_HEIGHT = 16;
export const FLATTEN_TOLERANCE = 0.12;
export const SAMPLE_GRID = 4;

const RECORD_BYTES = 32;
const SEGMENT_BYTES = 48;
const UNIFORM_BYTES = 48;

/**
 * Inspect a display list and decide whether the retained path can draw it.
 *
 * Anything the vector path cannot reproduce faithfully is reported instead of
 * being silently dropped. The runtime bakes the whole asset through the CPU
 * reference in that case, which keeps complex artwork visible while the GPU
 * path stays honest about its coverage.
 */
export function analyzeCommands(commands) {
  const fills = [];
  const reasons = [];

  const visit = (command) => {
    if (!command || typeof command !== 'object') return;
    if (command.op === 'fill') {
      if (!command.paint) return;
      if (command.paint.kind !== 'solid') {
        reasons.push(`paint:${command.paint.kind || 'none'}`);
        return;
      }
      if (command.unproject) {
        reasons.push('camera-paint');
        return;
      }
      if (!Array.isArray(command.segments) || command.segments.length === 0) return;
      fills.push(command);
      return;
    }
    if (command.op === 'layer') {
      const blend = command.blend && command.blend !== 'normal' ? command.blend : 'normal';
      reasons.push(`layer:${blend}`);
      for (const child of command.children || []) visit(child);
      return;
    }
    if (command.op === 'image') {
      reasons.push('image');
      return;
    }
    if (command.op === 'pop') return;
    reasons.push(`op:${command.op}`);
  };

  for (const command of commands || []) visit(command);
  return { supported: reasons.length === 0, reasons: [...new Set(reasons)], fills };
}

function boundsOf(fill) {
  if (Array.isArray(fill.bounds) && fill.bounds.length === 4
    && fill.bounds.every((value) => Number.isFinite(value))) {
    return fill.bounds;
  }
  return controlBounds(fill.segments);
}

/**
 * Build the typed buffers for one solid fill.
 *
 * @returns {object|null} null when the fill has no area in the target texture
 */
export function buildFillGeometry(fill, textureWidth, textureHeight, options = {}) {
  const bandHeight = Math.max(1, Math.round(options.bandHeight || BAND_HEIGHT));
  const sampleGrid = Math.max(1, Math.min(8, Math.round(options.sampleGrid || SAMPLE_GRID)));
  const [boundMinX, boundMinY, boundMaxX, boundMaxY] = boundsOf(fill);

  // Same clipping as rasterizeCoverage() in engine/src/raster/cpu.js.
  const x0 = Math.max(0, Math.floor(boundMinX));
  const y0 = Math.max(0, Math.floor(boundMinY));
  const x1 = Math.min(textureWidth, Math.ceil(boundMaxX));
  const y1 = Math.min(textureHeight, Math.ceil(boundMaxY));
  if (x1 <= x0 || y1 <= y0) return null;

  const paint = fill.paint;
  const paintColor = Array.isArray(paint.color) ? paint.color : [0, 0, 0, 1];
  const opacity = fill.opacity == null ? 1 : Number(fill.opacity);
  const color = [
    paintColor[0],
    paintColor[1],
    paintColor[2],
    paintColor[3] * (Number.isFinite(opacity) ? opacity : 1),
  ];
  if (!(color[3] > 0)) return null;

  const subpaths = fill.subpaths && fill.subpaths.length
    ? fill.subpaths
    : [{ start: 0, end: fill.segments.length, closed: true }];
  const polylines = flattenSubpaths(fill.segments, subpaths, FLATTEN_TOLERANCE);

  // Match buildEdges() in the CPU rasterizer: horizontal edges contribute no
  // crossing, and a closed polyline includes its closing edge.
  const lines = [];
  for (const poly of polylines) {
    const points = poly.points;
    if (points.length < 2) continue;
    const count = poly.closed ? points.length : points.length - 1;
    for (let index = 0; index < count; index++) {
      const a = points[index];
      const b = points[(index + 1) % points.length];
      if (a[1] === b[1]) continue;
      lines.push({ ax: a[0], ay: a[1], bx: b[0], by: b[1] });
    }
  }
  if (!lines.length) return null;

  const bands = [];
  for (let top = y0; top < y1; top += bandHeight) {
    const height = Math.min(bandHeight, y1 - top);
    const bandLines = [];
    let minX = Infinity;
    let maxX = -Infinity;
    for (const line of lines) {
      const minY = Math.min(line.ay, line.by);
      const maxY = Math.max(line.ay, line.by);
      // Half a pixel of slack keeps a vertex exactly on a band boundary in
      // both neighbouring bands.
      if (maxY < top - 0.5 || minY > top + height + 0.5) continue;
      bandLines.push(line);
      if (line.ax < minX) minX = line.ax;
      if (line.bx < minX) minX = line.bx;
      if (line.ax > maxX) maxX = line.ax;
      if (line.bx > maxX) maxX = line.bx;
    }
    if (!bandLines.length) {
      // Keep the band anyway: the coverage buffer is reused between fills, and
      // the composite pass reads every row of this fill's rectangle. An empty
      // band must write zeros over rows that the control bounds include but
      // the flattened curve does not reach (for example a cubic's control
      // points are above its actual apex).
      bands.push({
        top,
        height,
        lines: [],
        minX: x0,
        maxX: x0 - 1,
      });
      continue;
    }
    bands.push({
      top,
      height,
      lines: bandLines,
      // The shader can skip a pixel that cannot contain a crossing.
      minX: Math.max(x0, Math.floor(minX)),
      maxX: Math.min(x1, Math.ceil(maxX)),
    });
  }
  if (!bands.length) return null;

  const width = x1 - x0;
  const height = y1 - y0;
  const rowWords = Math.ceil(width / 4);
  const fillRule = fill.rule === 'evenodd' ? 1 : 0;

  let segmentCount = 0;
  for (const band of bands) segmentCount += band.lines.length;

  const records = new ArrayBuffer(bands.length * RECORD_BYTES);
  const recordF32 = new Float32Array(records);
  const recordU32 = new Uint32Array(records);
  const segments = new ArrayBuffer(segmentCount * SEGMENT_BYTES);
  const segmentF32 = new Float32Array(segments);
  const segmentU32 = new Uint32Array(segments);
  const uniforms = new ArrayBuffer(bands.length * UNIFORM_BYTES);
  const uniformF32 = new Float32Array(uniforms);
  const uniformU32 = new Uint32Array(uniforms);

  let segmentIndex = 0;
  const recordStride = RECORD_BYTES / 4;
  const segmentStride = SEGMENT_BYTES / 4;
  const uniformStride = UNIFORM_BYTES / 4;

  for (let bandIndex = 0; bandIndex < bands.length; bandIndex++) {
    const band = bands[bandIndex];
    const startSegment = segmentIndex;
    for (const line of band.lines) {
      const base = segmentIndex * segmentStride;
      segmentF32[base + 0] = line.ax;
      segmentF32[base + 1] = line.ay;
      segmentF32[base + 2] = line.bx;
      segmentF32[base + 3] = line.by;
      segmentF32[base + 4] = 0;
      segmentF32[base + 5] = 0;
      segmentF32[base + 6] = 0;
      segmentF32[base + 7] = 0;
      segmentU32[base + 8] = 0; // line
      segmentU32[base + 9] = 0;
      segmentU32[base + 10] = 0;
      segmentU32[base + 11] = 0;
      segmentIndex += 1;
    }

    const recordBase = bandIndex * recordStride;
    recordU32[recordBase + 0] = startSegment;
    recordU32[recordBase + 1] = band.lines.length;
    recordF32[recordBase + 2] = band.minX;
    recordF32[recordBase + 3] = band.top;
    recordF32[recordBase + 4] = band.maxX;
    recordF32[recordBase + 5] = band.top + band.height;
    recordU32[recordBase + 6] = fillRule;
    recordU32[recordBase + 7] = 0;

    const uniformBase = bandIndex * uniformStride;
    uniformF32[uniformBase + 0] = x0;
    uniformF32[uniformBase + 1] = band.top;
    uniformF32[uniformBase + 2] = 1;
    uniformF32[uniformBase + 3] = 1;
    uniformU32[uniformBase + 4] = bandIndex;
    // Rows are fill-local, not packed by band, because a skipped empty band
    // still occupies its vertical position in the coverage buffer.
    uniformU32[uniformBase + 5] = (band.top - y0) * rowWords;
    uniformU32[uniformBase + 6] = rowWords;
    uniformU32[uniformBase + 7] = width;
    uniformU32[uniformBase + 8] = band.height;
    uniformU32[uniformBase + 9] = sampleGrid;
    uniformU32[uniformBase + 10] = 0;
    uniformU32[uniformBase + 11] = 0;
  }

  return {
    x: x0,
    y: y0,
    width,
    height,
    rowWords,
    color,
    fillRule,
    sampleGrid,
    bandCount: bands.length,
    records,
    segments,
    uniforms,
    segmentCount,
  };
}

/**
 * Build every retained fill for an object.
 *
 * `supported:false` means the runtime must use the CPU bake for this asset.
 */
export function buildObjectGeometry(commands, textureWidth, textureHeight, options = {}) {
  const analysis = analyzeCommands(commands);
  if (!analysis.supported) {
    return { supported: false, reasons: analysis.reasons, fills: [] };
  }
  const fills = [];
  for (const command of analysis.fills) {
    const fill = buildFillGeometry(command, textureWidth, textureHeight, options);
    if (fill) fills.push(fill);
  }
  return { supported: true, reasons: [], fills };
}
