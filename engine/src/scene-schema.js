// Versioned scene document schema.
//
// One document is shared by the editor, the runtime, the exported Lili project
// and the inspection tools. It stores only authored data: parsed SVG scenes,
// baked textures, meshes, animation poses and runtime entities are derived and
// rebuilt on load, so they never belong in scene.json. Keeping the migration
// and normalization in engine/ means the game runtime cannot drift from what
// the editor writes.

import * as M4 from './mat4.js';
import { normalizeEasing } from './easing.js';
import {
  defaultInputSection,
  normalizeInputSection,
  defaultCameraTurnConfig,
  normalizeCameraTurnConfig,
} from './input.js';
import { storeVoxelShape } from './voxel-shapes.js';
import { MAX_EDIT_DIMENSION } from './voxel.js';
import { normalizeVoxelPaletteValue, normalizeVoxelBlockTypes, normalizeVoxelPacks } from './voxel-blocks.js';
import { normalizeVoxelMinecraftRules } from './voxel-minecraft.js';
import { normalizeLightObjectLight, LIGHT_OBJECT_DEFAULT_SHADOW_SOFTNESS } from './light-objects.js';
import {
  DEFAULT_SHADOW_QUALITY,
  normalizeShadowQuality,
  normalizeShadowQualityOverride,
} from './shadows.js';
import { normalizeTerrainMetadata } from './voxel-terrain.js';

export const SCENE_FORMAT = 'setpiece.scene';
export const SCENE_VERSION = 2;
export const VOXEL_BOUNDARY_MODES = ['inside', 'outside', 'none'];
export function normalizeVoxelBoundaryMode(value) {
  const mode = String(value || '').trim().toLowerCase();
  return mode === 'outside' || mode === 'none' ? mode : 'inside';
}
export function normalizeVoxelBoundaryWallsFirst(value) {
  return value === true;
}
export function normalizeVoxelAutoGrow(value) {
  return value !== false;
}
export function normalizeVoxelMinDimensions(value) {
  const source = Array.isArray(value) ? value : [];
  return [0, 1, 2].map((axis) => {
    const number = Number(source[axis]);
    return Number.isFinite(number) ? Math.max(1, Math.min(MAX_EDIT_DIMENSION, Math.trunc(number))) : 1;
  });
}
export function normalizeVoxelInfiniteWalls(value) {
  return value !== false;
}
export function normalizeVoxelBoundsAnchors(value) {
  const source = Array.isArray(value)
    ? value
    : (value && typeof value === 'object' ? [value.x, value.y, value.z] : []);
  return [0, 1, 2].map((axis) => {
    const raw = String(source[axis] || '').trim().toLowerCase();
    return raw === 'min' || raw === 'max' ? raw : 'center';
  });
}

// Optional sections every v2 document may carry. Absent sections normalize to
// their defaults, which keeps a plain visual scene small and v1 files readable.
export const OPTIONAL_SECTIONS = [
  'colliders',
  'triggers',
  'rig',
  'animations',
  'stateMachines',
  'materials',
  'voxel',
  'play',
  'world',
  'cameraAnimations',
  'attachments',
  'input',
  'cameraShots',
  'scripts',
];

// inverse(lookAt([-205.1, 125.8, -460.9], [0, 0, 0], [0, 1, 0])) — the editor's
// original default camera, kept bit-identical so existing screenshots/tests do
// not move when the schema gains a migration.
const DEFAULT_CAMERA_MATRIX = [
  0.9136234425836595, 0, -0.4065614408199361, 0,
  0.09837106404451793, 0.9702865575370989, 0.22105910979092303, 0,
  0.39448110084049887, -0.2419586664345917, 0.8864765449896925, 0,
  -205.1, 125.80000000000001, -460.9, 1,
];

export function defaultCameraDocument() {
  return {
    matrix: DEFAULT_CAMERA_MATRIX.slice(),
    lens: 'perspective',
    fov: 48,
    warp: 0.5,
    resolution: [1280, 960],
    orthoHeight: 360,
    cropAspect: true,
    aimFit: false,
  };
}

export function defaultScriptsSection() {
  return { entry: null, apiVersion: 1 };
}

export function normalizeScriptsSection(scripts = {}) {
  const source = scripts && typeof scripts === 'object' ? scripts : {};
  let entry = null;
  if (typeof source.entry === 'string') {
    const raw = source.entry.trim().replace(/\\/g, '/').replace(/^\.\//, '');
    const parts = raw.split('/').filter((part) => part && part !== '.');
    if (raw && parts.length && !raw.startsWith('/') && !/^[a-z][a-z0-9+.-]*:/i.test(raw)
      && !parts.some((part) => part === '..')) {
      entry = parts.join('/');
    }
  }
  return { entry, apiVersion: 1 };
}

export function defaultPlaySection() {
  return {
    startLevel: 'main',
    fixedStep: 1 / 60,
    // Scene units are roughly centimetres (a character is 40-44 units tall),
    // so an Earth-m/s² value of -9.81 made a jump take twenty seconds. These
    // defaults give a ~90-unit jump with a ~0.6 s airtime.
    gravity: [0, -1800, 0],
    seed: 1,
    levels: ['main'],
    playerObjectId: null,
    actors: [],
    cameraTurn: defaultCameraTurnConfig(),
  };
}

export function defaultVoxelSection() {
  return {
    cellSize: 1,
    defaultDepth: 4,
    alphaThreshold: 128,
    objects: {},
    blockTypes: {},
    packs: {},
  };
}


export function defaultWorldLight(index = 0) {
  return {
    id: `light${index + 1}`,
    name: `Light ${index + 1}`,
    enabled: true,
    kind: 'directional',
    color: '#ffffff',
    intensity: 1,
    direction: [0.45, 0.82, 0.36],
    position: [80, 120, 80],
    target: [0, 0, 0],
    range: 500,
    coneAngle: 35,
    penumbra: 0.45,
    shadowSoftness: LIGHT_OBJECT_DEFAULT_SHADOW_SOFTNESS,
    shadowOnly: false,
    opacity: 1,
    shadowQuality: 'inherit',
  };
}

export function defaultWorldSection() {
  return {
    hdri: {
      asset: null,
      name: null,
      // Legacy alias kept in sync with lightingIntensity so older documents
      // and APIs using hdri.intensity keep working.
      intensity: 1,
      lightingIntensity: 1,
      backgroundOpacity: 1,
      rotation: 0,
      background: true,
      lighting: true,
    },
    lighting: {
      // Lighting is opt-in. With it off, Rendered mode composes each source
      // document exactly as authored (unlit) and only exposes material offset/
      // emission-free graph colours; editor mode additionally hides the HDRI.
      enabled: false,
      exposure: 1,
      ambientColor: '#ffffff',
      ambientIntensity: 0.15,
      environmentIntensity: 1,
      emitterStrength: 4,
      shadowQuality: DEFAULT_SHADOW_QUALITY,
      lights: [],
    },
    shaderPack: {
      enabled: false,
      asset: null,
      name: null,
      dimension: 'overworld',
    },
    raytracing: {
      // Hardware ray tracing is not available in WebGL2; this enables the
      // renderer's deterministic voxel ray-tracing pass for shadows, traced
      // reflections and emissive block lighting. Off by default.
      enabled: false,
      reflections: true,
      shadows: true,
    },
    dayNight: {
      // Minecraft tick convention: 0 = 06:00 sunrise, 6000 = noon,
      // 12000 = 18:00 sunset, 18000 = midnight. Cycle length is real seconds
      // per full 24000-tick day when automatic cycling is on.
      time: 6000,
      autoCycle: false,
      frozen: false,
      cycleSeconds: 120,
    },
  };
}

function normalizeWorldSection(world = {}) {
  const base = defaultWorldSection();
  const hdri = world && typeof world.hdri === 'object' ? world.hdri : {};
  const lighting = world && typeof world.lighting === 'object' ? world.lighting : {};
  const lights = Array.isArray(lighting.lights) ? lighting.lights : [];
  const shaderPack = world && typeof world.shaderPack === 'object' ? world.shaderPack : {};
  const raytracing = world && typeof world.raytracing === 'object' ? world.raytracing : {};
  const dayNight = world && typeof world.dayNight === 'object' ? world.dayNight : {};
  const legacyIntensity = Math.max(0, finiteNumber(hdri.intensity, base.hdri.intensity));
  const lightingIntensity = hdri.lightingIntensity == null
    ? legacyIntensity
    : Math.max(0, finiteNumber(hdri.lightingIntensity, legacyIntensity));
  return {
    hdri: {
      asset: typeof hdri.asset === 'string' && hdri.asset ? hdri.asset : null,
      name: typeof hdri.name === 'string' && hdri.name ? hdri.name : null,
      intensity: lightingIntensity,
      lightingIntensity,
      backgroundOpacity: Math.max(0, finiteNumber(hdri.backgroundOpacity, base.hdri.backgroundOpacity)),
      rotation: finiteNumber(hdri.rotation, base.hdri.rotation),
      background: hdri.background !== false,
      lighting: hdri.lighting !== false,
    },
    lighting: {
      enabled: Boolean(lighting.enabled),
      exposure: Math.max(0, finiteNumber(lighting.exposure, base.lighting.exposure)),
      ambientColor: normalizeHexColor(lighting.ambientColor) || base.lighting.ambientColor,
      ambientIntensity: Math.max(0, finiteNumber(lighting.ambientIntensity, base.lighting.ambientIntensity)),
      environmentIntensity: Math.max(0, finiteNumber(lighting.environmentIntensity, base.lighting.environmentIntensity)),
      emitterStrength: Math.max(0, finiteNumber(lighting.emitterStrength, base.lighting.emitterStrength)),
      shadowQuality: normalizeShadowQuality(lighting.shadowQuality, base.lighting.shadowQuality),
      lights: lights
        .filter((light) => light && typeof light === 'object')
        .map((light, index) => ({
          id: String(light.id || `light${index + 1}`),
          name: String(light.name || `Light ${index + 1}`),
          enabled: light.enabled !== false,
          kind: light.kind === 'point' || light.kind === 'spot' ? light.kind : 'directional',
          color: normalizeHexColor(light.color) || '#ffffff',
          intensity: Math.max(0, finiteNumber(light.intensity, 1)),
          direction: vec3(light.direction, base.lighting.lights[0]?.direction || [0.45, 0.82, 0.36]),
          position: vec3(light.position, [80, 120, 80]),
          target: vec3(light.target, [0, 0, 0]),
          range: Math.max(1, finiteNumber(light.range, 500)),
          coneAngle: Math.max(1, Math.min(89, finiteNumber(light.coneAngle, 35))),
          penumbra: Math.max(0, Math.min(1, finiteNumber(light.penumbra, 0.45))),
          shadowSoftness: Math.max(0, Math.min(1, finiteNumber(
            light.shadowSoftness, LIGHT_OBJECT_DEFAULT_SHADOW_SOFTNESS,
          ))),
          shadowOnly: light.shadowOnly === true,
          opacity: Math.max(0, Math.min(1, finiteNumber(light.opacity, 1))),
          shadowQuality: normalizeShadowQualityOverride(light.shadowQuality, 'inherit'),
        })),
    },
    shaderPack: {
      enabled: Boolean(shaderPack.enabled),
      asset: typeof shaderPack.asset === 'string' && shaderPack.asset ? shaderPack.asset : null,
      name: typeof shaderPack.name === 'string' && shaderPack.name ? shaderPack.name : null,
      dimension: shaderPack.dimension === 'nether' || shaderPack.dimension === 'end'
        ? shaderPack.dimension
        : 'overworld',
    },
    raytracing: {
      enabled: Boolean(raytracing.enabled),
      reflections: raytracing.reflections !== false,
      shadows: raytracing.shadows !== false,
    },
    dayNight: {
      time: ((finiteNumber(dayNight.time, base.dayNight.time) % 24000) + 24000) % 24000,
      autoCycle: Boolean(dayNight.autoCycle),
      frozen: Boolean(dayNight.frozen),
      cycleSeconds: Math.max(1, Math.min(86400, finiteNumber(dayNight.cycleSeconds, base.dayNight.cycleSeconds))),
    },
  };
}

export function emptyOptionalSections() {
  return {
    colliders: [],
    triggers: [],
    rig: [],
    animations: [],
    stateMachines: [],
    materials: [],
    voxel: defaultVoxelSection(),
    play: defaultPlaySection(),
    world: defaultWorldSection(),
    cameraAnimations: [],
    attachments: [],
    input: defaultInputSection(),
    cameraShots: [],
    scripts: defaultScriptsSection(),
  };
}

function clone(value) {
  if (value == null) return value;
  return JSON.parse(JSON.stringify(value));
}

function finiteNumber(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function vec3(value, fallback = [0, 0, 0]) {
  if (!Array.isArray(value) || value.length < 3) return fallback.slice();
  return [
    finiteNumber(value[0], fallback[0]),
    finiteNumber(value[1], fallback[1]),
    finiteNumber(value[2], fallback[2]),
  ];
}

function normalizeHexColor(value) {
  const text = String(value || '').trim().toLowerCase();
  return /^#[0-9a-f]{6}$/.test(text) ? text : null;
}

export function defaultCameraRecord(id = 'camera', name = 'Camera') {
  return { id, name, ...defaultCameraDocument() };
}

export function normalizeCameraDocument(camera) {
  const source = camera && typeof camera === 'object' ? camera : {};
  const matrix = Array.isArray(source.matrix) && source.matrix.length === 16
    && source.matrix.every((entry) => Number.isFinite(Number(entry)))
    ? source.matrix.map(Number)
    : DEFAULT_CAMERA_MATRIX.slice();
  const resolution = Array.isArray(source.resolution) && source.resolution.length >= 2
    ? source.resolution.slice(0, 2).map((value) => Math.max(16, Math.round(finiteNumber(value, 16))))
    : [1280, 960];
  const doc = {
    matrix,
    lens: ['orthographic', 'perspective', 'fisheye'].includes(source.lens)
      ? source.lens
      : 'perspective',
    fov: finiteNumber(source.fov, 48),
    warp: source.warp == null ? 0.5 : Math.max(0, Math.min(1, finiteNumber(source.warp, 0.5))),
    resolution,
    orthoHeight: finiteNumber(source.orthoHeight, 360),
    cropAspect: source.cropAspect !== false,
    aimFit: source.aimFit === true,
  };
  if (source.graph && typeof source.graph === 'object' && !Array.isArray(source.graph)) {
    doc.graph = clone(source.graph);
  }
  return doc;
}

export function normalizeCameraRecord(camera, index = 0, fallback = null) {
  const source = camera && typeof camera === 'object' ? camera : {};
  const fallbackRecord = fallback && typeof fallback === 'object' ? fallback : null;
  const baseSource = source.matrix ? source : (fallbackRecord || source);
  const baseId = typeof source.id === 'string' && source.id.trim()
    ? source.id.trim()
    : (fallbackRecord?.id || (index === 0 ? 'camera' : `camera${index + 1}`));
  const defaultName = index === 0 ? 'Camera' : `Camera ${index + 1}`;
  const fallbackName = typeof fallbackRecord?.name === 'string' && fallbackRecord.name.trim()
    ? fallbackRecord.name.trim()
    : defaultName;
  const name = typeof source.name === 'string' && source.name.trim()
    ? source.name.trim()
    : fallbackName;
  const record = {
    id: baseId,
    name,
    ...normalizeCameraDocument(baseSource),
  };
  if (!record.graph && fallbackRecord?.graph) record.graph = clone(fallbackRecord.graph);
  if (!record.graph && source.graph && typeof source.graph === 'object' && !Array.isArray(source.graph)) {
    record.graph = clone(source.graph);
  }
  return record;
}

export function normalizeCameraCollection(doc = {}) {
  const raw = Array.isArray(doc.cameras) ? doc.cameras.filter((entry) => entry && typeof entry === 'object') : [];
  let cameras;
  if (raw.length) {
    const seen = new Set();
    cameras = raw.map((entry, index) => {
      const record = normalizeCameraRecord(entry, index);
      let id = record.id;
      let suffix = 2;
      while (seen.has(id)) {
        id = `${record.id || 'camera'}-${suffix}`;
        suffix += 1;
      }
      seen.add(id);
      record.id = id;
      return record;
    });
  } else {
    cameras = [{ id: 'camera', name: 'Camera', ...normalizeCameraDocument(doc.camera) }];
  }
  const requestedActive = typeof doc.activeCameraId === 'string' && doc.activeCameraId
    ? doc.activeCameraId
    : null;
  const activeCameraId = cameras.some((camera) => camera.id === requestedActive)
    ? requestedActive
    : cameras[0].id;
  const active = cameras.find((camera) => camera.id === activeCameraId) || cameras[0];
  return {
    cameras,
    activeCameraId,
    camera: normalizeCameraDocument(active),
  };
}

export function cameraRecordToDocument(camera) {
  const record = normalizeCameraRecord(camera, 0);
  return { id: record.id, name: record.name, ...normalizeCameraDocument(record) };
}

/** Return the active camera document record, or the legacy singular camera. */
export function activeCameraFromDocument(doc = {}) {
  const cameras = Array.isArray(doc.cameras) ? doc.cameras : [];
  const active = cameras.find((camera) => camera && camera.id === doc.activeCameraId)
    || cameras[0]
    || doc.camera;
  return normalizeCameraRecord(active || defaultCameraDocument(), 0);
}

export function normalizeGroups(groups) {
  const list = (Array.isArray(groups) ? groups : [])
    .filter((group) => group && typeof group.id === 'string' && group.id)
    .map((group) => ({
      id: group.id,
      name: String(group.name || group.id),
      visible: group.visible !== false,
      collapsed: Boolean(group.collapsed),
      parentId: typeof group.parentId === 'string' && group.parentId ? group.parentId : null,
      order: Number.isFinite(Number(group.order)) ? Number(group.order) : null,
    }));
  const known = new Set(list.map((group) => group.id));
  for (const group of list) {
    if (!group.parentId || group.parentId === group.id || !known.has(group.parentId)) {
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
      parent = list.find((entry) => entry.id === parent)?.parentId || null;
    }
  }
  return list;
}

function normalizeFaceCamera(value) {
  return {
    x: Boolean(value?.x),
    y: Boolean(value?.y),
    z: Boolean(value?.z),
    mode: value?.mode === 'camera' ? 'camera' : 'active',
  };
}

export function normalizePartVisibility(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const out = {};
  for (const [key, visible] of Object.entries(value)) {
    if (!key) continue;
    if (visible === false || visible === 0) out[key] = false;
  }
  return out;
}

export function normalizePartOpacity(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const out = {};
  for (const [key, raw] of Object.entries(value)) {
    if (!key) continue;
    const numeric = Number(raw);
    if (!Number.isFinite(numeric)) continue;
    const opacity = Math.max(0, Math.min(1, numeric));
    if (opacity < 0.9995) out[key] = opacity;
  }
  return out;
}

function normalizeObject(entry) {
  const kind = entry.kind || 'svg';
  const out = {
    id: String(entry.id || ''),
    name: String(entry.name || entry.id || kind),
    kind,
    matrix: Array.isArray(entry.matrix) && entry.matrix.length === 16
      ? entry.matrix.map((value) => finiteNumber(value, 0))
      : M4.identity(),
    opacity: entry.opacity == null ? 1 : Math.max(0, Math.min(1, finiteNumber(entry.opacity, 1))),
    renderPriority: Math.trunc(finiteNumber(entry.renderPriority, 0)),
    faceCamera: normalizeFaceCamera(entry.faceCamera),
    visible: entry.visible !== false,
    group: typeof entry.group === 'string' && entry.group ? entry.group : null,
    order: Number.isFinite(Number(entry.order)) ? Number(entry.order) : 0,
  };
  if (entry.disableLighting === true) out.disableLighting = true;
  if (typeof entry.asset === 'string' && entry.asset) out.asset = entry.asset;
  if (kind === 'raster' && Array.isArray(entry.size)) out.size = entry.size.slice(0, 2).map(Number);
  if (kind === 'cube') {
    out.faces = Object.fromEntries(
      Object.entries(entry.faces || {}).map(([side, face]) => [
        side,
        { fill: normalizeHexColor(face?.fill) || '#4e8caa' },
      ]),
    );
    out.size = Array.isArray(entry.size)
      ? entry.size.slice(0, 3).map((value) => finiteNumber(value, 100))
      : [100, 100, 100];
  }
  if (kind === 'extrusion') {
    out.depth = finiteNumber(entry.depth, 1);
    out.size = Array.isArray(entry.size) ? entry.size.slice(0, 2).map(Number) : [100, 100];
    if (Array.isArray(entry.extrusionContours)) {
      out.extrusionContours = entry.extrusionContours
        .filter((contour) => Array.isArray(contour) && contour.length >= 3)
        .map((contour) => contour.map(([x, y]) => [finiteNumber(x, 0), finiteNumber(y, 0)]));
    }
    if (Array.isArray(entry.extrusionSideColors)) {
      out.extrusionSideColors = entry.extrusionSideColors.map((colors) => (
        Array.isArray(colors)
          ? [String(colors[0] || '#4e8caa'), String(colors[1] ?? colors[0] ?? '#4e8caa')]
          : [String(colors), String(colors)]
      ));
    }
    out.sideColorMode = ['smooth', 'solid', 'exact'].includes(entry.sideColorMode)
      ? entry.sideColorMode
      : 'exact';
    out.sideSolidColor = normalizeHexColor(entry.sideSolidColor);
  }
  if (kind === 'shape') {
    out.plane = {
      size: Array.isArray(entry.plane?.size)
        ? entry.plane.size.slice(0, 2).map(Number)
        : Array.isArray(entry.size) ? entry.size.slice(0, 2).map(Number) : [100, 100],
      fill: normalizeHexColor(entry.plane?.fill) || '#7894b8',
    };
  }
  if (kind === 'light') {
    out.light = normalizeLightObjectLight(entry.light || entry);
    if (typeof entry.lightAutoName === 'boolean') out.lightAutoName = entry.lightAutoName;
  }
  if (kind === 'voxel') {
    if (entry.voxel && typeof entry.voxel === 'object') out.voxel = normalizeVoxelVolume(entry.voxel);
    if (Array.isArray(entry.size)) out.size = entry.size.slice(0, 3).map(Number);
    if (typeof entry.asset === 'string') out.asset = entry.asset;
    out.boundaryMode = normalizeVoxelBoundaryMode(entry.boundaryMode);
    out.boundaryWallsFirst = normalizeVoxelBoundaryWallsFirst(entry.boundaryWallsFirst);
    out.autoGrow = normalizeVoxelAutoGrow(entry.autoGrow);
    out.minDimensions = normalizeVoxelMinDimensions(entry.minDimensions);
    out.boundsAnchors = normalizeVoxelBoundsAnchors(entry.boundsAnchors);
    out.infiniteWalls = normalizeVoxelInfiniteWalls(entry.infiniteWalls);
    out.minecraftRules = normalizeVoxelMinecraftRules(entry.minecraftRules);
    const terrain = normalizeTerrainMetadata(entry.terrain);
    if (terrain) out.terrain = terrain;
  }
  // Authored extras that belong to the object rather than a section: material
  // binding, level membership, and the material graph (kept for compatibility
  // with the existing editor node graph).
  if (entry.partTransforms && typeof entry.partTransforms === 'object'
    && !Array.isArray(entry.partTransforms)) {
    const transforms = {};
    for (const [key, matrix] of Object.entries(entry.partTransforms)) {
      if (!key || !Array.isArray(matrix) || matrix.length < 6) continue;
      const values = matrix.slice(0, 6).map((value) => finiteNumber(value, NaN));
      if (values.every((value) => Number.isFinite(value))) transforms[key] = values;
    }
    if (Object.keys(transforms).length) out.partTransforms = transforms;
  }
  const partVisibility = normalizePartVisibility(entry.partVisibility);
  if (Object.keys(partVisibility).length) out.partVisibility = partVisibility;
  const partOpacity = normalizePartOpacity(entry.partOpacity);
  if (Object.keys(partOpacity).length) out.partOpacity = partOpacity;
  if (typeof entry.materialId === 'string' && entry.materialId) out.materialId = entry.materialId;
  if (typeof entry.level === 'string' && entry.level) out.level = entry.level;
  if (entry.material && typeof entry.material === 'object') out.material = clone(entry.material);
  return out;
}

export function normalizeVoxelVolume(volume) {
  const source = volume && typeof volume === 'object' ? volume : {};
  const dimensions = Array.isArray(source.dimensions)
    ? source.dimensions.slice(0, 3).map((value) => Math.max(0, Math.trunc(finiteNumber(value, 0))))
    : [0, 0, 0];
  const palette = (Array.isArray(source.palette) ? source.palette : [])
    .map((value) => normalizeVoxelPaletteValue(value, '#000000'));
  // Sparse cells: [x, y, z, paletteIndex] or {x,y,z,c}. Sorted so a save/load
  // round trip is stable and collision/query order is deterministic.
  const rawCells = Array.isArray(source.cells) ? source.cells : [];
  const cells = rawCells
    .map((cell) => {
      const source = Array.isArray(cell)
        ? { x: cell[0], y: cell[1], z: cell[2], c: cell[3], s: cell[4] }
        : cell;
      const out = {
        x: Math.trunc(finiteNumber(source?.x, 0)),
        y: Math.trunc(finiteNumber(source?.y, 0)),
        z: Math.trunc(finiteNumber(source?.z, 0)),
        c: Math.max(0, Math.trunc(finiteNumber(source?.c, 0))),
      };
      const shape = storeVoxelShape(source?.s);
      if (shape) out.s = shape;
      const rawFlow = Number(source?.f ?? (Array.isArray(cell) ? cell[5] : undefined));
      if (Number.isFinite(rawFlow) && rawFlow > 0) out.f = Math.max(1, Math.min(7, Math.trunc(rawFlow)));
      return out;
    })
    .filter((cell) => cell.x >= 0 && cell.y >= 0 && cell.z >= 0
      && cell.x < dimensions[0] && cell.y < dimensions[1] && cell.z < dimensions[2])
    .filter((cell) => cell.c < palette.length)
    .sort((a, b) => (a.z - b.z) || (a.y - b.y) || (a.x - b.x));
  const out = {
    dimensions,
    palette,
    cells,
    cellSize: finiteNumber(source.cellSize, 1),
  };
  if (source.faces && typeof source.faces === 'object') out.faces = clone(source.faces);
  return out;
}

function normalizeCollider(entry, index) {
  const shape = ['box', 'capsule', 'plane', 'voxel-grid'].includes(entry?.shape)
    ? entry.shape
    : 'box';
  const collider = {
    id: String(entry?.id || `collider${index + 1}`),
    name: String(entry?.name || entry?.id || `Collider ${index + 1}`),
    shape,
    position: vec3(entry?.position),
    rotation: vec3(entry?.rotation),
    size: Array.isArray(entry?.size) && entry.size.length >= 3
      ? vec3(entry.size, [1, 1, 1])
      : [1, 1, 1],
    radius: finiteNumber(entry?.radius, 0.5),
    height: finiteNumber(entry?.height, 1),
    normal: vec3(entry?.normal, [0, 1, 0]),
    static: entry?.static !== false,
    kinematic: entry?.kinematic === true,
    gravity: entry?.gravity === true,
    layer: Math.trunc(finiteNumber(entry?.layer, 1)),
    mask: Math.trunc(finiteNumber(entry?.mask, 0xffffffff)),
    tag: typeof entry?.tag === 'string' ? entry.tag : '',
    level: typeof entry?.level === 'string' && entry.level ? entry.level : null,
  };
  if (typeof entry?.objectId === 'string' && entry.objectId) collider.objectId = entry.objectId;
  if (typeof entry?.voxelObjectId === 'string' && entry.voxelObjectId) {
    collider.voxelObjectId = entry.voxelObjectId;
  }
  return collider;
}

function normalizeTrigger(entry, index) {
  const trigger = {
    id: String(entry?.id || `trigger${index + 1}`),
    name: String(entry?.name || entry?.id || `Trigger ${index + 1}`),
    shape: ['box', 'capsule', 'plane', 'voxel-grid'].includes(entry?.shape)
      ? entry.shape
      : 'box',
    position: vec3(entry?.position),
    rotation: vec3(entry?.rotation),
    size: Array.isArray(entry?.size) && entry.size.length >= 3
      ? vec3(entry.size, [1, 1, 1])
      : [1, 1, 1],
    radius: finiteNumber(entry?.radius, 0.5),
    height: finiteNumber(entry?.height, 1),
    normal: vec3(entry?.normal, [0, 1, 0]),
    once: entry?.once === true,
    tag: typeof entry?.tag === 'string' ? entry.tag : '',
    level: typeof entry?.level === 'string' && entry.level ? entry.level : null,
    actions: (Array.isArray(entry?.actions) ? entry.actions : [])
      .filter((action) => action && typeof action === 'object')
      .map((action) => clone(action)),
  };
  if (typeof entry?.objectId === 'string' && entry.objectId) trigger.objectId = entry.objectId;
  if (typeof entry?.voxelObjectId === 'string' && entry.voxelObjectId) {
    trigger.voxelObjectId = entry.voxelObjectId;
  }
  return trigger;
}

function normalizeMaterial(entry, index) {
  const material = {
    id: String(entry?.id || `material${index + 1}`),
    name: String(entry?.name || entry?.id || `Material ${index + 1}`),
    kind: ['triplanar', 'checker', 'grid'].includes(entry?.kind) ? entry.kind : 'triplanar',
    preset: String(entry?.preset || entry?.kind || 'checker'),
    tileSize: Math.max(1e-4, finiteNumber(entry?.tileSize, 100)),
    rotation: finiteNumber(entry?.rotation, 0),
    offset: vec3(entry?.offset),
    colorA: normalizeHexColor(entry?.colorA) || '#5b8cff',
    colorB: normalizeHexColor(entry?.colorB) || '#1b2430',
    colorC: normalizeHexColor(entry?.colorC) || '#d9e6ff',
    accent: normalizeHexColor(entry?.accent) || '#ffb347',
  };
  if (typeof entry?.tileImage === 'string' && entry.tileImage) material.tileImage = entry.tileImage;
  return material;
}

function normalizeTimelineAction(value, fallbackType = 'emit') {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const action = clone(value);
    action.type = String(action.type || fallbackType);
    return action;
  }
  return { type: fallbackType };
}

export function normalizeTimelineEvent(entry, index = 0, clipDuration = 1) {
  if (!entry || typeof entry !== 'object') return null;
  const action = normalizeTimelineAction(entry.action || (entry.type ? entry : null));
  if (action.type === 'emit' && !action.event && typeof entry.event === 'string') {
    action.event = entry.event;
  }
  const maxTime = Math.max(0, finiteNumber(clipDuration, 1));
  const time = Math.max(0, Math.min(maxTime, finiteNumber(entry.time, 0)));
  const duration = Math.max(0, Math.min(maxTime - time, finiteNumber(entry.duration, 0)));
  return {
    id: String(entry.id || `event${index + 1}`),
    name: String(entry.name || entry.id || `Event ${index + 1}`),
    time,
    duration,
    action,
    ...(entry.endAction && typeof entry.endAction === 'object'
      ? { endAction: normalizeTimelineAction(entry.endAction) }
      : {}),
  };
}

function normalizeAnimation(entry, index) {
  const clip = {
    id: String(entry?.id || `animation${index + 1}`),
    name: String(entry?.name || entry?.id || `Animation ${index + 1}`),
    duration: Math.max(1e-4, finiteNumber(entry?.duration, 1)),
    loop: entry?.loop !== false,
    tracks: [],
  };
  for (const track of Array.isArray(entry?.tracks) ? entry.tracks : []) {
    if (!track || typeof track !== 'object') continue;
    const property = String(track.property || 'position');
    clip.tracks.push({
      target: String(track.target || track.objectId || ''),
      part: track.part == null ? null : String(track.part),
      property,
      keys: (Array.isArray(track.keys) ? track.keys : [])
        .filter((key) => key && Number.isFinite(Number(key.time)))
        .map((key) => ({
          time: Math.max(0, Number(key.time)),
          value: clone(key.value),
          easing: normalizeEasing(key.easing),
        }))
        .sort((a, b) => a.time - b.time),
      ...(Array.isArray(track.pivot) && track.pivot.length >= 2
        && Number.isFinite(Number(track.pivot[0])) && Number.isFinite(Number(track.pivot[1]))
        ? { pivot: [Number(track.pivot[0]), Number(track.pivot[1])] }
        : {}),
    });
  }
  clip.events = (Array.isArray(entry?.events) ? entry.events : [])
    .map((event, eventIndex) => normalizeTimelineEvent(event, eventIndex, clip.duration))
    .filter(Boolean)
    .sort((a, b) => a.time - b.time);
  return clip;
}

function normalizeStateMachine(entry, index) {
  const defaultBlend = Math.max(0, finiteNumber(entry?.defaultBlend ?? entry?.blend, 0.2));
  const defaultBlendEasing = normalizeEasing(entry?.defaultBlendEasing ?? entry?.blendEasing ?? 'linear');
  const machine = {
    id: String(entry?.id || `stateMachine${index + 1}`),
    name: String(entry?.name || entry?.id || `State Machine ${index + 1}`),
    objectId: String(entry?.objectId || ''),
    defaultState: String(entry?.defaultState || ''),
    defaultBlend,
    defaultBlendEasing,
    parameters: (Array.isArray(entry?.parameters) ? entry.parameters : [])
      .filter((parameter) => parameter && typeof parameter.name === 'string')
      .map((parameter) => ({
        name: parameter.name,
        type: ['bool', 'number', 'trigger'].includes(parameter.type) ? parameter.type : 'bool',
        default: parameter.type === 'number'
          ? finiteNumber(parameter.default, 0)
          : parameter.type === 'trigger' ? false : Boolean(parameter.default),
      })),
    states: (Array.isArray(entry?.states) ? entry.states : [])
      .filter((state) => state && typeof state.name === 'string')
      .map((state) => ({
        name: state.name,
        clip: state.clip == null ? null : String(state.clip),
        speed: finiteNumber(state.speed, 1),
        loop: state.loop !== false,
      })),
    transitions: (Array.isArray(entry?.transitions) ? entry.transitions : [])
      .filter((transition) => transition && transition.from && transition.to)
      .map((transition) => ({
        from: String(transition.from),
        to: String(transition.to),
        conditions: (Array.isArray(transition.conditions) ? transition.conditions : [])
          .filter((condition) => condition && typeof condition.parameter === 'string')
          .map((condition) => ({
            parameter: condition.parameter,
            op: ['==', '!=', '>', '>=', '<', '<=', 'trigger'].includes(condition.op)
              ? condition.op
              : '==',
            value: clone(condition.value ?? true),
          })),
        blend: transition.blend == null
          ? defaultBlend
          : Math.max(0, finiteNumber(transition.blend, 0)),
        easing: normalizeEasing(transition.easing ?? defaultBlendEasing),
      })),
  };
  return machine;
}

const CAMERA_ANIMATION_PROPERTIES = new Set([
  'position', 'rotation', 'target', 'fov', 'warp', 'orthoHeight',
]);

function normalizeCameraAnimationValue(property, value) {
  if (property === 'position' || property === 'rotation' || property === 'target') {
    if (!Array.isArray(value) || value.length < 3) return null;
    return [0, 1, 2].map((index) => finiteNumber(value[index], 0));
  }
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : null;
}

function normalizeCameraAnimation(entry, index, cameraIds, fallbackCameraId) {
  const clip = {
    id: String(entry?.id || `cameraAnimation${index + 1}`),
    name: String(entry?.name || entry?.id || `Camera Animation ${index + 1}`),
    cameraId: cameraIds.has(entry?.cameraId) ? entry.cameraId : fallbackCameraId,
    duration: Math.max(1e-4, finiteNumber(entry?.duration, 1)),
    loop: entry?.loop !== false,
    tracks: [],
  };
  for (const track of Array.isArray(entry?.tracks) ? entry.tracks : []) {
    if (!track || typeof track !== 'object') continue;
    const property = String(track.property || '');
    if (!CAMERA_ANIMATION_PROPERTIES.has(property)) continue;
    const keys = (Array.isArray(track.keys) ? track.keys : [])
      .filter((key) => key && Number.isFinite(Number(key.time)))
      .map((key) => {
        const value = normalizeCameraAnimationValue(property, key.value);
        if (value == null) return null;
        return {
          time: Math.max(0, Number(key.time)),
          value,
          easing: normalizeEasing(key.easing),
        };
      })
      .filter(Boolean)
      .sort((a, b) => a.time - b.time);
    if (keys.length) clip.tracks.push({ property, keys });
  }
  clip.events = (Array.isArray(entry?.events) ? entry.events : [])
    .map((event, eventIndex) => normalizeTimelineEvent(event, eventIndex, clip.duration))
    .filter(Boolean)
    .sort((a, b) => a.time - b.time);
  return clip;
}

function normalizeAttachmentTarget(value, fallbackKind = 'object') {
  if (typeof value === 'string' && value) {
    return { kind: fallbackKind === 'camera' ? 'camera' : 'object', id: value, anchor: 'root' };
  }
  if (!value || typeof value !== 'object') return null;
  const kind = value.kind === 'camera' ? 'camera' : 'object';
  const id = String(value.id || value.objectId || value.cameraId || '');
  if (!id) return null;
  return {
    kind,
    id,
    anchor: typeof value.anchor === 'string' && value.anchor ? value.anchor : 'root',
  };
}

export function normalizeAttachment(entry, index = 0) {
  if (!entry || typeof entry !== 'object') return null;
  const child = normalizeAttachmentTarget(entry.child || entry.target);
  const parent = normalizeAttachmentTarget(entry.parent, 'object');
  if (!child || !parent) return null;
  const local = entry.local && typeof entry.local === 'object' ? entry.local : {};
  const follow = entry.follow && typeof entry.follow === 'object' ? entry.follow : {};
  const rawLook = follow.lookAt;
  let lookAt = null;
  if (Array.isArray(rawLook)) {
    lookAt = { localPoint: vec3(rawLook) };
  } else if (rawLook && typeof rawLook === 'object') {
    lookAt = { localPoint: vec3(rawLook.localPoint ?? rawLook.point ?? rawLook) };
  }
  return {
    id: String(entry.id || `attachment${index + 1}`),
    name: String(entry.name || entry.id || `Attachment ${index + 1}`),
    enabled: entry.enabled !== false,
    child,
    parent,
    local: {
      position: vec3(local.position ?? entry.position),
      rotation: vec3(local.rotation ?? entry.rotation),
      scale: vec3(local.scale, [1, 1, 1]),
    },
    follow: {
      positionLag: Math.max(0, finiteNumber(follow.positionLag ?? follow.position?.lag, 0)),
      rotationLag: Math.max(0, finiteNumber(follow.rotationLag ?? follow.rotation?.lag, 0)),
      rotationMode: follow.rotationMode === 'locked' ? 'locked' : 'parent',
      lookAt,
    },
  };
}

export function normalizeCameraShot(entry, index = 0, cameraIds = new Set(), clipIds = new Set(), fallbackCameraId = 'camera') {
  if (!entry || typeof entry !== 'object') return null;
  const cameraId = cameraIds.has(entry.cameraId) ? entry.cameraId : fallbackCameraId;
  const animationId = typeof entry.animationId === 'string' && clipIds.has(entry.animationId)
    ? entry.animationId
    : null;
  const enter = entry.enter && typeof entry.enter === 'object' ? entry.enter : {};
  const exit = entry.exit && typeof entry.exit === 'object' ? entry.exit : {};
  const play = entry.play && typeof entry.play === 'object' ? entry.play : {};
  const playDuration = play.duration == null ? null : finiteNumber(play.duration, null);
  return {
    id: String(entry.id || `cameraShot${index + 1}`),
    name: String(entry.name || entry.id || `Camera Shot ${index + 1}`),
    cameraId,
    animationId,
    enter: {
      duration: Math.max(0, finiteNumber(enter.duration, 0.5)),
      easing: normalizeEasing(enter.easing ?? 'easeInOut'),
    },
    exit: {
      duration: Math.max(0, finiteNumber(exit.duration, 0.5)),
      easing: normalizeEasing(exit.easing ?? 'easeInOut'),
    },
    play: {
      start: Math.max(0, finiteNumber(play.start, 0)),
      speed: Math.abs(finiteNumber(play.speed, 1)) > 1e-6 ? finiteNumber(play.speed, 1) : 1,
      loop: play.loop === true,
      duration: Number.isFinite(Number(playDuration)) && Number(playDuration) > 0
        ? Number(playDuration)
        : null,
    },
    returnTo: typeof entry.returnTo === 'string' && cameraIds.has(entry.returnTo) ? entry.returnTo : null,
    lockInput: entry.lockInput === true,
  };
}

export function normalizeOptionalSections(doc = {}) {
  const voxel = doc.voxel && typeof doc.voxel === 'object' ? doc.voxel : {};
  const play = doc.play && typeof doc.play === 'object' ? doc.play : {};
  const cameraIds = new Set((Array.isArray(doc.cameras) ? doc.cameras : [])
    .map((camera) => camera?.id)
    .filter((id) => typeof id === 'string' && id));
  if (typeof doc.activeCameraId === 'string' && doc.activeCameraId) cameraIds.add(doc.activeCameraId);
  if (!cameraIds.size) cameraIds.add('camera');
  const fallbackCameraId = (typeof doc.activeCameraId === 'string' && cameraIds.has(doc.activeCameraId))
    ? doc.activeCameraId
    : [...cameraIds][0];
  const cameraAnimations = (Array.isArray(doc.cameraAnimations) ? doc.cameraAnimations : [])
    .filter((entry) => entry && typeof entry === 'object')
    .map((entry, index) => normalizeCameraAnimation(entry, index, cameraIds, fallbackCameraId));
  const cameraClipIds = new Set(cameraAnimations.map((clip) => clip.id));
  const cameraShots = (Array.isArray(doc.cameraShots) ? doc.cameraShots : [])
    .map((entry, index) => normalizeCameraShot(entry, index, cameraIds, cameraClipIds, fallbackCameraId))
    .filter(Boolean);
  return {
    colliders: (Array.isArray(doc.colliders) ? doc.colliders : [])
      .filter((entry) => entry && typeof entry === 'object')
      .map(normalizeCollider),
    triggers: (Array.isArray(doc.triggers) ? doc.triggers : [])
      .filter((entry) => entry && typeof entry === 'object')
      .map(normalizeTrigger),
    rig: (Array.isArray(doc.rig) ? doc.rig : [])
      .filter((entry) => entry && typeof entry === 'object')
      .map((entry, index) => ({
        id: String(entry.id || `rig${index + 1}`),
        objectId: String(entry.objectId || ''),
        parts: (Array.isArray(entry.parts) ? entry.parts : []).map((part) => clone(part)),
      })),
    animations: (Array.isArray(doc.animations) ? doc.animations : []).map(normalizeAnimation),
    stateMachines: (Array.isArray(doc.stateMachines) ? doc.stateMachines : [])
      .map(normalizeStateMachine),
    materials: (Array.isArray(doc.materials) ? doc.materials : []).map(normalizeMaterial),
    voxel: {
      ...defaultVoxelSection(),
      cellSize: Math.max(1e-4, finiteNumber(voxel.cellSize, 1)),
      defaultDepth: Math.max(1, Math.trunc(finiteNumber(voxel.defaultDepth, 4))),
      alphaThreshold: Math.max(1, Math.min(255, Math.trunc(finiteNumber(voxel.alphaThreshold, 128)))),
      objects: voxel.objects && typeof voxel.objects === 'object'
        ? Object.fromEntries(Object.entries(voxel.objects).map(([id, volume]) => [
          id,
          normalizeVoxelVolume(volume),
        ]))
        : {},
      blockTypes: normalizeVoxelBlockTypes(voxel.blockTypes),
      packs: normalizeVoxelPacks(voxel.packs),
    },
    world: normalizeWorldSection(doc.world),
    cameraAnimations,
    attachments: (Array.isArray(doc.attachments) ? doc.attachments : [])
      .map((entry, index) => normalizeAttachment(entry, index))
      .filter(Boolean),
    input: normalizeInputSection(doc.input),
    cameraShots,
    scripts: normalizeScriptsSection(doc.scripts),
    play: {
      ...defaultPlaySection(),
      startLevel: typeof play.startLevel === 'string' && play.startLevel ? play.startLevel : 'main',
      fixedStep: Math.max(1 / 240, finiteNumber(play.fixedStep, 1 / 60)),
      gravity: vec3(play.gravity, [0, -9.81, 0]),
      seed: Math.trunc(finiteNumber(play.seed, 1)),
      levels: (Array.isArray(play.levels) && play.levels.length
        ? play.levels.map(String)
        : ['main']),
      playerObjectId: typeof play.playerObjectId === 'string' && play.playerObjectId
        ? play.playerObjectId
        : null,
      actors: (Array.isArray(play.actors) ? play.actors : [])
        .filter((actor) => actor && typeof actor === 'object')
        .map((actor, index) => ({
          id: String(actor.id || `actor${index + 1}`),
          name: String(actor.name || actor.id || `Actor ${index + 1}`),
          objectId: actor.objectId == null ? null : String(actor.objectId),
          controller: actor.controller === 'character' ? 'character' : 'static',
          spawn: vec3(actor.spawn),
          width: finiteNumber(actor.width, 20),
          height: finiteNumber(actor.height, 40),
          depth: finiteNumber(actor.depth, 20),
          speed: finiteNumber(actor.speed, 120),
          jumpSpeed: finiteNumber(actor.jumpSpeed, 560),
          level: typeof actor.level === 'string' && actor.level ? actor.level : null,
        })),
      cameraTurn: normalizeCameraTurnConfig(play.cameraTurn),
    },
  };
}

const WORLD_PAYLOAD_SECTIONS = [
  'colliders', 'triggers', 'rig', 'animations', 'stateMachines', 'voxel',
  'world', 'cameraAnimations', 'attachments', 'cameraShots',
];

export function defaultWorldsSection() {
  return { enabled: false, activeWorldId: null, worlds: [] };
}

function normalizeWorldPayload(entry, index = 0) {
  const raw = entry && typeof entry === 'object' ? entry : {};
  const id = String(raw.id || `world${index + 1}`);
  const name = String(raw.name || `World ${index + 1}`).trim() || `World ${index + 1}`;
  const sourceDoc = {
    format: SCENE_FORMAT,
    version: SCENE_VERSION,
    name,
    objects: raw.objects,
    groups: raw.groups,
    cameras: raw.cameras,
    activeCameraId: raw.activeCameraId,
    camera: raw.camera,
    editor: raw.editor,
  };
  for (const key of WORLD_PAYLOAD_SECTIONS) {
    if (raw[key] !== undefined) sourceDoc[key] = clone(raw[key]);
  }
  const normalized = migrateSceneDocument(sourceDoc);
  const payload = {
    id,
    name,
    objects: normalized.objects,
    groups: normalized.groups,
    cameras: normalized.cameras,
    activeCameraId: normalized.activeCameraId,
    camera: normalized.camera,
    editor: normalized.editor && typeof normalized.editor === 'object' ? normalized.editor : {},
  };
  for (const key of WORLD_PAYLOAD_SECTIONS) payload[key] = normalized[key];
  return payload;
}

export function normalizeWorldsSection(doc = {}) {
  const source = doc && doc.worlds && typeof doc.worlds === 'object' ? doc.worlds : null;
  if (!source) return defaultWorldsSection();
  const raw = Array.isArray(source.worlds) ? source.worlds.filter((entry) => entry && typeof entry === 'object') : [];
  const worlds = [];
  const seen = new Set();
  raw.forEach((entry, index) => {
    const world = normalizeWorldPayload(entry, index);
    let id = world.id;
    let suffix = 2;
    while (seen.has(id)) {
      id = `${world.id}-${suffix}`;
      suffix += 1;
    }
    seen.add(id);
    world.id = id;
    worlds.push(world);
  });
  const requested = typeof source.activeWorldId === 'string' && source.activeWorldId
    ? source.activeWorldId
    : null;
  const activeWorldId = worlds.some((world) => world.id === requested)
    ? requested
    : (worlds[0]?.id || null);
  return {
    enabled: source.enabled === true,
    activeWorldId,
    worlds,
  };
}

/**
 * Bring any older document up to the current schema version.
 * v1 had only the core scene fields; v2 adds the optional play/collision,
 * animation, state-machine, material and voxel sections. Absent sections are
 * filled with defaults, so a v1 file loads without being rewritten.
 */
export function migrateSceneDocument(input) {
  if (!input || typeof input !== 'object') throw new Error('scene document must be an object');
  if (input.format !== SCENE_FORMAT) throw new Error('not a Setpiece scene');
  const version = Number(input.version || 1);
  if (version > SCENE_VERSION) {
    throw new Error(`scene version ${version} is newer than this build supports (${SCENE_VERSION})`);
  }
  const doc = clone(input);
  doc.format = SCENE_FORMAT;
  doc.version = SCENE_VERSION;
  doc.name = String(doc.name || 'Untitled').trim() || 'Untitled';
  doc.assets = doc.assets && typeof doc.assets === 'object' ? doc.assets : {};
  doc.groups = normalizeGroups(doc.groups);
  const normalizedCameras = normalizeCameraCollection(doc);
  doc.cameras = normalizedCameras.cameras;
  doc.activeCameraId = normalizedCameras.activeCameraId;
  doc.camera = normalizedCameras.camera;
  doc.objects = (Array.isArray(doc.objects) ? doc.objects : [])
    .filter((entry) => entry && typeof entry === 'object')
    .map((entry) => normalizeObject(entry));
  if (!doc.editor || typeof doc.editor !== 'object') doc.editor = {};
  // v1 never had these sections; normalizeOptionalSections fills defaults.
  // Voxel payloads stored in the legacy top-level map move onto their object
  // records so an object document stays self-contained.
  const sections = normalizeOptionalSections(doc);
  if (doc.voxel && typeof doc.voxel === 'object' && doc.voxel.objects) {
    for (const object of doc.objects) {
      if (object.kind === 'voxel' && !object.voxel && sections.voxel.objects[object.id]) {
        object.voxel = clone(sections.voxel.objects[object.id]);
      }
    }
    delete sections.voxel.objects;
  }
  for (const key of OPTIONAL_SECTIONS) {
    doc[key] = sections[key];
  }
  const worlds = normalizeWorldsSection(doc);
  if (worlds.enabled || worlds.worlds.length) doc.worlds = worlds;
  else delete doc.worlds;
  return doc;
}

/** Build a fresh v2 document from authored fields (used by serializers/tests). */
export function createSceneDocument(fields = {}) {
  const base = {
    format: SCENE_FORMAT,
    version: SCENE_VERSION,
    name: String(fields.name || 'Untitled'),
    assets: fields.assets || {},
    groups: fields.groups || [],
    camera: fields.camera || defaultCameraDocument(),
    cameras: Array.isArray(fields.cameras) ? fields.cameras : [],
    activeCameraId: fields.activeCameraId || null,
    objects: fields.objects || [],
    editor: fields.editor || {},
    ...(fields.worlds !== undefined ? { worlds: fields.worlds } : {}),
    ...emptyOptionalSections(),
  };
  for (const key of OPTIONAL_SECTIONS) {
    if (fields[key] !== undefined) base[key] = fields[key];
  }
  return migrateSceneDocument(base);
}

// --- editor <-> document helpers -------------------------------------------

export function cameraToDocument(camera) {
  return normalizeCameraDocument(camera);
}

export function cameraFromDocument(camera, fallback = null) {
  const base = normalizeCameraDocument(camera || fallback || defaultCameraDocument());
  return base;
}

export function faceCameraFromDocument(value) {
  return normalizeFaceCamera(value);
}

/**
 * Authored object record. Derived fields (parsed doc, render tree, baked
 * textures, faces, material rasters) are deliberately omitted.
 */
export function objectToDocument(object) {
  const kind = object.kind || 'svg';
  const entry = {
    id: object.id,
    name: object.name,
    kind,
    matrix: [...object.matrix],
    opacity: object.opacity ?? 1,
    renderPriority: object.renderPriority || 0,
    faceCamera: normalizeFaceCamera(object.faceCamera),
    visible: object.visible !== false,
    group: object.groupId || null,
    order: Number.isFinite(object.order) ? object.order : 0,
  };
  if (object.disableLighting === true) entry.disableLighting = true;
  if (object.asset) entry.asset = object.asset.id;
  if (kind === 'raster' && Array.isArray(object.size)) entry.size = object.size.slice(0, 2);
  if (kind === 'cube') {
    entry.faces = Object.fromEntries(
      Object.entries(object.faces || {}).map(([side, face]) => [side, { fill: face.fill || '#4e8caa' }]),
    );
    entry.size = Array.isArray(object.size) ? object.size.slice(0, 3) : [100, 100, 100];
  }
  if (kind === 'extrusion') {
    entry.depth = Number(object.depth) || 1;
    entry.size = Array.isArray(object.size) ? object.size.slice(0, 2) : [100, 100];
    entry.extrusionContours = (object.extrusionContours || []).map((contour) => (
      contour.map(([x, y]) => [x, y])
    ));
    entry.extrusionSideColors = (object.extrusionSideColors || []).map((colors) => (
      Array.isArray(colors) ? colors.slice(0, 2) : [colors, colors]
    ));
    entry.sideColorMode = object.sideColorMode === 'smooth' || object.sideColorMode === 'solid'
      ? object.sideColorMode
      : 'exact';
    entry.sideSolidColor = normalizeHexColor(object.sideSolidColor) || null;
  }
  if (kind === 'shape') {
    entry.plane = {
      size: Array.isArray(object.size) ? object.size.slice(0, 2) : [100, 100],
      fill: object.planeFill || '#7894b8',
    };
  }
  if (kind === 'light') {
    entry.light = normalizeLightObjectLight(object.light || object);
    if (typeof object.lightAutoName === 'boolean') entry.lightAutoName = object.lightAutoName;
  }
  if (kind === 'voxel') {
    if (object.voxel) entry.voxel = clone(object.voxel);
    if (Array.isArray(object.size)) entry.size = object.size.slice(0, 3);
    if (object.voxelAsset) entry.asset = object.voxelAsset;
    entry.boundaryMode = normalizeVoxelBoundaryMode(object.boundaryMode);
    entry.boundaryWallsFirst = normalizeVoxelBoundaryWallsFirst(object.boundaryWallsFirst);
    entry.autoGrow = normalizeVoxelAutoGrow(object.autoGrow);
    entry.minDimensions = normalizeVoxelMinDimensions(object.minDimensions);
    entry.boundsAnchors = normalizeVoxelBoundsAnchors(object.boundsAnchors);
    entry.infiniteWalls = normalizeVoxelInfiniteWalls(object.infiniteWalls);
    entry.minecraftRules = normalizeVoxelMinecraftRules(object.minecraftRules);
    const terrain = normalizeTerrainMetadata(object.terrain);
    if (terrain) entry.terrain = terrain;
  }
  if (object.partTransforms && typeof object.partTransforms === 'object'
    && !Array.isArray(object.partTransforms)) {
    const transforms = {};
    for (const [key, matrix] of Object.entries(object.partTransforms)) {
      if (!key || !Array.isArray(matrix) || matrix.length < 6) continue;
      const values = matrix.slice(0, 6).map((value) => Number(value));
      if (values.every((value) => Number.isFinite(value))) transforms[key] = values;
    }
    if (Object.keys(transforms).length) entry.partTransforms = transforms;
  }
  const partVisibility = normalizePartVisibility(object.partVisibility);
  if (Object.keys(partVisibility).length) entry.partVisibility = partVisibility;
  const partOpacity = normalizePartOpacity(object.partOpacity);
  if (Object.keys(partOpacity).length) entry.partOpacity = partOpacity;
  if (object.materialId) entry.materialId = object.materialId;
  if (object.level) entry.level = object.level;
  if (object.graph) entry.material = clone(object.graph);
  return entry;
}
