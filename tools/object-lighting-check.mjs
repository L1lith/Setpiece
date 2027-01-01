#!/usr/bin/env node
// Per-object Disable lighting checks: inspector toggle, persistence, WebGL2
// unlit program and CPU fallback parity with Editor-style unlit colours.

import { decodePNG } from '../engine/src/png-decode.js';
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
const sampleCenter = (dataUrl) => {
  const png = decodePNG(Buffer.from(dataUrl.split(',')[1], 'base64'));
  let r = 0, g = 0, b = 0, n = 0;
  const cx = Math.floor(png.width / 2);
  const cy = Math.floor(png.height / 2);
  for (let y = cy - 3; y <= cy + 3; y++) {
    for (let x = cx - 3; x <= cx + 3; x++) {
      const i = (y * png.width + x) * 4;
      r += png.data[i]; g += png.data[i + 1]; b += png.data[i + 2]; n++;
    }
  }
  return [Math.round(r / n), Math.round(g / n), Math.round(b / n)];
};
const distance = (a, b) => Math.round(Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]));
const lum = ([r, g, b]) => Math.round((r + g + b) / 3);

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
    ed.setRendererMode('webgl2');
    const plane = ed.addPlane();
    ed.setTransform(plane.id, { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] });
    ed.addWorldLight('directional', {
      name: 'Key', direction: [0, 0, -1], color: '#ffffff', intensity: 2.2, enabled: true,
    });
    ed.setWorldLighting(true);
    ed.setRenderMode('rendered');
    ed.setViewMode('orbit');
    ed.setTarget(0, 0, 0);
    ed.setView(0, 0, 1.6);
    ed.select(plane.id);
    await new Promise((resolve) => setTimeout(resolve, 260));
    const row = document.getElementById('object-disable-lighting-row');
    const checkbox = document.getElementById('object-disable-lighting');
    return {
      planeId: plane.id,
      rowHidden: row.hidden,
      checkboxChecked: checkbox.checked,
      frame: ed.lightingFrame()?.enabled ?? null,
      undo: ed.historyState().undo,
      measured: ed.measure().objects.find((object) => object.id === plane.id),
    };
  });
  check(setup.rowHidden === false && setup.checkboxChecked === false,
    'object inspector exposes an unchecked Disable lighting toggle for a normal object');
  check(setup.frame === true, 'test world lighting is active for Rendered exports');

  const exportPair = async (rendererMode, disable) => page.evaluate(async ({ rendererMode, disable }) => {
    const ed = window.__scene3d;
    ed.setRendererMode(rendererMode);
    if (ed.measure().objects[0]?.disableLighting !== disable) {
      ed.setDisableLighting(ed.measure().objects[0].id, disable);
    }
    ed.setRenderMode('rendered');
    await new Promise((resolve) => setTimeout(resolve, 250));
    const rendered = await ed.exportImage({ source: 'orbit', style: 'rendered', width: 240, height: 240, background: 'black', format: 'png' });
    const editor = await ed.exportImage({ source: 'orbit', style: 'editor', width: 240, height: 240, background: 'black', format: 'png' });
    return { rendered: rendered.dataUrl, editor: editor.dataUrl };
  }, { rendererMode, disable });

  const gpuLit = await exportPair('webgl2', false);
  const gpuLitCenter = sampleCenter(gpuLit.rendered);
  const editorCenter = sampleCenter(gpuLit.editor);
  check(distance(gpuLitCenter, editorCenter) > 25,
    `WebGL2 lit export differs from editor colours (lit ${JSON.stringify(gpuLitCenter)} vs editor ${JSON.stringify(editorCenter)})`);

  const toggle = await page.evaluate(async () => {
    const ed = window.__scene3d;
    const checkbox = document.getElementById('object-disable-lighting');
    checkbox.checked = true;
    checkbox.dispatchEvent(new Event('change', { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 220));
    return {
      measured: ed.measure().objects.find((object) => object.id === ed.measure().selected?.id),
      checked: checkbox.checked,
      scene: (await ed.sceneJSON()).objects.find((object) => object.id === ed.measure().selected?.id),
      history: ed.historyState(),
    };
  });
  check(toggle.measured?.disableLighting === true && toggle.checked === true,
    'clicking Disable lighting writes disableLighting onto the object');
  check(toggle.scene?.disableLighting === true,
    'scene.json persists disableLighting: true');
  check(toggle.history.undo === setup.undo + 1,
    `Disable lighting adds exactly one undo step (${setup.undo} -> ${toggle.history.undo})`);

  const gpuUnlit = await exportPair('webgl2', true);
  const gpuUnlitCenter = sampleCenter(gpuUnlit.rendered);
  check(distance(gpuUnlitCenter, editorCenter) <= 4,
    `WebGL2 unlit object matches editor colours (${JSON.stringify(gpuUnlitCenter)} vs ${JSON.stringify(editorCenter)})`);

  const cpuLit = await exportPair('cpu', false);
  const cpuLitCenter = sampleCenter(cpuLit.rendered);
  check(distance(cpuLitCenter, editorCenter) > 25,
    `CPU lit export still shades the object (${JSON.stringify(cpuLitCenter)} vs ${JSON.stringify(editorCenter)})`);
  const cpuUnlit = await exportPair('cpu', true);
  const cpuUnlitCenter = sampleCenter(cpuUnlit.rendered);
  check(distance(cpuUnlitCenter, editorCenter) <= 4,
    `CPU unlit export matches editor colours (${JSON.stringify(cpuUnlitCenter)} vs ${JSON.stringify(editorCenter)})`);

  const cameraHidden = await page.evaluate(async () => {
    const ed = window.__scene3d;
    ed.setRendererMode('webgl2');
    ed.select('camera');
    await new Promise((resolve) => setTimeout(resolve, 100));
    const cameraHidden = document.getElementById('object-disable-lighting-row').hidden;
    ed.select(ed.measure().objects.find((object) => object.kind !== 'light').id);
    await new Promise((resolve) => setTimeout(resolve, 100));
    const objectHidden = document.getElementById('object-disable-lighting-row').hidden;
    const beforeUndo = ed.measure().objects.find((object) => object.kind !== 'light')?.disableLighting === true;
    ed.undo();
    await new Promise((resolve) => setTimeout(resolve, 140));
    const afterUndo = ed.measure().objects.find((object) => object.kind !== 'light')?.disableLighting === true;
    ed.redo();
    await new Promise((resolve) => setTimeout(resolve, 140));
    const afterRedo = ed.measure().objects.find((object) => object.kind !== 'light')?.disableLighting === true;
    return { cameraHidden, objectHidden, beforeUndo, afterUndo, afterRedo };
  });
  check(cameraHidden.cameraHidden === true, 'camera selection hides Disable lighting');
  check(cameraHidden.objectHidden === false, 'returning to an object shows Disable lighting again');
  check(cameraHidden.beforeUndo === true && cameraHidden.afterUndo === false && cameraHidden.afterRedo === true,
    `undo/redo round-trips the Disable lighting flag (${JSON.stringify(cameraHidden)})`);

  const roundtrip = await page.evaluate(async () => {
    const ed = window.__scene3d;
    const plane = ed.measure().objects.find((object) => object.kind !== 'light');
    ed.setDisableLighting(plane.id, true);
    await new Promise((resolve) => setTimeout(resolve, 120));
    const dataUrl = await ed.exportProjectDataUrl();
    const bytes = Uint8Array.from(atob(dataUrl.split(',')[1]), (char) => char.charCodeAt(0));
    await ed.importProjectBytes(bytes, 'unlit-roundtrip.setpiece.zip', { force: true });
    await new Promise((resolve) => setTimeout(resolve, 900));
    ed.setRendererMode('webgl2');
    ed.setRenderMode('rendered');
    ed.select(ed.measure().objects.find((object) => object.kind !== 'light').id);
    await new Promise((resolve) => setTimeout(resolve, 200));
    const rendered = await ed.exportImage({ source: 'orbit', style: 'rendered', width: 240, height: 240, background: 'black', format: 'png' });
    const editor = await ed.exportImage({ source: 'orbit', style: 'editor', width: 240, height: 240, background: 'black', format: 'png' });
    const planeAfter = ed.measure().objects.find((object) => object.kind !== 'light');
    return {
      flag: planeAfter?.disableLighting,
      checkbox: document.getElementById('object-disable-lighting').checked,
      unlitRowHidden: document.getElementById('object-disable-lighting-row').hidden,
      rendered: rendered.dataUrl,
      editor: editor.dataUrl,
    };
  });
  const reloadedCenter = sampleCenter(roundtrip.rendered);
  const reloadedEditor = sampleCenter(roundtrip.editor);
  check(roundtrip.flag === true && roundtrip.checkbox === true && roundtrip.unlitRowHidden === false,
    'project bundle round-trip restores disableLighting and the inspector toggle');
  check(distance(reloadedCenter, reloadedEditor) <= 4,
    `reloaded unlit object still renders in editor colours (${JSON.stringify(reloadedCenter)} vs ${JSON.stringify(reloadedEditor)})`);
} catch (error) {
  errors.push(String(error?.stack || error));
} finally {
  await browser.close();
  await server.close();
}

const ok = failures.length === 0 && errors.length === 0;
console.log(JSON.stringify({ ok, checks, failures, errors }, null, 2));
process.exit(ok ? 0 : 1);
