#!/usr/bin/env node
// Multi-world project checks: opt-in setting, hidden-until-enabled selector,
// adding/switching/removing worlds, separate object trees + world settings,
// schema normalization, and project bundle round-trip preservation.

import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  defaultWorldsSection,
  migrateSceneDocument,
  normalizeWorldsSection,
} from '../engine/src/scene-schema.js';
import { startWorkspaceServer, launchWebGLBrowser } from './gpu-harness.mjs';

const OUT = 'out/multi-world-check';
mkdirSync(OUT, { recursive: true });
const failures = [];
const errors = [];
let checks = 0;
const check = (condition, message) => {
  checks += 1;
  if (!condition) failures.push(message);
  else console.log(`  ok   ${message}`);
};
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// --- Schema normalization ---------------------------------------------------
{
  const defaults = defaultWorldsSection();
  check(defaults.enabled === false && defaults.activeWorldId === null
    && defaults.worlds.length === 0,
  'multi-world defaults to disabled with no alternate worlds');
  const legacy = migrateSceneDocument({ format: 'setpiece.scene', version: 2, objects: [] });
  check(!('worlds' in legacy), 'legacy single-world documents stay free of a worlds section');

  const source = {
    format: 'setpiece.scene',
    version: 2,
    worlds: {
      enabled: true,
      activeWorldId: 'cave',
      worlds: [
        {
          id: 'overworld',
          name: 'Overworld',
          objects: [{ id: 'object5', name: 'Tree', kind: 'shape', matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 10, 20, 30, 1] }],
          groups: [{ id: 'group2', name: 'Forest', order: 0 }],
          cameras: [{ id: 'camera', name: 'Main', matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] }],
          activeCameraId: 'camera',
          world: { lighting: { enabled: true, ambientIntensity: 0.4 } },
        },
        {
          id: 'cave',
          name: 'Cave',
          objects: [{ id: 'object9', name: 'Rock', kind: 'shape', matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] }],
          cameras: [{ id: 'camera3', name: 'Cave Cam', matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] }],
          activeCameraId: 'camera3',
          world: { lighting: { enabled: false, ambientIntensity: 0.1 } },
        },
      ],
    },
  };
  const migrated = migrateSceneDocument(source);
  const cave = migrated.worlds.worlds.find((world) => world.id === 'cave');
  const overworld = migrated.worlds.worlds.find((world) => world.id === 'overworld');
  check(migrated.worlds.enabled === true && migrated.worlds.activeWorldId === 'cave'
    && migrated.worlds.worlds.length === 2
    && overworld.objects[0].id === 'object5' && overworld.groups[0].id === 'group2'
    && cave.objects[0].id === 'object9' && cave.activeCameraId === 'camera3'
    && overworld.world.lighting.enabled === true && cave.world.lighting.enabled === false,
  'worlds normalize with independent objects, groups, cameras and world settings');
  const duplicate = normalizeWorldsSection({
    worlds: {
      enabled: true,
      activeWorldId: 'missing',
      worlds: [{ id: 'same', name: 'A' }, { id: 'same', name: 'B' }],
    },
  });
  check(duplicate.worlds.length === 2 && new Set(duplicate.worlds.map((world) => world.id)).size === 2
    && duplicate.activeWorldId === duplicate.worlds[0].id,
  `world ids are unique and a missing active id falls back to the first world (${JSON.stringify(duplicate.worlds.map((world) => world.id))})`);
  source.worlds.worlds[0].name = 'Mutated';
  check(overworld.name === 'Overworld',
    'normalized worlds deep-clone authored payloads away from the input document');
}

// --- Browser UI, switching, persistence -------------------------------------
const server = await startWorkspaceServer();
const browser = await launchWebGLBrowser();
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 800 });
  page.on('dialog', (dialog) => dialog.accept());
  page.on('pageerror', (error) => errors.push(String(error?.stack || error)));
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
  await page.evaluateOnNewDocument(() => {
    Object.defineProperty(navigator, 'webdriver', { get: () => false });
    window.__SETPIECE_HEADLESS__ = true;
  });
  await page.goto(`${server.url}/app/scene.html`, { waitUntil: 'load', timeout: 30_000 });
  await page.waitForFunction('window.__scene3d && window.__scene3d.measure().objects.length > 0', { timeout: 30_000 });
  await wait(450);

  const initial = await page.evaluate(() => ({
    multiWorld: window.__scene3d.measure().multiWorld,
    switcherHidden: document.getElementById('world-switcher').hidden,
    checkbox: document.getElementById('multi-world-enabled').checked,
    checkboxExists: Boolean(document.getElementById('multi-world-enabled')),
    objectIds: window.__scene3d.measure().objects.map((object) => object.id),
    world1Id: window.__scene3d.measure().multiWorld.activeWorldId,
  }));
  check(initial.checkboxExists && initial.checkbox === false
    && initial.multiWorld.enabled === false && initial.multiWorld.worlds.length === 0,
  `Enable Multi-World Project exists in Settings, unchecked by default (${JSON.stringify(initial.multiWorld)})`);
  check(initial.switcherHidden === true && initial.multiWorld.worlds.length === 0,
    'world selector is hidden while multi-world is disabled');

  const enabled = await page.evaluate(async () => {
    const ed = window.__scene3d;
    document.getElementById('settings-open').click();
    const checkbox = document.getElementById('multi-world-enabled');
    checkbox.checked = true;
    checkbox.dispatchEvent(new Event('change', { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 280));
    const select = document.getElementById('world-select');
    return {
      multiWorld: ed.measure().multiWorld,
      switcherHidden: document.getElementById('world-switcher').hidden,
      options: [...select.options].map((option) => [option.value, option.textContent]),
      value: select.value,
      removeDisabled: document.getElementById('world-remove').disabled,
      objectIds: ed.measure().objects.map((object) => object.id),
    };
  });
  check(enabled.multiWorld.enabled === true && enabled.multiWorld.worlds.length === 1
    && enabled.multiWorld.worlds[0].name === 'World 1' && enabled.multiWorld.worlds[0].objects === 1
    && enabled.objectIds.length === initial.objectIds.length,
  `enabling initializes World 1 from the current scene (${JSON.stringify(enabled.multiWorld)})`);
  check(enabled.switcherHidden === false && enabled.options.length === 1
    && enabled.options[0][1] === 'World 1' && enabled.removeDisabled === true,
  'enabling reveals the world selector and disables deleting the only world');

  const added = await page.evaluate(async () => {
    const ed = window.__scene3d;
    document.getElementById('world-add').click();
    await new Promise((resolve) => setTimeout(resolve, 340));
    return {
      multiWorld: ed.measure().multiWorld,
      objects: ed.measure().objects.map((object) => object.id),
      value: document.getElementById('world-select').value,
      options: [...document.getElementById('world-select').options].map((option) => [option.value, option.textContent]),
      removeDisabled: document.getElementById('world-remove').disabled,
    };
  });
  const secondWorldId = added.multiWorld.activeWorldId;
  const firstWorldId = enabled.multiWorld.activeWorldId;
  check(added.multiWorld.worlds.length === 2 && secondWorldId !== firstWorldId
    && added.multiWorld.worlds[1].name === 'World 2' && added.multiWorld.worlds[1].active === true
    && added.objects.length === 0 && added.value === secondWorldId && added.removeDisabled === false,
  `+ World adds and switches to an empty World 2 (${JSON.stringify(added.multiWorld)})`);

  const world2 = await page.evaluate(async () => {
    const ed = window.__scene3d;
    const plane = ed.addPlane();
    const tiger = await ed.addDocument('inkscape/tiger.svg');
    await new Promise((resolve) => setTimeout(resolve, 280));
    ed.selectMany([plane.id, tiger.id]);
    ed.groupSelected();
    ed.setWorldLighting(true);
    await new Promise((resolve) => setTimeout(resolve, 260));
    return {
      planeId: plane.id,
      tigerId: tiger.id,
      objects: ed.measure().objects.map((object) => object.id),
      groups: ed.groups().map((group) => group.id),
      lighting: ed.worldState().settings.lighting.enabled,
      lightingCheckbox: document.getElementById('world-lighting-enabled').checked,
      worlds: ed.worlds(),
    };
  });
  check(world2.objects.length === 2 && world2.objects.includes(world2.planeId) && world2.objects.includes(world2.tigerId)
    && world2.tigerId !== initial.objectIds[0] && !world2.objects.includes(initial.objectIds[0]),
  `World 2 owns a separate object tree with global-unique object ids (${world2.objects.join(',')})`);
  check(world2.groups.length === 1 && world2.worlds.find((entry) => entry.id === firstWorldId).objects === 1
    && world2.worlds.find((entry) => entry.id === secondWorldId).objects === 2,
  `World 2 groups stay local to that world (${JSON.stringify(world2.worlds)})`);
  check(world2.lighting === true && world2.lightingCheckbox === true,
    'World 2 environment settings are independent and reflected in the World panel');
  await page.screenshot({ path: join(OUT, 'world-switcher.png'), timeout: 30_000 });

  const switched = await page.evaluate(async (firstWorldId) => {
    const ed = window.__scene3d;
    const select = document.getElementById('world-select');
    select.value = firstWorldId;
    select.dispatchEvent(new Event('change', { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 420));
    return {
      multiWorld: ed.measure().multiWorld,
      objects: ed.measure().objects.map((object) => object.id),
      groups: ed.groups().map((group) => group.id),
      lighting: ed.worldState().settings.lighting.enabled,
      lightingCheckbox: document.getElementById('world-lighting-enabled').checked,
      value: document.getElementById('world-select').value,
      history: ed.historyState(),
      cameraEffectHidden: document.getElementById('camera-effect-view').hidden,
    };
  }, firstWorldId);
  check(switched.multiWorld.activeWorldId === firstWorldId
    && switched.objects.length === 1 && switched.objects[0] === initial.objectIds[0]
    && switched.groups.length === 0 && switched.value === firstWorldId,
  `selector switches back to World 1 and restores its original object tree (${switched.objects.join(',')})`);
  check(switched.lighting === false && switched.lightingCheckbox === false,
    'World 1 keeps its own lighting settings after switching back');
  check(switched.history.undo === 0 && switched.history.redo === 0,
    'switching worlds clears undo/redo so snapshots cannot leak between worlds');

  const switchedBack = await page.evaluate(async (secondWorldId) => {
    const ed = window.__scene3d;
    ed.switchWorld(secondWorldId);
    await new Promise((resolve) => setTimeout(resolve, 380));
    const tigerEntry = ed.measure().objects.find((object) => object.id !== 'object1' && object.name?.toLowerCase().includes('tiger'));
    return {
      objects: ed.measure().objects.map((object) => object.id),
      groups: ed.groups().map((group) => group.id),
      lighting: ed.worldState().settings.lighting.enabled,
      active: ed.measure().multiWorld.activeWorldId,
      tigerId: tigerEntry?.id || null,
      renderEntries: ed.measure().render?.entries || [],
    };
  }, secondWorldId);
  check(switchedBack.active === secondWorldId && switchedBack.objects.length === 2
    && switchedBack.groups.length === 1 && switchedBack.lighting === true,
  `switching forward restores World 2's objects, groups and lighting (${switchedBack.objects.join(',')})`);
  check(switchedBack.tigerId && switchedBack.renderEntries.length >= 1,
    `World 2's imported SVG asset survives the round-trip into the render tree (${switchedBack.tigerId})`);

  const toggled = await page.evaluate(async () => {
    const ed = window.__scene3d;
    const checkbox = document.getElementById('multi-world-enabled');
    checkbox.checked = false;
    checkbox.dispatchEvent(new Event('change', { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 200));
    const offHidden = document.getElementById('world-switcher').hidden;
    const offWorlds = ed.measure().multiWorld.worlds.length;
    checkbox.checked = true;
    checkbox.dispatchEvent(new Event('change', { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 220));
    return {
      offHidden,
      offWorlds,
      onHidden: document.getElementById('world-switcher').hidden,
      onWorlds: ed.measure().multiWorld.worlds.length,
      options: [...document.getElementById('world-select').options].length,
    };
  });
  check(toggled.offHidden === true && toggled.offWorlds === 2
    && toggled.onHidden === false && toggled.onWorlds === 2 && toggled.options === 2,
  'disabling hides the selector without losing worlds; re-enabling shows them again');

  const serialized = await page.evaluate(async (firstWorldId) => {
    const ed = window.__scene3d;
    ed.switchWorld(firstWorldId);
    await new Promise((resolve) => setTimeout(resolve, 300));
    const doc = await ed.sceneJSON();
    const dataUrl = await ed.exportProjectDataUrl();
    return {
      active: ed.measure().multiWorld.activeWorldId,
      worldsSection: doc.worlds,
      topObjects: doc.objects.map((object) => object.id),
      dataUrl,
    };
  }, firstWorldId);
  const savedWorld1 = serialized.worldsSection?.worlds?.find((world) => world.id === firstWorldId);
  const savedWorld2 = serialized.worldsSection?.worlds?.find((world) => world.id === secondWorldId);
  check(serialized.worldsSection?.enabled === true && serialized.worldsSection.activeWorldId === firstWorldId
    && serialized.worldsSection.worlds.length === 2 && serialized.topObjects.length === 1
    && savedWorld1?.world?.lighting?.enabled === false
    && savedWorld2?.world?.lighting?.enabled === true
    && savedWorld2?.objects?.length === 2,
  `scene.json saves all worlds, their independent environment and mirrors the active world (${JSON.stringify({
    active: serialized.active,
    w1: savedWorld1?.objects?.length,
    w2: savedWorld2?.objects?.length,
  })})`);
  await page.evaluate(async (dataUrl) => {
    const bytes = Uint8Array.from(atob(dataUrl.split(',')[1]), (char) => char.charCodeAt(0));
    await window.__scene3d.importProjectBytes(bytes, 'multi-world-roundtrip.setpiece.zip', { force: true });
    await new Promise((resolve) => setTimeout(resolve, 950));
  }, serialized.dataUrl);
  const reloaded = await page.evaluate(async (secondWorldId) => {
    const ed = window.__scene3d;
    const initial = {
      multiWorld: ed.measure().multiWorld,
      objects: ed.measure().objects.map((object) => object.id),
      switcherHidden: document.getElementById('world-switcher').hidden,
      checkbox: document.getElementById('multi-world-enabled').checked,
      options: [...document.getElementById('world-select').options].map((option) => option.textContent),
      lighting: ed.worldState().settings.lighting.enabled,
    };
    ed.switchWorld(secondWorldId);
    await new Promise((resolve) => setTimeout(resolve, 420));
    const second = {
      multiWorld: ed.measure().multiWorld,
      objects: ed.measure().objects.map((object) => object.id),
      groups: ed.groups().map((group) => group.id),
      lighting: ed.worldState().settings.lighting.enabled,
      renderEntries: ed.measure().render?.entries || [],
    };
    return { initial, second };
  }, secondWorldId);
  check(reloaded.initial.multiWorld.enabled === true && reloaded.initial.multiWorld.worlds.length === 2
    && reloaded.initial.multiWorld.activeWorldId === firstWorldId
    && reloaded.initial.objects.length === 1 && reloaded.initial.checkbox === true
    && reloaded.initial.switcherHidden === false && reloaded.initial.lighting === false
    && reloaded.initial.options.length === 2,
  `project bundle reload restores the multi-world setting, active world and selector options (${JSON.stringify(reloaded.initial.multiWorld)})`);
  check(reloaded.second.multiWorld.activeWorldId === secondWorldId
    && reloaded.second.objects.length === 2 && reloaded.second.groups.length === 1
    && reloaded.second.lighting === true && reloaded.second.renderEntries.length >= 1,
  `reloaded World 2 restores its objects, group, lighting and imported asset (${reloaded.second.objects.join(',')})`);

  const removed = await page.evaluate(async () => {
    const ed = window.__scene3d;
    const before = ed.measure().multiWorld.worlds.length;
    document.getElementById('world-remove').click();
    await new Promise((resolve) => setTimeout(resolve, 380));
    return {
      before,
      after: ed.measure().multiWorld,
      objects: ed.measure().objects.map((object) => object.id),
      options: [...document.getElementById('world-select').options].map((option) => option.textContent),
      removeDisabled: document.getElementById('world-remove').disabled,
      history: ed.historyState(),
    };
  });
  check(removed.before === 2 && removed.after.worlds.length === 1
    && removed.after.worlds[0].id !== secondWorldId
    && removed.objects.length === 1 && removed.options.length === 1 && removed.removeDisabled === true,
  `deleting the active world falls back to the remaining world and disables delete (${JSON.stringify(removed.after.worlds)})`);
  check(removed.history.undo === 0 && removed.history.redo === 0,
    'deleting a world clears history rather than keeping cross-world undo entries');
} catch (error) {
  errors.push(String(error?.stack || error));
} finally {
  await browser.close();
  await server.close();
}

const ok = failures.length === 0 && errors.length === 0;
console.log(JSON.stringify({ ok, checks, failures, errors, outputs: OUT }, null, 2));
process.exit(ok ? 0 : 1);
