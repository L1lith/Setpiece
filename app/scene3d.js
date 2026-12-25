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
// not accumulate error. Objects are rendered independently and composited per
// pixel by (renderPriority, ray distance), so intersecting objects clip along
// their real intersection.
//
// Projects are scene.json plus manifest-referenced asset files; see project.js.
import { parseSvg, buildScene } from '../engine/src/document.js';
import { parseColor } from '../engine/src/colors.js';
import { compileScene } from '../engine/src/compile.js';
import { flattenSubpaths } from '../engine/src/stroke.js';
import { renderFrame } from '../engine/src/frame.js';
import { traceAlphaContours, simplifyContour } from '../engine/src/silhouette.js';
import { createCamera, userSpaceOf, artworkPlacement, planeUnprojector } from '../engine/src/camera.js';
import { planeDepth } from '../engine/src/project.js';
import * as M4 from '../engine/src/mat4.js';
import { createImageDecoder } from './svg-images.js';
import { createSceneGPURenderer, unsupportedSceneObjects } from './scene-gpu.js';
import { createSceneGL2Renderer, unsupportedSceneObjectsGL2 } from './scene-gl2.js';
import {
  MAX_EXPORT_SIDE,
  MAX_SOURCE_PIXELS,
  MAX_SOURCE_SIDE,
  MAX_VIEW_TEXTURE_SIDE,
  MAX_MATERIAL_TEXTURE_SIDE,
  MAX_EXPORT_TEXTURE_SIDE,
  viewPixelRatio,
  boundedScale,
  textureSide,
} from '../engine/src/resolution.js';
import {
  SCENE_FILE,
  exportBundle as createProjectBundle,
  forgetProject,
  importBundle as readProjectBundle,
  bundleFileName,
  normalizeProjectPath,
  openIdbProject,
  openOpfsProject,
  pickDirectoryProject,
  readSceneFile,
  recallProject,
  rememberProject,
  requestProjectPermission,
  supportsFsa,
  writeSceneFile,
} from './project.js';
import { zipSync, zip as zipAsync, strToU8 } from './vendor/fflate.js';
import {
  SETPIECE_VENDOR_FILES,
  setpieceVendorUrl,
  liliProjectFiles,
} from '../integrations/lilis/project-files.js';
import {
  SCENE_FORMAT,
  SCENE_VERSION,
  cameraToDocument,
  cameraFromDocument,
  cameraRecordToDocument,
  normalizeCameraRecord,
  defaultCameraRecord,
  faceCameraFromDocument,
  normalizeVoxelBoundaryMode,
  normalizeVoxelBoundaryWallsFirst,
  normalizeVoxelAutoGrow,
  normalizeVoxelMinDimensions,
  normalizeVoxelBoundsAnchors,
  objectToDocument,
  normalizeOptionalSections,
  migrateSceneDocument,
  normalizePartVisibility,
  normalizePartOpacity,
  normalizeAttachment,
  defaultWorldLight,
  defaultWorldSection,
  defaultPlaySection,
  defaultScriptsSection,
  normalizeScriptsSection,
  normalizeCameraShot,
  normalizeTimelineEvent,
} from '../engine/src/scene-schema.js';
import {
  createCameraShotState,
  startCameraShot,
  stopCameraShot as stopCameraShotState,
  updateCameraShot,
  cameraShotSnapshot,
  cameraShotPresented,
  cameraPoseFromRecord,
} from '../engine/src/camera-shot.js';
import {
  evaluateEasing,
  normalizeEasing,
  sampleEasingCurve,
  easingKind,
  EASING_PRESETS,
} from '../engine/src/easing.js';
import {
  defaultInputSection,
  normalizeInputSection,
  normalizeCameraTurnConfig,
} from '../engine/src/input.js';
import {
  createEditorState,
  captureHistorySnapshot as captureSnapshot,
  historySnapshotKey,
  cloneCameraStateFrom,
} from './editor/store.js';
import { createVoxelStudio } from './editor/voxel-studio.js';
import {
  attachmentKey,
  attachmentRefKey,
  attachmentParentLocalMatrix,
  resolveAttachments,
} from '../engine/src/attachments.js';
import {
  selectObjectInState,
  selectCameraInState,
  clearSelectionInState,
  selectObjectSetInState,
  selectObjectIdsExact,
} from './editor/selection.js';
import {
  SNAP_STEP,
  clamp,
  rad,
  deg,
  snapToStep,
  normalize3,
  dot3,
  axisVector,
  axisAngle,
  positionOf,
  decompose,
  composeMatrix,
  cameraBasis,
  worldPerPixelAt,
  grabDelta,
  modalTransform,
} from './editor/transform-tools.js';
import {
  groupById as outlinerGroupById,
  groupIsDescendantOf as outlinerGroupIsDescendantOf,
  canDropListPayload as outlinerCanDropListPayload,
  nodeParentId as outlinerNodeParentId,
  ensureNodeOrders as outlinerEnsureNodeOrders,
  childrenOf as outlinerChildrenOf,
  nextOrder as outlinerNextOrder,
  orderedEntryIndex as outlinerOrderedEntryIndex,
  groupMembers as outlinerGroupMembers,
  groupChain as outlinerGroupChain,
  pruneEmptyGroups as outlinerPruneEmptyGroups,
} from './editor/outliner.js';
import {
  roundText,
  closeNumbers,
  parseTransformInputs,
} from './editor/inspector.js';
import {
  requestFrameRender,
  fullRenderRequest,
} from './editor/render-loop.js';
import {
  assetBaseName,
  sanitizeAssetFileName,
  readAssetBytes,
} from './editor/project-bridge.js';
import { emptyGraphDoc } from './editor/graph-bridge.js';
import { createPlayController } from './editor/play-controller.js';
import { createProjectFilesViewer } from './editor/files-viewer.js';
import { loadScriptModule } from './script-loader.js';
import { collectParts, partKey, visualNodeBounds, partRestPivot, applyPartOverrides, partStatesForScene } from '../engine/src/parts.js';
import * as M2 from '../engine/src/matrix.js';
import {
  sampleClip,
  sampleTrack,
  blendSamples,
  applyObjectTracks,
  objectPartPlaces,
  objectOpacity as animationOpacity,
  objectVisible as animationVisible,
  objectPartStates,
} from '../engine/src/animation.js';
import { buildBoxMesh } from '../engine/src/material.js';
import {
  ZERO_PADDING as ZERO_ANIMATION_PADDING,
  normalizePadding as normalizeAnimationPadding,
  normalizePartTransforms,
  combinePartPlaces4x4,
  contentPaddingForAnimations,
  matrixTo2x3 as matrixTo2x3Part,
} from '../engine/src/animation-bounds.js';
import { renderMaterialMesh } from '../engine/src/raster/material.js';
import { muxWebM } from '../engine/src/webm.js';
import { muxMp4 } from '../engine/src/mp4.js';
import { createGame } from '../runtime/game.js';
import {
  sampleCameraAnimation,
  cameraAnimationDuration,
} from '../engine/src/camera-animation.js';
import { voxelFromImageData, voxelMesh, voxelMeshStats, voxelRaycast, volumeSize } from '../engine/src/voxel.js';
import { voxelVolumeDigest } from '../engine/src/voxel-edit.js';
import {
  decodeHdrEnvironment,
  createEnvironmentFromRgba,
  environmentIrradianceSH,
  environmentRadianceSH,
  environmentBackgroundPixels,
} from '../engine/src/hdr.js';
import {
  prepareLighting,
  lightingUniforms,
  hexToLinearRgb,
  linearRgbToHex,
  srgbChannelToLinear,
  linearChannelToSrgb,
  shadeSurface,
} from '../engine/src/lighting.js';


// Headless screenshot/export runs must render on demand, never animate.
//
// Puppeteer sets navigator.webdriver; the test harnesses also set
// window.__SETPIECE_HEADLESS__ before the first page script runs. A live water
// frame loop repaints the whole scene at 60 fps, and under SwiftShader that can
// starve the CDP evaluate/screenshot that is trying to measure or export a
// frame -- the test then fails as "Runtime.callFunctionOn timed out" with the
// machine under memory pressure. In headless mode material updates still draw,
// exports still render, and explicit tests can request a frame; only the
// continuous animation stops.
const HEADLESS_RENDER = typeof navigator !== 'undefined'
  && (navigator.webdriver === true || window.__SETPIECE_HEADLESS__ === true);

const WATER_DEMO = (() => {
  try {
    const params = new URLSearchParams(window.location.search);
    return params.get('water') === '1' || params.has('water-demo');
  } catch {
    return false;
  }
})();

const DOCUMENTS = [
  { path: 'user/1796378247323-Deepsandlogo.svg', label: 'Deepsand logo' },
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
// One FOV domain for the orbit camera, the scene camera, the sliders and the
// fit solver. The old controls stopped at 20 degrees while wheel zoom and fit
// went to 5, so a fitted camera could sit below the slider's own minimum and
// the handle would snap back to 20 without changing the view.
const FOV_MIN = 5;
const FOV_MAX = 170;
// Stagger overlapping guides in screen space: X −2 px, Y 0, Z +2 px.


const canvas = document.getElementById('view');
const waterCanvas = document.getElementById('water-view');
const glCanvas = document.getElementById('gl-view');
const gpuCanvas = document.getElementById('gpu-view');
const overlayCanvas = document.getElementById('overlay-view');
const sidebar = document.getElementById('sidebar');
const sidebarToggle = document.getElementById('sidebar-toggle');
const mouseModeButtons = [...document.querySelectorAll('[data-mouse-mode]')];
const mouseModeIndicator = document.getElementById('mouse-mode-indicator');
const underlayCtx = canvas.getContext('2d', { alpha: false, desynchronized: true });
const overlayCtx = overlayCanvas.getContext('2d', { alpha: true });
let ctx2d = underlayCtx;
const sceneNameInput = document.getElementById('scene-name');
const sceneMeta = document.getElementById('scene-meta');
const sourceSelect = document.getElementById('source');
const addButton = document.getElementById('add-object');
const objectsEl = document.getElementById('objects');
const objectCount = document.getElementById('object-count');
const groupSelectedButton = document.getElementById('group-selected');
const ungroupSelectedButton = document.getElementById('ungroup-selected');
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
const mapMaterialRow = document.getElementById('map-material-row');
const mapMaterialSelect = document.getElementById('map-material');
const mapMaterialSizeRow = document.getElementById('map-material-size-row');
const mapMaterialSizeInput = document.getElementById('map-material-size');
const mapMaterialRotationRow = document.getElementById('map-material-rotation-row');
const mapMaterialRotationInput = document.getElementById('map-material-rotation');
const fpsMeter = document.getElementById('fps-meter');
const settingsOpenButton = document.getElementById('settings-open');
const settingsPopover = document.getElementById('settings-popover');
const projectMenuButton = document.getElementById('project-menu-button');
const projectMenu = document.getElementById('project-menu');
const projectReconnectButton = document.getElementById('project-reconnect');
const projectNewTabButton = document.getElementById('project-new-tab');
const projectStatusEl = document.getElementById('project-status');
const projectModeEl = document.getElementById('project-mode');
const projectModeLock = document.getElementById('project-mode-lock');
const projectModeFolder = document.getElementById('project-mode-folder');
const projectModeTip = document.querySelector('.project-mode-tip');
const projectImportInput = document.getElementById('project-import-input');
const fpsToggle = document.getElementById('fps-toggle');
const continuousRenderToggle = document.getElementById('continuous-render-toggle');
const xrayOutlinesToggle = document.getElementById('xray-outlines-toggle');
const pickTransparentToggle = document.getElementById('pick-transparent-toggle');
const rendererModeSelect = document.getElementById('renderer-mode');
const renderStyleModeSelect = document.getElementById('render-style-mode');
const rendererStatusEl = document.getElementById('renderer-status');
const worldOpenButton = document.getElementById('world-open');
const worldPopover = document.getElementById('world-popover');
const worldHdriFile = document.getElementById('world-hdri-file');
const worldHdriClear = document.getElementById('world-hdri-clear');
const worldHdriMeta = document.getElementById('world-hdri-meta');
const worldHdriFields = document.getElementById('world-hdri-fields');
const worldHdriLightingIntensity = document.getElementById('world-hdri-lighting-intensity');
const worldHdriBackgroundOpacity = document.getElementById('world-hdri-background-opacity');
const worldHdriRotation = document.getElementById('world-hdri-rotation');
const worldHdriBackground = document.getElementById('world-hdri-background');
const worldHdriLighting = document.getElementById('world-hdri-lighting');
const worldLightingEnabled = document.getElementById('world-lighting-enabled');
const worldLightingFields = document.getElementById('world-lighting-fields');
const worldExposure = document.getElementById('world-exposure');
const worldAmbientColor = document.getElementById('world-ambient-color');
const worldAmbientIntensity = document.getElementById('world-ambient-intensity');
const worldEnvironmentIntensity = document.getElementById('world-environment-intensity');
const worldEmitterStrength = document.getElementById('world-emitter-strength');
const worldLightsEl = document.getElementById('world-lights');
const worldLightKind = document.getElementById('world-light-kind');
const worldLightAdd = document.getElementById('world-light-add');
const addCameraButton = document.getElementById('add-camera');
const cameraAnimationControls = document.getElementById('camera-animation-controls');
const cameraClipSelect = document.getElementById('camera-clip-select');
const cameraClipNew = document.getElementById('camera-clip-new');
const cameraClipDelete = document.getElementById('camera-clip-delete');
const cameraClipDuration = document.getElementById('camera-clip-duration');
const cameraClipLoop = document.getElementById('camera-clip-loop');
const cameraClipScrub = document.getElementById('camera-clip-scrub');
const cameraClipTime = document.getElementById('camera-clip-time');
const cameraKeyCapture = document.getElementById('camera-key-capture');
const cameraClipPlay = document.getElementById('camera-clip-play');
const cameraClipStop = document.getElementById('camera-clip-stop');
const cameraClipHint = document.getElementById('camera-clip-hint');
const cameraShotControls = document.getElementById('camera-shot-controls');
const cameraShotSelect = document.getElementById('camera-shot-select');
const cameraShotNewButton = document.getElementById('camera-shot-new');
const cameraShotDeleteButton = document.getElementById('camera-shot-delete');
const cameraShotAnimationSelect = document.getElementById('camera-shot-animation');
const cameraShotEnterDuration = document.getElementById('camera-shot-enter-duration');
const cameraShotEnterEasing = document.getElementById('camera-shot-enter-easing');
const cameraShotExitDuration = document.getElementById('camera-shot-exit-duration');
const cameraShotExitEasing = document.getElementById('camera-shot-exit-easing');
const cameraShotReturnSelect = document.getElementById('camera-shot-return');
const cameraShotLockInput = document.getElementById('camera-shot-lock-input');
const cameraShotPreviewButton = document.getElementById('camera-shot-preview');
const cameraShotStopButton = document.getElementById('camera-shot-stop');
const cameraShotHint = document.getElementById('camera-shot-hint');

const attachmentParentRow = document.getElementById('attachment-parent-row');
const attachmentParentSelect = document.getElementById('attachment-parent');
const attachmentControls = document.getElementById('attachment-controls');
const attachmentPosInputs = ['att-pos-x', 'att-pos-y', 'att-pos-z'].map((id) => document.getElementById(id));
const attachmentRotInputs = ['att-rot-x', 'att-rot-y', 'att-rot-z'].map((id) => document.getElementById(id));
const attachmentScaleInputs = ['att-scale-x', 'att-scale-y', 'att-scale-z'].map((id) => document.getElementById(id));
const attachmentPositionLagInput = document.getElementById('att-pos-lag');
const attachmentRotationLagInput = document.getElementById('att-rot-lag');
const attachmentLookEnabled = document.getElementById('att-look-enabled');
const attachmentLookInputs = ['att-look-x', 'att-look-y', 'att-look-z'].map((id) => document.getElementById(id));
const attachmentDetachButton = document.getElementById('attachment-detach');
const attachmentRotationModeSelect = document.getElementById('att-rotation-mode');
const attachmentLockedControls = document.getElementById('att-locked-controls');
const attachmentTurnActionSelect = document.getElementById('att-turn-action');
const attachmentTurnStepInput = document.getElementById('att-turn-step');
const attachmentTurnTimeInput = document.getElementById('att-turn-time');
const attachmentTurnModeSelect = document.getElementById('att-turn-mode');
const inputMovementFrameSelect = document.getElementById('input-movement-frame');
const inputActionListEl = document.getElementById('input-action-list');
const controllerStatusEl = document.getElementById('controller-status');
const controllerSaveProfileButton = document.getElementById('controller-save-profile');
const controllerResetProfileButton = document.getElementById('controller-reset-profile');
const playHintEl = document.getElementById('play-hint');
const priorityRow = document.getElementById('priority-row');
const priorityInput = document.getElementById('render-priority');
const sideColorRow = document.getElementById('side-color-row');
const sideColorButtons = [...document.querySelectorAll('.side-color-mode')];
const sideSolidRow = document.getElementById('side-solid-row');
const sideSolidColorInput = document.getElementById('side-solid-color');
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
const lensSettingsButton = document.getElementById('lens-settings');
const lensPopover = document.getElementById('lens-popover');
const cameraFovSliderRow = document.getElementById('camera-fov-slider-row');
const cameraWarpRow = document.getElementById('camera-warp-row');
const cameraWarpRange = document.getElementById('camera-warp-range');
const cameraWarpOutput = document.getElementById('camera-warp-output');
const cameraFovSliderLabel = document.getElementById('camera-fov-slider-label');
const cameraFovRange = document.getElementById('camera-fov-range');
const axisGizmoEl = document.getElementById('axis-gizmo');
const axisGizmoCanvas = document.getElementById('axis-gizmo-canvas');
const axisGizmoCtx = axisGizmoCanvas.getContext('2d');
const workbench = document.getElementById('workbench');
const graphSurface = document.getElementById('graph-surface');
const graphTitle = document.getElementById('graph-title');
const workbenchGraph = document.getElementById('workbench-graph');
const workbenchTimeline = document.getElementById('workbench-timeline');
const workbenchClose = document.getElementById('workbench-close');
const timelineClipSelect = document.getElementById('timeline-clip');
const timelineNewClipButton = document.getElementById('timeline-new-clip');
const timelineAddKeyButton = document.getElementById('timeline-add-key');
const timelineTracksEl = document.getElementById('timeline-tracks');
const timelinePartSelect = document.getElementById('timeline-part');
const timelinePropertySelect = document.getElementById('timeline-property');
const timelineValueInputs = ['timeline-value-x', 'timeline-value-y', 'timeline-value-z']
  .map((id) => document.getElementById(id));
const timelineEasingSelect = document.getElementById('timeline-easing');
const timelineEasingBezier = document.getElementById('timeline-easing-bezier');
const timelineEasingSteps = document.getElementById('timeline-easing-steps');
const timelineEaseInputs = {
  x1: document.getElementById('timeline-ease-x1'),
  y1: document.getElementById('timeline-ease-y1'),
  x2: document.getElementById('timeline-ease-x2'),
  y2: document.getElementById('timeline-ease-y2'),
  count: document.getElementById('timeline-ease-count'),
  position: document.getElementById('timeline-ease-position'),
};
const timelineEasingPreview = document.getElementById('timeline-easing-preview');
const timelineEventAddButton = document.getElementById('timeline-event-add');
const timelineEventDeleteButton = document.getElementById('timeline-event-delete');
const timelineEventNameInput = document.getElementById('timeline-event-name');
const timelineEventTimeInput = document.getElementById('timeline-event-time');
const timelineEventDurationInput = document.getElementById('timeline-event-duration');
const timelineEventActionType = document.getElementById('timeline-event-action-type');
const timelineEventActionTarget = document.getElementById('timeline-event-action-target');
const timelineEventActionParam = document.getElementById('timeline-event-action-param');
const timelineScrub = document.getElementById('timeline-scrub');
const timelineTimeEl = document.getElementById('timeline-time');
const timelineClearPreview = document.getElementById('timeline-clear-preview');
const timelineDeleteKeyButton = document.getElementById('timeline-delete-key');
const timelinePreviewToggle = document.getElementById('timeline-preview-toggle');
const timelineDurationInput = document.getElementById('timeline-duration');
const timelineLoopInput = document.getElementById('timeline-loop');
const timelineStateSwitch = document.getElementById('timeline-state-switch');
const timelineGraphArea = document.getElementById('timeline-graph-area');
const timelineGraphCanvas = document.getElementById('timeline-canvas');
const timelineStatesEl = document.getElementById('timeline-states');
const renderModeGroup = document.getElementById('render-mode');
const playStartButton = document.getElementById('play-start');
const playPauseButton = document.getElementById('play-pause');
const playStopButton = document.getElementById('play-stop');
const playPlayerSelect = document.getElementById('play-player');
const playAddActorButton = document.getElementById('play-add-actor');
const playStatusEl = document.getElementById('play-status');
const playColliderShape = document.getElementById('play-collider-shape');
const playColliderSizeRow = document.getElementById('play-collider-size-row');
const playColliderSizeInputs = ['play-collider-size-x', 'play-collider-size-y', 'play-collider-size-z']
  .map((id) => document.getElementById(id));
const playTriggerEnabled = document.getElementById('play-trigger-enabled');
const playTriggerAction = document.getElementById('play-trigger-action');
const playTriggerActionRow = document.getElementById('play-trigger-action-row');
const playTriggerLevel = document.getElementById('play-trigger-level');
const playTriggerLevelRow = document.getElementById('play-trigger-level-row');
const playTriggerSpawn = document.getElementById('play-trigger-spawn');
const playTriggerSpawnRow = document.getElementById('play-trigger-spawn-row');
const playTriggerEvent = document.getElementById('play-trigger-event');
const playTriggerEventRow = document.getElementById('play-trigger-event-row');
const playTriggerShotRow = document.getElementById('play-trigger-shot-row');
const playTriggerShot = document.getElementById('play-trigger-shot');
const undoButton = document.getElementById('undo');
const redoButton = document.getElementById('redo');
const imageFileInput = document.getElementById('image-file');
const voxelFileInput = document.getElementById('voxel-file');
const voxelEditRow = document.getElementById('voxel-edit-row');
const voxelEditButton = document.getElementById('voxel-edit-button');
const dropOverlay = document.getElementById('drop-overlay');
const objectContextMenu = document.getElementById('object-context-menu');
const viewportEl = canvas.parentElement;
const alignCountEl = document.getElementById('align-count');
const alignGrid = document.getElementById('align-grid');
const distGrid = document.getElementById('dist-grid');
const rearrangeRow = document.getElementById('rearrange-row');
const alignRelative = document.getElementById('align-relative');
const alignAsGroupButton = document.getElementById('align-as-group');
const alignPreserveGroupsButton = document.getElementById('align-preserve-groups');
const overlapApply = document.getElementById('overlap-apply');
const overlapInputs = ['x', 'y', 'z'].map((axis) => document.getElementById(`overlap-${axis}`));
const exportOpenButton = document.getElementById('export-open');
const exportBackdrop = document.getElementById('export-backdrop');
const filesDialogEl = document.getElementById('files-dialog');
const exportTitle = document.getElementById('export-title');
const exportSource = document.getElementById('export-source');
const exportStyle = document.getElementById('export-style');
const exportWidth = document.getElementById('export-width');
const exportHeight = document.getElementById('export-height');
const exportAspectLock = document.getElementById('export-aspect-lock');
const exportFormat = document.getElementById('export-format');
const exportQualityRow = document.getElementById('export-quality-row');
const exportQuality = document.getElementById('export-quality');
const exportQualityOutput = document.getElementById('export-quality-output');
const exportMotionRow = document.getElementById('export-motion-row');
const exportMotion = document.getElementById('export-motion');
let exportMotionUserSelected = false;
const exportRangeRow = document.getElementById('export-range-row');
const exportRangeStart = document.getElementById('export-range-start');
const exportRangeEnd = document.getElementById('export-range-end');
const exportFpsRow = document.getElementById('export-fps-row');
const exportFps = document.getElementById('export-fps');
const exportBackground = document.getElementById('export-background');
const exportMeta = document.getElementById('export-meta');
const exportRunButton = document.getElementById('export-run');
const cameraFitControls = document.getElementById('camera-fit-controls');
const fitDistance = document.getElementById('fit-distance');
const fitMargin = document.getElementById('fit-margin');
const fitKeepButton = document.getElementById('fit-keep');
const fitAimToggle = document.getElementById('fit-aim-toggle');
const fitHint = document.getElementById('fit-hint');
const fitCropToggle = document.getElementById('fit-crop-toggle');
const faceCameraRow = document.getElementById('face-camera-row');
const faceAxisButtons = ['x', 'y', 'z'].map((axis) =>
  document.querySelector(`.face-buttons button[data-axis="${axis}"]`));
const faceActionButtons = ['all', 'none'].map((action) =>
  document.querySelector(`.face-buttons button[data-face-action="${action}"]`));
const faceCameraModeRow = document.getElementById('face-camera-mode-row');
const faceModeButtons = ['active', 'camera'].map((mode) =>
  document.querySelector(`.face-buttons button[data-face-mode="${mode}"]`));

const PROJECT_MODE_KEY = 'setpiece-project-mode';

const state = createEditorState({ initialProjectMode });
let voxelStudio = null;
let voxelStudioReturnState = null;
state.playback = null;
state.animationPreview = null;
state.animationClipId = null;
state.timelineTime = 0;
state.timelineKey = null;
state.timelineStateName = null;
state.timelineDrag = null;
state.timelinePreviewPlaying = false;
state.timelineTransition = null;
state.keyframeOverlayDebug = null;
state.selectedPart = null; // primary/only virtual SVG component selection
state.selectedParts = []; // ordered { objectId, part } multi-part selection
state.vectorCollapsed = new Set();
state.vectorPartCollapsed = new Set();
state.exportOverride = null;


// --- world: HDRI environment and lighting ----------------------------------

state.world = state.world || {
  hdri: { asset: null, name: null, intensity: 1, rotation: 0, background: true, lighting: true },
  lighting: {
    enabled: false, exposure: 1, ambientColor: '#ffffff', ambientIntensity: 0.15,
    environmentIntensity: 1, emitterStrength: 4, lights: [],
  },
};
state.worldHdriAssets = state.worldHdriAssets || new Map();

function cloneWorldSettings(world = state.world) {
  return JSON.parse(JSON.stringify(world || {}));
}

function hasMaterialDisplacement(object) {
  return Boolean(object?.materialOffsetExpression || object?.materialHeightExpression);
}

function invalidateWorldCaches() {
  state.worldRevision = (state.worldRevision || 0) + 1;
  state.worldCaches = null;
  state.lightingFrame = null;
  state.backgroundCache = null;
}

function hdriAssetMap() {
  if (!state.worldHdriAssets) state.worldHdriAssets = new Map();
  return state.worldHdriAssets;
}

function resolveSelectedHdri() {
  const id = state.world?.hdri?.asset;
  const record = id ? hdriAssetMap().get(id) : null;
  state.worldHdriAsset = record?.asset || null;
  state.worldEnvironment = record?.env || null;
  state.worldHdriMeta = record?.meta || null;
  return record;
}

async function decodeHdriBytes(bytes, { name = 'HDRI', mime = '' } = {}) {
  const hdr = await decodeHdrEnvironment(bytes, { name });
  if (hdr) return hdr;
  const blob = new Blob([bytes], { type: mime || 'image/png' });
  const bitmap = await createImageBitmap(blob);
  const sourceW = bitmap.width || 1;
  const sourceH = bitmap.height || 1;
  const scale = Math.min(1, 2048 / sourceW, 1024 / sourceH);
  const width = Math.max(2, Math.round(sourceW * scale));
  const height = Math.max(1, Math.round(sourceH * scale));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(bitmap, 0, 0, width, height);
  bitmap.close?.();
  const pixels = ctx.getImageData(0, 0, width, height);
  return {
    env: createEnvironmentFromRgba(width, height, pixels.data, name),
    meta: { width, height, format: 'Equirectangular image' },
  };
}

function hdriLightingIntensityValue(hdri = state.world?.hdri) {
  const value = Number(hdri?.lightingIntensity ?? hdri?.intensity);
  return Number.isFinite(value) ? Math.max(0, value) : 1;
}

function hdriBackgroundOpacityValue(hdri = state.world?.hdri) {
  const value = Number(hdri?.backgroundOpacity);
  return Number.isFinite(value) ? Math.max(0, value) : 1;
}

function registerHdriAsset(asset, env, meta) {
  hdriAssetMap().set(asset.id, { asset, env, meta });
  state.world = state.world || {};
  state.world.hdri = state.world.hdri || {};
  state.world.hdri.asset = asset.id;
  state.world.hdri.name = asset.name || null;
  if (state.world.hdri.lightingIntensity == null) {
    state.world.hdri.lightingIntensity = hdriLightingIntensityValue(state.world.hdri);
  }
  state.world.hdri.intensity = hdriLightingIntensityValue(state.world.hdri);
  if (state.world.hdri.backgroundOpacity == null) state.world.hdri.backgroundOpacity = 1;
  resolveSelectedHdri();
  invalidateWorldCaches();
}

async function loadHdriFile(file) {
  if (!file) return null;
  const bytes = new Uint8Array(await file.arrayBuffer());
  const name = file.name || 'environment.hdr';
  const mime = file.type || (/\.hdr$/i.test(name) ? 'image/vnd.radiance' : /\.exr$/i.test(name) ? 'image/x-exr' : 'image/png');
  const decoded = await decodeHdriBytes(bytes, { name, mime });
  const asset = {
    id: `asset${++state.assetSeq}`,
    name,
    mime,
    bytes,
    text: null,
    blob: null,
    src: null,
    persisted: false,
  };
  const before = captureHistorySnapshot();
  registerHdriAsset(asset, decoded.env, decoded.meta);
  syncWorldUI();
  refreshGraphLightingContext();
  pushHistory(before);
  markProjectDirty();
  requestRender(1);
  return asset;
}

function clearWorldHdri() {
  if (!state.world?.hdri?.asset) return;
  const before = captureHistorySnapshot();
  state.world.hdri.asset = null;
  state.world.hdri.name = null;
  resolveSelectedHdri();
  invalidateWorldCaches();
  syncWorldUI();
  refreshGraphLightingContext();
  pushHistory(before);
  markProjectDirty();
  requestRender(1);
}

function ensureWorldCaches() {
  const world = state.world || {};
  const hdri = world.hdri || {};
  const env = state.worldEnvironment || null;
  const lightingIntensity = hdriLightingIntensityValue(hdri);
  const backgroundOpacity = hdriBackgroundOpacityValue(hdri);
  const backgroundGain = backgroundOpacity > 1 ? backgroundOpacity : 1;
  const key = [
    env ? `${env.name || 'env'}:${env.width}x${env.height}:${env.data?.length || 0}` : 'none',
    Number(hdri.rotation) || 0,
    lightingIntensity,
    backgroundOpacity,
    Number(world.lighting?.exposure) || 1,
    Number(hdri.lighting) === 0 ? 0 : 1,
  ].join('|');
  if (state.worldCaches?.key === key) return state.worldCaches;
  const rotation = Number(hdri.rotation) || 0;
  const envSH = env ? environmentIrradianceSH(env, rotation) : null;
  const radianceSH = env ? environmentRadianceSH(env, rotation) : null;
  let background = null;
  if (env) {
    // Background opacity is independent from HDRI lighting intensity: <=100%
    // blends the sky over the normal viewport gradient (0% hides it entirely);
    // >100% boosts the cached sky brightness before tonemapping.
    const pixels = environmentBackgroundPixels(env, {
      width: 1024,
      height: 512,
      rotation,
      intensity: backgroundGain,
      exposure: Math.max(0.01, Number(world.lighting?.exposure) || 1),
    });
    background = document.createElement('canvas');
    background.width = pixels.width;
    background.height = pixels.height;
    background.getContext('2d').putImageData(
      new ImageData(pixels.data, pixels.width, pixels.height), 0, 0,
    );
  }
  state.worldCaches = { key, envSH, radianceSH, background };
  state.lightingFrame = null;
  return state.worldCaches;
}

function worldLightingActive() {
  return state.renderMode === 'rendered' && Boolean(state.world?.lighting?.enabled);
}

function worldHdriVisibleInViewport() {
  return state.renderMode === 'rendered'
    && Boolean(state.world?.hdri?.background)
    && Boolean(state.worldEnvironment)
    && hdriBackgroundOpacityValue() > 0;
}

function collectMaterialEmitters(excludeObjectId = null) {
  const emitters = [];
  for (const object of state.objects) {
    if (excludeObjectId && object.id === excludeObjectId) continue;
    if (!objectVisible(object)) continue;
    const emission = object.materialEmission;
    if (!Array.isArray(emission) || emission.length < 3) continue;
    const peak = Math.max(emission[0], emission[1], emission[2]);
    if (!(peak > 0.02)) continue;
    const color = emission.slice(0, 3).map((channel) => (
      srgbChannelToLinear(clamp(Number(channel) || 0, 0, 1))
    ));
    let center;
    try {
      center = objectWorldBounds(object).center;
    } catch {
      center = [object.matrix[12] || 0, object.matrix[13] || 0, object.matrix[14] || 0];
    }
    emitters.push({
      position: center,
      color,
      intensity: Math.max(0.25, peak),
      range: Math.max(120, Number(state.sceneRadius) * 4 || 400),
    });
  }
  return emitters;
}

function currentLightingFrame({ rendered = state.renderMode === 'rendered', excludeObjectId = null } = {}) {
  const caches = ensureWorldCaches();
  const prepared = prepareLighting(state.world, state.worldEnvironment, {
    envSH: caches.envSH,
    emitters: collectMaterialEmitters(excludeObjectId),
  });
  if (!rendered || !state.world?.lighting?.enabled) {
    return { ...prepared, enabled: false };
  }
  return prepared;
}

function previewSurfaceContext(object) {
  const base = object ? objectDisplayMatrix(object) : M4.identity();
  const size = Array.isArray(object?.size) ? object.size : [100, 100];
  let matrix = base;
  let surfaceSize = [Number(size[0]) || 100, Number(size[1]) || 100];
  let normal = normalize3([base[8], base[9], base[10]], [0, 0, 1]);
  if (object?.kind === 'cube') {
    // The graph material is sampled on the cube's top face: local +Z in the
    // shader is the cube's local +Y.
    const xAxis = normalize3([base[0], base[1], base[2]], [1, 0, 0]);
    const topNormal = normalize3([base[4], base[5], base[6]], [0, 1, 0]);
    const yAxis = normalize3([
      topNormal[1] * xAxis[2] - topNormal[2] * xAxis[1],
      topNormal[2] * xAxis[0] - topNormal[0] * xAxis[2],
      topNormal[0] * xAxis[1] - topNormal[1] * xAxis[0],
    ], [0, 0, 1]);
    const t = [base[12], base[13], base[14]];
    matrix = [
      xAxis[0], xAxis[1], xAxis[2], 0,
      yAxis[0], yAxis[1], yAxis[2], 0,
      topNormal[0], topNormal[1], topNormal[2], 0,
      t[0], t[1], t[2], 1,
    ];
    surfaceSize = [Number(size[0]) || 100, Number(size[2]) || 100];
    normal = topNormal;
  }
  const worldPos = M4.transformPoint(matrix, surfaceSize[0] / 2, surfaceSize[1] / 2, 0);
  const cameraPos = state.last?.camera?.eye || [0, 0, 500];
  const viewDir = normalize3([
    cameraPos[0] - worldPos[0], cameraPos[1] - worldPos[1], cameraPos[2] - worldPos[2],
  ], [0, 0, 1]);
  return {
    matrix,
    size: surfaceSize,
    normal,
    worldPos,
    viewDir,
    cameraPos,
  };
}

function graphPreviewContext() {
  const object = state.objects.find((entry) => entry.id === state.graphTargetId);
  const caches = ensureWorldCaches();
  const lighting = currentLightingFrame({ excludeObjectId: state.graphTargetId });
  const surface = previewSurfaceContext(object);
  return {
    world: state.world,
    environment: state.worldEnvironment,
    envSH: caches.envSH,
    radianceSH: caches.radianceSH,
    lighting,
    surfaceMatrix: surface.matrix,
    surfaceSize: surface.size,
    cameraPos: surface.cameraPos,
    surface: {
      worldPos: surface.worldPos,
      normal: surface.normal,
      viewDir: surface.viewDir,
    },
  };
}

function lightingCacheKey(lighting) {
  if (!lighting?.enabled) return '0';
  const round = (values, digits) => (values || []).map((value) => Number(Number(value).toFixed(digits)));
  return JSON.stringify({
    exposure: Number(Number(lighting.exposure || 1).toFixed(4)),
    ambient: round(lighting.ambient, 4),
    env: lighting.envSH ? lighting.envSH.map((entry) => round(entry, 3)) : null,
    lights: lighting.lights.map((light) => [
      light.kind,
      round(light.color, 4),
      round(light.position, 2),
      round(light.direction, 3),
      Number((light.range || 0).toFixed(2)),
      Number((light.cosOuter ?? -1).toFixed(4)),
      Number((light.cosInner ?? -1).toFixed(4)),
    ]),
  });
}

function rotateDirection(matrix, x, y, z) {
  return [
    matrix[0] * x + matrix[4] * y + matrix[8] * z,
    matrix[1] * x + matrix[5] * y + matrix[9] * z,
    matrix[2] * x + matrix[6] * y + matrix[10] * z,
  ];
}

function objectUsesGraphLighting(object) {
  return Boolean(object?.materialScene || object?.materialFlatScene || object?.materialSideScene
    || object?.materialRaster || hasMaterialDisplacement(object));
}

/**
 * CPU lighting oracle for the legacy compositor: shade one flat-plane entry
 * canvas by intersecting each visible pixel ray with the entry plane. The
 * retained WebGL2 path does the same equation in its fragment shaders; this
 * keeps CPU mode and export fallbacks visually consistent.
 */
function shadeCanvasPlane(canvas, entry, camera, lighting, bounds = null) {
  if (!lighting?.enabled || !canvas || !camera) return;
  if (!entry?.root || objectUsesGraphLighting(entry.object)) return;
  if (entry.side === 'sides' || entry.voxelMesh || entry.meshMaterial) return;
  const width = canvas.width;
  const height = canvas.height;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  const image = context.getImageData(0, 0, width, height);
  const data = image.data;
  const root = entry.root;
  const normal = normalize3([root[8], root[9], root[10]], [0, 0, 1]);
  const planeOrigin = [root[12], root[13], root[14]];
  const invView = M4.invert(camera.view);
  if (!invView) return;
  const cameraEye = [invView[12], invView[13], invView[14]];
  const ray = { origin: [0, 0, 0], direction: [0, 0, 0] };
  const boundWidth = bounds ? (bounds.width ?? bounds.w ?? 0) : width;
  const boundHeight = bounds ? (bounds.height ?? bounds.h ?? 0) : height;
  const minX = Math.max(0, Math.floor(bounds ? bounds.x : 0));
  const minY = Math.max(0, Math.floor(bounds ? bounds.y : 0));
  const maxX = Math.min(width - 1, Math.ceil((bounds ? bounds.x : 0) + boundWidth));
  const maxY = Math.min(height - 1, Math.ceil((bounds ? bounds.y : 0) + boundHeight));
  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      const index = (y * width + x) * 4;
      if (data[index + 3] <= 1) continue;
      camera.rayFromScreenInto(x + 0.5, y + 0.5, ray);
      const worldRayDirection = rotateDirection(invView, ray.direction[0], ray.direction[1], ray.direction[2]);
      const denominator = dot3(normal, worldRayDirection);
      if (Math.abs(denominator) < 1e-9) continue;
      const worldOrigin = M4.transformPoint(invView, ray.origin[0], ray.origin[1], ray.origin[2]);
      const toPlane = [
        planeOrigin[0] - worldOrigin[0],
        planeOrigin[1] - worldOrigin[1],
        planeOrigin[2] - worldOrigin[2],
      ];
      const t = dot3(normal, toPlane) / denominator;
      if (t <= 0) continue;
      const worldPos = [
        worldOrigin[0] + worldRayDirection[0] * t,
        worldOrigin[1] + worldRayDirection[1] * t,
        worldOrigin[2] + worldRayDirection[2] * t,
      ];
      const viewDir = camera.type === 'orthographic'
        ? [-worldRayDirection[0], -worldRayDirection[1], -worldRayDirection[2]]
        : [cameraEye[0] - worldPos[0], cameraEye[1] - worldPos[1], cameraEye[2] - worldPos[2]];
      const base = [
        srgbChannelToLinear(data[index] / 255),
        srgbChannelToLinear(data[index + 1] / 255),
        srgbChannelToLinear(data[index + 2] / 255),
      ];
      const shaded = shadeSurface({
        baseColor: base,
        normal,
        worldPos,
        viewDir,
        roughness: 0.6,
        metallic: 0,
        emission: entry.object.materialEmission || [0, 0, 0],
        lighting,
      });
      data[index] = Math.round(linearChannelToSrgb(shaded[0]) * 255);
      data[index + 1] = Math.round(linearChannelToSrgb(shaded[1]) * 255);
      data[index + 2] = Math.round(linearChannelToSrgb(shaded[2]) * 255);
    }
  }
  context.putImageData(image, 0, 0);
}

function refreshGraphLightingContext() {
  if (state.graphEditor?.refresh) {
    try {
      state.graphEditor.refresh();
    } catch (error) {
      console.warn('graph lighting refresh failed', error);
    }
  }
}

function hdriBackgroundCanvas() {
  const caches = ensureWorldCaches();
  return caches.background || null;
}

function drawHdriBackground(context, width, height, camera = null, { rendered = state.renderMode === 'rendered' } = {}) {
  if (!rendered || !state.world?.hdri?.background || !state.worldEnvironment) return false;
  if (hdriBackgroundOpacityValue() <= 0) return false;
  const pano = hdriBackgroundCanvas();
  if (!pano) return false;
  const cam = camera || state.last?.camera || null;
  let forward = [0, 0, -1];
  if (cam?.view) {
    const inverse = M4.invert(cam.view);
    if (inverse) {
      const dir = M4.transform(inverse, 0, 0, 1, 0);
      forward = normalize3([dir[0], dir[1], dir[2]], [0, 0, 1]);
    }
  } else if (cam?.eye && state.view?.target) {
    forward = normalize3([
      state.view.target[0] - cam.eye[0],
      state.view.target[1] - cam.eye[1],
      state.view.target[2] - cam.eye[2],
    ], [0, 0, 1]);
  } else {
    const yaw = rad(state.view?.yaw || 0);
    const pitch = rad(state.view?.pitch || 0);
    forward = [-Math.sin(yaw) * Math.cos(pitch), -Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch)];
  }
  const yaw = Math.atan2(forward[0], -forward[2]);
  const pitch = Math.asin(clamp(forward[1], -1, 1));
  const lens = cam?.type || state.view?.lens || 'perspective';
  const fovDeg = lens === 'fisheye'
    ? 180
    : (cam?.fov || (lens === 'orthographic' ? 45 : state.view?.fov) || 45);
  const fovH = clamp(fovDeg, 10, 340) * Math.PI / 180;
  const aspect = width / Math.max(1, height);
  const fovV = 2 * Math.atan(Math.tan(fovH / 2) / Math.max(0.05, aspect));
  const spanU = clamp((fovH / (Math.PI * 2)), 0.015, 1);
  const spanV = clamp((fovV / Math.PI), 0.015, 1);
  const sw = spanU * pano.width;
  const sh = spanV * pano.height;
  const centerU = (0.5 + yaw / (Math.PI * 2)) % 1;
  const centerV = 0.5 - pitch / Math.PI;
  const sx = centerU * pano.width - sw / 2;
  const sy = clamp(centerV * pano.height - sh / 2, 0, Math.max(0, pano.height - sh));
  const scaleX = width / sw;
  const scaleY = height / sh;
  const destW = pano.width * scaleX;
  const destH = pano.height * scaleY;
  const destY = -sy * scaleY;
  context.save();
  context.beginPath();
  context.rect(0, 0, width, height);
  context.clip();
  // Fill the vertical poles with the nearest edge colour when pitch reaches
  // the zenith/nadir, then tile the equirect strip horizontally around the seam.
  const kStart = Math.floor(sx / pano.width) - 1;
  const kEnd = Math.floor((sx + sw) / pano.width) + 1;
  for (let k = kStart; k <= kEnd; k++) {
    const destX = (k * pano.width - sx) * scaleX;
    context.drawImage(pano, destX, destY, destW, destH);
  }
  context.restore();
  return true;
}

function syncWorldLightCard(card, light, index) {
  const set = (selector, value) => {
    const input = card.querySelector(selector);
    if (input && input.type !== 'checkbox' && document.activeElement !== input) input.value = String(value ?? '');
    if (input && input.type === 'checkbox') input.checked = Boolean(value);
  };
  set('[data-world-field="enabled"]', light.enabled !== false);
  set('[data-world-field="name"]', light.name || `Light ${index + 1}`);
  set('[data-world-field="kind"]', light.kind || 'directional');
  set('[data-world-field="color"]', light.color || '#ffffff');
  set('[data-world-field="intensity"]', light.intensity ?? 1);
  for (const axis of ['x', 'y', 'z']) {
    set(`[data-world-field="direction-${axis}"]`, (light.direction || [0.45, 0.82, 0.36])[['x', 'y', 'z'].indexOf(axis)]);
    set(`[data-world-field="position-${axis}"]`, (light.position || [80, 120, 80])[['x', 'y', 'z'].indexOf(axis)]);
    set(`[data-world-field="target-${axis}"]`, (light.target || [0, 0, 0])[['x', 'y', 'z'].indexOf(axis)]);
  }
  set('[data-world-field="range"]', light.range ?? 500);
  set('[data-world-field="coneAngle"]', light.coneAngle ?? 35);
  set('[data-world-field="penumbra"]', light.penumbra ?? 0.45);
}

function buildWorldLightCard(light, index) {
  const card = document.createElement('div');
  card.className = 'world-light-card';
  card.dataset.worldLight = String(index);
  const head = document.createElement('div');
  head.className = 'world-light-head';
  head.innerHTML = `
    <input type="checkbox" data-world-field="enabled" title="Enable light" aria-label="Enable light">
    <input type="text" data-world-field="name" aria-label="Light name" title="Light name">
    <select data-world-field="kind" aria-label="Light type" title="Light type">
      <option value="directional">Directional</option>
      <option value="point">Point</option>
      <option value="spot">Spot</option>
    </select>
    <button type="button" class="world-btn" data-world-remove title="Remove light" aria-label="Remove light">&times;</button>
  `;
  const body = document.createElement('div');
  body.innerHTML = `
    <div class="world-light-grid">
      <label>Colour<input type="color" data-world-field="color"></label>
      <label>Intensity<input type="number" data-world-field="intensity" min="0" step="0.1"></label>
      <label data-world-row="range">Range<input type="number" data-world-field="range" min="1" step="10"></label>
    </div>
    <div class="world-light-grid" data-world-row="direction">
      <label>Dir X<input type="number" data-world-field="direction-x" step="0.1"></label>
      <label>Dir Y<input type="number" data-world-field="direction-y" step="0.1"></label>
      <label>Dir Z<input type="number" data-world-field="direction-z" step="0.1"></label>
    </div>
    <div class="world-light-grid" data-world-row="position">
      <label>Pos X<input type="number" data-world-field="position-x" step="10"></label>
      <label>Pos Y<input type="number" data-world-field="position-y" step="10"></label>
      <label>Pos Z<input type="number" data-world-field="position-z" step="10"></label>
    </div>
    <div class="world-light-grid" data-world-row="target">
      <label>Target X<input type="number" data-world-field="target-x" step="10"></label>
      <label>Target Y<input type="number" data-world-field="target-y" step="10"></label>
      <label>Target Z<input type="number" data-world-field="target-z" step="10"></label>
    </div>
    <div class="world-light-grid" data-world-row="cone">
      <label>Cone°<input type="number" data-world-field="coneAngle" min="1" max="89" step="1"></label>
      <label>Softness<input type="number" data-world-field="penumbra" min="0" max="1" step="0.05"></label>
    </div>
  `;
  card.append(head, body);
  syncWorldLightCard(card, light, index);
  const updateLight = (mutate, { history = true } = {}) => {
    const before = history ? captureHistorySnapshot() : null;
    mutate();
    invalidateWorldCaches();
    state.lightingFrame = null;
    syncWorldLightCard(card, light, index);
    refreshGraphLightingContext();
    if (history) pushHistory(before);
    markProjectDirty();
    requestRender(1);
  };
  card.addEventListener('change', (event) => {
    const field = event.target?.dataset?.worldField;
    if (!field) return;
    updateLight(() => {
      if (field === 'enabled') light.enabled = event.target.checked;
      else if (field === 'name') light.name = event.target.value;
      else if (field === 'kind') light.kind = event.target.value;
      else if (field === 'color') light.color = event.target.value;
      else if (['intensity', 'range', 'coneAngle', 'penumbra'].includes(field)) {
        light[field] = Math.max(field === 'intensity' || field === 'range' ? 0 : -1, Number(event.target.value) || 0);
      } else if (field.startsWith('direction-')) {
        light.direction = light.direction || [0.45, 0.82, 0.36];
        light.direction[['x', 'y', 'z'].indexOf(field.slice(-1))] = Number(event.target.value) || 0;
      } else if (field.startsWith('position-')) {
        light.position = light.position || [80, 120, 80];
        light.position[['x', 'y', 'z'].indexOf(field.slice(-1))] = Number(event.target.value) || 0;
      } else if (field.startsWith('target-')) {
        light.target = light.target || [0, 0, 0];
        light.target[['x', 'y', 'z'].indexOf(field.slice(-1))] = Number(event.target.value) || 0;
      }
      syncWorldLightRows(card, light);
    });
  });
  card.querySelector('[data-world-remove]')?.addEventListener('click', () => {
    const before = captureHistorySnapshot();
    state.world.lighting.lights.splice(index, 1);
    invalidateWorldCaches();
    syncWorldUI();
    refreshGraphLightingContext();
    pushHistory(before);
    markProjectDirty();
    requestRender(1);
  });
  syncWorldLightRows(card, light);
  return card;
}

function syncWorldLightRows(card, light) {
  const kind = light.kind || 'directional';
  const show = (row, visible) => {
    const el = card.querySelector(`[data-world-row="${row}"]`);
    if (el) el.hidden = !visible;
  };
  show('direction', kind !== 'point');
  show('position', kind === 'point' || kind === 'spot');
  show('target', kind === 'spot');
  show('cone', kind === 'spot');
  show('range', kind !== 'directional');
}

function syncWorldUI() {
  if (!worldPopover) return;
  const world = state.world || {};
  const hdri = world.hdri || {};
  const lighting = world.lighting || {};
  const record = resolveSelectedHdri();
  if (worldHdriMeta) {
    worldHdriMeta.textContent = record
      ? `${record.asset.name || 'HDRI'} · ${record.meta.width}×${record.meta.height} · ${record.meta.format}`
      : 'No HDRI loaded';
  }
  if (worldHdriClear) worldHdriClear.disabled = !hdri.asset;
  if (worldHdriFields) worldHdriFields.classList.toggle('world-disabled', !hdri.asset);
  const formatPercent = (value) => String(Math.round(value * 1000) / 10);
  if (worldHdriLightingIntensity) {
    worldHdriLightingIntensity.value = formatPercent(hdriLightingIntensityValue(hdri));
  }
  if (worldHdriBackgroundOpacity) {
    worldHdriBackgroundOpacity.value = formatPercent(hdriBackgroundOpacityValue(hdri));
  }
  if (worldHdriRotation) worldHdriRotation.value = String(hdri.rotation ?? 0);
  if (worldHdriBackground) worldHdriBackground.checked = hdri.background !== false;
  if (worldHdriLighting) worldHdriLighting.checked = hdri.lighting !== false;
  if (worldLightingEnabled) worldLightingEnabled.checked = Boolean(lighting.enabled);
  if (worldLightingFields) worldLightingFields.classList.toggle('world-disabled', !lighting.enabled);
  if (worldExposure) worldExposure.value = String(lighting.exposure ?? 1);
  if (worldAmbientColor) worldAmbientColor.value = lighting.ambientColor || '#ffffff';
  if (worldAmbientIntensity) worldAmbientIntensity.value = String(lighting.ambientIntensity ?? 0.15);
  if (worldEnvironmentIntensity) worldEnvironmentIntensity.value = String(lighting.environmentIntensity ?? 1);
  if (worldEmitterStrength) worldEmitterStrength.value = String(lighting.emitterStrength ?? 4);
  if (worldLightsEl) {
    worldLightsEl.replaceChildren();
    (lighting.lights || []).forEach((light, index) => {
      worldLightsEl.appendChild(buildWorldLightCard(light, index));
    });
    if (!(lighting.lights || []).length) {
      const empty = document.createElement('div');
      empty.className = 'world-hdri-meta';
      empty.textContent = 'No world lights yet.';
      worldLightsEl.appendChild(empty);
    }
  }
}

function mutateWorldSettings(mutator, { history = true, caches = true } = {}) {
  const before = history ? captureHistorySnapshot() : null;
  mutator(state.world);
  if (caches) invalidateWorldCaches();
  state.lightingFrame = null;
  syncWorldUI();
  refreshGraphLightingContext();
  if (history) pushHistory(before);
  markProjectDirty();
  requestRender(1);
}

// History snapshots store logical state; object records keep their parsed
// scene/texture references so undoing a delete stays cheap.
const captureHistorySnapshot = (includeView = false) => captureSnapshot(state, includeView);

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
  markProjectDirty();
}

function restoreHistorySnapshot(snapshot) {
  cancelViewSnap();
  stopCameraShotPreview({ restore: false, request: false });
  state.history.restoring = true;
  state.objects = snapshot.objects.map((object) => ({
    ...object,
    matrix: object.matrix.slice(),
    minDimensions: Array.isArray(object.minDimensions) ? object.minDimensions.slice() : object.minDimensions,
    boundsAnchors: Array.isArray(object.boundsAnchors) ? object.boundsAnchors.slice() : object.boundsAnchors,
    partTransforms: object.partTransforms
      ? JSON.parse(JSON.stringify(object.partTransforms))
      : undefined,
    partVisibility: object.partVisibility
      ? JSON.parse(JSON.stringify(object.partVisibility))
      : undefined,
    partOpacity: object.partOpacity
      ? JSON.parse(JSON.stringify(object.partOpacity))
      : undefined,
    faceCamera: { ...(object.faceCamera || { x: false, y: false, z: false, mode: 'active' }) },
  }));
  const snapshotCameras = Array.isArray(snapshot.cameras) && snapshot.cameras.length
    ? snapshot.cameras
    : [snapshot.camera];
  state.cameras = snapshotCameras.map((camera, index) => cloneCameraStateFrom(
    normalizeCameraRecord(camera, index),
  ));
  state.cameraSeq = snapshot.cameraSeq || state.cameras.length;
  state.activeCameraId = state.cameras.some((camera) => camera.id === snapshot.activeCameraId)
    ? snapshot.activeCameraId
    : state.cameras[0].id;
  state.camera = state.cameras.find((camera) => camera.id === state.activeCameraId) || state.cameras[0];
  if (snapshot.cameraAnimations) {
    state.cameraAnimations = JSON.parse(JSON.stringify(snapshot.cameraAnimations));
  }
  if (Array.isArray(snapshot.attachments)) {
    state.attachments = JSON.parse(JSON.stringify(snapshot.attachments));
  }
  state.attachmentSeq = snapshot.attachmentSeq || state.attachments?.length || 0;
  if (Array.isArray(snapshot.cameraShots)) {
    state.cameraShots = JSON.parse(JSON.stringify(snapshot.cameraShots));
  }
  state.cameraShotSeq = snapshot.cameraShotSeq || state.cameraShots?.length || 0;
  if (snapshot.input) state.input = JSON.parse(JSON.stringify(snapshot.input));
  state.cameraClipId = state.cameraAnimations?.[0]?.id || null;
  state.cameraAnimTime = 0;
  stopCameraAnimationPlayback();
  clearCameraAnimationPreview();
  state.groups = (snapshot.groups || []).map((group) => ({ ...group }));
  if (snapshot.materials) state.materials = JSON.parse(JSON.stringify(snapshot.materials));
  if (snapshot.colliders) state.colliders = JSON.parse(JSON.stringify(snapshot.colliders));
  if (snapshot.triggers) state.triggers = JSON.parse(JSON.stringify(snapshot.triggers));
  if (snapshot.animations) state.animations = JSON.parse(JSON.stringify(snapshot.animations));
  hydratePartTrackPivots();
  if (snapshot.stateMachines) state.stateMachines = JSON.parse(JSON.stringify(snapshot.stateMachines));
  if (snapshot.rig) state.rig = JSON.parse(JSON.stringify(snapshot.rig));
  if (snapshot.voxel) state.voxel = JSON.parse(JSON.stringify(snapshot.voxel));
  if (snapshot.scripts) state.scripts = normalizeScriptsSection(snapshot.scripts);
  if (snapshot.play) state.play = JSON.parse(JSON.stringify(snapshot.play));
  if (snapshot.world) {
    state.world = cloneWorldSettings(snapshot.world);
    resolveSelectedHdri();
    invalidateWorldCaches();
    syncWorldUI();
  }
  state.cameraInSelection = Boolean(snapshot.cameraInSelection);
  state.objectSeq = snapshot.objectSeq;
  state.groupSeq = snapshot.groupSeq || state.groupSeq;
  state.sceneRadius = snapshot.sceneRadius;
  if (snapshot.view) state.view = { ...snapshot.view, target: [...snapshot.view.target] };
  const selected = snapshot.selected;
  const selectedIds = (snapshot.selectedIds || (selected?.kind === 'object' ? [selected.id] : []))
    .filter((id) => state.objects.some((object) => object.id === id));
  state.selectedIds = selectedIds;
  if (selected?.kind === 'camera') {
    state.selected = { kind: 'camera', id: selected.id || state.activeCameraId };
  } else if (selected && selected.kind === 'object' && selectedIds.includes(selected.id)) {
    state.selected = { ...selected };
  } else if (selectedIds.length) {
    state.selected = { kind: 'object', id: selectedIds[selectedIds.length - 1] };
  } else {
    state.selected = null;
  }
  state.selectedParts = [];
  const snapshotParts = Array.isArray(snapshot.selectedParts)
    ? snapshot.selectedParts
    : (snapshot.selectedPart ? [snapshot.selectedPart] : []);
  for (const entry of snapshotParts) {
    if (!entry?.objectId || !entry.part) continue;
    if (!selectedIds.includes(entry.objectId)) continue;
    const object = state.objects.find((candidate) => candidate.id === entry.objectId);
    if (!object || object.kind !== 'svg') continue;
    if (!vectorPartsFor(object)?.nodes.has(entry.part)) continue;
    if (state.selectedParts.some((candidate) => candidate.objectId === entry.objectId && candidate.part === entry.part)) continue;
    state.selectedParts.push({ objectId: entry.objectId, part: entry.part });
  }
  state.selectedPart = state.selectedParts.length ? { ...state.selectedParts[state.selectedParts.length - 1] } : null;
  syncToolbar();
  syncLensControls();
  syncInputUI();
  updateObjectList();
  updateSceneMeta();
  updateInspector();
  state.history.restoring = false;
  syncHistoryButtons();
  if (state.workbenchPanel === 'timeline') {
    syncTimelineUI();
    if (state.animationPreview) applyTimelinePreview();
  }
  requestFullRender();
}

function undoHistory() {
  if (state.modal || state.history.undo.length === 0) return;
  const current = captureHistorySnapshot(true);
  const previous = state.history.undo.pop();
  state.history.redo.push(current);
  restoreHistorySnapshot(previous);
  markProjectDirty();
}

function redoHistory() {
  if (state.modal || state.history.redo.length === 0) return;
  const current = captureHistorySnapshot(true);
  const next = state.history.redo.pop();
  state.history.undo.push(current);
  restoreHistorySnapshot(next);
  markProjectDirty();
}


const assetGroup = document.createElement('optgroup');
assetGroup.label = 'Assets';
for (const doc of DOCUMENTS) {
  const option = document.createElement('option');
  option.value = doc.path;
  option.textContent = doc.label;
  assetGroup.appendChild(option);
}
sourceSelect.appendChild(assetGroup);
const primitiveGroup = document.createElement('optgroup');
primitiveGroup.label = 'Primitives';
for (const [value, label] of [['primitive:plane', 'Plane'], ['primitive:cube', 'Cube']]) {
  const option = document.createElement('option');
  option.value = value;
  option.textContent = label;
  primitiveGroup.appendChild(option);
}
sourceSelect.appendChild(primitiveGroup);
const imageOption = document.createElement('option');
imageOption.value = 'image:file';
imageOption.textContent = 'Image…';
sourceSelect.appendChild(imageOption);
const voxelGroup = document.createElement('optgroup');
voxelGroup.label = 'Voxel';
for (const [value, label] of [['voxel:file', 'From file…'], ['voxel:blank', 'Blank']]) {
  const option = document.createElement('option');
  option.value = value;
  option.textContent = label;
  voxelGroup.appendChild(option);
}
sourceSelect.appendChild(voxelGroup);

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

function playbackMatrix(object) {
  if (!state.playback?.active) return null;
  const rendered = state.playback.renderMap?.get(object.id);
  return rendered?.matrix || null;
}

function exportOverrideEntry(object) {
  return state.exportOverride?.entries?.get(object.id) || null;
}

function previewEntry(object) {
  // Timeline previews are hidden while the simulation is actively running, and
  // while a paused Play is viewed with the Timeline panel closed (the frozen
  // simulation pose should win there). With Timeline open and Play paused the
  // preview takes precedence so state buttons and key scrubbing update the world
  // instead of being masked by the paused playback render map.
  if (state.playback?.active
    && (!state.playback.paused || state.workbenchPanel !== 'timeline')) return null;
  const preview = state.animationPreview;
  if (!preview) return null;
  if (preview.entries instanceof Map) return preview.entries.get(object.id) || null;
  return preview.objectId === object.id ? preview : null;
}

function displayAnimationEntry(object) {
  const exported = exportOverrideEntry(object);
  if (exported) return exported;
  const preview = previewEntry(object);
  if (preview) return preview;
  if (state.playback?.active) {
    return state.playback.renderMap?.get(object.id) || null;
  }
  return null;
}

function authoredPartDeltas(object) {
  return normalizePartTransforms(object?.partTransforms);
}

function trackPropertyNeedsPivot(property) {
  return property === 'rotation' || property === 'scale' || property === 'transform';
}

// Rotation/scale part keys act around the part's own geometry centre (in its
// parent/delta coordinate space), transformed by the current authored part
// transform so animation rotates the posed part in place. Without this the
// matrix rotated around the document origin and the part flew across the SVG.
function partPivotForTrack(object, partKey) {
  const scene = object?.scene || object?.renderScene;
  const rest = partRestPivot(scene, partKey);
  if (!rest) return null;
  const authored = authoredPartDeltas(object)[partKey];
  return authored ? M2.apply(authored, rest[0], rest[1]) : [rest[0], rest[1]];
}

function syncPartTrackPivot(track) {
  if (!track || !track.part || !trackPropertyNeedsPivot(track.property)) return false;
  const object = state.objects.find((entry) => entry.id === track.target);
  if (!object) return false;
  const pivot = partPivotForTrack(object, track.part);
  if (!pivot) return false;
  if (Array.isArray(track.pivot)
    && Math.abs(Number(track.pivot[0]) - pivot[0]) < 1e-6
    && Math.abs(Number(track.pivot[1]) - pivot[1]) < 1e-6) return false;
  track.pivot = [Number(pivot[0]), Number(pivot[1])];
  return true;
}

function refreshObjectPartTrackPivots(object) {
  if (!object || !Array.isArray(state.animations)) return;
  for (const clip of state.animations) {
    for (const track of clip.tracks || []) {
      if (track.target === object.id) syncPartTrackPivot(track);
    }
  }
}

function hydratePartTrackPivots() {
  if (!Array.isArray(state.animations)) return;
  for (const clip of state.animations) {
    for (const track of clip.tracks || []) syncPartTrackPivot(track);
  }
}

function setAuthoredPartMatrix(object, partKey, matrix, { refreshPivots = true } = {}) {
  if (!object || !partKey) return;
  const identity = !matrix || (
    Math.abs(matrix[0] - 1) < 1e-7 && Math.abs(matrix[1]) < 1e-7
    && Math.abs(matrix[2]) < 1e-7 && Math.abs(matrix[3] - 1) < 1e-7
    && Math.abs(matrix[4]) < 1e-7 && Math.abs(matrix[5]) < 1e-7
  );
  if (identity) {
    if (object.partTransforms) {
      delete object.partTransforms[partKey];
      if (!Object.keys(object.partTransforms).length) object.partTransforms = undefined;
    }
    if (refreshPivots) refreshObjectPartTrackPivots(object);
    return;
  }
  if (!object.partTransforms) object.partTransforms = {};
  object.partTransforms[partKey] = matrix.slice(0, 6).map(Number);
  if (refreshPivots) refreshObjectPartTrackPivots(object);
}

function objectPartPlacesFor(object) {
  const entry = displayAnimationEntry(object);
  const animated = entry?.parts || entry?.animation?.parts || null;
  const authored = authoredPartDeltas(object);
  if (!Object.keys(authored).length) return animated;
  return combinePartPlaces4x4(authored, animated);
}

function authoredPartVisibility(object) {
  return normalizePartVisibility(object?.partVisibility);
}

function authoredPartOpacity(object) {
  return normalizePartOpacity(object?.partOpacity);
}

/**
 * Per-part appearance currently displayed for an object: static authored
 * overrides multiplied with the sampled Timeline/Play part tracks. Visibility
 * is ANDed (a static hide always wins). Returns plain maps ready for
 * applyPartOverrides and partStatesForScene.
 */
function combinedPartOverridesFor(object) {
  const visibility = authoredPartVisibility(object);
  const opacity = authoredPartOpacity(object);
  const entry = displayAnimationEntry(object);
  const animated = entry?.partStates || entry?.animation?.partStates || null;
  if (animated) {
    for (const [key, state] of Object.entries(animated)) {
      if (!state) continue;
      if (state.visible === false) visibility[key] = false;
      if (state.opacity != null) {
        const value = (opacity[key] ?? 1) * Math.max(0, Math.min(1, Number(state.opacity)));
        if (value < 0.9995) opacity[key] = value;
        else delete opacity[key];
      }
    }
  }
  return { visibility, opacity };
}

function combinedPartStatesFor(object, overrides = null) {
  const resolved = overrides || combinedPartOverridesFor(object);
  const scene = object?.scene || object?.renderScene;
  return partStatesForScene(scene, resolved);
}

function staticPartOverridesFor(object) {
  return { visibility: authoredPartVisibility(object), opacity: authoredPartOpacity(object) };
}

function partStaticHidden(object, partKeyValue, visibility = authoredPartVisibility(object)) {
  if (visibility[partKeyValue] === false) return true;
  const tree = object ? vectorPartsFor(object) : null;
  let node = tree?.nodes.get(partKeyValue);
  const seen = new Set();
  while (node?.parentKey && !seen.has(node.parentKey)) {
    seen.add(node.parentKey);
    if (visibility[node.parentKey] === false) return true;
    node = tree.nodes.get(node.parentKey);
  }
  return false;
}

function partVisibleStatic(object, partKeyValue) {
  return objectVisible(object) && !partStaticHidden(object, partKeyValue);
}

const PART_SCALE_BUDGET_STEPS = [1, 1.25, 1.5, 2, 3, 4, 6, 8, 12, 16];

function quantizeScaleBudget(value) {
  const target = Math.max(1, Number(value) || 1);
  for (const step of PART_SCALE_BUDGET_STEPS) {
    if (target <= step + 1e-4) return step;
  }
  return PART_SCALE_BUDGET_STEPS[PART_SCALE_BUDGET_STEPS.length - 1];
}

function deltaMaxScale(matrix) {
  if (!Array.isArray(matrix) || matrix.length < 4) return 1;
  return Math.max(
    1,
    Math.hypot(Number(matrix[0]) || 0, Number(matrix[1]) || 0),
    Math.hypot(Number(matrix[2]) || 0, Number(matrix[3]) || 0),
  );
}

/**
 * Union of parts that any clip or authored transform can move for this object,
 * plus the largest scale they animate to. The retained WebGL2 layer plan bakes
 * each part once at full projected resolution times that budget, so a scale
 * animation stays sharp instead of re-rasterising every frame.
 */
function objectPartPlanInfo(object, currentParts = null, extraKeys = []) {
  const keys = new Set();
  const budgets = {};
  for (const key of extraKeys || []) if (key) keys.add(key);
  const authored = authoredPartDeltas(object);
  for (const [key, matrix] of Object.entries(authored)) {
    keys.add(key);
    budgets[key] = Math.max(budgets[key] || 1, deltaMaxScale(matrix));
  }
  for (const key of [...Object.keys(authoredPartVisibility(object)), ...Object.keys(authoredPartOpacity(object))]) {
    if (key) keys.add(key);
  }
  for (const clip of state.animations || []) {
    for (const track of clip.tracks || []) {
      if (track.target !== object.id || !track.part) continue;
      keys.add(track.part);
      if (track.property !== 'scale' && track.property !== 'transform') continue;
      for (const key of track.keys || []) {
        const value = key?.value;
        if (track.property === 'scale' && Array.isArray(value)) {
          const scale = Math.max(Math.abs(Number(value[0]) || 0), Math.abs(Number(value[1]) || 0));
          budgets[track.part] = Math.max(budgets[track.part] || 1, scale);
        } else if (track.property === 'transform' && value && Array.isArray(value.scale)) {
          const scale = Math.max(Math.abs(Number(value.scale[0]) || 0), Math.abs(Number(value.scale[1]) || 0));
          budgets[track.part] = Math.max(budgets[track.part] || 1, scale);
        }
      }
    }
  }
  for (const key of Object.keys(currentParts || {})) keys.add(key);
  const keyList = [...keys].sort();
  const quantized = {};
  for (const key of keyList) quantized[key] = quantizeScaleBudget(budgets[key] || 1);
  return { keys: keyList, budgets: quantized };
}

function objectRenderOpacity(object) {
  const entry = displayAnimationEntry(object);
  if (entry?.opacity != null) return Math.max(0, Math.min(1, Number(entry.opacity)));
  return clamp(Number(object.opacity ?? 1), 0, 1);
}

const animationPaddingCache = new Map();

/**
 * Extra user-space margin needed by retained SVG textures and CPU blit rects so
 * animated parts that swing outside the viewBox are never clipped. Cached by a
 * signature of the object's part tracks; the cache invalidates when keys change.
 */
function animationPaddingFor(object) {
  if (!object || object.kind !== 'svg' || !object.doc) return ZERO_ANIMATION_PADDING;
  const tracks = [];
  for (const clip of state.animations || []) {
    for (const track of clip.tracks || []) {
      if (track.target !== object.id || !track.part) continue;
      tracks.push([clip.id, track.part, track.property, track.keys]);
    }
  }
  const authored = authoredPartDeltas(object);
  const hasAuthored = Object.keys(authored).length > 0;
  if (!tracks.length && !hasAuthored) {
    animationPaddingCache.delete(object.id);
    return ZERO_ANIMATION_PADDING;
  }
  const signature = JSON.stringify([
    object.doc.width,
    object.doc.height,
    object.doc.viewBox,
    tracks,
    hasAuthored ? authored : null,
  ]);
  const cached = animationPaddingCache.get(object.id);
  if (cached && cached.signature === signature) return cached.padding;
  let padding = ZERO_ANIMATION_PADDING;
  try {
    padding = normalizeAnimationPadding(contentPaddingForAnimations({
      doc: object.doc,
      decodeImage: object.imageDecoder || null,
      objectId: object.id,
      animations: state.animations || [],
      partTransforms: object.partTransforms || null,
    }));
  } catch {
    padding = ZERO_ANIMATION_PADDING;
  }
  animationPaddingCache.set(object.id, { signature, padding });
  return padding;
}

// Part transforms and animated opacity need the CPU compositor's per-entry
// render. The retained backends bake a document once, so a state-machine clip
// or timeline preview selects the legacy path for that frame.
function displayNeedsCpuAnimation() {
  if (state.animationPreview) return true;
  if (!state.playback?.active) return false;
  for (const entry of state.playback.renderMap?.values?.() || []) {
    if (entry.animation) return true;
  }
  return false;
}

function sceneNeedsRetainedPartTransforms() {
  return state.objects.some((object) => (object.partTransforms && Object.keys(object.partTransforms).length > 0)
    || (object.partVisibility && Object.keys(object.partVisibility).length > 0)
    || (object.partOpacity && Object.keys(object.partOpacity).length > 0));
}

function activeAttachmentList() {
  return (state.attachments || []).filter((entry) => entry && entry.enabled !== false);
}

function attachmentForTarget(kind, id) {
  if (!id) return null;
  return activeAttachmentList().find((entry) => (
    (entry.child?.kind || 'object') === kind && entry.child?.id === id
  )) || null;
}

function attachmentForObject(object) {
  return object ? attachmentForTarget('object', object.id) : null;
}

function attachmentForCamera(record) {
  return record ? attachmentForTarget('camera', record.id) : null;
}

function attachmentBaseObjectMatrix(object) {
  return previewEntry(object)?.matrix || object.matrix;
}

/**
 * Resolve attachments for static editor previews (rigid snap, dt = 0). Play
 * and export override maps already carry runtime-solved transforms, so they
 * skip this path to avoid applying an attachment twice. Smoothing state lives
 * in runtime/game.js and only advances on fixed simulation steps.
 */
function resolveEditorAttachmentMatrices() {
  if (!state.attachments?.length || state.playback?.active || state.exportOverride) return null;
  const baseMatrices = new Map();
  for (const object of state.objects) {
    baseMatrices.set(attachmentKey('object', object.id), attachmentBaseObjectMatrix(object));
  }
  for (const record of cameraRecords()) {
    const matrix = record.id === state.camera?.id
      && state.cameraAnimationPreviewActive && state.cameraAnimationPreview
      ? state.cameraAnimationPreview.matrix
      : record.matrix;
    baseMatrices.set(attachmentKey('camera', record.id), matrix);
  }
  return resolveAttachments({
    attachments: state.attachments,
    baseMatrices,
    dt: 0,
  }).matrices;
}

function attachmentWorldMatrixForTarget(kind, id) {
  if (state.attachments?.length) {
    const resolved = resolveEditorAttachmentMatrices();
    const matrix = resolved?.get(attachmentKey(kind, id));
    if (matrix) return matrix;
  }
  if (kind === 'camera') {
    return cameraRecords().find((record) => record.id === id)?.matrix || null;
  }
  const object = state.objects.find((entry) => entry.id === id);
  return object ? attachmentBaseObjectMatrix(object) : null;
}

function updateAttachmentLocalFromWorld(attachment, worldMatrix) {
  if (!attachment || !Array.isArray(worldMatrix)) return false;
  const parentMatrix = attachmentWorldMatrixForTarget(attachment.parent?.kind || 'object', attachment.parent?.id);
  if (!parentMatrix) return false;
  const local = attachmentParentLocalMatrix(parentMatrix, worldMatrix);
  if (!local) return false;
  const pose = decompose(local);
  attachment.local = {
    ...(attachment.local || {}),
    position: pose.position.slice(0, 3),
    rotation: pose.rotation.slice(0, 3),
    scale: pose.scale.map((value) => (Math.abs(value) > 1e-9 ? value : 1)),
  };
  return true;
}

function objectEffectiveAttachmentMatrix(object) {
  if (!object || !state.attachments?.length || state.playback?.active || state.exportOverride) return null;
  const attached = resolveEditorAttachmentMatrices()?.get(attachmentKey('object', object.id));
  return attached || null;
}

function cameraEffectiveAttachmentMatrix(record) {
  if (!record || !state.attachments?.length || state.playback?.active || state.exportOverride) return null;
  return resolveEditorAttachmentMatrices()?.get(attachmentKey('camera', record.id)) || null;
}

function normalizeAttachmentRef(ref, fallbackKind = 'object') {
  if (!ref) return null;
  if (typeof ref === 'string') {
    if (ref.startsWith('camera:') || ref.startsWith('object:')) {
      const [prefix, ...rest] = ref.split(':');
      return { kind: prefix === 'camera' ? 'camera' : 'object', id: rest.join(':') };
    }
    return { kind: fallbackKind === 'camera' ? 'camera' : 'object', id: ref };
  }
  if (typeof ref === 'object' && ref.id) {
    return { kind: ref.kind === 'camera' ? 'camera' : 'object', id: String(ref.id) };
  }
  return null;
}

function attachmentRefExists(ref) {
  if (!ref?.id) return false;
  return ref.kind === 'camera'
    ? cameraRecords().some((camera) => camera.id === ref.id)
    : state.objects.some((object) => object.id === ref.id);
}

function attachmentRefLabel(ref) {
  if (!ref) return 'None';
  if (ref.kind === 'camera') {
    const record = cameraRecords().find((camera) => camera.id === ref.id);
    return `Camera · ${record?.name || ref.id}`;
  }
  const object = state.objects.find((entry) => entry.id === ref.id);
  return `Object · ${object?.name || ref.id}`;
}

function nextAttachmentId() {
  const used = new Set((state.attachments || []).map((entry) => entry.id));
  let index = Math.max(1, (state.attachmentSeq || 0) + 1);
  while (used.has(`attachment${index}`)) index += 1;
  state.attachmentSeq = index;
  return `attachment${index}`;
}

function attachmentWouldCycle(childRef, parentRef) {
  if (!childRef || !parentRef) return true;
  const childKey = attachmentRefKey(childRef);
  if (childKey === attachmentRefKey(parentRef)) return true;
  let current = { ...parentRef };
  const seen = new Set();
  while (current) {
    const key = attachmentRefKey(current);
    if (key === childKey) return true;
    if (seen.has(key)) return true;
    seen.add(key);
    const parentAttachment = (state.attachments || []).find((entry) => (
      entry.enabled !== false && entry.child?.kind === current.kind && entry.child?.id === current.id
    ));
    if (!parentAttachment?.parent) break;
    current = { kind: parentAttachment.parent.kind || 'object', id: parentAttachment.parent.id };
  }
  return false;
}

function pruneAttachmentsForTargets(targets = []) {
  const keys = new Set(targets.map((ref) => attachmentRefKey(ref)).filter(Boolean));
  if (!keys.size || !state.attachments?.length) return 0;
  const resolved = resolveEditorAttachmentMatrices();
  const removed = state.attachments.filter((entry) => (
    keys.has(attachmentRefKey(entry.child)) || keys.has(attachmentRefKey(entry.parent))
  ));
  if (!removed.length) return 0;
  // Keep surviving children at their last attached world pose when their
  // parent is deleted, instead of snapping to an old fallback matrix.
  for (const entry of removed) {
    const childKey = attachmentRefKey(entry.child);
    const parentKey = attachmentRefKey(entry.parent);
    if (keys.has(childKey) || !keys.has(parentKey)) continue;
    const world = resolved?.get(childKey);
    if (!world) continue;
    if (entry.child?.kind === 'camera') {
      const record = cameraRecords().find((camera) => camera.id === entry.child.id);
      if (record) record.matrix = world.slice();
    } else {
      const object = state.objects.find((candidate) => candidate.id === entry.child?.id);
      if (object) object.matrix = world.slice();
    }
  }
  state.attachments = state.attachments.filter((entry) => !removed.includes(entry));
  return removed.length;
}

function attachmentLocalSnapshot(attachment) {
  const local = attachment?.local || {};
  return {
    position: Array.isArray(local.position) ? local.position.slice(0, 3) : [0, 0, 0],
    rotation: Array.isArray(local.rotation) ? local.rotation.slice(0, 3) : [0, 0, 0],
    scale: Array.isArray(local.scale) ? local.scale.slice(0, 3) : [1, 1, 1],
  };
}

function attachmentFollowSnapshot(attachment) {
  const follow = attachment?.follow || {};
  const look = follow.lookAt?.localPoint;
  return {
    positionLag: Math.max(0, Number(follow.positionLag) || 0),
    rotationLag: Math.max(0, Number(follow.rotationLag) || 0),
    rotationMode: follow.rotationMode === 'locked' ? 'locked' : 'parent',
    lookAt: Array.isArray(look) ? { localPoint: look.slice(0, 3).map((value) => Number(value) || 0) } : null,
  };
}

function attachTarget(childInput, parentInput, options = {}) {
  const child = normalizeAttachmentRef(childInput);
  const parent = normalizeAttachmentRef(parentInput);
  if (!child || !parent) throw new Error('attach requires child and parent');
  if (!attachmentRefExists(child)) throw new Error(`attachment child ${child.kind}:${child.id} not found`);
  if (!attachmentRefExists(parent)) throw new Error(`attachment parent ${parent.kind}:${parent.id} not found`);
  if (attachmentWouldCycle(child, parent)) throw new Error('attachment would create a cycle');
  const existing = (state.attachments || []).find((entry) => (
    entry.child?.kind === child.kind && entry.child?.id === child.id
  )) || null;
  const historyBefore = options.history === false ? null : captureHistorySnapshot();
  const childWorld = existing
    ? attachmentWorldMatrixForTarget(child.kind, child.id)
    : (child.kind === 'camera'
      ? (cameraRecords().find((camera) => camera.id === child.id)?.matrix || M4.identity())
      : (state.objects.find((object) => object.id === child.id)?.matrix || M4.identity()));
  // Resolve parent world before replacing the child attachment (the parent can
  // itself be attached to another object).
  const parentWorld = attachmentWorldMatrixForTarget(parent.kind, parent.id) || M4.identity();
  let local = options.local ? attachmentLocalSnapshot({ local: options.local }) : null;
  if (!local && options.keepWorld !== false) {
    const parentLocal = attachmentParentLocalMatrix(parentWorld, childWorld);
    if (parentLocal) local = attachmentLocalSnapshot({ local: decompose(parentLocal) });
  }
  if (!local) local = { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] };
  const follow = options.follow
    ? attachmentFollowSnapshot({ follow: options.follow })
    : (existing ? attachmentFollowSnapshot(existing) : { positionLag: 0, rotationLag: 0, rotationMode: 'parent', lookAt: null });
  const index = existing ? state.attachments.indexOf(existing) : state.attachments.length;
  const raw = {
    id: existing?.id || nextAttachmentId(),
    name: options.name || existing?.name || 'Attachment',
    enabled: options.enabled == null ? (existing ? existing.enabled !== false : true) : Boolean(options.enabled),
    child: { kind: child.kind, id: child.id, anchor: options.childAnchor || existing?.child?.anchor || 'root' },
    parent: { kind: parent.kind, id: parent.id, anchor: options.parentAnchor || 'root' },
    local,
    follow,
  };
  const attachment = normalizeAttachment(raw, index);
  if (existing) state.attachments[index] = attachment;
  else state.attachments.push(attachment);
  if (options.activateCamera && child.kind === 'camera') activateCameraRecord(child.id);
  if (historyBefore) pushHistory(historyBefore);
  markProjectDirty();
  updateObjectList();
  updateInspector();
  requestRender(1);
  return JSON.parse(JSON.stringify(attachment));
}

function detachTarget(childInput, options = {}) {
  const child = normalizeAttachmentRef(childInput);
  if (!child) return false;
  const index = (state.attachments || []).findIndex((entry) => (
    entry.child?.kind === child.kind && entry.child?.id === child.id
  ));
  if (index < 0) return false;
  const attachment = state.attachments[index];
  const historyBefore = options.history === false ? null : captureHistorySnapshot();
  if (options.keepWorld !== false) {
    const world = attachmentWorldMatrixForTarget(child.kind, child.id);
    if (world) {
      if (child.kind === 'camera') {
        const record = cameraRecords().find((camera) => camera.id === child.id);
        if (record) record.matrix = world.slice();
      } else {
        const object = state.objects.find((entry) => entry.id === child.id);
        if (object) object.matrix = world.slice();
      }
    }
  }
  state.attachments.splice(index, 1);
  if (historyBefore) pushHistory(historyBefore);
  markProjectDirty();
  updateObjectList();
  updateInspector();
  requestRender(1);
  return true;
}

function updateAttachmentTarget(childInput, patch = {}) {
  const child = normalizeAttachmentRef(childInput);
  const attachment = child ? (state.attachments || []).find((entry) => (
    entry.child?.kind === child.kind && entry.child?.id === child.id
  )) : null;
  if (!attachment) return null;
  if (patch.parent) {
    return attachTarget(child, patch.parent, {
      keepWorld: patch.keepWorld !== false,
      local: patch.local,
      follow: patch.follow,
      name: patch.name,
      enabled: patch.enabled,
    });
  }
  const historyBefore = patch.history === false ? null : captureHistorySnapshot();
  const local = attachmentLocalSnapshot(attachment);
  const follow = attachmentFollowSnapshot(attachment);
  if (patch.local) {
    const next = attachmentLocalSnapshot({ local: { ...local, ...patch.local } });
    local.position = next.position;
    local.rotation = next.rotation;
    local.scale = next.scale;
  }
  if (patch.follow) {
    const next = attachmentFollowSnapshot({ follow: { ...follow, ...patch.follow } });
    follow.positionLag = next.positionLag;
    follow.rotationLag = next.rotationLag;
    follow.rotationMode = next.rotationMode;
    follow.lookAt = next.lookAt;
  }
  const raw = {
    ...attachment,
    name: typeof patch.name === 'string' && patch.name ? patch.name : attachment.name,
    enabled: patch.enabled == null ? attachment.enabled !== false : Boolean(patch.enabled),
    local,
    follow,
  };
  const next = normalizeAttachment(raw, state.attachments.indexOf(attachment));
  state.attachments[state.attachments.indexOf(attachment)] = next;
  if (historyBefore) pushHistory(historyBefore);
  markProjectDirty();
  updateInspector();
  requestRender(1);
  return JSON.parse(JSON.stringify(next));
}

function selectedAttachmentChildRef() {
  if (cameraSelected()) return { kind: 'camera', id: state.camera?.id || state.activeCameraId };
  const object = selectedObject();
  return object ? { kind: 'object', id: object.id } : null;
}

function syncAttachmentInspector(object, camera) {
  if (!attachmentParentSelect || !attachmentParentRow) return;
  const child = camera
    ? { kind: 'camera', id: state.camera?.id || state.activeCameraId }
    : (object && !selectedPartKey(object) ? { kind: 'object', id: object.id } : null);
  attachmentParentRow.hidden = !child;
  if (!child) {
    if (attachmentControls) attachmentControls.hidden = true;
    return;
  }
  const attachment = (state.attachments || []).find((entry) => (
    entry.child?.kind === child.kind && entry.child?.id === child.id
  )) || null;
  const options = [];
  const none = document.createElement('option');
  none.value = '';
  none.textContent = 'None';
  options.push(none);
  for (const entry of state.objects) {
    const ref = { kind: 'object', id: entry.id };
    if (child.kind === 'object' && child.id === entry.id) continue;
    if (attachmentWouldCycle(child, ref)) continue;
    options.push({ value: `object:${entry.id}`, label: `Object · ${entry.name || entry.id}` });
  }
  for (const record of cameraRecords()) {
    const ref = { kind: 'camera', id: record.id };
    if (child.kind === 'camera' && child.id === record.id) continue;
    if (attachmentWouldCycle(child, ref)) continue;
    options.push({ value: `camera:${record.id}`, label: `Camera · ${record.name || record.id}` });
  }
  attachmentParentSelect.replaceChildren(...options.map((option) => {
    if (option instanceof HTMLOptionElement) return option;
    const element = document.createElement('option');
    element.value = option.value;
    element.textContent = option.label;
    return element;
  }));
  attachmentParentSelect.value = attachment?.parent
    ? `${attachment.parent.kind || 'object'}:${attachment.parent.id}`
    : '';
  if (!attachmentControls) return;
  attachmentControls.hidden = !attachment;
  if (!attachment) return;
  const local = attachmentLocalSnapshot(attachment);
  const follow = attachmentFollowSnapshot(attachment);
  attachmentPosInputs.forEach((input, index) => { if (input) input.value = roundText(local.position[index]); });
  attachmentRotInputs.forEach((input, index) => { if (input) input.value = roundText(local.rotation[index]); });
  attachmentScaleInputs.forEach((input, index) => { if (input) input.value = roundText(local.scale[index]); });
  if (attachmentPositionLagInput) attachmentPositionLagInput.value = String(Number(follow.positionLag.toFixed(3)));
  if (attachmentRotationLagInput) attachmentRotationLagInput.value = String(Number(follow.rotationLag.toFixed(3)));
  const look = follow.lookAt?.localPoint || [0, 0, 0];
  if (attachmentLookEnabled) attachmentLookEnabled.checked = Boolean(follow.lookAt);
  attachmentLookInputs.forEach((input, index) => {
    if (!input) return;
    input.value = roundText(look[index]);
    input.disabled = !follow.lookAt;
  });
  if (attachmentRotationModeSelect) {
    attachmentRotationModeSelect.value = follow.rotationMode === 'locked' ? 'locked' : 'parent';
  }
  if (attachmentLockedControls) {
    const lockedCamera = Boolean(camera && follow.rotationMode === 'locked');
    attachmentLockedControls.hidden = !lockedCamera;
    if (lockedCamera) {
      const turn = normalizeCameraTurnConfig(state.play?.cameraTurn);
      if (attachmentTurnActionSelect) {
        const actionNames = Object.keys(normalizeInputSection(state.input).actions);
        if (![...attachmentTurnActionSelect.options].some((option) => option.value === turn.action)) {
          const option = document.createElement('option');
          option.value = turn.action;
          option.textContent = turn.action;
          attachmentTurnActionSelect.appendChild(option);
        }
        for (const option of attachmentTurnActionSelect.options) {
          if (!actionNames.includes(option.value) && option.value !== turn.action) {
            option.remove();
          }
        }
        attachmentTurnActionSelect.value = turn.action;
      }
      if (attachmentTurnStepInput) attachmentTurnStepInput.value = String(turn.stepDegrees);
      if (attachmentTurnTimeInput) attachmentTurnTimeInput.value = String(Number(turn.transition.toFixed(3)));
      if (attachmentTurnModeSelect) attachmentTurnModeSelect.value = turn.mode;
    }
  }
}

function readAttachmentOffsetInputs() {
  return {
    position: attachmentPosInputs.map((input) => Number(input?.value) || 0),
    rotation: attachmentRotInputs.map((input) => Number(input?.value) || 0),
    scale: attachmentScaleInputs.map((input) => {
      const value = Number(input?.value);
      return Number.isFinite(value) && Math.abs(value) > 1e-6 ? value : 1;
    }),
  };
}

attachmentParentSelect?.addEventListener('change', () => {
  const child = selectedAttachmentChildRef();
  if (!child) return;
  const value = attachmentParentSelect.value;
  try {
    if (!value) detachTarget(child, { keepWorld: true });
    else attachTarget(child, value, { keepWorld: true });
  } catch (error) {
    badgeEl.textContent = `attach failed: ${error.message}`;
    updateInspector();
  }
});
for (const input of [...attachmentPosInputs, ...attachmentRotInputs, ...attachmentScaleInputs]) {
  input?.addEventListener('change', () => {
    const child = selectedAttachmentChildRef();
    if (!child || !attachmentForTarget(child.kind, child.id)) return;
    updateAttachmentTarget(child, { local: readAttachmentOffsetInputs() });
  });
}
for (const input of [attachmentPositionLagInput, attachmentRotationLagInput]) {
  input?.addEventListener('change', () => {
    const child = selectedAttachmentChildRef();
    if (!child || !attachmentForTarget(child.kind, child.id)) return;
    updateAttachmentTarget(child, {
      follow: {
        positionLag: Math.max(0, Number(attachmentPositionLagInput?.value) || 0),
        rotationLag: Math.max(0, Number(attachmentRotationLagInput?.value) || 0),
      },
    });
  });
}
attachmentLookEnabled?.addEventListener('change', () => {
  const child = selectedAttachmentChildRef();
  if (!child || !attachmentForTarget(child.kind, child.id)) return;
  const enabled = attachmentLookEnabled.checked;
  updateAttachmentTarget(child, {
    follow: {
      lookAt: enabled
        ? { localPoint: attachmentLookInputs.map((input) => Number(input?.value) || 0) }
        : null,
    },
  });
});
for (const input of attachmentLookInputs) {
  input?.addEventListener('change', () => {
    const child = selectedAttachmentChildRef();
    if (!child || !attachmentForTarget(child.kind, child.id) || !attachmentLookEnabled?.checked) return;
    updateAttachmentTarget(child, {
      follow: { lookAt: { localPoint: attachmentLookInputs.map((entry) => Number(entry?.value) || 0) } },
    });
  });
}
attachmentDetachButton?.addEventListener('click', () => {
  const child = selectedAttachmentChildRef();
  if (child) detachTarget(child, { keepWorld: true });
});

function parseKeyCodes(value) {
  return String(value || '')
    .split(/[\s,]+/)
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => (entry === 'Spacebar' ? 'Space' : entry));
}

function syncInputControllerStatus() {
  if (!controllerStatusEl) return;
  const live = playController.controllerState?.() || state.controllerStatus || {};
  const controller = live.connected ? live.controller : null;
  controllerStatusEl.textContent = controller
    ? `Controller: ${controller.name || controller.type || 'Connected'}${controller.mappingSource && controller.mappingSource !== 'standard' ? ` (${controller.mappingSource})` : ''}`
    : 'Controller: connected during Play (Lux-Pad)';
}

function syncInputUI() {
  if (!inputMovementFrameSelect || !inputActionListEl) return;
  if (!state.input) state.input = defaultInputSection();
  const normalized = normalizeInputSection(state.input);
  state.input = normalized;
  inputMovementFrameSelect.value = normalized.movementFrame;
  inputActionListEl.replaceChildren();
  for (const [name, action] of Object.entries(normalized.actions)) {
    const wrapper = document.createElement('div');
    wrapper.className = 'input-action';
    wrapper.dataset.action = name;
    const title = document.createElement('div');
    title.className = 'input-action-title';
    const strong = document.createElement('span');
    strong.textContent = name;
    const kind = document.createElement('span');
    kind.textContent = action.type === 'vector2' ? '2D stick' : 'button';
    title.append(strong, kind);
    wrapper.appendChild(title);
    if (action.type === 'vector2') {
      const controllerSelect = document.createElement('select');
      controllerSelect.dataset.role = 'controller';
      for (const [value, label] of [['leftStick', 'Left stick'], ['dPad', 'D-pad']]) {
        const option = document.createElement('option');
        option.value = value;
        option.textContent = label;
        controllerSelect.appendChild(option);
      }
      controllerSelect.value = action.controller;
      controllerSelect.addEventListener('change', () => {
        updateActionConfig(name, { controller: controllerSelect.value });
      });
      wrapper.appendChild(controllerSelect);
      const grid = document.createElement('div');
      grid.className = 'input-move-keys';
      for (const direction of ['up', 'down', 'left', 'right']) {
        const label = document.createElement('label');
        const caption = document.createElement('span');
        caption.textContent = direction;
        const input = document.createElement('input');
        input.type = 'text';
        input.dataset.direction = direction;
        input.value = action.keys[direction].join(', ');
        input.title = `${direction} movement keys (comma-separated KeyboardEvent.code values)`;
        input.addEventListener('change', () => {
          updateActionConfig(name, {
            keys: { ...action.keys, [direction]: parseKeyCodes(input.value) },
          });
        });
        label.append(caption, input);
        grid.appendChild(label);
      }
      wrapper.appendChild(grid);
    } else {
      const keyboard = document.createElement('input');
      keyboard.type = 'text';
      keyboard.dataset.role = 'keys';
      keyboard.value = action.keys.join(', ');
      keyboard.placeholder = 'KeyE, Space';
      keyboard.title = 'KeyboardEvent.code values (comma-separated)';
      keyboard.addEventListener('change', () => {
        updateActionConfig(name, { keys: parseKeyCodes(keyboard.value) });
      });
      const pad = document.createElement('input');
      pad.type = 'text';
      pad.dataset.role = 'controller';
      pad.value = action.controller.join(', ');
      pad.placeholder = 'a, rb';
      pad.title = 'Lux-Pad canonical inputs (comma-separated buttons/triggers)';
      pad.addEventListener('change', () => {
        updateActionConfig(name, {
          controller: parseKeyCodes(pad.value),
        });
      });
      wrapper.append(keyboard, pad);
    }
    inputActionListEl.appendChild(wrapper);
  }
  if (playHintEl) {
    const jumpKeys = normalized.actions.jump?.keys?.[0] || 'Space';
    const turnKeys = normalized.actions.rotateCamera?.keys?.[0] || 'KeyE';
    const turnLabel = normalized.movementFrame === 'camera' ? ` · ${turnKeys} turn camera` : '';
    playHintEl.textContent = `WASD / left stick move · ${jumpKeys} jump${turnLabel}`;
  }
  syncInputControllerStatus();
}

function updateActionConfig(name, patch = {}) {
  if (!name || !state.input?.actions?.[name]) return null;
  const before = captureHistorySnapshot();
  const current = normalizeInputSection(state.input).actions[name];
  const currentKeys = current.keys && typeof current.keys === 'object' && !Array.isArray(current.keys)
    ? { ...current.keys }
    : [...(current.keys || [])];
  const nextRaw = {
    ...current,
    ...patch,
    keys: patch.keys !== undefined
      ? (current.type === 'vector2' ? { ...currentKeys, ...patch.keys } : patch.keys)
      : currentKeys,
    controller: patch.controller !== undefined ? patch.controller : current.controller,
  };
  state.input = normalizeInputSection({
    ...state.input,
    actions: { ...state.input.actions, [name]: nextRaw },
  });
  pushHistory(before);
  markProjectDirty();
  playController.refreshInputConfig?.();
  syncInputUI();
  requestRender(1);
  return state.input.actions[name];
}

function setInputConfig(patch = {}, options = {}) {
  const before = options.history === false ? null : captureHistorySnapshot();
  const next = {
    ...normalizeInputSection(state.input),
    ...patch,
  };
  if (patch.actions) next.actions = { ...state.input.actions, ...patch.actions };
  state.input = normalizeInputSection(next);
  if (before) pushHistory(before);
  markProjectDirty();
  playController.refreshInputConfig?.();
  syncInputUI();
  return JSON.parse(JSON.stringify(state.input));
}

function updateCameraTurnConfig(patch = {}, options = {}) {
  const before = options.history === false ? null : captureHistorySnapshot();
  state.play = {
    ...state.play,
    cameraTurn: normalizeCameraTurnConfig({ ...(state.play.cameraTurn || {}), ...patch }),
  };
  if (before) pushHistory(before);
  markProjectDirty();
  playController.refreshInputConfig?.();
  syncAttachmentInspector(selectedObject(), cameraSelected() ? state.camera : null);
  requestRender(1);
  return JSON.parse(JSON.stringify(state.play.cameraTurn));
}

inputMovementFrameSelect?.addEventListener('change', () => {
  setInputConfig({ movementFrame: inputMovementFrameSelect.value });
});
controllerSaveProfileButton?.addEventListener('click', () => {
  const profile = playController.saveControllerProfile();
  badgeEl.textContent = profile ? 'controller profile saved' : 'no controller profile';
  syncInputControllerStatus();
});
controllerResetProfileButton?.addEventListener('click', () => {
  const removed = playController.resetControllerProfile();
  badgeEl.textContent = removed ? 'controller profile reset' : 'no saved controller profile';
  syncInputControllerStatus();
});
attachmentRotationModeSelect?.addEventListener('change', () => {
  const child = selectedAttachmentChildRef();
  if (!child || !attachmentForTarget(child.kind, child.id)) return;
  const mode = attachmentRotationModeSelect.value === 'locked' ? 'locked' : 'parent';
  updateAttachmentTarget(child, { follow: { rotationMode: mode } });
  if (mode === 'locked' && child.kind === 'camera' && !state.play?.cameraTurn?.enabled) {
    updateCameraTurnConfig({ enabled: true });
  } else {
    syncAttachmentInspector(selectedObject(), cameraSelected() ? state.camera : null);
  }
});
for (const input of [attachmentTurnStepInput, attachmentTurnTimeInput]) {
  input?.addEventListener('change', () => {
    updateCameraTurnConfig({
      enabled: true,
      action: attachmentTurnActionSelect?.value || 'rotateCamera',
      stepDegrees: Math.max(1, Math.min(180, Number(attachmentTurnStepInput?.value) || 90)),
      transition: Math.max(0, Number(attachmentTurnTimeInput?.value) || 0),
      mode: attachmentTurnModeSelect?.value || 'toggle',
    });
  });
}
for (const select of [attachmentTurnActionSelect, attachmentTurnModeSelect]) {
  select?.addEventListener('change', () => {
    updateCameraTurnConfig({
      enabled: true,
      action: attachmentTurnActionSelect?.value || 'rotateCamera',
      stepDegrees: Math.max(1, Math.min(180, Number(attachmentTurnStepInput?.value) || 90)),
      transition: Math.max(0, Number(attachmentTurnTimeInput?.value) || 0),
      mode: attachmentTurnModeSelect?.value || 'toggle',
    });
  });
}

function objectDisplayMatrix(object, camera = null, baseOverride = null) {
  // Play overrides the authored matrix with the interpolated simulation pose;
  // a timeline scrub preview does the same without mutating the document.
  // Overlay visualisations pass a sampled pose as baseOverride.
  let baseMatrix = baseOverride
    || exportOverrideEntry(object)?.matrix
    || previewEntry(object)?.matrix
    || playbackMatrix(object)
    || object.matrix;
  if (!baseOverride) {
    const attached = objectEffectiveAttachmentMatrix(object);
    if (attached) baseMatrix = attached;
  }
  const face = object.faceCamera;
  const tracking = trackingView(face, camera);
  if (!tracking) return baseMatrix;
  const base = decompose(baseMatrix);
  const toCamera = [
    tracking.eye[0] - base.position[0],
    tracking.eye[1] - base.position[1],
    tracking.eye[2] - base.position[2],
  ];
  const distance = Math.hypot(...toCamera);
  if (distance < 1e-6) return baseMatrix;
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
    if (!target) return baseMatrix;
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
  if (object.kind === 'voxel') return objectDisplayMatrix(object, camera);
  return M4.multiply(objectDisplayMatrix(object, camera), artworkPlacement(object.doc));
}

function objectCorners(object, camera = null) {
  if (object.kind === 'cube' || object.kind === 'extrusion' || object.kind === 'voxel') {
    const root = objectDisplayMatrix(object, camera);
    const w = Number(object.size?.[0]) || 100;
    const h = Number(object.size?.[1]) || 100;
    const d = object.kind === 'extrusion'
      ? (Number(object.depth) || 1)
      : (Number(object.size?.[2]) || 100);
    return [
      [-w / 2, -h / 2, -d / 2], [w / 2, -h / 2, -d / 2],
      [w / 2, h / 2, -d / 2], [-w / 2, h / 2, -d / 2],
      [-w / 2, -h / 2, d / 2], [w / 2, -h / 2, d / 2],
      [w / 2, h / 2, d / 2], [-w / 2, h / 2, d / 2],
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
  const matrix = objectEffectiveAttachmentMatrix(object)
    || exportOverrideEntry(object)?.matrix
    || playbackMatrix(object)
    || object.matrix;
  return positionOf(matrix);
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

function groupById(id) {
  return outlinerGroupById(state, id);
}

function objectGroup(object) {
  return object?.groupId ? groupById(object.groupId) : null;
}

function objectVisible(object) {
  if (!object || object.visible === false) return false;
  const exported = exportOverrideEntry(object);
  if (exported && exported.visible === false) return false;
  const preview = previewEntry(object);
  if (preview && preview.visible === false) return false;
  // A full Play export renders only the active level's simulation entities.
  if (state.exportOverride?.exclusive && !exported) return false;
  // Play renders only the active level's simulation entities. An object on
  // another level (or hidden by the simulation) must not leak into the frame.
  if (state.playback?.active && !previewEntry(object)) {
    const rendered = state.playback.renderMap?.get(object.id);
    if (!rendered || rendered.visible === false) return false;
  }
  const seen = new Set();
  let group = objectGroup(object);
  while (group) {
    if (group.visible === false) return false;
    if (seen.has(group.id)) break;
    seen.add(group.id);
    group = group.parentId ? groupById(group.parentId) : null;
  }
  return true;
}

function visibleObjects() {
  return state.objects.filter(objectVisible);
}

const cameraSelected = () => state.selected && state.selected.kind === 'camera';

function cameraRecords() {
  if (!Array.isArray(state.cameras) || !state.cameras.length) {
    const fallback = state.camera || defaultCameraRecord();
    state.cameras = [fallback];
  }
  if (state.camera && !state.cameras.includes(state.camera)) {
    const slot = state.cameras.findIndex((camera) => camera.id === state.camera.id);
    if (slot >= 0) state.cameras[slot] = state.camera;
    else if (!state.cameras.some((camera) => camera.id === state.activeCameraId)) {
      state.cameras.push(state.camera);
    }
  }
  if (!state.cameras.some((camera) => camera.id === state.activeCameraId)) {
    state.activeCameraId = state.cameras[0].id || 'camera';
  }
  return state.cameras;
}

function cameraRecordById(id) {
  if (!id) return null;
  return cameraRecords().find((camera) => camera.id === id) || null;
}

function activeCameraRecord() {
  const records = cameraRecords();
  return records.find((camera) => camera.id === state.activeCameraId) || records[0] || state.camera;
}

function activateCameraRecord(id, { select = false } = {}) {
  const record = cameraRecordById(id) || activeCameraRecord();
  if (!record) return null;
  state.activeCameraId = record.id || 'camera';
  state.camera = record;
  if (select) {
    state.selected = { kind: 'camera', id: state.activeCameraId };
    state.selectionAnchor = { kind: 'camera', id: state.activeCameraId };
    state.cameraInSelection = true;
  }
  return record;
}

function nextCameraId() {
  const used = new Set(cameraRecords().map((camera) => camera.id));
  let index = Math.max(1, Number(state.cameraSeq) || cameraRecords().length || 1);
  let id = `camera${index + 1}`;
  while (used.has(id)) {
    index += 1;
    id = `camera${index + 1}`;
  }
  state.cameraSeq = index + 1;
  return id;
}

// Alignment and distribution operate on scene items, not only on artwork.
// The camera is one more world-space object with a position; treating it as a
// zero-size box at its eye lets "align centres" and "distribute" include it
// without inventing a frustum-sized bounding box. Before this, selecting the
// camera together with objects left the camera out of both the count and the
// motion, and Relative to: Last selected dereferenced a null anchor.
function partAlignmentEntries() {
  return partSelectionEntries().map((entry) => ({
    kind: 'part',
    id: `${entry.objectId}|${entry.part}`,
    objectId: entry.objectId,
    part: entry.part,
    object: state.objects.find((object) => object.id === entry.objectId),
  })).filter((entry) => entry.object);
}

function primarySelectionEntry() {
  const parts = partAlignmentEntries();
  if (parts.length) {
    const primary = state.selectedPart;
    return parts.find((entry) => entry.objectId === primary?.objectId
      && entry.part === primary?.part) || parts[parts.length - 1];
  }
  if (cameraSelected()) return { kind: 'camera', id: state.activeCameraId || 'camera' };
  const object = selectedObject();
  return object ? { kind: 'object', id: object.id, object } : null;
}

function selectionEntries() {
  const parts = partAlignmentEntries();
  if (parts.length) return parts;
  const entries = selectedObjects().map((object) => ({
    kind: 'object',
    id: object.id,
    object,
  }));
  if (state.cameraInSelection || cameraSelected()) entries.push({ kind: 'camera', id: state.activeCameraId || 'camera' });
  return entries;
}

function partAlignmentBounds(object, part) {
  const bounds = partUserBoundsAt(object, part, objectPartPlacesFor(object));
  if (!bounds) return null;
  const root = M4.multiply(object.matrix, artworkPlacement(object.doc));
  const [x0, y0, x1, y1] = bounds;
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const [x, y] of [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]) {
    const point = M4.transformPoint(root, x, y, 0);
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

function entryWorldBounds(entry) {
  if (entry.kind === 'part') return partAlignmentBounds(entry.object, entry.part);
  if (entry.kind !== 'camera') return objectWorldBounds(entry.object);
  const position = positionOf((cameraRecordById(entry.id) || state.camera).matrix);
  return {
    min: position,
    max: position,
    center: position,
    size: [0, 0, 0],
  };
}

function entriesWorldBounds(entries) {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const entry of entries) {
    const bounds = entryWorldBounds(entry);
    for (let axis = 0; axis < 3; axis++) {
      min[axis] = Math.min(min[axis], bounds.min[axis]);
      max[axis] = Math.max(max[axis], bounds.max[axis]);
    }
  }
  const center = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2];
  return { min, max, center, size: [max[0] - min[0], max[1] - min[1], max[2] - min[2]] };
}

function translatePartWorldAxis(object, part, axis, amount) {
  if (!Number.isFinite(amount) || Math.abs(amount) < 1e-9) return;
  const world = [0, 0, 0];
  world[AXIS_INDEX[axis]] = amount;
  // Solve the world translation in the object's authored plane (least squares
  // for an axis outside the plane), then convert it to the part's parent frame.
  const root = M4.multiply(object.matrix, artworkPlacement(object.doc));
  const ux = [root[0], root[1], root[2]];
  const vy = [root[4], root[5], root[6]];
  const a = dot3(ux, ux);
  const b = dot3(ux, vy);
  const c = dot3(vy, vy);
  const d = dot3(ux, world);
  const e = dot3(vy, world);
  const det = a * c - b * b;
  if (Math.abs(det) < 1e-12) return;
  const userX = (d * c - b * e) / det;
  const userY = (a * e - b * d) / det;
  const authored = authoredPartDeltas(object);
  const context = partTransformContext(object, part, authored);
  if (!context?.parentMatrix) return;
  const parent = context.parentMatrix;
  const pdet = parent[0] * parent[3] - parent[2] * parent[1];
  if (Math.abs(pdet) < 1e-12) return;
  const tx = (userX * parent[3] - parent[2] * userY) / pdet;
  const ty = (parent[0] * userY - userX * parent[1]) / pdet;
  const current = authored[part] ? authored[part].slice() : M2.identity();
  setAuthoredPartMatrix(object, part, M2.multiply(M2.translate(tx, ty), current));
}

function translateEntryAxis(entry, axis, amount) {
  if (!Number.isFinite(amount) || Math.abs(amount) < 1e-9) return;
  if (entry.kind === 'part') {
    translatePartWorldAxis(entry.object, entry.part, axis, amount);
    return;
  }
  const delta = [0, 0, 0];
  delta[AXIS_INDEX[axis]] = amount;
  const translation = M4.translate(delta[0], delta[1], delta[2]);
  if (entry.kind === 'camera') {
    const camera = cameraRecordById(entry.id) || state.camera;
    camera.matrix = M4.multiply(translation, camera.matrix);
    if (camera === state.camera) state.camera = camera;
  } else {
    entry.object.matrix = M4.multiply(translation, entry.object.matrix);
  }
}


// Alignment can act on individual objects or on outliner groups as one item.
// The group toggle keeps every child's relative placement while letting the
// group participate as a single aligned box next to ungrouped objects.
function alignmentUnits() {
  const entries = selectionEntries();
  if (!state.alignPreserveGroups || entries.some((entry) => entry.kind === 'part')) {
    return entries.map((entry) => ({
      kind: entry.kind,
      id: entry.kind === 'camera' ? (entry.id || state.activeCameraId || 'camera') : entry.id,
      entries: [entry],
    }));
  }
  const units = [];
  const byGroup = new Map();
  for (const entry of entries) {
    if (entry.kind === 'camera') {
      units.push({ kind: 'camera', id: entry.id || state.activeCameraId || 'camera', entries: [entry] });
      continue;
    }
    // Nested groups move as one top-level block in preserve mode; all of the
    // internal hierarchy keeps its relative placement.
    const chain = entry.object ? groupChain(entry.object) : [];
    const groupId = chain.length ? chain[chain.length - 1].id : null;
    if (groupId) {
      let unit = byGroup.get(groupId);
      if (!unit) {
        unit = { kind: 'group', id: groupId, entries: [] };
        byGroup.set(groupId, unit);
        units.push(unit);
      }
      unit.entries.push(entry);
    } else {
      units.push({ kind: 'object', id: entry.id, entries: [entry] });
    }
  }
  return units;
}

function unitWorldBounds(unit) {
  return entriesWorldBounds(unit.entries);
}

function translateUnitAxis(unit, axis, amount) {
  if (!Number.isFinite(amount) || Math.abs(amount) < 1e-9) return;
  for (const entry of unit.entries) translateEntryAxis(entry, axis, amount);
}

function unitForEntry(units, entry) {
  return units.find((unit) => unit.entries.some((candidate) => sameSelectionEntry(candidate, entry))) || null;
}

function unitsWorldBounds(units) {
  return entriesWorldBounds(units.flatMap((unit) => unit.entries));
}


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
  const entries = selectionEntries();
  const objects = selectedObjects();
  const partMode = entries.some((entry) => entry.kind === 'part');
  const count = entries.length;
  if (alignCountEl) alignCountEl.textContent = count ? `${count} selected` : '';
  const relative = alignRelative.value;
  alignAsGroupButton.setAttribute('aria-pressed', String(state.alignAsGroup));
  alignPreserveGroupsButton.setAttribute('aria-pressed', String(state.alignPreserveGroups));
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
    button.disabled = partMode || objects.length === 0;
  });
  const canPack = partMode ? count >= 2 : objects.length >= 2;
  overlapApply.disabled = !canPack;
  overlapInputs.forEach((input) => { input.disabled = !canPack; });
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

function sameSelectionEntry(a, b) {
  return Boolean(a && b && a.kind === b.kind && a.id === b.id);
}

function alignSelected(mode, axis) {
  const units = alignmentUnits();
  if (!units.length) return;
  const index = AXIS_INDEX[axis];
  const relative = alignRelative.value;
  const primary = primarySelectionEntry();
  const primaryUnit = primary ? unitForEntry(units, primary) : null;
  const targetBounds = relative === 'selection'
    ? unitsWorldBounds(units)
    : relative === 'last' && primaryUnit ? unitWorldBounds(primaryUnit) : null;
  if (relative !== 'origin' && !targetBounds) return;
  const targetValue = relative === 'origin'
    ? 0
    : mode === 'min' ? targetBounds.min[index]
      : mode === 'max' ? targetBounds.max[index] : targetBounds.center[index];
  const moving = units.filter((unit) => !(relative === 'last' && unit === primaryUnit));
  if (!moving.length) return;
  const historyBefore = captureHistorySnapshot();
  if (state.alignAsGroup) {
    // Inkscape's "treat selection as a group": move one block, preserving the
    // internal layout. With Relative to: Last selected the primary/anchor is
    // excluded, so the rest of the selection can be positioned against it.
    const bounds = unitsWorldBounds(moving);
    const value = mode === 'min' ? bounds.min[index]
      : mode === 'max' ? bounds.max[index] : bounds.center[index];
    const delta = targetValue - value;
    for (const unit of moving) translateUnitAxis(unit, axis, delta);
  } else {
    for (const unit of moving) {
      const bounds = unitWorldBounds(unit);
      const value = mode === 'min' ? bounds.min[index]
        : mode === 'max' ? bounds.max[index] : bounds.center[index];
      translateUnitAxis(unit, axis, targetValue - value);
    }
  }
  finishAlignment(historyBefore);
}

function alignSelectedToAnchor(axis, mode) {
  const units = alignmentUnits();
  if (!units.length) return;
  const relative = alignRelative.value;
  const anchorEntry = primarySelectionEntry() || selectionEntries()[selectionEntries().length - 1];
  const anchor = unitForEntry(units, anchorEntry);
  if (!anchor) return;
  if (units.length < 2 && relative !== 'origin') return;
  const index = AXIS_INDEX[axis];
  const targetBounds = relative === 'origin'
    ? { min: [0, 0, 0], max: [0, 0, 0] }
    : unitWorldBounds(anchor);
  const moving = units.filter((unit) => !(relative !== 'origin' && unit === anchor));
  if (!moving.length) return;
  const historyBefore = captureHistorySnapshot();
  if (state.alignAsGroup) {
    const bounds = unitsWorldBounds(moving);
    const delta = mode === 'min-to-max'
      ? targetBounds.max[index] - bounds.min[index]
      : targetBounds.min[index] - bounds.max[index];
    for (const unit of moving) translateUnitAxis(unit, axis, delta);
  } else {
    for (const unit of moving) {
      const bounds = unitWorldBounds(unit);
      if (mode === 'min-to-max') {
        translateUnitAxis(unit, axis, targetBounds.max[index] - bounds.min[index]);
      } else {
        translateUnitAxis(unit, axis, targetBounds.min[index] - bounds.max[index]);
      }
    }
  }
  finishAlignment(historyBefore);
}

function distributeSelected(axis, mode) {
  const units = alignmentUnits();
  if (units.length < 3) return;
  const index = AXIS_INDEX[axis];
  const historyBefore = captureHistorySnapshot();
  const items = units.map((unit) => ({ unit, bounds: unitWorldBounds(unit) }));
  items.sort((a, b) => mode === 'center'
    ? a.bounds.center[index] - b.bounds.center[index]
    : a.bounds.min[index] - b.bounds.min[index]);
  if (mode === 'center') {
    const first = items[0].bounds.center[index];
    const last = items[items.length - 1].bounds.center[index];
    const step = (last - first) / (items.length - 1);
    for (let i = 1; i < items.length - 1; i++) {
      translateUnitAxis(items[i].unit, axis, first + step * i - items[i].bounds.center[index]);
    }
  } else {
    const first = items[0].bounds.min[index];
    const last = items[items.length - 1].bounds.max[index];
    const widths = items.reduce((sum, item) => sum + item.bounds.size[index], 0);
    const gap = (last - first - widths) / (items.length - 1);
    let cursor = first;
    for (let i = 0; i < items.length; i++) {
      const unit = items[i].unit;
      if (i > 0) {
        const bounds = unitWorldBounds(unit);
        translateUnitAxis(unit, axis, cursor + gap - bounds.min[index]);
      }
      cursor = unitWorldBounds(unit).max[index];
    }
  }
  finishAlignment(historyBefore);
}

function rearrangeSelected(mode) {
  if (partSelectionEntries().length) return;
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
  if (partSelectionEntries().length) {
    const units = alignmentUnits();
    if (units.length < 2) return;
    const historyBefore = captureHistorySnapshot();
    const gaps = overlapInputs.map((input) => Number(input.value) || 0);
    for (const axis of ['x', 'y', 'z']) {
      const index = AXIS_INDEX[axis];
      const gap = gaps[index];
      const items = units
        .map((unit) => ({ unit, bounds: unitWorldBounds(unit) }))
        .sort((a, b) => a.bounds.min[index] - b.bounds.min[index]);
      let cursor = null;
      for (const item of items) {
        if (cursor != null) {
          const bounds = unitWorldBounds(item.unit);
          const targetMin = cursor + gap;
          if (bounds.min[index] < targetMin - 1e-9) {
            translateUnitAxis(item.unit, axis, targetMin - bounds.min[index]);
          }
        }
        cursor = unitWorldBounds(item.unit).max[index];
      }
    }
    finishAlignment(historyBefore);
    return;
  }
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
function bakeObjectScene(doc, { decodeImage = null, target = 1280 } = {}) {
  const longest = Math.max(doc.width, doc.height, 1);
  const budgetScale = Math.sqrt(MAX_SOURCE_PIXELS / Math.max(1, doc.width * doc.height));
  const sideScale = MAX_EXPORT_SIDE / longest;
  const scale = Math.min(
    Math.max(1, Number(target) || 1280) / longest,
    budgetScale,
    sideScale,
  );
  const texW = Math.max(1, Math.round(doc.width * scale));
  const texH = Math.max(1, Math.round(doc.height * scale));
  const flat = buildScene(doc, { viewMatrix: [scale, 0, 0, scale, 0, 0], decodeImage });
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
const IMAGE_RASTER_MAX = MAX_SOURCE_SIDE;
const IMAGE_RASTER_PIXELS = MAX_SOURCE_PIXELS;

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

let objectClipboard = [];

/** Copy the current selection as logical records (Ctrl/Cmd+C). */
function copySelectionToClipboard() {
  const ids = new Set(state.selectedIds || []);
  if (!ids.size) return 0;
  // Logical records only: parsed documents, scenes and textures are shared
  // references, exactly like an undo snapshot. Copying pixels would make the
  // clipboard huge and freeze on a filtered artwork.
  objectClipboard = state.objects
    .filter((object) => ids.has(object.id))
    .map((object) => ({
      ...object,
      matrix: object.matrix.slice(),
      partTransforms: object.partTransforms
        ? JSON.parse(JSON.stringify(object.partTransforms))
        : undefined,
      partVisibility: object.partVisibility
        ? JSON.parse(JSON.stringify(object.partVisibility))
        : undefined,
      partOpacity: object.partOpacity
        ? JSON.parse(JSON.stringify(object.partOpacity))
        : undefined,
      faceCamera: { ...(object.faceCamera || {}) },
    }));
  return objectClipboard.length;
}

/** Paste the clipboard as new objects, offset beside the originals. */
function pasteClipboardObjects() {
  if (!objectClipboard.length) return 0;
  const historyBefore = captureHistorySnapshot();
  const pastedIds = [];
  objectClipboard.forEach((source, index) => {
    const step = Math.max(2, Math.max(source.size?.[0] || 0, source.size?.[1] || 0) * 0.08);
    const copy = {
      ...source,
      id: `object${++state.objectSeq}`,
      name: uniqueName(source.name || 'object'),
      matrix: M4.multiply(M4.translate(step, -step, 0), source.matrix),
      partTransforms: source.partTransforms
        ? JSON.parse(JSON.stringify(source.partTransforms))
        : undefined,
      partVisibility: source.partVisibility
        ? JSON.parse(JSON.stringify(source.partVisibility))
        : undefined,
      partOpacity: source.partOpacity
        ? JSON.parse(JSON.stringify(source.partOpacity))
        : undefined,
      faceCamera: { ...(source.faceCamera || {}) },
      // A copy joins the same group, at the end of it.
      order: nextOrder(source.groupId || null),
      renderCacheMap: null,
    };
    pastedIds.push(copy.id);
    // One history entry for the whole paste: the first insert records it and
    // the rest are part of the same command.
    insertNewObject(copy, {
      historyBefore: index === 0 ? historyBefore : null,
      fit: false,
      select: false,
    });
  });
  state.selectedIds = pastedIds;
  state.selected = pastedIds[pastedIds.length - 1] || null;
  clearSelectedParts();
  updateObjectList();
  updateInspector();
  requestRender(1);
  return pastedIds.length;
}

/** Duplicate the selected objects as new logical records, offset beside them. */
function duplicateSelectedObjects() {
  const sources = selectedObjects();
  if (!sources.length) return 0;
  const historyBefore = captureHistorySnapshot();
  const copiedIds = [];
  sources.forEach((source, index) => {
    const step = Math.max(2, Math.max(source.size?.[0] || 0, source.size?.[1] || 0) * 0.08);
    const copy = {
      ...source,
      id: `object${++state.objectSeq}`,
      name: uniqueName(source.name || 'object'),
      matrix: M4.multiply(M4.translate(step, -step, 0), source.matrix),
      partTransforms: source.partTransforms
        ? JSON.parse(JSON.stringify(source.partTransforms))
        : undefined,
      partVisibility: source.partVisibility
        ? JSON.parse(JSON.stringify(source.partVisibility))
        : undefined,
      partOpacity: source.partOpacity
        ? JSON.parse(JSON.stringify(source.partOpacity))
        : undefined,
      faceCamera: { ...(source.faceCamera || {}) },
      order: nextOrder(source.groupId || null),
      renderCacheMap: null,
    };
    copiedIds.push(copy.id);
    insertNewObject(copy, {
      historyBefore: index === 0 ? historyBefore : null,
      fit: false,
      select: false,
    });
  });
  state.selectedIds = copiedIds;
  state.selected = copiedIds.length ? { kind: 'object', id: copiedIds[copiedIds.length - 1] } : null;
  clearSelectedParts();
  markProjectDirty();
  updateObjectList();
  updateInspector();
  requestRender(1);
  return copiedIds.length;
}

function closeObjectContextMenu() {
  if (!objectContextMenu || objectContextMenu.hidden) return;
  objectContextMenu.hidden = true;
  objectContextMenu.replaceChildren();
}

function contextMenuButton(label, action, { shortcut = '', danger = false, actionId = '' } = {}) {
  const button = document.createElement('button');
  button.type = 'button';
  button.setAttribute('role', 'menuitem');
  if (actionId) button.dataset.contextAction = actionId;
  if (danger) button.classList.add('danger');
  const text = document.createElement('span');
  text.textContent = label;
  button.appendChild(text);
  if (shortcut) {
    const key = document.createElement('span');
    key.className = 'menu-shortcut';
    key.textContent = shortcut;
    button.appendChild(key);
  }
  button.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    closeObjectContextMenu();
    action();
  });
  return button;
}

function contextMenuAddSubmenu() {
  const submenu = document.createElement('div');
  submenu.className = 'context-submenu';
  submenu.setAttribute('role', 'menu');
  submenu.hidden = true;
  const addOption = (option) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.setAttribute('role', 'menuitem');
    button.dataset.addSource = option.value;
    const label = document.createElement('span');
    label.textContent = option.textContent;
    button.appendChild(label);
    button.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      const value = option.value;
      closeObjectContextMenu();
      addFromSourceValue(value);
    });
    return button;
  };
  for (const node of sourceSelect.children) {
    if (node.tagName === 'OPTGROUP') {
      const heading = document.createElement('div');
      heading.className = 'menu-group-label';
      heading.textContent = node.label;
      submenu.appendChild(heading);
      for (const option of node.children) submenu.appendChild(addOption(option));
    } else if (node.tagName === 'OPTION') {
      submenu.appendChild(addOption(node));
    }
  }
  return submenu;
}

function contextMenuWithSubmenu(label, actionId, buildSubmenu) {
  const item = document.createElement('div');
  item.className = 'context-menu-item has-submenu';
  const button = document.createElement('button');
  button.type = 'button';
  button.setAttribute('role', 'menuitem');
  button.setAttribute('aria-haspopup', 'menu');
  button.setAttribute('aria-expanded', 'false');
  button.dataset.contextAction = actionId;
  const text = document.createElement('span');
  text.textContent = label;
  const arrow = document.createElement('span');
  arrow.className = 'menu-shortcut';
  arrow.textContent = '▸';
  button.append(text, arrow);
  const submenu = buildSubmenu();
  item.append(button, submenu);
  const place = () => {
    // The submenu is absolute inside the position:relative menu item; compute
    // a viewport-clamped position and convert it into the item's local space.
    const itemRect = item.getBoundingClientRect();
    const subRect = submenu.getBoundingClientRect();
    let viewportLeft = itemRect.right + 4;
    if (viewportLeft + subRect.width > window.innerWidth - 8) {
      viewportLeft = itemRect.left - subRect.width - 4;
    }
    viewportLeft = Math.max(8, viewportLeft);
    const viewportTop = Math.max(8, Math.min(window.innerHeight - subRect.height - 8, itemRect.top - 4));
    submenu.style.left = `${viewportLeft - itemRect.left}px`;
    submenu.style.top = `${viewportTop - itemRect.top}px`;
  };
  const open = () => {
    if (!submenu.hidden) return;
    submenu.hidden = false;
    button.setAttribute('aria-expanded', 'true');
    place();
  };
  const close = () => {
    if (submenu.hidden) return;
    submenu.hidden = true;
    button.setAttribute('aria-expanded', 'false');
  };
  button.addEventListener('pointerenter', open);
  button.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (submenu.hidden) open();
    else close();
  });
  button.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowRight') {
      event.preventDefault();
      open();
      submenu.querySelector('button')?.focus();
    } else if (event.key === 'ArrowLeft') {
      close();
    }
  });
  submenu.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      close();
      button.focus();
    }
  });
  return { item, open, close };
}

function showCameraContextMenu(event, camera, { worldView = false } = {}) {
  if (!camera || !objectContextMenu) return;
  event.preventDefault();
  event.stopPropagation();
  objectContextMenu.replaceChildren();
  const submenuClosers = [];
  const record = cameraRecordById(camera.id) || camera;
  if (record.id !== state.activeCameraId) {
    objectContextMenu.appendChild(contextMenuButton('Make active', () => {
      selectCamera({ id: record.id });
    }, { actionId: 'camera-active' }));
  }
  objectContextMenu.appendChild(contextMenuButton('Rename', () => {
    requestAnimationFrame(() => beginRowRename('camera', record.id));
  }, { shortcut: 'Double-click', actionId: 'camera-rename' }));
  objectContextMenu.appendChild(contextMenuButton('Duplicate', () => {
    duplicateCameraRecord(record.id);
  }, { shortcut: 'Ctrl+D', actionId: 'camera-duplicate' }));
  if (cameraRecords().length > 1) {
    const sep = document.createElement('div');
    sep.className = 'menu-sep';
    sep.setAttribute('role', 'separator');
    objectContextMenu.appendChild(sep);
    objectContextMenu.appendChild(contextMenuButton('Delete', () => {
      deleteCameraWithHistory(record.id);
    }, { danger: true, actionId: 'camera-delete' }));
  }
  if (worldView) {
    const sep = document.createElement('div');
    sep.className = 'menu-sep';
    sep.setAttribute('role', 'separator');
    objectContextMenu.appendChild(sep);
    const submenu = contextMenuWithSubmenu('Add object', 'add-object', contextMenuAddSubmenu);
    objectContextMenu.appendChild(submenu.item);
    submenuClosers.push(submenu.close);
  }
  objectContextMenu.hidden = false;
  for (const child of objectContextMenu.children) {
    if (child.classList.contains('has-submenu')) continue;
    child.addEventListener('pointerenter', () => { for (const close of submenuClosers) close(); });
  }
  const rect = objectContextMenu.getBoundingClientRect();
  const x = Math.max(8, Math.min(window.innerWidth - rect.width - 8, event.clientX));
  const y = Math.max(8, Math.min(window.innerHeight - rect.height - 8, event.clientY));
  objectContextMenu.style.left = `${x}px`;
  objectContextMenu.style.top = `${y}px`;
  requestAnimationFrame(() => objectContextMenu.querySelector('button')?.focus({ preventScroll: true }));
}

function showObjectContextMenu(event, object, { worldView = false } = {}) {
  if ((!object && !worldView) || !objectContextMenu) return;
  event.preventDefault();
  event.stopPropagation();
  if (object && !state.selectedIds.includes(object.id)) selectObject(object.id);
  const count = state.selectedIds.length || 1;
  objectContextMenu.replaceChildren();
  const submenuClosers = [];
  if (object) {
    if (object.kind === 'voxel') {
      objectContextMenu.appendChild(contextMenuButton('Edit Voxel', () => enterVoxelStudio(object.id), { actionId: 'edit-voxel' }));
      const sep = document.createElement('div');
      sep.className = 'menu-sep';
      sep.setAttribute('role', 'separator');
      objectContextMenu.appendChild(sep);
    }
    objectContextMenu.appendChild(contextMenuButton('Rename', () => {
      requestAnimationFrame(() => beginRowRename('object', object.id));
    }, { shortcut: 'Double-click', actionId: 'rename' }));
    objectContextMenu.appendChild(contextMenuButton(count > 1 ? `Duplicate ${count} objects` : 'Duplicate', () => duplicateSelectedObjects(), {
      shortcut: 'Ctrl+D',
      actionId: 'duplicate',
    }));
    objectContextMenu.appendChild(contextMenuButton(object.visible === false ? 'Show' : 'Hide', () => {
      setObjectVisible(object.id, object.visible === false);
    }, { actionId: 'visibility' }));
    const sep = document.createElement('div');
    sep.className = 'menu-sep';
    sep.setAttribute('role', 'separator');
    objectContextMenu.appendChild(sep);
    objectContextMenu.appendChild(contextMenuButton(count > 1 ? `Delete ${count} objects` : 'Delete', () => deleteSelectedObject(), {
      shortcut: 'Del',
      danger: true,
      actionId: 'delete',
    }));
  }
  if (worldView) {
    if (object) {
      const sep = document.createElement('div');
      sep.className = 'menu-sep';
      sep.setAttribute('role', 'separator');
      objectContextMenu.appendChild(sep);
    }
    const submenu = contextMenuWithSubmenu('Add object', 'add-object', contextMenuAddSubmenu);
    objectContextMenu.appendChild(submenu.item);
    submenuClosers.push(submenu.close);
  }
  objectContextMenu.hidden = false;
  // Close any open cascading submenu when another top-level item is hovered.
  for (const child of objectContextMenu.children) {
    if (child.classList.contains('has-submenu')) continue;
    child.addEventListener('pointerenter', () => { for (const close of submenuClosers) close(); });
  }
  const rect = objectContextMenu.getBoundingClientRect();
  const x = Math.max(8, Math.min(window.innerWidth - rect.width - 8, event.clientX));
  const y = Math.max(8, Math.min(window.innerHeight - rect.height - 8, event.clientY));
  objectContextMenu.style.left = `${x}px`;
  objectContextMenu.style.top = `${y}px`;
  requestAnimationFrame(() => objectContextMenu.querySelector('button')?.focus({ preventScroll: true }));
}

function insertNewObject(object, { historyBefore = null, fit = true, select = true } = {}) {
  if (!Number.isFinite(object.order)) object.order = nextOrder(null);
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
  const scale = boundedScale(sourceWidth, sourceHeight, {
    maxSide: IMAGE_RASTER_MAX,
    maxPixels: IMAGE_RASTER_PIXELS,
  });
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

function voxelMeshForObject(object) {
  if (object?.kind !== 'voxel' || !object.voxel) return null;
  // voxel.js keeps a bounded LRU of recent immutable volumes; a local WeakMap
  // here would keep every history snapshot's attribute mesh alive.
  return voxelMesh(object.voxel);
}


function voxelStudioStatsForObject(object) {
  if (object?.kind !== 'voxel' || !object.voxel) return null;
  const stats = voxelMeshStats(object.voxel);
  return stats
    ? { faces: stats.faces, triangles: stats.triangles, vertices: stats.vertices, cells: stats.voxels }
    : null;
}

/** View ray from a pointer event mapped into the voxel object's mesh space. */
function voxelLocalRayAtEvent(event, object) {
  if (!state.lastCamera || !state.last || !object?.voxel) return null;
  const camera = state.lastCamera;
  const region = state.lastRegion;
  const rect = canvas.getBoundingClientRect();
  const scale = canvasCssScale();
  const cssX = (event.clientX - rect.left) * scale.x;
  const cssY = (event.clientY - rect.top) * scale.y;
  if (state.view.mode === 'camera'
    && (cssX < region.x || cssX > region.x + region.w || cssY < region.y || cssY > region.y + region.h)) {
    return null;
  }
  const renderX = ((cssX - region.x) * state.last.width) / Math.max(1, region.w);
  const renderY = ((cssY - region.y) * state.last.height) / Math.max(1, region.h);
  const ray = camera.rayFromScreen ? camera.rayFromScreen(renderX, renderY) : null;
  if (!ray?.origin || !ray?.direction) return null;
  const root = objectDisplayMatrix(object, camera);
  const inverse = M4.invert(M4.multiply(camera.view, root));
  if (!inverse) return null;
  const o = ray.origin;
  const d = ray.direction;
  return {
    origin: [
      inverse[0] * o[0] + inverse[4] * o[1] + inverse[8] * o[2] + inverse[12],
      inverse[1] * o[0] + inverse[5] * o[1] + inverse[9] * o[2] + inverse[13],
      inverse[2] * o[0] + inverse[6] * o[1] + inverse[10] * o[2] + inverse[14],
    ],
    direction: [
      inverse[0] * d[0] + inverse[4] * d[1] + inverse[8] * d[2],
      inverse[1] * d[0] + inverse[5] * d[1] + inverse[9] * d[2],
      inverse[2] * d[0] + inverse[6] * d[1] + inverse[10] * d[2],
    ],
  };
}

// When the DDA misses every occupied cell, the volume's boundary walls are the
// edit target. `inside` targets the camera-facing INSIDE walls (the ~3 far
// faces a ray exits through) and places/selects the boundary cell inside the
// grid; `outside` targets the camera-facing OUTSIDE walls (the ~3 near faces a
// ray enters through) and places/selects one cell outside the grid (auto-grow
// on place); `none` ignores boundaries completely. Occupied cell faces keep
// their normal raycast path in every mode.
function voxelGridHitAtRay(object, ray) {
  const v = object?.voxel;
  if (!v) return null;
  const mode = normalizeVoxelBoundaryMode(object.boundaryMode);
  if (mode === 'none') return null;
  const dims = (Array.isArray(v.dimensions) ? v.dimensions : [8, 8, 8]).slice(0, 3)
    .map((value) => Math.max(1, Math.round(Number(value) || 1)));
  while (dims.length < 3) dims.push(8);
  const cs = Math.max(1e-6, Number(v.cellSize) || 1);
  const half = [dims[0] * cs / 2, dims[1] * cs / 2, dims[2] * cs / 2];
  const min = [-half[0], -half[1], -half[2]];
  const max = half;
  const o = ray.origin;
  const d = ray.direction;
  let tmin = -Infinity;
  let tmax = Infinity;
  let entryAxis = -1;
  let entrySign = 0;
  let exitAxis = -1;
  let exitSign = 0;
  for (let axis = 0; axis < 3; axis++) {
    if (Math.abs(d[axis]) < 1e-9) {
      if (o[axis] < min[axis] || o[axis] > max[axis]) return null;
      continue;
    }
    let t1 = (min[axis] - o[axis]) / d[axis];
    let t2 = (max[axis] - o[axis]) / d[axis];
    const entryNormal = d[axis] > 0 ? -1 : 1;
    if (t1 > t2) {
      const swap = t1;
      t1 = t2;
      t2 = swap;
    }
    if (t1 > tmin) {
      tmin = t1;
      entryAxis = axis;
      entrySign = entryNormal;
    }
    if (t2 < tmax) {
      tmax = t2;
      exitAxis = axis;
      exitSign = -entryNormal;
    }
    if (tmin > tmax) return null;
  }
  const inside = mode === 'inside';
  let t;
  let axis;
  let outward;
  if (inside) {
    if (exitAxis < 0 || !(tmax > 1e-4)) return null;
    t = tmax;
    axis = exitAxis;
    outward = exitSign;
  } else {
    if (entryAxis < 0 || !(tmin > 1e-4)) return null;
    t = tmin;
    axis = entryAxis;
    outward = entrySign;
  }
  const point = [o[0] + d[0] * t, o[1] + d[1] * t, o[2] + d[2] * t];
  const cell = [0, 0, 0];
  for (let i = 0; i < 3; i++) {
    if (i === axis) {
      if (inside) cell[i] = outward > 0 ? dims[i] - 1 : 0;
      else cell[i] = outward > 0 ? dims[i] : -1;
    } else {
      const index = Math.floor((point[i] - min[i]) / cs);
      cell[i] = Math.max(0, Math.min(dims[i] - 1, index));
    }
  }
  const normal = [0, 0, 0];
  normal[axis] = inside ? -outward : outward;
  return {
    hit: true,
    cell,
    normal,
    shape: 'empty',
    empty: true,
    boundaryMode: mode,
    boundaryFace: { axis, outward },
    colour: v.palette?.[0] || '#ff9f43',
    point,
    distance: t,
  };
}

function voxelHitAtEvent(event, object) {
  const ray = voxelLocalRayAtEvent(event, object);
  if (!ray) return null;
  const blockHit = voxelRaycast(object.voxel, ray.origin, ray.direction);
  const wallsFirst = object.boundaryWallsFirst === true;
  let hit;
  if (wallsFirst) {
    // Always-prioritize-walls: boundary walls win even when occupied blocks
    // lie along the ray. A disabled boundary mode still has no wall hit.
    hit = voxelGridHitAtRay(object, ray) || blockHit;
  } else {
    // Default: block hits/empty raycast first; boundary walls apply only when
    // the ray misses every occupied cell.
    hit = blockHit || voxelGridHitAtRay(object, ray);
  }
  if (!hit) return null;
  hit.shift = Boolean(event.shiftKey);
  return hit;
}

/** View-space depth for preview face sorting (positive Z is farther forward). */
function voxelProjectLocalBatchDepth(object, points) {
  const camera = state.lastCamera;
  if (!camera) return points.map(() => null);
  const root = objectDisplayMatrix(object, camera);
  const m = M4.multiply(camera.view, root);
  return points.map((point) => (
    m[2] * point[0] + m[6] * point[1] + m[10] * point[2] + m[14]
  ));
}

/** Project mesh-local points of an object to backing-canvas overlay pixels. */
function voxelProjectLocalBatch(object, points) {
  const camera = state.lastCamera;
  const region = state.lastRegion;
  if (!camera || !region) return points.map(() => null);
  const root = objectDisplayMatrix(object, camera);
  const m = M4.multiply(camera.view, root);
  return points.map((point) => {
    const vx = m[0] * point[0] + m[4] * point[1] + m[8] * point[2] + m[12];
    const vy = m[1] * point[0] + m[5] * point[1] + m[9] * point[2] + m[13];
    const vz = m[2] * point[0] + m[6] * point[1] + m[10] * point[2] + m[14];
    if (camera.nearClip !== false && !(vz > camera.near)) return null;
    const projected = camera.projectView(vx, vy, vz);
    if (!projected || !Number.isFinite(projected[0]) || !Number.isFinite(projected[1])) return null;
    return toScreen(projected, region, camera);
  });
}

function frameVoxelStudioObject(object) {
  const v = object.voxel;
  if (!v) return;
  const d = v.dimensions || [0, 0, 0];
  const cell = Math.max(1e-6, Number(v.cellSize) || 1);
  const matrix = objectDisplayMatrix(object, null);
  const corners = [];
  for (const x of [-d[0] / 2 * cell, d[0] / 2 * cell]) {
    for (const y of [-d[1] / 2 * cell, d[1] / 2 * cell]) {
      for (const z of [-d[2] / 2 * cell, d[2] / 2 * cell]) {
        corners.push(M4.transformPoint(matrix, x, y, z));
      }
    }
  }
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const point of corners) {
    for (let i = 0; i < 3; i++) {
      if (point[i] < min[i]) min[i] = point[i];
      if (point[i] > max[i]) max[i] = point[i];
    }
  }
  const center = [0, 1, 2].map((i) => (min[i] + max[i]) / 2);
  let radius = 0;
  for (const point of corners) {
    radius = Math.max(radius, Math.hypot(point[0] - center[0], point[1] - center[1], point[2] - center[2]));
  }
  radius = Math.max(radius, 4);
  const yaw = -30;
  const pitch = 20;
  const yawR = yaw * Math.PI / 180;
  const pitchR = pitch * Math.PI / 180;
  const offsetDir = [
    Math.sin(yawR) * Math.cos(pitchR),
    Math.sin(pitchR),
    -Math.cos(yawR) * Math.cos(pitchR),
  ];
  const forward = [-offsetDir[0], -offsetDir[1], -offsetDir[2]];
  const rightLen = Math.hypot(forward[2], forward[0]);
  const right = [forward[2] / Math.max(rightLen, 1e-6), 0, -forward[0] / Math.max(rightLen, 1e-6)];
  const upVec = [
    forward[1] * right[2] - forward[2] * right[1],
    forward[2] * right[0] - forward[0] * right[2],
    forward[0] * right[1] - forward[1] * right[0],
  ];
  const aspect = canvas.width / Math.max(1, canvas.height);
  const halfV = (42 * Math.PI / 180) / 2;
  const tanV = Math.tan(halfV);
  const tanH = tanV * aspect;
  let fitDistance = 12;
  for (const point of corners) {
    const d = [point[0] - center[0], point[1] - center[1], point[2] - center[2]];
    const r = d[0] * right[0] + d[1] * right[1] + d[2] * right[2];
    const u = d[0] * upVec[0] + d[1] * upVec[1] + d[2] * upVec[2];
    const f = d[0] * forward[0] + d[1] * forward[1] + d[2] * forward[2];
    fitDistance = Math.max(fitDistance, f + Math.max(Math.abs(r) / tanH, Math.abs(u) / tanV));
  }
  state.view.mode = 'orbit';
  state.view.yaw = yaw;
  state.view.pitch = pitch;
  state.view.target = center;
  state.view.lens = 'perspective';
  state.view.fov = 42;
  state.view.warp = 0;
  state.view.zoom = 1;
  state.view.distance = Math.max(fitDistance * 1.24, 12);
  state.view.orthoHeight = radius * 2.4;
}

function reframeActiveVoxelStudio() {
  const objectId = voxelStudio?.api?.()?.objectId;
  const object = objectId ? state.objects.find((entry) => entry.id === objectId) : null;
  if (object?.kind === 'voxel') frameVoxelStudioObject(object);
  requestFullRender();
}

function applyVoxelVolumeResult(objectId, result, { history = false, before = null } = {}) {
  const object = state.objects.find((entry) => entry.id === objectId);
  if (!object || object.kind !== 'voxel' || !result?.volume) return false;
  if (object.autoGrow === false && !result.resizeBounds) {
    const oldDims = object.voxel?.dimensions || [];
    const nextDims = result.volume.dimensions || [];
    if (oldDims.length === 3 && (nextDims.length !== 3
      || nextDims.some((value, axis) => value !== oldDims[axis]))) {
      return false;
    }
  }
  const historyBefore = history ? captureHistorySnapshot() : before;
  let changed = false;
  if (object.voxel !== result.volume) {
    object.voxel = result.volume;
    object.size = volumeSize(result.volume);
    changed = true;
  }
  if (Array.isArray(result.localOffset) && result.localOffset.some((value) => Math.abs(Number(value) || 0) > 1e-9)) {
    object.matrix = M4.multiply(
      object.matrix,
      M4.translate(
        Number(result.localOffset[0]) || 0,
        Number(result.localOffset[1]) || 0,
        Number(result.localOffset[2]) || 0,
      ),
    );
    changed = true;
  }
  if (!changed) return false;
  if (object.renderCacheMap) object.renderCacheMap.clear();
  if (history) pushHistory(historyBefore);
  markProjectDirty();
  if (state.selected?.id === objectId && !voxelStudio?.active()) updateInspector();
  requestRender(1);
  return true;
}

function enterVoxelStudio(objectId) {
  if (!voxelStudio) initVoxelStudio();
  if (voxelStudio?.active()) return state.voxelStudioObjectId === objectId;
  const object = state.objects.find((entry) => entry.id === objectId);
  if (!object || object.kind !== 'voxel' || !object.voxel) return false;
  if (state.playback?.active) {
    badgeEl.textContent = 'stop Play before editing voxels';
    return false;
  }
  return Boolean(voxelStudio?.enter(objectId));
}

function exitVoxelStudio() {
  if (!voxelStudio?.active()) return false;
  return voxelStudio.exit();
}

function initVoxelStudio() {
  if (voxelStudio) return voxelStudio;
  voxelStudio = createVoxelStudio({
    getObject(id) {
      return state.objects.find((entry) => entry.id === id) || null;
    },
    captureHistory() {
      return captureHistorySnapshot();
    },
    pushHistory(before) {
      pushHistory(before);
    },
    undo() {
      undoHistory();
    },
    redo() {
      redoHistory();
    },
    applyVolumeResult(objectId, result, options = {}) {
      return applyVoxelVolumeResult(objectId, result, options);
    },
    setBoundsSettings(objectId, settings = {}) {
      const object = state.objects.find((entry) => entry.id === objectId);
      if (!object || object.kind !== 'voxel') return false;
      const historyBefore = captureHistorySnapshot();
      let changed = false;
      if (settings.volumeResult?.volume) {
        changed = applyVoxelVolumeResult(objectId, settings.volumeResult, {
          history: false,
          before: historyBefore,
        }) || changed;
      }
      const nextAutoGrow = normalizeVoxelAutoGrow(settings.autoGrow);
      const nextMin = normalizeVoxelMinDimensions(settings.minDimensions);
      const nextAnchors = normalizeVoxelBoundsAnchors(settings.boundsAnchors ?? object.boundsAnchors);
      if (object.autoGrow !== nextAutoGrow) {
        object.autoGrow = nextAutoGrow;
        changed = true;
      }
      if ((object.minDimensions || [1, 1, 1]).join(',') !== nextMin.join(',')) {
        object.minDimensions = nextMin;
        changed = true;
      }
      if ((object.boundsAnchors || ['center', 'center', 'center']).join(',') !== nextAnchors.join(',')) {
        object.boundsAnchors = nextAnchors;
        changed = true;
      }
      if (!nextAutoGrow && normalizeVoxelBoundaryMode(object.boundaryMode) === 'outside') {
        object.boundaryMode = 'inside';
        changed = true;
      }
      if (!changed) return false;
      pushHistory(historyBefore);
      markProjectDirty();
      requestRender(1);
      return true;
    },
    setBoundaryMode(objectId, mode) {
      const object = state.objects.find((entry) => entry.id === objectId);
      if (!object || object.kind !== 'voxel') return false;
      const next = normalizeVoxelBoundaryMode(mode);
      if (normalizeVoxelBoundaryMode(object.boundaryMode) === next) {
        object.boundaryMode = next;
        return false;
      }
      const historyBefore = captureHistorySnapshot();
      object.boundaryMode = next;
      pushHistory(historyBefore);
      markProjectDirty();
      requestRender(1);
      return true;
    },
    setBoundaryWallsFirst(objectId, flag) {
      const object = state.objects.find((entry) => entry.id === objectId);
      if (!object || object.kind !== 'voxel') return false;
      const next = normalizeVoxelBoundaryWallsFirst(flag);
      if (normalizeVoxelBoundaryWallsFirst(object.boundaryWallsFirst) === next) {
        object.boundaryWallsFirst = next;
        return false;
      }
      const historyBefore = captureHistorySnapshot();
      object.boundaryWallsFirst = next;
      pushHistory(historyBefore);
      markProjectDirty();
      requestRender(1);
      return true;
    },
    voxelHitAt(event, object) {
      return voxelHitAtEvent(event, object);
    },
    voxelStats(object) {
      return voxelStudioStatsForObject(object);
    },
    projectLocalBatch(object, points) {
      return voxelProjectLocalBatch(object, points);
    },
    projectLocalBatchDepth(object, points) {
      return voxelProjectLocalBatchDepth(object, points);
    },
    requestRender(quality = 1) {
      requestRender(quality);
    },
    notify(message) {
      if (badgeEl) badgeEl.textContent = message;
    },
    onEnter(objectId) {
      const object = state.objects.find((entry) => entry.id === objectId);
      if (!object) return;
      voxelStudioReturnState = {
        view: JSON.parse(JSON.stringify(state.view)),
        selected: state.selected ? { ...state.selected } : null,
        selectedIds: state.selectedIds.slice(),
        selectedParts: (state.selectedParts || []).map((entry) => ({ ...entry })),
        selectedPart: state.selectedPart ? { ...state.selectedPart } : null,
        inspectorDismissed: Boolean(state.inspectorDismissed),
      };
      state.voxelStudioObjectId = objectId;
      state.selected = { kind: 'object', id: objectId };
      state.selectedIds = [objectId];
      clearSelectedParts();
      document.body.classList.add('voxel-studio-active');
      frameVoxelStudioObject(object);
      resizeBacking();
      updateObjectList();
      requestRender(1);
    },
    onExit() {
      state.voxelStudioObjectId = null;
      document.body.classList.remove('voxel-studio-active');
      const restore = voxelStudioReturnState;
      voxelStudioReturnState = null;
      if (restore) {
        state.view = { ...restore.view, target: restore.view.target.slice() };
        state.selected = restore.selected;
        state.selectedIds = restore.selectedIds;
        state.selectedParts = restore.selectedParts;
        state.selectedPart = restore.selectedPart;
        state.inspectorDismissed = Boolean(restore.inspectorDismissed);
      }
      resizeBacking();
      updateObjectList();
      updateInspector();
      requestRender(1);
    },
  });
  return voxelStudio;
}

const BLANK_VOXEL_PALETTE = ['#ff9f43', '#4dabf7', '#69db7c', '#ffd43b', '#e599f7', '#ff6b6b'];

function addVoxelVolumeObject(volume, options = {}) {
  const size = volumeSize(volume);
  const position = imagePlacement(size[0]);
  position[1] = size[1] / 2;
  const historyBefore = captureHistorySnapshot(true);
  const object = {
    id: `object${++state.objectSeq}`,
    name: uniqueName(options.name || 'Voxel'),
    path: 'primitive/voxel',
    doc: null,
    scene: null,
    renderScene: null,
    voxel: volume,
    baked: false,
    texture: null,
    size,
    matrix: M4.translate(position[0], position[1], position[2]),
    renderPriority: 0,
    opacity: 1,
    faceCamera: { x: false, y: false, z: false, mode: 'active' },
    visible: true,
    groupId: null,
    kind: 'voxel',
    kindLabel: 'VOXEL',
    boundaryMode: 'inside',
    boundaryWallsFirst: false,
    autoGrow: true,
    minDimensions: [1, 1, 1],
    boundsAnchors: ['center', 'center', 'center'],
  };
  insertNewObject(object, { historyBefore, select: true });
  requestRender(1);
  return object;
}

function addVoxelObjectFromImageData(image, options = {}) {
  const volume = voxelFromImageData(image, {
    depth: options.depth ?? 4,
    cellSize: options.cellSize ?? 1,
    alphaThreshold: options.alphaThreshold ?? 128,
    maxPalette: options.maxPalette ?? 256,
    faces: options.faces || null,
  });
  return addVoxelVolumeObject(volume, options);
}

function blankVoxelVolume(options = {}) {
  const dimensions = Array.isArray(options.dimensions)
    ? options.dimensions.slice(0, 3).map((value) => Math.max(1, Math.min(128, Math.round(Number(value) || 1))))
    : [8, 8, 8];
  while (dimensions.length < 3) dimensions.push(8);
  const palette = Array.isArray(options.palette) && options.palette.length
    ? options.palette.map((entry) => String(entry))
    : BLANK_VOXEL_PALETTE.slice();
  return {
    dimensions,
    palette,
    cellSize: Number(options.cellSize) > 0 ? Number(options.cellSize) : 1,
    cells: [],
  };
}

function addBlankVoxelObject(options = {}) {
  const object = addVoxelVolumeObject(blankVoxelVolume(options), options);
  // A blank volume has no mesh to click in the scene, so open the studio
  // immediately with its bounds framed; the inspector's Edit Voxel button can
  // reopen it later.
  enterVoxelStudio(object.id);
  return object;
}

async function decodeVoxelSource(source, name = 'Voxel') {
  if (source && typeof source === 'object' && source.data && source.width && source.height) {
    return source;
  }
  if (typeof source === 'string') {
    const response = await fetch(source);
    const blob = await response.blob();
    const file = new File([blob], name, { type: blob.type || 'image/png' });
    return decodeRasterFile(file);
  }
  if (source && typeof source.arrayBuffer === 'function') {
    return decodeRasterFile(source);
  }
  throw new Error('voxel import needs an image file, data URL or ImageData');
}

function voxelObjectRaycast(object, worldOrigin, worldDirection) {
  if (object?.kind !== 'voxel' || !object.voxel) return null;
  const base = objectDisplayMatrix(object);
  const inverse = M4.invert(base);
  if (!inverse) return null;
  const origin = M4.transformPoint(inverse, worldOrigin[0], worldOrigin[1], worldOrigin[2]);
  const direction = [
    inverse[0] * worldDirection[0] + inverse[4] * worldDirection[1] + inverse[8] * worldDirection[2],
    inverse[1] * worldDirection[0] + inverse[5] * worldDirection[1] + inverse[9] * worldDirection[2],
    inverse[2] * worldDirection[0] + inverse[6] * worldDirection[1] + inverse[10] * worldDirection[2],
  ];
  return voxelRaycast(object.voxel, origin, direction);
}

function nextAssetId() {
  return `asset${++state.assetSeq}`;
}

function textAsset(text, name, mime = 'image/svg+xml', path = null) {
  return {
    id: nextAssetId(),
    name: assetBaseName(name, 'asset.svg'),
    mime,
    text,
    blob: null,
    src: null,
    path,
    persisted: false,
  };
}

function blobAsset(blob, name, mime = 'application/octet-stream', path = null) {
  return {
    id: nextAssetId(),
    name: assetBaseName(name, 'asset'),
    mime: mime || blob.type || 'application/octet-stream',
    text: null,
    blob,
    src: null,
    path,
    persisted: false,
  };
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
  const decodeImage = (key) => (key === href ? raster : null);
  const scene = buildScene(doc, {
    viewMatrix: [1, 0, 0, 1, 0, 0],
    space: 'user',
    decodeImage,
  });
  const [uw, uh] = userSpaceOf(doc);
  const position = imagePlacement(uw);
  return {
    id,
    name: uniqueName(imageFileName(file)),
    path: `image/${file.name}`,
    asset: blobAsset(file, file.name, file.type || 'image/*', file.name),
    doc,
    sourceDoc: doc,
    imageDecoder: decodeImage,
    scene,
    renderScene: scene,
    baked: false,
    texture: null,
    size: [uw, uh],
    matrix: M4.translate(position[0], position[1], position[2]),
    renderPriority: 0,
    opacity: 1,
    faceCamera: { x: false, y: false, z: false, mode: 'active' },
    visible: true,
    groupId: null,
    kind: 'raster',
    kindLabel: 'IMG',
    fileName: file.name,
    mime: file.type || null,
  };
}

async function createSvgFileObject(file) {
  const source = await file.text();
  const doc = parseSvg(source);
  // A dropped SVG can embed its artwork as a data URI. Decode those rasters
  // before buildScene; it is synchronous by design.
  const decodeImage = await createImageDecoder(doc);
  const scene = buildScene(doc, { viewMatrix: [1, 0, 0, 1, 0, 0], space: 'user', decodeImage });
  const [uw, uh] = userSpaceOf(doc);
  let baked = null;
  if (hasUnsupported3dEffects(scene)) {
    try {
      // Start at 768 px: a full-size bake blocks the drop for seconds, and the
      // first full-quality frame raises it to the projected size.
      baked = bakeObjectScene(doc, { decodeImage, target: 768 });
    } catch (error) {
      console.error('bake failed; falling back to the vector 3D path', error);
    }
  }
  const position = imagePlacement(uw);
  return {
    id: `object${++state.objectSeq}`,
    name: uniqueName(imageFileName(file)),
    path: file.name,
    asset: textAsset(source, file.name, file.type || 'image/svg+xml', file.name),
    doc,
    sourceDoc: doc,
    imageDecoder: decodeImage,
    scene,
    renderScene: baked ? baked.scene : scene,
    baked: Boolean(baked),
    bakeTarget: baked ? 1280 : null,
    texture: baked ? baked.raster : null,
    size: [uw, uh],
    matrix: M4.translate(position[0], position[1], position[2]),
    renderPriority: 0,
    opacity: 1,
    faceCamera: { x: false, y: false, z: false, mode: 'active' },
    visible: true,
    groupId: null,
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
  const files = [...event.dataTransfer.files];
  const projectFile = files.find((file) => /(\.setpiece|\.zip)$/i.test(file.name)
    || (/\.json$/i.test(file.name) && !isImageFile(file) && !isSvgFile(file)));
  if (projectFile) {
    try {
      await importProjectFile(projectFile);
    } catch (error) {
      console.error(error);
    }
    return;
  }
  await addImageFiles(files);
});
window.addEventListener('dragend', () => {
  dragDepth = 0;
  dropOverlay.hidden = true;
});

imageFileInput.addEventListener('change', async () => {
  const files = [...imageFileInput.files];
  imageFileInput.value = '';
  await addImageFiles(files);
});

voxelFileInput?.addEventListener('change', async () => {
  const file = voxelFileInput.files?.[0];
  voxelFileInput.value = '';
  if (!file) return;
  try {
    const image = await decodeRasterFile(file);
    addVoxelObjectFromImageData(image, {
      name: assetBaseName(file.name, 'voxel').replace(/\.[^.]+$/, ''),
      depth: 4,
      cellSize: 1,
    });
    badgeEl.textContent = `imported voxel ${file.name}`;
  } catch (error) {
    badgeEl.textContent = `voxel import failed: ${error.message}`;
  }
});

function playInfoFromState() {
  const playback = state.playback;
  if (!playback?.active) {
    return { active: false, paused: false, time: 0, stepCount: 0 };
  }
  return {
    active: true,
    paused: Boolean(playback.paused),
    time: playback.game.clock,
    stepCount: playback.game.stepCount,
    level: playback.game.level,
    script: playback.scriptEntry ? {
      entry: playback.scriptEntry,
      errors: playback.scriptHost?.errors?.() || [],
    } : null,
  };
}

function updatePlayStatus(info = playInfoFromState()) {
  if (!playStatusEl) return;
  if (!info.active) { playStatusEl.textContent = 'Stopped'; return; }
  const level = info.level ? ` · ${info.level}` : '';
  const errors = info.script?.errors?.length || (state.playScriptError ? 1 : 0);
  const script = errors
    ? ' · script error'
    : (info.script?.entry ? ` · script ${info.script.entry.split('/').pop()}` : '');
  if (info.paused) playStatusEl.textContent = `Paused ${info.time.toFixed(2)}s${level}${script}`;
  else playStatusEl.textContent = `Playing ${info.time.toFixed(2)}s${level}${script}`;
}

function syncPlayUI(info = playInfoFromState()) {
  updatePlayStatus(info);
  if (playPlayerSelect) {
    const current = state.play?.playerObjectId || '';
    playPlayerSelect.innerHTML = '';
    const none = document.createElement('option');
    none.value = '';
    none.textContent = 'None';
    playPlayerSelect.appendChild(none);
    for (const object of state.objects) {
      const option = document.createElement('option');
      option.value = object.id;
      option.textContent = object.name || object.id;
      playPlayerSelect.appendChild(option);
    }
    playPlayerSelect.value = state.objects.some((object) => object.id === current) ? current : '';
    playPlayerSelect.disabled = Boolean(info.active);
  }
  if (playAddActorButton) playAddActorButton.disabled = Boolean(info.active);
  if (playStartButton) {
    playStartButton.disabled = Boolean(info.active && !info.paused);
    playStartButton.setAttribute('aria-pressed', String(Boolean(info.active)));
    playStartButton.title = info.active ? 'Resume simulation' : 'Play simulation';
  }
  if (playPauseButton) playPauseButton.disabled = !(info.active && !info.paused);
  if (playStopButton) playStopButton.disabled = !info.active;
  syncPlayCollisionUI();
}

function createTestActor() {
  if (state.playback?.active) return null;
  const historyBefore = captureHistorySnapshot(true);
  const width = 24;
  const height = 44;
  const fill = '#ff9f43';
  const source = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><rect width="${width}" height="${height}" rx="4" fill="${fill}"/></svg>`;
  const doc = parseSvg(source);
  const scene = buildScene(doc, { viewMatrix: [1, 0, 0, 1, 0, 0], space: 'user' });
  const [uw, uh] = userSpaceOf(doc);
  const object = {
    id: `object${++state.objectSeq}`,
    name: uniqueName('Actor'),
    path: 'primitive/actor',
    planeFill: fill,
    doc,
    scene,
    renderScene: scene,
    baked: false,
    texture: null,
    size: [uw, uh],
    matrix: M4.translate(0, uh / 2, 0),
    renderPriority: 0,
    opacity: 1,
    faceCamera: { x: true, y: true, z: true, mode: 'active' },
    visible: true,
    groupId: null,
    kind: 'shape',
    kindLabel: 'ACTOR',
    level: 'main',
  };
  state.play.playerObjectId = object.id;
  state.play.actors = (state.play.actors || []).filter((actor) => actor.objectId !== object.id);
  state.play.actors.push({
    id: `actor${state.play.actors.length + 1}`,
    name: object.name,
    objectId: object.id,
    controller: 'character',
    spawn: [0, uh / 2, 0],
    width: uw,
    height: uh,
    depth: uw,
    speed: 120,
    jumpSpeed: 560,
    level: 'main',
  });
  const result = insertNewObject(object, { historyBefore, select: false });
  selectObject(object.id);
  syncPlayUI();
  return result;
}

function nextVolumeId(prefix, list) {
  let index = list.length + 1;
  const used = new Set(list.map((entry) => entry.id));
  while (used.has(`${prefix}${index}`)) index += 1;
  return `${prefix}${index}`;
}

function defaultPlayVolumeSize(object) {
  const transform = decompose(object.matrix);
  const size = Array.isArray(object.size) ? object.size.slice(0, 3) : [100, 100, 100];
  return [
    Math.max(1, Math.abs(size[0] * transform.scale[0])),
    Math.max(1, Math.abs(size[1] * transform.scale[1])),
    Math.max(1, Math.abs((size[2] || 100) * transform.scale[2])),
  ];
}

function setObjectPlayVolume(objectId, spec = {}) {
  const object = state.objects.find((entry) => entry.id === objectId);
  if (!object) return null;
  state.colliders = state.colliders.filter((entry) => entry.objectId !== objectId);
  state.triggers = state.triggers.filter((entry) => entry.objectId !== objectId);
  const shape = spec.shape || '';
  if (!shape) return null;
  const size = Array.isArray(spec.size) && spec.size.length >= 3
    ? spec.size.slice(0, 3).map((value) => Math.max(1, Math.abs(Number(value) || 1)))
    : defaultPlayVolumeSize(object);
  const base = {
    name: spec.name || object.name || shape,
    shape,
    objectId,
    position: Array.isArray(spec.position) ? spec.position.slice(0, 3).map(Number) : [0, 0, 0],
    rotation: Array.isArray(spec.rotation) ? spec.rotation.slice(0, 3).map(Number) : [0, 0, 0],
    size,
    radius: Math.max(1, Number(spec.radius) || Math.max(size[0], size[2]) * 0.42),
    height: Math.max(1, Number(spec.height) || size[1]),
    normal: Array.isArray(spec.normal) ? spec.normal.slice(0, 3).map(Number) : [0, 1, 0],
    level: spec.level || object.level || 'main',
    tag: spec.tag || '',
  };
  if (shape === 'voxel-grid') base.voxelObjectId = spec.voxelObjectId || objectId;
  if (spec.trigger) {
    const trigger = {
      id: nextVolumeId('trigger', state.triggers),
      ...base,
      once: spec.once === true,
      actions: (Array.isArray(spec.actions) ? spec.actions : [])
        .filter((action) => action && typeof action === 'object')
        .map((action) => ({ ...action })),
    };
    state.triggers.push(trigger);
    return trigger;
  }
  const collider = {
    id: nextVolumeId('collider', state.colliders),
    ...base,
    static: spec.static !== false,
    kinematic: spec.kinematic === true,
    gravity: spec.gravity === true,
    layer: Math.trunc(Number(spec.layer) || 1),
    mask: Number.isFinite(Number(spec.mask)) ? Number(spec.mask) : 0xffffffff,
  };
  state.colliders.push(collider);
  return collider;
}

function selectedPlayVolume() {
  const object = selectedObject();
  if (!object) return { object: null, collider: null, trigger: null };
  return {
    object,
    collider: state.colliders.find((entry) => entry.objectId === object.id) || null,
    trigger: state.triggers.find((entry) => entry.objectId === object.id) || null,
  };
}

function parseSpawnText(text) {
  const values = String(text || '').split(',').map((value) => Number(value.trim()));
  return values.length >= 3 && values.every((value) => Number.isFinite(value))
    ? values.slice(0, 3)
    : [0, 40, 0];
}

function primaryVolumeAction(trigger) {
  return Array.isArray(trigger?.actions) && trigger.actions.length ? trigger.actions[0] : null;
}

function syncPlayCollisionUI() {
  if (!playColliderShape) return;
  const { object, collider, trigger } = selectedPlayVolume();
  const volume = trigger || collider;
  const disabled = Boolean(state.playback?.active) || !object;
  playColliderShape.disabled = disabled;
  playColliderShape.value = volume?.shape || '';
  const hasVolume = Boolean(volume);
  if (playColliderSizeRow) playColliderSizeRow.hidden = !hasVolume;
  const size = volume?.size || (object ? defaultPlayVolumeSize(object) : [1, 1, 1]);
  playColliderSizeInputs.forEach((input, index) => {
    if (!input) return;
    input.disabled = disabled;
    input.value = String(Math.round((size[index] || 1) * 100) / 100);
  });
  if (playTriggerEnabled) {
    playTriggerEnabled.disabled = disabled;
    playTriggerEnabled.checked = Boolean(trigger);
  }
  const action = primaryVolumeAction(trigger);
  const actionType = ['loadLevel', 'emit', 'playCameraShot', 'stopCameraShot'].includes(action?.type)
    ? action.type
    : '';
  if (playTriggerAction) {
    playTriggerAction.disabled = disabled;
    playTriggerAction.value = actionType;
  }
  if (playTriggerActionRow) playTriggerActionRow.hidden = !trigger;
  if (playTriggerLevelRow) playTriggerLevelRow.hidden = !trigger || actionType !== 'loadLevel';
  if (playTriggerSpawnRow) playTriggerSpawnRow.hidden = !trigger || actionType !== 'loadLevel';
  if (playTriggerEventRow) playTriggerEventRow.hidden = !trigger || actionType !== 'emit';
  if (playTriggerShotRow) playTriggerShotRow.hidden = !trigger || actionType !== 'playCameraShot';
  if (playTriggerShot) {
    playTriggerShot.disabled = disabled;
    playTriggerShot.replaceChildren();
    for (const shot of state.cameraShots || []) {
      const option = document.createElement('option');
      option.value = shot.id;
      option.textContent = shot.name || shot.id;
      playTriggerShot.appendChild(option);
    }
    if (!playTriggerShot.options.length) {
      const option = document.createElement('option');
      option.value = '';
      option.textContent = 'No camera shots';
      playTriggerShot.appendChild(option);
    }
    playTriggerShot.value = actionType === 'playCameraShot'
      ? String(action?.shotId || state.cameraShots?.[0]?.id || '')
      : (state.cameraShots?.[0]?.id || '');
  }
  if (playTriggerLevel) {
    playTriggerLevel.disabled = disabled;
    playTriggerLevel.value = actionType === 'loadLevel' ? String(action.level || '') : '';
  }
  if (playTriggerSpawn) {
    playTriggerSpawn.disabled = disabled;
    playTriggerSpawn.value = actionType === 'loadLevel' && Array.isArray(action.spawn)
      ? action.spawn.join(',')
      : '';
  }
  if (playTriggerEvent) {
    playTriggerEvent.disabled = disabled;
    playTriggerEvent.value = actionType === 'emit' ? String(action.event || '') : '';
  }
}

function writePlayVolumeFromUI() {
  const { object, collider, trigger } = selectedPlayVolume();
  if (!object) return;
  const shape = playColliderShape?.value || '';
  const triggerEnabled = Boolean(playTriggerEnabled?.checked);
  const previousSize = (trigger || collider)?.size || defaultPlayVolumeSize(object);
  const size = playColliderSizeInputs.map((input, index) => {
    const value = Number(input?.value);
    return Number.isFinite(value) && value > 0 ? value : previousSize[index];
  });
  if (!shape) {
    state.colliders = state.colliders.filter((entry) => entry.objectId !== object.id);
    state.triggers = state.triggers.filter((entry) => entry.objectId !== object.id);
    return;
  }
  let actions = trigger?.actions || [];
  const actionType = playTriggerAction?.value || '';
  if (triggerEnabled) {
    if (actionType === 'loadLevel') {
      actions = [{
        type: 'loadLevel',
        level: playTriggerLevel?.value?.trim() || 'main',
        spawn: parseSpawnText(playTriggerSpawn?.value),
      }];
    } else if (actionType === 'playCameraShot') {
      actions = [{ type: 'playCameraShot', shotId: playTriggerShot?.value || state.cameraShots?.[0]?.id || '' }];
    } else if (actionType === 'stopCameraShot') {
      actions = [{ type: 'stopCameraShot' }];
    } else if (actionType === 'emit') {
      actions = [{ type: 'emit', event: playTriggerEvent?.value?.trim() || 'trigger' }];
    } else {
      actions = [];
    }
  }
  setObjectPlayVolume(object.id, {
    shape,
    size,
    trigger: triggerEnabled,
    actions,
    once: trigger?.once === true,
  });
}

function commitPlayVolumeChange() {
  const historyBefore = captureHistorySnapshot();
  writePlayVolumeFromUI();
  pushHistory(historyBefore);
  syncPlayCollisionUI();
  markProjectDirty();
  requestFullRender();
}

function enterPlayView() {
  state.animationPreview = null;
  state.playScriptError = null;
  if (state.view.mode !== 'camera') {
    state.view.mode = 'camera';
    syncToolbar();
    syncLensControls();
  }
}

function restorePlayView(saved) {
  state.view = {
    ...state.view,
    ...saved,
    target: Array.isArray(saved?.target) ? saved.target.slice() : [...state.view.target],
  };
  syncToolbar();
  syncLensControls();
  updateInspector();
  requestFullRender();
}

const playController = createPlayController({
  getState: () => state,
  buildDocument: async () => (await serializeSceneDocument()).doc,
  loadScriptModule: (doc) => loadProjectScriptModule(doc),
  enterView: enterPlayView,
  restoreView: restorePlayView,
  renderNow: () => {
    updatePlayStatus();
    render(1);
  },
  onStateChange: (info) => syncPlayUI(info || playInfoFromState()),
  onControllerStatus: (status) => {
    state.controllerStatus = status;
    syncInputUI?.();
  },
  onScriptError: (message, entry) => {
    state.playScriptError = { entry, message };
    if (badgeEl) badgeEl.textContent = `script error: ${message}`;
    updatePlayStatus();
  },
  onScriptLog: (line, entry) => {
    if (!Array.isArray(state.scriptLogs)) state.scriptLogs = [];
    state.scriptLogs.push({ entry, line });
    if (state.scriptLogs.length > 200) state.scriptLogs.shift();
    console.log(`[script ${entry}] ${line}`);
  },
});

// --- animation timeline ----------------------------------------------------

function nextAnimationId() {
  const used = new Set(state.animations.map((clip) => clip.id));
  let index = state.animations.length + 1;
  while (used.has(`animation${index}`)) index += 1;
  return `animation${index}`;
}

function nextStateMachineId() {
  const used = new Set(state.stateMachines.map((machine) => machine.id));
  let index = state.stateMachines.length + 1;
  while (used.has(`stateMachine${index}`)) index += 1;
  return `stateMachine${index}`;
}

function cameraTimelineMode() {
  return Boolean(cameraSelected());
}

const TIMELINE_OBJECT_PROPERTIES = ['position', 'rotation', 'scale', 'opacity', 'visible'];
const TIMELINE_CAMERA_PROPERTIES = ['position', 'rotation', 'target', 'fov', 'warp', 'orthoHeight'];

function selectedTimelineClip() {
  if (cameraTimelineMode()) return selectedCameraAnimationClip();
  return state.animations.find((clip) => clip.id === state.animationClipId)
    || state.animations[0]
    || null;
}

function authoredCameraTimelineValue(property) {
  const camera = state.camera;
  const pose = M4.decompose(camera.matrix);
  if (property === 'position') return pose.position.slice(0, 3);
  if (property === 'rotation') return pose.rotation.slice(0, 3);
  if (property === 'target') {
    const eye = pose.position;
    return [
      eye[0] + (camera.matrix[8] || 0) * 200,
      eye[1] + (camera.matrix[9] || 0) * 200,
      eye[2] + (camera.matrix[10] || 0) * 200,
    ];
  }
  if (property === 'fov') return Number(camera.fov) || 48;
  if (property === 'warp') return camera.warp == null ? 0.5 : Number(camera.warp);
  if (property === 'orthoHeight') return Number(camera.orthoHeight) || 360;
  return 0;
}

function refreshCameraTimelineInputs() {
  if (!cameraTimelineMode() || !timelinePropertySelect || selectedTimelineKey()) return;
  const property = timelinePropertySelect.value || 'position';
  setTimelineValueInputs(property, authoredCameraTimelineValue(property));
}

function timelineValueFromInputs(property) {
  const values = timelineValueInputs.map((input) => Number(input?.value) || 0);
  if (property === 'opacity') return Math.max(0, Math.min(1, values[0]));
  if (property === 'visible') return values[0] >= 0.5;
  if (property === 'warp') return Math.max(0, Math.min(1, values[0]));
  if (property === 'fov' || property === 'orthoHeight') return values[0];
  return values.slice(0, 3);
}

function setTimelineValueInputs(property, value) {
  if (!timelineValueInputs.length) return;
  if (Array.isArray(value)) {
    timelineValueInputs.forEach((input, index) => {
      if (input) input.value = String(Number(value[index]) || 0);
    });
  } else if (property === 'visible') {
    timelineValueInputs[0].value = value ? '1' : '0';
    if (timelineValueInputs[1]) timelineValueInputs[1].value = '0';
    if (timelineValueInputs[2]) timelineValueInputs[2].value = '0';
  } else {
    timelineValueInputs[0].value = String(Number(value) || 0);
    if (timelineValueInputs[1]) timelineValueInputs[1].value = '0';
    if (timelineValueInputs[2]) timelineValueInputs[2].value = '0';
  }
}

function cloneTimelineValue(value) {
  return Array.isArray(value) ? value.slice() : value;
}

function timelineValueDelta(a, b) {
  if (Array.isArray(a) || Array.isArray(b)) {
    const length = Math.max(a?.length || 0, b?.length || 0);
    let sum = 0;
    for (let index = 0; index < length; index++) {
      sum += Math.abs((Number(a?.[index]) || 0) - (Number(b?.[index]) || 0));
    }
    return sum;
  }
  if (typeof a === 'boolean' || typeof b === 'boolean') return a === b ? 0 : 1;
  return Math.abs((Number(a) || 0) - (Number(b) || 0));
}

/**
 * Pick the non-zero keyframe time at which a clip differs most from its t=0
 * pose. State buttons advance a zero playhead to that representative pose so
 * switching idle/walk/jump — clips that all start neutral — visibly changes
 * the character instead of appearing to do nothing.
 */
function timelineRepresentativeTime(clip) {
  const duration = Math.max(0.05, Number(clip?.duration) || 1);
  const base = sampleClip(clip, 0);
  const candidates = new Set([duration * 0.5]);
  for (const track of clip.tracks || []) {
    for (const key of track.keys || []) {
      const at = Number(key.time) || 0;
      if (at > 1e-4) candidates.add(Math.min(duration - 1e-4, at));
    }
  }
  let best = duration * 0.5;
  let bestScore = -1;
  for (const candidate of [...candidates].sort((a, b) => a - b)) {
    const at = Math.min(duration - 1e-4, Math.max(1e-4, candidate));
    const sample = sampleClip(clip, at);
    let score = 0;
    for (const [objectId, tracks] of sample.objects) {
      const baseTracks = base.objects.get(objectId) || {};
      for (const [property, value] of Object.entries(tracks)) {
        const fallback = property === 'scale' ? [1, 1, 1] : property === 'opacity' ? 1 : property === 'visible' ? true : [0, 0, 0];
        score += timelineValueDelta(value, baseTracks[property] ?? fallback);
      }
    }
    for (const [key, tracks] of sample.parts) {
      const baseTracks = base.parts.get(key) || {};
      for (const [property, value] of Object.entries(tracks)) {
        const fallback = property === 'scale' ? [1, 1, 1] : [0, 0, 0];
        score += timelineValueDelta(value, baseTracks[property] ?? fallback);
      }
    }
    if (score > bestScore + 1e-9) {
      bestScore = score;
      best = at;
    }
  }
  return best;
}

function timelineChannelsFor(property) {
  return property === 'position' || property === 'rotation' || property === 'scale' || property === 'target' ? 3 : 1;
}

function ensureTimelineTrack(clip, targetId, part, property) {
  let track = clip.tracks.find((entry) => entry.target === targetId
    && (entry.part || null) === (part || null) && entry.property === property);
  if (!track) {
    track = { target: targetId, part: part || null, property, keys: [] };
    clip.tracks.push(track);
  }
  return track;
}

function setTimelineKeyValue(clip, targetId, part, property, time, value, easing = null) {
  if (!clip) return null;
  const track = ensureTimelineTrack(clip, targetId, part, property);
  if (part && trackPropertyNeedsPivot(property)) syncPartTrackPivot(track);
  const at = Math.max(0, Number(time) || 0);
  let key = track.keys.find((entry) => Math.abs(entry.time - at) < 1e-5);
  if (key) {
    key.value = cloneTimelineValue(value);
    if (easing) key.easing = easing;
  } else {
    key = { time: at, value: cloneTimelineValue(value), easing: easing || 'linear' };
    track.keys.push(key);
  }
  track.keys.sort((a, b) => a.time - b.time);
  return { track, key };
}

function selectedTimelineKey() {
  const selection = state.timelineKey;
  if (!selection) return null;
  const clip = selectedTimelineClip();
  if (!clip) return null;
  const track = cameraTimelineMode()
    ? clip.tracks.find((entry) => entry.property === selection.property)
    : clip.tracks.find((entry) => entry.target === selection.target
      && (entry.part || null) === (selection.part || null)
      && entry.property === selection.property);
  if (!track) return null;
  const key = track.keys.find((entry) => Math.abs(entry.time - selection.time) < 1e-4);
  if (!key) return null;
  return { clip, track, key, keyIndex: track.keys.indexOf(key) };
}

const TIMELINE_EASING_CHOICES = [
  ...EASING_PRESETS,
  'cubicBezier',
  'steps',
];

function ensureTimelineEasingOptions() {
  if (!timelineEasingSelect || timelineEasingSelect.options.length) return;
  for (const name of TIMELINE_EASING_CHOICES) {
    const option = document.createElement('option');
    option.value = name;
    option.textContent = name === 'cubicBezier' ? 'Custom bezier'
      : name === 'steps' ? 'Custom steps'
        : name.charAt(0).toUpperCase() + name.slice(1);
    timelineEasingSelect.appendChild(option);
  }
}

function drawTimelineEasingPreview(easing) {
  if (!timelineEasingPreview) return;
  const ctx = timelineEasingPreview.getContext('2d');
  const width = timelineEasingPreview.width;
  const height = timelineEasingPreview.height;
  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = '#111317';
  ctx.fillRect(0, 0, width, height);
  const left = 8;
  const right = width - 8;
  const top = 6;
  const bottom = height - 6;
  ctx.strokeStyle = 'rgba(255,255,255,0.07)';
  ctx.lineWidth = 1;
  for (const t of [0, 0.5, 1]) {
    const x = Math.round(left + (right - left) * t) + 0.5;
    ctx.beginPath();
    ctx.moveTo(x, top);
    ctx.lineTo(x, bottom);
    ctx.stroke();
    const y = Math.round(bottom - (bottom - top) * t) + 0.5;
    ctx.beginPath();
    ctx.moveTo(left, y);
    ctx.lineTo(right, y);
    ctx.stroke();
  }
  ctx.strokeStyle = 'rgba(255,255,255,0.16)';
  ctx.beginPath();
  ctx.moveTo(left, bottom);
  ctx.lineTo(right, top);
  ctx.stroke();
  const points = sampleEasingCurve(easing, 48);
  ctx.strokeStyle = '#5b8cff';
  ctx.lineWidth = 2;
  ctx.beginPath();
  points.forEach((point, index) => {
    const x = left + point.x * (right - left);
    const y = bottom - Math.max(-0.15, Math.min(1.15, point.y)) * (bottom - top);
    if (index === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.stroke();
}

function readTimelineEasingControls(baseType = 'cubicBezier') {
  if (baseType === 'steps') {
    return normalizeEasing({
      type: 'steps',
      count: Number(timelineEaseInputs.count?.value) || 4,
      position: timelineEaseInputs.position?.value === 'start' ? 'start' : 'end',
    });
  }
  return normalizeEasing({
    type: 'cubicBezier',
    x1: Number(timelineEaseInputs.x1?.value ?? 0.42),
    y1: Number(timelineEaseInputs.y1?.value ?? 0),
    x2: Number(timelineEaseInputs.x2?.value ?? 0.58),
    y2: Number(timelineEaseInputs.y2?.value ?? 1),
  });
}

function syncTimelineEasingUI(selection) {
  ensureTimelineEasingOptions();
  if (!timelineEasingSelect) return;
  const enabled = Boolean(selection);
  timelineEasingSelect.disabled = !enabled;
  if (!selection) {
    timelineEasingSelect.value = 'linear';
    if (timelineEasingBezier) timelineEasingBezier.hidden = true;
    if (timelineEasingSteps) timelineEasingSteps.hidden = true;
    drawTimelineEasingPreview('linear');
    return;
  }
  const easing = normalizeEasing(selection.key.easing);
  const isObject = easing && typeof easing === 'object';
  const type = easing?.type || null;
  timelineEasingSelect.value = type === 'cubicBezier' ? 'cubicBezier'
    : type === 'steps' ? 'steps'
      : easing;
  if (timelineEasingBezier) timelineEasingBezier.hidden = type !== 'cubicBezier';
  if (timelineEasingSteps) timelineEasingSteps.hidden = type !== 'steps';
  if (type === 'cubicBezier') {
    for (const key of ['x1', 'y1', 'x2', 'y2']) {
      if (timelineEaseInputs[key]) timelineEaseInputs[key].value = String(easing[key]);
    }
  } else if (type === 'steps') {
    if (timelineEaseInputs.count) timelineEaseInputs.count.value = String(easing.count);
    if (timelineEaseInputs.position) timelineEaseInputs.position.value = easing.position;
  } else if (isObject) {
    // no other object forms today
  }
  drawTimelineEasingPreview(easing);
}

function applyTimelineKeyEasing(easing) {
  const selection = selectedTimelineKey();
  if (!selection) return null;
  const historyBefore = captureHistorySnapshot();
  selection.key.easing = normalizeEasing(easing);
  pushHistory(historyBefore);
  markProjectDirty();
  syncTimelineUI();
  if (state.animationPreview) applyTimelinePreview();
  requestFullRender();
  return selection.key.easing;
}

timelineEasingSelect?.addEventListener('change', () => {
  const value = timelineEasingSelect.value;
  if (value === 'cubicBezier') applyTimelineKeyEasing(readTimelineEasingControls('cubicBezier'));
  else if (value === 'steps') applyTimelineKeyEasing(readTimelineEasingControls('steps'));
  else applyTimelineKeyEasing(value);
});
for (const input of Object.values(timelineEaseInputs)) {
  input?.addEventListener('change', () => {
    const value = timelineEasingSelect?.value;
    if (value === 'cubicBezier') applyTimelineKeyEasing(readTimelineEasingControls('cubicBezier'));
    else if (value === 'steps') applyTimelineKeyEasing(readTimelineEasingControls('steps'));
  });
}

function timelineEventLayoutFor(clip) {
  const events = Array.isArray(clip?.events) ? clip.events : [];
  const rows = [];
  const placed = [];
  events.forEach((event, index) => {
    const start = Math.max(0, Number(event.time) || 0);
    const duration = Math.max(0, Number(event.duration) || 0);
    const end = start + duration;
    let row = 0;
    while (row < rows.length && start <= rows[row] + 1e-4) row += 1;
    if (row === rows.length) rows.push(end);
    else rows[row] = Math.max(rows[row], end);
    placed.push({ event, index, row, start, end });
  });
  const instantPairs = [];
  for (const from of placed) {
    for (const to of placed) {
      if (from === to) continue;
      if (Math.abs(from.end - to.start) > 1e-4) continue;
      if (from.row === to.row) continue;
      if (to.start < from.start - 1e-9) continue;
      if (Math.abs(to.start - from.start) <= 1e-9 && to.index <= from.index) continue;
      if (!instantPairs.some((pair) => pair.fromId === from.event.id && pair.toId === to.event.id)) {
        instantPairs.push({
          fromId: from.event.id,
          toId: to.event.id,
          rowFrom: from.row,
          rowTo: to.row,
          time: from.end,
        });
      }
    }
  }
  const rowCount = rows.length;
  return {
    placed,
    instantPairs,
    rowCount,
    laneHeight: clip ? Math.max(32, 12 + Math.max(1, rowCount) * 14) : 0,
  };
}

function selectedTimelineEvent() {
  const clip = selectedTimelineClip();
  const id = state.timelineEventId;
  if (!clip || !id) return null;
  const index = (clip.events || []).findIndex((event) => event.id === id);
  if (index < 0) return null;
  return { clip, event: clip.events[index], index };
}

function timelineEventActionFromUI(type) {
  const target = timelineEventActionTarget?.value?.trim() || '';
  const param = timelineEventActionParam?.value?.trim() || '';
  switch (type) {
    case 'emit':
      return { type, event: target || 'event' };
    case 'playCameraShot':
      return { type, shotId: target || state.cameraShots?.[0]?.id || '' };
    case 'stopCameraShot':
    case 'stopCameraAnimation':
      return { type };
    case 'playCameraAnimation':
      return { type, animationId: target || state.cameraAnimations?.[0]?.id || '' };
    case 'setCamera':
      return { type, cameraId: target || state.activeCameraId || 'camera' };
    case 'loadLevel':
      return { type, level: target || 'main' };
    case 'triggerAnimation':
      return { type, name: param || 'trigger', ...(target ? { objectId: target } : {}) };
    case 'setAnimationParameter': {
      const [name, ...rest] = param.split('=');
      const rawValue = rest.join('=').trim();
      const value = rawValue === 'true' ? true : rawValue === 'false' ? false
        : (rawValue !== '' && Number.isFinite(Number(rawValue)) ? Number(rawValue) : rawValue);
      return {
        type,
        ...(target ? { objectId: target } : {}),
        parameter: (name || 'param').trim(),
        value,
      };
    }
    default:
      return { type: type || 'emit', event: target || 'event' };
  }
}

function timelineEventActionFields(action) {
  const type = action?.type || 'emit';
  let target = '';
  let param = '';
  if (type === 'emit') target = action?.event || '';
  else if (type === 'playCameraShot') target = action?.shotId || '';
  else if (type === 'playCameraAnimation') target = action?.animationId || action?.clipId || '';
  else if (type === 'setCamera') target = action?.cameraId || action?.id || '';
  else if (type === 'loadLevel') target = action?.level || '';
  else if (type === 'triggerAnimation') {
    target = action?.objectId || '';
    param = action?.name || action?.trigger || '';
  } else if (type === 'setAnimationParameter' || type === 'setStateParameter') {
    target = action?.objectId || '';
    param = `${action?.parameter || action?.name || 'param'}=${action?.value ?? ''}`;
  }
  return { type, target, param };
}

function syncTimelineEventUI(clip) {
  const selection = selectedTimelineEvent();
  if (!selection) state.timelineEventId = null;
  if (timelineEventAddButton) timelineEventAddButton.disabled = !clip;
  if (timelineEventDeleteButton) timelineEventDeleteButton.disabled = !selection;
  for (const input of [timelineEventNameInput, timelineEventTimeInput, timelineEventDurationInput,
    timelineEventActionType, timelineEventActionTarget, timelineEventActionParam]) {
    if (input) input.disabled = !selection;
  }
  if (!selection) {
    if (timelineEventNameInput) timelineEventNameInput.value = '';
    if (timelineEventTimeInput) timelineEventTimeInput.value = '';
    if (timelineEventDurationInput) timelineEventDurationInput.value = '';
    if (timelineEventActionTarget) timelineEventActionTarget.value = '';
    if (timelineEventActionParam) timelineEventActionParam.value = '';
    return;
  }
  const { event } = selection;
  const action = timelineEventActionFields(event.action);
  if (timelineEventNameInput) timelineEventNameInput.value = event.name || event.id;
  if (timelineEventTimeInput) timelineEventTimeInput.value = String(Number((Number(event.time) || 0).toFixed(3)));
  if (timelineEventDurationInput) timelineEventDurationInput.value = String(Number((Number(event.duration) || 0).toFixed(3)));
  if (timelineEventActionType) timelineEventActionType.value = action.type;
  if (timelineEventActionTarget) timelineEventActionTarget.value = action.target;
  if (timelineEventActionParam) timelineEventActionParam.value = action.param;
}

function addEditorTimelineEvent(patch = {}) {
  const clip = selectedTimelineClip();
  if (!clip) return null;
  const historyBefore = captureHistorySnapshot();
  if (!Array.isArray(clip.events)) clip.events = [];
  const used = new Set(clip.events.map((event) => event.id));
  let index = clip.events.length + 1;
  while (used.has(`event${index}`)) index += 1;
  const raw = {
    id: `event${index}`,
    name: patch.name || `Event ${index}`,
    time: patch.time ?? state.timelineTime,
    duration: patch.duration ?? 0,
    action: patch.action || { type: 'emit', event: patch.event || 'event' },
  };
  const event = normalizeTimelineEvent(raw, clip.events.length, clip.duration);
  clip.events.push(event);
  clip.events.sort((a, b) => a.time - b.time);
  state.timelineEventId = event.id;
  pushHistory(historyBefore);
  markProjectDirty();
  syncTimelineUI();
  scheduleTimelineGraph();
  return JSON.parse(JSON.stringify(event));
}

function updateEditorTimelineEvent(id, patch = {}, options = {}) {
  const clip = selectedTimelineClip();
  if (!clip || !Array.isArray(clip.events)) return null;
  const index = clip.events.findIndex((event) => event.id === id);
  if (index < 0) return null;
  const current = clip.events[index];
  const historyBefore = options.history === false ? null : captureHistorySnapshot();
  const next = normalizeTimelineEvent({
    ...current,
    ...patch,
    id: current.id,
    action: patch.action !== undefined ? patch.action : current.action,
    endAction: patch.endAction !== undefined ? patch.endAction : current.endAction,
  }, index, clip.duration);
  clip.events[index] = next;
  clip.events.sort((a, b) => a.time - b.time);
  if (historyBefore) pushHistory(historyBefore);
  markProjectDirty();
  syncTimelineUI();
  scheduleTimelineGraph();
  return JSON.parse(JSON.stringify(next));
}

function deleteEditorTimelineEvent(id) {
  const clip = selectedTimelineClip();
  if (!clip || !Array.isArray(clip.events)) return false;
  const index = clip.events.findIndex((event) => event.id === id);
  if (index < 0) return false;
  const historyBefore = captureHistorySnapshot();
  clip.events.splice(index, 1);
  if (state.timelineEventId === id) state.timelineEventId = null;
  pushHistory(historyBefore);
  markProjectDirty();
  syncTimelineUI();
  scheduleTimelineGraph();
  return true;
}

function commitTimelineEventFields() {
  const selection = selectedTimelineEvent();
  if (!selection) return;
  const type = timelineEventActionType?.value || 'emit';
  updateEditorTimelineEvent(selection.event.id, {
    name: timelineEventNameInput?.value?.trim() || selection.event.name || selection.event.id,
    time: Math.max(0, Number(timelineEventTimeInput?.value) || 0),
    duration: Math.max(0, Number(timelineEventDurationInput?.value) || 0),
    action: timelineEventActionFromUI(type),
  });
}

timelineEventAddButton?.addEventListener('click', () => addEditorTimelineEvent());
timelineEventDeleteButton?.addEventListener('click', () => {
  if (state.timelineEventId) deleteEditorTimelineEvent(state.timelineEventId);
});
for (const input of [timelineEventNameInput, timelineEventTimeInput, timelineEventDurationInput,
  timelineEventActionType, timelineEventActionTarget, timelineEventActionParam]) {
  input?.addEventListener('change', commitTimelineEventFields);
}

function ensureTimelineEditable() {
  if (!state.playback?.active) return false;
  if (!state.playback.paused) {
    // Authoring the timeline and running the simulation are separate modes;
    // pause instead of ignoring the click so the state/key preview appears in
    // the world immediately.
    playController.pause();
    return true;
  }
  return false;
}

let timelinePreviewRaf = 0;
let timelinePreviewLast = 0;
let timelineTimeUiLast = 0;

function timelineMachineFor(object) {
  if (!object) return null;
  return state.stateMachines.find((entry) => entry.objectId === object.id) || null;
}

function timelineStateForClip(machine, clipId) {
  if (!machine || !clipId) return null;
  return (machine.states || []).find((entry) => entry.clip === clipId) || null;
}

function timelineTransitionBlend(machine, fromState, toState) {
  const fallback = Math.max(0, Number(machine?.defaultBlend ?? 0.2) || 0);
  if (!machine) return fallback;
  const transition = (machine.transitions || []).find((entry) => (
    entry.from === fromState && entry.to === toState
  ));
  if (!transition) return fallback;
  return Math.max(0, Number(transition.blend ?? fallback) || 0);
}

function syncTimelinePreviewButton() {
  if (!timelinePreviewToggle) return;
  timelinePreviewToggle.textContent = state.timelinePreviewPlaying ? 'Pause' : 'Play';
  timelinePreviewToggle.setAttribute('aria-pressed', String(Boolean(state.timelinePreviewPlaying)));
  timelinePreviewToggle.title = state.timelinePreviewPlaying
    ? 'Pause the animation preview'
    : 'Play the animation preview';
}

function stopTimelinePreviewLoop() {
  if (timelinePreviewRaf) {
    cancelAnimationFrame(timelinePreviewRaf);
    timelinePreviewRaf = 0;
  }
}

function pauseTimelinePreview() {
  state.timelinePreviewPlaying = false;
  state.timelineTransition = null;
  stopTimelinePreviewLoop();
  syncTimelinePreviewButton();
}

function suspendTimelinePreviewForPlay() {
  state.animationPreview = null;
  state.timelineTransition = null;
  pauseTimelinePreview();
}

function startTimelinePreviewLoop() {
  if (timelinePreviewRaf) return;
  if (!state.timelinePreviewPlaying) {
    syncTimelinePreviewButton();
    return;
  }
  // Preview playback is not tied to the animation panel: leaving the Timeline
  // keeps the authored animation running in the normal scene view.
  if (state.playback?.active && !state.playback.paused) return;
  if (!selectedTimelineClip()) return;
  timelinePreviewLast = performance.now();
  const tick = (now) => {
    timelinePreviewRaf = 0;
    if (!state.timelinePreviewPlaying) return;
    if (state.playback?.active && !state.playback.paused) return;
    const dt = Math.min(0.1, Math.max(0, (now - timelinePreviewLast) / 1000));
    timelinePreviewLast = now;
    advanceTimelinePreview(dt);
    if (state.timelinePreviewPlaying) timelinePreviewRaf = requestAnimationFrame(tick);
  };
  timelinePreviewRaf = requestAnimationFrame(tick);
}

function setTimelinePreviewPlaying(playing, options = {}) {
  if (playing) {
    ensureTimelineEditable();
    const clip = selectedTimelineClip();
    if (clip) {
      const duration = Math.max(0.05, Number(clip.duration) || 1);
      const object = selectedObject();
      const machine = timelineMachineFor(object);
      const mapping = machine && state.timelineStateName
        ? (machine.states || []).find((entry) => entry.name === state.timelineStateName)
        : null;
      const loop = mapping ? mapping.loop !== false : clip.loop !== false;
      // Replaying a finished one-shot state (like Jump) restarts it from 0
      // instead of appearing frozen at the final frame.
      if (!loop && state.timelineTime >= duration - 1e-4) {
        state.timelineTime = 0;
        state.timelineTransition = null;
      }
    }
    state.timelinePreviewPlaying = true;
    syncTimelinePreviewButton();
    if (options.apply !== false) applyTimelinePreview();
    startTimelinePreviewLoop();
  } else {
    pauseTimelinePreview();
  }
  return state.timelinePreviewPlaying;
}

/**
 * Advance the timeline preview by a deterministic dt (seconds). Used by the
 * rAF loop and by tests; blends across an active state transition and wraps or
 * holds the clip according to loop settings.
 */
function advanceTimelinePreview(dt) {
  const clip = selectedTimelineClip();
  if (!clip) return null;
  const step = Math.max(0, Number(dt) || 0);
  const duration = Math.max(0.05, Number(clip.duration) || 1);
  if (state.timelineTransition) {
    const transition = state.timelineTransition;
    transition.elapsed = Math.min(transition.duration, transition.elapsed + step);
    transition.fromTime += step;
    if (transition.elapsed >= transition.duration - 1e-9) state.timelineTransition = null;
  }
  const previewObjectId = state.animationPreview?.objectId;
  const object = (previewObjectId && state.objects.find((entry) => entry.id === previewObjectId))
    || selectedObject();
  const machine = timelineMachineFor(object);
  const mapping = machine && state.timelineStateName
    ? (machine.states || []).find((entry) => entry.name === state.timelineStateName)
    : null;
  const speed = Number(mapping?.speed) || 1;
  const loop = mapping ? mapping.loop !== false : clip.loop !== false;
  let next = state.timelineTime + step * speed;
  if (next >= duration) {
    if (loop) next = next % duration;
    else {
      next = duration;
      state.timelinePreviewPlaying = false;
      stopTimelinePreviewLoop();
      syncTimelinePreviewButton();
    }
  }
  state.timelineTime = Math.max(0, Math.min(duration, next));
  // Keep the numeric scrubber/time label in sync without mutating visible DOM
  // inputs every 60 Hz frame; the animation time itself stays exact.
  if (state.workbenchPanel === 'timeline') {
    const now = performance.now();
    if (now - timelineTimeUiLast >= 32) {
      timelineTimeUiLast = now;
      updateTimelineTimeInputs();
    }
  }
  applyTimelinePreview();
  return timelineStateSnapshot();
}

function timelineEditingActive() {
  return (!state.playback?.active || state.playback.paused === true)
    && state.workbenchPanel === 'timeline'
    && Boolean(selectedTimelineClip())
    && Boolean(state.animationPreview);
}

function cameraTimelineKeyEditing() {
  return cameraTimelineMode()
    && timelineEditingActive()
    && state.cameraAnimationPreviewActive === true
    && Boolean(state.cameraAnimationPreview)
    && Boolean(selectedCameraAnimationClip());
}

function writeCameraTimelineKeyPose(patch = {}) {
  const clip = selectedCameraAnimationClip();
  if (!clip) return false;
  const time = Math.max(0, Number(state.timelineTime) || 0);
  let changed = false;
  const write = (property, value) => {
    if (value === undefined || value === null) return;
    setCameraAnimationKeyValue(clip, property, time, value, 'linear');
    state.timelineKey = {
      target: clip.cameraId || state.camera.id || 'camera',
      part: null,
      property,
      time,
    };
    changed = true;
  };
  if (Array.isArray(patch.position)) write('position', patch.position);
  if (Array.isArray(patch.rotation)) write('rotation', patch.rotation);
  if (patch.fov != null) write('fov', Number(patch.fov));
  if (patch.warp != null) write('warp', Math.max(0, Math.min(1, Number(patch.warp))));
  if (patch.orthoHeight != null) write('orthoHeight', Number(patch.orthoHeight));
  return changed;
}

function ensureTimelinePreviewEntry(object) {
  if (!state.animationPreview) return null;
  if (!(state.animationPreview.entries instanceof Map)) {
    const legacy = state.animationPreview;
    state.animationPreview = {
      ...legacy,
      entries: new Map(legacy.objectId ? [[legacy.objectId, legacy]] : []),
    };
  }
  let entry = state.animationPreview.entries.get(object.id);
  if (!entry) {
    entry = {
      objectId: object.id,
      matrix: object.matrix.slice(),
      parts: null,
      opacity: object.opacity ?? 1,
      visible: object.visible !== false,
      tracks: null,
      animated: false,
    };
    state.animationPreview.entries.set(object.id, entry);
  }
  return entry;
}

function setTimelinePreviewMatrix(objectId, matrix) {
  const preview = state.animationPreview;
  if (!preview) return;
  const entries = preview.entries instanceof Map ? preview.entries : null;
  const entry = entries?.get(objectId);
  if (entry) entry.matrix = matrix.slice();
  if (preview.objectId === objectId) preview.matrix = matrix.slice();
}

function timelineKeyValueFromPose(object, property, poseMatrix) {
  const authored = decompose(object.matrix);
  const pose = decompose(poseMatrix);
  if (property === 'position') {
    return [
      pose.position[0] - authored.position[0],
      pose.position[1] - authored.position[1],
      pose.position[2] - authored.position[2],
    ];
  }
  if (property === 'rotation') {
    return [
      pose.rotation[0] - authored.rotation[0],
      pose.rotation[1] - authored.rotation[1],
      pose.rotation[2] - authored.rotation[2],
    ];
  }
  const factor = (value, base) => (Math.abs(base) < 1e-6 ? 1 : value / base);
  return [
    factor(pose.scale[0], authored.scale[0]),
    factor(pose.scale[1], authored.scale[1]),
    factor(pose.scale[2], authored.scale[2]),
  ];
}

function applyModalKeyframes(modal) {
  const clip = selectedTimelineClip();
  if (!clip) return false;
  const property = modal.action === 'grab'
    ? 'position'
    : (modal.action === 'rotate' ? 'rotation' : 'scale');
  let changed = false;
  for (const id of modal.objectIds || []) {
    const object = state.objects.find((entry) => entry.id === id);
    if (!object) continue;
    const entry = previewEntry(object);
    const pose = entry?.matrix || object.matrix;
    let value;
    if (property === 'rotation' && modal.kind === 'object' && Number.isFinite(modal.rotationAngle)) {
      const track = clip.tracks.find((candidate) => candidate.target === id
        && !candidate.part && candidate.property === 'rotation');
      const sampled = track ? sampleTrack(track, state.timelineTime) : null;
      const startKey = Array.isArray(sampled)
        ? sampled.slice(0, 3).map((entryValue) => Number(entryValue) || 0)
        : timelineKeyValueFromPose(object, 'rotation', modal.startMatrices?.[id] || object.matrix);
      const axis = modal.axis ? axisVector(modal.axis) : cameraBasis(state.lastCamera).forward;
      const baseEuler = decompose(object.matrix).rotation;
      const startEuler = decompose(modal.startMatrices?.[id] || object.matrix).rotation;
      const verticalAxis = Math.abs(axis[0]) < 1e-5 && Math.abs(axis[1]) < 1e-5;
      const planarObject = Math.abs(baseEuler[0]) < 1e-5 && Math.abs(baseEuler[1]) < 1e-5
        && Math.abs(startEuler[0]) < 1e-5 && Math.abs(startEuler[1]) < 1e-5
        && Math.abs(startKey[0]) < 1e-5 && Math.abs(startKey[1]) < 1e-5;
      if (verticalAxis && planarObject) {
        const sign = axis[2] < 0 ? -1 : 1;
        value = [0, 0, startKey[2] + sign * modal.rotationAngle];
      } else {
        value = timelineKeyValueFromPose(object, 'rotation', pose);
      }
    } else {
      value = timelineKeyValueFromPose(object, property, pose);
    }
    setTimelineKeyValue(clip, object.id, null, property, state.timelineTime, value);
    changed = true;
  }
  return changed;
}

function syncTimelineForSelection() {
  if (state.workbenchPanel !== 'timeline') return;
  state.timelineTransition = null;
  if (cameraTimelineMode()) {
    const clip = selectedCameraAnimationClip();
    if (clip) {
      state.cameraClipId = clip.id;
      state.timelineTime = Math.max(0, Math.min(cameraAnimationDuration(clip), Number(state.cameraAnimTime) || 0));
    } else {
      state.timelineTime = 0;
    }
    state.timelineKey = null;
    state.timelineStateName = null;
    if (state.cameraAnimationPlaying) stopCameraAnimationPlayback();
  }
  syncTimelineUI();
  applyTimelinePreview();
  if (state.timelinePreviewPlaying) startTimelinePreviewLoop();
}

function timelineStateNameFor(machine, clip) {
  if (!machine) return null;
  if (state.timelineStateName && (machine.states || []).some((entry) => entry.name === state.timelineStateName)) {
    return state.timelineStateName;
  }
  const match = (machine.states || []).find((entry) => entry.clip && entry.clip === clip?.id);
  return match?.name || null;
}

function syncTimelineStateSwitch() {
  if (!timelineStateSwitch) return;
  if (cameraTimelineMode()) {
    timelineStateSwitch.replaceChildren();
    timelineStateSwitch.hidden = true;
    return;
  }
  const object = selectedObject();
  const machine = object ? state.stateMachines.find((entry) => entry.objectId === object.id) || null : null;
  timelineStateSwitch.replaceChildren();
  if (!machine || !(machine.states || []).length) {
    timelineStateSwitch.hidden = true;
    return;
  }
  timelineStateSwitch.hidden = false;
  const activeName = timelineStateNameFor(machine, selectedTimelineClip());
  for (const stateEntry of machine.states) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'timeline-state-btn';
    button.textContent = stateEntry.name;
    button.title = `Preview state ${stateEntry.name}`;
    button.setAttribute('aria-pressed', String(activeName === stateEntry.name));
    button.addEventListener('click', () => previewTimelineState(stateEntry.name));
    timelineStateSwitch.appendChild(button);
  }
}

function syncPartSelectionForTrack(track) {
  if (!track) return;
  const object = state.objects.find((entry) => entry.id === track.target);
  if (!object) return;
  const previous = partSelectionEntries();
  let next = previous;
  if (track.part && vectorPartsFor(object)?.nodes.has(track.part)) {
    next = [{ objectId: object.id, part: track.part }];
  } else if (previous.some((entry) => entry.objectId === object.id)) {
    next = previous.filter((entry) => entry.objectId !== object.id);
  }
  if (JSON.stringify(previous) === JSON.stringify(next)) return;
  setPartSelection(next, { syncObjects: false });
  syncOutlinerPartSelection();
  updateInspector();
}

function syncTimelineTracks(clip) {
  if (!timelineTracksEl) return;
  const selection = selectedTimelineKey();
  timelineTracksEl.replaceChildren();
  if (!clip) {
    const empty = document.createElement('div');
    empty.className = 'timeline-empty-text';
    empty.textContent = 'No clip selected';
    timelineTracksEl.appendChild(empty);
    return;
  }
  const eventLane = timelineEventLayoutFor(clip);
  const eventGutter = document.createElement('div');
  eventGutter.className = 'timeline-event-gutter';
  eventGutter.style.height = `${eventLane.laneHeight}px`;
  eventGutter.textContent = `Events${(clip.events || []).length ? ` · ${clip.events.length}` : ''}`;
  timelineTracksEl.appendChild(eventGutter);
  if (!clip.tracks.length) {
    const empty = document.createElement('div');
    empty.className = 'timeline-empty-text';
    empty.textContent = 'No keys';
    timelineTracksEl.appendChild(empty);
    return;
  }
  if (cameraTimelineMode()) {
    const camera = cameraRecordById(clip.cameraId) || state.camera;
    for (const track of clip.tracks) {
      const row = document.createElement('div');
      row.className = 'timeline-track';
      row.classList.toggle('selected', Boolean(selection && selection.track === track));
      row.dataset.property = track.property || 'position';
      const target = document.createElement('span');
      target.className = 'target';
      target.textContent = camera?.name || clip.cameraId || 'Camera';
      target.title = `${clip.cameraId || 'camera'} · ${track.property}`;
      const meta = document.createElement('span');
      meta.className = 'meta';
      const property = document.createElement('span');
      property.textContent = track.property;
      const keys = document.createElement('span');
      keys.className = 'keys';
      keys.textContent = `${track.keys.length} key${track.keys.length === 1 ? '' : 's'}`;
      meta.append(property, keys);
      row.append(target, meta);
      row.addEventListener('click', () => {
        ensureTimelineEditable();
        if (timelinePropertySelect) timelinePropertySelect.value = track.property;
        const nearest = track.keys.reduce((best, key) => (
          !best || Math.abs(key.time - state.timelineTime) < Math.abs(best.time - state.timelineTime)
            ? key : best
        ), null);
        if (!nearest) return;
        state.timelineKey = {
          target: clip.cameraId || 'camera',
          part: null,
          property: track.property,
          time: nearest.time,
        };
        state.timelineTime = nearest.time;
        state.cameraAnimTime = nearest.time;
        state.timelineStateName = null;
        setTimelineValueInputs(track.property, nearest.value);
        if (timelineScrub) timelineScrub.value = String(nearest.time);
        if (timelineTimeEl) timelineTimeEl.textContent = `${nearest.time.toFixed(2)} s`;
        syncTimelineTracks(clip);
        applyTimelinePreview();
        scheduleTimelineGraph();
      });
      timelineTracksEl.appendChild(row);
    }
    return;
  }
  for (const track of clip.tracks) {
    const row = document.createElement('div');
    row.className = 'timeline-track';
    row.classList.toggle('selected', Boolean(selection && selection.track === track));
    row.dataset.target = track.target || '';
    row.dataset.part = track.part || '';
    row.dataset.property = track.property || 'position';
    const target = document.createElement('span');
    target.className = 'target';
    const object = state.objects.find((entry) => entry.id === track.target);
    const objectName = object?.name || track.target;
    target.textContent = track.part ? `${objectName} · ${track.part}` : objectName;
    target.title = track.part ? `${track.target} · ${track.part}` : String(track.target || '');
    const meta = document.createElement('span');
    meta.className = 'meta';
    const property = document.createElement('span');
    property.textContent = track.property;
    const keys = document.createElement('span');
    keys.className = 'keys';
    keys.textContent = `${track.keys.length} key${track.keys.length === 1 ? '' : 's'}`;
    meta.append(property, keys);
    row.append(target, meta);
    row.addEventListener('click', () => {
      ensureTimelineEditable();
      if (timelinePartSelect) timelinePartSelect.value = track.part || '';
      if (timelinePropertySelect) timelinePropertySelect.value = track.property;
      const nearest = track.keys.reduce((best, key) => (
        !best || Math.abs(key.time - state.timelineTime) < Math.abs(best.time - state.timelineTime)
          ? key : best
      ), null);
      if (nearest) {
        state.timelineKey = {
          target: track.target,
          part: track.part || null,
          property: track.property,
          time: nearest.time,
        };
        syncPartSelectionForTrack(track);
        state.timelineTime = nearest.time;
        state.timelineStateName = null;
        setTimelineValueInputs(track.property, nearest.value);
        if (timelineScrub) timelineScrub.value = String(nearest.time);
        if (timelineTimeEl) timelineTimeEl.textContent = `${nearest.time.toFixed(2)} s`;
        syncTimelineTracks(clip);
        applyTimelinePreview();
        scheduleTimelineGraph();
      }
    });
    timelineTracksEl.appendChild(row);
  }
}

function addTimelineState(machine, object) {
  const used = new Set((machine?.states || []).map((state) => state.name));
  let index = used.size + 1;
  while (used.has(`state${index}`)) index += 1;
  const name = `state${index}`;
  if (!machine) {
    machine = {
      id: nextStateMachineId(),
      name: `${object.name || object.id} states`,
      objectId: object.id,
      defaultState: name,
      defaultBlend: 0.2,
      parameters: [
        { name: 'speed', type: 'number', default: 0 },
        { name: 'grounded', type: 'bool', default: false },
      ],
      states: [],
      transitions: [],
    };
    state.stateMachines.push(machine);
  }
  machine.states.push({ name, clip: state.animations[0]?.id || null, speed: 1, loop: true });
  if (!machine.defaultState) machine.defaultState = name;
  return machine;
}

function syncTimelineStateMachines() {
  if (!timelineStatesEl) return;
  timelineStatesEl.replaceChildren();
  if (cameraTimelineMode()) {
    timelineStatesEl.hidden = true;
    return;
  }
  timelineStatesEl.hidden = false;
  const object = selectedObject();
  if (!object) {
    const placeholder = document.createElement('div');
    placeholder.className = 'timeline-empty-text';
    placeholder.textContent = 'Select an object to edit its states';
    timelineStatesEl.appendChild(placeholder);
    return;
  }
  const leftCol = document.createElement('div');
  leftCol.className = 'timeline-states-col';
  const rightCol = document.createElement('div');
  rightCol.className = 'timeline-states-col';
  timelineStatesEl.append(leftCol, rightCol);
  let machine = state.stateMachines.find((entry) => entry.objectId === object.id) || null;
  const activeName = timelineStateNameFor(machine, selectedTimelineClip());
  const header = document.createElement('div');
  header.className = 'timeline-state-row';
  const label = document.createElement('span');
  label.className = 'state-name';
  label.textContent = 'Default';
  const defaultSelect = document.createElement('select');
  defaultSelect.title = 'Default state';
  if (!machine) {
    const option = document.createElement('option');
    option.value = '';
    option.textContent = 'No state machine';
    defaultSelect.appendChild(option);
  } else {
    for (const stateEntry of machine.states) {
      const option = document.createElement('option');
      option.value = stateEntry.name;
      option.textContent = stateEntry.name;
      defaultSelect.appendChild(option);
    }
    defaultSelect.value = machine.defaultState || machine.states[0]?.name || '';
  }
  defaultSelect.disabled = !machine;
  defaultSelect.addEventListener('change', () => {
    if (!machine) return;
    const historyBefore = captureHistorySnapshot();
    machine.defaultState = defaultSelect.value;
    pushHistory(historyBefore);
    markProjectDirty();
    previewTimelineState(defaultSelect.value);
  });
  const blendLabel = document.createElement('label');
  blendLabel.className = 'timeline-inline';
  blendLabel.title = 'Default transition blend in seconds';
  const blendSpan = document.createElement('span');
  blendSpan.textContent = 'Blend';
  const blendInput = document.createElement('input');
  blendInput.type = 'number';
  blendInput.min = '0';
  blendInput.max = '5';
  blendInput.step = '0.05';
  blendInput.className = 'blend-default';
  blendInput.value = String(Number((machine?.defaultBlend ?? 0.2).toFixed(3)));
  blendInput.disabled = !machine;
  blendInput.title = 'Default transition blend in seconds';
  blendInput.addEventListener('click', (event) => event.stopPropagation());
  blendInput.addEventListener('change', () => {
    if (!machine) return;
    const next = Math.max(0, Math.min(10, Number(blendInput.value) || 0));
    if (Math.abs(next - Number(machine.defaultBlend ?? 0.2)) < 1e-6) return;
    const historyBefore = captureHistorySnapshot();
    machine.defaultBlend = next;
    pushHistory(historyBefore);
    markProjectDirty();
    syncTimelineStateMachines();
  });
  blendLabel.append(blendSpan, blendInput);
  const addButton = document.createElement('button');
  addButton.type = 'button';
  addButton.textContent = 'Add state';
  addButton.addEventListener('click', () => {
    const historyBefore = captureHistorySnapshot();
    machine = addTimelineState(machine, object);
    pushHistory(historyBefore);
    markProjectDirty();
    syncTimelineUI();
  });
  header.append(label, defaultSelect, addButton);
  leftCol.appendChild(header);
  if (!machine) return;
  for (const timelineState of machine.states) {
    const row = document.createElement('div');
    row.className = 'timeline-state-row';
    row.classList.toggle('active', activeName === timelineState.name);
    const name = document.createElement('span');
    name.className = 'state-name';
    name.textContent = timelineState.name;
    name.title = `Preview state ${timelineState.name}`;
    name.addEventListener('click', () => previewTimelineState(timelineState.name));
    const clipSelect = document.createElement('select');
    const none = document.createElement('option');
    none.value = '';
    none.textContent = 'No clip';
    clipSelect.appendChild(none);
    for (const clip of state.animations) {
      const option = document.createElement('option');
      option.value = clip.id;
      option.textContent = clip.name;
      clipSelect.appendChild(option);
    }
    clipSelect.value = timelineState.clip || '';
    clipSelect.addEventListener('change', () => {
      const historyBefore = captureHistorySnapshot();
      timelineState.clip = clipSelect.value || null;
      pushHistory(historyBefore);
      markProjectDirty();
      previewTimelineState(timelineState.name);
    });
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.textContent = '×';
    remove.title = `Remove ${timelineState.name}`;
    remove.addEventListener('click', () => {
      const historyBefore = captureHistorySnapshot();
      machine.states = machine.states.filter((entry) => entry !== timelineState);
      if (machine.defaultState === timelineState.name) {
        machine.defaultState = machine.states[0]?.name || '';
      }
      if (state.timelineStateName === timelineState.name) state.timelineStateName = null;
      for (const transition of machine.transitions || []) {
        if (transition.from === timelineState.name) transition.from = machine.states[0]?.name || transition.from;
        if (transition.to === timelineState.name) transition.to = machine.states[0]?.name || transition.to;
      }
      pushHistory(historyBefore);
      markProjectDirty();
      syncTimelineUI();
    });
    row.append(name, clipSelect, remove);
    row.addEventListener('click', (event) => {
      if (event.target === clipSelect || event.target === remove || event.target === name) return;
      previewTimelineState(timelineState.name);
    });
    leftCol.appendChild(row);
  }
  if (machine) {
    const section = document.createElement('div');
    section.className = 'timeline-state-row';
    const sectionLabel = document.createElement('span');
    sectionLabel.className = 'state-name';
    sectionLabel.textContent = 'Transitions';
    sectionLabel.style.cursor = 'default';
    sectionLabel.title = 'Blend duration between two states; 0 snaps';
    section.append(sectionLabel, blendLabel);
    rightCol.appendChild(section);
  }
  if (machine.transitions?.length) {
    for (const transition of machine.transitions) {
      const row = document.createElement('div');
      row.className = 'timeline-state-row timeline-transition-row';
      const pair = document.createElement('span');
      pair.className = 'pair';
      const from = document.createElement('b');
      from.textContent = transition.from;
      const to = document.createElement('b');
      to.textContent = transition.to;
      pair.append(from, ' → ', to);
      const conditions = Array.isArray(transition.conditions) ? transition.conditions : [];
      pair.title = conditions.length
        ? conditions.map((condition) => `${condition.parameter} ${condition.op} ${String(condition.value)}`).join(' & ')
        : 'Automatic transition (no conditions)';
      const blend = document.createElement('input');
      blend.type = 'number';
      blend.min = '0';
      blend.max = '10';
      blend.step = '0.05';
      blend.value = String(Number((transition.blend ?? machine.defaultBlend ?? 0.2).toFixed(3)));
      blend.title = `Blend time from ${transition.from} to ${transition.to} in seconds`;
      const unit = document.createElement('span');
      unit.className = 'blend-unit';
      unit.textContent = 's';
      blend.addEventListener('click', (event) => event.stopPropagation());
      blend.addEventListener('change', () => {
        const next = Math.max(0, Math.min(10, Number(blend.value) || 0));
        const historyBefore = captureHistorySnapshot();
        transition.blend = next;
        pushHistory(historyBefore);
        markProjectDirty();
        if (state.timelineTransition
          && state.timelineTransition.fromState === transition.from
          && state.timelineTransition.toState === transition.to) {
          state.timelineTransition.duration = next;
        }
        requestFullRender();
      });
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.textContent = '×';
      remove.title = `Remove transition ${transition.from} → ${transition.to}`;
      remove.addEventListener('click', (event) => {
        event.stopPropagation();
        const historyBefore = captureHistorySnapshot();
        machine.transitions = machine.transitions.filter((entry) => entry !== transition);
        pushHistory(historyBefore);
        markProjectDirty();
        syncTimelineStateMachines();
      });
      row.append(pair, blend, unit, remove);
      rightCol.appendChild(row);
    }
  } else {
    const none = document.createElement('div');
    none.className = 'timeline-empty-text';
    none.textContent = 'No transitions yet';
    rightCol.appendChild(none);
  }
}

function updateTimelineTimeInputs() {
  const clip = selectedTimelineClip();
  const duration = Math.max(0.01, Number(clip?.duration) || 1);
  state.timelineTime = Math.max(0, Math.min(duration, Number(state.timelineTime) || 0));
  if (timelineScrub) timelineScrub.value = String(state.timelineTime);
  if (timelineTimeEl) timelineTimeEl.textContent = `${state.timelineTime.toFixed(2)} s`;
}

function timelineStateSnapshot() {
  const clip = selectedTimelineClip();
  const object = selectedObject();
  const machine = object ? state.stateMachines.find((entry) => entry.objectId === object.id) || null : null;
  const transition = state.timelineTransition;
  const transitionWeight = transition && transition.duration > 1e-6
    ? Math.max(0, Math.min(1, transition.elapsed / transition.duration))
    : 0;
  return {
    clipId: clip?.id || null,
    cameraMode: cameraTimelineMode(),
    cameraClipId: cameraTimelineMode() ? clip?.id || null : null,
    cameraTime: state.cameraAnimTime,
    cameraPreview: state.cameraAnimationPreview
      ? { matrix: state.cameraAnimationPreview.matrix.slice(), fov: state.cameraAnimationPreview.fov }
      : null,
    time: state.timelineTime,
    previewState: state.timelineStateName,
    playing: Boolean(state.timelinePreviewPlaying),
    transition: transition ? {
      fromClipId: transition.fromClipId,
      toClipId: transition.toClipId,
      fromState: transition.fromState || null,
      toState: transition.toState || null,
      elapsed: transition.elapsed,
      duration: transition.duration,
      weight: transitionWeight,
    } : null,
    selection: state.timelineKey ? { ...state.timelineKey } : null,
    preview: state.animationPreview ? {
      objectId: state.animationPreview.objectId,
      clipId: state.animationPreview.clipId,
      time: state.animationPreview.time,
      opacity: state.animationPreview.opacity,
      blend: state.animationPreview.blend || null,
      parts: Object.keys(state.animationPreview.parts || {}).length,
      entries: state.animationPreview.entries instanceof Map
        ? state.animationPreview.entries.size
        : (state.animationPreview.objectId ? 1 : 0),
    } : null,
    objectId: object?.id || null,
    machine: machine ? JSON.parse(JSON.stringify(machine)) : null,
  };
}

function previewTimelineState(name, { time = null } = {}) {
  ensureTimelineEditable();
  const object = selectedObject();
  const machine = object ? state.stateMachines.find((entry) => entry.objectId === object.id) || null : null;
  const stateEntry = machine?.states?.find((entry) => entry.name === name);
  if (!stateEntry) return timelineStateSnapshot();
  const previousStateName = state.timelineStateName
    || timelineStateForClip(machine, state.animationClipId)?.name
    || null;
  const previousClip = selectedTimelineClip();
  const previousTime = state.timelineTime;
  const hadPreview = Boolean(state.animationPreview);
  const animate = state.timelinePreviewPlaying && time == null;
  state.timelineStateName = stateEntry.name;
  if (stateEntry.clip && state.animations.some((clip) => clip.id === stateEntry.clip)) {
    state.animationClipId = stateEntry.clip;
    const clip = selectedTimelineClip();
    const duration = Math.max(0.05, Number(clip?.duration) || 1);
    state.timelineKey = null;
    if (animate) {
      const fromClip = previousStateName && machine
        ? state.animations.find((entry) => entry.id === (
          (machine.states || []).find((candidate) => candidate.name === previousStateName)?.clip
        ))
        : previousClip;
      const sameState = previousStateName === stateEntry.name && previousClip?.id === clip.id;
      const blend = !sameState && hadPreview && fromClip && fromClip.id !== clip.id
        ? timelineTransitionBlend(machine, previousStateName, stateEntry.name)
        : 0;
      const transitionDef = (machine?.transitions || []).find((entry) => (
        entry.from === previousStateName && entry.to === stateEntry.name
      ));
      state.timelineTransition = blend > 1e-4 ? {
        fromClipId: fromClip.id,
        fromTime: previousTime,
        elapsed: 0,
        duration: blend,
        easing: normalizeEasing(transitionDef?.easing ?? machine?.defaultBlendEasing ?? 'linear'),
        toClipId: clip.id,
        fromState: previousStateName,
        toState: stateEntry.name,
      } : null;
      state.timelineTime = 0;
      syncTimelineUI();
      applyTimelinePreview();
      startTimelinePreviewLoop();
    } else {
      state.timelineTransition = null;
      // Explicit previews jump to the clip's most expressive keyframe so
      // idle/walk/jump — which often share a neutral t=0 pose — visibly differ.
      const at = time == null
        ? timelineRepresentativeTime(clip)
        : Math.max(0, Math.min(duration, Number(time) || 0));
      state.timelineTime = at;
      syncTimelineUI();
      applyTimelinePreview();
      requestFullRender();
    }
  } else {
    state.timelineTransition = null;
    syncTimelineUI();
    clearTimelinePreview();
  }
  return timelineStateSnapshot();
}

function syncTimelineUI() {
  const cameraMode = cameraTimelineMode();
  const clip = selectedTimelineClip();
  if (cameraMode) {
    if (clip) state.cameraClipId = clip.id;
  } else if (clip && !state.animationClipId) {
    state.animationClipId = clip.id;
  }
  if (timelineClipSelect) {
    timelineClipSelect.replaceChildren();
    const cameraId = state.camera?.id || state.activeCameraId;
    const clips = cameraMode
      ? (state.cameraAnimations || []).filter((entry) => !cameraId || !entry.cameraId || entry.cameraId === cameraId)
      : state.animations;
    if (!clips.length) {
      const option = document.createElement('option');
      option.value = '';
      option.textContent = cameraMode ? 'No camera clips' : 'No clips';
      timelineClipSelect.appendChild(option);
    } else {
      for (const entry of clips) {
        const option = document.createElement('option');
        option.value = entry.id;
        option.textContent = cameraMode && entry.cameraId
          ? `${entry.name || entry.id} · ${cameraRecordById(entry.cameraId)?.name || entry.cameraId}`
          : (entry.name || entry.id);
        timelineClipSelect.appendChild(option);
      }
      timelineClipSelect.value = clip?.id || '';
    }
  }
  if (timelinePartSelect) {
    const object = selectedObject();
    const previous = timelinePartSelect.value;
    timelinePartSelect.replaceChildren();
    if (cameraMode) {
      const option = document.createElement('option');
      option.value = '';
      option.textContent = 'Camera';
      timelinePartSelect.appendChild(option);
      timelinePartSelect.value = '';
      timelinePartSelect.disabled = true;
    } else {
      const objectOption = document.createElement('option');
      objectOption.value = '';
      objectOption.textContent = 'Object';
      timelinePartSelect.appendChild(objectOption);
      if (object) {
        const scene = object.renderScene || object.scene;
        const parts = scene ? collectParts(scene) : [];
        for (const part of parts) {
          const option = document.createElement('option');
          option.value = part.key;
          option.textContent = part.key;
          timelinePartSelect.appendChild(option);
        }
      }
      const selectedPart = object ? selectedPartKey(object) : null;
      if (selectedPart && [...timelinePartSelect.options].some((option) => option.value === selectedPart)) {
        timelinePartSelect.value = selectedPart;
      } else {
        timelinePartSelect.value = [...timelinePartSelect.options].some((option) => option.value === previous)
          ? previous : '';
      }
      timelinePartSelect.disabled = !object;
    }
  }
  if (timelinePropertySelect) {
    const properties = cameraMode ? TIMELINE_CAMERA_PROPERTIES : TIMELINE_OBJECT_PROPERTIES;
    const previous = timelinePropertySelect.value || 'position';
    const existing = [...timelinePropertySelect.options].map((option) => option.value);
    if (existing.join('|') !== properties.join('|')) {
      timelinePropertySelect.replaceChildren();
      for (const property of properties) {
        const option = document.createElement('option');
        option.value = property;
        option.textContent = property.charAt(0).toUpperCase() + property.slice(1);
        timelinePropertySelect.appendChild(option);
      }
    }
    timelinePropertySelect.value = properties.includes(previous) ? previous : 'position';
    timelinePropertySelect.disabled = cameraMode ? false : !clip;
  }
  const duration = Math.max(0.01, Number(clip?.duration) || 1);
  if (timelineDurationInput) {
    timelineDurationInput.value = String(Number(duration.toFixed(3)));
    timelineDurationInput.disabled = !clip;
  }
  if (timelineLoopInput) {
    timelineLoopInput.checked = clip ? clip.loop !== false : true;
    timelineLoopInput.disabled = !clip;
  }
  state.timelineTime = Math.max(0, Math.min(duration, Number(state.timelineTime) || 0));
  if (timelineScrub) {
    timelineScrub.max = String(duration);
    timelineScrub.step = String(Math.max(0.001, duration / 200));
    timelineScrub.value = String(state.timelineTime);
    timelineScrub.disabled = !clip;
  }
  if (timelineTimeEl) timelineTimeEl.textContent = `${state.timelineTime.toFixed(2)} s`;
  const selection = selectedTimelineKey();
  if (!selection) state.timelineKey = null;
  if (selection) {
    if (timelinePartSelect && !cameraMode) timelinePartSelect.value = selection.track.part || '';
    if (timelinePropertySelect) timelinePropertySelect.value = selection.track.property;
    setTimelineValueInputs(selection.track.property, selection.key.value);
  } else if (cameraMode && timelinePropertySelect) {
    setTimelineValueInputs(timelinePropertySelect.value || 'position',
      authoredCameraTimelineValue(timelinePropertySelect.value || 'position'));
  }
  syncTimelineEasingUI(selection);
  if (state.timelineStateName) {
    const machine = selectedObject()
      ? state.stateMachines.find((entry) => entry.objectId === selectedObject().id) || null
      : null;
    const active = machine?.states?.find((entry) => entry.name === state.timelineStateName);
    if (!active || (clip && active.clip !== clip.id)) state.timelineStateName = null;
  }
  if (timelineDeleteKeyButton) timelineDeleteKeyButton.disabled = !selection;
  syncTimelineEventUI(clip);
  syncTimelinePreviewButton();
  syncTimelineTracks(clip);
  syncTimelineStateSwitch();
  syncTimelineStateMachines();
  scheduleTimelineGraph();
}

function newTimelineClip() {
  ensureTimelineEditable();
  pauseTimelinePreview();
  const historyBefore = captureHistorySnapshot();
  if (cameraTimelineMode()) {
    const clip = createCameraAnimationRecord({ capturePose: true });
    state.cameraAnimations.push(clip);
    state.cameraClipId = clip.id;
    state.timelineTime = 0;
    state.cameraAnimTime = 0;
    state.timelineKey = null;
    state.timelineStateName = null;
    stopCameraAnimationPlayback();
    clearCameraAnimationPreview();
    pushHistory(historyBefore);
    syncCameraAnimationUI();
    syncTimelineUI();
    applyTimelinePreview();
    return clip;
  }
  const clip = {
    id: nextAnimationId(),
    name: `Clip ${state.animations.length + 1}`,
    duration: 1,
    loop: true,
    tracks: [],
  };
  state.animations.push(clip);
  state.animationClipId = clip.id;
  state.timelineTime = 0;
  state.timelineKey = null;
  state.timelineStateName = null;
  pushHistory(historyBefore);
  syncTimelineUI();
  requestFullRender();
  return clip;
}

function addTimelineKey() {
  ensureTimelineEditable();
  pauseTimelinePreview();
  if (cameraTimelineMode()) {
    const historyBefore = captureHistorySnapshot();
    let clip = selectedCameraAnimationClip();
    if (!clip) {
      clip = createCameraAnimationRecord({ cameraId: state.activeCameraId, capturePose: false });
      state.cameraAnimations.push(clip);
      state.cameraClipId = clip.id;
    }
    const property = timelinePropertySelect?.value
      || TIMELINE_CAMERA_PROPERTIES.find((key) => clip.tracks.some((track) => track.property === key))
      || 'position';
    const time = Math.max(0, Number(state.timelineTime) || 0);
    const value = timelineValueFromInputs(property);
    const result = setCameraAnimationKeyValue(clip, property, time, value, 'linear');
    if (!result) return null;
    state.timelineKey = { target: clip.cameraId || 'camera', part: null, property, time };
    state.cameraAnimTime = time;
    pushHistory(historyBefore);
    markProjectDirty();
    syncCameraAnimationUI();
    syncTimelineUI();
    applyTimelinePreview();
    return result;
  }
  const object = selectedObject();
  if (!object || !timelinePropertySelect) return null;
  const historyBefore = captureHistorySnapshot();
  let clip = selectedTimelineClip();
  let createdClip = false;
  if (!clip) {
    clip = {
      id: nextAnimationId(),
      name: `Clip ${state.animations.length + 1}`,
      duration: 1,
      loop: true,
      tracks: [],
    };
    state.animations.push(clip);
    state.animationClipId = clip.id;
    state.timelineTime = 0;
    state.timelineKey = null;
    state.timelineStateName = null;
    createdClip = true;
  }
  const property = timelinePropertySelect.value;
  const part = timelinePartSelect?.value || null;
  const time = Math.max(0, Number(state.timelineTime) || 0);
  let value = timelineValueFromInputs(property);
  if (createdClip && timelineValueInputs.every((input) => !Number(input?.value))) {
    if (property === 'scale') value = [1, 1, 1];
    else if (property === 'opacity') value = 1;
    else if (property === 'visible') value = true;
  }
  const result = setTimelineKeyValue(clip, object.id, part, property, time, value, 'linear');
  if (!result) return null;
  state.timelineKey = { target: object.id, part: part || null, property, time };
  syncPartSelectionForTrack(result.track);
  pushHistory(historyBefore);
  markProjectDirty();
  syncTimelineUI();
  applyTimelinePreview();
  return result.track;
}

function deleteTimelineKey() {
  ensureTimelineEditable();
  pauseTimelinePreview();
  const selection = selectedTimelineKey();
  if (!selection) return false;
  const historyBefore = captureHistorySnapshot();
  const { clip, track, keyIndex } = selection;
  track.keys.splice(keyIndex, 1);
  if (!track.keys.length) clip.tracks = clip.tracks.filter((entry) => entry !== track);
  state.timelineKey = null;
  pushHistory(historyBefore);
  markProjectDirty();
  syncTimelineUI();
  applyTimelinePreview();
  return true;
}

function buildTimelinePreviewEntry(object, sample) {
  const tracks = sample.objects.get(object.id) || null;
  const parts = objectPartPlaces(sample, object.id, (part) => partPivotForTrack(object, part));
  const matrix = applyObjectTracks(object.matrix, tracks);
  const opacity = animationOpacity(tracks, object.opacity ?? 1);
  const visible = animationVisible(tracks, object.visible !== false);
  const partStates = objectPartStates(sample, object.id);
  const entry = { objectId: object.id, matrix, parts, partStates, opacity, visible, tracks };
  sample.parts.forEach((_tracks, key) => {
    if (key.startsWith(`${object.id}|`)) entry.animated = true;
  });
  if (tracks) entry.animated = true;
  return entry;
}

function applyTimelinePreview() {
  const clip = selectedTimelineClip();
  if (!clip) {
    if (cameraTimelineMode()) {
      state.animationPreview = null;
      clearCameraAnimationPreview();
      scheduleTimelineGraph();
      requestRender(1);
      return null;
    }
    clearTimelinePreview();
    return null;
  }
  if (cameraTimelineMode()) {
    const previewTime = Math.min(
      Math.max(0, state.timelineTime),
      cameraAnimationDuration(clip),
    );
    state.timelineTime = previewTime;
    state.cameraAnimTime = previewTime;
    state.cameraAnimationPreviewActive = true;
    const sample = sampleCameraAnimation(clip, cameraAnimationClipCamera(clip), previewTime);
    state.cameraAnimationPreview = sample.camera;
    const preview = {
      clipId: clip.id,
      cameraClipId: clip.id,
      time: previewTime,
      camera: sample.camera,
      playing: Boolean(state.timelinePreviewPlaying),
      entries: new Map(),
    };
    state.animationPreview = preview;
    syncCameraAnimationTimeUI();
    scheduleTimelineGraph();
    requestFullRender();
    return preview;
  }
  // A looping clip wraps at exactly its duration. A scrub at the end should
  // show the last authored pose, not snap back to the first frame.
  const previewTime = Math.min(
    Math.max(0, state.timelineTime),
    Math.max(0, (Number(clip.duration) || 1) - 1e-6),
  );
  const targetIds = new Set();
  let sample = null;
  let blendInfo = null;
  const transition = state.timelineTransition;
  if (transition && transition.duration > 1e-6) {
    const fromClip = state.animations.find((entry) => entry.id === transition.fromClipId);
    const toClip = state.animations.find((entry) => entry.id === transition.toClipId);
    if (fromClip && toClip) {
      const raw = Math.max(0, Math.min(1, transition.elapsed / transition.duration));
      const weight = evaluateEasing(transition.easing ?? 'linear', raw);
      const fromDuration = Math.max(0.05, Number(fromClip.duration) || 1);
      const fromTime = fromClip.loop === false
        ? Math.min(Math.max(0, transition.fromTime), fromDuration - 1e-6)
        : ((transition.fromTime % fromDuration) + fromDuration) % fromDuration;
      const fromSample = sampleClip(fromClip, fromTime);
      const toSample = sampleClip(toClip, previewTime);
      sample = blendSamples(fromSample, toSample, weight);
      for (const track of [...(fromClip.tracks || []), ...(toClip.tracks || [])]) {
        if (track.target) targetIds.add(track.target);
      }
      blendInfo = {
        fromClipId: fromClip.id,
        toClipId: toClip.id,
        weight,
        duration: transition.duration,
      };
    }
  }
  if (!sample) {
    sample = sampleClip(clip, previewTime);
    for (const track of clip.tracks || []) {
      if (track.target) targetIds.add(track.target);
    }
  }
  const entries = new Map();
  for (const objectId of targetIds) {
    const object = state.objects.find((candidate) => candidate.id === objectId);
    if (!object) continue;
    entries.set(objectId, buildTimelinePreviewEntry(object, sample));
  }
  const selected = selectedObject();
  const primary = (selected && entries.get(selected.id)) || entries.values().next().value || null;
  const preview = {
    clipId: clip.id,
    time: state.timelineTime,
    objectId: primary?.objectId || selected?.id || null,
    matrix: primary?.matrix || selected?.matrix || null,
    parts: primary?.parts || null,
    opacity: primary?.opacity ?? selected?.opacity ?? 1,
    tracks: primary?.tracks || null,
    blend: blendInfo,
    playing: Boolean(state.timelinePreviewPlaying),
    entries,
  };
  state.animationPreview = preview;
  scheduleTimelineGraph();
  requestFullRender();
  return preview;
}

function clearTimelinePreview() {
  pauseTimelinePreview();
  state.animationPreview = null;
  state.timelineDrag = null;
  state.keyframeOverlayDebug = null;
  if (cameraTimelineMode()) {
    clearCameraAnimationPreview();
    syncCameraAnimationTimeUI();
  }
  scheduleTimelineGraph();
  requestRender(1);
}

// Every authored animation has a natural default pose (a state machine's
// default state, or the first clip targeting an object): start looping it in
// the scene view as soon as the document is available, even when the Timeline
// panel has never been opened, so external preview is not a special case.
function autoStartDefaultAnimationPreview() {
  if (state.playback?.active || state.animationPreview || state.timelinePreviewPlaying) return false;
  if (state.workbenchPanel === 'timeline') return false;
  try {
    const params = new URLSearchParams(window.location.search);
    if (params.get('play') === '1' || params.get('autoplay') === '1') return false;
  } catch {}
  if (!(state.animations || []).length) return false;
  let clip = null;
  let stateName = null;
  let objectId = null;
  // Any state machine has a natural resting preview: its default state. This
  // matches what opening the Timeline panel starts, so animation outside the
  // panel is not a special single-clip/single-state case.
  for (const machine of state.stateMachines || []) {
    const states = machine.states || [];
    if (!states.length) continue;
    const mapping = states.find((entry) => entry.name === machine.defaultState) || states[0];
    const candidate = state.animations.find((entry) => entry.id === mapping.clip);
    if (!candidate) continue;
    const object = state.objects.find((entry) => entry.id === machine.objectId);
    if (!object) continue;
    clip = candidate;
    stateName = mapping.name;
    objectId = object.id;
    break;
  }
  if (!clip) {
    clip = state.animations.find((candidate) => (candidate.tracks || [])
      .some((track) => track.target && state.objects.some((entry) => entry.id === track.target)))
      || state.animations[0];
    const target = (clip?.tracks || []).find((track) => track.target)?.target || null;
    objectId = target && state.objects.some((entry) => entry.id === target) ? target : null;
  }
  if (!clip) return false;
  state.animationClipId = clip.id;
  state.timelineStateName = stateName;
  state.timelineTime = 0;
  state.timelineKey = null;
  state.timelineTransition = null;
  state.timelinePreviewPlaying = true;
  const preview = applyTimelinePreview();
  if (!preview) {
    state.timelinePreviewPlaying = false;
    return false;
  }
  startTimelinePreviewLoop();
  syncTimelinePreviewButton();
  requestFullRender();
  return true;
}

// --- timeline graph over time ----------------------------------------------

const TIMELINE_GRAPH_RULER = 24;
const TIMELINE_GRAPH_ROW = 38;
let timelineGraphLayout = null;
let timelineGraphRaf = 0;
let timelineGraphLastDraw = 0;

function scheduleTimelineGraph() {
  if (!timelineGraphCanvas) return;
  if (state.workbenchPanel !== 'timeline') return;
  if (timelineGraphRaf) return;
  timelineGraphRaf = requestAnimationFrame(() => {
    timelineGraphRaf = 0;
    const now = performance.now();
    // The graph is a secondary readout; redrawing its full Canvas2D surface at
    // 60 Hz while the retained viewport is animating stole frame time on
    // software GL. Keep in sync when paused, cap to ~30 Hz during playback.
    if (state.timelinePreviewPlaying && now - timelineGraphLastDraw < 32) {
      scheduleTimelineGraph();
      return;
    }
    timelineGraphLastDraw = now;
    drawTimelineGraph();
  });
}

function timelineTickStep(duration, plotWidth) {
  const maxTicks = Math.max(2, Math.min(14, Math.floor(plotWidth / 58)));
  const candidates = [0.01, 0.02, 0.05, 0.1, 0.2, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300];
  for (const step of candidates) {
    if (duration / step <= maxTicks) return step;
  }
  return candidates[candidates.length - 1];
}

function timelineChannelCount(track) {
  return timelineChannelsFor(track.property);
}

function timelineChannelValue(track, value, channel) {
  if (timelineChannelCount(track) === 3) {
    return Array.isArray(value) ? Number(value[channel]) || 0 : 0;
  }
  if (track.property === 'visible') return value ? 1 : 0;
  return Number(value) || 0;
}

function timelineTrackDomain(track) {
  const channelCount = timelineChannelCount(track);
  const values = [];
  for (const key of track.keys) {
    for (let channel = 0; channel < channelCount; channel++) {
      values.push(timelineChannelValue(track, key.value, channel));
    }
  }
  if (track.property === 'opacity' || track.property === 'visible') {
    return { min: 0, max: 1, channels: 1 };
  }
  let min = values.length ? Math.min(...values) : 0;
  let max = values.length ? Math.max(...values) : 1;
  const baseline = track.property === 'scale' ? 1 : 0;
  min = Math.min(min, baseline);
  max = Math.max(max, baseline);
  if (max - min < 1e-3) {
    const pad = Math.max(0.5, Math.abs(min) * 0.1);
    min -= pad;
    max += pad;
  } else {
    const pad = (max - min) * 0.14;
    min -= pad;
    max += pad;
  }
  return { min, max, channels: channelCount };
}

function timelineChannelColors(track, channel) {
  if (timelineChannelCount(track) === 3) {
    return ['#ff6464', '#6ee27a', '#6aa8ff'][channel] || '#8fb4ff';
  }
  return track.property === 'visible' ? '#ffd08a' : '#6aa8ff';
}

function drawTimelineDiamond(context, x, y, radius) {
  context.beginPath();
  context.moveTo(x, y - radius);
  context.lineTo(x + radius, y);
  context.lineTo(x, y + radius);
  context.lineTo(x - radius, y);
  context.closePath();
}

function drawTimelineGraph() {
  if (!timelineGraphCanvas || !timelineGraphArea) return;
  if (state.workbenchPanel !== 'timeline') return;
  const cssWidth = timelineGraphArea.clientWidth;
  if (!(cssWidth > 20)) return;
  const clip = selectedTimelineClip();
  const tracks = clip?.tracks || [];
  const eventLayout = timelineEventLayoutFor(clip);
  const eventLaneHeight = eventLayout.laneHeight;
  const cssHeight = Math.max(220, TIMELINE_GRAPH_RULER + eventLaneHeight
    + Math.max(1, tracks.length) * TIMELINE_GRAPH_ROW + 8);
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const pixelWidth = Math.max(1, Math.round(cssWidth * dpr));
  const pixelHeight = Math.max(1, Math.round(cssHeight * dpr));
  if (timelineGraphCanvas.width !== pixelWidth || timelineGraphCanvas.height !== pixelHeight) {
    timelineGraphCanvas.width = pixelWidth;
    timelineGraphCanvas.height = pixelHeight;
  }
  timelineGraphCanvas.style.width = '100%';
  timelineGraphCanvas.style.height = `${cssHeight}px`;
  const ctx = timelineGraphCanvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cssWidth, cssHeight);
  ctx.fillStyle = '#111317';
  ctx.fillRect(0, 0, cssWidth, cssHeight);
  const duration = Math.max(0.01, Number(clip?.duration) || 1);
  const plotLeft = 12;
  const plotRight = Math.max(plotLeft + 10, cssWidth - 12);
  const plotWidth = plotRight - plotLeft;
  const timeToX = (time) => plotLeft + (Math.max(0, Math.min(duration, Number(time) || 0)) / duration) * plotWidth;
  const selection = selectedTimelineKey();
  const selectedTrack = selection?.track || null;
  const rowTop = (index) => TIMELINE_GRAPH_RULER + eventLaneHeight + index * TIMELINE_GRAPH_ROW;
  const layout = {
    width: cssWidth,
    height: cssHeight,
    duration,
    plotLeft,
    plotWidth,
    ruler: TIMELINE_GRAPH_RULER,
    rowHeight: TIMELINE_GRAPH_ROW,
    eventLane: { top: TIMELINE_GRAPH_RULER, height: eventLaneHeight },
    rows: [],
    easingSegments: [],
    instantKeys: [],
    eventBlocks: [],
    instantEventPairs: [],
  };
  if (!clip) {
    ctx.fillStyle = '#5f626b';
    ctx.font = '11px ui-sans-serif, system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('No clip selected', cssWidth / 2, cssHeight / 2);
    timelineGraphLayout = layout;
    return;
  }
  const step = timelineTickStep(duration, plotWidth);
  // Row bands and separators.
  for (let index = 0; index < Math.max(1, tracks.length); index++) {
    const y0 = rowTop(index);
    if (tracks[index] && tracks[index] === selectedTrack) {
      ctx.fillStyle = 'rgba(91,140,255,0.09)';
      ctx.fillRect(0, y0, cssWidth, TIMELINE_GRAPH_ROW);
    } else if (index % 2 === 1) {
      ctx.fillStyle = 'rgba(255,255,255,0.012)';
      ctx.fillRect(0, y0, cssWidth, TIMELINE_GRAPH_ROW);
    }
    ctx.strokeStyle = 'rgba(255,255,255,0.055)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, y0 + TIMELINE_GRAPH_ROW + 0.5);
    ctx.lineTo(cssWidth, y0 + TIMELINE_GRAPH_ROW + 0.5);
    ctx.stroke();
  }
  // Time grid.
  for (let tick = 0; tick <= duration + 1e-9; tick += step) {
    const t = Math.min(duration, Number(tick.toFixed(6)));
    const x = Math.round(timeToX(t)) + 0.5;
    ctx.strokeStyle = t === 0 || Math.abs(t - duration) < 1e-6
      ? 'rgba(255,255,255,0.11)'
      : 'rgba(255,255,255,0.05)';
    ctx.beginPath();
    ctx.moveTo(x, TIMELINE_GRAPH_RULER);
    ctx.lineTo(x, cssHeight);
    ctx.stroke();
    ctx.fillStyle = '#737987';
    ctx.font = '9.5px ui-monospace, SFMono-Regular, Menlo, monospace';
    const label = `${step < 0.1 ? t.toFixed(2) : step < 1 ? t.toFixed(1) : t.toFixed(0)}s`;
    if (x > cssWidth - 34) {
      ctx.textAlign = 'right';
      ctx.fillText(label, x - 3, 15);
    } else {
      ctx.textAlign = 'left';
      ctx.fillText(label, x + 3, 15);
    }
  }
  // Ruler bar.
  ctx.fillStyle = '#181b20';
  ctx.fillRect(0, 0, cssWidth, TIMELINE_GRAPH_RULER - 1);
  ctx.strokeStyle = 'rgba(255,255,255,0.08)';
  ctx.beginPath();
  ctx.moveTo(0, TIMELINE_GRAPH_RULER - 0.5);
  ctx.lineTo(cssWidth, TIMELINE_GRAPH_RULER - 0.5);
  ctx.stroke();
  for (let tick = 0; tick <= duration + 1e-9; tick += step) {
    const t = Math.min(duration, Number(tick.toFixed(6)));
    const x = Math.round(timeToX(t)) + 0.5;
    const label = `${step < 0.1 ? t.toFixed(2) : step < 1 ? t.toFixed(1) : t.toFixed(0)}s`;
    ctx.fillStyle = '#7d8491';
    ctx.font = '9.5px ui-monospace, SFMono-Regular, Menlo, monospace';
    if (x > cssWidth - 34) {
      ctx.textAlign = 'right';
      ctx.fillText(label, x - 3, 15);
    } else {
      ctx.textAlign = 'left';
      ctx.fillText(label, x + 3, 15);
    }
  }
  // Event lane: blocks above value tracks. Events that touch/overlap (including
  // sequential zero-gap handoffs) are assigned separate rows and stacked above
  // each other with an instant connector at the shared boundary.
  ctx.fillStyle = 'rgba(91,140,255,0.035)';
  ctx.fillRect(0, TIMELINE_GRAPH_RULER, cssWidth, eventLaneHeight);
  ctx.strokeStyle = 'rgba(255,255,255,0.07)';
  ctx.beginPath();
  ctx.moveTo(0, TIMELINE_GRAPH_RULER + eventLaneHeight + 0.5);
  ctx.lineTo(cssWidth, TIMELINE_GRAPH_RULER + eventLaneHeight + 0.5);
  ctx.stroke();
  ctx.fillStyle = 'rgba(125,132,145,0.55)';
  ctx.font = '8.5px ui-sans-serif, system-ui, sans-serif';
  ctx.textAlign = 'left';
  ctx.fillText('EVENTS', 4, TIMELINE_GRAPH_RULER + 11);
  const eventRowTop = (row) => TIMELINE_GRAPH_RULER + 4 + row * 14;
  const eventBlockHeight = 12;
  const eventColorFor = (actionType) => {
    if (actionType === 'playCameraShot' || actionType === 'playCameraAnimation') return '#ffb347';
    if (actionType === 'emit') return '#38d39f';
    if (actionType === 'loadLevel') return '#c084fc';
    if (actionType === 'triggerAnimation' || actionType === 'setAnimationParameter') return '#f472b6';
    if (actionType === 'setCamera') return '#5b8cff';
    return '#8a919e';
  };
  for (const { event, row, start, end } of eventLayout.placed) {
    const eventDuration = Math.max(0, end - start);
    const xStart = timeToX(start);
    const xEnd = timeToX(Math.min(Number(clip.duration) || 1, start + eventDuration));
    const width = eventDuration > 1e-4 ? Math.max(14, xEnd - xStart) : 14;
    const x = eventDuration > 1e-4 ? xStart : Math.max(plotLeft, Math.min(plotRight - width, xStart - width / 2));
    const y = eventRowTop(row);
    const type = event.action?.type || 'emit';
    const colour = eventColorFor(type);
    const selectedEvent = state.timelineEventId === event.id;
    ctx.save();
    ctx.fillStyle = selectedEvent ? 'rgba(91,140,255,0.6)' : 'rgba(24,28,36,0.94)';
    ctx.strokeStyle = selectedEvent ? '#ffffff' : colour;
    ctx.lineWidth = selectedEvent ? 1.6 : 1.15;
    ctx.beginPath();
    const radius = 3;
    ctx.moveTo(x + radius, y);
    ctx.lineTo(x + width - radius, y);
    ctx.quadraticCurveTo(x + width, y, x + width, y + radius);
    ctx.lineTo(x + width, y + eventBlockHeight - radius);
    ctx.quadraticCurveTo(x + width, y + eventBlockHeight, x + width - radius, y + eventBlockHeight);
    ctx.lineTo(x + radius, y + eventBlockHeight);
    ctx.quadraticCurveTo(x, y + eventBlockHeight, x, y + eventBlockHeight - radius);
    ctx.lineTo(x, y + radius);
    ctx.quadraticCurveTo(x, y, x + radius, y);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = selectedEvent ? '#ffffff' : colour;
    ctx.beginPath();
    ctx.arc(x + 5, y + eventBlockHeight / 2, 2, 0, Math.PI * 2);
    ctx.fill();
    if (width > 22) {
      ctx.fillStyle = selectedEvent ? '#ffffff' : '#d7d9df';
      ctx.font = '8.5px ui-sans-serif, system-ui, sans-serif';
      ctx.textAlign = 'left';
      ctx.save();
      ctx.beginPath();
      ctx.rect(x + 9, y, Math.max(0, width - 12), eventBlockHeight);
      ctx.clip();
      ctx.fillText(event.name || event.id, x + 9, y + 8.5);
      ctx.restore();
    }
    ctx.restore();
    layout.eventBlocks.push({
      id: event.id,
      eventId: event.id,
      name: event.name || event.id,
      time: start,
      duration: eventDuration,
      row,
      x,
      y,
      width,
      height: eventBlockHeight,
      actionType: type,
    });
  }
  for (const pair of eventLayout.instantPairs) {
    const x = timeToX(pair.time);
    const fromEntry = layout.eventBlocks.find((block) => block.id === pair.fromId);
    const toEntry = layout.eventBlocks.find((block) => block.id === pair.toId);
    if (!fromEntry || !toEntry) continue;
    const yFrom = fromEntry.y + eventBlockHeight / 2;
    const yTo = toEntry.y + eventBlockHeight / 2;
    ctx.save();
    ctx.strokeStyle = '#ffb347';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(x, yFrom);
    ctx.lineTo(x, yTo);
    ctx.stroke();
    ctx.fillStyle = '#ffb347';
    drawTimelineDiamond(ctx, x, (yFrom + yTo) / 2, 3.2);
    ctx.fill();
    ctx.restore();
    layout.instantEventPairs.push({
      ...pair,
      x,
      yFrom,
      yTo,
    });
  }
  if (!tracks.length) {
    ctx.fillStyle = '#5f626b';
    ctx.font = '11px ui-sans-serif, system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('No keyframes', cssWidth / 2, TIMELINE_GRAPH_RULER + eventLaneHeight + 54);
    drawTimelinePlayhead(ctx, timeToX(state.timelineTime), cssHeight);
    timelineGraphLayout = layout;
    return;
  }
  // Curves and key diamonds.
  tracks.forEach((track, trackIndex) => {
    const domain = timelineTrackDomain(track);
    const y0 = rowTop(trackIndex);
    const top = y0 + 7;
    const bottom = y0 + TIMELINE_GRAPH_ROW - 7;
    const valueToY = (value) => bottom - ((value - domain.min) / Math.max(1e-9, domain.max - domain.min)) * (bottom - top);
    const rowLayout = {
      trackIndex,
      top,
      bottom,
      min: domain.min,
      max: domain.max,
      channels: domain.channels,
      keyPoints: [],
    };
    layout.rows[trackIndex] = rowLayout;
    for (let channel = 0; channel < domain.channels; channel++) {
      const colour = timelineChannelColors(track, channel);
      ctx.strokeStyle = colour;
      ctx.lineWidth = 1.35;
      ctx.globalAlpha = 0.9;
      ctx.beginPath();
      let started = false;
      const stride = 2;
      for (let px = plotLeft; px <= plotRight; px += stride) {
        const time = ((px - plotLeft) / plotWidth) * duration;
        const sampled = sampleTrack(track, Math.min(duration, Math.max(0, time)));
        if (sampled === undefined) continue;
        const value = timelineChannelValue(track, sampled, channel);
        const y = valueToY(value);
        if (!started) {
          ctx.moveTo(px, y);
          started = true;
        } else {
          ctx.lineTo(px, y);
        }
      }
      if (started) ctx.stroke();
      ctx.globalAlpha = 1;
    }
    // Duplicate-time key groups represent an instant change. Draw a vertical
    // instant connector and stack their diamonds vertically so both sides are
    // readable instead of one hiding the other.
    const duplicateGroups = new Map();
    track.keys.forEach((key, keyIndex) => {
      const groupKey = (Math.round((Number(key.time) || 0) * 10000) / 10000).toFixed(4);
      if (!duplicateGroups.has(groupKey)) duplicateGroups.set(groupKey, []);
      duplicateGroups.get(groupKey).push({ key, keyIndex });
    });
    for (const [groupKey, group] of duplicateGroups) {
      if (group.length < 2) continue;
      const time = Number(groupKey);
      const x = timeToX(time);
      ctx.save();
      ctx.strokeStyle = 'rgba(255,179,71,0.72)';
      ctx.lineWidth = 1.25;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(x, top - 2);
      ctx.lineTo(x, bottom + 2);
      ctx.stroke();
      ctx.restore();
      layout.instantKeys.push({
        trackIndex,
        time,
        x,
        count: group.length,
        keys: group.map((entry) => Number(entry.key.time) || 0),
      });
    }
    // Easing glyphs sit directly on each segment between adjacent keys, so a
    // timing function is visible even when channel values are constant or when
    // two channels overlap.
    for (let index = 0; index < track.keys.length - 1; index++) {
      const from = track.keys[index];
      const to = track.keys[index + 1];
      const span = (Number(to.time) || 0) - (Number(from.time) || 0);
      if (span <= 1e-5) continue;
      const x0 = timeToX(from.time);
      const x1 = timeToX(to.time);
      if (x1 - x0 < 14) continue;
      const easing = normalizeEasing(from.easing);
      const kind = easingKind(easing);
      const colour = kind === 'in' ? '#ffb347'
        : kind === 'out' ? '#5b8cff'
          : kind === 'inOut' ? '#38d39f'
            : kind === 'step' || kind === 'steps' ? '#a78bfa'
              : kind === 'cubicBezier' ? '#e879f9'
                : kind === 'custom' ? '#f472b6'
                  : '#8a919e';
      const glyphWidth = Math.min(22, x1 - x0 - 6);
      const glyphHeight = 13;
      const gx = (x0 + x1) / 2 - glyphWidth / 2;
      const gy = y0 + (TIMELINE_GRAPH_ROW - glyphHeight) / 2;
      const selectedSegment = Boolean(selection && selection.track === track && selection.key === from);
      ctx.save();
      ctx.fillStyle = 'rgba(15,17,22,0.84)';
      ctx.strokeStyle = selectedSegment ? '#ffffff' : 'rgba(255,255,255,0.13)';
      ctx.lineWidth = selectedSegment ? 1.4 : 1;
      ctx.beginPath();
      const radius = 3;
      ctx.moveTo(gx + radius, gy);
      ctx.lineTo(gx + glyphWidth - radius, gy);
      ctx.quadraticCurveTo(gx + glyphWidth, gy, gx + glyphWidth, gy + radius);
      ctx.lineTo(gx + glyphWidth, gy + glyphHeight - radius);
      ctx.quadraticCurveTo(gx + glyphWidth, gy + glyphHeight, gx + glyphWidth - radius, gy + glyphHeight);
      ctx.lineTo(gx + radius, gy + glyphHeight);
      ctx.quadraticCurveTo(gx, gy + glyphHeight, gx, gy + glyphHeight - radius);
      ctx.lineTo(gx, gy + radius);
      ctx.quadraticCurveTo(gx, gy, gx + radius, gy);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      const points = sampleEasingCurve(easing, 16);
      ctx.strokeStyle = colour;
      ctx.lineWidth = 1.35;
      ctx.beginPath();
      points.forEach((point, pointIndex) => {
        const px = gx + 2 + point.x * (glyphWidth - 4);
        const clamped = Math.max(-0.25, Math.min(1.25, point.y));
        const py = gy + glyphHeight - 2 - clamped * (glyphHeight - 4);
        if (pointIndex === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.stroke();
      ctx.restore();
      layout.easingSegments.push({
        trackIndex,
        time: Number(from.time) || 0,
        endTime: Number(to.time) || 0,
        x: (x0 + x1) / 2,
        width: glyphWidth,
        easing,
        kind,
      });
    }
    track.keys.forEach((key, keyIndex) => {
      const groupKey = (Math.round((Number(key.time) || 0) * 10000) / 10000).toFixed(4);
      const group = duplicateGroups.get(groupKey) || [];
      const stackIndex = group.findIndex((entry) => entry.key === key);
      const stackOffset = group.length > 1
        ? (stackIndex - (group.length - 1) / 2) * 6
        : 0;
      for (let channel = 0; channel < domain.channels; channel++) {
        const x = timeToX(key.time);
        const y = valueToY(timelineChannelValue(track, key.value, channel)) + stackOffset;
        const colour = timelineChannelColors(track, channel);
        const selected = Boolean(selection && selection.track === track && selection.key === key);
        drawTimelineDiamond(ctx, x, y, selected ? 5.6 : 4.2);
        ctx.fillStyle = colour;
        ctx.fill();
        ctx.lineWidth = selected ? 2 : 1;
        ctx.strokeStyle = selected ? '#ffffff' : '#0c0e12';
        ctx.stroke();
        rowLayout.keyPoints.push({
          x,
          y,
          keyIndex,
          key,
          channel,
          channels: domain.channels,
          time: Number(key.time) || 0,
        });
      }
    });
  });
  drawTimelinePlayhead(ctx, timeToX(state.timelineTime), cssHeight);
  timelineGraphLayout = layout;
}

function drawTimelinePlayhead(ctx, x, height) {
  const px = Math.round(x) + 0.5;
  ctx.strokeStyle = '#5b8cff';
  ctx.lineWidth = 1.25;
  ctx.beginPath();
  ctx.moveTo(px, 0);
  ctx.lineTo(px, height);
  ctx.stroke();
  ctx.fillStyle = '#5b8cff';
  ctx.beginPath();
  ctx.moveTo(px - 5, 0);
  ctx.lineTo(px + 5, 0);
  ctx.lineTo(px + 5, 7);
  ctx.lineTo(px, 12);
  ctx.lineTo(px - 5, 7);
  ctx.closePath();
  ctx.fill();
}

function timelineGraphPoint(event) {
  const rect = timelineGraphCanvas.getBoundingClientRect();
  return { x: event.clientX - rect.left, y: event.clientY - rect.top };
}

function timelineGraphHitKey(x, y) {
  if (!timelineGraphLayout) return null;
  let best = null;
  timelineGraphLayout.rows.forEach((row, trackIndex) => {
    if (!row) return;
    for (const point of row.keyPoints) {
      const distance = Math.hypot(point.x - x, point.y - y);
      if (distance <= 10 && (!best || distance < best.distance)) {
        best = { distance, row, point, trackIndex };
      }
    }
  });
  return best;
}

function timelineGraphHitEvent(x, y) {
  if (!timelineGraphLayout?.eventBlocks?.length) return null;
  for (let index = timelineGraphLayout.eventBlocks.length - 1; index >= 0; index--) {
    const block = timelineGraphLayout.eventBlocks[index];
    if (x >= block.x - 2 && x <= block.x + block.width + 2
      && y >= block.y - 2 && y <= block.y + block.height + 2) {
      return block;
    }
  }
  return null;
}

function timelineGraphTimeAt(x) {
  const layout = timelineGraphLayout;
  if (!layout) return state.timelineTime;
  return Math.max(0, Math.min(layout.duration,
    ((x - layout.plotLeft) / Math.max(1, layout.plotWidth)) * layout.duration));
}

function applyTimelineScrubTime(time) {
  const clip = selectedTimelineClip();
  const duration = Math.max(0.01, Number(clip?.duration) || 1);
  state.timelineTime = Math.max(0, Math.min(duration, Number(time) || 0));
  if (cameraTimelineMode()) {
    state.cameraAnimTime = state.timelineTime;
    state.timelineKey = null;
    refreshCameraTimelineInputs();
  }
  if (timelineScrub) timelineScrub.value = String(state.timelineTime);
  if (timelineTimeEl) timelineTimeEl.textContent = `${state.timelineTime.toFixed(2)} s`;
  applyTimelinePreview();
}

function onTimelineGraphPointerDown(event) {
  if (event.button !== 0) return;
  ensureTimelineEditable();
  pauseTimelinePreview();
  const clip = selectedTimelineClip();
  if (!clip || !timelineGraphLayout) return;
  const { x, y } = timelineGraphPoint(event);
  const eventHit = timelineGraphHitEvent(x, y);
  if (eventHit) {
    event.preventDefault();
    const targetEvent = (clip.events || []).find((entry) => entry.id === eventHit.id) || null;
    if (!targetEvent) return;
    state.timelineEventId = targetEvent.id;
    state.timelineKey = null;
    state.timelineTime = targetEvent.time;
    if (cameraTimelineMode()) state.cameraAnimTime = targetEvent.time;
    if (timelineScrub) timelineScrub.value = String(state.timelineTime);
    if (timelineTimeEl) timelineTimeEl.textContent = `${targetEvent.time.toFixed(2)} s`;
    state.timelineDrag = {
      kind: 'event',
      pointerId: event.pointerId,
      startX: x,
      startY: y,
      eventRef: targetEvent,
      startTime: targetEvent.time,
      layoutDuration: Math.max(0.01, Number(clip.duration) || 1),
      plotWidth: Math.max(1, timelineGraphLayout.plotWidth),
      historyBefore: null,
      moved: false,
    };
    syncTimelineUI();
    scheduleTimelineGraph();
    try { timelineGraphCanvas.setPointerCapture(event.pointerId); } catch {}
    return;
  }
  const hit = timelineGraphHitKey(x, y);
  if (hit) {
    state.timelineEventId = null;
    event.preventDefault();
    const track = clip.tracks[hit.trackIndex];
    const key = hit.point.key;
    if (!track || !key) return;
    state.timelineKey = {
      target: track.target || (cameraTimelineMode() ? clip.cameraId : null),
      part: track.part || null,
      property: track.property,
      time: key.time,
    };
    if (!cameraTimelineMode()) syncPartSelectionForTrack(track);
    state.timelineTime = key.time;
    if (cameraTimelineMode()) state.cameraAnimTime = key.time;
    state.timelineStateName = null;
    if (timelinePartSelect) timelinePartSelect.value = track.part || '';
    if (timelinePropertySelect) timelinePropertySelect.value = track.property;
    setTimelineValueInputs(track.property, key.value);
    if (timelineScrub) timelineScrub.value = String(state.timelineTime);
    if (timelineTimeEl) timelineTimeEl.textContent = `${state.timelineTime.toFixed(2)} s`;
    if (timelineDeleteKeyButton) timelineDeleteKeyButton.disabled = false;
    syncTimelineTracks(clip);
    applyTimelinePreview();
    scheduleTimelineGraph();
    state.timelineDrag = {
      kind: 'key',
      pointerId: event.pointerId,
      startX: x,
      startY: y,
      trackRef: track,
      keyRef: key,
      channel: hit.point.channel,
      channels: hit.point.channels,
      startValue: cloneTimelineValue(key.value),
      startTime: key.time,
      row: { top: hit.row.top, bottom: hit.row.bottom, min: hit.row.min, max: hit.row.max },
      historyBefore: null,
      moved: false,
    };
    try { timelineGraphCanvas.setPointerCapture(event.pointerId); } catch {}
    return;
  }
  event.preventDefault();
  state.timelineDrag = { kind: 'scrub', pointerId: event.pointerId };
  applyTimelineScrubTime(timelineGraphTimeAt(x));
  scheduleTimelineGraph();
  try { timelineGraphCanvas.setPointerCapture(event.pointerId); } catch {}
}

function onTimelineGraphPointerMove(event) {
  const drag = state.timelineDrag;
  if (!drag || drag.pointerId !== event.pointerId) {
    const point = timelineGraphPoint(event);
    if (timelineGraphLayout && timelineGraphHitEvent(point.x, point.y)) {
      timelineGraphCanvas.style.cursor = 'pointer';
    } else if (timelineGraphLayout && timelineGraphHitKey(point.x, point.y)) {
      timelineGraphCanvas.style.cursor = 'grab';
    } else if (timelineGraphCanvas) {
      timelineGraphCanvas.style.cursor = 'crosshair';
    }
    return;
  }
  const layout = timelineGraphLayout;
  if (!layout) return;
  const { x, y } = timelineGraphPoint(event);
  if (drag.kind === 'scrub') {
    applyTimelineScrubTime(timelineGraphTimeAt(x));
    scheduleTimelineGraph();
    return;
  }
  if (drag.kind === 'event') {
    const dxEvent = x - drag.startX;
    if (!drag.moved && Math.hypot(dxEvent, y - drag.startY) < 2) return;
    if (!drag.moved) {
      drag.moved = true;
      drag.historyBefore = captureHistorySnapshot();
    }
    const clip = selectedTimelineClip();
    let nextTime = drag.startTime + (dxEvent / drag.plotWidth) * drag.layoutDuration;
    nextTime = Math.round(nextTime / 0.01) * 0.01;
    // Snap a dragged event onto another event's end/start so a sequential
    // handoff becomes an exact instant change (and stacks in the event lane).
    const event = drag.eventRef;
    const duration = Math.max(0, Number(event.duration) || 0);
    for (const other of clip?.events || []) {
      if (other === event) continue;
      const otherEnd = (Number(other.time) || 0) + Math.max(0, Number(other.duration) || 0);
      if (Math.abs(nextTime - otherEnd) <= 0.08) nextTime = otherEnd;
      if (duration > 0 && Math.abs(nextTime + duration - (Number(other.time) || 0)) <= 0.08) {
        nextTime = (Number(other.time) || 0) - duration;
      }
    }
    event.time = Math.max(0, Math.min(drag.layoutDuration, Number(nextTime.toFixed(4))));
    state.timelineTime = event.time;
    if (cameraTimelineMode()) state.cameraAnimTime = event.time;
    if (timelineScrub) timelineScrub.value = String(event.time);
    if (timelineTimeEl) timelineTimeEl.textContent = `${event.time.toFixed(2)} s`;
    if (timelineEventTimeInput) timelineEventTimeInput.value = String(Number(event.time.toFixed(3)));
    scheduleTimelineGraph();
    return;
  }
  const dx = x - drag.startX;
  const dy = y - drag.startY;
  if (!drag.moved && Math.hypot(dx, dy) < 2) return;
  if (!drag.moved) {
    drag.moved = true;
    drag.historyBefore = captureHistorySnapshot();
  }
  const track = drag.trackRef;
  const key = drag.keyRef;
  let nextTime = drag.startTime + (dx / Math.max(1, layout.plotWidth)) * layout.duration;
  nextTime = Math.round(nextTime / 0.01) * 0.01;
  key.time = Math.max(0, Math.min(layout.duration, Number(nextTime.toFixed(4))));
  if (Math.abs(dy) >= 2) {
    const fraction = Math.max(0, Math.min(1,
      (y - drag.row.top) / Math.max(1, drag.row.bottom - drag.row.top)));
    let value = drag.row.max - fraction * (drag.row.max - drag.row.min);
    if (track.property === 'opacity') value = Math.max(0, Math.min(1, value));
    else if (track.property === 'visible') value = value >= 0.5;
    else if (track.property === 'scale') value = Math.max(0.001, value);
    if (drag.channels === 3) {
      const values = Array.isArray(drag.startValue) ? drag.startValue.slice() : [0, 0, 0];
      values[drag.channel] = Number(value) || 0;
      key.value = values;
    } else if (track.property === 'visible') {
      key.value = Boolean(value);
    } else {
      key.value = Number(value) || 0;
    }
  }
  const ordered = track.keys.slice().sort((a, b) => a.time - b.time);
  track.keys.splice(0, track.keys.length, ...ordered);
  state.timelineKey = {
    target: track.target || (cameraTimelineMode() ? selectedTimelineClip()?.cameraId : null),
    part: track.part || null,
    property: track.property,
    time: key.time,
  };
  state.timelineTime = key.time;
  if (cameraTimelineMode()) state.cameraAnimTime = key.time;
  if (timelineScrub) timelineScrub.value = String(key.time);
  if (timelineTimeEl) timelineTimeEl.textContent = `${key.time.toFixed(2)} s`;
  setTimelineValueInputs(track.property, key.value);
  applyTimelinePreview();
  scheduleTimelineGraph();
}

function onTimelineGraphPointerUp(event) {
  const drag = state.timelineDrag;
  if (!drag || drag.pointerId !== event.pointerId) return;
  state.timelineDrag = null;
  try { timelineGraphCanvas.releasePointerCapture(event.pointerId); } catch {}
  if (drag.kind === 'key' && drag.moved) {
    state.timelineKey = {
      target: drag.trackRef.target,
      part: drag.trackRef.part || null,
      property: drag.trackRef.property,
      time: drag.keyRef.time,
    };
    pushHistory(drag.historyBefore);
    markProjectDirty();
    syncTimelineUI();
    applyTimelinePreview();
  }
  if (drag.kind === 'event' && drag.moved) {
    const clip = selectedTimelineClip();
    if (clip?.events) clip.events.sort((a, b) => a.time - b.time);
    pushHistory(drag.historyBefore);
    markProjectDirty();
    syncTimelineUI();
  }
}

function onTimelineGraphPointerCancel(event) {
  const drag = state.timelineDrag;
  if (!drag || drag.pointerId !== event.pointerId) return;
  state.timelineDrag = null;
  try { timelineGraphCanvas.releasePointerCapture(event.pointerId); } catch {}
  if (drag.kind === 'event') {
    drag.eventRef.time = drag.startTime;
    if (state.timelineEventId === drag.eventRef.id) {
      syncTimelineUI();
    }
    scheduleTimelineGraph();
    return;
  }
  if (drag.kind === 'key' && drag.moved) {
    drag.keyRef.time = drag.startTime;
    drag.keyRef.value = cloneTimelineValue(drag.startValue);
    drag.trackRef.keys.sort((a, b) => a.time - b.time);
    state.timelineKey = {
      target: drag.trackRef.target,
      part: drag.trackRef.part || null,
      property: drag.trackRef.property,
      time: drag.startTime,
    };
    syncTimelineUI();
    applyTimelinePreview();
  }
}

timelineClipSelect?.addEventListener('change', () => {
  ensureTimelineEditable();
  if (cameraTimelineMode()) {
    state.cameraClipId = timelineClipSelect.value || null;
    const clip = findCameraAnimationClip(state.cameraClipId);
    if (clip?.cameraId && cameraRecordById(clip.cameraId)) activateCameraRecord(clip.cameraId);
  } else {
    state.animationClipId = timelineClipSelect.value || null;
  }
  state.timelineTime = 0;
  if (cameraTimelineMode()) state.cameraAnimTime = 0;
  state.timelineKey = null;
  state.timelineStateName = null;
  state.timelineEventId = null;
  state.timelineTransition = null;
  syncTimelineUI();
  applyTimelinePreview();
  if (state.timelinePreviewPlaying) startTimelinePreviewLoop();
});
timelineNewClipButton?.addEventListener('click', () => newTimelineClip());
timelineAddKeyButton?.addEventListener('click', () => addTimelineKey());
timelineDeleteKeyButton?.addEventListener('click', () => deleteTimelineKey());
timelineScrub?.addEventListener('input', () => {
  ensureTimelineEditable();
  pauseTimelinePreview();
  state.timelineTime = Number(timelineScrub.value) || 0;
  if (cameraTimelineMode()) {
    state.cameraAnimTime = state.timelineTime;
    state.timelineKey = null;
    refreshCameraTimelineInputs();
  }
  if (timelineTimeEl) timelineTimeEl.textContent = `${state.timelineTime.toFixed(2)} s`;
  applyTimelinePreview();
  scheduleTimelineGraph();
});
timelinePreviewToggle?.addEventListener('click', () => {
  ensureTimelineEditable();
  if (state.timelinePreviewPlaying) {
    pauseTimelinePreview();
    requestFullRender();
  } else {
    setTimelinePreviewPlaying(true);
  }
});
timelineClearPreview?.addEventListener('click', () => {
  clearTimelinePreview();
  requestRender(1);
});
timelineDurationInput?.addEventListener('change', () => {
  ensureTimelineEditable();
  const clip = selectedTimelineClip();
  if (!clip) return;
  const next = Math.max(0.05, Number(timelineDurationInput.value) || Number(clip.duration) || 1);
  if (Math.abs(next - (Number(clip.duration) || 1)) < 1e-6) return;
  const historyBefore = captureHistorySnapshot();
  clip.duration = next;
  state.timelineTime = Math.min(state.timelineTime, next);
  if (cameraTimelineMode()) state.cameraAnimTime = state.timelineTime;
  pushHistory(historyBefore);
  markProjectDirty();
  if (cameraTimelineMode()) syncCameraAnimationUI();
  syncTimelineUI();
  applyTimelinePreview();
});
timelineLoopInput?.addEventListener('change', () => {
  ensureTimelineEditable();
  const clip = selectedTimelineClip();
  if (!clip) return;
  const next = Boolean(timelineLoopInput.checked);
  if ((clip.loop !== false) === next) return;
  const historyBefore = captureHistorySnapshot();
  clip.loop = next;
  pushHistory(historyBefore);
  markProjectDirty();
  if (cameraTimelineMode()) syncCameraAnimationUI();
  applyTimelinePreview();
});
timelinePropertySelect?.addEventListener('change', () => {
  if (selectedTimelineKey()) {
    state.timelineKey = null;
    syncTimelineTracks(selectedTimelineClip());
    if (timelineDeleteKeyButton) timelineDeleteKeyButton.disabled = true;
    scheduleTimelineGraph();
  }
  if (cameraTimelineMode() && timelinePropertySelect) {
    setTimelineValueInputs(timelinePropertySelect.value || 'position',
      authoredCameraTimelineValue(timelinePropertySelect.value || 'position'));
  }
});
timelinePartSelect?.addEventListener('change', () => {
  const object = selectedObject();
  const part = timelinePartSelect.value || null;
  if (object) {
    if (part && vectorPartsFor(object)?.nodes.has(part)) {
      setPartSelection([{ objectId: object.id, part }], { syncObjects: false });
    } else if (partSelectionEntries().some((entry) => entry.objectId === object.id)) {
      setPartSelection(partSelectionEntries().filter((entry) => entry.objectId !== object.id), { syncObjects: false });
    }
    syncOutlinerPartSelection();
    updateInspector();
    requestRender(1);
  }
  if (selectedTimelineKey()) {
    state.timelineKey = null;
    syncTimelineTracks(selectedTimelineClip());
    if (timelineDeleteKeyButton) timelineDeleteKeyButton.disabled = true;
    scheduleTimelineGraph();
  }
});
let timelineValueEditBefore = null;
timelineValueInputs.forEach((input) => {
  if (!input) return;
  input.addEventListener('focus', () => {
    ensureTimelineEditable();
    pauseTimelinePreview();
    timelineValueEditBefore = captureHistorySnapshot();
  });
  const applyValue = () => {
    const selection = selectedTimelineKey();
    if (!selection) return;
    if ((timelinePropertySelect?.value || 'position') !== selection.track.property) return;
    if ((timelinePartSelect?.value || null) !== (selection.track.part || null)) return;
    if (selection.track.part) syncPartTrackPivot(selection.track);
    selection.key.value = timelineValueFromInputs(selection.track.property);
    markProjectDirty();
    applyTimelinePreview();
    scheduleTimelineGraph();
  };
  input.addEventListener('input', applyValue);
  input.addEventListener('change', () => {
    applyValue();
    if (timelineValueEditBefore) {
      pushHistory(timelineValueEditBefore);
      timelineValueEditBefore = null;
    }
  });
});
if (timelineGraphCanvas) {
  timelineGraphCanvas.addEventListener('pointerdown', onTimelineGraphPointerDown);
  timelineGraphCanvas.addEventListener('pointermove', onTimelineGraphPointerMove);
  timelineGraphCanvas.addEventListener('pointerup', onTimelineGraphPointerUp);
  timelineGraphCanvas.addEventListener('pointercancel', onTimelineGraphPointerCancel);
}
if (typeof ResizeObserver !== 'undefined' && timelineGraphArea) {
  new ResizeObserver(() => {
    if (state.workbenchPanel === 'timeline') scheduleTimelineGraph();
  }).observe(timelineGraphArea);
}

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
    planeFill: '#7894b8',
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
    visible: true,
    groupId: null,
    kind: 'shape',
    kindLabel: 'PLANE',
  };
  return insertNewObject(object, { historyBefore });
}

function sceneForObject(object) {
  return state.renderMode === "rendered" && (object.materialScene || object.materialFlatScene)
    ? (object.materialScene || object.materialFlatScene)
    : object.renderScene;
}

function nextMaterialId() {
  const used = new Set(state.materials.map((material) => material.id));
  let index = state.materials.length + 1;
  while (used.has(`material${index}`)) index += 1;
  return `material${index}`;
}

function materialForObject(object) {
  if (!object?.materialId) return null;
  return state.materials.find((material) => material.id === object.materialId) || null;
}

function createMapMaterial(preset = 'checker') {
  const material = {
    id: nextMaterialId(),
    name: preset === 'grid' ? 'Grid' : (preset === 'triplanar' ? 'Triplanar' : 'Checker'),
    kind: preset === 'triplanar' ? 'triplanar' : 'checker',
    preset,
    tileSize: 100,
    rotation: 0,
    colorA: '#5b8cff',
    colorB: '#1b2430',
    accent: '#ffb347',
  };
  state.materials.push(material);
  return material;
}

function projectedPlaneSize(object, camera) {
  if (!object || !camera) return 0;
  const [uw, uh] = object.size || [100, 100];
  const world = objectDisplayMatrix(object, camera);
  const corners = [[0, 0], [uw, 0], [uw, uh], [0, uh]]
    .map(([x, y]) => M4.transformPoint(world, x, y, 0));
  const projected = corners
    .map((point) => projectWorld(point, M4.identity(), camera))
    .filter(Boolean);
  if (projected.length < 2) return 0;
  const xs = projected.map((point) => point[0]);
  const ys = projected.map((point) => point[1]);
  return Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
}

/**
 * Size the active graph's material texture from the object it covers.
 * The graph editor owns the preview canvas, so this is also where export asks
 * for a larger texture than the viewport needs.
 */
function graphResolutionFloor(object) {
  const node = object?.graph?.nodes?.find((entry) => (
    entry.kind === 'property'
    && /^(foam resolution|minimum texture size)$/i.test(String(entry.controls?.name?.value || '').trim())
  ));
  const value = Number(node?.controls?.value?.value);
  return Number.isFinite(value) ? clamp(Math.round(value), 128, 4096) : 256;
}

function syncMaterialTextureResolution(maxSide, {
  camera = state.lastCamera,
  force = false,
  min = 256,
} = {}) {
  if (!state.graphEditor?.setTargetResolution || !state.graphTargetId || state.graphLoading) return null;
  if (!force && selectedObject()?.id !== state.graphTargetId) return null;
  const object = state.objects.find((entry) => entry.id === state.graphTargetId);
  if (!object || (!object.materialRaster && !object.materialScene)) return null;
  const projected = projectedPlaneSize(object, camera);
  if (!(projected > 0)) return null;
  // Never shrink below the texture already in use: export must not make a
  // material softer than the viewport merely because the export camera is
  // farther away.
  const current = Number(object.materialRaster?.width) || 0;
  const target = Math.max(
    current,
    graphResolutionFloor(object),
    textureSide(projected * 1.05, {
      min,
      max: Math.min(maxSide, MAX_MATERIAL_TEXTURE_SIDE),
    }),
  );
  state.graphEditor.setTargetResolution(target);
  return { object, target };
}

function ensureBakedResolution(object, target, { force = false } = {}) {
  if (!object?.baked || !object.sourceDoc || !object.imageDecoder) return false;
  const next = Math.min(MAX_EXPORT_SIDE, Math.max(128, Math.round(target)));
  const current = Number(object.bakeTarget) || 0;
  if (!force && current >= next * 0.92) return false;
  if (force && current >= next) return false;
  const baked = bakeObjectScene(object.sourceDoc, {
    decodeImage: object.imageDecoder,
    target: next,
  });
  object.renderScene = baked.scene;
  object.texture = baked.raster;
  object.bakeTarget = next;
  return true;
}

function syncBakedResolutions(maxSide, { camera = state.lastCamera } = {}) {
  if (!camera) return false;
  let changed = false;
  for (const object of state.objects) {
    if (!object.baked || !object.sourceDoc) continue;
    const projected = projectedPlaneSize(object, camera);
    if (!(projected > 0)) continue;
    const target = textureSide(projected * 1.05, { min: 512, max: maxSide });
    if (ensureBakedResolution(object, target)) changed = true;
  }
  return changed;
}

function prepareBakedForExport(camera, maxSide) {
  const restores = [];
  const targets = [];
  for (const object of state.objects) {
    if (!object.baked || !object.sourceDoc) continue;
    const projected = projectedPlaneSize(object, camera);
    if (!(projected > 0)) continue;
    const target = textureSide(projected * 1.05, { min: 512, max: maxSide });
    const before = {
      object,
      renderScene: object.renderScene,
      texture: object.texture,
      bakeTarget: object.bakeTarget,
    };
    if (ensureBakedResolution(object, target, { force: true })) {
      restores.push(before);
      targets.push({ id: object.id, target: object.bakeTarget });
    }
  }
  return {
    targets,
    restore() {
      for (const entry of restores) {
        entry.object.renderScene = entry.renderScene;
        entry.object.texture = entry.texture;
        entry.object.bakeTarget = entry.bakeTarget;
      }
    },
  };
}

function scheduleMaterialResolutionSync() {
  if (state.materialResolutionTimer) return;
  state.materialResolutionTimer = setTimeout(() => {
    state.materialResolutionTimer = null;
    syncMaterialTextureResolution(MAX_VIEW_TEXTURE_SIDE, { min: 768 });
  }, 80);
}

async function waitForMaterialResolution(object, target, timeout = 3000) {
  if (!object || !target) return false;
  const deadline = performance.now() + timeout;
  while (performance.now() < deadline) {
    const raster = object.materialRaster;
    const width = raster?.width || raster?.canvas?.width || 0;
    if (width >= Math.min(target * 0.9, 4096)) return true;
    await new Promise((resolve) => requestAnimationFrame(resolve));
  }
  return false;
}

const RENDERER_PREF_KEY = 'setpiece-renderer-mode';
const STYLE_PREF_KEY = 'setpiece-render-style-mode';
const AUTO_RENDERER_KEY = 'setpiece-renderer-auto';
const AUTO_STYLE_KEY = 'setpiece-render-style-auto';
const CONTINUOUS_PREF_KEY = 'setpiece-continuous-render';
const XRAY_OUTLINES_PREF_KEY = 'setpiece-xray-outlines';
const AUTO_CHOICE_MAX_AGE = 7 * 24 * 60 * 60 * 1000;

function persistPreference(key, value) {
  try { localStorage.setItem(key, value); } catch {}
}

function persistAutoChoice(key, mode) {
  try {
    localStorage.setItem(key, JSON.stringify({ mode, at: Date.now() }));
  } catch {}
}

function readAutoChoice(key, allowed) {
  try {
    const value = JSON.parse(localStorage.getItem(key) || 'null');
    if (!value || !allowed.includes(value.mode)) return null;
    if (!Number.isFinite(value.at) || Date.now() - value.at > AUTO_CHOICE_MAX_AGE) return null;
    return value.mode;
  } catch {
    return null;
  }
}

let webgl2Info = null;
function getWebGL2Info() {
  if (webgl2Info) return webgl2Info;
  try {
    const probe = document.createElement('canvas');
    const gl = probe.getContext('webgl2', { powerPreference: 'high-performance' });
    const debug = gl?.getExtension('WEBGL_debug_renderer_info');
    const renderer = debug ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) : null;
    webgl2Info = {
      available: Boolean(gl),
      renderer,
      software: Boolean(renderer && /swiftshader|llvmpipe|software/i.test(renderer)),
    };
  } catch {
    webgl2Info = { available: false, renderer: null, software: false };
  }
  return webgl2Info;
}
function hasWebGL2() {
  return getWebGL2Info().available;
}

function updateRendererStatus() {
  if (!rendererStatusEl) return;
  if (state.gpuPreparing || state.autoBackendBenchmarking || state.autoStyleBenchmarking) {
    rendererStatusEl.textContent = state.rendererMode === 'auto' ? 'Auto · measuring' : 'Measuring';
    return;
  }
  const backend = state.rendererEffective === 'webgpu'
    ? 'WebGPU'
    : state.rendererEffective === 'cpu' ? 'CPU' : 'WebGL2';
  const style = state.renderMode === 'rendered' ? 'Rendered' : 'Editor';
  const fps = state.liveFps ?? state.rendererInfo?.fps ?? state.styleInfo?.fps;
  const auto = state.rendererMode === 'auto' ? 'Auto · ' : '';
  let software = '';
  if (state.rendererEffective === 'webgl2' && getWebGL2Info().software) {
    software = ' · software WebGL';
  } else if (state.rendererEffective === 'webgpu' && state.sceneGPU) {
    const adapter = state.sceneGPU.measure()?.adapterInfo;
    if (adapter && /swiftshader|llvmpipe|software/i.test(
      `${adapter.vendor} ${adapter.architecture} ${adapter.description}`,
    )) software = ' · software GPU';
  }
  // Say *why* a frame was composited on the CPU: without this the status read
  // "WebGL2" while an extrusion, cube or pair of intersecting planes was
  // actually being drawn by the legacy compositor at preview quality, which is
  // what makes the artwork look soft while the camera moves.
  const fallback = state.glReason || state.gpuReason;
  const reason = fallback ? ` · ${fallback}` : '';
  rendererStatusEl.textContent = `${auto}${backend} · ${style}${fps ? ` · ${Math.round(fps)} FPS` : ''}${software}${reason}`;
}

function measureLiveFps(duration = 600) {
  // The old sampler forced full-quality frames for 400 ms, which added a
  // visible startup hitch and made changing renderer settings pause the page.
  // The frame ledger already records every real render, so derive the rate from
  // it instead of rendering extra frames.
  const now = performance.now();
  const recent = renderedFrameTimes.filter((time) => now - time <= duration);
  // On-demand rendering stops while the scene is still; do not report a
  // meaningless 2-5 FPS from a couple of trailing requests. The meter says
  // Idle in that state and only shows a rate while frames are actually drawn.
  return recent.length < 2 ? null : recent.length / (duration / 1000);
}

function scheduleLiveFps(delay = 150) {
  if (state.liveFpsPending) return;
  state.liveFpsPending = true;
  setTimeout(() => {
    state.liveFps = measureLiveFps();
    state.liveFpsPending = false;
    updateRendererStatus();
  }, delay);
}

async function ensureSceneGPU() {
  if (state.sceneGPU) return state.sceneGPU;
  if (state.gpuSupported === false) return null;
  if (state.gpuPreparing) return state.gpuPreparing;
  state.gpuPreparing = (async () => {
    try {
      state.sceneGPU = await createSceneGPURenderer(gpuCanvas);
      state.gpuSupported = true;
      state.gpuReason = null;
    } catch (error) {
      state.gpuSupported = false;
      state.gpuReason = String(error?.message || error);
      state.sceneGPU = null;
    } finally {
      state.gpuPreparing = null;
      updateRendererStatus();
    }
    return state.sceneGPU;
  })();
  return state.gpuPreparing;
}

function scheduleGpuPrepare() {
  if (state.rendererEffective !== 'webgpu' || !state.sceneGPU) return;
  if (state.gpuPrepareScheduled) return;
  state.gpuPrepareScheduled = true;
  setTimeout(() => {
    state.gpuPrepareScheduled = false;
    prepareGpuScene();
  }, 0);
}

async function prepareGpuScene({ request = true } = {}) {
  if (!state.sceneGPU) return false;
  const style = state.renderMode;
  for (const object of state.objects) {
    try {
      await state.sceneGPU.prepareObject(object, style);
    } catch (error) {
      state.gpuReason = String(error?.message || error);
    }
  }
  if (request) requestRender(1);
  updateRendererStatus();
  return true;
}

function ensureSceneGL2() {
  if (state.sceneGL2) return state.sceneGL2;
  const reason = unsupportedSceneObjectsGL2(state.objects, state.renderMode);
  if (reason) {
    state.glReason = reason;
    return null;
  }
  try {
    state.sceneGL2 = createSceneGL2Renderer(glCanvas);
    state.glReason = null;
    return state.sceneGL2;
  } catch (error) {
    state.glReason = String(error?.message || error);
    state.sceneGL2 = null;
    return null;
  }
}

function scheduleGL2Prepare() {
  if (state.rendererEffective !== 'webgl2' || !state.sceneGL2) return;
  if (state.glPrepareScheduled || state.glPreparePromise) return;
  state.glPrepareScheduled = true;
  setTimeout(() => {
    state.glPrepareScheduled = false;
    prepareGL2Scene();
  }, 0);
}

async function prepareGL2Scene({ request = true } = {}) {
  if (!state.sceneGL2) return false;
  if (state.glPreparePromise) return state.glPreparePromise;
  const style = state.renderMode;
  state.glPreparePromise = (async () => {
    for (const object of state.objects) {
      try {
        object.animationPadding = animationPaddingFor(object);
        await state.sceneGL2.prepareObject(object, style, { padding: object.animationPadding });
      } catch (error) {
        state.glReason = String(error?.message || error);
      }
    }
    if (request) requestRender(1);
    updateRendererStatus();
    return true;
  })();
  try {
    return await state.glPreparePromise;
  } finally {
    state.glPreparePromise = null;
  }
}

function applyRendererEffective(mode) {
  const next = mode === 'webgpu' ? 'webgpu' : (mode === 'cpu' ? 'cpu' : 'webgl2');
  state.rendererEffective = next;
  state.cpuRenderer = next === 'cpu';
  if (next === 'cpu') {
    // The water frame loop is a WebGL2 mesh path; stop it and let Rendered
    // style use the flat CPU material raster instead.
    state.waterRenderActive = false;
  } else if (state.renderMode === 'rendered'
    && state.objects.some((object) => hasMaterialDisplacement(object) || object.materialTopTexture)) {
    state.waterRenderActive = true;
    startWaterFrameLoop();
  }
  if (gpuCanvas) gpuCanvas.hidden = next !== 'webgpu';
  if (glCanvas) glCanvas.hidden = next !== 'webgl2';
  if (overlayCanvas) overlayCanvas.hidden = next === 'cpu';
  state.last = null;
  if (next === 'webgl2') {
    ensureSceneGL2();
    prepareGL2Scene();
  }
  if (next === 'webgpu') {
    ensureSceneGPU().then((gpu) => {
      if (!gpu) {
        if (state.rendererEffective === 'webgpu') {
          state.rendererEffective = 'webgl2';
          if (gpuCanvas) gpuCanvas.hidden = true;
          requestRender(1);
        }
        updateRendererStatus();
        return;
      }
      if (state.rendererEffective === 'webgpu') prepareGpuScene();
      requestRender(1);
    });
  }
  requestRender(1);
  updateRendererStatus();
}

function setRendererPreference(mode) {
  state.rendererMode = mode === 'webgpu' || mode === 'webgl2' || mode === 'cpu' ? mode : 'auto';
  if (rendererModeSelect) rendererModeSelect.value = state.rendererMode;
  persistPreference(RENDERER_PREF_KEY, state.rendererMode);
  if (state.rendererMode === 'auto') {
    chooseRendererAuto();
  } else {
    applyRendererEffective(state.rendererMode);
    if (state.renderStyleMode === 'auto') chooseStyleAuto();
    else scheduleLiveFps();
  }
}

async function measureFrameTime(draw, runs = 3) {
  try {
    await draw();
  } catch {
    return Infinity;
  }
  const times = [];
  for (let index = 0; index < runs; index++) {
    const started = performance.now();
    try {
      await draw();
    } catch {
      return Infinity;
    }
    times.push(performance.now() - started);
  }
  times.sort((a, b) => a - b);
  return Math.max(0.01, times[Math.floor(times.length / 2)]);
}

async function benchmarkRenderer(mode) {
  const previous = state.rendererEffective;
  const previousCpu = state.cpuRenderer;
  state.rendererEffective = mode;
  state.cpuRenderer = mode === 'cpu';
  if (gpuCanvas) gpuCanvas.hidden = mode !== 'webgpu';
  try {
    if (mode === 'webgpu') {
      // Reject before creating a device or compiling shaders. A cube/material
      // scene cannot use WebGPU; doing the full init first then returning 0
      // added seconds to startup.
      if (unsupportedSceneObjects(state.objects, state.renderMode)) return 0;
      if (!(await ensureSceneGPU())) return 0;
      const support = state.sceneGPU.supportsObjects(state.objects, state.renderMode);
      if (!support.ok) return 0;
      await prepareGpuScene({ request: false });
      if (!renderWebGPU(1)) return 0;
      await state.sceneGPU.flush();
    } else if (mode === 'webgl2' && !unsupportedSceneObjectsGL2(state.objects, state.renderMode)) {
      if (!ensureSceneGL2()) return 0;
      await prepareGL2Scene({ request: false });
      if (!renderWebGL2Retained(1)) return 0;
    } else {
      renderLegacy(1);
    }
    const frameMs = await measureFrameTime(async () => {
      if (mode === 'webgpu') {
        if (!renderWebGPU(1)) throw new Error('webgpu-unsupported');
        await state.sceneGPU.flush();
      } else if (mode === 'webgl2' && !unsupportedSceneObjectsGL2(state.objects, state.renderMode)) {
        if (!renderWebGL2Retained(1)) throw new Error('webgl2-retained-unsupported');
      } else {
        renderLegacy(1);
      }
    });
    return Number.isFinite(frameMs) ? 1000 / frameMs : 0;
  } catch {
    return 0;
  } finally {
    state.rendererEffective = previous;
    state.cpuRenderer = previousCpu;
    if (gpuCanvas) gpuCanvas.hidden = previous !== 'webgpu';
    if (glCanvas) glCanvas.hidden = previous !== 'webgl2';
  }
}

async function chooseRendererAuto() {
  if (state.autoBackendBenchmarking) return;
  state.autoBackendBenchmarking = true;
  updateRendererStatus();
  try {
    const materials = hasMaterialObjects();
    if (!hasWebGL2() && materials) {
      // The water mesh needs WebGL2. A material-free WebGPU scene is still a
      // better fallback than CPU; a cube/material scene cannot use WebGPU, so
      // CPU is the only live path left.
      const gpuReason = unsupportedSceneObjects(state.objects, state.renderMode);
      if (!gpuReason) {
        const gpuFps = await benchmarkRenderer('webgpu');
        if (gpuFps > 0) {
          state.rendererInfo = { cpu: 0, webgl2: 0, webgpu: gpuFps, fps: gpuFps };
          applyRendererEffective('webgpu');
          persistAutoChoice(AUTO_RENDERER_KEY, 'webgpu');
          return;
        }
      }
      state.rendererInfo = { cpu: 0, webgl2: 0, webgpu: 0, fps: 0, reason: 'no-webgl2' };
      applyRendererEffective('cpu');
      persistAutoChoice(AUTO_RENDERER_KEY, 'cpu');
      return;
    }
    // benchmarkRenderer already warms once and then takes a median; the old
    // extra warm pass ran every backend twice and doubled startup time.
    const webglFps = await benchmarkRenderer('webgl2');
    const webgpuReason = unsupportedSceneObjects(state.objects, state.renderMode);
    const webgpuFps = webgpuReason ? 0 : await benchmarkRenderer('webgpu');
    // CPU and WebGL2 execute the same code without materials. With materials,
    // WebGL2 is the only backend with the live water mesh, so do not spend a
    // full benchmark pass on CPU and do not auto-degrade to it.
    const cpuFps = materials ? null : webglFps;
    let winner = 'webgl2';
    let bestFps = webglFps;
    if (webgpuFps > 0 && webgpuFps > bestFps * 1.05) {
      winner = 'webgpu';
      bestFps = webgpuFps;
    }
    if (!materials && cpuFps > bestFps * 1.05) {
      winner = 'cpu';
      bestFps = cpuFps;
    }
    state.rendererInfo = {
      cpu: cpuFps,
      webgl2: webglFps,
      webgpu: webgpuFps,
      fps: bestFps,
      reason: webgpuReason || null,
    };
    applyRendererEffective(winner);
    persistAutoChoice(AUTO_RENDERER_KEY, winner);
    if (state.renderStyleMode !== 'auto') scheduleLiveFps();
  } finally {
    state.autoBackendBenchmarking = false;
    updateRendererStatus();
  }
  if (state.renderStyleMode === 'auto') chooseStyleAuto();
}

async function benchmarkStyle(mode) {
  const previous = state.renderMode;
  applyRenderMode(mode, { request: false });
  try {
    if (!await prepareGpuSceneIfNeeded({ request: false })) return 0;
    if (state.rendererEffective === 'webgpu') {
      if (!renderWebGPU(1)) return 0;
      await state.sceneGPU.flush();
    } else {
      renderLegacy(1);
    }
    const frameMs = await measureFrameTime(async () => {
      if (state.rendererEffective === 'webgpu') {
        if (!renderWebGPU(1)) throw new Error('webgpu-unsupported');
        await state.sceneGPU.flush();
      } else {
        renderLegacy(1);
      }
    });
    return Number.isFinite(frameMs) ? 1000 / frameMs : 0;
  } catch {
    return 0;
  } finally {
    applyRenderMode(previous, { request: false });
  }
}

async function prepareGpuSceneIfNeeded({ request = true } = {}) {
  if (state.rendererEffective !== 'webgpu') return true;
  if (!state.sceneGPU) return false;
  await prepareGpuScene({ request });
  return true;
}

function hasMaterialObjects() {
  return state.objects.some((object) => (
    object.kind === 'cube'
    || object.materialScene
    || object.materialFlatScene
    || object.materialRaster
    || object.materialSideScene
    || hasMaterialDisplacement(object)
  ));
}

async function chooseStyleAuto() {
  if (state.autoStyleBenchmarking) return;
  // Editor and Rendered are identical for a scene with no material graph or
  // cube, so measuring them only adds noise. Choose Editor and keep the live
  // FPS readout for the status line.
  if (!hasMaterialObjects()) {
    state.styleInfo = { editor: null, rendered: null, fps: null, reason: 'no-material' };
    applyRenderMode('editor');
    persistAutoChoice(AUTO_STYLE_KEY, 'editor');
    scheduleLiveFps();
    updateRendererStatus();
    return;
  }
  state.autoStyleBenchmarking = true;
  updateRendererStatus();
  try {
    // benchmarkStyle warms its own target; measuring each style twice made the
    // startup benchmark twice as long as necessary.
    const editorFps = await benchmarkStyle('editor');
    const renderedFps = await benchmarkStyle('rendered');
    const useRendered = renderedFps > 0 && renderedFps > editorFps * 1.10;
    state.styleInfo = { editor: editorFps, rendered: renderedFps, fps: useRendered ? renderedFps : editorFps };
    applyRenderMode(useRendered ? 'rendered' : 'editor');
    persistAutoChoice(AUTO_STYLE_KEY, state.renderMode);
    scheduleLiveFps();
  } finally {
    state.autoStyleBenchmarking = false;
    updateRendererStatus();
  }
}

function scheduleAutoBenchmark(delay = 2500) {
  if (state.rendererMode !== 'auto' && state.renderStyleMode !== 'auto') return;
  if (state.autoBenchmarkTimer) clearTimeout(state.autoBenchmarkTimer);
  state.autoBenchmarkTimer = setTimeout(() => {
    state.autoBenchmarkTimer = null;
    if (document.visibilityState === 'hidden' || state.dragging || state.modal || state.graphLoading) {
      scheduleAutoBenchmark(900);
      return;
    }
    const run = () => {
      if (state.dragging || state.modal) {
        scheduleAutoBenchmark(900);
        return;
      }
      if (state.rendererMode === 'auto') chooseRendererAuto();
      else if (state.renderStyleMode === 'auto') chooseStyleAuto();
    };
    if ('requestIdleCallback' in window) requestIdleCallback(run, { timeout: 4000 });
    else run();
  }, delay);
}

function loadRendererPreferences() {
  let storedRenderer = null;
  let storedStyle = null;
  try {
    storedRenderer = localStorage.getItem(RENDERER_PREF_KEY);
    storedStyle = localStorage.getItem(STYLE_PREF_KEY);
    if (storedRenderer === 'auto' || storedRenderer === 'webgl2' || storedRenderer === 'webgpu' || storedRenderer === 'cpu') {
      state.rendererMode = storedRenderer;
    }
    if (storedStyle === 'auto' || storedStyle === 'editor' || storedStyle === 'rendered') {
      state.renderStyleMode = storedStyle;
    }
    state.autoRendererDefault = readAutoChoice(AUTO_RENDERER_KEY, ['cpu', 'webgl2', 'webgpu']);
    state.autoStyleDefault = readAutoChoice(AUTO_STYLE_KEY, ['editor', 'rendered']);
    state.continuousRender = localStorage.getItem(CONTINUOUS_PREF_KEY) === 'on';
    state.xrayOutlines = localStorage.getItem(XRAY_OUTLINES_PREF_KEY) !== 'off';
  } catch {}
  // Screenshot and regression harnesses run headless and read pixels from the
  // 2D canvas. Keep their reference deterministic; the interactive app still
  // defaults to Auto (and the renderer check sets Auto explicitly).
  if (HEADLESS_RENDER) {
    if (!storedRenderer) state.rendererMode = 'webgl2';
    if (!storedStyle) state.renderStyleMode = 'editor';
  }
  if (rendererModeSelect) rendererModeSelect.value = state.rendererMode;
  if (renderStyleModeSelect) renderStyleModeSelect.value = state.renderStyleMode;
  if (continuousRenderToggle) continuousRenderToggle.checked = state.continuousRender;
  if (xrayOutlinesToggle) xrayOutlinesToggle.checked = state.xrayOutlines !== false;
}

function applyRenderMode(mode, { request = true } = {}) {
  state.renderMode = mode === "rendered" ? "rendered" : "editor";
  for (const button of renderModeGroup.querySelectorAll("button")) {
    button.setAttribute("aria-pressed", String(button.dataset.render === state.renderMode));
  }
  if (state.renderMode === "rendered") ensureSelectedMaterial();
  scheduleMaterialResolutionSync();
  refreshGraphLightingContext();
  if (request) requestRender(1);
  updateRendererStatus();
}

function setRenderMode(mode) {
  state.renderStyleMode = mode === "rendered" ? "rendered" : "editor";
  if (renderStyleModeSelect) renderStyleModeSelect.value = state.renderStyleMode;
  persistPreference(STYLE_PREF_KEY, state.renderStyleMode);
  applyRenderMode(state.renderStyleMode);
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
  delete object.materialFlatScene;
  delete object.materialOffsetExpression;
  delete object.materialHeightExpression;
  delete object.materialEmission;
  delete object.materialRoughness;
  delete object.materialMetallic;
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
  const stride = Math.max(1, Math.floor(count / 16384));
  let sampled = 0;
  for (let index = 0; index < data.length; index += 4 * stride) {
    sampled += 1;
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
  return { color, alpha: alphaKey == null ? alpha / Math.max(1, sampled) : alphaKey / 10 };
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

function createTexturedMeshRenderer(targetCanvas = null) {
  const canvas = targetCanvas || document.createElement("canvas");
  const gl = canvas.getContext("webgl2", { alpha: true, premultipliedAlpha: false, preserveDrawingBuffer: false, antialias: false, depth: false, stencil: false, powerPreference: 'high-performance' });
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

  const buildProgram = (offsetExpression, heightExpression) => {
    const legacy = heightExpression || "0.5";
    const positionCode = offsetExpression
      ? `vec3 offset = (${offsetExpression}) * vec3(100.0);
        offset.z *= mix(1.0, edge, u_edge_fade);
        vec2 position = a_position + a_dx * offset.x + a_dy * offset.y + a_dz * offset.z;`
      : `float height = clamp(${legacy}, 0.0, 1.0);
        height = mix(0.5, height, edge);
        vec2 position = a_position + a_dz * ((height - 0.5) * u_amplitude);`;
    const vertex = compile(gl.VERTEX_SHADER, `#version 300 es
      in vec2 a_position;
      in vec2 a_uv;
      in vec2 a_dx;
      in vec2 a_dy;
      in vec2 a_dz;
      uniform vec2 u_resolution;
      uniform vec2 u_offset;
      uniform vec2 u_uv_scale;
      uniform float u_time;
      uniform float u_amplitude;
      uniform float u_edge_fade;
      out vec2 v_uv;
      void main() {
        vec2 rawUv = a_uv;
        vec2 uv = rawUv * u_uv_scale;
        float edge = smoothstep(0.0, 0.15, rawUv.x) * smoothstep(0.0, 0.15, rawUv.y)
          * smoothstep(0.0, 0.15, 1.0 - rawUv.x) * smoothstep(0.0, 0.15, 1.0 - rawUv.y);
        ${positionCode}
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
      dx: gl.getAttribLocation(program, "a_dx"),
      dy: gl.getAttribLocation(program, "a_dy"),
      dz: gl.getAttribLocation(program, "a_dz"),
      resolution: gl.getUniformLocation(program, "u_resolution"),
      offset: gl.getUniformLocation(program, "u_offset"),
      uvScale: gl.getUniformLocation(program, "u_uv_scale"),
      time: gl.getUniformLocation(program, "u_time"),
      amplitude: gl.getUniformLocation(program, "u_amplitude"),
      edgeFade: gl.getUniformLocation(program, "u_edge_fade"),
      sampler: gl.getUniformLocation(program, "u_texture"),
    };
    return true;
  };

  return {
    render(triangles, source, width, height, offsetExpression, heightExpression, time, amplitude, offsetX, offsetY, textureVersion, uvScaleX, uvScaleY, clear = true, edgeFade = 0) {
      const key = `${offsetExpression || ""}|${heightExpression || ""}`;
      if (programKey !== key) {
        if (!buildProgram(offsetExpression, heightExpression)) return null;
        programKey = key;
      }
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
      }
      gl.viewport(0, 0, width, height);
      if (clear) {
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);
      }
      const data = new Float32Array(triangles.length * 30);
      let offset = 0;
      for (const triangle of triangles) {
        for (const point of triangle.points) {
          data[offset++] = point.x;
          data[offset++] = point.y;
          data[offset++] = point.u;
          data[offset++] = point.v;
          data[offset++] = point.dx[0];
          data[offset++] = point.dx[1];
          data[offset++] = point.dy[0];
          data[offset++] = point.dy[1];
          data[offset++] = point.dz[0];
          data[offset++] = point.dz[1];
        }
      }
      gl.useProgram(program);
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
      gl.enableVertexAttribArray(locations.position);
      gl.vertexAttribPointer(locations.position, 2, gl.FLOAT, false, 40, 0);
      gl.enableVertexAttribArray(locations.uv);
      gl.vertexAttribPointer(locations.uv, 2, gl.FLOAT, false, 40, 8);
      gl.enableVertexAttribArray(locations.dx);
      gl.vertexAttribPointer(locations.dx, 2, gl.FLOAT, false, 40, 16);
      gl.enableVertexAttribArray(locations.dy);
      gl.vertexAttribPointer(locations.dy, 2, gl.FLOAT, false, 40, 24);
      gl.enableVertexAttribArray(locations.dz);
      gl.vertexAttribPointer(locations.dz, 2, gl.FLOAT, false, 40, 32);
      gl.uniform2f(locations.resolution, width, height);
      gl.uniform2f(locations.offset, offsetX, offsetY);
      gl.uniform2f(locations.uvScale, uvScaleX, uvScaleY);
      gl.uniform1f(locations.time, time);
      gl.uniform1f(locations.amplitude, amplitude);
      gl.uniform1f(locations.edgeFade, edgeFade);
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
    canvas,
  };
}

let texturedMeshRenderer;
function getTexturedMeshRenderer() {
  if (texturedMeshRenderer === undefined) texturedMeshRenderer = createTexturedMeshRenderer();
  return texturedMeshRenderer;
}

let waterOverlayRenderer;
function getWaterOverlayRenderer() {
  if (!waterCanvas) return null;
  if (waterOverlayRenderer === undefined) {
    waterOverlayRenderer = createTexturedMeshRenderer(waterCanvas);
  }
  return waterOverlayRenderer;
}

function drawTexturedTriangle(context, texture, a, b, c, texWidth, texHeight) {
  const au = a.u * texWidth;
  const av = a.v * texHeight;
  const bu = b.u * texWidth;
  const bv = b.v * texHeight;
  const cu = c.u * texWidth;
  const cv = c.v * texHeight;
  const dx1 = bu - au;
  const dy1 = bv - av;
  const dx2 = cu - au;
  const dy2 = cv - av;
  const determinant = dx1 * dy2 - dx2 * dy1;
  if (Math.abs(determinant) < 1e-6) return;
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

function updateMaterialQuadTexture(object, image) {
  let canvas = object.materialQuadTexture;
  if (!canvas) {
    canvas = document.createElement('canvas');
    object.materialQuadTexture = canvas;
  }
  const width = image.width || 0;
  const height = image.height || 0;
  if (!width || !height) return canvas;
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  const context = canvas.getContext('2d');
  context.clearRect(0, 0, width, height);
  if (image.canvas) {
    context.drawImage(image.canvas, 0, 0, width, height);
  } else if (image.data) {
    context.putImageData(new ImageData(image.data, width, height), 0, 0);
  }
  object.materialQuadTextureVersion = object.materialTextureVersion || 0;
  object.materialQuadUpdatedAt = performance.now();
  return canvas;
}

function texturedQuadTexture(object, raster) {
  const version = object.materialTextureVersion || 0;
  if (object.materialQuadTexture && object.materialQuadTextureVersion === version) {
    return object.materialQuadTexture;
  }
  if (raster?.data) {
    return updateMaterialQuadTexture(object, raster);
  }
  // During a drag the preview callback refreshes the canvas while the WebGL
  // source is still current; outside that window use the last copy.
  return object.materialQuadTexture || null;
}

function drawTexturedTopQuad(context, object, entry, camera, raster) {
  const texture = texturedQuadTexture(object, raster);
  if (!texture) return false;
  const size = 100;
  const corners = [[0, 0], [size, 0], [size, size], [0, size]];
  const points = [];
  for (const [x, y] of corners) {
    const world = M4.transformPoint(entry.root, x, y, 0);
    const view = M4.transform(camera.view, world[0], world[1], world[2]);
    const projected = camera.projectView(view[0], view[1], view[2]);
    if (!projected || !Number.isFinite(projected[0]) || !Number.isFinite(projected[1])) return false;
    points.push({ x: projected[0], y: projected[1], u: x / size, v: y / size });
  }
  drawTexturedTriangle(context, texture, points[0], points[1], points[2], texture.width, texture.height);
  drawTexturedTriangle(context, texture, points[0], points[2], points[3], texture.width, texture.height);
  return true;
}

function drawTexturedTopMesh(context, object, entry, camera, raster, offsetExpression, heightExpression, quality = 1, options = {}) {
  if (!offsetExpression && !heightExpression) return;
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
  const edgeFade = entry.object.kind === 'cube' ? 1 : 0;
  const projectLocal = (x, y, z) => {
    const world = M4.transformPoint(entry.root, x, y, z);
    const view = M4.transform(camera.view, world[0], world[1], world[2]);
    const projected = camera.projectView(view[0], view[1], view[2]);
    return { projected, z: view[2] };
  };
  const points = [];
  for (let iy = 0; iy <= segments; iy++) {
    points[iy] = [];
    for (let ix = 0; ix <= segments; ix++) {
      const x = (ix / segments) * size;
      const y = (iy / segments) * size;
      const base = projectLocal(x, y, 0);
      const px = projectLocal(x + 1, y, 0);
      const py = projectLocal(x, y + 1, 0);
      const pz = projectLocal(x, y, 1);
      points[iy][ix] = {
        x: base.projected[0],
        y: base.projected[1],
        z: base.z,
        u: ix / segments,
        v: iy / segments,
        dx: [px.projected[0] - base.projected[0], px.projected[1] - base.projected[1]],
        dy: [py.projected[0] - base.projected[0], py.projected[1] - base.projected[1]],
        dz: [pz.projected[0] - base.projected[0], pz.projected[1] - base.projected[1]],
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
  const meshRenderer = options.renderer || getTexturedMeshRenderer();
  if (meshRenderer) {
    if (options.overlay) {
      // Draw straight into the transparent overlay canvas. No WebGL-to-2D
      // drawImage means the displaced surface can stay live at full preview
      // quality without the readback stall.
      return meshRenderer.render(
        triangles,
        texture,
        options.width || context.canvas.width,
        options.height || context.canvas.height,
        offsetExpression,
        heightExpression,
        performance.now() / 1000,
        amplitude,
        0,
        0,
        object.materialTextureVersion || 0,
        ...decompose(entry.object.matrix).scale.slice(0, 2),
        options.clear !== false,
        edgeFade,
      );
    }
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
    // WebGL canvas -> 2D canvas readback is the expensive part of the water
    // surface on software GPUs and can stall hardware too. Rasterise the mesh
    // at a bounded internal size and scale that surface over the projected
    // rectangle; wave geometry is smooth, so 384 px is visually sufficient.
    const requestedMeshSide = object.materialMeshMaxSide || 512;
    // A preview at 0.2 quality must not request a 512/1024 px mesh surface;
    // that made the water both expensive and inconsistent with the rest of the
    // preview. At quality 1 (fast machines) the full surface is used.
    let previewCap = quality < 0.99
      ? Math.max(256, Math.round(requestedMeshSide * quality))
      : requestedMeshSide;
    // The WebGL-to-2D surface transfer is the part that scales worst on a
    // moving camera. Cap it while dragging; the idle surface can use the full
    // 512-1024 adaptive resolution.
    if (state.dragging) previewCap = Math.min(previewCap, 384);
    const MESH_MAX_SIDE = Math.min(requestedMeshSide, previewCap);
    const meshScale = Math.min(1, MESH_MAX_SIDE / Math.max(width, height));
    const meshWidth = Math.max(1, Math.round(width * meshScale));
    const meshHeight = Math.max(1, Math.round(height * meshScale));
    const meshTriangles = meshScale === 1 ? triangles : triangles.map((triangle) => ({
      depth: triangle.depth,
      points: triangle.points.map((point) => ({
        ...point,
        x: (point.x - x) * meshScale,
        y: (point.y - y) * meshScale,
        dx: [point.dx[0] * meshScale, point.dx[1] * meshScale],
        dy: [point.dy[0] * meshScale, point.dy[1] * meshScale],
        dz: [point.dz[0] * meshScale, point.dz[1] * meshScale],
      })),
    }));
    const surface = meshRenderer.render(
      meshTriangles,
      texture,
      meshWidth,
      meshHeight,
      offsetExpression,
      heightExpression,
      performance.now() / 1000,
      amplitude * meshScale,
      meshScale === 1 ? x : 0,
      meshScale === 1 ? y : 0,
      object.materialTextureVersion || 0,
      ...decompose(entry.object.matrix).scale.slice(0, 2),
      true,
      edgeFade,
    );
    if (surface) {
      context.drawImage(surface, x, y, width, height);
      return;
    }
  }
  context.save();
  context.imageSmoothingEnabled = true;
  for (const triangle of triangles) {
    const [a, b, c] = triangle.points;
    if (![a.x, a.y, b.x, b.y, c.x, c.y].every(Number.isFinite)) continue;
    drawTexturedTriangle(context, texture, a, b, c, raster.width, raster.height);
  }
  context.restore();
}


function buildGraphSurfaceScene(relief) {
  const href = "graph-material";
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" viewBox="0 0 100 100"><image href="${href}" x="0" y="0" width="100" height="100" preserveAspectRatio="none"/></svg>`;
  try {
    return buildScene(parseSvg(svg), {
      viewMatrix: [1, 0, 0, 1, 0, 0],
      space: "user",
      decodeImage: (key) => (key === href ? relief : null),
    });
  } catch (error) {
    console.error('flat material scene failed', error);
    return null;
  }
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
    const hadMaterial = Boolean(object.materialRaster);
    const nextHeightExpression = image.heightExpression || null;
    const nextOffsetExpression = image.offsetExpression || null;
    const heightChanged = object.materialHeightExpression !== nextHeightExpression
      || object.materialOffsetExpression !== nextOffsetExpression;
    const displaced = Boolean(nextHeightExpression || nextOffsetExpression);
    object.materialRaster = image;
    object.materialHeight = null;
    object.materialHeightExpression = nextHeightExpression;
    object.materialOffsetExpression = nextOffsetExpression;
    object.materialEmission = Array.isArray(image.emissionColor)
      ? image.emissionColor.slice(0, 3)
      : [0, 0, 0];
    if (!hadMaterial || heightChanged) {
      // A new graph or a newly displaced surface needs its full mesh again;
      // animated raster ticks keep the adaptive resolution chosen below.
      object.materialMeshMaxSide = 512;
      object.materialMeshGraceUntil = performance.now() + 1200;
      object.materialMeshSlowCount = 0;
      object.materialMeshFastCount = 0;
    }
    const nextWaveHeight = Number(image.waveHeight);
    object.materialWaveHeight = Number.isFinite(nextWaveHeight) ? nextWaveHeight : 20;
    const nextWaterOpacity = image.waterOpacity == null ? null : image.waterOpacity;
    // The side colour is resampled at most once a second, but an opacity edit
    // must take effect immediately: invalidate the cached sample when it
    // changes, rather than waiting for the sampler's timer.
    const opacityChanged = object.materialWaterOpacity !== nextWaterOpacity;
    object.materialWaterOpacity = nextWaterOpacity;
    object.materialTopTexture = image.canvas || null;
    object.materialTextureVersion = (object.materialTextureVersion || 0) + 1;
    // Do not read the WebGL material surface back on every 10 Hz tick. The
    // textured-quad fallback refreshes its 2D copy lazily and only while it is
    // actually drawing a drag preview.
    const now = performance.now();
    const quadInterval = state.dragging ? 150 : 250;
    const quadDue = !object.materialQuadUpdatedAt
      || now - object.materialQuadUpdatedAt >= quadInterval;
    if (state.dragging && quadDue && (image.canvas || image.data)) {
      updateMaterialQuadTexture(object, image);
    } else if (!state.dragging && object.materialQuadTextureVersion !== object.materialTextureVersion) {
      object.materialQuadTextureVersion = null;
    }
    if (object.kind === "shape" || object.kind === "cube") {
      const now = performance.now();
      if (opacityChanged) object.materialSideSample = null;
      if (!object.materialSideSample || now - (object.materialSideSampleAt || 0) > 1000) {
        let sampledSide;
        if (image.waterColor) {
          // The water shader already tells us its base colour. Reading it back
          // from the WebGL canvas forced a full-surface GPU readback once a
          // second (hundreds of ms under software WebGL) just to average it.
          const rgb = parseColor(image.waterColor);
          sampledSide = { color: rgb ? rgb.slice(0, 3).map((value) => Math.round(value * 255)) : [0, 147, 255], alpha: 1 };
        } else if (image.flatData?.data) {
          sampledSide = averageRasterColor(image.flatData);
        } else if (image.data) {
          sampledSide = averageRasterColor(image);
        } else if (image.centerColor) {
          const rgb = parseColor(image.centerColor);
          sampledSide = {
            color: rgb ? rgb.slice(0, 3).map((value) => Math.round(value * 255)) : [78, 163, 224],
            alpha: Number.isFinite(image.centerAlpha) ? image.centerAlpha : 0.6,
          };
        } else {
          sampledSide = { color: [0, 147, 255], alpha: 0.6 };
        }
        object.materialSideSample = object.materialWaterOpacity == null
          ? sampledSide
          : { ...sampledSide, alpha: object.materialWaterOpacity };
        object.materialSideSampleAt = now;
      }
      const side = object.materialSideSample;
      const sideSignature = `${side.color.join(',')}|${side.alpha.toFixed(3)}`;
      if (object.materialSideSignature !== sideSignature) {
        object.materialSideScene = buildSideMaterial(null, side);
        object.materialSideSignature = sideSignature;
        object.materialSideVersion = (object.materialSideVersion || 0) + 1;
      }
      if (!displaced) {
        let sceneRaster = relief;
        if (!sceneRaster?.data && sceneRaster?.canvas) {
          const snap = document.createElement('canvas');
          snap.width = sceneRaster.canvas.width;
          snap.height = sceneRaster.canvas.height;
          const snapCtx = snap.getContext('2d', { willReadFrequently: true });
          snapCtx.drawImage(sceneRaster.canvas, 0, 0);
          const pixels = snapCtx.getImageData(0, 0, snap.width, snap.height);
          sceneRaster = { width: snap.width, height: snap.height, data: pixels.data };
        }
        object.materialDoc = parseSvg(`<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" viewBox="0 0 100 100"><image href="graph-material" x="0" y="0" width="100" height="100" preserveAspectRatio="none"/></svg>`);
        object.materialScene = buildGraphSurfaceScene(sceneRaster);
        object.materialFlatScene = null;
      } else {
        object.materialScene = null;
        object.materialDoc = null;
        // The graph also supplies a small CPU evaluation of the same surface.
        // Use it as a flat animated texture when the live top mesh is disabled.
        // Keep the previous flat scene on previews that only carried the WebGL
        // surface; otherwise the fallback flickers back to a solid colour.
        if (image.flatData) {
          object.materialFlatScene = buildGraphSurfaceScene({
            width: image.flatData.width,
            height: image.flatData.height,
            data: image.flatData.data,
          });
        }
      }
    } else {
      delete object.materialSideScene;
    }
    state.waterRenderActive = displaced;
    if (state.waterRenderActive) startWaterFrameLoop();
    scheduleMaterialResolutionSync();
    // Material ticks are 10 Hz. They must not enqueue a full-resolution frame
    // while the water loop is running at a reduced preview quality.
    requestRender(
      state.dragging
        ? state.dragQuality
        : (state.waterRenderActive ? waterQuality : 1),
    );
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

const cubeFaceResources = new Map();

function cubeFaceResource(fill) {
  let resource = cubeFaceResources.get(fill);
  if (!resource) {
    const source = `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" viewBox="0 0 100 100"><rect width="100" height="100" fill="${fill}"/></svg>`;
    const doc = parseSvg(source);
    resource = { doc, scene: buildScene(doc, { viewMatrix: [1, 0, 0, 1, 0, 0], space: "user" }) };
    cubeFaceResources.set(fill, resource);
  }
  return resource;
}

function createCubeFace(fill, rotation, offset = 50, scale = [1, 1, 1]) {
  const { doc, scene } = cubeFaceResource(fill);
  return {
    doc,
    scene,
    fill,
    size: [100, 100],
    matrix: M4.multiply(
      rotation,
      M4.multiply(M4.translate(0, 0, offset), M4.scale(scale[0], scale[1], 1)),
    ),
  };
}

function createCubeFaces(size, colors = {}) {
  const [w, h, d] = size;
  return {
    front: createCubeFace(colors.front || '#4e8caa', CUBE_ROTATIONS.front, d / 2, [w / 100, h / 100, 1]),
    back: createCubeFace(colors.back || colors.front || '#4e8caa', CUBE_ROTATIONS.back, d / 2, [w / 100, h / 100, 1]),
    left: createCubeFace(colors.left || colors.front || '#4e8caa', CUBE_ROTATIONS.left, w / 2, [d / 100, h / 100, 1]),
    right: createCubeFace(colors.right || colors.front || '#4e8caa', CUBE_ROTATIONS.right, w / 2, [d / 100, h / 100, 1]),
    top: createCubeFace(colors.top || colors.front || '#4e8caa', CUBE_ROTATIONS.top, h / 2, [w / 100, d / 100, 1]),
    bottom: createCubeFace(colors.bottom || colors.front || '#4e8caa', CUBE_ROTATIONS.bottom, h / 2, [w / 100, d / 100, 1]),
  };
}

const CUBE_ROTATIONS = {
  front: M4.identity(),
  back: M4.rotateY(180),
  left: M4.rotateY(-90),
  right: M4.rotateY(90),
  top: M4.rotateX(-90),
  bottom: M4.rotateX(90),
};
const CUBE_SIDES = Object.keys(CUBE_ROTATIONS);
const EXTRUSION_SIDE_FILL = '#7f8792';
let extrusionSideResource = null;

function extrusionSideResources() {
  if (!extrusionSideResource) {
    const source = `<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1" viewBox="0 0 1 1"><rect width="1" height="1" fill="${EXTRUSION_SIDE_FILL}"/></svg>`;
    const doc = parseSvg(source);
    extrusionSideResource = {
      doc,
      scene: buildScene(doc, { viewMatrix: [1, 0, 0, 1, 0, 0], space: 'user' }),
    };
  }
  return extrusionSideResource;
}

function cross3(a, b) {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function vectorContours(object) {
  const [uw, uh] = object.size || [100, 100];
  let complex = false;
  let fillCount = 0;
  let imageBounds = null;
  const polygons = [];
  try {
    const commands = compileScene(object.scene).commands;
    for (const command of commands) {
      if (command.op === 'layer') {
        if (command.clip || command.mask || command.filter) complex = true;
        continue;
      }
      if (command.op === 'image') {
        // Embedded rasters can be reference/background art. Keep their drawn
        // pixels out of the vector contour set; if no vector fill covers the
        // visible artwork the alpha fallback below still handles it. Remember
        // their union bounds so a vector contour cannot silently omit them.
        if (Array.isArray(command.bounds)) {
          imageBounds = imageBounds || [Infinity, Infinity, -Infinity, -Infinity];
          imageBounds[0] = Math.min(imageBounds[0], command.bounds[0]);
          imageBounds[1] = Math.min(imageBounds[1], command.bounds[1]);
          imageBounds[2] = Math.max(imageBounds[2], command.bounds[2]);
          imageBounds[3] = Math.max(imageBounds[3], command.bounds[3]);
        }
        continue;
      }
      if (command.op !== 'fill' || !(command.opacity > 0)) continue;
      fillCount += 1;
      const flattened = flattenSubpaths(command.segments, command.subpaths, 0.05);
      for (const polygon of flattened) {
        if (polygon.points.length >= 3) polygons.push(polygon.points);
      }
    }
  } catch {
    return null;
  }
  // A single fill is a genuine path silhouette, so use its exact subpaths.
  // Disjoint fills also keep their exact paths. Overlapping fills (fill + stroke
  // output, or composite artwork) need a union; tracing the alpha mask gives
  // that outer silhouette instead of extruding every internal overlap as its
  // own wall.
  if (complex || !polygons.length) return null;
  if (fillCount > 1) {
    const areas = polygons.map((points) => {
      let area = 0;
      for (let i = 0; i < points.length; i++) {
        const a = points[i];
        const b = points[(i + 1) % points.length];
        area += a[0] * b[1] - b[0] * a[1];
      }
      return Math.abs(area) / 2;
    });
    // Inkscape artwork often has an opaque background shape with the visible
    // artwork layered inside it. If one filled contour contains every other
    // contour, that contour is the exact silhouette and we can keep the vector
    // path instead of tracing the raster union.
    const order = polygons.map((_, index) => index).sort((a, b) => areas[b] - areas[a]);
    for (const index of order) {
      const candidate = polygons[index];
      if (imageBounds) {
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        for (const [x, y] of candidate) {
          minX = Math.min(minX, x);
          minY = Math.min(minY, y);
          maxX = Math.max(maxX, x);
          maxY = Math.max(maxY, y);
        }
        if (minX > imageBounds[0] + 1e-3 || minY > imageBounds[1] + 1e-3
          || maxX < imageBounds[2] - 1e-3 || maxY < imageBounds[3] - 1e-3) continue;
      }
      let containsAll = true;
      for (let j = 0; j < polygons.length && containsAll; j++) {
        if (j === index) continue;
        for (const [x, y] of polygons[j]) {
          if (!pointInPolygon(x, y, candidate)) {
            containsAll = false;
            break;
          }
        }
      }
      if (containsAll) {
        polygons.length = 0;
        polygons.push(candidate);
        fillCount = 1;
        break;
      }
    }
    if (fillCount > 1) {
      const bounds = polygons.map((points) => {
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        for (const [x, y] of points) {
          minX = Math.min(minX, x);
          minY = Math.min(minY, y);
          maxX = Math.max(maxX, x);
          maxY = Math.max(maxY, y);
        }
        return [minX, minY, maxX, maxY];
      });
      for (let i = 0; i < bounds.length; i++) {
        for (let j = i + 1; j < bounds.length; j++) {
          const a = bounds[i];
          const b = bounds[j];
          if (a[0] < b[2] - 1e-6 && b[0] < a[2] - 1e-6
            && a[1] < b[3] - 1e-6 && b[1] < a[3] - 1e-6) return null;
        }
      }
      if (imageBounds) return null;
    }
  }
  let tolerance = 0.05;
  let contours = polygons.map((points) => simplifyContour(
    points.map(([x, y]) => ({ x: x - uw / 2, y: uh / 2 - y })),
    tolerance,
  )).filter((points) => points.length >= 3);
  while (contours.reduce((sum, points) => sum + points.length, 0) > 320 && tolerance < 8) {
    tolerance *= 1.6;
    contours = polygons.map((points) => simplifyContour(
      points.map(([x, y]) => ({ x: x - uw / 2, y: uh / 2 - y })),
      tolerance,
    )).filter((points) => points.length >= 3);
  }
  let budget = 320;
  const kept = [];
  for (const contour of contours) {
    if (contour.length > budget) break;
    kept.push(contour.map((point) => [point.x, point.y]));
    budget -= contour.length;
  }
  return kept.length ? kept : null;
}

const extrusionRasterCache = new WeakMap();

function hasFilterNodes(node) {
  if (!node) return false;
  if (node.filterRef) return true;
  return (node.children || []).some(hasFilterNodes);
}

function stripFilters(node) {
  if (!node) return;
  node.filterRef = null;
  for (const child of node.children || []) stripFilters(child);
}

function filterFreeRaster(object) {
  const doc = object.doc;
  const longest = Math.max(doc.width, doc.height, 1);
  const scale = Math.min(
    1024 / longest,
    Math.sqrt(MAX_SOURCE_PIXELS / Math.max(1, doc.width * doc.height)),
    MAX_EXPORT_SIDE / longest,
  );
  const width = Math.max(1, Math.round(doc.width * scale));
  const height = Math.max(1, Math.round(doc.height * scale));
  const scene = buildScene(doc, {
    viewMatrix: [scale, 0, 0, scale, 0, 0],
    decodeImage: object.imageDecoder || (() => null),
  });
  stripFilters(scene);
  return renderFrame(scene, { width, height, background: null }).image;
}

function extrusionRaster(object) {
  if (object.texture?.data && !hasFilterNodes(object.scene)) return object.texture;
  if (extrusionRasterCache.has(object)) return extrusionRasterCache.get(object);
  if (!hasUnsupported3dEffects(object.scene)) return null;
  try {
    const raster = filterFreeRaster(object);
    extrusionRasterCache.set(object, raster);
    return raster;
  } catch {
    extrusionRasterCache.set(object, null);
    return null;
  }
}

/**
 * Box-downsample an image's alpha to a bounded mask for tracing.
 *
 * The trace only decides the contour, which is simplified to at most 1600
 * points anyway; running it over a 2048 px mask cost 9 s once the flood fill
 * was fast. Max-pooling keeps one-pixel outlines and hole edges alive.
 */
function alphaMaskImage(image, maxSide = 768) {
  const longest = Math.max(image.width, image.height, 1);
  if (longest <= maxSide) return image;
  const scale = maxSide / longest;
  const width = Math.max(1, Math.round(image.width * scale));
  const height = Math.max(1, Math.round(image.height * scale));
  const data = new Uint8ClampedArray(width * height * 4);
  const blockX = image.width / width;
  const blockY = image.height / height;
  for (let y = 0; y < height; y++) {
    const y0 = Math.floor(y * blockY);
    const y1 = Math.max(y0 + 1, Math.floor((y + 1) * blockY));
    for (let x = 0; x < width; x++) {
      const x0 = Math.floor(x * blockX);
      const x1 = Math.max(x0 + 1, Math.floor((x + 1) * blockX));
      let alpha = 0;
      for (let sy = y0; sy < y1; sy++) {
        const row = sy * image.width;
        for (let sx = x0; sx < x1; sx++) {
          const value = image.data[(row + sx) * 4 + 3];
          if (value > alpha) alpha = value;
        }
      }
      const out = (y * width + x) * 4;
      data[out] = 255;
      data[out + 1] = 255;
      data[out + 2] = 255;
      data[out + 3] = alpha;
    }
  }
  return { width, height, data };
}

function contoursFromImage(image, uw, uh, scaleX, scaleY) {
  const raw = traceAlphaContours(image, { threshold: 128, minArea: 2 });
  let tolerance = 0.4;
  let contours = raw.map((contour) => ({
    ...contour,
    points: simplifyContour(contour.points, tolerance),
  })).filter((contour) => contour.points.length >= 3);
  // One quad per vertex is one Canvas fill and stroke per frame, so the point
  // budget is a frame-rate budget: 1600 points on a 469-edge silhouette cost 3x
  // the band time for no visible gain once the mask is 768 px.
  while (contours.reduce((sum, contour) => sum + contour.points.length, 0) > 1000
    && tolerance < 12) {
    tolerance *= 1.5;
    contours = raw.map((contour) => ({
      ...contour,
      points: simplifyContour(contour.points, tolerance),
    })).filter((contour) => contour.points.length >= 3);
  }
  contours.sort((a, b) => Math.abs(b.area) - Math.abs(a.area));
  let budget = 1000;
  const kept = [];
  for (const contour of contours) {
    if (contour.points.length > budget) break;
    kept.push(contour);
    budget -= contour.points.length;
  }
  return kept.map((contour) => contour.points.map((point) => [
    point.x / scaleX - uw / 2,
    uh / 2 - point.y / scaleY,
  ]));
}

function extrusionContours(object, timings = null) {
  const vector = vectorContours(object);
  if (vector?.length) return vector;
  const [uw, uh] = object.size || [100, 100];
  const startedAt = performance.now();
  const raster = extrusionRaster(object);
  if (timings) timings.raster = Math.round(performance.now() - startedAt);
  const traceAt = performance.now();
  if (raster) {
    const mask = alphaMaskImage(raster);
    const contours = contoursFromImage(
      mask, uw, uh,
      mask.width / Math.max(uw, 1e-6),
      mask.height / Math.max(uh, 1e-6),
    );
    if (timings) timings.trace = Math.round(performance.now() - traceAt);
    if (contours.length) return contours;
  }
  const longest = Math.max(uw, uh, 1);
  const scale = Math.min(1, 512 / longest);
  const width = Math.max(1, Math.round(uw * scale));
  const height = Math.max(1, Math.round(uh * scale));
  try {
    const scene = buildScene(object.doc, {
      viewMatrix: [scale, 0, 0, scale, 0, 0],
      space: 'user',
      decodeImage: object.imageDecoder || (() => null),
    });
    const result = renderFrame(scene, { width, height, background: null });
    const contours = contoursFromImage(result.image, uw, uh, scale, scale);
    if (contours.length) return contours;
  } catch {
    // fall through to the rectangle
  }
  return [[
    [-uw / 2, uh / 2], [uw / 2, uh / 2], [uw / 2, -uh / 2], [-uw / 2, -uh / 2],
  ]];
}

function sampleSideColor(image, x, y, radius = 3) {
  const { width, height, data } = image;
  const counts = new Map();
  const distances = new Map();
  for (let dy = -radius; dy <= radius; dy++) {
    for (let dx = -radius; dx <= radius; dx++) {
      const px = Math.round(x + dx);
      const py = Math.round(y + dy);
      if (px < 0 || px >= width || py < 0 || py >= height) continue;
      const index = (py * width + px) * 4;
      if (data[index + 3] < 128) continue;
      const key = `${data[index].toString(16).padStart(2, '0')}`
        + `${data[index + 1].toString(16).padStart(2, '0')}`
        + `${data[index + 2].toString(16).padStart(2, '0')}`;
      counts.set(key, (counts.get(key) || 0) + 1);
      const distance = dx * dx + dy * dy;
      if (!distances.has(key) || distance < distances.get(key)) distances.set(key, distance);
    }
  }
  // The front face often has a one-pixel dark outline or antialias fringe. The
  // most common opaque colour in the neighbourhood is the fill the user sees,
  // not that fringe; a nearest-pixel sample made logo corners turn black.
  let best = null;
  let bestCount = -1;
  let bestDistance = Infinity;
  for (const [key, count] of counts) {
    const distance = distances.get(key);
    if (count > bestCount || (count === bestCount && distance < bestDistance)) {
      best = key;
      bestCount = count;
      bestDistance = distance;
    }
  }
  return best ? `#${best}` : null;
}

function extrusionSideColors(object, contours) {
  const count = contours.reduce((sum, contour) => sum + contour.length, 0);
  if (object.planeFill) {
    return Array.from({ length: count }, () => [object.planeFill, object.planeFill]);
  }
  const fallback = EXTRUSION_SIDE_FILL;
  const [uw, uh] = object.size || [100, 100];
  const sourceRaster = extrusionRaster(object);
  let image = sourceRaster;
  let scaleX = 1;
  let scaleY = 1;
  if (image) {
    scaleX = image.width / Math.max(uw, 1e-6);
    scaleY = image.height / Math.max(uh, 1e-6);
  } else {
    const longest = Math.max(uw, uh, 1);
    const scale = Math.min(1, 512 / longest);
    const width = Math.max(1, Math.round(uw * scale));
    const height = Math.max(1, Math.round(uh * scale));
    try {
      const scene = buildScene(object.doc, {
        viewMatrix: [scale, 0, 0, scale, 0, 0],
        space: 'user',
        decodeImage: object.imageDecoder || (() => null),
      });
      image = renderFrame(scene, { width, height, background: null }).image;
      scaleX = scale;
      scaleY = scale;
    } catch {
      return [];
    }
  }
  const colors = [];
  // Sample *past* the artwork's own edge treatment, but not so deep that the
  // sample reaches an interior feature. A bevel, outline or shadow near the
  // silhouette is a few percent of the document, so a fixed pixel offset lands
  // inside it on some corners only (the DeepSand logo's two top-left quads went
  // black). A single deeper sample over-corrects the other way: at 7% of the
  // Skulltula it landed on the glowing eye and painted one head wall blue.
  // Instead: several points *along* the edge, a shallow and a deeper inward
  // probe (the shallow one counts double because it is closest to the colour
  // the extrusion is actually extending), plus the edge midpoint. The majority
  // of the valid samples wins, so a bevel or a small interior feature is a
  // minority and cannot become the wall colour.
  const longestSide = Math.max(uw, uh, 1);
  const shallowDepth = Math.max(2, longestSide * 0.03);
  const deepDepth = Math.max(shallowDepth + 1, longestSide * 0.055);
  const alongEdge = [0.15, 0.38, 0.62, 0.85];
  for (const contour of contours) {
    const n = contour.length;
    const edgeColors = [];
    for (let i = 0; i < n; i++) {
      const a = contour[i];
      const b = contour[(i + 1) % n];
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      const length = Math.hypot(dx, dy);
      if (length < 1e-6) {
        edgeColors.push(fallback);
        continue;
      }
      const nx = -dy / length;
      const ny = dx / length;
      const votes = new Map();
      const vote = (colour, weight = 1) => {
        if (!colour) return;
        votes.set(colour, (votes.get(colour) || 0) + weight);
      };
      for (const t of alongEdge) {
        const sx = a[0] + dx * t;
        const sy = a[1] + dy * t;
        const px = (sx + uw / 2) * scaleX;
        const py = (uh / 2 - sy) * scaleY;
        for (const [depth, weight] of [[shallowDepth, 2], [deepDepth, 1]]) {
          const ox = nx * depth * scaleX;
          const oy = ny * depth * scaleY;
          vote(sampleSideColor(image, px + ox, py - oy), weight);
          vote(sampleSideColor(image, px - ox, py + oy), weight);
        }
      }
      const mx = (a[0] + b[0]) / 2;
      const my = (a[1] + b[1]) / 2;
      vote(sampleSideColor(image, (mx + uw / 2) * scaleX, (uh / 2 - my) * scaleY, 3));
      let color = fallback;
      let bestVotes = 0;
      for (const [candidate, count] of votes) {
        if (count > bestVotes) {
          color = candidate;
          bestVotes = count;
        }
      }
      edgeColors.push(color);
    }
    for (let i = 0; i < n; i++) {
      colors.push([edgeColors[i], edgeColors[(i + 1) % n]]);
    }
  }
  return colors;
}

function buildExtrusionFaces(object) {
  const [uw, uh] = object.size || [100, 100];
  const rawDepth = Number(object.depth);
  const depth = Number.isFinite(rawDepth) && rawDepth !== 0 ? rawDepth : 0.02;
  const half = depth / 2;
  const sign = depth >= 0 ? 1 : -1;
  const frontScene = object.renderScene || object.scene;
  // Both end faces place the document in the same object-space orientation and
  // only their outward normal differs. The side wall joins their silhouettes,
  // so the prism's cross-section and every end face must coincide. Rotating the
  // far face by 180 degrees mirrored its artwork in x: on asymmetric artwork
  // the visible face then poked out of its own side band and the band showed
  // through the transparent half of the document rect (the "vector face does
  // not match the extrusion mesh" bug). Viewing a plate from behind already
  // mirrors it because the camera flips; mirroring the geometry as well
  // mirrors it twice. Flipping only z in the linear part is a reflection, which
  // is exactly "print the same artwork on the other side of the sheet".
  const endFace = (z, normalSign) => [
    1, 0, 0, 0,
    0, 1, 0, 0,
    0, 0, normalSign, 0,
    0, 0, z, 1,
  ];
  const faces = {
    front: {
      doc: object.doc,
      scene: frontScene,
      fill: object.planeFill || EXTRUSION_SIDE_FILL,
      size: [uw, uh],
      // The front face is the actively extruded one. When depth goes negative
      // it has crossed the fixed face and now points the other way.
      matrix: endFace(half, sign),
    },
    back: {
      doc: object.doc,
      scene: frontScene,
      fill: object.planeFill || EXTRUSION_SIDE_FILL,
      size: [uw, uh],
      // The fixed face stays put in the world but its outward normal swaps when
      // the active face passes through it.
      matrix: endFace(-half, -sign),
    },
  };
  const { doc: sideDoc, scene: sideScene } = extrusionSideResources();
  // A side quad meets an end face at exactly the same z. Canvas antialiasing
  // can leave a one-pixel transparent hairline along that shared edge, which
  // reads as a hole at grazing angles. Push the side wall a hair past each end
  // so the opaque end face covers the overlap.
  const sideOverlap = Math.max(0.35, Math.abs(depth) * 0.012);
  // "Past each end" is along the outward normal, which flips with the depth
  // sign. Using depth/2 unconditionally inset both ends when the depth was
  // negative and left a hairline of background between the band and the faces.
  const frontZ = half + sign * sideOverlap;
  const backZ = -half - sign * sideOverlap;
  const solidSide = object.sideColorMode === 'solid'
    ? (normalizeHexColour(object.sideSolidColor) || EXTRUSION_SIDE_FILL)
    : null;
  const sourceColours = object.extrusionSideColors || [];
  const sideColourOf = (value) => (Array.isArray(value)
    ? (value[0] || EXTRUSION_SIDE_FILL)
    : (value || EXTRUSION_SIDE_FILL));
  let index = 0;
  for (const contour of object.extrusionContours || []) {
    const count = contour.length;
    // One sample per contour vertex, then smoothed along the contour. Smooth
    // interpolates the *smoothed* field between neighbouring vertices, so a
    // band edge fades over several quads instead of cutting; the raw samples
    // stay on each face so Exact keeps its flat bands.
    const rawVertex = [];
    for (let i = 0; i < count; i++) {
      rawVertex.push(solidSide || sideColourOf(sourceColours[index + i]));
    }
    const smoothed = solidSide ? rawVertex : sideBandColours(rawVertex);
    for (let i = 0; i < count; i++) {
      const p0 = contour[i];
      const p1 = contour[(i + 1) % count];
      const a = [p0[0], p0[1], frontZ];
      const b = [p1[0], p1[1], frontZ];
      const d = [p0[0], p0[1], backZ];
      const ex = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
      const ey = [d[0] - a[0], d[1] - a[1], d[2] - a[2]];
      let normal = cross3(ex, ey);
      if (Math.hypot(...normal) < 1e-6) normal = [0, 0, 1];
      normal = normalize3(normal);
      const t = [
        a[0] + ex[0] * 0.5 + ey[0] * 0.5,
        a[1] + ex[1] * 0.5 + ey[1] * 0.5,
        a[2] + ex[2] * 0.5 + ey[2] * 0.5,
      ];
      // Solid mode paints every wall with one authored colour; the sampled
      // colours stay on the object so switching back to Exact/Smooth is free.
      const vertexColors = [rawVertex[i], rawVertex[(i + 1) % count]];
      const smoothColors = [smoothed[i], smoothed[(i + 1) % count]];
      const color = vertexColors[0] || EXTRUSION_SIDE_FILL;
      faces[`side${index}`] = {
        vertexColors,
        smoothColors,
        doc: sideDoc,
        scene: sideScene,
        fill: color,
        size: [1, 1],
        doubleSided: true,
        matrix: [
          ex[0], ex[1], ex[2], 0,
          -ey[0], -ey[1], -ey[2], 0,
          normal[0], normal[1], normal[2], 0,
          t[0], t[1], t[2], 1,
        ],
      };
      index += 1;
    }
  }
  return faces;
}

function replaceObjectRecord(object, patch) {
  const index = state.objects.findIndex((entry) => entry.id === object.id);
  const next = { ...object, ...patch, renderCacheMap: null };
  if (index >= 0) state.objects[index] = next;
  return next;
}

function convertObjectToExtrusion(object, depth = 2) {
  if (!object || object.kind === 'cube' || object.faces) return null;
  // Conversion is a one-off but it used to take eleven seconds on the
  // Skulltula, so each phase is timed and reported by `measure()`.
  const timings = {};
  let mark = performance.now();
  const lap = (name) => {
    const now = performance.now();
    timings[name] = Math.round(now - mark);
    mark = now;
  };
  const contours = extrusionContours(object, timings);
  lap('contours');
  const sideColors = extrusionSideColors(object, contours);
  lap('colours');
  const next = {
    ...object,
    kind: 'extrusion',
    kindLabel: 'EXTRUDE',
    // Default to Solid with a colour taken from the artwork: a wall sampled from
    // a striped or shaded edge reads as noise, while one flat colour taken from
    // the fill reads as a solid. Exact and Smooth stay one click away.
    sideColorMode: object.sideColorMode === 'smooth' || object.sideColorMode === 'exact'
      ? object.sideColorMode
      : 'solid',
    sideSolidColor: normalizeHexColour(object.sideSolidColor)
      || artworkSideColor({ extrusionSideColors: sideColors }),
    depth: (() => {
      const value = Number(depth);
      return Number.isFinite(value) && Math.abs(value) >= 0.02 ? value : 2;
    })(),
    extrusionContours: contours,
    extrusionSideColors: sideColors,
    faces: null,
    renderCacheMap: null,
  };
  next.faces = buildExtrusionFaces(next);
  lap('faces');
  state.lastExtrudeCost = timings;
  return replaceObjectRecord(object, next);
}

function setExtrusionDepth(object, depth) {
  if (!object || object.kind !== 'extrusion') return object;
  const value = Number(depth);
  const signed = Number.isFinite(value) && Math.abs(value) >= 0.02 ? value : 0.02;
  const next = { ...object, depth: signed };
  next.faces = buildExtrusionFaces(next);
  return replaceObjectRecord(object, next);
}

function cubeFaceColors(object) {
  return Object.fromEntries(
    Object.entries(object.faces || {}).map(([side, face]) => [side, face.fill || '#4e8caa']),
  );
}

function extrudeCubeFace(object, side, amount, normal, start = object) {
  const axis = side === 'front' || side === 'back' ? 2
    : side === 'left' || side === 'right' ? 0 : 1;
  const startSize = (start.size || [100, 100, 100]).slice();
  const nextSize = startSize.slice();
  nextSize[axis] = Math.max(1, startSize[axis] + amount);
  const actual = nextSize[axis] - startSize[axis];
  const next = {
    ...object,
    size: nextSize,
    matrix: M4.multiply(
      M4.translate(normal[0] * actual / 2, normal[1] * actual / 2, normal[2] * actual / 2),
      start.matrix,
    ),
  };
  next.faces = createCubeFaces(nextSize, cubeFaceColors(object));
  return replaceObjectRecord(object, next);
}

function extrudeExtrusionFace(object, side, amount, normal, start = object) {
  if (side === 'front' || side === 'back') {
    const startDepth = Number(start.depth) || 0.02;
    const direction = startDepth < 0 ? -1 : 1;
    let nextDepth = startDepth + direction * amount;
    if (Math.abs(nextDepth) < 0.02) nextDepth = nextDepth < 0 ? -0.02 : 0.02;
    const applied = direction * (nextDepth - startDepth);
    // The dragged face moves along its own outward normal and the opposite
    // face stays fixed, whichever of the two faces the pointer grabbed.
    const next = {
      ...object,
      depth: nextDepth,
      matrix: M4.multiply(
        M4.translate(normal[0] * applied / 2, normal[1] * applied / 2, normal[2] * applied / 2),
        start.matrix,
      ),
    };
    next.faces = buildExtrusionFaces(next);
    return replaceObjectRecord(object, next);
  }
  if (!side || !side.startsWith('side')) return object;
  // A silhouette side is not a rectangle, so a true side extrusion would need
  // a new cross-section. Scale the solid along that side's outward direction
  // while keeping the opposite extent as the hinge; the face texture stretches
  // with the object and the side face moves out or in.
  //
  // The grab normal of a rounded corner is diagonal, and scaling along it with
  // a rank-1 world matrix shears the solid diagonally. Snap to the artwork's
  // own x or y axis and scale in *local* space instead: two orthogonal local
  // axes stay orthogonal under a diagonal scale, so the end faces stretch but
  // never skew, whichever corner the pointer found.
  const snapped = snapSideAxis(start, normal);
  if (!snapped) return object;
  const { axis, sign: outward, worldPerLocal } = snapped;
  let minimum = Infinity;
  let maximum = -Infinity;
  for (const contour of start.extrusionContours || []) {
    for (const point of contour) {
      const u = axis === 0 ? point[0] : point[1];
      if (u < minimum) minimum = u;
      if (u > maximum) maximum = u;
    }
  }
  const extent = maximum - minimum;
  if (!Number.isFinite(extent) || extent < 1e-6) return object;
  const factor = Math.max(0.05, 1 + amount / (extent * worldPerLocal));
  // The opposite side is the hinge, so that extreme maps to itself.
  const hinge = outward > 0 ? minimum : maximum;
  const local = [
    1, 0, 0, 0,
    0, 1, 0, 0,
    0, 0, 1, 0,
    0, 0, 0, 1,
  ];
  local[axis * 5] = factor;
  local[12 + axis] = hinge * (1 - factor);
  const next = {
    ...object,
    matrix: M4.multiply(start.matrix, local),
  };
  return replaceObjectRecord(object, next);
}

/**
 * The artwork's own x or y axis nearest a world-space side normal.
 *
 * Returns the local axis index, the outward sign along it, the world direction
 * of that axis and its length in world units per local unit. `null` when the
 * object's matrix is singular.
 */
function snapSideAxis(object, normal) {
  const inverse = M4.invert(object.matrix);
  if (!inverse) return null;
  const local = [
    inverse[0] * normal[0] + inverse[4] * normal[1] + inverse[8] * normal[2],
    inverse[1] * normal[0] + inverse[5] * normal[1] + inverse[9] * normal[2],
  ];
  const axis = Math.abs(local[0]) >= Math.abs(local[1]) ? 0 : 1;
  const outward = local[axis] < 0 ? -1 : 1;
  const column = axis === 0
    ? [object.matrix[0], object.matrix[1], object.matrix[2]]
    : [object.matrix[4], object.matrix[5], object.matrix[6]];
  const length = Math.hypot(column[0], column[1], column[2]);
  if (!(length > 1e-9)) return null;
  return {
    axis,
    outward,
    worldPerLocal: length,
    world: column.map((value) => (value / length) * outward),
  };
}

function addCubePrimitive() {
  const historyBefore = captureHistorySnapshot(true);
  const faces = createCubeFaces([100, 100, 100]);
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
    visible: true,
    groupId: null,
    kind: "cube",
    kindLabel: "CUBE",
  };
  return insertNewObject(object, { historyBefore });
}

async function addDocument(path, options = {}) {
  const historyBefore = options.history === false ? null : captureHistorySnapshot(true);
  const addTimings = {};
  let addMark = performance.now();
  const addLap = (name) => {
    const now = performance.now();
    addTimings[name] = Math.round(now - addMark);
    addMark = now;
  };
  const response = await fetch(`/corpus/${path}`);
  if (!response.ok) throw new Error(`${response.status} ${response.statusText}`);
  const source = await response.text();
  const doc = parseSvg(source);
  // Corpus documents may embed rasters. Resolve relative image refs against
  // the document URL as well, so a normal SVG with assets beside it works.
  const decodeImage = await createImageDecoder(doc, {
    baseUrl: new URL(`/corpus/${path}`, window.location.href),
  });
  const scene = buildScene(doc, { viewMatrix: [1, 0, 0, 1, 0, 0], space: 'user', decodeImage });
  addLap('build');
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
      // 768 px to start. A 1280 px bake of a filtered artwork blocked the add
      // for 4 s; `syncBakedResolutions` raises it to the projected size on the
      // first full-quality frame, so the final image is unchanged.
      baked = bakeObjectScene(doc, { decodeImage, target: 768 });
    } catch (error) {
      console.error('bake failed; falling back to the vector 3D path', error);
    }
    addLap('bake');
  }
  const object = {
    id: `object${++state.objectSeq}`,
    name: uniqueName(label),
    path,
    kind: 'svg',
    kindLabel: 'SVG',
    asset: textAsset(source, assetBaseName(path, 'asset.svg'), 'image/svg+xml', path),
    doc,
    sourceDoc: doc,
    imageDecoder: decodeImage,
    scene,
    renderScene: baked ? baked.scene : scene,
    baked: Boolean(baked),
    bakeTarget: baked ? 1280 : null,
    texture: baked ? baked.raster : null,
    size: [uw, uh],
    matrix: M4.translate(position[0], position[1], position[2]),
    renderPriority: 0,
    opacity: 1,
    faceCamera: { x: false, y: false, z: false, mode: 'active' },
    visible: true,
    groupId: null,
    order: nextOrder(null),
  };
  state.objects.push(object);
  addLap('record');
  state.lastAddCost = addTimings;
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
  // Resolve surviving attached children while the doomed parent still exists.
  pruneAttachmentsForTargets([...doomed].map((id) => ({ kind: 'object', id })));
  state.objects = state.objects.filter((entry) => !doomed.has(entry.id));
  pruneEmptyGroups();
  state.selected = null;
  state.selectedIds = [];
  clearSelectedParts();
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
  for (const object of visibleObjects()) {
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

// Which camera the toolbar camera-settings popover edits. It follows the
// active view, so the button beside Orbit/Camera always exposes that camera's
// lens and field. The scene-camera inspector keeps its own FOV fields; opening
// the popover hides those duplicate rows, so only one slider is live at once.
function lensTargetKind() {
  return state.view.mode === 'camera' ? 'camera' : 'orbit';
}

const lensTargetIsCamera = () => lensTargetKind() === 'camera';

function activeLens() {
  return lensTargetIsCamera() ? state.camera.lens : state.view.lens;
}

function activeFov() {
  if (!lensTargetIsCamera()) return state.view.fov;
  if (cameraTimelineKeyEditing()) return state.cameraAnimationPreview.fov;
  return state.camera.fov;
}

function activeWarp() {
  if (!lensTargetIsCamera()) return state.view.warp;
  if (cameraTimelineKeyEditing()) return state.cameraAnimationPreview.warp ?? state.camera.warp;
  return state.camera.warp;
}

function setFovInputBounds() {
  for (const input of [lensStrength, cameraFovRange]) {
    input.min = String(FOV_MIN);
    input.max = String(FOV_MAX);
  }
  fovInput.min = String(FOV_MIN);
  fovInput.max = String(FOV_MAX);
}

function syncLensControls() {
  const lens = activeLens();
  const orthographic = lens === 'orthographic';
  const fisheye = lens === 'fisheye';
  lensTarget.textContent = lensTargetIsCamera() ? 'Camera' : 'Orbit';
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
  const displayCameraFov = cameraTimelineKeyEditing() ? state.cameraAnimationPreview.fov : state.camera.fov;
  const displayCameraWarp = cameraTimelineKeyEditing()
    ? (state.cameraAnimationPreview.warp ?? state.camera.warp)
    : state.camera.warp;
  cameraFovRange.value = String(Math.round(displayCameraFov));
  fovInput.value = String(Math.round(displayCameraFov));
  cameraWarpRow.hidden = !cameraInspector || !cameraFisheye;
  cameraWarpRange.value = String(Math.round(displayCameraWarp * 100));
  cameraWarpOutput.textContent = `${Math.round(displayCameraWarp * 100)}%`;
}

setFovInputBounds();

function setActiveFov(value) {
  const numeric = Number(value);
  const next = clamp(Number.isFinite(numeric) ? numeric : 42, FOV_MIN, FOV_MAX);
  if (lensTargetIsCamera()) {
    if (cameraTimelineKeyEditing()) {
      const historyBefore = captureHistorySnapshot();
      writeCameraTimelineKeyPose({ fov: next });
      state.cameraAnimTime = state.timelineTime;
      pushHistory(historyBefore);
      markProjectDirty();
      syncCameraAnimationUI();
      syncTimelineUI();
      applyTimelinePreview();
    } else {
      clearCameraAnimationPreview();
      state.camera.fov = next;
      refreshCameraTimelineInputs();
      markProjectDirty();
    }
  } else {
    state.view.fov = next;
  }
  if (cameraSelected()) updateInspector();
  syncLensControls();
  requestRender(0.5);
}

function setActiveWarp(value) {
  const next = clamp(Number(value), 0, 1);
  if (lensTargetIsCamera()) {
    if (cameraTimelineKeyEditing()) {
      const historyBefore = captureHistorySnapshot();
      writeCameraTimelineKeyPose({ warp: next });
      state.cameraAnimTime = state.timelineTime;
      pushHistory(historyBefore);
      markProjectDirty();
      syncCameraAnimationUI();
      syncTimelineUI();
      applyTimelinePreview();
    } else {
      clearCameraAnimationPreview();
      state.camera.warp = next;
      refreshCameraTimelineInputs();
      markProjectDirty();
    }
  } else {
    state.view.warp = next;
  }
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

function playbackCameraSpec() {
  const playback = state.playback?.active ? state.playback : null;
  if (!playback?.renderState) return null;
  const renderState = playback.renderState;
  const differs = Boolean(renderState.cameraId && renderState.cameraId !== state.activeCameraId);
  if (renderState.cameraAnimation || renderState.cameraAttached || differs) return renderState.camera;
  return null;
}

function viewportCameraSpec() {
  const playback = playbackCameraSpec();
  if (playback) return playback;
  if (state.cameraShotPreview?.pose) return state.cameraShotPreview.pose;
  if (state.cameraAnimationPreviewActive && state.cameraAnimationPreview) return state.cameraAnimationPreview;
  const attached = cameraEffectiveAttachmentMatrix(state.camera);
  if (attached) return { ...state.camera, matrix: attached };
  return state.camera;
}

function buildCameraObjectCamera(width, height, specOverride = null) {
  const spec = specOverride || state.camera;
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

// A large floor cube's centre can sit nearer the camera than a small prop
// standing on it, which made the floor paint over the prop in whole-object
// painter order (a voxel railing vanished in orbit view). Sort solid mesh
// entries by their farthest view-space corner so a base plate stays behind
// everything standing on it.
function farthestBoxDepth(camera, base, size) {
  const hx = (Number(size?.[0]) || 0) / 2;
  const hy = (Number(size?.[1]) || 0) / 2;
  const hz = (Number(size?.[2]) || 0) / 2;
  let far = -Infinity;
  for (const sx of [-1, 1]) {
    for (const sy of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const world = M4.transformPoint(base, sx * hx, sy * hy, sz * hz);
        far = Math.max(far, viewZOf(camera, world));
      }
    }
  }
  return far;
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

function setMouseMode(mode) {
  const next = mouseModeButtons.some((button) => button.dataset.mouseMode === mode)
    ? mode
    : 'select';
  state.mouseMode = next;
  canvas.classList.toggle('extrude-mode', next === 'extrude');
  canvas.classList.toggle('edit-mode', next === 'edit');
  for (const button of mouseModeButtons) {
    button.setAttribute('aria-pressed', String(button.dataset.mouseMode === next));
  }
  const selected = mouseModeButtons.find((button) => button.dataset.mouseMode === next);
  const first = mouseModeButtons[0];
  if (mouseModeIndicator && selected && first) {
    const offset = selected.offsetTop - first.offsetTop;
    mouseModeIndicator.style.transform = `translateY(${offset}px)`;
  }
}

let mouseModeWheelAccum = 0;

function cycleMouseMode(direction) {
  if (!mouseModeButtons.length) return;
  const index = mouseModeButtons.findIndex((button) => button.dataset.mouseMode === state.mouseMode);
  const step = direction >= 0 ? 1 : -1;
  const next = (Math.max(0, index) + step + mouseModeButtons.length) % mouseModeButtons.length;
  setMouseMode(mouseModeButtons[next].dataset.mouseMode);
}

/**
 * Ctrl+wheel cycles the vertical mouse-mode strip. Accumulate small trackpad
 * deltas and consume one mode per threshold so a single notch or gesture moves
 * exactly one button; plain wheel keeps zooming/navigating.
 */
function handleMouseModeWheel(event) {
  if (!(event.ctrlKey || event.metaKey)) {
    mouseModeWheelAccum = 0;
    return false;
  }
  if (voxelStudio?.active()) {
    event.preventDefault();
    return true;
  }
  event.preventDefault();
  const unit = event.deltaMode === 1 ? 16 : (event.deltaMode === 2 ? 400 : 1);
  mouseModeWheelAccum += (Number(event.deltaY) || 0) * unit;
  if (Math.abs(mouseModeWheelAccum) < 24) return true;
  const direction = mouseModeWheelAccum > 0 ? 1 : -1;
  mouseModeWheelAccum = 0;
  cycleMouseMode(direction);
  return true;
}

function setSidebarCollapsed(collapsed) {
  state.sidebarCollapsed = Boolean(collapsed);
  sidebar.classList.toggle('collapsed', state.sidebarCollapsed);
  document.body.classList.toggle('sidebar-collapsed', state.sidebarCollapsed);
  sidebarToggle.setAttribute('aria-expanded', String(!state.sidebarCollapsed));
  const label = state.sidebarCollapsed ? 'Show sidebar' : 'Hide sidebar';
  sidebarToggle.title = label;
  sidebarToggle.setAttribute('aria-label', label);
}

function updateGraphTitle() {
  const object = selectedObject();
  graphTitle.textContent = object ? `Material · ${object.name}` : 'Material graph';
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
    state.graphLoading = true;
    try {
      if (!object) {
        await state.graphEditor.load({ touched: false, nodes: [], connections: [] });
        updateMaterialProperties();
        return;
      }
      if (!object.graph) object.graph = emptyGraphDoc();
      await state.graphEditor.load(object.graph);
      updateMaterialProperties(selectedObject());
    } finally {
      state.graphLoading = false;
    }
  }).catch((error) => console.error(error));
  return graphSyncQueue;
}

let graphEditorPromise = null;

function mountGraphEditor() {
  if (state.graphEditorMounted) return Promise.resolve();
  if (!graphEditorPromise) {
    graphEditorPromise = import('./graph-editor.bundle.js')
      .then((module) => module.mountGraph(graphSurface, { onPreview: queueMaterialPreview, getContext: graphPreviewContext }))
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
  if (panel === 'timeline') {
    ensureTimelineEditable();
    state.timelineTransition = null;
    if (cameraTimelineMode()) {
      state.timelineTime = Math.max(0, Number(state.cameraAnimTime) || 0);
      state.timelineKey = null;
    }
    state.timelinePreviewPlaying = Boolean(selectedTimelineClip());
    syncTimelineUI();
    applyTimelinePreview();
    startTimelinePreviewLoop();
  } else if (state.timelinePreviewPlaying) {
    // Closing the animation panel must not stop a playing animation; keep the
    // preview loop and its full-resolution retained frame updates running.
    syncTimelinePreviewButton();
    startTimelinePreviewLoop();
  }
  requestRender(1);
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

function pinnedCameraCards() {
  return [...inspectorStack.querySelectorAll('.inspector.pinned[data-subject-kind="camera"]')];
}

// --- camera records and camera animation authoring --------------------------

function findCameraAnimationClip(id) {
  if (!id) return null;
  return (state.cameraAnimations || []).find((clip) => clip.id === id) || null;
}

function selectedCameraAnimationClip() {
  const cameraId = state.camera?.id || state.activeCameraId;
  const selected = findCameraAnimationClip(state.cameraClipId);
  if (selected && (!cameraId || !selected.cameraId || selected.cameraId === cameraId)) return selected;
  return (state.cameraAnimations || []).find((clip) => !cameraId || !clip.cameraId || clip.cameraId === cameraId)
    || null;
}

function nextCameraAnimationId() {
  const used = new Set((state.cameraAnimations || []).map((clip) => clip.id));
  let index = (state.cameraAnimations || []).length + 1;
  while (used.has(`cameraAnimation${index}`)) index += 1;
  return `cameraAnimation${index}`;
}

function normalizeCameraAnimationClipState(clip) {
  const normalized = normalizeOptionalSections({
    cameras: cameraRecords(),
    activeCameraId: state.activeCameraId,
    cameraAnimations: [clip],
  }).cameraAnimations[0];
  return normalized || clip;
}

function cameraAnimationClipCamera(clip) {
  return cameraRecordById(clip?.cameraId) || activeCameraRecord() || state.camera;
}

function ensureCameraAnimationTrack(clip, property) {
  let track = (clip.tracks || []).find((entry) => entry.property === property);
  if (!track) {
    track = { property, keys: [] };
    clip.tracks = [...(clip.tracks || []), track];
  }
  return track;
}

function setCameraAnimationKeyValue(clip, property, time, value, easing = null) {
  if (!clip) return null;
  const normalized = property === 'position' || property === 'rotation' || property === 'target'
    ? [0, 1, 2].map((index) => Number(value?.[index]) || 0)
    : (Number.isFinite(Number(value)) ? Number(value) : 0);
  const track = ensureCameraAnimationTrack(clip, property);
  const at = Math.max(0, Number(time) || 0);
  let key = track.keys.find((entry) => Math.abs(entry.time - at) < 1e-5);
  if (key) {
    key.value = Array.isArray(normalized) ? normalized.slice() : normalized;
    if (easing) key.easing = easing;
  } else {
    key = {
      time: at,
      value: Array.isArray(normalized) ? normalized.slice() : normalized,
      easing: easing || 'linear',
    };
    track.keys.push(key);
  }
  track.keys.sort((a, b) => a.time - b.time);
  return key;
}

function captureCameraAnimationPose(clip, time = state.cameraAnimTime, camera = null) {
  if (!clip) return null;
  const source = camera || cameraRecordById(clip.cameraId) || state.camera;
  if (!source) return null;
  const pose = M4.decompose(source.matrix);
  setCameraAnimationKeyValue(clip, 'position', time, pose.position);
  setCameraAnimationKeyValue(clip, 'rotation', time, pose.rotation);
  setCameraAnimationKeyValue(clip, 'fov', time, Number(source.fov) || 48);
  setCameraAnimationKeyValue(clip, 'warp', time, source.warp == null ? 0.5 : Number(source.warp));
  setCameraAnimationKeyValue(clip, 'orthoHeight', time, Number(source.orthoHeight) || 360);
  return clip;
}

function createCameraAnimationRecord({
  name = null,
  cameraId = state.activeCameraId || state.camera?.id || 'camera',
  duration = 1,
  loop = true,
  capturePose = true,
} = {}) {
  const clip = normalizeCameraAnimationClipState({
    id: nextCameraAnimationId(),
    name: name || `Camera Clip ${(state.cameraAnimations || []).length + 1}`,
    cameraId,
    duration: Math.max(0.05, Number(duration) || 1),
    loop: loop !== false,
    tracks: [],
  });
  if (capturePose) captureCameraAnimationPose(clip, 0, cameraRecordById(cameraId) || state.camera);
  return clip;
}

function cameraAnimationStateSnapshot() {
  const clip = selectedCameraAnimationClip();
  const preview = state.cameraAnimationPreview;
  return {
    clip: clip ? JSON.parse(JSON.stringify(clip)) : null,
    clipId: clip?.id || null,
    time: state.cameraAnimTime,
    playing: Boolean(state.cameraAnimationPlaying),
    previewActive: Boolean(state.cameraAnimationPreviewActive),
    camera: preview ? {
      matrix: preview.matrix.slice(),
      lens: preview.lens,
      fov: preview.fov,
      warp: preview.warp,
      resolution: [...preview.resolution],
      orthoHeight: preview.orthoHeight,
    } : null,
  };
}

function syncCameraAnimationTimeUI() {
  if (!cameraAnimationControls) return;
  const clip = selectedCameraAnimationClip();
  if (cameraClipScrub) {
    const duration = clip ? cameraAnimationDuration(clip) : 1;
    cameraClipScrub.max = String(duration);
    cameraClipScrub.disabled = !clip;
    cameraClipScrub.value = String(Math.max(0, Math.min(duration, Number(state.cameraAnimTime) || 0)));
  }
  if (cameraClipTime) {
    cameraClipTime.textContent = `${Math.max(0, Number(state.cameraAnimTime) || 0).toFixed(2)} s`;
  }
  if (cameraClipPlay) {
    cameraClipPlay.disabled = !clip;
    cameraClipPlay.textContent = state.cameraAnimationPlaying ? 'Pause' : 'Play';
    cameraClipPlay.setAttribute('aria-pressed', String(Boolean(state.cameraAnimationPlaying)));
  }
  if (cameraClipStop) {
    cameraClipStop.disabled = !clip || (!state.cameraAnimationPreviewActive && !state.cameraAnimationPlaying);
  }
}

function syncCameraAnimationUI() {
  if (!cameraAnimationControls) return;
  const isCamera = Boolean(cameraSelected());
  cameraAnimationControls.hidden = !isCamera;
  if (!isCamera) return;
  const cameraId = state.camera?.id || state.activeCameraId;
  const clips = (state.cameraAnimations || []).filter((entry) => !cameraId || !entry.cameraId || entry.cameraId === cameraId);
  const clip = selectedCameraAnimationClip();
  if (clip && state.cameraClipId !== clip.id) state.cameraClipId = clip.id;
  if (cameraClipSelect) {
    cameraClipSelect.replaceChildren();
    if (!clips.length) {
      const option = document.createElement('option');
      option.value = '';
      option.textContent = 'No clips';
      cameraClipSelect.appendChild(option);
    } else {
      for (const entry of clips) {
        const option = document.createElement('option');
        option.value = entry.id;
        const owner = cameraRecordById(entry.cameraId);
        option.textContent = owner ? `${entry.name || entry.id} · ${owner.name || owner.id}` : (entry.name || entry.id);
        cameraClipSelect.appendChild(option);
      }
    }
    cameraClipSelect.disabled = !clips.length;
    cameraClipSelect.value = clip?.id || '';
  }
  if (cameraClipDelete) cameraClipDelete.disabled = !clip;
  if (cameraClipDuration) {
    cameraClipDuration.disabled = !clip;
    cameraClipDuration.value = String(clip ? cameraAnimationDuration(clip) : 1);
  }
  if (cameraClipLoop) {
    cameraClipLoop.disabled = !clip;
    cameraClipLoop.checked = clip ? clip.loop !== false : true;
  }
  if (cameraKeyCapture) cameraKeyCapture.disabled = !clip;
  if (cameraClipHint) {
    if (!clip) {
      cameraClipHint.textContent = 'Create a clip to key this camera';
    } else {
      const keyCount = (clip.tracks || []).reduce((sum, track) => sum + (track.keys?.length || 0), 0);
      const owner = cameraRecordById(clip.cameraId);
      cameraClipHint.textContent = `${keyCount} key${keyCount === 1 ? '' : 's'} · ${owner?.name || clip.cameraId}`;
    }
  }
  syncCameraAnimationTimeUI();
}

function updateCameraAnimationPreview({ request = true } = {}) {
  const clip = selectedCameraAnimationClip();
  if (!clip || !state.cameraAnimationPreviewActive) {
    state.cameraAnimationPreview = null;
  } else {
    const sample = sampleCameraAnimation(clip, cameraAnimationClipCamera(clip), state.cameraAnimTime);
    state.cameraAnimationPreview = sample.camera;
  }
  syncCameraAnimationTimeUI();
  if (request) requestRender(1);
}

function clearCameraAnimationPreview({ request = false } = {}) {
  if (!state) return;
  const had = Boolean(state.cameraAnimationPreviewActive || state.cameraAnimationPreview);
  state.cameraAnimationPreviewActive = false;
  state.cameraAnimationPreview = null;
  if (had) syncCameraAnimationTimeUI();
  if (request && had) requestRender(1);
}

function stopCameraAnimationPlayback({ request = false } = {}) {
  state.cameraAnimationPlaying = false;
  if (state.cameraAnimationRaf) cancelAnimationFrame(state.cameraAnimationRaf);
  state.cameraAnimationRaf = 0;
  if (request) {
    updateCameraAnimationPreview({ request: true });
    syncCameraAnimationUI();
  }
}

function cameraAnimationFrame(now) {
  state.cameraAnimationRaf = 0;
  if (!state.cameraAnimationPlaying) return;
  if (state.playback?.active && !state.playback.paused) return;
  const last = state.cameraAnimationLast || now;
  state.cameraAnimationLast = now;
  const dt = Math.min(0.1, Math.max(0, (now - last) / 1000));
  advanceCameraAnimationPreview(dt);
  if (state.cameraAnimationPlaying) state.cameraAnimationRaf = requestAnimationFrame(cameraAnimationFrame);
}

function setCameraAnimationPlaying(playing) {
  const clip = selectedCameraAnimationClip();
  if (playing && !clip) return false;
  if (playing) {
    if (state.playback?.active && !state.playback.paused) playController.pause();
    state.cameraAnimationPlaying = true;
    state.cameraAnimationPreviewActive = true;
    state.cameraAnimationLast = performance.now();
    if (!state.cameraAnimationRaf) state.cameraAnimationRaf = requestAnimationFrame(cameraAnimationFrame);
    updateCameraAnimationPreview({ request: true });
    syncCameraAnimationTimeUI();
  } else {
    stopCameraAnimationPlayback({ request: true });
  }
  return state.cameraAnimationPlaying;
}

function advanceCameraAnimationPreview(dt = 0) {
  const clip = selectedCameraAnimationClip();
  if (!clip) return null;
  const duration = cameraAnimationDuration(clip);
  const loop = clip.loop !== false;
  let next = (Number(state.cameraAnimTime) || 0) + Math.max(0, Number(dt) || 0);
  if (next >= duration) {
    if (loop) {
      next = next % duration;
    } else {
      next = duration;
      state.cameraAnimationPlaying = false;
      if (state.cameraAnimationRaf) cancelAnimationFrame(state.cameraAnimationRaf);
      state.cameraAnimationRaf = 0;
    }
  }
  state.cameraAnimTime = Math.max(0, Math.min(duration, next));
  state.cameraAnimationPreviewActive = true;
  updateCameraAnimationPreview({ request: true });
  syncCameraAnimationTimeUI();
  return cameraAnimationStateSnapshot();
}

function setCameraAnimationTime(time, { preview = true, request = true } = {}) {
  const clip = selectedCameraAnimationClip();
  if (!clip) return null;
  const duration = cameraAnimationDuration(clip);
  state.cameraAnimTime = Math.max(0, Math.min(duration, Number(time) || 0));
  state.cameraAnimationPreviewActive = Boolean(preview);
  updateCameraAnimationPreview({ request });
  syncCameraAnimationTimeUI();
  return cameraAnimationStateSnapshot();
}

function nextCameraShotId() {
  const used = new Set((state.cameraShots || []).map((shot) => shot.id));
  let index = (state.cameraShotSeq || state.cameraShots?.length || 0) + 1;
  while (used.has(`cameraShot${index}`)) index += 1;
  state.cameraShotSeq = index;
  return `cameraShot${index}`;
}

function normalizeEditorCameraShot(entry, index = 0) {
  const cameraIds = new Set(cameraRecords().map((camera) => camera.id));
  const clipIds = new Set((state.cameraAnimations || []).map((clip) => clip.id));
  return normalizeCameraShot(entry, index, cameraIds, clipIds, state.camera?.id || state.activeCameraId);
}

function selectedEditorCameraShot() {
  const cameraId = state.camera?.id || state.activeCameraId;
  const shots = state.cameraShots || [];
  let shot = shots.find((entry) => entry.id === state.cameraShotId && entry.cameraId === cameraId) || null;
  if (!shot) shot = shots.find((entry) => entry.cameraId === cameraId) || null;
  if (shot) state.cameraShotId = shot.id;
  return shot;
}

function cameraShotEditorPose(cameraId) {
  const record = cameraRecordById(cameraId);
  if (!record) return null;
  const matrix = cameraDisplayMatrix(record) || record.matrix;
  return {
    ...record,
    matrix: Array.isArray(matrix) ? matrix.slice() : record.matrix.slice(),
    resolution: Array.isArray(record.resolution) ? record.resolution.slice() : [1280, 960],
  };
}

function cameraShotPreviewContext(preview) {
  const returnId = preview?.controller?.active?.returnCameraId;
  const defaultId = returnId || activeCameraRecord().id;
  const defaultPose = cameraShotEditorPose(defaultId) || cameraShotEditorPose(activeCameraRecord().id);
  return {
    defaultPose,
    cameraFor: (cameraId) => cameraShotEditorPose(cameraId),
    clipFor: (cameraId, animationId) => (state.cameraAnimations || []).find((clip) => (
      clip.id === animationId && (!clip.cameraId || clip.cameraId === cameraId)
    )) || null,
  };
}

function stopCameraShotPreview({ restore = true, request = true } = {}) {
  const preview = state.cameraShotPreview;
  if (!preview) return false;
  if (preview.raf) cancelAnimationFrame(preview.raf);
  preview.raf = 0;
  state.cameraShotPreview = null;
  if (restore && preview.savedViewMode) {
    state.view.mode = preview.savedViewMode;
    syncToolbar();
    syncLensControls();
    updateInspector();
  }
  if (request) requestRender(1);
  return true;
}

function advanceCameraShotPreview(dt = 1 / 60) {
  const preview = state.cameraShotPreview;
  if (!preview) return null;
  if (preview.ended) return cameraShotSnapshot(preview.controller);
  const context = cameraShotPreviewContext(preview);
  const result = updateCameraShot(preview.controller, Math.max(0, Number(dt) || 0), context);
  preview.pose = result.pose || cameraShotPresented(preview.controller);
  if (!result.active) {
    preview.ended = true;
    preview.pose = null;
  }
  preview.snapshot = cameraShotSnapshot(preview.controller);
  return preview.snapshot;
}

function previewCameraShot(shotId = null, options = {}) {
  const cameraId = state.camera?.id || state.activeCameraId;
  const shot = (state.cameraShots || []).find((entry) => entry.id === (shotId || state.cameraShotId)
    && (!entry.cameraId || entry.cameraId === cameraId))
    || (state.cameraShots || []).find((entry) => entry.cameraId === cameraId)
    || null;
  if (!shot) return false;
  if (state.playback?.active && !state.playback.paused) playController.pause();
  stopCameraShotPreview({ restore: false, request: false });
  state.cameraAnimationPreviewActive = false;
  state.cameraAnimationPreview = null;
  const preview = {
    shotId: shot.id,
    controller: createCameraShotState(),
    savedViewMode: state.view.mode,
    pose: null,
    snapshot: null,
    ended: false,
    auto: options.auto !== false,
    raf: 0,
    last: performance.now(),
  };
  const context = cameraShotPreviewContext(preview);
  const result = startCameraShot(preview.controller, shot, {
    currentPose: context.defaultPose,
    defaultPose: context.defaultPose,
    defaultCameraId: cameraId,
    cameraFor: context.cameraFor,
    clipFor: context.clipFor,
  });
  if (!result) return false;
  preview.pose = cameraShotPresented(preview.controller);
  preview.snapshot = cameraShotSnapshot(preview.controller);
  state.cameraShotPreview = preview;
  state.view.mode = 'camera';
  syncToolbar();
  syncLensControls();
  updateInspector();
  const loop = (now) => {
    const current = state.cameraShotPreview;
    if (!current || current !== preview) return;
    const dt = Math.min(0.1, Math.max(0, (now - current.last) / 1000));
    current.last = now;
    advanceCameraShotPreview(dt);
    if (cameraShotHint) {
      const snapshot = current.snapshot || cameraShotSnapshot(current.controller);
      cameraShotHint.textContent = current.ended
        ? 'Shot finished · returned to default view'
        : `Previewing · ${snapshot.phase || 'enter'} ${Number(snapshot.phaseTime || 0).toFixed(2)}s`;
    }
    if (current.ended) {
      stopCameraShotPreview({ restore: true, request: true });
      return;
    }
    requestRender(1);
    current.raf = requestAnimationFrame(loop);
  };
  if (preview.auto) preview.raf = requestAnimationFrame(loop);
  requestRender(1);
  return true;
}

function addEditorCameraShot(options = {}) {
  const cameraId = options.cameraId || state.camera?.id || state.activeCameraId;
  const firstClip = (state.cameraAnimations || []).find((clip) => !clip.cameraId || clip.cameraId === cameraId) || null;
  const historyBefore = captureHistorySnapshot();
  const id = nextCameraShotId();
  const raw = {
    id,
    name: options.name || `Shot ${(state.cameraShots || []).length + 1}`,
    cameraId,
    animationId: options.animationId !== undefined ? options.animationId : (firstClip?.id || null),
    enter: { duration: options.enter?.duration ?? 0.5, easing: options.enter?.easing || 'easeInOut' },
    exit: { duration: options.exit?.duration ?? 0.5, easing: options.exit?.easing || 'easeInOut' },
    play: { start: 0, speed: 1, loop: false, duration: null, ...(options.play || {}) },
    returnTo: options.returnTo || null,
    lockInput: options.lockInput === true,
  };
  const shot = normalizeEditorCameraShot(raw, (state.cameraShots || []).length);
  state.cameraShots.push(shot);
  state.cameraShotId = shot.id;
  pushHistory(historyBefore);
  markProjectDirty();
  syncCameraShotUI();
  requestRender(1);
  return JSON.parse(JSON.stringify(shot));
}

function updateEditorCameraShot(id, patch = {}, options = {}) {
  const index = (state.cameraShots || []).findIndex((entry) => entry.id === id);
  if (index < 0) return null;
  const current = state.cameraShots[index];
  const historyBefore = options.history === false ? null : captureHistorySnapshot();
  const nextRaw = {
    ...current,
    ...patch,
    enter: { ...current.enter, ...(patch.enter || {}) },
    exit: { ...current.exit, ...(patch.exit || {}) },
    play: { ...current.play, ...(patch.play || {}) },
  };
  const next = normalizeEditorCameraShot(nextRaw, index);
  state.cameraShots[index] = next;
  if (historyBefore) pushHistory(historyBefore);
  markProjectDirty();
  syncCameraShotUI();
  requestRender(1);
  return JSON.parse(JSON.stringify(next));
}

function deleteEditorCameraShot(id) {
  const index = (state.cameraShots || []).findIndex((entry) => entry.id === id);
  if (index < 0) return false;
  const historyBefore = captureHistorySnapshot();
  state.cameraShots.splice(index, 1);
  if (state.cameraShotId === id) state.cameraShotId = null;
  pushHistory(historyBefore);
  markProjectDirty();
  syncCameraShotUI();
  requestRender(1);
  return true;
}

function ensureCameraShotEasingSelect(select) {
  if (!select || select.options.length) return;
  for (const name of EASING_PRESETS) {
    const option = document.createElement('option');
    option.value = name;
    option.textContent = name === 'linear' ? 'Linear'
      : name.charAt(0).toUpperCase() + name.slice(1);
    select.appendChild(option);
  }
}

function syncCameraShotUI() {
  if (!cameraShotControls) return;
  const isCamera = Boolean(cameraSelected());
  cameraShotControls.hidden = !isCamera;
  if (!isCamera) return;
  ensureCameraShotEasingSelect(cameraShotEnterEasing);
  ensureCameraShotEasingSelect(cameraShotExitEasing);
  const cameraId = state.camera?.id || state.activeCameraId;
  const shots = (state.cameraShots || []).filter((shot) => shot.cameraId === cameraId);
  if (cameraShotSelect) {
    cameraShotSelect.replaceChildren();
    if (!shots.length) {
      const option = document.createElement('option');
      option.value = '';
      option.textContent = 'No shots';
      cameraShotSelect.appendChild(option);
    } else {
      for (const shot of shots) {
        const option = document.createElement('option');
        option.value = shot.id;
        option.textContent = shot.name || shot.id;
        cameraShotSelect.appendChild(option);
      }
    }
    const selected = selectedEditorCameraShot();
    cameraShotSelect.value = selected?.id || '';
  }
  const shot = selectedEditorCameraShot();
  if (cameraShotDeleteButton) cameraShotDeleteButton.disabled = !shot;
  if (cameraShotPreviewButton) cameraShotPreviewButton.disabled = !shot;
  if (cameraShotStopButton) cameraShotStopButton.disabled = !state.cameraShotPreview;
  if (!shot) {
    if (cameraShotAnimationSelect) {
      cameraShotAnimationSelect.replaceChildren();
      const option = document.createElement('option');
      option.value = '';
      option.textContent = 'None';
      cameraShotAnimationSelect.appendChild(option);
    }
    if (cameraShotHint) cameraShotHint.textContent = 'Create a shot to reveal this camera and glide back.';
    return;
  }
  const clips = (state.cameraAnimations || []).filter((clip) => !cameraId || !clip.cameraId || clip.cameraId === cameraId);
  if (cameraShotAnimationSelect) {
    cameraShotAnimationSelect.replaceChildren();
    const none = document.createElement('option');
    none.value = '';
    none.textContent = 'Hold start pose';
    cameraShotAnimationSelect.appendChild(none);
    for (const clip of clips) {
      const option = document.createElement('option');
      option.value = clip.id;
      option.textContent = clip.name || clip.id;
      cameraShotAnimationSelect.appendChild(option);
    }
    cameraShotAnimationSelect.value = shot.animationId || '';
  }
  if (cameraShotEnterDuration) cameraShotEnterDuration.value = String(Number(shot.enter.duration) || 0);
  if (cameraShotEnterEasing) cameraShotEnterEasing.value = typeof shot.enter.easing === 'string' ? shot.enter.easing : 'linear';
  if (cameraShotExitDuration) cameraShotExitDuration.value = String(Number(shot.exit.duration) || 0);
  if (cameraShotExitEasing) cameraShotExitEasing.value = typeof shot.exit.easing === 'string' ? shot.exit.easing : 'linear';
  if (cameraShotReturnSelect) {
    cameraShotReturnSelect.replaceChildren();
    const activeOption = document.createElement('option');
    activeOption.value = '';
    activeOption.textContent = 'Active camera';
    cameraShotReturnSelect.appendChild(activeOption);
    for (const record of cameraRecords()) {
      const option = document.createElement('option');
      option.value = record.id;
      option.textContent = record.name || record.id;
      cameraShotReturnSelect.appendChild(option);
    }
    cameraShotReturnSelect.value = shot.returnTo || '';
  }
  if (cameraShotLockInput) cameraShotLockInput.checked = shot.lockInput === true;
  if (cameraShotHint) {
    const preview = state.cameraShotPreview;
    if (preview?.shotId === shot.id) {
      const snapshot = preview.snapshot || cameraShotSnapshot(preview.controller);
      cameraShotHint.textContent = preview.ended
        ? 'Shot finished · returned to default view'
        : `Previewing · ${snapshot.phase || 'enter'} ${Number(snapshot.phaseTime || 0).toFixed(2)}s`;
    } else {
      cameraShotHint.textContent = `${shot.animationId ? 'Plays the camera clip' : 'Holds the camera pose'} · lock input ${shot.lockInput ? 'on' : 'off'}`;
    }
  }
}

cameraShotSelect?.addEventListener('change', () => {
  state.cameraShotId = cameraShotSelect.value || null;
  syncCameraShotUI();
});
cameraShotNewButton?.addEventListener('click', () => {
  addEditorCameraShot();
});
cameraShotDeleteButton?.addEventListener('click', () => {
  const shot = selectedEditorCameraShot();
  if (shot) deleteEditorCameraShot(shot.id);
});
cameraShotAnimationSelect?.addEventListener('change', () => {
  const shot = selectedEditorCameraShot();
  if (shot) updateEditorCameraShot(shot.id, { animationId: cameraShotAnimationSelect.value || null });
});
for (const input of [cameraShotEnterDuration, cameraShotEnterEasing]) {
  input?.addEventListener('change', () => {
    const shot = selectedEditorCameraShot();
    if (!shot) return;
    updateEditorCameraShot(shot.id, {
      enter: {
        duration: Math.max(0, Number(cameraShotEnterDuration?.value) || 0),
        easing: cameraShotEnterEasing?.value || 'easeInOut',
      },
    });
  });
}
for (const input of [cameraShotExitDuration, cameraShotExitEasing]) {
  input?.addEventListener('change', () => {
    const shot = selectedEditorCameraShot();
    if (!shot) return;
    updateEditorCameraShot(shot.id, {
      exit: {
        duration: Math.max(0, Number(cameraShotExitDuration?.value) || 0),
        easing: cameraShotExitEasing?.value || 'easeInOut',
      },
    });
  });
}
cameraShotReturnSelect?.addEventListener('change', () => {
  const shot = selectedEditorCameraShot();
  if (shot) updateEditorCameraShot(shot.id, { returnTo: cameraShotReturnSelect.value || null });
});
cameraShotLockInput?.addEventListener('change', () => {
  const shot = selectedEditorCameraShot();
  if (shot) updateEditorCameraShot(shot.id, { lockInput: cameraShotLockInput.checked });
});
cameraShotPreviewButton?.addEventListener('click', () => {
  const shot = selectedEditorCameraShot();
  if (shot) previewCameraShot(shot.id);
});
cameraShotStopButton?.addEventListener('click', () => stopCameraShotPreview({ restore: true }));
function addCameraRecord({ name = null, camera = null, activate = true } = {}) {
  const records = cameraRecords();
  const id = nextCameraId();
  const source = camera ? normalizeCameraRecord(camera, records.length) : activeCameraRecord();
  const record = normalizeCameraRecord({
    ...source,
    id,
    name: name || `Camera ${records.length + 1}`,
    matrix: source?.matrix ? source.matrix.slice() : defaultCameraRecord().matrix,
    resolution: source?.resolution ? source.resolution.slice() : [1280, 960],
  }, records.length);
  record.id = id;
  records.push(record);
  if (activate) activateCameraRecord(record.id, { select: true });
  return record;
}

function removeCameraRecord(id) {
  const records = cameraRecords();
  if (records.length <= 1) return false;
  const index = records.findIndex((camera) => camera.id === id);
  if (index < 0) return false;
  const removed = records[index];
  // Resolve child attachments while the deleted camera still exists.
  pruneAttachmentsForTargets([{ kind: 'camera', id }]);
  records.splice(index, 1);
  const fallback = records[Math.min(index, records.length - 1)] || records[0];
  for (const clip of state.cameraAnimations || []) {
    if (clip.cameraId === id) clip.cameraId = fallback.id;
  }
  state.cameraShots = (state.cameraShots || [])
    .filter((shot) => shot.cameraId !== id)
    .map((shot) => (shot.returnTo === id ? { ...shot, returnTo: null } : shot));
  if (state.cameraClipId && !findCameraAnimationClip(state.cameraClipId)) {
    state.cameraClipId = state.cameraAnimations?.[0]?.id || null;
  }
  if (state.camera === removed) state.camera = null;
  if (!records.some((camera) => camera.id === state.activeCameraId)) {
    state.activeCameraId = fallback.id;
    state.camera = fallback;
  } else if (!state.camera) {
    state.camera = records.find((camera) => camera.id === state.activeCameraId) || fallback;
  }
  if (cameraSelected()) {
    activateCameraRecord(state.activeCameraId, { select: true });
  }
  state.cameraAnimTime = 0;
  clearCameraAnimationPreview();
  syncCameraAnimationUI();
  return true;
}

function renameCameraRecord(id, name) {
  const record = cameraRecordById(id);
  const next = String(name || '').trim();
  if (!record || !next) return null;
  record.name = next;
  if (record === state.camera) state.camera = record;
  return record;
}

function uniqueCameraName(label) {
  const names = new Set(cameraRecords().map((camera) => camera.name || 'Camera'));
  if (!names.has(label)) return label;
  let index = 2;
  while (names.has(`${label} ${index}`)) index += 1;
  return `${label} ${index}`;
}

function renameCameraWithHistory(id, name) {
  const record = cameraRecordById(id);
  const next = String(name || '').trim();
  if (!record || !next || next === record.name) return false;
  const historyBefore = captureHistorySnapshot();
  renameCameraRecord(id, next);
  updateObjectList();
  updateInspector();
  pushHistory(historyBefore);
  markProjectDirty();
  requestRender(1);
  return true;
}

function duplicateCameraRecord(id) {
  const source = cameraRecordById(id);
  if (!source) return null;
  const historyBefore = captureHistorySnapshot();
  const record = addCameraRecord({
    name: uniqueCameraName(`${source.name || 'Camera'} copy`),
    camera: source,
    activate: true,
  });
  updateObjectList();
  updateInspector();
  pushHistory(historyBefore);
  markProjectDirty();
  requestRender(1);
  return record;
}

function deleteCameraWithHistory(id) {
  if (cameraRecords().length <= 1) return false;
  const historyBefore = captureHistorySnapshot();
  if (!removeCameraRecord(id)) return false;
  updateObjectList();
  updateInspector();
  pushHistory(historyBefore);
  markProjectDirty();
  requestRender(1);
  return true;
}

function updateCameraRecord(id, patch = {}) {
  const record = cameraRecordById(id);
  if (!record) return null;
  if (typeof patch.name === 'string' && patch.name.trim()) record.name = patch.name.trim();
  if (Array.isArray(patch.matrix) && patch.matrix.length === 16) record.matrix = patch.matrix.map(Number);
  if (['perspective', 'orthographic', 'fisheye'].includes(patch.lens)) record.lens = patch.lens;
  if (patch.fov != null && Number.isFinite(Number(patch.fov))) record.fov = Number(patch.fov);
  if (patch.warp != null && Number.isFinite(Number(patch.warp))) record.warp = Math.max(0, Math.min(1, Number(patch.warp)));
  if (patch.orthoHeight != null && Number.isFinite(Number(patch.orthoHeight))) record.orthoHeight = Number(patch.orthoHeight);
  if (Array.isArray(patch.resolution) && patch.resolution.length >= 2) {
    record.resolution = patch.resolution.slice(0, 2).map((value) => Math.max(16, Math.round(Number(value) || 16)));
  }
  if (patch.cropAspect != null) record.cropAspect = patch.cropAspect !== false;
  if (patch.aimFit != null) record.aimFit = patch.aimFit === true;
  if (record === state.camera) state.camera = record;
  return record;
}

function updateFitPanel(card, active) {
  const panel = active ? cameraFitControls : card.querySelector('[data-pinned-panel="fit"]');
  if (!panel) return;
  const fitButton = active ? fitKeepButton : panel.querySelector('[data-pinned-action="fit-keep"]');
  const hint = active ? fitHint : panel.querySelector('[data-pinned-id="fit-hint"]');
  const crop = active ? fitCropToggle : panel.querySelector('[data-pinned-action="fit-crop-toggle"]');
  const aim = active ? fitAimToggle : panel.querySelector('[data-pinned-action="fit-aim-toggle"]');
  const count = selectedObjects().length;
  if (fitButton) fitButton.disabled = count === 0;
  if (hint) {
    hint.textContent = count
      ? (state.cameraFitInfo || `${count} selected`)
      : 'Select objects, then click Fit';
  }
  if (crop) crop.setAttribute('aria-pressed', String(state.camera.cropAspect !== false));
  if (aim) aim.setAttribute('aria-pressed', String(state.camera.aimFit === true));
}

function syncCameraFitToggles() {
  const crop = state.camera.cropAspect !== false;
  const aim = state.camera.aimFit === true;
  fitCropToggle?.setAttribute('aria-pressed', String(crop));
  fitAimToggle?.setAttribute('aria-pressed', String(aim));
  for (const card of pinnedCameraCards()) {
    card.querySelector('[data-pinned-action="fit-crop-toggle"]')
      ?.setAttribute('aria-pressed', String(crop));
    card.querySelector('[data-pinned-action="fit-aim-toggle"]')
      ?.setAttribute('aria-pressed', String(aim));
  }
}

function syncPinnedCameraCard(card) {
  const parts = decompose(state.camera.matrix);
  const set = (id, value) => {
    const input = card.querySelector(`[data-pinned-id="${id}"]`);
    if (input) input.value = String(value);
  };
  parts.position.forEach((value, index) => set(['pos-x', 'pos-y', 'pos-z'][index], roundText(value)));
  parts.rotation.forEach((value, index) => set(['rot-x', 'rot-y', 'rot-z'][index], roundText(value)));
  set('fov', Math.round(state.camera.fov));
  set('res-w', state.camera.resolution[0]);
  set('res-h', state.camera.resolution[1]);
  const lens = card.querySelector('[data-pinned-id="camera-lens"]');
  if (lens) lens.value = state.camera.lens;
  updateFitPanel(card, false);
}

function applyPinnedCameraInputs(card) {
  const value = (id) => card.querySelector(`[data-pinned-id="${id}"]`);
  const position = ['pos-x', 'pos-y', 'pos-z'].map((id) => Number(value(id)?.value) || 0);
  const rotation = ['rot-x', 'rot-y', 'rot-z'].map((id) => Number(value(id)?.value) || 0);
  const lens = value('camera-lens')?.value || state.camera.lens;
  const resolution = [
    clamp(Math.round(Number(value('res-w')?.value) || state.camera.resolution[0]), 16, 4096),
    clamp(Math.round(Number(value('res-h')?.value) || state.camera.resolution[1]), 16, 4096),
  ];
  const fov = lens === 'fisheye'
    ? 60
    : clamp(Number(value('fov')?.value) || state.camera.fov, FOV_MIN, FOV_MAX);
  if (cameraTimelineKeyEditing()) {
    const historyBefore = captureHistorySnapshot();
    writeCameraTimelineKeyPose({ position, rotation, fov });
    state.camera.lens = lens;
    state.camera.resolution = resolution;
    state.cameraAnimTime = state.timelineTime;
    pushHistory(historyBefore);
    markProjectDirty();
    syncCameraAnimationUI();
    syncTimelineUI();
    applyTimelinePreview();
    updateInspector();
    syncPinnedCameraCard(card);
    requestRender(1);
    return;
  }
  clearCameraAnimationPreview();
  const historyBefore = captureHistorySnapshot();
  state.camera.matrix = composeMatrix(position, rotation, [1, 1, 1]);
  state.camera.lens = lens;
  state.camera.fov = fov;
  if (lens === 'fisheye' && state.camera.warp == null) state.camera.warp = 0.5;
  state.camera.resolution = resolution;
  refreshCameraTimelineInputs();
  syncToolbar();
  updateInspector();
  syncPinnedCameraCard(card);
  pushHistory(historyBefore);
  markProjectDirty();
  requestRender(1);
}

function bindPinnedCameraControls(card, subject) {
  if (subject.kind !== 'camera') return;
  for (const id of ['pos-x', 'pos-y', 'pos-z', 'rot-x', 'rot-y', 'rot-z', 'fov', 'res-w', 'res-h']) {
    card.querySelector(`[data-pinned-id="${id}"]`)
      ?.addEventListener('change', () => applyPinnedCameraInputs(card));
  }
  card.querySelector('[data-pinned-id="camera-lens"]')
    ?.addEventListener('change', () => applyPinnedCameraInputs(card));
  card.querySelector('[data-pinned-action="fit-keep"]')
    ?.addEventListener('click', () => fitCameraToSelection({
      aim: state.camera.aimFit === true,
      cameraCard: card,
    }));
  card.querySelector('[data-pinned-action="fit-crop-toggle"]')
    ?.addEventListener('click', () => {
      state.camera.cropAspect = state.camera.cropAspect === false;
      syncCameraFitToggles();
      markProjectDirty();
    });
  card.querySelector('[data-pinned-action="fit-aim-toggle"]')
    ?.addEventListener('click', () => {
      state.camera.aimFit = state.camera.aimFit !== true;
      syncCameraFitToggles();
      markProjectDirty();
    });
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
    markProjectDirty();
    requestRender(1);
  };
  const updateOpacity = (input) => {
    const percent = clamp(Number(input.value) || 0, 0, 100);
    object.opacity = percent / 100;
    for (const id of ['opacity-range', 'opacity-input']) {
      const peer = card.querySelector(`[data-pinned-id="${id}"]`);
      if (peer && peer !== input) peer.value = String(Math.round(percent));
    }
    markProjectDirty();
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
        markProjectDirty();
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
    if (node.matches('input, select, .hint')) node.dataset.pinnedId = node.id;
    if (node.matches('button')) node.dataset.pinnedAction = node.id;
    if (node.id === 'camera-fit-controls') node.dataset.pinnedPanel = 'fit';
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
  bindPinnedCameraControls(card, subject);
  inspectorStack.insertBefore(card, inspector);
  state.inspectorDismissed = true;
  setInspectorOpen(false);
}

function dismissInspector() {
  state.inspectorDismissed = true;
  setInspectorOpen(false);
  syncInspectorPin();
}

function clearSelectedParts() {
  state.selectedPart = null;
  state.selectedParts = [];
}

// Ordered, validated part selection entries. `state.selectedPart` stays the
// primary (last-selected) entry for single-part consumers, while
// `state.selectedParts` carries the multi-selection.
function partSelectionEntries() {
  const raw = Array.isArray(state.selectedParts) && state.selectedParts.length
    ? state.selectedParts
    : (state.selectedPart ? [state.selectedPart] : []);
  const out = [];
  const seen = new Set();
  for (const entry of raw) {
    if (!entry || !entry.objectId || !entry.part) continue;
    const key = `${entry.objectId}|${entry.part}`;
    if (seen.has(key)) continue;
    const object = state.objects.find((candidate) => candidate.id === entry.objectId);
    if (!object || object.kind !== 'svg') continue;
    const tree = vectorPartsFor(object);
    if (!tree || !tree.nodes.has(entry.part)) continue;
    seen.add(key);
    out.push({ objectId: entry.objectId, part: entry.part });
  }
  return out;
}

function selectedPartsForObject(objectId) {
  return partSelectionEntries().filter((entry) => entry.objectId === objectId);
}

function isSelectedPart(objectId, part) {
  return partSelectionEntries().some((entry) => entry.objectId === objectId && entry.part === part);
}

function samePartEntry(a, b) {
  return Boolean(a && b && a.objectId === b.objectId && a.part === b.part);
}

function setPartSelection(entries, { fallbackObjectId = null, syncObjects = true } = {}) {
  const valid = [];
  const seen = new Set();
  for (const entry of entries || []) {
    if (!entry || !entry.objectId || !entry.part) continue;
    const key = `${entry.objectId}|${entry.part}`;
    if (seen.has(key)) continue;
    const object = state.objects.find((candidate) => candidate.id === entry.objectId);
    if (!object || object.kind !== 'svg') continue;
    const tree = vectorPartsFor(object);
    if (!tree || !tree.nodes.has(entry.part)) continue;
    seen.add(key);
    valid.push({ objectId: entry.objectId, part: entry.part });
  }
  state.selectedParts = valid;
  state.selectedPart = valid.length ? { ...valid[valid.length - 1] } : null;
  if (syncObjects) {
    if (valid.length) {
      const ids = [];
      for (const entry of valid) {
        if (!ids.includes(entry.objectId)) ids.push(entry.objectId);
      }
      selectObjectIdsExact(state, ids);
      const primary = valid[valid.length - 1];
      state.selected = { kind: 'object', id: primary.objectId };
      state.selectionAnchor = { kind: 'object', id: primary.objectId };
      state.inspectorDismissed = Boolean(pinnedCardFor({ kind: 'object', id: primary.objectId }));
    } else if (fallbackObjectId) {
      selectObjectInState(state, fallbackObjectId, {
        additive: false,
        pinned: Boolean(pinnedCardFor({ kind: 'object', id: fallbackObjectId })),
      });
    }
  }
  return valid;
}

function selectVectorPart(objectId, partKey, { additive = false, toggle = false } = {}) {
  const object = state.objects.find((entry) => entry.id === objectId);
  if (!object) return null;
  const tree = vectorPartsFor(object);
  if (!object || object.kind !== 'svg' || !partKey || !tree?.nodes?.has(partKey)) {
    if (!additive) selectObject(objectId);
    return null;
  }
  if (!additive) {
    selectObjectInState(state, objectId, {
      additive: false,
      pinned: Boolean(pinnedCardFor({ kind: 'object', id: objectId })),
    });
    setPartSelection([{ objectId, part: partKey }], { syncObjects: true });
  } else {
    const entries = partSelectionEntries();
    const index = entries.findIndex((entry) => entry.objectId === objectId && entry.part === partKey);
    if (toggle && index >= 0) {
      entries.splice(index, 1);
    } else if (index < 0) {
      entries.push({ objectId, part: partKey });
    } else {
      // Shift-clicking an already selected part keeps it selected and makes
      // it the primary/anchor entry, matching the last-selected convention.
      entries.splice(index, 1);
      entries.push({ objectId, part: partKey });
    }
    setPartSelection(entries, { fallbackObjectId: objectId, syncObjects: true });
  }
  updateObjectList();
  updateInspector();
  syncTimelineForSelection();
  requestRender(1);
  return state.selectedPart ? { ...state.selectedPart } : null;
}

function selectObject(id, { additive = false } = {}) {
  clearSelectedParts();
  if (!id) {
    clearSelection();
    return;
  }
  selectObjectInState(state, id, {
    additive,
    pinned: Boolean(pinnedCardFor({ kind: 'object', id })),
  });
  updateObjectList();
  updateInspector();
  syncTimelineForSelection();
  requestRender(1);
}

function selectCamera({ additive = false, id = null } = {}) {
  clearSelectedParts();
  const camera = cameraRecordById(id)
    || (id ? null : activeCameraRecord());
  if (!camera) return;
  const activeChanged = camera.id !== state.activeCameraId || state.camera !== camera;
  const historyBefore = activeChanged ? captureHistorySnapshot() : null;
  activateCameraRecord(camera.id);
  selectCameraInState(state, {
    additive,
    pinned: Boolean(pinnedCardFor({ kind: 'camera' })),
    id: camera.id,
  });
  updateObjectList();
  updateInspector();
  syncTimelineForSelection();
  requestRender(1);
  if (historyBefore) {
    pushHistory(historyBefore);
    markProjectDirty();
  }
}

function clearSelection() {
  clearSelectedParts();
  clearSelectionInState(state);
  updateObjectList();
  updateInspector();
  syncTimelineForSelection();
  requestRender(1);
}

function eyeIcon(visible) {
  return `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">`
    + `<path d="M1.6 8S3.8 3.9 8 3.9 14.4 8 14.4 8s-2.2 4.1-6.4 4.1S1.6 8 1.6 8Z"/>`
    + `<circle cx="8" cy="8" r="1.9"/>`
    + (visible ? '' : '<path d="m2.2 2.2 11.6 11.6"/>')
    + '</svg>';
}

function makeEyeButton(visible, label, onToggle) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'eye';
  button.title = `${visible ? 'Hide' : 'Show'} ${label}`;
  button.setAttribute('aria-label', button.title);
  button.setAttribute('aria-pressed', String(visible));
  button.innerHTML = eyeIcon(visible);
  button.addEventListener('click', (event) => {
    event.stopPropagation();
    onToggle(!visible);
  });
  return button;
}

function partSubtreeKeys(object, partKeyValue) {
  const tree = object ? vectorPartsFor(object) : null;
  const node = tree?.nodes.get(partKeyValue);
  const keys = new Set([partKeyValue]);
  if (!node) return keys;
  const walk = (entry) => {
    for (const child of entry.children || []) {
      keys.add(child.key);
      walk(child);
    }
  };
  walk(node);
  return keys;
}

function setPartVisible(objectId, partKeyValue, visible) {
  const object = state.objects.find((entry) => entry.id === objectId);
  if (!object || !partKeyValue) return;
  const map = authoredPartVisibility(object);
  const currentlyVisible = map[partKeyValue] !== false;
  if (currentlyVisible === Boolean(visible)) return;
  const historyBefore = captureHistorySnapshot();
  if (visible) delete map[partKeyValue];
  else map[partKeyValue] = false;
  if (Object.keys(map).length) object.partVisibility = map;
  else delete object.partVisibility;
  if (!visible) {
    const hiddenKeys = partSubtreeKeys(object, partKeyValue);
    const remaining = partSelectionEntries().filter((entry) => !(
      entry.objectId === objectId && hiddenKeys.has(entry.part)
    ));
    if (remaining.length !== partSelectionEntries().length) {
      setPartSelection(remaining, { syncObjects: false });
    }
  }
  updateObjectList();
  updateInspector();
  pushHistory(historyBefore);
  requestRender(1);
}

function selectObjectSet(ids, { additive = false, primary = null } = {}) {
  const validIds = state.objects.map((object) => object.id);
  clearSelectedParts();
  if (!selectObjectSetInState(state, ids, { additive, primary, validIds })) return;
  updateObjectList();
  updateInspector();
  syncTimelineForSelection();
  requestRender(1);
}

function selectionContainsAll(ids) {
  return ids.length > 0 && ids.every((id) => state.selectedIds.includes(id));
}

let lastListClick = null;

function listClickIsDouble(kind, id) {
  const key = `${kind}:${id}`;
  const now = performance.now();
  const previous = lastListClick;
  lastListClick = { key, time: now };
  return Boolean(previous && previous.key === key && now - previous.time < 420);
}

function beginRowRename(kind, id) {
  const row = objectsEl.querySelector(`.object[data-id="${id}"]`);
  const hit = row?.querySelector('.row-hit');
  if (!row || !hit) return;
  const name = kind === 'group'
    ? groupById(id)?.name
    : kind === 'camera'
      ? cameraRecordById(id)?.name
      : state.objects.find((object) => object.id === id)?.name;
  if (!name) return;
  const hitRect = hit.getBoundingClientRect();
  const nameRect = hit.querySelector('.key')?.getBoundingClientRect();
  const hitStyle = getComputedStyle(hit);
  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'rename-input';
  input.value = name;
  input.spellcheck = false;
  input.style.boxSizing = 'border-box';
  input.style.width = `${Math.max(40, hitRect.width)}px`;
  input.style.height = `${Math.max(20, hitRect.height)}px`;
  input.style.fontSize = hitStyle.fontSize;
  input.style.fontWeight = hitStyle.fontWeight;
  input.style.lineHeight = hitStyle.lineHeight;
  if (nameRect) {
    input.style.paddingLeft = `${Math.max(4, nameRect.left - hitRect.left)}px`;
    input.style.paddingRight = `${Math.max(4, hitRect.right - nameRect.right)}px`;
  }
  input.addEventListener('click', (event) => event.stopPropagation());
  input.addEventListener('pointerdown', (event) => event.stopPropagation());
  let done = false;
  const finish = (commit) => {
    if (done) return;
    done = true;
    const next = input.value.trim();
    if (commit && next && next !== name) {
      if (kind === 'group') renameGroup(id, next);
      else if (kind === 'camera') renameCameraWithHistory(id, next);
      else renameObject(id, next);
    } else {
      updateObjectList();
    }
  };
  input.addEventListener('blur', () => finish(true));
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      finish(true);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      finish(false);
    }
  });
  row.draggable = false;
  row.replaceChild(input, hit);
  input.focus();
  input.select();
}

let listDragPayload = null;

const groupIsDescendantOf = (groupId, ancestorId) =>
  outlinerGroupIsDescendantOf(state, groupId, ancestorId);

const canDropListPayload = (payload, targetGroupId) =>
  outlinerCanDropListPayload(state, payload, targetGroupId);

function clearDragState() {
  objectsEl.classList.remove('drop-target');
  objectsEl.querySelectorAll('.object.dragging, .object.drop-target').forEach((row) => {
    row.classList.remove('dragging', 'drop-target');
  });
  hideDropIndicator();
}


function listEntryKey(entry) {
  if (!entry) return '';
  if (entry.kind === 'camera') return `camera:${entry.id || state.activeCameraId || 'camera'}`;
  if (entry.kind === 'group') return `group:${entry.groupId}`;
  return `object:${entry.id}`;
}

function listEntryIds(entry) {
  if (!entry) return [];
  if (entry.kind === 'camera') return [];
  if (entry.kind === 'group') {
    return groupMembers(entry.groupId, { onlyVisible: true }).map((object) => object.id);
  }
  return [entry.id];
}

function findListRow(entry) {
  const key = listEntryKey(entry);
  return state.listRows.findIndex((row) => listEntryKey(row) === key);
}

function finishListSelection(entries, primary) {
  clearSelectedParts();
  const ids = entries.flatMap(listEntryIds);
  state.selectedIds = [...new Set(ids)];
  state.cameraInSelection = entries.some((entry) => entry.kind === 'camera');
  const cameraEntry = primary?.kind === 'camera'
    ? primary
    : entries.find((entry) => entry.kind === 'camera');
  if (cameraEntry?.id) activateCameraRecord(cameraEntry.id);
  state.inspectorDismissed = primary?.kind === 'camera'
    ? Boolean(pinnedCardFor({ kind: 'camera' }))
    : primary?.kind === 'object'
      ? Boolean(pinnedCardFor({ kind: 'object', id: primary.id }))
      : false;
  if (primary?.kind === 'camera') {
    state.selected = { kind: 'camera', id: state.activeCameraId || primary.id || 'camera' };
    state.selectionAnchor = { kind: 'camera', id: state.selected.id };
  } else if (primary?.kind === 'group') {
    const groupIds = listEntryIds(primary);
    const lastGroupId = groupIds[groupIds.length - 1]
      || state.selectedIds[state.selectedIds.length - 1];
    state.selected = lastGroupId ? { kind: 'object', id: lastGroupId } : null;
  } else if (primary?.kind === 'object' && state.selectedIds.includes(primary.id)) {
    state.selected = { kind: 'object', id: primary.id };
  } else {
    const last = state.selectedIds[state.selectedIds.length - 1];
    state.selected = last ? { kind: 'object', id: last } : null;
  }
  updateObjectList();
  updateInspector();
  requestRender(1);
}

function toggleListEntry(entry) {
  clearSelectedParts();
  if (entry.kind === 'camera') {
    state.cameraInSelection = !state.cameraInSelection;
    if (!state.cameraInSelection) {
      if (state.selected?.kind === 'camera') {
        const last = state.selectedIds[state.selectedIds.length - 1];
        state.selected = last ? { kind: 'object', id: last } : null;
      }
    } else {
      if (entry.id) activateCameraRecord(entry.id);
      state.selected = { kind: 'camera', id: state.activeCameraId || entry.id || 'camera' };
      state.selectionAnchor = { kind: 'camera', id: state.selected.id };
    }
    updateObjectList();
    updateInspector();
    requestRender(1);
    return;
  }
  const ids = listEntryIds(entry);
  if (!ids.length) return;
  if (ids.every((id) => state.selectedIds.includes(id))) {
    state.selectedIds = state.selectedIds.filter((id) => !ids.includes(id));
  } else {
    state.selectedIds = [...state.selectedIds, ...ids.filter((id) => !state.selectedIds.includes(id))];
  }
  const last = state.selectedIds[state.selectedIds.length - 1];
  state.selected = last ? { kind: 'object', id: last } : null;
  updateObjectList();
  updateInspector();
  requestRender(1);
}

function selectSingleListEntry(entry) {
  if (entry.kind === 'camera') {
    finishListSelection([entry], entry);
    return;
  }
  finishListSelection([entry], entry);
}

function selectListEntry(entry, event) {
  const range = event.shiftKey && !event.metaKey && !event.ctrlKey;
  const toggle = event.metaKey || event.ctrlKey;
  if (range) {
    const anchorIndex = findListRow(state.selectionAnchor);
    const clickedIndex = findListRow(entry);
    if (anchorIndex >= 0 && clickedIndex >= 0) {
      // File-manager range: everything between the anchor row and the clicked
      // row. A group row contributes all of its visible children even when the
      // group is collapsed, so shift-selecting across groups behaves normally.
      const start = Math.min(anchorIndex, clickedIndex);
      const end = Math.max(anchorIndex, clickedIndex);
      const rows = state.listRows.slice(start, end + 1);
      finishListSelection(rows, entry);
      return;
    }
  }
  if (toggle) {
    toggleListEntry(entry);
    state.selectionAnchor = entry;
    return;
  }
  selectSingleListEntry(entry);
  state.selectionAnchor = entry;
}

const groupMembers = (groupId, options = {}) =>
  outlinerGroupMembers(state, groupId, { ...options, isVisible: objectVisible });

const groupChain = (object) => outlinerGroupChain(state, object);

function uniqueGroupName(base = 'Group') {
  const names = new Set(state.groups.map((group) => group.name));
  if (!names.has(base)) return base;
  let index = 2;
  while (names.has(`${base} ${index}`)) index += 1;
  return `${base} ${index}`;
}

const pruneEmptyGroups = () => outlinerPruneEmptyGroups(state);

function commonGroupAncestor(objects) {
  if (!objects.length) return null;
  const chains = objects.map((object) => groupChain(object).map((group) => group.id).reverse());
  if (chains.some((chain) => !chain.length)) return null;
  let common = null;
  for (let index = 0; index < chains[0].length; index++) {
    const id = chains[0][index];
    if (chains.every((chain) => chain[index] === id)) common = id;
    else break;
  }
  return common;
}

function groupSelectedObjects() {
  const objects = selectedObjects();
  if (!objects.length) return;
  const historyBefore = captureHistorySnapshot();
  const parentId = commonGroupAncestor(objects);
  const selectedOrders = objects
    .map((object) => object.order)
    .filter((order) => Number.isFinite(order));
  const group = {
    id: `group${++state.groupSeq}`,
    name: uniqueGroupName(),
    visible: true,
    collapsed: false,
    parentId,
    order: selectedOrders.length ? Math.min(...selectedOrders) : nextOrder(parentId),
  };
  state.groups.push(group);
  objects.forEach((object, index) => {
    object.groupId = group.id;
    object.order = index;
  });
  pruneEmptyGroups();
  updateObjectList();
  updateInspector();
  pushHistory(historyBefore);
  requestRender(1);
}

function ungroupSelectedObjects() {
  const grouped = selectedObjects().filter((object) => object.groupId);
  if (!grouped.length) return;
  const historyBefore = captureHistorySnapshot();
  for (const object of grouped) {
    const group = groupById(object.groupId);
    object.groupId = group?.parentId || null;
  }
  pruneEmptyGroups();
  updateObjectList();
  updateInspector();
  pushHistory(historyBefore);
  requestRender(1);
}

function setObjectVisible(id, visible) {
  const object = state.objects.find((entry) => entry.id === id);
  if (!object || (object.visible !== false) === visible) return;
  const historyBefore = captureHistorySnapshot();
  object.visible = Boolean(visible);
  if (!objectVisible(object)) {
    state.selectedIds = state.selectedIds.filter((selectedId) => selectedId !== id);
    if (state.selected?.kind === 'object' && state.selected.id === id) {
      const last = state.selectedIds[state.selectedIds.length - 1];
      state.selected = last ? { kind: 'object', id: last } : null;
    }
  }
  updateObjectList();
  updateInspector();
  pushHistory(historyBefore);
  requestRender(1);
}

function setGroupVisible(id, visible) {
  const group = groupById(id);
  if (!group || (group.visible !== false) === visible) return;
  const historyBefore = captureHistorySnapshot();
  group.visible = Boolean(visible);
  if (!visible) {
    const hiddenIds = new Set(groupMembers(id).map((object) => object.id));
    state.selectedIds = state.selectedIds.filter((selectedId) => !hiddenIds.has(selectedId));
    if (state.selected?.kind === 'object' && hiddenIds.has(state.selected.id)) {
      const last = state.selectedIds[state.selectedIds.length - 1];
      state.selected = last ? { kind: 'object', id: last } : null;
    }
  }
  updateObjectList();
  updateInspector();
  pushHistory(historyBefore);
  requestRender(1);
}

function toggleGroupCollapsed(id) {
  const group = groupById(id);
  if (!group) return;
  group.collapsed = !group.collapsed;
  markProjectDirty();
  const row = objectsEl.querySelector(`.object.group[data-id="${id}"]`);
  const children = row?.nextElementSibling;
  if (!row || !children?.classList.contains('group-children')) {
    updateObjectList();
    return;
  }
  row.classList.toggle('collapsed', group.collapsed);
  row.querySelector('.disclosure')?.setAttribute('aria-expanded', String(!group.collapsed));
  children.classList.toggle('collapsed', group.collapsed);
}

function renameGroup(id, name) {
  const group = groupById(id);
  const next = String(name || '').trim();
  if (!group || !next || group.name === next) return;
  const historyBefore = captureHistorySnapshot();
  group.name = next;
  updateObjectList();
  pushHistory(historyBefore);
  markProjectDirty();
}

function renameObject(id, name) {
  const object = state.objects.find((entry) => entry.id === id);
  const next = String(name || '').trim();
  if (!object || !next || object.name === next) return;
  const historyBefore = captureHistorySnapshot();
  object.name = next;
  object.name = uniqueNameWithin(next, object.id);
  updateObjectList();
  updateInspector();
  pushHistory(historyBefore);
  markProjectDirty();
}

function uniqueNameWithin(name, selfId) {
  const names = new Set(state.objects
    .filter((object) => object.id !== selfId)
    .map((object) => object.name));
  if (!names.has(name)) return name;
  let index = 2;
  while (names.has(`${name} ${index}`)) index += 1;
  return `${name} ${index}`;
}

function updateGroupButtons() {
  groupSelectedButton.disabled = state.selectedIds.length === 0;
  ungroupSelectedButton.disabled = !selectedObjects().some((object) => object.groupId);
}

const nodeParentId = (kind, node) => outlinerNodeParentId(kind, node);

const ensureNodeOrders = () => outlinerEnsureNodeOrders(state);

const childrenOf = (parentId, options = {}) => outlinerChildrenOf(state, parentId, options);

const nextOrder = (parentId) => outlinerNextOrder(state, parentId);

let dropIndicatorEl = null;
let listDropPosition = null;

function entryKey(entry) {
  return `${entry.kind}:${entry.node.id}`;
}

const orderedEntryIndex = (parentId, kind, id) =>
  outlinerOrderedEntryIndex(state, parentId, kind, id);

const vectorPartsCache = new WeakMap();

/**
 * Derived SVG part tree for the outliner. Vector assets render as an automatic,
 * non-document group whose rows mirror nested <g>/shape parts with ids or
 * labels; rows are backed by the same keys animation tracks address.
 */
function vectorPartsFor(object) {
  const scene = object?.scene || object?.renderScene;
  if (!scene) return null;
  const cached = vectorPartsCache.get(scene);
  if (cached) return cached;
  const flat = collectParts(scene).filter((part) => part.key);
  if (!flat.length) {
    const empty = { roots: [], nodes: new Map(), flat: [] };
    vectorPartsCache.set(scene, empty);
    return empty;
  }
  const nodes = new Map();
  for (const part of flat) {
    nodes.set(part.key, {
      key: part.key,
      label: part.label || part.key,
      tag: part.tag || '',
      kind: part.kind || 'shape',
      parentKey: part.parentKey || null,
      children: [],
      descendantCount: 0,
    });
  }
  const roots = [];
  for (const node of nodes.values()) {
    const parent = node.parentKey && node.parentKey !== node.key ? nodes.get(node.parentKey) : null;
    if (parent) parent.children.push(node);
    else roots.push(node);
  }
  const countDescendants = (node) => {
    let count = 0;
    for (const child of node.children) count += 1 + countDescendants(child);
    node.descendantCount = count;
    return count;
  };
  roots.forEach(countDescendants);
  const result = { roots, nodes, flat };
  vectorPartsCache.set(scene, result);
  return result;
}

function selectedPartKey(object = selectedObject()) {
  const selection = state.selectedPart;
  if (!selection || !object || selection.objectId !== object.id) return null;
  if (!state.selectedIds.includes(object.id)) return null;
  const tree = vectorPartsFor(object);
  if (!tree || !tree.nodes.has(selection.part)) return null;
  return selection.part;
}

function vectorPartLabel(object, partKey) {
  const tree = object ? vectorPartsFor(object) : null;
  const node = tree?.nodes?.get(partKey);
  return node?.label || partKey;
}

function syncOutlinerPartSelection() {
  if (!objectsEl) return;
  const entries = partSelectionEntries();
  const primary = state.selectedPart && entries.some((entry) => samePartEntry(entry, state.selectedPart))
    ? state.selectedPart
    : null;
  const partObjectIds = new Set(entries.map((entry) => entry.objectId));
  for (const row of objectsEl.querySelectorAll('.object[data-id]')) {
    const id = row.dataset.id;
    if (id === 'camera') continue;
    const partSelected = partObjectIds.has(id);
    row.setAttribute('aria-current', String(!partSelected && state.selectedIds.includes(id)));
    row.classList.toggle('primary', !partSelected
      && state.selected?.kind === 'object' && state.selected.id === id);
  }
  for (const row of objectsEl.querySelectorAll('.vector-part, .vector-part-group')) {
    const selected = entries.some((entry) => entry.objectId === row.dataset.objectId && entry.part === row.dataset.part);
    const isPrimary = Boolean(primary && primary.objectId === row.dataset.objectId && primary.part === row.dataset.part);
    row.setAttribute('aria-current', String(selected));
    row.classList.toggle('primary', isPrimary);
  }
}

function makeDisclosureButton(collapsed, onToggle) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'disclosure';
  button.innerHTML = '<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m2.5 4.5 3.5 3 3.5-3"/></svg>';
  button.title = collapsed ? 'Expand group' : 'Collapse group';
  button.setAttribute('aria-label', button.title);
  button.setAttribute('aria-expanded', String(!collapsed));
  button.addEventListener('click', (event) => {
    event.stopPropagation();
    onToggle();
  });
  return button;
}

function toggleDisclosureState(set, key, row, wrap, button) {
  const collapsed = !set.has(key);
  if (collapsed) set.add(key);
  else set.delete(key);
  row.classList.toggle('collapsed', collapsed);
  wrap?.classList.toggle('collapsed', collapsed);
  const title = collapsed ? 'Expand group' : 'Collapse group';
  button.title = title;
  button.setAttribute('aria-label', title);
  button.setAttribute('aria-expanded', String(!collapsed));
}

function rowDropPosition(event, row, entry) {
  const depth = Number(row.dataset.depth) || 0;
  const rect = row.getBoundingClientRect();
  const after = event.clientY >= rect.top + rect.height / 2;
  if (entry.kind === 'group') {
    const group = entry.node;
    if (after) {
      return { parentId: group.id, index: 0, depth: depth + 1, top: rect.bottom + 1 };
    }
    return {
      parentId: group.parentId || null,
      index: orderedEntryIndex(group.parentId || null, 'group', group.id),
      depth,
      top: rect.top,
    };
  }
  const object = entry.node;
  const parentId = object.groupId || null;
  const index = orderedEntryIndex(parentId, 'object', object.id);
  return {
    parentId,
    index: Math.max(0, index) + (after ? 1 : 0),
    depth,
    top: after ? rect.bottom + 1 : rect.top,
  };
}

function rootDropPosition() {
  const rows = objectsEl.querySelectorAll('.object');
  const last = rows[rows.length - 1];
  return {
    parentId: null,
    index: childrenOf(null).length,
    depth: 0,
    top: last ? last.getBoundingClientRect().bottom + 1 : objectsEl.getBoundingClientRect().top + 6,
  };
}

function showDropIndicator(position) {
  if (!position) return;
  listDropPosition = position;
  if (!dropIndicatorEl || !dropIndicatorEl.isConnected) {
    dropIndicatorEl = document.createElement('div');
    dropIndicatorEl.className = 'drop-indicator';
    dropIndicatorEl.innerHTML = '<svg viewBox="0 0 100 10" preserveAspectRatio="none" aria-hidden="true"><path d="M1 9 C1 3 4 1 10 1 H90 C96 1 99 3 99 9"/></svg>';
    objectsEl.appendChild(dropIndicatorEl);
  }
  const objectsRect = objectsEl.getBoundingClientRect();
  const left = 8 + position.depth * 14 + 18;
  const width = Math.max(60, objectsEl.clientWidth - left - 8);
  dropIndicatorEl.style.left = `${left}px`;
  dropIndicatorEl.style.width = `${width}px`;
  dropIndicatorEl.style.top = `${position.top - objectsRect.top + objectsEl.scrollTop - 10}px`;
}

function hideDropIndicator() {
  listDropPosition = null;
  dropIndicatorEl?.remove();
  dropIndicatorEl = null;
}

function attachRowDropTarget(row, entry) {
  row.addEventListener('dragover', (event) => {
    const coarseTarget = entry.kind === 'group' ? entry.node.id : entry.node.groupId;
    if (!canDropListPayload(listDragPayload, coarseTarget)) return;
    const position = rowDropPosition(event, row, entry);
    if (!canDropListPayload(listDragPayload, position.parentId)) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
    row.classList.add('drop-target');
    showDropIndicator(position);
  });
  row.addEventListener('dragleave', (event) => {
    if (!row.contains(event.relatedTarget)) row.classList.remove('drop-target');
  });
  row.addEventListener('drop', (event) => {
    event.preventDefault();
    event.stopPropagation();
    row.classList.remove('drop-target');
    applyListDropAt(listDragPayload, listDropPosition || rowDropPosition(event, row, entry));
  });
}

function renumberEntries(entries) {
  entries.forEach((entry, index) => {
    entry.node.order = index;
  });
}

function applyListDropAt(payload, position) {
  if (!payload || !position || !canDropListPayload(payload, position.parentId)) {
    clearDragState();
    return;
  }
  const targetParentId = position.parentId || null;
  if (targetParentId && !groupById(targetParentId)) {
    clearDragState();
    return;
  }
  const moving = payload.kind === 'group'
    ? [{ kind: 'group', node: groupById(payload.id) }].filter((entry) => entry.node)
    : state.objects
      .filter((object) => (payload.ids || []).includes(object.id))
      .map((object) => ({ kind: 'object', node: object }));
  if (!moving.length) {
    clearDragState();
    return;
  }
  const historyBefore = captureHistorySnapshot();
  const movingKeys = new Set(moving.map(entryKey));
  const isMoving = (entry) => movingKeys.has(entryKey(entry));
  const sourceParents = new Set(moving.map((entry) => nodeParentId(entry.kind, entry.node)));
  const targetCurrent = childrenOf(targetParentId);
  let insertIndex = Number.isInteger(position.index) ? position.index : targetCurrent.length;
  insertIndex = Math.max(0, Math.min(insertIndex, targetCurrent.length));
  insertIndex -= targetCurrent.slice(0, insertIndex).filter(isMoving).length;
  const targetList = targetCurrent.filter((entry) => !isMoving(entry));
  insertIndex = Math.max(0, Math.min(insertIndex, targetList.length));
  targetList.splice(insertIndex, 0, ...moving);
  for (const entry of moving) {
    if (entry.kind === 'group') entry.node.parentId = targetParentId;
    else entry.node.groupId = targetParentId;
  }
  for (const parentId of sourceParents) {
    if ((parentId || null) === targetParentId) continue;
    renumberEntries(childrenOf(parentId));
  }
  renumberEntries(targetList);
  const targetGroup = targetParentId ? groupById(targetParentId) : null;
  if (targetGroup) targetGroup.collapsed = false;
  pruneEmptyGroups();
  listDragPayload = null;
  clearDragState();
  updateObjectList();
  updateInspector();
  pushHistory(historyBefore);
  requestRender(1);
}

function applyListDrop(payload, targetGroupId = null) {
  const parentId = targetGroupId || null;
  applyListDropAt(payload, {
    parentId,
    index: childrenOf(parentId).length,
    depth: 0,
    top: 0,
  });
}

function updateObjectList() {
  state.cameraFitInfo = null;
  ensureNodeOrders();
  objectsEl.innerHTML = '';
  dropIndicatorEl = null;
  const cameras = cameraRecords();
  const totalItems = state.objects.length + cameras.length;
  objectCount.textContent = `${totalItems} ${totalItems === 1 ? 'item' : 'items'}`;
  const listRows = [];

  for (const camera of cameras) {
    const active = camera.id === state.activeCameraId;
    const primary = cameraSelected() && (state.selected?.id || state.activeCameraId) === camera.id;
    const cameraRow = document.createElement('div');
    cameraRow.className = 'object camera';
    cameraRow.classList.toggle('active-camera', active);
    cameraRow.dataset.id = camera.id || 'camera';
    cameraRow.setAttribute('aria-current', String(primary || (state.cameraInSelection && active)));
    cameraRow.classList.toggle('primary', primary);
    const cameraSpacer = document.createElement('span');
    cameraSpacer.className = 'eye-spacer';
    const cameraHit = document.createElement('button');
    cameraHit.type = 'button';
    cameraHit.className = 'row-hit';
    cameraHit.title = active
      ? 'Active scene camera · Shift/Ctrl-click to keep the current object selection'
      : 'Click to edit and make active · Shift/Ctrl-click to keep the current object selection';
    const cameraSwatch = document.createElement('span');
    cameraSwatch.className = 'swatch';
    const cameraName = document.createElement('span');
    cameraName.className = 'key';
    cameraName.textContent = camera.name || 'Camera';
    const cameraKind = document.createElement('span');
    cameraKind.className = 'kind';
    cameraKind.textContent = active ? 'ACTIVE' : 'CAM';
    cameraHit.append(cameraSwatch, cameraName, cameraKind);
    cameraHit.addEventListener('click', (event) => {
      const activeChanged = camera.id !== state.activeCameraId || state.camera !== camera;
      const historyBefore = activeChanged ? captureHistorySnapshot() : null;
      activateCameraRecord(camera.id);
      selectListEntry({ kind: 'camera', id: camera.id }, event);
      if (historyBefore) {
        pushHistory(historyBefore);
        markProjectDirty();
      }
    });
    cameraHit.addEventListener('dblclick', (event) => {
      event.preventDefault();
      activateCameraRecord(camera.id);
      selectCamera({ id: camera.id });
      setViewMode('camera');
    });
    cameraRow.addEventListener('contextmenu', (event) => {
      if (voxelStudio?.active()) return;
      showCameraContextMenu(event, camera, { worldView: false });
    });
    cameraRow.append(cameraSpacer, cameraHit);
    objectsEl.appendChild(cameraRow);
    listRows.push({ kind: 'camera', id: camera.id });
  }

  const appendVectorPartRow = (node, object, depth, container, partVisibility = authoredPartVisibility(object)) => {
    const hasChildren = node.children.length > 0;
    const selected = isSelectedPart(object.id, node.key);
    const primaryPart = Boolean(state.selectedPart
      && state.selectedPart.objectId === object.id
      && state.selectedPart.part === node.key);
    const row = document.createElement('div');
    row.className = hasChildren ? 'object vector-part-group' : 'object vector-part';
    row.dataset.objectId = object.id;
    row.dataset.part = node.key;
    row.dataset.depth = String(depth);
    row.style.paddingLeft = `${depth * 14}px`;
    row.draggable = false;
    row.addEventListener('contextmenu', (event) => {
      if (voxelStudio?.active()) return;
      showObjectContextMenu(event, object);
    });
    row.setAttribute('aria-current', String(selected));
    row.classList.toggle('primary', primaryPart);
    const ownVisible = partVisibility[node.key] !== false;
    const effectiveVisible = partVisibleStatic(object, node.key);
    row.classList.toggle('eye-off', !effectiveVisible);
    row.title = `${node.tag || node.kind} · ${node.key}`;
    const eye = makeEyeButton(ownVisible, node.label || node.key, (visible) => {
      setPartVisible(object.id, node.key, visible);
    });
    const hit = document.createElement('button');
    hit.type = 'button';
    hit.className = 'row-hit';
    const swatch = document.createElement('span');
    swatch.className = 'swatch';
    const name = document.createElement('span');
    name.className = 'key';
    name.textContent = node.label || node.key;
    hit.append(swatch, name);
    if (!hasChildren) {
      const kind = document.createElement('span');
      kind.className = 'kind';
      kind.textContent = node.kind === 'shape'
        ? String(node.tag || 'shape').toUpperCase()
        : (node.kind === 'image' ? 'IMG' : 'PART');
      hit.append(kind);
    }
    hit.addEventListener('click', (event) => {
      if (event.shiftKey) {
        selectVectorPart(object.id, node.key, { additive: true, toggle: false });
        return;
      }
      if (event.metaKey || event.ctrlKey) {
        selectVectorPart(object.id, node.key, { additive: true, toggle: true });
        return;
      }
      selectVectorPart(object.id, node.key);
    });
    row.append(eye, hit);
    let childrenWrap = null;
    if (hasChildren) {
      const collapseKey = `${object.id}|${node.key}`;
      const collapsed = state.vectorPartCollapsed.has(collapseKey);
      const disclosure = makeDisclosureButton(collapsed, () => {
        toggleDisclosureState(state.vectorPartCollapsed, collapseKey, row, childrenWrap, disclosure);
      });
      const spacer = document.createElement('span');
      spacer.className = 'row-spacer';
      const count = document.createElement('span');
      count.className = 'kind row-count';
      count.textContent = `${node.descendantCount} ${node.descendantCount === 1 ? 'item' : 'items'}`;
      row.append(disclosure, spacer, count);
      row.classList.toggle('collapsed', collapsed);
      row.addEventListener('click', (event) => {
        if (event.target.closest('.row-hit, .disclosure, button, input, select')) return;
        if (event.shiftKey) {
          selectVectorPart(object.id, node.key, { additive: true, toggle: false });
        } else if (event.metaKey || event.ctrlKey) {
          selectVectorPart(object.id, node.key, { additive: true, toggle: true });
        } else {
          selectVectorPart(object.id, node.key);
        }
      });
    }
    container.appendChild(row);
    if (hasChildren) {
      const collapseKey = `${object.id}|${node.key}`;
      childrenWrap = document.createElement('div');
      childrenWrap.className = 'group-children';
      childrenWrap.classList.toggle('collapsed', state.vectorPartCollapsed.has(collapseKey));
      const inner = document.createElement('div');
      inner.className = 'group-children-inner';
      childrenWrap.appendChild(inner);
      container.appendChild(childrenWrap);
      for (const child of node.children) {
        appendVectorPartRow(child, object, depth + 1, inner, partVisibility);
      }
    }
  };

  const appendObjectRow = (object, { inGroup = false, depth = 0, container = objectsEl } = {}) => {
    const vectorTree = object.kind === 'svg' ? vectorPartsFor(object) : null;
    const vectorRoots = vectorTree?.roots || [];
    const hasParts = vectorRoots.length > 0;
    const partSelected = selectedPartsForObject(object.id).length > 0;
    const objectCurrent = !partSelected && state.selectedIds.includes(object.id);
    const row = document.createElement('div');
    row.className = `object${inGroup ? ' child' : ''}${hasParts ? ' vector-group' : ''}`;
    row.dataset.id = object.id;
    row.dataset.depth = String(depth);
    row.style.paddingLeft = `${depth * 14}px`;
    row.draggable = true;
    row.addEventListener('dragstart', (event) => {
      const ids = state.selectedIds.includes(object.id) && state.selectedIds.length
        ? [...state.selectedIds]
        : [object.id];
      listDragPayload = { kind: 'objects', ids };
      row.classList.add('dragging');
      if (event.dataTransfer) {
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('text/plain', `objects:${ids.join(',')}`);
      }
    });
    row.addEventListener('dragend', clearDragState);
    attachRowDropTarget(row, { kind: 'object', node: object });
    row.addEventListener('contextmenu', (event) => {
      if (voxelStudio?.active()) return;
      showObjectContextMenu(event, object);
    });
    row.setAttribute('aria-current', String(objectCurrent));
    row.classList.toggle('primary', !partSelected
      && state.selected?.kind === 'object' && state.selected.id === object.id);
    row.classList.toggle('eye-off', !objectVisible(object));
    row.append(makeEyeButton(object.visible !== false, object.name, (visible) => setObjectVisible(object.id, visible)));
    const hit = document.createElement('button');
    hit.type = 'button';
    hit.className = 'row-hit';
    const swatch = document.createElement('span');
    swatch.className = 'swatch';
    const name = document.createElement('span');
    name.className = 'key';
    name.textContent = object.name;
    const kind = document.createElement('span');
    kind.className = 'kind';
    kind.textContent = object.kindLabel || 'SVG';
    hit.append(swatch, name);
    if (!hasParts) hit.append(kind);
    hit.addEventListener('click', (event) => {
      if (!event.shiftKey && !event.metaKey && !event.ctrlKey && listClickIsDouble('object', object.id)) {
        beginRowRename('object', object.id);
        return;
      }
      selectListEntry({ kind: 'object', id: object.id }, event);
    });
    row.append(hit);
    let childrenWrap = null;
    if (hasParts) {
      const collapsed = state.vectorCollapsed.has(object.id);
      const disclosure = makeDisclosureButton(collapsed, () => {
        toggleDisclosureState(state.vectorCollapsed, object.id, row, childrenWrap, disclosure);
      });
      const spacer = document.createElement('span');
      spacer.className = 'row-spacer';
      const outerKind = document.createElement('span');
      outerKind.className = 'kind';
      outerKind.textContent = object.kindLabel || 'SVG';
      row.append(disclosure, spacer, outerKind);
      row.classList.toggle('collapsed', collapsed);
      row.addEventListener('click', (event) => {
        if (event.target.closest('.row-hit, .eye, .disclosure, button, input, select')) return;
        if (!event.shiftKey && !event.metaKey && !event.ctrlKey && listClickIsDouble('object', object.id)) {
          beginRowRename('object', object.id);
          return;
        }
        selectListEntry({ kind: 'object', id: object.id }, event);
      });
    }
    container.appendChild(row);
    listRows.push({ kind: 'object', id: object.id });
    if (hasParts) {
      const collapsed = state.vectorCollapsed.has(object.id);
      childrenWrap = document.createElement('div');
      childrenWrap.className = 'group-children';
      childrenWrap.classList.toggle('collapsed', collapsed);
      const inner = document.createElement('div');
      inner.className = 'group-children-inner';
      childrenWrap.appendChild(inner);
      container.appendChild(childrenWrap);
      const partVisibility = authoredPartVisibility(object);
      for (const part of vectorRoots) {
        appendVectorPartRow(part, object, depth + 1, inner, partVisibility);
      }
    }
  };

  const appendGroup = (group, depth = 0, container = objectsEl) => {
    const members = groupMembers(group.id);
    if (!members.length && !state.groups.some((child) => child.parentId === group.id)) return;
    const ids = members.map((object) => object.id);
    const row = document.createElement('div');
    row.className = 'object group';
    row.dataset.id = group.id;
    row.dataset.group = 'true';
    row.dataset.depth = String(depth);
    row.style.paddingLeft = `${depth * 14}px`;
    row.draggable = true;
    row.addEventListener('dragstart', (event) => {
      listDragPayload = { kind: 'group', id: group.id };
      row.classList.add('dragging');
      if (event.dataTransfer) {
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('text/plain', `group:${group.id}`);
      }
    });
    row.addEventListener('dragend', clearDragState);
    attachRowDropTarget(row, { kind: 'group', node: group });
    row.setAttribute('aria-current', String(selectionContainsAll(ids)));
    row.classList.toggle('eye-off', group.visible === false);
    const eye = makeEyeButton(group.visible !== false, group.name, (visible) => setGroupVisible(group.id, visible));
    const hit = document.createElement('button');
    hit.type = 'button';
    hit.className = 'row-hit';
    const swatch = document.createElement('span');
    swatch.className = 'swatch';
    const name = document.createElement('span');
    name.className = 'key';
    name.textContent = group.name;
    hit.append(swatch, name);
    hit.title = 'Select the group';
    hit.addEventListener('click', (event) => {
      if (!event.shiftKey && !event.metaKey && !event.ctrlKey && listClickIsDouble('group', group.id)) {
        beginRowRename('group', group.id);
        return;
      }
      selectListEntry({ kind: 'group', groupId: group.id }, event);
    });
    const disclosure = document.createElement('button');
    disclosure.type = 'button';
    disclosure.className = 'disclosure';
    disclosure.innerHTML = '<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m2.5 4.5 3.5 3 3.5-3"/></svg>';
    disclosure.title = group.collapsed ? 'Expand group' : 'Collapse group';
    disclosure.setAttribute('aria-label', disclosure.title);
    disclosure.setAttribute('aria-expanded', String(!group.collapsed));
    disclosure.addEventListener('click', (event) => {
      event.stopPropagation();
      toggleGroupCollapsed(group.id);
    });
    row.classList.toggle('collapsed', group.collapsed);
    const spacer = document.createElement('span');
    spacer.className = 'row-spacer';
    const count = document.createElement('span');
    count.className = 'kind row-count';
    count.textContent = `${members.length} ${members.length === 1 ? 'item' : 'items'}`;
    row.append(eye, hit, disclosure, spacer, count);
    row.addEventListener('click', (event) => {
      if (event.target.closest('.row-hit, .eye, .disclosure, button, input, select')) return;
      if (!event.shiftKey && !event.metaKey && !event.ctrlKey && listClickIsDouble('group', group.id)) {
        beginRowRename('group', group.id);
        return;
      }
      selectListEntry({ kind: 'group', groupId: group.id }, event);
    });
    container.appendChild(row);
    listRows.push({ kind: 'group', groupId: group.id });
    const childrenWrap = document.createElement('div');
    childrenWrap.className = 'group-children';
    childrenWrap.classList.toggle('collapsed', group.collapsed);
    const childrenInner = document.createElement('div');
    childrenInner.className = 'group-children-inner';
    childrenWrap.appendChild(childrenInner);
    container.appendChild(childrenWrap);
    for (const child of childrenOf(group.id)) {
      if (child.kind === 'group') appendGroup(child.node, depth + 1, childrenInner);
      else appendObjectRow(child.node, { inGroup: true, depth: depth + 1, container: childrenInner });
    }
  };

  for (const child of childrenOf(null)) {
    if (child.kind === 'group') appendGroup(child.node, 0, objectsEl);
    else appendObjectRow(child.node, { container: objectsEl });
  }

  state.listRows = listRows;
  const primaryRow = objectsEl.querySelector('.object.primary');
  if (primaryRow) primaryRow.scrollIntoView({ block: 'nearest' });
  updateGroupButtons();
  updateAlignPanel();
  syncPlayUI();
  if (state.workbenchPanel === 'timeline') syncTimelineUI();
}

objectsEl.addEventListener('dragover', (event) => {
  if (event.target !== objectsEl || !canDropListPayload(listDragPayload, null)) return;
  event.preventDefault();
  objectsEl.classList.add('drop-target');
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
  showDropIndicator(rootDropPosition());
});
objectsEl.addEventListener('dragleave', (event) => {
  if (event.target === objectsEl) objectsEl.classList.remove('drop-target');
});
objectsEl.addEventListener('drop', (event) => {
  if (event.target !== objectsEl) return;
  event.preventDefault();
  applyListDropAt(listDragPayload, listDropPosition || rootDropPosition());
});

function selectedMatrix() {
  const object = selectedObject();
  return object ? object.matrix : cameraSelected() ? state.camera.matrix : null;
}

function updateMaterialProperties(object = selectedObject()) {
  if (!materialProperties) return;
  const target = object && state.graphTargetId === object.id ? state.graphEditor : null;
  // Resolution is derived from the object's projected size. Keep older
  // documents' Foam resolution property as an internal floor, not a knob.
  const properties = (target?.getProperties?.() || []).filter(
    (property) => !/^(foam resolution|minimum texture size)$/i.test(String(property.name || '').trim()),
  );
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

function syncMapMaterialUI(object, camera) {
  const show = !camera && Boolean(object) && (object.kind === 'cube' || object.kind === 'extrusion');
  if (mapMaterialRow) mapMaterialRow.hidden = !show;
  if (mapMaterialSizeRow) mapMaterialSizeRow.hidden = !show;
  if (mapMaterialRotationRow) mapMaterialRotationRow.hidden = !show;
  if (!show || !mapMaterialSelect) return;
  const material = materialForObject(object);
  mapMaterialSelect.replaceChildren();
  const none = document.createElement('option');
  none.value = '';
  none.textContent = 'None';
  mapMaterialSelect.appendChild(none);
  for (const entry of state.materials) {
    const option = document.createElement('option');
    option.value = entry.id;
    option.textContent = entry.name || entry.id;
    mapMaterialSelect.appendChild(option);
  }
  const newChecker = document.createElement('option');
  newChecker.value = 'new:checker';
  newChecker.textContent = 'New checker';
  const newGrid = document.createElement('option');
  newGrid.value = 'new:grid';
  newGrid.textContent = 'New grid';
  const newTriplanar = document.createElement('option');
  newTriplanar.value = 'new:triplanar';
  newTriplanar.textContent = 'New triplanar';
  mapMaterialSelect.append(newChecker, newGrid, newTriplanar);
  mapMaterialSelect.value = material?.id || '';
  if (mapMaterialSizeInput) {
    mapMaterialSizeInput.value = String(material?.tileSize ?? 100);
    mapMaterialSizeInput.disabled = !material;
  }
  if (mapMaterialRotationInput) {
    mapMaterialRotationInput.value = String(material?.rotation ?? 0);
    mapMaterialRotationInput.disabled = !material;
  }
}

function writeMapMaterialNumber(field, value, min, max) {
  const object = selectedObject();
  const material = materialForObject(object);
  if (!material) return;
  const next = clamp(Number(value) || 0, min, max);
  if (Number(material[field]) === next) return;
  const historyBefore = captureHistorySnapshot();
  material[field] = next;
  pushHistory(historyBefore);
  markProjectDirty();
  updateInspector();
  requestFullRender();
}

mapMaterialSelect?.addEventListener('change', () => {
  const object = selectedObject();
  if (!object) return;
  const historyBefore = captureHistorySnapshot();
  const value = mapMaterialSelect.value;
  if (value.startsWith('new:')) {
    const material = createMapMaterial(value.slice(4));
    object.materialId = material.id;
  } else {
    object.materialId = value || null;
  }
  pushHistory(historyBefore);
  markProjectDirty();
  updateInspector();
  requestFullRender();
});
mapMaterialSizeInput?.addEventListener('change', () => {
  writeMapMaterialNumber('tileSize', mapMaterialSizeInput.value, 1, 100000);
});
mapMaterialRotationInput?.addEventListener('change', () => {
  writeMapMaterialNumber('rotation', mapMaterialRotationInput.value, -360, 360);
});

function updateInspector() {
  syncInspectorPin();
  updateCameraFitControls();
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
  const preview = object ? previewEntry(object) : null;
  const cameraKeyEditing = Boolean(camera && cameraTimelineKeyEditing());
  const attachedObjectMatrix = object ? objectEffectiveAttachmentMatrix(object) : null;
  const attachedCameraMatrix = camera ? cameraEffectiveAttachmentMatrix(state.camera) : null;
  const matrix = object
    ? (preview?.matrix || attachedObjectMatrix || object.matrix)
    : (cameraKeyEditing
      ? state.cameraAnimationPreview.matrix
      : (attachedCameraMatrix || state.camera.matrix));
  const parts = decompose(matrix);
  const selectedPart = object ? selectedPartKey(object) : null;
  if (object && selectedPart) {
    const authored = authoredPartDeltas(object)[selectedPart] || M2.identity();
    const partTrs = decomposePartAffine(authored);
    parts.position = partTrs.position;
    parts.rotation = partTrs.rotation;
    parts.scale = partTrs.scale;
  }
  state.syncingInspector = true;
  selName.textContent = object
    ? (selectedPart ? `${object.name} · ${vectorPartLabel(object, selectedPart)}` : object.name)
    : (state.camera?.name || 'Camera');
  const partCount = partSelectionEntries().length;
  selKind.textContent = object
    ? (selectedPart ? (partCount > 1 ? `${partCount} PARTS` : 'PART') : (object.kindLabel || 'SVG'))
    : 'CAM';
  posInputs.forEach((input, index) => { input.value = roundText(parts.position[index]); });
  rotInputs.forEach((input, index) => { input.value = roundText(parts.rotation[index]); });
  scaleInputs.forEach((input, index) => { input.value = roundText(parts.scale[index]); });
  scaleRow.hidden = camera;
  opacityRow.hidden = camera;
  let opacityValue = object ? objectRenderOpacity(object) : 1;
  if (object && selectedPart) {
    opacityValue = authoredPartOpacity(object)[selectedPart] ?? 1;
    if (timelineEditingActive() && preview) {
      const keyed = preview.partStates?.[selectedPart]?.opacity;
      if (keyed != null) opacityValue = keyed;
    }
  }
  opacityRow.title = object && selectedPart ? 'Opacity of the selected part' : 'Object opacity';
  const opacityPercent = Math.round(clamp(Number(opacityValue), 0, 1) * 100);
  opacityRange.value = String(opacityPercent);
  opacityInput.value = String(opacityPercent);
  priorityRow.hidden = camera;
  priorityInput.value = String(object ? (object.renderPriority || 0) : 0);
  if (voxelEditRow) voxelEditRow.hidden = !object || object.kind !== 'voxel';
  sideColorRow.hidden = !object || object.kind !== 'extrusion';
  sideColorButtons.forEach((button) => {
    button.setAttribute('aria-pressed', String((object?.sideColorMode || 'exact') === button.dataset.sideColor));
  });
  const solidSide = Boolean(object) && object.kind === 'extrusion'
    && object.sideColorMode === 'solid';
  if (sideSolidRow) sideSolidRow.hidden = !solidSide;
  if (sideSolidColorInput && solidSide) {
    sideSolidColorInput.value = normalizeHexColour(object.sideSolidColor) || EXTRUSION_SIDE_FILL;
  }
  syncMapMaterialUI(object, camera);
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
    fovInput.value = String(Math.round(cameraKeyEditing ? state.cameraAnimationPreview.fov : state.camera.fov));
    resWInput.value = String(state.camera.resolution[0]);
    resHInput.value = String(state.camera.resolution[1]);
    cameraLensSelect.value = state.camera.lens;
  }
  syncLensControls();
  const canDeleteCamera = Boolean(camera && cameraRecords().length > 1);
  document.getElementById('delete-target').disabled = !object && !canDeleteCamera;
  if (cameraAnimationControls) cameraAnimationControls.hidden = !camera;
  syncCameraAnimationUI();
  syncCameraShotUI();
  document.getElementById('frame-camera-row').hidden = !camera;
  selectionHint.textContent = object
    ? (selectedPart
      ? `${partCount > 1 ? `${partCount} parts` : vectorPartLabel(object, selectedPart)} · G move · R rotate · S scale · X/Y/Z axis`
      : (timelineEditingActive() && preview
        ? `Key ${state.timelineTime.toFixed(2)}s · G move · R rotate · S scale`
        : 'G move · R rotate · S scale · X/Y/Z axis'))
    : (cameraTimelineKeyEditing()
      ? `Key ${state.timelineTime.toFixed(2)}s · G move · R rotate · S scale`
      : 'Numpad 0 to view · G/R move and turn');
  syncAttachmentInspector(object, camera);
  state.syncingInspector = false;
  updateMaterialProperties(object);
  setInspectorOpen(true);
}

function applyInspector() {
  if (state.syncingInspector || !state.selected) return;
  cancelViewSnap();
  const object = selectedObject();
  const camera = cameraSelected();
  const position = posInputs.map((input) => Number(input.value) || 0);
  const rotation = rotInputs.map((input) => Number(input.value) || 0);
  if (object) {
    const selectedPart = selectedPartKey(object);
    if (selectedPart) {
      const authored = authoredPartDeltas(object)[selectedPart] || M2.identity();
      const current = decomposePartAffine(authored);
      const scale = scaleInputs.map((input) => Math.max(0.001, Math.abs(Number(input.value) || 0)));
      const nextPriority = Math.trunc(Number(priorityInput.value) || 0);
      if (closeNumbers(position, current.position)
        && closeNumbers(rotation, current.rotation)
        && closeNumbers(scale, current.scale)
        && nextPriority === (object.renderPriority || 0)) return;
      const historyBefore = captureHistorySnapshot();
      const nextDelta = M2.multiply(
        M2.multiply(M2.translate(position[0], position[1]), M2.rotate(rotation[2])),
        M2.scale(Math.max(0.001, scale[0]), Math.max(0.001, scale[1])),
      );
      setAuthoredPartMatrix(object, selectedPart, nextDelta);
      object.renderPriority = nextPriority;
      syncToolbar();
      updateObjectList();
      updateInspector();
      pushHistory(historyBefore);
      requestRender(1);
      return;
    }
    const preview = previewEntry(object);
    const keyEditing = Boolean(timelineEditingActive() && preview);
    const attachedObject = objectEffectiveAttachmentMatrix(object);
    const current = decompose(keyEditing ? preview.matrix : (attachedObject || object.matrix));
    const scale = scaleInputs.map((input) => Math.max(0.001, Math.abs(Number(input.value) || 0)));
    const nextPriority = Math.trunc(Number(priorityInput.value) || 0);
    if (closeNumbers(position, current.position) &&
        closeNumbers(rotation, current.rotation) &&
        closeNumbers(scale, current.scale) &&
        nextPriority === (object.renderPriority || 0)) return;
    if (keyEditing) {
      // Editing the object in the inspector while a timeline key is previewed
      // writes that property's key at the playhead instead of moving the base.
      const historyBefore = captureHistorySnapshot();
      const clip = selectedTimelineClip();
      const authored = decompose(object.matrix);
      if (!closeNumbers(position, current.position)) {
        setTimelineKeyValue(clip, object.id, null, 'position', state.timelineTime, [
          position[0] - authored.position[0],
          position[1] - authored.position[1],
          position[2] - authored.position[2],
        ]);
      }
      if (!closeNumbers(rotation, current.rotation)) {
        setTimelineKeyValue(clip, object.id, null, 'rotation', state.timelineTime, [
          rotation[0] - authored.rotation[0],
          rotation[1] - authored.rotation[1],
          rotation[2] - authored.rotation[2],
        ]);
      }
      if (!closeNumbers(scale, current.scale)) {
        const factor = (value, base) => (Math.abs(base) < 1e-6 ? 1 : value / base);
        setTimelineKeyValue(clip, object.id, null, 'scale', state.timelineTime, [
          factor(scale[0], authored.scale[0]),
          factor(scale[1], authored.scale[1]),
          factor(scale[2], authored.scale[2]),
        ]);
      }
      object.renderPriority = nextPriority;
      pushHistory(historyBefore);
      markProjectDirty();
      syncTimelineUI();
      applyTimelinePreview();
      updateObjectList();
      updateInspector();
      requestRender(1);
      return;
    }
  } else if (camera) {
    const keyEditing = cameraTimelineKeyEditing();
    const currentCamera = keyEditing ? state.cameraAnimationPreview : state.camera;
    const currentMatrix = keyEditing
      ? state.cameraAnimationPreview.matrix
      : (cameraEffectiveAttachmentMatrix(state.camera) || state.camera.matrix);
    const current = decompose(currentMatrix);
    const currentFov = Number.isFinite(Number(currentCamera.fov)) ? Number(currentCamera.fov) : 48;
    const nextFov = state.camera.lens === 'fisheye'
      ? 60
      : clamp(Number(fovInput.value) || currentFov, FOV_MIN, FOV_MAX);
    const nextResolution = [
      clamp(Math.round(Number(resWInput.value) || state.camera.resolution[0]), 16, 4096),
      clamp(Math.round(Number(resHInput.value) || state.camera.resolution[1]), 16, 4096),
    ];
    const positionChanged = !closeNumbers(position, current.position);
    const rotationChanged = !closeNumbers(rotation, current.rotation);
    const fovChanged = Math.abs(nextFov - currentFov) > 1e-4;
    const resolutionChanged = nextResolution[0] !== state.camera.resolution[0]
      || nextResolution[1] !== state.camera.resolution[1];
    const lensChanged = cameraLensSelect.value !== state.camera.lens;
    if (!positionChanged && !rotationChanged && !fovChanged && !resolutionChanged && !lensChanged) return;
    if (keyEditing) {
      const historyBefore = captureHistorySnapshot();
      writeCameraTimelineKeyPose({
        position: positionChanged ? position : undefined,
        rotation: rotationChanged ? rotation : undefined,
        fov: fovChanged ? nextFov : undefined,
      });
      if (resolutionChanged) state.camera.resolution = nextResolution;
      if (lensChanged) {
        state.camera.lens = cameraLensSelect.value;
        if (state.camera.lens === 'fisheye') {
          state.camera.fov = 60;
          if (state.camera.warp == null) state.camera.warp = 0.5;
        }
      }
      state.cameraAnimTime = state.timelineTime;
      pushHistory(historyBefore);
      markProjectDirty();
      syncCameraAnimationUI();
      syncTimelineUI();
      applyTimelinePreview();
      updateInspector();
      requestRender(1);
      return;
    }
  }
  const historyBefore = captureHistorySnapshot();
  if (object) {
    const scale = scaleInputs.map((input) => Math.max(0.001, Math.abs(Number(input.value) || 0)));
    const nextWorld = composeMatrix(position, rotation, scale);
    const attachment = attachmentForObject(object);
    if (attachment) updateAttachmentLocalFromWorld(attachment, nextWorld);
    else object.matrix = nextWorld;
    object.renderPriority = Math.trunc(Number(priorityInput.value) || 0);
  } else if (camera) {
    clearCameraAnimationPreview();
    const nextWorld = composeMatrix(position, rotation, [1, 1, 1]);
    const attachment = attachmentForCamera(state.camera);
    if (attachment) updateAttachmentLocalFromWorld(attachment, nextWorld);
    else state.camera.matrix = nextWorld;
    state.camera.fov = clamp(Number(fovInput.value) || state.camera.fov, FOV_MIN, FOV_MAX);
    state.camera.resolution = [
      clamp(Math.round(Number(resWInput.value) || state.camera.resolution[0]), 16, 4096),
      clamp(Math.round(Number(resHInput.value) || state.camera.resolution[1]), 16, 4096),
    ];
    state.camera.lens = cameraLensSelect.value;
    if (state.camera.lens === 'fisheye') {
      state.camera.fov = 60;
      if (state.camera.warp == null) state.camera.warp = 0.5;
    }
    refreshCameraTimelineInputs();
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
/**
 * One flat colour for a solid wall, taken from the artwork's own sampled edges.
 *
 * The most frequent *chromatic* sample, not the average and not the mode: the
 * mode of a striped artwork is whatever covers most of the contour, which on
 * the Skulltula is black and reads as a hole, and averaging black with yellow
 * gives a muddy olive. The most common saturated colour keeps the artwork's
 * signature hue (navy for the DeepSand logo, the tiger yellow for Skulltula).
 * A near-monochrome artwork has nothing chromatic to offer, so the most common
 * sample wins there.
 */
function artworkSideColor(object, fallback = EXTRUSION_SIDE_FILL) {
  const counts = new Map();
  for (const pair of object.extrusionSideColors || []) {
    for (const colour of Array.isArray(pair) ? pair : [pair]) {
      const hex = normalizeHexColour(colour);
      if (hex) counts.set(hex, (counts.get(hex) || 0) + 1);
    }
  }
  let chromatic = null;
  let chromaticCount = 0;
  let common = fallback;
  let commonCount = 0;
  for (const [hex, count] of counts) {
    if (count > commonCount) {
      common = hex;
      commonCount = count;
    }
    const tone = colourTone(hex);
    if (tone && tone.chroma >= 0.2 && count > chromaticCount) {
      chromatic = hex;
      chromaticCount = count;
    }
  }
  return chromatic || common;
}

/**
 * Turn the sampled contour colours into a field whose band edges feather.
 *
 * Two passes, because the samples are noisy: neighbouring vertices land on a
 * stripe edge, a bevel or a shadow, so the raw sequence flickers within a band
 * and a plain average washes the whole wall to its mean (it turned olive).
 * A circular median removes the flicker but keeps a step a step, then a
 * triangular blur turns each step into a ramp a few percent of the contour
 * wide. Wide bands keep their colour; their boundaries blend into the next
 * band instead of cutting.
 */
function sideBandColours(colours, feather = null) {
  const count = colours.length;
  if (count < 5) return colours.slice();
  const rgb = colours.map((hex) => hexChannels(hex) || hexChannels(EXTRUSION_SIDE_FILL));
  const at = (i) => rgb[((i % count) + count) % count];
  const window = Math.max(3, Math.round(count * 0.01)) | 1;
  const median = [];
  for (let i = 0; i < count; i++) {
    const samples = [];
    for (let k = -(window >> 1); k <= window >> 1; k++) samples.push(at(i + k));
    const channel = (index) => samples.map((c) => c[index]).sort((a, b) => a - b)[window >> 1];
    median.push([channel(0), channel(1), channel(2)]);
  }
  const reach = Math.max(2, feather ?? Math.round(count * 0.009));
  const out = [];
  for (let i = 0; i < count; i++) {
    let r = 0;
    let g = 0;
    let b = 0;
    let weight = 0;
    for (let k = -reach; k <= reach; k++) {
      const w = reach + 1 - Math.abs(k);
      const sample = median[((i + k) % count + count) % count];
      r += sample[0] * w;
      g += sample[1] * w;
      b += sample[2] * w;
      weight += w;
    }
    out.push(channelsHex([r / weight, g / weight, b / weight]));
  }
  return out;
}

/** '#rrggbb' -> [r, g, b], or null. */
function hexChannels(value) {
  const hex = normalizeHexColour(value);
  if (!hex) return null;
  return [
    parseInt(hex.slice(1, 3), 16),
    parseInt(hex.slice(3, 5), 16),
    parseInt(hex.slice(5, 7), 16),
  ];
}

/** [r, g, b] -> '#rrggbb', clamped and rounded. */
function channelsHex(channels) {
  const byte = (value) => Math.max(0, Math.min(255, Math.round(value)))
    .toString(16)
    .padStart(2, '0');
  return `#${byte(channels[0])}${byte(channels[1])}${byte(channels[2])}`;
}

/** Apply a side colour change to the selected extrusion and rebuild its walls. */
function applySideColorChange(object, patch) {
  const next = { ...object, ...patch };
  next.faces = buildExtrusionFaces(next);
  next.renderCacheMap = null;
  const index = state.objects.findIndex((entry) => entry.id === object.id);
  if (index >= 0) state.objects[index] = next;
  return next;
}

function setSideColorMode(mode) {
  const object = selectedObject();
  if (!object || object.kind !== 'extrusion') return;
  const next = mode === 'smooth' || mode === 'solid' ? mode : 'exact';
  if ((object.sideColorMode || 'exact') === next) return;
  const historyBefore = captureHistorySnapshot();
  const patch = { sideColorMode: next };
  if (next === 'solid' && !normalizeHexColour(object.sideSolidColor)) {
    patch.sideSolidColor = artworkSideColor(object);
  }
  applySideColorChange(object, patch);
  updateInspector();
  pushHistory(historyBefore);
  requestRender(1);
}

function setSideSolidColor(value) {
  const object = selectedObject();
  if (!object || object.kind !== 'extrusion') return;
  const hex = normalizeHexColour(value);
  if (!hex || object.sideSolidColor === hex) return;
  const historyBefore = captureHistorySnapshot();
  applySideColorChange(object, { sideSolidColor: hex, sideColorMode: 'solid' });
  updateInspector();
  pushHistory(historyBefore);
  requestRender(1);
}

sideColorButtons.forEach((button) => {
  button.addEventListener('click', () => setSideColorMode(button.dataset.sideColor));
});
// The native colour picker fires `input` continuously while the user drags.
// Apply those live without history, then commit the single entry on `change`;
// otherwise the one-shot setter sees no difference and history gets nothing.
let sideSolidPreview = null;
sideSolidColorInput?.addEventListener('input', () => {
  const object = selectedObject();
  if (!object || object.kind !== 'extrusion') return;
  const hex = normalizeHexColour(sideSolidColorInput.value);
  if (!hex) return;
  if (!sideSolidPreview || sideSolidPreview.id !== object.id) {
    sideSolidPreview = { id: object.id, before: captureHistorySnapshot() };
  }
  if (object.sideColorMode !== 'solid' || object.sideSolidColor !== hex) {
    applySideColorChange(object, { sideSolidColor: hex, sideColorMode: 'solid' });
    requestRender(1);
  }
});
sideSolidColorInput?.addEventListener('change', () => {
  const object = selectedObject();
  const preview = sideSolidPreview;
  sideSolidPreview = null;
  if (!object || object.kind !== 'extrusion') return;
  const hex = normalizeHexColour(sideSolidColorInput.value);
  if (!hex) return;
  if (object.sideColorMode !== 'solid' || object.sideSolidColor !== hex) {
    applySideColorChange(object, { sideSolidColor: hex, sideColorMode: 'solid' });
  }
  if (preview && preview.id === object.id) pushHistory(preview.before);
  updateInspector();
  requestRender(1);
});
faceModeButtons.forEach((button) => {
  button.addEventListener('click', () => setFaceCameraMode(button.dataset.faceMode));
});

document.addEventListener('setpiece-graph-change', () => {
  updateMaterialProperties();
  markProjectDirty();
});
document.addEventListener('setpiece-graph-changed', () => markProjectDirty());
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
  if (voxelStudio?.active()) return;
  if (event.button === 2) return;
  if (inspector.hidden) return;
  if (event.target instanceof Element && event.target.closest('#inspector')) return;
  dismissInspector();
}, true);
window.addEventListener('pointerdown', (event) => {
  if (!objectContextMenu || objectContextMenu.hidden) return;
  if (event.target instanceof Node && objectContextMenu.contains(event.target)) return;
  closeObjectContextMenu();
}, true);
window.addEventListener('blur', closeObjectContextMenu);
window.addEventListener('resize', closeObjectContextMenu);

let opacityHistoryBefore = null;

function applyObjectOpacity(value, { commit = false } = {}) {
  const object = selectedObject();
  if (!object) return;
  if (!opacityHistoryBefore) opacityHistoryBefore = captureHistorySnapshot();
  const preview = previewEntry(object);
  const keyEditing = Boolean(timelineEditingActive() && preview);
  const selectedPart = selectedPartKey(object);
  const partEntries = selectedPart
    ? partSelectionEntries().filter((entry) => entry.objectId === object.id)
    : [];
  const partTargets = partEntries.length
    ? partEntries
    : (selectedPart ? [{ objectId: object.id, part: selectedPart }] : []);
  if (partTargets.length) {
    let currentValue = authoredPartOpacity(object)[selectedPart] ?? 1;
    if (keyEditing) {
      const keyed = preview.partStates?.[selectedPart]?.opacity;
      if (keyed != null) currentValue = keyed;
    }
    const current = clamp(Number(currentValue), 0, 1) * 100;
    const numeric = Number(value);
    const percent = Number.isFinite(numeric) ? clamp(numeric, 0, 100) : current;
    if (keyEditing) {
      const clip = selectedTimelineClip();
      if (clip) {
        for (const target of partTargets) {
          setTimelineKeyValue(clip, target.objectId, target.part, 'opacity', state.timelineTime, percent / 100);
        }
        markProjectDirty();
        applyTimelinePreview();
      }
    } else {
      const opacityMap = authoredPartOpacity(object);
      for (const target of partTargets) {
        if (percent >= 99.95) delete opacityMap[target.part];
        else opacityMap[target.part] = percent / 100;
      }
      if (Object.keys(opacityMap).length) object.partOpacity = opacityMap;
      else delete object.partOpacity;
      requestRender(1);
    }
    opacityRange.value = String(Math.round(percent));
    opacityInput.value = String(Math.round(percent));
    if (commit) {
      pushHistory(opacityHistoryBefore);
      opacityHistoryBefore = null;
    }
    return;
  }
  const current = clamp(Number(keyEditing ? objectRenderOpacity(object) : (object.opacity ?? 1)), 0, 1) * 100;
  const numeric = Number(value);
  const percent = Number.isFinite(numeric) ? clamp(numeric, 0, 100) : current;
  if (keyEditing) {
    setTimelineKeyValue(selectedTimelineClip(), object.id, null, 'opacity', state.timelineTime, percent / 100);
    markProjectDirty();
    applyTimelinePreview();
  } else {
    object.opacity = percent / 100;
    requestRender(1);
  }
  opacityRange.value = String(Math.round(percent));
  opacityInput.value = String(Math.round(percent));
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
  const next = clamp(Number(cameraWarpRange.value) / 100, 0, 1);
  if (cameraTimelineKeyEditing()) {
    writeCameraTimelineKeyPose({ warp: next });
    state.cameraAnimTime = state.timelineTime;
    applyTimelinePreview();
    markProjectDirty();
    return;
  }
  clearCameraAnimationPreview();
  state.camera.warp = next;
  refreshCameraTimelineInputs();
  cameraWarpOutput.textContent = `${Math.round(state.camera.warp * 100)}%`;
  markProjectDirty();
  syncLensControls();
  requestRender(0.5);
});
cameraWarpRange.addEventListener('change', () => requestRender(1));

cameraFovRange.addEventListener('input', () => {
  const next = Number(cameraFovRange.value);
  if (cameraTimelineKeyEditing()) {
    writeCameraTimelineKeyPose({ fov: clamp(next, FOV_MIN, FOV_MAX) });
    state.cameraAnimTime = state.timelineTime;
    applyTimelinePreview();
    markProjectDirty();
    return;
  }
  clearCameraAnimationPreview();
  state.camera.fov = clamp(next, FOV_MIN, FOV_MAX);
  refreshCameraTimelineInputs();
  fovInput.value = String(Math.round(state.camera.fov));
  markProjectDirty();
  syncLensControls();
  requestRender(0.5);
});
cameraFovRange.addEventListener('change', () => requestRender(1));

document.getElementById('reset-target').addEventListener('click', () => {
  const historyBefore = captureHistorySnapshot();
  const object = selectedObject();
  if (object) {
    const partKey = selectedPartKey(object);
    if (partKey) {
      setAuthoredPartMatrix(object, partKey, null);
    } else {
      const { position } = decompose(object.matrix);
      object.matrix = M4.translate(position[0], position[1], position[2]);
    }
  } else if (cameraSelected()) {
    const { position } = decompose(state.camera.matrix);
    state.camera.matrix = M4.translate(position[0], position[1], position[2]);
  } else return;
  updateInspector();
  pushHistory(historyBefore);
  requestRender(1);
});

document.getElementById('delete-target').addEventListener('click', () => {
  if (selectedObject()) {
    deleteSelectedObject();
    return;
  }
  if (cameraSelected() && cameraRecords().length > 1) {
    const historyBefore = captureHistorySnapshot();
    removeCameraRecord(state.activeCameraId);
    updateObjectList();
    updateInspector();
    pushHistory(historyBefore);
    markProjectDirty();
    requestRender(1);
  }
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
  fpsMeter.textContent = renderedFrameTimes.length < 2
    ? 'Idle'
    : `${renderedFrameTimes.length} FPS`;
}
function startContinuousFrameLoop() {
  if (state.continuousLoop || !state.continuousRender) return;
  const step = () => {
    state.continuousLoop = 0;
    if (!state.continuousRender) return;
    requestRender(1);
    state.continuousLoop = requestAnimationFrame(step);
  };
  state.continuousLoop = requestAnimationFrame(step);
}

function stopContinuousFrameLoop() {
  if (state.continuousLoop) cancelAnimationFrame(state.continuousLoop);
  state.continuousLoop = 0;
}

function setXrayOutlines(enabled) {
  state.xrayOutlines = Boolean(enabled);
  if (xrayOutlinesToggle) xrayOutlinesToggle.checked = state.xrayOutlines;
  persistPreference(XRAY_OUTLINES_PREF_KEY, state.xrayOutlines ? 'on' : 'off');
  state.overlayKey = null;
  state.underlayKey = null;
  requestRender(1);
}

function setContinuousRendering(enabled) {
  state.continuousRender = Boolean(enabled);
  if (continuousRenderToggle) continuousRenderToggle.checked = state.continuousRender;
  persistPreference(CONTINUOUS_PREF_KEY, state.continuousRender ? 'on' : 'off');
  if (state.continuousRender) {
    startContinuousFrameLoop();
    scheduleLiveFps(350);
  } else {
    stopContinuousFrameLoop();
  }
}

let waterFrameLoop = 0;
let waterQuality = 1;
let waterFrameEma = 0;
let waterQualityCheckedAt = 0;
let waterQualityGraceUntil = 0;
function resetWaterMeshForDrag() {
  for (const object of state.objects) {
    if (!hasMaterialDisplacement(object)) continue;
    object.materialMeshMaxSide = 512;
    object.materialMeshFastCount = 0;
    object.materialMeshSlowCount = 0;
    object.materialMeshGraceUntil = performance.now() + 600;
    object.materialTopMeshKey = '';
    object.materialTopMeshCameraKey = '';
  }
}
function startWaterFrameLoop() {
  if (state.cpuRenderer) {
    state.waterRenderActive = false;
    requestRender(1);
    return;
  }
  if (waterFrameLoop) return;
  // Headless runs draw one frame and stop. Exports and material updates call
  // this again when they need a fresh frame, but a 60 fps repaint must not run
  // while CDP is trying to evaluate a measurement or capture a screenshot.
  if (HEADLESS_RENDER) {
    requestRender(1);
    return;
  }
  waterQuality = 1;
  // Shader compilation and the first material upload are always slow; do not
  // interpret them as a steady-state cost and pin the live water to a preview
  // resolution before the user has even seen it.
  waterQualityGraceUntil = performance.now() + 1500;
  waterFrameEma = 0;
  waterQualityCheckedAt = 0;
  const step = () => {
    state.waterSteps = (state.waterSteps || 0) + 1;
    state.waterLastStepAt = performance.now();
    if (!state.waterRenderActive) {
      waterFrameLoop = 0;
      return;
    }
    // Animated water is the one place where full resolution can cost more than
    // a frame budget. The heavy mesh frame and the cached frames between water
    // ticks alternate, so per-frame feedback oscillates forever and changes the
    // mesh canvas size every frame. Use a slow EMA and only step down.
    waterFrameEma = waterFrameEma
      ? waterFrameEma * 0.85 + (state.renderMs + (state.paintMs || 0)) * 0.15
      : state.renderMs + (state.paintMs || 0);
    const now = performance.now();
    if (now >= waterQualityGraceUntil && now - waterQualityCheckedAt > 250) {
      waterQualityCheckedAt = now;
      if (waterFrameEma > 17 && waterQuality > 0.4) {
        waterQuality = Math.max(0.4, waterQuality * 0.9);
      } else if (waterFrameEma < 10 && waterQuality < 1) {
        // A slow startup must not pin the live water at preview resolution for
        // the rest of the session. Climb back once frames are cheap again.
        waterQuality = Math.min(1, waterQuality * 1.15);
      }
    }
    requestRender(state.dragging ? Math.min(waterQuality, state.dragQuality) : waterQuality);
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
  // A full-quality request from a material tick, selection or toolbar update
  // must not leapfrog the drag budget and reintroduce a 30 fps spike while the
  // camera is moving.
  requestFrameRender(state, quality, render);
}

function sceneEntriesForCamera(camera) {
  const studioId = state.voxelStudioObjectId;
  return state.objects
    .filter(objectVisible)
    .filter((object) => !studioId || object.id === studioId)
    .flatMap((object) => {
      if (object.kind === 'svg' && object.doc) {
        // The retained part-layer plan draws each part quad directly and never
        // reads animationPadding; recomputing animated padding on every static
        // Edit drag would be a pane-dependent cost (key frame mode does not
        // touch authored partTransforms). Keep the last padding until the modal
        // ends, when the next render refreshes it for CPU fallback/export.
        const planCoversModal = state.modal?.kind === 'part'
          && state.rendererEffective === 'webgl2'
          && object.partPlanActive
          && object.animationPadding;
        if (!planCoversModal) object.animationPadding = animationPaddingFor(object);
      }
      const mapMaterial = materialForObject(object);
      if (object.kind === 'voxel' && object.voxel) {
        const base = objectDisplayMatrix(object, camera);
        const center = [base[12], base[13], base[14]];
        const viewZ = viewZOf(camera, center);
        return [{
          object,
          side: null,
          scene: null,
          depth: camera.nearClip === false
            ? Math.abs(viewZ)
            : farthestBoxDepth(camera, base, object.size),
          priority: Number(object.renderPriority) || 0,
          root: base,
          voxelMesh: true,
        }];
      }
      if (object.kind === 'cube' && mapMaterial) {
        // A mapped cube is one mesh instead of six independent face rasters.
        // The box mesh is centred on the object origin, so the entry root is the
        // object display matrix with no artwork placement.
        const base = objectDisplayMatrix(object, camera);
        const center = [base[12], base[13], base[14]];
        const viewZ = viewZOf(camera, center);
        return [{
          object,
          side: null,
          scene: null,
          depth: camera.nearClip === false
            ? Math.abs(viewZ)
            : farthestBoxDepth(camera, base, object.size),
          priority: Number(object.renderPriority) || 0,
          root: base,
          meshMaterial: true,
          material: mapMaterial,
        }];
      }
      if ((object.kind === 'cube' || object.kind === 'extrusion') && object.faces) {
        const base = objectDisplayMatrix(object, camera);
        const entries = [];
        const sides = [];
        for (const [side, face] of Object.entries(object.faces)) {
          const world = M4.multiply(base, face.matrix);
          const center = [world[12], world[13], world[14]];
          const normal = [world[8], world[9], world[10]];
          const centerView = M4.transform(camera.view, center[0], center[1], center[2]);
          const normalView = [
            camera.view[0] * normal[0] + camera.view[4] * normal[1] + camera.view[8] * normal[2],
            camera.view[1] * normal[0] + camera.view[5] * normal[1] + camera.view[9] * normal[2],
            camera.view[2] * normal[0] + camera.view[6] * normal[1] + camera.view[10] * normal[2],
          ];
          // A closed extrusion's back-facing end cap is always behind its own
          // side walls. A 360 lens disables the near clip, but that is not a
          // reason to paint the far cap over the solid: when the camera sits
          // beside the slab both caps face away, and the "near" one by entry
          // depth still landed on top of the visible wall at the ends. Cap
          // culling is back-face culling of a closed solid, not discarding
          // geometry behind the camera.
          const capCulled = !face.doubleSided
            && (camera.nearClip !== false || object.kind === 'extrusion')
            && normalView[0] * centerView[0] + normalView[1] * centerView[1] + normalView[2] * centerView[2] >= 0;
          if (capCulled) continue;
          const viewZ = viewZOf(camera, center);
          const entry = {
            object,
            side,
            scene: face.scene,
            depth: camera.nearClip === false ? Math.abs(viewZ) : viewZ,
            priority: Number(object.renderPriority) || 0,
            root: cubeFaceRoot(object, face, camera),
          };
          if (object.kind === 'extrusion' && side.startsWith('side')) {
            // Keep the face record intact: drawExtrusionSides reads its
            // vertexColors for the Smooth side-colour mode, and the per-side
            // root is what projectionQuad projects. The old reduced copy
            // ({side, root, fill}) silently dropped the samples, so Smooth
            // never interpolated anything.
            sides.push({ ...face, side, root: entry.root });
          } else {
            entries.push(entry);
          }
        }
        // Side quads are flat edge-coloured fills. Drawing them into the visible end
        // face's canvas avoids one full-canvas render per contour edge: the
        // logo's 132 edges would otherwise be 132 extra Canvas2D rasters per frame.
        if (sides.length) {
          // Side bands are always their own entry. A front-only lens draws one
          // end face, so the band is painted first and that face covers its
          // rim. A 360 lens sets nearClip false and draws BOTH end faces; the
          // band used to sit behind both of them, so the far face painted its
          // artwork straight over the side wall — the solid read as two
          // see-through faces at several angles. The band spans both ends, so
          // its painter slot is between them: after the far face, before the
          // near one. Hanging it off whichever end survived culling made the
          // band disappear when the visible end changed or went edge-on.
          const center = objectCenter(object);
          const viewZ = viewZOf(camera, center);
          const capDepths = entries.map((entry) => entry.depth);
          const furthest = capDepths.length ? Math.max(...capDepths) : null;
          const nearest = capDepths.length ? Math.min(...capDepths) : null;
          const sideDepth = furthest == null
            ? (camera.nearClip === false ? Math.abs(viewZ) : viewZ)
            : (furthest - nearest > 0.02
              ? (furthest + nearest) / 2
              : furthest + 0.01);
          entries.push({
            object,
            side: 'sides',
            scene: null,
            depth: sideDepth,
            priority: Number(object.renderPriority) || 0,
            root: cubeFaceRoot(object, object.faces.front, camera),
            sideFaces: sides,
            material: object.kind === 'extrusion' ? materialForObject(object) : null,
          });
        }
        return entries;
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

/**
 * The plane an entry's raster lies on, in view space.
 *
 * Every scene entry is a flat SVG (or one cube face), so its surface is z = 0
 * in the entry's root space. Transforming that plane once per entry is enough:
 * the compositor intersects the view ray with it per pixel instead of trusting
 * one whole-object depth.
 */
function entryViewPlane(root, camera) {
  const m = M4.multiply(camera.view, root);
  return {
    x: m[12],
    y: m[13],
    z: m[14],
    nx: m[8],
    ny: m[9],
    nz: m[10],
  };
}

/** Ray parameter at which a view-space ray meets a plane, or null. */
function planeRayT(plane, origin, direction) {
  const denom = plane.nx * direction[0] + plane.ny * direction[1] + plane.nz * direction[2];
  if (Math.abs(denom) < 1e-9) return null;
  const t = (
    plane.nx * (plane.x - origin[0])
    + plane.ny * (plane.y - origin[1])
    + plane.nz * (plane.z - origin[2])
  ) / denom;
  return t > 1e-6 ? t : null;
}

/** Entry metadata for ray/box depth tests of cube/voxel mesh entries. */
function entryBoxDepth(entry, camera) {
  if (!entry.meshMaterial && !entry.voxelMesh) return null;
  const size = Array.isArray(entry.object?.size) && entry.object.size.length >= 3
    ? entry.object.size
    : (entry.object?.kind === 'cube' ? [100, 100, 100] : [100, 100, 0]);
  const inverse = M4.invert(M4.multiply(camera.view, entry.root));
  if (!inverse) return null;
  return {
    inverse,
    hx: Math.max(1e-4, Math.abs(Number(size[0]) || 100)) / 2,
    hy: Math.max(1e-4, Math.abs(Number(size[1]) || 100)) / 2,
    hz: Math.max(1e-4, Math.abs(Number(size[2]) || (entry.object?.kind === 'cube' ? 100 : 1))) / 2,
  };
}

function boxEntryRayT(box, ray) {
  if (!box) return null;
  const ip = ray.origin;
  const id = ray.direction;
  const m = box.inverse;
  const ox = m[0] * ip[0] + m[4] * ip[1] + m[8] * ip[2] + m[12];
  const oy = m[1] * ip[0] + m[5] * ip[1] + m[9] * ip[2] + m[13];
  const oz = m[2] * ip[0] + m[6] * ip[1] + m[10] * ip[2] + m[14];
  const dx = m[0] * id[0] + m[4] * id[1] + m[8] * id[2];
  const dy = m[1] * id[0] + m[5] * id[1] + m[9] * id[2];
  const dz = m[2] * id[0] + m[6] * id[1] + m[10] * id[2];
  const origin = [ox, oy, oz];
  const direction = [dx, dy, dz];
  const half = [box.hx, box.hy, box.hz];
  let tmin = -Infinity;
  let tmax = Infinity;
  for (let axis = 0; axis < 3; axis++) {
    const o = origin[axis];
    const d = direction[axis];
    const h = half[axis];
    if (Math.abs(d) < 1e-9) {
      if (o < -h || o > h) return null;
      continue;
    }
    let t1 = (-h - o) / d;
    let t2 = (h - o) / d;
    if (t1 > t2) { const swap = t1; t1 = t2; t2 = swap; }
    tmin = Math.max(tmin, t1);
    tmax = Math.min(tmax, t2);
    if (tmin > tmax) return null;
  }
  if (tmin > 1e-6) return tmin;
  if (tmax > 1e-6) return tmax;
  return null;
}

/**
 * Composite entry rasters with a depth test per pixel.
 *
 * Sorting whole entries cannot represent two surfaces that intersect: one of
 * them would win every overlapping pixel. Here each pixel gathers its own
 * fragments, sorts them by (renderPriority, ray distance), and blends far to
 * near. That is what makes a plane crossing another plane, or a logo passing
 * through a water body, cut at the actual intersection instead of at an
 * arbitrary object boundary.
 *
 * Priority stays the primary key so the existing whole-object override
 * semantics survive; depth only decides the order inside one priority group.
 * Equal depths keep the order supplied by sceneEntriesForCamera, which is the
 * document/painter order for coplanar shapes.
 */
function projectedObjectRect(object, camera, width, height, padding = null) {
  const pad = normalizeAnimationPadding(padding);
  let worldPoints;
  if (object.kind === 'svg' && object.doc
    && (pad.left || pad.top || pad.right || pad.bottom)) {
    const root = objectRoot(object, camera);
    const [uw, uh] = object.size || [100, 100];
    worldPoints = [
      [-pad.left, -pad.top],
      [uw + pad.right, -pad.top],
      [uw + pad.right, uh + pad.bottom],
      [-pad.left, uh + pad.bottom],
    ].map(([x, y]) => M4.transformPoint(root, x, y));
  } else {
    worldPoints = boundsCorners(objectWorldBounds(object));
  }
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const point of worldPoints) {
    const v = M4.transform(camera.view, point[0], point[1], point[2]);
    if (camera.nearClip !== false && v[2] <= camera.near) continue;
    const projected = camera.projectView(v[0], v[1], v[2]);
    if (!Number.isFinite(projected[0]) || !Number.isFinite(projected[1])) continue;
    minX = Math.min(minX, projected[0]);
    minY = Math.min(minY, projected[1]);
    maxX = Math.max(maxX, projected[0]);
    maxY = Math.max(maxY, projected[1]);
  }
  if (!Number.isFinite(minX)) return null;
  return {
    minX: clamp(minX, 0, width),
    minY: clamp(minY, 0, height),
    maxX: clamp(maxX, 0, width),
    maxY: clamp(maxY, 0, height),
  };
}

function rectsOverlap(a, b) {
  return a && b && a.minX < b.maxX && b.minX < a.maxX && a.minY < b.maxY && b.minY < a.maxY;
}


function entryCropRect(entry, camera, width, height) {
  const bounds = projectedObjectRect(entry.object, camera, width, height, entry.object.animationPadding);
  if (!bounds) return null;
  const margin = 4;
  const x = Math.max(0, Math.floor(bounds.minX) - margin);
  const y = Math.max(0, Math.floor(bounds.minY) - margin);
  const x1 = Math.min(width, Math.ceil(bounds.maxX) + margin);
  const y1 = Math.min(height, Math.ceil(bounds.maxY) + margin);
  if (x1 <= x || y1 <= y) return null;
  return { x, y, width: x1 - x, height: y1 - y };
}

function drawEntriesDirectly(images, width, height) {
  if (images.length === 1) return images[0].off;
  const out = document.createElement('canvas');
  out.width = width;
  out.height = height;
  const context = out.getContext('2d');
  for (const image of images) {
    context.globalAlpha = clamp(Number(image.opacity ?? image.object.opacity ?? 1), 0, 1);
    const rect = image.rect;
    if (rect) {
      // Entry rasters are full viewport canvases, but most objects cover a
      // small part of it. Blitting only the projected rectangle removes four
      // full-canvas copies per Play frame (~40 % of the demo frame budget).
      context.drawImage(image.off, rect.x, rect.y, rect.width, rect.height,
        rect.x, rect.y, rect.width, rect.height);
    } else {
      context.drawImage(image.off, 0, 0, width, height);
    }
  }
  context.globalAlpha = 1;
  return out;
}

function compositeProblemRects(images, width, height, camera, options = {}) {
  if (images.length <= 1) return [];
  const forRetained = options.forRetained === true;
  const objectRects = new Map();
  for (const image of images) {
    if (!objectRects.has(image.object.id)) {
      objectRects.set(image.object.id, projectedObjectRect(image.object, camera, width, height, image.object.animationPadding));
    }
  }
  const rects = new Map();
  for (let i = 0; i < images.length; i++) {
    const a = images[i];
    const ra = objectRects.get(a.object.id);
    for (let j = i + 1; j < images.length; j++) {
      const b = images[j];
      if (a.object.id === b.object.id) continue;
      const rb = objectRects.get(b.object.id);
      if (!ra || !rb || !rectsOverlap(ra, rb)) continue;
      // Retained WebGPU has no cross-object depth pass, so billboard cards stay
      // on the painter path there (the WebGL2 retained path handles them with
      // the shared depth buffer). The CPU compositor includes billboards and
      // box meshes in its per-pixel ray depth test.
      const billboard = (entry) => {
        const face = entry.object.faceCamera;
        return Boolean(face && (face.x || face.y || face.z));
      };
      const boxA = Boolean(a.meshMaterial || a.voxelMesh);
      const boxB = Boolean(b.meshMaterial || b.voxelMesh);
      // Retained WebGL2 runs the shared depth buffer, so billboards and box
      // meshes occlude correctly there; only non-parallel flat planes still
      // need the per-pixel CPU fallback. Retained WebGPU keeps the old gate.
      if (forRetained && (billboard(a) || billboard(b) || boxA || boxB)) continue;
      if (!boxA && !boxB) {
        const pa = entryViewPlane(a.root, camera);
        const pb = entryViewPlane(b.root, camera);
        const dot = pa.nx * pb.nx + pa.ny * pb.ny + pa.nz * pb.nz;
        if (Math.abs(dot) >= 0.999) continue;
      }
      const x0 = Math.max(0, Math.floor(Math.max(ra.minX, rb.minX)));
      const y0 = Math.max(0, Math.floor(Math.max(ra.minY, rb.minY)));
      const x1 = Math.min(width, Math.ceil(Math.min(ra.maxX, rb.maxX)));
      const y1 = Math.min(height, Math.ceil(Math.min(ra.maxY, rb.maxY)));
      if (x1 > x0 && y1 > y0) rects.set(`${x0},${y0},${x1},${y1}`, { x: x0, y: y0, width: x1 - x0, height: y1 - y0 });
    }
  }
  return [...rects.values()];
}

function compositeEntryCanvases(images, width, height, camera) {
  if (!images.length) {
    const empty = document.createElement('canvas');
    empty.width = width;
    empty.height = height;
    return empty;
  }
  const out = drawEntriesDirectly(images, width, height);
  const problemRects = images.length > 1 ? compositeProblemRects(images, width, height, camera) : [];
  if (!problemRects.length) {
    state.compositeFast = true;
    return out;
  }
  state.compositeFast = false;

  const context = out.getContext('2d', { willReadFrequently: true });
  const ray = { origin: [0, 0, 0], direction: [0, 0, 0] };
  const fragDepth = new Float64Array(images.length);
  const fragPriority = new Int32Array(images.length);
  const fragEntry = new Int32Array(images.length);

  for (const rect of problemRects) {
    const target = context.getImageData(rect.x, rect.y, rect.width, rect.height);
    const dst = target.data;
    const entries = images.map((image) => ({
      data: image.off.getContext('2d', { willReadFrequently: true })
        .getImageData(rect.x, rect.y, rect.width, rect.height).data,
      plane: entryViewPlane(image.root, camera),
      box: entryBoxDepth(image, camera),
      priority: Number(image.priority) || 0,
      opacity: clamp(Number(image.opacity ?? image.object.opacity ?? 1), 0, 1),
    }));

    for (let y = 0; y < rect.height; y++) {
      for (let x = 0; x < rect.width; x++) {
        const pixel = (y * rect.width + x) * 4;
        if (camera.rayFromScreenInto) {
          camera.rayFromScreenInto(rect.x + x + 0.5, rect.y + y + 0.5, ray);
        } else {
          const fallback = camera.rayFromScreen(rect.x + x + 0.5, rect.y + y + 0.5);
          ray.origin = fallback.origin;
          ray.direction = fallback.direction;
        }
        let count = 0;
        for (let e = 0; e < entries.length; e++) {
          const entry = entries[e];
          if (entry.data[pixel + 3] === 0) continue;
          const t = entry.box
            ? boxEntryRayT(entry.box, ray)
            : planeRayT(entry.plane, ray.origin, ray.direction);
          if (t == null) continue;
          let k = count++;
          while (
            k > 0
            && (
              fragPriority[k - 1] > entry.priority
              || (fragPriority[k - 1] === entry.priority && fragDepth[k - 1] < t)
            )
          ) {
            fragPriority[k] = fragPriority[k - 1];
            fragDepth[k] = fragDepth[k - 1];
            fragEntry[k] = fragEntry[k - 1];
            k--;
          }
          fragPriority[k] = entry.priority;
          fragDepth[k] = t;
          fragEntry[k] = e;
        }
        if (!count) continue;

        let pr = 0;
        let pg = 0;
        let pb = 0;
        let pa = 0;
        for (let k = 0; k < count; k++) {
          const entry = entries[fragEntry[k]];
          const sa = (entry.data[pixel + 3] / 255) * entry.opacity;
          if (sa <= 0) continue;
          const inv = 1 - sa;
          pr = (entry.data[pixel] / 255) * sa + pr * inv;
          pg = (entry.data[pixel + 1] / 255) * sa + pg * inv;
          pb = (entry.data[pixel + 2] / 255) * sa + pb * inv;
          pa = sa + pa * inv;
        }
        if (pa <= 0) continue;
        dst[pixel] = Math.round(clamp(pr / pa, 0, 1) * 255);
        dst[pixel + 1] = Math.round(clamp(pg / pa, 0, 1) * 255);
        dst[pixel + 2] = Math.round(clamp(pb / pa, 0, 1) * 255);
        dst[pixel + 3] = Math.round(clamp(pa, 0, 1) * 255);
      }
    }
    context.putImageData(target, rect.x, rect.y);
  }
  return out;
}

function frameContext(quality) {
  const region = viewRegion();
  const width = Math.max(1, Math.round(region.w * quality));
  const height = Math.max(1, Math.round(region.h * quality));
  const camera = state.view.mode === 'camera'
    ? buildCameraObjectCamera(width, height, viewportCameraSpec())
    : buildOrbitCamera(width, height);
  return { region, width, height, camera };
}

function projectionQuad(face, camera) {
  const m = M4.multiply(camera.view, face.root);
  let points = [[0, 0], [1, 0], [1, 1], [0, 1]].map(([x, y]) => [
    m[0] * x + m[4] * y + m[12],
    m[1] * x + m[5] * y + m[13],
    m[2] * x + m[6] * y + m[14],
  ]);
  if (camera.nearClip !== false) {
    const near = camera.near;
    const clipped = [];
    for (let i = 0; i < points.length; i++) {
      const a = points[i];
      const b = points[(i + 1) % points.length];
      const aInside = a[2] > near;
      const bInside = b[2] > near;
      if (aInside) clipped.push(a);
      if (aInside !== bInside) {
        const t = (near - a[2]) / (b[2] - a[2]);
        clipped.push([
          a[0] + (b[0] - a[0]) * t,
          a[1] + (b[1] - a[1]) * t,
          near,
        ]);
      }
    }
    points = clipped;
  }
  return points.map(([x, y, z]) => camera.projectView(x, y, z))
    .filter((point) => point && Number.isFinite(point[0]) && Number.isFinite(point[1]));
}

/**
 * Squared camera distance to a side quad's centre, in view space.
 *
 * Every wall of one extrusion shares a single canvas, so the painter has no
 * per-wall depth of its own: drawing them in contour order let a wall on the
 * far side of the solid paint its flat colour over the wall facing the camera.
 * That is the "one wall looks right, the others glitch" half of the report.
 */
function sideQuadDepth(face, camera) {
  const m = M4.multiply(camera.view, face.root);
  const x = m[0] * 0.5 + m[4] * 0.5 + m[12];
  const y = m[1] * 0.5 + m[5] * 0.5 + m[13];
  const z = m[2] * 0.5 + m[6] * 0.5 + m[14];
  return x * x + y * y + z * z;
}

/** '#rgb' or '#rrggbb' -> lowercase '#rrggbb', or null. */
function normalizeHexColour(value) {
  const text = String(value || '').trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(text)) return text;
  if (/^#[0-9a-f]{3}$/.test(text)) {
    return `#${text.slice(1).split('').map((digit) => digit + digit).join('')}`;
  }
  return null;
}

/**
 * Hue and chroma of a CSS hex colour, or null when it is not a hex string.
 *
 * `artworkSideColor` uses this to tell a real colour from a near-neutral: the
 * most frequent chromatic sample becomes the default solid wall colour, so a
 * striped artwork does not default to its black band.
 */
function colourTone(value) {
  const hex = String(value || '').trim();
  if (!/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(hex)) return null;
  const digits = hex.slice(1);
  const expanded = digits.length === 3
    ? digits.split('').map((d) => d + d).join('')
    : digits;
  const r = parseInt(expanded.slice(0, 2), 16) / 255;
  const g = parseInt(expanded.slice(2, 4), 16) / 255;
  const b = parseInt(expanded.slice(4, 6), 16) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const chroma = max - min;
  let hue = 0;
  if (chroma > 1e-6) {
    if (max === r) hue = ((g - b) / chroma) % 6;
    else if (max === g) hue = (b - r) / chroma + 2;
    else hue = (r - g) / chroma + 4;
    hue *= 60;
    if (hue < 0) hue += 360;
  }
  return { hue, chroma };
}

/** True when two side colours are the same material at different lightness. */

function drawExtrusionSides(context, faces, camera, colorMode = 'exact') {
  context.save();
  context.globalAlpha = 1;
  context.globalCompositeOperation = 'source-over';
  context.lineJoin = 'round';
  context.lineWidth = 1.5;
  // Stable sort, far to near: coplanar or equidistant walls keep contour order.
  const ordered = (faces || []).slice()
    .sort((a, b) => sideQuadDepth(b, camera) - sideQuadDepth(a, camera));
  const quads = [];
  for (const face of ordered) {
    const points = projectionQuad(face, camera);
    if (points.length < 3) continue;
    let paint = face.fill || EXTRUSION_SIDE_FILL;
    if (colorMode === 'smooth' && points.length === 4) {
      // Fade along the contour, between the smoothed samples: that is the
      // direction a colour band runs, so one band blends into the next instead
      // of stopping at a clean cut. The ramp is a per-quad Canvas gradient, so
      // the two stops are the values at the quad's own contour vertices and the
      // wall stays continuous across neighbours.
      const stops = face.smoothColors || face.vertexColors;
      const [start, end] = Array.isArray(stops) && stops.length >= 2 ? stops : [];
      if (start && end && start !== end) {
        const spanX = points[1][0] - points[0][0];
        const spanY = points[1][1] - points[0][1];
        // A degenerate axis paints nothing at all, which would leave the quad
        // transparent; keep the flat fill when the projected edge collapses.
        if (Math.hypot(spanX, spanY) > 0.75) {
          const gradient = context.createLinearGradient(
            points[0][0], points[0][1], points[1][0], points[1][1],
          );
          gradient.addColorStop(0, start);
          gradient.addColorStop(1, end);
          paint = gradient;
        }
      }
    }
    quads.push({ points, paint, key: typeof paint === 'string' ? paint : null });
  }
  // Fill and stroke each wall separately. Batching same-colour walls into one
  // compound path looked like an obvious win and measured 4x slower: a Canvas
  // path with hundreds of subpaths and a round-joined stroke is expensive in
  // software, so the fill/stroke per quad stays.
  for (const quad of quads) {
    context.beginPath();
    context.moveTo(quad.points[0][0], quad.points[0][1]);
    for (let i = 1; i < quad.points.length; i++) {
      context.lineTo(quad.points[i][0], quad.points[i][1]);
    }
    context.closePath();
    context.fillStyle = quad.paint;
    context.strokeStyle = quad.paint;
    context.fill();
    context.stroke();
  }
  context.restore();
}

function pointInPolygon(x, y, points) {
  let inside = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const a = points[i];
    const b = points[j];
    if ((a[1] > y) !== (b[1] > y)
      && x < ((b[0] - a[0]) * (y - a[1])) / ((b[1] - a[1]) || 1e-9) + a[0]) {
      inside = !inside;
    }
  }
  return inside;
}

function renderLegacy(quality) {
  // A fallback frame must not leave the last GPU scene composited on top of
  // the legacy result. A WebGPU frame cannot hold this scene; do not keep a
  // 60 fps vector loop retrying it.
  if (state.rendererEffective === 'webgpu' || state.rendererEffective === 'webgl2') {
  }
  if (gpuCanvas && state.rendererEffective === 'webgpu') gpuCanvas.hidden = true;
  if (glCanvas) glCanvas.hidden = true;
  const { region, width, height, camera } = frameContext(quality);
  const lighting = state.renderMode === 'rendered' ? currentLightingFrame() : null;
  const lightingKey = lightingCacheKey(lighting);
  // A baked clip/mask/filter plane is a fixed-resolution texture. Raise it
  // only on full-quality frames, so dragging stays responsive.
  if (quality >= 0.99) syncBakedResolutions(MAX_VIEW_TEXTURE_SIDE, { camera });
  const sorted = sceneEntriesForCamera(camera);

  const images = [];
  let compileMs = 0;
  let rasterMs = 0;
  let draws = 0;
  let topMeshCount = 0;
  let waterQuadCount = 0;
  const waterOverlays = [];
  const gaps = new Set();
  for (const entry of sorted) {
    const waterQuad = state.renderMode === 'rendered' && !state.cpuRenderer
      && state.waterQuadFallback
      && entry.object.kind === 'cube' && entry.side === 'top'
      && hasMaterialDisplacement(entry.object) && entry.object.materialRaster
      && Boolean(entry.object.materialQuadTexture || entry.object.materialRaster?.data);
    const topMesh = state.renderMode === 'rendered' && !state.cpuRenderer
      && !waterQuad
      && !entry.object.materialTopMeshDisabled
      && hasMaterialDisplacement(entry.object) && entry.object.materialRaster
      && ((entry.object.kind === 'cube' && entry.side === 'top')
        || (entry.object.kind === 'shape' && entry.object.materialRaster));
    const sideCacheable = entry.object.kind === 'cube' && entry.side !== 'top' && entry.object.materialSideScene;
    const flatTopCacheable = entry.object.kind === 'cube' && entry.side === 'top'
      && !waterQuad && entry.object.materialTopMeshDisabled && entry.object.materialSideScene;
    const plainCacheable = !entry.object.materialScene && !entry.object.materialRaster
      && !entry.object.materialHeight && !hasMaterialDisplacement(entry.object) && entry.object.kind !== 'cube';
    const meshMaterialCacheable = Boolean(entry.meshMaterial && entry.material);
    const animationEntry = displayAnimationEntry(entry.object);
    // The cache key carries the entry root but not part matrices or animated
    // opacity, so an animated/preview entry must rasterise again.
    // Map-material cubes are static geometry sampled once per camera/material:
    // re-running the CPU material raster every Play frame was the whole demo
    // frame budget (~300 ms per frame with the unoptimised sampler).
    const cacheable = !topMesh && !waterQuad
      && (sideCacheable || flatTopCacheable || plainCacheable || meshMaterialCacheable)
      && !(animationEntry?.animation || animationEntry?.parts);
    // FOV, warp and orthographic scale do not appear in the view matrix, so a
    // cache keyed only by the matrix reuses rasters drawn at the previous lens
    // setting. That made the FOV slider and camera Fit move the selection
    // outlines while the artwork inside them stayed at the old size.
    const lensKey = camera.type === 'orthographic'
      ? `ortho|${camera.fov}|${camera.scale}`
      : `${camera.type}|${camera.fov}|${camera.warp ?? ''}`;
    const materialKey = meshMaterialCacheable
      ? `|meshmat:${entry.material.preset || entry.material.kind || ''}|${entry.material.tileSize}|${entry.material.rotation}|${entry.material.colorA}|${entry.material.colorB}|${entry.material.accent}`
      : '';
    const authoredKey = entry.object.partTransforms && Object.keys(entry.object.partTransforms).length
      ? JSON.stringify(entry.object.partTransforms)
      : '';
    const partStyleKey = JSON.stringify([authoredPartVisibility(entry.object), authoredPartOpacity(entry.object)]);
    const voxelKey = entry.object.kind === 'voxel' && entry.object.voxel
      ? `|vox:${voxelVolumeDigest(entry.object.voxel)}`
      : '';
    const cacheKey = cacheable
      ? `${state.renderMode}|${width}x${height}|${lensKey}|${camera.view.join(',')}|${entry.object.matrix.join(',')}|${entry.root.join(',')}|${entry.side || ''}|${entry.object.sideColorMode || 'exact'}|${entry.object.sideSolidColor || ''}|${entry.object.materialSideVersion || 0}|parts:${authoredKey}|partstyle:${partStyleKey}${materialKey}|light:${lightingKey}${voxelKey}`
      : '';
    const cacheStore = cacheable
      ? (entry.object.renderCacheMap || (entry.object.renderCacheMap = new Map()))
      : null;
    const cached = cacheStore ? cacheStore.get(cacheKey) : null;
    if (cached) {
      images.push({
        object: entry.object,
        off: cached.canvas,
        depth: entry.depth,
        root: entry.root,
        priority: entry.priority,
        side: entry.side,
        sideFaces: entry.sideFaces,
        meshMaterial: entry.meshMaterial === true,
        voxelMesh: entry.voxelMesh === true,
        opacity: objectRenderOpacity(entry.object),
        rect: entryCropRect(entry, camera, width, height),
      });
      draws += cached.draws;
      continue;
    }

    let off = null;
    let entryDraws = 0;
    let entryCompile = 0;
    let entryRaster = 0;
    if (entry.side === 'sides') {
      off = document.createElement('canvas');
      off.width = width;
      off.height = height;
      const sideContext = off.getContext('2d');
      sideContext.clearRect(0, 0, width, height);
      drawExtrusionSides(sideContext, entry.sideFaces, camera, entry.object.sideColorMode);
      entryDraws = 1;
    } else if (topMesh) {
      const overlayRenderer = getWaterOverlayRenderer();
      if (overlayRenderer) {
        topMeshCount += 1;
        if (!entry.object.materialTopCanvas
          || entry.object.materialTopCanvas.width !== width
          || entry.object.materialTopCanvas.height !== height) {
          entry.object.materialTopCanvas = document.createElement('canvas');
          entry.object.materialTopCanvas.width = width;
          entry.object.materialTopCanvas.height = height;
        }
        // The top entry stays in the compositor for ordering/opacity but is
        // transparent; the screen-space WebGL overlay supplies the displaced
        // surface without a WebGL-to-2D readback.
        off = entry.object.materialTopCanvas;
        off.getContext('2d').clearRect(0, 0, width, height);
        waterOverlays.push({
          object: entry.object,
          entry,
          camera,
          raster: entry.object.materialRaster,
          offsetExpression: entry.object.materialOffsetExpression,
          heightExpression: entry.object.materialHeightExpression,
          quality,
          version: entry.object.materialTextureVersion || 0,
        });
        entryDraws = 1;
      } else {
      topMeshCount += 1;
      if (!entry.object.materialTopCanvas
        || entry.object.materialTopCanvas.width !== width
        || entry.object.materialTopCanvas.height !== height) {
        entry.object.materialTopCanvas = document.createElement('canvas');
        entry.object.materialTopCanvas.width = width;
        entry.object.materialTopCanvas.height = height;
        entry.object.materialTopMeshKey = '';
        entry.object.materialTopMeshCameraKey = '';
      }
      off = entry.object.materialTopCanvas;
      const meshStarted = performance.now();
      const cameraKey = `${width}x${height}|${lensKey}|${camera.view.join(',')}|${entry.root.join(',')}`;
      const viewKey = `${cameraKey}|${entry.object.materialTextureVersion || 0}`;
      const viewChanged = entry.object.materialTopMeshCameraKey !== cameraKey;
      const cooldownActive = meshStarted < (entry.object.materialTopMeshCooldownUntil || 0);
      // Reuse the last surface between 10 Hz material ticks. The old condition
      // also redrew whenever the cooldown was zero, which meant every idle water
      // frame paid for a full mesh readback and made the FPS collapse after a
      // drag. Camera/quality changes still redraw immediately.
      if (viewChanged || (!cooldownActive && entry.object.materialTopMeshKey !== viewKey)) {
        const meshContext = off.getContext('2d');
        meshContext.clearRect(0, 0, width, height);
        drawTexturedTopMesh(meshContext, entry.object, entry, camera, entry.object.materialRaster, entry.object.materialOffsetExpression, entry.object.materialHeightExpression, quality);
        const meshCost = performance.now() - meshStarted;
        entryRaster += meshCost;
        entry.object.materialTopMeshCameraKey = cameraKey;
        entry.object.materialTopMeshKey = viewKey;
        // A shader-surface readback is expensive on software GPUs. Keep the
        // surface live and shrink its internal resolution instead of replacing
        // it with a flat top: a flat cube was the visible regression at high
        // frame rates. The resolution climbs back once frames are cheap.
        if (quality < 0.99) {
          // Preview frames scale the mesh with the preview; use full-quality
          // frames to decide the resolution the viewport should settle at.
          entry.object.materialMeshSlowCount = 0;
          entry.object.materialMeshFastCount = 0;
        } else if (meshStarted < (entry.object.materialMeshGraceUntil || 0)) {
          // Shader compile and the first texture upload are one-off costs; do
          // not let them permanently shrink the live surface.
          entry.object.materialMeshSlowCount = 0;
          entry.object.materialMeshFastCount = 0;
        } else if (meshCost > 32) {
          entry.object.materialMeshSlowCount = (entry.object.materialMeshSlowCount || 0) + 1;
          entry.object.materialMeshMaxSide = Math.max(
            256,
            Math.round((entry.object.materialMeshMaxSide || 512) * 0.8),
          );
          entry.object.materialTopMeshCooldownUntil = meshStarted
            + Math.min(1000, Math.max(200, meshCost * 4));


        } else if (meshCost > 16) {
          entry.object.materialMeshSlowCount = 0;
          entry.object.materialTopMeshCooldownUntil = meshStarted
            + Math.min(1000, Math.max(100, meshCost * 4));
        } else {
          entry.object.materialMeshSlowCount = 0;
          entry.object.materialTopMeshCooldownUntil = 0;
          entry.object.materialMeshFastCount = (entry.object.materialMeshFastCount || 0) + 1;
          // Never grow the water surface resolution during a drag. A fast
          // preview would otherwise climb to 1024 px and make the first idle
          // frame after release several times more expensive than the scene the
          // user started with.
          if (!state.dragging
            && entry.object.materialMeshFastCount > 15
            && (entry.object.materialMeshMaxSide || 512) < 1024) {
            entry.object.materialMeshMaxSide = Math.min(
              1024,
              Math.round((entry.object.materialMeshMaxSide || 512) * 1.12),
            );
          }
        }
      }
      entryDraws = 1;
      }
    } else if (waterQuad) {
      waterQuadCount += 1;
      if (!entry.object.materialTopCanvas
        || entry.object.materialTopCanvas.width !== width
        || entry.object.materialTopCanvas.height !== height) {
        entry.object.materialTopCanvas = document.createElement('canvas');
        entry.object.materialTopCanvas.width = width;
        entry.object.materialTopCanvas.height = height;
      }
      off = entry.object.materialTopCanvas;
      const quadContext = off.getContext('2d');
      quadContext.clearRect(0, 0, width, height);
      const quadStarted = performance.now();
      drawTexturedTopQuad(quadContext, entry.object, entry, camera, entry.object.materialRaster);
      entryRaster += performance.now() - quadStarted;
      entryDraws = 1;
    } else if (entry.voxelMesh) {
      const mesh = voxelMeshForObject(entry.object);
      const result = renderMaterialMesh(mesh, {
        world: entry.root,
        camera,
        width,
        height,
        background: null,
        lighting,
      });
      off = document.createElement('canvas');
      off.width = width;
      off.height = height;
      off.getContext('2d').putImageData(new ImageData(result.data, width, height), 0, 0);
      entryDraws = 1;
    } else if (entry.meshMaterial && entry.material) {
      // CPU oracle for a map-material box. The same z-buffered rasterizer is the
      // material-check reference for the WebGL2 mesh shader.
      const mesh = buildBoxMesh(entry.object.size || [100, 100, 100]);
      const result = renderMaterialMesh(mesh, {
        material: entry.material,
        world: entry.root,
        camera,
        width,
        height,
        background: null,
        lighting,
      });
      off = document.createElement('canvas');
      off.width = width;
      off.height = height;
      off.getContext('2d').putImageData(new ImageData(result.data, width, height), 0, 0);
      entryDraws = 1;
    } else {
      const hasCubeMaterial = entry.object.kind === 'cube'
        && state.renderMode === 'rendered' && (entry.object.materialScene || entry.object.materialFlatScene || entry.object.materialSideScene);
      const scene = hasCubeMaterial
        ? (entry.side === 'top'
          ? (entry.object.materialScene || entry.object.materialFlatScene || entry.object.materialSideScene || entry.scene)
          : (entry.object.materialSideScene || entry.object.materialScene || entry.object.materialFlatScene || entry.scene))
        : (entry.scene || sceneForObject(entry.object));
      const result = renderFrame(scene, {
        camera,
        width,
        height,
        background: null,
        rootPlacement: entry.root,
        places: objectPartPlacesFor(entry.object) || undefined,
        partOverrides: combinedPartOverridesFor(entry.object),
      });
      off = document.createElement('canvas');
      off.width = width;
      off.height = height;
      const offContext = off.getContext('2d');
      offContext.putImageData(new ImageData(result.image.data, width, height), 0, 0);
      if (state.renderMode === 'rendered') {
        // Rendered mode is material-driven. A vector/raster object with a
        // material graph gets its alpha-bounds tint; an untouched object keeps
        // the colours authored in the SVG. There is no synthetic light pass:
        // the old radial gradient was anchored to the viewport, so framing the
        // same artwork differently changed its "lighting".
        if (entry.object.kind !== 'shape' && entry.object.kind !== 'cube' && entry.object.materialRaster) {
          applyMaterialTint(off, entry.object.materialRaster, width, height);
        }
      }
      if (lighting?.enabled) {
        shadeCanvasPlane(
          off, entry, camera, lighting,
          entryCropRect(entry, camera, width, height),
        );
      }
      if (entry.sideFaces?.length) {
        // Draw the side quads behind the textured end face: the end face must
        // cover the interior, while side bands remain visible outside its
        // silhouette. Painting the sides after the face put the far-side
        // quads over the artwork.
        offContext.save();
        offContext.globalCompositeOperation = 'destination-over';
        drawExtrusionSides(offContext, entry.sideFaces, camera, entry.object.sideColorMode);
        offContext.restore();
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
    images.push({
      object: entry.object,
      off,
      depth: entry.depth,
      root: entry.root,
      priority: entry.priority,
      side: entry.side,
      sideFaces: entry.sideFaces,
      meshMaterial: entry.meshMaterial === true,
      voxelMesh: entry.voxelMesh === true,
      opacity: objectRenderOpacity(entry.object),
      rect: entryCropRect(entry, camera, width, height),
    });
    compileMs += entryCompile;
    rasterMs += entryRaster;
    draws += entryDraws;
  }

  const compositeStarted = performance.now();
  const composite = compositeEntryCanvases(images, width, height, camera);
  const compositeMs = performance.now() - compositeStarted;

  state.last = {
    region,
    camera,
    composite,
    width,
    height,
    entries: images,
    gpu: false,
    topMesh: topMeshCount,
    waterQuad: waterQuadCount,
    waterOverlays,
  };
  state.gpuFrame = null;
  state.lastCamera = camera;
  state.lastRegion = region;
  state.compositeMs = compositeMs;
  state.compileMs = compileMs;
  state.rasterMs = rasterMs;
  state.draws = draws;
  state.renderMs = compileMs + rasterMs + compositeMs;
  state.lastRenderQuality = quality;
  const paintStarted = performance.now();
  paint();
  state.paintMs = performance.now() - paintStarted;
  recordRenderedFrame();
  updateStats(draws, compileMs, rasterMs, gaps.size, compositeMs);
}

function renderWebGPU(quality) {
  if (!state.sceneGPU) return false;
  if (worldLightingActive()) {
    // The WebGPU quad shader is unlit; lighting uses the lit WebGL2 programs.
    state.gpuReason = 'lighting';
    return false;
  }
  if (displayNeedsCpuAnimation()) {
    state.gpuReason = 'animation';
    return false;
  }
  if (sceneNeedsRetainedPartTransforms()) {
    state.gpuReason = 'part-transform';
    return false;
  }
  // The GPU pass always renders at the overlay canvas' resolution. `quality`
  // is a CPU-preview control; lowering it here would draw into a smaller
  // viewport without scaling the result up.
  const { region, camera } = frameContext(1);
  const width = region.w;
  const height = region.h;
  const sorted = sceneEntriesForCamera(camera);
  // Whole-object painter order is wrong where two non-parallel planes overlap:
  // one is nearer on each side of their intersection. Keep the per-pixel
  // compositor for those frames instead of silently changing the result.
  if (sorted.length > 1 && compositeProblemRects(sorted, width, height, camera, { forRetained: true }).length) {
    state.gpuReason = 'intersect';
    return false;
  }
  const result = state.sceneGPU.render({
    entries: sorted,
    camera,
    width,
    height,
    viewport: region,
    style: state.renderMode,
  });
  if (!result.ok) {
    state.gpuReason = result.reason || 'unsupported';
    if (result.reason === 'pending') scheduleGpuPrepare();
    return false;
  }
  const hadGpuReason = Boolean(state.gpuReason);
  state.gpuReason = null;
  if (gpuCanvas) gpuCanvas.hidden = false;
  if (glCanvas) glCanvas.hidden = true;
  if (hadGpuReason) updateRendererStatus();
  const images = sorted.map((entry) => ({
    object: entry.object,
    off: null,
    depth: entry.depth,
    root: entry.root,
    priority: entry.priority,
    side: entry.side,
  }));
  state.last = { region, camera, composite: null, width, height, entries: images, gpu: true };
  state.lastCamera = camera;
  state.lastRegion = region;
  state.compositeMs = 0;
  state.compileMs = 0;
  state.rasterMs = 0;
  state.draws = result.drawCalls;
  state.renderMs = result.frameMs;
  // The retained GPU pass always renders at the overlay resolution; the drag
  // quality argument only gates scheduling, so the displayed surface stays
  // sharp even when a CPU-preview quality would be lower.
  state.lastRenderQuality = 1;
  state.gpuFrame = result;
  if (gpuCanvas) gpuCanvas.hidden = false;
  if (glCanvas) glCanvas.hidden = true;
  const paintStarted = performance.now();
  paint();
  state.paintMs = performance.now() - paintStarted;
  recordRenderedFrame();
  updateStats(result.drawCalls, 0, 0, 0, 0);
  return true;
}

const EXPORT_PART_BUCKETS = [
  64, 80, 96, 128, 160, 192, 256, 320, 384, 512, 640, 768, 1024,
  1280, 1536, 2048, 2560, 3072, 4096, 6144, 8192,
];

/**
 * Build the per-entry retained WebGL2 inputs shared by the viewport and the
 * offscreen export renderer: current part places, appearance states and layer
 * plan keys/budgets. Export disables selection pre-warming and adaptive
 * preview buckets so every frame renders at full export resolution.
 */
function retainedRenderEntries(sorted, {
  camera = null,
  width = 0,
  height = 0,
  partAdaptive = false,
  includeSelection = true,
  includeModal = true,
  preview = false,
} = {}) {
  return sorted.map((entry) => {
    const displayParts = objectPartPlacesFor(entry.object);
    const modalParts = includeModal && state.modal?.kind === 'part' && state.modal.partTargets
      ? state.modal.partTargets
        .filter((target) => target.objectId === entry.object.id)
        .map((target) => target.part)
      : [];
    // Include the currently selected parts so selecting a part in the Edit tool
    // pre-warms the same full-resolution layer plan that the coming R/G/S modal
    // will use; otherwise the first rotation frame would bake it as a hitch.
    const selectedParts = includeSelection
      ? partSelectionEntries()
        .filter((entryPart) => entryPart.objectId === entry.object.id)
        .map((entryPart) => entryPart.part)
      : [];
    // Parts with authored appearance overrides also need their own layer so
    // opacity can change on the quad without re-baking and a hidden eye can
    // skip the quad; static segments never absorb an overridden part.
    const appearanceParts = [
      ...Object.keys(authoredPartVisibility(entry.object)),
      ...Object.keys(authoredPartOpacity(entry.object)),
    ];
    const extraParts = [...new Set([...modalParts, ...selectedParts, ...appearanceParts])];
    const hasParts = Boolean(displayParts && Object.keys(displayParts).length) || extraParts.length > 0;
    const planInfo = camera !== null && entry.object.kind === 'svg' && hasParts
      ? objectPartPlanInfo(entry.object, displayParts, extraParts)
      : (entry.object.kind === 'svg' && hasParts
        ? objectPartPlanInfo(entry.object, displayParts, extraParts)
        : null);
    if (planInfo && includeModal && state.modal?.kind === 'part' && state.modal.planBudgetsByObject) {
      const locked = state.modal.planBudgetsByObject[entry.object.id];
      if (locked) {
        for (const key of planInfo.keys) {
          planInfo.budgets[key] = Math.max(1, Number(locked[key]) || 1);
        }
      }
    }
    return {
      ...entry,
      displayOpacity: objectRenderOpacity(entry.object),
      displayParts,
      partOverrides: combinedPartOverridesFor(entry.object),
      partStates: combinedPartStatesFor(entry.object),
      partStaticVisibility: authoredPartVisibility(entry.object),
      partStaticOpacity: authoredPartOpacity(entry.object),
      partPreview: preview,
      partAdaptive,
      partVectorAnimation: Boolean(planInfo?.keys?.length),
      partPlanKeys: planInfo?.keys || null,
      partScaleBudget: planInfo?.budgets || null,
    };
  });
}

function renderWebGL2Retained(quality) {
  // No headless guard here. `navigator.webdriver` is also true in the operator's
  // embedded preview, and the guard made every such session fall back to the
  // CPU compositor, which is the "vectors go soft while the camera moves"
  // report: the retained path is the only one that can hold full resolution at
  // 60 FPS. Harnesses that need deterministic CPU pixels select CPU explicitly.
  if (state.rendererEffective !== 'webgl2') return false;
  const reason = unsupportedSceneObjectsGL2(state.objects, state.renderMode);
  if (reason) {
    state.glReason = reason;
    return false;
  }
  if (!state.sceneGL2 && !ensureSceneGL2()) return false;
  const { region, camera } = frameContext(1);
  const width = region.w;
  const height = region.h;
  const sorted = sceneEntriesForCamera(camera);
  if (sorted.length > 1 && compositeProblemRects(sorted, width, height, camera, { forRetained: true }).length) {
    state.glReason = 'intersect';
    return false;
  }
  // Whole-object animation lives in entry.root/opacity; part transforms and
  // animation use full-resolution retained layers inside scene-gl2. The same
  // plan serves static Edit-tool transforms, so the adaptive low-resolution
  // preview bucket is no longer used whenever parts can move.
  const partAdaptive = Boolean(state.modal?.kind === 'part'
    || state.animationPreview
    || (state.playback?.active && !state.playback.paused));
  const renderEntries = retainedRenderEntries(sorted, {
    camera,
    width,
    height,
    partAdaptive,
    includeSelection: true,
    includeModal: true,
    preview: state.modal?.kind === 'part',
  });
  const lighting = state.renderMode === 'rendered' ? currentLightingFrame() : null;
  state.lastLightingDebug = {
    style: state.renderMode,
    enabled: Boolean(lighting?.enabled),
    lights: lighting?.lights?.length || 0,
    key: lightingCacheKey(lighting),
  };
  const result = state.sceneGL2.render({
    entries: renderEntries,
    camera,
    width,
    height,
    viewport: region,
    style: state.renderMode,
    lighting,
  });
  if (!result.ok) {
    state.glReason = result.reason || 'unsupported';
    if (result.reason === 'pending') scheduleGL2Prepare();
    return false;
  }
  state.glReason = null;
  const renderedByObject = new Map(renderEntries.map((entry) => [entry.object.id, entry]));
  const images = sorted.map((entry) => {
    const rendered = renderedByObject.get(entry.object.id) || entry;
    return {
      object: entry.object,
      off: null,
      depth: entry.depth,
      root: entry.root,
      priority: entry.priority,
      side: entry.side,
      // Retained picking rebuilds the same objects as the render pass; carry
      // the voxel/material/mesh markers and the part layer plan inputs so a
      // moved part is picked at its rendered position without mutating the
      // base textures.
      voxelMesh: entry.voxelMesh,
      meshMaterial: entry.meshMaterial,
      material: entry.material,
      sideFaces: entry.sideFaces,
      displayOpacity: rendered.displayOpacity,
      displayParts: rendered.displayParts,
      partOverrides: rendered.partOverrides,
      partStates: rendered.partStates,
      partStaticVisibility: rendered.partStaticVisibility,
      partStaticOpacity: rendered.partStaticOpacity,
      partVectorAnimation: rendered.partVectorAnimation,
      partPlanKeys: rendered.partPlanKeys,
      partScaleBudget: rendered.partScaleBudget,
      planOnly: true,
    };
  });
  state.last = {
    region,
    camera,
    composite: null,
    width,
    height,
    entries: images,
    gpu: true,
    retained: true,
  };
  state.lastCamera = camera;
  state.lastRegion = region;
  state.compositeMs = 0;
  state.compileMs = 0;
  state.rasterMs = 0;
  state.draws = result.drawCalls;
  state.renderMs = result.frameMs;
  state.lastRenderQuality = 1;
  if (glCanvas) glCanvas.hidden = false;
  if (gpuCanvas) gpuCanvas.hidden = true;
  const paintStarted = performance.now();
  paint();
  state.paintMs = performance.now() - paintStarted;
  recordRenderedFrame();
  updateStats(result.drawCalls, 0, 0, 0, 0);
  return true;
}

/**
 * Move an Auto session off WebGPU when the scene contains a construct WebGPU
 * cannot draw but retained WebGL2 can.
 *
 * WebGPU rejects a cube, an extrusion (faces) or a material for the whole
 * scene. `render()` used to give up to the CPU compositor for that frame, which
 * is the blurry drag preview the retained backends exist to avoid. That is a
 * capability mismatch, not a measurement question, so the effective backend
 * moves rather than the scene degrading. CPU is left alone: it can draw the
 * construct, just slowly, and Auto may have measured it as the winner.
 */
function adaptWebGPUScene() {
  if (state.rendererEffective !== 'webgpu') return false;
  // A WebGPU-only browser (the SwiftShader Vulkan harness path) has no WebGL2
  // to move to; leave the per-asset/CPU fallback in charge there.
  if (!hasWebGL2()) return false;
  if (!unsupportedSceneObjects(state.objects, state.renderMode)
    && !sceneNeedsRetainedPartTransforms()) return false;
  if (unsupportedSceneObjectsGL2(state.objects, state.renderMode)) return false;
  state.gpuReason = 'scene-requires-webgl2';
  applyRendererEffective('webgl2');
  updateRendererStatus();
  return true;
}

function syncGraphPreviewContext() {
  if (!state.graphEditor || !state.graphTargetId) return;
  const object = state.objects.find((entry) => entry.id === state.graphTargetId);
  if (!object) return;
  const signature = [
    state.renderMode,
    state.worldRevision || 0,
    object.kind,
    object.matrix.map((value) => Number(value).toFixed(4)).join(','),
  ].join('|');
  if (state.graphContextSignature === signature) return;
  state.graphContextSignature = signature;
  refreshGraphLightingContext();
}

function render(quality) {
  state.renderCount = (state.renderCount || 0) + 1;
  syncGraphPreviewContext();
  if (adaptWebGPUScene()) return;
  if (state.rendererEffective === 'webgpu') {
    if (!worldLightingActive() && renderWebGPU(quality)) return;
    if (worldLightingActive() && hasWebGL2()) {
      if (!state.sceneGL2) ensureSceneGL2();
      if (state.sceneGL2) {
        const previousEffective = state.rendererEffective;
        const previousCpu = state.cpuRenderer;
        state.rendererEffective = 'webgl2';
        if (gpuCanvas) gpuCanvas.hidden = true;
        if (glCanvas) glCanvas.hidden = false;
        let rendered = false;
        try {
          rendered = renderWebGL2Retained(quality);
        } finally {
          state.rendererEffective = previousEffective;
          state.cpuRenderer = previousCpu;
        }
        if (rendered) {
          state.glReason = state.glReason ? `${state.glReason} (lit WebGL2)` : null;
          return;
        }
      }
    }
  }
  if (state.rendererEffective === 'webgl2' && renderWebGL2Retained(quality)) return;
  renderLegacy(quality);
}

let waterOverlayKey = '';
function drawWaterOverlay(records, width, height, region) {
  if (!waterCanvas) return false;
  if (!records?.length) {
    waterCanvas.hidden = true;
    waterOverlayKey = '';
    return false;
  }
  const renderer = getWaterOverlayRenderer();
  if (!renderer) {
    waterCanvas.hidden = true;
    return false;
  }
  const rect = canvas.getBoundingClientRect();
  const scaleX = rect.width / Math.max(1, canvas.width);
  const scaleY = rect.height / Math.max(1, canvas.height);
  waterCanvas.style.left = `${region.x * scaleX}px`;
  waterCanvas.style.top = `${region.y * scaleY}px`;
  waterCanvas.style.width = `${region.w * scaleX}px`;
  waterCanvas.style.height = `${region.h * scaleY}px`;
  waterCanvas.style.opacity = records.length === 1
    ? String(clamp(Number(records[0].object.opacity ?? 1), 0, 1))
    : '1';
  const key = records.map((record) => [
    record.object.id,
    record.version,
    record.quality,
    record.camera.view.join(','),
    record.entry.root.join(','),
  ].join('|')).join(';') + `|${width}x${height}`;
  if (waterOverlayKey !== key) {
    let first = true;
    for (const record of records) {
      drawTexturedTopMesh(
        { canvas: waterCanvas },
        record.object,
        record.entry,
        record.camera,
        record.raster,
        record.offsetExpression,
        record.heightExpression,
        record.quality,
        {
          overlay: true,
          renderer,
          width,
          height,
          clear: first,
        },
      );
      first = false;
    }
    waterOverlayKey = key;
  }
  waterCanvas.hidden = false;
  return true;
}

function underlayCacheKey(w, h, gpu, camera, region, playing) {
  const selected = state.selectedIds.join(',');
  const objects = playing ? '' : state.objects.map((object) => {
    const matrix = objectDisplayMatrix(object, camera);
    return `${object.id}:${object.visible !== false ? 1 : 0}:${matrix.map((value) => value.toFixed(4)).join(',')}`;
  }).join(';');
  return [
    w, h, gpu ? 1 : 0, state.rendererEffective, state.view.mode,
    region.x, region.y, region.w, region.h,
    camera.view.join(','), camera.type, camera.fov, camera.warp, camera.nearClip ? 1 : 0,
    state.gridFloor ? 1 : 0, state.gridBackdrop ? 1 : 0, state.gridSide ? 1 : 0,
    state.renderMode, state.world?.hdri?.asset || '', state.world?.hdri?.background ? 1 : 0,
    state.world?.hdri?.rotation || 0, state.world?.hdri?.intensity ?? 1,
    state.world?.lighting?.exposure ?? 1, state.worldCaches?.key || '',
    playing ? 1 : 0, selected, objects, state.xrayOutlines !== false ? 1 : 0,
    state.voxelStudioObjectId || '',
  ].join('|');
}

function selectedAnimationOverlaySignature() {
  const clips = [];
  let targetKey = '';
  if (cameraSelected()) {
    targetKey = `cam:${state.camera?.id || state.activeCameraId || ''}`;
    const clip = selectedCameraAnimationClip();
    if (clip) clips.push(clip);
  } else {
    for (const object of selectedObjects()) {
      targetKey += `${object.id},`;
      const clip = overlayObjectClip(object);
      if (clip && !clips.includes(clip)) clips.push(clip);
    }
  }
  const selection = selectedTimelineKey();
  const tracks = clips.map((clip) => (clip.tracks || []).map((track) => (
    `${track.target || track.property || ''}:${track.part || ''}:${track.property || ''}:`
    + (track.keys || []).map((key) => `${key.time}=${Array.isArray(key.value) ? key.value.join(',') : key.value}`).join(';')
  )).join('|')).join('||');
  return [
    targetKey, state.animationClipId || '', state.cameraClipId || '',
    state.workbenchPanel || '', state.timelineTime,
    selection ? `${selection.track.property}:${selection.track.part || ''}:${selection.key.time}` : '',
    tracks,
  ].join('~');
}

function retainedOverlayCacheKey(w, h, gpu, camera, region, playing, waterVisible) {
  if (!gpu) return null;
  if (state.modal || state.dragging) return null;
  if (state.selectedPart || partSelectionEntries().length) return null;
  if (state.workbenchPanel === 'timeline') return null;
  const objects = state.objects.map((object) => {
    const matrix = objectDisplayMatrix(object, camera);
    return `${object.id}:${object.visible !== false ? 1 : 0}:${matrix.map((value) => value.toFixed(4)).join(',')}`;
  }).join(';');
  const selected = state.selectedIds.join(',');
  const cameraMask = cameraSelected() ? 1 : 0;
  return [
    w, h, state.rendererEffective, state.view.mode,
    region.x, region.y, region.w, region.h,
    camera.view.join(','), camera.type, camera.fov, camera.warp, camera.nearClip ? 1 : 0,
    state.playback?.active ? 1 : 0, state.playback?.paused ? 1 : 0,
    state.selected?.kind || '', state.selected?.id || '', selected,
    state.cameraInSelection ? 1 : 0, cameraMask,
    state.camera.matrix.join(','), state.camera.fov, state.camera.resolution.join(','),
    state.sceneRadius, state.gridFloor ? 1 : 0, state.gridBackdrop ? 1 : 0, state.gridSide ? 1 : 0,
    state.editRevision, state.history.undo.length, waterVisible ? 1 : 0, objects,
    state.renderMode, selectedAnimationOverlaySignature(), state.xrayOutlines !== false ? 1 : 0,
  ].join('|');
}

function paint() {
  const w = canvas.width;
  const h = canvas.height;
  const gpu = state.last?.gpu === true
    && (state.rendererEffective === 'webgpu' || state.last?.retained === true);
  ctx2d = underlayCtx;
  ctx2d.setTransform(1, 0, 0, 1, 0, 0);
  overlayCtx.setTransform(1, 0, 0, 1, 0, 0);
  if (!state.last) {
    drawBackground(w, h, null);
    overlayCtx.clearRect(0, 0, w, h);
    state.underlayKey = null;
    state.overlayKey = null;
    return;
  }
  const { region, camera, composite } = state.last;
  const playing = Boolean(state.playback?.active);
  const rendered = state.renderMode === 'rendered';
  // In retained mode the underlay holds only background, grid, page outlines
  // and axes. Animation playback leaves those untouched, so redrawing the full
  // Canvas2D layer every frame wasted the frame budget; keep it cached until a
  // camera, grid, selection or page-outline input changes.
  const key = gpu ? underlayCacheKey(w, h, gpu, camera, region, playing) : null;
  if (!gpu || state.underlayKey !== key) {
    drawBackground(w, h, camera);
    if (state.voxelStudioObjectId) {
      // Voxel Studio isolates the volume: no scene grid, page outlines,
      // triggers, cameras or axes. The studio overlay draws its own bounds.
    } else if (state.view.mode === 'orbit') {
      // Grid, axes and page/object outlines are editor navigation overlays.
      // Rendered mode removes them so the viewport shows artwork alone.
      if (!rendered) {
        drawWorldGrid(camera, region);
        if (!playing) drawPageOutlines(camera, region);
        drawAxisGuides(camera, region);
        drawAxisGuideMarkers();
      }
    } else {
      drawCameraMask(region);
      // Keep grid/axes under the camera image in Editor/Play; Rendered mode is
      // clean inside the camera rectangle too. Clip to the rect so the
      // letterbox mask is not crossed.
      if (!rendered) {
        ctx2d.save();
        ctx2d.beginPath();
        ctx2d.rect(region.x, region.y, region.w, region.h);
        ctx2d.clip();
        drawWorldGrid(camera, region);
        drawAxisGuides(camera, region);
        drawAxisGuideMarkers();
        ctx2d.restore();
      }
    }
    state.underlayKey = gpu ? key : null;
  }
  if (!gpu && composite) {
    // Preview animation renders below the backing resolution and scales up.
    // High-quality resampling made that final drawImage the single largest
    // cost in the live profile (it could take longer than the frame itself);
    // low-quality bilinear keeps the interactive frame cheap. A full-quality
    // composite is 1:1 and needs no filtering at all.
    const scaled = composite.width !== region.w || composite.height !== region.h;
    // Nearest-neighbour upscaling during a camera drag is measurably cheaper
    // than bilinear at DPR 2; the release frame is full resolution anyway.
    ctx2d.imageSmoothingEnabled = scaled && !state.dragging;
    ctx2d.imageSmoothingQuality = 'low';
    ctx2d.drawImage(composite, region.x, region.y, region.w, region.h);
  }
  const waterVisible = drawWaterOverlay(
    state.last.waterOverlays,
    state.last.width,
    state.last.height,
    region,
  );
  if (voxelStudio?.active()) {
    if (overlayCanvas) overlayCanvas.hidden = false;
    ctx2d = overlayCtx;
    overlayCtx.setTransform(1, 0, 0, 1, 0, 0);
    overlayCtx.clearRect(0, 0, w, h);
    voxelStudio.drawOverlay(ctx2d, camera, region);
    ctx2d = underlayCtx;
    state.overlayKey = null;
    state.overlayDebug = {
      renderMode: state.renderMode,
      grid: false,
      axes: false,
      axisGizmo: false,
      pageOutlines: false,
      selectionOutlines: false,
      cameraObjects: false,
      collisionOverlays: false,
      animationPaths: false,
      studio: true,
    };
    return;
  }
  // In GPU mode or when a water overlay is present selection lives above the
  // scene canvases. Otherwise the overlay layer stays hidden. Play keeps the
  // same selection overlay so clicking an entity (or a scene-list row) still
  // selects and outlines it while the simulation runs.
  const overlayTarget = gpu || waterVisible;
  if (overlayTarget) {
    if (overlayCanvas) overlayCanvas.hidden = false;
    ctx2d = overlayCtx;
  } else if (overlayCanvas) {
    overlayCanvas.hidden = true;
    ctx2d = underlayCtx;
  }
  const overlayKey = retainedOverlayCacheKey(w, h, gpu, camera, region, playing, waterVisible);
  if (gpu && overlayKey && state.overlayKey === overlayKey) {
    ctx2d = underlayCtx;
    return;
  }
  if (overlayTarget || gpu) overlayCtx.clearRect(0, 0, w, h);
  if (state.view.mode === 'camera') {
    ctx2d.save();
    ctx2d.beginPath();
    ctx2d.rect(region.x, region.y, region.w, region.h);
    ctx2d.clip();
  }
  if (!rendered) {
    if (!playing) drawCollisionOverlays(camera, region);
    drawCameraObjects(camera, region);
    drawSelection(camera, region);
  }
  drawKeyframeOverlay(camera, region);
  if (!rendered) {
    drawAxisOriginMarker();
    drawAxisConstraint(camera, region);
  }
  if (state.view.mode === 'camera') ctx2d.restore();
  // The axis gizmo is a navigation control, not a scene axis: keep it visible
  // in Rendered mode so navigation and the FPS-meter placement stay stable.
  drawAxisGizmo(camera);
  if (axisGizmoEl) axisGizmoEl.style.display = '';
  state.overlayDebug = {
    renderMode: state.renderMode,
    grid: !rendered,
    axes: !rendered,
    axisGizmo: true,
    pageOutlines: !rendered,
    selectionOutlines: !rendered,
    outlinesXray: state.xrayOutlines !== false,
    cameraObjects: !rendered,
    collisionOverlays: !rendered && !playing,
    animationPaths: Boolean(state.keyframeOverlayDebug),
  };
  state.overlayKey = gpu ? overlayKey : null;
  ctx2d = underlayCtx;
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

function gradientBackgroundCanvas(w, h) {
  if (!state.backgroundCache
    || state.backgroundCache.width !== w
    || state.backgroundCache.height !== h) {
    const cache = document.createElement('canvas');
    cache.width = w;
    cache.height = h;
    fillViewportBackground(cache.getContext('2d'), w, h);
    state.backgroundCache = cache;
  }
  return state.backgroundCache;
}

function drawBackground(w, h, camera = null) {
  // The HDRI sky is a Rendered-mode feature; Editor mode keeps the neutral
  // workspace gradient so vectors are judged against the same backdrop.
  const opacity = hdriBackgroundOpacityValue();
  if (worldHdriVisibleInViewport()) {
    if (opacity < 1) {
      ctx2d.drawImage(gradientBackgroundCanvas(w, h), 0, 0);
      ctx2d.save();
      ctx2d.globalAlpha = clamp(opacity, 0, 1);
      const drawn = drawHdriBackground(ctx2d, w, h, camera);
      ctx2d.restore();
      if (drawn) return;
    } else if (drawHdriBackground(ctx2d, w, h, camera)) {
      return;
    }
  }
  ctx2d.drawImage(gradientBackgroundCanvas(w, h), 0, 0);
}

// --- image export -----------------------------------------------------------

const EXPORT_FORMATS = {
  png: { mime: 'image/png', extension: 'png', label: 'PNG', lossless: true },
  jpeg: { mime: 'image/jpeg', extension: 'jpg', label: 'JPEG', lossless: false },
  webp: { mime: 'image/webp', extension: 'webp', label: 'WebP', lossless: false },
  'png-sequence': {
    mime: 'application/zip', extension: 'zip', label: 'PNG sequence', lossless: true, animated: true,
  },
  webm: { mime: 'video/webm', extension: 'webm', label: 'WebM', lossless: false, animated: true },
  mp4: { mime: 'video/mp4', extension: 'mp4', label: 'MP4', lossless: false, animated: true },
};
const MAX_EXPORT_SIZE = MAX_EXPORT_SIDE;

function nextFrame() {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

function validExportSize(value) {
  const size = Math.round(Number(value));
  return Number.isFinite(size) && size >= 1 && size <= MAX_EXPORT_SIZE ? size : null;
}

function paintExportBackground(context, width, height, background, { camera = null, rendered = state.renderMode === 'rendered' } = {}) {
  if (background === 'transparent') return;
  if (background === 'viewport') {
    const opacity = hdriBackgroundOpacityValue();
    if (rendered && opacity > 0 && drawHdriBackground(context, width, height, camera, { rendered: true })) {
      if (opacity >= 1) return;
      // Redraw with the normal gradient showing through for sub-100% opacity.
      context.clearRect(0, 0, width, height);
      fillViewportBackground(context, width, height);
      context.save();
      context.globalAlpha = clamp(opacity, 0, 1);
      drawHdriBackground(context, width, height, camera, { rendered: true });
      context.restore();
      return;
    }
    fillViewportBackground(context, width, height);
    return;
  }
  context.fillStyle = background === 'black' ? '#000000' : '#ffffff';
  context.fillRect(0, 0, width, height);
}

function yieldToMain() {
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      resolve();
    };
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(finish);
      // Background tabs can throttle rAF; never stall an export forever.
      setTimeout(finish, 20);
    } else {
      setTimeout(finish, 0);
    }
  });
}

function exportClearColorFor(background) {
  if (background === 'white') return [1, 1, 1, 1];
  if (background === 'black') return [0, 0, 0, 1];
  return [0, 0, 0, 0];
}

function zipArchive(entries, level = 6) {
  return new Promise((resolve, reject) => {
    try {
      zipAsync(entries, { level }, (error, data) => {
        if (error) reject(error);
        else resolve(data);
      });
    } catch (error) {
      reject(error);
    }
  }).catch(() => zipSync(entries, { level }));
}

/**
 * Offscreen retained WebGL2 export renderer.
 *
 * The legacy export compositor rasterises every SVG display list on the CPU
 * for every frame at the output size (300 frames of a 1720x1960 10 s clip was
 * minutes of blocked main thread). This session bakes each object's texture
 * and part layers once at the export pixel budget, then draws only retained
 * quads/meshes per frame on WebGL2. Unsupported scenes (filters/clips that
 * need CPU baking, fisheye, intersecting planes, material graphs in Rendered
 * style) return null so the caller falls back to the exact CPU compositor.
 */
async function createGpuExportSession({ style = 'editor', width, height, camera }) {
  if (!camera || camera.type === 'fisheye' || camera.nearClip === false) return null;
  const renderMode = style === 'editor' ? 'editor' : 'rendered';
  const visible = state.objects.filter(objectVisible);
  const reason = unsupportedSceneObjectsGL2(visible, renderMode);
  if (reason) return null;
  // Baked clip/mask/filter documents are represented by a CPU-baked image
  // scene, which the retained SVG bake path does not rebuild.
  if (visible.some((object) => object.baked)) return null;
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  // Bake to the largest object's projected pixel size (not blindly the whole
  // canvas): a small prop in a 4K export should not pay a full-frame CPU
  // raster, while a full-frame artwork still gets the export resolution.
  let projectedMax = 1024;
  for (const object of visible) {
    if (!['svg', 'raster', 'shape', 'extrusion'].includes(object.kind)) continue;
    const projected = projectedPlaneSize(object, camera);
    if (projected > 0) projectedMax = Math.max(projectedMax, projected * 1.1);
  }
  const bakeTarget = Math.max(1024, Math.min(MAX_SOURCE_SIDE, Math.ceil(projectedMax)));
  let renderer = null;
  try {
    renderer = createSceneGL2Renderer(canvas, {
      preserveDrawingBuffer: true,
      bakeTarget,
      partBucketCap: bakeTarget,
      partBuckets: EXPORT_PART_BUCKETS,
    });
  } catch {
    canvas.width = 0;
    canvas.height = 0;
    return null;
  }
  const preparedStarted = performance.now();
  let viewportCanvas = null;
  const session = {
    canvas,
    renderer,
    prepareMs: 0,
    dispose() {
      try { renderer?.dispose?.(); } catch {}
      renderer = null;
      canvas.width = 0;
      canvas.height = 0;
      if (viewportCanvas) {
        viewportCanvas.width = 0;
        viewportCanvas.height = 0;
        viewportCanvas = null;
      }
    },
    renderFrame(frameCamera, background = 'transparent') {
      const sorted = sceneEntriesForCamera(frameCamera);
      if (sorted.length > 1 && compositeProblemRects(sorted, width, height, frameCamera, { forRetained: true }).length) {
        return { ok: false, reason: 'intersect' };
      }
      const entries = retainedRenderEntries(sorted, {
        camera: frameCamera,
        width,
        height,
        partAdaptive: false,
        includeSelection: false,
        includeModal: false,
        preview: false,
      });
      const result = renderer.render({
        entries,
        camera: frameCamera,
        width,
        height,
        viewport: null,
        style: renderMode,
        clearColor: exportClearColorFor(background),
        lighting: renderMode === 'rendered' ? currentLightingFrame({ rendered: true }) : null,
      });
      if (!result.ok) return { ok: false, reason: result.reason || 'render' };
      let outputCanvas = canvas;
      if (background === 'viewport') {
        if (!viewportCanvas) {
          viewportCanvas = document.createElement('canvas');
          viewportCanvas.width = width;
          viewportCanvas.height = height;
        }
        const context = viewportCanvas.getContext('2d');
        context.clearRect(0, 0, width, height);
        paintExportBackground(context, width, height, 'viewport', { camera: frameCamera, rendered: renderMode === 'rendered' });
        context.drawImage(canvas, 0, 0);
        outputCanvas = viewportCanvas;
      }
      return {
        ok: true,
        canvas: outputCanvas,
        renderCanvas: canvas,
        timings: { compile: 0, raster: result.frameMs || 0, composite: 0 },
        drawCalls: result.drawCalls || 0,
        acceleration: 'webgl2',
      };
    },
  };
  try {
    for (const object of visible) {
      // Cube material meshes and voxels use the mesh path and need no
      // prepared document texture.
      if (object.kind === 'voxel') continue;
      if (object.kind === 'cube' && object.materialId) continue;
      object.animationPadding = animationPaddingFor(object);
      const prepared = await renderer.prepareObject(object, renderMode, { padding: object.animationPadding });
      if (!prepared) {
        session.dispose();
        return null;
      }
      await yieldToMain();
    }
    session.prepareMs = performance.now() - preparedStarted;
    return session;
  } catch {
    session.dispose();
    return null;
  }
}

function renderExportCanvas({
  source = 'orbit',
  style = state.renderMode,
  width,
  height,
  background = 'transparent',
  camera: cameraOverride = null,
} = {}) {
  if (source !== 'orbit' && source !== 'camera') throw new Error('unknown camera');
  const renderMode = style === 'editor' ? 'editor' : 'rendered';
  const w = validExportSize(width);
  const h = validExportSize(height);
  if (!w || !h) throw new Error(`size must be 1-${MAX_EXPORT_SIZE} px`);
  const camera = cameraOverride || (source === 'camera'
    ? buildCameraObjectCamera(w, h)
    : buildOrbitCamera(w, h));
  const out = document.createElement('canvas');
  out.width = w;
  out.height = h;
  const context = out.getContext('2d');
  paintExportBackground(context, w, h, background, { camera, rendered: renderMode === 'rendered' });
  const lighting = renderMode === 'rendered' ? currentLightingFrame({ rendered: true }) : null;

  const images = [];
  let compileMs = 0;
  let rasterMs = 0;
  for (const entry of sceneEntriesForCamera(camera)) {
    // The export compositor must choose the same scene the viewport compositor
    // chooses (render()), or a graph-driven material exports differently from
    // what the editor shows. In particular a water material has a
    // materialHeightExpression and therefore no materialScene: the cube sides
    // still need materialSideScene, and the top is only the displaced mesh.
    const topMesh = renderMode === 'rendered' && hasMaterialDisplacement(entry.object) && entry.object.materialRaster
      && ((entry.object.kind === 'cube' && entry.side === 'top')
        || (entry.object.kind === 'shape' && entry.object.materialRaster));
    const off = document.createElement('canvas');
    off.width = w;
    off.height = h;
    let entryDraws = 0;
    let entryCompile = 0;
    let entryRaster = 0;
    if (entry.side === 'sides') {
      const sideContext = off.getContext('2d');
      sideContext.clearRect(0, 0, w, h);
      drawExtrusionSides(sideContext, entry.sideFaces, camera, entry.object.sideColorMode);
      entryDraws = 1;
    } else if (topMesh) {
      // The mesh is the whole top surface; a base render underneath would add
      // a second, opaque layer the viewport never draws.
      drawTexturedTopMesh(
        off.getContext('2d'),
        entry.object,
        entry,
        camera,
        entry.object.materialRaster,
        entry.object.materialOffsetExpression,
        entry.object.materialHeightExpression,
        1,
      );
    } else if (entry.voxelMesh) {
      const mesh = voxelMeshForObject(entry.object);
      const result = renderMaterialMesh(mesh, {
        world: entry.root,
        camera,
        width: w,
        height: h,
        background: null,
        lighting,
      });
      off.getContext('2d').putImageData(new ImageData(result.data, w, h), 0, 0);
      entryDraws = 1;
    } else if (entry.meshMaterial && entry.material) {
      const mesh = buildBoxMesh(entry.object.size || [100, 100, 100]);
      const result = renderMaterialMesh(mesh, {
        material: entry.material,
        world: entry.root,
        camera,
        width: w,
        height: h,
        background: null,
        lighting,
      });
      off.getContext('2d').putImageData(new ImageData(result.data, w, h), 0, 0);
      entryDraws = 1;
    } else {
      const hasCubeMaterial = entry.object.kind === 'cube'
        && renderMode === 'rendered' && (entry.object.materialScene || entry.object.materialSideScene);
      const scene = hasCubeMaterial
        ? (entry.side === 'top'
          ? (entry.object.materialScene || entry.object.materialSideScene || entry.scene)
          : (entry.object.materialSideScene || entry.object.materialScene || entry.scene))
        : (entry.scene
          || (renderMode === 'rendered' && entry.object.materialScene
            ? entry.object.materialScene
            : entry.object.renderScene));
      const result = renderFrame(scene, {
        camera,
        width: w,
        height: h,
        background: null,
        rootPlacement: entry.root,
        places: objectPartPlacesFor(entry.object) || undefined,
        partOverrides: combinedPartOverridesFor(entry.object),
      });
      const exportContext = off.getContext('2d');
      exportContext.putImageData(new ImageData(result.image.data, w, h), 0, 0);
      entryCompile = result.timings.compile;
      entryRaster = result.timings.raster;
    }
    if (renderMode === 'rendered') {
      if (entry.object.kind !== 'shape' && entry.object.kind !== 'cube' && entry.object.materialRaster) {
        applyMaterialTint(off, entry.object.materialRaster, w, h);
      }
    }
    if (lighting?.enabled) {
      shadeCanvasPlane(off, entry, camera, lighting);
    }
    if (entry.sideFaces?.length) {
      const exportContext = off.getContext('2d');
      exportContext.save();
      exportContext.globalCompositeOperation = 'destination-over';
      // Same colour mode as the viewport pass, or an exported Smooth band keeps
      // an Exact copy underneath its gradients.
      drawExtrusionSides(exportContext, entry.sideFaces, camera, entry.object.sideColorMode);
      exportContext.restore();
    }
    images.push({
      object: entry.object,
      off,
      depth: entry.depth,
      root: entry.root,
      priority: entry.priority,
      side: entry.side,
      sideFaces: entry.sideFaces,
      meshMaterial: entry.meshMaterial === true,
      voxelMesh: entry.voxelMesh === true,
      opacity: objectRenderOpacity(entry.object),
    });
    compileMs += entryCompile;
    rasterMs += entryRaster;
  }
  // The export and the viewport must composite the same fragments, including
  // the per-pixel depth order, or a partially clipped object exports with a
  // different intersection line than the one on screen.
  const compositeStarted = performance.now();
  const composite = compositeEntryCanvases(images, w, h, camera);
  const compositeMs = performance.now() - compositeStarted;
  context.drawImage(composite, 0, 0);
  return {
    canvas: out,
    width: w,
    height: h,
    timings: { compile: compileMs, raster: rasterMs, composite: compositeMs },
  };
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

function sceneFileStem() {
  return String(state.sceneName || 'scene')
    .trim()
    .replace(/[^\w.-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    || 'scene';
}

function exportFileName(options, format) {
  return `${sceneFileStem()}-${options.source}-${options.width}x${options.height}.${EXPORT_FORMATS[format].extension}`;
}

async function supportedVideoCodec(width, height, fps) {
  if (typeof VideoEncoder === 'undefined') return null;
  const bitrate = Math.max(200000, Math.round(width * height * fps * 0.18));
  for (const codec of ['vp09.00.10.08', 'vp8']) {
    try {
      const support = await VideoEncoder.isConfigSupported({
        codec, width, height, bitrate, framerate: fps,
      });
      if (support?.supported) return { codec, bitrate };
    } catch {
      // Try the next codec.
    }
  }
  return null;
}

async function supportedMp4Codec(width, height, fps) {
  if (typeof VideoEncoder === 'undefined') return null;
  const bitrate = Math.max(200000, Math.round(width * height * fps * 0.18));
  // H.264 level 5.1 handles 1720x1960@30; Chrome normalises the codec string
  // and rejects levels too low for the requested dimensions.
  const codecs = ['avc1.640033', 'avc1.4d4033', 'avc1.42003e', 'avc1.64002a', 'avc1.4d402a', 'avc1.42001f'];
  for (const codec of codecs) {
    try {
      const support = await VideoEncoder.isConfigSupported({
        codec, width, height, bitrate, framerate: fps, avc: { format: 'avc' },
      });
      if (support?.supported) return { codec, bitrate };
    } catch {
      // Try the next profile/level.
    }
  }
  return null;
}

function animationMotionValue(options) {
  const motion = String(options.motion || 'play');
  if (motion === 'play') return { mode: 'play', clip: null, cameraClip: null };
  if (motion.startsWith('camera:')) {
    const cameraClip = (state.cameraAnimations || []).find((entry) => entry.id === motion.slice(7)) || null;
    if (cameraClip) return { mode: 'camera', clip: null, cameraClip };
    return { mode: 'play', clip: null, cameraClip: null };
  }
  const clipId = motion.startsWith('clip:') ? motion.slice(5) : motion;
  const clip = state.animations.find((entry) => entry.id === clipId) || null;
  if (clip) return { mode: 'clip', clip, cameraClip: null };
  return { mode: 'play', clip: null, cameraClip: null };
}

async function exportAnimatedScene(options) {
  const formatKey = options.format;
  const format = EXPORT_FORMATS[formatKey];
  if (!format?.animated) throw new Error(`not an animated export format: ${formatKey}`);
  const started = performance.now();
  const w = validExportSize(options.width);
  const h = validExportSize(options.height);
  if (!w || !h) throw new Error(`size must be 1-${MAX_EXPORT_SIZE} px`);
  const fps = clamp(Math.round(Number(options.fps) || 30), 1, 60);
  const rangeStart = Math.max(0, Number(options.rangeStart) || 0);
  let rangeEnd = Number(options.rangeEnd);
  if (!Number.isFinite(rangeEnd)) rangeEnd = rangeStart + 3;
  rangeEnd = Math.max(rangeStart, rangeEnd);
  if (rangeEnd - rangeStart < 1e-6) throw new Error('range end must be greater than range start');
  const frameCount = Math.max(1, Math.ceil((rangeEnd - rangeStart) * fps - 1e-9));
  if (frameCount > 2400) throw new Error('animation export is limited to 2400 frames');
  const source = options.source === 'camera' ? 'camera' : 'orbit';
  const style = options.style === 'editor' ? 'editor' : 'rendered';
  let background = options.background || 'transparent';
  if (formatKey === 'mp4' && background === 'transparent') background = 'white';
  const orbitCamera = source === 'orbit' ? buildOrbitCamera(w, h) : null;
  const motion = animationMotionValue(options);
  const baseCameraRecord = activeCameraRecord() || state.camera;
  // Camera animation in an animated export: an explicit camera clip is used
  // as-is; an object clip with a camera source also layers the active camera's
  // selected clip so authored camera motion is not silently dropped. Play
  // simulation instead reads the runtime camera from renderState each frame.
  const cameraClip = source === 'camera' && motion.mode !== 'play'
    ? (motion.cameraClip
      || (motion.mode === 'clip' ? selectedCameraAnimationClip() : null))
    : null;
  const cameraForTime = (time, playCameraSpec = null) => {
    if (source === 'orbit') return orbitCamera || buildOrbitCamera(w, h);
    if (motion.mode === 'play' && playCameraSpec) {
      return buildCameraObjectCamera(w, h, playCameraSpec);
    }
    if (cameraClip) {
      const sampled = sampleCameraAnimation(
        cameraClip,
        cameraAnimationClipCamera(cameraClip) || baseCameraRecord,
        time,
      );
      return buildCameraObjectCamera(w, h, sampled.camera);
    }
    return buildCameraObjectCamera(w, h, baseCameraRecord);
  };
  const camera = cameraForTime(rangeStart);

  let clipObject = null;
  if (motion.mode === 'clip') {
    const targetId = motion.clip.tracks.find((track) => !track.part)?.target
      || motion.clip.tracks[0]?.target;
    clipObject = state.objects.find((object) => object.id === targetId) || null;
    if (!clipObject) throw new Error(`animation clip ${motion.clip.id} has no scene object target`);
  }
  let playGame = null;
  if (motion.mode === 'play') {
    const { doc } = await serializeSceneDocument();
    const keys = Array.isArray(options.input)
      ? options.input.map(String)
      : (typeof options.input === 'string' && options.input
        ? options.input.split(',').map((key) => key.trim()).filter(Boolean)
        : []);
    playGame = createGame({ scene: doc, input: { keys: new Set(keys) } });
  }
  const codecInfo = formatKey === 'webm'
    ? await supportedVideoCodec(w, h, fps)
    : (formatKey === 'mp4' ? await supportedMp4Codec(w, h, fps) : null);
  if (formatKey === 'webm' && !codecInfo) {
    throw new Error('WebCodecs VideoEncoder is unavailable; export a PNG sequence and run tools/video-encode.mjs to encode externally');
  }
  if (formatKey === 'mp4' && !codecInfo) {
    throw new Error('WebCodecs H.264 encoding is unavailable; export a PNG sequence and run tools/video-encode.mjs with an .mp4 output to encode externally');
  }
  const material = style === 'editor'
    ? null
    : syncMaterialTextureResolution(MAX_EXPORT_TEXTURE_SIDE, { camera, force: true });
  let materialMs = 0;
  if (material) {
    const materialStarted = performance.now();
    await waitForMaterialResolution(material.object, material.target);
    materialMs = performance.now() - materialStarted;
  }
  const bakePrep = prepareBakedForExport(camera, MAX_EXPORT_TEXTURE_SIDE);
  const onProgress = typeof options.onProgress === 'function' ? options.onProgress : null;
  let result = null;
  let gpuSession = null;
  try {
    const sampleFrame = (time) => {
      if (motion.mode === 'clip') {
        const sample = sampleClip(motion.clip, time);
        const tracks = sample.objects.get(clipObject.id) || null;
        const parts = objectPartPlaces(sample, clipObject.id, (part) => partPivotForTrack(clipObject, part));
        const matrix = applyObjectTracks(clipObject.matrix, tracks);
        const opacity = animationOpacity(tracks, clipObject.opacity ?? 1);
        const visible = animationVisible(clipObject.visible !== false);
        const partStates = objectPartStates(sample, clipObject.id);
        state.exportOverride = {
          exclusive: false,
          entries: new Map([[clipObject.id, { matrix, parts, partStates, opacity, visible }]]),
        };
        return null;
      }
      if (motion.mode === 'camera') {
        state.exportOverride = null;
        return null;
      }
      while (playGame.clock + 1e-9 < time) playGame.stepFixed();
      const alpha = clamp(
        (time - (playGame.clock - playGame.fixedStep)) / playGame.fixedStep,
        0, 1,
      );
      const rendered = playGame.renderState(alpha);
      const entries = new Map();
      for (const entity of rendered.entities) {
        entries.set(entity.id, {
          matrix: entity.matrix,
          parts: entity.animation?.parts || null,
          partStates: entity.animation?.partStates || null,
          opacity: entity.opacity,
          visible: entity.visible !== false,
          animation: entity.animation || null,
        });
      }
      state.exportOverride = { exclusive: true, entries };
      return rendered.camera || null;
    };
    const renderAt = (time, session) => {
      const playCameraSpec = sampleFrame(time);
      const frameCamera = cameraForTime(time, playCameraSpec);
      if (session) {
        const frame = session.renderFrame(frameCamera, background);
        if (!frame.ok) {
          const error = new Error(`retained export unavailable: ${frame.reason || 'render'}`);
          error.gpuFallback = true;
          throw error;
        }
        return { canvas: frame.canvas, timings: frame.timings, acceleration: 'webgl2' };
      }
      const rendered = renderExportCanvas({
        source,
        style,
        width: w,
        height: h,
        background,
        camera: frameCamera,
      });
      return { canvas: rendered.canvas, timings: rendered.timings, acceleration: 'cpu' };
    };

    const encodeWith = async (session) => {
      const acceleration = session ? 'webgl2' : 'cpu';
      const prepareMs = session?.prepareMs || 0;
      if (formatKey === 'png-sequence') {
        const zipEntries = {};
        let compileMs = 0;
        let rasterMs = 0;
        let compositeMs = 0;
        for (let index = 0; index < frameCount; index++) {
          const time = rangeStart + index / fps;
          const rendered = renderAt(time, session);
          const blob = await canvasToBlob(rendered.canvas, 'image/png');
          zipEntries[`frame-${String(index).padStart(4, '0')}.png`] = new Uint8Array(await blob.arrayBuffer());
          compileMs += rendered.timings.compile || 0;
          rasterMs += rendered.timings.raster || 0;
          compositeMs += rendered.timings.composite || 0;
          onProgress?.({ index: index + 1, total: frameCount, phase: 'rendering' });
          await yieldToMain();
        }
        onProgress?.({ index: frameCount, total: frameCount, phase: 'packaging' });
        await yieldToMain();
        const zipped = await zipArchive(zipEntries, 6);
        const blob = new Blob([zipped], { type: 'application/zip' });
        return {
          blob,
          width: w,
          height: h,
          format: formatKey,
          mime: format.mime,
          bytes: blob.size,
          background,
          frames: frameCount,
          fps,
          range: [rangeStart, rangeEnd],
          motion: motion.mode === 'clip'
            ? `clip:${motion.clip.id}`
            : (motion.mode === 'camera' ? `camera:${motion.cameraClip.id}` : 'play'),
          cameraClipId: cameraClip?.id || null,
          acceleration,
          timings: {
            compile: compileMs,
            raster: rasterMs,
            composite: compositeMs,
            material: materialMs,
            prepare: prepareMs,
          },
          materialTarget: material?.target || null,
          bakeTargets: bakePrep.targets,
          elapsedMs: performance.now() - started,
          fileName: exportFileName({ ...options, width: w, height: h }, formatKey),
        };
      }
      const chunks = [];
      let encoderError = null;
      let decoderDescription = null;
      let encoder = null;
      try {
        encoder = new VideoEncoder({
          output(chunk, metadata) {
            if (!decoderDescription && metadata?.decoderConfig?.description) {
              const description = metadata.decoderConfig.description;
              decoderDescription = description instanceof ArrayBuffer
                ? new Uint8Array(description)
                : new Uint8Array(description.buffer, description.byteOffset ?? 0, description.byteLength);
            }
            const data = new Uint8Array(chunk.byteLength);
            chunk.copyTo(data);
            chunks.push({
              data,
              timestamp: chunk.timestamp,
              duration: chunk.duration ?? undefined,
              type: chunk.type,
            });
          },
          error(error) { encoderError = error; },
        });
        encoder.configure({
          codec: codecInfo.codec,
          width: w,
          height: h,
          bitrate: codecInfo.bitrate,
          framerate: fps,
          ...(formatKey === 'mp4' ? { avc: { format: 'avc' } } : {}),
        });
        const keyEvery = Math.max(1, Math.round(fps));
        let compileMs = 0;
        let rasterMs = 0;
        let compositeMs = 0;
        for (let index = 0; index < frameCount; index++) {
          if (encoderError) throw encoderError;
          const time = rangeStart + index / fps;
          const rendered = renderAt(time, session);
          compileMs += rendered.timings.compile || 0;
          rasterMs += rendered.timings.raster || 0;
          compositeMs += rendered.timings.composite || 0;
          const frame = new VideoFrame(rendered.canvas, {
            timestamp: Math.round(index * 1_000_000 / fps),
            duration: Math.round(1_000_000 / fps),
          });
          encoder.encode(frame, { keyFrame: index % keyEvery === 0 });
          frame.close();
          onProgress?.({ index: index + 1, total: frameCount, phase: 'rendering' });
          await yieldToMain();
          if (encoder.encodeQueueSize > 16) {
            await new Promise((resolve) => setTimeout(resolve, 0));
          }
        }
        onProgress?.({ index: frameCount, total: frameCount, phase: 'packaging' });
        await encoder.flush();
        encoder.close();
        encoder = null;
        if (encoderError) throw encoderError;
        let bytes;
        if (formatKey === 'mp4') {
          bytes = muxMp4({
            chunks,
            width: w,
            height: h,
            fps,
            description: decoderDescription,
          });
        } else {
          bytes = muxWebM({ chunks, width: w, height: h, fps, codec: codecInfo.codec });
        }
        const blob = new Blob([bytes], { type: format.mime });
        return {
          blob,
          width: w,
          height: h,
          format: formatKey,
          mime: format.mime,
          bytes: blob.size,
          background,
          frames: frameCount,
          fps,
          range: [rangeStart, rangeEnd],
          motion: motion.mode === 'clip'
            ? `clip:${motion.clip.id}`
            : (motion.mode === 'camera' ? `camera:${motion.cameraClip.id}` : 'play'),
          cameraClipId: cameraClip?.id || null,
          codec: codecInfo.codec,
          acceleration,
          timings: {
            compile: compileMs,
            raster: rasterMs,
            composite: compositeMs,
            material: materialMs,
            prepare: prepareMs,
          },
          materialTarget: material?.target || null,
          bakeTargets: bakePrep.targets,
          elapsedMs: performance.now() - started,
          fileName: exportFileName({ ...options, width: w, height: h }, formatKey),
        };
      } finally {
        if (encoder) {
          try { encoder.close(); } catch {}
        }
      }
    };

    onProgress?.({ index: 0, total: frameCount, phase: 'preparing' });
    await yieldToMain();
    gpuSession = await createGpuExportSession({ style, width: w, height: h, camera });
    if (gpuSession) {
      try {
        result = await encodeWith(gpuSession);
      } catch (error) {
        if (error?.gpuFallback) {
          gpuSession.dispose();
          gpuSession = null;
          result = await encodeWith(null);
        } else {
          throw error;
        }
      }
    } else {
      result = await encodeWith(null);
    }
  } finally {
    gpuSession?.dispose();
    state.exportOverride = null;
    bakePrep.restore();
    scheduleMaterialResolutionSync();
  }
  return result;
}

async function exportScene(options) {
  const format = EXPORT_FORMATS[options.format] || EXPORT_FORMATS.png;
  if (format.animated) return exportAnimatedScene({ ...options, format: options.format });
  let background = options.background || 'transparent';
  if (format.mime === 'image/jpeg' && background === 'transparent') background = 'white';
  const started = performance.now();
  const w = validExportSize(options.width);
  const h = validExportSize(options.height);
  if (!w || !h) throw new Error(`size must be 1-${MAX_EXPORT_SIZE} px`);
  const source = options.source === 'camera' ? 'camera' : 'orbit';
  const camera = source === 'camera' ? buildCameraObjectCamera(w, h) : buildOrbitCamera(w, h);
  // Export may request a texture larger than the viewport. The graph editor
  // renders the active material at the requested square size; wait for the
  // preview callback to publish it before rasterising the scene.
  const style = options.style === 'editor' ? 'editor' : 'rendered';
  const material = style === 'editor'
    ? null
    : syncMaterialTextureResolution(MAX_EXPORT_TEXTURE_SIDE, { camera, force: true });
  let materialMs = 0;
  if (material) {
    const materialStarted = performance.now();
    await waitForMaterialResolution(material.object, material.target);
    materialMs = performance.now() - materialStarted;
  }
  const bakePrep = prepareBakedForExport(camera, MAX_EXPORT_TEXTURE_SIDE);
  let rendered;
  let blob = null;
  let gpuSession = null;
  const quality = format.lossless ? undefined : clamp(Number(options.quality) || 0.92, 0.01, 1);
  try {
    gpuSession = await createGpuExportSession({ style, width: w, height: h, camera });
    if (gpuSession) {
      const frame = gpuSession.renderFrame(camera, background);
      if (frame.ok) {
        rendered = {
          canvas: frame.canvas,
          width: w,
          height: h,
          timings: { ...frame.timings, prepare: gpuSession.prepareMs },
          acceleration: 'webgl2',
        };
        // Encode before disposing the WebGL context: losing the context clears
        // its drawing buffer and toBlob would return null.
        blob = await canvasToBlob(rendered.canvas, format.mime, quality);
      } else {
        gpuSession.dispose();
        gpuSession = null;
      }
    }
    if (!rendered) {
      rendered = renderExportCanvas({ ...options, style, source, background, camera });
      rendered.acceleration = 'cpu';
      blob = await canvasToBlob(rendered.canvas, format.mime, quality);
    }
  } finally {
    gpuSession?.dispose();
    bakePrep.restore();
    // Return the graph preview to the viewport budget after the export.
    scheduleMaterialResolutionSync();
  }
  const elapsed = performance.now() - started;
  return {
    blob,
    width: rendered.width,
    height: rendered.height,
    format: options.format || 'png',
    mime: format.mime,
    bytes: blob.size,
    background,
    acceleration: rendered.acceleration || 'cpu',
    timings: { ...rendered.timings, material: materialMs },
    materialTarget: material?.target || null,
    bakeTargets: bakePrep.targets,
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

function preferredExportMotion(source = exportSource?.value || 'orbit') {
  const activeCameraId = state.camera?.id || state.activeCameraId;
  if (source === 'camera') {
    for (const clip of state.cameraAnimations || []) {
      if (!clip?.id) continue;
      if (!activeCameraId || !clip.cameraId || clip.cameraId === activeCameraId) {
        const selected = selectedCameraAnimationClip();
        if (selected && (state.cameraAnimations || []).some((entry) => entry.id === selected.id)) {
          return `camera:${selected.id}`;
        }
        return `camera:${clip.id}`;
      }
    }
  }
  const selected = selectedObject();
  const machine = selected
    ? state.stateMachines.find((entry) => entry.objectId === selected.id)
    : null;
  if (machine || !state.animations.length) return 'play';
  return `clip:${state.animations[0].id}`;
}

function syncExportMotionOptions({ sourceChanged = false } = {}) {
  if (!exportMotion) return;
  const previous = exportMotion.value;
  exportMotion.replaceChildren();
  const play = document.createElement('option');
  play.value = 'play';
  play.textContent = 'Play simulation';
  exportMotion.appendChild(play);
  for (const clip of state.cameraAnimations || []) {
    const option = document.createElement('option');
    option.value = `camera:${clip.id}`;
    option.textContent = `Camera Clip · ${clip.name || clip.id}`;
    exportMotion.appendChild(option);
  }
  for (const clip of state.animations) {
    const option = document.createElement('option');
    option.value = `clip:${clip.id}`;
    option.textContent = `Clip · ${clip.name || clip.id}`;
    exportMotion.appendChild(option);
  }
  const values = [...exportMotion.options].map((option) => option.value);
  const source = exportSource?.value || 'orbit';
  const preferred = preferredExportMotion(source);
  const staleCameraMotion = source !== 'camera' && previous.startsWith('camera:');
  if (sourceChanged || !exportMotionUserSelected || !previous || !values.includes(previous) || staleCameraMotion) {
    exportMotion.value = values.includes(preferred) ? preferred : (values.includes('play') ? 'play' : values[0]);
    if (sourceChanged) exportMotionUserSelected = false;
  } else {
    exportMotion.value = previous;
  }
}

function setDefaultRangeForMotion() {
  if (!exportMotion || !exportRangeStart || !exportRangeEnd) return;
  const value = exportMotion.value;
  if (value.startsWith('camera:')) {
    const clip = (state.cameraAnimations || []).find((entry) => entry.id === value.slice(7));
    if (clip) {
      exportRangeStart.value = '0';
      exportRangeEnd.value = String(Math.max(0.1, Number(cameraAnimationDuration(clip)) || 1));
      return;
    }
  }
  if (value.startsWith('clip:')) {
    const clip = state.animations.find((entry) => entry.id === value.slice(5));
    if (clip) {
      exportRangeStart.value = '0';
      exportRangeEnd.value = String(Math.max(0.1, Number(clip.duration) || 1));
      return;
    }
  }
  exportRangeStart.value = '0';
  exportRangeEnd.value = '3';
}

function exportOptionsFromUI() {
  const format = EXPORT_FORMATS[exportFormat.value] ? exportFormat.value : 'png';
  const width = validExportSize(exportWidth.value);
  const height = validExportSize(exportHeight.value);
  if (!width || !height) throw new Error(`size must be 1-${MAX_EXPORT_SIZE} px`);
  let background = exportBackground.value;
  if ((format === 'jpeg' || format === 'mp4') && background === 'transparent') background = 'white';
  // Older cached pages and test fixtures may not carry the style select; fall
  // back to the current viewport mode rather than throwing on a missing node.
  const style = exportStyle ? exportStyle.value : state.renderMode;
  const base = {
    source: exportSource.value === 'camera' ? 'camera' : 'orbit',
    style: style === 'editor' ? 'editor' : 'rendered',
    width,
    height,
    format,
    quality: clamp(Number(exportQuality.value) / 100, 0.01, 1),
    background,
  };
  if (EXPORT_FORMATS[format].animated) {
    base.motion = exportMotion?.value || 'play';
    base.rangeStart = Math.max(0, Number(exportRangeStart?.value) || 0);
    base.rangeEnd = Math.max(base.rangeStart + 0.01, Number(exportRangeEnd?.value) || 3);
    base.fps = clamp(Math.round(Number(exportFps?.value) || 30), 1, 60);
  }
  return base;
}

function exportDefaultSize(source = 'orbit') {
  const ratio = viewPixelRatio();
  if (source === 'camera') {
    return [
      Math.min(MAX_EXPORT_SIZE, Math.max(1, Math.round(state.camera.resolution[0] * ratio))),
      Math.min(MAX_EXPORT_SIZE, Math.max(1, Math.round(state.camera.resolution[1] * ratio))),
    ];
  }
  return [canvas.width, canvas.height];
}

let exportAspectRatio = null;
let exportAspectLocked = true;

function syncExportAspectLockUI() {
  if (!exportAspectLock) return;
  exportAspectLock.setAttribute('aria-pressed', String(exportAspectLocked));
  const label = exportAspectLocked ? 'Unlock aspect ratio' : 'Lock aspect ratio';
  exportAspectLock.title = label;
  exportAspectLock.setAttribute('aria-label', label);
}

function syncExportAspectRatioFromFields() {
  const width = validExportSize(exportWidth.value);
  const height = validExportSize(exportHeight.value);
  if (width && height) exportAspectRatio = width / height;
}

function syncExportAspectRatioFromPair(edited) {
  if (!exportAspectLocked || !exportWidth || !exportHeight) return;
  if (!exportAspectRatio || !(exportAspectRatio > 0)) syncExportAspectRatioFromFields();
  if (!exportAspectRatio) return;
  if (edited === 'width') {
    const width = validExportSize(exportWidth.value);
    if (!width) return;
    let height = Math.max(1, Math.min(MAX_EXPORT_SIZE, Math.round(width / exportAspectRatio)));
    if (Math.round(width / exportAspectRatio) > MAX_EXPORT_SIZE) {
      const adjusted = Math.max(1, Math.min(MAX_EXPORT_SIZE, Math.round(height * exportAspectRatio)));
      exportWidth.value = String(adjusted);
    }
    exportHeight.value = String(height);
  } else {
    const height = validExportSize(exportHeight.value);
    if (!height) return;
    let width = Math.max(1, Math.min(MAX_EXPORT_SIZE, Math.round(height * exportAspectRatio)));
    if (Math.round(height * exportAspectRatio) > MAX_EXPORT_SIZE) {
      const adjusted = Math.max(1, Math.min(MAX_EXPORT_SIZE, Math.round(width / exportAspectRatio)));
      exportHeight.value = String(adjusted);
    }
    exportWidth.value = String(width);
  }
}

function syncExportSettings({ resetSize = false, sourceChanged = false } = {}) {
  const format = EXPORT_FORMATS[exportFormat.value] ? exportFormat.value : 'png';
  const formatInfo = EXPORT_FORMATS[format];
  const animated = Boolean(formatInfo.animated);
  if (exportTitle) exportTitle.textContent = animated ? 'Export animation' : 'Export image';
  const supportsAlpha = format !== 'jpeg' && format !== 'mp4';
  const transparentOption = exportBackground.querySelector('option[value="transparent"]');
  if (transparentOption) transparentOption.disabled = !supportsAlpha;
  if (!supportsAlpha && exportBackground.value === 'transparent') exportBackground.value = 'white';
  exportQualityRow.hidden = format === 'png' || animated;
  if (exportMotionRow) exportMotionRow.hidden = !animated;
  if (exportRangeRow) exportRangeRow.hidden = !animated;
  if (exportFpsRow) exportFpsRow.hidden = !animated;
  if (animated) syncExportMotionOptions();
  exportQualityOutput.textContent = `${Math.round(Number(exportQuality.value))}%`;
  if (sourceChanged || resetSize) {
    const [defaultWidth, defaultHeight] = exportDefaultSize(
      exportSource.value === 'camera' ? 'camera' : 'orbit',
    );
    exportWidth.value = String(defaultWidth);
    exportHeight.value = String(defaultHeight);
    exportAspectRatio = defaultWidth / Math.max(1, defaultHeight);
  }
  const width = validExportSize(exportWidth.value);
  const height = validExportSize(exportHeight.value);
  exportMeta.classList.remove('error');
  if (animated) {
    const start = Math.max(0, Number(exportRangeStart?.value) || 0);
    const end = Math.max(start, Number(exportRangeEnd?.value) || 3);
    const fps = clamp(Math.round(Number(exportFps?.value) || 30), 1, 60);
    const frames = Math.max(1, Math.ceil((end - start) * fps - 1e-9));
    exportMeta.textContent = `${formatInfo.label} · ${width || '?'} × ${height || '?'} · ` +
      `${frames} frame${frames === 1 ? '' : 's'} at ${fps} fps`;
    return;
  }
  exportMeta.textContent = `${formatInfo.label} · ${width || '?'} × ${height || '?'} · ` +
    `${formatInfo.lossless ? 'lossless' : `${Math.round(Number(exportQuality.value))}% quality`}`;
}

function openExportPanel() {
  if (state.modal) confirmModal();
  syncExportAspectLockUI();
  const previousSource = exportSource.value;
  exportSource.value = state.view.mode === 'camera' ? 'camera' : 'orbit';
  if (exportStyle) exportStyle.value = state.renderMode;
  const previousMotion = exportMotion?.value || '';
  syncExportMotionOptions({ sourceChanged: previousSource !== exportSource.value });
  if (!previousMotion || exportMotion.value !== previousMotion) setDefaultRangeForMotion();
  syncExportSettings({ sourceChanged: true });
  exportBackdrop.hidden = false;
  exportRunButton.disabled = false;
  exportRunButton.textContent = 'Export';
  exportOpenButton.setAttribute('aria-expanded', 'true');
  if (EXPORT_FORMATS[exportFormat.value]?.animated) {
    exportRangeStart?.focus();
  } else {
    exportWidth.focus();
    exportWidth.select();
  }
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
  const formatInfo = EXPORT_FORMATS[options.format];
  if (formatInfo.animated) {
    const frames = Math.max(1, Math.ceil((options.rangeEnd - options.rangeStart) * options.fps - 1e-9));
    exportMeta.textContent = `Rendering ${frames} frame${frames === 1 ? '' : 's'} at ${options.width} × ${options.height}…`;
  } else {
    exportMeta.textContent = `Rendering ${options.width} × ${options.height}…`;
  }
  await nextFrame();
  try {
    const result = await exportScene({
      ...options,
      onProgress: ({ index, total, phase }) => {
        const prefix = phase === 'packaging'
          ? 'Packaging'
          : (phase === 'preparing' ? 'Preparing' : 'Rendering');
        exportMeta.textContent = `${prefix} ${index} / ${total} frame${total === 1 ? '' : 's'} at ${options.width} × ${options.height}…`;
      },
    });
    downloadBlob(result.blob, result.fileName);
    badgeEl.textContent = `exported ${result.width}×${result.height} ` +
      `${EXPORT_FORMATS[result.format].label} · ${formatBytes(result.bytes)}` +
      (result.frames ? ` · ${result.frames} frames` : '');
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
  scheduleMaterialResolutionSync();
  fullRenderRequest(state, render);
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
    const toEyeDirection = [ax * sign, ay * sign, az * sign];
    const forward = [-toEyeDirection[0], -toEyeDirection[1], -toEyeDirection[2]];
    const up = Math.abs(forward[1]) > 0.999
      ? (forward[1] < 0 ? [0, 0, 1] : [0, 0, -1])
      : [0, 1, 0];
    const targetMatrix = M4.invert(M4.lookAt(toPosition, center, up));
    const historyBefore = captureHistorySnapshot();
    const fromQuat = quatFromMatrix(from);
    const toQuat = quatFromMatrix(targetMatrix);
    const fromDirection = normalize3(fromVector);
    animateViewSnap((t) => {
      const direction = slerpDirection(fromDirection, toEyeDirection, t);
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
  // Endpoints are painted farthest-to-nearest, so the last painted (and
  // visible) ball among overlapping circles has the smallest view z. Centre
  // distance alone picks the opposite end of a nearly end-on axis whenever the
  // hidden ball's centre is a little closer to the pointer.
  let covering = null;
  let nearest = null;
  for (const hit of gizmoHits) {
    const distance = Math.hypot(hit.x - x, hit.y - y);
    if (distance > hit.radius) continue;
    if (!nearest || distance < nearest.distance - 0.1
      || (Math.abs(distance - nearest.distance) <= 0.1 && hit.z < nearest.hit.z)) {
      nearest = { hit, distance };
    }
    if (distance <= (hit.visualRadius ?? hit.radius) + 0.75) {
      if (!covering || hit.z < covering.hit.z - 1e-6
        || (Math.abs(hit.z - covering.hit.z) <= 1e-6 && distance < covering.distance)) {
        covering = { hit, distance };
      }
    }
  }
  return covering?.hit || nearest?.hit || null;
}

function drawAxisOriginMarker() {
  if (!state.axisOrigin) return;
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
  // Painter's order for the orientation icon: farthest first, nearest last.
  // The near ball must be the one whose fill/outline is visible on top.
  endpoints.sort((a, b) => b.z - a.z);

  ctx.beginPath();
  ctx.arc(cx, cy, radius + 7, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(13,14,16,0.30)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,0.06)';
  ctx.lineWidth = 1;
  ctx.stroke();

  gizmoHits = [];
  for (const endpoint of endpoints) {
    const hovered = gizmoHover && gizmoHover.ai === endpoint.ai && gizmoHover.sign === endpoint.sign;
    // Draw each arm immediately before its own ball, in the same depth order.
    // Painting every arm first and every ball afterwards let a near ball cover
    // a far arm while a far ball still covered a near arm, which broke the
    // simulated 3D layering of the icon.
    const alpha = endpoint.sign > 0 ? 0.78 : 0.24;
    ctx.strokeStyle = endpoint.definition.color;
    ctx.globalAlpha = hovered ? 1 : alpha;
    ctx.lineWidth = hovered ? 2 : (endpoint.sign > 0 ? 1.5 : 1);
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(endpoint.x, endpoint.y);
    ctx.stroke();
    ctx.globalAlpha = 1;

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
      z: endpoint.z,
      visualRadius: ball,
      radius: ball + 6,
    });
  }
}

/**
 * Project one world-space segment to screen endpoints, clipped to the near
 * plane. Grid and axis batches call this directly instead of `strokeWorldLine`
 * so one stroke per alpha bucket replaces ~2000 individual Canvas strokes per
 * frame (the camera-view Play grid measured 24.6 ms of paint at DPR 2).
 */
function projectScreenSegment(a, b, camera, region, offsetPx, out) {
  const v = camera.view;
  let ax = v[0] * a[0] + v[4] * a[1] + v[8] * a[2] + v[12];
  let ay = v[1] * a[0] + v[5] * a[1] + v[9] * a[2] + v[13];
  let az = v[2] * a[0] + v[6] * a[1] + v[10] * a[2] + v[14];
  let bx = v[0] * b[0] + v[4] * b[1] + v[8] * b[2] + v[12];
  let by = v[1] * b[0] + v[5] * b[1] + v[9] * b[2] + v[13];
  let bz = v[2] * b[0] + v[6] * b[1] + v[10] * b[2] + v[14];
  if (camera.nearClip !== false) {
    const clipZ = camera.near + 1e-6;
    if (az <= clipZ && bz <= clipZ) return false;
    if (az <= clipZ) {
      const t = (clipZ - az) / (bz - az);
      ax += (bx - ax) * t;
      ay += (by - ay) * t;
      az = clipZ;
    } else if (bz <= clipZ) {
      const t = (clipZ - bz) / (az - bz);
      bx += (ax - bx) * t;
      by += (ay - by) * t;
      bz = clipZ;
    }
  }
  const p0 = camera.projectView(ax, ay, az);
  const p1 = camera.projectView(bx, by, bz);
  if (!Number.isFinite(p0[0]) || !Number.isFinite(p0[1])
    || !Number.isFinite(p1[0]) || !Number.isFinite(p1[1])) return false;
  const sx = region.w / Math.max(1, camera.width);
  const sy = region.h / Math.max(1, camera.height);
  let x0 = region.x + p0[0] * sx;
  let y0 = region.y + p0[1] * sy;
  let x1 = region.x + p1[0] * sx;
  let y1 = region.y + p1[1] * sy;
  if (offsetPx) {
    if (x0 > x1 + 1e-6 || (Math.abs(x0 - x1) <= 1e-6 && y0 > y1)) {
      let swap = x0; x0 = x1; x1 = swap;
      swap = y0; y0 = y1; y1 = swap;
    }
    const dx = x1 - x0;
    const dy = y1 - y0;
    const length = Math.hypot(dx, dy);
    if (length > 1e-6) {
      const nx = (-dy / length) * offsetPx;
      const ny = (dx / length) * offsetPx;
      x0 += nx; x1 += nx;
      y0 += ny; y1 += ny;
    }
  }
  out.push(x0, y0, x1, y1);
  return true;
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

  const parsedColors = new Map();
  const rgbaParts = (color) => {
    let parsed = parsedColors.get(color);
    if (parsed) return parsed;
    const match = /rgba?\(([^)]+)\)/.exec(color);
    if (!match) parsed = { rgb: [210, 220, 255], alpha: 1 };
    else {
      const values = match[1].split(',').map(Number);
      parsed = { rgb: values.slice(0, 3), alpha: values[3] ?? 1 };
    }
    parsedColors.set(color, parsed);
    return parsed;
  };
  // Quantised alpha buckets batch the whole lattice into a handful of strokes.
  const gridBatches = new Map();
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
    const lineWidth = ctx2d.lineWidth;
    // Canvas linear gradients collapse when their endpoints project far outside
    // the viewport, which silently removes the whole lattice at some camera
    // angles. Constant-alpha pieces are deterministic at every camera angle;
    // bucket them by quantised alpha so Canvas strokes the whole lattice in
    // ~20 batches instead of ~1800 separate paths.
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
      const finalAlpha = alpha * alphaScale * profile;
      if (finalAlpha < 0.003) continue;
      const quant = Math.max(1, Math.round(finalAlpha * 40)) / 40;
      const key = `${rgb[0]},${rgb[1]},${rgb[2]}|${quant}|${lineWidth}`;
      let batch = gridBatches.get(key);
      if (!batch) {
        batch = { rgb, alpha: quant, lineWidth, segments: [] };
        gridBatches.set(key, batch);
      }
      projectScreenSegment(p0, p1, camera, region, offset, batch.segments);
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

  for (const batch of gridBatches.values()) {
    if (!batch.segments.length) continue;
    ctx2d.lineWidth = batch.lineWidth;
    ctx2d.strokeStyle = `rgba(${batch.rgb[0]},${batch.rgb[1]},${batch.rgb[2]},${batch.alpha})`;
    ctx2d.beginPath();
    for (let index = 0; index < batch.segments.length; index += 4) {
      ctx2d.moveTo(batch.segments[index], batch.segments[index + 1]);
      ctx2d.lineTo(batch.segments[index + 2], batch.segments[index + 3]);
    }
    ctx2d.stroke();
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
    const axisBatches = new Map();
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
        // Batch quantised alpha into one path per bucket: 6 half-axes x 48
        // strokes was ~288 Canvas paths per frame during camera drags.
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
          const finalAlpha = alpha * profile;
          if (finalAlpha < 0.003) continue;
          const quant = Math.max(1, Math.round(finalAlpha * 40)) / 40;
          const key = `${rgb[0]},${rgb[1]},${rgb[2]}|${quant}`;
          let batch = axisBatches.get(key);
          if (!batch) {
            batch = { rgb, alpha: quant, segments: [] };
            axisBatches.set(key, batch);
          }
          projectScreenSegment(w0, w1, camera, region, 0, batch.segments);
        }
      }
      state.axisDebug.push({ direction, length, mid: origin });
      const color = `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${alpha})`;
      if (length < 7) {
        state.axisMarkers.push({ color, x: origin[0], y: origin[1] });
      }
    }
    for (const batch of axisBatches.values()) {
      if (!batch.segments.length) continue;
      ctx2d.lineWidth = 1.55;
      ctx2d.strokeStyle = `rgba(${batch.rgb[0]},${batch.rgb[1]},${batch.rgb[2]},${batch.alpha})`;
      ctx2d.beginPath();
      for (let index = 0; index < batch.segments.length; index += 4) {
        ctx2d.moveTo(batch.segments[index], batch.segments[index + 1]);
        ctx2d.lineTo(batch.segments[index + 2], batch.segments[index + 3]);
      }
      ctx2d.stroke();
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

function playVolumeWorld(entry) {
  const object = entry.objectId
    ? state.objects.find((candidate) => candidate.id === entry.objectId)
    : null;
  const position = Array.isArray(entry.position) ? entry.position.slice(0, 3) : [0, 0, 0];
  let size = Array.isArray(entry.size) ? entry.size.slice(0, 3) : [1, 1, 1];
  if (object) {
    const transform = decompose(object.matrix);
    position[0] += transform.position[0];
    position[1] += transform.position[1];
    position[2] += transform.position[2];
    const auto = Math.abs(size[0] - 1) < 1e-9
      && Math.abs(size[1] - 1) < 1e-9
      && Math.abs(size[2] - 1) < 1e-9;
    if (auto) {
      const extent = Array.isArray(object.size) ? object.size : [100, 100, 100];
      size = [
        Math.max(1, Math.abs((extent[0] || 100) * transform.scale[0])),
        Math.max(1, Math.abs((extent[1] || 100) * transform.scale[1])),
        Math.max(1, Math.abs((extent[2] || 100) * transform.scale[2])),
      ];
    }
  }
  if (entry.shape === 'capsule') {
    size = [entry.radius * 2, entry.height, entry.radius * 2];
  }
  if (entry.shape === 'plane') size = [Math.max(40, size[0] || 200), 0.5, Math.max(40, size[2] || 200)];
  return { center: position, size };
}

function drawPlayVolume(entry, color, label, camera, region) {
  const { center, size } = playVolumeWorld(entry);
  const half = size.map((value) => Math.max(0.5, value) / 2);
  const corners = [
    [-1, -1, -1], [1, -1, -1], [1, 1, -1], [-1, 1, -1],
    [-1, -1, 1], [1, -1, 1], [1, 1, 1], [-1, 1, 1],
  ].map(([x, y, z]) => [
    center[0] + x * half[0],
    center[1] + y * half[1],
    center[2] + z * half[2],
  ]);
  const projected = corners.map((point) => {
    const pixel = projectWorld(point, M4.identity(), camera);
    return pixel ? toScreen(pixel, region, camera) : null;
  });
  if (projected.some((point) => !point)) return;
  ctx2d.save();
  ctx2d.strokeStyle = color;
  ctx2d.lineWidth = 1.2;
  ctx2d.setLineDash([5, 4]);
  ctx2d.globalAlpha = 0.85;
  const edges = [
    [0, 1], [1, 2], [2, 3], [3, 0],
    [4, 5], [5, 6], [6, 7], [7, 4],
    [0, 4], [1, 5], [2, 6], [3, 7],
  ];
  ctx2d.beginPath();
  for (const [a, b] of edges) {
    ctx2d.moveTo(projected[a][0], projected[a][1]);
    ctx2d.lineTo(projected[b][0], projected[b][1]);
  }
  ctx2d.stroke();
  ctx2d.setLineDash([]);
  if (label) {
    const top = projected.reduce((best, point) => (point[1] < best[1] ? point : best), projected[0]);
    ctx2d.globalAlpha = 0.95;
    ctx2d.fillStyle = color;
    ctx2d.font = '10px ui-sans-serif, system-ui, sans-serif';
    ctx2d.fillText(label, top[0] + 5, top[1] - 5);
  }
  ctx2d.restore();
}

function drawCollisionOverlays(camera, region) {
  if (state.playback?.active) return;
  const occlusionEntries = state.xrayOutlines === false ? sceneEntriesForCamera(camera) : null;
  const hidden = (entry) => {
    if (!occlusionEntries) return false;
    return worldPointOccluded(playVolumeWorld(entry).center, camera, occlusionEntries);
  };
  for (const collider of state.colliders) {
    if (!hidden(collider)) drawPlayVolume(collider, '#63e0c0', '', camera, region);
  }
  for (const trigger of state.triggers) {
    if (!hidden(trigger)) drawPlayVolume(trigger, '#ffb347', trigger.name || 'Trigger', camera, region);
  }
}

/**
 * Whether an editor object outline should be hidden behind walls. Only used
 * when the X-ray outlines setting is off: the object's screen-centre ray is
 * tested against every opaque entry in the same or a higher priority group.
 */
function outlineOccluded(object, camera, entries) {
  if (!entries) return false;
  const target = entries.find((entry) => entry.object.id === object.id);
  if (!target) return false;
  const center = objectCenter(object);
  const point = projectWorld(center, M4.identity(), camera);
  if (!point) return false;
  const screen = toScreen(point, { x: 0, y: 0, w: canvas.width, h: canvas.height }, camera);
  const ray = camera.rayFromScreen(screen[0], screen[1]);
  const targetBox = entryBoxDepth(target, camera);
  const targetT = targetBox
    ? boxEntryRayT(targetBox, ray)
    : planeRayT(entryViewPlane(target.root, camera), ray.origin, ray.direction);
  if (targetT == null) return false;
  const priority = Number(target.priority) || 0;
  for (const entry of entries) {
    if (entry.object.id === object.id) continue;
    const entryPriority = Number(entry.priority) || 0;
    if (entryPriority < priority) continue;
    const box = entryBoxDepth(entry, camera);
    let t = null;
    if (box) {
      t = boxEntryRayT(box, ray);
    } else {
      t = planeRayT(entryViewPlane(entry.root, camera), ray.origin, ray.direction);
      if (t != null) {
        const rect = projectedObjectRect(entry.object, camera, canvas.width, canvas.height, entry.object.animationPadding);
        if (!rect || screen[0] < rect.minX || screen[0] > rect.maxX || screen[1] < rect.minY || screen[1] > rect.maxY) t = null;
      }
    }
    if (t == null) continue;
    if (entryPriority > priority) return true;
    if (entryPriority === priority && t < targetT - 0.01) return true;
  }
  return false;
}

function worldPointOccluded(point, camera, entries) {
  const projected = projectWorld(point, M4.identity(), camera);
  if (!projected) return false;
  const screen = toScreen(projected, { x: 0, y: 0, w: canvas.width, h: canvas.height }, camera);
  const ray = camera.rayFromScreen(screen[0], screen[1]);
  for (const entry of entries) {
    const box = entryBoxDepth(entry, camera);
    if (box) {
      if (boxEntryRayT(box, ray) != null) return true;
      continue;
    }
    const t = planeRayT(entryViewPlane(entry.root, camera), ray.origin, ray.direction);
    if (t == null) continue;
    const rect = projectedObjectRect(entry.object, camera, canvas.width, canvas.height, entry.object.animationPadding);
    if (rect && screen[0] >= rect.minX && screen[0] <= rect.maxX && screen[1] >= rect.minY && screen[1] <= rect.maxY) return true;
  }
  return false;
}

function drawPageOutlines(camera, region) {
  const occlusionEntries = state.xrayOutlines === false ? sceneEntriesForCamera(camera) : null;
  for (const object of visibleObjects()) {
    if (occlusionEntries && outlineOccluded(object, camera, occlusionEntries)) continue;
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

function cameraDisplayMatrix(record) {
  if (!record) return state.camera.matrix;
  const selected = cameraSelected() && record.id === (state.selected?.id || state.activeCameraId);
  if (selected && state.cameraAnimationPreviewActive && state.cameraAnimationPreview) {
    return state.cameraAnimationPreview.matrix;
  }
  if (state.playback?.active) {
    const runtime = state.playback.renderState;
    if (record.id === state.activeCameraId && runtime?.camera?.matrix
      && (runtime.cameraAttached || runtime.cameraAnimation)) {
      return runtime.camera.matrix;
    }
    return record.matrix;
  }
  const attached = cameraEffectiveAttachmentMatrix(record);
  return attached || record.matrix;
}

function cameraDisplayLens(record) {
  if (!record) return state.camera;
  const selected = cameraSelected() && record.id === (state.selected?.id || state.activeCameraId);
  if (selected && state.cameraAnimationPreviewActive && state.cameraAnimationPreview) {
    return state.cameraAnimationPreview;
  }
  return record;
}

function matricesDiffer(a, b, tolerance = 1e-4) {
  if (!Array.isArray(a) || !Array.isArray(b)) return true;
  for (let index = 0; index < 16; index++) {
    if (Math.abs(Number(a[index]) - Number(b[index])) > tolerance) return true;
  }
  return false;
}

function drawCameraFrustum(camera, region, matrix, fov, resolution, style) {
  const position = positionOf(matrix);
  const right = normalize3([matrix[0], matrix[1], matrix[2]]);
  const up = normalize3([matrix[4], matrix[5], matrix[6]]);
  const forward = normalize3([matrix[8], matrix[9], matrix[10]]);
  const depth = Math.max(state.sceneRadius * 0.28, 24);
  const halfH = depth * Math.tan(rad(Number(fov) || 48) / 2);
  const resolutionList = Array.isArray(resolution) && resolution.length >= 2 ? resolution : [1280, 960];
  const halfW = halfH * (resolutionList[0] / Math.max(resolutionList[1], 1));
  const corners = [
    [1, 1], [1, -1], [-1, -1], [-1, 1],
  ].map(([sx, sy]) => [
    position[0] + forward[0] * depth + right[0] * halfW * sx + up[0] * halfH * sy,
    position[1] + forward[1] * depth + right[1] * halfW * sx + up[1] * halfH * sy,
    position[2] + forward[2] * depth + right[2] * halfW * sx + up[2] * halfH * sy,
  ]);
  const apex = projectWorld(position, M4.identity(), camera);
  const projected = corners.map((point) => projectWorld(point, M4.identity(), camera));
  if (!apex || projected.some((point) => !point)) return null;
  const a = toScreen(apex, region, camera);
  const p = projected.map((point) => toScreen(point, region, camera));
  ctx2d.save();
  ctx2d.strokeStyle = style.stroke;
  ctx2d.lineWidth = style.lineWidth;
  ctx2d.globalAlpha = style.alpha ?? 1;
  if (style.dashed) ctx2d.setLineDash([5, 4]);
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
  ctx2d.setLineDash([]);
  ctx2d.fillStyle = style.fill;
  if (style.dashed) {
    ctx2d.beginPath();
    ctx2d.arc(a[0], a[1], 4, 0, Math.PI * 2);
    ctx2d.fill();
  } else {
    ctx2d.fillRect(a[0] - 3, a[1] - 3, 6, 6);
  }
  ctx2d.restore();
  return a;
}

function drawCameraObjects(camera, region) {
  const records = cameraRecords();
  const occlusionEntries = state.xrayOutlines === false ? sceneEntriesForCamera(camera) : null;
  const inCameraView = state.view.mode === 'camera';
  const selectedId = cameraSelected() ? (state.selected?.id || state.activeCameraId) : null;
  const debug = [];
  const ordered = records.slice().sort((a, b) => {
    const aSelected = a.id === selectedId ? 1 : 0;
    const bSelected = b.id === selectedId ? 1 : 0;
    return aSelected - bSelected;
  });
  for (const record of ordered) {
    const selected = record.id === selectedId;
    const active = record.id === state.activeCameraId;
    const matrix = cameraDisplayMatrix(record);
    const lens = cameraDisplayLens(record);
    const ghost = Boolean(selected && state.cameraAnimationPreviewActive
      && matricesDiffer(matrix, record.matrix));
    if (occlusionEntries && worldPointOccluded(positionOf(matrix), camera, occlusionEntries)) {
      debug.push({ id: record.id, active, selected, screen: null, matrix: matrix.slice(), authoredMatrix: record.matrix.slice(), ghost, occluded: true });
      continue;
    }
    let screen = null;
    const shouldDrawPrimary = !(inCameraView && selected);
    if (shouldDrawPrimary) {
      const apex = projectWorld(positionOf(matrix), M4.identity(), camera);
      screen = apex ? toScreen(apex, region, camera) : null;
      drawCameraFrustum(camera, region, matrix, lens.fov, record.resolution,
        selected
          ? { stroke: '#5b8cff', fill: '#5b8cff', lineWidth: 1.5, alpha: 1 }
          : { stroke: 'rgba(201,168,91,0.55)', fill: 'rgba(201,168,91,0.85)', lineWidth: 1, alpha: 0.9 });
      if (selected && screen) {
        ctx2d.save();
        ctx2d.fillStyle = 'rgba(210,220,255,0.92)';
        ctx2d.font = '10px ui-sans-serif, system-ui, sans-serif';
        ctx2d.fillText(record.name || record.id || 'Camera', screen[0] + 7, screen[1] - 7);
        ctx2d.restore();
      }
    }
    if (ghost) {
      const ghostScreen = drawCameraFrustum(camera, region, record.matrix, record.fov, record.resolution, {
        stroke: 'rgba(190,200,220,0.42)',
        fill: 'rgba(190,200,220,0.55)',
        lineWidth: 1,
        alpha: 0.9,
        dashed: true,
      });
      if (!screen && ghostScreen) screen = ghostScreen;
    }
    debug.push({
      id: record.id,
      active,
      selected,
      screen,
      matrix: matrix.slice(),
      authoredMatrix: record.matrix.slice(),
      ghost,
    });
  }
  state.cameraDebug = debug;
}

function cameraAtClientPoint(clientX, clientY) {
  if (!state.lastCamera || !state.lastRegion) return null;
  const rect = canvas.getBoundingClientRect();
  const scale = canvasCssScale();
  const cssX = (clientX - rect.left) * scale.x;
  const cssY = (clientY - rect.top) * scale.y;
  const camera = state.lastCamera;
  const region = state.lastRegion;
  const hitRadius = 16 * Math.max(scale.x, scale.y);
  let best = null;
  for (const record of cameraRecords()) {
    const matrix = cameraDisplayMatrix(record);
    const point = projectWorld(positionOf(matrix), M4.identity(), camera);
    if (!point) continue;
    const screen = toScreen(point, region, camera);
    const distance = Math.hypot(screen[0] - cssX, screen[1] - cssY);
    if (distance >= hitRadius) continue;
    if (!best || distance < best.distance || (distance === best.distance && record.id === state.activeCameraId)) {
      best = { record, distance };
    }
  }
  return best?.record || null;
}


// --- keyframe part highlight and motion trajectory --------------------------
//
// Selecting a keyframe in the Timeline box-highlights the part it drives (not
// just the whole object) and draws the path that part's reference point traces
// across the clip. Position tracks trace the shape centre; rotation and scale
// trace the farthest bounds corner so the rotation arc / scale expansion is
// visible even when the pivot itself does not translate.

function placeMatrices2x3(places) {
  const out = {};
  for (const [part, matrix] of Object.entries(places || {})) {
    if (!matrix) continue;
    out[part] = [matrix[0], matrix[1], matrix[4], matrix[5], matrix[12], matrix[13]];
  }
  return out;
}

function isRenderTreeNode(node) {
  return Boolean(node && (node.kind === 'group' || node.kind === 'shape'
    || node.kind === 'image' || node.kind === 'text'));
}

/**
 * User-space bounds of a named part under the supplied 4x4 part places.
 * Reads node.local so the live render tree is never mutated by overlay code.
 */
function partUserBoundsAt(object, targetPart, places) {
  const scene = object?.scene || object?.renderScene;
  if (!scene || !targetPart) return null;
  const deltas = placeMatrices2x3(places);
  let found = false;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const walk = (node, parentMatrix, parentKey, inside) => {
    if (!isRenderTreeNode(node)) return;
    const key = partKey(node);
    const delta = key && key !== parentKey ? deltas[key] : null;
    const local = node.local || M2.identity();
    const matrix = delta
      ? M2.multiply(M2.multiply(parentMatrix, delta), local)
      : M2.multiply(parentMatrix, local);
    let insideNow = inside;
    if (!found && key && key !== parentKey && key === targetPart) {
      found = true;
      insideNow = true;
    }
    const visualBounds = insideNow ? visualNodeBounds(node) : null;
    if (visualBounds) {
      const [x0, y0, x1, y1] = visualBounds;
      for (const [x, y] of [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]) {
        const [px, py] = M2.apply(matrix, x, y);
        if (px < minX) minX = px;
        if (px > maxX) maxX = px;
        if (py < minY) minY = py;
        if (py > maxY) maxY = py;
      }
    }
    for (const child of node.children || []) {
      walk(child, matrix, key || parentKey, insideNow);
    }
  };
  const root = scene.rootMatrix || scene.matrix || M2.identity();
  for (const child of scene.children || []) walk(child, root, null, false);
  return found && Number.isFinite(minX) ? [minX, minY, maxX, maxY] : null;
}

function keyframeReferencePoint(bounds, property) {
  const [x0, y0, x1, y1] = bounds;
  if (property === 'rotation' || property === 'scale') {
    const corners = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
    let best = corners[0];
    let bestDistance = -1;
    for (const corner of corners) {
      const distance = Math.hypot(corner[0], corner[1]);
      if (distance > bestDistance) {
        bestDistance = distance;
        best = corner;
      }
    }
    return best;
  }
  return [(x0 + x1) / 2, (y0 + y1) / 2];
}

function objectUsesDocumentPlane(object) {
  return Boolean(object?.doc)
    && (object.kind === 'svg' || object.kind === 'shape' || object.kind === 'raster');
}

function objectLocalReferenceDims(object) {
  if (object?.kind === 'cube' || object?.kind === 'extrusion' || object?.kind === 'voxel') {
    const [w, h] = object.size || [100, 100];
    const depth = object.kind === 'extrusion'
      ? (Number(object.depth) || 1)
      : (Number(object.size?.[2]) || 100);
    return [Number(w) || 100, Number(h) || 100, depth];
  }
  const [uw, uh] = object?.size || [100, 100];
  return [Number(uw) || 100, Number(uh) || 100, 0];
}

function sampleKeyframeTarget(object, camera, clip, time, part, property) {
  const sample = sampleClip(clip, time);
  const pose = applyObjectTracks(object.matrix, sample.objects.get(object.id) || null);
  const places = combinePartPlaces4x4(authoredPartDeltas(object), objectPartPlaces(sample, object.id, (part) => partPivotForTrack(object, part)));
  if (!objectUsesDocumentPlane(object)) {
    // Cubes, extrusions and voxels have no 2D user plane. Trace their local
    // centre (position) or far corner (rotation/scale) through the object pose
    // so paths and keyframe nodes work for every object kind, not just SVGs.
    const [w, h, d] = objectLocalReferenceDims(object);
    const reference = (property === 'rotation' || property === 'scale')
      ? [w / 2, h / 2, d / 2]
      : [0, 0, 0];
    const root = objectDisplayMatrix(object, camera, pose);
    const projected = projectWorld(reference, root, camera);
    return {
      bounds: [-w / 2, -h / 2, w / 2, h / 2],
      root,
      reference,
      projected,
      local: true,
      depth: d,
    };
  }
  let bounds;
  if (part) bounds = partUserBoundsAt(object, part, places);
  else {
    const [uw, uh] = object.size || [100, 100];
    bounds = [0, 0, uw, uh];
  }
  if (!bounds) return null;
  const reference = keyframeReferencePoint(bounds, property);
  const root = M4.multiply(objectDisplayMatrix(object, camera, pose), artworkPlacement(object.doc));
  const projected = projectWorld([reference[0], reference[1], 0], root, camera);
  return {
    bounds,
    root,
    reference,
    projected,
  };
}

function toScreenSafe(projected, region, camera) {
  if (!projected) return null;
  const screen = toScreen(projected, region, camera);
  return Number.isFinite(screen[0]) && Number.isFinite(screen[1]) ? screen : null;
}

function quadScreenPoints(root, bounds, camera, region) {
  const [x0, y0, x1, y1] = bounds;
  const corners = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
  const points = [];
  for (const [x, y] of corners) {
    const projected = projectWorld([x, y, 0], root, camera);
    const screen = toScreenSafe(projected, region, camera);
    if (!screen) return null;
    points.push(screen);
  }
  return points;
}

function drawDiamondPath(x, y, radius) {
  ctx2d.beginPath();
  ctx2d.moveTo(x, y - radius);
  ctx2d.lineTo(x + radius, y);
  ctx2d.lineTo(x, y + radius);
  ctx2d.lineTo(x - radius, y);
  ctx2d.closePath();
}

function overlayObjectClip(object) {
  if (!object) return null;
  const hasTracks = (clip) => (clip?.tracks || []).some((track) => track.target === object.id
    && Array.isArray(track.keys) && track.keys.length > 0);
  const selected = selectedTimelineClip();
  if (!cameraTimelineMode() && selected && hasTracks(selected)) return selected;
  return state.animations.find(hasTracks) || null;
}

function overlayKeyTimes(tracks) {
  const times = new Map();
  for (const track of tracks || []) {
    for (const key of track.keys || []) {
      const time = Math.max(0, Number(key.time) || 0);
      const keyed = Math.round(time * 1e5) / 1e5;
      if (!times.has(keyed)) times.set(keyed, time);
    }
  }
  return [...times.values()].sort((a, b) => a - b);
}

function drawScreenMotionPath(screenPoints) {
  let pathLength = 0;
  for (let index = 1; index < screenPoints.length; index++) {
    const a = screenPoints[index - 1];
    const b = screenPoints[index];
    if (a && b) pathLength += Math.hypot(b[0] - a[0], b[1] - a[1]);
  }
  if (pathLength < 2) return pathLength;
  ctx2d.save();
  ctx2d.lineJoin = 'round';
  ctx2d.lineCap = 'round';
  for (const [width, color] of [
    [7, 'rgba(255,209,102,0.14)'],
    [4.4, 'rgba(10,12,16,0.6)'],
    [1.8, '#ffd166'],
  ]) {
    ctx2d.lineWidth = width;
    ctx2d.strokeStyle = color;
    ctx2d.beginPath();
    let drawing = false;
    for (const point of screenPoints) {
      if (!point) { drawing = false; continue; }
      if (!drawing) { ctx2d.moveTo(point[0], point[1]); drawing = true; }
      else ctx2d.lineTo(point[0], point[1]);
    }
    ctx2d.stroke();
  }
  // Direction arrow at roughly 58% of the path.
  let travelled = 0;
  const targetLength = pathLength * 0.58;
  for (let index = 1; index < screenPoints.length; index++) {
    const a = screenPoints[index - 1];
    const b = screenPoints[index];
    if (!a || !b) continue;
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const length = Math.hypot(dx, dy);
    if (length < 1e-3) continue;
    if (travelled + length >= targetLength) {
      const t = (targetLength - travelled) / length;
      const ax = a[0] + dx * t;
      const ay = a[1] + dy * t;
      const ux = dx / length;
      const uy = dy / length;
      const size = 5.2;
      ctx2d.fillStyle = 'rgba(255,209,102,0.95)';
      ctx2d.beginPath();
      ctx2d.moveTo(ax + ux * size, ay + uy * size);
      ctx2d.lineTo(ax - ux * size * 0.55 - uy * size * 0.6, ay - uy * size * 0.55 + ux * size * 0.6);
      ctx2d.lineTo(ax - ux * size * 0.55 + uy * size * 0.6, ay - uy * size * 0.55 - ux * size * 0.6);
      ctx2d.closePath();
      ctx2d.fill();
      break;
    }
    travelled += length;
  }
  ctx2d.restore();
  return pathLength;
}

function drawMotionKeyNode(point, selected) {
  if (!point) return;
  if (selected) {
    ctx2d.save();
    ctx2d.beginPath();
    ctx2d.arc(point[0], point[1], 8.6, 0, Math.PI * 2);
    ctx2d.fillStyle = 'rgba(255,209,102,0.22)';
    ctx2d.fill();
    ctx2d.restore();
  }
  drawDiamondPath(point[0], point[1], selected ? 4.9 : 3.1);
  ctx2d.fillStyle = selected ? '#ffffff' : 'rgba(255,209,102,0.95)';
  ctx2d.fill();
  ctx2d.lineWidth = selected ? 1.9 : 1;
  ctx2d.strokeStyle = selected ? '#ffd166' : '#111317';
  ctx2d.stroke();
}

function pathDebugNodes(nodes) {
  return nodes.map((node) => ({
    time: Math.round(node.time * 1e4) / 1e4,
    selected: Boolean(node.selected),
    screen: node.screen ? [Math.round(node.screen[0] * 10) / 10, Math.round(node.screen[1] * 10) / 10] : null,
  }));
}

function drawCameraAnimationPath(target, camera, region, selection, rendered) {
  const { record, clip } = target;
  if (!record || !clip) return null;
  const selectionMatches = Boolean(selection && cameraTimelineMode()
    && (selection.clip === clip || selection.clip?.id === clip.id));
  const selectedTime = selectionMatches ? Number(selection.key.time) || 0 : null;
  const duration = cameraAnimationDuration(clip);
  const base = cameraAnimationClipCamera(clip) || record;
  const sampleAt = (time) => {
    const at = Math.max(0, Math.min(duration - 1e-6, time));
    const sampled = sampleCameraAnimation(clip, base, at);
    if (!sampled?.camera?.matrix) return null;
    return toScreenSafe(projectWorld(positionOf(sampled.camera.matrix), M4.identity(), camera), region, camera);
  };
  const nodeTimes = overlayKeyTimes(clip.tracks || []);
  const times = new Set();
  const steps = 48;
  for (let index = 0; index <= steps; index++) times.add(Math.min(duration - 1e-6, (duration * index) / steps));
  for (const time of nodeTimes) times.add(Math.min(duration - 1e-6, time));
  const ordered = [...times].sort((a, b) => a - b);
  const screenPoints = ordered.map((time) => sampleAt(time));
  const pathLength = drawScreenMotionPath(screenPoints);
  const nodes = nodeTimes.map((time) => {
    const screen = sampleAt(time);
    const selected = selectedTime != null && Math.abs(time - selectedTime) < 1e-4;
    return { time, screen, selected };
  });
  for (const node of nodes) drawMotionKeyNode(node.screen, node.selected);
  const trajectory = pathLength >= 2 ? {
    points: screenPoints.filter(Boolean).map(([x, y]) => [Math.round(x * 10) / 10, Math.round(y * 10) / 10]),
    length: Math.round(pathLength * 10) / 10,
    reference: 'center',
    keyTime: selectedTime,
  } : null;
  const debug = {
    target: clip.cameraId || record.id,
    kind: 'camera',
    part: null,
    property: selectionMatches ? (selection.track.property || 'position') : 'position',
    time: state.timelineTime,
    keyTime: selectedTime,
    box: null,
    boxSize: null,
    current: null,
    trajectory,
    nodes: pathDebugNodes(nodes),
    selectedNodeTime: selectedTime,
  };
  return { debug, primary: selectionMatches };
}

function drawObjectAnimationPath(target, camera, region, selection, rendered) {
  const { object, clip } = target;
  if (!object || !objectVisible(object)) return null;
  const selectionMatches = Boolean(selection && selection.track.target === object.id
    && (selection.clip === clip || selection.clip?.id === clip.id));
  let part = selectionMatches ? (selection.track.part || null) : null;
  let scopeTracks = (clip.tracks || []).filter((track) => track.target === object.id
    && (track.part || null) === part && track.keys?.length);
  if (!selectionMatches && !scopeTracks.length) {
    if (state.selectedPart?.objectId === object.id
        && (clip.tracks || []).some((track) => track.target === object.id
          && (track.part || null) === state.selectedPart.part && track.keys?.length)) {
      part = state.selectedPart.part;
    } else {
      const firstPart = (clip.tracks || []).find((track) => track.target === object.id && track.keys?.length);
      if (firstPart?.part) part = firstPart.part;
    }
    scopeTracks = (clip.tracks || []).filter((track) => track.target === object.id
      && (track.part || null) === part && track.keys?.length);
  }
  if (!scopeTracks.length) return null;
  const spatial = ['position', 'rotation', 'scale', 'transform'];
  const selectedProperty = selectionMatches ? (selection.track.property || 'position') : null;
  let pathProperty = selectedProperty;
  if (!pathProperty || !spatial.includes(pathProperty)) {
    const spatialTrack = scopeTracks.find((track) => spatial.includes(track.property));
    pathProperty = spatialTrack ? spatialTrack.property : (selectedProperty || scopeTracks[0].property || 'position');
  }
  const selectedTime = selectionMatches ? Number(selection.key.time) || 0 : null;
  const duration = Math.max(0.05, Number(clip.duration) || 1);
  const nodeTimes = overlayKeyTimes(scopeTracks);
  const times = new Set();
  const steps = 48;
  for (let index = 0; index <= steps; index++) times.add(Math.min(duration - 1e-6, (duration * index) / steps));
  for (const time of nodeTimes) times.add(Math.min(duration - 1e-6, time));
  const ordered = [...times].sort((a, b) => a - b);
  const screenAt = (time) => {
    const sampled = sampleKeyframeTarget(object, camera, clip, Math.min(duration - 1e-6, Math.max(0, time)), part, pathProperty);
    return sampled ? toScreenSafe(sampled.projected, region, camera) : null;
  };
  const screenPoints = ordered.map(screenAt);
  const pathLength = drawScreenMotionPath(screenPoints);
  const nodes = nodeTimes.map((time) => {
    const screen = screenAt(time);
    const selected = selectedTime != null && Math.abs(time - selectedTime) < 1e-4;
    return { time, screen, selected };
  });
  for (const node of nodes) drawMotionKeyNode(node.screen, node.selected);
  const trajectory = pathLength >= 2 ? {
    points: screenPoints.filter(Boolean).map(([x, y]) => [Math.round(x * 10) / 10, Math.round(y * 10) / 10]),
    length: Math.round(pathLength * 10) / 10,
    reference: pathProperty === 'rotation' || pathProperty === 'scale' ? 'corner' : 'center',
    keyTime: selectedTime,
  } : null;

  // Editor mode keeps the selected-key object/part box, corner ticks, current
  // point and label around the motion path. Rendered mode shows only the path
  // and keyframe nodes (no object outline shapes).
  let box = null;
  let currentPoint = null;
  let drawBox = false;
  if (selectionMatches && !rendered) {
    const canUseDocument = objectUsesDocumentPlane(object);
    if (canUseDocument) {
      const currentEntry = displayAnimationEntry(object);
      const currentPose = currentEntry?.matrix || object.matrix;
      const currentPlaces = objectPartPlacesFor(object);
      let currentBounds;
      if (part) currentBounds = partUserBoundsAt(object, part, currentPlaces);
      else {
        const [uw, uh] = object.size || [100, 100];
        currentBounds = [0, 0, uw, uh];
      }
      if (currentBounds) {
        const currentRoot = M4.multiply(objectDisplayMatrix(object, camera, currentPose), artworkPlacement(object.doc));
        const quad = quadScreenPoints(currentRoot, currentBounds, camera, region);
        if (quad) {
          box = quad;
          drawBox = true;
          const referenceNow = keyframeReferencePoint(currentBounds, selection.track.property || 'position');
          currentPoint = toScreenSafe(projectWorld([referenceNow[0], referenceNow[1], 0], currentRoot, camera), region, camera);
        }
      }
    } else {
      const corners = objectCorners(object, camera)
        .map((point) => projectWorld(point, M4.identity(), camera))
        .filter(Boolean)
        .map((point) => toScreen(point, region, camera));
      if (corners.length >= 3) {
        box = corners;
        drawBox = true;
      }
      currentPoint = screenAt(state.timelineTime);
    }
  }
  if (drawBox && box) {
    ctx2d.save();
    ctx2d.beginPath();
    ctx2d.moveTo(box[0][0], box[0][1]);
    for (let index = 1; index < box.length; index++) ctx2d.lineTo(box[index][0], box[index][1]);
    ctx2d.closePath();
    ctx2d.fillStyle = 'rgba(255,209,102,0.09)';
    ctx2d.fill();
    ctx2d.strokeStyle = 'rgba(10,12,16,0.65)';
    ctx2d.lineWidth = 3.2;
    ctx2d.stroke();
    ctx2d.strokeStyle = '#ffd166';
    ctx2d.lineWidth = 1.7;
    ctx2d.stroke();
    ctx2d.fillStyle = '#ffd166';
    ctx2d.strokeStyle = 'rgba(10,12,16,0.75)';
    ctx2d.lineWidth = 1;
    for (const [x, y] of box) {
      ctx2d.fillRect(x - 2.4, y - 2.4, 4.8, 4.8);
      ctx2d.strokeRect(x - 2.4, y - 2.4, 4.8, 4.8);
    }
    if (currentPoint) {
      ctx2d.beginPath();
      ctx2d.arc(currentPoint[0], currentPoint[1], 4.2, 0, Math.PI * 2);
      ctx2d.fillStyle = '#ffffff';
      ctx2d.fill();
      ctx2d.lineWidth = 2;
      ctx2d.strokeStyle = '#ffd166';
      ctx2d.stroke();
    }
    const label = `${part || object.name || object.id} · ${selection.track.property || pathProperty}`;
    ctx2d.font = '600 10px ui-sans-serif, system-ui, sans-serif';
    const textWidth = ctx2d.measureText(label).width;
    const boxMinX = Math.min(...box.map((point) => point[0]));
    const boxMinY = Math.min(...box.map((point) => point[1]));
    let labelX = boxMinX;
    let labelY = boxMinY - 19;
    if (labelY < region.y + 2) labelY = boxMinY + 4;
    if (labelX + textWidth + 10 > region.x + region.w) labelX = region.x + region.w - textWidth - 10;
    if (labelX < region.x + 2) labelX = region.x + 2;
    ctx2d.fillStyle = 'rgba(15,17,21,0.86)';
    ctx2d.fillRect(labelX, labelY, textWidth + 10, 15);
    ctx2d.fillStyle = '#ffd166';
    ctx2d.textBaseline = 'middle';
    ctx2d.fillText(label, labelX + 5, labelY + 8);
    ctx2d.restore();
  }

  const boxMinX = box ? Math.min(...box.map((point) => point[0])) : 0;
  const boxMinY = box ? Math.min(...box.map((point) => point[1])) : 0;
  const debug = {
    target: object.id,
    kind: 'object',
    part,
    property: selectionMatches ? (selection.track.property || pathProperty) : pathProperty,
    time: state.timelineTime,
    keyTime: selectedTime,
    box: box ? box.map(([x, y]) => [Math.round(x), Math.round(y)]) : null,
    boxSize: box ? [
      Math.round(Math.max(...box.map((p) => p[0])) - boxMinX),
      Math.round(Math.max(...box.map((p) => p[1])) - boxMinY),
    ] : null,
    current: currentPoint ? [Math.round(currentPoint[0]), Math.round(currentPoint[1])] : null,
    trajectory,
    nodes: pathDebugNodes(nodes),
    selectedNodeTime: selectedTime,
  };
  return { debug, primary: selectionMatches };
}

function drawKeyframeOverlay(camera, region) {
  state.keyframeOverlayDebug = null;
  state.animationPathsDebug = [];
  if (state.playback?.active && !state.playback.paused) return;
  const rendered = state.renderMode === 'rendered';
  // Editor mode shows the selected target's animation path whenever one exists.
  // Rendered mode shows it only while the Timeline is open, for the selected
  // object/camera, so the clean render stays uncluttered otherwise.
  if (rendered && state.workbenchPanel !== 'timeline') return;
  const selection = selectedTimelineKey();
  const targets = [];
  if (cameraSelected()) {
    const record = activeCameraRecord();
    const clip = selectedCameraAnimationClip();
    if (record && clip && (clip.tracks || []).some((track) => track.keys?.length)) {
      targets.push({ kind: 'camera', record, clip });
    }
  } else {
    for (const object of selectedObjects().filter(objectVisible)) {
      if (rendered && state.selected?.id && object.id !== state.selected.id) continue;
      const clip = overlayObjectClip(object);
      if (clip) targets.push({ kind: 'object', object, clip });
    }
  }
  if (!targets.length) return;
  const pathDebugs = [];
  let primaryDebug = null;
  for (const target of targets) {
    const result = target.kind === 'camera'
      ? drawCameraAnimationPath(target, camera, region, selection, rendered)
      : drawObjectAnimationPath(target, camera, region, selection, rendered);
    if (!result) continue;
    pathDebugs.push(result.debug);
    if (result.primary) primaryDebug = result.debug;
  }
  state.animationPathsDebug = pathDebugs;
  if (!pathDebugs.length) return;
  state.keyframeOverlayDebug = {
    ...(primaryDebug || pathDebugs[0]),
    paths: pathDebugs,
  };
}

function drawSelection(camera, region) {
  const occlusionEntries = state.xrayOutlines === false ? sceneEntriesForCamera(camera) : null;
  const objects = selectedObjects().filter(objectVisible)
    .filter((object) => !outlineOccluded(object, camera, occlusionEntries));
  const primary = selectedObject();
  const partEntries = partSelectionEntries();
  const primaryPart = partEntries.some((entry) => samePartEntry(entry, state.selectedPart))
    ? state.selectedPart
    : null;
  const drawPartBox = (object, partKey, { strong, handles }) => {
    const bounds = partUserBoundsAt(object, partKey, objectPartPlacesFor(object));
    if (!bounds) return;
    const entry = displayAnimationEntry(object);
    const pose = entry?.matrix || object.matrix;
    const root = M4.multiply(objectDisplayMatrix(object, camera, pose), artworkPlacement(object.doc));
    const [x0, y0, x1, y1] = bounds;
    const corners = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]
      .map(([x, y]) => projectWorld([x, y, 0], root, camera))
      .filter(Boolean)
      .map((point) => toScreen(point, region, camera));
    if (corners.length < 3) return;
    const xs = corners.map((point) => point[0]);
    const ys = corners.map((point) => point[1]);
    const pad = 3;
    const rx0 = Math.min(...xs) - pad;
    const ry0 = Math.min(...ys) - pad;
    const rx1 = Math.max(...xs) + pad;
    const ry1 = Math.max(...ys) + pad;
    ctx2d.strokeStyle = strong ? '#5b8cff' : 'rgba(91,140,255,0.65)';
    ctx2d.lineWidth = strong ? 1.5 : 1.2;
    ctx2d.strokeRect(rx0, ry0, rx1 - rx0, ry1 - ry0);
    if (!handles) return;
    ctx2d.fillStyle = '#5b8cff';
    const arm = 5;
    for (const [x, y] of [[rx0, ry0], [rx1, ry0], [rx1, ry1], [rx0, ry1]]) {
      ctx2d.fillRect(x - arm / 2, y - arm / 2, arm, arm);
    }
  };
  for (const object of objects) {
    const partStates = combinedPartStatesFor(object);
    const entries = partEntries.filter((entry) => entry.objectId === object.id
      && !partStates[entry.part]?.hidden);
    if (entries.length) {
      for (const entry of entries) {
        const isPrimary = Boolean(primaryPart && samePartEntry(primaryPart, entry));
        drawPartBox(object, entry.part, { strong: isPrimary, handles: isPrimary });
      }
      continue;
    }
    if (partEntries.some((entry) => entry.objectId === object.id)) continue;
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

function pickByBounds(camera, renderX, renderY) {
  let best = null;
  for (const object of visibleObjects()) {
    if (object.kind === 'voxel' && object.voxel) {
      const ray = camera.rayFromScreen(renderX, renderY);
      const inverseView = M4.invert(camera.view);
      if (!inverseView) continue;
      const origin = M4.transformPoint(inverseView, ray.origin[0], ray.origin[1], ray.origin[2]);
      const direction = [
        inverseView[0] * ray.direction[0] + inverseView[4] * ray.direction[1] + inverseView[8] * ray.direction[2],
        inverseView[1] * ray.direction[0] + inverseView[5] * ray.direction[1] + inverseView[9] * ray.direction[2],
        inverseView[2] * ray.direction[0] + inverseView[6] * ray.direction[1] + inverseView[10] * ray.direction[2],
      ];
      const hit = voxelObjectRaycast(object, origin, direction);
      if (!hit) continue;
      const priority = Number(object.renderPriority) || 0;
      if (!best || priority > best.priority || (priority === best.priority && hit.distance < best.depth)) {
        best = { object, depth: hit.distance, priority, voxelHit: hit };
      }
      continue;
    }
    const root = objectRoot(object, camera);
    const unproject = planeUnprojector(camera, root);
    const point = unproject ? unproject(renderX, renderY) : null;
    if (!point) continue;
    const [uw, uh] = object.size;
    if (point[0] < 0 || point[0] > uw || point[1] < 0 || point[1] > uh) continue;
    const depth = planeDepth(root, camera);
    const priority = Number(object.renderPriority) || 0;
    if (!best || priority > best.priority || (priority === best.priority && depth < best.depth)) {
      best = { object, depth, priority };
    }
  }
  return best;
}

function waterOverlayHitAt(x, y, camera) {
  for (const record of state.last?.waterOverlays || []) {
    if (!objectVisible(record.object)) continue;
    const size = 100;
    const corners = [[0, 0], [size, 0], [size, size], [0, size]];
    const points = [];
    for (const [cx, cy] of corners) {
      const world = M4.transformPoint(record.entry.root, cx, cy, 0);
      const view = M4.transform(camera.view, world[0], world[1], world[2]);
      const projected = camera.projectView(view[0], view[1], view[2]);
      if (!projected) { points.length = 0; break; }
      points.push(projected);
    }
    if (points.length !== 4) continue;
    let inside = false;
    for (let i = 0, j = 3; i < 4; j = i++) {
      const [xi, yi] = points[i];
      const [xj, yj] = points[j];
      if ((yi > y) !== (yj > y)
        && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
    if (inside) return record.object;
  }
  return null;
}

/**
 * Is a viewport pixel over an extrusion's end-face silhouette?
 *
 * Contours are traced in the centred, y-up frame (`x - uw/2`, `uh/2 - y`),
 * while a cap entry's root space is the document's own user space (0..uw,
 * 0..uh, y down). Comparing the unprojected point directly against the
 * contours shifted the silhouette by half a document; the mapping is explicit
 * here so a click on the flat face cannot fall through to the side band, and
 * so retained frames (which have no per-object alpha raster) still aim the
 * extrude tool at the same geometry as CPU frames.
 */
function extrusionSilhouetteAt(entry, camera, x, y) {
  const object = entry.object;
  const contours = object.extrusionContours;
  if (!contours?.length) return true;
  const unproject = planeUnprojector(camera, entry.root);
  const local = unproject ? unproject(x, y) : null;
  if (!local) return false;
  const [uw, uh] = object.size || [1, 1];
  const px = local[0] - uw / 2;
  const py = uh / 2 - local[1];
  let inside = false;
  for (const contour of contours) {
    if (pointInPolygon(px, py, contour)) inside = !inside;
  }
  return inside;
}

function extrudeTargetAt(event) {
  if (!state.last || !state.lastCamera) return null;
  const camera = state.lastCamera;
  const region = state.lastRegion;
  if (!region) return null;
  const rect = canvas.getBoundingClientRect();
  const scale = canvasCssScale();
  const cssX = (event.clientX - rect.left) * scale.x;
  const cssY = (event.clientY - rect.top) * scale.y;
  if (cssX < region.x || cssX > region.x + region.w
    || cssY < region.y || cssY > region.y + region.h) return null;
  const renderX = ((cssX - region.x) * state.last.width) / region.w;
  const renderY = ((cssY - region.y) * state.last.height) / region.h;
  const ray = camera.rayFromScreen(renderX, renderY);
  const sx = clamp(Math.floor(renderX), 0, Math.max(0, state.last.width - 1));
  const sy = clamp(Math.floor(renderY), 0, Math.max(0, state.last.height - 1));
  let best = null;
  for (const entry of state.last.entries || []) {
    if (!objectVisible(entry.object)) continue;
    // Retained frames keep no per-object CPU raster. Their faces are still
    // targetable: the side quads and the end-face silhouette are geometry.
    if (entry.off) {
      let alpha = 0;
      try {
        alpha = entry.off.getContext('2d').getImageData(sx, sy, 1, 1).data[3];
      } catch {
        alpha = 0;
      }
      if (alpha <= 8) continue;
    }
    let sideHit = null;
    if (entry.sideFaces?.length) {
      // The side quads are behind the end texture. Test the click against the
      // exact silhouette rather than the document rectangle: a star or rounded
      // square has visible side bands inside its document bounds.
      const insideFront = extrusionSilhouetteAt(entry, camera, renderX, renderY);
      if (!insideFront) {
        for (const face of entry.sideFaces) {
          const quad = projectionQuad(face, camera);
          if (quad.length < 3 || !pointInPolygon(renderX, renderY, quad)) continue;
          const t = planeRayT(entryViewPlane(face.root, camera), ray.origin, ray.direction);
          if (t == null) continue;
          if (!sideHit || t < sideHit.t) sideHit = { ...face, t };
        }
      }
    }
    if (sideHit) {
      const priority = Number(entry.priority) || 0;
      if (!best || priority > best.priority || (priority === best.priority && sideHit.t < best.t)) {
        best = {
          object: entry.object,
          entry,
          side: sideHit.side,
          priority,
          t: sideHit.t,
          root: sideHit.root,
        };
      }
      continue;
    }
    // The side band is a picking surface only where its quads are actually
    // outside the silhouette. It must never masquerade as an end face.
    if (entry.side === 'sides') continue;
    // A retained end face has no alpha raster to gate it, so use its traced
    // silhouette; otherwise the whole document rectangle would be grabbable.
    if (!entry.off && entry.object.kind === 'extrusion'
      && !extrusionSilhouetteAt(entry, camera, renderX, renderY)) continue;
    const t = planeRayT(entryViewPlane(entry.root, camera), ray.origin, ray.direction);
    if (t == null) continue;
    const priority = Number(entry.priority) || 0;
    if (!best || priority > best.priority || (priority === best.priority && t < best.t)) {
      best = { object: entry.object, entry, side: entry.side || null, priority, t, root: entry.root };
    }
  }
  if (!best) {
    const byBounds = pickByBounds(camera, renderX, renderY);
    if (!byBounds || byBounds.object.faces || byBounds.object.kind === 'cube'
      || byBounds.object.kind === 'raster') return null;
    const root = objectRoot(byBounds.object, camera);
    const t = planeRayT(entryViewPlane(root, camera), ray.origin, ray.direction);
    if (t == null) return null;
    best = { object: byBounds.object, entry: null, side: null, priority: 0, t, root };
  }
  let normal = normalize3([best.root[8], best.root[9], best.root[10]]);
  const origin = [best.root[12], best.root[13], best.root[14]];
  if (best.side && best.side.startsWith('side')) {
    const center = positionOf(best.object.matrix);
    const outward = [
      origin[0] - center[0],
      origin[1] - center[1],
      origin[2] - center[2],
    ];
    if (normal[0] * outward[0] + normal[1] * outward[1] + normal[2] * outward[2] < 0) {
      normal = [-normal[0], -normal[1], -normal[2]];
    }
    // A rounded corner's normal is diagonal. The side drag scales the solid
    // along the artwork's nearest own axis, so measure the pointer along that
    // same axis or the amount and the geometry disagree (and the first drag
    // pulled the solid diagonally).
    if (best.object.kind === 'extrusion') {
      const snapped = snapSideAxis(best.object, normal);
      if (snapped) normal = snapped.world;
    }
  }
  const p0 = projectWorld(origin, M4.identity(), camera);
  const p1 = projectWorld([
    origin[0] + normal[0] * 10,
    origin[1] + normal[1] * 10,
    origin[2] + normal[2] * 10,
  ], M4.identity(), camera);
  let screenDir = [0, -1];
  let screenPerWorld = 1;
  if (p0 && p1) {
    const dx = p1[0] - p0[0];
    const dy = p1[1] - p0[1];
    const length = Math.hypot(dx, dy);
    if (length > 0.5) {
      screenDir = [dx / length, dy / length];
      screenPerWorld = length / 10;
    }
  }
  if (screenPerWorld <= 0.02) {
    // The normal is nearly end-on, so its projected direction carries no useful
    // scale. Use the camera's world-per-pixel instead: dragging still changes
    // depth by the distance the pointer moved in the view plane.
    screenPerWorld = 1 / Math.max(1e-6, camera.worldPerPixel || 1);
  }
  return {
    object: best.object,
    entry: best.entry,
    side: best.side,
    vector: !best.object.faces && best.object.kind !== 'cube',
    normal,
    screenDir,
    screenPerWorld,
  };
}

function startExtrudeDrag(event, target) {
  const historyBefore = captureHistorySnapshot();
  selectObject(target.object.id);
  state.extrude = {
    id: target.object.id,
    target,
    object: target.object,
    startObject: target.object,
    historyBefore,
    startX: event.clientX,
    startY: event.clientY,
    pointerId: event.pointerId,
    converted: false,
    changed: false,
  };
  canvas.setPointerCapture(event.pointerId);
  canvas.classList.add('extruding');
  setCameraInteracting(false);
}

function updateExtrudeDrag(event) {
  const drag = state.extrude;
  if (!drag) return;
  const dx = event.clientX - drag.startX;
  const dy = event.clientY - drag.startY;
  if (Math.hypot(dx, dy) < 2) return;
  const scale = canvasCssScale();
  const region = state.lastRegion;
  if (!region || !state.last) return;
  const renderDx = dx * scale.x * (state.last.width / Math.max(1, region.w));
  const renderDy = dy * scale.y * (state.last.height / Math.max(1, region.h));
  let current = state.objects.find((object) => object.id === drag.id);
  if (!current) return;
  if (drag.target.vector && !drag.converted) {
    const next = convertObjectToExtrusion(drag.startObject, 0.02);
    if (!next) return;
    drag.object = next;
    drag.startObject = next;
    drag.target = { ...drag.target, vector: false, entry: null, side: 'front' };
    drag.converted = true;
    drag.changed = true;
    current = next;
  }
  const amount = (renderDx * drag.target.screenDir[0] + renderDy * drag.target.screenDir[1])
    / Math.max(0.02, drag.target.screenPerWorld);
  let next = current;
  if (current.kind === 'cube') {
    next = extrudeCubeFace(current, drag.target.side, amount, drag.target.normal, drag.startObject);
  } else if (current.kind === 'extrusion') {
    next = extrudeExtrusionFace(current, drag.target.side, amount, drag.target.normal, drag.startObject);
  }
  if (next && next !== current) {
    drag.object = next;
    drag.changed = drag.changed || Math.abs(amount) > 0.05;
  }
  requestRender(0.5);
}

function finishExtrudeDrag(event) {
  const drag = state.extrude;
  if (!drag) return;
  if (drag.changed) {
    pushHistory(drag.historyBefore);
    updateObjectList();
    updateInspector();
    updateSceneMeta();
  } else {
    selectObject(drag.id);
  }
  state.extrude = null;
  canvas.classList.remove('extruding');
  if (event?.pointerId != null && canvas.hasPointerCapture(event.pointerId)) {
    canvas.releasePointerCapture(event.pointerId);
  }
  requestFullRender();
}

function cancelExtrudeDrag() {
  const drag = state.extrude;
  if (!drag) return;
  if (drag.pointerId != null && canvas.hasPointerCapture(drag.pointerId)) {
    canvas.releasePointerCapture(drag.pointerId);
  }
  restoreHistorySnapshot(drag.historyBefore);
  state.extrude = null;
  canvas.classList.remove('extruding');
  updateObjectList();
  updateInspector();
  requestFullRender();
}


const shapePolygonCache = new WeakMap();

function shapeFillPolygons(node) {
  if (shapePolygonCache.has(node)) return shapePolygonCache.get(node);
  let polygons = [];
  try {
    polygons = flattenSubpaths(node.segments || [], node.subpaths || [], 0.6)
      .map((entry) => entry.points)
      .filter((points) => points && points.length >= 3);
  } catch {
    polygons = [];
  }
  shapePolygonCache.set(node, polygons);
  return polygons;
}

function pointInShapePolygons(polygons, fillRule, point) {
  let crossings = 0;
  let winding = 0;
  for (const points of polygons) {
    for (let index = 0, previous = points.length - 1; index < points.length; previous = index++) {
      const a = points[previous];
      const b = points[index];
      const ay = a[1];
      const by = b[1];
      if ((ay > point[1]) === (by > point[1])) continue;
      const x = a[0] + ((point[1] - ay) * (b[0] - a[0])) / (by - ay);
      if (x <= point[0]) continue;
      crossings += 1;
      winding += by > ay ? 1 : -1;
    }
  }
  return fillRule === 'evenodd' ? (crossings % 2 === 1) : winding !== 0;
}

/**
 * Deepest/latest-painted addressable SVG part whose filled geometry contains a
 * document user-space point. Part deltas from the current animation preview or
 * Play frame are applied during the read-only tree walk, so clicking a moving
 * arm selects the arm where it is drawn, not where it was authored.
 */
function vectorPartAtUserPoint(object, pointX, pointY, places = null) {
  const scene = object?.scene || object?.renderScene;
  const tree = object ? vectorPartsFor(object) : null;
  if (!scene || !tree || !tree.nodes.size) return null;
  const deltas = placeMatrices2x3(places);
  const partStates = combinedPartStatesFor(object);
  let hitPart = null;
  const walk = (node, parentMatrix, parentKey, activePart) => {
    if (!isRenderTreeNode(node)) return;
    const key = partKey(node);
    const keyed = Boolean(key && key !== parentKey);
    if (keyed) {
      const state = partStates[key];
      if (state?.hidden) return;
      if (state?.opacity != null && state.opacity <= 0.0001) return;
    }
    const delta = keyed ? deltas[key] : null;
    const local = node.local || M2.identity();
    const matrix = delta
      ? M2.multiply(M2.multiply(parentMatrix, delta), local)
      : M2.multiply(parentMatrix, local);
    const nextPart = keyed && tree.nodes.has(key) ? key : activePart;
    if (node.kind === 'shape' && Array.isArray(node.segments)) {
      const polygons = shapeFillPolygons(node);
      if (polygons.length) {
        const transformed = polygons.map((points) => points.map(([x, y]) => M2.apply(matrix, x, y)));
        if (pointInShapePolygons(transformed, node.fillRule || 'nonzero', [pointX, pointY])) {
          hitPart = nextPart;
        }
      }
    }
    for (const child of node.children || []) {
      walk(child, matrix, key || parentKey, nextPart);
    }
  };
  const root = scene.rootMatrix || scene.matrix || M2.identity();
  for (const child of scene.children || []) walk(child, root, null, null);
  return hitPart;
}

function vectorPartAtScreenPoint(object, camera, renderX, renderY) {
  if (!object || object.kind !== 'svg' || !camera) return null;
  const root = objectRoot(object, camera);
  const unproject = planeUnprojector(camera, root);
  const point = unproject ? unproject(renderX, renderY) : null;
  if (!point) return null;
  return vectorPartAtUserPoint(object, point[0], point[1], objectPartPlacesFor(object));
}

function selectPickedObject(objectId, {
  additive = false,
  toggle = false,
  camera = null,
  renderX = null,
  renderY = null,
} = {}) {
  if (!objectId) {
    if (!additive) clearSelection();
    return;
  }
  // Part-level viewport picking lives in the Edit mouse tool. Other mouse
  // modes always select the overall object; outliner part rows still select
  // and edit individual parts in any mode. Shift adds parts, Ctrl/Cmd toggles.
  if (state.mouseMode === 'edit') {
    const object = state.objects.find((entry) => entry.id === objectId);
    if (object && object.kind === 'voxel') {
      enterVoxelStudio(objectId);
      return;
    }
    if (object && object.kind === 'svg' && camera
      && Number.isFinite(renderX) && Number.isFinite(renderY)) {
      const part = vectorPartAtScreenPoint(object, camera, renderX, renderY);
      if (part) {
        selectVectorPart(objectId, part, { additive, toggle });
        return;
      }
    }
  }
  selectObject(objectId, { additive });
}

async function pickAt(event) {
  if (!state.lastCamera || !state.last) return;
  const rect = canvas.getBoundingClientRect();
  const region = state.lastRegion;
  const scale = canvasCssScale();
  const cssX = (event.clientX - rect.left) * scale.x;
  const cssY = (event.clientY - rect.top) * scale.y;
  const additive = event.shiftKey || event.metaKey || event.ctrlKey;
  const toggle = event.metaKey || event.ctrlKey;
  if (state.view.mode === 'camera' &&
      (cssX < region.x || cssX > region.x + region.w || cssY < region.y || cssY > region.y + region.h)) {
    if (!additive) clearSelection();
    return;
  }
  const camera = state.lastCamera;

  const cameraHit = cameraAtClientPoint(event.clientX, event.clientY);
  if (cameraHit) {
    selectCamera({ additive, id: cameraHit.id });
    return;
  }

  const renderX = ((cssX - region.x) * state.last.width) / region.w;
  const renderY = ((cssY - region.y) * state.last.height) / region.h;

  // Click-through off means the legacy rectangular hit: the front-most object
  // whose plane bounds contain the point wins even where it is transparent.
  if (!state.pickThroughTransparent) {
    const bounds = pickByBounds(camera, renderX, renderY);
    if (bounds) {
      selectPickedObject(bounds.object.id, { additive, toggle, camera, renderX, renderY });
      return;
    }
  }

  // WebGPU mode has no per-object CPU canvases to sample. Render an object-ID
  // pass at click time and read the one pixel back; the fragment shader applies
  // the same 8/255 alpha threshold, so click-through still works.
  if (state.rendererEffective === 'webgpu' && state.last?.gpu && state.sceneGPU) {
    try {
      const objectId = await state.sceneGPU.pick({
        entries: state.last.entries,
        camera,
        width: canvas.width,
        height: canvas.height,
        viewport: state.lastRegion,
        style: state.renderMode,
        x: state.lastRegion.x + renderX,
        y: state.lastRegion.y + renderY,
      });
      state.lastPick = objectId
        ? [{ id: objectId, side: null, alpha: 255, t: 0, priority: 0 }]
        : [];
      if (objectId) selectPickedObject(objectId, { additive, toggle, camera, renderX, renderY });
      else if (!additive) clearSelection();
      return;
    } catch (error) {
      state.gpuReason = String(error?.message || error);
      updateRendererStatus();
    }
  }

  if (state.rendererEffective === 'webgl2' && state.last?.retained && state.sceneGL2) {
    const objectId = state.sceneGL2.pick({
      entries: state.last.entries,
      camera,
      width: state.last.width,
      height: state.last.height,
      style: state.renderMode,
      x: renderX,
      y: renderY,
    });
    if (objectId) {
      selectPickedObject(objectId, { additive, toggle, camera, renderX, renderY });
    } else {
      // Shape primitives have their own local quad origin; use the plane-bounds
      // fallback when the retained texture mapping cannot produce a sample.
      const bounds = pickByBounds(camera, renderX, renderY);
      if (bounds) selectPickedObject(bounds.object.id, { additive, toggle, camera, renderX, renderY });
      else if (!additive) clearSelection();
    }
    return;
  }

  // The displaced water top is a transparent placeholder in the 2D compositor;
  // its pixels live in #water-view. Hit its projected quad directly so the cube
  // is still selectable through the water surface.
  const overlayHit = waterOverlayHitAt(renderX, renderY, camera);
  if (overlayHit) {
    selectObject(overlayHit.id, { additive });
    return;
  }

  // Pick in the pixels the compositor actually drew. A rendered entry has
  // alpha only where its geometry is visible, so clicking the hole in a ring
  // or the transparent corner of a rotated plate passes through to the object
  // behind it. Ordering matches the compositor: higher renderPriority wins,
  // then the nearer plane.
  const sx = clamp(Math.floor(renderX), 0, Math.max(0, state.last.width - 1));
  const sy = clamp(Math.floor(renderY), 0, Math.max(0, state.last.height - 1));
  const ray = camera.rayFromScreen(renderX, renderY);
  let best = null;
  const candidates = [];
  for (const entry of state.last.entries || []) {
    if (!objectVisible(entry.object)) continue;
    let alpha = 0;
    try {
      alpha = entry.off.getContext('2d').getImageData(sx, sy, 1, 1).data[3];
    } catch {
      alpha = 0;
    }
    if (alpha <= 8) continue;
    const t = planeRayT(entryViewPlane(entry.root, camera), ray.origin, ray.direction);
    if (t == null || t < 0) continue;
    const priority = Number(entry.priority) || 0;
    candidates.push({ id: entry.object.id, side: entry.side || null, alpha, t, priority });
    if (!best
      || priority > best.priority
      || (priority === best.priority && t < best.t)) {
      best = { object: entry.object, priority, t };
    }
  }
  state.lastPick = candidates;

  if (best) selectPickedObject(best.object.id, { additive, toggle, camera, renderX, renderY });
  else if (!additive) clearSelection();
}

async function objectIdAtClientPoint(clientX, clientY) {
  if (!state.lastCamera || !state.last) return null;
  const rect = canvas.getBoundingClientRect();
  const scale = canvasCssScale();
  const cssX = (clientX - rect.left) * scale.x;
  const cssY = (clientY - rect.top) * scale.y;
  const region = state.lastRegion;
  if (state.view.mode === 'camera'
    && (cssX < region.x || cssX > region.x + region.w || cssY < region.y || cssY > region.y + region.h)) {
    return null;
  }
  const camera = state.lastCamera;
  if (cameraAtClientPoint(clientX, clientY)) return null;
  const renderX = ((cssX - region.x) * state.last.width) / region.w;
  const renderY = ((cssY - region.y) * state.last.height) / region.h;
  if (!state.pickThroughTransparent) {
    const bounds = pickByBounds(camera, renderX, renderY);
    return bounds?.object?.id || null;
  }
  if (state.rendererEffective === 'webgpu' && state.last?.gpu && state.sceneGPU) {
    try {
      const objectId = await state.sceneGPU.pick({
        entries: state.last.entries,
        camera,
        width: canvas.width,
        height: canvas.height,
        viewport: region,
        style: state.renderMode,
        x: region.x + renderX,
        y: region.y + renderY,
      });
      if (objectId) return objectId;
    } catch (error) {
      state.gpuReason = String(error?.message || error);
      updateRendererStatus();
    }
  }
  if (state.rendererEffective === 'webgl2' && state.last?.retained && state.sceneGL2) {
    const objectId = state.sceneGL2.pick({
      entries: state.last.entries,
      camera,
      width: state.last.width,
      height: state.last.height,
      style: state.renderMode,
      x: renderX,
      y: renderY,
    });
    if (objectId) return objectId;
    // Shape primitives have their own local quad origin; a plane's rectangular
    // bounds are exact. Never use the rectangular fallback for voxels/SVGs with
    // click-through on: their bounding boxes cover empty pixels, which made
    // empty-space right-clicks look like object actions.
    const bounds = pickByBounds(camera, renderX, renderY);
    return bounds?.object?.kind === 'shape' ? bounds.object.id : null;
  }
  const overlayHit = waterOverlayHitAt(renderX, renderY, camera);
  if (overlayHit) return overlayHit.id;
  const sx = clamp(Math.floor(renderX), 0, Math.max(0, state.last.width - 1));
  const sy = clamp(Math.floor(renderY), 0, Math.max(0, state.last.height - 1));
  const ray = camera.rayFromScreen(renderX, renderY);
  let best = null;
  for (const entry of state.last.entries || []) {
    if (!objectVisible(entry.object)) continue;
    let alpha = 0;
    try {
      alpha = entry.off.getContext('2d').getImageData(sx, sy, 1, 1).data[3];
    } catch {
      alpha = 0;
    }
    if (alpha <= 8) continue;
    const t = planeRayT(entryViewPlane(entry.root, camera), ray.origin, ray.direction);
    if (t == null || t < 0) continue;
    const priority = Number(entry.priority) || 0;
    if (!best || priority > best.priority || (priority === best.priority && t < best.t)) {
      best = { object: entry.object, priority, t };
    }
  }
  return best?.object?.id || null;
}

// --- modal transforms ------------------------------------------------------


function partTransformContext(object, targetPart, deltas2x3) {
  const scene = object?.scene || object?.renderScene;
  if (!scene || !targetPart) return null;
  const deltas = deltas2x3 || {};
  let result = null;
  const collectBounds = (node, nodeMatrix, parentKey) => {
    let bounds = null;
    const visit = (current, matrix, keyOfParent) => {
      if (!isRenderTreeNode(current)) return;
      if (Array.isArray(current.bounds)) {
        const [x0, y0, x1, y1] = current.bounds;
        for (const [x, y] of [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]) {
          const [px, py] = M2.apply(matrix, x, y);
          if (!bounds) bounds = [px, py, px, py];
          else {
            if (px < bounds[0]) bounds[0] = px;
            if (py < bounds[1]) bounds[1] = py;
            if (px > bounds[2]) bounds[2] = px;
            if (py > bounds[3]) bounds[3] = py;
          }
        }
      }
      for (const child of current.children || []) {
        const childKey = partKey(child);
        const keyed = Boolean(childKey && childKey !== keyOfParent);
        const delta = keyed ? deltas[childKey] || null : null;
        const local = child.local || M2.identity();
        const childMatrix = delta
          ? M2.multiply(M2.multiply(matrix, delta), local)
          : M2.multiply(matrix, local);
        visit(child, childMatrix, childKey || keyOfParent);
      }
    };
    // current matrix already contains current.local.
    if (Array.isArray(node.bounds)) {
      const [x0, y0, x1, y1] = node.bounds;
      for (const [x, y] of [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]) {
        const [px, py] = M2.apply(nodeMatrix, x, y);
        if (!bounds) bounds = [px, py, px, py];
        else {
          if (px < bounds[0]) bounds[0] = px;
          if (py < bounds[1]) bounds[1] = py;
          if (px > bounds[2]) bounds[2] = px;
          if (py > bounds[3]) bounds[3] = py;
        }
      }
    }
    for (const child of node.children || []) {
      const childKey = partKey(child);
      const keyed = Boolean(childKey && childKey !== parentKey);
      const delta = keyed ? deltas[childKey] || null : null;
      const local = child.local || M2.identity();
      const childMatrix = delta
        ? M2.multiply(M2.multiply(nodeMatrix, delta), local)
        : M2.multiply(nodeMatrix, local);
      visit(child, childMatrix, childKey || parentKey);
    }
    return bounds;
  };
  const walk = (node, parentMatrix, parentKey) => {
    if (result || !isRenderTreeNode(node)) return;
    const key = partKey(node);
    const keyed = Boolean(key && key !== parentKey);
    const delta = keyed ? deltas[key] || null : null;
    const local = node.local || M2.identity();
    const matrix = delta
      ? M2.multiply(M2.multiply(parentMatrix, delta), local)
      : M2.multiply(parentMatrix, local);
    if (keyed && key === targetPart) {
      const effectiveDelta = delta || M2.identity();
      result = {
        parentMatrix: parentMatrix.slice(),
        local: local.slice(),
        delta: effectiveDelta.slice(),
        matrix: matrix.slice(),
        bounds: collectBounds(node, matrix, key),
      };
      return;
    }
    for (const child of node.children || []) walk(child, matrix, key || parentKey);
  };
  const root = scene.rootMatrix || scene.matrix || M2.identity();
  for (const child of scene.children || []) walk(child, root, null);
  return result;
}

function decomposePartAffine(matrix) {
  const [a, b, c, d, e, f] = matrix || [1, 0, 0, 1, 0, 0];
  const sx = Math.hypot(a, b) || 1;
  const det = a * d - b * c;
  const sy = det / sx || Math.hypot(c, d) || 1;
  const angle = (Math.atan2(b, a) * 180) / Math.PI;
  return {
    position: [e, f, 0],
    rotation: [0, 0, angle],
    scale: [sx, sy, 1],
  };
}

function pointerToObjectUser(object, camera, clientX, clientY) {
  if (!object || !camera || !state.last || !state.lastRegion) return null;
  const rect = canvas.getBoundingClientRect();
  const scale = canvasCssScale();
  const cssX = (clientX - rect.left) * scale.x;
  const cssY = (clientY - rect.top) * scale.y;
  const region = state.lastRegion;
  const renderX = ((cssX - region.x) * state.last.width) / region.w;
  const renderY = ((cssY - region.y) * state.last.height) / region.h;
  const root = objectRoot(object, camera);
  const unproject = planeUnprojector(camera, root);
  const point = unproject ? unproject(renderX, renderY) : null;
  return point ? [point[0], point[1]] : null;
}

function partUserTransformForModal(modal, { dx, dy, snapping, event }) {
  const [cx, cy] = modal.pivotUser;
  if (modal.action === 'grab') {
    const object = state.objects.find((entry) => entry.id === modal.partTarget.objectId);
    const current = pointerToObjectUser(object, state.lastCamera, event.clientX, event.clientY);
    if (!current) return null;
    let du = current[0] - modal.startUser[0];
    let dv = current[1] - modal.startUser[1];
    if (snapping) {
      du = snapToStep(du, SNAP_STEP.grab);
      dv = snapToStep(dv, SNAP_STEP.grab);
    }
    if (modal.axis === 'x') dv = 0;
    else if (modal.axis === 'y') du = 0;
    else if (modal.axis === 'z') { du = 0; dv = 0; }
    return M2.translate(du, dv);
  }
  if (modal.action === 'rotate') {
    if (modal.axis === 'x' || modal.axis === 'y') return M2.identity();
    let angle = Number.isFinite(modal.rotationAngle) ? modal.rotationAngle : -dx * 0.5;
    if (snapping && !Number.isFinite(modal.rotationAngle)) angle = snapToStep(angle, SNAP_STEP.rotate);
    return M2.rotate(angle, cx, cy);
  }
  if (modal.action === 'scale') {
    let factor = Math.max(0.02, 1 + (dx - dy) * 0.007);
    if (snapping) factor = Math.max(SNAP_STEP.scale, snapToStep(factor, SNAP_STEP.scale));
    let sx = factor;
    let sy = factor;
    if (modal.axis === 'x') sy = 1;
    else if (modal.axis === 'y') sx = 1;
    else if (modal.axis === 'z') { sx = 1; sy = 1; }
    return M2.multiply(
      M2.multiply(M2.translate(cx, cy), M2.scale(sx, sy)),
      M2.translate(-cx, -cy),
    );
  }
  return null;
}

function rootVectorToWorld(root, vx, vy) {
  return [
    root[0] * vx + root[4] * vy,
    root[1] * vx + root[5] * vy,
    root[2] * vx + root[6] * vy,
  ];
}

function worldVectorToRootUser(root, vector) {
  const ux = [root[0], root[1], root[2]];
  const vy = [root[4], root[5], root[6]];
  const a = dot3(ux, ux);
  const b = dot3(ux, vy);
  const c = dot3(vy, vy);
  const d = dot3(ux, vector);
  const e = dot3(vy, vector);
  const det = a * c - b * b;
  if (Math.abs(det) < 1e-12) return null;
  return [(d * c - b * e) / det, (a * e - b * d) / det];
}

function worldPointToRootUser(root, point) {
  return worldVectorToRootUser(root, [
    point[0] - root[12],
    point[1] - root[13],
    point[2] - root[14],
  ]);
}

function beginPartModal(action, primaryObject, primaryPartKey, keyMode) {
  const camera = state.lastCamera;
  if (!camera) return false;
  const entries = partSelectionEntries();
  const selected = entries.length ? entries : [{ objectId: primaryObject.id, part: primaryPartKey }];
  const targets = [];
  for (const item of selected) {
    const object = state.objects.find((entry) => entry.id === item.objectId);
    if (!object || object.kind !== 'svg') continue;
    const authored = authoredPartDeltas(object);
    const authoredTarget = authored[item.part] ? authored[item.part].slice() : M2.identity();
    const combined = objectPartPlacesFor(object) || {};
    const deltas = placeMatrices2x3(combined);
    const context = partTransformContext(object, item.part, keyMode ? deltas : authored);
    if (!context?.bounds) continue;
    const entry = keyMode ? ensureTimelinePreviewEntry(object) : null;
    const displayEntry = displayAnimationEntry(object);
    const pose = (keyMode ? entry?.matrix : displayEntry?.matrix) || object.matrix;
    const root = M4.multiply(objectDisplayMatrix(object, camera, pose), artworkPlacement(object.doc));
    const startDisplay = keyMode ? (context.delta ? context.delta.slice() : M2.identity()) : authoredTarget;
    const startAnim = keyMode && entry?.parts?.[item.part]
      ? matrixTo2x3Part(entry.parts[item.part])
      : (keyMode ? M2.identity() : null);
    let startRotation = null;
    if (keyMode && action === 'rotate') {
      startRotation = decomposePartAffine(startAnim || M2.identity()).rotation[2];
      const clip = selectedTimelineClip();
      const track = clip?.tracks.find((candidate) => candidate.target === object.id
        && (candidate.part || null) === item.part && candidate.property === 'rotation');
      const sampled = track ? sampleTrack(track, state.timelineTime) : null;
      if (Array.isArray(sampled) && Number.isFinite(Number(sampled[2]))) {
        startRotation = Number(sampled[2]);
      }
    }
    targets.push({
      objectId: object.id,
      part: item.part,
      object,
      pose: pose.slice(),
      root,
      parentMatrix: context.parentMatrix.slice(),
      bounds: context.bounds.slice(),
      pivotUser: [(context.bounds[0] + context.bounds[2]) / 2, (context.bounds[1] + context.bounds[3]) / 2],
      startPartDelta: authoredTarget,
      startAuthoredDelta: authoredTarget,
      startDisplayDelta: startDisplay,
      startAnimDelta: startAnim,
      startRotation,
      previewEntry: entry,
      lastAnimDelta: null,
      hadAuthored: Boolean(object.partTransforms?.[item.part]),
    });
  }
  if (!targets.length) return false;
  const primary = targets.find((target) => target.objectId === primaryObject.id
    && target.part === primaryPartKey) || targets[targets.length - 1];
  // Shared world pivot = centre of every selected part's world AABB. Converting
  // it into each object's plane keeps a cross-object multi-selection rotating
  // and scaling about the same point.
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const target of targets) {
    const [x0, y0, x1, y1] = target.bounds;
    for (const [x, y] of [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]) {
      const point = M4.transformPoint(target.root, x, y, 0);
      for (let axis = 0; axis < 3; axis++) {
        min[axis] = Math.min(min[axis], point[axis]);
        max[axis] = Math.max(max[axis], point[axis]);
      }
    }
  }
  const pivotWorld = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2];
  for (const target of targets) {
    const user = worldPointToRootUser(target.root, pivotWorld);
    if (user) target.pivotUser = user;
  }
  const startUser = pointerToObjectUser(primary.object, camera, state.pointer.x, state.pointer.y)
    || primary.pivotUser;
  // Freeze the retained layer scale budgets for the duration of a static part
  // modal. Scaling up live would otherwise cross quantize steps and re-bake the
  // whole plan mid-drag; like animation key mode, the drag updates only quad
  // models and the final larger-scale plan is baked once on confirm.
  const planBudgetsByObject = {};
  if (!keyMode) {
    for (const target of targets) {
      const object = target.object || state.objects.find((entry) => entry.id === target.objectId);
      if (!object || planBudgetsByObject[object.id]) continue;
      const parts = targets.filter((entry) => entry.objectId === object.id).map((entry) => entry.part);
      const info = objectPartPlanInfo(object, objectPartPlacesFor(object), parts);
      planBudgetsByObject[object.id] = { ...info.budgets };
    }
  }
  state.modal = {
    action,
    axis: null,
    kind: 'part',
    keyMode,
    objectIds: [...new Set(targets.map((target) => target.objectId))],
    partTargets: targets,
    partTarget: { objectId: primary.objectId, part: primary.part },
    startMatrices: Object.fromEntries(targets.map((target) => [target.objectId, target.pose.slice()])),
    startMatrix: primary.pose.slice(),
    startFov: state.camera.fov,
    startPointer: { x: state.pointer.x, y: state.pointer.y },
    pivot: pivotWorld,
    pivotUser: primary.pivotUser.slice(),
    startUser,
    planBudgetsByObject,
    rotationRaw: 0,
    rotationAngle: 0,
    rotationLastRender: null,
    rotationLastAngle: null,
    parentMatrix: primary.parentMatrix.slice(),
    startPartDelta: primary.startPartDelta.slice(),
    startAuthoredDelta: primary.startAuthoredDelta.slice(),
    startDisplayDelta: primary.startDisplayDelta.slice(),
    startAnimDelta: primary.startAnimDelta ? primary.startAnimDelta.slice() : null,
    previewEntry: primary.previewEntry,
    lastAnimDelta: null,
    hadAuthored: primary.hadAuthored,
    historyBefore: captureHistorySnapshot(),
  };
  canvas.classList.add('modal');
  updateModalHud();
  requestRender(1);
  return true;
}

function applyPartModalKeyframes(modal) {
  const clip = selectedTimelineClip();
  if (!clip) return false;
  const targets = modal.partTargets || (modal.partTarget ? [{
    objectId: modal.partTarget.objectId,
    part: modal.partTarget.part,
    object: state.objects.find((entry) => entry.id === modal.partTarget.objectId),
    previewEntry: modal.previewEntry,
    lastAnimDelta: modal.lastAnimDelta,
    startAnimDelta: modal.startAnimDelta,
    startRotation: modal.startRotation,
  }] : []);
  const appliedRotation = modal.action === 'rotate' && Number.isFinite(modal.rotationAngle)
    ? modal.rotationAngle
    : null;
  let changed = false;
  for (const target of targets) {
    const object = target.object || state.objects.find((entry) => entry.id === target.objectId);
    if (!object) continue;
    const entry = target.previewEntry || displayAnimationEntry(object);
    const start = target.startAnimDelta || M2.identity();
    let finalDelta = target.lastAnimDelta;
    if (!finalDelta && entry?.parts?.[target.part]) {
      finalDelta = matrixTo2x3Part(entry.parts[target.part]);
    }
    const turned = appliedRotation != null && Math.abs(appliedRotation) > 1e-4;
    if (!finalDelta && !turned) continue;
    if (!turned && Math.hypot(finalDelta[0] - start[0], finalDelta[1] - start[1],
      finalDelta[2] - start[2], finalDelta[3] - start[3],
      finalDelta[4] - start[4], finalDelta[5] - start[5]) < 1e-7) continue;
    let endTrs = decomposePartAffine(finalDelta || start);
    const startTrs = decomposePartAffine(start);
    let rotationChanged = Math.abs(endTrs.rotation[2] - startTrs.rotation[2]) > 1e-4;
    if (modal.action === 'rotate') {
      // Preserve the unwrapped accumulated angle: three full mouse orbits must
      // record as ~1080 degrees even though the final matrix equals the start
      // orientation modulo 360.
      const startRotation = Number.isFinite(target.startRotation)
        ? target.startRotation
        : startTrs.rotation[2];
      endTrs = {
        ...endTrs,
        rotation: [endTrs.rotation[0] || 0, endTrs.rotation[1] || 0, startRotation + (appliedRotation || 0)],
      };
      rotationChanged = Math.abs(appliedRotation || 0) > 1e-4;
    }
    const differs = (a, b, tolerance) => a.some((value, index) => Math.abs(value - b[index]) > tolerance);
    const pivot = partPivotForTrack(object, target.part) || [0, 0];
    // Tracks evaluate as T(pos) * T(pivot) * R * S * T(-pivot). Convert the
    // decomposed delta's origin translation into the stored position key so
    // rotating a single part around its own centre writes position 0 (not a
    // compensating offset), while shared-pivot multi-part rotation writes the
    // orbit offset needed to match the union pivot.
    const storedPosition = (trs) => {
      const rs = M2.multiply(M2.rotate(trs.rotation[2]), M2.scale(trs.scale[0], trs.scale[1]));
      const [px, py] = M2.apply(rs, pivot[0], pivot[1]);
      return [trs.position[0] + px - pivot[0], trs.position[1] + py - pivot[1], 0];
    };
    const endPosition = storedPosition(endTrs);
    const startPosition = storedPosition(startTrs);
    if (differs(endPosition, startPosition, 1e-5)) {
      setTimelineKeyValue(clip, object.id, target.part, 'position', state.timelineTime, endPosition, 'linear');
      changed = true;
    }
    if (rotationChanged) {
      setTimelineKeyValue(clip, object.id, target.part, 'rotation', state.timelineTime, endTrs.rotation, 'linear');
      changed = true;
    }
    if (differs(endTrs.scale, startTrs.scale, 1e-4)) {
      setTimelineKeyValue(clip, object.id, target.part, 'scale', state.timelineTime, endTrs.scale, 'linear');
      changed = true;
    }
  }
  return changed;
}

function startModal(action) {
  cancelViewSnap();
  // Freeze preview playback for the duration of a transform whether or not the
  // Timeline panel is open: a moving playhead would change keyframe time during
  // a drag and made the Edit tool behave differently outside the panel.
  if (state.timelinePreviewPlaying) pauseTimelinePreview();
  const cameraMode = cameraSelected();
  const cameraKeyEditing = cameraMode && cameraTimelineKeyEditing();
  if (cameraMode && !cameraKeyEditing) clearCameraAnimationPreview();
  const objects = cameraMode ? [] : selectedObjects();
  const object = cameraMode ? null : selectedObject();
  if (!objects.length && !cameraMode) return;
  const keyMode = timelineEditingActive() && (cameraMode ? cameraKeyEditing : objects.length > 0);
  const partEntries = cameraMode ? [] : partSelectionEntries();
  if (partEntries.length) {
    const primaryPart = state.selectedPart
      && partEntries.some((entry) => samePartEntry(entry, state.selectedPart))
      ? state.selectedPart
      : partEntries[partEntries.length - 1];
    const primaryObject = state.objects.find((entry) => entry.id === primaryPart.objectId);
    if (primaryObject) {
      beginPartModal(action, primaryObject, primaryPart.part, keyMode);
      return;
    }
  }
  const resolvedAttachments = keyMode ? null : resolveEditorAttachmentMatrices();
  const startAttachments = {};
  for (const entry of objects) {
    const attachment = attachmentForObject(entry);
    if (attachment) {
      startAttachments[attachmentKey('object', entry.id)] = {
        ...JSON.parse(JSON.stringify(attachment)),
        local: attachmentLocalSnapshot(attachment),
        follow: attachmentFollowSnapshot(attachment),
      };
    }
  }
  if (cameraMode && !keyMode) {
    const attachment = attachmentForCamera(state.camera);
    if (attachment) {
      startAttachments[attachmentKey('camera', state.camera.id)] = {
        ...JSON.parse(JSON.stringify(attachment)),
        local: attachmentLocalSnapshot(attachment),
        follow: attachmentFollowSnapshot(attachment),
      };
    }
  }
  const startMatrices = {};
  for (const entry of objects) {
    let pose = entry.matrix;
    if (keyMode) {
      const preview = ensureTimelinePreviewEntry(entry);
      if (preview?.matrix) pose = preview.matrix;
    } else {
      const attached = resolvedAttachments?.get(attachmentKey('object', entry.id));
      if (attached) pose = attached;
    }
    startMatrices[entry.id] = pose.slice();
  }
  const cameraAttached = cameraMode && !keyMode
    ? resolvedAttachments?.get(attachmentKey('camera', state.camera.id))
    : null;
  const matrix = cameraMode
    ? ((keyMode && state.cameraAnimationPreview)
      ? state.cameraAnimationPreview.matrix.slice()
      : (cameraAttached || state.camera.matrix).slice())
    : (startMatrices[object?.id] || object?.matrix || M4.identity()).slice();
  const pivot = objects.length > 1
    ? objectsWorldBounds(objects).center
    : positionOf(matrix);
  // A camera cannot project its own eye into its own view (view z = 0 fails
  // near clipping and worldPerPixelAt collapses to the near plane), which made
  // camera view G in camera view move by microscopic amounts. Grab measures
  // pointer scale at a reference point in front of the camera instead; rotate
  // keeps the eye pivot so the camera turns in place.
  let grabPivot = null;
  if (cameraMode) {
    const forward = [matrix[8], matrix[9], matrix[10]];
    const eye = positionOf(matrix);
    const center = sceneBounds().center;
    const distance = Math.max(20, Math.min(5000,
      dot3(forward, [center[0] - eye[0], center[1] - eye[1], center[2] - eye[2]])));
    grabPivot = [
      eye[0] + forward[0] * distance,
      eye[1] + forward[1] * distance,
      eye[2] + forward[2] * distance,
    ];
  }
  state.modal = {
    action,
    axis: null,
    kind: cameraMode ? 'camera' : 'object',
    keyMode,
    grabPivot,
    objectIds: objects.map((entry) => entry.id),
    startMatrices,
    startAttachments,
    startMatrix: matrix.slice(),
    startFov: cameraMode && keyMode && state.cameraAnimationPreview
      ? state.cameraAnimationPreview.fov
      : state.camera.fov,
    startPointer: { x: state.pointer.x, y: state.pointer.y },
    pivot,
    rotationRaw: 0,
    rotationAngle: 0,
    rotationLastRender: null,
    rotationLastAngle: null,
    historyBefore: captureHistorySnapshot(),
  };
  canvas.classList.add('modal');
  updateModalHud();
}

function pointerToRenderPoint(clientX, clientY, camera, region) {
  const rect = canvas.getBoundingClientRect();
  const scale = canvasCssScale();
  const cssX = (clientX - rect.left) * scale.x;
  const cssY = (clientY - rect.top) * scale.y;
  const width = state.last?.width || region.w;
  const height = state.last?.height || region.h;
  return [
    ((cssX - region.x) * width) / Math.max(1, region.w),
    ((cssY - region.y) * height) / Math.max(1, region.h),
  ];
}

/**
 * Accumulate pointer rotation around the projected pivot. A pointer orbiting
 * the pivot contributes the unwrapped signed angle (clockwise positive in
 * screen space), so repeated circles add continuously past +/-180 and beyond
 * one full turn instead of flipping direction when horizontal movement reverses.
 * Straight radial drags keep the legacy horizontal-dx rotation behaviour.
 */
function updateModalRotation(modal, event, camera, region, snapping) {
  const start = pointerToRenderPoint(modal.startPointer.x, modal.startPointer.y, camera, region);
  if (!modal.rotationLastRender) {
    modal.rotationLastRender = start;
    const projected = projectWorld(modal.pivot, M4.identity(), camera);
    modal.rotationPivotRender = projected ? [projected[0], projected[1]] : null;
    if (modal.rotationPivotRender) {
      const dx0 = start[0] - modal.rotationPivotRender[0];
      const dy0 = start[1] - modal.rotationPivotRender[1];
      modal.rotationLastAngle = Math.hypot(dx0, dy0) > 6 ? Math.atan2(dy0, dx0) : null;
    }
  }
  const current = pointerToRenderPoint(event.clientX, event.clientY, camera, region);
  const previous = modal.rotationLastRender;
  const stepDx = current[0] - previous[0];
  let increment = -0.5 * stepDx;
  if (modal.rotationPivotRender) {
    const [px, py] = modal.rotationPivotRender;
    const prevVx = previous[0] - px;
    const prevVy = previous[1] - py;
    const currVx = current[0] - px;
    const currVy = current[1] - py;
    const prevRadius = Math.hypot(prevVx, prevVy);
    const currRadius = Math.hypot(currVx, currVy);
    const currentAngle = currRadius > 6 ? Math.atan2(currVy, currVx) : null;
    if (modal.rotationLastAngle != null && prevRadius > 6 && currentAngle != null) {
      let diff = currentAngle - modal.rotationLastAngle;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      const moveDistance = Math.hypot(current[0] - previous[0], current[1] - previous[1]);
      const tangential = Math.abs(diff) * (prevRadius + currRadius) * 0.5;
      const fraction = moveDistance > 0.25 ? tangential / moveDistance : 0;
      if (fraction > 0.35 && Math.abs(diff) > 1e-5) {
        const degrees = (diff * 180) / Math.PI;
        // Part M2 rotates clockwise for positive angle in y-down artwork space;
        // 3D object/camera axisAngle rotates clockwise for negative angle.
        increment = modal.kind === 'part' ? degrees : -degrees;
      }
      modal.rotationLastAngle = currentAngle;
    } else if (currentAngle != null) {
      modal.rotationLastAngle = currentAngle;
    }
  }
  modal.rotationRaw = (Number(modal.rotationRaw) || 0) + increment;
  modal.rotationAngle = snapping
    ? snapToStep(modal.rotationRaw, SNAP_STEP.rotate)
    : modal.rotationRaw;
  modal.rotationLastRender = current;
}

function updateModal(event) {
  const modal = state.modal;
  if (!modal || !state.lastCamera || !state.lastRegion) return;
  const cssScale = canvasCssScale();
  const dx = (event.clientX - modal.startPointer.x) * cssScale.x;
  const dy = (event.clientY - modal.startPointer.y) * cssScale.y;
  const snapping = Boolean(event.ctrlKey || event.metaKey);
  modal.snapping = snapping;
  if (modal.action === 'rotate') {
    updateModalRotation(modal, event, state.lastCamera, state.lastRegion, snapping);
  }
  if (modal.kind === 'part') {
    const primaryTarget = modal.partTargets?.find((target) => target.objectId === modal.partTarget?.objectId
      && target.part === modal.partTarget?.part) || modal.partTargets?.[modal.partTargets.length - 1];
    if (!primaryTarget) return;
    const userTransform = partUserTransformForModal(modal, { dx, dy, snapping, event });
    if (!userTransform) return;
    const allSameObject = modal.partTargets.every((target) => target.objectId === primaryTarget.objectId);
    for (const target of modal.partTargets) {
      let transform = userTransform;
      if (!allSameObject) {
        if (modal.action === 'grab') {
          const worldDelta = rootVectorToWorld(primaryTarget.root, userTransform[4], userTransform[5]);
          const local = worldVectorToRootUser(target.root, worldDelta) || [0, 0];
          transform = M2.translate(local[0], local[1]);
        } else if (modal.action === 'rotate') {
          const angle = Number.isFinite(modal.rotationAngle)
            ? modal.rotationAngle
            : Math.atan2(userTransform[1], userTransform[0]) * 180 / Math.PI;
          transform = M2.rotate(angle, target.pivotUser[0], target.pivotUser[1]);
        } else if (modal.action === 'scale') {
          const sx = userTransform[0];
          const sy = userTransform[3];
          const [cx, cy] = target.pivotUser;
          transform = M2.multiply(
            M2.multiply(M2.translate(cx, cy), M2.scale(sx, sy)),
            M2.translate(-cx, -cy),
          );
        }
      }
      const parentInverse = M2.invert(target.parentMatrix) || M2.identity();
      const applyUser = (start) => M2.multiply(
        parentInverse,
        M2.multiply(transform, M2.multiply(target.parentMatrix, start)),
      );
      if (modal.keyMode) {
        const newDisplay = applyUser(target.startDisplayDelta);
        const authoredInverse = M2.invert(target.startAuthoredDelta) || M2.identity();
        const animated = M2.multiply(newDisplay, authoredInverse);
        target.lastAnimDelta = animated;
        if (target.objectId === primaryTarget.objectId && target.part === primaryTarget.part) {
          modal.lastAnimDelta = animated;
        }
        const entry = target.previewEntry || ensureTimelinePreviewEntry(target.object);
        if (entry) {
          target.previewEntry = entry;
          entry.parts = entry.parts || {};
          entry.parts[target.part] = M4.lift(animated);
          entry.animated = true;
        }
      } else {
        setAuthoredPartMatrix(target.object, target.part, applyUser(target.startPartDelta), {
          refreshPivots: false,
        });
      }
    }
    updateInspector();
    updateModalHud();
    requestRender(0.35);
    return;
  }
  const result = modalTransform({
    modal,
    dx,
    dy,
    camera: state.lastCamera,
    region: state.lastRegion,
    snapping,
    fovMin: FOV_MIN,
    fovMax: FOV_MAX,
  });
  if (!result) return;
  if (result.fov != null) {
    if (modal.kind === 'camera' && modal.keyMode) {
      const preview = state.cameraAnimationPreview || {
        ...state.camera,
        matrix: modal.startMatrix.slice(),
        fov: modal.startFov,
      };
      state.cameraAnimationPreview = { ...preview, fov: result.fov };
      state.cameraAnimationPreviewActive = true;
    } else {
      state.camera.fov = result.fov;
    }
  }
  if (modal.kind === 'object' && result.groupTransform) {
    for (const id of modal.objectIds) {
      const entry = state.objects.find((candidate) => candidate.id === id);
      if (!entry) continue;
      const next = M4.multiply(result.groupTransform, modal.startMatrices[id]);
      if (modal.keyMode) setTimelinePreviewMatrix(id, next);
      else {
        const attachment = attachmentForObject(entry);
        if (attachment) updateAttachmentLocalFromWorld(attachment, next);
        else entry.matrix = next;
      }
    }
  } else if (modal.kind === 'camera' && result.groupTransform) {
    if (modal.keyMode) {
      const preview = state.cameraAnimationPreview || {
        ...state.camera,
        matrix: modal.startMatrix.slice(),
        fov: modal.startFov,
      };
      state.cameraAnimationPreview = {
        ...preview,
        matrix: M4.multiply(result.groupTransform, modal.startMatrix),
      };
      state.cameraAnimationPreviewActive = true;
    } else {
      const nextCamera = M4.multiply(result.groupTransform, modal.startMatrix);
      const attachment = attachmentForCamera(state.camera);
      if (attachment) updateAttachmentLocalFromWorld(attachment, nextCamera);
      else state.camera.matrix = nextCamera;
      refreshCameraTimelineInputs();
    }
  }
  updateInspector();
  updateModalHud();
  requestRender(0.35);
}

function confirmModal() {
  if (!state.modal) return;
  const modal = state.modal;
  if (modal.kind === 'part' && modal.partTarget) {
    const property = modal.action === 'grab'
      ? 'position'
      : (modal.action === 'rotate' ? 'rotation' : 'scale');
    if (modal.keyMode) {
      const changed = applyPartModalKeyframes(modal);
      state.modal = null;
      canvas.classList.remove('modal');
      updateModalHud();
      if (changed) {
        state.timelineKey = {
          target: modal.partTarget.objectId,
          part: modal.partTarget.part,
          property,
          time: state.timelineTime,
        };
        pushHistory(modal.historyBefore);
      }
      syncTimelineUI();
      applyTimelinePreview();
      updateObjectList();
      updateInspector();
      requestRender(1);
      return;
    }
    const targets = modal.partTargets || [{
      objectId: modal.partTarget.objectId,
      part: modal.partTarget.part,
      object: state.objects.find((entry) => entry.id === modal.partTarget.objectId),
    }];
    state.modal = null;
    canvas.classList.remove('modal');
    updateModalHud();
    for (const target of targets) {
      if (target.object) refreshObjectPartTrackPivots(target.object);
    }
    pushHistory(modal.historyBefore);
    updateObjectList();
    updateInspector();
    requestRender(1);
    return;
  }
  if (modal.keyMode && modal.kind === 'camera') {
    const preview = state.cameraAnimationPreview || {
      ...state.camera,
      matrix: modal.startMatrix.slice(),
      fov: modal.startFov,
    };
    const pose = M4.decompose(preview.matrix);
    const changed = modal.action === 'scale'
      ? writeCameraTimelineKeyPose({ fov: preview.fov })
      : writeCameraTimelineKeyPose({ position: pose.position, rotation: pose.rotation });
    state.modal = null;
    canvas.classList.remove('modal');
    updateModalHud();
    if (changed) {
      state.cameraAnimTime = state.timelineTime;
      pushHistory(modal.historyBefore);
      markProjectDirty();
    }
    syncCameraAnimationUI();
    syncTimelineUI();
    applyTimelinePreview();
    updateObjectList();
    updateInspector();
    requestRender(1);
    return;
  }
  if (modal.keyMode) {
    const changed = applyModalKeyframes(modal);
    state.modal = null;
    canvas.classList.remove('modal');
    updateModalHud();
    if (changed) {
      const property = modal.action === 'grab'
        ? 'position'
        : (modal.action === 'rotate' ? 'rotation' : 'scale');
      state.timelineKey = {
        target: modal.objectIds[0],
        part: null,
        property,
        time: state.timelineTime,
      };
      pushHistory(modal.historyBefore);
      markProjectDirty();
    }
    syncTimelineUI();
    applyTimelinePreview();
    updateInspector();
    requestRender(1);
    return;
  }
  const historyBefore = modal.historyBefore;
  state.modal = null;
  canvas.classList.remove('modal');
  updateModalHud();
  pushHistory(historyBefore);
  requestRender(1);
}

function cancelModal() {
  if (!state.modal) return;
  if (state.modal.kind === 'part' && state.modal.partTarget) {
    const modal = state.modal;
    if (!modal.keyMode) {
      const targets = modal.partTargets || [{
        objectId: modal.partTarget.objectId,
        part: modal.partTarget.part,
        object: state.objects.find((entry) => entry.id === modal.partTarget.objectId),
        hadAuthored: modal.hadAuthored,
        startPartDelta: modal.startPartDelta,
      }];
      for (const target of targets) {
        const object = target.object || state.objects.find((entry) => entry.id === target.objectId);
        if (!object) continue;
        setAuthoredPartMatrix(
          object,
          target.part,
          target.hadAuthored ? target.startPartDelta : null,
        );
      }
    }
    state.modal = null;
    canvas.classList.remove('modal');
    updateModalHud();
    if (modal.keyMode) applyTimelinePreview();
    updateObjectList();
    updateInspector();
    requestRender(1);
    return;
  }
  if (state.modal.keyMode) {
    state.modal = null;
    canvas.classList.remove('modal');
    updateInspector();
    updateModalHud();
    applyTimelinePreview();
    requestRender(1);
    return;
  }
  const startAttachments = state.modal.startAttachments || {};
  if (state.modal.kind === 'object') {
    for (const id of state.modal.objectIds || []) {
      const object = state.objects.find((entry) => entry.id === id);
      if (!object) continue;
      const key = attachmentKey('object', id);
      const snapshot = startAttachments[key];
      if (snapshot) {
        const current = attachmentForObject(object) || (state.attachments || []).find((entry) => (
          entry.child?.kind === 'object' && entry.child?.id === id
        ));
        if (current) {
          current.local = attachmentLocalSnapshot(snapshot);
          current.follow = attachmentFollowSnapshot(snapshot);
        }
      } else {
        object.matrix = state.modal.startMatrices[id].slice();
      }
    }
  } else {
    const snapshot = startAttachments[attachmentKey('camera', state.camera.id)];
    if (snapshot) {
      const current = attachmentForCamera(state.camera) || (state.attachments || []).find((entry) => (
        entry.child?.kind === 'camera' && entry.child?.id === state.camera.id
      ));
      if (current) {
        current.local = attachmentLocalSnapshot(snapshot);
        current.follow = attachmentFollowSnapshot(snapshot);
      }
    } else {
      state.camera.matrix = state.modal.startMatrix;
      state.camera.fov = state.modal.startFov;
    }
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
  const partTargets = state.modal.partTargets || [];
  const partObject = state.modal.partTarget
    ? state.objects.find((entry) => entry.id === state.modal.partTarget.objectId)
    : null;
  const partPrefix = partTargets.length > 1
    ? `${partTargets.length} parts · `
    : (partObject ? `${vectorPartLabel(partObject, state.modal.partTarget.part)} · ` : '');
  text.textContent = `${state.modal.keyMode ? 'Key · ' : ''}${partPrefix}${labels[state.modal.action] || ''}`;
  modalHud.appendChild(text);
  if (axis) {
    const axisSpan = document.createElement('span');
    axisSpan.className = `axis-${axis}`;
    axisSpan.textContent = ` ${axis.toUpperCase()}`;
    modalHud.appendChild(axisSpan);
  }
  if (state.modal.action === 'rotate' && Number.isFinite(state.modal.rotationAngle)) {
    const angleSpan = document.createElement('span');
    angleSpan.className = 'modal-angle';
    angleSpan.style.color = '#8b8d96';
    angleSpan.textContent = ` ${Math.round(state.modal.rotationAngle)}°`;
    modalHud.appendChild(angleSpan);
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
  // The orbit camera is the reliable navigation reference. In particular, a
  // camera object that has never been aimed can point away from the scene; use
  // the orbit view's eye-to-target direction so Frame camera lands on the same
  // side of the artwork instead of behind it.
  const orbit = buildOrbitCamera(canvas.width, canvas.height);
  const orbitEye = orbit.eye;
  let direction = normalize3([
    orbitEye[0] - center[0],
    orbitEye[1] - center[1],
    orbitEye[2] - center[2],
  ]);
  if (Math.hypot(direction[0], direction[1], direction[2]) < 1e-6) {
    const yaw = rad(state.view.yaw);
    const pitch = rad(state.view.pitch);
    direction = [Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch)];
  }
  const [resW, resH] = camera.resolution;
  const horizontal = rad(camera.fov) / 2;
  const vertical = Math.atan(Math.tan(horizontal) * (resH / Math.max(resW, 1)));
  const fit = Math.min(horizontal, vertical);
  // World Y is singular when the view is straight down or up; use the same Z-up
  // choice as the orbit camera so Frame camera does not mirror the top view.
  const up = Math.abs(direction[1]) > 0.999
    ? [0, 0, direction[1] > 0 ? 1 : -1]
    : [0, 1, 0];
  // A fisheye's fov is a hidden perspective baseline, not its field; the old
  // radius formula put the camera at the 60 degree baseline and left the scene
  // as a small dot inside a 180 degree disc. Frame it by distance instead.
  if (camera.lens === 'fisheye' && state.objects.length) {
    const startEye = [
      center[0] + direction[0] * Math.max(radius * 12, 1),
      center[1] + direction[1] * Math.max(radius * 12, 1),
      center[2] + direction[2] * Math.max(radius * 12, 1),
    ];
    const provisional = M4.invert(M4.lookAt(startEye, center, up));
    const framed = provisional
      ? solveFisheyeDolly(state.objects, provisional, [resW, resH], 0.08)
      : null;
    if (framed) {
      camera.matrix = framed;
      camera.orthoHeight = radius * 2.2;
      updateInspector();
      markProjectDirty();
      requestRender(1);
      return;
    }
  }
  let distance = (radius / Math.tan(fit)) * 1.55;
  if (state.view.lens === 'perspective' && camera.lens === 'perspective') {
    // Match the orbit view's framing through the camera's own FOV, rather than
    // fitting with the orbit FOV and leaving a wide camera far behind.
    const orbitDistance = state.view.distance / Math.max(state.view.zoom, 1e-6);
    distance = orbitDistance * Math.tan(rad(state.view.fov) / 2) / Math.tan(horizontal);
  }
  const eye = [
    center[0] + direction[0] * distance,
    center[1] + direction[1] * distance,
    center[2] + direction[2] * distance,
  ];
  camera.matrix = M4.invert(M4.lookAt(eye, center, up));
  camera.orthoHeight = state.view.lens === 'orthographic'
    ? state.view.orthoHeight
    : radius * 2.2;
  updateInspector();
  markProjectDirty();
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
  for (let pass = 0; pass < 8; pass++) {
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

// Field-of-view fit for a projective camera. The horizontal FOV is the one the
// slider and the camera store; the vertical constraint converts through the
// camera's own aspect. Objects whose AABB crosses the near plane, or that need
// more than the 170 degree maximum, are not counted as fitted.
function perspectiveFit(objects, view, aspect, marginFactor) {
  let accepted = 0;
  let maxX = 0;
  let maxY = 0;
  const near = 0.05;
  for (const object of objects) {
    const points = boundsCorners(objectWorldBounds(object)).map((point) => viewPoint(view, point));
    let objectX = 0;
    let objectY = 0;
    let visible = true;
    for (const point of points) {
      if (point[2] <= near) { visible = false; break; }
      objectX = Math.max(objectX, Math.abs(point[0]) / point[2]);
      objectY = Math.max(objectY, Math.abs(point[1]) / point[2]);
    }
    if (!visible) continue;
    const required = deg(2 * Math.atan(Math.max(
      objectX / marginFactor,
      (objectY * aspect) / marginFactor,
    )));
    if (required > FOV_MAX) continue;
    accepted += 1;
    maxX = Math.max(maxX, objectX);
    maxY = Math.max(maxY, objectY);
  }
  if (!accepted) return null;
  const fov = clamp(deg(2 * Math.atan(Math.max(
    maxX / marginFactor,
    (maxY * aspect) / marginFactor,
  ))), FOV_MIN, FOV_MAX);
  return { accepted, fov };
}

function orthographicFit(objects, view, aspect, marginFactor) {
  let accepted = 0;
  let maxX = 0;
  let maxY = 0;
  const near = 0.05;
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
  if (!accepted) return null;
  const orthoHeight = Math.max(0.01, (2 * Math.max(maxY, maxX / aspect)) / marginFactor);
  return { accepted, orthoHeight };
}

// A fisheye's strength slider widens the field, but wider is the opposite of
// what Fit usually needs: a selection well inside a 60 degree baseline must be
// magnified, and no amount of extra warp can do that. Fit therefore solves the
// lens's perspective baseline (the invisible `fov` scale) first and preserves
// the authored strength when the selection already fits. Warp grows only when
// even the widest baseline cannot reach the selection.
//
// The old solver only searched warp, so it reset strength to 0 and still left
// the selection at 40 % of the frame. The UI still has one field control; the
// baseline is a fit parameter, not a second slider.
function fisheyeFit(objects, view, resW, resH, warp, numericMargin) {
  const makeFisheye = (fov, strength) => createCamera({
    type: 'fisheye',
    view,
    width: resW,
    height: resH,
    fov,
    warp: strength,
  });
  const padX = resW * numericMargin;
  const padY = resH * numericMargin;
  const fits = (camera, pointSets) => {
    for (const points of pointSets) {
      for (const point of points) {
        const projected = camera.projectView(point[0], point[1], point[2]);
        if (!Number.isFinite(projected[0]) || !Number.isFinite(projected[1])) return false;
        if (projected[0] < padX || projected[0] > resW - padX ||
            projected[1] < padY || projected[1] > resH - padY) return false;
      }
    }
    return true;
  };

  // Acceptance is decided by the largest possible field, so an object behind
  // the rim is not counted as fitted merely because a narrower framing missed
  // it.
  const maxCamera = makeFisheye(FOV_MAX, 1);
  const acceptedSets = [];
  for (const object of objects) {
    const points = boundsCorners(objectWorldBounds(object)).map((point) => viewPoint(view, point));
    const projected = points.map((point) => maxCamera.projectView(point[0], point[1], point[2]));
    if (projected.every((point) => Number.isFinite(point[0]) && Number.isFinite(point[1]) &&
      point[0] >= padX && point[0] <= resW - padX &&
      point[1] >= padY && point[1] <= resH - padY)) {
      acceptedSets.push(points);
    }
  }
  if (!acceptedSets.length) return null;

  if (!fits(makeFisheye(FOV_MAX, warp), acceptedSets)) {
    let lo = warp;
    let hi = 1;
    if (!fits(makeFisheye(FOV_MAX, 1), acceptedSets)) return null;
    for (let i = 0; i < 28; i++) {
      const mid = (lo + hi) / 2;
      if (fits(makeFisheye(FOV_MAX, mid), acceptedSets)) hi = mid;
      else lo = mid;
    }
    return { accepted: acceptedSets.length, fov: FOV_MAX, warp: hi };
  }

  // Larger fov means a wider field and therefore smaller content. Find the
  // smallest fov that still contains every accepted corner: that is the
  // tightest crop at the authored strength.
  let lo = FOV_MIN;
  let hi = FOV_MAX;
  for (let i = 0; i < 28; i++) {
    const mid = (lo + hi) / 2;
    if (fits(makeFisheye(mid, warp), acceptedSets)) hi = mid;
    else lo = mid;
  }
  return { accepted: acceptedSets.length, fov: hi, warp };
}

// A fisheye's strength is not a zoom: at a fixed strength the projection
// compresses the middle of the frame, so changing the perspective baseline
// cannot make a small, distant selection fill the view. Aim & fit therefore
// also solves a dolly: it moves the eye along the camera's current forward
// axis and keeps the orientation, which preserves whatever centring rotation
// the fit has already applied. The closest position that still contains every
// selected AABB is the tightest crop.
function solveFisheyeDolly(objects, baseMatrix, resolution, margin) {
  const [resW, resH] = resolution;
  const padX = resW * margin;
  const padY = resH * margin;
  const forward = normalize3([baseMatrix[8], baseMatrix[9], baseMatrix[10]]);
  const baseEye = positionOf(baseMatrix);
  const center = objectsWorldBounds(objects).center;
  const forwardDistance = (center[0] - baseEye[0]) * forward[0]
    + (center[1] - baseEye[1]) * forward[1]
    + (center[2] - baseEye[2]) * forward[2];
  const worldSets = objects.map((object) => boundsCorners(objectWorldBounds(object)));
  const cameraAt = (offset) => {
    const matrix = M4.multiply(
      M4.translate(forward[0] * offset, forward[1] * offset, forward[2] * offset),
      baseMatrix,
    );
    const view = M4.invert(matrix);
    if (!view) return null;
    return {
      matrix,
      view,
      camera: createCamera({
        type: 'fisheye',
        view,
        width: resW,
        height: resH,
        fov: state.camera.fov,
        warp: state.camera.warp,
      }),
    };
  };
  const fits = (offset) => {
    const built = cameraAt(offset);
    if (!built) return false;
    for (const points of worldSets) {
      for (const point of points) {
        const v = M4.transform(built.view, point[0], point[1], point[2]);
        const projected = built.camera.projectView(v[0], v[1], v[2]);
        if (!Number.isFinite(projected[0]) || !Number.isFinite(projected[1])) return false;
        if (projected[0] < padX || projected[0] > resW - padX ||
            projected[1] < padY || projected[1] > resH - padY) return false;
      }
    }
    return true;
  };

  if (!fits(0)) {
    // Back off until everything is inside, then binary search the closest
    // position that still fits.
    let far = 0;
    let step = Math.max(10, Math.abs(forwardDistance) * 0.1);
    for (let i = 0; i < 40 && !fits(far); i++) {
      far -= step;
      step *= 2;
    }
    if (!fits(far)) return null;
    let lo = far;
    let hi = 0;
    for (let i = 0; i < 48; i++) {
      const mid = (lo + hi) / 2;
      if (fits(mid)) lo = mid;
      else hi = mid;
    }
    return cameraAt(lo)?.matrix || null;
  }

  // Everything fits at the current position, so move forward until it does
  // not. Stop before the selection centre so a fisheye cannot move through the
  // artwork and frame its back side.
  let near = 0;
  let step = Math.max(1, Math.abs(forwardDistance) * 0.05);
  const cap = forwardDistance > 0 ? forwardDistance * 0.98 : 0;
  while (near < cap && fits(near)) {
    near = Math.min(cap, near + step);
    step *= 1.6;
  }
  if (fits(near)) return cameraAt(near)?.matrix || null;
  let lo = 0;
  let hi = near;
  for (let i = 0; i < 48; i++) {
    const mid = (lo + hi) / 2;
    if (fits(mid)) lo = mid;
    else hi = mid;
  }
  return cameraAt(lo)?.matrix || null;
}

function cameraSelectionAspect(objects) {
  const [resW, resH] = state.camera.resolution;
  const camera = buildCameraObjectCamera(resW, resH);
  const view = M4.invert(state.camera.matrix);
  if (!view) return null;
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
  const width = maxX - minX;
  const height = maxY - minY;
  return width > 1e-6 && height > 1e-6 ? width / height : null;
}

function cropCameraResolutionToSelection(objects) {
  if (state.camera.cropAspect === false || state.camera.lens === 'fisheye') return false;
  const aspect = cameraSelectionAspect(objects);
  if (!aspect) return false;
  const [width, height] = state.camera.resolution;
  let nextWidth = width;
  let nextHeight = height;
  if (aspect > width / Math.max(height, 1)) {
    nextHeight = clamp(Math.round(width / aspect), 16, 4096);
  } else {
    nextWidth = clamp(Math.round(height * aspect), 16, 4096);
  }
  if (nextWidth === width && nextHeight === height) return false;
  state.camera.resolution = [nextWidth, nextHeight];
  return true;
}

// Fit reads the camera's own resolution aspect. It never uses the viewport:
// changing a later export size must not silently alter the stored FOV, and a
// 16:9 camera viewed in a 4:3 editor must still frame as a 16:9 camera.
//
// The aim pass alternates centring and fitting. Centring rotates the camera to
// put the projected selection bounds at the frame centre; that rotation changes
// which FOV is required. The old order fitted first and centred last, so the
// final frame could crop the very corners the fit had measured. Now the final
// operation is always a fit, with a verification pass that widens the field if
// the centred orientation needs more room.
function fitCameraToSelection({ aim = false, distance = null, margin = null, cameraCard = null } = {}) {
  const objects = selectedObjects();
  if (!objects.length) {
    badgeEl.textContent = 'select objects to fit the camera to';
    return false;
  }
  if (!cameraSelected() && !cameraCard) {
    badgeEl.textContent = 'select the camera to fit its view';
    return false;
  }
  const marginInput = cameraCard
    ? cameraCard.querySelector('[data-pinned-id="fit-margin"]')
    : fitMargin;
  const distanceInput = cameraCard
    ? cameraCard.querySelector('[data-pinned-id="fit-distance"]')
    : fitDistance;
  if (margin != null && marginInput) {
    marginInput.value = String(clamp(Number(margin) || 0, 0, 45));
  }
  const numericMargin = clamp(Number(marginInput?.value) || 0, 0, 45) / 100;
  const marginFactor = Math.max(0.05, 1 - 2 * numericMargin);
  const explicitDistance = distance == null ? readFitDistance(distanceInput) : Number(distance);
  const fitDistanceValue = Number.isFinite(explicitDistance) && explicitDistance > 0
    ? explicitDistance : null;

  const before = captureHistorySnapshot();
  const saved = {
    matrix: state.camera.matrix.slice(),
    fov: state.camera.fov,
    orthoHeight: state.camera.orthoHeight,
    warp: state.camera.warp,
    resolution: [...state.camera.resolution],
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

    const lens = state.camera.lens;
    if (lens !== 'fisheye') cropCameraResolutionToSelection(objects);
    let [resW, resH] = state.camera.resolution;
    let aspect = resW / Math.max(resH, 1);
    let accepted = 0;
    const passes = aim ? 8 : 1;
    // A fixed-strength fisheye is framed by distance: its strength widens the
    // field and its hidden perspective baseline is not a zoom. Each pass
    // dollies along the current forward axis, then recentres, so the next
    // dolly starts from a centred view. The field fit is skipped in this mode:
    // shrinking the baseline moved the projected bounds again and started a
    // centre/scale feedback loop.
    const solveFisheye = aim && lens === 'fisheye' && fitDistanceValue == null;
    for (let pass = 0; pass < passes; pass++) {
      if (lens !== 'fisheye' && cropCameraResolutionToSelection(objects)) {
        [resW, resH] = state.camera.resolution;
        aspect = resW / Math.max(resH, 1);
      }
      let dollySolved = false;
      if (solveFisheye) {
        const solved = solveFisheyeDolly(
          objects, state.camera.matrix, state.camera.resolution, numericMargin,
        );
        if (solved) {
          state.camera.matrix = solved;
          dollySolved = true;
        }
      }
      // Orthographic projection does not depend on depth, and looking at the
      // selection centre already puts that centre at the screen centre. The
      // other lenses need the projected bounds centred, which is a rotation.
      if (aim && lens !== 'orthographic') centerAimCamera(objects);
      const view = M4.invert(state.camera.matrix);
      if (!view) throw new Error('camera orientation is singular');
      let result = null;
      if (lens === 'perspective') {
        result = perspectiveFit(objects, view, aspect, marginFactor);
        if (result) state.camera.fov = result.fov;
      } else if (lens === 'orthographic') {
        result = orthographicFit(objects, view, aspect, marginFactor);
        if (result) state.camera.orthoHeight = result.orthoHeight;
      } else if (dollySolved) {
        // The dolly already contains every object at the authored strength and
        // baseline. Running the field solver here would shrink the baseline,
        // move the projected bounds again, and start a centre/scale feedback
        // loop; keep the lens shape and let the next pass re-solve distance.
        result = { accepted: objects.length };
      } else {
        result = fisheyeFit(objects, view, resW, resH, state.camera.warp, numericMargin);
        if (result) {
          state.camera.fov = result.fov;
          state.camera.warp = result.warp;
        }
      }
      if (!result) {
        accepted = 0;
        break;
      }
      accepted = result.accepted;
      if (!aim) break;
    }

    // Verification after the last pass: tighten a fisheye's dolly and centre
    // it, or fit the final orientation for the field-driven lenses. Both paths
    // leave the selected AABBs inside the margin.
    if (accepted && lens !== 'fisheye' && cropCameraResolutionToSelection(objects)) {
      [resW, resH] = state.camera.resolution;
      aspect = resW / Math.max(resH, 1);
    }
    if (accepted) {
      if (solveFisheye) {
        const solved = solveFisheyeDolly(
          objects, state.camera.matrix, state.camera.resolution, numericMargin,
        );
        if (!solved) accepted = 0;
        else state.camera.matrix = solved;
        if (accepted) centerAimCamera(objects);
      } else if (aim && lens !== 'orthographic') {
        centerAimCamera(objects);
      }
      const view = M4.invert(state.camera.matrix);
      if (!view) throw new Error('camera orientation is singular');
      if (accepted && solveFisheye) {
        // Distance already did the framing; the field stays as authored.
      } else if (lens === 'perspective') {
        const final = perspectiveFit(objects, view, aspect, marginFactor);
        if (final) {
          state.camera.fov = final.fov;
          accepted = final.accepted;
        } else accepted = 0;
      } else if (lens === 'orthographic') {
        const final = orthographicFit(objects, view, aspect, marginFactor);
        if (final) {
          state.camera.orthoHeight = final.orthoHeight;
          accepted = final.accepted;
        } else accepted = 0;
      } else {
        const final = fisheyeFit(objects, view, resW, resH, state.camera.warp, numericMargin);
        if (final) {
          state.camera.fov = final.fov;
          state.camera.warp = final.warp;
          accepted = final.accepted;
        } else accepted = 0;
      }
    }

    if (!accepted) {
      state.camera.matrix = saved.matrix;
      state.camera.fov = saved.fov;
      state.camera.orthoHeight = saved.orthoHeight;
      state.camera.warp = saved.warp;
      state.camera.resolution = saved.resolution;
      state.cameraFitInfo = `0 of ${objects.length} fitted`;
      cameraFitAdjusted('fit', 0);
      updateInspector();
      return false;
    }
    state.cameraFitInfo = accepted < objects.length
      ? `${accepted} of ${objects.length} fitted`
      : `${accepted} fitted`;
    cameraFitAdjusted(aim ? 'aimed' : 'fit', accepted);
    updateInspector();
    pushHistory(before);
    requestRender(1);
    return true;
  } catch (error) {
    state.camera.matrix = saved.matrix;
    state.camera.fov = saved.fov;
    state.camera.orthoHeight = saved.orthoHeight;
    state.camera.warp = saved.warp;
    state.camera.resolution = saved.resolution;
    badgeEl.textContent = error.message;
    return false;
  }
}

function readFitDistance(input = fitDistance) {
  const raw = String(input?.value || '').trim();
  if (!raw) return null;
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? value : null;
}

function countImageNodes(node) {
  if (!node) return 0;
  let count = node.kind === 'image' ? 1 : 0;
  for (const child of node.children || []) count += countImageNodes(child);
  return count;
}

function updateCameraFitControls() {
  const camera = cameraSelected();
  cameraFitControls.hidden = !camera;
  if (camera) updateFitPanel(inspector, true);
  for (const card of pinnedCameraCards()) syncPinnedCameraCard(card);
}

// --- stats / UI ------------------------------------------------------------

// --- project scene document -------------------------------------------------

function sequenceFromId(id) {
  const match = /(\d+)$/.exec(String(id || ''));
  return match ? Number(match[1]) : 0;
}

const DEFAULT_SCRIPT_SOURCE = `export function createScript(api) {
  return {
    mount() {},
    tick(clock) {},
    unmount() {},
  };
}
`;

function isEditableScriptPath(path) {
  return /^scripts\/.+\.(?:m?js)$/i.test(String(path || ''));
}

function isScriptEntryPath(path) {
  return /\.(?:m?js)$/i.test(String(path || ''));
}

function scriptTextFromBytes(bytes) {
  return new TextDecoder().decode(bytes);
}

/** Re-read every scripts/ module from an open project folder/OPFS/IDB. */
async function refreshProjectScriptFiles() {
  if (!state.project || typeof state.project.listFiles !== 'function') return;
  let paths = [];
  try {
    paths = await state.project.listFiles();
  } catch {
    return;
  }
  const next = new Map();
  for (const path of paths) {
    if (!isEditableScriptPath(path)) continue;
    try {
      next.set(path, await state.project.readText(path));
    } catch {
      // A file may have disappeared between listing and reading.
    }
  }
  const entry = normalizeScriptsSection(state.scripts).entry;
  if (entry && isScriptEntryPath(entry) && !next.has(entry)) {
    try {
      next.set(entry, await state.project.readText(entry));
    } catch {
      // Missing entry is reported when Play tries to load the script.
    }
  }
  // Keep in-memory scripts that have not reached a freshly created project yet.
  for (const [path, text] of state.scriptFiles || []) {
    if (!next.has(path) && isEditableScriptPath(path)) next.set(path, text);
  }
  state.scriptFiles = next;
}

/** Read a script module from the project, an imported bundle or a URL scene. */
async function readProjectScriptText(path) {
  const normalized = normalizeProjectPath(path);
  if (state.project) {
    try {
      const text = await state.project.readText(normalized);
      state.scriptFiles.set(normalized, text);
      return text;
    } catch (error) {
      if (!state.scriptFiles.has(normalized)) throw error;
    }
  }
  if (state.scriptFiles.has(normalized)) return state.scriptFiles.get(normalized);
  if (state.scriptSourceBaseUrl) {
    const response = await fetch(new URL(normalized, state.scriptSourceBaseUrl));
    if (response.ok) {
      const text = await response.text();
      state.scriptFiles.set(normalized, text);
      return text;
    }
  }
  throw new Error(`script file not found: ${normalized}`);
}

/** Save a viewed/edited script file into the project and memory bundle. */
async function writeProjectScriptText(path, text) {
  const normalized = normalizeProjectPath(path);
  if (!isEditableScriptPath(normalized)) {
    throw new Error('only .js and .mjs files under scripts/ can be edited');
  }
  const value = String(text ?? '');
  const previous = state.scriptFiles.get(normalized);
  state.scriptFiles.set(normalized, value);
  if (state.project && typeof state.project.writeText === 'function') {
    try {
      await state.project.writeText(normalized, value);
    } catch (error) {
      if (previous === undefined) state.scriptFiles.delete(normalized);
      else state.scriptFiles.set(normalized, previous);
      throw error;
    }
  }
  markProjectDirty();
  return normalized;
}

async function nextProjectScriptPath() {
  const existing = new Set(await listWorkspaceFilePaths());
  let index = 1;
  while (true) {
    const path = index === 1 ? 'scripts/script.js' : `scripts/script${index}.js`;
    if (!existing.has(path)) return path;
    index += 1;
  }
}

async function createProjectScriptFile(path = null, source = DEFAULT_SCRIPT_SOURCE) {
  const target = path ? normalizeProjectPath(path) : await nextProjectScriptPath();
  if (!isEditableScriptPath(target)) throw new Error('scripts must be .js or .mjs files under scripts/');
  await writeProjectScriptText(target, source);
  if (!normalizeScriptsSection(state.scripts).entry) {
    setProjectScriptEntry(target);
  }
  return target;
}

function setProjectScriptEntry(path, { history = true } = {}) {
  const normalized = normalizeProjectPath(path);
  if (!isScriptEntryPath(normalized)) throw new Error('script entry must be a .js or .mjs file');
  if (normalizeScriptsSection(state.scripts).entry === normalized) return false;
  const before = history ? captureHistorySnapshot() : null;
  state.scripts = { ...normalizeScriptsSection(state.scripts), entry: normalized, apiVersion: 1 };
  if (before) pushHistory(before);
  else markProjectDirty();
  return true;
}

async function writeWorkspaceFileBytes(path, bytes) {
  const normalized = normalizeProjectPath(path);
  const value = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (state.project) {
    await state.project.writeBytes(normalized, value);
  } else {
    if (!(state.extraFiles instanceof Map)) state.extraFiles = new Map();
    state.extraFiles.set(normalized, value);
  }
  markProjectDirty();
  return normalized;
}

function numberedWorkspacePath(path, start = 2) {
  const normalized = normalizeProjectPath(path);
  const slash = normalized.lastIndexOf('/');
  const directory = slash >= 0 ? normalized.slice(0, slash + 1) : '';
  const name = slash >= 0 ? normalized.slice(slash + 1) : normalized;
  const dot = name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const extension = dot > 0 ? name.slice(dot) : '';
  return `${directory}${stem}-${start}${extension}`;
}

async function uniqueWorkspacePath(path, existing = null) {
  const set = new Set(existing || await listWorkspaceFilePaths());
  if (!set.has(path)) return path;
  let index = 2;
  while (index < 10000) {
    const candidate = numberedWorkspacePath(path, index);
    if (!set.has(candidate)) return candidate;
    index += 1;
  }
  throw new Error(`could not find a free filename for ${path}`);
}

function workspacePathMatches(value, target) {
  if (typeof value !== 'string' || !value) return false;
  try {
    return normalizeProjectPath(value) === target;
  } catch {
    return false;
  }
}

function workspaceAssetReferences(path) {
  const objects = [];
  for (const object of state.objects) {
    const asset = object.asset;
    if (!asset) continue;
    if (workspacePathMatches(asset.src, path) || workspacePathMatches(asset.path, path)
      || workspacePathMatches(object.path, path)) {
      objects.push(object);
    }
  }
  const hdri = state.worldHdriAsset && (
    workspacePathMatches(state.worldHdriAsset.src, path)
    || workspacePathMatches(state.worldHdriAsset.path, path)
  ) ? state.worldHdriAsset : null;
  return { objects, hdri };
}

async function duplicateWorkspaceFile(path) {
  const source = normalizeProjectPath(path);
  if (source === SCENE_FILE) throw new Error('scene.json cannot be duplicated here');
  const existing = await listWorkspaceFilePaths();
  if (isEditableScriptPath(source)) {
    const text = await readProjectScriptText(source);
    const slash = source.lastIndexOf('/');
    const directory = slash >= 0 ? source.slice(0, slash + 1) : '';
    const name = slash >= 0 ? source.slice(slash + 1) : source;
    const dot = name.lastIndexOf('.');
    const stem = dot > 0 ? name.slice(0, dot) : name;
    const extension = dot > 0 ? name.slice(dot) : '';
    const candidate = await uniqueWorkspacePath(`${directory}${stem}-copy${extension}`, existing);
    return writeProjectScriptText(candidate, text);
  }
  const bytes = await readWorkspaceFileBytes(source);
  const slash = source.lastIndexOf('/');
  const directory = slash >= 0 ? source.slice(0, slash + 1) : '';
  const name = slash >= 0 ? source.slice(slash + 1) : source;
  const dot = name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const extension = dot > 0 ? name.slice(dot) : '';
  const candidate = await uniqueWorkspacePath(`${directory}${stem}-copy${extension}`, existing);
  return writeWorkspaceFileBytes(candidate, bytes);
}

function resolveScriptRelative(fromPath, specifier) {
  const slash = fromPath.lastIndexOf('/');
  const base = slash > 0 ? fromPath.slice(0, slash) : '';
  const parts = [];
  for (const part of `${base ? `${base}/` : ''}${specifier}`.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (!parts.length) return null;
      parts.pop();
    } else {
      parts.push(part);
    }
  }
  return parts.length ? parts.join('/') : null;
}

function relativeScriptSpecifier(fromPath, targetPath) {
  const slash = fromPath.lastIndexOf('/');
  const fromDir = slash > 0 ? fromPath.slice(0, slash).split('/') : [];
  const targetParts = targetPath.split('/');
  let common = 0;
  while (common < fromDir.length && common < targetParts.length - 1
    && fromDir[common] === targetParts[common]) {
    common += 1;
  }
  const ups = fromDir.length - common;
  const down = targetParts.slice(common).join('/');
  return ups === 0 ? `./${down}` : `${'../'.repeat(ups)}${down}`;
}

async function rewriteScriptImportsForRename(oldPath, newPath) {
  const specifierRe = /(\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)(['"])([^'"]+)\2(\s*\))?/g;
  for (const [importer, source] of [...state.scriptFiles]) {
    if (importer === oldPath || importer === newPath) continue;
    let changed = false;
    const rewritten = source.replace(specifierRe, (whole, lead, quote, specifier, tail = '') => {
      if (!specifier.startsWith('./') && !specifier.startsWith('../')) return whole;
      if (resolveScriptRelative(importer, specifier) !== oldPath) return whole;
      changed = true;
      return `${lead}${quote}${relativeScriptSpecifier(importer, newPath)}${quote}${tail}`;
    });
    if (changed) await writeProjectScriptText(importer, rewritten);
  }
}

async function renameWorkspaceFile(path, nextPath) {
  const source = normalizeProjectPath(path);
  const target = normalizeProjectPath(nextPath);
  if (source === target) return source;
  if (source === SCENE_FILE || target === SCENE_FILE) {
    throw new Error('scene.json cannot be renamed');
  }
  const existing = new Set(await listWorkspaceFilePaths());
  if (existing.has(target)) throw new Error(`file already exists: ${target}`);
  if (isEditableScriptPath(source) || isEditableScriptPath(target)) {
    if (!isEditableScriptPath(source) || !isEditableScriptPath(target)) {
      throw new Error('scripts must stay .js or .mjs files under scripts/');
    }
    const text = await readProjectScriptText(source);
    await writeProjectScriptText(target, text);
    if (state.project) await state.project.remove(source);
    state.scriptFiles.delete(source);
    state.extraFiles?.delete?.(source);
    await rewriteScriptImportsForRename(source, target);
    const entry = normalizeScriptsSection(state.scripts).entry;
    if (entry === source) {
      state.scripts = { ...normalizeScriptsSection(state.scripts), entry: target };
    }
    markProjectDirty();
    return target;
  }
  const bytes = await readWorkspaceFileBytes(source);
  await writeWorkspaceFileBytes(target, bytes);
  if (state.project) await state.project.remove(source);
  state.extraFiles?.delete?.(source);
  state.scriptFiles.delete(source);
  for (const object of state.objects) {
    const asset = object.asset;
    if (asset) {
      let touched = false;
      if (workspacePathMatches(asset.src, source)) { asset.src = target; touched = true; }
      if (workspacePathMatches(asset.path, source)) { asset.path = target; touched = true; }
      if (touched && state.project) asset.persisted = true;
    }
    if (workspacePathMatches(object.path, source)) object.path = target;
  }
  if (state.worldHdriAsset) {
    if (workspacePathMatches(state.worldHdriAsset.src, source)) state.worldHdriAsset.src = target;
    if (workspacePathMatches(state.worldHdriAsset.path, source)) state.worldHdriAsset.path = target;
  }
  markProjectDirty();
  updateObjectList();
  updateInspector();
  return target;
}

async function deleteWorkspaceFile(path) {
  const source = normalizeProjectPath(path);
  if (source === SCENE_FILE) throw new Error('scene.json cannot be deleted here');
  if (isEditableScriptPath(source)) {
    if (state.project) await state.project.remove(source);
    state.scriptFiles.delete(source);
    state.extraFiles?.delete?.(source);
    if (normalizeScriptsSection(state.scripts).entry === source) {
      state.scripts = { ...normalizeScriptsSection(state.scripts), entry: null };
    }
    markProjectDirty();
    return { path: source, kind: 'script', removedObjects: 0 };
  }
  const refs = workspaceAssetReferences(source);
  if (refs.objects.length || refs.hdri) {
    const count = refs.objects.length + (refs.hdri ? 1 : 0);
    throw new Error(`file is still used by ${count} scene item${count === 1 ? '' : 's'}; remove them first`);
  }
  if (state.project) await state.project.remove(source);
  state.extraFiles?.delete?.(source);
  state.scriptFiles.delete(source);
  markProjectDirty();
  return { path: source, kind: 'file', removedObjects: 0 };
}

async function importWorkspaceFiles(fileList) {
  const files = [...(fileList || [])];
  if (!files.length) return [];
  const existing = new Set(await listWorkspaceFilePaths());
  const imported = [];
  for (const file of files) {
    const rawName = String(file?.name || 'file').replace(/[\\/]+/g, '-').replace(/^\.+/, '') || 'file';
    const isScript = /\.(?:m?js)$/i.test(rawName);
    const basePath = `${isScript ? 'scripts' : 'assets'}/${rawName}`;
    const target = await uniqueWorkspacePath(basePath, existing);
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (isScript) {
      await writeProjectScriptText(target, new TextDecoder().decode(bytes));
      if (!normalizeScriptsSection(state.scripts).entry) setProjectScriptEntry(target);
    } else {
      await writeWorkspaceFileBytes(target, bytes);
    }
    existing.add(target);
    imported.push(target);
  }
  return imported;
}

async function listWorkspaceFilePaths() {
  const paths = new Set();
  let projectListed = false;
  if (state.project?.listFiles) {
    try {
      for (const path of await state.project.listFiles()) paths.add(path);
      projectListed = true;
    } catch {
      // Fall through to the in-memory view.
    }
  }
  if (!projectListed) {
    const assets = [];
    for (const object of state.objects) {
      if (object.asset) assets.push(object.asset);
    }
    if (state.worldHdriAsset) assets.push(state.worldHdriAsset);
    for (const asset of assets) {
      for (const key of [asset?.src, asset?.path]) {
        if (typeof key !== 'string' || !key) continue;
        try { paths.add(normalizeProjectPath(key)); } catch { /* external URL */ }
      }
    }
    paths.add(SCENE_FILE);
  }
  for (const path of state.scriptFiles?.keys?.() || []) {
    try { paths.add(normalizeProjectPath(path)); } catch { /* ignore */ }
  }
  for (const path of state.extraFiles?.keys?.() || []) {
    try { paths.add(normalizeProjectPath(path)); } catch { /* ignore */ }
  }
  return [...paths].sort((a, b) => a.localeCompare(b));
}

async function readWorkspaceFileBytes(path) {
  const normalized = normalizeProjectPath(path);
  if (state.project) {
    try {
      return await state.project.readBytes(normalized);
    } catch (error) {
      if (state.scriptFiles.has(normalized)) {
        return new TextEncoder().encode(state.scriptFiles.get(normalized));
      }
      if (state.extraFiles?.has?.(normalized)) return state.extraFiles.get(normalized);
      if (!normalized.startsWith('scripts/')) throw error;
    }
  }
  if (state.scriptFiles.has(normalized)) {
    return new TextEncoder().encode(state.scriptFiles.get(normalized));
  }
  if (state.extraFiles?.has?.(normalized)) return state.extraFiles.get(normalized);
  if (normalized === SCENE_FILE) {
    const { doc } = await serializeSceneDocument({ allAssets: false });
    return new TextEncoder().encode(JSON.stringify(doc, null, 2));
  }
  const assets = [];
  for (const object of state.objects) {
    if (object.asset) assets.push({ asset: object.asset, objectPath: object.path });
  }
  if (state.worldHdriAsset) assets.push({ asset: state.worldHdriAsset, objectPath: null });
  for (const { asset, objectPath } of assets) {
    const keys = [asset?.src, asset?.path, asset?.name, objectPath].filter(Boolean);
    const matches = keys.some((key) => {
      try { return normalizeProjectPath(key) === normalized; } catch { return false; }
    });
    if (matches) return assetBytes(asset);
  }
  if (state.scriptSourceBaseUrl) {
    const response = await fetch(new URL(normalized, state.scriptSourceBaseUrl));
    if (response.ok) return new Uint8Array(await response.arrayBuffer());
  }
  throw new Error(`file not found: ${normalized}`);
}

async function loadProjectScriptModule(doc) {
  const entry = doc?.scripts?.entry || normalizeScriptsSection(state.scripts).entry || null;
  if (!entry) return null;
  return loadScriptModule({
    entry,
    readText: readProjectScriptText,
  });
}

async function assetBytes(asset) {
  if (asset.text != null) return new TextEncoder().encode(asset.text);
  if (asset.blob) return new Uint8Array(await asset.blob.arrayBuffer());
  if (asset.bytes) return asset.bytes;
  if (asset.src && state.project && !/^[a-z][a-z0-9+.-]*:/i.test(asset.src)) {
    return state.project.readBytes(asset.src);
  }
  if (asset.path) {
    const response = await fetch(`/corpus/${asset.path}`);
    if (!response.ok) throw new Error(`could not read asset ${asset.name || asset.path}`);
    return new Uint8Array(await response.arrayBuffer());
  }
  throw new Error(`asset ${asset.name || asset.id} has no data`);
}

async function collectSceneAssets({ all = false } = {}) {
  const manifest = {};
  const files = [];
  const usedSrc = new Set();
  const written = new Set();
  const assetsToCollect = [];
  for (const object of state.objects) {
    if (object.asset) assetsToCollect.push(object.asset);
  }
  if (state.worldHdriAsset) assetsToCollect.push(state.worldHdriAsset);
  for (const asset of assetsToCollect) {
    if (!asset) continue;
    if (!asset.src) {
      const base = sanitizeAssetFileName(asset.name || asset.id);
      let candidate = `assets/${base}`;
      let suffix = 2;
      while (usedSrc.has(candidate)) {
        const dot = base.lastIndexOf('.');
        const stem = dot > 0 ? base.slice(0, dot) : base;
        const extension = dot > 0 ? base.slice(dot) : '';
        candidate = `assets/${stem}-${suffix++}${extension}`;
      }
      asset.src = candidate;
    }
    if (!/^[a-z][a-z0-9+.-]*:/i.test(asset.src)) asset.src = normalizeProjectPath(asset.src);
    usedSrc.add(asset.src);
    manifest[asset.id] = {
      src: asset.src,
      type: asset.mime || null,
      name: asset.name || null,
    };
    // Absolute URLs are deliberately external; a portable bundle should not
    // silently copy a CDN asset into the map.
    if (/^[a-z][a-z0-9+.-]*:/i.test(asset.src)) continue;
    if (!all && asset.persisted) continue;
    if (written.has(asset.src)) continue;
    written.add(asset.src);
    files.push({ src: asset.src, bytes: await assetBytes(asset) });
  }
  return { manifest, files };
}

async function serializeSceneDocument({ allAssets = false } = {}) {
  hydratePartTrackPivots();
  if (state.graphEditor && state.graphTargetId) saveGraphForTarget(state.graphTargetId);
  if (state.project) await refreshProjectScriptFiles();
  const { manifest, files } = await collectSceneAssets({ all: allAssets });
  const scriptFiles = new Map();
  for (const [src, text] of state.scriptFiles || []) {
    try {
      const normalized = normalizeProjectPath(src);
      scriptFiles.set(normalized, String(text ?? ''));
    } catch {
      // Ignore stale or external script paths.
    }
  }
  for (const [src, text] of scriptFiles) {
    if (!files.some((file) => file.src === src)) {
      files.push({ src, bytes: new TextEncoder().encode(text) });
    }
  }
  for (const [src, bytes] of state.extraFiles || []) {
    try {
      const normalized = normalizeProjectPath(src);
      if (normalized !== SCENE_FILE && !files.some((file) => file.src === normalized)) {
        files.push({ src: normalized, bytes: bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes) });
      }
    } catch {
      // Ignore stale or external extra paths.
    }
  }
  const scriptEntry = normalizeScriptsSection(state.scripts).entry;
  if (scriptEntry && !scriptFiles.has(scriptEntry) && state.project) {
    try {
      const bytes = await state.project.readBytes(scriptEntry);
      if (!files.some((file) => file.src === scriptEntry)) files.push({ src: scriptEntry, bytes });
    } catch {
      // Missing entry remains an explicit Play error when the script is loaded.
    }
  }
  if (state.project && allAssets && typeof state.project.listFiles === 'function') {
    try {
      for (const path of await state.project.listFiles()) {
        if (path === SCENE_FILE || files.some((file) => file.src === path)) continue;
        files.push({ src: path, bytes: await state.project.readBytes(path) });
      }
    } catch {
      // A readable project still exports its referenced assets.
    }
  }
  const sections = normalizeOptionalSections(state);
  const doc = migrateSceneDocument({
    format: SCENE_FORMAT,
    version: SCENE_VERSION,
    name: state.sceneName,
    assets: manifest,
    groups: state.groups.map((group) => ({ ...group })),
    camera: cameraToDocument(activeCameraRecord()),
    cameras: cameraRecords().map(cameraRecordToDocument),
    activeCameraId: state.activeCameraId || activeCameraRecord().id || 'camera',
    objects: state.objects.map(objectToDocument),
    editor: {
      view: { ...state.view, target: [...state.view.target] },
      sceneRadius: state.sceneRadius,
      renderMode: state.renderMode,
      grid: {
        floor: state.gridFloor,
        backdrop: state.gridBackdrop,
        side: state.gridSide,
      },
    },
    ...sections,
  });
  return { doc, files };
}

async function objectFromDocument(entry, manifest, sources, assetCache) {
  const id = entry.id || `object${++state.objectSeq}`;
  const kind = entry.kind || 'svg';
  const matrix = Array.isArray(entry.matrix) && entry.matrix.length === 16
    ? entry.matrix.slice()
    : M4.identity();
  const base = {
    id,
    name: entry.name || kind,
    matrix,
    opacity: entry.opacity == null ? 1 : clamp(Number(entry.opacity), 0, 1),
    renderPriority: Math.trunc(Number(entry.renderPriority) || 0),
    faceCamera: faceCameraFromDocument(entry.faceCamera),
    visible: entry.visible !== false,
    groupId: typeof entry.group === 'string' && entry.group ? entry.group : null,
    order: Number.isFinite(Number(entry.order)) ? Number(entry.order) : null,
    kind,
    kindLabel: 'SVG',
    baked: false,
    texture: null,
  };
  const partTransforms = normalizePartTransforms(entry.partTransforms);
  if (Object.keys(partTransforms).length) base.partTransforms = partTransforms;
  const partVisibility = normalizePartVisibility(entry.partVisibility);
  if (Object.keys(partVisibility).length) base.partVisibility = partVisibility;
  const partOpacity = normalizePartOpacity(entry.partOpacity);
  if (Object.keys(partOpacity).length) base.partOpacity = partOpacity;
  if (entry.material) base.graph = entry.material;
  if (entry.materialId) base.materialId = entry.materialId;
  if (entry.level) base.level = entry.level;
  if (kind === 'voxel') {
    base.boundaryMode = normalizeVoxelBoundaryMode(entry.boundaryMode);
    base.boundaryWallsFirst = normalizeVoxelBoundaryWallsFirst(entry.boundaryWallsFirst);
    base.autoGrow = normalizeVoxelAutoGrow(entry.autoGrow);
    base.minDimensions = normalizeVoxelMinDimensions(entry.minDimensions);
    base.boundsAnchors = normalizeVoxelBoundsAnchors(entry.boundsAnchors);
  }
  if (kind === 'voxel' && entry.voxel) base.voxel = entry.voxel;

  let asset = null;
  if (entry.asset) {
    const meta = manifest[entry.asset];
    if (!meta?.src) throw new Error(`missing manifest entry for ${entry.asset}`);
    let cached = assetCache.get(entry.asset);
    if (!cached) {
      cached = { meta, bytes: await readAssetBytes(meta, sources, normalizeProjectPath) };
      assetCache.set(entry.asset, cached);
    }
    const name = cached.meta.name || assetBaseName(cached.meta.src);
    if (kind === 'raster') {
      asset = {
        id: entry.asset,
        name,
        mime: cached.meta.type || 'application/octet-stream',
        text: null,
        blob: null,
        bytes: cached.bytes,
        src: cached.meta.src,
        persisted: true,
      };
    } else {
      asset = {
        id: entry.asset,
        name,
        mime: cached.meta.type || 'image/svg+xml',
        text: new TextDecoder().decode(cached.bytes),
        blob: null,
        bytes: null,
        src: cached.meta.src,
        persisted: true,
      };
    }
    base.asset = asset;
    base.path = cached.meta.src;
  }

  if (kind === 'svg' || kind === 'extrusion') {
    if (!asset?.text) throw new Error(`SVG object ${id} has no asset`);
    const doc = parseSvg(asset.text);
    const decodeImage = await createImageDecoder(doc, { baseUrl: sources.baseUrl || null });
    const scene = buildScene(doc, { viewMatrix: [1, 0, 0, 1, 0, 0], space: 'user', decodeImage });
    let baked = null;
    if (hasUnsupported3dEffects(scene)) {
      try {
        baked = bakeObjectScene(doc, { decodeImage });
      } catch (error) {
        console.error('bake failed on project load; keeping the vector path', error);
      }
    }
    base.doc = doc;
    base.sourceDoc = doc;
    base.imageDecoder = decodeImage;
    base.scene = scene;
    base.renderScene = baked ? baked.scene : scene;
    base.baked = Boolean(baked);
    base.bakeTarget = baked ? 1280 : null;
    base.texture = baked ? baked.raster : null;
    base.size = Array.isArray(entry.size) ? entry.size.slice(0, 2) : userSpaceOf(doc);
    base.kindLabel = kind === 'extrusion' ? 'EXTRUDE' : 'SVG';
    // Solid is the default: the sampled stripes read as noise on a wall, and the
    // artwork's own colour is a far better starting point than a sampled edge.
    base.sideColorMode = entry.sideColorMode === 'smooth' || entry.sideColorMode === 'exact'
      ? entry.sideColorMode
      : 'solid';
    base.sideSolidColor = normalizeHexColour(entry.sideSolidColor) || null;
    if (kind === 'extrusion') {
      {
        const value = Number(entry.depth);
        base.depth = Number.isFinite(value) && Math.abs(value) >= 0.02 ? value : 0.02;
      }
      base.extrusionContours = Array.isArray(entry.extrusionContours)
        ? entry.extrusionContours
          .filter((contour) => Array.isArray(contour) && contour.length >= 3)
          .map((contour) => contour.map(([x, y]) => [Number(x) || 0, Number(y) || 0]))
        : null;
      if (!base.extrusionContours?.length) base.extrusionContours = extrusionContours(base);
      base.extrusionSideColors = Array.isArray(entry.extrusionSideColors)
        ? entry.extrusionSideColors.map((colors) => (Array.isArray(colors)
          ? [String(colors[0] || EXTRUSION_SIDE_FILL), String(colors[1] || colors[0] || EXTRUSION_SIDE_FILL)]
          : [String(colors), String(colors)]))
        : extrusionSideColors(base, base.extrusionContours);
      // A document saved before the Solid mode existed has no colour, and the
      // sampler runs after the mode is chosen: derive the default from the
      // artwork instead of leaving the neutral fallback.
      if (base.sideColorMode === 'solid' && !base.sideSolidColor) {
        base.sideSolidColor = artworkSideColor(base);
      }
      base.faces = buildExtrusionFaces(base);
    }
  } else if (kind === 'raster') {
    if (!asset?.bytes) throw new Error(`raster object ${id} has no asset`);
    const file = new File([asset.bytes], asset.name, { type: asset.mime || 'application/octet-stream' });
    const raster = await decodeRasterFile(file);
    let size = Array.isArray(entry.size) ? entry.size.slice(0, 2) : null;
    if (!size) {
      const longest = Math.max(raster.width, raster.height) || 1;
      const scale = longest > IMAGE_DISPLAY_MAX ? IMAGE_DISPLAY_MAX / longest : 1;
      size = [Math.max(1, raster.width * scale), Math.max(1, raster.height * scale)];
    }
    // One synthetic image per object, so a fixed internal href is enough and
    // avoids placing a document-controlled id inside markup.
    const href = 'project-raster';
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size[0]}" height="${size[1]}" viewBox="0 0 ${size[0]} ${size[1]}"><image href="${href}" x="0" y="0" width="${size[0]}" height="${size[1]}" preserveAspectRatio="none"/></svg>`;
    const doc = parseSvg(svg);
    const scene = buildScene(doc, {
      viewMatrix: [1, 0, 0, 1, 0, 0],
      space: 'user',
      decodeImage: (key) => (key === href ? raster : null),
    });
    base.doc = doc;
    base.scene = scene;
    base.renderScene = scene;
    base.size = size;
    base.kindLabel = 'IMG';
    base.fileName = asset.name;
    base.mime = asset.mime;
  } else if (kind === 'shape') {
    const size = Array.isArray(entry.plane?.size)
      ? entry.plane.size.slice(0, 2)
      : (Array.isArray(entry.size) ? entry.size.slice(0, 2) : [100, 100]);
    const fill = entry.plane?.fill || '#7894b8';
    const source = `<svg xmlns="http://www.w3.org/2000/svg" width="${size[0]}" height="${size[1]}" viewBox="0 0 ${size[0]} ${size[1]}"><rect width="${size[0]}" height="${size[1]}" fill="${fill}"/></svg>`;
    const doc = parseSvg(source);
    base.doc = doc;
    base.scene = buildScene(doc, { viewMatrix: [1, 0, 0, 1, 0, 0], space: 'user' });
    base.renderScene = base.scene;
    base.size = size;
    base.planeFill = fill;
    base.path = 'primitive/plane';
    base.kindLabel = 'PLANE';
  } else if (kind === 'cube') {
    const fills = entry.faces || {};
    const colors = Object.fromEntries(
      CUBE_SIDES.map((side) => [side, fills[side]?.fill || '#4e8caa']),
    );
    const size = Array.isArray(entry.size) ? entry.size.slice(0, 3) : [100, 100, 100];
    const faces = createCubeFaces(size, colors);
    base.doc = faces.front.doc;
    base.scene = faces.front.scene;
    base.renderScene = faces.front.scene;
    base.faces = faces;
    base.size = size;
    base.path = 'primitive/cube';
    base.kindLabel = 'CUBE';
  } else if (kind === 'voxel') {
    if (!entry.voxel) throw new Error(`voxel object ${id} has no volume`);
    base.voxel = entry.voxel;
    base.doc = null;
    base.scene = null;
    base.renderScene = null;
    base.size = Array.isArray(entry.size) ? entry.size.slice(0, 3) : volumeSize(entry.voxel);
    base.path = 'primitive/voxel';
    base.kindLabel = 'VOXEL';
  } else {
    throw new Error(`unknown object kind: ${kind}`);
  }
  return base;
}

async function waitForObjectMaterial(object, timeout = 1000) {
  const deadline = performance.now() + timeout;
  while (performance.now() < deadline) {
    if (object.materialRaster || object.materialScene || hasMaterialDisplacement(object)) return true;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return false;
}

async function refreshLoadedMaterials() {
  // Regenerate material textures even when the project opens in Editor style:
  // the graphs are scene data, and a later switch to Rendered must be instant.
  // The old early return made a reloaded material-bearing object report no
  // material until the style was toggled.
  const targets = state.objects.filter((object) => (
    object.graph && (object.graph.nodes || []).some((node) => node.kind && node.kind !== 'output')
  ));
  if (!targets.length) return;
  await mountGraphEditor();
  if (!state.graphEditor) return;
  for (const target of targets) {
    selectObject(target.id);
    await syncGraphTarget();
    // The preview callback is scheduled on rAF; wait for a graph that is
    // actually wired to a material output, rather than measuring a scene whose
    // first rendered frame has not received its texture yet.
    if ((target.graph.connections || []).length) await waitForObjectMaterial(target);
    await new Promise((resolve) => requestAnimationFrame(() => resolve()));
  }
}

async function applySceneDocument(input, sources = {}) {
  if (!input || input.format !== SCENE_FORMAT) throw new Error('not a Setpiece scene');
  stopCameraShotPreview({ restore: false, request: false });
  // A project load starts a fresh scene; do not carry a previous project's
  // performance fallback into it.
  state.waterQuadFallback = false;
  const doc = migrateSceneDocument(input);
  if (state.graphEditor && state.graphTargetId) saveGraphForTarget(state.graphTargetId);

  // Build every object before touching the live scene. A missing asset or a
  // malformed SVG then leaves the currently open project exactly as it was,
  // instead of committing a half-loaded scene and losing the user's work.
  const manifest = doc.assets || {};
  const assetCache = new Map();
  const builtObjects = [];
  for (const entry of doc.objects || []) {
    builtObjects.push(await objectFromDocument(entry, manifest, sources, assetCache));
  }
  const sections = normalizeOptionalSections(doc);
  const scriptFiles = new Map();
  const extraFiles = new Map();
  const scriptEntry = sections.scripts?.entry || null;
  const addScriptFile = (path, content) => {
    try {
      const normalized = normalizeProjectPath(path);
      if (!isEditableScriptPath(normalized) && normalized !== scriptEntry) return;
      scriptFiles.set(normalized, typeof content === 'string' ? content : scriptTextFromBytes(content));
    } catch {
      // Non-project or invalid paths are ignored.
    }
  };
  if (sources.files) {
    for (const [path, bytes] of sources.files) {
      addScriptFile(path, bytes);
      try {
        const normalized = normalizeProjectPath(path);
        if (normalized !== SCENE_FILE && !isEditableScriptPath(normalized) && normalized !== scriptEntry) {
          extraFiles.set(normalized, bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));
        }
      } catch {
        // Ignore non-project paths in the bundle.
      }
    }
  }
  if (sources.project) {
    let projectPaths = [];
    try {
      projectPaths = await sources.project.listFiles?.() || [];
    } catch {
      projectPaths = [];
    }
    if (scriptEntry && !projectPaths.includes(scriptEntry)) projectPaths.push(scriptEntry);
    for (const path of projectPaths) {
      if (!isEditableScriptPath(path) && path !== scriptEntry) continue;
      try {
        scriptFiles.set(normalizeProjectPath(path), await sources.project.readText(path));
      } catch {
        // Ignore unreadable helper files; the entry is checked when Play loads it.
      }
    }
  }
  if (sources.baseUrl && scriptEntry && !scriptFiles.has(scriptEntry)) {
    try {
      const response = await fetch(new URL(scriptEntry, sources.baseUrl));
      if (response.ok) scriptFiles.set(scriptEntry, await response.text());
    } catch {
      // Remote optional scripts are fetched again when Play starts.
    }
  }
  let loadedHdri = null;
  if (sections.world.hdri.asset) {
    const hdriMeta = manifest[sections.world.hdri.asset];
    if (!hdriMeta?.src) {
      throw new Error(`missing manifest entry for ${sections.world.hdri.asset}`);
    }
    let cached = assetCache.get(sections.world.hdri.asset);
    if (!cached) {
      cached = {
        meta: hdriMeta,
        bytes: await readAssetBytes(hdriMeta, sources, normalizeProjectPath),
      };
      assetCache.set(sections.world.hdri.asset, cached);
    }
    const name = cached.meta.name || assetBaseName(cached.meta.src);
    const mime = cached.meta.type || (/\.hdr$/i.test(name) ? 'image/vnd.radiance' : /\.exr$/i.test(name) ? 'image/x-exr' : 'image/png');
    const decoded = await decodeHdriBytes(cached.bytes, { name, mime });
    loadedHdri = {
      asset: {
        id: sections.world.hdri.asset,
        name,
        mime,
        bytes: cached.bytes,
        text: null,
        blob: null,
        src: cached.meta.src,
        persisted: true,
      },
      env: decoded.env,
      meta: decoded.meta,
    };
  }

  if (state.graphEditor) {
    state.graphTargetId = null;
    await state.graphEditor.load({ touched: false, nodes: [], connections: [] });
  }
  state.sceneName = String(doc.name || 'Untitled').trim() || 'Untitled';
  state.groups = (Array.isArray(doc.groups) ? doc.groups : [])
    .filter((group) => group && typeof group.id === 'string')
    .map((group) => ({
      id: group.id,
      name: String(group.name || group.id),
      visible: group.visible !== false,
      collapsed: Boolean(group.collapsed),
      parentId: typeof group.parentId === 'string' ? group.parentId : null,
      order: Number.isFinite(Number(group.order)) ? Number(group.order) : null,
    }));
  const knownGroups = new Set(state.groups.map((group) => group.id));
  for (const group of state.groups) {
    if (!group.parentId || group.parentId === group.id || !knownGroups.has(group.parentId)) {
      group.parentId = null;
      continue;
    }
    const seen = new Set([group.id]);
    let parent = group.parentId;
    while (parent) {
      if (seen.has(parent)) {
        group.parentId = null;
        break;
      }
      seen.add(parent);
      parent = state.groups.find((entry) => entry.id === parent)?.parentId || null;
    }
  }
  state.objects = builtObjects;
  state.materials = sections.materials;
  state.colliders = sections.colliders;
  state.triggers = sections.triggers;
  state.animations = sections.animations;
  hydratePartTrackPivots();
  state.stateMachines = sections.stateMachines;
  state.rig = sections.rig;
  state.voxel = sections.voxel;
  state.scripts = sections.scripts || defaultScriptsSection();
  state.scriptFiles = scriptFiles;
  state.extraFiles = extraFiles;
  state.scriptSourceBaseUrl = sources.baseUrl || null;
  state.play = sections.play;
  state.world = sections.world;
  state.cameraAnimations = sections.cameraAnimations || [];
  state.attachments = sections.attachments || [];
  state.attachmentSeq = state.attachments.length;
  state.cameraShots = sections.cameraShots || [];
  state.cameraShotSeq = state.cameraShots.length;
  state.input = sections.input;
  state.cameraClipId = state.cameraAnimations[0]?.id || null;
  state.cameraAnimTime = 0;
  stopCameraAnimationPlayback();
  clearCameraAnimationPreview();
  state.worldHdriAssets = new Map();
  if (loadedHdri) state.worldHdriAssets.set(loadedHdri.asset.id, loadedHdri);
  resolveSelectedHdri();
  invalidateWorldCaches();
  state.objectSeq = 0;
  state.groupSeq = 0;
  state.assetSeq = 0;
  for (const object of builtObjects) {
    state.objectSeq = Math.max(state.objectSeq, sequenceFromId(object.id));
    if (object.asset) state.assetSeq = Math.max(state.assetSeq, sequenceFromId(object.asset.id));
    if (object.groupId) state.groupSeq = Math.max(state.groupSeq, sequenceFromId(object.groupId));
  }
  if (state.worldHdriAsset) {
    state.assetSeq = Math.max(state.assetSeq, sequenceFromId(state.worldHdriAsset.id));
  }
  for (const group of state.groups) {
    state.groupSeq = Math.max(state.groupSeq, sequenceFromId(group.id));
  }
  pruneEmptyGroups();
  ensureNodeOrders();
  state.selected = null;
  state.selectedIds = [];
  clearSelectedParts();
  state.vectorCollapsed.clear();
  state.vectorPartCollapsed.clear();
  state.cameraInSelection = false;
  state.history.undo = [];
  state.history.redo = [];
  state.cameraFitInfo = null;
  // The previous scene may have been animating a water material. Stop that
  // loop and drop the preview caches now that the new objects are committed.
  state.waterRenderActive = false;
  state.lastGraphPreview = null;
  state.materialPreviewRaster = null;
  state.materialPreviewScheduled = false;
  state.materialPreviewTargetId = null;
  state.materialGraphActive = false;

  pauseTimelinePreview();
  state.animationPreview = null;
  state.timelineTransition = null;
  state.timelineKey = null;
  state.timelineEventId = null;
  state.timelineStateName = null;
  state.animationClipId = null;
  state.timelineTime = 0;
  const sourceCameras = Array.isArray(doc.cameras) && doc.cameras.length
    ? doc.cameras
    : [{ id: 'camera', name: 'Camera', ...cameraFromDocument(doc.camera) }];
  state.cameras = sourceCameras.map((camera, index) => normalizeCameraRecord(camera, index));
  state.cameraSeq = state.cameras.reduce((max, camera) => Math.max(max, sequenceFromId(camera.id) || 0), state.cameras.length);
  state.activeCameraId = state.cameras.some((camera) => camera.id === doc.activeCameraId)
    ? doc.activeCameraId
    : state.cameras[0].id;
  state.camera = state.cameras.find((camera) => camera.id === state.activeCameraId) || state.cameras[0];
  const editor = doc.editor || {};
  if (editor.grid) {
    state.gridFloor = editor.grid.floor ?? state.gridFloor;
    state.gridBackdrop = editor.grid.backdrop ?? state.gridBackdrop;
    state.gridSide = editor.grid.side ?? state.gridSide;
  }
  if (editor.view) {
    state.view = {
      ...state.view,
      ...editor.view,
      target: Array.isArray(editor.view.target) ? editor.view.target.slice() : [...state.view.target],
    };
    state.sceneRadius = Math.max(1, Number(editor.sceneRadius) || state.sceneRadius);
  } else {
    fitScene();
  }
  syncToolbar();
  syncWorldUI();
  syncInputUI();
  updateObjectList();
  updateInspector();
  updateSceneMeta();
  syncHistoryButtons();
  applyRenderMode(editor.renderMode === 'rendered' ? 'rendered' : 'editor');
  await refreshLoadedMaterials();
  if (state.workbenchPanel === 'timeline') {
    state.timelinePreviewPlaying = Boolean(selectedTimelineClip());
    if (state.timelinePreviewPlaying) {
      applyTimelinePreview();
      startTimelinePreviewLoop();
    }
  } else {
    autoStartDefaultAnimationPreview();
  }
  state.projectDirty = false;
  updateSceneMeta();
  requestRender(1);
  return true;
}

async function loadSceneFromUrl(url, { assetBase = null } = {}) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`scene ${url}: ${response.status}`);
  const doc = await response.json();
  const baseUrl = assetBase ? new URL(assetBase, url) : new URL('.', url);
  await applySceneDocument(doc, { baseUrl });
  state.project = null;
  state.projectRecord = null;
  state.projectDirty = false;
  forgetProject().catch((error) => console.warn('could not clear the last project', error));
  updateSceneMeta();
}

// --- project files viewer ---------------------------------------------------

let filesViewer = null;

function getFilesViewer() {
  if (filesViewer) return filesViewer;
  filesViewer = createProjectFilesViewer({
    projectLabel: () => state.project?.name || state.sceneName || 'Project',
    refresh: async () => {
      if (state.project) await refreshProjectScriptFiles();
    },
    listFiles: () => listWorkspaceFilePaths(),
    readFile: (path) => readWorkspaceFileBytes(path),
    writeScript: (path, text) => writeProjectScriptText(path, text),
    createScript: () => createProjectScriptFile(),
    importFiles: (files) => importWorkspaceFiles(files),
    rename: (path, nextPath) => renameWorkspaceFile(path, nextPath),
    duplicate: (path) => duplicateWorkspaceFile(path),
    delete: (path) => deleteWorkspaceFile(path),
    setEntry: (path) => setProjectScriptEntry(path),
    getEntry: () => normalizeScriptsSection(state.scripts).entry,
  });
  return filesViewer;
}

async function openFilesViewer(path = null) {
  const viewer = getFilesViewer();
  if (!viewer) return false;
  await viewer.open(path);
  return true;
}

// --- project commands -------------------------------------------------------

function defaultCameraState() {
  return defaultCameraRecord();
}

function defaultViewState() {
  return {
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
  };
}

function projectRecordFor(project) {
  if (project.kind === 'fs') return { kind: 'fs', name: project.name, handle: project.root };
  return { kind: project.kind === 'idb' ? 'idb' : 'opfs', name: project.name };
}

async function openBrowserProject(name) {
  try {
    return await openOpfsProject(name);
  } catch (error) {
    console.warn('OPFS unavailable; using IndexedDB project storage', error);
    return openIdbProject(name);
  }
}

function setProjectStatus(text, { error = false } = {}) {
  if (!projectStatusEl) return;
  projectStatusEl.textContent = text || '';
  projectStatusEl.hidden = !text;
  projectStatusEl.classList.toggle('error', Boolean(error));
}

function initialProjectMode() {
  if (!supportsFsa()) return 'bundle';
  try {
    const stored = localStorage.getItem(PROJECT_MODE_KEY);
    if (stored === 'bundle' || stored === 'folder') return stored;
  } catch {
    // Private/blocked storage falls back to the browser default.
  }
  return 'folder';
}

function refreshProjectModeUI() {
  const supported = supportsFsa();
  if (!supported && state.projectMode !== 'bundle') state.projectMode = 'bundle';
  if (projectModeEl) projectModeEl.dataset.mode = state.projectMode;
  for (const button of projectModeEl?.querySelectorAll('[data-project-mode]') || []) {
    const mode = button.dataset.projectMode;
    button.setAttribute('aria-checked', String(mode === state.projectMode));
    if (mode === 'folder') {
      button.classList.toggle('locked', !supported);
      button.setAttribute('aria-disabled', String(!supported));
      button.title = supported
        ? 'Save and open a live project folder'
        : projectModeLockMessage();
    } else if (mode === 'bundle') {
      button.title = 'Export or import a .setpiece.zip bundle';
    }
  }
  if (projectModeLock) {
    projectModeLock.hidden = supported;
    projectModeLock.title = supported ? '' : projectModeLockMessage();
  }
  if (projectModeTip) projectModeTip.textContent = projectModeLockMessage();
}

function projectModeLockMessage() {
  return window.isSecureContext
    ? 'Folder saving needs the File System Access API. Use Chrome or Edge.'
    : 'Folder access needs HTTPS or localhost and Chrome or Edge.';
}

function setProjectMode(mode, { persist = true } = {}) {
  if (mode === 'folder' && !supportsFsa()) {
    projectModeLock?.focus();
    return false;
  }
  const next = mode === 'folder' ? 'folder' : 'bundle';
  if (next === 'bundle' && state.projectMode === 'folder' && state.project && state.projectDirty) {
    // Do not drop the last folder edits when live saving is turned off.
    saveProject().catch((error) => console.warn('could not flush the folder project', error));
  }
  state.projectMode = next;
  clearTimeout(state.autosaveTimer);
  state.autosaveTimer = null;
  state.autosavePending = false;
  if (persist) {
    try {
      localStorage.setItem(PROJECT_MODE_KEY, next);
    } catch {
      // The mode still applies for this session.
    }
  }
  refreshProjectModeUI();
  updateProjectMenu();
  projectStorageHint();
  if (next === 'folder' && state.project && state.projectDirty) scheduleAutosave();
  return true;
}

function projectStorageHint() {
  if (projectStatusEl && !projectStatusEl.hidden && projectStatusEl.classList.contains('error')) return;
  if (state.projectMode === 'bundle') {
    // Static mode is self-explanatory from the menu. The reason it cannot be
    // switched to Folder belongs on the locked option's hover/focus tooltip,
    // not as a permanent line above the scene list.
    setProjectStatus('');
    return;
  }

  if (!window.isSecureContext) {
    setProjectStatus('Folder access needs HTTPS or localhost. Projects can use browser storage here.');
  } else if (window.top !== window) {
    setProjectStatus('Folder access is blocked in this embedded view. Use Project > Open in a new tab.');
  } else if (!supportsFsa()) {
    setProjectStatus('Folder access needs Chrome or Edge. This browser saves projects in browser storage; Export bundle writes a ZIP to disk.');
  } else if (state.project && state.project.kind !== 'fs') {
    setProjectStatus('This project is in browser storage. Use Project > Save As to choose a folder.');
  } else {
    setProjectStatus('');
  }
}

function markProjectDirty() {
  if (state.history.restoring) return;
  state.projectDirty = true;
  state.editRevision += 1;
  updateSceneMeta();
  if (state.projectMode === 'folder' && state.project) {
    if (state.projectBusy) state.autosavePending = true;
    else scheduleAutosave();
  }
}

function scheduleAutosave() {
  clearTimeout(state.autosaveTimer);
  state.autosaveTimer = setTimeout(() => {
    state.autosaveTimer = null;
    if (state.project && state.projectDirty && !state.projectBusy) {
      saveProject({ autosave: true }).catch((error) => console.error('autosave failed', error));
    }
  }, 1500);
}

async function ensureProject({ saveAs = false, backend = null, name = null } = {}) {
  if (state.project && !saveAs && !backend) return state.project;
  const fallbackName = name || (saveAs
    ? `${state.project?.name || 'setpiece-project'}-copy`
    : state.project?.name || 'setpiece-project');
  if (backend === 'opfs') return openOpfsProject(fallbackName);
  if (backend === 'idb') return openIdbProject(fallbackName);
  if (backend === 'fs' || supportsFsa()) {
    try {
      const picked = await pickDirectoryProject();
      if (picked) return picked;
      // The picker exists and was cancelled. Do not silently create a browser
      // project instead; Save should do nothing until the user picks a folder.
      return null;
    } catch (error) {
      if (backend === 'fs') throw error;
      console.warn('directory picker failed; using browser storage', error);
      setProjectStatus('folder access blocked here; using browser storage', { error: true });
    }
  }
  return openBrowserProject(fallbackName);
}

async function saveProject({ saveAs = false, backend = null, name = null, autosave = false } = {}) {
  if (state.projectBusy) return false;
  state.projectBusy = true;
  const revision = state.editRevision;
  clearTimeout(state.autosaveTimer);
  state.autosaveTimer = null;
  let saved = false;
  try {
    const project = await ensureProject({ saveAs, backend, name });
    if (!project) {
      setProjectStatus('save cancelled; choose a folder to save the project');
      return false;
    }
    const writeAllAssets = saveAs || Boolean(backend) || !state.project;
    if (writeAllAssets) {
      for (const object of state.objects) {
        if (object.asset) object.asset.persisted = false;
      }
    }
    const { doc, files } = await serializeSceneDocument({ allAssets: writeAllAssets });
    const written = new Set();
    for (const file of files) {
      if (written.has(file.src)) continue;
      written.add(file.src);
      await project.writeBytes(file.src, file.bytes);
    }
    await writeSceneFile(project, doc);
    for (const object of state.objects) {
      if (object.asset && !/^[a-z][a-z0-9+.-]*:/i.test(object.asset.src || '')) {
        object.asset.persisted = true;
      }
    }
    state.project = project;
    state.projectRecord = projectRecordFor(project);
    try {
      await rememberProject(project);
    } catch (error) {
      console.warn('project handle could not be remembered', error);
    }
    state.projectDirty = state.editRevision !== revision;
    setProjectStatus(`${autosave ? 'autosaved' : 'saved'} ${project.name} (${project.kind === 'fs' ? 'folder' : 'browser'})`);
    updateSceneMeta();
    saved = true;
    return true;
  } catch (error) {
    console.error(error);
    setProjectStatus(`save failed: ${error.message}`, { error: true });
    throw error;
  } finally {
    state.projectBusy = false;
    if (saved && state.autosavePending && state.projectDirty && state.project) {
      state.autosavePending = false;
      scheduleAutosave();
    } else if (!saved) {
      state.autosavePending = false;
    }
  }
}

async function loadProjectIntoEditor(project, { record = null } = {}) {
  clearTimeout(state.autosaveTimer);
  state.autosaveTimer = null;
  const scene = await readSceneFile(project);
  if (!scene) throw new Error(`${project.name} has no ${SCENE_FILE}`);
  await applySceneDocument(scene.doc, { project });
  state.project = project;
  state.projectRecord = record || projectRecordFor(project);
  state.editRevision = 0;
  state.autosavePending = false;
  try {
    await rememberProject(project);
  } catch (error) {
    console.warn('project handle could not be remembered', error);
  }
  state.projectDirty = false;
  setProjectStatus(`opened ${project.name} (${project.kind === 'fs' ? 'folder' : 'browser'})`);
  updateSceneMeta();
  return true;
}

function confirmDiscardChanges() {
  if (!state.projectDirty) return true;
  if (typeof window.confirm !== 'function') return true;
  return window.confirm('Discard unsaved changes?');
}

async function openProject({ backend = null, name = null, force = false } = {}) {
  if (!force && !confirmDiscardChanges()) return false;
  try {
    const projectName = name || state.project?.name || 'setpiece-project';
    if (backend === 'opfs') return await loadProjectIntoEditor(await openOpfsProject(projectName));
    if (backend === 'idb') return await loadProjectIntoEditor(await openIdbProject(projectName));
    if (supportsFsa()) {
      try {
        const project = await pickDirectoryProject();
        if (!project) {
          setProjectStatus('open cancelled; no folder selected');
          return false;
        }
        return await loadProjectIntoEditor(project);
      } catch (error) {
        if (backend === 'fs') throw error;
        console.warn('folder picker unavailable; opening browser storage', error);
        setProjectStatus('folder access blocked here; opening browser storage', { error: true });
      }
    }
    return await loadProjectIntoEditor(await openBrowserProject(projectName));
  } catch (error) {
    console.error(error);
    setProjectStatus(`open failed: ${error.message}`, { error: true });
    throw error;
  }
}

async function reconnectProject() {
  if (!state.projectRecord) return false;
  try {
    const project = await requestProjectPermission(state.projectRecord);
    if (!project) {
      setProjectStatus('project permission refused', { error: true });
      return false;
    }
    return await loadProjectIntoEditor(project, { record: state.projectRecord });
  } catch (error) {
    console.error(error);
    setProjectStatus(`reconnect failed: ${error.message}`, { error: true });
    return false;
  }
}

async function restoreLastProject() {
  if (state.projectMode !== 'folder') return false;
  const recalled = await recallProject().catch(() => null);
  if (!recalled) return false;
  if (recalled.project) {
    try {
      if (!(await recalled.project.exists(SCENE_FILE))) return false;
      await loadProjectIntoEditor(recalled.project, { record: recalled.record });
      return true;
    } catch (error) {
      console.error('could not restore project', error);
      setProjectStatus(`restore failed: ${error.message}`, { error: true });
      return false;
    }
  }
  if (recalled.record?.kind === 'fs') {
    state.projectRecord = recalled.record;
    setProjectStatus(`reconnect ${recalled.record.name} to restore the folder project`);
    updateSceneMeta();
  }
  return false;
}

function newProject() {
  if (!confirmDiscardChanges()) return;
  stopCameraShotPreview({ restore: false, request: false });
  clearTimeout(state.autosaveTimer);
  state.autosaveTimer = null;
  state.objects = [];
  state.groups = [];
  state.objectSeq = 0;
  state.groupSeq = 0;
  state.assetSeq = 0;
  state.sceneName = 'Untitled';
  state.cameraInSelection = false;
  state.selected = null;
  state.selectedIds = [];
  clearSelectedParts();
  state.vectorCollapsed.clear();
  state.vectorPartCollapsed.clear();
  state.project = null;
  state.projectRecord = null;
  state.projectDirty = false;
  state.editRevision = 0;
  state.autosavePending = false;
  forgetProject().catch((error) => console.warn('could not clear the last project', error));
  state.cameras = [normalizeCameraRecord({ ...defaultCameraState(), id: 'camera', name: 'Camera' }, 0)];
  state.camera = state.cameras[0];
  state.activeCameraId = state.camera.id;
  state.cameraSeq = 1;
  state.cameraAnimations = [];
  state.attachments = [];
  state.attachmentSeq = 0;
  state.cameraShots = [];
  state.cameraShotSeq = 0;
  state.scripts = defaultScriptsSection();
  state.scriptFiles = new Map();
  state.extraFiles = new Map();
  state.scriptSourceBaseUrl = null;
  state.play = defaultPlaySection();
  state.input = defaultInputSection();
  state.cameraClipId = null;
  state.cameraAnimTime = 0;
  stopCameraAnimationPlayback();
  clearCameraAnimationPreview();
  state.view = defaultViewState();
  state.sceneRadius = 120;
  state.world = defaultWorldSection();
  state.worldHdriAssets = new Map();
  state.worldHdriAsset = null;
  state.worldEnvironment = null;
  invalidateWorldCaches();
  syncWorldUI();
  syncInputUI();
  state.history.undo = [];
  state.history.redo = [];
  state.waterRenderActive = false;
  state.lastGraphPreview = null;
  state.materialPreviewRaster = null;
  state.materialPreviewScheduled = false;
  state.materialPreviewTargetId = null;
  state.materialGraphActive = false;
  // updateInspector() below runs syncGraphTarget(), which saves the old graph,
  // clears the target and loads the empty graph exactly once.
  syncToolbar();
  updateObjectList();
  updateInspector();
  updateSceneMeta();
  syncHistoryButtons();
  requestRender(1);
  setProjectStatus('new project');
}

async function exportProjectBundle() {
  try {
    const { doc, files } = await serializeSceneDocument({ allAssets: true });
    const blob = createProjectBundle(doc, files);
    downloadBlob(blob, bundleFileName(state.sceneName || state.project?.name || 'scene'));
    setProjectStatus(`exported ${files.length} asset${files.length === 1 ? '' : 's'}`);
    return blob;
  } catch (error) {
    console.error(error);
    setProjectStatus(`export failed: ${error.message}`, { error: true });
    throw error;
  }
}

function bytesToBase64(bytes) {
  let binary = '';
  const chunk = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunk) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunk));
  }
  return btoa(binary);
}

async function collectLiliProjectEntries() {
  const { doc, files } = await serializeSceneDocument({ allAssets: true });
  const entries = {};
  entries['scene.json'] = strToU8(JSON.stringify(doc, null, 2));
  for (const file of files) {
    let path = null;
    try {
      path = normalizeProjectPath(file.src);
    } catch {
      // External/data assets stay referenced by scene.json; they are not
      // copied into the project folder.
      continue;
    }
    entries[path] = file.bytes instanceof Uint8Array ? file.bytes : new Uint8Array(file.bytes);
  }
  const scriptEntry = doc.scripts?.entry || null;
  if (scriptEntry && !entries[scriptEntry]) {
    throw new Error(`script entry is missing from the project: ${scriptEntry}`);
  }
  const generated = liliProjectFiles(state.sceneName || state.project?.name || 'Setpiece Game', { scriptEntry });
  entries['game.js'] = strToU8(generated.gameSource);
  entries['user-plugin.js'] = strToU8(generated.userPlugin);
  entries['index.html'] = strToU8(generated.indexHtml);
  entries['package.json'] = strToU8(generated.packageJson);
  entries['build.mjs'] = strToU8(generated.buildSource);
  entries['serve.mjs'] = strToU8(generated.serveSource);
  entries['vendor/shim/fs.js'] = strToU8(generated.fsShim);
  entries['vendor/shim/util.js'] = strToU8(generated.utilShim);
  entries['README.md'] = strToU8(generated.readme);
  for (const relative of SETPIECE_VENDOR_FILES) {
    const response = await fetch(setpieceVendorUrl(relative));
    if (!response.ok) throw new Error(`vendor file missing: ${relative} (${response.status})`);
    entries[`vendor/setpiece/${relative}`] = new Uint8Array(await response.arrayBuffer());
  }
  const noticeParts = [];
  const liliNotice = entries['vendor/setpiece/integrations/lilis/LILIS-ENGINE-LICENSE.md'];
  if (liliNotice) noticeParts.push(liliNotice);
  const luxLicense = entries['vendor/setpiece/app/vendor/lux-pad-LICENSE.txt'];
  const luxDbNotice = entries['vendor/setpiece/app/vendor/lux-pad-THIRD_PARTY_NOTICES.md'];
  for (const part of [luxLicense, luxDbNotice]) {
    if (!part) continue;
    noticeParts.push(new Uint8Array([10, 10]));
    noticeParts.push(part);
  }
  if (noticeParts.length) {
    const total = noticeParts.reduce((sum, part) => sum + part.length, 0);
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const part of noticeParts) {
      merged.set(part, offset);
      offset += part.length;
    }
    entries['THIRD_PARTY_NOTICES.md'] = merged;
  }
  return entries;
}

async function exportLiliProject({ download = true } = {}) {
  try {
    const entries = await collectLiliProjectEntries();
    const zipped = zipSync(entries, { level: 6 });
    const safeName = String(state.sceneName || state.project?.name || 'scene')
      .replace(/[^\w.-]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'scene';
    const fileName = `${safeName}.setpiece-lili.zip`;
    const blob = new Blob([zipped], { type: 'application/zip' });
    if (download) downloadBlob(blob, fileName);
    setProjectStatus(`exported Lili project (${Object.keys(entries).length} files)`);
    return { entries, zipped, blob, fileName };
  } catch (error) {
    console.error(error);
    setProjectStatus(`Lili export failed: ${error.message}`, { error: true });
    throw error;
  }
}

async function importProjectFile(file, { force = false } = {}) {
  if (!force && !confirmDiscardChanges()) return false;
  clearTimeout(state.autosaveTimer);
  state.autosaveTimer = null;
  try {
    const { doc, files } = await readProjectBundle(file);
    await applySceneDocument(doc, { files });
    state.project = null;
    state.projectRecord = null;
    state.projectDirty = true;
    state.editRevision += 1;
    state.autosavePending = false;
    forgetProject().catch((error) => console.warn('could not clear the last project', error));
    setProjectStatus(`imported ${file.name}`);
    updateSceneMeta();
    return true;
  } catch (error) {
    console.error(error);
    setProjectStatus(`import failed: ${error.message}`, { error: true });
    throw error;
  }
}

function updateSceneMeta() {
  const count = state.objects.length;
  if (document.activeElement !== sceneNameInput) sceneNameInput.value = state.sceneName;
  const project = state.project?.name
    || (state.projectRecord?.name ? ` · ${state.projectRecord.name} · reconnect` : '');
  const storage = state.project && state.project.kind !== 'fs' ? ' · browser' : '';
  sceneMeta.textContent = `${count} object${count === 1 ? '' : 's'} · camera${project}${storage}${state.projectDirty ? ' *' : ''}`;
  updateProjectMenu();
}

function updateStats(draws, compileMs, rasterMs, gaps, compositeMs = 0) {
  const size = state.view.mode === 'camera'
    ? `${state.camera.resolution[0]}×${state.camera.resolution[1]}`
    : (state.last ? `${state.last.width}×${state.last.height}` : '–');
  statsEl.innerHTML = `
    <dt>Objects</dt><dd>${state.objects.length}</dd>
    <dt>Draws</dt><dd>${draws}</dd>
    <dt>Compile</dt><dd>${compileMs.toFixed(0)} ms</dd>
    <dt>Raster</dt><dd>${rasterMs.toFixed(0)} ms</dd>
    <dt>Composite</dt><dd>${compositeMs.toFixed(0)} ms</dd>
    <dt>Frame</dt><dd>${state.renderMs.toFixed(0)} ms</dd>
    <dt>View</dt><dd>${size}</dd>
    ${gaps ? `<dt>Gaps</dt><dd>${gaps}</dd>` : ''}`;
}

// --- interaction -----------------------------------------------------------

function resizeBacking() {
  const rect = canvas.getBoundingClientRect();
  const ratio = state.dragDprCap
    ? Math.min(viewPixelRatio(), state.dragDprCap)
    : viewPixelRatio();
  canvas.width = Math.max(1, Math.round(rect.width * ratio));
  canvas.height = Math.max(1, Math.round(rect.height * ratio));
  if (gpuCanvas) {
    gpuCanvas.width = canvas.width;
    gpuCanvas.height = canvas.height;
  }
  if (overlayCanvas) {
    overlayCanvas.width = canvas.width;
    overlayCanvas.height = canvas.height;
  }
  if (glCanvas) {
    glCanvas.width = canvas.width;
    glCanvas.height = canvas.height;
  }
}

function resize() {
  resizeBacking();
  const rect = canvas.getBoundingClientRect();
  state.pointer = { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  scheduleMaterialResolutionSync();
  requestFullRender();
}

let canvasResizeTimer = 0;
if (typeof ResizeObserver !== 'undefined') {
  // Wait for the sidebar width transition to settle. Resizing the backing store
  // on every animation frame clears the canvas faster than the full render can
  // repaint it, which reads as a black flash behind the sliding panel.
  new ResizeObserver(() => {
    clearTimeout(canvasResizeTimer);
    canvasResizeTimer = setTimeout(resize, 160);
  }).observe(canvas);
}

function canvasCssScale() {
  const rect = canvas.getBoundingClientRect();
  return {
    x: canvas.width / Math.max(1, rect.width),
    y: canvas.height / Math.max(1, rect.height),
  };
}

function setCameraInteracting(active) {
  document.dispatchEvent(new CustomEvent('setpiece-camera-interacting', { detail: { active } }));
}

function refreshCameraAfterDrag() {
  clearCameraAnimationPreview();
  refreshCameraTimelineInputs();
  if (cameraSelected()) updateInspector();
  else for (const card of pinnedCameraCards()) syncPinnedCameraCard(card);
  markProjectDirty();
  requestRender(state.dragQuality);
}

function orbitSceneCamera(dx, dy) {
  const matrix = state.camera.matrix;
  const eye = positionOf(matrix);
  let pivot = state.view.target.slice();
  let offset = [eye[0] - pivot[0], eye[1] - pivot[1], eye[2] - pivot[2]];
  let radius = Math.hypot(...offset);
  if (!(radius > 1e-6)) {
    const center = sceneBounds().center;
    pivot = center.slice();
    offset = [eye[0] - pivot[0], eye[1] - pivot[1], eye[2] - pivot[2]];
    radius = Math.hypot(...offset) || Math.max(state.sceneRadius, 1);
  }
  let yaw = Math.atan2(offset[0], -offset[2]);
  let pitch = Math.asin(clamp(offset[1] / radius, -1, 1));
  yaw -= rad(dx * 0.24);
  pitch = clamp(pitch + rad(dy * 0.22), rad(-89), rad(89));
  const nextEye = [
    pivot[0] + radius * Math.sin(yaw) * Math.cos(pitch),
    pivot[1] + radius * Math.sin(pitch),
    pivot[2] - radius * Math.cos(yaw) * Math.cos(pitch),
  ];
  const up = Math.abs(Math.sin(pitch)) > 0.999
    ? [matrix[4], matrix[5], matrix[6]]
    : [0, 1, 0];
  const look = M4.invert(M4.lookAt(nextEye, pivot, up));
  if (!look) return;
  state.camera.matrix = look;
  refreshCameraAfterDrag();
}

function panSceneCamera(dx, dy) {
  const camera = state.lastCamera;
  if (!camera) return;
  const basis = cameraBasis(camera);
  const wpp = camera.worldPerPixel;
  const scale = canvasCssScale();
  const move = [0, 0, 0];
  for (let i = 0; i < 3; i++) {
    move[i] = -basis.right[i] * dx * scale.x * wpp + basis.up[i] * dy * scale.y * wpp;
  }
  state.camera.matrix = M4.multiply(M4.translate(move[0], move[1], move[2]), state.camera.matrix);
  state.view.target = [
    state.view.target[0] + move[0],
    state.view.target[1] + move[1],
    state.view.target[2] + move[2],
  ];
  refreshCameraAfterDrag();
}

function startCameraDragLoop() {
  if (state.dragLoop) return;
  state.dragQuality = 1;
  state.dragFrameEma = 0;
  state.dragLastAt = performance.now();
  state.waterQuadFallback = false;
  state.waterSlowFrames = 0;
  // Do not carry a previous slow drag's water preview quality into the next
  // interaction or the idle frame after release.
  waterQuality = 1;
  waterFrameEma = 0;
  waterQualityCheckedAt = 0;
  waterQualityGraceUntil = performance.now() + 1000;
  resetWaterMeshForDrag();
  const step = () => {
    state.dragLoop = null;
    if (!state.dragging) return;
    const now = performance.now();
    const interval = state.dragLastAt ? now - state.dragLastAt : 16.7;
    state.dragLastAt = now;
    // Demand-only rendering made the FPS meter follow the pointer event rate:
    // a 40 Hz mouse drag read as 40 FPS even when a preview frame took 5 ms.
    requestRender(state.dragQuality);
    state.dragLoop = requestAnimationFrame(step);
    // Keep a full-resolution release frame, but shrink the preview until the
    // frame budget is met. Raster and paint are both included: the old
    // renderMs only counted the composite, so an expensive grid/upscale still
    // showed up as a drag-time FPS dip.
    // Include the real animation-frame interval: a frame can exceed the
    // budget because of canvas compositing or a WebGL readback even when the
    // render+paint timers are small. That was the remaining 30 fps case.
    const measured = (state.renderMs || 0) + (state.paintMs || 0);
    const cost = Number.isFinite(interval) && interval < 200
      ? Math.max(measured, interval)
      : measured;
    state.dragFrameEma = state.dragFrameEma
      ? state.dragFrameEma * 0.8 + cost * 0.2
      : cost;
    if (state.dragFrameEma > 18) {
      state.waterSlowFrames += 1;
    } else {
      state.waterSlowFrames = 0;
    }
    // A live displaced mesh needs a WebGL-to-2D surface transfer every frame.
    // If that cannot hold the budget, switch the drag preview to two textured
    // triangles over the material raster. The water texture still animates;
    // only the height displacement is deferred until release.
    if (state.waterSlowFrames >= 2) {
      state.waterQuadFallback = true;
      for (const object of state.objects) {
        if (hasMaterialDisplacement(object) && object.materialTopTexture) {
          updateMaterialQuadTexture(object, {
            width: object.materialTopTexture.width,
            height: object.materialTopTexture.height,
            canvas: object.materialTopTexture,
          });
        }
      }
    }
    // Start at full quality. On a fast machine the water surface and the
    // artwork stay sharp while the camera moves; only back off when the measured
    // render+paint budget cannot hold 60 fps. The old unconditional 0.15
    // preview made a live water cube look flat even at 60 fps.
    if (state.dragFrameEma > 18 && state.dragQuality > 0.2) {
      state.dragQuality = Math.max(0.2, state.dragQuality * 0.88);
    } else if (state.dragFrameEma > 13.5 && state.dragQuality > 0.45) {
      state.dragQuality = Math.max(0.45, state.dragQuality * 0.94);
    } else if (state.dragFrameEma < 10 && state.dragQuality < 1) {
      state.dragQuality = Math.min(1, state.dragQuality * 1.12);
    }
  };
  state.dragLoop = requestAnimationFrame(step);
}

function stopCameraDragLoop() {
  if (state.dragLoop) cancelAnimationFrame(state.dragLoop);
  state.dragLoop = null;
}

canvas.addEventListener('dblclick', (event) => {
  if (state.playback?.active || state.modal || state.extrude) return;
  const record = cameraAtClientPoint(event.clientX, event.clientY);
  if (!record) return;
  event.preventDefault();
  selectCamera({ id: record.id });
  if (state.view.mode !== 'camera') setViewMode('camera');
});

canvas.addEventListener('pointerdown', (event) => {
  const playing = Boolean(state.playback?.active);
  cancelViewSnap();
  if (voxelStudio?.active()) {
    if (event.button === 0) {
      voxelStudio.handlePointerDown(event);
      try { canvas.setPointerCapture(event.pointerId); } catch {}
      return;
    }
    if (event.button === 2) {
      try { canvas.setPointerCapture(event.pointerId); } catch {}
      state.dragging = { x: event.clientX, y: event.clientY };
      state.panning = event.shiftKey;
      state.orbit = !state.panning;
      state.moved = 0;
      state.cameraDragHistory = null;
      canvas.classList.add('dragging');
      setCameraInteracting(true);
      startCameraDragLoop();
      return;
    }
  }
  if (!playing && state.modal) {
    if (event.button === 2) cancelModal();
    else confirmModal();
    return;
  }
  if (event.button !== 0 && event.button !== 1) return;
  if (!playing && state.mouseMode === 'extrude' && event.button === 0) {
    const target = extrudeTargetAt(event);
    if (target) {
      startExtrudeDrag(event, target);
      return;
    }
    // Nothing extrudable under the pointer: fall through to the normal orbit /
    // pan gesture. A tool must not make empty space un-navigable.
  }
  // Camera navigation is allowed during Play: wheel already moved the camera,
  // and blocking pointer drag made Play feel frozen in both view modes. Play
  // only disables authoring gestures (extrude, selection, undo history).
  canvas.setPointerCapture(event.pointerId);
  state.dragging = { x: event.clientX, y: event.clientY };
  state.panning = event.shiftKey || event.button === 1;
  state.orbit = !state.panning;
  state.moved = 0;
  state.cameraDragHistory = !playing && state.view.mode === 'camera'
    ? captureHistorySnapshot()
    : null;
  canvas.classList.add('dragging');
  setCameraInteracting(true);
  startCameraDragLoop();
});

window.addEventListener('wheel', (event) => {
  if (event.defaultPrevented) return;
  if (event.ctrlKey || event.metaKey) handleMouseModeWheel(event);
}, { passive: false });

window.addEventListener('pointermove', (event) => {
  state.pointer = { x: event.clientX, y: event.clientY };
  // Modal keyboard transforms must track the pointer even when an orbit leaves
  // the canvas and crosses a panel; the canvas listener handles in-canvas moves.
  if (state.modal && event.target !== canvas) updateModal(event);
});

canvas.addEventListener('pointermove', (event) => {
  state.pointer = { x: event.clientX, y: event.clientY };
  if (state.modal) {
    updateModal(event);
    return;
  }
  if (state.extrude) {
    updateExtrudeDrag(event);
    return;
  }
  if (voxelStudio?.active() && !state.dragging) {
    voxelStudio.handlePointerMove(event);
    return;
  }
  if (!state.dragging) return;
  const dx = event.clientX - state.dragging.x;
  const dy = event.clientY - state.dragging.y;
  if (!dx && !dy) return;
  state.dragging = { x: event.clientX, y: event.clientY };
  state.moved += Math.abs(dx) + Math.abs(dy);
  // A DPR-2 backing store doubles the cost of the legacy full-canvas composite,
  // so that path drops to DPR 1 once movement is real (not on a click) and
  // restores the authored size for the release render. The retained backends
  // draw a handful of textured quads per frame: halving their backing store
  // bought nothing and made the artwork soft while it moved, which is the
  // complaint that vectors must stay crisp at 60 FPS.
  if (!state.dragDprCap && window.devicePixelRatio > 1 && state.moved >= 5
    && state.rendererEffective !== 'webgl2' && state.rendererEffective !== 'webgpu') {
    state.dragDprCap = 1;
    resizeBacking();
  }
  if (state.view.mode === 'camera') {
    if (state.panning) panSceneCamera(dx, dy);
    else orbitSceneCamera(dx, dy);
    return;
  }
  if (state.orbit) {
    state.view.yaw -= dx * 0.24;
    state.view.pitch = clamp(state.view.pitch + dy * 0.22, -89, 89);
  } else {
    const camera = state.lastCamera;
    if (camera) {
      const basis = cameraBasis(camera);
      const wpp = camera.worldPerPixel;
      const scale = canvasCssScale();
      const target = state.view.target.slice();
      for (let i = 0; i < 3; i++) {
        target[i] += -basis.right[i] * dx * scale.x * wpp + basis.up[i] * dy * scale.y * wpp;
      }
      state.view.target = target;
    }
  }
  requestRender(state.dragQuality);
});

function endDrag(event) {
  if (state.extrude) {
    finishExtrudeDrag(event);
    return;
  }
  if (voxelStudio?.active() && !state.dragging) {
    voxelStudio.handlePointerUp(event);
    if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
    return;
  }
  if (!state.dragging) return;
  stopCameraDragLoop();
  state.waterQuadFallback = false;
  state.waterSlowFrames = 0;
  waterQuality = 1;
  waterFrameEma = 0;
  waterQualityCheckedAt = 0;
  waterQualityGraceUntil = performance.now() + 1000;
  resetWaterMeshForDrag();
  if (state.dragDprCap) {
    state.dragDprCap = null;
    resizeBacking();
  }
  const wasClick = state.moved < 5;
  const cameraDragHistory = state.cameraDragHistory;
  state.cameraDragHistory = null;
  state.dragging = null;
  state.orbit = false;
  state.panning = false;
  setCameraInteracting(false);
  canvas.classList.remove('dragging');
  if (!wasClick && cameraDragHistory) pushHistory(cameraDragHistory);
  if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
  if (voxelStudio?.active()) requestFullRender();
  else if (wasClick) pickAt(event);
  else requestFullRender();
}
canvas.addEventListener('pointerup', endDrag);
canvas.addEventListener('pointercancel', (event) => {
  if (state.extrude) {
    cancelExtrudeDrag();
    return;
  }
  if (voxelStudio?.active() && !state.dragging) {
    voxelStudio.handlePointerUp(event);
    if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
    return;
  }
  endDrag(event);
});

canvas.addEventListener('contextmenu', (event) => {
  if (voxelStudio?.active()) {
    voxelStudio.handleContextMenu(event);
    return;
  }
  if (state.extrude) {
    event.preventDefault();
    cancelExtrudeDrag();
    return;
  }
  if (state.modal) {
    event.preventDefault();
    cancelModal();
    return;
  }
  event.preventDefault();
  if (state.playback?.active) {
    closeObjectContextMenu();
    return;
  }
  const { clientX, clientY } = event;
  const syntheticEvent = { preventDefault() {}, stopPropagation() {}, clientX, clientY };
  const cameraHit = cameraAtClientPoint(clientX, clientY);
  if (cameraHit) {
    showCameraContextMenu(syntheticEvent, cameraHit, { worldView: true });
    return;
  }
  objectIdAtClientPoint(clientX, clientY).then((objectId) => {
    const object = objectId ? state.objects.find((entry) => entry.id === objectId) || null : null;
    showObjectContextMenu(syntheticEvent, object, { worldView: true });
  }).catch((error) => {
    console.warn('context pick failed', error);
    showObjectContextMenu(syntheticEvent, null, { worldView: true });
  });
});

let wheelHistoryBefore = null;

canvas.addEventListener('wheel', (event) => {
  event.preventDefault();
  if (event.ctrlKey || event.metaKey) {
    handleMouseModeWheel(event);
    return;
  }
  mouseModeWheelAccum = 0;
  cancelViewSnap();
  if (event.shiftKey) {
    // Shift-wheel translates the view forward/back along its own axis instead
    // of changing zoom. In Camera view the scene camera (and its orbit target)
    // moves; in Orbit view only the target moves, so the artwork slides past
    // the fixed eye rather than scaling.
    if (state.view.mode === 'camera') {
      const matrix = state.camera.matrix;
      const forward = normalize3([matrix[8], matrix[9], matrix[10]]);
      const eye = positionOf(matrix);
      const target = state.view.target;
      let depth = (target[0] - eye[0]) * forward[0]
        + (target[1] - eye[1]) * forward[1]
        + (target[2] - eye[2]) * forward[2];
      if (!(depth > 1e-3)) depth = Math.max(state.sceneRadius * 2, 1);
      const span = Math.max(depth, state.sceneRadius * 1.5, 1);
      const offset = clamp(event.deltaY * span * 0.0009, -span * 2, span * 2);
      if (Math.abs(offset) > 1e-6) {
        if (!wheelHistoryBefore) wheelHistoryBefore = captureHistorySnapshot();
        state.camera.matrix = M4.multiply(
          M4.translate(forward[0] * offset, forward[1] * offset, forward[2] * offset),
          matrix,
        );
        state.view.target = [
          target[0] + forward[0] * offset,
          target[1] + forward[1] * offset,
          target[2] + forward[2] * offset,
        ];
        markProjectDirty();
      }
      if (cameraSelected()) updateInspector();
      else for (const card of pinnedCameraCards()) syncPinnedCameraCard(card);
    } else {
      const yaw = rad(state.view.yaw);
      const pitch = rad(state.view.pitch);
      const forward = [
        Math.sin(yaw) * Math.cos(pitch),
        Math.sin(pitch),
        -Math.cos(yaw) * Math.cos(pitch),
      ];
      const span = Math.max(state.view.distance / Math.max(state.view.zoom, 1e-6), 1);
      const offset = clamp(event.deltaY * span * 0.0009, -span * 2, span * 2);
      state.view.target = [
        state.view.target[0] + forward[0] * offset,
        state.view.target[1] + forward[1] * offset,
        state.view.target[2] + forward[2] * offset,
      ];
    }
    setCameraInteracting(true);
    requestRender(0.35);
    clearTimeout(state.wheelTimer);
    state.wheelTimer = setTimeout(() => {
      setCameraInteracting(false);
      if (wheelHistoryBefore) {
        pushHistory(wheelHistoryBefore);
        wheelHistoryBefore = null;
      }
      requestFullRender();
    }, 140);
    return;
  }
  if (state.view.mode === 'camera') {
    // Camera-view wheel is a dolly, not a lens change. Dividing the FOV used to
    // resize the camera's frustum in the orbit view and invalidate the water
    // material texture while most cached artwork stayed put; the frame looked
    // like it did nothing. Move the eye along its own forward axis by the
    // distance that produces the same apparent scale change, keeping the lens
    // and the frustum's shape authored.
    const factor = Math.exp(-event.deltaY * 0.0012);
    const matrix = state.camera.matrix;
    const forward = normalize3([matrix[8], matrix[9], matrix[10]]);
    const eye = positionOf(matrix);
    const target = state.view.target;
    let depth = (target[0] - eye[0]) * forward[0]
      + (target[1] - eye[1]) * forward[1]
      + (target[2] - eye[2]) * forward[2];
    if (!(depth > 1e-3)) depth = Math.max(state.sceneRadius * 2, 1);
    const offset = clamp(depth * (1 - 1 / factor), -depth * 4, depth * 0.9);
    if (Math.abs(offset) > 1e-6) {
      if (!wheelHistoryBefore) wheelHistoryBefore = captureHistorySnapshot();
      state.camera.matrix = M4.multiply(
        M4.translate(forward[0] * offset, forward[1] * offset, forward[2] * offset),
        matrix,
      );
      markProjectDirty();
    }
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
    if (wheelHistoryBefore) {
      pushHistory(wheelHistoryBefore);
      wheelHistoryBefore = null;
    }
    requestFullRender();
  }, 140);
}, { passive: false });

window.addEventListener('keydown', (event) => {
  if (objectContextMenu && !objectContextMenu.hidden && event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    closeObjectContextMenu();
    return;
  }
  if (voxelStudio?.active()) {
    if (voxelStudio.handleKeyDown(event)) return;
    // Scene shortcuts must not leak into the studio: Home used to fit the whole
    // scene and G/R/S transformed the hidden artwork while editing voxels.
    if (event.key === 'Home') {
      event.preventDefault();
      reframeActiveVoxelStudio();
    }
    return;
  }
  if (state.playback?.active) return;
  if (!exportBackdrop.hidden) return;
  if (filesDialogEl && !filesDialogEl.hidden) return;
  if (state.extrude && (event.key === 'Escape' || event.key === 'Enter')) {
    event.preventDefault();
    if (event.key === 'Escape') cancelExtrudeDrag();
    else finishExtrudeDrag(event);
    return;
  }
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
    if (key === 'g') {
      event.preventDefault();
      if (state.modal) return;
      if (event.shiftKey) ungroupSelectedObjects();
      else groupSelectedObjects();
      return;
    }
    if (key === 'd') {
      event.preventDefault();
      if (state.modal || state.extrude) return;
      if (cameraSelected() && state.selected?.id) duplicateCameraRecord(state.selected.id);
      else duplicateSelectedObjects();
      return;
    }
    if (key === 'c') {
      event.preventDefault();
      if (state.extrude) return;
      copySelectionToClipboard();
      return;
    }
    if (key === 'v') {
      event.preventDefault();
      if (state.modal || state.extrude) return;
      pasteClipboardObjects();
      return;
    }
    if (key === 's') {
      event.preventDefault();
      if (state.modal) return;
      if (state.projectMode === 'bundle') {
        exportProjectBundle().catch((error) => console.error(error));
      } else {
        saveProject({ saveAs: event.shiftKey }).catch((error) => console.error(error));
      }
      return;
    }
    if (key === 'o') {
      event.preventDefault();
      if (state.modal) return;
      if (state.projectMode === 'bundle') projectImportInput?.click();
      else openProject().catch((error) => console.error(error));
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
    if (state.workbenchPanel === 'timeline' && selectedTimelineKey()) {
      deleteTimelineKey();
      return;
    }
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
  if (voxelStudio?.active()) {
    // Double-clicking to place must not reset the orbit to the whole scene and
    // leave the edited voxel as a tiny speck; reframe the active volume instead.
    reframeActiveVoxelStudio();
    return;
  }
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
  const targetCamera = lensTargetIsCamera();
  if (targetCamera) {
    clearCameraAnimationPreview();
    state.camera.lens = type;
    state.camera.fov = fov;
    if (state.camera.warp == null) state.camera.warp = 0.5;
    refreshCameraTimelineInputs();
    markProjectDirty();
  } else {
    state.view.lens = type;
    state.view.fov = fov;
    if (state.view.warp == null) state.view.warp = 0.5;
  }
  syncToolbar();
  syncLensControls();
  updateInspector();
  // Changing the lens type changes the projection field, not the camera's
  // placement. Re-framing here silently moved the scene camera when the user
  // switched Ortho/Perspective/Fisheye from the top toolbar. Leave the camera
  // matrix and orbit target/distance untouched; Home / Frame camera remain the
  // explicit ways to reframe.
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
  if (state.view.mode === 'camera') state.camera.fov = clamp(state.camera.fov / 1.2, FOV_MIN, FOV_MAX);
  else state.view.zoom = clamp(state.view.zoom * 1.2, 0.01, 12);
  updateInspector();
  requestRender(1);
});
document.getElementById('zoom-out').addEventListener('click', () => {
  if (state.view.mode === 'camera') state.camera.fov = clamp(state.camera.fov * 1.2, FOV_MIN, FOV_MAX);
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

voxelEditButton?.addEventListener('click', () => {
  const object = selectedObject();
  if (object?.kind === 'voxel') enterVoxelStudio(object.id);
});

async function addFromSourceValue(selection) {
  if (selection === 'image:file') {
    imageFileInput.click();
    return;
  }
  if (selection === 'voxel:file') {
    voxelFileInput?.click();
    return;
  }
  try {
    addButton.disabled = true;
    if (selection === 'voxel:blank') addBlankVoxelObject();
    else if (selection === 'primitive:plane') addPlanePrimitive();
    else if (selection === 'primitive:cube') addCubePrimitive();
    else await addDocument(selection);
  } catch (error) {
    badgeEl.textContent = `add failed: ${error.message}`;
    console.error(error);
  } finally {
    addButton.disabled = false;
  }
}

addButton.addEventListener('click', () => addFromSourceValue(sourceSelect.value));

playStartButton?.addEventListener('click', async () => {
  try {
    suspendTimelinePreviewForPlay();
    if (state.playback?.paused) playController.resume();
    else await playController.start();
  } catch (error) {
    badgeEl.textContent = `play failed: ${error.message}`;
    console.error(error);
  }
});
playPauseButton?.addEventListener('click', () => playController.pause());
playStopButton?.addEventListener('click', () => playController.stop());
playAddActorButton?.addEventListener('click', () => createTestActor());
playPlayerSelect?.addEventListener('change', () => {
  const historyBefore = captureHistorySnapshot();
  state.play.playerObjectId = playPlayerSelect.value || null;
  pushHistory(historyBefore);
  syncPlayUI();
  markProjectDirty();
});
playColliderShape?.addEventListener('change', commitPlayVolumeChange);
playTriggerEnabled?.addEventListener('change', commitPlayVolumeChange);
for (const input of playColliderSizeInputs) input?.addEventListener('change', commitPlayVolumeChange);
// Commit first: syncing would overwrite the newly chosen action with the old
// trigger record before writePlayVolumeFromUI could read it.
playTriggerAction?.addEventListener('change', commitPlayVolumeChange);
for (const input of [playTriggerLevel, playTriggerSpawn, playTriggerEvent, playTriggerShot]) {
  input?.addEventListener('change', commitPlayVolumeChange);
}

sidebarToggle.addEventListener('click', () => setSidebarCollapsed(!state.sidebarCollapsed));
for (const button of mouseModeButtons) {
  button.addEventListener('click', () => setMouseMode(button.dataset.mouseMode));
}
window.addEventListener('resize', resize);

// --- automation surface ----------------------------------------------------

initVoxelStudio();

window.__scene3d = {
  newProject() {
    newProject();
  },
  worldState() {
    const caches = ensureWorldCaches();
    return {
      settings: cloneWorldSettings(state.world),
      hdriLoaded: Boolean(state.worldEnvironment),
      hdriMeta: state.worldHdriMeta ? { ...state.worldHdriMeta } : null,
      backgroundVisible: worldHdriVisibleInViewport(),
      lightingActive: worldLightingActive(),
      emitters: collectMaterialEmitters().length,
      envSH: caches.envSH ? caches.envSH.map((entry) => entry.slice()) : null,
    };
  },
  async loadWorldHdriFromUrl(url, name = null) {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`HDRI ${url}: ${response.status}`);
    const bytes = new Uint8Array(await response.arrayBuffer());
    const fileName = name || assetBaseName(url);
    const mime = /\.hdr$/i.test(fileName) ? 'image/vnd.radiance' : /\.exr$/i.test(fileName) ? 'image/x-exr' : 'image/png';
    const decoded = await decodeHdriBytes(bytes, { name: fileName, mime });
    const before = captureHistorySnapshot();
    const asset = {
      id: `asset${++state.assetSeq}`, name: fileName, mime, bytes,
      text: null, blob: null, src: null, persisted: false,
    };
    registerHdriAsset(asset, decoded.env, decoded.meta);
    syncWorldUI();
    refreshGraphLightingContext();
    pushHistory(before);
    markProjectDirty();
    requestRender(1);
    return { asset: asset.id, meta: { ...decoded.meta } };
  },
  setWorldLighting(enabled) {
    mutateWorldSettings((world) => {
      world.lighting.enabled = Boolean(enabled);
    });
    return state.world.lighting.enabled;
  },
  addWorldLight(kind = 'directional', spec = {}) {
    let added = null;
    mutateWorldSettings((world) => {
      world.lighting.lights = Array.isArray(world.lighting.lights) ? world.lighting.lights : [];
      const index = world.lighting.lights.length;
      const light = { ...defaultWorldLight(index), ...spec, kind };
      const used = new Set(world.lighting.lights.map((entry) => entry.id));
      let seq = index + 1;
      if (!spec.id) {
        while (used.has(`light${seq}`)) seq += 1;
        light.id = `light${seq}`;
      }
      if (!spec.name) light.name = `${kind === 'point' ? 'Point' : kind === 'spot' ? 'Spot' : 'Key'} light ${index + 1}`;
      world.lighting.lights.push(light);
      added = JSON.parse(JSON.stringify(light));
    });
    return added;
  },
  updateWorldLight(id, patch = {}) {
    const light = (state.world.lighting?.lights || []).find((entry) => entry.id === id);
    if (!light) return null;
    mutateWorldSettings((world) => {
      const target = (world.lighting.lights || []).find((entry) => entry.id === id);
      if (!target) return;
      for (const key of ['name', 'enabled', 'kind', 'color', 'intensity', 'range', 'coneAngle', 'penumbra']) {
        if (patch[key] !== undefined) target[key] = patch[key];
      }
      for (const key of ['direction', 'position', 'target']) {
        if (Array.isArray(patch[key])) target[key] = patch[key].slice(0, 3).map(Number);
      }
    });
    return JSON.parse(JSON.stringify(light));
  },
  removeWorldLight(id) {
    const index = (state.world.lighting?.lights || []).findIndex((entry) => entry.id === id);
    if (index < 0) return false;
    mutateWorldSettings((world) => {
      world.lighting.lights.splice(index, 1);
    });
    return true;
  },
  updateHdriSettings(patch = {}) {
    mutateWorldSettings((world) => {
      for (const key of ['rotation', 'background', 'lighting']) {
        if (patch[key] === undefined) continue;
        if (key === 'background' || key === 'lighting') world.hdri[key] = Boolean(patch[key]);
        else world.hdri[key] = Number(patch[key]) || 0;
      }
      if (patch.lightingIntensity !== undefined || patch.intensity !== undefined) {
        const raw = patch.lightingIntensity !== undefined ? patch.lightingIntensity : patch.intensity;
        const value = Number(raw);
        const intensity = Number.isFinite(value) ? Math.max(0, value) : 1;
        world.hdri.lightingIntensity = intensity;
        world.hdri.intensity = intensity;
      }
      if (patch.backgroundOpacity !== undefined) {
        const value = Number(patch.backgroundOpacity);
        world.hdri.backgroundOpacity = Number.isFinite(value) ? Math.max(0, value) : 1;
      }
    });
    return cloneWorldSettings(state.world.hdri);
  },
  addDocument(path, options) {
    // Return a small serializable summary, not the full object: the object
    // carries the scene/context graph and is circular, which makes remote
    // callers (and DevTools evaluation) try to clone the entire render tree.
    return addDocument(path, options).then((object) => ({
      id: object.id,
      name: object.name,
      kind: object.kind,
      size: object.size,
    }));
  },
  addPlane() {
    return addPlanePrimitive();
  },
  addCube() {
    return addCubePrimitive();
  },
  async addVoxel(source, options = {}) {
    const image = await decodeVoxelSource(source, options.name || 'Voxel');
    const object = addVoxelObjectFromImageData(image, options);
    return {
      id: object.id,
      name: object.name,
      kind: object.kind,
      size: object.size.slice(),
      dimensions: object.voxel.dimensions.slice(),
      palette: object.voxel.palette.length,
      cells: object.voxel.cells.length,
      faces: voxelMeshStats(object.voxel)?.faces || 0,
    };
  },
  addBlankVoxel(options = {}) {
    const object = addBlankVoxelObject(options);
    return {
      id: object.id,
      name: object.name,
      kind: object.kind,
      size: object.size.slice(),
      dimensions: object.voxel.dimensions.slice(),
      palette: object.voxel.palette.length,
      cells: object.voxel.cells.length,
      faces: voxelMeshStats(object.voxel)?.faces || 0,
      studio: state.voxelStudioObjectId,
    };
  },
  voxelInfo(id) {
    const object = state.objects.find((entry) => entry.id === id);
    if (!object || object.kind !== 'voxel' || !object.voxel) return null;
    const stats = voxelMeshStats(object.voxel);
    return {
      dimensions: object.voxel.dimensions.slice(),
      palette: object.voxel.palette.length,
      cells: object.voxel.cells.length,
      faces: stats?.faces || 0,
      vertices: stats?.vertices || 0,
      triangles: stats?.triangles || 0,
      size: object.size.slice(),
    };
  },
  raycastVoxel(id, origin, direction) {
    const object = state.objects.find((entry) => entry.id === id);
    return voxelObjectRaycast(object, origin, direction);
  },
  addTestActor() {
    const object = createTestActor();
    return object ? { id: object.id, name: object.name, kind: object.kind } : null;
  },
  async play() {
    suspendTimelinePreviewForPlay();
    if (state.playback?.paused) playController.resume();
    else await playController.start();
    return playController.stateInfo();
  },
  pausePlay() {
    playController.pause();
    return playController.stateInfo();
  },
  stopPlay() {
    return playController.stop();
  },
  playState() {
    return playController.stateInfo();
  },
  setPlayInput(codes) {
    playController.setInput(codes);
  },
  setPlayActions(actions) {
    playController.setActions(actions);
  },
  controllerState() {
    return playController.controllerState();
  },
  saveControllerProfile() {
    return playController.saveControllerProfile();
  },
  resetControllerProfile() {
    return playController.resetControllerProfile();
  },
  captureControllerInput() {
    return playController.captureControllerInput();
  },
  inputConfig() {
    return JSON.parse(JSON.stringify(normalizeInputSection(state.input)));
  },
  setInputConfig(patch = {}) {
    return setInputConfig(patch);
  },
  updateActionBinding(name, patch = {}) {
    return updateActionConfig(name, patch);
  },
  cameraTurnConfig() {
    return JSON.parse(JSON.stringify(normalizeCameraTurnConfig(state.play?.cameraTurn)));
  },
  setCameraTurn(patch = {}) {
    return updateCameraTurnConfig(patch);
  },
  playAdvance(steps = 1) {
    return playController.advance(steps);
  },
  setPlayPlayer(id) {
    state.play.playerObjectId = id || null;
    syncPlayUI();
    markProjectDirty();
  },
  setPlayAnimationParameter(objectId, name, value) {
    playController.getSession()?.game.setAnimationParameter(objectId, name, value);
    return playController.stateInfo();
  },
  triggerPlayAnimation(objectId, name) {
    playController.getSession()?.game.triggerAnimation(objectId, name);
    return playController.stateInfo();
  },
  playCameraShots() {
    return playController.getSession()?.game.cameraShots() || [];
  },
  playCameraShot(shotId) {
    return playController.getSession()?.game.playCameraShot(shotId) === true;
  },
  stopPlayCameraShot() {
    return playController.getSession()?.game.stopCameraShot() === true;
  },
  playCameraShotState() {
    return playController.getSession()?.game.cameraShotState() || { active: false };
  },
  playSetCamera(id) {
    const game = state.playback?.game;
    if (!game) return false;
    const ok = game.setCamera(String(id || ''));
    if (ok) playController.advance(0);
    return ok;
  },
  startPlayCameraAnimation(id, options = {}) {
    const game = state.playback?.game;
    if (!game) return false;
    const ok = game.playCameraAnimation(String(id || ''), options);
    if (ok) playController.advance(0);
    return ok;
  },
  stopPlayCameraAnimation() {
    const game = state.playback?.game;
    if (!game) return false;
    const ok = game.stopCameraAnimation();
    if (ok) playController.advance(0);
    return ok;
  },
  playCameraState() {
    const game = state.playback?.game;
    return game ? game.cameraState() : null;
  },
  setMapMaterial(objectId, spec = {}) {
    const object = state.objects.find((entry) => entry.id === objectId);
    if (!object) return null;
    const historyBefore = captureHistorySnapshot();
    if (spec === null) {
      object.materialId = null;
      pushHistory(historyBefore);
      syncMapMaterialUI(selectedObject(), cameraSelected());
      requestFullRender();
      markProjectDirty();
      return null;
    }
    let material = spec.id
      ? state.materials.find((entry) => entry.id === spec.id)
      : materialForObject(object);
    if (!material) material = createMapMaterial(spec.preset || 'checker');
    if (spec.name) material.name = String(spec.name);
    if (spec.preset) {
      material.preset = spec.preset;
      material.kind = spec.preset === 'triplanar' ? 'triplanar' : 'checker';
    }
    if (spec.kind) material.kind = spec.kind;
    if (spec.tileSize != null) material.tileSize = clamp(Number(spec.tileSize) || 100, 1, 100000);
    if (spec.rotation != null) material.rotation = clamp(Number(spec.rotation) || 0, -360, 360);
    if (spec.colorA) material.colorA = String(spec.colorA);
    if (spec.colorB) material.colorB = String(spec.colorB);
    if (spec.accent) material.accent = String(spec.accent);
    object.materialId = material.id;
    pushHistory(historyBefore);
    markProjectDirty();
    updateInspector();
    requestFullRender();
    return JSON.parse(JSON.stringify(material));
  },
  mapMaterial(objectId) {
    const object = state.objects.find((entry) => entry.id === objectId);
    const material = materialForObject(object);
    return material ? JSON.parse(JSON.stringify(material)) : null;
  },
  materials() {
    return state.materials.map((material) => JSON.parse(JSON.stringify(material)));
  },
  upsertAnimation(clip) {
    if (!clip || typeof clip !== 'object' || !clip.id) return null;
    const historyBefore = captureHistorySnapshot();
    const index = state.animations.findIndex((entry) => entry.id === clip.id);
    const next = JSON.parse(JSON.stringify(clip));
    if (index >= 0) state.animations[index] = next;
    else state.animations.push(next);
    hydratePartTrackPivots();
    state.animationClipId = next.id;
    pushHistory(historyBefore);
    syncTimelineUI();
    markProjectDirty();
    return next;
  },
  upsertStateMachine(machine) {
    if (!machine || typeof machine !== 'object' || !machine.id) return null;
    const historyBefore = captureHistorySnapshot();
    const index = state.stateMachines.findIndex((entry) => entry.id === machine.id);
    const next = JSON.parse(JSON.stringify(machine));
    if (index >= 0) state.stateMachines[index] = next;
    else state.stateMachines.push(next);
    pushHistory(historyBefore);
    syncTimelineUI();
    markProjectDirty();
    return next;
  },
  animations() {
    return state.animations.map((clip) => JSON.parse(JSON.stringify(clip)));
  },
  stateMachines() {
    return state.stateMachines.map((machine) => JSON.parse(JSON.stringify(machine)));
  },
  setTimelineClip(id) {
    state.animationClipId = id || null;
    state.timelineTime = 0;
    syncTimelineUI();
    applyTimelinePreview();
  },
  setTimelineTime(time) {
    const clip = selectedTimelineClip();
    state.timelineTime = Math.max(0, Math.min(Number(clip?.duration) || 1, Number(time) || 0));
    syncTimelineUI();
    applyTimelinePreview();
  },
  previewAnimation(clipId = null, time = state.timelineTime) {
    if (clipId) state.animationClipId = clipId;
    state.timelineTime = Number(time) || 0;
    syncTimelineUI();
    return applyTimelinePreview();
  },
  clearAnimationPreview() {
    clearTimelinePreview();
  },
  setTimelinePreviewPlaying(playing = true) {
    return setTimelinePreviewPlaying(Boolean(playing));
  },
  pauseTimelinePreview() {
    pauseTimelinePreview();
    return timelineStateSnapshot();
  },
  advanceTimelinePreview(dt = 0) {
    return advanceTimelinePreview(Number(dt) || 0);
  },
  timelineState() {
    return { ...timelineStateSnapshot(), eventId: state.timelineEventId || null };
  },
  previewTimelineState(name, time = 0) {
    return previewTimelineState(name, { time });
  },
  timelineGraphLayout() {
    if (!timelineGraphLayout) return null;
    return {
      width: timelineGraphLayout.width,
      height: timelineGraphLayout.height,
      duration: timelineGraphLayout.duration,
      plotLeft: timelineGraphLayout.plotLeft,
      plotWidth: timelineGraphLayout.plotWidth,
      rows: timelineGraphLayout.rows.map((row) => (row ? {
        top: row.top,
        bottom: row.bottom,
        min: row.min,
        max: row.max,
        channels: row.channels,
        keys: row.keyPoints.map((point) => ({
          x: point.x,
          y: point.y,
          time: point.time,
          channel: point.channel,
        })),
      } : null)),
      easingSegments: (timelineGraphLayout.easingSegments || []).map((entry) => ({
        ...entry,
        easing: typeof entry.easing === 'object' ? JSON.parse(JSON.stringify(entry.easing)) : entry.easing,
      })),
      instantKeys: (timelineGraphLayout.instantKeys || []).map((entry) => ({
        ...entry,
        keys: entry.keys.slice(),
      })),
      eventLane: timelineGraphLayout.eventLane ? { ...timelineGraphLayout.eventLane } : { top: 0, height: 0 },
      eventBlocks: (timelineGraphLayout.eventBlocks || []).map((entry) => ({ ...entry })),
      instantEventPairs: (timelineGraphLayout.instantEventPairs || []).map((entry) => ({ ...entry })),
    };
  },
  timelineEvents() {
    const clip = selectedTimelineClip();
    return (clip?.events || []).map((event) => JSON.parse(JSON.stringify(event)));
  },
  addTimelineEvent(patch = {}) {
    return addEditorTimelineEvent(patch);
  },
  updateTimelineEvent(id, patch = {}) {
    return updateEditorTimelineEvent(id, patch);
  },
  deleteTimelineEvent(id) {
    return deleteEditorTimelineEvent(id);
  },
  selectTimelineEvent(id) {
    const clip = selectedTimelineClip();
    const event = (clip?.events || []).find((entry) => entry.id === id) || null;
    state.timelineEventId = event?.id || null;
    syncTimelineUI();
    scheduleTimelineGraph();
    return event ? JSON.parse(JSON.stringify(event)) : null;
  },
  timelineSelectedEasing() {
    const selection = selectedTimelineKey();
    return selection ? normalizeEasing(selection.key.easing) : null;
  },
  setTimelineKeyEasing(easing) {
    return applyTimelineKeyEasing(easing);
  },
  setCollider(objectId, spec = {}) {
    const historyBefore = captureHistorySnapshot();
    const volume = setObjectPlayVolume(objectId, { ...spec, trigger: false });
    pushHistory(historyBefore);
    syncPlayUI();
    markProjectDirty();
    requestFullRender();
    return volume ? { ...volume } : null;
  },
  setTrigger(objectId, spec = {}) {
    const historyBefore = captureHistorySnapshot();
    const volume = setObjectPlayVolume(objectId, { ...spec, trigger: true });
    pushHistory(historyBefore);
    syncPlayUI();
    markProjectDirty();
    requestFullRender();
    return volume ? { ...volume } : null;
  },
  colliders() {
    return {
      colliders: state.colliders.map((entry) => ({ ...entry })),
      triggers: state.triggers.map((entry) => ({ ...entry })),
    };
  },
  playEvents() {
    const session = playController.getSession();
    return session ? session.game.events.map((event) => ({ ...event })) : [];
  },
  setRenderMode(mode) {
    setRenderMode(mode);
  },
  setContinuousRendering(enabled) {
    setContinuousRendering(enabled);
  },
  setMouseMode(mode) {
    setMouseMode(mode);
  },
  enterVoxelStudio(id) {
    return enterVoxelStudio(id);
  },
  exitVoxelStudio() {
    return exitVoxelStudio();
  },
  voxelStudioState() {
    return voxelStudio?.api() || { active: false };
  },
  voxelStudioSetTool(tool) {
    voxelStudio?.setTool(tool);
    return voxelStudio?.api() || null;
  },
  voxelStudioSetOptions(patch = {}) {
    voxelStudio?.setToolOption(patch);
    return voxelStudio?.api() || null;
  },
  voxelStudioSetShape(shape) {
    voxelStudio?.setBlockShape(shape);
    return voxelStudio?.api() || null;
  },
  voxelStudioSetColor(hex) {
    voxelStudio?.setColor(hex);
    return voxelStudio?.api() || null;
  },
  voxelStudioSetSelection(mode) {
    voxelStudio?.setSelection(mode);
    return voxelStudio?.api() || null;
  },
  voxelStudioSetBoundaryMode(mode) {
    voxelStudio?.setBoundaryMode(mode);
    return voxelStudio?.api() || null;
  },
  voxelStudioSetBoundaryWallsFirst(flag) {
    voxelStudio?.setBoundaryWallsFirst(flag);
    return voxelStudio?.api() || null;
  },
  voxelStudioSetBounds(settings = {}) {
    const result = voxelStudio?.setBounds?.(settings);
    return { changed: Boolean(result), state: voxelStudio?.api() || null };
  },
  voxelStudioAction(name, ...args) {
    if (!voxelStudio) return null;
    if (voxelStudio.actions && typeof voxelStudio.actions[name] === 'function') {
      return voxelStudio.actions[name](...args);
    }
    if (typeof voxelStudio[name] === 'function') return voxelStudio[name](...args);
    return null;
  },
  extrudeProbe(clientX, clientY) {
    const target = extrudeTargetAt({ clientX, clientY });
    if (!target) return null;
    return {
      id: target.object.id,
      kind: target.object.kind,
      side: target.side,
      vector: target.vector,
      normal: target.normal,
    };
  },
  extrudeObject(id, depth = 2) {
    const object = state.objects.find((entry) => entry.id === id);
    if (!object) return false;
    const historyBefore = captureHistorySnapshot();
    const next = convertObjectToExtrusion(object, depth);
    if (!next) return false;
    selectObject(next.id);
    pushHistory(historyBefore);
    requestFullRender();
    return true;
  },
  async sceneSnapshot() {
    const { doc, files } = await serializeSceneDocument({ allAssets: true });
    return {
      doc,
      files: files.map((file) => ({ src: file.src, bytes: Array.from(file.bytes) })),
    };
  },
  async loadSceneSnapshot(snapshot) {
    const files = new Map((snapshot.files || []).map((file) => [
      file.src,
      Uint8Array.from(file.bytes || []),
    ]));
    await applySceneDocument(snapshot.doc, { files });
  },
  setSideColorMode(mode) { setSideColorMode(mode); },
  copySelection() { return copySelectionToClipboard(); },
  pasteClipboard() { return pasteClipboardObjects(); },
  duplicateSelection() { return duplicateSelectedObjects(); },
  setSideSolidColor(colour) { setSideSolidColor(colour); },
  setRendererMode(mode) {
    setRendererPreference(mode);
  },
  async setRenderStyleMode(mode) {
    state.renderStyleMode = mode === 'rendered' || mode === 'editor' ? mode : 'auto';
    if (renderStyleModeSelect) renderStyleModeSelect.value = state.renderStyleMode;
    persistPreference(STYLE_PREF_KEY, state.renderStyleMode);
    if (state.renderStyleMode === 'auto') await chooseStyleAuto();
    else applyRenderMode(state.renderStyleMode);
  },
  async pickTest(x, y) {
    return pickAt({ clientX: x, clientY: y, shiftKey: false, metaKey: false, ctrlKey: false });
  },
  async pickAtPoint(x, y) {
    if (state.rendererEffective === 'webgl2' && state.last?.retained && state.sceneGL2) {
      return state.sceneGL2.pick({
        entries: state.last.entries,
        camera: state.lastCamera,
        width: state.last.width,
        height: state.last.height,
        style: state.renderMode,
        x,
        y,
      });
    }
    if (!state.sceneGPU || !state.last?.gpu) return null;
    return state.sceneGPU.pick({
      entries: state.last.entries,
      camera: state.lastCamera,
      width: canvas.width,
      height: canvas.height,
      viewport: state.lastRegion,
      style: state.renderMode,
      x,
      y,
    });
  },
  rendererState() {
    return {
      mode: state.rendererMode,
      effective: state.rendererEffective,
      cpu: state.cpuRenderer,
      reason: state.gpuReason,
      info: state.rendererInfo,
      styleMode: state.renderStyleMode,
      style: state.renderMode,
      styleInfo: state.styleInfo,
      gpu: state.sceneGPU ? state.sceneGPU.measure() : null,
    };
  },
  graph() {
    return state.graphEditor;
  },
  select(id, additive = false) {
    if (id === 'camera' || cameraRecordById(id)) {
      selectCamera({ additive: Boolean(additive), id });
    } else {
      selectObject(id, { additive: Boolean(additive) });
    }
  },
  cameras() {
    return {
      activeCameraId: state.activeCameraId || state.camera.id || 'camera',
      cameras: cameraRecords().map((camera) => ({
        ...camera,
        matrix: camera.matrix.slice(),
        resolution: [...camera.resolution],
        active: camera.id === state.activeCameraId,
      })),
    };
  },
  addCamera(options = {}) {
    const historyBefore = captureHistorySnapshot();
    const record = addCameraRecord({ ...options, activate: true });
    updateObjectList();
    updateInspector();
    pushHistory(historyBefore);
    markProjectDirty();
    requestRender(1);
    return { ...record, matrix: record.matrix.slice(), resolution: [...record.resolution] };
  },
  removeCamera(id) {
    const target = id || state.activeCameraId;
    const historyBefore = captureHistorySnapshot();
    if (!removeCameraRecord(target)) return false;
    updateObjectList();
    updateInspector();
    pushHistory(historyBefore);
    markProjectDirty();
    requestRender(1);
    return true;
  },
  setActiveCamera(id) {
    if (!cameraRecordById(id)) return false;
    selectCamera({ id });
    return true;
  },
  renameCamera(id, name) {
    const historyBefore = captureHistorySnapshot();
    const record = renameCameraRecord(id, name);
    if (!record) return null;
    updateObjectList();
    updateInspector();
    pushHistory(historyBefore);
    markProjectDirty();
    return record.name;
  },
  updateCamera(id, patch = {}) {
    const historyBefore = captureHistorySnapshot();
    const record = updateCameraRecord(id, patch);
    if (!record) return null;
    if (record === state.camera) {
      clearCameraAnimationPreview();
      refreshCameraTimelineInputs();
    }
    updateObjectList();
    updateInspector();
    syncToolbar();
    pushHistory(historyBefore);
    markProjectDirty();
    requestRender(1);
    return { ...record, matrix: record.matrix.slice(), resolution: [...record.resolution] };
  },
  cameraAnimations() {
    return (state.cameraAnimations || []).map((clip) => JSON.parse(JSON.stringify(clip)));
  },
  cameraShots() {
    return (state.cameraShots || []).map((shot) => JSON.parse(JSON.stringify(shot)));
  },
  addCameraShot(options = {}) {
    return addEditorCameraShot(options);
  },
  updateCameraShot(id, patch = {}) {
    return updateEditorCameraShot(id, patch);
  },
  deleteCameraShot(id) {
    return deleteEditorCameraShot(id);
  },
  previewCameraShot(id = null, options = {}) {
    return previewCameraShot(id, options);
  },
  stopCameraShotPreview() {
    return stopCameraShotPreview({ restore: true });
  },
  advanceCameraShotPreview(dt = 1 / 60) {
    return advanceCameraShotPreview(dt);
  },
  cameraShotPreviewState() {
    const preview = state.cameraShotPreview;
    if (!preview) return null;
    return {
      shotId: preview.shotId,
      ended: preview.ended,
      pose: preview.pose ? { ...preview.pose, matrix: preview.pose.matrix.slice(), resolution: preview.pose.resolution.slice() } : null,
      snapshot: cameraShotSnapshot(preview.controller),
      viewMode: state.view.mode,
    };
  },
  attachments() {
    return (state.attachments || []).map((entry) => JSON.parse(JSON.stringify(entry)));
  },
  attachmentState() {
    const resolved = state.playback?.active ? null : resolveEditorAttachmentMatrices();
    return {
      list: (state.attachments || []).map((entry) => {
        const key = attachmentRefKey(entry.child);
        const matrix = resolved?.get(key) || null;
        return {
          ...JSON.parse(JSON.stringify(entry)),
          matrix: matrix ? matrix.slice() : null,
        };
      }),
      playback: state.playback?.renderState ? {
        cameraAttached: Boolean(state.playback.renderState.cameraAttached),
        cameraAttachment: state.playback.renderState.cameraAttachment || null,
        cameraTurn: state.playback.renderState.cameraTurn || null,
        camera: state.playback.renderState.camera?.matrix?.slice() || null,
      } : null,
    };
  },
  attachTarget(child, parent, options = {}) {
    return attachTarget(child, parent, options);
  },
  detachTarget(child, options = {}) {
    return detachTarget(child, options);
  },
  updateAttachment(child, patch = {}) {
    return updateAttachmentTarget(child, patch);
  },
  createCameraAnimation(options = {}) {
    const historyBefore = captureHistorySnapshot();
    const clip = createCameraAnimationRecord(options);
    const index = state.cameraAnimations.findIndex((entry) => entry.id === clip.id);
    if (index >= 0) state.cameraAnimations[index] = clip;
    else state.cameraAnimations.push(clip);
    state.cameraClipId = clip.id;
    state.cameraAnimTime = 0;
    clearCameraAnimationPreview();
    pushHistory(historyBefore);
    updateInspector();
    markProjectDirty();
    requestRender(1);
    return JSON.parse(JSON.stringify(clip));
  },
  deleteCameraAnimation(id) {
    const targetId = id || state.cameraClipId;
    const index = (state.cameraAnimations || []).findIndex((clip) => clip.id === targetId);
    if (index < 0) return false;
    const historyBefore = captureHistorySnapshot();
    stopCameraAnimationPlayback();
    state.cameraAnimations.splice(index, 1);
    if (state.cameraClipId === targetId) {
      state.cameraClipId = state.cameraAnimations[Math.min(index, state.cameraAnimations.length - 1)]?.id || null;
    }
    state.cameraAnimTime = 0;
    clearCameraAnimationPreview();
    pushHistory(historyBefore);
    updateInspector();
    markProjectDirty();
    requestRender(1);
    return true;
  },
  saveCameraAnimation(clip) {
    if (!clip || typeof clip !== 'object' || !clip.id) return null;
    const historyBefore = captureHistorySnapshot();
    const next = normalizeCameraAnimationClipState(JSON.parse(JSON.stringify(clip)));
    const index = state.cameraAnimations.findIndex((entry) => entry.id === next.id);
    if (index >= 0) state.cameraAnimations[index] = next;
    else state.cameraAnimations.push(next);
    state.cameraClipId = next.id;
    if (state.cameraAnimationPreviewActive) updateCameraAnimationPreview({ request: true });
    pushHistory(historyBefore);
    updateInspector();
    markProjectDirty();
    requestRender(1);
    return JSON.parse(JSON.stringify(next));
  },
  captureCameraKey(options = {}) {
    const clip = findCameraAnimationClip(options.clipId) || selectedCameraAnimationClip();
    if (!clip) return null;
    const historyBefore = captureHistorySnapshot();
    const time = options.time == null ? state.cameraAnimTime : Number(options.time) || 0;
    captureCameraAnimationPose(clip, time, options.cameraId ? cameraRecordById(options.cameraId) : state.camera);
    if (state.cameraAnimationPreviewActive) updateCameraAnimationPreview({ request: true });
    pushHistory(historyBefore);
    syncCameraAnimationUI();
    markProjectDirty();
    requestRender(1);
    return JSON.parse(JSON.stringify(clip));
  },
  setCameraAnimationKey(options = {}) {
    const clip = findCameraAnimationClip(options.clipId) || selectedCameraAnimationClip();
    if (!clip || !options.property) return null;
    const historyBefore = captureHistorySnapshot();
    setCameraAnimationKeyValue(
      clip,
      options.property,
      options.time == null ? state.cameraAnimTime : Number(options.time) || 0,
      options.value,
      options.easing || null,
    );
    if (state.cameraAnimationPreviewActive) updateCameraAnimationPreview({ request: true });
    pushHistory(historyBefore);
    syncCameraAnimationUI();
    markProjectDirty();
    requestRender(1);
    return JSON.parse(JSON.stringify(clip));
  },
  cameraAnimationState() {
    return cameraAnimationStateSnapshot();
  },
  setCameraAnimationTime(time, options = {}) {
    return setCameraAnimationTime(time, options);
  },
  playCameraAnimation(id = null) {
    if (id && findCameraAnimationClip(id)) {
      state.cameraClipId = id;
      const clip = findCameraAnimationClip(id);
      if (clip?.cameraId && cameraRecordById(clip.cameraId)) activateCameraRecord(clip.cameraId);
      state.cameraAnimTime = 0;
      clearCameraAnimationPreview();
    }
    setCameraAnimationPlaying(true);
    return cameraAnimationStateSnapshot();
  },
  pauseCameraAnimation() {
    setCameraAnimationPlaying(false);
    return cameraAnimationStateSnapshot();
  },
  stopCameraAnimation() {
    stopCameraAnimationPlayback();
    state.cameraAnimationPreviewActive = false;
    state.cameraAnimationPreview = null;
    state.cameraAnimTime = 0;
    syncCameraAnimationUI();
    requestRender(1);
    return cameraAnimationStateSnapshot();
  },
  advanceCameraAnimation(dt) {
    return advanceCameraAnimationPreview(dt);
  },
  selectPart(objectId, partKey, additive = false) {
    return selectVectorPart(objectId, partKey, { additive: Boolean(additive) });
  },
  clearPartSelection() {
    if (!state.selectedPart && !state.selectedParts.length) return null;
    clearSelectedParts();
    updateObjectList();
    updateInspector();
    requestRender(1);
    return null;
  },
  vectorParts(objectId) {
    const object = state.objects.find((entry) => entry.id === objectId);
    const tree = object ? vectorPartsFor(object) : null;
    if (!tree) return [];
    return tree.flat.map((part) => ({
      key: part.key,
      label: part.label || part.key,
      parentKey: part.parentKey || null,
      kind: part.kind || null,
      tag: part.tag || null,
    }));
  },
  partBounds(objectId, partKey = null) {
    const object = state.objects.find((entry) => entry.id === objectId);
    if (!object) return null;
    const key = partKey || selectedPartKey(object);
    if (!key) return null;
    const bounds = partUserBoundsAt(object, key, objectPartPlacesFor(object));
    if (!bounds) return null;
    const entry = displayAnimationEntry(object);
    const pose = entry?.matrix || object.matrix;
    const camera = state.lastCamera;
    const root = M4.multiply(objectDisplayMatrix(object, camera, pose), artworkPlacement(object.doc));
    const cornersUser = [[bounds[0], bounds[1]], [bounds[2], bounds[1]], [bounds[2], bounds[3]], [bounds[0], bounds[3]]];
    const world = cornersUser.map(([x, y]) => M4.transformPoint(root, x, y, 0));
    const screen = camera && state.lastRegion
      ? world.map((point) => {
        const projected = projectWorld(point, M4.identity(), camera);
        return projected ? toScreen(projected, state.lastRegion, camera) : null;
      })
      : null;
    const cx = (bounds[0] + bounds[2]) / 2;
    const cy = (bounds[1] + bounds[3]) / 2;
    const centerWorld = M4.transformPoint(root, cx, cy, 0);
    const projectedCenter = camera ? projectWorld(centerWorld, M4.identity(), camera) : null;
    return {
      user: bounds.slice(),
      center: [cx, cy],
      world,
      centerWorld,
      screen,
      centerScreen: projectedCenter && state.lastRegion
        ? toScreen(projectedCenter, state.lastRegion, camera)
        : null,
    };
  },
  fitCameraToSelection({ aim = false, distance = null, margin = null } = {}) {
    return fitCameraToSelection({ aim, distance, margin });
  },
  selectMany(ids) {
    const list = Array.isArray(ids) ? ids : String(ids || '').split(',');
    const names = list.map((id) => String(id).trim()).filter(Boolean);
    clearSelectedParts();
    selectObjectIdsExact(state, names, names.includes('camera'));
    updateObjectList();
    updateInspector();
    requestRender(1);
  },
  renameScene(name) {
    state.sceneName = String(name || '').trim() || 'Untitled';
    updateSceneMeta();
    markProjectDirty();
  },
  renameObject(id, name) {
    renameObject(id, name);
  },
  moveSelectionToGroup(groupId) {
    applyListDrop({ kind: 'objects', ids: [...state.selectedIds] }, groupId || null);
  },
  moveGroup(groupId, parentId) {
    applyListDrop({ kind: 'group', id: groupId }, parentId || null);
  },
  groupSelected() {
    groupSelectedObjects();
  },
  ungroupSelected() {
    ungroupSelectedObjects();
  },
  setAlignAsGroup(value) {
    state.alignAsGroup = Boolean(value);
    updateAlignPanel();
  },
  setAlignPreserveGroups(value) {
    state.alignPreserveGroups = Boolean(value);
    updateAlignPanel();
  },
  setVisible(id, visible) {
    setObjectVisible(id, Boolean(visible));
  },
  setGroupVisible(id, visible) {
    setGroupVisible(id, Boolean(visible));
  },
  renameGroup(id, name) {
    renameGroup(id, name);
  },
  groups() {
    return state.groups.map((group) => ({ ...group }));
  },
  setPickThroughTransparent(value) {
    state.pickThroughTransparent = Boolean(value);
    if (pickTransparentToggle) pickTransparentToggle.checked = state.pickThroughTransparent;
    try { localStorage.setItem('setpiece-pick-transparent', state.pickThroughTransparent ? 'on' : 'off'); } catch {}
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
  setSidebarCollapsed(value) {
    setSidebarCollapsed(value);
  },
  toggleSidebar() {
    setSidebarCollapsed(!state.sidebarCollapsed);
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
    pruneEmptyGroups();
    state.selectedIds = state.selectedIds.filter((selectedId) => selectedId !== id);
    state.selected = state.selectedIds.length
      ? { kind: 'object', id: state.selectedIds[state.selectedIds.length - 1] }
      : null;
    updateObjectList();
    updateSceneMeta();
    updateInspector();
    markProjectDirty();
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
    markProjectDirty();
    requestRender(1);
  },
  setRenderPriority(id, value) {
    const object = state.objects.find((entry) => entry.id === id);
    if (!object) return;
    if (object.renderPriority === Math.trunc(Number(value) || 0)) return;
    const historyBefore = captureHistorySnapshot();
    object.renderPriority = Math.trunc(Number(value) || 0);
    if (state.selected?.kind === 'object' && state.selected.id === id) updateInspector();
    pushHistory(historyBefore);
    requestRender(1);
  },
  setCamera({ position, rotation, fov, resolution, lens, warp, cropAspect, aimFit } = {}) {
    cancelViewSnap();
    const current = decompose(state.camera.matrix);
    state.camera.matrix = composeMatrix(
      position || current.position,
      rotation || current.rotation,
      [1, 1, 1],
    );
    if (fov != null) state.camera.fov = clamp(Number(fov), FOV_MIN, FOV_MAX);
    if (warp != null) state.camera.warp = clamp(Number(warp), 0, 1);
    if (resolution) state.camera.resolution = resolution;
    if (cropAspect != null) state.camera.cropAspect = Boolean(cropAspect);
    if (aimFit != null) state.camera.aimFit = Boolean(aimFit);
    if (lens) {
      state.camera.lens = lens;
      if (lens === 'fisheye') state.camera.fov = 60;
    }
    clearCameraAnimationPreview();
    refreshCameraTimelineInputs();
    syncToolbar();
    updateInspector();
    markProjectDirty();
    requestRender(1);
  },
  setCameraCropAspect(value) {
    state.camera.cropAspect = Boolean(value);
    syncCameraFitToggles();
    markProjectDirty();
  },
  setCameraAimFit(value) {
    state.camera.aimFit = Boolean(value);
    syncCameraFitToggles();
    markProjectDirty();
  },
  async exportImage(options = {}) {
    const source = options.source === 'camera' ? 'camera' : 'orbit';
    const width = validExportSize(options.width);
    const height = validExportSize(options.height);
    const format = EXPORT_FORMATS[options.format] ? options.format : 'png';
    if (!width || !height) throw new Error(`size must be 1-${MAX_EXPORT_SIZE} px`);
    const result = await exportScene({
      source,
      style: options.style === 'editor' ? 'editor' : 'rendered',
      width,
      height,
      format,
      quality: options.quality == null ? 0.92 : Number(options.quality),
      background: options.background || 'transparent',
      motion: options.motion,
      rangeStart: options.rangeStart,
      rangeEnd: options.rangeEnd,
      fps: options.fps,
      input: options.input,
      onProgress: options.onProgress,
    });
    return {
      ...result,
      blob: undefined,
      dataUrl: await blobToDataUrl(result.blob),
    };
  },
  async videoSupport(format = 'webm') {
    const codec = format === 'mp4'
      ? await supportedMp4Codec(640, 360, 30)
      : await supportedVideoCodec(640, 360, 30);
    return codec || null;
  },
  saveProject(options) {
    return saveProject(options);
  },
  openProject(options) {
    return openProject(options);
  },
  exportProjectBundle() {
    return exportProjectBundle();
  },
  exportProjectDataUrl: async () => blobToDataUrl(await exportProjectBundle()),
  async exportLiliProject({ download = false } = {}) {
    const result = await exportLiliProject({ download });
    return {
      fileName: result.fileName,
      files: Object.entries(result.entries).map(([path, bytes]) => ({
        path,
        base64: bytesToBase64(bytes),
      })),
    };
  },
  importProject(file, options) {
    return importProjectFile(file, options);
  },
  importProjectBytes(bytes, name = 'scene.setpiece.zip', options) {
    return importProjectFile(new File([new Uint8Array(bytes)], name), options);
  },
  serializeScene(options) {
    return serializeSceneDocument(options);
  },
  sceneJSON: async (options) => (await serializeSceneDocument(options)).doc,
  applySceneJSON(doc, files = []) {
    return applySceneDocument(doc, {
      files: new Map(files.map((file) => [file.src, new Uint8Array(file.bytes)])),
    });
  },
  loadSceneFromUrl(url, options) {
    return loadSceneFromUrl(url, options);
  },
  recallProjectState: async () => {
    const recalled = await recallProject();
    return recalled
      ? { kind: recalled.record.kind, name: recalled.record.name, permission: recalled.permission }
      : null;
  },
  projectState() {
    return {
      name: state.project?.name || null,
      kind: state.project?.kind || null,
      dirty: state.projectDirty,
      assets: state.objects.filter((object) => object.asset).length,
      reconnect: Boolean(state.projectRecord && !state.project),
    };
  },
  openFiles(path = null) {
    return openFilesViewer(path);
  },
  closeFiles() {
    return getFilesViewer()?.close({ force: true }) ?? false;
  },
  filesState() {
    return getFilesViewer()?.state() || null;
  },
  filesSelect(path) {
    return getFilesViewer()?.select(path) || null;
  },
  filesSave() {
    return getFilesViewer()?.save() || null;
  },
  filesNewScript() {
    return getFilesViewer()?.newScript() || null;
  },
  filesSetEntry() {
    return getFilesViewer()?.setEntry() || null;
  },
  filesRename(path, nextPath) {
    return renameWorkspaceFile(path, nextPath);
  },
  filesDelete(path) {
    return deleteWorkspaceFile(path);
  },
  filesDuplicate(path) {
    return duplicateWorkspaceFile(path);
  },
  filesImport(fileList) {
    return importWorkspaceFiles(fileList);
  },
  listProjectFiles() {
    return listWorkspaceFilePaths();
  },
  projectScriptFiles() {
    return {
      entry: normalizeScriptsSection(state.scripts).entry,
      files: Object.fromEntries(state.scriptFiles || []),
    };
  },
  createProjectScript(path = null, source = undefined) {
    return createProjectScriptFile(path, source === undefined ? DEFAULT_SCRIPT_SOURCE : source);
  },
  writeProjectScript(path, text) {
    return writeProjectScriptText(path, text);
  },
  setProjectScriptEntry(path) {
    return setProjectScriptEntry(path);
  },
  measure() {
    return {
      mode: state.view.mode,
      sceneName: state.sceneName,
      groups: state.groups.map((group) => ({ ...group })),
      play: (() => {
        const info = playController.stateInfo();
        return {
          active: info.active,
          paused: info.paused,
          time: info.time,
          stepCount: info.stepCount,
          fixedStep: info.fixedStep,
          level: info.level,
          player: info.player,
          entities: info.entities,
          cameraId: info.cameraId || null,
          cameraAnimation: info.cameraAnimation || null,
          cameraAttached: info.cameraAttached === true,
          cameraAttachment: info.cameraAttachment || null,
          cameraTurn: info.cameraTurn || null,
          cameraShot: info.cameraShot || { active: false },
          actions: info.actions || null,
          controller: info.controller || null,
          camera: info.camera || null,
        };
      })(),
      input: JSON.parse(JSON.stringify(normalizeInputSection(state.input))),
      cameraTurn: JSON.parse(JSON.stringify(normalizeCameraTurnConfig(state.play?.cameraTurn))),
      controller: playController.controllerState(),
      pickThroughTransparent: state.pickThroughTransparent,
      renderer: {
        mode: state.rendererMode,
        effective: state.rendererEffective,
        cpu: state.cpuRenderer,
        reason: state.gpuReason,
        info: state.rendererInfo,
        styleMode: state.renderStyleMode,
        style: state.renderMode,
        styleInfo: state.styleInfo,
        liveFps: state.liveFps,
        gpu: state.sceneGPU ? state.sceneGPU.measure() : null,
        gl: state.sceneGL2 ? state.sceneGL2.measure() : null,
        glReason: state.glReason,
        webgl: getWebGL2Info(),
      },
      sidebarCollapsed: state.sidebarCollapsed,
      mouseMode: state.mouseMode,
      cameraInSelection: state.cameraInSelection,
      alignAsGroup: state.alignAsGroup,
      alignPreserveGroups: state.alignPreserveGroups,
      pickDebug: state.lastPick || [],
      keyframeOverlay: state.keyframeOverlayDebug || null,
      animationPaths: state.animationPathsDebug || [],
      overlayDebug: state.overlayDebug || null,
      selected: state.selected,
      selectedIds: [...state.selectedIds],
      selectedPart: state.selectedPart && selectedPartKey() ? { ...state.selectedPart } : null,
      selectedParts: partSelectionEntries().map((entry) => ({ ...entry })),
      graphTargetId: state.graphTargetId,
      graphLoading: state.graphLoading,
      lightingDebug: state.lastLightingDebug || null,
      world: {
        settings: cloneWorldSettings(state.world),
        hdriLoaded: Boolean(state.worldEnvironment),
        hdriMeta: state.worldHdriMeta ? { ...state.worldHdriMeta } : null,
        backgroundVisible: worldHdriVisibleInViewport(),
        lightingActive: worldLightingActive(),
        emitters: collectMaterialEmitters().length,
        lightingKey: lightingCacheKey(currentLightingFrame()),
      },
      objects: state.objects.map((object) => ({
        id: object.id,
        name: object.name,
        kind: object.kind || null,
        planeFill: object.planeFill || null,
        animationPadding: animationPaddingFor(object),
        partTransforms: object.partTransforms ? JSON.parse(JSON.stringify(object.partTransforms)) : {},
        partVisibility: authoredPartVisibility(object),
        partOpacity: authoredPartOpacity(object),
        extrusion: object.kind === 'extrusion' ? {
          depth: object.depth,
          contours: object.extrusionContours?.length || 0,
          points: (object.extrusionContours || []).reduce((sum, contour) => sum + contour.length, 0),
          faces: Object.keys(object.faces || {}).length,
          sideFaces: Object.keys(object.faces || {}).filter((side) => side.startsWith('side')).length,
          frontDocument: object.faces?.front?.doc === object.doc,
          backDocument: object.faces?.back?.doc === object.doc,
          sideFill: object.faces?.side0?.fill || null,
          sideColorMode: object.sideColorMode || 'exact',
          sideSolidColor: object.sideSolidColor || null,
          cost: state.lastExtrudeCost || null,
          // How much Smooth softens the sampled steps: the raw colour distance
          // across each wall, and the distance between its feathered stops.
          blend: (() => {
            const sides = Object.entries(object.faces || {})
              .filter(([key]) => key.startsWith('side'))
              .map(([, face]) => face);
            const distance = (a, b) => {
              const ca = hexChannels(a);
              const cb = hexChannels(b);
              if (!ca || !cb) return 0;
              return Math.hypot(ca[0] - cb[0], ca[1] - cb[1], ca[2] - cb[2]);
            };
            let maxRaw = 0;
            let maxSmooth = 0;
            let graded = 0;
            for (const face of sides) {
              const [rawA, rawB] = face.vertexColors || [];
              const [smoothA, smoothB] = face.smoothColors || [];
              const raw = distance(rawA, rawB);
              const smooth = distance(smoothA, smoothB);
              if (raw > maxRaw) maxRaw = raw;
              if (smooth > maxSmooth) maxSmooth = smooth;
              if (raw > 24 && smooth < raw - 4) graded += 1;
            }
            return { faces: sides.length, maxRaw: Math.round(maxRaw), maxSmooth: Math.round(maxSmooth), graded };
          })(),
        } : null,
        boundaryMode: object.kind === 'voxel' ? normalizeVoxelBoundaryMode(object.boundaryMode) : null,
        boundaryWallsFirst: object.kind === 'voxel' ? object.boundaryWallsFirst === true : null,
        autoGrow: object.kind === 'voxel' ? normalizeVoxelAutoGrow(object.autoGrow) : null,
        minDimensions: object.kind === 'voxel' ? normalizeVoxelMinDimensions(object.minDimensions) : null,
        boundsAnchors: object.kind === 'voxel' ? normalizeVoxelBoundsAnchors(object.boundsAnchors) : null,
        voxel: (() => {
          if (object.kind !== 'voxel' || !object.voxel) return null;
          const stats = voxelMeshStats(object.voxel);
          return {
            dimensions: object.voxel.dimensions.slice(),
            palette: object.voxel.palette.length,
            cells: object.voxel.cells.length,
            faces: stats?.faces || 0,
            vertices: stats?.vertices || 0,
            triangles: stats?.triangles || 0,
          };
        })(),
        matrix: object.matrix,
        transform: decompose(object.matrix),
        renderPriority: object.renderPriority || 0,
        opacity: object.opacity ?? 1,
        visible: object.visible !== false,
        groupId: object.groupId || null,
        order: object.order ?? null,
        faceCamera: { ...(object.faceCamera || {}) },
        displayMatrix: objectDisplayMatrix(object, state.lastCamera),
        size: object.size,
        bounds: objectWorldBounds(object),
        baked: object.baked,
        material: Boolean(object.materialScene || object.materialRaster),
        materialFlat: Boolean(object.materialFlatScene),
        materialEmission: Array.isArray(object.materialEmission) ? object.materialEmission.slice() : null,
        materialDisplacement: hasMaterialDisplacement(object),
        materialOffset: Boolean(object.materialOffsetExpression),
        topMeshDisabled: Boolean(object.materialTopMeshDisabled),
        meshMaxSide: object.materialMeshMaxSide || null,
        materialResolution: object.materialRaster?.width || object.materialRaster?.canvas?.width || null,
        bakeTarget: object.bakeTarget || null,
        materialSideSample: object.materialSideSample || null,
        materialWaterOpacity: object.materialWaterOpacity ?? null,
        materialSideScene: Boolean(object.materialSideScene),
        materialSideVersion: object.materialSideVersion || 0,
        asset: object.asset ? { id: object.asset.id, src: object.asset.src, name: object.asset.name } : null,
        graph: object.graph
          ? { nodes: object.graph.nodes?.length || 0, connections: object.graph.connections?.length || 0 }
          : null,
        images: countImageNodes(object.scene),
        texture: object.texture ? [object.texture.width, object.texture.height] : null,
      })),
      camera: {
        id: state.camera.id || state.activeCameraId || 'camera',
        name: state.camera.name || 'Camera',
        matrix: state.camera.matrix,
        transform: decompose(state.camera.matrix),
        fov: state.camera.fov,
        warp: state.camera.warp,
        orthoHeight: state.camera.orthoHeight,
        resolution: state.camera.resolution,
        lens: state.camera.lens,
        cropAspect: state.camera.cropAspect !== false,
        aimFit: state.camera.aimFit === true,
      },
      cameras: {
        activeCameraId: state.activeCameraId || state.camera.id || 'camera',
        list: cameraRecords().map((camera) => ({
          id: camera.id,
          name: camera.name || camera.id,
          active: camera.id === state.activeCameraId,
          matrix: camera.matrix.slice(),
          fov: camera.fov,
          lens: camera.lens,
          resolution: [...camera.resolution],
        })),
      },
      cameraAnimation: cameraAnimationStateSnapshot(),
      attachments: state.attachments
        ? state.attachments.map((entry) => JSON.parse(JSON.stringify(entry)))
        : [],
      cameraDebug: state.cameraDebug || [],
      cameraFitInfo: state.cameraFitInfo,
      renderCount: state.renderCount || 0,
      continuousRender: state.continuousRender,
      waterSteps: state.waterSteps || 0,
      waterLastStepAt: state.waterLastStepAt || 0,
      axisDebug: state.axisDebug || [],
      axisGuide: state.axisGuide || null,
      gridDebug: state.gridDebug || null,
      view: { ...state.view, target: [...state.view.target] },
      region: state.lastRegion,
      canvas: [canvas.width, canvas.height],
      render: state.last
        ? {
          width: state.last.width,
          height: state.last.height,
          compositeMs: state.compositeMs || 0,
          compileMs: state.compileMs || 0,
          rasterMs: state.rasterMs || 0,
          frameMs: state.renderMs || 0,
          paintMs: state.paintMs || 0,
          addCost: state.lastAddCost || null,
          fallback: state.glReason || state.gpuReason || null,
          dragQuality: state.dragQuality,
          topMesh: state.last.topMesh || 0,
          waterQuad: state.last.waterQuad || 0,
          waterOverlays: (state.last.waterOverlays || []).length,
          retained: Boolean(state.last.retained),
          draws: state.draws || 0,
          quality: state.lastRenderQuality || 1,
          waterActive: Boolean(state.waterRenderActive),
          fastComposite: Boolean(state.compositeFast),
          gpu: Boolean(state.last.gpu),
          entries: [...new Set((state.last.entries || []).map((entry) => entry.object.id))],
        }
        : null,
      modal: state.modal ? { action: state.modal.action, axis: state.modal.axis } : null,
      voxelStudio: voxelStudio?.api() || { active: false },
    };
  },
  // World point -> camera pixel, in the last render's resolution. Used by the
  // clipping checks to locate an intersection line without duplicating the
  // camera construction. Returns the raw camera pixel, not page coordinates.
  project(x, y, z) {
    if (!state.lastCamera) return null;
    return projectWorld([Number(x), Number(y), Number(z)], M4.identity(), state.lastCamera);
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
groupSelectedButton?.addEventListener('click', groupSelectedObjects);
ungroupSelectedButton?.addEventListener('click', ungroupSelectedObjects);
alignAsGroupButton?.addEventListener('click', () => {
  state.alignAsGroup = !state.alignAsGroup;
  updateAlignPanel();
});
alignPreserveGroupsButton?.addEventListener('click', () => {
  state.alignPreserveGroups = !state.alignPreserveGroups;
  updateAlignPanel();
});
sceneNameInput?.addEventListener('input', () => {
  state.sceneName = sceneNameInput.value;
  markProjectDirty();
});
sceneNameInput?.addEventListener('change', () => {
  const next = sceneNameInput.value.trim() || 'Untitled';
  state.sceneName = next;
  sceneNameInput.value = next;
  updateSceneMeta();
  markProjectDirty();
});
sceneNameInput?.addEventListener('keydown', (event) => {
  if (event.key === 'Enter') {
    event.preventDefault();
    sceneNameInput.blur();
  } else if (event.key === 'Escape') {
    event.preventDefault();
    sceneNameInput.value = state.sceneName;
    sceneNameInput.blur();
  }
});
lensSettingsButton?.addEventListener('click', (event) => {
  event.stopPropagation();
  lensPopover.hidden = !lensPopover.hidden;
  lensSettingsButton.setAttribute('aria-expanded', String(!lensPopover.hidden));
  document.body.classList.toggle('lens-popover-open', !lensPopover.hidden);
});
document.addEventListener('pointerdown', (event) => {
  if (!lensPopover || lensPopover.hidden) return;
  if (lensPopover.contains(event.target) || lensSettingsButton?.contains(event.target)) return;
  lensPopover.hidden = true;
  lensSettingsButton?.setAttribute('aria-expanded', 'false');
  document.body.classList.remove('lens-popover-open');
});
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
fitKeepButton.addEventListener('click', () => fitCameraToSelection({ aim: state.camera.aimFit === true }));
addCameraButton?.addEventListener('click', () => {
  const historyBefore = captureHistorySnapshot();
  addCameraRecord({ activate: true });
  updateObjectList();
  updateInspector();
  pushHistory(historyBefore);
  markProjectDirty();
  requestRender(1);
});
cameraClipSelect?.addEventListener('change', () => {
  const id = cameraClipSelect.value || null;
  state.cameraClipId = id;
  const clip = findCameraAnimationClip(id);
  stopCameraAnimationPlayback();
  state.cameraAnimationPreviewActive = false;
  state.cameraAnimationPreview = null;
  state.cameraAnimTime = 0;
  if (clip?.cameraId && cameraRecordById(clip.cameraId)) activateCameraRecord(clip.cameraId);
  updateObjectList();
  updateInspector();
  requestRender(1);
});
cameraClipNew?.addEventListener('click', () => {
  const historyBefore = captureHistorySnapshot();
  const clip = createCameraAnimationRecord({ capturePose: true });
  state.cameraAnimations.push(clip);
  state.cameraClipId = clip.id;
  state.cameraAnimTime = 0;
  stopCameraAnimationPlayback();
  clearCameraAnimationPreview();
  pushHistory(historyBefore);
  updateInspector();
  markProjectDirty();
  requestRender(1);
});
cameraClipDelete?.addEventListener('click', () => {
  const clip = selectedCameraAnimationClip();
  if (!clip) return;
  const historyBefore = captureHistorySnapshot();
  stopCameraAnimationPlayback();
  state.cameraAnimations = state.cameraAnimations.filter((entry) => entry.id !== clip.id);
  state.cameraShots = (state.cameraShots || [])
    .map((shot) => (shot.animationId === clip.id ? { ...shot, animationId: null } : shot));
  state.cameraClipId = state.cameraAnimations[0]?.id || null;
  state.cameraAnimTime = 0;
  clearCameraAnimationPreview();
  pushHistory(historyBefore);
  updateInspector();
  markProjectDirty();
  requestRender(1);
});
cameraClipDuration?.addEventListener('change', () => {
  const clip = selectedCameraAnimationClip();
  if (!clip) return;
  const next = Math.max(0.05, Number(cameraClipDuration.value) || 1);
  const historyBefore = captureHistorySnapshot();
  clip.duration = next;
  state.cameraAnimTime = Math.min(state.cameraAnimTime, next);
  if (state.cameraAnimationPreviewActive) updateCameraAnimationPreview({ request: true });
  pushHistory(historyBefore);
  syncCameraAnimationUI();
  markProjectDirty();
  requestRender(1);
});
cameraClipLoop?.addEventListener('change', () => {
  const clip = selectedCameraAnimationClip();
  if (!clip) return;
  const historyBefore = captureHistorySnapshot();
  clip.loop = cameraClipLoop.checked;
  pushHistory(historyBefore);
  markProjectDirty();
});
cameraClipScrub?.addEventListener('input', () => {
  if (state.cameraAnimationPlaying) stopCameraAnimationPlayback();
  setCameraAnimationTime(Number(cameraClipScrub.value) || 0, { preview: true });
});
cameraKeyCapture?.addEventListener('click', () => {
  const clip = selectedCameraAnimationClip();
  if (!clip) return;
  const historyBefore = captureHistorySnapshot();
  captureCameraAnimationPose(clip, state.cameraAnimTime, state.camera);
  if (state.cameraAnimationPreviewActive) updateCameraAnimationPreview({ request: true });
  pushHistory(historyBefore);
  syncCameraAnimationUI();
  markProjectDirty();
  requestRender(1);
});
cameraClipPlay?.addEventListener('click', () => {
  if (state.timelinePreviewPlaying) pauseTimelinePreview();
  setCameraAnimationPlaying(!state.cameraAnimationPlaying);
});
cameraClipStop?.addEventListener('click', () => {
  stopCameraAnimationPlayback();
  clearCameraAnimationPreview({ request: true });
  state.cameraAnimTime = 0;
  syncCameraAnimationUI();
  requestRender(1);
});
fitCropToggle?.addEventListener('click', () => {
  state.camera.cropAspect = state.camera.cropAspect === false;
  syncCameraFitToggles();
  markProjectDirty();
});
fitAimToggle?.addEventListener('click', () => {
  state.camera.aimFit = state.camera.aimFit !== true;
  syncCameraFitToggles();
  markProjectDirty();
});
exportOpenButton.addEventListener('click', openExportPanel);
document.getElementById('export-close').addEventListener('click', closeExportPanel);
document.getElementById('export-cancel').addEventListener('click', closeExportPanel);
exportBackdrop.addEventListener('click', (event) => {
  if (event.target === exportBackdrop) closeExportPanel();
});
exportSource.addEventListener('change', () => {
  syncExportMotionOptions({ sourceChanged: true });
  setDefaultRangeForMotion();
  syncExportSettings({ sourceChanged: true });
});
exportFormat.addEventListener('change', () => syncExportSettings());
exportMotion?.addEventListener('change', () => {
  exportMotionUserSelected = true;
  setDefaultRangeForMotion();
  syncExportSettings();
});
exportRangeStart?.addEventListener('input', () => syncExportSettings());
exportRangeEnd?.addEventListener('input', () => syncExportSettings());
exportFps?.addEventListener('input', () => syncExportSettings());
exportQuality.addEventListener('input', () => syncExportSettings());
exportWidth.addEventListener('input', () => {
  syncExportAspectRatioFromPair('width');
  syncExportSettings();
});
exportHeight.addEventListener('input', () => {
  syncExportAspectRatioFromPair('height');
  syncExportSettings();
});
exportAspectLock?.addEventListener('click', () => {
  exportAspectLocked = !exportAspectLocked;
  if (exportAspectLocked) syncExportAspectRatioFromFields();
  syncExportAspectLockUI();
});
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
  applyRenderMode("rendered");
  updateInspector();
  state.projectDirty = false;
  updateSceneMeta();
  requestRender(1);
  window.__waterDemoReady = true;
}

loadRendererPreferences();
updateRendererStatus();
rendererModeSelect?.addEventListener('change', () => {
  setRendererPreference(rendererModeSelect.value);
});
renderStyleModeSelect?.addEventListener('change', () => {
  const value = renderStyleModeSelect.value;
  state.renderStyleMode = value === 'rendered' || value === 'editor' ? value : 'auto';
  persistPreference(STYLE_PREF_KEY, state.renderStyleMode);
  if (state.renderStyleMode === 'auto') chooseStyleAuto();
  else {
    applyRenderMode(state.renderStyleMode);
    scheduleLiveFps();
  }
  updateRendererStatus();
});

let fpsMeterPreference = true;
try { fpsMeterPreference = localStorage.getItem('setpiece-fps-meter') !== 'off'; } catch {}
setFpsMeterVisible(fpsMeterPreference);
let pickTransparentPreference = true;
try { pickTransparentPreference = localStorage.getItem('setpiece-pick-transparent') !== 'off'; } catch {}
state.pickThroughTransparent = pickTransparentPreference;
if (pickTransparentToggle) pickTransparentToggle.checked = pickTransparentPreference;
pickTransparentToggle?.addEventListener('change', () => {
  state.pickThroughTransparent = pickTransparentToggle.checked;
  try { localStorage.setItem('setpiece-pick-transparent', pickTransparentToggle.checked ? 'on' : 'off'); } catch {}
});
setInterval(updateFpsMeter, 500);
settingsOpenButton?.addEventListener('click', (event) => {
  event.stopPropagation();
  settingsPopover.hidden = !settingsPopover.hidden;
  settingsOpenButton.setAttribute('aria-expanded', String(!settingsPopover.hidden));
});
fpsToggle?.addEventListener('change', () => setFpsMeterVisible(fpsToggle.checked));
continuousRenderToggle?.addEventListener('change', () => setContinuousRendering(continuousRenderToggle.checked));
xrayOutlinesToggle?.addEventListener('change', () => setXrayOutlines(xrayOutlinesToggle.checked));
document.addEventListener('pointerdown', (event) => {
  if (!settingsPopover || settingsPopover.hidden) return;
  if (settingsPopover.contains(event.target) || settingsOpenButton?.contains(event.target)) return;
  settingsPopover.hidden = true;
  settingsOpenButton?.setAttribute('aria-expanded', 'false');
});
worldOpenButton?.addEventListener('click', (event) => {
  event.stopPropagation();
  syncWorldUI();
  worldPopover.hidden = !worldPopover.hidden;
  worldOpenButton.setAttribute('aria-expanded', String(!worldPopover.hidden));
});
document.addEventListener('pointerdown', (event) => {
  if (!worldPopover || worldPopover.hidden) return;
  if (worldPopover.contains(event.target) || worldOpenButton?.contains(event.target)) return;
  worldPopover.hidden = true;
  worldOpenButton?.setAttribute('aria-expanded', 'false');
});
worldHdriFile?.addEventListener('change', async () => {
  const file = worldHdriFile.files?.[0];
  worldHdriFile.value = '';
  if (!file) return;
  try {
    badgeEl.textContent = `loading HDRI ${file.name}`;
    await loadHdriFile(file);
    badgeEl.textContent = `loaded ${file.name}`;
  } catch (error) {
    console.error('HDRI load failed', error);
    badgeEl.textContent = `HDRI failed: ${error.message}`;
  }
});
worldHdriClear?.addEventListener('click', () => clearWorldHdri());
worldHdriLightingIntensity?.addEventListener('change', () => {
  mutateWorldSettings((world) => {
    const value = Number(worldHdriLightingIntensity.value);
    const intensity = Number.isFinite(value) ? Math.max(0, value / 100) : 1;
    world.hdri.lightingIntensity = intensity;
    world.hdri.intensity = intensity;
  });
});
worldHdriBackgroundOpacity?.addEventListener('change', () => {
  mutateWorldSettings((world) => {
    const value = Number(worldHdriBackgroundOpacity.value);
    world.hdri.backgroundOpacity = Number.isFinite(value) ? Math.max(0, value / 100) : 1;
  });
});
worldHdriRotation?.addEventListener('change', () => {
  mutateWorldSettings((world) => {
    world.hdri.rotation = Number(worldHdriRotation.value) || 0;
  });
});
worldHdriBackground?.addEventListener('change', () => {
  mutateWorldSettings((world) => {
    world.hdri.background = worldHdriBackground.checked;
  });
});
worldHdriLighting?.addEventListener('change', () => {
  mutateWorldSettings((world) => {
    world.hdri.lighting = worldHdriLighting.checked;
  });
});
worldLightingEnabled?.addEventListener('change', () => {
  mutateWorldSettings((world) => {
    world.lighting.enabled = worldLightingEnabled.checked;
  });
});
worldExposure?.addEventListener('change', () => {
  mutateWorldSettings((world) => {
    world.lighting.exposure = Math.max(0, Number(worldExposure.value) || 0);
  });
});
worldAmbientColor?.addEventListener('change', () => {
  mutateWorldSettings((world) => {
    world.lighting.ambientColor = worldAmbientColor.value || '#ffffff';
  });
});
worldAmbientIntensity?.addEventListener('change', () => {
  mutateWorldSettings((world) => {
    world.lighting.ambientIntensity = Math.max(0, Number(worldAmbientIntensity.value) || 0);
  });
});
worldEnvironmentIntensity?.addEventListener('change', () => {
  mutateWorldSettings((world) => {
    world.lighting.environmentIntensity = Math.max(0, Number(worldEnvironmentIntensity.value) || 0);
  });
});
worldEmitterStrength?.addEventListener('change', () => {
  mutateWorldSettings((world) => {
    world.lighting.emitterStrength = Math.max(0, Number(worldEmitterStrength.value) || 0);
  });
});
worldLightAdd?.addEventListener('click', () => {
  const kind = worldLightKind?.value || 'directional';
  mutateWorldSettings((world) => {
    world.lighting.lights = Array.isArray(world.lighting.lights) ? world.lighting.lights : [];
    const index = world.lighting.lights.length;
    const light = defaultWorldLight(index);
    const used = new Set(world.lighting.lights.map((entry) => entry.id));
    let seq = index + 1;
    while (used.has(`light${seq}`)) seq += 1;
    light.id = `light${seq}`;
    light.name = `${kind === 'point' ? 'Point' : kind === 'spot' ? 'Spot' : 'Key'} light ${index + 1}`;
    light.kind = kind;
    world.lighting.lights.push(light);
  });
});
syncWorldUI();
syncInputUI();


function updateProjectMenu() {
  refreshProjectModeUI();
  const mode = state.projectMode;
  for (const button of projectMenu?.querySelectorAll('[data-mode-only]') || []) {
    button.hidden = button.dataset.modeOnly !== mode;
  }
  if (projectReconnectButton) {
    projectReconnectButton.hidden = mode !== 'folder' || !(state.projectRecord && !state.project);
  }
  if (projectNewTabButton) {
    projectNewTabButton.hidden = mode !== 'folder'
      || !(window.isSecureContext && window.top !== window);
  }
}

async function runProjectCommand(command) {
  if (command === 'new') newProject();
  else if (command === 'open') await openProject();
  else if (command === 'save') await saveProject();
  else if (command === 'save-as') await saveProject({ saveAs: true });
  else if (command === 'reconnect') await reconnectProject();
  else if (command === 'new-tab') window.open(window.location.href, '_blank', 'noopener');
  else if (command === 'files') await openFilesViewer();
  else if (command === 'export') await exportProjectBundle();
  else if (command === 'export-lili') await exportLiliProject();
  else if (command === 'import') projectImportInput?.click();
}

projectModeEl?.addEventListener('click', (event) => {
  const button = event.target.closest('[data-project-mode]');
  if (!button) return;
  const mode = button.dataset.projectMode;
  if (mode === 'folder' && !supportsFsa()) {
    projectModeLock?.focus();
    return;
  }
  setProjectMode(mode);
});
projectMenuButton?.addEventListener('click', (event) => {
  event.stopPropagation();
  projectMenu.hidden = !projectMenu.hidden;
  projectMenuButton.setAttribute('aria-expanded', String(!projectMenu.hidden));
  if (!projectMenu.hidden) updateProjectMenu();
});
projectMenu?.addEventListener('click', (event) => {
  const button = event.target.closest('button[data-project]');
  if (!button) return;
  projectMenu.hidden = true;
  projectMenuButton.setAttribute('aria-expanded', 'false');
  runProjectCommand(button.dataset.project).catch((error) => console.error(error));
});
document.addEventListener('pointerdown', (event) => {
  if (!projectMenu || projectMenu.hidden) return;
  if (projectMenu.contains(event.target) || projectMenuButton?.contains(event.target)) return;
  projectMenu.hidden = true;
  projectMenuButton?.setAttribute('aria-expanded', 'false');
});
projectImportInput?.addEventListener('change', async () => {
  const file = projectImportInput.files?.[0];
  projectImportInput.value = '';
  if (!file) return;
  try {
    await importProjectFile(file);
  } catch (error) {
    console.error(error);
  }
});

window.addEventListener('beforeunload', (event) => {
  if (!state.projectDirty) return;
  event.preventDefault();
  event.returnValue = '';
});

updateProjectMenu();

function startupSceneRequest() {
  try {
    const params = new URLSearchParams(window.location.search);
    const scene = params.get('scene');
    const demo = params.get('demo');
    const url = scene
      ? new URL(scene, window.location.href).href
      : demo
        ? new URL(`/demos/${encodeURIComponent(demo)}/scene.json`, window.location.href).href
        : null;
    return {
      url,
      play: params.get('play') === '1' || params.get('autoplay') === '1',
      renderer: params.get('renderer'),
    };
  } catch {
    return { url: null, play: false, renderer: null };
  }
}

const startupScene = startupSceneRequest();

resize();
addDocument(DOCUMENTS[0].path, { history: false })
  .then(async () => {
    window.__viewerReady = true;
    window.__sceneReady = true;
    let restored = false;
    let startupSceneFailed = null;
    if (startupScene.url) {
      try {
        await loadSceneFromUrl(startupScene.url);
        // A demo URL should be deterministic and quiet at startup: skip the
        // deferred Auto benchmark (it renders CPU/WebGL2/WebGPU warm-up frames,
        // which made the FPS meter read 2-5 FPS on an otherwise idle scene).
        const demoRenderer = startupScene.renderer === 'cpu' ? 'cpu' : 'webgl2';
        state.rendererMode = demoRenderer;
        state.autoRendererDefault = demoRenderer;
        state.renderStyleMode = 'editor';
        applyRendererEffective(demoRenderer);
        state.projectDirty = false;
        restored = true;
        window.__demoSceneReady = true;
      } catch (error) {
        startupSceneFailed = error;
        window.__demoSceneError = String(error?.message || error);
        console.error('startup scene failed', error);
        badgeEl.textContent = `scene load failed: ${error.message}`;
      }
    }
    if (!startupSceneFailed) {
      try {
        restored = restored || await restoreLastProject();
      } catch (error) {
        console.error('project restore failed', error);
      }
    }
    if (!restored && WATER_DEMO) {
      // The water cube is an opt-in demo (`?water=1`). The default scene is
      // vector-only so startup does not mount Rete or build a 27-node water
      // graph before the user can work.
      requestRender(1);
      await new Promise((resolve) => {
        const run = async () => {
          try {
            await startWaterDemo();
          } catch (error) {
            console.error(error);
            window.__waterDemoError = error.message;
          }
          resolve();
        };
        if ('requestIdleCallback' in window) requestIdleCallback(run, { timeout: 1200 });
        else setTimeout(run, 50);
      });
    } else if (!restored) {
      requestRender(1);
    }
    projectStorageHint();
    window.__waterDemoReady = true;
    // Measure only after the demo scene has settled, or the first benchmark
    // races the water demo's add/fit and records a different camera.
    setTimeout(() => {
      const autoBackend = state.rendererMode === 'auto';
      const autoStyle = state.renderStyleMode === 'auto';
      if (autoBackend) {
        // Apply a usable backend immediately. The last measured Auto winner is
        // a good default, but a cached CPU/WebGPU choice from a different scene
        // must not flatten the water demo or initialize an unsupported device.
        // `unsupportedSceneObjects` is what rejects cubes and faces objects, so
        // the fallback below must consult it too: clearing `initial` only to
        // re-pick WebGPU on the next line sent an extrusion to the legacy
        // compositor until the deferred benchmark finished.
        const unsupportedInitial = unsupportedSceneObjects(state.objects, state.renderMode);
        let initial = state.autoRendererDefault;
        if (initial === 'webgpu' && unsupportedInitial) {
          initial = null;
        }
        if (initial === 'cpu' && hasMaterialObjects() && hasWebGL2()) initial = 'webgl2';
        if (!initial || initial === 'cpu' && !hasWebGL2()) {
          // A vector-only scene is the case the retained WebGPU path was built
          // for: fixed-resolution object textures, one quad per object, and no
          // per-frame CPU raster/blur. Start there when the browser exposes
          // WebGPU and the scene has no WebGPU-unsupported construct; the
          // deferred Auto measurement can still reject it.
          initial = !hasMaterialObjects() && !unsupportedInitial && navigator.gpu
            ? 'webgpu'
            : (hasWebGL2() ? 'webgl2' : 'cpu');
        }
        applyRendererEffective(initial);
      } else {
        applyRendererEffective(state.rendererMode);
      }
      if (autoStyle) {
        applyRenderMode(
          state.autoStyleDefault
          || (hasMaterialObjects() ? 'rendered' : 'editor'),
        );
      } else {
        applyRenderMode(state.renderStyleMode);
      }
      scheduleLiveFps();
      if (state.continuousRender) startContinuousFrameLoop();
      // Measurement is deferred until the page is idle. It is allowed to
      // refine the choice later; it must not block first paint or the water
      // demo's graph/template setup.
      if (autoBackend || autoStyle) scheduleAutoBenchmark();
      if (startupScene.play && !playController.isActive()) {
        playController.start()
          .then(() => { window.__demoPlayReady = true; })
          .catch((error) => {
            window.__demoPlayError = String(error?.message || error);
            console.error('demo play failed', error);
          });
      }
    }, 250);
  })
  .catch((error) => {
    window.__viewerError = error.message;
    window.__viewerReady = true;
    badgeEl.textContent = `load failed: ${error.message}`;
    console.error(error);
  });
