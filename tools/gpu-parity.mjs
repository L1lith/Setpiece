#!/usr/bin/env node
// End-to-end runtime parity and performance harness.
//
// Loads the same scene through WebGL2 (CPU bake) and WebGPU (retained vector
// bake where possible, CPU bake otherwise) at a fixed camera, screenshots both,
// and compares the pixels. It also records bake time, draw calls and frame
// cost so the default backend is only changed with numbers in hand.
//
// The two backends run in separate browser processes. WebGPU canvas
// presentation under SwiftShader needs the Vulkan path, and that path does not
// expose WebGL2 in this Chromium build; running them one after the other also
// keeps the FPS measurement free of contention from a second software GPU.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { decodePNG } from '../engine/src/png-decode.js';
import {
  startWorkspaceServer,
  launchGpuBrowser,
  launchWebGLBrowser,
  launchHardwareGpuBrowser,
  interceptWorkspace,
  compareRGBA,
  readGpuInfo,
} from './gpu-harness.mjs';

const OUT = 'out/gpu-parity';
mkdirSync(OUT, { recursive: true });
const HARDWARE = process.argv.includes('--hardware');
const gpuReports = [];

const SCENES = [
  {
    name: 'flat',
    scene: '/runtime/demo/flat.json',
    camera: { target: [0, 0, 0], yaw: 0.6, pitch: 0.28, distance: 800, fov: 48 },
    webgpu: { gpuVectorTextures: 1, bakedTextures: 0, reasons: [] },
    parity: { mae: 3, rmse: 18, pctOver48: 0.5, ssim: 0.98, alphaMae: 2 },
  },
  {
    name: 'logo-fallback',
    scene: '/runtime/demo/scene.json',
    camera: { target: [0, 0, 0], yaw: 0.6, pitch: 0.28, distance: 900, fov: 48 },
    webgpu: { gpuVectorTextures: 0, bakedTextures: 1, reasonsRequired: true },
    parity: { mae: 1.5, rmse: 8, pctOver48: 0.1, ssim: 0.99, alphaMae: 0.5 },
  },
];

const failures = [];
const pageErrors = [];
const runs = [];
const shots = new Map();
for (const scene of SCENES) shots.set(scene.name, {});
const server = await startWorkspaceServer();

async function openScene(page, scene, renderer) {
  await page.goto(`${server.url}/runtime/index.html?scene=${scene}&renderer=${renderer}`, {
    waitUntil: 'load',
    timeout: 20_000,
  });
  await page.waitForFunction('window.__runtimeReady === true || window.__runtimeError', { timeout: 20_000 });
  const error = await page.evaluate(() => window.__runtimeError || null);
  if (error) throw new Error(error);
}

async function settle(page, camera) {
  await page.evaluate(async (next) => {
    window.__runtime.setCamera(next);
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    await window.__runtime.flush();
  }, camera);
  // Long enough for the one-second FPS window to fill with steady frames.
  await new Promise((resolve) => setTimeout(resolve, 1200));
}

async function runRenderer(renderer) {
  const browser = HARDWARE
    ? await launchHardwareGpuBrowser()
    : (renderer === 'webgl2' ? await launchWebGLBrowser() : await launchGpuBrowser());
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 800 });
  const gpu = await readGpuInfo(page);
  gpuReports.push({ renderer, hardware: HARDWARE, ...gpu });
  page.on('pageerror', (error) => pageErrors.push(`${renderer}: ${error}`));
  page.on('console', (message) => {
    if (message.type() === 'error') pageErrors.push(`${renderer}: ${message.text()}`);
  });

  for (const scene of SCENES) {
    await openScene(page, scene.scene, renderer);
    await settle(page, scene.camera);
    const state = await page.evaluate(() => window.__runtime.measure());
    const path = join(OUT, `${scene.name}-${renderer}.png`);
    await page.screenshot({ path, timeout: 20_000 });
    shots.get(scene.name)[renderer] = path;
    runs.push({ scene: scene.name, renderer, path, state });

    if (state.backend !== renderer) {
      failures.push(`${scene.name}/${renderer}: backend is ${state.backend} (${state.backendFallback || 'no reason'})`);
    }
    if (state.requestedBackend !== renderer) {
      failures.push(`${scene.name}/${renderer}: requestedBackend is ${state.requestedBackend}`);
    }
    if (state.backendFallback) {
      failures.push(`${scene.name}/${renderer}: unexpected fallback ${state.backendFallback}`);
    }
    if (state.objects !== 3) failures.push(`${scene.name}/${renderer}: expected 3 objects, got ${state.objects}`);
    if (state.drawCalls !== 3) failures.push(`${scene.name}/${renderer}: expected 3 draws, got ${state.drawCalls}`);
    if (state.textures !== 1) failures.push(`${scene.name}/${renderer}: expected one shared texture, got ${state.textures}`);
    if (!(state.bakeMs > 0)) failures.push(`${scene.name}/${renderer}: expected a one-time bake`);
    if (state.lost) failures.push(`${scene.name}/${renderer}: WebGPU device lost`);
    if (!(state.fps >= 20)) failures.push(`${scene.name}/${renderer}: FPS ${state.fps}`);
    if (!(state.frameMs < 30)) failures.push(`${scene.name}/${renderer}: frame ${state.frameMs.toFixed(2)} ms`);

    if (renderer !== 'webgpu') continue;

    if (state.gpuVectorTextures !== scene.webgpu.gpuVectorTextures) {
      failures.push(`${scene.name}: expected ${scene.webgpu.gpuVectorTextures} vector textures, got ${state.gpuVectorTextures}`);
    }
    if (state.bakedTextures !== scene.webgpu.bakedTextures) {
      failures.push(`${scene.name}: expected ${scene.webgpu.bakedTextures} baked textures, got ${state.bakedTextures}`);
    }
    if (scene.webgpu.reasonsRequired && state.fallbackReasons.length === 0) {
      failures.push(`${scene.name}: expected fallback reasons, got none`);
    }
    if (scene.webgpu.reasons) {
      for (const reason of scene.webgpu.reasons) {
        if (!state.fallbackReasons.includes(reason)) failures.push(`${scene.name}: missing fallback reason ${reason}`);
      }
    }

    // A camera move must not bake again or change the draw count.
    const before = state;
    const rect = await page.evaluate(() => {
      const box = document.getElementById('stage').getBoundingClientRect();
      return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
    });
    await page.mouse.move(rect.x, rect.y);
    await page.mouse.down();
    await page.mouse.move(rect.x + 90, rect.y + 30, { steps: 8 });
    await page.mouse.up();
    await new Promise((resolve) => setTimeout(resolve, 500));
    const after = await page.evaluate(() => window.__runtime.measure());
    if (after.drawCalls !== before.drawCalls) {
      failures.push(`${scene.name}: camera move changed draws ${before.drawCalls}->${after.drawCalls}`);
    }
    if (after.bakeMs !== before.bakeMs) {
      failures.push(`${scene.name}: camera move re-baked (${before.bakeMs}->${after.bakeMs})`);
    }
    if (Math.abs(after.camera.yaw - before.camera.yaw) < 1e-3) {
      failures.push(`${scene.name}: camera drag did not change yaw`);
    }
    runs.push({ scene: scene.name, renderer: `${renderer}-after-drag`, state: after });
  }

  await browser.close();
}

async function checkInsecureFallback() {
  const browser = await launchWebGLBrowser();
  const page = await browser.newPage();
  await page.setViewport({ width: 960, height: 600 });
  await interceptWorkspace(page);
  page.on('pageerror', (error) => pageErrors.push(`insecure: ${error}`));
  await page.goto(
    'http://viewer.local/runtime/index.html?scene=/runtime/demo/flat.json&renderer=webgpu',
    { waitUntil: 'load', timeout: 20_000 },
  );
  await page.waitForFunction('window.__runtimeReady === true || window.__runtimeError', { timeout: 20_000 });
  const error = await page.evaluate(() => window.__runtimeError || null);
  if (error) throw new Error(error);
  const state = await page.evaluate(() => window.__runtime.measure());
  if (state.backend !== 'webgl2') failures.push(`insecure fallback: backend is ${state.backend}`);
  if (state.requestedBackend !== 'webgpu') failures.push(`insecure fallback: requested ${state.requestedBackend}`);
  if (!state.backendFallback) failures.push('insecure fallback: no fallback reason');
  runs.push({ scene: 'insecure-fallback', renderer: 'webgpu', state });
  await browser.close();
}

if (HARDWARE) {
  const preflightBrowser = await launchHardwareGpuBrowser();
  const preflightPage = await preflightBrowser.newPage();
  const gpu = await readGpuInfo(preflightPage);
  const adapter = await preflightPage.evaluate(async () => {
    const candidate = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' });
    return candidate?.info ? {
      vendor: candidate.info.vendor || '',
      architecture: candidate.info.architecture || '',
      device: candidate.info.device || '',
      description: candidate.info.description || '',
    } : null;
  }).catch(() => null);
  await preflightBrowser.close();
  gpuReports.push({ renderer: 'preflight', hardware: true, ...gpu, adapter });
  if (!gpu.webgl2) {
    const report = {
      hardware: true,
      gpu: gpuReports,
      ok: false,
      failures: ['hardware mode needs a GPU-backed WebGL2 context; this host only exposes software rendering'],
      runs: [],
    };
    writeFileSync(join(OUT, 'report.json'), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report, null, 2));
    await server.close();
    process.exit(1);
  }
  if (gpu.software) {
    console.warn(`[gpu-parity] hardware mode fell back to software WebGL: ${gpu.webglRenderer}`);
  }
}

await runRenderer('webgl2');
await runRenderer('webgpu');
await checkInsecureFallback();

for (const scene of SCENES) {
  const sceneShots = shots.get(scene.name);
  const webgl = decodePNG(readFileSync(sceneShots.webgl2));
  const webgpu = decodePNG(readFileSync(sceneShots.webgpu));
  const width = Math.min(webgl.width, webgpu.width);
  const height = Math.min(webgl.height, webgpu.height);
  const parity = compareRGBA(webgl.data, webgpu.data, width, height);
  for (const [key, limit] of Object.entries(scene.parity)) {
    const bad = key === 'ssim' ? parity[key] < limit : parity[key] > limit;
    if (bad) failures.push(`${scene.name}: ${key} ${parity[key]} misses ${limit}`);
  }
  runs.push({ scene: scene.name, parity, shots: sceneShots });
}

if (pageErrors.length) failures.push(...pageErrors);

const report = {
  hardware: HARDWARE,
  gpu: gpuReports,
  ok: failures.length === 0,
  scenes: SCENES.map((scene) => ({ name: scene.name, scene: scene.scene, parity: scene.parity })),
  runs,
  failures,
};
writeFileSync(join(OUT, 'report.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));

await server.close();
if (!report.ok) process.exit(1);
