#!/usr/bin/env node
// Relative-to: First selected alignment option checks.
//
// First selected must use the first ordered selection item as the fixed
// anchor, mirroring Last selected (primary/last item), for alignment and
// anchor-edge alignment.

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
    const first = ed.addPlane();
    const second = ed.addPlane();
    ed.setTransform(first.id, { position: [100, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] });
    ed.setTransform(second.id, { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] });
    ed.selectMany([first.id, second.id]);
    await new Promise((resolve) => setTimeout(resolve, 100));
    const options = [...document.getElementById('align-relative').options]
      .map((option) => [option.value, option.textContent]);
    return { firstId: first.id, secondId: second.id, options };
  });
  check(setup.options.some(([value, label]) => value === 'first' && label === 'First selected'),
    `Relative to menu includes First selected (${JSON.stringify(setup.options.map(([, label]) => label))})`);
  check(setup.options.map(([value]) => value).join('|') === 'selection|first|last|origin',
    'First selected sits beside Selection, Last selected and Origin');

  const firstAlign = await page.evaluate(async ({ firstId, secondId }) => {
    const ed = window.__scene3d;
    ed.align('x', 'min', 'first');
    await new Promise((resolve) => setTimeout(resolve, 120));
    const objects = ed.measure().objects;
    return {
      relative: document.getElementById('align-relative').value,
      firstX: objects.find((object) => object.id === firstId)?.transform?.position?.[0]
        ?? ed.measure().objects.find((object) => object.id === firstId)?.position?.[0]
        ?? null,
      secondX: objects.find((object) => object.id === secondId)?.transform?.position?.[0]
        ?? ed.measure().objects.find((object) => object.id === secondId)?.position?.[0]
        ?? null,
      measured: objects.map((object) => object.id),
    };
  }, setup);
  // measure() objects may not include position; read matrices via API helper in next evaluate.
  const readCenters = () => page.evaluate(({ firstId, secondId }) => {
    const objects = window.__scene3d.measure().objects;
    const xOf = (id) => objects.find((object) => object.id === id)?.transform?.position?.[0] ?? null;
    return {
      first: xOf(firstId),
      second: xOf(secondId),
      relative: document.getElementById('align-relative').value,
    };
  }, setup);
  let centers = await readCenters();
  check(firstAlign.relative === 'first'
    && centers.first != null && centers.second != null
    && Math.abs(centers.first - 100) < 0.01 && Math.abs(centers.second - 100) < 0.01,
  `First selected aligns the rest to the first-selected plane and leaves it fixed (${JSON.stringify(centers)})`);

  await page.evaluate(() => window.__scene3d.undo());
  await wait(120);
  centers = await readCenters();
  check(Math.abs(centers.first - 100) < 0.01 && Math.abs(centers.second - 0) < 0.01,
    `undo restores the pre-align positions (${JSON.stringify(centers)})`);

  await page.evaluate(() => window.__scene3d.align('x', 'min', 'last'));
  await wait(120);
  centers = await readCenters();
  check(Math.abs(centers.first - 0) < 0.01 && Math.abs(centers.second - 0) < 0.01,
    `Last selected still aligns to the last-selected plane (${JSON.stringify(centers)})`);

  await page.evaluate(() => window.__scene3d.undo());
  await wait(120);
  await page.evaluate(({ firstId, secondId }) => {
    window.__scene3d.selectMany([secondId, firstId]);
  }, setup);
  await wait(100);
  await page.evaluate(() => window.__scene3d.alignToAnchor('x', 'max-to-min', 'first'));
  await wait(120);
  centers = await readCenters();
  check(Math.abs(centers.second - 0) < 0.01
    && Math.abs(centers.first - (-100)) < 0.01,
  `First selected anchor-edge alignment anchors on the first-selected plane (${JSON.stringify(centers)})`);

  await page.evaluate(() => window.__scene3d.undo());
  await wait(120);
  await page.evaluate(({ firstId, secondId }) => {
    window.__scene3d.selectMany([firstId, secondId]);
    window.__scene3d.align('x', 'min', 'last');
  }, setup);
  await wait(120);
  centers = await readCenters();
  check(Math.abs(centers.first - 0) < 0.01 && Math.abs(centers.second - 0) < 0.01,
    `swapped selection order makes Last selected follow the new last item (${JSON.stringify(centers)})`);
} catch (error) {
  errors.push(String(error?.stack || error));
} finally {
  await browser.close();
  await server.close();
}

const ok = failures.length === 0 && errors.length === 0;
console.log(JSON.stringify({ ok, checks, failures, errors }, null, 2));
process.exit(ok ? 0 : 1);
