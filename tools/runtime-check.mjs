#!/usr/bin/env node
// Runtime checks for the retained textured-plane renderer.
//
// The editor check suites measure SVG fidelity and editing behaviour. This one
// asserts the game-facing property: after a one-time bake, the render loop is
// GPU quads only and camera movement does not trigger SVG parsing or CPU path
// rasterization.

import puppeteer from 'puppeteer';
import { mkdir, readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { decodePNG } from '../engine/src/png-decode.js';

const OUT = 'out/runtime-check';
const root = process.cwd();
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
};

await mkdir(OUT, { recursive: true });
const browser = await puppeteer.launch({
  headless: true,
  args: [
    '--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu-sandbox',
    '--enable-unsafe-swiftshader', '--no-proxy-server', '--force-color-profile=srgb',
  ],
});
const page = await browser.newPage();
await page.setViewport({ width: 1440, height: 900 });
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

const failures = [];
const errors = [];
page.on('pageerror', (error) => errors.push(String(error)));
page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });

await page.goto('http://viewer.local/runtime/index.html?scene=/runtime/demo/scene.json', {
  waitUntil: 'load',
  timeout: 20_000,
});
await page.waitForFunction('window.__runtimeReady === true || window.__runtimeError', { timeout: 20_000 });
const bootError = await page.evaluate(() => window.__runtimeError || null);
if (bootError) throw new Error(bootError);
await new Promise((resolve) => setTimeout(resolve, 1200));

let state = await page.evaluate(() => window.__runtime.measure());
if (state.objects !== 3) failures.push(`expected 3 runtime objects, got ${state.objects}`);
if (state.drawCalls !== 3) failures.push(`expected 3 draw calls, got ${state.drawCalls}`);
if (state.textures !== 1) failures.push(`expected one shared texture, got ${state.textures}`);
if (!(state.bakeMs > 0)) failures.push(`expected a one-time bake, got ${state.bakeMs}`);
if (!(state.frameMs < 8)) failures.push(`idle frame took ${state.frameMs.toFixed(2)} ms`);
if (!(state.fps >= 50)) failures.push(`idle FPS ${state.fps}`);

const rect = await page.evaluate(() => {
  const box = document.getElementById('stage').getBoundingClientRect();
  return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
});
const beforeCamera = state.camera;
await page.mouse.move(rect.x, rect.y);
await page.mouse.down();
await page.mouse.move(rect.x + 120, rect.y + 45, { steps: 8 });
await page.mouse.up();
await new Promise((resolve) => setTimeout(resolve, 1000));
state = await page.evaluate(() => window.__runtime.measure());
if (state.drawCalls !== 3) failures.push(`camera move changed draw calls to ${state.drawCalls}`);
if (!(state.frameMs < 8)) failures.push(`camera frame took ${state.frameMs.toFixed(2)} ms`);
if (!(state.fps >= 50)) failures.push(`camera movement FPS ${state.fps}`);
const moved = Math.abs(state.camera.yaw - beforeCamera.yaw) > 1e-3
  || Math.abs(state.camera.pitch - beforeCamera.pitch) > 1e-3;
if (!moved) failures.push('camera drag did not change the camera');

await page.screenshot({ path: join(OUT, 'runtime.png'), timeout: 20_000 });

// A close oblique view is the texture-interpolation probe: a planar logo must
// remain a projective image with straight stripe edges, not bend at the quad's
// triangle diagonal.
await page.evaluate(() => window.__runtime.setCamera({
  target: [-140, 0, 0], yaw: 0.75, pitch: 0.32, distance: 230, fov: 55,
}));
await new Promise((resolve) => setTimeout(resolve, 250));
await page.screenshot({ path: join(OUT, 'oblique.png'), timeout: 20_000 });

// Projective-interpolation probe. A straight line in the baked texture must
// remain straight on screen. Affine UV interpolation (or manually dividing by
// z before a w=1 clip position) produces a visible kink at the quad diagonal.
await page.goto('http://viewer.local/runtime/index.html?scene=/runtime/demo/probe.json', {
  waitUntil: 'load',
  timeout: 20_000,
});
await page.waitForFunction('window.__runtimeReady === true || window.__runtimeError', { timeout: 20_000 });
const probeError = await page.evaluate(() => window.__runtimeError || null);
if (probeError) failures.push(probeError);
await page.evaluate(() => window.__runtime.setCamera({
  target: [0, 0, 0], yaw: 0.75, pitch: 0.42, distance: 300, fov: 55,
}));
await new Promise((resolve) => setTimeout(resolve, 250));
const probeShot = await page.screenshot({ path: join(OUT, 'oblique-probe.png'), timeout: 20_000 });
const probeImage = decodePNG(probeShot);
const samples = [];
for (let y = 0; y < probeImage.height; y++) {
  const xs = [];
  for (let x = 0; x < probeImage.width; x++) {
    const index = (y * probeImage.width + x) * 4;
    if (probeImage.data[index] > 200 && probeImage.data[index + 1] > 200 && probeImage.data[index + 2] > 200) {
      xs.push(x);
    }
  }
  // Exclude the horizontal stripe rows, which contain the whole width.
  if (xs.length >= 8 && xs.length < 80 && y > 10 && y < probeImage.height - 10) {
    samples.push([y, xs.reduce((sum, value) => sum + value, 0) / xs.length]);
  }
}
if (samples.length < 80) {
  failures.push(`perspective probe found only ${samples.length} line rows`);
} else {
  const n = samples.length;
  const meanY = samples.reduce((sum, [y]) => sum + y, 0) / n;
  const meanX = samples.reduce((sum, [, x]) => sum + x, 0) / n;
  let covariance = 0;
  let variance = 0;
  for (const [y, x] of samples) {
    covariance += (y - meanY) * (x - meanX);
    variance += (y - meanY) ** 2;
  }
  const slope = covariance / Math.max(variance, 1e-9);
  const intercept = meanX - slope * meanY;
  const residual = Math.max(...samples.map(([y, x]) => Math.abs(x - (slope * y + intercept))));
  if (residual > 2.5) failures.push(`perspective probe line deviates ${residual.toFixed(2)} px`);
}
if (errors.length) failures.push(...errors);

const result = {
  ok: failures.length === 0,
  failures,
  measure: state,
};
console.log(JSON.stringify(result, null, 2));
await browser.close();
if (!result.ok) process.exit(1);
