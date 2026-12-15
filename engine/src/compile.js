// Render tree -> flat display list.
//
// The display list is the shared contract between backends: every decision
// about *what* to draw is made here, and a backend only decides *how*. That is
// what makes the .NET/ProGPU port a translation of this file rather than a
// second interpretation of SVG.
//
// Commands:
//   { op:'layer', alpha, blend, clip, mask }
//   { op:'fill', segments, subpaths, rule, paint, bounds, opacity }
//   { op:'pop' }

import * as M from './matrix.js';
import { attr } from './xml.js';
import { transformSegments, controlBounds } from './shapes.js';
import { flattenSubpaths, strokeToOutline } from './stroke.js';
import { resolvePaint, effectiveAttr } from './paint.js';
import * as M4 from './mat4.js';
import { projectContour, projectPoint, planeScaleAt, planeDepth, toLineGeometry } from './project.js';
import { planeUnprojector } from './camera.js';
import { parseViewBox, parsePreserveAspectRatio, viewBoxTransform, buildNode, refId } from './document.js';
import { parseLength, parseNumber, resolveLength } from './units.js';

const FILL_TOLERANCE = 0.12;

export function compileScene(scene, options = {}) {
  const doc = scene.ctx.doc;
  const ctx = {
    doc,
    idMap: doc.idMap,
    viewport: scene.ctx.viewport,
    build: scene.ctx,
    diagnostics: scene.ctx.diagnostics,
    camera: options.camera || null,
    paintContext: null,
    markerDepth: 0,
    // Marker artwork can itself carry markers, and each level fans out by the
    // vertex count. Depth alone does not bound that, so instances are budgeted.
    markerBudget: 20000,
    depth: 0,
  };
  const commands = [];
  for (const node of scene.children) compileNode(node, commands, ctx);
  return {
    commands: normalizeLayers(commands, { camera: ctx.camera }),
    diagnostics: scene.ctx.diagnostics,
    unsupported: scene.unsupported,
    width: scene.width,
    height: scene.height,
    // Pattern tiles are rasterized on demand, so the backend needs a way to
    // compile a pattern's content into a display list of its own. Bind the
    // build context here; the pattern element is only known at paint time.
    compilePattern: (paint, matrix) => compilePatternContent(paint, matrix, ctx),
  };
}

/**
 * Compile the content of a pattern paint into a display list.
 *
 * Coefficients arrive already folded into the tile's pixel space (the
 * rasterizer multiplies the pattern matrix by the tile size), so the returned
 * commands are in tile pixels and need no further transform.
 *
 * A pattern that carries no children of its own takes the content of the
 * pattern it hrefs. That is Inkscape's behaviour and the stock-pattern idiom
 * depends on it: `pattern5` in the DeepSand logo is only an href plus a
 * patternTransform, with the stripe rect living in `Strips1_1`.
 */
export function compilePatternContent(paint, matrix, ctx) {
  let el = paint.element;
  if (!el) return null;
  let content = patternContent(el);
  let guard = 8;
  while (content.length === 0 && guard-- > 0) {
    const href = el.attrs.href || el.attrs['xlink:href'];
    const next = href ? ctx.idMap.get(refId(href)) : null;
    if (!next || next === el) break;
    el = next;
    content = patternContent(el);
  }
  if (!content.length) return null;

  const style = styleOfReferenced(el, ctx);
  const ancestors = ancestorsOf(el, ctx);
  const state = {
    ctx: ctx.build,
    matrix,
    parentStyle: style,
    ancestors,
    viewport: ctx.viewport,
    depth: ctx.depth + 1,
  };
  // A pattern tile is a flat raster in its own pixel space, so it must never be
  // compiled through a camera: the tile is rasterised by the backend and only
  // then sampled onto the projected plane.
  const patternCtx = ctx.camera ? { ...ctx, camera: null } : ctx;
  const commands = [];
  for (const child of content) {
    const built = buildNode(child, state);
    if (built) compileNode(built, commands, patternCtx);
  }
  return commands.length ? commands : null;
}

function patternContent(el) {
  return (el.children || []).filter((child) => child.kind === 'element');
}

/**
 * Resolve the style of referenced content (a pattern element, for now) as if
 * it sat at its real place in the tree, so that inheritance continues from its
 * ancestors and its own presentation attributes apply to its children.
 */
function styleOfReferenced(el, ctx) {
  const viewport = {
    viewportWidth: ctx.viewport.width,
    viewportHeight: ctx.viewport.height,
    rootFontSize: 16,
  };
  // Walk the real chain from the root down, because inheritance there is the
  // only way the pattern's own `style="fill:#ffffff"` reaches its children.
  const seen = [];
  let style = null;
  for (const node of [...ancestorsOf(el, ctx), el]) {
    style = ctx.build.resolver.resolve(node, seen, style, viewport);
    seen.push(node);
  }
  return style;
}

/** Ancestor elements from the root down to (not including) `el`. */
function ancestorsOf(el, ctx) {
  const out = [];
  const walk = (node, trail) => {
    if (node === el) { out.push(...trail); return true; }
    for (const child of node.children || []) {
      if (child.kind !== 'element') continue;
      if (walk(child, [...trail, node])) return true;
    }
    return false;
  };
  walk(ctx.doc.root, []);
  return out;
}

/**
 * Collapse chains of single-child layers.
 *
 * An opacity group containing exactly one child layer multiplies the same
 * pixels by both alphas, so the two collapse into one for normal blending.
 * Without this, a document built from nested groups (filters.svg reaches 220
 * levels) keeps one canvas-sized buffer alive per level, which is gigabytes.
 * Nested alpha is not generally equal to the product, so only a sole child is
 * merged.
 */
export function normalizeLayers(commands, options = {}) {
  const root = { children: [] };
  const stack = [root];
  for (const cmd of commands) {
    const top = stack[stack.length - 1];
    if (cmd.op === 'layer') {
      const node = { layer: cmd, children: [] };
      top.children.push(node);
      stack.push(node);
    } else if (cmd.op === 'pop') {
      if (stack.length > 1) stack.pop();
    } else {
      top.children.push({ draw: cmd });
    }
  }
  // Painter's order under a camera: far planes first. Ties keep document
  // order, which is what makes every coplanar shape in a flat artwork render
  // exactly as it does in 2D. A layer is one unit, so its own plane distance
  // decides where the whole unit sits relative to its siblings.
  const sortChildren = (children) => {
    if (!options.camera) return children;
    const depthOf = (node) => {
      const cmd = node.draw || node.layer;
      return cmd && Number.isFinite(cmd.depth) ? cmd.depth : 0;
    };
    return [...children].sort((a, b) => depthOf(b) - depthOf(a));
  };
  const out = [];
  const emit = (node) => {
    if (node.draw) { out.push(node.draw); return; }
    let current = node;
    while (
      current.layer && current.children.length === 1 && current.children[0].layer &&
      (current.layer.blend || 'normal') === 'normal' && !current.layer.clip && !current.layer.mask &&
      !current.layer.filter &&
      (current.children[0].layer.blend || 'normal') === 'normal' &&
      // The inner layer's own effects must also be absent: merging keeps
      // only the outer layer's properties, so an inner clip would be lost.
      !current.children[0].layer.clip && !current.children[0].layer.mask &&
      !current.children[0].layer.filter
    ) {
      const inner = current.children[0];
      current = {
        layer: {
          ...current.layer,
          alpha: (current.layer.alpha == null ? 1 : current.layer.alpha) *
            (inner.layer.alpha == null ? 1 : inner.layer.alpha),
        },
        children: inner.children,
      };
    }
    if (current.layer) {
      out.push({ op: 'layer', ...current.layer });
      for (const child of sortChildren(current.children)) emit(child);
      out.push({ op: 'pop' });
    } else {
      for (const child of sortChildren(current.children)) emit(child);
    }
  };
  for (const child of sortChildren(root.children)) emit(child);
  return out;
}

function compileNode(node, out, ctx) {
  if (!node || node.partHidden) return;
  const partAlpha = node.partOpacity == null
    ? 1
    : Math.max(0, Math.min(1, Number(node.partOpacity)));
  if (partAlpha < 0.999) {
    // A per-part opacity wraps the whole subtree as one layer. Multiplying
    // fill/stroke alpha separately would double-composite where a path's fill
    // and stroke overlap, unlike SVG opacity semantics.
    const layer = { op: 'layer', alpha: partAlpha, blend: 'normal', clip: null, mask: null, filter: null };
    if (ctx.camera) {
      const world = node.world || (node.matrix ? M4.lift(node.matrix) : null);
      if (world) layer.depth = planeDepth(world, ctx.camera);
    }
    out.push(layer);
    compileNodeBody(node, out, ctx);
    out.push({ op: 'pop' });
    return;
  }
  compileNodeBody(node, out, ctx);
}

function compileNodeBody(node, out, ctx) {
  if (!node) return;
  if (node.kind === 'group') {
    const clip = node.clipRef ? compileClip(node.clipRef, node, ctx) : null;
    const mask = node.maskRef ? compileMask(node.maskRef, node, ctx) : null;
    const filter = node.filterRef ? compileFilter(node.filterRef, node, ctx) : null;
    const alpha = node.style && node.style.opacity != null ? node.style.opacity : (node.opacity == null ? 1 : node.opacity);
    const blend = node.blend || 'normal';
    // Filters are not executed yet. Reserving a layer for one costs a
    // canvas-sized buffer per filtered group (filters.svg has 218), so the
    // layer is only created for effects that are actually applied.
    // Clip, mask and filter geometry lives in the clipped node's user space and
    // has no projection path yet. Alpha and blend are view independent, so a
    // layer with only those still works in 3D.
    let clipOrMaskOrFilter = Boolean(clip || mask || filter);
    if (clipOrMaskOrFilter && ctx.camera) {
      ctx.diagnostics.push({
        feature: 'layer-3d-unsupported',
        element: node.tag || 'layer',
        id: node.id,
        detail: [clip ? 'clip' : null, mask ? 'mask' : null, filter ? 'filter' : null].filter(Boolean).join('+'),
      });
      clipOrMaskOrFilter = false;
    }
    const needsLayer = clipOrMaskOrFilter || alpha < 1 || (blend && blend !== 'normal');
    if (needsLayer) {
      const layer = { op: 'layer', alpha, blend, clip, mask, filter };
      if (ctx.camera) layer.depth = planeDepth(node.world, ctx.camera);
      out.push(layer);
    }
    for (const child of node.children) compileNode(child, out, ctx);
    if (needsLayer) out.push({ op: 'pop' });
    return;
  }
  if (node.kind === 'shape') {
    compileShape(node, out, ctx);
    return;
  }
  if (node.kind === 'image') {
    // The raster is already decoded and placed by the document builder; the
    // backend only has to resample it. Keeping the pixels in the display list
    // lets a GPU backend upload them as a texture without re-parsing the SVG.
    const camera = ctx.camera;
    let bounds = node.bounds;
    let unproject = null;
    if (camera) {
      // Corners of the viewport rect, projected. Mapped through the camera
      // rather than the 2D matrix, because the rect is on the part's plane.
      const w = node.rectWidth;
      const h = node.rectHeight;
      const corners = [[0, 0], [w, 0], [w, h], [0, h]]
        .map(([cx, cy]) => M.apply(node.rectLocal || node.rectMatrix, cx, cy))
        .map(([ox, oy]) => projectPoint(ox, oy, node.world || M4.lift(node.matrix), camera))
        .filter(Boolean);
      if (corners.length < 3) return;
      const xs = corners.map((p) => p[0]);
      const ys = corners.map((p) => p[1]);
      bounds = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
      unproject = planeUnprojector(camera, node.world || M4.lift(node.matrix));
    }
    out.push({
      op: 'image',
      raster: node.raster,
      // In 3D the sampler works in element-local space (the unprojector lands
      // there), so the local matrices are the right ones.
      matrix: camera ? (node.mapLocal || node.map) : node.map,
      bounds,
      // The viewport rect is a hard clip: `slice` scales past it, and the
      // pixels outside must not appear.
      rect: {
        matrix: camera ? (node.rectLocal || node.rectMatrix) : node.rectMatrix,
        width: node.rectWidth,
        height: node.rectHeight,
      },
      opacity: node.style && node.style.opacity != null ? node.style.opacity : 1,
      unproject,
      ...(camera ? { depth: planeDepth(node.world || M4.lift(node.matrix), camera) } : {}),
    });
    return;
  }
  if (node.kind === 'text') {
    ctx.diagnostics.push({ feature: 'text-unhandled', element: 'text', id: node.id });
    return;
  }
}

function resolvePaintRef(paintRef, opts, ctx) {
  if (!paintRef) return null;
  if (paintRef.type === 'context-fill' || paintRef.type === 'context-stroke') {
    const source = paintRef.type === 'context-fill'
      ? (ctx.paintContext && ctx.paintContext.fill)
      : (ctx.paintContext && ctx.paintContext.stroke);
    return source ? resolvePaint(source, opts) : null;
  }
  return resolvePaint(paintRef, opts);
}

function compileShape(node, out, ctx) {
  const style = node.style;
  const matrix = node.matrix;
  const camera = ctx.camera;
  // In 3D the paint is resolved in object space and each pixel is unprojected
  // onto the part's plane before sampling, so no device matrix is involved.
  const world = camera ? (node.world || M4.lift(matrix)) : null;
  // A marker is built at compile time from its parent's absolute 2D matrix, so
  // it has no world of its own. The parent's plane is the honest depth for it;
  // the hint keeps a shape's fill, stroke and markers as one painter-order unit.
  const nodeDepth = camera
    ? (ctx.depthHint != null ? ctx.depthHint : planeDepth(world, camera))
    : null;
  const deviceSegments = camera ? null : transformSegments(node.segments, matrix);
  const deviceBounds = camera ? null : controlBounds(deviceSegments);
  const paintOptions = {
    style,
    idMap: ctx.idMap,
    matrix: camera ? M.identity() : matrix,
    bounds: node.bounds,
    viewport: ctx.viewport,
    parseViewBox,
    viewBoxTransform,
    parsePreserveAspectRatio,
  };

  const fillPaint = resolvePaintRef(style.fillPaint, paintOptions, ctx);
  const strokePaint = resolvePaintRef(style.strokePaint, paintOptions, ctx);

  const scale = M.averageScale(matrix) || 1;

  // Pixels per object unit across the part, from the projected scale at the
  // bounding box corners and centre. Needed before flattening: a curve
  // flattened too coarsely is already a polygon by the time chord refinement
  // sees it, and refinement only subdivides chords.
  const projectedScale = () => {
    if (!camera) return scale;
    let best = 0;
    const [x0, y0, x1, y1] = node.bounds || [0, 0, 1, 1];
    const probes = [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [(x0 + x1) / 2, (y0 + y1) / 2]];
    for (const [px, py] of probes) {
      const s = planeScaleAt(px, py, world, camera);
      if (s) best = Math.max(best, s);
    }
    return best || scale;
  };

  // Project object-space geometry through the camera and emit it as line
  // segments. The paint is already resolved in object space, so the command
  // carries an unprojector: each pixel is mapped back onto this part's plane
  // before sampling, which is what keeps a gradient glued to a tilted plane.
  const emitProjected = (segments, subpaths, rule, paint, opacity) => {
    const pxScale = projectedScale();
    const tolerance = 0.05 / Math.max(pxScale, 1e-6);
    const polys = flattenSubpaths(segments, subpaths, tolerance);
    const flat = [];
    const flatSubs = [];
    for (const poly of polys) {
      const runs = projectContour(poly.points, poly.closed, world, camera, 0.05);
      const geom = toLineGeometry(runs, poly.closed);
      if (!geom) continue;
      const base = flat.length;
      for (const seg of geom.segments) flat.push(seg);
      for (const sp of geom.subpaths) {
        flatSubs.push({ start: sp.start + base, end: sp.end + base, closed: sp.closed });
      }
    }
    if (!flat.length) return;
    // A pattern's tile is rasterised at the scale of its paint matrix, which in
    // 3D is object space; the object-to-screen magnification has to be folded
    // in or the tile is rendered at postage-stamp resolution on screen.
    if (paint && paint.kind === 'pattern') paint.scaleHint = pxScale;
    out.push({
      op: 'fill',
      segments: flat,
      subpaths: flatSubs,
      rule,
      paint,
      bounds: controlBounds(flat),
      opacity,
      unproject: planeUnprojector(camera, world),
      depth: nodeDepth,
    });
  };

  const drawFill = () => {
    if (!fillPaint) return;
    if (camera) {
      emitProjected(node.segments, node.subpaths, node.fillRule, fillPaint, style.fillOpacity);
      return;
    }
    out.push({
      op: 'fill',
      segments: deviceSegments,
      subpaths: node.subpaths,
      rule: node.fillRule,
      paint: fillPaint,
      bounds: deviceBounds,
      opacity: style.fillOpacity,
    });
  };
  const drawStroke = () => {
    if (!strokePaint) return;
    if (!(style.strokeWidth > 0)) return;
    if (camera) {
      // Under a camera the outline is expanded in object space and then
      // projected, so width varies along the segment exactly as the projection
      // says it should. A non-scaling stroke has no meaning here; it is
      // expanded in object space like the rest and the difference is reported.
      if (style['vector-effect'] === 'non-scaling-stroke') {
        ctx.diagnostics.push({ feature: 'non-scaling-stroke-3d', element: 'path', id: node.id });
      }
      const tolerance = 0.1 / Math.max(projectedScale(), 1e-6);
      const polys = flattenSubpaths(node.segments, node.subpaths, tolerance);
      const local = strokeToOutline(polys, {
        width: style.strokeWidth,
        cap: style['stroke-linecap'],
        join: style['stroke-linejoin'],
        miterLimit: Number.parseFloat(style['stroke-miterlimit']) || 4,
        dashArray: style.dashArray,
        dashOffset: style.dashOffset,
      });
      if (local) emitProjected(local.segments, local.subpaths, 'nonzero', strokePaint, style.strokeOpacity);
      return;
    }
    const nonScaling = style['vector-effect'] === 'non-scaling-stroke';
    let outline = null;
    let outlineLocal = null;
    if (nonScaling) {
      const devicePolys = flattenSubpaths(deviceSegments, node.subpaths, 0.1);
      outline = strokeToOutline(devicePolys, {
        width: style.strokeWidth,
        cap: style['stroke-linecap'],
        join: style['stroke-linejoin'],
        miterLimit: Number.parseFloat(style['stroke-miterlimit']) || 4,
        dashArray: style.dashArray,
        dashOffset: style.dashOffset,
      });
    } else {
      const tolerance = 0.1 / scale;
      const polys = flattenSubpaths(node.segments, node.subpaths, tolerance);
      const local = strokeToOutline(polys, {
        width: style.strokeWidth,
        cap: style['stroke-linecap'],
        join: style['stroke-linejoin'],
        miterLimit: Number.parseFloat(style['stroke-miterlimit']) || 4,
        dashArray: style.dashArray,
        dashOffset: style.dashOffset,
      });
      if (local) {
        outline = {
          segments: transformSegments(local.segments, matrix),
          subpaths: local.subpaths,
        };
      }
    }
    if (nonScaling) outline = outlineLocal;
    if (!outline) return;
    out.push({
      op: 'fill',
      segments: outline.segments,
      subpaths: outline.subpaths,
      rule: 'nonzero',
      paint: strokePaint,
      bounds: controlBounds(outline.segments),
      opacity: style.strokeOpacity,
    });
  };

  const drawMarkers = () => {
    if (ctx.markerDepth >= 6) return;
    const hasMarker = style['marker-start'] !== 'none' || style['marker-mid'] !== 'none' || style['marker-end'] !== 'none';
    if (!hasMarker) return;
    const previous = ctx.paintContext;
    const previousDepth = ctx.depthHint;
    ctx.paintContext = { fill: style.fillPaint, stroke: style.strokePaint };
    ctx.depthHint = nodeDepth;
    ctx.markerDepth++;
    try {
      compileMarkers(node, out, ctx);
    } finally {
      ctx.markerDepth--;
      ctx.paintContext = previous;
      ctx.depthHint = previousDepth;
    }
  };

  for (const phase of style.paintOrder) {
    if (phase === 'fill') drawFill();
    else if (phase === 'stroke') drawStroke();
    else if (phase === 'markers') drawMarkers();
  }
}

// --- markers ---------------------------------------------------------------

function tangentOf(segment, atEnd) {
  if (!segment) return null;
  const { kind, p0, p1, p2, p3 } = segment;
  if (kind === 0) return normalize([p1[0] - p0[0], p1[1] - p0[1]]);
  if (atEnd) {
    let d = [p3[0] - p2[0], p3[1] - p2[1]];
    if (Math.hypot(d[0], d[1]) < 1e-9) d = [p3[0] - p1[0], p3[1] - p1[1]];
    if (Math.hypot(d[0], d[1]) < 1e-9) d = [p3[0] - p0[0], p3[1] - p0[1]];
    return normalize(d);
  }
  let d = [p1[0] - p0[0], p1[1] - p0[1]];
  if (Math.hypot(d[0], d[1]) < 1e-9) d = [p2[0] - p0[0], p2[1] - p0[1]];
  return normalize(d);
}

function normalize(v) {
  const len = Math.hypot(v[0], v[1]);
  return len < 1e-12 ? [0, 0] : [v[0] / len, v[1] / len];
}

function compileMarkers(node, out, ctx) {
  const style = node.style;
  const startRef = markerRef(style['marker-start']);
  const midRef = markerRef(style['marker-mid']);
  const endRef = markerRef(style['marker-end']);
  if (!startRef && !midRef && !endRef) return;

  const subpaths = node.subpaths && node.subpaths.length
    ? node.subpaths
    : [{ start: 0, end: node.segments.length, closed: true }];

  for (const sp of subpaths) {
    const segs = node.segments.slice(sp.start, sp.end);
    if (!segs.length) continue;
    const vertices = [];
    vertices.push({ point: segs[0].p0, dir: tangentOf(segs[0], false) });
    for (let i = 0; i < segs.length; i++) {
      const seg = segs[i];
      const point = seg.p3 || seg.p1;
      const incoming = tangentOf(seg, true);
      const nextSeg = segs[i + 1];
      if (!nextSeg && sp.closed) {
        const first = tangentOf(segs[0], false);
        const bis = normalize([incoming[0] + first[0], incoming[1] + first[1]]);
        vertices.push({ point, dir: bis, mid: true });
      } else if (nextSeg) {
        const outgoing = tangentOf(nextSeg, false);
        const bis = normalize([incoming[0] + outgoing[0], incoming[1] + outgoing[1]]);
        vertices.push({ point, dir: bis, mid: true });
      } else {
        vertices.push({ point, dir: incoming, end: true });
      }
    }

    for (let i = 0; i < vertices.length; i++) {
      const v = vertices[i];
      const isFirst = i === 0 && !sp.closed;
      const isLast = i === vertices.length - 1 && !sp.closed;
      let ref = null;
      let reverse = false;
      if (sp.closed) ref = midRef;
      else if (isFirst) ref = startRef;
      else if (isLast) ref = endRef;
      else ref = midRef;
      if (!ref) continue;
      if (isFirst && ref === startRef) reverse = false;
      compileMarker(ref, v, node, out, ctx, { reverse: isFirst && false });
    }
  }
}

function markerRef(value) {
  if (!value || value === 'none') return null;
  return refId(value);
}

function compileMarker(refIdValue, vertex, node, out, ctx, opts) {
  if (ctx.markerBudget <= 0) return;
  const el = ctx.idMap.get(refIdValue);
  if (!el || el.local !== 'marker') return;
  ctx.markerBudget--;
  const style = node.style;
  const orientRaw = attr(el.attrs, 'orient') || '0';
  const markerUnits = attr(el.attrs, 'markerUnits') || 'strokeWidth';
  const markerWidth = parseNumber(attr(el.attrs, 'markerWidth'), 3);
  const markerHeight = parseNumber(attr(el.attrs, 'markerHeight'), 3);
  const refX = parseNumber(attr(el.attrs, 'refX'), 0);
  const refY = parseNumber(attr(el.attrs, 'refY'), 0);
  const viewBox = parseViewBox(attr(el.attrs, 'viewBox'));
  const par = parsePreserveAspectRatio(attr(el.attrs, 'preserveAspectRatio'));

  let angle = 0;
  let auto = false;
  if (orientRaw === 'auto' || orientRaw === 'auto-start-reverse') {
    auto = true;
    angle = Math.atan2(vertex.dir[1], vertex.dir[0]) * 180 / Math.PI;
    if (orientRaw === 'auto-start-reverse' && opts && opts.reverse) angle += 180;
  } else {
    angle = parseNumber(orientRaw, 0);
  }

  const scaleFactor = markerUnits === 'strokeWidth' ? (style.strokeWidth || 1) : 1;
  let markerMatrix = M.multiply(
    M.multiply(M.translate(vertex.point[0], vertex.point[1]), M.rotate(auto ? angle : angle)),
    M.scale(scaleFactor),
  );
  markerMatrix = M.multiply(markerMatrix, M.translate(-refX, -refY));
  if (viewBox) {
    markerMatrix = M.multiply(markerMatrix, viewBoxTransform(viewBox, markerWidth, markerHeight, par));
  }
  const absolute = M.multiply(node.matrix, markerMatrix);

  const state = {
    ctx: ctx.build,
    matrix: absolute,
    parentStyle: style,
    ancestors: [],
    viewport: ctx.viewport,
    depth: ctx.depth + 1,
  };
  const commands = [];
  for (const child of el.children) {
    if (child.kind !== 'element') continue;
    const built = buildNode(child, state);
    if (built) compileNode(built, commands, ctx);
  }
  for (const cmd of commands) out.push(cmd);
}

// --- clip and mask ---------------------------------------------------------

/**
 * Resolve filters to what the backend can execute.
 *
 * Only a single feGaussianBlur in the primitive chain is claimed; anything
 * else returns null and the element paints unfiltered, which is a visible but
 * honest difference rather than a silently wrong composite.
 */
/**
 * Bounds of a node's content in the node's own user space.
 *
 * Groups carry no bounds of their own, but objectBoundingBox filter, mask and
 * clip regions are defined against them. Without this a group-level filter
 * gets a 1x1 region and erases everything it was supposed to soften.
 */
function localContentBounds(node, ctx) {
  if (node.bounds) return node.bounds;
  let minX = Infinity; let minY = Infinity; let maxX = -Infinity; let maxY = -Infinity;
  const walk = (n) => {
    if (n.kind === 'shape' && n.bounds) {
      const [x0, y0, x1, y1] = n.bounds;
      for (const [x, y] of [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]) {
        const [dx, dy] = M.apply(n.matrix, x, y);
        if (dx < minX) minX = dx; if (dx > maxX) maxX = dx;
        if (dy < minY) minY = dy; if (dy > maxY) maxY = dy;
      }
      return;
    }
    for (const child of n.children || []) walk(child);
  };
  walk(node);
  if (!Number.isFinite(minX)) return [0, 0, 1, 1];
  const inv = M.invert(node.matrix);
  if (!inv) return [0, 0, 1, 1];
  let lx0 = Infinity; let ly0 = Infinity; let lx1 = -Infinity; let ly1 = -Infinity;
  for (const [x, y] of [[minX, minY], [maxX, minY], [maxX, maxY], [minX, maxY]]) {
    const [dx, dy] = M.apply(inv, x, y);
    if (dx < lx0) lx0 = dx; if (dx > lx1) lx1 = dx;
    if (dy < ly0) ly0 = dy; if (dy > ly1) ly1 = dy;
  }
  return [lx0, ly0, lx1, ly1];
}

/**
 * Inkscape's object bounding box includes the stroke, so filter and mask
 * regions derived from geometry alone come out too small and clip the blur.
 */
function visualBounds(node) {
  const base = localContentBounds(node, null);
  const style = node.style;
  if (!style || node.kind !== 'shape') return base;
  const stroked = style.strokePaint && style.strokePaint.type !== 'none' && style.strokeWidth > 0;
  if (!stroked) return base;
  const pad = (style.strokeWidth / 2) * (style['stroke-linejoin'] === 'miter' ? 1.5 : 1);
  return [base[0] - pad, base[1] - pad, base[2] + pad, base[3] + pad];
}

function compileFilter(refIdValue, node, ctx) {
  const el = ctx.idMap.get(refIdValue);
  if (!el || el.local !== 'filter') return null;
  const primitives = el.children.filter((child) => child.kind === 'element');
  const blurs = primitives.filter((p) => p.local === 'feGaussianBlur');
  if (blurs.length !== 1 || primitives.length !== 1) return null;
  const raw = attr(blurs[0].attrs, 'stdDeviation') || '0';
  const parts = raw.trim().split(/[\s,]+/).map(Number).filter((v) => Number.isFinite(v));
  let sx = parts[0] || 0;
  let sy = parts.length > 1 ? parts[1] : sx;
  if (sx <= 0 && sy <= 0) return null;

  const units = attr(el.attrs, 'filterUnits') || 'objectBoundingBox';
  const [bx, by, maxX, maxY] = localContentBounds(node, ctx);
  const bw = maxX - bx;
  const bh = maxY - by;
  const unitMatrix = units === 'objectBoundingBox' ? [bw, 0, 0, bh, bx, by] : M.identity();
  const regionMatrix = M.multiply(node.matrix, unitMatrix);
  const num = (name, fallback) => {
    const value = attr(el.attrs, name);
    if (value == null) return fallback;
    const len = parseLength(value);
    if (!len) return fallback;
    if (units === 'objectBoundingBox') return len.unit === '%' ? len.value / 100 : len.value;
    return resolveLength(len, {}, fallback);
  };
  const rx = num('x', -0.1);
  const ry = num('y', -0.1);
  const rw = num('width', 1.2);
  const rh = num('height', 1.2);
  const p0 = M.apply(regionMatrix, rx, ry);
  const p1 = M.apply(regionMatrix, rx + rw, ry + rh);
  const scale = M.averageScale(node.matrix) || 1;
  return {
    sigmaX: sx * scale,
    sigmaY: sy * scale,
    region: [Math.min(p0[0], p1[0]), Math.min(p0[1], p1[1]), Math.max(p0[0], p1[0]), Math.max(p0[1], p1[1])],
  };
}

function compileClip(refIdValue, node, ctx) {
  const el = ctx.idMap.get(refIdValue);
  if (!el || el.local !== 'clipPath') return null;
  const units = attr(el.attrs, 'clipPathUnits') || 'userSpaceOnUse';
  const [bx, by, maxX, maxY] = localContentBounds(node, ctx);
  const bw = maxX - bx;
  const bh = maxY - by;
  const unitsMatrix = units === 'objectBoundingBox' ? [bw, 0, 0, bh, bx, by] : M.identity();
  const base = M.multiply(node.matrix, unitsMatrix);
  const paths = [];
  const walk = (element, matrix) => {
    for (const child of element.children) {
      if (child.kind !== 'element') continue;
      const childMatrix = M.multiply(matrix, M.parseTransform(child.attrs.transform));
      if (child.local === 'g' || child.local === 'a') { walk(child, childMatrix); continue; }
      if (child.local === 'use') {
        const href = attr(child.attrs, 'href') || attr(child.attrs, 'xlink:href');
        const target = href ? ctx.idMap.get(refId(href)) : null;
        if (target) walk({ children: [target] }, childMatrix);
        continue;
      }
      const geometry = geometryOf(child, ctx, element);
      if (!geometry) continue;
      const segments = transformSegments(geometry.segments, childMatrix);
      const rule = clipRuleOf(child, element, ctx);
      // Clip geometry is filled as if every subpath were closed, but the
      // contour boundaries have to be kept: merging them adds chords.
      const subpaths = geometry.subpaths && geometry.subpaths.length
        ? geometry.subpaths.map((sp) => ({ start: sp.start, end: sp.end, closed: true }))
        : [{ start: 0, end: segments.length, closed: true }];
      paths.push({
        segments,
        subpaths,
        rule,
        bounds: controlBounds(segments),
      });
    }
  };
  walk(el, M.multiply(base, M.parseTransform(el.attrs.transform)));
  return paths.length ? { paths } : null;
}

function clipRuleOf(child, parent, ctx) {
  const styleText = child.attrs.style || '';
  const m = /clip-rule\s*:\s*([a-z]+)/i.exec(styleText);
  const raw = m ? m[1] : (attr(child.attrs, 'clip-rule') || attr(parent.attrs, 'clip-rule') || 'nonzero');
  return raw === 'evenodd' ? 'evenodd' : 'nonzero';
}

function compileMask(refIdValue, node, ctx) {
  const el = ctx.idMap.get(refIdValue);
  if (!el || el.local !== 'mask') return null;
  const units = attr(el.attrs, 'maskUnits') || 'objectBoundingBox';
  const contentUnits = attr(el.attrs, 'maskContentUnits') || 'userSpaceOnUse';
  const [bx, by, maxX, maxY] = localContentBounds(node, ctx);
  const bw = maxX - bx;
  const bh = maxY - by;
  const unitMatrix = units === 'objectBoundingBox' ? [bw, 0, 0, bh, bx, by] : M.identity();
  const objectUnits = units === 'objectBoundingBox';
  const regionX = lengthIn(attr(el.attrs, 'x'), units, unitMatrix, 0, objectUnits ? -0.1 : -0.1 * bw);
  const regionY = lengthIn(attr(el.attrs, 'y'), units, unitMatrix, 1, objectUnits ? -0.1 : -0.1 * bh);
  const regionW = lengthIn(attr(el.attrs, 'width'), units, unitMatrix, 0, objectUnits ? 1.2 : 1.2 * bw);
  const regionH = lengthIn(attr(el.attrs, 'height'), units, unitMatrix, 1, objectUnits ? 1.2 : 1.2 * bh);
  const contentMatrix = contentUnits === 'objectBoundingBox' ? [bw, 0, 0, bh, bx, by] : M.identity();
  const base = M.multiply(node.matrix, contentMatrix);

  const state = {
    ctx: ctx.build,
    matrix: base,
    parentStyle: node.style,
    ancestors: [],
    viewport: ctx.viewport,
    depth: ctx.depth + 1,
  };
  const commands = [];
  for (const child of el.children) {
    if (child.kind !== 'element') continue;
    const built = buildNode(child, state);
    if (built) compileNode(built, commands, ctx);
  }
  if (!commands.length) return null;
  const regionMatrix = M.multiply(node.matrix, unitMatrix);
  const p0 = M.apply(regionMatrix, regionX, regionY);
  const p1 = M.apply(regionMatrix, regionX + regionW, regionY + regionH);
  return {
    commands,
    region: [Math.min(p0[0], p1[0]), Math.min(p0[1], p1[1]), Math.max(p0[0], p1[0]), Math.max(p0[1], p1[1])],
  };
}

function lengthIn(raw, units, unitMatrix, axis, fallback) {
  if (raw == null) return fallback;
  const len = parseLength(raw);
  if (!len) return fallback;
  if (units === 'objectBoundingBox') {
    if (len.unit === '%') return len.value / 100;
    return len.value;
  }
  return resolveLength(len, {}, fallback);
}

/** Geometry for a clip/mask child without going through the style resolver. */
function geometryOf(el, ctx, parent) {
  const name = el.local;
  const num = (attrName, fallback) => {
    const raw = attr(el.attrs, attrName);
    if (raw == null) return fallback;
    const len = parseLength(raw);
    return len ? resolveLength(len, { percentBasis: ctx.viewport.width }, fallback) : fallback;
  };
  const vw = ctx.viewport.width;
  const vh = ctx.viewport.height;
  if (name === 'rect') {
    const segs = rectSegs(num('x', 0), num('y', 0), num('width', 0), num('height', 0), num('rx', null), num('ry', null));
    return segs ? { segments: segs } : null;
  }
  if (name === 'circle' || name === 'ellipse') {
    const cx = num('cx', 0);
    const cy = num('cy', 0);
    const rx = name === 'circle' ? num('r', 0) : num('rx', 0);
    const ry = name === 'circle' ? num('r', 0) : num('ry', 0);
    const segs = ellipseSegs(cx, cy, rx, ry);
    return segs ? { segments: segs } : null;
  }
  if (name === 'path') {
    const d = attr(el.attrs, 'd');
    if (!d) return null;
    const parsed = parsePathLocal(d);
    // The subpath list must survive: a clip child with several contours that
    // is treated as one subpath gets a closing chord between contours, which
    // fills the region between them.
    return parsed.segments.length ? { segments: parsed.segments, subpaths: parsed.subpaths } : null;
  }
  if (name === 'polygon' || name === 'polyline') {
    const nums = (attr(el.attrs, 'points') || '').trim().split(/[\s,]+/).map(Number).filter((v) => Number.isFinite(v));
    const pts = [];
    for (let i = 0; i + 1 < nums.length; i += 2) pts.push([nums[i], nums[i + 1]]);
    const segs = polySegs(pts, name === 'polygon');
    return segs ? { segments: segs } : null;
  }
  return null;
}

import { rectSegments as rectSegs, ellipseSegments as ellipseSegs, polylineSegments as polySegs } from './shapes.js';
import { parsePath as parsePathLocal } from './path.js';
