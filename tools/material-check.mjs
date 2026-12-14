#!/usr/bin/env node
// Map material checks (phase A5).
//
// Node pins the shared material formula and the CPU oracle. The browser drives
// the real scene editor: a cube gets a checker material, CPU and retained
// WebGL2 are rendered at scale 1 and 2, the screenshots are compared, and the
// inspector controls are exercised directly.

import puppeteer from 'puppeteer';
import { mkdir, readFile } from 'node:fs/promises';
import { writeFileSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { buildBoxMesh, evaluateMaterial } from '../engine/src/material.js';
import { renderMaterialMesh } from '../engine/src/raster/material.js';
import { createCamera } from '../engine/src/camera.js';
import { decodePNG } from '../engine/src/png-decode.js';
import * as M4 from '../engine/src/mat4.js';

const failures = [];
const assert = (condition, message) => {
  if (!condition) failures.push(message);
};
const near = (a, b, tolerance = 1e-6) => Math.abs(a - b) <= tolerance;

const material = {
  id: 'material1',
  name: 'Checker',
  kind: 'checker',
  preset: 'checker',
  tileSize: 100,
  rotation: 0,
  colorA: '#5b8cff',
  colorB: '#1b2430',
  accent: '#ffb347',
};

// Material is world-space: two tiles reproduce the colour and one tile flips
// the checker parity.
const sampleTop = evaluateMaterial(material, [10, 0, 20], [0, 1, 0]);
const shiftedTop = evaluateMaterial(material, [210, 0, 20], [0, 1, 0]);
const oneTile = evaluateMaterial(material, [110, 0, 20], [0, 1, 0]);
assert(sampleTop.every((value, index) => near(value, shiftedTop[index])),
  'checker repeats on two world tiles');
assert(!sampleTop.every((value, index) => near(value, oneTile[index])),
  'checker flips parity on one world tile');
const gridMaterial = { ...material, preset: 'grid' };
const line = evaluateMaterial(gridMaterial, [0, 0, 25], [0, 1, 0]);
const cell = evaluateMaterial(gridMaterial, [50, 0, 25], [0, 1, 0]);
assert(!line.every((value, index) => near(value, cell[index])), 'grid preset paints tile lines');
const rotated = evaluateMaterial({ ...material, rotation: 90 }, [25, 0, 75], [0, 1, 0]);
const unrotated = evaluateMaterial(material, [25, 0, 75], [0, 1, 0]);
assert(!rotated.every((value, index) => near(value, unrotated[index])), 'rotation changes the projected tile');

// The box mesh carries normals and UVs and its extents follow object size.
const mesh100 = buildBoxMesh([100, 100, 100]);
const mesh200 = buildBoxMesh([200, 100, 100]);
assert(mesh100.positions.length === 108, `box has 36 triangle-list vertices (${mesh100.positions.length / 3})`);
assert(mesh100.normals?.length === 108 && mesh100.uvs?.length === 72, 'box carries normal and uv attributes');
let ext100 = 0;
let ext200 = 0;
for (const value of mesh100.positions) ext100 = Math.max(ext100, Math.abs(value));
for (const value of mesh200.positions) ext200 = Math.max(ext200, Math.abs(value));
assert(near(ext100, 50) && near(ext200, 100), `box extents ${ext100} / ${ext200}`);

// CPU oracle: world position fixes tile size, so a doubled box spans twice as
// many checker boundaries. The box is offset from the tile origin so a
// scale-following material would not produce the same count.
function orthoCamera() {
  return createCamera({
    type: 'orthographic',
    view: M4.lookAt([0, 0, -500], [0, 0, 0], [0, 1, 0]),
    width: 500,
    height: 240,
    scale: 2,
  });
}
function checkerTransitions(size) {
  const mesh = buildBoxMesh(size);
  const result = renderMaterialMesh(mesh, {
    material,
    world: M4.translate(25, 0, 0),
    camera: orthoCamera(),
    width: 500,
    height: 240,
  });
  const y = 120;
  let previous = null;
  let transitions = 0;
  for (let x = 0; x < 500; x++) {
    const offset = (y * 500 + x) * 4;
    if (result.data[offset + 3] === 0) continue;
    const cls = result.data[offset] < 80 ? 0 : 1;
    if (previous !== null && cls !== previous) transitions += 1;
    previous = cls;
  }
  return { transitions, nonEmpty: previous !== null, result };
}
const raster100 = checkerTransitions([100, 100, 100]);
const raster200 = checkerTransitions([200, 100, 100]);
assert(raster100.nonEmpty && raster200.nonEmpty, 'CPU material raster drew the box');
assert(raster200.transitions > raster100.transitions,
  `doubled box keeps world tile size (${raster100.transitions} -> ${raster200.transitions})`);
const again = renderMaterialMesh(mesh100, {
  material,
  world: M4.translate(25, 0, 0),
  camera: orthoCamera(),
  width: 500,
  height: 240,
});
let same = again.data.length === raster100.result.data.length;
for (let index = 0; same && index < again.data.length; index++) {
  if (again.data[index] !== raster100.result.data[index]) same = false;
}
assert(same, 'CPU material raster is deterministic');

// --- browser parity --------------------------------------------------------
const OUT = 'out/material-check';
const root = process.cwd();
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};
await mkdir(OUT, { recursive: true });

function ssimMae(a, b) {
  const width = Math.min(a.width, b.width);
  const height = Math.min(a.height, b.height);
  let absolute = 0;
  let total = 0;
  let over48 = 0;
  let ssimSum = 0;
  let blocks = 0;
  const block = 16;
  const luma = (image, x, y) => {
    const offset = (y * image.width + x) * 4;
    return 0.2126 * image.data[offset] + 0.7152 * image.data[offset + 1] + 0.0722 * image.data[offset + 2];
  };
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const offsetA = (y * a.width + x) * 4;
      const offsetB = (y * b.width + x) * 4;
      let maxDelta = 0;
      for (let channel = 0; channel < 4; channel++) {
        const delta = Math.abs(a.data[offsetA + channel] - b.data[offsetB + channel]);
        absolute += delta;
        total += 1;
        if (channel < 3) maxDelta = Math.max(maxDelta, delta);
      }
      if (maxDelta > 48) over48 += 1;
    }
  }
  const c1 = (0.01 * 255) ** 2;
  const c2 = (0.03 * 255) ** 2;
  for (let by = 0; by + block <= height; by += block) {
    for (let bx = 0; bx + block <= width; bx += block) {
      let ma = 0;
      let mb = 0;
      const valuesA = [];
      const valuesB = [];
      for (let y = by; y < by + block; y++) {
        for (let x = bx; x < bx + block; x++) {
          const va = luma(a, x, y);
          const vb = luma(b, x, y);
          valuesA.push(va);
          valuesB.push(vb);
          ma += va;
          mb += vb;
        }
      }
      const count = block * block;
      ma /= count;
      mb /= count;
      let va = 0;
      let vb = 0;
      let cov = 0;
      for (let index = 0; index < count; index++) {
        const da = valuesA[index] - ma;
        const db = valuesB[index] - mb;
        va += da * da;
        vb += db * db;
        cov += da * db;
      }
      va /= count;
      vb /= count;
      cov /= count;
      const ssim = ((2 * ma * mb + c1) * (2 * cov + c2))
        / ((ma * ma + mb * mb + c1) * (va + vb + c2));
      ssimSum += ssim;
      blocks += 1;
    }
  }
  return {
    ssim: blocks ? ssimSum / blocks : 0,
    mae: absolute / total,
    over48: over48 / (width * height),
  };
}

const browser = await puppeteer.launch({
  headless: true,
  protocolTimeout: 40_000,
  args: [
    '--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu-sandbox',
    '--enable-unsafe-swiftshader', '--no-proxy-server', '--force-color-profile=srgb',
  ],
});
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 800 });
  const errors = [];
  page.on('pageerror', (error) => errors.push(String(error?.stack || error)));
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
  await page.evaluateOnNewDocument(() => { window.__SETPIECE_HEADLESS__ = true; });
  await page.setRequestInterception(true);
  page.on('request', async (request) => {
    const url = new URL(request.url());
    if (url.hostname !== 'viewer.local') return request.abort();
    const path = decodeURIComponent(url.pathname);
    const full = normalize(join(root, path));
    if (!full.startsWith(root)) return request.abort();
    try {
      request.respond({
        status: 200,
        contentType: TYPES[extname(full)] || 'application/octet-stream',
        body: await readFile(full),
      });
    } catch {
      request.respond({ status: 404, body: 'not found' });
    }
  });
  await page.goto('http://viewer.local/app/scene.html', { waitUntil: 'load', timeout: 30_000 });
  await page.waitForFunction('window.__sceneReady === true || window.__viewerError', { timeout: 30_000 });

  const clipRect = await page.evaluate(async () => {
    const editor = window.__scene3d;
    await editor.setRenderStyleMode('editor');
    for (const object of editor.measure().objects) editor.remove(object.id);
    const cube = editor.addCube();
    editor.setMapMaterial(cube.id, { preset: 'checker', tileSize: 100, rotation: 0 });
    editor.select(null);
    editor.setRendererMode('cpu');
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const rect = document.getElementById('view').getBoundingClientRect();
    return {
      id: cube.id,
      x: Math.round(rect.x),
      y: Math.round(rect.y),
      width: Math.round(rect.width),
      height: Math.round(rect.height),
    };
  });

  // Capture the canvases in one render frame, not the page: the desynchronized
  // #view underlay can miss its front buffer in a headless screenshot once a
  // WebGL canvas is stacked above it.
  const capture = async (name, mode) => {
    const path = join(OUT, name);
    const dataUrl = await page.evaluate(async (id, expectedMode) => {
      const editor = window.__scene3d;
      const current = editor.mapMaterial(id);
      // Touch the same material again so a fresh full render is queued and our
      // rAF callback runs after the render loop's callback in the same frame.
      editor.setMapMaterial(id, { id: current.id });
      return new Promise((resolve) => requestAnimationFrame(() => {
        const view = document.getElementById('view');
        const shot = document.createElement('canvas');
        shot.width = view.width;
        shot.height = view.height;
        const context = shot.getContext('2d');
        context.drawImage(view, 0, 0);
        if (expectedMode === 'webgl2') {
          context.drawImage(document.getElementById('gl-view'), 0, 0);
          const overlay = document.getElementById('overlay-view');
          if (overlay && !overlay.hidden) context.drawImage(overlay, 0, 0);
        }
        resolve(shot.toDataURL('image/png'));
      }));
    }, clipRect.id, mode);
    writeFileSync(path, Buffer.from(dataUrl.split(',')[1], 'base64'));
    return decodePNG(Buffer.from(dataUrl.split(',')[1], 'base64'));
  };
  const waitMode = async (mode) => {
    await page.waitForFunction((expected) => {
      const measured = window.__scene3d.measure();
      if (measured.renderer?.effective !== expected) return false;
      if (expected === 'cpu') return true;
      return measured.render?.retained === true;
    }, { timeout: 20_000 }, mode);
    await new Promise((resolve) => setTimeout(resolve, 120));
  };

  await waitMode('cpu');
  const cpu1 = await capture('cpu-scale1.png', 'cpu');
  await page.evaluate(() => window.__scene3d.setRendererMode('webgl2'));
  await waitMode('webgl2');
  const gl1 = await capture('webgl2-scale1.png', 'webgl2');
  const parity1 = ssimMae(cpu1, gl1);
  assert(parity1.ssim > 0.95, `scale 1 CPU/WebGL2 SSIM ${parity1.ssim.toFixed(4)}`);
  assert(parity1.mae < 12, `scale 1 CPU/WebGL2 MAE ${parity1.mae.toFixed(2)}`);

  // Rescale the cube; the material tile stays 100 world units.
  await page.evaluate((id) => {
    window.__scene3d.setTransform(id, { scale: [2, 2, 2] });
    window.__scene3d.setRendererMode('webgl2');
  }, clipRect.id);
  await waitMode('webgl2');
  const gl2 = await capture('webgl2-scale2.png', 'webgl2');
  await page.evaluate(() => window.__scene3d.setRendererMode('cpu'));
  await waitMode('cpu');
  const cpu2 = await capture('cpu-scale2.png', 'cpu');
  const parity2 = ssimMae(cpu2, gl2);
  assert(parity2.ssim > 0.95, `scale 2 CPU/WebGL2 SSIM ${parity2.ssim.toFixed(4)}`);
  assert(parity2.mae < 12, `scale 2 CPU/WebGL2 MAE ${parity2.mae.toFixed(2)}`);
  const materialAfterScale = await page.evaluate((id) => window.__scene3d.mapMaterial(id), clipRect.id);
  assert(materialAfterScale?.tileSize === 100, 'rescale keeps tileSize at 100 world units');
  const diff = ssimMae(gl1, gl2);
  assert(diff.mae > 1, 'rescaled material changes the rendered surface');

  // Real inspector controls: pick a new grid material and change its tile size.
  const ui = await page.evaluate(async (id) => {
    const editor = window.__scene3d;
    editor.select(id);
    await new Promise((resolve) => requestAnimationFrame(resolve));
    const select = document.getElementById('map-material');
    const rowVisible = !document.getElementById('map-material-row').hidden;
    select.value = 'new:grid';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    const size = document.getElementById('map-material-size');
    size.value = '50';
    size.dispatchEvent(new Event('change', { bubbles: true }));
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return {
      rowVisible,
      material: editor.mapMaterial(id),
      options: [...select.options].map((option) => option.value),
    };
  }, clipRect.id);
  assert(ui.rowVisible, 'map material row appears for a cube');
  assert(ui.material?.preset === 'grid', `inspector selects grid material (${ui.material?.preset})`);
  assert(ui.material?.tileSize === 50, `inspector edits tile size (${ui.material?.tileSize})`);
  await page.screenshot({ path: join(OUT, 'material-ui.png'), timeout: 20_000 });

  if (errors.length) failures.push(...errors.map((error) => `page error: ${error}`));
  console.log(JSON.stringify({
    parity1, parity2, scaleDiff: diff,
    transitions: [raster100.transitions, raster200.transitions],
    material: ui.material,
  }, null, 2));
} finally {
  await browser.close();
}

if (failures.length) {
  console.error('material-check failed:');
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}
console.log('material-check ok');
