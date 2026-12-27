#!/usr/bin/env node
// Block IDs, built-in Invictus texture pack, user texture-pack import and
// CPU/WebGL2 textured voxel parity checks.

import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { zipSync, strToU8 } from '../app/vendor/fflate.js';
import { encodePNG } from '../engine/src/png.js';
import { decodePNG } from '../engine/src/png-decode.js';
import {
  normalizeVoxelBlockDefinition,
  normalizeVoxelBlockTypes,
  normalizeVoxelPackManifest,
  normalizeVoxelPaletteValue,
  buildVoxelBlockTable,
  voxelBlockTableSignature,
} from '../engine/src/voxel-blocks.js';
import {
  parseVoxelTexturePack,
  voxelPackTextureFiles,
} from '../engine/src/voxel-pack.js';
import { voxelMesh, voxelMeshPacked } from '../engine/src/voxel.js';
import { migrateSceneDocument, normalizeVoxelVolume } from '../engine/src/scene-schema.js';
import { startWorkspaceServer, launchWebGLBrowser } from './gpu-harness.mjs';

const OUT = 'out/voxel-blocks-check';
mkdirSync(OUT, { recursive: true });
const failures = [];
const errors = [];
const metrics = {};
let checks = 0;
const check = (condition, message) => {
  checks += 1;
  if (!condition) failures.push(message);
};
const near = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps;

// --- Pure parser / block-table / schema checks ------------------------------

const wrapperText = (text) => strToU8(text);
const javaEntries = new Map([
  ['CustomPack/pack.mcmeta', wrapperText('{"pack":{"pack_format":6}}')],
  ['CustomPack/assets/minecraft/blockstates/test_block.json', wrapperText('{"variants":{"":{"model":"block/test_block"}}}')],
  ['CustomPack/assets/minecraft/models/block/test_block.json', wrapperText('{"textures":{"top":"block/test_top","side":"block/test_side","bottom":"block/test_bottom"}}')],
  ['CustomPack/assets/minecraft/textures/block/test_top.png', new Uint8Array([1, 2, 3])],
  ['CustomPack/assets/minecraft/textures/block/test_side.png', new Uint8Array([4, 5, 6])],
  ['CustomPack/assets/minecraft/textures/block/test_bottom.png', new Uint8Array([7, 8, 9])],
  ['CustomPack/assets/minecraft/textures/block/loose_texture.png', new Uint8Array([10, 11, 12])],
  ['CustomPack/assets/minecraft/lang/en_us.json', wrapperText('{"block.minecraft.test_block":"Test Block"}')],
]);
const javaPack = parseVoxelTexturePack(javaEntries, { id: 'custom' });
const testBlock = javaPack.blocks.find((block) => block.id === 'minecraft:test_block');
check(Boolean(testBlock), 'Java pack parser finds a blockstate/model block');
check(testBlock?.name === 'Test Block' && testBlock.textures.top.endsWith('test_top.png')
  && testBlock.textures.front.endsWith('test_side.png') && testBlock.textures.bottom.endsWith('test_bottom.png'),
'Java pack parser resolves top/side/bottom model textures and lang names');
check(javaPack.blocks.some((block) => block.id === 'minecraft:loose_texture'),
  'Java pack parser exposes texture-only blocks for every block PNG');
check(voxelPackTextureFiles(javaPack).length === 4, 'pack manifest reports every referenced texture file');
check(javaPack.blocks.find((block) => block.id === 'minecraft:test_block')?.tints === undefined,
  'non-tintable blocks get no biome tint');

const bedrockEntries = new Map([
  ['textures/terrain_texture.json', wrapperText(JSON.stringify({
    texture_data: {
      bedrock_block: { textures: ['textures/blocks/bedrock_block', 'textures/blocks/bedrock_block'] },
    },
  }))],
  ['textures/blocks/bedrock_block.png', new Uint8Array([1])],
  ['textures/blocks/extra_block.png', new Uint8Array([2])],
]);
const bedrockPack = parseVoxelTexturePack(bedrockEntries, { id: 'bedrock' });
check(bedrockPack.kind === 'bedrock' && bedrockPack.blocks.some((b) => b.id === 'minecraft:bedrock_block')
  && bedrockPack.blocks.some((b) => b.id === 'minecraft:extra_block'),
'Bedrock pack parser resolves terrain_texture entries and loose block PNGs');

const grassPack = parseVoxelTexturePack(new Map([
  ['assets/minecraft/blockstates/grass_block.json', wrapperText('{"variants":{"":{"model":"block/grass_block"}}}')],
  ['assets/minecraft/models/block/grass_block.json', wrapperText('{"textures":{"top":"block/grass_top","side":"block/grass_side","bottom":"block/dirt"}}')],
  ['assets/minecraft/textures/block/grass_top.png', new Uint8Array([1])],
  ['assets/minecraft/textures/block/grass_side.png', new Uint8Array([2])],
  ['assets/minecraft/textures/block/dirt.png', new Uint8Array([3])],
]), { id: 'grass' });
const grassBlock = grassPack.blocks.find((block) => block.id === 'minecraft:grass_block');
check(grassBlock?.tints?.top === '#79c05a', 'grass block carries a top biome tint');

check(normalizeVoxelPaletteValue('minecraft:oak_planks') === 'minecraft:oak_planks'
  && normalizeVoxelPaletteValue('#ABC') === '#aabbcc'
  && normalizeVoxelPaletteValue('') === '#ffffff',
'palette values preserve block IDs and normalise arbitrary colours');
check(normalizeVoxelBlockTypes({
  'minecraft:oak_planks': { name: 'Oak Planks', color: '#b18f5e', textures: { all: 'a.png' }, tints: { all: '#77ab2f' } },
  '#ffffff': { name: 'bad', textures: { all: 'x.png' } },
}) ['minecraft:oak_planks']?.tints?.all === '#77ab2f',
'block type normalisation keeps per-face texture and tint metadata');
const badPack = normalizeVoxelPackManifest({ id: 'p', blocks: [{ id: 'minecraft:a', textures: { all: 'a.png' } }] });
check(badPack.blocks.length === 1 && badPack.id === 'p', 'pack manifest normalisation keeps blocks');

// Tint only applies when the decoded texture is near-grayscale.
const volume = {
  dimensions: [1, 1, 1],
  palette: ['minecraft:oak_planks', '#ff8800', 'minecraft:grass_block'],
  cells: [{ x: 0, y: 0, z: 0, c: 0 }],
  cellSize: 1,
};
const textureSet = {
  version: 4,
  byKey: new Map([
    ['planks.png', { index: 0, avg: '#b18f5e', chroma: 0.4 }],
    ['grass_top.png', { index: 1, avg: '#808080', chroma: 0.02 }],
    ['grass_side.png', { index: 2, avg: '#6b5030', chroma: 0.3 }],
    ['dirt.png', { index: 3, avg: '#5a4030', chroma: 0.25 }],
  ]),
};
const blockTypes = {
  'minecraft:oak_planks': { name: 'Oak Planks', color: '#b18f5e', textures: { all: 'planks.png' }, tints: { all: '#77ab2f' } },
  'minecraft:grass_block': {
    name: 'Grass Block', color: '#9d9ea1',
    textures: { top: 'grass_top.png', front: 'grass_side.png', back: 'grass_side.png', left: 'grass_side.png', right: 'grass_side.png', bottom: 'dirt.png' },
    tints: { top: '#79c05a' },
  },
};
const table = buildVoxelBlockTable(volume, blockTypes, textureSet);
check(table[0].tiles.top === 0 && table[0].tinted === false,
  'coloured texture layers are never multiplied by a biome tint');
check(table[1].tiles.top === -1 && table[1].colorHex === '#ff8800',
  'textureless colour palette entries stay flat-coloured');
check(table[2].tiles.top === 1 && table[2].tiles.bottom === 3 && table[2].tinted === true
  && near(table[2].tints.top[0], 0x79 / 255, 0.002) && table[2].tints.bottom === null,
'grass block resolves distinct per-face tiles and tints only its grayscale top');

const tintVolume = {
  dimensions: [1, 1, 1],
  palette: ['minecraft:grass_block'],
  cells: [{ x: 0, y: 0, z: 0, c: 0 }],
  cellSize: 1,
};
const tintTable = buildVoxelBlockTable(tintVolume, blockTypes, textureSet);
const tintMesh = voxelMesh(tintVolume, { blockTable: tintTable });
let topSeen = false;
let bottomSeen = false;
for (let v = 0; v < tintMesh.vertexCount; v++) {
  if (tintMesh.edgeMasks[v] === 0) continue;
  const ny = tintMesh.positions[v * 3 + 1];
  if (ny > 0.4) {
    topSeen = true;
    if (tintMesh.tileIndices[v] !== 1 || (tintMesh.flags[v] & 4) === 0) topSeen = false;
  }
  if (ny < -0.4) {
    bottomSeen = true;
    if (tintMesh.tileIndices[v] !== 3 || (tintMesh.flags[v] & 4) !== 0) bottomSeen = false;
  }
}
check(topSeen && bottomSeen, 'textured mesh assigns per-face tiles and tint flags');
const tintPacked = voxelMeshPacked(tintVolume, { blockTable: tintTable });
check(tintPacked.data.length === tintMesh.vertexCount * 16 && tintPacked.data[14] >= 0,
  'packed textured mesh uses the 16-float layout with tile indices');

// UV orientation: every side face's texture V must follow world Y (upright),
// and the top face's V must decrease toward +Z (north-up Minecraft convention).
const orientVolume = {
  dimensions: [2, 2, 2],
  palette: ['minecraft:oak_planks'],
  cells: [{ x: 0, y: 0, z: 0, c: 0 }],
  cellSize: 1,
};
const orientTable = buildVoxelBlockTable(orientVolume, {
  'minecraft:oak_planks': { name: 'Oak', color: '#b18f5e', textures: { all: 'planks.png' } },
}, textureSet);
const orientMesh = voxelMesh(orientVolume, { blockTable: orientTable });
let sideUpright = true;
let topNorthUp = true;
for (let faceStart = 0; faceStart < orientMesh.vertexCount; faceStart += 6) {
  const ny = orientMesh.normals[faceStart * 3 + 1];
  const vertices = [];
  for (let k = 0; k < 6; k++) {
    const index = faceStart + k;
    vertices.push({
      x: orientMesh.positions[index * 3],
      y: orientMesh.positions[index * 3 + 1],
      z: orientMesh.positions[index * 3 + 2],
      u: orientMesh.uvs[index * 2],
      v: orientMesh.uvs[index * 2 + 1],
    });
  }
  if (Math.abs(ny) < 0.5) {
    const bottom = vertices.reduce((a, b) => (b.y < a.y ? b : a));
    const top = vertices.reduce((a, b) => (b.y > a.y ? b : a));
    if (!near(top.v - bottom.v, top.y - bottom.y, 1e-5) || !(top.v > bottom.v)) sideUpright = false;
  } else if (ny > 0.5) {
    const north = vertices.reduce((a, b) => (b.z < a.z ? b : a));
    const south = vertices.reduce((a, b) => (b.z > a.z ? b : a));
    if (!near(north.v - south.v, south.z - north.z, 1e-5) || !(north.v > south.v)) topNorthUp = false;
  }
}
check(sideUpright && topNorthUp, 'side textures stay upright and top textures point north on every face');

const blockSchema = migrateSceneDocument({
  format: 'setpiece.scene', version: 1, name: 'Blocks',
  objects: [{
    id: 'v', name: 'Blocks', kind: 'voxel', matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
    voxel: {
      dimensions: [1, 1, 1], palette: ['minecraft:oak_planks'], cellSize: 1,
      cells: [{ x: 0, y: 0, z: 0, c: 0 }],
    },
  }],
  voxel: {
    blockTypes: { 'minecraft:oak_planks': blockTypes['minecraft:oak_planks'] },
    packs: { pack1: { id: 'pack1', name: 'Custom', folder: 'voxel-packs/pack1', blocks: [] } },
  },
});
check(blockSchema.objects[0].voxel.palette[0] === 'minecraft:oak_planks'
  && blockSchema.voxel.blockTypes['minecraft:oak_planks']?.textures?.all === 'planks.png'
  && blockSchema.voxel.packs.pack1?.folder === 'voxel-packs/pack1',
'legacy and new scenes round-trip block IDs, block types and packs');
check(normalizeVoxelVolume({ dimensions: [1, 1, 1], palette: ['minecraft:stone'], cells: [{ x: 0, y: 0, z: 0, c: 0 }] }).palette[0] === 'minecraft:stone',
  'normalizeVoxelVolume preserves Minecraft block IDs');

// Bundled Invictus manifest + license.
const invictusDir = 'app/voxel-blocks/invictus';
const invictus = JSON.parse(readFileSync(join(invictusDir, 'manifest.json'), 'utf8'));
check(invictus.blocks.length > 1000 && invictus.license === 'CC BY-NC-SA 4.0',
  `bundled Invictus pack lists its blocks and license (${invictus.blocks.length})`);
check(['minecraft:stone', 'minecraft:oak_planks', 'minecraft:grass_block', 'minecraft:stone_bricks']
  .every((id) => invictus.blocks.some((block) => block.id === id)),
'bundled pack includes common Minecraft block IDs');
const invictusFiles = voxelPackTextureFiles(invictus);
check(invictusFiles.length > 500 && invictusFiles.every((file) => existsSync(join(invictusDir, file))),
  `bundled pack textures exist on disk (${invictusFiles.length})`);
const licenseText = readFileSync(join(invictusDir, 'LICENSE_CC_BY_NC_SA.md'), 'utf8');
check(/Attribution-NonCommercial-ShareAlike/i.test(licenseText) && existsSync(join(invictusDir, 'LICENSE')),
  'bundled Invictus pack carries license and attribution files');
check(statSync(join(invictusDir, 'manifest.json')).size > 10000, 'bundled manifest is populated');

// --- Browser checks ----------------------------------------------------------

function makePng(width, height, paint) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const colour = paint(x, y);
      const offset = (y * width + x) * 4;
      data[offset] = colour[0];
      data[offset + 1] = colour[1];
      data[offset + 2] = colour[2];
      data[offset + 3] = colour[3] ?? 255;
    }
  }
  return encodePNG(data, width, height);
}
const packZip = zipSync({
  'CustomPack/pack.mcmeta': strToU8('{"pack":{"pack_format":6}}'),
  'CustomPack/assets/minecraft/blockstates/custom_check.json': strToU8('{"variants":{"":{"model":"block/custom_check"}}}'),
  'CustomPack/assets/minecraft/models/block/custom_check.json': strToU8(JSON.stringify({
    textures: { top: 'block/check_top', side: 'block/check_side', bottom: 'block/check_bottom' },
  })),
  'CustomPack/assets/minecraft/lang/en_us.json': strToU8('{"block.minecraft.custom_check":"Custom Check"}'),
  'CustomPack/assets/minecraft/textures/block/check_top.png': makePng(16, 16, (x, y) => (
    ((x >> 2) + (y >> 2)) % 2 ? [230, 45, 45, 255] : [245, 240, 230, 255]
  )),
  'CustomPack/assets/minecraft/textures/block/check_side.png': makePng(16, 16, (x, y) => (
    (x >> 2) % 2 ? [45, 85, 225, 255] : [245, 215, 50, 255]
  )),
  'CustomPack/assets/minecraft/textures/block/check_bottom.png': makePng(16, 16, (x, y) => (
    (x + y) % 2 ? [35, 170, 90, 255] : [18, 90, 55, 255]
  )),
});
const packZipPath = join(OUT, 'custom-pack.zip');
writeFileSync(packZipPath, packZip);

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
  await page.goto(`${server.url}/app/scene.html`, { waitUntil: 'load', timeout: 30_000 });
  await page.waitForFunction('window.__scene3d', { timeout: 30_000 });
  await page.evaluate(async () => {
    const ed = window.__scene3d;
    ed.newProject();
    await new Promise((resolve) => setTimeout(resolve, 350));
    ed.setRendererMode('webgl2');
    ed.setRenderMode('editor');
    const data = new Uint8ClampedArray(4 * 4 * 4);
    for (let i = 0; i < 16; i++) {
      data[i * 4] = 200; data[i * 4 + 1] = 80; data[i * 4 + 2] = 60; data[i * 4 + 3] = 255;
    }
    const cube = await ed.addVoxel({ width: 4, height: 4, data }, { depth: 4, name: 'Block cube' });
    ed.enterVoxelStudio(cube.id);
    await new Promise((resolve) => setTimeout(resolve, 500));
    for (let i = 0; i < 100 && ed.voxelBlockLibrary().length < 1000; i++) await new Promise((resolve) => setTimeout(resolve, 100));
    window.__blockCubeId = cube.id;
  });
  const libraryInitial = await page.evaluate(() => {
    const library = document.getElementById('voxel-block-library');
    const buttons = [...library.querySelectorAll('.voxel-block-swatch')];
    const first = buttons[0]?.getBoundingClientRect();
    const secondRow = buttons[5]?.getBoundingClientRect();
    const last = buttons[buttons.length - 1]?.getBoundingClientRect();
    const rect = library.getBoundingClientRect();
    return {
      count: window.__scene3d.voxelBlockLibrary().length,
      packs: window.__scene3d.voxelTextureState().builtinPacks,
      license: document.getElementById('voxel-pack-license').textContent,
      filterOptions: [...document.querySelectorAll('#voxel-block-pack-filter option')].map((o) => o.textContent),
      swatches: buttons.length,
      scrollHeight: library.scrollHeight,
      clientHeight: library.clientHeight,
      libraryHeight: rect.height,
      firstTop: first?.top,
      firstBottom: first?.bottom,
      secondRowTop: secondRow?.top,
      lastBottom: last?.bottom,
      countText: document.getElementById('voxel-library-count').textContent,
    };
  });
  check(libraryInitial.count > 1000 && libraryInitial.packs.includes('invictus')
    && libraryInitial.license.includes('CC BY-NC-SA 4.0') && libraryInitial.swatches === libraryInitial.count
    && libraryInitial.scrollHeight > libraryInitial.clientHeight * 2
    && libraryInitial.secondRowTop >= libraryInitial.firstBottom + 2
    && libraryInitial.libraryHeight >= 280
    && libraryInitial.countText === `${libraryInitial.count} blocks`,
  `Voxel Studio library lists every Invictus block with no overlapping rows and a real scroll range (${JSON.stringify(libraryInitial)})`);
  const libraryScrolled = await page.evaluate(() => {
    const library = document.getElementById('voxel-block-library');
    library.scrollTop = library.scrollHeight;
    const last = library.querySelector('.voxel-block-swatch:last-child');
    const rect = library.getBoundingClientRect();
    const lastRect = last.getBoundingClientRect();
    return { scrollTop: library.scrollTop, lastVisible: lastRect.bottom <= rect.bottom + 2 && lastRect.top >= rect.top - 2 };
  });
  check(libraryScrolled.scrollTop > 1000 && libraryScrolled.lastVisible,
    `block library scrolls through to the last block (${JSON.stringify(libraryScrolled)})`);
  await page.evaluate(() => { document.getElementById('voxel-block-library').scrollTop = 0; });
  await page.screenshot({ path: join(OUT, 'library-full.png') });

  await page.type('#voxel-block-search', 'grass_block');
  await new Promise((resolve) => setTimeout(resolve, 250));
  const searchState = await page.evaluate(() => ({
    swatches: document.querySelectorAll('#voxel-block-library .voxel-block-swatch').length,
    hasGrass: Boolean(document.querySelector('#voxel-block-library [data-block-id="minecraft:grass_block"]')),
  }));
  check(searchState.hasGrass && searchState.swatches < 60,
    `library search narrows to matching block IDs (${JSON.stringify(searchState)})`);
  await page.click('#voxel-block-library [data-block-id="minecraft:grass_block"]');
  await page.waitForFunction(() => {
    const state = window.__scene3d.voxelTextureState();
    return !state.loading && state.layers >= 3;
  }, { timeout: 20_000 });
  const grassState = await page.evaluate(() => ({
    studio: window.__scene3d.voxelStudioState(),
    textures: window.__scene3d.voxelTextureState(),
    librarySelected: document.querySelector('#voxel-block-library .voxel-block-swatch.selected')?.dataset.blockId || null,
    paletteHasGrass: document.querySelector('#voxel-palette')?.innerHTML.includes('<img') || false,
  }));
  check(grassState.studio.block === 'minecraft:grass_block' && grassState.studio.palette.includes('minecraft:grass_block')
    && grassState.textures.layers === 3 && grassState.librarySelected === 'minecraft:grass_block' && grassState.paletteHasGrass,
  `selecting a library block adds a textured palette entry (${JSON.stringify({ block: grassState.studio.block, palette: grassState.studio.palette, textures: grassState.textures })} )`);

  await page.evaluate(() => {
    const ed = window.__scene3d;
    ed.voxelStudioSetTool('select');
    ed.voxelStudioAction('selectAll');
    ed.voxelStudioSetOptions({ fillMode: 'solid' });
    ed.voxelStudioAction('fill');
  });
  await new Promise((resolve) => setTimeout(resolve, 700));
  await page.screenshot({ path: join(OUT, 'library.png') });
  const clip = { x: 330, y: 80, width: 640, height: 650 };
  const capture = async (name) => {
    await page.screenshot({ path: join(OUT, name), clip, timeout: 20_000 });
    return decodePNG(readFileSync(join(OUT, name)));
  };
  const grassGl = await capture('grass-gl2.png');
  await page.evaluate(async () => { window.__scene3d.setRendererMode('cpu'); await new Promise((r) => setTimeout(r, 700)); });
  const grassCpu = await capture('grass-cpu.png');
  const compare = (a, b) => {
    const length = Math.min(a.data.length, b.data.length);
    let sum = 0;
    let over = 0;
    let pixels = 0;
    let green = 0;
    let brown = 0;
    for (let i = 0; i < length; i += 4) {
      const dr = Math.abs(a.data[i] - b.data[i]);
      const dg = Math.abs(a.data[i + 1] - b.data[i + 1]);
      const db = Math.abs(a.data[i + 2] - b.data[i + 2]);
      sum += dr + dg + db;
      if (Math.max(dr, dg, db) > 48) over += 1;
      pixels += 1;
      if (a.data[i + 1] > a.data[i] + 35 && a.data[i + 1] > a.data[i + 2] + 35) green += 1;
      if (a.data[i] > a.data[i + 2] + 20 && a.data[i] > 60 && a.data[i] < 200) brown += 1;
    }
    return { mae: sum / (pixels * 3), pctOver: (over / pixels) * 100, green, brown, pixels };
  };
  const grassCmp = compare(grassGl, grassCpu);
  metrics.grassParity = grassCmp;
  check(grassCmp.mae < 8 && grassCmp.pctOver < 3,
    `CPU and WebGL2 agree on the textured grass cube (${JSON.stringify(grassCmp)})`);
  check(grassCmp.green > 500 && grassCmp.brown > 500,
    `grass top is biome-tinted green and sides stay textured brown (${JSON.stringify(grassCmp)})`);

  // Upload a custom Java pack through the real file input.
  const fileInput = await page.$('#voxel-pack-file');
  await fileInput.uploadFile(packZipPath);
  await page.waitForFunction(() => window.__scene3d.voxelTextureState().packs.length >= 1
    && window.__scene3d.voxelBlockLibrary().some((entry) => entry.id === 'minecraft:custom_check'), { timeout: 20_000 });
  const imported = await page.evaluate(() => ({
    packs: window.__scene3d.voxelTextureState().packs,
    library: window.__scene3d.voxelBlockLibrary().filter((entry) => entry.id === 'minecraft:custom_check'),
    filter: [...document.querySelectorAll('#voxel-block-pack-filter option')].map((o) => ({ value: o.value, label: o.textContent })),
  }));
  check(imported.packs.includes('pack1') && imported.library.length === 1
    && imported.library[0].name === 'Custom Check'
    && imported.library[0].textures.top.includes('voxel-packs/pack1/')
    && imported.filter.length >= 3,
  `custom pack import registers its blocks in the library and pack filter (${JSON.stringify(imported)})`);

  await page.$eval('#voxel-block-search', (el) => { el.value = ''; el.dispatchEvent(new Event('input', { bubbles: true })); });
  await page.type('#voxel-block-search', 'custom_check');
  await new Promise((resolve) => setTimeout(resolve, 250));
  await page.click('#voxel-block-library [data-block-id="minecraft:custom_check"]');
  await page.waitForFunction(() => {
    const state = window.__scene3d.voxelTextureState();
    return !state.loading && state.refs.some((ref) => ref.includes('voxel-packs/pack1/'));
  }, { timeout: 20_000 });
  await page.evaluate(async () => {
    window.__scene3d.setRendererMode('webgl2');
    await new Promise((resolve) => setTimeout(resolve, 400));
    const ed = window.__scene3d;
    ed.voxelStudioSetTool('select');
    ed.voxelStudioAction('selectAll');
    ed.voxelStudioSetOptions({ fillMode: 'solid' });
    ed.voxelStudioAction('fill');
    await new Promise((resolve) => setTimeout(resolve, 500));
  });
  const customGl = await capture('custom-gl2.png');
  await page.evaluate(async () => { window.__scene3d.setRendererMode('cpu'); await new Promise((r) => setTimeout(r, 700)); });
  const customCpu = await capture('custom-cpu.png');
  const customCmp = compare(customGl, customCpu);
  metrics.customParity = customCmp;
  let customRed = 0;
  let customBlue = 0;
  for (let i = 0; i < customGl.data.length; i += 4) {
    if (customGl.data[i] > customGl.data[i + 1] + 60 && customGl.data[i] > customGl.data[i + 2] + 60) customRed += 1;
    if (customGl.data[i + 2] > customGl.data[i] + 60 && customGl.data[i + 2] > customGl.data[i + 1] + 40) customBlue += 1;
  }
  check(customCmp.mae < 10 && customCmp.pctOver < 4,
    `CPU and WebGL2 agree on the uploaded custom pack cube (${JSON.stringify(customCmp)})`);
  check(customRed > 400 && customBlue > 400,
    `custom pack maps its top checker and blue side textures onto separate faces (${JSON.stringify({ customRed, customBlue })})`);

  const snapshot = await page.evaluate(async () => {
    const snap = await window.__scene3d.sceneSnapshot();
    const doc = snap.doc;
    const packId = Object.keys(doc.voxel.packs)[0];
    const object = doc.objects.find((entry) => entry.id === window.__blockCubeId);
    return {
      snap,
      packId,
      objectPalette: object?.voxel?.palette || [],
      blockType: doc.voxel.blockTypes['minecraft:custom_check'] || null,
      pack: doc.voxel.packs[packId] || null,
      filePaths: snap.files.map((file) => file.src),
    };
  });
  check(snapshot.packId === 'pack1' && snapshot.pack?.folder === 'voxel-packs/pack1'
    && snapshot.objectPalette.includes('minecraft:custom_check')
    && snapshot.blockType?.textures?.top?.includes('voxel-packs/pack1/')
    && snapshot.filePaths.filter((path) => path.startsWith('voxel-packs/pack1/')).length >= 3,
  `project snapshot stores pack metadata, block definition and texture files (${JSON.stringify({ packId: snapshot.packId, palette: snapshot.objectPalette, blockType: snapshot.blockType, files: snapshot.filePaths.filter((p) => p.startsWith('voxel-packs/')) })} )`);

  // Reload snapshot in a clean scene; pack metadata, blocks and textures return.
  await page.evaluate(async (snap) => {
    const ed = window.__scene3d;
    ed.newProject();
    await new Promise((resolve) => setTimeout(resolve, 350));
    await ed.loadSceneSnapshot(snap);
    await new Promise((resolve) => setTimeout(resolve, 500));
    for (let i = 0; i < 100; i++) {
      const state = ed.voxelTextureState();
      if (!state.loading && state.refs.some((ref) => ref.includes('voxel-packs/pack1/'))) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }, snapshot.snap);
  const reloaded = await page.evaluate(async () => {
    const ed = window.__scene3d;
    ed.setRendererMode('webgl2');
    await new Promise((resolve) => setTimeout(resolve, 550));
    const snap = await ed.sceneSnapshot();
    const cube = snap.doc.objects.find((entry) => entry.id === window.__blockCubeId);
    return {
      hasCube: Boolean(cube),
      palette: cube?.voxel?.palette || null,
      libraryHasBlock: ed.voxelBlockLibrary().some((entry) => entry.id === 'minecraft:custom_check'),
      textures: ed.voxelTextureState(),
      render: ed.measure().render,
    };
  });
  check(reloaded.hasCube && reloaded.palette?.includes('minecraft:custom_check')
    && reloaded.libraryHasBlock && reloaded.textures.layers >= 3
    && reloaded.textures.refs.some((ref) => ref.includes('voxel-packs/pack1/'))
    && reloaded.render.retained === true,
  `reloading the project restores uploaded pack blocks and rendered textures (${JSON.stringify(reloaded)})`);

  await page.close();
} finally {
  await browser.close();
  await server.close();
}

const report = {
  ok: failures.length === 0 && errors.length === 0,
  checks,
  metrics,
  failures,
  errors,
};
writeFileSync(join(OUT, 'report.json'), JSON.stringify(report, null, 2));
if (errors.length) console.error(errors.join('\n'));
if (failures.length) {
  console.error(`voxel-blocks-check failed:\n  - ${failures.join('\n  - ')}`);
  process.exit(1);
}
console.log(JSON.stringify(report, null, 2));
