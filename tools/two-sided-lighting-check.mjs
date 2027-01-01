#!/usr/bin/env node
// Two-sided planar lighting checks.
//
// Plane artwork (SVG/raster/shape) is visible from both sides, so shading must
// use the face toward the viewer. Previously a plane whose local +Z pointed
// away from the camera was shaded using that back normal: walls/bed tops viewed
// from behind went ambient-only/dark while planes lit from behind popped bright.
// These checks pin the shared CPU oracle and both retained WebGL2 and CPU
// renders, including a scene light object on the viewer's side vs behind.

import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { decodePNG } from '../engine/src/png-decode.js';
import { prepareLighting, evaluateLightingFactor } from '../engine/src/lighting.js';
import { startWorkspaceServer, launchWebGLBrowser } from './gpu-harness.mjs';

const OUT = 'out/two-sided-light-check';
mkdirSync(OUT, { recursive: true });

const failures = [];
const errors = [];
let checks = 0;
const check = (condition, message) => {
  checks += 1;
  if (!condition) failures.push(message);
  else console.log(`  ok   ${message}`);
};
const near = (a, b, epsilon = 1e-3) => Math.abs(Number(a) - Number(b)) <= epsilon;

// --- Pure shared lighting oracle ------------------------------------------
const directionalLighting = (direction) => prepareLighting({
  lighting: {
    enabled: true, ambientIntensity: 0, environmentIntensity: 0,
    lights: [{ kind: 'directional', intensity: 1, color: '#ffffff', direction }],
  },
});
const frontLit = evaluateLightingFactor({
  normal: [0, 0, 1],
  viewDir: [0, 0, 1],
  lighting: directionalLighting([0, 0, 1]),
});
const backLit = evaluateLightingFactor({
  normal: [0, 0, 1],
  viewDir: [0, 0, -1],
  lighting: directionalLighting([0, 0, -1]),
});
check(frontLit[0] > 1.15 && backLit[0] > 1.15 && near(frontLit[0], backLit[0], 1e-6),
  `viewer-facing normal flip makes an equally lit face render identically from either side (${frontLit[0].toFixed(3)} vs ${backLit[0].toFixed(3)})`);
const hiddenSide = evaluateLightingFactor({
  normal: [0, 0, 1],
  viewDir: [0, 0, -1],
  lighting: directionalLighting([0, 0, 1]),
});
check(hiddenSide[0] < 1e-6,
  `a light behind the visible face does not leak light through the plane (${hiddenSide[0].toFixed(4)})`);
const ambientOnly = evaluateLightingFactor({
  normal: [0, 0, 1],
  viewDir: [0, 0, -1],
  lighting: prepareLighting({
    lighting: {
      enabled: true, ambientIntensity: 0.2, environmentIntensity: 0,
      lights: [{ kind: 'directional', intensity: 1, direction: [0, 0, 1] }],
    },
  }),
});
check(near(ambientOnly[0], 0.2, 0.001),
  `back light leaves only ambient on the visible side (${ambientOnly[0].toFixed(3)})`);
const frontNormal = evaluateLightingFactor({
  normal: [0, 0, 1],
  viewDir: [0, 0, 1],
  lighting: directionalLighting([0, 0, -1]),
});
check(frontNormal[0] < 1e-6,
  'front-facing surfaces still reject a light behind them');
const envSide = evaluateLightingFactor({
  normal: [0, 0, 1],
  viewDir: [0, 0, -1],
  lighting: prepareLighting({
    hdri: { intensity: 1, rotation: 0, lighting: true },
    lighting: { enabled: true, ambientIntensity: 0, environmentIntensity: 1, lights: [] },
  }, null),
});
check(envSide.every((channel) => Number.isFinite(channel)),
  `environment irradiance remains finite on back-facing planes (${JSON.stringify(envSide)})`);

// --- Browser rendering through scene light objects -------------------------
const server = await startWorkspaceServer();
const browser = await launchWebGLBrowser();
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const patchLuma = (image, x0, y0, x1, y1) => {
  let sum = 0;
  let count = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const index = (y * image.width + x) * 4;
      sum += image.data[index] * 0.2126 + image.data[index + 1] * 0.7152 + image.data[index + 2] * 0.0722;
      count += 1;
    }
  }
  return sum / Math.max(1, count);
};
const imageDiff = (a, b, x0, y0, x1, y1) => {
  let sum = 0;
  let changed = 0;
  let count = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const index = (y * a.width + x) * 4;
      const delta = Math.max(
        Math.abs(a.data[index] - b.data[index]),
        Math.abs(a.data[index + 1] - b.data[index + 1]),
        Math.abs(a.data[index + 2] - b.data[index + 2]),
      );
      sum += delta;
      if (delta > 4) changed += 1;
      count += 1;
    }
  }
  return { mean: sum / Math.max(1, count), changed, count };
};

try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1100, height: 760 });
  page.on('dialog', (dialog) => dialog.accept());
  page.on('pageerror', (error) => errors.push(String(error?.stack || error)));
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
  await page.evaluateOnNewDocument(() => {
    Object.defineProperty(navigator, 'webdriver', { get: () => false });
    window.__SETPIECE_HEADLESS__ = true;
  });
  await page.goto(`${server.url}/app/scene.html`, { waitUntil: 'load', timeout: 30_000 });
  await page.waitForFunction('window.__scene3d && window.__scene3d.measure().objects.length > 0', { timeout: 30_000 });

  const setup = await page.evaluate(async () => {
    const ed = window.__scene3d;
    ed.setRendererMode('webgl2');
    await new Promise((resolve) => setTimeout(resolve, 400));
    for (const object of ed.measure().objects) ed.remove(object.id);
    const plane = ed.addPlane();
    ed.setTransform(plane.id, { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] });
    ed.setCamera({
      position: [0, 0, -400], rotation: [0, 0, 0], lens: 'perspective',
      fov: 48, resolution: [640, 480],
    });
    ed.select('camera');
    ed.setWorldLighting(false);
    ed.setRenderMode('rendered');
    ed.addLight({
      type: 'point', color: '#ffffff', intensity: 3, range: 600,
      position: [0, 0, -220], enabled: true,
    });
    ed.setLight?.(null);
    // Remove all pre-existing world lights; the scene light object is the only source.
    for (const light of ed.worldState().settings.lighting.lights) ed.removeWorldLight(light.id);
    const lighting = ed.worldState().settings.lighting;
    const light = ed.lightObjects()[0];
    return {
      planeId: plane.id,
      planeKind: ed.measure().objects.find((object) => object.id === plane.id)?.kind || null,
      lightId: light?.id || null,
      lightPosition: light?.position || null,
      worldLights: lighting.lights.length,
      lightingEnabled: lighting.enabled,
    };
  });
  check(setup.planeKind === 'shape' && setup.lightId && setup.worldLights === 0 && setup.lightingEnabled,
    `probe scene has one shape plane and one point light object on the camera side (${JSON.stringify(setup)})`);

  const variants = await page.evaluate(async ({ planeId, lightId }) => {
    const ed = window.__scene3d;
    ed.setRendererMode('webgl2');
    await new Promise((resolve) => setTimeout(resolve, 280));
    const render = async () => {
      const result = await ed.exportImage({
        source: 'camera', style: 'rendered', width: 320, height: 240,
        format: 'png', background: 'black',
      });
      return { dataUrl: result.dataUrl, acceleration: result.acceleration };
    };
    const out = {};
    ed.setTransform(planeId, { rotation: [0, 0, 0] });
    ed.updateLight(lightId, { position: [0, 0, -220] });
    out.backFaceLightFront = await render();
    ed.setTransform(planeId, { rotation: [0, 180, 0] });
    out.frontFaceLightFront = await render();
    ed.setTransform(planeId, { rotation: [0, 0, 0] });
    ed.updateLight(lightId, { position: [0, 0, 180] });
    out.backFaceLightBehind = await render();
    ed.setTransform(planeId, { rotation: [0, 180, 0] });
    out.frontFaceLightBehind = await render();
    return out;
  }, { planeId: setup.planeId, lightId: setup.lightId });
  const decodeExport = (entry) => decodePNG(Buffer.from(entry.dataUrl.split(',')[1], 'base64'));
  const patch = [120, 80, 200, 160];
  const images = Object.fromEntries(
    Object.entries(variants).map(([name, entry]) => [name, decodeExport(entry)]),
  );
  const gpuFront = patchLuma(images.backFaceLightFront, ...patch);
  const gpuFrontFlipped = patchLuma(images.frontFaceLightFront, ...patch);
  const gpuBehind = patchLuma(images.backFaceLightBehind, ...patch);
  const gpuBehindFlipped = patchLuma(images.frontFaceLightBehind, ...patch);
  check(variants.backFaceLightFront.acceleration === 'webgl2',
    `retained WebGL2 export ran for the two-sided plane (${variants.backFaceLightFront.acceleration})`);
  check(gpuFront > 80 && gpuFront > gpuBehind + 30,
    `a light on the viewer side lights the visible back face of a plane (${gpuFront.toFixed(1)} vs behind ${gpuBehind.toFixed(1)})`);
  check(Math.abs(gpuFront - gpuFrontFlipped) < 3
    && Math.abs(gpuBehind - gpuBehindFlipped) < 3,
  `rotating the plane 180° does not change visible face brightness (front ${gpuFront.toFixed(1)} / flipped ${gpuFrontFlipped.toFixed(1)}; behind ${gpuBehind.toFixed(1)} / ${gpuBehindFlipped.toFixed(1)})`);
  const frontFaceDiff = imageDiff(
    images.backFaceLightFront,
    images.frontFaceLightFront,
    ...patch,
  );
  check(frontFaceDiff.mean < 4 && frontFaceDiff.changed < 80,
    `front and back orientation renders nearly identical pixels under the same light (${JSON.stringify(frontFaceDiff)})`);

  // CPU fallback: render the same scene through the 2D compositor viewport.
  const clip = await page.evaluate(async ({ planeId, lightId }) => {
    const ed = window.__scene3d;
    ed.setRendererMode('cpu');
    ed.setRenderMode('rendered');
    ed.setViewMode('camera');
    ed.setTransform(planeId, { rotation: [0, 0, 0] });
    ed.updateLight(lightId, { position: [0, 0, -220] });
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 450))));
    const rect = document.getElementById('view').getBoundingClientRect();
    return {
      x: Math.max(0, Math.round(rect.left + rect.width / 2 - 30)),
      y: Math.max(0, Math.round(rect.top + rect.height / 2 - 30)),
      width: 60, height: 60,
    };
  }, { planeId: setup.planeId, lightId: setup.lightId });
  await wait(320);
  const cpuFrontImage = decodePNG(await page.screenshot({ clip, encoding: 'binary' }));
  await page.evaluate(async (lightId) => {
    const ed = window.__scene3d;
    ed.updateLight(lightId, { position: [0, 0, 180] });
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 450))));
  }, setup.lightId);
  await wait(320);
  const cpuBehindImage = decodePNG(await page.screenshot({ clip, encoding: 'binary' }));
  const cpuFront = patchLuma(cpuFrontImage, 0, 0, 60, 60);
  const cpuBehind = patchLuma(cpuBehindImage, 0, 0, 60, 60);
  check(cpuFront > 80 && cpuFront > cpuBehind + 30,
    `CPU compositor lights the visible back face and rejects the light behind (${cpuFront.toFixed(1)} vs ${cpuBehind.toFixed(1)})`);
  check(Math.abs(cpuFront - gpuFront) < 18 && Math.abs(cpuBehind - gpuBehind) < 18,
    `CPU and retained WebGL2 agree on two-sided lighting (CPU ${cpuFront.toFixed(1)}/${cpuBehind.toFixed(1)} vs GPU ${gpuFront.toFixed(1)}/${gpuBehind.toFixed(1)})`);

  // Screenshot the live editor view for reference.
  await page.evaluate(async () => {
    const ed = window.__scene3d;
    ed.setRendererMode('webgl2');
    ed.setViewMode('camera');
    await new Promise((resolve) => setTimeout(resolve, 500));
  });
  await wait(250);
  await page.screenshot({ path: join(OUT, 'two-sided-light.png'), timeout: 30_000 });
} catch (error) {
  errors.push(String(error?.stack || error));
} finally {
  await browser.close();
  await server.close();
}

const ok = failures.length === 0 && errors.length === 0;
console.log(JSON.stringify({ ok, checks, failures, errors, outputs: OUT }, null, 2));
process.exit(ok ? 0 : 1);
