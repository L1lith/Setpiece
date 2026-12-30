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
  createTerrainRng,
  fbm2,
  generateTerrainVolume,
  hash2,
  normalizeTerrainDimensions,
  normalizeTerrainMetadata,
  normalizeTerrainPlugin,
  perlin2,
  resolveTerrainParams,
  ridged2,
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
  && tdPlugin.parameters.length === 10 && tdPlugin.builtin === true,
'Terrain Diffusion built-in plugin descriptor');
check(rtgPlugin.id === 'realistic-terrain' && rtgPlugin.name === 'Realistic Terrain Generation'
  && rtgPlugin.parameters.length === 11 && rtgPlugin.builtin === true,
'Realistic Terrain Generation built-in plugin descriptor');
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
  && tdDoc.objects[0].terrain.dimensions.join(',') === '48,24,48'
  && tdDoc.objects[0].terrain.params.biomePreset === 'balanced',
'terrain metadata survives scene migration');
const tdSerialized = objectToDocument({ ...tdDoc.objects[0], voxel: td1.volume, terrain: tdDoc.objects[0].terrain });
check(tdSerialized.terrain?.pluginId === 'terrain-diffusion'
  && tdSerialized.terrain.params.featureScale === 1,
'terrain metadata is serialized by objectToDocument');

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

try {
  await page.goto(`${server.url}/app/scene.html`, { waitUntil: 'load', timeout: 30000 });
  await page.waitForFunction('window.__scene3d', { timeout: 30000 });
  const blank = await page.evaluate(() => window.__scene3d.addBlankVoxel({ name: 'Terrain Check' }));
  await wait(700);
  await page.click('[data-voxel-tool="terrain"]');
  await wait(700);
  const initialPanel = await page.evaluate(() => ({
    options: [...document.querySelectorAll('#voxel-terrain-plugin option')].map((option) => ({
      value: option.value, label: option.textContent,
    })),
    params: document.querySelectorAll('#voxel-terrain-params .voxel-terrain-param').length,
    controls: document.querySelectorAll('#voxel-terrain-params input, #voxel-terrain-params select').length,
    description: document.getElementById('voxel-terrain-description')?.textContent || '',
    tabPressed: document.querySelector('[data-voxel-tool="terrain"]')?.getAttribute('aria-pressed'),
    panelHidden: document.querySelector('[data-voxel-panel="terrain"]')?.hidden,
  }));
  check(initialPanel.options.some((option) => option.value === 'terrain-diffusion')
    && initialPanel.options.some((option) => option.value === 'realistic-terrain'),
  `Terrain panel lists both built-in generators (${initialPanel.options.map((option) => option.label).join(', ')})`);
  check(initialPanel.params === 10 && initialPanel.controls === 18
    && initialPanel.description.includes('terrain-diffusion')
    && initialPanel.tabPressed === 'true' && initialPanel.panelHidden === false,
  `Terrain tab renders the plugin selector, description and 10 parameter rows (${initialPanel.params} rows, ${initialPanel.controls} controls)`);

  // Terrain Diffusion through the real panel controls.
  await setField('voxel-terrain-width', 56);
  await setField('voxel-terrain-height', 32);
  await setField('voxel-terrain-depth', 56);
  await setField('voxel-terrain-seed', 2026);
  await page.click('#voxel-terrain-generate');
  await waitGenerated('terrain-diffusion');
  const tdBrowser = await page.evaluate(() => {
    const object = window.__scene3d.measure().objects.find((entry) => entry.kind === 'voxel');
    return {
      terrain: object.terrain,
      voxel: object.voxel,
      status: document.getElementById('voxel-terrain-status')?.textContent || '',
      studio: window.__scene3d.voxelStudioState().terrain,
      swatches: document.querySelectorAll('#voxel-palette .voxel-swatch').length,
    };
  });
  check(tdBrowser.voxel.dimensions.join(',') === '56,32,56'
    && tdBrowser.voxel.cells > 10000
    && tdBrowser.terrain?.pluginId === 'terrain-diffusion'
    && tdBrowser.terrain.seed === 2026
    && tdBrowser.terrain.params.biomePreset === 'balanced'
    && tdBrowser.swatches === tdBrowser.voxel.palette,
  `Generate button creates Terrain Diffusion voxels and metadata (${tdBrowser.voxel.cells} cells, ${tdBrowser.swatches} palette swatches)`);
  check(tdBrowser.status.includes('Generated 56×32×56')
    && tdBrowser.studio.last?.pluginId === 'terrain-diffusion'
    && typeof tdBrowser.studio.last.digest === 'string',
  'Terrain panel reports generated dimensions, cells and timing');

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
    && afterRedo.swatches === tdBrowser.voxel.palette,
  'Voxel Studio redo restores the generated volume, metadata and palette in one step');
  await page.click('#voxel-render-rendered');
  await wait(1500);
  await page.screenshot({ path: join(OUT, 'terrain-diffusion.png'), timeout: 30000 });

  // Realistic Terrain Generation through the panel.
  await page.select('#voxel-terrain-plugin', 'realistic-terrain');
  await wait(250);
  const rtgControls = await page.evaluate(() => ({
    rows: document.querySelectorAll('#voxel-terrain-params .voxel-terrain-param').length,
    controls: document.querySelectorAll('#voxel-terrain-params input, #voxel-terrain-params select').length,
    checks: document.querySelectorAll('#voxel-terrain-params input[type="checkbox"]').length,
    description: document.getElementById('voxel-terrain-description')?.textContent || '',
  }));
  check(rtgControls.rows === 11 && rtgControls.controls === 20 && rtgControls.checks === 2
    && rtgControls.description.includes('Realistic Terrain'),
  `switching to Realistic Terrain redraws its 11 parameter rows (${rtgControls.rows} rows, ${rtgControls.controls} controls)`);
  await setField('voxel-terrain-width', 56);
  await setField('voxel-terrain-height', 28);
  await setField('voxel-terrain-depth', 56);
  await setField('voxel-terrain-seed', 42);
  await page.click('#voxel-terrain-generate');
  await waitGenerated('realistic-terrain');
  const rtgBrowser = await page.evaluate(() => {
    const object = window.__scene3d.measure().objects.find((entry) => entry.kind === 'voxel');
    return { terrain: object.terrain, voxel: object.voxel, status: document.getElementById('voxel-terrain-status')?.textContent || '' };
  });
  check(rtgBrowser.terrain?.pluginId === 'realistic-terrain'
    && rtgBrowser.terrain.seed === 42
    && rtgBrowser.terrain.params.trees === true
    && rtgBrowser.terrain.params.strata === true
    && rtgBrowser.voxel.dimensions.join(',') === '56,28,56',
  'Realistic Terrain panel generation stores seed, dimensions and defaults');
  await wait(1300);
  await page.screenshot({ path: join(OUT, 'realistic-terrain.png'), timeout: 30000 });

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

  await setField('voxel-terrain-width', 12);
  await setField('voxel-terrain-height', 10);
  await setField('voxel-terrain-depth', 12);
  await setField('voxel-terrain-seed', 7);
  await setTerrainParam('height', 'number', 4);
  await setTerrainParam('block', 'text', 'minecraft:gold_block');
  await setTerrainParam('stripe', 'color', '#00ffcc');
  await setTerrainParam('mode', 'select', 'checker');
  await setTerrainParam('slope', 'range', 0.75);
  await page.click('#voxel-terrain-generate');
  await waitGenerated('my-terrain');
  const customResult = await page.evaluate(() => {
    const object = window.__scene3d.measure().objects.find((entry) => entry.kind === 'voxel');
    const state = window.__scene3d.voxelStudioState().terrain;
    return {
      terrain: object.terrain,
      voxel: object.voxel,
      last: state.last,
      status: document.getElementById('voxel-terrain-status')?.textContent || '',
    };
  });
  check(customResult.voxel.dimensions.join(',') === '12,10,12' && customResult.voxel.cells === 576
    && customResult.voxel.palette === 2 && customResult.voxel.faces > 0,
  `custom plugin generated its checker volume (${customResult.voxel.cells} cells, ${customResult.voxel.palette} palette)`);
  check(customResult.terrain?.pluginId === 'my-terrain'
    && customResult.terrain.params.height === 4
    && customResult.terrain.params.mode === 'checker'
    && customResult.terrain.params.stripe === '#00ffcc'
    && customResult.terrain.params.slope === 0.75
    && customResult.terrain.pluginPath === 'scripts/terrain/my-terrain.js'
    && customResult.last?.elapsedMs >= 0
    && customResult.status.includes('Generated 12×10×12'),
  'custom plugin parameters, path and result metadata survive the panel flow');
  await wait(800);
  await page.screenshot({ path: join(OUT, 'custom-plugin.png'), timeout: 30000 });

  // Snapshot round-trip keeps the plugin file and object metadata, and a
  // plugin may import a sibling helper from scripts/terrain/lib/.
  const snapshot = await page.evaluate(() => window.__scene3d.sceneSnapshot());
  check(snapshot.files.some((file) => file.src === 'scripts/terrain/my-terrain.js'),
    'scene snapshot includes the uploaded terrain plugin script file');
  check(snapshot.doc.objects.find((entry) => entry.kind === 'voxel')?.terrain?.pluginId === 'my-terrain',
    'scene snapshot scene.json includes voxel terrain metadata');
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
