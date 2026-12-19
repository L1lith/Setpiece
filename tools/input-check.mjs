#!/usr/bin/env node
// Phase 1 input + locked-camera checks.
// Node: pure action resolver, movement frames, Lux-Pad 0.2.0 adapter with a
// synthetic standard controller, locked camera rig and deterministic runtime.
// Browser: Controls UI + serialization/undo, editor Play with keyboard and pad
// actions, and the slice demo's 90° locked camera toggle.

import puppeteer from 'puppeteer';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  OPTIONAL_SECTIONS,
  createSceneDocument,
  migrateSceneDocument,
  normalizeAttachment,
  normalizeOptionalSections,
} from '../engine/src/scene-schema.js';
import {
  defaultInputSection,
  normalizeInputSection,
  resolveActionState,
  movementFromActions,
  movementBasisFromYaw,
  yawFromMatrix,
} from '../engine/src/input.js';
import { createCameraRigState, cameraRigBaseMatricesFromScene } from '../engine/src/camera-rig.js';
import { createLuxPadInput } from '../app/input/lux-pad-input.js';
import { SETPIECE_VENDOR_FILES } from '../integrations/lilis/project-files.js';
import { createGame } from '../runtime/game.js';
import * as M4 from '../engine/src/mat4.js';
import { startWorkspaceServer } from './gpu-harness.mjs';

const failures = [];
const checks = [];
const metrics = {};
const assert = (condition, message) => {
  checks.push(message);
  if (!condition) failures.push(message);
};
const near = (a, b, tolerance = 1e-4) => Math.abs(a - b) <= tolerance;
const nearVec = (a, b, tolerance = 1e-3) => a.length === b.length
  && a.every((value, index) => near(value, b[index], tolerance));
const eyeOf = (matrix) => matrix.slice(12, 15);
const forwardOf = (matrix) => matrix.slice(8, 11);
const horizontalAngleDeg = (ax, az, bx, bz) => {
  const al = Math.hypot(ax, az) || 1;
  const bl = Math.hypot(bx, bz) || 1;
  const dot = Math.max(-1, Math.min(1, (ax * bx + az * bz) / (al * bl)));
  return Math.acos(dot) * 180 / Math.PI;
};

// --- schema -----------------------------------------------------------------
assert(OPTIONAL_SECTIONS.includes('input'), 'input is an optional scene section');
const migrated = migrateSceneDocument({ format: 'setpiece.scene', version: 1, objects: [], camera: {} });
assert(migrated.input?.movementFrame === 'world'
  && migrated.input.actions.move.controller === 'leftStick'
  && migrated.input.actions.rotateCamera.controller[0] === 'rb'
  && migrated.input.actions.jump.keys[0] === 'Space',
'v1 documents migrate with default world input actions');
assert(migrated.play.cameraTurn.enabled === false && migrated.play.cameraTurn.stepDegrees === 90,
  'play camera turn defaults normalize');
const attached = normalizeAttachment({
  id: 'cam',
  child: { kind: 'camera', id: 'camera' },
  parent: { kind: 'object', id: 'actor' },
  follow: { rotationMode: 'locked', positionLag: 0.03, lookAt: { localPoint: [0, 4, 0] } },
}, 0);
assert(attached.follow.rotationMode === 'locked', 'attachment normalizes locked rotation mode');
const customInput = normalizeInputSection({
  movementFrame: 'camera',
  actions: {
    rotateCamera: { type: 'button', keys: ['KeyQ'], controller: ['y', 'rb'] },
    interact: { type: 'button', keys: ['KeyF'], controller: ['x'] },
  },
});
assert(customInput.movementFrame === 'camera'
  && customInput.actions.rotateCamera.keys[0] === 'KeyQ'
  && customInput.actions.rotateCamera.controller.join(',') === 'y,rb'
  && customInput.actions.interact.controller[0] === 'x'
  && customInput.actions.move.type === 'vector2',
'custom action bindings normalize while preserving unknown actions');
assert(SETPIECE_VENDOR_FILES.includes('engine/src/input.js')
  && SETPIECE_VENDOR_FILES.includes('app/input/lux-pad-input.js')
  && SETPIECE_VENDOR_FILES.includes('app/vendor/lux-pad.js'),
'Lili export vendors the input module, Lux-Pad adapter and Lux-Pad 0.2.0 bundle');

// --- pure action/movement resolver -----------------------------------------
const keyboardActions = resolveActionState(
  { keys: new Set(['KeyW', 'KeyD', 'Space']) },
  defaultInputSection(),
);
assert(near(keyboardActions.move.x, Math.SQRT1_2, 1e-6)
  && near(keyboardActions.move.y, Math.SQRT1_2, 1e-6)
  && keyboardActions.jump === true,
'keyboard W+D normalizes diagonally and Space maps to jump');
const worldMove = movementFromActions(keyboardActions, { frame: 'world' });
assert(near(worldMove.x, Math.SQRT1_2, 1e-6) && near(worldMove.z, -Math.SQRT1_2, 1e-6),
  'world movement keeps legacy +X right and -Z forward');

const baseBasis = movementBasisFromYaw(0);
assert(nearVec(baseBasis.forward, [0, 0, -1], 1e-6)
  && nearVec(baseBasis.right, [-1, 0, 0], 1e-6),
'screen-right basis for a -Z camera is world -X (engine lookAt x = up x forward)');
const basis = movementBasisFromYaw(Math.PI / 2);
assert(nearVec(basis.forward, [-1, 0, 0], 1e-6) && nearVec(basis.right, [0, 0, 1], 1e-6),
  'right-rotated camera faces world -X with screen-right +Z');
const cameraConfig = normalizeInputSection({ movementFrame: 'camera' });
const camMove = movementFromActions(
  { move: { x: 0, y: 1 }, jump: false },
  { frame: cameraConfig.movementFrame, cameraYaw: Math.PI / 2 },
);
assert(near(camMove.x, -1, 1e-6) && near(camMove.z, 0, 1e-6),
  'camera-frame up maps to the locked camera forward (-X after right turn)');
const camBack = movementFromActions(
  { move: { x: 0, y: -1 }, jump: false },
  { frame: 'camera', cameraYaw: 0 },
);
assert(near(camBack.x, 0, 1e-6) && near(camBack.z, 1, 1e-6),
  'camera-frame down moves toward the camera (+Z when looking -Z)');
const charMove = movementFromActions(
  { move: { x: 0, y: 1 }, jump: false },
  { frame: 'character', entityYawDegrees: -90 },
);
assert(near(charMove.x, 1, 1e-6) && near(charMove.z, 0, 1e-6),
  'character-frame forward follows entity facing');
const m = M4.multiply(M4.translate(10, 0, 0), M4.rotateY(-90));
assert(near(yawFromMatrix(m), -Math.PI / 2, 1e-6), 'matrix yaw helper uses the entity front convention');

// --- Lux-Pad 0.2.0 adapter with a synthetic standard controller ------------
const buttons = Array.from({ length: 17 }, () => ({ pressed: false, value: 0, touched: false }));
const pad = {
  id: 'Xbox 360 Controller (STANDARD GAMEPAD Vendor: 045e Product: 028e)',
  index: 0,
  connected: true,
  mapping: 'standard',
  axes: [0.8, 0.6, 0, 0],
  buttons,
  timestamp: 1,
};
const fakeNavigator = {
  getGamepads: () => [pad],
  platform: 'Win32',
  userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
};
const fakeWindow = { addEventListener() {}, removeEventListener() {} };
const storageData = {};
const fakeStorage = {
  getItem: (key) => (key in storageData ? storageData[key] : null),
  setItem: (key, value) => { storageData[key] = String(value); },
  removeItem: (key) => { delete storageData[key]; },
};
const luxConfig = defaultInputSection();
const adapter = createLuxPadInput({
  config: luxConfig,
  navigator: fakeNavigator,
  window: fakeWindow,
  storage: fakeStorage,
  now: () => 0,
});
assert(adapter.status().connected && adapter.status().controller.type === 'xbox 360'
  && adapter.status().controller.mappingSource === 'standard',
'Lux-Pad adapter recognizes a standard Xbox controller');
const padActions = adapter.readActions();
assert(near(padActions.move.x, 0.8, 1e-5) && near(padActions.move.y, -0.6, 1e-5),
  'left stick maps to semantic move with +y forward/up');
buttons[0].pressed = true; buttons[0].value = 1;
const pressedActions = adapter.readActions();
assert(pressedActions.jump === true, 'controller A maps to jump');
buttons[0].pressed = false; buttons[0].value = 0;
buttons[5].pressed = true; buttons[5].value = 1;
assert(adapter.readActions().rotateCamera === true, 'controller RB maps to rotateCamera');
buttons[5].pressed = false; buttons[5].value = 0;
pad.axes = [0.03, 0.02, 0, 0];
assert(Math.hypot(adapter.readActions().move.x, adapter.readActions().move.y) === 0,
  'Lux-Pad radial deadzone removes stick noise');
pad.axes = [0, 0, 0, 0];
const savedProfile = adapter.saveProfile();
assert(savedProfile && Object.keys(storageData).length > 0 && adapter.resetProfile() === true,
  `Lux-Pad profile store saves and resets a controller profile (${Object.keys(storageData).join(',')})`);
// Combined keyboard + pad actions merge through the same resolver.
const merged = resolveActionState({
  keys: new Set(['KeyA']),
  padActions: { move: { x: 0.5, y: 0 }, jump: true },
}, defaultInputSection());
assert(merged.move.x === -0.5 && merged.jump === true,
  'keyboard and controller actions merge into one held snapshot');
adapter.destroy();

// --- locked camera rig + deterministic runtime ------------------------------
const lockedScene = createSceneDocument({
  name: 'Locked Camera Probe',
  camera: {
    matrix: M4.invert(M4.lookAt([0, 92, 210], [0, 26, 0], [0, 1, 0])),
    lens: 'perspective', fov: 48, resolution: [640, 360],
  },
  objects: [{
    id: 'actor', name: 'Actor', kind: 'shape', matrix: M4.translate(0, 22, 0),
    plane: { size: [24, 44], fill: '#ff9f43' }, level: 'main',
  }],
  input: { movementFrame: 'camera' },
  attachments: [{
    id: 'rig', child: { kind: 'camera', id: 'camera' }, parent: { kind: 'object', id: 'actor' },
    local: { position: [0, 70, 210], rotation: [0, 0, 0], scale: [1, 1, 1] },
    follow: { positionLag: 0.03, rotationLag: 0.22, rotationMode: 'locked', lookAt: { localPoint: [0, 4, 0] } },
  }],
  play: {
    playerObjectId: 'actor', cameraTurn: { enabled: true, action: 'rotateCamera', stepDegrees: 90, mode: 'toggle', transition: 0 },
    actors: [{ id: 'a', objectId: 'actor', controller: 'character', width: 24, height: 44, depth: 24, speed: 140, level: 'main' }],
  },
});
const rigSeed = createCameraRigState({
  attachments: lockedScene.attachments,
  cameraTurnConfig: lockedScene.play.cameraTurn,
  baseMatrices: cameraRigBaseMatricesFromScene(lockedScene),
});
let previousRigActions = {};
const rigEvents = rigSeed.update(
  { move: { x: 0, y: 0 }, jump: false, rotateCamera: true },
  previousRigActions,
  1 / 60,
  'camera',
);
previousRigActions = { rotateCamera: true };
assert(rigEvents[0]?.type === 'cameraTurn'
  && near(rigSeed.movementYaw('camera'), Math.PI / 2, 1e-6)
  && near(rigSeed.lockedYaws().get('camera:camera'), Math.PI / 2, 1e-6),
'shared camera rig toggles screen-right immediately at transition 0');

function runLocked(keysSequence) {
  const game = createGame({ scene: lockedScene, input: { keys: new Set() } });
  const states = [];
  for (const keys of keysSequence) {
    game.setInput({ keys: new Set(keys) });
    game.stepFixed();
    states.push(game.snapshot());
  }
  return { game, states };
}
const idle = runLocked([[], [],]);
assert(nearVec(eyeOf(idle.game.cameraState().camera.matrix), [0, 92, 210], 0.2)
  && nearVec(forwardOf(idle.game.cameraState().camera.matrix), [0, -0.3, -0.954], 0.01),
'locked camera starts behind the actor looking -Z');
const rightRun = runLocked(Array.from({ length: 10 }, () => ['KeyD']));
const rightGame = rightRun.game;
assert(rightGame.player.x < -20 && near(rightGame.player.z, 0, 0.2) && near(rightGame.player.rotation.y, 90, 1e-6),
'camera-frame D moves screen-right (world -X) and faces the movement direction');
assert(horizontalAngleDeg(forwardOf(rightGame.cameraState().camera.matrix)[0], forwardOf(rightGame.cameraState().camera.matrix)[2], 0, -1) < 2,
'actor turning toward -X does not rotate a locked camera');
assert(near(eyeOf(rightGame.cameraState().camera.matrix)[2], 210, 0.2),
'locked camera keeps its old orbit direction while following position');
const rotatedRun = runLocked([
  ...Array.from({ length: 10 }, () => ['KeyD']),
  ['KeyE'], [],
  ...Array.from({ length: 10 }, () => ['KeyW']),
]);
const rotatedGame = rotatedRun.game;
assert(rotatedGame.cameraState().cameraTurn.active?.index === 1
  && near(rotatedGame.cameraState().cameraTurn.active.targetYaw, Math.PI / 2, 1e-6),
'rotate action toggles the locked rig +90° to look screen-right');
assert(Math.abs(eyeOf(rotatedGame.cameraState().camera.matrix)[2]) < 0.5
  && eyeOf(rotatedGame.cameraState().camera.matrix)[0] > rotatedGame.player.x + 200,
'camera orbits to the +X side and keeps the moved actor centered');
assert(horizontalAngleDeg(
  forwardOf(rotatedGame.cameraState().camera.matrix)[0],
  forwardOf(rotatedGame.cameraState().camera.matrix)[2],
  -1, 0) < 3,
'rotated camera looks along world -X (screen right of the base view)');
assert(rotatedGame.player.x < rightGame.player.x - 20 && near(rotatedGame.player.z, 0, 0.2),
'forward on the stick after toggle moves along the new camera direction (-X)');
const backRun = runLocked([
  ['KeyE'], [],
  ...Array.from({ length: 8 }, () => ['KeyS']),
]);
assert(backRun.game.player.x > 10 && near(backRun.game.player.z, 0, 0.2),
'back on the stick after a right toggle moves toward the +X camera side (+X)');
const toggleBackRun = runLocked([
  ['KeyE'], [], ['KeyE'], [],
  ...Array.from({ length: 8 }, () => ['KeyW']),
]);
assert(toggleBackRun.game.cameraState().cameraTurn.active?.index === 0
  && verticalDot(forwardOf(toggleBackRun.game.cameraState().camera.matrix), [0, 0, -1]) > 0.93
  && toggleBackRun.game.player.z < -5,
'pressing the turn action again toggles back to the base direction');
const determinismA = runLocked([['KeyE'], [], ...Array.from({ length: 12 }, () => ['KeyW', 'KeyD'])]);
const determinismB = runLocked([['KeyE'], [], ...Array.from({ length: 12 }, () => ['KeyW', 'KeyD'])]);
assert(JSON.stringify(determinismA.states) === JSON.stringify(determinismB.states)
  && determinismA.states[0].inputActions.move
  && determinismA.states[0].cameraTurn?.active,
'two equal locked-camera runs are bit-identical and snapshots carry input/turn state');

// Tweened turn: logical forward switches immediately, visual yaw eases over time.
const tweenScene = createSceneDocument({
  ...JSON.parse(JSON.stringify(lockedScene)),
  play: { ...lockedScene.play, cameraTurn: { ...lockedScene.play.cameraTurn, transition: 0.16 } },
});
const tweenGame = createGame({ scene: tweenScene, input: { keys: new Set() } });
tweenGame.setInput({ keys: new Set(['KeyE']) });
tweenGame.stepFixed();
tweenGame.setInput({ keys: new Set() });
tweenGame.stepFixed();
tweenGame.stepFixed();
const earlyVisual = tweenGame.cameraState().cameraTurn.active.visualYaw;
assert(earlyVisual > 0 && earlyVisual < Math.PI / 2 - 0.1,
  `turn transition eases the visual yaw (${(earlyVisual * 180 / Math.PI).toFixed(1)}° after 3 steps)`);
for (let i = 0; i < 12; i++) tweenGame.stepFixed();
const settledVisual = tweenGame.cameraState().cameraTurn.active.visualYaw;
assert(near(settledVisual, Math.PI / 2, 1e-4),
  'turn transition settles exactly on the target yaw');
metrics.turnEarlyVisualDeg = Number((earlyVisual * 180 / Math.PI).toFixed(2));
metrics.turnSettledVisualDeg = Number((settledVisual * 180 / Math.PI).toFixed(2));

function verticalDot(a, b) {
  const al = Math.hypot(...a) || 1;
  const bl = Math.hypot(...b) || 1;
  return (a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) / (al * bl);
}

// --- browser editor + Play + slice demo -------------------------------------
const OUT = 'out/input-check';
await mkdir(OUT, { recursive: true });
const server = await startWorkspaceServer();
const browser = await puppeteer.launch({
  headless: true,
  protocolTimeout: 60_000,
  args: [
    '--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu-sandbox',
    '--enable-unsafe-swiftshader', '--no-proxy-server', '--force-color-profile=srgb',
  ],
});
const pageErrors = [];
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 800 });
  page.on('pageerror', (error) => pageErrors.push(String(error?.stack || error)));
  page.on('console', (message) => { if (message.type() === 'error') pageErrors.push(message.text()); });
  await page.evaluateOnNewDocument(() => {
    Object.defineProperty(navigator, 'webdriver', { get: () => false });
    window.__SETPIECE_HEADLESS__ = true;
  });
  await page.goto(`${server.url}/app/scene.html`, { waitUntil: 'load', timeout: 30_000 });
  await page.waitForFunction('window.__scene3d && window.__scene3d.measure().objects.length > 0', { timeout: 20_000 });

  const editorUI = await page.evaluate(async () => {
    const editor = window.__scene3d;
    editor.setRendererMode('cpu');
    await editor.setRenderStyleMode('editor');
    const frameSelect = document.getElementById('input-movement-frame');
    const initial = editor.inputConfig();
    frameSelect.value = 'camera';
    frameSelect.dispatchEvent(new Event('change', { bubbles: true }));
    const afterFrame = editor.inputConfig();
    editor.updateActionBinding('rotateCamera', { keys: ['KeyQ'], controller: ['y'] });
    const afterBinding = editor.inputConfig();
    const doc = await editor.sceneJSON();
    const undoBefore = editor.historyState().undo;
    editor.undo();
    const afterUndo = editor.inputConfig();
    return {
      initial,
      afterFrame,
      afterBinding,
      docInput: doc.input,
      undoBefore,
      afterUndo,
      controlsVisible: !document.getElementById('controls-section')?.hidden,
    };
  });
  assert(editorUI.initial.movementFrame === 'world' && editorUI.controlsVisible,
    'Controls panel exposes the default world input configuration');
  assert(editorUI.afterFrame.movementFrame === 'camera', 'Move frame select edits the scene input frame');
  assert(editorUI.afterBinding.actions.rotateCamera.keys.join(',') === 'KeyQ'
    && editorUI.afterBinding.actions.rotateCamera.controller.join(',') === 'y'
    && editorUI.docInput.actions.rotateCamera.keys.join(',') === 'KeyQ',
  'action binding edits serialize into scene.json');
  assert(editorUI.undoBefore >= 1 && editorUI.afterUndo.actions.rotateCamera.keys[0] === 'KeyE',
    `binding edit is one undo step and undo restores the previous keys (undo=${editorUI.undoBefore}, keys=${editorUI.afterUndo.actions.rotateCamera.keys.join(',')}, frame=${editorUI.afterUndo.movementFrame})`);

  const playScene = await page.evaluate(async () => {
    const editor = window.__scene3d;
    editor.setRendererMode('cpu');
    const doc = {
      format: 'setpiece.scene', version: 2, name: 'Input Play',
      camera: {
        matrix: (() => {
          const e = [0, 92, 210], t = [0, 26, 0];
          const z = [e[0] - t[0], e[1] - t[1], e[2] - t[2]];
          const zl = Math.hypot(...z);
          const f = z.map((v) => -v / zl);
          const r = [f[2] * -1, 0, f[0]];
          return [
            r[0], 0, f[0] * -1, 0,
            0, 1, 0, 0,
            -r[2] * -1, 0, 0, 0,
            e[0], e[1], e[2], 1,
          ];
        })(),
        lens: 'perspective', fov: 48, resolution: [640, 360],
      },
      objects: [{
        id: 'actor', name: 'Actor', kind: 'shape', matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 22, 0, 1],
        plane: { size: [24, 44], fill: '#ff9f43' }, size: [24, 44], level: 'main',
      }],
      input: { movementFrame: 'camera' },
      attachments: [{
        id: 'rig', child: { kind: 'camera', id: 'camera' }, parent: { kind: 'object', id: 'actor' },
        local: { position: [0, 70, 210], rotation: [0, 0, 0], scale: [1, 1, 1] },
        follow: { positionLag: 0.03, rotationLag: 0.22, rotationMode: 'locked', lookAt: { localPoint: [0, 4, 0] } },
      }],
      play: {
        playerObjectId: 'actor', fixedStep: 1 / 60, levels: ['main'],
        cameraTurn: { enabled: true, action: 'rotateCamera', stepDegrees: 90, mode: 'toggle', transition: 0 },
        actors: [{ id: 'a', objectId: 'actor', controller: 'character', width: 24, height: 44, depth: 24, speed: 140, level: 'main' }],
      },
    };
    // Build the lookAt matrix with the same camera convention as the runtime.
    const view = await import('../engine/src/mat4.js').then((M4) => M4.invert(M4.lookAt([0, 92, 210], [0, 26, 0], [0, 1, 0])));
    doc.camera.matrix = view;
    await editor.applySceneJSON(doc);
    editor.setRendererMode('cpu');
    editor.select('camera');
    const modeSelect = document.getElementById('att-rotation-mode');
    const lockedControlsVisible = !document.getElementById('att-locked-controls').hidden;
    const turnSelect = document.getElementById('att-turn-action');
    const turnStep = document.getElementById('att-turn-step');
    const turnMode = document.getElementById('att-turn-mode');
    const authoredCamera = editor.measure().camera.matrix.slice();
    const paper = editor.measure().camera.matrix;
    await editor.play();
    editor.pausePlay();
    editor.setPlayActions({ move: { x: 0, y: 1 }, jump: false, rotateCamera: false });
    editor.playAdvance(8);
    let state = editor.playState();
    const beforeRotate = { player: state.player, camera: state.camera.matrix.slice() };
    editor.setPlayActions({ move: { x: 0, y: 0 }, jump: false, rotateCamera: true });
    editor.playAdvance(1);
    editor.setPlayActions({ move: { x: 0, y: 0 }, jump: false, rotateCamera: false });
    editor.playAdvance(1);
    const afterRotate = editor.playState();
    editor.setPlayActions({ move: { x: 0, y: 1 }, jump: false, rotateCamera: false });
    editor.playAdvance(8);
    const afterForward = editor.playState();
    editor.setPlayActions({});
    editor.stopPlay();
    return {
      lockedControlsVisible,
      modeSelectValue: modeSelect.value,
      turnSelectValue: turnSelect.value,
      turnStepValue: turnStep.value,
      turnModeValue: turnMode.value,
      paperCamera: paper,
      authoredCamera,
      beforeRotate,
      afterRotate: { player: afterRotate.player, camera: afterRotate.camera.matrix.slice(), turn: afterRotate.cameraTurn },
      afterForward: { player: afterForward.player, camera: afterForward.camera.matrix.slice() },
      afterCamera: editor.measure().camera.matrix,
    };
  });
  assert(playScene.lockedControlsVisible && playScene.modeSelectValue === 'locked'
    && playScene.turnSelectValue === 'rotateCamera' && playScene.turnStepValue === '90'
    && playScene.turnModeValue === 'toggle',
  'camera inspector shows locked orientation, turn action, step and mode');
  assert(playScene.beforeRotate.player.z < -5 && near(playScene.beforeRotate.player.x, 0, 0.5)
    && Math.abs(eyeOf(playScene.beforeRotate.camera)[2] - playScene.beforeRotate.player.z - 210) < 4
    && playScene.beforeRotate.camera[10] < -0.9,
  'editor Play synthetic stick forward moves away from the locked camera and camera follows position only');
  assert(playScene.afterRotate.turn.active?.index === 1
    && playScene.afterRotate.camera[8] < -0.9
    && playScene.afterRotate.camera[12] > playScene.afterRotate.player.x + 200,
  'editor Play rotate action swings the camera 90° screen-right around the player');
  assert(playScene.afterForward.player.x < playScene.afterRotate.player.x - 5
    && near(playScene.afterForward.player.z, playScene.afterRotate.player.z, 0.3),
  'after the camera turn, forward moves along the new view direction (-X)');
  assert(JSON.stringify(playScene.afterCamera) === JSON.stringify(playScene.authoredCamera),
    'stopping Play restores the authored camera unchanged');

  // Slice demo: E toggles the locked camera 90° right and back; W/S/A/D follow.
  const demoPage = await browser.newPage();
  await demoPage.setViewport({ width: 1280, height: 800 });
  demoPage.on('pageerror', (error) => pageErrors.push(String(error?.stack || error)));
  demoPage.on('console', (message) => { if (message.type() === 'error') pageErrors.push(message.text()); });
  await demoPage.evaluateOnNewDocument(() => {
    Object.defineProperty(navigator, 'webdriver', { get: () => false });
    window.__SETPIECE_HEADLESS__ = true;
  });
  await demoPage.goto(`${server.url}/app/scene.html?demo=slice&play=1`, { waitUntil: 'load', timeout: 30_000 });
  await demoPage.waitForFunction('window.__demoPlayReady === true || window.__demoPlayError || window.__demoSceneError', { timeout: 30_000 });
  await new Promise((resolve) => setTimeout(resolve, 350));
  const demo = await demoPage.evaluate(async () => {
    const editor = window.__scene3d;
    editor.pausePlay();
    editor.setPlayInput([]);
    editor.setPlayActions({});
    editor.playAdvance(1);
    const start = editor.playState();
    const initialCamera = start.camera.matrix.slice();
    const initialPlayer = start.player;
    editor.setPlayInput(['KeyE']);
    editor.playAdvance(1);
    editor.setPlayInput([]);
    editor.playAdvance(12);
    const turned = editor.playState();
    const turnedCamera = turned.camera.matrix.slice();
    const turnedPlayer = turned.player;
    editor.setPlayInput(['KeyW']);
    editor.playAdvance(8);
    editor.setPlayInput([]);
    const forward = editor.playState();
    editor.setPlayInput(['KeyE']);
    editor.playAdvance(1);
    editor.setPlayInput([]);
    editor.playAdvance(12);
    const back = editor.playState();
    editor.setPlayInput(['KeyS']);
    editor.playAdvance(8);
    editor.setPlayInput([]);
    const backward = editor.playState();
    return {
      input: editor.inputConfig(),
      cameraTurn: editor.cameraTurnConfig(),
      attachment: editor.attachments()[0],
      start: { camera: initialCamera, player: initialPlayer, turn: start.cameraTurn },
      turned: { camera: turnedCamera, player: turnedPlayer, turn: turned.cameraTurn },
      forward: { camera: forward.camera.matrix.slice(), player: forward.player },
      back: { camera: back.camera.matrix.slice(), player: back.player, turn: back.cameraTurn },
      backward: { camera: backward.camera.matrix.slice(), player: backward.player },
    };
  });
  assert(demo.input.movementFrame === 'camera' && demo.input.actions.move.controller === 'leftStick'
    && demo.input.actions.rotateCamera.keys[0] === 'KeyE' && demo.input.actions.rotateCamera.controller[0] === 'rb',
  'slice demo authors camera-relative movement, left stick and rotateCamera bindings');
  assert(demo.attachment.follow.rotationMode === 'locked' && demo.cameraTurn.enabled
    && demo.cameraTurn.stepDegrees === 90 && demo.cameraTurn.mode === 'toggle',
  'slice demo camera is locked with a 90° toggle action');
  assert(demo.start.turn.active?.index === 0 && demo.turned.turn.active?.index === 1,
    'E toggles the demo camera to the right state and back');
  assert(horizontalAngleDeg(demo.turned.camera[8], demo.turned.camera[10], -1, 0) < 3
    && horizontalAngleDeg(demo.start.camera[8], demo.start.camera[10], 0, -1) < 3,
  'demo camera looks world -X (screen right) after the right turn and returns to -Z');
  assert(Math.abs(demo.turned.player.x - demo.start.player.x) < 0.5
    && Math.abs(demo.turned.player.z - demo.start.player.z) < 0.5,
  'turning the camera does not move the stationary player');
  assert(demo.forward.player.x < demo.turned.player.x - 4
    && Math.abs(demo.forward.player.z - demo.turned.player.z) < 0.5,
  'after the right turn, up/W moves along -X (the new forward)');
  assert(demo.back.turn.active?.index === 0
    && horizontalAngleDeg(demo.back.camera[8], demo.back.camera[10], 0, -1) < 3,
  'pressing E again toggles the demo camera back to -Z');
  assert(demo.backward.player.z > demo.back.player.z + 4
    && Math.abs(demo.backward.player.x - demo.back.player.x) < 0.5,
  'back/S moves toward the camera along +Z');
  await demoPage.screenshot({ path: join(OUT, 'demo-locked-camera.png'), timeout: 20_000 });

  if (pageErrors.length) failures.push(...pageErrors.map((error) => `page error: ${error}`));
} finally {
  await browser.close();
  await server.close();
}

await writeFile(join(OUT, 'report.json'), JSON.stringify({
  ok: failures.length === 0,
  checks: checks.length,
  failures,
  metrics,
}, null, 2));
if (failures.length) {
  console.error('input-check failed:');
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}
console.log(JSON.stringify({ ok: true, checks: checks.length, metrics }, null, 2));
