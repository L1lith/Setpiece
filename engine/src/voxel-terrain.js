// Terrain generation plugin contract and deterministic noise toolkit.
//
// A terrain plugin is a plain JS object (or a factory returning one) with an
// id, display metadata, parameter descriptors and a generate(ctx) function.
// This module validates descriptors, coerces parameters, supplies seeded noise
// helpers and turns the plugin's cell output into an immutable voxel volume.
// No DOM, project state or renderer code lives here so Node checks and future
// game runtimes evaluate terrain identically to the editor.

import { normalizeVoxelPaletteValue } from './voxel-blocks.js';
import { storeVoxelShape } from './voxel-shapes.js';

export const TERRAIN_PLUGIN_API_VERSION = 1;
export const TERRAIN_MAX_DIMENSION = 512;
// A 256×64×256 grid is 4.19M cells and produces ~2.4M solid cells (~0.8 s
// plugin time, ~250 MB JS heap); 160×64×160 (1.64M grid, ~0.9M cells) meshes
// in ~0.5 s in Node. The previous 2M-grid / 1M-output caps rejected ordinary
// 192–256-wide regions, so the grid cap is raised to 16M and output to 4M;
// dimensions stay capped at 512 per axis and larger grids still fail clearly.
export const TERRAIN_MAX_GRID_CELLS = 16_000_000;
export const TERRAIN_MAX_OUTPUT_CELLS = 4_000_000;
export const TERRAIN_MAX_ORIGIN = 1_000_000;
export const TERRAIN_PREVIEW_MAX_SAMPLES = 128;
export const TERRAIN_DEFAULT_DIMENSIONS = Object.freeze([64, 40, 64]);
export const TERRAIN_PARAMETER_TYPES = Object.freeze(['number', 'range', 'select', 'checkbox', 'color', 'text']);

// Built-in block ids verified against app/voxel-blocks/base/vanilla.json. A
// plugin may return any block id or flat #rrggbb colour; these constants just
// keep the default plugins readable and typo-free.
export const TERRAIN_BLOCKS = Object.freeze({
  bedrock: 'minecraft:bedrock',
  stone: 'minecraft:stone',
  andesite: 'minecraft:andesite',
  granite: 'minecraft:granite',
  diorite: 'minecraft:diorite',
  dirt: 'minecraft:dirt',
  coarseDirt: 'minecraft:coarse_dirt',
  grass: 'minecraft:grass_block',
  shortGrass: 'minecraft:short_grass',
  sand: 'minecraft:sand',
  redSand: 'minecraft:red_sand',
  gravel: 'minecraft:gravel',
  clay: 'minecraft:clay',
  water: 'minecraft:water',
  ice: 'minecraft:ice',
  packedIce: 'minecraft:packed_ice',
  snow: 'minecraft:snow_block',
  oakLog: 'minecraft:oak_log',
  oakLeaves: 'minecraft:oak_leaves',
  moss: 'minecraft:moss_block',
  terracotta: 'minecraft:terracotta',
  whiteTerracotta: 'minecraft:white_terracotta',
  yellowTerracotta: 'minecraft:yellow_terracotta',
  orangeTerracotta: 'minecraft:orange_terracotta',
  brownTerracotta: 'minecraft:brown_terracotta',
  redTerracotta: 'minecraft:red_terracotta',
  lightGrayTerracotta: 'minecraft:light_gray_terracotta',
});

const UINT32 = 0xffffffff;
const INV_UINT32 = 1 / 4294967296;

export function clampNumber(value, min, max) {
  return value < min ? min : value > max ? max : value;
}

export function lerpNumber(a, b, t) {
  return a + (b - a) * t;
}

export function smoothstepNumber(edge0, edge1, value) {
  if (edge0 === edge1) return value < edge0 ? 0 : 1;
  const t = clampNumber((value - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

export function normalizeTerrainSeed(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 0;
  return Math.trunc(number) >>> 0;
}

/** Normalize a world-space terrain origin (centre of the generated volume). */
export function normalizeTerrainOrigin(origin, fallback = [0, 0, 0]) {
  const source = Array.isArray(origin) ? origin : fallback;
  return [0, 1, 2].map((axis) => {
    const number = Math.trunc(Number(source?.[axis]));
    if (!Number.isFinite(number)) return fallback[axis] || 0;
    return clampNumber(number, -TERRAIN_MAX_ORIGIN, TERRAIN_MAX_ORIGIN);
  });
}

function mix32(value) {
  let n = value >>> 0;
  n ^= n >>> 16;
  n = Math.imul(n, 0x7feb352d) >>> 0;
  n ^= n >>> 15;
  n = Math.imul(n, 0x846ca68b) >>> 0;
  n ^= n >>> 16;
  return n >>> 0;
}

function seedForSalt(seed, salt) {
  let mixed = mix32((seed ^ 0x9e3779b9) >>> 0);
  if (typeof salt === 'string') {
    for (let i = 0; i < salt.length; i += 1) {
      mixed = mix32((mixed ^ salt.charCodeAt(i)) >>> 0);
      mixed = Math.imul(mixed, 16777619) >>> 0;
    }
    return mixed;
  }
  const numeric = Number(salt);
  const saltInt = Number.isFinite(numeric) ? Math.trunc(numeric) | 0 : 0;
  return mix32((mixed ^ Math.imul(saltInt + 1, 0x85ebca6b)) >>> 0);
}

function latticeHash(x, y, seed) {
  let h = (seed ^ Math.imul(x | 0, 0x27d4eb2d) ^ Math.imul(y | 0, 0x165667b1)) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0;
  return (h ^ (h >>> 16)) >>> 0;
}

export function hash2(x, y, seed = 0) {
  return latticeHash(Math.floor(x), Math.floor(y), normalizeTerrainSeed(seed)) * INV_UINT32;
}

const GRADIENTS = [
  [1, 0], [0.7071067811865476, 0.7071067811865476],
  [0, 1], [-0.7071067811865476, 0.7071067811865476],
  [-1, 0], [-0.7071067811865476, -0.7071067811865476],
  [0, -1], [0.7071067811865476, -0.7071067811865476],
];

function fade(t) {
  return t * t * t * (t * (t * 6 - 15) + 10);
}

/** Classic 2D gradient (Perlin) noise, approximately [-1, 1]. */
export function perlin2(x, y, seed = 0) {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const s = normalizeTerrainSeed(seed);
  const g00 = GRADIENTS[latticeHash(ix, iy, s) & 7];
  const g10 = GRADIENTS[latticeHash(ix + 1, iy, s) & 7];
  const g01 = GRADIENTS[latticeHash(ix, iy + 1, s) & 7];
  const g11 = GRADIENTS[latticeHash(ix + 1, iy + 1, s) & 7];
  const n00 = g00[0] * fx + g00[1] * fy;
  const n10 = g10[0] * (fx - 1) + g10[1] * fy;
  const n01 = g01[0] * fx + g01[1] * (fy - 1);
  const n11 = g11[0] * (fx - 1) + g11[1] * (fy - 1);
  const u = fade(fx);
  const v = fade(fy);
  const value = lerpNumber(lerpNumber(n00, n10, u), lerpNumber(n01, n11, u), v);
  return clampNumber(value * 1.4142135623730951, -1, 1);
}

/** Smooth lattice value noise, [-1, 1]. */
export function valueNoise2(x, y, seed = 0) {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const s = normalizeTerrainSeed(seed);
  const v00 = latticeHash(ix, iy, s) * INV_UINT32 * 2 - 1;
  const v10 = latticeHash(ix + 1, iy, s) * INV_UINT32 * 2 - 1;
  const v01 = latticeHash(ix, iy + 1, s) * INV_UINT32 * 2 - 1;
  const v11 = latticeHash(ix + 1, iy + 1, s) * INV_UINT32 * 2 - 1;
  const u = fade(fx);
  const v = fade(fy);
  return lerpNumber(lerpNumber(v00, v10, u), lerpNumber(v01, v11, u), v);
}

/**
 * Fractal Brownian motion over perlin2. Coordinates are in arbitrary world
 * units; frequency scales them, lacunarity multiplies frequency per octave and
 * gain multiplies amplitude. Returns approximately [-1, 1].
 */
export function fbm2(x, y, {
  seed = 0,
  octaves = 4,
  frequency = 1,
  lacunarity = 2,
  gain = 0.5,
} = {}) {
  const count = Math.max(1, Math.min(8, Math.trunc(Number(octaves) || 1)));
  const baseFrequency = Number(frequency) > 0 ? Number(frequency) : 1;
  const lac = Number(lacunarity) > 0 ? Number(lacunarity) : 2;
  const persistence = Number.isFinite(Number(gain)) ? clampNumber(Number(gain), 0, 1) : 0.5;
  let amplitude = 1;
  let freq = baseFrequency;
  let sum = 0;
  let norm = 0;
  for (let octave = 0; octave < count; octave += 1) {
    sum += perlin2(x * freq, y * freq, seedForSalt(seed, octave * 131 + 17)) * amplitude;
    norm += amplitude;
    amplitude *= persistence;
    freq *= lac;
  }
  return norm > 0 ? clampNumber(sum / norm, -1, 1) : 0;
}

/** Ridged multifractal over perlin2. Returns [0, 1]; mountain crests are high. */
export function ridged2(x, y, {
  seed = 0,
  octaves = 4,
  frequency = 1,
  lacunarity = 2,
  gain = 0.5,
} = {}) {
  const count = Math.max(1, Math.min(8, Math.trunc(Number(octaves) || 1)));
  const baseFrequency = Number(frequency) > 0 ? Number(frequency) : 1;
  const lac = Number(lacunarity) > 0 ? Number(lacunarity) : 2;
  const persistence = Number.isFinite(Number(gain)) ? clampNumber(Number(gain), 0, 1) : 0.5;
  let amplitude = 1;
  let freq = baseFrequency;
  let sum = 0;
  let norm = 0;
  for (let octave = 0; octave < count; octave += 1) {
    const n = perlin2(x * freq, y * freq, seedForSalt(seed, octave * 197 + 31));
    const ridge = 1 - Math.abs(n);
    sum += ridge * ridge * amplitude;
    norm += amplitude;
    amplitude *= persistence;
    freq *= lac;
  }
  return norm > 0 ? clampNumber(sum / norm, 0, 1) : 0;
}

/**
 * Jittered-grid cellular noise. Inputs are in cell units (one integer step per
 * Voronoi cell), so callers divide world coordinates by their desired spacing.
 * `edge` is the distance to the nearest cell boundary, returned in cell units;
 * multiplying by spacing gives cell/world units. `jitter` is 0..1 of a cell
 * width (0.7 matches RTG's bounded point jitter).
 */
export function cellular2(x, y, { seed = 0, jitter = 0.7 } = {}) {
  const s = normalizeTerrainSeed(seed);
  const jitterAmount = clampNumber(Number.isFinite(Number(jitter)) ? Number(jitter) : 0.7, 0, 1);
  const cx = Math.floor(x);
  const cy = Math.floor(y);
  const site = (ix, iy) => {
    const jx = latticeHash(ix, iy, s ^ 0x51ed270b) * INV_UINT32;
    const jy = latticeHash(ix, iy, (s ^ 0x2c1b3c6d) >>> 0) * INV_UINT32;
    return [ix + 0.5 + (jx - 0.5) * jitterAmount, iy + 0.5 + (jy - 0.5) * jitterAmount];
  };
  let nearest = Infinity;
  let second = Infinity;
  let nearX = 0;
  let nearY = 0;
  let nearCellX = cx;
  let nearCellY = cy;
  for (let dy = -2; dy <= 2; dy += 1) {
    for (let dx = -2; dx <= 2; dx += 1) {
      const ix = cx + dx;
      const iy = cy + dy;
      const [px, py] = site(ix, iy);
      const d = (px - x) * (px - x) + (py - y) * (py - y);
      if (d < nearest) {
        second = nearest;
        nearest = d;
        nearX = px;
        nearY = py;
        nearCellX = ix;
        nearCellY = iy;
      } else if (d < second) {
        second = d;
      }
    }
  }
  let edge = Infinity;
  for (let dy = -2; dy <= 2; dy += 1) {
    for (let dx = -2; dx <= 2; dx += 1) {
      const ix = cx + dx;
      const iy = cy + dy;
      if (ix === nearCellX && iy === nearCellY) continue;
      const [px, py] = site(ix, iy);
      const vx = px - nearX;
      const vy = py - nearY;
      const vv = vx * vx + vy * vy;
      if (vv < 1e-12) continue;
      const distance = ((px - x) * (px - x) + (py - y) * (py - y) - nearest) / (2 * Math.sqrt(vv));
      if (distance < edge) edge = distance;
    }
  }
  return {
    f1: Math.sqrt(nearest),
    f2: Math.sqrt(second),
    edge: Math.max(0, edge),
    cellX: nearCellX,
    cellY: nearCellY,
    siteX: nearX,
    siteY: nearY,
    id: `${nearCellX},${nearCellY}`,
  };
}

/** Small deterministic PRNG (mulberry32) exposed to plugins through ctx.rng(). */
export function createTerrainRng(seed = 0) {
  let state = (normalizeTerrainSeed(seed) || 0x9e3779b9) >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) * INV_UINT32;
  };
  return {
    seed: state,
    next,
    float(min = 0, max = 1) {
      const a = Number(min);
      const b = Number(max);
      return (Number.isFinite(a) ? a : 0) + ((Number.isFinite(b) ? b : 1) - (Number.isFinite(a) ? a : 0)) * next();
    },
    int(min, max) {
      const lo = Math.ceil(Number(min) || 0);
      const hi = Math.floor(Number(max) || 0);
      if (hi < lo) return lo;
      return lo + Math.floor(next() * (hi - lo + 1));
    },
    chance(probability) {
      return next() < clampNumber(Number(probability) || 0, 0, 1);
    },
    pick(list) {
      return Array.isArray(list) && list.length ? list[Math.floor(next() * list.length)] : undefined;
    },
    fork(salt = 0) {
      return createTerrainRng(seedForSalt(state, salt));
    },
  };
}

function normalizeHexColor(value, fallback = '#ffffff') {
  const text = String(value ?? '').trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(text)) return text;
  if (/^#[0-9a-f]{3}$/.test(text)) {
    return `#${text.slice(1).split('').map((char) => char + char).join('')}`;
  }
  return fallback;
}

function finiteNumber(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function normalizeSelectOptions(options) {
  if (!Array.isArray(options)) return [];
  const out = [];
  const seen = new Set();
  for (const option of options) {
    const rawValue = option && typeof option === 'object' && !Array.isArray(option)
      ? option.value
      : option;
    if (rawValue == null) continue;
    const value = String(rawValue);
    if (!value || seen.has(value)) continue;
    seen.add(value);
    const label = option && typeof option === 'object' && option.label != null
      ? String(option.label)
      : value;
    out.push({ value, label: label.slice(0, 80) });
  }
  return out;
}

export function coerceTerrainParameterValue(def, value) {
  if (!def) return undefined;
  if (def.type === 'number' || def.type === 'range') {
    let number = Number(value);
    if (!Number.isFinite(number)) number = def.default;
    if (Number.isFinite(def.min)) number = Math.max(def.min, number);
    if (Number.isFinite(def.max)) number = Math.min(def.max, number);
    return number;
  }
  if (def.type === 'checkbox') {
    if (typeof value === 'string') {
      const lower = value.trim().toLowerCase();
      if (['false', '0', 'off', 'no'].includes(lower)) return false;
      if (['true', '1', 'on', 'yes'].includes(lower)) return true;
    }
    return Boolean(value);
  }
  if (def.type === 'select') {
    const text = String(value ?? '');
    return def.options.some((option) => option.value === text) ? text : def.default;
  }
  if (def.type === 'color') return normalizeHexColor(value, def.default);
  return String(value ?? def.default ?? '').slice(0, 4000);
}

export function normalizeTerrainParameter(raw, index = 0) {
  if (!raw || typeof raw !== 'object') throw new Error(`parameter ${index + 1} must be an object`);
  const key = String(raw.key ?? '').trim();
  if (!/^[A-Za-z_][A-Za-z0-9_-]{0,47}$/.test(key)) {
    throw new Error(`parameter ${index + 1} needs a valid key (letters, digits, _ or -)`);
  }
  const requestedType = String(raw.type || '').toLowerCase();
  const type = TERRAIN_PARAMETER_TYPES.includes(requestedType)
    ? requestedType
    : (typeof raw.default === 'boolean' ? 'checkbox'
      : (typeof raw.default === 'number' ? 'number'
        : (Array.isArray(raw.options) ? 'select' : 'text')));
  const label = String(raw.label ?? key).slice(0, 80) || key;
  const help = raw.help == null ? '' : String(raw.help).slice(0, 400);
  const out = { key, label, type, help };
  if (type === 'number' || type === 'range') {
    let min = Number(raw.min);
    let max = Number(raw.max);
    if (!Number.isFinite(min)) min = undefined;
    if (!Number.isFinite(max)) max = undefined;
    if (min != null && max != null && min > max) [min, max] = [max, min];
    let fallback = finiteNumber(raw.default, 0);
    if (min != null) fallback = Math.max(min, fallback);
    if (max != null) fallback = Math.min(max, fallback);
    out.default = fallback;
    if (min != null) out.min = min;
    if (max != null) out.max = max;
    const step = Number(raw.step);
    if (Number.isFinite(step) && step > 0) out.step = step;
  } else if (type === 'select') {
    const options = normalizeSelectOptions(raw.options);
    if (!options.length) throw new Error(`parameter "${key}" is a select without options`);
    out.options = options;
    const fallback = raw.default == null ? options[0].value : String(raw.default);
    out.default = options.some((option) => option.value === fallback) ? fallback : options[0].value;
  } else if (type === 'checkbox') {
    out.default = raw.default === undefined ? false : Boolean(raw.default);
  } else if (type === 'color') {
    out.default = normalizeHexColor(raw.default, '#ffffff');
  } else {
    out.default = String(raw.default ?? '').slice(0, 4000);
  }
  return out;
}

export function normalizeTerrainParameters(parameters) {
  if (parameters == null) return [];
  if (!Array.isArray(parameters)) throw new Error('terrain plugin parameters must be an array');
  if (parameters.length > 32) throw new Error('terrain plugin declares more than 32 parameters');
  const out = [];
  const seen = new Set();
  parameters.forEach((raw, index) => {
    const def = normalizeTerrainParameter(raw, index);
    if (seen.has(def.key)) throw new Error(`duplicate terrain parameter "${def.key}"`);
    seen.add(def.key);
    out.push(def);
  });
  return out;
}

export function resolveTerrainParams(plugin, overrides = {}) {
  const source = overrides && typeof overrides === 'object' ? overrides : {};
  const out = {};
  for (const def of plugin?.parameters || []) {
    out[def.key] = coerceTerrainParameterValue(def, def.key in source ? source[def.key] : def.default);
  }
  return out;
}

function slugForId(value, fallback = 'terrain-plugin') {
  const text = String(value || '').trim().toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return text.slice(0, 64) || fallback;
}

export function normalizeTerrainPlugin(raw, {
  builtin = false,
  path = '',
  source = '',
  fallbackId = '',
} = {}) {
  if (typeof raw === 'function') {
    raw = raw({ apiVersion: TERRAIN_PLUGIN_API_VERSION, path, source, builtin });
  }
  if (!raw || typeof raw !== 'object' || typeof raw.generate !== 'function') {
    throw new Error('terrain plugin must export an object with a generate(ctx) function');
  }
  const id = slugForId(raw.id || fallbackId || path.split('/').pop()?.replace(/\.(?:m?js)$/i, ''), 'terrain-plugin');
  if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(id)) throw new Error(`invalid terrain plugin id "${id}"`);
  const apiVersion = raw.apiVersion == null ? TERRAIN_PLUGIN_API_VERSION : Number(raw.apiVersion);
  if (!Number.isInteger(apiVersion) || apiVersion < 1 || apiVersion > TERRAIN_PLUGIN_API_VERSION) {
    throw new Error(`plugin "${id}" uses unsupported API version ${raw.apiVersion}`);
  }
  const name = String(raw.name || id).trim().slice(0, 80) || id;
  const description = String(raw.description || '').trim().slice(0, 600);
  const author = raw.author == null ? '' : String(raw.author).trim().slice(0, 120);
  const version = raw.version == null ? '' : String(raw.version).trim().slice(0, 40);
  const parameters = normalizeTerrainParameters(raw.parameters);
  const normalized = {
    normalized: true,
    apiVersion: TERRAIN_PLUGIN_API_VERSION,
    id,
    name,
    description,
    author,
    version,
    builtin: Boolean(builtin),
    path: path || '',
    source: source || (builtin ? 'builtin' : 'project'),
    parameters,
    generate: raw.generate.bind(raw),
  };
  if (typeof raw.preview === 'function') normalized.preview = raw.preview.bind(raw);
  normalized.defaults = resolveTerrainParams(normalized);
  return normalized;
}

export function terrainPluginSummary(plugin) {
  if (!plugin || !plugin.id) return null;
  return {
    apiVersion: plugin.apiVersion || TERRAIN_PLUGIN_API_VERSION,
    id: plugin.id,
    name: plugin.name || plugin.id,
    description: plugin.description || '',
    author: plugin.author || '',
    version: plugin.version || '',
    builtin: plugin.builtin === true,
    path: plugin.path || '',
    hasPreview: typeof plugin.preview === 'function',
    parameters: (plugin.parameters || []).map((def) => ({ ...def, options: def.options?.map((option) => ({ ...option })) })),
    defaults: { ...(plugin.defaults || {}) },
  };
}

export function normalizeTerrainDimensions(dimensions, fallback = TERRAIN_DEFAULT_DIMENSIONS) {
  const source = Array.isArray(dimensions) ? dimensions : fallback;
  const out = [0, 1, 2].map((axis) => {
    const number = Math.trunc(Number(source?.[axis]));
    if (!Number.isFinite(number)) return fallback[axis];
    return clampNumber(number, 1, TERRAIN_MAX_DIMENSION);
  });
  return out;
}

export function assertTerrainGrid(dimensions, { maxGridCells = TERRAIN_MAX_GRID_CELLS } = {}) {
  const [width, height, depth] = dimensions;
  const cells = width * height * depth;
  if (cells > maxGridCells) {
    throw new Error(`terrain grid ${width}×${height}×${depth} is ${cells.toLocaleString()} cells; limit is ${maxGridCells.toLocaleString()}`);
  }
  return cells;
}

export function createTerrainContext({
  plugin,
  seed = 0,
  dimensions = TERRAIN_DEFAULT_DIMENSIONS,
  params = {},
  origin = [0, 0, 0],
} = {}) {
  const normalizedSeed = normalizeTerrainSeed(seed);
  const dims = normalizeTerrainDimensions(dimensions);
  const [width, height, depth] = dims;
  const center = normalizeTerrainOrigin(origin);
  const minOrigin = [
    center[0] - Math.floor(width / 2),
    center[1] - Math.floor(height / 2),
    center[2] - Math.floor(depth / 2),
  ];
  const seedFor = (salt = 0) => seedForSalt(normalizedSeed, salt);
  const resolvedParams = resolveTerrainParams(plugin, params);
  return {
    apiVersion: TERRAIN_PLUGIN_API_VERSION,
    seed: normalizedSeed,
    width,
    height,
    depth,
    dimensions: dims.slice(),
    origin: center.slice(),
    minOrigin: minOrigin.slice(),
    // Local volume indices map to integers in world/terrain space. Origin is the
    // centre of the volume so a centred voxel mesh and the sampled world region
    // share one coordinate system.
    worldX(x) { return minOrigin[0] + x; },
    worldY(y) { return minOrigin[1] + y; },
    worldZ(z) { return minOrigin[2] + z; },
    params: resolvedParams,
    maxCells: TERRAIN_MAX_OUTPUT_CELLS,
    maxDimension: TERRAIN_MAX_DIMENSION,
    blocks: TERRAIN_BLOCKS,
    math: {
      clamp: clampNumber,
      lerp: lerpNumber,
      mix: lerpNumber,
      smoothstep: smoothstepNumber,
      saturate: (value) => clampNumber(value, 0, 1),
    },
    noise: {
      perlin2(x, y, salt = 0) { return perlin2(x, y, seedFor(salt)); },
      value2(x, y, salt = 0) { return valueNoise2(x, y, seedFor(salt)); },
      fbm2(x, y, options = {}) {
        const { salt = 0, frequency = 1, ...rest } = options || {};
        return fbm2(x * frequency, y * frequency, { ...rest, seed: seedFor(salt) });
      },
      ridged2(x, y, options = {}) {
        const { salt = 0, frequency = 1, ...rest } = options || {};
        return ridged2(x * frequency, y * frequency, { ...rest, seed: seedFor(salt) });
      },
      cellular2(x, y, options = {}) {
        const { salt = 0, jitter = 0.7 } = options || {};
        return cellular2(x, y, { seed: seedFor(salt), jitter });
      },
      hash2(x, y, salt = 0) { return hash2(x, y, seedFor(salt)); },
    },
    rng(salt = 0) { return createTerrainRng(seedFor(salt)); },
  };
}

/**
 * Context for a synchronous top-down preview tile. A plugin's optional
 * preview(ctx) samples world columns at `ctx.worldX(x)` / `ctx.worldZ(z)`
 * (cell coordinates of each sample) using the same world-space functions as
 * generate(). `height` is the requested volume height (vertical scale), while
 * `origin` is the tile centre.
 */
export function createTerrainPreviewContext({
  plugin,
  seed = 0,
  height = TERRAIN_DEFAULT_DIMENSIONS[1],
  width,
  depth,
  worldWidth,
  worldDepth,
  origin = [0, 0, 0],
  params = {},
} = {}) {
  const sampleWidth = clampNumber(Math.trunc(Number(width)) || 1, 1, TERRAIN_PREVIEW_MAX_SAMPLES);
  const sampleDepth = clampNumber(Math.trunc(Number(depth)) || 1, 1, TERRAIN_PREVIEW_MAX_SAMPLES);
  const vertical = clampNumber(Math.trunc(Number(height)) || TERRAIN_DEFAULT_DIMENSIONS[1], 1, TERRAIN_MAX_DIMENSION);
  const spanX = Number.isFinite(Number(worldWidth)) && Number(worldWidth) > 0
    ? Number(worldWidth)
    : sampleWidth;
  const spanZ = Number.isFinite(Number(worldDepth)) && Number(worldDepth) > 0
    ? Number(worldDepth)
    : sampleDepth;
  const base = createTerrainContext({
    plugin,
    seed,
    dimensions: [sampleWidth, vertical, sampleDepth],
    params,
    origin,
  });
  const stepX = spanX / sampleWidth;
  const stepZ = spanZ / sampleDepth;
  const minX = base.origin[0] - Math.floor(spanX / 2);
  const minZ = base.origin[2] - Math.floor(spanZ / 2);
  return {
    ...base,
    height: vertical,
    worldWidth: spanX,
    worldDepth: spanZ,
    stepX,
    stepZ,
    minX,
    minZ,
    maxX: minX + spanX - stepX,
    maxZ: minZ + spanZ - stepZ,
    worldX(x) { return minX + x * stepX; },
    worldZ(z) { return minZ + z * stepZ; },
  };
}

function normalizePreviewColumns(raw, width, depth) {
  if (Array.isArray(raw)) raw = { blocks: raw };
  if (!raw || typeof raw !== 'object') throw new Error('terrain preview must return { tops, blocks }');
  let outWidth = raw.width == null ? width : Math.trunc(Number(raw.width));
  let outDepth = raw.depth == null ? depth : Math.trunc(Number(raw.depth));
  if (!Number.isFinite(outWidth) || !Number.isFinite(outDepth) || outWidth < 1 || outDepth < 1) {
    throw new Error('terrain preview returned invalid dimensions');
  }
  if (outWidth * outDepth > TERRAIN_PREVIEW_MAX_SAMPLES * TERRAIN_PREVIEW_MAX_SAMPLES) {
    throw new Error('terrain preview returned too many samples');
  }
  const count = outWidth * outDepth;
  const tops = new Float32Array(count);
  const blocks = new Array(count);
  if (Array.isArray(raw.columns)) {
    for (let index = 0; index < raw.columns.length; index += 1) {
      const column = raw.columns[index];
      if (!column || typeof column !== 'object') continue;
      const x = Math.trunc(Number(column.x));
      const z = Math.trunc(Number(column.z));
      if (!Number.isInteger(x) || !Number.isInteger(z) || x < 0 || z < 0 || x >= outWidth || z >= outDepth) continue;
      const slot = z * outWidth + x;
      const top = Number(column.top ?? column.height ?? column.y ?? 0);
      tops[slot] = Number.isFinite(top) ? top : 0;
      blocks[slot] = String(column.block ?? column.color ?? '#7c7c7c');
    }
  } else {
    const sourceTops = raw.tops ?? raw.heights;
    if (!sourceTops || sourceTops.length !== count || !raw.blocks || raw.blocks.length !== count) {
      throw new Error(`terrain preview must return ${outWidth * outDepth} tops and blocks`);
    }
    for (let index = 0; index < count; index += 1) {
      const top = Number(sourceTops[index]);
      tops[index] = Number.isFinite(top) ? top : 0;
      blocks[index] = String(raw.blocks[index] ?? '#7c7c7c');
    }
  }
  return { width: outWidth, depth: outDepth, tops, blocks, fallback: false };
}

async function fallbackTerrainPreview(plugin, {
  width, depth, height, origin, seed, params,
}) {
  // A plugin without preview() still gets a live map, sampled from its real
  // generate() output at a bounded resolution. Built-ins implement preview()
  // to keep panning exact and fast.
  const fw = clampNumber(Math.min(width, 48), 1, TERRAIN_PREVIEW_MAX_SAMPLES);
  const fd = clampNumber(Math.min(depth, 48), 1, TERRAIN_PREVIEW_MAX_SAMPLES);
  const generated = await generateTerrainVolume(plugin, {
    dimensions: [fw, height, fd],
    origin,
    seed,
    params,
  });
  const [vw, vh, vd] = generated.volume.dimensions;
  const palette = generated.volume.palette;
  const topsWorld = new Float32Array(vw * vd);
  const blockIds = new Array(vw * vd).fill(palette[0] || '#7c7c7c');
  for (let i = 0; i < topsWorld.length; i += 1) topsWorld[i] = -Infinity;
  const minWorldY = generated.metadata.origin[1] - Math.floor(vh / 2);
  for (const cell of generated.volume.cells) {
    const slot = cell.z * vw + cell.x;
    const worldY = minWorldY + cell.y;
    if (worldY >= topsWorld[slot]) {
      topsWorld[slot] = worldY;
      blockIds[slot] = palette[cell.c];
    }
  }
  const fallbackTops = new Float32Array(fw * fd);
  const fallbackBlocks = new Array(fw * fd);
  for (let z = 0; z < fd; z += 1) {
    for (let x = 0; x < fw; x += 1) {
      const slot = z * fw + x;
      const top = Number.isFinite(topsWorld[slot]) ? topsWorld[slot] : minWorldY + Math.floor(vh / 2);
      fallbackTops[slot] = top;
      fallbackBlocks[slot] = blockIds[slot];
    }
  }
  const tops = new Float32Array(width * depth);
  const blocks = new Array(width * depth);
  for (let z = 0; z < depth; z += 1) {
    const sz = clampNumber(Math.floor(((z + 0.5) / depth) * fd), 0, fd - 1);
    for (let x = 0; x < width; x += 1) {
      const sx = clampNumber(Math.floor(((x + 0.5) / width) * fw), 0, fw - 1);
      const sourceSlot = sz * fw + sx;
      tops[z * width + x] = fallbackTops[sourceSlot];
      blocks[z * width + x] = fallbackBlocks[sourceSlot];
    }
  }
  return { width, depth, tops, blocks, fallback: true };
}

/**
 * Sample a top-down terrain preview tile. Built-in plugins use their preview()
 * hook; other plugins fall back to a bounded generate() sample so uploaded
 * plugins still work. `tops` are world Y heights and `blocks` are block ids.
 */
export async function previewTerrainColumns(rawPlugin, {
  width,
  depth,
  height = TERRAIN_DEFAULT_DIMENSIONS[1],
  origin = [0, 0, 0],
  worldWidth,
  worldDepth,
  seed = 0,
  params = {},
} = {}) {
  if (!rawPlugin) throw new Error('terrain plugin is missing');
  const plugin = rawPlugin.normalized === true ? rawPlugin : normalizeTerrainPlugin(rawPlugin);
  const sampleWidth = clampNumber(Math.trunc(Number(width)) || 1, 1, TERRAIN_PREVIEW_MAX_SAMPLES);
  const sampleDepth = clampNumber(Math.trunc(Number(depth)) || 1, 1, TERRAIN_PREVIEW_MAX_SAMPLES);
  const vertical = clampNumber(Math.trunc(Number(height)) || TERRAIN_DEFAULT_DIMENSIONS[1], 1, TERRAIN_MAX_DIMENSION);
  const spanX = Number.isFinite(Number(worldWidth)) && Number(worldWidth) > 0 ? Number(worldWidth) : sampleWidth;
  const spanZ = Number.isFinite(Number(worldDepth)) && Number(worldDepth) > 0 ? Number(worldDepth) : sampleDepth;
  const normalizedSeed = normalizeTerrainSeed(seed);
  const resolvedParams = resolveTerrainParams(plugin, params);
  const tileOrigin = normalizeTerrainOrigin(origin);
  if (typeof plugin.preview === 'function') {
    const ctx = createTerrainPreviewContext({
      plugin,
      seed: normalizedSeed,
      height: vertical,
      width: sampleWidth,
      depth: sampleDepth,
      worldWidth: spanX,
      worldDepth: spanZ,
      origin: tileOrigin,
      params: resolvedParams,
    });
    const raw = await plugin.preview(ctx);
    return normalizePreviewColumns(raw, sampleWidth, sampleDepth);
  }
  return fallbackTerrainPreview(plugin, {
    width: sampleWidth,
    depth: sampleDepth,
    height: vertical,
    origin: tileOrigin,
    worldWidth: spanX,
    worldDepth: spanZ,
    seed: normalizedSeed,
    params: resolvedParams,
  });
}

function packCellKey(x, y, z, dims) {
  return ((x * dims[2]) + z) * dims[1] + y;
}

function compareCells(a, b) {
  return (a.z - b.z) || (a.y - b.y) || (a.x - b.x);
}

function sanitizeParamsForMetadata(params) {
  const out = {};
  for (const [key, value] of Object.entries(params || {})) {
    if (typeof value === 'number') out[key] = Number.isFinite(value) ? value : 0;
    else if (typeof value === 'boolean' || typeof value === 'string') out[key] = value;
  }
  return out;
}

export function normalizeTerrainMetadata(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const pluginId = slugForId(raw.pluginId || '', '');
  if (!pluginId) return null;
  const dims = normalizeTerrainDimensions(raw.dimensions, [1, 1, 1]);
  let pluginPath = null;
  if (typeof raw.pluginPath === 'string' && raw.pluginPath.trim()) {
    const path = raw.pluginPath.trim().replace(/\\/g, '/').replace(/^\.\//, '');
    if (path && !path.startsWith('/') && !/^[a-z][a-z0-9+.-]*:/i.test(path)
      && !path.split('/').some((part) => part === '..')) {
      pluginPath = path;
    }
  }
  return {
    apiVersion: TERRAIN_PLUGIN_API_VERSION,
    pluginId,
    pluginName: String(raw.pluginName || pluginId).slice(0, 80),
    pluginPath,
    builtin: raw.builtin === true,
    seed: normalizeTerrainSeed(raw.seed),
    origin: normalizeTerrainOrigin(raw.origin),
    dimensions: dims,
    params: sanitizeParamsForMetadata(raw.params),
  };
}

/**
 * Run a plugin and convert its semantic cell output into a normalized voxel
 * volume. Plugins may return `{ cells: [{x,y,z,block}] }` or a palette-indexed
 * result `{ palette, cells: [{x,y,z,c}] }`; shapes (`s`) and faces are kept.
 */
export async function generateTerrainVolume(rawPlugin, {
  dimensions = TERRAIN_DEFAULT_DIMENSIONS,
  seed = 0,
  params = {},
  origin = [0, 0, 0],
} = {}) {
  if (!rawPlugin) throw new Error('terrain plugin is missing');
  const plugin = rawPlugin.normalized === true ? rawPlugin : normalizeTerrainPlugin(rawPlugin);
  const requestedDims = normalizeTerrainDimensions(dimensions);
  assertTerrainGrid(requestedDims);
  const normalizedSeed = normalizeTerrainSeed(seed);
  const normalizedOrigin = normalizeTerrainOrigin(origin);
  const resolvedParams = resolveTerrainParams(plugin, params);
  const ctx = createTerrainContext({
    plugin,
    seed: normalizedSeed,
    dimensions: requestedDims,
    params: resolvedParams,
    origin: normalizedOrigin,
  });
  let raw = await plugin.generate(ctx);
  if (Array.isArray(raw)) raw = { cells: raw };
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.cells)) {
    throw new Error(`terrain plugin "${plugin.id}" must return { cells: [...] }`);
  }
  const resultDims = raw.dimensions ? normalizeTerrainDimensions(raw.dimensions, requestedDims) : requestedDims;
  assertTerrainGrid(resultDims);
  const palette = [];
  const paletteIndex = new Map();
  const addPaletteValue = (value) => {
    const normalized = normalizeVoxelPaletteValue(value, '#ffffff');
    const lookup = normalized.startsWith('#') ? normalized.toLowerCase() : normalized;
    if (paletteIndex.has(lookup)) return paletteIndex.get(lookup);
    const index = palette.length;
    palette.push(normalized);
    paletteIndex.set(lookup, index);
    return index;
  };
  if (raw.palette != null) {
    if (!Array.isArray(raw.palette)) throw new Error(`terrain plugin "${plugin.id}" palette must be an array`);
    if (raw.palette.length > 256) throw new Error(`terrain plugin "${plugin.id}" palette has more than 256 entries`);
    for (const value of raw.palette) addPaletteValue(value);
  }
  const byKey = new Map();
  const [width, height, depth] = resultDims;
  for (let index = 0; index < raw.cells.length; index += 1) {
    const cell = raw.cells[index];
    const source = Array.isArray(cell)
      ? { x: cell[0], y: cell[1], z: cell[2], block: cell[3] }
      : cell;
    if (!source || typeof source !== 'object') {
      throw new Error(`terrain plugin "${plugin.id}" cell ${index} is not an object`);
    }
    const x = Number(source.x);
    const y = Number(source.y);
    const z = Number(source.z);
    if (!Number.isInteger(x) || !Number.isInteger(y) || !Number.isInteger(z)
      || x < 0 || y < 0 || z < 0 || x >= width || y >= height || z >= depth) {
      throw new Error(`terrain plugin "${plugin.id}" cell ${index} is outside ${width}×${height}×${depth}: ${source.x},${source.y},${source.z}`);
    }
    let paletteSlot;
    const rawBlock = source.block ?? source.color ?? source.value;
    if (rawBlock != null) {
      paletteSlot = addPaletteValue(rawBlock);
    } else if (source.c != null) {
      const slot = Number(source.c);
      if (!Number.isInteger(slot) || slot < 0 || slot >= palette.length) {
        throw new Error(`terrain plugin "${plugin.id}" cell ${index} palette index ${source.c} is invalid`);
      }
      paletteSlot = slot;
    } else {
      throw new Error(`terrain plugin "${plugin.id}" cell ${index} has no block or palette index`);
    }
    const out = { x, y, z, c: paletteSlot };
    const shape = storeVoxelShape(source.shape ?? source.s);
    if (shape) out.s = shape;
    const flow = Math.trunc(Number(source.f) || 0);
    if (flow > 0) out.f = Math.min(7, flow);
    byKey.set(packCellKey(x, y, z, resultDims), out);
    if (byKey.size > TERRAIN_MAX_OUTPUT_CELLS) {
      throw new Error(`terrain plugin "${plugin.id}" produced more than ${TERRAIN_MAX_OUTPUT_CELLS.toLocaleString()} cells`);
    }
  }
  const cells = [...byKey.values()].sort(compareCells);
  const volume = {
    dimensions: resultDims.slice(),
    palette,
    cells,
    cellSize: Number.isFinite(Number(raw.cellSize)) && Number(raw.cellSize) > 0
      ? Number(raw.cellSize)
      : 1,
  };
  if (raw.faces && typeof raw.faces === 'object' && !Array.isArray(raw.faces)) {
    volume.faces = JSON.parse(JSON.stringify(raw.faces));
  }
  const metadata = normalizeTerrainMetadata({
    pluginId: plugin.id,
    pluginName: plugin.name,
    pluginPath: plugin.builtin ? null : plugin.path || null,
    builtin: plugin.builtin === true,
    seed: normalizedSeed,
    origin: normalizedOrigin,
    dimensions: resultDims,
    params: resolveTerrainParams(plugin, resolvedParams),
  });
  return {
    volume,
    metadata,
    stats: {
      pluginId: plugin.id,
      pluginName: plugin.name,
      origin: normalizedOrigin.slice(),
      dimensions: resultDims.slice(),
      cells: cells.length,
      palette: palette.length,
    },
  };
}
