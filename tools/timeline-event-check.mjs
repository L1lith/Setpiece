#!/usr/bin/env node
// Phase 4 timeline events: normalization, crossing/loop/interval firing,
// deterministic runtime actions, event-lane stacking with instant handoffs,
// drag snap, side-panel editing/undo and serialization.

import puppeteer from 'puppeteer';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  createSceneDocument,
  migrateSceneDocument,
  normalizeTimelineEvent,
} from '../engine/src/scene-schema.js';
import {
  createTimelineEventTrackers,
  fireClipEvents,
  updateTimelineEventTracker,
} from '../engine/src/timeline-events.js';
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

// --- schema -----------------------------------------------------------------
const normalized = normalizeTimelineEvent({
  name: 'Open door',
  time: 0.4,
  duration: 0.25,
  action: { type: 'emit', event: 'door' },
  endAction: { type: 'emit', event: 'door-closed' },
}, 0, 1);
assert(normalized.id === 'event1' && normalized.time === 0.4 && normalized.duration === 0.25
  && normalized.action.type === 'emit' && normalized.action.event === 'door'
  && normalized.endAction.event === 'door-closed',
'timeline event normalizes point/interval fields and endAction');
assert(normalizeTimelineEvent({ time: -5, duration: 99, action: { type: 'stopCameraShot' } }, 2, 1)
  .duration === 1, 'event times/durations clamp to the clip duration');
const doc = createSceneDocument({
  name: 'Timeline Event Probe',
  objects: [{ id: 'prop', kind: 'shape', matrix: M4.identity(), plane: { size: [20, 20], fill: '#fff' } }],
  animations: [{
    id: 'clip', name: 'Clip', duration: 1, loop: true,
    tracks: [],
    events: [
      { id: 'a', name: 'A', time: 0.2, duration: 0.3, action: { type: 'emit', event: 'a' }, endAction: { type: 'emit', event: 'a-end' } },
      { id: 'b', name: 'B', time: 0.5, duration: 0.3, action: { type: 'emit', event: 'b' } },
      { id: 'c', name: 'C', time: 0.7, duration: 0, action: { type: 'playCameraShot', shotId: 'shot1' } },
    ],
  }],
  cameraAnimations: [{
    id: 'fly', name: 'Fly', cameraId: 'camera', duration: 0.5, loop: false,
    tracks: [],
    events: [{ id: 'f', time: 0.25, duration: 0, action: { type: 'emit', event: 'fly' } }],
  }],
});
const roundTrip = migrateSceneDocument(JSON.parse(JSON.stringify(doc)));
assert(roundTrip.animations[0].events.length === 3
  && roundTrip.animations[0].events[0].endAction.event === 'a-end'
  && roundTrip.cameraAnimations[0].events[0].time === 0.25,
'clip and camera events round-trip through scene JSON');
assert(SETPIECE_VENDOR_FILES.includes('engine/src/timeline-events.js'),
  'Lili export vendors the timeline event module');

// --- pure crossing semantics ------------------------------------------------
const events = roundTrip.animations[0].events;
const fired = fireClipEvents(events, 0.1, 0.25, { loop: true, duration: 1 });
assert(fired.length === 1 && fired[0].event.id === 'a' && fired[0].edge === 'start'
  && fired[0].action.event === 'a',
'point/interval start event fires once when crossed');
assert(fireClipEvents(events, 0.25, 0.49, { loop: true, duration: 1 }).length === 0,
'events do not re-fire before the next crossing');
const endFired = fireClipEvents(events, 0.45, 0.55, { loop: true, duration: 1 });
assert(endFired.map((entry) => `${entry.event.id}:${entry.edge}:${entry.action.event}`).join(',')
  === 'a:end:a-end,b:start:b',
'interval endAction fires before same-time next event start in order');
const wrapFired = fireClipEvents(events, 0.85, 0.1, { loop: true, duration: 1 });
assert(wrapFired.length === 0, 'loop wrap with no events in the crossed arc fires nothing');
const wrapHit = fireClipEvents(events, 0.65, 0.15, { loop: true, duration: 1 });
assert(wrapHit.map((entry) => entry.event.id).join(',') === 'c',
  'events before duration fire on the loop wrap segment, not events after the new time');
const loopZero = fireClipEvents([
  { id: 'zero', time: 0, duration: 0, action: { type: 'emit', event: 'zero' } },
  { id: 'late', time: 0.9, duration: 0, action: { type: 'emit', event: 'late' } },
], 0.8, 0.05, { loop: true, duration: 1 });
assert(loopZero.map((entry) => entry.event.id).join(',') === 'late,zero',
  'loop wrap fires end-of-clip then t=0 events in deterministic order');
const trackers = createTimelineEventTrackers();
let total = 0;
for (let i = 1; i <= 75; i++) total += updateTimelineEventTracker(trackers, 'k', events, i / 60, { loop: true, duration: 1 }).length;
assert(total === 4, `fixed-step tracker fires each event exactly once per loop visit (${total})`);

// --- runtime state machine + camera events ----------------------------------
const runtimeDoc = createSceneDocument({
  name: 'Timeline Event Runtime',
  cameras: [
    { id: 'camera', name: 'Camera', matrix: M4.invert(M4.lookAt([0, 90, 210], [0, 20, 0], [0, 1, 0])), resolution: [640, 360] },
    { id: 'reveal', name: 'Reveal', matrix: M4.invert(M4.lookAt([120, 100, 140], [0, 20, 0], [0, 1, 0])), resolution: [640, 360] },
  ],
  objects: [
    { id: 'actor', kind: 'shape', matrix: M4.translate(0, 22, 0), plane: { size: [24, 44], fill: '#ff9f43' }, level: 'main' },
  ],
  animations: [{
    id: 'idle', name: 'Idle', duration: 1, loop: true,
    tracks: [{ target: 'actor', property: 'position', keys: [{ time: 0, value: [0, 0, 0] }, { time: 1, value: [0, 2, 0] }] }],
    events: [
      { id: 'start', name: 'Start', time: 0, duration: 0, action: { type: 'emit', event: 'clip-start' } },
      { id: 'mid', name: 'Mid', time: 0.25, duration: 0.1, action: { type: 'setAnimationParameter', objectId: 'actor', parameter: 'boost', value: 10 }, endAction: { type: 'emit', event: 'mid-end' } },
      { id: 'shot', name: 'Shot', time: 0.3, duration: 0, action: { type: 'playCameraShot', shotId: 'reveal-shot' } },
    ],
  }],
  cameraAnimations: [{
    id: 'camfly', name: 'Cam Fly', cameraId: 'reveal', duration: 0.5, loop: true,
    tracks: [], events: [{ id: 'camev', time: 0.2, duration: 0, action: { type: 'emit', event: 'camera-tick' } }],
  }],
  cameraShots: [{
    id: 'reveal-shot', name: 'Reveal', cameraId: 'reveal', animationId: null,
    enter: { duration: 0.1, easing: 'linear' }, exit: { duration: 0.1, easing: 'linear' },
  }],
  stateMachines: [{
    id: 'm', name: 'M', objectId: 'actor', defaultState: 'idle', defaultBlend: 0,
    parameters: [{ name: 'speed', type: 'number', default: 0 }, { name: 'boost', type: 'number', default: 0 }],
    states: [{ name: 'idle', clip: 'idle' }],
    transitions: [],
  }],
  play: {
    playerObjectId: 'actor', fixedStep: 1 / 60, levels: ['main'],
    actors: [{ id: 'a', objectId: 'actor', controller: 'character', width: 24, height: 44, depth: 24, speed: 140, level: 'main' }],
  },
});
const runEvents = () => {
  const game = createGame({ scene: runtimeDoc, input: { keys: new Set() } });
  for (let i = 0; i < 90; i++) game.stepFixed();
  return game;
};
const eventGame = runEvents();
const timelineLog = eventGame.events.filter((event) => event.type === 'timelineEvent')
  .map((event) => `${event.eventId}:${event.edge}:${Number(event.time.toFixed(2))}`);
assert(timelineLog.some((entry) => entry.startsWith('start:start'))
  && timelineLog.some((entry) => entry.startsWith('mid:start'))
  && timelineLog.some((entry) => entry.startsWith('mid:end'))
  && timelineLog.some((entry) => entry.startsWith('shot:start')),
  `runtime fires clip start/end/shot events in fixed steps (${timelineLog.join(' ')})`);
assert(eventGame.events.some((event) => event.type === 'trigger-event' && event.event === 'clip-start')
  && eventGame.events.some((event) => event.type === 'trigger-event' && event.event === 'mid-end'),
'event actions dispatch through the trigger action executor');
assert(eventGame.events.some((event) => event.type === 'cameraShotStart' && event.shotId === 'reveal-shot')
  && eventGame.machineInstances.get('actor').parameters.boost === 10,
'timeline event actions can trigger camera shots and set animation parameters');
assert(eventGame.snapshot().timelineEvents.length >= 4,
'runtime snapshot records fired timeline events for determinism');
const eventGameB = runEvents();
assert(JSON.stringify(eventGame.snapshot()) === JSON.stringify(eventGameB.snapshot()),
'two equal event-driven runs are bit-identical');

// Camera clip events: start a loop, verify crossing once per loop and restart.
const camGame = createGame({ scene: runtimeDoc, input: { keys: new Set() } });
assert(camGame.playCameraAnimation('camfly', { loop: true, speed: 1 }) === true,
  'camera animation with events starts');
for (let i = 0; i < 80; i++) camGame.stepFixed();
const cameraTicks = camGame.events.filter((event) => event.type === 'trigger-event' && event.event === 'camera-tick').length;
assert(cameraTicks >= 2, `looping camera clip fires its event once per loop (${cameraTicks})`);
const beforeRestart = cameraTicks;
camGame.stopCameraAnimation();
camGame.stepFixed();
camGame.playCameraAnimation('camfly', { loop: true, speed: 1 });
for (let i = 0; i < 30; i++) camGame.stepFixed();
assert(camGame.events.filter((event) => event.type === 'trigger-event' && event.event === 'camera-tick').length > beforeRestart,
  'restarting a camera clip creates a fresh event playback session');

// --- browser timeline event lane + authoring --------------------------------
const OUT = 'out/timeline-event-check';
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

  const setup = await page.evaluate(async () => {
    const editor = window.__scene3d;
    editor.setRendererMode('cpu');
    await editor.setRenderStyleMode('editor');
    const doc = {
      format: 'setpiece.scene', version: 2, name: 'Event Lane',
      camera: { matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 60, 220, 1], resolution: [640, 360] },
      objects: [{
        id: 'prop', name: 'Prop', kind: 'shape', matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
        plane: { size: [30, 30], fill: '#ff9f43' }, size: [30, 30],
      }],
      animations: [{
        id: 'clip', name: 'Event Clip', duration: 1, loop: true,
        tracks: [{
          target: 'prop', property: 'position',
          keys: [{ time: 0, value: [0, 0, 0] }, { time: 1, value: [100, 0, 0] }],
        }],
        events: [
          { id: 'a', name: 'Reveal', time: 0.2, duration: 0.3, action: { type: 'emit', event: 'reveal' } },
          { id: 'b', name: 'Instant next', time: 0.5, duration: 0.3, action: { type: 'emit', event: 'next' } },
          { id: 'd', name: 'Drag me', time: 0.92, duration: 0, action: { type: 'emit', event: 'drag' } },
        ],
      }],
    };
    await editor.applySceneJSON(doc);
    editor.select('prop');
    document.getElementById('workbench-timeline').click();
    await new Promise((resolve) => setTimeout(resolve, 180));
    const layout = editor.timelineGraphLayout();
    return { layout, events: editor.timelineEvents() };
  });
  assert(setup.layout.eventLane.height >= 32 && setup.layout.eventBlocks.length === 3,
    `timeline renders event blocks in a dedicated lane (${setup.layout.eventBlocks.length})`);
  const blockA = setup.layout.eventBlocks.find((block) => block.id === 'a');
  const blockB = setup.layout.eventBlocks.find((block) => block.id === 'b');
  assert(blockA && blockB && blockA.row !== blockB.row
    && Math.abs(blockA.y - blockB.y) >= 12
    && Math.abs((blockA.time + blockA.duration) - blockB.time) < 1e-4,
  `sequential touching events stack above each other (rows ${blockA?.row}/${blockB?.row}, y ${blockA?.y}/${blockB?.y})`);
  assert(setup.layout.instantEventPairs.length === 1
    && setup.layout.instantEventPairs[0].fromId === 'a'
    && setup.layout.instantEventPairs[0].toId === 'b',
  'an instant connector marks the zero-gap handoff between stacked events');
  metrics.instantPair = setup.layout.instantEventPairs[0];
  metrics.eventRows = setup.layout.eventBlocks.map((block) => ({ id: block.id, row: block.row, y: block.y }));

  // Click an event block to select it and edit through the side panel.
  const clickPoint = await page.evaluate(() => {
    const layout = window.__scene3d.timelineGraphLayout();
    const block = layout.eventBlocks.find((entry) => entry.id === 'a');
    const rect = document.getElementById('timeline-canvas').getBoundingClientRect();
    return { x: rect.left + block.x + block.width / 2, y: rect.top + block.y + block.height / 2 };
  });
  await page.mouse.click(clickPoint.x, clickPoint.y);
  await new Promise((resolve) => setTimeout(resolve, 100));
  const selected = await page.evaluate(() => ({
    eventId: window.__scene3d.timelineState().eventId,
    type: document.getElementById('timeline-event-action-type').value,
    target: document.getElementById('timeline-event-action-target').value,
    name: document.getElementById('timeline-event-name').value,
  }));
  assert(selected.eventId === 'a' && selected.type === 'emit' && selected.target === 'reveal'
    && selected.name === 'Reveal',
  'clicking an event block selects it and fills the event controls');

  const edit = await page.evaluate(async () => {
    const editor = window.__scene3d;
    const type = document.getElementById('timeline-event-action-type');
    type.value = 'playCameraShot';
    type.dispatchEvent(new Event('change', { bubbles: true }));
    const target = document.getElementById('timeline-event-action-target');
    target.value = 'shot42';
    target.dispatchEvent(new Event('change', { bubbles: true }));
    const duration = document.getElementById('timeline-event-duration');
    duration.value = '0.2';
    duration.dispatchEvent(new Event('change', { bubbles: true }));
    const afterEdit = editor.timelineEvents();
    const doc = await editor.sceneJSON();
    const undoBefore = editor.historyState().undo;
    editor.undo();
    const afterUndo = editor.timelineEvents();
    // Restore edited event for the remaining checks.
    editor.updateTimelineEvent('a', {
      name: 'Reveal', time: 0.2, duration: 0.3,
      action: { type: 'emit', event: 'reveal' },
    });
    return { afterEdit, docEvents: doc.animations[0].events, undoBefore, afterUndo };
  });
  const editedA = edit.afterEdit.find((event) => event.id === 'a');
  assert(editedA?.action.type === 'playCameraShot' && editedA.action.shotId === 'shot42'
    && near(editedA.duration, 0.2, 1e-6),
  'side-panel edits update event duration and action payload');
  assert(edit.docEvents.find((event) => event.id === 'a')?.action.type === 'playCameraShot'
    && edit.docEvents.find((event) => event.id === 'a')?.action.shotId === 'shot42',
  'timeline events serialize into scene.json');
  assert(edit.undoBefore >= 1
    && near(edit.afterUndo.find((event) => event.id === 'a')?.duration, 0.3, 1e-6)
    && edit.afterUndo.find((event) => event.id === 'a')?.action.type === 'playCameraShot',
  'timeline event edits are undoable in one step');

  // Drag event D near B's end so it snaps to an exact instant handoff.
  const dragBefore = await page.evaluate(() => window.__scene3d.timelineGraphLayout());
  const dragLayout = await page.evaluate(() => {
    const layout = window.__scene3d.timelineGraphLayout();
    const block = layout.eventBlocks.find((entry) => entry.id === 'd');
    const rect = document.getElementById('timeline-canvas').getBoundingClientRect();
    const duration = layout.duration;
    const targetX = layout.plotLeft + (0.8 / duration) * layout.plotWidth;
    return {
      from: { x: rect.left + block.x + block.width / 2, y: rect.top + block.y + block.height / 2 },
      to: { x: rect.left + targetX + 4, y: rect.top + block.y + block.height / 2 },
    };
  });
  await page.mouse.move(dragLayout.from.x, dragLayout.from.y);
  await page.mouse.down();
  for (let i = 1; i <= 8; i++) {
    await page.mouse.move(
      dragLayout.from.x + (dragLayout.to.x - dragLayout.from.x) * (i / 8),
      dragLayout.from.y + (dragLayout.to.y - dragLayout.from.y) * (i / 8),
    );
    await new Promise((resolve) => setTimeout(resolve, 16));
  }
  await page.mouse.up();
  await new Promise((resolve) => setTimeout(resolve, 120));
  const dragged = await page.evaluate(() => ({
    events: window.__scene3d.timelineEvents(),
    layout: window.__scene3d.timelineGraphLayout(),
  }));
  const draggedD = dragged.events.find((event) => event.id === 'd');
  assert(near(draggedD?.time, 0.8, 1e-4),
    `dragging an event near the previous end snaps to an exact instant handoff (${draggedD?.time})`);
  assert(dragged.layout.instantEventPairs.some((pair) => pair.fromId === 'b' && pair.toId === 'd'),
    'snapped sequential events join the instant connector list and stack');

  // Add/delete API + button.
  const added = await page.evaluate(async () => {
    const editor = window.__scene3d;
    editor.selectTimelineEvent(null);
    document.getElementById('timeline-event-add').click();
    const events = editor.timelineEvents();
    const created = events[events.length - 1];
    const deleteDisabledBefore = document.getElementById('timeline-event-delete').disabled;
    document.getElementById('timeline-event-delete').click();
    const afterDelete = editor.timelineEvents();
    editor.undo();
    return { created, deleteDisabledBefore, afterDeleteCount: afterDelete.length };
  });
  assert(added.created && added.created.id && added.deleteDisabledBefore === false
    && added.afterDeleteCount === 3,
  'Add event and Delete event buttons author and remove timeline events');
  await page.screenshot({ path: join(OUT, 'timeline-events.png'), timeout: 20_000 });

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
  console.error('timeline-event-check failed:');
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}
console.log(JSON.stringify({ ok: true, checks: checks.length, metrics }, null, 2));
