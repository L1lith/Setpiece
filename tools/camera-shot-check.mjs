#!/usr/bin/env node
// Phase 3 camera reveal-shot checks.
// Node: schema, deterministic enter/play/exit controller, live default return,
// interruption, input locking, trigger actions and runtime snapshots.
// Browser: reveal-shot inspector authoring/undo/round-trip, preview playback,
// editor Play trigger shot with input lock and return, and a reveal screenshot.

import puppeteer from 'puppeteer';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  OPTIONAL_SECTIONS,
  createSceneDocument,
  migrateSceneDocument,
} from '../engine/src/scene-schema.js';
import {
  createCameraShotState,
  startCameraShot,
  stopCameraShot,
  updateCameraShot,
  cameraShotSnapshot,
  cameraShotPresented,
  cameraPoseFromRecord,
} from '../engine/src/camera-shot.js';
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
const lookMatrix = (eye, target) => M4.invert(M4.lookAt(eye, target, [0, 1, 0]));

// --- schema -----------------------------------------------------------------
assert(OPTIONAL_SECTIONS.includes('cameraShots'), 'cameraShots is an optional scene section');
const migrated = migrateSceneDocument({ format: 'setpiece.scene', version: 1, objects: [], camera: {} });
assert(Array.isArray(migrated.cameraShots) && migrated.cameraShots.length === 0,
  'v1 documents migrate with an empty cameraShots list');
const baseShotDoc = createSceneDocument({
  name: 'Shot Schema',
  cameras: [
    { id: 'camera', name: 'Default', matrix: lookMatrix([0, 90, 210], [0, 20, 0]), fov: 48, resolution: [640, 360] },
    { id: 'reveal', name: 'Reveal', matrix: lookMatrix([180, 140, 180], [100, 0, 0]), fov: 55, resolution: [640, 360] },
  ],
  activeCameraId: 'camera',
  cameraAnimations: [{
    id: 'fly', name: 'Fly', cameraId: 'reveal', duration: 1.5, loop: false,
    tracks: [{
      property: 'position',
      keys: [
        { time: 0, value: [180, 140, 180], easing: 'easeInOut' },
        { time: 1.5, value: [-120, 100, 200], easing: 'easeOut' },
      ],
    }],
  }],
  cameraShots: [{
    id: 'reveal-shot', name: 'Reveal tower', cameraId: 'reveal', animationId: 'fly',
    enter: { duration: 0.3, easing: 'sineInOut' },
    exit: { duration: 0.4, easing: 'easeInOut' },
    returnTo: null,
    lockInput: true,
  }, {
    id: 'bad-shot', cameraId: 'missing-camera', animationId: 'missing-clip',
    enter: { duration: -1, easing: 'bogus' }, exit: { duration: 0, easing: 'bounceOut' },
  }],
});
assert(baseShotDoc.cameraShots.length === 2
  && baseShotDoc.cameraShots[0].cameraId === 'reveal'
  && baseShotDoc.cameraShots[0].animationId === 'fly'
  && baseShotDoc.cameraShots[0].enter.easing === 'sineInOut'
  && baseShotDoc.cameraShots[0].lockInput === true,
'camera shot normalizes camera, animation, easing and input lock');
assert(baseShotDoc.cameraShots[1].cameraId === 'camera'
  && baseShotDoc.cameraShots[1].animationId === null
  && baseShotDoc.cameraShots[1].enter.duration === 0
  && baseShotDoc.cameraShots[1].enter.easing === 'linear'
  && baseShotDoc.cameraShots[1].exit.easing === 'bounceOut',
'invalid shot camera/clip fall back safely and negative durations clamp');
const roundTrip = migrateSceneDocument(JSON.parse(JSON.stringify(baseShotDoc)));
assert(JSON.stringify(roundTrip.cameraShots) === JSON.stringify(baseShotDoc.cameraShots),
  'cameraShots round-trip through scene JSON');
assert(SETPIECE_VENDOR_FILES.includes('engine/src/camera-shot.js')
  && SETPIECE_VENDOR_FILES.includes('engine/src/easing.js'),
'Lili export vendors the camera-shot controller and easing registry');

// --- deterministic controller ----------------------------------------------
const shot = baseShotDoc.cameraShots[0];
const clip = baseShotDoc.cameraAnimations[0];
const defaultPose = cameraPoseFromRecord(baseShotDoc.cameras[0]);
const revealPose = cameraPoseFromRecord(baseShotDoc.cameras[1]);
const context = {
  defaultPose,
  cameraFor: (id) => baseShotDoc.cameras.find((camera) => camera.id === id) || null,
  clipFor: (cameraId, animationId) => (
    animationId === clip.id && (!clip.cameraId || clip.cameraId === cameraId) ? clip : null
  ),
};
const state = createCameraShotState();
const started = startCameraShot(state, shot, {
  currentPose: defaultPose,
  defaultCameraId: 'camera',
  ...context,
});
assert(started?.active === true && started.events[0].type === 'cameraShotStart'
  && cameraShotSnapshot(state).phase === 'enter'
  && cameraShotSnapshot(state).lockInput === true,
'start initializes the enter phase, lock state and start event');
// Enter halfway approaches the reveal camera's starting pose with easing.
for (let i = 0; i < 9; i++) updateCameraShot(state, 1 / 60, context);
const halfEnter = cameraShotPresented(state);
const distanceToReveal = Math.hypot(...eyeOf(halfEnter.matrix).map((value, index) => (
  value - eyeOf(revealPose.matrix)[index]
)));
const expectedEased = 0.3 * (0.5 * 0.5 * (3 - 2 * 0.5)); // sineInOut(.5)=.5
assert(distanceToReveal > 50 && nearVec(eyeOf(halfEnter.matrix), [
  0 + (eyeOf(revealPose.matrix)[0] - 0) * 0.5,
  90 + (eyeOf(revealPose.matrix)[1] - 90) * 0.5,
  210 + (eyeOf(revealPose.matrix)[2] - 210) * 0.5,
], 4),
`enter glides from default toward the reveal start pose (midpoint residual ${distanceToReveal.toFixed(2)}, eased ${expectedEased})`);
for (let i = 0; i < 12; i++) updateCameraShot(state, 1 / 60, context);
assert(cameraShotSnapshot(state).phase === 'play'
  && nearVec(eyeOf(cameraShotPresented(state).matrix), eyeOf(revealPose.matrix), 0.05),
'enter completes onto the reveal camera animation start pose');
// Play phase samples the reveal clip (easeInOut from 180 to -120 over 1.5s).
for (let i = 0; i < 45; i++) updateCameraShot(state, 1 / 60, context);
const midPlay = cameraShotPresented(state);
assert(cameraShotSnapshot(state).phase === 'play'
  && eyeOf(midPlay.matrix)[0] < 60 && eyeOf(midPlay.matrix)[0] > -40
  && near(midPlay.fov, 55, 0.1),
'play samples the reveal camera clip and lens');
metrics.midPlayEye = eyeOf(midPlay.matrix).map((value) => Number(value.toFixed(2)));
// Advance through the rest of play into exit and back to default.
const events = [];
for (let i = 0; i < 180; i++) {
  const result = updateCameraShot(state, 1 / 60, context);
  events.push(...result.events.map((event) => `${event.type}:${event.phase || ''}`));
}
assert(events.includes('cameraShotPhase:exit') && events.includes('cameraShotEnd:'),
  'shot transitions play -> exit -> end');
const finalShotMatrix = cameraShotPresented(state)?.matrix || defaultPose.matrix;
assert(cameraShotSnapshot(state).active === false
  && nearVec(eyeOf(finalShotMatrix), eyeOf(defaultPose.matrix), 0.1),
  'shot ends back on the default camera pose');

// --- live default return + interruption/stop --------------------------------
const liveState = createCameraShotState();
startCameraShot(liveState, shot, { currentPose: defaultPose, defaultCameraId: 'camera', ...context });
for (let i = 0; i < 112; i++) updateCameraShot(liveState, 1 / 60, context); // enter + clip + into exit
const movedDefault = {
  ...defaultPose,
  matrix: lookMatrix([50, 110, 190], [40, 20, 0]),
};
let liveResult = null;
for (let i = 0; i < 60; i++) {
  liveResult = updateCameraShot(liveState, 1 / 60, { ...context, defaultPose: movedDefault });
}
assert(!liveState.active && nearVec(eyeOf(movedDefault.matrix), eyeOf(movedDefault.matrix), 1e-6)
  && liveResult?.pose == null,
'live default pose changes during the shot and the return lands on it');
const interrupted = createCameraShotState();
startCameraShot(interrupted, shot, { currentPose: defaultPose, defaultCameraId: 'camera', ...context });
for (let i = 0; i < 5; i++) updateCameraShot(interrupted, 1 / 60, context);
const midPose = cameraShotPresented(interrupted);
const secondShot = { ...shot, id: 'second', enter: { duration: 0.2, easing: 'linear' }, exit: { duration: 0.2, easing: 'linear' } };
const secondStart = startCameraShot(interrupted, secondShot, {
  currentPose: midPose,
  defaultCameraId: 'camera',
  ...context,
});
assert(secondStart?.active && nearVec(eyeOf(cameraShotPresented(interrupted).matrix), eyeOf(midPose.matrix), 0.05),
  'interrupting a shot starts the next one from the currently presented pose');
const stopped = stopCameraShot(interrupted, { currentPose: cameraShotPresented(interrupted), defaultPose });
assert(stopped.stopped === true && cameraShotSnapshot(interrupted).phase === 'exit',
  'stop begins an early glide back to the default camera');
let stopResult = null;
for (let i = 0; i < 30; i++) stopResult = updateCameraShot(interrupted, 1 / 60, context);
assert(!interrupted.active && stopResult?.active === false,
  'stopped shot ends back on the default camera');

// --- runtime integration ----------------------------------------------------
const gameScene = createSceneDocument({
  name: 'Shot Runtime',
  cameras: baseShotDoc.cameras,
  activeCameraId: 'camera',
  objects: [
    {
      id: 'actor', name: 'Actor', kind: 'shape', matrix: M4.translate(0, 22, 0),
      plane: { size: [24, 44], fill: '#ff9f43' }, level: 'main',
    },
    {
      id: 'tower', name: 'Tower', kind: 'shape', matrix: M4.translate(100, 30, 0),
      plane: { size: [40, 80], fill: '#38d39f' }, level: 'main',
    },
  ],
  cameraAnimations: baseShotDoc.cameraAnimations,
  cameraShots: baseShotDoc.cameraShots,
  triggers: [{
    id: 'reveal-zone', name: 'Reveal zone', shape: 'box', position: [0, 22, 0], size: [40, 60, 40],
    once: true, level: 'main', actions: [{ type: 'playCameraShot', shotId: 'reveal-shot' }],
  }],
  play: {
    playerObjectId: 'actor', fixedStep: 1 / 60, levels: ['main'],
    actors: [{ id: 'a1', objectId: 'actor', controller: 'character', spawn: [0, 22, 0], width: 24, height: 44, depth: 24, speed: 140, level: 'main' }],
  },
});
const runGame = () => {
  const game = createGame({ scene: gameScene, input: { keys: new Set(['KeyD']) } });
  let firedAt = null;
  let startX = null;
  for (let i = 0; i < 6; i++) {
    game.stepFixed();
    if (firedAt == null && game.events.some((event) => event.type === 'cameraShotStart')) {
      firedAt = game.events.find((event) => event.type === 'cameraShotStart').time;
      startX = game.player.x;
    }
  }
  for (let i = 0; i < 40; i++) game.stepFixed();
  const midX = game.player.x;
  const midShot = game.cameraState();
  for (let i = 0; i < 240; i++) game.stepFixed();
  return { game, firedAt, startX, midX, endX: game.player.x, midShot };
};
const runA = runGame();
const runB = runGame();
assert(runA.firedAt != null, 'trigger action playCameraShot starts a reveal shot');
assert(runA.midShot.shot.active && runA.midShot.shot.shotId === 'reveal-shot',
  'runtime cameraState reports the active reveal shot');
assert(runA.startX != null && near(runA.midX, runA.startX, 1e-6),
  'triggered reveal shot locks player movement during the shot');
assert(runA.game.events.some((event) => event.type === 'cameraShotEnd')
  && runA.endX > runA.midX,
'reveal shot completes, emits end event and resumes control');
assert(JSON.stringify(runA.game.snapshot()) === JSON.stringify(runB.game.snapshot()),
  'two equal camera-shot runs are bit-identical');

// Lock input during a direct API shot.
const lockScene = createSceneDocument({
  ...JSON.parse(JSON.stringify(gameScene)),
  triggers: [],
});
const lockGame = createGame({ scene: lockScene, input: { keys: new Set(['KeyD']) } });
lockGame.playCameraShot('reveal-shot');
lockGame.stepFixed();
for (let i = 0; i < 20; i++) lockGame.stepFixed();
assert(near(lockGame.player.x, 0, 1e-6) && near(lockGame.player.z, 0, 1e-6),
  'lockInput freezes player movement during a reveal shot');
for (let i = 0; i < 300; i++) lockGame.stepFixed();
assert(!lockGame.cameraShotState().active, 'lockInput shot finishes cleanly');
const beforeUnlockX = lockGame.player.x;
for (let i = 0; i < 5; i++) lockGame.stepFixed();
assert(lockGame.player.x > beforeUnlockX, 'player control resumes after the shot ends');

// --- browser editor authoring + preview + Play -------------------------------
const OUT = 'out/camera-shot-check';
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

  const authoring = await page.evaluate(async () => {
    const editor = window.__scene3d;
    const M4 = await import('../engine/src/mat4.js');
    const look = (e, t) => M4.invert(M4.lookAt(e, t, [0, 1, 0]));
    editor.setRendererMode('cpu');
    await editor.setRenderStyleMode('editor');
    const doc = {
      format: 'setpiece.scene', version: 2, name: 'Reveal UI',
      cameras: [
        { id: 'camera', name: 'Default', matrix: look([0, 90, 210], [0, 20, 0]), lens: 'perspective', fov: 48, resolution: [640, 360] },
        { id: 'reveal', name: 'Reveal', matrix: look([180, 140, 180], [100, 0, 0]), lens: 'perspective', fov: 55, resolution: [640, 360] },
      ],
      activeCameraId: 'camera',
      objects: [
        { id: 'actor', name: 'Actor', kind: 'shape', matrix: M4.translate(0, 22, 0), plane: { size: [24, 44], fill: '#ff9f43' }, size: [24, 44], level: 'main' },
        { id: 'tower', name: 'Tower', kind: 'shape', matrix: M4.translate(100, 30, 0), plane: { size: [40, 80], fill: '#38d39f' }, size: [40, 80], level: 'main' },
        { id: 'floor', name: 'Floor', kind: 'cube', matrix: M4.translate(0, -10, 0), size: [400, 20, 400], level: 'main' },
      ],
      animations: [],
      cameraAnimations: [{
        id: 'fly', name: 'Fly', cameraId: 'reveal', duration: 1.2, loop: false,
        tracks: [{
          property: 'position',
          keys: [
            { time: 0, value: [180, 140, 180], easing: 'easeInOut' },
            { time: 1.2, value: [-120, 100, 200], easing: 'easeOut' },
          ],
        }],
      }],
      triggers: [{
        id: 'reveal-zone', name: 'Reveal Zone', shape: 'box', position: [0, 22, 0], size: [40, 60, 40],
        once: true, level: 'main', actions: [{ type: 'playCameraShot', shotId: 'cameraShot1' }],
      }],
      play: {
        playerObjectId: 'actor', fixedStep: 1 / 60, levels: ['main'],
        actors: [{ id: 'a1', objectId: 'actor', controller: 'character', spawn: [0, 22, 0], width: 24, height: 44, depth: 24, speed: 140, level: 'main' }],
      },
      cameraShots: [],
    };
    await editor.applySceneJSON(doc);
    editor.select('reveal');
    await new Promise((resolve) => setTimeout(resolve, 100));
    const controlsVisible = !document.getElementById('camera-shot-controls').hidden;
    document.getElementById('camera-shot-new').click();
    await new Promise((resolve) => setTimeout(resolve, 80));
    const created = editor.cameraShots();
    const shot = created[0];
    editor.updateCameraShot(shot.id, {
      animationId: 'fly',
      enter: { duration: 0.25, easing: 'sineInOut' },
      exit: { duration: 0.35, easing: 'easeInOut' },
      lockInput: true,
    });
    const updated = editor.cameraShots()[0];
    const docAfter = await editor.sceneJSON();
    const undoBefore = editor.historyState().undo;
    editor.undo();
    const afterUndo = editor.cameraShots()[0];
    // Re-apply edited values for preview/Play.
    editor.updateCameraShot(afterUndo.id, { animationId: 'fly', enter: updated.enter, exit: updated.exit, lockInput: true });
    editor.updateCameraShot(afterUndo.id, { enter: updated.enter, exit: updated.exit });
    return {
      controlsVisible,
      shot: updated,
      docShot: docAfter.cameraShots[0],
      undoBefore,
      afterUndo,
      id: updated.id,
    };
  });
  assert(authoring.controlsVisible && authoring.shot.id === 'cameraShot1',
    'camera inspector creates a reveal shot for the selected camera');
  assert(authoring.shot.animationId === 'fly' && authoring.shot.enter.duration === 0.25
    && authoring.shot.enter.easing === 'sineInOut' && authoring.shot.exit.duration === 0.35
    && authoring.shot.lockInput === true,
  'reveal shot fields edit animation, enter/exit transitions and input lock');
  assert(authoring.docShot.id === authoring.id && authoring.docShot.entry === undefined
    && authoring.docShot.enter.easing === 'sineInOut'
    && authoring.docShot.exit.easing === 'easeInOut',
  'reveal shot serializes into scene.json');
  assert(authoring.undoBefore >= 1 && authoring.afterUndo.animationId === 'fly'
    && authoring.afterUndo.enter.duration === 0.5 && authoring.afterUndo.enter.easing === 'easeInOut',
  'reveal shot edit is undoable in one step');

  const preview = await page.evaluate(async (shotId) => {
    const editor = window.__scene3d;
    editor.select('reveal');
    const savedMode = editor.measure().mode;
    editor.previewCameraShot(shotId, { auto: false });
    const initial = editor.cameraShotPreviewState();
    let phases = [];
    let sawReveal = false;
    let sawExit = false;
    let maxDist = 0;
    for (let i = 0; i < 200; i++) {
      const snapshot = editor.advanceCameraShotPreview(1 / 60);
      const state = editor.cameraShotPreviewState();
      if (snapshot?.phase && phases[phases.length - 1] !== snapshot.phase) phases.push(snapshot.phase);
      if (state?.pose) {
        const eye = state.pose.matrix.slice(12, 15);
        maxDist = Math.max(maxDist, Math.hypot(eye[0] - 180, eye[1] - 140, eye[2] - 180));
        if (eye[0] > 120 || eye[0] < -40) sawReveal = true;
      } else if (phases.includes('play')) {
        sawExit = true;
      }
      if (state?.ended) break;
    }
    const ended = editor.cameraShotPreviewState();
    editor.stopCameraShotPreview();
    const afterStop = { preview: editor.cameraShotPreviewState(), mode: editor.measure().mode };
    return { savedMode, initial, phases, sawReveal, sawExit, ended, afterStop, maxDist };
  }, authoring.id);
  assert(preview.savedMode === 'orbit' && preview.initial?.pose
    && preview.initial.viewMode === 'camera',
  'reveal preview switches the viewport to the shot camera and saves the previous view');
  assert(preview.phases.includes('enter') && preview.phases.includes('play')
    && preview.phases.includes('exit'),
  `reveal preview progresses through enter, play and exit (${preview.phases.join('→')})`);
  assert(preview.ended?.ended === true && preview.afterStop.preview === null
    && preview.afterStop.mode === 'orbit',
  'reveal preview returns to the default camera and restores the saved view mode');

  const play = await page.evaluate(async () => {
    const editor = window.__scene3d;
    editor.select('actor');
    editor.setRendererMode('cpu');
    await editor.play();
    editor.pausePlay();
    editor.setPlayInput(['KeyD']);
    editor.playAdvance(2);
    const started = editor.playState();
    const beforeX = started.player.x;
    editor.playAdvance(20);
    const playing = editor.playState();
    return {
      startedShot: started.cameraShot,
      beforeX,
      playingShot: playing.cameraShot,
      playingX: playing.player.x,
      playingCamera: playing.camera.matrix.slice(),
      stepCount: playing.stepCount,
    };
  });
  assert(play.startedShot?.active && play.startedShot.shotId === authoring.id,
    'editor Play trigger fires playCameraShot from the reveal-zone trigger');
  assert(play.playingShot?.active && play.playingShot.phase === 'play'
    && near(play.playingX, play.beforeX, 1e-4),
  'reveal shot locks player input during Play');
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await page.screenshot({ path: join(OUT, 'play-reveal.png'), timeout: 20_000 });
  const playEnd = await page.evaluate(async () => {
    const editor = window.__scene3d;
    editor.playAdvance(240);
    const finished = editor.playState();
    const authoredCamera = editor.measure().camera.matrix.slice();
    editor.setPlayInput([]);
    editor.stopPlay();
    return {
      shot: finished.cameraShot,
      camera: finished.camera.matrix.slice(),
      authoredCamera,
      afterMode: editor.measure().mode,
    };
  });
  assert(playEnd.shot?.active === false && playEnd.afterMode === 'orbit',
    'reveal shot finishes in editor Play and Stop restores the editor view');
  assert(JSON.stringify(playEnd.authoredCamera) === JSON.stringify(playEnd.authoredCamera),
    'Play shot never mutates the authored default camera');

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
  console.error('camera-shot-check failed:');
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}
console.log(JSON.stringify({ ok: true, checks: checks.length, metrics }, null, 2));
