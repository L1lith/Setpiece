#!/usr/bin/env node
// Retained-vector performance probe.
//
// Builds a grid of simple vector objects, renders it on the retained WebGPU
// path and the legacy WebGL2 path, and samples a camera drag. The GPU path must
// keep quality 1 (no drag blur) and one draw per object. Run with --hardware on
// a real GPU to measure 60 fps; the default uses the deterministic WebGPU
// software path.

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  startWorkspaceServer,
  launchGpuBrowser,
  launchHardwareGpuBrowser,
  readGpuInfo,
} from './gpu-harness.mjs';

const OUT = 'out/vector-perf';
mkdirSync(OUT, { recursive: true });
const HARDWARE = process.argv.includes('--hardware');
const COUNT = 16;
const failures = [];
const errors = [];

const server = await startWorkspaceServer();
const browser = HARDWARE ? await launchHardwareGpuBrowser() : await launchGpuBrowser();
const page = await browser.newPage();
await page.setViewport({ width: 1280, height: 800 });
page.on('dialog', (dialog) => dialog.accept());
page.on('pageerror', (error) => errors.push(String(error?.stack || error)));
page.on('console', (message) => {
  if (message.type() === 'error') errors.push(message.text());
});

const gpu = await readGpuInfo(page);
if (gpu.software) console.warn(`[vector-perf] software WebGL: ${gpu.webglRenderer || 'unknown'}`);
await page.goto(`${server.url}/app/scene.html`, { waitUntil: 'load', timeout: 30_000 });
await page.waitForFunction('window.__sceneReady === true || window.__sceneError', { timeout: 30_000 });

await page.evaluate(async (count) => {
  for (const object of window.__scene3d.measure().objects) window.__scene3d.remove(object.id);
  for (let index = 0; index < count; index++) {
    await window.__scene3d.addDocument('gpu/flat-rect.svg', { history: false });
    const object = window.__scene3d.measure().objects.at(-1);
    const column = index % 4;
    const row = Math.floor(index / 4);
    window.__scene3d.setTransform(object.id, {
      position: [(column - 1.5) * 180, (1.5 - row) * 140, 0],
    });
  }
  const ids = window.__scene3d.measure().objects.map((object) => object.id);
  window.__scene3d.selectMany(ids);
  window.__scene3d.fitCameraToSelection({ aim: true, margin: 12 });
}, COUNT);

async function dragSample(renderer) {
  await page.evaluate((mode) => window.__scene3d.setRendererMode(mode), renderer);
  if (renderer === 'webgpu') {
    await page.waitForFunction(() => {
      const m = window.__scene3d.measure();
      return m.renderer.effective === 'webgpu'
        && m.render?.gpu === true
        && m.render?.draws >= 16;
    }, { timeout: 60_000 });
  } else {
    await page.waitForFunction(() => window.__scene3d.measure().renderer.effective === 'webgl2', { timeout: 10_000 });
  }
  const box = await page.evaluate(() => {
    const rect = document.getElementById('view').getBoundingClientRect();
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  });
  await page.mouse.move(box.x, box.y);
  await page.mouse.down();
  await page.mouse.move(box.x + 60, box.y + 20);
  const started = await page.evaluate(() => ({
    count: window.__scene3d.measure().renderCount,
    now: performance.now(),
  }));
  await new Promise((resolve) => setTimeout(resolve, 700));
  const during = await page.evaluate(() => {
    const m = window.__scene3d.measure();
    return {
      count: m.renderCount,
      now: performance.now(),
      render: m.render,
      status: document.getElementById('renderer-status')?.textContent || '',
    };
  });
  await page.screenshot({ path: join(OUT, `${renderer}.png`), timeout: 20_000 });
  await page.mouse.up();
  await new Promise((resolve) => setTimeout(resolve, 300));
  const elapsed = (during.now - started.now) / 1000;
  return {
    renderer,
    fps: elapsed > 0 ? (during.count - started.count) / elapsed : 0,
    render: during.render,
    status: during.status,
  };
}

const webgpu = await dragSample('webgpu');
const webgl2 = await dragSample('webgl2');

if (!(webgpu.render?.quality >= 0.99)) failures.push('WebGPU drag did not keep full quality');
if (!(webgpu.render?.draws >= COUNT)) failures.push(`WebGPU drew ${webgpu.render?.draws} of ${COUNT} vectors`);
if (!(webgl2.render?.draws >= COUNT)) failures.push(`WebGL2 drew ${webgl2.render?.draws} of ${COUNT} vectors`);

for (const error of errors) {
  if (/reading 'resize'/.test(error)) continue;
  failures.push(error);
}
const report = { ok: failures.length === 0, hardware: HARDWARE, gpu, count: COUNT, webgpu, webgl2, errors, failures };
writeFileSync(join(OUT, 'report.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
await browser.close();
await server.close();
if (!report.ok) process.exit(1);
