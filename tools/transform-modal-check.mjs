#!/usr/bin/env node
// Modal transform checks: switching G/R/S mid-transform preserves the axis
// lock; typed numeric values enter exact offset/degrees/scale and commit.

import { modalTransform, axisAngle } from '../app/editor/transform-tools.js';
import * as M4 from '../engine/src/mat4.js';
import { startWorkspaceServer, launchWebGLBrowser } from './gpu-harness.mjs';

const failures = [];
const errors = [];
let checks = 0;
const check = (condition, message) => {
  checks += 1;
  if (!condition) failures.push(message);
  else console.log(`  ok   ${message}`);
};
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// --- Pure numeric modal transforms -----------------------------------------
{
  const camera = {
    view: M4.identity(),
    type: 'perspective', fov: 60, width: 800, height: 600,
  };
  const region = { x: 0, y: 0, w: 800, h: 600 };
  const base = { action: 'grab', axis: 'x', pivot: [10, 20, 30], startFov: 48 };
  const translated = modalTransform({ modal: base, dx: 0, dy: 0, camera, region, numericValue: 12.5 });
  const moved = M4.transformPoint(translated.groupTransform, 0, 0, 0);
  check(Math.abs(moved[0] - 12.5) < 1e-9 && Math.abs(moved[1]) < 1e-9,
    `Grab X numeric 12.5 translates by 12.5 along X (${moved.map((v) => v.toFixed(2)).join(',')})`);
  const free = modalTransform({ modal: { ...base, axis: null }, dx: 0, dy: 0, camera, region, numericValue: -4 });
  check(Math.abs(free.groupTransform[12] + 4) < 1e-9 && free.groupTransform[13] === 0,
    'Grab with no axis lock maps a typed number to world X');
  const rotated = modalTransform({
    modal: { ...base, action: 'rotate', axis: 'z' }, dx: 0, dy: 0, camera, region, numericValue: 90,
  });
  const rx = M4.transformPoint(rotated.groupTransform, 11, 20, 30);
  check(Math.abs(rx[0] - 10) < 1e-6 && Math.abs(rx[1] - 21) < 1e-6,
    `Rotate Z numeric 90 rotates 90 degrees about the pivot (${rx.map((v) => v.toFixed(2)).join(',')})`);
  const scaledX = modalTransform({
    modal: { ...base, action: 'scale', axis: 'x' }, dx: 0, dy: 0, camera, region, numericValue: 2,
  });
  const sx = M4.transformPoint(scaledX.groupTransform, 12, 20, 30);
  check(Math.abs(sx[0] - 14) < 1e-6 && Math.abs(sx[1] - 20) < 1e-6,
    `Scale X numeric 2 doubles only X around the pivot (${sx.map((v) => v.toFixed(2)).join(',')})`);
  const cameraScale = modalTransform({
    modal: { ...base, action: 'scale', kind: 'camera' }, dx: 0, dy: 0, camera, region, numericValue: 2,
  });
  check(Math.abs(cameraScale.fov - 24) < 1e-9,
    `Camera Scale numeric 2 halves FOV (${cameraScale.fov})`);
}

const server = await startWorkspaceServer();
const browser = await launchWebGLBrowser();
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 800 });
  page.on('pageerror', (error) => errors.push(String(error?.stack || error)));
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
  await page.evaluateOnNewDocument(() => {
    Object.defineProperty(navigator, 'webdriver', { get: () => false });
    window.__SETPIECE_HEADLESS__ = true;
  });
  await page.goto(`${server.url}/app/scene.html`, { waitUntil: 'load', timeout: 30_000 });
  await page.waitForFunction('window.__scene3d && window.__scene3d.measure().objects.length > 0', { timeout: 30_000 });
  await wait(350);

  const setup = await page.evaluate(async () => {
    const ed = window.__scene3d;
    for (const object of ed.measure().objects) ed.remove(object.id);
    const plane = ed.addPlane();
    ed.setTransform(plane.id, { position: [20, 30, 40], rotation: [0, 0, 0], scale: [1, 1, 1] });
    ed.select(plane.id);
    ed.setViewMode('orbit');
    const canvas = document.getElementById('view');
    const rect = canvas.getBoundingClientRect();
    canvas.dispatchEvent(new PointerEvent('pointermove', {
      bubbles: true, clientX: rect.left + 300, clientY: rect.top + 250,
    }));
    await new Promise((resolve) => setTimeout(resolve, 220));
    return { planeId: plane.id, canvasRect: { left: rect.left, top: rect.top, width: rect.width, height: rect.height } };
  });

  const key = (key, options = {}) => page.evaluate(({ key, options }) => {
    window.dispatchEvent(new KeyboardEvent('keydown', {
      key, bubbles: true, cancelable: true, ...options,
    }));
  }, { key, options });

  // --- G X 10 Enter (live numeric preview then confirm) --------------------
  await key('g');
  await key('x');
  await key('1');
  await key('0');
  const numericPreview = await page.evaluate((id) => {
    const ed = window.__scene3d;
    const object = ed.measure().objects.find((entry) => entry.id === id);
    return {
      modal: ed.measure().modal,
      position: object.transform.position,
      hud: document.querySelector('.modal-number')?.textContent || '',
    };
  }, setup.planeId);
  check(numericPreview.modal?.action === 'grab' && numericPreview.modal.axis === 'x'
    && numericPreview.modal.numericText === '10' && numericPreview.hud.includes('10'),
  `typing 10 during G X shows the numeric value in the modal HUD (${JSON.stringify(numericPreview)})`);
  check(Math.abs(numericPreview.position[0] - 30) < 1e-4,
    `numeric preview moves X by 10 before confirming (${numericPreview.position.map((v) => v.toFixed(2)).join(',')})`);
  await key('Enter');
  const afterGrab = await page.evaluate((id) => {
    const ed = window.__scene3d;
    const object = ed.measure().objects.find((entry) => entry.id === id);
    return { position: object.transform.position, modal: ed.measure().modal, history: ed.historyState() };
  }, setup.planeId);
  check(afterGrab.modal === null && Math.abs(afterGrab.position[0] - 30) < 1e-4
    && Math.abs(afterGrab.position[1] - 30) < 1e-4 && Math.abs(afterGrab.position[2] - 40) < 1e-4,
  `G X 10 Enter commits an exact +10 X offset (${afterGrab.position.map((v) => v.toFixed(2)).join(',')})`);

  // --- G, switch to R (axis preserved), type 90, Enter ---------------------
  await page.evaluate((id) => window.__scene3d.setTransform(id, {
    position: [20, 30, 40], rotation: [0, 0, 0], scale: [1, 1, 1],
  }), setup.planeId);
  await key('g');
  await key('x');
  await key('r');
  const switched = await page.evaluate(() => window.__scene3d.measure().modal);
  check(switched?.action === 'rotate' && switched.axis === 'x' && switched.numericText === '',
    `pressing R during G keeps the X axis lock and switches to rotate (${JSON.stringify(switched)})`);
  await key('9');
  await key('0');
  await key('Enter');
  const afterRotate = await page.evaluate((id) => {
    const ed = window.__scene3d;
    const object = ed.measure().objects.find((entry) => entry.id === id);
    return { matrix: object.matrix, position: object.transform.position, rotation: object.transform.rotation };
  }, setup.planeId);
  const expectedRotate = M4.multiply(
    M4.translate(20, 30, 40),
    M4.multiply(axisAngle([1, 0, 0], 90), M4.translate(-20, -30, -40)),
  );
  const expectedMatrix = M4.multiply(expectedRotate, M4.translate(20, 30, 40));
  const matrixDelta = afterRotate.matrix.reduce((sum, value, index) => sum + Math.abs(value - expectedMatrix[index]), 0);
  check(matrixDelta < 1e-4 && Math.abs(afterRotate.position[0] - 20) < 1e-4,
    `G X → R X 90 Enter applies an exact 90° world-X rotation about the object pivot (delta ${matrixDelta.toExponential(2)})`);

  // --- G, switch to S (axis preserved), type 2, Enter ----------------------
  await page.evaluate((id) => window.__scene3d.setTransform(id, {
    position: [20, 30, 40], rotation: [0, 0, 0], scale: [1, 1, 1],
  }), setup.planeId);
  await key('g');
  await key('y');
  await key('s');
  const switchedScale = await page.evaluate(() => window.__scene3d.measure().modal);
  check(switchedScale?.action === 'scale' && switchedScale.axis === 'y',
    `pressing S during G Y keeps the Y axis lock (${JSON.stringify(switchedScale)})`);
  await key('2');
  const scaleModal = await page.evaluate(() => window.__scene3d.measure().modal);
  check(scaleModal?.numericText === '2', 'Scale accepts typographic numeric input');
  await key('Enter');
  const afterScale = await page.evaluate((id) => {
    const ed = window.__scene3d;
    const object = ed.measure().objects.find((entry) => entry.id === id);
    return { matrix: object.matrix, position: object.transform.position };
  }, setup.planeId);
  check(Math.abs(afterScale.matrix[0] - 1) < 1e-5 && Math.abs(afterScale.matrix[5] - 2) < 1e-5
    && Math.abs(afterScale.matrix[10] - 1) < 1e-5 && Math.abs(afterScale.position[1] - 30) < 1e-4,
  `G Y → S Y 2 Enter scales only Y by 2 around the pivot (diag ${[afterScale.matrix[0], afterScale.matrix[5], afterScale.matrix[10]].map((v) => v.toFixed(2)).join(',')})`);

  // --- Negative decimal offset + axis toggled after typing ----------------
  await page.evaluate((id) => window.__scene3d.setTransform(id, {
    position: [20, 30, 40], rotation: [0, 0, 0], scale: [1, 1, 1],
  }), setup.planeId);
  await key('g');
  await key('-');
  await key('2');
  await key('.');
  await key('5');
  await key('x');
  const negative = await page.evaluate(() => window.__scene3d.measure().modal);
  check(negative?.numericText === '-2.5' && negative.axis === 'x',
    `negative decimals stay in the numeric buffer when X locks mid-entry (${JSON.stringify(negative)})`);
  await key('Enter');
  const afterNegative = await page.evaluate((id) => {
    const ed = window.__scene3d;
    return ed.measure().objects.find((entry) => entry.id === id).transform.position;
  }, setup.planeId);
  check(Math.abs(afterNegative[0] - 17.5) < 1e-4,
    `G -2.5 X Enter moves X by -2.5 (${afterNegative.map((v) => v.toFixed(2)).join(',')})`);

  // --- Switching action mid-drag resets to the start pose, keeps axis ------
  await page.evaluate((id) => window.__scene3d.setTransform(id, {
    position: [20, 30, 40], rotation: [0, 0, 0], scale: [1, 1, 1],
  }), setup.planeId);
  await key('g');
  await key('x');
  await page.evaluate(({ canvasRect: rect }) => {
    document.getElementById('view').dispatchEvent(new PointerEvent('pointermove', {
      bubbles: true, clientX: rect.left + 390, clientY: rect.top + 250,
    }));
  }, setup);
  await wait(80);
  const dragged = await page.evaluate((id) => window.__scene3d.measure().objects.find((entry) => entry.id === id).transform.position, setup.planeId);
  check(Math.abs(dragged[0] - 20) > 1,
    `pointer drag previews a constrained X grab before switching (${dragged.map((v) => v.toFixed(2)).join(',')})`);
  await key('r');
  const resetOnSwitch = await page.evaluate((id) => {
    const ed = window.__scene3d;
    return {
      modal: ed.measure().modal,
      position: ed.measure().objects.find((entry) => entry.id === id).transform.position,
      rotation: ed.measure().objects.find((entry) => entry.id === id).transform.rotation,
    };
  }, setup.planeId);
  check(resetOnSwitch.modal?.action === 'rotate' && resetOnSwitch.modal.axis === 'x'
    && Math.abs(resetOnSwitch.position[0] - 20) < 1e-3
    && Math.abs(resetOnSwitch.rotation[0]) < 1e-3,
  `switching from a dragged grab to rotate resets the preview and preserves X (${JSON.stringify(resetOnSwitch)})`);
  await key('Escape');
  const cancelled = await page.evaluate((id) => {
    const ed = window.__scene3d;
    return {
      modal: ed.measure().modal,
      position: ed.measure().objects.find((entry) => entry.id === id).transform.position,
    };
  }, setup.planeId);
  check(cancelled.modal === null && Math.abs(cancelled.position[0] - 20) < 1e-4,
    'Escape cancels the switched transform back to the original pose');

  // --- Camera numeric move keeps axis lock ---------------------------------
  const cameraMove = await page.evaluate(async () => {
    const ed = window.__scene3d;
    ed.select('camera');
    await new Promise((resolve) => setTimeout(resolve, 100));
    const before = ed.measure().camera.transform.position.slice();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'g', bubbles: true, cancelable: true }));
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'y', bubbles: true, cancelable: true }));
    window.dispatchEvent(new KeyboardEvent('keydown', { key: '1', bubbles: true, cancelable: true }));
    window.dispatchEvent(new KeyboardEvent('keydown', { key: '5', bubbles: true, cancelable: true }));
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await new Promise((resolve) => setTimeout(resolve, 120));
    const after = ed.measure().camera.transform.position;
    return { before, after };
  });
  check(Math.abs(cameraMove.after[1] - cameraMove.before[1] - 15) < 1e-3
    && Math.abs(cameraMove.after[0] - cameraMove.before[0]) < 1e-3,
  `camera G Y 15 Enter moves the camera exactly 15 along Y (${cameraMove.before.map((v) => v.toFixed(1))} -> ${cameraMove.after.map((v) => v.toFixed(1))})`);
} catch (error) {
  errors.push(String(error?.stack || error));
} finally {
  await browser.close();
  await server.close();
}

const ok = failures.length === 0 && errors.length === 0;
console.log(JSON.stringify({ ok, checks, failures, errors }, null, 2));
process.exit(ok ? 0 : 1);
