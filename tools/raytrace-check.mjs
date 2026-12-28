#!/usr/bin/env node
// Deterministic voxel ray-tracing data / CPU reference checks.
//
// Pins the packed 3D-texture layout and the DDA march used by the WebGL2
// shader (runtime/backend-webgl2.js) so a shader change can be compared with a
// deterministic oracle.

import assert from 'node:assert/strict';
import {
  buildVoxelRaytraceData,
  voxelRaytraceKey,
  decodeRaytraceEmission,
  encodeRaytraceEmission,
  sampleVoxelRaytraceCell,
  traceVoxelRay,
  traceVoxelLocalRay,
  VOXEL_RAYTRACE_MAX_DIMENSION,
} from '../engine/src/voxel-raytrace.js';
import { buildVoxelBlockTable } from '../engine/src/voxel-blocks.js';

let count = 0;
const check = (name, fn) => {
  count += 1;
  try {
    fn();
    console.log(`  ok  ${name}`);
  } catch (error) {
    console.error(` FAIL ${name}: ${error.message}`);
    process.exitCode = 1;
  }
};

const volume = {
  dimensions: [5, 4, 6],
  cellSize: 2,
  palette: ['minecraft:stone', 'minecraft:glowstone', 'minecraft:lava'],
  cells: [
    { x: 1, y: 1, z: 1, c: 0 },
    { x: 1, y: 1, z: 2, c: 1 },
    { x: 3, y: 2, z: 4, c: 2 },
  ],
};
const table = buildVoxelBlockTable(volume, {}, null);
const raytrace = buildVoxelRaytraceData(volume, table);

check('packed volume dimensions, row layout and occupied count', () => {
  assert.deepEqual(raytrace.dimensions, [5, 4, 6]);
  assert.equal(raytrace.data.length, 5 * 4 * 6 * 4);
  assert.equal(raytrace.occupied, 3);
  assert.equal(raytrace.emissive, 2);
  const stone = sampleVoxelRaytraceCell(raytrace, 1, 1, 1);
  assert.ok(stone);
  assert.equal(stone.emission, 0);
  assert.equal(sampleVoxelRaytraceCell(raytrace, 0, 0, 0), null);
});

check('emission and occupancy share the alpha byte', () => {
  assert.equal(encodeRaytraceEmission(0), 16);
  assert.equal(encodeRaytraceEmission(15), 255);
  for (let level = 0; level <= 15; level++) {
    assert.equal(decodeRaytraceEmission(encodeRaytraceEmission(level)), level);
  }
  assert.equal(decodeRaytraceEmission(0), -1);
  const glow = sampleVoxelRaytraceCell(raytrace, 1, 1, 2);
  assert.equal(glow.emission, 15);
  const lava = sampleVoxelRaytraceCell(raytrace, 3, 2, 4);
  assert.equal(lava.emission, 15);
});

check('dimensions are clamped to the supported raytrace limit', () => {
  const huge = buildVoxelRaytraceData({
    dimensions: [400, 2, 300],
    palette: ['minecraft:stone'],
    cells: [{ x: 0, y: 0, z: 0, c: 0 }],
  });
  assert.deepEqual(huge.dimensions, [VOXEL_RAYTRACE_MAX_DIMENSION, 2, VOXEL_RAYTRACE_MAX_DIMENSION]);
  assert.equal(huge.data.length, VOXEL_RAYTRACE_MAX_DIMENSION * 2 * VOXEL_RAYTRACE_MAX_DIMENSION * 4);
});

check('DDA hits the nearest occupied cell from outside the grid', () => {
  const hit = traceVoxelRay(raytrace, [1.5, 1.5, -2], [0, 0, 1]);
  assert.ok(hit);
  assert.deepEqual(hit.cell, [1, 1, 1]);
  assert.equal(hit.emission, 0);
  const through = traceVoxelRay(raytrace, [1.5, 1.5, -2], [0, 0, 1], { maxSteps: 128 });
  assert.deepEqual(through.cell, [1, 1, 1], 'stone occludes the glowstone behind it');
});

check('DDA misses when the ray leaves the volume or moves away', () => {
  assert.equal(traceVoxelRay(raytrace, [-3, 1.5, 1.5], [-1, 0, 0]), null);
  assert.equal(traceVoxelRay(raytrace, [1.5, 8, 1.5], [0, 1, 0]), null);
  assert.equal(traceVoxelRay(raytrace, [0.5, 0.5, 0.5], [0, 0, 0]), null);
});

check('diagonal rays march through cell boundaries deterministically', () => {
  const hit = traceVoxelRay(raytrace, [4.8, 0.2, 4.5], [-1, 1.5, 0]);
  assert.ok(hit);
  assert.deepEqual(hit.cell, [3, 2, 4]);
  assert.equal(hit.emission, 15);
});

check('local-space helpers map centered mesh coordinates into grid space', () => {
  // cellSize=2, dims [5,4,6]: cell (1,1,1) spans local x [-3,-1], y [-2,0], z [-4,-2].
  const localHit = traceVoxelLocalRay(raytrace, [-4, -1, -5], [0, 0, 1]);
  assert.equal(localHit, null, 'x=-4 maps to cell column 0, so the ray misses the occupied column 1');
  const hit = traceVoxelLocalRay(raytrace, [-2, -1, -5], [0, 0, 1]);
  assert.ok(hit);
  assert.deepEqual(hit.cell, [1, 1, 1]);
});

check('cache key changes with geometry/emission and is stable otherwise', () => {
  const a = voxelRaytraceKey(volume, table);
  const b = voxelRaytraceKey(JSON.parse(JSON.stringify(volume)), table);
  assert.equal(a, b);
  const moved = JSON.parse(JSON.stringify(volume));
  moved.cells[0].x = 2;
  assert.notEqual(a, voxelRaytraceKey(moved, table));
  const bright = table.map((entry) => ({ ...entry }));
  bright[0].lightEmission = 7;
  assert.notEqual(a, voxelRaytraceKey(volume, bright));
});

check('ray tracing is read-only and deterministic across runs', () => {
  const before = Array.from(raytrace.data);
  const first = traceVoxelRay(raytrace, [4.5, 3.5, 5.5], [-0.8, -0.5, -0.4]);
  const second = traceVoxelRay(raytrace, [4.5, 3.5, 5.5], [-0.8, -0.5, -0.4]);
  assert.deepEqual(first, second);
  assert.deepEqual(Array.from(raytrace.data), before);
});

console.log(`${count} raytrace checks attempted${process.exitCode ? ' with failures' : ' passed'}`);
