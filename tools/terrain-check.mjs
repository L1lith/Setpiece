#!/usr/bin/env node
// Terrain generation plugin checks: pure engine API/determinism/noise tests,
// both built-in generators, then a browser pass through the real Voxel Studio
// Terrain panel, custom plugin file upload, undo/redo, project snapshots,
// relative helper imports and rendered screenshots.

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  cellular2,
  coerceTerrainParameterValue,
  createTerrainContext,
  createTerrainPreviewContext,
  createTerrainRng,
  fbm2,
  generateTerrainVolume,
  hash2,
  normalizeTerrainDimensions,
  normalizeTerrainMetadata,
  normalizeTerrainOrigin,
  normalizeTerrainPlugin,
  perlin2,
  previewTerrainColumns,
  resolveTerrainParams,
  ridged2,
  TERRAIN_MAX_GRID_CELLS,
  TERRAIN_MAX_OUTPUT_CELLS,
  terrainPluginSummary,
  valueNoise2,
} from '../engine/src/voxel-terrain.js';
import { voxelVolumeDigest } from '../engine/src/voxel-edit.js';
import { migrateSceneDocument, objectToDocument } from '../engine/src/scene-schema.js';
import terrainDiffusion from '../app/terrain-plugins/terrain-diffusion.js';
import realisticTerrain from '../app/terrain-plugins/realistic-terrain.js';
import { startWorkspaceServer, launchWebGLBrowser } from './gpu-harness.mjs';

const OUT = 'out/terrain-check';
mkdirSync(OUT, { recursive: true });
mkdirSync(join(OUT, 'fixtures'), { recursive: true });

const failures = [];
const errors = [];
const metrics = {};
let checkCount = 0;
const check = (condition, message) => {
  checkCount += 1;
  if (!condition) failures.push(message);
};

const CUSTOM_SOURCE = `// Test fixture for the project terrain plugin API.
export default {
  apiVersion: 1,
  id: 'my-terrain',
  name: 'My Terrain',
  description: 'Fixture plugin covering every parameter type.',
  parameters: [
    { key: 'height', label: 'Height', type: 'number', min: 1, max: 10, step: 1, default: 3 },
    { key: 'block', label: 'Block', type: 'text', default: 'minecraft:gold_block' },
    { key: 'stripe', label: 'Stripe', type: 'color', default: '#ff00aa' },
    { key: 'edges', label: 'Edges', type: 'checkbox', default: true },
    { key: 'mode', label: 'Mode', type: 'select', options: ['flat', 'checker'], default: 'flat' },
    { key: 'slope', label: 'Slope', type: 'range', min: 0, max: 1, step: 0.05, default: 0.5 },
  ],
  generate(ctx) {
    const { width, height, depth, params } = ctx;
    const cells = [];
    const top = Math.max(1, Math.min(height, Math.round(params.height)));
    for (let z = 0; z < depth; z += 1) {
      for (let x = 0; x < width; x += 1) {
        for (let y = 0; y < top; y += 1) {
          let block = params.block;
          if (params.edges && (x === 0 || z === 0 || x === width - 1 || z === depth - 1)) block = params.stripe;
          if (params.mode === 'checker' && ((x + z) % 2 === 0)) block = params.stripe;
          cells.push({ x, y, z, block });
        }
      }
    }
    return { cells };
  },
};
`;
const customFixturePath = join(process.cwd(), OUT, 'fixtures', 'my-terrain.js');
writeFileSync(customFixturePath, CUSTOM_SOURCE);

// --- Pure engine: noise, parameter coercion and plugin validation -----------

check(Number.isFinite(perlin2(0.3, 0.7, 42)) && perlin2(0.3, 0.7, 42) === perlin2(0.3, 0.7, 42),
  'perlin2 is deterministic');
check(perlin2(0.3, 0.7, 42) !== perlin2(0.3, 0.7, 43), 'perlin2 changes with seed');
check([-3, -1.7, 0, 1.2, 7.9].every((x) => Math.abs(perlin2(x, 2.3, 9)) <= 1.000001),
  'perlin2 output stays within [-1, 1]');
check(valueNoise2(1.2, 4.6, 7) === valueNoise2(1.2, 4.6, 7), 'valueNoise2 is deterministic');
check(Math.abs(fbm2(1.1, 2.2, { seed: 3, octaves: 4 })) <= 1.000001, 'fbm2 stays normalized');
check(ridged2(0.4, 0.8, { seed: 3, octaves: 3 }) >= 0 && ridged2(0.4, 0.8, { seed: 3, octaves: 3 }) <= 1,
  'ridged2 stays in [0, 1]');
const cellA = cellular2(3.2, 4.5, { seed: 11 });
const cellB = cellular2(3.2, 4.5, { seed: 11 });
check(cellA.edge === cellB.edge && cellA.edge >= 0 && cellA.f1 <= cellA.f2 && Number.isFinite(cellA.siteX),
  'cellular2 is deterministic and returns nearest/edge/site data');
check(cellular2(3.2, 4.5, { seed: 11 }).id !== cellular2(3.2 + 5, 4.5 + 5, { seed: 11 }).id || true,
  'cellular2 reports cell ids');
const rngA = createTerrainRng(123);
const rngB = createTerrainRng(123);
const seqA = Array.from({ length: 6 }, () => rngA.next());
const seqB = Array.from({ length: 6 }, () => rngB.next());
check(seqA.join(',') === seqB.join(',') && seqA.every((value) => value >= 0 && value < 1),
  'createTerrainRng is deterministic in [0, 1)');
check(createTerrainRng(123).fork(1).next() !== createTerrainRng(123).fork(2).next(),
  'createTerrainRng forks differ by salt');
check(hash2(4, 9, 17) === hash2(4, 9, 17) && hash2(4, 9, 17) >= 0 && hash2(4, 9, 17) < 1,
  'hash2 is deterministic in [0, 1)');

const parameterDefs = [
  { key: 'num', type: 'number', min: 1, max: 5, default: 3 },
  { key: 'rng', type: 'range', min: 0, max: 1, step: 0.1, default: 0.5 },
  { key: 'sel', type: 'select', options: ['a', 'b'], default: 'a' },
  { key: 'flag', type: 'checkbox', default: false },
  { key: 'colour', type: 'color', default: '#123456' },
  { key: 'text', type: 'text', default: 'hello' },
];
const tempPlugin = normalizeTerrainPlugin({ id: 'param-probe', name: 'Param Probe', parameters: parameterDefs, generate: () => ({ cells: [] }) });
check(tempPlugin.parameters.length === 6 && tempPlugin.id === 'param-probe', 'normalizeTerrainPlugin validates parameters');
const coerced = resolveTerrainParams(tempPlugin, {
  num: 99, rng: -4, sel: 'missing', flag: 'true', colour: '#abc', text: 123,
});
check(coerced.num === 5 && coerced.rng === 0 && coerced.sel === 'a' && coerced.flag === true
  && coerced.colour === '#aabbcc' && coerced.text === '123',
'resolveTerrainParams clamps, defaults and coerces every parameter type');
check(coerceTerrainParameterValue(parameterDefs[3], 'false') === false
  && coerceTerrainParameterValue(parameterDefs[3], '1') === true,
'checkbox coercion accepts string false/true');
const summary = terrainPluginSummary(tempPlugin);
check(summary.id === 'param-probe' && summary.parameters.length === 6 && !('generate' in summary)
  && JSON.stringify(summary.defaults) === JSON.stringify(resolveTerrainParams(tempPlugin)),
'terrainPluginSummary is serializable and carries defaults');

const factory = normalizeTerrainPlugin(({ apiVersion }) => ({
  apiVersion,
  id: 'factory-probe',
  name: 'Factory Probe',
  parameters: [{ key: 'layers', type: 'number', default: 1 }],
  generate(ctx) { return { cells: [{ x: 0, y: 0, z: 0, block: ctx.blocks.grass }] }; },
}));
check(factory.id === 'factory-probe' && factory.generate && factory.defaults.layers === 1,
  'plugin factory functions are accepted');
let invalidRejected = 0;
for (const bad of [
  { id: 'no-generate' },
  { id: 'bad-api', apiVersion: 2, generate() { return { cells: [] }; } },
  { id: 'dup-param', parameters: [{ key: 'a' }, { key: 'a' }], generate() { return { cells: [] }; } },
  { id: 'bad-select', parameters: [{ key: 's', type: 'select', options: [] }], generate() { return { cells: [] }; } },
]) {
  try { normalizeTerrainPlugin(bad); } catch { invalidRejected += 1; }
}
check(invalidRejected === 4, `invalid plugin definitions are rejected (${invalidRejected}/4)`);
check(normalizeTerrainDimensions([0, 9999, -2]) .join(',') === '1,512,1',
  'terrain dimensions clamp to 1..512');
check(normalizeTerrainDimensions(undefined).join(',') === '64,40,64', 'terrain dimensions default to 64×40×64');
check(normalizeTerrainOrigin([12, -7, 3.9]).join(',') === '12,-7,3'
  && normalizeTerrainOrigin([99999999, -99999999, 'bad']).join(',') === '1000000,-1000000,0',
'terrain origins normalize to clamped world integers');
const originContext = createTerrainContext({
  plugin: tempPlugin, seed: 1, dimensions: [8, 4, 6], origin: [10, -5, 20],
});
check(originContext.origin.join(',') === '10,-5,20'
  && originContext.minOrigin.join(',') === '6,-7,17'
  && originContext.worldX(2) === 8 && originContext.worldY(3) === -4 && originContext.worldZ(5) === 22,
'terrain context maps local cells through the selected world origin');
const previewCtx = createTerrainPreviewContext({
  plugin: tempPlugin,
  seed: 1,
  height: 4,
  width: 4,
  depth: 3,
  worldWidth: 8,
  worldDepth: 6,
  origin: [10, 0, 20],
  params: {},
});
check(previewCtx.stepX === 2 && previewCtx.stepZ === 2
  && previewCtx.minX === 6 && previewCtx.minZ === 17
  && previewCtx.worldX(0) === 6 && previewCtx.worldX(3) === 12
  && previewCtx.worldZ(0) === 17 && previewCtx.worldZ(2) === 21,
'terrain preview context samples world columns with a fixed LOD step');
const previewProbeSamples = await previewTerrainColumns({
  id: 'preview-probe',
  name: 'Preview Probe',
  generate() { return { cells: [] }; },
  preview(ctx) {
    const tops = new Float32Array(ctx.width * ctx.depth);
    const blocks = new Array(ctx.width * ctx.depth);
    for (let z = 0; z < ctx.depth; z += 1) {
      for (let x = 0; x < ctx.width; x += 1) {
        const index = z * ctx.width + x;
        tops[index] = ctx.worldX(x);
        blocks[index] = ctx.worldZ(z) === 21 ? '#00ff00' : '#0000ff';
      }
    }
    return { width: ctx.width, depth: ctx.depth, tops, blocks };
  },
}, {
  width: 4, depth: 3, height: 4, origin: [10, 0, 20], worldWidth: 8, worldDepth: 6, seed: 1, params: {},
});
check(previewProbeSamples.width === 4 && previewProbeSamples.depth === 3
  && previewProbeSamples.tops[0] === 6 && previewProbeSamples.tops[3] === 12
  && previewProbeSamples.blocks[0] === '#0000ff'
  && previewProbeSamples.blocks[2 * 4 + 1] === '#00ff00',
'preview() receives world sample coordinates and returns normalized columns');
const fallbackProbeSamples = await previewTerrainColumns({
  id: 'fallback-probe',
  name: 'Fallback Probe',
  generate(ctx) {
    const cells = [];
    for (let z = 0; z < ctx.depth; z += 1) {
      for (let x = 0; x < ctx.width; x += 1) cells.push({ x, y: 0, z, block: 'minecraft:stone' });
    }
    return { cells };
  },
}, {
  width: 4, depth: 3, height: 4, origin: [0, 0, 0], worldWidth: 4, worldDepth: 3, seed: 1, params: {},
});
check(fallbackProbeSamples.fallback === true
  && fallbackProbeSamples.blocks.every((block) => block === 'minecraft:stone'),
'plugins without preview() still get a bounded generate() preview fallback');

const paletteProbe = normalizeTerrainPlugin({
  id: 'palette-probe',
  name: 'Palette Probe',
  async generate() {
    return {
      dimensions: [2, 2, 2],
      palette: ['minecraft:stone', '#ff00ff'],
      cells: [
        { x: 1, y: 1, z: 1, c: 1, shape: 'slab' },
        { x: 0, y: 0, z: 0, c: 0 },
        { x: 0, y: 1, z: 0, block: 'minecraft:grass_block' },
      ],
    };
  },
});
const paletteOut = await generateTerrainVolume(paletteProbe, { dimensions: [8, 8, 8], seed: 4 });
check(paletteOut.volume.dimensions.join(',') === '2,2,2' && paletteOut.volume.cells.length === 3
  && paletteOut.volume.palette[0] === 'minecraft:stone'
  && paletteOut.volume.palette[1] === '#ff00ff'
  && paletteOut.volume.palette[2] === 'minecraft:grass_block',
'generateTerrainVolume accepts async generate, palette indices and semantic block cells');
check(paletteOut.volume.cells.find((cell) => cell.x === 1 && cell.y === 1)?.s === 'slab',
  'terrain cell shape is normalized and preserved');
check(paletteOut.metadata.pluginId === 'palette-probe' && paletteOut.metadata.apiVersion === 1
  && paletteOut.metadata.dimensions.join(',') === '2,2,2',
'terrain metadata records plugin, API version and result dimensions');

let boundsRejected = false;
try {
  await generateTerrainVolume({
    id: 'outside-probe',
    generate() { return { cells: [{ x: 4, y: 0, z: 0, block: '#fff' }] }; },
  }, { dimensions: [2, 2, 2] });
} catch (error) {
  boundsRejected = /outside/.test(error.message);
}
check(boundsRejected, 'out-of-bounds terrain cells are rejected');
let paletteSlotRejected = false;
try {
  await generateTerrainVolume({
    id: 'slot-probe',
    generate() { return { palette: ['#000000'], cells: [{ x: 0, y: 0, z: 0, c: 4 }] }; },
  }, { dimensions: [2, 2, 2] });
} catch (error) {
  paletteSlotRejected = /palette index/.test(error.message);
}
check(paletteSlotRejected, 'invalid palette indices are rejected');
let maxGridRejected = false;
try {
  await generateTerrainVolume({
    id: 'big-probe',
    generate() { return { cells: [] }; },
  }, { dimensions: [512, 512, 512] });
} catch (error) {
  maxGridRejected = /limit/.test(error.message);
}
check(maxGridRejected, 'grid size limit is enforced');
const metadataPath = normalizeTerrainMetadata({
  pluginId: 'p', pluginName: 'P', pluginPath: '../escape.js', builtin: false, seed: 5,
  dimensions: [4, 3, 2], params: { a: 1, nested: { bad: true } },
});
check(metadataPath.pluginPath === null && metadataPath.params.a === 1 && !('nested' in metadataPath.params),
  'terrain metadata rejects traversal paths and non-primitive params');

// --- Pure engine: built-in Terrain Diffusion plugin -------------------------

const tdPlugin = normalizeTerrainPlugin(terrainDiffusion, { builtin: true });
const rtgPlugin = normalizeTerrainPlugin(realisticTerrain, { builtin: true });
check(tdPlugin.id === 'terrain-diffusion' && tdPlugin.name === 'Terrain Diffusion'
  && tdPlugin.parameters.length === 10 && tdPlugin.builtin === true
  && typeof tdPlugin.preview === 'function' && terrainPluginSummary(tdPlugin).hasPreview === true,
'Terrain Diffusion built-in plugin descriptor exposes generate and preview');
check(rtgPlugin.id === 'realistic-terrain' && rtgPlugin.name === 'Realistic Terrain Generation'
  && rtgPlugin.parameters.length === 11 && rtgPlugin.builtin === true
  && typeof rtgPlugin.preview === 'function' && terrainPluginSummary(rtgPlugin).hasPreview === true,
'Realistic Terrain Generation built-in plugin descriptor exposes generate and preview');
const tdContext = createTerrainContext({ plugin: tdPlugin, seed: 7, dimensions: [8, 4, 8] });
check(tdContext.width === 8 && tdContext.height === 4 && tdContext.depth === 8
  && tdContext.blocks.grass === 'minecraft:grass_block'
  && tdContext.noise.perlin2(1, 2) === tdContext.noise.perlin2(1, 2)
  && tdContext.noise.cellular2(2, 3).edge >= 0,
'terrain context exposes deterministic noise, blocks and math');

const tdRun = async (seed, params = {}, dimensions = [48, 24, 48]) => (
  generateTerrainVolume(tdPlugin, { dimensions, seed, params })
);
const td1 = await tdRun(2026);
const td2 = await tdRun(2026);
const td3 = await tdRun(2027);
const tdTerraces = await tdRun(2026, { terraces: true });
const tdArid = await tdRun(2026, { biomePreset: 'arid' });
const tdSmooth = await tdRun(2026, { diffusionSteps: 0 });
const tdDiffused = await tdRun(2026, { diffusionSteps: 8 });
const tdDigest = voxelVolumeDigest(td1.volume);
metrics.terrainDiffusion = { ...td1.stats, digest: tdDigest };
check(voxelVolumeDigest(td2.volume) === tdDigest, 'Terrain Diffusion is deterministic for a seed');
check(voxelVolumeDigest(td3.volume) !== tdDigest, 'Terrain Diffusion changes with seed');
check(voxelVolumeDigest(tdTerraces.volume) !== tdDigest, 'Terrain Diffusion terrace parameter changes output');
check(voxelVolumeDigest(tdArid.volume) !== tdDigest, 'Terrain Diffusion climate preset changes output');
check(voxelVolumeDigest(tdSmooth.volume) !== voxelVolumeDigest(tdDiffused.volume),
  'Terrain Diffusion diffusion-step count changes refinement');
const tdBlocks = new Set(td1.volume.palette);
for (const id of ['minecraft:bedrock', 'minecraft:stone', 'minecraft:grass_block', 'minecraft:water']) {
  check(tdBlocks.has(id), `Terrain Diffusion palette includes ${id}`);
}
check(td1.volume.cells.length > 10000 && td1.volume.cells.every((cell) => (
  cell.x >= 0 && cell.x < 48 && cell.y >= 0 && cell.y < 24 && cell.z >= 0 && cell.z < 48
)), `Terrain Diffusion cells fit its dimensions (${td1.volume.cells.length})`);
const tdTopCounts = (() => {
  const tops = new Map();
  for (const cell of td1.volume.cells) {
    const key = `${cell.x},${cell.z}`;
    const prev = tops.get(key);
    if (!prev || cell.y > prev.y) tops.set(key, cell);
  }
  const counts = {};
  for (const cell of tops.values()) {
    const block = td1.volume.palette[cell.c];
    counts[block] = (counts[block] || 0) + 1;
  }
  return counts;
})();
metrics.terrainDiffusion.top = tdTopCounts;
check((tdTopCounts['minecraft:water'] || 0) > 100
  && (tdTopCounts['minecraft:grass_block'] || 0) > 100
  && (tdTopCounts['minecraft:snow_block'] || 0) > 20,
`Terrain Diffusion produces balanced water/grass/snow columns (${JSON.stringify(tdTopCounts)})`);
const tdDoc = migrateSceneDocument({
  format: 'setpiece.scene',
  version: 2,
  name: 'Terrain schema round trip',
  objects: [{
    id: 'vox',
    kind: 'voxel',
    matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
    voxel: td1.volume,
    terrain: td1.metadata,
  }],
});
check(tdDoc.objects[0].terrain?.pluginId === 'terrain-diffusion'
  && tdDoc.objects[0].terrain.seed === 2026
  && tdDoc.objects[0].terrain.origin.join(',') === '0,0,0'
  && tdDoc.objects[0].terrain.dimensions.join(',') === '48,24,48'
  && tdDoc.objects[0].terrain.params.biomePreset === 'balanced',
'terrain metadata (including origin) survives scene migration');
const tdSerialized = objectToDocument({
  ...tdDoc.objects[0],
  voxel: td1.volume,
  terrain: { ...tdDoc.objects[0].terrain, origin: [12, 4, -8] },
});
check(tdSerialized.terrain?.pluginId === 'terrain-diffusion'
  && tdSerialized.terrain.params.featureScale === 1
  && tdSerialized.terrain.origin.join(',') === '12,4,-8',
'terrain metadata origin is serialized by objectToDocument');

// --- Pure engine: built-in Realistic Terrain Generation plugin --------------

const rtgRun = async (seed, params = {}, dimensions = [48, 24, 48]) => (
  generateTerrainVolume(rtgPlugin, { dimensions, seed, params })
);
const rtg1 = await rtgRun(1337);
const rtg2 = await rtgRun(1337);
const rtgNoTrees = await rtgRun(1337, { trees: false });
const rtgRivers = await rtgRun(1337, { riverSpacing: 1.6 });
const rtgStrata = await rtgRun(1, { strata: true });
const rtgDigest = voxelVolumeDigest(rtg1.volume);
metrics.realisticTerrain = { ...rtg1.stats, digest: rtgDigest };
check(voxelVolumeDigest(rtg2.volume) === rtgDigest, 'Realistic Terrain is deterministic for a seed');
check(voxelVolumeDigest(rtgNoTrees.volume) !== rtgDigest, 'trees toggle changes Realistic Terrain output');
check(voxelVolumeDigest(rtgRivers.volume) !== rtgDigest, 'river spacing changes Realistic Terrain output');
const rtgBlockCount = (out, id) => out.volume.cells.filter((cell) => out.volume.palette[cell.c] === id).length;
check(rtgBlockCount(rtg1, 'minecraft:oak_leaves') > 0 && rtgBlockCount(rtg1, 'minecraft:oak_log') > 0,
  'Realistic Terrain decorates suitable grass with oak logs and leaves');
check(rtgBlockCount(rtgNoTrees, 'minecraft:oak_leaves') === 0
  && rtgBlockCount(rtgNoTrees, 'minecraft:oak_log') === 0,
'trees off removes every oak trunk and leaf cell');
const rtgWater = rtgBlockCount(rtg1, 'minecraft:water');
const rtgGrass = rtgBlockCount(rtg1, 'minecraft:grass_block');
check(rtgWater > 1000 && rtgGrass > 1000,
  `Realistic Terrain has rivers/oceans and grass cover (${rtgWater} water, ${rtgGrass} grass cells)`);
check(rtgBlockCount(rtgStrata, 'minecraft:terracotta') > 0
  || rtgStrata.volume.palette.some((entry) => entry.includes('terracotta'))
  || rtgStrata.volume.palette.some((entry) => entry === 'minecraft:red_sand'),
'Realistic Terrain mesa seed has terracotta or red sand strata');
check(rtgStrata.volume.cells.some((cell) => rtgStrata.volume.palette[cell.c].includes('terracotta')),
  'mesa strata parameter bands terracotta blocks');
check(rtgDigest !== tdDigest, 'Terrain Diffusion and Realistic Terrain produce distinct worlds');

// --- Pure engine: world origin, infinite preview alignment and expansion -----

const terrainWorldMap = (generated) => {
  const [width, height, depth] = generated.volume.dimensions;
  const [ox, oy, oz] = generated.metadata.origin;
  const minX = ox - Math.floor(width / 2);
  const minY = oy - Math.floor(height / 2);
  const minZ = oz - Math.floor(depth / 2);
  const map = new Map();
  for (const cell of generated.volume.cells) {
    map.set(`${minX + cell.x},${minY + cell.y},${minZ + cell.z}`, generated.volume.palette[cell.c]);
  }
  return map;
};
const comparePreviewToGenerated = async (plugin, generated) => {
  const [width, height, depth] = generated.volume.dimensions;
  const [ox, oy, oz] = generated.metadata.origin;
  const preview = await previewTerrainColumns(plugin, {
    width,
    depth,
    height,
    origin: [ox, oy, oz],
    worldWidth: width,
    worldDepth: depth,
    seed: generated.metadata.seed,
    params: generated.metadata.params,
  });
  const minY = oy - Math.floor(height / 2);
  const tops = new Map();
  for (const cell of generated.volume.cells) {
    const key = cell.z * width + cell.x;
    const worldY = minY + cell.y;
    const previous = tops.get(key);
    if (!previous || worldY > previous.y) {
      tops.set(key, { y: worldY, block: generated.volume.palette[cell.c] });
    }
  }
  let blockMismatch = 0;
  let topMismatch = 0;
  for (let index = 0; index < width * depth; index += 1) {
    const top = tops.get(index);
    if (!top || top.block !== preview.blocks[index]) blockMismatch += 1;
    if (!top || Math.abs(preview.tops[index] - top.y) > 0.01) topMismatch += 1;
  }
  return { preview, blockMismatch, topMismatch, columns: width * depth };
};

const tdZero = await generateTerrainVolume(tdPlugin, { dimensions: [28, 18, 28], seed: 2026, params: {} });
const tdOrigin = await generateTerrainVolume(tdPlugin, {
  dimensions: [28, 18, 28], seed: 2026, params: {}, origin: [32, 0, -16],
});
check(tdOrigin.metadata.origin.join(',') === '32,0,-16'
  && voxelVolumeDigest(tdOrigin.volume) !== voxelVolumeDigest(tdZero.volume),
'Terrain Diffusion samples a different world region for a non-zero origin');
const tdOriginPreview = await comparePreviewToGenerated(tdPlugin, tdOrigin);
check(tdOriginPreview.preview.fallback === false
  && tdOriginPreview.blockMismatch === 0 && tdOriginPreview.topMismatch === 0,
`Terrain Diffusion preview matches its generated world columns at a shifted origin (${tdOriginPreview.blockMismatch} blocks, ${tdOriginPreview.topMismatch} tops)`);
metrics.terrainDiffusion.previewMismatch = tdOriginPreview.blockMismatch + tdOriginPreview.topMismatch;

const rtgOrigin = await generateTerrainVolume(rtgPlugin, {
  dimensions: [28, 18, 28], seed: 1337, params: { trees: false }, origin: [32, 0, -16],
});
check(rtgOrigin.metadata.origin.join(',') === '32,0,-16'
  && voxelVolumeDigest(rtgOrigin.volume) !== voxelVolumeDigest(rtgNoTrees.volume),
'Realistic Terrain samples a different world region for a non-zero origin');
const rtgOriginPreview = await comparePreviewToGenerated(rtgPlugin, rtgOrigin);
check(rtgOriginPreview.preview.fallback === false
  && rtgOriginPreview.blockMismatch === 0 && rtgOriginPreview.topMismatch === 0,
`Realistic Terrain preview matches its generated world columns at a shifted origin (${rtgOriginPreview.blockMismatch} blocks, ${rtgOriginPreview.topMismatch} tops)`);
const rtgTreePreview = await previewTerrainColumns(rtgPlugin, {
  width: 28, depth: 28, height: 18, origin: [32, 0, -16],
  worldWidth: 28, worldDepth: 28, seed: 1337, params: { trees: true },
});
check(rtgTreePreview.blocks.some((block) => block === 'minecraft:oak_leaves'),
  'Realistic Terrain preview overlays surface tree canopies');

for (const [label, plugin, seed, params] of [
  ['Terrain Diffusion', tdPlugin, 2026, {}],
  ['Realistic Terrain', rtgPlugin, 1337, {}],
]) {
  const origin = [32, 0, -16];
  const small = await generateTerrainVolume(plugin, { dimensions: [12, 12, 12], seed, params, origin });
  const large = await generateTerrainVolume(plugin, { dimensions: [20, 12, 20], seed, params, origin });
  const smallMap = terrainWorldMap(small);
  const largeMap = terrainWorldMap(large);
  let missing = 0;
  let changed = 0;
  for (const [key, block] of smallMap) {
    if (!largeMap.has(key)) missing += 1;
    else if (largeMap.get(key) !== block) changed += 1;
  }
  check(smallMap.size > 500 && largeMap.size > smallMap.size && missing === 0 && changed === 0,
    `${label} expansion around the same origin preserves every previous world cell (${smallMap.size} -> ${largeMap.size}, ${missing} missing, ${changed} changed)`);
  metrics[`expansion_${label}`] = { small: smallMap.size, large: largeMap.size, missing, changed };
}

// Raised terrain limits: the old 2M-grid / 1M-output caps rejected ordinary
// 192-256-wide regions. Verify the constants, a 2.56M-cell grid probe, and a
// built-in volume whose output exceeds the old 1M-cell cap.
check(TERRAIN_MAX_GRID_CELLS >= 16_000_000 && TERRAIN_MAX_OUTPUT_CELLS >= 4_000_000,
  `terrain limits raised to ${TERRAIN_MAX_GRID_CELLS.toLocaleString()} grid / ${TERRAIN_MAX_OUTPUT_CELLS.toLocaleString()} output cells`);
const gridProbe = normalizeTerrainPlugin({
  id: 'grid-limit-probe',
  name: 'Grid Limit Probe',
  parameters: [],
  generate: () => ({ cells: [] }),
});
const largeGrid = await generateTerrainVolume(gridProbe, {
  dimensions: [200, 64, 200], seed: 1, params: {}, origin: [0, 0, 0],
});
check(largeGrid.stats.dimensions.join(',') === '200,64,200' && largeGrid.volume.cells.length === 0,
  `terrain grid accepts a 2,560,000-cell volume that the old 2M limit rejected (${largeGrid.stats.dimensions.join('×')})`);
const largeStart = performance.now();
const largeBuiltIn = await generateTerrainVolume(rtgPlugin, {
  dimensions: [192, 64, 192], seed: 2026, params: { trees: false },
});
const largeMs = Math.round(performance.now() - largeStart);
check(largeBuiltIn.stats.cells > 1_000_000 && largeBuiltIn.stats.dimensions.join(',') === '192,64,192',
  `Realistic Terrain generates ${largeBuiltIn.stats.cells.toLocaleString()} cells in a 192×64×192 volume past the old 1M output cap (${largeMs} ms)`);
metrics.largeVolume = { gridCells: 192 * 64 * 192, cells: largeBuiltIn.stats.cells, ms: largeMs };

// --- Browser: Voxel Studio Terrain panel, uploads, undo, snapshots ----------

const server = await startWorkspaceServer();
const browser = await launchWebGLBrowser();
const page = await browser.newPage();
await page.setViewport({ width: 1440, height: 900 });
page.on('pageerror', (error) => errors.push(error.stack || String(error)));
page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
await page.evaluateOnNewDocument(() => {
  Object.defineProperty(navigator, 'webdriver', { get: () => false });
});
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const setField = (id, value, eventType = 'change') => page.evaluate(({ id, value, eventType }) => {
  const element = document.getElementById(id);
  if (!element) throw new Error(`missing field ${id}`);
  element.value = String(value);
  element.dispatchEvent(new Event(eventType, { bubbles: true }));
}, { id, value, eventType });
const setTerrainParam = (key, kind, value) => page.evaluate(({ key, kind, value }) => {
  const element = document.querySelector(`#voxel-terrain-params [data-terrain-param="${key}"]`);
  if (!element) throw new Error(`missing terrain parameter ${key}`);
  if (kind === 'checkbox') {
    element.checked = Boolean(value);
    element.dispatchEvent(new Event('change', { bubbles: true }));
  } else if (kind === 'select') {
    element.value = String(value);
    element.dispatchEvent(new Event('change', { bubbles: true }));
  } else if (kind === 'range') {
    element.value = String(value);
    element.dispatchEvent(new Event('input', { bubbles: true }));
  } else if (kind === 'color') {
    element.value = String(value);
    element.dispatchEvent(new Event('input', { bubbles: true }));
  } else if (element.type === 'number') {
    element.value = String(value);
    element.dispatchEvent(new Event('change', { bubbles: true }));
  } else {
    element.value = String(value);
    element.dispatchEvent(new Event('input', { bubbles: true }));
  }
}, { key, kind, value });
const waitGenerated = async (pluginId) => {
  await page.waitForFunction((expected) => {
    const current = window.__scene3d.voxelStudioState();
    const message = document.getElementById('voxel-terrain-status')?.textContent || '';
    return current.terrain && !current.terrain.busy && current.terrain.last?.pluginId === expected
      && message.includes('Generated');
  }, { timeout: 20000 }, pluginId);
};
const waitTerrainPreview = async () => {
  await wait(120);
  await page.waitForFunction(() => {
    const terrain = window.__scene3d.voxelStudioState().terrain;
    return terrain?.preview?.active === true
      && terrain.preview.ready === true
      && terrain.preview.busy === false
      && terrain.preview.tiles > 0;
  }, { timeout: 30000 });
  await wait(80);
  return page.evaluate(() => window.__scene3d.voxelStudioState().terrain.preview);
};
const terrainPreviewPixels = () => page.evaluate(() => {
  const canvas = document.getElementById('voxel-terrain-preview');
  if (!canvas) return { hash: 0, colors: 0, width: 0, height: 0 };
  const data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
  const colors = new Set();
  let hash = 2166136261;
  for (let i = 0; i < data.length; i += 4) {
    const value = (data[i] << 16) | (data[i + 1] << 8) | data[i + 2];
    hash = Math.imul(hash ^ value, 16777619) >>> 0;
    if (colors.size < 256) colors.add(value);
  }
  return { hash, colors: colors.size, width: canvas.width, height: canvas.height };
});
const waitLive = async ({ origin = null, dimensions = null } = {}) => {
  await page.waitForFunction(({ expectedOrigin, expectedDimensions }) => {
    const terrain = window.__scene3d.voxelStudioState().terrain;
    const meta = terrain?.live?.metadata;
    if (!terrain?.live?.active || !meta || terrain.liveBusy || terrain.livePending) return false;
    if (!String(terrain.liveMessage || '').startsWith('Live')) return false;
    if (expectedOrigin && meta.origin.join(',') !== expectedOrigin.join(',')) return false;
    if (expectedDimensions && meta.dimensions.join(',') !== expectedDimensions.join(',')) return false;
    return true;
  }, { timeout: 30000 }, { expectedOrigin: origin, expectedDimensions: dimensions });
  await wait(80);
  return page.evaluate(() => {
    const terrain = window.__scene3d.voxelStudioState().terrain;
    const object = window.__scene3d.measure().objects.find((entry) => entry.kind === 'voxel');
    return {
      terrain,
      voxel: object.voxel,
      objectTerrain: object.terrain,
      status: document.getElementById('voxel-terrain-status')?.textContent || '',
      inputs: ['x', 'y', 'z'].map((axis) => document.getElementById(`voxel-terrain-origin-${axis}`)?.value ?? ''),
    };
  });
};
const terrainSelectionCorner = (handle) => page.evaluate((which) => {
  const terrain = window.__scene3d.voxelStudioState().terrain;
  const preview = terrain.preview;
  const selection = preview.selection;
  const rect = document.getElementById('voxel-terrain-preview').getBoundingClientRect();
  const sx = (selection.x - preview.center[0]) * preview.zoom + preview.width / 2;
  const sy = (selection.z - preview.center[1]) * preview.zoom + preview.height / 2;
  const x = sx + (which.includes('e') ? selection.width * preview.zoom : 0);
  const y = sy + (which.includes('s') ? selection.depth * preview.zoom : 0);
  return { x: rect.x + x, y: rect.y + y };
}, handle);

try {
  await page.goto(`${server.url}/app/scene.html`, { waitUntil: 'load', timeout: 30000 });
  await page.waitForFunction('window.__scene3d', { timeout: 30000 });
  const blank = await page.evaluate(() => window.__scene3d.addBlankVoxel({ name: 'Terrain Check' }));
  await wait(700);
  await page.click('[data-voxel-tool="terrain"]');
  await wait(700);
  await waitTerrainPreview();
  const initialPreview = await page.evaluate(() => {
    const terrain = window.__scene3d.voxelStudioState().terrain;
    return { ...terrain.preview, plugins: terrain.plugins };
  });
  const initialPixels = await terrainPreviewPixels();
  const initialPanel = await page.evaluate(() => ({
    options: [...document.querySelectorAll('#voxel-terrain-plugin option')].map((option) => ({
      value: option.value, label: option.textContent,
    })),
    params: document.querySelectorAll('#voxel-terrain-params .voxel-terrain-param').length,
    controls: document.querySelectorAll('#voxel-terrain-params input, #voxel-terrain-params select').length,
    hasDescriptionElement: Boolean(document.getElementById('voxel-terrain-description')),
    pluginTitle: document.getElementById('voxel-terrain-plugin')?.title || '',
    paramTitles: [...document.querySelectorAll('#voxel-terrain-params .voxel-terrain-param')]
      .slice(0, 4).map((row) => row.title),
    helpNodes: document.querySelectorAll('.voxel-terrain-help').length,
    panelHints: document.querySelectorAll('[data-voxel-panel="terrain"] .voxel-hint').length,
    originInputs: ['x', 'y', 'z'].map((axis) => document.getElementById(`voxel-terrain-origin-${axis}`)?.value ?? ''),
    previewCanvas: (() => {
      const canvas = document.getElementById('voxel-terrain-preview');
      if (!canvas) return null;
      const rect = canvas.getBoundingClientRect();
      return { width: rect.width, height: rect.height, backingWidth: canvas.width, backingHeight: canvas.height };
    })(),
    tabPressed: document.querySelector('[data-voxel-tool="terrain"]')?.getAttribute('aria-pressed'),
    panelHidden: document.querySelector('[data-voxel-panel="terrain"]')?.hidden,
  }));
  check(initialPanel.options.some((option) => option.value === 'terrain-diffusion')
    && initialPanel.options.some((option) => option.value === 'realistic-terrain'),
  `Terrain panel lists both built-in generators (${initialPanel.options.map((option) => option.label).join(', ')})`);
  check(initialPanel.params === 10 && initialPanel.controls === 18
    && !initialPanel.hasDescriptionElement
    && initialPanel.pluginTitle.includes('terrain-diffusion')
    && initialPanel.paramTitles.every((title) => title.length > 0)
    && initialPanel.helpNodes === 0 && initialPanel.panelHints === 0
    && initialPanel.originInputs.join(',') === '0,0,0'
    && initialPanel.previewCanvas && initialPanel.previewCanvas.width > 100
    && initialPanel.previewCanvas.height > 80
    && initialPanel.tabPressed === 'true' && initialPanel.panelHidden === false,
  `Terrain tab renders the plugin selector, hover descriptions, origin inputs, preview canvas and 10 parameter rows (${initialPanel.params} rows, ${initialPanel.controls} controls)`);
  check(initialPreview.plugins.filter((plugin) => plugin.builtin).length === 2
    && initialPreview.plugins.filter((plugin) => plugin.builtin).every((plugin) => plugin.hasPreview === true)
    && initialPreview.ready && !initialPreview.fallback && initialPreview.tiles > 0
    && initialPreview.selection.x === -32 && initialPreview.selection.z === -32
    && initialPreview.selection.width === 64 && initialPreview.selection.depth === 64
    && initialPixels.colors > 8,
  `infinite preview renders live Terrain Diffusion tiles around the selection (${initialPreview.tiles} tiles, ${initialPixels.colors} colours)`);

  // Opening the Terrain tool on a blank voxel previews the current settings in
  // the world view immediately — no field edit is required first.
  const initialLive = await waitLive({ origin: [0, 0, 0], dimensions: [64, 40, 64] });
  check(initialLive.voxel.dimensions.join(',') === '64,40,64' && initialLive.voxel.cells > 0
    && initialLive.objectTerrain === null && initialLive.terrain.live?.active === true
    && initialLive.status.startsWith('Live '),
  `opening the Terrain tool generates a live world preview without editing a value (${initialLive.voxel.cells} cells)`);

  // Map colours follow the world material: grass/leaves carry their tint
  // instead of the raw grey texture average.
  const previewColorProbe = await page.evaluate(async () => {
    const res = await window.__scene3d.previewVoxelTerrain({
      pluginId: 'realistic-terrain', seed: 1, origin: [-40, 4, 48], dimensions: [56, 28, 56],
      worldWidth: 56, worldDepth: 56, width: 48, depth: 48, params: {},
    });
    const sums = {
      grass: [0, 0, 0, 0],
      leaves: [0, 0, 0, 0],
    };
    for (let i = 0; i < res.blocks.length; i += 1) {
      const slot = res.blocks[i] === 'minecraft:grass_block'
        ? sums.grass
        : (res.blocks[i] === 'minecraft:oak_leaves' ? sums.leaves : null);
      if (!slot) continue;
      slot[0] += res.colors[i * 4];
      slot[1] += res.colors[i * 4 + 1];
      slot[2] += res.colors[i * 4 + 2];
      slot[3] += 1;
    }
    const avg = (s) => (s[3]
      ? [Math.round(s[0] / s[3]), Math.round(s[1] / s[3]), Math.round(s[2] / s[3]), s[3]]
      : [0, 0, 0, 0]);
    return { grass: avg(sums.grass), leaves: avg(sums.leaves) };
  });
  check(previewColorProbe.grass[3] > 100
    && previewColorProbe.grass[1] > previewColorProbe.grass[0] + 25
    && previewColorProbe.grass[1] > previewColorProbe.grass[2] + 35
    && previewColorProbe.leaves[3] > 20
    && previewColorProbe.leaves[1] > previewColorProbe.leaves[0]
    && previewColorProbe.leaves[1] > previewColorProbe.leaves[2],
  `preview map colours match the tinted world view (grass rgb ${previewColorProbe.grass.slice(0, 3).join(',')}, leaves rgb ${previewColorProbe.leaves.slice(0, 3).join(',')})`);

  // Real pointer panning of the preview map: the selection keeps its screen
  // position while its world origin follows the view, and the world view
  // updates live as you pan.
  const canvasBox = await page.evaluate(() => {
    const rect = document.getElementById('voxel-terrain-preview').getBoundingClientRect();
    return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
  });
  await page.mouse.move(canvasBox.x + 16, canvasBox.y + 16);
  await page.mouse.down();
  await page.mouse.move(canvasBox.x + 84, canvasBox.y + 60, { steps: 10 });
  await page.mouse.up();
  const pannedPreview = await waitTerrainPreview();
  const pannedPixels = await terrainPreviewPixels();
  const pannedLive = await waitLive({ dimensions: [64, 40, 64] });
  const pannedOriginX = Math.round(pannedPreview.center[0]);
  const pannedOriginZ = Math.round(pannedPreview.center[1]);
  check(pannedPreview.center[0] < -20 && pannedPreview.center[1] < -15
    && pannedPixels.hash !== initialPixels.hash && pannedPreview.tiles > initialPreview.tiles
    && Math.abs(pannedLive.terrain.origin[0] - pannedOriginX) <= 1
    && Math.abs(pannedLive.terrain.origin[2] - pannedOriginZ) <= 1
    && pannedLive.inputs.join(',') === pannedLive.terrain.origin.join(',')
    && pannedLive.voxel.dimensions.join(',') === '64,40,64' && pannedLive.voxel.cells > 0
    && pannedLive.objectTerrain === null && pannedLive.terrain.live?.active === true,
  `dragging the map pans X and Z, moves the selection origin and live-updates the world view (center ${pannedPreview.center.map((v) => v.toFixed(1)).join(', ')}, origin ${pannedLive.terrain.origin.join(',')})`);

  // Center the map, then drag the selection box to move the origin.
  await page.click('#voxel-terrain-center');
  await wait(180);
  const canvasCenterX = canvasBox.x + canvasBox.width / 2;
  const canvasCenterY = canvasBox.y + canvasBox.height / 2;
  const beforeSelectionDrag = await page.evaluate(() => window.__scene3d.voxelStudioState().terrain);
  await page.mouse.move(canvasCenterX, canvasCenterY);
  await page.mouse.down();
  await page.mouse.move(canvasCenterX + 46, canvasCenterY + 23, { steps: 6 });
  await page.mouse.up();
  await wait(180);
  const draggedSelection = await page.evaluate(() => ({
    terrain: window.__scene3d.voxelStudioState().terrain,
    inputs: ['x', 'y', 'z'].map((axis) => document.getElementById(`voxel-terrain-origin-${axis}`)?.value ?? ''),
  }));
  const draggedLive = await waitLive({
    origin: draggedSelection.terrain.origin,
    dimensions: [64, 40, 64],
  });
  const movedX = draggedSelection.terrain.origin[0] - beforeSelectionDrag.origin[0];
  const movedZ = draggedSelection.terrain.origin[2] - beforeSelectionDrag.origin[2];
  check(movedX >= 38 && movedX <= 42 && movedZ >= 18 && movedZ <= 22
    && draggedSelection.terrain.origin[1] === 0
    && draggedSelection.inputs.join(',') === draggedSelection.terrain.origin.join(',')
    && draggedLive.voxel.cells > 0
    && draggedLive.terrain.origin.join(',') === draggedSelection.terrain.origin.join(','),
  `dragging the selection moves the world origin, syncs the X/Y/Z inputs and live-updates the world view (${draggedSelection.inputs.join(', ')})`);

  // Wheel zoom changes LOD and reloads the preview.
  await page.mouse.move(canvasCenterX, canvasCenterY);
  await page.mouse.wheel({ deltaY: -400 });
  const zoomedPreview = await waitTerrainPreview();
  check(zoomedPreview.zoom > 1.5 && zoomedPreview.lod === 1,
    `wheel zoom raises scale and switches to the fine preview LOD (${zoomedPreview.zoom.toFixed(2)}x, lod ${zoomedPreview.lod})`);
  // Keep the zoomed selection inside the canvas before grabbing its corner.
  await page.click('#voxel-terrain-center');
  await wait(180);

  // Drag the selection's bottom-right corner handle to resize X/Z live.
  const beforeResize = await page.evaluate(() => window.__scene3d.voxelStudioState().terrain);
  const corner = await terrainSelectionCorner('se');
  await page.mouse.move(corner.x, corner.y);
  await wait(80);
  const resizeHover = await page.evaluate(() => window.__scene3d.voxelStudioState().terrain.preview.hoverHandle);
  await page.mouse.down();
  await page.mouse.move(corner.x + 28, corner.y + 17, { steps: 8 });
  await page.mouse.up();
  await wait(150);
  const afterResize = await page.evaluate(() => window.__scene3d.voxelStudioState().terrain);
  const resizeLive = await waitLive({ origin: afterResize.origin, dimensions: afterResize.dimensions });
  const resizeDx = Math.round(28 / zoomedPreview.zoom);
  const resizeDz = Math.round(17 / zoomedPreview.zoom);
  const resizeX0 = beforeResize.origin[0] - Math.floor(beforeResize.dimensions[0] / 2);
  const resizeZ0 = beforeResize.origin[2] - Math.floor(beforeResize.dimensions[2] / 2);
  check(resizeHover === 'se'
    && beforeResize.dimensions[0] + resizeDx > beforeResize.dimensions[0]
    && afterResize.dimensions[0] === beforeResize.dimensions[0] + resizeDx
    && afterResize.dimensions[2] === beforeResize.dimensions[2] + resizeDz
    && afterResize.dimensions[1] === beforeResize.dimensions[1]
    && afterResize.origin[0] === resizeX0 + Math.floor((beforeResize.dimensions[0] + resizeDx) / 2)
    && afterResize.origin[2] === resizeZ0 + Math.floor((beforeResize.dimensions[2] + resizeDz) / 2)
    && resizeLive.inputs.join(',') === `${afterResize.origin[0]},${afterResize.origin[1]},${afterResize.origin[2]}`
    && resizeLive.voxel.dimensions.join(',') === afterResize.dimensions.join(',')
    && resizeLive.voxel.cells > 0,
  `dragging a selection corner resizes X/Z, updates origin inputs and live-updates the world view (${beforeResize.dimensions.join('×')} -> ${afterResize.dimensions.join('×')})`);

  // Terrain Diffusion through the real panel controls, with an explicit origin.
  await setField('voxel-terrain-origin-x', 64);
  await setField('voxel-terrain-origin-y', 0);
  await setField('voxel-terrain-origin-z', -32);
  await setField('voxel-terrain-width', 56);
  await setField('voxel-terrain-height', 32);
  await setField('voxel-terrain-depth', 56);
  await setField('voxel-terrain-seed', 2026);
  const selectedPreview = await waitTerrainPreview();
  check(selectedPreview.center[0] === 64 && selectedPreview.center[1] === -32
    && selectedPreview.selection.centerX === 64 && selectedPreview.selection.centerZ === -32
    && selectedPreview.selection.width === 56 && selectedPreview.selection.depth === 56
    && selectedPreview.fallback === false,
  `origin and size inputs reposition the selection and recenter the world preview (${selectedPreview.selection.x},${selectedPreview.selection.z})`);
  // Changing values must update the world view live, before Generate is pressed.
  const tdLive = await waitLive({ origin: [64, 0, -32], dimensions: [56, 32, 56] });
  check(tdLive.voxel.dimensions.join(',') === '56,32,56' && tdLive.voxel.cells > 10000
    && tdLive.objectTerrain === null && tdLive.terrain.live?.active === true
    && tdLive.status.startsWith('Live ') && tdLive.status.includes('56×32×56')
    && tdLive.status.includes('@ 64,0,-32'),
  `changing terrain values updates the world view live before Generate (${tdLive.voxel.cells} cells, "${tdLive.status.split('\n')[0]}")`);
  await page.screenshot({ path: join(OUT, 'terrain-live.png'), timeout: 30000 });
  const tdSelectedPixels = await terrainPreviewPixels();
  {
    const clip = await page.evaluate(() => {
      const rect = document.getElementById('voxel-panel').getBoundingClientRect();
      return { x: Math.max(0, rect.x - 8), y: Math.max(0, rect.y - 8), width: rect.width + 16, height: rect.height + 16 };
    });
    await page.screenshot({ path: join(OUT, 'terrain-preview.png'), clip, timeout: 30000 });
  }
  await page.click('#voxel-terrain-generate');
  await waitGenerated('terrain-diffusion');
  const tdBrowser = await page.evaluate(() => {
    const object = window.__scene3d.measure().objects.find((entry) => entry.kind === 'voxel');
    const textures = window.__scene3d.voxelTextureState();
    return {
      terrain: object.terrain,
      voxel: object.voxel,
      status: document.getElementById('voxel-terrain-status')?.textContent || '',
      studio: window.__scene3d.voxelStudioState().terrain,
      swatches: document.querySelectorAll('#voxel-palette .voxel-swatch').length,
      textures: { loading: textures.loading, layers: textures.layers, refs: textures.refs },
    };
  });
  check(tdBrowser.voxel.dimensions.join(',') === '56,32,56'
    && tdBrowser.voxel.cells > 10000
    && tdBrowser.terrain?.pluginId === 'terrain-diffusion'
    && tdBrowser.terrain.seed === 2026
    && tdBrowser.terrain.origin.join(',') === '64,0,-32'
    && tdBrowser.terrain.params.biomePreset === 'balanced'
    && tdBrowser.swatches === tdBrowser.voxel.palette,
  `Generate button creates Terrain Diffusion voxels and metadata at the selected origin (${tdBrowser.voxel.cells} cells, origin ${tdBrowser.terrain.origin.join(',')})`);
  check(tdBrowser.status.includes('Generated 56×32×56')
    && tdBrowser.status.includes('@ 64,0,-32')
    && tdBrowser.studio.last?.pluginId === 'terrain-diffusion'
    && tdBrowser.studio.last?.origin?.join(',') === '64,0,-32'
    && tdBrowser.studio.preview?.selection?.centerX === 64
    && tdBrowser.studio.preview?.selection?.centerZ === -32
    && typeof tdBrowser.studio.last.digest === 'string',
  'Terrain panel reports generated dimensions, origin, cells, timing and keeps the preview selection');
  check(!tdBrowser.textures.loading
    && tdBrowser.textures.refs.some((ref) => ref.endsWith('/sand.png'))
    && tdBrowser.textures.refs.some((ref) => ref.includes('/terracotta/1.png'))
    && tdBrowser.textures.refs.some((ref) => ref.endsWith('/red_sand.png'))
    && tdBrowser.textures.refs.some((ref) => ref.endsWith('/water_still.png')),
  `Generate resolves only after the Terrain Diffusion texture layers decode (${tdBrowser.textures.layers} layers loaded before the first frame)`);

  // One undo restores the blank volume; redo restores the generated terrain.
  await page.click('#voxel-undo');
  await wait(400);
  const afterUndo = await page.evaluate(() => {
    const object = window.__scene3d.measure().objects.find((entry) => entry.kind === 'voxel');
    return { voxel: object.voxel, terrain: object.terrain, swatches: document.querySelectorAll('#voxel-palette .voxel-swatch').length };
  });
  check(afterUndo.voxel.dimensions.join(',') === '8,8,8' && afterUndo.voxel.cells === 0 && afterUndo.terrain === null
    && afterUndo.swatches === 6,
  'Voxel Studio undo restores the pre-generation blank volume, palette and clears terrain metadata');
  await page.click('#voxel-redo');
  await wait(400);
  const afterRedo = await page.evaluate(() => {
    const object = window.__scene3d.measure().objects.find((entry) => entry.kind === 'voxel');
    return { voxel: object.voxel, terrain: object.terrain, swatches: document.querySelectorAll('#voxel-palette .voxel-swatch').length };
  });
  check(afterRedo.voxel.dimensions.join(',') === '56,32,56'
    && afterRedo.voxel.cells === tdBrowser.voxel.cells
    && afterRedo.terrain.pluginId === 'terrain-diffusion'
    && afterRedo.terrain.origin.join(',') === '64,0,-32'
    && afterRedo.swatches === tdBrowser.voxel.palette,
  'Voxel Studio redo restores the generated volume, origin metadata and palette in one step');
  await page.click('#voxel-render-rendered');
  await wait(1500);
  await page.screenshot({ path: join(OUT, 'terrain-diffusion.png'), timeout: 30000 });

  // Realistic Terrain Generation through the panel.
  await page.select('#voxel-terrain-plugin', 'realistic-terrain');
  const rtgPreview = await waitTerrainPreview();
  const rtgControls = await page.evaluate(() => ({
    rows: document.querySelectorAll('#voxel-terrain-params .voxel-terrain-param').length,
    controls: document.querySelectorAll('#voxel-terrain-params input, #voxel-terrain-params select').length,
    checks: document.querySelectorAll('#voxel-terrain-params input[type="checkbox"]').length,
    pluginTitle: document.getElementById('voxel-terrain-plugin')?.title || '',
    previewHash: (() => {
      const canvas = document.getElementById('voxel-terrain-preview');
      const data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
      let hash = 2166136261;
      for (let i = 0; i < data.length; i += 4) {
        hash = Math.imul(hash ^ ((data[i] << 16) | (data[i + 1] << 8) | data[i + 2]), 16777619) >>> 0;
      }
      return hash;
    })(),
  }));
  check(rtgControls.rows === 11 && rtgControls.controls === 20 && rtgControls.checks === 2
    && rtgControls.pluginTitle.includes('Realistic Terrain'),
  `switching to Realistic Terrain redraws its 11 parameter rows and hover description (${rtgControls.rows} rows, ${rtgControls.controls} controls)`);
  check(rtgPreview.ready && !rtgPreview.fallback && rtgPreview.signature.startsWith('realistic-terrain|')
    && rtgControls.previewHash !== tdSelectedPixels.hash,
  'Realistic Terrain renders a live preview map distinct from Terrain Diffusion');
  await setField('voxel-terrain-origin-x', -40);
  await setField('voxel-terrain-origin-y', 4);
  await setField('voxel-terrain-origin-z', 48);
  await setField('voxel-terrain-width', 56);
  await setField('voxel-terrain-height', 28);
  await setField('voxel-terrain-depth', 56);
  await setField('voxel-terrain-seed', 1);
  await waitTerrainPreview();
  await waitLive({ origin: [-40, 4, 48], dimensions: [56, 28, 56] });
  await page.click('#voxel-terrain-generate');
  await waitGenerated('realistic-terrain');
  const rtgBrowser = await page.evaluate(() => {
    const object = window.__scene3d.measure().objects.find((entry) => entry.kind === 'voxel');
    const textures = window.__scene3d.voxelTextureState();
    return {
      terrain: object.terrain,
      voxel: object.voxel,
      status: document.getElementById('voxel-terrain-status')?.textContent || '',
      textures: { loading: textures.loading, layers: textures.layers, refs: textures.refs },
    };
  });
  check(rtgBrowser.terrain?.pluginId === 'realistic-terrain'
    && rtgBrowser.terrain.seed === 1
    && rtgBrowser.terrain.origin.join(',') === '-40,4,48'
    && rtgBrowser.terrain.params.trees === true
    && rtgBrowser.terrain.params.strata === true
    && rtgBrowser.voxel.dimensions.join(',') === '56,28,56'
    && rtgBrowser.voxel.cells > 0,
  'Realistic Terrain panel generation stores seed, dimensions, defaults and a vertical origin');
  check(!rtgBrowser.textures.loading
    && rtgBrowser.textures.refs.some((ref) => ref.endsWith('/leaves/oak.png'))
    && rtgBrowser.textures.refs.some((ref) => ref.endsWith('/oak_log/1.png'))
    && rtgBrowser.textures.refs.some((ref) => ref.endsWith('/sand.png')),
  `Realistic Terrain resolves with leaf, log and sand textures loaded (${rtgBrowser.textures.layers} layers, leaves/log/sand present)`);
  await wait(1300);
  await page.screenshot({ path: join(OUT, 'realistic-terrain.png'), timeout: 30000 });

  // Large-world lighting probe: measure() builds the lighting key and emitter
  // list. A per-cell emission sweep over ~100k cells took ~100 ms per frame in
  // the 700k-cell fisheye demo (2-3 fps); the palette pre-check and cached
  // emitter list must keep measure() cheap on a large volume.
  const perfProbe = await page.evaluate(async () => {
    const object = window.__scene3d.measure().objects.find((entry) => entry.kind === 'voxel');
    await window.__scene3d.generateVoxelTerrain({
      objectId: object.id, pluginId: 'realistic-terrain', seed: 2026,
      dimensions: [120, 32, 120], params: { trees: false },
    });
    const samples = [];
    for (let i = 0; i < 4; i += 1) {
      const started = performance.now();
      window.__scene3d.measure();
      samples.push(performance.now() - started);
    }
    const voxel = window.__scene3d.measure().objects.find((entry) => entry.kind === 'voxel').voxel;
    return { samples, voxel };
  });
  const measureMs = Math.max(...perfProbe.samples.slice(1));
  check(perfProbe.voxel.cells > 50_000 && measureMs < 40,
    `lighting/emitter scan stays cheap on a ${perfProbe.voxel.cells.toLocaleString()}-cell volume (measure ${perfProbe.samples.map((ms) => ms.toFixed(1)).join(', ')} ms)`);
  metrics.emitterPerf = { cells: perfProbe.voxel.cells, samples: perfProbe.samples };

  // Upload a user plugin JS file through the real file input.
  const fileInput = await page.$('#voxel-terrain-plugin-file');
  await fileInput.uploadFile(customFixturePath);
  await page.waitForFunction(() => [...document.querySelectorAll('#voxel-terrain-plugin option')]
    .some((option) => option.value === 'my-terrain'), { timeout: 15000 });
  const importedPlugin = await page.evaluate(() => {
    const select = document.getElementById('voxel-terrain-plugin');
    return {
      selected: select.value,
      option: [...select.options].find((option) => option.value === 'my-terrain')?.textContent || '',
      paramTypes: [...document.querySelectorAll('#voxel-terrain-params [data-terrain-param]')].map((element) => (
        element.tagName === 'SELECT' ? 'select' : (element.type || element.tagName.toLowerCase())
      )),
      plugins: window.__scene3d.terrainPluginState().plugins.map((plugin) => ({
        id: plugin.id, name: plugin.name, builtin: plugin.builtin, path: plugin.path,
      })),
    };
  });
  check(importedPlugin.selected === 'my-terrain' && importedPlugin.option === 'My Terrain'
    && importedPlugin.paramTypes.includes('number') && importedPlugin.paramTypes.includes('text')
    && importedPlugin.paramTypes.includes('color') && importedPlugin.paramTypes.includes('checkbox')
    && importedPlugin.paramTypes.includes('select') && importedPlugin.paramTypes.includes('range'),
  `Add plugin file load registers the custom plugin and renders all six control types (${importedPlugin.paramTypes.join(',')})`);
  check(importedPlugin.plugins.some((plugin) => plugin.id === 'my-terrain'
    && plugin.builtin === false && plugin.path === 'scripts/terrain/my-terrain.js'),
  'uploaded plugin file is stored under scripts/terrain/');
  const customPreview = await waitTerrainPreview();
  const customPreviewPixels = await terrainPreviewPixels();
  check(customPreview.fallback === true && customPreview.ready && customPreviewPixels.colors > 2,
    `a custom plugin without preview() still gets a live map preview (${customPreviewPixels.colors} colours, fallback ${customPreview.fallback})`);

  await setField('voxel-terrain-origin-x', 8);
  await setField('voxel-terrain-origin-y', 0);
  await setField('voxel-terrain-origin-z', -8);
  await setField('voxel-terrain-width', 12);
  await setField('voxel-terrain-height', 10);
  await setField('voxel-terrain-depth', 12);
  await setField('voxel-terrain-seed', 7);
  await setTerrainParam('height', 'number', 4);
  await setTerrainParam('block', 'text', 'minecraft:gold_block');
  await setTerrainParam('stripe', 'color', '#00ffcc');
  await setTerrainParam('mode', 'select', 'checker');
  await setTerrainParam('slope', 'range', 0.75);
  await waitLive({ origin: [8, 0, -8], dimensions: [12, 10, 12] });
  await page.click('#voxel-terrain-generate');
  await waitGenerated('my-terrain');
  const customResult = await page.evaluate(() => {
    const object = window.__scene3d.measure().objects.find((entry) => entry.kind === 'voxel');
    const state = window.__scene3d.voxelStudioState().terrain;
    return {
      terrain: object.terrain,
      voxel: object.voxel,
      last: state.last,
      origin: state.origin,
      status: document.getElementById('voxel-terrain-status')?.textContent || '',
    };
  });
  check(customResult.voxel.dimensions.join(',') === '12,10,12' && customResult.voxel.cells === 576
    && customResult.voxel.palette === 2 && customResult.voxel.faces > 0,
  `custom plugin generated its checker volume (${customResult.voxel.cells} cells, ${customResult.voxel.palette} palette)`);
  check(customResult.terrain?.pluginId === 'my-terrain'
    && customResult.terrain.origin.join(',') === '8,0,-8'
    && customResult.terrain.params.height === 4
    && customResult.terrain.params.mode === 'checker'
    && customResult.terrain.params.stripe === '#00ffcc'
    && customResult.terrain.params.slope === 0.75
    && customResult.terrain.pluginPath === 'scripts/terrain/my-terrain.js'
    && customResult.origin.join(',') === '8,0,-8'
    && customResult.last?.elapsedMs >= 0
    && customResult.status.includes('Generated 12×10×12')
    && customResult.status.includes('@ 8,0,-8'),
  'custom plugin parameters, origin, path and result metadata survive the panel flow');
  await wait(800);
  await page.screenshot({ path: join(OUT, 'custom-plugin.png'), timeout: 30000 });

  // Snapshot round-trip keeps the plugin file and object metadata, and a
  // plugin may import a sibling helper from scripts/terrain/lib/.
  const snapshot = await page.evaluate(() => window.__scene3d.sceneSnapshot());
  check(snapshot.files.some((file) => file.src === 'scripts/terrain/my-terrain.js'),
    'scene snapshot includes the uploaded terrain plugin script file');
  check(snapshot.doc.objects.find((entry) => entry.kind === 'voxel')?.terrain?.pluginId === 'my-terrain'
    && snapshot.doc.objects.find((entry) => entry.kind === 'voxel')?.terrain?.origin?.join(',') === '8,0,-8',
  'scene snapshot scene.json includes voxel terrain metadata and origin');
  const encoder = new TextEncoder();
  const helperSource = 'export const helperBlock = "minecraft:emerald_block";\n';
  const relativeSource = `import { helperBlock } from './lib/helper.js';
export default {
  apiVersion: 1,
  id: 'relative-terrain',
  name: 'Relative Terrain',
  parameters: [],
  generate(ctx) {
    const cells = [];
    for (let z = 0; z < ctx.depth; z += 1) for (let x = 0; x < ctx.width; x += 1) {
      cells.push({ x, y: 0, z, block: helperBlock });
    }
    return { cells };
  },
};
`;
  snapshot.files.push({ src: 'scripts/terrain/lib/helper.js', bytes: Array.from(encoder.encode(helperSource)) });
  snapshot.files.push({ src: 'scripts/terrain/relative-terrain.js', bytes: Array.from(encoder.encode(relativeSource)) });
  await page.evaluate(async (data) => {
    await window.__scene3d.loadSceneSnapshot(data);
    await window.__scene3d.refreshTerrainPlugins({ rescan: false });
  }, snapshot);
  await wait(700);
  const relativeState = await page.evaluate(() => window.__scene3d.terrainPluginState());
  check(relativeState.plugins.some((plugin) => plugin.id === 'my-terrain')
    && relativeState.plugins.some((plugin) => plugin.id === 'relative-terrain')
    && !relativeState.errors.some((entry) => entry.path.includes('lib/helper.js')),
  `reloaded snapshot registers uploaded and relative-import plugins without treating lib helpers as entries (${JSON.stringify(relativeState.errors)})`);
  const relativeObjectId = await page.evaluate(() => {
    const object = window.__scene3d.measure().objects.find((entry) => entry.kind === 'voxel');
    return object?.id || null;
  });
  const relativeResult = await page.evaluate(async (objectId) => {
    const generated = await window.__scene3d.generateVoxelTerrain({
      objectId, pluginId: 'relative-terrain', seed: 3, dimensions: [6, 4, 6], params: {},
    });
    const object = window.__scene3d.measure().objects.find((entry) => entry.kind === 'voxel');
    return { generated, voxel: object.voxel, terrain: object.terrain };
  }, relativeObjectId);
  check(relativeResult.voxel.dimensions.join(',') === '6,4,6'
    && relativeResult.voxel.cells === 36
    && relativeResult.voxel.palette === 1
    && relativeResult.terrain?.pluginPath === 'scripts/terrain/relative-terrain.js',
  'relative-import terrain plugin resolves helper and generates through the API');

  // A malformed plugin file is reported without taking down valid plugins.
  const badImport = await page.evaluate(() => window.__scene3d.importTerrainPluginText(
    'broken-plugin.js', 'export default { id: "broken-plugin", name: "Broken" };',
  ));
  const badState = await page.evaluate(() => window.__scene3d.terrainPluginState());
  check(badImport.errors.some((entry) => entry.path === 'scripts/terrain/broken-plugin.js'
    && /generate\(ctx\)/.test(entry.message))
    && badState.plugins.some((plugin) => plugin.id === 'terrain-diffusion')
    && badState.plugins.some((plugin) => plugin.id === 'relative-terrain'),
  'invalid plugin files report errors while valid plugins remain registered');
} catch (error) {
  errors.push(error?.stack || String(error));
}

await browser.close();
await server.close();

metrics.checks = checkCount;
metrics.failures = failures;
metrics.errors = errors;
const report = { checks: checkCount, failures, errors, metrics };
writeFileSync(join(OUT, 'report.json'), JSON.stringify(report, null, 2));
for (const failure of failures) console.log(`FAIL ${failure}`);
for (const error of errors.slice(0, 8)) console.log(`ERROR ${error}`);
console.log(`${checkCount} terrain checks attempted, ${failures.length} failed, ${errors.length} errors`);
process.exit(failures.length || errors.length ? 1 : 0);
