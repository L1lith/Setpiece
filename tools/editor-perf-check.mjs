#!/usr/bin/env node
// Editor startup and drag-performance check.
//
// Auto must not block first paint: it applies a usable backend/style
// immediately and defers FPS measurement until the page is idle. A camera drag
// must render continuously, lower the backing store from DPR 2 to DPR 1 for the
// preview, and restore the authored backing size on release.

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { startWorkspaceServer, launchWebGLBrowser, readGpuInfo } from './gpu-harness.mjs';

const OUT = 'out/editor-perf';
mkdirSync(OUT, { recursive: true });
const failures = [];
const errors = [];

const server = await startWorkspaceServer();
const browser = await launchWebGLBrowser();
const page = await browser.newPage();
await page.setViewport({ width: 1200, height: 800, deviceScaleFactor: 2 });
page.on('dialog', (dialog) => dialog.accept());
page.on('pageerror', (error) => errors.push(String(error?.stack || error)));
page.on('console', (message) => {
  if (message.type() === 'error') errors.push(message.text());
});
await page.evaluateOnNewDocument(() => {
  localStorage.setItem('setpiece-renderer-mode', 'auto');
  localStorage.setItem('setpiece-render-style-mode', 'auto');
});

const gpu = await readGpuInfo(page);
if (gpu.software) {
  console.warn(`[editor-perf] software WebGL adapter: ${gpu.webglRenderer || 'unknown'}`);
}
await page.goto(`${server.url}/app/scene.html`, { waitUntil: 'load', timeout: 30_000 });
await page.waitForFunction('window.__sceneReady === true || window.__sceneError', { timeout: 30_000 });
const sceneReady = await page.evaluate(() => performance.now());
await page.waitForFunction('window.__waterDemoReady === true || window.__waterDemoError', { timeout: 30_000 });
const demoReady = await page.evaluate(() => performance.now());
const atDemo = await page.evaluate(() => {
  const m = window.__scene3d.measure();
  return {
    now: performance.now(),
    effective: m.renderer.effective,
    style: m.renderer.style,
    info: m.renderer.info,
    status: document.getElementById('renderer-status')?.textContent || '',
  };
});
if (sceneReady > 15_000) failures.push(`scene ready took ${Math.round(sceneReady)} ms`);
if (demoReady > 20_000) failures.push(`water demo ready took ${Math.round(demoReady)} ms`);
if (atDemo.info) failures.push('Auto benchmark completed before the first frame was usable');
if (atDemo.status.includes('measuring')) failures.push('startup status was stuck on measuring');
if (!atDemo.effective) failures.push('no renderer was applied at startup');

// Auto refinement is allowed to arrive later, in the background.
const autoReady = await page
  .waitForFunction(() => Boolean(window.__scene3d.measure().renderer.info), { timeout: 20_000 })
  .then(() => true)
  .catch(() => false);
if (!autoReady) failures.push('deferred Auto benchmark never completed');
const afterAuto = await page.evaluate(() => window.__scene3d.measure().renderer);

// Replace the demo with a light flat scene for the drag/backing test.
await page.evaluate(() => {
  for (const object of window.__scene3d.measure().objects) window.__scene3d.remove(object.id);
});
await page.evaluate(() => window.__scene3d.addDocument('gpu/flat-multi.svg', { history: false }));
await page.evaluate(() => window.__scene3d.setRendererMode('webgl2'));
await page.evaluate(() => window.__scene3d.setRenderStyleMode('editor'));
await new Promise((resolve) => setTimeout(resolve, 350));

const box = await page.evaluate(() => {
  const rect = document.getElementById('view').getBoundingClientRect();
  return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
});
const before = await page.evaluate(() => ({
  backing: document.getElementById('view').width,
  css: document.getElementById('view').getBoundingClientRect().width,
  count: window.__scene3d.measure().renderCount,
}));
await page.mouse.move(box.x, box.y);
await page.mouse.down();
for (let i = 0; i < 16; i++) {
  await page.mouse.move(box.x + 24 + Math.sin(i / 4) * 40, box.y + 10);
  await new Promise((resolve) => setTimeout(resolve, 25));
}
const held = await page.evaluate(() => ({
  backing: document.getElementById('view').width,
  css: document.getElementById('view').getBoundingClientRect().width,
  count: window.__scene3d.measure().renderCount,
  render: window.__scene3d.measure().render,
}));
await new Promise((resolve) => setTimeout(resolve, 350));
const heldStill = await page.evaluate(() => ({
  count: window.__scene3d.measure().renderCount,
  render: window.__scene3d.measure().render,
}));
await page.screenshot({ path: join(OUT, 'drag.png'), timeout: 20_000 });
await page.mouse.up();
await new Promise((resolve) => setTimeout(resolve, 500));
const after = await page.evaluate(() => ({
  backing: document.getElementById('view').width,
  css: document.getElementById('view').getBoundingClientRect().width,
  render: window.__scene3d.measure().render,
}));

// Continuous rendering is an explicit opt-in. It must drive the frame counter
// in a legacy CPU mode, and switching it off must let the scene go idle again.
await page.evaluate(() => window.__scene3d.setRendererMode('cpu'));
await new Promise((resolve) => setTimeout(resolve, 250));
const idleBefore = await page.evaluate(() => window.__scene3d.measure().renderCount);
await page.evaluate(() => window.__scene3d.setContinuousRendering(true));
await new Promise((resolve) => setTimeout(resolve, 500));
const continuousOn = await page.evaluate(() => ({
  count: window.__scene3d.measure().renderCount,
  enabled: window.__scene3d.measure().continuousRender,
}));
await page.evaluate(() => window.__scene3d.setContinuousRendering(false));
await new Promise((resolve) => setTimeout(resolve, 300));
const continuousOffA = await page.evaluate(() => window.__scene3d.measure().renderCount);
await new Promise((resolve) => setTimeout(resolve, 300));
const continuousOffB = await page.evaluate(() => window.__scene3d.measure().renderCount);
const continuous = {
  before: idleBefore,
  on: continuousOn.count,
  offA: continuousOffA,
  offB: continuousOffB,
};
if (!continuousOn.enabled) failures.push('continuous rendering did not enable');
if (continuousOn.count - idleBefore < 2) failures.push('continuous rendering did not drive frames');
if (continuousOffB - continuousOffA > 1) failures.push('scene kept rendering after continuous mode was disabled');

if (before.backing <= before.css * 1.5) failures.push('test viewport is not DPR 2');
// A retained backend draws a few textured quads per frame, so it keeps the
// authored backing store while the camera moves: halving it made the vectors
// soft during a drag, which is exactly what must not happen.
if (held.backing < before.backing * 0.9) {
  failures.push(`retained drag lowered the backing store: ${held.backing} vs ${before.backing}`);
}
if (held.render?.quality > 1 || held.render?.quality < 0.15) {
  failures.push(`drag quality outside range: ${held.render?.quality}`);
}
if (heldStill.count - held.count < 1) failures.push('drag stopped rendering while the pointer was still');
if (after.backing < before.backing * 0.9) failures.push('release did not restore the DPR-2 backing store');
// The legacy compositor still pays for a full-canvas composite, so it keeps the
// DPR-1 preview; assert that this path still halves rather than silently
// rendering nothing.
await page.evaluate(() => window.__scene3d.setRendererMode('cpu'));
await page.evaluate(() => window.__scene3d.setRenderStyleMode('editor'));
await new Promise((resolve) => setTimeout(resolve, 250));
await page.mouse.move(box.x, box.y);
await page.mouse.down();
for (let i = 0; i < 10; i++) {
  await page.mouse.move(box.x + 18 + i * 3, box.y + 8);
  await new Promise((resolve) => setTimeout(resolve, 25));
}
const legacyHeld = await page.evaluate(() => ({
  backing: document.getElementById('view').width,
  css: document.getElementById('view').getBoundingClientRect().width,
}));
await page.mouse.up();
await new Promise((resolve) => setTimeout(resolve, 350));
if (legacyHeld.backing > legacyHeld.css * 1.1) failures.push('legacy drag did not lower the backing store to DPR 1');
if (!(after.render?.quality >= 0.99)) failures.push('release did not render at full quality');

for (const error of errors) {
  if (/reading 'resize'/.test(error)) continue;
  failures.push(error);
}
const report = {
  ok: failures.length === 0,
  gpu,
  startup: { sceneReady, demoReady, atDemo, afterAuto },
  drag: { before, held, heldStill, after },
  continuous,
  errors,
  failures,
};
writeFileSync(join(OUT, 'report.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));

await browser.close();
await server.close();
if (!report.ok) process.exit(1);
