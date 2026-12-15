#!/usr/bin/env node
// Pixel-accurate scene picking and scene-list model checks.
//
// The old picker tested each object's bounding rectangle and trusted one plane
// depth per object. It selected the logo through its transparent corner, missed
// the water cube's generated faces, and could not order objects that crossed.
// This harness clicks real canvas pixels and asserts what the render shows.

import puppeteer from 'puppeteer';
import { mkdir, readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';

const OUT = 'out/pick-check';
const root = process.cwd();
const overallMs = 90_000;
const stepMs = 20_000;
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
};

await mkdir(OUT, { recursive: true });

let browser;
let hardTimer;
const checks = [];
const failures = [];

function check(name, condition, detail = '') {
  const ok = Boolean(condition);
  checks.push({ name, ok, detail });
  if (!ok) failures.push({ name, detail });
  process.stderr.write(`  ${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}\n`);
}

function killBrowser() {
  try {
    const child = browser?.process?.();
    if (child && !child.killed) child.kill('SIGKILL');
  } catch {}
}

async function closeBrowser() {
  if (!browser) return;
  try {
    await Promise.race([browser.close(), new Promise((resolve) => setTimeout(resolve, 4_000))]);
  } catch {}
  killBrowser();
  browser = undefined;
}

async function step(name, fn) {
  const started = Date.now();
  process.stderr.write(`[pick-check] ${name} ... `);
  try {
    const result = await fn();
    process.stderr.write(`ok (${Date.now() - started} ms)\n`);
    return result;
  } catch (error) {
    process.stderr.write(`FAIL (${Date.now() - started} ms): ${error?.message || error}\n`);
    throw error;
  }
}

const measure = (page) => page.evaluate(() => window.__scene3d.measure());

async function settle(page, timeout = 180) {
  await page.evaluate(() => new Promise((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(resolve));
  }));
  await new Promise((resolve) => setTimeout(resolve, timeout));
}

async function clickWorld(page, point) {
  const screen = await page.evaluate((world) => {
    const s = window.__scene3d;
    const projected = s.project(world[0], world[1], world[2]);
    const state = s.measure();
    const canvas = document.getElementById('view');
    const rect = canvas.getBoundingClientRect();
    if (!projected || !state.render || !state.region) return null;
    const canvasX = state.region.x + (projected[0] / state.render.width) * state.region.w;
    const canvasY = state.region.y + (projected[1] / state.render.height) * state.region.h;
    return {
      x: rect.left + canvasX * (rect.width / canvas.width),
      y: rect.top + canvasY * (rect.height / canvas.height),
    };
  }, point);
  if (!screen) throw new Error(`could not project ${point}`);
  await page.mouse.click(screen.x, screen.y);
  await settle(page, 60);
  return screen;
}

async function setupTwoPlanes(page) {
  await page.evaluate(() => {
    const s = window.__scene3d;
    for (const object of s.measure().objects) s.remove(object.id);
    s.addPlane();
    s.addPlane();
    const [a, b] = s.measure().objects.map((object) => object.id);
    s.setTransform(a, { position: [0, 0, 0], scale: [2, 2, 1] });
    s.setTransform(b, { position: [0, 0, -100], scale: [2, 2, 1] });
    s.setCamera({
      position: [0, 0, -600],
      rotation: [0, 0, 0],
      lens: 'perspective',
      fov: 48,
      resolution: [1280, 960],
    });
    s.selectMany([]);
    s.setViewMode('camera');
    s.setPickThroughTransparent(true);
  });
  await settle(page);
  return page.evaluate(() => window.__scene3d.measure().objects.map((object) => object.id));
}

async function main() {
  hardTimer = setTimeout(() => {
    process.stderr.write(`[pick-check] HARD TIMEOUT after ${overallMs} ms\n`);
    killBrowser();
    process.exit(3);
  }, overallMs);

  browser = await puppeteer.launch({
    headless: true,
    protocolTimeout: stepMs,
    args: [
      '--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu-sandbox',
      '--enable-unsafe-swiftshader', '--no-proxy-server', '--force-color-profile=srgb',
    ],
  });
  const page = await browser.newPage();
  page.setDefaultTimeout(stepMs);
  page.setDefaultNavigationTimeout(stepMs);
  await page.evaluateOnNewDocument(() => { window.__SETPIECE_HEADLESS__ = true; });

  const errors = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });

  await page.setRequestInterception(true);
  page.on('request', async (request) => {
    const url = new URL(request.url());
    if (url.hostname !== 'viewer.local') return request.abort();
    let requestPath = decodeURIComponent(url.pathname);
    if (requestPath === '/') requestPath = '/app/scene.html';
    const full = normalize(join(root, requestPath));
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

  await step('load scene editor', async () => {
    await page.setViewport({ width: 1440, height: 900 });
    await page.goto('http://viewer.local/app/scene.html?water=1', { waitUntil: 'load', timeout: stepMs });
    const ready = await page.waitForFunction(
      'window.__waterDemoReady === true || window.__waterDemoError',
      { timeout: stepMs },
    ).then(() => true).catch(() => false);
    if (!ready) throw new Error('the scene did not report ready');
    await settle(page, 250);
  });

  // The water cube is one object with six face entries and a WebGL top mesh.
  // Bounding-box picking used to lose it; rendered-pixel picking must find it.
  await step('pick the water cube', async () => {
    const state = await measure(page);
    const cube = state.objects.find((object) => object.kind === 'cube');
    if (!cube) throw new Error('default scene has no cube');
    await clickWorld(page, cube.bounds.center);
    const after = await measure(page);
    check('clicking the water cube selects it', after.selected?.kind === 'object'
      && after.selected.id === cube.id, JSON.stringify(after.selected));
  });

  // Logo in front of a larger plane: the rounded corner of the logo is fully
  // transparent, so the click must reach the plane behind it.
  await step('click through transparent artwork', async () => {
    await page.evaluate(async () => {
      const s = window.__scene3d;
      for (const object of s.measure().objects) s.remove(object.id);
      await s.addDocument('user/1796378247323-Deepsandlogo.svg');
      s.addPlane();
      const [logo, plane] = s.measure().objects.map((object) => object.id);
      s.setTransform(logo, { position: [0, 0, 0] });
      s.setTransform(plane, { position: [0, 0, 90], scale: [3, 3, 1] });
      s.setCamera({
        position: [0, 0, -600], rotation: [0, 0, 0], lens: 'perspective',
        fov: 48, resolution: [1280, 960],
      });
      s.setPickThroughTransparent(true);
      s.selectMany([]);
      s.setViewMode('camera');
      window.__pickIds = { logo, plane };
    });
    await settle(page);
    const ids = await page.evaluate(() => window.__pickIds);
    const corner = [78, 78, 0];
    await clickWorld(page, corner);
    let state = await measure(page);
    check('transparent logo corner passes through to the plane',
      state.selected?.kind === 'object' && state.selected.id === ids.plane,
      JSON.stringify({ selected: state.selected, ids, pick: state.pickDebug }));

    await page.evaluate(() => window.__scene3d.setPickThroughTransparent(false));
    await clickWorld(page, corner);
    state = await measure(page);
    check('turning click-through off selects the logo rectangle',
      state.selected?.kind === 'object' && state.selected.id === ids.logo,
      JSON.stringify({ selected: state.selected, ids, through: state.pickThroughTransparent, pick: state.pickDebug }));
  });

  // Nearer plane wins; renderPriority still overrides depth for the visible
  // compositor result.
  await step('depth and render priority ordering', async () => {
    const ids = await setupTwoPlanes(page);
    // Camera at z=-600 looking +Z: z=-100 is nearer than z=0.
    const near = ids[1];
    const far = ids[0];
    await clickWorld(page, [0, 0, 0]);
    let state = await measure(page);
    check('nearest overlapping plane wins', state.selected?.id === near,
      JSON.stringify({ selected: state.selected, ids, pick: state.pickDebug }));
    await page.evaluate((id) => window.__scene3d.setRenderPriority(id, 5), far);
    await settle(page);
    await clickWorld(page, [0, 0, 0]);
    state = await measure(page);
    check('higher renderPriority wins the pick', state.selected?.id === far,
      JSON.stringify({ selected: state.selected, ids, pick: state.pickDebug }));
  });

  // Groups and eye toggles must be reflected in the list, in rendering and in
  // picking. Hiding the group removes both children from the click target.
  await step('group visibility and eyes', async () => {
    const ids = await setupTwoPlanes(page);
    await page.evaluate((list) => {
      const s = window.__scene3d;
      s.selectMany(list);
      s.groupSelected();
    }, ids);
    await settle(page);
    let state = await measure(page);
    check('groupSelected creates one group', state.groups.length === 1,
      JSON.stringify(state.groups));
    const group = state.groups[0];
    check('both objects join the group', state.objects.every((object) => object.groupId === group.id),
      JSON.stringify(state.objects.map((object) => object.groupId)));

    const rows = await page.evaluate(() => ({
      groups: document.querySelectorAll('.object.group').length,
      eyes: document.querySelectorAll('.object .eye').length,
      count: document.getElementById('align-count').textContent,
    }));
    check('scene list shows a group row and eye toggles', rows.groups === 1 && rows.eyes >= 3,
      JSON.stringify(rows));
    check('group row selects all children', rows.count === '2 selected', rows.count);

    await page.evaluate((id) => window.__scene3d.setGroupVisible(id, false), group.id);
    await settle(page);
    state = await measure(page);
    check('group eye hides both children', state.groups[0].visible === false);
    check('hidden group leaves the render list',
      !state.render.entries.includes(ids[0]) && !state.render.entries.includes(ids[1]),
      JSON.stringify(state.render.entries));
    await clickWorld(page, [0, 0, 0]);
    state = await measure(page);
    check('hidden group cannot be picked', state.selected == null, JSON.stringify(state.selected));

    await page.evaluate((id) => window.__scene3d.setGroupVisible(id, true), group.id);
    await settle(page);
    await clickWorld(page, [0, 0, 0]);
    state = await measure(page);
    check('visible group picks again', state.selected?.kind === 'object', JSON.stringify(state.selected));

    await page.evaluate((id) => window.__scene3d.setVisible(id, false), ids[0]);
    await settle(page);
    state = await measure(page);
    const first = state.objects.find((object) => object.id === ids[0]);
    check('per-item eye hides one child', first.visible === false, JSON.stringify(first));
    await page.screenshot({ path: join(OUT, 'groups-and-eyes.png'), timeout: stepMs });
    await page.evaluate((id) => window.__scene3d.setGroupVisible(id, false), group.id);
    await settle(page, 40);

    // Group and visibility state must survive a serialized scene.
    const restored = await page.evaluate(async () => {
      const s = window.__scene3d;
      const doc = await s.sceneJSON();
      await s.applySceneJSON(doc);
      return { doc, state: s.measure() };
    });
    check('groups are saved in scene JSON', restored.doc.groups?.length === 1
      && restored.doc.objects.some((object) => object.group), JSON.stringify(restored.doc.groups));
    check('group visibility survives JSON reload', restored.state.groups.length === 1
      && restored.state.groups[0].visible === false, JSON.stringify(restored.state.groups));
    check('per-item visibility survives JSON reload',
      restored.state.objects.some((object) => object.visible === false),
      JSON.stringify(restored.state.objects.map((object) => ({ id: object.id, visible: object.visible }))));
  });

  // Shift-click in the scene list is a range selection, not a one-item
  // toggle. Rows reach from camera through group headers to children, so the
  // camera and a whole group participate naturally.
  await step('shift-click range selection', async () => {
    await page.evaluate(() => {
      const s = window.__scene3d;
      for (const object of s.measure().objects) s.remove(object.id);
      s.addPlane();
      s.addPlane();
      s.addPlane();
      const ids = s.measure().objects.map((object) => object.id);
      s.setTransform(ids[0], { position: [-200, 0, 0] });
      s.setTransform(ids[1], { position: [0, 80, 0] });
      s.setTransform(ids[2], { position: [220, -40, 0] });
      s.selectMany([ids[0], ids[1]]);
      s.groupSelected();
      s.selectMany([]);
      window.__rangeIds = ids;
    });
    const ids = await page.evaluate(() => window.__rangeIds);
    const groupId = await page.evaluate(() => window.__scene3d.groups()[0].id);
    const clickRow = async (target, shift = false) => {
      await page.evaluate(({ row, shiftKey }) => {
        const selector = row === 'camera'
          ? '.object.camera .row-hit'
          : row.startsWith('group:')
            ? `.object.group[data-id="${row.slice(6)}"] .row-hit`
            : `.object[data-id="${row}"] .row-hit`;
        const element = document.querySelector(selector);
        if (!element) throw new Error(`missing row ${row}`);
        element.dispatchEvent(new MouseEvent('click', {
          bubbles: true,
          cancelable: true,
          shiftKey,
        }));
      }, { row: target, shiftKey: shift });
      await settle(page, 30);
    };

    await clickRow('camera');
    let state = await measure(page);
    check('plain camera click selects only the camera',
      state.selected?.kind === 'camera' && state.selectedIds.length === 0,
      JSON.stringify({ selected: state.selected, ids: state.selectedIds }));
    const cameraInspector = await page.evaluate(() => ({
      hidden: document.getElementById('inspector').hidden,
      name: document.getElementById('sel-name').textContent,
    }));
    check('plain camera click opens the camera inspector',
      !cameraInspector.hidden && cameraInspector.name === 'Camera',
      JSON.stringify(cameraInspector));

    await clickRow(`group:${groupId}`, true);
    state = await measure(page);
    const groupRangeRows = await page.evaluate(() => ({
      cameraCurrent: document.querySelector('.object.camera')?.getAttribute('aria-current'),
      groupCurrent: document.querySelector('.object.group')?.getAttribute('aria-current'),
    }));
    check('shift-click from camera to group keeps both selected',
      state.cameraInSelection && state.selectedIds.length === 2
      && groupRangeRows.cameraCurrent === 'true' && groupRangeRows.groupCurrent === 'true',
      JSON.stringify({ state: { cameraInSelection: state.cameraInSelection, ids: state.selectedIds, selected: state.selected }, rows: groupRangeRows }));
    await page.screenshot({ path: join(OUT, 'range-camera-group.png'), timeout: stepMs });

    await clickRow(ids[2], true);
    state = await measure(page);
    check('shift-click from camera selects the camera-to-row range',
      state.selected?.id === ids[2] && state.selectedIds.length === 3,
      JSON.stringify({ selected: state.selected, ids: state.selectedIds }));

    await clickRow(ids[0]);
    const spacerPoint = await page.evaluate((id) => {
      const spacer = document.querySelector(`.object.group[data-id="${id}"] .row-spacer`);
      const rect = spacer.getBoundingClientRect();
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    }, groupId);
    const spacerCursor = await page.evaluate((id) => getComputedStyle(
      document.querySelector(`.object.group[data-id="${id}"] .row-spacer`),
    ).cursor, groupId);
    check('group row empty area shows a pointer cursor', spacerCursor === 'pointer', spacerCursor);
    await page.mouse.click(spacerPoint.x, spacerPoint.y);
    state = await measure(page);
    check('clicking the empty middle of a group row selects the group',
      state.selectedIds.length === 2, JSON.stringify(state.selectedIds));
    await page.screenshot({ path: join(OUT, 'group-row-empty-click.png'), timeout: stepMs });

    await clickRow(`group:${groupId}`);
    state = await measure(page);
    check('plain group row click selects group children',
      state.selectedIds.length === 2, JSON.stringify(state.selectedIds));
    await clickRow(ids[2], true);
    state = await measure(page);
    check('shift-click through a group includes the group block',
      state.selected?.id === ids[2] && state.selectedIds.length === 3,
      JSON.stringify({ selected: state.selected, ids: state.selectedIds }));

    await clickRow(ids[0]);
    await clickRow('camera', true);
    state = await measure(page);
    check('shift-clicking camera from an object selects the range and camera',
      state.selected?.kind === 'camera' && state.selectedIds.length === 2,
      JSON.stringify({ selected: state.selected, ids: state.selectedIds }));
  });

  // Nested groups: grouping a subset of an existing group creates a child
  // group; visibility is inherited and the outliner indents each level.
  await step('nested groups', async () => {
    await page.evaluate(() => {
      const s = window.__scene3d;
      for (const object of s.measure().objects) s.remove(object.id);
      s.addPlane();
      s.addPlane();
      s.addPlane();
      const ids = s.measure().objects.map((object) => object.id);
      s.selectMany(ids);
      s.groupSelected();
      s.selectMany([ids[0], ids[1]]);
      s.groupSelected();
      s.selectMany([]);
      window.__nestedIds = ids;
    });
    await settle(page);
    const ids = await page.evaluate(() => window.__nestedIds);
    let state = await measure(page);
    check('grouping a subset creates a nested group', state.groups.length === 2,
      JSON.stringify(state.groups));
    const [parentGroup, childGroup] = state.groups;
    check('nested group points at its parent', childGroup.parentId === parentGroup.id,
      JSON.stringify(state.groups));
    check('children stay in the nested group and sibling in the parent',
      state.objects.filter((object) => object.id === ids[0] || object.id === ids[1])
        .every((object) => object.groupId === childGroup.id)
      && state.objects.find((object) => object.id === ids[2])?.groupId === parentGroup.id,
      JSON.stringify(state.objects.map((object) => ({ id: object.id, group: object.groupId }))));

    const rows = await page.evaluate(() => {
      const groups = [...document.querySelectorAll('.object.group')];
      const children = [...document.querySelectorAll('.object.child')];
      return {
        groupCount: groups.length,
        levels: groups.map((row) => parseFloat(row.style.paddingLeft) || 0),
        labelLeft: groups.map((row) => row.querySelector('.key').getBoundingClientRect().left),
        disclosureLeft: groups.map((row) => row.querySelector('.disclosure').getBoundingClientRect().left),
        countLeft: groups.map((row) => row.querySelector('.row-count').getBoundingClientRect().left),
        countRightGap: groups.map((row) => row.getBoundingClientRect().right
          - row.querySelector('.row-count').getBoundingClientRect().right),
        childLevels: children.map((row) => ({
          id: row.dataset.id,
          level: parseFloat(row.style.paddingLeft) || 0,
        })),
        disclosureAfterLabel: groups.every((row) => row.querySelector('.disclosure')),
        countAtRight: groups.every((row) => row.lastElementChild?.classList.contains('row-count')),
        parentLabel: groups[0]?.querySelector('.key')?.textContent,
        childLabel: groups[1]?.querySelector('.key')?.textContent,
      };
    });
    const nestedChildren = rows.childLevels.filter((row) => row.id === ids[0] || row.id === ids[1]);
    const sibling = rows.childLevels.find((row) => row.id === ids[2]);
    check('outliner indents nested groups and children past the group label',
      rows.groupCount === 2 && rows.levels[1] >= rows.levels[0] + 14
      && nestedChildren.every((row) => row.level >= rows.levels[1] + 14)
      && sibling && sibling.level >= rows.levels[0] + 14,
      JSON.stringify(rows));
    check('collapse triangles follow the group label depth',
      rows.disclosureAfterLabel && rows.countAtRight
      && rows.labelLeft[1] >= rows.labelLeft[0] + 10
      && rows.disclosureLeft[1] >= rows.disclosureLeft[0] + 10
      && rows.disclosureLeft[0] > rows.labelLeft[0],
      JSON.stringify(rows));
    check('group item counts stay on the right edge',
      rows.countLeft.every((left, index) => left > rows.disclosureLeft[index])
      && rows.countRightGap.every((gap) => gap >= 0 && gap < 6),
      JSON.stringify(rows));

    const disclosure = await page.evaluate((id) => {
      const button = document.querySelector(`.object.group[data-id="${id}"] .disclosure`);
      const rect = button.getBoundingClientRect();
      const children = button.closest('.object.group').nextElementSibling;
      const beforeHeight = children.getBoundingClientRect().height;
      button.click();
      return {
        width: rect.width,
        beforeHeight,
        expanded: button.getAttribute('aria-expanded'),
        collapsed: button.closest('.object.group').classList.contains('collapsed'),
        childCollapsed: children.classList.contains('collapsed'),
        transform: getComputedStyle(button.querySelector('svg')).transform,
      };
    }, parentGroup.id);
    check('group disclosure is a large animated triangle',
      disclosure.width >= 23 && disclosure.expanded === 'false'
      && disclosure.collapsed && disclosure.childCollapsed, JSON.stringify(disclosure));
    await new Promise((resolve) => setTimeout(resolve, 80));
    const collapseMid = await page.evaluate((id) => {
      const row = document.querySelector(`.object.group[data-id="${id}"]`);
      return {
        rotation: getComputedStyle(row.querySelector('.disclosure svg')).transform,
        height: row.nextElementSibling.getBoundingClientRect().height,
      };
    }, parentGroup.id);
    check('group disclosure triangle rotates while collapsing',
      collapseMid.rotation !== 'none' && collapseMid.rotation !== 'matrix(1, 0, 0, 1, 0, 0)',
      collapseMid.rotation);
    check('group children slide closed rather than disappearing',
      collapseMid.height > 0 && collapseMid.height < disclosure.beforeHeight - 0.5,
      JSON.stringify({ before: disclosure.beforeHeight, mid: collapseMid.height }));
    await new Promise((resolve) => setTimeout(resolve, 200));
    const collapsedHeight = await page.evaluate((id) => document.querySelector(
      `.object.group[data-id="${id}"]`,
    ).nextElementSibling.getBoundingClientRect().height, parentGroup.id);
    check('collapsed group children rest at zero height', collapsedHeight < 1,
      `height=${collapsedHeight}`);
    await page.evaluate((id) => {
      document.querySelector(`.object.group[data-id="${id}"] .disclosure`).click();
    }, parentGroup.id);
    await new Promise((resolve) => setTimeout(resolve, 80));
    const expandMid = await page.evaluate((id) => document.querySelector(
      `.object.group[data-id="${id}"]`,
    ).nextElementSibling.getBoundingClientRect().height, parentGroup.id);
    check('group children slide open on expand',
      expandMid > 0 && expandMid < disclosure.beforeHeight, `height=${expandMid}`);
    await new Promise((resolve) => setTimeout(resolve, 220));
    await page.screenshot({ path: join(OUT, 'nested-groups.png'), timeout: stepMs });

    const renameResult = await page.evaluate((spec) => {
      const s = window.__scene3d;
      const doubleClickRow = (selector) => {
        const row = document.querySelector(selector);
        const hit = row.querySelector('.row-hit');
        const before = {
          hitWidth: hit.getBoundingClientRect().width,
          hitHeight: hit.getBoundingClientRect().height,
          rowHeight: row.getBoundingClientRect().height,
        };
        const click = () => document.querySelector(selector).querySelector('.row-hit').click();
        click();
        click();
        const input = document.querySelector('.rename-input');
        if (!input) throw new Error('rename input did not open');
        const inputRect = input.getBoundingClientRect();
        const currentRow = document.querySelector(selector);
        return {
          before,
          inputWidth: inputRect.width,
          inputHeight: inputRect.height,
          rowHeight: currentRow.getBoundingClientRect().height,
        };
      };
      const commitRename = (value) => {
        const input = document.querySelector('.rename-input');
        if (!input) throw new Error('rename input did not open');
        input.value = value;
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      };
      const groupGeometry = doubleClickRow(`.object.group[data-id="${spec.groupId}"]`);
      commitRename('Renamed Group');
      const objectGeometry = doubleClickRow(`.object[data-id="${spec.objectId}"]`);
      commitRename('Renamed Plane');
      return { state: s.measure(), groupGeometry, objectGeometry };
    }, { groupId: parentGroup.id, objectId: ids[0] });
    const renamed = renameResult.state;
    check('double-click renames a group', renamed.groups.some((group) => group.name === 'Renamed Group'),
      JSON.stringify(renamed.groups));
    check('double-click renames an object',
      renamed.objects.find((object) => object.id === ids[0])?.name === 'Renamed Plane',
      JSON.stringify(renamed.objects.map((object) => ({ id: object.id, name: object.name }))));
    for (const [label, geometry] of [['group', renameResult.groupGeometry], ['object', renameResult.objectGeometry]]) {
      check(`rename input matches the ${label} row size`,
        Math.abs(geometry.inputWidth - geometry.before.hitWidth) < 1.5
        && Math.abs(geometry.inputHeight - geometry.before.hitHeight) < 1.5
        && Math.abs(geometry.rowHeight - geometry.before.rowHeight) < 1.5,
        JSON.stringify(geometry));
    }
    await page.screenshot({ path: join(OUT, 'renamed-items.png'), timeout: stepMs });

    await page.evaluate((id) => {
      const selector = `.object.group[data-id="${id}"]`;
      const click = () => document.querySelector(selector).querySelector('.row-hit').click();
      click();
      click();
    }, parentGroup.id);
    await page.screenshot({ path: join(OUT, 'rename-inline.png'), timeout: stepMs });
    await page.evaluate(() => {
      document.querySelector('.rename-input')?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
      );
    });

    await page.evaluate((id) => window.__scene3d.setGroupVisible(id, false), parentGroup.id);
    await settle(page, 60);
    state = await measure(page);
    check('hiding a parent group hides nested children', state.render.entries.length === 0,
      JSON.stringify(state.render.entries));
    await page.evaluate((id) => window.__scene3d.setGroupVisible(id, true), parentGroup.id);
    await page.evaluate((id) => window.__scene3d.setGroupVisible(id, false), childGroup.id);
    await settle(page, 60);
    state = await measure(page);
    check('hiding a nested group leaves the parent sibling visible',
      state.render.entries.length === 1 && state.render.entries[0] === ids[2],
      JSON.stringify(state.render.entries));
    await page.evaluate((id) => window.__scene3d.setGroupVisible(id, true), childGroup.id);

    const restored = await page.evaluate(async () => {
      const s = window.__scene3d;
      const doc = await s.sceneJSON();
      await s.applySceneJSON(doc);
      return { doc, state: s.measure() };
    });
    check('nested group parents survive scene JSON',
      restored.doc.groups.some((group) => group.parentId === parentGroup.id)
      && restored.state.groups.some((group) => group.parentId === parentGroup.id),
      JSON.stringify(restored.doc.groups));
  });

  // Drag rows in the outliner to move objects or groups into groups, including
  // nested targets; dropping on the empty list root moves them back out.
  await step('drag rows into groups', async () => {
    await page.evaluate(() => {
      const s = window.__scene3d;
      for (const object of s.measure().objects) s.remove(object.id);
      for (let i = 0; i < 4; i++) s.addPlane();
      const ids = s.measure().objects.map((object) => object.id);
      s.selectMany(ids.slice(0, 3));
      s.groupSelected();
      s.selectMany(ids.slice(0, 2));
      s.groupSelected();
      s.selectMany([]);
      window.__dragIds = ids;
    });
    await settle(page);
    const ids = await page.evaluate(() => window.__dragIds);
    let state = await measure(page);
    const parentGroup = state.groups.find((group) => !group.parentId);
    const childGroup = state.groups.find((group) => group.parentId === parentGroup.id);
    const dragRowTo = (sourceSelector, targetSelector, mode = 'inside') => page.evaluate((spec) => {
      const source = document.querySelector(spec.source);
      if (!source) throw new Error(`missing drag source ${spec.source}`);
      const target = spec.target === 'root'
        ? document.getElementById('objects')
        : document.querySelector(spec.target);
      if (!target) throw new Error(`missing drop target ${spec.target}`);
      const rect = target.getBoundingClientRect();
      const clientY = spec.mode === 'top'
        ? rect.top + 2
        : spec.mode === 'bottom' || spec.mode === 'inside'
          ? rect.bottom - 2
          : rect.top + rect.height / 2;
      const transfer = new DataTransfer();
      const fire = (node, type) => node.dispatchEvent(new DragEvent(type, {
        bubbles: true,
        cancelable: true,
        clientX: rect.left + rect.width / 2,
        clientY,
        dataTransfer: transfer,
      }));
      fire(source, 'dragstart');
      fire(target, 'dragover');
      fire(target, 'drop');
      fire(source, 'dragend');
    }, { source: sourceSelector, target: targetSelector, mode });

    await dragRowTo(`.object.group[data-id="${childGroup.id}"]`, 'root');
    await settle(page);
    state = await measure(page);
    check('dropping a group on the list root lifts it to top level',
      state.groups.find((group) => group.id === childGroup.id)?.parentId === null,
      JSON.stringify(state.groups));

    await dragRowTo(`.object.group[data-id="${childGroup.id}"]`, `.object.group[data-id="${parentGroup.id}"]`, 'inside');
    await settle(page);
    state = await measure(page);
    check('dropping a group on another group nests it',
      state.groups.find((group) => group.id === childGroup.id)?.parentId === parentGroup.id,
      JSON.stringify(state.groups));

    await dragRowTo(`.object.group[data-id="${parentGroup.id}"]`, `.object.group[data-id="${childGroup.id}"]`, 'inside');
    await settle(page);
    state = await measure(page);
    check('a group cannot be dropped into its own descendant',
      state.groups.find((group) => group.id === parentGroup.id)?.parentId == null,
      JSON.stringify(state.groups));

    // Multi-select two objects, then drag one into the nested group: both move.
    await page.evaluate((list) => window.__scene3d.selectMany([list[2], list[3]]), ids);
    await dragRowTo(`.object[data-id="${ids[2]}"]:not(.group)`, `.object.group[data-id="${childGroup.id}"]`, 'inside');
    await settle(page);
    state = await measure(page);
    check('dragging a selected object moves the whole selection into a group',
      [ids[2], ids[3]].every((id) => state.objects.find((object) => object.id === id)?.groupId === childGroup.id),
      JSON.stringify(state.objects.map((object) => ({ id: object.id, group: object.groupId }))));

    await page.screenshot({ path: join(OUT, 'drag-groups.png'), timeout: stepMs });
  });

  // Insertion line: hovering a row must show a curved bracket between rows at
  // the target depth, and a drop must change sibling order, not just grouping.
  await step('insertion indicator and ordering', async () => {
    await page.evaluate(() => {
      const s = window.__scene3d;
      for (const object of s.measure().objects) s.remove(object.id);
      s.addPlane();
      s.addPlane();
      s.addPlane();
      s.selectMany([]);
      window.__orderIds = s.measure().objects.map((object) => object.id);
    });
    await settle(page);
    const ids = await page.evaluate(() => window.__orderIds);
    const hoverIndicator = (sourceSelector, targetSelector, mode = 'top') => page.evaluate((spec) => {
      const source = document.querySelector(spec.source);
      const target = document.querySelector(spec.target);
      if (!source || !target) throw new Error('missing hover drag node');
      const rect = target.getBoundingClientRect();
      const clientY = spec.mode === 'inside' ? rect.bottom - 2 : rect.top + 2;
      const transfer = new DataTransfer();
      const fire = (node, type) => node.dispatchEvent(new DragEvent(type, {
        bubbles: true,
        cancelable: true,
        clientX: rect.left + rect.width / 2,
        clientY,
        dataTransfer: transfer,
      }));
      fire(source, 'dragstart');
      fire(target, 'dragover');
      window.__hoverDrag = { source };
      const indicator = document.querySelector('.drop-indicator');
      return {
        exists: Boolean(indicator),
        left: indicator ? parseFloat(indicator.style.left) : null,
        width: indicator ? parseFloat(indicator.style.width) : null,
        path: indicator?.querySelector('path')?.getAttribute('d') || '',
      };
    }, { source: sourceSelector, target: targetSelector, mode });
    const finishHover = () => page.evaluate(() => {
      const source = window.__hoverDrag?.source;
      if (source) {
        source.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true }));
      }
      delete window.__hoverDrag;
    });

    const topHover = await hoverIndicator(
      `.object[data-id="${ids[2]}"]:not(.group)`,
      `.object[data-id="${ids[1]}"]:not(.group)`,
      'top',
    );
    check('dragging over a row shows a curved insertion bracket',
      topHover.exists && topHover.width > 60 && /C/.test(topHover.path),
      JSON.stringify(topHover));
    await page.screenshot({ path: join(OUT, 'drop-indicator.png'), timeout: stepMs });
    await finishHover();

    const dragRowTo = (sourceSelector, targetSelector, mode) => page.evaluate((spec) => {
      const source = document.querySelector(spec.source);
      const target = document.querySelector(spec.target);
      const rect = target.getBoundingClientRect();
      const clientY = spec.mode === 'inside' ? rect.bottom - 2 : rect.top + 2;
      const transfer = new DataTransfer();
      const fire = (node, type) => node.dispatchEvent(new DragEvent(type, {
        bubbles: true, cancelable: true, clientX: rect.left + rect.width / 2, clientY, dataTransfer: transfer,
      }));
      fire(source, 'dragstart');
      fire(target, 'dragover');
      fire(target, 'drop');
      fire(source, 'dragend');
    }, { source: sourceSelector, target: targetSelector, mode });
    await dragRowTo(
      `.object[data-id="${ids[2]}"]:not(.group)`,
      `.object[data-id="${ids[1]}"]:not(.group)`,
      'top',
    );
    await settle(page);
    let state = await measure(page);
    const topOrder = state.objects
      .filter((object) => !object.groupId)
      .sort((a, b) => a.order - b.order)
      .map((object) => object.id);
    check('dropping above a row inserts at that position',
      topOrder.join(',') === [ids[0], ids[2], ids[1]].join(','),
      JSON.stringify({ topOrder, ids }));

    const restoredOrder = await page.evaluate(async () => {
      const s = window.__scene3d;
      const doc = await s.sceneJSON();
      await s.applySceneJSON(doc);
      return s.measure().objects.sort((a, b) => a.order - b.order).map((object) => object.id);
    });
    check('sibling order survives scene JSON',
      restoredOrder.join(',') === [ids[0], ids[2], ids[1]].join(','),
      JSON.stringify(restoredOrder));

    await page.evaluate((list) => {
      window.__scene3d.selectMany([list[0], list[1]]);
      window.__scene3d.groupSelected();
      window.__scene3d.selectMany([]);
    }, ids);
    await settle(page);
    const groupId = (await measure(page)).groups.find((group) => !group.parentId)?.id;
    const nestedHover = await hoverIndicator(
      `.object[data-id="${ids[2]}"]:not(.group)`,
      `.object.group[data-id="${groupId}"]`,
      'inside',
    );
    check('insertion bracket is indented inside a group',
      nestedHover.exists && nestedHover.left >= topHover.left + 10,
      JSON.stringify({ top: topHover, nested: nestedHover }));
    await page.screenshot({ path: join(OUT, 'drop-indicator-nested.png'), timeout: stepMs });
    await finishHover();
  });

  // Sidebar collapse: the toggle sits at the top-right of the menu and is the
  // only thing left visible when the panel is hidden.
  await step('sidebar toggle', async () => {
    await page.screenshot({ path: join(OUT, 'sidebar-open.png'), timeout: stepMs });
    const before = await page.evaluate(() => {
      const aside = document.getElementById('sidebar');
      const button = document.getElementById('sidebar-toggle');
      return {
        width: aside.getBoundingClientRect().width,
        canvas: document.getElementById('view').getBoundingClientRect().width,
        canvasBacking: document.getElementById('view').width,
        buttonLeft: button.getBoundingClientRect().left,
        expanded: button.getAttribute('aria-expanded'),
        collapsed: window.__scene3d.measure().sidebarCollapsed,
      };
    });
    check('sidebar starts expanded with the toggle at its top-right',
      before.width > 280 && before.expanded === 'true' && !before.collapsed,
      JSON.stringify(before));

    await page.click('#sidebar-toggle');
    await new Promise((resolve) => setTimeout(resolve, 80));
    const mid = await page.evaluate(() => {
      const canvas = document.getElementById('view');
      const context = canvas.getContext('2d');
      const points = [[0.5, 0.5], [0.35, 0.35], [0.65, 0.6]];
      const pixels = points.map(([x, y]) => [...context.getImageData(
        Math.floor(canvas.width * x), Math.floor(canvas.height * y), 1, 1,
      ).data]);
      return {
        width: document.getElementById('sidebar').getBoundingClientRect().width,
        canvasBacking: canvas.width,
        bright: Math.max(...pixels.map((pixel) => pixel[0] + pixel[1] + pixel[2])),
      };
    });
    check('sidebar width animates while collapsing', mid.width > 0 && mid.width < before.width,
      JSON.stringify(mid));
    check('viewport is not blanked during the sidebar animation',
      mid.canvasBacking === before.canvasBacking && mid.bright > 60,
      JSON.stringify({ beforeBacking: before.canvasBacking, mid }));
    await page.screenshot({ path: join(OUT, 'sidebar-mid.png'), timeout: stepMs });
    await new Promise((resolve) => setTimeout(resolve, 260));
    const collapsed = await page.evaluate(() => {
      const aside = document.getElementById('sidebar');
      const button = document.getElementById('sidebar-toggle');
      return {
        width: aside.getBoundingClientRect().width,
        canvas: document.getElementById('view').getBoundingClientRect().width,
        buttonLeft: button.getBoundingClientRect().left,
        buttonWidth: button.getBoundingClientRect().width,
        expanded: button.getAttribute('aria-expanded'),
        contentOpacity: getComputedStyle(document.querySelector('.sidebar-content')).opacity,
        iconTransform: getComputedStyle(button.querySelector('svg')).transform,
        collapsed: window.__scene3d.measure().sidebarCollapsed,
      };
    });
    check('collapsed sidebar leaves only its toggle visible',
      collapsed.width < 1 && collapsed.buttonWidth > 20 && collapsed.expanded === 'false'
      && collapsed.collapsed && Number(collapsed.contentOpacity) === 0
      && collapsed.buttonLeft < 20,
      JSON.stringify(collapsed));
    check('collapsed sidebar gives its width to the viewport',
      collapsed.canvas > before.canvas + 200,
      JSON.stringify({ before: before.canvas, collapsed: collapsed.canvas }));
    check('sidebar toggle icon rotates when collapsed',
      collapsed.iconTransform !== 'none' && collapsed.iconTransform !== 'matrix(1, 0, 0, 1, 0, 0)',
      collapsed.iconTransform);
    await page.screenshot({ path: join(OUT, 'sidebar-collapsed.png'), timeout: stepMs });

    await page.click('#sidebar-toggle');
    await new Promise((resolve) => setTimeout(resolve, 500));
    const restored = await page.evaluate(() => {
      const aside = document.getElementById('sidebar');
      const button = document.getElementById('sidebar-toggle');
      return {
        width: aside.getBoundingClientRect().width,
        canvas: document.getElementById('view').getBoundingClientRect().width,
        buttonLeft: button.getBoundingClientRect().left,
        expanded: button.getAttribute('aria-expanded'),
        collapsed: window.__scene3d.measure().sidebarCollapsed,
      };
    });
    check('sidebar restores with the toggle back at its top-right',
      restored.width > 280 && restored.expanded === 'true' && !restored.collapsed
      && restored.buttonLeft > 240 && Math.abs(restored.canvas - before.canvas) < 2,
      JSON.stringify(restored));
  });

  await step('mouse mode strip', async () => {
    const layout = await page.evaluate(() => {
      const panel = document.getElementById('mouse-modes');
      const aside = document.getElementById('sidebar');
      const buttons = [...panel.querySelectorAll('button')];
      const rects = buttons.map((button) => button.getBoundingClientRect());
      const panelRect = panel.getBoundingClientRect();
      const asideRect = aside.getBoundingClientRect();
      return {
        count: buttons.length,
        sizes: rects.map((rect) => [Math.round(rect.width * 10) / 10, Math.round(rect.height * 10) / 10]),
        lefts: rects.map((rect) => Math.round(rect.left * 10) / 10),
        gaps: rects.slice(1).map((rect, index) => Math.round((rect.top - rects[index].bottom) * 10) / 10),
        sidebarGap: Math.round((panelRect.left - asideRect.right) * 10) / 10,
        pressed: buttons.map((button) => button.getAttribute('aria-pressed')),
        titles: buttons.map((button) => button.title),
        iconCenters: buttons.map((button) => {
          const box = button.querySelector('svg').getBBox();
          return [Math.round((box.x + box.width / 2) * 100) / 100,
            Math.round((box.y + box.height / 2) * 100) / 100];
        }),
        mode: window.__scene3d.measure().mouseMode,
      };
    });
    check('mouse mode strip has Select, Edit, Extrude and placeholders', layout.count >= 5,
      JSON.stringify(layout));
    check('mouse mode icons share one size and left edge',
      new Set(layout.sizes.map((size) => size.join('x'))).size === 1
      && new Set(layout.lefts).size === 1,
      JSON.stringify(layout));
    check('mouse mode icons use a fixed vertical gap',
      layout.gaps.every((gap) => Math.abs(gap - layout.gaps[0]) <= 0.2), JSON.stringify(layout.gaps));
    check('mouse mode strip sits 12 px from the sidebar',
      Math.abs(layout.sidebarGap - 12) <= 0.5, String(layout.sidebarGap));
    check('normal mouse is the initial mode',
      layout.pressed[0] === 'true' && layout.pressed.slice(1).every((value) => value === 'false')
      && layout.mode === 'select', JSON.stringify(layout));
    check('the second mouse mode is Edit and the third is Extrude',
      layout.titles[1] === 'Edit' && layout.titles[2] === 'Extrude',
      JSON.stringify(layout.titles));
    check('the Edit and Extrude icons are centered in their 16 px viewBox',
      Math.abs(layout.iconCenters[1][0] - 8) <= 0.1
      && Math.abs(layout.iconCenters[1][1] - 8) <= 0.1
      && Math.abs(layout.iconCenters[2][0] - 8) <= 0.1
      && Math.abs(layout.iconCenters[2][1] - 8) <= 0.1,
      JSON.stringify(layout.iconCenters));
    await page.click('[data-mouse-mode="extrude"]');
    const selected = await page.evaluate(() => ({
      mode: window.__scene3d.measure().mouseMode,
      pressed: [...document.querySelectorAll('[data-mouse-mode]')]
        .map((button) => button.getAttribute('aria-pressed')),
    }));
    check('the Extrude mode can be selected without changing normal behavior',
      selected.mode === 'extrude' && selected.pressed[2] === 'true',
      JSON.stringify(selected));
    await page.screenshot({ path: join(OUT, 'mouse-modes-extrude.png'), timeout: stepMs });
    const transition = await page.evaluate(async () => {
      const indicator = document.getElementById('mouse-mode-indicator');
      const read = () => new DOMMatrix(getComputedStyle(indicator).transform).m42;
      const before = read();
      document.querySelector('[data-mouse-mode="select"]').click();
      await new Promise((resolve) => setTimeout(resolve, 70));
      const middle = read();
      await new Promise((resolve) => setTimeout(resolve, 220));
      const after = read();
      return { before, middle, after };
    });
    check('mouse-mode highlight glides between icons',
      Math.abs(transition.before - 76) < 0.6
      && transition.middle > 0.5 && transition.middle < 75.5
      && Math.abs(transition.after) < 0.6,
      JSON.stringify(transition));
    await page.screenshot({ path: join(OUT, 'mouse-modes.png'), timeout: stepMs });
  });

  // Scene rename persists in JSON and in the exported filename.
  await step('scene name and export filename', async () => {
    await page.evaluate(() => {
      const input = document.getElementById('scene-name');
      input.value = 'Harbour Study';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await settle(page, 40);
    const state = await measure(page);
    check('scene name reaches the model', state.sceneName === 'Harbour Study', state.sceneName);
    const doc = await page.evaluate(() => window.__scene3d.sceneJSON());
    check('scene name is saved in JSON', doc.name === 'Harbour Study', String(doc.name));
    await page.evaluate(() => {
      const s = window.__scene3d;
      for (const group of s.groups()) s.setGroupVisible(group.id, true);
      for (const object of s.measure().objects) s.setVisible(object.id, true);
    });
    await settle(page, 60);
    await page.screenshot({ path: join(OUT, 'scene-name.png'), timeout: stepMs });
    const result = await page.evaluate(async () => {
      const out = await window.__scene3d.exportImage({
        source: 'camera', width: 320, height: 240, format: 'png', background: 'transparent',
      });
      return { fileName: out.fileName };
    });
    check('export filename uses the scene name',
      result.fileName === 'Harbour-Study-camera-320x240.png', result.fileName);
  });

  check('no page errors', errors.length === 0, errors.join(' | '));
  const ok = failures.length === 0;
  console.log(JSON.stringify({ ok, checks: checks.length, failures, errors, outputs: OUT }, null, 2));
  return ok;
}

try {
  const ok = await main();
  clearTimeout(hardTimer);
  await closeBrowser();
  if (!ok) process.exitCode = 1;
} catch (error) {
  clearTimeout(hardTimer);
  await closeBrowser();
  console.error(error?.stack || error);
  process.exitCode = 1;
}
