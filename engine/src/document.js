// SVG document -> resolved render tree.
//
// This stage owns every semantic decision that makes an Inkscape file render
// like Inkscape rather than like a stand-alone SVG viewer: intrinsic sizing,
// viewBox mapping, style inheritance through the tree, `<use>` shadow content,
// `<switch>` condition evaluation, and the definition namespaces that must not
// paint. Geometry is left in user space; transforms are carried on nodes.

import { parseXml, attr, localName } from './xml.js';
import { createStyleResolver } from './style.js';
import * as M from './matrix.js';
import { parsePath } from './path.js';
import { rectSegments, ellipseSegments, polylineSegments, lineSegments, withSubpaths, controlBounds } from './shapes.js';
import { parseLength, resolveLength, parseNumberList, parseNumber } from './units.js';

const NON_RENDERED = new Set([
  'defs', 'style', 'title', 'desc', 'metadata', 'script', 'namedview',
  'clipPath', 'mask', 'filter', 'linearGradient', 'radialGradient',
  'pattern', 'marker', 'symbol', 'meshgradient', 'path-effect', 'annotation',
  'foreignObject',
]);

/** Elements whose children paint as a group but which add no geometry. */
const GROUP_LIKE = new Set(['g', 'a', 'switch', 'svg', 'symbol', 'flowRoot']);

const SUPPORTED_FEATURES = new Set([
  'http://www.w3.org/TR/SVG11/feature#Shape',
  'http://www.w3.org/TR/SVG11/feature#BasicStructure',
  'http://www.w3.org/TR/SVG11/feature#PaintAttribute',
  'org.w3c.svg',
  'org.w3c.svg.static',
]);

export function parseSvg(src, options = {}) {
  const xml = parseXml(src);
  const root = findRootSvg(xml);
  if (!root) throw new Error('no <svg> root element');

  const idMap = new Map();
  const styleSheets = [];
  const indexIds = (el) => {
    const id = el.attrs.id;
    if (id && !idMap.has(id)) idMap.set(id, el);
    if (el.local === 'style') {
      const type = attr(el.attrs, 'type');
      if (!type || /text\/css/i.test(type)) styleSheets.push(el.text || '');
    }
    for (const child of el.children) if (child.kind === 'element') indexIds(child);
  };
  indexIds(root);

  const doc = {
    root,
    idMap,
    styleSheets,
    languages: options.languages || ['en'],
    diagnostics: [],
  };

  // Intrinsic size: width/height attributes, then viewBox, then CSS default.
  const viewBox = parseViewBox(attr(root.attrs, 'viewBox'));
  const widthAttr = parseLength(attr(root.attrs, 'width'));
  const heightAttr = parseLength(attr(root.attrs, 'height'));
  let width = widthAttr ? resolveLength(widthAttr, { percentBasis: viewBox ? viewBox[2] : 300 }, 300) : null;
  let height = heightAttr ? resolveLength(heightAttr, { percentBasis: viewBox ? viewBox[3] : 150 }, 150) : null;
  if (!(width > 0)) width = viewBox ? viewBox[2] : 300;
  if (!(height > 0)) height = viewBox ? viewBox[3] : 150;
  doc.width = width;
  doc.height = height;
  doc.viewBox = viewBox;
  doc.preserveAspectRatio = parsePreserveAspectRatio(attr(root.attrs, 'preserveAspectRatio'));
  doc.version = attr(root.attrs, 'version') || '1.1';
  doc.inkscapeVersion = attr(root.attrs, 'inkscape:version') || attr(root.attrs, 'version');
  // A feature inventory is not a list of failures. Keep it separate from the
  // raw diagnostics that buildScene adds when a construct cannot be rendered;
  // otherwise every document containing an <image> or <text> reports that
  // feature as "unsupported" even when it draws correctly.
  doc.features = describeDocument(doc);
  doc.diagnostics = [];
  return doc;
}

function findRootSvg(xml) {
  for (const child of xml.children) {
    if (child.kind === 'element' && child.local === 'svg') return child;
  }
  const walk = (node) => {
    for (const child of node.children) {
      if (child.kind !== 'element') continue;
      if (child.local === 'svg') return child;
      const found = walk(child);
      if (found) return found;
    }
    return null;
  };
  return walk(xml);
}

export function parseViewBox(text) {
  if (!text) return null;
  const nums = parseNumberList(text);
  if (nums.length < 4) return null;
  const [x, y, w, h] = nums;
  if (!(w > 0) || !(h > 0)) return null;
  return [x, y, w, h];
}

export function parsePreserveAspectRatio(text) {
  const s = String(text || 'xMidYMid meet').trim();
  if (/^none\b/i.test(s)) return { align: 'none', meetOrSlice: 'meet' };
  const m = /^(xMin|xMid|xMax)(YMin|YMid|YMax)\s*(meet|slice)?/i.exec(s);
  if (!m) return { align: 'xMidYMid', meetOrSlice: 'meet' };
  return { align: `${m[1]}${m[2]}`, meetOrSlice: (m[3] || 'meet').toLowerCase() };
}

/** Matrix mapping a viewBox into a viewport, honouring preserveAspectRatio. */
export function viewBoxTransform(viewBox, width, height, par) {
  if (!viewBox) return M.identity();
  const [vx, vy, vw, vh] = viewBox;
  const sx = width / vw;
  const sy = height / vh;
  if (par.align === 'none') {
    return [sx, 0, 0, sy, -vx * sx, -vy * sy];
  }
  const s = par.meetOrSlice === 'slice' ? Math.max(sx, sy) : Math.min(sx, sy);
  const tx = -vx * s;
  const ty = -vy * s;
  const extraX = width - vw * s;
  const extraY = height - vh * s;
  let ox = 0;
  let oy = 0;
  if (par.align.includes('xMid')) ox = extraX / 2;
  else if (par.align.includes('xMax')) ox = extraX;
  if (par.align.includes('YMid')) oy = extraY / 2;
  else if (par.align.includes('YMax')) oy = extraY;
  return [s, 0, 0, s, tx + ox, ty + oy];
}

/**
 * Build the render tree.
 * @param {object} doc result of parseSvg
 * @param {object} [options]
 * @param {number[]} [options.viewMatrix] extra device transform (zoom/pan)
 * @param {number} [options.deviceScale] scale applied for raster resolution
 */
export function buildScene(doc, options = {}) {
  const resolver = createStyleResolver(doc);
  // Raw unsupported diagnostics only. `doc.features` is the inventory of
  // constructs present in the document, decoded, or not.
  const diagnostics = [];
  const rootStyle = resolver.resolve(doc.root, [], null, {
    viewportWidth: doc.viewBox ? doc.viewBox[2] : doc.width,
    viewportHeight: doc.viewBox ? doc.viewBox[3] : doc.height,
  });

  const viewport = {
    width: doc.viewBox ? doc.viewBox[2] : doc.width,
    height: doc.viewBox ? doc.viewBox[3] : doc.height,
  };

  // Root mapping: user space -> viewport box, then the caller's device transform.
  // `space: 'user'` stops at user units, with no viewBox-to-pixel mapping and no
  // device transform. That is the space a 3D camera projects from: the artwork's
  // own units become world units, and the camera decides how they reach pixels.
  const rootMatrix = options.space === 'user'
    ? M.identity()
    : M.multiply(
      options.viewMatrix || M.identity(),
      viewBoxTransform(doc.viewBox, doc.width, doc.height, doc.preserveAspectRatio),
    );

  const ctx = {
    doc,
    resolver,
    diagnostics,
    viewport,
    languages: doc.languages,
    useStack: [],
    depth: 0,
    // Optional host hook: (href) => {width, height, data} | null. Kept out of
    // the engine core so browser builds do not need zlib.
    decodeImage: options.decodeImage || null,
  };

  const children = [];
  const rootTransform = M.multiply(parseTransformOf(doc.root), rootMatrix);
  for (const child of doc.root.children) {
    if (child.kind !== 'element') continue;
    const node = buildNode(child, {
      ctx,
      matrix: rootTransform,
      parentStyle: rootStyle,
      ancestors: [doc.root],
      viewport,
    });
    if (node) children.push(node);
  }

  // Every node must record the factor that turns its parent's matrix into its
  // own, because that is what a part transform is inserted into (parts.js).
  // Most builders get it right by construction, but `<use>` expansions, nested
  // <svg> viewBox mapping and text place internal offsets in the matrix that no
  // element transform accounts for. Repairing the locals here enforces the
  // invariant once, instead of asking each builder to remember it.
  fixLocals(children, rootTransform);

  const scene = {
    kind: 'root',
    id: doc.root.attrs.id || null,
    label: labelOf(doc.root) || 'root',
    matrix: M.identity(),
    // The actual parent matrix of the top-level children; the root svg's own
    // transform and the viewBox mapping live here, not in `matrix`.
    rootMatrix: rootTransform,
    width: doc.width,
    height: doc.height,
    viewBox: doc.viewBox,
    children,
    diagnostics,
  };
  scene.unsupported = summarizeDiagnostics(diagnostics);
  scene.ctx = ctx;
  return scene;
}

/**
 * Force `local` to be the true parent-to-node factor for every node.
 *
 * A local that already reproduces the built matrix is kept verbatim, so the
 * ordinary case stays bit-exact and a part delta introduced through `local`
 * composes exactly as the same transform authored into the SVG would. Only
 * nodes whose builder folded something else into `matrix` (a <use> offset, a
 * nested viewBox, text line layout) get a derived local.
 */
function fixLocals(nodes, rootMatrix) {
  const walk = (node, parentMatrix) => {
    const local = node.local || M.identity();
    const recomposed = M.multiply(parentMatrix, local);
    let worst = 0;
    for (let i = 0; i < 6; i++) worst = Math.max(worst, Math.abs(recomposed[i] - node.matrix[i]));
    if (worst > 1e-9) {
      const inverse = M.invert(parentMatrix);
      if (inverse) node.local = M.multiply(inverse, node.matrix);
    }
    for (const child of node.children || []) walk(child, node.matrix);
  };
  for (const node of nodes) walk(node, rootMatrix);
}

function labelOf(el) {
  return attr(el.attrs, 'inkscape:label') || attr(el.attrs, 'label') || null;
}

function parseTransformOf(el) {
  return M.parseTransform(el.attrs.transform);
}

function lengthAttr(el, name, basis, style) {
  const raw = attr(el.attrs, name);
  if (raw == null) return null;
  const parsed = parseLength(raw);
  if (!parsed) return null;
  return resolveLength(parsed, { fontSize: style.fontSize, ex: style.ex, percentBasis: basis }, 0);
}

function addDiagnostic(ctx, feature, el, detail) {
  // Details are element ids or hrefs, never payloads: an embedded data URI is
  // hundreds of kilobytes and must not end up in a log or a report.
  ctx.diagnostics.push({
    feature,
    element: el.local,
    id: el.attrs.id || null,
    detail: detail == null ? null : String(detail).slice(0, 64),
  });
}

export function buildNode(el, state) {
  const { ctx } = state;
  if (ctx.depth > 512) return null;
  const name = el.local;
  if (NON_RENDERED.has(name)) {
    // Referenced definitions are resolved by id, never painted in place.
    if (name === 'foreignObject') addDiagnostic(ctx, 'foreignObject', el);
    return null;
  }

  const style = ctx.resolver.resolve(el, state.ancestors, state.parentStyle, {
    viewportWidth: state.viewport.width,
    viewportHeight: state.viewport.height,
  });
  if (!style.displayed) return null;

  const local = parseTransformOf(el);
  const matrix = M.multiply(state.matrix, local);
  const base = {
    id: el.attrs.id || null,
    label: labelOf(el),
    tag: name,
    matrix,
    // This element's own transform, i.e. the factor that turns the parent's
    // matrix into this node's. Keeping it is what lets a caller insert an extra
    // transform at any node and recompose the chain — see parts.js. Synthetic
    // wrapper nodes and the shape/image they wrap share one matrix, so the
    // inner node records the identity and the wrapper carries the transform.
    local,
    style,
  };

  const wrap = (children) => {
    if (!children.length) return null;
    // These can arrive as presentation attributes or inside the style
    // attribute depending on the Inkscape version and how they were set, so
    // both are consulted; the style wins when it says anything but none.
    const pick = (prop, attrName) => {
      const fromStyle = style[prop];
      if (fromStyle && fromStyle !== 'none') return fromStyle;
      const fromAttr = attr(el.attrs, attrName);
      return fromAttr && fromAttr !== 'none' ? fromAttr : null;
    };
    const clip = pick('clip-path', 'clip-path');
    const mask = pick('mask', 'mask');
    const filter = pick('filter', 'filter');
    const opacity = style.opacity;
    const blend = style['mix-blend-mode'];
    const needsLayer = (clip && clip !== 'none') || (mask && mask !== 'none') ||
      (filter && filter !== 'none') || opacity < 1 || (blend && blend !== 'normal');
    if (!needsLayer) {
      return { ...base, kind: 'group', children };
    }
    if (filter && filter !== 'none') addDiagnostic(ctx, 'filter', el, filter);
    return {
      ...base,
      kind: 'group',
      children,
      opacity,
      blend: blend || 'normal',
      isolation: style.isolation,
      clipRef: clip && clip !== 'none' ? refId(clip) : null,
      maskRef: mask && mask !== 'none' ? refId(mask) : null,
      filterRef: filter && filter !== 'none' ? refId(filter) : null,
      filterText: filter && filter !== 'none' ? filter : null,
    };
  };

  if (GROUP_LIKE.has(name)) {
    if (name === 'switch') {
      const picked = pickSwitchBranch(el, ctx);
      if (!picked) return null;
      const child = buildNode(picked, { ...state, matrix, parentStyle: style, ancestors: [...state.ancestors, el] });
      return child ? wrap([child]) : null;
    }
    if (name === 'svg') {
      return buildNestedSvg(el, { ...state, matrix, style, ancestors: [...state.ancestors, el] });
    }
    if (name === 'symbol') {
      // Symbols only paint through <use>; direct children of <svg> are ignored.
      return null;
    }
    const children = [];
    for (const child of el.children) {
      if (child.kind !== 'element') continue;
      const node = buildNode(child, {
        ...state,
        matrix,
        parentStyle: style,
        ancestors: [...state.ancestors, el],
        depth: ctx.depth + 1,
      });
      if (node) children.push(node);
    }
    return wrap(children);
  }

  if (name === 'use') {
    return buildUse(el, { ...state, matrix, style, ancestors: [...state.ancestors, el] });
  }

  if (name === 'text' || name === 'flowRoot') {
    if (name === 'flowRoot') addDiagnostic(ctx, 'flowed-text', el);
    const text = buildText(el, { ...state, matrix, style, ancestors: [...state.ancestors, el] });
    return text ? wrap([text]) : null;
  }

  if (name === 'image') {
    const href = attr(el.attrs, 'href') || attr(el.attrs, 'xlink:href');
    // Decoding is injected by the caller: the engine core stays free of
    // zlib/Buffer so the same modules run in the browser viewer, where the
    // host can supply its own decoder (or none, in which case the image is
    // reported unsupported exactly as before).
    const raster = href && ctx.decodeImage ? ctx.decodeImage(href) : null;
    if (!raster) {
      addDiagnostic(ctx, 'image', el, href);
      return null;
    }
    const x = lengthAttr(el, 'x', state.viewport.width, style) || 0;
    const y = lengthAttr(el, 'y', state.viewport.height, style) || 0;
    const rawW = attr(el.attrs, 'width');
    const rawH = attr(el.attrs, 'height');
    const width = rawW == null || rawW === 'auto' ? raster.width : lengthAttr(el, 'width', state.viewport.width, style);
    const height = rawH == null || rawH === 'auto' ? raster.height : lengthAttr(el, 'height', state.viewport.height, style);
    if (!(width > 0) || !(height > 0)) {
      addDiagnostic(ctx, 'image', el, href);
      return null;
    }
    const par = parsePreserveAspectRatio(attr(el.attrs, 'preserveAspectRatio'));
    // The viewport rect in user space; `preserveAspectRatio="... slice"` scales
    // past it and is clipped to it, so the rect travels with the image.
    // The element's own placement, before the ancestor chain. 3D projects
    // through the node's world matrix, which already carries the ancestors, so
    // it must use these; using the full-chain matrices would apply the chain
    // twice and shift the image by the artwork's own offset.
    const rectLocal = M.translate(x, y);
    const mapLocal = M.multiply(
      rectLocal,
      viewBoxTransform([0, 0, raster.width, raster.height], width, height, par),
    );
    const rectMatrix = M.multiply(matrix, rectLocal);
    // Raster pixel space -> viewport rect -> local space -> device.
    const map = M.multiply(matrix, mapLocal);
    const rectCorners = [[0, 0], [width, 0], [width, height], [0, height]]
      .map(([cx, cy]) => M.apply(rectMatrix, cx, cy));
    const rxs = rectCorners.map((p) => p[0]);
    const rys = rectCorners.map((p) => p[1]);
    const image = {
      ...base,
      kind: 'image',
      // The wrapper group created below carries this element's transform, so
      // the inner node is an alias of it and must not compose the transform
      // twice when a part delta recomposes the chain.
      local: M.identity(),
      raster,
      map,
      bounds: [Math.min(...rxs), Math.min(...rys), Math.max(...rxs), Math.max(...rys)],
      rectMatrix,
      rectLocal,
      mapLocal,
      rectWidth: width,
      rectHeight: height,
    };
    return wrap([image]);
  }

  if (name === 'g' || name === 'a') return wrap([]);

  // Shapes.
  const geometry = shapeGeometry(el, state, style);
  if (!geometry) return null;
  const shape = {
    ...base,
    kind: 'shape',
    local: M.identity(),
    segments: geometry.segments,
    subpaths: geometry.subpaths,
    bounds: geometry.bounds,
    fillRule: style['fill-rule'] === 'evenodd' ? 'evenodd' : 'nonzero',
  };
  return wrap([shape]);
}

function buildNestedSvg(el, state) {
  const { ctx } = state;
  const style = state.style;
  const vb = parseViewBox(attr(el.attrs, 'viewBox'));
  const par = parsePreserveAspectRatio(attr(el.attrs, 'preserveAspectRatio'));
  const wRaw = attr(el.attrs, 'width');
  const hRaw = attr(el.attrs, 'height');
  const width = wRaw == null
    ? (vb ? vb[2] : state.viewport.width)
    : lengthAttr(el, 'width', state.viewport.width, style);
  const height = hRaw == null
    ? (vb ? vb[3] : state.viewport.height)
    : lengthAttr(el, 'height', state.viewport.height, style);
  if (!(width > 0) || !(height > 0)) return null;
  const x = lengthAttr(el, 'x', state.viewport.width, style) || 0;
  const y = lengthAttr(el, 'y', state.viewport.height, style) || 0;

  const inner = M.multiply(M.translate(x, y), viewBoxTransform(vb, width, height, par));
  const matrix = M.multiply(state.matrix, inner);
  const viewport = { width: vb ? vb[2] : width, height: vb ? vb[3] : height };
  const children = [];
  for (const child of el.children) {
    if (child.kind !== 'element') continue;
    const node = buildNode(child, {
      ...state,
      matrix,
      parentStyle: style,
      ancestors: [...state.ancestors, el],
      viewport,
    });
    if (node) children.push(node);
  }
  if (!children.length) return null;
  const clip = style.overflow !== 'visible' && style.overflow !== 'auto'
    ? { rect: [0, 0, width, height], matrix }
    : null;
  return {
    kind: 'group',
    id: el.attrs.id || null,
    label: labelOf(el),
    tag: 'svg',
    matrix,
    style,
    children,
    viewportClip: clip,
  };
}

function buildUse(el, state) {
  const { ctx } = state;
  const href = attr(el.attrs, 'href') || attr(el.attrs, 'xlink:href') || attr(el.attrs, 'href');
  const id = href ? refId(href) : null;
  if (!id) return null;
  if (ctx.useStack.includes(id)) {
    addDiagnostic(ctx, 'recursive-use', el, id);
    return null;
  }
  const target = ctx.doc.idMap.get(id);
  if (!target) {
    addDiagnostic(ctx, 'missing-reference', el, id);
    return null;
  }
  const x = lengthAttr(el, 'x', state.viewport.width, state.style) || 0;
  const y = lengthAttr(el, 'y', state.viewport.height, state.style) || 0;
  const matrix = M.multiply(state.matrix, M.translate(x, y));

  ctx.useStack.push(id);
  let node;
  try {
    if (target.local === 'symbol' || target.local === 'svg') {
      const vb = parseViewBox(attr(target.attrs, 'viewBox'));
      const par = parsePreserveAspectRatio(attr(target.attrs, 'preserveAspectRatio'));
      let width = lengthAttr(el, 'width', state.viewport.width, state.style);
      let height = lengthAttr(el, 'height', state.viewport.height, state.style);
      if (width == null) width = vb ? vb[2] : (target.local === 'svg' ? lengthAttr(target, 'width', state.viewport.width, state.style) : null);
      if (height == null) height = vb ? vb[3] : (target.local === 'svg' ? lengthAttr(target, 'height', state.viewport.height, state.style) : null);
      if (!(width > 0) || !(height > 0)) { width = vb ? vb[2] : 0; height = vb ? vb[3] : 0; }
      if (!(width > 0) || !(height > 0)) return null;
      const inner = viewBoxTransform(vb, width, height, par);
      const innerMatrix = M.multiply(matrix, M.multiply(parseTransformOf(target), inner));
      const viewport = { width: vb ? vb[2] : width, height: vb ? vb[3] : height };
      const style = ctx.resolver.resolve(target, [...state.ancestors, el], state.style, {
        viewportWidth: viewport.width,
        viewportHeight: viewport.height,
      });
      const children = [];
      for (const child of target.children) {
        if (child.kind !== 'element') continue;
        const built = buildNode(child, {
          ...state,
          matrix: innerMatrix,
          parentStyle: style,
          ancestors: [...state.ancestors, el, target],
          viewport,
        });
        if (built) children.push(built);
      }
      if (!children.length) return null;
      node = {
        kind: 'group',
        id: el.attrs.id || null,
        label: labelOf(el) || labelOf(target),
        tag: 'use',
        matrix: innerMatrix,
        style,
        children,
      };
    } else {
      node = buildNode(target, {
        ...state,
        matrix,
        ancestors: [...state.ancestors, el],
      });
    }
  } finally {
    ctx.useStack.pop();
  }
  if (!node) return null;
  // The use element's own opacity/blend applies to the referenced content.
  const style = state.style;
  // clip-path, mask and filter on a <use> apply to the referenced content.
  const pickU = (prop) => {
    const fromStyle = style[prop];
    if (fromStyle && fromStyle !== 'none') return fromStyle;
    const fromAttr = attr(el.attrs, prop);
    return fromAttr && fromAttr !== 'none' ? fromAttr : null;
  };
  const useClip = pickU('clip-path');
  const useMask = pickU('mask');
  const useFilter = pickU('filter');
  if (useClip || useMask || useFilter) {
    return {
      kind: 'group', id: el.attrs.id || null, label: labelOf(el), tag: 'use',
      matrix: state.matrix, style,
      clipRef: useClip ? refId(useClip) : null,
      maskRef: useMask ? refId(useMask) : null,
      filterRef: useFilter ? refId(useFilter) : null,
      children: [node],
    };
  }
  if (style.opacity < 1 || (style['mix-blend-mode'] && style['mix-blend-mode'] !== 'normal')) {
    return {
      kind: 'group',
      id: el.attrs.id || null,
      label: labelOf(el),
      tag: 'use',
      matrix: state.matrix,
      style,
      opacity: style.opacity,
      blend: style['mix-blend-mode'],
      isolation: style.isolation,
      children: [node],
    };
  }
  return node;
}

function buildText(el, state) {
  const style = state.style;
  const x = lengthAttr(el, 'x', state.viewport.width, style) || 0;
  const y = lengthAttr(el, 'y', state.viewport.height, style) || 0;
  const dx = lengthAttr(el, 'dx', state.viewport.width, style) || 0;
  const dy = lengthAttr(el, 'dy', state.viewport.height, style) || 0;
  const text = {
    kind: 'text',
    id: el.attrs.id || null,
    label: labelOf(el),
    tag: el.local,
    matrix: state.matrix,
    style,
    x: x + dx,
    y: y + dy,
    rotate: attr(el.attrs, 'rotate') || null,
    textLength: lengthAttr(el, 'textLength', state.viewport.width, style),
    lengthAdjust: attr(el.attrs, 'lengthAdjust') || 'spacing',
    xmlSpace: attr(el.attrs, 'xml:space') || 'default',
    spans: collectSpans(el, state),
  };
  return text;
}

/** Flatten <tspan>/<tref>/<textPath> content into positioned runs. */
function collectSpans(el, state) {
  const runs = [];
  const walk = (node, style, inheritedPos, pathRef) => {
    let text = '';
    for (const child of node.children) {
      if (child.kind === 'text') text += child.value;
      else if (child.kind === 'element') {
        if (child.local === 'tspan') {
          if (text) runs.push(makeRun(node, text, style, inheritedPos, pathRef));
          text = '';
          const childStyle = state.ctx.resolver.resolve(child, [...state.ancestors, node], style, {
            viewportWidth: state.viewport.width,
            viewportHeight: state.viewport.height,
          });
          const pos = {
            x: lengthAttr(child, 'x', state.viewport.width, childStyle),
            y: lengthAttr(child, 'y', state.viewport.height, childStyle),
            dx: lengthAttr(child, 'dx', state.viewport.width, childStyle),
            dy: lengthAttr(child, 'dy', state.viewport.height, childStyle),
          };
          walk(child, childStyle, pos, pathRef);
        } else if (child.local === 'textPath') {
          if (text) runs.push(makeRun(node, text, style, inheritedPos, pathRef));
          text = '';
          const href = attr(child.attrs, 'href') || attr(child.attrs, 'xlink:href');
          const childStyle = state.ctx.resolver.resolve(child, [...state.ancestors, node], style, {
            viewportWidth: state.viewport.width,
            viewportHeight: state.viewport.height,
          });
          walk(child, childStyle, inheritedPos, href ? refId(href) : null);
        }
      }
    }
    if (text) runs.push(makeRun(node, text, style, inheritedPos, pathRef));
  };
  walk(el, state.style, { x: null, y: null, dx: 0, dy: 0 }, null);
  return runs;
}

function makeRun(node, text, style, pos, pathRef) {
  return { text, style, pos: pos || { x: null, y: null, dx: 0, dy: 0 }, pathRef };
}

function pickSwitchBranch(el, ctx) {
  let fallback = null;
  for (const child of el.children) {
    if (child.kind !== 'element') continue;
    const requiredExtensions = attr(child.attrs, 'requiredExtensions');
    const requiredFeatures = attr(child.attrs, 'requiredFeatures');
    const systemLanguage = attr(child.attrs, 'systemLanguage');
    if (!fallback) fallback = child;
    if (requiredExtensions && requiredExtensions.trim() !== '') continue;
    if (requiredFeatures) {
      const features = requiredFeatures.trim().split(/\s+/).filter(Boolean);
      if (features.some((f) => !SUPPORTED_FEATURES.has(f))) continue;
    }
    if (systemLanguage) {
      const wanted = systemLanguage.split(',').map((s) => s.trim().toLowerCase());
      const match = wanted.some((w) => ctx.languages.some((l) => l.toLowerCase() === w || l.toLowerCase().startsWith(`${w}-`)));
      if (!match) continue;
    }
    return child;
  }
  return fallback;
}

function shapeGeometry(el, state, style) {
  const { viewport } = state;
  const W = viewport.width;
  const H = viewport.height;
  const num = (name, basis) => {
    const value = lengthAttr(el, name, basis, style);
    return value == null ? null : value;
  };

  switch (el.local) {
    case 'rect': {
      const x = num('x', W) ?? 0;
      const y = num('y', H) ?? 0;
      const width = num('width', W) ?? 0;
      const height = num('height', H) ?? 0;
      let rx = num('rx', W);
      let ry = num('ry', H);
      if (rx == null && ry == null) { rx = 0; ry = 0; }
      else if (rx == null) rx = ry;
      else if (ry == null) ry = rx;
      const segs = rectSegments(x, y, width, height, rx, ry);
      return segs ? withSubpaths(segs, true) : null;
    }
    case 'circle': {
      const cx = num('cx', W) ?? 0;
      const cy = num('cy', H) ?? 0;
      const r = num('r', Math.sqrt((W * W + H * H) / 2)) ?? 0;
      const segs = ellipseSegments(cx, cy, r, r);
      return segs ? withSubpaths(segs, true) : null;
    }
    case 'ellipse': {
      const cx = num('cx', W) ?? 0;
      const cy = num('cy', H) ?? 0;
      const rx = num('rx', W) ?? 0;
      const ry = num('ry', H) ?? 0;
      const segs = ellipseSegments(cx, cy, rx, ry);
      return segs ? withSubpaths(segs, true) : null;
    }
    case 'line': {
      const x1 = num('x1', W) ?? 0;
      const y1 = num('y1', H) ?? 0;
      const x2 = num('x2', W) ?? 0;
      const y2 = num('y2', H) ?? 0;
      const segs = lineSegments(x1, y1, x2, y2);
      return { segments: segs, subpaths: [{ start: 0, end: 1, closed: false, startPoint: [x1, y1] }], bounds: controlBounds(segs) };
    }
    case 'polyline':
    case 'polygon': {
      const raw = attr(el.attrs, 'points') || '';
      const nums = parseNumberList(raw);
      const points = [];
      for (let i = 0; i + 1 < nums.length; i += 2) points.push([nums[i], nums[i + 1]]);
      const segs = polylineSegments(points, el.local === 'polygon');
      if (!segs) return null;
      return { segments: segs, subpaths: [{ start: 0, end: segs.length, closed: el.local === 'polygon', startPoint: points[0] }], bounds: controlBounds(segs) };
    }
    case 'path': {
      const d = attr(el.attrs, 'd');
      if (!d) return null;
      const parsed = parsePath(d);
      if (!parsed.segments.length) return null;
      return { segments: parsed.segments, subpaths: parsed.subpaths, bounds: controlBounds(parsed.segments) };
    }
    default:
      return null;
  }
}

/** Extract the fragment id from `url(#foo)` or `#foo`. */
export function refId(value) {
  if (!value) return null;
  const m = /url\(\s*['"]?#([^)'"\s]+)['"]?\s*\)/.exec(value);
  if (m) return m[1];
  if (value[0] === '#') return value.slice(1);
  return value.trim() || null;
}

/** Document-level feature inventory, before any drawing happens. */
export function describeDocument(doc) {
  const counts = new Map();
  const bump = (feature) => counts.set(feature, (counts.get(feature) || 0) + 1);
  const walk = (el) => {
    switch (el.local) {
      case 'filter': bump('filter-definition'); break;
      case 'meshgradient': bump('mesh-gradient'); break;
      case 'pattern': bump('pattern-definition'); break;
      case 'marker': bump('marker-definition'); break;
      case 'image': bump('image'); break;
      case 'text': bump('text'); break;
      case 'flowRoot': bump('flowed-text'); break;
      case 'mask': bump('mask-definition'); break;
      case 'clipPath': bump('clip-definition'); break;
      default: break;
    }
    for (const child of el.children) if (child.kind === 'element') walk(child);
  };
  walk(doc.root);
  const out = [];
  for (const [feature, count] of counts) out.push({ feature, count });
  return out;
}

function summarizeDiagnostics(list) {
  const map = new Map();
  for (const d of list) {
    const entry = map.get(d.feature) || { feature: d.feature, count: 0, examples: [] };
    entry.count++;
    if (entry.examples.length < 3) entry.examples.push(d.id || d.element);
    map.set(d.feature, entry);
  }
  return [...map.values()].sort((a, b) => b.count - a.count);
}
