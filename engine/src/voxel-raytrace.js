// Deterministic voxel ray-tracing data and CPU reference.
//
// The GPU path traces rays against a single RGBA8 3D texture per voxel volume
// (rgb = block colour, a = occupancy + emission). The same packed volume and
// DDA march live here so Node checks can pin hit/miss behaviour without a
// browser, and so the texture layout is defined in one place rather than in
// GLSL string constants.
//
// Emission alpha encoding:
//   0            -> empty cell
//   16..255      -> occupied; 16 is emission 0, 255 is emission 15
// The 16-step floor keeps empty and glowstone-zero distinct even after the
// byte round trip, while preserving four levels of headroom for the colour
// channels.

import { voxelBlockLightInfo } from './voxel-light.js';

export const VOXEL_RAYTRACE_ALPHA_FLOOR = 16;
export const VOXEL_RAYTRACE_ALPHA_RANGE = 239;
export const VOXEL_RAYTRACE_MAX_DIMENSION = 128;
export const VOXEL_RAYTRACE_MAX_STEPS = 128;

const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const bytesFromColor = (color) => [0, 1, 2].map((channel) => clamp(
  Math.round((Number(color?.[channel]) || 0) * 255),
  0,
  255,
));

export function encodeRaytraceEmission(emission) {
  const level = clamp(Math.trunc(Number(emission) || 0), 0, 15);
  return VOXEL_RAYTRACE_ALPHA_FLOOR + Math.round((level / 15) * VOXEL_RAYTRACE_ALPHA_RANGE);
}

export function decodeRaytraceEmission(alphaByte) {
  if (!(alphaByte > 0)) return -1;
  const range = Math.max(0, alphaByte - VOXEL_RAYTRACE_ALPHA_FLOOR);
  return clamp(Math.round((range / VOXEL_RAYTRACE_ALPHA_RANGE) * 15), 0, 15);
}

export function voxelRaytraceKey(volume, blockTable = null) {
  const dims = volume?.dimensions || [0, 0, 0];
  const cells = volume?.cells || [];
  const palette = Array.isArray(volume?.palette) ? volume.palette : [];
  const paletteKey = palette.map((value) => String(value)).join(',');
  let hash = 2166136261;
  const mix = (value) => {
    hash ^= (value | 0);
    hash = Math.imul(hash, 16777619);
  };
  mix(dims[0] | 0); mix(dims[1] | 0); mix(dims[2] | 0);
  mix(Math.round((Number(volume?.cellSize) || 1) * 1000));
  for (let i = 0; i < paletteKey.length; i++) mix(paletteKey.charCodeAt(i));
  for (const cell of cells) {
    mix(cell.x); mix(cell.y); mix(cell.z); mix(cell.c);
    mix(cell.s ? 1 : 0);
  }
  if (Array.isArray(blockTable)) {
    for (const entry of blockTable) {
      mix(Math.round((Number(entry?.lightEmission) || 0) * 1000));
      const color = entry?.color || [];
      mix(Math.round((Number(color[0]) || 0) * 255));
      mix(Math.round((Number(color[1]) || 0) * 255));
      mix(Math.round((Number(color[2]) || 0) * 255));
    }
  }
  return `${dims[0]}x${dims[1]}x${dims[2]}:${(hash >>> 0).toString(16)}`;
}

/**
 * Pack a voxel volume into the RGBA8 3D texture used by the WebGL2 raytrace
 * shader. Rows are contiguous x-fastest, then y, then z (the layout
 * texImage3D expects).
 */
export function buildVoxelRaytraceData(volume, blockTable = null) {
  const sourceDims = Array.isArray(volume?.dimensions) ? volume.dimensions : [0, 0, 0];
  const width = clamp(Math.trunc(Number(sourceDims[0]) || 0), 0, VOXEL_RAYTRACE_MAX_DIMENSION);
  const height = clamp(Math.trunc(Number(sourceDims[1]) || 0), 0, VOXEL_RAYTRACE_MAX_DIMENSION);
  const depth = clamp(Math.trunc(Number(sourceDims[2]) || 0), 0, VOXEL_RAYTRACE_MAX_DIMENSION);
  const dimensions = [width, height, depth];
  const data = new Uint8Array(Math.max(0, width * height * depth * 4));
  const palette = Array.isArray(volume?.palette) ? volume.palette : [];
  const table = Array.isArray(blockTable) && blockTable.length
    ? blockTable
    : palette.map((value) => ({ value, color: [0.5, 0.5, 0.5] }));
  const paletteInfo = table.map((entry, index) => {
    const info = voxelBlockLightInfo(entry);
    const emission = Number.isFinite(Number(entry?.lightEmission))
      ? clamp(Math.trunc(Number(entry.lightEmission)), 0, 15)
      : clamp(Math.trunc(Number(info.emission) || 0), 0, 15);
    return {
      color: bytesFromColor(entry?.color || [0.5, 0.5, 0.5]),
      alpha: encodeRaytraceEmission(emission),
      emission,
      value: entry?.value ?? palette[index],
    };
  });
  let occupied = 0;
  let emissive = 0;
  for (const cell of volume?.cells || []) {
    const x = Math.trunc(Number(cell?.x) || 0);
    const y = Math.trunc(Number(cell?.y) || 0);
    const z = Math.trunc(Number(cell?.z) || 0);
    if (x < 0 || y < 0 || z < 0 || x >= width || y >= height || z >= depth) continue;
    const info = paletteInfo[cell.c | 0];
    if (!info) continue;
    const offset = ((z * height + y) * width + x) * 4;
    data[offset] = info.color[0];
    data[offset + 1] = info.color[1];
    data[offset + 2] = info.color[2];
    data[offset + 3] = info.alpha;
    occupied += 1;
    if (info.emission > 0) emissive += 1;
  }
  return {
    width,
    height,
    depth,
    dimensions,
    cellSize: Math.max(1e-6, Number(volume?.cellSize) || 1),
    data,
    occupied,
    emissive,
    palette: paletteInfo,
    key: voxelRaytraceKey(volume, blockTable),
  };
}

export function sampleVoxelRaytraceCell(raytraceData, x, y, z) {
  const { width, height, depth, data } = raytraceData || {};
  if (!data || x < 0 || y < 0 || z < 0 || x >= width || y >= height || z >= depth) return null;
  const offset = ((z * height + y) * width + x) * 4;
  const alpha = data[offset + 3];
  if (!(alpha > 0)) return null;
  return {
    color: [data[offset] / 255, data[offset + 1] / 255, data[offset + 2] / 255],
    alpha,
    emission: Math.max(0, decodeRaytraceEmission(alpha)),
  };
}

/**
 * 3D DDA over the packed volume. Coordinates are grid space: cell (x,y,z)
 * spans [x,x+1) on each axis, matching the shader's `v_local / cellSize +
 * dims * 0.5`. Returns the first occupied cell or null.
 */
export function traceVoxelRay(raytraceData, origin, direction, options = {}) {
  const maxSteps = Math.max(1, Math.trunc(Number(options.maxSteps) || VOXEL_RAYTRACE_MAX_STEPS));
  const { width, height, depth } = raytraceData || {};
  if (!(width > 0 && height > 0 && depth > 0)) return null;
  const dir = [Number(direction?.[0]) || 0, Number(direction?.[1]) || 0, Number(direction?.[2]) || 0];
  const length = Math.hypot(dir[0], dir[1], dir[2]);
  if (length < 1e-9) return null;
  dir[0] /= length; dir[1] /= length; dir[2] /= length;
  const pos = [Number(origin?.[0]) || 0, Number(origin?.[1]) || 0, Number(origin?.[2]) || 0];
  const dims = [width, height, depth];
  const cell = [0, 1, 2].map((axis) => Math.floor(pos[axis]));
  const step = [0, 1, 2].map((axis) => (dir[axis] > 0 ? 1 : (dir[axis] < 0 ? -1 : 0)));
  const tDelta = [0, 1, 2].map((axis) => (Math.abs(dir[axis]) < 1e-9 ? Infinity : Math.abs(1 / dir[axis])));
  const tMax = [0, 1, 2].map((axis) => {
    if (Math.abs(dir[axis]) < 1e-9) return Infinity;
    const boundary = step[axis] > 0 ? cell[axis] + 1 : cell[axis];
    const t = (boundary - pos[axis]) / dir[axis];
    return t > 0 ? t : 0;
  });
  const movingAway = (axis) => (
    (cell[axis] < 0 && step[axis] < 0)
    || (cell[axis] >= dims[axis] && step[axis] > 0)
  );
  let t = 0;
  for (let index = 0; index < maxSteps; index++) {
    const inside = cell[0] >= 0 && cell[1] >= 0 && cell[2] >= 0
      && cell[0] < dims[0] && cell[1] < dims[1] && cell[2] < dims[2];
    if (!inside && (movingAway(0) || movingAway(1) || movingAway(2))) return null;
    if (inside) {
      const sample = sampleVoxelRaytraceCell(raytraceData, cell[0], cell[1], cell[2]);
      if (sample) return { ...sample, cell: cell.slice(), t, steps: index + 1 };
    }
    let axis = 0;
    if (tMax[1] < tMax[axis]) axis = 1;
    if (tMax[2] < tMax[axis]) axis = 2;
    if (!Number.isFinite(tMax[axis])) return null;
    t = tMax[axis];
    tMax[axis] += tDelta[axis];
    cell[axis] += step[axis];
  }
  return null;
}

/** Cast a ray expressed in the voxel object's local space (mesh local coords). */
export function traceVoxelLocalRay(raytraceData, localOrigin, localDirection, options = {}) {
  const cellSize = Math.max(1e-6, Number(raytraceData?.cellSize) || 1);
  const dims = raytraceData?.dimensions || [0, 0, 0];
  const originGrid = [
    (Number(localOrigin?.[0]) || 0) / cellSize + dims[0] * 0.5,
    (Number(localOrigin?.[1]) || 0) / cellSize + dims[1] * 0.5,
    (Number(localOrigin?.[2]) || 0) / cellSize + dims[2] * 0.5,
  ];
  return traceVoxelRay(raytraceData, originGrid, localDirection, options);
}
