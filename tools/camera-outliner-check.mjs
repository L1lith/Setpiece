#!/usr/bin/env node
// Camera-outliner fixes: selection-aware Make group / Delete N objects in
// camera and group context menus, camera View action, and draggable camera
// row reordering.

import { startWorkspaceServer, launchWebGLBrowser } from './gpu-harness.mjs';

const failures = [];
const errors = [];
let checks = 0;
const check = (condition, message) => {
  checks += 1;
  if (!condition) failures.push(message);
  else console.log(`  ok   ${message}`);
};
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const server = await startWorkspaceServer();
const browser = await launchWebGLBrowser();
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 800 });
  page.on('pageerror', (error) => errors.push(String(error?.stack || error)));
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
  await page.evaluateOnNewDocument(() => {
    Object.defineProperty(navigator, 'webdriver', { get: () => false });
    window.__SETPIECE_HEADLESS__ = true;
  });
  await page.goto(`${server.url}/app/scene.html`, { waitUntil: 'load', timeout: 30_000 });
  await page.waitForFunction('window.__scene3d && window.__scene3d.measure().objects.length > 0', { timeout: 30_000 });
  await wait(350);

  const setup = await page.evaluate(async () => {
    const ed = window.__scene3d;
    for (const object of ed.measure().objects) ed.remove(object.id);
    const camA = ed.addCamera({ name: 'Cam A' });
    const camB = ed.addCamera({ name: 'Cam B' });
    const p1 = ed.addPlane();
    const p2 = ed.addPlane();
    ed.selectMany([p1.id, p2.id]);
    ed.setViewMode('orbit');
    await new Promise((resolve) => setTimeout(resolve, 160));
    return {
      camA: camA.id,
      camB: camB.id,
      p1: p1.id,
      p2: p2.id,
      cameraOrder: ed.measure().cameras.list.map((camera) => camera.id),
    };
  });

  const menuFor = (selector) => page.evaluate(async (selector) => {
    const row = document.querySelector(selector);
    if (!row) return { missing: true };
    const rect = row.getBoundingClientRect();
    row.dispatchEvent(new MouseEvent('contextmenu', {
      bubbles: true, cancelable: true, clientX: Math.round(rect.left + 30), clientY: Math.round(rect.top + 10),
    }));
    await new Promise((resolve) => setTimeout(resolve, 80));
    const menu = document.getElementById('object-context-menu');
    const actions = [...menu.querySelectorAll('button[data-context-action]')]
      .map((button) => ({
        action: button.dataset.contextAction,
        label: button.querySelector('span')?.textContent?.trim() || button.textContent.trim(),
      }));
    return { actions, selectedIds: window.__scene3d.measure().selectedIds };
  }, selector);

  const cameraRow = (id) => `.object.camera[data-id="${id}"]`;
  let menu = await menuFor(cameraRow(setup.camA));
  check(menu.actions.some((entry) => entry.action === 'camera-view' && entry.label.startsWith('View')),
    `non-active camera row context menu exposes View (${JSON.stringify(menu.actions)})`);
  check(menu.actions.some((entry) => entry.action === 'make-group' && entry.label.includes('Make group')),
    'right-clicking camera while objects are selected offers Make group');
  check(menu.actions.some((entry) => entry.action === 'delete-selected-objects' && entry.label === 'Delete 2 objects'),
    'camera context menu exposes selection-aware Delete 2 objects');

  const grouped = await page.evaluate(async () => {
    const ed = window.__scene3d;
    document.querySelector('#object-context-menu button[data-context-action="make-group"]').click();
    await new Promise((resolve) => setTimeout(resolve, 180));
    return {
      groups: ed.groups(),
      selectedIds: ed.measure().selectedIds,
      selectedGroups: ed.measure().selectedGroups,
      selected: ed.measure().selected,
      groupRowText: document.querySelector('.object.group .row-count')?.textContent || '',
    };
  });
  check(grouped.groups.length === 1 && grouped.groups[0].id
    && grouped.selectedIds.length === 2 && grouped.selectedGroups.includes(grouped.groups[0].id)
    && grouped.groupRowText === '2 items',
  `camera menu Make group wraps the selected objects without clearing them (${JSON.stringify(grouped.groups)})`);

  const groupId = grouped.groups[0].id;
  const groupMenu = await menuFor(`.object.group[data-id="${groupId}"]`);
  check(groupMenu.actions.some((entry) => entry.action === 'delete-selected-objects' && entry.label === 'Delete 2 objects'),
    `group context menu exposes Delete 2 objects for its active selection (${JSON.stringify(groupMenu.actions)})`);
  check(groupMenu.actions.some((entry) => entry.action === 'ungroup'),
    'group context menu still exposes Ungroup');

  const cameraInsideSelection = await page.evaluate(async (camA) => {
    const ed = window.__scene3d;
    document.querySelector(`.object.group[data-id] .row-hit`)?.click();
    await new Promise((resolve) => setTimeout(resolve, 60));
    ed.select(camA, true);
    await new Promise((resolve) => setTimeout(resolve, 120));
    const row = document.querySelector(`.object.camera[data-id="${camA}"]`);
    const rect = row.getBoundingClientRect();
    row.dispatchEvent(new MouseEvent('contextmenu', {
      bubbles: true, cancelable: true, clientX: Math.round(rect.left + 30), clientY: Math.round(rect.top + 10),
    }));
    await new Promise((resolve) => setTimeout(resolve, 60));
    const actions = [...document.querySelectorAll('#object-context-menu button[data-context-action]')]
      .map((button) => ({
        action: button.dataset.contextAction,
        label: button.querySelector('span')?.textContent?.trim() || button.textContent.trim(),
      }));
    const before = {
      objectCount: ed.measure().objects.length,
      selected: ed.measure().selected,
      active: ed.measure().cameras.activeCameraId,
    };
    const deleteButton = document.querySelector('#object-context-menu button[data-context-action="delete-selected-objects"]');
    deleteButton?.click();
    await new Promise((resolve) => setTimeout(resolve, 180));
    const after = {
      objectCount: ed.measure().objects.length,
      groups: ed.groups().length,
      selected: ed.measure().selected,
      selectedIds: ed.measure().selectedIds,
      active: ed.measure().cameras.activeCameraId,
      cameraExists: ed.measure().cameras.list.some((camera) => camera.id === camA),
    };
    return { actions, before, after };
  }, setup.camA);
  check(cameraInsideSelection.actions.some((entry) => entry.action === 'delete-selected-objects' && entry.label === 'Delete 2 objects'),
    'camera context menu keeps Delete 2 objects inside an active camera+objects selection');
  check(cameraInsideSelection.before.objectCount === 2
    && cameraInsideSelection.after.objectCount === 0 && cameraInsideSelection.after.groups === 0
    && cameraInsideSelection.after.selected?.kind === 'camera'
    && cameraInsideSelection.after.active === setup.camA && cameraInsideSelection.after.cameraExists,
  `Delete 2 objects works with camera primary and leaves the camera selected (${JSON.stringify(cameraInsideSelection.after)})`);

  const groupDelete = await page.evaluate(async () => {
    const ed = window.__scene3d;
    const p3 = ed.addPlane();
    const p4 = ed.addPlane();
    ed.selectMany([p3.id, p4.id]);
    ed.groupSelected();
    await new Promise((resolve) => setTimeout(resolve, 120));
    const group = ed.groups()[0];
    const row = document.querySelector(`.object.group[data-id="${group.id}"]`);
    const rect = row.getBoundingClientRect();
    row.dispatchEvent(new MouseEvent('contextmenu', {
      bubbles: true, cancelable: true, clientX: Math.round(rect.left + 30), clientY: Math.round(rect.top + 10),
    }));
    await new Promise((resolve) => setTimeout(resolve, 60));
    const labelButton = document.querySelector('#object-context-menu button[data-context-action="delete-selected-objects"]');
    const label = labelButton?.querySelector('span')?.textContent?.trim() || labelButton?.textContent.trim();
    document.querySelector('#object-context-menu button[data-context-action="delete-selected-objects"]')?.click();
    await new Promise((resolve) => setTimeout(resolve, 160));
    return { label, objects: ed.measure().objects.length, groups: ed.groups().length };
  });
  check(groupDelete.label === 'Delete 2 objects' && groupDelete.objects === 0 && groupDelete.groups === 0,
    `group menu Delete 2 objects removes the group and its members (${JSON.stringify(groupDelete)})`);

  const viewAction = await page.evaluate(async (camB) => {
    const ed = window.__scene3d;
    const row = document.querySelector(`.object.camera[data-id="${camB}"]`);
    const rect = row.getBoundingClientRect();
    row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: rect.left + 30, clientY: rect.top + 10 }));
    await new Promise((resolve) => setTimeout(resolve, 60));
    document.querySelector('#object-context-menu button[data-context-action="camera-view"]')?.click();
    await new Promise((resolve) => setTimeout(resolve, 180));
    const afterView = {
      active: ed.measure().cameras.activeCameraId,
      mode: ed.measure().view.mode,
      selected: ed.measure().selected,
    };
    row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: rect.left + 30, clientY: rect.top + 10 }));
    await new Promise((resolve) => setTimeout(resolve, 60));
    const activeMenuActions = [...document.querySelectorAll('#object-context-menu button[data-context-action]')]
      .map((button) => button.dataset.contextAction);
    return { afterView, activeMenuActions };
  }, setup.camB);
  check(viewAction.afterView.active === setup.camB && viewAction.afterView.mode === 'camera'
    && viewAction.afterView.selected?.id === setup.camB,
  `camera menu View makes that camera active and enters Camera view (${JSON.stringify(viewAction.afterView)})`);
  check(!viewAction.activeMenuActions.includes('camera-view'),
    `View is omitted once that camera is already active (${JSON.stringify(viewAction.activeMenuActions)})`);

  const drag = await page.evaluate(async () => {
    const ed = window.__scene3d;
    const before = ed.measure().cameras.list.map((camera) => camera.id);
    const rows = [...document.querySelectorAll('.object.camera')];
    const sourceRow = rows[rows.length - 1];
    const targetRow = rows[0];
    const sourceId = sourceRow.dataset.id;
    const targetId = targetRow.dataset.id;
    const draggable = rows.every((row) => row.draggable === true);
    const dataTransfer = new DataTransfer();
    sourceRow.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer }));
    const rect = targetRow.getBoundingClientRect();
    targetRow.dispatchEvent(new DragEvent('dragover', {
      bubbles: true, cancelable: true, dataTransfer, clientX: rect.left + 40, clientY: rect.top + 2,
    }));
    targetRow.dispatchEvent(new DragEvent('drop', {
      bubbles: true, cancelable: true, dataTransfer, clientX: rect.left + 40, clientY: rect.top + 2,
    }));
    sourceRow.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer }));
    await new Promise((resolve) => setTimeout(resolve, 160));
    const after = ed.measure().cameras.list.map((camera) => camera.id);
    ed.undo();
    await new Promise((resolve) => setTimeout(resolve, 140));
    const undone = ed.measure().cameras.list.map((camera) => camera.id);
    return { before, after, undone, sourceId, targetId, draggable };
  });
  check(drag.draggable === true,
    'camera rows are draggable in the outliner');
  check(drag.after[0] === drag.sourceId && drag.after.join('|') !== drag.before.join('|'),
    `dragging a camera row before another reorders the camera list (${drag.before.join(',')} -> ${drag.after.join(',')})`);
  check(drag.undone.join('|') === drag.before.join('|'),
    `camera row reorder is one undo step (${drag.undone.join(',')})`);
} catch (error) {
  errors.push(String(error?.stack || error));
} finally {
  await browser.close();
  await server.close();
}

const ok = failures.length === 0 && errors.length === 0;
console.log(JSON.stringify({ ok, checks, failures, errors }, null, 2));
process.exit(ok ? 0 : 1);
