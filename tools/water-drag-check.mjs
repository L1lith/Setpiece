#!/usr/bin/env node
// Live-water camera-drag check.
//
// The water cube must keep a live top surface while the camera moves, and the
// water animation must keep stepping. A fast machine keeps the displaced
// topMesh; a slow drag may switch to the two-triangle textured-quad fallback.
// The old preview path forced 0.15 quality and a flat solid top, which looked
// broken even with plenty of frame budget.

import puppeteer from 'puppeteer';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { startWorkspaceServer } from './gpu-harness.mjs';

const OUT = 'out/water-drag';
mkdirSync(OUT, { recursive: true });
const failures = [];
const errors = [];

const server = await startWorkspaceServer();
const browser = await puppeteer.launch({
  headless: true,
  args: [
    '--no-sandbox',
    '--disable-dev-shm-usage',
    '--disable-gpu-sandbox',
    '--enable-unsafe-swiftshader',
    '--no-proxy-server',
    '--force-color-profile=srgb',
    '--disable-blink-features=AutomationControlled',
  ],
});
const page = await browser.newPage();
await page.setViewport({ width: 1280, height: 800 });
page.on('dialog', (dialog) => dialog.accept());
page.on('pageerror', (error) => errors.push(String(error?.stack || error)));
page.on('console', (message) => {
  if (message.type() === 'error') errors.push(message.text());
});
await page.evaluateOnNewDocument(() => {
  Object.defineProperty(navigator, 'webdriver', { get: () => false });
});

await page.goto(`${server.url}/app/scene.html`, { waitUntil: 'load', timeout: 30_000 });
await page.waitForFunction('window.__waterDemoReady === true || window.__waterDemoError', { timeout: 30_000 });
const bootError = await page.evaluate(() => window.__waterDemoError || null);
if (bootError) failures.push(`water demo: ${bootError}`);
// __waterDemoReady marks the scene, not the first material preview; wait for
// the displaced surface to be live before taking the baseline.
await page.waitForFunction(
  () => window.__scene3d.measure().render?.topMesh > 0,
  { timeout: 15_000 },
).catch(() => {});
await new Promise((resolve) => setTimeout(resolve, 250));

const measure = () => page.evaluate(() => {
  const m = window.__scene3d.measure();
  const cube = m.objects.find((object) => object.kind === 'cube');
  return {
    waterSteps: m.waterSteps,
    style: m.renderer.style,
    renderer: m.renderer.effective,
    render: m.render,
    cube: cube ? {
      id: cube.id,
      material: cube.material,
      topMeshDisabled: cube.topMeshDisabled,
      meshMaxSide: cube.meshMaxSide,
      materialResolution: cube.materialResolution,
    } : null,
  };
});

const before = await measure();
if (!before.cube?.material) failures.push('water cube has no material');
if (before.cube?.topMeshDisabled) failures.push('water cube top mesh is disabled before drag');
if (!(before.render?.topMesh > 0)) failures.push('water cube is not using the displaced top mesh before drag');

// The screenshots are about the water surface, not this software host's frame
// rate; the measured FPS is in report.json.
await page.evaluate(() => {
  const toggle = document.getElementById('fps-toggle');
  if (toggle?.checked) toggle.click();
});
const box = await page.evaluate(() => {
  const rect = document.getElementById('view').getBoundingClientRect();
  return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
});
await page.mouse.move(box.x, box.y);
await page.mouse.down();
await page.mouse.move(box.x + 70, box.y + 35);
await new Promise((resolve) => setTimeout(resolve, 50));
await page.screenshot({ path: join(OUT, 'drag-start.png'), timeout: 20_000 });
await new Promise((resolve) => setTimeout(resolve, 350));
await page.waitForFunction(
  () => window.__scene3d.measure().render?.topMesh > 0,
  { timeout: 5_000 },
).catch(() => {});
await new Promise((resolve) => setTimeout(resolve, 300));
const during = await measure();
await page.screenshot({ path: join(OUT, 'drag.png'), timeout: 20_000 });
await page.mouse.up();
await new Promise((resolve) => setTimeout(resolve, 500));
const after = await measure();

if (!(during.render?.topMesh > 0 || during.render?.waterQuad > 0)) {
  failures.push('camera drag dropped the water top surface');
}
if (during.render?.waterQuad > 0 && !(during.cube?.meshMaxSide || 0)) {
  failures.push('water quad fallback has no mesh resolution information');
}
if (!during.render?.waterActive) failures.push('water animation was inactive during drag');
if (during.cube?.topMeshDisabled) failures.push('camera drag permanently disabled the top mesh');
if (!(during.waterSteps > before.waterSteps)) failures.push('water animation did not step during drag');
if ((during.cube?.meshMaxSide || 0) < 256) failures.push('live mesh resolution fell below 256');
if (!(during.render?.quality >= 0.2)) failures.push(`camera drag quality collapsed to ${during.render?.quality}`);
if (!(after.render?.topMesh > 0 || after.render?.waterQuad > 0)) {
  failures.push('water top surface disappeared after release');
}
// A slow host keeps the textured-quad fallback so the next water tick cannot
// reintroduce the multi-hundred-ms mesh spike; a fast host returns to the mesh.
if (after.cube?.topMeshDisabled) failures.push('water top mesh stayed disabled after release');

for (const error of errors) {
  if (/reading 'resize'/.test(error)) continue;
  failures.push(error);
}
const report = { ok: failures.length === 0, before, during, after, errors, failures };
writeFileSync(join(OUT, 'report.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));

await browser.close();
await server.close();
if (!report.ok) process.exit(1);
