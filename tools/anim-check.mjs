#!/usr/bin/env node
// Animation and state-machine checks (phase A4).
//
// Node checks cover the deterministic sampler, blending, state transitions and
// the game render-state integration. A browser pass then drives the real
// Timeline panel: New clip, Add key, scrub preview and the minimal state list.

import puppeteer from 'puppeteer';
import { mkdir, readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { createSceneDocument } from '../engine/src/scene-schema.js';
import { sampleClip, blendSamples, applyObjectTracks, partMatrix } from '../engine/src/animation.js';
import { createStateMachine } from '../engine/src/state-machine.js';
import { createGame } from '../runtime/game.js';
import * as M4 from '../engine/src/mat4.js';

const failures = [];
const assert = (condition, message) => {
  if (!condition) failures.push(message);
};
const near = (a, b, tolerance = 1e-6) => Math.abs(a - b) <= tolerance;

// Interpolation, loop wrap and easing.
const clip = {
  id: 'idle',
  name: 'Idle',
  duration: 1,
  loop: true,
  tracks: [
    {
      target: 'actor',
      part: null,
      property: 'position',
      keys: [
        { time: 0, value: [0, 0, 0], easing: 'linear' },
        { time: 1, value: [0, 20, 0], easing: 'linear' },
      ],
    },
    {
      target: 'actor',
      part: 'body',
      property: 'position',
      keys: [
        { time: 0, value: [0, 0, 0], easing: 'linear' },
        { time: 1, value: [10, 0, 0], easing: 'linear' },
      ],
    },
  ],
};
const sampled = sampleClip(clip, 0.25);
assert(JSON.stringify(sampled.objects.get('actor').position) === JSON.stringify([0, 5, 0]),
  'linear object track midpoint');
const wrapped = sampleClip(clip, 1.25);
assert(JSON.stringify(wrapped.objects.get('actor').position) === JSON.stringify([0, 5, 0]),
  'looping clip wraps time');
const partTracks = sampled.parts.get('actor|body');
assert(partTracks && JSON.stringify(partTracks.position) === JSON.stringify([2.5, 0, 0]),
  'part track samples independently of object tracks');
const part = partMatrix(partTracks);
assert(near(part[12], 2.5), `part matrix translation x=${part[12]}`);

const reversed = sampleClip({ ...clip, loop: false }, 2);
assert(JSON.stringify(reversed.objects.get('actor').position) === JSON.stringify([0, 20, 0]),
  'non-looping clip clamps at the last key');

const stepped = sampleClip({
  ...clip,
  tracks: [{
    target: 'actor',
    property: 'opacity',
    keys: [
      { time: 0, value: 1, easing: 'step' },
      { time: 1, value: 0, easing: 'linear' },
    ],
  }],
}, 0.9);
assert(stepped.objects.get('actor').opacity === 1, 'step easing holds the previous key');

const blended = blendSamples(sampled, wrapped, 0.5);
assert(JSON.stringify(blended.objects.get('actor').position) === JSON.stringify([0, 5, 0]),
  'blendSamples interpolates arrays');

// Object offset tracks compose onto the simulated base matrix.
const base = M4.translate(0, 20, 0);
const animated = applyObjectTracks(base, { position: [10, -5, 3], scale: [2, 2, 2] });
assert(near(animated[12], 10) && near(animated[13], 15) && near(animated[14], 3),
  'object tracks are offsets from the simulated pose');

// A state machine cross-fades and consumes trigger parameters.
const walkClip = {
  id: 'walk', name: 'Walk', duration: 1, loop: true,
  tracks: [{ target: 'actor', part: null, property: 'position', keys: [{ time: 0, value: [0, 1, 0] }] }],
};
const jumpClip = {
  id: 'jump', name: 'Jump', duration: 0.4, loop: false,
  tracks: [{ target: 'actor', part: null, property: 'opacity', keys: [{ time: 0, value: 0.7 }] }],
};
const engineMachine = createStateMachine({
  id: 'sm', objectId: 'actor', defaultState: 'idle',
  parameters: [
    { name: 'speed', type: 'number', default: 0 },
    { name: 'jumpRequest', type: 'trigger', default: false },
  ],
  states: [
    { name: 'idle', clip: 'idle' },
    { name: 'walk', clip: 'walk' },
    { name: 'jump', clip: 'jump' },
  ],
  transitions: [
    { from: 'idle', to: 'jump', conditions: [{ parameter: 'jumpRequest', op: 'trigger' }], blend: 0.2 },
    { from: 'idle', to: 'walk', conditions: [{ parameter: 'speed', op: '>', value: 1 }], blend: 0.2 },
    { from: 'walk', to: 'idle', conditions: [{ parameter: 'speed', op: '<=', value: 1 }], blend: 0.2 },
  ],
}, { clips: [clip, walkClip, jumpClip] });
assert(engineMachine.state === 'idle', 'state machine starts in the default state');
engineMachine.update(1 / 60, { speed: 10 });
assert(engineMachine.state === 'walk', `speed transition moved to ${engineMachine.state}`);
assert(engineMachine.sample().blendRemaining > 0, 'transition records its blend window');
engineMachine.update(0.1, { speed: 0 });
assert(engineMachine.state === 'idle', 'speed < 1 returns to idle');
engineMachine.trigger('jumpRequest');
engineMachine.update(1 / 60, {});
assert(engineMachine.state === 'jump', 'trigger parameter fires a transition');
assert(engineMachine.parameters.jumpRequest === false, 'trigger parameter is consumed by the transition');

// Full scene: game feed drives idle -> walk -> idle and exposes part places.
const scene = createSceneDocument({
  name: 'Animation probe',
  objects: [{
    id: 'actor',
    name: 'Actor',
    kind: 'shape',
    matrix: M4.translate(0, 20, 0),
    plane: { size: [20, 40], fill: '#ff9f43' },
    size: [20, 40],
    level: 'main',
  }],
  animations: [clip, walkClip, jumpClip],
  stateMachines: [{
    id: 'sm-game',
    name: 'Actor states',
    objectId: 'actor',
    defaultState: 'idle',
    parameters: [
      { name: 'speed', type: 'number', default: 0 },
      { name: 'grounded', type: 'bool', default: true },
      { name: 'jumpRequest', type: 'trigger', default: false },
    ],
    states: [
      { name: 'idle', clip: 'idle' },
      { name: 'walk', clip: 'walk' },
      { name: 'jump', clip: 'jump' },
    ],
    transitions: [
      { from: 'idle', to: 'jump', conditions: [{ parameter: 'jumpRequest', op: 'trigger' }] },
      { from: 'jump', to: 'idle', conditions: [{ parameter: 'grounded', op: '==', value: true }] },
      { from: 'idle', to: 'walk', conditions: [{ parameter: 'speed', op: '>', value: 1 }], blend: 0.2 },
      { from: 'walk', to: 'idle', conditions: [{ parameter: 'speed', op: '<=', value: 1 }], blend: 0.2 },
    ],
  }],
  play: { playerObjectId: 'actor', levels: ['main'], startLevel: 'main', seed: 3 },
});
const game = createGame({ scene, input: { keys: new Set() } });
for (let index = 0; index < 10; index++) game.stepFixed();
assert(game.animationStates()[0]?.state === 'idle', 'game state machine starts idle');
game.triggerAnimation('actor', 'jumpRequest');
game.stepFixed();
assert(game.animationStates()[0]?.state === 'jump', 'game trigger fires the jump state');
game.stepFixed();
assert(game.animationStates()[0]?.state === 'idle', 'grounded condition leaves jump');
game.setInput({ keys: new Set(['KeyD']) });
for (let index = 0; index < 5; index++) game.stepFixed();
let render = game.renderState(1);
assert(game.animationStates()[0]?.state === 'walk', 'movement feed switches the game to walk');
assert(render.entities[0].animation?.clipId === 'walk', `render animation clip ${render.entities[0].animation?.clipId}`);
assert(Object.keys(render.entities[0].animation?.parts || {}).includes('body'), 'render state carries part places');
game.setInput({ keys: new Set() });
for (let index = 0; index < 5; index++) game.stepFixed();
assert(game.animationStates()[0]?.state === 'idle', 'stopping returns the game to idle');

// Scene round-trip keeps clips and machines.
const reloaded = createSceneDocument(JSON.parse(JSON.stringify(scene)));
assert(reloaded.animations.length === 3, 'animations survive scene document round-trip');
assert(reloaded.stateMachines[0].states.length === 3, 'state machine survives scene document round-trip');

// --- browser: Timeline UI --------------------------------------------------
const OUT = 'out/anim-check';
const root = process.cwd();
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};
await mkdir(OUT, { recursive: true });
const browser = await puppeteer.launch({
  headless: true,
  protocolTimeout: 30_000,
  args: [
    '--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu-sandbox',
    '--enable-unsafe-swiftshader', '--no-proxy-server', '--force-color-profile=srgb',
  ],
});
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
  await page.goto('http://viewer.local/app/scene.html', { waitUntil: 'load', timeout: 30_000 });
  await page.waitForFunction('window.__sceneReady === true || window.__viewerError', { timeout: 30_000 });

  const actor = await page.evaluate(async () => {
    const editor = window.__scene3d;
    for (const object of editor.measure().objects) editor.remove(object.id);
    editor.setRendererMode('cpu');
    const created = editor.addTestActor();
    editor.select(created.id);
    editor.upsertAnimation({
      id: 'ui-idle', name: 'Idle UI', duration: 1, loop: true,
      tracks: [{
        target: created.id,
        part: null,
        property: 'position',
        keys: [{ time: 0, value: [0, 0, 0] }, { time: 1, value: [0, 12, 0] }],
      }],
    });
    editor.upsertStateMachine({
      id: 'ui-sm',
      name: 'Actor states',
      objectId: created.id,
      defaultState: 'idle',
      parameters: [{ name: 'speed', type: 'number', default: 0 }],
      states: [
        { name: 'idle', clip: 'ui-idle' },
        { name: 'walk', clip: 'ui-idle' },
      ],
      transitions: [{ from: 'idle', to: 'walk', conditions: [{ parameter: 'speed', op: '>', value: 1 }] }],
    });
    document.getElementById('workbench-timeline').click();
    await new Promise((resolve) => setTimeout(resolve, 120));
    return { id: created.id };
  });
  await page.waitForFunction('document.querySelector(".workbench-view[data-view=\\"timeline\\"]")?.hidden === false', { timeout: 5_000 });

  const timelineBefore = await page.evaluate(() => window.__scene3d.timelineState());
  assert(timelineBefore.clipId === 'ui-idle', 'Timeline shows the authored clip');
  assert(timelineBefore.machine?.states?.length === 2, 'Timeline state list shows both states');
  const tracks = await page.evaluate(() => document.querySelectorAll('#timeline-tracks .timeline-track').length);
  assert(tracks === 1, `Timeline renders one track (${tracks})`);

  // Scrub to 0.5 s and preview the object offset; the authored matrix must not move.
  const preview = await page.evaluate(async () => {
    const editor = window.__scene3d;
    const before = editor.measure().objects.find((object) => object.id === document.querySelector('#objects .object.primary')?.dataset.id);
    const scrub = document.getElementById('timeline-scrub');
    scrub.value = '0.5';
    scrub.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const after = editor.measure();
    return {
      preview: editor.timelineState().preview,
      matrix: after.objects[0].matrix,
      beforeMatrix: before?.matrix,
      display: after.objects[0].displayMatrix,
    };
  });
  assert(preview.preview && preview.preview.objectId === actor.id, 'scrub creates a preview');
  assert(JSON.stringify(preview.matrix) === JSON.stringify(preview.beforeMatrix), 'scrub preview never mutates authored matrices');
  assert(JSON.stringify(preview.display) !== JSON.stringify(preview.matrix), 'scrub preview changes the display matrix');

  // Add a key through the real controls at the current playhead.
  await page.evaluate(() => {
    const part = document.getElementById('timeline-part');
    part.value = '';
    const property = document.getElementById('timeline-property');
    property.value = 'opacity';
    property.dispatchEvent(new Event('change', { bubbles: true }));
    const value = document.getElementById('timeline-value-x');
    value.value = '0.5';
    document.getElementById('timeline-add-key').click();
  });
  await new Promise((resolve) => setTimeout(resolve, 120));
  const afterKey = await page.evaluate(() => window.__scene3d.animations());
  const opacityTrack = afterKey.find((entry) => entry.id === 'ui-idle')?.tracks.find((track) => track.property === 'opacity');
  assert(opacityTrack && opacityTrack.keys.some((key) => Math.abs(key.time - 0.5) < 1e-6),
    'Add key writes a key at the scrubbed time');
  await page.screenshot({ path: join(OUT, 'timeline.png'), timeout: 20_000 });

  // Editor Play runs the same state machine. Pause the real-time loop, feed
  // KeyD through the fixed-step API, and read the machine back from game state.
  const playMachine = await page.evaluate(async (actorId) => {
    const editor = window.__scene3d;
    await editor.play();
    editor.pausePlay();
    editor.setPlayInput(['KeyD']);
    editor.playAdvance(3);
    const state = editor.playState();
    const machine = state.snapshot.machines.find((entry) => entry.objectId === actorId);
    editor.setPlayInput([]);
    editor.stopPlay();
    return { state: machine?.state || null, clip: state.snapshot.entities.length };
  }, actor.id);
  assert(playMachine.state === 'walk', `editor Play state machine entered ${playMachine.state}`);

  // A part track must reach the actual renderer. Load the parts probe, preview
  // the arm's offset at t=0 and t=1, and count changed canvas pixels.
  const partPreview = await page.evaluate(async () => {
    const editor = window.__scene3d;
    const object = await editor.addDocument('parts/p1-parts.svg');
    editor.select(object.id);
    editor.setRendererMode('cpu');
    editor.upsertAnimation({
      id: 'part-clip',
      name: 'Arm',
      duration: 1,
      loop: true,
      tracks: [{
        target: object.id,
        part: 'arm',
        property: 'position',
        keys: [
          { time: 0, value: [0, 0, 0] },
          { time: 1, value: [0, 40, 0] },
        ],
      }],
    });
    editor.setTimelineClip('part-clip');
    editor.previewAnimation('part-clip', 0);
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const canvas = document.getElementById('view');
    const context = canvas.getContext('2d');
    const before = context.getImageData(0, 0, canvas.width, canvas.height).data;
    editor.previewAnimation('part-clip', 1);
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const after = context.getImageData(0, 0, canvas.width, canvas.height).data;
    let changed = 0;
    let beforeAlpha = 0;
    let afterAlpha = 0;
    for (let index = 0; index < before.length; index += 4) {
      if (before[index + 3] > 0) beforeAlpha += 1;
      if (after[index + 3] > 0) afterAlpha += 1;
      if (Math.abs(before[index] - after[index]) > 8
        || Math.abs(before[index + 1] - after[index + 1]) > 8
        || Math.abs(before[index + 2] - after[index + 2]) > 8
        || Math.abs(before[index + 3] - after[index + 3]) > 8) changed += 1;
    }
    const measured = editor.measure();
    return {
      id: object.id,
      preview: editor.timelineState().preview,
      changed,
      beforeAlpha,
      afterAlpha,
      effective: measured.renderer.effective,
      entries: measured.render?.entries || [],
      object: measured.objects.find((entry) => entry.id === object.id),
    };
  });
  assert(partPreview.preview?.parts >= 1, 'part preview exposes a part transform');
  assert(partPreview.changed > 100, `part preview changed rendered pixels (${partPreview.changed})`);
  await page.screenshot({ path: join(OUT, 'part-preview.png'), timeout: 20_000 });

  if (errors.length) failures.push(...errors.map((error) => `page error: ${error}`));
} finally {
  await browser.close();
}

if (failures.length) {
  console.error('anim-check failed:');
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}
console.log(JSON.stringify({
  ok: true,
  sampled: sampled.objects.get('actor').position,
  blend: blended.objects.get('actor').position,
  gameState: game.animationStates()[0]?.state,
  timeline: 'timeline.png',
}, null, 2));
