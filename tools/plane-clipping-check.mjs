#!/usr/bin/env node
// Planar camera-clipping checks.
//
// Flat artwork planes are painted far-to-near. Two bugs showed up when orbiting
// off-centre near a bed/floor: (1) parallel floor and bed planes were ordered by
// their centre view-z, which can reverse when the orbit target is far from the
// plane centre, so the floor painted over the bed in patches; (2) large planes
// were culled when their centre passed behind the near plane even though a
// visible portion was still in front. Both retained WebGL2 and CPU compositors
// share sceneEntriesForCamera, so these checks exercise both paths.

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { decodePNG } from '../engine/src/png-decode.js';
import { startWorkspaceServer, launchWebGLBrowser } from './gpu-harness.mjs';

const OUT = 'out/plane-clipping-check';
mkdirSync(OUT, { recursive: true });

const failures = [];
const errors = [];
let checks = 0;
const check = (condition, message) => {
  checks += 1;
  if (!condition) failures.push(message);
  else console.log(`  ok   ${message}`);
};
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const rgbAt = (image, x, y) => {
  const px = Math.max(0, Math.min(image.width - 1, Math.round(x)));
  const py = Math.max(0, Math.min(image.height - 1, Math.round(y)));
  const index = (py * image.width + px) * 4;
  return [image.data[index], image.data[index + 1], image.data[index + 2]];
};
const isBlue = ([r, g, b]) => b > 120 && r < 100;
const isRed = ([r, g, b]) => r > 120 && b < 100;
const countWhere = (image, region, predicate) => {
  let total = 0;
  for (let y = region.y0; y < region.y1; y++) {
    for (let x = region.x0; x < region.x1; x++) {
      if (predicate(rgbAt(image, x, y))) total += 1;
    }
  }
  return total;
};

const server = await startWorkspaceServer();
const browser = await launchWebGLBrowser();
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 800 });
  page.on('dialog', (dialog) => dialog.accept());
  page.on('pageerror', (error) => errors.push(String(error?.stack || error)));
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
  await page.evaluateOnNewDocument(() => {
    Object.defineProperty(navigator, 'webdriver', { get: () => false });
    window.__SETPIECE_HEADLESS__ = true;
  });
  await page.goto(`${server.url}/app/scene.html`, { waitUntil: 'load', timeout: 30_000 });
  await page.waitForFunction('window.__scene3d && window.__scene3d.measure().objects.length > 0', { timeout: 30_000 });
  await page.evaluate(async () => {
    const ed = window.__scene3d;
    ed.setRendererMode('webgl2');
    await new Promise((resolve) => setTimeout(resolve, 350));
    for (const object of ed.measure().objects) ed.remove(object.id);
    // Two parallel horizontal planes (rotated +90° about local X). Red is lower
    // and centred at x=0; blue is higher and shifted to x=60. Their overlap
    // strip is x∈[10,50].
    const lower = await ed.addDocument('3d/clip-red.svg');
    ed.setTransform(lower.id, { position: [0, -20, 0], rotation: [90, 0, 0], scale: [1, 1, 1] });
    const upper = await ed.addDocument('3d/clip-blue.svg');
    ed.setTransform(upper.id, { position: [60, 0, 0], rotation: [90, 0, 0], scale: [1, 1, 1] });
    ed.setTarget(0, 0, 0);
    ed.setView(-90, 25, 2.2);
    ed.setRenderMode('editor');
    ed.setViewMode('orbit');
    ed.pauseTimelinePreview();
    ed.clearAnimationPreview();
    await new Promise((resolve) => setTimeout(resolve, 400));
  });
  await wait(250);

  const exportOrbit = async (width, height) => page.evaluate(async ({ width, height }) => {
    const result = await window.__scene3d.exportImage({
      source: 'orbit', style: 'editor', width, height,
      format: 'png', background: 'black',
    });
    return { dataUrl: result.dataUrl, acceleration: result.acceleration };
  }, { width, height });

  const overlapPixel = async (width, height) => page.evaluate(({ width, height }) => {
    const ed = window.__scene3d;
    const m = ed.measure();
    const projected = ed.project(30, 0, 0);
    return {
      x: projected[0] * width / m.render.width,
      y: projected[1] * height / m.render.height,
      renderer: m.renderer.effective,
    };
  }, { width, height });

  const metrics = await page.evaluate(() => {
    const m = window.__scene3d.measure();
    return { width: m.render.width, height: m.render.height };
  });
  const exportWidth = 320;
  const exportHeight = Math.max(1, Math.round(exportWidth * metrics.height / metrics.width));
  const first = await exportOrbit(exportWidth, exportHeight);
  const firstImage = decodePNG(Buffer.from(first.dataUrl.split(',')[1], 'base64'));
  writeFileSync(join(OUT, 'parallel-planes.png'), Buffer.from(first.dataUrl.split(',')[1], 'base64'));
  const point = await overlapPixel(exportWidth, exportHeight);
  check(first.acceleration === 'webgl2' && firstImage.width === exportWidth && firstImage.height === exportHeight,
    `parallel planes export through retained WebGL2 (${first.acceleration}, ${firstImage.width}x${firstImage.height})`);
  check(isBlue(rgbAt(firstImage, point.x, point.y)),
    `upper parallel plane stays in front of the lower plane at the overlap strip (${rgbAt(firstImage, point.x, point.y)})`);
  const redPixels = countWhere(firstImage, { x0: 0, y0: 0, x1: exportWidth, y1: exportHeight }, isRed);
  const bluePixels = countWhere(firstImage, { x0: 0, y0: 0, x1: exportWidth, y1: exportHeight }, isBlue);
  check(redPixels > 1000 && bluePixels > 1000,
    `both parallel planes remain visible around the overlap (${redPixels} red, ${bluePixels} blue px)`);

  // Rotate around several yaws with an off-centre target: the upper plane must
  // stay in front whenever the overlap point is on screen. Pre-fix, yaw -90 and
  // nearby angles reversed the centre-depth order and painted red over blue.
  const sweep = [];
  for (const yaw of [-150, -120, -90, -60, -30, 0, 30, 60, 90]) {
    await page.evaluate(async (yaw) => {
      const ed = window.__scene3d;
      ed.setRendererMode('webgl2');
      ed.setTarget(0, 0, 0);
      ed.setView(yaw, 25, 2.2);
      await new Promise((resolve) => setTimeout(resolve, 180));
    }, yaw);
    const projected = await page.evaluate(() => {
      const ed = window.__scene3d;
      const m = ed.measure();
      return { p: ed.project(30, 0, 0), width: m.render.width, height: m.render.height };
    });
    if (!projected.p || !(projected.p[2] > 0)) continue;
    const sx = projected.p[0] * exportWidth / projected.width;
    const sy = projected.p[1] * exportHeight / projected.height;
    if (!(sx > 2 && sx < exportWidth - 2 && sy > 2 && sy < exportHeight - 2)) continue;
    const result = await exportOrbit(exportWidth, exportHeight);
    const image = decodePNG(Buffer.from(result.dataUrl.split(',')[1], 'base64'));
    sweep.push({ yaw, color: rgbAt(image, sx, sy) });
  }
  check(sweep.length >= 5 && sweep.every((entry) => isBlue(entry.color)),
    `yaw sweep keeps the upper plane in front at every visible overlap (${JSON.stringify(sweep)})`);

  // CPU compositor path (same scene, viewport renderer = cpu).
  await page.evaluate(async () => {
    const ed = window.__scene3d;
    ed.setRendererMode('cpu');
    ed.setTarget(0, 0, 0);
    ed.setView(-90, 25, 2.2);
    ed.setRenderMode('editor');
    ed.setViewMode('orbit');
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 500))));
  });
  await wait(300);
  const cpuPoint = await page.evaluate(() => {
    const ed = window.__scene3d;
    const m = ed.measure();
    const rect = document.getElementById('view').getBoundingClientRect();
    const projected = ed.project(30, 0, 0);
    return {
      x: rect.left + projected[0] * rect.width / m.render.width,
      y: rect.top + projected[1] * rect.height / m.render.height,
      renderer: m.renderer.effective,
    };
  });
  const cpuShot = decodePNG(await page.screenshot({ encoding: 'binary' }));
  check(cpuPoint.renderer === 'cpu' && isBlue(rgbAt(cpuShot, cpuPoint.x, cpuPoint.y)),
    `CPU compositor also paints the upper parallel plane over the lower plane (${cpuPoint.renderer}, ${rgbAt(cpuShot, cpuPoint.x, cpuPoint.y)})`);

  // Tangential near-plane culling: a 1000×1000 horizontal floor whose centre is
  // behind the camera while its visible area fills the lower viewport. The old
  // centre-depth filter dropped the whole plane.
  const nearSetup = await page.evaluate(async () => {
    const ed = window.__scene3d;
    ed.setRendererMode('webgl2');
    for (const object of ed.measure().objects) ed.remove(object.id);
    const floor = await ed.addDocument('3d/clip-red.svg');
    ed.setTransform(floor.id, { position: [0, 0, 0], rotation: [90, 0, 0], scale: [10, 10, 1] });
    ed.setTarget(300, 0, 0);
    const view = ed.measure().view;
    ed.setView(-90, 12, view.distance / 200);
    ed.setRenderMode('editor');
    ed.setViewMode('orbit');
    await new Promise((resolve) => setTimeout(resolve, 450));
    return ed.measure().view;
  });
  check(Boolean(nearSetup) && nearSetup.target[0] === 300,
    `near-cull fixture targets the far floor edge at 200 units eye radius (${JSON.stringify(nearSetup.target)})`);
  const nearResult = await exportOrbit(exportWidth, exportHeight);
  const nearImage = decodePNG(Buffer.from(nearResult.dataUrl.split(',')[1], 'base64'));
  writeFileSync(join(OUT, 'near-plane-floor.png'), Buffer.from(nearResult.dataUrl.split(',')[1], 'base64'));
  const redLower = countWhere(nearImage, {
    x0: Math.round(exportWidth * 0.2), y0: Math.round(exportHeight * 0.5),
    x1: Math.round(exportWidth * 0.8), y1: exportHeight,
  }, isRed);
  check(nearResult.acceleration === 'webgl2' && redLower > 15000,
    `large plane whose centre is behind the camera still fills the view (${redLower} red px in the lower patch)`);

  // CPU path for the same near-plane plane.
  await page.evaluate(async () => {
    const ed = window.__scene3d;
    ed.setRendererMode('cpu');
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 500))));
  });
  await wait(300);
  const cpuNear = decodePNG(await page.screenshot({ encoding: 'binary' }));
  const rectNear = await page.evaluate(() => document.getElementById('view').getBoundingClientRect().toJSON());
  const sampleX = rectNear.left + rectNear.width * 0.5;
  const sampleY = rectNear.top + rectNear.height * 0.75;
  check(isRed(rgbAt(cpuNear, sampleX, sampleY)),
    `CPU compositor also keeps the near-crossing large plane visible (${rgbAt(cpuNear, sampleX, sampleY)})`);
} catch (error) {
  errors.push(String(error?.stack || error));
} finally {
  await browser.close();
  await server.close();
}

const ok = failures.length === 0 && errors.length === 0;
console.log(JSON.stringify({ ok, checks, failures, errors, outputs: OUT }, null, 2));
process.exit(ok ? 0 : 1);
