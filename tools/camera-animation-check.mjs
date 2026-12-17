#!/usr/bin/env node
// Multi-camera and camera animation checks.
//
// Node pins schema migration, active-camera normalization, the pure camera
// animation sampler, runtime trigger actions, and the public game API. The
// browser then drives the real scene editor: outliner camera rows, Add camera,
// active switching, rename/delete/undo, scene save/load, camera animation
// authoring/preview/playback, editor Play camera switching and animation with
// authored data untouched, and the Lili renderer plugin camera contract.

import puppeteer from 'puppeteer';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { decodePNG } from '../engine/src/png-decode.js';
import { startWorkspaceServer } from './gpu-harness.mjs';
import {
  migrateSceneDocument,
  createSceneDocument,
  activeCameraFromDocument,
  OPTIONAL_SECTIONS,
} from '../engine/src/scene-schema.js';
import { sampleCameraAnimation, cameraAnimationDuration } from '../engine/src/camera-animation.js';
import * as M4 from '../engine/src/mat4.js';
import { createGame } from '../runtime/game.js';
import { createSetpieceGameApi } from '../integrations/lilis/game-api.js';

const OUT = 'out/camera-animation-check';
mkdirSync(OUT, { recursive: true });
const failures = [];
const errors = [];
let assertionCount = 0;
const check = (condition, message) => {
  assertionCount += 1;
  if (condition) console.log(`  ok  ${message}`);
  else {
    failures.push(message);
    console.error(` FAIL ${message}`);
  }
};
const near = (actual, expected, tolerance, message) => check(
  Number.isFinite(actual) && Math.abs(actual - expected) <= tolerance,
  `${message} (${Number(actual).toFixed(5)} vs ${Number(expected).toFixed(5)})`,
);
const eyeOf = (matrix) => [matrix[12], matrix[13], matrix[14]];
const expectEye = (matrix, expected, message) => {
  const eye = eyeOf(matrix);
  check(expected.every((value, index) => Math.abs(eye[index] - value) <= 1e-3),
    `${message} (${eye.map((v) => v.toFixed(2)).join(', ')} vs ${expected.join(', ')})`);
};

// --- Node: schema + sampler + runtime --------------------------------------
const migrated = migrateSceneDocument({
  format: 'setpiece.scene', version: 1, name: 'Camera migration', objects: [],
  camera: { matrix: M4.invert(M4.lookAt([10, 20, -300], [0, 0, 0], [0, 1, 0])), fov: 52 },
});
check(OPTIONAL_SECTIONS.includes('cameraAnimations'), 'cameraAnimations is an optional scene section');
check(migrated.cameras.length === 1 && migrated.cameras[0].id === 'camera'
  && migrated.cameras[0].name === 'Camera' && migrated.activeCameraId === 'camera',
  'v1 document migrates to one Camera record with activeCameraId');
near(migrated.camera.fov, 52, 1e-6, 'legacy camera mirror is preserved during migration');

const look1 = M4.invert(M4.lookAt([0, 60, -300], [0, 0, 0], [0, 1, 0]));
const look2 = M4.invert(M4.lookAt([180, 100, -240], [0, 0, 0], [0, 1, 0]));
const wideMatrix = M4.invert(M4.lookAt([0, 80, -360], [0, 20, 0], [0, 1, 0]));
const cutMatrix = M4.invert(M4.lookAt([220, 120, -260], [0, 20, 0], [0, 1, 0]));
const midCaptureMatrix = M4.invert(M4.lookAt([70, 75, -305], [0, 20, 0], [0, 1, 0]));
const liliWideMatrix = M4.invert(M4.lookAt([0, 60, -300], [0, 0, 0], [0, 1, 0]));
const liliCloseMatrix = M4.invert(M4.lookAt([180, 100, -240], [0, 0, 0], [0, 1, 0]));
const multiDoc = migrateSceneDocument({
  format: 'setpiece.scene', version: 2, name: 'Two cameras', objects: [],
  cameras: [
    { id: 'camera', name: 'Wide', matrix: look1, fov: 60 },
    { id: 'camera2', name: 'Close', matrix: look2, fov: 35 },
  ],
  activeCameraId: 'camera2',
  cameraAnimations: [{
    id: 'fly', name: 'Dolly', cameraId: 'camera2', duration: 2, loop: false,
    tracks: [
      { property: 'position', keys: [
        { time: 2, value: [40, 60, -300] },
        { time: 0, value: [180, 100, -240] },
      ] },
      { property: 'target', keys: [
        { time: 0, value: [0, 0, 0] }, { time: 2, value: [0, 20, 0] },
      ] },
      { property: 'fov', keys: [{ time: 0, value: 35 }, { time: 2, value: 55 }] },
      { property: 'notAProperty', keys: [{ time: 0, value: 1 }] },
    ],
  }],
});
check(multiDoc.cameras.length === 2 && multiDoc.cameras[1].name === 'Close',
  'multiple cameras normalize with names');
check(multiDoc.activeCameraId === 'camera2' && multiDoc.camera.fov === 35,
  'legacy camera mirror follows activeCameraId');
check(activeCameraFromDocument(multiDoc).id === 'camera2', 'activeCameraFromDocument returns the active record');
check(multiDoc.cameraAnimations.length === 1
  && multiDoc.cameraAnimations[0].tracks.length === 3
  && multiDoc.cameraAnimations[0].tracks[0].keys[0].time === 0,
  'camera animation clip normalizes/sorts keys and drops unknown properties');

const sampleClip = multiDoc.cameraAnimations[0];
const baseCamera = multiDoc.cameras.find((camera) => camera.id === 'camera2');
const sampleAt0 = sampleCameraAnimation(sampleClip, baseCamera, 0);
const sampleAt1 = sampleCameraAnimation(sampleClip, baseCamera, 1);
const sampleAt2 = sampleCameraAnimation(sampleClip, baseCamera, 2);
expectEye(sampleAt0.camera.matrix, [180, 100, -240], 'camera clip samples starting eye');
expectEye(sampleAt1.camera.matrix, [110, 80, -270], 'camera clip interpolates position');
expectEye(sampleAt2.camera.matrix, [40, 60, -300], 'camera clip samples ending eye');
near(sampleAt1.camera.fov, 45, 1e-6, 'camera clip interpolates fov');
{
  const viewPoint = M4.transformPoint(M4.invert(sampleAt1.camera.matrix), 0, 10, 0);
  check(Math.abs(viewPoint[0]) < 1e-6 && Math.abs(viewPoint[1]) < 1e-6 && viewPoint[2] > 0,
    `target track looks at the interpolated point (${viewPoint.map((v) => v.toFixed(4)).join(', ')})`);
}
check(sampleAt2.finished === true && sampleAt0.finished === false,
  'one-shot camera clip reports finished only at its end');
const stillBase = sampleCameraAnimation({ ...sampleClip, tracks: [] }, baseCamera, 0.5);
check(stillBase.camera.matrix.every((value, index) => Math.abs(value - baseCamera.matrix[index]) < 1e-9),
  'sampling without pose tracks preserves the base camera exactly');
check(cameraAnimationDuration({ duration: 0 }) === 1e-4, 'camera clip duration is bounded');

const runtimeScene = createSceneDocument({
  name: 'Runtime cameras',
  objects: [{
    id: 'player', name: 'Player', kind: 'shape',
    matrix: M4.translate(0, 20, 0), plane: { size: [20, 40], fill: '#ff8844' }, size: [20, 40],
  }],
  play: { playerObjectId: 'player', levels: ['main'] },
  cameras: [
    { id: 'camera', name: 'Wide', matrix: look1, fov: 60 },
    { id: 'camera2', name: 'Close', matrix: look2, fov: 35 },
  ],
  activeCameraId: 'camera',
  cameraAnimations: [{
    id: 'fly', name: 'Dolly', cameraId: 'camera2', duration: 2, loop: false,
    tracks: [
      { property: 'position', keys: [{ time: 0, value: [180, 100, -240] }, { time: 2, value: [40, 60, -300] }] },
      { property: 'fov', keys: [{ time: 0, value: 35 }, { time: 2, value: 55 }] },
    ],
  }],
  triggers: [{
    id: 'cutscene', shape: 'box', position: [0, 20, 0], size: [120, 120, 120], once: false,
    actions: [
      { type: 'setCamera', cameraId: 'camera2' },
      { type: 'playCameraAnimation', animationId: 'fly', loop: false },
    ],
  }],
});
const runtime = createGame({ scene: runtimeScene, input: { keys: new Set() } });
check(runtime.renderState(1).cameraId === 'camera', 'runtime defaults to scene active camera');
runtime.stepFixed();
check(runtime.renderState(1).cameraId === 'camera2'
  && runtime.renderState(1).cameraAnimation?.clipId === 'fly'
  && Math.abs(runtime.renderState(1).camera.fov - 35) < 1e-6,
  'trigger actions setCamera + playCameraAnimation start the clip on its camera');
runtime.stepFixed();
near(runtime.renderState(1).camera.fov, 35 + (55 - 35) * (1 / 120), 1e-3,
  'runtime camera animation advances one fixed step');
runtime.stepFixed();
near(runtime.renderState(1).camera.fov, 35 + (55 - 35) * (2 / 120), 1e-3,
  'runtime camera animation advances deterministically');
runtime.setCamera('camera2');
check(runtime.renderState(1).cameraId === 'camera2' && runtime.renderState(1).cameraAnimation === null,
  'runtime setCamera switches active camera and clears animation');
check(runtime.playCameraAnimation('fly', { speed: 2 }), 'runtime API starts a camera animation');
runtime.stepFixed();
near(runtime.renderState(1).camera.fov, 35 + (55 - 35) * (1 / 60), 1e-3,
  'runtime camera animation speed scales the fixed clock');
for (let index = 0; index < 60; index++) runtime.stepFixed();
check(runtime.renderState(1).cameraAnimation?.finished === true
  && runtime.renderState(1).cameraAnimation?.playing === false,
  'runtime one-shot camera animation holds its final pose');
near(runtime.renderState(1).camera.fov, 55, 1e-3, 'runtime finished camera holds final fov');
check(runtime.stopCameraAnimation() && runtime.renderState(1).cameraAnimation === null,
  'runtime stopCameraAnimation returns to the camera base pose');

const apiCalls = [];
const fakeRenderer = {
  setCamera(id) { apiCalls.push(['setCamera', id]); return true; },
  playCameraAnimation(id, options) { apiCalls.push(['playCameraAnimation', id, options]); return true; },
  stopCameraAnimation() { apiCalls.push(['stopCameraAnimation']); return true; },
  cameraState() { return { cameraId: 'camera2', animation: null, camera: baseCamera }; },
};
const api = createSetpieceGameApi({
  scene: runtimeScene,
  entities: { get: () => [] },
  renderer: fakeRenderer,
});
await api.runTriggerActions({
  triggerId: 't',
  trigger: { actions: [
    { type: 'setCamera', cameraId: 'camera2' },
    { type: 'playCameraAnimation', animationId: 'fly', loop: false, speed: 1.5 },
    { type: 'stopCameraAnimation' },
  ] },
});
check(apiCalls.length === 3 && apiCalls[0][0] === 'setCamera' && apiCalls[0][1] === 'camera2'
  && apiCalls[1][0] === 'playCameraAnimation' && apiCalls[1][1] === 'fly'
  && apiCalls[1][2].speed === 1.5 && apiCalls[2][0] === 'stopCameraAnimation',
  'public game API routes camera trigger actions to the renderer');
check(api.setCamera('camera2') && api.playCameraAnimation('fly') && api.stopCameraAnimation()
  && api.cameraState()?.cameraId === 'camera2',
  'public game API exposes camera controls');

// --- Browser editor ---------------------------------------------------------
const server = await startWorkspaceServer();
const browser = await puppeteer.launch({
  headless: true,
  args: [
    '--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu-sandbox',
    '--enable-unsafe-swiftshader', '--no-proxy-server', '--force-color-profile=srgb',
    '--disable-blink-features=AutomationControlled',
  ],
});

const settle = (page, ms = 180) => page.evaluate((wait) => new Promise((resolve) => {
  requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, wait)));
}), ms);
const screenshot = async (page, name) => {
  await settle(page, 160);
  const path = join(OUT, name);
  await page.screenshot({ path });
  return decodePNG(await (await import('node:fs/promises')).readFile(path));
};
const diffImage = (a, b, region = null) => {
  let changed = 0;
  let sum = 0;
  let count = 0;
  const x0 = region?.x ?? 0;
  const y0 = region?.y ?? 0;
  const x1 = region?.x1 ?? Math.min(a.width, b.width);
  const y1 = region?.y1 ?? Math.min(a.height, b.height);
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const index = (y * a.width + x) * 4;
      const d0 = Math.abs(a.data[index] - b.data[index]);
      const d1 = Math.abs(a.data[index + 1] - b.data[index + 1]);
      const d2 = Math.abs(a.data[index + 2] - b.data[index + 2]);
      const delta = Math.max(d0, d1, d2);
      sum += delta;
      count += 1;
      if (delta > 8) changed += 1;
    }
  }
  return { changed, pct: 100 * changed / Math.max(1, count), mean: sum / Math.max(1, count) };
};

const modalDrag = async (targetPage, key, dx, dy) => {
  const box = await targetPage.evaluate(() => {
    const rect = document.querySelector('canvas').getBoundingClientRect();
    return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
  });
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  await targetPage.mouse.move(cx, cy);
  await targetPage.keyboard.press(key);
  for (let index = 1; index <= 6; index++) {
    await targetPage.mouse.move(cx + (dx * index) / 6, cy + (dy * index) / 6);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  await new Promise((resolve) => setTimeout(resolve, 160));
  await targetPage.keyboard.press('Enter');
  await new Promise((resolve) => setTimeout(resolve, 240));
};

const page = await browser.newPage();
await page.setViewport({ width: 1280, height: 800 });
await page.evaluateOnNewDocument(() => { Object.defineProperty(navigator, 'webdriver', { get: () => false }); });
page.on('pageerror', (error) => errors.push(String(error?.stack || error)));
page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });

await page.goto(`${server.url}/app/scene.html`, { waitUntil: 'load', timeout: 30_000 });
await page.waitForFunction('window.__scene3d && window.__scene3d.measure().objects.length > 0', { timeout: 20_000 });

const setup = await page.evaluate(() => {
  const ed = window.__scene3d;
  for (const object of ed.measure().objects) ed.remove(object.id);
  ed.setRendererMode('cpu');
  ed.setRenderStyleMode('editor');
  ed.addPlane();
  ed.addPlane();
  const objects = ed.measure().objects;
  ed.setTransform(objects[0].id, { position: [-100, 0, 0], scale: [1.4, 1.4, 1] });
  ed.setTransform(objects[1].id, { position: [100, 60, 0], scale: [1, 1, 1] });
  ed.setViewMode('camera');
  return { ids: objects.map((object) => object.id), cameras: ed.cameras() };
});
check(setup.cameras.cameras.length === 1 && setup.cameras.activeCameraId === 'camera',
  'editor starts with one active camera record');

// Multi-camera UI: Add camera, outliner rows, active badge, switching, rename.
await page.click('#add-camera');
await settle(page);
let multi = await page.evaluate(() => {
  const ed = window.__scene3d;
  const rows = [...document.querySelectorAll('.object.camera')].map((row) => ({
    id: row.dataset.id,
    text: row.querySelector('.key')?.textContent,
    kind: row.querySelector('.kind')?.textContent,
    active: row.classList.contains('active-camera'),
    current: row.getAttribute('aria-current'),
  }));
  return { state: ed.cameras(), selected: ed.measure().selected, rows, count: document.getElementById('object-count')?.textContent };
});
check(multi.state.cameras.length === 2 && multi.state.activeCameraId === 'camera2',
  'Add camera creates and activates camera2');
check(multi.rows.length === 2 && multi.rows[1].active && multi.rows[1].kind === 'ACTIVE'
  && multi.rows[0].kind === 'CAM' && multi.selected?.id === 'camera2',
  'outliner lists every camera with active badge and selected id');
check(multi.count === '4 items', `outliner item count includes cameras (${multi.count})`);

const configured = await page.evaluate(({ ids, wideMatrix, cutMatrix }) => {
  const ed = window.__scene3d;
  ed.select('camera');
  ed.updateCamera('camera', {
    name: 'Wide',
    matrix: wideMatrix,
    fov: 60,
    resolution: [640, 360],
  });
  ed.select('camera2');
  ed.updateCamera('camera2', {
    name: 'Cutscene',
    matrix: cutMatrix,
    fov: 38,
    resolution: [640, 360],
  });
  ed.select('camera');
  const wideShot = ed.measure();
  return { wideCamera: wideShot.camera, active: wideShot.cameras.activeCameraId, ids };
}, { ...setup, wideMatrix, cutMatrix });
await page.evaluate(() => window.__scene3d.select('camera'));
const widePng = await screenshot(page, 'camera-wide.png');
await page.evaluate(() => window.__scene3d.select('camera2'));
const closePng = await screenshot(page, 'camera-close.png');
const cameraShotDiff = diffImage(widePng, closePng, { x: 320, y: 60, x1: 1260, y1: 760 });
check(cameraShotDiff.changed > 3000,
  `switching active camera changes rendered pixels (${cameraShotDiff.changed} px)`);

const docCheck = await page.evaluate(async () => {
  const ed = window.__scene3d;
  const doc = await ed.sceneJSON();
  return {
    doc,
    active: ed.cameras().activeCameraId,
    before: ed.cameras(),
  };
});
check(docCheck.doc.cameras?.length === 2 && docCheck.doc.activeCameraId === 'camera2'
  && docCheck.doc.cameras[1].name === 'Cutscene',
  'scene.json serializes cameras and activeCameraId');
check(docCheck.doc.camera.fov === 38 && docCheck.before.cameras.find((c) => c.id === 'camera2').active,
  'legacy scene.camera mirrors the active camera');

const reloaded = await page.evaluate(async (doc) => {
  const ed = window.__scene3d;
  await ed.applySceneJSON(doc);
  ed.setViewMode('camera');
  ed.select('camera2');
  return { cameras: ed.cameras(), camera: ed.measure().camera };
}, docCheck.doc);
check(reloaded.cameras.cameras.length === 2 && reloaded.cameras.activeCameraId === 'camera2'
  && reloaded.camera.name === 'Cutscene' && reloaded.camera.fov === 38,
  'scene reload restores cameras and active camera');

const undoCamera = await page.evaluate(() => {
  const ed = window.__scene3d;
  const before = ed.cameras().cameras.length;
  ed.removeCamera('camera2');
  const removed = ed.cameras().cameras.length;
  ed.undo();
  const restored = ed.cameras();
  return { before, removed, restored };
});
check(undoCamera.before === 2 && undoCamera.removed === 1 && undoCamera.restored.cameras.length === 2
  && undoCamera.restored.cameras.some((camera) => camera.id === 'camera2' && camera.name === 'Cutscene'),
  'remove camera is one undo step and restores the record');
await page.evaluate(() => { window.__scene3d.select('camera2'); window.__scene3d.redo(); window.__scene3d.undo(); });

// Selecting a camera in the world never enters Camera view by itself; a
// double-click on the camera icon (or row) is the explicit view entry.
const orbitEntry = await page.evaluate(async () => {
  const ed = window.__scene3d;
  ed.setViewMode('orbit');
  ed.setTarget(80, 90, -300);
  ed.setView(0, 5, 0.5);
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  ed.select('camera2');
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  const measured = ed.measure();
  return {
    mode: measured.mode,
    active: measured.cameras.activeCameraId,
    debug: measured.cameraDebug,
  };
});
check(orbitEntry.mode === 'orbit' && orbitEntry.active === 'camera2',
  'selecting a camera keeps Orbit view');
const screenPointForCamera = async (id) => page.evaluate((cameraId) => {
  const measured = window.__scene3d.measure();
  const entry = measured.cameraDebug.find((camera) => camera.id === cameraId);
  if (!entry?.screen) return null;
  const canvas = document.getElementById('view');
  const rect = canvas.getBoundingClientRect();
  return {
    x: rect.left + entry.screen[0] * rect.width / canvas.width,
    y: rect.top + entry.screen[1] * rect.height / canvas.height,
  };
}, id);
const camera1Point = await screenPointForCamera('camera');
check(Boolean(camera1Point), `active cameras are drawn in Orbit view for picking (${JSON.stringify(orbitEntry.debug?.map((c) => [c.id, c.screen]))})`);
if (camera1Point) {
  await page.mouse.click(camera1Point.x, camera1Point.y);
  await settle(page, 120);
  const clicked = await page.evaluate(() => {
    const measured = window.__scene3d.measure();
    return { mode: measured.mode, active: measured.cameras.activeCameraId, selected: measured.selected };
  });
  check(clicked.mode === 'orbit' && clicked.active === 'camera'
    && clicked.selected?.kind === 'camera' && clicked.selected?.id === 'camera',
    'single-clicking a camera in the world selects it without entering Camera view');
}
const camera2Point = await screenPointForCamera('camera2');
if (camera2Point) {
  await page.mouse.click(camera2Point.x, camera2Point.y);
  await new Promise((resolve) => setTimeout(resolve, 70));
  await page.evaluate(({ x, y }) => {
    document.getElementById('view').dispatchEvent(new MouseEvent('dblclick', {
      bubbles: true, cancelable: true, clientX: x, clientY: y,
    }));
  }, camera2Point);
  await settle(page, 180);
  const dbl = await page.evaluate(() => {
    const measured = window.__scene3d.measure();
    return { mode: measured.mode, active: measured.cameras.activeCameraId, selected: measured.selected };
  });
  check(dbl.mode === 'camera' && dbl.active === 'camera2'
    && dbl.selected?.kind === 'camera' && dbl.selected?.id === 'camera2',
    `double-clicking a camera in the world enters its Camera view (${JSON.stringify({ dbl, camera1Point, camera2Point, screens: orbitEntry.debug?.map((c) => [c.id, c.screen]) })})`);
} else {
  check(false, `camera2 is pickable in Orbit view for double-click view entry (${JSON.stringify(orbitEntry.debug)})`);
}

// Camera animation authoring UI + preview.
await page.evaluate(() => window.__scene3d.select('camera2'));
const inspectorVisible = await page.evaluate(() => ({
  hidden: document.getElementById('camera-animation-controls')?.hidden,
  clipSelect: Boolean(document.getElementById('camera-clip-select')),
  capture: Boolean(document.getElementById('camera-key-capture')),
}));
check(inspectorVisible.hidden === false && inspectorVisible.clipSelect && inspectorVisible.capture,
  'camera inspector shows the camera animation controls');

const created = await page.evaluate(() => {
  const ed = window.__scene3d;
  const clip = ed.createCameraAnimation({ name: 'Dolly', cameraId: 'camera2', duration: 2, loop: false, capturePose: false });
  ed.setCameraAnimationKey({ clipId: clip.id, property: 'position', time: 0, value: [220, 120, -260] });
  ed.setCameraAnimationKey({ clipId: clip.id, property: 'position', time: 2, value: [20, 60, -320] });
  ed.setCameraAnimationKey({ clipId: clip.id, property: 'target', time: 0, value: [0, 20, 0] });
  ed.setCameraAnimationKey({ clipId: clip.id, property: 'target', time: 2, value: [0, 20, 0] });
  ed.setCameraAnimationKey({ clipId: clip.id, property: 'fov', time: 0, value: 38 });
  ed.setCameraAnimationKey({ clipId: clip.id, property: 'fov', time: 2, value: 56 });
  ed.setCameraAnimationTime(0);
  return { clip: ed.cameraAnimations()[0], state: ed.cameraAnimationState() };
});
check(created.clip.cameraId === 'camera2' && created.clip.tracks.length === 3,
  'camera animation clip stores position/target/fov tracks');
check(created.state.previewActive && created.state.camera && created.state.time === 0,
  'scrubbing activates non-destructive camera preview');
const orbitPreview = await page.evaluate(async () => {
  const ed = window.__scene3d;
  ed.setViewMode('orbit');
  ed.setTarget(100, 90, -280);
  ed.setView(0, 5, 0.5);
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  ed.setCameraAnimationTime(1);
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  const measured = ed.measure();
  const debug = measured.cameraDebug.find((camera) => camera.id === 'camera2');
  return { mode: measured.mode, debug, state: ed.cameraAnimationState() };
});
check(orbitPreview.mode === 'orbit',
  'camera clip scrub keeps Orbit view instead of forcing Camera view');
expectEye(orbitPreview.debug?.matrix || [], [120, 90, -290],
  'Orbit view draws the selected camera at its previewed keyframe pose');
expectEye(orbitPreview.debug?.authoredMatrix || [], [220, 120, -260],
  'Orbit view keeps the authored camera pose separately');
check(orbitPreview.debug?.ghost === true,
  'Orbit view draws an authored-pose ghost while previewing a camera keyframe');
await page.evaluate(() => {
  window.__scene3d.setViewMode('camera');
  window.__scene3d.setCameraAnimationTime(0);
});
const authoredBefore = await page.evaluate(() => window.__scene3d.measure().camera.matrix.slice());
const frame0 = await screenshot(page, 'camera-anim-0.png');
const frame1 = await page.evaluate(() => {
  window.__scene3d.setCameraAnimationTime(1);
  return window.__scene3d.cameraAnimationState();
});
const frame1Png = await screenshot(page, 'camera-anim-1.png');
const frame2 = await page.evaluate(() => {
  window.__scene3d.setCameraAnimationTime(2);
  return window.__scene3d.cameraAnimationState();
});
const frame2Png = await screenshot(page, 'camera-anim-2.png');
expectEye(frame1.camera.matrix, [120, 90, -290], 'editor preview samples midpoint eye');
expectEye(frame2.camera.matrix, [20, 60, -320], 'editor preview samples end eye');
near(frame1.camera.fov, 47, 1e-6, 'editor preview samples midpoint fov');
const animDiff01 = diffImage(frame0, frame1Png, { x: 320, y: 60, x1: 1260, y1: 760 });
const animDiff02 = diffImage(frame0, frame2Png, { x: 320, y: 60, x1: 1260, y1: 760 });
check(animDiff01.changed > 1000 && animDiff02.changed > 1000,
  `camera preview changes rendered frames (${animDiff01.changed}, ${animDiff02.changed} px)`);
const authoredDuringPreview = await page.evaluate(() => window.__scene3d.measure().camera.matrix.slice());
check(authoredDuringPreview.every((value, index) => Math.abs(value - authoredBefore[index]) < 1e-9),
  'camera preview never mutates the authored camera');

const playback = await page.evaluate(() => {
  const ed = window.__scene3d;
  ed.stopCameraAnimation();
  const started = ed.playCameraAnimation();
  const a = ed.advanceCameraAnimation(0.5);
  const b = ed.advanceCameraAnimation(0.75);
  const c = ed.advanceCameraAnimation(1.5);
  const afterPause = ed.cameraAnimationState();
  ed.stopCameraAnimation();
  return { started, a, b, c, afterPause, stopped: ed.cameraAnimationState() };
});
check(playback.a.time === 0.5 && Math.abs(playback.b.time - 1.25) < 1e-6
  && playback.c.time === 2 && playback.afterPause.playing === false,
  'editor camera preview advances deterministically and stops at one-shot end');
check(playback.stopped.previewActive === false && playback.stopped.camera === null,
  'Stop camera preview returns to the authored camera view');

const uiClip = await page.evaluate(({ midCaptureMatrix }) => {
  const ed = window.__scene3d;
  const select = document.getElementById('camera-clip-select');
  const duration = document.getElementById('camera-clip-duration');
  const scrub = document.getElementById('camera-clip-scrub');
  const options = [...select.options].map((option) => option.value);
  const before = ed.cameraAnimations()[0];
  scrub.value = '1.5';
  scrub.dispatchEvent(new Event('input', { bubbles: true }));
  const atHalf = ed.cameraAnimationState();
  const keyCountBefore = before.tracks.reduce((sum, track) => sum + track.keys.length, 0);
  // Put the authored camera on the linear midpoint pose before Capture key so
  // the added 1.5 s key does not alter the authored 0..2 s motion.
  ed.updateCamera('camera2', { matrix: midCaptureMatrix, fov: 51.5 });
  document.getElementById('camera-key-capture').click();
  const after = ed.cameraAnimations()[0];
  const keyCountAfter = after.tracks.reduce((sum, track) => sum + track.keys.length, 0);
  return { options, duration: duration.value, atHalf, keyCountBefore, keyCountAfter };
}, { midCaptureMatrix });
check(uiClip.options.includes(created.clip.id) && Math.abs(Number(uiClip.duration) - 2) < 1e-6,
  'camera animation UI lists the clip and duration');
check(uiClip.atHalf.time === 1.5 && uiClip.atHalf.previewActive,
  'camera scrubber previews the clip at the requested time');
check(uiClip.keyCountAfter > uiClip.keyCountBefore,
  `Capture key writes all camera channels at the playhead (${uiClip.keyCountBefore} -> ${uiClip.keyCountAfter})`);

const persistedAnim = await page.evaluate(async () => {
  const ed = window.__scene3d;
  const doc = await ed.sceneJSON();
  await ed.applySceneJSON(doc);
  ed.select('camera2');
  ed.setCameraAnimationTime(1);
  return {
    doc,
    animations: ed.cameraAnimations(),
    state: ed.cameraAnimationState(),
  };
});
check(persistedAnim.doc.cameraAnimations?.length === 1
  && persistedAnim.doc.cameraAnimations[0].tracks.length >= 3
  && persistedAnim.animations[0].id === created.clip.id,
  'scene.json round-trips camera animation clips');
expectEye(persistedAnim.state.camera.matrix, [120, 90, -290],
  'camera animation survives scene save/load with identical sample');
await page.evaluate(() => window.__scene3d.stopCameraAnimation());

// Timeline camera mode: Add key must create/append keys for the selected camera
// instead of silently doing nothing (the reported UI failure).
const timelineCam = await page.evaluate(async () => {
  const ed = window.__scene3d;
  const temp = ed.addCamera({ name: 'Timeline Cam' });
  document.getElementById('workbench-timeline').click();
  await new Promise((resolve) => setTimeout(resolve, 180));
  const properties = [...document.getElementById('timeline-property').options].map((option) => option.value);
  document.getElementById('timeline-add-key').click();
  await new Promise((resolve) => setTimeout(resolve, 120));
  const firstClip = ed.cameraAnimations().find((clip) => clip.cameraId === temp.id);
  const firstKeys = firstClip?.tracks.find((track) => track.property === 'position')?.keys.length || 0;
  const scrub = document.getElementById('timeline-scrub');
  scrub.value = '0.4';
  scrub.dispatchEvent(new Event('input', { bubbles: true }));
  await new Promise((resolve) => setTimeout(resolve, 80));
  ed.setCamera({ position: [-50, 70, -400], rotation: [5, -10, 0], fov: 50, resolution: [1280, 800] });
  const inputs = ['timeline-value-x', 'timeline-value-y', 'timeline-value-z']
    .map((id) => document.getElementById(id).value);
  document.getElementById('timeline-add-key').click();
  await new Promise((resolve) => setTimeout(resolve, 120));
  const secondClip = ed.cameraAnimations().find((clip) => clip.id === firstClip.id);
  const positionTrack = secondClip?.tracks.find((track) => track.property === 'position');
  const state = ed.timelineState();
  const trackRows = [...document.querySelectorAll('.timeline-track')].map((row) => row.textContent);
  const selectedBeforeDelete = Boolean(ed.timelineState().selection);
  document.getElementById('timeline-delete-key').click();
  await new Promise((resolve) => setTimeout(resolve, 100));
  const afterDelete = ed.cameraAnimations().find((clip) => clip.id === firstClip.id)
    ?.tracks.find((track) => track.property === 'position')?.keys.length || 0;
  const clipId = firstClip.id;
  ed.deleteCameraAnimation(clipId);
  ed.stopCameraAnimation();
  ed.removeCamera(temp.id);
  document.getElementById('workbench-close').click();
  ed.select('camera2');
  ed.setViewMode('camera');
  await new Promise((resolve) => setTimeout(resolve, 80));
  return {
    properties, clipId, firstKeys, inputs, secondClip, positionTrack, state,
    trackRows, selectedBeforeDelete, afterDelete,
    cameras: ed.cameras(),
    clips: ed.cameraAnimations(),
  };
});
check(timelineCam.properties.includes('target') && timelineCam.properties.includes('fov')
  && timelineCam.properties.includes('warp') && timelineCam.properties.includes('orthoHeight'),
  'Timeline property list switches to camera channels when a camera is selected');
check(Boolean(timelineCam.clipId) && timelineCam.firstKeys === 1 && timelineCam.trackRows.length >= 1,
  `Timeline Add key creates a camera clip and key (${timelineCam.firstKeys} key, rows ${timelineCam.trackRows.length})`);
check(timelineCam.positionTrack?.keys.length === 2
  && Math.abs(timelineCam.positionTrack.keys[1].value[0] + 50) < 1e-6
  && timelineCam.inputs[0] === '-50',
  'Timeline Add key appends a key from the moved camera pose at the playhead');
check(timelineCam.state.cameraMode === true && timelineCam.state.cameraTime === 0.4
  && timelineCam.selectedBeforeDelete && timelineCam.afterDelete === 1,
  'Timeline camera key selection, preview time and Delete key work');
check(timelineCam.cameras.cameras.length === 2 && timelineCam.cameras.activeCameraId === 'camera2'
  && timelineCam.clips.length === 1 && timelineCam.clips[0].id === created.clip.id,
  'Timeline camera test cleans up its temporary camera/clip and restores camera2');

// Transforming the camera while its Timeline clip is active edits keys at the
// playhead (G/R/S + inspector), like vector part keyframing, and leaves the
// authored camera record untouched.
const camKeySetup = await page.evaluate(async () => {
  const ed = window.__scene3d;
  const temp = ed.addCamera({ name: 'Key Edit Cam' });
  ed.setViewMode('orbit');
  ed.setTarget(70, 75, -300);
  ed.setView(0, 5, 0.5);
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  document.getElementById('workbench-timeline').click();
  await new Promise((resolve) => setTimeout(resolve, 150));
  const prop = document.getElementById('timeline-property');
  prop.value = 'position';
  prop.dispatchEvent(new Event('change', { bubbles: true }));
  document.getElementById('timeline-add-key').click();
  await new Promise((resolve) => setTimeout(resolve, 120));
  const scrub = document.getElementById('timeline-scrub');
  scrub.value = '0.4';
  scrub.dispatchEvent(new Event('input', { bubbles: true }));
  await new Promise((resolve) => setTimeout(resolve, 100));
  document.getElementById('timeline-add-key').click();
  await new Promise((resolve) => setTimeout(resolve, 120));
  const clip = ed.cameraAnimations().find((entry) => entry.cameraId === temp.id);
  return {
    tempId: temp.id,
    clipId: clip.id,
    baseMatrix: ed.measure().camera.matrix.slice(),
    baseFov: ed.measure().camera.fov,
    state: ed.timelineState(),
  };
});
check(camKeySetup.state.cameraMode === true && camKeySetup.state.cameraTime === 0.4,
  'camera Timeline clip is active for keyframe transform editing');
await modalDrag(page, 'g', 90, 24);
const camAfterG = await page.evaluate(({ clipId, tempId }) => {
  const ed = window.__scene3d;
  const clip = ed.cameraAnimations().find((entry) => entry.id === clipId);
  const position = clip?.tracks.find((track) => track.property === 'position');
  const key = position?.keys.find((entry) => Math.abs(entry.time - 0.4) < 1e-4);
  const measured = ed.measure();
  return {
    key: key?.value || null,
    baseMatrix: measured.camera.matrix.slice(),
    preview: measured.cameraAnimation?.camera?.matrix?.slice() || null,
    mode: measured.mode,
    debug: measured.cameraDebug.find((camera) => camera.id === tempId),
  };
}, { clipId: camKeySetup.clipId, tempId: camKeySetup.tempId });
check(camAfterG.key && Math.abs(camAfterG.key[0] - camKeySetup.baseMatrix[12]) > 1,
  `G updates the camera position key at the playhead (${camAfterG.key?.map((v) => v.toFixed(2)).join(', ')})`);
check(camAfterG.baseMatrix.every((value, index) => Math.abs(value - camKeySetup.baseMatrix[index]) < 1e-9)
  && camAfterG.preview && Math.abs(camAfterG.preview[12] - camAfterG.key[0]) < 1e-3,
  'camera G key edit leaves the authored camera untouched and preview follows the key');
check(camAfterG.mode === 'orbit' && camAfterG.debug?.ghost === true
  && Math.abs(camAfterG.debug?.matrix?.[12] - camAfterG.key[0]) < 1e-3,
  'Orbit view shows the moving preview camera with a ghost at its authored pose while editing a key');
await modalDrag(page, 'r', 55, 0);
const camAfterR = await page.evaluate(({ clipId, baseMatrix }) => {
  const ed = window.__scene3d;
  const clip = ed.cameraAnimations().find((entry) => entry.id === clipId);
  const rotation = clip?.tracks.find((track) => track.property === 'rotation');
  const key = rotation?.keys.find((entry) => Math.abs(entry.time - 0.4) < 1e-4);
  const baseRotation = M4.decompose(baseMatrix).rotation;
  return {
    key: key?.value || null,
    baseRotation,
    baseMatrix: ed.measure().camera.matrix.slice(),
  };
}, { clipId: camKeySetup.clipId, baseMatrix: camKeySetup.baseMatrix }).catch(() => null);
// M4 is not a browser global; read the authored rotation through a separate evaluate.
let camRotationCheck = null;
if (!camAfterR) {
  camRotationCheck = await page.evaluate(({ clipId, baseMatrix }) => {
    const ed = window.__scene3d;
    const clip = ed.cameraAnimations().find((entry) => entry.id === clipId);
    const rotation = clip?.tracks.find((track) => track.property === 'rotation');
    const key = rotation?.keys.find((entry) => Math.abs(entry.time - 0.4) < 1e-4);
    return {
      key: key?.value || null,
      baseRotation: ed.measure().camera.transform.rotation,
      baseMatrix: ed.measure().camera.matrix.slice(),
    };
  }, { clipId: camKeySetup.clipId, baseMatrix: camKeySetup.baseMatrix });
}
const camRot = camRotationCheck || camAfterR;
check(camRot?.key && Math.abs(camRot.key[1] - camRot.baseRotation[1]) > 1e-3,
  `R updates the camera rotation key at the playhead (${camRot?.key?.map((v) => v.toFixed(2)).join(', ')})`);
await modalDrag(page, 's', 60, -20);
const camAfterS = await page.evaluate((clipId) => {
  const ed = window.__scene3d;
  const clip = ed.cameraAnimations().find((entry) => entry.id === clipId);
  const fov= clip?.tracks.find((track) => track.property === 'fov');
  const key = fov?.keys.find((entry) => Math.abs(entry.time - 0.4) < 1e-4);
  return { key: key?.value ?? null, baseFov: ed.measure().camera.fov };
}, camKeySetup.clipId);
check(camAfterS.key != null && Math.abs(camAfterS.key - camKeySetup.baseFov) > 1
  && Math.abs(camAfterS.baseFov - camKeySetup.baseFov) < 1e-6,
  `S updates the camera fov key and leaves authored fov untouched (${camAfterS.key} vs ${camKeySetup.baseFov})`);
const camInspectorEdit = await page.evaluate(async (clipId) => {
  const ed = window.__scene3d;
  const input = document.getElementById('pos-x');
  input.value = '42';
  input.dispatchEvent(new Event('change', { bubbles: true }));
  await new Promise((resolve) => setTimeout(resolve, 140));
  const clip = ed.cameraAnimations().find((entry) => entry.id === clipId);
  const position = clip?.tracks.find((track) => track.property === 'position');
  const key = position?.keys.find((entry) => Math.abs(entry.time - 0.4) < 1e-4);
  return {
    keyX: key?.value?.[0] ?? null,
    baseX: ed.measure().camera.matrix[12],
    previewX: ed.measure().cameraAnimation?.camera?.matrix?.[12] ?? null,
  };
}, camKeySetup.clipId);
check(Math.abs(camInspectorEdit.keyX - 42) < 1e-4 && Math.abs(camInspectorEdit.previewX - 42) < 1e-3
  && Math.abs(camInspectorEdit.baseX - camKeySetup.baseMatrix[12]) < 1e-6,
  'camera inspector edit updates the keyframe at the playhead, not the authored camera');
const camKeyCleanup = await page.evaluate(({ tempId, clipId }) => {
  const ed = window.__scene3d;
  ed.deleteCameraAnimation(clipId);
  ed.stopCameraAnimation();
  ed.removeCamera(tempId);
  document.getElementById('workbench-close').click();
  ed.select('camera2');
  ed.setViewMode('camera');
  return { cameras: ed.cameras().cameras.length, clips: ed.cameraAnimations().length };
}, { tempId: camKeySetup.tempId, clipId: camKeySetup.clipId });
check(camKeyCleanup.cameras === 2 && camKeyCleanup.clips === 1,
  'camera key-edit test cleans up its temporary camera and clip');

// Editor Play camera switching + camera animation without mutating authored data.
const playSetup = await page.evaluate(async ({ wideMatrix, cutMatrix }) => {
  const ed = window.__scene3d;
  ed.select('camera2');
  ed.updateCamera('camera2', { matrix: cutMatrix, fov: 38 });
  ed.select('camera');
  ed.updateCamera('camera', { matrix: wideMatrix, fov: 60 });
  ed.select('camera2');
  ed.setViewMode('orbit');
  const authored = ed.cameras();
  await ed.play();
  ed.pausePlay();
  return { authored, state: ed.playState(), mode: ed.measure().mode };
}, { wideMatrix, cutMatrix });
check(playSetup.state.cameraId === 'camera2' && playSetup.state.camera?.id === 'camera2'
  && playSetup.mode === 'camera',
  'Play starts on the authored active camera');
const playShot2 = await screenshot(page, 'play-camera2.png');
const playSwitched = await page.evaluate(() => {
  const ed = window.__scene3d;
  ed.playSetCamera('camera');
  return { state: ed.playState(), authored: ed.cameras(), mode: ed.measure().mode };
});
check(playSwitched.state.cameraId === 'camera' && playSwitched.state.camera?.fov === 60,
  'Play camera switch changes the runtime camera');
const playShot1 = await screenshot(page, 'play-camera1.png');
const playDiff = diffImage(playShot2, playShot1, { x: 320, y: 60, x1: 1260, y1: 760 });
check(playDiff.changed > 1000, `Play renders through the switched camera (${playDiff.changed} px)`);
check(JSON.stringify(playSwitched.authored) === JSON.stringify(playSetup.authored),
  'Play camera switching leaves authored camera records untouched');

const playAnim = await page.evaluate(() => {
  const ed = window.__scene3d;
  const clip = ed.cameraAnimations()[0];
  const started = ed.startPlayCameraAnimation(clip.id);
  ed.playAdvance(60);
  const mid = ed.playState();
  const midShot = ed.measure().camera.matrix.slice();
  ed.playAdvance(90);
  const done = ed.playState();
  return {
    started, mid, done, midShot,
    authored: ed.cameras(),
    playCamera: ed.playState().camera,
  };
});
check(playAnim.started && playAnim.mid.cameraId === 'camera2'
  && playAnim.mid.cameraAnimation?.clipId === created.clip.id,
  'Play plays the camera animation bound to its camera');
near(playAnim.mid.camera.fov, 47, 1e-3, 'Play runtime camera samples the mid-clip fov');
expectEye(playAnim.mid.camera.matrix, [120, 90, -290], 'Play runtime camera samples the mid-clip eye');
check(playAnim.done.cameraAnimation?.finished === true && playAnim.done.cameraAnimation?.playing === false,
  'Play one-shot camera animation holds its final pose');
near(playAnim.done.camera.fov, 56, 1e-3, 'Play finished camera holds final fov');
const playShotAnim = await screenshot(page, 'play-camera-anim-done.png');
check(diffImage(playShot1, playShotAnim, { x: 320, y: 60, x1: 1260, y1: 760 }).changed > 1000,
  'Play renders the animated camera pose');
check(JSON.stringify(playAnim.authored) === JSON.stringify(playSetup.authored),
  'Play camera animation leaves authored camera records untouched');

const deterministic = await page.evaluate(async () => {
  const ed = window.__scene3d;
  const clip = ed.cameraAnimations()[0];
  const run = async () => {
    ed.stopPlay();
    await ed.play();
    ed.pausePlay();
    ed.startPlayCameraAnimation(clip.id);
    ed.playAdvance(45);
    const snapshot = ed.playState().snapshot;
    const state = ed.playState();
    return { snapshot, camera: state.camera, animation: state.cameraAnimation };
  };
  const first = await run();
  const second = await run();
  ed.stopPlay();
  return { first, second, mode: ed.measure().mode, authored: ed.cameras(), doc: await ed.sceneJSON() };
});
check(JSON.stringify(deterministic.first) === JSON.stringify(deterministic.second),
  'two Play camera animation runs match bit-for-bit');
check(deterministic.mode === 'orbit' && deterministic.doc.cameras.length === 2
  && deterministic.doc.activeCameraId === 'camera2',
  'Stop restores the authored view and leaves camera data intact');

// Any object kind gets the same Timeline Add key + transform keyframing:
// Add key auto-creates a clip for a plane/shape with no clip yet, and G/S edit
// the key at the playhead instead of moving the authored base matrix.
const objectKeySetup = await page.evaluate(async () => {
  const ed = window.__scene3d;
  ed.setViewMode('orbit');
  ed.addPlane();
  const objects = ed.measure().objects;
  const plane = objects[objects.length - 1];
  ed.select(plane.id);
  document.getElementById('workbench-timeline').click();
  await new Promise((resolve) => setTimeout(resolve, 150));
  const clipsBefore = ed.animations().length;
  document.getElementById('timeline-add-key').click();
  await new Promise((resolve) => setTimeout(resolve, 130));
  const scrub = document.getElementById('timeline-scrub');
  scrub.value = '0.5';
  scrub.dispatchEvent(new Event('input', { bubbles: true }));
  await new Promise((resolve) => setTimeout(resolve, 100));
  return {
    planeId: plane.id,
    clipsBefore,
    clips: ed.animations(),
    baseMatrix: plane.matrix.slice(),
    state: ed.timelineState(),
  };
});
check(objectKeySetup.clips.length === objectKeySetup.clipsBefore + 1
  && objectKeySetup.clips.at(-1).tracks.some((track) => track.target === objectKeySetup.planeId),
  'Timeline Add key auto-creates an object clip for a plane/shape');
await modalDrag(page, 'g', 70, 16);
const objectAfterG = await page.evaluate((planeId) => {
  const ed = window.__scene3d;
  const plane = ed.measure().objects.find((object) => object.id === planeId);
  const clip = ed.animations().find((entry) => entry.tracks.some((track) => track.target === planeId));
  const track = clip?.tracks.find((entry) => entry.target === planeId && entry.property === 'position');
  const key = track?.keys.find((entry) => Math.abs(entry.time - 0.5) < 1e-4);
  return {
    key: key?.value || null,
    baseMatrix: plane.matrix.slice(),
    displayMatrix: plane.displayMatrix.slice(),
  };
}, objectKeySetup.planeId);
check(objectAfterG.key && (Math.abs(objectAfterG.key[0]) > 0.5 || Math.abs(objectAfterG.key[1]) > 0.5)
  && objectAfterG.baseMatrix.every((value, index) => Math.abs(value - objectKeySetup.baseMatrix[index]) < 1e-9),
  'G on a plane updates its keyframe offset and leaves the authored matrix untouched');
check(objectAfterG.displayMatrix.some((value, index) => Math.abs(value - objectAfterG.baseMatrix[index]) > 1e-3),
  'plane keyframe preview follows the updated key');
const objectInspectorEdit = await page.evaluate(async (planeId) => {
  const ed = window.__scene3d;
  const input = document.getElementById('pos-x');
  input.value = '63';
  input.dispatchEvent(new Event('change', { bubbles: true }));
  await new Promise((resolve) => setTimeout(resolve, 130));
  const plane = ed.measure().objects.find((object) => object.id === planeId);
  const clip = ed.animations().find((entry) => entry.tracks.some((track) => track.target === planeId));
  const key = clip?.tracks.find((entry) => entry.target === planeId && entry.property === 'position')
    ?.keys.find((entry) => Math.abs(entry.time - 0.5) < 1e-4);
  return { keyX: key?.value?.[0] ?? null, base: plane.matrix.slice() };
}, objectKeySetup.planeId);
check(Math.abs(objectInspectorEdit.keyX - (63 - objectKeySetup.baseMatrix[12])) < 1e-4
  && objectInspectorEdit.base.every((value, index) => Math.abs(value - objectKeySetup.baseMatrix[index]) < 1e-9),
  'plane inspector edit writes the keyframe at the playhead, not the authored object');
await page.evaluate((planeId) => {
  const ed = window.__scene3d;
  ed.remove(planeId);
  document.getElementById('workbench-close').click();
  ed.clearAnimationPreview();
  ed.select('camera2');
  ed.setViewMode('camera');
}, objectKeySetup.planeId);

// --- Lili renderer plugin camera contract -----------------------------------
const liliPage = await browser.newPage();
await liliPage.setViewport({ width: 640, height: 480 });
await liliPage.evaluateOnNewDocument(() => { Object.defineProperty(navigator, 'webdriver', { get: () => false }); });
liliPage.on('pageerror', (error) => errors.push(`Lili renderer: ${error?.stack || error}`));
await liliPage.goto(`${server.url}/app/index.html`, { waitUntil: 'load', timeout: 20_000 });
const liliResult = await liliPage.evaluate(async ({ wideMatrix, closeMatrix }) => {
  const { createSetpiecePlugin } = await import('/integrations/lilis/renderer.js');
  const scene = {
    format: 'setpiece.scene', version: 2, name: 'Lili cameras', assets: {},
    cameras: [
      { id: 'camera', name: 'Wide', matrix: wideMatrix, fov: 60, resolution: [320, 240] },
      { id: 'camera2', name: 'Close', matrix: closeMatrix, fov: 35, resolution: [320, 240] },
    ],
    activeCameraId: 'camera',
    cameraAnimations: [{
      id: 'fly', name: 'Dolly', cameraId: 'camera2', duration: 2, loop: false,
      tracks: [
        { property: 'position', keys: [{ time: 0, value: [180, 100, -240] }, { time: 2, value: [40, 60, -300] }] },
        { property: 'fov', keys: [{ time: 0, value: 35 }, { time: 2, value: 55 }] },
      ],
    }],
    objects: [{
      id: 'prop', name: 'Prop', kind: 'shape', matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
      plane: { size: [60, 60], fill: '#ff9944' }, size: [60, 60],
    }],
  };
  const entity = { id: 'prop', setpieceId: 'prop', x: 0, y: 0, z: 0, visible: true, opacity: 1,
    renderPriority: 0, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } };
  const entities = { get: () => [entity] };
  const plugin = createSetpiecePlugin(entities, { scene, width: 320, height: 240 });
  await plugin.mount();
  plugin.render();
  const start = plugin.cameraState();
  plugin.setCamera('camera2');
  plugin.render();
  const switched = plugin.cameraState();
  plugin.playCameraAnimation('fly');
  for (let index = 0; index < 60; index++) plugin.tick({ delta: 1000 / 60 });
  plugin.render();
  const mid = plugin.cameraState();
  for (let index = 0; index < 120; index++) plugin.tick({ delta: 1000 / 60 });
  plugin.render();
  const done = plugin.cameraState();
  plugin.stopCameraAnimation();
  plugin.render();
  const stopped = plugin.cameraState();
  return {
    start, switched, mid, done, stopped,
    cameras: plugin.cameras(),
    animations: plugin.cameraAnimations(),
    measure: plugin.measure(),
  };
}, { wideMatrix: liliWideMatrix, closeMatrix: liliCloseMatrix });
check(liliResult.cameras.length === 2 && liliResult.cameras[1].active === true
  && liliResult.animations.length === 1 && liliResult.measure.camera.cameras === 2,
  'Lili renderer exposes scene cameras and camera animations');
check(liliResult.start.cameraId === 'camera' && liliResult.switched.cameraId === 'camera2'
  && Math.abs(liliResult.switched.camera.fov - 38) > 1,
  'Lili renderer switches active camera');
near(liliResult.mid.camera.fov, 45, 1e-3, 'Lili renderer samples camera animation');
expectEye(liliResult.mid.camera.matrix, [110, 80, -270], 'Lili renderer samples animated eye');
check(liliResult.done.animation?.finished === true && Math.abs(liliResult.done.camera.fov - 55) < 1e-3,
  'Lili renderer one-shot camera holds final pose');
check(liliResult.stopped.animation === null && liliResult.stopped.cameraId === 'camera2',
  'Lili renderer stopCameraAnimation returns to the base camera');
await liliPage.close();

for (const error of errors) failures.push(`page error: ${error}`);
await browser.close();
await server.close();

const report = {
  ok: failures.length === 0,
  assertions: assertionCount,
  failures,
  errors,
  measurements: {
    cameraShotDiff,
    animDiff01,
    animDiff02,
    playDiff,
  },
};
writeFileSync(join(OUT, 'report.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
if (failures.length) process.exit(1);
