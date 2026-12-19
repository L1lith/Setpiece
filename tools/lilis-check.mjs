#!/usr/bin/env node
// Lili integration checks (phase A6).
//
// Node pins the level/entity contract and runs the real Lili GameCore +
// level loader + physics + trigger plugin without a browser. The browser then
// loads a slice scene into the editor, exports the Lili project through the
// real API, bundles it with esbuild, and boots the exported project headless:
// it steps the same input in editor Play and the exported game and compares
// actor positions, animation state and the rendered frame.

import puppeteer from 'puppeteer';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import {
  createGameCore,
  createEntityList,
  createLevelLoader,
} from 'lilis-engine';
import { createSceneDocument } from '../engine/src/scene-schema.js';
import {
  createSetpieceLevels,
  createSetpiecePhysicsPlugin,
  createSetpieceGameApi,
  createSetpieceTriggerPlugin,
} from '../integrations/lilis/index.js';
import { decodePNG } from '../engine/src/png-decode.js';
import * as M4 from '../engine/src/mat4.js';

const failures = [];
const assert = (condition, message) => {
  if (!condition) failures.push(message);
};
const near = (a, b, tolerance = 1e-3) => Math.abs(a - b) <= tolerance;
const eyeOfCamera = (matrix) => (Array.isArray(matrix) ? matrix.slice(12, 15).map((value) => Number(value.toFixed(3))) : null);

const assetBytes = new Uint8Array(readFileSync('corpus/parts/p1-parts.svg'));
const assetPath = 'assets/character.svg';

function makeSliceScene() {
  return createSceneDocument({
    name: 'Harbour Slice',
    assets: {
      asset1: { src: assetPath, type: 'image/svg+xml', name: 'character.svg' },
    },
    camera: {
      matrix: M4.invert(M4.lookAt([390, 270, -420], [0, 25, 0], [0, 1, 0])),
      lens: 'perspective',
      fov: 48,
      resolution: [640, 360],
    },
    cameras: [
      {
        id: 'camera',
        name: 'Camera',
        matrix: M4.invert(M4.lookAt([390, 270, -420], [0, 25, 0], [0, 1, 0])),
        lens: 'perspective',
        fov: 48,
        resolution: [640, 360],
      },
      {
        id: 'reveal',
        name: 'Reveal camera',
        matrix: M4.invert(M4.lookAt([140, 110, 120], [20, 25, 0], [0, 1, 0])),
        lens: 'perspective',
        fov: 52,
        resolution: [640, 360],
      },
    ],
    activeCameraId: 'camera',
    cameraAnimations: [{
      id: 'reveal-fly',
      name: 'Reveal fly',
      cameraId: 'reveal',
      duration: 0.8,
      loop: false,
      tracks: [{
        property: 'position',
        keys: [
          { time: 0, value: [140, 110, 120], easing: 'easeInOut' },
          { time: 0.8, value: [40, 80, 150], easing: 'easeOut' },
        ],
      }],
    }],
    cameraShots: [{
      id: 'reveal-shot',
      name: 'Reveal shot',
      cameraId: 'reveal',
      animationId: 'reveal-fly',
      enter: { duration: 0.2, easing: 'sineInOut' },
      exit: { duration: 0.25, easing: 'easeInOut' },
      lockInput: true,
    }],
    objects: [
      {
        id: 'actor',
        name: 'Actor',
        kind: 'shape',
        matrix: M4.translate(0, 30, 0),
        plane: { size: [24, 44], fill: '#ff9f43' },
        size: [24, 44],
        level: 'main',
        renderPriority: 1,
      },
      {
        id: 'floor',
        name: 'Floor',
        kind: 'cube',
        matrix: M4.translate(0, -10, 0),
        size: [400, 20, 400],
        materialId: 'material1',
        level: 'main',
      },
      {
        id: 'prop',
        name: 'Prop',
        kind: 'svg',
        asset: 'asset1',
        matrix: M4.multiply(M4.translate(-80, 50, 0), M4.scale(0.5, 0.5, 1)),
        level: 'main',
      },
      {
        id: 'marker',
        name: 'Second marker',
        kind: 'shape',
        matrix: M4.translate(-20, 30, 0),
        plane: { size: [40, 40], fill: '#38d39f' },
        size: [40, 40],
        level: 'second',
      },
    ],
    colliders: [
      {
        id: 'floor-collider',
        name: 'Floor',
        shape: 'box',
        objectId: 'floor',
        position: [0, 0, 0],
        size: [1, 1, 1],
        static: true,
        level: 'main',
      },
    ],
    triggers: [
      {
        id: 'door-zone',
        name: 'Door zone',
        shape: 'box',
        position: [20, 20, 0],
        size: [20, 80, 80],
        once: false,
        actions: [{ type: 'emit', event: 'door' }],
        level: 'main',
      },
      {
        id: 'loading-zone',
        name: 'Loading zone',
        shape: 'box',
        position: [70, 20, 0],
        size: [40, 80, 80],
        once: true,
        actions: [{ type: 'loadLevel', level: 'second', spawn: [0, 30, 0] }],
        level: 'main',
      },
    ],
    materials: [{
      id: 'material1',
      name: 'Checker',
      kind: 'checker',
      preset: 'checker',
      tileSize: 80,
      rotation: 0,
      colorA: '#5b8cff',
      colorB: '#1b2430',
      accent: '#ffb347',
    }],
    animations: [
      {
        id: 'idle',
        name: 'Idle',
        duration: 1,
        loop: true,
        tracks: [{
          target: 'actor',
          property: 'position',
          keys: [{ time: 0, value: [0, 0, 0] }, { time: 1, value: [0, 2, 0] }],
        }],
      },
      {
        id: 'walk',
        name: 'Walk',
        duration: 0.8,
        loop: true,
        tracks: [{
          target: 'actor',
          property: 'position',
          keys: [{ time: 0, value: [0, 0, 0] }, { time: 0.8, value: [0, 4, 0] }],
        }],
        events: [{
          id: 'walk-beat', name: 'Walk beat', time: 0.1, duration: 0,
          action: { type: 'emit', event: 'walk-beat' },
        }],
      },
    ],
    stateMachines: [{
      id: 'actor-states',
      name: 'Actor states',
      objectId: 'actor',
      defaultState: 'idle',
      parameters: [{ name: 'speed', type: 'number', default: 0 }],
      states: [
        { name: 'idle', clip: 'idle', speed: 1, loop: true },
        { name: 'walk', clip: 'walk', speed: 1, loop: true },
      ],
      transitions: [
        { from: 'idle', to: 'walk', conditions: [{ parameter: 'speed', op: '>', value: 1 }], blend: 0.1 },
        { from: 'walk', to: 'idle', conditions: [{ parameter: 'speed', op: '<=', value: 1 }], blend: 0.1 },
      ],
    }],
    attachments: [{
      id: 'player-camera',
      name: 'Third-person camera',
      child: { kind: 'camera', id: 'camera' },
      parent: { kind: 'object', id: 'actor' },
      local: { position: [0, 70, 210], rotation: [0, 0, 0], scale: [1, 1, 1] },
      follow: { positionLag: 0.03, rotationLag: 0.22, lookAt: { localPoint: [0, 4, 0] } },
    }],
    play: {
      playerObjectId: 'actor',
      startLevel: 'main',
      levels: ['main', 'second'],
      fixedStep: 1 / 60,
      gravity: [0, -1800, 0],
      seed: 11,
      actors: [{
        id: 'actor1',
        name: 'Actor',
        objectId: 'actor',
        controller: 'character',
        spawn: [0, 30, 0],
        width: 24,
        height: 44,
        depth: 24,
        speed: 120,
        jumpSpeed: 560,
        level: 'main',
      }],
    },
  });
}

const sceneDoc = makeSliceScene();

// Entity transforms round-trip through Lili's documented x/y/z, rotation and
// scale properties without loss.
const authoredMatrix = M4.composeMatrix([25, 35, -15], [12, -34, 8], [2, 1.5, 0.75]);
const probeDoc = createSceneDocument({
  name: 'Transform round-trip',
  objects: [{ id: 'probe', name: 'Probe', kind: 'shape', matrix: authoredMatrix, plane: { size: [10, 10], fill: '#fff' } }],
});
const probeLevels = createSetpieceLevels(probeDoc);
const probeEntity = probeLevels.levels.main.defaultEntities.deepFlat.get()
  .find((entity) => entity.setpieceId === 'probe');
assert(Boolean(probeEntity), 'level exposes the scene object entity');
assert(near(probeEntity.x, 25) && near(probeEntity.y, 35) && near(probeEntity.z, -15),
  `entity position round-trip (${probeEntity.x},${probeEntity.y},${probeEntity.z})`);
const recomposed = M4.composeMatrix(
  [probeEntity.x, probeEntity.y, probeEntity.z],
  [probeEntity.rotation.x, probeEntity.rotation.y, probeEntity.rotation.z],
  [probeEntity.scale.x, probeEntity.scale.y, probeEntity.scale.z],
);
let matrixError = 0;
for (let index = 0; index < 16; index++) {
  matrixError = Math.max(matrixError, Math.abs(authoredMatrix[index] - recomposed[index]));
}
assert(matrixError < 1e-6, `entity transform recomposes without loss (${matrixError})`);

// Real Lili GameCore + level loader + physics + triggers, no renderer needed.
const levelsResult = createSetpieceLevels(sceneDoc);
assert(Boolean(levelsResult.player) && levelsResult.player.setpieceId === 'actor', 'player entity is created');
assert(levelsResult.levelNames.includes('main') && levelsResult.levelNames.includes('second'),
  'both levels are generated');
const mainNames = levelsResult.levels.main.defaultEntities.deepFlat.get().map((entity) => entity.setpieceId || entity.kind);
assert(mainNames.includes('floor') && mainNames.includes('prop'),
  `main level entities: ${mainNames.join(',')}`);
assert(!mainNames.includes('actor'), 'player lives on the root list, outside level swaps');
assert(!mainNames.includes('marker'), 'second-level objects stay out of the main level');

const nodeEntities = createEntityList();
nodeEntities.addChild(levelsResult.player);
const nodeLoader = createLevelLoader(nodeEntities, levelsResult.levels, {
  defaultLevel: levelsResult.startLevel,
  player: levelsResult.player,
});
const nodeCore = createGameCore({ plugins: [] });
const nodePhysics = createSetpiecePhysicsPlugin(nodeEntities, {
  gravity: sceneDoc.play.gravity,
  groundY: 0,
  fixedStep: sceneDoc.play.fixedStep,
});
const nodeApi = createSetpieceGameApi({
  scene: sceneDoc,
  entities: nodeEntities,
  gameCore: nodeCore,
  physics: nodePhysics,
  levelLoader: nodeLoader,
  player: levelsResult.player,
});
const nodeTriggers = createSetpieceTriggerPlugin(nodeApi);
const nodeEvents = [];
nodeApi.on('trigger-event', (event) => nodeEvents.push(event.event));
for (const plugin of [nodePhysics, nodeTriggers, nodeLoader]) nodeCore.addPlugin(plugin);
await nodeCore.mount();
await nodeApi.whenIdle();
nodeApi.player().input = { keys: new Set(['KeyD']) };
for (let step = 0; step < 12; step++) {
  nodePhysics.tick({ delta: 1000 / 60 });
  await nodeApi.whenIdle();
}
const nodeAfterMove = nodeApi.state();
assert(near(nodeAfterMove.player.position[0], 24, 0.5),
  `Lili physics moved the actor (x=${nodeAfterMove.player.position[0]})`);
assert(near(nodeAfterMove.player.position[1], 22, 0.5),
  `Lili physics landed the actor on the box floor (y=${nodeAfterMove.player.position[1]})`);
assert(nodeEvents.includes('door'), `emit trigger action fired (${nodeEvents.join(',')})`);
assert(nodeApi.level === 'main', 'loading zone not reached after 12 steps');

let triggered = false;
for (let step = 0; step < 45 && !triggered; step++) {
  nodePhysics.tick({ delta: 1000 / 60 });
  await nodeApi.whenIdle();
  triggered = nodeApi.level === 'second';
}
assert(triggered, `loading zone switched to second (level=${nodeApi.level})`);
assert(Boolean(nodeApi.entityForObject('marker')), 'second-level marker exists after loading');
assert(nodeApi.player().id === levelsResult.player.id, 'player entity survives the loading zone');
assert(!nodeApi.entityForObject('prop'), 'main-level prop is unloaded with the old level');
await nodeCore.unmount();

// Browser: editor export + exported Lili project parity and trigger handling.
const OUT = 'out/lilis-check';
const EXPORT_DIR = join(OUT, 'project');
const root = process.cwd();
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};
await rm(EXPORT_DIR, { recursive: true, force: true });
await mkdir(EXPORT_DIR, { recursive: true });

function maskedCompare(editorImage, liliImage) {
  const width = Math.min(editorImage.width, liliImage.width);
  const height = Math.min(editorImage.height, liliImage.height);
  let count = 0;
  let absolute = 0;
  let maxDeltaSum = 0;
  let sampleA = 0;
  let sampleB = 0;
  let aa = 0;
  let bb = 0;
  let ab = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const offset = (y * width + x) * 4;
      if (liliImage.data[offset + 3] < 250) continue;
      const ra = 0.2126 * editorImage.data[offset] + 0.7152 * editorImage.data[offset + 1] + 0.0722 * editorImage.data[offset + 2];
      const rb = 0.2126 * liliImage.data[offset] + 0.7152 * liliImage.data[offset + 1] + 0.0722 * liliImage.data[offset + 2];
      sampleA += ra;
      sampleB += rb;
      aa += ra * ra;
      bb += rb * rb;
      ab += ra * rb;
      for (let channel = 0; channel < 3; channel++) {
        const delta = Math.abs(editorImage.data[offset + channel] - liliImage.data[offset + channel]);
        absolute += delta;
        maxDeltaSum = Math.max(maxDeltaSum, delta);
      }
      count += 1;
    }
  }
  if (!count) return { count, mae: 255, ssim: 0, maxDelta: 255 };
  const meanA = sampleA / count;
  const meanB = sampleB / count;
  const varA = aa / count - meanA * meanA;
  const varB = bb / count - meanB * meanB;
  const cov = ab / count - meanA * meanB;
  const c1 = (0.01 * 255) ** 2;
  const c2 = (0.03 * 255) ** 2;
  const ssim = ((2 * meanA * meanB + c1) * (2 * cov + c2))
    / ((meanA * meanA + meanB * meanB + c1) * (varA + varB + c2));
  return {
    count,
    mae: absolute / (count * 3),
    ssim,
    maxDelta: maxDeltaSum,
  };
}

const browser = await puppeteer.launch({
  headless: true,
  protocolTimeout: 60_000,
  args: [
    '--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu-sandbox',
    '--enable-unsafe-swiftshader', '--no-proxy-server', '--force-color-profile=srgb',
  ],
});
let report = {};
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 800 });
  const errors = [];
  page.on('pageerror', (error) => errors.push(String(error?.stack || error)));
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
  await page.evaluateOnNewDocument(() => { window.__SETPIECE_HEADLESS__ = true; });
  await page.setRequestInterception(true);
  page.on('request', async (request) => {
    const url = new URL(request.url());
    if (url.hostname !== 'viewer.local') return request.abort();
    const full = normalize(join(root, decodeURIComponent(url.pathname)));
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
  await page.goto('http://viewer.local/app/scene.html', { waitUntil: 'load', timeout: 30_000 });
  await page.waitForFunction('window.__sceneReady === true || window.__viewerError', { timeout: 30_000 });

  const fresh = await page.evaluate(async (doc, bytes) => {
    const editor = window.__scene3d;
    await editor.setRenderStyleMode('editor');
    await editor.applySceneJSON(doc, [{ src: 'assets/character.svg', bytes }]);
    editor.setRendererMode('cpu');
    await new Promise((resolve) => setTimeout(resolve, 150));
    return editor.measure().objects.map((object) => ({ id: object.id, kind: object.kind }));
  }, sceneDoc, [...assetBytes]);
  assert(fresh.some((object) => object.id === 'prop' && object.kind === 'svg'), 'editor loaded the SVG asset');

  const STEPS = 12;
  const editorFrame = await page.evaluate(async (steps) => {
    const editor = window.__scene3d;
    await editor.play();
    editor.pausePlay();
    editor.setPlayInput(['KeyD']);
    const snapshot = editor.playAdvance(steps);
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const view = document.getElementById('view');
    const margin = 18;
    const availableW = Math.max(1, view.width - margin * 2);
    const availableH = Math.max(1, view.height - margin * 2);
    const aspect = 640 / 360;
    let width = availableW;
    let height = width / aspect;
    if (height > availableH) {
      height = availableH;
      width = height * aspect;
    }
    const region = {
      x: Math.round((view.width - width) / 2),
      y: Math.round((view.height - height) / 2),
      w: Math.max(1, Math.round(width)),
      h: Math.max(1, Math.round(height)),
    };
    const shot = document.createElement('canvas');
    shot.width = region.w;
    shot.height = region.h;
    shot.getContext('2d').drawImage(view, region.x, region.y, region.w, region.h, 0, 0, region.w, region.h);
    const state = editor.playState();
    editor.playCameraShot('reveal-shot');
    editor.playAdvance(20);
    const shotState = editor.playState();
    editor.stopPlay();
    return {
      dataUrl: shot.toDataURL('image/png'),
      region,
      player: state.player,
      level: state.level,
      machines: state.snapshot.machines,
      stepCount: state.stepCount,
      camera: state.camera?.matrix?.slice() || null,
      cameraAttached: state.camera?.attachment ? true : false,
      shotCamera: shotState.camera?.matrix?.slice() || null,
      shotState: shotState.cameraShot || null,
      shotPhase: shotState.cameraShot?.phase || null,
      timelineEvents: (state.snapshot?.timelineEvents || []).map((event) => event.name),
    };
  }, STEPS);
  assert(editorFrame.player, 'editor Play produced a player state');
  const editorMachine = editorFrame.machines.find((entry) => entry.objectId === 'actor');
  assert(editorMachine?.state === 'walk', `editor Play state machine is walk (${editorMachine?.state})`);

  const exported = await page.evaluate(() => window.__scene3d.exportLiliProject());
  for (const file of exported.files) {
    const target = normalize(join(EXPORT_DIR, file.path));
    if (!target.startsWith(EXPORT_DIR)) continue;
    await mkdir(join(target, '..'), { recursive: true });
    await writeFile(target, Buffer.from(file.base64, 'base64'));
  }
  const fileMap = new Map(exported.files.map((file) => [file.path, Buffer.from(file.base64, 'base64')]));
  assert(fileMap.has('scene.json'), 'export includes scene.json');
  assert(fileMap.has('assets/character.svg'), 'export includes assets/');
  assert(fileMap.has('game.js') && fileMap.has('user-plugin.js'), 'export includes game.js and user plugin');
  assert(fileMap.has('README.md') && fileMap.has('THIRD_PARTY_NOTICES.md'), 'export includes README and license notice');
  assert(fileMap.has('vendor/setpiece/integrations/lilis/renderer.js'), 'export vendors integration modules');
  assert(fileMap.has('vendor/setpiece/engine/src/attachments.js'), 'export vendors the shared attachment solver');
  const packageJson = JSON.parse(fileMap.get('package.json').toString('utf8'));
  assert(packageJson.dependencies['lilis-engine'] === '1.1.6', 'package pins lilis-engine 1.1.6');
  const gameSource = fileMap.get('game.js').toString('utf8');
  assert(gameSource.includes('createGameLoop') && gameSource.includes('createSetpiecePlugin')
    && gameSource.includes('createSetpiecePhysicsPlugin') && gameSource.includes('createUserPlugin'),
  'game.js composes the loop, renderer, physics and user plugin');
  const notice = fileMap.get('THIRD_PARTY_NOTICES.md').toString('utf8');
  assert(/MESMV|Modified Earth Stewardship/.test(notice), 'Lili license is reproduced in the export');

  // Run the exported project's own build script; it resolves esbuild from the
  // workspace node_modules because the export sits under out/.
  execFileSync(process.execPath, [join(EXPORT_DIR, 'build.mjs')], {
    cwd: root,
    stdio: 'pipe',
  });

  const liliPage = await browser.newPage();
  await liliPage.setViewport({ width: editorFrame.region.w, height: editorFrame.region.h });
  const liliErrors = [];
  liliPage.on('pageerror', (error) => liliErrors.push(String(error?.stack || error)));
  liliPage.on('console', (message) => { if (message.type() === 'error') liliErrors.push(message.text()); });
  await liliPage.evaluateOnNewDocument(({ width, height }) => {
    window.__SETPIECE_MANUAL__ = true;
    window.__SETPIECE_WIDTH__ = width;
    window.__SETPIECE_HEIGHT__ = height;
  }, { width: editorFrame.region.w, height: editorFrame.region.h });
  await liliPage.setRequestInterception(true);
  liliPage.on('request', async (request) => {
    const url = new URL(request.url());
    if (url.hostname !== 'lili.local') return request.abort();
    const relative = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname);
    const full = normalize(join(EXPORT_DIR, relative));
    if (!full.startsWith(EXPORT_DIR)) return request.abort();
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
  await liliPage.goto('http://lili.local/index.html', { waitUntil: 'load', timeout: 30_000 });
  try {
    await liliPage.waitForFunction('window.__setpieceReady === true', { timeout: 15_000 });
  } catch (error) {
    console.error('exported page did not finish booting:', liliErrors);
    await liliPage.screenshot({ path: join(OUT, 'boot-failure.png'), timeout: 15_000 }).catch(() => {});
    throw error;
  }

  const liliFrame = await liliPage.evaluate(async (steps) => {
    const api = window.setpiece;
    const events = [];
    api.on('trigger-event', (event) => events.push(event.event));
    const player = api.player();
    const initialId = player.id;
    player.input = { keys: new Set(['KeyD']) };
    await api.step(1000 / 60, steps);
    const canvas = api.renderer.canvas;
    const shot = document.createElement('canvas');
    shot.width = canvas.width;
    shot.height = canvas.height;
    shot.getContext('2d').drawImage(canvas, 0, 0);
    const state = api.state();
    const machine = api.animationState('actor');
    const draws = api.renderer.measure().draws;
    const cameraAttached = api.renderer.measure().camera?.attached === true;
    const cameraAttachmentId = api.renderer.measure().camera?.attachmentId || null;
    const actorRotationY = Number(api.entityForObject('actor')?.rotation?.y) || 0;
    const attachmentState = api.renderer.attachmentState();
    const cameraState = api.renderer.cameraState();
    const camera = cameraState.camera.matrix.slice();
    api.playCameraShot('reveal-shot');
    await api.step(1000 / 60, 20);
    const shotState = api.state();
    const shotSnapshot = api.cameraShotState();
    const shotCamera = shotState.camera?.camera?.matrix?.slice() || null;
    api.stopCameraShot();
    await api.step(1000 / 60, 18);
    return {
      dataUrl: shot.toDataURL('image/png'),
      player: state.player,
      level: state.level,
      events,
      initialId,
      machine,
      draws,
      shotCamera,
      shotState: shotSnapshot,
      shotPhase: shotSnapshot?.phase || null,
      cameraAttached,
      cameraAttachmentId,
      actorRotationY,
      attachmentState,
      camera,
      cameraState,
    };
  }, STEPS);
  assert(liliFrame.draws > 0, 'exported project rendered a frame');
  assert(editorFrame.timelineEvents.some((name) => name === 'Walk beat' || name === 'walk-beat')
    && liliFrame.events.includes('walk-beat'),
  `timeline clip events fire in editor Play and Lili (${JSON.stringify(editorFrame.timelineEvents)} / ${JSON.stringify(liliFrame.events)})`);
  assert(editorFrame.shotState?.active && editorFrame.shotPhase === 'play'
    && liliFrame.shotState?.active && liliFrame.shotPhase === 'play',
  `camera reveal shot plays in editor Play and Lili (${editorFrame.shotPhase}/${liliFrame.shotPhase})`);
  assert(Array.isArray(liliFrame.shotCamera) && liliFrame.shotCamera.length === 16
    && liliFrame.shotCamera.every((value, index) => Math.abs(value - editorFrame.shotCamera[index]) < 1e-2),
  `Lili reveal shot camera matches editor Play (${JSON.stringify(eyeOfCamera(liliFrame.shotCamera))} vs ${JSON.stringify(eyeOfCamera(editorFrame.shotCamera))})`);
  assert(editorFrame.cameraAttached && Array.isArray(editorFrame.camera)
    && Array.isArray(liliFrame.camera)
    && editorFrame.camera.every((value, index) => Math.abs(value - liliFrame.camera[index]) < 1e-3),
  `editor Play and Lili camera poses match with attachment lag (${JSON.stringify(eyeOfCamera(editorFrame.camera))} vs ${JSON.stringify(eyeOfCamera(liliFrame.camera))})`);
  assert(liliFrame.machine?.state === 'walk', `Lili animation state is walk (${liliFrame.machine?.state})`);
  assert(liliFrame.cameraAttached && liliFrame.cameraAttachmentId === 'player-camera'
    && liliFrame.attachmentState?.active?.some((entry) => entry.id === 'player-camera'),
  `Lili renderer resolves the camera attachment (${JSON.stringify({ attached: liliFrame.cameraAttached, id: liliFrame.cameraAttachmentId })})`);
  assert(near(liliFrame.actorRotationY, -90, 1e-6),
    `Lili physics writes gameplay heading (${liliFrame.actorRotationY})`);
  assert(near(liliFrame.player.position[0], editorFrame.player.x, 1e-3),
    `player x matches editor (${liliFrame.player.position[0]} vs ${editorFrame.player.x})`);
  assert(near(liliFrame.player.position[1], editorFrame.player.y, 1e-3),
    `player y matches editor (${liliFrame.player.position[1]} vs ${editorFrame.player.y})`);
  assert(near(liliFrame.player.position[2], editorFrame.player.z, 1e-3), 'player z matches editor');

  const editorPng = Buffer.from(editorFrame.dataUrl.split(',')[1], 'base64');
  const liliPng = Buffer.from(liliFrame.dataUrl.split(',')[1], 'base64');
  await writeFile(join(OUT, 'editor-frame.png'), editorPng);
  await writeFile(join(OUT, 'lili-frame.png'), liliPng);
  const editorImage = decodePNG(editorPng);
  const liliImage = decodePNG(liliPng);
  const parity = maskedCompare(editorImage, liliImage);
  assert(parity.count > 2000, `Lili frame has opaque artwork (${parity.count} px)`);
  assert(parity.ssim > 0.90, `editor/Lili frame SSIM ${parity.ssim.toFixed(4)}`);
  assert(parity.mae < 18, `editor/Lili frame MAE ${parity.mae.toFixed(2)}`);

  const triggerState = await liliPage.evaluate(async () => {
    const api = window.setpiece;
    const events = [];
    api.on('trigger-event', (event) => events.push(event.event));
    await api.step(1000 / 60, 50);
    await api.whenIdle();
    const player = api.player();
    return {
      level: api.level,
      playerId: player.id,
      player: api.state().player,
      lastTrigger: player.lastTrigger || null,
      lastLoadingZone: player.lastLoadingZone === true,
      marker: Boolean(api.entityForObject('marker')),
      prop: Boolean(api.entityForObject('prop')),
      events,
    };
  });
  assert(triggerState.level === 'second', `exported project loaded second level (${triggerState.level})`);
  assert(triggerState.marker, 'second-level marker entity is active');
  assert(!triggerState.prop, 'old level prop was unloaded');
  assert(triggerState.playerId === liliFrame.initialId, 'player entity survives the loading zone');
  assert(triggerState.lastLoadingZone, 'user plugin reacted to the loading-zone trigger');
  const triggerEvents = [...(liliFrame.events || []), ...(triggerState.events || [])];
  assert(triggerEvents.includes('door'), `emit trigger action reached the API (${triggerEvents.join(',')})`);
  for (const error of liliErrors) failures.push(`Lili page error: ${error}`);

  // Automatic rAF mode composes createGameLoop and keeps drawing.
  const autoPage = await browser.newPage();
  const autoErrors = [];
  autoPage.on('pageerror', (error) => autoErrors.push(String(error?.stack || error)));
  autoPage.setRequestInterception(true);
  autoPage.on('request', async (request) => {
    const url = new URL(request.url());
    if (url.hostname !== 'lili.local') return request.abort();
    const relative = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname);
    const full = normalize(join(EXPORT_DIR, relative));
    if (!full.startsWith(EXPORT_DIR)) return request.abort();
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
  await autoPage.goto('http://lili.local/index.html', { waitUntil: 'load', timeout: 30_000 });
  await autoPage.waitForFunction('window.__setpieceReady === true', { timeout: 30_000 });
  await autoPage.waitForFunction('window.setpiece.renderer.measure().draws > 0', { timeout: 10_000 });
  const auto = await autoPage.evaluate(() => ({
    manual: window.setpiece.manual,
    draws: window.setpiece.renderer.measure().draws,
    mounted: window.setpiece.game.mounted,
  }));
  assert(auto.manual === false && auto.draws > 0 && auto.mounted === true,
    `rAF game loop runs (${JSON.stringify(auto)})`);
  for (const error of autoErrors) failures.push(`auto page error: ${error}`);

  report = {
    editorPlayer: editorFrame.player,
    liliPlayer: liliFrame.player,
    parity,
    liliMachine: liliFrame.machine?.state,
    trigger: triggerState,
    exportFiles: exported.files.length,
    auto,
  };
  if (errors.length) failures.push(...errors.map((error) => `editor page error: ${error}`));
  await page.screenshot({ path: join(OUT, 'editor-export.png'), timeout: 20_000 });
  await liliPage.screenshot({ path: join(OUT, 'lili-exported.png'), timeout: 20_000 });
} finally {
  await browser.close();
}

if (failures.length) {
  console.error('lilis-check failed:');
  for (const failure of failures) console.error(`  - ${failure}`);
  console.error(JSON.stringify(report, null, 2));
  process.exit(1);
}
console.log(JSON.stringify({ ok: true, ...report }, null, 2));
