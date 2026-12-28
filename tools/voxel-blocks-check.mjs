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
import {
  voxelMesh,
  voxelMeshPacked,
  voxelMeshGroups,
  voxelRequiresGroups,
  voxelChunkEligible,
  voxelChunkMeshPacked,
  packVoxelGroupAttributes,
} from '../engine/src/voxel.js';
import {
  compileBlockModel,
  blockSummaryFromLayers,
} from '../engine/src/voxel-models.js';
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
check(grassBlock && grassBlock.tints === undefined,
  'pack manifests no longer generate automatic biome tint maps');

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
check(table[2].tiles.top === 1 && table[2].tiles.bottom === 3 && table[2].tinted === false
  && table[2].tints.top === null && table[2].tints.bottom === null,
'legacy face textures resolve distinct tiles without applying automatic biome tints');
// Model faces: a muted multi-colour pack texture (Ashen's grass side is
// green/brown at ~0.1 chroma) must not inherit the grass tint just because a
// different face of the same model has tintindex. Only untinted near-gray
// faces may take the render-layer fallback.
const modelQuadStub = (face, normal, textureRef, tint = null) => ({
  face, normal, textureRef, tint,
  positions: [[0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0]],
  uvs: [[0, 0], [1, 0], [0, 1], [1, 1]],
});
const mutedModel = {
  fullCube: false, fullCubeGeometry: true, cubeFaces: null, bounds: [0, 0, 0, 1, 1, 1],
  quads: [
    modelQuadStub('top', [0, 1, 0], 'muted/top.png', [0.47, 0.75, 0.35]),
    modelQuadStub('right', [1, 0, 0], 'muted/side.png'),
    modelQuadStub('bottom', [0, -1, 0], 'muted/dirt.png'),
    modelQuadStub('front', [0, 0, 1], 'muted/overlay_gray.png'),
  ],
};
const mutedTextureSet = {
  version: 5,
  byKey: new Map([
    ['muted/top.png', { index: 0, avg: '#808080', chroma: 0.0 }],
    ['muted/side.png', { index: 1, avg: '#6b5a40', chroma: 0.1 }],
    ['muted/dirt.png', { index: 2, avg: '#6b5a40', chroma: 0.1 }],
    ['muted/overlay_gray.png', { index: 3, avg: '#808080', chroma: 0.0 }],
  ]),
};
const mutedTable = buildVoxelBlockTable(
  { dimensions: [1, 1, 1], palette: ['minecraft:grass_block'], cells: [{ x: 0, y: 0, z: 0, c: 0 }], cellSize: 1 },
  { 'minecraft:grass_block': { name: 'Muted Grass', textures: {}, model: mutedModel } },
  mutedTextureSet,
);
const mutedQuads = Object.fromEntries((mutedTable[0]?.quads || []).map((quad) => [quad.face, quad]));
check(mutedQuads.right?.tint == null && mutedQuads.bottom?.tint == null
  && mutedQuads.top?.tint != null
  && mutedQuads.front?.tint == null,
`model tintindex faces stay authoritative while untinted and muted faces get no automatic biome tint (${JSON.stringify({ top: mutedQuads.top?.tint, right: mutedQuads.right?.tint, bottom: mutedQuads.bottom?.tint, grayOverlay: mutedQuads.front?.tint })})`);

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
    if (tintMesh.tileIndices[v] !== 1 || (tintMesh.flags[v] & 4) !== 0) topSeen = false;
  }
  if (ny < -0.4) {
    bottomSeen = true;
    if (tintMesh.tileIndices[v] !== 3 || (tintMesh.flags[v] & 4) !== 0) bottomSeen = false;
  }
}
check(topSeen && bottomSeen, 'textured mesh assigns per-face tiles without automatic tint flags');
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

// --- Java blockstate/model compiler checks ---------------------------------
const baseData = JSON.parse(readFileSync('app/voxel-blocks/base/vanilla.json', 'utf8'));
const invData = JSON.parse(readFileSync('app/voxel-blocks/invictus/data.json', 'utf8'));
const baseTex = Object.fromEntries(Object.entries(baseData.textures || {}).map(([key, rel]) => [key, `builtin:base/${rel}`]));
const invTex = Object.fromEntries(Object.entries(invData.textures || {}).map(([key, rel]) => [key, `builtin:invictus/${rel}`]));
const modelLayers = [
  { id: 'base', packId: 'invictus', builtin: true, states: baseData.states, models: baseData.models, textures: baseTex },
  { id: 'invictus', packId: 'invictus', builtin: true, states: invData.states, models: invData.models, textures: invTex },
];
check(Object.keys(baseData.states).length > 1000 && Object.keys(baseData.models).length > 2000
  && Object.keys(baseData.textures || {}).length > 1000,
`vanilla base model layer carries 1.21.x states/models/fallback textures (${Object.keys(baseData.states).length}/${Object.keys(baseData.models).length}/${Object.keys(baseData.textures || {}).length})`);
check(Object.keys(invData.states).length > 300 && Object.keys(invData.models).length > 1200,
  `Invictus data layer carries blockstates and models (${Object.keys(invData.states).length}/${Object.keys(invData.models).length})`);
const sampleStone = compileBlockModel(modelLayers, 'minecraft:stone');
const sampleStairs = compileBlockModel(modelLayers, 'minecraft:oak_stairs');
const sampleRail = compileBlockModel(modelLayers, 'minecraft:rail');
const sampleBed = compileBlockModel(modelLayers, 'minecraft:red_bed');
const sampleBell = compileBlockModel(modelLayers, 'minecraft:bell');
const sampleFence = compileBlockModel(modelLayers, 'minecraft:oak_fence');
const sampleGlass = compileBlockModel(modelLayers, 'minecraft:glass');
const sampleWater = compileBlockModel(modelLayers, 'minecraft:water');
check(sampleStone?.fullCube === true && sampleStone.cubeFaces.top.textureRef.includes('builtin:invictus/'),
  'simple cube blocks compile through the fast cube path with a resolved texture');
check(sampleStairs && sampleStairs.fullCube === false && sampleStairs.quads.length >= 8
  && near(sampleStairs.bounds[4], 1, 0.05),
'stairs compile from blockstate/model elements with a full-height non-cube silhouette');
check(sampleRail && sampleRail.fullCube === false && sampleRail.quads.length >= 4
  && sampleRail.bounds[4] < 0.2,
`rails compile as a thin non-cube model (${sampleRail?.quads?.length} quads, height ${sampleRail?.bounds?.[4]})`);
const sampleBlueBed = compileBlockModel(modelLayers, 'minecraft:blue_bed');
const sampleDoor = compileBlockModel(modelLayers, 'minecraft:oak_door');
const sampleIronDoor = compileBlockModel(modelLayers, 'minecraft:iron_door');
check(sampleBed && sampleBed.fullCube === false && sampleBed.quads.length >= 36 && sampleBed.quads.length <= 72
  && sampleBed.quads.every((quad) => quad.textureRef.includes('entity/bed/red'))
  && sampleBlueBed?.quads?.every((quad) => quad.textureRef.includes('entity/bed/blue'))
  && Math.abs((sampleBed.bounds[5] - sampleBed.bounds[2]) - 2) < 0.02
  && Math.abs((sampleBed.bounds[3] - sampleBed.bounds[0]) - 1) < 0.02,
'beds keep the full two-block entity model length (foot one cell, head one cell) and their colour atlas');
check(sampleDoor && sampleDoor.fullCube === false && sampleDoor.quads.length >= 10
  && Math.abs((sampleDoor.bounds[4] - sampleDoor.bounds[1]) - 2) < 0.02
  && sampleDoor.bounds[5] - sampleDoor.bounds[2] < 0.25
  && sampleDoor.quads.some((quad) => quad.textureRef.includes('oak_door_bottom'))
  && sampleDoor.quads.some((quad) => quad.textureRef.includes('oak_door_top'))
  && sampleIronDoor?.quads?.length >= 10
  && Math.abs((sampleIronDoor.bounds[4] - sampleIronDoor.bounds[1]) - 2) < 0.02,
'doors synthesize both stacked halves into a two-block-tall door instead of one missing half');
check(sampleBell && sampleBell.fullCube === false && sampleBell.quads.length >= 30
  && sampleBell.bounds[3] - sampleBell.bounds[0] < 1.01
  && sampleBell.quads.some((quad) => quad.textureRef.includes('bell_side'))
  && sampleBell.quads.some((quad) => quad.textureRef.includes('bell_top')),
'bells compile the frame plus the synthetic bell body (frame-only models are not a bell)');
check(sampleFence && sampleFence.fullCube === false && sampleFence.quads.length >= 6
  && sampleFence.bounds[0] > 0.3 && sampleFence.bounds[3] < 0.7
  && sampleFence.bounds[2] > 0.3 && sampleFence.bounds[5] < 0.7,
`multipart fences default to the isolated post, not four connected arms (${JSON.stringify(sampleFence?.bounds)})`);
const sampleChest = compileBlockModel(modelLayers, 'minecraft:chest');
const sampleTrappedChest = compileBlockModel(modelLayers, 'minecraft:trapped_chest');
const sampleEnderChest = compileBlockModel(modelLayers, 'minecraft:ender_chest');
const sampleAnvil = compileBlockModel(modelLayers, 'minecraft:anvil');
const sampleChippedAnvil = compileBlockModel(modelLayers, 'minecraft:chipped_anvil');
const sampleDamagedAnvil = compileBlockModel(modelLayers, 'minecraft:damaged_anvil');
const sampleSign = compileBlockModel(modelLayers, 'minecraft:oak_sign');
const sampleWallSign = compileBlockModel(modelLayers, 'minecraft:oak_wall_sign');
const sampleHangingSign = compileBlockModel(modelLayers, 'minecraft:oak_hanging_sign');
const sampleBanner = compileBlockModel(modelLayers, 'minecraft:white_banner');
const sampleConduit = compileBlockModel(modelLayers, 'minecraft:conduit');
const sampleSkull = compileBlockModel(modelLayers, 'minecraft:skeleton_skull');
const samplePlayerHead = compileBlockModel(modelLayers, 'minecraft:player_head');
const sampleZombieHead = compileBlockModel(modelLayers, 'minecraft:zombie_head');
const samplePot = compileBlockModel(modelLayers, 'minecraft:decorated_pot');
const sampleCampfire = compileBlockModel(modelLayers, 'minecraft:campfire');
const sampleSoulCampfire = compileBlockModel(modelLayers, 'minecraft:soul_campfire');
check(sampleChest && sampleChest.fullCube === false && sampleChest.quads.length === 15
  && sampleChest.quads.every((quad) => quad.textureRef.includes('entity/chest/normal'))
  && sampleChest.bounds[5] < 1 && sampleChest.bounds[4] > 0.8,
'chests compile the synthetic body/lid/latch with an exact seam and no hidden overlap faces');
check(sampleAnvil && sampleAnvil.fullCube === false && sampleAnvil.quads.length === 21
  && sampleAnvil.quads.every((quad) => quad.textureRef.includes('builtin:base/'))
  && sampleAnvil.quads.some((quad) => quad.textureRef.includes('anvil_top'))
  && sampleChippedAnvil?.quads?.some((quad) => quad.textureRef.includes('chipped_anvil_top'))
  && sampleDamagedAnvil?.quads?.some((quad) => quad.textureRef.includes('damaged_anvil_top')),
'anvils use the readable vanilla base template and top variants instead of the near-black Invictus anvil');
check(sampleTrappedChest?.quads?.[0]?.textureRef.includes('entity/chest/trapped')
  && sampleEnderChest?.quads?.[0]?.textureRef.includes('entity/chest/ender'),
'trapped and ender chests select their own entity textures');
check(sampleSign?.fullCube === false && sampleSign.quads.length >= 12 && sampleSign.quads.length <= 36
  && sampleSign.quads.every((quad) => quad.textureRef.includes('oak_planks'))
  && sampleWallSign?.quads?.length >= 6 && sampleHangingSign?.quads?.length >= 18 && sampleHangingSign.quads.length <= 48,
'signs synthesize board/post silhouettes with the matching wood planks texture');
check(sampleBanner?.fullCube === false && sampleBanner.quads.length >= 18 && sampleBanner.quads.length <= 48
  && sampleBanner.quads.every((quad) => quad.textureRef.includes('white_wool')),
'banners synthesize a cloth/pole silhouette in the banner colour');
check(sampleConduit?.quads?.length === 6 && sampleConduit.bounds[4] < 0.75,
'conduit renders as a centred small cube instead of a full block');
check(sampleSkull?.quads?.length === 6 && sampleSkull.bounds[4] < 0.6
  && sampleSkull.quads.every((quad) => quad.textureRef.includes('skeleton/skeleton'))
  && sampleZombieHead?.quads?.some((quad) => quad.textureRef.includes('zombie/zombie'))
  && samplePlayerHead?.quads?.some((quad) => quad.textureRef.includes('steve')),
'mob heads render as 8x8x8 head cubes sampled from their entity skins');
check(samplePot?.quads?.length >= 12 && samplePot.quads.length <= 32 && samplePot.bounds[3] < 0.9
  && samplePot.quads.every((quad) => quad.textureRef.includes('terracotta')),
'decorated pots render as a two-box pot silhouette instead of a full block');
check(sampleCampfire?.quads?.length >= 50 && sampleCampfire.bounds[4] > 0.4
  && sampleCampfire.quads.some((quad) => quad.textureRef.includes('fire_0'))
  && sampleSoulCampfire?.quads?.length >= 30
  && sampleSoulCampfire.quads.some((quad) => quad.textureRef.includes('soul_campfire_fire')),
'campfires default to their lit fire model instead of the extinguished log pile');
const sampleGrass = compileBlockModel(modelLayers, 'minecraft:grass_block');
const sampleGlazed = compileBlockModel(modelLayers, 'minecraft:white_glazed_terracotta');
const sampleBlueGlazed = compileBlockModel(modelLayers, 'minecraft:light_blue_glazed_terracotta');
const grassOverlayQuads = sampleGrass.quads.filter((quad) => /grass_block_side_overlay/.test(quad.textureRef || ''));
check(sampleGrass?.fullCubeGeometry === true && sampleGrass.fullCube === false
  && grassOverlayQuads.length === 4
  && grassOverlayQuads.every((quad) => quad.noOutline !== true && Array.isArray(quad.edgeBounds))
  && sampleGrass.quads.every((quad) => quad.noOutline !== true)
  && sampleGlazed?.fullCubeGeometry === true && sampleGlazed.quads.length === 6
  && sampleBlueGlazed?.fullCubeGeometry === true,
'full-cube model blocks (grass, glazed terracotta) expose cube geometry and overlay quads keep the base face outline');
check(sampleGrass.quads.filter((quad) => quad.tint).length === 5
  && sampleGrass.quads.some((quad) => quad.face === 'right' && quad.tint == null)
  && sampleGrass.quads.some((quad) => quad.face === 'top' && quad.tint != null),
'compiled model tintindex still paints the grass top/overlay green while side faces stay untinted');
check(sampleStairs.quads.some((quad) => quad.outlineSuppress)
  && sampleStairs.quads.filter((quad) => quad.outlineSuppress).length >= 2,
'stairs suppress coplanar element seams so the back face has no middle outline');
check(sampleCampfire.quads.some((quad) => quad.noOutline && /fire_?[0-9]*\.png$/i.test(quad.textureRef))
  && sampleSoulCampfire.quads.some((quad) => quad.noOutline && /fire/i.test(quad.textureRef)),
'campfire flame quads are excluded from editor outlines');
const topMaskBits = 8 | 16 | 32;
const regionMaskBits = 4096 | 8192 | 16384;
const blockMaskBits = 1 | 2 | 4;
const countTopMaskBits = (volume, defs, bits) => {
  const table = buildVoxelBlockTable(volume, defs, null);
  const meshed = voxelMeshGroups(volume, { blockTable: table });
  let total = 0;
  for (const group of meshed.groups) {
    for (let v = 0; v < group.vertexCount; v++) {
      if (!(group.normals[v * 3 + 1] > 0.9)) continue;
      const mask = group.edgeMasks[v] & bits;
      for (let bit = 0; bit < 32; bit++) if (mask & (1 << bit)) total += 1;
    }
  }
  return total;
};
const grassDefs = { 'minecraft:grass_block': { name: 'Grass', textures: {}, model: sampleGrass } };
const grassSingle = { dimensions: [1, 1, 1], palette: ['minecraft:grass_block'], cells: [{ x: 0, y: 0, z: 0, c: 0 }], cellSize: 1 };
const grassPair = { dimensions: [2, 1, 1], palette: ['minecraft:grass_block'], cells: [{ x: 0, y: 0, z: 0, c: 0 }, { x: 1, y: 0, z: 0, c: 0 }], cellSize: 1 };
const grassSingleBits = countTopMaskBits(grassSingle, grassDefs, topMaskBits);
const grassPairBits = countTopMaskBits(grassPair, grassDefs, topMaskBits);
const grassPairBlockBits = countTopMaskBits(grassPair, grassDefs, blockMaskBits);
const glazedDefs = {
  'minecraft:white_glazed_terracotta': { name: 'White Glazed', textures: {}, model: sampleGlazed },
  'minecraft:light_blue_glazed_terracotta': { name: 'Blue Glazed', textures: {}, model: sampleBlueGlazed },
};
const glazedPair = {
  dimensions: [2, 1, 1],
  palette: ['minecraft:white_glazed_terracotta', 'minecraft:light_blue_glazed_terracotta'],
  cells: [{ x: 0, y: 0, z: 0, c: 0 }, { x: 1, y: 0, z: 0, c: 1 }],
  cellSize: 1,
};
const glazedGeometryBits = countTopMaskBits(glazedPair, glazedDefs, topMaskBits);
const glazedRegionBits = countTopMaskBits(glazedPair, glazedDefs, regionMaskBits);
const glazedBlockBits = countTopMaskBits(glazedPair, glazedDefs, blockMaskBits);
check(grassSingleBits > 0 && grassPairBits > 0 && grassPairBits < grassSingleBits * 2
  && grassPairBlockBits > grassPairBits
  && glazedGeometryBits > 0 && glazedRegionBits > glazedGeometryBits
  && glazedBlockBits > glazedGeometryBits,
  `adjacent full-cube models suppress shared plane edges in edges mode while regions/blocks keep boundaries (${JSON.stringify({ grassSingleBits, grassPairBits, grassPairBlockBits, glazedGeometryBits, glazedRegionBits, glazedBlockBits })})`);

// Full-cube model geometry with overlays (grass) used to emit all ten model
// quads for every cell in the grouped mesher because same-model cutout
// neighbours were not culled. A 2x2x2 grass cube has 24 base surface faces
// plus 16 side-overlay faces, not 80. Large grass volumes then use the same
// greedy chunk path as plain cubes, with overlays merged per plane and drawn
// after the base quads (no NaN corners; real packed geometry).
const grassCubeCells = [];
for (let z = 0; z < 2; z++) for (let y = 0; y < 2; y++) for (let x = 0; x < 2; x++) {
  grassCubeCells.push({ x, y, z, c: 0 });
}
const grassCubeVolume = {
  dimensions: [2, 2, 2],
  palette: ['minecraft:grass_block'],
  cells: grassCubeCells,
  cellSize: 1,
};
const grassCubeTable = buildVoxelBlockTable(grassCubeVolume, grassDefs, null);
const grassCubeGroups = voxelMeshGroups(grassCubeVolume, { blockTable: grassCubeTable });
check(grassCubeGroups.faces === 40 && grassCubeGroups.groups.length === 1
  && grassCubeTable[0]?.fullCubeGeometry === true,
`grouped full-cube grass culls same-model touching faces instead of emitting ten quads per cell (${JSON.stringify({ faces: grassCubeGroups.faces, quads: grassCubeTable[0]?.quads?.length })})`);

const grassSlabCells = [];
for (let z = 0; z < 24; z++) for (let y = 0; y < 6; y++) for (let x = 0; x < 24; x++) {
  grassSlabCells.push({ x, y, z, c: 0 });
}
const grassSlabVolume = {
  dimensions: [24, 6, 24],
  palette: ['minecraft:grass_block'],
  cells: grassSlabCells,
  cellSize: 1,
};
const grassSlabTable = buildVoxelBlockTable(grassSlabVolume, grassDefs, null);
check(voxelChunkEligible(grassSlabVolume, 16)
  && voxelRequiresGroups(grassSlabVolume, grassSlabTable) === true
  && voxelRequiresGroups(grassSlabVolume, grassSlabTable, { chunkOverlays: true }) === false,
`full-cube grass overlays route to chunks only when the chunk mesher is available (${JSON.stringify({ eligible: voxelChunkEligible(grassSlabVolume, 16), grouped: voxelRequiresGroups(grassSlabVolume, grassSlabTable), chunked: voxelRequiresGroups(grassSlabVolume, grassSlabTable, { chunkOverlays: true }) })})`);
const grassSlabGroups = voxelMeshGroups(grassSlabVolume, { blockTable: grassSlabTable });
let grassSlabChunkFaces = 0;
let grassSlabChunkVerts = 0;
let grassSlabChunkAlpha = 0;
let grassSlabChunkNaN = 0;
for (let cx = 0; cx < 2; cx++) for (let cy = 0; cy < 1; cy++) for (let cz = 0; cz < 2; cz++) {
  const chunk = voxelChunkMeshPacked(grassSlabVolume, { cx, cy, cz }, 16, { blockTable: grassSlabTable });
  grassSlabChunkFaces += chunk.faces;
  grassSlabChunkVerts += chunk.vertexCount;
  grassSlabChunkAlpha = Math.max(grassSlabChunkAlpha, chunk.alphaMode || 0);
  for (let i = 0; i < chunk.data.length; i++) if (!Number.isFinite(chunk.data[i])) grassSlabChunkNaN += 1;
}
const grassSlabBaseTable = [{ ...grassSlabTable[0], fullCube: true, fullCubeGeometry: false, quads: null }];
let grassSlabBaseFaces = 0;
for (let cx = 0; cx < 2; cx++) for (let cz = 0; cz < 2; cz++) {
  grassSlabBaseFaces += voxelChunkMeshPacked(grassSlabVolume, { cx, cy: 0, cz }, 16, { blockTable: grassSlabBaseTable }).faces;
}
check(grassSlabChunkFaces > grassSlabBaseFaces
  && grassSlabChunkFaces < grassSlabGroups.faces / 8
  && grassSlabChunkVerts === grassSlabChunkFaces * 6
  && grassSlabChunkNaN === 0
  && grassSlabChunkAlpha === (grassSlabTable[0].renderType === 'cutout' ? 1 : 0),
`chunked full-cube grass emits finite, greedily merged overlay quads after the base faces (${JSON.stringify({ groups: grassSlabGroups.faces, chunks: grassSlabChunkFaces, baseOnly: grassSlabBaseFaces, verts: grassSlabChunkVerts, alpha: grassSlabChunkAlpha, nan: grassSlabChunkNaN })})`);
// Greedy meshing merges large all-cube planes into rectangles. Those rectangle
// borders must not be outlined: only real plane edges (outer boundary or hole)
// may emit geometry outline bits, while a colour change keeps region bits.
const greedyCells = [];
for (let z = 0; z < 40; z++) {
  for (let x = 0; x < 40; x++) {
    if (x >= 14 && x < 24 && z >= 12 && z < 22) continue;
    greedyCells.push({ x, y: 0, z, c: x < 20 ? 0 : 1 });
  }
}
const greedyMesh = voxelMesh({
  dimensions: [40, 1, 40],
  palette: ['#ff9f43', '#f58a2e'],
  cells: greedyCells,
  cellSize: 1,
}, { renderKey: 'greedy-outline-regression' });
let greedyInterior = 0;
let greedyRegionOnly = 0;
let greedyColorBoundary = 0;
for (let q = 0; q < greedyMesh.vertexCount; q += 6) {
  if (greedyMesh.normals[q * 3 + 1] < 0.9) continue;
  const pts = [];
  for (let k = 0; k < 6; k++) {
    const i = q + k;
    pts.push([
      greedyMesh.positions[i * 3] + 20,
      greedyMesh.positions[i * 3 + 1] + 0.5,
      greedyMesh.positions[i * 3 + 2] + 20,
    ]);
  }
  const corners = [pts[0], pts[1], pts[2], pts[5]];
  const maskA = greedyMesh.edgeMasks[q];
  const maskB = greedyMesh.edgeMasks[q + 3];
  const geom = [];
  if (maskA & 8) geom.push(1);
  if (maskA & 32) geom.push(0);
  if (maskB & 8) geom.push(2);
  if (maskB & 16) geom.push(3);
  const reg = [];
  if (maskA & 4096) reg.push(1);
  if (maskA & 16384) reg.push(0);
  if (maskB & 4096) reg.push(2);
  if (maskB & 8192) reg.push(3);
  for (const edge of geom) {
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
    if (!outer && !onHoleX && !onHoleZ) greedyInterior += 1;
  }
  for (const edge of reg) {
    if (geom.includes(edge)) continue;
    greedyRegionOnly += 1;
    const a = corners[edge];
    const b = corners[(edge + 1) % 4];
    if (Math.abs((a[0] + b[0]) / 2 - 20) < 0.01) greedyColorBoundary += 1;
  }
}
// Splitting adds emitted quads; every split piece must fit in the allocated
// attribute arrays (area coverage catches an under-counted vertexCount that
// silently drops faces and leaves holes in large terrain slabs).
let greedyTopArea = 0;
let greedyBottomArea = 0;
let greedySideArea = 0;
const vecSub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const vecCross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
for (let q = 0; q < greedyMesh.vertexCount; q += 6) {
  const pts = [];
  for (let k = 0; k < 6; k++) {
    const i = q + k;
    pts.push([greedyMesh.positions[i * 3], greedyMesh.positions[i * 3 + 1], greedyMesh.positions[i * 3 + 2]]);
  }
  const [a, b, c, d] = [pts[0], pts[1], pts[2], pts[5]];
  const t1 = vecCross(vecSub(b, a), vecSub(c, a));
  const t2 = vecCross(vecSub(c, a), vecSub(d, a));
  const area = (Math.hypot(...t1) + Math.hypot(...t2)) / 2;
  const normal = [0, 0, 0];
  for (let k = 0; k < 6; k++) {
    const i = q + k;
    normal[0] += greedyMesh.normals[i * 3];
    normal[1] += greedyMesh.normals[i * 3 + 1];
    normal[2] += greedyMesh.normals[i * 3 + 2];
  }
  const len = Math.hypot(...normal) || 1;
  const ny = normal[1] / len;
  if (ny > 0.9) greedyTopArea += area;
  else if (ny < -0.9) greedyBottomArea += area;
  else greedySideArea += area;
}
check(greedyInterior === 0 && greedyColorBoundary > 0 && greedyRegionOnly >= 4,
  `greedy mesh emits no interior rectangle outlines on a large flat plane while preserving region colour boundaries (${JSON.stringify({ vertices: greedyMesh.vertexCount, interior: greedyInterior, regionOnly: greedyRegionOnly, colorBoundary: greedyColorBoundary })})`);
check(Math.abs(greedyTopArea - 1500) < 0.01 && Math.abs(greedyBottomArea - 1500) < 0.01
  && Math.abs(greedySideArea - 200) < 0.01,
`greedy split pieces fill the allocated mesh arrays with complete top, bottom and side coverage (${JSON.stringify({ vertices: greedyMesh.vertexCount, top: greedyTopArea, bottom: greedyBottomArea, side: greedySideArea })})`);
const campfireVolume = { dimensions: [1, 1, 1], palette: ['minecraft:campfire'], cells: [{ x: 0, y: 0, z: 0, c: 0 }], cellSize: 1 };
const campfireTable = buildVoxelBlockTable(campfireVolume, {
  'minecraft:campfire': { name: 'Campfire', textures: {}, model: sampleCampfire },
}, null);
const campfireMesh = voxelMeshGroups(campfireVolume, { blockTable: campfireTable });
const campfireZeroMasks = campfireMesh.groups.reduce((sum, group) => (
  sum + [...group.edgeMasks].filter((mask) => mask === 0).length
), 0);
check(campfireZeroMasks >= 24,
  `campfire flame geometry carries zero outline masks (${campfireZeroMasks} unoutlined vertices)`);
check(sampleGlass?.fullCube === true && sampleWater?.fullCube === true,
  'glass and water remain full-cube meshes but are classified transparent');
const waterLayer = { index: 0, avg: '#ffffff', chroma: 0, alphaMode: 'opaque' };
const waterTextureSet = { version: 0, layers: [waterLayer], byKey: new Map(Object.values(sampleWater.cubeFaces).map((face) => [face.textureRef, waterLayer])) };
const waterTable = buildVoxelBlockTable(
  { palette: ['minecraft:water'] },
  { 'minecraft:water': { color: '#ffffff', model: sampleWater } },
  waterTextureSet,
);
{
  const waterTint = waterTable[0]?.tints?.top;
  check(waterTable[0]?.renderType === 'translucent' && waterTable[0].tinted === true
    && Array.isArray(waterTint)
    && Math.abs(waterTint[0] - 0x3f / 255) < 1e-4
    && Math.abs(waterTint[1] - 0x76 / 255) < 1e-4
    && Math.abs(waterTint[2] - 0xe4 / 255) < 1e-4,
  `water stays translucent and carries the fixed Minecraft #3f76e4 tint (${JSON.stringify(waterTint)})`);
}
check(blockSummaryFromLayers(modelLayers, 'minecraft:oak_planks')?.textureRef?.includes('oak_planks'),
  'block summary resolves a thumbnail texture through the model chain');
const modelIds = new Set([...Object.keys(baseData.states), ...Object.keys(invData.states)]);
const compiledCounts = { ok: 0, failed: [] };
for (const id of modelIds) {
  const compiled = compileBlockModel(modelLayers, id);
  if (compiled) compiledCounts.ok += 1;
  else compiledCounts.failed.push(id);
}
check(compiledCounts.ok > modelIds.size - 12,
  `almost every real block compiles from the layered model data (${compiledCounts.ok}/${modelIds.size}, failed ${compiledCounts.failed.slice(0, 4)})`);

// Pure grouped-mesher checks: an opaque face behind glass must survive, and
// each transparent block id gets its own group rather than mixing with opaque.
const fakeCube = (value, renderType, color) => ({
  value,
  color,
  colorHex: '#888888',
  tiles: { top: 0, bottom: 0, front: 0, back: 0, left: 0, right: 0 },
  tints: { top: null, bottom: null, front: null, back: null, left: null, right: null },
  tinted: false,
  textured: true,
  model: null,
  fullCube: true,
  renderType,
  quads: null,
});
const holeTable = [fakeCube('minecraft:stone', 'opaque', [0.5, 0.5, 0.5]), fakeCube('minecraft:glass', 'cutout', [0.8, 0.9, 1])];
const holeVolume = {
  dimensions: [1, 1, 2],
  palette: ['minecraft:stone', 'minecraft:glass'],
  cells: [{ x: 0, y: 0, z: 0, c: 1 }, { x: 0, y: 0, z: 1, c: 0 }],
  cellSize: 1,
};
check(voxelRequiresGroups(holeVolume, holeTable) === true, 'transparency routes a volume through the grouped mesher');
const holeMesh = voxelMeshGroups(holeVolume, { blockTable: holeTable });
const holeOpaque = holeMesh.groups.find((group) => group.key === 'opaque');
const holeGlass = holeMesh.groups.find((group) => group.key === 'minecraft:glass');
check(holeOpaque?.faces === 6 && holeGlass?.faces === 5 && holeGlass.renderType === 'cutout',
  `opaque face behind glass is retained and glass hides only its stone-facing face (${JSON.stringify({ opaque: holeOpaque?.faces, glass: holeGlass?.faces, type: holeGlass?.renderType })})`);
check(holeOpaque && holeOpaque.positions.some((value) => value === -0.5 || value === 0.5)
  && packVoxelGroupAttributes(holeOpaque).data.length === holeOpaque.vertexCount * 16,
'grouped opaque geometry packs into the 16-float backend layout');
const mixedTransparentTable = [
  fakeCube('minecraft:glass', 'cutout', [0.8, 0.9, 1]),
  fakeCube('minecraft:water', 'translucent', [0.2, 0.4, 0.9]),
  fakeCube('minecraft:stone', 'opaque', [0.5, 0.5, 0.5]),
];
const mixedVolume = {
  dimensions: [3, 1, 1],
  palette: ['minecraft:glass', 'minecraft:water', 'minecraft:stone'],
  cells: [{ x: 0, y: 0, z: 0, c: 0 }, { x: 1, y: 0, z: 0, c: 1 }, { x: 2, y: 0, z: 0, c: 2 }],
  cellSize: 1,
};
const mixedMesh = voxelMeshGroups(mixedVolume, { blockTable: mixedTransparentTable });
const mixedKeys = mixedMesh.groups.map((group) => `${group.key}:${group.renderType}`).sort();
check(mixedKeys.join('|') === 'minecraft:glass:cutout|minecraft:water:translucent|opaque:opaque'
  && mixedMesh.groups.find((g) => g.key === 'minecraft:glass').faces === 6
  && mixedMesh.groups.find((g) => g.key === 'minecraft:water').faces === 5,
`transparent blocks are grouped per block id and different transparent neighbours keep both faces (${mixedKeys.join(', ')})`);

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
// Texture-only overlay pack: changes an already-used block (stone) without
// declaring a blockstate, matching how a real resource pack overrides vanilla.
const overlayZip = zipSync({
  'AssetsPack/pack.mcmeta': strToU8('{"pack":{"pack_format":6}}'),
  'AssetsPack/assets/minecraft/textures/block/stone.png': makePng(16, 16, () => [250, 10, 200, 255]),
});
const overlayZipPath = join(OUT, 'overlay-pack.zip');
writeFileSync(overlayZipPath, overlayZip);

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
    && grassState.textures.layers >= 3 && grassState.textures.refs.some((ref) => ref.includes('grass_top'))
    && grassState.librarySelected === 'minecraft:grass_block' && grassState.paletteHasGrass,
  `selecting a library block adds a textured palette entry (${JSON.stringify({ block: grassState.studio.block, palette: grassState.studio.palette, layers: grassState.textures.layers })} )`);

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
    // Read the stacked viewport canvases inside a render frame. A page
    // screenshot can return the desynchronized #view underlay blank, which
    // shifts translucent blocks (glass/water) between WebGL2 and CPU captures;
    // compositing the layers here matches the live stacked-canvas presentation.
    const dataUrl = await page.evaluate((region) => new Promise((resolve) => {
      const ed = window.__scene3d;
      const animation = ed.voxelAnimationState?.();
      // Queue a fresh render, then read the stacked canvases in the following
      // rAF callback of the same frame. WebGL clears its drawing buffer after
      // presentation, so reading a frame later sees an empty #gl-view.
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
  const grassGl = await capture('grass-gl2.png');
  await page.evaluate(async () => { window.__scene3d.setRendererMode('cpu'); await new Promise((r) => setTimeout(r, 700)); await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); });
  const grassCpu = await capture('grass-cpu.png');
  const compare = (a, b) => {
    const length = Math.min(a.data.length, b.data.length);
    let sum = 0;
    let over = 0;
    let pixels = 0;
    let green = 0;
    let brown = 0;
    for (let i = 0; i < length; i += 4) {
      // The stacked #view underlay can come back blank in a headless
      // screenshot while the retained #gl-view canvas is present, shifting the
      // dark viewport background between captures. Compare content pixels only.
      if (Math.max(a.data[i], a.data[i + 1], a.data[i + 2], b.data[i], b.data[i + 1], b.data[i + 2]) < 36) continue;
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

  // A volume large enough for the retained chunk path keeps the same grass
  // top tint and side fringe as the grouped CPU reference. The retained path
  // must report chunks (not one grouped draw) and finite geometry.
  const chunkGrassInfo = await page.evaluate(async () => {
    const ed = window.__scene3d;
    const snap = await ed.sceneSnapshot();
    const obj = snap.doc.objects.find((entry) => entry.kind === 'voxel');
    const cells = [];
    for (let z = 0; z < 24; z++) for (let y = 0; y < 6; y++) for (let x = 0; x < 24; x++) {
      cells.push({ x, y, z, c: 0 });
    }
    obj.voxel = { dimensions: [24, 6, 24], palette: ['minecraft:grass_block'], cells, cellSize: 1 };
    obj.size = [24, 6, 24];
    ed.exitVoxelStudio?.();
    await ed.loadSceneSnapshot(snap);
    await new Promise((resolve) => setTimeout(resolve, 900));
    ed.setRendererMode('webgl2');
    ed.setRenderMode('editor');
    ed.setVoxelOutlineMode('off');
    ed.setViewMode('orbit');
    ed.home();
    await new Promise((resolve) => setTimeout(resolve, 250));
    ed.setTarget(0, 0, 0);
    ed.setView(-28, 22, 1.55);
    for (let i = 0; i < 150; i++) {
      const state = ed.voxelTextureState();
      if (!state.loading && state.layers >= 3) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    ed.setVoxelAnimationTime(0);
    await new Promise((resolve) => setTimeout(resolve, 900));
    const m = ed.measure();
    return {
      id: obj.id,
      chunks: m.renderer?.gl?.voxelChunks || 0,
      builds: m.renderer?.gl?.voxelChunkBuilds || 0,
      info: ed.voxelInfo(obj.id),
      retained: Boolean(m.render?.retained),
      draws: m.render?.draws || 0,
    };
  });
  const chunkGrassGl = await capture('grass-chunks-gl2.png');
  await page.evaluate(async () => {
    window.__scene3d.setRendererMode('cpu');
    window.__scene3d.setVoxelAnimationTime(0);
    await new Promise((r) => setTimeout(r, 1400));
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  });
  const chunkGrassCpu = await capture('grass-chunks-cpu.png');
  const chunkGrassCmp = compare(chunkGrassGl, chunkGrassCpu);
  metrics.chunkGrassParity = chunkGrassCmp;
  check(chunkGrassInfo.chunks > 0 && chunkGrassInfo.retained && chunkGrassInfo.draws === 1
    && chunkGrassInfo.info.faces > 0 && chunkGrassInfo.info.vertices === chunkGrassInfo.info.faces * 6
    && chunkGrassCmp.mae < 8 && chunkGrassCmp.pctOver < 3
    && chunkGrassCmp.green > 3000 && chunkGrassCmp.brown > 3000,
  `large grass volume uses merged chunk overlays and matches the CPU grouped reference (${JSON.stringify({ info: chunkGrassInfo, parity: chunkGrassCmp })})`);
  await page.evaluate(async (id) => {
    const ed = window.__scene3d;
    ed.setRendererMode('webgl2');
    ed.enterVoxelStudio(id);
    await new Promise((resolve) => setTimeout(resolve, 700));
  }, chunkGrassInfo.id);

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
    && imported.library[0].packId === 'pack1'
    && Boolean(imported.library[0].thumbnail)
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
  await page.evaluate(async () => { window.__scene3d.setRendererMode('cpu'); await new Promise((r) => setTimeout(r, 700)); await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); });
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
    && snapshot.blockType?.model?.cubeFaces?.top?.textureRef?.includes('voxel-packs/pack1/')
    && snapshot.filePaths.filter((path) => path.startsWith('voxel-packs/pack1/')).length >= 4,
  `project snapshot stores pack metadata, compiled block model and source files (${JSON.stringify({ packId: snapshot.packId, palette: snapshot.objectPalette, blockType: snapshot.blockType?.model?.cubeFaces?.top, files: snapshot.filePaths.filter((p) => p.startsWith('voxel-packs/')) })} )`);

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

  // Uploaded resource packs are project files. Saving must write the pack's
  // blockstate/model/texture files under voxel-packs/ in the project folder,
  // and a clean reopen from that folder must bring the pack back.
  const savedPackProject = await page.evaluate(async () => {
    const ed = window.__scene3d;
    await ed.saveProject({ backend: 'opfs', name: 'voxel-pack-save-check' });
    const root = await navigator.storage.getDirectory();
    const dir = await root.getDirectoryHandle('voxel-pack-save-check');
    const paths = [];
    const walk = async (directory, prefix) => {
      for await (const [name, handle] of directory.entries()) {
        const path = prefix ? `${prefix}/${name}` : name;
        if (handle.kind === 'directory') await walk(handle, path);
        else paths.push(path);
      }
    };
    await walk(dir, '');
    return {
      scene: paths.includes('scene.json'),
      packFiles: paths.filter((path) => path.startsWith('voxel-packs/pack1/')),
      total: paths.length,
      state: ed.projectState(),
    };
  });
  check(savedPackProject.scene && savedPackProject.total >= 6
    && savedPackProject.packFiles.length >= 4
    && savedPackProject.packFiles.some((path) => path.endsWith('/models/block/custom_check.json'))
    && savedPackProject.packFiles.some((path) => path.endsWith('/textures/block/check_top.png')),
  `saving the project writes uploaded pack files into project storage (${JSON.stringify({ scene: savedPackProject.scene, total: savedPackProject.total, packFiles: savedPackProject.packFiles })})`);
  const reopenedPackProject = await page.evaluate(async () => {
    const ed = window.__scene3d;
    ed.newProject();
    await new Promise((resolve) => setTimeout(resolve, 350));
    await ed.openProject({ backend: 'opfs', name: 'voxel-pack-save-check', force: true });
    await new Promise((resolve) => setTimeout(resolve, 500));
    for (let i = 0; i < 100; i++) {
      const state = ed.voxelTextureState();
      if (!state.loading && state.refs.some((ref) => ref.includes('voxel-packs/pack1/'))) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    ed.setRendererMode('webgl2');
    await new Promise((resolve) => setTimeout(resolve, 500));
    const snap = await ed.sceneSnapshot();
    const cube = snap.doc.objects.find((entry) => entry.id === window.__blockCubeId);
    return {
      hasCube: Boolean(cube),
      palette: cube?.voxel?.palette || null,
      libraryHasBlock: ed.voxelBlockLibrary().some((entry) => entry.id === 'minecraft:custom_check'),
      textures: ed.voxelTextureState(),
      state: ed.projectState(),
    };
  });
  check(reopenedPackProject.hasCube && reopenedPackProject.palette?.includes('minecraft:custom_check')
    && reopenedPackProject.libraryHasBlock
    && reopenedPackProject.textures.refs.some((ref) => ref.includes('voxel-packs/pack1/')),
  `reopening the saved project restores uploaded pack files, blocks and textures (${JSON.stringify({ hasCube: reopenedPackProject.hasCube, palette: reopenedPackProject.palette, library: reopenedPackProject.libraryHasBlock, refs: reopenedPackProject.textures.refs.filter((ref) => ref.includes('voxel-packs/')) })})`);

  // Complex block models + transparency grouping in one live volume:
  // rails, bed, bell, stairs, fence, door, trapdoor, torch, glass, water,
  // leaves and stone behind glass. Both backends must agree.
  await page.evaluate(async () => {
    const ed = window.__scene3d;
    ed.newProject();
    await new Promise((resolve) => setTimeout(resolve, 400));
    ed.setRendererMode('webgl2');
    ed.setRenderMode('rendered');
    const blank = ed.addBlankVoxel({ dimensions: [10, 3, 10], name: 'Model gallery' });
    const snap = await ed.sceneSnapshot();
    const obj = snap.doc.objects.find((entry) => entry.id === blank.id);
    const palette = [
      'minecraft:stone', 'minecraft:glass', 'minecraft:rail', 'minecraft:red_bed',
      'minecraft:bell', 'minecraft:oak_stairs', 'minecraft:oak_fence', 'minecraft:oak_door',
      'minecraft:oak_trapdoor', 'minecraft:torch', 'minecraft:white_carpet',
      'minecraft:grass_block', 'minecraft:oak_leaves', 'minecraft:oak_log',
      'minecraft:oak_pressure_plate', 'minecraft:oak_button', 'minecraft:white_stained_glass',
      'minecraft:chest', 'minecraft:trapped_chest', 'minecraft:ender_chest', 'minecraft:oak_sign',
      'minecraft:oak_hanging_sign', 'minecraft:white_banner', 'minecraft:conduit', 'minecraft:water',
      'minecraft:oak_planks',
    ];
    const cIndex = (id) => palette.indexOf(id);
    const cells = [];
    for (let z = 0; z < 12; z++) for (let x = 0; x < 12; x++) cells.push({ x, y: 0, z, c: 0 });
    const rows = [
      [3, ['glass', 'rail', 'red_bed', 'bell', 'oak_stairs', 'oak_fence', 'oak_door', 'oak_trapdoor', 'torch', 'white_carpet']],
      [6, ['grass_block', 'oak_leaves', 'oak_log', 'oak_pressure_plate', 'oak_button', 'white_stained_glass', 'chest', 'trapped_chest', 'ender_chest', 'oak_sign']],
      [9, ['oak_hanging_sign', 'white_banner', 'conduit', 'water', 'glass', 'white_stained_glass', 'stone', 'stone']],
    ];
    for (const [z, ids] of rows) {
      ids.forEach((id, i) => cells.push({ x: i + 1, y: 1, z, c: cIndex(`minecraft:${id}`) }));
    }
    // solid stone wall one cell behind the transparency row so the opaque
    // face behind glass/water has to survive in the opaque group.
    for (let x = 4; x <= 7; x++) cells.push({ x, y: 1, z: 10, c: 0 });
    cells.push({ x: 5, y: 2, z: 9, c: 1 });
    obj.voxel = { dimensions: [12, 3, 12], palette, cells, cellSize: 1 };
    await ed.loadSceneSnapshot(snap);
    await new Promise((resolve) => setTimeout(resolve, 600));
    for (let i = 0; i < 150; i++) {
      const state = ed.voxelTextureState();
      if (!state.loading && state.layers >= 20) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    ed.setViewMode('orbit');
    ed.home();
    await new Promise((resolve) => setTimeout(resolve, 250));
    ed.setTarget(0, 1, 0);
    ed.setView(-28, 22, 1.55);
    // Compare the block models and transparency grouping themselves; editor
    // outline strokes have their own fwidth implementation in each backend.
    ed.setVoxelOutlineMode('off');
    ed.setVoxelAnimationTime(0);
    await new Promise((resolve) => setTimeout(resolve, 800));
    window.__galleryId = blank.id;
  });
  const galleryInfo = await page.evaluate(async () => {
    const ed = window.__scene3d;
    const snap = await ed.sceneSnapshot();
    const object = snap.doc.objects.find((entry) => entry.id === window.__galleryId);
    const m = ed.measure();
    return {
      palette: object?.voxel?.palette || [],
      blockTypes: Object.keys(snap.doc.voxel.blockTypes || {}),
      textures: ed.voxelTextureState(),
      draws: m.render?.draws || 0,
      retained: Boolean(m.render?.retained),
      fallback: m.render?.fallback || null,
    };
  });
  check(galleryInfo.palette.includes('minecraft:rail') && galleryInfo.palette.includes('minecraft:red_bed')
    && galleryInfo.palette.includes('minecraft:bell') && galleryInfo.palette.includes('minecraft:oak_stairs')
    && galleryInfo.palette.includes('minecraft:chest') && galleryInfo.palette.includes('minecraft:oak_sign')
    && galleryInfo.palette.includes('minecraft:white_banner')
    && galleryInfo.blockTypes.length >= 22
    && galleryInfo.textures.refs.some((ref) => ref.includes('rail/normal'))
    && galleryInfo.textures.refs.some((ref) => ref.includes('entity/bed/red'))
    && galleryInfo.textures.refs.some((ref) => ref.includes('entity/chest/normal'))
    && galleryInfo.textures.refs.some((ref) => ref.includes('bell_side'))
    && galleryInfo.textures.refs.some((ref) => ref.includes('white_wool'))
    && galleryInfo.retained && galleryInfo.draws >= 10 && !galleryInfo.fallback,
  `model gallery compiles rails/beds/bells/chests/signs plus transparent groups as separate draws (${JSON.stringify({ blockTypes: galleryInfo.blockTypes.length, draws: galleryInfo.draws, layers: galleryInfo.textures.layers, fallback: galleryInfo.fallback })})`);
  const galleryGl = await capture('models-gl2.png');
  await page.evaluate(async () => {
    const ed = window.__scene3d;
    ed.setRendererMode('cpu');
    ed.setVoxelAnimationTime(0);
    await new Promise((r) => setTimeout(r, 1800));
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  });
  const galleryCpu = await capture('models-cpu.png');
  const galleryCmp = compare(galleryGl, galleryCpu);
  metrics.modelGalleryParity = galleryCmp;
  check(galleryCmp.mae < 10 && galleryCmp.pctOver < 5,
    `CPU and WebGL2 agree on the model + transparency gallery (${JSON.stringify(galleryCmp)})`);

  // A texture-only overlay pack must recompile block types that were already
  // used in the open scene, not only blocks painted after the import.
  const fileInputOverlay = await page.$('#voxel-pack-file');
  await fileInputOverlay.uploadFile(overlayZipPath);
  await page.waitForFunction(() => {
    const ed = window.__scene3d;
    const state = ed.voxelTextureState();
    return !state.loading && state.refs.some((ref) => ref.includes('voxel-packs/') && ref.endsWith('/assets/minecraft/textures/block/stone.png'));
  }, { timeout: 20_000 });
  const overlayInfo = await page.evaluate(async () => {
    const ed = window.__scene3d;
    ed.setRendererMode('webgl2');
    ed.setVoxelOutlineMode('off');
    ed.setVoxelAnimationTime(0);
    await new Promise((r) => setTimeout(r, 900));
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const snap = await ed.sceneSnapshot();
    const stone = snap.doc.voxel.blockTypes['minecraft:stone']?.model?.cubeFaces?.top?.textureRef || '';
    return { stone, packs: Object.keys(snap.doc.voxel.packs || {}) };
  });
  const overlayShot = await capture('models-overlay.png');
  let overlayMagenta = 0;
  for (let i = 0; i < overlayShot.data.length; i += 4) {
    if (overlayShot.data[i] > 200 && overlayShot.data[i + 2] > 150 && overlayShot.data[i + 1] < 80) overlayMagenta += 1;
  }
  check(overlayInfo.stone.includes('voxel-packs/') && overlayInfo.stone.endsWith('/stone.png')
    && overlayInfo.packs.length >= 1 && overlayMagenta > 1500,
  `importing a texture-only pack recompiles already-used block definitions and repaints the scene (${JSON.stringify({ stone: overlayInfo.stone, packs: overlayInfo.packs, overlayMagenta })})`);

  // Animated blocks: a visible campfire + soul campfire must change frames and
  // repaint the live WebGL2 scene when the animation clock advances.
  await page.evaluate(async () => {
    const ed = window.__scene3d;
    ed.newProject();
    await new Promise((r) => setTimeout(r, 400));
    ed.setRendererMode('webgl2');
    ed.setRenderMode('editor');
    ed.setVoxelOutlineMode('off');
    const blank = ed.addBlankVoxel({ dimensions: [2, 1, 1], name: 'Fire animation' });
    const snap = await ed.sceneSnapshot();
    const obj = snap.doc.objects.find((entry) => entry.id === blank.id);
    obj.voxel = {
      dimensions: [2, 1, 1],
      palette: ['minecraft:campfire', 'minecraft:soul_campfire'],
      cells: [{ x: 0, y: 0, z: 0, c: 0 }, { x: 1, y: 0, z: 0, c: 1 }],
      cellSize: 1,
    };
    ed.exitVoxelStudio?.();
    await ed.loadSceneSnapshot(snap);
    await new Promise((r) => setTimeout(r, 600));
    for (let i = 0; i < 180; i++) {
      const state = ed.voxelTextureState();
      if (!state.loading && state.layers >= 8 && ed.voxelAnimationState().animatedLayers >= 2) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    ed.setViewMode('orbit');
    ed.home();
    await new Promise((r) => setTimeout(r, 300));
    ed.setTarget(0, 0.5, 0);
    ed.setView(-22, 26, 2.2);
    ed.setVoxelAnimationTime(0);
    await new Promise((r) => setTimeout(r, 700));
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  });
  const fire0 = await capture('fire-anim0.png');
  const fireState0 = await page.evaluate(() => window.__scene3d.voxelAnimationState());
  await page.evaluate(async () => {
    const ed = window.__scene3d;
    ed.setVoxelAnimationTime(800);
    await new Promise((r) => setTimeout(r, 700));
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  });
  const fire1 = await capture('fire-anim1.png');
  const fireState1 = await page.evaluate(() => window.__scene3d.voxelAnimationState());
  let fireDiff = 0;
  for (let i = 0; i < Math.min(fire0.data.length, fire1.data.length); i += 4) {
    if (Math.max(
      Math.abs(fire0.data[i] - fire1.data[i]),
      Math.abs(fire0.data[i + 1] - fire1.data[i + 1]),
      Math.abs(fire0.data[i + 2] - fire1.data[i + 2]),
    ) > 24) fireDiff += 1;
  }
  check(fireState0.animatedLayers >= 2 && fireState0.paused === true
    && fireState0.layers.some((layer) => layer.ref.includes('fire_0'))
    && fireState0.layers.some((layer) => layer.ref.includes('soul_campfire_fire'))
    && fireState1.timeMs === 800
    && fireState0.layers.some((layer, index) => layer.currentFrame !== fireState1.layers[index]?.currentFrame)
    && fireDiff > 300,
  `animated campfire and soul campfire textures advance frames and repaint the live scene (${JSON.stringify({ state0: fireState0, state1: fireState1, fireDiff })})`);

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
