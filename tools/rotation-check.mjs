#!/usr/bin/env node
// Circular multi-turn rotation checks.
//
// `updateModalRotation` tracks pointer orbits around the projected pivot and
// accumulates unwrapped angles. The original implementation stored pointer and
// pivot positions in the current render-buffer resolution; when a modal drag
// requested a 0.35-quality legacy/CPU preview frame mid-circle, the render
// buffer and camera dimensions changed and every later pointer sample was
// compared against stale coordinates, collapsing the orbit into a few degrees.
// These checks deliberately wait for preview frames between pointer moves on
// CPU-fallback cubes, retained WebGL2 artwork, overlays and camera view.

import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { startWorkspaceServer, launchWebGLBrowser } from './gpu-harness.mjs';

const OUT = 'out/rotation-check';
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
const angleFromHud = (text) => {
  const match = /Rotate(?:\s+[XYZ])?\s+(-?\d+)°/.exec(String(text || ''));
  return match ? Number(match[1]) : null;
};
const matrixDiff = (a, b) => {
  let max = 0;
  for (let index = 0; index < Math.min(a?.length || 0, b?.length || 0); index++) {
    max = Math.max(max, Math.abs(a[index] - b[index]));
  }
  return max;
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
  await wait(450);
  await page.evaluate(() => {
    window.__nonCanvasModalMoves = 0;
    window.addEventListener('pointermove', (event) => {
      const canvas = document.getElementById('view');
      if (canvas?.classList.contains('modal') && event.target !== canvas) window.__nonCanvasModalMoves += 1;
    });
  });

  // 1. CPU-fallback cube with real preview frames and overlay crossings.
  const cubeInfo = await page.evaluate(async () => {
    const ed = window.__scene3d;
    const cube = ed.addCube();
    await new Promise((resolve) => setTimeout(resolve, 240));
    ed.select(cube.id);
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const measured = ed.measure();
    const object = measured.objects.find((entry) => entry.id === cube.id);
    const rect = document.getElementById('view').getBoundingClientRect();
    const projected = ed.project(...object.transform.position);
    const x = rect.left + (projected[0] * rect.width) / measured.render.width;
    const y = rect.top + (projected[1] * rect.height) / measured.render.height;
    const elements = document.elementsFromPoint(x + 55, y).map((element) => element.className || element.id || element.tagName);
    window.__rotationCube = { id: cube.id, identity: object.matrix?.slice() || null };
    return {
      id: cube.id,
      x, y,
      retained: Boolean(measured.render.retained),
      renderer: measured.renderer?.effective || '',
      fallback: measured.render.fallback || '',
      elements,
    };
  });
  check(cubeInfo.retained === false,
    `cube scene uses the adaptive legacy/CPU preview path (${JSON.stringify({ renderer: cubeInfo.renderer, fallback: cubeInfo.fallback, elements: cubeInfo.elements })})`);
  const radius = 55;
  const steps = 20;
  const readState = () => page.evaluate((id) => {
    const measured = window.__scene3d.measure();
    return {
      hud: document.getElementById('modal-hud').textContent,
      angle: window.__rotationHudAngle,
      matrix: measured.objects.find((entry) => entry.id === id)?.matrix || null,
    };
  }, cubeInfo.id);
  // Expose a numeric HUD angle for the browser context? Parse in Node below.
  await page.mouse.move(cubeInfo.x + radius, cubeInfo.y);
  await wait(50);
  await page.keyboard.press('r');
  await wait(75);
  const samples = new Map();
  const angleAt = new Map();
  for (let index = 1; index <= steps * 2; index++) {
    const angle = (index / steps) * Math.PI * 2;
    await page.mouse.move(
      cubeInfo.x + radius * Math.cos(angle),
      cubeInfo.y + radius * Math.sin(angle),
    );
    // Let requestRender(0.35) actually paint before the next pointer sample.
    await wait(30);
    if (index % 5 === 0) {
      const state = await readState();
      samples.set(index, state.matrix);
      angleAt.set(index, angleFromHud(state.hud));
    }
  }
  const quarterAngles = [5, 10, 15, 20, 25, 30, 35, 40].map((step) => angleAt.get(step));
  const continuousQuarterAngles = quarterAngles.every((value, index) => (
    typeof value === 'number' && Math.abs(value - (-90 * (index + 1))) <= 7
  ));
  check(continuousQuarterAngles,
    `adaptive preview frames do not break accumulated orbit angles (${quarterAngles.join(', ')})`);
  const identity = cubeInfo.identity || await page.evaluate(() => window.__rotationCube.identity);
  const step5 = samples.get(5);
  const step10 = samples.get(10);
  const step20 = samples.get(20);
  const step25 = samples.get(25);
  const step30 = samples.get(30);
  const step40 = samples.get(40);
  check(step5 && step25 && matrixDiff(step5, step25) < 1e-3
    && step10 && step30 && matrixDiff(step10, step30) < 1e-3,
  `rotation keeps cycling beyond one full turn (step5/25 diff ${matrixDiff(step5, step25).toFixed(5)}, step10/30 diff ${matrixDiff(step10, step30).toFixed(5)})`);
  check(step20 && matrixDiff(step20, identity) < 1e-3
    && step40 && matrixDiff(step40, identity) < 1e-3
    && step25 && matrixDiff(step25, identity) > 0.2,
  `matrix visually returns after full turns and keeps rotating afterwards (360 diff ${matrixDiff(step20, identity).toFixed(5)}, 450 diff ${matrixDiff(step25, identity).toFixed(3)})`);
  const nonCanvasMoves = await page.evaluate(() => window.__nonCanvasModalMoves);
  check(nonCanvasMoves > 0,
    `pointer moves over the inspector are still forwarded to the modal (${nonCanvasMoves} moves)`);
  await page.keyboard.press('Escape');
  await wait(70);
  check(await page.evaluate(() => document.getElementById('modal-hud').hidden),
    'Escape cancels the rotation modal');

  // 2. Retained WebGL2 artwork (default logo) with the same per-step render wait.
  const logoInfo = await page.evaluate(async () => {
    const ed = window.__scene3d;
    for (const entry of ed.measure().objects) ed.remove(entry.id);
    const logo = await ed.addDocument('../corpus/3d/clip-red.svg');
    await new Promise((resolve) => setTimeout(resolve, 220));
    ed.select(logo.id);
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const measured = ed.measure();
    const object = measured.objects.find((entry) => entry.id === logo.id);
    const rect = document.getElementById('view').getBoundingClientRect();
    const projected = ed.project(...object.transform.position);
    return {
      id: logo.id,
      retained: Boolean(measured.render.retained),
      x: rect.left + (projected[0] * rect.width) / measured.render.width,
      y: rect.top + (projected[1] * rect.height) / measured.render.height,
    };
  });
  await page.mouse.move(logoInfo.x + radius, logoInfo.y);
  await wait(45);
  await page.keyboard.press('r');
  await wait(70);
  let retainedAngle = null;
  for (let index = 1; index <= steps; index++) {
    const angle = (index / steps) * Math.PI * 2;
    await page.mouse.move(
      logoInfo.x + radius * Math.cos(angle),
      logoInfo.y + radius * Math.sin(angle),
    );
    await wait(25);
    if (index === steps) {
      const state = await page.evaluate(() => ({ hud: document.getElementById('modal-hud').textContent }));
      retainedAngle = angleFromHud(state.hud);
    }
  }
  check(logoInfo.retained === true && retainedAngle != null && Math.abs(retainedAngle + 360) <= 7,
    `retained WebGL2 path still accumulates a full circular turn (retained=${logoInfo.retained}, angle=${retainedAngle})`);
  await page.keyboard.press('Escape');
  await wait(70);

  // 3. Camera selected in camera view: the eye cannot project into its own
  // view, so the rotation pivot falls back to a point on the forward axis
  // (the centre of the camera region).
  const cameraInfo = await page.evaluate(async () => {
    const ed = window.__scene3d;
    ed.setViewMode('camera');
    ed.select('camera');
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const measured = ed.measure();
    const canvas = document.getElementById('view');
    const rect = canvas.getBoundingClientRect();
    const x = rect.left + (measured.region.x + measured.region.w / 2) * rect.width / canvas.width;
    const y = rect.top + (measured.region.y + measured.region.h / 2) * rect.height / canvas.height;
    return { x, y, mode: measured.view.mode, selected: measured.selected };
  });
  await page.mouse.move(cameraInfo.x + 70, cameraInfo.y);
  await wait(45);
  await page.keyboard.press('r');
  await wait(70);
  let cameraAngle = null;
  for (let index = 1; index <= steps; index++) {
    const angle = (index / steps) * Math.PI * 2;
    await page.mouse.move(
      cameraInfo.x + 70 * Math.cos(angle),
      cameraInfo.y + 70 * Math.sin(angle),
    );
    await wait(25);
    if (index === steps) {
      const state = await page.evaluate(() => ({ hud: document.getElementById('modal-hud').textContent }));
      cameraAngle = angleFromHud(state.hud);
    }
  }
  check(cameraInfo.mode === 'camera' && cameraAngle != null && Math.abs(cameraAngle + 360) <= 7,
    `camera-view camera rotation accumulates a full turn around the axis (angle=${cameraAngle})`);
  await page.screenshot({ path: join(OUT, 'camera-view-rotation.png'), timeout: 30_000 });
} catch (error) {
  errors.push(String(error?.stack || error));
} finally {
  await browser.close();
  await server.close();
}

const ok = failures.length === 0 && errors.length === 0;
console.log(JSON.stringify({ ok, checks, failures, errors, outputs: OUT }, null, 2));
process.exit(ok ? 0 : 1);
