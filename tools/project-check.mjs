#!/usr/bin/env node
// Round-trip check for project save/load.
//
// Covers the four paths the editor and the future web runtime share:
//   1. serialize the live scene to the manifest format
//   2. save it to OPFS, mutate the editor, and reopen it
//   3. export a portable bundle and import it back
//   4. load the same scene.json over HTTP with relative asset URLs
//
// File System Access cannot be driven without a user picker; OPFS uses the same
// FileSystemDirectoryHandle API, so the directory writer/reader path is
// exercised. The FSA-specific parts are the picker and the remembered handle.

import puppeteer from 'puppeteer';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, extname, join, normalize } from 'node:path';
import { strFromU8, unzipSync } from '../app/vendor/fflate.js';
import { normalizeProjectPath } from '../app/project.js';
import { SCENE_VERSION } from '../engine/src/scene-schema.js';

const OUT = 'out/project-check';
const WEB = join(OUT, 'web');
const WEB_URL = `${OUT}/web`;
const root = process.cwd();
// Software SwiftShader can spend tens of seconds compositing the embedded
// water-demo iframe and its screenshots on a busy CI host; these budgets are
// still short enough to fail a real hang.
const overallMs = 240_000;
const stepMs = 45_000;

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
};

await rm(OUT, { recursive: true, force: true });
await mkdir(WEB, { recursive: true });
await writeFile(join(OUT, 'frame.html'), `<!doctype html>
<html><body style="margin:0;background:#101216">
<iframe id="editor-frame" src="/app/scene.html?water=1" style="border:0;width:100vw;height:100vh"></iframe>
</body></html>
`);

let browser;
let hardTimer;

function killBrowser() {
  try {
    const child = browser?.process?.();
    if (child && !child.killed) child.kill('SIGKILL');
  } catch {
    // already gone
  }
}

async function closeBrowser() {
  if (!browser) return;
  try {
    await Promise.race([browser.close(), new Promise((resolve) => setTimeout(resolve, 4_000))]);
  } catch {
    // force-kill below
  }
  killBrowser();
  browser = undefined;
}

async function step(name, fn) {
  const started = Date.now();
  process.stderr.write(`[project-check] ${name} ... `);
  try {
    const result = await fn();
    process.stderr.write(`ok (${Date.now() - started} ms)\n`);
    return result;
  } catch (error) {
    process.stderr.write(`FAIL (${Date.now() - started} ms): ${error?.message || error}\n`);
    throw error;
  }
}

function fail(message) {
  throw new Error(message);
}

function nearly(a, b, tolerance = 1e-9) {
  return Math.abs(a - b) <= tolerance;
}

function compareMatrices(a, b, label) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) fail(`${label}: matrix shape`);
  for (let i = 0; i < a.length; i++) {
    if (!nearly(Number(a[i]), Number(b[i]))) fail(`${label}: matrix[${i}] ${a[i]} != ${b[i]}`);
  }
}

function summary(measure) {
  return {
    camera: {
      matrix: measure.camera.matrix,
      fov: measure.camera.fov,
      lens: measure.camera.lens,
      resolution: measure.camera.resolution,
      warp: measure.camera.warp,
      orthoHeight: measure.camera.orthoHeight,
    },
    objects: measure.objects.map((object) => ({
      id: object.id,
      name: object.name,
      kind: object.kind,
      matrix: object.matrix,
      renderPriority: object.renderPriority,
      opacity: object.opacity,
      faceCamera: object.faceCamera,
      graph: object.graph,
      material: Boolean(object.material),
      asset: object.asset?.src || null,
    })),
  };
}

function compareSummaries(before, after, label) {
  if (before.objects.length !== after.objects.length) {
    fail(`${label}: ${after.objects.length} objects, expected ${before.objects.length}`);
  }
  const afterById = new Map(after.objects.map((object) => [object.id, object]));
  for (const expected of before.objects) {
    const actual = afterById.get(expected.id);
    if (!actual) fail(`${label}: missing ${expected.id}`);
    if (actual.name !== expected.name) fail(`${label}: ${expected.id} name`);
    if (actual.kind !== expected.kind) fail(`${label}: ${expected.id} kind`);
    if (actual.renderPriority !== expected.renderPriority) fail(`${label}: ${expected.id} priority`);
    if (actual.opacity !== expected.opacity) fail(`${label}: ${expected.id} opacity`);
    compareMatrices(expected.matrix, actual.matrix, `${label}: ${expected.id}`);
    if (JSON.stringify(actual.faceCamera) !== JSON.stringify(expected.faceCamera)) {
      fail(`${label}: ${expected.id} faceCamera`);
    }
    if (Boolean(actual.material) !== Boolean(expected.material)) {
      fail(`${label}: ${expected.id} material was not regenerated`);
    }
    if (JSON.stringify(actual.graph) !== JSON.stringify(expected.graph)) {
      fail(`${label}: ${expected.id} graph ${JSON.stringify(actual.graph)} != ${JSON.stringify(expected.graph)}`);
    }
  }
  compareMatrices(before.camera.matrix, after.camera.matrix, `${label}: camera`);
  if (before.camera.fov !== after.camera.fov || before.camera.lens !== after.camera.lens
    || JSON.stringify(before.camera.resolution) !== JSON.stringify(after.camera.resolution)) {
    fail(`${label}: camera settings`);
  }
}

function checkProjectPaths() {
  if (normalizeProjectPath('assets/a.svg') !== 'assets/a.svg') fail('path normalization');
  if (normalizeProjectPath('assets\\a.svg') !== 'assets/a.svg') fail('windows path normalization');
  for (const bad of ['../escape.svg', '/absolute.svg', 'https://example.com/a.svg', '']) {
    let threw = false;
    try { normalizeProjectPath(bad); } catch { threw = true; }
    if (!threw) fail(`path should be rejected: ${bad}`);
  }
}

async function main() {
  checkProjectPaths();
  hardTimer = setTimeout(() => {
    process.stderr.write(`[project-check] HARD TIMEOUT after ${overallMs} ms\n`);
    killBrowser();
    process.exit(3);
  }, overallMs);

  browser = await puppeteer.launch({
    headless: true,
    protocolTimeout: stepMs,
    args: [
      '--no-sandbox',
      '--disable-dev-shm-usage',
      '--disable-gpu-sandbox',
      '--enable-unsafe-swiftshader',
      '--no-proxy-server',
      '--force-color-profile=srgb',
    ],
  });

  const page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 900 });
  page.setDefaultTimeout(stepMs);
  page.setDefaultNavigationTimeout(stepMs);
  await page.evaluateOnNewDocument(() => { window.__SETPIECE_HEADLESS__ = true; });

  const errors = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });

  await page.setRequestInterception(true);
  page.on('request', async (request) => {
    const url = new URL(request.url());
    if (url.hostname !== 'viewer.local' && url.hostname !== 'localhost') {
      request.abort();
      return;
    }
    let requestPath = decodeURIComponent(url.pathname);
    if (requestPath === '/favicon.ico') {
      request.respond({ status: 204 });
      return;
    }
    if (requestPath === '/') requestPath = '/app/scene.html';
    const full = normalize(join(root, requestPath));
    if (!full.startsWith(root)) {
      request.abort();
      return;
    }
    try {
      const body = await readFile(full);
      request.respond({
        status: 200,
        contentType: TYPES[extname(full)] || 'application/octet-stream',
        body,
      });
    } catch {
      request.respond({ status: 404, body: 'not found' });
    }
  });

  await step('load scene editor', async () => {
    await page.goto('http://localhost/app/scene.html?water=1', { waitUntil: 'load', timeout: stepMs });
    const ready = await page
      .waitForFunction('window.__waterDemoReady === true || window.__waterDemoError', { timeout: stepMs })
      .then(() => true)
      .catch(() => false);
    if (!ready) fail('scene did not report ready');
  });

  await step('project menu screenshot', async () => {
    await page.click('#project-menu-button');
    await page.screenshot({ path: join(OUT, 'menu.png'), timeout: stepMs });
    await page.click('#project-menu-button');
  });

  const modeSwitch = await step('storage mode switches menu actions', () => page.evaluate(() => {
    const modeEl = document.getElementById('project-mode');
    const folder = document.getElementById('project-mode-folder');
    const lock = document.getElementById('project-mode-lock');
    const save = document.querySelector('[data-project="save"]');
    const exp = document.querySelector('[data-project="export"]');
    const before = modeEl.dataset.mode;
    document.querySelector('[data-project-mode="bundle"]').click();
    const bundle = { mode: modeEl.dataset.mode, saveHidden: save.hidden, exportHidden: exp.hidden };
    document.querySelector('[data-project-mode="folder"]').click();
    const folderState = { mode: modeEl.dataset.mode, saveHidden: save.hidden, exportHidden: exp.hidden };
    return {
      before,
      bundle,
      folder: folderState,
      folderLocked: folder.getAttribute('aria-disabled'),
      lockHidden: lock.hidden,
    };
  }));
  if (modeSwitch.before !== 'folder' || modeSwitch.bundle.mode !== 'bundle'
    || !modeSwitch.bundle.saveHidden || modeSwitch.bundle.exportHidden
    || modeSwitch.folder.mode !== 'folder' || modeSwitch.folder.saveHidden || !modeSwitch.folder.exportHidden
    || modeSwitch.folderLocked !== 'false' || modeSwitch.lockHidden !== true) {
    fail(`storage mode switch is wrong: ${JSON.stringify(modeSwitch)}`);
  }

  const modePersist = await step('storage mode survives reload', async () => {
    await page.evaluate(() => {
      document.querySelector('[data-project-mode="bundle"]').click();
    });
    await page.reload({ waitUntil: 'load', timeout: stepMs });
    await page.waitForFunction('window.__waterDemoReady === true || window.__waterDemoError', { timeout: stepMs });
    const stored = await page.evaluate(() => ({
      mode: document.getElementById('project-mode').dataset.mode,
      saveHidden: document.querySelector('[data-project="save"]').hidden,
      exportHidden: document.querySelector('[data-project="export"]').hidden,
    }));
    await page.evaluate(() => {
      document.querySelector('[data-project-mode="folder"]').click();
    });
    return stored;
  });
  if (modePersist.mode !== 'bundle' || !modePersist.saveHidden || modePersist.exportHidden) {
    fail(`storage mode did not survive reload: ${JSON.stringify(modePersist)}`);
  }

  // Add a raster through the real file input, so the round-trip covers original
  // image bytes as well as SVG text.
  await step('import raster asset', async () => {
    const input = await page.$('#image-file');
    if (!input) fail('image file input missing');
    await input.uploadFile(join(root, 'corpus/probe/raster-fixture.png'));
    await page.waitForFunction('window.__scene3d.measure().objects.length === 3', { timeout: stepMs });
  });

  const scene = await step('serialize live scene', async () => {
    const doc = await page.evaluate(() => window.__scene3d.sceneJSON());
    const state = await page.evaluate(() => window.__scene3d.projectState());
    return { doc, state };
  });
  if (scene.doc.format !== 'setpiece.scene') fail('unexpected scene format');
  if (scene.doc.version !== SCENE_VERSION) fail(`unexpected scene version ${scene.doc.version}`);
  if (!Array.isArray(scene.doc.objects) || scene.doc.objects.length < 3) fail('scene objects missing');
  const assetIds = Object.keys(scene.doc.assets || {});
  if (assetIds.length < 2) fail('scene has too few manifest assets');
  for (const id of assetIds) {
    const src = scene.doc.assets[id].src;
    if (!src || /^data:/i.test(src) || /^[a-z]:[\\/]/i.test(src) || src.startsWith('/')) {
      fail(`asset ${id} is not a portable relative src: ${src}`);
    }
  }
  const before = await step('measure before save', () => page.evaluate(() => window.__scene3d.measure()).then(summary));

  const saved = await step('save to OPFS', () => page.evaluate(async () => {
    await window.__scene3d.saveProject({ backend: 'opfs', name: 'project-check' });
    return window.__scene3d.projectState();
  }));
  await step('saved project screenshot', () => page.screenshot({ path: join(OUT, 'saved-project.png'), timeout: stepMs }));
  if (saved.kind !== 'opfs' || saved.dirty !== false || saved.assets < 1) fail('OPFS save state is wrong');
  const recalled = await step('recall project record', () => page.evaluate(() => window.__scene3d.recallProjectState()));
  if (!recalled || recalled.kind !== 'opfs' || recalled.permission !== 'granted') {
    fail(`project record was not remembered: ${JSON.stringify(recalled)}`);
  }
  const graphDirty = await step('graph edit marks the project dirty', () => page.evaluate(async () => {
    // The raster import leaves the new object selected, so its inert graph is
    // the active one. Switch to the object with the water graph first.
    const target = window.__scene3d.measure().objects.find((object) => object.graph && object.graph.nodes > 1);
    if (target) {
      window.__scene3d.select(target.id);
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
    const afterSelect = window.__scene3d.projectState().dirty;
    const graph = window.__scene3d.graph();
    const properties = graph?.getProperties?.() || [];
    if (!properties.length) {
      return {
        skipped: true,
        graph: Boolean(graph),
        kinds: (graph?.editor?.getNodes?.() || []).map((node) => node.kind),
      };
    }
    await graph.setProperty(properties[0].id, properties[0].value);
    return { ...window.__scene3d.projectState(), afterSelect };
  }));
  if (!graphDirty.skipped) {
    if (graphDirty.afterSelect) fail('selecting an object marked the project dirty');
    if (!graphDirty.dirty) fail('graph edit did not mark the project dirty');
  }


  await step('mutate editor', () => page.evaluate(() => {
    const measure = window.__scene3d.measure();
    const first = measure.objects[0];
    window.__scene3d.setTransform(first.id, { position: [123, 45, 67] });
    const second = measure.objects[1];
    if (second) window.__scene3d.remove(second.id);
  }));

  const opened = await step('reopen from OPFS', () => page.evaluate(async () => {
    await window.__scene3d.openProject({ backend: 'opfs', name: 'project-check', force: true });
    return window.__scene3d.measure();
  }));
  compareSummaries(before, summary(opened), 'OPFS round-trip');

  const dataUrl = await step('export bundle', () => page.evaluate(() => window.__scene3d.exportProjectDataUrl()));
  const bundleBytes = Buffer.from(dataUrl.slice(dataUrl.indexOf(',') + 1), 'base64');
  const entries = unzipSync(new Uint8Array(bundleBytes));
  const sceneKey = Object.keys(entries).find((key) => key === 'scene.json' || key.endsWith('/scene.json'));
  if (!sceneKey) fail('bundle has no scene.json');
  const bundleAssetKeys = Object.keys(entries).filter((key) => key !== sceneKey);
  if (bundleAssetKeys.length < 2) fail('bundle has too few asset files');
  const bundledScene = JSON.parse(strFromU8(entries[sceneKey]));
  if (JSON.stringify(bundledScene).includes('data:image')) fail('bundle embedded an asset as a data URL');

  // Write the bundle as a static map folder and load it over HTTP, the same way
  // the hosted game will read it.
  for (const [key, bytes] of Object.entries(entries)) {
    const target = join(WEB, key);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, bytes);
  }

  await step('mutate then import bundle', async () => {
    await page.evaluate(async (url) => {
      const bytes = Uint8Array.from(atob(url.split(',')[1]), (char) => char.charCodeAt(0));
      await window.__scene3d.importProjectBytes(bytes, 'checked.setpiece.zip', { force: true });
    }, dataUrl);
  });
  const imported = await step('measure imported bundle', () => page.evaluate(() => window.__scene3d.measure()));
  compareSummaries(before, summary(imported), 'bundle round-trip');

  const webUrl = `http://localhost/${WEB_URL}/scene.json`;
  const webLoaded = await step('load over HTTP', () => page.evaluate(async (url) => {
    await window.__scene3d.loadSceneFromUrl(url);
    return window.__scene3d.measure();
  }, webUrl));
  compareSummaries(before, summary(webLoaded), 'HTTP round-trip');

  const fallback = await step('OPFS fallback save', async () => {
    return page.evaluate(async () => {
      try { window.showDirectoryPicker = undefined; } catch {}
      await window.__scene3d.saveProject({ saveAs: true, name: 'setpiece-project' });
      return window.__scene3d.projectState();
    });
  });
  if (fallback.kind !== 'opfs' || fallback.dirty !== false) fail('OPFS fallback did not save');

  // Exercise the FSA code path without a native picker by handing the picker
  // an OPFS directory handle. This covers the fs project wrapper, Save As and
  // the reopen path; only the real permission prompt is browser-owned.
  const fsPath = await step('FSA path with a directory handle', async () => {
    await page.evaluate(async () => {
      const rootHandle = await navigator.storage.getDirectory();
      const directory = await rootHandle.getDirectoryHandle('fake-fsa-project', { create: true });
      window.showDirectoryPicker = async () => directory;
      document.querySelector('[data-project-mode="folder"]').click();
    });
    await page.click('#project-menu-button');
    const saveAsVisible = await page.evaluate(() => !document.querySelector('[data-project="save-as"]').hidden);
    if (!saveAsVisible) fail('Save As is not available in folder mode');
    await page.click('button[data-project="save-as"]');
    await page.waitForFunction(
      'window.__scene3d.projectState().kind === "fs" && window.__scene3d.projectState().dirty === false',
      { timeout: stepMs },
    );
    const savedFs = await page.evaluate(() => window.__scene3d.projectState());
    if (savedFs.kind !== 'fs' || savedFs.dirty !== false) fail('FSA path did not save');
    await page.screenshot({ path: join(OUT, 'fs-saved.png'), timeout: stepMs });
    const openedFs = await page.evaluate(async () => {
      await window.__scene3d.openProject({ force: true });
      return window.__scene3d.measure();
    });
    compareSummaries(before, summary(openedFs), 'FSA directory round-trip');
    return { saved: savedFs };
  });

  const missingAsset = await step('missing asset leaves the scene intact', async () => page.evaluate(async () => {
    const doc = await window.__scene3d.sceneJSON();
    const firstId = Object.keys(doc.assets || {})[0];
    if (!firstId) return { skipped: true };
    doc.assets[firstId].src = 'assets/does-not-exist.svg';
    const before = window.__scene3d.measure().objects.map((object) => object.id);
    let error = null;
    try {
      await window.__scene3d.applySceneJSON(doc, []);
    } catch (caught) {
      error = caught.message;
    }
    const after = window.__scene3d.measure().objects.map((object) => object.id);
    return { error, before, after };
  }));
  if (!missingAsset.skipped) {
    if (!missingAsset.error || !missingAsset.error.includes('asset not found')) {
      fail(`missing asset did not fail cleanly: ${missingAsset.error}`);
    }
    if (JSON.stringify(missingAsset.before) !== JSON.stringify(missingAsset.after)) {
      fail('a failed load changed the live scene');
    }
  }

  const idbFallback = await step('IndexedDB fallback when OPFS is unavailable', async () => {
    const savedIdb = await page.evaluate(async () => {
      try { Object.defineProperty(navigator, 'storage', { value: undefined, configurable: true }); } catch {}
      try { window.showDirectoryPicker = undefined; } catch {}
      await window.__scene3d.saveProject({ saveAs: true, name: 'idb-project' });
      return window.__scene3d.projectState();
    });
    if (savedIdb.kind !== 'idb' || savedIdb.dirty !== false) fail('IndexedDB fallback did not save');
    const openedIdb = await page.evaluate(async () => {
      await window.__scene3d.openProject({ force: true });
      return window.__scene3d.measure();
    });
    compareSummaries(before, summary(openedIdb), 'IndexedDB round-trip');
    return { saved: savedIdb };
  });

  const insecure = await step('insecure origin locks folder mode', async () => {
    await page.evaluateOnNewDocument(() => {
      window.__SETPIECE_HEADLESS__ = true;
      try { window.showDirectoryPicker = undefined; } catch {}
    });
    await page.goto('http://viewer.local/app/scene.html?water=1', { waitUntil: 'load', timeout: stepMs });
    await page.waitForFunction('window.__waterDemoReady === true || window.__waterDemoError', { timeout: stepMs });
    await page.click('#project-menu-button');
    await page.hover('#project-mode-folder');
    await new Promise((resolve) => setTimeout(resolve, 180));
    const context = await page.evaluate(() => {
      const modeEl = document.getElementById('project-mode');
      const folder = document.getElementById('project-mode-folder');
      const lock = document.getElementById('project-mode-lock');
      const tip = document.querySelector('.project-mode-tip');
      return {
        secure: window.isSecureContext,
        mode: modeEl.dataset.mode,
        folderLocked: folder.getAttribute('aria-disabled'),
        lockHidden: lock.hidden,
        tipVisible: getComputedStyle(tip).opacity !== '0',
        tip: tip.textContent.trim(),
        saveHidden: document.querySelector('[data-project="save"]').hidden,
        exportHidden: document.querySelector('[data-project="export"]').hidden,
        status: document.getElementById('project-status')?.textContent || '',
      };
    });
    await page.screenshot({ path: join(OUT, 'firefox-lock.png'), timeout: stepMs });
    if (context.secure) fail('viewer.local unexpectedly reported a secure context');
    if (context.mode !== 'bundle' || context.folderLocked !== 'true' || context.lockHidden
      || !context.tipVisible || !context.tip.includes('Chrome or Edge')
      || !context.saveHidden || context.exportHidden) {
      fail(`Firefox-like locked mode is wrong: ${JSON.stringify(context)}`);
    }
    if (context.status) {
      fail(`static mode should not leave a permanent hint: ${context.status}`);
    }
    if (!context.tip.includes('HTTPS or localhost')) {
      fail(`insecure lock tooltip is wrong: ${context.tip}`);
    }
    return context;
  });

  const embedded = await step('embedded view offers a top-level tab', async () => {
    // The insecure phase above removes showDirectoryPicker for every later
    // document. Restore a function so the iframe is a folder-capable embedded
    // view; the test never invokes the picker.
    await page.evaluateOnNewDocument(() => {
      window.__SETPIECE_HEADLESS__ = true;
      try {
        if (typeof window.showDirectoryPicker !== 'function') {
          window.showDirectoryPicker = async () => { throw new Error('test picker'); };
        }
      } catch {}
    });
    await page.goto('http://localhost/out/project-check/frame.html', { waitUntil: 'load', timeout: stepMs });
    await page.waitForFunction(() => {
      const frame = document.getElementById('editor-frame')?.contentWindow;
      return Boolean(frame && (frame.__waterDemoReady === true || frame.__waterDemoError));
    }, { timeout: stepMs });
    return page.evaluate(() => {
      const frame = document.getElementById('editor-frame').contentWindow;
      const status = frame.document.getElementById('project-status');
      const menu = frame.document.getElementById('project-menu-button');
      menu.click();
      const newTab = frame.document.getElementById('project-new-tab');
      return {
        embedded: frame.top !== frame,
        secure: frame.isSecureContext,
        status: status?.textContent || '',
        newTabHidden: newTab?.hidden,
      };
    }).then(async (result) => {
      await page.screenshot({ path: join(OUT, 'embedded.png'), timeout: stepMs });
      return result;
    });
  });
  if (!embedded.embedded || !embedded.status.includes('embedded view') || embedded.newTabHidden) {
    fail(`embedded-view hint is wrong: ${JSON.stringify(embedded)}`);
  }

  const autosave = await step('autosave writes a later edit to the project', async () => {
    await page.evaluateOnNewDocument(() => {
      // Persistence is deliberately independent of HEADLESS_RENDER now, so
      // this test can stay on-demand and still exercise autosave.
      window.__SETPIECE_HEADLESS__ = true;
    });
    // Finish unloading the previous embedded iframe/WebGL page before the next
    // document boots; navigating straight across left the restored water page
    // stalled in some headless/SwiftShader runs even though the app was fine.
    await page.goto('about:blank', { waitUntil: 'load', timeout: stepMs });
    await new Promise((resolve) => setTimeout(resolve, 600));
    await page.goto('http://localhost/app/scene.html?water=1', { waitUntil: 'load', timeout: stepMs });
    await page.waitForFunction('window.__waterDemoReady === true || window.__waterDemoError', { timeout: stepMs });
    const restored = await page.evaluate(() => window.__scene3d.projectState());
    if (!restored.name || restored.dirty) {
      fail(`saved project was not restored on reload: ${JSON.stringify(restored)}`);
    }
    // Let the starter graph finish its load before clearing the scene; Rete can
    // otherwise race a pending connection update against editor.clear().
    await new Promise((resolve) => setTimeout(resolve, 300));
    await page.evaluate(() => {
      window.__scene3d.newProject();
      window.__scene3d.addPlane();
    });
    await page.evaluate(async () => {
      await window.__scene3d.saveProject({ backend: 'opfs', name: 'autosave-check' });
    });
    const plane = await page.evaluate(() => {
      const object = window.__scene3d.measure().objects.find((entry) => entry.kind === 'shape');
      window.__scene3d.setTransform(object.id, { position: [12, 34, 56] });
      return window.__scene3d.measure();
    });
    await page.waitForFunction('window.__scene3d.projectState().dirty === false', { timeout: 6_000 });
    const reopened = await page.evaluate(async () => {
      await window.__scene3d.openProject({ backend: 'opfs', name: 'autosave-check', force: true });
      return window.__scene3d.measure();
    });
    const expected = summary(plane);
    const actual = summary(reopened);
    const expectedObject = expected.objects.find((object) => object.kind === 'shape');
    const actualObject = actual.objects.find((object) => object.kind === 'shape');
    if (!expectedObject || !actualObject) fail('autosave probe lost its plane');
    compareMatrices(expectedObject.matrix, actualObject.matrix, 'autosave plane');
    return { restored, matrix: actualObject.matrix };
  });

  const firefoxSecure = await step('secure Firefox-like browser locks folder mode', async () => {
    await page.evaluateOnNewDocument(() => {
      window.__SETPIECE_HEADLESS__ = true;
      try { window.showDirectoryPicker = undefined; } catch {}
    });
    await page.goto('http://localhost/app/scene.html?water=1', { waitUntil: 'load', timeout: stepMs });
    await page.waitForFunction('window.__waterDemoReady === true || window.__waterDemoError', { timeout: stepMs });
    await page.click('#project-menu-button');
    await page.hover('#project-mode-folder');
    await new Promise((resolve) => setTimeout(resolve, 180));
    const context = await page.evaluate(() => {
      const modeEl = document.getElementById('project-mode');
      const folder = document.getElementById('project-mode-folder');
      const lock = document.getElementById('project-mode-lock');
      const tip = document.querySelector('.project-mode-tip');
      return {
        secure: window.isSecureContext,
        mode: modeEl.dataset.mode,
        folderLocked: folder.getAttribute('aria-disabled'),
        lockHidden: lock.hidden,
        tipVisible: getComputedStyle(tip).display !== 'none',
        tip: tip.textContent.trim(),
        saveHidden: document.querySelector('[data-project="save"]').hidden,
        exportHidden: document.querySelector('[data-project="export"]').hidden,
        status: document.getElementById('project-status')?.textContent || '',
      };
    });
    await page.screenshot({ path: join(OUT, 'firefox-secure.png'), timeout: stepMs });
    if (!context.secure || context.mode !== 'bundle' || context.folderLocked !== 'true'
      || context.lockHidden || !context.tipVisible || !context.tip.includes('File System Access API')
      || !context.tip.includes('Chrome or Edge') || context.tip.includes('HTTPS or localhost')
      || !context.saveHidden || context.exportHidden) {
      fail(`secure Firefox-like locked mode is wrong: ${JSON.stringify(context)}`);
    }
    if (context.status) {
      fail(`secure static mode should not leave a permanent hint: ${context.status}`);
    }
    return context;
  });

  if (errors.length) fail(`page errors: ${errors.join(' | ')}`);

  const report = {
    ok: true,
    scene: {
      format: scene.doc.format,
      version: scene.doc.version,
      objects: scene.doc.objects.length,
      assets: assetIds.map((id) => scene.doc.assets[id].src),
    },
    saved,
    modeSwitch,
    modePersist,
    graphDirty,
    fallback,
    fsPath,
    idbFallback,
    insecure,
    firefoxSecure,
    embedded,
    autosave,
    missingAsset,
    bundle: {
      bytes: bundleBytes.length,
      keys: Object.keys(entries),
    },
    before,
    outputs: OUT,
  };
  await writeFile(join(OUT, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
}

try {
  await main();
  clearTimeout(hardTimer);
  await closeBrowser();
} catch (error) {
  clearTimeout(hardTimer);
  await closeBrowser();
  console.error(error?.stack || error);
  process.exitCode = 1;
}
