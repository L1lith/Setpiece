// Pure voxel editing operations: immutable sparse edits, block shape changes,
// auto-growing volumes with object-origin compensation, brushes, shape
// generators, selections and clipboard transforms. No DOM or renderer state
// lives here; the scene editor and checks share these functions.

import {
  normalizeVoxelShape,
  shapeSlopeInfo,
  storeVoxelShape,
  voxelShapeCode,
} from './voxel-shapes.js';
import { MAX_EDIT_DIMENSION } from './voxel.js';
import { isVoxelColorValue, normalizeVoxelPaletteValue } from './voxel-blocks.js';

export { MAX_EDIT_DIMENSION };
export const MAX_BRUSH_RADIUS = 32;

// Chunk-renderer edit metadata. Kept in a WeakMap so volumes serialize exactly
// as before; tokens are numbers so edit records never retain a chain of old
// volume objects.
const editInfoCache = new WeakMap();
const volumeTokenCache = new WeakMap();
let nextVolumeToken = 1;
export function voxelVolumeToken(volume) {
  if (!volume || typeof volume !== 'object') return 0;
  let token = volumeTokenCache.get(volume);
  if (token == null) {
    token = nextVolumeToken++;
    volumeTokenCache.set(volume, token);
  }
  return token;
}
export function voxelVolumeEditInfo(volume) {
  return volume && typeof volume === 'object' ? editInfoCache.get(volume) || null : null;
}
const MAX_EDIT_CHAIN_DEPTH = 16;
function recordEditInfo(volume, base, { cells = null, all = false, mixed = false } = {}) {
  if (!volume || typeof volume !== 'object' || volume === base) return;
  const baseInfo = editInfoCache.get(base) || null;
  const chainDepth = baseInfo ? (baseInfo.chainDepth || 0) + 1 : 1;
  editInfoCache.set(volume, {
    baseToken: voxelVolumeToken(base),
    // Keep only a bounded chain so a long stroke's latest edit record cannot
    // retain every intermediate dirty-cell list; deeper gaps fall back to a
    // full rebuild rather than leaking memory.
    previous: chainDepth <= MAX_EDIT_CHAIN_DEPTH ? baseInfo : null,
    chainDepth,
    all: Boolean(all),
    cells: all ? null : (cells || []),
    mixed: Boolean(mixed),
  });
}

const SHAPE_DIR_ROTATE_90 = { '+x': '-z', '-z': '-x', '-x': '+z', '+z': '+x' };
const SHAPE_DIR_FLIP_X = { '+x': '-x', '-x': '+x', '+z': '+z', '-z': '-z' };
const SHAPE_DIR_FLIP_Z = { '+x': '+x', '-x': '-x', '+z': '-z', '-z': '+z' };

function cellKey(x, y, z) {
  return `${x},${y},${z}`;
}

// Numeric sparse-cell key: exact for integer coordinates in [-4096, 4095],
// far beyond the 4096^3 edit bound, and collision-free across axes.
const KEY_OFFSET = 4096;
const KEY_Z_STRIDE = 8192;
const KEY_Y_STRIDE = 8192 * 8192;
function packKey(x, y, z) {
  return (x + KEY_OFFSET) * KEY_Y_STRIDE + (y + KEY_OFFSET) * KEY_Z_STRIDE + (z + KEY_OFFSET);
}

function compareCells(a, b) {
  return (a.z - b.z) || (a.y - b.y) || (a.x - b.x);
}

function sortedCells(cells) {
  return cells.slice().sort(compareCells);
}

function lowerBoundCell(cells, x, y, z) {
  let lo = 0;
  let hi = cells.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    const cell = cells[mid];
    const cmp = (cell.z - z) || (cell.y - y) || (cell.x - x);
    if (cmp < 0) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function mergeSortedCells(first, second) {
  const out = new Array(first.length + second.length);
  let i = 0;
  let j = 0;
  let k = 0;
  while (i < first.length && j < second.length) {
    out[k++] = compareCells(first[i], second[j]) <= 0 ? first[i++] : second[j++];
  }
  while (i < first.length) out[k++] = first[i++];
  while (j < second.length) out[k++] = second[j++];
  return out;
}

function cloneCell(cell) {
  const out = { x: cell.x, y: cell.y, z: cell.z, c: cell.c };
  const shape = storeVoxelShape(cell.s);
  if (shape) out.s = shape;
  const flow = Math.trunc(Number(cell.f) || 0);
  if (flow > 0) out.f = Math.min(7, flow);
  return out;
}

/** Record chunk-renderer edit metadata for a volume produced by another pure
 * operation (the Minecraft rule pass) so retained chunks stay incremental. */
export function recordVoxelEditInfo(volume, base, info = {}) {
  recordEditInfo(volume, base, info);
}

export function normalizeVoxelHex(value, fallback = '#ffffff') {
  const text = String(value || '').trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(text)) return text;
  if (/^#[0-9a-f]{3}$/.test(text)) {
    return `#${text.slice(1).split('').map((digit) => digit + digit).join('')}`;
  }
  return fallback;
}

export function addVoxelPaletteColor(volume, value) {
  const entryValue = normalizeVoxelPaletteValue(value, '#ffffff');
  const palette = (volume.palette || []).slice();
  const existing = palette.findIndex((entry) => String(entry) === entryValue
    || (entryValue.startsWith('#') && String(entry).toLowerCase() === entryValue));
  if (existing >= 0) return { volume, index: existing, added: false };
  palette.push(entryValue);
  return { volume: { ...volume, palette }, index: palette.length - 1, added: true };
}

export function resolveVoxelColor(volume, value) {
  if (Number.isInteger(value) && value >= 0 && value < (volume.palette || []).length) {
    return { volume, index: value };
  }
  return addVoxelPaletteColor(volume, value);
}

// Block masks restrict which existing blocks an edit may replace. `air` is a
// first-class mask value for empty cells: "Only replace: air" fills holes, and
// "Do not replace: air" keeps every existing block while refusing new ones.
export const VOXEL_MASK_AIR = 'air';
export const VOXEL_MASK_MODES = ['off', 'only', 'except'];

export function normalizeVoxelMaskBlock(value) {
  if (value == null) return '';
  const text = String(value).trim();
  if (!text) return '';
  const lower = text.toLowerCase();
  if (lower === VOXEL_MASK_AIR || lower === 'minecraft:air') return VOXEL_MASK_AIR;
  if (isVoxelColorValue(text)) return normalizeVoxelHex(text);
  return normalizeVoxelPaletteValue(text, '');
}

export function normalizeVoxelBlockMask(mask) {
  const mode = mask?.mode === 'only' || mask?.mode === 'except' ? mask.mode : 'off';
  const blocks = [];
  const seen = new Set();
  const source = Array.isArray(mask?.blocks) ? mask.blocks : [];
  for (const raw of source) {
    const block = normalizeVoxelMaskBlock(raw);
    if (!block || seen.has(block)) continue;
    seen.add(block);
    blocks.push(block);
  }
  // Preserve the selected mode even before any blocks are picked so the UI can
  // choose "Only replace" and then add blocks; an empty block list is a no-op
  // mask (blockMaskAllowsNormalized returns true).
  return { mode, blocks };
}

export function voxelMaskIsActive(mask) {
  const normalized = normalizeVoxelBlockMask(mask);
  return normalized.mode !== 'off' && normalized.blocks.length > 0;
}

function blockMaskAllowsNormalized(normalized, value) {
  if (normalized.mode === 'off' || !normalized.blocks.length) return true;
  const block = value == null || value === ''
    ? VOXEL_MASK_AIR
    : normalizeVoxelMaskBlock(value);
  const matched = normalized.blocks.includes(block);
  return normalized.mode === 'only' ? matched : !matched;
}

export function voxelBlockMaskAllows(mask, value) {
  return blockMaskAllowsNormalized(normalizeVoxelBlockMask(mask), value);
}

function cellLookupForMask(volume, count) {
  const cells = volume?.cells || [];
  if (count > 64) {
    const map = new Map();
    for (const cell of cells) map.set(packKey(cell.x, cell.y, cell.z), cell);
    return (x, y, z) => map.get(packKey(x, y, z)) || null;
  }
  return (x, y, z) => {
    const index = lowerBoundCell(cells, x, y, z);
    const cell = cells[index];
    return cell && cell.x === x && cell.y === y && cell.z === z ? cell : null;
  };
}

function cellBlockValue(volume, cell) {
  if (!cell) return VOXEL_MASK_AIR;
  const value = volume?.palette?.[cell.c];
  return value == null ? '#ffffff' : value;
}

// Filter target coordinates by the block currently at each coordinate. Empty
// coordinates map to AIR, so place/paste with an include mask can target only
// holes or only existing blocks.
export function filterVoxelCellsByMask(volume, cells, mask) {
  if (!cells?.length) return [];
  const normalized = normalizeVoxelBlockMask(mask);
  if (normalized.mode === 'off' || !normalized.blocks.length) return cells;
  const lookup = cellLookupForMask(volume, cells.length);
  const out = [];
  for (const cell of cells) {
    const x = Math.trunc(Number(Array.isArray(cell) ? cell[0] : cell.x) || 0);
    const y = Math.trunc(Number(Array.isArray(cell) ? cell[1] : cell.y) || 0);
    const z = Math.trunc(Number(Array.isArray(cell) ? cell[2] : cell.z) || 0);
    const existing = lookup(x, y, z);
    if (blockMaskAllowsNormalized(normalized, cellBlockValue(volume, existing))) out.push(cell);
  }
  return out;
}

function volumeBoundsOfCells(cells) {
  if (!cells.length) return null;
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const cell of cells) {
    if (cell.x < min[0]) min[0] = cell.x;
    if (cell.y < min[1]) min[1] = cell.y;
    if (cell.z < min[2]) min[2] = cell.z;
    if (cell.x > max[0]) max[0] = cell.x;
    if (cell.y > max[1]) max[1] = cell.y;
    if (cell.z > max[2]) max[2] = cell.z;
  }
  return { min, max };
}

/**
 * Grow (or keep) the volume so every supplied cell coordinate fits.
 * Existing cells are re-indexed into the new grid; `localOffset` is the
 * translation to post-multiply onto the object matrix so world-space voxel
 * positions stay fixed. Returns the unchanged volume with zero offset when no
 * growth is needed.
 */
export function growVoxelVolume(volume, coordinates = []) {
  const oldDims = (volume.dimensions || [0, 0, 0]).slice();
  const oldMin = [0, 0, 0];
  const oldMax = [oldDims[0] - 1, oldDims[1] - 1, oldDims[2] - 1];
  const min = oldMin.slice();
  const max = oldMax.slice();
  for (const coordinate of coordinates || []) {
    for (let axis = 0; axis < 3; axis++) {
      const value = Math.trunc(Number(coordinate?.[axis]) || 0);
      if (value < min[axis]) min[axis] = value;
      if (value > max[axis]) max[axis] = value;
    }
  }
  const newDims = [max[0] - min[0] + 1, max[1] - min[1] + 1, max[2] - min[2] + 1];
  if (newDims[0] > MAX_EDIT_DIMENSION || newDims[1] > MAX_EDIT_DIMENSION || newDims[2] > MAX_EDIT_DIMENSION) {
    throw new Error(`voxel volume exceeds ${MAX_EDIT_DIMENSION}^3 edit bounds`);
  }
  if (newDims.every((value, axis) => value === oldDims[axis])) {
    return { volume, localOffset: [0, 0, 0], resized: false, shift: [0, 0, 0] };
  }
  const shift = [-min[0], -min[1], -min[2]];
  const cells = (volume.cells || []).map((cell) => {
    const next = cloneCell(cell);
    next.x += shift[0];
    next.y += shift[1];
    next.z += shift[2];
    return next;
  });
  const cellSize = Math.max(1e-6, Number(volume.cellSize) || 1);
  const localOffset = [0, 1, 2].map((axis) => (
    -(shift[axis] + (oldDims[axis] - newDims[axis]) / 2) * cellSize
  ));
  const nextFaces = volume.faces && typeof volume.faces === 'object'
    ? JSON.parse(JSON.stringify(volume.faces))
    : volume.faces;
  // Per-cell face overrides are keyed by old coordinates; re-key them when the
  // volume grows so painted faces stay attached to their cells.
  if (nextFaces && (shift[0] || shift[1] || shift[2])) {
    for (const key of Object.keys(nextFaces)) {
      if (!key.includes(',')) continue;
      const [x, y, z] = key.split(',').map(Number);
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
      const value = nextFaces[key];
      delete nextFaces[key];
      nextFaces[cellKey(x + shift[0], y + shift[1], z + shift[2])] = value;
    }
  }
  const out = {
    ...volume,
    dimensions: newDims,
    cells,
  };
  if (nextFaces) out.faces = nextFaces;
  return { volume: out, localOffset, resized: true, shift };
}

function normalizedMinDimensions(value) {
  const source = Array.isArray(value) ? value : [];
  return [0, 1, 2].map((axis) => {
    const number = Number(source[axis]);
    return Number.isFinite(number) ? Math.max(1, Math.min(MAX_EDIT_DIMENSION, Math.trunc(number))) : 1;
  });
}

/** Keep only cells whose coordinates lie inside [0, dimensions). */
export function clipVoxelCellsToBounds(cells, dimensions) {
  const d = [0, 1, 2].map((axis) => {
    const number = Number(Array.isArray(dimensions) ? dimensions[axis] : 1);
    return Number.isFinite(number) ? Math.max(1, Math.min(MAX_EDIT_DIMENSION, Math.trunc(number))) : 1;
  });
  const out = [];
  for (const cell of cells || []) {
    const x = Math.trunc(Number(Array.isArray(cell) ? cell[0] : cell.x) || 0);
    const y = Math.trunc(Number(Array.isArray(cell) ? cell[1] : cell.y) || 0);
    const z = Math.trunc(Number(Array.isArray(cell) ? cell[2] : cell.z) || 0);
    if (x < 0 || y < 0 || z < 0 || x >= d[0] || y >= d[1] || z >= d[2]) continue;
    out.push({ x, y, z });
  }
  return out;
}

/**
 * Manually resize the grid while keeping every existing voxel at its world
 * position. `minDimensions` is a floor for the requested size; existing cells
 * must fit the resulting dimensions. Returns the same shift contract as
 * growVoxelVolume so selections move with the re-indexed cells.
 */
export function resizeVoxelVolume(volume, dimensions, { minDimensions = [1, 1, 1], anchors = null } = {}) {
  const oldDims = (volume.dimensions || [1, 1, 1]).slice();
  const floor = normalizedMinDimensions(minDimensions);
  const anchorSource = Array.isArray(anchors) ? anchors : (anchors && typeof anchors === 'object' ? [anchors.x, anchors.y, anchors.z] : []);
  const anchorModes = [0, 1, 2].map((axis) => {
    const raw = anchorSource[axis];
    return raw === 'min' || raw === 'max' || raw === 'center' ? raw : 'center';
  });
  const target = [0, 1, 2].map((axis) => {
    const requested = Math.trunc(Number(Array.isArray(dimensions) ? dimensions[axis] : NaN));
    const base = Number.isFinite(requested) ? requested : oldDims[axis];
    return Math.max(1, Math.min(MAX_EDIT_DIMENSION, Math.max(base, floor[axis])));
  });
  const bounds = volumeBoundsOfCells(volume.cells || []);
  const shift = [0, 0, 0];
  if (bounds) {
    for (let axis = 0; axis < 3; axis++) {
      const content = bounds.max[axis] - bounds.min[axis] + 1;
      if (content > target[axis]) {
        throw new Error(`voxel content needs ${content} cells along ${'xyz'[axis]} (requested ${target[axis]})`);
      }
      const anchor = anchorModes[axis];
      const desired = Math.floor((target[axis] - oldDims[axis]) / 2);
      const lower = -bounds.min[axis];
      const upper = target[axis] - 1 - bounds.max[axis];
      if (anchor === 'min') {
        // The negative side stays where it is; any growth or shrink happens
        // at the positive side (shift 0 leaves cell indices untouched).
        shift[axis] = 0;
      } else if (anchor === 'max') {
        // The positive side stays where it is; expansion adds at the negative
        // side and shrinkage consumes empty cells there.
        shift[axis] = target[axis] - oldDims[axis];
      } else {
        shift[axis] = Math.max(lower, Math.min(upper, desired));
      }
      if (shift[axis] < lower || shift[axis] > upper) {
        const side = anchor === 'min' ? `-${'xyz'[axis]}` : `+${'xyz'[axis]}`;
        throw new Error(`voxel content does not fit ${target[axis]} cells along ${'xyz'[axis]} with ${side} fixed`);
      }
    }
  }
  if (target.every((value, axis) => value === oldDims[axis]) && shift.every((value) => value === 0)) {
    return { volume, localOffset: [0, 0, 0], shift, resized: false, changed: false };
  }
  const cellSize = Math.max(1e-6, Number(volume.cellSize) || 1);
  const localOffset = bounds
    ? [0, 1, 2].map((axis) => -(shift[axis] + (oldDims[axis] - target[axis]) / 2) * cellSize)
    : [0, 1, 2].map((axis) => {
      if (anchorModes[axis] === 'min') return (target[axis] - oldDims[axis]) / 2 * cellSize;
      if (anchorModes[axis] === 'max') return (oldDims[axis] - target[axis]) / 2 * cellSize;
      return 0;
    });
  const cells = (volume.cells || []).map((cell) => {
    const next = cloneCell(cell);
    next.x += shift[0];
    next.y += shift[1];
    next.z += shift[2];
    return next;
  });
  const nextFaces = volume.faces && typeof volume.faces === 'object'
    ? JSON.parse(JSON.stringify(volume.faces))
    : volume.faces;
  if (nextFaces && shift.some((value) => value !== 0)) {
    for (const key of Object.keys(nextFaces)) {
      if (!key.includes(',')) continue;
      const [x, y, z] = key.split(',').map(Number);
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
      const value = nextFaces[key];
      delete nextFaces[key];
      nextFaces[cellKey(x + shift[0], y + shift[1], z + shift[2])] = value;
    }
  }
  const out = {
    ...volume,
    dimensions: target,
    cells,
  };
  if (nextFaces) out.faces = nextFaces;
  recordEditInfo(out, volume, { all: true });
  return { volume: out, localOffset, shift, resized: true, changed: true };
}

/** Shrink empty border cells while keeping every voxel fixed in world space. */
export function trimVoxelVolume(volume, { minDimensions = [1, 1, 1] } = {}) {
  const bounds = volumeBoundsOfCells(volume.cells || []);
  if (!bounds) return { volume, localOffset: [0, 0, 0], resized: false };
  const oldDims = (volume.dimensions || [0, 0, 0]).slice();
  const floor = normalizedMinDimensions(minDimensions);
  const newDims = [0, 1, 2].map((axis) => Math.max(
    bounds.max[axis] - bounds.min[axis] + 1,
    floor[axis],
  ));
  if (newDims.every((value, axis) => value === oldDims[axis])) {
    return { volume, localOffset: [0, 0, 0], resized: false };
  }
  const shift = [-bounds.min[0], -bounds.min[1], -bounds.min[2]];
  const cells = (volume.cells || []).map((cell) => {
    const next = cloneCell(cell);
    next.x += shift[0];
    next.y += shift[1];
    next.z += shift[2];
    return next;
  });
  const cellSize = Math.max(1e-6, Number(volume.cellSize) || 1);
  const localOffset = [0, 1, 2].map((axis) => (
    -(shift[axis] + (oldDims[axis] - newDims[axis]) / 2) * cellSize
  ));
  const nextFaces = volume.faces && typeof volume.faces === 'object'
    ? JSON.parse(JSON.stringify(volume.faces))
    : volume.faces;
  if (nextFaces) {
    for (const key of Object.keys(nextFaces)) {
      if (!key.includes(',')) continue;
      const [x, y, z] = key.split(',').map(Number);
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
      const value = nextFaces[key];
      delete nextFaces[key];
      nextFaces[cellKey(x + shift[0], y + shift[1], z + shift[2])] = value;
    }
  }
  const out = { ...volume, dimensions: newDims, cells };
  if (nextFaces) out.faces = nextFaces;
  recordEditInfo(out, volume, { all: true });
  return { volume: out, localOffset, resized: true };
}

function finalizeFromMap(base, map, operations = []) {
  const cells = [];
  for (const cell of map.values()) cells.push(cloneCell(cell));
  let next = { ...base, cells: sortedCells(cells) };
  let faces = base.faces && typeof base.faces === 'object' ? JSON.parse(JSON.stringify(base.faces)) : base.faces;
  for (const operation of operations) {
    if (operation.removeFaceCell) {
      if (faces && faces[operation.removeFaceCell]) delete faces[operation.removeFaceCell];
    } else if (operation.faceKey && operation.faceName) {
      if (!faces) faces = {};
      const entry = faces[operation.faceKey] && typeof faces[operation.faceKey] === 'object'
        ? { ...faces[operation.faceKey] }
        : {};
      entry[operation.faceName] = operation.faceColor;
      faces[operation.faceKey] = entry;
    } else if (operation.faceKey && operation.facesValue) {
      if (!faces) faces = {};
      faces[operation.faceKey] = { ...(faces[operation.faceKey] || {}), ...operation.facesValue };
    }
  }
  if (faces) next.faces = faces;
  return next;
}

/** Place one shape/color on every target cell, growing the volume as needed. */
export function placeVoxelCells(volume, cells, {
  color = null,
  shape = 'cube',
  replace = true,
  onlyEmpty = false,
  mask = null,
} = {}) {
  if (!cells || !cells.length) return { volume, localOffset: [0, 0, 0], shift: [0, 0, 0], changed: false, added: [] };
  if (mask) {
    cells = filterVoxelCellsByMask(volume, cells, mask);
    if (!cells.length) return { volume, localOffset: [0, 0, 0], shift: [0, 0, 0], changed: false, added: [] };
  }
  const normalizedCoordinates = cells.map((cell) => [
    Math.trunc(Number(Array.isArray(cell) ? cell[0] : cell.x) || 0),
    Math.trunc(Number(Array.isArray(cell) ? cell[1] : cell.y) || 0),
    Math.trunc(Number(Array.isArray(cell) ? cell[2] : cell.z) || 0),
  ]);
  const grown = growVoxelVolume(volume, normalizedCoordinates);
  const base = grown.volume;
  const shift = grown.shift;
  let working = base;
  let colorIndex = color;
  if (typeof color === 'string') {
    const resolved = resolveVoxelColor(base, color);
    working = resolved.volume;
    colorIndex = resolved.index;
  }
  if (!Number.isInteger(colorIndex)) colorIndex = 0;
  const paletteSize = (working.palette || []).length;
  const safeColor = colorIndex >= 0 && colorIndex < paletteSize ? colorIndex : Math.max(0, paletteSize - 1);
  const shapeCode = normalizeVoxelShape(shape);
  const storedShape = storeVoxelShape(shapeCode);
  const nextShape = storedShape || 'cube';

  const targets = new Map();
  for (const coordinate of normalizedCoordinates) {
    const x = coordinate[0] + shift[0];
    const y = coordinate[1] + shift[1];
    const z = coordinate[2] + shift[2];
    targets.set(packKey(x, y, z), { x, y, z });
  }

  const baseCells = base.cells || [];
  // Fast path for brush-sized edits: binary-search and splice the sorted cell
  // array instead of scanning/copying every cell in a 60k+ volume. Large fills
  // keep the linear merge path below.
  if (!grown.resized && targets.size <= 64) {
    const nextCells = baseCells.slice();
    const touched = [];
    const added = [];
    let changed = false;
    for (const target of targets.values()) {
      const index = lowerBoundCell(nextCells, target.x, target.y, target.z);
      const existing = nextCells[index]
        && nextCells[index].x === target.x && nextCells[index].y === target.y && nextCells[index].z === target.z
        ? nextCells[index] : null;
      if (existing && (onlyEmpty || !replace)) continue;
      if (existing && existing.c === safeColor && (existing.s || 'cube') === nextShape && !(Number(existing.f) > 0)) continue;
      const next = { x: target.x, y: target.y, z: target.z, c: safeColor };
      if (storedShape) next.s = storedShape;
      if (existing) nextCells[index] = next;
      else {
        nextCells.splice(index, 0, next);
        added.push([target.x, target.y, target.z]);
      }
      touched.push([target.x, target.y, target.z]);
      changed = true;
    }
    if (!changed) {
      return { volume, localOffset: grown.localOffset, shift: grown.shift, changed: false, added: [] };
    }
    const out = { ...working, cells: nextCells };
    recordEditInfo(out, volume, { cells: touched, mixed: shapeCode !== 'cube' });
    return { volume: out, localOffset: grown.localOffset, shift: grown.shift, changed: true, added };
  }
  const nextCells = [];
  const additions = [];
  const added = [];
  const touched = [];
  let changed = Boolean(grown.resized);
  for (const cell of baseCells) {
    const key = packKey(cell.x, cell.y, cell.z);
    const target = targets.get(key);
    if (!target) {
      nextCells.push(cell);
      continue;
    }
    targets.delete(key);
    if (onlyEmpty || !replace) {
      nextCells.push(cell);
      continue;
    }
    if (cell.c === safeColor && (cell.s || 'cube') === nextShape && !(Number(cell.f) > 0)) {
      nextCells.push(cell);
      continue;
    }
    const next = { x: cell.x, y: cell.y, z: cell.z, c: safeColor };
    if (storedShape) next.s = storedShape;
    nextCells.push(next);
    touched.push([cell.x, cell.y, cell.z]);
    changed = true;
  }
  for (const target of targets.values()) {
    const next = { x: target.x, y: target.y, z: target.z, c: safeColor };
    if (storedShape) next.s = storedShape;
    additions.push(next);
    added.push([target.x, target.y, target.z]);
    touched.push([target.x, target.y, target.z]);
    changed = true;
  }
  if (!changed) {
    if (grown.resized) recordEditInfo(base, volume, { all: true });
    return { volume: grown.resized ? base : volume, localOffset: grown.localOffset, shift: grown.shift, changed: Boolean(grown.resized), added: [] };
  }
  let merged = nextCells;
  if (additions.length) {
    additions.sort(compareCells);
    merged = mergeSortedCells(nextCells, additions);
  }
  const out = { ...working, cells: merged };
  const reindexed = Boolean(grown.resized && grown.shift.some((value) => value !== 0));
  recordEditInfo(out, volume, {
    all: reindexed,
    cells: reindexed ? null : touched,
    mixed: shapeCode !== 'cube',
  });
  return { volume: out, localOffset: grown.localOffset, shift: grown.shift, changed: true, added };
}

/** Remove cells; never grows the volume. */
export function eraseVoxelCells(volume, cells, { mask = null } = {}) {
  if (!cells || !cells.length) return { volume, localOffset: [0, 0, 0], changed: false };
  if (mask) {
    cells = filterVoxelCellsByMask(volume, cells, mask);
    if (!cells.length) return { volume, localOffset: [0, 0, 0], changed: false };
  }
  const targets = new Map();
  for (const cell of cells) {
    const x = Math.trunc(Number(Array.isArray(cell) ? cell[0] : cell.x) || 0);
    const y = Math.trunc(Number(Array.isArray(cell) ? cell[1] : cell.y) || 0);
    const z = Math.trunc(Number(Array.isArray(cell) ? cell[2] : cell.z) || 0);
    const key = packKey(x, y, z);
    if (!targets.has(key)) targets.set(key, { x, y, z });
  }
  if (targets.size <= 64) {
    const nextCells = (volume.cells || []).slice();
    const removedCells = [];
    let changed = false;
    let faces = volume.faces;
    let facesCloned = false;
    for (const target of targets.values()) {
      const index = lowerBoundCell(nextCells, target.x, target.y, target.z);
      const cell = nextCells[index];
      if (!cell || cell.x !== target.x || cell.y !== target.y || cell.z !== target.z) continue;
      nextCells.splice(index, 1);
      removedCells.push([target.x, target.y, target.z]);
      changed = true;
      if (faces) {
        const faceKey = cellKey(target.x, target.y, target.z);
        if (faceKey in faces) {
          if (!facesCloned) {
            faces = { ...faces };
            facesCloned = true;
          }
          delete faces[faceKey];
        }
      }
    }
    if (!changed) return { volume, localOffset: [0, 0, 0], changed: false };
    const out = { ...volume, cells: nextCells };
    if (facesCloned) out.faces = faces;
    recordEditInfo(out, volume, { cells: removedCells });
    return { volume: out, localOffset: [0, 0, 0], changed: true };
  }
  const kept = [];
  const removedCells = [];
  let changed = false;
  let faces = volume.faces;
  let facesCloned = false;
  for (const cell of volume.cells || []) {
    if (!targets.has(packKey(cell.x, cell.y, cell.z))) {
      kept.push(cell);
      continue;
    }
    changed = true;
    removedCells.push([cell.x, cell.y, cell.z]);
    if (faces) {
      const key = cellKey(cell.x, cell.y, cell.z);
      if (key in faces) {
        if (!facesCloned) {
          faces = { ...faces };
          facesCloned = true;
        }
        delete faces[key];
      }
    }
  }
  if (!changed) return { volume, localOffset: [0, 0, 0], changed: false };
  const out = { ...volume, cells: kept };
  if (facesCloned) out.faces = faces;
  recordEditInfo(out, volume, { cells: removedCells });
  return { volume: out, localOffset: [0, 0, 0], changed: true };
}

/**
 * WorldEdit-style heightmap smooth brush. Samples the highest occupied cell in
 * each column inside the circular brush footprint, blurs those heights with a
 * deterministic 3x3 Gaussian kernel (center 4, orthogonal 2, diagonal 1) for a
 * few iterations, then raises or lowers each column toward the rounded target
 * while keeping that column's own top block colour/shape. Columns with no
 * cells are ignored, so floating structures are not filled with air columns;
 * flat surfaces are byte-identical no-ops. The edit never grows the volume
 * because an average cannot leave the initial min/max occupied height.
 */
export function smoothVoxelCells(volume, center, { radius = 2, iterations = 4, mask = null } = {}) {
  const unchanged = { volume, localOffset: [0, 0, 0], shift: [0, 0, 0], changed: false };
  if (!volume || !center) return unchanged;
  const cx = Math.trunc(Number(Array.isArray(center) ? center[0] : center.x) || 0);
  const cz = Math.trunc(Number(Array.isArray(center) ? center[2] : center.z) || 0);
  const R = Math.max(1, Math.min(MAX_BRUSH_RADIUS, Math.round(Number(radius) || 0)));
  const passes = Math.max(1, Math.min(16, Math.round(Number(iterations) || 4)));
  const size = 2 * R + 1;
  const reach = (R + 0.5) * (R + 0.5);
  const maskState = mask ? normalizeVoxelBlockMask(mask) : null;
  const maskActive = Boolean(maskState && maskState.mode !== 'off' && maskState.blocks.length);
  const active = new Uint8Array(size * size);
  const heights = new Float64Array(size * size);
  const topCells = new Array(size * size);
  const columnCells = maskActive ? new Array(size * size) : null;
  let activeCount = 0;
  const cells = volume.cells || [];
  for (const cell of cells) {
    const dx = cell.x - cx;
    const dz = cell.z - cz;
    if (Math.abs(dx) > R || Math.abs(dz) > R) continue;
    if (dx * dx + dz * dz > reach) continue;
    const index = (dz + R) * size + (dx + R);
    if (columnCells) {
      let list = columnCells[index];
      if (!list) {
        list = [];
        columnCells[index] = list;
      }
      list.push(cell);
    }
    if (!active[index] || cell.y > topCells[index].y) {
      if (!active[index]) activeCount += 1;
      active[index] = 1;
      topCells[index] = cell;
      heights[index] = cell.y + 1;
    }
  }
  if (activeCount < 2) return unchanged;
  let current = heights;
  let next = new Float64Array(size * size);
  for (let pass = 0; pass < passes; pass++) {
    next.fill(0);
    for (let z = 0; z < size; z++) {
      for (let x = 0; x < size; x++) {
        const index = z * size + x;
        if (!active[index]) continue;
        let sum = 0;
        let weight = 0;
        for (let oz = -1; oz <= 1; oz++) {
          const nz = z + oz;
          if (nz < 0 || nz >= size) continue;
          for (let ox = -1; ox <= 1; ox++) {
            const nx = x + ox;
            if (nx < 0 || nx >= size) continue;
            const neighbour = nz * size + nx;
            if (!active[neighbour]) continue;
            const w = ox === 0 && oz === 0 ? 4 : (ox === 0 || oz === 0 ? 2 : 1);
            sum += current[neighbour] * w;
            weight += w;
          }
        }
        next[index] = weight > 0 ? sum / weight : current[index];
      }
    }
    const swap = current;
    current = next;
    next = swap;
  }
  const plans = [];
  for (let z = 0; z < size; z++) {
    for (let x = 0; x < size; x++) {
      const index = z * size + x;
      if (!active[index]) continue;
      const top = topCells[index];
      const oldHeight = top.y + 1;
      const targetHeight = Math.max(1, Math.round(current[index]));
      if (targetHeight === oldHeight) continue;
      if (maskActive) {
        if (targetHeight < oldHeight) {
          const list = columnCells[index] || [top];
          let blocked = false;
          for (const cell of list) {
            if (cell.y < targetHeight) continue;
            if (!blockMaskAllowsNormalized(maskState, cellBlockValue(volume, cell))) {
              blocked = true;
              break;
            }
          }
          if (blocked) continue;
        } else if (!blockMaskAllowsNormalized(maskState, VOXEL_MASK_AIR)) {
          // Raising fills empty cells; if air is protected the column stays put.
          continue;
        }
      }
      plans.push({
        key: packKey(cx + x - R, 0, cz + z - R),
        x: cx + x - R,
        z: cz + z - R,
        oldHeight,
        targetHeight,
        top,
      });
    }
  }
  if (!plans.length) return unchanged;
  const planByColumn = new Map(plans.map((plan) => [plan.key, plan]));
  const kept = [];
  const touched = [];
  let faces = volume.faces;
  let facesCloned = false;
  for (const cell of cells) {
    const plan = planByColumn.get(packKey(cell.x, 0, cell.z));
    if (plan && plan.targetHeight < plan.oldHeight && cell.y >= plan.targetHeight) {
      touched.push([cell.x, cell.y, cell.z]);
      if (faces) {
        const faceKey = cellKey(cell.x, cell.y, cell.z);
        if (faceKey in faces) {
          if (!facesCloned) {
            faces = { ...faces };
            facesCloned = true;
          }
          delete faces[faceKey];
        }
      }
      continue;
    }
    kept.push(cell);
  }
  const additions = [];
  for (const plan of plans) {
    if (plan.targetHeight <= plan.oldHeight) continue;
    for (let y = plan.oldHeight; y < plan.targetHeight; y++) {
      const added = { x: plan.x, y, z: plan.z, c: plan.top.c };
      const shape = storeVoxelShape(plan.top.s);
      if (shape) added.s = shape;
      additions.push(added);
      touched.push([plan.x, y, plan.z]);
    }
  }
  const merged = additions.length ? mergeSortedCells(kept, sortedCells(additions)) : kept;
  const out = { ...volume, cells: merged };
  if (facesCloned) out.faces = faces;
  recordEditInfo(out, volume, {
    cells: touched,
    mixed: plans.some((plan) => plan.top.s && plan.top.s !== 'cube'),
  });
  return { volume: out, localOffset: [0, 0, 0], shift: [0, 0, 0], changed: true };
}

/**
 * Paint existing cells: recolor (index or hex), change block shape (preserving
 * color), or override one face with a hex colour.
 */
export function paintVoxelCells(volume, cells, {
  color = null,
  shape = null,
  face = null,
  faceColor = null,
  mask = null,
} = {}) {
  if (!cells || !cells.length) return { volume, localOffset: [0, 0, 0], changed: false };
  if (mask) {
    cells = filterVoxelCellsByMask(volume, cells, mask);
    if (!cells.length) return { volume, localOffset: [0, 0, 0], changed: false };
  }
  let working = volume;
  let colorIndex = null;
  if (color != null) {
    if (typeof color === 'string') {
      const added = addVoxelPaletteColor(working, color);
      working = added.volume;
      colorIndex = added.index;
    } else if (Number.isInteger(color)) {
      colorIndex = color;
    }
  }
  const shapeStored = shape != null ? storeVoxelShape(normalizeVoxelShape(shape)) : null;
  const shapeRequested = shape != null;
  const faceHex = faceColor != null ? normalizeVoxelPaletteValue(faceColor, '#ffffff') : null;
  const targets = new Map();
  for (const cell of cells) {
    const x = Math.trunc(Number(Array.isArray(cell) ? cell[0] : cell.x) || 0);
    const y = Math.trunc(Number(Array.isArray(cell) ? cell[1] : cell.y) || 0);
    const z = Math.trunc(Number(Array.isArray(cell) ? cell[2] : cell.z) || 0);
    const key = packKey(x, y, z);
    if (!targets.has(key)) targets.set(key, { x, y, z });
  }
  if (targets.size <= 64) {
    const sourceCells = working.cells || [];
    const nextCells = sourceCells.slice();
    const touched = [];
    let faces = working.faces;
    let facesCloned = false;
    let changed = working !== volume;
    for (const target of targets.values()) {
      const index = lowerBoundCell(sourceCells, target.x, target.y, target.z);
      const cell = sourceCells[index];
      if (!cell || cell.x !== target.x || cell.y !== target.y || cell.z !== target.z) continue;
      let next = cell;
      if (colorIndex != null && next.c !== colorIndex) {
        if (next === cell) next = { ...cell };
        next.c = colorIndex;
        delete next.f;
        changed = true;
      }
      if (shapeRequested) {
        const nextShape = shapeStored || 'cube';
        if ((next.s || 'cube') !== nextShape) {
          if (next === cell) next = { ...cell };
          if (shapeStored) next.s = shapeStored;
          else delete next.s;
          if (nextShape !== 'cube') delete next.f;
          changed = true;
        }
      }
      let cellTouched = next !== cell;
      if (face && faceHex) {
        if (!facesCloned) {
          faces = faces ? { ...faces } : {};
          facesCloned = true;
        }
        const key = cellKey(target.x, target.y, target.z);
        const previous = faces[key] && typeof faces[key] === 'object' ? faces[key] : {};
        faces[key] = { ...previous, [face]: faceHex };
        changed = true;
        cellTouched = true;
      }
      if (next !== cell) nextCells[index] = next;
      if (cellTouched) touched.push([target.x, target.y, target.z]);
    }
    if (!changed) return { volume, localOffset: [0, 0, 0], changed: false };
    const out = { ...working, cells: nextCells };
    if (facesCloned) out.faces = faces;
    recordEditInfo(out, volume, {
      cells: touched,
      mixed: Boolean(shapeRequested && shapeStored && shapeStored !== 'cube'),
    });
    return { volume: out, localOffset: [0, 0, 0], changed: true };
  }
  const nextCells = [];
  const touched = [];
  let faces = working.faces;
  let facesCloned = false;
  let changed = working !== volume;
  for (const cell of working.cells || []) {
    if (!targets.has(packKey(cell.x, cell.y, cell.z))) {
      nextCells.push(cell);
      continue;
    }
    let next = cell;
    if (colorIndex != null && next.c !== colorIndex) {
      if (next === cell) next = { ...cell };
      next.c = colorIndex;
      delete next.f;
      changed = true;
    }
    if (shapeRequested) {
      const nextShape = shapeStored || 'cube';
      if ((next.s || 'cube') !== nextShape) {
        if (next === cell) next = { ...cell };
        if (shapeStored) next.s = shapeStored;
        else delete next.s;
        if (nextShape !== 'cube') delete next.f;
        changed = true;
      }
    }
    nextCells.push(next);
    let cellTouched = next !== cell;
    if (face && faceHex) {
      if (!facesCloned) {
        faces = faces ? { ...faces } : {};
        facesCloned = true;
      }
      const key = cellKey(cell.x, cell.y, cell.z);
      const previous = faces[key] && typeof faces[key] === 'object' ? faces[key] : {};
      faces[key] = { ...previous, [face]: faceHex };
      changed = true;
      cellTouched = true;
    }
    if (cellTouched) touched.push([cell.x, cell.y, cell.z]);
  }
  if (!changed) return { volume, localOffset: [0, 0, 0], changed: false };
  const out = { ...working, cells: nextCells };
  if (facesCloned) out.faces = faces;
  recordEditInfo(out, volume, {
    cells: touched,
    mixed: Boolean(shapeRequested && shapeStored && shapeStored !== 'cube'),
  });
  return { volume: out, localOffset: [0, 0, 0], changed: true };
}

/** Clone a volume without retaining shared cell/palette/face references. */
export function cloneVoxelVolume(volume) {
  if (!volume) return volume;
  return {
    ...volume,
    dimensions: (volume.dimensions || [0, 0, 0]).slice(),
    palette: (volume.palette || []).slice(),
    cells: sortedCells((volume.cells || []).map(cloneCell)),
    faces: volume.faces && typeof volume.faces === 'object' ? JSON.parse(JSON.stringify(volume.faces)) : volume.faces,
  };
}

// --- Brush, shape and stroke generators ------------------------------------

function sortStrokeCells(cells) {
  const seen = new Set();
  const out = [];
  for (const cell of cells) {
    const key = cellKey(cell[0], cell[1], cell[2]);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ x: cell[0], y: cell[1], z: cell[2] });
  }
  return out;
}

/** Cells covered by a brush placed at an integer cell coordinate. */
export function brushCells(center, {
  shape = 'single',
  radius = 0,
  axis = 'y',
} = {}) {
  const cx = Math.trunc(Number(center?.[0]) || 0);
  const cy = Math.trunc(Number(center?.[1]) || 0);
  const cz = Math.trunc(Number(center?.[2]) || 0);
  const r = Math.max(0, Math.min(MAX_BRUSH_RADIUS, Math.trunc(Number(radius) || 0)));
  if (shape === 'single' || r === 0) return [{ x: cx, y: cy, z: cz }];
  const cells = [];
  if (shape === 'sphere' || shape === 'cylinder') {
    const radiusLimit = (r + 0.5) * (r + 0.5) + 1e-9;
    for (let dy = -r; dy <= r; dy++) {
      for (let dz = -r; dz <= r; dz++) {
        for (let dx = -r; dx <= r; dx++) {
          if (shape === 'sphere') {
            if (dx * dx + dy * dy + dz * dz > radiusLimit) continue;
          } else if (axis === 'x') {
            if (dy * dy + dz * dz > radiusLimit) continue;
            if (Math.abs(dx) > r) continue;
          } else if (axis === 'z') {
            if (dx * dx + dy * dy > radiusLimit) continue;
            if (Math.abs(dz) > r) continue;
          } else {
            if (dx * dx + dz * dz > radiusLimit) continue;
            if (Math.abs(dy) > r) continue;
          }
          cells.push([cx + dx, cy + dy, cz + dz]);
        }
      }
    }
    return sortStrokeCells(cells);
  }
  if (shape === 'diamond') {
    for (let dy = -r; dy <= r; dy++) {
      for (let dz = -r; dz <= r; dz++) {
        for (let dx = -r; dx <= r; dx++) {
          if (Math.abs(dx) + Math.abs(dy) + Math.abs(dz) > r) continue;
          cells.push([cx + dx, cy + dy, cz + dz]);
        }
      }
    }
    return sortStrokeCells(cells);
  }
  // Cube brush (also the fallback).
  for (let dy = -r; dy <= r; dy++) {
    for (let dz = -r; dz <= r; dz++) {
      for (let dx = -r; dx <= r; dx++) cells.push([cx + dx, cy + dy, cz + dz]);
    }
  }
  return sortStrokeCells(cells);
}

/** All cells in an inclusive axis-aligned box. */
export function boxRegionCells(a, b) {
  const x0 = Math.min(Math.trunc(a[0]), Math.trunc(b[0]));
  const y0 = Math.min(Math.trunc(a[1]), Math.trunc(b[1]));
  const z0 = Math.min(Math.trunc(a[2]), Math.trunc(b[2]));
  const x1 = Math.max(Math.trunc(a[0]), Math.trunc(b[0]));
  const y1 = Math.max(Math.trunc(a[1]), Math.trunc(b[1]));
  const z1 = Math.max(Math.trunc(a[2]), Math.trunc(b[2]));
  const count = (x1 - x0 + 1) * (y1 - y0 + 1) * (z1 - z0 + 1);
  if (count > 65536) throw new Error('shape region is larger than 65k cells');
  const cells = [];
  for (let z = z0; z <= z1; z++) {
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) cells.push([x, y, z]);
    }
  }
  return cells;
}

/** Box shape modes: fill, hollow (shell), walls (no floor/ceiling). */
export function boxShapeCells(a, b, mode = 'fill') {
  const all = boxRegionCells(a, b);
  if (mode === 'fill') return all.map((cell) => ({ x: cell[0], y: cell[1], z: cell[2] }));
  const min = [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.min(a[2], b[2])];
  const max = [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.max(a[2], b[2])];
  return all.filter(([x, y, z]) => {
    const onX = x === min[0] || x === max[0];
    const onY = y === min[1] || y === max[1];
    const onZ = z === min[2] || z === max[2];
    if (mode === 'walls') return onX || onZ;
    return onX || onY || onZ;
  }).map((cell) => ({ x: cell[0], y: cell[1], z: cell[2] }));
}

/**
 * Fill cells inside an inclusive selection box. `solid` fills the interior,
 * `walls` fills all six bounding faces, and `custom` fills only the named
 * faces (keys -x/+x/-y/+y/-z/+z). Returns null when the operation exceeds the
 * cell budget so a huge selection cannot freeze the editor.
 */
export function selectionFillCells(a, b, { mode = 'solid', walls = null, maxCells = 262144 } = {}) {
  const x0 = Math.min(Math.trunc(a[0]), Math.trunc(b[0]));
  const y0 = Math.min(Math.trunc(a[1]), Math.trunc(b[1]));
  const z0 = Math.min(Math.trunc(a[2]), Math.trunc(b[2]));
  const x1 = Math.max(Math.trunc(a[0]), Math.trunc(b[0]));
  const y1 = Math.max(Math.trunc(a[1]), Math.trunc(b[1]));
  const z1 = Math.max(Math.trunc(a[2]), Math.trunc(b[2]));
  const dx = x1 - x0 + 1;
  const dy = y1 - y0 + 1;
  const dz = z1 - z0 + 1;
  if (mode === 'solid') {
    if (dx * dy * dz > maxCells) return null;
    const cells = [];
    for (let z = z0; z <= z1; z++) {
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) cells.push({ x, y, z });
      }
    }
    return cells;
  }
  const pick = walls && typeof walls === 'object' ? walls : null;
  const custom = mode === 'custom' && pick;
  const useMinX = custom ? Boolean(pick['-x']) : true;
  const useMaxX = custom ? Boolean(pick['+x']) : true;
  const useMinY = custom ? Boolean(pick['-y']) : true;
  const useMaxY = custom ? Boolean(pick['+y']) : true;
  const useMinZ = custom ? Boolean(pick['-z']) : true;
  const useMaxZ = custom ? Boolean(pick['+z']) : true;
  if (!useMinX && !useMaxX && !useMinY && !useMaxY && !useMinZ && !useMaxZ) return [];
  const cells = [];
  for (let z = z0; z <= z1; z++) {
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const hit = (useMinX && x === x0) || (useMaxX && x === x1)
          || (useMinY && y === y0) || (useMaxY && y === y1)
          || (useMinZ && z === z0) || (useMaxZ && z === z1);
        if (!hit) continue;
        cells.push({ x, y, z });
        if (cells.length > maxCells) return null;
      }
    }
  }
  return cells;
}

function shapeBoundsFromPair(a, b) {
  const x0 = Math.min(Math.trunc(a[0]), Math.trunc(b[0]));
  const y0 = Math.min(Math.trunc(a[1]), Math.trunc(b[1]));
  const z0 = Math.min(Math.trunc(a[2]), Math.trunc(b[2]));
  const x1 = Math.max(Math.trunc(a[0]), Math.trunc(b[0]));
  const y1 = Math.max(Math.trunc(a[1]), Math.trunc(b[1]));
  const z1 = Math.max(Math.trunc(a[2]), Math.trunc(b[2]));
  const size = [x1 - x0 + 1, y1 - y0 + 1, z1 - z0 + 1];
  if (size[0] * size[1] * size[2] > 65536) {
    throw new Error('shape region is larger than 65k cells');
  }
  return {
    min: [x0, y0, z0],
    max: [x1, y1, z1],
    size,
    center: [x0 + (size[0] - 1) / 2, y0 + (size[1] - 1) / 2, z0 + (size[2] - 1) / 2],
    radii: [size[0] / 2, size[1] / 2, size[2] / 2],
  };
}

/** Sphere/ellipsoid cells filling the inclusive corner bounds. */
export function sphereBoundsCells(a, b) {
  const bounds = shapeBoundsFromPair(a, b);
  const { min, max, center, radii } = bounds;
  const cells = [];
  const limit = 1 + 1e-9;
  for (let z = min[2]; z <= max[2]; z++) {
    const nz = (z - center[2]) / radii[2];
    for (let y = min[1]; y <= max[1]; y++) {
      const ny = (y - center[1]) / radii[1];
      for (let x = min[0]; x <= max[0]; x++) {
        const nx = (x - center[0]) / radii[0];
        if (nx * nx + ny * ny + nz * nz <= limit) cells.push({ x, y, z });
      }
    }
  }
  return cells;
}

/** Cylinder cells filling the inclusive corner bounds along `axis`. */
export function cylinderBoundsCells(a, b, axis = 'y') {
  const bounds = shapeBoundsFromPair(a, b);
  const { min, max, center, radii } = bounds;
  const cells = [];
  const limit = 1 + 1e-9;
  for (let z = min[2]; z <= max[2]; z++) {
    for (let y = min[1]; y <= max[1]; y++) {
      for (let x = min[0]; x <= max[0]; x++) {
        let n1;
        let n2;
        if (axis === 'x') {
          n1 = (y - center[1]) / radii[1];
          n2 = (z - center[2]) / radii[2];
        } else if (axis === 'z') {
          n1 = (x - center[0]) / radii[0];
          n2 = (y - center[1]) / radii[1];
        } else {
          n1 = (x - center[0]) / radii[0];
          n2 = (z - center[2]) / radii[2];
        }
        if (n1 * n1 + n2 * n2 <= limit) cells.push({ x, y, z });
      }
    }
  }
  return cells;
}

/** Sphere/ellipsoid cells around an integer centre. */
export function sphereShapeCells(center, radius) {
  const r = Math.max(0, Math.min(MAX_BRUSH_RADIUS, Math.ceil(Number(radius) || 0)));
  return brushCells(center, { shape: 'sphere', radius: r });
}

/** Cylinder cells; base is the minimum cell along `axis`. */
export function cylinderShapeCells(base, radius, height, axis = 'y') {
  const r = Math.max(0, Math.min(MAX_BRUSH_RADIUS, Math.trunc(Number(radius) || 0)));
  const h = Math.max(1, Math.min(MAX_EDIT_DIMENSION, Math.trunc(Number(height) || 1)));
  const origin = [Math.trunc(base[0]), Math.trunc(base[1]), Math.trunc(base[2])];
  const limit = (r + 0.5) * (r + 0.5) + 1e-9;
  const cells = [];
  for (let a = 0; a < h; a++) {
    for (let db = -r; db <= r; db++) {
      for (let dc = -r; dc <= r; dc++) {
        if (db * db + dc * dc > limit) continue;
        if (axis === 'x') cells.push([origin[0] + a, origin[1] + db, origin[2] + dc]);
        else if (axis === 'z') cells.push([origin[0] + db, origin[1] + dc, origin[2] + a]);
        else cells.push([origin[0] + db, origin[1] + a, origin[2] + dc]);
      }
    }
  }
  return sortStrokeCells(cells);
}

/** Voxelised line between two cells (inclusive). */
export function lineCells(a, b) {
  const p0 = [Math.trunc(a[0]), Math.trunc(a[1]), Math.trunc(a[2])];
  const p1 = [Math.trunc(b[0]), Math.trunc(b[1]), Math.trunc(b[2])];
  const delta = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]];
  const steps = Math.max(1, Math.abs(delta[0]), Math.abs(delta[1]), Math.abs(delta[2]));
  const cells = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    cells.push([
      Math.round(p0[0] + delta[0] * t),
      Math.round(p0[1] + delta[1] * t),
      Math.round(p0[2] + delta[2] * t),
    ]);
  }
  return sortStrokeCells(cells);
}

/** Interpolate brush centre cells between two pointer hits, avoiding gaps. */
export function interpolateStrokeCells(from, to) {
  return lineCells(from, to);
}

// --- Selection and clipboard -------------------------------------------------

export function selectionBounds(cells) {
  return volumeBoundsOfCells((cells || []).map((cell) => ({
    x: Math.trunc(Array.isArray(cell) ? cell[0] : cell.x),
    y: Math.trunc(Array.isArray(cell) ? cell[1] : cell.y),
    z: Math.trunc(Array.isArray(cell) ? cell[2] : cell.z),
  })));
}

export function wandSelectionCells(volume, start) {
  if (!volume?.cells?.length) return [];
  const map = new Map(volume.cells.map((cell) => [cellKey(cell.x, cell.y, cell.z), cell]));
  const origin = map.get(cellKey(start[0], start[1], start[2]));
  if (!origin) return [];
  const colour = origin.c;
  const seen = new Set();
  const queue = [[origin.x, origin.y, origin.z]];
  seen.add(cellKey(origin.x, origin.y, origin.z));
  const out = [];
  for (let cursor = 0; cursor < queue.length; cursor++) {
    const [x, y, z] = queue[cursor];
    const cell = map.get(cellKey(x, y, z));
    if (cell) out.push({ x, y, z });
    for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) {
      const key = cellKey(x + dx, y + dy, z + dz);
      if (seen.has(key)) continue;
      const next = map.get(key);
      if (!next || next.c !== colour) continue;
      seen.add(key);
      queue.push([next.x, next.y, next.z]);
    }
  }
  return sortedCells(out);
}

/** Snapshot selected cells with palette colours and face overrides. */
export function copyVoxelSelection(volume, cells) {
  const bounds = selectionBounds(cells);
  if (!bounds) return null;
  const wanted = new Set(cells.map((cell) => cellKey(
    Math.trunc(Array.isArray(cell) ? cell[0] : cell.x),
    Math.trunc(Array.isArray(cell) ? cell[1] : cell.y),
    Math.trunc(Array.isArray(cell) ? cell[2] : cell.z),
  )));
  const map = new Map((volume.cells || []).map((cell) => [cellKey(cell.x, cell.y, cell.z), cell]));
  const entries = [];
  const faces = volume.faces && typeof volume.faces === 'object' ? volume.faces : null;
  for (const key of wanted) {
    const cell = map.get(key);
    if (!cell) continue;
    const entry = {
      dx: cell.x - bounds.min[0],
      dy: cell.y - bounds.min[1],
      dz: cell.z - bounds.min[2],
      color: normalizeVoxelPaletteValue(volume.palette?.[cell.c] || '#ffffff'),
    };
    const shape = storeVoxelShape(voxelShapeCode(cell));
    if (shape) entry.shape = shape;
    if (Number(cell.f) > 0) entry.flow = Math.min(7, Math.trunc(Number(cell.f)));
    if (faces && faces[key] && typeof faces[key] === 'object') entry.faces = { ...faces[key] };
    entries.push(entry);
  }
  if (!entries.length) return null;
  return {
    size: [
      bounds.max[0] - bounds.min[0] + 1,
      bounds.max[1] - bounds.min[1] + 1,
      bounds.max[2] - bounds.min[2] + 1,
    ],
    cells: entries,
  };
}

/** Paste clipboard entries at a target origin, preserving colours/shapes. */
export function pasteVoxelClipboard(volume, clipboard, target = [0, 0, 0], {
  onlyEmpty = false,
  replace = true,
  mask = null,
} = {}) {
  if (!clipboard?.cells?.length) return { volume, localOffset: [0, 0, 0], shift: [0, 0, 0], changed: false };
  let working = volume;
  const paletteCache = new Map();
  let entries = clipboard.cells;
  let coordinates = entries.map((entry) => [
    Math.trunc(target[0]) + entry.dx,
    Math.trunc(target[1]) + entry.dy,
    Math.trunc(target[2]) + entry.dz,
  ]);
  const maskState = mask ? normalizeVoxelBlockMask(mask) : null;
  if (maskState && maskState.mode !== 'off' && maskState.blocks.length) {
    const lookup = cellLookupForMask(volume, coordinates.length);
    const keepEntries = [];
    const keepCoordinates = [];
    for (let i = 0; i < entries.length; i++) {
      const [x, y, z] = coordinates[i];
      if (!blockMaskAllowsNormalized(maskState, cellBlockValue(volume, lookup(x, y, z)))) continue;
      keepEntries.push(entries[i]);
      keepCoordinates.push(coordinates[i]);
    }
    entries = keepEntries;
    coordinates = keepCoordinates;
    if (!entries.length) return { volume, localOffset: [0, 0, 0], shift: [0, 0, 0], changed: false };
  }
  const grown = growVoxelVolume(working, coordinates);
  working = grown.volume;
  const shift = grown.shift;
  const map = new Map(working.cells.map((cell) => [cellKey(cell.x, cell.y, cell.z), cloneCell(cell)]));
  const operations = [];
  let changed = grown.resized;
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    const coordinate = coordinates[i];
    const x = coordinate[0] + shift[0];
    const y = coordinate[1] + shift[1];
    const z = coordinate[2] + shift[2];
    const key = cellKey(x, y, z);
    if (onlyEmpty && map.has(key)) continue;
    if (!replace && map.has(key)) continue;
    let colorIndex = paletteCache.get(entry.color);
    if (colorIndex == null) {
      const added = addVoxelPaletteColor(working, entry.color || '#ffffff');
      working = added.volume;
      colorIndex = added.index;
      paletteCache.set(entry.color, colorIndex);
    }
    const next = { x, y, z, c: colorIndex };
    const shape = storeVoxelShape(entry.shape);
    if (shape) next.s = shape;
    if (Number(entry.flow) > 0) next.f = Math.min(7, Math.trunc(Number(entry.flow)));
    map.set(key, next);
    if (entry.faces) operations.push({ faceKey: key, faceName: null, facesValue: entry.faces });
    changed = true;
  }
  if (!changed) {
    if (grown.resized) recordEditInfo(working, volume, { all: true });
    return { volume: grown.resized ? working : volume, localOffset: grown.localOffset, shift: grown.shift, changed: grown.resized };
  }
  let result = finalizeFromMap(working, map);
  const faceInserts = operations.filter((operation) => operation.facesValue);
  if (faceInserts.length) {
    const faces = result.faces && typeof result.faces === 'object' ? { ...result.faces } : {};
    for (const operation of faceInserts) faces[operation.faceKey] = { ...operation.facesValue };
    result = { ...result, faces };
  }
  recordEditInfo(result, volume, { all: true });
  return { volume: result, localOffset: grown.localOffset, shift: grown.shift, changed: true };
}

function mapClipboardShape(shape, dirMap) {
  const code = normalizeVoxelShape(shape);
  const slope = shapeSlopeInfo(code);
  if (!slope) return code;
  return `slope:${dirMap[slope.dir] || slope.dir}:${slope.quarters}`;
}

/** Transform a clipboard: rotateY quarter turns, flip X or Z, preserving slopes. */
export function transformVoxelClipboard(clipboard, {
  rotateY = 0,
  flipX = false,
  flipZ = false,
} = {}) {
  if (!clipboard?.cells?.length) return clipboard;
  let cells = clipboard.cells.map((entry) => ({ ...entry, faces: entry.faces ? { ...entry.faces } : undefined }));
  let size = clipboard.size.slice();
  const turns = ((Math.trunc(rotateY / 90) % 4) + 4) % 4;
  for (let turn = 0; turn < turns; turn++) {
    cells = cells.map((entry) => ({
      ...entry,
      dx: size[2] - 1 - entry.dz,
      dz: entry.dx,
      shape: entry.shape ? mapClipboardShape(entry.shape, SHAPE_DIR_ROTATE_90) : entry.shape,
    }));
    size = [size[2], size[1], size[0]];
  }
  if (flipX) {
    cells = cells.map((entry) => ({
      ...entry,
      dx: size[0] - 1 - entry.dx,
      shape: entry.shape ? mapClipboardShape(entry.shape, SHAPE_DIR_FLIP_X) : entry.shape,
    }));
  }
  if (flipZ) {
    cells = cells.map((entry) => ({
      ...entry,
      dz: size[2] - 1 - entry.dz,
      shape: entry.shape ? mapClipboardShape(entry.shape, SHAPE_DIR_FLIP_Z) : entry.shape,
    }));
  }
  return { size, cells };
}

/** Repeat a clipboard along an axis `count` times (including the original). */
export function stackVoxelClipboard(volume, clipboard, {
  axis = 'x',
  count = 1,
  step = null,
  gap = 0,
  offset = [0, 0, 0],
  mask = null,
} = {}) {
  if (!clipboard?.cells?.length) return { volume, localOffset: [0, 0, 0], changed: false };
  const times = Math.max(1, Math.min(64, Math.trunc(Number(count) || 1)));
  const axisIndex = axis === 'x' ? 0 : (axis === 'y' ? 1 : 2);
  const sizeAxis = clipboard.size[axisIndex] + Math.max(0, Math.trunc(Number(gap) || 0));
  const stride = step == null ? sizeAxis : Math.trunc(Number(step) || 0);
  let placements = [];
  for (let index = 0; index < times; index++) {
    const shift = [offset[0] || 0, offset[1] || 0, offset[2] || 0];
    shift[axisIndex] += stride * index;
    for (const entry of clipboard.cells) {
      placements.push({
        entry,
        coordinate: [
          Math.trunc(offset[0] || 0) + entry.dx + (axisIndex === 0 ? stride * index : 0),
          Math.trunc(offset[1] || 0) + entry.dy + (axisIndex === 1 ? stride * index : 0),
          Math.trunc(offset[2] || 0) + entry.dz + (axisIndex === 2 ? stride * index : 0),
        ],
      });
    }
  }
  const maskState = mask ? normalizeVoxelBlockMask(mask) : null;
  if (maskState && maskState.mode !== 'off' && maskState.blocks.length) {
    const lookup = cellLookupForMask(volume, placements.length);
    placements = placements.filter((placement) => {
      const [x, y, z] = placement.coordinate;
      return blockMaskAllowsNormalized(maskState, cellBlockValue(volume, lookup(x, y, z)));
    });
    if (!placements.length) return { volume, localOffset: [0, 0, 0], changed: false };
  }
  let working = volume;
  const grown = growVoxelVolume(working, placements.map((placement) => placement.coordinate));
  working = grown.volume;
  const cellShift = grown.shift;
  const map = new Map(working.cells.map((cell) => [cellKey(cell.x, cell.y, cell.z), cloneCell(cell)]));
  const paletteCache = new Map();
  let changed = grown.resized;
  for (const placement of placements) {
    const x = placement.coordinate[0] + cellShift[0];
    const y = placement.coordinate[1] + cellShift[1];
    const z = placement.coordinate[2] + cellShift[2];
    let colorIndex = paletteCache.get(placement.entry.color);
    if (colorIndex == null) {
      const added = addVoxelPaletteColor(working, placement.entry.color || '#ffffff');
      working = added.volume;
      colorIndex = added.index;
      paletteCache.set(placement.entry.color, colorIndex);
    }
    const next = { x, y, z, c: colorIndex };
    const shape = storeVoxelShape(placement.entry.shape);
    if (shape) next.s = shape;
    if (Number(placement.entry.flow) > 0) next.f = Math.min(7, Math.trunc(Number(placement.entry.flow)));
    map.set(cellKey(x, y, z), next);
    changed = true;
  }
  const stacked = finalizeFromMap(working, map, placements.map((placement) => ({
    faceKey: cellKey(placement.coordinate[0] + cellShift[0], placement.coordinate[1] + cellShift[1], placement.coordinate[2] + cellShift[2]),
    faceName: null,
    facesValue: placement.entry.faces || null,
  })));
  if (changed) recordEditInfo(stacked, volume, { all: true });
  return {
    volume: stacked,
    localOffset: grown.localOffset,
    shift: grown.shift,
    changed,
  };
}

/** Replace every selected cell's palette index with another existing colour. */
export function replaceVoxelColor(volume, cells, toColor, { mask = null } = {}) {
  if (!cells?.length) return { volume, localOffset: [0, 0, 0], changed: false };
  if (mask) {
    cells = filterVoxelCellsByMask(volume, cells, mask);
    if (!cells.length) return { volume, localOffset: [0, 0, 0], changed: false };
  }
  let working = volume;
  let colorIndex;
  if (typeof toColor === 'string') {
    const added = addVoxelPaletteColor(working, toColor);
    working = added.volume;
    colorIndex = added.index;
  } else {
    colorIndex = Math.trunc(Number(toColor) || 0);
  }
  const map = new Map(working.cells.map((cell) => [cellKey(cell.x, cell.y, cell.z), cloneCell(cell)]));
  let changed = working !== volume;
  for (const cell of cells) {
    const key = cellKey(
      Math.trunc(Array.isArray(cell) ? cell[0] : cell.x),
      Math.trunc(Array.isArray(cell) ? cell[1] : cell.y),
      Math.trunc(Array.isArray(cell) ? cell[2] : cell.z),
    );
    const existing = map.get(key);
    if (!existing || existing.c === colorIndex) continue;
    existing.c = colorIndex;
    changed = true;
  }
  if (!changed) return { volume, localOffset: [0, 0, 0], changed: false };
  const out = finalizeFromMap(working, map);
  recordEditInfo(out, volume, { all: true });
  return { volume: out, localOffset: [0, 0, 0], changed: true };
}

// --- Stable content digest for editor history -------------------------------

const digestCache = new WeakMap();

/** Canonical content digest cached per immutable volume object identity. */
export function voxelVolumeDigest(volume) {
  if (!volume || typeof volume !== 'object') return '';
  const cached = digestCache.get(volume);
  if (cached != null) return cached;
  // Compact 64-bit-ish content hash instead of a full serialized cell string:
  // history snapshots retain volumes, so a multi-megabyte string per undo step
  // was both slow to build and a memory leak on large voxel levels. The cell
  // loop inlines the FNV-style mixing to avoid ~500k function calls.
  let h1 = 2166136261;
  let h2 = 2246822519;
  const mix = (value) => {
    const v = value >>> 0;
    h1 = Math.imul(h1 ^ v, 16777619) >>> 0;
    h2 = Math.imul(h2 ^ (v + 0x9e3779b9), 0x85ebca6b) >>> 0;
  };
  const mixText = (text) => {
    if (!text) { mix(0); return; }
    const str = String(text);
    for (let i = 0; i < str.length; i++) mix(str.charCodeAt(i) + i);
    mix(str.length);
  };
  const dims = volume.dimensions || [];
  mix(dims.length);
  for (const value of dims) mix(Number(value) || 0);
  mixText(String(volume.cellSize ?? 1));
  const palette = volume.palette || [];
  mix(palette.length);
  for (const entry of palette) mixText(entry);
  const cells = volume.cells || [];
  mix(cells.length);
  for (let i = 0; i < cells.length; i++) {
    const cell = cells[i];
    let v = (cell.x + 4096) >>> 0;
    h1 = Math.imul(h1 ^ v, 16777619) >>> 0;
    h2 = Math.imul(h2 ^ (v + 0x9e3779b9), 0x85ebca6b) >>> 0;
    v = (cell.y + 4096) >>> 0;
    h1 = Math.imul(h1 ^ v, 16777619) >>> 0;
    h2 = Math.imul(h2 ^ (v + 0x9e3779b9), 0x85ebca6b) >>> 0;
    v = (cell.z + 4096) >>> 0;
    h1 = Math.imul(h1 ^ v, 16777619) >>> 0;
    h2 = Math.imul(h2 ^ (v + 0x9e3779b9), 0x85ebca6b) >>> 0;
    v = (cell.c + 1) >>> 0;
    h1 = Math.imul(h1 ^ v, 16777619) >>> 0;
    h2 = Math.imul(h2 ^ (v + 0x9e3779b9), 0x85ebca6b) >>> 0;
    const shape = cell.s ? String(cell.s) : '';
    if (shape) {
      for (let j = 0; j < shape.length; j++) {
        v = (shape.charCodeAt(j) + j) >>> 0;
        h1 = Math.imul(h1 ^ v, 16777619) >>> 0;
        h2 = Math.imul(h2 ^ (v + 0x9e3779b9), 0x85ebca6b) >>> 0;
      }
      v = shape.length >>> 0;
    } else {
      v = 0;
    }
    h1 = Math.imul(h1 ^ v, 16777619) >>> 0;
    h2 = Math.imul(h2 ^ (v + 0x9e3779b9), 0x85ebca6b) >>> 0;
    v = Math.trunc(Number(cell.f) || 0) >>> 0;
    h1 = Math.imul(h1 ^ v, 16777619) >>> 0;
    h2 = Math.imul(h2 ^ (v + 0x9e3779b9), 0x85ebca6b) >>> 0;
  }
  if (volume.faces && typeof volume.faces === 'object') mixText(JSON.stringify(volume.faces));
  else mix(0);
  const digest = `${dims.join('x')}|${cells.length}|${h1.toString(36)}${h2.toString(36)}`;
  digestCache.set(volume, digest);
  return digest;
}

/** Bounds of a volume in world/local mesh space, used for studio framing. */
export function voxelLocalBounds(volume) {
  const dims = volume?.dimensions || [0, 0, 0];
  const cell = Math.max(1e-6, Number(volume?.cellSize) || 1);
  return [
    [-dims[0] / 2 * cell, -dims[1] / 2 * cell, -dims[2] / 2 * cell],
    [dims[0] / 2 * cell, dims[1] / 2 * cell, dims[2] / 2 * cell],
  ];
}
