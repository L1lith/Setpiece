#!/usr/bin/env node
// Play-in-editor check (phase A2).
//
// Builds a small box/plane map with a billboard test actor, drives Play with
// real toolbar buttons and keyboard input, and asserts:
//   - the viewport uses the scene camera during Play
//   - input advances the actor on the fixed simulation clock
//   - Pause stops the clock, Play resumes it, Stop restores the authored view
//   - simulation never mutates authored matrices or camera
//   - two runs with the same seed and input produce identical snapshots

import puppeteer from 'puppeteer';
import { mkdir, readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';

const OUT = 'out/play-check';
const root = process.cwd();
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

await mkdir(OUT, { recursive: true });
const failures = [];
const errors = [];
const check = (condition, message) => {
  if (condition) console.log(`  ok   ${message}`);
  else {
    console.log(`  FAIL ${message}`);
    failures.push(message);
  }
};

const browser = await puppeteer.launch({
  headless: true,
  protocolTimeout: 30_000,
  args: [
    '--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu-sandbox',
    '--enable-unsafe-swiftshader', '--no-proxy-server', '--force-color-profile=srgb',
  ],
});
const page = await browser.newPage();
await page.setViewport({ width: 1280, height: 800 });
page.on('pageerror', (error) => errors.push(String(error?.stack || error)));
page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
await page.evaluateOnNewDocument(() => { window.__SETPIECE_HEADLESS__ = true; });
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

try {
  await page.goto('http://viewer.local/app/scene.html', { waitUntil: 'load', timeout: 30_000 });
  await page.waitForFunction('window.__sceneReady === true || window.__viewerError', { timeout: 30_000 });
  const bootError = await page.evaluate(() => window.__viewerError || null);
  if (bootError) throw new Error(bootError);

  const setup = await page.evaluate(async () => {
    const editor = window.__scene3d;
    for (const object of editor.measure().objects) editor.remove(object.id);
    editor.setRendererMode('cpu');
    editor.setRenderStyleMode('editor');
    editor.addCube();
    const cube = editor.measure().objects.find((object) => object.kind === 'cube');
    editor.setTransform(cube.id, { position: [0, -8, 0], scale: [5, 0.16, 5] });
    const actor = editor.addTestActor();
    editor.setTransform(actor.id, { position: [0, 22, 0] });
    editor.setPlayPlayer(actor.id);
    editor.setCamera({
      position: [0, 52, -280],
      rotation: [0, 0, 0],
      fov: 46,
      resolution: [640, 480],
    });
    editor.setViewMode('orbit');
    editor.setView(-24, 14, 1);
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const authored = editor.measure();
    const doc = await editor.sceneJSON();
    return {
      actorId: actor.id,
      cubeId: cube.id,
      view: authored.view,
      cameraMatrix: authored.camera.matrix,
      matrices: Object.fromEntries(authored.objects.map((object) => [object.id, object.matrix])),
      docObjects: doc.objects.map((object) => ({ id: object.id, matrix: object.matrix })),
      docCamera: doc.camera.matrix,
    };
  });
  check(Boolean(setup.actorId), 'test actor created');
  check(setup.view.mode === 'orbit', 'started in orbit view');

  // Real UI: Play button, then drag the actor with D while the preview rAF loop
  // feeds wall time into the fixed-step accumulator.
  await page.click('#play-start');
  await page.waitForFunction('window.__scene3d.measure().play.active === true', { timeout: 10_000 });
  let state = await page.evaluate(() => window.__scene3d.measure());
  check(state.mode === 'camera', 'Play switches the viewport to the scene camera');
  check(state.play.fixedStep === 1 / 60, `fixed step is 60 Hz (${state.play.fixedStep})`);
  const startX = state.play.player.x;

  await page.evaluate(() => window.__scene3d.setPlayInput(['KeyD']));
  await new Promise((resolve) => setTimeout(resolve, 320));
  state = await page.evaluate(() => window.__scene3d.measure());
  check(state.play.player.x > startX + 20, `KeyD moved the actor (${startX.toFixed(1)} -> ${state.play.player.x.toFixed(1)})`);
  const movedX = state.play.player.x;
  const movedTime = state.play.time;

  // Authored matrices must not move while playing; only displayMatrix does.
  const during = await page.evaluate((ids) => {
    const measured = window.__scene3d.measure();
    return {
      matrices: Object.fromEntries(measured.objects.map((object) => [object.id, object.matrix])),
      camera: measured.camera.matrix,
      displayMatrix: measured.objects.find((object) => object.id === ids.actorId)?.displayMatrix,
    };
  }, setup);
  check(JSON.stringify(during.matrices) === JSON.stringify(setup.matrices), 'authored object matrices are unchanged during Play');
  check(JSON.stringify(during.camera) === JSON.stringify(setup.cameraMatrix), 'scene camera matrix is unchanged during Play');
  check(JSON.stringify(during.displayMatrix) !== JSON.stringify(setup.matrices[setup.actorId]), 'display matrix follows the simulation pose');
  await page.screenshot({ path: join(OUT, 'play.png'), timeout: 20_000 });

  // Pause through the real toolbar button: the clock must stop.
  await page.click('#play-pause');
  await new Promise((resolve) => setTimeout(resolve, 120));
  const pausedA = await page.evaluate(() => window.__scene3d.measure().play);
  await new Promise((resolve) => setTimeout(resolve, 180));
  const pausedB = await page.evaluate(() => window.__scene3d.measure().play);
  check(pausedA.paused && pausedB.paused, 'Pause button pauses the session');
  check(Math.abs(pausedB.time - pausedA.time) < 1e-9, `Pause stops the simulation clock (${pausedA.time.toFixed(3)} -> ${pausedB.time.toFixed(3)})`);
  check(Math.abs(pausedB.player.x - pausedA.player.x) < 1e-9, 'Pause freezes the actor position');

  // Play resumes from the paused session.
  await page.click('#play-start');
  await page.evaluate(() => window.__scene3d.setPlayInput([]));
  await page.evaluate(() => window.__scene3d.setPlayInput(['KeyD']));
  await new Promise((resolve) => setTimeout(resolve, 220));
  const resumed = await page.evaluate(() => window.__scene3d.measure().play);
  check(!resumed.paused && resumed.time > pausedB.time, 'Play resumes the paused clock');
  check(resumed.player.x > pausedB.player.x, 'Play resumes the paused actor motion');

  await page.click('#play-stop');
  await new Promise((resolve) => setTimeout(resolve, 250));
  const restored = await page.evaluate(async (ids) => {
    const measured = window.__scene3d.measure();
    const doc = await window.__scene3d.sceneJSON();
    return {
      play: measured.play,
      mode: measured.mode,
      view: measured.view,
      matrices: Object.fromEntries(measured.objects.map((object) => [object.id, object.matrix])),
      camera: measured.camera.matrix,
      docObjects: doc.objects.map((object) => ({ id: object.id, matrix: object.matrix })),
      docCamera: doc.camera.matrix,
      ids,
    };
  }, setup);
  check(restored.play.active === false, 'Stop ends the Play session');
  check(restored.mode === 'orbit', 'Stop restores the authored orbit view');
  check(JSON.stringify(restored.view) === JSON.stringify(setup.view), 'Stop restores the authored view parameters');
  check(JSON.stringify(restored.matrices) === JSON.stringify(setup.matrices), 'Stop restores every authored object matrix');
  check(JSON.stringify(restored.camera) === JSON.stringify(setup.cameraMatrix), 'Stop restores the scene camera matrix');
  check(JSON.stringify(restored.docObjects) === JSON.stringify(setup.docObjects), 'Stop leaves scene.json object matrices untouched');
  check(JSON.stringify(restored.docCamera) === JSON.stringify(setup.docCamera), 'Stop leaves scene.json camera untouched');
  await page.screenshot({ path: join(OUT, 'restored.png'), timeout: 20_000 });

  // Two exact runs: start, pause before a displayed frame, apply the same input
  // for 90 fixed steps, compare snapshots. Recreates the session each time.
  const run = async () => page.evaluate(async () => {
    const editor = window.__scene3d;
    const started = await editor.play();
    editor.pausePlay();
    editor.setPlayInput(['KeyD', 'Space']);
    editor.playAdvance(90);
    const snapshot = editor.playState().snapshot;
    editor.stopPlay();
    return { snapshot, startTime: started.time };
  });
  const first = await run();
  const second = await run();
  check(JSON.stringify(first.snapshot) === JSON.stringify(second.snapshot),
    'two Play runs with the same inputs match bit-for-bit');

  // Collider authoring through the real Play panel. The selected cube becomes
  // a box collider; changing its size, converting it to a loading-zone trigger
  // and switching back all write authored scene data.
  await page.evaluate((id) => window.__scene3d.select(id), setup.cubeId);
  await page.select('#play-collider-shape', 'box');
  await new Promise((resolve) => setTimeout(resolve, 120));
  let authored = await page.evaluate(() => window.__scene3d.colliders());
  check(authored.colliders.some((collider) => collider.objectId === setup.cubeId),
    'Collider select creates a collider for the selected object');
  await page.evaluate(() => {
    const input = document.getElementById('play-collider-size-x');
    input.value = '120';
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await new Promise((resolve) => setTimeout(resolve, 80));
  authored = await page.evaluate(() => window.__scene3d.colliders());
  const sized = authored.colliders.find((collider) => collider.objectId === setup.cubeId);
  check(sized?.size?.[0] === 120, `Collider size input resizes the volume (${sized?.size?.[0]})`);

  await page.evaluate(() => document.getElementById('play-trigger-enabled').click());
  await page.select('#play-trigger-action', 'loadLevel');
  await page.evaluate(() => {
    const level = document.getElementById('play-trigger-level');
    level.value = 'second';
    level.dispatchEvent(new Event('change', { bubbles: true }));
    const spawn = document.getElementById('play-trigger-spawn');
    spawn.value = '100,40,0';
    spawn.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await new Promise((resolve) => setTimeout(resolve, 120));
  authored = await page.evaluate(() => window.__scene3d.colliders());
  const trigger = authored.triggers.find((entry) => entry.objectId === setup.cubeId);
  check(Boolean(trigger), 'Trigger toggle converts the collider into a trigger volume');
  check(trigger?.actions?.[0]?.type === 'loadLevel' && trigger.actions[0].level === 'second',
    'Trigger action/level fields persist a loading-zone action');
  check(JSON.stringify(trigger?.actions?.[0]?.spawn) === JSON.stringify([100, 40, 0]),
    'Trigger spawn field persists the spawn point');

  // Back to a box collider for the overlay screenshot; then hide the artwork
  // and prove the collider survives as an invisible wall.
  await page.evaluate(() => document.getElementById('play-trigger-enabled').click());
  await new Promise((resolve) => setTimeout(resolve, 140));
  await page.screenshot({ path: join(OUT, 'collider-overlay.png'), timeout: 20_000 });
  const overlayCount = await page.evaluate(() => window.__scene3d.colliders().colliders.length);
  check(overlayCount >= 1, 'a collider volume exists for the overlay');
  const persisted = await page.evaluate(async (id) => {
    window.__scene3d.setVisible(id, false);
    const doc = await window.__scene3d.sceneJSON();
    const object = doc.objects.find((entry) => entry.id === id);
    return {
      visible: object?.visible,
      colliders: doc.colliders.length,
      triggers: doc.triggers.length,
    };
  }, setup.cubeId);
  check(persisted.visible === false, 'hidden artwork stays hidden in scene.json');
  check(persisted.colliders >= 1, 'invisible wall keeps its collider in scene.json');

  if (errors.length) {
    console.log('page errors:');
    for (const error of errors) console.log(`  - ${error}`);
    failures.push(...errors.map((error) => `page error: ${error}`));
  }
} finally {
  await browser.close();
}

if (failures.length) {
  console.error(`play-check failed: ${failures.length} failure(s)`);
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}
console.log('play-check ok');
