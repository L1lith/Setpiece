#!/usr/bin/env node
// Voxel rendering and camera checks for the scene editor:
//  - pane connection models, cauldron closed-model culling and quad winding
//  - pack material ids and face winding normalization
//  - narrow/ortho/fisheye voxel cameras and sharp camera drags
//  - translucent depth sampling under a synthetic shader pack
//  - Voxel Studio Orbit/Flight controls, keyboard flight and gamepad input

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { invert, lookAt, transform as transformPoint4 } from '../engine/src/mat4.js';
import { createCamera } from '../engine/src/camera.js';
import { strToU8, zipSync } from '../app/vendor/fflate.js';
import { decodePNG } from '../engine/src/png-decode.js';
import { compileBlockModel, connectionKindFor } from '../engine/src/voxel-models.js';
import { voxelMeshGroups } from '../engine/src/voxel.js';
import {
  voxelBlockMaterialCode,
  VOXEL_MATERIAL_WATER,
  VOXEL_MATERIAL_ICE,
  VOXEL_MATERIAL_GLASS,
  VOXEL_MATERIAL_PORTAL,
} from '../engine/src/voxel-light.js';
import { defaultWorldSection, migrateSceneDocument } from '../engine/src/scene-schema.js';
import { startWorkspaceServer, launchWebGLBrowser } from './gpu-harness.mjs';

const OUT = 'out/voxel-render-check';
mkdirSync(OUT, { recursive: true });
const failures = [];
const errors = [];
const metrics = {};
let checks = 0;
const check = (condition, message) => {
  checks += 1;
  if (condition) console.log(`  ok  ${message}`);
  else {
    failures.push(message);
    console.error(` FAIL ${message}`);
  }
};
const near = (a, b, eps = 1e-4) => Math.abs(Number(a) - Number(b)) <= eps;
const moved = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

// --- Pure model / culling / winding / material checks -----------------------

const baseData = JSON.parse(readFileSync('app/voxel-blocks/base/vanilla.json', 'utf8'));
const invData = JSON.parse(readFileSync('app/voxel-blocks/invictus/data.json', 'utf8'));
const baseTex = Object.fromEntries(Object.entries(baseData.textures || {}).map(([key, rel]) => [key, `builtin:base/${rel}`]));
const invTex = Object.fromEntries(Object.entries(invData.textures || {}).map(([key, rel]) => [key, `builtin:invictus/${rel}`]));
const layers = [
  { id: 'base', states: baseData.states, models: baseData.models, textures: baseTex },
  { id: 'invictus', states: invData.states, models: invData.models, textures: invTex },
];

check(connectionKindFor('minecraft:glass_pane', invData.states['minecraft:glass_pane']) === 'pane',
  'glass panes resolve neighbour connections from their blockstate variants');
const cauldron = compileBlockModel(layers, 'minecraft:cauldron');
const stairs = compileBlockModel(layers, 'minecraft:oak_stairs');
const pane = compileBlockModel(layers, 'minecraft:glass_pane');
const leaves = compileBlockModel(layers, 'minecraft:oak_leaves');
const grass = compileBlockModel(layers, 'minecraft:short_grass');
check(cauldron?.cullBackfaces === true && cauldron.quads.length > 100,
  `closed cauldron model enables backface culling after coplanar expansion (${cauldron?.quads?.length} quads)`);
check(stairs?.cullBackfaces === true, 'multi-element stairs model enables backface culling');
check(pane?.cullBackfaces === false && pane.quads.length === 6,
  'isolated pane post keeps its double-sided cutout model');
check(leaves?.cullBackfaces === false && grass?.cullBackfaces === false,
  'leaves and plants keep double-sided cutout geometry');

// Emit the real cauldron through voxelMeshGroups and assert every triangle's
// geometric winding agrees with its outward normal (mixed source winding was
// the cause of faces vanishing at some viewing angles once culling was on).
const cauldronEntry = {
  value: 'minecraft:cauldron',
  color: [0.6, 0.6, 0.6],
  colorHex: '#999999',
  tiles: {},
  tints: {},
  tinted: false,
  textured: false,
  model: cauldron,
  fullCube: false,
  renderType: 'cutout',
  quads: cauldron.quads,
};
const cauldronVolume = {
  dimensions: [1, 1, 1],
  palette: ['minecraft:cauldron'],
  cells: [{ x: 0, y: 0, z: 0, c: 0 }],
  cellSize: 1,
};
const cauldronMesh = voxelMeshGroups(cauldronVolume, { blockTable: [cauldronEntry] });
const cauldronGroup = cauldronMesh.groups[0];
let wrongWinding = 0;
for (let i = 0; i < (cauldronGroup?.vertexCount || 0); i += 3) {
  const p = (offset) => [
    cauldronGroup.positions[(i + offset) * 3],
    cauldronGroup.positions[(i + offset) * 3 + 1],
    cauldronGroup.positions[(i + offset) * 3 + 2],
  ];
  const a = p(0);
  const b = p(1);
  const c = p(2);
  const e1 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const e2 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
  const cross = [
    e1[1] * e2[2] - e1[2] * e2[1],
    e1[2] * e2[0] - e1[0] * e2[2],
    e1[0] * e2[1] - e1[1] * e2[0],
  ];
  const normal = [
    cauldronGroup.normals[i * 3],
    cauldronGroup.normals[i * 3 + 1],
    cauldronGroup.normals[i * 3 + 2],
  ];
  if (cross[0] * normal[0] + cross[1] * normal[1] + cross[2] * normal[2] < 0) wrongWinding += 1;
}
check(cauldronGroup?.cullBackfaces === true && cauldronGroup.vertexCount === cauldron.quads.length * 6
  && wrongWinding === 0,
`every cauldron triangle is emitted with front-face winding (${cauldronGroup?.triangles} tris, ${wrongWinding} reversed)`);

const material = (id) => voxelBlockMaterialCode({ value: id });
check(material('minecraft:water') === VOXEL_MATERIAL_WATER
  && material('minecraft:ice') === VOXEL_MATERIAL_ICE
  && material('minecraft:glass') === VOXEL_MATERIAL_GLASS
  && material('minecraft:nether_portal') === VOXEL_MATERIAL_PORTAL,
'transparent blocks carry pack material ids (water/ice/glass/portal)');

// --- Synthetic translucent pack + voxel scene -------------------------------

const packFiles = {
  'shaders/shaders.properties': 'program.gbuffers_terrain.enabled=true\nprogram.gbuffers_water.enabled=true\nprogram.final.enabled=true\n',
  'shaders/program/gbuffers_terrain.glsl': `#ifdef VSH
varying vec2 texcoord;
varying vec4 vcolor;
void main() {
  gl_Position = ftransform();
  texcoord = (gl_TextureMatrix[0] * gl_MultiTexCoord0).xy;
  vcolor = gl_Color;
}
#endif
#ifdef FSH
uniform sampler2D texture;
varying vec2 texcoord;
varying vec4 vcolor;
/* DRAWBUFFERS:0 */
void main() {
  vec4 c = texture2D(texture, texcoord) * vcolor;
  gl_FragData[0] = vec4(c.rgb, 1.0);
}
#endif
`,
  'shaders/program/gbuffers_water.glsl': `#ifdef VSH
varying vec2 texcoord;
varying vec4 vcolor;
void main() {
  gl_Position = ftransform();
  texcoord = (gl_TextureMatrix[0] * gl_MultiTexCoord0).xy;
  vcolor = gl_Color;
}
#endif
#ifdef FSH
uniform sampler2D texture;
uniform sampler2D depthtex1;
varying vec2 texcoord;
varying vec4 vcolor;
/* DRAWBUFFERS:0 */
void main() {
  vec4 c = texture2D(texture, texcoord) * vcolor;
  float depth = texture2D(depthtex1, texcoord).r;
  gl_FragData[0] = vec4(c.rgb * 0.2 + vec3(0.85, 0.0, 0.85) * (0.5 + 0.5 * depth), 1.0);
}
#endif
`,
  'shaders/program/final.glsl': `#ifdef VSH
varying vec2 texcoord;
void main() {
  texcoord = (gl_TextureMatrix[0] * gl_MultiTexCoord0).xy;
  gl_Position = ftransform();
}
#endif
#ifdef FSH
uniform sampler2D colortex0;
varying vec2 texcoord;
void main() {
  gl_FragColor = vec4(texture2D(colortex0, texcoord).rgb, 1.0);
}
#endif
`,
};
for (const [name, program] of [
  ['gbuffers_terrain', 'gbuffers_terrain.glsl'],
  ['gbuffers_water', 'gbuffers_water.glsl'],
  ['final', 'final.glsl'],
]) {
  packFiles[`shaders/world0/${name}.vsh`] = `#version 120\n#define OVERWORLD\n#define VSH\n#include "/program/${program}"\n`;
  packFiles[`shaders/world0/${name}.fsh`] = `#version 120\n#define OVERWORLD\n#define FSH\n#include "/program/${program}"\n`;
}
const packPath = join(process.cwd(), OUT, 'translucent-pack.zip');
writeFileSync(packPath, zipSync(Object.fromEntries(
  Object.entries(packFiles).map(([path, text]) => [path, strToU8(text)]),
)));

const palette = [
  'minecraft:stone',
  'minecraft:glass',
  'minecraft:ice',
  'minecraft:cauldron',
  'minecraft:glass_pane',
  'minecraft:short_grass',
];
const cells = [];
const dims = [10, 6, 10];
const addCell = (x, y, z, c) => cells.push({ x, y, z, c });
for (let x = 0; x < dims[0]; x += 1) for (let z = 0; z < dims[2]; z += 1) addCell(x, 0, z, 0);
// Hollow glass box (glass is cutout; rim frames show while the interior is clear).
for (let y = 1; y <= 3; y += 1) {
  for (let x = 2; x <= 4; x += 1) { addCell(x, y, 2, 1); addCell(x, y, 4, 1); }
  for (let z = 3; z <= 3; z += 1) { addCell(2, y, z, 1); addCell(4, y, z, 1); }
  addCell(3, y, 2, 1); addCell(3, y, 4, 1);
}
// Ice cube (translucent).
for (let y = 1; y <= 2; y += 1) for (let x = 6; x <= 7; x += 1) for (let z = 3; z <= 4; z += 1) addCell(x, y, z, 2);
addCell(1, 1, 7, 3);
addCell(1, 2, 7, 3);
// Three adjacent glass panes must connect into one wall, not three posts.
for (let x = 6; x <= 8; x += 1) addCell(x, 1, 7, 4);
addCell(3, 1, 6, 5);

const cameraMatrix = invert(lookAt([11, 8.5, 13], [0, 0, 0], [0, 1, 0]));
const rawDoc = {
  format: 'setpiece.scene',
  version: 2,
  name: 'Voxel Render Probe',
  assets: {},
  groups: [],
  camera: {
    matrix: cameraMatrix,
    lens: 'perspective',
    fov: 48,
    warp: 0,
    resolution: [1280, 720],
    orthoHeight: 360,
    cropAspect: true,
    aimFit: false,
  },
  world: {
    ...defaultWorldSection(),
    lighting: { ...defaultWorldSection().lighting, enabled: false },
  },
  objects: [{
    id: 'voxel1',
    name: 'Voxel Probe',
    kind: 'voxel',
    matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
    visible: true,
    group: null,
    order: 0,
    voxel: { dimensions: dims, palette, cells, cellSize: 1 },
  }],
};
const probeDir = join(process.cwd(), OUT, 'scene');
mkdirSync(probeDir, { recursive: true });
const probeScenePath = join(probeDir, 'scene.json');
writeFileSync(probeScenePath, JSON.stringify(migrateSceneDocument(rawDoc), null, 2));

// A single magenta voxel block in front of an off-axis camera. The cube-map
// fisheye composite must place its rendered centroid where engine/camera.js
// projects it (direction, face orientation and translation all exercised).
const markerEye = [12, 3, 16];
const markerCameraMatrix = invert(lookAt(markerEye, [0, 3, 16], [0, 1, 0]));
const markerCamera = {
  matrix: markerCameraMatrix,
  lens: 'fisheye',
  fov: 60,
  warp: 0.93,
  resolution: [800, 600],
  orthoHeight: 360,
  cropAspect: false,
  aimFit: false,
};
const markerCenter = [8, 3.4, 17];
const markerDoc = migrateSceneDocument({
  format: 'setpiece.scene',
  version: 2,
  name: 'Fisheye Marker Probe',
  assets: {},
  groups: [],
  camera: markerCamera,
  cameras: [{ id: 'camera', name: 'Camera', ...markerCamera }],
  world: {
    ...defaultWorldSection(),
    lighting: { ...defaultWorldSection().lighting, enabled: false },
    shaderPack: { ...defaultWorldSection().shaderPack, enabled: false },
    raytracing: { enabled: false, reflections: false, shadows: false },
  },
  objects: [{
    id: 'marker',
    name: 'Marker',
    kind: 'voxel',
    matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, markerCenter[0], markerCenter[1], markerCenter[2], 1],
    visible: true,
    group: null,
    order: 0,
    voxel: { dimensions: [1, 1, 1], palette: ['#ff00ff'], cells: [{ x: 0, y: 0, z: 0, c: 0 }], cellSize: 1 },
  }],
});
const markerDir = join(process.cwd(), OUT, 'marker');
mkdirSync(markerDir, { recursive: true });
writeFileSync(join(markerDir, 'scene.json'), JSON.stringify(markerDoc, null, 2));

// Low grazing-angle fisheye view of a grass platform with an acacia/glass
// shelter and torch/glowstone cells. Raytraced reflections used to paint full
// voxel-cell colours ("ghost blocks") over the floor near the camera.
const housePalette = [
  'minecraft:grass_block', 'minecraft:dirt', 'minecraft:acacia_log',
  'minecraft:light_blue_stained_glass', 'minecraft:torch', 'minecraft:soul_torch',
  'minecraft:glowstone',
];
const houseDims = [24, 7, 18];
const houseCells = [];
const houseAdd = (x, y, z, c) => houseCells.push({ x, y, z, c });
for (let x = 0; x < houseDims[0]; x += 1) for (let z = 0; z < houseDims[2]; z += 1) {
  houseAdd(x, 0, z, 1);
  houseAdd(x, 1, z, 0);
}
for (let y = 2; y <= 4; y += 1) {
  for (let x = 8; x <= 15; x += 1) { houseAdd(x, y, 6, 2); houseAdd(x, y, 11, 2); }
  for (let z = 7; z <= 10; z += 1) { houseAdd(8, y, z, 2); houseAdd(15, y, z, 2); }
}
for (let x = 8; x <= 15; x += 1) for (let z = 6; z <= 11; z += 1) houseAdd(x, 5, z, 3);
houseAdd(15, 2, 7, 4);
houseAdd(15, 2, 9, 4);
houseAdd(15, 2, 10, 4);
houseAdd(15, 2, 8, 5);
houseAdd(11, 2, 9, 6);
const houseCamera = {
  matrix: invert(lookAt([17, 2.75, 12], [6, 2.55, 9], [0, 1, 0])),
  lens: 'fisheye',
  fov: 60,
  warp: 0.93,
  resolution: [1000, 750],
  orthoHeight: 360,
  cropAspect: false,
  aimFit: false,
};
const houseDoc = migrateSceneDocument({
  format: 'setpiece.scene',
  version: 2,
  name: 'Raytrace Reflection Probe',
  assets: {},
  groups: [],
  camera: houseCamera,
  cameras: [{ id: 'camera', name: 'Camera', ...houseCamera }],
  world: {
    ...defaultWorldSection(),
    lighting: { ...defaultWorldSection().lighting, enabled: false },
    shaderPack: { ...defaultWorldSection().shaderPack, enabled: false },
    raytracing: { enabled: false, reflections: false, shadows: false },
  },
  objects: [{
    id: 'house',
    name: 'House',
    kind: 'voxel',
    matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 12, 3.5, 9, 1],
    visible: true,
    group: null,
    order: 0,
    voxel: { dimensions: houseDims, palette: housePalette, cells: houseCells, cellSize: 1 },
  }],
});
const houseDir = join(process.cwd(), OUT, 'raytrace-house');
mkdirSync(houseDir, { recursive: true });
writeFileSync(join(houseDir, 'scene.json'), JSON.stringify(houseDoc, null, 2));

// --- Browser checks ---------------------------------------------------------

function analyzePng(buffer, predicate) {
  const image = decodePNG(new Uint8Array(buffer));
  let count = 0;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -1;
  let maxY = -1;
  // Canvas region excluding sidebar, top toolbar and bottom overlays/gizmo.
  for (let y = 70; y < 650; y += 1) {
    for (let x = 320; x < 1160; x += 1) {
      const i = (y * image.width + x) * 4;
      const r = image.data[i];
      const g = image.data[i + 1];
      const b = image.data[i + 2];
      if (!predicate(r, g, b)) continue;
      count += 1;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  return { count, minX, minY, maxX, maxY, width: maxX >= minX ? maxX - minX + 1 : 0, height: maxY >= minY ? maxY - minY + 1 : 0 };
}

function diffPngRegion(bufferA, bufferB, box) {
  const a = decodePNG(new Uint8Array(bufferA));
  const b = decodePNG(new Uint8Array(bufferB));
  const x0 = Math.max(0, Math.floor(box.x));
  const y0 = Math.max(0, Math.floor(box.y));
  const x1 = Math.min(Math.min(a.width, b.width), Math.ceil(box.x + box.w));
  const y1 = Math.min(Math.min(a.height, b.height), Math.ceil(box.y + box.h));
  let sum = 0;
  let pixels = 0;
  let over48 = 0;
  let changed = 0;
  let maxDelta = 0;
  for (let y = y0; y < y1; y += 1) {
    for (let x = x0; x < x1; x += 1) {
      const i = (y * a.width + x) * 4;
      const dr = Math.abs(a.data[i] - b.data[i]);
      const dg = Math.abs(a.data[i + 1] - b.data[i + 1]);
      const db = Math.abs(a.data[i + 2] - b.data[i + 2]);
      const delta = (dr + dg + db) / 3;
      sum += delta;
      pixels += 1;
      if (delta > 48) over48 += 1;
      if (delta > 3) changed += 1;
      if (delta > maxDelta) maxDelta = delta;
    }
  }
  return {
    mae: sum / Math.max(1, pixels) / 255,
    over48Pct: over48 / Math.max(1, pixels),
    changedPixels: changed,
    maxDelta,
    pixels,
  };
}

function colorCentroid(buffer, predicate, bounds) {
  const image = decodePNG(new Uint8Array(buffer));
  let count = 0;
  let sumX = 0;
  let sumY = 0;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -1;
  let maxY = -1;
  const x0 = Math.max(0, Math.floor(bounds.x));
  const y0 = Math.max(0, Math.floor(bounds.y));
  const x1 = Math.min(image.width, Math.ceil(bounds.x + bounds.w));
  const y1 = Math.min(image.height, Math.ceil(bounds.y + bounds.h));
  for (let y = y0; y < y1; y += 1) {
    for (let x = x0; x < x1; x += 1) {
      const i = (y * image.width + x) * 4;
      if (!predicate(image.data[i], image.data[i + 1], image.data[i + 2])) continue;
      count += 1;
      sumX += x;
      sumY += y;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  return {
    count,
    center: count ? [sumX / count, sumY / count] : null,
    box: count ? [minX, minY, maxX, maxY] : null,
  };
}

const server = await startWorkspaceServer();
const browser = await launchWebGLBrowser();
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 800 });
  page.on('pageerror', (error) => errors.push(String(error?.stack || error)));
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
  await page.evaluateOnNewDocument(() => {
    Object.defineProperty(navigator, 'webdriver', { get: () => false });
    window.__SETPIECE_HEADLESS__ = true;
  });
  await page.goto(`${server.url}/app/scene.html`, { waitUntil: 'load', timeout: 30_000 });
  await page.waitForFunction('window.__scene3d', { timeout: 30_000 });
  await page.evaluate(async (url) => { await window.__scene3d.loadSceneFromUrl(url); }, `${server.url}/${OUT}/scene/scene.json`);
  await page.select('#renderer-mode', 'webgl2');
  await page.select('#render-style-mode', 'rendered');
  await page.waitForFunction(() => {
    const r = window.__scene3d.measure().render;
    return r?.retained === true;
  }, { timeout: 25_000 });
  await page.evaluate(() => {
    window.__scene3d.setVoxelAnimationPaused(true);
    window.__scene3d.setWorldLighting(false);
    window.__scene3d.setRaytracing(false);
    window.__scene3d.setView(-28, 22, 1);
  });
  await new Promise((resolve) => setTimeout(resolve, 900));

  const baseRender = await page.evaluate(() => window.__scene3d.measure().render);
  metrics.base = { retained: baseRender.retained, draws: baseRender.draws, width: baseRender.width, height: baseRender.height };
  check(baseRender.retained === true && baseRender.draws >= 5,
    `voxel scene renders retained with separate opaque/cutout/translucent groups (${baseRender.draws} draws)`);

  // Transparent blocks under a synthetic pack: gbuffers_water samples depthtex1.
  // Before the depth-copy sampler, WebGL rejected that draw as framebuffer
  // feedback and ice/glass disappeared under BSL/Solas.
  await page.evaluate(async (url) => {
    await window.__scene3d.loadWorldShaderPackFromUrl(url, 'translucent-pack.zip');
  }, `${server.url}/${OUT}/translucent-pack.zip`);
  await new Promise((resolve) => setTimeout(resolve, 1500));
  const packState = await page.evaluate(() => {
    const state = window.__scene3d.worldState();
    return {
      enabled: state.shaderPack.enabled,
      programs: state.shaderPack.info?.programs || [],
      error: state.shaderPack.error || null,
      drawCalls: state.shaderPack.info?.drawCalls || 0,
    };
  });
  metrics.pack = packState;
  check(packState.enabled && packState.programs.includes('gbuffers_water') && !packState.error,
    `synthetic translucent pack builds its water pass (${JSON.stringify(packState.programs)})`);
  const packBuffer = await page.screenshot({ timeout: 30_000 });
  writeFileSync(join(OUT, 'translucent-pack.png'), packBuffer);
  const purple = analyzePng(packBuffer, (r, g, b) => r > 90 && b > 90 && g < Math.min(r, b) * 0.72);
  metrics.purple = purple;
  check(purple.count > 150,
    `gbuffers_water samples depthtex1 without feedback and paints translucent ice (${purple.count} magenta pixels)`);

  // Return to native rendering for camera checks.
  await page.evaluate(() => window.__scene3d.setWorldShaderPackEnabled?.(false));
  await page.evaluate(() => {
    const select = document.querySelector('#world-shader-pack');
    if (select) { select.value = ''; select.dispatchEvent(new Event('change', { bubbles: true })); }
  });
  await new Promise((resolve) => setTimeout(resolve, 500));
  const nativeState = await page.evaluate(() => window.__scene3d.worldState());
  if (nativeState?.shaderPack?.enabled) {
    await page.evaluate(() => window.__scene3d.clearWorldShaderPack?.());
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  await page.evaluate(() => window.__scene3d.setView(-28, 22, 1));
  await new Promise((resolve) => setTimeout(resolve, 500));

  // Sharp camera drag: a voxel scene must never scale its preview below 1.
  const sizesBefore = await page.evaluate(() => {
    const r = window.__scene3d.measure().render;
    return { width: r.width, height: r.height, scale: r.renderScale, canvasW: document.querySelector('#view').width };
  });
  await page.mouse.move(980, 360);
  await page.mouse.down();
  await page.mouse.move(1050, 400, { steps: 4 });
  await new Promise((resolve) => setTimeout(resolve, 140));
  const dragging = await page.evaluate(() => window.__scene3d.measure().render);
  await page.mouse.move(1010, 380, { steps: 2 });
  await new Promise((resolve) => setTimeout(resolve, 140));
  const draggingStill = await page.evaluate(() => window.__scene3d.measure().render);
  await page.mouse.up();
  await new Promise((resolve) => setTimeout(resolve, 350));
  const released = await page.evaluate(() => window.__scene3d.measure().render);
  metrics.drag = {
    dragging: { retained: dragging.retained, scale: dragging.renderScale, quality: dragging.quality, premium: dragging.premiumQuality, width: dragging.width, height: dragging.height },
    still: { retained: draggingStill.retained, scale: draggingStill.renderScale, quality: draggingStill.quality, width: draggingStill.width, height: draggingStill.height },
    released: { retained: released.retained, scale: released.renderScale, quality: released.quality, width: released.width, height: released.height },
  };
  check(dragging.retained === true && dragging.renderScale === 1 && dragging.width === sizesBefore.width && dragging.height === sizesBefore.height,
    `voxel camera drag keeps a full-resolution retained frame (${JSON.stringify(metrics.drag.dragging)})`);
  check(draggingStill.retained === true && draggingStill.renderScale === 1 && draggingStill.width === sizesBefore.width,
    `held voxel drag keeps sharp previewing while the pointer is still (${JSON.stringify(metrics.drag.still)})`);
  check(released.retained === true && released.renderScale === 1 && released.width === sizesBefore.width,
    `voxel release frame is retained at full resolution (${JSON.stringify(metrics.drag.released)})`);

  // Orthographic lens preserves apparent framing and renders the voxel mesh.
  await page.evaluate(() => { window.__scene3d.setView(-28, 22, 1); window.__scene3d.setLens('perspective'); });
  await new Promise((resolve) => setTimeout(resolve, 450));
  const perspectiveBuffer = await page.screenshot({ timeout: 30_000 });
  writeFileSync(join(OUT, 'perspective.png'), perspectiveBuffer);
  const perspectiveBounds = analyzePng(perspectiveBuffer, (r, g, b) => r + g + b > 190);
  await page.evaluate(() => window.__scene3d.setLens('orthographic'));
  await new Promise((resolve) => setTimeout(resolve, 550));
  const orthoRender = await page.evaluate(() => window.__scene3d.measure().render);
  const orthoBuffer = await page.screenshot({ timeout: 30_000 });
  writeFileSync(join(OUT, 'orthographic.png'), orthoBuffer);
  const orthoBounds = analyzePng(orthoBuffer, (r, g, b) => r + g + b > 190);
  metrics.ortho = {
    perspective: perspectiveBounds,
    ortho: orthoBounds,
    render: { retained: orthoRender.retained, draws: orthoRender.draws, fallback: orthoRender.fallback },
  };
  check(orthoRender.retained === true && !orthoRender.fallback && orthoRender.draws >= 5,
    `orthographic voxel scene stays on the retained mesh path (${JSON.stringify(metrics.ortho.render)})`);
  check(orthoBounds.width > perspectiveBounds.width * 0.55 && orthoBounds.width < perspectiveBounds.width * 1.7
    && orthoBounds.height > 80,
    `orthographic switch preserves voxel framing (perspective ${perspectiveBounds.width}x${perspectiveBounds.height}, ortho ${orthoBounds.width}x${orthoBounds.height})`);

  // Fisheye lens uses the retained mesh projection and Home fits its distance.
  await page.evaluate(() => { window.__scene3d.setLens('fisheye'); window.__scene3d.setWarp(0.5); });
  await new Promise((resolve) => setTimeout(resolve, 450));
  await page.click('#home');
  await new Promise((resolve) => setTimeout(resolve, 700));
  const fishState = await page.evaluate(() => ({
    view: window.__scene3d.measure().view,
    render: window.__scene3d.measure().render,
  }));
  const fishBuffer = await page.screenshot({ timeout: 30_000 });
  writeFileSync(join(OUT, 'fisheye.png'), fishBuffer);
  const fishBounds = analyzePng(fishBuffer, (r, g, b) => r + g + b > 190);
  metrics.fisheye = {
    view: { lens: fishState.view.lens, warp: fishState.view.warp, distance: fishState.view.distance },
    render: { retained: fishState.render.retained, draws: fishState.render.draws, fallback: fishState.render.fallback },
    bounds: fishBounds,
  };
  check(fishState.render.retained === true && !fishState.render.fallback && fishState.render.draws >= 5,
    `fisheye voxel scene renders on retained mesh path (${JSON.stringify(metrics.fisheye.render)})`);
  check(fishState.view.lens === 'fisheye' && fishBounds.count > 1200 && fishBounds.width > 120 && fishBounds.height > 70,
    `fisheye Home fits the voxel scene into the viewport (${fishBounds.width}x${fishBounds.height}, ${fishBounds.count} px)`);

  // Camera view with orthographic scene camera also renders retained.
  await page.evaluate(() => {
    window.__scene3d.setLens('perspective');
    window.__scene3d.select('camera');
  });
  await page.evaluate(() => window.__scene3d.setViewMode('camera'));
  await page.evaluate(() => window.__scene3d.setLens('orthographic'));
  await new Promise((resolve) => setTimeout(resolve, 650));
  const cameraViewOrtho = await page.evaluate(() => ({
    lens: window.__scene3d.measure().camera.lens,
    render: window.__scene3d.measure().render,
  }));
  metrics.cameraViewOrtho = {
    lens: cameraViewOrtho.lens,
    retained: cameraViewOrtho.render.retained,
    draws: cameraViewOrtho.render.draws,
    fallback: cameraViewOrtho.render.fallback,
  };
  check(cameraViewOrtho.lens === 'orthographic' && cameraViewOrtho.render.retained === true && !cameraViewOrtho.render.fallback,
    `camera-view orthographic switch keeps the voxel camera rendering (${JSON.stringify(metrics.cameraViewOrtho)})`);
  await page.evaluate(() => { window.__scene3d.setViewMode('orbit'); });

  // Voxel Studio Orbit/Flight control modes, keyboard and gamepad input.
  // Inject a fake controller whose sticks start deflected: the loop must
  // calibrate and stay disarmed until the pad centres, so a connected/stuck
  // gamepad cannot make the default orbit camera fly away on entry.
  await page.evaluate(() => {
    window.__fakeGamepad = {
      connected: true,
      index: 0,
      id: 'Fake Standard Pad',
      mapping: 'standard',
      axes: [1, -1, 0.8, -0.6],
      buttons: Array.from({ length: 16 }, () => ({ pressed: false, touched: false, value: 0 })),
    };
    Object.defineProperty(navigator, 'getGamepads', {
      configurable: true,
      value: () => [window.__fakeGamepad],
    });
  });
  await page.evaluate(() => window.__scene3d.enterVoxelStudio('voxel1'));
  await new Promise((resolve) => setTimeout(resolve, 900));
  const studioEntryView = await page.evaluate(() => window.__scene3d.measure().view);
  await new Promise((resolve) => setTimeout(resolve, 550));
  const studioIdleView = await page.evaluate(() => window.__scene3d.measure().view);
  const studioPadState = await page.evaluate(() => window.__scene3d.voxelStudioState());
  check(studioPadState.gamepadPolling === true && studioPadState.gamepadPads?.[0]?.armed === false,
    `gamepad polling starts disarmed while sticks are off-centre (${JSON.stringify(studioPadState.gamepadPads)})`);
  check(Math.abs(studioEntryView.yaw - studioIdleView.yaw) < 1e-6
    && Math.abs(studioEntryView.pitch - studioIdleView.pitch) < 1e-6
    && Math.abs(studioEntryView.zoom - studioIdleView.zoom) < 1e-6
    && moved(studioEntryView.target, studioIdleView.target) < 1e-6,
  'a deflected gamepad at studio entry cannot drift the orbit camera');
  await page.evaluate(() => { window.__fakeGamepad.axes = [0, 0, 0, 0]; });
  await new Promise((resolve) => setTimeout(resolve, 180));
  const armedState = await page.evaluate(() => window.__scene3d.voxelStudioState());
  check(armedState.gamepadPads?.[0]?.armed === true,
    'gamepad arms after both sticks centre');
  const padOrbitBefore = await page.evaluate(() => window.__scene3d.measure().view);
  await page.evaluate(() => { window.__fakeGamepad.axes = [1, 0, 0, 0]; });
  await new Promise((resolve) => setTimeout(resolve, 260));
  await page.evaluate(() => { window.__fakeGamepad.axes = [0, 0, 0, 0]; });
  await new Promise((resolve) => setTimeout(resolve, 180));
  const padOrbitAfter = await page.evaluate(() => window.__scene3d.measure().view);
  await new Promise((resolve) => setTimeout(resolve, 320));
  const padOrbitSettled = await page.evaluate(() => window.__scene3d.measure().view);
  check(moved(padOrbitBefore.target, padOrbitAfter.target) > 0.15
    && moved(padOrbitAfter.target, padOrbitSettled.target) < 1e-5,
  `centred gamepad pans orbit and stops when the stick returns (${moved(padOrbitBefore.target, padOrbitAfter.target).toFixed(2)} units, settle ${moved(padOrbitAfter.target, padOrbitSettled.target).toFixed(5)})`);
  // Right-drag orbit still works and cannot keep coasting after release.
  const dragBefore = await page.evaluate(() => window.__scene3d.measure().view);
  await page.mouse.move(820, 260);
  await page.mouse.down({ button: 'right' });
  await page.mouse.move(870, 290, { steps: 4 });
  await page.mouse.up({ button: 'right' });
  await new Promise((resolve) => setTimeout(resolve, 180));
  const dragAfter = await page.evaluate(() => window.__scene3d.measure().view);
  await new Promise((resolve) => setTimeout(resolve, 320));
  const dragSettled = await page.evaluate(() => window.__scene3d.measure().view);
  check(Math.abs(dragAfter.yaw - dragBefore.yaw) > 4
    && Math.abs(dragAfter.pitch - dragBefore.pitch) > 2
    && Math.abs(dragAfter.yaw - dragSettled.yaw) < 1e-6
    && Math.abs(dragAfter.pitch - dragSettled.pitch) < 1e-6,
  `Voxel Studio right-drag orbits and stops on release (yaw ${dragBefore.yaw.toFixed(1)} -> ${dragAfter.yaw.toFixed(1)}, settled ${dragSettled.yaw.toFixed(1)})`);
  const studioInitial = await page.evaluate(() => ({
    mode: window.__scene3d.voxelCameraMode(),
    stateMode: window.__scene3d.voxelStudioState().cameraMode,
    buttons: [...document.querySelectorAll('[data-voxel-camera]')].map((button) => ({
      id: button.id, pressed: button.getAttribute('aria-pressed'),
    })),
    hud: document.getElementById('voxel-hud')?.textContent || '',
  }));
  check(studioInitial.mode === 'orbit' && studioInitial.buttons.length === 2
    && studioInitial.buttons.find((button) => button.id === 'voxel-camera-orbit')?.pressed === 'true'
    && studioInitial.buttons.find((button) => button.id === 'voxel-camera-flight')?.pressed === 'false'
    && /RMB orbit/.test(studioInitial.hud),
  `Voxel Studio defaults to Orbit camera with the toggle visible (${JSON.stringify(studioInitial.buttons)})`);
  await page.click('#voxel-camera-flight');
  await new Promise((resolve) => setTimeout(resolve, 250));
  const flightUi = await page.evaluate(() => ({
    mode: window.__scene3d.voxelCameraMode(),
    stored: localStorage.getItem('setpiece.voxelCameraMode'),
    pressed: [...document.querySelectorAll('[data-voxel-camera]')].map((button) => [button.dataset.voxelCamera, button.getAttribute('aria-pressed')]),
    hud: document.getElementById('voxel-hud')?.textContent || '',
  }));
  check(flightUi.mode === 'flight' && flightUi.stored === 'flight'
    && flightUi.pressed.every(([mode, pressed]) => pressed === String(mode === 'flight'))
    && /RMB look/.test(flightUi.hud) && /WASD move/.test(flightUi.hud),
  `Flight toggle updates state, aria-pressed and the HUD hint (${flightUi.hud.slice(0, 72)})`);

  const viewState = () => page.evaluate(() => window.__scene3d.measure().view);
  const eyeOf = (view) => {
    const distance = view.distance / Math.max(1e-6, view.zoom);
    const yaw = view.yaw * Math.PI / 180;
    const pitch = view.pitch * Math.PI / 180;
    return [
      view.target[0] + distance * Math.sin(yaw) * Math.cos(pitch),
      view.target[1] + distance * Math.sin(pitch),
      view.target[2] - distance * Math.cos(yaw) * Math.cos(pitch),
    ];
  };
  const flightBefore = await viewState();
  const flightEyeBefore = eyeOf(flightBefore);
  const gamepadForward = await page.evaluate(() => window.__scene3d.applyVoxelGamepadInput({ lx: 0, ly: -1, rx: 0, ry: 0 }, 0.12));
  const flightAfterMove = await viewState();
  check(gamepadForward === true && moved(flightBefore.target, flightAfterMove.target) > 0.2
    && near(flightBefore.yaw, flightAfterMove.yaw) && near(flightBefore.pitch, flightAfterMove.pitch),
  `controller stick moves the flight camera along its view direction (${moved(flightBefore.target, flightAfterMove.target).toFixed(2)} units)`);
  const beforeLook = await viewState();
  const beforeLookEye = eyeOf(beforeLook);
  await page.evaluate(() => window.__scene3d.applyVoxelGamepadInput({ rx: 1, ry: 0 }, 0.12));
  const afterLook = await viewState();
  const afterLookEye = eyeOf(afterLook);
  check(Math.abs(afterLook.yaw - beforeLook.yaw) > 5 && moved(beforeLookEye, afterLookEye) < 0.01,
    `right stick turns the flight camera in place (yaw ${beforeLook.yaw.toFixed(1)} -> ${afterLook.yaw.toFixed(1)}, eye drift ${moved(beforeLookEye, afterLookEye).toFixed(4)})`);
  const beforeKeyboard = await viewState();
  await page.keyboard.down('w');
  await new Promise((resolve) => setTimeout(resolve, 320));
  await page.keyboard.up('w');
  await new Promise((resolve) => setTimeout(resolve, 80));
  const afterKeyboard = await viewState();
  check(moved(beforeKeyboard.target, afterKeyboard.target) > 0.25,
    `WASD keyboard flight advances the camera (${moved(beforeKeyboard.target, afterKeyboard.target).toFixed(2)} units)`);

  // Flight wheel zoom must be a lens change: the old orbit dolly changed
  // view.zoom, which moved the flight eye toward/away from its target.
  const flightCanvas = await page.evaluate(() => {
    const rect = document.querySelector('#gl-view').getBoundingClientRect();
    return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
  });
  await page.mouse.move(flightCanvas.x, flightCanvas.y);
  const beforeWheel = await viewState();
  const beforeWheelEye = eyeOf(beforeWheel);
  await page.mouse.wheel({ deltaY: -240 });
  await new Promise((resolve) => setTimeout(resolve, 220));
  const afterWheel = await viewState();
  const afterWheelEye = eyeOf(afterWheel);
  check(afterWheel.fov < beforeWheel.fov - 1
    && near(afterWheel.zoom, beforeWheel.zoom)
    && moved(beforeWheelEye, afterWheelEye) < 1e-4
    && moved(beforeWheel.target, afterWheel.target) < 1e-4
    && near(beforeWheel.yaw, afterWheel.yaw) && near(beforeWheel.pitch, afterWheel.pitch),
  `Flight wheel zoom holds the camera still and narrows FOV (fov ${beforeWheel.fov.toFixed(1)} -> ${afterWheel.fov.toFixed(1)}, eye drift ${moved(beforeWheelEye, afterWheelEye).toFixed(5)})`);
  await page.mouse.wheel({ deltaY: 240 });
  await new Promise((resolve) => setTimeout(resolve, 180));
  const zoomedOut = await viewState();
  check(zoomedOut.fov > afterWheel.fov + 1 && Math.abs(zoomedOut.fov - beforeWheel.fov) < 0.5
    && moved(beforeWheelEye, eyeOf(zoomedOut)) < 1e-4,
  `Flight wheel zoom out restores FOV without moving the eye (fov ${afterWheel.fov.toFixed(1)} -> ${zoomedOut.fov.toFixed(1)})`);

  // Controller orbit mode: right stick orbits, left stick pans, trigger zooms.
  await page.click('#voxel-camera-orbit');
  await new Promise((resolve) => setTimeout(resolve, 220));
  const orbitBefore = await viewState();
  await page.evaluate(() => window.__scene3d.applyVoxelGamepadInput({ lx: 0.8, ly: 0, rx: 0.8, ry: 0, rt: 0.7 }, 0.15));
  const orbitAfter = await viewState();
  check(Math.abs(orbitAfter.yaw - orbitBefore.yaw) > 5
    && moved(orbitBefore.target, orbitAfter.target) > 0.2
    && orbitAfter.zoom > orbitBefore.zoom + 0.02,
  `controller orbits, pans and zooms the default camera mode (yaw ${orbitBefore.yaw.toFixed(1)} -> ${orbitAfter.yaw.toFixed(1)}, zoom ${orbitBefore.zoom.toFixed(2)} -> ${orbitAfter.zoom.toFixed(2)})`);
  await page.evaluate(() => window.__scene3d.setVoxelCameraMode('flight'));
  await new Promise((resolve) => setTimeout(resolve, 250));
  await page.screenshot({ path: join(OUT, 'studio-flight.png'), timeout: 30_000 });
  await page.evaluate(() => window.__scene3d.exitVoxelStudio());

  const canvasGeometry = () => page.evaluate(() => {
    const gl = document.querySelector('#gl-view');
    const rect = gl.getBoundingClientRect();
    const measured = window.__scene3d.measure();
    return {
      rect: { x: rect.x, y: rect.y, w: rect.width, h: rect.height },
      backing: { w: gl.width, h: gl.height },
      region: measured.region,
      camera: measured.camera,
      render: measured.render,
    };
  });

  // Cube-map fisheye must agree with engine/src/camera.js projection for an
  // off-axis, translated voxel block (catches face flips/rotations).
  await page.evaluate(async (url) => { await window.__scene3d.loadSceneFromUrl(url); }, `${server.url}/${OUT}/marker/scene.json`);
  await page.select('#renderer-mode', 'webgl2');
  await page.select('#render-style-mode', 'editor');
  await page.evaluate(() => window.__scene3d.setViewMode('camera'));
  await new Promise((resolve) => setTimeout(resolve, 750));
  const markerGeometry = await canvasGeometry();
  const markerBuffer = await page.screenshot({ timeout: 30_000 });
  writeFileSync(join(OUT, 'fisheye-marker.png'), markerBuffer);
  const markerPixels = colorCentroid(
    markerBuffer,
    (r, g, b) => r > 170 && b > 170 && g < 90,
    { x: markerGeometry.rect.x, y: markerGeometry.rect.y, w: markerGeometry.rect.w, h: markerGeometry.rect.h },
  );
  const markerRegionLeft = markerGeometry.rect.x + markerGeometry.region.x * (markerGeometry.rect.w / markerGeometry.backing.w);
  const markerRegionTop = markerGeometry.rect.y
    + (markerGeometry.backing.h - markerGeometry.region.y - markerGeometry.region.h) * (markerGeometry.rect.h / markerGeometry.backing.h);
  const markerView = invert(markerGeometry.camera.matrix);
  const markerViewPoint = transformPoint4(markerView, markerCenter[0], markerCenter[1], markerCenter[2]);
  const markerCamera = createCamera({
    type: 'fisheye',
    view: markerView,
    width: markerGeometry.region.w,
    height: markerGeometry.region.h,
    fov: markerGeometry.camera.fov,
    warp: markerGeometry.camera.warp,
  });
  const markerProjected = markerCamera.projectView(markerViewPoint[0], markerViewPoint[1], markerViewPoint[2]);
  const markerExpected = [markerRegionLeft + markerProjected[0], markerRegionTop + markerProjected[1]];
  const markerError = markerPixels.center
    ? Math.hypot(markerPixels.center[0] - markerExpected[0], markerPixels.center[1] - markerExpected[1])
    : Infinity;
  metrics.fisheyeMarker = {
    count: markerPixels.count,
    rendered: markerPixels.center,
    expected: markerExpected,
    error: markerError,
    region: markerGeometry.region,
  };
  check(markerPixels.count > 30 && markerError < 10,
    `cubemap fisheye places a translated marker block like engine projection (${markerPixels.count} px, error ${markerError.toFixed(2)} px)`);

  // Fisheye camera export must use the same GPU cube-map path as the viewport.
  // Earlier it fell back to the CPU compositor and produced a broken frame.
  const markerExportSize = {
    width: Math.max(1, Math.round(markerGeometry.region.w)),
    height: Math.max(1, Math.round(markerGeometry.region.h)),
  };
  const markerExportResult = await page.evaluate(async ({ width, height }) => {
    const r = await window.__scene3d.exportImage({
      source: 'camera', style: 'editor', width, height, format: 'png', background: 'transparent',
    });
    return { dataUrl: r.dataUrl, acceleration: r.acceleration, error: r.shaderPackError, bytes: r.bytes };
  }, markerExportSize);
  const markerExportBuffer = Buffer.from(markerExportResult.dataUrl.split(',')[1], 'base64');
  writeFileSync(join(OUT, 'fisheye-marker-export.png'), markerExportBuffer);
  const markerExportPixels = colorCentroid(
    markerExportBuffer,
    (r, g, b) => r > 170 && b > 170 && g < 90,
    { x: 0, y: 0, w: markerExportSize.width, h: markerExportSize.height },
  );
  const markerExportError = markerExportPixels.center
    ? Math.hypot(markerExportPixels.center[0] - markerProjected[0], markerExportPixels.center[1] - markerProjected[1])
    : Infinity;
  metrics.fisheyeMarkerExport = {
    count: markerExportPixels.count,
    rendered: markerExportPixels.center,
    expected: markerProjected,
    error: markerExportError,
    acceleration: markerExportResult.acceleration,
  };
  check(markerExportResult.acceleration === 'webgl2'
    && markerExportResult.error === null
    && markerExportPixels.count > 30 && markerExportError < 10,
  `fisheye camera export matches engine projection like the viewport (${markerExportPixels.count} px, error ${markerExportError.toFixed(2)} px)`);

  // Raytraced reflections must stay visible but never paint full-cell coloured
  // ghost blocks over the grazing-angle floor near a fisheye camera.
  await page.evaluate(async (url) => { await window.__scene3d.loadSceneFromUrl(url); }, `${server.url}/${OUT}/raytrace-house/scene.json`);
  await page.select('#renderer-mode', 'webgl2');
  await page.select('#render-style-mode', 'rendered');
  await page.evaluate(() => {
    window.__scene3d.setViewMode('camera');
    window.__scene3d.setWorldLighting(false);
    window.__scene3d.setWorldShaderPackEnabled(false);
    window.__scene3d.setRaytracing({ enabled: true, reflections: false, shadows: false });
  });
  for (let i = 0; i < 25; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 250));
    const layers = await page.evaluate(() => window.__scene3d.voxelTextureState?.()?.layers || 0);
    if (layers > 0) break;
  }
  await new Promise((resolve) => setTimeout(resolve, 800));
  const reflectionGeometry = await canvasGeometry();
  const reflectionBox = {
    x: reflectionGeometry.rect.x + reflectionGeometry.region.x * (reflectionGeometry.rect.w / reflectionGeometry.backing.w),
    y: reflectionGeometry.rect.y
      + (reflectionGeometry.backing.h - reflectionGeometry.region.y - reflectionGeometry.region.h) * (reflectionGeometry.rect.h / reflectionGeometry.backing.h),
    w: reflectionGeometry.region.w * (reflectionGeometry.rect.w / reflectionGeometry.backing.w),
    h: reflectionGeometry.region.h * (reflectionGeometry.rect.h / reflectionGeometry.backing.h),
  };
  const reflectionOff = await page.screenshot({ timeout: 30_000 });
  writeFileSync(join(OUT, 'raytrace-reflections-off.png'), reflectionOff);
  await page.evaluate(() => window.__scene3d.setRaytracing({ enabled: true, reflections: true, shadows: false }));
  await new Promise((resolve) => setTimeout(resolve, 900));
  const reflectionState = await page.evaluate(() => window.__scene3d.worldState().raytracing);
  const reflectionOn = await page.screenshot({ timeout: 30_000 });
  writeFileSync(join(OUT, 'raytrace-reflections-on.png'), reflectionOn);
  const reflectionDiff = diffPngRegion(reflectionOff, reflectionOn, reflectionBox);
  metrics.reflections = {
    info: reflectionState.info,
    diff: reflectionDiff,
    box: reflectionBox,
  };
  check(reflectionState.enabled === true && reflectionState.reflections === true
    && reflectionState.info?.mode === 'webgl2' && reflectionState.info?.volumes >= 1,
  `fisheye voxel raytracing runs through the WebGL2 DDA path (${JSON.stringify(reflectionState.info)})`);
  check(reflectionDiff.changedPixels > 500 && reflectionDiff.mae > 0.0001,
    `raytraced reflections remain visible (MAE ${reflectionDiff.mae.toFixed(4)}, ${reflectionDiff.changedPixels} changed pixels)`);
  check(reflectionDiff.mae < 0.004 && reflectionDiff.over48Pct < 0.006 && reflectionDiff.maxDelta < 40,
    `raytraced reflections stay subtle instead of painting ghost blocks (MAE ${reflectionDiff.mae.toFixed(4)}, max delta ${reflectionDiff.maxDelta.toFixed(1)}, over-48 ${(reflectionDiff.over48Pct * 100).toFixed(2)}%)`);
} catch (error) {
  errors.push(String(error?.stack || error));
} finally {
  await browser.close();
  await server.close();
}

console.log(JSON.stringify({ checks, failures, errors, metrics }, null, 2));
if (failures.length || errors.length) process.exit(1);
