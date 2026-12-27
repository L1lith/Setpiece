// Minecraft-style voxel behaviour, kept pure and deterministic so the editor,
// renderer and checks share one implementation.
//
// Every rule is a boolean saved per voxel object and defaults to true so an
// object behaves like Minecraft until the author turns a rule off to get a
// plain general-purpose voxel volume back. Rules are additive to authored
// edits: a rule never rewrites cells unless it is enabled and a change is
// actually needed, so existing projects keep their data.

import {
  buildVoxelBlockTable,
  isVoxelColorValue,
  normalizeVoxelPaletteValue,
} from './voxel-blocks.js';

export const VOXEL_MINECRAFT_RULE_KEYS = [
  'flowingWater',
  'flowingLava',
  'grassToDirt',
  'infiniteWater',
  'blockConnections',
  'animations',
];

export function defaultVoxelMinecraftRules() {
  return {
    flowingWater: true,
    flowingLava: true,
    grassToDirt: true,
    infiniteWater: true,
    blockConnections: true,
    animations: true,
  };
}

export function normalizeVoxelMinecraftRules(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const out = {};
  for (const key of VOXEL_MINECRAFT_RULE_KEYS) out[key] = source[key] !== false;
  return out;
}

export function minecraftRulesKey(raw) {
  const rules = normalizeVoxelMinecraftRules(raw);
  return VOXEL_MINECRAFT_RULE_KEYS.map((key) => `${key}:${rules[key] ? 1 : 0}`).join('|');
}

export function voxelBlockBareId(value) {
  const text = String(value || '').toLowerCase();
  const colon = text.indexOf(':');
  return colon >= 0 ? text.slice(colon + 1) : text;
}

export function voxelGrassValue(value) {
  const bare = voxelBlockBareId(value);
  return bare === 'grass_block' || bare === 'grass';
}

export function voxelDirtValue(value) {
  return voxelBlockBareId(value) === 'dirt';
}

function isOpaqueCoverEntry(entry) {
  if (!entry || entry.fluid || entry.connectionKind) return false;
  const renderType = entry.renderType || 'opaque';
  if (renderType === 'translucent') return false;
  // Cutout full-cube geometry (grass/podzol overlays) is still a solid opaque
  // block; cutout glass/leaves are not. Only opaque covers turn grass to dirt.
  if (renderType === 'cutout') return entry.fullCubeGeometry === true;
  return entry.fullCube !== false || entry.fullCubeGeometry === true;
}

function ensurePaletteEntry(palette, value) {
  const normalized = normalizeVoxelPaletteValue(value, '#ffffff');
  let index = palette.findIndex((item) => {
    const text = String(item || '');
    return text === normalized || (normalized.startsWith('#') && text.toLowerCase() === normalized);
  });
  if (index >= 0) return { palette, index };
  const next = palette.slice();
  next.push(normalized);
  return { palette: next, index: next.length - 1 };
}

function compareCells(a, b) {
  return (a.z - b.z) || (a.y - b.y) || (a.x - b.x);
}

/**
 * Apply the enabled Minecraft-style rules to a volume after an edit (or when a
 * rule is switched on).
 *
 * Returns the original volume unchanged when nothing applies. Fluid flow is
 * recomputed from source blocks to a fixed point inside the current volume
 * bounds: water spreads up to 7 horizontal cells, lava up to 3, falling fluid
 * resets to level 1, fluid that loses its source drains, and (when enabled)
 * two adjacent water sources with support below turn a flowing water cell into
 * a new source. Flowing cells carry `f` (1..7); source cells have no `f`.
 */
export function applyVoxelMinecraftRules(volume, {
  blockTable = null,
  blockTypes = {},
  rules = null,
} = {}) {
  const normalized = normalizeVoxelMinecraftRules(rules);
  if (!volume || !Array.isArray(volume.cells) || !volume.cells.length) {
    return { volume, changed: false, touched: [], stats: { dirt: 0, waterSources: 0, flowingWater: 0, flowingLava: 0 } };
  }
  const table = Array.isArray(blockTable)
    ? blockTable
    : buildVoxelBlockTable(volume, blockTypes || {}, null);
  const dims = volume.dimensions || [0, 0, 0];
  const dx = Math.max(1, dims[0] | 0);
  const dy = Math.max(1, dims[1] | 0);
  const dz = Math.max(1, dims[2] | 0);
  const palette = (volume.palette || []).slice();
  const cellIndex = (x, y, z) => (y * dz + z) * dx + x;
  const decode = (index) => {
    const x = index % dx;
    const z = Math.floor(index / dx) % dz;
    const y = Math.floor(index / (dx * dz));
    return [x, y, z];
  };
  const inside = (x, y, z) => x >= 0 && y >= 0 && z >= 0 && x < dx && y < dy && z < dz;
  const entryForCell = (cell, overrideTable = table) => (
    cell && cell.c >= 0 && cell.c < overrideTable.length ? overrideTable[cell.c] : null
  );

  const touchedKeys = new Set();
  const touched = [];
  const markTouched = (x, y, z) => {
    const key = cellIndex(x, y, z);
    if (touchedKeys.has(key)) return;
    touchedKeys.add(key);
    touched.push([x, y, z]);
  };

  let cells = volume.cells;
  let changed = false;
  let waterSourcesCreated = 0;

  // --- Grass covered by an opaque full block turns to dirt -----------------
  if (normalized.grassToDirt) {
    const grassIndices = new Set();
    for (let index = 0; index < palette.length; index++) {
      if (voxelGrassValue(palette[index])) grassIndices.add(index);
    }
    if (grassIndices.size) {
      const dirt = ensurePaletteEntry(palette, 'minecraft:dirt');
      if (dirt.palette !== palette) palette.splice(0, palette.length, ...dirt.palette);
      const dirtIndex = dirt.index;
      const byCoord = new Map();
      for (const cell of cells) byCoord.set(cellIndex(cell.x, cell.y, cell.z), cell);
      let converted = false;
      const nextCells = cells.map((cell) => {
        if (!grassIndices.has(cell.c)) return cell;
        const above = byCoord.get(cellIndex(cell.x, cell.y + 1, cell.z));
        if (!above) return cell;
        const aboveEntry = entryForCell(above);
        if (!isOpaqueCoverEntry(aboveEntry)) return cell;
        converted = true;
        markTouched(cell.x, cell.y, cell.z);
        const next = { x: cell.x, y: cell.y, z: cell.z, c: dirtIndex };
        if (cell.s) next.s = cell.s;
        return next;
      });
      if (converted) {
        cells = nextCells;
        changed = true;
      }
    }
  }

  // --- Fluid flow + infinite water sources --------------------------------
  const needsWater = normalized.flowingWater;
  const needsLava = normalized.flowingLava;
  if (needsWater || needsLava) {
    const waterIndices = [];
    const lavaIndices = [];
    for (let index = 0; index < table.length; index++) {
      const kind = table[index]?.fluid;
      if (kind === 'water') waterIndices.push(index);
      if (kind === 'lava') lavaIndices.push(index);
    }
    const hasWater = waterIndices.length && cells.some((cell) => waterIndices.includes(cell.c));
    const hasLava = lavaIndices.length && cells.some((cell) => lavaIndices.includes(cell.c));
    if (hasWater || hasLava) {
      const working = new Map();
      for (const cell of cells) working.set(cellIndex(cell.x, cell.y, cell.z), cell);
      const fluidKindOfIndex = (paletteIndex) => table[paletteIndex]?.fluid || null;
      const isFluidCell = (cell) => Boolean(cell && fluidKindOfIndex(cell.c));
      const maxLevelFor = (kind) => (kind === 'water' ? 7 : 3);
      let fluidTouched = false;

      const runFluid = (kind, sourceIndices) => {
        if (!sourceIndices.length) return;
        const maxLevel = maxLevelFor(kind);
        const sourceColor = sourceIndices[0];
        const sourceSet = new Set(sourceIndices);
        const fluidIndices = new Set(sourceIndices);
        // Flowing cells are derived; remove them first so erasing a source
        // drains the stream and changing a wall reflows it.
        const removedKeys = [];
        for (const [key, cell] of working) {
          if (fluidIndices.has(cell.c) && Number(cell.f) > 0) {
            removedKeys.push(key);
            markTouched(cell.x, cell.y, cell.z);
          }
        }
        for (const key of removedKeys) working.delete(key);
        if (removedKeys.length) fluidTouched = true;

        let infiniteCreated = 0;
        let iterations = 0;
        for (;;) {
          iterations += 1;
          // Each pass starts from the solid/source volume only; flowing cells
          // from the previous pass are derived and must not block their own
          // recomputation (otherwise a new source would delete nearby flow).
          const previousFlow = [];
          for (const [key, cell] of working) {
            if (sourceSet.has(cell.c) && Number(cell.f) > 0) previousFlow.push(key);
          }
          for (const key of previousFlow) {
            const cell = working.get(key);
            if (cell) markTouched(cell.x, cell.y, cell.z);
            working.delete(key);
          }
          const levels = new Map();
          const queue = [];
          for (const cell of working.values()) {
            if (!sourceSet.has(cell.c)) continue;
            if (Number(cell.f) > 0) continue;
            queue.push([cellIndex(cell.x, cell.y, cell.z), 0]);
          }
          let head = 0;
          while (head < queue.length) {
            const [index, level] = queue[head++];
            const [x, y, z] = decode(index);
            const belowOpen = y > 0 && !working.has(cellIndex(x, y - 1, z));
            if (belowOpen) {
              const belowIndex = cellIndex(x, y - 1, z);
              const existing = levels.get(belowIndex);
              if (existing == null || existing > 1) {
                levels.set(belowIndex, 1);
                queue.push([belowIndex, 1]);
              }
            }
            const belowCell = y > 0 ? working.get(cellIndex(x, y - 1, z)) : null;
            const belowSolid = y === 0 || Boolean(belowCell && !isFluidCell(belowCell));
            const canSpread = belowSolid || level === 0;
            if (!canSpread) continue;
            const nextLevel = level === 0 ? 1 : level + 1;
            if (nextLevel > maxLevel) continue;
            for (const [ox, oz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
              const nx = x + ox;
              const nz = z + oz;
              if (!inside(nx, y, nz)) continue;
              const nextIndex = cellIndex(nx, y, nz);
              if (working.has(nextIndex)) continue;
              const existing = levels.get(nextIndex);
              if (existing != null && existing <= nextLevel) continue;
              levels.set(nextIndex, nextLevel);
              queue.push([nextIndex, nextLevel]);
            }
          }
          // Write the recomputed flowing cells into the working map.
          if (levels.size) fluidTouched = true;
          for (const [index, level] of levels) {
            const [x, y, z] = decode(index);
            working.set(index, { x, y, z, c: sourceColor, f: level });
            markTouched(x, y, z);
          }
          if (kind !== 'water' || !normalized.infiniteWater) break;
          // Two adjacent water sources with support below turn a flowing cell
          // into a source; rerun the flow pass because the new source can
          // strengthen (or create) nearby flowing water.
          const converted = [];
          for (const cell of working.values()) {
            if (!sourceSet.has(cell.c) || !(Number(cell.f) > 0)) continue;
            let adjacentSources = 0;
            for (const [ox, oz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
              const nx = cell.x + ox;
              const nz = cell.z + oz;
              if (!inside(nx, cell.y, nz)) continue;
              const neighbour = working.get(cellIndex(nx, cell.y, nz));
              if (!neighbour || !sourceSet.has(neighbour.c)) continue;
              if (Number(neighbour.f) > 0) continue;
              adjacentSources += 1;
            }
            if (adjacentSources < 2) continue;
            let supported = cell.y === 0;
            if (!supported && cell.y > 0) {
              const below = working.get(cellIndex(cell.x, cell.y - 1, cell.z));
              if (below) {
                const belowEntry = entryForCell(below);
                supported = belowEntry?.fluid === 'water'
                  ? !(Number(below.f) > 0)
                  : !belowEntry?.fluid;
              }
            }
            if (!supported) continue;
            converted.push(cellIndex(cell.x, cell.y, cell.z));
          }
          if (!converted.length) break;
          if (iterations > 8) break;
          for (const index of converted) {
            const cell = working.get(index);
            if (!cell) continue;
            working.set(index, { x: cell.x, y: cell.y, z: cell.z, c: cell.c });
            infiniteCreated += 1;
            waterSourcesCreated += 1;
            markTouched(cell.x, cell.y, cell.z);
            fluidTouched = true;
          }
        }
      };

      if (hasWater && normalized.flowingWater) {
        runFluid('water', waterIndices);
      }
      if (hasLava && normalized.flowingLava) {
        runFluid('lava', lavaIndices);
      }
      if (fluidTouched) {
        cells = [...working.values()].sort(compareCells);
        changed = true;
      }
    }
  }

  let sameCells = !changed || cells === volume.cells;
  if (changed && !sameCells) {
    const original = volume.cells;
    sameCells = cells.length === original.length && cells.every((cell, index) => {
      const previous = original[index];
      return previous && cell.x === previous.x && cell.y === previous.y && cell.z === previous.z
        && cell.c === previous.c && (cell.s || '') === (previous.s || '')
        && (Number(cell.f) || 0) === (Number(previous.f) || 0);
    });
  }
  if (sameCells) {
    return { volume, changed: false, touched: [], stats: { dirt: 0, waterSources: 0, flowingWater: 0, flowingLava: 0 } };
  }
  const nextVolume = {
    ...volume,
    palette,
    cells,
  };
  const stats = {
    dirt: 0,
    waterSources: waterSourcesCreated || 0,
    flowingWater: 0,
    flowingLava: 0,
  };
  // Derive counters from the final cells for reporting/tests.
  for (const cell of cells) {
    const entry = table[cell.c];
    if (voxelDirtValue(palette[cell.c])) stats.dirt += 1;
    if (entry?.fluid === 'water' && Number(cell.f) > 0) stats.flowingWater += 1;
    if (entry?.fluid === 'lava' && Number(cell.f) > 0) stats.flowingLava += 1;
  }
  return { volume: nextVolume, changed: true, touched, stats };
}
