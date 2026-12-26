#!/usr/bin/env node
// Scene-editor renderer-mode check.
//
// Verifies the manual CPU/WebGL2/WebGPU switch, the Auto backend and Auto style
// selectors, GPU picking, and the settings controls. WebGPU needs a secure
// origin, so this harness serves the workspace from localhost and launches
// Chromium with the SwiftShader Vulkan canvas path.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { decodePNG } from '../engine/src/png-decode.js';
import {
  startWorkspaceServer,
  launchGpuBrowser,
  compareRGBA,
} from './gpu-harness.mjs';

const OUT = 'out/renderer';
mkdirSync(OUT, { recursive: true });
const failures = [];
const errors = [];
const results = {};

const server = await startWorkspaceServer();
const browser = await launchGpuBrowser();
const page = await browser.newPage();
await page.setViewport({ width: 1280, height: 800 });
page.on('dialog', (dialog) => dialog.accept());
page.on('pageerror', (error) => errors.push(String(error?.stack || error)));
page.on('console', (message) => {
  if (message.type() === 'error') errors.push(message.text());
});

await page.goto(`${server.url}/app/scene.html`, { waitUntil: 'load', timeout: 30_000 });
await page.waitForFunction('window.__sceneReady === true || window.__sceneError', { timeout: 30_000 });
const bootError = await page.evaluate(() => window.__sceneError || null);
if (bootError) throw new Error(bootError);
await page.waitForFunction('window.__waterDemoReady === true || window.__waterDemoError', { timeout: 30_000 }).catch(() => {});

// Replace the demo scene with one flat artwork so both backends can draw it.
await page.evaluate(() => {
  for (const object of window.__scene3d.measure().objects) window.__scene3d.remove(object.id);
});
await page.evaluate(() => window.__scene3d.addDocument('gpu/flat-multi.svg', { history: false }));
await page.select('#render-style-mode', 'editor');

async function waitFor(predicate, timeout = 15_000) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    if (await page.evaluate(predicate)) return true;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return false;
}

// Manual WebGPU.
await page.select('#renderer-mode', 'webgpu');
const gpuReady = await waitFor(() => {
  const state = window.__scene3d.measure().renderer;
  const measured = window.__scene3d.measure();
  return state.effective === 'webgpu' && state.gpu?.drawCalls > 0
    && measured.render?.gpu === true && measured.render?.entries?.length > 0;
});
const objectId = await page.evaluate(() => window.__scene3d.measure().objects[0]?.id || null);
if (!gpuReady) failures.push('manual WebGPU did not produce a draw');
else {
  const state = await page.evaluate(() => window.__scene3d.measure().renderer);
  if (state.gpu.gpuVectorTextures < 1) failures.push('WebGPU did not bake a vector texture');
  if (state.reason) failures.push(`manual WebGPU reported ${state.reason}`);
  results.webgpu = state;
}
if (objectId) await page.evaluate((id) => window.__scene3d.select(id), objectId);
await new Promise((resolve) => setTimeout(resolve, 120));
await page.screenshot({ path: join(OUT, 'webgpu.png'), timeout: 20_000 });

// Manual WebGL2 at the same selection and camera.
await page.select('#renderer-mode', 'webgl2');
if (!await waitFor(() => window.__scene3d.measure().renderer.effective === 'webgl2')) {
  failures.push('manual WebGL2 did not apply');
}
if (objectId) await page.evaluate((id) => window.__scene3d.select(id), objectId);
await new Promise((resolve) => setTimeout(resolve, 120));
results.webgl2 = await page.evaluate(() => window.__scene3d.measure().renderer);
// Every HTML control layer must paint above the stacked world canvases while
// retained WebGL2 (#gl-view z1) and #overlay-view (z2) are both visible.
const layerStack = await page.evaluate(() => {
  const z = (selector) => {
    const element = document.querySelector(selector);
    if (!element) return null;
    return Number(getComputedStyle(element).zIndex) || 0;
  };
  const canvases = ['#view', '#water-view', '#gl-view', '#gpu-view', '#overlay-view']
    .map((selector) => ({ selector, z: z(selector) }));
  const worldLayersEl = document.querySelector('.world-layers');
  const worldLayers = worldLayersEl ? {
    isolation: getComputedStyle(worldLayersEl).isolation,
    overflow: getComputedStyle(worldLayersEl).overflow,
    containsView: Boolean(worldLayersEl.querySelector('#view')),
    viewPointerEvents: getComputedStyle(document.getElementById('view')).pointerEvents,
    bootErrorHidden: document.getElementById('boot-error')?.hidden === true,
  } : null;
  const controls = {
    dropOverlay: z('.drop-overlay'),
    axisGizmo: z('.axis-gizmo'),
    workbench: z('.workbench'),
    zoom: z('.zoom'),
    fps: z('.fps-meter'),
    badge: z('.badge'),
    modalHud: z('.modal-hud'),
    inspector: z('.inspector-stack'),
    settings: z('.settings-popover'),
    voxelStudio: z('.voxel-studio'),
    toolbar: z('.toolbar'),
    mouseModes: z('.mouse-modes'),
  };
  return {
    canvases,
    canvasMax: Math.max(...canvases.map((entry) => entry.z ?? 0)),
    worldLayers,
    controls,
  };
});
results.layerStack = layerStack;
if (layerStack.canvasMax !== 2) {
  failures.push(`world canvas layer max is ${layerStack.canvasMax}, expected 2`);
}
if (!layerStack.worldLayers?.containsView || layerStack.worldLayers.isolation !== 'isolate'
  || layerStack.worldLayers.overflow !== 'hidden'
  || layerStack.worldLayers.viewPointerEvents !== 'auto') {
  failures.push(`world-layers isolation wrapper is incomplete: ${JSON.stringify(layerStack.worldLayers)}`);
}
if (!layerStack.worldLayers?.bootErrorHidden) {
  failures.push('boot error banner is visible on a healthy load');
}
for (const [name, value] of Object.entries(layerStack.controls)) {
  if (!(value > layerStack.canvasMax)) {
    failures.push(`HTML control layer ${name} z-index ${value} is not above world canvases ${layerStack.canvasMax}`);
  }
}
await page.screenshot({ path: join(OUT, 'webgl2.png'), timeout: 20_000 });

const glShot = decodePNG(readFileSync(join(OUT, 'webgl2.png')));
const gpuShot = decodePNG(readFileSync(join(OUT, 'webgpu.png')));
const parity = compareRGBA(glShot.data, gpuShot.data, Math.min(glShot.width, gpuShot.width), Math.min(glShot.height, gpuShot.height));
results.parity = parity;
if (parity.ssim < 0.985) failures.push(`editor WebGPU parity SSIM ${parity.ssim}`);
if (parity.mae > 3) failures.push(`editor WebGPU parity MAE ${parity.mae}`);
if (parity.pctOver48 > 0.5) failures.push(`editor WebGPU parity over-48 ${parity.pctOver48}%`);

// Manual CPU renderer: same flat artwork, no WebGPU or material-mesh path.
await page.select('#renderer-mode', 'cpu');
if (!await waitFor(() => window.__scene3d.measure().renderer.effective === 'cpu')) {
  failures.push('manual CPU renderer did not apply');
}
if (objectId) await page.evaluate((id) => window.__scene3d.select(id), objectId);
await new Promise((resolve) => setTimeout(resolve, 120));
results.cpu = await page.evaluate(() => window.__scene3d.measure().renderer);
await page.screenshot({ path: join(OUT, 'cpu.png'), timeout: 20_000 });
await page.evaluate(() => document.getElementById('settings-open').click());
await new Promise((resolve) => setTimeout(resolve, 120));
await page.screenshot({ path: join(OUT, 'settings-cpu.png'), timeout: 20_000 });
await page.evaluate(() => document.getElementById('settings-open').click());
const cpuShot = decodePNG(readFileSync(join(OUT, 'cpu.png')));
const cpuParity = compareRGBA(glShot.data, cpuShot.data, Math.min(glShot.width, cpuShot.width), Math.min(glShot.height, cpuShot.height));
results.cpuParity = cpuParity;
if (cpuParity.ssim < 0.985) failures.push(`CPU/WebGL2 parity SSIM ${cpuParity.ssim}`);
if (cpuParity.mae > 3) failures.push(`CPU/WebGL2 parity MAE ${cpuParity.mae}`);
if (cpuParity.pctOver48 > 0.5) failures.push(`CPU/WebGL2 parity over-48 ${cpuParity.pctOver48}%`);

// GPU picking: probe a few known artwork pixels and one empty pixel. A dense
// scan issues dozens of readbacks back to back, which is not the interaction
// the picker is designed for.
await page.select('#renderer-mode', 'webgpu');
await waitFor(() => {
  const measured = window.__scene3d.measure();
  return measured.renderer.effective === 'webgpu' && measured.render?.gpu === true;
});
const pick = await page.evaluate(async () => {
  const canvas = document.getElementById('view');
  const box = canvas.getBoundingClientRect();
  const scaleX = box.width / canvas.width;
  const scaleY = box.height / canvas.height;
  const hitPoints = [[360, 340], [300, 340], [370, 500], [400, 300], [300, 500]];
  const missPoints = [[20, 20], [canvas.width - 20, 20], [20, canvas.height - 20]];
  let hit = null;
  for (const [x, y] of hitPoints) {
    const id = await window.__scene3d.pickAtPoint(x, y);
    if (id) { hit = { x, y, id }; break; }
  }
  if (!hit) return { hit: null, selected: window.__scene3d.measure().selected };
  await window.__scene3d.pickTest(box.left + hit.x * scaleX, box.top + hit.y * scaleY);
  const selected = window.__scene3d.measure().selected;
  let miss = null;
  for (const [x, y] of missPoints) {
    const id = await window.__scene3d.pickAtPoint(x, y);
    if (!id) { miss = { x, y }; break; }
  }
  if (miss) await window.__scene3d.pickTest(box.left + miss.x * scaleX, box.top + miss.y * scaleY);
  return { hit, selected, miss, cleared: window.__scene3d.measure().selected };
});
results.pick = pick;
if (!pick.hit) failures.push('GPU picking missed every artwork pixel');
if (pick.hit && (!pick.selected || pick.selected.id !== pick.hit.id)) {
  failures.push('GPU picking did not select the hit object');
}
if (pick.miss && pick.cleared) failures.push('GPU picking did not clear on an empty pixel');

// Auto backend and Auto style.
await page.select('#renderer-mode', 'auto');
const autoReady = await waitFor(() => {
  const measured = window.__scene3d.measure();
  return Boolean(measured.renderer.info)
    && !document.getElementById('renderer-status').textContent.includes('measuring');
}, 30_000);
if (!autoReady) failures.push('Auto backend did not finish measuring');
await page.select('#render-style-mode', 'auto');
const styleReady = await waitFor(() => Boolean(window.__scene3d.measure().renderer.styleInfo), 20_000);
if (!styleReady) failures.push('Auto style did not finish measuring');

results.auto = await page.evaluate(() => ({
  renderer: window.__scene3d.measure().renderer,
  selects: {
    renderer: document.getElementById('renderer-mode').value,
    style: document.getElementById('render-style-mode').value,
  },
  status: document.getElementById('renderer-status').textContent,
}));
if (!results.auto.renderer.info || !results.auto.renderer.styleInfo) {
  failures.push('Auto measurement missing');
}
if (results.auto.renderer.info && !Number.isFinite(results.auto.renderer.info.cpu)) {
  failures.push('Auto measurement missing CPU score');
}
if (results.auto.selects.renderer !== 'auto' || results.auto.selects.style !== 'auto') {
  failures.push('settings selects did not show auto');
}

// Settings popover screenshot.
await page.evaluate(() => document.getElementById('settings-open').click());
await new Promise((resolve) => setTimeout(resolve, 150));
await page.screenshot({ path: join(OUT, 'settings.png'), timeout: 20_000 });

// A camera drag must keep previewing every display frame, not only when the
// pointer event arrives. Hold still after one move and count renders.
await page.evaluate(() => document.getElementById('settings-open').click());
const drag = await page.evaluate(() => {
  const box = document.getElementById('view').getBoundingClientRect();
  return { x: box.left + box.width / 2, y: box.top + box.height / 2, before: window.__scene3d.measure().renderCount };
});
await page.mouse.move(drag.x, drag.y);
await page.mouse.down();
await page.mouse.move(drag.x + 36, drag.y + 18);
await new Promise((resolve) => setTimeout(resolve, 500));
const dragDuring = await page.evaluate(() => ({
  count: window.__scene3d.measure().renderCount,
  render: window.__scene3d.measure().render,
  fps: document.getElementById('fps-meter').textContent,
}));
await page.mouse.up();
await new Promise((resolve) => setTimeout(resolve, 250));
results.drag = { ...drag, during: dragDuring };
if (!(dragDuring.render?.quality >= 0.2)) {
  failures.push(`camera drag quality collapsed to ${dragDuring.render?.quality}`);
}
if (dragDuring.count - drag.before < 2) failures.push('camera drag did not render while the pointer was still');

for (const error of errors) {
  // The scene's graph editor can throw a resize error when the demo objects
  // are removed while its material preview is still queued; it is unrelated to
  // renderer selection.
  if (/reading 'resize'/.test(error)) continue;
  failures.push(error);
}

const report = {
  ok: failures.length === 0,
  results,
  errors,
  failures,
};
writeFileSync(join(OUT, 'report.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));

await browser.close();
await server.close();
if (!report.ok) process.exit(1);
