#!/usr/bin/env node
// Toggleable Minecraft-style voxel rules: fluid flow (water/lava), infinite
// water sources, grass-to-dirt cover, fence/wall/gate connections, animated
// block textures and the Voxel Studio animation / render-mode controls.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { decodePNG } from '../engine/src/png-decode.js';
import {
  compileBlockModel,
  connectionKindFor,
  createConnectionModelResolver,
} from '../engine/src/voxel-models.js';
import {
  buildVoxelBlockTable,
  normalizeVoxelBlockDefinition,
  voxelFluidKind,
} from '../engine/src/voxel-blocks.js';
import {
  applyVoxelMinecraftRules,
  defaultVoxelMinecraftRules,
  minecraftRulesKey,
  normalizeVoxelMinecraftRules,
} from '../engine/src/voxel-minecraft.js';
import { voxelMeshGroups } from '../engine/src/voxel.js';
import { normalizeVoxelVolume } from '../engine/src/scene-schema.js';
import { startWorkspaceServer, launchWebGLBrowser } from './gpu-harness.mjs';

const OUT = 'out/voxel-minecraft-check';
mkdirSync(OUT, { recursive: true });
const failures = [];
const errors = [];
const metrics = {};
let checks = 0;
const check = (condition, message) => {
  checks += 1;
  if (!condition) failures.push(message);
};

// --- Pure model + rule checks ----------------------------------------------
const baseData = JSON.parse(readFileSync('app/voxel-blocks/base/vanilla.json', 'utf8'));
const invData = JSON.parse(readFileSync('app/voxel-blocks/invictus/data.json', 'utf8'));
const baseTex = Object.fromEntries(Object.entries(baseData.textures || {}).map(([key, rel]) => [key, `builtin:base/${rel}`]));
const invTex = Object.fromEntries(Object.entries(invData.textures || {}).map(([key, rel]) => [key, `builtin:invictus/${rel}`]));
const layers = [
  { id: 'base', packId: 'invictus', builtin: true, states: baseData.states, models: baseData.models, textures: baseTex },
  { id: 'invictus', packId: 'invictus', builtin: true, states: invData.states, models: invData.models, textures: invTex },
];

const ids = [
  'minecraft:stone', 'minecraft:grass_block', 'minecraft:dirt', 'minecraft:water',
  'minecraft:lava', 'minecraft:glass', 'minecraft:oak_planks', 'minecraft:oak_fence',
  'minecraft:cobblestone_wall', 'minecraft:oak_fence_gate', 'minecraft:campfire',
  'minecraft:nether_portal',
];
const defs = {};
for (const id of ids) {
  const compiled = compileBlockModel(layers, id);
  defs[id] = normalizeVoxelBlockDefinition(id, {
    ...compiled, textures: {}, model: compiled, renderTypeHint: compiled?.renderTypeHint || null,
  });
}
const tableFor = (volume, palette = null, options = {}) => buildVoxelBlockTable(
  palette ? { ...volume, palette } : volume,
  defs,
  null,
  options,
);
const cellAt = (volume, x, y, z) => volume.cells.find((cell) => cell.x === x && cell.y === y && cell.z === z) || null;
const fluidName = (volume, cell) => (cell ? volume.palette[cell.c] : null);

check(voxelFluidKind('minecraft:water') === 'water'
  && voxelFluidKind('minecraft:flowing_lava') === 'lava'
  && voxelFluidKind('minecraft:stone') === null,
'fluid block IDs map to water/lava and solid blocks map to null');

const defaults = defaultVoxelMinecraftRules();
check(Object.values(defaults).every(Boolean)
  && Object.values(normalizeVoxelMinecraftRules({ flowingWater: false })).filter((value) => value === false).length === 1
  && minecraftRulesKey({ flowingWater: false }) !== minecraftRulesKey({}),
'rule defaults enable every Minecraft behaviour and normalisation preserves explicit off toggles');

// Grass covered by stone becomes dirt; water/glass covers do not.
{
  // Separate clean volumes so the cover type is unambiguous.
  const cover = (coverId) => {
    const palette = ['minecraft:stone', 'minecraft:grass_block', coverId];
    const volume = {
      dimensions: [1, 3, 1],
      palette,
      cells: [{ x: 0, y: 0, z: 0, c: 1 }, { x: 0, y: 1, z: 0, c: 2 }],
      cellSize: 1,
    };
    const table = tableFor(volume);
    return { volume, result: applyVoxelMinecraftRules(volume, { blockTable: table, rules: {} }) };
  };
  const stoneCover = cover('minecraft:stone');
  check(stoneCover.result.changed && stoneCover.result.stats.dirt === 1
    && fluidName(stoneCover.result.volume, cellAt(stoneCover.result.volume, 0, 0, 0)) === 'minecraft:dirt'
    && stoneCover.result.volume.palette.includes('minecraft:dirt'),
  'grass covered by an opaque stone block turns into dirt and adds dirt to the palette');
  const glassCover = cover('minecraft:glass');
  const waterCover = cover('minecraft:water');
  check(!glassCover.result.changed && !waterCover.result.changed,
    'transparent glass and water covers do not turn grass into dirt');
  const uncovered = { dimensions: [1, 2, 1], palette: ['minecraft:grass_block'], cells: [{ x: 0, y: 0, z: 0, c: 0 }], cellSize: 1 };
  const noCover = applyVoxelMinecraftRules(uncovered, { blockTable: tableFor(uncovered), rules: {} });
  check(!noCover.changed, 'uncovered grass stays grass');
  const off = applyVoxelMinecraftRules(stoneCover.volume, { blockTable: tableFor(stoneCover.volume), rules: { grassToDirt: false } });
  check(!off.changed, 'disabling grassToDirt keeps covered grass unchanged');
}

// Water flows 7 cells horizontally, falls 1 level at a time and drains when
// its source is removed.
{
  const floorCells = [];
  for (let z = 0; z < 3; z++) for (let x = 0; x < 9; x++) floorCells.push({ x, y: 0, z, c: 0 });
  const waterVolume = {
    dimensions: [9, 3, 3],
    palette: ['minecraft:stone', 'minecraft:water'],
    cells: [...floorCells, { x: 0, y: 1, z: 1, c: 1 }],
    cellSize: 1,
  };
  const flowed = applyVoxelMinecraftRules(waterVolume, { blockTable: tableFor(waterVolume), rules: {} });
  check(flowed.changed && flowed.stats.flowingWater > 0
    && cellAt(flowed.volume, 0, 1, 1) && !cellAt(flowed.volume, 0, 1, 1).f
    && cellAt(flowed.volume, 1, 1, 1)?.f === 1
    && cellAt(flowed.volume, 7, 1, 1)?.f === 7
    && !cellAt(flowed.volume, 8, 1, 1)
    && cellAt(flowed.volume, 0, 1, 0)?.f === 1,
  `water spreads from a source with level 1..7 and stops after seven cells (${JSON.stringify({ flowing: flowed.stats.flowingWater })})`);
  const off = applyVoxelMinecraftRules(waterVolume, { blockTable: tableFor(waterVolume), rules: { flowingWater: false } });
  check(!off.changed, 'disabling flowingWater keeps a water source static');
  const withoutSource = {
    ...flowed.volume,
    cells: flowed.volume.cells.filter((cell) => !(cell.x === 0 && cell.y === 1 && cell.z === 1)),
  };
  const drained = applyVoxelMinecraftRules(withoutSource, { blockTable: tableFor(withoutSource), rules: {} });
  check(drained.changed && drained.volume.cells.every((cell) => fluidName(drained.volume, cell) !== 'minecraft:water'),
    'removing the source drains every derived flowing water cell');

  const fall = {
    dimensions: [3, 5, 1],
    palette: ['minecraft:stone', 'minecraft:water'],
    cells: [
      { x: 0, y: 0, z: 0, c: 0 }, { x: 1, y: 0, z: 0, c: 0 }, { x: 2, y: 0, z: 0, c: 0 },
      { x: 0, y: 4, z: 0, c: 1 },
    ],
    cellSize: 1,
  };
  const fell = applyVoxelMinecraftRules(fall, { blockTable: tableFor(fall), rules: {} });
  check(fell.changed && cellAt(fell.volume, 0, 3, 0)?.f === 1
    && cellAt(fell.volume, 0, 2, 0)?.f === 1 && cellAt(fell.volume, 0, 1, 0)?.f === 1
    && fluidName(fell.volume, cellAt(fell.volume, 1, 0, 0)) === 'minecraft:stone',
  'falling water drops straight down through empty cells to the floor');
}

// Lava spreads at most 3 cells and has its own toggle.
{
  const cells = [];
  for (let x = 0; x < 8; x++) cells.push({ x, y: 0, z: 0, c: 0 });
  cells.push({ x: 3, y: 1, z: 0, c: 1 });
  const volume = { dimensions: [8, 3, 1], palette: ['minecraft:stone', 'minecraft:lava'], cells, cellSize: 1 };
  const flowed = applyVoxelMinecraftRules(volume, { blockTable: tableFor(volume), rules: {} });
  check(flowed.changed && cellAt(flowed.volume, 2, 1, 0)?.f === 1
    && cellAt(flowed.volume, 1, 1, 0)?.f === 2 && cellAt(flowed.volume, 0, 1, 0)?.f === 3
    && cellAt(flowed.volume, 4, 1, 0)?.f === 1 && cellAt(flowed.volume, 5, 1, 0)?.f === 2
    && cellAt(flowed.volume, 6, 1, 0)?.f === 3 && cellAt(flowed.volume, 7, 1, 0) === null,
  'lava spreads three cells from a source and stops');
  const off = applyVoxelMinecraftRules(volume, { blockTable: tableFor(volume), rules: { flowingLava: false } });
  check(!off.changed, 'disabling flowingLava keeps lava static');
}

// Infinite water: two source ends around a 3x1 pool make the middle a source.
{
  const cells = [{ x: 0, y: 0, z: 0, c: 0 }, { x: 1, y: 0, z: 0, c: 0 }, { x: 2, y: 0, z: 0, c: 0 },
    { x: 0, y: 1, z: 0, c: 1 }, { x: 2, y: 1, z: 0, c: 1 }];
  const volume = { dimensions: [3, 3, 1], palette: ['minecraft:stone', 'minecraft:water'], cells, cellSize: 1 };
  const table = tableFor(volume);
  const made = applyVoxelMinecraftRules(volume, { blockTable: table, rules: {} });
  const madeSources = made.volume.cells.filter((cell) => fluidName(made.volume, cell) === 'minecraft:water' && !(cell.f > 0)).length;
  check(made.changed && madeSources === 3 && made.stats.waterSources === 1,
    `two adjacent water sources with floor support create a new middle source (${JSON.stringify(made.stats)})`);
  const off = applyVoxelMinecraftRules(volume, { blockTable: table, rules: { infiniteWater: false } });
  const offMiddle = cellAt(off.volume, 1, 1, 0);
  check(off.changed && off.stats.waterSources === 0 && offMiddle?.f === 1
    && off.volume.cells.filter((cell) => fluidName(off.volume, cell) === 'minecraft:water' && !(cell.f > 0)).length === 2,
  'disabling infiniteWater keeps the middle cell flowing instead of promoting it to a source');
  const normalized = normalizeVoxelVolume(made.volume);
  const normalizedMiddle = cellAt(normalized, 1, 1, 0);
  check(normalizedMiddle && !(normalizedMiddle.f > 0)
    && normalized.palette.includes('minecraft:water'),
  'scene schema normalization preserves fluid cells and promoted sources');
  const normalizedFlow = normalizeVoxelVolume(off.volume);
  check(cellAt(normalizedFlow, 1, 1, 0)?.f === 1, 'scene schema normalization preserves flowing cell levels');
}

// Water rendering: the grayscale strip is tinted Minecraft blue, adjacent
// water cells emit no interior panes, and unequal levels meet in a sloped
// corner height shared by both cells.
{
  const waterDef = defs['minecraft:water'];
  const tint = waterDef?.model?.cubeFaces?.top?.tint;
  check(Array.isArray(tint)
    && Math.abs(tint[0] - 0x3f / 255) < 1e-4
    && Math.abs(tint[1] - 0x76 / 255) < 1e-4
    && Math.abs(tint[2] - 0xe4 / 255) < 1e-4,
  `water fallback cube carries Minecraft's fixed #3f76e4 tint (${JSON.stringify(tint)})`);

  const pair = {
    dimensions: [2, 1, 1],
    palette: ['minecraft:stone', 'minecraft:water'],
    cells: [{ x: 0, y: 0, z: 0, c: 1 }, { x: 1, y: 0, z: 0, c: 1 }],
    cellSize: 1,
  };
  const pairMesh = voxelMeshGroups(pair, { blockTable: tableFor(pair) });
  const pairWater = pairMesh.groups.find((group) => group.blockValue === 'minecraft:water');
  check(pairWater && pairWater.faces === 10,
    `two adjacent water sources share no interior faces (${pairWater?.faces} faces: 2 tops, 2 bottoms, 6 outer sides)`);

  const slope = {
    dimensions: [2, 2, 1],
    palette: ['minecraft:stone', 'minecraft:water'],
    cells: [
      { x: 0, y: 0, z: 0, c: 0 }, { x: 1, y: 0, z: 0, c: 0 },
      { x: 0, y: 1, z: 0, c: 1 }, { x: 1, y: 1, z: 0, c: 1, f: 2 },
    ],
    cellSize: 1,
  };
  const slopeMesh = voxelMeshGroups(slope, { blockTable: tableFor(slope) });
  const slopeWater = slopeMesh.groups.find((group) => group.blockValue === 'minecraft:water');
  const ys = new Set();
  for (let index = 1; index < slopeWater.positions.length; index += 3) ys.add(Math.round(slopeWater.positions[index] * 1e4) / 1e4);
  const shared = (8 / 9 + 6 / 9) / 2;
  check(slopeWater && slopeWater.faces === 8
    && [...ys].some((y) => Math.abs(y - 8 / 9) < 1e-3)
    && [...ys].some((y) => Math.abs(y - 6 / 9) < 1e-3)
    && [...ys].some((y) => Math.abs(y - shared) < 1e-3)
    && Math.max(...slopeWater.flags) & 4,
  `a source beside level-2 water slopes through a shared averaged corner height and stays tinted (${JSON.stringify({ faces: slopeWater?.faces, ys: [...ys].sort((a, b) => a - b), flags: slopeWater?.flags?.[0] })})`);
}

// Connections: models resolve arms from neighbour properties and the mesher
// consumes those per-cell models.
{
  check(connectionKindFor('minecraft:oak_fence', baseData.states['minecraft:oak_fence']) === 'fence'
    && connectionKindFor('minecraft:cobblestone_wall', baseData.states['minecraft:cobblestone_wall']) === 'wall'
    && connectionKindFor('minecraft:oak_fence_gate', baseData.states['minecraft:oak_fence_gate']) === 'fence_gate'
    && connectionKindFor('minecraft:stone', baseData.states['minecraft:stone']) === null,
  'fence, wall and fence-gate blockstates are classified for neighbour models');
  const resolver = createConnectionModelResolver(layers);
  const post = resolver('minecraft:oak_fence', { north: 'false', east: 'false', south: 'false', west: 'false' });
  const east = resolver('minecraft:oak_fence', { north: 'false', east: 'true', south: 'false', west: 'false' });
  const wall = resolver('minecraft:cobblestone_wall', { up: 'true', north: 'tall', east: 'low', south: 'none', west: 'none' });
  const gateN = resolver('minecraft:oak_fence_gate', { facing: 'north', in_wall: 'false', open: 'false' });
  const gateE = resolver('minecraft:oak_fence_gate', { facing: 'east', in_wall: 'false', open: 'false' });
  check(post && east && east.bounds[3] > post.bounds[3] + 0.2
    && wall && wall.bounds[3] > 0.6 && wall.bounds[5] > 0.6
    && gateN && gateE && gateN.bounds[5] - gateN.bounds[2] < 0.2 && gateE.bounds[5] - gateE.bounds[2] > 0.9,
  `neighbour models add fence arms, wall sides and rotate the gate axis (${JSON.stringify({ post: post?.bounds, east: east?.bounds, wall: wall?.bounds, gateN: gateN?.bounds, gateE: gateE?.bounds })})`);

  const row = [
    { x: 0, y: 0, z: 0, c: 0 }, { x: 1, y: 0, z: 0, c: 0 }, { x: 2, y: 0, z: 0, c: 1 },
    { x: 3, y: 0, z: 0, c: 2 }, { x: 4, y: 0, z: 0, c: 3 },
  ];
  const volume = {
    dimensions: [5, 1, 1],
    palette: ['minecraft:stone', 'minecraft:oak_fence', 'minecraft:cobblestone_wall', 'minecraft:oak_fence_gate'],
    cells: row,
    cellSize: 1,
  };
  const plain = voxelMeshGroups(volume, { blockTable: tableFor(volume) });
  const connected = voxelMeshGroups(volume, { blockTable: tableFor(volume, null, { connectionResolver: resolver }) });
  check(connected.faces > plain.faces + 10,
    `neighbour-aware fence/wall/gate meshing adds connection geometry (${plain.faces} -> ${connected.faces} faces)`);
}

// --- Browser checks ---------------------------------------------------------
const server = await startWorkspaceServer();
const browser = await launchWebGLBrowser();
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1400, height: 900 });
  page.on('dialog', (dialog) => dialog.accept());
  page.on('pageerror', (error) => errors.push(String(error?.stack || error)));
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
  await page.evaluateOnNewDocument(() => {
    Object.defineProperty(navigator, 'webdriver', { get: () => false });
    window.__SETPIECE_HEADLESS__ = true;
  });
  await page.goto(`${server.url}/app/scene.html`, { waitUntil: 'load', timeout: 30_000 });
  await page.waitForFunction('!!window.__scene3d && window.__viewerReady === true', { timeout: 30_000 });
  await page.evaluate(async () => {
    const ed = window.__scene3d;
    ed.newProject();
    await new Promise((resolve) => setTimeout(resolve, 350));
    ed.setRendererMode('webgl2');
    ed.setRenderMode('editor');
    ed.setVoxelOutlineMode('edges');
    const blank = ed.addBlankVoxel({ dimensions: [10, 5, 10], name: 'Minecraft rules' });
    const snap = await ed.sceneSnapshot();
    const obj = snap.doc.objects.find((entry) => entry.id === blank.id);
    const palette = [
      'minecraft:stone', 'minecraft:grass_block', 'minecraft:water', 'minecraft:oak_fence',
      'minecraft:cobblestone_wall', 'minecraft:oak_fence_gate', 'minecraft:campfire',
      'minecraft:nether_portal', 'minecraft:lava',
    ];
    const cells = [];
    for (let z = 0; z < 10; z++) for (let x = 0; x < 10; x++) cells.push({ x, y: 0, z, c: 0 });
    for (let x = 0; x < 10; x++) cells.push({ x, y: 1, z: 7, c: 0 });
    cells.push({ x: 0, y: 1, z: 0, c: 1 }, { x: 0, y: 2, z: 0, c: 0 });
    cells.push({ x: 2, y: 1, z: 2, c: 2 });
    cells.push({ x: 6, y: 1, z: 6, c: 2 }, { x: 8, y: 1, z: 6, c: 2 });
    cells.push({ x: 1, y: 1, z: 5, c: 3 }, { x: 2, y: 1, z: 5, c: 3 },
      { x: 3, y: 1, z: 5, c: 4 }, { x: 4, y: 1, z: 5, c: 5 }, { x: 5, y: 1, z: 5, c: 3 });
    cells.push({ x: 7, y: 1, z: 1, c: 6 }, { x: 8, y: 1, z: 1, c: 7 });
    cells.push({ x: 1, y: 1, z: 8, c: 8 });
    obj.voxel = { dimensions: [10, 5, 10], palette, cells, cellSize: 1 };
    ed.exitVoxelStudio?.();
    await ed.loadSceneSnapshot(snap);
    await new Promise((resolve) => setTimeout(resolve, 800));
    for (let i = 0; i < 180; i++) {
      const state = ed.voxelTextureState();
      if (!state.loading && state.layers >= 12 && ed.voxelAnimationState().animatedLayers >= 3) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    ed.setRendererMode('webgl2');
    ed.setRenderMode('editor');
    ed.setVoxelOutlineMode('edges');
    ed.enterVoxelStudio(blank.id);
    await new Promise((resolve) => setTimeout(resolve, 700));
    window.__mcObjectId = blank.id;
  });
  await new Promise((resolve) => setTimeout(resolve, 500));

  const initial = await page.evaluate(() => {
    const ed = window.__scene3d;
    const st = ed.voxelStudioState();
    const anim = ed.voxelAnimationState();
    return {
      rules: st.rules,
      renderMode: st.renderMode,
      controls: {
        play: Boolean(document.getElementById('voxel-anim-play')),
        pause: Boolean(document.getElementById('voxel-anim-pause')),
        stop: Boolean(document.getElementById('voxel-anim-stop')),
        editor: Boolean(document.getElementById('voxel-render-editor')),
        rendered: Boolean(document.getElementById('voxel-render-rendered')),
        rules: Boolean(document.getElementById('voxel-rules-settings')),
      },
      animatedLayers: anim.layers,
      layerSize: ed.voxelTextureState().layerSize,
      initialPlaying: anim.playing,
    };
  });
  check(Object.values(initial.rules).every((value) => value === true)
    && Object.values(initial.controls).every(Boolean)
    && initial.renderMode === 'editor',
  `Voxel Studio exposes default-on rule toggles, animation controls and Editor/Rendered mode controls (${JSON.stringify(initial)})`);
  check(initial.initialPlaying === true
    && initial.animatedLayers.some((layer) => layer.ref.includes('fire_0'))
    && initial.animatedLayers.some((layer) => layer.ref.includes('nether_portal'))
    && initial.animatedLayers.some((layer) => layer.ref.includes('water_still'))
    && initial.layerSize <= 128,
  `animated campfire, nether portal, water and lava strips load at frame resolution (${JSON.stringify({ layers: initial.animatedLayers.map((layer) => [layer.ref.split('/').pop(), layer.frameCount]), layerSize: initial.layerSize })})`);

  // Open the Rules popover and toggle grass off then on, which runs all enabled
  // Minecraft rules through the real studio checkbox path.
  await page.click('#voxel-rules-settings');
  await new Promise((resolve) => setTimeout(resolve, 150));
  const rulesPopoverVisible = await page.evaluate(() => !document.getElementById('voxel-rules-popover').hidden);
  await page.$eval('#voxel-rule-grass-dirt', (el) => { el.checked = false; el.dispatchEvent(new Event('change', { bubbles: true })); });
  await new Promise((resolve) => setTimeout(resolve, 280));
  const rulesOffState = await page.evaluate(() => window.__scene3d.voxelStudioState().rules);
  await page.$eval('#voxel-rule-grass-dirt', (el) => { el.checked = true; el.dispatchEvent(new Event('change', { bubbles: true })); });
  await new Promise((resolve) => setTimeout(resolve, 950));
  const afterRules = await page.evaluate(async () => {
    const ed = window.__scene3d;
    const snap = await ed.sceneSnapshot();
    const obj = snap.doc.objects.find((entry) => entry.id === window.__mcObjectId);
    const v = obj.voxel;
    const at = (x, y, z) => {
      const cell = v.cells.find((entry) => entry.x === x && entry.y === y && entry.z === z);
      return cell ? { p: v.palette[cell.c], f: cell.f || 0 } : null;
    };
    return {
      rules: obj.minecraftRules,
      grass: at(0, 1, 0),
      flow1: at(2, 1, 3), flow3: at(4, 1, 2),
      infinite: [at(6, 1, 6), at(7, 1, 6), at(8, 1, 6)],
      lavaFlow: at(2, 1, 8), lava2: at(3, 1, 8),
      storedRules: Boolean(snap.doc.objects.find((entry) => entry.id === window.__mcObjectId)?.minecraftRules),
      faces: ed.voxelInfo(window.__mcObjectId)?.faces,
      matrix: obj.matrix.slice(),
    };
  });
  check(rulesPopoverVisible && rulesOffState.grassToDirt === false
    && Object.values(afterRules.rules).every(Boolean)
    && afterRules.grass?.p === 'minecraft:dirt'
    && afterRules.flow1?.p === 'minecraft:water' && afterRules.flow1?.f === 1
    && afterRules.flow3?.p === 'minecraft:water' && afterRules.flow3?.f === 2
    && afterRules.infinite.every((cell) => cell?.p === 'minecraft:water' && cell.f === 0)
    && afterRules.lavaFlow?.p === 'minecraft:lava' && afterRules.lavaFlow?.f === 1
    && afterRules.lava2?.p === 'minecraft:lava' && afterRules.lava2?.f === 2
    && afterRules.storedRules,
  `Rules toggles drive fluid flow, infinite water, lava spread and grass-to-dirt and persist in scene.json (${JSON.stringify({ grass: afterRules.grass, flow1: afterRules.flow1, flow3: afterRules.flow3, infinite: afterRules.infinite, lava: [afterRules.lavaFlow, afterRules.lava2] })})`);
  await page.click('#voxel-rules-close');
  await new Promise((resolve) => setTimeout(resolve, 150));

  // Picker icons: tinted blue water and a composed campfire (logs + fire), not
  // a bare log texture. Both are generated as data URLs and painted into the
  // live library and palette swatches.
  await page.waitForFunction(() => {
    const water = document.querySelector('.voxel-block-swatch[data-block-id="minecraft:water"] img');
    const campfire = document.querySelector('.voxel-block-swatch[data-block-id="minecraft:campfire"] img');
    return water?.src.startsWith('data:image/png') && campfire?.src.startsWith('data:image/png');
  }, { timeout: 15_000 });
  const icons = await page.evaluate(async () => {
    const sample = async (selector) => {
      const image = document.querySelector(selector);
      const canvas = document.createElement('canvas');
      canvas.width = 64;
      canvas.height = 64;
      const context = canvas.getContext('2d');
      context.drawImage(image, 0, 0, 64, 64);
      const pixels = context.getImageData(0, 0, 64, 64).data;
      let r = 0; let g = 0; let b = 0; let a = 0; let n = 0;
      let firePixels = 0; let logPixels = 0;
      for (let y = 0; y < 64; y++) {
        for (let x = 0; x < 64; x++) {
          const i = (y * 64 + x) * 4;
          const pr = pixels[i]; const pg = pixels[i + 1]; const pb = pixels[i + 2]; const pa = pixels[i + 3];
          r += pr; g += pg; b += pb; a += pa; n += 1;
          if (pa > 80 && pr > 120 && pr > pg + 25 && pg > pb + 10) firePixels += 1;
          if (pa > 80 && pr < 150 && pg < 140 && pb < 120 && pr > pb - 10) logPixels += 1;
        }
      }
      return { src: image.src.slice(0, 22), avg: [r / n, g / n, b / n, a / n].map(Math.round), firePixels, logPixels };
    };
    return {
      water: await sample('.voxel-block-swatch[data-block-id="minecraft:water"] img'),
      campfire: await sample('.voxel-block-swatch[data-block-id="minecraft:campfire"] img'),
      paletteWater: document.querySelector('.voxel-swatch[data-color="minecraft:water"] img')?.src.startsWith('data:image/png') || false,
    };
  });
  check(icons.water.src.startsWith('data:image/png') && icons.water.avg[3] > 15
    && icons.water.avg[2] > icons.water.avg[0] + 10
    && icons.paletteWater === true,
  `water picker icon is a blue tinted texture in the library and palette (${JSON.stringify(icons.water)})`);
  check(icons.campfire.src.startsWith('data:image/png') && icons.campfire.firePixels > 60
    && icons.campfire.logPixels > 80,
  `campfire picker icon composites logs and flames instead of a bare log texture (${JSON.stringify(icons.campfire)})`);

  // Sample the rendered water surface itself: it must be blue rather than raw
  // gray, and the source/flow surface pixels must carry the water tint.
  const waterPixel = await page.evaluate(({ matrix }) => new Promise((resolve) => {
    const ed = window.__scene3d;
    const local = [-2.5, -1.5 + 8 / 9, -2.5];
    const wx = matrix[0] * local[0] + matrix[4] * local[1] + matrix[8] * local[2] + matrix[12];
    const wy = matrix[1] * local[0] + matrix[5] * local[1] + matrix[9] * local[2] + matrix[13];
    const wz = matrix[2] * local[0] + matrix[6] * local[1] + matrix[10] * local[2] + matrix[14];
    const projected = ed.project(wx, wy, wz);
    const rect = document.getElementById('gl-view').getBoundingClientRect();
    const measured = ed.measure();
    const x = Math.round(projected[0] * rect.width / measured.render.width);
    const y = Math.round(projected[1] * rect.height / measured.render.height);
    const animation = ed.voxelAnimationState?.();
    ed.setVoxelAnimationTime(animation?.timeMs || 0, { pause: true });
    requestAnimationFrame(() => {
      const out = document.createElement('canvas');
      out.width = Math.max(1, Math.round(rect.width));
      out.height = Math.max(1, Math.round(rect.height));
      const context = out.getContext('2d');
      for (const id of ['view', 'water-view', 'gl-view', 'gpu-view']) {
        const canvas = document.getElementById(id);
        if (!canvas) continue;
        const style = getComputedStyle(canvas);
        if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) continue;
        if (!canvas.width || !canvas.height) continue;
        context.drawImage(canvas, 0, 0, out.width, out.height);
      }
      let r = 0; let g = 0; let b = 0; let a = 0; let n = 0;
      const left = Math.max(0, x - 2);
      const top = Math.max(0, y - 2);
      const data = context.getImageData(left, top, 5, 5).data;
      for (let i = 0; i < data.length; i += 4) {
        r += data[i]; g += data[i + 1]; b += data[i + 2]; a += data[i + 3]; n += 1;
      }
      resolve({ x, y, rgba: [r / n, g / n, b / n, a / n].map(Math.round) });
    });
  }), { matrix: afterRules.matrix });
  check(waterPixel.rgba[2] > waterPixel.rgba[0] + 12,
    `rendered water surface is blue in the viewport (${JSON.stringify(waterPixel)})`);
  metrics.waterPixel = waterPixel.rgba;
  metrics.icons = { water: icons.water.avg, campfire: { fire: icons.campfire.firePixels, log: icons.campfire.logPixels } };

  await new Promise((resolve) => setTimeout(resolve, 150));
  await page.screenshot({ path: join(OUT, 'minecraft-rules-editor.png') });

  // Connections on/off/on changes the rendered mesh face count and preserves
  // the visible fence/wall/gate geometry.
  const connectedFaces = afterRules.faces;
  await page.evaluate(() => window.__scene3d.setVoxelRules({ blockConnections: false }));
  await new Promise((resolve) => setTimeout(resolve, 450));
  const facesOff = await page.evaluate(() => window.__scene3d.voxelInfo(window.__mcObjectId)?.faces);
  await page.evaluate(() => window.__scene3d.setVoxelRules({ blockConnections: true }));
  await new Promise((resolve) => setTimeout(resolve, 450));
  const facesOn = await page.evaluate(() => window.__scene3d.voxelInfo(window.__mcObjectId)?.faces);
  check(connectedFaces > facesOff && facesOn === connectedFaces,
    `blockConnections toggles fence/wall/gate arms in the live mesh (${facesOff} -> ${facesOn})`);
  metrics.connections = { connected: connectedFaces, off: facesOff, on: facesOn };
  metrics.layerSize = initial.layerSize;

  // Animation controls: pause freezes frame and clock, play resumes, stop
  // resets to zero; capturing t0/t800 proves campfire + portal pixels repaint.
  await page.click('#voxel-anim-pause');
  await new Promise((resolve) => setTimeout(resolve, 220));
  const paused0 = await page.evaluate(() => window.__scene3d.voxelAnimationState());
  await new Promise((resolve) => setTimeout(resolve, 360));
  const paused1 = await page.evaluate(() => window.__scene3d.voxelAnimationState());
  check(paused0.playing === false && paused0.paused === true
    && paused1.timeMs === paused0.timeMs
    && paused0.layers.every((layer, index) => layer.currentFrame === paused1.layers[index]?.currentFrame),
  `Pause freezes the voxel animation clock and frames (${JSON.stringify({ t0: paused0.timeMs, t1: paused1.timeMs })})`);
  await page.click('#voxel-anim-play');
  await new Promise((resolve) => setTimeout(resolve, 500));
  const playing = await page.evaluate(() => window.__scene3d.voxelAnimationState());
  check(playing.playing === true && playing.paused === false
    && paused0.layers.some((layer, index) => layer.currentFrame !== playing.layers[index]?.currentFrame),
  'Play resumes frame advancement');
  await page.click('#voxel-anim-stop');
  await new Promise((resolve) => setTimeout(resolve, 220));
  const stopped = await page.evaluate(() => window.__scene3d.voxelAnimationState());
  check(stopped.playing === false && stopped.stopped === true && stopped.timeMs === 0,
    `Stop resets the voxel animation clock to zero (${JSON.stringify({ stopped: stopped.stopped, timeMs: stopped.timeMs })})`);

  // Visual portal + campfire frame change at two fixed times.
  const clip = { x: 330, y: 70, width: 810, height: 720 };
  const capture = async (name) => {
    // Composite the stacked canvases inside one render frame. A plain page
    // screenshot can return the desynchronized #view underlay blank, which
    // made whole-background differences look like animation changes.
    const dataUrl = await page.evaluate((region) => new Promise((resolve) => {
      const ed = window.__scene3d;
      const animation = ed.voxelAnimationState?.();
      ed.setVoxelAnimationTime(animation?.paused ? animation.timeMs : 0);
      requestAnimationFrame(() => {
        const out = document.createElement('canvas');
        out.width = region.width;
        out.height = region.height;
        const context = out.getContext('2d');
        for (const id of ['view', 'water-view', 'gl-view', 'gpu-view', 'overlay-view']) {
          const canvas = document.getElementById(id);
          if (!canvas) continue;
          const style = getComputedStyle(canvas);
          if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) continue;
          const rect = canvas.getBoundingClientRect();
          if (!(rect.width > 0) || !(rect.height > 0) || !canvas.width || !canvas.height) continue;
          const sx = ((region.x - rect.left) / rect.width) * canvas.width;
          const sy = ((region.y - rect.top) / rect.height) * canvas.height;
          const sw = (region.width / rect.width) * canvas.width;
          const sh = (region.height / rect.height) * canvas.height;
          const srcX0 = Math.max(0, sx);
          const srcY0 = Math.max(0, sy);
          const srcX1 = Math.min(canvas.width, sx + sw);
          const srcY1 = Math.min(canvas.height, sy + sh);
          if (srcX1 <= srcX0 || srcY1 <= srcY0) continue;
          const dx = (srcX0 - sx) * (region.width / sw);
          const dy = (srcY0 - sy) * (region.height / sh);
          const dw = (srcX1 - srcX0) * (region.width / sw);
          const dh = (srcY1 - srcY0) * (region.height / sh);
          context.drawImage(canvas, srcX0, srcY0, srcX1 - srcX0, srcY1 - srcY0, dx, dy, dw, dh);
        }
        resolve(out.toDataURL('image/png'));
      });
    }), clip);
    const bytes = Buffer.from(String(dataUrl).split(',')[1] || '', 'base64');
    writeFileSync(join(OUT, name), bytes);
    return decodePNG(bytes);
  };
  await page.evaluate(() => window.__scene3d.setVoxelAnimationTime(0));
  await new Promise((resolve) => setTimeout(resolve, 450));
  const frame0 = await capture('anim-t0.png');
  await page.evaluate(() => window.__scene3d.setVoxelAnimationTime(800));
  await new Promise((resolve) => setTimeout(resolve, 450));
  const frame1 = await capture('anim-t800.png');
  let animDiff = 0;
  for (let i = 0; i < Math.min(frame0.data.length, frame1.data.length); i += 4) {
    if (Math.max(
      Math.abs(frame0.data[i] - frame1.data[i]),
      Math.abs(frame0.data[i + 1] - frame1.data[i + 1]),
      Math.abs(frame0.data[i + 2] - frame1.data[i + 2]),
    ) > 20) animDiff += 1;
  }
  check(animDiff > 2000, `campfire, portal and water frames repaint the live scene (${animDiff} changed pixels)`);
  metrics.animationDiff = animDiff;

  // The animations rule toggles timer + disables transport controls; turning
  // it back on restores playback.
  await page.click('#voxel-anim-play');
  await new Promise((resolve) => setTimeout(resolve, 250));
  await page.evaluate(() => window.__scene3d.setVoxelRules({ animations: false }));
  await new Promise((resolve) => setTimeout(resolve, 260));
  const animOff0 = await page.evaluate(() => {
    const state = window.__scene3d.voxelAnimationState();
    return { disabled: document.getElementById('voxel-anim-play')?.disabled, timeMs: state.timeMs, frames: state.layers.map((layer) => layer.currentFrame) };
  });
  await new Promise((resolve) => setTimeout(resolve, 360));
  const animOff1 = await page.evaluate(() => {
    const state = window.__scene3d.voxelAnimationState();
    return { disabled: document.getElementById('voxel-anim-play')?.disabled, timeMs: state.timeMs, frames: state.layers.map((layer) => layer.currentFrame) };
  });
  await page.evaluate(() => window.__scene3d.setVoxelRules({ animations: true }));
  await new Promise((resolve) => setTimeout(resolve, 500));
  const animOn = await page.evaluate(() => {
    const state = window.__scene3d.voxelAnimationState();
    return { disabled: document.getElementById('voxel-anim-play')?.disabled, playing: state.playing, frames: state.layers.map((layer) => layer.currentFrame) };
  });
  check(animOff0.disabled === true && animOff1.disabled === true
    && animOff1.timeMs === animOff0.timeMs
    && animOff0.frames.every((frame, index) => frame === animOff1.frames[index])
    && animOn.disabled === false && animOn.playing === true
    && animOn.frames.some((frame, index) => frame !== animOff1.frames[index]),
  `the Animated textures rule freezes frames, disables playback, then resumes (${JSON.stringify({ off0: animOff0, off1: animOff1, on: animOn })})`);

  // Render mode inside Voxel Studio: Rendered hides outlines and studio
  // overlay; Editor restores them; exiting keeps the chosen mode.
  await page.click('#voxel-render-rendered');
  await new Promise((resolve) => setTimeout(resolve, 550));
  const renderedState = await page.evaluate(() => ({
    mode: window.__scene3d.voxelStudioState().renderMode,
    outline: window.__scene3d.voxelOutlineState(),
    mainButton: document.querySelector('[data-render="rendered"]')?.getAttribute('aria-pressed'),
  }));
  await capture('minecraft-rendered.png');
  await page.click('#voxel-render-editor');
  await new Promise((resolve) => setTimeout(resolve, 500));
  const editorState = await page.evaluate(() => ({
    mode: window.__scene3d.voxelStudioState().renderMode,
    outline: window.__scene3d.voxelOutlineState(),
    mainButton: document.querySelector('[data-render="editor"]')?.getAttribute('aria-pressed'),
  }));
  await capture('minecraft-editor.png');
  check(renderedState.mode === 'rendered' && renderedState.outline.visible === false
    && renderedState.mainButton === 'true'
    && editorState.mode === 'editor' && editorState.outline.visible === true
    && editorState.mainButton === 'true',
  `Editor/Rendered controls sync with the scene toolbar and hide outlines in Rendered mode (${JSON.stringify({ rendered: renderedState, editor: editorState })})`);

  // Reload the serialized scene and verify rules + fluid metadata survive.
  const reload = await page.evaluate(async () => {
    const ed = window.__scene3d;
    ed.setVoxelRules({ flowingLava: false }, window.__mcObjectId);
    const snap = await ed.sceneSnapshot();
    await ed.loadSceneSnapshot(snap);
    await new Promise((resolve) => setTimeout(resolve, 750));
    const obj = snap.doc.objects.find((entry) => entry.id === window.__mcObjectId);
    const st = ed.voxelRulesState(window.__mcObjectId);
    const v = obj.voxel;
    return {
      rules: st.rules,
      serializedRules: obj.minecraftRules,
      flowCell: v.cells.find((cell) => cell.x === 2 && cell.y === 1 && cell.z === 3),
      dirtCell: v.cells.find((cell) => cell.x === 0 && cell.y === 1 && cell.z === 0),
      palette: v.palette,
    };
  });
  check(reload.rules.flowingLava === false && reload.rules.flowingWater === true
    && reload.serializedRules?.flowingLava === false
    && reload.flowCell?.f === 1
    && reload.dirtCell && reload.palette[reload.dirtCell.c] === 'minecraft:dirt',
  `scene.json round-trips rule toggles, dirt palette changes and fluid levels (${JSON.stringify({ rules: reload.rules, flow: reload.flowCell })})`);

  const ruleHistory = await page.evaluate(() => {
    const ed = window.__scene3d;
    const id = window.__mcObjectId;
    ed.setVoxelRules({ flowingLava: true }, id);
    ed.setVoxelRules({ flowingLava: false }, id);
    const off = ed.voxelRulesState(id).rules.flowingLava;
    ed.undo();
    const undone = ed.voxelRulesState(id).rules.flowingLava;
    ed.redo();
    const redone = ed.voxelRulesState(id).rules.flowingLava;
    return { off, undone, redone };
  });
  check(ruleHistory.off === false && ruleHistory.undone === true && ruleHistory.redone === false,
    `rule toggles are one undo step each and redo restores the off state (${JSON.stringify(ruleHistory)})`);

  // Editing through the real studio pointer path runs the rules too: placing
  // water flows it, and placing stone on a grass block turns the grass to dirt.
  await page.evaluate(async () => {
    const ed = window.__scene3d;
    ed.newProject();
    await new Promise((resolve) => setTimeout(resolve, 350));
    ed.setRendererMode('webgl2');
    ed.setRenderMode('editor');
    ed.setVoxelOutlineMode('off');
    const blank = ed.addBlankVoxel({ dimensions: [6, 4, 6], name: 'Edit rules' });
    const snap = await ed.sceneSnapshot();
    const obj = snap.doc.objects.find((entry) => entry.id === blank.id);
    const cells = [];
    for (let z = 0; z < 6; z++) for (let x = 0; x < 6; x++) cells.push({ x, y: 0, z, c: 0 });
    cells.push({ x: 4, y: 1, z: 0, c: 1 });
    obj.voxel = { dimensions: [6, 4, 6], palette: ['minecraft:stone', 'minecraft:grass_block'], cells, cellSize: 1 };
    ed.exitVoxelStudio?.();
    await ed.loadSceneSnapshot(snap);
    await new Promise((resolve) => setTimeout(resolve, 750));
    window.__editId = blank.id;
    window.__editMatrix = obj.matrix.slice();
    ed.enterVoxelStudio(blank.id);
    await new Promise((resolve) => setTimeout(resolve, 650));
    ed.setRendererMode('webgl2');
    ed.setRenderMode('editor');
    ed.setVoxelOutlineMode('off');
    ed.voxelStudioSetTool('brush');
    ed.voxelStudioSetBlock('minecraft:water');
    ed.voxelStudioSetOptions({ brushMode: 'place', brushShape: 'cube', brushRadius: 0, brushPlacement: 'single' });
  });
  await new Promise((resolve) => setTimeout(resolve, 350));
  const projectEditLocal = async (lx, ly, lz) => page.evaluate(({ lx, ly, lz }) => {
    const ed = window.__scene3d;
    const m = window.__editMatrix;
    const wx = m[0] * lx + m[4] * ly + m[8] * lz + m[12];
    const wy = m[1] * lx + m[5] * ly + m[9] * lz + m[13];
    const wz = m[2] * lx + m[6] * ly + m[10] * lz + m[14];
    const rect = document.getElementById('view').getBoundingClientRect();
    const measured = ed.measure();
    const p = ed.project(wx, wy, wz);
    return {
      x: Math.round(rect.left + p[0] * rect.width / measured.render.width),
      y: Math.round(rect.top + p[1] * rect.height / measured.render.height),
    };
  }, { lx, ly, lz });
  const waterPoint = await projectEditLocal(2.5 - 3, 1 - 2, 2.5 - 3);
  await page.mouse.click(waterPoint.x, waterPoint.y);
  await new Promise((resolve) => setTimeout(resolve, 850));
  await page.evaluate(() => {
    window.__scene3d.voxelStudioSetBlock('minecraft:stone');
  });
  const grassPoint = await projectEditLocal(4.5 - 3, 2 - 2, 0.5 - 3);
  await page.mouse.click(grassPoint.x, grassPoint.y);
  await new Promise((resolve) => setTimeout(resolve, 750));
  const edited = await page.evaluate(async () => {
    const ed = window.__scene3d;
    const snap = await ed.sceneSnapshot();
    const obj = snap.doc.objects.find((entry) => entry.id === window.__editId);
    const v = obj.voxel;
    const at = (x, y, z) => {
      const cell = v.cells.find((entry) => entry.x === x && entry.y === y && entry.z === z);
      return cell ? { p: v.palette[cell.c], f: cell.f || 0 } : null;
    };
    return {
      source: at(2, 1, 2),
      flow: at(3, 1, 2),
      grass: at(4, 1, 0),
      cover: at(4, 2, 0),
      cellCount: v.cells.length,
    };
  });
  check(edited.source?.p === 'minecraft:water' && edited.source?.f === 0
    && edited.flow?.p === 'minecraft:water' && edited.flow?.f === 1
    && edited.grass?.p === 'minecraft:dirt'
    && edited.cover?.p === 'minecraft:stone'
    && edited.cellCount > 39,
  `placing water and stacking stone through the studio pointer path runs flow and grass-to-dirt rules (${JSON.stringify(edited)})`);

  await page.close();
} finally {
  await browser.close();
  await server.close();
}

const report = { ok: failures.length === 0 && errors.length === 0, checks, metrics, failures, errors };
writeFileSync(join(OUT, 'report.json'), JSON.stringify(report, null, 2));
if (errors.length) console.error(errors.join('\n'));
if (failures.length) {
  console.error(`voxel-minecraft-check failed:\n  - ${failures.join('\n  - ')}`);
  process.exit(1);
}
console.log(JSON.stringify(report, null, 2));
