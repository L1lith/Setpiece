// Block shapes for palette cells: full cubes, bottom/top slabs and wedges of
// 1/4..1 cell height in four horizontal directions. Shape codes live on the
// sparse cell (`s`), so existing cube-only volumes and face counts are
// unchanged when no shape is present.
//
// Canonical slope geometry rises toward +X: the cross-section in X/Y is the
// right triangle (0,0)-(1,0)-(1,h), extruded through Z. The other directions
// are exact rotations of that unit-cell geometry around Y.

export const VOXEL_SLOPE_DIRECTIONS = ['+x', '-x', '+z', '-z'];
export const VOXEL_SLOPE_QUARTERS = [1, 2, 3, 4];

export const VOXEL_BLOCK_SHAPES = [
  { id: 'cube', label: 'Cube' },
  { id: 'slab', label: 'Slab (bottom)' },
  { id: 'slab_top', label: 'Slab (top)' },
  ...VOXEL_SLOPE_QUARTERS.flatMap((quarters) => VOXEL_SLOPE_DIRECTIONS.map((dir) => ({
    id: `slope:${dir}:${quarters}`,
    label: `Slope ${['', '1/4', '1/2', '3/4', '1'][quarters]} ${dir}`,
    slope: true,
    dir,
    quarters,
  }))),
];

/** Normalise a stored cell shape into a canonical code ('cube' default). */
export function normalizeVoxelShape(value) {
  if (value == null || value === '' || value === 'cube' || value === 'block') return 'cube';
  if (value === 'slab' || value === 'slab_bottom' || value === 'bottom_slab') return 'slab';
  if (value === 'slab_top' || value === 'top_slab') return 'slab_top';
  const text = String(value).trim();
  const match = /^slope:(\+x|-x|\+z|-z):([1-4])$/.exec(text);
  if (match) return `slope:${match[1]}:${match[2]}`;
  // Also accept friendly cardinal names used by UI/API callers.
  const aliases = { e: '+x', east: '+x', w: '-x', west: '-x', s: '+z', south: '+z', n: '-z', north: '-z' };
  const alt = /^slope:([a-z]+):([1-4])$/.exec(text);
  if (alt && aliases[alt[1]]) return `slope:${aliases[alt[1]]}:${alt[2]}`;
  return 'cube';
}

/** Shape stored on a sparse cell; cubes omit `s` to keep the format compact. */
export function storeVoxelShape(value) {
  const shape = normalizeVoxelShape(value);
  return shape === 'cube' ? undefined : shape;
}

export function voxelShapeCode(cell) {
  return normalizeVoxelShape(cell?.s);
}

export function shapeIsCube(shape) {
  return normalizeVoxelShape(shape) === 'cube';
}

export function shapeSlopeInfo(value) {
  const shape = normalizeVoxelShape(value);
  const match = /^slope:(\+x|-x|\+z|-z):([1-4])$/.exec(shape);
  if (!match) return null;
  const quarters = Number(match[2]);
  return { dir: match[1], quarters, height: quarters / 4 };
}

export function shapeHeight(value) {
  const shape = normalizeVoxelShape(value);
  if (shape === 'cube') return 1;
  if (shape === 'slab' || shape === 'slab_top') return 0.5;
  const slope = shapeSlopeInfo(shape);
  return slope ? slope.height : 1;
}

export function shapeLabel(value) {
  const shape = normalizeVoxelShape(value);
  const entry = VOXEL_BLOCK_SHAPES.find((candidate) => candidate.id === shape);
  return entry?.label || shape;
}

const CUBE_FACES = [
  { name: 'front', normal: [0, 0, 1], vertices: [[0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]] },
  { name: 'back', normal: [0, 0, -1], vertices: [[1, 0, 0], [0, 0, 0], [0, 1, 0], [1, 1, 0]] },
  { name: 'right', normal: [1, 0, 0], vertices: [[1, 0, 1], [1, 0, 0], [1, 1, 0], [1, 1, 1]] },
  { name: 'left', normal: [-1, 0, 0], vertices: [[0, 0, 0], [0, 0, 1], [0, 1, 1], [0, 1, 0]] },
  { name: 'top', normal: [0, 1, 0], vertices: [[0, 1, 1], [1, 1, 1], [1, 1, 0], [0, 1, 0]] },
  { name: 'bottom', normal: [0, -1, 0], vertices: [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]] },
];

function boxFaces(minY, maxY, topName = 'top', bottomName = 'bottom') {
  return [
    { name: 'front', normal: [0, 0, 1], vertices: [[0, minY, 1], [1, minY, 1], [1, maxY, 1], [0, maxY, 1]] },
    { name: 'back', normal: [0, 0, -1], vertices: [[1, minY, 0], [0, minY, 0], [0, maxY, 0], [1, maxY, 0]] },
    { name: 'right', normal: [1, 0, 0], vertices: [[1, minY, 1], [1, minY, 0], [1, maxY, 0], [1, maxY, 1]] },
    { name: 'left', normal: [-1, 0, 0], vertices: [[0, minY, 0], [0, minY, 1], [0, maxY, 1], [0, maxY, 0]] },
    { name: topName, normal: [0, 1, 0], vertices: [[0, maxY, 1], [1, maxY, 1], [1, maxY, 0], [0, maxY, 0]] },
    { name: bottomName, normal: [0, -1, 0], vertices: [[0, minY, 0], [1, minY, 0], [1, minY, 1], [0, minY, 1]] },
  ];
}

function canonicalSlopeFaces(height) {
  const h = Math.max(1e-6, Math.min(1, height));
  // Outward normal of y = h * x is (-h, 1, 0).
  const len = Math.hypot(h, 1);
  const slopeNormal = [-h / len, 1 / len, 0];
  return [
    { name: 'bottom', normal: [0, -1, 0], vertices: [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]] },
    { name: 'right', normal: [1, 0, 0], vertices: [[1, 0, 1], [1, 0, 0], [1, h, 0], [1, h, 1]] },
    { name: 'slope', normal: slopeNormal, vertices: [[0, 0, 1], [1, h, 1], [1, h, 0], [0, 0, 0]] },
    { name: 'front', normal: [0, 0, 1], vertices: [[0, 0, 1], [1, 0, 1], [1, h, 1]] },
    { name: 'back', normal: [0, 0, -1], vertices: [[1, 0, 0], [0, 0, 0], [1, h, 0]] },
  ];
}

function rotatePoint(dir, point) {
  const [x, y, z] = point;
  if (dir === '-x') return [1 - x, y, 1 - z];
  if (dir === '+z') return [1 - z, y, x];
  if (dir === '-z') return [z, y, 1 - x];
  return [x, y, z];
}

function rotateNormal(dir, normal) {
  const [nx, ny, nz] = normal;
  if (dir === '-x') return [-nx, ny, -nz];
  if (dir === '+z') return [-nz, ny, nx];
  if (dir === '-z') return [nz, ny, -nx];
  return [nx, ny, nz];
}

function cardinalName(normal) {
  const ax = Math.abs(normal[0]);
  const ay = Math.abs(normal[1]);
  const az = Math.abs(normal[2]);
  if (ay >= ax && ay >= az) return normal[1] >= 0 ? 'top' : 'bottom';
  if (ax >= az) return normal[0] >= 0 ? 'right' : 'left';
  return normal[2] >= 0 ? 'front' : 'back';
}

/**
 * Unit-cell faces for a shape: each face is { name, normal, vertices }
 * in [0,1]^3 local cell space, wound outward. Sloped faces keep name 'slope'.
 */
export function shapeFaces(value) {
  const shape = normalizeVoxelShape(value);
  if (shape === 'cube') return CUBE_FACES.map((face) => ({ ...face, vertices: face.vertices.map((p) => p.slice()) }));
  if (shape === 'slab') return boxFaces(0, 0.5);
  if (shape === 'slab_top') return boxFaces(0.5, 1);
  const slope = shapeSlopeInfo(shape);
  if (!slope) return CUBE_FACES.map((face) => ({ ...face, vertices: face.vertices.map((p) => p.slice()) }));
  return canonicalSlopeFaces(slope.height).map((face) => {
    const normal = rotateNormal(slope.dir, face.normal);
    return {
      name: face.name === 'slope' ? 'slope' : cardinalName(normal),
      normal,
      vertices: face.vertices.map((point) => rotatePoint(slope.dir, point)),
    };
  });
}

/**
 * Unit-cell collision boxes [minX,minY,minZ,maxX,maxY,maxZ].
 * Slopes use four thin stair strips so the existing box character controller
 * can step onto them without a separate ramp solver.
 */
export function shapeBoxes(value) {
  const shape = normalizeVoxelShape(value);
  if (shape === 'cube') return [[0, 0, 0, 1, 1, 1]];
  if (shape === 'slab') return [[0, 0, 0, 1, 0.5, 1]];
  if (shape === 'slab_top') return [[0, 0.5, 0, 1, 1, 1]];
  const slope = shapeSlopeInfo(shape);
  if (!slope) return [[0, 0, 0, 1, 1, 1]];
  const boxes = [];
  const steps = 4;
  for (let i = 0; i < steps; i++) {
    const a = i / steps;
    const b = (i + 1) / steps;
    const top = Math.max(1e-4, slope.height * b);
    let box;
    if (slope.dir === '+x') box = [a, 0, 0, b, top, 1];
    else if (slope.dir === '-x') box = [1 - b, 0, 0, 1 - a, top, 1];
    else if (slope.dir === '+z') box = [0, 0, a, 1, top, b];
    else box = [0, 0, 1 - b, 1, top, 1 - a];
    boxes.push(box);
  }
  return boxes;
}
