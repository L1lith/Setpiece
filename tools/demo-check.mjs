#!/usr/bin/env node
// Milestone A slice demo checks.
//
// Verifies the browser-testable demo document (`demos/slice/scene.json`) in
// Node (fixed-step path: settle, railing block, jump, level swap) and through
// the real editor startup URLs (`?demo=slice` and `?demo=slice&play=1`), which
// are what `/demo` and `/play` redirect to.

import puppeteer from 'puppeteer';
import { mkdir, readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { migrateSceneDocument } from '../engine/src/scene-schema.js';
import { createGame } from '../runtime/game.js';

const failures = [];
const assert = (condition, message) => {
  if (!condition) failures.push(message);
};
const near = (a, b, tolerance = 0.05) => Math.abs(a - b) <= tolerance;

const doc = migrateSceneDocument(
  JSON.parse(await readFile('demos/slice/scene.json', 'utf8')),
);
assert(doc.name === 'Milestone A Slice', `demo name ${doc.name}`);
assert(doc.objects.some((object) => object.kind === 'voxel'), 'demo has a voxel prop');
assert(doc.objects.some((object) => object.kind === 'cube' && object.materialId), 'demo has a mapped cube floor');
assert(doc.objects.some((object) => object.kind === 'svg' && object.asset), 'demo has an SVG character');
assert(doc.animations.length === 3 && doc.stateMachines.length === 1, 'demo has clips and a state machine');
assert(doc.triggers.some((trigger) => trigger.actions?.some((action) => action.type === 'loadLevel')), 'demo has a level trigger');

// Deterministic simulation: the demo path must work without a browser.
const game = createGame({ scene: doc });
for (let index = 0; index < 30; index++) game.stepFixed();
assert(near(game.player.y, 22), `demo player settles on floor (${game.player.y})`);
game.input.keys.add('KeyA');
for (let index = 0; index < 70; index++) game.stepFixed();
assert(game.player.x > 25 && game.player.x < 34, `voxel railing blocks walking (${game.player.x})`);
game.input.keys.add('Space');
game.stepFixed();
game.input.keys.delete('Space');
for (let index = 0; index < 45; index++) game.stepFixed();
assert(game.level === 'second', `jump clears the railing into the loading zone (${game.level})`);
for (let index = 0; index < 120; index++) game.stepFixed();
assert(game.level === 'main', `return loading zone swaps back to main (${game.level})`);

const OUT = 'out/demo-check';
await mkdir(OUT, { recursive: true });
const root = process.cwd();
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};
async function dragCanvas(targetPage, dx, dy) {
  const point = await targetPage.evaluate(() => {
    const rect = document.getElementById('view').getBoundingClientRect();
    return { x: rect.left + rect.width * 0.34, y: rect.top + rect.height * 0.28 };
  });
  await targetPage.mouse.move(point.x, point.y);
  await targetPage.mouse.down();
  await targetPage.mouse.move(point.x + dx, point.y + dy, { steps: 3 });
  await targetPage.mouse.up();
  await new Promise((resolve) => setTimeout(resolve, 150));
}

const browser = await puppeteer.launch({
  headless: true,
  protocolTimeout: 60_000,
  args: [
    '--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu-sandbox',
    '--enable-unsafe-swiftshader', '--no-proxy-server', '--force-color-profile=srgb',
  ],
});
const errors = [];
let browserReport = {};
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 800 });
  page.on('pageerror', (error) => errors.push(String(error?.stack || error)));
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
  await page.setRequestInterception(true);
  page.on('request', async (request) => {
    const url = new URL(request.url());
    if (url.hostname !== 'localhost') return request.abort();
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
  await page.goto('http://localhost/app/scene.html?demo=slice', { waitUntil: 'load', timeout: 30_000 });
  await page.waitForFunction(
    'window.__demoSceneReady === true || window.__demoSceneError || window.__viewerError',
    { timeout: 30_000 },
  );
  await new Promise((resolve) => setTimeout(resolve, 1800));
  // A multi-state scene plays its default state by default, exactly like it
  // does after opening and closing the animation pane. Freeze it afterwards for
  // deterministic part-edit assertions below.
  const initialAutoPreview = await page.evaluate(() => {
    const editor = window.__scene3d;
    const timeline = editor.timelineState();
    const result = {
      playing: timeline.playing,
      preview: Boolean(timeline.preview),
      previewState: timeline.previewState,
      clipId: timeline.clipId,
      time: timeline.time,
    };
    editor.clearAnimationPreview();
    return result;
  });
  assert(initialAutoPreview.playing && initialAutoPreview.preview
    && initialAutoPreview.previewState === 'idle' && initialAutoPreview.clipId === 'idle'
    && initialAutoPreview.time > 0,
  `multi-state demo auto-plays its default state before Timeline is opened (${JSON.stringify(initialAutoPreview)})`);
  const orbit = await page.evaluate(() => {
    const editor = window.__scene3d;
    const measured = editor.measure();
    const fpsText = document.getElementById('fps-meter')?.textContent || '';
    const railing = measured.objects.find((object) => object.kind === 'voxel');
    const actor = measured.objects.find((object) => object.kind === 'svg');
    return {
      error: window.__demoSceneError || window.__viewerError || null,
      sceneName: measured.sceneName,
      objectCount: measured.objects.length,
      railingFaces: railing?.voxel?.faces || 0,
      railingDimensions: railing?.voxel?.dimensions || null,
      actorAsset: actor?.asset?.src || null,
      renderer: measured.renderer.effective,
      fpsText,
    };
  });
  assert(!orbit.error, `demo scene error ${orbit.error}`);
  assert(orbit.sceneName === 'Milestone A Slice', `demo loaded in editor (${orbit.sceneName})`);
  assert(orbit.objectCount === 6, `demo object count ${orbit.objectCount}`);
  assert(orbit.railingFaces === 672, `demo voxel railing faces ${orbit.railingFaces}`);
  assert(orbit.actorAsset === 'assets/hero.svg', `demo SVG asset ${orbit.actorAsset}`);
  await page.screenshot({ path: join(OUT, 'demo-orbit.png'), timeout: 20_000 });

  // SVG outliner groups start collapsed; expanding one remembers that choice
  // for the life of the open scene.
  const vectorCollapsedByDefault = await page.evaluate(() => {
    const row = document.querySelector('.object[data-id="actor"]');
    const disclosure = row?.querySelector(':scope > .disclosure');
    const children = row?.nextElementSibling;
    return {
      isSvg: Boolean(row?.classList.contains('vector-group')),
      collapsed: Boolean(row?.classList.contains('collapsed')),
      expanded: disclosure?.getAttribute('aria-expanded') ?? null,
      childrenCollapsed: Boolean(children?.classList.contains('collapsed')),
      partRowsInDom: [...document.querySelectorAll('.vector-part, .vector-part-group')]
        .filter((entry) => entry.dataset.objectId === 'actor').length,
    };
  });
  assert(vectorCollapsedByDefault.isSvg && vectorCollapsedByDefault.collapsed
    && vectorCollapsedByDefault.expanded === 'false' && vectorCollapsedByDefault.childrenCollapsed
    && vectorCollapsedByDefault.partRowsInDom === 6,
  `SVG object rows start collapsed with their part rows hidden (${JSON.stringify(vectorCollapsedByDefault)})`);
  await page.evaluate(async () => {
    const row = document.querySelector('.object[data-id="actor"]');
    row?.querySelector(':scope > .disclosure')?.click();
    await new Promise((resolve) => setTimeout(resolve, 260));
  });
  const vectorExpandedState = await page.evaluate(() => {
    const row = document.querySelector('.object[data-id="actor"]');
    return {
      collapsed: Boolean(row?.classList.contains('collapsed')),
      expanded: row?.querySelector(':scope > .disclosure')?.getAttribute('aria-expanded') ?? null,
      childrenCollapsed: Boolean(row?.nextElementSibling?.classList.contains('collapsed')),
    };
  });
  assert(!vectorExpandedState.collapsed && vectorExpandedState.expanded === 'true'
    && !vectorExpandedState.childrenCollapsed,
  `expanding an SVG row reveals its nested parts (${JSON.stringify(vectorExpandedState)})`);

  // Vectors are automatic outliner groups exposing their nested SVG parts;
  // selecting a part outlines only that part and is also pickable in the world.
  const vectorTree = await page.evaluate(() => {
    const pip = document.querySelector('.object[data-id="actor"]');
    return {
      parts: window.__scene3d.vectorParts('actor').map((part) => [part.key, part.parentKey]),
      pipClass: pip?.className,
      hasDisclosure: Boolean(pip?.querySelector(':scope > .disclosure')),
      rows: [...document.querySelectorAll('.vector-part, .vector-part-group')]
        .filter((row) => row.dataset.objectId === 'actor')
        .map((row) => ({
          part: row.dataset.part,
          label: row.querySelector('.key')?.textContent,
          depth: Number(row.dataset.depth),
          group: row.classList.contains('vector-part-group'),
        })),
    };
  });
  assert(JSON.stringify(vectorTree.parts) === JSON.stringify([
    ['legs', null], ['leg-left', 'legs'], ['leg-right', 'legs'], ['body', null], ['arm', null], ['head', null],
  ]), `vector parts tree (${JSON.stringify(vectorTree.parts)})`);
  assert(vectorTree.pipClass.includes('vector-group') && vectorTree.hasDisclosure,
    `vector object renders as an automatic group (${JSON.stringify(vectorTree)})`);
  assert(vectorTree.rows.length === 6 && vectorTree.rows[0].group
    && vectorTree.rows[0].depth === 1 && vectorTree.rows[1].depth === 2
    && vectorTree.rows[1].part === 'leg-left' && vectorTree.rows[1].label === 'leg-left',
  `vector part rows mirror nested SVG groups (${JSON.stringify(vectorTree.rows)})`);

  const clickPartRow = async (part, selector = '.row-hit') => {
    await page.evaluate(({ partName }) => {
      const row = [...document.querySelectorAll('.vector-part, .vector-part-group')]
        .find((entry) => entry.dataset.objectId === 'actor' && entry.dataset.part === partName);
      row?.scrollIntoView({ block: 'center' });
    }, { partName: part });
    await new Promise((resolve) => setTimeout(resolve, 120));
    const pt = await page.evaluate(({ partName, childSelector }) => {
      const row = [...document.querySelectorAll('.vector-part, .vector-part-group')]
        .find((entry) => entry.dataset.objectId === 'actor' && entry.dataset.part === partName);
      const target = childSelector ? row.querySelector(childSelector) : row;
      const rect = target.getBoundingClientRect();
      return { x: rect.left + Math.min(60, rect.width / 2), y: rect.top + rect.height / 2 };
    }, { partName: part, childSelector: selector });
    await page.mouse.click(pt.x, pt.y);
    await new Promise((resolve) => setTimeout(resolve, 180));
  };
  await clickPartRow('body');
  const bodySelection = await page.evaluate(() => {
    const measured = window.__scene3d.measure();
    return {
      selected: measured.selected,
      selectedPart: measured.selectedPart,
      name: document.getElementById('sel-name')?.textContent,
      kind: document.getElementById('sel-kind')?.textContent,
      pipCurrent: document.querySelector('.object[data-id="actor"]')?.getAttribute('aria-current'),
      bodyCurrent: [...document.querySelectorAll('.vector-part')]
        .find((row) => row.dataset.objectId === 'actor' && row.dataset.part === 'body')?.getAttribute('aria-current'),
    };
  });
  assert(bodySelection.selected?.id === 'actor' && bodySelection.selectedPart?.part === 'body'
    && bodySelection.name === 'Pip · body' && bodySelection.kind === 'PART'
    && bodySelection.pipCurrent === 'false' && bodySelection.bodyCurrent === 'true',
  `selecting a vector part highlights only that part (${JSON.stringify(bodySelection)})`);
  await page.screenshot({ path: join(OUT, 'vector-outliner.png'), timeout: 20_000 });

  const pickPartAt = async (ux, uy, modifier = null) => {
    const point = await page.evaluate(({ ux: localX, uy: localY }) => {
      const editor = window.__scene3d;
      const measured = editor.measure();
      const actor = measured.objects.find((object) => object.id === 'actor');
      const matrix = actor.displayMatrix;
      const worldX = matrix[12] + (localX - 20) * actor.size[0] / 40;
      const worldY = matrix[13] + (22 - localY) * actor.size[1] / 44;
      const projected = editor.project(worldX, worldY, 0);
      const canvas = document.getElementById('view');
      const rect = canvas.getBoundingClientRect();
      const region = measured.region;
      return {
        x: rect.left + (region.x + projected[0]) * rect.width / canvas.width,
        y: rect.top + (region.y + projected[1]) * rect.height / canvas.height,
      };
    }, { ux, uy });
    if (modifier) await page.keyboard.down(modifier);
    await page.mouse.click(point.x, point.y);
    if (modifier) await page.keyboard.up(modifier);
    await new Promise((resolve) => setTimeout(resolve, 180));
    return page.evaluate(() => window.__scene3d.measure().selectedPart?.part || null);
  };
  // Non-edit mouse modes select the overall object; the Edit pencil tool
  // enables viewport part picking.
  const selectModePick = await pickPartAt(31.5, 25);
  const afterSelectModePick = await page.evaluate(() => {
    const measured = window.__scene3d.measure();
    return { mode: measured.mouseMode, selected: measured.selected, part: measured.selectedPart };
  });
  assert(selectModePick === null && afterSelectModePick.selected?.id === 'actor'
    && afterSelectModePick.part === null && afterSelectModePick.mode === 'select',
  `Select mode picks the whole vector object (${JSON.stringify(afterSelectModePick)})`);
  const editButton = await page.evaluate(() => {
    const rect = document.querySelector('[data-mouse-mode="edit"]').getBoundingClientRect();
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  });
  await page.mouse.click(editButton.x, editButton.y);
  await new Promise((resolve) => setTimeout(resolve, 100));
  const picked = {
    head: await pickPartAt(20, 11),
    arm: await pickPartAt(31.5, 25),
    body: await pickPartAt(20, 27),
  };
  assert(picked.head === 'head' && picked.arm === 'arm' && picked.body === 'body',
    `Edit tool click picks the individual vector part (${JSON.stringify(picked)})`);
  // Viewport multi-select in Edit mode: Shift adds, Ctrl/Cmd toggles.
  await pickPartAt(20, 11, 'Shift');
  await pickPartAt(31.5, 25, 'Shift');
  const viewportAdded = await page.evaluate(() => window.__scene3d.measure().selectedParts.map((entry) => entry.part));
  await pickPartAt(20, 27, 'Control');
  const viewportMulti = await page.evaluate(() => {
    const measured = window.__scene3d.measure();
    return {
      parts: measured.selectedParts.map((entry) => entry.part),
      primary: measured.selectedPart?.part || null,
      ids: measured.selectedIds,
    };
  });
  assert(viewportAdded.join(',') === 'body,head,arm'
    && viewportMulti.parts.join(',') === 'head,arm'
    && viewportMulti.primary === 'arm' && viewportMulti.ids.join(',') === 'actor',
  `Edit viewport Shift/Ctrl multi-selects parts (${JSON.stringify({ viewportAdded, viewportMulti })})`);

  const collapsed = await page.evaluate(async () => {
    const legs = [...document.querySelectorAll('.vector-part-group')]
      .find((row) => row.dataset.objectId === 'actor' && row.dataset.part === 'legs');
    const wrap = legs.nextElementSibling;
    legs.querySelector('.disclosure').click();
    await new Promise((resolve) => setTimeout(resolve, 260));
    const closedHeight = wrap.getBoundingClientRect().height;
    legs.querySelector('.disclosure').click();
    await new Promise((resolve) => setTimeout(resolve, 260));
    const openHeight = wrap.getBoundingClientRect().height;
    return { closedHeight, openHeight };
  });
  assert(collapsed.closedHeight < 1 && collapsed.openHeight > 10,
    `nested vector group collapses and expands (${JSON.stringify(collapsed)})`);
  const cleared = await page.evaluate(async () => {
    document.querySelector('.object[data-id="actor"] .row-hit').click();
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const measured = window.__scene3d.measure();
    return {
      selectedPart: measured.selectedPart,
      pipCurrent: document.querySelector('.object[data-id="actor"]')?.getAttribute('aria-current'),
      bodyCurrent: [...document.querySelectorAll('.vector-part')]
        .find((row) => row.dataset.objectId === 'actor' && row.dataset.part === 'body')?.getAttribute('aria-current'),
    };
  });
  assert(cleared.selectedPart === null && cleared.pipCurrent === 'true' && cleared.bodyCurrent === 'false',
    `object group row restores whole-object selection (${JSON.stringify(cleared)})`);

  // Part transforms: tree selection edits parts in any mouse mode, G/R/S and
  // inspector fields affect only the selected part, and undo restores it.
  const selectButton = await page.evaluate(() => {
    const rect = document.querySelector('[data-mouse-mode="select"]').getBoundingClientRect();
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  });
  await page.mouse.click(selectButton.x, selectButton.y);
  await new Promise((resolve) => setTimeout(resolve, 80));
  await clickPartRow('arm');
  const treeEditMode = await page.evaluate(() => ({
    mode: window.__scene3d.measure().mouseMode,
    part: window.__scene3d.measure().selectedPart,
  }));
  const armPoint = await page.evaluate(() => {
    const editor = window.__scene3d;
    const bounds = editor.partBounds('actor', 'arm');
    const canvas = document.getElementById('view');
    const rect = canvas.getBoundingClientRect();
    const region = editor.measure().region;
    return {
      x: rect.left + (region.x + bounds.centerScreen[0]) * rect.width / canvas.width,
      y: rect.top + (region.y + bounds.centerScreen[1]) * rect.height / canvas.height,
    };
  });
  await page.mouse.move(armPoint.x, armPoint.y);
  await page.keyboard.press('g');
  await new Promise((resolve) => setTimeout(resolve, 60));
  await page.mouse.move(armPoint.x + 44, armPoint.y - 18, { steps: 4 });
  await new Promise((resolve) => setTimeout(resolve, 160));
  const modalHud = await page.evaluate(() => document.getElementById('modal-hud').textContent);
  await page.keyboard.press('Enter');
  await new Promise((resolve) => setTimeout(resolve, 220));
  const movedPart = await page.evaluate(() => {
    const editor = window.__scene3d;
    const actor = editor.measure().objects.find((object) => object.id === 'actor');
    const bounds = editor.partBounds('actor', 'arm');
    return { transforms: actor.partTransforms || {}, center: bounds.center, selectedPart: editor.measure().selectedPart };
  });
  assert(treeEditMode.mode === 'select' && treeEditMode.part?.part === 'arm',
    `tree part selection works in Select mode (${JSON.stringify(treeEditMode)})`);
  assert(/arm · Move/.test(modalHud) && movedPart.transforms.arm
    && Object.keys(movedPart.transforms).length === 1
    && Math.abs(movedPart.transforms.arm[4]) > 5 && Math.abs(movedPart.transforms.arm[5]) > 2
    && movedPart.center[0] > 39,
  `G moves only the selected arm part (${JSON.stringify({ modalHud, movedPart })})`);
  await page.keyboard.down('Control');
  await page.keyboard.press('z');
  await page.keyboard.up('Control');
  await new Promise((resolve) => setTimeout(resolve, 220));
  const undonePart = await page.evaluate(() => {
    const actor = window.__scene3d.measure().objects.find((object) => object.id === 'actor');
    return actor.partTransforms || {};
  });
  assert(Object.keys(undonePart).length === 0, `undo restores part transform (${JSON.stringify(undonePart)})`);

  // Rotate the head with R, then scale the body with S in Edit mode.
  await clickPartRow('head');
  const headPoint = await page.evaluate(() => {
    const editor = window.__scene3d;
    const bounds = editor.partBounds('actor', 'head');
    const canvas = document.getElementById('view');
    const rect = canvas.getBoundingClientRect();
    const region = editor.measure().region;
    return {
      x: rect.left + (region.x + bounds.centerScreen[0]) * rect.width / canvas.width,
      y: rect.top + (region.y + bounds.centerScreen[1]) * rect.height / canvas.height,
    };
  });
  await page.mouse.move(headPoint.x, headPoint.y);
  await page.keyboard.press('r');
  await new Promise((resolve) => setTimeout(resolve, 50));
  await page.mouse.move(headPoint.x + 30, headPoint.y, { steps: 3 });
  await new Promise((resolve) => setTimeout(resolve, 140));
  await page.keyboard.press('Enter');
  await new Promise((resolve) => setTimeout(resolve, 200));
  const rotatedPart = await page.evaluate(() => (
    window.__scene3d.measure().objects.find((object) => object.id === 'actor').partTransforms || {}
  ));
  assert(rotatedPart.head && Object.keys(rotatedPart.head).length === 6
    && Math.abs(rotatedPart.head[1]) > 0.05 && Object.keys(rotatedPart).length === 1,
  `R rotates only the selected head part (${JSON.stringify(rotatedPart)})`);

  await clickPartRow('body');
  const bodyPoint = await page.evaluate(() => {
    const editor = window.__scene3d;
    const bounds = editor.partBounds('actor', 'body');
    const canvas = document.getElementById('view');
    const rect = canvas.getBoundingClientRect();
    const region = editor.measure().region;
    return {
      x: rect.left + (region.x + bounds.centerScreen[0]) * rect.width / canvas.width,
      y: rect.top + (region.y + bounds.centerScreen[1]) * rect.height / canvas.height,
    };
  });
  await page.mouse.move(bodyPoint.x, bodyPoint.y);
  await page.keyboard.press('s');
  await new Promise((resolve) => setTimeout(resolve, 50));
  await page.mouse.move(bodyPoint.x + 32, bodyPoint.y, { steps: 3 });
  await new Promise((resolve) => setTimeout(resolve, 140));
  await page.keyboard.press('Enter');
  await new Promise((resolve) => setTimeout(resolve, 200));
  const scaledPart = await page.evaluate(() => (
    window.__scene3d.measure().objects.find((object) => object.id === 'actor').partTransforms || {}
  ));
  assert(scaledPart.body && Math.abs(scaledPart.body[0] - 1) > 0.05
    && Math.abs(scaledPart.body[3] - 1) > 0.05
    && Math.abs(scaledPart.head[0] - rotatedPart.head[0]) < 1e-6,
  `S scales only the selected body part (${JSON.stringify(scaledPart)})`);

  // Inspector fields address the selected part's transform, not the object's.
  const inspectorEdit = await page.evaluate(async () => {
    const input = document.getElementById('pos-x');
    const before = window.__scene3d.measure().objects.find((object) => object.id === 'actor').partTransforms;
    input.value = '6';
    input.dispatchEvent(new Event('change', { bubbles: true }));
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const after = window.__scene3d.measure().objects.find((object) => object.id === 'actor').partTransforms;
    return { before, after };
  });
  assert(Math.abs(inspectorEdit.after.body[4] - 6) < 0.05
    && Math.abs(inspectorEdit.after.body[5] - inspectorEdit.before.body[5]) < 0.1
    && Math.abs(inspectorEdit.after.head[0] - rotatedPart.head[0]) < 1e-6,
  `inspector edits only the selected part (${JSON.stringify(inspectorEdit)})`);
  await page.evaluate(() => window.__scene3d.undo());
  await new Promise((resolve) => setTimeout(resolve, 180));
  // Unwind the body scale and head rotation entries so later checks start from
  // an untransformed character.
  await page.evaluate(() => window.__scene3d.undo());
  await new Promise((resolve) => setTimeout(resolve, 160));
  await page.evaluate(() => window.__scene3d.undo());
  await new Promise((resolve) => setTimeout(resolve, 180));
  const resetTransforms = await page.evaluate(() => (
    window.__scene3d.measure().objects.find((object) => object.id === 'actor').partTransforms || {}
  ));
  assert(Object.keys(resetTransforms).length === 0,
    `part undo chain returns to the rest pose (${JSON.stringify(resetTransforms)})`);

  // Multi-part selection (tree Shift adds, Ctrl/Cmd toggles), part alignment,
  // distribution, overlap packing and shared-pivot G/R transforms.
  const partRowPoint = async (part) => page.evaluate((part) => {
    const row = [...document.querySelectorAll('.vector-part, .vector-part-group')]
      .find((entry) => entry.dataset.objectId === 'actor' && entry.dataset.part === part);
    row.hit = row.querySelector('.row-hit');
    row.scrollIntoView({ block: 'center' });
    const rect = row.querySelector('.row-hit').getBoundingClientRect();
    return { x: rect.left + Math.min(rect.width / 2, 70), y: rect.top + rect.height / 2 };
  }, part);
  const actorPartWorldBoxes = (parts) => page.evaluate((parts) => {
    const editor = window.__scene3d;
    const object = editor.measure().objects.find((entry) => entry.id === 'actor');
    const m = object.matrix;
    const uw = object.size[0];
    const uh = object.size[1];
    const out = {};
    for (const part of parts) {
      const bounds = editor.partBounds('actor', part).user;
      const points = [[bounds[0], bounds[1]], [bounds[2], bounds[1]], [bounds[2], bounds[3]], [bounds[0], bounds[3]]]
        .map(([x, y]) => {
          const ux = x - uw / 2;
          const uy = uh / 2 - y;
          return [m[0] * ux + m[4] * uy + m[12], m[1] * ux + m[5] * uy + m[13]];
        });
      out[part] = {
        bounds,
        minX: Math.min(...points.map((point) => point[0])),
        maxX: Math.max(...points.map((point) => point[0])),
        minY: Math.min(...points.map((point) => point[1])),
        maxY: Math.max(...points.map((point) => point[1])),
        cx: points.reduce((sum, point) => sum + point[0], 0) / 4,
        cy: points.reduce((sum, point) => sum + point[1], 0) / 4,
      };
    }
    return out;
  }, parts);
  const armRow = await partRowPoint('arm');
  await page.mouse.click(armRow.x, armRow.y);
  await new Promise((resolve) => setTimeout(resolve, 120));
  const headRow = await partRowPoint('head');
  await page.keyboard.down('Shift');
  await page.mouse.click(headRow.x, headRow.y);
  await page.keyboard.up('Shift');
  await new Promise((resolve) => setTimeout(resolve, 110));
  const bodyRow = await partRowPoint('body');
  await page.keyboard.down('Control');
  await page.mouse.click(bodyRow.x, bodyRow.y);
  await page.keyboard.up('Control');
  await new Promise((resolve) => setTimeout(resolve, 170));
  const multiTree = await page.evaluate(() => {
    const editor = window.__scene3d;
    const measured = editor.measure();
    return {
      parts: measured.selectedParts,
      primary: measured.selectedPart,
      kind: document.getElementById('sel-kind')?.textContent,
      count: document.getElementById('align-count')?.textContent,
      distributeDisabled: document.querySelector('[data-distribute="x-center"]').disabled,
      rearrangeDisabled: document.querySelector('[data-rearrange="front"]').disabled,
      overlapDisabled: document.getElementById('overlap-apply').disabled,
      heroRows: [...document.querySelectorAll('.vector-part')]
        .filter((row) => row.dataset.objectId === 'actor' && row.getAttribute('aria-current') === 'true')
        .map((row) => row.dataset.part),
    };
  });
  assert(multiTree.parts?.length === 3
    && multiTree.parts.map((entry) => entry.part).join(',') === 'arm,head,body'
    && multiTree.primary?.part === 'body'
    && multiTree.kind === '3 PARTS' && multiTree.count === '3 selected'
    && !multiTree.distributeDisabled && multiTree.rearrangeDisabled && !multiTree.overlapDisabled
    && multiTree.heroRows.slice().sort().join(',') === 'arm,body,head',
  `multi-part tree selection enables part alignment (${JSON.stringify(multiTree)})`);

  // Distribute the three parts' centres evenly along world X.
  const distBefore = await actorPartWorldBoxes(['arm', 'head', 'body']);
  await page.click('[data-distribute="x-center"]');
  await new Promise((resolve) => setTimeout(resolve, 200));
  const distAfter = await actorPartWorldBoxes(['arm', 'head', 'body']);
  const distCentres = ['arm', 'head', 'body'].map((part) => distAfter[part].cx).sort((a, b) => a - b);
  assert(Math.abs((distCentres[1] - distCentres[0]) - (distCentres[2] - distCentres[1])) < 1e-3
    && distCentres[2] - distCentres[0] > 1,
  `part distribute centres are evenly spaced (${JSON.stringify({ before: distBefore, after: distAfter })})`);
  await page.evaluate(() => window.__scene3d.undo());
  await new Promise((resolve) => setTimeout(resolve, 180));
  const multiUndo = await page.evaluate(() => window.__scene3d.measure().selectedParts);
  assert(multiUndo?.length === 3, `undo keeps the multi-part selection (${JSON.stringify(multiUndo)})`);

  // Align all three left edges.
  await page.click('[data-align="x-min"]');
  await new Promise((resolve) => setTimeout(resolve, 200));
  const alignAfter = await actorPartWorldBoxes(['arm', 'head', 'body']);
  const mins = ['arm', 'head', 'body'].map((part) => alignAfter[part].minX);
  assert(Math.max(...mins) - Math.min(...mins) < 1e-3,
    `part align x-min flushes edges (${JSON.stringify(alignAfter)})`);
  await page.screenshot({ path: join(OUT, 'part-multi-align.png'), timeout: 20_000 });
  await page.evaluate(() => window.__scene3d.undo());
  await new Promise((resolve) => setTimeout(resolve, 180));

  // Align the three parts' vertical centres too, exercising the y-axis path.
  await page.click('[data-align="y-center"]');
  await new Promise((resolve) => setTimeout(resolve, 200));
  const alignY = await actorPartWorldBoxes(['arm', 'head', 'body']);
  const cys = ['arm', 'head', 'body'].map((part) => alignY[part].cy);
  assert(Math.max(...cys) - Math.min(...cys) < 1e-3,
    `part align y-center flushes centres (${JSON.stringify(alignY)})`);
  await page.evaluate(() => window.__scene3d.undo());
  await new Promise((resolve) => setTimeout(resolve, 180));

  // Relative to: Last selected with a part anchor leaves the head fixed and
  // flushes the arm's right edge to the head's left edge.
  const armOnly = await partRowPoint('arm');
  await page.mouse.click(armOnly.x, armOnly.y);
  await new Promise((resolve) => setTimeout(resolve, 100));
  const headSecond = await partRowPoint('head');
  await page.keyboard.down('Shift');
  await page.mouse.click(headSecond.x, headSecond.y);
  await page.keyboard.up('Shift');
  await new Promise((resolve) => setTimeout(resolve, 120));
  await page.select('#align-relative', 'last');
  const anchorBefore = await actorPartWorldBoxes(['arm', 'head']);
  await page.click('[data-align-anchor="x-max-to-min"]');
  await new Promise((resolve) => setTimeout(resolve, 200));
  const anchorAfter = await actorPartWorldBoxes(['arm', 'head']);
  assert(Math.abs(anchorAfter.arm.maxX - anchorAfter.head.minX) < 1e-3
    && Math.abs(anchorAfter.head.minX - anchorBefore.head.minX) < 1e-3
    && Math.abs(anchorAfter.head.maxX - anchorBefore.head.maxX) < 1e-3,
  `part anchor align keeps the primary part fixed (${JSON.stringify({ before: anchorBefore, after: anchorAfter })})`);
  await page.evaluate(() => window.__scene3d.undo());
  await new Promise((resolve) => setTimeout(resolve, 160));
  await page.select('#align-relative', 'selection');

  // Pack three parts with per-axis spacing.
  await page.evaluate(() => {
    const editor = window.__scene3d;
    editor.selectPart('actor', 'arm');
    editor.selectPart('actor', 'head', true);
    editor.selectPart('actor', 'body', true);
  });
  await new Promise((resolve) => setTimeout(resolve, 130));
  await page.evaluate(() => {
    for (const axis of ['x', 'y', 'z']) {
      const input = document.getElementById(`overlap-${axis}`);
      input.value = '4';
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }
  });
  await page.click('#overlap-apply');
  await new Promise((resolve) => setTimeout(resolve, 220));
  const packed = await actorPartWorldBoxes(['arm', 'head', 'body']);
  const packedX = ['arm', 'head', 'body'].map((part) => packed[part]).sort((a, b) => a.minX - b.minX);
  assert(packedX[1].minX >= packedX[0].maxX + 4 - 1e-3
    && packedX[2].minX >= packedX[1].maxX + 4 - 1e-3,
  `part overlap packing separates AABBs with spacing (${JSON.stringify(packed)})`);
  await page.evaluate(() => window.__scene3d.undo());
  await new Promise((resolve) => setTimeout(resolve, 180));

  // Shared-pivot G moves arm and head together; R preserves their separation.
  const armMoveRow = await partRowPoint('arm');
  await page.mouse.click(armMoveRow.x, armMoveRow.y);
  await new Promise((resolve) => setTimeout(resolve, 90));
  const headMoveRow = await partRowPoint('head');
  await page.keyboard.down('Shift');
  await page.mouse.click(headMoveRow.x, headMoveRow.y);
  await page.keyboard.up('Shift');
  await new Promise((resolve) => setTimeout(resolve, 130));
  const armScreen = await page.evaluate(() => {
    const editor = window.__scene3d;
    const bounds = editor.partBounds('actor', 'arm');
    const canvas = document.getElementById('view');
    const rect = canvas.getBoundingClientRect();
    const region = editor.measure().region;
    return {
      x: rect.left + (region.x + bounds.centerScreen[0]) * rect.width / canvas.width,
      y: rect.top + (region.y + bounds.centerScreen[1]) * rect.height / canvas.height,
    };
  });
  const moveBefore = await actorPartWorldBoxes(['arm', 'head']);
  await page.mouse.move(armScreen.x, armScreen.y);
  await page.keyboard.press('g');
  await new Promise((resolve) => setTimeout(resolve, 50));
  await page.mouse.move(armScreen.x + 32, armScreen.y - 13, { steps: 4 });
  await new Promise((resolve) => setTimeout(resolve, 160));
  const multiHud = await page.evaluate(() => document.getElementById('modal-hud').textContent);
  await page.keyboard.press('Enter');
  await new Promise((resolve) => setTimeout(resolve, 240));
  const moveAfter = await actorPartWorldBoxes(['arm', 'head']);
  const armDx = moveAfter.arm.bounds[0] - moveBefore.arm.bounds[0];
  const armDy = moveAfter.arm.bounds[1] - moveBefore.arm.bounds[1];
  const headDx = moveAfter.head.bounds[0] - moveBefore.head.bounds[0];
  const headDy = moveAfter.head.bounds[1] - moveBefore.head.bounds[1];
  const moveState = await page.evaluate(() => ({
    transforms: window.__scene3d.measure().objects.find((object) => object.id === 'actor').partTransforms || {},
    parts: window.__scene3d.measure().selectedParts,
  }));
  assert(/^2 parts · Move/.test(multiHud)
    && Math.abs(armDx - headDx) < 1e-4 && Math.abs(armDy - headDy) < 1e-4
    && Math.hypot(armDx, armDy) > 1
    && Object.keys(moveState.transforms).sort().join(',') === 'arm,head'
    && moveState.parts?.length === 2,
  `multi-part G shares one delta (${JSON.stringify({ multiHud, armDx, armDy, headDx, headDy, moveState })})`);
  await page.screenshot({ path: join(OUT, 'part-multi-move.png'), timeout: 20_000 });
  await page.evaluate(() => window.__scene3d.undo());
  await new Promise((resolve) => setTimeout(resolve, 180));
  const separationBefore = Math.hypot(moveBefore.arm.cx - moveBefore.head.cx, moveBefore.arm.cy - moveBefore.head.cy);
  await page.mouse.move(armScreen.x, armScreen.y);
  await page.keyboard.press('r');
  await new Promise((resolve) => setTimeout(resolve, 50));
  await page.mouse.move(armScreen.x + 34, armScreen.y, { steps: 4 });
  await new Promise((resolve) => setTimeout(resolve, 150));
  await page.keyboard.press('Enter');
  await new Promise((resolve) => setTimeout(resolve, 230));
  const rotAfter = await actorPartWorldBoxes(['arm', 'head']);
  const separationAfter = Math.hypot(rotAfter.arm.cx - rotAfter.head.cx, rotAfter.arm.cy - rotAfter.head.cy);
  assert(Math.abs(separationAfter - separationBefore) < 0.05
    && Math.hypot(rotAfter.arm.cx - moveBefore.arm.cx, rotAfter.arm.cy - moveBefore.arm.cy) > 0.5,
  `multi-part R rotates about one pivot (${JSON.stringify({ separationBefore, separationAfter, moveBefore, rotAfter })})`);
  await page.evaluate(() => window.__scene3d.undo());
  await new Promise((resolve) => setTimeout(resolve, 180));

  // Restore whole-object selection and Select mode before the orbit tests.
  await page.mouse.click(selectButton.x, selectButton.y);
  await page.evaluate(async () => {
    document.querySelector('.object[data-id="actor"] .row-hit')?.click();
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });

  const orbitBefore = await page.evaluate(() => {
    const measured = window.__scene3d.measure();
    return {
      yaw: measured.view.yaw,
      pitch: measured.view.pitch,
      grid: Boolean(measured.gridDebug),
      axis: measured.axisDebug?.length || 0,
    };
  });
  await dragCanvas(page, 80, 24);
  const orbitAfter = await page.evaluate(() => {
    const measured = window.__scene3d.measure();
    return { yaw: measured.view.yaw, pitch: measured.view.pitch };
  });
  assert(orbitBefore.grid && orbitBefore.axis === 3,
    `orbit editor draws grid and axes (${JSON.stringify(orbitBefore)})`);
  assert(Math.abs(orbitAfter.yaw - orbitBefore.yaw) > 1 && Math.abs(orbitAfter.pitch - orbitBefore.pitch) > 0.5,
    `orbit drag moves camera (${JSON.stringify({ orbitBefore, orbitAfter })})`);

  // Pip's timeline state buttons switch the previewed clip/pose, and the graph
  // over time renders the selected clip's tracks.
  const timeline = await page.evaluate(async () => {
    const editor = window.__scene3d;
    editor.select('actor');
    document.getElementById('workbench-timeline').click();
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const labels = [...document.querySelectorAll('#timeline-state-switch .timeline-state-btn')]
      .map((button) => button.textContent);
    // Selecting a vector part row mirrors into the Timeline Part selector, and
    // clicking the object row clears the part selection again.
    const armPartRow = [...document.querySelectorAll('.vector-part, .vector-part-group')]
      .find((row) => row.dataset.objectId === 'actor' && row.dataset.part === 'arm');
    armPartRow?.querySelector('.row-hit')?.click();
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const partSync = {
      selectedPart: editor.measure().selectedPart?.part || null,
      dropdown: document.getElementById('timeline-part')?.value || '',
    };
    document.querySelector('.object[data-id="actor"] .row-hit')?.click();
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const readState = () => ({
      timeline: editor.timelineState(),
      pose: editor.measure().objects.find((object) => object.id === 'actor').displayMatrix,
    });
    const openedPlaying = editor.timelineState().playing;
    editor.pauseTimelinePreview();
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const clickState = async (name) => {
      const button = [...document.querySelectorAll('#timeline-state-switch .timeline-state-btn')]
        .find((entry) => entry.textContent === name);
      button?.click();
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      return readState();
    };
    const idle = await clickState('idle');
    const walk = await clickState('walk');
    const jump = await clickState('jump');
    const layout = editor.timelineGraphLayout();

    // Preview playback: clicking idle while jump is previewed cross-fades over
    // the jump -> idle transition's adjustable blend duration.
    editor.setTimelinePreviewPlaying(true);
    const transitionClick = [...document.querySelectorAll('#timeline-state-switch .timeline-state-btn')]
      .find((entry) => entry.textContent === 'idle');
    transitionClick?.click();
    const started = editor.timelineState();
    const startPose = editor.measure().objects.find((object) => object.id === 'actor').displayMatrix;
    const half = editor.advanceTimelinePreview(0.11);
    const halfPose = editor.measure().objects.find((object) => object.id === 'actor').displayMatrix;
    const finished = editor.advanceTimelinePreview(0.4);
    const endPose = editor.measure().objects.find((object) => object.id === 'actor').displayMatrix;
    editor.pauseTimelinePreview();

    const transitionRows = [...document.querySelectorAll('#timeline-states .timeline-transition-row')];
    const blendInput = transitionRows[0]?.querySelector('input[type="number"]');
    const blendBefore = editor.timelineState().machine.transitions[0].blend;
    blendInput.value = '0.35';
    blendInput.dispatchEvent(new Event('change', { bubbles: true }));
    const blendAfter = editor.timelineState().machine.transitions[0].blend;
    const defaultInput = document.querySelector('#timeline-states .blend-default');
    const defaultBefore = editor.timelineState().machine.defaultBlend;
    defaultInput.value = '0.15';
    defaultInput.dispatchEvent(new Event('change', { bubbles: true }));
    const defaultAfter = editor.timelineState().machine.defaultBlend;
    const restoredBlend = document.querySelector('#timeline-states .timeline-transition-row input[type="number"]');
    restoredBlend.value = '0.18';
    restoredBlend.dispatchEvent(new Event('change', { bubbles: true }));
    const restoredDefault = document.querySelector('#timeline-states .blend-default');
    restoredDefault.value = '0.2';
    restoredDefault.dispatchEvent(new Event('change', { bubbles: true }));

    return {
      labels,
      partSync,
      openedPlaying,
      idle: { clipId: idle.timeline.clipId, previewState: idle.timeline.previewState, time: idle.timeline.time, pose: idle.pose },
      walk: { clipId: walk.timeline.clipId, previewState: walk.timeline.previewState, time: walk.timeline.time, pose: walk.pose },
      jump: { clipId: jump.timeline.clipId, previewState: jump.timeline.previewState, time: jump.timeline.time, pose: jump.pose },
      transition: {
        fromClipId: started.transition?.fromClipId,
        toClipId: started.transition?.toClipId,
        duration: started.transition?.duration,
        halfWeight: half.transition?.weight,
        halfTransition: Boolean(half.transition),
        endClipId: finished.clipId,
        endTransition: finished.transition,
        poses: [startPose, halfPose, endPose],
      },
      controls: {
        rows: transitionRows.length,
        blendBefore,
        blendAfter,
        defaultBefore,
        defaultAfter,
      },
      tracks: layout?.rows?.length || 0,
    };
  });
  assert(timeline.labels.includes('idle') && timeline.labels.includes('walk') && timeline.labels.includes('jump'),
    `demo state buttons ${timeline.labels.join(',')}`);
  assert(timeline.openedPlaying === true, 'opening Timeline starts the preview playback');
  assert(timeline.partSync.selectedPart === 'arm' && timeline.partSync.dropdown === 'arm',
    `vector part selection syncs the Timeline Part selector (${JSON.stringify(timeline.partSync)})`);
  assert(timeline.idle.previewState === 'idle' && timeline.idle.clipId === 'idle',
    `demo idle state preview ${JSON.stringify(timeline.idle)}`);
  assert(timeline.walk.previewState === 'walk' && timeline.walk.clipId === 'walk',
    `demo walk state preview ${JSON.stringify(timeline.walk)}`);
  assert(timeline.jump.previewState === 'jump' && timeline.jump.clipId === 'jump',
    `demo jump state preview ${JSON.stringify(timeline.jump)}`);
  assert(timeline.idle.time > 0 && timeline.walk.time > 0 && timeline.jump.time > 0,
    'state previews choose a representative non-zero keyframe');
  assert(JSON.stringify(timeline.idle.pose) !== JSON.stringify(timeline.walk.pose)
    && JSON.stringify(timeline.walk.pose) !== JSON.stringify(timeline.jump.pose)
    && JSON.stringify(timeline.idle.pose) !== JSON.stringify(timeline.jump.pose),
  'switching demo state changes the previewed pose');
  assert(timeline.tracks >= 2, `demo timeline graph tracks ${timeline.tracks}`);
  assert(timeline.transition.fromClipId === 'jump' && timeline.transition.toClipId === 'idle'
    && Math.abs(timeline.transition.duration - 0.22) < 1e-6,
  `state preview transitions use the transition blend (${JSON.stringify(timeline.transition)})`);
  assert(timeline.transition.halfTransition && Math.abs(timeline.transition.halfWeight - 0.5) < 1e-6,
    `transition midpoint is half blended (${JSON.stringify(timeline.transition)})`);
  assert(timeline.transition.endTransition === null && timeline.transition.endClipId === 'idle',
    `transition completes into the target clip (${JSON.stringify(timeline.transition)})`);
  assert(JSON.stringify(timeline.transition.poses[0]) !== JSON.stringify(timeline.transition.poses[1])
    && JSON.stringify(timeline.transition.poses[1]) !== JSON.stringify(timeline.transition.poses[2]),
  'state transition interpolates intermediate world poses');
  assert(timeline.controls.rows >= 3 && timeline.controls.blendBefore === 0.18
    && timeline.controls.blendAfter === 0.35 && timeline.controls.defaultBefore === 0.2
    && timeline.controls.defaultAfter === 0.15,
  `adjustable transition controls ${JSON.stringify(timeline.controls)}`);
  await page.screenshot({ path: join(OUT, 'timeline.png'), timeout: 20_000 });

  // Closing the animation panel must not stop preview playback; the animation
  // keeps running in the normal scene view at full retained quality.
  const closedPreview = await page.evaluate(async () => {
    const editor = window.__scene3d;
    editor.setTimelinePreviewPlaying(true);
    await new Promise((resolve) => setTimeout(resolve, 90));
    const before = editor.timelineState().time;
    document.getElementById('workbench-close').click();
    await new Promise((resolve) => setTimeout(resolve, 420));
    const state = editor.timelineState();
    const measured = editor.measure();
    return {
      closed: !document.getElementById('workbench').classList.contains('open'),
      playing: state.playing,
      preview: Boolean(state.preview),
      before,
      after: state.time,
      retained: measured.render?.retained === true,
      partPlans: measured.renderer.gl?.partPlans || 0,
      partPlanBakes: measured.renderer.gl?.partPlanBakes || 0,
      partUpdates: measured.renderer.gl?.partUpdates || 0,
    };
  });
  assert(closedPreview.closed && closedPreview.playing && closedPreview.preview
    && closedPreview.after !== closedPreview.before
    && closedPreview.retained && closedPreview.partPlans > 0
    && closedPreview.partPlanBakes > 0,
  `animation preview keeps running after closing Timeline (${JSON.stringify(closedPreview)})`);
  // Reopen the Timeline for the keyframe editing checks below.
  await page.evaluate(async () => {
    document.getElementById('workbench-timeline').click();
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });

  // Selecting an arm keyframe draws a box around the arm part and its motion
  // trajectory; selecting the object scale track uses a corner trajectory.
  const armKeyPoint = await page.evaluate(async () => {
    const editor = window.__scene3d;
    const jumpButton = [...document.querySelectorAll('#timeline-state-switch .timeline-state-btn')]
      .find((entry) => entry.textContent === 'jump');
    jumpButton?.click();
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const layout = editor.timelineGraphLayout();
    const canvas = document.getElementById('timeline-canvas');
    const rect = canvas.getBoundingClientRect();
    const row = layout.rows[1];
    const point = row.keys.find((entry) => Math.abs(entry.time - 0.3) < 0.02 && entry.channel === 1)
      || row.keys.find((entry) => Math.abs(entry.time - 0.3) < 0.02);
    return { x: rect.left + point.x, y: rect.top + point.y };
  });
  await page.mouse.click(armKeyPoint.x, armKeyPoint.y);
  await new Promise((resolve) => setTimeout(resolve, 220));
  const armOverlay = await page.evaluate(() => {
    const measured = window.__scene3d.measure();
    const timeline = window.__scene3d.timelineState();
    return {
      selection: timeline.selection,
      overlay: measured.keyframeOverlay,
      actorPadding: measured.objects.find((object) => object.id === 'actor').animationPadding,
    };
  });
  await page.screenshot({ path: join(OUT, 'timeline-keyframe.png'), timeout: 20_000 });
  assert(armOverlay.selection?.part === 'arm' && armOverlay.selection.property === 'position'
    && Math.abs(armOverlay.selection.time - 0.3) < 0.02,
  `arm keyframe selected (${JSON.stringify(armOverlay.selection)})`);
  assert(armOverlay.overlay?.part === 'arm' && armOverlay.overlay.property === 'position'
    && armOverlay.overlay.boxSize[0] < 45 && armOverlay.overlay.boxSize[1] < 95
    && armOverlay.overlay.trajectory?.length > 20 && armOverlay.overlay.trajectory.points.length > 8,
  `arm keyframe part box and trajectory (${JSON.stringify(armOverlay.overlay)})`);
  assert(armOverlay.actorPadding.top > 1 && armOverlay.actorPadding.right > 1,
    `actor texture padding covers animated parts (${JSON.stringify(armOverlay.actorPadding)})`);

  const scaleKeyPoint = await page.evaluate(() => {
    const editor = window.__scene3d;
    const layout = editor.timelineGraphLayout();
    const canvas = document.getElementById('timeline-canvas');
    const rect = canvas.getBoundingClientRect();
    const row = layout.rows[0];
    const point = row.keys.find((entry) => Math.abs(entry.time - 0.3) < 0.02 && entry.channel === 1)
      || row.keys.find((entry) => Math.abs(entry.time - 0.3) < 0.02);
    return { x: rect.left + point.x, y: rect.top + point.y };
  });
  await page.mouse.click(scaleKeyPoint.x, scaleKeyPoint.y);
  await new Promise((resolve) => setTimeout(resolve, 220));
  const scaleOverlay = await page.evaluate(() => {
    const measured = window.__scene3d.measure();
    return { selection: window.__scene3d.timelineState().selection, overlay: measured.keyframeOverlay };
  });
  assert(scaleOverlay.selection?.part === null && scaleOverlay.overlay?.property === 'scale'
    && scaleOverlay.overlay.trajectory?.reference === 'corner'
    && scaleOverlay.overlay.trajectory.length > 4,
  `scale keyframe uses whole-object box and corner trajectory (${JSON.stringify(scaleOverlay)})`);

  // With Timeline preview paused, G on the selected arm writes part keyframes
  // (not authored partTransforms) and undo restores the original key.
  const armTarget = await page.evaluate(async () => {
    const editor = window.__scene3d;
    editor.pauseTimelinePreview();
    editor.setTimelineClip('jump');
    editor.setTimelineTime(0.3);
    const row = [...document.querySelectorAll('.vector-part')]
      .find((entry) => entry.dataset.objectId === 'actor' && entry.dataset.part === 'arm');
    row.scrollIntoView({ block: 'center' });
    row.querySelector('.row-hit').click();
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const bounds = editor.partBounds('actor', 'arm');
    const canvas = document.getElementById('view');
    const rect = canvas.getBoundingClientRect();
    const region = editor.measure().region;
    return {
      x: rect.left + (region.x + bounds.centerScreen[0]) * rect.width / canvas.width,
      y: rect.top + (region.y + bounds.centerScreen[1]) * rect.height / canvas.height,
    };
  });
  await page.mouse.move(armTarget.x, armTarget.y);
  await page.keyboard.press('g');
  await new Promise((resolve) => setTimeout(resolve, 60));
  await page.mouse.move(armTarget.x + 28, armTarget.y - 12, { steps: 4 });
  await new Promise((resolve) => setTimeout(resolve, 160));
  const partKeyHud = await page.evaluate(() => document.getElementById('modal-hud').textContent);
  await page.keyboard.press('Enter');
  await new Promise((resolve) => setTimeout(resolve, 260));
  const partKeyResult = await page.evaluate(() => {
    const editor = window.__scene3d;
    const actor = editor.measure().objects.find((object) => object.id === 'actor');
    const clip = editor.animations().find((entry) => entry.id === 'jump');
    const track = clip.tracks.find((entry) => entry.part === 'arm' && entry.property === 'position');
    const key = track?.keys.find((entry) => Math.abs(entry.time - 0.3) < 0.02);
    return {
      transforms: actor.partTransforms || {},
      key: key?.value || null,
      selection: editor.timelineState().selection,
    };
  });
  assert(/Key · arm · Move/.test(partKeyHud)
    && Object.keys(partKeyResult.transforms).length === 0
    && !partKeyResult.transforms?.arm
    && partKeyResult.key && (Math.abs(partKeyResult.key[0] - (-4)) > 1 || Math.abs(partKeyResult.key[1] - (-18)) > 1)
    && partKeyResult.selection?.part === 'arm' && partKeyResult.selection.property === 'position',
  `Timeline part G writes a part keyframe (${JSON.stringify({ partKeyHud, partKeyResult })})`);
  await page.keyboard.down('Control');
  await page.keyboard.press('z');
  await page.keyboard.up('Control');
  await new Promise((resolve) => setTimeout(resolve, 240));
  const partKeyUndo = await page.evaluate(() => {
    const clip = window.__scene3d.animations().find((entry) => entry.id === 'jump');
    const track = clip.tracks.find((entry) => entry.part === 'arm' && entry.property === 'position');
    const key = track?.keys.find((entry) => Math.abs(entry.time - 0.3) < 0.02);
    return key?.value || null;
  });
  assert(partKeyUndo && Math.abs(partKeyUndo[0] + 4) < 0.05 && Math.abs(partKeyUndo[1] + 18) < 0.05,
    `undo restores the timeline part key (${JSON.stringify(partKeyUndo)})`);

  // Adding a rotation key through the Timeline UI on a part that already has a
  // position track must rotate around the part's own centre, not orbit the SVG
  // origin and fly across the artwork.
  const pivotBefore = await page.evaluate(async () => {
    const editor = window.__scene3d;
    editor.pauseTimelinePreview();
    editor.setTimelineClip('jump');
    editor.setTimelineTime(0.3);
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const bounds = editor.partBounds('actor', 'arm');
    const partSelect = document.getElementById('timeline-part');
    partSelect.value = 'arm';
    partSelect.dispatchEvent(new Event('change', { bubbles: true }));
    const propertySelect = document.getElementById('timeline-property');
    propertySelect.value = 'rotation';
    propertySelect.dispatchEvent(new Event('change', { bubbles: true }));
    const [x, y, z] = ['timeline-value-x', 'timeline-value-y', 'timeline-value-z']
      .map((id) => document.getElementById(id));
    x.value = '0';
    y.value = '0';
    z.value = '49';
    x.dispatchEvent(new Event('input', { bubbles: true }));
    y.dispatchEvent(new Event('input', { bubbles: true }));
    z.dispatchEvent(new Event('input', { bubbles: true }));
    document.getElementById('timeline-add-key').click();
    await new Promise((resolve) => setTimeout(resolve, 220));
    return { bounds: bounds.user, center: bounds.centerScreen };
  });
  const pivotAfter = await page.evaluate(() => {
    const editor = window.__scene3d;
    const clip = editor.animations().find((entry) => entry.id === 'jump');
    const track = clip.tracks.find((entry) => entry.part === 'arm' && entry.property === 'rotation');
    const bounds = editor.partBounds('actor', 'arm');
    return {
      bounds: bounds.user,
      center: bounds.centerScreen,
      pivot: track?.pivot || null,
      key: track?.keys.find((entry) => Math.abs(entry.time - 0.3) < 0.02)?.value || null,
      position: editor.animations().find((entry) => entry.id === 'jump').tracks
        .find((entry) => entry.part === 'arm' && entry.property === 'position')
        ?.keys.find((entry) => Math.abs(entry.time - 0.3) < 0.02)?.value || null,
    };
  });
  const pivotShift = Math.hypot(
    pivotAfter.bounds[0] + pivotAfter.bounds[2] - pivotBefore.bounds[0] - pivotBefore.bounds[2],
    pivotAfter.bounds[1] + pivotAfter.bounds[3] - pivotBefore.bounds[1] - pivotBefore.bounds[3],
  ) / 2;
  assert(pivotAfter.pivot && Math.abs(pivotAfter.pivot[0] - 31.5) < 0.05
    && Math.abs(pivotAfter.pivot[1] - 25.25) < 0.05
    && Math.abs(pivotAfter.key?.[2] - 49) < 0.01
    && pivotShift < 6,
  `part rotation key uses the part centre without flying off (${JSON.stringify({ pivotBefore, pivotAfter, pivotShift })})`);
  const savedRotationPivot = await page.evaluate(async () => {
    const doc = await window.__scene3d.sceneJSON();
    const clip = (doc.animations || []).find((entry) => entry.id === 'jump');
    const track = clip?.tracks.find((entry) => entry.part === 'arm' && entry.property === 'rotation');
    return track?.pivot || null;
  });
  assert(JSON.stringify(savedRotationPivot) === JSON.stringify([31.5, 25.25]),
    `scene.json stores the part rotation pivot (${JSON.stringify(savedRotationPivot)})`);
  await page.evaluate(() => window.__scene3d.undo());
  await new Promise((resolve) => setTimeout(resolve, 180));
  const rotationUndone = await page.evaluate(() => {
    const clip = window.__scene3d.animations().find((entry) => entry.id === 'jump');
    return clip.tracks.some((entry) => entry.part === 'arm' && entry.property === 'rotation');
  });
  assert(!rotationUndone, 'undo removes the added part rotation track');

  // Orbiting the pointer around the part pivot three times must keep
  // accumulating instead of flipping at the top, and keyframe recording stores
  // three complete rotations (~1080 degrees) at the playhead.
  const circlePivot = await page.evaluate(async () => {
    const editor = window.__scene3d;
    editor.pauseTimelinePreview();
    editor.setTimelineClip('jump');
    editor.setTimelineTime(0.3);
    editor.previewAnimation('jump', 0.3);
    editor.selectPart('actor', 'arm');
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const bounds = editor.partBounds('actor', 'arm');
    const measured = editor.measure();
    const canvas = document.getElementById('view');
    const rect = canvas.getBoundingClientRect();
    const region = measured.region;
    return {
      x: rect.left + (region.x + bounds.centerScreen[0]) * rect.width / canvas.width,
      y: rect.top + (region.y + bounds.centerScreen[1]) * rect.height / canvas.height,
    };
  });
  const circleRadius = 38;
  await page.mouse.move(circlePivot.x + circleRadius, circlePivot.y);
  await page.keyboard.press('r');
  await new Promise((resolve) => setTimeout(resolve, 55));
  const circleSteps = 16;
  const circleLoops = 3;
  for (let index = 1; index <= circleSteps * circleLoops; index++) {
    const angle = (index / circleSteps) * Math.PI * 2;
    await page.mouse.move(
      circlePivot.x + circleRadius * Math.cos(angle),
      circlePivot.y + circleRadius * Math.sin(angle),
    );
  }
  await new Promise((resolve) => setTimeout(resolve, 120));
  const circleHud = await page.evaluate(() => document.getElementById('modal-hud').textContent);
  await page.keyboard.press('Enter');
  await new Promise((resolve) => setTimeout(resolve, 260));
  const circleKey = await page.evaluate(() => {
    const editor = window.__scene3d;
    const clip = editor.animations().find((entry) => entry.id === 'jump');
    const rotation = clip.tracks.find((entry) => entry.part === 'arm' && entry.property === 'rotation');
    const position = clip.tracks.find((entry) => entry.part === 'arm' && entry.property === 'position');
    return {
      rotation: rotation?.keys.find((entry) => Math.abs(entry.time - 0.3) < 0.02)?.value || null,
      position: position?.keys.find((entry) => Math.abs(entry.time - 0.3) < 0.02)?.value || null,
      selection: editor.timelineState().selection,
    };
  });
  assert(/Key · arm · Rotate/.test(circleHud)
    && /-?1080°/.test(circleHud)
    && circleKey.rotation && Math.abs(circleKey.rotation[2] - 1080) < 2
    && circleKey.position && Math.abs(circleKey.position[0] + 4) < 0.05
    && Math.abs(circleKey.position[1] + 18) < 0.05
    && circleKey.selection?.part === 'arm' && circleKey.selection.property === 'rotation',
  `three pointer orbits record three complete rotations (${JSON.stringify({ circleHud, circleKey })})`);
  await page.screenshot({ path: join(OUT, 'rotation-three-turns.png'), timeout: 20_000 });
  await page.evaluate(() => window.__scene3d.undo());
  await new Promise((resolve) => setTimeout(resolve, 180));
  const circleUndone = await page.evaluate(() => {
    const clip = window.__scene3d.animations().find((entry) => entry.id === 'jump');
    return clip.tracks.some((entry) => entry.part === 'arm' && entry.property === 'rotation');
  });
  assert(!circleUndone, 'undo removes the multi-turn part rotation key');

  // The same unwrapped orbit works for a whole-object Z rotation keyframe.
  const objectPivot = await page.evaluate(async () => {
    const editor = window.__scene3d;
    editor.pauseTimelinePreview();
    editor.setTimelineClip('jump');
    editor.setTimelineTime(0.3);
    editor.previewAnimation('jump', 0.3);
    editor.select('actor');
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const measured = editor.measure();
    const actor = measured.objects.find((object) => object.id === 'actor');
    const matrix = actor.displayMatrix;
    const projected = editor.project(matrix[12], matrix[13], matrix[14]);
    const canvas = document.getElementById('view');
    const rect = canvas.getBoundingClientRect();
    const region = measured.region;
    return {
      x: rect.left + (region.x + projected[0]) * rect.width / canvas.width,
      y: rect.top + (region.y + projected[1]) * rect.height / canvas.height,
    };
  });
  await page.mouse.move(objectPivot.x + circleRadius, objectPivot.y);
  await page.keyboard.press('r');
  await new Promise((resolve) => setTimeout(resolve, 55));
  await page.keyboard.press('z');
  await new Promise((resolve) => setTimeout(resolve, 35));
  for (let index = 1; index <= circleSteps * 2; index++) {
    const angle = (index / circleSteps) * Math.PI * 2;
    await page.mouse.move(
      objectPivot.x + circleRadius * Math.cos(angle),
      objectPivot.y + circleRadius * Math.sin(angle),
    );
  }
  await new Promise((resolve) => setTimeout(resolve, 110));
  const objectCircleHud = await page.evaluate(() => document.getElementById('modal-hud').textContent);
  await page.keyboard.press('Enter');
  await new Promise((resolve) => setTimeout(resolve, 240));
  const objectCircleKey = await page.evaluate(() => {
    const clip = window.__scene3d.animations().find((entry) => entry.id === 'jump');
    const rotation = clip.tracks.find((entry) => entry.target === 'actor'
      && !entry.part && entry.property === 'rotation');
    return rotation?.keys.find((entry) => Math.abs(entry.time - 0.3) < 0.02)?.value || null;
  });
  assert(/Key · Rotate Z/.test(objectCircleHud) && /-?720°/.test(objectCircleHud)
    && objectCircleKey && Math.abs(Math.abs(objectCircleKey[2]) - 720) < 2,
  `object Z orbit records two complete turns (${JSON.stringify({ objectCircleHud, objectCircleKey })})`);
  await page.evaluate(() => window.__scene3d.undo());
  await new Promise((resolve) => setTimeout(resolve, 160));

  const playPage = await browser.newPage();
  await playPage.setViewport({ width: 1280, height: 800 });
  playPage.on('pageerror', (error) => errors.push(String(error?.stack || error)));
  playPage.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
  await playPage.setRequestInterception(true);
  playPage.on('request', async (request) => {
    const url = new URL(request.url());
    if (url.hostname !== 'localhost') return request.abort();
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
  await playPage.goto('http://localhost/app/scene.html?demo=slice&play=1', { waitUntil: 'load', timeout: 30_000 });
  await playPage.waitForFunction(
    'window.__demoPlayReady === true || window.__demoPlayError || window.__demoSceneError || window.__viewerError',
    { timeout: 30_000 },
  );
  await new Promise((resolve) => setTimeout(resolve, 1600));
  await playPage.screenshot({ path: join(OUT, 'demo-play-start.png'), timeout: 20_000 });

  // Normal click selection works while Play is running, and the selection
  // outline stays visible above the retained scene.
  const actorPoint = await playPage.evaluate(() => {
    const editor = window.__scene3d;
    const measured = editor.measure();
    const actor = measured.objects.find((object) => object.id === 'actor');
    const matrix = actor.displayMatrix;
    const pixel = editor.project(matrix[12], matrix[13], matrix[14]);
    const canvas = document.getElementById('view');
    const rect = canvas.getBoundingClientRect();
    const region = measured.region;
    const sx = rect.width / Math.max(1, canvas.width);
    const sy = rect.height / Math.max(1, canvas.height);
    return {
      x: rect.left + (region.x + pixel[0]) * sx,
      y: rect.top + (region.y + pixel[1]) * sy,
    };
  });
  await playPage.evaluate(() => window.__scene3d.select(null));
  await playPage.mouse.click(actorPoint.x, actorPoint.y);
  await new Promise((resolve) => setTimeout(resolve, 200));
  const playSelection = await playPage.evaluate(() => {
    const measured = window.__scene3d.measure();
    return {
      selected: measured.selected,
      active: measured.play?.active === true,
      overlays: !document.getElementById('overlay-view').hidden || Boolean(measured.render?.retained) === false,
    };
  });
  assert(playSelection.active && playSelection.selected?.kind === 'object' && playSelection.selected.id === 'actor',
    `clicking Pip during Play selects it (${JSON.stringify(playSelection)})`);
  await playPage.screenshot({ path: join(OUT, 'demo-play-selected.png'), timeout: 20_000 });

  const playNavBefore = await playPage.evaluate(() => {
    const measured = window.__scene3d.measure();
    return {
      mode: measured.mode,
      active: measured.play?.active === true,
      camera: measured.camera.matrix,
      grid: Boolean(measured.gridDebug),
      axis: measured.axisDebug?.length || 0,
    };
  });
  await dragCanvas(playPage, 70, 18);
  const playNavCamera = await playPage.evaluate(() => {
    const measured = window.__scene3d.measure();
    return { camera: measured.camera.matrix };
  });
  assert(playNavBefore.active && playNavBefore.mode === 'camera',
    `Play starts in camera view (${JSON.stringify(playNavBefore)})`);
  assert(playNavBefore.grid && playNavBefore.axis === 3,
    `camera view draws grid and axes (${JSON.stringify(playNavBefore)})`);
  assert(playNavBefore.camera.some((value, index) => Math.abs(value - playNavCamera.camera[index]) > 1e-5),
    'camera drag moves the scene camera during Play');
  await playPage.click('#view-mode button[data-view="orbit"]');
  await new Promise((resolve) => setTimeout(resolve, 150));
  const playOrbitBefore = await playPage.evaluate(() => {
    const measured = window.__scene3d.measure();
    return {
      yaw: measured.view.yaw,
      pitch: measured.view.pitch,
      grid: Boolean(measured.gridDebug),
      axis: measured.axisDebug?.length || 0,
    };
  });
  await dragCanvas(playPage, -65, 22);
  const playOrbitAfter = await playPage.evaluate(() => {
    const measured = window.__scene3d.measure();
    return { yaw: measured.view.yaw, pitch: measured.view.pitch };
  });
  assert(playOrbitBefore.grid && playOrbitBefore.axis === 3,
    `orbit view draws grid and axes during Play (${JSON.stringify(playOrbitBefore)})`);
  assert(Math.abs(playOrbitAfter.yaw - playOrbitBefore.yaw) > 1
    && Math.abs(playOrbitAfter.pitch - playOrbitBefore.pitch) > 0.5,
  `orbit drag moves camera during Play (${JSON.stringify({ playOrbitBefore, playOrbitAfter })})`);
  await playPage.click('#view-mode button[data-view="camera"]');
  await new Promise((resolve) => setTimeout(resolve, 100));
  const play = await playPage.evaluate(async () => {
    const editor = window.__scene3d;
    const fpsText = document.getElementById('fps-meter')?.textContent || '';
    const measured = editor.measure();
    const ready = {
      demoPlayReady: Boolean(window.__demoPlayReady),
      error: window.__demoPlayError || window.__demoSceneError || window.__viewerError || null,
      retained: measured.render?.retained === true,
      glReason: measured.renderer.glReason || null,
      partUpdates: measured.renderer.gl?.partUpdates || 0,
      partPlans: measured.renderer.gl?.partPlans || 0,
      partPlanBakes: measured.renderer.gl?.partPlanBakes || 0,
    };
    const overlays = {
      axis: editor.measure().axisDebug?.length || 0,
      grid: Boolean(editor.measure().gridDebug),
    };
    editor.pausePlay();
    editor.setPlayInput([]);
    editor.playAdvance(30);
    const landed = editor.playState().player;
    editor.setPlayInput(['KeyA']);
    editor.playAdvance(70);
    const blocked = editor.playState().player;
    editor.setPlayInput(['KeyA', 'Space']);
    editor.playAdvance(1);
    editor.setPlayInput(['KeyA']);
    editor.playAdvance(45);
    const state = editor.playState();
    const status = document.getElementById('play-status')?.textContent || '';
    return { ready, overlays, fpsText, landed, blocked, level: state.level, player: state.player, status };
  });
  assert(play.ready.demoPlayReady && !play.ready.error, `auto-play ready (${JSON.stringify(play.ready)})`);
  assert(play.ready.retained && !play.ready.glReason, `Play uses retained WebGL2 (${JSON.stringify(play.ready)})`);
  assert(play.ready.partUpdates > 0 || play.ready.partPlans > 0,
    `Play animates Pip on the retained path (${JSON.stringify({ updates: play.ready.partUpdates, plans: play.ready.partPlans, bakes: play.ready.partPlanBakes })})`);
  assert(parseFloat(play.fpsText) >= 30, `auto-play FPS meter reads ${play.fpsText}`);
  assert(play.overlays.axis === 3 && play.overlays.grid,
    `Play camera view draws grid and three axes (${JSON.stringify(play.overlays)})`);
  assert(near(play.landed.y, 22), `browser player settles (${play.landed.y})`);
  assert(play.blocked.x > 25 && play.blocked.x < 34, `browser railing blocks (${play.blocked.x})`);
  assert(play.level === 'second', `browser loading zone swaps level (${play.level})`);
  assert(/second/.test(play.status), `play status shows level (${play.status})`);
  await playPage.screenshot({ path: join(OUT, 'demo-play.png'), timeout: 20_000 });

  // Opening Timeline while Play runs auto-pauses and state pills preview the
  // paused world, even during the second level.
  const playTimeline = await playPage.evaluate(async () => {
    const editor = window.__scene3d;
    editor.select('actor');
    await editor.play();
    await new Promise((resolve) => setTimeout(resolve, 140));
    const running = editor.measure().play;
    document.getElementById('workbench-timeline').click();
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const opened = editor.measure().play;
    const status = document.getElementById('play-status')?.textContent || '';
    const openedPlaying = editor.timelineState().playing;
    editor.pauseTimelinePreview();
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const clickState = async (name) => {
      const button = [...document.querySelectorAll('#timeline-state-switch .timeline-state-btn')]
        .find((entry) => entry.textContent === name);
      button?.click();
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      return {
        timeline: editor.timelineState(),
        pose: editor.measure().objects.find((object) => object.id === 'actor').displayMatrix,
      };
    };
    const idle = await clickState('idle');
    const walk = await clickState('walk');
    // Animated transition while Play stays paused with Timeline open.
    editor.setTimelinePreviewPlaying(true);
    const jumpButton = [...document.querySelectorAll('#timeline-state-switch .timeline-state-btn')]
      .find((entry) => entry.textContent === 'jump');
    jumpButton?.click();
    const started = editor.timelineState();
    const startPose = editor.measure().objects.find((object) => object.id === 'actor').displayMatrix;
    const half = editor.advanceTimelinePreview(0.09);
    const halfPose = editor.measure().objects.find((object) => object.id === 'actor').displayMatrix;
    const finished = editor.advanceTimelinePreview(0.35);
    const endPose = editor.measure().objects.find((object) => object.id === 'actor').displayMatrix;
    editor.pauseTimelinePreview();
    return {
      running,
      opened,
      status,
      openedPlaying,
      idle: { clipId: idle.timeline.clipId, previewState: idle.timeline.previewState, time: idle.timeline.time, pose: idle.pose },
      walk: { clipId: walk.timeline.clipId, previewState: walk.timeline.previewState, time: walk.timeline.time, pose: walk.pose },
      transition: {
        fromClipId: started.transition?.fromClipId,
        toClipId: started.transition?.toClipId,
        duration: started.transition?.duration,
        halfWeight: half.transition?.weight,
        endClipId: finished.clipId,
        endTransition: finished.transition,
        poses: [startPose, halfPose, endPose],
      },
    };
  });
  assert(playTimeline.running.active && !playTimeline.running.paused,
    `Play can resume before opening Timeline (${JSON.stringify(playTimeline.running)})`);
  assert(playTimeline.opened.active && playTimeline.opened.paused && /Paused/.test(playTimeline.status),
    `opening Timeline auto-pauses Play (${JSON.stringify({ play: playTimeline.opened, status: playTimeline.status })})`);
  assert(playTimeline.idle.clipId === 'idle' && playTimeline.walk.clipId === 'walk'
    && playTimeline.walk.previewState === 'walk',
  `Play-paused state preview switches clips (${JSON.stringify({ idle: playTimeline.idle, walk: playTimeline.walk })})`);
  assert(JSON.stringify(playTimeline.idle.pose) !== JSON.stringify(playTimeline.walk.pose),
    'state preview changes the paused Play world pose');
  assert(playTimeline.openedPlaying === true, 'opening Timeline during paused Play starts preview playback');
  assert(playTimeline.transition.fromClipId === 'walk' && playTimeline.transition.toClipId === 'jump'
    && Math.abs(playTimeline.transition.duration - 0.18) < 1e-6,
  `paused Play transition uses the walk -> jump blend (${JSON.stringify(playTimeline.transition)})`);
  assert(Math.abs(playTimeline.transition.halfWeight - 0.5) < 1e-6
    && playTimeline.transition.endTransition === null && playTimeline.transition.endClipId === 'jump'
    && JSON.stringify(playTimeline.transition.poses[0]) !== JSON.stringify(playTimeline.transition.poses[1])
    && JSON.stringify(playTimeline.transition.poses[1]) !== JSON.stringify(playTimeline.transition.poses[2]),
  `paused Play transition interpolates and completes (${JSON.stringify(playTimeline.transition)})`);

  // A scene with one clip (or a single-state state machine) starts animating by
  // default on load even when the Timeline panel has never been opened.
  await page.bringToFront();
  await new Promise((resolve) => setTimeout(resolve, 80));
  const autoPreview = await page.evaluate(async () => {
    const editor = window.__scene3d;
    if (document.getElementById('workbench').classList.contains('open')) {
      document.getElementById('workbench-close').click();
    }
    await new Promise((resolve) => setTimeout(resolve, 80));
    const snapshot = await editor.sceneSnapshot();
    const idleClip = snapshot.doc.animations.find((clip) => clip.id === 'idle');
    snapshot.doc.animations = [idleClip];
    snapshot.doc.stateMachines = [];
    await editor.loadSceneSnapshot(snapshot);
    await new Promise((resolve) => setTimeout(resolve, 380));
    const singleClip = editor.timelineState();
    const singleMeasure = editor.measure();
    const single = {
      playing: singleClip.playing,
      preview: Boolean(singleClip.preview),
      clipId: singleClip.clipId,
      time: singleClip.time,
      partPlans: singleMeasure.renderer.gl?.partPlans || 0,
      retained: singleMeasure.render?.retained === true,
    };
    const snapshot2 = await editor.sceneSnapshot();
    snapshot2.doc.animations = [idleClip];
    snapshot2.doc.stateMachines = [{
      id: 'sm-single',
      name: 'Single',
      objectId: 'actor',
      defaultState: 'idle',
      defaultBlend: 0.2,
      parameters: [],
      states: [{ name: 'idle', clip: 'idle', speed: 1, loop: true }],
      transitions: [],
    }];
    await editor.loadSceneSnapshot(snapshot2);
    await new Promise((resolve) => setTimeout(resolve, 380));
    const machineState = editor.timelineState();
    const machine = {
      playing: machineState.playing,
      previewState: machineState.previewState,
      clipId: machineState.clipId,
      time: machineState.time,
      preview: Boolean(machineState.preview),
    };
    return { single, machine, workbenchOpen: document.getElementById('workbench').classList.contains('open') };
  });
  assert(!autoPreview.workbenchOpen && autoPreview.single.playing && autoPreview.single.preview
    && autoPreview.single.clipId === 'idle' && autoPreview.single.time > 0
    && autoPreview.single.retained && autoPreview.single.partPlans > 0,
  `single-clip scene auto-plays after load (${JSON.stringify(autoPreview.single)})`);
  assert(autoPreview.machine.playing && autoPreview.machine.preview
    && autoPreview.machine.previewState === 'idle' && autoPreview.machine.clipId === 'idle'
    && autoPreview.machine.time > 0,
  `single-state machine auto-plays after load (${JSON.stringify(autoPreview.machine)})`);

  // Viewing/editing a complex SVG animation must keep the full projected
  // texture bucket (not the old low-resolution adaptive preview) while
  // scrubbing changes only quad models, never re-rasterising the CPU texture.
  const planQuality = await page.evaluate(async () => {
    const editor = window.__scene3d;
    if (document.getElementById('workbench').classList.contains('open')) {
      document.getElementById('workbench-close').click();
    }
    for (const object of editor.measure().objects) editor.remove(object.id);
    const logo = await editor.addDocument('user/1796378247323-Deepsandlogo.svg');
    editor.select(logo.id);
    editor.home();
    editor.setRendererMode('webgl2');
    await new Promise((resolve) => setTimeout(resolve, 420));
    const baseline = editor.measure();
    editor.upsertAnimation({
      id: 'plan-quality',
      name: 'Plan quality',
      duration: 1,
      loop: true,
      tracks: [
        {
          target: logo.id,
          part: 'rect3',
          property: 'position',
          keys: [
            { time: 0, value: [0, 0, 0], easing: 'easeInOut' },
            { time: 0.5, value: [4, -5, 0], easing: 'easeInOut' },
            { time: 1, value: [0, 0, 0], easing: 'linear' },
          ],
        },
        {
          target: logo.id,
          part: 'rect3',
          property: 'rotation',
          keys: [
            { time: 0, value: [0, 0, 0], easing: 'easeInOut' },
            { time: 0.5, value: [0, 0, 35], easing: 'easeInOut' },
            { time: 1, value: [0, 0, 0], easing: 'linear' },
          ],
        },
      ],
    });
    editor.setTimelineClip('plan-quality');
    editor.previewAnimation('plan-quality', 0.1);
    await new Promise((resolve) => setTimeout(resolve, 420));
    const first = editor.measure();
    for (const time of [0.2, 0.35, 0.5, 0.65, 0.8]) {
      editor.previewAnimation('plan-quality', time);
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    }
    const second = editor.measure();
    return {
      id: logo.id,
      baseline: {
        partPlans: baseline.renderer.gl?.partPlans || 0,
        partPlanBakes: baseline.renderer.gl?.partPlanBakes || 0,
      },
      first: {
        retained: first.render?.retained === true,
        partPlans: first.renderer.gl?.partPlans || 0,
        partPlanBakes: first.renderer.gl?.partPlanBakes || 0,
        partPlanBucket: first.renderer.gl?.partPlanBucket || 0,
        partUpdates: first.renderer.gl?.partUpdates || 0,
      },
      second: {
        partPlans: second.renderer.gl?.partPlans || 0,
        partPlanBakes: second.renderer.gl?.partPlanBakes || 0,
        partPlanBucket: second.renderer.gl?.partPlanBucket || 0,
        partUpdates: second.renderer.gl?.partUpdates || 0,
        draws: second.render?.draws || 0,
      },
    };
  });
  assert(planQuality.first.retained
    && planQuality.first.partPlans > planQuality.baseline.partPlans
    && planQuality.first.partPlanBakes - planQuality.baseline.partPlanBakes >= 3
    && planQuality.first.partPlanBucket >= 384
    && planQuality.second.partPlanBakes === planQuality.first.partPlanBakes
    && planQuality.second.partPlans === planQuality.first.partPlans
    && planQuality.second.partUpdates === planQuality.first.partUpdates,
  `animated logo scrub keeps the full texture bucket without per-frame re-raster (${JSON.stringify(planQuality)})`);

  // The Edit pencil tool outside the animation view uses the same retained
  // full-resolution layer plan: dragging a part stays crisp and does not
  // re-rasterise the SVG texture through the low-resolution preview bucket.
  await page.bringToFront();
  const editStart = await page.evaluate(async () => {
    const editor = window.__scene3d;
    if (document.getElementById('workbench').classList.contains('open')) {
      document.getElementById('workbench-close').click();
    }
    editor.clearAnimationPreview();
    for (const object of editor.measure().objects) editor.remove(object.id);
    const logo = await editor.addDocument('user/1796378247323-Deepsandlogo.svg');
    editor.select(logo.id);
    editor.home();
    editor.setRendererMode('webgl2');
    await new Promise((resolve) => setTimeout(resolve, 380));
    const baseline = editor.measure();
    editor.selectPart(logo.id, 'rect3');
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const bounds = editor.partBounds(logo.id, 'rect3');
    const canvas = document.getElementById('view');
    const rect = canvas.getBoundingClientRect();
    const region = editor.measure().region;
    const measured = editor.measure();
    return {
      logoId: logo.id,
      x: rect.left + (region.x + bounds.centerScreen[0]) * rect.width / canvas.width,
      y: rect.top + (region.y + bounds.centerScreen[1]) * rect.height / canvas.height,
      baselinePlans: baseline.renderer.gl?.partPlans || 0,
      baselineBakes: baseline.renderer.gl?.partPlanBakes || 0,
      partPlans: measured.renderer.gl?.partPlans || 0,
      partPlanBakes: measured.renderer.gl?.partPlanBakes || 0,
      partUpdates: measured.renderer.gl?.partUpdates || 0,
    };
  });
  await page.mouse.move(editStart.x, editStart.y);
  await page.keyboard.press('g');
  await new Promise((resolve) => setTimeout(resolve, 50));
  await page.mouse.move(editStart.x + 28, editStart.y - 12, { steps: 6 });
  await new Promise((resolve) => setTimeout(resolve, 180));
  const editDuring = await page.evaluate(() => {
    const measured = window.__scene3d.measure();
    return {
      hud: document.getElementById('modal-hud').textContent,
      retained: measured.render?.retained === true,
      partPlans: measured.renderer.gl?.partPlans || 0,
      partPlanBakes: measured.renderer.gl?.partPlanBakes || 0,
      partPlanBucket: measured.renderer.gl?.partPlanBucket || 0,
      partUpdates: measured.renderer.gl?.partUpdates || 0,
    };
  });
  await page.screenshot({ path: join(OUT, 'edit-tool-full-quality.png'), timeout: 20_000 });
  await page.keyboard.press('Enter');
  await new Promise((resolve) => setTimeout(resolve, 220));
  const editAfter = await page.evaluate((id) => {
    const measured = window.__scene3d.measure();
    const object = measured.objects.find((entry) => entry.id === id);
    return {
      retained: measured.render?.retained === true,
      partPlans: measured.renderer.gl?.partPlans || 0,
      partPlanBakes: measured.renderer.gl?.partPlanBakes || 0,
      partPlanBucket: measured.renderer.gl?.partPlanBucket || 0,
      partUpdates: measured.renderer.gl?.partUpdates || 0,
      transforms: object?.partTransforms || {},
    };
  }, editStart.logoId);
  assert(/rect3 · Move/.test(editDuring.hud) && editDuring.retained
    // Selecting the part in Edit mode pre-warms the plan before R/G/S starts,
    // so the drag itself performs zero bakes and matches the animation pane.
    && editStart.partPlans > editStart.baselinePlans
    && editStart.partPlanBakes - editStart.baselineBakes >= 3
    && editDuring.partPlans === editStart.partPlans
    && editDuring.partPlanBakes === editStart.partPlanBakes
    && editDuring.partPlanBucket >= 384
    && editDuring.partUpdates === editStart.partUpdates
    && editAfter.retained && editAfter.partUpdates === editStart.partUpdates
    && editAfter.partPlans === editDuring.partPlans
    && editAfter.partPlanBakes === editDuring.partPlanBakes
    && Array.isArray(editAfter.transforms.rect3),
  `Edit-tool part drag keeps full resolution via retained layers (${JSON.stringify({ editStart, editDuring, editAfter })})`);
  // A rotation in the same Edit-tool context must reuse the pre-warmed plan
  // exactly like a rotation in the animation pane (no first-move bake hitch).
  const rotatePivot = await page.evaluate((id) => {
    const editor = window.__scene3d;
    const bounds = editor.partBounds(id, 'rect3');
    const measured = editor.measure();
    const canvas = document.getElementById('view');
    const rect = canvas.getBoundingClientRect();
    const region = measured.region;
    return {
      x: rect.left + (region.x + bounds.centerScreen[0]) * rect.width / canvas.width,
      y: rect.top + (region.y + bounds.centerScreen[1]) * rect.height / canvas.height,
    };
  }, editStart.logoId);
  const rotateRadius = 38;
  await page.mouse.move(rotatePivot.x + rotateRadius, rotatePivot.y);
  await page.keyboard.press('r');
  await new Promise((resolve) => setTimeout(resolve, 45));
  for (let index = 1; index <= 16; index++) {
    const angle = (index / 16) * Math.PI * 2;
    await page.mouse.move(
      rotatePivot.x + rotateRadius * Math.cos(angle),
      rotatePivot.y + rotateRadius * Math.sin(angle),
    );
  }
  await new Promise((resolve) => setTimeout(resolve, 120));
  const editRotate = await page.evaluate(() => {
    const measured = window.__scene3d.measure();
    return {
      hud: document.getElementById('modal-hud').textContent,
      retained: measured.render?.retained === true,
      partPlans: measured.renderer.gl?.partPlans || 0,
      partPlanBakes: measured.renderer.gl?.partPlanBakes || 0,
      partUpdates: measured.renderer.gl?.partUpdates || 0,
    };
  });
  await page.keyboard.press('Escape');
  await new Promise((resolve) => setTimeout(resolve, 140));
  assert(/rect3 · Rotate/.test(editRotate.hud) && editRotate.retained
    && editRotate.partPlans === editAfter.partPlans
    && editRotate.partPlanBakes === editAfter.partPlanBakes
    && editRotate.partUpdates === editAfter.partUpdates,
  `Edit-tool rotation reuses the pre-warmed plan with zero bakes (${JSON.stringify({ editAfter, editRotate })})`);
  // Scaling up must also stay on the pre-warmed budget during the drag; the
  // larger budget is baked once after confirm instead of every quantize step.
  await page.mouse.move(rotatePivot.x + rotateRadius, rotatePivot.y);
  await page.keyboard.press('s');
  await new Promise((resolve) => setTimeout(resolve, 45));
  await page.mouse.move(rotatePivot.x + rotateRadius + 80, rotatePivot.y - 20, { steps: 6 });
  await new Promise((resolve) => setTimeout(resolve, 140));
  const editScale = await page.evaluate(() => {
    const measured = window.__scene3d.measure();
    return {
      hud: document.getElementById('modal-hud').textContent,
      retained: measured.render?.retained === true,
      partPlans: measured.renderer.gl?.partPlans || 0,
      partPlanBakes: measured.renderer.gl?.partPlanBakes || 0,
      partUpdates: measured.renderer.gl?.partUpdates || 0,
    };
  });
  await page.keyboard.press('Enter');
  await new Promise((resolve) => setTimeout(resolve, 260));
  const editScaleAfter = await page.evaluate((id) => {
    const measured = window.__scene3d.measure();
    const object = measured.objects.find((entry) => entry.id === id);
    const matrix = object?.partTransforms?.rect3 || null;
    return {
      retained: measured.render?.retained === true,
      partPlans: measured.renderer.gl?.partPlans || 0,
      partPlanBakes: measured.renderer.gl?.partPlanBakes || 0,
      partUpdates: measured.renderer.gl?.partUpdates || 0,
      scale: matrix ? Math.max(Math.hypot(matrix[0], matrix[1]), Math.hypot(matrix[2], matrix[3])) : 0,
    };
  }, editStart.logoId);
  assert(/rect3 · Scale/.test(editScale.hud) && editScale.retained
    && editScale.partPlans === editRotate.partPlans
    && editScale.partPlanBakes === editRotate.partPlanBakes
    && editScale.partUpdates === editRotate.partUpdates
    && editScaleAfter.retained && editScaleAfter.partUpdates === 0
    && editScaleAfter.partPlans > editScale.partPlans
    && editScaleAfter.partPlanBakes > editScale.partPlanBakes
    && editScaleAfter.scale > 1.5,
  `Edit-tool scale locks its plan budget during the drag and re-bakes once on confirm (${JSON.stringify({ editRotate, editScale, editScaleAfter })})`);

  // Ctrl+wheel cycles the mouse-mode strip from the canvas or any panel;
  // plain wheel keeps navigating without switching modes.
  await page.evaluate(() => window.__scene3d.setMouseMode('select'));
  await page.mouse.move(700, 320);
  const wheelModes = [];
  const ctrlWheel = async (deltaY, point = null) => {
    if (point) await page.mouse.move(point.x, point.y);
    await page.keyboard.down('Control');
    await page.mouse.wheel({ deltaY });
    await page.keyboard.up('Control');
    await new Promise((resolve) => setTimeout(resolve, 80));
    wheelModes.push(await page.evaluate(() => window.__scene3d.measure().mouseMode));
  };
  await ctrlWheel(100);
  await ctrlWheel(100);
  await ctrlWheel(100);
  await ctrlWheel(-100);
  await ctrlWheel(100, { x: 140, y: 260 });
  const modeAfterPlainWheel = await page.evaluate(async () => {
    const before = window.__scene3d.measure().mouseMode;
    await new Promise((resolve) => setTimeout(resolve, 20));
    return before;
  });
  await page.mouse.move(700, 320);
  await page.mouse.wheel({ deltaY: 100 });
  await new Promise((resolve) => setTimeout(resolve, 80));
  const plainWheelMode = await page.evaluate(() => window.__scene3d.measure().mouseMode);
  assert(JSON.stringify(wheelModes) === JSON.stringify(['edit', 'extrude', 'placeholder-3', 'extrude', 'placeholder-3'])
    && modeAfterPlainWheel === 'placeholder-3' && plainWheelMode === 'placeholder-3',
  `Ctrl+wheel cycles mouse modes over canvas and panels (${JSON.stringify({ wheelModes, modeAfterPlainWheel, plainWheelMode })})`);

  // Per-part outliner eyes (indented with each layer/part row), individual
  // part opacity, and scene persistence/undo.
  const partAppearance = await page.evaluate(async (id) => {
    const editor = window.__scene3d;
    editor.setMouseMode('edit');
    editor.select(id);
    editor.selectPart(id, 'rect3');
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const objectRow = document.querySelector(`.object[data-id="${id}"]`);
    const layerRow = document.querySelector(`.vector-part-group[data-object-id="${id}"]`);
    const partRows = [...document.querySelectorAll(`.vector-part[data-object-id="${id}"]`)];
    const objectEye = objectRow?.querySelector(':scope > .eye');
    const layerEye = layerRow?.querySelector(':scope > .eye');
    const partEye = partRows[0]?.querySelector(':scope > .eye');
    const rows = {
      objectEye: Boolean(objectEye),
      layerEye: Boolean(layerEye),
      partEyes: partRows.length > 0 && partRows.every((row) => row.querySelectorAll(':scope > .eye').length === 1),
      layerPad: layerRow ? getComputedStyle(layerRow).paddingLeft : null,
      partPad: partRows[0] ? getComputedStyle(partRows[0]).paddingLeft : null,
      indented: Boolean(objectEye && layerEye && partEye
        && layerEye.getBoundingClientRect().left > objectEye.getBoundingClientRect().left
        && partEye.getBoundingClientRect().left > layerEye.getBoundingClientRect().left),
      collapsedByDefault: Boolean(objectRow?.classList.contains('collapsed')
        && objectRow?.querySelector(':scope > .disclosure')?.getAttribute('aria-expanded') === 'false'),
    };
    const before = editor.measure();
    const input = document.getElementById('opacity-input');
    input.value = '35';
    input.dispatchEvent(new Event('change', { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 220));
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const afterOpacity = editor.measure();
    const opacityObject = afterOpacity.objects.find((object) => object.id === id);
    const docOpacity = (await editor.sceneJSON()).objects.find((object) => object.id === id);
    editor.undo();
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const undoneOpacity = editor.measure().objects.find((object) => object.id === id)?.partOpacity || {};
    editor.redo();
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const redoneOpacity = editor.measure().objects.find((object) => object.id === id)?.partOpacity || {};
    return {
      undoneOpacity,
      redoneOpacity,
      rows,
      opacityValue: opacityObject?.partOpacity || {},
      inputValue: document.getElementById('opacity-input').value,
      opacityTitle: document.getElementById('opacity-row').title,
      beforePlans: before.renderer.gl?.partPlans || 0,
      afterPlans: afterOpacity.renderer.gl?.partPlans || 0,
      beforeBakes: before.renderer.gl?.partPlanBakes || 0,
      afterBakes: afterOpacity.renderer.gl?.partPlanBakes || 0,
      beforeDraws: before.renderer.gl?.drawCalls || 0,
      afterDraws: afterOpacity.renderer.gl?.drawCalls || 0,
      retained: afterOpacity.render?.retained === true,
      docOpacity: docOpacity?.partOpacity || null,
    };
  }, editStart.logoId);
  assert(partAppearance.rows.objectEye && partAppearance.rows.layerEye && partAppearance.rows.partEyes
    && partAppearance.rows.layerPad === '14px' && partAppearance.rows.partPad === '28px'
    && partAppearance.rows.indented && partAppearance.rows.collapsedByDefault
    && Math.abs((partAppearance.opacityValue.rect3 ?? 1) - 0.35) < 1e-4
    && partAppearance.inputValue === '35'
    && partAppearance.opacityTitle === 'Opacity of the selected part'
    && partAppearance.retained
    && partAppearance.afterPlans === partAppearance.beforePlans
    && partAppearance.afterBakes === partAppearance.beforeBakes
    && partAppearance.afterDraws === partAppearance.beforeDraws
    && Math.abs((partAppearance.docOpacity?.rect3 ?? 1) - 0.35) < 1e-4
    && partAppearance.undoneOpacity.rect3 === undefined
    && Math.abs((partAppearance.redoneOpacity.rect3 ?? 1) - 0.35) < 1e-4,
  `part rows expose indented eyes and part opacity persists without a plan re-bake (${JSON.stringify(partAppearance)})`);

  const partVisibility = await page.evaluate(async (id) => {
    const editor = window.__scene3d;
    const clickPartEye = (part, selector) => {
      const row = document.querySelector(`${selector}[data-object-id="${id}"][data-part="${part}"]`);
      const eye = row?.querySelector(':scope > .eye');
      eye?.click();
      return Boolean(eye);
    };
    const before = editor.measure();
    const clicked = clickPartEye('rect2', '.vector-part');
    await new Promise((resolve) => setTimeout(resolve, 220));
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const hidden = editor.measure();
    const hiddenObject = hidden.objects.find((object) => object.id === id);
    const hiddenRow = document.querySelector(`.vector-part[data-object-id="${id}"][data-part="rect2"]`);
    const hiddenDoc = (await editor.sceneJSON()).objects.find((object) => object.id === id);
    editor.undo();
    await new Promise((resolve) => setTimeout(resolve, 220));
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const undone = editor.measure();
    const undoneObject = undone.objects.find((object) => object.id === id);
    // Layer eye hides the whole subtree and dims every descendant row.
    const layerClicked = clickPartEye('layer1', '.vector-part-group');
    await new Promise((resolve) => setTimeout(resolve, 240));
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const layerHidden = editor.measure();
    const layerHiddenObject = layerHidden.objects.find((object) => object.id === id);
    const childEyeOff = [...document.querySelectorAll(`.vector-part[data-object-id="${id}"]`)]
      .every((row) => row.classList.contains('eye-off'));
    clickPartEye('layer1', '.vector-part-group');
    await new Promise((resolve) => setTimeout(resolve, 240));
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const layerShown = editor.measure();
    const layerShownObject = layerShown.objects.find((object) => object.id === id);
    return {
      clicked,
      beforeDraws: before.renderer.gl?.drawCalls || 0,
      beforePlans: before.renderer.gl?.partPlans || 0,
      hiddenDraws: hidden.renderer.gl?.drawCalls || 0,
      hiddenPlans: hidden.renderer.gl?.partPlans || 0,
      hiddenVisibility: hiddenObject?.partVisibility || {},
      hiddenEyePressed: hiddenRow?.querySelector(':scope > .eye')?.getAttribute('aria-pressed'),
      hiddenDoc: hiddenDoc?.partVisibility || null,
      undoneVisibility: undoneObject?.partVisibility || {},
      undoneDraws: undone.renderer.gl?.drawCalls || 0,
      layerClicked,
      layerVisibility: layerHiddenObject?.partVisibility || {},
      childEyeOff,
      layerRestoredVisibility: layerShownObject?.partVisibility || {},
      layerRestoredDraws: layerShown.renderer.gl?.drawCalls || 0,
    };
  }, editStart.logoId);
  assert(partVisibility.clicked
    && partVisibility.hiddenVisibility.rect2 === false
    && partVisibility.hiddenEyePressed === 'false'
    && partVisibility.hiddenDoc?.rect2 === false
    && partVisibility.hiddenDraws < partVisibility.beforeDraws
    && partVisibility.hiddenPlans > partVisibility.beforePlans
    && partVisibility.undoneVisibility.rect2 === undefined
    && partVisibility.undoneDraws === partVisibility.beforeDraws
    && partVisibility.layerClicked
    && partVisibility.layerVisibility.layer1 === false
    && partVisibility.childEyeOff
    && partVisibility.layerRestoredVisibility.layer1 === undefined
    && partVisibility.layerRestoredDraws === partVisibility.undoneDraws,
  `part and layer eye toggles hide, inherit, serialize, undo and restore draws (${JSON.stringify(partVisibility)})`);

  browserReport = { orbit, initialAutoPreview, vectorTree, vectorSelection: { bodySelection, picked, viewportAdded, viewportMulti, collapsed, cleared }, partEditing: { treeEditMode, modalHud, movedPart, undonePart, rotatedPart, scaledPart, inspectorEdit }, multiPart: { multiTree, distCentres, multiUndo, alignAfter, anchorAfter, packed, multiHud, moveState, rotAfter }, selection: playSelection, keyframeOverlay: { arm: armOverlay, scale: scaleOverlay }, timelinePartEdit: { partKeyHud, partKeyResult, partKeyUndo, pivotBefore, pivotAfter, pivotShift, savedRotationPivot, rotationUndone, circleHud, circleKey, circleUndone, objectCircleHud, objectCircleKey }, orbitNav: { before: orbitBefore, after: orbitAfter }, playNav: { before: playNavBefore, after: playOrbitAfter }, timeline: { ...timeline, idle: { ...timeline.idle, pose: undefined }, walk: { ...timeline.walk, pose: undefined }, jump: { ...timeline.jump, pose: undefined } }, closedPreview, playTimeline, autoPreview, planQuality, editPlanQuality: { editStart, editDuring, editAfter, editRotate, editScale, editScaleAfter }, wheelModes, partAppearance, partVisibility, play };
  if (errors.length) failures.push(...errors.map((error) => `page error: ${error}`));
} finally {
  await browser.close();
}

if (failures.length) {
  console.error('demo-check failed:');
  for (const failure of failures) console.error(`  - ${failure}`);
  console.error(JSON.stringify(browserReport, null, 2));
  process.exit(1);
}
console.log(JSON.stringify({ ok: true, ...browserReport }, null, 2));
