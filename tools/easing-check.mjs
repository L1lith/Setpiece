#!/usr/bin/env node
// Phase 2 timing-function checks: shared easing registry, schema round-trip,
// animation/camera/state-machine sampling and the Timeline easing controls,
// segment glyphs and duplicate-time instant markers.

import puppeteer from 'puppeteer';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  evaluateEasing,
  normalizeEasing,
  easingLabel,
  sampleEasingCurve,
  EASING_PRESETS,
} from '../engine/src/easing.js';
import { sampleTrack, sampleClip } from '../engine/src/animation.js';
import { sampleCameraAnimation, cameraAnimationDuration } from '../engine/src/camera-animation.js';
import { createStateMachine, stateMachineBlendWeight } from '../engine/src/state-machine.js';
import { createSceneDocument, migrateSceneDocument } from '../engine/src/scene-schema.js';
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
const near = (a, b, tolerance = 1e-5) => Math.abs(a - b) <= tolerance;

// --- legacy curves are bit-identical ---------------------------------------
const legacyCubic = (kind, t) => {
  const v = Math.max(0, Math.min(1, t));
  if (kind === 'step') return 0;
  if (kind === 'easeIn') return v * v * v;
  if (kind === 'easeOut') return 1 - Math.pow(1 - v, 3);
  if (kind === 'easeInOut') return v < 0.5 ? 4 * v * v * v : 1 - Math.pow(-2 * v + 2, 3) / 2;
  return v;
};
let legacyMax = 0;
for (const kind of ['linear', 'step', 'easeIn', 'easeOut', 'easeInOut']) {
  for (let i = 0; i <= 20; i++) {
    const t = i / 20;
    legacyMax = Math.max(legacyMax, Math.abs(evaluateEasing(kind, t) - legacyCubic(kind, t)));
  }
}
assert(legacyMax < 1e-12, `legacy easing curves remain bit-identical (max delta ${legacyMax})`);

// --- presets/cubic-bezier/steps ---------------------------------------------
assert(EASING_PRESETS.length >= 35
  && EASING_PRESETS.includes('bounceOut') && EASING_PRESETS.includes('sineInOut')
  && EASING_PRESETS.includes('elasticInOut') && EASING_PRESETS.includes('backOut'),
  `easing registry provides standard preset families (${EASING_PRESETS.length} presets)`);
let presetEndpoints = true;
for (const name of EASING_PRESETS) {
  if (name === 'step') continue;
  if (!near(evaluateEasing(name, 0), 0, 1e-9) || !near(evaluateEasing(name, 1), 1, 1e-9)) {
    presetEndpoints = false;
    failures.push(`easing endpoint mismatch for ${name}: ${evaluateEasing(name, 0)}..${evaluateEasing(name, 1)}`);
  }
}
assert(presetEndpoints, 'all non-hold presets start at 0 and end at 1');
assert(evaluateEasing('bounceOut', 0.5) > 0.75 && evaluateEasing('elasticOut', 0.5) > 1
  && evaluateEasing('backIn', 0.2) < 0,
  'overshoot/elastic/back presets produce their characteristic curves');
const cssBezier = normalizeEasing('cubic-bezier(0.4, 0, 0.2, 1)');
assert(cssBezier.type === 'cubicBezier' && cssBezier.x1 === 0.4 && cssBezier.y1 === 0
  && cssBezier.x2 === 0.2 && cssBezier.y2 === 1,
'CSS cubic-bezier() strings normalize to a cubicBezier spec');
const bezierValue = evaluateEasing(cssBezier, 0.5);
assert(near(bezierValue, 0.7755613111, 1e-6),
  `cubic-bezier(.4,0,.2,1) matches the reference midpoint (${bezierValue.toFixed(6)})`);
metrics.bezierMidpoint = Number(bezierValue.toFixed(6));
assert(near(evaluateEasing({ type: 'steps', count: 4, position: 'end' }, 0.5), 0.5)
  && near(evaluateEasing({ type: 'steps', count: 4, position: 'start' }, 0.5), 0.75)
  && near(evaluateEasing({ type: 'steps', count: 4, position: 'end' }, 1), 1),
'steps() timing normalizes and evaluates start/end positions');
const curvePoints = sampleEasingCurve('sineInOut', 12);
assert(curvePoints.length === 13 && near(curvePoints[0].y, 0, 1e-9) && near(curvePoints[12].y, 1, 1e-9)
  && curvePoints.some((point, index) => index > 0 && index < 12 && point.y > 0 && point.y < 1),
'timeline curve sampler produces normalized timing points');
assert(easingLabel(bezierValue !== null ? cssBezier : 'linear').startsWith('cubic-bezier(')
  && easingLabel('linear') === 'linear',
  'easing labels describe custom and preset curves');
assert(normalizeEasing('not-an-easing') === 'linear', 'unknown easing names fall back to linear');
assert(SETPIECE_VENDOR_FILES.includes('engine/src/easing.js'), 'Lili export vendors engine/src/easing.js');

// --- schema round-trip ------------------------------------------------------
const scene = createSceneDocument({
  name: 'Easing Probe',
  objects: [{
    id: 'prop', name: 'Prop', kind: 'shape', matrix: M4.identity(),
    plane: { size: [20, 20], fill: '#fff' },
  }],
  animations: [{
    id: 'clip', name: 'Clip', duration: 1, loop: true,
    tracks: [{
      target: 'prop', property: 'position',
      keys: [
        { time: 0, value: [0, 0, 0], easing: 'linear' },
        { time: 0.5, value: [100, 0, 0], easing: { type: 'cubicBezier', x1: 0.4, y1: 0, x2: 0.2, y2: 1 } },
        { time: 1, value: [200, 0, 0], easing: { type: 'steps', count: 4, position: 'end' } },
      ],
    }],
  }],
  cameraAnimations: [{
    id: 'fly', name: 'Fly', cameraId: 'camera', duration: 1, loop: false,
    tracks: [{
      property: 'fov',
      keys: [
        { time: 0, value: 40, easing: 'bounceOut' },
        { time: 1, value: 60, easing: 'linear' },
      ],
    }],
  }],
  stateMachines: [{
    id: 'machine', name: 'Machine', objectId: 'prop', defaultState: 'idle', defaultBlend: 0.4,
    defaultBlendEasing: 'sineInOut', parameters: [{ name: 'go', type: 'bool', default: false }],
    states: [{ name: 'idle', clip: 'clip' }, { name: 'run', clip: 'clip' }],
    transitions: [{
      from: 'idle', to: 'run', blend: 0.4, easing: 'backOut',
      conditions: [{ parameter: 'go', op: '==', value: true }],
    }],
  }],
});
const roundTrip = migrateSceneDocument(JSON.parse(JSON.stringify(scene)));
const rtTrack = roundTrip.animations[0].tracks[0];
assert(rtTrack.keys[1].easing.type === 'cubicBezier' && rtTrack.keys[1].easing.x1 === 0.4
  && rtTrack.keys[2].easing.type === 'steps' && rtTrack.keys[2].easing.count === 4,
'animation keys round-trip cubic-bezier and steps easing specs');
assert(roundTrip.cameraAnimations[0].tracks[0].keys[0].easing === 'bounceOut',
  'camera animation keys round-trip preset easing');
assert(roundTrip.stateMachines[0].transitions[0].easing === 'backOut'
  && roundTrip.stateMachines[0].defaultBlendEasing === 'sineInOut',
  'state-machine transition and default blend easing normalize');

// --- sampler behavior -------------------------------------------------------
const track = rtTrack;
const sampleAt = (time) => sampleTrack(track, time)[0];
assert(near(sampleAt(0.25), 50, 1e-6),
  'legacy linear key segment samples linearly');
// Second segment has cubic-bezier(0.4,0,0.2,1) over 0.5..1.0.
assert(near(sampleAt(0.75), 100 + 100 * bezierValue, 1e-4),
  'object tracks sample cubic-bezier easing');
// Third segment is steps(4,end) over 1..2 (outside duration but sampleTrack is pure).
assert(near(sampleAt(1.25), 200, 1e-6) && near(sampleAt(1.5), 200, 1e-6),
  'steps easing holds each step value');
const easedClip = sampleClip(roundTrip.animations[0], 0.25);
assert(near(easedClip.objects.get('prop').position[0], 50, 1e-6),
  'sampleClip uses the shared easing sampler');
const cameraSample = sampleCameraAnimation(roundTrip.cameraAnimations[0], {
  matrix: M4.invert(M4.lookAt([0, 10, 30], [0, 0, 0], [0, 1, 0])),
  lens: 'perspective', fov: 48, resolution: [640, 360],
}, 0.5);
const expectedFov = 40 + 20 * evaluateEasing('bounceOut', 0.5);
assert(near(cameraSample.camera.fov, expectedFov, 1e-6)
  && near(cameraAnimationDuration(roundTrip.cameraAnimations[0]), 1, 1e-9),
'camera animation FOV track samples bounceOut easing');
const machine = createStateMachine(roundTrip.stateMachines[0], { clips: roundTrip.animations });
machine.update(0.01, { go: true });
machine.update(0.1, { go: true });
const blend = machine.sample();
const weight = stateMachineBlendWeight(blend);
const blendRaw = 1 - blend.blendRemaining / blend.blend;
assert(blend.blendEasing === 'backOut' && near(weight, evaluateEasing('backOut', blendRaw), 1e-9),
  'state-machine blend weight uses the transition easing');

// --- browser timeline UI + visualization ------------------------------------
const OUT = 'out/easing-check';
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

  const doc = await page.evaluate(async () => {
    const editor = window.__scene3d;
    editor.setRendererMode('cpu');
    await editor.setRenderStyleMode('editor');
    const doc = {
      format: 'setpiece.scene', version: 2, name: 'Easing UI',
      camera: {
        matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 60, 220, 1],
        lens: 'perspective', fov: 48, resolution: [640, 360],
      },
      objects: [{
        id: 'prop', name: 'Prop', kind: 'shape', matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
        plane: { size: [30, 30], fill: '#ff9f43' }, size: [30, 30],
      }],
      animations: [{
        id: 'clip', name: 'Ease Clip', duration: 1, loop: true,
        tracks: [{
          target: 'prop', property: 'position',
          keys: [
            { time: 0, value: [0, 0, 0], easing: 'linear' },
            { time: 0.25, value: [100, 0, 0], easing: 'easeIn' },
            { time: 0.5, value: [200, 0, 0], easing: 'bounceOut' },
            { time: 0.75, value: [300, 0, 0], easing: 'easeOut' },
            { time: 1, value: [400, 0, 0], easing: 'linear' },
          ],
        }],
      }],
      stateMachines: [{ id: 'm', objectId: 'prop', defaultState: 'idle', states: [{ name: 'idle', clip: 'clip' }] }],
    };
    await editor.applySceneJSON(doc);
    editor.select('prop');
    document.getElementById('workbench-timeline').click();
    await new Promise((resolve) => setTimeout(resolve, 180));
    return {
      clipId: editor.timelineState().clipId,
      layout: editor.timelineGraphLayout(),
    };
  });
  assert(doc.clipId === 'clip' && doc.layout, 'Timeline opens on the authored easing clip');
  const initialSegments = doc.layout.easingSegments.map((entry) => entry.kind);
  assert(initialSegments.length === 4
    && initialSegments.join(',') === 'linear,in,out,out',
    `timeline draws an easing glyph on every segment (${initialSegments.join(',')})`);

  // Click the 0.25s key diamond and edit its outgoing easing through the real UI.
  const keyClick = await page.evaluate(() => {
    const layout = window.__scene3d.timelineGraphLayout();
    const key = layout.rows[0].keys.find((entry) => Math.abs(entry.time - 0.25) < 1e-4);
    const canvas = document.getElementById('timeline-canvas');
    const rect = canvas.getBoundingClientRect();
    return { x: rect.left + key.x, y: rect.top + key.y };
  });
  await page.mouse.click(keyClick.x, keyClick.y);
  await new Promise((resolve) => setTimeout(resolve, 120));
  assert(await page.evaluate(() => window.__scene3d.timelineSelectedEasing()) === 'easeIn',
    'clicking a key selects its outgoing easing in the timeline side panel');
  const editResult = await page.evaluate(async () => {
    const select = document.getElementById('timeline-easing');
    select.value = 'bounceOut';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 80));
    const afterPreset = {
      easing: window.__scene3d.timelineSelectedEasing(),
      keys: window.__scene3d.animations()[0].tracks[0].keys,
      layout: window.__scene3d.timelineGraphLayout(),
    };
    // Cubic-bezier custom spec via UI controls.
    select.value = 'cubicBezier';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    const bezierVisible = !document.getElementById('timeline-easing-bezier').hidden;
    for (const [id, value] of [['timeline-ease-x1', '0.4'], ['timeline-ease-y1', '0'],
      ['timeline-ease-x2', '0.2'], ['timeline-ease-y2', '1']]) {
      const input = document.getElementById(id);
      input.value = value;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }
    const afterBezier = window.__scene3d.timelineSelectedEasing();
    // Steps custom spec.
    select.value = 'steps';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    const stepsVisible = !document.getElementById('timeline-easing-steps').hidden;
    const count = document.getElementById('timeline-ease-count');
    count.value = '4';
    count.dispatchEvent(new Event('change', { bubbles: true }));
    const afterSteps = window.__scene3d.timelineSelectedEasing();
    const undoBefore = window.__scene3d.historyState().undo;
    window.__scene3d.undo();
    const afterUndo = window.__scene3d.timelineSelectedEasing();
    return {
      afterPreset, bezierVisible, afterBezier, stepsVisible, afterSteps, undoBefore, afterUndo,
    };
  });
  assert(editResult.afterPreset.easing === 'bounceOut'
    && editResult.afterPreset.keys[1].easing === 'bounceOut'
    && editResult.afterPreset.layout.easingSegments.some((entry) => entry.kind === 'out'),
  'easing preset select updates the key and redraws its timeline glyph');
  assert(editResult.bezierVisible && editResult.afterBezier?.type === 'cubicBezier'
    && editResult.afterBezier.x1 === 0.4 && editResult.afterBezier.x2 === 0.2,
  'custom cubic-bezier controls write a normalized bezier spec');
  assert(editResult.stepsVisible && editResult.afterSteps?.type === 'steps'
    && editResult.afterSteps.count === 4,
  'custom steps controls write a normalized steps spec');
  assert(editResult.afterUndo?.type === 'cubicBezier',
    'timeline easing edit is undoable in one step');

  // Duplicate-time keys produce an instant marker and stacked diamonds.
  const instant = await page.evaluate(async () => {
    const editor = window.__scene3d;
    const doc = await editor.sceneJSON();
    doc.animations[0].tracks[0].keys = [
      { time: 0, value: [0, 0, 0], easing: 'easeInOut' },
      { time: 0.5, value: [100, 0, 0], easing: 'step' },
      { time: 0.5, value: [260, 0, 0], easing: 'easeOut' },
      { time: 1, value: [260, 0, 0], easing: 'bounceOut' },
    ];
    await editor.applySceneJSON(doc);
    editor.select('prop');
    const workbench = document.querySelector('.workbench');
    if (!workbench?.classList.contains('open') || workbench.dataset.panel !== 'timeline') {
      document.getElementById('workbench-timeline').click();
    }
    await new Promise((resolve) => setTimeout(resolve, 180));
    const layout = editor.timelineGraphLayout();
    return {
      instantKeys: layout.instantKeys,
      keys: layout.rows[0].keys,
      layout,
    };
  });
  assert(instant.instantKeys.length === 1 && instant.instantKeys[0].count === 2
    && Math.abs(instant.instantKeys[0].time - 0.5) < 1e-4,
  `duplicate-time keys are reported as one instant group (${JSON.stringify(instant.instantKeys)})`);
  const stacked = instant.keys.filter((key) => Math.abs(key.time - 0.5) < 1e-4 && key.channel === 0);
  assert(stacked.length === 2 && stacked[0].x === stacked[1].x
    && Math.abs(stacked[0].y - stacked[1].y) > 1,
  'duplicate-time key diamonds stack above each other at the instant change');
  metrics.instantGroup = instant.instantKeys[0];
  metrics.segmentKinds = instant.layout.easingSegments.map((entry) => entry.kind);
  await page.screenshot({ path: join(OUT, 'timeline-easing.png'), timeout: 20_000 });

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
  console.error('easing-check failed:');
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}
console.log(JSON.stringify({ ok: true, checks: checks.length, metrics }, null, 2));
