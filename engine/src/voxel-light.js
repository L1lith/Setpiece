// Minecraft-style block light: emission table, deterministic flood fill and
// compact per-vertex light packing.
//
// Light values are Minecraft's 0..15 block-light levels: an emitting block
// starts at its luminance value (torch 14, glowstone/lava 15, soul torch 10,
// portal 11, ...) and each step through a non-opaque cell drops the level by
// one. Opaque full blocks stop propagation. The table below is the vanilla
// luminance table; state-dependent blocks (lit furnaces/lamps/candles/campfires,
// respawn anchor charge) use the compiled model's default blockstate value so
// an unlit furnace/lamp stays dark.

export const MAX_BLOCK_LIGHT = 15;

// Linear-ish RGB light colours. Index 0 is the warm default; the shader table
// in runtime/backend-webgl2.js and the CPU oracle must stay in the same order.
export const VOXEL_LIGHT_COLORS = Object.freeze([
  [1.00, 0.74, 0.40], // 0 warm torch / default
  [1.00, 0.46, 0.16], // 1 lava / fire orange
  [0.32, 0.82, 1.00], // 2 soul fire cyan
  [0.62, 0.32, 1.00], // 3 nether portal purple
  [1.00, 0.20, 0.16], // 4 redstone red
  [0.16, 0.88, 0.82], // 5 sculk teal
  [0.46, 0.88, 1.00], // 6 sea lantern / conduit aqua
  [1.00, 0.95, 0.82], // 7 beacon / glowstone white-gold
  [0.72, 0.48, 1.00], // 8 amethyst violet
  [0.82, 0.42, 1.00], // 9 enchanting magenta
  [0.28, 0.94, 0.76], // 10 ender chest green-teal
  [0.44, 0.94, 0.52], // 11 glow lichen green
  [0.92, 0.92, 0.92], // 12 white
  [1.00, 0.62, 0.22], // 13 furnace / campfire amber
  [0.78, 0.88, 1.00], // 14 moon/soul pale blue
  [0.95, 0.55, 0.85], // 15 end portal magenta
]);

// Vanilla luminance values (Minecraft 1.21 block data). Keys are bare IDs.
const BASE_EMISSION = Object.freeze({
  lava: 15,
  flowing_lava: 15,
  brown_mushroom: 1,
  torch: 14,
  wall_torch: 14,
  fire: 15,
  soul_fire: 10,
  redstone_torch: 7,
  redstone_wall_torch: 7,
  soul_torch: 10,
  soul_wall_torch: 10,
  glow_lichen: 7,
  glowstone: 15,
  nether_portal: 11,
  jack_o_lantern: 15,
  enchanting_table: 7,
  brewing_stand: 1,
  lava_cauldron: 15,
  end_portal: 15,
  end_portal_frame: 1,
  dragon_egg: 1,
  ender_chest: 7,
  beacon: 15,
  light: 15,
  sea_lantern: 15,
  end_rod: 14,
  end_gateway: 15,
  magma_block: 3,
  sea_pickle: 6,
  conduit: 15,
  lantern: 15,
  soul_lantern: 10,
  campfire: 15,
  soul_campfire: 10,
  shroomlight: 15,
  crying_obsidian: 10,
  amethyst_cluster: 5,
  large_amethyst_bud: 4,
  medium_amethyst_bud: 2,
  small_amethyst_bud: 1,
  sculk_sensor: 1,
  calibrated_sculk_sensor: 1,
  sculk_catalyst: 6,
  ochre_froglight: 15,
  verdant_froglight: 15,
  pearlescent_froglight: 15,
  vault: 6,
  // Lit blockstate variants default to unlit in the model compiler, but a
  // model whose lit property is true still needs its correct emitted level.
  redstone_lamp: 0,
  furnace: 0,
  blast_furnace: 0,
  smoker: 0,
  candle: 0,
  candle_cake: 0,
  respawn_anchor: 0,
});

const LIT_EMISSION = Object.freeze({
  redstone_lamp: 15,
  furnace: 13,
  blast_furnace: 13,
  smoker: 13,
  candle: 3,
  candle_cake: 3,
  campfire: 15,
  soul_campfire: 10,
});

const COLOR_RULES = [
  [/^(lava|flowing_lava|fire|magma_block)$/, 1],
  [/^(soul_fire|soul_torch|soul_wall_torch|soul_lantern|soul_campfire)$/, 2],
  [/^(nether_portal|respawn_anchor)$/, 3],
  [/^(redstone_torch|redstone_wall_torch)$/, 4],
  [/^(sculk|sculk_sensor|calibrated_sculk_sensor|sculk_catalyst|sculk_shrieker|sculk_vein)$/, 5],
  [/^(sea_lantern|conduit|sea_pickle)$/, 6],
  [/^(beacon|glowstone|shroomlight|light|ochre_froglight|verdant_froglight|pearlescent_froglight|jack_o_lantern)$/, 7],
  [/^(amethyst_cluster|large_amethyst_bud|medium_amethyst_bud|small_amethyst_bud|budding_amethyst)$/, 8],
  [/^(enchanting_table|crying_obsidian)$/, 9],
  [/^ender_chest$/, 10],
  [/^glow_lichen$/, 11],
  [/^(end_rod|end_gateway|end_portal)$/, 15],
  [/^(torch|wall_torch|lantern|fire|brown_mushroom|brewing_stand|end_portal_frame|dragon_egg|vault)$/, 0],
];

export function bareVoxelBlockId(value) {
  return String(value ?? '').toLowerCase().replace(/^[^:]+:/, '');
}

export function blockLightColorIndex(value) {
  const bare = bareVoxelBlockId(value);
  for (const [pattern, index] of COLOR_RULES) {
    if (pattern.test(bare)) return index;
  }
  return 0;
}

function stateProperty(entry, name) {
  const props = entry?.model?.stateProperties || entry?.stateProperties || null;
  if (!props || typeof props !== 'object') return null;
  const value = props[name] ?? props[`minecraft:${name}`];
  return value == null ? null : String(value).toLowerCase();
}

/** Emission level 0..15 and light colour index for a block table entry. */
export function voxelBlockLightInfo(entry) {
  const bare = bareVoxelBlockId(entry?.value ?? entry);
  let emission = BASE_EMISSION[bare] ?? 0;
  const lit = stateProperty(entry, 'lit');
  if (bare in LIT_EMISSION) {
    // Campfires are lit in their default blockstate; furnaces/lamps/candles
    // are unlit by default. Missing state properties use that default.
    const litDefault = bare === 'campfire' || bare === 'soul_campfire' ? 'true' : 'false';
    emission = (lit ?? litDefault) === 'true' ? LIT_EMISSION[bare] : 0;
  }
  if (bare === 'respawn_anchor') {
    const charge = Math.max(0, Math.min(4, Math.trunc(Number(stateProperty(entry, 'charge') ?? 0) || 0)));
    emission = [0, 4, 7, 10, 15][charge];
  }
  // Candles: a lit candle block emits 3 (four candles share this block ID in
  // the palette without a candle count property).
  if (/^(.*_)?candle$/.test(bare) && lit === 'true') emission = Math.max(emission, 3);
  if (/^(.*_)?candle_cake$/.test(bare) && lit === 'true') emission = Math.max(emission, 3);
  return {
    emission: Math.max(0, Math.min(15, Math.trunc(emission))),
    colorIndex: blockLightColorIndex(bare),
  };
}

// Materials used by Iris/OptiFine packs for hardcoded emission/waving logic.
export const VOXEL_MATERIAL_GENERAL = 0;
export const VOXEL_MATERIAL_FOLIAGE = 1;
export const VOXEL_MATERIAL_LEAVES = 2;
export const VOXEL_MATERIAL_EMISSIVE = 3;
export const VOXEL_MATERIAL_LAVA = 4;
export const VOXEL_MATERIAL_CANDLE = 5;
export const VOXEL_MATERIAL_ORE = 6;
export const VOXEL_MATERIAL_WATER = 7;
export const VOXEL_MATERIAL_ICE = 8;
export const VOXEL_MATERIAL_GLASS = 9;
export const VOXEL_MATERIAL_PORTAL = 10;

export function voxelBlockMaterialCode(entry) {
  const bare = bareVoxelBlockId(entry?.value ?? entry);
  if (/^(lava|flowing_lava)$/.test(bare)) return VOXEL_MATERIAL_LAVA;
  if (/^(candle|.*_candle|candle_cake|.*_candle_cake|campfire|soul_campfire)$/.test(bare)) return VOXEL_MATERIAL_CANDLE;
  // Grass blocks use general shading: BSL's foliage material boosts diffuse
  // 1.8x and forces plant normals, which turned a sunlit grass platform neon
  // mint. Real foliage blocks (short grass, flowers, saplings) keep mat 1.
  if (/^(short_grass|tall_grass|fern|large_fern|.*_tulip|dandelion|poppy|.*_flower|.*_sapling|dead_bush|flowering_azalea)$/.test(bare)) return VOXEL_MATERIAL_FOLIAGE;
  if (/leaves$/.test(bare)) return VOXEL_MATERIAL_LEAVES;
  if (/_(coal|iron|copper|gold|redstone|lapis|diamond|emerald|quartz)_ore$/.test(bare)) return VOXEL_MATERIAL_ORE;
  // Pack water shaders key glass/ice/water/portal by block ID (BSL 200..205).
  // Marking them here lets the pack prelude pass the right mc_Entity id; the
  // translucent depth pass then renders ice/water instead of treating them as
  // an unknown mat 0 surface.
  if (/^(water|water_still|water_flow|bubble_column)$/.test(bare)) return VOXEL_MATERIAL_WATER;
  if (/^(ice|packed_ice|blue_ice|frosted_ice)$/.test(bare)) return VOXEL_MATERIAL_ICE;
  if (/^(glass|glass_pane|.*_stained_glass|.*_stained_glass_pane)$/.test(bare)) return VOXEL_MATERIAL_GLASS;
  if (/^(nether_portal|end_portal)$/.test(bare)) return VOXEL_MATERIAL_PORTAL;
  const info = voxelBlockLightInfo(entry);
  if (info.emission > 0) return VOXEL_MATERIAL_EMISSIVE;
  return VOXEL_MATERIAL_GENERAL;
}

// Packed flag bit layout (must mirror runtime/backend-webgl2.js and CPU shade):
//   bits 0-2   existing render flags (texture / translucent / tint)
//   bits 3-6   block light level 0..15
//   bits 7-10  self emission level 0..15
//   bits 11-14 light colour index 0..15
//   bits 15-18 material code 0..15
//   bits 19-22 sky light level 0..15
export const VOXEL_FLAG_TEXTURE = 1;
export const VOXEL_FLAG_TRANSLUCENT = 2;
export const VOXEL_FLAG_TINT = 4;
export const VOXEL_BLOCK_LIGHT_SHIFT = 3;
export const VOXEL_EMISSION_SHIFT = 7;
export const VOXEL_LIGHT_COLOR_SHIFT = 11;
export const VOXEL_MATERIAL_SHIFT = 15;
export const VOXEL_SKY_LIGHT_SHIFT = 19;

const LIGHT_VERTEX_MASK = (
  (0xf << VOXEL_BLOCK_LIGHT_SHIFT)
  | (0xf << VOXEL_LIGHT_COLOR_SHIFT)
  | (0xf << VOXEL_SKY_LIGHT_SHIFT)
);
const STATIC_VERTEX_MASK = ~LIGHT_VERTEX_MASK;

export function packStaticVoxelFlags(baseFlags, entry) {
  const info = voxelBlockLightInfo(entry);
  const material = voxelBlockMaterialCode(entry);
  return (baseFlags & ~((0xf << VOXEL_EMISSION_SHIFT) | (0xf << VOXEL_MATERIAL_SHIFT)))
    | ((info.emission & 15) << VOXEL_EMISSION_SHIFT)
    | ((material & 15) << VOXEL_MATERIAL_SHIFT);
}

export function packVoxelVertexLight(flags, { blockLevel = 0, colorIndex = 0, skyLevel = 0 } = {}) {
  return (flags & STATIC_VERTEX_MASK)
    | ((Math.max(0, Math.min(15, Math.round(blockLevel))) & 15) << VOXEL_BLOCK_LIGHT_SHIFT)
    | ((Math.max(0, Math.min(15, Math.round(colorIndex))) & 15) << VOXEL_LIGHT_COLOR_SHIFT)
    | ((Math.max(0, Math.min(15, Math.round(skyLevel))) & 15) << VOXEL_SKY_LIGHT_SHIFT);
}

export function decodeVoxelFlags(flags = 0) {
  const value = Number(flags) || 0;
  const field = (shift) => Math.floor(value / (2 ** shift)) % 16;
  return {
    textured: (value & VOXEL_FLAG_TEXTURE) !== 0,
    translucent: (value & VOXEL_FLAG_TRANSLUCENT) !== 0,
    tinted: (value & VOXEL_FLAG_TINT) !== 0,
    blockLevel: field(VOXEL_BLOCK_LIGHT_SHIFT),
    emissionLevel: field(VOXEL_EMISSION_SHIFT),
    colorIndex: field(VOXEL_LIGHT_COLOR_SHIFT),
    materialCode: field(VOXEL_MATERIAL_SHIFT),
    skyLevel: field(VOXEL_SKY_LIGHT_SHIFT),
  };
}

export function voxelLightColorRgb(index) {
  return VOXEL_LIGHT_COLORS[Math.max(0, Math.min(15, Math.trunc(Number(index) || 0)))];
}

function lightOpaqueEntry(entry) {
  if (!entry || entry.fluid) return false;
  const renderType = entry.renderType || 'opaque';
  if (renderType === 'translucent') return false;
  if (renderType === 'cutout') return entry.fullCubeGeometry === true;
  return entry.fullCube !== false || entry.fullCubeGeometry === true;
}

/**
 * Flood-fill block light (and optionally sky light) over a voxel volume.
 * Returns a field referenced by cell coordinates; an empty field is returned
 * when there are no emitters and sky was not requested.
 */
export function createVoxelLightField(volume, blockTable, {
  sky = false,
  maxCells = 2_000_000,
} = {}) {
  const dims = Array.isArray(volume?.dimensions) ? volume.dimensions.map((n) => Math.max(0, Math.trunc(Number(n) || 0))) : [0, 0, 0];
  const [dx, dy, dz] = dims;
  const cells = Array.isArray(volume?.cells) ? volume.cells : [];
  const empty = {
    dimensions: dims,
    origin: [0, 0, 0],
    levels: null,
    colors: null,
    skyLevels: null,
    sources: [],
    hasSources: false,
    hasSky: false,
    sampleGrid: null,
  };
  if (!cells.length || dx <= 0 || dy <= 0 || dz <= 0) return empty;
  const table = Array.isArray(blockTable) ? blockTable : [];
  let minX = Infinity; let minY = Infinity; let minZ = Infinity;
  let maxX = -Infinity; let maxY = -Infinity; let maxZ = -Infinity;
  for (const cell of cells) {
    if (cell.x < minX) minX = cell.x;
    if (cell.y < minY) minY = cell.y;
    if (cell.z < minZ) minZ = cell.z;
    if (cell.x > maxX) maxX = cell.x;
    if (cell.y > maxY) maxY = cell.y;
    if (cell.z > maxZ) maxZ = cell.z;
  }
  const expansion = sky ? 1 : 15;
  const x0 = Math.max(0, minX - expansion);
  const y0 = Math.max(0, minY - expansion);
  const z0 = Math.max(0, minZ - expansion);
  const x1 = Math.min(dx - 1, maxX + expansion);
  const y1 = Math.min(dy - 1, maxY + expansion);
  const z1 = Math.min(dz - 1, maxZ + expansion);
  const fw = x1 - x0 + 1;
  const fh = y1 - y0 + 1;
  const fd = z1 - z0 + 1;
  const size = fw * fh * fd;
  if (!(fw > 0) || !(fh > 0) || !(fd > 0) || size > maxCells) return empty;
  const levelIndex = (x, y, z) => ((y - y0) * fd + (z - z0)) * fw + (x - x0);
  const opaque = new Uint8Array(size);
  const entries = new Array(cells.length);
  const sources = [];
  for (let i = 0; i < cells.length; i++) {
    const cell = cells[i];
    if (cell.x < x0 || cell.x > x1 || cell.y < y0 || cell.y > y1 || cell.z < z0 || cell.z > z1) continue;
    const entry = table[cell.c] || null;
    entries[i] = entry;
    const index = levelIndex(cell.x, cell.y, cell.z);
    if (lightOpaqueEntry(entry)) opaque[index] = 1;
    const info = voxelBlockLightInfo(entry || '');
    if (info.emission > 0) sources.push({ cell, index, level: info.emission, color: info.colorIndex });
  }
  const levels = new Uint8Array(size);
  const colors = new Uint8Array(size);
  let hasSources = false;
  if (sources.length) {
    hasSources = true;
    // Multi-source descending-level buckets: a cell processed at its maximum
    // possible remaining level never needs revisiting.
    const buckets = Array.from({ length: 16 }, () => []);
    for (const source of sources) {
      if (source.level > levels[source.index]) {
        levels[source.index] = source.level;
        colors[source.index] = source.color;
        buckets[source.level].push(source.index);
      }
    }
    for (let level = 15; level >= 1; level--) {
      const bucket = buckets[level];
      for (let qi = 0; qi < bucket.length; qi++) {
        const index = bucket[qi];
        if (levels[index] !== level) continue;
        const x = (index % fw) + x0;
        const rem = (index - (index % fw)) / fw;
        const z = (rem % fd) + z0;
        const y = ((rem - (rem % fd)) / fd) + y0;
        const color = colors[index];
        const nextLevel = level - 1;
        if (nextLevel <= 0) continue;
        const tryNeighbour = (nx, ny, nz) => {
          if (nx < x0 || nx > x1 || ny < y0 || ny > y1 || nz < z0 || nz > z1) return;
          const ni = levelIndex(nx, ny, nz);
          if (opaque[ni]) return;
          if (nextLevel > levels[ni]) {
            levels[ni] = nextLevel;
            colors[ni] = color;
            buckets[nextLevel].push(ni);
          }
        };
        tryNeighbour(x - 1, y, z);
        tryNeighbour(x + 1, y, z);
        tryNeighbour(x, y - 1, z);
        tryNeighbour(x, y + 1, z);
        tryNeighbour(x, y, z - 1);
        tryNeighbour(x, y, z + 1);
      }
    }
  }
  let skyLevels = null;
  let hasSky = false;
  if (sky) {
    skyLevels = new Uint8Array(size);
    const buckets = Array.from({ length: 16 }, () => []);
    const highestOpaque = new Int32Array(fw * fd).fill(-1);
    for (let z = z0; z <= z1; z++) {
      for (let x = x0; x <= x1; x++) {
        let top = -1;
        for (let y = y1; y >= y0; y--) {
          if (opaque[levelIndex(x, y, z)]) { top = y; break; }
        }
        highestOpaque[(z - z0) * fw + (x - x0)] = top;
      }
    }
    for (let z = z0; z <= z1; z++) {
      for (let x = x0; x <= x1; x++) {
        const top = highestOpaque[(z - z0) * fw + (x - x0)];
        for (let y = Math.max(y0, top + 1); y <= y1; y++) {
          const index = levelIndex(x, y, z);
          if (opaque[index]) continue;
          skyLevels[index] = 15;
          buckets[15].push(index);
          hasSky = true;
        }
      }
    }
    for (let level = 15; level >= 1; level--) {
      const bucket = buckets[level];
      const nextLevel = level - 1;
      for (let qi = 0; qi < bucket.length; qi++) {
        const index = bucket[qi];
        if (skyLevels[index] !== level) continue;
        if (nextLevel <= 0) continue;
        const x = (index % fw) + x0;
        const rem = (index - (index % fw)) / fw;
        const z = (rem % fd) + z0;
        const y = ((rem - (rem % fd)) / fd) + y0;
        const tryNeighbour = (nx, ny, nz) => {
          if (nx < x0 || nx > x1 || ny < y0 || ny > y1 || nz < z0 || nz > z1) return;
          const ni = levelIndex(nx, ny, nz);
          if (opaque[ni]) return;
          if (nextLevel > skyLevels[ni]) {
            skyLevels[ni] = nextLevel;
            buckets[nextLevel].push(ni);
          }
        };
        tryNeighbour(x - 1, y, z);
        tryNeighbour(x + 1, y, z);
        tryNeighbour(x, y - 1, z);
        tryNeighbour(x, y + 1, z);
        tryNeighbour(x, y, z - 1);
        tryNeighbour(x, y, z + 1);
      }
    }
  }
  return {
    dimensions: dims,
    origin: [x0, y0, z0],
    fieldDimensions: [fw, fh, fd],
    levels,
    colors,
    skyLevels,
    sources: sources.map((source) => ({
      x: source.cell.x, y: source.cell.y, z: source.cell.z,
      level: source.level, colorIndex: source.color,
    })),
    hasSources,
    hasSky,
    sampleGrid: null,
  };
}

export function voxelLightFieldKey(field) {
  if (!field || (!field.hasSources && !field.hasSky)) return 'none';
  let hash = 2166136261;
  const mix = (value) => {
    hash ^= value | 0;
    hash = Math.imul(hash, 16777619) >>> 0;
  };
  mix(field.hasSources ? 1 : 0);
  mix(field.hasSky ? 2 : 0);
  for (const value of field.origin || []) mix(value + 17);
  for (const value of field.fieldDimensions || []) mix(value + 31);
  // Field values change with source positions/levels/colours and blocking
  // edits, so include the full light/sky occupancy for cache correctness.
  if (field.levels) {
    let acc = 2166136261;
    const step = Math.max(1, Math.floor(field.levels.length / 2048));
    for (let i = 0; i < field.levels.length; i += step) acc = Math.imul(acc ^ field.levels[i], 16777619) >>> 0;
    mix(acc);
  }
  if (field.skyLevels) {
    let acc = 2166136261;
    const step = Math.max(1, Math.floor(field.skyLevels.length / 2048));
    for (let i = 0; i < field.skyLevels.length; i += step) acc = Math.imul(acc ^ field.skyLevels[i], 16777619) >>> 0;
    mix(acc);
  }
  for (const source of field.sources || []) {
    mix(source.x * 73856093 ^ source.y * 19349663 ^ source.z * 83492791 ^ source.level * 131 ^ source.colorIndex * 17);
  }
  return `${field.hasSources ? 'b' : ''}${field.hasSky ? 's' : ''}:${hash.toString(36)}`;
}

function sampleCell(field, x, y, z) {
  if (!field || !field.levels || !field.fieldDimensions) return { level: 0, color: 0, sky: 0 };
  const [fx, fy, fz] = field.fieldDimensions;
  const ox = field.origin?.[0] || 0;
  const oy = field.origin?.[1] || 0;
  const oz = field.origin?.[2] || 0;
  const lx = x - ox;
  const ly = y - oy;
  const lz = z - oz;
  if (lx < 0 || lx >= fx || ly < 0 || ly >= fy || lz < 0 || lz >= fz) {
    // The stored field stops at the sparse volume bounds, but the world
    // outside it is open air. Faces on the volume edge sampled out-of-range
    // cells as sky 0, so a grass platform's dirt sides turned black under a
    // shader pack. Treat air above/beside the field as sunlit (sky 15) and
    // air below it as unlit.
    return { level: 0, color: 0, sky: y >= oy ? 15 : 0 };
  }
  const index = (ly * fz + lz) * fx + lx;
  return {
    level: field.levels[index] || 0,
    color: field.colors ? field.colors[index] || 0 : 0,
    sky: field.skyLevels ? field.skyLevels[index] || 0 : 0,
  };
}

/**
 * Smooth face-vertex light: average the four cells touching the vertex in the
 * plane in front of the face. Corner uses local 0..1 vertex coordinates and
 * `normal` is the outward face normal.
 */
export function sampleVoxelFaceVertexLight(field, cellX, cellY, cellZ, normal, corner) {
  if (!field || (!field.levels && !field.skyLevels)) return { level: 0, color: 0, sky: 0 };
  const axes = [0, 1, 2];
  const normalAxis = Math.abs(normal[0]) > 0.5 ? 0 : (Math.abs(normal[1]) > 0.5 ? 1 : 2);
  const sign = normal[normalAxis] > 0 ? 1 : -1;
  const tangentAxes = axes.filter((axis) => axis !== normalAxis);
  const cornerArray = [corner[0], corner[1], corner[2]];
  const base = [
    cellX + (normalAxis === 0 ? (sign > 0 ? 1 : -1) : 0),
    cellY + (normalAxis === 1 ? (sign > 0 ? 1 : -1) : 0),
    cellZ + (normalAxis === 2 ? (sign > 0 ? 1 : -1) : 0),
  ];
  // corner coordinates relative to the cell along tangent axes (0 or 1).
  const ta = tangentAxes[0];
  const tb = tangentAxes[1];
  const ca = cornerArray[ta] ? 1 : 0;
  const cb = cornerArray[tb] ? 1 : 0;
  const optionsA = [ca - 1, ca];
  const optionsB = [cb - 1, cb];
  let levelSum = 0;
  let skySum = 0;
  let bestLevel = -1;
  let bestColor = 0;
  let count = 0;
  for (const da of optionsA) {
    for (const db of optionsB) {
      const sample = base.slice();
      sample[ta] += da;
      sample[tb] += db;
      const value = sampleCell(field, sample[0], sample[1], sample[2]);
      levelSum += value.level;
      skySum += value.sky;
      count += 1;
      if (value.level > bestLevel) {
        bestLevel = value.level;
        bestColor = value.color;
      }
    }
  }
  return {
    level: count ? levelSum / count : 0,
    color: bestLevel > 0 ? bestColor : 0,
    sky: count ? skySum / count : 0,
  };
}

/** Same smooth sampling using an integer grid vertex (greedy/chunk vertices). */
export function sampleVoxelGridVertexLight(field, faceIndex, corner) {
  if (!field || (!field.levels && !field.skyLevels)) return { level: 0, color: 0, sky: 0 };
  const face = FACE_NORMALS[faceIndex] || [0, 1, 0];
  const normalAxis = Math.abs(face[0]) > 0.5 ? 0 : (Math.abs(face[1]) > 0.5 ? 1 : 2);
  const sign = face[normalAxis] > 0 ? 1 : -1;
  const base = [corner[0], corner[1], corner[2]];
  base[normalAxis] += sign > 0 ? 0 : -1;
  const tangentAxes = [0, 1, 2].filter((axis) => axis !== normalAxis);
  const ta = tangentAxes[0];
  const tb = tangentAxes[1];
  let levelSum = 0;
  let skySum = 0;
  let bestLevel = -1;
  let bestColor = 0;
  let count = 0;
  for (const da of [-1, 0]) {
    for (const db of [-1, 0]) {
      const sample = base.slice();
      sample[ta] += da;
      sample[tb] += db;
      const value = sampleCell(field, sample[0], sample[1], sample[2]);
      levelSum += value.level;
      skySum += value.sky;
      count += 1;
      if (value.level > bestLevel) {
        bestLevel = value.level;
        bestColor = value.color;
      }
    }
  }
  return {
    level: count ? levelSum / count : 0,
    color: bestLevel > 0 ? bestColor : 0,
    sky: count ? skySum / count : 0,
  };
}

/** Light at a cell itself (partial models / torch/campfire quads). */
export function sampleVoxelCellLight(field, x, y, z) {
  return sampleCell(field, x, y, z);
}

// Face normal table matches voxel.js FACES order:
// front, back, right, left, top, bottom.
const FACE_NORMALS = [
  [0, 0, 1],
  [0, 0, -1],
  [1, 0, 0],
  [-1, 0, 0],
  [0, 1, 0],
  [0, -1, 0],
];

export function sampleVoxelFaceIndexVertexLight(field, faceIndex, cell, corner) {
  return sampleVoxelFaceVertexLight(field, cell.x, cell.y, cell.z, FACE_NORMALS[faceIndex] || [0, 1, 0], corner);
}

/** Block-light RGB contribution for a vertex flag word (shader/CPU parity). */
export function voxelBlockLightRgb(flags, strength = 1.25) {
  const decoded = decodeVoxelFlags(flags);
  const color = voxelLightColorRgb(decoded.colorIndex);
  const factor = Math.pow(decoded.blockLevel / 15, 1.25) * strength;
  return [color[0] * factor, color[1] * factor, color[2] * factor];
}

export function voxelEmissionRgb(flags, strength = 1.4) {
  const decoded = decodeVoxelFlags(flags);
  if (!decoded.emissionLevel) return [0, 0, 0];
  const color = voxelLightColorRgb(decoded.colorIndex);
  const factor = (decoded.emissionLevel / 15) * strength;
  return [color[0] * factor, color[1] * factor, color[2] * factor];
}

/** GLSL version of VOXEL_LIGHT_COLORS (linear-ish RGB for light colour index). */
export const VOXEL_LIGHT_COLORS_GLSL = `
vec3 voxelLightColor(float index) {
  int i = int(index + 0.5);
  if (i == 1) return vec3(1.00, 0.46, 0.16);
  if (i == 2) return vec3(0.32, 0.82, 1.00);
  if (i == 3) return vec3(0.62, 0.32, 1.00);
  if (i == 4) return vec3(1.00, 0.20, 0.16);
  if (i == 5) return vec3(0.16, 0.88, 0.82);
  if (i == 6) return vec3(0.46, 0.88, 1.00);
  if (i == 7) return vec3(1.00, 0.95, 0.82);
  if (i == 8) return vec3(0.72, 0.48, 1.00);
  if (i == 9) return vec3(0.82, 0.42, 1.00);
  if (i == 10) return vec3(0.28, 0.94, 0.76);
  if (i == 11) return vec3(0.44, 0.94, 0.52);
  if (i == 12) return vec3(0.92, 0.92, 0.92);
  if (i == 13) return vec3(1.00, 0.62, 0.22);
  if (i == 14) return vec3(0.78, 0.88, 1.00);
  if (i == 15) return vec3(0.95, 0.55, 0.85);
  return vec3(1.00, 0.74, 0.40);
}
`;
