#!/usr/bin/env node
// Generalized attachments + follow-lag checks.
//
// Node covers schema normalization, rigid/lookAt/topological/cycle math, lag
// separation (near-instant position, slower rotation), determinism and the
// runtime game. Browser checks cover scene-editor authoring/inspector/modal
// transforms, Play, and the slice demo's third-person follow camera.

import puppeteer from 'puppeteer';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  OPTIONAL_SECTIONS,
  createSceneDocument,
  migrateSceneDocument,
  normalizeOptionalSections,
} from '../engine/src/scene-schema.js';
import {
  attachmentKey,
  attachmentParentLocalMatrix,
  attachmentDesiredMatrix,
  resolveAttachmentOrder,
  resolveAttachments,
  createAttachmentState,
} from '../engine/src/attachments.js';
import { createGame } from '../runtime/game.js';
import { SETPIECE_VENDOR_FILES } from '../integrations/lilis/project-files.js';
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
const matrixNear = (a, b, tolerance = 1e-3) => a.length === 16 && b.length === 16
  && a.every((value, index) => near(value, b[index], tolerance));
const horizontalAngleBetween = (a, b) => {
  const ax = a[8];
  const az = a[10];
  const bx = b[8];
  const bz = b[10];
  const al = Math.hypot(ax, az) || 1;
  const bl = Math.hypot(bx, bz) || 1;
  const dot = Math.max(-1, Math.min(1, (ax * bx + az * bz) / (al * bl)));
  return (Math.acos(dot) * 180) / Math.PI;
};
const eyeOf = (matrix) => matrix.slice(12, 15);

// --- schema + normalization -------------------------------------------------
assert(OPTIONAL_SECTIONS.includes('attachments'), 'attachments is an optional scene section');
const migrated = migrateSceneDocument({ format: 'setpiece.scene', version: 1, objects: [], camera: {} });
assert(Array.isArray(migrated.attachments) && migrated.attachments.length === 0,
  'v1 documents migrate with an empty attachments list');
const baseScene = createSceneDocument({
  name: 'Attachment Probe',
  objects: [
    { id: 'parent', name: 'Parent', kind: 'shape', matrix: M4.identity(), plane: { size: [20, 20], fill: '#fff' } },
    { id: 'child', name: 'Child', kind: 'shape', matrix: M4.translate(40, 0, 0), plane: { size: [20, 20], fill: '#f00' } },
  ],
  attachments: [
    {
      id: 'rig',
      name: 'Rig',
      child: { kind: 'object', id: 'child' },
      parent: { kind: 'object', id: 'parent' },
      local: { position: [40, 5, 10], rotation: [0, 15, 0] },
      follow: { positionLag: 0.03, rotationLag: 0.22, lookAt: { localPoint: [0, 4, 0] } },
    },
    { id: 'broken', child: { kind: 'object', id: '' }, parent: { kind: 'object', id: 'parent' } },
  ],
});
assert(baseScene.attachments.length === 1 && baseScene.attachments[0].local.scale.join(',') === '1,1,1',
  'normalizer drops invalid attachment and supplies local scale defaults');
assert(baseScene.attachments[0].follow.positionLag === 0.03
  && baseScene.attachments[0].follow.rotationLag === 0.22
  && JSON.stringify(baseScene.attachments[0].follow.lookAt.localPoint) === JSON.stringify([0, 4, 0]),
  'follow lags and look-at point normalize');
const roundTrip = migrateSceneDocument(JSON.parse(JSON.stringify(baseScene)));
assert(JSON.stringify(roundTrip.attachments) === JSON.stringify(baseScene.attachments),
  'attachments round-trip through scene JSON');
assert(SETPIECE_VENDOR_FILES.includes('engine/src/attachments.js'),
  'Lili export vendor list includes engine/src/attachments.js');

// --- pure solver math -------------------------------------------------------
const parentMatrix = M4.multiply(M4.translate(50, 10, 0), M4.rotateY(90));
const rigidAttachment = {
  id: 'rigid',
  enabled: true,
  child: { kind: 'object', id: 'child' },
  parent: { kind: 'object', id: 'parent' },
  local: { position: [4, 2, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
  follow: { positionLag: 0, rotationLag: 0, lookAt: null },
};
const baseMatrices = new Map([
  [attachmentKey('object', 'parent'), parentMatrix],
  [attachmentKey('object', 'child'), M4.translate(999, 999, 999)],
]);
const rigidResult = resolveAttachments({ attachments: [rigidAttachment], baseMatrices });
const expectedRigid = M4.multiply(parentMatrix, M4.composeMatrix([4, 2, 0], [0, 0, 0], [1, 1, 1]));
assert(matrixNear(rigidResult.matrices.get(attachmentKey('object', 'child')), expectedRigid, 1e-5),
  'rigid attachment composes parent * local transform');

// Chain order + cycle guard.
const chainAttachments = [
  { ...rigidAttachment, id: 'c-to-b', child: { kind: 'object', id: 'c' }, parent: { kind: 'object', id: 'b' }, local: { position: [0, 7, 0], rotation: [0, 0, 0], scale: [1, 1, 1] } },
  { ...rigidAttachment, id: 'b-to-a', child: { kind: 'object', id: 'b' }, parent: { kind: 'object', id: 'a' }, local: { position: [5, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] } },
];
const chainBase = new Map([
  [attachmentKey('object', 'a'), M4.translate(10, 0, 0)],
  [attachmentKey('object', 'b'), M4.identity()],
  [attachmentKey('object', 'c'), M4.identity()],
]);
const chainResult = resolveAttachments({ attachments: chainAttachments, baseMatrices: chainBase });
assert(chainResult.order.join(',') === 'object:b,object:c', `attachment chain resolves parents first (${chainResult.order.join(',')})`);
assert(nearVec(eyeOf(chainResult.matrices.get(attachmentKey('object', 'c'))), [15, 7, 0]),
  'nested attachment composes through the resolved parent');
const cycle = resolveAttachmentOrder([
  { ...rigidAttachment, id: 'a-b', child: { kind: 'object', id: 'a' }, parent: { kind: 'object', id: 'b' } },
  { ...rigidAttachment, id: 'b-a', child: { kind: 'object', id: 'b' }, parent: { kind: 'object', id: 'a' } },
]);
assert(cycle.length === 0, 'attachment cycles are skipped without recursion');

// Look-at orientation.
const lookAttachment = {
  id: 'look',
  enabled: true,
  child: { kind: 'camera', id: 'camera' },
  parent: { kind: 'object', id: 'parent' },
  local: { position: [0, 10, 20], rotation: [0, 0, 0], scale: [1, 1, 1] },
  follow: { positionLag: 0, rotationLag: 0, lookAt: { localPoint: [0, 0, 0] } },
};
const lookResult = resolveAttachments({
  attachments: [lookAttachment],
  baseMatrices: new Map([[attachmentKey('object', 'parent'), M4.identity()]]),
});
const lookMatrix = lookResult.matrices.get(attachmentKey('camera', 'camera'));
const lookForward = lookMatrix.slice(8, 11);
const expectedForward = [0, -10, -20].map((value) => value / Math.hypot(0, 10, 20));
assert(nearVec(eyeOf(lookMatrix), [0, 10, 20], 1e-5)
  && nearVec(lookForward, expectedForward, 1e-5),
  'look-at attachment eyes local offset and aims at parent-space point');

// Position lag is near-instant while rotation lag remains significant.
const lagAttachment = {
  id: 'lag',
  enabled: true,
  child: { kind: 'camera', id: 'camera' },
  parent: { kind: 'object', id: 'parent' },
  local: { position: [0, 0, 10], rotation: [0, 0, 0], scale: [1, 1, 1] },
  follow: { positionLag: 0.03, rotationLag: 0.22, lookAt: null },
};
const parentA = M4.identity();
let transState = resolveAttachments({
  attachments: [lagAttachment],
  baseMatrices: new Map([[attachmentKey('object', 'parent'), parentA]]),
  state: createAttachmentState(),
  dt: 0,
});
const parentMoved = M4.translate(100, 0, 0);
for (let index = 0; index < 6; index++) {
  transState = resolveAttachments({
    attachments: [lagAttachment],
    baseMatrices: new Map([[attachmentKey('object', 'parent'), parentMoved]]),
    state: transState.state,
    dt: 1 / 60,
  });
}
const movedEye = eyeOf(transState.matrices.get(attachmentKey('camera', 'camera')));
const movedPositionError = Math.hypot(movedEye[0] - 100, movedEye[1], movedEye[2] - 10);
metrics.translationLagResidual = Number(movedPositionError.toFixed(3));
assert(movedPositionError < 6 && movedPositionError > 0.5,
  `translation lag is near instant (${movedPositionError.toFixed(2)} units residual after 0.1 s)`);

const parentTurned = M4.rotateY(90);
const desiredTurn = attachmentDesiredMatrix(lagAttachment, parentTurned);
let turnResult = resolveAttachments({
  attachments: [lagAttachment],
  baseMatrices: new Map([[attachmentKey('object', 'parent'), parentA]]),
  state: createAttachmentState(),
  dt: 0,
});
for (let index = 0; index < 6; index++) {
  turnResult = resolveAttachments({
    attachments: [lagAttachment],
    baseMatrices: new Map([[attachmentKey('object', 'parent'), parentTurned]]),
    state: turnResult.state,
    dt: 1 / 60,
  });
}
const earlyLag = turnResult.matrices.get(attachmentKey('camera', 'camera'));
const earlyRotationError = horizontalAngleBetween(earlyLag, desiredTurn);
metrics.rotationLagResidualDeg = Number(earlyRotationError.toFixed(2));
assert(earlyRotationError > 30,
  `rotation lag is significant (${earlyRotationError.toFixed(1)}° residual after 0.1 s)`);
assert(nearVec(eyeOf(earlyLag), [Math.sin((Math.PI / 2) * (1 - Math.exp(-0.1 / 0.22))) * 10, 0,
  Math.cos((Math.PI / 2) * (1 - Math.exp(-0.1 / 0.22))) * 10], 0.2),
  'orbit offset follows the smoothed parent rotation');
for (let index = 0; index < 60; index++) {
  turnResult = resolveAttachments({
    attachments: [lagAttachment],
    baseMatrices: new Map([[attachmentKey('object', 'parent'), parentTurned]]),
    state: turnResult.state,
    dt: 1 / 60,
  });
}
const settledLag = turnResult.matrices.get(attachmentKey('camera', 'camera'));
metrics.settledPositionResidual = Number(Math.hypot(...eyeOf(settledLag).map((value, index) => value - eyeOf(desiredTurn)[index])).toFixed(3));
metrics.settledRotationResidualDeg = Number(horizontalAngleBetween(settledLag, desiredTurn).toFixed(2));
assert(Math.hypot(...eyeOf(settledLag).map((value, index) => value - eyeOf(desiredTurn)[index])) < 0.5
  && horizontalAngleBetween(settledLag, desiredTurn) < 4,
  `follow settles after ~1 s (pos ${Math.hypot(...eyeOf(settledLag).map((value, index) => value - eyeOf(desiredTurn)[index])).toFixed(2)}, rot ${horizontalAngleBetween(settledLag, desiredTurn).toFixed(1)}°)`);

// Determinism: same sequence produces identical state and matrix.
const runLag = () => {
  let result = resolveAttachments({
    attachments: [lagAttachment],
    baseMatrices: new Map([[attachmentKey('object', 'parent'), parentA]]),
    state: createAttachmentState(),
    dt: 0,
  });
  for (let i = 0; i < 18; i++) {
    result = resolveAttachments({
      attachments: [lagAttachment],
      baseMatrices: new Map([[attachmentKey('object', 'parent'), parentTurned]]),
      state: result.state,
      dt: 1 / 60,
    });
  }
  return result;
};
assert(JSON.stringify(runLag().matrices.get(attachmentKey('camera', 'camera')))
  === JSON.stringify(runLag().matrices.get(attachmentKey('camera', 'camera'))),
'follow solver is bit-deterministic');

// Parent-local conversion round-trip.
const localBack = attachmentParentLocalMatrix(parentMatrix, expectedRigid);
const recomposed = M4.multiply(parentMatrix, localBack);
assert(matrixNear(recomposed, expectedRigid, 1e-5), 'world -> parent-local conversion round-trips');

// --- runtime game: heading, attached camera lag, attached object ------------
const runtimeScene = createSceneDocument({
  name: 'Runtime Attachment',
  camera: {
    matrix: M4.invert(M4.lookAt([0, 77, 165], [0, 30, 0], [0, 1, 0])),
    lens: 'perspective',
    fov: 48,
    resolution: [640, 360],
  },
  objects: [
    {
      id: 'actor', name: 'Actor', kind: 'shape', matrix: M4.translate(0, 22, 0),
      plane: { size: [20, 40], fill: '#ff9f43' }, level: 'main',
    },
    {
      id: 'prop', name: 'Prop', kind: 'shape', matrix: M4.translate(80, 10, 0),
      plane: { size: [20, 20], fill: '#38d39f' }, level: 'main',
    },
  ],
  play: {
    playerObjectId: 'actor', fixedStep: 1 / 60, levels: ['main'],
    actors: [{ id: 'actor1', objectId: 'actor', controller: 'character', width: 20, height: 40, depth: 20, speed: 140, level: 'main' }],
  },
  attachments: [
    {
      id: 'camera-rig', name: 'Third person', child: { kind: 'camera', id: 'camera' }, parent: { kind: 'object', id: 'actor' },
      local: { position: [0, 70, 210], rotation: [0, 0, 0], scale: [1, 1, 1] },
      follow: { positionLag: 0.03, rotationLag: 0.22, lookAt: { localPoint: [0, 4, 0] } },
    },
    {
      id: 'prop-rig', child: { kind: 'object', id: 'prop' }, parent: { kind: 'object', id: 'actor' },
      local: { position: [80, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
      follow: { positionLag: 0, rotationLag: 0, lookAt: null },
    },
  ],
});
const runtimeGame = createGame({ scene: runtimeScene, input: { keys: new Set(['KeyD']) } });
const initialCamera = runtimeGame.cameraState();
assert(initialCamera.attached && initialCamera.attachment?.id === 'camera-rig',
  'runtime camera reports its attachment');
assert(nearVec(eyeOf(initialCamera.camera.matrix), [0, 92, 210], 0.1),
  'runtime initializes attached camera at parent * local (behind player)');
const initialProp = runtimeGame.renderState(1).entities.find((entity) => entity.id === 'prop');
assert(nearVec(eyeOf(initialProp.matrix), [80, 22, 0], 1e-4) && initialProp.attachment?.id === 'prop-rig',
  'runtime resolves a rigid object attachment');
const initialForward = initialCamera.camera.matrix.slice(8, 11);

runtimeGame.stepFixed();
runtimeGame.stepFixed();
runtimeGame.stepFixed();
runtimeGame.stepFixed();
runtimeGame.stepFixed();
runtimeGame.stepFixed();
const earlyState = runtimeGame.renderState(1);
const earlyEye = eyeOf(earlyState.camera.matrix);
const earlyActor = runtimeGame.player;
const desiredEarly = M4.invert(M4.lookAt(
  [earlyActor.x - 210, 92, 0],
  [earlyActor.x, 26, 0],
  [0, 1, 0],
));
const earlyForward = earlyState.camera.matrix.slice(8, 11);
const toPlayer = [earlyActor.x - earlyEye[0], (earlyActor.y + 4) - earlyEye[1], -earlyEye[2]];
const toPlayerLength = Math.hypot(...toPlayer) || 1;
const earlyAimDot = (earlyForward[0] * toPlayer[0] + earlyForward[1] * toPlayer[1] + earlyForward[2] * toPlayer[2]) / toPlayerLength;
assert(near(earlyActor.rotation.y, -90, 1e-6),
  `character heading faces movement direction (${earlyActor.rotation.y.toFixed(2)}°)`);
metrics.runtimeEarlyAimDot = Number(earlyAimDot.toFixed(4));
metrics.runtimeEarlyRotationResidualDeg = Number(horizontalAngleBetween(earlyState.camera.matrix, desiredEarly).toFixed(2));
metrics.runtimeEarlyEyeZ = Number(earlyEye[2].toFixed(2));
assert(earlyAimDot > 0.98,
  `runtime camera keeps the player framed during the lag (aim dot ${earlyAimDot.toFixed(4)})`);
assert(earlyEye[2] > 60,
  `runtime camera still trails on the old side while turning (eye z ${earlyEye[2].toFixed(1)})`);
assert(horizontalAngleBetween(earlyState.camera.matrix, runtimeGame.cameraState().camera.matrix) === 0
  && horizontalAngleBetween(earlyState.camera.matrix, desiredEarly) > 25,
  'runtime camera rotation lags behind the new heading');
const earlyProp = earlyState.entities.find((entity) => entity.id === 'prop');
const earlyPropDistance = Math.hypot(
  earlyProp.matrix[12] - earlyActor.x,
  earlyProp.matrix[14] - earlyActor.z,
);
assert(near(earlyPropDistance, 80, 0.5) && earlyProp.matrix[14] > 20,
  `attached object preserves its local radius while parent rotation lags (r=${earlyPropDistance.toFixed(2)})`);
for (let index = 0; index < 60; index++) runtimeGame.stepFixed();
const settledState = runtimeGame.renderState(1);
const settledDesired = M4.invert(M4.lookAt(
  [runtimeGame.player.x - 210, 92, 0],
  [runtimeGame.player.x, 26, 0],
  [0, 1, 0],
));
assert(horizontalAngleBetween(settledState.camera.matrix, settledDesired) < 5,
  `runtime camera rotation catches up after settling (${horizontalAngleBetween(settledState.camera.matrix, settledDesired).toFixed(2)}°)`);
assert(eyeOf(settledState.camera.matrix)[2] < 4
  && Math.abs(eyeOf(settledState.camera.matrix)[0] - (runtimeGame.player.x - 210)) < 6,
  'runtime camera settles behind the moving player (small steady-state trailing distance)');
const settledProp = settledState.entities.find((entity) => entity.id === 'prop');
assert(near(settledProp.matrix[12], runtimeGame.player.x, 0.5)
  && near(settledProp.matrix[14], 80, 0.5),
  'attached object settles at the rotated local offset in runtime render state');
assert(horizontalAngleBetween(initialCamera.camera.matrix, settledState.camera.matrix) > 0.5,
  'attached camera changed heading over the run');

// Runtime snapshot determinism and dynamic attachment API.
const runRuntime = () => {
  const game = createGame({ scene: runtimeScene, input: { keys: new Set(['KeyD']) } });
  for (let i = 0; i < 30; i++) game.stepFixed();
  return game;
};
const deterministicA = runRuntime();
const deterministicB = runRuntime();
assert(JSON.stringify(deterministicA.snapshot()) === JSON.stringify(deterministicB.snapshot()),
  'two runtime attachment runs are bit-identical');
assert(deterministicA.snapshot().attachments.some((entry) => entry.key === 'camera:camera'),
  'runtime snapshot records follow state for determinism');
const dynamicGame = createGame({ scene: runtimeScene });
assert(dynamicGame.setAttachments([]).length === 0 && !dynamicGame.cameraState().attached,
  'runtime setAttachments detaches the camera');
dynamicGame.setAttachments([{
  id: 'new-rig', child: { kind: 'object', id: 'prop' }, parent: { kind: 'object', id: 'actor' },
  local: { position: [0, 0, 30], rotation: [0, 0, 0], scale: [1, 1, 1] },
}]);
const dynamicProp = dynamicGame.renderState(1).entities.find((entity) => entity.id === 'prop');
assert(nearVec(eyeOf(dynamicProp.matrix), [0, 22, 30], 1e-4),
  'runtime setAttachments attaches a new object relationship');

// --- browser: editor authoring + Play + slice demo --------------------------
const OUT = 'out/attachment-check';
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
const errors = [];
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
  await page.waitForFunction('window.__scene3d && window.__scene3d.measure().objects.length > 0', { timeout: 20_000 });

  const editorSetup = await page.evaluate(async () => {
    const editor = window.__scene3d;
    editor.setRendererMode('cpu');
    await editor.setRenderStyleMode('editor');
    for (const object of editor.measure().objects) editor.remove(object.id);
    editor.addPlane();
    const parent = editor.measure().objects[0];
    editor.setTransform(parent.id, { position: [0, 0, 0], rotation: [0, 0, 0] });
    editor.addPlane();
    const child = editor.measure().objects[1];
    editor.setTransform(child.id, { position: [80, 10, 0], rotation: [0, 0, 0] });
    editor.select(child.id);
    const select = document.getElementById('attachment-parent');
    select.value = `object:${parent.id}`;
    select.dispatchEvent(new Event('change', { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 120));
    const controlsHidden = document.getElementById('attachment-controls').hidden;
    const fields = ['att-pos-x', 'att-pos-y', 'att-pos-z'].map((id) => document.getElementById(id).value);
    const offsetX = document.getElementById('att-pos-x');
    offsetX.value = '140';
    offsetX.dispatchEvent(new Event('change', { bubbles: true }));
    const posLag = document.getElementById('att-pos-lag');
    posLag.value = '0.03';
    posLag.dispatchEvent(new Event('change', { bubbles: true }));
    const rotLag = document.getElementById('att-rot-lag');
    rotLag.value = '0.22';
    rotLag.dispatchEvent(new Event('change', { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 120));
    const beforeMove = editor.measure();
    editor.setTransform(parent.id, { position: [50, 30, 0] });
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const afterMove = editor.measure();
    const attachment = editor.attachments()[0];
    let cycleError = null;
    try {
      editor.attachTarget({ kind: 'object', id: parent.id }, { kind: 'object', id: child.id }, { keepWorld: true });
    } catch (error) {
      cycleError = String(error.message || error);
    }
    const doc = await editor.sceneJSON();
    return {
      parentId: parent.id,
      childId: child.id,
      controlsHidden,
      fields,
      attachment,
      cycleError,
      parentAuthored: afterMove.objects.find((object) => object.id === parent.id).matrix,
      childAuthored: afterMove.objects.find((object) => object.id === child.id).matrix,
      childDisplayBefore: beforeMove.objects.find((object) => object.id === child.id).displayMatrix,
      childDisplayAfter: afterMove.objects.find((object) => object.id === child.id).displayMatrix,
      docAttachments: doc.attachments,
    };
  });
  assert(editorSetup.controlsHidden === false
    && editorSetup.fields.join(',') === '80,10,0'
    && editorSetup.attachment.local.position[0] === 140
    && editorSetup.attachment.follow.positionLag === 0.03
    && editorSetup.attachment.follow.rotationLag === 0.22,
  `inspector attachment controls preserve world pose and edit offset/lags (${JSON.stringify(editorSetup.attachment)})`);
  assert(nearVec(eyeOf(editorSetup.childDisplayBefore), [140, 10, 0], 1e-3)
    && nearVec(eyeOf(editorSetup.childDisplayAfter), [190, 40, 0], 1e-3),
  'moving the parent moves the attached child in the editor');
  assert(nearVec(eyeOf(editorSetup.childAuthored), [80, 10, 0], 1e-6),
    'attached child authored matrix stays untouched while the parent moves');
  assert(/cycle/.test(editorSetup.cycleError || ''),
    `editor rejects a cyclic attachment (${editorSetup.cycleError})`);
  assert(editorSetup.docAttachments.length === 1
    && editorSetup.docAttachments[0].child.id === editorSetup.childId
    && editorSetup.docAttachments[0].parent.id === editorSetup.parentId
    && editorSetup.docAttachments[0].local.position[0] === 140,
  'attachment serializes to scene.json');

  // Detach keeps world pose, undo restores the attachment, and inspector reach
  // excludes the child itself and would-be cycles.
  const detachUndo = await page.evaluate(async () => {
    const editor = window.__scene3d;
    const child = editor.measure().objects.find((object) => object.name === 'Plane 2')
      || editor.measure().objects[1];
    editor.select(child.id);
    const parentSelect = document.getElementById('attachment-parent');
    const optionValues = [...parentSelect.options].map((option) => option.value);
    document.getElementById('attachment-detach').click();
    await new Promise((resolve) => setTimeout(resolve, 80));
    const detached = editor.measure().objects.find((object) => object.id === child.id).matrix.slice();
    const listAfterDetach = editor.attachments().length;
    editor.undo();
    await new Promise((resolve) => setTimeout(resolve, 80));
    return {
      optionValues,
      childId: child.id,
      detached,
      listAfterDetach,
      listAfterUndo: editor.attachments().length,
      attachedAgain: editor.attachmentState().list[0]?.matrix?.slice() || null,
    };
  });
  assert(!detachUndo.optionValues.includes(`object:${detachUndo.childId}`),
    'inspector parent list omits the child itself');
  assert(nearVec(eyeOf(detachUndo.detached), [190, 40, 0], 1e-3) && detachUndo.listAfterDetach === 0,
    'detach keeps the child at its attached world pose');
  assert(detachUndo.listAfterUndo === 1 && detachUndo.attachedAgain
    && nearVec(eyeOf(detachUndo.attachedAgain), [190, 40, 0], 1e-3),
  'undo restores the attachment relationship and resolved pose');

  // Modal G on an attached child edits its parent-local offset, not its
  // authored fallback matrix.
  const beforeModal = await page.evaluate(() => {
    const editor = window.__scene3d;
    const child = editor.measure().objects.find((object) => object.name === 'Plane 2')
      || editor.measure().objects[1];
    editor.select(child.id);
    document.activeElement?.blur?.();
    const box = document.getElementById('view').getBoundingClientRect();
    return {
      childId: child.id,
      local: editor.attachments()[0].local.position.slice(),
      authored: child.matrix.slice(),
      point: { x: box.left + 180, y: box.top + 180 },
    };
  });
  await page.mouse.move(beforeModal.point.x, beforeModal.point.y);
  await page.keyboard.press('g');
  for (let index = 1; index <= 6; index++) {
    await page.mouse.move(beforeModal.point.x + (48 * index) / 6, beforeModal.point.y + (12 * index) / 6);
    await new Promise((resolve) => setTimeout(resolve, 18));
  }
  await page.keyboard.press('Enter');
  await new Promise((resolve) => setTimeout(resolve, 150));
  const afterModal = await page.evaluate((childId) => {
    const editor = window.__scene3d;
    const child = editor.measure().objects.find((object) => object.id === childId);
    return {
      local: editor.attachments()[0].local.position.slice(),
      authored: child.matrix.slice(),
      display: child.displayMatrix.slice(),
      undo: editor.historyState().undo,
    };
  }, beforeModal.childId);
  assert(JSON.stringify(afterModal.local) !== JSON.stringify(beforeModal.local)
    && JSON.stringify(afterModal.authored) === JSON.stringify(beforeModal.authored),
  'G on an attached child edits the attachment local offset, not the authored matrix');
  assert(nearVec(eyeOf(beforeModal.authored), [80, 10, 0], 1e-6)
    && !nearVec(eyeOf(afterModal.display), eyeOf(beforeModal.authored), 1e-3),
  'attached child authored matrix stays put while its display follows the new offset');

  // Deleting the parent detaches surviving children at their current world
  // pose, and undo restores both the parent and the attachment.
  const parentDeleteResult = await page.evaluate(async () => {
    const editor = window.__scene3d;
    const attachment = editor.attachments()[0];
    if (!attachment) return null;
    const parentId = attachment.parent.id;
    const childId = attachment.child.id;
    const expected = editor.measure().objects.find((object) => object.id === childId)?.displayMatrix?.slice();
    editor.select(parentId);
    document.getElementById('delete-target').click();
    await new Promise((resolve) => setTimeout(resolve, 80));
    const child = editor.measure().objects.find((object) => object.id === childId);
    const result = {
      expected,
      world: child?.matrix?.slice() || null,
      attachments: editor.attachments().length,
    };
    editor.undo();
    await new Promise((resolve) => setTimeout(resolve, 80));
    result.restoredParent = editor.measure().objects.some((object) => object.id === parentId);
    result.restoredAttachments = editor.attachments().length;
    return result;
  });
  assert(parentDeleteResult
    && parentDeleteResult.attachments === 0
    && nearVec(eyeOf(parentDeleteResult.world), eyeOf(parentDeleteResult.expected), 1e-3),
  `deleting an attached parent preserves the surviving child at its attached world pose (${JSON.stringify(parentDeleteResult)})`);
  assert(parentDeleteResult?.restoredParent && parentDeleteResult.restoredAttachments === 1,
    'undo restores a deleted parent and its attachment relationship');

  // Camera attachment in the editor viewport.
  const cameraAttach = await page.evaluate(async () => {
    const editor = window.__scene3d;
    const parentId = editor.measure().objects[0].id;
    editor.setTransform(parentId, { position: [50, 30, 0], rotation: [0, 0, 0] });
    editor.select('camera');
    editor.attachTarget(
      { kind: 'camera', id: 'camera' },
      { kind: 'object', id: parentId },
      {
        keepWorld: false,
        local: { position: [0, 70, 210], rotation: [0, 0, 0], scale: [1, 1, 1] },
        follow: { positionLag: 0.03, rotationLag: 0.22, lookAt: { localPoint: [0, 4, 0] } },
      },
    );
    editor.setViewMode('orbit');
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    editor.setTransform(parentId, { position: [80, 40, -20] });
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const measured = editor.measure();
    const debug = measured.cameraDebug.find((camera) => camera.id === 'camera');
    return {
      parentId,
      debug,
      cameraParent: document.getElementById('attachment-parent').value,
      controlsHidden: document.getElementById('attachment-controls').hidden,
      attachments: editor.attachments(),
    };
  });
  assert(cameraAttach.debug && nearVec(eyeOf(cameraAttach.debug.matrix), [80, 110, 190], 1e-3)
    && cameraAttach.cameraParent === `object:${cameraAttach.parentId}`
    && cameraAttach.controlsHidden === false,
  `camera attachment moves its editor frustum with the parent (${JSON.stringify(cameraAttach.debug?.matrix)})`);

  // Editor Play on a generalized attached-camera scene.
  const playAuthorCamera = M4.invert(M4.lookAt([0, 77, 165], [0, 30, 0], [0, 1, 0]));
  const playScene = await page.evaluate(async (cameraMatrix) => {
    const editor = window.__scene3d;
    const doc = {
      format: 'setpiece.scene',
      version: 2,
      name: 'Attached Play',
      camera: {
        matrix: cameraMatrix,
        lens: 'perspective',
        fov: 48,
        resolution: [640, 360],
      },
      objects: [{
        id: 'actor', name: 'Actor', kind: 'shape', matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 22, 0, 1],
        plane: { size: [24, 44], fill: '#ff9f43' }, size: [24, 44], level: 'main',
      }],
      play: {
        playerObjectId: 'actor', fixedStep: 1 / 60, levels: ['main'],
        actors: [{ id: 'a1', objectId: 'actor', controller: 'character', width: 24, height: 44, depth: 24, speed: 140, level: 'main' }],
      },
      attachments: [{
        id: 'player-camera', child: { kind: 'camera', id: 'camera' }, parent: { kind: 'object', id: 'actor' },
        local: { position: [0, 70, 210], rotation: [0, 0, 0], scale: [1, 1, 1] },
        follow: { positionLag: 0.03, rotationLag: 0.22, lookAt: { localPoint: [0, 4, 0] } },
      }],
    };
    await editor.applySceneJSON(doc);
    editor.setRendererMode('cpu');
    const authoredCamera = editor.measure().camera.matrix.slice();
    await editor.play();
    editor.pausePlay();
    editor.setPlayInput(['KeyD']);
    editor.playAdvance(6);
    const early = editor.playState();
    editor.playAdvance(60);
    const settled = editor.playState();
    const settledPlayer = settled.player;
    editor.setPlayInput([]);
    const attachedEarly = editor.attachmentState().playback;
    editor.stopPlay();
    const after = editor.measure();
    return {
      authoredCamera,
      earlyCamera: early.camera.matrix.slice(),
      settledCamera: settled.camera.matrix.slice(),
      earlyPlayer: early.player,
      settledPlayer,
      earlyAttachment: attachedEarly,
      afterCamera: after.camera.matrix,
      afterMode: after.mode,
      attachmentsAfter: editor.attachments().length,
    };
  }, playAuthorCamera);
  assert(playScene.earlyAttachment?.cameraAttached === true,
    'editor Play reports the attached camera from the runtime');
  const editEarlyEye = eyeOf(playScene.earlyCamera);
  const editEarlyForward = playScene.earlyCamera.slice(8, 11);
  const editToPlayer = [
    playScene.earlyPlayer.x - editEarlyEye[0],
    (playScene.earlyPlayer.y + 4) - editEarlyEye[1],
    -editEarlyEye[2],
  ];
  const editToLength = Math.hypot(...editToPlayer) || 1;
  const editAimDot = (editEarlyForward[0] * editToPlayer[0]
    + editEarlyForward[1] * editToPlayer[1]
    + editEarlyForward[2] * editToPlayer[2]) / editToLength;
  const editDesiredEarly = M4.invert(M4.lookAt(
    [playScene.earlyPlayer.x - 210, 90, 0],
    [playScene.earlyPlayer.x, 24, 0],
    [0, 1, 0],
  ));
  assert(editAimDot > 0.98 && horizontalAngleBetween(playScene.earlyCamera, editDesiredEarly) > 25,
    `editor Play camera aims at the player while its orbit yaw lags (dot ${editAimDot.toFixed(4)}, ${horizontalAngleBetween(playScene.earlyCamera, editDesiredEarly).toFixed(1)}°)`);
  assert(Math.abs(eyeOf(playScene.settledCamera)[2]) < 4
    && Math.abs(eyeOf(playScene.settledCamera)[0] - (playScene.settledPlayer.x - 210)) < 6,
  'editor Play camera settles behind the moving player');
  assert(JSON.stringify(playScene.afterCamera) === JSON.stringify(playScene.authoredCamera)
    && playScene.attachmentsAfter === 1,
  'Stop restores the authored camera and keeps the attachment data');

  // Slice demo `/play`: attached third-person camera with separate lag.
  const demoPage = await browser.newPage();
  await demoPage.setViewport({ width: 1280, height: 800 });
  demoPage.on('pageerror', (error) => errors.push(String(error?.stack || error)));
  demoPage.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
  await demoPage.evaluateOnNewDocument(() => {
    Object.defineProperty(navigator, 'webdriver', { get: () => false });
    window.__SETPIECE_HEADLESS__ = true;
  });
  await demoPage.goto(`${server.url}/app/scene.html?demo=slice&play=1`, { waitUntil: 'load', timeout: 30_000 });
  await demoPage.waitForFunction('window.__demoPlayReady === true || window.__demoPlayError || window.__demoSceneError', { timeout: 30_000 });
  await new Promise((resolve) => setTimeout(resolve, 350));
  await demoPage.screenshot({ path: join(OUT, 'demo-start.png'), timeout: 20_000 });
  const demo = await demoPage.evaluate(async () => {
    const editor = window.__scene3d;
    editor.pausePlay();
    editor.setPlayInput([]);
    editor.playAdvance(1);
    const state = () => {
      const measured = editor.measure();
      return {
        camera: measured.play.camera.matrix.slice(),
        player: measured.play.player,
        mode: measured.mode,
        attached: editor.attachmentState().playback?.cameraAttached === true,
      };
    };
    const start = state();
    editor.setPlayInput(['KeyD']);
    editor.playAdvance(6);
    const early = state();
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    await new Promise((resolve) => setTimeout(resolve, 250));
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    editor.setPlayInput([]);
    return {
      attachment: editor.attachments()[0],
      faceCamera: editor.measure().objects.find((object) => object.id === 'actor')?.faceCamera || null,
      start,
      early,
    };
  });
  await demoPage.screenshot({ path: join(OUT, 'demo-turn-early.png'), timeout: 20_000 });
  const demoSettled = await demoPage.evaluate(async () => {
    const editor = window.__scene3d;
    editor.setPlayInput(['KeyD']);
    editor.playAdvance(60);
    editor.setPlayInput([]);
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    await new Promise((resolve) => setTimeout(resolve, 250));
    const measured = editor.measure();
    return {
      camera: measured.play.camera.matrix.slice(),
      player: measured.play.player,
      rotation: measured.objects.find((object) => object.id === 'actor')?.rotation?.[1] ?? null,
    };
  });
  await demoPage.screenshot({ path: join(OUT, 'demo-turn-settled.png'), timeout: 20_000 });
  const demoAttachment = demo.attachment;
  assert(demoAttachment?.id === 'player-camera'
    && demoAttachment.child?.kind === 'camera' && demoAttachment.child?.id === 'camera'
    && demoAttachment.parent?.kind === 'object' && demoAttachment.parent?.id === 'actor'
    && JSON.stringify(demoAttachment.local.position) === JSON.stringify([0, 70, 210])
    && demoAttachment.follow.rotationMode === 'locked'
    && demoAttachment.follow.lookAt?.localPoint,
  `slice demo authors an attached third-person camera rig (${JSON.stringify(demoAttachment)})`);
  assert(demo.faceCamera?.x && demo.faceCamera?.y && demo.faceCamera?.z,
    'slice demo actor is a camera-facing billboard');
  assert(demo.start.attached && demo.start.mode === 'camera',
    'slice demo starts Play through its attached camera');
  assert(nearVec(eyeOf(demo.start.camera), [0, 92, 210], 1),
    `slice demo camera starts behind the player (${JSON.stringify(eyeOf(demo.start.camera))})`);
  // Turning to +X: desired eye is [actor.x - 210, 92, 0] and desired yaw is +90°.
  const demoDesiredEarly = M4.invert(M4.lookAt(
    [demo.early.player.x - 210, 92, 0],
    [demo.early.player.x, 26, 0],
    [0, 1, 0],
  ));
  const demoEarlyEye = eyeOf(demo.early.camera);
  const demoEarlyForward = demo.early.camera.slice(8, 11);
  const demoToPlayer = [
    demo.early.player.x - demoEarlyEye[0],
    (demo.early.player.y + 4) - demoEarlyEye[1],
    -demoEarlyEye[2],
  ];
  const demoToLength = Math.hypot(...demoToPlayer) || 1;
  const demoAimDot = (demoEarlyForward[0] * demoToPlayer[0]
    + demoEarlyForward[1] * demoToPlayer[1]
    + demoEarlyForward[2] * demoToPlayer[2]) / demoToLength;
  const demoEarlyRotationError = horizontalAngleBetween(demo.early.camera, demoDesiredEarly);
  const demoBoomDistance = Math.hypot(demoToPlayer[0], demoToPlayer[1], demoToPlayer[2]);
  metrics.demoEarlyAimDot = Number(demoAimDot.toFixed(4));
  metrics.demoEarlyRotationResidualDeg = Number(demoEarlyRotationError.toFixed(2));
  metrics.demoEarlyEye = eyeOf(demo.early.camera).map((value) => Number(value.toFixed(2)));
  metrics.demoBoomDistance = Number(demoBoomDistance.toFixed(2));
  assert(demoAimDot > 0.98,
    `slice demo locked camera keeps the player framed while moving sideways (aim dot ${demoAimDot.toFixed(4)})`);
  assert(demoBoomDistance > 190 && demoBoomDistance < 245,
    `slice demo camera boom stays anchored to the moved player (${demoBoomDistance.toFixed(1)} units)`);
  // The demo camera is a locked-direction rig: moving +X turns the player
  // toward +X but leaves camera yaw at the base -Z view until the rotate action.
  assert(demoEarlyRotationError > 80 && demoEarlyEye[2] > 150,
    `slice demo locked camera keeps its base yaw while the player runs sideways (${demoEarlyRotationError.toFixed(1)}°, eye z ${demoEarlyEye[2].toFixed(1)})`);
  const demoTargetToPlayer = [
    demoSettled.player.x - eyeOf(demoSettled.camera)[0],
    (demoSettled.player.y + 4) - eyeOf(demoSettled.camera)[1],
    -eyeOf(demoSettled.camera)[2],
  ];
  const demoSettledAimDot = (demoSettled.camera[8] * demoTargetToPlayer[0]
    + demoSettled.camera[9] * demoTargetToPlayer[1]
    + demoSettled.camera[10] * demoTargetToPlayer[2])
    / (Math.hypot(...demoTargetToPlayer) || 1);
  metrics.demoSettledAimDot = Number(demoSettledAimDot.toFixed(4));
  assert(Math.abs(demoSettled.player.x - demo.start.player.x) > 20,
    `slice demo player moved while the locked camera followed (${demo.start.player.x} -> ${demoSettled.player.x})`);
  assert(demoSettledAimDot > 0.98
    && horizontalAngleBetween(demoSettled.camera, demo.start.camera) < 3
    && Math.abs(eyeOf(demoSettled.camera)[2] - 210) < 5,
  `slice demo camera follows position at its locked base yaw (aim ${demoSettledAimDot.toFixed(4)}, eye z ${eyeOf(demoSettled.camera)[2].toFixed(1)})`);

  if (errors.length) failures.push(...errors.map((error) => `page error: ${error}`));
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
  console.error('attachment-check failed:');
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}
console.log(JSON.stringify({
  ok: true,
  checks: checks.length,
  screenshots: ['demo-start.png', 'demo-turn-early.png', 'demo-turn-settled.png'],
}, null, 2));
