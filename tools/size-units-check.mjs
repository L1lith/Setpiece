#!/usr/bin/env node
// Object size units checks: the inspector Size row defaults to absolute world
// units, can switch to relative scale factors, and converts both ways for
// cubes/Voxels, planar SVG/shape objects, extrusions, SVG parts, timeline
// scale keys and pinned inspector cards.

import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { decompose } from '../engine/src/mat4.js';
import { startWorkspaceServer, launchWebGLBrowser } from './gpu-harness.mjs';

const OUT = 'out/size-units-check';
rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });

const failures = [];
const errors = [];
let checks = 0;
const check = (condition, message) => {
  checks += 1;
  if (!condition) failures.push(message);
  else console.log(`  ok   ${message}`);
};
const near = (a, b, epsilon = 1e-3) => Math.abs(Number(a) - Number(b)) <= epsilon;
const nearVec = (a, b, epsilon = 1e-3) => Array.isArray(a) && Array.isArray(b)
  && a.length === b.length && a.every((value, index) => near(value, b[index], epsilon));
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const server = await startWorkspaceServer();
const browser = await launchWebGLBrowser();
const setInput = async (page, selector, value) => {
  await page.$eval(selector, (node) => node.focus());
  await page.$eval(selector, (node, next) => {
    node.value = String(next);
    node.dispatchEvent(new Event('input', { bubbles: true }));
    node.dispatchEvent(new Event('change', { bubbles: true }));
  }, value);
  await wait(140);
};
const readInspector = (page) => page.evaluate(() => {
  const ed = window.__scene3d;
  const measured = ed.measure();
  const selected = measured.selected?.kind === 'object' ? measured.selected.id : null;
  const object = selected ? measured.objects.find((entry) => entry.id === selected) : null;
  const pinned = [...document.querySelectorAll('.inspector.pinned')].map((card) => {
    const toggle = card.querySelector('[data-pinned-action="size-units-toggle"]');
    return {
      pressed: toggle?.getAttribute('aria-pressed') ?? null,
      toggleLabel: toggle?.getAttribute('aria-label') ?? null,
      label: card.querySelector('[data-pinned-label="size"]')?.textContent ?? null,
      values: ['scale-x', 'scale-y', 'scale-z']
        .map((axis) => card.querySelector(`[data-pinned-id="${axis}"]`)?.value ?? null),
    };
  });
  const toggle = document.getElementById('size-units-toggle');
  return {
    units: ed.sizeUnits(),
    toggle: {
      pressed: toggle?.getAttribute('aria-pressed') ?? null,
      label: toggle?.getAttribute('aria-label') ?? null,
      title: toggle?.title ?? null,
    },
    iconVisible: toggle
      ? getComputedStyle(toggle.querySelector('.icon-world')).display !== 'none'
        ? 'world'
        : (getComputedStyle(toggle.querySelector('.icon-scale')).display !== 'none' ? 'scale' : 'none')
      : null,
    unitsRow: Boolean(document.getElementById('size-units-row')),
    label: document.getElementById('size-row-label').textContent,
    rowHidden: document.getElementById('scale-row').hidden,
    values: ['scale-x', 'scale-y', 'scale-z'].map((id) => document.getElementById(id).value),
    steps: ['scale-x', 'scale-y', 'scale-z'].map((id) => document.getElementById(id).step),
    titles: ['scale-x', 'scale-y', 'scale-z'].map((id) => document.getElementById(id).title),
    inspectorHidden: document.getElementById('inspector').hidden,
    selected,
    object: object ? {
      id: object.id, kind: object.kind, matrix: object.matrix.slice(),
      size: object.size ? object.size.slice() : null,
      bounds: object.bounds ? { size: object.bounds.size.slice() } : null,
    } : null,
    pinned,
  };
});

try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1380, height: 860 });
  page.on('dialog', (dialog) => dialog.accept());
  page.on('pageerror', (error) => errors.push(String(error?.stack || error)));
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
  await page.evaluateOnNewDocument(() => {
    Object.defineProperty(navigator, 'webdriver', { get: () => false });
    window.__SETPIECE_HEADLESS__ = true;
  });
  await page.goto(`${server.url}/app/scene.html?demo=slice`, { waitUntil: 'load', timeout: 30_000 });
  await page.waitForFunction('window.__demoSceneReady === true || window.__demoSceneError', { timeout: 30_000 });
  await page.evaluate(async () => {
    const ed = window.__scene3d;
    ed.setRendererMode('webgl2');
    await new Promise((resolve) => setTimeout(resolve, 450));
    ed.setRenderMode('editor');
    ed.pauseTimelinePreview();
    ed.clearAnimationPreview();
  });
  await wait(250);

  // --- Default world units -------------------------------------------------
  await page.evaluate(() => window.__scene3d.select('floor-main'));
  await wait(200);
  const initial = await readInspector(page);
  const floorSize = initial.object?.size || [400, 20, 400];
  const floorScale = initial.object ? decompose(initial.object.matrix).scale : [1, 1, 1];
  check(initial.units === 'world' && initial.unitsRow === false
    && initial.toggle.pressed === 'false' && initial.toggle.label === 'Size units: World units'
    && initial.iconVisible === 'world'
    && initial.label === 'Size' && initial.rowHidden === false
    && !initial.inspectorHidden,
  `Size defaults to World units with a compact toggle icon beside the Size label (${JSON.stringify({
    units: initial.units, toggle: initial.toggle, icon: initial.iconVisible, unitsRow: initial.unitsRow,
  })})`);
  check(nearVec(initial.values.map(Number), floorSize.map((value, index) => value * floorScale[index]), 0.02)
    && initial.titles.every((title) => title.includes('world units')),
  `cube Size fields show absolute world dimensions (${JSON.stringify({ values: initial.values, native: floorSize })}))`);

  // Editing world X converts to the matrix scale factor.
  await setInput(page, '#scale-x', '600');
  const afterWorldX = await readInspector(page);
  const scaleX = decompose(afterWorldX.object.matrix).scale[0];
  check(near(scaleX, 600 / floorSize[0], 1e-3)
    && Number(afterWorldX.values[0]) === 600,
  `entering a world X dimension writes the equivalent matrix scale (${JSON.stringify({
    value: afterWorldX.values[0], scaleX,
  })})`);
  check(afterWorldX.object.bounds
    && near(afterWorldX.object.bounds.size[0], 600, 0.5),
  `resizing in world units changes the object's world bounds (${JSON.stringify(afterWorldX.object.bounds)})`);

  // Undo restores the scale; the world inputs follow the restored matrix.
  await page.evaluate(() => window.__scene3d.undo());
  await wait(220);
  const afterUndo = await readInspector(page);
  check(near(decompose(afterUndo.object.matrix).scale[0], floorScale[0], 1e-4)
    && near(Number(afterUndo.values[0]), floorSize[0] * floorScale[0], 0.02),
  `undo restores the authored size and the world-unit fields (${JSON.stringify({
    scaleX: decompose(afterUndo.object.matrix).scale[0], value: afterUndo.values[0],
  })})`);

  // Re-apply a clear world edit for the remaining checks.
  await setInput(page, '#scale-x', '600');

  // --- Relative scale mode ------------------------------------------------
  const beforeToggle = await readInspector(page);
  await page.click('#size-units-toggle');
  await wait(220);
  const scaleMode = await readInspector(page);
  check(scaleMode.units === 'scale' && scaleMode.toggle.pressed === 'true'
    && scaleMode.toggle.label === 'Size units: Relative scale'
    && scaleMode.toggle.title.includes('click for world units')
    && scaleMode.iconVisible === 'scale'
    && scaleMode.label === 'Scale'
    && scaleMode.values.map(Number).every((value, index) => near(value, decompose(beforeToggle.object.matrix).scale[index], 0.01))
    && scaleMode.object.matrix.every((value, index) => near(value, beforeToggle.object.matrix[index], 1e-6)),
  `clicking the toggle icon switches to Relative scale with its scale icon and matrix multipliers without resizing (${JSON.stringify({
    values: scaleMode.values, matrix: scaleMode.object.matrix, toggle: scaleMode.toggle, icon: scaleMode.iconVisible,
  })})`);
  check(scaleMode.steps.every((step) => step === '0.01')
    && scaleMode.titles.every((title) => title.includes('relative scale')),
  `Relative scale mode updates input steps and tooltips (${JSON.stringify({
    steps: scaleMode.steps, titles: scaleMode.titles,
  })})`);
  const prefStored = await page.evaluate(() => localStorage.getItem('setpiece.sizeUnits'));
  check(prefStored === 'scale', `the units preference is stored (${prefStored})`);

  await setInput(page, '#scale-y', '2.5');
  const afterScaleY = await readInspector(page);
  check(near(decompose(afterScaleY.object.matrix).scale[1], 2.5, 1e-3)
    && near(afterScaleY.object.bounds.size[1], floorSize[1] * 2.5, 0.5),
  `editing a relative scale changes the world bounds proportionally (${JSON.stringify({
    scaleY: decompose(afterScaleY.object.matrix).scale[1], bounds: afterScaleY.object.bounds,
  })})`);

  // Switching back to world units converts both edited axes.
  await page.click('#size-units-toggle');
  await wait(220);
  const worldAgain = await readInspector(page);
  check(worldAgain.label === 'Size' && worldAgain.units === 'world'
    && worldAgain.toggle.pressed === 'false' && worldAgain.iconVisible === 'world'
    && near(Number(worldAgain.values[0]), 600, 0.02)
    && near(Number(worldAgain.values[1]), floorSize[1] * 2.5, 0.02)
    && near(Number(worldAgain.values[2]), floorSize[2] * scaleMode.values[2] / 1, 0.02)
    && worldAgain.steps.every((step, index) => step === (floorSize[index] >= 10 ? '1' : '0.1')),
  `switching back to World units reports absolute dimensions for every axis (${JSON.stringify({
    values: worldAgain.values, steps: worldAgain.steps,
  })})`);

  await setInput(page, '#scale-z', '300');
  const afterWorldZ = await readInspector(page);
  check(near(decompose(afterWorldZ.object.matrix).scale[2], 300 / floorSize[2], 1e-3)
    && near(afterWorldZ.object.bounds.size[2], 300, 0.5),
  `world Z edits depth on a cube (${JSON.stringify(afterWorldZ.object.bounds)})`);

  // --- Planar shape native depth and scaling ------------------------------
  await page.evaluate(() => window.__scene3d.select('return-door'));
  await wait(180);
  const shape = await readInspector(page);
  const shapeNative = shape.object?.size || [100, 100];
  const shapeScale = decompose(shape.object.matrix).scale;
  check(shape.object?.kind === 'shape'
    && near(Number(shape.values[0]), shapeNative[0] * shapeScale[0], 0.02)
    && near(Number(shape.values[1]), shapeNative[1] * shapeScale[1], 0.02)
    && near(Number(shape.values[2]), 1 * shapeScale[2], 0.02),
  `planar shape objects show their native width/height in world units (${JSON.stringify({
    values: shape.values, native: shapeNative,
  })})`);
  await setInput(page, '#scale-x', String(shapeNative[0] * 2.5));
  const shapeEdited = await readInspector(page);
  check(near(decompose(shapeEdited.object.matrix).scale[0], 2.5, 1e-3)
    && near(shapeEdited.object.bounds.size[0], shapeNative[0] * 2.5, 0.5),
  `planar width in world units scales the SVG plane correctly (${JSON.stringify(shapeEdited.object.bounds)})`);

  // --- SVG part world sizing ----------------------------------------------
  await page.evaluate(() => {
    const ed = window.__scene3d;
    ed.setTransform('actor', { position: [0, 22, 0], rotation: [0, 0, 0], scale: [1, 1, 1] });
    ed.select('actor');
    ed.selectPart('actor', 'legs');
  });
  await wait(220);
  const part = await page.evaluate(() => {
    const ed = window.__scene3d;
    const bounds = ed.partBounds('actor', 'legs');
    const values = ['scale-x', 'scale-y', 'scale-z'].map((id) => document.getElementById(id).value);
    return {
      label: document.getElementById('size-row-label').textContent,
      values,
      user: bounds?.user || null,
      transforms: ed.measure().objects.find((entry) => entry.id === 'actor')?.partTransforms || {},
    };
  });
  check(part.label === 'Size' && part.user
    && near(Number(part.values[0]), part.user[2] - part.user[0], 0.02)
    && near(Number(part.values[1]), part.user[3] - part.user[1], 0.02),
  `selected SVG parts show world-unit part dimensions (${JSON.stringify(part)})`);
  await setInput(page, '#scale-x', String((Number(part.values[0]) * 2).toFixed(2)));
  const partAfter = await page.evaluate(() => {
    const ed = window.__scene3d;
    const bounds = ed.partBounds('actor', 'legs');
    return {
      values: ['scale-x', 'scale-y', 'scale-z'].map((id) => document.getElementById(id).value),
      width: bounds ? bounds.user[2] - bounds.user[0] : 0,
      transforms: ed.measure().objects.find((entry) => entry.id === 'actor')?.partTransforms || {},
    };
  });
  check(near(partAfter.width, Number(part.values[0]) * 2, 0.02)
    && partAfter.transforms.legs && near(partAfter.transforms.legs[0], 2, 1e-3),
  `editing a part in world units writes its part scale (${JSON.stringify(partAfter)})`);
  // Object-level scale multiplies into the part's world dimensions.
  await page.evaluate(() => {
    const ed = window.__scene3d;
    ed.clearPartSelection();
    ed.setTransform('actor', { scale: [2, 1, 1] });
    ed.select('actor');
    ed.selectPart('actor', 'legs');
  });
  await wait(200);
  const partScaled = await page.evaluate(() => {
    const values = ['scale-x', 'scale-y', 'scale-z'].map((id) => document.getElementById(id).value);
    return { values };
  });
  check(near(Number(partScaled.values[0]), Number(part.values[0]) * 2 * 2, 0.05),
  `object matrix scale is included in part world size (${JSON.stringify(partScaled.values)})`);
  await page.screenshot({ path: join(OUT, 'size-part.png'), timeout: 30_000 });

  // --- Timeline scale key editing uses world units -------------------------
  await page.evaluate(() => {
    const ed = window.__scene3d;
    ed.clearPartSelection();
    ed.setTransform('actor', { scale: [1, 1, 1] });
    ed.setTransform('floor-main', { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] });
    ed.select('floor-main');
  });
  await wait(180);
  await page.click('#workbench-timeline');
  await wait(220);
  await page.evaluate(() => {
    const ed = window.__scene3d;
    ed.pauseTimelinePreview();
    ed.upsertAnimation({
      id: 'sizeclip', duration: 1, loop: false, tracks: [{
        target: 'floor-main', part: null, property: 'scale',
        keys: [
          { time: 0, value: [1, 1, 1], easing: 'linear' },
          { time: 1, value: [2, 1, 1], easing: 'linear' },
        ],
      }],
    });
    ed.setTimelineClip('sizeclip');
    ed.previewAnimation('sizeclip', 0.5);
    ed.select('floor-main');
  });
  await wait(250);
  const preview = await readInspector(page);
  check(near(Number(preview.values[0]), floorSize[0] * 1.5, 0.05),
    `timeline scale preview is displayed in world units (${JSON.stringify(preview.values)})`);
  await setInput(page, '#scale-x', String(floorSize[0] * 2));
  const keyed = await page.evaluate(() => {
    const ed = window.__scene3d;
    const clip = ed.animations().find((entry) => entry.id === 'sizeclip');
    const track = clip?.tracks.find((entry) => entry.property === 'scale');
    const values = ['scale-x', 'scale-y', 'scale-z'].map((id) => document.getElementById(id).value);
    return { keys: track?.keys || [], values };
  });
  check(keyed.keys.some((key) => near(key.time, 0.5, 1e-4) && nearVec(key.value, [2, 1, 1], 1e-3))
    && near(Number(keyed.values[0]), floorSize[0] * 2, 0.05),
  `editing world Size while previewing writes the relative scale key at the playhead (${JSON.stringify(keyed)})`);
  await page.evaluate(() => {
    const ed = window.__scene3d;
    ed.clearAnimationPreview();
    ed.previewAnimation(null, 0);
  });
  await page.click('#workbench-timeline');
  await wait(160);

  // --- Camera/light hide size controls ------------------------------------
  await page.evaluate(() => window.__scene3d.select('camera'));
  await wait(180);
  const cameraRows = await readInspector(page);
  check(cameraRows.rowHidden,
    `the Size row and its units toggle are hidden for the camera (${JSON.stringify({
      row: cameraRows.rowHidden,
    })})`);
  await page.evaluate(() => {
    const ed = window.__scene3d;
    ed.select('floor-main');
    const light = ed.addLight({ type: 'point' });
    ed.select(light.id);
  });
  await wait(220);
  const lightRows = await readInspector(page);
  check(lightRows.object?.kind === 'light' && lightRows.rowHidden,
    `the Size row and its units toggle are hidden for light objects (${JSON.stringify({
      kind: lightRows.object?.kind, row: lightRows.rowHidden,
    })})`);
  await page.evaluate(() => {
    const ed = window.__scene3d;
    const light = ed.lightObjects().find((entry) => entry.name?.includes('Light'));
    if (light) ed.removeLight(light.id);
    ed.setTransform('floor-main', { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] });
    ed.select('floor-main');
  });

  // --- Extrusion world depth ----------------------------------------------
  const extrude = await page.evaluate(async () => {
    const ed = window.__scene3d;
    const added = await ed.addDocument('3d/extrude-star.svg');
    ed.setTransform(added.id, { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] });
    ed.extrudeObject(added.id, 70);
    ed.select(added.id);
    await new Promise((resolve) => setTimeout(resolve, 300));
    const object = ed.measure().objects.find((entry) => entry.id === added.id);
    return {
      id: added.id,
      kind: object?.kind,
      bounds: object?.bounds?.size || null,
      values: ['scale-x', 'scale-y', 'scale-z'].map((id) => document.getElementById(id).value),
      title: document.getElementById('scale-z').title,
    };
  });
  check(extrude.kind === 'extrusion' && extrude.bounds
    && near(extrude.bounds[2], 70, 0.5) && near(Number(extrude.values[2]), 70, 0.05),
  `extrusion world depth uses its authored extrusion depth (${JSON.stringify(extrude)})`);
  await setInput(page, '#scale-z', '140');
  const extrudeAfter = await page.evaluate((id) => {
    const ed = window.__scene3d;
    const object = ed.measure().objects.find((entry) => entry.id === id);
    return { bounds: object?.bounds?.size || null };
  }, extrude.id);
  check(extrudeAfter.bounds && near(extrudeAfter.bounds[2], 140, 0.5),
    `extrusion depth in world units scales the Z axis (${JSON.stringify(extrudeAfter)})`);

  // --- Pinned inspector card keeps the unit toggle live --------------------
  await page.evaluate(() => {
    const ed = window.__scene3d;
    ed.pauseTimelinePreview();
    ed.clearAnimationPreview();
    ed.select('floor-main');
  });
  await wait(160);
  await page.click('#inspector-pin');
  await wait(200);
  const pinnedBefore = await readInspector(page);
  check(pinnedBefore.pinned.length === 1
    && pinnedBefore.pinned[0].pressed === 'false'
    && pinnedBefore.pinned[0].toggleLabel === 'Size units: World units'
    && pinnedBefore.pinned[0].label === 'Size'
    && nearVec(pinnedBefore.pinned[0].values.map(Number), [400, 20, 400], 0.05),
  `pinned object card clones the Size controls in World units (${JSON.stringify(pinnedBefore.pinned)})`);
  await page.click('.inspector.pinned [data-pinned-action="size-units-toggle"]');
  await wait(220);
  const pinnedScale = await readInspector(page);
  check(pinnedScale.units === 'scale'
    && pinnedScale.pinned[0].pressed === 'true'
    && pinnedScale.pinned[0].toggleLabel === 'Size units: Relative scale'
    && pinnedScale.pinned[0].label === 'Scale'
    && nearVec(pinnedScale.pinned[0].values.map(Number), [1, 1, 1], 0.01),
  `clicking a pinned card's toggle icon converts its fields to relative scale (${JSON.stringify({
    pinned: pinnedScale.pinned,
  })})`);
  await setInput(page, '.inspector.pinned [data-pinned-id="scale-y"]', '3');
  const pinnedEdited = await page.evaluate(() => {
    const ed = window.__scene3d;
    const object = ed.measure().objects.find((entry) => entry.id === 'floor-main');
    return { matrix: object?.matrix || null };
  });
  check(pinnedEdited.matrix && near(decompose(pinnedEdited.matrix).scale[1], 3, 1e-3),
    `pinned Relative scale edits resize the object (${JSON.stringify(decompose(pinnedEdited.matrix).scale)})`);
  await page.click('.inspector.pinned [data-pinned-action="size-units-toggle"]');
  await wait(220);
  const pinnedWorld = await readInspector(page);
  check(pinnedWorld.pinned[0].pressed === 'false'
    && pinnedWorld.pinned[0].label === 'Size'
    && nearVec(pinnedWorld.pinned[0].values.map(Number), [400, 60, 400], 0.05),
  `clicking the pinned toggle back to World units converts its values (${JSON.stringify(pinnedWorld.pinned[0])})`);
  await page.click('.inspector.pinned .inspector-close');
  await wait(180);

  // --- Clean cube screenshots in World and Relative units -------------------
  await page.evaluate(async () => {
    const ed = window.__scene3d;
    ed.newProject();
    ed.setRendererMode('webgl2');
    await new Promise((resolve) => setTimeout(resolve, 280));
    ed.setRenderMode('editor');
    const cube = ed.measure().objects[0];
    if (cube) ed.remove(cube.id);
    const added = ed.addCube();
    ed.setTransform(added.id, { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1.6, 1.1, 0.8] });
    ed.select(added.id);
    await new Promise((resolve) => setTimeout(resolve, 280));
  });
  await wait(250);
  const cleanWorld = await readInspector(page);
  check(cleanWorld.units === 'world' && cleanWorld.toggle.pressed === 'false'
    && cleanWorld.iconVisible === 'world'
    && nearVec(cleanWorld.values.map(Number), [160, 110, 80], 0.05)
    && nearVec(cleanWorld.object.bounds.size, [160, 110, 80], 0.5),
  `clean cube shows absolute world dimensions 160×110×80 with the world icon by default (${JSON.stringify({
    values: cleanWorld.values, bounds: cleanWorld.object.bounds, icon: cleanWorld.iconVisible,
  })})`);
  await page.screenshot({ path: join(OUT, 'size-world.png'), timeout: 30_000 });
  await page.click('#size-units-toggle');
  await wait(220);
  const cleanScale = await readInspector(page);
  check(cleanScale.units === 'scale' && cleanScale.toggle.pressed === 'true'
    && cleanScale.iconVisible === 'scale'
    && nearVec(cleanScale.values.map(Number), [1.6, 1.1, 0.8], 0.01)
    && nearVec(cleanScale.object.bounds.size, [160, 110, 80], 0.5),
  `clean cube Relative scale shows 1.6×1.1×0.8 with the scale icon and unchanged world bounds (${JSON.stringify({
    values: cleanScale.values, bounds: cleanScale.object.bounds, icon: cleanScale.iconVisible,
  })})`);
  await page.screenshot({ path: join(OUT, 'size-relative.png'), timeout: 30_000 });
  await page.evaluate(() => window.__scene3d.setSizeUnits('world'));
  await wait(120);
  const reset = await readInspector(page);
  check(reset.units === 'world' && reset.toggle.pressed === 'false' && reset.iconVisible === 'world'
    && await page.evaluate(() => localStorage.getItem('setpiece.sizeUnits')) === 'world',
  'setSizeUnits(\'world\') restores the default world-unit mode and icon');
} catch (error) {
  errors.push(String(error?.stack || error));
} finally {
  await browser.close();
  await server.close();
}

const ok = failures.length === 0 && errors.length === 0;
console.log(JSON.stringify({ ok, checks, failures, errors, outputs: OUT }, null, 2));
process.exit(ok ? 0 : 1);
