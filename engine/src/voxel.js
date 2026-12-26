// Palette-indexed sparse voxels: 2D image import, face-culled meshing and a
// deterministic DDA grid raycast.
//
// Volume coordinates are centred on the object origin. Cell (x,y,z) spans
// [x - dx/2, x + 1 - dx/2] * cellSize (and likewise for y/z), so an object
// matrix places the volume's centre directly and the voxel-grid collider's
// centred AABB agrees with the mesh.

import {
  shapeBoxes,
  shapeFaces,
  voxelShapeCode,
  shapeIsCube,
} from './voxel-shapes.js';

// Maximum edited grid extent per axis. Sparse cell storage keeps this cheap;
// larger coordinates would overflow the numeric sparse-cell key packing.
export const MAX_EDIT_DIMENSION = 4096;

function clampByte(value) {
  return Math.max(0, Math.min(255, Math.round(value)));
}

function rgbHex(r, g, b) {
  return `#${[r, g, b].map((value) => clampByte(value).toString(16).padStart(2, '0')).join('')}`;
}

function hexRgb(hex) {
  const match = /^#([0-9a-f]{6})$/i.exec(String(hex || ''));
  if (!match) return [255, 255, 255];
  const int = parseInt(match[1], 16);
  return [int >> 16 & 255, int >> 8 & 255, int & 255];
}

export function volumeSize(volume) {
  const cell = Math.max(1e-6, Number(volume?.cellSize) || 1);
  const dims = volume?.dimensions || [0, 0, 0];
  return [dims[0] * cell, dims[1] * cell, dims[2] * cell];
}

/** Convert RGBA pixel data into an extruded palette-indexed voxel volume. */
export function voxelFromImageData(image, {
  depth = 4,
  cellSize = 1,
  alphaThreshold = 128,
  maxPalette = 256,
  faces = null,
} = {}) {
  const width = Math.max(1, Math.round(image?.width || 0));
  const height = Math.max(1, Math.round(image?.height || 0));
  const data = image?.data;
  if (!data) throw new Error('voxel import needs RGBA image data');
  const layers = Math.max(1, Math.round(Number(depth) || 4));
  const threshold = Math.max(0, Math.min(255, Number(alphaThreshold) || 128));
  const opaque = [];
  const unique = new Map();
  for (let py = 0; py < height; py++) {
    for (let px = 0; px < width; px++) {
      const offset = (py * width + px) * 4;
      if (data[offset + 3] <= threshold) continue;
      const r = data[offset];
      const g = data[offset + 1];
      const b = data[offset + 2];
      opaque.push({ px, py, r, g, b });
      unique.set(`${r},${g},${b}`, [r, g, b]);
    }
  }
  if (!opaque.length) throw new Error('voxel import found no pixels above the alpha threshold');
  let colourEntries = [...unique.values()];
  if (colourEntries.length > maxPalette) {
    // Quantise to 6 levels per channel (216 colours) for photographic inputs.
    const quantised = new Map();
    for (const entry of opaque) {
      const key = `${Math.round(entry.r / 51)},${Math.round(entry.g / 51)},${Math.round(entry.b / 51)}`;
      if (!quantised.has(key)) {
        quantised.set(key, [
          clampByte(Math.round(entry.r / 51) * 51),
          clampByte(Math.round(entry.g / 51) * 51),
          clampByte(Math.round(entry.b / 51) * 51),
        ]);
      }
    }
    colourEntries = [...quantised.values()];
  }
  colourEntries.sort((a, b) => (a[0] - b[0]) || (a[1] - b[1]) || (a[2] - b[2]));
  const palette = colourEntries.map(([r, g, b]) => rgbHex(r, g, b));
  const paletteIndex = new Map(colourEntries.map(([r, g, b], index) => [`${r},${g},${b}`, index]));
  const lookup = (r, g, b) => {
    const direct = paletteIndex.get(`${r},${g},${b}`);
    if (direct !== undefined) return direct;
    const qr = clampByte(Math.round(r / 51) * 51);
    const qg = clampByte(Math.round(g / 51) * 51);
    const qb = clampByte(Math.round(b / 51) * 51);
    const quantised = paletteIndex.get(`${qr},${qg},${qb}`);
    if (quantised !== undefined) return quantised;
    const exact = palette.indexOf(rgbHex(r, g, b));
    return exact >= 0 ? exact : 0;
  };
  const cells = [];
  for (const pixel of opaque) {
    const c = lookup(pixel.r, pixel.g, pixel.b);
    // Image y is top-down; voxel y is bottom-up so the mesh renders upright.
    const x = pixel.px;
    const y = height - 1 - pixel.py;
    for (let z = 0; z < layers; z++) cells.push({ x, y, z, c });
  }
  cells.sort((a, b) => (a.z - b.z) || (a.y - b.y) || (a.x - b.x));
  const volume = {
    dimensions: [width, height, layers],
    palette,
    cells,
    cellSize: Math.max(1e-4, Number(cellSize) || 1),
  };
  if (faces && typeof faces === 'object') volume.faces = JSON.parse(JSON.stringify(faces));
  return volume;
}

const FACES = [
  {
    name: 'front',
    normal: [0, 0, 1],
    corners: [[0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]],
  },
  {
    name: 'back',
    normal: [0, 0, -1],
    corners: [[1, 0, 0], [0, 0, 0], [0, 1, 0], [1, 1, 0]],
  },
  {
    name: 'right',
    normal: [1, 0, 0],
    corners: [[1, 0, 1], [1, 0, 0], [1, 1, 0], [1, 1, 1]],
  },
  {
    name: 'left',
    normal: [-1, 0, 0],
    corners: [[0, 0, 0], [0, 0, 1], [0, 1, 1], [0, 1, 0]],
  },
  {
    name: 'top',
    normal: [0, 1, 0],
    corners: [[0, 1, 1], [1, 1, 1], [1, 1, 0], [0, 1, 0]],
  },
  {
    name: 'bottom',
    normal: [0, -1, 0],
    corners: [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]],
  },
];

const QUAD_ORDER = [0, 1, 2, 0, 2, 3];
const WHITE_RGB = [1, 1, 1];
const voxelMeshCache = new WeakMap();
const shapeFaceCache = new Map();
const colourChannelCache = new Map();

function colourChannels(hex) {
  const key = String(hex || '');
  const cached = colourChannelCache.get(key);
  if (cached) return cached;
  const [r, g, b] = hexRgb(hex);
  const value = [r / 255, g / 255, b / 255];
  colourChannelCache.set(key, value);
  return value;
}

/** Shape faces with cached boundary offsets and triangle-fan indices. */
function preparedShapeFaces(shape) {
  const cached = shapeFaceCache.get(shape);
  if (cached) return cached;
  const prepared = shapeFaces(shape).map((face) => {
    const vertices = face.vertices || [];
    const tri = [];
    for (let i = 1; i < vertices.length - 1; i++) tri.push(0, i, i + 1);
    const boundary = boundaryNeighbor({ normal: face.normal, vertices });
    return {
      name: face.name,
      normal: face.normal,
      normalKey: `${face.normal[0]},${face.normal[1]},${face.normal[2]}`,
      vertices,
      tri,
      boundary,
    };
  });
  shapeFaceCache.set(shape, prepared);
  return prepared;
}

function cellFaceColour(cell, face, paletteColors, overrides, cellOverride, globalFaceOverrides) {
  if (overrides) {
    if (cellOverride) {
      const local = cellOverride[face.name] || cellOverride[face.normalKey];
      if (typeof local === 'string') return colourChannels(local);
    }
    if (globalFaceOverrides) {
      const global = globalFaceOverrides[face.name];
      if (typeof global === 'string') return colourChannels(global);
    }
  }
  return paletteColors[cell.c] || WHITE_RGB;
}

/** Offset to the neighbouring cell when a face lies flat on a cell boundary. */
function boundaryNeighbor(face) {
  for (let axis = 0; axis < 3; axis++) {
    const normal = face.normal[axis];
    if (Math.abs(normal) < 0.5) continue;
    const value = normal > 0 ? 1 : 0;
    if (!face.vertices.every((vertex) => Math.abs(vertex[axis] - value) < 1e-6)) return null;
    const offset = [0, 0, 0];
    offset[axis] = normal > 0 ? 1 : -1;
    return offset;
  }
  return null;
}

// Build a triangle-list mesh of only exposed voxel faces ("face culling").
//
// The hot path uses padded numeric cell keys instead of string keys, counts
// vertices first and fills typed arrays directly. Large volumes are edited one
// immutable copy at a time; memoizing the result per volume object keeps the
// stats panel, retained WebGL2 upload and CPU fallback from meshing the same
// volume twice. `voxelMeshPacked` writes the backend's 12-float interleaved
// layout directly, avoiding a second full-size copy in uploadMesh.
// Keep only recent immutable volumes: history snapshots retain old volume
// objects, so a WeakMap of multi-megabyte meshes would keep every undo step's
// geometry alive and bloat memory during long voxel editing sessions.
function lruCache(limit) {
  const map = new Map();
  return {
    get(key) {
      if (!map.has(key)) return undefined;
      const value = map.get(key);
      map.delete(key);
      map.set(key, value);
      return value;
    },
    set(key, value) {
      map.delete(key);
      map.set(key, value);
      while (map.size > limit) map.delete(map.keys().next().value);
    },
  };
}
const attributeMeshCache = lruCache(4);
const packedMeshCache = lruCache(4);
const voxelStatsCache = new WeakMap();
const rayMetaCache = new WeakMap();
const GREEDY_MIN_CELLS = 1024;

const GREEDY_DIRECTIONS = [
  { face: 0, axis: 2, sign: 1, uAxis: 0, vAxis: 1 }, // +Z front
  { face: 1, axis: 2, sign: -1, uAxis: 0, vAxis: 1 }, // -Z back
  { face: 2, axis: 0, sign: 1, uAxis: 1, vAxis: 2 }, // +X right
  { face: 3, axis: 0, sign: -1, uAxis: 1, vAxis: 2 }, // -X left
  { face: 4, axis: 1, sign: 1, uAxis: 0, vAxis: 2 }, // +Y top
  { face: 5, axis: 1, sign: -1, uAxis: 0, vAxis: 2 }, // -Y bottom
];

function colourKeyOf(colour) {
  return ((Math.round(colour[0] * 255) << 16) | (Math.round(colour[1] * 255) << 8) | Math.round(colour[2] * 255)) >>> 0;
}

// Four outward-wound corners for a merged cube face rectangle in cell-index
// coordinates. `plane` is the boundary coordinate along the normal axis; u0/v0
// are cell start coordinates and w/h are merged extents along uAxis/vAxis.
function greedyQuadCorners(faceIndex, plane, u0, v0, w, h) {
  const u1 = u0 + w;
  const v1 = v0 + h;
  if (faceIndex === 0) return [u0, v0, plane, u1, v0, plane, u1, v1, plane, u0, v1, plane];
  if (faceIndex === 1) return [u1, v0, plane, u0, v0, plane, u0, v1, plane, u1, v1, plane];
  if (faceIndex === 2) return [plane, u0, v1, plane, u0, v0, plane, u1, v0, plane, u1, v1];
  if (faceIndex === 3) return [plane, u0, v0, plane, u0, v1, plane, u1, v1, plane, u1, v0];
  if (faceIndex === 4) return [u0, plane, v1, u1, plane, v1, u1, plane, v0, u0, plane, v0];
  return [u0, plane, v0, u1, plane, v0, u1, plane, v1, u0, plane, v1];
}

function analyzeVoxelVolume(volume, { collectQuads = false } = {}) {
  const dims = volume?.dimensions || [0, 0, 0];
  const dx = Math.max(1, Math.ceil(Number(dims[0]) || 0));
  const dy = Math.max(1, Math.ceil(Number(dims[1]) || 0));
  const dz = Math.max(1, Math.ceil(Number(dims[2]) || 0));
  const cellSize = Math.max(1e-6, Number(volume?.cellSize) || 1);
  const offsets = [dims[0] / 2, dims[1] / 2, dims[2] / 2];
  const strideX = 1;
  const strideY = dx + 2;
  const strideZ = (dx + 2) * (dy + 2);
  const cells = volume?.cells || [];
  const paddedCount = strideZ * (dz + 2);
  // Dense numeric occupancy for ordinary volumes: direct typed-array lookups
  // are much faster than a Map during face culling. Very large coordinate
  // spaces keep the sparse Map fallback. Value 1 = full cube, 2 = partial.
  const dense = paddedCount <= 3_000_000 && (paddedCount <= 65_536 || cells.length * 24 >= paddedCount);
  const grid = dense ? new Uint8Array(paddedCount) : null;
  const occupancy = dense ? null : new Map();
  const cellKeys = new Int32Array(cells.length);
  let allCubes = true;
  for (let i = 0; i < cells.length; i++) {
    const cell = cells[i];
    const code = cell.s ? voxelShapeCode(cell) : 'cube';
    if (code !== 'cube') allCubes = false;
    const key = (cell.x + 1) * strideX + (cell.y + 1) * strideY + (cell.z + 1) * strideZ;
    cellKeys[i] = key;
    if (dense) grid[key] = code === 'cube' ? 1 : 2;
    else occupancy.set(key, code === 'cube' ? 1 : 2);
  }
  const paletteColors = (volume?.palette || []).map((hex) => {
    const [r, g, b] = hexRgb(hex);
    return [r / 255, g / 255, b / 255];
  });
  const overrides = volume?.faces && typeof volume.faces === 'object' ? volume.faces : null;
  const hasGlobalOverrides = overrides
    ? FACES.some((face) => typeof overrides[face.name] === 'string')
    : false;
  const faceKeyDeltas = FACES.map((face) => (
    face.normal[0] * strideX + face.normal[1] * strideY + face.normal[2] * strideZ
  ));
  const lookup = (key) => (dense ? grid[key] : (occupancy.get(key) || 0));

  // Greedy meshing merges coplanar same-colour cube faces into rectangles.
  // Only large all-cube volumes pay for the merge; smaller and mixed-shape
  // volumes keep exact per-face counts (the 672-face railing, block probes).
  if (allCubes && cells.length >= GREEDY_MIN_CELLS) {
    const colourByKey = new Map();
    const paletteColorKeys = new Array(paletteColors.length);
    for (let i = 0; i < paletteColors.length; i++) {
      const colour = paletteColors[i] || WHITE_RGB;
      const key = colourKeyOf(colour);
      paletteColorKeys[i] = key;
      if (!colourByKey.has(key)) colourByKey.set(key, colour);
    }
    const quads = collectQuads ? [] : null;
    let quadCount = 0;
    const gridDims = [dx, dy, dz];
    for (const dir of GREEDY_DIRECTIONS) {
      const du = gridDims[dir.uAxis];
      const dv = gridDims[dir.vAxis];
      const planes = new Map();
      const faceDelta = faceKeyDeltas[dir.face];
      for (let i = 0; i < cells.length; i++) {
        if (lookup(cellKeys[i] + faceDelta) !== 0) continue;
        const cell = cells[i];
        let colour;
        if (!overrides) {
          colour = paletteColors[cell.c] || WHITE_RGB;
        } else {
          const entry = overrides[`${cell.x},${cell.y},${cell.z}`];
          const cellOverride = entry && typeof entry === 'object' ? entry : null;
          colour = cellFaceColour(cell, FACES[dir.face], paletteColors, overrides, cellOverride, hasGlobalOverrides ? overrides : null);
          const key = colourKeyOf(colour);
          if (!colourByKey.has(key)) colourByKey.set(key, colour);
        }
        const colorKey = colourKeyOf(colour);
        const planeCoord = cell[dir.axis === 0 ? 'x' : dir.axis === 1 ? 'y' : 'z'] + (dir.sign > 0 ? 1 : 0);
        let plane = planes.get(planeCoord);
        if (!plane) {
          plane = new Map();
          planes.set(planeCoord, plane);
        }
        const u = cell[dir.uAxis === 0 ? 'x' : dir.uAxis === 1 ? 'y' : 'z'];
        const v = cell[dir.vAxis === 0 ? 'x' : dir.vAxis === 1 ? 'y' : 'z'];
        plane.set(u + v * du, colorKey);
      }
      for (const [planeCoord, plane] of planes) {
        const entries = [...plane.entries()];
        entries.sort((a, b) => {
          const va = Math.floor(a[0] / du);
          const vb = Math.floor(b[0] / du);
          return (va - vb) || ((a[0] % du) - (b[0] % du));
        });
        const used = new Set();
        for (const [rawKey, colorKey] of entries) {
          if (used.has(rawKey)) continue;
          const v0 = Math.floor(rawKey / du);
          const u0 = rawKey - v0 * du;
          let w = 1;
          while (u0 + w < du) {
            const key = v0 * du + u0 + w;
            if (plane.get(key) !== colorKey || used.has(key)) break;
            w += 1;
          }
          let h = 1;
          outer: while (v0 + h < dv) {
            for (let i = 0; i < w; i++) {
              const key = (v0 + h) * du + u0 + i;
              if (plane.get(key) !== colorKey || used.has(key)) break outer;
            }
            h += 1;
          }
          for (let j = 0; j < h; j++) {
            for (let i = 0; i < w; i++) used.add((v0 + j) * du + u0 + i);
          }
          quadCount += 1;
          if (quads) {
            quads.push({
              face: dir.face,
              corners: greedyQuadCorners(dir.face, planeCoord, u0, v0, w, h),
              colour: colourByKey.get(colorKey) || WHITE_RGB,
            });
          }
        }
      }
    }
    return {
      cells, occupancy, dense, grid, allCubes, strideX, strideY, strideZ, offsets, cellSize,
      paletteColors, overrides, hasGlobalOverrides, faceKeyDeltas, cellKeys,
      greedy: true, greedyQuads: quads, vertexCount: quadCount * 6, faceCount: quadCount,
    };
  }

  let vertexCount = 0;
  let faceCount = 0;
  for (let i = 0; i < cells.length; i++) {
    const cell = cells[i];
    const key = cellKeys[i];
    const shape = allCubes ? 'cube' : (cell.s ? voxelShapeCode(cell) : 'cube');
    if (shape === 'cube') {
      for (let f = 0; f < FACES.length; f++) {
        if (lookup(key + faceKeyDeltas[f]) !== 0 && (allCubes || lookup(key + faceKeyDeltas[f]) === 1)) continue;
        vertexCount += 6;
        faceCount += 1;
      }
      continue;
    }
    const faces = preparedShapeFaces(shape);
    for (const face of faces) {
      if (face.boundary) {
        const off = face.boundary;
        const neighbour = lookup(key + off[0] * strideX + off[1] * strideY + off[2] * strideZ);
        if (neighbour === 1) continue;
      }
      vertexCount += face.tri.length;
      faceCount += 1;
    }
  }
  return {
    cells, occupancy, dense, grid, allCubes, strideX, strideY, strideZ, offsets, cellSize,
    paletteColors, overrides, hasGlobalOverrides, faceKeyDeltas, cellKeys,
    greedy: false, greedyQuads: null, vertexCount, faceCount,
  };
}

function fillGreedyAttribute(analysis) {
  const { greedyQuads, offsets, cellSize, vertexCount } = analysis;
  const positions = new Float32Array(vertexCount * 3);
  const normals = new Float32Array(vertexCount * 3);
  const colors = new Float32Array(vertexCount * 4);
  let vp = 0;
  let cp = 0;
  for (const quad of greedyQuads) {
    const normal = FACES[quad.face].normal;
    const colour = quad.colour;
    for (let o = 0; o < QUAD_ORDER.length; o++) {
      const base = QUAD_ORDER[o] * 3;
      positions[vp] = (quad.corners[base] - offsets[0]) * cellSize;
      positions[vp + 1] = (quad.corners[base + 1] - offsets[1]) * cellSize;
      positions[vp + 2] = (quad.corners[base + 2] - offsets[2]) * cellSize;
      normals[vp] = normal[0];
      normals[vp + 1] = normal[1];
      normals[vp + 2] = normal[2];
      vp += 3;
      colors[cp] = colour[0];
      colors[cp + 1] = colour[1];
      colors[cp + 2] = colour[2];
      colors[cp + 3] = 1;
      cp += 4;
    }
  }
  return { positions, normals, colors };
}

function fillGreedyPacked(analysis) {
  const { greedyQuads, offsets, cellSize, vertexCount } = analysis;
  const data = new Float32Array(vertexCount * 12);
  let dp = 0;
  for (const quad of greedyQuads) {
    const normal = FACES[quad.face].normal;
    const colour = quad.colour;
    for (let o = 0; o < QUAD_ORDER.length; o++) {
      const base = QUAD_ORDER[o] * 3;
      data[dp] = (quad.corners[base] - offsets[0]) * cellSize;
      data[dp + 1] = (quad.corners[base + 1] - offsets[1]) * cellSize;
      data[dp + 2] = (quad.corners[base + 2] - offsets[2]) * cellSize;
      data[dp + 3] = normal[0];
      data[dp + 4] = normal[1];
      data[dp + 5] = normal[2];
      data[dp + 8] = colour[0];
      data[dp + 9] = colour[1];
      data[dp + 10] = colour[2];
      data[dp + 11] = 1;
      dp += 12;
    }
  }
  return data;
}

function fillAttributeGeometry(analysis) {
  if (analysis.greedy) return fillGreedyAttribute(analysis);
  const {
    cells, occupancy, dense, grid, allCubes, strideX, strideY, strideZ, offsets, cellSize,
    paletteColors, overrides, hasGlobalOverrides, faceKeyDeltas, vertexCount,
  } = analysis;
  const positions = new Float32Array(vertexCount * 3);
  const normals = new Float32Array(vertexCount * 3);
  const colors = new Float32Array(vertexCount * 4);
  let vp = 0;
  let cp = 0;
  for (const cell of cells) {
    const key = (cell.x + 1) * strideX + (cell.y + 1) * strideY + (cell.z + 1) * strideZ;
    const shape = allCubes ? 'cube' : (cell.s ? voxelShapeCode(cell) : 'cube');
    let cellOverride = null;
    if (overrides) {
      const entry = overrides[`${cell.x},${cell.y},${cell.z}`];
      if (entry && typeof entry === 'object') cellOverride = entry;
    }
    const baseX = (cell.x - offsets[0]) * cellSize;
    const baseY = (cell.y - offsets[1]) * cellSize;
    const baseZ = (cell.z - offsets[2]) * cellSize;
    if (shape === 'cube') {
      for (let f = 0; f < FACES.length; f++) {
        const face = FACES[f];
        const neighbourKey = key + faceKeyDeltas[f];
        const neighbour = dense ? grid[neighbourKey] : (occupancy.get(neighbourKey) || 0);
        if (allCubes ? neighbour !== 0 : neighbour === 1) continue;
        const colour = overrides
          ? cellFaceColour(cell, face, paletteColors, overrides, cellOverride, hasGlobalOverrides ? overrides : null)
          : (paletteColors[cell.c] || WHITE_RGB);
        const corners = face.corners;
        const normal = face.normal;
        for (let o = 0; o < QUAD_ORDER.length; o++) {
          const corner = corners[QUAD_ORDER[o]];
          positions[vp] = baseX + corner[0] * cellSize;
          positions[vp + 1] = baseY + corner[1] * cellSize;
          positions[vp + 2] = baseZ + corner[2] * cellSize;
          normals[vp] = normal[0];
          normals[vp + 1] = normal[1];
          normals[vp + 2] = normal[2];
          vp += 3;
          colors[cp] = colour[0];
          colors[cp + 1] = colour[1];
          colors[cp + 2] = colour[2];
          colors[cp + 3] = 1;
          cp += 4;
        }
      }
      continue;
    }
    const faces = preparedShapeFaces(shape);
    for (const face of faces) {
      if (face.boundary) {
        const off = face.boundary;
        const neighbourKey = key + off[0] * strideX + off[1] * strideY + off[2] * strideZ;
        const neighbour = dense ? grid[neighbourKey] : (occupancy.get(neighbourKey) || 0);
        if (neighbour === 1) continue;
      }
      const colour = overrides
        ? cellFaceColour(cell, face, paletteColors, overrides, cellOverride, hasGlobalOverrides ? overrides : null)
        : (paletteColors[cell.c] || WHITE_RGB);
      const vertices = face.vertices;
      const normal = face.normal;
      for (let t = 0; t < face.tri.length; t++) {
        const corner = vertices[face.tri[t]];
        positions[vp] = baseX + corner[0] * cellSize;
        positions[vp + 1] = baseY + corner[1] * cellSize;
        positions[vp + 2] = baseZ + corner[2] * cellSize;
        normals[vp] = normal[0];
        normals[vp + 1] = normal[1];
        normals[vp + 2] = normal[2];
        vp += 3;
        colors[cp] = colour[0];
        colors[cp + 1] = colour[1];
        colors[cp + 2] = colour[2];
        colors[cp + 3] = 1;
        cp += 4;
      }
    }
  }
  return { positions, normals, colors };
}

function fillPackedGeometry(analysis) {
  if (analysis.greedy) return fillGreedyPacked(analysis);
  const {
    cells, occupancy, dense, grid, allCubes, strideX, strideY, strideZ, offsets, cellSize,
    paletteColors, overrides, hasGlobalOverrides, faceKeyDeltas, vertexCount,
  } = analysis;
  // 12 floats per vertex, matching backend-webgl2 uploadMesh:
  // position(3), normal(3), uv(2), colour(4). UVs stay zero for voxels.
  const data = new Float32Array(vertexCount * 12);
  let dp = 0;
  for (const cell of cells) {
    const key = (cell.x + 1) * strideX + (cell.y + 1) * strideY + (cell.z + 1) * strideZ;
    const shape = allCubes ? 'cube' : (cell.s ? voxelShapeCode(cell) : 'cube');
    let cellOverride = null;
    if (overrides) {
      const entry = overrides[`${cell.x},${cell.y},${cell.z}`];
      if (entry && typeof entry === 'object') cellOverride = entry;
    }
    const baseX = (cell.x - offsets[0]) * cellSize;
    const baseY = (cell.y - offsets[1]) * cellSize;
    const baseZ = (cell.z - offsets[2]) * cellSize;
    if (shape === 'cube') {
      for (let f = 0; f < FACES.length; f++) {
        const face = FACES[f];
        const neighbourKey = key + faceKeyDeltas[f];
        const neighbour = dense ? grid[neighbourKey] : (occupancy.get(neighbourKey) || 0);
        if (allCubes ? neighbour !== 0 : neighbour === 1) continue;
        const colour = overrides
          ? cellFaceColour(cell, face, paletteColors, overrides, cellOverride, hasGlobalOverrides ? overrides : null)
          : (paletteColors[cell.c] || WHITE_RGB);
        const corners = face.corners;
        const normal = face.normal;
        for (let o = 0; o < QUAD_ORDER.length; o++) {
          const corner = corners[QUAD_ORDER[o]];
          data[dp] = baseX + corner[0] * cellSize;
          data[dp + 1] = baseY + corner[1] * cellSize;
          data[dp + 2] = baseZ + corner[2] * cellSize;
          data[dp + 3] = normal[0];
          data[dp + 4] = normal[1];
          data[dp + 5] = normal[2];
          data[dp + 8] = colour[0];
          data[dp + 9] = colour[1];
          data[dp + 10] = colour[2];
          data[dp + 11] = 1;
          dp += 12;
        }
      }
      continue;
    }
    const faces = preparedShapeFaces(shape);
    for (const face of faces) {
      if (face.boundary) {
        const off = face.boundary;
        const neighbourKey = key + off[0] * strideX + off[1] * strideY + off[2] * strideZ;
        const neighbour = dense ? grid[neighbourKey] : (occupancy.get(neighbourKey) || 0);
        if (neighbour === 1) continue;
      }
      const colour = overrides
        ? cellFaceColour(cell, face, paletteColors, overrides, cellOverride, hasGlobalOverrides ? overrides : null)
        : (paletteColors[cell.c] || WHITE_RGB);
      const vertices = face.vertices;
      const normal = face.normal;
      for (let t = 0; t < face.tri.length; t++) {
        const corner = vertices[face.tri[t]];
        data[dp] = baseX + corner[0] * cellSize;
        data[dp + 1] = baseY + corner[1] * cellSize;
        data[dp + 2] = baseZ + corner[2] * cellSize;
        data[dp + 3] = normal[0];
        data[dp + 4] = normal[1];
        data[dp + 5] = normal[2];
        data[dp + 8] = colour[0];
        data[dp + 9] = colour[1];
        data[dp + 10] = colour[2];
        data[dp + 11] = 1;
        dp += 12;
      }
    }
  }
  return data;
}

function cacheStats(volume, analysis) {
  const stats = {
    faces: analysis.faceCount,
    vertices: analysis.vertexCount,
    triangles: analysis.vertexCount / 3,
    voxels: analysis.cells.length,
  };
  if (volume && typeof volume === 'object') voxelStatsCache.set(volume, stats);
  return stats;
}

export function voxelMesh(volume) {
  if (volume && typeof volume === 'object') {
    const cached = attributeMeshCache.get(volume);
    if (cached) return cached;
  }
  const analysis = analyzeVoxelVolume(volume, { collectQuads: true });
  const attributes = fillAttributeGeometry(analysis);
  const stats = cacheStats(volume, analysis);
  const mesh = {
    positions: attributes.positions,
    normals: attributes.normals,
    colors: attributes.colors,
    vertexCount: stats.vertices,
    triangleCount: stats.triangles,
    faces: stats.faces,
    voxels: stats.voxels,
  };
  if (volume && typeof volume === 'object') attributeMeshCache.set(volume, mesh);
  return mesh;
}

export function voxelMeshPacked(volume) {
  if (volume && typeof volume === 'object') {
    const cached = packedMeshCache.get(volume);
    if (cached) return cached;
  }
  const analysis = analyzeVoxelVolume(volume, { collectQuads: true });
  const data = fillPackedGeometry(analysis);
  const stats = cacheStats(volume, analysis);
  const mesh = {
    data,
    vertexCount: stats.vertices,
    triangleCount: stats.triangles,
    faces: stats.faces,
    voxels: stats.voxels,
  };
  if (volume && typeof volume === 'object') packedMeshCache.set(volume, mesh);
  return mesh;
}

export function voxelChunkKey(cx, cy, cz) {
  // Chunk indices can reach 127 for the 4096-cell edit bound (32 px chunks).
  // A 4096 stride keeps the numeric key collision-free well past that limit;
  // the old 64 stride collided at cx=64 / cy=1.
  return cx + cy * 4096 + cz * 4096 * 4096;
}

function hashMix(hash, value) {
  return Math.imul(hash ^ (value >>> 0), 16777619) >>> 0;
}

function hashText(hash, text) {
  if (!text) return hashMix(hash, 0);
  const str = String(text);
  let h = hash;
  for (let i = 0; i < str.length; i++) h = hashMix(h, str.charCodeAt(i) + i);
  return hashMix(h, str.length);
}

/**
 * Split a large all-cube volume into fixed chunks and return a content hash per
 * chunk (including a 1-cell halo so an edit at a chunk boundary invalidates the
 * adjacent chunk too). The editor's retained renderer reuses the packed GPU
 * meshes of unchanged chunks instead of remeshing a 60k+ cell level per brush
 * move. Returns `eligible: false` for mixed shapes or small volumes.
 */
export function voxelChunkSignatures(volume, chunkSize = 32) {
  const cells = volume?.cells || [];
  const dims = volume?.dimensions || [0, 0, 0];
  const eligibleBase = cells.length >= GREEDY_MIN_CELLS && dims[0] > chunkSize
    || cells.length >= GREEDY_MIN_CELLS && dims[1] > chunkSize
    || cells.length >= GREEDY_MIN_CELLS && dims[2] > chunkSize;
  if (!eligibleBase) return { eligible: false, chunkSize, chunks: new Map(), volumeKey: 0 };
  for (const cell of cells) {
    if (cell.s && !shapeIsCube(voxelShapeCode(cell))) {
      return { eligible: false, chunkSize, chunks: new Map(), volumeKey: 0 };
    }
  }
  let volumeKey = 2166136261;
  volumeKey = hashMix(volumeKey, dims[0]);
  volumeKey = hashMix(volumeKey, dims[1]);
  volumeKey = hashMix(volumeKey, dims[2]);
  volumeKey = hashText(volumeKey, String(volume.cellSize ?? 1));
  volumeKey = hashText(volumeKey, (volume.palette || []).join('|'));
  if (volume.faces && typeof volume.faces === 'object') {
    volumeKey = hashText(volumeKey, JSON.stringify(volume.faces));
  } else {
    volumeKey = hashMix(volumeKey, 0);
  }
  volumeKey = hashMix(volumeKey, chunkSize);
  const cxCount = Math.ceil(dims[0] / chunkSize);
  const cyCount = Math.ceil(dims[1] / chunkSize);
  const czCount = Math.ceil(dims[2] / chunkSize);
  const chunks = new Map();
  const accumulate = (cx, cy, cz, cellHash) => {
    if (cx < 0 || cy < 0 || cz < 0 || cx >= cxCount || cy >= cyCount || cz >= czCount) return;
    const key = voxelChunkKey(cx, cy, cz);
    let entry = chunks.get(key);
    if (!entry) {
      entry = { key, cx, cy, cz, hash: 2166136261 };
      chunks.set(key, entry);
    }
    entry.hash = hashMix(entry.hash, cellHash);
  };
  for (const cell of cells) {
    let h = 2166136261;
    h = hashMix(h, cell.x + 4096);
    h = hashMix(h, cell.y + 4096);
    h = hashMix(h, cell.z + 4096);
    h = hashMix(h, cell.c + 1);
    const cx = Math.floor(cell.x / chunkSize);
    const cy = Math.floor(cell.y / chunkSize);
    const cz = Math.floor(cell.z / chunkSize);
    accumulate(cx, cy, cz, h);
    const lx = cell.x - cx * chunkSize;
    const ly = cell.y - cy * chunkSize;
    const lz = cell.z - cz * chunkSize;
    if (lx === 0) accumulate(cx - 1, cy, cz, h);
    if (lx === chunkSize - 1) accumulate(cx + 1, cy, cz, h);
    if (ly === 0) accumulate(cx, cy - 1, cz, h);
    if (ly === chunkSize - 1) accumulate(cx, cy + 1, cz, h);
    if (lz === 0) accumulate(cx, cy, cz - 1, h);
    if (lz === chunkSize - 1) accumulate(cx, cy, cz + 1, h);
  }
  return { eligible: true, chunkSize, chunks, volumeKey };
}

/**
 * Build one chunk's packed interleaved geometry for a large all-cube volume.
 * Faces are culled against a 1-cell halo from neighbouring chunks and merged
 * greedily within the chunk; world positions still use the full volume's
 * centring and cell size, so chunk meshes line up exactly with a full mesh.
 */
export function voxelChunkMeshPacked(volume, chunk, chunkSize = 32) {
  const dims = volume?.dimensions || [0, 0, 0];
  const cellSize = Math.max(1e-6, Number(volume?.cellSize) || 1);
  const offsets = [dims[0] / 2, dims[1] / 2, dims[2] / 2];
  const x0 = chunk.cx * chunkSize;
  const y0 = chunk.cy * chunkSize;
  const z0 = chunk.cz * chunkSize;
  const cw = Math.min(chunkSize, dims[0] - x0);
  const ch = Math.min(chunkSize, dims[1] - y0);
  const cd = Math.min(chunkSize, dims[2] - z0);
  if (cw <= 0 || ch <= 0 || cd <= 0) {
    return { data: new Float32Array(0), vertexCount: 0, triangleCount: 0, faces: 0, voxels: 0 };
  }
  const sx = cw + 2;
  const sy = ch + 2;
  const sz = cd + 2;
  const grid = new Uint8Array(sx * sy * sz);
  const cells = volume.cells || [];
  const padKey = (x, y, z) => (x - x0 + 1) + (y - y0 + 1) * sx + (z - z0 + 1) * sx * sy;
  // Locate the z range in the sorted compact cell list (binary search), then
  // populate the chunk occupancy plus its 1-cell halo.
  const zLow = z0 - 1;
  const zHigh = Math.min(dims[2], z0 + cd + 1);
  let lo = 0;
  let hi = cells.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (cells[mid].z < zLow) lo = mid + 1;
    else hi = mid;
  }
  const chunkCells = [];
  for (let i = lo; i < cells.length; i++) {
    const cell = cells[i];
    if (cell.z >= zHigh) break;
    if (cell.x < x0 - 1 || cell.x > x0 + cw || cell.y < y0 - 1 || cell.y > y0 + ch) continue;
    grid[padKey(cell.x, cell.y, cell.z)] = 1;
    if (cell.x >= x0 && cell.x < x0 + cw && cell.y >= y0 && cell.y < y0 + ch && cell.z >= z0 && cell.z < z0 + cd) {
      chunkCells.push(cell);
    }
  }
  if (!chunkCells.length) {
    return { data: new Float32Array(0), vertexCount: 0, triangleCount: 0, faces: 0, voxels: 0 };
  }
  const paletteColors = (volume.palette || []).map((hex) => {
    const [r, g, b] = hexRgb(hex);
    return [r / 255, g / 255, b / 255];
  });
  const overrides = volume.faces && typeof volume.faces === 'object' ? volume.faces : null;
  const hasGlobalOverrides = overrides
    ? FACES.some((face) => typeof overrides[face.name] === 'string')
    : false;
  const colourByKey = new Map();
  const paletteColorKeys = paletteColors.map((colour) => {
    const key = colourKeyOf(colour || WHITE_RGB);
    if (!colourByKey.has(key)) colourByKey.set(key, colour || WHITE_RGB);
    return key;
  });
  const base = [x0, y0, z0];
  const localDeltas = FACES.map((face) => face.normal[0] + face.normal[1] * sx + face.normal[2] * sx * sy);
  const quads = [];
  const localDims = [cw, ch, cd];
  for (const dir of GREEDY_DIRECTIONS) {
    const du = localDims[dir.uAxis];
    const dv = localDims[dir.vAxis];
    const planes = new Map();
    const delta = localDeltas[dir.face];
    for (const cell of chunkCells) {
      const key = padKey(cell.x, cell.y, cell.z);
      if (grid[key + delta] !== 0) continue;
      let colour;
      if (!overrides) {
        colour = paletteColors[cell.c] || WHITE_RGB;
      } else {
        const entry = overrides[`${cell.x},${cell.y},${cell.z}`];
        const cellOverride = entry && typeof entry === 'object' ? entry : null;
        colour = cellFaceColour(cell, FACES[dir.face], paletteColors, overrides, cellOverride, hasGlobalOverrides ? overrides : null);
        const keyOut = colourKeyOf(colour);
        if (!colourByKey.has(keyOut)) colourByKey.set(keyOut, colour);
      }
      const colorKey = overrides ? colourKeyOf(colour) : (paletteColorKeys[cell.c] ?? 0xffffff);
      const lx = cell.x - x0;
      const ly = cell.y - y0;
      const lz = cell.z - z0;
      const local = [lx, ly, lz];
      const planeCoord = local[dir.axis] + (dir.sign > 0 ? 1 : 0);
      let plane = planes.get(planeCoord);
      if (!plane) {
        plane = new Map();
        planes.set(planeCoord, plane);
      }
      plane.set(local[dir.uAxis] + local[dir.vAxis] * du, colorKey);
    }
    for (const [planeCoord, plane] of planes) {
      const entries = [...plane.entries()];
      entries.sort((a, b) => {
        const va = Math.floor(a[0] / du);
        const vb = Math.floor(b[0] / du);
        return (va - vb) || ((a[0] % du) - (b[0] % du));
      });
      const used = new Set();
      for (const [rawKey, colorKey] of entries) {
        if (used.has(rawKey)) continue;
        const v0 = Math.floor(rawKey / du);
        const u0 = rawKey - v0 * du;
        let w = 1;
        while (u0 + w < du) {
          const key = v0 * du + u0 + w;
          if (plane.get(key) !== colorKey || used.has(key)) break;
          w += 1;
        }
        let h = 1;
        outer: while (v0 + h < dv) {
          for (let i = 0; i < w; i++) {
            const key = (v0 + h) * du + u0 + i;
            if (plane.get(key) !== colorKey || used.has(key)) break outer;
          }
          h += 1;
        }
        for (let j = 0; j < h; j++) {
          for (let i = 0; i < w; i++) used.add((v0 + j) * du + u0 + i);
        }
        const globalPlane = base[dir.axis] + planeCoord;
        const globalU = base[dir.uAxis] + u0;
        const globalV = base[dir.vAxis] + v0;
        quads.push({
          face: dir.face,
          corners: greedyQuadCorners(dir.face, globalPlane, globalU, globalV, w, h),
          colour: colourByKey.get(colorKey) || WHITE_RGB,
        });
      }
    }
  }
  const vertexCount = quads.length * 6;
  const data = new Float32Array(vertexCount * 12);
  let dp = 0;
  for (const quad of quads) {
    const normal = FACES[quad.face].normal;
    const colour = quad.colour;
    for (let o = 0; o < QUAD_ORDER.length; o++) {
      const corner = QUAD_ORDER[o] * 3;
      data[dp] = (quad.corners[corner] - offsets[0]) * cellSize;
      data[dp + 1] = (quad.corners[corner + 1] - offsets[1]) * cellSize;
      data[dp + 2] = (quad.corners[corner + 2] - offsets[2]) * cellSize;
      data[dp + 3] = normal[0];
      data[dp + 4] = normal[1];
      data[dp + 5] = normal[2];
      data[dp + 8] = colour[0];
      data[dp + 9] = colour[1];
      data[dp + 10] = colour[2];
      data[dp + 11] = 1;
      dp += 12;
    }
  }
  return {
    data,
    vertexCount,
    triangleCount: vertexCount / 3,
    faces: quads.length,
    voxels: volume.cells?.length || 0,
  };
}

/** Store externally computed face/vertex counts for a volume (chunked meshes). */
export function registerVoxelMeshStats(volume, stats) {
  if (!volume || typeof volume !== 'object' || !stats) return;
  voxelStatsCache.set(volume, {
    faces: Number(stats.faces) || 0,
    vertices: Number(stats.vertices) || 0,
    triangles: Number(stats.triangles) || 0,
    voxels: Number(stats.voxels ?? volume.cells?.length) || 0,
  });
}

/** Face/vertex counts without allocating mesh arrays; cached per immutable volume. */
export function voxelMeshStats(volume) {
  if (volume && typeof volume === 'object') {
    const cached = voxelStatsCache.get(volume);
    if (cached) return cached;
  }
  const analysis = analyzeVoxelVolume(volume, { collectQuads: false });
  return cacheStats(volume, analysis);
}

/** Ray against a convex partial block in cell-local [0,1]^3 coordinates. */
function rayPartialShape(shape, cell, indexOrigin, indexDirection) {
  const faces = preparedShapeFaces(shape);
  const localOrigin = [
    indexOrigin[0] - cell[0],
    indexOrigin[1] - cell[1],
    indexOrigin[2] - cell[2],
  ];
  let best = null;
  for (const face of faces) {
    const n = face.normal;
    const denom = n[0] * indexDirection[0] + n[1] * indexDirection[1] + n[2] * indexDirection[2];
    if (denom >= -1e-10) continue;
    const v0 = face.vertices[0];
    const t = (
      n[0] * (v0[0] - localOrigin[0])
      + n[1] * (v0[1] - localOrigin[1])
      + n[2] * (v0[2] - localOrigin[2])
    ) / denom;
    if (!(t > 1e-6) || (best && t >= best.t)) continue;
    const point = [
      localOrigin[0] + indexDirection[0] * t,
      localOrigin[1] + indexDirection[1] * t,
      localOrigin[2] + indexDirection[2] * t,
    ];
    let inside = true;
    for (const test of faces) {
      const tn = test.normal;
      const tv = test.vertices[0];
      const distance = tn[0] * (point[0] - tv[0]) + tn[1] * (point[1] - tv[1]) + tn[2] * (point[2] - tv[2]);
      if (distance > 1e-5) { inside = false; break; }
    }
    if (inside) best = { t, normal: face.normal.slice(), face: face.name };
  }
  return best;
}

/** DDA raycast against the sparse grid in the volume's local centred space. */
export function voxelRaycast(volume, origin, direction) {
  if (!volume?.cells?.length) return null;
  const dims = volume.dimensions;
  const cellSize = Math.max(1e-6, Number(volume.cellSize) || 1);
  const half = [dims[0] / 2, dims[1] / 2, dims[2] / 2];
  const length = Math.hypot(direction[0], direction[1], direction[2]);
  if (!(length > 1e-12)) return null;
  const dir = [direction[0] / length, direction[1] / length, direction[2] / length];
  // Ray in voxel-index space (cell coordinates); direction is per world unit.
  const p = [
    origin[0] / cellSize + half[0],
    origin[1] / cellSize + half[1],
    origin[2] / cellSize + half[2],
  ];
  const d = [dir[0] / cellSize, dir[1] / cellSize, dir[2] / cellSize];
  const boundsMin = [0, 0, 0];
  const boundsMax = [dims[0], dims[1], dims[2]];
  let tMin = 0;
  let tMax = Infinity;
  let entryNormal = [0, 0, 0];
  for (let axis = 0; axis < 3; axis++) {
    if (Math.abs(d[axis]) < 1e-12) {
      if (p[axis] < boundsMin[axis] || p[axis] > boundsMax[axis]) return null;
      continue;
    }
    let t1 = (boundsMin[axis] - p[axis]) / d[axis];
    let t2 = (boundsMax[axis] - p[axis]) / d[axis];
    let nearNormal = [0, 0, 0];
    nearNormal[axis] = d[axis] > 0 ? -1 : 1;
    if (t1 > t2) {
      const swap = t1;
      t1 = t2;
      t2 = swap;
    }
    if (t1 > tMin) {
      tMin = t1;
      entryNormal = nearNormal;
    }
    tMax = Math.min(tMax, t2);
    if (tMin > tMax) return null;
  }
  // Cells stay sorted (z,y,x), so the DDA can binary-search the sparse list in
  // O(log n) per step instead of rebuilding a string-keyed occupancy Map of the
  // whole volume for every hover/click. A 67k-cell raycast drops from ~25 ms to
  // well under 1 ms.
  let meta = rayMetaCache.get(volume);
  if (!meta) {
    let onlyCubes = true;
    for (const cell of volume.cells) {
      if (cell.s && !shapeIsCube(voxelShapeCode(cell))) { onlyCubes = false; break; }
    }
    meta = { onlyCubes };
    rayMetaCache.set(volume, meta);
  }
  const { onlyCubes } = meta;
  const cells = volume.cells;
  const findCell = (x, y, z) => {
    let lo = 0;
    let hi = cells.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const entry = cells[mid];
      if (entry.z === z) {
        if (entry.y === y) {
          if (entry.x === x) return entry;
          if (entry.x < x) lo = mid + 1;
          else hi = mid - 1;
        } else if (entry.y < y) lo = mid + 1;
        else hi = mid - 1;
      } else if (entry.z < z) lo = mid + 1;
      else hi = mid - 1;
    }
    return null;
  };
  const startT = Math.max(0, tMin);
  const start = [
    p[0] + d[0] * startT,
    p[1] + d[1] * startT,
    p[2] + d[2] * startT,
  ];
  let cell = start.map((value, axis) => Math.max(0, Math.min(dims[axis] - 1, Math.floor(value))));
  const step = d.map((value) => (value > 0 ? 1 : -1));
  const tDelta = d.map((value) => (Math.abs(value) > 1e-12 ? Math.abs(1 / value) : Infinity));
  const tNext = [0, 1, 2].map((axis) => {
    if (!Number.isFinite(tDelta[axis])) return Infinity;
    const boundary = step[axis] > 0 ? cell[axis] + 1 : cell[axis];
    return startT + (boundary - (p[axis] + d[axis] * startT)) / d[axis];
  });
  let normal = entryNormal;
  for (let guard = 0; guard < dims[0] + dims[1] + dims[2] + 8; guard++) {
    if (cell[0] < 0 || cell[1] < 0 || cell[2] < 0
      || cell[0] >= dims[0] || cell[1] >= dims[1] || cell[2] >= dims[2]) break;
    const hit = findCell(cell[0], cell[1], cell[2]);
    if (hit) {
      const shape = voxelShapeCode(hit);
      if (onlyCubes || shape === 'cube') {
        const distance = guard === 0 ? startT : Math.min(tNext[0], tNext[1], tNext[2]);
        const point = [
          origin[0] + dir[0] * distance,
          origin[1] + dir[1] * distance,
          origin[2] + dir[2] * distance,
        ];
        return {
          hit: true,
          cell: [cell[0], cell[1], cell[2]],
          colour: volume.palette[hit.c] || '#ffffff',
          normal,
          point,
          distance,
          shape: 'cube',
        };
      }
      const partial = rayPartialShape(shape, cell, p, d);
      if (partial) {
        const distance = partial.t;
        const point = [
          origin[0] + dir[0] * distance,
          origin[1] + dir[1] * distance,
          origin[2] + dir[2] * distance,
        ];
        return {
          hit: true,
          cell: [cell[0], cell[1], cell[2]],
          colour: volume.palette[hit.c] || '#ffffff',
          normal: partial.normal,
          face: partial.face,
          point,
          distance,
          shape,
        };
      }
    }
    let axis = 0;
    if (tNext[1] < tNext[axis]) axis = 1;
    if (tNext[2] < tNext[axis]) axis = 2;
    if (!Number.isFinite(tNext[axis])) break;
    cell[axis] += step[axis];
    normal = [0, 0, 0];
    normal[axis] = -step[axis];
    tNext[axis] += tDelta[axis];
  }
  return null;
}

/** Unit-cell collision boxes for a sparse voxel cell's shape. */
export function voxelCellShapeBoxes(cell) {
  return shapeBoxes(voxelShapeCode(cell));
}
