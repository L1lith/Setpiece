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
import {
  isVoxelColorValue,
  normalizeVoxelPaletteValue,
  voxelColorChannels,
  buildVoxelBlockTable,
  voxelBlockTableSignature,
} from './voxel-blocks.js';
import {
  VOXEL_EMISSION_SHIFT,
  VOXEL_MATERIAL_SHIFT,
  packVoxelVertexLight,
  sampleVoxelCellLight,
  sampleVoxelFaceVertexLight,
  sampleVoxelFaceIndexVertexLight,
  sampleVoxelGridVertexLight,
  voxelBlockLightInfo,
  voxelBlockMaterialCode,
} from './voxel-light.js';

function staticLightBitsForRender(render) {
  const emission = Number.isFinite(render?.lightEmission)
    ? render.lightEmission
    : voxelBlockLightInfo(render).emission;
  const material = Number.isFinite(render?.materialCode)
    ? render.materialCode
    : voxelBlockMaterialCode(render);
  return ((emission & 15) << VOXEL_EMISSION_SHIFT)
    | ((material & 15) << VOXEL_MATERIAL_SHIFT);
}

function lightCubeFaceVertex(flags, lightField, faceIndex, cell, corner) {
  if (!lightField || (!lightField.levels && !lightField.skyLevels)) return flags;
  const light = sampleVoxelFaceIndexVertexLight(lightField, faceIndex, cell, corner);
  return packVoxelVertexLight(flags, { blockLevel: light.level, colorIndex: light.color, skyLevel: light.sky });
}

function lightGridVertex(flags, lightField, faceIndex, cornerGrid) {
  if (!lightField || (!lightField.levels && !lightField.skyLevels)) return flags;
  const light = sampleVoxelGridVertexLight(lightField, faceIndex, cornerGrid);
  return packVoxelVertexLight(flags, { blockLevel: light.level, colorIndex: light.color, skyLevel: light.sky });
}

function lightCellVertex(flags, lightField, cell) {
  if (!lightField || (!lightField.levels && !lightField.skyLevels)) return flags;
  const light = sampleVoxelCellLight(lightField, cell.x, cell.y, cell.z);
  return packVoxelVertexLight(flags, { blockLevel: light.level, colorIndex: light.color, skyLevel: light.sky });
}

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
// Barycentric UVs for the quad vertex order above: the fragment shader draws
// screen-space outline lines from these coordinates. Voxel mesh color alpha
// carries a per-triangle edge-mask byte for the same shader (the runtime's
// attribute path keeps alpha=1 and uses the separate edgeMasks array).
const QUAD_BARY = [
  [1, 0], [0, 1], [0, 0],
  [1, 0], [0, 1], [0, 0],
];
// Mask bit layout (packed into the 32-bit mask slot at float index 11):
//   bits 0..2  blocks-mode triangle edges (bit 0/1/2 = bary u=0 / v=0 / w=0)
//   bits 3..5  plane-edge-mode triangle edges (same mapping << 3)
//   bit 6      cube face: blocks mode uses the local cell grid instead
const OUTLINE_BLOCKS_BITS = [1, 2, 4];
const OUTLINE_EDGE_BITS = [8, 16, 32];
const OUTLINE_GRID_BIT = 64;
// Cube faces in edges mode also use the local cell coordinate (which stays
// continuous across neighbouring cell faces, unlike barycentric coords whose
// derivatives jump at each quad boundary). These bits select the u=0/u=1/
// v=0/v=1 sides of the cell face.
const OUTLINE_SIDE_BITS = [128, 256, 512, 1024];
const OUTLINE_LOCAL_SIDES_BIT = 2048;
// `regions` mode repeats the same two encodings but additionally treats a
// coplanar neighbour with a different block colour/id as a boundary.
const OUTLINE_REGION_BITS = [4096, 8192, 16384];
const OUTLINE_REGION_SIDE_BITS = [32768, 65536, 131072, 262144];
const OUTLINE_LOCAL_REGION_SIDES_BIT = 524288;
// For each cube face and each quad edge (corner i -> corner i+1), which tangent
// cell axis the edge borders and which sign the coplanar neighbour lies on.
function voxelValueKey(value) {
  const text = normalizeVoxelPaletteValue(value, '#000000');
  if (text.startsWith('#')) return text.toLowerCase();
  return text;
}

// Minecraft-style face UVs: side textures stay upright (u horizontal, v up)
// and each face is un-mirrored when viewed from outside the cube. Order matches
// FACES: front, back, right, left, top, bottom. Top's v decreases toward -Z so
// the image top points north, matching Minecraft's top-face orientation.
const FACE_UV_SPECS = [
  { uAxis: 0, uSign: 1, vAxis: 1, vSign: 1 },   // front +Z
  { uAxis: 0, uSign: -1, vAxis: 1, vSign: 1 },  // back -Z
  { uAxis: 2, uSign: -1, vAxis: 1, vSign: 1 },  // right +X
  { uAxis: 2, uSign: 1, vAxis: 1, vSign: 1 },   // left -X
  { uAxis: 0, uSign: 1, vAxis: 2, vSign: -1 },  // top +Y
  { uAxis: 0, uSign: 1, vAxis: 2, vSign: 1 },   // bottom -Y
];

function uvSpecForNormal(normal) {
  const ax = Math.abs(normal[0]);
  const ay = Math.abs(normal[1]);
  const az = Math.abs(normal[2]);
  if (ay >= ax && ay >= az) return normal[1] >= 0 ? FACE_UV_SPECS[4] : FACE_UV_SPECS[5];
  if (ax >= az) return normal[0] >= 0 ? FACE_UV_SPECS[2] : FACE_UV_SPECS[3];
  return normal[2] >= 0 ? FACE_UV_SPECS[0] : FACE_UV_SPECS[1];
}

function faceNameFromNormal(normal) {
  const ax = Math.abs(normal[0]);
  const ay = Math.abs(normal[1]);
  const az = Math.abs(normal[2]);
  if (ay >= ax && ay >= az) return normal[1] >= 0 ? 'top' : 'bottom';
  if (ax >= az) return normal[0] >= 0 ? 'right' : 'left';
  return normal[2] >= 0 ? 'front' : 'back';
}

function modelFaceQuadFor(render, name) {
  if (!name) return null;
  const quads = Array.isArray(render?.quads) ? render.quads
    : (Array.isArray(render?.model?.quads) ? render.model.quads : null);
  if (!quads?.length) return null;
  return quads.find((quad) => quad && quad.face === name) || null;
}

function tileForRender(render, faceName, normal = null) {
  if (render?.tiles) {
    const name = faceName && render.tiles[faceName] != null ? faceName : (normal ? faceNameFromNormal(normal) : null);
    if (name) {
      const tile = render.tiles[name];
      if (Number.isInteger(tile) && tile >= 0) return tile;
      // Full-cube model geometry (grass top overlay variants, for example)
      // keeps its base faces in entry.quads rather than the legacy tiles map.
      const quad = modelFaceQuadFor(render, name);
      if (quad && Number.isInteger(quad.tile) && quad.tile >= 0) return quad.tile;
    }
  }
  return -1;
}

function tintForRender(render, faceName, normal = null) {
  if (render?.tints) {
    const name = faceName && render.tints[faceName] ? faceName : (normal ? faceNameFromNormal(normal) : null);
    if (name) {
      const tint = render.tints[name];
      if (tint) return tint;
      const quad = modelFaceQuadFor(render, name);
      if (quad?.tint) return quad.tint;
    }
  }
  return null;
}

function legacyRenderForValue(value) {
  const key = normalizeVoxelPaletteValue(value, '#ffffff');
  const hex = isVoxelColorValue(key) ? key : '#ffffff';
  return {
    value: key,
    color: voxelColorChannels(hex, '#ffffff'),
    colorHex: hex,
    tiles: null,
    textured: false,
    translucent: false,
  };
}

function makeRenderResolver(blockTable) {
  const table = Array.isArray(blockTable) ? blockTable : null;
  const resolve = (value) => {
    const key = normalizeVoxelPaletteValue(value, '#ffffff');
    if (table?.resolveValue) return table.resolveValue(key);
    if (table) {
      const found = table.find((entry) => entry && entry.value === key);
      if (found) return found;
    }
    return legacyRenderForValue(key);
  };
  const paletteRender = (index, value) => {
    if (Array.isArray(blockTable) && blockTable[index] && blockTable[index].value === normalizeVoxelPaletteValue(value, '#ffffff')) {
      return blockTable[index];
    }
    return resolve(value);
  };
  return { resolve, paletteRender };
}

function cellFaceRender(cell, face, paletteRenders, resolveRender, overrides, cellOverride, globalOverrides) {
  let render = paletteRenders[cell.c] || legacyRenderForValue('#ffffff');
  if (overrides) {
    let overrideValue = null;
    if (cellOverride) {
      const local = cellOverride[face.name] || cellOverride[`${face.normal.join(',')}`];
      if (typeof local === 'string') overrideValue = local;
    }
    if (!overrideValue && globalOverrides && typeof globalOverrides[face.name] === 'string') {
      overrideValue = globalOverrides[face.name];
    }
    if (overrideValue) render = resolveRender(overrideValue);
  }
  const tile = tileForRender(render, face.name, face.normal);
  const tint = tile >= 0 ? tintForRender(render, face.name, face.normal) : null;
  return {
    colour: tint || render?.color || WHITE_RGB,
    tile,
    flags: (tile >= 0 ? 1 : 0) | (tint ? 4 : 0) | staticLightBitsForRender(render),
    translucent: render?.translucent === true,
    valueKey: render?.value || voxelValueKey(cell?.c ?? ''),
  };
}

function shapeFaceUvs(face) {
  const spec = uvSpecForNormal(face.normal);
  const signed = face.vertices.map((vertex) => [
    vertex[spec.uAxis] * spec.uSign,
    vertex[spec.vAxis] * spec.vSign,
  ]);
  const min = [Infinity, Infinity];
  const max = [-Infinity, -Infinity];
  for (const pair of signed) {
    for (let a = 0; a < 2; a++) {
      if (pair[a] < min[a]) min[a] = pair[a];
      if (pair[a] > max[a]) max[a] = pair[a];
    }
  }
  const span = [Math.max(1e-6, max[0] - min[0]), Math.max(1e-6, max[1] - min[1])];
  return signed.map((pair) => [
    (pair[0] - min[0]) / span[0],
    (pair[1] - min[1]) / span[1],
  ]);
}

const PACKED_FLOATS = 16;

const FACE_EDGE_NEIGHBOURS = FACES.map((face) => {
  const normalAxis = face.normal.findIndex((value) => Math.abs(value) > 0.5);
  const tangentAxes = [0, 1, 2].filter((axis) => axis !== normalAxis);
  return [0, 1, 2, 3].map((edge) => {
    const a = face.corners[edge];
    const b = face.corners[(edge + 1) % 4];
    const varies = tangentAxes.find((axis) => Math.abs(a[axis] - b[axis]) > 0.5);
    const fixedAxis = tangentAxes.find((axis) => axis !== varies);
    return { axis: fixedAxis, delta: a[fixedAxis] > 0.5 ? 1 : -1 };
  });
});

// Map each cube face edge onto the local cell-coordinate side used by the
// fragment shader (see the axis choice in the outline shader).
const FACE_SIDE_EDGE_BITS = FACES.map((face) => {
  const normalAxis = face.normal.findIndex((value) => Math.abs(value) > 0.5);
  const coordAxes = normalAxis === 0 ? [1, 2] : (normalAxis === 1 ? [0, 2] : [0, 1]);
  return FACE_EDGE_NEIGHBOURS[FACES.indexOf(face)].map(({ axis, delta }) => {
    const coordIndex = coordAxes[0] === axis ? 0 : 1;
    const side = delta > 0 ? 1 : 0;
    return coordIndex === 0
      ? (side === 0 ? OUTLINE_SIDE_BITS[0] : OUTLINE_SIDE_BITS[1])
      : (side === 0 ? OUTLINE_SIDE_BITS[2] : OUTLINE_SIDE_BITS[3]);
  });
});
const FACE_REGION_SIDE_BITS = FACES.map((face) => {
  const normalAxis = face.normal.findIndex((value) => Math.abs(value) > 0.5);
  const coordAxes = normalAxis === 0 ? [1, 2] : (normalAxis === 1 ? [0, 2] : [0, 1]);
  return FACE_EDGE_NEIGHBOURS[FACES.indexOf(face)].map(({ axis, delta }) => {
    const coordIndex = coordAxes[0] === axis ? 0 : 1;
    const side = delta > 0 ? 1 : 0;
    return coordIndex === 0
      ? (side === 0 ? OUTLINE_REGION_SIDE_BITS[0] : OUTLINE_REGION_SIDE_BITS[1])
      : (side === 0 ? OUTLINE_REGION_SIDE_BITS[2] : OUTLINE_REGION_SIDE_BITS[3]);
  });
});

function cubeFaceOutlineMask(f, geometryEdges, regionEdges) {
  let mask = OUTLINE_GRID_BIT | OUTLINE_LOCAL_SIDES_BIT | OUTLINE_LOCAL_REGION_SIDES_BIT;
  for (let edge = 0; edge < 4; edge++) {
    if (geometryEdges[edge]) mask |= FACE_SIDE_EDGE_BITS[f][edge];
    if (regionEdges[edge]) mask |= FACE_REGION_SIDE_BITS[f][edge];
  }
  return mask;
}

function quadOutlineMasks(geometryEdges, regionEdges) {
  const bit = (on, value) => (on ? (1 << value) : 0);
  const triAGeom = bit(geometryEdges[1], 3) | bit(geometryEdges[0], 5);
  const triBGeom = bit(geometryEdges[2], 3) | bit(geometryEdges[3], 4);
  const triARegion = bit(regionEdges[1], 12) | bit(regionEdges[0], 14);
  const triBRegion = bit(regionEdges[2], 12) | bit(regionEdges[3], 13);
  return [
    OUTLINE_GRID_BIT | triAGeom | triARegion,
    OUTLINE_GRID_BIT | triBGeom | triBRegion,
  ];
}

function cubeFaceEdgeBoundaries(f, cellKey, ctx) {
  const {
    dense, grid, occupancy, strideX, strideY, strideZ, faceKeyDeltas,
    paletteKeys, cellIndexAtKey, cellValue,
  } = ctx;
  const strides = [strideX, strideY, strideZ];
  const lookup = (key) => (dense ? grid[key] : (occupancy.get(key) || 0));
  const geometryEdges = [];
  const regionEdges = [];
  for (const { axis, delta } of FACE_EDGE_NEIGHBOURS[f]) {
    const neighborKey = cellKey + delta * strides[axis];
    if (lookup(neighborKey) !== 1) {
      geometryEdges.push(true);
      regionEdges.push(true);
      continue;
    }
    // The neighbour continues the same flat plane only when its matching face
    // is exposed; a partial shape or a covered neighbour is a plane edge.
    const covered = lookup(neighborKey + faceKeyDeltas[f]) === 1;
    geometryEdges.push(covered);
    if (covered) {
      regionEdges.push(true);
    } else {
      const neighborCell = cellIndexAtKey(neighborKey);
      const neighborValue = neighborCell >= 0 ? paletteKeys[neighborCell] : null;
      regionEdges.push(neighborValue !== cellValue);
    }
  }
  return { geometry: geometryEdges, region: regionEdges };
}

// Mask for one fan triangle (face vertex 0, i, i+1) of a partial block shape.
// Blocks mode outlines the whole face perimeter; plane-edge mode treats every
// shape face boundary as a plane edge.
function shapeTriOutlineMask(vertexCount, i) {
  let mask = OUTLINE_BLOCKS_BITS[0] | OUTLINE_EDGE_BITS[0] | OUTLINE_REGION_BITS[0];
  if (i + 1 === vertexCount - 1) mask |= OUTLINE_BLOCKS_BITS[1] | OUTLINE_EDGE_BITS[1] | OUTLINE_REGION_BITS[1];
  if (i === 1) mask |= OUTLINE_BLOCKS_BITS[2] | OUTLINE_EDGE_BITS[2] | OUTLINE_REGION_BITS[2];
  return mask;
}

function greedyQuadMasks() {
  // Every greedy quad is a flat rectangle: all four sides are plane edges in
  // edges mode; blocks mode uses the local cell grid to recover every cell.
  return quadOutlineMasks([true, true, true, true], [true, true, true, true]);
}

// Which sides of a greedy rectangle are edges of a flat plane (empty or
// different-orientation geometry across the side) instead of continuing into a
// coplanar face of another colour. A side that is only partially exposed is
// marked as an edge, matching the conservative visual cue.
function greedyQuadEdgeBoundaries(faceIndex, corners, hasCell, cellValueAt, quadValue) {
  const face = FACES[faceIndex];
  const normalAxis = face.normal.findIndex((value) => Math.abs(value) > 0.5);
  const tangentAxes = [0, 1, 2].filter((axis) => axis !== normalAxis);
  const mins = [Infinity, Infinity, Infinity];
  const maxs = [-Infinity, -Infinity, -Infinity];
  for (let corner = 0; corner < 4; corner++) {
    for (const axis of tangentAxes) {
      const value = corners[corner * 3 + axis];
      if (value < mins[axis]) mins[axis] = value;
      if (value > maxs[axis]) maxs[axis] = value;
    }
  }
  const plane = corners[normalAxis];
  const normalSign = face.normal[normalAxis] > 0 ? 1 : 0;
  const cellNormal = plane - normalSign;
  const geometryEdges = [false, false, false, false];
  const regionEdges = [false, false, false, false];
  for (let edge = 0; edge < 4; edge++) {
    const { axis: fixedAxis, delta } = FACE_EDGE_NEIGHBOURS[faceIndex][edge];
    const varyingAxis = tangentAxes.find((axis) => axis !== fixedAxis);
    const fixedCell = delta > 0 ? maxs[fixedAxis] - 1 : mins[fixedAxis];
    const n = [0, 0, 0];
    n[normalAxis] = cellNormal;
    n[fixedAxis] = fixedCell;
    for (let varying = mins[varyingAxis]; varying < maxs[varyingAxis]; varying++) {
      const cell = n.slice();
      cell[varyingAxis] = varying;
      const neighbor = cell.slice();
      neighbor[fixedAxis] += delta;
      const neighborExists = hasCell(neighbor[0], neighbor[1], neighbor[2]);
      const covered = hasCell(
        neighbor[0] + face.normal[0],
        neighbor[1] + face.normal[1],
        neighbor[2] + face.normal[2],
      );
      if (!neighborExists || covered) {
        geometryEdges[edge] = true;
        regionEdges[edge] = true;
        break;
      }
      if (cellValueAt && regionEdges[edge] === false && cellValueAt(neighbor[0], neighbor[1], neighbor[2]) !== quadValue) {
        regionEdges[edge] = true;
      }
    }
  }
  return { geometry: geometryEdges, region: regionEdges };
}


const OUTLINE_EDGE_SCRATCH = [null, null, null, null];
function outlineEdgeScratch(index, length) {
  let scratch = OUTLINE_EDGE_SCRATCH[index];
  if (!scratch || scratch.length < length) {
    scratch = new Uint8Array(Math.max(64, length));
    OUTLINE_EDGE_SCRATCH[index] = scratch;
  }
  return scratch;
}

// Per-cell plane-edge status along each side of a greedy rectangle. A merged
// rectangle can touch a hole/step on part of one side and continue a flat
// plane on the rest; a single whole-side flag would either draw a line through
// the flat surface or miss the real edge. Scan each side once with scalar cell
// coordinates, record transitions as rectangle cut coordinates, and emit the
// minimum number of sub-rectangles whose outline masks are uniform per side.
function greedyQuadOutlineQuads(dir, planeCoord, u0, v0, w, h, hasCell, cellValueAt, quadValue, emit) {
  const faceIndex = dir.face;
  const face = FACES[faceIndex];
  const normalAxis = face.normal[0] !== 0 ? 0 : (face.normal[1] !== 0 ? 1 : 2);
  const normalSign = face.normal[normalAxis] > 0 ? 1 : 0;
  const cellNormal = planeCoord - normalSign;
  const nx = face.normal[0];
  const ny = face.normal[1];
  const nz = face.normal[2];
  const specs = FACE_EDGE_NEIGHBOURS[faceIndex];
  const uEnd = u0 + w;
  const vEnd = v0 + h;
  let uCuts = null;
  let vCuts = null;
  const edgeCodes = [null, null, null, null];
  const edgeVaryingStart = [0, 0, 0, 0];
  for (let edge = 0; edge < 4; edge++) {
    const spec = specs[edge];
    const fixedAxis = spec.axis;
    const varied = dir.uAxis === fixedAxis ? dir.vAxis : dir.uAxis;
    const fixedCell = spec.delta > 0
      ? (fixedAxis === dir.uAxis ? uEnd - 1 : vEnd - 1)
      : (fixedAxis === dir.uAxis ? u0 : v0);
    const varyingStart = varied === dir.uAxis ? u0 : v0;
    const varyingEnd = varied === dir.uAxis ? uEnd : vEnd;
    const len = varyingEnd - varyingStart;
    const codes = outlineEdgeScratch(edge, len);
    edgeCodes[edge] = codes;
    edgeVaryingStart[edge] = varyingStart;
    const fixed = fixedCell + spec.delta;
    let previous = -1;
    for (let k = 0; k < len; k++) {
      const varying = varyingStart + k;
      let cx;
      let cy;
      let cz;
      if (normalAxis === 0) cx = cellNormal;
      else if (fixedAxis === 0) cx = fixed;
      else cx = varying;
      if (normalAxis === 1) cy = cellNormal;
      else if (fixedAxis === 1) cy = fixed;
      else cy = varying;
      if (normalAxis === 2) cz = cellNormal;
      else if (fixedAxis === 2) cz = fixed;
      else cz = varying;
      const neighbourExists = hasCell(cx, cy, cz);
      const covered = hasCell(cx + nx, cy + ny, cz + nz);
      const geom = !neighbourExists || covered;
      const reg = geom || (cellValueAt ? cellValueAt(cx, cy, cz) !== quadValue : false);
      const code = (geom ? 1 : 0) | (reg ? 2 : 0);
      codes[k] = code;
      if (previous >= 0 && code !== previous) {
        if (varied === dir.uAxis) {
          if (!uCuts) uCuts = [u0, uEnd];
          uCuts.push(varying);
        } else {
          if (!vCuts) vCuts = [v0, vEnd];
          vCuts.push(varying);
        }
      }
      previous = code;
    }
  }
  if (!uCuts && !vCuts) {
    const geometryEdges = [false, false, false, false];
    const regionEdges = [false, false, false, false];
    for (let edge = 0; edge < 4; edge++) {
      const code = edgeCodes[edge][0] || 0;
      geometryEdges[edge] = (code & 1) !== 0;
      regionEdges[edge] = (code & 2) !== 0;
    }
    emit(greedyQuadCorners(faceIndex, planeCoord, u0, v0, w, h), quadOutlineMasks(geometryEdges, regionEdges));
    return;
  }
  const sortedUnique = (values) => {
    values.sort((a, b) => a - b);
    const out = [values[0]];
    for (let i = 1; i < values.length; i++) {
      if (values[i] !== out[out.length - 1]) out.push(values[i]);
    }
    return out;
  };
  const us = sortedUnique(uCuts || [u0, uEnd]);
  const vs = sortedUnique(vCuts || [v0, vEnd]);
  for (let ui = 0; ui < us.length - 1; ui++) {
    const uA = us[ui];
    const uB = us[ui + 1];
    for (let vi = 0; vi < vs.length - 1; vi++) {
      const vA = vs[vi];
      const vB = vs[vi + 1];
      const geometryEdges = [false, false, false, false];
      const regionEdges = [false, false, false, false];
      for (let edge = 0; edge < 4; edge++) {
        const spec = specs[edge];
        const fixedAxis = spec.axis;
        const outer = fixedAxis === dir.uAxis
          ? (spec.delta > 0 ? uB === uEnd : uA === u0)
          : (spec.delta > 0 ? vB === vEnd : vA === v0);
        if (!outer) continue;
        const varied = dir.uAxis === fixedAxis ? dir.vAxis : dir.uAxis;
        const index = (varied === dir.uAxis ? uA : vA) - edgeVaryingStart[edge];
        const code = edgeCodes[edge][index] || 0;
        geometryEdges[edge] = (code & 1) !== 0;
        regionEdges[edge] = (code & 2) !== 0;
      }
      emit(
        greedyQuadCorners(faceIndex, planeCoord, uA, vA, uB - uA, vB - vA),
        quadOutlineMasks(geometryEdges, regionEdges),
      );
    }
  }
}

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
const texturedAttributeCache = new WeakMap();
const texturedPackedCache = new WeakMap();
function meshCacheGet(lru, weak, volume, renderKey) {
  if (!volume || typeof volume !== 'object') return undefined;
  if (!renderKey) return lru.get(volume);
  return weak.get(volume)?.get(renderKey);
}
function meshCacheSet(lru, weak, volume, renderKey, mesh) {
  if (!volume || typeof volume !== 'object') return;
  if (!renderKey) { lru.set(volume, mesh); return; }
  let map = weak.get(volume);
  if (!map) { map = new Map(); weak.set(volume, map); }
  map.set(renderKey, mesh);
  while (map.size > 6) map.delete(map.keys().next().value);
}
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

function analyzeVoxelVolume(volume, { collectQuads = false, blockTable = null, lightField = null } = {}) {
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
  const dense = paddedCount <= 3000000 && (paddedCount <= 65536 || cells.length * 24 >= paddedCount);
  const grid = dense ? new Uint8Array(paddedCount) : null;
  const occupancy = dense ? null : new Map();
  const indexGrid = dense ? new Uint16Array(paddedCount) : null;
  const indexMap = dense ? null : new Map();
  const cellKeys = new Int32Array(cells.length);
  let allCubes = true;
  for (let i = 0; i < cells.length; i++) {
    const cell = cells[i];
    const code = cell.s ? voxelShapeCode(cell) : 'cube';
    if (code !== 'cube') allCubes = false;
    const key = (cell.x + 1) * strideX + (cell.y + 1) * strideY + (cell.z + 1) * strideZ;
    cellKeys[i] = key;
    if (dense) {
      grid[key] = code === 'cube' ? 1 : 2;
      indexGrid[key] = Math.min(65535, (Number(cell.c) || 0) + 1);
    } else {
      occupancy.set(key, code === 'cube' ? 1 : 2);
      indexMap.set(key, Math.min(65535, (Number(cell.c) || 0) + 1));
    }
  }
  const palette = Array.isArray(volume?.palette) ? volume.palette : [];
  const paletteKeys = palette.map((value) => voxelValueKey(value));
  const { resolve: resolveRender, paletteRender } = makeRenderResolver(blockTable);
  const paletteRenders = palette.map((value, index) => paletteRender(index, value));
  const paletteColors = palette.map((value, index) => (
    paletteRenders[index]?.color || voxelColorChannels(isVoxelColorValue(value) ? value : '#ffffff', '#ffffff')
  ));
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
    const quads = collectQuads ? [] : null;
    let quadCount = 0;
    const gridDims = [dx, dy, dz];
    const baseResult = {
      cells, occupancy, dense, grid, indexGrid, indexMap, paletteKeys, paletteRenders, resolveRender,
      allCubes, strideX, strideY, strideZ, offsets, cellSize, paletteColors, overrides,
      hasGlobalOverrides, faceKeyDeltas, cellKeys, blockTable, lightField,
      greedy: true, greedyQuads: quads, vertexCount: 0, faceCount: 0,
    };
    if (dense) {
      // Dense volumes use the same allocation-light plane grids as the chunk
      // mesher: palette merge ids replace string keys, only exposed face slots
      // are listed/sorted per plane, and the padded grid answers outline edge
      // queries without per-rectangle closures.
      const hasCell = (x, y, z) => {
        if (x < 0 || y < 0 || z < 0 || x >= dx || y >= dy || z >= dz) return false;
        return grid[(x + 1) * strideX + (y + 1) * strideY + (z + 1) * strideZ] === 1;
      };
      const cellValueAt = (x, y, z) => {
        if (x < 0 || y < 0 || z < 0 || x >= dx || y >= dy || z >= dz) return null;
        const index = indexGrid[(x + 1) * strideX + (y + 1) * strideY + (z + 1) * strideZ] - 1;
        return index >= 0 ? (paletteKeys[index] ?? null) : null;
      };
      const maxPlaneCells = Math.max(
        (dx + 1) * dy * dz,
        (dy + 1) * dx * dz,
        (dz + 1) * dx * dy,
      );
      const sharedPlaneGrid = new Int32Array(maxPlaneCells);
      for (const dir of GREEDY_DIRECTIONS) {
        const du = gridDims[dir.uAxis];
        const dv = gridDims[dir.vAxis];
        const axisDim = gridDims[dir.axis];
        const planeStride = du * dv;
        const planeEntries = new Array(axisDim + 1).fill(null);
        const faceDef = FACES[dir.face];
        const faceName = faceDef.name;
        const faceNormalKey = faceDef.normal.join(',');
        const faceDelta = faceKeyDeltas[dir.face];
        const mergeInfos = [null];
        const mergeIds = new Map();
        const paletteFaceIds = new Int32Array(Math.max(1, palette.length));
        const internRender = (render) => {
          const mergeKey = `${colourKeyOf(render.colour)}|${render.valueKey}`;
          let id = mergeIds.get(mergeKey);
          if (!id) {
            id = mergeInfos.length;
            mergeIds.set(mergeKey, id);
            mergeInfos.push({
              colour: render.colour,
              tile: render.tile,
              flags: render.flags,
              translucent: render.translucent,
              valueKey: render.valueKey,
            });
          }
          return id;
        };
        const paletteFaceId = (paletteIndex) => {
          let id = paletteFaceIds[paletteIndex];
          if (id) return id;
          id = internRender(cellFaceRender(
            { c: paletteIndex }, faceDef, paletteRenders, resolveRender, null, null, null,
          ));
          paletteFaceIds[paletteIndex] = id;
          return id;
        };
        const globalOverrideValue = hasGlobalOverrides && typeof overrides[faceName] === 'string'
          ? overrides[faceName]
          : null;
        const globalOverrideId = globalOverrideValue
          ? internRender(cellFaceRender(
            { c: 0 }, faceDef, paletteRenders, resolveRender, overrides, null, overrides,
          ))
          : 0;
        const singlePaletteId = palette.length === 1 && !overrides ? paletteFaceId(0) : 0;
        const axisIndex = dir.axis;
        const uIndex = dir.uAxis;
        const vIndex = dir.vAxis;
        const signOffset = dir.sign > 0 ? 1 : 0;
        for (let i = 0; i < cells.length; i++) {
          if (lookup(cellKeys[i] + faceDelta) !== 0) continue;
          const cell = cells[i];
          let id;
          if (overrides) {
            const entry = overrides[`${cell.x},${cell.y},${cell.z}`];
            const cellOverride = entry && typeof entry === 'object' ? entry : null;
            let overrideValue = null;
            if (cellOverride) {
              const local = cellOverride[faceName] || cellOverride[faceNormalKey];
              if (typeof local === 'string') overrideValue = local;
            }
            if (!overrideValue && globalOverrideValue) {
              id = globalOverrideId;
            } else if (overrideValue) {
              id = internRender(cellFaceRender(
                cell, faceDef, paletteRenders, resolveRender, overrides, cellOverride,
                hasGlobalOverrides ? overrides : null,
              ));
            } else if (cell.c >= 0 && cell.c < palette.length) {
              id = paletteFaceId(cell.c);
            } else {
              id = internRender(cellFaceRender(
                cell, faceDef, paletteRenders, resolveRender, null, null, null,
              ));
            }
          } else if (singlePaletteId && cell.c === 0) {
            id = singlePaletteId;
          } else if (cell.c >= 0 && cell.c < palette.length) {
            id = paletteFaceId(cell.c);
          } else {
            id = internRender(cellFaceRender(
              cell, faceDef, paletteRenders, resolveRender, null, null, null,
            ));
          }
          const planeCoord = ((axisIndex === 0 ? cell.x : axisIndex === 1 ? cell.y : cell.z) + signOffset);
          const u = uIndex === 0 ? cell.x : (uIndex === 1 ? cell.y : cell.z);
          const v = vIndex === 0 ? cell.x : (vIndex === 1 ? cell.y : cell.z);
          const planeKey = v * du + u;
          sharedPlaneGrid[planeCoord * planeStride + planeKey] = id;
          let entries = planeEntries[planeCoord];
          if (!entries) {
            entries = [];
            planeEntries[planeCoord] = entries;
          }
          entries.push(planeKey);
        }
        for (let planeCoord = 0; planeCoord <= axisDim; planeCoord++) {
          const entries = planeEntries[planeCoord];
          if (!entries) continue;
          if (entries.length > 1) entries.sort((a, b) => a - b);
          const planeBase = planeCoord * planeStride;
          for (let ei = 0; ei < entries.length; ei++) {
            const rawKey = entries[ei];
            const id = sharedPlaneGrid[planeBase + rawKey];
            if (!id) continue;
            const v0 = Math.floor(rawKey / du);
            const u0 = rawKey - v0 * du;
            let w = 1;
            while (u0 + w < du && sharedPlaneGrid[planeBase + rawKey + w] === id) w += 1;
            let h = 1;
            outer: while (v0 + h < dv) {
              const nextRow = planeBase + (v0 + h) * du + u0;
              for (let i = 0; i < w; i++) {
                if (sharedPlaneGrid[nextRow + i] !== id) break outer;
              }
              h += 1;
            }
            for (let j = 0; j < h; j++) {
              const startSlot = planeBase + (v0 + j) * du + u0;
              sharedPlaneGrid.fill(0, startSlot, startSlot + w);
            }
            const info = mergeInfos[id];
            const render = quads ? resolveRender(info.valueKey) : null;
            const tile = quads ? tileForRender(render, faceName) : -1;
            const tint = quads && tile >= 0 ? tintForRender(render, faceName) : null;
            greedyQuadOutlineQuads(
              dir, planeCoord, u0, v0, w, h, hasCell, cellValueAt, info.valueKey,
              (corners, outlineMasks) => {
                quadCount += 1;
                if (!quads) return;
                quads.push({
                  face: dir.face,
                  corners,
                  colour: tint || render?.color || info.colour || WHITE_RGB,
                  tile,
                  flags: (tile >= 0 ? 1 : 0) | (tint ? 4 : 0)
                    | staticLightBitsForRender(render || info),
                  translucent: render?.translucent === true,
                  outlineMasks,
                });
              },
            );
          }
        }
      }
      baseResult.vertexCount = quadCount * 6;
      baseResult.faceCount = quadCount;
      return baseResult;
    }
    // Sparse large-coordinate volumes keep the Map path: allocating a dense
    // plane raster for them would cost more memory than their cells.
    const colourByKey = new Map();
    const paletteColorKeys = new Array(paletteColors.length);
    for (let i = 0; i < paletteColors.length; i++) {
      const colour = paletteColors[i] || WHITE_RGB;
      const key = colourKeyOf(colour);
      paletteColorKeys[i] = key;
      if (!colourByKey.has(key)) colourByKey.set(key, colour);
    }
    for (const dir of GREEDY_DIRECTIONS) {
      const du = gridDims[dir.uAxis];
      const dv = gridDims[dir.vAxis];
      const planes = new Map();
      const mergeInfo = new Map();
      const faceDelta = faceKeyDeltas[dir.face];
      const cellKeyAt = (x, y, z) => {
        if (x < 0 || y < 0 || z < 0 || x >= dx || y >= dy || z >= dz) return -1;
        return (x + 1) * strideX + (y + 1) * strideY + (z + 1) * strideZ;
      };
      const hasCell = (x, y, z) => {
        const key = cellKeyAt(x, y, z);
        if (key < 0) return false;
        return (dense ? grid[key] : (occupancy.get(key) || 0)) === 1;
      };
      const cellValueAt = (x, y, z) => {
        const key = cellKeyAt(x, y, z);
        if (key < 0) return null;
        const index = (dense ? indexGrid[key] : (indexMap.get(key) || 0)) - 1;
        return index >= 0 ? (paletteKeys[index] ?? null) : null;
      };
      for (let i = 0; i < cells.length; i++) {
        if (lookup(cellKeys[i] + faceDelta) !== 0) continue;
        const cell = cells[i];
        let colour;
        let cellValue = paletteKeys[cell.c] || voxelValueKey(paletteColors[cell.c] || WHITE_RGB);
        if (!overrides) {
          colour = paletteColors[cell.c] || WHITE_RGB;
        } else {
          const entry = overrides[`${cell.x},${cell.y},${cell.z}`];
          const cellOverride = entry && typeof entry === 'object' ? entry : null;
          const localOverride = cellOverride?.[FACES[dir.face].name] || cellOverride?.[`${FACES[dir.face].normal.join(',')}`];
          const globalOverride = hasGlobalOverrides ? overrides[FACES[dir.face].name] : null;
          colour = cellFaceColour(cell, FACES[dir.face], paletteColors, overrides, cellOverride, hasGlobalOverrides ? overrides : null);
          if (typeof localOverride === 'string') cellValue = voxelValueKey(localOverride);
          else if (typeof globalOverride === 'string') cellValue = voxelValueKey(globalOverride);
          const key = colourKeyOf(colour);
          if (!colourByKey.has(key)) colourByKey.set(key, colour);
        }
        const colorKey = colourKeyOf(colour);
        const mergeKey = `${colorKey}|${cellValue}`;
        if (!mergeInfo.has(mergeKey)) {
          mergeInfo.set(mergeKey, { colorKey, valueKey: cellValue, colour: colourByKey.get(colorKey) || colour });
        }
        const planeCoord = cell[dir.axis === 0 ? 'x' : dir.axis === 1 ? 'y' : 'z'] + (dir.sign > 0 ? 1 : 0);
        let plane = planes.get(planeCoord);
        if (!plane) {
          plane = new Map();
          planes.set(planeCoord, plane);
        }
        const u = cell[dir.uAxis === 0 ? 'x' : dir.uAxis === 1 ? 'y' : 'z'];
        const v = cell[dir.vAxis === 0 ? 'x' : dir.vAxis === 1 ? 'y' : 'z'];
        plane.set(u + v * du, mergeKey);
      }
      for (const [planeCoord, plane] of planes) {
        const entries = [...plane.entries()];
        entries.sort((a, b) => {
          const va = Math.floor(a[0] / du);
          const vb = Math.floor(b[0] / du);
          return (va - vb) || ((a[0] % du) - (b[0] % du));
        });
        const used = new Set();
        for (const [rawKey, mergeKey] of entries) {
          if (used.has(rawKey)) continue;
          const v0 = Math.floor(rawKey / du);
          const u0 = rawKey - v0 * du;
          let w = 1;
          while (u0 + w < du) {
            const key = v0 * du + u0 + w;
            if (plane.get(key) !== mergeKey || used.has(key)) break;
            w += 1;
          }
          let h = 1;
          outer: while (v0 + h < dv) {
            for (let i = 0; i < w; i++) {
              const key = (v0 + h) * du + u0 + i;
              if (plane.get(key) !== mergeKey || used.has(key)) break outer;
            }
            h += 1;
          }
          for (let j = 0; j < h; j++) {
            for (let i = 0; i < w; i++) used.add((v0 + j) * du + u0 + i);
          }
          const info = mergeInfo.get(mergeKey) || { colorKey: 0, valueKey: '', colour: WHITE_RGB };
          let render = null;
          let tile = -1;
          let tint = null;
          if (quads) {
            render = resolveRender(info.valueKey);
            const faceName = FACES[dir.face].name;
            tile = tileForRender(render, faceName);
            tint = tile >= 0 ? tintForRender(render, faceName) : null;
          }
          greedyQuadOutlineQuads(
            dir, planeCoord, u0, v0, w, h, hasCell, cellValueAt, info.valueKey,
            (corners, outlineMasks) => {
              quadCount += 1;
              if (!quads) return;
              quads.push({
                face: dir.face,
                corners,
                colour: tint || render?.color || info.colour || WHITE_RGB,
                tile,
                flags: (tile >= 0 ? 1 : 0) | (tint ? 4 : 0)
                  | staticLightBitsForRender(render || info),
                translucent: render?.translucent === true,
                outlineMasks,
              });
            },
          );
        }
      }
    }
    baseResult.vertexCount = quadCount * 6;
    baseResult.faceCount = quadCount;
    return baseResult;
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
    cells, occupancy, dense, grid, indexGrid, indexMap, paletteKeys, paletteRenders, resolveRender,
    allCubes, strideX, strideY, strideZ, offsets, cellSize, paletteColors, overrides,
    hasGlobalOverrides, faceKeyDeltas, cellKeys, blockTable, lightField,
    greedy: false, greedyQuads: null, vertexCount, faceCount,
  };
}

function fillGreedyAttribute(analysis) {
  const { greedyQuads, offsets, cellSize, vertexCount, lightField } = analysis;
  const positions = new Float32Array(vertexCount * 3);
  const normals = new Float32Array(vertexCount * 3);
  const colors = new Float32Array(vertexCount * 4);
  const uvs = new Float32Array(vertexCount * 2);
  const barys = new Float32Array(vertexCount * 2);
  const tileIndices = new Float32Array(vertexCount);
  const flags = new Uint32Array(vertexCount);
  const edgeMasks = new Uint32Array(vertexCount);
  const [fallbackA, fallbackB] = greedyQuadMasks();
  let vp = 0;
  let cp = 0;
  let up = 0;
  let bp = 0;
  let vertex = 0;
  for (const quad of greedyQuads) {
    const normal = FACES[quad.face].normal;
    const uvSpec = FACE_UV_SPECS[quad.face];
    const colour = quad.colour;
    const [maskA, maskB] = quad.outlineMasks || [fallbackA, fallbackB];
    const tile = Number.isInteger(quad.tile) ? quad.tile : -1;
    const quadFlags = (quad.flags || 0) | (quad.translucent ? 2 : 0);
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
      uvs[up] = quad.corners[base + uvSpec.uAxis] * uvSpec.uSign;
      uvs[up + 1] = quad.corners[base + uvSpec.vAxis] * uvSpec.vSign;
      up += 2;
      barys[bp] = QUAD_BARY[o][0];
      barys[bp + 1] = QUAD_BARY[o][1];
      bp += 2;
      tileIndices[vertex] = tile;
      flags[vertex] = lightGridVertex(
        quadFlags, lightField, quad.face,
        [quad.corners[base], quad.corners[base + 1], quad.corners[base + 2]],
      );
      edgeMasks[vertex] = o < 3 ? maskA : maskB;
      vertex += 1;
    }
  }
  return { positions, normals, colors, uvs, barys, tileIndices, flags, edgeMasks };
}

function fillGreedyPacked(analysis) {
  const { greedyQuads, offsets, cellSize, vertexCount, lightField } = analysis;
  const data = new Float32Array(vertexCount * PACKED_FLOATS);
  const [fallbackA, fallbackB] = greedyQuadMasks();
  let dp = 0;
  for (const quad of greedyQuads) {
    const normal = FACES[quad.face].normal;
    const uvSpec = FACE_UV_SPECS[quad.face];
    const colour = quad.colour;
    const [maskA, maskB] = quad.outlineMasks || [fallbackA, fallbackB];
    const tile = Number.isInteger(quad.tile) ? quad.tile : -1;
    const quadFlags = (quad.flags || 0) | (quad.translucent ? 2 : 0);
    for (let o = 0; o < QUAD_ORDER.length; o++) {
      const base = QUAD_ORDER[o] * 3;
      data[dp] = (quad.corners[base] - offsets[0]) * cellSize;
      data[dp + 1] = (quad.corners[base + 1] - offsets[1]) * cellSize;
      data[dp + 2] = (quad.corners[base + 2] - offsets[2]) * cellSize;
      data[dp + 3] = normal[0];
      data[dp + 4] = normal[1];
      data[dp + 5] = normal[2];
      data[dp + 6] = quad.corners[base + uvSpec.uAxis] * uvSpec.uSign;
      data[dp + 7] = quad.corners[base + uvSpec.vAxis] * uvSpec.vSign;
      data[dp + 8] = colour[0];
      data[dp + 9] = colour[1];
      data[dp + 10] = colour[2];
      data[dp + 11] = o < 3 ? maskA : maskB;
      data[dp + 12] = QUAD_BARY[o][0];
      data[dp + 13] = QUAD_BARY[o][1];
      data[dp + 14] = tile;
      data[dp + 15] = lightGridVertex(
        quadFlags, lightField, quad.face,
        [quad.corners[base], quad.corners[base + 1], quad.corners[base + 2]],
      );
      dp += PACKED_FLOATS;
    }
  }
  return data;
}

function fillAttributeGeometry(analysis) {
  if (analysis.greedy) return fillGreedyAttribute(analysis);
  const {
    cells, occupancy, dense, grid, indexGrid, indexMap, paletteKeys, paletteRenders, resolveRender,
    allCubes, strideX, strideY, strideZ, offsets, cellSize,
    paletteColors, overrides, hasGlobalOverrides, faceKeyDeltas, vertexCount, lightField,
  } = analysis;
  const positions = new Float32Array(vertexCount * 3);
  const normals = new Float32Array(vertexCount * 3);
  const colors = new Float32Array(vertexCount * 4);
  const uvs = new Float32Array(vertexCount * 2);
  const barys = new Float32Array(vertexCount * 2);
  const tileIndices = new Float32Array(vertexCount);
  const flags = new Uint32Array(vertexCount);
  const edgeMasks = new Uint32Array(vertexCount);
  const cellIndexAtKey = (key) => (dense ? indexGrid[key] : (indexMap.get(key) || 0)) - 1;
  const edgeCtx = { dense, grid, occupancy, strideX, strideY, strideZ, faceKeyDeltas, paletteKeys, cellIndexAtKey };
  let vp = 0;
  let cp = 0;
  let up = 0;
  let bp = 0;
  let vertex = 0;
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
    const cellCoord = [cell.x, cell.y, cell.z];
    if (shape === 'cube') {
      for (let f = 0; f < FACES.length; f++) {
        const face = FACES[f];
        const neighbourKey = key + faceKeyDeltas[f];
        const neighbour = dense ? grid[neighbourKey] : (occupancy.get(neighbourKey) || 0);
        if (allCubes ? neighbour !== 0 : neighbour === 1) continue;
        const render = cellFaceRender(
          cell, face, paletteRenders, resolveRender, overrides, cellOverride,
          hasGlobalOverrides ? overrides : null,
        );
        const corners = face.corners;
        const normal = face.normal;
        const uvSpec = FACE_UV_SPECS[f];
        const cellValue = paletteKeys[cell.c] || voxelValueKey(render.valueKey);
        edgeCtx.cellValue = cellValue;
        const boundaries = cubeFaceEdgeBoundaries(f, key, edgeCtx);
        const mask = cubeFaceOutlineMask(f, boundaries.geometry, boundaries.region);
        const faceFlags = render.flags | (render.translucent ? 2 : 0);
        for (let o = 0; o < QUAD_ORDER.length; o++) {
          const corner = corners[QUAD_ORDER[o]];
          positions[vp] = baseX + corner[0] * cellSize;
          positions[vp + 1] = baseY + corner[1] * cellSize;
          positions[vp + 2] = baseZ + corner[2] * cellSize;
          normals[vp] = normal[0];
          normals[vp + 1] = normal[1];
          normals[vp + 2] = normal[2];
          vp += 3;
          colors[cp] = render.colour[0];
          colors[cp + 1] = render.colour[1];
          colors[cp + 2] = render.colour[2];
          colors[cp + 3] = 1;
          cp += 4;
          uvs[up] = (cellCoord[uvSpec.uAxis] + corner[uvSpec.uAxis]) * uvSpec.uSign;
          uvs[up + 1] = (cellCoord[uvSpec.vAxis] + corner[uvSpec.vAxis]) * uvSpec.vSign;
          up += 2;
          barys[bp] = QUAD_BARY[o][0];
          barys[bp + 1] = QUAD_BARY[o][1];
          bp += 2;
          tileIndices[vertex] = render.tile;
          flags[vertex] = lightCubeFaceVertex(faceFlags, lightField, f, cell, corner);
          edgeMasks[vertex] = mask;
          vertex += 1;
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
      const render = cellFaceRender(
        cell, face, paletteRenders, resolveRender, overrides, cellOverride,
        hasGlobalOverrides ? overrides : null,
      );
      const vertices = face.vertices;
      const normal = face.normal;
      const faceUvs = shapeFaceUvs(face);
      const faceFlags = render.flags | (render.translucent ? 2 : 0);
      for (let t = 0; t < face.tri.length; t += 3) {
        const fanIndex = face.tri[t + 1];
        const mask = shapeTriOutlineMask(vertices.length, fanIndex);
        for (let k = 0; k < 3; k++) {
          const vertexIndex = face.tri[t + k];
          const corner = vertices[vertexIndex];
          positions[vp] = baseX + corner[0] * cellSize;
          positions[vp + 1] = baseY + corner[1] * cellSize;
          positions[vp + 2] = baseZ + corner[2] * cellSize;
          normals[vp] = normal[0];
          normals[vp + 1] = normal[1];
          normals[vp + 2] = normal[2];
          vp += 3;
          colors[cp] = render.colour[0];
          colors[cp + 1] = render.colour[1];
          colors[cp + 2] = render.colour[2];
          colors[cp + 3] = 1;
          cp += 4;
          uvs[up] = faceUvs[vertexIndex][0];
          uvs[up + 1] = faceUvs[vertexIndex][1];
          up += 2;
          barys[bp] = QUAD_BARY[k][0];
          barys[bp + 1] = QUAD_BARY[k][1];
          bp += 2;
          tileIndices[vertex] = render.tile;
          flags[vertex] = lightCellVertex(faceFlags, lightField, cell);
          edgeMasks[vertex] = mask;
          vertex += 1;
        }
      }
    }
  }
  return { positions, normals, colors, uvs, barys, tileIndices, flags, edgeMasks };
}

function fillPackedGeometry(analysis) {
  if (analysis.greedy) return fillGreedyPacked(analysis);
  const {
    cells, occupancy, dense, grid, indexGrid, indexMap, paletteKeys, paletteRenders, resolveRender,
    allCubes, strideX, strideY, strideZ, offsets, cellSize,
    paletteColors, overrides, hasGlobalOverrides, faceKeyDeltas, vertexCount, lightField,
  } = analysis;
  const cellIndexAtKey = (key) => (dense ? indexGrid[key] : (indexMap.get(key) || 0)) - 1;
  const edgeCtx = { dense, grid, occupancy, strideX, strideY, strideZ, faceKeyDeltas, paletteKeys, cellIndexAtKey };
  // 16 floats per voxel vertex:
  // position(3), normal(3), textureUV(2), colour(4 incl outline mask), bary(2), tile, flags.
  const data = new Float32Array(vertexCount * PACKED_FLOATS);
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
    const cellCoord = [cell.x, cell.y, cell.z];
    if (shape === 'cube') {
      for (let f = 0; f < FACES.length; f++) {
        const face = FACES[f];
        const neighbourKey = key + faceKeyDeltas[f];
        const neighbour = dense ? grid[neighbourKey] : (occupancy.get(neighbourKey) || 0);
        if (allCubes ? neighbour !== 0 : neighbour === 1) continue;
        const render = cellFaceRender(
          cell, face, paletteRenders, resolveRender, overrides, cellOverride,
          hasGlobalOverrides ? overrides : null,
        );
        const corners = face.corners;
        const normal = face.normal;
        const uvSpec = FACE_UV_SPECS[f];
        const cellValue = paletteKeys[cell.c] || voxelValueKey(render.valueKey);
        edgeCtx.cellValue = cellValue;
        const boundaries = cubeFaceEdgeBoundaries(f, key, edgeCtx);
        const mask = cubeFaceOutlineMask(f, boundaries.geometry, boundaries.region);
        const faceFlags = render.flags | (render.translucent ? 2 : 0);
        for (let o = 0; o < QUAD_ORDER.length; o++) {
          const corner = corners[QUAD_ORDER[o]];
          data[dp] = baseX + corner[0] * cellSize;
          data[dp + 1] = baseY + corner[1] * cellSize;
          data[dp + 2] = baseZ + corner[2] * cellSize;
          data[dp + 3] = normal[0];
          data[dp + 4] = normal[1];
          data[dp + 5] = normal[2];
          data[dp + 6] = (cellCoord[uvSpec.uAxis] + corner[uvSpec.uAxis]) * uvSpec.uSign;
          data[dp + 7] = (cellCoord[uvSpec.vAxis] + corner[uvSpec.vAxis]) * uvSpec.vSign;
          data[dp + 8] = render.colour[0];
          data[dp + 9] = render.colour[1];
          data[dp + 10] = render.colour[2];
          data[dp + 11] = mask;
          data[dp + 12] = QUAD_BARY[o][0];
          data[dp + 13] = QUAD_BARY[o][1];
          data[dp + 14] = render.tile;
          data[dp + 15] = lightCubeFaceVertex(faceFlags, lightField, f, cell, corner);
          dp += PACKED_FLOATS;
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
      const render = cellFaceRender(
        cell, face, paletteRenders, resolveRender, overrides, cellOverride,
        hasGlobalOverrides ? overrides : null,
      );
      const vertices = face.vertices;
      const normal = face.normal;
      const faceUvs = shapeFaceUvs(face);
      const faceFlags = render.flags | (render.translucent ? 2 : 0);
      for (let t = 0; t < face.tri.length; t += 3) {
        const fanIndex = face.tri[t + 1];
        const mask = shapeTriOutlineMask(vertices.length, fanIndex);
        for (let k = 0; k < 3; k++) {
          const vertexIndex = face.tri[t + k];
          const corner = vertices[vertexIndex];
          data[dp] = baseX + corner[0] * cellSize;
          data[dp + 1] = baseY + corner[1] * cellSize;
          data[dp + 2] = baseZ + corner[2] * cellSize;
          data[dp + 3] = normal[0];
          data[dp + 4] = normal[1];
          data[dp + 5] = normal[2];
          data[dp + 6] = faceUvs[vertexIndex][0];
          data[dp + 7] = faceUvs[vertexIndex][1];
          data[dp + 8] = render.colour[0];
          data[dp + 9] = render.colour[1];
          data[dp + 10] = render.colour[2];
          data[dp + 11] = mask;
          data[dp + 12] = QUAD_BARY[k][0];
          data[dp + 13] = QUAD_BARY[k][1];
          data[dp + 14] = render.tile;
          data[dp + 15] = lightCellVertex(faceFlags, lightField, cell);
          dp += PACKED_FLOATS;
        }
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

export function voxelMesh(volume, options = {}) {
  const blockTable = options.blockTable || null;
  const renderKey = options.renderKey || (blockTable ? voxelBlockTableSignature(blockTable, options.textureVersion || 0) : '');
  const cached = meshCacheGet(attributeMeshCache, texturedAttributeCache, volume, renderKey);
  if (cached) return cached;
  const analysis = analyzeVoxelVolume(volume, { collectQuads: true, blockTable, lightField: options.lightField || null });
  const attributes = fillAttributeGeometry(analysis);
  const stats = cacheStats(volume, analysis);
  const mesh = {
    positions: attributes.positions,
    normals: attributes.normals,
    colors: attributes.colors,
    uvs: attributes.uvs,
    barys: attributes.barys,
    tileIndices: attributes.tileIndices,
    flags: attributes.flags,
    edgeMasks: attributes.edgeMasks,
    cellSize: analysis.cellSize,
    halfExtent: [
      analysis.offsets[0] * analysis.cellSize,
      analysis.offsets[1] * analysis.cellSize,
      analysis.offsets[2] * analysis.cellSize,
    ],
    vertexCount: stats.vertices,
    triangleCount: stats.triangles,
    faces: stats.faces,
    voxels: stats.voxels,
  };
  meshCacheSet(attributeMeshCache, texturedAttributeCache, volume, renderKey, mesh);
  return mesh;
}

export function voxelMeshPacked(volume, options = {}) {
  const blockTable = options.blockTable || null;
  const renderKey = options.renderKey || (blockTable ? voxelBlockTableSignature(blockTable, options.textureVersion || 0) : '');
  const cached = meshCacheGet(packedMeshCache, texturedPackedCache, volume, renderKey);
  if (cached) return cached;
  const analysis = analyzeVoxelVolume(volume, { collectQuads: true, blockTable, lightField: options.lightField || null });
  const data = fillPackedGeometry(analysis);
  const stats = cacheStats(volume, analysis);
  const mesh = {
    data,
    vertexCount: stats.vertices,
    triangleCount: stats.triangles,
    faces: stats.faces,
    voxels: stats.voxels,
  };
  meshCacheSet(packedMeshCache, texturedPackedCache, volume, renderKey, mesh);
  return mesh;
}

// Model quad outer-edge bis mapping (see decorateModelQuads in
// voxel-models.js): quad edges are 0: corner0-1, 1: corner0-2, 2: corner3-1,
// 3: corner2-3. Triangle A orders corners [0, 2, 1]; triangle B [2, 3, 1].
function modelQuadOutlineMasks(blockEdges, geometryEdges, regionEdges) {
  let maskA = 0;
  let maskB = 0;
  if (blockEdges[0]) maskA |= 2;
  if (blockEdges[1]) maskA |= 4;
  if (blockEdges[2]) maskB |= 1;
  if (blockEdges[3]) maskB |= 4;
  if (geometryEdges[0]) maskA |= 16;
  if (geometryEdges[1]) maskA |= 32;
  if (geometryEdges[2]) maskB |= 8;
  if (geometryEdges[3]) maskB |= 32;
  if (regionEdges[0]) maskA |= 8192;
  if (regionEdges[1]) maskA |= 16384;
  if (regionEdges[2]) maskB |= 4096;
  if (regionEdges[3]) maskB |= 16384;
  return [maskA, maskB];
}

function cellHasFullCubeGeometry(cell, table) {
  if (!cell) return false;
  const shape = cell.s ? voxelShapeCode(cell) : 'cube';
  if (shape !== 'cube') return false;
  const entry = table?.[cell.c];
  return Boolean(entry && (entry.fullCube !== false || entry.fullCubeGeometry === true));
}

function groupCellKey(x, y, z) {
  return `${x},${y},${z}`;
}

function cubeFaceGroupMask(cell, faceIndex, cellMap, table, entry) {
  let mask = OUTLINE_GRID_BIT | OUTLINE_LOCAL_SIDES_BIT | OUTLINE_LOCAL_REGION_SIDES_BIT;
  const normal = FACES[faceIndex].normal;
  for (let edge = 0; edge < 4; edge++) {
    const spec = FACE_EDGE_NEIGHBOURS[faceIndex][edge];
    const nx = cell.x + (spec.axis === 0 ? spec.delta : 0);
    const ny = cell.y + (spec.axis === 1 ? spec.delta : 0);
    const nz = cell.z + (spec.axis === 2 ? spec.delta : 0);
    const neighbour = cellMap.get(groupCellKey(nx, ny, nz));
    let geometryEdge = true;
    let regionEdge = true;
    if (neighbour) {
      const nEntry = table[neighbour.c];
      const nShape = neighbour.s ? voxelShapeCode(neighbour) : 'cube';
      if (nShape === 'cube' && nEntry && (nEntry.fullCube !== false || nEntry.fullCubeGeometry === true)) {
        const ahead = cellMap.get(groupCellKey(nx + normal[0], ny + normal[1], nz + normal[2]));
        const aheadEntry = ahead ? table[ahead.c] : null;
        const aheadFullOpaque = Boolean(ahead && (!ahead.s || voxelShapeCode(ahead) === 'cube')
          && aheadEntry && (aheadEntry.fullCube !== false || aheadEntry.fullCubeGeometry === true)
          && (aheadEntry.renderType || 'opaque') === 'opaque');
        if (!aheadFullOpaque) {
          geometryEdge = false;
          regionEdge = nEntry.value !== entry.value;
        }
      }
    }
    if (geometryEdge) mask |= FACE_SIDE_EDGE_BITS[faceIndex][edge];
    if (regionEdge) mask |= FACE_REGION_SIDE_BITS[faceIndex][edge];
  }
  return mask;
}

function newVoxelGroup(key, renderType, entry) {
  return {
    key,
    renderType: renderType || 'opaque',
    blockValue: entry?.value || null,
    cullBackfaces: entry?.model?.cullBackfaces === true || entry?.cullBackfaces === true,
    positions: [],
    normals: [],
    colors: [],
    uvs: [],
    barys: [],
    tileIndices: [],
    flags: [],
    masks: [],
    faces: 0,
    cx: 0,
    cy: 0,
    cz: 0,
    cells: 0,
  };
}

function groupForCell(groups, entry) {
  const renderType = entry?.renderType || 'opaque';
  const key = renderType === 'opaque' ? 'opaque' : `${entry?.value || 'transparent'}`;
  let group = groups.get(key);
  if (!group) {
    group = newVoxelGroup(key, renderType, entry);
    groups.set(key, group);
  }
  return group;
}

function pushVertex(group, position, normal, uv, bary, color, mask, tile, flags) {
  group.positions.push(position[0], position[1], position[2]);
  group.normals.push(normal[0], normal[1], normal[2]);
  group.colors.push(color[0], color[1], color[2], 1);
  group.uvs.push(uv[0], uv[1]);
  group.barys.push(bary[0], bary[1]);
  group.tileIndices.push(tile);
  group.flags.push(flags);
  group.masks.push(mask);
  group.faces += 0;
}

function finishGroup(group) {
  const vertexCount = group.tileIndices.length;
  return {
    key: group.key,
    renderType: group.renderType,
    blockValue: group.blockValue,
    cullBackfaces: group.cullBackfaces === true,
    positions: new Float32Array(group.positions),
    normals: new Float32Array(group.normals),
    colors: new Float32Array(group.colors),
    uvs: new Float32Array(group.uvs),
    barys: new Float32Array(group.barys),
    tileIndices: new Float32Array(group.tileIndices),
    // Packed flags carry block light, emission, colour, material and sky in
    // bits 3..22. Uint8Array truncated them at bit 7, which made every grouped
    // mesh (grass/snow full-cube models, cutout/translucent blocks) black under
    // BSL/Solas: the pack lightmap read sky=0 for every vertex.
    flags: new Uint32Array(group.flags),
    edgeMasks: new Uint32Array(group.masks),
    vertexCount,
    faces: group.faces,
    triangles: vertexCount / 3,
    centroid: group.cells
      ? [group.cx / group.cells, group.cy / group.cells, group.cz / group.cells]
      : [0, 0, 0],
  };
}

function resolveFaceOverride(overrides, cell, faceName) {
  if (!overrides) return null;
  const entry = overrides[groupCellKey(cell.x, cell.y, cell.z)];
  let value = null;
  if (entry && typeof entry === 'object') value = entry[faceName] || entry[`${FACES.find((f) => f.name === faceName)?.normal.join(',') || ''}`] || null;
  if (!value && typeof overrides[faceName] === 'string') value = overrides[faceName];
  return typeof value === 'string' ? value : null;
}

function cubeFaceRenderInfo(cell, face, entry, table, overrides) {
  const override = resolveFaceOverride(overrides, cell, face.name);
  let source = entry;
  if (override && typeof table?.resolveValue === 'function') {
    const resolved = table.resolveValue(override);
    if (resolved) source = resolved;
  }
  const faceName = face.name;
  let tile = source?.tiles?.[faceName] ?? -1;
  let tint = source?.tints?.[faceName] || null;
  if (tile < 0 && source?.model?.quads?.length) {
    const quad = source.model.quads.find((item) => item.face === faceName) || source.model.quads[0];
    if (quad) {
      tile = quad.tile;
      tint ||= quad.tint || null;
    }
  }
  const color = tint || source?.color || [1, 1, 1];
  return {
    tile,
    tint,
    color,
    flags: (tile >= 0 ? 1 : 0) | (tint ? 4 : 0) | staticLightBitsForRender(source),
  };
}

function shapeFaceRenderInfo(face, entry) {
  const faceName = faceNameFromNormal(face.normal) || face.name;
  let tile = entry?.tiles?.[faceName] ?? -1;
  let tint = entry?.tints?.[faceName] || null;
  if (tile < 0 && entry?.model?.quads?.length) {
    const quad = entry.model.quads.find((item) => item.face === faceName) || entry.model.quads[0];
    if (quad) {
      tile = quad.tile;
      tint ||= quad.tint || null;
    }
  }
  const color = tint || entry?.color || [1, 1, 1];
  return {
    tile,
    tint,
    color,
    flags: (tile >= 0 ? 1 : 0) | (tint ? 4 : 0) | staticLightBitsForRender(entry),
  };
}

function neighborCell(cellMap, cell, normal) {
  return cellMap.get(groupCellKey(cell.x + normal[0], cell.y + normal[1], cell.z + normal[2])) || null;
}

const modelOverlayPlanCache = new WeakMap();
function modelOverlayPlan(entry) {
  if (!entry || typeof entry !== 'object') return { valid: false, overlays: null };
  if (modelOverlayPlanCache.has(entry)) return modelOverlayPlanCache.get(entry);
  const quads = entry.quads;
  if (!Array.isArray(quads) || !quads.length) {
    const invalid = { valid: false, overlays: null };
    modelOverlayPlanCache.set(entry, invalid);
    return invalid;
  }
  const byFace = new Map();
  let valid = true;
  for (const quad of quads) {
    const normal = quad?.normal || [0, 0, 0];
    const axis = Math.abs(normal[0]) >= Math.abs(normal[1]) && Math.abs(normal[0]) >= Math.abs(normal[2])
      ? 0 : (Math.abs(normal[1]) >= Math.abs(normal[2]) ? 1 : 2);
    const sign = normal[axis] >= 0 ? 1 : -1;
    const boundary = sign > 0 ? 1 : 0;
    const positions = quad?.positions || [];
    const tangent = [0, 1, 2].filter((item) => item !== axis);
    let fullFace = positions.length === 4;
    if (fullFace) {
      const min = [Infinity, Infinity];
      const max = [-Infinity, -Infinity];
      for (const corner of positions) {
        if (Math.abs(corner[axis] - boundary) > 1e-4) { fullFace = false; break; }
        for (let t = 0; t < 2; t++) {
          const value = corner[tangent[t]];
          if (value < min[t]) min[t] = value;
          if (value > max[t]) max[t] = value;
        }
      }
      if (fullFace) {
        fullFace = Math.abs(min[0]) < 1e-4 && Math.abs(max[0] - 1) < 1e-4
          && Math.abs(min[1]) < 1e-4 && Math.abs(max[1] - 1) < 1e-4;
      }
    }
    if (!fullFace) { valid = false; break; }
    const faceName = quad.face || faceNameFromNormal(normal);
    let state = byFace.get(faceName);
    if (!state) {
      state = { baseSeen: false, overlays: [] };
      byFace.set(faceName, state);
    }
    if (!state.baseSeen) {
      state.baseSeen = true;
      continue;
    }
    const tile = Number.isInteger(quad.tile) ? quad.tile : -1;
    const tint = quad.tint || null;
    state.overlays.push({
      tile,
      tint,
      colour: tint || entry.color || [1, 1, 1],
      flags: (tile >= 0 ? 1 : 0) | (tint ? 4 : 0),
    });
  }
  if (valid && byFace.size < 6) valid = false;
  const overlays = new Map();
  if (valid) {
    for (const [faceName, state] of byFace) {
      if (state.overlays.length) overlays.set(faceName, state.overlays);
    }
  }
  const plan = { valid, overlays };
  modelOverlayPlanCache.set(entry, plan);
  return plan;
}

const chunkEligibleCache = new WeakMap();
export function voxelChunkEligible(volume, chunkSize = 32) {
  if (!volume || typeof volume !== 'object') return false;
  const cached = chunkEligibleCache.get(volume);
  if (cached && cached.chunkSize === chunkSize) return cached.eligible;
  const cells = volume.cells || [];
  const dims = volume.dimensions || [0, 0, 0];
  let eligible = cells.length >= GREEDY_MIN_CELLS
    && (dims[0] > chunkSize || dims[1] > chunkSize || dims[2] > chunkSize);
  if (eligible) {
    for (const cell of cells) {
      if (cell.s && !shapeIsCube(voxelShapeCode(cell))) { eligible = false; break; }
    }
  }
  chunkEligibleCache.set(volume, { chunkSize, eligible });
  return eligible;
}

/**
 * Whether a volume needs the general grouped mesher. Plain opaque/cutout
 * full-cube blocks (including full-cube model geometry with full-face overlays,
 * such as grass top variants) keep the fast greedy/chunk path when
 * `chunkOverlays` is enabled; any non-cube model or translucent block goes
 * through grouped meshes so opaque blocks stay in the opaque buffer and each
 * transparent block gets its own mesh, draw order and alpha mode.
 */
export function voxelRequiresGroups(volume, blockTable, { chunkOverlays = false } = {}) {
  if (!volume || !Array.isArray(blockTable)) return false;
  const needsGroups = (entry) => {
    if (!entry) return false;
    const renderType = entry.renderType || 'opaque';
    if (entry.fluid) return true;
    if (renderType === 'translucent' || entry.translucent === true) return true;
    if (entry.model && entry.fullCube === false) {
      if (chunkOverlays && entry.fullCubeGeometry === true
        && (renderType === 'opaque' || renderType === 'cutout')) {
        const plan = modelOverlayPlan(entry);
        if (plan.valid) return false;
      }
      return true;
    }
    // Legacy/plain cube entries: cutout/translucent transparency keeps the
    // established grouped path (per-block draw, alpha mode, face culling rule);
    // only full-cube model geometry with full-face overlays opts into chunks.
    return renderType !== 'opaque';
  };
  // Palette entries are normally a handful even when the library's full block
  // table has over a thousand entries. Check the palette first so a 40k-cell
  // scene of plain cubes does not rescan every cell on every render.
  const paletteLength = Math.min(volume.palette?.length || 0, blockTable.length);
  let any = false;
  for (let index = 0; index < paletteLength; index++) {
    if (needsGroups(blockTable[index])) { any = true; break; }
  }
  // The palette can keep unused block IDs from earlier brushes; scan the cells
  // only when a palette entry could require grouping.
  if (!any) return false;
  for (const cell of volume.cells || []) {
    if (needsGroups(blockTable[cell.c])) return true;
  }
  return false;
}

export function voxelMeshGroups(volume, options = {}) {
  const lightField = options.lightField || null;
  const dims = volume?.dimensions || [0, 0, 0];
  const cellSize = Math.max(1e-6, Number(volume?.cellSize) || 1);
  const offsets = [dims[0] / 2, dims[1] / 2, dims[2] / 2];
  const table = options.blockTable || buildVoxelBlockTable(volume, {}, null);
  const cells = volume.cells || [];
  const cellMap = new Map();
  for (const cell of cells) cellMap.set(groupCellKey(cell.x, cell.y, cell.z), cell);
  const overrides = volume.faces && typeof volume.faces === 'object' ? volume.faces : null;
  const groups = new Map();
  const shapeCache = new Map();
  let totalFaces = 0;

  const isFullCubeCell = (cell) => cellHasFullCubeGeometry(cell, table);
  const entryForCell = (cell) => (cell ? table[cell.c] : null);
  const neighbourContinuesModelPlane = (cell, normal, bound, entry) => {
    if (!bound) return null;
    const [axis, delta] = bound;
    const nx = cell.x + (axis === 0 ? delta : 0);
    const ny = cell.y + (axis === 1 ? delta : 0);
    const nz = cell.z + (axis === 2 ? delta : 0);
    const neighbour = cellMap.get(groupCellKey(nx, ny, nz));
    if (!neighbour || !isFullCubeCell(neighbour)) return null;
    const nEntry = entryForCell(neighbour);
    if (!nEntry) return null;
    const ahead = cellMap.get(groupCellKey(nx + normal[0], ny + normal[1], nz + normal[2]));
    if (ahead) {
      const aheadEntry = entryForCell(ahead);
      if (aheadEntry && isFullCubeCell(ahead) && (aheadEntry.renderType || 'opaque') === 'opaque') return null;
    }
    return { value: nEntry.value, filled: true };
  };

  // Neighbour-aware blockstates (fences, walls, fence gates) are resolved per
  // cell from the live occupancy map. The compiled variants are cached by the
  // resolver and by this mesh pass; plain blocks keep their single model.
  const connectionCache = new Map();
  const neighbourEntryAt = (cell, dx, dy, dz) => {
    const neighbour = cellMap.get(groupCellKey(cell.x + dx, cell.y + dy, cell.z + dz));
    return { cell: neighbour || null, entry: neighbour ? table[neighbour.c] || null : null };
  };
  const isConnectionNeighbour = ({ cell: neighbour, entry: nEntry }) => {
    if (!neighbour || !nEntry) return false;
    if (nEntry.connectionKind) return true;
    if (nEntry.fluid) return false;
    const shape = neighbour.s ? voxelShapeCode(neighbour) : 'cube';
    if (shape !== 'cube') return false;
    const renderType = nEntry.renderType || 'opaque';
    if (renderType === 'translucent') return false;
    if (renderType === 'cutout') return nEntry.fullCubeGeometry === true;
    return nEntry.fullCube !== false || nEntry.fullCubeGeometry === true;
  };
  const connectionPropsForCell = (cell, entry) => {
    const north = neighbourEntryAt(cell, 0, 0, -1);
    const south = neighbourEntryAt(cell, 0, 0, 1);
    const east = neighbourEntryAt(cell, 1, 0, 0);
    const west = neighbourEntryAt(cell, -1, 0, 0);
    const kind = entry.connectionKind;
    if (kind === 'fence' || kind === 'pane') {
      return {
        north: isConnectionNeighbour(north) ? 'true' : 'false',
        south: isConnectionNeighbour(south) ? 'true' : 'false',
        east: isConnectionNeighbour(east) ? 'true' : 'false',
        west: isConnectionNeighbour(west) ? 'true' : 'false',
      };
    }
    if (kind === 'wall') {
      const side = (neighbour) => {
        if (!isConnectionNeighbour(neighbour)) return 'none';
        const nKind = neighbour.entry?.connectionKind;
        if (nKind === 'fence' || nKind === 'fence_gate') return 'low';
        return 'tall';
      };
      return {
        up: 'true',
        north: side(north),
        south: side(south),
        east: side(east),
        west: side(west),
      };
    }
    if (kind === 'fence_gate') {
      const ew = isConnectionNeighbour(east) || isConnectionNeighbour(west);
      const ns = isConnectionNeighbour(north) || isConnectionNeighbour(south);
      // Default gate model spans X (thin along Z). Flip to the perpendicular
      // axis when only north/south neighbours connect so it sits in line.
      const facing = (ns && !ew) ? 'east' : 'north';
      const sideNeighbours = facing === 'north' ? [east, west] : [north, south];
      const inWall = sideNeighbours.some((neighbour) => neighbour.entry?.connectionKind === 'wall');
      return { facing, in_wall: inWall ? 'true' : 'false', open: 'false' };
    }
    return null;
  };
  const resolveConnectionEntry = (cell, entry) => {
    if (!entry.connectionKind || typeof entry.connectionResolver !== 'function') return entry;
    const props = connectionPropsForCell(cell, entry);
    if (!props) return entry;
    const keys = Object.keys(props).sort();
    const cacheKey = `${cell.c}|${keys.map((key) => `${key}=${props[key]}`).join(',')}`;
    let resolved = connectionCache.get(cacheKey);
    if (!resolved) {
      const model = entry.connectionResolver(entry.value, props);
      resolved = model && model.quads?.length
        ? { ...entry, model, quads: model.quads, stateProperties: model.stateProperties || props,
            cullBackfaces: model.cullBackfaces === true }
        : entry;
      connectionCache.set(cacheKey, resolved);
    }
    return resolved;
  };

  for (const cell of cells) {
    const baseEntry = table[cell.c];
    if (!baseEntry) continue;
    const entry = resolveConnectionEntry(cell, baseEntry);
    const shape = cell.s ? voxelShapeCode(cell) : 'cube';
    const group = groupForCell(groups, entry);
    group.cx += cell.x + 0.5;
    group.cy += cell.y + 0.5;
    group.cz += cell.z + 0.5;
    group.cells += 1;
    const base = [
      (cell.x - offsets[0]) * cellSize,
      (cell.y - offsets[1]) * cellSize,
      (cell.z - offsets[2]) * cellSize,
    ];
    const cellCoord = [cell.x, cell.y, cell.z];

    if (shape === 'cube' && entry.fluid) {
      // Unified fluid surface: sources and flowing cells share one pass. The
      // top vertices average the same-fluid height of the 2x2 cells touching
      // each corner, so adjacent levels meet in a continuous slope instead of
      // vertical block panes. Interior faces between same-fluid cells are
      // never emitted, and the sides/back of a waterfall column stay full.
      const fluidKind = entry.fluid;
      const fluidInfoAt = (x, y, z) => {
        const other = cellMap.get(groupCellKey(x, y, z));
        if (!other) return null;
        const otherEntry = entryForCell(other);
        if (!otherEntry || otherEntry.fluid !== fluidKind) return null;
        return { cell: other, entry: otherEntry };
      };
      const heightCache = new Map();
      const ownHeightOf = (other) => {
        const key = groupCellKey(other.x, other.y, other.z);
        if (heightCache.has(key)) return heightCache.get(key);
        let height;
        if (fluidInfoAt(other.x, other.y + 1, other.z) || fluidInfoAt(other.x, other.y - 1, other.z)) {
          // Stacked fluid (a falling column or deliberately stacked sources)
          // fills the block so waterfalls have no slats.
          height = 1;
        } else if (Number(other.f) > 0) {
          const level = Math.max(1, Math.min(7, Math.trunc(Number(other.f))));
          height = Math.max(1 / 9, (8 - level) / 9);
        } else {
          height = 8 / 9;
        }
        heightCache.set(key, height);
        return height;
      };
      const cornerHeight = (other, corner) => {
        const vx = other.x + (corner[0] ? 1 : 0);
        const vz = other.z + (corner[2] ? 1 : 0);
        let sum = 0;
        let count = 0;
        // Fixed order gives adjacent cells identical corner heights, so the
        // shared top edge is watertight and slopes in both directions.
        for (const ox of [vx - 1, vx]) {
          for (const oz of [vz - 1, vz]) {
            const neighbourFluid = fluidInfoAt(ox, other.y, oz);
            if (!neighbourFluid) continue;
            sum += ownHeightOf(neighbourFluid.cell);
            count += 1;
          }
        }
        return count ? sum / count : ownHeightOf(other);
      };
      for (let f = 0; f < FACES.length; f++) {
        const face = FACES[f];
        const neighbour = neighborCell(cellMap, cell, face.normal);
        if (neighbour) {
          const nEntry = entryForCell(neighbour);
          const nShape = neighbour.s ? voxelShapeCode(neighbour) : 'cube';
          // No face between two cells of the same fluid: the sloped top skin
          // is the visible surface and the sides stop at the outer shoreline.
          if (nEntry?.fluid === fluidKind) continue;
          const nFullOpaque = nShape === 'cube' && nEntry && !nEntry.fluid
            && (nEntry.fullCube !== false || nEntry.fullCubeGeometry === true)
            && (nEntry.renderType || 'opaque') === 'opaque';
          if (nFullOpaque) continue;
        }
        const render = cubeFaceRenderInfo(cell, face, entry, table, overrides);
        if (Number(cell.f) > 0) {
          if (entry.fluidFlowTile >= 0) render.tile = entry.fluidFlowTile;
        } else if (entry.fluidSourceAnimated === false && entry.fluidFlowTile >= 0) {
          // Invictus lava_still is a single frame; use its animated flow
          // strip for source lava too so it still moves like the game.
          render.tile = entry.fluidFlowTile;
        }
        render.flags = (render.tile >= 0 ? 1 : 0) | (render.tint ? 4 : 0) | staticLightBitsForRender(entry);
        const uvSpec = FACE_UV_SPECS[f];
        const corners = face.corners;
        for (const o of QUAD_ORDER) {
          const corner = corners[o];
          const y = Math.abs(face.normal[1]) > 0.5
            ? (face.normal[1] > 0 ? cornerHeight(cell, corner) : 0)
            : (corner[1] ? cornerHeight(cell, corner) : 0);
          const position = [
            base[0] + corner[0] * cellSize,
            base[1] + y * cellSize,
            base[2] + corner[2] * cellSize,
          ];
          const uv = [
            (cellCoord[uvSpec.uAxis] + corner[uvSpec.uAxis]) * uvSpec.uSign,
            (cellCoord[uvSpec.vAxis] + corner[uvSpec.vAxis]) * uvSpec.vSign,
          ];
          const bary = QUAD_BARY[QUAD_ORDER.indexOf(o) >= 0 ? QUAD_ORDER.indexOf(o) : 0];
          const flags = lightGridVertex(
            render.flags, lightField, f,
            [cell.x + corner[0], cell.y + corner[1], cell.z + corner[2]],
          );
          pushVertex(group, position, face.normal, uv, bary, render.color, 0, render.tile, flags);
        }
        group.faces += 1;
        totalFaces += 1;
      }
      continue;
    }

    if (shape === 'cube' && entry.model && entry.fullCube === false) {
      // General block model geometry (stairs, rails, fences, bells, ...).
      for (const quad of entry.quads || []) {
        // A model face lying exactly on the cell boundary and facing a full
        // opaque neighbour is hidden by that neighbour's face. Drawing both
        // coplanar faces z-fights: the bed/stairs/rail bottoms striped against
        // the floor, and fences flickered beside solid blocks. Cull the model
        // face on the same rule as cube face culling; transparent or partial
        // neighbours keep the face visible.
        const normal = quad.normal || [0, 0, 0];
        const axis = Math.abs(normal[0]) >= Math.abs(normal[1]) && Math.abs(normal[0]) >= Math.abs(normal[2])
          ? 0 : (Math.abs(normal[1]) >= Math.abs(normal[2]) ? 1 : 2);
        const sign = normal[axis] >= 0 ? 1 : -1;
        const edge = sign > 0 ? 1 : 0;
        if (Math.abs(normal[axis]) > 0.5
          && quad.positions.every((p) => Math.abs(p[axis] - edge) < 1e-4)) {
          const neighbour = cellMap.get(groupCellKey(
            cell.x + (axis === 0 ? sign : 0),
            cell.y + (axis === 1 ? sign : 0),
            cell.z + (axis === 2 ? sign : 0),
          ));
          if (neighbour && isFullCubeCell(neighbour)) {
            const nEntry = entryForCell(neighbour);
            const nRenderType = nEntry?.renderType || 'opaque';
            const currentRenderType = entry.renderType || 'opaque';
            // A touching face inside the same full-cube model block (grass top
            // overlay variants, for example) is hidden just like the fast cube
            // path hides opaque neighbours. Without the same-value cutout case,
            // every grass cell emitted all ten model quads (base six plus four
            // side overlays), so a 39k-cell terrain produced 392,440 faces and
            // multi-second frames instead of ~surface faces.
            if (nRenderType === 'opaque') continue;
            if (currentRenderType !== 'opaque' && nEntry?.value === entry.value) continue;
          }
        }
        let masks = [0, 0];
        if (!quad.noOutline) {
          const bounds = Array.isArray(quad.edgeBounds) ? quad.edgeBounds : null;
          const suppress = Number(quad.outlineSuppress) || 0;
          const geometryEdges = [false, false, false, false];
          const regionEdges = [false, false, false, false];
          const blockEdges = [false, false, false, false];
          for (let e = 0; e < 4; e++) {
            const bound = bounds?.[e] || null;
            const suppressed = (suppress & (1 << e)) !== 0;
            let geom = !suppressed;
            let region = !suppressed;
            const block = !suppressed && (geom || Boolean(bound));
            if (geom && bound) {
              const continuation = neighbourContinuesModelPlane(cell, normal, bound, entry);
              if (continuation) {
                geom = false;
                region = continuation.value !== entry.value;
              }
            }
            geometryEdges[e] = geom;
            regionEdges[e] = region;
            blockEdges[e] = block;
          }
          masks = modelQuadOutlineMasks(blockEdges, geometryEdges, regionEdges);
        }
        if (quad.tile < 0 && !quad.tint) {
          // Untextured fallback model face still draws its fallback colour.
        }
        const color = quad.tint || entry.color || [1, 1, 1];
        const baseFlags = (quad.tile >= 0 ? 1 : 0) | (quad.tint ? 4 : 0) | staticLightBitsForRender(entry);
        // A full-cube model face lies on the cell boundary: sample the air cell
        // in front of it like a fast cube face. Sampling the opaque cell itself
        // returned sky/block light 0, making model-textured cubes (grass, snow,
        // anything with an overlay) render black under BSL/Solas while plain
        // stone on the fast path stayed lit. Partial model quads keep cell light.
        const boundaryFace = Math.abs(normal[axis]) > 0.5
          && quad.positions.every((p) => Math.abs(p[axis] - edge) < 1e-4);
        const hasLight = Boolean(lightField && (lightField.levels || lightField.skyLevels));
        const vertexFlags = quad.positions.map((p) => {
          if (!hasLight) return baseFlags;
          const light = boundaryFace
            ? sampleVoxelFaceVertexLight(lightField, cell.x, cell.y, cell.z, normal, p)
            : sampleVoxelCellLight(lightField, cell.x, cell.y, cell.z);
          return packVoxelVertexLight(baseFlags, {
            blockLevel: light.level,
            colorIndex: light.color,
            skyLevel: light.sky,
          });
        });
        const points = quad.positions.map((p) => [
          base[0] + p[0] * cellSize,
          base[1] + p[1] * cellSize,
          base[2] + p[2] * cellSize,
        ]);
        const uvs = quad.uvs;
        const order = [0, 2, 1, 2, 3, 1];
        const bary = [[1, 0], [0, 1], [0, 0], [1, 0], [0, 1], [0, 0]];
        // Compiled block-model faces can arrive with either winding (UV
        // rotation and face-name remapping flip some elements; stairs had
        // reversed top/back quads). Match the voxel cube convention so opaque
        // model groups (slabs/stairs) never lose faces under backface culling.
        let windingFlip = false;
        if (points.length === 4 && normal) {
          const ex = points[2][0] - points[0][0];
          const ey = points[2][1] - points[0][1];
          const ez = points[2][2] - points[0][2];
          const fx = points[1][0] - points[0][0];
          const fy = points[1][1] - points[0][1];
          const fz = points[1][2] - points[0][2];
          const cx = ey * fz - ez * fy;
          const cy = ez * fx - ex * fz;
          const cz = ex * fy - ey * fx;
          windingFlip = cx * normal[0] + cy * normal[1] + cz * normal[2] < -1e-9;
        }
        for (let k = 0; k < 6; k++) {
          const slot = k % 3;
          const source = windingFlip ? k - slot + (2 - slot) : k;
          const corner = order[source];
          const mask = k < 3 ? masks[0] : masks[1];
          pushVertex(group, points[corner], normal, uvs[corner], bary[source], color, mask, quad.tile, vertexFlags[corner]);
        }
        group.faces += 1;
        totalFaces += 1;
      }
      continue;
    }

    if (shape === 'cube') {
      for (let f = 0; f < FACES.length; f++) {
        const face = FACES[f];
        const neighbour = neighborCell(cellMap, cell, face.normal);
        if (neighbour) {
          const nEntry = entryForCell(neighbour);
          const nShape = neighbour.s ? voxelShapeCode(neighbour) : 'cube';
          const nFullCube = nShape === 'cube' && nEntry && (nEntry.fullCube !== false || nEntry.fullCubeGeometry === true);
          if (nFullCube) {
            const nRenderType = nEntry.renderType || 'opaque';
            const currentRenderType = entry.renderType || 'opaque';
            if (nRenderType === 'opaque') {
              // Opaque neighbours hide every touching face.
              continue;
            }
            if (currentRenderType !== 'opaque' && nEntry.value === entry.value) {
              // Glass-glass / water-water / leaves-leaves share faces.
              continue;
            }
            // Opaque current against transparent neighbour keeps its face:
            // that face is what you see through the glass.
          }
        }
        const render = cubeFaceRenderInfo(cell, face, entry, table, overrides);
        if (entry.fluid && entry.fluidSourceAnimated === false && entry.fluidFlowTile >= 0) {
          render.tile = entry.fluidFlowTile;
          render.flags = 1 | (render.tint ? 4 : 0) | staticLightBitsForRender(entry);
        }
        const groupMask = cubeFaceGroupMask(cell, f, cellMap, table, entry);
        const uvSpec = FACE_UV_SPECS[f];
        const corners = face.corners;
        for (const o of QUAD_ORDER) {
          const corner = corners[o];
          const position = [
            base[0] + corner[0] * cellSize,
            base[1] + corner[1] * cellSize,
            base[2] + corner[2] * cellSize,
          ];
          const uv = [
            (cellCoord[uvSpec.uAxis] + corner[uvSpec.uAxis]) * uvSpec.uSign,
            (cellCoord[uvSpec.vAxis] + corner[uvSpec.vAxis]) * uvSpec.vSign,
          ];
          const bary = QUAD_BARY[QUAD_ORDER.indexOf(o) >= 0 ? QUAD_ORDER.indexOf(o) : 0];
          const flags = lightCubeFaceVertex(render.flags, lightField, f, cell, corner);
          pushVertex(group, position, face.normal, uv, bary, render.color, groupMask, render.tile, flags);
        }
        group.faces += 1;
        totalFaces += 1;
      }
      continue;
    }

    // Partial shapes (slab, slope, ...) keep their existing geometry. A
    // shape's boundary face only culls against a full opaque cube neighbour.
    let faces = shapeCache.get(shape);
    if (!faces) { faces = preparedShapeFaces(shape); shapeCache.set(shape, faces); }
    for (const face of faces) {
      if (face.boundary) {
        const neighbour = neighborCell(cellMap, cell, face.boundary);
        if (neighbour && isFullCubeCell(neighbour)) {
          const nEntry = entryForCell(neighbour);
          if ((nEntry?.renderType || 'opaque') === 'opaque') continue;
        }
      }
      const render = shapeFaceRenderInfo(face, entry);
      const vertices = face.vertices;
      const normal = face.normal;
      const faceUvs = shapeFaceUvs(face);
      for (let t = 0; t < face.tri.length; t += 3) {
        const fanIndex = face.tri[t + 1];
        const mask = shapeTriOutlineMask(vertices.length, fanIndex);
        for (let k = 0; k < 3; k++) {
          const vertexIndex = face.tri[t + k];
          const corner = vertices[vertexIndex];
          const position = [
            base[0] + corner[0] * cellSize,
            base[1] + corner[1] * cellSize,
            base[2] + corner[2] * cellSize,
          ];
          pushVertex(group, position, normal, faceUvs[vertexIndex], QUAD_BARY[k], render.color, mask, render.tile, lightCellVertex(render.flags, lightField, cell));
        }
        group.faces += 1;
        totalFaces += 1;
      }
    }
  }

  const finalized = [...groups.values()].map(finishGroup);
  const order = { opaque: 0, cutout: 1, translucent: 2 };
  finalized.sort((a, b) => (order[a.renderType] - order[b.renderType]) || a.key.localeCompare(b.key));
  return {
    groups: finalized,
    vertexCount: finalized.reduce((sum, group) => sum + group.vertexCount, 0),
    triangles: finalized.reduce((sum, group) => sum + group.triangles, 0),
    faces: totalFaces,
    voxels: cells.length,
  };
}

/** Pack one attribute group into the backend's 16-float interleaved layout. */
export function packVoxelGroupAttributes(group) {
  const count = group.vertexCount;
  const data = new Float32Array(count * PACKED_FLOATS);
  let dp = 0;
  for (let i = 0; i < count; i++) {
    const p = i * 3;
    const c = i * 4;
    const uv = i * 2;
    data[dp] = group.positions[p];
    data[dp + 1] = group.positions[p + 1];
    data[dp + 2] = group.positions[p + 2];
    data[dp + 3] = group.normals[p];
    data[dp + 4] = group.normals[p + 1];
    data[dp + 5] = group.normals[p + 2];
    data[dp + 6] = group.uvs[uv];
    data[dp + 7] = group.uvs[uv + 1];
    data[dp + 8] = group.colors[c];
    data[dp + 9] = group.colors[c + 1];
    data[dp + 10] = group.colors[c + 2];
    data[dp + 11] = group.edgeMasks[i];
    data[dp + 12] = group.barys[uv];
    data[dp + 13] = group.barys[uv + 1];
    data[dp + 14] = group.tileIndices[i];
    data[dp + 15] = group.flags[i];
    dp += PACKED_FLOATS;
  }
  return {
    key: group.key,
    renderType: group.renderType,
    blockValue: group.blockValue,
    cullBackfaces: group.cullBackfaces === true,
    vertexCount: count,
    faces: group.faces,
    triangles: group.triangles,
    centroid: group.centroid,
    data,
  };
}

export function voxelPackedGroups(volume, options = {}) {
  const meshed = voxelMeshGroups(volume, options);
  return {
    ...meshed,
    groups: meshed.groups.map((group) => packVoxelGroupAttributes(group)),
  };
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
export function voxelChunkMeshPacked(volume, chunk, chunkSize = 32, options = {}) {
  const lightField = options.lightField || null;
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
    return { data: new Float32Array(0), vertexCount: 0, triangleCount: 0, faces: 0, alphaMode: 0, voxels: 0 };
  }
  const sx = cw + 2;
  const sy = ch + 2;
  const sz = cd + 2;
  const grid = new Uint8Array(sx * sy * sz);
  const indexGrid = new Uint16Array(sx * sy * sz);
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
    const padded = padKey(cell.x, cell.y, cell.z);
    grid[padded] = 1;
    indexGrid[padded] = Math.min(65535, (Number(cell.c) || 0) + 1);
    if (cell.x >= x0 && cell.x < x0 + cw && cell.y >= y0 && cell.y < y0 + ch && cell.z >= z0 && cell.z < z0 + cd) {
      chunkCells.push(cell);
    }
  }
  if (!chunkCells.length) {
    return { data: new Float32Array(0), vertexCount: 0, triangleCount: 0, faces: 0, alphaMode: 0, voxels: 0 };
  }
  const palette = Array.isArray(volume.palette) ? volume.palette : [];
  const paletteKeys = palette.map((value) => voxelValueKey(value));
  const { resolve: resolveRender, paletteRender } = makeRenderResolver(options.blockTable || null);
  const paletteRenders = palette.map((value, index) => paletteRender(index, value));
  const paletteColors = palette.map((value, index) => (
    paletteRenders[index]?.color || voxelColorChannels(isVoxelColorValue(value) ? value : '#ffffff', '#ffffff')
  ));
  // Full-cube model geometry can carry extra coplanar full-face quads (the
  // grass side overlay). The base cube faces stay in the greedy pass; each
  // exposed cell face emits its overlay quads after the base quads so cutout
  // alpha blends over the base side texture.
  const paletteOverlays = paletteRenders.map((entry) => (
    entry && entry.fullCube === false && entry.fullCubeGeometry === true
      ? (() => { const plan = modelOverlayPlan(entry); return plan.valid ? plan.overlays : null; })()
      : null
  ));
  const chunkAlphaMode = paletteRenders.some((entry) => (entry?.renderType || 'opaque') === 'cutout') ? 1 : 0;
  const overrides = volume.faces && typeof volume.faces === 'object' ? volume.faces : null;
  const hasGlobalOverrides = overrides
    ? FACES.some((face) => typeof overrides[face.name] === 'string')
    : false;
  const base = [x0, y0, z0];
  const localDeltas = FACES.map((face) => face.normal[0] + face.normal[1] * sx + face.normal[2] * sx * sy);
  const localDims = [cw, ch, cd];
  const quads = [];
  const overlayQuads = [];
  const hasChunkCell = (x, y, z) => {
    const lx = x - x0;
    const ly = y - y0;
    const lz = z - z0;
    if (lx < -1 || lx > cw || ly < -1 || ly > ch || lz < -1 || lz > cd) return false;
    return grid[(lx + 1) + (ly + 1) * sx + (lz + 1) * sx * sy] === 1;
  };
  const chunkCellValueAt = (x, y, z) => {
    const lx = x - x0;
    const ly = y - y0;
    const lz = z - z0;
    if (lx < -1 || lx > cw || ly < -1 || ly > ch || lz < -1 || lz > cd) return null;
    const index = indexGrid[(lx + 1) + (ly + 1) * sx + (lz + 1) * sx * sy] - 1;
    return index >= 0 ? (paletteKeys[index] ?? null) : null;
  };
  const maxPlaneCells = Math.max(
    (cw + 1) * ch * cd,
    (ch + 1) * cw * cd,
    (cd + 1) * cw * ch,
  );
  const sharedPlaneGrid = new Int32Array(maxPlaneCells);
  const sharedOverlayGrid = new Int32Array(maxPlaneCells);
  for (const dir of GREEDY_DIRECTIONS) {
    const du = localDims[dir.uAxis];
    const dv = localDims[dir.vAxis];
    const axisDim = localDims[dir.axis];
    // A dense plane raster replaces the old per-direction Map of string keys,
    // entries arrays and used Sets. Cells are consumed by zeroing their slot
    // during the row-major greedy scan, and merge keys become small integers.
    const planeSize = (axisDim + 1) * du * dv;
    const planeGrid = sharedPlaneGrid.subarray(0, planeSize);
    const planeEntries = new Array(axisDim + 1).fill(null);
    const faceDef = FACES[dir.face];
    const faceName = faceDef.name;
    const faceNormalKey = faceDef.normal.join(',');
    const mergeInfos = [null];
    const mergeIds = new Map();
    const paletteFaceIds = new Int32Array(Math.max(1, palette.length));
    const internRender = (render) => {
      const mergeKey = `${colourKeyOf(render.colour)}|${render.valueKey}`;
      let id = mergeIds.get(mergeKey);
      if (!id) {
        id = mergeInfos.length;
        mergeIds.set(mergeKey, id);
        mergeInfos.push({
          colour: render.colour,
          tile: render.tile,
          flags: render.flags,
          translucent: render.translucent,
          valueKey: render.valueKey,
        });
      }
      return id;
    };
    const paletteFaceId = (paletteIndex) => {
      let id = paletteFaceIds[paletteIndex];
      if (id) return id;
      const render = cellFaceRender(
        { c: paletteIndex }, faceDef, paletteRenders, resolveRender, null, null, null,
      );
      id = internRender(render);
      paletteFaceIds[paletteIndex] = id;
      return id;
    };
    const globalOverrideValue = hasGlobalOverrides && typeof overrides[faceName] === 'string'
      ? overrides[faceName]
      : null;
    const globalOverrideId = globalOverrideValue
      ? internRender(cellFaceRender(
        { c: 0 }, faceDef, paletteRenders, resolveRender, overrides, null,
        hasGlobalOverrides ? overrides : null,
      ))
      : 0;
    const singlePaletteId = palette.length === 1 && !overrides ? paletteFaceId(0) : 0;
    const overlayGrid = sharedOverlayGrid.subarray(0, planeSize);
    overlayGrid.fill(0);
    const overlayInfos = [null];
    const overlayPaletteIds = new Int32Array(Math.max(1, palette.length));
    const overlayIdFor = (paletteIndex) => {
      let id = overlayPaletteIds[paletteIndex];
      if (id) return id;
      const overlays = paletteOverlays[paletteIndex]?.get(faceName);
      if (!overlays || overlays.length !== 1) return 0;
      const spec = overlays[0];
      id = overlayInfos.length;
      overlayInfos.push(spec);
      overlayPaletteIds[paletteIndex] = id;
      return id;
    };
    const planeStride = du * dv;
    const axisIndex = dir.axis;
    const uIndex = dir.uAxis;
    const vIndex = dir.vAxis;
    const signOffset = dir.sign > 0 ? 1 : 0;
    for (let ci = 0; ci < chunkCells.length; ci++) {
      const cell = chunkCells[ci];
      const lx = cell.x - x0;
      const ly = cell.y - y0;
      const lz = cell.z - z0;
      const pad = (lx + 1) + (ly + 1) * sx + (lz + 1) * sx * sy;
      if (grid[pad + localDeltas[dir.face]] !== 0) continue;
      let id;
      if (overrides) {
        const entry = overrides[`${cell.x},${cell.y},${cell.z}`];
        const cellOverride = entry && typeof entry === 'object' ? entry : null;
        let overrideValue = null;
        if (cellOverride) {
          const local = cellOverride[faceName] || cellOverride[faceNormalKey];
          if (typeof local === 'string') overrideValue = local;
        }
        if (!overrideValue && globalOverrideValue) {
          id = globalOverrideId;
        } else if (overrideValue) {
          id = internRender(cellFaceRender(
            cell, faceDef, paletteRenders, resolveRender, overrides, cellOverride,
            hasGlobalOverrides ? overrides : null,
          ));
        } else if (cell.c >= 0 && cell.c < palette.length) {
          id = paletteFaceId(cell.c);
        } else {
          id = internRender(cellFaceRender(
            cell, faceDef, paletteRenders, resolveRender, null, null, null,
          ));
        }
      } else if (singlePaletteId && cell.c === 0) {
        id = singlePaletteId;
      } else if (cell.c >= 0 && cell.c < palette.length) {
        id = paletteFaceId(cell.c);
      } else {
        id = internRender(cellFaceRender(
          cell, faceDef, paletteRenders, resolveRender, null, null, null,
        ));
      }
      const planeCoord = (axisIndex === 0 ? lx : axisIndex === 1 ? ly : lz) + signOffset;
      const u = uIndex === 0 ? lx : (uIndex === 1 ? ly : lz);
      const v = vIndex === 0 ? lx : (vIndex === 1 ? ly : lz);
      const planeKey = v * du + u;
      planeGrid[planeCoord * du * dv + planeKey] = id;
      let entries = planeEntries[planeCoord];
      if (!entries) {
        entries = [];
        planeEntries[planeCoord] = entries;
      }
      entries.push(planeKey);
      const overlays = paletteOverlays[cell.c]?.get(faceName);
      if (overlays?.length === 1) {
        const overlayId = overlayIdFor(cell.c);
        if (overlayId) overlayGrid[planeCoord * planeStride + planeKey] = overlayId;
      } else if (overlays?.length > 1) {
        // Rare multi-overlay model faces cannot share one plane slot; emit
        // their extra quads directly in flat-corner order.
        const faceCorners = faceDef.corners;
        const corners = [
          cell.x + faceCorners[0][0], cell.y + faceCorners[0][1], cell.z + faceCorners[0][2],
          cell.x + faceCorners[1][0], cell.y + faceCorners[1][1], cell.z + faceCorners[1][2],
          cell.x + faceCorners[2][0], cell.y + faceCorners[2][1], cell.z + faceCorners[2][2],
          cell.x + faceCorners[3][0], cell.y + faceCorners[3][1], cell.z + faceCorners[3][2],
        ];
        for (const overlay of overlays) {
          overlayQuads.push({
            face: dir.face,
            corners,
            colour: overlay.colour,
            tile: overlay.tile,
            flags: overlay.flags,
            translucent: false,
            outlineMasks: [0, 0],
          });
        }
      }
    }
    for (let planeCoord = 0; planeCoord <= axisDim; planeCoord++) {
      const entries = planeEntries[planeCoord];
      if (!entries) continue;
      if (entries.length > 1) entries.sort((a, b) => a - b);
      const planeBase = planeCoord * planeStride;
      for (let ei = 0; ei < entries.length; ei++) {
        const rawKey = entries[ei];
        const id = planeGrid[planeBase + rawKey];
        if (!id) continue;
        const v = Math.floor(rawKey / du);
        const u = rawKey - v * du;
        let w = 1;
        while (u + w < du && planeGrid[planeBase + rawKey + w] === id) w += 1;
        let h = 1;
        outer: while (v + h < dv) {
          const nextRow = planeBase + (v + h) * du + u;
          for (let i = 0; i < w; i++) {
            if (planeGrid[nextRow + i] !== id) break outer;
          }
          h += 1;
        }
        for (let j = 0; j < h; j++) {
          const start = planeBase + (v + j) * du + u;
          planeGrid.fill(0, start, start + w);
        }
        const info = mergeInfos[id];
        const globalPlane = base[dir.axis] + planeCoord;
        const globalU = base[dir.uAxis] + u;
        const globalV = base[dir.vAxis] + v;
        greedyQuadOutlineQuads(
          dir, globalPlane, globalU, globalV, w, h,
          hasChunkCell, chunkCellValueAt, info.valueKey,
          (corners, outlineMasks) => {
            quads.push({
              face: dir.face,
              corners,
              colour: info.colour,
              tile: info.tile,
              flags: info.flags,
              translucent: info.translucent,
              outlineMasks,
            });
          },
        );
      }
    }
    // Overlay faces (grass side fringe) greedily merge over exposed cells on
    // the same plane with the same texture/tint, just like the base cube faces.
    // They keep mask 0 because the base face's masks already draw the outlines.
    if (overlayInfos.length > 1) {
      for (let planeCoord = 0; planeCoord <= axisDim; planeCoord++) {
        const planeBase = planeCoord * planeStride;
        for (let v = 0; v < dv; v++) {
          const rowStart = planeBase + v * du;
          for (let u = 0; u < du; u++) {
            const id = overlayGrid[rowStart + u];
            if (!id) continue;
            let w = 1;
            while (u + w < du && overlayGrid[rowStart + u + w] === id) w += 1;
            let h = 1;
            outerOverlay: while (v + h < dv) {
              const nextRow = planeBase + (v + h) * du + u;
              for (let i = 0; i < w; i++) {
                if (overlayGrid[nextRow + i] !== id) break outerOverlay;
              }
              h += 1;
            }
            for (let j = 0; j < h; j++) {
              const start = planeBase + (v + j) * du + u;
              overlayGrid.fill(0, start, start + w);
            }
            const info = overlayInfos[id];
            overlayQuads.push({
              face: dir.face,
              corners: greedyQuadCorners(
                dir.face,
                base[dir.axis] + planeCoord,
                base[dir.uAxis] + u,
                base[dir.vAxis] + v,
                w,
                h,
              ),
              colour: info.colour,
              tile: info.tile,
              flags: info.flags,
              translucent: false,
              outlineMasks: [0, 0],
            });
          }
        }
      }
    }
  }
  const allQuads = overlayQuads.length ? quads.concat(overlayQuads) : quads;
  const vertexCount = allQuads.length * 6;
  const data = new Float32Array(vertexCount * PACKED_FLOATS);
  const [fallbackA, fallbackB] = greedyQuadMasks();
  let dp = 0;
  for (const quad of allQuads) {
    const normal = FACES[quad.face].normal;
    const uvSpec = FACE_UV_SPECS[quad.face];
    const colour = quad.colour;
    const [maskA, maskB] = quad.outlineMasks || [fallbackA, fallbackB];
    const tile = Number.isInteger(quad.tile) ? quad.tile : -1;
    const quadFlags = (quad.flags || 0) | (quad.translucent ? 2 : 0);
    for (let o = 0; o < QUAD_ORDER.length; o++) {
      const corner = QUAD_ORDER[o] * 3;
      data[dp] = (quad.corners[corner] - offsets[0]) * cellSize;
      data[dp + 1] = (quad.corners[corner + 1] - offsets[1]) * cellSize;
      data[dp + 2] = (quad.corners[corner + 2] - offsets[2]) * cellSize;
      data[dp + 3] = normal[0];
      data[dp + 4] = normal[1];
      data[dp + 5] = normal[2];
      data[dp + 6] = quad.corners[corner + uvSpec.uAxis] * uvSpec.uSign;
      data[dp + 7] = quad.corners[corner + uvSpec.vAxis] * uvSpec.vSign;
      data[dp + 8] = colour[0];
      data[dp + 9] = colour[1];
      data[dp + 10] = colour[2];
      data[dp + 11] = o < 3 ? maskA : maskB;
      data[dp + 12] = QUAD_BARY[o][0];
      data[dp + 13] = QUAD_BARY[o][1];
      data[dp + 14] = tile;
      data[dp + 15] = lightGridVertex(
        quadFlags, lightField, quad.face,
        [quad.corners[corner], quad.corners[corner + 1], quad.corners[corner + 2]],
      );
      dp += PACKED_FLOATS;
    }
  }
  return {
    data,
    vertexCount,
    triangleCount: vertexCount / 3,
    faces: allQuads.length,
    alphaMode: chunkAlphaMode,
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
export function voxelRaycast(volume, origin, direction, options = {}) {
  if (!volume?.cells?.length) return null;
  const ignored = options?.ignore || null;
  const isIgnored = ignored
    ? (typeof ignored === 'function'
      ? (x, y, z) => ignored(x, y, z)
      : (x, y, z) => ignored.has(`${x},${y},${z}`))
    : null;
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
    if (hit && !(isIgnored && isIgnored(cell[0], cell[1], cell[2]))) {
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
