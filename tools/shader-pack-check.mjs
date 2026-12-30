#!/usr/bin/env node
// Shader pack upload / conditional pass / persistence and ray-tracing check.
//
// Uses a checked-in synthetic minimal OptiFine-style archive generated here
// (no third-party shader pack is stored in the repository), drives the real
// file input in the scene editor, verifies the renderer pass chain, saves and
// reloads the project through scene JSON + assets, then exercises the voxel
// probe with lighting and the toggleable WebGL2 ray-tracing pass.

import assert from 'node:assert/strict';
import puppeteer from 'puppeteer';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { strToU8, zipSync } from '../app/vendor/fflate.js';
import { decodePNG } from '../engine/src/png-decode.js';
import { startWorkspaceServer } from './gpu-harness.mjs';
import { invert, lookAt } from '../engine/src/mat4.js';
import { defaultWorldSection, normalizeOptionalSections } from '../engine/src/scene-schema.js';
import { evaluatePackCustomUniforms } from '../engine/src/shader-pack.js';

const OUT = 'out/shader-pack';
mkdirSync(OUT, { recursive: true });
const failures = [];
let assertions = 0;
const check = (condition, message) => {
  assertions += 1;
  if (condition) console.log(`  ok  ${message}`);
  else {
    failures.push(message);
    console.error(` FAIL ${message}`);
  }
};

// 1. Synthetic minimal OptiFine/Iris-style pack: conditional program toggle,
// terrain sampler, deferred tint, final blit.
const minimalFiles = {
  'shaders/lang/en_US.lang': 'Minimal Pack\n',
  'shaders/lib/common.glsl': '#define MINIMAL_EFFECT 1\n',
  'shaders/shaders.properties': [
    '#ifdef MINIMAL_EFFECT',
    'program.deferred.enabled=false',
    'program.deferred1.enabled=true',
    '#else',
    'program.deferred1.enabled=false',
    '#endif',
    '',
    'uniform.float.timeAngle=sunAngle',
    'uniform.float.timeBrightness=max(sin(timeAngle * 6.28318530718), 0.0)',
    'uniform.float.shadowFade=clamp(1.0 - (abs(abs(sunAngle - 0.5) - 0.25) - 0.23) * 100.0, 0.0, 1.0)',
    '',
  ].join('\n'),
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
  'shaders/program/deferred1.glsl': `#ifdef VSH
varying vec2 texcoord;
void main() {
  texcoord = (gl_TextureMatrix[0] * gl_MultiTexCoord0).xy;
  gl_Position = ftransform();
}
#endif
#ifdef FSH
varying vec2 texcoord;
uniform sampler2D colortex0;
/* DRAWBUFFERS:0 */
void main() {
  vec4 c = texture2D(colortex0, texcoord);
  gl_FragData[0] = vec4(c.rgb * vec3(1.06, 1.0, 0.9) + vec3(0.015, 0.01, 0.0), c.a);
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
for (const stage of [
  ['world0', 'gbuffers_terrain', 'gbuffers_terrain.glsl'],
  ['world0', 'deferred1', 'deferred1.glsl'],
  ['world0', 'final', 'final.glsl'],
]) {
  const [world, name, program] = stage;
  minimalFiles[`shaders/${world}/${name}.vsh`] = `#version 120
#define OVERWORLD
#define VSH
#include "/lib/common.glsl"
#include "/program/${program}"
`;
  minimalFiles[`shaders/${world}/${name}.fsh`] = `#version 120
#define OVERWORLD
#define FSH
#include "/lib/common.glsl"
#include "/program/${program}"
`;
}
const zipBytes = zipSync(Object.fromEntries(
  Object.entries(minimalFiles).map(([path, text]) => [path, strToU8(text)]),
));
const zipPath = join(process.cwd(), OUT, 'minimal.zip');
writeFileSync(zipPath, zipBytes);

// 1b. Aux-buffer probe pack: deferred1 writes a known marker into colortex5
// via DRAWBUFFERS:05, composite samples gaux2 and final blits the result.
// Iris/OptiFine alias gaux2 to colortex5; binding whiteTexture instead made
// every water SSR reflection hit pure white regardless of day/night.
const gauxVertex = `#ifdef VSH
varying vec2 texcoord;
void main() {
  texcoord = (gl_TextureMatrix[0] * gl_MultiTexCoord0).xy;
  gl_Position = ftransform();
}
#endif
`;
const gauxFragment = {
  'gbuffers_terrain.glsl': `${gauxVertex}#ifdef FSH
uniform sampler2D texture;
varying vec2 texcoord;
/* DRAWBUFFERS:0 */
void main() {
  gl_FragData[0] = vec4(texture2D(texture, texcoord).rgb, 1.0);
}
#endif
`,
  'deferred1.glsl': `${gauxVertex}#ifdef FSH
varying vec2 texcoord;
/* DRAWBUFFERS:05 */
void main() {
  gl_FragData[0] = vec4(0.0, 0.0, 0.0, 1.0);
  gl_FragData[1] = vec4(0.25, 0.5, 0.75, 1.0);
}
#endif
`,
  'composite.glsl': `${gauxVertex}#ifdef FSH
uniform sampler2D gaux2;
varying vec2 texcoord;
/* DRAWBUFFERS:0 */
void main() {
  gl_FragData[0] = vec4(texture2D(gaux2, texcoord).rgb, 1.0);
}
#endif
`,
  'final.glsl': `${gauxVertex}#ifdef FSH
uniform sampler2D colortex0;
varying vec2 texcoord;
void main() {
  gl_FragColor = vec4(texture2D(colortex0, texcoord).rgb, 1.0);
}
#endif
`,
};
const gauxFiles = {
  'shaders/lang/en_US.lang': 'Gaux Probe\n',
  'shaders/lib/common.glsl': '#define GAUX_PROBE 1\n',
};
for (const [file, fragment] of Object.entries(gauxFragment)) {
  gauxFiles[`shaders/program/${file}`] = fragment;
}
for (const name of ['gbuffers_terrain', 'deferred1', 'composite', 'final']) {
  gauxFiles[`shaders/world0/${name}.vsh`] = `#version 120
#define OVERWORLD
#define VSH
#include "/lib/common.glsl"
#include "/program/${name}.glsl"
`;
  gauxFiles[`shaders/world0/${name}.fsh`] = `#version 120
#define OVERWORLD
#define FSH
#include "/lib/common.glsl"
#include "/program/${name}.glsl"
`;
}
const gauxZip = zipSync(Object.fromEntries(
  Object.entries(gauxFiles).map(([path, text]) => [path, strToU8(text)]),
));
writeFileSync(join(process.cwd(), OUT, 'gaux-probe.zip'), gauxZip);

// 2. Voxel lighting/raytracing probe scene generated from deterministic cells.
const palette = ['minecraft:stone', 'minecraft:glowstone', 'minecraft:lava', 'minecraft:oak_planks'];
const cells = [];
const addCell = (x, y, z, c) => cells.push({ x, y, z, c });
const dims = [9, 6, 9];
for (let x = 0; x < 9; x++) for (let z = 0; z < 9; z++) addCell(x, 0, z, 0);
for (let y = 1; y < 5; y++) {
  addCell(1, y, 1, 0); addCell(7, y, 1, 0);
  addCell(1, y, 7, 3); addCell(7, y, 7, 0);
}
for (let x = 2; x < 7; x++) addCell(x, 1, 1, 0);
addCell(4, 1, 4, 1); addCell(3, 1, 4, 2); addCell(5, 2, 4, 1); addCell(4, 2, 4, 0);
addCell(2, 2, 6, 2); addCell(6, 2, 2, 1);
const cameraMatrix = invert(lookAt([11, 8.5, 13], [0, -0.6, 0], [0, 1, 0]));
const voxelDoc = {
  format: 'setpiece.scene', version: 2, name: 'Voxel Raytrace Probe', assets: {}, groups: [],
  editor: { renderMode: 'rendered' },
  camera: {
    matrix: cameraMatrix, lens: 'perspective', fov: 48, warp: 0,
    resolution: [1280, 720], orthoHeight: 360, cropAspect: true, aimFit: false,
  },
  world: {
    hdri: { background: false, lighting: false },
    lighting: {
      enabled: true, exposure: 1, ambientColor: '#9fb6d4', ambientIntensity: 0.22,
      environmentIntensity: 1, emitterStrength: 4,
      lights: [{
        id: 'sun', name: 'Sun', kind: 'directional', enabled: true,
        color: '#fff1cc', intensity: 1.35, direction: [0.45, 0.82, 0.36],
      }],
    },
    shaderPack: { enabled: false, asset: null, name: null, dimension: 'overworld' },
    raytracing: { enabled: false, reflections: true, shadows: true },
  },
  objects: [{
    id: 'voxel1', name: 'Voxel Probe', kind: 'voxel', matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
    opacity: 1, renderPriority: 0, faceCamera: { x: false, y: false, z: false, mode: 'active' },
    visible: true, group: null, order: 0,
    voxel: { dimensions: dims, palette, cells, cellSize: 1 },
  }],
};
const voxelDir = join(OUT, 'voxel');
mkdirSync(voxelDir, { recursive: true });
writeFileSync(join(voxelDir, 'scene.json'), JSON.stringify(voxelDoc, null, 2));

// Scaled flat-colour scene: exercises worldScale < 1 and pack/engine
// projection alignment without lighting changing colour masks.
const scaledDoc = JSON.parse(JSON.stringify(voxelDoc));
scaledDoc.name = 'Scaled Alignment Probe';
scaledDoc.objects[0].matrix = [4, 0, 0, 0, 0, 4, 0, 0, 0, 0, 4, 0, 0, 0, 0, 1];
scaledDoc.objects[0].voxel.palette = ['#ff00ff', '#00ff00', '#0000ff', '#ffff00'];
scaledDoc.camera.matrix = invert(lookAt([44, 34, 52], [0, -2.4, 0], [0, 1, 0]));
scaledDoc.editor = { renderMode: 'rendered' };
scaledDoc.world.lighting.enabled = false;
scaledDoc.world.hdri.background = false;
mkdirSync(join(OUT, 'scaled'), { recursive: true });
writeFileSync(join(OUT, 'scaled', 'scene.json'), JSON.stringify(scaledDoc, null, 2));

// One glowstone block for the voxel-atlas texture regression.
const glowDoc = {
  format: 'setpiece.scene', version: 2, name: 'Glowstone Probe', assets: {}, groups: [],
  editor: { renderMode: 'rendered' },
  camera: {
    matrix: invert(lookAt([3, 2.4, 3.4], [0, 0, 0], [0, 1, 0])),
    lens: 'perspective', fov: 40, warp: 0, resolution: [1280, 720], orthoHeight: 360,
    cropAspect: true, aimFit: false,
  },
  world: {
    hdri: { background: false, lighting: false },
    lighting: { enabled: false },
    shaderPack: { enabled: false, asset: null, name: null, dimension: 'overworld' },
    raytracing: { enabled: false, reflections: true, shadows: true },
  },
  objects: [{
    id: 'glow1', name: 'Glowstone', kind: 'voxel', matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
    opacity: 1, renderPriority: 0, faceCamera: { x: false, y: false, z: false, mode: 'active' },
    visible: true, group: null, order: 0,
    voxel: { dimensions: [1, 1, 1], palette: ['minecraft:glowstone'], cells: [{ x: 0, y: 0, z: 0, c: 0 }], cellSize: 1 },
  }],
};
mkdirSync(join(OUT, 'glowstone'), { recursive: true });
writeFileSync(join(OUT, 'glowstone', 'scene.json'), JSON.stringify(glowDoc, null, 2));

// Node preflight: defaults are off and schema round-trips both settings.
const defaults = defaultWorldSection();
check(defaults.raytracing.enabled === false, 'raytracing defaults off');
check(defaults.shaderPack.enabled === false, 'shader pack defaults off');
const normalized = normalizeOptionalSections({
  world: {
    shaderPack: { enabled: true, asset: 'asset9', name: 'pack.zip', dimension: 'nether' },
    raytracing: { enabled: true, reflections: false, shadows: true },
  },
}).world;
check(normalized.shaderPack.enabled === true && normalized.shaderPack.dimension === 'nether',
  'world shaderPack settings survive schema normalization');
check(normalized.raytracing.enabled === true && normalized.raytracing.reflections === false
  && normalized.raytracing.shadows === true, 'world raytracing settings survive schema normalization');
check(defaults.dayNight?.time === 6000 && defaults.dayNight?.autoCycle === false
  && defaults.dayNight?.frozen === false && defaults.dayNight?.cycleSeconds === 120,
'day/night defaults to noon, manual scrub, cycle off, 120 s cycle');
const normalizedNight = normalizeOptionalSections({
  world: { dayNight: { time: 25000, autoCycle: true, frozen: true, cycleSeconds: 300 } },
}).world.dayNight;
check(normalizedNight.time === 1000 && normalizedNight.autoCycle === true
  && normalizedNight.frozen === true && normalizedNight.cycleSeconds === 300,
'day/night time wraps to 0..24000 and survives schema normalization');

// BSL/Solas derive day/night uniforms in shaders.properties. Evaluate the
// actual BSL formulas without bundling the pack and require the expected noon,
// sunset, midnight and sunrise values. This also exercises if(), frac(),
// clamp(), abs(), max() and variable declarations in the tiny evaluator.
const bslTimeProperties = {
  'variable.float.tAmin': 'frac(sunAngle - 0.033333333)',
  'variable.float.tAlin': 'if(tAmin < 0.433333333, tAmin * 1.15384615385, tAmin * 0.882352941176 + 0.117647058824)',
  'variable.float.hA': 'if(tAlin > 0.5, 1.0, 0.0)',
  'variable.float.tAfrc': 'frac(tAlin * 2.0)',
  'variable.float.tAfrs': 'tAfrc * tAfrc * (3.0 - 2.0 * tAfrc)',
  'variable.float.tAmix': 'if(hA < 0.5, 0.3, -0.1)',
  'uniform.float.timeAngle': '(tAfrc * (1.0 - tAmix) + tAfrs * tAmix + hA) * 0.5',
  'uniform.float.shadowFade': 'clamp(1.0 - (abs(abs(sunAngle - 0.5) - 0.25) - 0.23) * 100.0, 0.0, 1.0)',
  'uniform.float.timeBrightness': 'max(sin(timeAngle * 6.28318530718), 0.0)',
};
const timeEval = (ticks) => evaluatePackCustomUniforms(bslTimeProperties, { sunAngle: ticks / 24000 }).uniforms;
const evalNoon = timeEval(6000);
const evalSunset = timeEval(12000);
const evalNight = timeEval(18000);
const evalSunrise = timeEval(0);
check(Math.abs(evalNoon.timeAngle - 0.25) < 1e-3 && Math.abs(evalNoon.timeBrightness - 1) < 1e-3
  && evalNoon.shadowFade === 1, 'pack expression evaluator: noon timeAngle 0.25, brightness 1, shadowFade 1');
check(Math.abs(evalSunset.timeAngle - 0.53185) < 1e-3 && evalSunset.timeBrightness < 1e-3
  && evalSunset.shadowFade < 1e-3, 'pack expression evaluator: sunset timeAngle 0.532, brightness 0, shadowFade 0');
check(Math.abs(evalNight.timeAngle - 0.75) < 1e-3 && evalNight.timeBrightness < 1e-3
  && evalNight.shadowFade === 1, 'pack expression evaluator: midnight timeAngle 0.75, brightness 0, shadowFade 1');
check(Math.abs(evalSunrise.timeAngle - 0.96815) < 1e-3 && evalSunrise.timeBrightness < 1e-3,
  'pack expression evaluator: sunrise timeAngle 0.968, brightness 0');

// Block light flags vary per vertex; the texture tile/tint attribute must use
// flat interpolation or the light bits flip the tint per fragment and stripe
// every textured voxel face.
const backendSource = readFileSync('runtime/backend-webgl2.js', 'utf8');
check((backendSource.match(/flat out vec2 v_voxel;/g) || []).length === 2
  && (backendSource.match(/flat in vec2 v_voxel;/g) || []).length === 2,
'voxel texture/tint varyings are flat in both lit and unlit mesh shaders');

const server = await startWorkspaceServer();
const browser = await puppeteer.launch({
  headless: true,
  args: [
    '--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu-sandbox',
    '--enable-unsafe-swiftshader', '--no-proxy-server', '--force-color-profile=srgb',
    '--disable-blink-features=AutomationControlled',
  ],
});
const page = await browser.newPage();
await page.setViewport({ width: 1100, height: 760 });
const errors = [];
page.on('pageerror', (error) => errors.push(String(error?.stack || error)));
page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
await page.evaluateOnNewDocument(() => Object.defineProperty(navigator, 'webdriver', { get: () => false }));

async function waitFor(predicate, timeout = 20_000) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    if (await page.evaluate(predicate)) return true;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return false;
}
async function shot(name) {
  await new Promise((resolve) => setTimeout(resolve, 700));
  const path = join(OUT, `${name}.png`);
  await page.screenshot({ path, timeout: 30_000 });
  return decodePNG(readFileSync(path));
}
function diffImages(a, b) {
  let sum = 0;
  let changed = 0;
  const pixels = Math.floor(a.data.length / 4);
  for (let i = 0; i < a.data.length; i += 4) {
    const delta = Math.abs(a.data[i] - b.data[i])
      + Math.abs(a.data[i + 1] - b.data[i + 1])
      + Math.abs(a.data[i + 2] - b.data[i + 2]);
    sum += delta;
    if (delta > 18) changed += 1;
  }
  return { mae: sum / Math.max(1, pixels) / 3, changedPct: changed / Math.max(1, pixels) };
}

try {
  await page.goto(`${server.url}/app/scene.html`, { waitUntil: 'load', timeout: 30_000 });
  await page.waitForFunction('window.__sceneReady === true || window.__sceneError', { timeout: 30_000 });
  const bootError = await page.evaluate(() => window.__sceneError || null);
  assert.equal(bootError, null, 'scene editor boot');
  await page.select('#renderer-mode', 'webgl2');
  await page.select('#render-style-mode', 'rendered');
  await new Promise((resolve) => setTimeout(resolve, 1200));
  const baseline = await shot('logo-baseline');

  // Real file input upload.
  const worldButton = await page.$('#world-button');
  if (worldButton) await worldButton.click();
  const fileInput = await page.$('#world-shader-pack-file');
  check(Boolean(fileInput), 'world shader pack upload input exists');
  await fileInput.uploadFile(zipPath);
  const uploaded = await waitFor(() => {
    const pack = window.__scene3d.worldState()?.shaderPack;
    return pack?.loaded === true || Boolean(pack?.error);
  }, 30_000);
  await new Promise((resolve) => setTimeout(resolve, 1500));
  const state = await page.evaluate(() => window.__scene3d.worldState());
  check(uploaded && state.shaderPack.loaded === true && !state.shaderPack.error,
    'real file input loads the uploaded pack');
  check(state.shaderPack.enabled === true && state.settings.shaderPack.enabled === true,
    'upload enables the shader pack');
  check(state.shaderPack.name === 'minimal.zip', 'pack asset keeps the uploaded file name');
  const info = state.shaderPack.info || {};
  check(Array.isArray(info.passes) && info.passes.includes('deferred1'),
    'conditional shaders.properties #ifdef enables deferred1');
  check(!info.passes.includes('deferred'),
    'conditional shaders.properties disabled deferred');
  check(info.passes.includes('final'), 'final program runs');
  check(info.drawCalls >= 3 && info.shadowDraws >= 1, 'pack geometry, shadow and fullscreen passes draw');
  const packedShot = await shot('logo-pack');
  const logoDiff = diffImages(baseline, packedShot);
  check(logoDiff.changedPct > 0.001, `custom pack visibly changes the canvas (${logoDiff.changedPct.toFixed(4)})`);
  check(Math.abs((info.timeAngle ?? -1) - 0.25) < 1e-4 && Math.abs((info.timeBrightness ?? -1) - 1) < 1e-4
    && info.timeTicks === 6000 && info.shadowFade === 1,
  'pack receives noon time uniforms from custom shaders.properties expressions');
  const dayNightControls = await page.evaluate(() => ({
    time: Boolean(document.getElementById('world-day-time')),
    cycle: Boolean(document.getElementById('world-day-auto-cycle')),
    freeze: Boolean(document.getElementById('world-day-freeze')),
    seconds: Boolean(document.getElementById('world-day-cycle-seconds')),
    label: document.getElementById('world-day-time-label')?.textContent,
    value: document.getElementById('world-day-time')?.value,
  }));
  check(dayNightControls.time && dayNightControls.cycle && dayNightControls.freeze && dayNightControls.seconds
    && dayNightControls.label === '12:00' && dayNightControls.value === '6000',
  'day/night scrubber, cycle and freeze controls exist with noon defaults');
  await page.evaluate(() => {
    const input = document.getElementById('world-day-time');
    input.value = '18000';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const nightShot = await shot('logo-night');
  const nightState = await page.evaluate(() => ({
    day: window.__scene3d.dayNightState(),
    info: window.__scene3d.worldState().shaderPack.info || {},
    label: document.getElementById('world-day-time-label')?.textContent,
    slider: document.getElementById('world-day-time')?.value,
  }));
  const dayNightDiff = diffImages(packedShot, nightShot);
  check(nightState.day.time === 18000 && nightState.day.label === '00:00' && nightState.label === '00:00'
    && nightState.slider === '18000', 'scrubbing time updates state and the visible clock label');
  check(nightState.info.timeTicks === 18000 && Math.abs(nightState.info.timeAngle - 0.75) < 1e-4
    && nightState.info.timeBrightness < 1e-4 && nightState.info.shadowFade === 1,
  'scrubbing to midnight updates pack time uniforms and shadowFade');
  check(dayNightDiff.changedPct > 0.01, `night sky visibly changes the rendered frame (${dayNightDiff.changedPct.toFixed(4)})`);
  await page.evaluate(() => {
    const input = document.getElementById('world-day-time');
    input.value = '12000';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await new Promise((resolve) => setTimeout(resolve, 500));
  const sunsetInfo = await page.evaluate(() => ({
    day: window.__scene3d.dayNightState(),
    info: window.__scene3d.worldState().shaderPack.info || {},
  }));
  check(sunsetInfo.day.time === 12000 && sunsetInfo.day.label === '18:00'
    && Math.abs(sunsetInfo.info.timeAngle - 0.5) < 1e-4
    && sunsetInfo.info.timeBrightness < 1e-3 && sunsetInfo.info.shadowFade < 1e-3,
  'sunset produces pack timeAngle 0.5, darkness 0 and shadowFade 0');
  // Automatic cycle advances time; Freeze time stops it without disabling the
  // cycle setting. Use the real checkbox events and a 1 s day so the assertion
  // completes quickly.
  await page.evaluate(() => window.__scene3d.setDayNight({ time: 0, autoCycle: false, frozen: false, cycleSeconds: 1 }));
  await page.evaluate(() => document.getElementById('world-day-auto-cycle').click());
  await new Promise((resolve) => setTimeout(resolve, 500));
  const cycling = await page.evaluate(() => ({
    day: window.__scene3d.dayNightState(),
    checked: document.getElementById('world-day-auto-cycle').checked,
    slider: document.getElementById('world-day-time').value,
    label: document.getElementById('world-day-time-label').textContent,
  }));
  check(cycling.checked === true && cycling.day.autoCycle === true && cycling.day.running === true
    && cycling.day.time > 100, 'automatic time cycle advances the clock');
  check(Math.abs(Number(cycling.slider) - cycling.day.time) <= 10
    && cycling.label === cycling.day.label, 'automatic cycle keeps the scrubber and clock label in sync');
  await page.evaluate(() => document.getElementById('world-day-freeze').click());
  const frozenA = await page.evaluate(() => window.__scene3d.dayNightState());
  await new Promise((resolve) => setTimeout(resolve, 400));
  const frozenB = await page.evaluate(() => window.__scene3d.dayNightState());
  check(frozenA.frozen === true && frozenA.running === false && frozenB.frozen === true
    && frozenB.time === frozenA.time, 'Freeze time pauses the automatic cycle');
  await page.evaluate(() => window.__scene3d.setDayNight({ time: 9000, autoCycle: false, frozen: true, cycleSeconds: 300 }));
  await new Promise((resolve) => setTimeout(resolve, 300));
  const dayNightSaved = await page.evaluate(() => window.__scene3d.dayNightState());
  check(dayNightSaved.time === 9000 && dayNightSaved.label === '15:00', 'manual save test time set to 15:00');

  // Save/serialize the project with the pack asset, write files to disk, reload.
  const serialized = await page.evaluate(async () => {
    const { doc, files } = await window.__scene3d.serializeScene({ allAssets: true });
    const encode = (bytes) => {
      let out = '';
      for (let i = 0; i < bytes.length; i += 0x8000) out += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
      return btoa(out);
    };
    return {
      doc,
      files: files.map((file) => ({ src: file.src, size: file.bytes.length, base64: encode(file.bytes) })),
    };
  });
  check(serialized.doc.world.shaderPack.enabled === true && Boolean(serialized.doc.world.shaderPack.asset),
    'scene.json records the shader pack asset and enabled state');
  check(serialized.doc.world.raytracing.enabled === false, 'scene.json keeps ray tracing off by default');
  check(serialized.doc.world.dayNight?.time === 9000
    && serialized.doc.world.dayNight?.autoCycle === false
    && serialized.doc.world.dayNight?.frozen === true
    && serialized.doc.world.dayNight?.cycleSeconds === 300,
  'scene.json records day/night time, cycle, freeze and length');
  const savedAsset = serialized.doc.assets?.[serialized.doc.world.shaderPack.asset];
  check(Boolean(savedAsset?.src), 'shader pack asset has a manifest entry');
  const projectDir = join(OUT, 'project');
  mkdirSync(projectDir, { recursive: true });
  writeFileSync(join(projectDir, 'scene.json'), JSON.stringify(serialized.doc, null, 2));
  for (const file of serialized.files) {
    const target = join(projectDir, file.src);
    mkdirSync(join(target, '..'), { recursive: true });
    writeFileSync(target, Buffer.from(file.base64, 'base64'));
  }
  const savedZip = serialized.files.find((file) => file.src === savedAsset.src);
  check(savedZip?.size === zipBytes.length, 'pack archive bytes are included in project files');
  await page.evaluate(async (url) => {
    await window.__scene3d.loadSceneFromUrl(url);
  }, `${server.url}/${OUT}/project/scene.json`);
  const reloaded = await waitFor(() => window.__scene3d.worldState()?.shaderPack?.loaded === true, 30_000);
  await new Promise((resolve) => setTimeout(resolve, 1200));
  const reloadedState = await page.evaluate(() => window.__scene3d.worldState());
  check(reloaded && reloadedState.shaderPack.enabled === true && reloadedState.shaderPack.name === 'minimal.zip',
    'project reload restores the uploaded pack and enabled state');
  check(!reloadedState.shaderPack.error && reloadedState.shaderPack.info?.passes?.includes('deferred1'),
    'restored pack renders its conditional pass chain');
  check(reloadedState.dayNight?.time === 9000 && reloadedState.dayNight?.frozen === true
    && reloadedState.dayNight?.cycleSeconds === 300 && reloadedState.dayNight?.label === '15:00',
  'project reload restores day/night state and clock label');
  await page.evaluate(() => window.__scene3d.setDayNight({ time: 6000, autoCycle: false, frozen: false, cycleSeconds: 120 }));

  // Voxel lighting + ray tracing.
  await page.evaluate(async (url) => {
    await window.__scene3d.loadSceneFromUrl(url);
  }, `${server.url}/${OUT}/voxel/scene.json`);
  await page.select('#renderer-mode', 'webgl2');
  await page.select('#render-style-mode', 'rendered');
  await new Promise((resolve) => setTimeout(resolve, 1600));
  const voxelDefault = await page.evaluate(() => window.__scene3d.worldState());
  check(voxelDefault.settings.raytracing.enabled === false, 'voxel probe starts with ray tracing off');
  check(voxelDefault.settings.lighting.enabled === true, 'voxel probe starts with lighting enabled');
  const offShot = await shot('voxel-rt-off');

  await page.evaluate(() => window.__scene3d.setRaytracing({ enabled: true, reflections: true, shadows: true }));
  await new Promise((resolve) => setTimeout(resolve, 900));
  const onState = await page.evaluate(() => window.__scene3d.worldState());
  check(onState.raytracing.enabled === true, 'ray tracing state toggles on');
  check(onState.raytracing.info?.enabled === true && onState.raytracing.info?.mode === 'webgl2',
    'WebGL2 ray-tracing pass reports active');
  check(onState.raytracing.info?.volumes >= 1 && onState.raytracing.info?.voxels >= 100,
    'ray tracing uploads the voxel volume');
  check(onState.raytracing.info?.draws >= 1, 'ray tracing runs on voxel draws');
  const onShot = await shot('voxel-rt-on');
  const onDiff = diffImages(offShot, onShot);
  check(onDiff.mae > 0.08, `ray tracing visibly changes the voxel frame (MAE ${onDiff.mae.toFixed(3)})`);

  await page.evaluate(() => window.__scene3d.setRaytracing({ enabled: true, reflections: false, shadows: true }));
  await new Promise((resolve) => setTimeout(resolve, 800));
  const shadowShot = await shot('voxel-rt-shadows');
  const shadowDiff = diffImages(offShot, shadowShot);
  check(shadowDiff.mae > 0.04, `traced shadows change the frame (MAE ${shadowDiff.mae.toFixed(3)})`);

  await page.evaluate(() => window.__scene3d.setRaytracing({ enabled: true, reflections: true, shadows: false }));
  await new Promise((resolve) => setTimeout(resolve, 800));
  const reflectShot = await shot('voxel-rt-reflections');
  const reflectDiff = diffImages(offShot, reflectShot);
  check(reflectDiff.mae > 0.06, `traced reflections change the frame (MAE ${reflectDiff.mae.toFixed(3)})`);
  const modeDiff = diffImages(shadowShot, reflectShot);
  check(modeDiff.mae > 0.04, 'shadow-only and reflection-only modes differ');

  // Lighting toggle: off restores an unlit frame, on returns to the lit one.
  await page.evaluate(() => {
    window.__scene3d.setRaytracing({ enabled: false });
    window.__scene3d.setWorldLighting(false);
  });
  await new Promise((resolve) => setTimeout(resolve, 800));
  const lightingState = await page.evaluate(() => window.__scene3d.worldState());
  check(lightingState.settings.lighting.enabled === false, 'world lighting toggles off');
  check(lightingState.raytracing.info === null, 'ray tracing info clears when disabled');
  const unlitShot = await shot('voxel-unlit');
  const unlitDiff = diffImages(offShot, unlitShot);
  check(unlitDiff.mae > 0.05, `disabling lighting changes the voxel frame (MAE ${unlitDiff.mae.toFixed(3)})`);
  await page.evaluate(() => window.__scene3d.setWorldLighting(true));
  await new Promise((resolve) => setTimeout(resolve, 700));
  const relitShot = await shot('voxel-relit');
  const relitDiff = diffImages(offShot, relitShot);
  check(relitDiff.mae < 0.08, `re-enabling lighting restores the frame (MAE ${relitDiff.mae.toFixed(3)})`);

  // Pack + ray tracing on the voxel scene: both settings coexist without
  // breaking the pack renderer, and the report says the pack owns the frame.
  await page.evaluate(() => window.__scene3d.setRaytracing({ enabled: true, reflections: true, shadows: true }));
  const uploadAgain = await page.evaluate(async () => {
    const response = await fetch('/out/shader-pack/minimal.zip');
    const bytes = new Uint8Array(await response.arrayBuffer());
    const file = new File([bytes], 'minimal.zip', { type: 'application/zip' });
    const transfer = new DataTransfer();
    transfer.items.add(file);
    const input = document.getElementById('world-shader-pack-file');
    input.files = transfer.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
    return bytes.length;
  });
  check(uploadAgain === zipBytes.length, 'upload fixture bytes fetched');
  const packLoadedOnVoxel = await waitFor(() => window.__scene3d.worldState()?.shaderPack?.loaded === true, 30_000);
  await new Promise((resolve) => setTimeout(resolve, 1500));
  const bothState = await page.evaluate(() => window.__scene3d.worldState());
  check(packLoadedOnVoxel && bothState.shaderPack.enabled && !bothState.shaderPack.error,
    'shader pack loads again on the voxel scene');
  check(bothState.raytracing.info?.mode === 'shader-pack',
    'ray tracing + shader pack reports pack ownership instead of failing');
  const bothShot = await shot('voxel-pack-both');
  const bothPixels = Array.from({ length: Math.floor(bothShot.data.length / 4) }, (_, i) => bothShot.data[i * 4] + bothShot.data[i * 4 + 1] + bothShot.data[i * 4 + 2]);
  check(bothPixels.some((value) => value > 60), 'pack + ray tracing frame is not black');

  // Fisheye camera with the pack enabled: the pack runs once per 90-degree
  // cube face and is composited through the lens inverse, so BSL/Solas shading
  // and sky apply to fisheye instead of being bypassed.
  await page.evaluate(() => {
    const ed = window.__scene3d;
    ed.setRaytracing({ enabled: false });
    ed.setDayNight({ time: 6000, autoCycle: false, frozen: false, cycleSeconds: 120 });
    for (const light of ed.worldState().settings.lighting.lights) ed.removeWorldLight(light.id);
  });
  // Enter Camera view first: setLens/setWarp target the Camera lens only while
  // Camera view is active (otherwise they edit the Orbit view lens and Camera
  // stays perspective, which is what the old test accidentally exercised).
  await page.click('[data-view="camera"]');
  await new Promise((resolve) => setTimeout(resolve, 250));
  await page.evaluate(() => {
    const ed = window.__scene3d;
    ed.setLens('fisheye');
    ed.setWarp(0.84);
  });
  await new Promise((resolve) => setTimeout(resolve, 1400));
  const fisheyePack = () => page.evaluate(() => {
    const m = window.__scene3d.measure();
    const info = m.world?.shaderPack?.info || m.renderer?.shaderPack || null;
    return {
      packEnabled: window.__scene3d.worldState().shaderPack.enabled,
      pack: info?.pack || null,
      passes: info?.passes || [],
      width: info?.width ?? null,
      height: info?.height ?? null,
      timeTicks: info?.timeTicks ?? null,
      error: m.world?.shaderPack?.error || m.renderer?.gl?.shaderPackError || null,
    };
  });
  const fisheyeState = await fisheyePack();
  const fisheyeDay = await shot('voxel-fisheye-day');
  await page.evaluate(() => window.__scene3d.setDayNight({ time: 18000, autoCycle: false, frozen: false, cycleSeconds: 120 }));
  await new Promise((resolve) => setTimeout(resolve, 900));
  const fisheyeNight = await shot('voxel-fisheye-night');
  const fisheyeNightInfo = await fisheyePack();
  const fisheyeDiff = diffImages(fisheyeDay, fisheyeNight);
  const meanAll = (image) => {
    let sum = 0;
    for (let i = 0; i < image.data.length; i += 4) sum += image.data[i] + image.data[i + 1] + image.data[i + 2];
    return sum / Math.max(1, image.data.length / 4) / 3;
  };
  const fisheyeDayMean = meanAll(fisheyeDay);
  const fisheyeNightMean = meanAll(fisheyeNight);
  check(fisheyeState.packEnabled && fisheyeState.pack === 'minimal.zip'
    && fisheyeState.passes.includes('deferred1') && fisheyeState.passes.includes('final')
    && fisheyeState.width === fisheyeState.height
    && fisheyeState.width >= 128 && fisheyeState.width <= 1024 && !fisheyeState.error,
  `fisheye camera runs the shader pack per cube face (${fisheyeState.pack}, passes ${fisheyeState.passes.join(',')}, ${fisheyeState.width}px faces)`);
  check(fisheyeNightInfo.timeTicks === 18000
    && fisheyeDiff.mae > 1 && fisheyeDayMean > fisheyeNightMean + 1.5,
  `fisheye pack frame follows day/night scrubbing (ticks ${fisheyeNightInfo.timeTicks}, mean ${fisheyeDayMean.toFixed(1)} vs ${fisheyeNightMean.toFixed(1)}, MAE ${fisheyeDiff.mae.toFixed(2)})`);
  await page.evaluate(() => window.__scene3d.setDayNight({ time: 6000, autoCycle: false, frozen: false, cycleSeconds: 120 }));
  await page.evaluate(() => window.__scene3d.setWorldShaderPackEnabled(false));
  await new Promise((resolve) => setTimeout(resolve, 900));
  const fisheyeNoPack = await shot('voxel-fisheye-nopack');
  const fisheyePackDiff = diffImages(fisheyeDay, fisheyeNoPack);
  check(fisheyePackDiff.mae > 0.2,
    `disabling the pack visibly changes the fisheye frame (MAE ${fisheyePackDiff.mae.toFixed(2)})`);

  // Fisheye export must use the same per-face pack rendering as the viewport.
  const fisheyeExport = async (filename) => {
    const r = await page.evaluate(async () => {
      const out = await window.__scene3d.exportImage({
        source: 'camera', style: 'rendered', width: 256, height: 144,
        format: 'png', background: 'viewport',
      });
      return {
        dataUrl: out.dataUrl, acceleration: out.acceleration, shaderPack: out.shaderPack,
        shaderPackError: out.shaderPackError, dayNightTime: out.dayNightTime,
      };
    });
    const bytes = Buffer.from(r.dataUrl.split(',')[1], 'base64');
    writeFileSync(join(OUT, filename), bytes);
    return { ...r, image: decodePNG(bytes) };
  };
  const fisheyeNoPackExport = await fisheyeExport('voxel-fisheye-export-nopack.png');
  await page.evaluate(() => window.__scene3d.setWorldShaderPackEnabled(true));
  await new Promise((resolve) => setTimeout(resolve, 900));
  const fisheyePackExport = await fisheyeExport('voxel-fisheye-export-pack.png');
  const fisheyeExportDiff = diffImages(fisheyePackExport.image, fisheyeNoPackExport.image);
  check(fisheyePackExport.acceleration === 'webgl2'
    && fisheyePackExport.shaderPack?.pack === 'minimal.zip'
    && fisheyePackExport.shaderPack?.passes?.includes('deferred1')
    && fisheyePackExport.shaderPack?.passes?.includes('final')
    && fisheyePackExport.shaderPackError === null
    && fisheyeNoPackExport.shaderPack === null
    && fisheyeExportDiff.mae > 0.2,
  `fisheye export runs the shader pack like the viewport (${fisheyePackExport.shaderPack?.passes?.join(',')}, pack-vs-none MAE ${fisheyeExportDiff.mae.toFixed(2)})`);
  await page.click('[data-view="orbit"]');
  await page.evaluate(() => {
    window.__scene3d.setLens('perspective');
    window.__scene3d.setWarp(0);
    window.__scene3d.setDayNight({ time: 6000, autoCycle: false, frozen: false, cycleSeconds: 120 });
  });

  // Export must render the enabled pack and its day/night cycle, including an
  // animated PNG sequence whose auto-cycle advances from the current time.
  const exportPackShot = async (time, filename) => {
    await page.evaluate((value) => window.__scene3d.setDayNight({
      time: value, autoCycle: false, frozen: false, cycleSeconds: 120,
    }), time);
    await new Promise((resolve) => setTimeout(resolve, 350));
    const result = await page.evaluate(async () => {
      const r = await window.__scene3d.exportImage({
        source: 'orbit', style: 'rendered', width: 320, height: 240,
        format: 'png', background: 'viewport',
      });
      return {
        dataUrl: r.dataUrl, acceleration: r.acceleration, bytes: r.bytes,
        shaderPack: r.shaderPack, shaderPackError: r.shaderPackError, dayNightTime: r.dayNightTime,
      };
    });
    const bytes = Buffer.from(result.dataUrl.split(',')[1], 'base64');
    writeFileSync(join(OUT, filename), bytes);
    return { ...result, image: decodePNG(bytes) };
  };
  const exportDay = await exportPackShot(6000, 'voxel-export-day.png');
  const exportNight = await exportPackShot(18000, 'voxel-export-night.png');
  check(exportDay.acceleration === 'webgl2' && exportDay.shaderPack?.pack === 'minimal.zip'
    && exportDay.shaderPack?.passes?.includes('deferred1') && exportDay.shaderPack?.passes?.includes('final')
    && exportDay.shaderPack?.timeTicks === 6000 && exportDay.shaderPackError === null
    && exportDay.dayNightTime === 6000,
  `packed voxel export runs the shader pack at the current day/night time (${exportDay.shaderPack?.passes?.join(',')}, ticks ${exportDay.shaderPack?.timeTicks})`);
  const exportDiff = diffImages(exportDay.image, exportNight.image);
  check(exportNight.shaderPack?.timeTicks === 18000 && exportDiff.mae > 1,
    `packed voxel export follows day/night scrubbing (ticks ${exportNight.shaderPack?.timeTicks}, MAE ${exportDiff.mae.toFixed(2)})`);
  const animExport = await page.evaluate(async () => {
    const ed = window.__scene3d;
    ed.setDayNight({ time: 6000, autoCycle: true, frozen: false, cycleSeconds: 2 });
    const r = await ed.exportImage({
      source: 'orbit', style: 'rendered', width: 160, height: 120, format: 'png-sequence',
      background: 'viewport', fps: 2, rangeStart: 0, rangeEnd: 1, motion: 'play',
    });
    ed.setDayNight({ time: 6000, autoCycle: false, frozen: false, cycleSeconds: 120 });
    return {
      acceleration: r.acceleration, frames: r.frames, bytes: r.bytes,
      pack: r.shaderPack?.pack || null, timeTicks: r.shaderPack?.timeTicks ?? null,
      dayNight: r.dayNight,
    };
  });
  check(animExport.acceleration === 'webgl2' && animExport.frames === 2 && animExport.pack === 'minimal.zip'
    && animExport.dayNight?.autoCycle === true
    && Math.abs(animExport.dayNight.startTime - 6000) < 1 && Math.abs(animExport.dayNight.endTime - 12000) < 1
    && animExport.timeTicks === 12000,
  `animated packed export advances the day/night cycle (start ${animExport.dayNight?.startTime?.toFixed(0)}, end ${animExport.dayNight?.endTime?.toFixed(0)}, pack ticks ${animExport.timeTicks})`);
  // Dedicated day/night cycle export: animates a full 24h loop from the
  // authored time even when live auto-cycle is off/frozen, and reports the loop
  // metadata needed for a seamless 6 s loop.
  const dayNightExport = await page.evaluate(async () => {
    const ed = window.__scene3d;
    ed.setDayNight({ time: 6000, autoCycle: false, frozen: true, cycleSeconds: 6 });
    const r = await ed.exportImage({
      source: 'orbit', style: 'rendered', width: 64, height: 48, format: 'png-sequence',
      background: 'viewport', fps: 2, rangeStart: 0, rangeEnd: 6, motion: 'daynight',
    });
    return {
      acceleration: r.acceleration, frames: r.frames, motion: r.motion, pack: r.shaderPack?.pack || null,
      ticks: r.shaderPack?.timeTicks ?? null, dayNight: r.dayNight,
    };
  });
  const nextLoopTick = dayNightExport.dayNight
    ? (dayNightExport.dayNight.endTime + 24000 / dayNightExport.dayNight.loopSeconds / 2) % 24000
    : NaN;
  check(dayNightExport.acceleration === 'webgl2' && dayNightExport.frames === 12
    && dayNightExport.motion === 'daynight' && dayNightExport.pack === 'minimal.zip'
    && dayNightExport.dayNight?.animated === true && dayNightExport.dayNight?.loop === true
    && dayNightExport.dayNight?.loopSeconds === 6 && dayNightExport.dayNight?.cleanLoop === true
    && Math.abs(dayNightExport.dayNight.startTime - 6000) < 1
    && Math.abs(dayNightExport.dayNight.endTime - 4000) < 1
    && Math.abs(nextLoopTick - dayNightExport.dayNight.startTime) < 1
    && dayNightExport.ticks === 4000,
  `day/night export motion loops a full 6 s day from the authored time (${dayNightExport.frames} frames, ticks ${dayNightExport.ticks}, loop ${dayNightExport.dayNight?.cleanLoop})`);
  // Export dialog preselects the day/night cycle motion and its 6 s range when
  // the project's auto-cycle is enabled.
  await page.evaluate(() => window.__scene3d.setDayNight({ time: 6000, autoCycle: true, frozen: false, cycleSeconds: 6 }));
  await page.click('#export-open');
  await page.select('#export-format', 'png-sequence');
  await new Promise((resolve) => setTimeout(resolve, 150));
  const dayNightExportUI = await page.evaluate(() => {
    const motion = document.getElementById('export-motion');
    const rangeStart = document.getElementById('export-range-start');
    const rangeEnd = document.getElementById('export-range-end');
    const selected = motion?.selectedOptions?.[0];
    return {
      value: motion?.value || null,
      label: selected?.textContent || null,
      hasOption: [...(motion?.options || [])].some((option) => option.value === 'daynight'),
      rangeStart: rangeStart?.value || null,
      rangeEnd: rangeEnd?.value || null,
      meta: document.getElementById('export-meta')?.textContent || null,
    };
  });
  await page.click('#export-cancel');
  check(dayNightExportUI.hasOption && dayNightExportUI.value === 'daynight'
    && /6s loop/.test(dayNightExportUI.label || '')
    && dayNightExportUI.rangeStart === '0' && dayNightExportUI.rangeEnd === '6'
    && /180 frames at 30 fps/.test(dayNightExportUI.meta || ''),
  `export dialog offers the day/night cycle and defaults to its 6 s loop (${dayNightExportUI.label}, ${dayNightExportUI.rangeStart}-${dayNightExportUI.rangeEnd}s, ${dayNightExportUI.meta})`);
  await page.evaluate(() => window.__scene3d.setDayNight({ time: 6000, autoCycle: false, frozen: false, cycleSeconds: 120 }));

  // gaux2 aliases colortex5 (the Iris aux buffer deferred1 writes as the
  // reflection image that gbuffers_water SSR samples). The probe pack writes a
  // (0.25, 0.5, 0.75) marker into colortex5 and a composite pass blits gaux2;
  // binding whiteTexture returned pure white instead of the marker.
  await page.evaluate(async () => {
    await window.__scene3d.loadWorldShaderPackFromUrl('/out/shader-pack/gaux-probe.zip', 'gaux-probe.zip');
  });
  await waitFor(() => {
    const pack = window.__scene3d.worldState()?.shaderPack;
    return pack?.loaded === true && pack?.name === 'gaux-probe.zip' && pack?.enabled === true;
  }, 15_000);
  const gauxProbe = await page.evaluate(async () => {
    const r = await window.__scene3d.exportImage({
      source: 'orbit', style: 'rendered', width: 64, height: 64,
      format: 'png', background: 'transparent',
    });
    return {
      dataUrl: r.dataUrl, acceleration: r.acceleration,
      shaderPack: r.shaderPack, shaderPackError: r.shaderPackError,
    };
  });
  const gauxImage = decodePNG(Buffer.from(gauxProbe.dataUrl.split(',')[1], 'base64'));
  const gauxSum = [0, 0, 0];
  let gauxCount = 0;
  for (let i = 0; i < gauxImage.data.length; i += 4) {
    gauxSum[0] += gauxImage.data[i];
    gauxSum[1] += gauxImage.data[i + 1];
    gauxSum[2] += gauxImage.data[i + 2];
    gauxCount += 1;
  }
  const gauxMean = gauxSum.map((sum) => sum / Math.max(1, gauxCount));
  check(gauxProbe.acceleration === 'webgl2' && gauxProbe.shaderPack?.pack === 'gaux-probe.zip'
    && !gauxProbe.shaderPackError
    && Math.abs(gauxMean[0] - 64) < 6 && Math.abs(gauxMean[1] - 128) < 6 && Math.abs(gauxMean[2] - 191) < 6,
  `gaux2 samples the colortex5 aux buffer instead of whiteTexture (mean ${gauxMean.map((v) => v.toFixed(0)).join(',')})`);
  await page.evaluate(() => window.__scene3d.setWorldShaderPackEnabled(false));

  // --- Projection alignment: pack output must match the engine camera exactly
  // (worldScale < 1). A vertical-FOV projection here rendered packs at
  // 1/aspect scale, so clicks in Voxel Studio hit a different block.
  await page.evaluate(async (url) => {
    await window.__scene3d.loadSceneFromUrl(url);
  }, `${server.url}/${OUT}/scaled/scene.json`);
  await page.select('#renderer-mode', 'webgl2');
  await page.select('#render-style-mode', 'rendered');
  await new Promise((resolve) => setTimeout(resolve, 1400));
  const alignNormal = await shot('align-normal');
  await page.evaluate(async () => {
    await window.__scene3d.loadWorldShaderPackFromUrl('/out/shader-pack/minimal.zip', 'minimal.zip');
  });
  await new Promise((resolve) => setTimeout(resolve, 1800));
  const alignInfo = await page.evaluate(() => window.__scene3d.worldState().shaderPack.info);
  const alignPack = await shot('align-pack');
  const greenBounds = (image) => {
    let minX = Infinity; let minY = Infinity; let maxX = -1; let maxY = -1;
    let count = 0; let sx = 0; let sy = 0;
    for (let y = 60; y < 760; y++) {
      for (let x = 310; x < 1020; x++) {
        const i = (y * image.width + x) * 4;
        const r = image.data[i]; const g = image.data[i + 1]; const b = image.data[i + 2];
        if (g > 140 && g > r * 1.5 && g > b * 1.5) {
          minX = Math.min(minX, x); minY = Math.min(minY, y);
          maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
          count += 1; sx += x; sy += y;
        }
      }
    }
    return { minX, minY, maxX, maxY, count, cx: sx / Math.max(1, count), cy: sy / Math.max(1, count) };
  };
  const normalMask = greenBounds(alignNormal);
  const packMask = greenBounds(alignPack);
  check(alignInfo?.worldScale < 0.9, `scaled scene exercises pack worldScale (${alignInfo?.worldScale})`);
  check(normalMask.count > 500 && packMask.count > 500
    && Math.abs(normalMask.cx - packMask.cx) < 1
    && Math.abs(normalMask.cy - packMask.cy) < 1
    && Math.abs(normalMask.minX - packMask.minX) <= 1
    && Math.abs(normalMask.maxY - packMask.maxY) <= 1
    && Math.abs(normalMask.count - packMask.count) / Math.max(1, normalMask.count) < 0.01,
  `pack projection matches engine camera at worldScale < 1 (${JSON.stringify({ normal: normalMask, pack: packMask })})`);
  await page.evaluate(() => window.__scene3d.setWorldShaderPackEnabled(false));

  // --- Pack voxel atlas: a textured glowstone cube must show its bright veins
  // and dark texture pixels through the translated pack, not a flat fill.
  await page.evaluate(async (url) => {
    await window.__scene3d.loadSceneFromUrl(url);
  }, `${server.url}/${OUT}/glowstone/scene.json`);
  await page.select('#renderer-mode', 'webgl2');
  await page.select('#render-style-mode', 'rendered');
  await waitFor(() => (window.__scene3d.voxelTextureState?.()?.layers || 0) > 0, 15_000);
  await new Promise((resolve) => setTimeout(resolve, 700));
  await page.evaluate(async () => {
    await window.__scene3d.loadWorldShaderPackFromUrl('/out/shader-pack/minimal.zip', 'minimal.zip');
  });
  await new Promise((resolve) => setTimeout(resolve, 1600));
  const glowShot = await shot('glowstone-pack');
  let yellowPixels = 0; let darkVeinPixels = 0;
  for (let y = 80; y < 720; y++) {
    for (let x = 320; x < 1000; x++) {
      const i = (y * glowShot.width + x) * 4;
      const r = glowShot.data[i]; const g = glowShot.data[i + 1]; const b = glowShot.data[i + 2];
      if (r > 185 && g > 160 && b < 205 && r > b + 30) yellowPixels += 1;
      if (r < 110 && g < 80 && b < 65 && r > g) darkVeinPixels += 1;
    }
  }
  check(yellowPixels > 150 && darkVeinPixels > 50,
    `translated pack samples the voxel texture atlas (${JSON.stringify({ yellowPixels, darkVeinPixels })})`);
  await page.evaluate(() => window.__scene3d.setWorldShaderPackEnabled(false));

  // --- Voxel Studio placement under pack + ray tracing must target the same
  // cell as the unassisted editor at the same click pixel.
  const cellsOf = async () => page.evaluate(async () => {
    const snap = await window.__scene3d.sceneSnapshot();
    const doc = snap.doc || snap;
    return doc.objects.find((object) => object.id === 'voxel1').voxel.cells.map((c) => `${c.x},${c.y},${c.z},${c.c}`);
  });
  const disableRules = () => page.evaluate(() => {
    const rules = { flowingWater: false, flowingLava: false, grassToDirt: false, infiniteWater: false, blockConnections: false, animations: false };
    if (window.__scene3d.voxelStudioState().active) window.__scene3d.setVoxelRules(rules);
  });
  const placeOnce = async (withPack) => {
    await page.evaluate(() => {
      if (window.__scene3d.voxelStudioState().active) window.__scene3d.exitVoxelStudio();
    });
    await new Promise((resolve) => setTimeout(resolve, 300));
    await page.evaluate(async (url) => { await window.__scene3d.loadSceneFromUrl(url); }, `${server.url}/${OUT}/voxel/scene.json`);
    await page.select('#renderer-mode', 'webgl2');
    await page.select('#render-style-mode', 'editor');
    await new Promise((resolve) => setTimeout(resolve, 800));
    await page.evaluate(() => {
      window.__scene3d.setVoxelRules({ flowingWater: false, flowingLava: false, grassToDirt: false, infiniteWater: false, blockConnections: false, animations: false }, 'voxel1');
      window.__scene3d.enterVoxelStudio('voxel1');
    });
    await new Promise((resolve) => setTimeout(resolve, 1700));
    await waitFor(() => (window.__scene3d.voxelTextureState?.()?.layers || 0) > 0, 15_000).catch(() => {});
    if (withPack) {
      await page.evaluate(async () => {
        await window.__scene3d.loadWorldShaderPackFromUrl('/out/shader-pack/minimal.zip', 'minimal.zip');
        window.__scene3d.setRaytracing({ enabled: true, reflections: true, shadows: true });
        window.__scene3d.setRenderMode('rendered');
      });
      await new Promise((resolve) => setTimeout(resolve, 1600));
    } else {
      await page.evaluate(() => window.__scene3d.setRenderMode('editor'));
    }
    await disableRules();
    await page.evaluate(() => {
      const ed = window.__scene3d;
      ed.voxelStudioSetTool('brush');
      ed.voxelStudioSetShape('cube');
      ed.voxelStudioSetBlock('minecraft:stone');
      ed.voxelStudioSetOptions({
        brushMode: 'place', brushShape: 'cube', brushRadius: 0,
        brushPlacement: 'single', brushSpeed: 5, mirror: { x: false, y: false, z: false },
      });
    });
    await new Promise((resolve) => setTimeout(resolve, 500));
    const before = await cellsOf();
    await page.mouse.move(700, 430);
    await new Promise((resolve) => setTimeout(resolve, 150));
    await page.mouse.down();
    await new Promise((resolve) => setTimeout(resolve, 35));
    await page.mouse.up();
    await new Promise((resolve) => setTimeout(resolve, 550));
    const after = await cellsOf();
    return after.filter((cell) => !before.includes(cell));
  };
  const editorPlaced = await placeOnce(false);
  const packedPlaced = await placeOnce(true);
  check(editorPlaced.length === 1 && packedPlaced.length === 1
    && editorPlaced[0] === packedPlaced[0],
  `pack + ray tracing places the same block cell as the editor (${JSON.stringify({ editorPlaced, packedPlaced })})`);
  check(errors.length === 0, `no page errors (${errors.length})`);
} finally {
  await browser.close();
  await server.close();
}

const report = { assertions, failures };
writeFileSync(join(OUT, 'report.json'), JSON.stringify(report, null, 2));
console.log(`${assertions} shader-pack/raytracing assertions attempted, ${failures.length} failed`);
if (failures.length) {
  for (const failure of failures) console.error(` - ${failure}`);
  process.exitCode = 1;
}
