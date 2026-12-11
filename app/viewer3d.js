// 3D editor: orbit a document, select a part, lift and tilt it, inspect the
// result through the same frame loop the command-line tools use.
//
// The scene is built once per document in user space. Every frame recomposes
// world matrices from the untouched 2D locals, compiles a display list and
// rasterises it, so repeated edits never accumulate transform error.
import { parseSvg, buildScene } from '../engine/src/document.js';
import { renderFrame } from '../engine/src/frame.js';
import { createCamera, userSpaceOf, artworkPlacement } from '../engine/src/camera.js';
import { projectPoint } from '../engine/src/project.js';
import { pickPart, partScreenBounds } from '../engine/src/pick.js';
import * as M4 from '../engine/src/mat4.js';
import * as M from '../engine/src/matrix.js';
import { partKey } from '../engine/src/parts.js';
import { createImageDecoder } from './svg-images.js';
import { viewPixelRatio } from '../engine/src/resolution.js';

const DOCUMENTS = [
  { path: 'user/1796378247323-Deepsandlogo.svg', label: 'Deepsand logo' },
  { path: 'user/1796371618831-Skultulaartwork.svg', label: 'Skulltula artwork' },
  { path: 'inkscape/tiger.svg', label: 'Tiger' },
  { path: 'inkscape/stars.svg', label: 'Stars' },
  { path: 'inkscape/gradient.svg', label: 'Gradient' },
  { path: 'inkscape/markers.svg', label: 'Markers' },
  { path: 'inkscape/blend_modes.svg', label: 'Blend modes' },
  { path: '3d/g1-tilted-plane.svg', label: 'Gradient plane' },
];

const LENS_LABELS = { orthographic: 'Ortho', perspective: 'Perspective', fisheye: 'Fisheye' };
const LENS_FOV = { orthographic: 45, perspective: 42, fisheye: 150 };
const DEFAULT_VIEW = { yaw: -18, pitch: 10 };

const canvas = document.getElementById('view');
const ctx2d = canvas.getContext('2d', { alpha: false });
const docMeta = document.getElementById('doc-meta');
const docSelect = document.getElementById('doc');
const docDims = document.getElementById('doc-dims');
const partsEl = document.getElementById('parts');
const partCount = document.getElementById('part-count');
const statsEl = document.getElementById('stats');
const badgeEl = document.getElementById('badge');
const inspector = document.getElementById('inspector');
const selName = document.getElementById('sel-name');
const selKind = document.getElementById('sel-kind');
const resetAll = document.getElementById('reset-all');
const depthInput = document.getElementById('depth');
const tiltXInput = document.getElementById('tiltx');
const tiltYInput = document.getElementById('tilty');
const depthValue = document.getElementById('depth-value');
const tiltXValue = document.getElementById('tiltx-value');
const tiltYValue = document.getElementById('tilty-value');

const state = {
  path: null,
  doc: null,
  scene: null,
  source: null,
  parts: [],
  partNodes: new Map(),
  selected: null,
  selection: [],
  transforms: {},
  camera: {
    type: 'perspective',
    yaw: DEFAULT_VIEW.yaw,
    pitch: DEFAULT_VIEW.pitch,
    zoom: 1,
    pan: [0, 0, 0],
    framing: null,
  },
  last: null,
  lastCamera: null,
  offscreen: null,
  selectionBoxes: [],
  dragging: null,
  orbit: false,
  panning: false,
  moved: 0,
  raf: null,
  pendingQuality: null,
  renderMs: 0,
  maxLift: 120,
};

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const rad = (deg) => (deg * Math.PI) / 180;

for (const doc of DOCUMENTS) {
  const option = document.createElement('option');
  option.value = doc.path;
  option.textContent = doc.label;
  docSelect.appendChild(option);
}

// --- camera -----------------------------------------------------------------

/**
 * Compute a stable framing for the current lens and orbit.
 *
 * This is deliberately separate from `buildCamera`: orbiting must not re-fit
 * the page every pointer move. Re-fitting made the artwork shrink and grow
 * while the camera turned, because the projected page area changes with the
 * angle. The framing is computed on load, lens change, resize and "Fit", then
 * kept while the camera orbits.
 */
function fitFraming(width, height) {
  const [uw, uh] = userSpaceOf(state.doc);
  const aspect = width / height;
  const type = state.camera.type;
  const fov = LENS_FOV[type] || 42;
  const halfFov = rad(fov) / 2;
  const tanH = Math.tan(halfFov);
  const yaw = rad(state.camera.yaw);
  const pitch = rad(state.camera.pitch);
  let distance = Math.max(uw, uh) * 2;
  let scale = 1;

  if (type === 'orthographic') {
    scale = Math.min(width / (uw * 1.16), height / (uh * 1.16));
  } else if (type === 'perspective') {
    // Vertical half-angle is tan(fov/2) * height / width, not the other way
    // round; using the reciprocal crops a square page on a wide canvas.
    const fit = Math.max((uw / 2) / tanH, ((uh / 2) * aspect) / tanH);
    distance = fit * 1.2;
  } else {
    // Equidistant fisheye: the page's half-diagonal has to land inside the
    // comfortable part of the disc, or wide angles fold the corners.
    const halfDiagonal = Math.hypot(uw / 2, uh / 2);
    distance = halfDiagonal / Math.tan(halfFov * 0.82);
  }

  const makeCamera = (target) => {
    const eye = [
      target[0] + distance * Math.sin(yaw) * Math.cos(pitch),
      target[1] + distance * Math.sin(pitch),
      target[2] - distance * Math.cos(yaw) * Math.cos(pitch),
    ];
    return createCamera({
      type,
      view: M4.lookAt(eye, target, [0, 1, 0]),
      width,
      height,
      scale,
      fov,
    });
  };

  // Fit against the page's four projected corners rather than a closed-form
  // half-angle. A yawed, pitched page is not a screen-aligned rectangle: its
  // near edge grows and a formula that ignores orientation crops it (this is
  // what happened to the portrait Stars page). Two or three iterations also
  // keep fisheye honest, where no closed form is exact. Pan is deliberately
  // excluded from the fit, or dragging the page would zoom out instead of
  // moving it.
  for (let i = 0; i < 5; i++) {
    const fit = pageFit(makeCamera([0, 0, 0]), width, height);
    if (!fit) {
      if (type === 'orthographic') scale *= 0.75;
      else distance *= 1.5;
      continue;
    }
    const factor = clamp(fit, 0.4, 4);
    if (factor > 0.995 && factor < 1.005) break;
    if (type === 'orthographic') scale /= factor;
    else distance *= factor;
  }

  return { type, distance, scale, referenceWidth: width, referenceHeight: height };
}

function refitCamera() {
  if (!state.doc || !canvas.width || !canvas.height) return;
  state.camera.framing = fitFraming(canvas.width, canvas.height);
}

function buildCamera(width, height) {
  const type = state.camera.type;
  if (!state.camera.framing || state.camera.framing.type !== type) {
    state.camera.framing = fitFraming(canvas.width, canvas.height);
  }
  const framing = state.camera.framing;
  const fov = LENS_FOV[type] || 42;
  const halfFov = rad(fov) / 2;
  const tanH = Math.tan(halfFov);
  const zoom = state.camera.zoom;
  const pan = state.camera.pan;
  const yaw = rad(state.camera.yaw);
  const pitch = rad(state.camera.pitch);
  let distance = framing.distance;
  let scale = framing.scale;

  if (type === 'orthographic') {
    // Pixels-per-unit must follow the render target, or a 0.62x preview would
    // show the artwork at a different fraction of the frame.
    scale *= (width / framing.referenceWidth) * zoom;
  } else {
    distance /= zoom;
  }

  const eye = [
    pan[0] + distance * Math.sin(yaw) * Math.cos(pitch),
    pan[1] + distance * Math.sin(pitch),
    pan[2] - distance * Math.cos(yaw) * Math.cos(pitch),
  ];
  const camera = createCamera({
    type,
    view: M4.lookAt(eye, pan, [0, 1, 0]),
    width,
    height,
    scale,
    fov,
  });

  // Pan operates in CSS pixels, not render pixels: an interaction must move
  // the same world distance whether the current preview is 0.62x or 1x.
  if (type === 'orthographic') {
    camera.worldPerPixel = 1 / Math.max(framing.scale * zoom, 1e-9);
  } else if (type === 'perspective') {
    camera.worldPerPixel = (2 * tanH * distance) / canvas.width;
  } else {
    const radius = Math.min(canvas.width, canvas.height) / 2;
    camera.worldPerPixel = (distance * halfFov) / Math.max(radius, 1e-9);
  }
  camera.distance = distance;
  return camera;
}

/** How much the page overflows the viewport, with a small visual margin. */
function pageFit(camera, width, height) {
  const [uw, uh] = userSpaceOf(state.doc);
  const placement = artworkPlacement(state.doc);
  const corners = [[0, 0], [uw, 0], [uw, uh], [0, uh]]
    .map(([x, y]) => projectPoint(x, y, placement, camera));
  if (corners.some((corner) => !corner)) return null;
  const xs = corners.map((corner) => corner[0]);
  const ys = corners.map((corner) => corner[1]);
  const spanX = Math.max(...xs) - Math.min(...xs);
  const spanY = Math.max(...ys) - Math.min(...ys);
  const fill = 0.9;
  return Math.max(spanX / (width * fill), spanY / (height * fill));
}

function cameraBasis(camera) {
  const inv = M4.invert(camera.view);
  if (!inv) return { right: [1, 0, 0], up: [0, 1, 0] };
  // Inverse view-space axes in world space: columns 0 and 1.
  return {
    right: [inv[0], inv[1], inv[2]],
    up: [inv[4], inv[5], inv[6]],
  };
}

// --- parts and placements ---------------------------------------------------

function collectPartEntries(scene) {
  const out = [];
  const walk = (node, depth, parentKey) => {
    if (!node || !(node.kind === 'group' || node.kind === 'shape' ||
      node.kind === 'image' || node.kind === 'text')) return;
    const key = partKey(node);
    // A shape is wrapped in a group built from the same element; the wrapper is
    // the addressable part and the inner node is an alias of it.
    if (key && key !== parentKey) {
      out.push({
        key,
        node,
        depth,
        parentKey: parentKey || null,
        label: node.label || node.id || key,
        kind: node.tag || node.kind,
      });
    }
    for (const child of node.children || []) walk(child, depth + 1, key || parentKey);
  };
  for (const child of scene.children || []) walk(child, 0, null);
  return out;
}

/** Bounds of a node's own content, in the node's user space. */
function localContentBounds(node) {
  if (node.bounds) return node.bounds;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const walk = (current) => {
    if (current.kind === 'shape' && current.bounds) {
      const [x0, y0, x1, y1] = current.bounds;
      for (const [x, y] of [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]) {
        const [dx, dy] = M.apply(current.matrix, x, y);
        if (dx < minX) minX = dx;
        if (dx > maxX) maxX = dx;
        if (dy < minY) minY = dy;
        if (dy > maxY) maxY = dy;
      }
      return;
    }
    for (const child of current.children || []) walk(child);
  };
  walk(node);
  if (!Number.isFinite(minX)) return null;
  const inv = M.invert(node.matrix);
  if (!inv) return null;
  let lx0 = Infinity;
  let ly0 = Infinity;
  let lx1 = -Infinity;
  let ly1 = -Infinity;
  for (const [x, y] of [[minX, minY], [maxX, minY], [maxX, maxY], [minX, maxY]]) {
    const [dx, dy] = M.apply(inv, x, y);
    if (dx < lx0) lx0 = dx;
    if (dx > lx1) lx1 = dx;
    if (dy < ly0) ly0 = dy;
    if (dy > ly1) ly1 = dy;
  }
  return [lx0, ly0, lx1, ly1];
}

/**
 * A part's content bounds expressed in its *parent's* space. Placements are
 * inserted between a part and its parent, so this is the frame a hinge has to
 * live in.
 */
function parentSpaceBounds(node) {
  const bounds = localContentBounds(node);
  if (!bounds) return null;
  const local = node.local || M.identity();
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [x, y] of [[bounds[0], bounds[1]], [bounds[2], bounds[1]],
    [bounds[2], bounds[3]], [bounds[0], bounds[3]]]) {
    const [px, py] = M.apply(local, x, y);
    if (px < minX) minX = px;
    if (px > maxX) maxX = px;
    if (py < minY) minY = py;
    if (py > maxY) maxY = py;
  }
  return [minX, minY, maxX, maxY];
}

/** The part's visual centre in its parent's space, used as the hinge. */
function partPivot(node) {
  const bounds = parentSpaceBounds(node);
  if (!bounds) return null;
  return [(bounds[0] + bounds[2]) / 2, (bounds[1] + bounds[3]) / 2];
}

/**
 * One hinge for a multi-selection.
 *
 * Siblings share a parent space, so rotating them about the union centre moves
 * them as one rigid assembly instead of pivoting each about its own centre.
 * The DeepSand shackle, body and stripes are the case that matters: three
 * siblings that must stay attached. Selections spanning different parents fall
 * back to per-part pivots rather than pretending one frame covers both.
 */
function sharedPivot(keys) {
  const entries = keys
    .map((key) => state.parts.find((part) => part.key === key))
    .filter(Boolean);
  if (!entries.length) return null;
  if (entries.length === 1) return partPivot(entries[0].node);
  const parents = new Set(entries.map((entry) => entry.parentKey));
  if (parents.size !== 1) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const entry of entries) {
    const bounds = parentSpaceBounds(entry.node);
    if (!bounds) return null;
    if (bounds[0] < minX) minX = bounds[0];
    if (bounds[1] < minY) minY = bounds[1];
    if (bounds[2] > maxX) maxX = bounds[2];
    if (bounds[3] > maxY) maxY = bounds[3];
  }
  return [(minX + maxX) / 2, (minY + maxY) / 2];
}

function placementFor(key) {
  const t = state.transforms[key];
  if (!t || (!t.lift && !t.tiltX && !t.tiltY)) return null;
  const node = state.partNodes.get(key);
  if (!node) return null;
  const pivot = t.pivot || partPivot(node);
  if (!pivot) return null;
  // Positive "Depth" in the UI means towards the viewer. World -Z is towards
  // the default camera, so the world offset is negative.
  return M4.multiply(
    M4.multiply(M4.translate(pivot[0], pivot[1], -t.lift),
      M4.multiply(M4.rotateX(t.tiltX), M4.rotateY(t.tiltY))),
    M4.translate(-pivot[0], -pivot[1], 0),
  );
}

function buildPlaces() {
  const places = {};
  for (const key of Object.keys(state.transforms)) {
    const matrix = placementFor(key);
    if (matrix) places[key] = matrix;
  }
  return places;
}

// --- rendering --------------------------------------------------------------

function resize() {
  const rect = canvas.getBoundingClientRect();
  const ratio = viewPixelRatio();
  canvas.width = Math.max(1, Math.round(rect.width * ratio));
  canvas.height = Math.max(1, Math.round(rect.height * ratio));
  refitCamera();
  requestRender(1);
}

function render(quality) {
  if (!state.scene) return;
  try {
    const width = Math.max(1, Math.round(canvas.width * quality));
    const height = Math.max(1, Math.round(canvas.height * quality));
    const camera = buildCamera(width, height);
    const t0 = performance.now();
    const result = renderFrame(state.scene, {
      camera,
      width,
      height,
      background: null,
      rootPlacement: artworkPlacement(state.doc),
      places: buildPlaces(),
    });
    state.renderMs = performance.now() - t0;
    state.last = result;
    state.lastCamera = camera;
    refreshSelectionBoxes();

    const off = document.createElement('canvas');
    off.width = width;
    off.height = height;
    off.getContext('2d').putImageData(new ImageData(result.image.data, width, height), 0, 0);
    state.offscreen = off;
    paint();
    updateStats();
  } catch (error) {
    badgeEl.textContent = `render failed: ${error.message}`;
    console.error(error);
  }
}

function paint() {
  const w = canvas.width;
  const h = canvas.height;
  // A preview render is smaller than the canvas; the bitmap is drawn scaled,
  // so the grid and page outline must use the same scale or they drift away
  // from the artwork until the next full-resolution frame.
  const sx = state.last ? w / state.last.width : 1;
  const sy = state.last ? h / state.last.height : 1;
  ctx2d.setTransform(1, 0, 0, 1, 0, 0);
  drawBackdrop(w, h, sx, sy);
  if (state.offscreen && state.last) {
    ctx2d.imageSmoothingEnabled = true;
    ctx2d.imageSmoothingQuality = 'high';
    ctx2d.drawImage(state.offscreen, 0, 0, w, h);
  }
  if (state.selectionBoxes.length && state.last) {
    state.selectionBoxes.forEach((box, index) => {
      drawSelection(box, index === 0);
    });
  }
}

function drawBackdrop(w, h, sx, sy) {
  const background = ctx2d.createLinearGradient(0, 0, 0, h);
  background.addColorStop(0, '#16181d');
  background.addColorStop(1, '#0b0c0e');
  ctx2d.fillStyle = background;
  ctx2d.fillRect(0, 0, w, h);

  const glow = ctx2d.createRadialGradient(w * 0.55, h * 0.44, 0, w * 0.55, h * 0.44, Math.max(w, h) * 0.7);
  glow.addColorStop(0, 'rgba(58,72,108,0.18)');
  glow.addColorStop(1, 'rgba(58,72,108,0)');
  ctx2d.fillStyle = glow;
  ctx2d.fillRect(0, 0, w, h);

  if (!state.lastCamera || !state.doc) return;
  drawGrid(state.lastCamera, sx, sy);
}

function drawGrid(camera, sx, sy) {
  const [uw, uh] = userSpaceOf(state.doc);
  const span = Math.max(uw, uh);
  const placement = artworkPlacement(state.doc);
  const step = niceStep(span / 12);
  const extent = span * 2.2;
  const start = Math.ceil(-extent / step);
  const end = Math.floor(extent / step);

  ctx2d.lineWidth = 1;
  for (let i = start; i <= end; i++) {
    const value = i * step;
    const major = Math.abs(value) < step * 0.001;
    ctx2d.strokeStyle = major ? 'rgba(210,220,255,0.14)' : 'rgba(210,220,255,0.05)';
    strokeProjected([[-extent, value], [extent, value]], placement, camera, sx, sy);
    strokeProjected([[value, -extent], [value, extent]], placement, camera, sx, sy);
  }

  // The page itself, so a lifted part has a visible home plane.
  const corners = [[0, 0], [uw, 0], [uw, uh], [0, uh]]
    .map(([x, y]) => projectPoint(x, y, placement, camera))
    .map((corner) => (corner ? [corner[0] * sx, corner[1] * sy] : null));
  if (corners.every(Boolean)) {
    ctx2d.beginPath();
    ctx2d.moveTo(corners[0][0], corners[0][1]);
    for (let i = 1; i < corners.length; i++) ctx2d.lineTo(corners[i][0], corners[i][1]);
    ctx2d.closePath();
    ctx2d.fillStyle = 'rgba(255,255,255,0.03)';
    ctx2d.fill();
    ctx2d.strokeStyle = 'rgba(210,220,255,0.16)';
    ctx2d.lineWidth = 1;
    ctx2d.stroke();
  }
}

function strokeProjected(points, placement, camera, sx, sy) {
  const projected = points
    .map(([x, y]) => projectPoint(x, y, placement, camera))
    .map((point) => (point ? [point[0] * sx, point[1] * sy] : null));
  if (!projected.every(Boolean)) return;
  ctx2d.beginPath();
  ctx2d.moveTo(projected[0][0], projected[0][1]);
  for (let i = 1; i < projected.length; i++) ctx2d.lineTo(projected[i][0], projected[i][1]);
  ctx2d.stroke();
}

function niceStep(raw) {
  const power = 10 ** Math.floor(Math.log10(Math.max(raw, 1e-9)));
  const value = raw / power;
  const snapped = value >= 5 ? 5 : value >= 2 ? 2 : 1;
  return snapped * power;
}

function drawSelection(box, primary) {
  if (!state.last) return;
  const sx = canvas.width / state.last.width;
  const sy = canvas.height / state.last.height;
  const pad = 3;
  const x0 = box[0] * sx - pad;
  const y0 = box[1] * sy - pad;
  const x1 = box[2] * sx + pad;
  const y1 = box[3] * sy + pad;
  ctx2d.strokeStyle = primary ? '#5b8cff' : 'rgba(91,140,255,0.62)';
  ctx2d.lineWidth = primary ? 1.25 : 1;
  ctx2d.strokeRect(x0, y0, x1 - x0, y1 - y0);
  if (!primary) return;
  ctx2d.fillStyle = '#5b8cff';
  const arm = 5;
  for (const [x, y] of [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]) {
    ctx2d.fillRect(x - arm / 2, y - arm / 2, arm, arm);
  }
}

function requestRender(quality = 1) {
  if (!state.scene) return;
  state.pendingQuality = state.pendingQuality == null
    ? quality
    : Math.min(state.pendingQuality, quality);
  if (state.raf) return;
  state.raf = requestAnimationFrame(() => {
    state.raf = null;
    const q = state.pendingQuality == null ? 1 : state.pendingQuality;
    state.pendingQuality = null;
    render(q);
  });
}

// --- selection and inspector ------------------------------------------------

function selectionList(keys) {
  const raw = Array.isArray(keys) ? keys : String(keys || '').split(',');
  return [...new Set(raw.map((key) => key.trim()).filter((key) => state.partNodes.has(key)))];
}

function refreshSelectionBoxes() {
  state.selectionBoxes = state.lastCamera
    ? state.selection.map((key) => partScreenBounds(state.scene, state.lastCamera, key)).filter(Boolean)
    : [];
}

function syncSelection() {
  for (const button of partsEl.querySelectorAll('.part')) {
    button.setAttribute('aria-current', String(state.selection.includes(button.dataset.key)));
  }
  if (!state.selected) {
    inspector.hidden = true;
    refreshSelectionBoxes();
    paint();
    return;
  }
  const entry = state.parts.find((part) => part.key === state.selected);
  const t = state.transforms[state.selected] || { lift: 0, tiltX: 0, tiltY: 0 };
  selName.textContent = entry ? entry.label : state.selected;
  selKind.textContent = state.selection.length > 1
    ? `${state.selection.length} parts`
    : (entry ? entry.kind : '');
  const [uw, uh] = userSpaceOf(state.doc);
  const maxLift = Math.max(24, Math.round(Math.max(uw, uh) * 0.35));
  state.maxLift = maxLift;
  depthInput.min = String(-maxLift);
  depthInput.max = String(maxLift);
  depthInput.value = String(t.lift || 0);
  depthValue.textContent = String(Math.round(t.lift || 0));
  tiltXInput.value = String(t.tiltX || 0);
  tiltYInput.value = String(t.tiltY || 0);
  tiltXValue.textContent = `${Math.round(t.tiltX || 0)}°`;
  tiltYValue.textContent = `${Math.round(t.tiltY || 0)}°`;
  inspector.hidden = false;
  refreshSelectionBoxes();
  paint();
}

/**
 * Select one part, or add/remove it when `additive` is set (shift-click).
 * A multi-selection is what lets a user lift the DeepSand lock body and its
 * stripes together even though the document keeps them as siblings.
 */
function selectPart(key, { additive = false } = {}) {
  if (!key) {
    state.selection = [];
    state.selected = null;
    syncSelection();
    return;
  }
  if (!state.partNodes.has(key)) return;
  if (additive) {
    const index = state.selection.indexOf(key);
    if (index >= 0) {
      state.selection.splice(index, 1);
      if (state.selected === key) state.selected = state.selection[state.selection.length - 1] || null;
    } else {
      state.selection.push(key);
      state.selected = key;
    }
  } else {
    state.selection = [key];
    state.selected = key;
  }
  syncSelection();
}

function selectParts(keys) {
  state.selection = selectionList(keys);
  state.selected = state.selection[state.selection.length - 1] || null;
  syncSelection();
}

function writeTransform(patch, keys = state.selection) {
  // Record the hinge with the transform. Recomputing it from whatever is
  // selected later would silently move a part when the selection changes.
  const pivot = sharedPivot(keys);
  for (const key of keys) {
    const t = state.transforms[key] || { lift: 0, tiltX: 0, tiltY: 0 };
    const next = { ...t, ...patch };
    if (pivot) next.pivot = pivot;
    else delete next.pivot;
    state.transforms[key] = next;
  }
  updateResetAll();
}

function resetPart() {
  if (!state.selection.length) return;
  for (const key of state.selection) delete state.transforms[key];
  updateResetAll();
  syncSelection();
  requestRender(1);
}

function resetAllParts() {
  state.transforms = {};
  updateResetAll();
  syncSelection();
  requestRender(1);
}

function updateResetAll() {
  resetAll.disabled = Object.keys(state.transforms).length === 0;
}

// --- UI ---------------------------------------------------------------------

function buildPartList() {
  partsEl.innerHTML = '';
  partCount.textContent = String(state.parts.length);
  if (!state.parts.length) {
    const empty = document.createElement('div');
    empty.className = 'empty';
    empty.textContent = 'No addressable parts';
    partsEl.appendChild(empty);
    return;
  }
  for (const part of state.parts) {
    const button = document.createElement('button');
    button.className = 'part';
    button.dataset.key = part.key;
    button.setAttribute('aria-current', String(state.selection.includes(part.key)));
    button.style.paddingLeft = `${9 + Math.min(3, part.depth) * 11}px`;
    const key = document.createElement('span');
    key.className = 'key';
    key.textContent = part.label;
    const kind = document.createElement('span');
    kind.className = 'kind';
    kind.textContent = part.kind;
    button.append(key, kind);
    button.addEventListener('click', (event) => {
      selectPart(part.key, { additive: event.shiftKey || event.metaKey || event.ctrlKey });
    });
    partsEl.appendChild(button);
  }
}

function updateStats() {
  const result = state.last;
  if (!result) return;
  const commands = result.compiled.commands;
  const fills = commands.filter((cmd) => cmd.op === 'fill').length;
  const layers = commands.filter((cmd) => cmd.op === 'layer').length;
  const gaps = result.compiled.diagnostics
    .filter((d) => d.feature && d.feature !== 'image')
    .map((d) => d.feature);
  const uniqueGaps = [...new Set(gaps)];
  statsEl.innerHTML = `
    <dt>Parts</dt><dd>${state.parts.length}</dd>
    <dt>Draws</dt><dd>${fills}</dd>
    <dt>Layers</dt><dd>${layers}</dd>
    <dt>Compile</dt><dd>${result.timings.compile.toFixed(0)} ms</dd>
    <dt>Raster</dt><dd>${result.timings.raster.toFixed(0)} ms</dd>
    ${uniqueGaps.length ? `<dt>Gaps</dt><dd>${uniqueGaps.length}</dd>` : ''}`;
  badgeEl.innerHTML = `${LENS_LABELS[state.camera.type]} &middot; ` +
    `${canvas.width}×${canvas.height} &middot; <b>${state.renderMs.toFixed(0)} ms</b>`;
}

function updateDocHeader() {
  const found = DOCUMENTS.find((d) => d.path === state.path);
  docMeta.textContent = found ? found.label : state.path;
  const [uw, uh] = userSpaceOf(state.doc);
  docDims.textContent = `${Math.round(uw)} × ${Math.round(uh)}`;
}

// --- interaction ------------------------------------------------------------

canvas.addEventListener('pointerdown', (event) => {
  if (event.button !== 0 && event.button !== 1) return;
  canvas.setPointerCapture(event.pointerId);
  state.dragging = { x: event.clientX, y: event.clientY };
  state.panning = event.shiftKey || event.button === 1;
  state.orbit = !state.panning;
  state.moved = 0;
  canvas.classList.add('dragging');
});

canvas.addEventListener('pointermove', (event) => {
  if (!state.dragging) return;
  const dx = event.clientX - state.dragging.x;
  const dy = event.clientY - state.dragging.y;
  if (!dx && !dy) return;
  state.dragging = { x: event.clientX, y: event.clientY };
  state.moved += Math.abs(dx) + Math.abs(dy);
  if (state.orbit) {
    // A flat page seen past ~75 degrees becomes an edge-on sliver and a lifted
    // part's parallax throws it across the viewport. Keep the orbit in the
    // range where the artwork still reads as a page.
    state.camera.yaw = clamp(state.camera.yaw - dx * 0.22, -75, 75);
    state.camera.pitch = clamp(state.camera.pitch + dy * 0.2, -70, 70);
  } else {
    const camera = state.lastCamera;
    if (camera) {
      const basis = cameraBasis(camera);
      const wpp = camera.worldPerPixel;
      const rect = canvas.getBoundingClientRect();
      const scaleX = canvas.width / Math.max(1, rect.width);
      const scaleY = canvas.height / Math.max(1, rect.height);
      const px = dx * scaleX;
      const py = dy * scaleY;
      const pan = state.camera.pan.slice();
      for (let i = 0; i < 3; i++) {
        pan[i] += -basis.right[i] * px * wpp + basis.up[i] * py * wpp;
      }
      state.camera.pan = pan;
    }
  }
  requestRender(0.62);
});

function endDrag(event) {
  if (!state.dragging) return;
  const wasClick = state.moved < 5;
  state.dragging = null;
  state.orbit = false;
  state.panning = false;
  canvas.classList.remove('dragging');
  if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
  if (wasClick) pickAt(event);
  else requestRender(1);
}
canvas.addEventListener('pointerup', endDrag);
canvas.addEventListener('pointercancel', endDrag);

function pickAt(event) {
  if (!state.lastCamera || !state.last) return;
  const rect = canvas.getBoundingClientRect();
  const sx = state.last.width / rect.width;
  const sy = state.last.height / rect.height;
  const px = (event.clientX - rect.left) * sx;
  const py = (event.clientY - rect.top) * sy;
  const hit = pickPart(state.scene, state.lastCamera, px, py);
  selectPart(hit ? hit.key : null, {
    additive: event.shiftKey || event.metaKey || event.ctrlKey,
  });
}

canvas.addEventListener('wheel', (event) => {
  event.preventDefault();
  const factor = Math.exp(-event.deltaY * 0.0015);
  state.camera.zoom = clamp(state.camera.zoom * factor, 0.35, 6);
  requestRender(0.7);
  clearTimeout(state.wheelTimer);
  state.wheelTimer = setTimeout(() => requestRender(1), 140);
}, { passive: false });

canvas.addEventListener('dblclick', () => {
  state.camera.pan = [0, 0, 0];
  state.camera.zoom = 1;
  refitCamera();
  requestRender(1);
});


document.getElementById('lens').addEventListener('click', (event) => {
  const button = event.target.closest('button[data-lens]');
  if (!button) return;
  state.camera.type = button.dataset.lens;
  for (const sibling of button.parentElement.querySelectorAll('button')) {
    sibling.setAttribute('aria-pressed', String(sibling === button));
  }
  refitCamera();
  requestRender(1);
});

document.getElementById('front').addEventListener('click', () => {
  state.camera.yaw = 0;
  state.camera.pitch = 0;
  state.camera.pan = [0, 0, 0];
  state.camera.zoom = 1;
  refitCamera();
  requestRender(1);
});

document.getElementById('fit').addEventListener('click', () => {
  state.camera.pan = [0, 0, 0];
  state.camera.zoom = 1;
  refitCamera();
  requestRender(1);
});

document.getElementById('zoom-in').addEventListener('click', () => {
  state.camera.zoom = clamp(state.camera.zoom * 1.2, 0.35, 6);
  requestRender(1);
});
document.getElementById('zoom-out').addEventListener('click', () => {
  state.camera.zoom = clamp(state.camera.zoom / 1.2, 0.35, 6);
  requestRender(1);
});

document.getElementById('reset-part').addEventListener('click', resetPart);
resetAll.addEventListener('click', resetAllParts);

depthInput.addEventListener('input', () => {
  if (!state.selected) return;
  const value = Number(depthInput.value) || 0;
  depthValue.textContent = String(Math.round(value));
  writeTransform({ lift: value });
  requestRender(0.72);
});
depthInput.addEventListener('change', () => requestRender(1));

tiltXInput.addEventListener('input', () => {
  if (!state.selected) return;
  const value = Number(tiltXInput.value) || 0;
  tiltXValue.textContent = `${Math.round(value)}°`;
  writeTransform({ tiltX: value });
  requestRender(0.72);
});
tiltXInput.addEventListener('change', () => requestRender(1));

tiltYInput.addEventListener('input', () => {
  if (!state.selected) return;
  const value = Number(tiltYInput.value) || 0;
  tiltYValue.textContent = `${Math.round(value)}°`;
  writeTransform({ tiltY: value });
  requestRender(0.72);
});
tiltYInput.addEventListener('change', () => requestRender(1));

docSelect.addEventListener('change', () => loadDocument(docSelect.value));
window.addEventListener('resize', resize);

// --- loading ----------------------------------------------------------------

async function loadDocument(path) {
  state.path = path;
  docSelect.value = path;
  docMeta.textContent = 'loading';
  badgeEl.textContent = 'loading';
  try {
    const response = await fetch(`/corpus/${path}`);
    if (!response.ok) throw new Error(`${response.status} ${response.statusText}`);
    const source = await response.text();
    const doc = parseSvg(source);
    const decodeImage = await createImageDecoder(doc, {
      baseUrl: new URL(`/corpus/${path}`, window.location.href),
    });
    const scene = buildScene(doc, { viewMatrix: M.identity(), space: 'user', decodeImage });
    state.source = source;
    state.doc = doc;
    state.scene = scene;
    state.parts = collectPartEntries(scene);
    state.partNodes = new Map(state.parts.map((part) => [part.key, part.node]));
    state.selected = null;
    state.selection = [];
    state.transforms = {};
    state.selectionBoxes = [];
    state.camera = {
      type: state.camera.type,
      yaw: DEFAULT_VIEW.yaw,
      pitch: DEFAULT_VIEW.pitch,
      zoom: 1,
      pan: [0, 0, 0],
      framing: null,
    };
    refitCamera();
    updateDocHeader();
    buildPartList();
    selectPart(null);
    updateResetAll();
    requestRender(1);
    window.__viewerReady = true;
  } catch (error) {
    window.__viewerError = error.message;
    window.__viewerReady = true;
    badgeEl.textContent = `load failed: ${error.message}`;
    console.error(error);
  }
}

// Debug/automation surface used by the screenshot tool. It is the same
// selection and transform path the controls use, not a separate code path.
window.__viewer3d = {
  load(path) {
    return loadDocument(path);
  },
  select(keys) {
    selectParts(keys);
  },
  transform(keys, patch) {
    const list = selectionList(keys);
    if (list.length) selectParts(list);
    writeTransform(patch || {}, list.length ? list : state.selection);
    syncSelection();
    requestRender(1);
  },
  lens(type) {
    state.camera.type = type;
    document.querySelectorAll('#lens button').forEach((button) => {
      button.setAttribute('aria-pressed', String(button.dataset.lens === type));
    });
    refitCamera();
    requestRender(1);
  },
  view(yaw, pitch, zoom = 1) {
    state.camera.yaw = yaw;
    state.camera.pitch = pitch;
    state.camera.zoom = zoom;
    refitCamera();
    requestRender(1);
  },
  measure() {
    if (!state.last || !state.lastCamera) return null;
    const sx = canvas.width / state.last.width;
    const sy = canvas.height / state.last.height;
    const [uw, uh] = userSpaceOf(state.doc);
    const placement = artworkPlacement(state.doc);
    const page = [[0, 0], [uw, 0], [uw, uh], [0, uh]]
      .map(([x, y]) => projectPoint(x, y, placement, state.lastCamera))
      .filter(Boolean)
      .map((point) => [point[0] * sx, point[1] * sy]);
    return {
      type: state.camera.type,
      yaw: state.camera.yaw,
      pitch: state.camera.pitch,
      zoom: state.camera.zoom,
      distance: state.lastCamera.distance,
      framing: state.camera.framing,
      canvas: [canvas.width, canvas.height],
      render: [state.last.width, state.last.height],
      page: page.length === 4
        ? [Math.min(...page.map((p) => p[0])), Math.min(...page.map((p) => p[1])),
          Math.max(...page.map((p) => p[0])), Math.max(...page.map((p) => p[1]))]
        : null,
    };
  },
};

resize();
loadDocument(DOCUMENTS[0].path);
