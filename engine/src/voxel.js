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
const attributeMeshCache = new WeakMap();
const packedMeshCache = new WeakMap();
const voxelStatsCache = new WeakMap();

function analyzeVoxelVolume(volume) {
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
  let allCubes = true;
  for (const cell of cells) {
    const code = cell.s ? voxelShapeCode(cell) : 'cube';
    if (code !== 'cube') allCubes = false;
    const key = (cell.x + 1) * strideX + (cell.y + 1) * strideY + (cell.z + 1) * strideZ;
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
  let vertexCount = 0;
  let faceCount = 0;
  for (const cell of cells) {
    const key = (cell.x + 1) * strideX + (cell.y + 1) * strideY + (cell.z + 1) * strideZ;
    const shape = allCubes ? 'cube' : (cell.s ? voxelShapeCode(cell) : 'cube');
    if (shape === 'cube') {
      for (let f = 0; f < FACES.length; f++) {
        const neighbourKey = key + faceKeyDeltas[f];
        const neighbour = dense ? grid[neighbourKey] : (occupancy.get(neighbourKey) || 0);
        if (allCubes ? neighbour !== 0 : neighbour === 1) continue;
        vertexCount += 6;
        faceCount += 1;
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
      vertexCount += face.tri.length;
      faceCount += 1;
    }
  }
  return {
    cells, occupancy, dense, grid, allCubes, strideX, strideY, strideZ, offsets, cellSize,
    paletteColors, overrides, hasGlobalOverrides, faceKeyDeltas, vertexCount, faceCount,
  };
}

function fillAttributeGeometry(analysis) {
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
  const analysis = analyzeVoxelVolume(volume);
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
  const analysis = analyzeVoxelVolume(volume);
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

/** Face/vertex counts without allocating mesh arrays; cached per immutable volume. */
export function voxelMeshStats(volume) {
  if (volume && typeof volume === 'object') {
    const cached = voxelStatsCache.get(volume);
    if (cached) return cached;
  }
  const analysis = analyzeVoxelVolume(volume);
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
  const occupancy = new Map();
  for (const cell of volume.cells) occupancy.set(`${cell.x},${cell.y},${cell.z}`, cell);
  let onlyCubes = true;
  for (const cell of volume.cells) {
    if (!shapeIsCube(voxelShapeCode(cell))) { onlyCubes = false; break; }
  }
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
    const hit = occupancy.get(`${cell[0]},${cell[1]},${cell[2]}`);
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
