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

function faceColour(volume, cell, face, paletteRgb) {
  const overrides = volume.faces;
  if (overrides) {
    const cellOverride = overrides[`${cell.x},${cell.y},${cell.z}`];
    if (cellOverride && typeof cellOverride === 'object') {
      const value = cellOverride[face.name] || cellOverride[`${face.normal[0]},${face.normal[1]},${face.normal[2]}`];
      if (typeof value === 'string') return hexRgb(value);
    }
    const globalOverride = overrides[face.name];
    if (typeof globalOverride === 'string') return hexRgb(globalOverride);
  }
  return paletteRgb[cell.c] || [255, 255, 255];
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

/** Build a triangle-list mesh of only exposed voxel faces ("face culling"). */
export function voxelMesh(volume) {
  const dims = volume?.dimensions || [0, 0, 0];
  const cellSize = Math.max(1e-6, Number(volume?.cellSize) || 1);
  const offsets = [dims[0] / 2, dims[1] / 2, dims[2] / 2];
  const occupancy = new Map();
  let allCubes = true;
  for (const cell of volume?.cells || []) {
    occupancy.set(`${cell.x},${cell.y},${cell.z}`, cell);
    if (!shapeIsCube(voxelShapeCode(cell))) allCubes = false;
  }
  const paletteRgb = (volume?.palette || []).map(hexRgb);
  const positions = [];
  const normals = [];
  const colors = [];
  let faces = 0;
  const pushVertex = (corner, cell, face, colour) => {
    positions.push(
      (cell.x + corner[0] - offsets[0]) * cellSize,
      (cell.y + corner[1] - offsets[1]) * cellSize,
      (cell.z + corner[2] - offsets[2]) * cellSize,
    );
    normals.push(face.normal[0], face.normal[1], face.normal[2]);
    colors.push(colour[0] / 255, colour[1] / 255, colour[2] / 255, 1);
  };
  for (const cell of volume?.cells || []) {
    if (allCubes) {
      for (const face of FACES) {
        const nx = cell.x + face.normal[0];
        const ny = cell.y + face.normal[1];
        const nz = cell.z + face.normal[2];
        if (occupancy.has(`${nx},${ny},${nz}`)) continue;
        const colour = faceColour(volume, cell, face, paletteRgb);
        faces += 1;
        for (const index of [0, 1, 2, 0, 2, 3]) {
          pushVertex(face.corners[index], cell, face, colour);
        }
      }
      continue;
    }
    const shape = voxelShapeCode(cell);
    if (shape === 'cube') {
      for (const face of FACES) {
        const neighbor = occupancy.get(`${cell.x + face.normal[0]},${cell.y + face.normal[1]},${cell.z + face.normal[2]}`);
        // A partial neighbour no longer fills the whole shared boundary; keep
        // the cube face (the depth buffer hides any overlapping interior part).
        if (neighbor && shapeIsCube(voxelShapeCode(neighbor))) continue;
        const colour = faceColour(volume, cell, face, paletteRgb);
        faces += 1;
        for (const index of [0, 1, 2, 0, 2, 3]) {
          pushVertex(face.corners[index], cell, face, colour);
        }
      }
      continue;
    }
    for (const face of shapeFaces(shape)) {
      const offset = boundaryNeighbor(face);
      if (offset) {
        const neighbor = occupancy.get(`${cell.x + offset[0]},${cell.y + offset[1]},${cell.z + offset[2]}`);
        if (neighbor && shapeIsCube(voxelShapeCode(neighbor))) continue;
      }
      const colour = faceColour(volume, cell, face, paletteRgb);
      faces += 1;
      const vertices = face.vertices;
      for (let index = 1; index < vertices.length - 1; index++) {
        pushVertex(vertices[0], cell, face, colour);
        pushVertex(vertices[index], cell, face, colour);
        pushVertex(vertices[index + 1], cell, face, colour);
      }
    }
  }
  return {
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    colors: new Float32Array(colors),
    vertexCount: positions.length / 3,
    triangleCount: positions.length / 9,
    faces,
    voxels: volume?.cells?.length || 0,
  };
}

/** Ray against a convex partial block in cell-local [0,1]^3 coordinates. */
function rayPartialShape(shape, cell, indexOrigin, indexDirection) {
  const faces = shapeFaces(shape);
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
