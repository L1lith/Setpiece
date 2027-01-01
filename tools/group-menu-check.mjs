#!/usr/bin/env node
// Outliner group context-menu checks.
//
// Selecting two or more objects/groups must offer Make group when any selected
// object or group row is right-clicked, and right-clicking any group row must
// always offer Ungroup regardless of the current selection. Grouping selected
// group rows wraps the groups as units rather than flattening their members.

import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { startWorkspaceServer, launchWebGLBrowser } from './gpu-harness.mjs';

const OUT = 'out/group-menu-check';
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
const menuState = (page) => page.evaluate(() => ({
  hidden: document.getElementById('object-context-menu').hidden,
  items: [...document.querySelectorAll('#object-context-menu button')].map((button) => ({
    action: button.dataset.contextAction || '',
    text: button.querySelector('span')?.textContent || button.textContent,
  })),
}));
const rightClick = async (page, selector) => {
  await page.click(selector, { button: 'right' });
  await wait(130);
  return menuState(page);
};
const closeMenu = (page) => page.keyboard.press('Escape');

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
  await wait(350);
  const ids = await page.evaluate(async () => {
    const ed = window.__scene3d;
    for (const object of ed.measure().objects) ed.remove(object.id);
    for (let index = 0; index < 4; index++) ed.addPlane();
    await new Promise((resolve) => setTimeout(resolve, 200));
    const list = ed.measure().objects.map((object) => object.id);
    ed.selectMany([list[0], list[1]]);
    ed.groupSelected(); // group G1: ids[0], ids[1]
    ed.selectMany([list[2], list[3]]);
    ed.groupSelected(); // group G2: ids[2], ids[3] (sibling top-level group)
    ed.selectMany([]);
    await new Promise((resolve) => setTimeout(resolve, 200));
    return { list, groups: ed.groups().map((group) => group.id) };
  });
  const [g1, g2] = ids.groups;
  check(ids.groups.length === 2,
    `two existing groups are available for selection tests (${JSON.stringify(ids.groups)})`);

  // Single object right-click: Make group is absent.
  let menu = await rightClick(page, `.object[data-id="${ids.list[0]}"] .row-hit`);
  check(menu.items.some((item) => item.action === 'rename')
    && !menu.items.some((item) => item.action === 'make-group')
    && !menu.items.some((item) => item.action === 'ungroup'),
  `single object context menu omits Make group (${JSON.stringify(menu.items)})`);
  await closeMenu(page);

  // Two objects selected: Make group is present and groups them in one step.
  await page.evaluate((selection) => window.__scene3d.selectMany(selection), ids.list.slice(0, 2));
  await wait(120);
  menu = await rightClick(page, `.object[data-id="${ids.list[0]}"] .row-hit`);
  const makeItem = menu.items.find((item) => item.action === 'make-group');
  check(makeItem?.text === 'Make group' && menu.items.some((item) => item.action === 'duplicate'),
    `two selected objects offer Make group with the expected label (${JSON.stringify(menu.items)})`);
  await page.screenshot({ path: join(OUT, 'object-make-group.png'), timeout: 30_000 });
  await page.click('#object-context-menu [data-context-action="make-group"]');
  await wait(220);
  const grouped = await page.evaluate(() => {
    const measured = window.__scene3d.measure();
    return {
      groups: measured.groups,
      objects: measured.objects.map((object) => ({ id: object.id, groupId: object.groupId })),
      selectedGroups: measured.selectedGroups,
    };
  });
  check(grouped.groups.length === 3
    && grouped.objects.filter((object) => object.id === ids.list[0] || object.id === ids.list[1])
      .every((object) => object.groupId === grouped.groups[2].id)
    && grouped.selectedGroups.length === 1 && grouped.selectedGroups[0] === grouped.groups[2].id,
  `Make group creates one group containing both selected objects (${JSON.stringify(grouped)})`);
  await page.evaluate(() => window.__scene3d.undo());
  await wait(220);
  check((await page.evaluate(() => window.__scene3d.groups().length)) === 2,
    'undo removes a context-menu Make group and restores the previous groups');

  // Two group rows selected: both context menus offer Make group, which wraps
  // the groups as nested units without flattening their members.
  await page.click(`.object.group[data-id="${g1}"] .row-hit`);
  await wait(120);
  await page.evaluate((groupId) => {
    document.querySelector(`.object.group[data-id="${groupId}"] .row-hit`)
      .dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true }));
  }, g2);
  await wait(180);
  const bothGroups = await page.evaluate(() => window.__scene3d.measure().selectedGroups);
  check(bothGroups.length === 2 && bothGroups.includes(ids.groups[0]) && bothGroups.includes(ids.groups[1]),
    `Ctrl-clicking two group rows tracks both groups as selected units (${JSON.stringify(bothGroups)})`);
  menu = await rightClick(page, `.object.group[data-id="${g1}"] .row-hit`);
  check(menu.items.some((item) => item.action === 'make-group')
    && menu.items.some((item) => item.action === 'ungroup'),
  `group context menu with two selected groups offers Make group and Ungroup (${JSON.stringify(menu.items)})`);
  await page.screenshot({ path: join(OUT, 'group-menu.png'), timeout: 30_000 });
  await page.click('#object-context-menu [data-context-action="make-group"]');
  await wait(240);
  const wrapped = await page.evaluate(() => {
    const ed = window.__scene3d;
    const measured = ed.measure();
    return {
      groups: measured.groups,
      objects: measured.objects.map((object) => ({ id: object.id, groupId: object.groupId })),
      selectedGroups: measured.selectedGroups,
    };
  });
  const parentGroup = wrapped.groups.find((group) => group.id === wrapped.selectedGroups[0]);
  const firstGroup = wrapped.groups.find((group) => group.id === g1);
  const secondGroup = wrapped.groups.find((group) => group.id === g2);
  check(wrapped.groups.length === 3 && parentGroup && firstGroup?.parentId === parentGroup.id
    && secondGroup?.parentId === parentGroup.id
    && wrapped.objects.filter((object) => ids.list.slice(0, 2).includes(object.id)).every((object) => object.groupId === g1)
    && wrapped.objects.filter((object) => ids.list.slice(2).includes(object.id)).every((object) => object.groupId === g2),
  `Make group wraps selected group rows as nested groups (${JSON.stringify(wrapped)})`);

  // Right-click a group while an unrelated object is selected: Ungroup must
  // still be present and remove that clicked group.
  const solo = await page.evaluate(() => {
    const ed = window.__scene3d;
    for (const object of ed.measure().objects) ed.remove(object.id);
    ed.addPlane(); ed.addPlane(); ed.addPlane();
    const objects = ed.measure().objects;
    ed.selectMany([objects[0].id, objects[1].id]);
    ed.groupSelected();
    const groupId = ed.groups()[0].id;
    ed.select(objects[2].id); // unrelated selection
    return { groupId, unrelated: objects[2].id };
  });
  await wait(180);
  const beforeUngroup = await page.evaluate(() => window.__scene3d.measure().selected);
  menu = await rightClick(page, `.object.group[data-id="${solo.groupId}"] .row-hit`);
  check(menu.items.some((item) => item.action === 'ungroup'),
    `right-clicking a group while another object is selected still offers Ungroup (${JSON.stringify(menu.items)})`);
  await page.click('#object-context-menu [data-context-action="ungroup"]');
  await wait(240);
  const ungrouped = await page.evaluate(() => {
    const measured = window.__scene3d.measure();
    return { groups: measured.groups, objects: measured.objects.map((object) => object.groupId || null) };
  });
  check(ungrouped.groups.length === 0 && ungrouped.objects.every((groupId) => groupId === null),
    `Ungroup promotes the clicked group's children and removes the group (${JSON.stringify(ungrouped)})`);
  await page.evaluate(() => window.__scene3d.undo());
  await wait(220);
  check((await page.evaluate(() => window.__scene3d.groups().length)) === 1,
    `undo restores the group removed by Ungroup (${beforeUngroup ? 'selection had anchor' : 'no anchor'})`);

  // Group + loose object selected: Make group from either row includes both
  // units, and nested group ungrouping promotes only one level.
  const mixed = await page.evaluate(async () => {
    const ed = window.__scene3d;
    for (const object of ed.measure().objects) ed.remove(object.id);
    ed.addPlane(); ed.addPlane(); ed.addPlane();
    const objects = ed.measure().objects;
    ed.selectMany([objects[0].id, objects[1].id]);
    ed.groupSelected();
    const groupId = ed.groups()[0].id;
    ed.selectMany([]);
    await new Promise((resolve) => setTimeout(resolve, 80));
    return { groupId, looseId: objects[2].id, memberId: objects[0].id };
  });
  await page.click(`.object.group[data-id="${mixed.groupId}"] .row-hit`);
  await wait(100);
  await page.evaluate((id) => {
    document.querySelector(`.object[data-id="${id}"] .row-hit`)
      .dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true }));
  }, mixed.looseId);
  await wait(160);
  menu = await rightClick(page, `.object[data-id="${mixed.looseId}"] .row-hit`);
  check(menu.items.some((item) => item.action === 'make-group'),
    `group + loose object selection offers Make group on the selected object row (${JSON.stringify(menu.items)})`);
  await page.click('#object-context-menu [data-context-action="make-group"]');
  await wait(240);
  const mixedResult = await page.evaluate(() => {
    const measured = window.__scene3d.measure();
    return {
      groups: measured.groups,
      selectedGroups: measured.selectedGroups,
      objects: measured.objects.map((object) => ({ id: object.id, groupId: object.groupId })),
    };
  });
  const mixedParentId = mixedResult.selectedGroups[0];
  const mixedParent = mixedResult.groups.find((group) => group.id === mixedParentId);
  const mixedChild = mixedResult.groups.find((group) => group.id === mixed.groupId);
  const mixedLoose = mixedResult.objects.find((object) => object.id === mixed.looseId);
  check(mixedParent && mixedChild?.parentId === mixedParent.id
    && mixedLoose?.groupId === mixedParent.id
    && mixedResult.objects.find((object) => object.id === mixed.memberId)?.groupId === mixed.groupId,
  `group + loose object Make group nests the group and adds only the loose object (${JSON.stringify(mixedResult)})`);

  // Nested group Ungroup promotes direct children one level, keeping the
  // parent group alive.
  await page.evaluate((groupId) => window.__scene3d.selectMany([groupId]), mixed.groupId); // no-op id; selection irrelevant
  menu = await rightClick(page, `.object.group[data-id="${mixed.groupId}"] .row-hit`);
  await page.click('#object-context-menu [data-context-action="ungroup"]');
  await wait(240);
  const nestedUngrouped = await page.evaluate(() => {
    const measured = window.__scene3d.measure();
    return {
      groups: measured.groups,
      objects: measured.objects.map((object) => ({ id: object.id, groupId: object.groupId })),
    };
  });
  check(!nestedUngrouped.groups.some((group) => group.id === mixed.groupId)
    && nestedUngrouped.groups.some((group) => group.id === mixedParentId)
    && nestedUngrouped.objects.filter((object) => object.id !== mixed.looseId).every((object) => object.groupId === mixedParentId),
  `ungrouping a nested group promotes its objects into the parent group (${JSON.stringify(nestedUngrouped)})`);
} catch (error) {
  errors.push(String(error?.stack || error));
} finally {
  await browser.close();
  await server.close();
}

const ok = failures.length === 0 && errors.length === 0;
console.log(JSON.stringify({ ok, checks, failures, errors, outputs: OUT }, null, 2));
process.exit(ok ? 0 : 1);
