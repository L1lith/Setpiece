#!/usr/bin/env node
// Deterministic block-light checks: Minecraft emission values, BFS falloff and
// occlusion, packed vertex flags, and mesher integration.
import assert from 'node:assert/strict';
import {
  VOXEL_LIGHT_COLORS,
  voxelBlockLightInfo,
  voxelBlockMaterialCode,
  createVoxelLightField,
  voxelLightFieldKey,
  packStaticVoxelFlags,
  packVoxelVertexLight,
  decodeVoxelFlags,
  sampleVoxelCellLight,
  sampleVoxelFaceVertexLight,
  voxelBlockLightRgb,
  VOXEL_MATERIAL_GENERAL,
  VOXEL_MATERIAL_FOLIAGE,
  VOXEL_MATERIAL_LAVA,
  VOXEL_MATERIAL_EMISSIVE,
  VOXEL_MATERIAL_CANDLE,
} from '../engine/src/voxel-light.js';
import { voxelMeshGroups, voxelMesh } from '../engine/src/voxel.js';

let count = 0;
const failures = [];
const check = (name, fn) => {
  count += 1;
  try { fn(); } catch (error) { failures.push({ name, message: error.message }); }
};

const tableEntry = (value, extra = {}) => ({
  value,
  fullCube: extra.fullCube !== false,
  fullCubeGeometry: extra.fullCubeGeometry === true,
  renderType: extra.renderType || (extra.fullCube === false ? 'cutout' : 'opaque'),
  fluid: extra.fluid || null,
  color: [0.5, 0.5, 0.5],
  tiles: { top: 0, bottom: 0, front: 0, back: 0, left: 0, right: 0 },
  tints: {},
  model: { stateProperties: extra.stateProperties || {} },
});

check('emission table matches vanilla luminance', () => {
  const expected = {
    torch: 14, wall_torch: 14, glowstone: 15, lava: 15, flowing_lava: 15,
    sea_lantern: 15, lantern: 15, soul_lantern: 10, campfire: 15, soul_campfire: 10,
    soul_torch: 10, soul_wall_torch: 10, fire: 15, soul_fire: 10, nether_portal: 11,
    end_portal: 15, end_gateway: 15, redstone_torch: 7, redstone_wall_torch: 7,
    jack_o_lantern: 15, beacon: 15, conduit: 15, enchanting_table: 7, ender_chest: 7,
    end_rod: 14, magma_block: 3, sea_pickle: 6, crying_obsidian: 10, shroomlight: 15,
    glow_lichen: 7, brown_mushroom: 1, brewing_stand: 1, dragon_egg: 1, end_portal_frame: 1,
    amethyst_cluster: 5, large_amethyst_bud: 4, medium_amethyst_bud: 2, small_amethyst_bud: 1,
    sculk_sensor: 1, calibrated_sculk_sensor: 1, sculk_catalyst: 6,
    ochre_froglight: 15, verdant_froglight: 15, pearlescent_froglight: 15, vault: 6,
    lava_cauldron: 15, light: 15, trial_spawner: 0, furnace: 0, redstone_lamp: 0,
  };
  for (const [id, level] of Object.entries(expected)) {
    const info = voxelBlockLightInfo({ value: `minecraft:${id}`, model: { stateProperties: {} } });
    assert.equal(info.emission, level, `${id} emission`);
  }
});

check('stateful lit blocks follow the model blockstate', () => {
  const lit = (id, props) => voxelBlockLightInfo({ value: `minecraft:${id}`, model: { stateProperties: props } }).emission;
  assert.equal(lit('redstone_lamp', { lit: 'true' }), 15);
  assert.equal(lit('redstone_lamp', { lit: 'false' }), 0);
  assert.equal(lit('furnace', { lit: 'true' }), 13);
  assert.equal(lit('blast_furnace', { lit: 'true' }), 13);
  assert.equal(lit('smoker', { lit: 'true' }), 13);
  assert.equal(lit('furnace', { lit: 'false' }), 0);
  assert.equal(lit('candle', { lit: 'true' }), 3);
  assert.equal(lit('purple_candle', { lit: 'true' }), 3);
  assert.equal(lit('candle', { lit: 'false' }), 0);
  assert.equal(lit('campfire', { lit: 'false' }), 0);
  assert.equal(lit('soul_campfire', { lit: 'true' }), 10);
  assert.equal(lit('respawn_anchor', { charge: '0' }), 0);
  assert.equal(lit('respawn_anchor', { charge: '2' }), 7);
  assert.equal(lit('respawn_anchor', { charge: '4' }), 15);
});

check('light colour table is deterministic and lava is orange', () => {
  const lava = voxelBlockLightInfo({ value: 'minecraft:lava', model: { stateProperties: {} } });
  assert.equal(lava.colorIndex, 1);
  assert.ok(VOXEL_LIGHT_COLORS[lava.colorIndex][0] > VOXEL_LIGHT_COLORS[lava.colorIndex][2]);
  const soul = voxelBlockLightInfo({ value: 'minecraft:soul_lantern', model: { stateProperties: {} } });
  assert.equal(soul.colorIndex, 2);
  assert.ok(VOXEL_LIGHT_COLORS[soul.colorIndex][2] > VOXEL_LIGHT_COLORS[soul.colorIndex][0]);
});

check('material codes cover lava, emissive and candle families', () => {
  assert.equal(voxelBlockMaterialCode({ value: 'minecraft:lava' }), VOXEL_MATERIAL_LAVA);
  assert.equal(voxelBlockMaterialCode({ value: 'minecraft:glowstone' }), VOXEL_MATERIAL_EMISSIVE);
  assert.equal(voxelBlockMaterialCode({ value: 'minecraft:campfire' }), VOXEL_MATERIAL_CANDLE);
  assert.equal(voxelBlockMaterialCode({ value: 'minecraft:stone' }), VOXEL_MATERIAL_GENERAL);
  // BSL's foliage material boosts diffuse 1.8x and forces plant normals. A
  // grass block uses general shading; only actual plants/flowers are foliage.
  assert.equal(voxelBlockMaterialCode({ value: 'minecraft:grass_block' }), VOXEL_MATERIAL_GENERAL);
  assert.equal(voxelBlockMaterialCode({ value: 'minecraft:short_grass' }), VOXEL_MATERIAL_FOLIAGE);
  assert.equal(voxelBlockMaterialCode({ value: 'minecraft:poppy' }), VOXEL_MATERIAL_FOLIAGE);
});

// A 9x3x9 room: stone floor, air above, one torch on the floor centre.
const dims = [9, 3, 9];
const table = [
  tableEntry('minecraft:stone'),
  tableEntry('minecraft:torch', { fullCube: false }),
  tableEntry('minecraft:glowstone'),
  tableEntry('minecraft:lava'),
  tableEntry('minecraft:soul_lantern', { fullCube: false }),
  tableEntry('minecraft:redstone_torch', { fullCube: false }),
];
const cells = [];
for (let z = 0; z < 9; z++) for (let x = 0; x < 9; x++) cells.push({ x, y: 0, z, c: 0 });
const torch = { x: 4, y: 1, z: 4, c: 1 };
cells.push(torch);

check('BFS flood fill drops one level per cell and carries colour', () => {
  const volume = { dimensions: dims, cellSize: 1, palette: table.map((entry) => entry.value), cells };
  const field = createVoxelLightField(volume, table, { sky: false });
  assert.equal(field.hasSources, true);
  assert.equal(field.sources.length, 1);
  assert.equal(sampleVoxelCellLight(field, 4, 1, 4).level, 14);
  assert.equal(sampleVoxelCellLight(field, 5, 1, 4).level, 13);
  assert.equal(sampleVoxelCellLight(field, 4, 1, 5).level, 13);
  assert.equal(sampleVoxelCellLight(field, 4, 1, 8).level, 10);
  assert.equal(sampleVoxelCellLight(field, 8, 1, 4).level, 10);
  assert.equal(sampleVoxelCellLight(field, 5, 1, 4).color, 0);
  assert.equal(sampleVoxelCellLight(field, 0, 1, 0).level, 6);
  assert.ok(voxelLightFieldKey(field).startsWith('b:'));
});

check('opaque walls block propagation while air gaps pass light', () => {
  const blockedCells = cells.concat([{ x: 5, y: 1, z: 4, c: 0 }, { x: 5, y: 2, z: 4, c: 0 }]);
  // Wall spans only one column at x=5, z=4: light has to detour around it.
  const volume = { dimensions: dims, cellSize: 1, palette: table.map((entry) => entry.value), cells: blockedCells };
  const field = createVoxelLightField(volume, table, { sky: false });
  assert.equal(sampleVoxelCellLight(field, 6, 1, 4).level, 10, 'detour around one-cell wall loses extra steps');
  // Full wall across the room at x=5 completely blocks the far side.
  const fullWall = cells.concat([]);
  for (let z = 0; z < 9; z++) for (let y = 1; y <= 2; y++) fullWall.push({ x: 5, y, z, c: 0 });
  const walled = createVoxelLightField({ dimensions: dims, cellSize: 1, palette: table.map((entry) => entry.value), cells: fullWall }, table, { sky: false });
  assert.equal(sampleVoxelCellLight(walled, 6, 1, 4).level, 0);
  assert.equal(sampleVoxelCellLight(walled, 4, 1, 4).level, 14);
});

check('sky light fills open air and is blocked by a roof', () => {
  const volume = { dimensions: dims, cellSize: 1, palette: table.map((entry) => entry.value), cells };
  const field = createVoxelLightField(volume, table, { sky: true });
  assert.equal(field.hasSky, true);
  assert.equal(sampleVoxelCellLight(field, 0, 2, 0).sky, 15);
  assert.equal(sampleVoxelCellLight(field, 4, 2, 4).sky, 15);
  const roofed = cells.concat([]);
  for (let z = 0; z < 9; z++) for (let x = 0; x < 9; x++) roofed.push({ x, y: 2, z, c: 0 });
  const roofField = createVoxelLightField({ dimensions: dims, cellSize: 1, palette: table.map((entry) => entry.value), cells: roofed }, table, { sky: true });
  assert.equal(sampleVoxelCellLight(roofField, 4, 1, 4).sky, 0);
  // An opening lets skylight flood the covered air underneath.
  const openRoof = cells.concat([]);
  for (let z = 0; z < 9; z++) for (let x = 0; x < 9; x++) if (x !== 4 || z !== 4) openRoof.push({ x, y: 2, z, c: 0 });
  const openField = createVoxelLightField({ dimensions: dims, cellSize: 1, palette: table.map((entry) => entry.value), cells: openRoof }, table, { sky: true });
  assert.equal(sampleVoxelCellLight(openField, 4, 1, 4).sky, 15);
});

check('packed flags round-trip within float32 exact integers', () => {
  const glow = table[2];
  let flags = packStaticVoxelFlags(1, glow);
  flags = packVoxelVertexLight(flags, { blockLevel: 12, colorIndex: 0, skyLevel: 15 });
  const decoded = decodeVoxelFlags(flags);
  assert.equal(decoded.textured, true);
  assert.equal(decoded.blockLevel, 12);
  assert.equal(decoded.emissionLevel, 15);
  assert.equal(decoded.colorIndex, 0);
  assert.equal(decoded.materialCode, VOXEL_MATERIAL_EMISSIVE);
  assert.equal(decoded.skyLevel, 15);
  assert.ok(Number.isInteger(Math.fround(flags)), 'flags stay exact in float32');
  assert.ok(flags < 2 ** 24);
  const rgb = voxelBlockLightRgb(flags);
  assert.ok(rgb[0] > 0 && rgb[1] > 0);
  const dark = voxelBlockLightRgb(packVoxelVertexLight(1, { blockLevel: 0, colorIndex: 0, skyLevel: 0 }));
  assert.deepEqual(dark, [0, 0, 0]);
});

check('mesher samples smooth face light and records emission', () => {
  const volume = { dimensions: dims, cellSize: 1, palette: table.map((entry) => entry.value), cells };
  const field = createVoxelLightField(volume, table, { sky: false });
  const meshed = voxelMeshGroups(volume, { blockTable: table, lightField: field });
  let near = 0;
  let far = 0;
  let torchEmission = 0;
  let glowEmission = 0;
  for (const group of meshed.groups) {
    for (let i = 0; i < group.vertexCount; i++) {
      const decoded = decodeVoxelFlags(group.flags[i]);
      const p = i * 3;
      const x = group.positions[p];
      const z = group.positions[p + 2];
      if (Math.hypot(x, z) < 1.6) near = Math.max(near, decoded.blockLevel);
      if (Math.hypot(x, z) > 3.2) far = Math.max(far, decoded.blockLevel);
      if (group.blockValue === 'minecraft:torch') torchEmission = Math.max(torchEmission, decoded.emissionLevel);
      if (group.blockValue === 'minecraft:glowstone') glowEmission = Math.max(glowEmission, decoded.emissionLevel);
    }
  }
  assert.ok(near > far, `near floor light ${near} should exceed far ${far}`);
  assert.ok(near >= 10, `floor near torch should be lit, got ${near}`);
  assert.equal(glowEmission, 0);
});

check('glowstone cube faces carry emission 15 and material code', () => {
  const glowCells = [
    { x: 0, y: 0, z: 0, c: 0 }, { x: 4, y: 0, z: 4, c: 0 },
  ];
  const vol = { dimensions: [5, 1, 5], cellSize: 1, palette: ['minecraft:glowstone'], cells: glowCells };
  const glowTable = [tableEntry('minecraft:glowstone')];
  const field = createVoxelLightField(vol, glowTable, { sky: false });
  assert.equal(field.hasSources, true);
  const mesh = voxelMesh(vol, { blockTable: glowTable, lightField: field, renderKey: 'probe' });
  let foundEmission = 0;
  let foundMaterial = 0;
  let foundBlock = 0;
  for (const flags of mesh.flags) {
    const decoded = decodeVoxelFlags(flags);
    foundEmission = Math.max(foundEmission, decoded.emissionLevel);
    foundMaterial = Math.max(foundMaterial, decoded.materialCode);
    foundBlock = Math.max(foundBlock, decoded.blockLevel);
  }
  assert.equal(foundEmission, 15);
  assert.equal(foundMaterial, VOXEL_MATERIAL_EMISSIVE);
  assert.ok(foundBlock > 0);
});

check('no light field leaves flags light-free and cheap', () => {
  const volume = { dimensions: dims, cellSize: 1, palette: table.map((entry) => entry.value), cells };
  const empty = createVoxelLightField({ dimensions: dims, cellSize: 1, palette: ['minecraft:stone'], cells: cells.map((cell) => ({ ...cell, c: 0 })) }, [table[0]], { sky: false });
  assert.equal(empty.hasSources, false);
  assert.equal(voxelLightFieldKey(empty), 'none');
  const mesh = voxelMeshGroups(volume, { blockTable: table, lightField: null });
  for (const group of mesh.groups) {
    for (const flags of group.flags) {
      const decoded = decodeVoxelFlags(flags);
      assert.equal(decoded.blockLevel, 0);
      assert.equal(decoded.skyLevel, 0);
    }
  }
});

check('grouped model meshes keep packed sky/material bits and sample outside air', () => {
  assert.equal(sampleVoxelCellLight(createVoxelLightField({ dimensions: [2, 2, 2], cellSize: 1, palette: ['minecraft:stone'], cells: [{ x: 0, y: 0, z: 0, c: 0 }] }, [tableEntry('minecraft:stone')], { sky: true }), -1, 1, 0).sky, 15);
  assert.equal(sampleVoxelCellLight(createVoxelLightField({ dimensions: [2, 2, 2], cellSize: 1, palette: ['minecraft:stone'], cells: [{ x: 0, y: 0, z: 0, c: 0 }] }, [tableEntry('minecraft:stone')], { sky: true }), 0, -1, 0).sky, 0);
  const modelEntry = {
    ...tableEntry('minecraft:grass_block', { fullCube: false }),
    fullCube: false,
    renderType: 'opaque',
    materialCode: VOXEL_MATERIAL_EMISSIVE,
    model: { stateProperties: {}, fullCube: false },
    quads: [
      { normal: [0, 1, 0], positions: [[0, 1, 0], [1, 1, 0], [0, 1, 1], [1, 1, 1]], uvs: [[0, 0], [1, 0], [0, 1], [1, 1]], tile: 0, tint: null, face: 'top' },
      { normal: [-1, 0, 0], positions: [[0, 1, 0], [0, 1, 1], [0, 0, 0], [0, 0, 1]], uvs: [[0, 0], [1, 0], [0, 1], [1, 1]], tile: 1, tint: null, face: 'left' },
    ],
  };
  const volume = { dimensions: [2, 2, 2], cellSize: 1, palette: ['minecraft:grass_block'], cells: [{ x: 1, y: 0, z: 1, c: 0 }, { x: 0, y: 0, z: 1, c: 0 }] };
  const field = createVoxelLightField(volume, [modelEntry], { sky: true });
  const meshed = voxelMeshGroups(volume, { blockTable: [modelEntry], lightField: field });
  const group = meshed.groups[0];
  assert.ok(group.flags instanceof Uint32Array, 'grouped flags must be Uint32Array, not truncated Uint8Array');
  let topSky = 0;
  let material = 0;
  for (let i = 0; i < group.vertexCount; i++) {
    const decoded = decodeVoxelFlags(group.flags[i]);
    material = Math.max(material, decoded.materialCode);
    if (group.normals[i * 3 + 1] > 0.5) topSky = Math.max(topSky, decoded.skyLevel);
  }
  assert.equal(topSky, 15, 'model top faces sample sky air in front of the face');
  assert.equal(material, VOXEL_MATERIAL_EMISSIVE, 'material bits above bit 7 survive grouping');
});

check('deterministic across runs', () => {
  const volume = { dimensions: dims, cellSize: 1, palette: table.map((entry) => entry.value), cells };
  const a = createVoxelLightField(volume, table, { sky: true });
  const b = createVoxelLightField(volume, table, { sky: true });
  assert.deepEqual(Array.from(a.levels), Array.from(b.levels));
  assert.deepEqual(Array.from(a.skyLevels), Array.from(b.skyLevels));
  assert.equal(voxelLightFieldKey(a), voxelLightFieldKey(b));
});

const result = { assertions: count, passed: count - failures.length, failures };
console.log(JSON.stringify(result, null, 2));
if (failures.length) process.exit(1);
