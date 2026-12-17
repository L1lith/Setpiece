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
import { parseSvg, buildScene } from '../engine/src/document.js';
import { sampleClip, blendSamples, applyObjectTracks, partMatrix, objectPartPlaces, objectPartStates } from '../engine/src/animation.js';
import { applyPartOverrides, partStatesForScene } from '../engine/src/parts.js';
import { contentPaddingForAnimations, paddingPixels } from '../engine/src/animation-bounds.js';
import { renderFrame } from '../engine/src/frame.js';
import { analyzePartLayers, buildLayerScene } from '../engine/src/part-layers.js';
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

// Rotation/scale part keys rotate around the part pivot, never the parent
// origin. A rotation key must leave the part's centre fixed instead of orbiting
// the SVG document (operator: part flew far off the SVG when adding a rotation
// animation to a part that already had position keys).
const pivotTracks = { rotation: [0, 0, 90], pivot: [10, 5] };
const pivotMatrix = partMatrix(pivotTracks);
const fixed = M4.transformPoint(pivotMatrix, 10, 5, 0);
const swung = M4.transformPoint(pivotMatrix, 20, 5, 0);
assert(near(fixed[0], 10) && near(fixed[1], 5),
  `part rotation leaves its pivot fixed (${JSON.stringify(fixed)})`);
assert(near(swung[0], 10) && near(swung[1], 15),
  `part rotation turns about the pivot (${JSON.stringify(swung)})`);

const pivotClip = {
  id: 'pivot', duration: 1, loop: true,
  tracks: [{
    target: 'actor', part: 'arm', property: 'rotation', pivot: [10, 5],
    keys: [{ time: 0, value: [0, 0, 90] }],
  }],
};
const pivotSample = sampleClip(pivotClip, 0);
const pivotSampleTracks = pivotSample.parts.get('actor|arm');
const pivotPlace = objectPartPlaces(pivotSample, 'actor')?.arm;
assert(JSON.stringify(pivotSampleTracks.pivot) === JSON.stringify([10, 5, 0]),
  'sampleClip carries the part pivot with the sampled track');
const pivotPlaced = pivotPlace ? M4.transformPoint(pivotPlace, 10, 5, 0) : null;
assert(pivotPlace && pivotPlaced && near(pivotPlaced[0], 10) && near(pivotPlaced[1], 5)
  && near(pivotPlace[12], 15) && near(pivotPlace[13], -5),
  `objectPartPlaces applies the sampled pivot (${JSON.stringify({ pivotPlace, pivotPlaced })})`);
const blendedPivot = blendSamples(pivotSample, sampleClip({
  id: 'other', duration: 1,
  tracks: [{ target: 'actor', part: 'arm', property: 'position', keys: [{ time: 0, value: [4, 0, 0] }] }],
}, 0), 0.5);
assert(JSON.stringify(blendedPivot.parts.get('actor|arm').pivot) === JSON.stringify([10, 5, 0]),
  'blendSamples preserves the part pivot');

// Unwrapped rotation keys preserve complete turns: 0 -> 1080 over one second
// samples 270/810 degrees and partMatrix keeps rotating the same direction
// instead of wrapping at +/-180.
const turnsClip = {
  id: 'turns', duration: 1, loop: true,
  tracks: [{
    target: 'actor', part: 'arm', property: 'rotation', pivot: [31.5, 25.25],
    keys: [
      { time: 0, value: [0, 0, 0], easing: 'linear' },
      { time: 1, value: [0, 0, 1080], easing: 'linear' },
    ],
  }],
};
const quarter = sampleClip(turnsClip, 0.25).parts.get('actor|arm');
const threeQuarter = sampleClip(turnsClip, 0.75).parts.get('actor|arm');
assert(near(quarter.rotation[2], 270) && near(threeQuarter.rotation[2], 810),
  `multi-turn rotation samples stay unwrapped (${quarter.rotation[2]}, ${threeQuarter.rotation[2]})`);
const quarterMatrix = partMatrix(quarter);
const pivotQuarter = M4.transformPoint(quarterMatrix, 31.5, 25.25, 0);
const armQuarter = M4.transformPoint(quarterMatrix, 34.5, 25.25, 0);
assert(near(pivotQuarter[0], 31.5) && near(pivotQuarter[1], 25.25)
  && near(armQuarter[0], 31.5) && near(armQuarter[1], 22.25),
  `partMatrix rotates continuously around the pivot at 270 degrees (${JSON.stringify(armQuarter)})`);

// Per-part visibility and opacity: authored overrides compile as hidden
// subtrees and as one opacity layer around the part (not separate fill/stroke
// alpha), and sampled part tracks expose opacity/visible for the renderers.
const styleDoc = parseSvg('<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><g id="layer1"><rect id="r1" x="10" y="10" width="60" height="60" fill="#ff0000"/><rect id="r2" x="30" y="30" width="60" height="60" fill="#0000ff"/></g></svg>');
const styleScene = buildScene(styleDoc, { viewMatrix: [1, 0, 0, 1, 0, 0], space: 'user' });
applyPartOverrides(styleScene, { visibility: { r2: false }, opacity: { r1: 0.5 } });
const styleFrame = renderFrame(styleScene, { width: 100, height: 100, background: null });
const stylePixel = (x, y) => {
  const offset = (y * 100 + x) * 4;
  return [...styleFrame.image.data.slice(offset, offset + 4)];
};
const styleStates = partStatesForScene(styleScene, { visibility: { r2: false }, opacity: { r1: 0.5 } });
assert(stylePixel(20, 20)[0] === 255 && stylePixel(20, 20)[3] === 128
  && stylePixel(70, 70)[3] === 0
  && styleStates.r1?.opacity === 0.5 && styleStates.r2?.hidden === true,
`part opacity layers and hidden subtrees render correctly (${JSON.stringify({ r1: stylePixel(20, 20), hidden: stylePixel(70, 70), styleStates })})`);
const appearanceClip = {
  id: 'appearance', duration: 1, loop: true,
  tracks: [
    { target: 'actor', part: 'arm', property: 'opacity', keys: [
      { time: 0, value: 0, easing: 'linear' }, { time: 1, value: 0.4, easing: 'linear' },
    ] },
    { target: 'actor', part: 'arm', property: 'visible', keys: [
      { time: 0, value: true }, { time: 1, value: false },
    ] },
  ],
};
const earlyAppearance = objectPartStates(sampleClip(appearanceClip, 0.4), 'actor');
const lateAppearance = objectPartStates(sampleClip(appearanceClip, 0.6), 'actor');
assert(near(earlyAppearance.arm.opacity, 0.16) && earlyAppearance.arm.visible === true
  && near(lateAppearance.arm.opacity, 0.24) && lateAppearance.arm.visible === false,
`part appearance tracks sample opacity and visibility (${JSON.stringify({ earlyAppearance, lateAppearance })})`);

// Padding for a pure rotation around the part's own centre stays within the
// existing viewBox; an origin rotation would demand ~18 units on the left.
const turnDoc = parseSvg('<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40" viewBox="0 0 40 40"><g id="arm"><rect x="30" y="10" width="8" height="8" fill="#ff9f43"/></g></svg>');
const turnPadding = contentPaddingForAnimations({
  doc: turnDoc, objectId: 'actor',
  animations: [{
    id: 'turn', duration: 1, loop: true,
    tracks: [{
      target: 'actor', part: 'arm', property: 'rotation',
      keys: [{ time: 0, value: [0, 0, 0] }, { time: 1, value: [0, 0, 90] }],
    }],
  }],
});
assert(turnPadding.left < 4 && turnPadding.right < 4 && turnPadding.top < 4 && turnPadding.bottom < 4,
  `rotation about the part centre needs no origin-orbit padding (${JSON.stringify(turnPadding)})`);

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

// A property present in only the outgoing clip fades toward neutral instead of
// sticking at its last value and snapping when the transition ends.
const outgoing = sampleClip({
  id: 'out', duration: 1,
  tracks: [{ target: 'actor', part: null, property: 'position', keys: [{ time: 0, value: [0, 10, 0] }] }],
}, 0);
const incoming = sampleClip({
  id: 'in', duration: 1,
  tracks: [{ target: 'actor', part: null, property: 'scale', keys: [{ time: 0, value: [1, 1, 1] }] }],
}, 0);
const fading = blendSamples(outgoing, incoming, 0.5);
assert(JSON.stringify(fading.objects.get('actor').position) === JSON.stringify([0, 5, 0]),
  'blendSamples fades a property missing from the incoming clip');
const fadedOut = blendSamples(outgoing, incoming, 1);
assert(JSON.stringify(fadedOut.objects.get('actor').position) === JSON.stringify([0, 0, 0]),
  'blendSamples reaches neutral for a property absent from the incoming clip');

// Object offset tracks compose onto the simulated base matrix.
const base = M4.translate(0, 20, 0);
const animated = applyObjectTracks(base, { position: [10, -5, 3], scale: [2, 2, 2] });
assert(near(animated[12], 10) && near(animated[13], 15) && near(animated[14], 3),
  'object tracks are offsets from the simulated pose');

// Animated parts that swing outside the SVG viewBox request extra baked
// texture margin so retained backends and CPU blit rects never clip them.
const paddingDoc = parseSvg('<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40" viewBox="0 0 40 40"><g id="arm"><rect x="30" y="10" width="8" height="8" fill="#ff9f43"/></g></svg>');
const padding = contentPaddingForAnimations({
  doc: paddingDoc,
  objectId: 'actor',
  animations: [{
    id: 'reach', duration: 1, loop: true,
    tracks: [{
      target: 'actor', part: 'arm', property: 'position',
      keys: [{ time: 0, value: [0, 0, 0] }, { time: 1, value: [12, -16, 0] }],
    }],
  }],
});
assert(padding.right >= 10 && padding.top >= 6 && padding.left > 0 && padding.bottom > 0,
  `animated part padding ${JSON.stringify(padding)}`);

// A part transform scales its stroke as well. Padding from geometry-only bounds
// clipped the expanded stroke (operator report: expanded logo shackle cut off at
// the sides), so authored part padding must include the visible stroke reach.
const strokeDoc = parseSvg('<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40" viewBox="0 0 40 40"><rect id="bar" x="5" y="5" width="20" height="8" fill="#ffffff" stroke="#000000" stroke-width="4" stroke-linejoin="round"/></svg>');
const strokeTransforms = { bar: [10, 0, 0, 10, 0, 0] };
const strokePadding = contentPaddingForAnimations({
  doc: strokeDoc, objectId: 'probe', partTransforms: strokeTransforms,
});
// Base bounds x 5..25, y 5..13; round stroke pad 2 -> scaled 10x bounds
// -30..270, -30..150, so padding right is 230 + safety and bottom 110 + safety.
assert(strokePadding.right >= 230 && strokePadding.bottom >= 110,
  `stroke-aware part padding ${JSON.stringify(strokePadding)}`);
const strokePx = paddingPixels(strokeDoc, strokePadding);
const strokeScale = 0.5;
const strokeW = Math.max(1, Math.round((strokeDoc.width + strokePx.left + strokePx.right) * strokeScale));
const strokeH = Math.max(1, Math.round((strokeDoc.height + strokePx.top + strokePx.bottom) * strokeScale));
const strokeFlat = buildScene(strokeDoc, {
  viewMatrix: [strokeScale, 0, 0, strokeScale, strokePx.left * strokeScale, strokePx.top * strokeScale],
});
const strokeFrame = renderFrame(strokeFlat, {
  transforms: strokeTransforms, width: strokeW, height: strokeH, background: null,
});
let strokeEdgeAlpha = 0;
for (let y = 0; y < strokeH; y++) {
  for (let x = 0; x < strokeW; x++) {
    if (x > 0 && x < strokeW - 1 && y > 0 && y < strokeH - 1) continue;
    if (strokeFrame.image.data[(y * strokeW + x) * 4 + 3] > 0) strokeEdgeAlpha += 1;
  }
}
assert(strokeEdgeAlpha === 0, `expanded stroke stays inside padded texture (edge alpha=${strokeEdgeAlpha})`);

// Retained part-layer plans: static artwork is segmented around animated
// parts so only quad models move per frame at full resolution.
const heroDoc = parseSvg(await readFile('demos/slice/assets/hero.svg', 'utf8'));
const heroScene = buildScene(heroDoc, { viewMatrix: [1, 0, 0, 1, 0, 0], space: 'user' });
const heroPlan = analyzePartLayers(heroScene, ['arm', 'head', 'leg-left', 'leg-right']);
assert(heroPlan.ok, `hero layer plan builds (${heroPlan.reason || 'ok'})`);
assert(heroPlan.items.map((item) => item.type).join(',') === 'part,part,static,part,part',
  `hero layer order ${heroPlan.items.map((item) => item.type).join(',')}`);
assert(heroPlan.parts.arm.parentMatrix && heroPlan.parts.arm.bounds[0] <= 29
  && heroPlan.parts.arm.bounds[2] >= 34,
  `hero part bounds and parent frame ${JSON.stringify(heroPlan.parts.arm.parentMatrix)}`);
const nestedPlan = analyzePartLayers(heroScene, ['legs', 'leg-left']);
assert(!nestedPlan.ok && nestedPlan.reason === 'nested-parts',
  `nested animated parts fall back (${nestedPlan.reason})`);
const heroFresh = buildScene(heroDoc, { viewMatrix: [4, 0, 0, 4, 0, 0], space: 'user' });
const heroStatic = heroPlan.items.find((item) => item.type === 'static');
const heroArm = heroPlan.items.find((item) => item.key === 'arm');
assert(buildLayerScene(heroFresh, heroPlan, heroStatic)?.children?.length === 1,
  'static layer prune keeps only static content');
assert(buildLayerScene(heroFresh, heroPlan, heroArm)?.children?.length === 1,
  'part layer prune isolates the part subtree');
const layeredDoc = parseSvg('<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40" viewBox="0 0 40 40"><g style="opacity:0.5"><g id="a"><rect x="2" y="2" width="10" height="10" fill="#fff"/></g></g><g id="b"><rect x="20" y="2" width="10" height="10" fill="#fff"/></g></svg>');
const layeredScene = buildScene(layeredDoc, { viewMatrix: [1, 0, 0, 1, 0, 0], space: 'user' });
const layerPlan = analyzePartLayers(layeredScene, ['a']);
assert(!layerPlan.ok && layerPlan.reason.startsWith('part-in-layer:'),
  `animated part inside an effect layer falls back (${layerPlan.reason})`);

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

// Default blend: a transition with no explicit blend interpolates automatically
// using the machine's adjustable default.
const defaultBlendMachine = createStateMachine({
  id: 'default-blend',
  defaultState: 'idle',
  defaultBlend: 0.25,
  parameters: [{ name: 'go', type: 'trigger', default: false }],
  states: [{ name: 'idle', clip: 'idle' }, { name: 'walk', clip: 'walk' }],
  transitions: [{ from: 'idle', to: 'walk', conditions: [{ parameter: 'go', op: 'trigger' }] }],
}, { clips: [clip, walkClip] });
defaultBlendMachine.update(1 / 60, { go: true });
assert(defaultBlendMachine.state === 'walk', 'default blend machine switched state');
const defaultBlendSample = defaultBlendMachine.sample();
assert(near(defaultBlendSample.blend, 0.25) && near(defaultBlendSample.blendRemaining, 0.25),
  `default blend applied (${defaultBlendSample.blendRemaining})`);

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

  // The graph over time renders curves/keys; state buttons switch the previewed
  // clip; clicking the graph scrubs; G in the viewport edits a keyframe rather
  // than the authored object matrix.
  const stateSwitch = await page.evaluate(async (actorId) => {
    const editor = window.__scene3d;
    editor.upsertAnimation({
      id: 'ui-walk',
      name: 'Walk UI',
      duration: 1,
      loop: true,
      tracks: [{
        target: actorId,
        part: null,
        property: 'position',
        keys: [{ time: 0, value: [0, 0, 0] }, { time: 1, value: [0, 30, 0] }],
      }],
    });
    const machine = editor.stateMachines()[0];
    machine.states = machine.states.map((entry) => (
      entry.name === 'walk' ? { ...entry, clip: 'ui-walk' } : entry
    ));
    editor.upsertStateMachine(machine);
    editor.setTimelineClip('ui-idle');
    editor.setTimelineTime(0.5);
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const buttons = [...document.querySelectorAll('#timeline-state-switch .timeline-state-btn')];
    const idleButton = buttons.find((button) => button.textContent === 'idle');
    idleButton.click();
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    editor.setTimelineTime(0.5);
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const idle = editor.timelineState();
    const idlePose = editor.measure().objects.find((object) => object.id === actorId).displayMatrix;
    const walkButton = [...document.querySelectorAll('#timeline-state-switch .timeline-state-btn')]
      .find((button) => button.textContent === 'walk');
    walkButton.click();
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    editor.setTimelineTime(0.5);
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const walk = editor.timelineState();
    const walkPose = editor.measure().objects.find((object) => object.id === actorId).displayMatrix;
    const canvas = document.getElementById('timeline-canvas');
    const data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
    let colored = 0;
    for (let index = 0; index < data.length; index += 4) {
      if (data[index + 3] > 0 && (data[index] > 45 || data[index + 1] > 45 || data[index + 2] > 45)) colored += 1;
    }
    return {
      labels: buttons.map((button) => button.textContent),
      idle: { clipId: idle.clipId, previewState: idle.previewState },
      walk: { clipId: walk.clipId, previewState: walk.previewState, preview: walk.preview },
      idleY: idlePose[13],
      walkY: walkPose[13],
      canvas: [canvas.width, canvas.height],
      colored,
    };
  }, actor.id);
  assert(stateSwitch.labels.includes('idle') && stateSwitch.labels.includes('walk'),
    `state preview buttons ${stateSwitch.labels.join(',')}`);
  assert(stateSwitch.idle.previewState === 'idle' && stateSwitch.idle.clipId === 'ui-idle',
    `idle state preview switches clip (${JSON.stringify(stateSwitch.idle)})`);
  assert(stateSwitch.walk.previewState === 'walk' && stateSwitch.walk.clipId === 'ui-walk',
    `walk state preview switches clip (${JSON.stringify(stateSwitch.walk)})`);
  assert(Math.abs((stateSwitch.walkY - stateSwitch.idleY) - 9) < 1e-3,
    `state preview poses differ by walk/idle track (${stateSwitch.walkY - stateSwitch.idleY})`);
  assert(stateSwitch.canvas[0] > 200 && stateSwitch.canvas[1] > 150 && stateSwitch.colored > 100,
    `timeline graph draws curves/keys (${stateSwitch.canvas.join('x')}, ${stateSwitch.colored})`);

  const graphBox = await page.evaluate(() => {
    const rect = document.getElementById('timeline-canvas').getBoundingClientRect();
    return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
  });
  await page.mouse.click(graphBox.left + graphBox.width * 0.35, graphBox.top + 10);
  await new Promise((resolve) => setTimeout(resolve, 80));
  const scrubTime = await page.evaluate(() => window.__scene3d.timelineState().time);
  assert(scrubTime > 0.2 && scrubTime < 0.5, `clicking graph scrubs time (${scrubTime})`);
  await page.evaluate(() => window.__scene3d.setTimelineTime(0.5));

  const beforeG = await page.evaluate((actorId) => {
    const editor = window.__scene3d;
    document.activeElement?.blur?.();
    const object = editor.measure().objects.find((entry) => entry.id === actorId);
    return {
      authored: object.matrix,
      undo: editor.historyState().undo,
      view: (() => {
        const rect = document.getElementById('view').getBoundingClientRect();
        // Keep clear of the open timeline workbench at the bottom and the
        // inspector on the right so the drag targets the viewport canvas.
        return { x: rect.left + 120, y: rect.top + 180 };
      })(),
    };
  }, actor.id);
  await page.mouse.move(beforeG.view.x, beforeG.view.y);
  await page.keyboard.press('g');
  await page.mouse.move(beforeG.view.x + 60, beforeG.view.y + 12);
  const modalDuring = await page.evaluate(() => {
    const editor = window.__scene3d;
    const measured = editor.measure();
    return {
      text: document.getElementById('modal-hud')?.textContent || '',
      modal: measured.modal,
      preview: editor.timelineState().preview,
      display: measured.objects[0]?.displayMatrix || null,
    };
  });
  const modalText = modalDuring.text;
  await page.keyboard.press('Enter');
  await new Promise((resolve) => setTimeout(resolve, 100));
  const afterG = await page.evaluate((actorId) => {
    const editor = window.__scene3d;
    const clip = editor.animations().find((entry) => entry.id === 'ui-walk');
    const track = clip.tracks.find((entry) => entry.target === actorId && entry.property === 'position');
    const key = track?.keys.find((entry) => Math.abs(entry.time - 0.5) < 1e-4);
    const object = editor.measure().objects.find((entry) => entry.id === actorId);
    return {
      key,
      authored: object.matrix,
      display: object.displayMatrix,
      selection: editor.timelineState().selection,
      undo: editor.historyState().undo,
    };
  }, actor.id);
  afterG.modalDuring = modalDuring;
  assert(/Key/.test(modalText) && /Move/.test(modalText), `modal HUD marks keyframe edit (${modalText})`);
  assert(afterG.key && Array.isArray(afterG.key.value)
    && (Math.abs(afterG.key.value[0]) > 0.1 || Math.abs(afterG.key.value[1] - 15) > 0.1),
  `G created/updated the position key at the playhead (${JSON.stringify(afterG.key?.value)}) modal=${JSON.stringify(afterG.modalDuring)}`);
  assert(JSON.stringify(afterG.authored) === JSON.stringify(beforeG.authored),
    'keyframe edit does not mutate the authored matrix');
  assert(afterG.selection?.property === 'position' && Math.abs(afterG.selection.time - 0.5) < 1e-4,
    `world edit selects the position key (${JSON.stringify(afterG.selection)})`);
  assert(afterG.undo === beforeG.undo + 1, `world key edit is one undo step (${afterG.undo - beforeG.undo})`);

  const graphDragStart = await page.evaluate(async () => {
    const editor = window.__scene3d;
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const layout = editor.timelineGraphLayout();
    const row = layout?.rows?.[0];
    const point = row?.keys.find((entry) => Math.abs(entry.time - 0.5) < 1e-3);
    if (!point) return null;
    const rect = document.getElementById('timeline-canvas').getBoundingClientRect();
    const clip = editor.animations().find((entry) => entry.id === 'ui-walk');
    const track = clip.tracks.find((entry) => entry.property === 'position');
    const key = track.keys.find((entry) => Math.abs(entry.time - 0.5) < 1e-4);
    return {
      x: rect.left + point.x,
      y: rect.top + point.y,
      undo: editor.historyState().undo,
      value: key.value.slice(),
    };
  });
  assert(graphDragStart, 'timeline graph exposes the position key to drag');
  await page.mouse.move(graphDragStart.x, graphDragStart.y);
  await page.mouse.down();
  await page.mouse.move(graphDragStart.x + 42, graphDragStart.y - 12, { steps: 4 });
  await page.mouse.up();
  await new Promise((resolve) => setTimeout(resolve, 100));
  const graphDragged = await page.evaluate(() => {
    const editor = window.__scene3d;
    const clip = editor.animations().find((entry) => entry.id === 'ui-walk');
    const track = clip.tracks.find((entry) => entry.property === 'position');
    return {
      keys: track.keys,
      selection: editor.timelineState().selection,
      undo: editor.historyState().undo,
    };
  });
  const movedKey = graphDragged.keys.find((entry) => entry.time > 0.55);
  assert(!graphDragged.keys.some((entry) => Math.abs(entry.time - 0.5) < 1e-4),
    'dragging a graph key retimes it');
  assert(movedKey && JSON.stringify(movedKey.value) !== JSON.stringify(graphDragStart.value),
    `dragging a graph key vertically edits its value (${JSON.stringify(movedKey?.value)})`);
  assert(graphDragged.selection?.property === 'position',
    `dragged graph key stays selected (${JSON.stringify(graphDragged.selection)})`);
  assert(graphDragged.undo === graphDragStart.undo + 1,
    `graph key drag is one undo step (${graphDragged.undo - graphDragStart.undo})`);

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

  // --- animation path tracks + keyframe nodes for all object kinds ----------
  const pathSetup = await page.evaluate(async () => {
    const editor = window.__scene3d;
    editor.clearAnimationPreview();
    await editor.setRenderStyleMode('editor');
    editor.setRendererMode('cpu');
    for (const object of editor.measure().objects) editor.remove(object.id);
    editor.addPlane();
    const plane = editor.measure().objects[0];
    editor.select(plane.id);
    editor.upsertAnimation({
      id: 'path-plane',
      name: 'Path Plane',
      duration: 1,
      loop: true,
      tracks: [{
        target: plane.id,
        part: null,
        property: 'position',
        keys: [
          { time: 0, value: [0, 0, 0] },
          { time: 0.5, value: [45, 25, 0] },
          { time: 1, value: [0, 0, 0] },
        ],
      }],
    });
    editor.setTimelineClip('path-plane');
    const workbench = document.querySelector('.workbench');
    if (!workbench?.classList.contains('open') || workbench.dataset.panel !== 'timeline') {
      document.getElementById('workbench-timeline').click();
    }
    await new Promise((resolve) => setTimeout(resolve, 180));
    editor.pauseTimelinePreview();
    editor.setTimelineTime(0.5);
    await new Promise((resolve) => setTimeout(resolve, 120));
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const measured = editor.measure();
    return {
      planeId: plane.id,
      overlay: measured.keyframeOverlay,
      paths: measured.animationPaths,
      overlayDebug: measured.overlayDebug,
      selection: editor.timelineState().selection,
    };
  });
  const planePath = pathSetup.paths?.find((entry) => entry.kind === 'object' && entry.target === pathSetup.planeId);
  assert(Boolean(planePath), `plane/shape exposes an animation path (${JSON.stringify(pathSetup.paths)})`);
  assert((planePath?.trajectory?.points?.length || 0) > 8 && planePath.trajectory.length > 8,
    `plane path traces its motion (${planePath?.trajectory?.length})`);
  assert((planePath?.nodes?.length || 0) === 3
    && planePath.nodes.filter((node) => node.screen).length === 3
    && planePath.nodes.every((node) => node.selected === false),
    `plane path draws a node at each keyframe before selection (${JSON.stringify(planePath?.nodes)})`);
  assert(pathSetup.overlayDebug?.animationPaths === true
    && pathSetup.overlayDebug.grid && pathSetup.overlayDebug.axes
    && pathSetup.overlayDebug.pageOutlines && pathSetup.overlayDebug.selectionOutlines,
    `Editor mode shows the selected object path with grid/axes/outlines (${JSON.stringify(pathSetup.overlayDebug)})`);
  assert(pathSetup.overlay?.box === null,
    'Editor path without a selected key draws no keyframe box');

  const planeKeyPoint = await page.evaluate(() => {
    const layout = window.__scene3d.timelineGraphLayout();
    const row = layout?.rows?.find((entry) => entry);
    const point = row?.keys?.find((entry) => Math.abs(entry.time - 0.5) < 1e-3);
    if (!point) return null;
    const rect = document.getElementById('timeline-canvas').getBoundingClientRect();
    return { x: rect.left + point.x, y: rect.top + point.y };
  });
  assert(Boolean(planeKeyPoint), 'Timeline graph exposes the plane key at 0.5 s');
  if (planeKeyPoint) {
    await page.mouse.click(planeKeyPoint.x, planeKeyPoint.y);
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  }
  const planeSelected = await page.evaluate(() => {
    const editor = window.__scene3d;
    const measured = editor.measure();
    return {
      selection: editor.timelineState().selection,
      overlay: measured.keyframeOverlay,
      paths: measured.animationPaths,
    };
  });
  const planeSelectedPath = planeSelected.paths?.find((entry) => entry.kind === 'object' && entry.target === pathSetup.planeId);
  assert(planeSelected.selection?.time === 0.5
    && planeSelectedPath?.nodes?.filter((node) => node.selected).length === 1
    && Math.abs(planeSelectedPath.nodes.find((node) => node.selected).time - 0.5) < 1e-4
    && planeSelectedPath.selectedNodeTime === 0.5,
    `selecting the 0.5 s key highlights its path node (${JSON.stringify(planeSelectedPath?.nodes)})`);
  assert(planeSelected.overlay?.box && planeSelected.overlay.property === 'position',
    'Editor mode keeps the selected-key box around the plane');
  await page.screenshot({ path: join(OUT, 'editor-path.png'), timeout: 20_000 });

  // Editor mode keeps showing the selected object path with the Timeline closed.
  await page.evaluate(async () => {
    document.getElementById('workbench-close').click();
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  const editorClosed = await page.evaluate(() => {
    const measured = window.__scene3d.measure();
    return { paths: measured.animationPaths, overlayDebug: measured.overlayDebug };
  });
  assert(editorClosed.paths?.some((entry) => entry.kind === 'object' && entry.target === pathSetup.planeId),
    'Editor mode keeps the selected object animation path with Timeline closed');
  assert(editorClosed.overlayDebug?.grid === true && editorClosed.overlayDebug?.axes === true,
    'Editor mode with Timeline closed keeps grid and axes');

  // Rendered mode removes grid, axes, gizmo and outline shapes; with the
  // Timeline open it still shows the selected object's path and key nodes.
  await page.evaluate(async () => {
    const editor = window.__scene3d;
    const workbench = document.querySelector('.workbench');
    if (!workbench?.classList.contains('open') || workbench.dataset.panel !== 'timeline') {
      document.getElementById('workbench-timeline').click();
    }
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    editor.pauseTimelinePreview();
    editor.setTimelineTime(0.5);
    await editor.setRenderStyleMode('rendered');
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  const renderedOpen = await page.evaluate(() => {
    const measured = window.__scene3d.measure();
    return {
      paths: measured.animationPaths,
      overlay: measured.keyframeOverlay,
      overlayDebug: measured.overlayDebug,
    };
  });
  const renderedPath = renderedOpen.paths?.find((entry) => entry.kind === 'object' && entry.target === pathSetup.planeId);
  assert(renderedOpen.overlayDebug?.renderMode === 'rendered'
    && renderedOpen.overlayDebug.grid === false
    && renderedOpen.overlayDebug.axes === false
    && renderedOpen.overlayDebug.axisGizmo === true
    && renderedOpen.overlayDebug.pageOutlines === false
    && renderedOpen.overlayDebug.selectionOutlines === false
    && renderedOpen.overlayDebug.cameraObjects === false
    && renderedOpen.overlayDebug.collisionOverlays === false,
    `Rendered mode hides grid, scene axes and outline shapes while keeping the navigation gizmo (${JSON.stringify(renderedOpen.overlayDebug)})`);
  assert(renderedOpen.overlayDebug?.animationPaths === true
    && (renderedPath?.trajectory?.points?.length || 0) > 8
    && renderedPath?.nodes?.filter((node) => node.selected).length === 1,
    `Rendered mode with Timeline open shows the selected path and highlighted node (${JSON.stringify(renderedPath?.nodes)})`);
  assert(renderedOpen.overlay?.box === null,
    'Rendered mode path overlay omits the object outline box even with a key selected');
  await page.screenshot({ path: join(OUT, 'rendered-path.png'), timeout: 20_000 });

  await page.evaluate(async () => {
    document.getElementById('workbench-close').click();
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  const renderedClosed = await page.evaluate(() => {
    const measured = window.__scene3d.measure();
    return { paths: measured.animationPaths, overlay: measured.keyframeOverlay, overlayDebug: measured.overlayDebug };
  });
  assert(renderedClosed.paths?.length === 0 && renderedClosed.overlay === null
    && renderedClosed.overlayDebug?.animationPaths === false
    && renderedClosed.overlayDebug?.grid === false && renderedClosed.overlayDebug?.axes === false
    && renderedClosed.overlayDebug?.pageOutlines === false && renderedClosed.overlayDebug?.selectionOutlines === false,
    `Rendered mode with Timeline closed is clean (${JSON.stringify(renderedClosed.overlayDebug)})`);
  await page.screenshot({ path: join(OUT, 'rendered-clean.png'), timeout: 20_000 });

  // Camera clips get the same path + keyframe nodes, and a cube uses its local
  // 3D centre for the trajectory (no 2D document plane required).
  const cameraAndCubePaths = await page.evaluate(async () => {
    const editor = window.__scene3d;
    await editor.setRenderStyleMode('editor');
    editor.clearAnimationPreview();
    editor.addCube();
    const cube = editor.measure().objects.find((entry) => entry.kind === 'cube');
    editor.select(cube.id);
    editor.upsertAnimation({
      id: 'path-cube',
      name: 'Path Cube',
      duration: 1,
      loop: true,
      tracks: [{
        target: cube.id,
        part: null,
        property: 'position',
        keys: [
          { time: 0, value: [0, 0, 0] },
          { time: 0.5, value: [50, 30, 0] },
          { time: 1, value: [0, 0, 0] },
        ],
      }],
    });
    editor.setTimelineClip('path-cube');
    if (!document.querySelector('.workbench')?.classList.contains('open')) {
      document.getElementById('workbench-timeline').click();
    }
    await new Promise((resolve) => setTimeout(resolve, 160));
    editor.pauseTimelinePreview();
    editor.setTimelineTime(0);
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const cubePath = editor.measure().animationPaths?.find((entry) => entry.kind === 'object' && entry.target === cube.id);

    editor.select('camera');
    editor.createCameraAnimation({ name: 'Camera Path', cameraId: 'camera', duration: 1, loop: true, capturePose: false });
    editor.setCameraAnimationKey({ property: 'position', time: 0, value: [-140, 80, -360] });
    editor.setCameraAnimationKey({ property: 'position', time: 0.5, value: [60, 90, -350] });
    editor.setCameraAnimationKey({ property: 'position', time: 1, value: [-140, 80, -360] });
    editor.setCameraAnimationKey({ property: 'rotation', time: 0.5, value: [-8, 12, 0] });
    if (!document.querySelector('.workbench')?.classList.contains('open')) {
      document.getElementById('workbench-timeline').click();
    }
    await new Promise((resolve) => setTimeout(resolve, 180));
    editor.pauseTimelinePreview();
    editor.setCameraAnimationTime(0.4);
    await new Promise((resolve) => setTimeout(resolve, 120));
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const cameraMeasured = editor.measure();
    return {
      cubeId: cube.id,
      cubePath,
      cameraPaths: cameraMeasured.animationPaths,
      cameraOverlay: cameraMeasured.keyframeOverlay,
      cameraDebug: cameraMeasured.cameraDebug?.find((entry) => entry.id === 'camera'),
      cubePathCount: cameraMeasured.animationPaths?.length,
    };
  });
  assert((cameraAndCubePaths.cubePath?.trajectory?.points?.length || 0) > 8
    && cameraAndCubePaths.cubePath?.nodes?.length === 3,
    `cube animation path uses its local 3D reference (${JSON.stringify(cameraAndCubePaths.cubePath?.trajectory?.length)})`);
  const cameraPath = cameraAndCubePaths.cameraPaths?.find((entry) => entry.kind === 'camera');
  assert(Boolean(cameraPath) && (cameraPath.trajectory?.points?.length || 0) > 8
    && cameraPath.nodes.length >= 3 && cameraPath.nodes.every((node) => node.selected === false),
    `camera animation path and key nodes are drawn (${JSON.stringify(cameraPath?.nodes)})`);
  assert(cameraAndCubePaths.cameraOverlay?.kind === 'camera' && cameraAndCubePaths.cameraOverlay?.box === null,
    'camera path overlay has no object box');

  const cameraKeyPoint = await page.evaluate(() => {
    const layout = window.__scene3d.timelineGraphLayout();
    const point = layout?.rows?.flatMap((row) => row?.keys || [])
      .find((entry) => Math.abs(entry.time - 0.5) < 1e-3);
    if (!point) return null;
    const rect = document.getElementById('timeline-canvas').getBoundingClientRect();
    return { x: rect.left + point.x, y: rect.top + point.y };
  });
  if (cameraKeyPoint) {
    await page.mouse.click(cameraKeyPoint.x, cameraKeyPoint.y);
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  }
  const cameraSelected = await page.evaluate(() => {
    const editor = window.__scene3d;
    const measured = editor.measure();
    const path = measured.animationPaths?.find((entry) => entry.kind === 'camera');
    return { selection: editor.timelineState().selection, path };
  });
  assert(Boolean(cameraKeyPoint) && cameraSelected.selection?.time === 0.5
    && cameraSelected.path?.nodes?.filter((node) => node.selected).length === 1
    && cameraSelected.path.selectedNodeTime === 0.5,
    `selecting a camera keyframe highlights its camera path node (${JSON.stringify(cameraSelected.path?.nodes)})`);

  // Clean up the overlay test targets and return to Editor mode for the part
  // preview check below.
  await page.evaluate(async () => {
    const editor = window.__scene3d;
    document.getElementById('workbench-close').click();
    const clips = editor.cameraAnimations();
    for (const clip of clips) editor.deleteCameraAnimation(clip.id);
    for (const object of editor.measure().objects) editor.remove(object.id);
    editor.clearAnimationPreview();
    await editor.setRenderStyleMode('editor');
    editor.select('camera');
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });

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
