#!/usr/bin/env node
// Voxel Studio checks: pure engine operations for slabs/slopes, brushes,
// shapes, auto-grow world compensation, selections and clipboard transforms,
// plus a browser pass that enters the studio through the Edit tool, exercises
// the toolbox, undo/redo, mirror, orbit navigation and persistence.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as M4 from '../engine/src/mat4.js';
import {
  voxelMesh,
  voxelMeshPacked,
  voxelMeshStats,
  voxelChunkSignatures,
  voxelChunkMeshPacked,
  voxelChunkKey,
  voxelRaycast,
  voxelCellShapeBoxes,
} from '../engine/src/voxel.js';
import {
  addVoxelPaletteColor,
  brushCells,
  boxShapeCells,
  clipVoxelCellsToBounds,
  copyVoxelSelection,
  cylinderBoundsCells,
  cylinderShapeCells,
  eraseVoxelCells,
  filterVoxelCellsByMask,
  growVoxelVolume,
  lineCells,
  normalizeVoxelBlockMask,
  normalizeVoxelMaskBlock,
  paintVoxelCells,
  pasteVoxelClipboard,
  placeVoxelCells,
  replaceVoxelColor,
  resizeVoxelVolume,
  selectionBounds,
  selectionFillCells,
  smoothVoxelCells,
  sphereBoundsCells,
  sphereShapeCells,
  stackVoxelClipboard,
  transformVoxelClipboard,
  trimVoxelVolume,
  VOXEL_MASK_AIR,
  voxelBlockMaskAllows,
  voxelMaskIsActive,
  voxelVolumeDigest,
  voxelVolumeEditInfo,
  voxelVolumeToken,
  wandSelectionCells,
} from '../engine/src/voxel-edit.js';
import {
  normalizeVoxelShape,
  shapeBoxes,
  shapeFaces,
  shapeHeight,
  voxelShapeCode,
} from '../engine/src/voxel-shapes.js';
import {
  migrateSceneDocument,
  normalizeVoxelVolume,
  normalizeVoxelAutoGrow,
  normalizeVoxelBoundaryMode,
  normalizeVoxelBoundaryWallsFirst,
  normalizeVoxelBoundsAnchors,
  normalizeVoxelInfiniteWalls,
  normalizeVoxelMinDimensions,
  objectToDocument,
  VOXEL_BOUNDARY_MODES,
} from '../engine/src/scene-schema.js';
import { createPhysicsWorld } from '../engine/src/collision.js';
import { decodePNG } from '../engine/src/png-decode.js';
import { startWorkspaceServer, launchWebGLBrowser } from './gpu-harness.mjs';
import { strokeCellsPerSecond } from '../app/editor/voxel-studio.js';

const OUT = 'out/voxel-edit-check';
mkdirSync(OUT, { recursive: true });
const failures = [];
const errors = [];
const metrics = {};
let checkCount = 0;
const check = (condition, message) => {
  checkCount += 1;
  if (!condition) failures.push(message);
};
const near = (a, b, epsilon = 1e-4) => Math.abs(Number(a) - Number(b)) <= epsilon;
const nearVec = (a, b, epsilon = 1e-4) => a.length === b.length && a.every((value, i) => near(value, b[i], epsilon));

// --- Pure engine: shapes, meshing, raycast and collision --------------------

check(normalizeVoxelShape(undefined) === 'cube', 'missing shape normalizes to cube');
check(normalizeVoxelShape('slab_bottom') === 'slab', 'slab alias normalizes');
check(normalizeVoxelShape('slope:e:3') === 'slope:+x:3', 'slope friendly direction alias normalizes');
check(normalizeVoxelShape('slope:+y:2') === 'cube', 'unsupported slope axis falls back to cube');
check(near(shapeHeight('slab'), 0.5) && near(shapeHeight('slab_top'), 0.5), 'slabs are half height');
check(VOXEL_BOUNDARY_MODES.join(',') === 'inside,outside,none', 'voxel boundary modes are inside/outside/none');
check(normalizeVoxelBoundaryMode(undefined) === 'inside'
  && normalizeVoxelBoundaryMode('outside') === 'outside'
  && normalizeVoxelBoundaryMode('none') === 'none'
  && normalizeVoxelBoundaryMode(' OPPOSITE ') === 'inside',
'voxel boundary mode normalizes with inside default');
const boundaryDoc = objectToDocument({
  id: 'v1', name: 'Voxel', kind: 'voxel', matrix: M4.identity(),
  voxel: { dimensions: [2, 2, 2], palette: ['#ff0000'], cellSize: 1, cells: [] },
  boundaryMode: 'outside',
  boundaryWallsFirst: true,
});
check(boundaryDoc.boundaryMode === 'outside' && boundaryDoc.boundaryWallsFirst === true,
  'objectToDocument persists voxel boundaryMode and Walls first toggle');
const defaultBoundaryDoc = objectToDocument({
  id: 'v2', name: 'Voxel', kind: 'voxel', matrix: M4.identity(),
  voxel: { dimensions: [2, 2, 2], palette: ['#ff0000'], cellSize: 1, cells: [] },
});
check(defaultBoundaryDoc.boundaryMode === 'inside' && defaultBoundaryDoc.boundaryWallsFirst === false,
  'objectToDocument writes default inside boundaryMode and Walls first off');
check(normalizeVoxelBoundaryWallsFirst(undefined) === false && normalizeVoxelBoundaryWallsFirst(true) === true
  && normalizeVoxelBoundaryWallsFirst('true') === false, 'Walls first toggle normalizes to strict boolean');

check(near(shapeHeight('slope:+x:1'), 0.25) && near(shapeHeight('slope:+x:4'), 1), 'slope heights span quarters to full');

const unit = (cell, dimensions = [1, 1, 1], palette = ['#ff0000', '#00ff00']) => ({
  dimensions,
  palette,
  cellSize: 1,
  cells: [cell],
});
const cubeVolume = unit({ x: 0, y: 0, z: 0, c: 0 }, [1, 1, 1]);
const cubeMesh = voxelMesh(cubeVolume);
check(cubeMesh.faces === 6 && cubeMesh.triangleCount === 12 && cubeMesh.vertexCount === 36,
  `cube mesh counts ${cubeMesh.faces}/${cubeMesh.triangleCount}/${cubeMesh.vertexCount}`);
check(cubeMesh.uvs?.length === cubeMesh.vertexCount * 2
  && cubeMesh.edgeMasks?.length === cubeMesh.vertexCount
  && nearVec(cubeMesh.halfExtent, [0.5, 0.5, 0.5])
  && cubeMesh.edgeMasks.every((mask) => (mask & 64) && (mask & 2048)),
'voxel mesh carries barycentric UVs, outline masks and half-extent metadata for cube faces');
const solid4Cells = [];
for (let z = 0; z < 4; z++) for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) solid4Cells.push({ x, y, z, c: 0 });
const solid4 = { dimensions: [4, 4, 4], palette: ['#4a96eb'], cellSize: 1, cells: solid4Cells };
const solid4Mesh = voxelMesh(solid4);
let solid4FaceCells = 0;
let solid4BoundarySides = 0;
for (let v = 0; v < solid4Mesh.vertexCount; v += 6) {
  const mask = solid4Mesh.edgeMasks[v];
  if ((mask & 64) && (mask & 2048)) solid4FaceCells += 1;
  for (const bit of [128, 256, 512, 1024]) if (mask & bit) solid4BoundarySides += 1;
}
check(solid4Mesh.faces === 96 && solid4FaceCells === 96 && solid4BoundarySides === 96,
  `a 4x4x4 cube marks only its 96 outer plane-edge face sides, not interior cell edges (${solid4FaceCells}/${solid4BoundarySides})`);
const solid4Packed = voxelMeshPacked(solid4);
let outlineLayoutMatches = true;
for (let v = 0; v < solid4Mesh.vertexCount; v++) {
  const base = v * 16;
  if (solid4Packed.data[base + 11] !== solid4Mesh.edgeMasks[v]) outlineLayoutMatches = false;
  if (!near(solid4Packed.data[base + 6], solid4Mesh.uvs[v * 2], 1e-6)
    || !near(solid4Packed.data[base + 7], solid4Mesh.uvs[v * 2 + 1], 1e-6)) outlineLayoutMatches = false;
  if (!near(solid4Packed.data[base + 12], solid4Mesh.barys[v * 2], 1e-6)
    || !near(solid4Packed.data[base + 13], solid4Mesh.barys[v * 2 + 1], 1e-6)) outlineLayoutMatches = false;
  if (solid4Packed.data[base + 14] !== solid4Mesh.tileIndices[v]
    || solid4Packed.data[base + 15] !== solid4Mesh.flags[v]) outlineLayoutMatches = false;
}
check(outlineLayoutMatches, 'packed voxel mesh stores texture UV, outline mask, barycentric UV, tile index and flags');

const slabVolume = unit({ x: 0, y: 0, z: 0, c: 0, s: 'slab' });
const slabMesh = voxelMesh(slabVolume);
check(slabMesh.faces === 6 && slabMesh.triangleCount === 12, `slab mesh counts ${slabMesh.faces}/${slabMesh.triangleCount}`);
check(voxelCellShapeBoxes(slabVolume.cells[0]).length === 1
  && near(voxelCellShapeBoxes(slabVolume.cells[0])[0][4], 0.5), 'slab collision box is half height');

const slopeVolume = unit({ x: 0, y: 0, z: 0, c: 1, s: 'slope:+x:2' });
const slopeMesh = voxelMesh(slopeVolume);
check(slopeMesh.faces === 5 && slopeMesh.triangleCount === 8 && slopeMesh.vertexCount === 24,
  `slope mesh counts ${slopeMesh.faces}/${slopeMesh.triangleCount}/${slopeMesh.vertexCount}`);
check(slopeMesh.edgeMasks.every((mask) => (mask & 1) && (mask & 8) && !(mask & 64) && !(mask & 2048)),
  'partial block shapes outline their triangle perimeters without cube grid flags');
check(shapeBoxes('slope:+x:2').length === 4, 'slope collision uses four stair strips');
const slopeFaces = shapeFaces('slope:+x:2');
const sloped = slopeFaces.find((face) => face.name === 'slope');
check(sloped && sloped.normal[1] > 0.5 && sloped.normal[0] < -0.4, 'slope top face normal tilts away from rise');
const slopeZ = shapeFaces('slope:+z:4');
check(slopeZ.some((face) => face.vertices.some((vertex) => vertex[2] === 1 && vertex[1] === 1)),
  'rotated slope reaches full height at +Z');

// Cube + partial neighbour: cube face stays, slab boundary face is culled.
const mixed = { dimensions: [2, 1, 1], palette: ['#ff0000'], cellSize: 1, cells: [
  { x: 0, y: 0, z: 0, c: 0 },
  { x: 1, y: 0, z: 0, c: 0, s: 'slab' },
] };
const mixedMesh = voxelMesh(mixed);
check(mixedMesh.faces === 11, `mixed cube/slab culling (${mixedMesh.faces})`);

// Raycasts land on the actual shape surface, not a full cell box.
const slabTop = voxelRaycast(slabVolume, [0, 10, 0], [0, -1, 0]);
check(slabTop?.hit && slabTop.shape === 'slab' && near(slabTop.distance, 10) && nearVec(slabTop.normal, [0, 1, 0]),
  `slab ray hits half-height top (${JSON.stringify(slabTop)})`);
const slabAir = voxelRaycast(slabVolume, [0, 0.25, 10], [0, 0, -1]);
check(slabAir === null, 'ray through empty upper half of a slab cell misses');
const slopeRay = voxelRaycast(slopeVolume, [0.25, 10, 0], [0, -1, 0]);
check(slopeRay?.hit && slopeRay.shape === 'slope:+x:2'
  && near(slopeRay.point[1], -0.125, 1e-3) && slopeRay.normal[1] > 0.8,
`slope ray hits the wedge surface (${JSON.stringify(slopeRay)})`);

// Slab collider stops an actor at half height, not the full cell top.
const slabWorld = createPhysicsWorld({
  gravity: [0, -100, 0],
  groundY: null,
  colliders: [{
    id: 'c1', shape: 'voxel-grid', position: [0, 0, 0], size: [100, 100, 100],
    voxelObjectId: 'v1', static: true, layer: 1, mask: 0xffffffff,
  }],
  voxels: new Map([['v1', { ...slabVolume, dimensions: [1, 1, 1], cellSize: 100 }]]),
});
const slabEntity = {
  id: 'e1', controller: 'character', visible: true, x: 0, y: 100, z: 0,
  width: 10, height: 10, depth: 10, gravityScale: 1, speed: 0,
  velocity: { x: 0, y: 0, z: 0 },
};
const slabInput = { move: { x: 0, y: 0 }, jump: false };
for (let i = 0; i < 120; i++) slabWorld.step([slabEntity], slabInput, 1 / 60);
check(near(slabEntity.y, 5, 0.1), `actor lands on slab top at y=${slabEntity.y}`);

// --- Pure engine: grow compensation, edits, selections, transforms ----------
const baseVolume = {
  dimensions: [4, 4, 4],
  palette: ['#ff0000', '#00ff00', '#0000ff'],
  cellSize: 2,
  cells: [{ x: 1, y: 1, z: 1, c: 0 }],
};
const matrix = M4.multiply(M4.translate(10, 20, 30), M4.rotateY(35));
const oldCell = baseVolume.cells[0];
const oldCenter = [
  (oldCell.x + 0.5 - baseVolume.dimensions[0] / 2) * baseVolume.cellSize,
  (oldCell.y + 0.5 - baseVolume.dimensions[1] / 2) * baseVolume.cellSize,
  (oldCell.z + 0.5 - baseVolume.dimensions[2] / 2) * baseVolume.cellSize,
];
const worldBefore = M4.transformPoint(matrix, oldCenter[0], oldCenter[1], oldCenter[2]);
const grown = placeVoxelCells(baseVolume, [[-1, 2, 4]], { color: '#00ff00', shape: 'slope:+x:2' });
check(grown.changed && grown.volume.dimensions[0] === 5 && grown.volume.dimensions[2] === 5
  && Math.abs(grown.localOffset[0]) > 0.5 && Math.abs(grown.localOffset[2]) > 0.5,
`grow dimensions and compensation ${JSON.stringify({ dims: grown.volume.dimensions, off: grown.localOffset })}`);
const matrixAfterGrow = M4.multiply(matrix, M4.translate(...grown.localOffset));
const grownOldCell = grown.volume.cells.find((cell) => cell.c === 0);
const grownOldCenter = [
  (grownOldCell.x + 0.5 - grown.volume.dimensions[0] / 2) * grown.volume.cellSize,
  (grownOldCell.y + 0.5 - grown.volume.dimensions[1] / 2) * grown.volume.cellSize,
  (grownOldCell.z + 0.5 - grown.volume.dimensions[2] / 2) * grown.volume.cellSize,
];
const worldAfter = M4.transformPoint(matrixAfterGrow, grownOldCenter[0], grownOldCenter[1], grownOldCenter[2]);
check(nearVec(worldBefore, worldAfter, 1e-4), `auto-grow keeps existing voxel world position (${worldBefore} vs ${worldAfter})`);
const newCell = grown.volume.cells.find((cell) => cell.c === 1);
check(newCell?.s === 'slope:+x:2' && newCell.c === 1, 'placed slope keeps shape and palette index');
const trimmed = trimVoxelVolume(grown.volume);
check(trimmed.resized && trimmed.volume.dimensions.join('x') === '3x2x4'
  && nearVec(M4.transformPoint(M4.multiply(matrixAfterGrow, M4.translate(...trimmed.localOffset)),
    (trimmed.volume.cells.find((cell) => cell.c === 0).x + 0.5 - trimmed.volume.dimensions[0] / 2) * 2,
    (trimmed.volume.cells.find((cell) => cell.c === 0).y + 0.5 - trimmed.volume.dimensions[1] / 2) * 2,
    (trimmed.volume.cells.find((cell) => cell.c === 0).z + 0.5 - trimmed.volume.dimensions[2] / 2) * 2), worldBefore, 1e-3),
'Trim preserves world position and removes empty border');

// Paint preserves shape; shape change preserves colour; digest catches same-count edits.
const paintColor = paintVoxelCells(slabVolume, [{ x: 0, y: 0, z: 0 }], { color: '#00ff00' });
check(paintColor.volume.cells[0].s === 'slab' && paintColor.volume.cells[0].c === 1, 'paint keeps block shape');
const reshape = paintVoxelCells(paintColor.volume, [{ x: 0, y: 0, z: 0 }], { shape: 'cube' });
check(reshape.volume.cells[0].c === 1 && !reshape.volume.cells[0].s, 'shape change keeps colour');
check(voxelVolumeDigest(paintColor.volume) !== voxelVolumeDigest(slabVolume), 'digest changes on recolour');
check(voxelVolumeDigest(reshape.volume) !== voxelVolumeDigest(paintColor.volume), 'digest changes on same-count shape edit');
const facePainted = paintVoxelCells(cubeVolume, [{ x: 0, y: 0, z: 0 }], { face: 'top', faceColor: '#123456' });
check(facePainted.volume.faces?.['0,0,0']?.top === '#123456', 'face paint stores a per-cell face override');
const erased = eraseVoxelCells(cubeVolume, [{ x: 0, y: 0, z: 0 }]);
check(erased.changed && erased.volume.cells.length === 0, 'erase removes the cell');

// Block masks: include ("Only replace") and exclude ("Do not replace")
// predicates over the block currently at each target, with Air as a real value.
const maskBaseVolume = {
  dimensions: [4, 1, 1],
  palette: ['#ff0000', '#00ff00', '#0000ff'],
  cellSize: 1,
  cells: [
    { x: 0, y: 0, z: 0, c: 0 },
    { x: 1, y: 0, z: 0, c: 1 },
    { x: 2, y: 0, z: 0, c: 0 },
  ],
};
const maskCellsString = (result) => result.volume.cells
  .map((cell) => `${cell.x}:${cell.c}${cell.s ? `:${cell.s}` : ''}`)
  .join('|');
const normalizedMask = normalizeVoxelBlockMask({
  mode: 'only',
  blocks: ['AIR', 'minecraft:air', '#FF0000', '#ff0000', 'minecraft:stone'],
});
check(normalizedMask.mode === 'only' && normalizedMask.blocks.join('|') === 'air|#ff0000|minecraft:stone'
  && normalizeVoxelMaskBlock('Air') === VOXEL_MASK_AIR
  && normalizeVoxelMaskBlock('#ABC') === '#aabbcc',
'block mask normalizes Air (including minecraft:air), colours and duplicates');
check(normalizeVoxelBlockMask({ mode: 'except', blocks: [] }).mode === 'except'
  && !voxelMaskIsActive({ mode: 'except', blocks: [] })
  && voxelBlockMaskAllows({ mode: 'only', blocks: ['air'] }, null)
  && !voxelBlockMaskAllows({ mode: 'only', blocks: ['air'] }, '#00ff00')
  && voxelBlockMaskAllows({ mode: 'except', blocks: ['air'] }, '#00ff00'),
'empty mask modes stay selectable and act as no-ops; only-air accepts holes and do-not-replace air rejects holes');
const placeAirMask = placeVoxelCells(maskBaseVolume, [[0, 0, 0], [1, 0, 0], [3, 0, 0]], {
  color: '#0000ff',
  mask: { mode: 'only', blocks: ['air'] },
});
check(placeAirMask.added.length === 1 && placeAirMask.added[0].join(',') === '3,0,0'
  && maskCellsString(placeAirMask) === '0:0|1:1|2:0|3:2',
'place with only-air mask fills empty cells and never overwrites existing blocks');
const placeRedMask = placeVoxelCells(maskBaseVolume, [[0, 0, 0], [1, 0, 0], [3, 0, 0]], {
  color: '#0000ff',
  mask: { mode: 'only', blocks: ['#ff0000'] },
});
check(placeRedMask.added.length === 0 && maskCellsString(placeRedMask) === '0:2|1:1|2:0',
'place with only-red mask overwrites red cells and skips protected and empty cells');
const eraseRedMask = eraseVoxelCells(maskBaseVolume, [[0, 0, 0], [1, 0, 0], [2, 0, 0]], {
  mask: { mode: 'only', blocks: ['#ff0000'] },
});
check(eraseRedMask.changed && maskCellsString(eraseRedMask) === '1:1',
'erase with only-red mask removes red cells and leaves other blocks');
const eraseExceptRedMask = eraseVoxelCells(maskBaseVolume, [[0, 0, 0], [1, 0, 0], [2, 0, 0]], {
  mask: { mode: 'except', blocks: ['#ff0000'] },
});
check(eraseExceptRedMask.changed && maskCellsString(eraseExceptRedMask) === '0:0|2:0',
'erase with do-not-replace red mask protects red blocks');
const eraseAirMask = eraseVoxelCells(maskBaseVolume, [[0, 0, 0], [3, 0, 0]], {
  mask: { mode: 'only', blocks: ['air'] },
});
check(!eraseAirMask.changed, 'erase with only-air mask has nothing to remove');
const paintExceptRedMask = paintVoxelCells(maskBaseVolume, [[0, 0, 0], [1, 0, 0]], {
  color: '#0000ff',
  mask: { mode: 'except', blocks: ['#ff0000'] },
});
check(paintExceptRedMask.changed && maskCellsString(paintExceptRedMask) === '0:0|1:2|2:0',
'paint with do-not-replace red mask recolours green and leaves red');
const reshapeGreenMask = paintVoxelCells(maskBaseVolume, [[0, 0, 0], [1, 0, 0]], {
  shape: 'slab',
  mask: { mode: 'only', blocks: ['#00ff00'] },
});
check(reshapeGreenMask.changed && maskCellsString(reshapeGreenMask) === '0:0|1:1:slab|2:0',
'apply-block mask reshapes only the selected block');
const faceMaskedOut = paintVoxelCells(maskBaseVolume, [{ x: 0, y: 0, z: 0 }], {
  face: 'top',
  faceColor: '#123456',
  mask: { mode: 'except', blocks: ['#ff0000'] },
});
check(!faceMaskedOut.changed, 'face paint respects the block mask');
const replaceMasked = replaceVoxelColor(maskBaseVolume, [[0, 0, 0], [1, 0, 0]], '#0000ff', {
  mask: { mode: 'only', blocks: ['#ff0000'] },
});
check(replaceMasked.changed && maskCellsString(replaceMasked) === '0:2|1:1|2:0',
'replace colour respects only-replace mask');
const filteredMaskCells = filterVoxelCellsByMask(maskBaseVolume, [[0, 0, 0], [1, 0, 0], [3, 0, 0]], {
  mode: 'only',
  blocks: ['air', '#00ff00'],
});
check(filteredMaskCells.length === 2 && filteredMaskCells[0].join(',') === '1,0,0'
  && filteredMaskCells[1].join(',') === '3,0,0',
'filterVoxelCellsByMask keeps air and matching occupied targets in order');
const maskClipboard = {
  size: [2, 1, 1],
  cells: [
    { dx: 0, dy: 0, dz: 0, color: '#0000ff' },
    { dx: 1, dy: 0, dz: 0, color: '#0000ff' },
  ],
};
const pasteAirMask = pasteVoxelClipboard(maskBaseVolume, maskClipboard, [2, 0, 0], {
  replace: true,
  mask: { mode: 'only', blocks: ['air'] },
});
check(pasteAirMask.changed && maskCellsString(pasteAirMask) === '0:0|1:1|2:0|3:2',
'paste with only-air mask writes holes and protects occupied cells');
const stackBaseVolume = {
  dimensions: [4, 1, 1],
  palette: ['#ff0000', '#00ff00'],
  cellSize: 1,
  cells: [{ x: 1, y: 0, z: 0, c: 0 }],
};
const stackClipboard = { size: [1, 1, 1], cells: [{ dx: 0, dy: 0, dz: 0, color: '#00ff00' }] };
const stackedAirMask = stackVoxelClipboard(stackBaseVolume, stackClipboard, {
  axis: 'x',
  count: 3,
  offset: [1, 0, 0],
  mask: { mode: 'only', blocks: ['air'] },
});
check(stackedAirMask.changed && maskCellsString(stackedAirMask) === '1:0|2:1|3:1',
'stack with only-air mask fills empty columns and preserves protected cells');

// Brushes, shapes, line, wand, clipboard transforms and stack.
check(brushCells([0, 0, 0], { shape: 'single', radius: 3 }).length === 1, 'single brush ignores radius');
check(brushCells([0, 0, 0], { shape: 'cube', radius: 1 }).length === 27, 'cube brush radius 1 = 27');
check(brushCells([0, 0, 0], { shape: 'sphere', radius: 1 }).length === 19, 'sphere brush radius 1 = 19');
check(brushCells([0, 0, 0], { shape: 'diamond', radius: 1 }).length === 7, 'diamond brush radius 1 = 7');
check(brushCells([0, 0, 0], { shape: 'cylinder', radius: 1, axis: 'y' }).length === 27, 'cylinder brush radius 1 = 27');
check(near(strokeCellsPerSecond(100), 12, 1e-9)
  && near(strokeCellsPerSecond(5), 0.03, 1e-6)
  && near(strokeCellsPerSecond(25), 0.75, 1e-6)
  && near(strokeCellsPerSecond(50), 3, 1e-6)
  && near(strokeCellsPerSecond(200), 48, 1e-6)
  && near(strokeCellsPerSecond(1000), 1200, 1e-6)
  && strokeCellsPerSecond(5) < strokeCellsPerSecond(25)
  && strokeCellsPerSecond(25) < strokeCellsPerSecond(100),
'quadratic Automatic speed keeps 100% at 12/s, makes 5% ~0.03/s (one stamp per 33 s) and caps high rates at 1200/s');
// Smooth brush: WorldEdit-style heightmap blur. A cliff becomes a ramp, a flat
// plane is a no-op, top block colours stay with their columns, and columns
// outside the brush radius are untouched.
const smoothHeights = (cells) => {
  const tops = new Map();
  for (const cell of cells) {
    const key = `${cell.x},${cell.z}`;
    const current = tops.get(key);
    if (!current || cell.y > current.y) tops.set(key, { y: cell.y, c: cell.c });
  }
  return tops;
};
const smoothCliffCells = [];
for (let z = 0; z < 9; z++) for (let x = 0; x < 9; x++) {
  const h = x < 4 ? 2 : 5;
  for (let y = 0; y < h; y++) smoothCliffCells.push({ x, y, z, c: y === h - 1 && x >= 4 ? 1 : 0 });
}
const smoothCliff = {
  dimensions: [9, 8, 9],
  palette: ['#ff9f43', '#38bdf8'],
  cellSize: 1,
  cells: smoothCliffCells,
};
const smoothedCliff = smoothVoxelCells(smoothCliff, [4, 4, 4], { radius: 3, iterations: 4 });
const smoothBeforeTops = smoothHeights(smoothCliff.cells);
const smoothAfterTops = smoothHeights(smoothedCliff.volume.cells);
const smoothAfterHeights = new Set([...smoothAfterTops.values()].map((entry) => entry.y + 1));
check(smoothedCliff.changed && voxelVolumeDigest(smoothedCliff.volume) !== voxelVolumeDigest(smoothCliff)
  && smoothBeforeTops.get('8,8').y + 1 === smoothAfterTops.get('8,8').y + 1
  && smoothBeforeTops.get('0,0').y + 1 === smoothAfterTops.get('0,0').y + 1,
'smooth brush changes a cliff inside radius and leaves flat columns outside untouched');
check(smoothAfterHeights.has(2) && smoothAfterHeights.has(3) && smoothAfterHeights.has(4)
  && smoothAfterHeights.has(5)
  && smoothAfterTops.get('3,4').c === 0 && smoothAfterTops.get('5,4').c === 1,
  `smooth brush turns the step into an intermediate ramp while preserving each column's top colour (${[...smoothAfterHeights].sort().join(',')})`);
const flatSmoothVolume = {
  dimensions: [5, 4, 5],
  palette: ['#ffffff'],
  cellSize: 1,
  cells: Array.from({ length: 50 }, (_, index) => ({
    x: index % 5,
    y: Math.floor((index % 10) / 5),
    z: Math.floor(index / 10),
    c: 0,
  })),
};
const flatSmooth = smoothVoxelCells(flatSmoothVolume, [2, 1, 2], { radius: 2, iterations: 4 });
const smoothAgain = smoothVoxelCells(smoothCliff, [4, 4, 4], { radius: 3, iterations: 4 });
check(!flatSmooth.changed && flatSmooth.volume === flatSmoothVolume
  && voxelVolumeDigest(smoothAgain.volume) === voxelVolumeDigest(smoothedCliff.volume)
  && smoothedCliff.volume.dimensions.join('x') === '9x8x9',
'smooth brush is a deterministic no-op on flat terrain and never resizes the volume');
const smoothAirOnly = smoothVoxelCells(smoothCliff, [4, 4, 4], {
  radius: 3,
  iterations: 4,
  mask: { mode: 'only', blocks: ['air'] },
});
const smoothAirOnlyKeys = new Set(smoothAirOnly.volume.cells.map((cell) => `${cell.x},${cell.y},${cell.z}`));
const smoothAirOnlyTops = smoothHeights(smoothAirOnly.volume.cells);
check(smoothAirOnly.changed && smoothAirOnly.volume.cells.length > smoothCliff.cells.length
  && smoothCliff.cells.every((cell) => smoothAirOnlyKeys.has(`${cell.x},${cell.y},${cell.z}`))
  && [...smoothAirOnlyTops].every(([key, top]) => top.y >= smoothBeforeTops.get(key).y),
'smooth with only-air mask fills valleys without lowering protected blocks');
const smoothProtectAir = smoothVoxelCells(smoothCliff, [4, 4, 4], {
  radius: 3,
  iterations: 4,
  mask: { mode: 'except', blocks: ['air'] },
});
const smoothProtectAirTops = smoothHeights(smoothProtectAir.volume.cells);
check(smoothProtectAir.changed && smoothProtectAir.volume.cells.length < smoothCliff.cells.length
  && [...smoothProtectAirTops].every(([key, top]) => top.y <= smoothBeforeTops.get(key).y),
'smooth with do-not-replace air mask lowers peaks without filling holes');
check(boxShapeCells([0, 0, 0], [1, 1, 1], 'fill').length === 8
  && boxShapeCells([0, 0, 0], [1, 1, 1], 'hollow').length === 8
  && boxShapeCells([0, 0, 0], [2, 2, 2], 'walls').length === 24, 'box shape modes');
check(sphereShapeCells([0, 0, 0], 1).length === 19, 'sphere shape radius 1');
check(cylinderShapeCells([0, 0, 0], 1, 3, 'y').length === 27, 'cylinder shape radius 1 height 3');
const sphere3 = sphereBoundsCells([0, 0, 0], [2, 2, 2]);
const sphere1 = sphereBoundsCells([4, 4, 4], [4, 4, 4]);
check(sphere3.length === 19 && sphere1.length === 1
  && sphere3.every((cell) => cell.x >= 0 && cell.x <= 2 && cell.y >= 0 && cell.y <= 2 && cell.z >= 0 && cell.z <= 2),
'sphere bounds fill a 3³ cube as 19 cells and a single cell as 1');
const cylinder3 = cylinderBoundsCells([0, 0, 0], [2, 2, 2], 'y');
const cylinderFlat = cylinderBoundsCells([0, 0, 0], [4, 0, 0], 'x');
const cylinderLong = cylinderBoundsCells([0, 0, 0], [4, 2, 4], 'x');
check(cylinder3.length === 27 && cylinderFlat.length === 5
  && cylinderLong.length === 55
  && cylinderLong.every((cell) => cell.x >= 0 && cell.x <= 4 && cell.y >= 0 && cell.y <= 2 && cell.z >= 0 && cell.z <= 4),
'cylinder bounds follow their axis and cross-section ellipse');
const line = lineCells([0, 0, 0], [4, 0, 0]);
check(line.length === 5 && line[0].x === 0 && line[4].x === 4, 'line shape cells');

// Bounds clipping, manual resizing (world-compensated) and minimum sizes.
const clipped = clipVoxelCellsToBounds([[-1, 0, 0], [0, 0, 0], [3, 3, 3], [4, 3, 3]], [4, 4, 4]);
check(clipped.length === 2 && clipped[0].x === 0 && clipped[1].x === 3,
  'clipVoxelCellsToBounds keeps only cells inside the grid');
const resizeSource = {
  dimensions: [8, 8, 8],
  palette: ['#ffffff'],
  cellSize: 1,
  cells: [{ x: 2, y: 2, z: 2, c: 0 }, { x: 3, y: 2, z: 2, c: 0 }],
};
const resizeResult = resizeVoxelVolume(resizeSource, [4, 4, 4], { minDimensions: [2, 2, 2] });
const oldWorld = resizeSource.cells.map((cell) => [cell.x - 4 + 0.5, cell.y - 4 + 0.5, cell.z - 4 + 0.5]);
const newWorld = resizeResult.volume.cells.map((cell) => [
  cell.x - 2 + 0.5 + resizeResult.localOffset[0],
  cell.y - 2 + 0.5 + resizeResult.localOffset[1],
  cell.z - 2 + 0.5 + resizeResult.localOffset[2],
]);
check(resizeResult.volume.dimensions.join('x') === '4x4x4'
  && resizeResult.volume.cells.length === 2
  && newWorld.every((point, index) => point.every((value, axis) => near(value, oldWorld[index][axis]))),
'manual bounds resize keeps existing voxel world positions');
check(resizeVoxelVolume({ dimensions: [8, 8, 8], palette: ['#fff'], cellSize: 1, cells: [] }, [2, 2, 2], {
  minDimensions: [3, 4, 5],
}).volume.dimensions.join('x') === '3x4x5',
'manual bounds resize clamps to the minimum size');
const edgeCells = {
  dimensions: [8, 1, 1],
  palette: ['#fff'],
  cellSize: 1,
  cells: [0, 7].map((x) => ({ x, y: 0, z: 0, c: 0 })),
};
let resizeRejected = false;
try { resizeVoxelVolume(edgeCells, [4, 1, 1]); } catch { resizeRejected = true; }
check(resizeRejected, 'manual bounds resize refuses to cut off existing cells');
const minTrim = trimVoxelVolume({
  dimensions: [8, 8, 8],
  palette: ['#fff'],
  cellSize: 1,
  cells: [{ x: 3, y: 3, z: 3, c: 0 }],
}, { minDimensions: [4, 4, 4] });
check(minTrim.resized && minTrim.volume.dimensions.join('x') === '4x4x4',
  'Trim respects the minimum bounds size');
check(normalizeVoxelAutoGrow(undefined) === true && normalizeVoxelAutoGrow(false) === false
  && normalizeVoxelMinDimensions([3, 0, '7']).join(',') === '3,1,7'
  && normalizeVoxelMinDimensions(undefined).join(',') === '1,1,1'
  && normalizeVoxelBoundsAnchors({ x: 'min', y: 'MAX', z: 'bogus' }).join(',') === 'min,max,center'
  && normalizeVoxelBoundsAnchors(undefined).join(',') === 'center,center,center'
  && normalizeVoxelInfiniteWalls(undefined) === true && normalizeVoxelInfiniteWalls(false) === false,
'bounds schema normalizers default auto-grow on, minimum size to 1, anchors to center and infinite walls on');

// Per-side anchors: keep the chosen plane fixed in world space while the
// opposite side grows or shrinks.
const anchoredSource = {
  dimensions: [8, 8, 8],
  palette: ['#ffffff'],
  cellSize: 1,
  cells: [{ x: 2, y: 2, z: 2, c: 0 }],
};
const anchorMin = resizeVoxelVolume(anchoredSource, [12, 8, 8], { anchors: ['min', 'center', 'center'] });
const anchorMinWorld = [anchorMin.volume.cells[0].x - 6 + 0.5 + anchorMin.localOffset[0]];
const anchorMinOldWorld = [anchoredSource.cells[0].x - 4 + 0.5];
check(anchorMin.shift[0] === 0 && near(anchorMin.localOffset[0], 2)
  && near(anchorMinWorld[0], anchorMinOldWorld[0]),
'min anchor keeps the -X side and voxel world position fixed while +X grows');
const anchorMax = resizeVoxelVolume(anchoredSource, [12, 8, 8], { anchors: ['max', 'center', 'center'] });
const anchorMaxWorld = [anchorMax.volume.cells[0].x - 6 + 0.5 + anchorMax.localOffset[0]];
check(anchorMax.shift[0] === 4 && near(anchorMax.localOffset[0], -2)
  && near(anchorMaxWorld[0], anchorMinOldWorld[0]),
'max anchor keeps the +X side and voxel world position fixed while -X grows');
let minAnchorRejected = false;
try {
  resizeVoxelVolume({
    dimensions: [8, 1, 1], palette: ['#fff'], cellSize: 1, cells: [{ x: 7, y: 0, z: 0, c: 0 }],
  }, [4, 1, 1], { anchors: ['min', 'center', 'center'] });
} catch { minAnchorRejected = true; }
const maxAnchorShrink = resizeVoxelVolume({
  dimensions: [8, 1, 1], palette: ['#fff'], cellSize: 1, cells: [{ x: 7, y: 0, z: 0, c: 0 }],
}, [4, 1, 1], { anchors: ['max', 'center', 'center'] });
check(minAnchorRejected && maxAnchorShrink.volume.cells[0].x === 3,
  'anchored resize refuses a fixed side whose content overflows and allows the other side');
const emptyAnchorMin = resizeVoxelVolume({
  dimensions: [8, 8, 8], palette: ['#fff'], cellSize: 1, cells: [],
}, [10, 8, 8], { anchors: ['min', 'center', 'center'] });
const emptyAnchorMax = resizeVoxelVolume({
  dimensions: [8, 8, 8], palette: ['#fff'], cellSize: 1, cells: [],
}, [10, 8, 8], { anchors: ['max', 'center', 'center'] });
check(near(emptyAnchorMin.localOffset[0], 1) && near(emptyAnchorMax.localOffset[0], -1),
  'empty volume resize keeps the chosen fixed side in world space too');

// The 4096-cell edit bound replaces the old 512 cap that cut off long
// infinite-wall strokes; sparse placement past 512 stays cheap and meshable.
const wideSparse = placeVoxelCells({
  dimensions: [8, 8, 8], palette: ['#ffffff'], cellSize: 1, cells: [],
}, [[-600, 0, 0], [600, 0, 0]], { color: '#ffffff' });
check(wideSparse.volume.dimensions[0] === 1201 && wideSparse.volume.cells.length === 2
  && voxelMeshPacked(wideSparse.volume).voxels === 2
  && normalizeVoxelMinDimensions([99999, 1, 1])[0] === 4096,
  `voxel edit bounds allow sparse growth past 512 up to 4096 (${wideSparse.volume.dimensions.join('x')})`);
let farSparseRejected = false;
try {
  placeVoxelCells({
    dimensions: [8, 8, 8], palette: ['#ffffff'], cellSize: 1, cells: [],
  }, [[-3000, 0, 0], [3000, 0, 0]], { color: '#ffffff' });
} catch { farSparseRejected = true; }
check(farSparseRejected && voxelChunkKey(64, 1, 0) !== voxelChunkKey(0, 0, 0)
  && voxelChunkKey(127, 127, 127) !== voxelChunkKey(1, 0, 0),
  'chunk keys cannot collide at the wider edit bound and oversized growth is rejected');

// Selection fill helpers: solid, all six walls and named wall subsets.
const fillSolid = selectionFillCells([0, 0, 0], [2, 2, 2], { mode: 'solid' });
check(fillSolid.length === 27 && fillSolid.some((cell) => cell.x === 1 && cell.y === 1 && cell.z === 1),
  'solid selection fill covers the interior');
const fillShell = selectionFillCells([0, 0, 0], [2, 2, 2], { mode: 'walls' });
check(fillShell.length === 26 && !fillShell.some((cell) => cell.x === 1 && cell.y === 1 && cell.z === 1),
  'all-walls selection fill is the hollow shell');
const fillTop = selectionFillCells([0, 0, 0], [2, 2, 2], { mode: 'custom', walls: { '+y': true } });
check(fillTop.length === 9 && fillTop.every((cell) => cell.y === 2), 'custom wall fill selects only +Y');
const fillCorner = selectionFillCells([0, 0, 0], [2, 2, 2], { mode: 'custom', walls: { '+x': true, '-z': true } });
check(fillCorner.length === 15 && fillCorner.every((cell) => cell.x === 2 || cell.z === 0),
  'custom wall fill unions selected faces without duplicates');
check(selectionFillCells([0, 0, 0], [2, 2, 2], { mode: 'custom', walls: {} }).length === 0,
  'custom wall fill with no walls selected is empty');
check(selectionFillCells([0, 0, 0], [9, 9, 9], { mode: 'solid', maxCells: 100 }) === null,
  'selection fill budget returns null for oversized volumes');

// Mesh caches are per immutable volume; packed layout matches backend stride.
const cachedMeshA = voxelMesh(mixed);
const cachedMeshB = voxelMesh(mixed);
const cachedPacked = voxelMeshPacked(mixed);
const cachedStats = voxelMeshStats(mixed);
check(cachedMeshA === cachedMeshB, 'voxelMesh memoizes per volume object');
check(cachedPacked.data.length === cachedPacked.vertexCount * 16
  && cachedPacked.vertexCount === cachedMeshA.vertexCount
  && cachedStats.faces === cachedMeshA.faces && cachedStats.triangles === cachedMeshA.triangleCount,
'packed mesh layout and shared stats agree with attribute mesh');

const twoColour = {
  dimensions: [3, 1, 1],
  palette: ['#ff0000', '#00ff00'],
  cellSize: 1,
  cells: [
    { x: 0, y: 0, z: 0, c: 0 },
    { x: 1, y: 0, z: 0, c: 0 },
    { x: 2, y: 0, z: 0, c: 1 },
  ],
};
const wand = wandSelectionCells(twoColour, [0, 0, 0]);
check(wand.length === 2 && wand.every((cell) => cell.x <= 1), 'magic wand selects contiguous same colour');
const clip = copyVoxelSelection(twoColour, wand);
const rotatedClip = transformVoxelClipboard(clip, { rotateY: 90 });
check(rotatedClip.size.join('x') === '1x1x2', 'clipboard rotate swaps X/Z extents');
const slopeClip = copyVoxelSelection(slopeVolume, [{ x: 0, y: 0, z: 0 }]);
const turnedSlope = transformVoxelClipboard(slopeClip, { rotateY: 90 });
check(turnedSlope.cells[0].shape === 'slope:-z:2', `rotated slope direction ${turnedSlope.cells[0].shape}`);
const flippedSlope = transformVoxelClipboard(slopeClip, { flipX: true });
check(flippedSlope.cells[0].shape === 'slope:-x:2', `flipped slope direction ${flippedSlope.cells[0].shape}`);
const pasted = pasteVoxelClipboard(twoColour, rotatedClip, [0, 1, 0]);
check(pasted.changed && pasted.volume.cells.length === 5, 'clipboard paste adds cells and grows Y');
const stacked = stackVoxelClipboard(twoColour, clip, { axis: 'y', count: 2, offset: [0, 0, 0] });
check(stacked.changed && stacked.volume.cells.length === 5 && stacked.volume.dimensions[1] === 2, 'stack repeats clipboard and grows');
const replaced = replaceVoxelColor(twoColour, wand, '#00ff00');
check(replaced.volume.cells.filter((cell) => cell.c === 1).length === 3, 'replace colour updates selected cells');
const roundTrip = normalizeVoxelVolume({
  dimensions: [2, 2, 2],
  palette: ['#123456'],
  cellSize: 1,
  cells: [{ x: 0, y: 0, z: 0, c: 0, s: 'slope:-z:3' }, { x: 1, y: 0, z: 0, c: 0, s: 'cube' }],
});
check(roundTrip.cells[0].s === 'slope:-z:3' && !roundTrip.cells[1].s, 'scene schema round-trips slope shapes');
check(voxelShapeCode({ s: 'slab_top' }) === 'slab_top', 'shape code helper');
for (const dir of ['+x', '-x', '+z', '-z']) {
  for (const quarters of [1, 2, 3, 4]) {
    const code = `slope:${dir}:${quarters}`;
    const faces = shapeFaces(code);
    check(faces.length === 5 && faces.every((face) => Number.isFinite(face.normal[0]) && Number.isFinite(face.normal[1]) && Number.isFinite(face.normal[2])),
      `all slope directions/heights produce 5 faces (${code})`);
    check(shapeBoxes(code).length === 4 && near(shapeHeight(code), quarters / 4), `slope boxes/height (${code})`);
  }
}
const addedColour = addVoxelPaletteColor(baseVolume, '#abcdef');
check(addedColour.added && addedColour.index === 3 && addedColour.volume.palette[3] === '#abcdef', 'palette colour add');
check(addVoxelPaletteColor(addedColour.volume, '#ABCDEF').added === false, 'palette colour add deduplicates');
const migrated = migrateSceneDocument({
  format: 'setpiece.scene',
  version: 2,
  name: 'Shape migration',
  objects: [{
    id: 'v', name: 'Voxel', kind: 'voxel',
    matrix: M4.identity(),
    voxel: {
      dimensions: [2, 1, 1], palette: ['#ff9f43'], cellSize: 2,
      cells: [{ x: 0, y: 0, z: 0, c: 0, s: 'slope:+z:3' }, { x: 1, y: 0, z: 0, c: 0, s: 'slab_top' }],
    },
  }],
});
const migratedVoxel = migrated.objects[0].voxel;
check(migratedVoxel.cells[0].s === 'slab_top' || migratedVoxel.cells[1].s === 'slab_top',
  'scene migration keeps slab shapes');
check(migratedVoxel.cells.some((cell) => cell.s === 'slope:+z:3'), 'scene migration keeps slope shapes');

// Large all-cube volumes split into chunks; edits carry base-token metadata
// so the retained renderer can rebuild only touched chunks.
const chunkCells = [];
for (let x = 0; x < 48; x++) for (let y = 0; y < 5; y++) for (let z = 0; z < 5; z++) {
  chunkCells.push({ x, y, z, c: (x + y + z) % 2 });
}
chunkCells.sort((a, b) => (a.z - b.z) || (a.y - b.y) || (a.x - b.x));
const chunkVolume = {
  dimensions: [48, 8, 8],
  palette: ['#ff9f43', '#4dabf7'],
  cellSize: 1,
  cells: chunkCells,
};
const beforeSignatures = voxelChunkSignatures(chunkVolume, 32);
check(chunkCells.length === 1200 && beforeSignatures.eligible && beforeSignatures.chunks.size === 2,
  `chunk signatures split the 48-wide volume into two chunks (${beforeSignatures.chunks.size})`);
const chunkMeshA = voxelChunkMeshPacked(chunkVolume, [...beforeSignatures.chunks.values()].find((chunk) => chunk.cx === 0), 32);
check(chunkMeshA.vertexCount > 0 && chunkMeshA.data instanceof Float32Array
  && chunkMeshA.data.length === chunkMeshA.vertexCount * 16 && chunkMeshA.triangleCount === chunkMeshA.faces * 2,
`chunk packed mesh layout ${chunkMeshA.vertexCount}/${chunkMeshA.faces}`);
const placedChunk = placeVoxelCells(chunkVolume, [[10, 5, 2]], { color: 1 });
const placedInfo = voxelVolumeEditInfo(placedChunk.volume);
check(placedInfo && placedInfo.baseToken === voxelVolumeToken(chunkVolume) && !placedInfo.all && !placedInfo.mixed
  && placedInfo.cells.length === 1 && placedInfo.cells[0].join(',') === '10,5,2',
`place edit carries incremental chunk metadata (${JSON.stringify(placedInfo)})`);
const afterSignatures = voxelChunkSignatures(placedChunk.volume, 32);
const chunkKeyA = [...beforeSignatures.chunks.values()].find((chunk) => chunk.cx === 0).key;
const chunkKeyB = [...beforeSignatures.chunks.values()].find((chunk) => chunk.cx === 1).key;
check(afterSignatures.chunks.get(chunkKeyA).hash !== beforeSignatures.chunks.get(chunkKeyA).hash
  && afterSignatures.chunks.get(chunkKeyB).hash === beforeSignatures.chunks.get(chunkKeyB).hash,
'editing chunk 0 invalidates its hash and leaves chunk 1 reusable');
const erasedChunk = eraseVoxelCells(chunkVolume, [[10, 0, 0]]);
const erasedInfo = voxelVolumeEditInfo(erasedChunk.volume);
check(erasedInfo && !erasedInfo.all && erasedInfo.cells.length === 1 && erasedInfo.cells[0].join(',') === '10,0,0',
'erase edit carries its removed cell');
const paintedChunk = paintVoxelCells(chunkVolume, [[10, 1, 1]], { color: 1 });
const paintedInfo = voxelVolumeEditInfo(paintedChunk.volume);
check(paintedInfo && !paintedInfo.all && paintedInfo.cells.length === 1, 'paint edit carries its recoloured cell');
const grownChunk = placeVoxelCells(chunkVolume, [[50, 1, 1]], { color: 0 });
const grownInfo = voxelVolumeEditInfo(grownChunk.volume);
check(grownChunk.changed && grownInfo?.all === false && grownInfo.cells.length === 1
  && grownChunk.shift.every((value) => value === 0) && grownChunk.volume.dimensions[0] === 51,
'zero-shift auto-grow keeps cell coordinates and chunk metadata incremental');
const grownMinChunk = placeVoxelCells(chunkVolume, [[-1, 1, 1]], { color: 0 });
const grownMinInfo = voxelVolumeEditInfo(grownMinChunk.volume);
check(grownMinChunk.changed && grownMinChunk.shift[0] === 1 && grownMinInfo?.all === true,
'auto-grow on the min side reindexes cells and marks all chunks for rebuild');
const mixedChunk = placeVoxelCells(chunkVolume, [[10, 6, 2]], { color: 0, shape: 'slab' });
check(mixedChunk.changed && voxelVolumeEditInfo(mixedChunk.volume)?.mixed === true, 'partial shape marks chunk metadata mixed');
const trimmedChunk = trimVoxelVolume(placedChunk.volume);
check(trimmedChunk.resized && voxelVolumeEditInfo(trimmedChunk.volume)?.all === true, 'Trim marks all chunks for rebuild');

// Chunked greedy meshing keeps the same flat-plane outline rules as the full
// volume: split sub-rectangles never draw interior seams, including across
// chunk boundaries, and every split piece is present in the packed buffers.
const chunkFloorCells = [];
for (let z = 0; z < 40; z++) for (let x = 0; x < 40; x++) {
  if (x >= 14 && x < 24 && z >= 12 && z < 22) continue;
  chunkFloorCells.push({ x, y: 0, z, c: x < 20 ? 0 : 1 });
}
const chunkFloor = {
  dimensions: [40, 1, 40],
  palette: ['#ff9f43', '#f58a2e'],
  cellSize: 1,
  cells: chunkFloorCells,
};
const chunkFloorLayout = voxelChunkSignatures(chunkFloor, 32);
let chunkFloorTop = 0;
let chunkFloorBottom = 0;
let chunkFloorSide = 0;
let chunkFloorInterior = 0;
const cross3 = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const sub3 = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
for (const chunk of chunkFloorLayout.chunks.values()) {
  const packed = voxelChunkMeshPacked(chunkFloor, chunk, 32, { blockTable: null });
  for (let vi = 0; vi < packed.vertexCount; vi += 6) {
    const pts = [];
    for (let k = 0; k < 6; k++) {
      const base = (vi + k) * 16;
      pts.push([
        packed.data[base] + 20,
        packed.data[base + 1] + 0.5,
        packed.data[base + 2] + 20,
      ]);
    }
    const corners = [pts[0], pts[1], pts[2], pts[5]];
    const normal = [packed.data[vi * 16 + 3], packed.data[vi * 16 + 4], packed.data[vi * 16 + 5]];
    const t1 = cross3(sub3(corners[1], corners[0]), sub3(corners[2], corners[0]));
    const t2 = cross3(sub3(corners[2], corners[0]), sub3(corners[3], corners[0]));
    const area = (Math.hypot(...t1) + Math.hypot(...t2)) / 2;
    if (normal[1] > 0.9) chunkFloorTop += area;
    else if (normal[1] < -0.9) chunkFloorBottom += area;
    else chunkFloorSide += area;
    if (normal[1] < 0.9) continue;
    const maskA = packed.data[vi * 16 + 11];
    const maskB = packed.data[(vi + 3) * 16 + 11];
    const geometryEdges = [];
    if (maskA & 8) geometryEdges.push(1);
    if (maskA & 32) geometryEdges.push(0);
    if (maskB & 8) geometryEdges.push(2);
    if (maskB & 16) geometryEdges.push(3);
    for (const edge of geometryEdges) {
      const a = corners[edge];
      const b = corners[(edge + 1) % 4];
      const mx = (a[0] + b[0]) / 2;
      const mz = (a[2] + b[2]) / 2;
      const outer = Math.abs(mx) < 0.01 || Math.abs(mx - 40) < 0.01
        || Math.abs(mz) < 0.01 || Math.abs(mz - 40) < 0.01;
      const onHoleX = (Math.abs(mx - 14) < 0.01 || Math.abs(mx - 24) < 0.01)
        && mz >= 11.99 && mz <= 22.01;
      const onHoleZ = (Math.abs(mz - 12) < 0.01 || Math.abs(mz - 22) < 0.01)
        && mx >= 13.99 && mx <= 24.01;
      if (!outer && !onHoleX && !onHoleZ) chunkFloorInterior += 1;
    }
  }
}
check(chunkFloorLayout.eligible && chunkFloorLayout.chunks.size === 4
  && chunkFloorInterior === 0
  && Math.abs(chunkFloorTop - 1500) < 0.01
  && Math.abs(chunkFloorBottom - 1500) < 0.01
  && Math.abs(chunkFloorSide - 200) < 0.01,
`chunked greedy meshing splits rectangle seams and fills complete packed buffers (${JSON.stringify({ chunks: chunkFloorLayout.chunks.size, interior: chunkFloorInterior, top: chunkFloorTop, bottom: chunkFloorBottom, side: chunkFloorSide })})`);

// Greedy meshing keeps flat-plane semantics regardless of colours: a uniform
// 12x12x12 cube contributes four side edges per face; a checkerboard of the
// same shape still outlines only the 12 cube edges (12 segments x 2 faces).
const largeCube = (alternate) => {
  const cells = [];
  for (let z = 0; z < 12; z++) for (let y = 0; y < 12; y++) for (let x = 0; x < 12; x++) {
    cells.push({ x, y, z, c: alternate ? ((x + y + z) % 2) : 0 });
  }
  return { dimensions: [12, 12, 12], palette: ['#4a96eb', '#333333'], cellSize: 1, cells };
};
const edgeBitCount = (mesh) => {
  let bits = 0;
  for (let v = 0; v < mesh.vertexCount; v += 3) {
    const mask = mesh.edgeMasks[v];
    for (const bit of [8, 16, 32]) if (mask & bit) bits += 1;
  }
  return bits;
};
const uniformGreedy = voxelMesh(largeCube(false));
const checkerGreedy = voxelMesh(largeCube(true));
check(uniformGreedy.faces === 6 && edgeBitCount(uniformGreedy) === 24,
  `uniform greedy cube outlines six face perimeters (${uniformGreedy.faces}/${edgeBitCount(uniformGreedy)})`);
check(checkerGreedy.faces > 700 && edgeBitCount(checkerGreedy) === 288,
  `checkerboard greedy cube outlines only cube edges, not every colour border (${checkerGreedy.faces}/${edgeBitCount(checkerGreedy)})`);

// --- Browser: Edit tool entry, isolation, toolbox, undo/redo, exit ----------
const worldVolumeAabb = (object) => {
  const volume = object.voxel;
  const d = volume.dimensions;
  const cell = volume.cellSize || 1;
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) {
    const point = M4.transformPoint(object.matrix, sx * d[0] * cell / 2, sy * d[1] * cell / 2, sz * d[2] * cell / 2);
    for (let i = 0; i < 3; i++) {
      min[i] = Math.min(min[i], point[i]);
      max[i] = Math.max(max[i], point[i]);
    }
  }
  return { min, max };
};

const server = await startWorkspaceServer();
const browser = await launchWebGLBrowser();
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 800 });
  page.on('dialog', (dialog) => dialog.accept());
  page.on('pageerror', (error) => errors.push(String(error?.stack || error)));
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
  await page.evaluateOnNewDocument(() => {
    Object.defineProperty(navigator, 'webdriver', { get: () => false });
    window.__SETPIECE_HEADLESS__ = true;
  });
  await page.goto(`${server.url}/app/scene.html?demo=slice`, { waitUntil: 'load', timeout: 30_000 });
  await page.waitForFunction('window.__demoSceneReady === true || window.__demoSceneError', { timeout: 30_000 });
  await page.evaluate(async () => {
    const ed = window.__scene3d;
    ed.setRendererMode('webgl2');
    await new Promise((resolve) => setTimeout(resolve, 400));
    ed.setMouseMode('edit');
  });

  const projectPoint = async () => page.evaluate(() => {
    const ed = window.__scene3d;
    const rect = document.getElementById('view').getBoundingClientRect();
    const m = ed.measure();
    const p = ed.project(56, 12, 0);
    return {
      x: rect.left + p[0] * rect.width / m.render.width,
      y: rect.top + p[1] * rect.height / m.render.height,
    };
  });
  const initialView = await page.evaluate(() => JSON.parse(JSON.stringify(window.__scene3d.measure().view)));
  const entryPoint = await projectPoint();
  await page.mouse.move(entryPoint.x, entryPoint.y);
  await new Promise((resolve) => setTimeout(resolve, 120));
  await page.mouse.click(entryPoint.x, entryPoint.y);
  await new Promise((resolve) => setTimeout(resolve, 450));

  let studio = await page.evaluate(() => {
    const studioState = window.__scene3d.voxelStudioState();
    return ({
    state: studioState,
    bodyClass: document.body.classList.contains('voxel-studio-active'),
    rootHidden: document.getElementById('voxel-studio').hidden,
    tabs: [...document.querySelectorAll('[data-voxel-tool]')].map((button) => button.dataset.voxelTool),
    swatches: document.querySelectorAll('.voxel-swatch').length,
    brushPlacementOptions: [...document.querySelectorAll('#voxel-brush-placement option')].map((option) => option.value),
    brushShapeOptions: [...document.querySelectorAll('#voxel-brush-shape option')].map((option) => option.value),
    brushModeOptions: [...document.querySelectorAll('#voxel-brush-mode option')].map((option) => option.value),
    defaultBrush: studioState.brush,
    brushSpeed: (() => {
      const slider = document.getElementById('voxel-brush-speed');
      const input = document.getElementById('voxel-brush-speed-input');
      return slider && input ? {
        min: Number(slider.min), max: Number(slider.max), step: Number(slider.step),
        value: Number(slider.value), inputMin: Number(input.min), inputMax: Number(input.max),
      } : null;
    })(),
    hasSizeInputs: Boolean(document.getElementById('voxel-brush-size-input') && document.getElementById('voxel-paint-size-input')),
    hasBoundsSettings: Boolean(document.getElementById('voxel-bounds-settings') && document.getElementById('voxel-bounds-popover')),
    outlineOptions: [...document.querySelectorAll('#voxel-outline-mode option')].map((option) => option.value),
    outlineDefault: document.getElementById('voxel-outline-mode')?.value || null,
    outlineState: window.__scene3d.measure().voxelOutline,
    outlineSelect: Boolean(document.getElementById('voxel-outline-mode')),
    outlineInspector: Boolean(document.getElementById('voxel-outline-mode-inspector')),
    infiniteToggle: (() => {
      const button = document.getElementById('voxel-infinite-walls');
      return button ? { pressed: button.getAttribute('aria-pressed') } : null;
    })(),
    shapeOriginOptions: [...document.querySelectorAll('#voxel-shape-origin option')].map((option) => option.value),
    hasRemovedShapeSize: Boolean(document.querySelector('#voxel-shape-radius') || document.querySelector('#voxel-shape-height')),
    hasSculptPanel: Boolean(document.querySelector('[data-voxel-tool="sculpt"]') || document.querySelector('[data-voxel-panel="sculpt"]')),
    entries: window.__scene3d.measure().render?.entries || [],
    renderer: window.__scene3d.measure().renderer?.effective,
    retained: Boolean(window.__scene3d.measure().render?.retained),
    blockOptions: [...document.querySelectorAll('#voxel-block-kind option')].map((option) => option.value),
  });
  });
  check(studio.state.active && studio.state.objectId === 'railing', 'Edit tool click enters Voxel Studio on the railing');
  check(studio.bodyClass && !studio.rootHidden, 'Voxel Studio shell is visible');
  check(studio.entries.length === 1 && studio.entries[0] === 'railing',
    `Voxel Studio hides every other object (${JSON.stringify(studio.entries)})`);
  check(studio.tabs.join('|') === 'brush|shape|select|paint|terrain' && studio.swatches >= 2,
    `toolbox has Brush/Shapes/Select/Paint/Terrain and palette, with no redundant Sculpt tab (${studio.tabs.join(', ')})`);
  check(!studio.hasSculptPanel, 'Sculpt tool and panel are removed');
  check(studio.brushPlacementOptions.join('|') === 'auto|moving|single' && studio.shapeOriginOptions.join('|') === 'corner|center'
    && !studio.hasRemovedShapeSize,
  'brush placement offers Automatic, Only while moving and Single per click; shape origin replaces fixed size inputs');
  check(studio.brushShapeOptions.join('|') === 'cube|sphere|cylinder|diamond'
    && studio.brushModeOptions.join('|') === 'place|erase|paint|reshape|smooth'
    && studio.defaultBrush.shape === 'cube' && studio.defaultBrush.radius === 0
    && studio.defaultBrush.placement === 'auto',
  `single cell is the default Cube at size 0; brush modes include WorldEdit-style Smooth (${JSON.stringify({ shape: studio.brushShapeOptions, modes: studio.brushModeOptions, defaultBrush: studio.defaultBrush })})`);
  check(studio.brushSpeed && studio.brushSpeed.min <= 20 && studio.brushSpeed.min === 5
    && studio.brushSpeed.max >= 100 && studio.brushSpeed.step === 5 && studio.brushSpeed.value === 100
    && studio.brushSpeed.inputMin <= 1 && studio.brushSpeed.inputMax >= 10000,
  `speed slider bottoms at 5% with a wide numeric input up to 10000% (${JSON.stringify(studio.brushSpeed)})`);
  check(studio.hasSizeInputs && studio.hasBoundsSettings && studio.infiniteToggle?.pressed === 'true',
    'brush/paint size inputs, Bounds settings and the topbar Infinite toggle exist');
  check(studio.outlineOptions.join('|') === 'off|edges|regions|blocks' && studio.outlineDefault === 'edges'
    && studio.outlineState?.mode === 'edges' && studio.outlineState?.visible === true
    && studio.outlineSelect && studio.outlineInspector,
  `voxel outlines default to plane edges with Off / Plane edges / Color-ID regions / Every block options (${JSON.stringify({ options: studio.outlineOptions, value: studio.outlineDefault, state: studio.outlineState })})`);
  check(studio.blockOptions.includes('slab') && studio.blockOptions.includes('slab_top') && studio.blockOptions.includes('slope'),
    `block shape selector offers slabs and slopes (${JSON.stringify(studio.blockOptions)})`);
  check(studio.retained && studio.renderer === 'webgl2', `studio stays on retained WebGL2 (${JSON.stringify(studio)})`);

  const getDocObject = async () => page.evaluate(async () => {
    const snap = await window.__scene3d.sceneSnapshot();
    const doc = snap.doc || snap.scene || snap;
    return JSON.parse(JSON.stringify(doc.objects.find((object) => object.id === 'railing')));
  });
  const getMeasureObject = async () => page.evaluate(() => {
    const m = window.__scene3d.measure();
    const object = m.objects.find((entry) => entry.id === 'railing');
    return { voxel: object.voxel, transform: object.transform, render: m.render };
  });

  // Brush drag places along every selected face immediately, even at the
  // lowest Speed setting; Speed must not throttle pointer movement.
  await page.evaluate(() => {
    const ed = window.__scene3d;
    ed.voxelStudioSetTool('brush');
    ed.voxelStudioSetShape('cube');
    ed.voxelStudioSetOptions({ brushMode: 'place', brushShape: 'cube', brushRadius: 0, brushPlacement: 'auto', brushSpeed: 5 });
  });
  const beforeStroke = await getDocObject();
  const strokePoint = await projectPoint();
  await page.mouse.move(strokePoint.x - 55, strokePoint.y);
  await page.mouse.down();
  await page.mouse.move(strokePoint.x + 55, strokePoint.y, { steps: 10 });
  await page.mouse.up();
  await new Promise((resolve) => setTimeout(resolve, 350));
  const afterStroke = await getDocObject();
  check(afterStroke.voxel.cells.length >= beforeStroke.voxel.cells.length + 3,
    `brush drag places along movement immediately at 5% speed (${beforeStroke.voxel.cells.length} -> ${afterStroke.voxel.cells.length})`);
  await page.keyboard.down('Control');
  await page.keyboard.press('KeyZ');
  await page.keyboard.up('Control');
  await new Promise((resolve) => setTimeout(resolve, 250));
  const strokeUndone = await getDocObject();
  check(strokeUndone.voxel.cells.length === beforeStroke.voxel.cells.length
    && strokeUndone.voxel.dimensions.join('x') === beforeStroke.voxel.dimensions.join('x'),
  'one undo restores an entire brush drag stroke');

  // Placement modes: Only while moving does nothing while held still and
  // stamps along movement; Automatic keeps stamping while held down.
  await page.select('#voxel-brush-placement', 'moving');
  const movingSpeedUi = await page.evaluate(() => {
    const slider = document.getElementById('voxel-brush-speed');
    const input = document.getElementById('voxel-brush-speed-input');
    return {
      speed: window.__scene3d.voxelStudioState().brush.speed,
      sliderDisabled: slider.disabled,
      inputDisabled: input.disabled,
    };
  });
  check(movingSpeedUi.speed === 5 && movingSpeedUi.sliderDisabled && movingSpeedUi.inputDisabled,
    `Only while moving disables Speed because movement is not throttled (${JSON.stringify(movingSpeedUi)})`);
  const movingBefore = await getDocObject();
  await page.mouse.move(strokePoint.x - 80, strokePoint.y);
  await page.mouse.down();
  await new Promise((resolve) => setTimeout(resolve, 260));
  const movingHeld = await getDocObject();
  check(movingHeld.voxel.cells.length === movingBefore.voxel.cells.length + 1,
    `a stationary Only-while-moving click places exactly one block at the click (${movingBefore.voxel.cells.length} -> ${movingHeld.voxel.cells.length})`);
  await page.mouse.move(strokePoint.x - 79, strokePoint.y);
  await new Promise((resolve) => setTimeout(resolve, 120));
  const movingJitter = await getDocObject();
  check(movingJitter.voxel.cells.length === movingHeld.voxel.cells.length,
    'sub-threshold pointer jitter does not add extra blocks on a click');
  // One pointer move spanning several faces must stamp every face on that
  // move immediately, even though Speed is at its 5% floor.
  await page.mouse.move(strokePoint.x + 80, strokePoint.y);
  await new Promise((resolve) => setTimeout(resolve, 180));
  await page.mouse.up();
  await new Promise((resolve) => setTimeout(resolve, 280));
  const movingAfter = await getDocObject();
  await page.screenshot({ path: join(OUT, 'placement-moving.png'), timeout: 20_000 });
  check(movingAfter.voxel.cells.length >= movingBefore.voxel.cells.length + 3,
    `Only while moving stamps every new face in one fast move at 5% speed (${movingBefore.voxel.cells.length} -> ${movingAfter.voxel.cells.length})`);
  await page.keyboard.down('Control');
  await page.keyboard.press('KeyZ');
  await page.keyboard.up('Control');
  await new Promise((resolve) => setTimeout(resolve, 240));
  const movingUndone = await getDocObject();
  check(movingUndone.voxel.cells.length === movingBefore.voxel.cells.length,
    'one undo restores the Only while moving stroke');

  await page.select('#voxel-brush-placement', 'auto');
  const autoSpeedUi = await page.evaluate(() => ({
    sliderDisabled: document.getElementById('voxel-brush-speed').disabled,
    inputDisabled: document.getElementById('voxel-brush-speed-input').disabled,
  }));
  check(!autoSpeedUi.sliderDisabled && !autoSpeedUi.inputDisabled,
    'Speed is enabled only for Automatic stationary pouring');
  await page.$eval('#voxel-brush-speed-input', (el) => { el.value = '1000'; el.dispatchEvent(new Event('input', { bubbles: true })); });
  const autoHoldPoint = await projectPoint();
  const autoBefore = await getDocObject();
  await page.mouse.move(autoHoldPoint.x, autoHoldPoint.y);
  await page.mouse.down();
  await new Promise((resolve) => setTimeout(resolve, 300));
  const autoHeld = await getDocObject();
  await page.mouse.up();
  await new Promise((resolve) => setTimeout(resolve, 240));
  check(autoHeld.voxel.cells.length > autoBefore.voxel.cells.length + 2,
    `Automatic keeps placing while the mouse is held down (${autoBefore.voxel.cells.length} -> ${autoHeld.voxel.cells.length})`);
  await page.keyboard.down('Control');
  await page.keyboard.press('KeyZ');
  await page.keyboard.up('Control');
  await new Promise((resolve) => setTimeout(resolve, 240));
  const autoUndone = await getDocObject();
  check(autoUndone.voxel.cells.length === autoBefore.voxel.cells.length,
    'one undo restores the continuous Automatic hold');
  // Single per click stamps once on press; dragging only moves the preview.
  await page.select('#voxel-brush-placement', 'single');
  const singleSpeedDisabled = await page.evaluate(() => (
    document.getElementById('voxel-brush-speed').disabled
    && document.getElementById('voxel-brush-speed-input').disabled
  ));
  check(singleSpeedDisabled, 'Single per click also disables the unused Speed control');
  const singleBefore = await getDocObject();
  await page.mouse.move(strokePoint.x - 45, strokePoint.y);
  await new Promise((resolve) => setTimeout(resolve, 100));
  await page.screenshot({ path: join(OUT, 'placement-single.png'), timeout: 20_000 });
  await page.mouse.down();
  await page.mouse.move(strokePoint.x + 45, strokePoint.y, { steps: 8 });
  await new Promise((resolve) => setTimeout(resolve, 220));
  const singleState = await page.evaluate(() => {
    const state = window.__scene3d.voxelStudioState();
    return { placement: state.brush.placement, previewCells: state.previewCells };
  });
  await page.mouse.up();
  await new Promise((resolve) => setTimeout(resolve, 280));
  const singleAfter = await getDocObject();
  check(singleState.placement === 'single' && singleState.previewCells === 1
    && singleAfter.voxel.cells.length === singleBefore.voxel.cells.length + 1,
  `Single per click stamps once even while dragging (${singleBefore.voxel.cells.length} -> ${singleAfter.voxel.cells.length})`);
  await page.keyboard.down('Control');
  await page.keyboard.press('KeyZ');
  await page.keyboard.up('Control');
  await new Promise((resolve) => setTimeout(resolve, 240));
  check((await getDocObject()).voxel.cells.length === singleBefore.voxel.cells.length,
    'undo restores the Single per click stamp');
  await page.select('#voxel-brush-placement', 'auto');
  const brushAutoState = await page.evaluate(() => window.__scene3d.voxelStudioState().brush.placement);
  check(brushAutoState === 'auto', 'brush placement switches back to automatic');

  // Scene shortcuts cannot leak into Voxel Studio: Home/double-click reframe the
  // active voxel instead of fitting the whole scene, and G/R/S do not start a
  // modal transform on the hidden artwork.
  const studioCamera = await page.evaluate(() => JSON.parse(JSON.stringify(window.__scene3d.measure().view)));
  await page.evaluate(() => {
    const canvas = document.getElementById('view');
    canvas.dispatchEvent(new WheelEvent('wheel', { deltaY: 720, bubbles: true, cancelable: true }));
  });
  await new Promise((resolve) => setTimeout(resolve, 220));
  const zoomedStudio = await page.evaluate(() => window.__scene3d.measure().view.zoom);
  check(zoomedStudio < studioCamera.zoom, `wheel zoom still works in Voxel Studio (${zoomedStudio})`);
  await page.evaluate(() => {
    const canvas = document.getElementById('view');
    canvas.dispatchEvent(new WheelEvent('wheel', { deltaY: 420, shiftKey: true, bubbles: true, cancelable: true }));
  });
  await new Promise((resolve) => setTimeout(resolve, 180));
  await page.keyboard.press('KeyG');
  await new Promise((resolve) => setTimeout(resolve, 140));
  const studioModal = await page.evaluate(() => window.__scene3d.measure().modal);
  check(studioModal === null, 'scene grab shortcut does not start while Voxel Studio is active');
  await page.keyboard.press('Home');
  await new Promise((resolve) => setTimeout(resolve, 260));
  const homeStudio = await page.evaluate(() => JSON.parse(JSON.stringify(window.__scene3d.measure().view)));
  const homeTargetMatches = homeStudio.target.every((value, axis) => Math.abs(value - studioCamera.target[axis]) < 1e-3);
  check(homeStudio.zoom === 1 && homeTargetMatches
    && Math.abs(homeStudio.distance - studioCamera.distance) < 1e-3,
  `Home reframes the active voxel instead of fitting the whole scene (${JSON.stringify({ homeStudio, studioCamera })})`);
  await page.evaluate(() => {
    const canvas = document.getElementById('view');
    canvas.dispatchEvent(new WheelEvent('wheel', { deltaY: 600, bubbles: true, cancelable: true }));
  });
  await new Promise((resolve) => setTimeout(resolve, 180));
  await page.evaluate(() => {
    document.getElementById('view').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
  });
  await new Promise((resolve) => setTimeout(resolve, 240));
  const dblStudio = await page.evaluate(() => JSON.parse(JSON.stringify(window.__scene3d.measure().view)));
  const dblTargetMatches = dblStudio.target.every((value, axis) => Math.abs(value - studioCamera.target[axis]) < 1e-3);
  check(dblStudio.zoom === 1 && dblTargetMatches,
    'double-clicking in Voxel Studio reframes the active voxel rather than resetting to the whole scene');

  // Speed slider + arbitrary value input, and numeric brush/paint size inputs.
  await page.$eval('#voxel-brush-speed-input', (el) => { el.value = '37.5'; el.dispatchEvent(new Event('input', { bubbles: true })); });
  const arbitrarySpeed = await page.evaluate(() => ({
    speed: window.__scene3d.voxelStudioState().brush.speed,
    input: Number(document.getElementById('voxel-brush-speed-input').value),
    slider: Number(document.getElementById('voxel-brush-speed').value),
  }));
  check(arbitrarySpeed.speed === 37.5 && arbitrarySpeed.input === 37.5
    && Math.abs(arbitrarySpeed.slider - 37.5) <= 2.5,
  `speed input accepts values between slider steps (${JSON.stringify(arbitrarySpeed)})`);
  await page.$eval('#voxel-brush-speed-input', (el) => { el.value = '10000'; el.dispatchEvent(new Event('input', { bubbles: true })); });
  const beyondSpeed = await page.evaluate(() => ({
    speed: window.__scene3d.voxelStudioState().brush.speed,
    slider: Number(document.getElementById('voxel-brush-speed').value),
  }));
  check(beyondSpeed.speed === 10000 && beyondSpeed.slider === 200,
    `speed input accepts the old fast 10000% rate beyond the slider maximum (${JSON.stringify(beyondSpeed)})`);
  await page.$eval('#voxel-brush-speed', (el) => { el.value = '5'; el.dispatchEvent(new Event('input', { bubbles: true })); });
  const lowSpeed = await page.evaluate(() => ({
    speed: window.__scene3d.voxelStudioState().brush.speed,
    input: Number(document.getElementById('voxel-brush-speed-input').value),
  }));
  check(lowSpeed.speed === 5 && lowSpeed.input === 5, 'speed slider lowest setting is 5%');
  await page.$eval('#voxel-brush-speed', (el) => { el.value = '100'; el.dispatchEvent(new Event('input', { bubbles: true })); });
  await page.$eval('#voxel-brush-size-input', (el) => { el.value = '27'; el.dispatchEvent(new Event('input', { bubbles: true })); });
  const sizeInput = await page.evaluate(() => ({
    radius: window.__scene3d.voxelStudioState().brush.radius,
    input: Number(document.getElementById('voxel-brush-size-input').value),
    slider: Number(document.getElementById('voxel-brush-size').value),
  }));
  check(sizeInput.radius === 27 && sizeInput.input === 27 && sizeInput.slider === 16,
    `brush size input accepts 27 beyond the 16-step slider (${JSON.stringify(sizeInput)})`);
  await page.$eval('#voxel-brush-size-input', (el) => { el.value = '0'; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); });
  await page.click('[data-voxel-tool="paint"]');
  await page.$eval('#voxel-paint-size-input', (el) => { el.value = '20'; el.dispatchEvent(new Event('input', { bubbles: true })); });
  const paintSizeInput = await page.evaluate(() => ({
    radius: window.__scene3d.voxelStudioState().paint.radius,
    input: Number(document.getElementById('voxel-paint-size-input').value),
    slider: Number(document.getElementById('voxel-paint-size').value),
  }));
  check(paintSizeInput.radius === 20 && paintSizeInput.input === 20 && paintSizeInput.slider === 16,
    `paint size input accepts 20 beyond the 16-step slider (${JSON.stringify(paintSizeInput)})`);
  await page.$eval('#voxel-paint-size-input', (el) => { el.value = '1'; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); });
  await page.evaluate(() => {
    const ed = window.__scene3d;
    ed.voxelStudioSetTool('brush');
    ed.voxelStudioSetOptions({ brushMode: 'place', brushShape: 'cube', brushRadius: 0, brushPlacement: 'auto' });
  });

  // 100% remains 12 stationary stamps/s; the scale is quadratic in percent,
  // so 5% can only produce the initial click in 300 ms while 200% = 48/s.
  // Movement itself is never speed-limited.
  const holdStrokeAtSpeed = async (speed, duration = 300) => {
    await page.select('#voxel-brush-placement', 'auto');
    await page.$eval('#voxel-brush-speed-input', (el, value) => {
      el.value = String(value);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }, speed);
    const point = await projectPoint();
    const before = (await getDocObject()).voxel.cells.length;
    await page.mouse.move(point.x, point.y);
    await page.mouse.down();
    await new Promise((resolve) => setTimeout(resolve, duration));
    await page.mouse.up();
    await new Promise((resolve) => setTimeout(resolve, 240));
    const after = (await getDocObject()).voxel.cells.length;
    await page.keyboard.down('Control');
    await page.keyboard.press('KeyZ');
    await page.keyboard.up('Control');
    await new Promise((resolve) => setTimeout(resolve, 220));
    return after - before;
  };
  const lowestHoldCells = await holdStrokeAtSpeed(5, 300);
  const slowHoldCells = await holdStrokeAtSpeed(100, 300);
  const fastHoldCells = await holdStrokeAtSpeed(200, 300);
  check(lowestHoldCells === 1,
    `5% speed only stamps the initial click in 300 ms (${lowestHoldCells} cell)`);
  check(slowHoldCells >= 2 && fastHoldCells > slowHoldCells + 2,
    `quadratic speed keeps 100% at 12/s and accelerates proportionally above it (${lowestHoldCells} at 5%, ${slowHoldCells} at 100%, ${fastHoldCells} at 200%)`);
  await page.$eval('#voxel-brush-speed', (el) => { el.value = '100'; el.dispatchEvent(new Event('input', { bubbles: true })); });

  // Bounds settings: popover values, fixed size (no outside cells), auto-grow toggle.
  await page.evaluate(() => {
    const ed = window.__scene3d;
    ed.voxelStudioSetTool('brush');
    ed.voxelStudioSetOptions({ brushMode: 'place', brushShape: 'cube', brushRadius: 0, brushPlacement: 'auto', brushSpeed: 100 });
  });
  const beforeBounds = await getDocObject();
  const boundsDims = beforeBounds.voxel.dimensions.slice();
  await page.click('#voxel-bounds-settings');
  await page.waitForFunction(() => !document.getElementById('voxel-bounds-popover').hidden, { timeout: 5_000 });
  const boundsUi = await page.evaluate(() => ({
    width: Number(document.getElementById('voxel-bounds-width').value),
    height: Number(document.getElementById('voxel-bounds-height').value),
    depth: Number(document.getElementById('voxel-bounds-depth').value),
    widthMax: Number(document.getElementById('voxel-bounds-width').max),
    min: ['x', 'y', 'z'].map((axis) => Number(document.getElementById(`voxel-bounds-min-${axis}`).value)),
    autoGrow: document.getElementById('voxel-bounds-auto-grow').checked,
    infiniteWalls: document.getElementById('voxel-bounds-infinite-walls').checked,
    anchorButtons: document.querySelectorAll('[data-bounds-anchor-axis]').length,
    anchors: ['x', 'y', 'z'].map((axis) => document.querySelector(`[data-bounds-anchor-axis="${axis}"][aria-pressed="true"]`)?.dataset.boundsAnchor),
    state: window.__scene3d.voxelStudioState().bounds,
  }));
  check(boundsUi.width === boundsDims[0] && boundsUi.height === boundsDims[1] && boundsUi.depth === boundsDims[2]
    && boundsUi.widthMax === 4096
    && boundsUi.min.join(',') === '1,1,1' && boundsUi.autoGrow === true && boundsUi.infiniteWalls === true
    && boundsUi.state.open === true && boundsUi.state.infiniteWalls === true
    && boundsUi.anchorButtons === 9 && boundsUi.anchors.join(',') === 'center,center,center'
    && boundsUi.state.anchors.join(',') === 'center,center,center',
  `Bounds popover opens with size, minimum, fixed-side anchors and auto-grow (${JSON.stringify(boundsUi)})`);
  await page.screenshot({ path: join(OUT, 'bounds-settings.png'), timeout: 20_000 });
  await page.$eval('#voxel-bounds-auto-grow', (el) => { el.checked = false; el.dispatchEvent(new Event('change', { bubbles: true })); });
  const fixedHint = await page.evaluate(() => document.getElementById('voxel-bounds-hint').textContent);
  check(fixedHint.includes('Fixed size'), 'auto-grow toggle updates the bounds hint');
  await page.click('#voxel-bounds-apply');
  await page.waitForFunction(() => document.getElementById('voxel-bounds-popover').hidden, { timeout: 5_000 });
  const fixedState = await page.evaluate(() => ({
    bounds: window.__scene3d.voxelStudioState().bounds,
    outsideDisabled: document.querySelector('[data-voxel-boundary="outside"]').disabled,
    trimDisabled: document.getElementById('voxel-trim').disabled,
  }));
  check(fixedState.bounds.autoGrow === false
    && fixedState.bounds.dimensions.join('x') === boundsDims.join('x')
    && fixedState.outsideDisabled && fixedState.trimDisabled,
  `fixed bounds keep their size and disable Outside and Trim (${JSON.stringify(fixedState)})`);
  const fixedPoint = await projectPoint();
  await page.mouse.move(fixedPoint.x, fixedPoint.y);
  await new Promise((resolve) => setTimeout(resolve, 120));
  await page.mouse.click(fixedPoint.x, fixedPoint.y);
  await new Promise((resolve) => setTimeout(resolve, 300));
  const afterFixed = await getDocObject();
  check(afterFixed.voxel.cells.length === beforeBounds.voxel.cells.length
    && afterFixed.voxel.dimensions.join('x') === boundsDims.join('x'),
  'fixed bounds clip placement outside and block auto-grow');
  await page.click('#voxel-bounds-settings');
  await page.waitForFunction(() => !document.getElementById('voxel-bounds-popover').hidden, { timeout: 5_000 });
  const reopenedBounds = await page.evaluate(() => ({
    autoGrow: document.getElementById('voxel-bounds-auto-grow').checked,
    hint: document.getElementById('voxel-bounds-hint').textContent,
  }));
  check(reopenedBounds.autoGrow === false && reopenedBounds.hint.includes('Fixed size'),
    'Bounds popover reopens with the fixed-size state');
  for (const axis of ['x', 'y', 'z']) await page.$eval(`#voxel-bounds-min-${axis}`, (el) => { el.value = '2'; });
  await page.$eval('#voxel-bounds-auto-grow', (el) => { el.checked = true; el.dispatchEvent(new Event('change', { bubbles: true })); });
  await page.click('#voxel-bounds-apply');
  await page.waitForFunction(() => document.getElementById('voxel-bounds-popover').hidden, { timeout: 5_000 });
  const reenabled = await page.evaluate(() => ({
    state: window.__scene3d.voxelStudioState().bounds,
    outsideDisabled: document.querySelector('[data-voxel-boundary="outside"]').disabled,
    trimDisabled: document.getElementById('voxel-trim').disabled,
  }));
  check(reenabled.state.autoGrow === true && reenabled.state.minDimensions.join(',') === '2,2,2'
    && !reenabled.outsideDisabled && !reenabled.trimDisabled,
  `auto-grow re-enables with minimum size saved (${JSON.stringify(reenabled)})`);

  // Slab place via UI controls: grows the volume at the clicked face and keeps
  // the old world AABB on every untouched side.
  const beforeDoc = await getDocObject();
  const beforeAabb = worldVolumeAabb(beforeDoc);
  const beforeCells = beforeDoc.voxel.cells.length;
  await page.select('#voxel-block-kind', 'slab');
  await page.select('#voxel-brush-mode', 'place');
  await page.select('#voxel-brush-shape', 'cube');
  const center = await projectPoint();
  await page.mouse.move(center.x, center.y);
  await new Promise((resolve) => setTimeout(resolve, 120));
  const t0 = Date.now();
  await page.mouse.click(center.x, center.y);
  await new Promise((resolve) => setTimeout(resolve, 250));
  const afterSlabDoc = await getDocObject();
  const afterSlabAabb = worldVolumeAabb(afterSlabDoc);
  check(afterSlabDoc.voxel.cells.length === beforeCells + 1, 'slab brush places one cell');
  check(afterSlabDoc.voxel.cells.some((cell) => cell.s === 'slab'), 'placed cell carries the slab shape');
  check(afterSlabDoc.voxel.dimensions.join('x') !== beforeDoc.voxel.dimensions.join('x'),
    `placing outside the box auto-grows (${beforeDoc.voxel.dimensions} -> ${afterSlabDoc.voxel.dimensions})`);
  const changedAxes = [0, 1, 2].filter((axis) => Math.abs(afterSlabAabb.min[axis] - beforeAabb.min[axis]) > 1e-4
    || Math.abs(afterSlabAabb.max[axis] - beforeAabb.max[axis]) > 1e-4);
  check(changedAxes.length === 1, `auto-grow expands only the placement side (${JSON.stringify({ beforeAabb, afterSlabAabb })})`);
  metrics.slabPlaceMs = Date.now() - t0;

  // Undo/redo restores the exact pre-edit dimensions, cells and transform.
  await page.keyboard.down('Control');
  await page.keyboard.press('KeyZ');
  await page.keyboard.up('Control');
  await new Promise((resolve) => setTimeout(resolve, 250));
  const undoneDoc = await getDocObject();
  check(undoneDoc.voxel.dimensions.join('x') === beforeDoc.voxel.dimensions.join('x')
    && undoneDoc.voxel.cells.length === beforeCells, 'undo restores the pre-slab volume');
  await page.keyboard.down('Control');
  await page.keyboard.down('Shift');
  await page.keyboard.press('KeyZ');
  await page.keyboard.up('Shift');
  await page.keyboard.up('Control');
  await new Promise((resolve) => setTimeout(resolve, 250));
  const redoneDoc = await getDocObject();
  check(redoneDoc.voxel.cells.length === beforeCells + 1, 'redo reapplies the slab placement');
  await page.keyboard.down('Control');
  await page.keyboard.press('KeyZ');
  await page.keyboard.up('Control');
  await new Promise((resolve) => setTimeout(resolve, 200));

  // Same-cell-count paint undo is tracked by the voxel content digest.
  const beforePaintDoc = await getDocObject();
  await page.evaluate(() => {
    const ed = window.__scene3d;
    ed.voxelStudioSetTool('paint');
    ed.voxelStudioSetOptions({ paintMode: 'paint', paintRadius: 0 });
    ed.voxelStudioSetColor('#00ff00');
  });
  const paintPoint = await projectPoint();
  await page.mouse.move(paintPoint.x, paintPoint.y);
  await new Promise((resolve) => setTimeout(resolve, 100));
  await page.mouse.click(paintPoint.x, paintPoint.y);
  await new Promise((resolve) => setTimeout(resolve, 250));
  const paintedDoc = await getDocObject();
  check(paintedDoc.voxel.palette.includes('#00ff00')
    && paintedDoc.voxel.cells.length === beforePaintDoc.voxel.cells.length,
  'paint adds a palette colour without changing cell count');
  await page.keyboard.down('Control');
  await page.keyboard.press('KeyZ');
  await page.keyboard.up('Control');
  await new Promise((resolve) => setTimeout(resolve, 250));
  const paintUndoneDoc = await getDocObject();
  check(paintUndoneDoc.voxel.palette.length === beforePaintDoc.voxel.palette.length
    && voxelVolumeDigest(normalizeVoxelVolume(paintUndoneDoc.voxel)) === voxelVolumeDigest(normalizeVoxelVolume(beforePaintDoc.voxel)),
  'undo restores a same-cell-count paint edit');

  // Slope placement via UI: height 1/2, rises -X.
  await page.evaluate(() => {
    const ed = window.__scene3d;
    ed.voxelStudioSetTool('brush');
    ed.voxelStudioSetShape('slope:-x:2');
    ed.voxelStudioSetOptions({ brushMode: 'place', brushShape: 'cube' });
  });
  const slopePoint = await projectPoint();
  await page.mouse.move(slopePoint.x, slopePoint.y);
  await new Promise((resolve) => setTimeout(resolve, 100));
  await page.mouse.click(slopePoint.x, slopePoint.y);
  await new Promise((resolve) => setTimeout(resolve, 300));
  const slopeDoc = await getDocObject();
  const slopeCells = slopeDoc.voxel.cells.filter((cell) => cell.s === 'slope:-x:2');
  check(slopeCells.length === 1, `slope brush places a slope:-x:2 cell (${JSON.stringify(slopeDoc.voxel.cells.filter((cell) => cell.s))})`);
  const studioSlope = await getMeasureObject();
  check(studioSlope.voxel?.faces > studioSlope.voxel?.cells, 'slope mesh rebuilds with faces');

  // Shapes tool: every shape uses the same drag interaction, in either
  // corner-to-corner or center-and-stretch origins, with a live ghost preview.
  await page.click('[data-voxel-tool="shape"]');
  const shapePanel = await page.evaluate(() => ({
    hasOrigin: Boolean(document.getElementById('voxel-shape-origin')),
    hasRadius: Boolean(document.getElementById('voxel-shape-radius')),
    hasHeight: Boolean(document.getElementById('voxel-shape-height')),
    hasAxis: Boolean(document.getElementById('voxel-shape-axis')),
  }));
  check(shapePanel.hasOrigin && shapePanel.hasAxis && !shapePanel.hasRadius && !shapePanel.hasHeight,
    `shape panel uses drag sizing instead of fixed radius/height inputs (${JSON.stringify(shapePanel)})`);
  const shapeAnchor = await projectPoint();
  const dragShape = async (kind, origin) => {
    await page.select('#voxel-shape-kind', kind);
    await page.select('#voxel-shape-origin', origin);
    if (kind === 'cylinder') await page.select('#voxel-shape-axis', 'y');
    if (kind === 'box') await page.select('#voxel-box-mode', 'fill');
    const beforeDoc = await getDocObject();
    const p1 = { x: shapeAnchor.x - 32, y: shapeAnchor.y - 20 };
    const p2 = { x: shapeAnchor.x + 32, y: shapeAnchor.y + 20 };
    await page.mouse.move(p1.x, p1.y);
    await new Promise((resolve) => setTimeout(resolve, 100));
    await page.mouse.down();
    await page.mouse.move(p2.x, p2.y, { steps: 7 });
    await new Promise((resolve) => setTimeout(resolve, 180));
    const during = await page.evaluate(() => {
      const state = window.__scene3d.voxelStudioState();
      return {
        dragging: state.shape.dragging,
        preview: state.previewCells,
        kind: state.shape.kind,
        origin: state.shape.origin,
      };
    });
    if (kind === 'box' && origin === 'corner') {
      await page.screenshot({ path: join(OUT, 'shape-drag.png'), timeout: 20_000 });
    }
    await page.mouse.up();
    await new Promise((resolve) => setTimeout(resolve, 280));
    const afterDoc = await getDocObject();
    const changed = afterDoc.voxel.cells.length > beforeDoc.voxel.cells.length;
    await page.keyboard.down('Control');
    await page.keyboard.press('KeyZ');
    await page.keyboard.up('Control');
    await new Promise((resolve) => setTimeout(resolve, 200));
    const undoneDoc = await getDocObject();
    return {
      during,
      changed,
      restored: undoneDoc.voxel.cells.length === beforeDoc.voxel.cells.length
        && undoneDoc.voxel.dimensions.join('x') === beforeDoc.voxel.dimensions.join('x'),
      before: beforeDoc.voxel.cells.length,
      after: afterDoc.voxel.cells.length,
    };
  };
  const shapeResults = {};
  for (const kind of ['box', 'sphere', 'cylinder', 'line']) {
    shapeResults[kind] = {};
    for (const origin of ['corner', 'center']) {
      const result = await dragShape(kind, origin);
      shapeResults[kind][origin] = result;
      check(result.during.dragging && result.during.kind === kind && result.during.origin === origin
        && result.during.preview > 0 && result.changed && result.restored,
      `${kind} ${origin} drags with live preview and commits (${result.before} -> ${result.after}, preview ${result.during.preview})`);
    }
    check(shapeResults[kind].center.during.preview > shapeResults[kind].corner.during.preview,
      `${kind} center origin stretches symmetrically beyond the corner preview (${shapeResults[kind].corner.during.preview} vs ${shapeResults[kind].center.during.preview})`);
  }
  await page.select('#voxel-shape-kind', 'cylinder');
  const shapeVisibility = await page.evaluate(() => ({
    boxRowHidden: document.getElementById('voxel-box-mode-row').hidden,
    axisRowHidden: document.getElementById('voxel-shape-axis-row').hidden,
  }));
  await page.select('#voxel-shape-kind', 'box');
  const boxVisibility = await page.evaluate(() => ({
    boxRowHidden: document.getElementById('voxel-box-mode-row').hidden,
    axisRowHidden: document.getElementById('voxel-shape-axis-row').hidden,
  }));
  check(shapeVisibility.boxRowHidden && !shapeVisibility.axisRowHidden
    && !boxVisibility.boxRowHidden && boxVisibility.axisRowHidden,
  'box fill and cylinder axis controls appear only for their shape kinds');

  // Mirror: single brush with X mirror adds two mirrored cells.
  await page.evaluate(() => {
    const ed = window.__scene3d;
    ed.voxelStudioSetTool('brush');
    ed.voxelStudioSetShape('cube');
    ed.voxelStudioSetOptions({ brushMode: 'place', brushShape: 'cube', brushRadius: 0, mirror: { x: true, y: false, z: false } });
  });
  const beforeMirror = await getDocObject();
  const mirrorPoint = await projectPoint();
  await page.mouse.move(mirrorPoint.x + 150, mirrorPoint.y + 20);
  await new Promise((resolve) => setTimeout(resolve, 150));
  await page.mouse.click(mirrorPoint.x + 150, mirrorPoint.y + 20);
  await new Promise((resolve) => setTimeout(resolve, 300));
  const mirroredDoc = await getDocObject();
  check(mirroredDoc.voxel.cells.length >= beforeMirror.voxel.cells.length + 2,
    `mirror X places paired cells (${beforeMirror.voxel.cells.length} -> ${mirroredDoc.voxel.cells.length})`);
  await page.evaluate(() => window.__scene3d.voxelStudioSetOptions({ mirror: { x: false } }));
  await page.keyboard.down('Control');
  await page.keyboard.press('KeyZ');
  await page.keyboard.up('Control');
  await new Promise((resolve) => setTimeout(resolve, 200));

  // Face paint writes a per-cell override without altering counter.
  await page.evaluate(() => {
    const ed = window.__scene3d;
    ed.voxelStudioSetTool('paint');
    ed.voxelStudioSetOptions({ paintMode: 'face' });
    ed.voxelStudioSetColor('#ff00ff');
  });
  const facePoint = await projectPoint();
  await page.mouse.move(facePoint.x, facePoint.y);
  await new Promise((resolve) => setTimeout(resolve, 100));
  await page.mouse.click(facePoint.x, facePoint.y);
  await new Promise((resolve) => setTimeout(resolve, 250));
  const faceDoc = await getDocObject();
  check(faceDoc.voxel.faces && Object.keys(faceDoc.voxel.faces).some((key) => key.includes(',')),
    'face paint stores a per-cell face override');
  await page.keyboard.down('Control');
  await page.keyboard.press('KeyZ');
  await page.keyboard.up('Control');
  await new Promise((resolve) => setTimeout(resolve, 200));

  // Selection + clipboard copy/paste/rotate and undo. Box selection is a live
  // drag; Shift adds another region, Alt subtracts.
  await page.evaluate(() => window.__scene3d.voxelStudioSetTool('select'));
  await page.click('#voxel-select-box');
  const selPoint = await projectPoint();
  const dragSelect = async (x1, y1, x2, y2, modifiers = []) => {
    for (const key of modifiers) await page.keyboard.down(key);
    await page.mouse.move(x1, y1);
    await page.mouse.down();
    await page.mouse.move(x2, y2, { steps: 6 });
    await new Promise((resolve) => setTimeout(resolve, 140));
    const during = await page.evaluate(() => {
      const state = window.__scene3d.voxelStudioState();
      return { dragging: state.selectDragging, preview: state.previewCells };
    });
    await page.mouse.up();
    for (const key of modifiers) await page.keyboard.up(key);
    await new Promise((resolve) => setTimeout(resolve, 220));
    return during;
  };
  const firstSelectDrag = await dragSelect(selPoint.x - 42, selPoint.y - 22, selPoint.x + 6, selPoint.y + 22);
  const selectionState = await page.evaluate(() => window.__scene3d.voxelStudioState().selection);
  check(firstSelectDrag.dragging && firstSelectDrag.preview > 0
    && selectionState && selectionState.kind === 'box' && selectionState.cells > 0,
  `box select drags with live preview and records a selection (${JSON.stringify(selectionState)})`);
  const firstSelectionCells = selectionState?.cells || 0;
  await dragSelect(selPoint.x + 38, selPoint.y - 22, selPoint.x + 86, selPoint.y + 22, ['Shift']);
  const multiState = await page.evaluate(() => window.__scene3d.voxelStudioState().selection);
  check(multiState && multiState.kind === 'multi' && multiState.regions === 2
    && multiState.boxes === 2 && multiState.cells > firstSelectionCells,
  `Shift-drag adds a second box region to the selection (${JSON.stringify(multiState)})`);
  await page.screenshot({ path: join(OUT, 'multi-select.png'), timeout: 20_000 });
  await dragSelect(selPoint.x - 42, selPoint.y - 22, selPoint.x - 12, selPoint.y + 22, ['Alt']);
  const subtractedState = await page.evaluate(() => window.__scene3d.voxelStudioState().selection);
  check(!subtractedState || subtractedState.cells < multiState.cells,
    `Alt-drag subtracts from the multi-selection (${JSON.stringify(subtractedState)})`);
  await page.click('#voxel-select-clear');
  await dragSelect(selPoint.x - 18, selPoint.y - 18, selPoint.x + 18, selPoint.y + 18);
  const copySelectionState = await page.evaluate(() => window.__scene3d.voxelStudioState().selection);
  check(copySelectionState && copySelectionState.cells > 0, 'a box selection is active before clipboard operations');
  const beforeCopy = await getDocObject();
  await page.click('#voxel-copy');
  await page.click('#voxel-paste');
  await new Promise((resolve) => setTimeout(resolve, 100));
  check((await page.evaluate(() => window.__scene3d.voxelStudioState().pastePending)) === true, 'Paste arms placement preview');
  const pastePoint = await projectPoint();
  await page.mouse.move(pastePoint.x + 30, pastePoint.y + 30);
  await new Promise((resolve) => setTimeout(resolve, 120));
  await page.mouse.click(pastePoint.x + 30, pastePoint.y + 30);
  await new Promise((resolve) => setTimeout(resolve, 300));
  const pastedDoc = await getDocObject();
  check(pastedDoc.voxel.cells.length > beforeCopy.voxel.cells.length, 'Paste places the copied selection');
  await page.keyboard.down('Control');
  await page.keyboard.press('KeyZ');
  await page.keyboard.up('Control');
  await new Promise((resolve) => setTimeout(resolve, 200));
  await page.click('#voxel-select-all');
  await page.click('#voxel-rotate');
  await new Promise((resolve) => setTimeout(resolve, 350));
  const rotatedDoc = await getDocObject();
  check(rotatedDoc.voxel.dimensions.join('x') !== beforeCopy.voxel.dimensions.join('x')
    || JSON.stringify(rotatedDoc.voxel.cells) !== JSON.stringify(beforeCopy.voxel.cells), 'Rotate 90° transforms the selection');
  await page.keyboard.down('Control');
  await page.keyboard.press('KeyZ');
  await page.keyboard.up('Control');
  await new Promise((resolve) => setTimeout(resolve, 250));

  // Right-drag orbits without editing voxels.
  const beforeOrbitDoc = await getDocObject();
  const beforeOrbitView = await page.evaluate(() => JSON.parse(JSON.stringify(window.__scene3d.measure().view)));
  await page.mouse.move(640, 330);
  await page.mouse.down({ button: 'right' });
  await page.mouse.move(710, 365, { steps: 5 });
  await page.mouse.up({ button: 'right' });
  await new Promise((resolve) => setTimeout(resolve, 250));
  const afterOrbitView = await page.evaluate(() => JSON.parse(JSON.stringify(window.__scene3d.measure().view)));
  const afterOrbitDoc = await getDocObject();
  check(Math.abs(afterOrbitView.yaw - beforeOrbitView.yaw) > 2, 'right-drag orbits the studio camera');
  check(JSON.stringify(afterOrbitDoc.voxel.cells) === JSON.stringify(beforeOrbitDoc.voxel.cells), 'orbit does not edit voxels');

  // The sphere brush covers the former Sculpt raise/lower gesture.
  await page.evaluate(() => {
    const ed = window.__scene3d;
    ed.voxelStudioSetTool('brush');
    ed.voxelStudioSetOptions({ brushMode: 'place', brushShape: 'sphere', brushRadius: 1, brushPlacement: 'auto', brushSpeed: 10000 });
  });
  const beforeSphereBrush = await getDocObject();
  const sphereBrushPoint = await projectPoint();
  await page.mouse.move(sphereBrushPoint.x, sphereBrushPoint.y);
  await new Promise((resolve) => setTimeout(resolve, 220));
  await page.screenshot({ path: join(OUT, 'brush-preview.png'), timeout: 20_000 });
  await page.mouse.click(sphereBrushPoint.x, sphereBrushPoint.y);
  await new Promise((resolve) => setTimeout(resolve, 300));
  const raisedDoc = await getDocObject();
  check(raisedDoc.voxel.cells.length > beforeSphereBrush.voxel.cells.length + 1,
    `sphere brush places a volume of cells (${beforeSphereBrush.voxel.cells.length} -> ${raisedDoc.voxel.cells.length})`);
  await page.evaluate(() => window.__scene3d.voxelStudioSetOptions({ brushMode: 'erase', brushShape: 'sphere', brushRadius: 1, brushPlacement: 'auto', brushSpeed: 10000 }));
  const lowerPoint = await projectPoint();
  await page.mouse.move(lowerPoint.x, lowerPoint.y);
  await new Promise((resolve) => setTimeout(resolve, 120));
  await page.mouse.click(lowerPoint.x, lowerPoint.y);
  await new Promise((resolve) => setTimeout(resolve, 300));
  const loweredDoc = await getDocObject();
  check(loweredDoc.voxel.cells.length < raisedDoc.voxel.cells.length, 'sphere brush erase removes cells');
  await page.keyboard.down('Control');
  await page.keyboard.press('KeyZ');
  await page.keyboard.press('KeyZ');
  await page.keyboard.up('Control');
  await new Promise((resolve) => setTimeout(resolve, 250));

  await page.evaluate(() => {
    const ed = window.__scene3d;
    ed.voxelStudioSetTool('paint');
    ed.voxelStudioSetOptions({ paintMode: 'eyedropper' });
    ed.voxelStudioSetColor('#123456');
  });
  const eyePoint = await projectPoint();
  await page.mouse.move(eyePoint.x, eyePoint.y);
  await new Promise((resolve) => setTimeout(resolve, 100));
  await page.mouse.click(eyePoint.x, eyePoint.y);
  await new Promise((resolve) => setTimeout(resolve, 200));
  const sampled = await page.evaluate(() => window.__scene3d.voxelStudioState().color);
  check(sampled !== '#123456' && /^#[0-9a-f]{6}$/.test(sampled), `eyedropper samples palette colour (${sampled})`);

  await page.evaluate(() => window.__scene3d.voxelStudioSetTool('select'));
  await page.click('#voxel-select-wand');
  const wandPoint = await projectPoint();
  await page.mouse.move(wandPoint.x, wandPoint.y);
  await page.mouse.click(wandPoint.x, wandPoint.y);
  await new Promise((resolve) => setTimeout(resolve, 200));
  const wandState = await page.evaluate(() => window.__scene3d.voxelStudioState().selection);
  check(wandState?.kind === 'cells' && wandState.cells > 0, 'Magic wand selects connected cells');
  await page.click('#voxel-select-clear');
  await new Promise((resolve) => setTimeout(resolve, 100));

  // Stack a small copied selection, then undo.
  await page.click('#voxel-select-box');
  const stPoint = await projectPoint();
  await dragSelect(stPoint.x - 18, stPoint.y - 18, stPoint.x + 18, stPoint.y + 18);
  await page.click('#voxel-copy');
  const beforeStack = await getDocObject();
  await page.$eval('#voxel-stack-axis', (el) => { el.value = 'y'; el.dispatchEvent(new Event('change', { bubbles: true })); });
  await page.$eval('#voxel-stack-count', (el) => { el.value = '16'; el.dispatchEvent(new Event('input', { bubbles: true })); });
  await page.click('#voxel-stack');
  await new Promise((resolve) => setTimeout(resolve, 300));
  const stackedDoc = await getDocObject();
  check(stackedDoc.voxel.cells.length > beforeStack.voxel.cells.length, 'Stack clipboard repeats the selection');
  await page.keyboard.down('Control');
  await page.keyboard.press('KeyZ');
  await page.keyboard.up('Control');
  await new Promise((resolve) => setTimeout(resolve, 250));

  // Palette add and recolour UI commands.
  await page.evaluate(() => window.__scene3d.voxelStudioSetColor('#12ab34'));
  await page.click('#voxel-color-add');
  await new Promise((resolve) => setTimeout(resolve, 250));
  const paletteAdded = await getDocObject();
  check(paletteAdded.voxel.palette.includes('#12ab34'), 'palette Add stores a new swatch');
  await page.keyboard.down('Control');
  await page.keyboard.press('KeyZ');
  await page.keyboard.up('Control');
  await new Promise((resolve) => setTimeout(resolve, 200));
  await page.click('.voxel-swatch');
  await page.evaluate(() => window.__scene3d.voxelStudioSetColor('#abcdef'));
  await page.click('#voxel-color-recolor');
  await new Promise((resolve) => setTimeout(resolve, 250));
  const recoloured = await getDocObject();
  check(recoloured.voxel.palette[0] === '#abcdef', 'palette Recolour edits the selected slot');
  await page.keyboard.down('Control');
  await page.keyboard.press('KeyZ');
  await page.keyboard.up('Control');
  await new Promise((resolve) => setTimeout(resolve, 200));

  // Add a slab so both slab and slope cells are visible and serialized.
  await page.evaluate(() => {
    const ed = window.__scene3d;
    ed.voxelStudioSetTool('brush');
    ed.voxelStudioSetShape('slab');
    ed.voxelStudioSetOptions({ brushMode: 'place', brushShape: 'cube', brushRadius: 0 });
  });
  const slabFinalPoint = await projectPoint();
  await page.mouse.move(slabFinalPoint.x - 80, slabFinalPoint.y + 10);
  await new Promise((resolve) => setTimeout(resolve, 120));
  await page.mouse.click(slabFinalPoint.x - 80, slabFinalPoint.y + 10);
  await new Promise((resolve) => setTimeout(resolve, 300));

  // Screenshot before exit.
  await page.screenshot({ path: join(OUT, 'studio.png'), timeout: 20_000 });

  // Exit restores the scene view and shows all objects again.
  await page.click('#voxel-done');
  await new Promise((resolve) => setTimeout(resolve, 450));
  const exited = await page.evaluate(() => ({
    state: window.__scene3d.voxelStudioState(),
    body: document.body.classList.contains('voxel-studio-active'),
    hidden: document.getElementById('voxel-studio').hidden,
    entries: (window.__scene3d.measure().render?.entries || []).length,
    view: JSON.parse(JSON.stringify(window.__scene3d.measure().view)),
  }));
  check(!exited.state.active && !exited.body && exited.hidden, 'Done exits the studio shell');
  check(exited.entries === 6, `exit shows all scene objects again (${exited.entries})`);
  check(near(exited.view.target[0], initialView.target[0], 0.01)
    && near(exited.view.yaw, initialView.yaw, 0.01)
    && exited.view.lens === initialView.lens, 'exit restores the previous camera view');

  // Persistence in scene.json retains the authored slab/slope cells.
  const finalDoc = await getDocObject();
  check(finalDoc.voxel.cells.some((cell) => cell.s === 'slab')
    && finalDoc.voxel.cells.some((cell) => cell.s === 'slope:-x:2'),
  'slab and slope shapes survive scene snapshot serialization');
  metrics.browser = {
    finalCells: finalDoc.voxel.cells.length,
    finalDimensions: finalDoc.voxel.dimensions,
  };

  // Sidebar Add redesign: one dropdown + one Add button, Image and a Voxel
  // category inside it, and a blank voxel that opens an empty studio grid.
  const addUi = await page.evaluate(() => ({
    buttons: document.querySelectorAll('.add-row button').length,
    addButton: document.querySelector('.add-row button')?.textContent,
    hasImageButton: Boolean(document.getElementById('add-image')),
    hasVoxelButton: Boolean(document.getElementById('add-voxel')),
    hasHiddenInputs: Boolean(document.getElementById('image-file')) && Boolean(document.getElementById('voxel-file')),
    options: [...document.querySelectorAll('#source option')].map((option) => [option.value, option.textContent]),
    groups: [...document.querySelectorAll('#source optgroup')].map((group) => ({
      label: group.label,
      values: [...group.querySelectorAll('option')].map((option) => option.value),
    })),
  }));
  check(addUi.buttons === 1 && addUi.addButton === 'Add', `single Add button (${JSON.stringify(addUi)})`);
  check(!addUi.hasImageButton && !addUi.hasVoxelButton && addUi.hasHiddenInputs,
    'removed separate Image/Voxel buttons while keeping the hidden file inputs');
  check(addUi.options.some(([value, text]) => value === 'image:file' && /Image/.test(text)), 'Image is a dropdown option');
  const voxelGroup = addUi.groups.find((group) => group.label === 'Voxel');
  check(voxelGroup && voxelGroup.values.join(',') === 'voxel:file,voxel:blank',
    `Voxel category contains From file and Blank (${JSON.stringify(addUi.groups)})`);
  const blankUi = await page.evaluate(() => {
    const options = [...document.querySelectorAll('#source optgroup')]
      .find((group) => group.label === 'Voxel');
    return [...options.querySelectorAll('option')].map((option) => option.textContent);
  });
  check(blankUi[0] === 'From file…' && blankUi[1] === 'Blank', `Voxel option labels (${blankUi.join(',')})`);

  await page.select('#source', 'voxel:blank');
  await page.click('#add-object');
  await new Promise((resolve) => setTimeout(resolve, 500));
  const blankStudio = await page.evaluate(() => {
    const ed = window.__scene3d;
    const state = ed.voxelStudioState();
    const measure = ed.measure();
    const object = measure.objects.find((entry) => entry.id === state.objectId);
    return {
      state,
      object,
      entries: measure.render?.entries || [],
      objects: measure.objects.length,
      rowHidden: document.getElementById('voxel-edit-row').hidden,
    };
  });
  check(blankStudio.state.active && blankStudio.state.objectId !== 'railing', 'Blank adds a voxel and opens Voxel Studio');
  check(blankStudio.object?.kind === 'voxel' && blankStudio.object.voxel.dimensions.join('x') === '8x8x8'
    && blankStudio.object.voxel.cells === 0, `blank voxel is an empty 8x8x8 volume (${JSON.stringify(blankStudio.object?.voxel)})`);
  check(blankStudio.entries.length === 1 && blankStudio.entries[0] === blankStudio.state.objectId,
    `blank studio isolates the new volume (${JSON.stringify(blankStudio.entries)})`);

  await page.mouse.move(640, 430);
  await new Promise((resolve) => setTimeout(resolve, 150));
  const emptyHover = await page.evaluate(() => window.__scene3d.voxelStudioState().hover);
  check(emptyHover?.cell && emptyHover?.empty === true, `empty grid exposes a virtual placement hit (${JSON.stringify(emptyHover)})`);
  await page.mouse.click(640, 430);
  await new Promise((resolve) => setTimeout(resolve, 300));
  const blankAfterPlace = await page.evaluate(async () => {
    const ed = window.__scene3d;
    const snap = await ed.sceneSnapshot();
    const doc = snap.doc || snap.scene || snap;
    const object = doc.objects.find((entry) => entry.id === ed.voxelStudioState().objectId);
    return { cells: object.voxel.cells.length, dims: object.voxel.dimensions, palette: object.voxel.palette.length };
  });
  check(blankAfterPlace.cells === 1 && blankAfterPlace.palette >= 4, 'brush places the first cell into a blank voxel');
  await page.screenshot({ path: join(OUT, 'blank-studio.png'), timeout: 20_000 });

  await page.click('#voxel-done');
  await new Promise((resolve) => setTimeout(resolve, 450));
  const blankExit = await page.evaluate(() => {
    const ed = window.__scene3d;
    const row = document.getElementById('voxel-edit-row');
    return {
      active: ed.voxelStudioState().active,
      selected: ed.measure().selected?.id || null,
      rowHidden: row.hidden,
      rowText: document.getElementById('voxel-edit-button').textContent,
      entries: (ed.measure().render?.entries || []).length,
      objects: ed.measure().objects.length,
    };
  });
  check(!blankExit.active && blankExit.objects === 7 && blankExit.entries === 7,
    `blank edit returns to the seven-object scene (${JSON.stringify(blankExit)})`);
  check(!blankExit.rowHidden && blankExit.rowText.includes('Edit Voxel'),
    'voxel inspector exposes Edit Voxel after leaving the studio');
  await page.click('#voxel-edit-button');
  await new Promise((resolve) => setTimeout(resolve, 400));
  const blankReopen = await page.evaluate(() => window.__scene3d.voxelStudioState());
  check(blankReopen.active && blankReopen.objectId === blankExit.selected, 'Edit Voxel button reopens the studio');
  await page.click('#voxel-done');
  await new Promise((resolve) => setTimeout(resolve, 300));

  // Right-click object context menu works regardless of the active mouse tool.
  await page.evaluate(() => window.__scene3d.setMouseMode('edit'));
  await page.click(`.object[data-id="${blankExit.selected}"] .row-hit`, { button: 'right' });
  await new Promise((resolve) => setTimeout(resolve, 150));
  const blankMenu = await page.evaluate(() => ({
    hidden: document.getElementById('object-context-menu').hidden,
    actions: [...document.querySelectorAll('#object-context-menu button')].map((button) => button.dataset.contextAction),
  }));
  check(!blankMenu.hidden && blankMenu.actions.includes('edit-voxel')
    && blankMenu.actions.includes('duplicate') && blankMenu.actions.includes('delete')
    && blankMenu.actions.includes('rename') && blankMenu.actions.includes('visibility')
    && !blankMenu.actions.includes('add-object'),
  `object context menu offers edit/duplicate/delete and helpers, without world-only Add object (${JSON.stringify(blankMenu)})`);
  await page.click('#object-context-menu [data-context-action="edit-voxel"]');
  await new Promise((resolve) => setTimeout(resolve, 400));
  const menuStudio = await page.evaluate(() => window.__scene3d.voxelStudioState());
  check(menuStudio.active && menuStudio.objectId === blankExit.selected,
    'context-menu Edit Voxel reopens the voxel regardless of mouse tool');
  // The earlier brush test left one starter cell; undo it so wall-fill counts
  // below measure only the fill operation.
  await page.keyboard.down('Control');
  await page.keyboard.press('KeyZ');
  await page.keyboard.up('Control');
  await new Promise((resolve) => setTimeout(resolve, 200));
  const reopenedCells = await page.evaluate(async () => {
    const ed = window.__scene3d;
    const snap = await ed.sceneSnapshot();
    const doc = snap.doc || snap.scene || snap;
    return doc.objects.find((entry) => entry.id === ed.voxelStudioState().objectId).voxel.cells.length;
  });
  check(reopenedCells === 0, `undo in reopened studio returns the blank volume to empty (${reopenedCells})`);

  // Selection fill modes on the 8×8×8 blank volume: solid, all walls, chosen walls.
  const fillResult = async (options) => page.evaluate(async (fillOptions) => {
    const ed = window.__scene3d;
    ed.voxelStudioSetTool('select');
    ed.voxelStudioAction('selectAll');
    ed.voxelStudioSetOptions(fillOptions);
    ed.voxelStudioAction('fill');
    await new Promise((resolve) => setTimeout(resolve, 80));
    const snap = await ed.sceneSnapshot();
    const doc = snap.doc || snap.scene || snap;
    const object = doc.objects.find((entry) => entry.id === ed.voxelStudioState().objectId);
    return {
      cells: object.voxel.cells.length,
      ys: [...new Set(object.voxel.cells.map((cell) => cell.y))],
      xs: [...new Set(object.voxel.cells.map((cell) => cell.x))],
      zs: [...new Set(object.voxel.cells.map((cell) => cell.z))],
    };
  }, options);
  const undoStudio = async () => {
    await page.evaluate(() => window.__scene3d.voxelStudioAction('clearSelection'));
    await page.keyboard.down('Control');
    await page.keyboard.press('KeyZ');
    await page.keyboard.up('Control');
    await new Promise((resolve) => setTimeout(resolve, 200));
  };
  const solidFill = await fillResult({ fillMode: 'solid' });
  check(solidFill.cells === 512 && solidFill.ys.length === 8, `selection solid fill = 512 cells (${JSON.stringify(solidFill)})`);
  await undoStudio();
  const wallFill = await fillResult({ fillMode: 'walls' });
  check(wallFill.cells === 296, `selection all-walls fill = 296 shell cells (${JSON.stringify(wallFill)})`);
  await undoStudio();
  const topWallFill = await fillResult({ fillMode: 'custom', fillWalls: { '-x': false, '+x': false, '-y': false, '+y': true, '-z': false, '+z': false } });
  check(topWallFill.cells === 64 && topWallFill.ys.length === 1 && topWallFill.ys[0] === 7,
    `selection chosen +Y wall fill = 64 cells at y=7 (${JSON.stringify(topWallFill)})`);
  await undoStudio();
  const cornerWallFill = await fillResult({ fillMode: 'custom', fillWalls: { '-x': true, '+x': false, '-y': false, '+y': false, '-z': false, '+z': true } });
  check(cornerWallFill.cells === 120, `selection two chosen walls fill = 120 union cells (${JSON.stringify(cornerWallFill)})`);
  await undoStudio();

  // Bounds settings on the blank volume: manual size, minimum floor, undo/redo
  // and fixed-size persistence.
  const openBoundsPopover = async () => {
    await page.click('#voxel-bounds-settings');
    await page.waitForFunction(() => !document.getElementById('voxel-bounds-popover').hidden, { timeout: 5_000 });
  };
  const openViewPopover = async () => {
    const open = await page.evaluate(() => !document.getElementById('voxel-view-popover').hidden);
    if (open) return;
    await page.click('#voxel-view-settings');
    await page.waitForFunction(() => !document.getElementById('voxel-view-popover').hidden, { timeout: 5_000 });
  };
  const applyBoundsPopover = async ({ size, min, autoGrow, anchors, infiniteWalls, screenshot } = {}) => {
    if (infiniteWalls != null) await page.$eval('#voxel-bounds-infinite-walls', (el, checked) => { el.checked = checked; }, infiniteWalls);
    if (anchors) {
      for (let i = 0; i < 3; i++) {
        const axis = 'xyz'[i];
        await page.click(`[data-bounds-anchor-axis="${axis}"][data-bounds-anchor="${anchors[i]}"]`);
      }
    }
    if (size) {
      const ids = ['voxel-bounds-width', 'voxel-bounds-height', 'voxel-bounds-depth'];
      for (let i = 0; i < 3; i++) await page.$eval(`#${ids[i]}`, (el, value) => { el.value = String(value); }, size[i]);
    }
    if (min) {
      const ids = ['voxel-bounds-min-x', 'voxel-bounds-min-y', 'voxel-bounds-min-z'];
      for (let i = 0; i < 3; i++) await page.$eval(`#${ids[i]}`, (el, value) => { el.value = String(value); }, min[i]);
    }
    if (autoGrow != null) await page.$eval('#voxel-bounds-auto-grow', (el, checked) => { el.checked = checked; el.dispatchEvent(new Event('change', { bubbles: true })); }, autoGrow);
    if (screenshot) await page.screenshot({ path: join(OUT, screenshot), timeout: 20_000 });
    await page.click('#voxel-bounds-apply');
    await page.waitForFunction(() => document.getElementById('voxel-bounds-popover').hidden, { timeout: 5_000 });
  };
  const boundsState = async () => page.evaluate(async () => {
    const ed = window.__scene3d;
    const state = ed.voxelStudioState().bounds;
    const snap = await ed.sceneSnapshot();
    const doc = snap.doc || snap.scene || snap;
    const object = doc.objects.find((entry) => entry.id === ed.voxelStudioState().objectId);
    return {
      state,
      docAutoGrow: object?.autoGrow,
      docMin: object?.minDimensions,
      docAnchors: object?.boundsAnchors,
      docInfiniteWalls: object?.infiniteWalls,
      studioBoundary: ed.voxelStudioState().boundaryMode,
      dims: object?.voxel?.dimensions,
    };
  });
  const projectVoxelLocal = async (point) => page.evaluate(async (local) => {
    const ed = window.__scene3d;
    const objectId = ed.voxelStudioState().objectId;
    const snap = await ed.sceneSnapshot();
    const doc = snap.doc || snap.scene || snap;
    const object = doc.objects.find((entry) => entry.id === objectId);
    const m = object.matrix;
    const wx = m[0] * local[0] + m[4] * local[1] + m[8] * local[2] + m[12];
    const wy = m[1] * local[0] + m[5] * local[1] + m[9] * local[2] + m[13];
    const wz = m[2] * local[0] + m[6] * local[1] + m[10] * local[2] + m[14];
    const rect = document.getElementById('view').getBoundingClientRect();
    const measure = ed.measure();
    const projected = ed.project(wx, wy, wz);
    if (!projected) return null;
    return {
      x: rect.left + projected[0] * rect.width / measure.render.width,
      y: rect.top + projected[1] * rect.height / measure.render.height,
    };
  }, point);
  const boundsWorld = async () => page.evaluate(async () => {
    const ed = window.__scene3d;
    const snap = await ed.sceneSnapshot();
    const doc = snap.doc || snap.scene || snap;
    const object = doc.objects.find((entry) => entry.id === ed.voxelStudioState().objectId);
    const matrix = object?.matrix || [];
    const translation = [matrix[12] || 0, matrix[13] || 0, matrix[14] || 0];
    const dims = (object?.voxel?.dimensions || [1, 1, 1]).slice();
    const cell = Number(object?.voxel?.cellSize) || 1;
    return {
      dims,
      anchors: object?.boundsAnchors,
      bounds: [0, 1, 2].map((axis) => ({
        min: translation[axis] - dims[axis] * cell / 2,
        max: translation[axis] + dims[axis] * cell / 2,
      })),
    };
  });
  await openBoundsPopover();
  await applyBoundsPopover({ size: [10, 12, 8], min: [4, 4, 4], autoGrow: true });
  const resizedBlank = await boundsState();
  check(resizedBlank.state.dimensions.join('x') === '10x12x8'
    && resizedBlank.state.minDimensions.join(',') === '4,4,4'
    && resizedBlank.docAutoGrow === true && resizedBlank.docMin?.join(',') === '4,4,4',
  `manual bounds resize stores size, minimum and auto-grow in scene.json (${JSON.stringify(resizedBlank)})`);
  await page.keyboard.down('Control');
  await page.keyboard.press('KeyZ');
  await page.keyboard.up('Control');
  await new Promise((resolve) => setTimeout(resolve, 220));
  const boundsUndone = await boundsState();
  check(boundsUndone.state.dimensions.join('x') === '8x8x8'
    && boundsUndone.state.minDimensions.join(',') === '1,1,1',
  `undo restores the previous bounds settings (${JSON.stringify(boundsUndone.state)})`);
  await page.keyboard.down('Control');
  await page.keyboard.down('Shift');
  await page.keyboard.press('KeyZ');
  await page.keyboard.up('Shift');
  await page.keyboard.up('Control');
  await new Promise((resolve) => setTimeout(resolve, 220));
  const boundsRedone = await boundsState();
  check(boundsRedone.state.dimensions.join('x') === '10x12x8'
    && boundsRedone.state.minDimensions.join(',') === '4,4,4',
  'redo restores the resized bounds');
  await openBoundsPopover();
  await applyBoundsPopover({ size: [2, 2, 2], min: [4, 4, 4], autoGrow: true });
  const flooredBlank = await boundsState();
  check(flooredBlank.state.dimensions.join('x') === '4x4x4',
    `manual size below the minimum clamps to the minimum (${JSON.stringify(flooredBlank.state)})`);
  await openBoundsPopover();
  await applyBoundsPopover({ size: [6, 6, 6], min: [2, 2, 2], autoGrow: false });
  const fixedBlank = await boundsState();
  check(fixedBlank.state.dimensions.join('x') === '6x6x6'
    && fixedBlank.state.autoGrow === false && fixedBlank.docAutoGrow === false,
  'manual bounds can be fixed size with auto-grow disabled');
  await openBoundsPopover();
  await applyBoundsPopover({ size: [8, 8, 8], min: [1, 1, 1], autoGrow: true });
  const restoredBlank = await boundsState();
  check(restoredBlank.state.dimensions.join('x') === '8x8x8'
    && restoredBlank.state.minDimensions.join(',') === '1,1,1'
    && restoredBlank.state.autoGrow === true,
  'bounds settings restore the 8x8x8 growable blank volume');

  // Per-side anchors: resizing with -X fixed keeps the world-space min side
  // in place while +X grows; +X fixed then keeps that max side in place when
  // shrinking back. Anchors round-trip through scene.json and undo/redo.
  const anchorBase = await boundsWorld();
  await openBoundsPopover();
  await applyBoundsPopover({
    size: [12, 8, 8],
    anchors: ['min', 'center', 'center'],
    screenshot: 'bounds-anchors.png',
  });
  const anchorMinWorld = await boundsWorld();
  check(anchorMinWorld.dims.join('x') === '12x8x8'
    && anchorMinWorld.anchors?.join(',') === 'min,center,center'
    && Math.abs(anchorMinWorld.bounds[0].min - anchorBase.bounds[0].min) < 1e-4
    && Math.abs(anchorMinWorld.bounds[0].max - (anchorBase.bounds[0].max + 4)) < 1e-4
    && Math.abs(anchorMinWorld.bounds[1].min - anchorBase.bounds[1].min) < 1e-4
    && Math.abs(anchorMinWorld.bounds[2].max - anchorBase.bounds[2].max) < 1e-4,
  `-X fixed grows only the +X side and persists boundsAnchors (${JSON.stringify({ anchorBase, anchorMinWorld })})`);
  await openBoundsPopover();
  await applyBoundsPopover({ size: [8, 8, 8], anchors: ['max', 'center', 'center'] });
  const anchorMaxWorld = await boundsWorld();
  check(anchorMaxWorld.dims.join('x') === '8x8x8'
    && anchorMaxWorld.anchors?.join(',') === 'max,center,center'
    && Math.abs(anchorMaxWorld.bounds[0].max - anchorMinWorld.bounds[0].max) < 1e-4
    && Math.abs(anchorMaxWorld.bounds[0].min - (anchorMinWorld.bounds[0].min + 4)) < 1e-4,
  `+X fixed shrinks only the -X side (${JSON.stringify(anchorMaxWorld)})`);
  await page.keyboard.down('Control');
  await page.keyboard.press('KeyZ');
  await page.keyboard.up('Control');
  await new Promise((resolve) => setTimeout(resolve, 240));
  const anchorUndone = await boundsWorld();
  check(anchorUndone.dims.join('x') === '12x8x8' && anchorUndone.anchors?.join(',') === 'min,center,center'
    && Math.abs(anchorUndone.bounds[0].min - anchorBase.bounds[0].min) < 1e-4,
  'undo restores the anchored bounds and fixed side');
  await page.keyboard.down('Control');
  await page.keyboard.press('KeyZ');
  await page.keyboard.up('Control');
  await new Promise((resolve) => setTimeout(resolve, 240));
  const anchorBaseRestored = await boundsWorld();
  check(anchorBaseRestored.dims.join('x') === '8x8x8'
    && anchorBaseRestored.anchors?.join(',') === 'center,center,center',
  'second undo restores center anchors and the original size');

  // Infinite boundary walls: start a stroke on the inside wall, then drag to a
  // point whose local ray lands outside the original box on that same plane.
  // The locked wall keeps the face axis fixed while lateral dimensions grow.
  const setupInfiniteBrush = async () => {
    await page.evaluate(() => {
      const ed = window.__scene3d;
      ed.voxelStudioSetTool('brush');
      ed.voxelStudioSetShape('cube');
      ed.voxelStudioSetOptions({
        brushMode: 'place',
        brushShape: 'cube',
        brushRadius: 0,
        brushPlacement: 'moving',
        brushSpeed: 5,
      });
    });
  };
  const chooseWallDrag = async () => {
    const center = await projectVoxelLocal([0, 0, 0]);
    await page.mouse.move(center.x, center.y);
    await new Promise((resolve) => setTimeout(resolve, 150));
    const hover = await page.evaluate(() => window.__scene3d.voxelStudioState().hover);
    if (!hover?.boundaryFace) return null;
    const { axis, outward } = hover.boundaryFace;
    const dims = await page.evaluate(() => window.__scene3d.voxelStudioState().bounds.dimensions);
    const plane = outward > 0 ? dims[axis] / 2 : -dims[axis] / 2;
    const startLocal = [0, 0, 0];
    startLocal[axis] = plane;
    const others = [0, 1, 2].filter((entry) => entry !== axis);
    let endLocal = null;
    let endScreen = null;
    for (const otherAxis of others) {
      for (const sign of [1, -1]) {
        const candidate = [0, 0, 0];
        candidate[axis] = plane;
        candidate[otherAxis] = sign * (dims[otherAxis] / 2 + 2);
        const screen = await projectVoxelLocal(candidate);
        if (screen && screen.x > 80 && screen.x < 1200 && screen.y > 120 && screen.y < 720) {
          endLocal = candidate;
          endScreen = screen;
          break;
        }
      }
      if (endScreen) break;
    }
    const startScreen = await projectVoxelLocal(startLocal);
    return { axis, outward, dims, startLocal, endLocal, startScreen, endScreen };
  };
  await setupInfiniteBrush();
  await page.evaluate(() => window.__scene3d.voxelStudioSetBoundaryMode('inside'));
  const insideDrag = await chooseWallDrag();
  check(Boolean(insideDrag?.endScreen),
    `inside-mode infinite wall probe finds a visible out-of-bounds point (${JSON.stringify(insideDrag)})`);
  if (insideDrag?.endScreen) {
    await page.mouse.move(insideDrag.startScreen.x, insideDrag.startScreen.y);
    await page.mouse.down();
    await new Promise((resolve) => setTimeout(resolve, 90));
    await page.mouse.move(insideDrag.endScreen.x, insideDrag.endScreen.y);
    await new Promise((resolve) => setTimeout(resolve, 180));
    await page.mouse.up();
    await new Promise((resolve) => setTimeout(resolve, 240));
    const infiniteInside = await boundsState();
    const lateralAxis = [0, 1, 2].find((axis) => axis !== insideDrag.axis);
    await page.screenshot({ path: join(OUT, 'infinite-walls.png'), timeout: 20_000 });
    check(infiniteInside.dims[lateralAxis] > insideDrag.dims[lateralAxis]
      && infiniteInside.dims[insideDrag.axis] === insideDrag.dims[insideDrag.axis]
      && infiniteInside.docInfiniteWalls === true
      && infiniteInside.state.infiniteWalls === true,
    `infinite inside wall grows laterally on the started plane (${JSON.stringify({ before: insideDrag.dims, after: infiniteInside.dims })})`);
    await page.keyboard.down('Control');
    await page.keyboard.press('KeyZ');
    await page.keyboard.up('Control');
    await new Promise((resolve) => setTimeout(resolve, 240));
    const insideUndone = await boundsState();
    check(insideUndone.dims.join('x') === '8x8x8' && insideUndone.docInfiniteWalls === true,
      'one undo restores the blank volume after the infinite-wall stroke');

    // Toggle infinite walls off from the topbar: finite walls stop the same
    // out-of-bounds drag without growing the volume, and the bounds checkbox
    // reflects the same state.
    await openViewPopover();
    await page.click('#voxel-infinite-walls');
    await new Promise((resolve) => setTimeout(resolve, 180));
    const offTogglePressed = await page.evaluate(() => document.getElementById('voxel-infinite-walls').getAttribute('aria-pressed'));
    const offBounds = await boundsState();
    check(offTogglePressed === 'false'
      && offBounds.state.infiniteWalls === false && offBounds.docInfiniteWalls === false
      && offBounds.state.autoGrow === true && offBounds.state.minDimensions.join(',') === '1,1,1'
      && offBounds.state.anchors.join(',') === 'center,center,center',
    `topbar Infinite toggle persists off without disturbing other bounds fields (${JSON.stringify(offBounds.state)})`);
    await openBoundsPopover();
    const offCheckbox = await page.evaluate(() => document.getElementById('voxel-bounds-infinite-walls').checked);
    check(offCheckbox === false, 'Bounds checkbox reflects the topbar Infinite toggle');
    await page.click('#voxel-bounds-cancel');
    const finiteDrag = await chooseWallDrag();
    if (finiteDrag?.endScreen) {
      await page.mouse.move(finiteDrag.startScreen.x, finiteDrag.startScreen.y);
      await page.mouse.down();
      await page.mouse.move(finiteDrag.endScreen.x, finiteDrag.endScreen.y);
      await new Promise((resolve) => setTimeout(resolve, 140));
      await page.mouse.up();
      await new Promise((resolve) => setTimeout(resolve, 220));
      const finiteResult = await boundsState();
      check(finiteResult.dims.join('x') === '8x8x8',
        `with Infinite walls off the same drag cannot leave the finite volume (${finiteResult.dims.join('x')})`);
      await page.keyboard.down('Control');
      await page.keyboard.press('KeyZ');
      await page.keyboard.up('Control');
      await new Promise((resolve) => setTimeout(resolve, 220));
    }
    await page.keyboard.down('Control');
    await page.keyboard.press('KeyZ');
    await page.keyboard.up('Control');
    await new Promise((resolve) => setTimeout(resolve, 240));
    const toggleUndone = await boundsState();
    check(toggleUndone.state.infiniteWalls === true && toggleUndone.docInfiniteWalls === true,
      'undo restores Infinite walls after toggling it off');
    // The Bounds checkbox path also applies through Apply and syncs the topbar.
    await openBoundsPopover();
    await applyBoundsPopover({ infiniteWalls: false });
    const boundsOffPressed = await page.evaluate(() => document.getElementById('voxel-infinite-walls').getAttribute('aria-pressed'));
    check(boundsOffPressed === 'false', 'Bounds Apply syncs the topbar Infinite toggle');
    await page.keyboard.down('Control');
    await page.keyboard.press('KeyZ');
    await page.keyboard.up('Control');
    await new Promise((resolve) => setTimeout(resolve, 220));

    // Outside boundary mode uses the same locked-plane rule from the outside
    // wall layer while still growing out of bounds.
    await page.evaluate(() => window.__scene3d.voxelStudioSetBoundaryMode('outside'));
    const outsideDrag = await chooseWallDrag();
    check(Boolean(outsideDrag?.endScreen),
      `outside-mode infinite wall probe finds a visible out-of-bounds point`);
    if (outsideDrag?.endScreen) {
      await page.mouse.move(outsideDrag.startScreen.x, outsideDrag.startScreen.y);
      await page.mouse.down();
      await page.mouse.move(outsideDrag.endScreen.x, outsideDrag.endScreen.y);
      await new Promise((resolve) => setTimeout(resolve, 160));
      await page.mouse.up();
      await new Promise((resolve) => setTimeout(resolve, 240));
      const infiniteOutside = await boundsState();
      check(infiniteOutside.dims.some((value) => value > 8)
        && infiniteOutside.studioBoundary === 'outside',
      `infinite outside wall also grows past the original box (${infiniteOutside.dims.join('x')})`);
      await page.keyboard.down('Control');
      await page.keyboard.press('KeyZ');
      await page.keyboard.up('Control');
      await new Promise((resolve) => setTimeout(resolve, 220));
    }
    await page.evaluate(() => window.__scene3d.voxelStudioSetBoundaryMode('inside'));

    // Infinite walls must only lock strokes that start on a boundary wall.
    // Painting on occupied solid faces has to keep raycasting the surface
    // under the pointer; previously the stroke started on a solid face stayed
    // glued to that face's axis plane until Infinite walls was switched off.
    await page.evaluate(() => {
      const ed = window.__scene3d;
      ed.voxelStudioSetTool('select');
      ed.voxelStudioAction('selectAll');
      ed.voxelStudioSetOptions({ fillMode: 'solid' });
      ed.voxelStudioAction('fill');
    });
    await new Promise((resolve) => setTimeout(resolve, 450));
    const solidFaces = [];
    for (const local of [[0, 4, 0], [0, -4, 0], [4, 0, 0], [-4, 0, 0], [0, 0, 4], [0, 0, -4]]) {
      const screen = await projectVoxelLocal(local);
      if (!screen) continue;
      await page.mouse.move(screen.x, screen.y);
      await new Promise((resolve) => setTimeout(resolve, 100));
      const hover = await page.evaluate(() => window.__scene3d.voxelStudioState().hover);
      if (!hover || hover.empty || !hover.normal) continue;
      const axis = hover.normal.findIndex((value) => Math.abs(value) > 0.5);
      if (axis >= 0 && !solidFaces.some((entry) => entry.axis === axis)) {
        solidFaces.push({ axis, screen, hover });
      }
    }
    let solidTargetOk = false;
    let solidDuring = null;
    if (solidFaces.length >= 2) {
      await page.evaluate(() => window.__scene3d.voxelStudioSetTool('paint'));
      const start = solidFaces[0];
      const end = solidFaces[1];
      const endAxis = end.hover.normal.findIndex((value) => Math.abs(value) > 0.5);
      await page.mouse.move(start.screen.x, start.screen.y);
      await page.mouse.down();
      await new Promise((resolve) => setTimeout(resolve, 110));
      await page.mouse.move(end.screen.x, end.screen.y, { steps: 8 });
      await new Promise((resolve) => setTimeout(resolve, 180));
      solidDuring = await page.evaluate(() => window.__scene3d.voxelStudioState().hover);
      await page.mouse.up();
      await new Promise((resolve) => setTimeout(resolve, 220));
      const duringAxis = solidDuring?.normal?.findIndex((value) => Math.abs(value) > 0.5) ?? -1;
      solidTargetOk = Boolean(solidDuring && !solidDuring.empty && !solidDuring.infinite
        && duringAxis === endAxis);
    }
    await page.keyboard.down('Control');
    await page.keyboard.press('KeyZ');
    await page.keyboard.up('Control');
    await new Promise((resolve) => setTimeout(resolve, 240));
    check(solidTargetOk,
      `painting on solid faces follows the hovered surface instead of locking to the started axis plane (${JSON.stringify({ faces: solidFaces.map((entry) => entry.axis), during: solidDuring })})`);
  }
  await page.click('#voxel-done');
  await new Promise((resolve) => setTimeout(resolve, 400));

  // Duplicate/Delete context actions work for every object kind and undo as one step.
  await page.evaluate(() => window.__scene3d.setMouseMode('select'));
  await page.click('.object[data-id="railing"] .row-hit', { button: 'right' });
  await new Promise((resolve) => setTimeout(resolve, 120));
  await page.click('#object-context-menu [data-context-action="duplicate"]');
  await new Promise((resolve) => setTimeout(resolve, 350));
  const duplicated = await page.evaluate(() => ({
    count: window.__scene3d.measure().objects.length,
    selected: window.__scene3d.measure().selected?.id || null,
    names: window.__scene3d.measure().objects.map((entry) => entry.name),
  }));
  check(duplicated.count === 8 && duplicated.selected && duplicated.selected !== 'railing'
    && duplicated.names.some((name) => name.startsWith('Voxel railing')),
  `context Duplicate adds one selected copy (${JSON.stringify(duplicated)})`);
  await page.keyboard.down('Control');
  await page.keyboard.press('KeyZ');
  await page.keyboard.up('Control');
  await new Promise((resolve) => setTimeout(resolve, 300));
  check((await page.evaluate(() => window.__scene3d.measure().objects.length)) === 7, 'undo removes the duplicated object');

  await page.click('.object[data-id="actor"] .row-hit', { button: 'right' });
  await new Promise((resolve) => setTimeout(resolve, 120));
  const actorMenu = await page.evaluate(() => [...document.querySelectorAll('#object-context-menu button')].map((button) => button.dataset.contextAction));
  check(!actorMenu.includes('edit-voxel') && actorMenu.includes('duplicate') && actorMenu.includes('delete'),
    `non-voxel context menu omits Edit Voxel (${actorMenu.join(',')})`);
  await page.keyboard.press('Escape');
  await new Promise((resolve) => setTimeout(resolve, 100));
  check(await page.evaluate(() => document.getElementById('object-context-menu').hidden), 'Escape closes the context menu');
  await page.click('.object[data-id="actor"] .row-hit', { button: 'right' });
  await new Promise((resolve) => setTimeout(resolve, 120));
  await page.click('#object-context-menu [data-context-action="delete"]');
  await new Promise((resolve) => setTimeout(resolve, 300));
  check((await page.evaluate(() => window.__scene3d.measure().objects.length)) === 6, 'context Delete removes the object');
  await page.keyboard.down('Control');
  await page.keyboard.press('KeyZ');
  await page.keyboard.up('Control');
  await new Promise((resolve) => setTimeout(resolve, 300));
  check((await page.evaluate(() => window.__scene3d.measure().objects.length)) === 7, 'undo restores the deleted object');
  await page.keyboard.down('Control');
  await page.keyboard.press('KeyD');
  await page.keyboard.up('Control');
  await new Promise((resolve) => setTimeout(resolve, 300));
  check((await page.evaluate(() => window.__scene3d.measure().objects.length)) === 8, 'Ctrl+D duplicates the selection');
  await page.keyboard.down('Control');
  await page.keyboard.press('KeyZ');
  await page.keyboard.up('Control');
  await new Promise((resolve) => setTimeout(resolve, 300));

  // Bounded large-volume edit measurement (4096 solid cells).
  const perf = await page.evaluate(async () => {
    const ed = window.__scene3d;
    const blank = ed.addBlankVoxel({ dimensions: [16, 16, 16], name: 'Perf probe' });
    await new Promise((resolve) => setTimeout(resolve, 150));
    ed.voxelStudioSetTool('select');
    ed.voxelStudioAction('selectAll');
    ed.voxelStudioSetOptions({ fillMode: 'solid' });
    const fillStart = performance.now();
    ed.voxelStudioAction('fill');
    const fillMs = performance.now() - fillStart;
    await new Promise((resolve) => setTimeout(resolve, 100));
    ed.voxelStudioAction('clearSelection');
    ed.voxelStudioSetTool('brush');
    ed.voxelStudioSetShape('cube');
    ed.voxelStudioSetOptions({ brushMode: 'place', brushShape: 'cube' });
    await new Promise((resolve) => setTimeout(resolve, 150));
    const canvas = document.getElementById('view');
    const downStart = performance.now();
    canvas.dispatchEvent(new PointerEvent('pointerdown', { clientX: 640, clientY: 400, button: 0, pointerId: 1, bubbles: true }));
    const downMs = performance.now() - downStart;
    const upStart = performance.now();
    canvas.dispatchEvent(new PointerEvent('pointerup', { clientX: 640, clientY: 400, button: 0, pointerId: 1, bubbles: true }));
    const upMs = performance.now() - upStart;
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const state = ed.voxelStudioState();
    const snap = await ed.sceneSnapshot();
    const doc = snap.doc || snap.scene || snap;
    const object = doc.objects.find((entry) => entry.id === state.objectId);
    const cells = object.voxel.cells.length;
    ed.exitVoxelStudio();
    await new Promise((resolve) => setTimeout(resolve, 100));
    ed.remove(blank.id);
    await new Promise((resolve) => setTimeout(resolve, 100));
    return { cells, fillMs, downMs, upMs, studio: state.active };
  });
  metrics.largeVolume = {
    cells: perf.cells,
    fillMs: Math.round(perf.fillMs * 10) / 10,
    editDownMs: Math.round(perf.downMs * 10) / 10,
    editUpMs: Math.round(perf.upMs * 10) / 10,
  };
  check(perf.cells >= 4096 && perf.downMs < 250 && perf.upMs < 250,
    `large-volume edit stays bounded (${JSON.stringify(metrics.largeVolume)})`);

  // World-view right-click uses the same object context menu and adds a
  // hover-expanded Add object submenu mirroring the sidebar Add dropdown.
  await page.evaluate(async (url) => {
    const ed = window.__scene3d;
    await ed.loadSceneFromUrl(url);
    await new Promise((resolve) => setTimeout(resolve, 450));
    ed.setRendererMode('webgl2');
    await new Promise((resolve) => setTimeout(resolve, 500));
  }, `${server.url}/demos/slice/scene.json`);
  const worldPoint = await page.evaluate(() => {
    const ed = window.__scene3d;
    const rect = document.getElementById('view').getBoundingClientRect();
    const m = ed.measure();
    const p = ed.project(56, 12, 0);
    return { x: rect.left + p[0] * rect.width / m.render.width, y: rect.top + p[1] * rect.height / m.render.height };
  });
  await page.mouse.click(worldPoint.x, worldPoint.y, { button: 'right' });
  await new Promise((resolve) => setTimeout(resolve, 400));
  const worldMenu = await page.evaluate(() => ({
    hidden: document.getElementById('object-context-menu').hidden,
    actions: [...document.querySelectorAll('#object-context-menu > button, #object-context-menu > .context-menu-item > button')]
      .map((button) => button.dataset.contextAction),
  }));
  check(!worldMenu.hidden && worldMenu.actions.includes('edit-voxel')
    && worldMenu.actions.includes('duplicate') && worldMenu.actions.includes('delete')
    && worldMenu.actions.includes('add-object'),
  `world right-click opens object actions plus Add object (${JSON.stringify(worldMenu)})`);
  await page.hover('#object-context-menu [data-context-action="add-object"]');
  await new Promise((resolve) => setTimeout(resolve, 220));
  const submenuState = await page.evaluate(() => {
    const menu = document.getElementById('object-context-menu');
    const submenu = menu.querySelector('.context-submenu');
    const sidebarOptions = [...document.querySelectorAll('#source option')].map((option) => [option.value, option.textContent]);
    const submenuOptions = [...submenu.querySelectorAll('button')].map((button) => [button.dataset.addSource, button.textContent]);
    const sidebarGroups = [...document.querySelectorAll('#source optgroup')].map((group) => group.label);
    const submenuGroups = [...submenu.querySelectorAll('.menu-group-label')].map((label) => label.textContent);
    return {
      hidden: submenu.hidden,
      rect: submenu.getBoundingClientRect().toJSON(),
      menuRect: menu.getBoundingClientRect().toJSON(),
      sidebarOptions,
      submenuOptions,
      sidebarGroups,
      submenuGroups,
    };
  });
  check(!submenuState.hidden, 'hovering Add object opens the add submenu');
  check(JSON.stringify(submenuState.submenuOptions) === JSON.stringify(submenuState.sidebarOptions)
    && JSON.stringify(submenuState.submenuGroups) === JSON.stringify(submenuState.sidebarGroups),
  'world Add object submenu exposes the exact sidebar Add options and groups');
  check(submenuState.rect.left >= 8 && submenuState.rect.right <= 1272
    && submenuState.rect.top >= 8 && submenuState.rect.bottom <= 792
    && (submenuState.rect.left >= submenuState.menuRect.right - 1
      || submenuState.rect.right <= submenuState.menuRect.left + 1),
  `Add object submenu stays next to the menu and inside the viewport (${JSON.stringify({ sub: submenuState.rect, menu: submenuState.menuRect })})`);
  const beforeWorldAdd = await page.evaluate(() => window.__scene3d.measure().objects.length);
  await page.click('#object-context-menu [data-add-source="voxel:blank"]');
  await new Promise((resolve) => setTimeout(resolve, 500));
  const worldAdded = await page.evaluate(() => ({
    studio: window.__scene3d.voxelStudioState(),
    objects: window.__scene3d.measure().objects.length,
    menuHidden: document.getElementById('object-context-menu').hidden,
  }));
  check(worldAdded.studio.active && worldAdded.objects === beforeWorldAdd + 1 && worldAdded.menuHidden,
    `Add object submenu Blank runs the same add action (${JSON.stringify(worldAdded)})`);
  const worldBlankId = worldAdded.studio.objectId;
  await page.click('#voxel-done');
  await new Promise((resolve) => setTimeout(resolve, 400));
  await page.evaluate((id) => window.__scene3d.remove(id), worldBlankId);
  await new Promise((resolve) => setTimeout(resolve, 250));

  await page.mouse.click(1210, 95, { button: 'right' });
  await new Promise((resolve) => setTimeout(resolve, 350));
  const emptyMenu = await page.evaluate(() => ({
    hidden: document.getElementById('object-context-menu').hidden,
    actions: [...document.querySelectorAll('#object-context-menu > button, #object-context-menu > .context-menu-item > button')]
      .map((button) => button.dataset.contextAction),
  }));
  check(!emptyMenu.hidden && emptyMenu.actions.length === 1 && emptyMenu.actions[0] === 'add-object',
    `empty world right-click offers only Add object (${JSON.stringify(emptyMenu)})`);
  await page.hover('#object-context-menu [data-context-action="add-object"]');
  await new Promise((resolve) => setTimeout(resolve, 200));
  const beforePlane = await page.evaluate(() => window.__scene3d.measure().objects.length);
  await page.click('#object-context-menu [data-add-source="primitive:plane"]');
  await new Promise((resolve) => setTimeout(resolve, 450));
  const afterPlane = await page.evaluate(() => ({
    objects: window.__scene3d.measure().objects.length,
    names: window.__scene3d.measure().objects.map((object) => object.name),
    menuHidden: document.getElementById('object-context-menu').hidden,
  }));
  check(afterPlane.objects === beforePlane + 1 && afterPlane.names.some((name) => name.startsWith('Plane')) && afterPlane.menuHidden,
    `world Add object submenu adds primitives (${JSON.stringify(afterPlane)})`);

  // Camera rows and world camera icons support right-click too.
  await page.click('.object.camera .row-hit', { button: 'right' });
  await new Promise((resolve) => setTimeout(resolve, 160));
  const cameraMenu = await page.evaluate(() => ({
    hidden: document.getElementById('object-context-menu').hidden,
    actions: [...document.querySelectorAll('#object-context-menu > button, #object-context-menu > .context-menu-item > button')]
      .map((button) => button.dataset.contextAction),
    cameras: window.__scene3d.measure().cameras.list.length,
  }));
  check(!cameraMenu.hidden && cameraMenu.actions.includes('camera-rename')
    && cameraMenu.actions.includes('camera-duplicate') && !cameraMenu.actions.includes('add-object'),
  `camera row context menu works and stays list-scoped (${JSON.stringify(cameraMenu)})`);
  await page.click('#object-context-menu [data-context-action="camera-duplicate"]');
  await new Promise((resolve) => setTimeout(resolve, 300));
  const camerasAfterDup = await page.evaluate(() => window.__scene3d.measure().cameras.list.length);
  check(camerasAfterDup === 2, `camera Duplicate adds a camera (${camerasAfterDup})`);
  await page.keyboard.down('Control');
  await page.keyboard.press('KeyZ');
  await page.keyboard.up('Control');
  await new Promise((resolve) => setTimeout(resolve, 250));
  check((await page.evaluate(() => window.__scene3d.measure().cameras.list.length)) === 1, 'undo removes the duplicated camera');
  const cameraWorldPoint = await page.evaluate(() => {
    const ed = window.__scene3d;
    const m = ed.measure();
    const screen = m.cameraDebug?.[0]?.screen;
    const rect = document.getElementById('view').getBoundingClientRect();
    return {
      x: rect.left + (screen?.[0] ?? 0) * rect.width / m.canvas[0],
      y: rect.top + (screen?.[1] ?? 0) * rect.height / m.canvas[1],
      screen,
    };
  });
  await page.mouse.click(cameraWorldPoint.x, cameraWorldPoint.y, { button: 'right' });
  await new Promise((resolve) => setTimeout(resolve, 350));
  const cameraWorldMenu = await page.evaluate(() => ({
    hidden: document.getElementById('object-context-menu').hidden,
    actions: [...document.querySelectorAll('#object-context-menu > button, #object-context-menu > .context-menu-item > button')]
      .map((button) => button.dataset.contextAction),
  }));
  check(!cameraWorldMenu.hidden && cameraWorldMenu.actions.includes('camera-duplicate')
    && cameraWorldMenu.actions.includes('add-object'),
  `right-clicking the world camera icon opens camera actions (${JSON.stringify(cameraWorldMenu)})`);
  await page.keyboard.press('Escape');
  await new Promise((resolve) => setTimeout(resolve, 100));

  // Empty right-click inside a large empty voxel's rectangular bounds must
  // offer Add object only, not the voxel's object actions.
  const emptyVoxel = await page.evaluate(async () => {
    const ed = window.__scene3d;
    const blank = ed.addBlankVoxel({ dimensions: [64, 64, 64], name: 'Empty bounds probe' });
    await new Promise((resolve) => setTimeout(resolve, 250));
    ed.exitVoxelStudio();
    await new Promise((resolve) => setTimeout(resolve, 300));
    ed.setMouseMode('select');
    ed.select?.(null);
    const m = ed.measure();
    const object = m.objects.find((entry) => entry.id === blank.id);
    const rect = document.getElementById('view').getBoundingClientRect();
    const p = ed.project(object.matrix[12], object.matrix[13], object.matrix[14]);
    return {
      id: blank.id,
      x: rect.left + p[0] * rect.width / m.render.width,
      y: rect.top + p[1] * rect.height / m.render.height,
    };
  });
  // Close the inspector left open by the blank's selection so the point is on
  // the canvas rather than over the right-hand panel.
  await page.keyboard.press('Escape');
  await new Promise((resolve) => setTimeout(resolve, 150));
  await page.mouse.click(emptyVoxel.x, emptyVoxel.y, { button: 'right' });
  await new Promise((resolve) => setTimeout(resolve, 400));
  const emptyBoundsMenu = await page.evaluate(() => ({
    hidden: document.getElementById('object-context-menu').hidden,
    actions: [...document.querySelectorAll('#object-context-menu > button, #object-context-menu > .context-menu-item > button')]
      .map((button) => button.dataset.contextAction),
  }));
  check(!emptyBoundsMenu.hidden && emptyBoundsMenu.actions.length === 1 && emptyBoundsMenu.actions[0] === 'add-object',
    `empty space inside a voxel bounding box still offers Add object only (${JSON.stringify(emptyBoundsMenu)})`);
  await page.keyboard.press('Escape');
  await new Promise((resolve) => setTimeout(resolve, 100));
  await page.evaluate((id) => window.__scene3d.remove(id), emptyVoxel.id);
  await new Promise((resolve) => setTimeout(resolve, 200));

  // Boundary drawing controls: per-object inside/outside/none mode stored in
  // scene.json. Virtual boundary hits exist only when the ray misses every
  // occupied cell; occupied faces keep the normal voxel raycast path.
  const boundarySetup = await page.evaluate(async () => {
    const ed = window.__scene3d;
    if (ed.voxelStudioState().active) ed.exitVoxelStudio();
    const blank = ed.addBlankVoxel({ dimensions: [8, 8, 8], name: 'Boundary probe' });
    await new Promise((resolve) => setTimeout(resolve, 400));
    const measured = ed.measure();
    const object = measured.objects.find((entry) => entry.id === blank.id);
    return {
      id: blank.id,
      api: ed.voxelStudioState(),
      buttons: [...document.querySelectorAll('[data-voxel-boundary]')].map((button) => ({
        mode: button.dataset.voxelBoundary,
        label: button.textContent.trim(),
        pressed: button.getAttribute('aria-pressed'),
      })),
      dimensions: object.voxel.dimensions.slice(),
      cells: object.voxel.cells,
      position: [object.matrix[12], object.matrix[13], object.matrix[14]],
      boundaryMode: object.boundaryMode,
      boundaryWallsFirst: object.boundaryWallsFirst,
      wallsFirstPressed: document.getElementById('voxel-boundary-walls-first')?.getAttribute('aria-pressed'),
    };
  });
  check(boundarySetup.api.active && boundarySetup.api.boundaryMode === 'inside' && boundarySetup.boundaryMode === 'inside',
    `new voxel gets default inside boundary mode (${boundarySetup.api.boundaryMode}/${boundarySetup.boundaryMode})`);
  check(boundarySetup.api.boundaryWallsFirst === false && boundarySetup.boundaryWallsFirst === false
    && boundarySetup.wallsFirstPressed === 'false',
  `Walls first priority toggle is off by default (${boundarySetup.api.boundaryWallsFirst}/${boundarySetup.wallsFirstPressed})`);
  check(boundarySetup.buttons.length === 3
    && boundarySetup.buttons.map((entry) => entry.label).join(',') === 'Inside,Outside,None'
    && boundarySetup.buttons.find((entry) => entry.mode === 'inside').pressed === 'true'
    && boundarySetup.buttons.filter((entry) => entry.pressed === 'true').length === 1,
  `boundary control shows Inside/Outside/None with Inside active (${JSON.stringify(boundarySetup.buttons)})`);

  const boundaryPoints = [
    [640, 400], [540, 330], [760, 330], [540, 470], [760, 470],
    [450, 400], [850, 400], [640, 250], [640, 550],
  ];
  const sampleHovers = async (points) => {
    const out = [];
    for (const [x, y] of points) {
      await page.mouse.move(x, y);
      await new Promise((resolve) => setTimeout(resolve, 70));
      const hover = await page.evaluate(() => window.__scene3d.voxelStudioState().hover);
      out.push({ x, y, hover });
    }
    return out;
  };
  const insideHovers = await sampleHovers(boundaryPoints);
  const insideHits = insideHovers.filter((entry) => entry.hover);
  const insideFaces = new Set();
  let insideAllValid = insideHits.length > 0;
  for (const { hover } of insideHits) {
    const cell = hover.cell;
    const face = hover.boundaryFace;
    if (!hover.empty || hover.boundaryMode !== 'inside' || !face) {
      insideAllValid = false;
      continue;
    }
    insideFaces.add(`${face.axis}:${face.outward}`);
    const dims = boundarySetup.dimensions;
    const target = face.outward > 0 ? dims[face.axis] - 1 : 0;
    if (cell[face.axis] !== target) insideAllValid = false;
    if (cell.some((value, axis) => value < 0 || value >= dims[axis])) insideAllValid = false;
  }
  check(insideAllValid && insideFaces.size >= 3,
    `inside boundary targets the ~3 camera-facing inside walls and cells inside the grid (${insideFaces.size} faces: ${[...insideFaces].join(',')})`);

  const insideTarget = insideHovers.find((entry) => entry.hover)?.hover;
  await page.mouse.click(640, 400);
  await new Promise((resolve) => setTimeout(resolve, 300));
  const afterInsidePlace = await page.evaluate(async () => {
    const ed = window.__scene3d;
    const snap = await ed.sceneSnapshot();
    const doc = snap.doc || snap.scene || snap;
    const id = ed.voxelStudioState().objectId;
    const object = doc.objects.find((entry) => entry.id === id);
    const measured = ed.measure().objects.find((entry) => entry.id === id);
    return {
      dimensions: object.voxel.dimensions,
      cells: object.voxel.cells.length,
      position: [measured.matrix[12], measured.matrix[13], measured.matrix[14]],
      boundaryMode: object.boundaryMode,
    };
  });
  check(insideTarget && afterInsidePlace.cells === 1
    && afterInsidePlace.dimensions.join('x') === boundarySetup.dimensions.join('x')
    && nearVec(afterInsidePlace.position, boundarySetup.position, 1e-3),
  `inside boundary drawing places a cell inside the seam without growing the volume (${JSON.stringify(afterInsidePlace)})`);

  await openViewPopover();
  await page.click('[data-voxel-boundary="outside"]');
  await new Promise((resolve) => setTimeout(resolve, 200));
  const outsideState = await page.evaluate(() => {
    const ed = window.__scene3d;
    const m = ed.measure();
    const id = ed.voxelStudioState().objectId;
    return {
      api: ed.voxelStudioState(),
      objectMode: m.objects.find((entry) => entry.id === id)?.boundaryMode || null,
      insidePressed: document.querySelector('[data-voxel-boundary="inside"]').getAttribute('aria-pressed'),
      outsidePressed: document.querySelector('[data-voxel-boundary="outside"]').getAttribute('aria-pressed'),
    };
  });
  check(outsideState.api.boundaryMode === 'outside' && outsideState.objectMode === 'outside'
    && outsideState.outsidePressed === 'true' && outsideState.insidePressed === 'false',
  `Outside button switches the per-object boundary mode (${JSON.stringify(outsideState)})`);
  const outsideHovers = await sampleHovers(boundaryPoints);
  const outsideHits = outsideHovers.filter((entry) => entry.hover?.empty && entry.hover.boundaryMode === 'outside');
  let outsideValid = outsideHits.length > 0;
  for (const { hover } of outsideHits) {
    const cell = hover.cell;
    const dims = boundarySetup.dimensions;
    if (!cell.some((value, axis) => value < 0 || value >= dims[axis])) outsideValid = false;
    if (!hover.boundaryFace) outsideValid = false;
  }
  check(outsideValid, `outside boundary targets cells outside the grid (${outsideHits.length} hits)`);
  const outsideTarget = outsideHits[0];
  if (outsideTarget) {
    await page.mouse.click(outsideTarget.x, outsideTarget.y);
    await new Promise((resolve) => setTimeout(resolve, 350));
  }
  const afterOutsidePlace = await page.evaluate(async () => {
    const ed = window.__scene3d;
    const snap = await ed.sceneSnapshot();
    const doc = snap.doc || snap.scene || snap;
    const id = ed.voxelStudioState().objectId;
    const object = doc.objects.find((entry) => entry.id === id);
    const measured = ed.measure().objects.find((entry) => entry.id === id);
    return {
      dimensions: object.voxel.dimensions,
      cells: object.voxel.cells.length,
      position: [measured.matrix[12], measured.matrix[13], measured.matrix[14]],
    };
  });
  check(outsideTarget && afterOutsidePlace.cells === 2
    && afterOutsidePlace.dimensions.reduce((sum, value) => sum + value, 0) === boundarySetup.dimensions.reduce((sum, value) => sum + value, 0) + 1
    && !nearVec(afterOutsidePlace.position, boundarySetup.position, 1e-3),
  `outside boundary drawing grows the volume outside the seam and re-centres it (${JSON.stringify(afterOutsidePlace)})`);

  await openViewPopover();
  await page.click('[data-voxel-boundary="none"]');
  await new Promise((resolve) => setTimeout(resolve, 200));
  let noneMiss = null;
  for (const point of boundaryPoints) {
    await page.mouse.move(point[0], point[1]);
    await new Promise((resolve) => setTimeout(resolve, 70));
    const hover = await page.evaluate(() => window.__scene3d.voxelStudioState().hover);
    if (!hover) {
      noneMiss = { x: point[0], y: point[1] };
      break;
    }
  }
  check(Boolean(noneMiss), 'None mode exposes no boundary hit when the ray misses occupied cells');
  const beforeNoneClick = await page.evaluate(() => {
    const ed = window.__scene3d;
    const id = ed.voxelStudioState().objectId;
    const o = ed.measure().objects.find((entry) => entry.id === id);
    return { cells: o.voxel.cells, dimensions: o.voxel.dimensions.slice() };
  });
  if (noneMiss) {
    await page.mouse.click(noneMiss.x, noneMiss.y);
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  const afterNoneClick = await page.evaluate(() => {
    const ed = window.__scene3d;
    const id = ed.voxelStudioState().objectId;
    const o = ed.measure().objects.find((entry) => entry.id === id);
    const api = ed.voxelStudioState();
    return { cells: o.voxel.cells, dimensions: o.voxel.dimensions.slice(), boundaryMode: api.boundaryMode, nonePressed: document.querySelector('[data-voxel-boundary="none"]').getAttribute('aria-pressed') };
  });
  check(afterNoneClick.boundaryMode === 'none' && afterNoneClick.nonePressed === 'true'
    && afterNoneClick.cells === beforeNoneClick.cells
    && afterNoneClick.dimensions.join('x') === beforeNoneClick.dimensions.join('x'),
  `None mode disables boundary drawing without changing the volume (${JSON.stringify(afterNoneClick)})`);
  await page.mouse.move(640, 400);
  await new Promise((resolve) => setTimeout(resolve, 100));
  const noneOccupied = await page.evaluate(() => window.__scene3d.voxelStudioState().hover);
  check(noneOccupied && noneOccupied.empty === false && !noneOccupied.boundaryMode,
    `occupied cell faces stay selectable under None boundary mode (${JSON.stringify(noneOccupied)})`);
  await page.screenshot({ path: join(OUT, 'boundary-mode.png'), timeout: 20_000 });

  // Two-step undo: first the occupied-cell edit, then the mode change itself.
  await page.click('#voxel-undo');
  await new Promise((resolve) => setTimeout(resolve, 200));
  await page.click('#voxel-undo');
  await new Promise((resolve) => setTimeout(resolve, 250));
  const afterModeUndo = await page.evaluate(() => {
    const ed = window.__scene3d;
    const id = ed.voxelStudioState().objectId;
    const object = ed.measure().objects.find((entry) => entry.id === id);
    return {
      apiMode: ed.voxelStudioState().boundaryMode,
      objectMode: object?.boundaryMode || null,
      outsidePressed: document.querySelector('[data-voxel-boundary="outside"]').getAttribute('aria-pressed'),
      cells: object?.voxel?.cells,
    };
  });
  check(afterModeUndo.apiMode === 'outside' && afterModeUndo.objectMode === 'outside'
    && afterModeUndo.outsidePressed === 'true',
  `undoing a boundary mode switch restores the prior mode (${JSON.stringify(afterModeUndo)})`);

  // Walls-first priority toggle swaps block hits vs boundary walls. With the
  // toggle off the placed far-wall cell wins the ray; with it on the inside
  // boundary wall wins instead even though the occupied cell lies on the ray.
  await openViewPopover();
  await page.click('[data-voxel-boundary="inside"]');
  await new Promise((resolve) => setTimeout(resolve, 200));
  await page.mouse.move(640, 400);
  await new Promise((resolve) => setTimeout(resolve, 100));
  const beforeWallsFirst = await page.evaluate(() => window.__scene3d.voxelStudioState().hover);
  check(beforeWallsFirst && beforeWallsFirst.empty === false,
    `with Walls first off a block hit wins over the boundary wall (${JSON.stringify(beforeWallsFirst)})`);
  await openViewPopover();
  await page.click('#voxel-boundary-walls-first');
  await new Promise((resolve) => setTimeout(resolve, 200));
  const wallsFirstOn = await page.evaluate(() => {
    const ed = window.__scene3d;
    const id = ed.voxelStudioState().objectId;
    const object = ed.measure().objects.find((entry) => entry.id === id);
    return {
      api: ed.voxelStudioState(),
      objectFlag: object?.boundaryWallsFirst,
      button: document.getElementById('voxel-boundary-walls-first').getAttribute('aria-pressed'),
    };
  });
  await page.mouse.move(640, 400);
  await new Promise((resolve) => setTimeout(resolve, 100));
  const afterWallsFirst = await page.evaluate(() => window.__scene3d.voxelStudioState().hover);
  check(wallsFirstOn.api.boundaryWallsFirst === true && wallsFirstOn.objectFlag === true
    && wallsFirstOn.button === 'true' && afterWallsFirst?.empty === true
    && afterWallsFirst?.boundaryMode === 'inside',
  `Walls first on prioritises the boundary wall over the block hit (${JSON.stringify({ wallsFirstOn, afterWallsFirst })})`);
  await openViewPopover();
  await page.click('#voxel-boundary-walls-first');
  await new Promise((resolve) => setTimeout(resolve, 200));
  await page.mouse.move(640, 400);
  await new Promise((resolve) => setTimeout(resolve, 100));
  const wallsFirstOffAgain = await page.evaluate(() => ({
    apiWallsFirst: window.__scene3d.voxelStudioState().boundaryWallsFirst,
    hover: window.__scene3d.voxelStudioState().hover,
    button: document.getElementById('voxel-boundary-walls-first').getAttribute('aria-pressed'),
  }));
  check(wallsFirstOffAgain.apiWallsFirst === false && wallsFirstOffAgain.button === 'false'
    && wallsFirstOffAgain.hover?.empty === false,
  `Walls first off restores block-hit priority (${JSON.stringify(wallsFirstOffAgain)})`);
  // Persist the non-default pair (outside walls + Walls first on).
  await openViewPopover();
  await page.click('[data-voxel-boundary="outside"]');
  await new Promise((resolve) => setTimeout(resolve, 150));
  await openViewPopover();
  await page.click('#voxel-boundary-walls-first');
  await new Promise((resolve) => setTimeout(resolve, 200));

  await page.click('#voxel-done');
  await new Promise((resolve) => setTimeout(resolve, 400));
  const boundaryPersisted = await page.evaluate(async (id) => {
    const ed = window.__scene3d;
    const snap = await ed.sceneSnapshot();
    const doc = snap.doc || snap.scene || snap;
    const object = doc.objects.find((entry) => entry.id === id);
    return { id, savedMode: object?.boundaryMode || null, savedWallsFirst: object?.boundaryWallsFirst, snap, docCount: doc.objects.length };
  }, boundarySetup.id);
  check(boundaryPersisted.savedMode === 'outside' && boundaryPersisted.savedWallsFirst === true,
    `scene.json persists boundaryMode and Walls first per object (${boundaryPersisted.savedMode}/${boundaryPersisted.savedWallsFirst})`);
  const afterBoundaryReload = await page.evaluate(async (snapshot, id) => {
    const ed = window.__scene3d;
    await ed.loadSceneSnapshot(snapshot);
    await new Promise((resolve) => setTimeout(resolve, 450));
    const measured = ed.measure().objects.find((entry) => entry.id === id);
    ed.enterVoxelStudio(id);
    await new Promise((resolve) => setTimeout(resolve, 350));
    const api = ed.voxelStudioState();
    const pressed = document.querySelector('[data-voxel-boundary="outside"]').getAttribute('aria-pressed');
    const wallsPressed = document.getElementById('voxel-boundary-walls-first').getAttribute('aria-pressed');
    ed.exitVoxelStudio();
    await new Promise((resolve) => setTimeout(resolve, 250));
    return { id, mode: measured?.boundaryMode || null, wallsFirst: measured?.boundaryWallsFirst, apiMode: api.boundaryMode, apiWallsFirst: api.boundaryWallsFirst, pressed, wallsPressed };
  }, boundaryPersisted.snap, boundarySetup.id);
  check(afterBoundaryReload.mode === 'outside' && afterBoundaryReload.apiMode === 'outside'
    && afterBoundaryReload.wallsFirst === true && afterBoundaryReload.apiWallsFirst === true
    && afterBoundaryReload.pressed === 'true' && afterBoundaryReload.wallsPressed === 'true',
  `reloading the project restores boundaryMode and Walls first in the studio controls (${JSON.stringify(afterBoundaryReload)})`);
  await page.evaluate((id) => window.__scene3d.remove(id), afterBoundaryReload.id);
  await new Promise((resolve) => setTimeout(resolve, 200));

  // Chunked incremental edit path: a 96×96×8 solid cube gives 9 chunks; a
  // paint click touches one chunk instead of rebuilding all nine.
  const chunkProbe = await page.evaluate(async () => {
    const ed = window.__scene3d;
    if (ed.voxelStudioState().active) ed.exitVoxelStudio();
    const blank = ed.addBlankVoxel({ dimensions: [96, 96, 8], name: 'Chunk probe' });
    await new Promise((resolve) => setTimeout(resolve, 200));
    ed.voxelStudioSetTool('select');
    ed.voxelStudioAction('selectAll');
    ed.voxelStudioSetOptions({ fillMode: 'solid' });
    ed.voxelStudioAction('fill');
    await new Promise((resolve) => setTimeout(resolve, 900));
    const measured = ed.measure();
    const object = measured.objects.find((entry) => entry.id === blank.id);
    const gl = measured.renderer?.gl || {};
    return {
      id: blank.id,
      cells: object?.voxel?.cells || 0,
      chunks: gl.voxelChunks || 0,
      builds: gl.voxelChunkBuilds || 0,
      draws: measured.render?.draws || 0,
      retained: Boolean(measured.render?.retained),
      faces: object?.voxel?.faces || 0,
    };
  });
  check(chunkProbe.cells === 96 * 96 * 8 && chunkProbe.faces > 0, `chunk probe filled the volume (${JSON.stringify(chunkProbe)})`);
  check(chunkProbe.retained && chunkProbe.draws === 1 && chunkProbe.chunks >= 9,
    `large voxel renders as one retained draw across cached chunks (${JSON.stringify(chunkProbe)})`);
  const chunkEdit = await page.evaluate(async () => {
    const ed = window.__scene3d;
    ed.voxelStudioSetTool('paint');
    ed.voxelStudioSetOptions({ paintMode: 'paint', paintRadius: 0 });
    ed.voxelStudioSetColor('#00ff00');
    await new Promise((resolve) => setTimeout(resolve, 120));
    const canvas = document.getElementById('view');
    const before = ed.measure().renderer?.gl || {};
    const t0 = performance.now();
    canvas.dispatchEvent(new PointerEvent('pointerdown', { clientX: 640, clientY: 400, button: 0, pointerId: 1, bubbles: true }));
    const downMs = performance.now() - t0;
    canvas.dispatchEvent(new PointerEvent('pointerup', { clientX: 640, clientY: 400, button: 0, pointerId: 1, bubbles: true }));
    const upMs = performance.now() - t0 - downMs;
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const frameMs = performance.now() - t0;
    await new Promise((resolve) => setTimeout(resolve, 30));
    const after = ed.measure();
    const gl = after.renderer?.gl || {};
    const snap = await ed.sceneSnapshot();
    const doc = snap.doc || snap.scene || snap;
    const object = doc.objects.find((entry) => entry.id === ed.voxelStudioState().objectId);
    return {
      downMs,
      upMs,
      frameMs,
      chunks: gl.voxelChunks || 0,
      buildsBefore: before.voxelChunkBuilds || 0,
      buildsAfter: gl.voxelChunkBuilds || 0,
      cells: object.voxel.cells.length,
      palette: object.voxel.palette.slice(),
      matrices: ed.measure().objects.length,
    };
  });
  await page.evaluate(() => window.__scene3d.exitVoxelStudio());
  await new Promise((resolve) => setTimeout(resolve, 200));
  await page.evaluate((id) => window.__scene3d.remove(id), chunkProbe.id);
  const chunkBuilds = chunkEdit.buildsAfter - chunkEdit.buildsBefore;
  metrics.chunkedEdit = {
    chunks: chunkEdit.chunks,
    rebuilds: chunkBuilds,
    downMs: Math.round(chunkEdit.downMs * 10) / 10,
    upMs: Math.round(chunkEdit.upMs * 10) / 10,
    frameMs: Math.round(chunkEdit.frameMs * 10) / 10,
  };
  check(chunkBuilds >= 1 && chunkBuilds <= 4 && chunkBuilds < chunkEdit.chunks,
    `paint on a 73k-cell volume rebuilds only dirty chunks (${JSON.stringify(metrics.chunkedEdit)})`);
  check(chunkEdit.palette.includes('#00ff00') && chunkEdit.cells === 96 * 96 * 8,
    `incremental chunk paint changes colour without changing cell count (${chunkEdit.cells})`);

  // Voxel outline modes: continuous screen-space strokes on a clean 4x4x4 cube,
  // driven through the real selects. Plane edges outline only the twelve outer
  // cube edges; Every block draws the 4x4 grid; Off is unchanged; Rendered mode
  // hides the strokes; the CPU oracle mirrors the WebGL2 output.
  const shotDiff = (a, b) => {
    let changed = 0;
    const length = Math.min(a.data.length, b.data.length);
    for (let i = 0; i < length; i += 4) {
      if (Math.max(Math.abs(a.data[i] - b.data[i]),
        Math.abs(a.data[i + 1] - b.data[i + 1]),
        Math.abs(a.data[i + 2] - b.data[i + 2])) > 24) changed += 1;
    }
    return changed;
  };
  const captureOutline = async (name) => {
    const clip = { x: 320, y: 80, width: 640, height: 650 };
    await page.screenshot({ path: join(OUT, name), clip, timeout: 20_000 });
    return decodePNG(readFileSync(join(OUT, name)));
  };
  await page.evaluate(async () => {
    const ed = window.__scene3d;
    ed.newProject();
    await new Promise((resolve) => setTimeout(resolve, 350));
    ed.setRendererMode('webgl2');
    ed.setRenderMode('editor');
    const data = new Uint8ClampedArray(4 * 4 * 4);
    for (let i = 0; i < 16; i++) {
      data[i * 4] = 70;
      data[i * 4 + 1] = 150;
      data[i * 4 + 2] = 235;
      data[i * 4 + 3] = 255;
    }
    const cube = await ed.addVoxel({ width: 4, height: 4, data }, { depth: 4, name: 'Outline cube' });
    ed.enterVoxelStudio(cube.id);
    await new Promise((resolve) => setTimeout(resolve, 550));
    window.__outlineCubeId = cube.id;
  });
  await openViewPopover();
  await page.select('#voxel-outline-mode', 'off');
  await new Promise((resolve) => setTimeout(resolve, 350));
  const outlinedOff = await captureOutline('outline-off.png');
  await page.select('#voxel-outline-mode', 'edges');
  await new Promise((resolve) => setTimeout(resolve, 350));
  const outlinedEdges = await captureOutline('outline-edges.png');
  await page.select('#voxel-outline-mode', 'regions');
  await new Promise((resolve) => setTimeout(resolve, 350));
  const outlinedRegions = await captureOutline('outline-regions.png');
  await page.select('#voxel-outline-mode', 'blocks');
  await new Promise((resolve) => setTimeout(resolve, 350));
  const outlinedBlocks = await captureOutline('outline-blocks.png');
  const studioOutline = await page.evaluate(() => ({
    mode: window.__scene3d.voxelStudioState().outlineMode,
    state: window.__scene3d.voxelOutlineState(),
    stored: localStorage.getItem('setpiece-voxel-outline-mode'),
  }));
  const edgeDiff = shotDiff(outlinedOff, outlinedEdges);
  const regionDiff = shotDiff(outlinedOff, outlinedRegions);
  const blockDiff = shotDiff(outlinedOff, outlinedBlocks);
  const edgeVsBlock = shotDiff(outlinedEdges, outlinedBlocks);
  check(edgeDiff > 150 && regionDiff > 20 && blockDiff > edgeDiff * 1.5 && edgeVsBlock > 150,
    `plane-edge, region and every-block outlines draw distinct masks (${JSON.stringify({ edgeDiff, regionDiff, blockDiff, edgeVsBlock })})`);
  check(studioOutline.mode === 'blocks' && studioOutline.state.visible === true
    && studioOutline.state.studio === true && studioOutline.stored === 'blocks',
  `outline mode select updates studio state and persists the preference (${JSON.stringify(studioOutline)})`);

  // CPU oracle renders the same outline modes when WebGL2 is not selected.
  await page.evaluate(async () => {
    window.__scene3d.setRendererMode('cpu');
    await new Promise((resolve) => setTimeout(resolve, 450));
  });
  await page.select('#voxel-outline-mode', 'off');
  await new Promise((resolve) => setTimeout(resolve, 350));
  const cpuOff = await captureOutline('outline-cpu-off.png');
  await page.select('#voxel-outline-mode', 'edges');
  await new Promise((resolve) => setTimeout(resolve, 350));
  const cpuEdges = await captureOutline('outline-cpu-edges.png');
  const cpuDiff = shotDiff(cpuOff, cpuEdges);
  check(cpuDiff > 100, `CPU fallback draws plane-edge outlines too (${cpuDiff} changed pixels)`);

  // Leaving Voxel Studio enters scene Editor mode; Rendered mode hides outlines.
  await page.evaluate(async () => {
    const ed = window.__scene3d;
    ed.setRendererMode('webgl2');
    ed.exitVoxelStudio();
    ed.select(window.__outlineCubeId);
    ed.home();
    await new Promise((resolve) => setTimeout(resolve, 500));
  });
  await page.select('#voxel-outline-mode-inspector', 'off');
  await new Promise((resolve) => setTimeout(resolve, 350));
  const editorOff = await captureOutline('outline-editor-off.png');
  await page.select('#voxel-outline-mode-inspector', 'blocks');
  await new Promise((resolve) => setTimeout(resolve, 350));
  const editorState = await page.evaluate(() => ({
    state: window.__scene3d.voxelOutlineState(),
    select: document.getElementById('voxel-outline-mode-inspector').value,
    rowVisible: !document.getElementById('voxel-outline-row').hidden,
  }));
  const editorBlocks = await captureOutline('outline-editor-blocks.png');
  await page.evaluate(async () => {
    const ed = window.__scene3d;
    ed.setRenderMode('rendered');
    await new Promise((resolve) => setTimeout(resolve, 400));
  });
  const renderedState = await page.evaluate(() => window.__scene3d.voxelOutlineState());
  const renderedBlocks = await captureOutline('outline-rendered-blocks.png');
  await page.select('#voxel-outline-mode-inspector', 'off');
  await new Promise((resolve) => setTimeout(resolve, 350));
  const renderedOff = await captureOutline('outline-rendered-off.png');
  const editorDiff = shotDiff(editorOff, editorBlocks);
  const renderedDiff = shotDiff(renderedBlocks, renderedOff);
  check(editorDiff > 150 && editorState.state.visible === true
    && editorState.state.studio === false && editorState.state.renderMode === 'editor'
    && editorState.select === 'blocks' && editorState.rowVisible
    && renderedState.visible === false && renderedState.renderMode === 'rendered'
    && renderedDiff < 20,
  `outlines show in scene Editor mode and disappear in Rendered mode (${JSON.stringify({ editorDiff, renderedDiff, editorState, renderedState })})`);
  await page.select('#voxel-outline-mode-inspector', 'blocks');
  await new Promise((resolve) => setTimeout(resolve, 250));
  await page.evaluate(() => window.__scene3d.setVoxelOutlinesInRendered(true));
  await new Promise((resolve) => setTimeout(resolve, 350));
  const renderedWithOutlines = await captureOutline('outline-rendered-enabled.png');
  const renderedEnabled = await page.evaluate(() => ({
    state: window.__scene3d.voxelOutlineState(),
    stored: localStorage.getItem('setpiece-voxel-outlines-rendered'),
    checkbox: document.getElementById('voxel-outlines-rendered'),
    api: window.__scene3d.setVoxelOutlinesInRendered(false),
  }));
  const renderedEnabledDiff = shotDiff(renderedOff, renderedWithOutlines);
  check(renderedEnabledDiff < 20 && renderedEnabled.state.visible === false
    && renderedEnabled.checkbox === null && renderedEnabled.api === false,
  `Rendered mode never shows editing outlines and the old Show-in-Rendered toggle is gone (${JSON.stringify({ renderedEnabledDiff, renderedEnabled })})`);
  await new Promise((resolve) => setTimeout(resolve, 200));
  await page.evaluate(async () => {
    const ed = window.__scene3d;
    ed.setRenderMode('editor');
    ed.setVoxelOutlineMode('edges');
    await new Promise((resolve) => setTimeout(resolve, 200));
  });

  // Self-hit ignore timer: a multi-cell sphere Place stroke ignores cells it
  // just created for STROKE_SELF_IGNORE_MS. Holding Automatic at one spot
  // produces one dome, not a view-direction tendril; a drag passes over its
  // own fresh dabs; after the timer expires, moving back onto a placed dome
  // targets it again (double back/stack).
  const timerSetup = await page.evaluate(async () => {
    const ed = window.__scene3d;
    ed.setRendererMode('webgl2');
    ed.setRenderMode('editor');
    ed.setVoxelOutlineMode('edges');
    const blank = ed.addBlankVoxel({ dimensions: [12, 10, 12], name: 'Self-hit timer probe' });
    const snap = await ed.sceneSnapshot();
    const obj = snap.doc.objects.find((entry) => entry.id === blank.id);
    const cells = [];
    for (let z = 0; z < 12; z++) for (let x = 0; x < 12; x++) {
      cells.push({ x, y: 0, z, c: 0 }, { x, y: 1, z, c: 0 });
    }
    obj.voxel = { dimensions: [12, 10, 12], palette: ['#ff9f43'], cells, cellSize: 1 };
    ed.exitVoxelStudio?.();
    await ed.loadSceneSnapshot(snap);
    await new Promise((resolve) => setTimeout(resolve, 550));
    ed.enterVoxelStudio(blank.id);
    await new Promise((resolve) => setTimeout(resolve, 650));
    ed.setRendererMode('webgl2');
    ed.setRenderMode('editor');
    ed.setVoxelOutlineMode('edges');
    ed.voxelStudioSetTool('brush');
    ed.voxelStudioSetOptions({
      brushMode: 'place', brushShape: 'sphere', brushRadius: 2,
      brushPlacement: 'auto', brushSpeed: 100,
    });
    window.__timerProbeId = blank.id;
    return { id: blank.id };
  });
  await new Promise((resolve) => setTimeout(resolve, 300));
  const timerHeights = () => page.evaluate(async () => {
    const ed = window.__scene3d;
    const snap = await ed.sceneSnapshot();
    const obj = snap.doc.objects.find((entry) => entry.id === window.__timerProbeId);
    const columns = new Map();
    for (const cell of obj.voxel.cells || []) {
      const key = `${cell.x},${cell.z}`;
      const previous = columns.get(key);
      if (previous == null || cell.y > previous) columns.set(key, cell.y);
    }
    const heights = [...columns.values()].map((y) => y + 1);
    return { cells: obj.voxel.cells.length, columns: columns.size, max: Math.max(...heights), min: Math.min(...heights) };
  });
  const ignoreUiDefault = await page.evaluate(() => {
    const state = window.__scene3d.voxelStudioState();
    return {
      state: state.brush.selfIgnoreMs,
      slider: Number(document.getElementById('voxel-self-ignore').value),
      input: Number(document.getElementById('voxel-self-ignore-input').value),
    };
  });
  await page.$eval('#voxel-self-ignore-input', (el) => {
    el.value = '1500';
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  });
  const ignoreUiNumber = await page.evaluate(() => ({
    state: window.__scene3d.voxelStudioState().brush.selfIgnoreMs,
    slider: Number(document.getElementById('voxel-self-ignore').value),
    input: Number(document.getElementById('voxel-self-ignore-input').value),
    stored: localStorage.getItem('setpiece-voxel-self-ignore-ms'),
  }));
  await page.$eval('#voxel-self-ignore', (el) => {
    el.value = '500';
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const ignoreUiSlider = await page.evaluate(() => ({
    state: window.__scene3d.voxelStudioState().brush.selfIgnoreMs,
    slider: Number(document.getElementById('voxel-self-ignore').value),
    input: Number(document.getElementById('voxel-self-ignore-input').value),
    stored: localStorage.getItem('setpiece-voxel-self-ignore-ms'),
  }));
  check(ignoreUiDefault.state === 350 && ignoreUiDefault.slider === 350 && ignoreUiDefault.input === 350
    && ignoreUiNumber.state === 1500 && ignoreUiNumber.input === 1500
    && ignoreUiNumber.slider === 1000 && ignoreUiNumber.stored === '1500'
    && ignoreUiSlider.state === 500 && ignoreUiSlider.slider === 500
    && ignoreUiSlider.input === 500 && ignoreUiSlider.stored === '500',
  `Voxel Studio exposes and persists a configurable ignore-stroke delay (${JSON.stringify({ default: ignoreUiDefault, number: ignoreUiNumber, slider: ignoreUiSlider })})`);

  const timerCenter = await projectVoxelLocal([0.5, -3, 0.5]);
  // With a longer configured delay, stationary Automatic stays on one dome.
  await page.evaluate(() => window.__scene3d.voxelStudioSetOptions({ selfIgnoreMs: 1500 }));
  await page.mouse.move(timerCenter.x, timerCenter.y);
  await page.mouse.down();
  await new Promise((resolve) => setTimeout(resolve, 220));
  const timerEarly = await timerHeights();
  await new Promise((resolve) => setTimeout(resolve, 560));
  const timerLate = await timerHeights();
  await page.mouse.up();
  await new Promise((resolve) => setTimeout(resolve, 280));
  await page.keyboard.down('Control');
  await page.keyboard.press('KeyZ');
  await page.keyboard.up('Control');
  await new Promise((resolve) => setTimeout(resolve, 280));
  const timerUndone = await timerHeights();
  check(timerEarly.max === 5 && timerEarly.columns === 144
    && timerLate.max === timerEarly.max && timerLate.cells === timerEarly.cells
    && timerUndone.max === 2 && timerUndone.cells === 288,
  `with Ignore (ms) set to 1500, stationary Automatic sphere hold places one dome and waits out the delay (${JSON.stringify({ early: timerEarly, late: timerLate, undone: timerUndone })})`);

  // With the 350 ms default, crossing the timer lets Automatic target the cells
  // it placed: a second dome appears on top after the delay, not instantly.
  await page.evaluate(() => window.__scene3d.voxelStudioSetOptions({ selfIgnoreMs: 350 }));
  await page.mouse.move(timerCenter.x, timerCenter.y);
  await page.mouse.down();
  await new Promise((resolve) => setTimeout(resolve, 220));
  const timerShortEarly = await timerHeights();
  await new Promise((resolve) => setTimeout(resolve, 560));
  const timerShortLate = await timerHeights();
  await page.mouse.up();
  await new Promise((resolve) => setTimeout(resolve, 280));
  await page.keyboard.down('Control');
  await page.keyboard.press('KeyZ');
  await page.keyboard.up('Control');
  await new Promise((resolve) => setTimeout(resolve, 280));
  const timerShortUndone = await timerHeights();
  check(timerShortEarly.max === 5 && timerShortLate.max > timerShortEarly.max
    && timerShortLate.cells > timerShortEarly.cells
    && timerShortUndone.max === 2 && timerShortUndone.cells === 288,
  `the configured 350 ms delay expires and stationary Automatic can then build on its own dome (${JSON.stringify({ early: timerShortEarly, late: timerShortLate, undone: timerShortUndone })})`);

  // Drag across the flat floor with sub-timer pauses: stamps stay on the floor
  // surface (max height 5) because each new stamp refreshes the stroke timer.
  await page.evaluate(() => window.__scene3d.voxelStudioSetOptions({
    brushMode: 'place', brushShape: 'sphere', brushRadius: 2, brushPlacement: 'moving',
    selfIgnoreMs: 350,
  }));
  const timerDragPoints = [];
  for (const x of [3, 5, 7, 9]) timerDragPoints.push(await projectVoxelLocal([x - 5.5, -3, 0.5]));
  await page.mouse.move(timerDragPoints[0].x, timerDragPoints[0].y);
  await page.mouse.down();
  await new Promise((resolve) => setTimeout(resolve, 100));
  for (let i = 1; i < timerDragPoints.length; i++) {
    await page.mouse.move(timerDragPoints[i].x, timerDragPoints[i].y, { steps: 8 });
    await new Promise((resolve) => setTimeout(resolve, 120));
  }
  await page.mouse.up();
  await new Promise((resolve) => setTimeout(resolve, 320));
  const timerDrag = await timerHeights();
  await page.keyboard.down('Control');
  await page.keyboard.press('KeyZ');
  await page.keyboard.up('Control');
  await new Promise((resolve) => setTimeout(resolve, 280));
  const timerDragUndone = await timerHeights();
  check(timerDrag.max === 5 && timerDrag.columns === 144 && timerDrag.cells > 400
    && timerDragUndone.max === 2 && timerDragUndone.cells === 288,
  `a moving sphere stroke passes over its own fresh cells instead of stacking tendrils (${JSON.stringify({ drag: timerDrag, undone: timerDragUndone })})`);

  // Wait out the timer, then move back onto the placed apex: the cells are
  // targetable again and a second sphere stacks on the dome.
  await page.mouse.move(timerCenter.x, timerCenter.y);
  await page.mouse.down();
  await new Promise((resolve) => setTimeout(resolve, 140));
  const timerBackStart = await timerHeights();
  await new Promise((resolve) => setTimeout(resolve, 450));
  const timerApex = await page.evaluate(async () => {
    const ed = window.__scene3d;
    const snap = await ed.sceneSnapshot();
    const obj = snap.doc.objects.find((entry) => entry.id === window.__timerProbeId);
    const dims = obj.voxel.dimensions;
    const cs = obj.voxel.cellSize || 1;
    const m = obj.matrix;
    let apex = null;
    for (const cell of obj.voxel.cells) {
      if (!apex || cell.y > apex.y
        || (cell.y === apex.y && Math.abs(cell.x - 6) + Math.abs(cell.z - 6)
          < Math.abs(apex.x - 6) + Math.abs(apex.z - 6))) apex = cell;
    }
    const lx = (apex.x + 0.5 - dims[0] / 2) * cs;
    const ly = (apex.y + 1 - dims[1] / 2) * cs;
    const lz = (apex.z + 0.5 - dims[2] / 2) * cs;
    const wx = m[0] * lx + m[4] * ly + m[8] * lz + m[12];
    const wy = m[1] * lx + m[5] * ly + m[9] * lz + m[13];
    const wz = m[2] * lx + m[6] * ly + m[10] * lz + m[14];
    const canvas = document.getElementById('view');
    const rect = canvas.getBoundingClientRect();
    const measured = ed.measure();
    const projected = ed.project(wx, wy, wz);
    const rw = measured.render?.width || canvas.width;
    const rh = measured.render?.height || canvas.height;
    return { x: Math.round(rect.left + projected[0] * rect.width / rw), y: Math.round(rect.top + projected[1] * rect.height / rh) };
  });
  await page.mouse.move(timerApex.x, timerApex.y, { steps: 8 });
  await new Promise((resolve) => setTimeout(resolve, 240));
  await page.mouse.up();
  await new Promise((resolve) => setTimeout(resolve, 300));
  const timerBackAfter = await timerHeights();
  await page.keyboard.down('Control');
  await page.keyboard.press('KeyZ');
  await page.keyboard.up('Control');
  await new Promise((resolve) => setTimeout(resolve, 260));
  const timerBackUndone = await timerHeights();
  check(timerBackStart.max === 5 && timerBackAfter.max > timerBackStart.max
    && timerBackUndone.max === 2 && timerBackUndone.cells === 288,
  `after the self-hit timer expires, moving back over the placed dome targets it again (${JSON.stringify({ start: timerBackStart, after: timerBackAfter, undone: timerBackUndone })})`);

  // Large brush ghost previews stay true to their brush shape instead of
  // falling back to a bounding cube: radius 5 sphere still draws the exact
  // cell ghost, radius 8 switches to the analytic sphere, and large cylinders
  // and diamonds use their own analytic shapes.
  const previewAt = async (shape, radius) => {
    await page.evaluate(({ shape, radius }) => window.__scene3d.voxelStudioSetOptions({
      brushMode: 'place', brushShape: shape, brushRadius: radius, brushPlacement: 'single',
    }), { shape, radius });
    await page.mouse.move(timerCenter.x + (radius % 2 ? 1 : -1), timerCenter.y);
    await new Promise((resolve) => setTimeout(resolve, 140));
    return page.evaluate(() => {
      const state = window.__scene3d.voxelStudioState();
      return { cells: state.previewCells, shape: state.previewShape };
    });
  };
  const previewSphere5 = await previewAt('sphere', 5);
  const previewSphere8 = await previewAt('sphere', 8);
  await page.screenshot({ path: join(OUT, 'large-sphere-preview.png'), timeout: 20_000 });
  const previewCube8 = await previewAt('cube', 8);
  const previewCylinder5 = await previewAt('cylinder', 5);
  const previewDiamond9 = await previewAt('diamond', 9);
  check(previewSphere5.cells > 0 && previewSphere5.shape === null
    && previewSphere8.cells === 0 && previewSphere8.shape?.shape === 'sphere'
    && previewSphere8.shape?.radius === 8
    && previewCube8.shape?.shape === 'cube'
    && previewCylinder5.shape?.shape === 'cylinder'
    && previewDiamond9.shape?.shape === 'diamond',
  `large brush ghost previews keep sphere/cylinder/diamond shapes instead of collapsing to a cube (${JSON.stringify({ sphere5: { cells: previewSphere5.cells, shape: previewSphere5.shape }, sphere8: previewSphere8, cube8: previewCube8, cylinder5: previewCylinder5, diamond9: previewDiamond9 })})`);
  await page.evaluate(() => window.__scene3d.exitVoxelStudio?.());

  // Zero-shift auto-grow reuses the cached chunk meshes and re-centres their
  // vertex positions instead of rebuilding every chunk. The retained WebGL2
  // frame must still agree with the CPU reference afterwards.
  const growSetup = await page.evaluate(async () => {
    const ed = window.__scene3d;
    ed.setRendererMode('webgl2');
    ed.setRenderMode('editor');
    ed.setVoxelOutlineMode('edges');
    const blank = ed.addBlankVoxel({ dimensions: [20, 6, 20], name: 'Grow reuse probe' });
    const snap = await ed.sceneSnapshot();
    const obj = snap.doc.objects.find((entry) => entry.id === blank.id);
    const cells = [];
    for (let z = 0; z < 20; z++) for (let x = 0; x < 20; x++) {
      for (let y = 0; y < 4; y++) cells.push({ x, y, z, c: 0 });
    }
    obj.voxel = { dimensions: [20, 6, 20], palette: ['#ff9f43'], cells, cellSize: 1 };
    ed.exitVoxelStudio?.();
    await ed.loadSceneSnapshot(snap);
    await new Promise((resolve) => setTimeout(resolve, 550));
    ed.enterVoxelStudio(blank.id);
    await new Promise((resolve) => setTimeout(resolve, 650));
    ed.setRendererMode('webgl2');
    ed.setRenderMode('editor');
    ed.setVoxelOutlineMode('edges');
    ed.voxelStudioSetTool('brush');
    ed.voxelStudioSetOptions({
      brushMode: 'place', brushShape: 'sphere', brushRadius: 4,
      brushPlacement: 'single', brushSpeed: 100,
    });
    await new Promise((resolve) => setTimeout(resolve, 300));
    const measured = ed.measure();
    const gl = measured.renderer?.gl || {};
    return { id: blank.id, chunks: gl.voxelChunks || 0, builds: gl.voxelChunkBuilds || 0 };
  });
  const growPoint = await projectVoxelLocal([0.5, 4 - 3, 0.5]);
  await page.mouse.move(growPoint.x, growPoint.y);
  await page.mouse.down();
  await page.mouse.up();
  await new Promise((resolve) => setTimeout(resolve, 550));
  const growAfter = await page.evaluate(() => {
    const ed = window.__scene3d;
    const measured = ed.measure();
    const gl = measured.renderer?.gl || {};
    return {
      dimensions: ed.voxelStudioState().bounds.dimensions,
      chunks: gl.voxelChunks || 0,
      builds: gl.voxelChunkBuilds || 0,
    };
  });
  const captureGrow = async (name) => {
    const dataUrl = await page.evaluate(async () => {
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const view = document.getElementById('view');
      const gl = document.getElementById('gl-view');
      const overlay = document.getElementById('overlay-view');
      const out = document.createElement('canvas');
      out.width = view.width;
      out.height = view.height;
      const context = out.getContext('2d');
      context.drawImage(view, 0, 0);
      if (gl && !gl.hidden) context.drawImage(gl, 0, 0);
      if (overlay && !overlay.hidden) context.drawImage(overlay, 0, 0);
      return out.toDataURL('image/png');
    });
    const bytes = Buffer.from(dataUrl.split(',')[1], 'base64');
    writeFileSync(join(OUT, name), bytes);
    return decodePNG(bytes);
  };
  const growGl = await captureGrow('grow-reuse-gl.png');
  await page.evaluate(async () => {
    const ed = window.__scene3d;
    ed.setRendererMode('cpu');
    await new Promise((resolve) => setTimeout(resolve, 850));
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  const growCpu = await captureGrow('grow-reuse-cpu.png');
  let growSum = 0;
  let growOver = 0;
  for (let i = 0; i < growGl.data.length; i += 4) {
    const diff = Math.max(
      Math.abs(growGl.data[i] - growCpu.data[i]),
      Math.abs(growGl.data[i + 1] - growCpu.data[i + 1]),
      Math.abs(growGl.data[i + 2] - growCpu.data[i + 2]),
    );
    growSum += diff;
    if (diff > 12) growOver += 1;
  }
  const growMae = growSum / (growGl.data.length / 4);
  const growOverPct = (growOver / (growGl.data.length / 4)) * 100;
  const growRebuilds = growAfter.builds - growSetup.builds;
  check(growAfter.dimensions.join('x') === '20x9x20'
    && growAfter.chunks === growSetup.chunks && growAfter.chunks >= 4
    && growRebuilds >= 1 && growRebuilds < growAfter.chunks
    && growMae < 3 && growOverPct < 2,
  `zero-shift auto-grow reuses untouched chunks and still matches the CPU reference (${JSON.stringify({ before: growSetup, after: growAfter, rebuilds: growRebuilds, mae: Math.round(growMae * 100) / 100, overPct: Math.round(growOverPct * 100) / 100 })})`);
  await page.evaluate(async () => {
    window.__scene3d.setRendererMode('webgl2');
    window.__scene3d.exitVoxelStudio?.();
    await new Promise((resolve) => setTimeout(resolve, 200));
  });

  // Smooth brush wiring and undo: build a small cliff in a fresh voxel, select
  // Smooth in the real select, click the cliff top, and verify intermediate
  // heights appear while distant columns stay put; one undo restores it.
  const smoothStart = await page.evaluate(async () => {
    const ed = window.__scene3d;
    ed.setRendererMode('webgl2');
    ed.setRenderMode('editor');
    ed.setVoxelOutlineMode('edges');
    const blank = ed.addBlankVoxel({ dimensions: [11, 8, 11], name: 'Smooth brush probe' });
    const snap = await ed.sceneSnapshot();
    const obj = snap.doc.objects.find((entry) => entry.id === blank.id);
    const cells = [];
    for (let z = 0; z < 11; z++) for (let x = 0; x < 11; x++) {
      let h = x < 5 ? 2 : 5;
      if (x >= 7 && x <= 8 && z >= 5 && z <= 6) h = 7;
      for (let y = 0; y < h; y++) cells.push({ x, y, z, c: y === h - 1 && x >= 5 ? 1 : 0 });
    }
    obj.voxel = { dimensions: [11, 8, 11], palette: ['#ff9f43', '#38bdf8'], cells, cellSize: 1 };
    ed.exitVoxelStudio?.();
    await ed.loadSceneSnapshot(snap);
    await new Promise((resolve) => setTimeout(resolve, 500));
    ed.enterVoxelStudio(blank.id);
    await new Promise((resolve) => setTimeout(resolve, 450));
    window.__smoothProbeId = blank.id;
    return { id: blank.id, cells: cells.length };
  });
  await page.select('#voxel-brush-mode', 'smooth');
  await page.$eval('#voxel-brush-size-input', (el) => {
    el.value = '3';
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await page.select('#voxel-brush-placement', 'single');
  await new Promise((resolve) => setTimeout(resolve, 250));
  const smoothUi = await page.evaluate(() => {
    const state = window.__scene3d.voxelStudioState();
    return {
      select: document.getElementById('voxel-brush-mode').value,
      mode: state.brush.mode,
      radius: state.brush.radius,
      placement: state.brush.placement,
      hint: document.getElementById('voxel-hud')?.textContent || '',
    };
  });
  const smoothClick = await projectVoxelLocal([0, 1, 0]);
  await page.mouse.move(smoothClick.x, smoothClick.y);
  await new Promise((resolve) => setTimeout(resolve, 160));
  const smoothHover = await page.evaluate(() => window.__scene3d.voxelStudioState().hover);
  const smoothBeforeCells = await page.evaluate(async () => {
    const ed = window.__scene3d;
    const snap = await ed.sceneSnapshot();
    const obj = snap.doc.objects.find((entry) => entry.id === window.__smoothProbeId);
    return obj?.voxel?.cells || [];
  });
  await page.mouse.down();
  await new Promise((resolve) => setTimeout(resolve, 140));
  await page.mouse.up();
  await new Promise((resolve) => setTimeout(resolve, 450));
  const smoothAfter = await page.evaluate(async () => {
    const ed = window.__scene3d;
    const snap = await ed.sceneSnapshot();
    const obj = snap.doc.objects.find((entry) => entry.id === window.__smoothProbeId);
    return obj?.voxel?.cells || [];
  });
  // Undo the smoothing stroke and compare against the pre-click state (the
  // fill above was part of the loaded snapshot, so one undo must restore it).
  await page.keyboard.down('Control');
  await page.keyboard.press('KeyZ');
  await page.keyboard.up('Control');
  await new Promise((resolve) => setTimeout(resolve, 400));
  const smoothUndone = await page.evaluate(async () => {
    const ed = window.__scene3d;
    const snap = await ed.sceneSnapshot();
    const obj = snap.doc.objects.find((entry) => entry.id === window.__smoothProbeId);
    return obj?.voxel?.cells || [];
  });
  const smoothBeforeTopsBrowser = smoothHeights(smoothBeforeCells);
  const smoothAfterTopsBrowser = smoothHeights(smoothAfter);
  const smoothUndoneTops = smoothHeights(smoothUndone);
  const smoothIntermediate = [...new Set([...smoothAfterTopsBrowser.values()].map((entry) => entry.y + 1))]
    .filter((height) => height === 3 || height === 4).length;
  const smoothFarUnchanged = smoothAfterTopsBrowser.get('0,0')?.y === smoothBeforeTopsBrowser.get('0,0')?.y
    && smoothAfterTopsBrowser.get('0,0')?.y === smoothUndoneTops.get('0,0')?.y;
  const smoothStrokeCellsChanged = JSON.stringify(smoothAfter) !== JSON.stringify(smoothBeforeCells);
  const smoothUndoRestored = JSON.stringify(smoothUndone) === JSON.stringify(smoothBeforeCells);
  check(Boolean(smoothHover && !smoothHover.empty) && smoothUi.select === 'smooth'
    && smoothUi.mode === 'smooth' && smoothUi.radius === 3 && smoothUi.placement === 'single'
    && smoothUi.hint.includes('smooth'),
  `Smooth brush mode is wired through the UI select, HUD and studio state (${JSON.stringify({ hover: smoothHover?.cell, smoothUi })})`);
  check(smoothStrokeCellsChanged && smoothIntermediate > 0 && smoothFarUnchanged
    && smoothUndoRestored,
  `clicking the Smooth brush ramps a cliff while preserving distant columns and one undo restores the volume (${JSON.stringify({ before: smoothStart.cells, after: smoothAfter.length, intermediate: smoothIntermediate, far: smoothFarUnchanged, undo: smoothUndoRestored })})`);

  // Block masks including Air, plus saved brush/shape setups on the bottom hotbar.
  const maskStart = await page.evaluate(async () => {
    const ed = window.__scene3d;
    ed.setRendererMode('webgl2');
    ed.setRenderMode('editor');
    const blank = ed.addBlankVoxel({ dimensions: [5, 2, 5], name: 'Mask and hotbar probe' });
    const snap = await ed.sceneSnapshot();
    const obj = snap.doc.objects.find((entry) => entry.id === blank.id);
    const cells = [];
    for (let z = 0; z < 5; z++) for (let x = 0; x < 5; x++) cells.push({ x, y: 0, z, c: 0 });
    obj.voxel = { dimensions: [5, 2, 5], palette: ['#ff0000', '#00ff00'], cells, cellSize: 1 };
    ed.exitVoxelStudio?.();
    await ed.loadSceneSnapshot(snap);
    await new Promise((resolve) => setTimeout(resolve, 500));
    ed.enterVoxelStudio(blank.id);
    await new Promise((resolve) => setTimeout(resolve, 500));
    window.__maskProbeId = blank.id;
    for (const preset of ed.voxelStudioState().hotbar) ed.voxelStudioAction('removeHotbarSlot', preset.id);
    ed.voxelStudioSetTool('brush');
    ed.voxelStudioSetOptions({
      brushMode: 'place', brushShape: 'cube', brushRadius: 0, brushPlacement: 'single', brushSpeed: 100,
    });
    ed.voxelStudioSetColor('#0000ff');
    ed.voxelStudioAction('setBlockMask', { mode: 'off', blocks: [] });
    return { id: blank.id, cells: cells.length };
  });
  const maskState = () => page.evaluate(() => {
    const st = window.__scene3d.voxelStudioState();
    return {
      tool: st.tool,
      brush: st.brush,
      shape: st.shape,
      block: st.block,
      blockShape: st.blockShape,
      mask: st.mask,
      hotbar: st.hotbar,
      hotbarSaveDisabled: document.getElementById('voxel-hotbar-save')?.disabled,
      slotCount: document.querySelectorAll('.voxel-hotbar-slot').length,
    };
  });
  const maskCells = () => page.evaluate(async () => {
    const snap = await window.__scene3d.sceneSnapshot();
    const obj = snap.doc.objects.find((entry) => entry.id === window.__maskProbeId);
    return (obj?.voxel?.cells || []).map((cell) => `${cell.x},${cell.y},${cell.z}:${cell.c}`).sort();
  });
  const floorPoint = await projectVoxelLocal([0, 0, 0]);
  await page.mouse.move(floorPoint.x, floorPoint.y);
  await new Promise((resolve) => setTimeout(resolve, 180));
  const floorHover = await page.evaluate(() => window.__scene3d.voxelStudioState().hover);
  const maskUiBefore = await page.evaluate(() => ({
    hasSection: Boolean(document.getElementById('voxel-mask-section')),
    hasHotbar: Boolean(document.getElementById('voxel-hotbar')),
    options: [...document.querySelectorAll('#voxel-mask-mode option')].map((option) => option.value),
    mode: document.getElementById('voxel-mask-mode')?.value,
    chips: [...document.querySelectorAll('#voxel-mask-blocks .voxel-mask-block')].map((button) => button.dataset.maskBlock),
    info: document.getElementById('voxel-mask-info')?.textContent,
    saveLabel: document.getElementById('voxel-hotbar-save')?.textContent,
  }));
  check(maskUiBefore.hasSection && maskUiBefore.hasHotbar
    && maskUiBefore.options.join('|') === 'off|only|except'
    && maskUiBefore.mode === 'off'
    && maskUiBefore.chips.includes('air')
    && maskUiBefore.chips.includes('#ff0000') && maskUiBefore.chips.includes('#00ff00')
    && maskUiBefore.info === 'Mask off' && maskUiBefore.saveLabel === '+ Save',
  `mask controls include Air and palette blocks; bottom hotbar has a save button (${JSON.stringify(maskUiBefore)})`);

  await page.evaluate(() => document.querySelector('#voxel-mask-blocks [data-mask-block="#ff0000"]')?.click());
  await new Promise((resolve) => setTimeout(resolve, 120));
  const maskOnlyRed = await maskState();
  const maskInfoOnlyRed = await page.$eval('#voxel-mask-info', (el) => el.textContent);
  check(maskOnlyRed.mask.mode === 'only' && maskOnlyRed.mask.blocks.join('|') === '#ff0000'
    && maskOnlyRed.mask.active === true && maskInfoOnlyRed === 'Only replace: #ff0000',
  `clicking a mask chip while Off selects Only replace with that block (${JSON.stringify({ maskOnlyRed, maskInfoOnlyRed })})`);
  await page.mouse.click(floorPoint.x, floorPoint.y);
  await new Promise((resolve) => setTimeout(resolve, 350));
  const cellsAfterBlockedPlace = await maskCells();
  check(floorHover?.cell?.join(',') === '2,0,2' && cellsAfterBlockedPlace.length === maskStart.cells,
    `only-red mask refuses placing into Air above the red floor (${JSON.stringify({ floorHover: floorHover?.cell, cells: cellsAfterBlockedPlace.length })})`);

  await page.click('#voxel-mask-clear');
  await page.evaluate(() => document.querySelector('#voxel-mask-blocks [data-mask-block="air"]')?.click());
  await new Promise((resolve) => setTimeout(resolve, 120));
  const maskAirOnly = await maskState();
  check(maskAirOnly.mask.mode === 'only' && maskAirOnly.mask.blocks.join('|') === 'air',
    `clearing and picking Air gives an only-air mask (${JSON.stringify(maskAirOnly.mask)})`);
  await page.mouse.click(floorPoint.x, floorPoint.y);
  await new Promise((resolve) => setTimeout(resolve, 400));
  const cellsAfterAirPlace = await maskCells();
  check(cellsAfterAirPlace.length === maskStart.cells + 1 && cellsAfterAirPlace.includes('2,1,2:2'),
    `only-air mask allows placing into the empty cell above the floor (${JSON.stringify(cellsAfterAirPlace.slice(-3))})`);

  await page.click('#voxel-mask-clear');
  await page.select('#voxel-mask-mode', 'except');
  await page.evaluate(() => document.querySelector('#voxel-mask-blocks [data-mask-block="#ff0000"]')?.click());
  await page.evaluate(() => window.__scene3d.voxelStudioSetOptions({ brushMode: 'erase' }));
  await new Promise((resolve) => setTimeout(resolve, 150));
  const bluePoint = await projectVoxelLocal([0, 1, 0]);
  await page.mouse.move(bluePoint.x, bluePoint.y);
  await new Promise((resolve) => setTimeout(resolve, 150));
  await page.mouse.click(bluePoint.x, bluePoint.y);
  await new Promise((resolve) => setTimeout(resolve, 350));
  const cellsAfterBlueErase = await maskCells();
  check(cellsAfterBlueErase.length === maskStart.cells
    && !cellsAfterBlueErase.some((entry) => entry.startsWith('2,1,2:')),
  `do-not-replace red mask still erases the blue cell (${JSON.stringify(cellsAfterBlueErase.slice(-3))})`);
  await page.mouse.click(floorPoint.x, floorPoint.y);
  await new Promise((resolve) => setTimeout(resolve, 350));
  const cellsAfterProtectedErase = await maskCells();
  check(cellsAfterProtectedErase.length === maskStart.cells
    && cellsAfterProtectedErase.includes('2,0,2:0'),
  `do-not-replace red mask protects the red floor from erase (${JSON.stringify({ cells: cellsAfterProtectedErase.length })})`);

  await page.evaluate(() => {
    const ed = window.__scene3d;
    ed.voxelStudioSetTool('brush');
    ed.voxelStudioSetShape('slab');
    ed.voxelStudioSetOptions({
      brushMode: 'paint', brushShape: 'sphere', brushRadius: 2, brushPlacement: 'single', brushSpeed: 100,
    });
    ed.voxelStudioSetColor('#00ff00');
    ed.voxelStudioAction('setBlockMask', { mode: 'except', blocks: ['#ff0000'] });
  });
  await new Promise((resolve) => setTimeout(resolve, 200));
  await page.click('#voxel-hotbar-save');
  await new Promise((resolve) => setTimeout(resolve, 250));
  const savedBrush = await page.evaluate(() => {
    const st = window.__scene3d.voxelStudioState();
    const slot = document.querySelector('.voxel-hotbar-slot');
    return {
      hotbar: st.hotbar,
      title: slot?.title || '',
      aria: slot?.getAttribute('aria-pressed'),
      size: slot?.querySelector('.hotbar-size')?.textContent || '',
      mode: slot?.querySelector('.hotbar-mode')?.textContent || '',
      hasIcon: Boolean(slot?.querySelector('.hotbar-icon')),
      hasShape: Boolean(slot?.querySelector('svg.hotbar-shape')),
      circle: Boolean(slot?.querySelector('svg.hotbar-shape circle')),
      blockColor: slot?.querySelector('.hotbar-block .voxel-block-fallback')?.style?.background || '',
      hasBlock: Boolean(slot?.querySelector('.hotbar-block .voxel-block-thumb')),
      maskBadge: slot?.querySelector('.hotbar-mask')?.className || '',
      maskChips: slot?.querySelectorAll('.hotbar-mask-chip').length || 0,
    };
  });
  check(savedBrush.hotbar.length === 1 && savedBrush.hotbar[0].tool === 'brush'
    && savedBrush.title.includes('Brush · sphere r2 · paint · #00ff00 slab · Do not replace: #ff0000')
    && savedBrush.aria === 'true' && savedBrush.hasIcon && savedBrush.hasShape && savedBrush.circle
    && savedBrush.size === 'r2' && savedBrush.mode === 'PAINT'
    && savedBrush.hasBlock && savedBrush.blockColor === 'rgb(0, 255, 0)'
    && savedBrush.maskBadge.includes('mode-except') && savedBrush.maskChips === 1,
  `saving a brush adds a hotbar slot whose icon shows its shape, size, block and mask (${JSON.stringify(savedBrush)})`);

  await page.evaluate(() => {
    const ed = window.__scene3d;
    ed.voxelStudioSetTool('shape');
    ed.voxelStudioSetOptions({ shapeKind: 'box', shapeOrigin: 'center', shapeBoxMode: 'hollow' });
    ed.voxelStudioSetShape('slab');
    ed.voxelStudioSetColor('#0000ff');
    ed.voxelStudioAction('setBlockMask', { mode: 'only', blocks: ['air'] });
  });
  await new Promise((resolve) => setTimeout(resolve, 200));
  await page.click('#voxel-hotbar-save');
  await new Promise((resolve) => setTimeout(resolve, 250));
  const savedShape = await page.evaluate(() => {
    const st = window.__scene3d.voxelStudioState();
    const slots = [...document.querySelectorAll('.voxel-hotbar-slot')];
    const slot = slots[1];
    return {
      hotbar: st.hotbar,
      count: slots.length,
      title: slot?.title || '',
      size: slot?.querySelector('.hotbar-size')?.textContent || '',
      mode: slot?.querySelector('.hotbar-mode')?.textContent || '',
      polygons: slot?.querySelectorAll('svg.hotbar-shape polygon').length || 0,
      blockColor: slot?.querySelector('.hotbar-block .voxel-block-fallback')?.style?.background || '',
      maskBadge: slot?.querySelector('.hotbar-mask')?.className || '',
      airChip: Boolean(slot?.querySelector('.hotbar-mask-chip .voxel-mask-air-icon')),
      aria: slot?.getAttribute('aria-pressed'),
    };
  });
  check(savedShape.count === 2 && savedShape.hotbar[1].tool === 'shape'
    && savedShape.title.includes('Shape · box center · shape · #0000ff slab · Only replace: Air')
    && savedShape.size === 'box' && savedShape.mode === 'SHAPE' && savedShape.polygons >= 3
    && savedShape.blockColor === 'rgb(0, 0, 255)'
    && savedShape.maskBadge.includes('mode-only') && savedShape.airChip && savedShape.aria === 'true',
  `saving a shape adds a second hotbar slot with its own shape, block and Air mask icon (${JSON.stringify(savedShape)})`);

  await page.evaluate(() => {
    const ed = window.__scene3d;
    ed.voxelStudioSetTool('select');
    ed.voxelStudioAction('setBlockMask', { mode: 'off', blocks: [] });
    ed.voxelStudioSetColor('#ff0000');
  });
  await new Promise((resolve) => setTimeout(resolve, 120));
  const saveDisabledOnSelect = await page.evaluate(
    () => document.getElementById('voxel-hotbar-save')?.disabled === true,
  );
  await page.click('.voxel-hotbar-slot[data-hotbar-index="1"]');
  await new Promise((resolve) => setTimeout(resolve, 300));
  await page.screenshot({ path: join(OUT, 'mask-hotbar.png'), timeout: 30_000 });
  const appliedBrush = await page.evaluate(() => {
    const st = window.__scene3d.voxelStudioState();
    return {
      tool: st.tool,
      brush: st.brush,
      block: st.block,
      blockShape: st.blockShape,
      mask: st.mask,
      selected: [...document.querySelectorAll('.voxel-hotbar-slot')].map((slot) => slot.getAttribute('aria-pressed')),
      saveDisabled: document.getElementById('voxel-hotbar-save')?.disabled,
    };
  });
  check(appliedBrush.tool === 'brush' && appliedBrush.brush.shape === 'sphere'
    && appliedBrush.brush.mode === 'paint' && appliedBrush.brush.radius === 2
    && appliedBrush.block === '#00ff00' && appliedBrush.blockShape === 'slab'
    && appliedBrush.mask.mode === 'except' && appliedBrush.mask.blocks.join('|') === '#ff0000'
    && appliedBrush.selected.join('|') === 'true|false' && appliedBrush.saveDisabled === false,
  `clicking a hotbar slot restores its brush settings, block and mask (${JSON.stringify(appliedBrush)})`);

  await page.evaluate(() => document.activeElement?.blur?.());
  await page.keyboard.down('Alt');
  await page.keyboard.press('Digit2');
  await page.keyboard.up('Alt');
  await new Promise((resolve) => setTimeout(resolve, 300));
  const appliedShape = await page.evaluate(() => {
    const st = window.__scene3d.voxelStudioState();
    return {
      tool: st.tool,
      shape: st.shape,
      block: st.block,
      blockShape: st.blockShape,
      mask: st.mask,
      selected: [...document.querySelectorAll('.voxel-hotbar-slot')].map((slot) => slot.getAttribute('aria-pressed')),
    };
  });
  check(appliedShape.tool === 'shape' && appliedShape.shape.kind === 'box'
    && appliedShape.shape.origin === 'center' && appliedShape.shape.boxMode === 'hollow'
    && appliedShape.block === '#0000ff' && appliedShape.blockShape === 'slab'
    && appliedShape.mask.mode === 'only' && appliedShape.mask.blocks.join('|') === 'air'
    && appliedShape.selected.join('|') === 'false|true',
  `Alt+number keys swap hotbar setups and the active slot tracks the restored configuration (${JSON.stringify(appliedShape)})`);

  const persistedHotbar = await page.evaluate(() => {
    const raws = JSON.parse(localStorage.getItem('setpiece-voxel-hotbar-v1') || '[]');
    return {
      count: raws.length,
      tools: raws.map((entry) => entry.tool),
      masks: raws.map((entry) => entry.mask?.mode),
      blocks: raws.map((entry) => (entry.mask?.blocks || []).join('|')),
    };
  });
  check(persistedHotbar.count === 2 && persistedHotbar.tools.join('|') === 'brush|shape'
    && persistedHotbar.masks.join('|') === 'except|only'
    && persistedHotbar.blocks.join(';') === '#ff0000;air',
  `saved brush/shape setups and their masks persist in localStorage (${JSON.stringify(persistedHotbar)})`);

  await page.click('#voxel-hotbar-save');
  await new Promise((resolve) => setTimeout(resolve, 150));
  const dedupeCount = await page.evaluate(() => window.__scene3d.voxelStudioState().hotbar.length);
  await page.evaluate(() => {
    const removes = [...document.querySelectorAll('.voxel-hotbar-remove')];
    removes[1]?.click();
  });
  await new Promise((resolve) => setTimeout(resolve, 200));
  const afterRemove = await page.evaluate(() => ({
    count: window.__scene3d.voxelStudioState().hotbar.length,
    dom: document.querySelectorAll('.voxel-hotbar-slot').length,
    stored: JSON.parse(localStorage.getItem('setpiece-voxel-hotbar-v1') || '[]').length,
  }));
  check(dedupeCount === 2 && afterRemove.count === 1 && afterRemove.dom === 1 && afterRemove.stored === 1
    && saveDisabledOnSelect,
  `saving an unchanged setup dedupes, the slot × removes it, and Save disables outside Brush/Shapes (${JSON.stringify({ dedupeCount, afterRemove, saveDisabledOnSelect })})`);
  await page.evaluate(() => window.__scene3d.exitVoxelStudio?.());

  // WorldEdit-style two-corner selection alongside existing drag-box selection.
  const selectStart = await page.evaluate(async () => {
    const ed = window.__scene3d;
    ed.setRendererMode('webgl2');
    ed.setRenderMode('editor');
    const blank = ed.addBlankVoxel({ dimensions: [8, 6, 8], name: 'Corner select probe' });
    const snap = await ed.sceneSnapshot();
    const obj = snap.doc.objects.find((entry) => entry.id === blank.id);
    const cells = [];
    for (let z = 0; z < 8; z++) for (let y = 0; y < 6; y++) for (let x = 0; x < 8; x++) {
      cells.push({ x, y, z, c: (x + z) % 2 });
    }
    obj.voxel = { dimensions: [8, 6, 8], palette: ['#6b3d22', '#b06a3b'], cells, cellSize: 1 };
    ed.exitVoxelStudio?.();
    await ed.loadSceneSnapshot(snap);
    await new Promise((resolve) => setTimeout(resolve, 500));
    ed.enterVoxelStudio(blank.id);
    await new Promise((resolve) => setTimeout(resolve, 500));
    window.__selectProbeId = blank.id;
    ed.voxelStudioSetTool('select');
    return { id: blank.id, cells: cells.length };
  });
  const selectModeState = () => page.evaluate(() => {
    const st = window.__scene3d.voxelStudioState();
    return {
      active: st.active,
      mode: st.selectionMode,
      corner: st.selectCorner,
      selection: st.selection,
      activeButtons: {
        box: document.getElementById('voxel-select-box')?.classList.contains('active'),
        corners: document.getElementById('voxel-select-corners')?.classList.contains('active'),
        wand: document.getElementById('voxel-select-wand')?.classList.contains('active'),
      },
      hint: document.getElementById('voxel-hud')?.textContent || '',
    };
  });
  const hoverAt = async (point) => {
    await page.mouse.move(point.x, point.y);
    await new Promise((resolve) => setTimeout(resolve, 150));
    return page.evaluate(() => window.__scene3d.voxelStudioState().hover);
  };
  const findHoverPoints = async (center, need, offsets) => {
    const found = [];
    for (const [dx, dy] of offsets) {
      const point = { x: center.x + dx, y: center.y + dy };
      const hover = await hoverAt(point);
      if (!hover?.cell) continue;
      const key = hover.cell.join(',');
      if (found.some((entry) => entry.key === key)) continue;
      found.push({ point, hover, key });
      if (found.length >= need) break;
    }
    return found;
  };
  const selectButtons = await page.evaluate(() => ({
    hasCorners: Boolean(document.getElementById('voxel-select-corners')),
    labels: ['voxel-select-box', 'voxel-select-corners', 'voxel-select-wand']
      .map((id) => document.getElementById(id)?.textContent?.trim() || ''),
    groupClass: document.getElementById('voxel-select-corners')?.parentElement?.className || '',
  }));
  await page.click('#voxel-select-corners');
  await new Promise((resolve) => setTimeout(resolve, 120));
  const cornersMode = await selectModeState();
  check(selectButtons.hasCorners && selectButtons.labels.join('|') === 'Drag box|Corners|Magic wand'
    && selectButtons.groupClass.includes('three')
    && cornersMode.mode === 'corners' && cornersMode.activeButtons.corners && !cornersMode.activeButtons.box
    && cornersMode.hint.includes('Click two corners separately'),
  `select panel adds a Corners mode beside Drag box and Magic wand (${JSON.stringify({ selectButtons, cornersMode })})`);

  const selectCenter = await projectVoxelLocal([0, 0, 0]);
  const cornerOffsets = [[-70, -40], [70, -40], [-70, 40], [70, 40], [0, 0], [-40, 0], [40, 0], [0, -35], [0, 35]];
  const firstCorners = await findHoverPoints(selectCenter, 1, cornerOffsets);
  const cornerA = firstCorners[0];
  check(Boolean(cornerA), `found a visible first corner on the probe cube (${JSON.stringify(cornerA?.hover?.cell)})`);
  await page.mouse.click(cornerA.point.x, cornerA.point.y);
  await new Promise((resolve) => setTimeout(resolve, 180));
  const pendingFirst = await selectModeState();
  check(pendingFirst.corner && pendingFirst.corner.start.join(',') === cornerA.key
    && pendingFirst.selection === null && pendingFirst.hint.includes('Click the opposite corner'),
  `first corner click stores a pending anchor without completing the selection (${JSON.stringify({ hoverA: cornerA.key, pendingFirst })})`);
  const previewPoint = { x: selectCenter.x + 44, y: selectCenter.y + 30 };
  await hoverAt(previewPoint);
  await page.screenshot({ path: join(OUT, 'select-corners.png'), timeout: 30_000 });

  // Orbit between clicks: the pending corner and preview survive right-drag.
  const viewBeforeOrbit = await page.evaluate(() => JSON.parse(JSON.stringify(window.__scene3d.measure().view)));
  await page.mouse.move(selectCenter.x, selectCenter.y);
  await page.mouse.down({ button: 'right' });
  await page.mouse.move(selectCenter.x + 48, selectCenter.y - 22, { steps: 6 });
  await page.mouse.up({ button: 'right' });
  await new Promise((resolve) => setTimeout(resolve, 300));
  const afterOrbit = await page.evaluate(() => ({
    view: JSON.parse(JSON.stringify(window.__scene3d.measure().view)),
    corner: window.__scene3d.voxelStudioState().selectCorner,
  }));
  check(afterOrbit.corner && afterOrbit.corner.start.join(',') === cornerA.key
    && (Math.abs(afterOrbit.view.yaw - viewBeforeOrbit.yaw) > 0.005
      || Math.abs(afterOrbit.view.pitch - viewBeforeOrbit.pitch) > 0.005),
  `orbiting between corner clicks keeps the pending anchor (${JSON.stringify({ from: viewBeforeOrbit, to: afterOrbit.view, corner: afterOrbit.corner })})`);

  const selectCenterB = await projectVoxelLocal([0, 0, 0]);
  const secondCandidates = await findHoverPoints(
    selectCenterB,
    1,
    cornerOffsets.map(([dx, dy]) => [-dx, -dy]).concat(cornerOffsets),
  );
  const cornerB = secondCandidates[0];
  check(Boolean(cornerB) && cornerB.key !== cornerA.key,
    `found a distinct second corner after orbiting (${JSON.stringify(cornerB?.hover?.cell)})`);
  await page.mouse.click(cornerB.point.x, cornerB.point.y);
  await new Promise((resolve) => setTimeout(resolve, 240));
  const completedBox = await selectModeState();
  const cornerACell = cornerA.key.split(',').map(Number);
  const cornerBCell = cornerB.key.split(',').map(Number);
  const expectedMin = [0, 1, 2].map((axis) => Math.min(cornerACell[axis], cornerBCell[axis]));
  const expectedMax = [0, 1, 2].map((axis) => Math.max(cornerACell[axis], cornerBCell[axis]));
  const expectedCells = (expectedMax[0] - expectedMin[0] + 1)
    * (expectedMax[1] - expectedMin[1] + 1)
    * (expectedMax[2] - expectedMin[2] + 1);
  check(completedBox.corner === null && completedBox.selection?.kind === 'box'
    && completedBox.selection.min.join(',') === expectedMin.join(',')
    && completedBox.selection.max.join(',') === expectedMax.join(',')
    && completedBox.selection.cells === expectedCells,
  `second corner click completes the box through the orbited view (${JSON.stringify({ a: cornerA.key, b: cornerB.key, selection: completedBox.selection })})`);

  // Shift on the first corner stores the add modifier and completes as an add.
  const pairCenter = await projectVoxelLocal([0, 0, 0]);
  const pair = await findHoverPoints(pairCenter, 2, cornerOffsets);
  await page.keyboard.down('Shift');
  await page.mouse.click(pair[0].point.x, pair[0].point.y);
  await page.keyboard.up('Shift');
  await new Promise((resolve) => setTimeout(resolve, 160));
  const shiftPending = await selectModeState();
  await page.mouse.move(pair[1].point.x, pair[1].point.y);
  await new Promise((resolve) => setTimeout(resolve, 120));
  await page.mouse.click(pair[1].point.x, pair[1].point.y);
  await new Promise((resolve) => setTimeout(resolve, 220));
  const multiSelection = await selectModeState();
  check(shiftPending.corner?.mode === 'add' && multiSelection.corner === null
    && multiSelection.selection?.kind === 'multi' && multiSelection.selection.regions === 2,
  `Shift held on the first corner adds the completed box to the selection (${JSON.stringify({ shiftPending: shiftPending.corner, selection: multiSelection.selection })})`);

  // Escape cancels a pending corner without leaving the studio.
  await page.mouse.click(pair[0].point.x, pair[0].point.y);
  await new Promise((resolve) => setTimeout(resolve, 160));
  const beforeEscape = await selectModeState();
  await page.keyboard.press('Escape');
  await new Promise((resolve) => setTimeout(resolve, 180));
  const afterEscape = await selectModeState();
  check(Boolean(beforeEscape.corner) && afterEscape.active && afterEscape.corner === null
    && afterEscape.selection?.regions === multiSelection.selection.regions
    && afterEscape.hint.includes('Click two corners separately'),
  `Escape cancels only the pending corner and keeps the selection (${JSON.stringify({ before: beforeEscape.corner, after: afterEscape })})`);

  await page.click('#voxel-select-box');
  await new Promise((resolve) => setTimeout(resolve, 120));
  const backToDrag = await selectModeState();
  check(backToDrag.mode === 'box' && backToDrag.activeButtons.box && !backToDrag.activeButtons.corners,
    `switching back to Drag box restores the drag-select mode (${JSON.stringify(backToDrag.activeButtons)})`);

  // Brush mode hotkeys: 1-5 direct, B cycle / Shift+B reverse, Alt+1-9 hotbar.
  await page.evaluate(() => {
    const ed = window.__scene3d;
    ed.voxelStudioSetTool('brush');
    ed.voxelStudioSetOptions({ brushMode: 'place', brushShape: 'cube', brushRadius: 0, brushPlacement: 'auto' });
    document.activeElement?.blur?.();
  });
  await new Promise((resolve) => setTimeout(resolve, 150));
  const brushHotkeyUi = await page.evaluate(() => ({
    title: document.getElementById('voxel-brush-mode')?.title || '',
    hint: document.querySelector('[data-voxel-panel="brush"] .voxel-hint')?.textContent || '',
    hotbar: window.__scene3d.voxelStudioState().hotbar.length,
  }));
  const brushHotkeyState = () => page.evaluate(() => {
    const st = window.__scene3d.voxelStudioState();
    return {
      tool: st.tool,
      mode: st.brush.mode,
      shape: st.brush.shape,
      radius: st.brush.radius,
      select: document.getElementById('voxel-brush-mode')?.value,
      hud: document.getElementById('voxel-hud')?.textContent || '',
    };
  });
  const directModes = {};
  for (const [key, expected] of [['2', 'erase'], ['3', 'paint'], ['4', 'reshape'], ['5', 'smooth'], ['1', 'place']]) {
    await page.keyboard.press(key);
    await new Promise((resolve) => setTimeout(resolve, 120));
    directModes[expected] = await brushHotkeyState();
  }
  check(brushHotkeyUi.title.includes('1 Place') && brushHotkeyUi.title.includes('Apply block')
    && brushHotkeyUi.title.includes('B cycles') && brushHotkeyUi.hint.includes('Press 1-5')
    && Object.entries(directModes).every(([mode, got]) => got.mode === mode && got.select === mode
      && got.tool === 'brush' && got.hud.includes(mode)),
  `1-5 select Place/Erase/Paint/Apply/Smooth directly while Brush is active (${JSON.stringify({ ui: brushHotkeyUi, directModes })})`);
  check(directModes.place.shape === 'cube' && directModes.place.radius === 0 && brushHotkeyUi.hotbar === 1,
    `plain 1 changes Place mode without firing the hotbar shortcut (${JSON.stringify({ place: directModes.place, hotbar: brushHotkeyUi.hotbar })})`);

  const cycleSequence = [
    { shift: false }, { shift: false },
    { shift: true }, { shift: true }, { shift: true },
    { shift: false },
  ];
  const cycleModes = [];
  for (const step of cycleSequence) {
    if (step.shift) await page.keyboard.down('Shift');
    await page.keyboard.press('b');
    if (step.shift) await page.keyboard.up('Shift');
    await new Promise((resolve) => setTimeout(resolve, 100));
    cycleModes.push((await brushHotkeyState()).mode);
  }
  check(cycleModes.join('|') === 'erase|paint|erase|place|smooth|place',
    `B cycles brush modes forward and Shift+B reverses with wrap (${JSON.stringify(cycleModes)})`);

  await page.evaluate(() => window.__scene3d.voxelStudioSetTool('select'));
  await new Promise((resolve) => setTimeout(resolve, 100));
  await page.keyboard.press('b');
  await new Promise((resolve) => setTimeout(resolve, 140));
  const brushFromOtherTool = await brushHotkeyState();
  check(brushFromOtherTool.tool === 'brush' && brushFromOtherTool.mode === 'place',
    `B switches from another tool to the Brush tool without changing its mode (${JSON.stringify(brushFromOtherTool)})`);

  await page.evaluate(() => document.activeElement?.blur?.());
  await page.keyboard.down('Alt');
  await page.keyboard.press('Digit1');
  await page.keyboard.up('Alt');
  await new Promise((resolve) => setTimeout(resolve, 220));
  const altHotbar = await brushHotkeyState();
  check(altHotbar.tool === 'brush' && altHotbar.shape === 'sphere' && altHotbar.radius === 2
    && altHotbar.mode === 'paint',
  `Alt+1 applies the first saved hotbar setup (${JSON.stringify(altHotbar)})`);
  await page.keyboard.press('2');
  await new Promise((resolve) => setTimeout(resolve, 120));
  const afterAltDigit = await brushHotkeyState();
  check(afterAltDigit.mode === 'erase' && afterAltDigit.shape === 'sphere' && afterAltDigit.radius === 2,
    `plain digits change only the brush mode after a hotbar setup is applied (${JSON.stringify(afterAltDigit)})`);
  await page.keyboard.press('3');
  await new Promise((resolve) => setTimeout(resolve, 120));
  await page.screenshot({ path: join(OUT, 'brush-hotkeys.png'), timeout: 30_000 });
  await page.evaluate(() => window.__scene3d.exitVoxelStudio?.());

  await page.close();
} finally {
  await browser.close();
  await server.close();
}

// Mesh rebuild timing for a representative editable volume (pure Node).
{
  const cells = [];
  for (let z = 0; z < 24; z++) for (let y = 0; y < 16; y++) for (let x = 0; x < 12; x++) {
    if (x === 5 && y > 2 && y < 13) continue;
    cells.push({ x, y, z, c: (x + y + z) % 3, s: (x + y) % 17 === 0 ? 'slab' : ((x + z) % 23 === 0 ? 'slope:+x:2' : undefined) });
  }
  const volume = { dimensions: [12, 16, 24], palette: ['#6b3d22', '#b06a3b', '#00ff00'], cellSize: 1, cells };
  const started = performance.now();
  const mesh = voxelMesh(volume);
  metrics.mesh = {
    cells: cells.length,
    faces: mesh.faces,
    triangles: mesh.triangleCount,
    meshMs: Math.round((performance.now() - started) * 100) / 100,
  };
}

metrics.checks = checkCount;
writeFileSync(join(OUT, 'report.json'), JSON.stringify({ ok: failures.length === 0 && errors.length === 0, checks: checkCount, metrics, failures, errors }, null, 2));
if (errors.length) console.error(errors.join('\n'));
if (failures.length) {
  console.error(`voxel-edit-check failed:\n  - ${failures.join('\n  - ')}`);
  process.exit(1);
}
console.log(JSON.stringify({ ok: true, checks: checkCount, metrics }, null, 2));
