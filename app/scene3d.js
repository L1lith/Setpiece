// Blender-style scene editor: multiple SVG objects, a real camera object, and
// direct modal transforms.
//
//   G / R / S   move, rotate, scale the selection
//   X / Y / Z   lock the transform to a world axis; press again to unlock
//   Enter/click confirm, Esc/right-click cancel
//   Home        frame the whole scene
//   Numpad 0    look through the camera object
//
// Each object keeps an untouched user-space scene tree and a 4x4 world matrix.
// Every frame rebuilds the object's render from that matrix, so transforms do
// not accumulate error. Objects are rendered independently and composited far
// to near; a z-buffer is still the next step for intersecting objects.
import { parseSvg, buildScene } from '../engine/src/document.js';
import { renderFrame } from '../engine/src/frame.js';
import { createCamera, userSpaceOf, artworkPlacement, planeUnprojector } from '../engine/src/camera.js';
import { planeDepth } from '../engine/src/project.js';
import * as M4 from '../engine/src/mat4.js';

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

const AXIS_COLORS = { x: '#ff6464', y: '#6ee27a', z: '#6aa8ff' };
const AXIS_DEFS = [
  { key: 'x', axis: [1, 0, 0], color: AXIS_COLORS.x, label: 'X' },
  { key: 'y', axis: [0, 1, 0], color: AXIS_COLORS.y, label: 'Y' },
  { key: 'z', axis: [0, 0, 1], color: AXIS_COLORS.z, label: 'Z' },
];
let gizmoHits = [];
let gizmoHover = null;
const LENS_FOV = { orthographic: 45, perspective: 42, fisheye: 60 };
const SNAP_STEP = { grab: 1, rotate: 5, scale: 0.1 };
// Stagger overlapping guides in screen space: X −2 px, Y 0, Z +2 px.

function snapToStep(value, step) {
  const snapped = Math.round(value / step) * step;
  return Object.is(snapped, -0) ? 0 : snapped;
}


const canvas = document.getElementById('view');
const ctx2d = canvas.getContext('2d', { alpha: false, desynchronized: true });
const sceneMeta = document.getElementById('scene-meta');
const sourceSelect = document.getElementById('source');
const addButton = document.getElementById('add-object');
const objectsEl = document.getElementById('objects');
const objectCount = document.getElementById('object-count');
const statsEl = document.getElementById('stats');
const badgeEl = document.getElementById('badge');
const inspector = document.getElementById('inspector');
const inspectorStack = document.getElementById('inspector-stack');
const inspectorPin = document.getElementById('inspector-pin');
const inspectorClose = document.getElementById('inspector-close');
const selName = document.getElementById('sel-name');
const selKind = document.getElementById('sel-kind');
const scaleRow = document.getElementById('scale-row');
const resRow = document.getElementById('res-row');
const lensRow = document.getElementById('lens-row');
const fovInput = document.getElementById('fov');
const resWInput = document.getElementById('res-w');
const resHInput = document.getElementById('res-h');
const cameraLensSelect = document.getElementById('camera-lens');
const posInputs = ['pos-x', 'pos-y', 'pos-z'].map((id) => document.getElementById(id));
const rotInputs = ['rot-x', 'rot-y', 'rot-z'].map((id) => document.getElementById(id));
const scaleInputs = ['scale-x', 'scale-y', 'scale-z'].map((id) => document.getElementById(id));
const opacityRow = document.getElementById('opacity-row');
const opacityRange = document.getElementById('opacity-range');
const opacityInput = document.getElementById('opacity-input');
const materialProperties = document.getElementById('material-properties');
const fpsMeter = document.getElementById('fps-meter');
const settingsOpenButton = document.getElementById('settings-open');
const settingsPopover = document.getElementById('settings-popover');
const fpsToggle = document.getElementById('fps-toggle');
const priorityRow = document.getElementById('priority-row');
const priorityInput = document.getElementById('render-priority');
const modalHud = document.getElementById('modal-hud');
const selectionHint = document.getElementById('selection-hint');
const lensTarget = document.getElementById('lens-target');
const lensLabel = document.getElementById('lens-label');
const lensStrength = document.getElementById('lens-strength');
const lensValue = document.getElementById('lens-value');
const lensControl = document.getElementById('lens-control');
const lensWarpControl = document.getElementById('lens-warp-control');
const lensWarp = document.getElementById('lens-warp');
const lensWarpValue = document.getElementById('lens-warp-value');
const cameraFovSliderRow = document.getElementById('camera-fov-slider-row');
const cameraWarpRow = document.getElementById('camera-warp-row');
const cameraWarpRange = document.getElementById('camera-warp-range');
const cameraWarpOutput = document.getElementById('camera-warp-output');
const cameraFovSliderLabel = document.getElementById('camera-fov-slider-label');
const cameraFovRange = document.getElementById('camera-fov-range');
const axisGizmoCanvas = document.getElementById('axis-gizmo-canvas');
const axisGizmoCtx = axisGizmoCanvas.getContext('2d');
const workbench = document.getElementById('workbench');
const graphSurface = document.getElementById('graph-surface');
const graphTitle = document.getElementById('graph-title');
const workbenchGraph = document.getElementById('workbench-graph');
const workbenchTimeline = document.getElementById('workbench-timeline');
const workbenchClose = document.getElementById('workbench-close');
const renderModeGroup = document.getElementById('render-mode');
const undoButton = document.getElementById('undo');
const redoButton = document.getElementById('redo');
const addImageButton = document.getElementById('add-image');
const imageFileInput = document.getElementById('image-file');
const dropOverlay = document.getElementById('drop-overlay');
const viewportEl = canvas.parentElement;
const alignCountEl = document.getElementById('align-count');
const alignGrid = document.getElementById('align-grid');
const distGrid = document.getElementById('dist-grid');
const rearrangeRow = document.getElementById('rearrange-row');
const alignRelative = document.getElementById('align-relative');
const overlapApply = document.getElementById('overlap-apply');
const overlapInputs = ['x', 'y', 'z'].map((axis) => document.getElementById(`overlap-${axis}`));
const exportOpenButton = document.getElementById('export-open');
const exportBackdrop = document.getElementById('export-backdrop');
const exportSource = document.getElementById('export-source');
const exportWidth = document.getElementById('export-width');
const exportHeight = document.getElementById('export-height');
const exportFormat = document.getElementById('export-format');
const exportQualityRow = document.getElementById('export-quality-row');
const exportQuality = document.getElementById('export-quality');
const exportQualityOutput = document.getElementById('export-quality-output');
const exportBackground = document.getElementById('export-background');
const exportMeta = document.getElementById('export-meta');
const exportRunButton = document.getElementById('export-run');
const cameraFitControls = document.getElementById('camera-fit-controls');
const fitDistance = document.getElementById('fit-distance');
const fitMargin = document.getElementById('fit-margin');
const fitKeepButton = document.getElementById('fit-keep');
const fitAimButton = document.getElementById('fit-aim');
const fitHint = document.getElementById('fit-hint');
const faceCameraRow = document.getElementById('face-camera-row');
const faceAxisButtons = ['x', 'y', 'z'].map((axis) =>
  document.querySelector(`.face-buttons button[data-axis="${axis}"]`));
const faceActionButtons = ['all', 'none'].map((action) =>
  document.querySelector(`.face-buttons button[data-face-action="${action}"]`));
const faceCameraModeRow = document.getElementById('face-camera-mode-row');
const faceModeButtons = ['active', 'camera'].map((mode) =>
  document.querySelector(`.face-buttons button[data-face-mode="${mode}"]`));

const state = {
  objects: [],
  objectSeq: 0,
  selected: null, // { kind: 'object', id } | { kind: 'camera' } | null
  selectedIds: [], // object ids; state.selected is the last/primary object
  inspectorDismissed: false,
  workbenchPanel: null,
  graphEditorMounted: false,
  graphEditor: null,
  renderMode: 'editor',
  materialPreviewRaster: null,
  lastGraphPreview: null,
  materialPreviewScheduled: false,
  materialPreviewTargetId: null,
  materialGraphActive: false,
  graphTargetId: null,
  camera: {
    matrix: M4.translate(0, 0, -520),
    fov: 48,
    warp: 0.5,
    lens: 'perspective',
    resolution: [1280, 960],
    orthoHeight: 360,
  },
  view: {
    mode: 'orbit',
    target: [0, 0, 0],
    yaw: -24,
    pitch: 14,
    distance: 520,
    zoom: 1,
    lens: 'perspective',
    fov: 42,
    warp: 0.5,
    orthoHeight: 360,
  },
  sceneRadius: 120,
  cameraFitInfo: null,
  axisMarkers: [],
  // Y is up in this scene, so the horizontal floor is XZ at y=0. The XY plane
  // at z=0 is the artwork backdrop, not the floor; keep both vertical planes
  // off by default. All three remain separate switches for a future View menu.
  gridFloor: true,
  gridBackdrop: false,
  gridSide: false,
  last: null,
  lastCamera: null,
  lastRegion: null,
  raf: null,
  pendingQuality: null,
  renderMs: 0,
  pointer: { x: 0, y: 0 },
  dragging: null,
  orbit: false,
  panning: false,
  moved: 0,
  modal: null,
  syncingInspector: false,
  history: {
    undo: [],
    redo: [],
    limit: 100,
    restoring: false,
  },
};

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const rad = (deg) => (deg * Math.PI) / 180;
const deg = (value) => (value * 180) / Math.PI;
function cloneCameraState() {
  return {
    ...state.camera,
    matrix: state.camera.matrix.slice(),
    resolution: [...state.camera.resolution],
  };
}

// History stores logical scene state, not serialized documents. Object records
// keep their parsed scene/renderScene/texture references, so undoing a delete
// is cheap; only matrices and camera fields need defensive copies.
function cloneViewState() {
  return { ...state.view, target: [...state.view.target] };
}

function captureHistorySnapshot(includeView = false) {
  return {
    objects: state.objects.map((object) => ({
      ...object,
      matrix: object.matrix.slice(),
      faceCamera: { ...(object.faceCamera || { x: false, y: false, z: false, mode: 'active' }) },
    })),
    camera: cloneCameraState(),
    selected: state.selected ? { ...state.selected } : null,
    selectedIds: [...state.selectedIds],
    objectSeq: state.objectSeq,
    sceneRadius: state.sceneRadius,
    ...(includeView ? { view: cloneViewState() } : {}),
  };
}

function historySnapshotKey(snapshot) {
  const clean = (value) => Number(value.toFixed(5));
  return JSON.stringify({
    objects: snapshot.objects.map((object) => {
      const face = object.faceCamera || {};
      return [object.id, object.matrix.map(clean), object.renderPriority || 0, object.opacity ?? 1,
        face.x ? 1 : 0, face.y ? 1 : 0, face.z ? 1 : 0, face.mode || 'active'];
    }),
    camera: {
      matrix: snapshot.camera.matrix.map(clean),
      fov: snapshot.camera.fov,
      warp: snapshot.camera.warp,
      lens: snapshot.camera.lens,
      resolution: snapshot.camera.resolution,
      orthoHeight: snapshot.camera.orthoHeight,
    },
  });
}

function syncHistoryButtons() {
  if (undoButton) undoButton.disabled = state.history.undo.length === 0;
  if (redoButton) redoButton.disabled = state.history.redo.length === 0;
}

function pushHistory(before) {
  if (!before || state.history.restoring) return;
  const after = captureHistorySnapshot();
  if (historySnapshotKey(before) === historySnapshotKey(after)) return;
  state.history.undo.push(before);
  if (state.history.undo.length > state.history.limit) state.history.undo.shift();
  state.history.redo.length = 0;
  syncHistoryButtons();
}

function restoreHistorySnapshot(snapshot) {
  cancelViewSnap();
  state.history.restoring = true;
  state.objects = snapshot.objects.map((object) => ({
    ...object,
    matrix: object.matrix.slice(),
    faceCamera: { ...(object.faceCamera || { x: false, y: false, z: false, mode: 'active' }) },
  }));
  state.camera = cloneCameraStateFrom(snapshot.camera);
  state.objectSeq = snapshot.objectSeq;
  state.sceneRadius = snapshot.sceneRadius;
  if (snapshot.view) state.view = { ...snapshot.view, target: [...snapshot.view.target] };
  const selected = snapshot.selected;
  const selectedIds = (snapshot.selectedIds || (selected?.kind === 'object' ? [selected.id] : []))
    .filter((id) => state.objects.some((object) => object.id === id));
  state.selectedIds = selectedIds;
  if (selected?.kind === 'camera') {
    state.selected = { kind: 'camera' };
  } else if (selected && selected.kind === 'object' && selectedIds.includes(selected.id)) {
    state.selected = { ...selected };
  } else if (selectedIds.length) {
    state.selected = { kind: 'object', id: selectedIds[selectedIds.length - 1] };
  } else {
    state.selected = null;
  }
  syncToolbar();
  syncLensControls();
  updateObjectList();
  updateSceneMeta();
  updateInspector();
  state.history.restoring = false;
  syncHistoryButtons();
  requestFullRender();
}

function cloneCameraStateFrom(camera) {
  return {
    ...camera,
    matrix: camera.matrix.slice(),
    resolution: [...camera.resolution],
  };
}

function undoHistory() {
  if (state.modal || state.history.undo.length === 0) return;
  const current = captureHistorySnapshot(true);
  const previous = state.history.undo.pop();
  state.history.redo.push(current);
  restoreHistorySnapshot(previous);
}

function redoHistory() {
  if (state.modal || state.history.redo.length === 0) return;
  const current = captureHistorySnapshot(true);
  const next = state.history.redo.pop();
  state.history.undo.push(current);
  restoreHistorySnapshot(next);
}


for (const doc of DOCUMENTS) {
  const option = document.createElement('option');
  option.value = doc.path;
  option.textContent = doc.label;
  sourceSelect.appendChild(option);
}
const primitiveGroup = document.createElement('optgroup');
primitiveGroup.label = 'Primitives';
const planeOption = document.createElement('option');
planeOption.value = 'primitive:plane';
planeOption.textContent = 'Plane';
primitiveGroup.appendChild(planeOption);
const cubeOption = document.createElement('option');
cubeOption.value = 'primitive:cube';
cubeOption.textContent = 'Cube';
primitiveGroup.appendChild(cubeOption);
sourceSelect.appendChild(primitiveGroup);

// --- small vector / matrix helpers -----------------------------------------

function normalize3(v) {
  const len = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / len, v[1] / len, v[2] / len];
}

function dot3(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function axisVector(axis) {
  return axis === 'x' ? [1, 0, 0] : axis === 'y' ? [0, 1, 0] : [0, 0, 1];
}

/** Rodrigues rotation about an arbitrary world axis, as a column-major 4x4. */
function axisAngle(axis, degrees) {
  const [x, y, z] = normalize3(axis);
  const angle = rad(degrees);
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const t = 1 - c;
  return [
    t * x * x + c, t * x * y + s * z, t * x * z - s * y, 0,
    t * x * y - s * z, t * y * y + c, t * y * z + s * x, 0,
    t * x * z + s * y, t * y * z - s * x, t * z * z + c, 0,
    0, 0, 0, 1,
  ];
}

function positionOf(matrix) {
  return [matrix[12], matrix[13], matrix[14]];
}

/** Decompose T * Rz * Ry * Rx * S into position / Euler degrees / scale. */
function decompose(matrix) {
  const sx = Math.hypot(matrix[0], matrix[1], matrix[2]) || 1e-9;
  const sy = Math.hypot(matrix[4], matrix[5], matrix[6]) || 1e-9;
  const sz = Math.hypot(matrix[8], matrix[9], matrix[10]) || 1e-9;
  const r00 = matrix[0] / sx;
  const r10 = matrix[1] / sx;
  const r20 = matrix[2] / sx;
  const r01 = matrix[4] / sy;
  const r11 = matrix[5] / sy;
  const r21 = matrix[6] / sy;
  const r02 = matrix[8] / sz;
  const r12 = matrix[9] / sz;
  const r22 = matrix[10] / sz;
  const ry = Math.asin(clamp(-r20, -1, 1));
  let rx;
  let rz;
  if (Math.abs(r20) < 0.9999) {
    rx = Math.atan2(r21, r22);
    rz = Math.atan2(r10, r00);
  } else {
    rx = Math.atan2(-r12, r11);
    rz = 0;
  }
  return {
    position: [matrix[12], matrix[13], matrix[14]],
    rotation: [deg(rx), deg(ry), deg(rz)],
    scale: [sx, sy, sz],
  };
}

function composeMatrix(position, rotation, scale) {
  const r = M4.multiply(
    M4.rotateZ(rotation[2]),
    M4.multiply(M4.rotateY(rotation[1]), M4.rotateX(rotation[0])),
  );
  return M4.multiply(
    M4.multiply(M4.translate(position[0], position[1], position[2]), r),
    M4.scale(scale[0], scale[1], scale[2]),
  );
}

// --- objects ---------------------------------------------------------------

const trackingViewCache = new WeakMap();

function cameraViewFromMatrix(matrix) {
  return {
    matrix,
    eye: positionOf(matrix),
    up: normalize3([matrix[4], matrix[5], matrix[6]]),
  };
}

function trackingView(face, camera) {
  if (!face || !(face.x || face.y || face.z)) return null;
  if (face.mode === 'camera') return cameraViewFromMatrix(state.camera.matrix);
  if (!camera?.view) return null;
  if (trackingViewCache.has(camera)) return trackingViewCache.get(camera);
  const world = M4.invert(camera.view);
  if (!world) return null;
  const view = cameraViewFromMatrix(world);
  trackingViewCache.set(camera, view);
  return view;
}

function cameraRoll(matrix) {
  const forward = normalize3([matrix[8], matrix[9], matrix[10]]);
  const actualUp = normalize3([matrix[4], matrix[5], matrix[6]]);
  const dotUp = forward[1];
  let up = [-forward[0] * dotUp, 1 - forward[1] * dotUp, -forward[2] * dotUp];
  if (Math.hypot(...up) < 1e-6) up = actualUp;
  up = normalize3(up);
  const desiredRight = normalize3([
    up[1] * forward[2] - up[2] * forward[1],
    up[2] * forward[0] - up[0] * forward[2],
    up[0] * forward[1] - up[1] * forward[0],
  ]);
  return -deg(Math.atan2(
    actualUp[0] * desiredRight[0] + actualUp[1] * desiredRight[1] + actualUp[2] * desiredRight[2],
    actualUp[0] * up[0] + actualUp[1] * up[1] + actualUp[2] * up[2],
  ));
}

function objectDisplayMatrix(object, camera = null) {
  const face = object.faceCamera;
  const tracking = trackingView(face, camera);
  if (!tracking) return object.matrix;
  const base = decompose(object.matrix);
  const toCamera = [
    tracking.eye[0] - base.position[0],
    tracking.eye[1] - base.position[1],
    tracking.eye[2] - base.position[2],
  ];
  const distance = Math.hypot(...toCamera);
  if (distance < 1e-6) return object.matrix;
  const direction = toCamera.map((value) => value / distance);

  let rotation;
  if (face.x && face.y && face.z) {
    // Aim the object's front (-Z) at the camera, using the camera's up as the
    // roll reference. This is a true point-at billboard, so translating the
    // camera changes the orientation as well as rotating it.
    let up = tracking.up;
    if (Math.abs(direction[0] * up[0] + direction[1] * up[1] + direction[2] * up[2]) > 0.999) {
      up = [0, 0, 1];
    }
    const target = M4.invert(M4.lookAt(tracking.eye, base.position, up));
    if (!target) return object.matrix;
    rotation = target.slice();
    rotation[12] = 0;
    rotation[13] = 0;
    rotation[14] = 0;
  } else {
    const yaw = deg(Math.atan2(-direction[0], -direction[2]));
    const pitch = deg(Math.asin(clamp(direction[1], -1, 1)));
    const roll = cameraRoll(tracking.matrix);
    rotation = composeMatrix([0, 0, 0], [
      face.x ? pitch : base.rotation[0],
      face.y ? yaw : base.rotation[1],
      face.z ? roll : base.rotation[2],
    ], [1, 1, 1]);
  }
  return M4.multiply(
    M4.multiply(M4.translate(base.position[0], base.position[1], base.position[2]), rotation),
    M4.scale(base.scale[0], base.scale[1], base.scale[2]),
  );
}

function objectRoot(object, camera = null) {
  return M4.multiply(objectDisplayMatrix(object, camera), artworkPlacement(object.doc));
}

function objectCorners(object, camera = null) {
  if (object.kind === 'cube') {
    const root = objectDisplayMatrix(object, camera);
    return [
      [-50, -50, -50], [50, -50, -50], [50, 50, -50], [-50, 50, -50],
      [-50, -50, 50], [50, -50, 50], [50, 50, 50], [-50, 50, 50],
    ].map(([x, y, z]) => M4.transformPoint(root, x, y, z));
  }
  const root = objectRoot(object, camera);
  const [uw, uh] = object.size;
  return [[0, 0], [uw, 0], [uw, uh], [0, uh]]
    .map(([x, y]) => M4.transformPoint(root, x, y));
}

function cubeFaceRoot(object, face, camera) {
  return M4.multiply(
    M4.multiply(objectDisplayMatrix(object, camera), face.matrix),
    artworkPlacement(face.doc),
  );
}

function objectCenter(object) {
  return positionOf(object.matrix);
}

function objectWorldBounds(object) {
  const corners = objectCorners(object);
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const point of corners) {
    for (let axis = 0; axis < 3; axis++) {
      min[axis] = Math.min(min[axis], point[axis]);
      max[axis] = Math.max(max[axis], point[axis]);
    }
  }
  return {
    min,
    max,
    center: [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2],
    size: [max[0] - min[0], max[1] - min[1], max[2] - min[2]],
  };
}

function objectsWorldBounds(objects) {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const object of objects) {
    const bounds = objectWorldBounds(object);
    for (let axis = 0; axis < 3; axis++) {
      min[axis] = Math.min(min[axis], bounds.min[axis]);
      max[axis] = Math.max(max[axis], bounds.max[axis]);
    }
  }
  return {
    min,
    max,
    center: [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2],
    size: [max[0] - min[0], max[1] - min[1], max[2] - min[2]],
  };
}

function uniqueName(label) {
  const names = new Set(state.objects.map((object) => object.name));
  if (!names.has(label)) return label;
  let index = 2;
  while (names.has(`${label} ${index}`)) index++;
  return `${label} ${index}`;
}

function selectedObject() {
  if (!state.selected || state.selected.kind !== 'object') return null;
  return state.objects.find((object) => object.id === state.selected.id) || null;
}

function selectedObjects() {
  return state.selectedIds
    .map((id) => state.objects.find((object) => object.id === id))
    .filter(Boolean);
}

const cameraSelected = () => state.selected && state.selected.kind === 'camera';


// --- alignment -------------------------------------------------------------

const AXIS_INDEX = { x: 0, y: 1, z: 2 };
const AXIS_LABEL = { x: 'X', y: 'Y', z: 'Z' };
const ALIGN_MODES = [
  { mode: 'min', label: 'Align start' },
  { mode: 'center', label: 'Align center' },
  { mode: 'max', label: 'Align end' },
];
const ALIGN_TITLES = {
  x: { min: 'Align left', center: 'Center X', max: 'Align right' },
  y: { min: 'Align bottom', center: 'Center Y', max: 'Align top' },
  z: { min: 'Align back', center: 'Center Z', max: 'Align front' },
};
const ALIGN_AXIS_COLOR = { x: '#ff6464', y: '#6ee27a', z: '#6aa8ff' };
const ANCHOR_TITLES = {
  x: {
    'min-to-max': 'Align left edges to right edge of anchor',
    'max-to-min': 'Align right edges to left edge of anchor',
  },
  y: {
    'min-to-max': 'Align bottom edges to top edge of anchor',
    'max-to-min': 'Align top edges to bottom edge of anchor',
  },
  z: {
    'min-to-max': 'Align back edges to front edge of anchor',
    'max-to-min': 'Align front edges to back edge of anchor',
  },
};

function alignIcon(axis, mode) {
  const line = `<line x1="${axis === 'x' ? ({ min: 4, center: 12, max: 20 })[mode] : 2}" y1="${axis === 'y' ? ({ min: 4, center: 9, max: 14 })[mode] : 2}" x2="${axis === 'x' ? ({ min: 4, center: 12, max: 20 })[mode] : 22}" y2="${axis === 'y' ? ({ min: 4, center: 9, max: 14 })[mode] : 16}" stroke="${ALIGN_AXIS_COLOR[axis]}" stroke-width="1.2" opacity=".8"/>`;
  const bars = (positions) => positions.map(([x, y, w, h]) =>
    `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="1.5" fill="#c5c9d2"/>`).join('');
  if (axis === 'x') {
    const barsFor = {
      min: [[6, 4, 12, 3], [6, 11, 8, 3]],
      center: [[6, 4, 12, 3], [8, 11, 8, 3]],
      max: [[6, 4, 12, 3], [10, 11, 8, 3]],
    }[mode];
    return `<svg viewBox="0 0 24 18">${line}${bars(barsFor)}</svg>`;
  }
  if (axis === 'y') {
    const ly = { min: 4, center: 9, max: 14 }[mode];
    const barsFor = mode === 'min'
      ? [[5, ly + 2, 3, 12], [13, ly + 2, 3, 8]]
      : mode === 'center'
        ? [[5, ly - 6, 3, 12], [13, ly - 4, 3, 8]]
        : [[5, ly - 14, 3, 12], [13, ly - 10, 3, 8]];
    return `<svg viewBox="0 0 24 18">${line}${bars(barsFor)}</svg>`;
  }
  const barsFor = mode === 'min'
    ? [[5, 3, 12, 3], [5, 11, 8, 3]]
    : mode === 'center'
      ? [[6, 3, 12, 3], [8, 11, 8, 3]]
      : [[7, 3, 12, 3], [11, 11, 8, 3]];
  return `<svg viewBox="0 0 24 18">${line}<g transform="rotate(-26 12 9)">${bars(barsFor)}</g></svg>`;
}

function distributeIcon(mode) {
  const rects = mode === 'center'
    ? [[3, 4, 3, 10], [10.5, 4, 3, 10], [18, 4, 3, 10]]
    : [[1.5, 4, 3, 10], [10.5, 4, 3, 10], [19.5, 4, 3, 10]];
  const marks = mode === 'center'
    ? '<circle cx="4.5" cy="9" r="1" fill="#e9e9ec"/><circle cx="12" cy="9" r="1" fill="#e9e9ec"/><circle cx="19.5" cy="9" r="1" fill="#e9e9ec"/>'
    : '<path d="M6 9h4M14 9h4" stroke="#8b8d96" stroke-width="1.2" stroke-linecap="round"/>';
  return `<svg viewBox="0 0 24 18">${rects.map(([x, y, w, h]) =>
    `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="1.5" fill="#c5c9d2"/>`).join('')}${marks}</svg>`;
}

function rearrangeIcon(mode) {
  const up = '<path d="M12 2l4 4h-8z" fill="#c5c9d2"/>';
  const up2 = '<path d="M12 1l4 4h-8z" fill="#c5c9d2"/><path d="M12 6l4 4h-8z" fill="#c5c9d2"/>';
  const down = '<path d="M12 16l4-4h-8z" fill="#c5c9d2"/>';
  const down2 = '<path d="M12 17l4-4h-8z" fill="#c5c9d2"/><path d="M12 12l4-4h-8z" fill="#c5c9d2"/>';
  const box = '<rect x="7" y="10" width="10" height="5" rx="1" fill="none" stroke="#8b8d96"/>';
  if (mode === 'front') return `<svg viewBox="0 0 24 18">${up2}${box}</svg>`;
  if (mode === 'forward') return `<svg viewBox="0 0 24 18">${up}${box}</svg>`;
  if (mode === 'backward') return `<svg viewBox="0 0 24 18">${box}${down}</svg>`;
  return `<svg viewBox="0 0 24 18">${box}${down2}</svg>`;
}

function alignAnchorIcon(axis, mode) {
  const color = ALIGN_AXIS_COLOR[axis];
  const minToMax = mode === 'min-to-max';
  if (axis === 'x') {
    const lineX = minToMax ? 8 : 16;
    const bars = minToMax
      ? [[10, 4, 12, 3], [10, 11, 8, 3]]
      : [[2, 4, 12, 3], [6, 11, 8, 3]];
    const anchorX = minToMax ? 1.5 : 18.5;
    return `<svg viewBox="0 0 24 18"><line x1="${lineX}" y1="2" x2="${lineX}" y2="16" stroke="${color}" stroke-width="1.2" opacity=".8"/>${bars.map(([x, y, w, h]) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="1.5" fill="#c5c9d2"/>`).join('')}<rect x="${anchorX}" y="2" width="4" height="5" rx="1" fill="#5f626b"/></svg>`;
  }
  if (axis === 'y') {
    const lineY = minToMax ? 9 : 8;
    const bars = minToMax
      ? [[5, 11, 3, 6], [13, 11, 3, 5]]
      : [[5, 2, 3, 6], [13, 2, 3, 5]];
    const anchorY = minToMax ? 1 : 13;
    return `<svg viewBox="0 0 24 18"><line x1="2" y1="${lineY}" x2="22" y2="${lineY}" stroke="${color}" stroke-width="1.2" opacity=".8"/>${bars.map(([x, y, w, h]) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="1.5" fill="#c5c9d2"/>`).join('')}<rect x="2" y="${anchorY}" width="5" height="4" rx="1" fill="#5f626b"/></svg>`;
  }
  const bars = minToMax
    ? [[8, 3, 12, 3], [10, 11, 8, 3]]
    : [[4, 3, 12, 3], [6, 11, 8, 3]];
  const anchorX = minToMax ? 1.5 : 18.5;
  return `<svg viewBox="0 0 24 18"><line x1="3" y1="15" x2="21" y2="3" stroke="${color}" stroke-width="1.2" opacity=".8"/><g transform="rotate(-26 12 9)">${bars.map(([x, y, w, h]) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="1.5" fill="#c5c9d2"/>`).join('')}</g><rect x="${anchorX}" y="1.5" width="4" height="4" rx="1" fill="#5f626b"/></svg>`;
}

function alignButton(axis, mode, icon, title) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'icon';
  button.dataset.align = `${axis}-${mode}`;
  button.title = `${title} (${AXIS_LABEL[axis]})`;
  button.setAttribute('aria-label', button.title);
  button.innerHTML = icon;
  button.addEventListener('click', () => alignSelected(mode, axis));
  return button;
}

function alignAnchorButton(axis, mode) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'icon';
  button.dataset.alignAnchor = `${axis}-${mode}`;
  button.title = `${ANCHOR_TITLES[axis][mode]} (last selected)`;
  button.setAttribute('aria-label', button.title);
  button.innerHTML = alignAnchorIcon(axis, mode);
  button.addEventListener('click', () => alignSelectedToAnchor(axis, mode));
  return button;
}

function buildAlignControls() {
  if (!alignGrid) return;
  alignGrid.innerHTML = '';
  for (const axis of ['x', 'y', 'z']) {
    const row = document.createElement('div');
    row.className = 'align-row';
    const label = document.createElement('span');
    label.className = `axis-${axis}`;
    label.textContent = AXIS_LABEL[axis];
    row.appendChild(label);
    row.appendChild(alignAnchorButton(axis, 'max-to-min'));
    for (const { mode } of ALIGN_MODES) {
      row.appendChild(alignButton(axis, mode, alignIcon(axis, mode), ALIGN_TITLES[axis][mode]));
    }
    row.appendChild(alignAnchorButton(axis, 'min-to-max'));
    alignGrid.appendChild(row);
  }

  distGrid.innerHTML = '';
  for (const { mode, title } of [{ mode: 'center', title: 'Centers' }, { mode: 'gap', title: 'Spacing' }]) {
    const row = document.createElement('div');
    row.className = 'dist-row';
    const label = document.createElement('span');
    label.textContent = title;
    row.appendChild(label);
    for (const axis of ['x', 'y', 'z']) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'icon';
      button.dataset.distribute = `${axis}-${mode}`;
      button.title = `${title} along ${AXIS_LABEL[axis]}`;
      button.setAttribute('aria-label', button.title);
      button.innerHTML = `${distributeIcon(mode)}<b class="axis-${axis}">${AXIS_LABEL[axis]}</b>`;
      button.addEventListener('click', () => distributeSelected(axis, mode));
      row.appendChild(button);
    }
    distGrid.appendChild(row);
  }

  rearrangeRow.innerHTML = '';
  for (const { mode, title, icon } of [
    { mode: 'front', title: 'Bring to front', icon: rearrangeIcon('front') },
    { mode: 'forward', title: 'Bring forward', icon: rearrangeIcon('forward') },
    { mode: 'backward', title: 'Send backward', icon: rearrangeIcon('backward') },
    { mode: 'back', title: 'Send to back', icon: rearrangeIcon('back') },
  ]) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'icon';
    button.dataset.rearrange = mode;
    button.title = title;
    button.setAttribute('aria-label', title);
    button.innerHTML = icon;
    button.addEventListener('click', () => rearrangeSelected(mode));
    rearrangeRow.appendChild(button);
  }

  alignRelative.addEventListener('change', updateAlignPanel);
  overlapApply.addEventListener('click', removeOverlaps);
  updateAlignPanel();
}

function updateAlignPanel() {
  if (!alignGrid) return;
  const count = selectedObjects().length;
  if (alignCountEl) alignCountEl.textContent = count ? `${count} selected` : '';
  const relative = alignRelative.value;
  const alignDisabled = count === 0 || (count === 1 && relative !== 'origin');
  alignGrid.querySelectorAll('button[data-align]').forEach((button) => {
    button.disabled = alignDisabled;
  });
  const edgeDisabled = count === 0 || (count < 2 && relative !== 'origin');
  alignGrid.querySelectorAll('button[data-align-anchor]').forEach((button) => {
    button.disabled = edgeDisabled;
  });
  distGrid.querySelectorAll('button[data-distribute]').forEach((button) => {
    button.disabled = count < 3;
  });
  rearrangeRow.querySelectorAll('button[data-rearrange]').forEach((button) => {
    button.disabled = count === 0;
  });
  overlapApply.disabled = count < 2;
  overlapInputs.forEach((input) => { input.disabled = count < 2; });
}

function translateObjectAxis(object, axis, amount) {
  if (!Number.isFinite(amount) || Math.abs(amount) < 1e-9) return;
  const delta = [0, 0, 0];
  delta[AXIS_INDEX[axis]] = amount;
  object.matrix = M4.multiply(M4.translate(delta[0], delta[1], delta[2]), object.matrix);
}

function finishAlignment(historyBefore) {
  pushHistory(historyBefore);
  updateInspector();
  updateAlignPanel();
  requestRender(1);
}

function alignSelected(mode, axis) {
  const objects = selectedObjects();
  if (!objects.length) return;
  const index = AXIS_INDEX[axis];
  const relative = alignRelative.value;
  const primary = selectedObject();
  const targetBounds = relative === 'selection'
    ? objectsWorldBounds(objects)
    : relative === 'last' && primary ? objectWorldBounds(primary) : null;
  const targetValue = relative === 'origin'
    ? 0
    : mode === 'min' ? targetBounds.min[index]
      : mode === 'max' ? targetBounds.max[index] : targetBounds.center[index];
  const historyBefore = captureHistorySnapshot();
  for (const object of objects) {
    if (relative === 'last' && object === primary) continue;
    const bounds = objectWorldBounds(object);
    const value = mode === 'min' ? bounds.min[index]
      : mode === 'max' ? bounds.max[index] : bounds.center[index];
    translateObjectAxis(object, axis, targetValue - value);
  }
  finishAlignment(historyBefore);
}

function alignSelectedToAnchor(axis, mode) {
  const objects = selectedObjects();
  if (!objects.length) return;
  const relative = alignRelative.value;
  const anchor = selectedObject() || objects[objects.length - 1];
  if (objects.length < 2 && relative !== 'origin') return;
  const index = AXIS_INDEX[axis];
  const targetBounds = relative === 'origin'
    ? { min: [0, 0, 0], max: [0, 0, 0] }
    : objectWorldBounds(anchor);
  const historyBefore = captureHistorySnapshot();
  for (const object of objects) {
    if (relative !== 'origin' && object === anchor) continue;
    const bounds = objectWorldBounds(object);
    if (mode === 'min-to-max') {
      translateObjectAxis(object, axis, targetBounds.max[index] - bounds.min[index]);
    } else {
      translateObjectAxis(object, axis, targetBounds.min[index] - bounds.max[index]);
    }
  }
  finishAlignment(historyBefore);
}

function distributeSelected(axis, mode) {
  const objects = selectedObjects();
  if (objects.length < 3) return;
  const index = AXIS_INDEX[axis];
  const historyBefore = captureHistorySnapshot();
  const entries = objects.map((object) => ({ object, bounds: objectWorldBounds(object) }));
  entries.sort((a, b) => mode === 'center'
    ? a.bounds.center[index] - b.bounds.center[index]
    : a.bounds.min[index] - b.bounds.min[index]);
  if (mode === 'center') {
    const first = entries[0].bounds.center[index];
    const last = entries[entries.length - 1].bounds.center[index];
    const step = (last - first) / (entries.length - 1);
    for (let i = 1; i < entries.length - 1; i++) {
      translateObjectAxis(entries[i].object, axis, first + step * i - entries[i].bounds.center[index]);
    }
  } else {
    const first = entries[0].bounds.min[index];
    const last = entries[entries.length - 1].bounds.max[index];
    const widths = entries.reduce((sum, entry) => sum + entry.bounds.size[index], 0);
    const gap = (last - first - widths) / (entries.length - 1);
    let cursor = first;
    for (let i = 0; i < entries.length; i++) {
      const object = entries[i].object;
      if (i > 0) {
        const bounds = objectWorldBounds(object);
        translateObjectAxis(object, axis, cursor + gap - bounds.min[index]);
      }
      cursor = objectWorldBounds(object).max[index];
    }
  }
  finishAlignment(historyBefore);
}

function rearrangeSelected(mode) {
  const objects = selectedObjects();
  if (!objects.length) return;
  const historyBefore = captureHistorySnapshot();
  const allPriorities = state.objects.map((object) => Number(object.renderPriority) || 0);
  const sorted = [...objects].sort((a, b) => (Number(a.renderPriority) || 0) - (Number(b.renderPriority) || 0));
  if (mode === 'front') {
    const base = Math.max(0, ...allPriorities) + 1;
    sorted.forEach((object, index) => { object.renderPriority = base + index; });
  } else if (mode === 'back') {
    const base = Math.min(0, ...allPriorities) - sorted.length;
    sorted.forEach((object, index) => { object.renderPriority = base + index; });
  } else {
    const delta = mode === 'forward' ? 1 : -1;
    for (const object of objects) object.renderPriority = (Number(object.renderPriority) || 0) + delta;
  }
  finishAlignment(historyBefore);
}

function removeOverlaps() {
  const objects = selectedObjects();
  if (objects.length < 2) return;
  const historyBefore = captureHistorySnapshot();
  const gaps = overlapInputs.map((input) => Number(input.value) || 0);
  for (const axis of ['x', 'y', 'z']) {
    const index = AXIS_INDEX[axis];
    const gap = gaps[index];
    const entries = objects
      .map((object) => ({ object, bounds: objectWorldBounds(object) }))
      .sort((a, b) => a.bounds.min[index] - b.bounds.min[index]);
    let cursor = null;
    for (const entry of entries) {
      if (cursor != null) {
        const bounds = objectWorldBounds(entry.object);
        const targetMin = cursor + gap;
        if (bounds.min[index] < targetMin - 1e-9) {
          translateObjectAxis(entry.object, axis, targetMin - bounds.min[index]);
        }
      }
      cursor = objectWorldBounds(entry.object).max[index];
    }
  }
  finishAlignment(historyBefore);
}

function hasUnsupported3dEffects(node) {
  if (!node) return false;
  if (node.clipRef || node.maskRef || node.filterRef) return true;
  for (const child of node.children || []) {
    if (hasUnsupported3dEffects(child)) return true;
  }
  return false;
}

/**
 * Bake a document through the 2D pipeline and wrap the result as an image
 * scene on the object's plane.
 *
 * 3D compilation currently drops clip, mask and filter layers. The 2D renderer
 * executes them, so for documents that use them we rasterise once at a fixed
 * texture size and then project that texture. It keeps Skulltula's filters and
 * clips intact at the cost of fixed raster resolution; simple vector objects
 * still go through the sharp 3D path.
 */
function bakeObjectScene(doc) {
  const target = 1280;
  const scale = target / Math.max(doc.width, doc.height, 1);
  const texW = Math.max(1, Math.round(doc.width * scale));
  const texH = Math.max(1, Math.round(doc.height * scale));
  const flat = buildScene(doc, { viewMatrix: [scale, 0, 0, scale, 0, 0] });
  const flatResult = renderFrame(flat, {
    width: texW,
    height: texH,
    background: null,
  });
  const raster = {
    width: texW,
    height: texH,
    data: flatResult.image.data,
  };
  const [uw, uh] = userSpaceOf(doc);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${uw}" height="${uh}" ` +
    `viewBox="0 0 ${uw} ${uh}"><image x="0" y="0" width="${uw}" height="${uh}" ` +
    `preserveAspectRatio="none" href="baked"/></svg>`;
  const imageScene = buildScene(parseSvg(svg), {
    viewMatrix: [1, 0, 0, 1, 0, 0],
    space: 'user',
    decodeImage: () => raster,
  });
  return { scene: imageScene, raster };
}

const IMAGE_DISPLAY_MAX = 720;
const IMAGE_RASTER_MAX = 4096;

function isSvgFile(file) {
  return file.type === 'image/svg+xml' || /\.svg$/i.test(file.name);
}

function isImageFile(file) {
  return (file.type && file.type.startsWith('image/')) ||
    /\.(png|jpe?g|webp|gif|bmp|avif|ico|tiff?)$/i.test(file.name);
}

function imageFileName(file) {
  return (file.name || 'Image').replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim() || 'Image';
}

function imagePlacement(width) {
  if (!state.objects.length) return [0, 0, 0];
  const { center, radius } = sceneBounds();
  const gap = Math.max(32, width * 0.12);
  return [center[0] + radius + gap + width / 2, center[1], center[2]];
}

function setupFirstObjectCamera(size) {
  fitScene();
  const center = state.view.target;
  const objectSize = Array.isArray(size) ? Math.max(size[0], size[1]) : size;
  const radius = Math.max(state.sceneRadius, objectSize * 0.5);
  const yaw = rad(state.view.yaw);
  const pitch = rad(state.view.pitch);
  const direction = [
    Math.sin(yaw) * Math.cos(pitch),
    Math.sin(pitch),
    -Math.cos(yaw) * Math.cos(pitch),
  ];
  const eye = [
    center[0] + direction[0] * radius * 3.3,
    center[1] + direction[1] * radius * 3.3,
    center[2] + direction[2] * radius * 3.3,
  ];
  state.camera.matrix = M4.invert(M4.lookAt(eye, center, [0, 1, 0]));
  state.camera.orthoHeight = radius * 2.2;
}

function insertNewObject(object, { historyBefore = null, fit = true, select = true } = {}) {
  state.objects.push(object);
  if (state.objects.length === 1) {
    setupFirstObjectCamera(object.size);
  } else if (fit) {
    fitScene();
  }
  if (select) selectObject(object.id);
  updateObjectList();
  updateSceneMeta();
  if (historyBefore) pushHistory(historyBefore);
  if (select) requestRender(1);
  return object;
}

async function decodeRasterFile(file) {
  let source = null;
  if (typeof createImageBitmap === 'function') {
    try {
      source = await createImageBitmap(file);
    } catch {
      source = null;
    }
  }
  let objectUrl = null;
  if (!source) {
    objectUrl = URL.createObjectURL(file);
    source = await new Promise((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error(`could not decode ${file.name}`));
      image.src = objectUrl;
    });
  }
  const sourceWidth = source.width || source.naturalWidth;
  const sourceHeight = source.height || source.naturalHeight;
  if (!(sourceWidth > 0) || !(sourceHeight > 0)) throw new Error(`empty image ${file.name}`);
  const scale = Math.min(1, IMAGE_RASTER_MAX / Math.max(sourceWidth, sourceHeight));
  const width = Math.max(1, Math.round(sourceWidth * scale));
  const height = Math.max(1, Math.round(sourceHeight * scale));
  const surface = document.createElement('canvas');
  surface.width = width;
  surface.height = height;
  const context = surface.getContext('2d', { willReadFrequently: true });
  context.drawImage(source, 0, 0, width, height);
  if (typeof source.close === 'function') source.close();
  if (objectUrl) URL.revokeObjectURL(objectUrl);
  const imageData = context.getImageData(0, 0, width, height);
  return { width, height, data: imageData.data };
}

async function createRasterObject(file) {
  const raster = await decodeRasterFile(file);
  const longest = Math.max(raster.width, raster.height) || 1;
  const displayScale = longest > IMAGE_DISPLAY_MAX ? IMAGE_DISPLAY_MAX / longest : 1;
  const width = Math.max(1, raster.width * displayScale);
  const height = Math.max(1, raster.height * displayScale);
  const id = `object${++state.objectSeq}`;
  const href = `drop-raster-${id}`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><image href="${href}" x="0" y="0" width="${width}" height="${height}" preserveAspectRatio="none"/></svg>`;
  const doc = parseSvg(svg);
  const scene = buildScene(doc, {
    viewMatrix: [1, 0, 0, 1, 0, 0],
    space: 'user',
    decodeImage: (key) => (key === href ? raster : null),
  });
  const [uw, uh] = userSpaceOf(doc);
  const position = imagePlacement(uw);
  return {
    id,
    name: uniqueName(imageFileName(file)),
    path: `image/${file.name}`,
    doc,
    scene,
    renderScene: scene,
    baked: false,
    texture: null,
    size: [uw, uh],
    matrix: M4.translate(position[0], position[1], position[2]),
    renderPriority: 0,
    opacity: 1,
    faceCamera: { x: false, y: false, z: false, mode: 'active' },
    kind: 'raster',
    kindLabel: 'IMG',
    fileName: file.name,
    mime: file.type || null,
  };
}

async function createSvgFileObject(file) {
  const source = await file.text();
  const doc = parseSvg(source);
  const scene = buildScene(doc, { viewMatrix: [1, 0, 0, 1, 0, 0], space: 'user' });
  const [uw, uh] = userSpaceOf(doc);
  let baked = null;
  if (hasUnsupported3dEffects(scene)) {
    try {
      baked = bakeObjectScene(doc);
    } catch (error) {
      console.error('bake failed; falling back to the vector 3D path', error);
    }
  }
  const position = imagePlacement(uw);
  return {
    id: `object${++state.objectSeq}`,
    name: uniqueName(imageFileName(file)),
    path: file.name,
    doc,
    scene,
    renderScene: baked ? baked.scene : scene,
    baked: Boolean(baked),
    texture: baked ? baked.raster : null,
    size: [uw, uh],
    matrix: M4.translate(position[0], position[1], position[2]),
    renderPriority: 0,
    opacity: 1,
    faceCamera: { x: false, y: false, z: false, mode: 'active' },
    kind: 'svg',
    kindLabel: 'SVG',
    fileName: file.name,
    mime: file.type || null,
  };
}

async function addImageFiles(fileList) {
  const files = [...fileList];
  if (!files.length) return;
  const historyBefore = captureHistorySnapshot(true);
  const added = [];
  for (const file of files) {
    try {
      if (!isImageFile(file) && !isSvgFile(file)) {
        badgeEl.textContent = `unsupported file: ${file.name}`;
        continue;
      }
      const object = isSvgFile(file)
        ? await createSvgFileObject(file)
        : await createRasterObject(file);
      insertNewObject(object, { fit: false, select: false });
      added.push(object);
    } catch (error) {
      badgeEl.textContent = `image failed: ${file.name}`;
      console.error(error);
    }
  }
  if (!added.length) return;
  fitScene();
  if (state.view.mode === 'camera') frameCamera();
  selectObject(added[added.length - 1].id);
  updateObjectList();
  updateSceneMeta();
  pushHistory(historyBefore);
  requestRender(1);
}

function hasFileDrag(event) {
  const transfer = event.dataTransfer;
  if (!transfer) return false;
  return [...transfer.types].includes('Files');
}

let dragDepth = 0;
viewportEl.addEventListener('dragenter', (event) => {
  if (!hasFileDrag(event)) return;
  event.preventDefault();
  dragDepth += 1;
  dropOverlay.hidden = false;
});
viewportEl.addEventListener('dragover', (event) => {
  if (!hasFileDrag(event)) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = 'copy';
});
viewportEl.addEventListener('dragleave', (event) => {
  if (!hasFileDrag(event)) return;
  dragDepth = Math.max(0, dragDepth - 1);
  if (!dragDepth) dropOverlay.hidden = true;
});
viewportEl.addEventListener('drop', async (event) => {
  if (!hasFileDrag(event)) return;
  event.preventDefault();
  dragDepth = 0;
  dropOverlay.hidden = true;
  await addImageFiles(event.dataTransfer.files);
});
window.addEventListener('dragend', () => {
  dragDepth = 0;
  dropOverlay.hidden = true;
});

addImageButton.addEventListener('click', () => imageFileInput.click());
imageFileInput.addEventListener('change', async () => {
  const files = [...imageFileInput.files];
  imageFileInput.value = '';
  await addImageFiles(files);
});

function addPlanePrimitive() {
  const historyBefore = captureHistorySnapshot(true);
  const source = '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" viewBox="0 0 100 100"><rect width="100" height="100" fill="#7894b8"/></svg>';
  const doc = parseSvg(source);
  const scene = buildScene(doc, { viewMatrix: [1, 0, 0, 1, 0, 0], space: 'user' });
  const [uw, uh] = userSpaceOf(doc);
  const position = imagePlacement(uw);
  const object = {
    id: `object${++state.objectSeq}`,
    name: uniqueName('Plane'),
    path: 'primitive/plane',
    doc,
    scene,
    renderScene: scene,
    baked: false,
    texture: null,
    size: [uw, uh],
    matrix: M4.translate(position[0], position[1], position[2]),
    renderPriority: 0,
    opacity: 1,
    faceCamera: { x: false, y: false, z: false, mode: 'active' },
    kind: 'shape',
    kindLabel: 'PLANE',
  };
  return insertNewObject(object, { historyBefore });
}

function sceneForObject(object) {
  return state.renderMode === "rendered" && object.materialScene
    ? object.materialScene
    : object.renderScene;
}

function setRenderMode(mode) {
  state.renderMode = mode === "rendered" ? "rendered" : "editor";
  for (const button of renderModeGroup.querySelectorAll("button")) {
    button.setAttribute("aria-pressed", String(button.dataset.render === state.renderMode));
  }
  if (state.renderMode === "rendered") ensureSelectedMaterial();
  requestRender(1);
}

function ensureSelectedMaterial() {
  if (!state.materialGraphActive || !state.lastGraphPreview) return;
  const object = selectedObject();
  if (!object || object.id !== state.graphTargetId) return;
  if ((object.kind === "shape" || object.kind === "cube") && !object.materialScene) queueMaterialPreview(state.lastGraphPreview, { active: true });
  else if (object.kind !== "shape" && object.kind !== "cube" && !object.materialRaster) queueMaterialPreview(state.lastGraphPreview, { active: true });
}

function clearMaterialFromObject(object) {
  delete object.materialDoc;
  delete object.materialScene;
  delete object.materialSideScene;
  delete object.materialRaster;
}

function averageRasterColor(raster) {
  const data = raster?.data;
  if (!data?.length) return { color: [78, 163, 224], alpha: 0.6 };
  let r = 0;
  let g = 0;
  let b = 0;
  let weight = 0;
  let alpha = 0;
  const buckets = new Map();
  const alphaBuckets = new Map();
  const count = data.length / 4;
  for (let index = 0; index < data.length; index += 4) {
    const a = data[index + 3] / 255;
    if (a > 0.1) {
      const alphaKey = Math.round(a * 10);
      alphaBuckets.set(alphaKey, (alphaBuckets.get(alphaKey) || 0) + 1);
    }
    r += data[index] * a;
    g += data[index + 1] * a;
    b += data[index + 2] * a;
    weight += a;
    alpha += a;
    const red = data[index];
    const green = data[index + 1];
    const blue = data[index + 2];
    if (a < 0.35 || (red > 228 && green > 228 && blue > 228)) continue;
    const key = ((red >> 3) << 10) | ((green >> 3) << 5) | (blue >> 3);
    const bucket = buckets.get(key) || { count: 0, red: 0, green: 0, blue: 0 };
    bucket.count += 1;
    bucket.red += red;
    bucket.green += green;
    bucket.blue += blue;
    buckets.set(key, bucket);
  }
  if (weight <= 0) return { color: [78, 163, 224], alpha: 0.6 };
  let dominant = null;
  for (const bucket of buckets.values()) {
    if (!dominant || bucket.count > dominant.count) dominant = bucket;
  }
  const color = dominant
    ? [dominant.red, dominant.green, dominant.blue].map((value) => Math.round(value / dominant.count))
    : [r, g, b].map((value) => Math.round(value / weight));
  let alphaKey = null;
  let alphaCount = 0;
  for (const [key, value] of alphaBuckets) {
    if (value > alphaCount) {
      alphaKey = key;
      alphaCount = value;
    }
  }
  return { color, alpha: alphaKey == null ? alpha / count : alphaKey / 10 };
}

function buildSideMaterial(raster, sample = null) {
  const { color, alpha } = sample || averageRasterColor(raster);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" viewBox="0 0 100 100"><rect width="100" height="100" fill="rgb(${color[0]},${color[1]},${color[2]})" opacity="${alpha.toFixed(3)}"/></svg>`;
  const doc = parseSvg(svg);
  return buildScene(doc, { viewMatrix: [1, 0, 0, 1, 0, 0], space: "user" });
}

function applyRelief(raster, height, heightWidth, heightRows) {
  if (!height?.length) return raster;
  const { width, height: rows, data } = raster;
  const mapWidth = heightWidth || width;
  const mapRows = heightRows || rows;
  if (!width || !rows || height.length !== mapWidth * mapRows) return raster;
  const out = new Uint8ClampedArray(data);
  const light = normalize3([-0.45, -0.6, 0.82]);
  const strength = 7.5;
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < width; x++) {
      const index = y * width + x;
      const mapX = Math.min(mapWidth - 1, Math.floor((x / width) * mapWidth));
      const mapY = Math.min(mapRows - 1, Math.floor((y / rows) * mapRows));
      const left = height[mapY * mapWidth + Math.max(0, mapX - 1)];
      const right = height[mapY * mapWidth + Math.min(mapWidth - 1, mapX + 1)];
      const up = height[Math.max(0, mapY - 1) * mapWidth + mapX];
      const down = height[Math.min(mapRows - 1, mapY + 1) * mapWidth + mapX];
      const nx = (left - right) * strength;
      const ny = (up - down) * strength;
      const normal = normalize3([nx, ny, 1]);
      const diffuse = normal[0] * light[0] + normal[1] * light[1] + normal[2] * light[2];
      const shade = clamp(0.58 + diffuse * 0.58, 0.35, 1.3);
      const half = normalize3([light[0], light[1], light[2] + 1]);
      const specular = Math.pow(Math.max(0, normal[0] * half[0] + normal[1] * half[1] + normal[2] * half[2]), 20) * 18;
      const sourceX = Math.max(0, Math.min(width - 1, x - Math.round((left - right) * strength * 1.1)));
      const sourceY = Math.max(0, Math.min(rows - 1, y - Math.round((up - down) * strength * 1.1)));
      const source = (sourceY * width + sourceX) * 4;
      const offset = index * 4;
      out[offset] = clamp(data[source] * shade + specular, 0, 255);
      out[offset + 1] = clamp(data[source + 1] * shade + specular, 0, 255);
      out[offset + 2] = clamp(data[source + 2] * shade + specular, 0, 255);
    }
  }
  return { width, height: rows, data: out };
}

function createTexturedMeshRenderer() {
  const canvas = document.createElement("canvas");
  const gl = canvas.getContext("webgl2", { alpha: true, premultipliedAlpha: false, preserveDrawingBuffer: true });
  if (!gl) return null;
  const compile = (type, source) => {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      console.error(gl.getShaderInfoLog(shader));
      gl.deleteShader(shader);
      return null;
    }
    return shader;
  };
  const fragment = compile(gl.FRAGMENT_SHADER, `#version 300 es
    precision highp float;
    in vec2 v_uv;
    uniform sampler2D u_texture;
    out vec4 outColor;
    void main() {
      outColor = texture(u_texture, v_uv);
    }`);
  if (!fragment) return null;
  const buffer = gl.createBuffer();
  const texture = gl.createTexture();
  let program = null;
  let programKey = "";
  let locations = null;
  let lastTextureVersion = -1;

  const buildProgram = (heightExpression) => {
    const expression = heightExpression || "0.5";
    const vertex = compile(gl.VERTEX_SHADER, `#version 300 es
      in vec2 a_position;
      in vec2 a_uv;
      in vec2 a_displacement;
      uniform vec2 u_resolution;
      uniform vec2 u_offset;
      uniform vec2 u_uv_scale;
      uniform float u_time;
      uniform float u_amplitude;
      out vec2 v_uv;
      void main() {
        vec2 rawUv = a_uv;
        vec2 uv = rawUv * u_uv_scale;
        float height = clamp(${expression}, 0.0, 1.0);
        float edge = smoothstep(0.0, 0.15, rawUv.x) * smoothstep(0.0, 0.15, rawUv.y)
          * smoothstep(0.0, 0.15, 1.0 - rawUv.x) * smoothstep(0.0, 0.15, 1.0 - rawUv.y);
        height = mix(0.5, height, edge);
        vec2 position = a_position + a_displacement * ((height - 0.5) * u_amplitude);
        v_uv = vec2(rawUv.x, 1.0 - rawUv.y);
        vec2 local = position - u_offset;
        vec2 clip = vec2(local.x / u_resolution.x * 2.0 - 1.0, 1.0 - local.y / u_resolution.y * 2.0);
        gl_Position = vec4(clip, 0.0, 1.0);
      }`);
    if (!vertex) return false;
    const next = gl.createProgram();
    gl.attachShader(next, vertex);
    gl.attachShader(next, fragment);
    gl.linkProgram(next);
    if (!gl.getProgramParameter(next, gl.LINK_STATUS)) {
      console.error(gl.getProgramInfoLog(next));
      return false;
    }
    if (program) gl.deleteProgram(program);
    program = next;
    locations = {
      position: gl.getAttribLocation(program, "a_position"),
      uv: gl.getAttribLocation(program, "a_uv"),
      displacement: gl.getAttribLocation(program, "a_displacement"),
      resolution: gl.getUniformLocation(program, "u_resolution"),
      offset: gl.getUniformLocation(program, "u_offset"),
      uvScale: gl.getUniformLocation(program, "u_uv_scale"),
      time: gl.getUniformLocation(program, "u_time"),
      amplitude: gl.getUniformLocation(program, "u_amplitude"),
      sampler: gl.getUniformLocation(program, "u_texture"),
    };
    return true;
  };

  return {
    render(triangles, source, width, height, heightExpression, time, amplitude, offsetX, offsetY, textureVersion, uvScaleX, uvScaleY) {
      if (programKey !== heightExpression) {
        if (!buildProgram(heightExpression)) return null;
        programKey = heightExpression || "";
      }
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
      }
      gl.viewport(0, 0, width, height);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      const data = new Float32Array(triangles.length * 18);
      let offset = 0;
      for (const triangle of triangles) {
        for (const point of triangle.points) {
          data[offset++] = point.x;
          data[offset++] = point.y;
          data[offset++] = point.u;
          data[offset++] = point.v;
          data[offset++] = point.dx;
          data[offset++] = point.dy;
        }
      }
      gl.useProgram(program);
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
      gl.enableVertexAttribArray(locations.position);
      gl.vertexAttribPointer(locations.position, 2, gl.FLOAT, false, 24, 0);
      gl.enableVertexAttribArray(locations.uv);
      gl.vertexAttribPointer(locations.uv, 2, gl.FLOAT, false, 24, 8);
      gl.enableVertexAttribArray(locations.displacement);
      gl.vertexAttribPointer(locations.displacement, 2, gl.FLOAT, false, 24, 16);
      gl.uniform2f(locations.resolution, width, height);
      gl.uniform2f(locations.offset, offsetX, offsetY);
      gl.uniform2f(locations.uvScale, uvScaleX, uvScaleY);
      gl.uniform1f(locations.time, time);
      gl.uniform1f(locations.amplitude, amplitude);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      if (textureVersion !== lastTextureVersion) {
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        lastTextureVersion = textureVersion;
      }
      gl.uniform1i(locations.sampler, 0);
      gl.drawArrays(gl.TRIANGLES, 0, triangles.length * 3);
      return canvas;
    },
  };
}

let texturedMeshRenderer;
function getTexturedMeshRenderer() {
  if (texturedMeshRenderer === undefined) texturedMeshRenderer = createTexturedMeshRenderer();
  return texturedMeshRenderer;
}

function drawTexturedTopMesh(context, object, entry, camera, raster, heightExpression) {
  if (!heightExpression) return;
  const texture = object.materialTopTexture || (() => {
    const canvas = document.createElement("canvas");
    canvas.width = raster.width;
    canvas.height = raster.height;
    canvas.getContext("2d").putImageData(new ImageData(raster.data, raster.width, raster.height), 0, 0);
    object.materialTopTexture = canvas;
    return canvas;
  })();
  const size = 100;
  const segments = 24;
  const objectScale = decompose(entry.object.matrix).scale;
  const heightScale = Math.abs(entry.object.kind === 'cube' ? objectScale[1] : objectScale[2]) || 1;
  const amplitude = (object.materialWaveHeight || 20) / heightScale;
  const points = [];
  for (let iy = 0; iy <= segments; iy++) {
    points[iy] = [];
    for (let ix = 0; ix <= segments; ix++) {
      const x = (ix / segments) * size;
      const y = (iy / segments) * size;
      const baseWorld = M4.transformPoint(entry.root, x, y, 0);
      const baseView = M4.transform(camera.view, baseWorld[0], baseWorld[1], baseWorld[2]);
      const baseProjected = camera.projectView(baseView[0], baseView[1], baseView[2]);
      const upWorld = M4.transformPoint(entry.root, x, y, 1);
      const upView = M4.transform(camera.view, upWorld[0], upWorld[1], upWorld[2]);
      const upProjected = camera.projectView(upView[0], upView[1], upView[2]);
      points[iy][ix] = {
        x: baseProjected[0],
        y: baseProjected[1],
        z: baseView[2],
        u: ix / segments,
        v: iy / segments,
        dx: upProjected[0] - baseProjected[0],
        dy: upProjected[1] - baseProjected[1],
      };
    }
  }
  const triangles = [];
  for (let iy = 0; iy < segments; iy++) {
    for (let ix = 0; ix < segments; ix++) {
      const a = points[iy][ix];
      const b = points[iy][ix + 1];
      const c = points[iy + 1][ix + 1];
      const d = points[iy + 1][ix];
      triangles.push({ points: [a, b, c], depth: (a.z + b.z + c.z) / 3 });
      triangles.push({ points: [a, c, d], depth: (a.z + c.z + d.z) / 3 });
    }
  }
  triangles.sort((a, b) => b.depth - a.depth);
  const meshRenderer = getTexturedMeshRenderer();
  if (meshRenderer) {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const triangle of triangles) {
      for (const point of triangle.points) {
        minX = Math.min(minX, point.x);
        minY = Math.min(minY, point.y);
        maxX = Math.max(maxX, point.x);
        maxY = Math.max(maxY, point.y);
      }
    }
    const pad = 8;
    const x = Math.max(0, Math.floor(minX - pad));
    const y = Math.max(0, Math.floor(minY - pad));
    const right = Math.min(context.canvas.width, Math.ceil(maxX + pad));
    const bottom = Math.min(context.canvas.height, Math.ceil(maxY + pad));
    const width = Math.max(1, right - x);
    const height = Math.max(1, bottom - y);
    const surface = meshRenderer.render(
      triangles,
      texture,
      width,
      height,
      heightExpression,
      performance.now() / 1000,
      amplitude,
      x,
      y,
      object.materialTextureVersion || 0,
      ...decompose(entry.object.matrix).scale.slice(0, 2),
    );
    if (surface) {
      context.drawImage(surface, x, y);
      return;
    }
  }
  context.save();
  context.imageSmoothingEnabled = true;
  for (const triangle of triangles) {
    const [a, b, c] = triangle.points;
    if (![a.x, a.y, b.x, b.y, c.x, c.y].every(Number.isFinite)) continue;
    const au = a.u * raster.width;
    const av = a.v * raster.height;
    const bu = b.u * raster.width;
    const bv = b.v * raster.height;
    const cu = c.u * raster.width;
    const cv = c.v * raster.height;
    const dx1 = bu - au;
    const dy1 = bv - av;
    const dx2 = cu - au;
    const dy2 = cv - av;
    const determinant = dx1 * dy2 - dx2 * dy1;
    if (Math.abs(determinant) < 1e-6) continue;
    const X1 = b.x - a.x;
    const Y1 = b.y - a.y;
    const X2 = c.x - a.x;
    const Y2 = c.y - a.y;
    const ma = (X1 * dy2 - X2 * dy1) / determinant;
    const mb = (Y1 * dy2 - Y2 * dy1) / determinant;
    const mc = (X2 * dx1 - X1 * dx2) / determinant;
    const md = (Y2 * dx1 - Y1 * dx2) / determinant;
    const me = a.x - ma * au - mc * av;
    const mf = a.y - mb * au - md * av;
    context.save();
    context.beginPath();
    context.moveTo(a.x, a.y);
    context.lineTo(b.x, b.y);
    context.lineTo(c.x, c.y);
    context.closePath();
    context.clip();
    context.setTransform(ma, mb, mc, md, me, mf);
    context.drawImage(texture, 0, 0);
    context.restore();
  }
  context.restore();
}

function sampleCanvasColor(canvas) {
  if (!canvas) return null;
  const sample = document.createElement("canvas");
  sample.width = canvas.width;
  sample.height = canvas.height;
  const context = sample.getContext("2d", { willReadFrequently: true });
  context.drawImage(canvas, 0, 0);
  const image = context.getImageData(0, 0, canvas.width, canvas.height);
  return averageRasterColor({ width: canvas.width, height: canvas.height, data: image.data });
}

function queueMaterialPreview(raster, { initial = false, active = false } = {}) {
  const targetId = state.graphTargetId;
  state.lastGraphPreview = raster;
  state.materialGraphActive = Boolean(active);
  if (!targetId) return;
  const target = state.objects.find((object) => object.id === targetId);
  if (!target) return;
  if (initial) {
    if (!active) clearMaterialFromObject(target);
    return;
  }
  if (state.graphEditor) saveGraphForTarget(targetId);
  if (!active) {
    clearMaterialFromObject(target);
    requestRender(1);
    return;
  }
  state.materialPreviewRaster = raster;
  state.materialPreviewTargetId = targetId;
  if (state.materialPreviewScheduled) return;
  state.materialPreviewScheduled = true;
  requestAnimationFrame(() => {
    state.materialPreviewScheduled = false;
    const image = state.materialPreviewRaster;
    const object = state.objects.find((entry) => entry.id === state.materialPreviewTargetId);
    if (!image || !object) return;
    const relief = image;
    object.materialRaster = image;
    object.materialHeight = null;
    object.materialHeightExpression = image.heightExpression || null;
    object.materialWaveHeight = image.waveHeight || 20;
    object.materialTopTexture = image.canvas || null;
    object.materialTextureVersion = (object.materialTextureVersion || 0) + 1;
    if (object.kind === "shape" || object.kind === "cube") {
      const now = performance.now();
      if (!object.materialSideSample || now - (object.materialSideSampleAt || 0) > 1000) {
        object.materialSideSample = image.data
          ? averageRasterColor(image)
          : (sampleCanvasColor(image.canvas) || { color: [0, 147, 255], alpha: 0.6 });
        object.materialSideSampleAt = now;
      }
      const side = object.materialSideSample;
      const sideSignature = `${side.color.join(',')}|${side.alpha.toFixed(3)}`;
      if (object.materialSideSignature !== sideSignature) {
        object.materialSideScene = buildSideMaterial(null, side);
        object.materialSideSignature = sideSignature;
        object.materialSideVersion = (object.materialSideVersion || 0) + 1;
      }
      if (!image.heightExpression) {
        const href = "graph-material";
        const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" viewBox="0 0 100 100"><image href="${href}" x="0" y="0" width="100" height="100" preserveAspectRatio="none"/></svg>`;
        object.materialDoc = parseSvg(svg);
        object.materialScene = buildScene(object.materialDoc, {
          viewMatrix: [1, 0, 0, 1, 0, 0],
          space: "user",
          decodeImage: (key) => (key === href ? relief : null),
        });
      } else {
        object.materialScene = null;
        object.materialDoc = null;
      }
    } else {
      delete object.materialSideScene;
    }
    state.waterRenderActive = Boolean(image.heightExpression);
    if (state.waterRenderActive) startWaterFrameLoop();
    requestRender(image.heightExpression ? 0.5 : 1);
  });
}

function applyMaterialTint(surface, raster, w, h) {
  const context = surface.getContext("2d", { willReadFrequently: true });
  const image = context.getImageData(0, 0, w, h);
  const data = image.data;
  const texture = raster?.data;
  if (!texture) return;
  let minX = w;
  let minY = h;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (data[(y * w + x) * 4 + 3] <= 8) continue;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  if (maxX < minX || maxY < minY) return;
  const textureWidth = raster.width;
  const textureHeight = raster.height;
  const spanX = Math.max(1, maxX - minX);
  const spanY = Math.max(1, maxY - minY);
  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      const index = (y * w + x) * 4;
      if (data[index + 3] <= 8) continue;
      const u = (x - minX) / spanX;
      const v = (y - minY) / spanY;
      const tx = Math.max(0, Math.min(textureWidth - 1, Math.round(u * (textureWidth - 1))));
      const ty = Math.max(0, Math.min(textureHeight - 1, Math.round(v * (textureHeight - 1))));
      const sample = (ty * textureWidth + tx) * 4;
      const luminance = (data[index] * 0.2126 + data[index + 1] * 0.7152 + data[index + 2] * 0.0722) / 255;
      const shade = 0.35 + 0.65 * luminance;
      const strength = 0.72;
      data[index] = data[index] * (1 - strength) + texture[sample] * shade * strength;
      data[index + 1] = data[index + 1] * (1 - strength) + texture[sample + 1] * shade * strength;
      data[index + 2] = data[index + 2] * (1 - strength) + texture[sample + 2] * shade * strength;
    }
  }
  context.putImageData(image, 0, 0);
}

function applyRenderedLighting(surface, w, h) {
  const context = surface.getContext("2d");
  context.save();
  context.globalCompositeOperation = "source-atop";
  const light = context.createRadialGradient(w * 0.32, h * 0.22, 0, w * 0.32, h * 0.22, Math.max(w, h) * 0.88);
  light.addColorStop(0, "rgba(255,242,211,0.25)");
  light.addColorStop(0.5, "rgba(255,242,211,0.06)");
  light.addColorStop(1, "rgba(0,0,0,0.2)");
  context.fillStyle = light;
  context.fillRect(0, 0, w, h);
  context.restore();
}

function createCubeFace(fill, rotation) {
  const source = `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" viewBox="0 0 100 100"><rect width="100" height="100" fill="${fill}"/></svg>`;
  const doc = parseSvg(source);
  const scene = buildScene(doc, { viewMatrix: [1, 0, 0, 1, 0, 0], space: "user" });
  return {
    doc,
    scene,
    size: [100, 100],
    matrix: M4.multiply(rotation, M4.translate(0, 0, 50)),
  };
}

function addCubePrimitive() {
  const historyBefore = captureHistorySnapshot(true);
  const rotations = {
    front: M4.identity(),
    back: M4.rotateY(180),
    left: M4.rotateY(-90),
    right: M4.rotateY(90),
    top: M4.rotateX(-90),
    bottom: M4.rotateX(90),
  };
  const faces = Object.fromEntries(
    Object.entries(rotations).map(([side, rotation]) => [side, createCubeFace("#4e8caa", rotation)]),
  );
  const position = imagePlacement(100);
  const object = {
    id: `object${++state.objectSeq}`,
    name: uniqueName("Cube"),
    path: "primitive/cube",
    doc: faces.front.doc,
    scene: faces.front.scene,
    renderScene: faces.front.scene,
    faces,
    baked: false,
    texture: null,
    size: [100, 100, 100],
    matrix: M4.translate(position[0], position[1], position[2]),
    renderPriority: 0,
    opacity: 1,
    faceCamera: { x: false, y: false, z: false, mode: "active" },
    kind: "cube",
    kindLabel: "CUBE",
  };
  return insertNewObject(object, { historyBefore });
}

async function addDocument(path, options = {}) {
  const historyBefore = options.history === false ? null : captureHistorySnapshot(true);
  const response = await fetch(`/corpus/${path}`);
  if (!response.ok) throw new Error(`${response.status} ${response.statusText}`);
  const source = await response.text();
  const doc = parseSvg(source);
  const scene = buildScene(doc, { viewMatrix: [1, 0, 0, 1, 0, 0], space: 'user' });
  const [uw, uh] = userSpaceOf(doc);
  const size = Math.max(uw, uh) || 1;
  const label = DOCUMENTS.find((entry) => entry.path === path)?.label || path.split('/').pop();
  const index = state.objects.length;
  const position = options.position || [index * size * 0.95, 0, 0];
  const needsBake = hasUnsupported3dEffects(scene);
  let baked = null;
  if (needsBake) {
    // Let the browser paint the "baking" state before the synchronous 2D
    // rasterisation blocks the main thread.
    badgeEl.textContent = `baking ${label}...`;
    await new Promise((resolve) => setTimeout(resolve, 0));
    try {
      baked = bakeObjectScene(doc);
    } catch (error) {
      console.error('bake failed; falling back to the vector 3D path', error);
    }
  }
  const object = {
    id: `object${++state.objectSeq}`,
    name: uniqueName(label),
    path,
    doc,
    scene,
    renderScene: baked ? baked.scene : scene,
    baked: Boolean(baked),
    texture: baked ? baked.raster : null,
    size: [uw, uh],
    matrix: M4.translate(position[0], position[1], position[2]),
    renderPriority: 0,
    opacity: 1,
    faceCamera: { x: false, y: false, z: false, mode: 'active' },
  };
  state.objects.push(object);
  if (state.objects.length === 1) {
    fitScene();
    const center = state.view.target;
    const radius = Math.max(state.sceneRadius, size * 0.5);
    // Place the scene camera on the orbit axis, between the orbit eye and the
    // artwork. Then its frustum is visible and centred in the viewport, and
    // looking through it is the same view from a nearer distance.
    const yaw = rad(state.view.yaw);
    const pitch = rad(state.view.pitch);
    const direction = [
      Math.sin(yaw) * Math.cos(pitch),
      Math.sin(pitch),
      -Math.cos(yaw) * Math.cos(pitch),
    ];
    const eye = [
      center[0] + direction[0] * radius * 3.3,
      center[1] + direction[1] * radius * 3.3,
      center[2] + direction[2] * radius * 3.3,
    ];
    state.camera.matrix = M4.invert(M4.lookAt(eye, center, [0, 1, 0]));
    state.camera.orthoHeight = radius * 2.2;
  } else {
    // Adding to an existing scene should show the new object with the old
    // ones, not leave it off-screen. The camera object is not moved.
    fitScene();
  }
  selectObject(object.id);
  updateObjectList();
  updateSceneMeta();
  pushHistory(historyBefore);
  requestRender(1);
  return object;
}

function deleteSelectedObject() {
  if (cameraSelected()) return;
  const doomed = new Set(state.selectedIds);
  if (!doomed.size) return;
  const historyBefore = captureHistorySnapshot(true);
  state.objects = state.objects.filter((entry) => !doomed.has(entry.id));
  state.selected = null;
  state.selectedIds = [];
  updateObjectList();
  updateSceneMeta();
  updateInspector();
  if (state.objects.length) fitScene();
  pushHistory(historyBefore);
  requestRender(1);
}

function sceneBounds() {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (const object of state.objects) {
    for (const [x, y, z] of objectCorners(object)) {
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }
  }
  if (!Number.isFinite(minX)) {
    return { center: [0, 0, 0], radius: 120 };
  }
  const center = [(minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2];
  let radius = 0;
  for (const object of state.objects) {
    for (const [x, y, z] of objectCorners(object)) {
      radius = Math.max(radius, Math.hypot(x - center[0], y - center[1], z - center[2]));
    }
  }
  return { center, radius: Math.max(radius, 1) };
}

function fitScene() {
  cancelViewSnap();
  const { center, radius } = sceneBounds();
  state.sceneRadius = radius;
  state.view.target = center;
  state.view.zoom = 1;
  const type = state.view.lens;
  const fov = type === 'orthographic' ? 45 : state.view.fov;
  if (type === 'orthographic') {
    state.view.orthoHeight = radius * 2.4;
  } else {
    const half = rad(fov) / 2;
    const usable = type === 'fisheye' ? half * 0.82 : half;
    state.view.distance = (radius / Math.tan(usable)) * 1.55;
  }
  requestRender(1);
}

// --- cameras ---------------------------------------------------------------

function activeLens() {
  return state.view.mode === 'camera' ? state.camera.lens : state.view.lens;
}

function activeFov() {
  return state.view.mode === 'camera' ? state.camera.fov : state.view.fov;
}

function activeWarp() {
  return state.view.mode === 'camera' ? state.camera.warp : state.view.warp;
}

function syncLensControls() {
  const lens = activeLens();
  const orthographic = lens === 'orthographic';
  const fisheye = lens === 'fisheye';
  lensTarget.textContent = state.view.mode === 'camera' ? 'Camera' : 'Orbit';
  lensLabel.textContent = 'FOV';
  // Fisheye has one field control: its strength. The perspective baseline and
  // the 360 rim are both fixed inside the lens, so a second FOV slider would
  // just fight the strength slider.
  lensControl.hidden = fisheye;
  lensControl.classList.toggle('disabled', orthographic);
  lensStrength.disabled = orthographic;
  lensStrength.value = String(Math.round(activeFov()));
  lensValue.textContent = orthographic ? '—' : `${Math.round(activeFov())}°`;

  lensWarpControl.hidden = !fisheye;
  lensWarp.disabled = !fisheye;
  lensWarp.value = String(Math.round(activeWarp() * 100));
  lensWarpValue.textContent = `${Math.round(activeWarp() * 100)}%`;

  const cameraInspector = cameraSelected();
  const cameraOrthographic = state.camera.lens === 'orthographic';
  const cameraFisheye = state.camera.lens === 'fisheye';
  cameraFovSliderRow.hidden = !cameraInspector || cameraOrthographic || cameraFisheye;
  cameraFovSliderRow.classList.remove('disabled');
  cameraFovRange.disabled = false;
  fovInput.disabled = false;
  cameraFovSliderLabel.textContent = 'FOV';
  cameraFovRange.value = String(Math.round(state.camera.fov));
  fovInput.value = String(Math.round(state.camera.fov));
  cameraWarpRow.hidden = !cameraInspector || !cameraFisheye;
  cameraWarpRange.value = String(Math.round(state.camera.warp * 100));
  cameraWarpOutput.textContent = `${Math.round(state.camera.warp * 100)}%`;
}

function setActiveFov(value) {
  const next = clamp(Number(value) || 42, 20, 180);
  if (state.view.mode === 'camera') state.camera.fov = next;
  else state.view.fov = next;
  if (cameraSelected()) updateInspector();
  syncLensControls();
  requestRender(0.5);
}

function setActiveWarp(value) {
  const next = clamp(Number(value), 0, 1);
  if (state.view.mode === 'camera') state.camera.warp = next;
  else state.view.warp = next;
  if (cameraSelected()) updateInspector();
  syncLensControls();
  requestRender(0.5);
}

function syncToolbar() {
  document.querySelectorAll('#view-mode button').forEach((button) => {
    button.setAttribute('aria-pressed', String(button.dataset.view === state.view.mode));
  });
  const lens = activeLens();
  document.querySelectorAll('#lens button').forEach((button) => {
    button.setAttribute('aria-pressed', String(button.dataset.lens === lens));
  });
}

function buildOrbitCamera(width, height) {
  const type = state.view.lens;
  const fov = type === 'orthographic' ? 45 : state.view.fov;
  const zoom = state.view.zoom;
  const distance = state.view.distance / zoom;
  const target = state.view.target;
  const yaw = rad(state.view.yaw);
  const pitch = rad(state.view.pitch);
  const eye = [
    target[0] + distance * Math.sin(yaw) * Math.cos(pitch),
    target[1] + distance * Math.sin(pitch),
    target[2] - distance * Math.cos(yaw) * Math.cos(pitch),
  ];
  const scale = type === 'orthographic'
    ? (height / Math.max(state.view.orthoHeight, 1e-6)) * zoom
    : 1;
  // A top or bottom view is singular with world Y up. Pick Z up so +X stays
  // screen-right in both: looking down uses +Z up, looking up uses -Z up.
  const up = Math.abs(Math.sin(pitch)) > 0.9999
    ? (Math.sin(pitch) < 0 ? [0, 0, -1] : [0, 0, 1])
    : [0, 1, 0];
  const camera = createCamera({
    type,
    view: M4.lookAt(eye, target, up),
    width,
    height,
    scale,
    fov,
    warp: state.view.warp,
  });
  camera.distance = distance;
  camera.eye = eye;
  camera.worldPerPixel = type === 'orthographic'
    ? 1 / Math.max((canvas.height / Math.max(state.view.orthoHeight, 1e-6)) * zoom, 1e-9)
    : (2 * Math.tan(rad(fov) / 2) * distance) / canvas.width;
  return camera;
}

function buildCameraObjectCamera(width, height) {
  const spec = state.camera;
  const view = M4.invert(spec.matrix);
  const scale = spec.lens === 'orthographic'
    ? height / Math.max(spec.orthoHeight, 1e-6)
    : 1;
  const built = createCamera({
    type: spec.lens,
    view,
    width,
    height,
    scale,
    fov: spec.fov,
    warp: spec.warp,
  });
  const position = positionOf(spec.matrix);
  built.eye = position;
  built.worldPerPixel = spec.lens === 'orthographic'
    ? 1 / Math.max((canvas.height / Math.max(spec.orthoHeight, 1e-6)), 1e-9)
    : (2 * Math.tan(rad(spec.fov) / 2) * Math.max(1, viewZOf(built, position))) / canvas.width;
  return built;
}

function viewZOf(camera, point) {
  return M4.transform(camera.view, point[0], point[1], point[2])[2];
}

function cameraRegion() {
  const margin = 18;
  const availableW = Math.max(1, canvas.width - margin * 2);
  const availableH = Math.max(1, canvas.height - margin * 2);
  const [resW, resH] = state.camera.resolution;
  const aspect = resW / Math.max(resH, 1);
  let width = availableW;
  let height = width / aspect;
  if (height > availableH) {
    height = availableH;
    width = height * aspect;
  }
  return {
    x: Math.round((canvas.width - width) / 2),
    y: Math.round((canvas.height - height) / 2),
    w: Math.max(1, Math.round(width)),
    h: Math.max(1, Math.round(height)),
  };
}

function viewRegion() {
  return state.view.mode === 'camera'
    ? cameraRegion()
    : { x: 0, y: 0, w: canvas.width, h: canvas.height };
}

// --- selection / inspector -------------------------------------------------

function syncInspectorPin() {
  // The active panel always shows the "pin" action. Pinned panels are clones
  // above it and manage their own state.
  inspectorPin.setAttribute('aria-pressed', 'false');
  inspectorPin.title = 'Pin inspector';
}

function setInspectorOpen(open) {
  inspector.hidden = !open;
  viewportEl.classList.toggle('inspector-open', open);
}

function updateGraphTitle() {
  const object = selectedObject();
  graphTitle.textContent = object ? `Material · ${object.name}` : 'Material graph';
}

function emptyGraphDoc() {
  return {
    version: 1,
    touched: false,
    nodes: [{
      id: 'output',
      kind: 'output',
      label: 'Material output',
      position: { x: 330, y: 84 },
      controls: {},
    }],
    connections: [],
  };
}

function saveGraphForTarget(id = state.graphTargetId) {
  if (!id || !state.graphEditor) return;
  const object = state.objects.find((entry) => entry.id === id);
  if (object) object.graph = state.graphEditor.serialize();
}

let graphSyncQueue = Promise.resolve();

function syncGraphTarget() {
  graphSyncQueue = graphSyncQueue.then(async () => {
    if (!state.graphEditor) return;
    const object = selectedObject();
    const nextId = object?.id || null;
    if (nextId === state.graphTargetId) return;
    if (state.graphTargetId) saveGraphForTarget(state.graphTargetId);
    state.graphTargetId = nextId;
    if (!object) {
      await state.graphEditor.load({ touched: false, nodes: [], connections: [] });
      updateMaterialProperties();
      return;
    }
    if (!object.graph) object.graph = emptyGraphDoc();
    await state.graphEditor.load(object.graph);
    updateMaterialProperties(selectedObject());
  }).catch((error) => console.error(error));
  return graphSyncQueue;
}

let graphEditorPromise = null;

function mountGraphEditor() {
  if (state.graphEditorMounted) return Promise.resolve();
  if (!graphEditorPromise) {
    graphEditorPromise = import('./graph-editor.bundle.js')
      .then((module) => module.mountGraph(graphSurface, { onPreview: queueMaterialPreview }))
      .then(async (graph) => {
        state.graphEditor = graph;
        state.graphEditorMounted = true;
        await syncGraphTarget();
      })
      .catch((error) => {
        console.error(error);
        graphEditorPromise = null;
        graphSurface.textContent = 'Graph editor failed to load';
      });
  }
  return graphEditorPromise;
}

function setWorkbenchPanel(panel) {
  const views = workbench.querySelectorAll('.workbench-view');
  const open = panel === 'graph' || panel === 'timeline';
  state.workbenchPanel = open ? panel : null;
  workbench.classList.toggle('open', open);
  workbench.dataset.panel = open ? panel : '';
  workbenchGraph.setAttribute('aria-pressed', String(panel === 'graph'));
  workbenchTimeline.setAttribute('aria-pressed', String(panel === 'timeline'));
  for (const view of views) view.hidden = view.dataset.view !== panel;
  updateGraphTitle();
  if (panel !== 'graph') state.graphEditor?.exitFullscreen?.();
  if (panel === 'graph') {
    if (state.graphEditor) syncGraphTarget();
    else mountGraphEditor();
  }
}

function setCardCollapsed(card, collapsed) {
  card.classList.toggle('collapsed', collapsed);
  const toggle = card.querySelector('.inspector-toggle');
  if (toggle) {
    toggle.setAttribute('aria-expanded', String(!collapsed));
    toggle.title = collapsed ? 'Expand inspector' : 'Collapse inspector';
    toggle.setAttribute('aria-label', toggle.title);
  }
}

function bindCardToggle(card) {
  const toggle = card.querySelector('.inspector-toggle');
  toggle?.addEventListener('click', () => {
    setCardCollapsed(card, !card.classList.contains('collapsed'));
  });
}

function bindPinnedCard(card, subject) {
  bindCardToggle(card);
  card.querySelector('.inspector-close')?.addEventListener('click', () => card.remove());
  card.querySelector('.inspector-pin')?.addEventListener('click', () => {
    card.remove();
    const same = subject.kind === 'camera'
      ? state.selected?.kind === 'camera'
      : state.selected?.kind === 'object' && state.selected.id === subject.id;
    if (same) {
      state.inspectorDismissed = false;
      setInspectorOpen(true);
    }
  });
}

function pinnedCardFor(subject) {
  return [...inspectorStack.querySelectorAll('.inspector.pinned')].find((card) => (
    card.dataset.subjectKind === subject.kind
    && (subject.kind !== 'object' || card.dataset.subjectId === subject.id)
  )) || null;
}

function bindPinnedControls(card, subject) {
  if (subject.kind !== 'object') return;
  const object = state.objects.find((entry) => entry.id === subject.id);
  if (!object) return;
  const valueOf = (key, fallback = 0) => {
    const input = card.querySelector(`[data-pinned-id="${key}"]`);
    return input ? Number(input.value) || fallback : fallback;
  };
  const updateTransform = () => {
    const current = decompose(object.matrix);
    object.matrix = composeMatrix(
      [valueOf('pos-x'), valueOf('pos-y'), valueOf('pos-z')],
      [valueOf('rot-x'), valueOf('rot-y'), valueOf('rot-z')],
      [valueOf('scale-x', current.scale[0]) || 0.001,
        valueOf('scale-y', current.scale[1]) || 0.001,
        valueOf('scale-z', current.scale[2]) || 0.001],
    );
    requestRender(1);
  };
  const updateOpacity = (input) => {
    const percent = clamp(Number(input.value) || 0, 0, 100);
    object.opacity = percent / 100;
    for (const id of ['opacity-range', 'opacity-input']) {
      const peer = card.querySelector(`[data-pinned-id="${id}"]`);
      if (peer && peer !== input) peer.value = String(Math.round(percent));
    }
    requestRender(1);
  };
  const updateProperty = (input) => {
    const propertyId = input.dataset.propertyId;
    if (!propertyId) return;
    if (state.graphTargetId === subject.id && state.graphEditor) {
      state.graphEditor.setProperty(propertyId, Number(input.value));
    } else if (object.graph?.nodes) {
      const node = object.graph.nodes.find((entry) => entry.id === propertyId);
      if (node) {
        node.controls = node.controls || {};
        node.controls.value = { type: 'number', value: Number(input.value) };
        requestRender(1);
      }
    }
  };
  const handle = (event) => {
    const input = event.target.closest('input');
    if (!input) return;
    const pinnedId = input.dataset.pinnedId;
    if (pinnedId === 'opacity-range' || pinnedId === 'opacity-input') updateOpacity(input);
    else if (pinnedId && /^(pos|rot|scale)-[xyz]$/.test(pinnedId)) updateTransform();
    else if (pinnedId === 'render-priority') {
      object.renderPriority = Number(input.value) || 0;
      requestRender(1);
    } else if (input.dataset.propertyId) updateProperty(input);
  };
  card.addEventListener('input', handle);
  card.addEventListener('change', handle);
}

function pinInspector() {
  if (!state.selected || inspector.hidden) return;
  const subject = { ...state.selected };
  const existing = pinnedCardFor(subject);
  if (existing) {
    existing.classList.remove('collapsed');
    return;
  }
  const card = inspector.cloneNode(true);
  card.removeAttribute('id');
  card.removeAttribute('hidden');
  card.classList.add('pinned');
  card.querySelectorAll('[id]').forEach((node) => {
    if (node.matches('input, select')) node.dataset.pinnedId = node.id;
    node.removeAttribute('id');
  });
  card.dataset.subjectKind = subject.kind;
  if (subject.kind === 'object') card.dataset.subjectId = subject.id;
  const pin = card.querySelector('.inspector-pin');
  if (pin) {
    pin.setAttribute('aria-pressed', 'true');
    pin.setAttribute('aria-label', 'Unpin inspector');
    pin.title = 'Unpin inspector';
  }
  bindPinnedCard(card, subject);
  bindPinnedControls(card, subject);
  inspectorStack.insertBefore(card, inspector);
  state.inspectorDismissed = true;
  setInspectorOpen(false);
}

function dismissInspector() {
  state.inspectorDismissed = true;
  setInspectorOpen(false);
  syncInspectorPin();
}

function selectObject(id, { additive = false } = {}) {
  if (!id) {
    clearSelection();
    return;
  }
  state.inspectorDismissed = Boolean(pinnedCardFor({ kind: 'object', id }));
  if (!additive) {
    state.selectedIds = [id];
    state.selected = { kind: 'object', id };
  } else if (state.selectedIds.includes(id)) {
    state.selectedIds = state.selectedIds.filter((entry) => entry !== id);
    if (state.selected?.kind === 'object' && state.selected.id === id) {
      const last = state.selectedIds[state.selectedIds.length - 1];
      state.selected = last ? { kind: 'object', id: last } : null;
    }
  } else {
    state.selectedIds = [...state.selectedIds, id];
    state.selected = { kind: 'object', id };
  }
  updateObjectList();
  updateInspector();
  requestRender(1);
}

function selectCamera({ additive = false } = {}) {
  state.inspectorDismissed = Boolean(pinnedCardFor({ kind: 'camera' }));
  if (!additive) state.selectedIds = [];
  state.selected = { kind: 'camera' };
  updateObjectList();
  updateInspector();
  requestRender(1);
}

function clearSelection() {
  state.selected = null;
  state.selectedIds = [];
  updateObjectList();
  updateInspector();
  requestRender(1);
}

function updateObjectList() {
  state.cameraFitInfo = null;
  objectsEl.innerHTML = '';
  objectCount.textContent = String(state.objects.length + 1);
  const cameraButton = document.createElement('button');
  cameraButton.className = 'object camera';
  cameraButton.dataset.id = 'camera';
  cameraButton.setAttribute('aria-current', String(cameraSelected()));
  const cameraSwatch = document.createElement('span');
  cameraSwatch.className = 'swatch';
  const cameraName = document.createElement('span');
  cameraName.className = 'key';
  cameraName.textContent = 'Camera';
  const cameraKind = document.createElement('span');
  cameraKind.className = 'kind';
  cameraKind.textContent = 'CAM';
  cameraButton.append(cameraSwatch, cameraName, cameraKind);
  cameraButton.title = 'Shift/Ctrl-click to keep the current object selection';
  cameraButton.addEventListener('click', (event) => selectCamera({
    additive: event.shiftKey || event.metaKey || event.ctrlKey,
  }));
  objectsEl.appendChild(cameraButton);

  for (const object of state.objects) {
    const button = document.createElement('button');
    button.className = 'object';
    button.dataset.id = object.id;
    button.setAttribute('aria-current', String(state.selectedIds.includes(object.id)));
    button.classList.toggle('primary', state.selected?.kind === 'object' && state.selected.id === object.id);
    const swatch = document.createElement('span');
    swatch.className = 'swatch';
    const name = document.createElement('span');
    name.className = 'key';
    name.textContent = object.name;
    const kind = document.createElement('span');
    kind.className = 'kind';
    kind.textContent = object.kindLabel || 'SVG';
    button.append(swatch, name, kind);
    button.addEventListener('click', (event) => selectObject(object.id, {
      additive: event.shiftKey || event.metaKey || event.ctrlKey,
    }));
    objectsEl.appendChild(button);
  }
  const primaryRow = objectsEl.querySelector('.object.primary');
  if (primaryRow) primaryRow.scrollIntoView({ block: 'nearest' });
  updateAlignPanel();
}

function selectedMatrix() {
  const object = selectedObject();
  return object ? object.matrix : cameraSelected() ? state.camera.matrix : null;
}

function updateMaterialProperties(object = selectedObject()) {
  if (!materialProperties) return;
  const target = object && state.graphTargetId === object.id ? state.graphEditor : null;
  const properties = target?.getProperties?.() || [];
  if (!properties.length) {
    materialProperties.replaceChildren();
    materialProperties.dataset.signature = '';
    return;
  }
  const signature = properties.map((property) => `${property.id}:${property.name}`).join('|');
  if (materialProperties.dataset.signature !== signature) {
    materialProperties.replaceChildren();
    for (const property of properties) {
      const row = document.createElement('div');
      row.className = 'material-property-row';
      const label = document.createElement('span');
      label.textContent = property.name;
      const input = document.createElement('input');
      input.type = 'number';
      input.step = '0.01';
      input.dataset.propertyId = property.id;
      input.value = String(property.value);
      input.addEventListener('input', () => {
        state.graphEditor?.setProperty?.(property.id, Number(input.value));
      });
      row.append(label, input);
      materialProperties.append(row);
    }
    materialProperties.dataset.signature = signature;
  }
  for (const input of materialProperties.querySelectorAll('input[data-property-id]')) {
    if (document.activeElement === input) continue;
    const property = properties.find((entry) => entry.id === input.dataset.propertyId);
    if (property) input.value = String(property.value);
  }
}

function updateInspector() {
  syncInspectorPin();
  updateGraphTitle();
  if (state.graphEditor) syncGraphTarget();
  if (state.renderMode === "rendered" && state.materialGraphActive && state.lastGraphPreview) {
    const object = selectedObject();
    if (object?.id === state.graphTargetId && (object.kind === "shape" || object.kind === "cube") && !object.materialScene) queueMaterialPreview(state.lastGraphPreview, { active: true });
    else if (object?.id === state.graphTargetId && object.kind !== "shape" && object.kind !== "cube" && !object.materialRaster) queueMaterialPreview(state.lastGraphPreview, { active: true });
  }
  if (state.inspectorDismissed) {
    setInspectorOpen(false);
    return;
  }
  if (!state.selected) {
    // Pinned panels live in the stack independently; only the active panel
    // follows the current selection.
    setInspectorOpen(false);
    return;
  }
  const object = selectedObject();
  const camera = cameraSelected();
  const matrix = object ? object.matrix : state.camera.matrix;
  const parts = decompose(matrix);
  state.syncingInspector = true;
  selName.textContent = object ? object.name : 'Camera';
  selKind.textContent = object ? (object.kindLabel || 'SVG') : 'CAM';
  posInputs.forEach((input, index) => { input.value = roundText(parts.position[index]); });
  rotInputs.forEach((input, index) => { input.value = roundText(parts.rotation[index]); });
  scaleInputs.forEach((input, index) => { input.value = roundText(parts.scale[index]); });
  scaleRow.hidden = camera;
  opacityRow.hidden = camera;
  const opacityPercent = Math.round(clamp(Number(object?.opacity ?? 1), 0, 1) * 100);
  opacityRange.value = String(opacityPercent);
  opacityInput.value = String(opacityPercent);
  priorityRow.hidden = camera;
  priorityInput.value = String(object ? (object.renderPriority || 0) : 0);
  faceCameraRow.hidden = camera;
  faceCameraModeRow.hidden = camera;
  const face = (object && object.faceCamera) || {};
  faceAxisButtons.forEach((button) => {
    button.setAttribute('aria-pressed', String(Boolean(face[button.dataset.axis])));
  });
  faceModeButtons.forEach((button) => {
    button.setAttribute('aria-pressed', String((face.mode || 'active') === button.dataset.faceMode));
  });
  resRow.hidden = !camera;
  lensRow.hidden = !camera;
  if (camera) {
    fovInput.value = String(Math.round(state.camera.fov));
    resWInput.value = String(state.camera.resolution[0]);
    resHInput.value = String(state.camera.resolution[1]);
    cameraLensSelect.value = state.camera.lens;
  }
  syncLensControls();
  document.getElementById('delete-target').disabled = !object;
  document.getElementById('frame-camera-row').hidden = !camera;
  updateCameraFitControls();
  selectionHint.textContent = object
    ? 'G move · R rotate · S scale · X/Y/Z axis'
    : 'Numpad 0 to view · G/R move and turn';
  state.syncingInspector = false;
  updateMaterialProperties(object);
  setInspectorOpen(true);
}

function roundText(value) {
  return String(Math.round(value * 100) / 100);
}

function closeNumbers(a, b, epsilon = 0.006) {
  return a.every((value, index) => Math.abs(value - b[index]) <= epsilon);
}

function applyInspector() {
  if (state.syncingInspector || !state.selected) return;
  cancelViewSnap();
  const historyBefore = captureHistorySnapshot();
  const object = selectedObject();
  const camera = cameraSelected();
  const position = posInputs.map((input) => Number(input.value) || 0);
  const rotation = rotInputs.map((input) => Number(input.value) || 0);
  if (object) {
    const current = decompose(object.matrix);
    const scale = scaleInputs.map((input) => Math.max(0.001, Math.abs(Number(input.value) || 0)));
    const nextPriority = Math.trunc(Number(priorityInput.value) || 0);
    if (closeNumbers(position, current.position) &&
        closeNumbers(rotation, current.rotation) &&
        closeNumbers(scale, current.scale) &&
        nextPriority === (object.renderPriority || 0)) return;
  } else if (camera) {
    const current = decompose(state.camera.matrix);
    const nextFov = state.camera.lens === 'fisheye'
      ? 60
      : clamp(Number(fovInput.value) || state.camera.fov, 20, 180);
    const nextResolution = [
      clamp(Math.round(Number(resWInput.value) || state.camera.resolution[0]), 16, 4096),
      clamp(Math.round(Number(resHInput.value) || state.camera.resolution[1]), 16, 4096),
    ];
    if (closeNumbers(position, current.position) &&
        closeNumbers(rotation, current.rotation) &&
        Math.abs(nextFov - state.camera.fov) <= 1e-4 &&
        nextResolution[0] === state.camera.resolution[0] &&
        nextResolution[1] === state.camera.resolution[1] &&
        cameraLensSelect.value === state.camera.lens) return;
  }
  if (object) {
    const scale = scaleInputs.map((input) => Math.max(0.001, Math.abs(Number(input.value) || 0)));
    object.matrix = composeMatrix(position, rotation, scale);
    object.renderPriority = Math.trunc(Number(priorityInput.value) || 0);
  } else if (camera) {
    state.camera.matrix = composeMatrix(position, rotation, [1, 1, 1]);
    state.camera.fov = clamp(Number(fovInput.value) || state.camera.fov, 20, 180);
    state.camera.resolution = [
      clamp(Math.round(Number(resWInput.value) || state.camera.resolution[0]), 16, 4096),
      clamp(Math.round(Number(resHInput.value) || state.camera.resolution[1]), 16, 4096),
    ];
    state.camera.lens = cameraLensSelect.value;
    if (state.camera.lens === 'fisheye') {
      state.camera.fov = 60;
      if (state.camera.warp == null) state.camera.warp = 0.5;
    }
  }
  syncToolbar();
  updateObjectList();
  updateInspector();
  pushHistory(historyBefore);
  requestRender(1);
}

function setFaceCameraAxes(next) {
  const object = selectedObject();
  if (!object) return;
  const current = object.faceCamera || { x: false, y: false, z: false, mode: 'active' };
  if (current.x === next.x && current.y === next.y && current.z === next.z) return;
  const historyBefore = captureHistorySnapshot();
  object.faceCamera = { ...next, mode: current.mode || 'active' };
  updateInspector();
  pushHistory(historyBefore);
  requestRender(1);
}

function updateFaceCameraAxis(axis, enabled) {
  const object = selectedObject();
  if (!object) return;
  const current = object.faceCamera || { x: false, y: false, z: false, mode: 'active' };
  setFaceCameraAxes({ ...current, [axis]: enabled });
}

function setFaceCameraMode(mode) {
  const object = selectedObject();
  if (!object) return;
  const current = object.faceCamera || { x: false, y: false, z: false, mode: 'active' };
  if ((current.mode || 'active') === mode) return;
  const historyBefore = captureHistorySnapshot();
  object.faceCamera = { ...current, mode };
  updateInspector();
  pushHistory(historyBefore);
  requestRender(1);
}

faceAxisButtons.forEach((button) => {
  button.addEventListener('click', () => {
    const object = selectedObject();
    if (!object) return;
    const current = object.faceCamera || {};
    updateFaceCameraAxis(button.dataset.axis, !current[button.dataset.axis]);
  });
});
faceActionButtons.forEach((button) => {
  button.addEventListener('click', () => {
    const enabled = button.dataset.faceAction === 'all';
    setFaceCameraAxes({ x: enabled, y: enabled, z: enabled });
  });
});
faceModeButtons.forEach((button) => {
  button.addEventListener('click', () => setFaceCameraMode(button.dataset.faceMode));
});

document.addEventListener('setpiece-graph-change', () => updateMaterialProperties());
document.addEventListener('setpiece-graph-loaded', () => updateMaterialProperties());
document.addEventListener('setpiece-graph-fullscreen', (event) => {
  if (!event.detail?.fullscreen) updateInspector();
});
inspectorPin.addEventListener('click', pinInspector);
inspectorClose.addEventListener('click', dismissInspector);
bindCardToggle(inspector);

// Closing on outside pointerdown, rather than click, also catches drags that
// start on the canvas. Pinned panels are siblings, so they are unaffected.
document.addEventListener('pointerdown', (event) => {
  if (inspector.hidden) return;
  if (event.target instanceof Element && event.target.closest('#inspector')) return;
  dismissInspector();
}, true);

let opacityHistoryBefore = null;

function applyObjectOpacity(value, { commit = false } = {}) {
  const object = selectedObject();
  if (!object) return;
  if (!opacityHistoryBefore) opacityHistoryBefore = captureHistorySnapshot();
  const current = clamp(Number(object.opacity ?? 1), 0, 1) * 100;
  const numeric = Number(value);
  const percent = Number.isFinite(numeric) ? clamp(numeric, 0, 100) : current;
  object.opacity = percent / 100;
  opacityRange.value = String(Math.round(percent));
  opacityInput.value = String(Math.round(percent));
  requestRender(1);
  if (commit) {
    pushHistory(opacityHistoryBefore);
    opacityHistoryBefore = null;
  }
}

opacityRange.addEventListener('input', () => applyObjectOpacity(opacityRange.value));
opacityRange.addEventListener('change', () => applyObjectOpacity(opacityRange.value, { commit: true }));
opacityInput.addEventListener('change', () => applyObjectOpacity(opacityInput.value, { commit: true }));

for (const input of [...posInputs, ...rotInputs, ...scaleInputs]) {
  input.addEventListener('change', applyInspector);
}
[fovInput, resWInput, resHInput].forEach((input) => input.addEventListener('change', applyInspector));
priorityInput.addEventListener('change', applyInspector);
cameraLensSelect.addEventListener('change', applyInspector);

lensStrength.addEventListener('input', () => {
  if (activeLens() === 'orthographic') return;
  lensValue.textContent = `${Math.round(Number(lensStrength.value))}°`;
  setActiveFov(lensStrength.value);
});
lensStrength.addEventListener('change', () => requestRender(1));

lensWarp.addEventListener('input', () => {
  lensWarpValue.textContent = `${Math.round(Number(lensWarp.value))}%`;
  setActiveWarp(Number(lensWarp.value) / 100);
});
lensWarp.addEventListener('change', () => requestRender(1));

cameraWarpRange.addEventListener('input', () => {
  state.camera.warp = clamp(Number(cameraWarpRange.value) / 100, 0, 1);
  cameraWarpOutput.textContent = `${Math.round(state.camera.warp * 100)}%`;
  syncLensControls();
  requestRender(0.5);
});
cameraWarpRange.addEventListener('change', () => requestRender(1));

cameraFovRange.addEventListener('input', () => {
  const next = Number(cameraFovRange.value);
  state.camera.fov = clamp(next, 20, 180);
  fovInput.value = String(Math.round(state.camera.fov));
  syncLensControls();
  requestRender(0.5);
});
cameraFovRange.addEventListener('change', () => requestRender(1));

document.getElementById('reset-target').addEventListener('click', () => {
  const historyBefore = captureHistorySnapshot();
  const object = selectedObject();
  if (object) {
    const { position } = decompose(object.matrix);
    object.matrix = M4.translate(position[0], position[1], position[2]);
  } else if (cameraSelected()) {
    const { position } = decompose(state.camera.matrix);
    state.camera.matrix = M4.translate(position[0], position[1], position[2]);
  } else return;
  updateInspector();
  pushHistory(historyBefore);
  requestRender(1);
});

document.getElementById('delete-target').addEventListener('click', () => {
  if (selectedObject()) deleteSelectedObject();
});
document.getElementById('frame-camera').addEventListener('click', frameCamera);

// --- render ----------------------------------------------------------------

let renderedFrameTimes = [];
function recordRenderedFrame() {
  const now = performance.now();
  renderedFrameTimes.push(now);
  if (renderedFrameTimes.length > 240) renderedFrameTimes = renderedFrameTimes.slice(-120);
}
function updateFpsMeter() {
  if (!fpsMeter) return;
  const now = performance.now();
  renderedFrameTimes = renderedFrameTimes.filter((time) => now - time < 1000);
  fpsMeter.textContent = `${renderedFrameTimes.length} FPS`;
}
let waterFrameLoop = 0;
function startWaterFrameLoop() {
  if (waterFrameLoop) return;
  const step = () => {
    if (!state.waterRenderActive) {
      waterFrameLoop = 0;
      return;
    }
    if (state.dragging || state.modal) {
      waterFrameLoop = requestAnimationFrame(step);
      return;
    }
    requestRender(0.5);
    waterFrameLoop = requestAnimationFrame(step);
  };
  waterFrameLoop = requestAnimationFrame(step);
}

function setFpsMeterVisible(visible) {
  if (!fpsMeter) return;
  fpsMeter.hidden = !visible;
  if (fpsToggle) fpsToggle.checked = visible;
  try { localStorage.setItem('setpiece-fps-meter', visible ? 'on' : 'off'); } catch {}
}
function requestRender(quality = 1) {
  if (!state.objects.length && !state.last) {
    // The empty scene still needs a first paint for the grid and camera icon.
  }
  state.pendingQuality = state.pendingQuality == null
    ? quality
    : Math.min(state.pendingQuality, quality);
  if (state.raf) return;
  state.raf = requestAnimationFrame(() => {
    state.raf = null;
    const next = state.pendingQuality == null ? 1 : state.pendingQuality;
    state.pendingQuality = null;
    render(next);
  });
}

function sceneEntriesForCamera(camera) {
  return state.objects
    .flatMap((object) => {
      if (object.kind === 'cube' && object.faces) {
        const base = objectDisplayMatrix(object, camera);
        return Object.entries(object.faces).map(([side, face]) => {
          const world = M4.multiply(base, face.matrix);
          const center = [world[12], world[13], world[14]];
          const normal = [world[8], world[9], world[10]];
          const centerView = M4.transform(camera.view, center[0], center[1], center[2]);
          const normalView = [
            camera.view[0] * normal[0] + camera.view[4] * normal[1] + camera.view[8] * normal[2],
            camera.view[1] * normal[0] + camera.view[5] * normal[1] + camera.view[9] * normal[2],
            camera.view[2] * normal[0] + camera.view[6] * normal[1] + camera.view[10] * normal[2],
          ];
          if (camera.nearClip !== false && normalView[0] * centerView[0] + normalView[1] * centerView[1] + normalView[2] * centerView[2] >= 0) return null;
          const viewZ = viewZOf(camera, center);
          return {
            object,
            side,
            scene: face.scene,
            depth: camera.nearClip === false ? Math.abs(viewZ) : viewZ,
            priority: Number(object.renderPriority) || 0,
            root: cubeFaceRoot(object, face, camera),
          };
        }).filter(Boolean);
      }
      const viewZ = viewZOf(camera, objectCenter(object));
      return [{
        object,
        // A 360 lens has no meaningful front/back cull, and view-space z is
        // negative behind the camera. Order by absolute plane distance instead
        // so a wrapped object is not dropped or painted as if it were nearest.
        depth: camera.nearClip === false ? Math.abs(viewZ) : viewZ,
        priority: Number(object.renderPriority) || 0,
        root: objectRoot(object, camera),
      }];
    })
    .filter((entry) => camera.nearClip === false || entry.depth > camera.near)
    // Priority is the primary order: higher values paint later/on top even
    // when they are farther away. Equal priorities keep the usual far-to-near
    // painter order.
    .sort((a, b) => (a.priority - b.priority) || (b.depth - a.depth));
}

function render(quality) {
  const region = viewRegion();
  const width = Math.max(1, Math.round(region.w * quality));
  const height = Math.max(1, Math.round(region.h * quality));
  const camera = state.view.mode === 'camera'
    ? buildCameraObjectCamera(width, height)
    : buildOrbitCamera(width, height);
  const sorted = sceneEntriesForCamera(camera);

  const images = [];
  let compileMs = 0;
  let rasterMs = 0;
  let draws = 0;
  const gaps = new Set();
  for (const entry of sorted) {
    const topMesh = state.renderMode === 'rendered' && entry.object.materialHeightExpression && entry.object.materialRaster
      && ((entry.object.kind === 'cube' && entry.side === 'top')
        || (entry.object.kind === 'shape' && entry.object.materialRaster));
    const sideCacheable = entry.object.kind === 'cube' && entry.side !== 'top' && entry.object.materialSideScene;
    const plainCacheable = !entry.object.materialScene && !entry.object.materialRaster
      && !entry.object.materialHeight && !entry.object.materialHeightExpression && entry.object.kind !== 'cube';
    const cacheable = !topMesh && (sideCacheable || plainCacheable);
    const cacheKey = cacheable
      ? `${state.renderMode}|${width}x${height}|${camera.view.join(',')}|${entry.object.matrix.join(',')}|${entry.root.join(',')}|${entry.side || ''}|${entry.object.materialSideVersion || 0}`
      : '';
    const cacheStore = cacheable
      ? (entry.object.renderCacheMap || (entry.object.renderCacheMap = new Map()))
      : null;
    const cached = cacheStore ? cacheStore.get(cacheKey) : null;
    if (cached) {
      images.push({ object: entry.object, off: cached.canvas, depth: entry.depth });
      draws += cached.draws;
      continue;
    }

    let off = null;
    let entryDraws = 0;
    let entryCompile = 0;
    let entryRaster = 0;
    if (topMesh) {
      if (!entry.object.materialTopCanvas
        || entry.object.materialTopCanvas.width !== width
        || entry.object.materialTopCanvas.height !== height) {
        entry.object.materialTopCanvas = document.createElement('canvas');
        entry.object.materialTopCanvas.width = width;
        entry.object.materialTopCanvas.height = height;
      }
      off = entry.object.materialTopCanvas;
      const meshContext = off.getContext('2d');
      meshContext.clearRect(0, 0, width, height);
      drawTexturedTopMesh(meshContext, entry.object, entry, camera, entry.object.materialRaster, entry.object.materialHeightExpression);
      entryDraws = 1;
    } else {
      const hasCubeMaterial = entry.object.kind === 'cube'
        && state.renderMode === 'rendered' && (entry.object.materialScene || entry.object.materialSideScene);
      const scene = hasCubeMaterial
        ? (entry.side === 'top'
          ? (entry.object.materialScene || entry.object.materialSideScene || entry.scene)
          : (entry.object.materialSideScene || entry.object.materialScene || entry.scene))
        : sceneForObject(entry.object);
      const result = renderFrame(scene, {
        camera,
        width,
        height,
        background: null,
        rootPlacement: entry.root,
      });
      off = document.createElement('canvas');
      off.width = width;
      off.height = height;
      off.getContext('2d').putImageData(new ImageData(result.image.data, width, height), 0, 0);
      if (state.renderMode === 'rendered') {
        if (entry.object.kind !== 'shape' && entry.object.kind !== 'cube' && entry.object.materialRaster) {
          applyMaterialTint(off, entry.object.materialRaster, width, height);
        }
        if (!((entry.object.materialScene || entry.object.materialSideScene)
          && (entry.object.kind === 'shape' || entry.object.kind === 'cube'))) {
          applyRenderedLighting(off, width, height);
        }
      }
      entryDraws = result.compiled.commands.filter(
        (command) => command.op === 'fill' || command.op === 'image',
      ).length;
      entryCompile = result.timings.compile;
      entryRaster = result.timings.raster;
      for (const diagnostic of result.compiled.diagnostics) {
        if (diagnostic.feature && diagnostic.feature !== 'image') gaps.add(diagnostic.feature);
      }
    }

    if (cacheable) {
      if (cacheStore.size > 24) cacheStore.clear();
      cacheStore.set(cacheKey, { canvas: off, draws: entryDraws });
    }
    images.push({ object: entry.object, off, depth: entry.depth });
    compileMs += entryCompile;
    rasterMs += entryRaster;
    draws += entryDraws;
  }

  state.last = { region, camera, images, width, height };
  state.lastCamera = camera;
  state.lastRegion = region;
  state.renderMs = compileMs + rasterMs;
  paint();
  recordRenderedFrame();
  updateStats(draws, compileMs, rasterMs, gaps.size);
}

function paint() {
  const w = canvas.width;
  const h = canvas.height;
  ctx2d.setTransform(1, 0, 0, 1, 0, 0);
  drawBackground(w, h);
  if (!state.last) return;
  const { region, camera, images } = state.last;
  if (state.view.mode === 'orbit') {
    drawWorldGrid(camera, region);
    drawPageOutlines(camera, region);
    drawAxisGuides(camera, region);
    drawAxisGuideMarkers();
  } else {
    drawCameraMask(region);
    ctx2d.save();
    ctx2d.beginPath();
    ctx2d.rect(region.x, region.y, region.w, region.h);
    ctx2d.clip();
  }
  for (const image of images) {
    ctx2d.imageSmoothingEnabled = true;
    ctx2d.imageSmoothingQuality = 'high';
    ctx2d.globalAlpha = clamp(Number(image.object.opacity ?? 1), 0, 1);
    ctx2d.drawImage(image.off, region.x, region.y, region.w, region.h);
    ctx2d.globalAlpha = 1;
  }
  if (state.view.mode === 'orbit') drawCameraObject(camera, region);
  drawSelection(camera, region);
  drawAxisOriginMarker();
  drawAxisConstraint(camera, region);
  if (state.view.mode === 'camera') ctx2d.restore();
  drawAxisGizmo(camera);
}

function fillViewportBackground(context, w, h) {
  const background = context.createLinearGradient(0, 0, 0, h);
  background.addColorStop(0, '#16181d');
  background.addColorStop(1, '#0b0c0e');
  context.fillStyle = background;
  context.fillRect(0, 0, w, h);
  const glow = context.createRadialGradient(w * 0.58, h * 0.42, 0, w * 0.58, h * 0.42, Math.max(w, h) * 0.74);
  glow.addColorStop(0, 'rgba(58,72,108,0.16)');
  glow.addColorStop(1, 'rgba(58,72,108,0)');
  context.fillStyle = glow;
  context.fillRect(0, 0, w, h);
}

function drawBackground(w, h) {
  fillViewportBackground(ctx2d, w, h);
}

// --- image export -----------------------------------------------------------

const EXPORT_FORMATS = {
  png: { mime: 'image/png', extension: 'png', label: 'PNG', lossless: true },
  jpeg: { mime: 'image/jpeg', extension: 'jpg', label: 'JPEG', lossless: false },
  webp: { mime: 'image/webp', extension: 'webp', label: 'WebP', lossless: false },
};
const MAX_EXPORT_SIZE = 8192;

function nextFrame() {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

function validExportSize(value) {
  const size = Math.round(Number(value));
  return Number.isFinite(size) && size >= 1 && size <= MAX_EXPORT_SIZE ? size : null;
}

function paintExportBackground(context, width, height, background) {
  if (background === 'transparent') return;
  if (background === 'viewport') {
    fillViewportBackground(context, width, height);
    return;
  }
  context.fillStyle = background === 'black' ? '#000000' : '#ffffff';
  context.fillRect(0, 0, width, height);
}

function renderExportCanvas({ source = 'orbit', width, height, background = 'transparent' } = {}) {
  if (source !== 'orbit' && source !== 'camera') throw new Error('unknown camera');
  const w = validExportSize(width);
  const h = validExportSize(height);
  if (!w || !h) throw new Error(`size must be 1-${MAX_EXPORT_SIZE} px`);
  const camera = source === 'camera'
    ? buildCameraObjectCamera(w, h)
    : buildOrbitCamera(w, h);
  const out = document.createElement('canvas');
  out.width = w;
  out.height = h;
  const context = out.getContext('2d');
  paintExportBackground(context, w, h, background);

  let compileMs = 0;
  let rasterMs = 0;
  for (const entry of sceneEntriesForCamera(camera)) {
    const topMesh = state.renderMode === 'rendered' && entry.object.materialHeightExpression && entry.object.materialRaster
      && ((entry.object.kind === 'cube' && entry.side === 'top')
        || (entry.object.kind === 'shape' && entry.object.materialScene));
    const scene = topMesh
      ? (entry.object.materialSideScene || entry.scene)
      : entry.object.kind === 'cube'
        ? (state.renderMode === 'rendered' && entry.object.materialScene
          ? (entry.side === 'top' ? entry.object.materialScene : (entry.object.materialSideScene || entry.object.materialScene))
          : entry.scene)
        : sceneForObject(entry.object);
    const result = renderFrame(scene, {
      camera,
      width: w,
      height: h,
      background: null,
      rootPlacement: entry.root,
    });
    const off = document.createElement('canvas');
    off.width = w;
    off.height = h;
    off.getContext('2d').putImageData(new ImageData(result.image.data, w, h), 0, 0);
    if (topMesh) {
      drawTexturedTopMesh(off.getContext('2d'), entry.object, entry, camera, entry.object.materialRaster, entry.object.materialHeight);
    }
    if (state.renderMode === 'rendered') {
      if (entry.object.kind !== 'shape' && entry.object.kind !== 'cube' && entry.object.materialRaster) {
        applyMaterialTint(off, entry.object.materialRaster, w, h);
      }
      if (!(entry.object.materialScene && (entry.object.kind === 'shape' || entry.object.kind === 'cube'))) {
        applyRenderedLighting(off, w, h);
      }
    }
    context.globalAlpha = clamp(Number(entry.object.opacity ?? 1), 0, 1);
    context.drawImage(off, 0, 0);
    context.globalAlpha = 1;
    compileMs += result.timings.compile;
    rasterMs += result.timings.raster;
  }
  return { canvas: out, width: w, height: h, timings: { compile: compileMs, raster: rasterMs } };
}

function canvasToBlob(canvas, mime, quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('image encoder returned no data'));
    }, mime, quality);
  });
}

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error || new Error('could not read encoded image'));
    reader.readAsDataURL(blob);
  });
}

function exportFileName(options, format) {
  return `scene-${options.source}-${options.width}x${options.height}.${EXPORT_FORMATS[format].extension}`;
}

async function exportScene(options) {
  const format = EXPORT_FORMATS[options.format] || EXPORT_FORMATS.png;
  let background = options.background || 'transparent';
  if (format.mime === 'image/jpeg' && background === 'transparent') background = 'white';
  const started = performance.now();
  const rendered = renderExportCanvas({ ...options, background });
  const quality = format.lossless ? undefined : clamp(Number(options.quality) || 0.92, 0.01, 1);
  const blob = await canvasToBlob(rendered.canvas, format.mime, quality);
  const elapsed = performance.now() - started;
  return {
    blob,
    width: rendered.width,
    height: rendered.height,
    format: options.format || 'png',
    mime: format.mime,
    bytes: blob.size,
    background,
    timings: rendered.timings,
    elapsedMs: elapsed,
    fileName: exportFileName({ ...options, width: rendered.width, height: rendered.height }, options.format || 'png'),
  };
}

function downloadBlob(blob, fileName) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

function exportOptionsFromUI() {
  const format = EXPORT_FORMATS[exportFormat.value] ? exportFormat.value : 'png';
  const width = validExportSize(exportWidth.value);
  const height = validExportSize(exportHeight.value);
  if (!width || !height) throw new Error(`size must be 1-${MAX_EXPORT_SIZE} px`);
  let background = exportBackground.value;
  if (format === 'jpeg' && background === 'transparent') background = 'white';
  return {
    source: exportSource.value === 'camera' ? 'camera' : 'orbit',
    width,
    height,
    format,
    quality: clamp(Number(exportQuality.value) / 100, 0.01, 1),
    background,
  };
}

function syncExportSettings({ resetSize = false, sourceChanged = false } = {}) {
  const format = EXPORT_FORMATS[exportFormat.value] ? exportFormat.value : 'png';
  const supportsAlpha = format !== 'jpeg';
  const transparentOption = exportBackground.querySelector('option[value="transparent"]');
  if (transparentOption) transparentOption.disabled = !supportsAlpha;
  if (!supportsAlpha && exportBackground.value === 'transparent') exportBackground.value = 'white';
  exportQualityRow.hidden = format === 'png';
  exportQualityOutput.textContent = `${Math.round(Number(exportQuality.value))}%`;
  if (sourceChanged) {
    if (exportSource.value === 'camera') {
      exportWidth.value = String(state.camera.resolution[0]);
      exportHeight.value = String(state.camera.resolution[1]);
    } else {
      exportWidth.value = String(canvas.width);
      exportHeight.value = String(canvas.height);
    }
  } else if (resetSize) {
    exportWidth.value = String(canvas.width);
    exportHeight.value = String(canvas.height);
  }
  const width = validExportSize(exportWidth.value);
  const height = validExportSize(exportHeight.value);
  exportMeta.classList.remove('error');
  exportMeta.textContent = `${EXPORT_FORMATS[format].label} · ${width || '?'} × ${height || '?'} · ` +
    `${EXPORT_FORMATS[format].lossless ? 'lossless' : `${Math.round(Number(exportQuality.value))}% quality`}`;
}

function openExportPanel() {
  if (state.modal) confirmModal();
  exportSource.value = state.view.mode === 'camera' ? 'camera' : 'orbit';
  syncExportSettings({ sourceChanged: true });
  exportMeta.textContent = 'Editor guides are not included.';
  exportBackdrop.hidden = false;
  exportRunButton.disabled = false;
  exportRunButton.textContent = 'Export';
  exportOpenButton.setAttribute('aria-expanded', 'true');
  exportWidth.focus();
  exportWidth.select();
}

function closeExportPanel() {
  exportBackdrop.hidden = true;
  exportOpenButton.setAttribute('aria-expanded', 'false');
}

async function runExportFromUI() {
  if (exportBackdrop.hidden) return;
  let options;
  try {
    options = exportOptionsFromUI();
  } catch (error) {
    exportMeta.classList.add('error');
    exportMeta.textContent = error.message;
    return;
  }
  exportRunButton.disabled = true;
  exportRunButton.textContent = 'Rendering…';
  exportMeta.classList.remove('error');
  exportMeta.textContent = `Rendering ${options.width} × ${options.height}…`;
  await nextFrame();
  try {
    const result = await exportScene(options);
    downloadBlob(result.blob, result.fileName);
    badgeEl.textContent = `exported ${result.width}×${result.height} ` +
      `${EXPORT_FORMATS[result.format].label} · ${formatBytes(result.bytes)}`;
    closeExportPanel();
  } catch (error) {
    exportMeta.classList.add('error');
    exportMeta.textContent = error.message;
  } finally {
    exportRunButton.disabled = false;
    exportRunButton.textContent = 'Export';
  }
}

function formatBytes(bytes) {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

function toScreen(point, region, camera) {
  return [
    region.x + (point[0] * region.w) / camera.width,
    region.y + (point[1] * region.h) / camera.height,
  ];
}

const VIEW_SNAP_DURATION = 500;
let viewSnap = null;

function cancelViewSnap() {
  if (viewSnap && viewSnap.raf) cancelAnimationFrame(viewSnap.raf);
  viewSnap = null;
}

function requestFullRender() {
  // A low-quality animation frame may already be queued; upgrade that queue
  // instead of letting the minimum-quality rule leave the final snap soft.
  if (state.raf) {
    cancelAnimationFrame(state.raf);
    state.raf = null;
  }
  state.pendingQuality = null;
  requestRender(1);
}

function easeInOutCubic(t) {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

function animateViewSnap(apply, done) {
  cancelViewSnap();
  const snap = { raf: 0, start: performance.now() };
  viewSnap = snap;
  const step = (now) => {
    if (viewSnap !== snap) return;
    const raw = clamp((now - snap.start) / VIEW_SNAP_DURATION, 0, 1);
    apply(easeInOutCubic(raw));
    if (raw < 1) {
      requestRender(0.5);
      snap.raf = requestAnimationFrame(step);
    } else {
      viewSnap = null;
      if (done) done();
      requestFullRender();
    }
  };
  snap.raf = requestAnimationFrame(step);
}

function shortestAngle(from, to) {
  let delta = to - from;
  while (delta > 180) delta -= 360;
  while (delta < -180) delta += 360;
  return delta;
}

function quatFromMatrix(m) {
  const r00 = m[0]; const r10 = m[1]; const r20 = m[2];
  const r01 = m[4]; const r11 = m[5]; const r21 = m[6];
  const r02 = m[8]; const r12 = m[9]; const r22 = m[10];
  const trace = r00 + r11 + r22;
  let x; let y; let z; let w;
  if (trace > 0) {
    const s = Math.sqrt(trace + 1) * 2;
    w = 0.25 * s;
    x = (r21 - r12) / s;
    y = (r02 - r20) / s;
    z = (r10 - r01) / s;
  } else if (r00 > r11 && r00 > r22) {
    const s = Math.sqrt(1 + r00 - r11 - r22) * 2;
    w = (r21 - r12) / s;
    x = 0.25 * s;
    y = (r01 + r10) / s;
    z = (r02 + r20) / s;
  } else if (r11 > r22) {
    const s = Math.sqrt(1 + r11 - r00 - r22) * 2;
    w = (r02 - r20) / s;
    x = (r01 + r10) / s;
    y = 0.25 * s;
    z = (r12 + r21) / s;
  } else {
    const s = Math.sqrt(1 + r22 - r00 - r11) * 2;
    w = (r10 - r01) / s;
    x = (r02 + r20) / s;
    y = (r12 + r21) / s;
    z = 0.25 * s;
  }
  const len = Math.hypot(x, y, z, w) || 1;
  return [x / len, y / len, z / len, w / len];
}

function quatSlerp(a, b, t) {
  let bx = b[0]; let by = b[1]; let bz = b[2]; let bw = b[3];
  let cosine = a[0] * bx + a[1] * by + a[2] * bz + a[3] * bw;
  if (cosine < 0) {
    bx = -bx; by = -by; bz = -bz; bw = -bw;
    cosine = -cosine;
  }
  if (cosine > 0.9995) {
    const x = a[0] + (bx - a[0]) * t;
    const y = a[1] + (by - a[1]) * t;
    const z = a[2] + (bz - a[2]) * t;
    const w = a[3] + (bw - a[3]) * t;
    const len = Math.hypot(x, y, z, w) || 1;
    return [x / len, y / len, z / len, w / len];
  }
  const theta = Math.acos(clamp(cosine, -1, 1));
  const sinTheta = Math.sin(theta);
  const sa = Math.sin((1 - t) * theta) / sinTheta;
  const sb = Math.sin(t * theta) / sinTheta;
  return [
    a[0] * sa + bx * sb,
    a[1] * sa + by * sb,
    a[2] * sa + bz * sb,
    a[3] * sa + bw * sb,
  ];
}

function matrixFromQuatPosition(q, position) {
  const [x, y, z, w] = q;
  const xx = x * x; const yy = y * y; const zz = z * z;
  const xy = x * y; const xz = x * z; const yz = y * z;
  const xw = x * w; const yw = y * w; const zw = z * w;
  return [
    1 - 2 * (yy + zz), 2 * (xy + zw), 2 * (xz - yw), 0,
    2 * (xy - zw), 1 - 2 * (xx + zz), 2 * (yz + xw), 0,
    2 * (xz + yw), 2 * (yz - xw), 1 - 2 * (xx + yy), 0,
    position[0], position[1], position[2], 1,
  ];
}

function slerpDirection(a, b, t) {
  const na = normalize3(a);
  const nb = normalize3(b);
  const cosine = clamp(dot3(na, nb), -1, 1);
  if (cosine > 0.9995) return normalize3([
    na[0] + (nb[0] - na[0]) * t,
    na[1] + (nb[1] - na[1]) * t,
    na[2] + (nb[2] - na[2]) * t,
  ]);
  if (cosine < -0.9995) {
    // Opposite sides of a principal axis: rotate through a perpendicular so
    // the camera does not pass through the scene centre.
    let axis = normalize3([
      na[1] * 0 - na[2] * 1,
      na[2] * 0 - na[0] * 0,
      na[0] * 1 - na[1] * 0,
    ]);
    if (Math.hypot(axis[0], axis[1], axis[2]) < 1e-6) axis = [0, 0, 1];
    const angle = Math.PI * t;
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    return [
      na[0] * c + (axis[1] * na[2] - axis[2] * na[1]) * s,
      na[1] * c + (axis[2] * na[0] - axis[0] * na[2]) * s,
      na[2] * c + (axis[0] * na[1] - axis[1] * na[0]) * s,
    ];
  }
  const theta = Math.acos(cosine);
  const sinTheta = Math.sin(theta);
  const sa = Math.sin((1 - t) * theta) / sinTheta;
  const sb = Math.sin(t * theta) / sinTheta;
  return [
    na[0] * sa + nb[0] * sb,
    na[1] * sa + nb[1] * sb,
    na[2] * sa + nb[2] * sb,
  ];
}

function alignViewToAxis(axisIndex, sign) {
  const definition = AXIS_DEFS[axisIndex];
  if (!definition) return;
  const [ax, ay, az] = definition.axis;
  cancelViewSnap();
  if (state.view.mode === 'orbit') {
    // Eye offset from the target. buildOrbitCamera uses
    // [sin(yaw)cos(pitch), sin(pitch), -cos(yaw)cos(pitch)].
    const offset = [ax * sign, ay * sign, az * sign];
    const targetPitch = (Math.asin(clamp(offset[1], -1, 1)) * 180) / Math.PI;
    const targetYaw = (Math.atan2(offset[0], -offset[2]) * 180) / Math.PI;
    const startYaw = state.view.yaw;
    const startPitch = state.view.pitch;
    const deltaYaw = shortestAngle(startYaw, targetYaw);
    animateViewSnap((t) => {
      state.view.yaw = startYaw + deltaYaw * t;
      state.view.pitch = startPitch + (targetPitch - startPitch) * t;
    }, () => {
      state.view.yaw = targetYaw;
      state.view.pitch = targetPitch;
    });
  } else {
    // Looking through the camera object is still a navigation view: orbit the
    // camera around the scene centre at its current radius. Rotating in place
    // points the camera into empty space when it is not already centred.
    const { center, radius } = sceneBounds();
    const from = state.camera.matrix.slice();
    const fromPosition = positionOf(from);
    const fromVector = [
      fromPosition[0] - center[0],
      fromPosition[1] - center[1],
      fromPosition[2] - center[2],
    ];
    let distance = Math.hypot(fromVector[0], fromVector[1], fromVector[2]);
    if (distance < 1e-6) {
      distance = Math.max(radius * 2, 1);
      fromVector[2] = 1;
    }
    const toPosition = [
      center[0] + ax * sign * distance,
      center[1] + ay * sign * distance,
      center[2] + az * sign * distance,
    ];
    const forward = [-ax * sign, -ay * sign, -az * sign];
    const up = Math.abs(forward[1]) > 0.999
      ? (forward[1] < 0 ? [0, 0, 1] : [0, 0, -1])
      : [0, 1, 0];
    const targetMatrix = M4.invert(M4.lookAt(toPosition, center, up));
    const historyBefore = captureHistorySnapshot();
    const fromQuat = quatFromMatrix(from);
    const toQuat = quatFromMatrix(targetMatrix);
    const fromDirection = normalize3(fromVector);
    animateViewSnap((t) => {
      const direction = slerpDirection(fromDirection, forward, t);
      const position = [
        center[0] + direction[0] * distance,
        center[1] + direction[1] * distance,
        center[2] + direction[2] * distance,
      ];
      state.camera.matrix = matrixFromQuatPosition(
        quatSlerp(fromQuat, toQuat, t),
        position,
      );
      if (cameraSelected()) updateInspector();
    }, () => {
      state.camera.matrix = targetMatrix;
      updateInspector();
      pushHistory(historyBefore);
    });
  }
}

function gizmoHitAt(x, y) {
  let best = null;
  for (const hit of gizmoHits) {
    const distance = Math.hypot(hit.x - x, hit.y - y);
    if (distance > hit.radius) continue;
    if (!best || distance < best.distance - 0.1 ||
        (Math.abs(distance - best.distance) < 0.1 && hit.sign > 0 && best.hit.sign < 0)) {
      best = { hit, distance };
    }
  }
  return best ? best.hit : null;
}

function drawAxisOriginMarker() {
  if (state.view.mode !== 'orbit' || !state.axisOrigin) return;
  const [x, y] = state.axisOrigin;
  ctx2d.save();
  ctx2d.beginPath();
  ctx2d.moveTo(x - 4, y);
  ctx2d.lineTo(x + 4, y);
  ctx2d.moveTo(x, y - 4);
  ctx2d.lineTo(x, y + 4);
  ctx2d.lineWidth = 3;
  ctx2d.strokeStyle = 'rgba(13,14,16,0.9)';
  ctx2d.stroke();
  ctx2d.lineWidth = 1.2;
  ctx2d.strokeStyle = 'rgba(240,244,255,0.95)';
  ctx2d.stroke();
  ctx2d.restore();
}

function drawAxisGizmo(camera) {
  if (!camera || !axisGizmoCtx) return;
  const size = axisGizmoCanvas.clientWidth || 112;
  const dpr = Math.max(1, window.devicePixelRatio || 1);
  const pixels = Math.max(1, Math.round(size * dpr));
  if (axisGizmoCanvas.width !== pixels || axisGizmoCanvas.height !== pixels) {
    axisGizmoCanvas.width = pixels;
    axisGizmoCanvas.height = pixels;
  }
  const ctx = axisGizmoCtx;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, size, size);

  const cx = size / 2;
  const cy = size / 2;
  const radius = size * 0.30;
  const endpoints = [];
  for (let ai = 0; ai < AXIS_DEFS.length; ai++) {
    const definition = AXIS_DEFS[ai];
    for (const sign of [1, -1]) {
      const [ax, ay, az] = definition.axis;
      const wx = ax * sign;
      const wy = ay * sign;
      const wz = az * sign;
      const vx = camera.view[0] * wx + camera.view[4] * wy + camera.view[8] * wz;
      const vy = camera.view[1] * wx + camera.view[5] * wy + camera.view[9] * wz;
      const vz = camera.view[2] * wx + camera.view[6] * wy + camera.view[10] * wz;
      endpoints.push({
        ai, sign, definition,
        x: cx + vx * radius,
        y: cy - vy * radius,
        z: vz,
      });
    }
  }
  endpoints.sort((a, b) => a.z - b.z);

  ctx.beginPath();
  ctx.arc(cx, cy, radius + 7, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(13,14,16,0.30)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,0.06)';
  ctx.lineWidth = 1;
  ctx.stroke();

  for (const endpoint of endpoints) {
    const hovered = gizmoHover && gizmoHover.ai === endpoint.ai && gizmoHover.sign === endpoint.sign;
    const alpha = endpoint.sign > 0 ? 0.78 : 0.24;
    ctx.strokeStyle = endpoint.definition.color;
    ctx.globalAlpha = hovered ? 1 : alpha;
    ctx.lineWidth = hovered ? 2 : (endpoint.sign > 0 ? 1.5 : 1);
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(endpoint.x, endpoint.y);
    ctx.stroke();
    ctx.globalAlpha = 1;
  }

  gizmoHits = [];
  for (const endpoint of endpoints) {
    const hovered = gizmoHover && gizmoHover.ai === endpoint.ai && gizmoHover.sign === endpoint.sign;
    const positive = endpoint.sign > 0;
    const ball = (positive ? 7.5 : 4.5) + (hovered ? 1.5 : 0);
    ctx.beginPath();
    ctx.arc(endpoint.x, endpoint.y, ball, 0, Math.PI * 2);
    if (positive) {
      ctx.fillStyle = endpoint.definition.color;
      ctx.fill();
      ctx.strokeStyle = 'rgba(13,14,16,0.75)';
      ctx.lineWidth = 1.5;
      ctx.stroke();
    } else {
      ctx.fillStyle = '#141518';
      ctx.fill();
      ctx.strokeStyle = endpoint.definition.color;
      ctx.globalAlpha = 0.55;
      ctx.lineWidth = 1.2;
      ctx.stroke();
      ctx.globalAlpha = 1;
    }
    if (positive) {
      const dx = endpoint.x - cx;
      const dy = endpoint.y - cy;
      const len = Math.hypot(dx, dy);
      const ox = len > 5 ? dx / len : 1;
      const oy = len > 5 ? dy / len : 0;
      ctx.font = '600 11px ui-sans-serif, system-ui, sans-serif';
      ctx.textAlign = ox > 0.35 ? 'left' : ox < -0.35 ? 'right' : 'center';
      ctx.textBaseline = 'middle';
      const tx = endpoint.x + ox * 10;
      const ty = endpoint.y + oy * 10;
      ctx.lineWidth = 3;
      ctx.strokeStyle = 'rgba(13,14,16,0.85)';
      ctx.strokeText(endpoint.definition.label, tx, ty);
      ctx.fillStyle = endpoint.definition.color;
      ctx.fillText(endpoint.definition.label, tx, ty);
    }
    gizmoHits.push({
      ai: endpoint.ai,
      sign: endpoint.sign,
      x: endpoint.x,
      y: endpoint.y,
      radius: ball + 6,
    });
  }
}

function drawWorldGrid(camera, region) {
  const target = state.view.mode === 'camera' ? sceneBounds().center : state.view.target;
  const eye = camera.eye || [0, 0, 0];
  const cameraDistance = Math.max(1, Math.hypot(
    eye[0] - target[0], eye[1] - target[1], eye[2] - target[2],
  ));
  const toTarget = [target[0] - eye[0], target[1] - eye[1], target[2] - eye[2]];
  const toTargetLength = Math.max(1e-6, Math.hypot(...toTarget));
  const forward = toTarget.map((component) => component / toTargetLength);
  const forwardY = Math.abs(forward[1]);
  const center = [target[0], target[1], target[2]];
  // Blender fades floor-plane content out as the view approaches the horizon.
  // Keep a floor so the lattice remains readable instead of disappearing at a
  // perfectly level camera.
  const floorFade = 0.82 + 0.18 * (1 - Math.pow(1 - forwardY, 3));
  let viewSpan;
  if (camera.type === 'orthographic') {
    const height = state.view.mode === 'camera'
      ? state.camera.orthoHeight
      : state.view.orthoHeight / Math.max(state.view.zoom, 1e-6);
    viewSpan = Math.max(height * 3, 100);
  } else {
    const half = Math.min(rad(camera.fov) / 2, rad(80));
    viewSpan = Math.max(cameraDistance * Math.tan(half) * 6, 100);
  }
  // A finite grid patch is centred on the view target. Its level coarsens as
  // the view pulls back, so the patch covers the viewport with a bounded
  // number of lines instead of turning into an unbounded screen fill. Lines
  // stay on world multiples within a level, so the lattice never slides.
  // Each line fades between its own endpoints: the fade belongs to the grid
  // and rotates with it when the orbit camera moves, rather than staying
  // pinned to the viewport centre.
  const radius = Math.max(cameraDistance + viewSpan * 1.5, state.sceneRadius * 2);
  const sceneStep = niceStep(Math.max(state.sceneRadius * 2, 100) / 16);
  const step = niceStep(Math.max(sceneStep, radius / 180));
  const halfLines = clamp(Math.ceil(radius / step), 24, 400);
  const verticalLines = halfLines;
  const extent = step * halfLines;
  const vertical = extent;
  // Axis guides are world axes, not view-target axes. They stay at the world
  // origin so panning reveals their position instead of dragging them along.
  // Their finite length follows the same extent as the lattice and fades at
  // the ends, so a perspective view never draws them off to infinity.
  state.axisGuide = { center: [0, 0, 0], viewSpan, extent };
  state.gridDebug = { center: [...center], step, extent, halfLines, radius, floorFade };
  const identity = M4.identity();
  const anchorX = Math.round(center[0] / step) * step;
  const anchorY = Math.round(center[1] / step) * step;
  const anchorZ = Math.round(center[2] / step) * step;
  const stride = halfLines > 160 ? 10 : halfLines > 120 ? 5 : halfLines > 60 ? 2 : 1;
  const zStride = verticalLines > 140 ? 10 : verticalLines > 100 ? 5 : verticalLines > 50 ? 2 : 1;
  const majorAt = (index) => index % 5 === 0;

  const rgbaParts = (color) => {
    const match = /rgba?\(([^)]+)\)/.exec(color);
    if (!match) return { rgb: [210, 220, 255], alpha: 1 };
    const values = match[1].split(',').map(Number);
    return { rgb: values.slice(0, 3), alpha: values[3] ?? 1 };
  };
  // The fade is a radial fog centred on the nearest floor point below the
  // orbit camera, not on the origin and not on the eye itself. The lattice
  // stays world-anchored; only the opacity field follows the orbit. The outer
  // radius stays inside the generated patch so a line never ends at full alpha
  // on screen.
  const gridEye = camera.eye || [0, 0, 0];
  // The fade is centred on the point of the floor directly below the orbit
  // camera, not on the camera itself and not on the world origin. This is the
  // nearest floor point to the orbit camera, which is what keeps full alpha
  // around the viewer when the view is panned far from the origin.
  const fadeCenter = [gridEye[0], 0, gridEye[2]];
  const fadeOuter = Math.max(cameraDistance * 2.5, viewSpan * 0.9, radius * 0.72);
  const fadeInner = Math.max(cameraDistance * 0.6, fadeOuter * 0.34);
  state.axisGuide.fadeCenter = [...fadeCenter];
  state.axisGuide.fadeInner = fadeInner;
  state.axisGuide.fadeOuter = fadeOuter;
  state.gridDebug.fadeCenter = [...fadeCenter];
  state.gridDebug.fadeInner = fadeInner;
  state.gridDebug.fadeOuter = fadeOuter;
  state.gridDebug.eye = [...gridEye];
  const distanceAt = (point) => Math.hypot(
    fadeCenter[0] - point[0], fadeCenter[1] - point[1], fadeCenter[2] - point[2],
  );
  const distanceFade = (point) => {
    const t = clamp((fadeOuter - distanceAt(point)) / (fadeOuter - fadeInner), 0, 1);
    return t * t * (3 - 2 * t);
  };
  const line = (a, b, color, offset = 0, alphaScale = 1) => {
    const { rgb, alpha } = rgbaParts(color);
    // Canvas linear gradients collapse when their endpoints project far outside
    // the viewport, which silently removes the whole lattice at some camera
    // angles. Constant-alpha pieces are deterministic at every camera angle.
    const segments = 12;
    for (let i = 0; i < segments; i++) {
      const t0 = i / segments;
      const t1 = (i + 1) / segments;
      const p0 = [
        a[0] + (b[0] - a[0]) * t0,
        a[1] + (b[1] - a[1]) * t0,
        a[2] + (b[2] - a[2]) * t0,
      ];
      const p1 = [
        a[0] + (b[0] - a[0]) * t1,
        a[1] + (b[1] - a[1]) * t1,
        a[2] + (b[2] - a[2]) * t1,
      ];
      const mid = [(p0[0] + p1[0]) / 2, (p0[1] + p1[1]) / 2, (p0[2] + p1[2]) / 2];
      const profile = distanceFade(mid);
      ctx2d.strokeStyle = `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${alpha * alphaScale * profile})`;
      strokeWorldLine(p0, p1, identity, camera, region, offset);
    }
  };

  // The three planes stay at x=0, y=0 and z=0. Only the generated line range
  // follows the view target. Each line fades at its own world endpoints; the
  // fade is therefore part of the grid, not a screen-space overlay fixed to
  // the viewport centre. Axis guides are separate and stay at the world origin.

  // XY backdrop: z = 0. This is the artwork plane, not the ground.
  if (state.gridBackdrop) {
    ctx2d.lineWidth = 1;
    for (let i = -halfLines; i <= halfLines; i++) {
      if (i % stride !== 0) continue;
      const color = majorAt(i) ? 'rgba(210,220,255,0.20)' : 'rgba(210,220,255,0.085)';
      const y = anchorY + i * step;
      const x = anchorX + i * step;
      line([anchorX - extent, y, 0], [anchorX + extent, y, 0], color);
      line([x, anchorY - extent, 0], [x, anchorY + extent, 0], color);
    }
  }

  // Horizontal floor: y = 0. This is the ground plane in Y-up space.
  if (state.gridFloor) {
    // XZ plane: y = 0.
    ctx2d.lineWidth = 0.85;
    for (let i = -halfLines; i <= halfLines; i++) {
      if (i % stride !== 0) continue;
      const color = majorAt(i) ? 'rgba(210,220,255,0.20)' : 'rgba(210,220,255,0.085)';
      const x = anchorX + i * step;
      line([x, 0, anchorZ - vertical], [x, 0, anchorZ + vertical], color, 0, floorFade);
    }
    for (let k = -verticalLines; k <= verticalLines; k++) {
      if (k % zStride !== 0) continue;
      const color = majorAt(k) ? 'rgba(210,220,255,0.20)' : 'rgba(210,220,255,0.085)';
      const z = anchorZ + k * step;
      line([anchorX - extent, 0, z], [anchorX + extent, 0, z], color, 0, floorFade);
    }
  }

  if (state.gridSide) {
    // YZ wall: x = 0.
    for (let i = -halfLines; i <= halfLines; i++) {
      if (i % stride !== 0) continue;
      const color = majorAt(i) ? 'rgba(210,220,255,0.055)' : 'rgba(210,220,255,0.022)';
      const y = anchorY + i * step;
      line([0, y, anchorZ - vertical], [0, y, anchorZ + vertical], color);
    }
    for (let k = -verticalLines; k <= verticalLines; k++) {
      if (k % zStride !== 0) continue;
      const color = majorAt(k) ? 'rgba(210,220,255,0.055)' : 'rgba(210,220,255,0.022)';
      const z = anchorZ + k * step;
      line([0, anchorY - extent, z], [0, anchorY + extent, z], color);
    }
  }



}

function axisEdgeGradient(rgb, alpha, region) {
  const cx = region.x + region.w / 2;
  const cy = region.y + region.h / 2;
  const radius = Math.max(1, Math.hypot(region.w / 2, region.h / 2));
  const gradient = ctx2d.createRadialGradient(cx, cy, radius * 0.16, cx, cy, radius * 1.02);
  const color = (a) => `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${a})`;
  gradient.addColorStop(0, color(alpha));
  gradient.addColorStop(0.56, color(alpha));
  gradient.addColorStop(0.78, color(alpha * 0.42));
  gradient.addColorStop(1, color(0));
  return gradient;
}

function projectAxisScreenPoint(origin, direction, t, camera, region) {
  const m = camera.view;
  const x = origin[0] + direction[0] * t;
  const y = origin[1] + direction[1] * t;
  const z = origin[2] + direction[2] * t;
  const vx = m[0] * x + m[4] * y + m[8] * z + m[12];
  const vy = m[1] * x + m[5] * y + m[9] * z + m[13];
  const vz = m[2] * x + m[6] * y + m[10] * z + m[14];
  if (vz <= camera.near) return null;
  const point = camera.projectView(vx, vy, vz);
  if (!Number.isFinite(point[0]) || !Number.isFinite(point[1])) return null;
  return toScreen(point, region, camera);
}

function drawAxisGuides(camera, region) {
  const guide = state.axisGuide;
  if (!guide) return;
  const { center, viewSpan, extent } = guide;
  state.axisMarkers = [];
  state.axisDebug = [];
  state.axisOrigin = null;
  const originZ = camera.view[14];
  if (originZ > camera.near) {
    const projectedOrigin = camera.projectView(camera.view[12], camera.view[13], originZ);
    if (Number.isFinite(projectedOrigin[0]) && Number.isFinite(projectedOrigin[1])) {
      const screenOrigin = toScreen(projectedOrigin, region, camera);
      if (screenOrigin[0] >= region.x && screenOrigin[0] <= region.x + region.w &&
          screenOrigin[1] >= region.y && screenOrigin[1] <= region.y + region.h) {
        state.axisOrigin = screenOrigin;
      }
    }
  }
  ctx2d.save();
  ctx2d.lineWidth = 1.55;
  // Axis guides sit above the grid but below the artwork and selection, so
  // they never paint over scene objects.
  if (camera.nearClip !== false) {
    const origin = projectAxisScreenPoint(center, [0, 0, 0], 0, camera, region);
    if (!origin) {
      ctx2d.restore();
      return;
    }
    const eye = camera.eye || [0, 0, 0];
    const originDistance = Math.max(1, Math.hypot(
      eye[0] - center[0], eye[1] - center[1], eye[2] - center[2],
    ));
    // Keep the axes long enough to cross the whole floor fade field. If the
    // line stops near the origin its taper reads as an origin-centred fade,
    // even when the alpha field itself is centred under the camera. Let the
    // radial profile reach zero before the finite world endpoint instead.
    const span = Math.max(
      1,
      extent || viewSpan,
      viewSpan * 1.5,
      originDistance * 2.2,
      (guide.fadeOuter || viewSpan) * 1.15,
    );
    const guides = [
      [[255, 112, 112], 0.82, [1, 0, 0]],
      [[124, 236, 136], 0.82, [0, 1, 0]],
      [[118, 178, 255], 0.90, [0, 0, 1]],
    ];
    for (const [rgb, alpha, direction] of guides) {
      let length = 0;
      const guideCenter = guide.fadeCenter || [eye[0], 0, eye[2]];
      const fadeInner = guide.fadeInner || viewSpan * 0.34;
      const fadeOuter = guide.fadeOuter || viewSpan * 0.9;
      const fadeAt = (point) => {
        const d = Math.hypot(
          point[0] - guideCenter[0], point[1] - guideCenter[1], point[2] - guideCenter[2],
        );
        const t = clamp((fadeOuter - d) / Math.max(1e-6, fadeOuter - fadeInner), 0, 1);
        return t * t * (3 - 2 * t);
      };
      for (const sign of [1, -1]) {
        const end = projectAxisScreenPoint(center, direction, span * sign, camera, region);
        if (end) {
          length = Math.max(length, Math.hypot(end[0] - origin[0], end[1] - origin[1]));
        }
        // Draw both half-axes in short pieces using the same radial fade field
        // as the lattice. A projected endpoint can be behind the near plane
        // while the nearer part of this half-axis is still visible, so never
        // skip the whole half just because the endpoint projection is null.
        const steps = 48;
        for (let step = 0; step < steps; step++) {
          const t0 = step / steps;
          const t1 = (step + 1) / steps;
          const w0 = [
            center[0] + direction[0] * span * sign * t0,
            center[1] + direction[1] * span * sign * t0,
            center[2] + direction[2] * span * sign * t0,
          ];
          const w1 = [
            center[0] + direction[0] * span * sign * t1,
            center[1] + direction[1] * span * sign * t1,
            center[2] + direction[2] * span * sign * t1,
          ];
          const mid = [(w0[0] + w1[0]) / 2, (w0[1] + w1[1]) / 2, (w0[2] + w1[2]) / 2];
          const profile = fadeAt(mid);
          ctx2d.strokeStyle = `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${alpha * profile})`;
          strokeWorldLine(w0, w1, M4.identity(), camera, region, 0);
        }
      }
      state.axisDebug.push({ direction, length, mid: origin });
      const color = `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${alpha})`;
      if (length < 7) {
        state.axisMarkers.push({ color, x: origin[0], y: origin[1] });
      }
    }
  } else {
    const extent = Math.max(viewSpan, 100);
    ctx2d.strokeStyle = axisEdgeGradient([255, 112, 112], 0.82, region);
    strokeWorldLine([center[0] - extent, center[1], center[2]], [center[0] + extent, center[1], center[2]], M4.identity(), camera, region, 0);
    ctx2d.strokeStyle = axisEdgeGradient([124, 236, 136], 0.82, region);
    strokeWorldLine([center[0], center[1] - extent, center[2]], [center[0], center[1] + extent, center[2]], M4.identity(), camera, region, 0);
    ctx2d.strokeStyle = axisEdgeGradient([118, 178, 255], 0.90, region);
    strokeWorldLine([center[0], center[1], center[2] - extent], [center[0], center[1], center[2] + extent], M4.identity(), camera, region, 0);
  }
  ctx2d.restore();
}

function drawAxisGuideMarkers() {
  if (!state.axisMarkers.length) return;
  const count = state.axisMarkers.length;
  ctx2d.save();
  state.axisMarkers.forEach((marker, index) => {
    const y = marker.y + (index - (count - 1) / 2) * 11;
    ctx2d.beginPath();
    ctx2d.arc(marker.x, y, 5.5, 0, Math.PI * 2);
    ctx2d.fillStyle = marker.color;
    ctx2d.fill();
    ctx2d.lineWidth = 2;
    ctx2d.strokeStyle = 'rgba(13,14,16,0.9)';
    ctx2d.stroke();
    ctx2d.beginPath();
    ctx2d.arc(marker.x, y, 1.4, 0, Math.PI * 2);
    ctx2d.fillStyle = 'rgba(13,14,16,0.8)';
    ctx2d.fill();
  });
  ctx2d.restore();
}

function strokeWorldLine(a, b, world, camera, region, offsetPx = 0) {
  const m = M4.multiply(camera.view, world);
  let va = M4.transform(m, a[0], a[1], a[2]);
  let vb = M4.transform(m, b[0], b[1], b[2]);
  const clipZ = camera.near + 1e-6;
  if (camera.nearClip !== false) {
    if (va[2] <= clipZ && vb[2] <= clipZ) return false;
    // An "infinite" grid line often has one endpoint behind the camera. Clip
    // the segment to the near plane instead of discarding it, or the entire
    // grid disappears once its extent exceeds the camera distance.
    if (va[2] <= clipZ) {
      const t = (clipZ - va[2]) / (vb[2] - va[2]);
      va = [va[0] + (vb[0] - va[0]) * t, va[1] + (vb[1] - va[1]) * t, clipZ];
    } else if (vb[2] <= clipZ) {
      const t = (clipZ - vb[2]) / (va[2] - vb[2]);
      vb = [vb[0] + (va[0] - vb[0]) * t, vb[1] + (va[1] - vb[1]) * t, clipZ];
    }
  }
  const p0 = camera.projectView(va[0], va[1], va[2]);
  const p1 = camera.projectView(vb[0], vb[1], vb[2]);
  if (!Number.isFinite(p0[0]) || !Number.isFinite(p0[1]) ||
      !Number.isFinite(p1[0]) || !Number.isFinite(p1[1])) return false;
  let s0 = toScreen(p0, region, camera);
  let s1 = toScreen(p1, region, camera);
  if (offsetPx) {
    // Canonicalise endpoint order before taking the perpendicular. Opposite
    // screen directions would otherwise flip the offset normal and move two
    // overlapping axes onto the same side of the line again.
    if (s0[0] > s1[0] + 1e-6 || (Math.abs(s0[0] - s1[0]) <= 1e-6 && s0[1] > s1[1])) {
      const swap = s0; s0 = s1; s1 = swap;
    }
    const dx = s1[0] - s0[0];
    const dy = s1[1] - s0[1];
    const length = Math.hypot(dx, dy);
    if (length > 1e-6) {
      const nx = (-dy / length) * offsetPx;
      const ny = (dx / length) * offsetPx;
      s0 = [s0[0] + nx, s0[1] + ny];
      s1 = [s1[0] + nx, s1[1] + ny];
    }
  }
  ctx2d.beginPath();
  ctx2d.moveTo(s0[0], s0[1]);
  ctx2d.lineTo(s1[0], s1[1]);
  ctx2d.stroke();
  return true;
}

function projectWorld(point, world, camera) {
  const m = M4.multiply(camera.view, world);
  const v = [
    m[0] * point[0] + m[4] * point[1] + m[8] * point[2] + m[12],
    m[1] * point[0] + m[5] * point[1] + m[9] * point[2] + m[13],
    m[2] * point[0] + m[6] * point[1] + m[10] * point[2] + m[14],
  ];
  if (camera.nearClip !== false && !(v[2] > camera.near)) return null;
  const s = camera.projectView(v[0], v[1], v[2]);
  return Number.isFinite(s[0]) && Number.isFinite(s[1]) ? s : null;
}

function drawPageOutlines(camera, region) {
  for (const object of state.objects) {
    const corners = objectCorners(object, camera)
      .map((point) => projectWorld(point, M4.identity(), camera))
      .filter(Boolean)
      .map((point) => toScreen(point, region, camera));
    if (corners.length < 3) continue;
    const active = state.selectedIds.includes(object.id);
    ctx2d.beginPath();
    ctx2d.moveTo(corners[0][0], corners[0][1]);
    for (let i = 1; i < corners.length; i++) ctx2d.lineTo(corners[i][0], corners[i][1]);
    ctx2d.closePath();
    ctx2d.fillStyle = active ? 'rgba(91,140,255,0.055)' : 'rgba(255,255,255,0.018)';
    ctx2d.fill();
    ctx2d.strokeStyle = active ? 'rgba(91,140,255,0.65)' : 'rgba(210,220,255,0.20)';
    ctx2d.lineWidth = 1;
    ctx2d.stroke();
  }
}

function drawCameraMask(region) {
  ctx2d.fillStyle = 'rgba(0,0,0,0.28)';
  ctx2d.fillRect(0, 0, canvas.width, region.y);
  ctx2d.fillRect(0, region.y + region.h, canvas.width, canvas.height - region.y - region.h);
  ctx2d.fillRect(0, region.y, region.x, region.h);
  ctx2d.fillRect(region.x + region.w, region.y, canvas.width - region.x - region.w, region.h);
  ctx2d.strokeStyle = 'rgba(210,220,255,0.26)';
  ctx2d.lineWidth = 1;
  ctx2d.strokeRect(region.x + 0.5, region.y + 0.5, region.w - 1, region.h - 1);
}

function drawCameraObject(camera, region) {
  const matrix = state.camera.matrix;
  const position = positionOf(matrix);
  const right = normalize3([matrix[0], matrix[1], matrix[2]]);
  const up = normalize3([matrix[4], matrix[5], matrix[6]]);
  const forward = normalize3([matrix[8], matrix[9], matrix[10]]);
  const depth = Math.max(state.sceneRadius * 0.28, 24);
  const halfH = depth * Math.tan(rad(state.camera.fov) / 2);
  const halfW = halfH * (state.camera.resolution[0] / Math.max(state.camera.resolution[1], 1));
  const corners = [
    [1, 1], [1, -1], [-1, -1], [-1, 1],
  ].map(([sx, sy]) => [
    position[0] + forward[0] * depth + right[0] * halfW * sx + up[0] * halfH * sy,
    position[1] + forward[1] * depth + right[1] * halfW * sx + up[1] * halfH * sy,
    position[2] + forward[2] * depth + right[2] * halfW * sx + up[2] * halfH * sy,
  ]);
  const apex = projectWorld(position, M4.identity(), camera);
  const projected = corners.map((point) => projectWorld(point, M4.identity(), camera));
  if (!apex || projected.some((point) => !point)) return;
  const active = cameraSelected();
  ctx2d.strokeStyle = active ? '#5b8cff' : 'rgba(201,168,91,0.36)';
  ctx2d.lineWidth = active ? 1.4 : 1;
  const a = toScreen(apex, region, camera);
  const p = projected.map((point) => toScreen(point, region, camera));
  for (const corner of p) {
    ctx2d.beginPath();
    ctx2d.moveTo(a[0], a[1]);
    ctx2d.lineTo(corner[0], corner[1]);
    ctx2d.stroke();
  }
  ctx2d.beginPath();
  ctx2d.moveTo(p[0][0], p[0][1]);
  for (let i = 1; i < p.length; i++) ctx2d.lineTo(p[i][0], p[i][1]);
  ctx2d.closePath();
  ctx2d.stroke();
  ctx2d.fillStyle = active ? '#5b8cff' : 'rgba(201,168,91,0.85)';
  ctx2d.fillRect(a[0] - 3, a[1] - 3, 6, 6);
}

function drawSelection(camera, region) {
  const objects = selectedObjects();
  const primary = selectedObject();
  for (const object of objects) {
    const corners = objectCorners(object, camera)
      .map((point) => projectWorld(point, M4.identity(), camera))
      .filter(Boolean)
      .map((point) => toScreen(point, region, camera));
    if (corners.length < 3) continue;
    const xs = corners.map((point) => point[0]);
    const ys = corners.map((point) => point[1]);
    const pad = 3;
    const x0 = Math.min(...xs) - pad;
    const y0 = Math.min(...ys) - pad;
    const x1 = Math.max(...xs) + pad;
    const y1 = Math.max(...ys) + pad;
    ctx2d.strokeStyle = object === primary ? '#5b8cff' : 'rgba(91,140,255,0.55)';
    ctx2d.lineWidth = 1.25;
    ctx2d.strokeRect(x0, y0, x1 - x0, y1 - y0);
    if (object !== primary) continue;
    ctx2d.fillStyle = '#5b8cff';
    const arm = 5;
    for (const [x, y] of [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]) {
      ctx2d.fillRect(x - arm / 2, y - arm / 2, arm, arm);
    }
  }
}

function drawAxisConstraint(camera, region) {
  if (!state.modal || !state.modal.axis) return;
  const axis = axisVector(state.modal.axis);
  const pivot = state.modal.pivot;
  const span = state.sceneRadius * 1.2;
  const a = [
    pivot[0] - axis[0] * span,
    pivot[1] - axis[1] * span,
    pivot[2] - axis[2] * span,
  ];
  const b = [
    pivot[0] + axis[0] * span,
    pivot[1] + axis[1] * span,
    pivot[2] + axis[2] * span,
  ];
  const p0 = projectWorld(a, M4.identity(), camera);
  const p1 = projectWorld(b, M4.identity(), camera);
  if (!p0 || !p1) return;
  const s0 = toScreen(p0, region, camera);
  const s1 = toScreen(p1, region, camera);
  ctx2d.strokeStyle = AXIS_COLORS[state.modal.axis];
  ctx2d.lineWidth = 1.6;
  ctx2d.beginPath();
  ctx2d.moveTo(s0[0], s0[1]);
  ctx2d.lineTo(s1[0], s1[1]);
  ctx2d.stroke();
}

function niceStep(raw) {
  const power = 10 ** Math.floor(Math.log10(Math.max(raw, 1e-9)));
  const value = raw / power;
  const snapped = value >= 5 ? 5 : value >= 2 ? 2 : 1;
  return snapped * power;
}

// --- picking ---------------------------------------------------------------

function pickAt(event) {
  if (!state.lastCamera || !state.last) return;
  const rect = canvas.getBoundingClientRect();
  const region = state.lastRegion;
  const cssX = event.clientX - rect.left;
  const cssY = event.clientY - rect.top;
  if (state.view.mode === 'camera' &&
      (cssX < region.x || cssX > region.x + region.w || cssY < region.y || cssY > region.y + region.h)) {
    return;
  }
  const camera = state.lastCamera;
  const px = ((cssX - region.x) * camera.width) / region.w;
  const py = ((cssY - region.y) * camera.height) / region.h;

  if (state.view.mode === 'orbit') {
    const cameraPoint = projectWorld(positionOf(state.camera.matrix), M4.identity(), camera);
    if (cameraPoint) {
      const screen = toScreen(cameraPoint, region, camera);
      if (Math.hypot(screen[0] - cssX, screen[1] - cssY) < 16) {
        selectCamera({ additive: event.shiftKey || event.metaKey || event.ctrlKey });
        return;
      }
    }
  }

  let best = null;
  for (const object of state.objects) {
    const root = objectRoot(object, camera);
    const unproject = planeUnprojector(camera, root);
    const point = unproject ? unproject(px, py) : null;
    if (!point) continue;
    const [uw, uh] = object.size;
    if (point[0] < 0 || point[0] > uw || point[1] < 0 || point[1] > uh) continue;
    const depth = planeDepth(root, camera);
    if (!best || depth < best.depth) best = { object, depth };
  }
  const additive = event.shiftKey || event.metaKey || event.ctrlKey;
  if (best) selectObject(best.object.id, { additive });
  else if (!additive) clearSelection();
}

// --- modal transforms ------------------------------------------------------

function cameraBasis(camera) {
  const inv = M4.invert(camera.view);
  if (!inv) return { right: [1, 0, 0], up: [0, 1, 0], forward: [0, 0, 1] };
  return {
    right: [inv[0], inv[1], inv[2]],
    up: [inv[4], inv[5], inv[6]],
    forward: [inv[8], inv[9], inv[10]],
  };
}

function worldPerPixelAt(camera, point, region) {
  const viewZ = Math.max(viewZOf(camera, point), 1e-3);
  if (camera.type === 'orthographic') {
    return 1 / Math.max((camera.scale * region.w) / camera.width, 1e-9);
  }
  if (camera.type === 'fisheye') {
    const radius = Math.min(region.w, region.h) / 2;
    return (viewZ * (rad(camera.fov) / 2)) / Math.max(radius, 1e-9);
  }
  return (2 * Math.tan(rad(camera.fov) / 2) * viewZ) / Math.max(region.w, 1);
}

function grabDelta(camera, pivot, axis, dx, dy, region) {
  if (axis) {
    const direction = axisVector(axis);
    const p0 = projectWorld(pivot, M4.identity(), camera);
    const p1 = projectWorld([
      pivot[0] + direction[0],
      pivot[1] + direction[1],
      pivot[2] + direction[2],
    ], M4.identity(), camera);
    if (p0 && p1) {
      const sx = ((p1[0] - p0[0]) * region.w) / camera.width;
      const sy = ((p1[1] - p0[1]) * region.h) / camera.height;
      const denominator = sx * sx + sy * sy;
      if (denominator > 1e-6) {
        const amount = (dx * sx + dy * sy) / denominator;
        return [direction[0] * amount, direction[1] * amount, direction[2] * amount];
      }
    }
    const amount = -dy * worldPerPixelAt(camera, pivot, region);
    return [direction[0] * amount, direction[1] * amount, direction[2] * amount];
  }
  const basis = cameraBasis(camera);
  const wpp = worldPerPixelAt(camera, pivot, region);
  return [
    basis.right[0] * dx * wpp - basis.up[0] * dy * wpp,
    basis.right[1] * dx * wpp - basis.up[1] * dy * wpp,
    basis.right[2] * dx * wpp - basis.up[2] * dy * wpp,
  ];
}

function startModal(action) {
  cancelViewSnap();
  const cameraMode = cameraSelected();
  const objects = cameraMode ? [] : selectedObjects();
  const object = cameraMode ? null : selectedObject();
  if (!objects.length && !cameraMode) return;
  const matrix = object ? object.matrix : state.camera.matrix;
  const pivot = objects.length > 1
    ? objectsWorldBounds(objects).center
    : positionOf(matrix);
  state.modal = {
    action,
    axis: null,
    kind: cameraMode ? 'camera' : 'object',
    objectIds: objects.map((entry) => entry.id),
    startMatrices: Object.fromEntries(objects.map((entry) => [entry.id, entry.matrix.slice()])),
    startMatrix: matrix.slice(),
    startFov: state.camera.fov,
    startPointer: { x: state.pointer.x, y: state.pointer.y },
    pivot,
    historyBefore: captureHistorySnapshot(),
  };
  canvas.classList.add('modal');
  updateModalHud();
}

function updateModal(event) {
  const modal = state.modal;
  if (!modal || !state.lastCamera || !state.lastRegion) return;
  const dx = event.clientX - modal.startPointer.x;
  const dy = event.clientY - modal.startPointer.y;
  const camera = state.lastCamera;
  const region = state.lastRegion;
  const object = modal.kind === 'object'
    ? state.objects.find((entry) => entry.id === state.selected?.id)
    : null;
  let nextMatrix = object ? object.matrix : state.camera.matrix;
  const snapping = Boolean(event.ctrlKey || event.metaKey);
  modal.snapping = snapping;
  let groupTransform = null;

  if (modal.action === 'grab') {
    let delta = grabDelta(camera, modal.pivot, modal.axis, dx, dy, region);
    if (snapping) delta = delta.map((value) => snapToStep(value, SNAP_STEP.grab));
    groupTransform = M4.translate(delta[0], delta[1], delta[2]);
  } else if (modal.action === 'rotate') {
    const axis = modal.axis
      ? axisVector(modal.axis)
      : cameraBasis(camera).forward;
    let angle = -dx * 0.5;
    if (snapping) angle = snapToStep(angle, SNAP_STEP.rotate);
    groupTransform = M4.multiply(
      M4.multiply(M4.translate(modal.pivot[0], modal.pivot[1], modal.pivot[2]),
        axisAngle(axis, angle)),
      M4.translate(-modal.pivot[0], -modal.pivot[1], -modal.pivot[2]),
    );
  } else if (modal.action === 'scale') {
    if (modal.kind === 'camera') {
      let factor = Math.max(0.1, 1 + (dx - dy) * 0.007);
      if (snapping) factor = Math.max(SNAP_STEP.scale, snapToStep(factor, SNAP_STEP.scale));
      state.camera.fov = clamp(modal.startFov / factor, 5, 170);
    } else {
      let factor = Math.max(0.02, 1 + (dx - dy) * 0.007);
      if (snapping) factor = Math.max(SNAP_STEP.scale, snapToStep(factor, SNAP_STEP.scale));
      let scaleMatrix;
      if (modal.axis) {
        scaleMatrix = modal.axis === 'x'
          ? M4.scale(factor, 1, 1)
          : modal.axis === 'y' ? M4.scale(1, factor, 1) : M4.scale(1, 1, factor);
      } else {
        scaleMatrix = M4.scale(factor, factor, factor);
      }
      groupTransform = M4.multiply(
        M4.multiply(M4.translate(modal.pivot[0], modal.pivot[1], modal.pivot[2]), scaleMatrix),
        M4.translate(-modal.pivot[0], -modal.pivot[1], -modal.pivot[2]),
      );
    }
  }

  if (modal.kind === 'object' && groupTransform) {
    for (const id of modal.objectIds) {
      const entry = state.objects.find((candidate) => candidate.id === id);
      if (entry) entry.matrix = M4.multiply(groupTransform, modal.startMatrices[id]);
    }
    if (object) nextMatrix = object.matrix;
  } else if (modal.kind === 'camera' && groupTransform) {
    state.camera.matrix = M4.multiply(groupTransform, modal.startMatrix);
  }
  updateInspector();
  updateModalHud();
  requestRender(0.35);
}

function confirmModal() {
  if (!state.modal) return;
  const historyBefore = state.modal.historyBefore;
  state.modal = null;
  canvas.classList.remove('modal');
  updateModalHud();
  pushHistory(historyBefore);
  requestRender(1);
}

function cancelModal() {
  if (!state.modal) return;
  if (state.modal.kind === 'object') {
    for (const id of state.modal.objectIds || []) {
      const object = state.objects.find((entry) => entry.id === id);
      if (object) object.matrix = state.modal.startMatrices[id].slice();
    }
  } else {
    state.camera.matrix = state.modal.startMatrix;
    state.camera.fov = state.modal.startFov;
  }
  state.modal = null;
  canvas.classList.remove('modal');
  updateInspector();
  updateModalHud();
  requestRender(1);
}

function updateModalHud() {
  if (!state.modal) {
    modalHud.hidden = true;
    return;
  }
  const labels = { grab: 'Move', rotate: 'Rotate', scale: 'Scale' };
  const axis = state.modal.axis;
  modalHud.hidden = false;
  modalHud.innerHTML = '';
  const text = document.createElement('span');
  text.textContent = labels[state.modal.action] || '';
  modalHud.appendChild(text);
  if (axis) {
    const axisSpan = document.createElement('span');
    axisSpan.className = `axis-${axis}`;
    axisSpan.textContent = ` ${axis.toUpperCase()}`;
    modalHud.appendChild(axisSpan);
  }
  const hint = document.createElement('span');
  hint.style.color = '#8b8d96';
  if (state.modal.snapping) {
    const snap = document.createElement('span');
    snap.style.color = '#8b8d96';
    const step = SNAP_STEP[state.modal.action];
    snap.textContent = `  Snap ${state.modal.action === 'rotate' ? `${step}°` : step}`;
    modalHud.appendChild(snap);
  }
  hint.textContent = '  Enter confirm · Esc cancel · Ctrl snap';
  modalHud.appendChild(hint);
}

// --- camera framing --------------------------------------------------------

function frameCamera() {
  cancelViewSnap();
  const { center, radius } = sceneBounds();
  const camera = state.camera;
  let direction;
  if (state.view.mode === 'camera') {
    const position = positionOf(camera.matrix);
    direction = normalize3([
      position[0] - center[0],
      position[1] - center[1],
      position[2] - center[2],
    ]);
  } else {
    const yaw = rad(state.view.yaw);
    const pitch = rad(state.view.pitch);
    direction = [Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch)];
  }
  if (Math.hypot(direction[0], direction[1], direction[2]) < 1e-6) direction = [0, 0, -1];
  const [resW, resH] = camera.resolution;
  const horizontal = rad(camera.fov) / 2;
  const vertical = Math.atan(Math.tan(horizontal) * (resH / Math.max(resW, 1)));
  const fit = Math.min(horizontal, vertical);
  const distance = (radius / Math.tan(fit)) * 1.1;
  const eye = [
    center[0] + direction[0] * distance,
    center[1] + direction[1] * distance,
    center[2] + direction[2] * distance,
  ];
  camera.matrix = M4.invert(M4.lookAt(eye, center, [0, 1, 0]));
  camera.orthoHeight = radius * 2.2;
  updateInspector();
  requestRender(1);
}

function boundsCorners(bounds) {
  const [x0, y0, z0] = bounds.min;
  const [x1, y1, z1] = bounds.max;
  return [
    [x0, y0, z0], [x1, y0, z0], [x0, y1, z0], [x1, y1, z0],
    [x0, y0, z1], [x1, y0, z1], [x0, y1, z1], [x1, y1, z1],
  ];
}

function viewPoint(view, point) {
  return [
    view[0] * point[0] + view[4] * point[1] + view[8] * point[2] + view[12],
    view[1] * point[0] + view[5] * point[1] + view[9] * point[2] + view[13],
    view[2] * point[0] + view[6] * point[1] + view[10] * point[2] + view[14],
  ];
}

function centerAimCamera(objects) {
  const [resW, resH] = state.camera.resolution;
  for (let pass = 0; pass < 4; pass++) {
    const camera = buildCameraObjectCamera(resW, resH);
    const view = M4.invert(state.camera.matrix);
    if (!view) break;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const object of objects) {
      for (const point of boundsCorners(objectWorldBounds(object))) {
        const v = viewPoint(view, point);
        if (state.camera.lens !== 'fisheye' && v[2] <= 0.05) continue;
        const projected = camera.projectView(v[0], v[1], v[2]);
        if (!Number.isFinite(projected[0]) || !Number.isFinite(projected[1])) continue;
        minX = Math.min(minX, projected[0]);
        minY = Math.min(minY, projected[1]);
        maxX = Math.max(maxX, projected[0]);
        maxY = Math.max(maxY, projected[1]);
      }
    }
    if (!Number.isFinite(minX)) break;
    const bx = (minX + maxX) / 2;
    const by = (minY + maxY) / 2;
    const dx = bx - resW / 2;
    const dy = by - resH / 2;
    if (Math.hypot(dx, dy) < 0.5) break;

    const matrix = state.camera.matrix;
    const eye = positionOf(matrix);
    const right = normalize3([matrix[0], matrix[1], matrix[2]]);
    const up = normalize3([matrix[4], matrix[5], matrix[6]]);
    const forward = normalize3([matrix[8], matrix[9], matrix[10]]);
    let direction;
    if (state.camera.lens === 'orthographic') {
      const scale = Math.max(1e-9, resH / Math.max(state.camera.orthoHeight, 1e-9));
      const distance = Math.max(1, Math.hypot(
        eye[0] - state.view.target[0],
        eye[1] - state.view.target[1],
        eye[2] - state.view.target[2],
      ));
      direction = normalize3([
        forward[0] + (right[0] * dx - up[0] * dy) / scale / distance,
        forward[1] + (right[1] * dx - up[1] * dy) / scale / distance,
        forward[2] + (right[2] * dx - up[2] * dy) / scale / distance,
      ]);
    } else {
      const ray = camera.rayFromScreen(bx, by);
      direction = normalize3([
        right[0] * ray.direction[0] + up[0] * ray.direction[1] + forward[0] * ray.direction[2],
        right[1] * ray.direction[0] + up[1] * ray.direction[1] + forward[1] * ray.direction[2],
        right[2] * ray.direction[0] + up[2] * ray.direction[1] + forward[2] * ray.direction[2],
      ]);
    }
    let lookUp = [0, 1, 0];
    if (Math.abs(direction[1]) > 0.999) lookUp = up;
    const look = M4.invert(M4.lookAt(eye, [eye[0] + direction[0], eye[1] + direction[1], eye[2] + direction[2]], lookUp));
    if (!look) break;
    state.camera.matrix = look;
  }
}

function cameraFitAdjusted(label, count) {
  badgeEl.textContent = count
    ? `camera ${label} · ${count} object${count === 1 ? '' : 's'}`
    : `camera ${label} · no visible objects`;
}

function fitCameraToSelection({ aim = false, distance = null } = {}) {
  const objects = selectedObjects();
  if (!objects.length) {
    badgeEl.textContent = 'select objects to fit the camera to';
    return false;
  }
  if (!cameraSelected()) {
    badgeEl.textContent = 'select the camera to fit its view';
    return false;
  }
  const numericMargin = clamp(Number(fitMargin.value) || 0, 0, 45) / 100;
  const marginFactor = Math.max(0.05, 1 - 2 * numericMargin);
  const explicitDistance = distance == null ? readFitDistance() : Number(distance);
  const fitDistanceValue = Number.isFinite(explicitDistance) && explicitDistance > 0
    ? explicitDistance : null;

  const before = captureHistorySnapshot();
  const saved = {
    matrix: state.camera.matrix.slice(),
    fov: state.camera.fov,
    orthoHeight: state.camera.orthoHeight,
    warp: state.camera.warp,
  };
  const beforeMatrix = state.camera.matrix.slice();
  const forward = normalize3([beforeMatrix[8], beforeMatrix[9], beforeMatrix[10]]);
  const eye = positionOf(beforeMatrix);
  const center = objectsWorldBounds(objects).center;

  try {
    if (aim) {
      let nextEye = eye.slice();
      if (fitDistanceValue != null) {
        let away = normalize3([eye[0] - center[0], eye[1] - center[1], eye[2] - center[2]]);
        if (Math.hypot(...away) < 1e-6) away = [-forward[0], -forward[1], -forward[2]];
        nextEye = [
          center[0] + away[0] * fitDistanceValue,
          center[1] + away[1] * fitDistanceValue,
          center[2] + away[2] * fitDistanceValue,
        ];
      }
      const direction = normalize3([center[0] - nextEye[0], center[1] - nextEye[1], center[2] - nextEye[2]]);
      if (Math.hypot(...direction) < 1e-6) throw new Error('camera is at the selection center');
      let up = [0, 1, 0];
      if (Math.abs(direction[1]) > 0.999) up = [beforeMatrix[4], beforeMatrix[5], beforeMatrix[6]];
      const look = M4.invert(M4.lookAt(nextEye, center, up));
      if (!look) throw new Error('camera orientation is singular');
      state.camera.matrix = look;
      cameraFitAdjusted('aimed', objects.length);
    } else if (fitDistanceValue != null) {
      const nextEye = [
        center[0] - forward[0] * fitDistanceValue,
        center[1] - forward[1] * fitDistanceValue,
        center[2] - forward[2] * fitDistanceValue,
      ];
      const matrix = state.camera.matrix.slice();
      matrix[12] = nextEye[0];
      matrix[13] = nextEye[1];
      matrix[14] = nextEye[2];
      state.camera.matrix = matrix;
    }

    if (aim && state.camera.lens !== 'orthographic') centerAimCamera(objects);
    const view = M4.invert(state.camera.matrix);
    if (!view) throw new Error('camera orientation is singular');
    const [resW, resH] = state.camera.resolution;
    const aspect = resW / Math.max(resH, 1);
    const lens = state.camera.lens;
    const near = 0.05;
    let accepted = 0;

    if (lens === 'perspective') {
      const candidates = [];
      for (const object of objects) {
        const points = boundsCorners(objectWorldBounds(object)).map((point) => viewPoint(view, point));
        let maxX = 0;
        let maxY = 0;
        let visible = true;
        for (const point of points) {
          if (point[2] <= near) { visible = false; break; }
          maxX = Math.max(maxX, Math.abs(point[0]) / point[2]);
          maxY = Math.max(maxY, Math.abs(point[1]) / point[2]);
        }
        if (!visible) continue;
        const required = deg(2 * Math.atan(Math.max(maxX / marginFactor, (maxY * aspect) / marginFactor)));
        if (required > 170) continue;
        candidates.push({ maxX, maxY });
      }
      accepted = candidates.length;
      if (accepted) {
        const maxX = Math.max(...candidates.map((entry) => entry.maxX));
        const maxY = Math.max(...candidates.map((entry) => entry.maxY));
        state.camera.fov = clamp(
          deg(2 * Math.atan(Math.max(maxX / marginFactor, (maxY * aspect) / marginFactor))),
          5, 170,
        );
      }
    } else if (lens === 'orthographic') {
      let maxX = 0;
      let maxY = 0;
      for (const object of objects) {
        const points = boundsCorners(objectWorldBounds(object)).map((point) => viewPoint(view, point));
        if (points.some((point) => point[2] <= near)) continue;
        let objectX = 0;
        let objectY = 0;
        for (const point of points) {
          objectX = Math.max(objectX, Math.abs(point[0]));
          objectY = Math.max(objectY, Math.abs(point[1]));
        }
        if (!objectX && !objectY) continue;
        accepted += 1;
        maxX = Math.max(maxX, objectX);
        maxY = Math.max(maxY, objectY);
      }
      if (accepted) {
        state.camera.orthoHeight = Math.max(0.01, (2 * Math.max(maxY, maxX / aspect)) / marginFactor);
      }
    } else {
      const makeFisheye = (warp) => createCamera({
        type: 'fisheye',
        view,
        width: resW,
        height: resH,
        fov: state.camera.fov,
        warp,
      });
      const projectedFor = (camera, points) => points.map((point) => camera.projectView(point[0], point[1], point[2]));
      const fits = (camera, pointSets) => {
        const padX = resW * numericMargin;
        const padY = resH * numericMargin;
        for (const points of pointSets) {
          const projected = projectedFor(camera, points);
          for (const point of projected) {
            if (!Number.isFinite(point[0]) || !Number.isFinite(point[1])) return false;
            if (point[0] < padX || point[0] > resW - padX ||
                point[1] < padY || point[1] > resH - padY) return false;
          }
        }
        return true;
      };
      const maxCamera = makeFisheye(1);
      const acceptedSets = [];
      for (const object of objects) {
        const points = boundsCorners(objectWorldBounds(object)).map((point) => viewPoint(view, point));
        const projected = projectedFor(maxCamera, points);
        const padX = resW * numericMargin;
        const padY = resH * numericMargin;
        if (projected.every((point) => Number.isFinite(point[0]) && Number.isFinite(point[1]) &&
          point[0] >= padX && point[0] <= resW - padX &&
          point[1] >= padY && point[1] <= resH - padY)) {
          acceptedSets.push(points);
        }
      }
      accepted = acceptedSets.length;
      if (accepted) {
        const zero = makeFisheye(0);
        if (!fits(zero, acceptedSets)) {
          let lo = 0;
          let hi = 1;
          for (let i = 0; i < 28; i++) {
            const mid = (lo + hi) / 2;
            if (fits(makeFisheye(mid), acceptedSets)) hi = mid;
            else lo = mid;
          }
          state.camera.warp = hi;
        } else {
          state.camera.warp = 0;
        }
      }
    }

    if (accepted && aim && state.camera.lens !== 'orthographic') centerAimCamera(objects);
    if (!accepted) {
      state.camera.matrix = saved.matrix;
      state.camera.fov = saved.fov;
      state.camera.orthoHeight = saved.orthoHeight;
      state.camera.warp = saved.warp;
      state.cameraFitInfo = `0 of ${objects.length} fitted`;
      cameraFitAdjusted('fit', 0);
      updateInspector();
      return false;
    }
    state.cameraFitInfo = accepted < objects.length
      ? `${accepted} of ${objects.length} fitted`
      : `${accepted} fitted`;
    if (!aim) cameraFitAdjusted('fit', accepted);
    else cameraFitAdjusted('aimed', accepted);
    updateInspector();
    pushHistory(before);
    requestRender(1);
    return true;
  } catch (error) {
    state.camera.matrix = saved.matrix;
    state.camera.fov = saved.fov;
    state.camera.orthoHeight = saved.orthoHeight;
    state.camera.warp = saved.warp;
    badgeEl.textContent = error.message;
    return false;
  }
}

function readFitDistance() {
  const raw = String(fitDistance.value || '').trim();
  if (!raw) return null;
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? value : null;
}

function updateCameraFitControls() {
  const camera = cameraSelected();
  cameraFitControls.hidden = !camera;
  if (!camera) return;
  const count = selectedObjects().length;
  fitKeepButton.disabled = count === 0;
  fitAimButton.disabled = count === 0;
  fitHint.textContent = count
    ? (state.cameraFitInfo || `${count} selected`)
    : 'Select objects, then Shift/Ctrl-click Camera';
}

// --- stats / UI ------------------------------------------------------------

function updateSceneMeta() {
  const count = state.objects.length;
  sceneMeta.textContent = `${count} object${count === 1 ? '' : 's'} · camera`;
}

function updateStats(draws, compileMs, rasterMs, gaps) {
  statsEl.innerHTML = `
    <dt>Objects</dt><dd>${state.objects.length}</dd>
    <dt>Draws</dt><dd>${draws}</dd>
    <dt>Compile</dt><dd>${compileMs.toFixed(0)} ms</dd>
    <dt>Raster</dt><dd>${rasterMs.toFixed(0)} ms</dd>
    ${gaps ? `<dt>Gaps</dt><dd>${gaps}</dd>` : ''}`;
  const size = state.view.mode === 'camera'
    ? `${state.camera.resolution[0]}×${state.camera.resolution[1]}`
    : (state.last ? `${state.last.width}×${state.last.height}` : '–');
  badgeEl.innerHTML = `${state.view.mode === 'camera' ? 'Camera' : 'Orbit'} &middot; ${size} &middot; ` +
    `<b>${state.renderMs.toFixed(0)} ms</b>`;
}

// --- interaction -----------------------------------------------------------

function resize() {
  const rect = canvas.getBoundingClientRect();
  canvas.width = Math.max(1, Math.round(rect.width));
  canvas.height = Math.max(1, Math.round(rect.height));
  state.pointer = { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  requestRender(1);
}

function setCameraInteracting(active) {
  document.dispatchEvent(new CustomEvent('setpiece-camera-interacting', { detail: { active } }));
}

canvas.addEventListener('pointerdown', (event) => {
  cancelViewSnap();
  if (state.modal) {
    if (event.button === 2) cancelModal();
    else confirmModal();
    return;
  }
  if (event.button !== 0 && event.button !== 1) return;
  canvas.setPointerCapture(event.pointerId);
  state.dragging = { x: event.clientX, y: event.clientY };
  state.panning = state.view.mode !== 'camera' && (event.shiftKey || event.button === 1);
  state.orbit = state.view.mode !== 'camera' && !state.panning;
  state.moved = 0;
  canvas.classList.add('dragging');
  setCameraInteracting(true);
});

window.addEventListener('pointermove', (event) => {
  state.pointer = { x: event.clientX, y: event.clientY };
});

canvas.addEventListener('pointermove', (event) => {
  state.pointer = { x: event.clientX, y: event.clientY };
  if (state.modal) {
    updateModal(event);
    return;
  }
  if (!state.dragging) return;
  const dx = event.clientX - state.dragging.x;
  const dy = event.clientY - state.dragging.y;
  if (!dx && !dy) return;
  state.dragging = { x: event.clientX, y: event.clientY };
  state.moved += Math.abs(dx) + Math.abs(dy);
  if (state.view.mode === 'camera') return;
  if (state.orbit) {
    state.view.yaw -= dx * 0.24;
    state.view.pitch = clamp(state.view.pitch + dy * 0.22, -89, 89);
  } else {
    const camera = state.lastCamera;
    if (camera) {
      const basis = cameraBasis(camera);
      const wpp = camera.worldPerPixel;
      const target = state.view.target.slice();
      for (let i = 0; i < 3; i++) {
        target[i] += -basis.right[i] * dx * wpp + basis.up[i] * dy * wpp;
      }
      state.view.target = target;
    }
  }
  requestRender(0.35);
});

function endDrag(event) {
  if (!state.dragging) return;
  const wasClick = state.moved < 5;
  state.dragging = null;
  state.orbit = false;
  state.panning = false;
  setCameraInteracting(false);
  canvas.classList.remove('dragging');
  if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
  if (wasClick) pickAt(event);
  else requestRender(1);
}
canvas.addEventListener('pointerup', endDrag);
canvas.addEventListener('pointercancel', endDrag);

canvas.addEventListener('contextmenu', (event) => {
  if (state.modal) {
    event.preventDefault();
    cancelModal();
  }
});

canvas.addEventListener('wheel', (event) => {
  event.preventDefault();
  cancelViewSnap();
  if (state.view.mode === 'camera') {
    const factor = Math.exp(-event.deltaY * 0.0012);
    state.camera.fov = clamp(state.camera.fov / factor, 5, 170);
    updateInspector();
  } else {
    const factor = Math.exp(-event.deltaY * 0.0015);
    state.view.zoom = clamp(state.view.zoom * factor, 0.01, 12);
  }
  setCameraInteracting(true);
  requestRender(0.35);
  clearTimeout(state.wheelTimer);
  state.wheelTimer = setTimeout(() => {
    setCameraInteracting(false);
    requestRender(1);
  }, 140);
}, { passive: false });

window.addEventListener('keydown', (event) => {
  if (!exportBackdrop.hidden) return;
  const tag = event.target && event.target.tagName;
  if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
  const commandKey = (event.ctrlKey || event.metaKey) && !event.altKey;
  if (commandKey) {
    const key = event.key.toLowerCase();
    if (key === 'z' || key === 'y') {
      event.preventDefault();
      if (state.modal) return;
      if (key === 'y' || event.shiftKey) redoHistory();
      else undoHistory();
      return;
    }
  }
  if (state.modal) {
    const modalKey = event.key.toLowerCase();
    if (modalKey === 'x' || modalKey === 'y' || modalKey === 'z') {
      event.preventDefault();
      state.modal.axis = state.modal.axis === modalKey ? null : modalKey;
      updateModalHud();
      requestRender(0.62);
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      confirmModal();
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      cancelModal();
      return;
    }
    return;
  }
  if (event.code === 'Numpad0') {
    event.preventDefault();
    setViewMode(state.view.mode === 'camera' ? 'orbit' : 'camera');
    return;
  }
  if (event.key === 'Home') {
    event.preventDefault();
    if (state.view.mode === 'camera') setViewMode('orbit');
    fitScene();
    return;
  }
  const key = event.key.toLowerCase();
  if (key === 'g' || key === 'r' || key === 's') {
    event.preventDefault();
    startModal(key === 'g' ? 'grab' : key === 'r' ? 'rotate' : 'scale');
    return;
  }
  if (event.key === 'Delete' || event.key === 'Backspace') {
    event.preventDefault();
    deleteSelectedObject();
    return;
  }
  if (event.key === 'Escape') {
    if (state.workbenchPanel) {
      setWorkbenchPanel(null);
      return;
    }
    clearSelection();
  }
});

canvas.addEventListener('dblclick', () => {
  if (state.view.mode === 'orbit') {
    state.view.target = [0, 0, 0];
    state.view.zoom = 1;
    fitScene();
  }
});

document.getElementById('view-mode').addEventListener('click', (event) => {
  const button = event.target.closest('button[data-view]');
  if (button) setViewMode(button.dataset.view);
});

function setLens(type) {
  cancelViewSnap();
  const fov = LENS_FOV[type] || 42;
  if (state.view.mode === 'camera') {
    state.camera.lens = type;
    state.camera.fov = fov;
    if (state.camera.warp == null) state.camera.warp = 0.5;
  } else {
    state.view.lens = type;
    state.view.fov = fov;
    if (state.view.warp == null) state.view.warp = 0.5;
  }
  syncToolbar();
  syncLensControls();
  updateInspector();
  // Switching lens changes the field of view, so re-frame once. Otherwise a
  // 150 degree fisheye lands with the artwork as a postage stamp until the
  // user presses Home / Frame camera.
  if (state.view.mode === 'camera') frameCamera();
  else fitScene();
  requestRender(1);
}

document.getElementById('lens').addEventListener('click', (event) => {
  const button = event.target.closest('button[data-lens]');
  if (button) setLens(button.dataset.lens);
});

document.getElementById('home').addEventListener('click', () => {
  if (state.view.mode === 'camera') setViewMode('orbit');
  fitScene();
});

undoButton.addEventListener('click', undoHistory);
redoButton.addEventListener('click', redoHistory);
syncHistoryButtons();

document.getElementById('zoom-in').addEventListener('click', () => {
  if (state.view.mode === 'camera') state.camera.fov = clamp(state.camera.fov / 1.2, 5, 170);
  else state.view.zoom = clamp(state.view.zoom * 1.2, 0.01, 12);
  updateInspector();
  requestRender(1);
});
document.getElementById('zoom-out').addEventListener('click', () => {
  if (state.view.mode === 'camera') state.camera.fov = clamp(state.camera.fov * 1.2, 5, 170);
  else state.view.zoom = clamp(state.view.zoom / 1.2, 0.01, 12);
  updateInspector();
  requestRender(1);
});

function setViewMode(mode) {
  cancelViewSnap();
  state.view.mode = mode;
  syncToolbar();
  syncLensControls();
  requestRender(1);
}

addButton.addEventListener('click', async () => {
  try {
    addButton.disabled = true;
    if (sourceSelect.value === 'primitive:plane') addPlanePrimitive();
    else if (sourceSelect.value === 'primitive:cube') addCubePrimitive();
    else await addDocument(sourceSelect.value);
  } catch (error) {
    badgeEl.textContent = `add failed: ${error.message}`;
    console.error(error);
  } finally {
    addButton.disabled = false;
  }
});

window.addEventListener('resize', resize);

// --- automation surface ----------------------------------------------------

window.__scene3d = {
  addDocument(path, options) {
    return addDocument(path, options);
  },
  addPlane() {
    return addPlanePrimitive();
  },
  setRenderMode(mode) {
    setRenderMode(mode);
  },
  graph() {
    return state.graphEditor;
  },
  select(id, additive = false) {
    if (id === 'camera') selectCamera({ additive: Boolean(additive) });
    else selectObject(id, { additive: Boolean(additive) });
  },
  fitCameraToSelection({ aim = false, distance = null, margin = null } = {}) {
    if (margin != null) fitMargin.value = String(margin);
    return fitCameraToSelection({ aim, distance });
  },
  selectMany(ids) {
    const list = Array.isArray(ids) ? ids : String(ids || '').split(',');
    const valid = list.map((id) => String(id).trim())
      .filter((id) => state.objects.some((object) => object.id === id));
    state.selectedIds = valid;
    state.selected = valid.length ? { kind: 'object', id: valid[valid.length - 1] } : null;
    updateObjectList();
    updateInspector();
    requestRender(1);
  },
  align(axis, mode, relative) {
    if (relative) alignRelative.value = relative;
    alignSelected(mode, axis);
  },
  alignToAnchor(axis, mode, relative) {
    if (relative) alignRelative.value = relative;
    alignSelectedToAnchor(axis, mode);
  },
  distribute(axis, mode) {
    distributeSelected(axis, mode);
  },
  rearrange(mode) {
    rearrangeSelected(mode);
  },
  removeOverlaps() {
    removeOverlaps();
  },
  setViewMode(mode) {
    setViewMode(mode);
  },
  home() {
    if (state.view.mode === 'camera') setViewMode('orbit');
    fitScene();
  },
  frameCamera() {
    frameCamera();
  },
  setView(yaw, pitch, zoom = 1) {
    cancelViewSnap();
    state.view.yaw = yaw;
    state.view.pitch = pitch;
    state.view.zoom = zoom;
    requestRender(1);
  },
  setTarget(x, y, z) {
    state.view.target = [x, y, z];
    requestRender(1);
  },
  setLens(type) {
    setLens(type);
  },
  setWarp(value) {
    setActiveWarp(value > 1 ? value / 100 : value);
  },
  alignAxis(axis, sign = 1) {
    const index = AXIS_DEFS.findIndex((entry) => entry.key === String(axis).toLowerCase());
    if (index >= 0) alignViewToAxis(index, Number(sign) < 0 ? -1 : 1);
  },
  undo() {
    undoHistory();
  },
  redo() {
    redoHistory();
  },
  historyState() {
    return { undo: state.history.undo.length, redo: state.history.redo.length };
  },
  gizmoTargets() {
    return gizmoHits.map((hit) => ({ ...hit, key: AXIS_DEFS[hit.ai].key }));
  },
  setGridPlanes({ floor, backdrop, side } = {}) {
    if (floor != null) state.gridFloor = Boolean(floor);
    if (backdrop != null) state.gridBackdrop = Boolean(backdrop);
    if (side != null) state.gridSide = Boolean(side);
    requestRender(1);
  },
  setGridWalls(value) {
    state.gridBackdrop = Boolean(value);
    state.gridSide = Boolean(value);
    requestRender(1);
  },
  remove(id) {
    const index = state.objects.findIndex((entry) => entry.id === id);
    if (index < 0) return;
    state.objects.splice(index, 1);
    state.selectedIds = state.selectedIds.filter((selectedId) => selectedId !== id);
    state.selected = state.selectedIds.length
      ? { kind: 'object', id: state.selectedIds[state.selectedIds.length - 1] }
      : null;
    updateObjectList();
    updateSceneMeta();
    updateInspector();
    requestRender(1);
  },
  setFaceCamera(id, axes) {
    const object = state.objects.find((entry) => entry.id === id);
    if (!object) return;
    const historyBefore = captureHistorySnapshot();
    const current = object.faceCamera || { x: false, y: false, z: false };
    object.faceCamera = {
      x: axes?.x == null ? current.x : Boolean(axes.x),
      y: axes?.y == null ? current.y : Boolean(axes.y),
      z: axes?.z == null ? current.z : Boolean(axes.z),
      mode: axes?.mode === 'camera' || axes?.mode === 'active'
        ? axes.mode : (current.mode || 'active'),
    };
    if (state.selected?.kind === 'object' && state.selected.id === id) updateInspector();
    pushHistory(historyBefore);
    requestRender(1);
  },
  setTransform(id, { position, rotation, scale } = {}) {
    const object = state.objects.find((entry) => entry.id === id);
    if (!object) return;
    const current = decompose(object.matrix);
    object.matrix = composeMatrix(
      position || current.position,
      rotation || current.rotation,
      scale || current.scale,
    );
    if (state.selected?.kind === 'object' && state.selected.id === id) updateInspector();
    requestRender(1);
  },
  setCamera({ position, rotation, fov, resolution, lens, warp } = {}) {
    cancelViewSnap();
    const current = decompose(state.camera.matrix);
    state.camera.matrix = composeMatrix(
      position || current.position,
      rotation || current.rotation,
      [1, 1, 1],
    );
    if (fov != null) state.camera.fov = clamp(Number(fov), 20, 180);
    if (warp != null) state.camera.warp = clamp(Number(warp), 0, 1);
    if (resolution) state.camera.resolution = resolution;
    if (lens) {
      state.camera.lens = lens;
      if (lens === 'fisheye') state.camera.fov = 60;
    }
    syncToolbar();
    updateInspector();
    requestRender(1);
  },
  async exportImage(options = {}) {
    const source = options.source === 'camera' ? 'camera' : 'orbit';
    const width = validExportSize(options.width);
    const height = validExportSize(options.height);
    const format = EXPORT_FORMATS[options.format] ? options.format : 'png';
    if (!width || !height) throw new Error(`size must be 1-${MAX_EXPORT_SIZE} px`);
    const result = await exportScene({
      source,
      width,
      height,
      format,
      quality: options.quality == null ? 0.92 : Number(options.quality),
      background: options.background || 'transparent',
    });
    return {
      ...result,
      blob: undefined,
      dataUrl: await blobToDataUrl(result.blob),
    };
  },
  measure() {
    return {
      mode: state.view.mode,
      selected: state.selected,
      selectedIds: [...state.selectedIds],
      objects: state.objects.map((object) => ({
        id: object.id,
        name: object.name,
        matrix: object.matrix,
        transform: decompose(object.matrix),
        renderPriority: object.renderPriority || 0,
        opacity: object.opacity ?? 1,
        faceCamera: { ...(object.faceCamera || {}) },
        displayMatrix: objectDisplayMatrix(object, state.lastCamera),
        size: object.size,
        bounds: objectWorldBounds(object),
        baked: object.baked,
        material: Boolean(object.materialScene || object.materialRaster),
        texture: object.texture ? [object.texture.width, object.texture.height] : null,
      })),
      camera: {
        matrix: state.camera.matrix,
        transform: decompose(state.camera.matrix),
        fov: state.camera.fov,
        warp: state.camera.warp,
        orthoHeight: state.camera.orthoHeight,
        resolution: state.camera.resolution,
        lens: state.camera.lens,
      },
      cameraFitInfo: state.cameraFitInfo,
      axisDebug: state.axisDebug || [],
      axisGuide: state.axisGuide || null,
      gridDebug: state.gridDebug || null,
      view: { ...state.view, target: [...state.view.target] },
      region: state.lastRegion,
      render: state.last ? { width: state.last.width, height: state.last.height } : null,
      modal: state.modal ? { action: state.modal.action, axis: state.modal.axis } : null,
    };
  },
};

axisGizmoCanvas.addEventListener('pointermove', (event) => {
  const rect = axisGizmoCanvas.getBoundingClientRect();
  const x = event.clientX - rect.left;
  const y = event.clientY - rect.top;
  const hit = gizmoHitAt(x, y);
  const next = hit ? { ai: hit.ai, sign: hit.sign } : null;
  const changed = JSON.stringify(next) !== JSON.stringify(gizmoHover);
  gizmoHover = next;
  axisGizmoCanvas.style.cursor = hit ? 'pointer' : 'default';
  if (changed && state.lastCamera) drawAxisGizmo(state.lastCamera);
});
axisGizmoCanvas.addEventListener('pointerleave', () => {
  gizmoHover = null;
  axisGizmoCanvas.style.cursor = 'default';
  if (state.lastCamera) drawAxisGizmo(state.lastCamera);
});
axisGizmoCanvas.addEventListener('pointerdown', (event) => {
  if (state.modal) return;
  const rect = axisGizmoCanvas.getBoundingClientRect();
  const hit = gizmoHitAt(event.clientX - rect.left, event.clientY - rect.top);
  if (!hit) return;
  event.preventDefault();
  event.stopPropagation();
  alignViewToAxis(hit.ai, hit.sign);
});

buildAlignControls();
workbenchGraph.addEventListener('click', () => {
  setWorkbenchPanel(state.workbenchPanel === 'graph' ? null : 'graph');
});
workbenchTimeline.addEventListener('click', () => {
  setWorkbenchPanel(state.workbenchPanel === 'timeline' ? null : 'timeline');
});
workbenchClose.addEventListener('click', () => setWorkbenchPanel(null));
renderModeGroup.addEventListener('click', (event) => {
  const button = event.target.closest("button[data-render]");
  if (button) setRenderMode(button.dataset.render);
});
fitKeepButton.addEventListener('click', () => fitCameraToSelection({ aim: false }));
fitAimButton.addEventListener('click', () => fitCameraToSelection({ aim: true }));
exportOpenButton.addEventListener('click', openExportPanel);
document.getElementById('export-close').addEventListener('click', closeExportPanel);
document.getElementById('export-cancel').addEventListener('click', closeExportPanel);
exportBackdrop.addEventListener('click', (event) => {
  if (event.target === exportBackdrop) closeExportPanel();
});
exportSource.addEventListener('change', () => syncExportSettings({ sourceChanged: true }));
exportFormat.addEventListener('change', () => syncExportSettings());
exportQuality.addEventListener('input', () => syncExportSettings());
exportWidth.addEventListener('input', () => syncExportSettings());
exportHeight.addEventListener('input', () => syncExportSettings());
exportRunButton.addEventListener('click', runExportFromUI);
window.addEventListener('keydown', (event) => {
  if (!exportBackdrop.hidden && event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    closeExportPanel();
  }
}, true);

async function startWaterDemo() {
  const cube = addCubePrimitive();
  if (!cube) return;
  await mountGraphEditor();
  if (!state.graphEditor) return;
  selectObject(cube.id);
  await syncGraphTarget();
  await state.graphEditor.applyTemplate("cartoon-water");
  setRenderMode("rendered");
  updateInspector();
  requestRender(1);
  window.__waterDemoReady = true;
}

let fpsMeterPreference = true;
try { fpsMeterPreference = localStorage.getItem('setpiece-fps-meter') !== 'off'; } catch {}
setFpsMeterVisible(fpsMeterPreference);
setInterval(updateFpsMeter, 500);
settingsOpenButton?.addEventListener('click', (event) => {
  event.stopPropagation();
  settingsPopover.hidden = !settingsPopover.hidden;
  settingsOpenButton.setAttribute('aria-expanded', String(!settingsPopover.hidden));
});
fpsToggle?.addEventListener('change', () => setFpsMeterVisible(fpsToggle.checked));
document.addEventListener('pointerdown', (event) => {
  if (!settingsPopover || settingsPopover.hidden) return;
  if (settingsPopover.contains(event.target) || settingsOpenButton?.contains(event.target)) return;
  settingsPopover.hidden = true;
  settingsOpenButton?.setAttribute('aria-expanded', 'false');
});

resize();
addDocument(DOCUMENTS[0].path, { history: false })
  .then(() => {
    window.__viewerReady = true;
    window.__sceneReady = true;
    startWaterDemo().catch((error) => {
      console.error(error);
      window.__waterDemoError = error.message;
    });
  })
  .catch((error) => {
    window.__viewerError = error.message;
    window.__viewerReady = true;
    badgeEl.textContent = `load failed: ${error.message}`;
    console.error(error);
  });
