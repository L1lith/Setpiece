// Editor state and logical history snapshots.
//
// History stores logical scene state, not serialized documents: object records
// keep their parsed scenes/textures, so undoing a delete is cheap; matrices,
// camera and authored sections are copied. Keeping the state shape here lets
// the rest of the editor (and the tests) treat it as one contract.
import * as M4 from '../../engine/src/mat4.js';
import {
  defaultCameraDocument,
  normalizeCameraRecord,
  defaultPlaySection,
  defaultScriptsSection,
  defaultVoxelSection,
  defaultWorldSection,
} from '../../engine/src/scene-schema.js';
import { defaultInputSection } from '../../engine/src/input.js';
import { voxelVolumeDigest } from '../../engine/src/voxel-edit.js';
import { minecraftRulesKey } from '../../engine/src/voxel-minecraft.js';

export function createEditorState({ initialProjectMode = () => 'folder', cameraMatrix = null } = {}) {
  const matrix = cameraMatrix || defaultCameraDocument().matrix;
  const initialCamera = normalizeCameraRecord({
    id: 'camera',
    name: 'Camera',
    ...defaultCameraDocument(),
    matrix: matrix.slice(),
  }, 0);
  const state = {
    objects: [],
    groups: [],
    objectSeq: 0,
    groupSeq: 0,
    assetSeq: 0,
    sceneName: 'Untitled',
    pickThroughTransparent: true,
    project: null,
    projectRecord: null,
    projectMode: 'folder',
    projectDirty: false,
    projectBusy: false,
    autosaveTimer: null,
    autosavePending: false,
    editRevision: 0,
    selected: null, // { kind: 'object', id } | { kind: 'camera' } | null
    selectedIds: [], // object ids; state.selected is the last/primary object
    selectedGroups: [], // group ids explicitly selected by outliner group rows
    cameraInSelection: false,
    selectionAnchor: null, // { kind:'camera'|'object'|'group', id?/groupId? } for shift-range
    listRows: [],
    sidebarCollapsed: false,
    mouseMode: 'select',
    inspectorDismissed: false,
    workbenchPanel: null,
    graphEditorMounted: false,
    graphEditor: null,
    renderMode: 'editor',
    rendererMode: 'auto',
    rendererEffective: 'webgl2',
    cpuRenderer: false,
    rendererInfo: null,
    liveFps: null,
    liveFpsPending: false,
    gpuReason: null,
    gpuSupported: null,
    gpuPreparing: null,
    sceneGPU: null,
    renderStyleMode: 'auto',
    styleInfo: null,
    autoBackendBenchmarking: false,
    autoStyleBenchmarking: false,
    materialPreviewRaster: null,
    lastGraphPreview: null,
    materialPreviewScheduled: false,
    materialPreviewTargetId: null,
    materialResolutionTimer: null,
    lastRenderQuality: 1,
    materialGraphActive: false,
    graphTargetId: null,
    graphTargetKind: 'material',
    graphLoading: false,
    // state.camera is an alias/reference to the selected (and active) record in
    // state.cameras. Every existing camera-inspector and viewport path mutates
    // state.camera directly, so the record stays the single source of truth.
    cameras: [initialCamera],
    camera: initialCamera,
    activeCameraId: initialCamera.id,
    cameraSeq: 1,
    cameraAnimations: [],
    attachments: [],
    attachmentSeq: 0,
    cameraShots: [],
    cameraShotSeq: 0,
    cameraShotPreview: null,
    input: defaultInputSection(),
    cameraClipId: null,
    cameraAnimTime: 0,
    cameraAnimationPlaying: false,
    cameraAnimationPreviewActive: false,
    cameraAnimationPreview: null,
    cameraAnimationRaf: 0,
    cameraAnimationLast: 0,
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
    voxelStudioObjectId: null,
    cameraFitInfo: null,
    alignAsGroup: false,
    alignPreserveGroups: false,
    axisMarkers: [],
    // Y is up in this scene, so the horizontal floor is XZ at y=0. The XY plane
    // at z=0 is the artwork backdrop, not the floor; keep both vertical planes
    // off by default. All three remain separate switches for a future View menu.
    gridFloor: true,
    gridBackdrop: false,
    gridSide: false,
    last: null,
    backgroundCache: null,
    lastCamera: null,
    lastRegion: null,
    raf: null,
    dragLoop: null,
    dragQuality: 1,
    dragFrameEma: 0,
    dragLastAt: 0,
    dragDprCap: null,
    waterQuadFallback: false,
    waterSlowFrames: 0,
    autoRendererDefault: null,
    autoStyleDefault: null,
    autoBenchmarkTimer: null,
    pendingQuality: null,
    renderMs: 0,
    lastExtrudeCost: null,
    lastAddCost: null,
    pointer: { x: 0, y: 0 },
    dragging: null,
    orbit: false,
    panning: false,
    moved: 0,
    modal: null,
    syncingInspector: false,
    // Authored v2 sections. Derived runtime state lives in the play controller,
    // never in these fields.
    materials: [],
    colliders: [],
    triggers: [],
    animations: [],
    stateMachines: [],
    rig: [],
    voxel: defaultVoxelSection(),
    scripts: defaultScriptsSection(),
    scriptFiles: new Map(),
    extraFiles: new Map(),
    scriptSourceBaseUrl: null,
    play: defaultPlaySection(),
    world: defaultWorldSection(),
    multiWorldEnabled: false,
    multiWorldWorlds: [],
    multiWorldActiveId: null,
    worldSeq: 0,
    // Derived HDRI runtime records (bytes/environment/background caches) are
    // rebuilt from world.hdri.asset and live outside history snapshots.
    worldHdriAsset: null,
    worldEnvironment: null,
    worldCaches: null,
    lightingFrame: null,
    history: {
      undo: [],
      redo: [],
      limit: 100,
      restoring: false,
    },
  };
  state.projectMode = typeof initialProjectMode === 'function' ? initialProjectMode() : initialProjectMode;
  return state;
}

export function cloneCameraState(state) {
  return {
    ...state.camera,
    matrix: state.camera.matrix.slice(),
    resolution: [...state.camera.resolution],
  };
}

export function cloneCameraStateFrom(camera) {
  return {
    ...camera,
    matrix: camera.matrix.slice(),
    resolution: [...camera.resolution],
    graph: camera.graph ? JSON.parse(JSON.stringify(camera.graph)) : undefined,
  };
}

export function cloneViewState(state) {
  return { ...state.view, target: [...state.view.target] };
}

function cloneSection(value) {
  if (value == null) return value;
  return JSON.parse(JSON.stringify(value));
}

export function captureHistorySnapshot(state, includeView = false) {
  return {
    objects: state.objects.map((object) => ({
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
      light: object.light ? { ...object.light } : undefined,
      faceCamera: { ...(object.faceCamera || { x: false, y: false, z: false, mode: 'active' }) },
    })),
    camera: cloneCameraState(state),
    cameras: (state.cameras?.length ? state.cameras : [state.camera]).map(cloneCameraStateFrom),
    activeCameraId: state.activeCameraId || state.camera?.id || 'camera',
    cameraSeq: state.cameraSeq || state.cameras?.length || 1,
    cameraAnimations: cloneSection(state.cameraAnimations || []),
    attachments: cloneSection(state.attachments || []),
    attachmentSeq: state.attachmentSeq || (state.attachments?.length || 0),
    cameraShots: cloneSection(state.cameraShots || []),
    cameraShotSeq: state.cameraShotSeq || (state.cameraShots?.length || 0),
    input: cloneSection(state.input || defaultInputSection()),
    groups: state.groups.map((group) => ({ ...group })),
    cameraInSelection: state.cameraInSelection,
    selected: state.selected ? { ...state.selected } : null,
    selectedIds: [...state.selectedIds],
    selectedGroups: [...(state.selectedGroups || [])],
    selectedPart: state.selectedPart ? { ...state.selectedPart } : null,
    selectedParts: (state.selectedParts || []).map((entry) => ({ ...entry })),
    objectSeq: state.objectSeq,
    groupSeq: state.groupSeq,
    sceneRadius: state.sceneRadius,
    materials: cloneSection(state.materials || []),
    colliders: cloneSection(state.colliders || []),
    triggers: cloneSection(state.triggers || []),
    animations: cloneSection(state.animations || []),
    stateMachines: cloneSection(state.stateMachines || []),
    rig: cloneSection(state.rig || []),
    voxel: cloneSection(state.voxel || defaultVoxelSection()),
    scripts: cloneSection(state.scripts || defaultScriptsSection()),
    play: cloneSection(state.play || defaultPlaySection()),
    world: cloneSection(state.world || defaultWorldSection()),
    ...(includeView ? { view: cloneViewState(state) } : {}),
  };
}

const clean = (value) => Number(Number(value).toFixed(5));

export function historySnapshotKey(snapshot) {
  return JSON.stringify({
    objects: snapshot.objects.map((object) => {
      const face = object.faceCamera || {};
      return [object.id, object.name, object.kind || 'svg', object.matrix.map(clean),
        Array.isArray(object.size) ? object.size.map(clean) : null,
        Number(object.depth) || 0,
        object.sideColorMode || 'exact',
        object.sideSolidColor || '',
        object.renderPriority || 0, object.opacity ?? 1,
        face.x ? 1 : 0, face.y ? 1 : 0, face.z ? 1 : 0, face.mode || 'active',
        object.visible === false ? 0 : 1, object.disableLighting ? 1 : 0,
        object.groupId || '', object.order ?? 0,
        object.materialId || '', object.level || '',
        object.kind === 'voxel'
          ? `${object.boundaryMode || 'inside'}|${object.boundaryWallsFirst === true ? 1 : 0}|${object.autoGrow === false ? 0 : 1}|${(object.minDimensions || [1, 1, 1]).join(',')}|${(object.boundsAnchors || ['center', 'center', 'center']).join(',')}|${object.infiniteWalls === false ? 0 : 1}|${minecraftRulesKey(object.minecraftRules)}|${object.terrain ? JSON.stringify(object.terrain) : ''}|${object.voxel ? voxelVolumeDigest(object.voxel) : ''}`
          : null,
        object.kind === 'light' ? JSON.stringify(object.light || null) : null,
        object.partTransforms
          ? Object.entries(object.partTransforms)
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([key, matrix]) => [key, matrix.map(clean)])
          : null,
        object.partVisibility && Object.keys(object.partVisibility).length
          ? Object.entries(object.partVisibility).sort(([a], [b]) => a.localeCompare(b))
          : null,
        object.partOpacity && Object.keys(object.partOpacity).length
          ? Object.entries(object.partOpacity)
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([key, value]) => [key, clean(value)])
          : null];
    }),
    groups: (snapshot.groups || []).map((group) => [
      group.id, group.name, group.visible !== false ? 1 : 0,
      group.collapsed ? 1 : 0, group.parentId || '', group.order ?? 0,
    ]),
    camera: {
      matrix: snapshot.camera.matrix.map(clean),
      fov: snapshot.camera.fov,
      warp: snapshot.camera.warp,
      lens: snapshot.camera.lens,
      resolution: snapshot.camera.resolution,
      orthoHeight: snapshot.camera.orthoHeight,
    },
    cameras: (snapshot.cameras || [snapshot.camera]).map((camera) => ({
      id: camera.id || 'camera',
      name: camera.name || 'Camera',
      matrix: camera.matrix.map(clean),
      fov: camera.fov,
      warp: camera.warp,
      lens: camera.lens,
      resolution: camera.resolution,
      orthoHeight: camera.orthoHeight,
      cropAspect: camera.cropAspect !== false,
      aimFit: camera.aimFit === true,
    })),
    activeCameraId: snapshot.activeCameraId || snapshot.camera?.id || 'camera',
    cameraAnimations: snapshot.cameraAnimations || [],
    cameraShots: snapshot.cameraShots || [],
    attachments: snapshot.attachments || [],
    input: snapshot.input || defaultInputSection(),
    cameraShots: snapshot.cameraShots || [],
    materials: snapshot.materials || [],
    colliders: snapshot.colliders || [],
    triggers: snapshot.triggers || [],
    animations: snapshot.animations || [],
    stateMachines: snapshot.stateMachines || [],
    rig: snapshot.rig || [],
    voxel: snapshot.voxel || null,
    scripts: snapshot.scripts || null,
    play: snapshot.play || null,
    world: snapshot.world || null,
  });
}
