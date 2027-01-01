#!/usr/bin/env node
// Bounded camera/export check for the scene editor.
//
// This is an assertion suite, not a screenshot walk: it drives the real
// controls for FOV, fit and alignment, then checks the resulting camera
// matrices against the same projection maths the renderer uses. Outputs go to
// out/camera-check/.
//
// The harness sets window.__SETPIECE_HEADLESS__ before the page loads so the
// water loop renders on demand, gives every CDP call and step a deadline, and
// kills the browser if the total budget is exceeded. The old ad-hoc script
// could hang inside page.evaluate for tens of minutes under SwiftShader.

import puppeteer from 'puppeteer';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { createCamera } from '../engine/src/camera.js';
import * as M4 from '../engine/src/mat4.js';
import { decodePNG } from '../engine/src/png-decode.js';

const OUT = 'out/camera-check';
const root = process.cwd();
const overallMs = 120_000;
const stepMs = 20_000;

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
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

const near = (actual, expected, epsilon, name, detail = '') =>
  check(name, Number.isFinite(actual) && Math.abs(actual - expected) <= epsilon,
    detail || `expected ${expected} ± ${epsilon}, got ${actual}`);

function killBrowser() {
  try {
    const child = browser?.process?.();
    if (child && !child.killed) child.kill('SIGKILL');
  } catch {
    // The process may already be gone.
  }
}

async function closeBrowser() {
  if (!browser) return;
  try {
    await Promise.race([browser.close(), new Promise((resolve) => setTimeout(resolve, 4_000))]);
  } catch {
    // A close that fails is exactly why the kill below exists.
  }
  killBrowser();
  browser = undefined;
}

async function step(name, fn) {
  const started = Date.now();
  process.stderr.write(`[camera-check] ${name} ... `);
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
const settle = (page, ms = 120) => new Promise((resolve) => setTimeout(resolve, ms));

const CAMERA_MEASURE_FIELDS = (camera) => {
  const [width, height] = camera.resolution;
  const view = M4.invert(camera.matrix);
  return createCamera({
    type: camera.lens,
    view,
    width,
    height,
    scale: camera.lens === 'orthographic'
      ? height / Math.max(camera.orthoHeight, 1e-9)
      : 1,
    fov: camera.fov,
    warp: camera.warp,
  });
};

function cameraPosition(state) {
  return [state.camera.matrix[12], state.camera.matrix[13], state.camera.matrix[14]];
}

function boundsCorners(bounds) {
  const [x0, y0, z0] = bounds.min;
  const [x1, y1, z1] = bounds.max;
  return [
    [x0, y0, z0], [x1, y0, z0], [x0, y1, z0], [x1, y1, z0],
    [x0, y0, z1], [x1, y0, z1], [x0, y1, z1], [x1, y1, z1],
  ];
}

function projectionFor(state) {
  const camera = CAMERA_MEASURE_FIELDS(state.camera);
  const view = M4.invert(state.camera.matrix);
  return (point) => {
    const v = M4.transform(view, point[0], point[1], point[2]);
    return camera.projectView(v[0], v[1], v[2]);
  };
}

function projectedBounds(state, boundedItems) {
  const project = projectionFor(state);
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let finite = true;
  for (const bounds of boundedItems) {
    for (const point of boundsCorners(bounds)) {
      const projected = project(point);
      if (!Number.isFinite(projected[0]) || !Number.isFinite(projected[1])) {
        finite = false;
        continue;
      }
      minX = Math.min(minX, projected[0]);
      minY = Math.min(minY, projected[1]);
      maxX = Math.max(maxX, projected[0]);
      maxY = Math.max(maxY, projected[1]);
    }
  }
  return { minX, minY, maxX, maxY, finite };
}

function checkFits(state, boundedItems, marginPercent, label, { tight = true } = {}) {
  const [width, height] = state.camera.resolution;
  const padX = width * (marginPercent / 100);
  const padY = height * (marginPercent / 100);
  const bounds = projectedBounds(state, boundedItems);
  check(`${label}: all corners project`, bounds.finite,
    `minX=${bounds.minX} maxX=${bounds.maxX} minY=${bounds.minY} maxY=${bounds.maxY}`);
  if (!bounds.finite) return bounds;
  const tolerance = 1.2;
  check(`${label}: inside left margin`, bounds.minX >= padX - tolerance,
    `${bounds.minX.toFixed(2)} >= ${padX.toFixed(2)}`);
  check(`${label}: inside right margin`, bounds.maxX <= width - padX + tolerance,
    `${bounds.maxX.toFixed(2)} <= ${(width - padX).toFixed(2)}`);
  check(`${label}: inside top margin`, bounds.minY >= padY - tolerance,
    `${bounds.minY.toFixed(2)} >= ${padY.toFixed(2)}`);
  check(`${label}: inside bottom margin`, bounds.maxY <= height - padY + tolerance,
    `${bounds.maxY.toFixed(2)} <= ${(height - padY).toFixed(2)}`);
  const slack = Math.min(
    bounds.minX - padX,
    width - padX - bounds.maxX,
    bounds.minY - padY,
    height - padY - bounds.maxY,
  );
  if (tight) check(`${label}: uses the frame`, slack <= 1.5, `nearest edge ${slack.toFixed(2)} px`);
  return bounds;
}

function checkCentered(state, bounds, label, tolerance = 1.5) {
  if (!bounds.finite) return;
  const cx = (bounds.minX + bounds.maxX) / 2;
  const cy = (bounds.minY + bounds.maxY) / 2;
  near(cx, state.camera.resolution[0] / 2, tolerance, `${label}: horizontally centred`, `x=${cx.toFixed(2)}`);
  near(cy, state.camera.resolution[1] / 2, tolerance, `${label}: vertically centred`, `y=${cy.toFixed(2)}`);
}

function unionBounds(boundsList) {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const bounds of boundsList) {
    for (let axis = 0; axis < 3; axis++) {
      min[axis] = Math.min(min[axis], bounds.min[axis]);
      max[axis] = Math.max(max[axis], bounds.max[axis]);
    }
  }
  return {
    min,
    max,
    center: [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2],
    size: [max[0] - min[0], max[1] - min[1], max[2] - min[2]],
  };
}

function boundsById(state, id) {
  return state.objects.find((object) => object.id === id).bounds;
}

function cameraBounds(state) {
  const point = cameraPosition(state);
  return { min: point, max: point, center: point, size: [0, 0, 0] };
}

async function main() {
  hardTimer = setTimeout(() => {
    process.stderr.write(`[camera-check] HARD TIMEOUT after ${overallMs} ms\n`);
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
      '--font-render-hinting=none',
    ],
  });

  const page = await browser.newPage();
  page.setDefaultTimeout(stepMs);
  page.setDefaultNavigationTimeout(stepMs);

  await page.evaluateOnNewDocument(() => {
    window.__SETPIECE_HEADLESS__ = true;
  });

  const errors = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });

  await page.setRequestInterception(true);
  page.on('request', async (request) => {
    const url = new URL(request.url());
    if (url.hostname !== 'viewer.local') {
      request.abort();
      return;
    }
    let requestPath = decodeURIComponent(url.pathname);
    if (requestPath === '/') requestPath = '/app/scene.html';
    const full = normalize(join(root, requestPath));
    if (!full.startsWith(root)) {
      request.abort();
      return;
    }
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
    const ready = await page
      .waitForFunction('window.__waterDemoReady === true || window.__waterDemoError', { timeout: stepMs })
      .then(() => true)
      .catch(() => false);
    if (!ready) throw new Error('the scene did not report ready or error');
    await new Promise((resolve) => setTimeout(resolve, 300));
  });

  const defaultState = await step('measure default scene', () => measure(page));
  check('default scene reports ready', defaultState.objects.length >= 2,
    `${defaultState.objects.length} objects`);

  const fpsGeometry = await page.evaluate(() => {
    const gizmo = document.getElementById('axis-gizmo').getBoundingClientRect();
    const fps = document.getElementById('fps-meter').getBoundingClientRect();
    return {
      gizmoCenter: gizmo.left + gizmo.width / 2,
      fpsCenter: fps.left + fps.width / 2,
      hidden: document.getElementById('fps-meter').hidden,
    };
  });
  check('FPS meter is centred over the axis gizmo',
    !fpsGeometry.hidden && Math.abs(fpsGeometry.gizmoCenter - fpsGeometry.fpsCenter) < 1.5,
    JSON.stringify(fpsGeometry));

  // The user-facing artwork case: logo plus the water cube at different depths.
  // Fit must contain both, and the exported camera pixels must agree with the
  // AABB maths rather than just the overlay.
  await step('fit real artwork', async () => {
    const returned = await page.evaluate(() => {
      const s = window.__scene3d;
      const ids = s.measure().objects.map((object) => object.id);
      s.selectMany([...ids, 'camera']);
      return s.fitCameraToSelection({ aim: true, margin: 10 });
    });
    check('real artwork Aim & fit reports success', returned === true, `returned ${returned}`);
    const state = await measure(page);
    checkFits(state, state.objects.map((object) => object.bounds), 10, 'real artwork fit');

    const dataUrl = await page.evaluate(async () => {
      const result = await window.__scene3d.exportImage({
        source: 'camera', width: 1280, height: 960, format: 'png', background: 'transparent',
      });
      return result.dataUrl;
    });
    const bytes = Buffer.from(dataUrl.slice(dataUrl.indexOf(',') + 1), 'base64');
    await writeFile(join(OUT, 'real-artwork-fit.png'), bytes);
    const image = decodePNG(bytes);
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (let y = 0; y < image.height; y++) {
      for (let x = 0; x < image.width; x++) {
        const alpha = image.data[(y * image.width + x) * 4 + 3];
        if (alpha <= 8) continue;
        minX = Math.min(minX, x);
        minY = Math.min(minY, y);
        maxX = Math.max(maxX, x);
        maxY = Math.max(maxY, y);
      }
    }
    const padX = image.width * 0.1;
    const padY = image.height * 0.1;
    check('real artwork export is inside its margin',
      minX >= padX - 3 && maxX <= image.width - padX + 3
      && minY >= padY - 3 && maxY <= image.height - padY + 3,
      `pixels [${minX},${minY}]..[${maxX},${maxY}] in ${image.width}x${image.height}`);
    check('real artwork export uses the frame',
      Math.max(maxX - minX, maxY - minY) > Math.max(image.width, image.height) * 0.5,
      `extent ${maxX - minX}x${maxY - minY}`);

    // Reproduce the reported water symptom: in camera view, a wheel burst must
    // rescale the whole scene (including the animated cube) without rewriting
    // the camera lens. The screenshot is kept for visual inspection.
    await page.evaluate(() => window.__scene3d.setViewMode('camera'));
    await new Promise((resolve) => setTimeout(resolve, 100));
    const waterBefore = await measure(page);
    await page.evaluate(() => {
      const canvas = document.getElementById('view');
      const rect = canvas.getBoundingClientRect();
      canvas.dispatchEvent(new WheelEvent('wheel', {
        deltaY: -240,
        clientX: rect.left + rect.width / 2,
        clientY: rect.top + rect.height / 2,
        bubbles: true,
        cancelable: true,
      }));
    });
    await new Promise((resolve) => setTimeout(resolve, 500));
    const waterAfter = await measure(page);
    near(waterAfter.camera.fov, waterBefore.camera.fov, 1e-6,
      'camera-view wheel does not resize the water-scene camera');
    check('camera-view wheel moves the water-scene camera',
      Math.hypot(
        waterAfter.camera.matrix[12] - waterBefore.camera.matrix[12],
        waterAfter.camera.matrix[13] - waterBefore.camera.matrix[13],
        waterAfter.camera.matrix[14] - waterBefore.camera.matrix[14],
      ) > 1,
      'camera did not move');
    await page.screenshot({ path: join(OUT, 'wheel-water-camera.png'), timeout: stepMs });
    await page.evaluate(() => window.__scene3d.setViewMode('orbit'));
  });

  // ---------------------------------------------------------------- FOV UI --
  await step('FOV sliders and lens target', async () => {
    await page.evaluate(() => {
      const s = window.__scene3d;
      s.select('camera');
      s.setViewMode('orbit');
      s.setCamera({
        position: [0, 0, -600],
        rotation: [0, 0, 0],
        lens: 'perspective',
        fov: 48,
        warp: 0.5,
        resolution: [1280, 960],
      });
    });

    let state = await measure(page);
    let panel = await page.evaluate(() => ({
      target: document.getElementById('lens-target').textContent,
      topMin: document.getElementById('lens-strength').min,
      topMax: document.getElementById('lens-strength').max,
      inspectorMin: document.getElementById('camera-fov-range').min,
      inspectorMax: document.getElementById('camera-fov-range').max,
    }));
    check('camera settings target the Orbit camera in Orbit view', panel.target === 'Orbit',
      `target=${panel.target}`);
    check('top and inspector FOV domains agree', panel.topMin === panel.inspectorMin
      && panel.topMax === panel.inspectorMax, `${panel.topMin}..${panel.topMax} vs ${panel.inspectorMin}..${panel.inspectorMax}`);

    // The inspector field edits the selected scene camera even while the active
    // view is Orbit. The toolbar camera-settings popover edits the active view.
    await page.evaluate(() => {
      const input = document.getElementById('fov');
      input.value = '57';
      input.dispatchEvent(new Event('change', { bubbles: true }));
    });
    state = await measure(page);
    near(state.camera.fov, 57, 0.01, 'inspector FOV field edits the scene camera in Orbit view');
    near(state.view.fov, 42, 0.01, 'inspector FOV field leaves the orbit FOV alone');

    await page.evaluate(() => {
      const input = document.getElementById('lens-strength');
      input.value = '66';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
    });
    state = await measure(page);
    near(state.view.fov, 66, 0.01, 'camera-settings popover edits the Orbit view FOV');
    near(state.camera.fov, 57, 0.01, 'Orbit FOV edit leaves the scene camera alone');

    // Switching the active view retargets the same popover.
    await page.evaluate(() => window.__scene3d.setViewMode('camera'));
    await new Promise((resolve) => setTimeout(resolve, 80));
    panel = await page.evaluate(() => ({
      target: document.getElementById('lens-target').textContent,
    }));
    check('camera settings follow the Camera view', panel.target === 'Camera', `target=${panel.target}`);
    await page.evaluate(() => {
      const input = document.getElementById('lens-strength');
      input.value = '51';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    state = await measure(page);
    near(state.camera.fov, 51, 0.01, 'camera-settings popover edits the scene camera in Camera view');
    near(state.view.fov, 66, 0.01, 'Camera-view FOV edit leaves the orbit FOV alone');

    // Endpoints must be representable by both ranges. Fit and wheel zoom both
    // use the same 5..170 domain; a 20..180 range used to clamp the handle and
    // make the control look dead at the low end.
    await page.evaluate(() => {
      const s = window.__scene3d;
      s.select('camera');
      s.setCamera({ fov: 6, lens: 'perspective' });
    });
    const ranges = await page.evaluate(() => ({
      inspector: document.getElementById('camera-fov-range').value,
      top: document.getElementById('lens-strength').value,
      min: document.getElementById('camera-fov-range').min,
      max: document.getElementById('camera-fov-range').max,
    }));
    check('camera FOV 6 is representable by both sliders', ranges.inspector === '6' && ranges.top === '6',
      `inspector=${ranges.inspector} top=${ranges.top} range=${ranges.min}..${ranges.max}`);

    await page.evaluate(() => {
      const input = document.getElementById('camera-fov-range');
      input.value = '5';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    state = await measure(page);
    near(state.camera.fov, 5, 0.01, 'inspector slider reaches FOV_MIN');
    await page.evaluate(() => {
      const input = document.getElementById('camera-fov-range');
      input.value = '170';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    state = await measure(page);
    near(state.camera.fov, 170, 0.01, 'inspector slider reaches FOV_MAX');

    // Fisheye has one field control: strength. The popover follows the active
    // Camera view, and the inspector hides its duplicate FOV row.
    await page.evaluate(() => {
      const s = window.__scene3d;
      s.setCamera({ lens: 'fisheye', warp: 0.5 });
      s.select('camera');
      s.setViewMode('camera');
    });
    state = await measure(page);
    const fisheyeRows = await page.evaluate(() => ({
      fovHidden: document.getElementById('camera-fov-slider-row').hidden,
      warpHidden: document.getElementById('camera-warp-row').hidden,
      topWarpHidden: document.getElementById('lens-warp-control').hidden,
    }));
    check('fisheye hides FOV and shows strength', fisheyeRows.fovHidden && !fisheyeRows.warpHidden && !fisheyeRows.topWarpHidden,
      JSON.stringify(fisheyeRows));
    await page.evaluate(() => {
      const input = document.getElementById('camera-warp-range');
      input.value = '75';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    state = await measure(page);
    near(state.camera.warp, 0.75, 0.001, 'inspector strength edits the camera warp');
    const topWarp = await page.evaluate(() => document.getElementById('lens-warp').value);
    check('camera-settings strength follows the inspector', topWarp === '75', `value=${topWarp}`);

    await page.evaluate(() => {
      const select = document.getElementById('camera-lens');
      select.value = 'orthographic';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    state = await measure(page);
    check('inspector lens select changes the camera lens', state.camera.lens === 'orthographic',
      `lens=${state.camera.lens}`);

    // Leave a clean perspective camera for the fit tests.
    await page.evaluate(() => {
      window.__scene3d.setCamera({
        lens: 'perspective', fov: 48, warp: 0.5, resolution: [1280, 960],
        position: [0, 0, -600], rotation: [0, 0, 0],
      });
      window.__scene3d.select('camera');
      window.__scene3d.setViewMode('camera');
    });

    await page.screenshot({ path: join(OUT, 'camera-inspector.png'), timeout: stepMs });
    await page.evaluate(() => document.getElementById('lens-settings').click());
    await new Promise((resolve) => setTimeout(resolve, 60));
    const popover = await page.evaluate(() => ({
      open: !document.getElementById('lens-popover').hidden,
      target: document.getElementById('lens-target').textContent,
      fovRowHidden: getComputedStyle(document.getElementById('camera-fov-slider-row')).display === 'none',
    }));
    check('camera-settings button opens the active camera popover',
      popover.open && popover.target === 'Camera', JSON.stringify(popover));
    check('popover suppresses the duplicate inspector FOV row', popover.fovRowHidden);
    await page.screenshot({ path: join(OUT, 'lens-popover.png'), timeout: stepMs });
    await page.evaluate(() => document.getElementById('lens-settings').click());
  });

  // The viewport caches per-object rasters. Its key originally omitted FOV,
  // warp and orthographic scale, so moving the FOV slider (or Fit) updated the
  // camera and the selection overlay while the artwork stayed at the old size.
  // Measure the artwork's actual pixel extent across two FOVs.
  await step('FOV redraws the viewport', async () => {
    await page.evaluate(() => {
      const s = window.__scene3d;
      // The retained WebGL2 path paints into #gl-view; this check reads the
      // legacy #view pixels for its FOV extent, so use CPU for this block.
      s.setRendererMode('cpu');
      for (const object of s.measure().objects) s.remove(object.id);
      s.addPlane();
      const id = s.measure().objects[0].id;
      s.setTransform(id, { position: [0, 0, 0] });
      s.setCamera({
        position: [0, 0, -600], rotation: [0, 0, 0], lens: 'perspective',
        fov: 60, warp: 0.5, resolution: [1280, 960],
      });
      s.select('camera');
      s.setViewMode('camera');
    });

    const readPlaneExtent = () => page.evaluate(() => {
      const canvas = document.getElementById('view');
      const region = window.__scene3d.measure().region;
      const data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      let count = 0;
      for (let y = region.y; y < region.y + region.h; y++) {
        for (let x = region.x; x < region.x + region.w; x++) {
          const index = (y * canvas.width + x) * 4;
          const r = data[index];
          const g = data[index + 1];
          const b = data[index + 2];
          if (r >= 100 && r <= 140 && g >= 130 && g <= 165 && b >= 165 && b <= 205) {
            count += 1;
            minX = Math.min(minX, x);
            minY = Math.min(minY, y);
            maxX = Math.max(maxX, x);
            maxY = Math.max(maxY, y);
          }
        }
      }
      return { count, width: maxX - minX, height: maxY - minY };
    });

    const planeBounds = async (fov) => {
      await page.evaluate((value) => window.__scene3d.setCamera({ fov: value }), fov);
      await page.evaluate(() => new Promise((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(resolve));
      }));
      return readPlaneExtent();
    };

    const wide = await planeBounds(60);
    const tight = await planeBounds(90);
    check('FOV change repaints the scene', wide.count > 0 && tight.count > 0,
      `pixels ${wide.count} -> ${tight.count}`);
    check('narrower FOV enlarges the rendered artwork',
      tight.width < wide.width * 0.8 && tight.height < wide.height * 0.8,
      `extent ${wide.width}x${wide.height} -> ${tight.width}x${tight.height}`);

    // The wheel in camera view is a dolly: it must zoom the actual viewport
    // artwork, leave the authored lens alone, and record one undo step.
    await page.evaluate((value) => window.__scene3d.setCamera({ fov: value }), 60);
    await page.evaluate(() => new Promise((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(resolve));
    }));
    const beforeWheel = await measure(page);
    const beforeWheelExtent = await readPlaneExtent();
    const historyBeforeWheel = await page.evaluate(() => window.__scene3d.historyState());
    await page.evaluate(() => {
      const canvas = document.getElementById('view');
      const rect = canvas.getBoundingClientRect();
      canvas.dispatchEvent(new WheelEvent('wheel', {
        deltaY: -300,
        clientX: rect.left + rect.width / 2,
        clientY: rect.top + rect.height / 2,
        bubbles: true,
        cancelable: true,
      }));
    });
    await new Promise((resolve) => setTimeout(resolve, 320));
    const afterWheel = await measure(page);
    const afterWheelExtent = await readPlaneExtent();
    const historyAfterWheel = await page.evaluate(() => window.__scene3d.historyState());
    near(afterWheel.camera.fov, beforeWheel.camera.fov, 1e-6,
      'camera-view wheel leaves the lens FOV unchanged');
    const forward = [beforeWheel.camera.matrix[8], beforeWheel.camera.matrix[9], beforeWheel.camera.matrix[10]];
    const moved = [
      afterWheel.camera.matrix[12] - beforeWheel.camera.matrix[12],
      afterWheel.camera.matrix[13] - beforeWheel.camera.matrix[13],
      afterWheel.camera.matrix[14] - beforeWheel.camera.matrix[14],
    ];
    check('camera-view wheel dollies along the view axis',
      moved[0] * forward[0] + moved[1] * forward[1] + moved[2] * forward[2] > 1e-3,
      `move=${moved.map((value) => value.toFixed(2))}`);
    check('camera-view wheel zooms the artwork',
      afterWheelExtent.width > beforeWheelExtent.width * 1.1,
      `extent ${beforeWheelExtent.width} -> ${afterWheelExtent.width}`);
    check('camera-view wheel is one undo step',
      historyAfterWheel.undo > historyBeforeWheel.undo,
      `${historyBeforeWheel.undo} -> ${historyAfterWheel.undo}`);
  });

  // ------------------------------------------------------------- fit tests --
  await step('camera fit', async () => {
    await page.evaluate(() => {
      const s = window.__scene3d;
      for (const object of s.measure().objects) s.remove(object.id);
      s.addPlane();
      s.addPlane();
      s.addPlane();
    });
    const ids = await page.evaluate(() => window.__scene3d.measure().objects.map((object) => object.id));

    const setupFitScene = async ({ aim, margin, distance, lens = 'perspective', resolution = [1280, 960], cropAspect = true } = {}) => {
      const returned = await page.evaluate((spec) => {
        const s = window.__scene3d;
        const [a, b, c] = spec.ids;
        s.setTransform(a, { position: [-150, 80, 0] });
        s.setTransform(b, { position: [160, -60, -350] });
        s.setTransform(c, { position: [0, 260, -120] });
        s.setCamera({
          position: spec.camera,
          rotation: [0, 0, 0],
          lens: spec.lens,
          fov: 48,
          warp: 0.5,
          resolution: spec.resolution,
          cropAspect: spec.cropAspect,
        });
        s.selectMany([...spec.ids, 'camera']);
        return s.fitCameraToSelection({
          aim: spec.aim,
          margin: spec.margin,
          distance: spec.distance,
        });
      }, {
        ids,
        camera: [-40, 90, -900],
        lens,
        resolution,
        cropAspect,
        aim,
        margin,
        distance,
      });
      await new Promise((resolve) => setTimeout(resolve, 80));
      return returned;
    };

    // Fit with no margin must leave every selected AABB inside the camera's
    // own resolution, and the limiting axis must actually reach the edge.
    let returned = await setupFitScene({ aim: true, margin: 0 });
    check('Aim & fit reports success', returned === true, `returned ${returned}`);
    let state = await measure(page);
    let selectedBounds = state.objects.map((object) => object.bounds);
    let bounds = checkFits(state, selectedBounds, 0, 'aim fit margin 0');
    checkCentered(state, bounds, 'aim fit margin 0');

    // Margin is a percentage of the camera view on each side. The old API
    // accepted the argument and dropped it before the solver saw it.
    returned = await setupFitScene({ aim: true, margin: 20 });
    state = await measure(page);
    bounds = checkFits(state, state.objects.map((object) => object.bounds), 20, 'aim fit margin 20');
    checkCentered(state, bounds, 'aim fit margin 20');

    // Fit must not move the camera when no distance is supplied. Aim may
    // rotate it; position is still fixed.
    await setupFitScene({ aim: false, margin: 0 });
    const beforePlain = await measure(page);
    await page.evaluate(() => window.__scene3d.fitCameraToSelection({ aim: false, margin: 10, distance: null }));
    const afterPlain = await measure(page);
    near(afterPlain.camera.matrix[12], beforePlain.camera.matrix[12], 1e-6, 'Fit keeps camera X');
    near(afterPlain.camera.matrix[13], beforePlain.camera.matrix[13], 1e-6, 'Fit keeps camera Y');
    near(afterPlain.camera.matrix[14], beforePlain.camera.matrix[14], 1e-6, 'Fit keeps camera Z');
    checkFits(afterPlain, afterPlain.objects.map((object) => object.bounds), 10, 'plain fit margin 10');

    // Explicit distance is measured from the selection centre along the
    // existing view ray, and Aim keeps the same ray direction.
    await setupFitScene({ aim: true, margin: 10, distance: 320 });
    state = await measure(page);
    const union = unionBounds(state.objects.map((object) => object.bounds));
    const eye = cameraPosition(state);
    const distance = Math.hypot(
      eye[0] - union.center[0],
      eye[1] - union.center[1],
      eye[2] - union.center[2],
    );
    near(distance, 320, 0.5, 'Aim & fit honours explicit distance');
    checkFits(state, state.objects.map((object) => object.bounds), 10, 'Aim & fit distance 320');

    // Without cropping, aspect comes from the authored camera resolution.
    await setupFitScene({ aim: true, margin: 10, resolution: [1600, 900], cropAspect: false });
    state = await measure(page);
    checkFits(state, state.objects.map((object) => object.bounds), 10, '16:9 fit');
    check('fit preserves the camera resolution aspect when crop is off',
      state.camera.resolution[0] === 1600 && state.camera.resolution[1] === 900,
      `${state.camera.resolution}`);

    // With cropping on, the resolution aspect follows the selection so the
    // margin is used on both axes instead of leaving slack on one.
    await setupFitScene({ aim: true, margin: 10, resolution: [1600, 900], cropAspect: true });
    state = await measure(page);
    const croppedBounds = checkFits(state, state.objects.map((object) => object.bounds), 10, 'cropped fit');
    const selectionAspect = (croppedBounds.maxX - croppedBounds.minX)
      / Math.max(1e-6, croppedBounds.maxY - croppedBounds.minY);
    const cameraAspect = state.camera.resolution[0] / state.camera.resolution[1];
    check('crop fits the camera aspect to the selection',
      Math.abs(cameraAspect - selectionAspect) < 0.02,
      `camera ${cameraAspect.toFixed(4)} selection ${selectionAspect.toFixed(4)}`);
    check('crop trims the empty dimension',
      (state.camera.resolution[0] !== 1600 || state.camera.resolution[1] !== 900)
      && (state.camera.resolution[0] === 1600 || state.camera.resolution[1] === 900),
      `${state.camera.resolution}`);

    // Orthographic and fisheye fit their own field parameter.
    await setupFitScene({ aim: true, margin: 10, lens: 'orthographic' });
    state = await measure(page);
    check('orthographic fit changes orthoHeight', Number.isFinite(state.camera.orthoHeight) && state.camera.orthoHeight > 0,
      `orthoHeight=${state.camera.orthoHeight}`);
    const orthoBounds = checkFits(state, state.objects.map((object) => object.bounds), 10, 'orthographic fit');
    checkCentered(state, orthoBounds, 'orthographic fit', 3);
    const beforeWarp = state.camera.warp;
    await setupFitScene({ aim: true, margin: 10, lens: 'fisheye' });
    state = await measure(page);
    const fisheyeBounds = checkFits(state, state.objects.map((object) => object.bounds), 10, 'fisheye fit');
    checkCentered(state, fisheyeBounds, 'fisheye fit', 3);
    check('fisheye fit has a valid warp', state.camera.warp >= 0 && state.camera.warp <= 1,
      `warp=${state.camera.warp} (was ${beforeWarp})`);
    near(state.camera.warp, beforeWarp, 0.001,
      'fisheye fit preserves the authored strength when focal length can fill');
    check('fisheye fit keeps a usable focal baseline', state.camera.fov >= 5 && state.camera.fov <= 170,
      `fov=${state.camera.fov}`);

    // Frame camera uses the whole scene rather than a selection. It must size a
    // fisheye by distance; the old 60 degree baseline formula left the scene
    // as a small dot in the disc.
    await page.evaluate(() => {
      const s = window.__scene3d;
      s.setCamera({
        position: [-40, 90, -900], rotation: [0, 0, 0], lens: 'fisheye',
        fov: 48, warp: 0.5, resolution: [1280, 960],
      });
      s.select('camera');
      s.frameCamera();
    });
    state = await measure(page);
    const framed = checkFits(state, state.objects.map((object) => object.bounds), 8, 'fisheye Frame camera', { tight: false });
    check('Frame camera sizes a fisheye to the scene',
      (framed.maxY - framed.minY) > 960 * 0.4,
      `height=${(framed.maxY - framed.minY).toFixed(1)} of 960`);

    // Screenshot the tight and margined frames through the camera view.
    await setupFitScene({ aim: true, margin: 20 });
    await page.evaluate(() => window.__scene3d.setViewMode('camera'));
    await new Promise((resolve) => setTimeout(resolve, 120));
    await page.screenshot({ path: join(OUT, 'fit-margin-20.png'), timeout: stepMs });

    await setupFitScene({ aim: true, margin: 0 });
    await page.evaluate(() => window.__scene3d.setViewMode('camera'));
    await new Promise((resolve) => setTimeout(resolve, 120));
    await page.screenshot({ path: join(OUT, 'fit-margin-0.png'), timeout: stepMs });
    await page.evaluate(() => window.__scene3d.setViewMode('orbit'));
  });

  // ------------------------------------------------------------- gizmo ends --
  // ------------------------------------------------------- pinned fit test --
  // A pinned Camera panel is an independent subject. Fit and Aim & fit must
  // target that camera and the current object selection even when the camera
  // row is no longer selected.
  await step('pinned camera fit', async () => {
    const ids = await page.evaluate(() => {
      const s = window.__scene3d;
      for (const object of s.measure().objects) s.remove(object.id);
      s.addPlane();
      s.addPlane();
      s.addPlane();
      const list = s.measure().objects.map((object) => object.id);
      s.setTransform(list[0], { position: [-150, 80, 0] });
      s.setTransform(list[1], { position: [160, -60, -350] });
      s.setTransform(list[2], { position: [0, 260, -120] });
      s.setCamera({
        position: [-40, 90, -900], rotation: [0, 0, 0], lens: 'perspective',
        fov: 48, warp: 0.5, resolution: [1280, 960], cropAspect: true,
      });
      s.selectMany([...list, 'camera']);
      return list;
    });
    await settle(page, 100);
    await page.click('#inspector-pin');
    await settle(page, 80);
    await page.evaluate((list) => {
      const s = window.__scene3d;
      s.selectMany(list);
      const margin = document.querySelector('.inspector.pinned[data-subject-kind="camera"] [data-pinned-id="fit-margin"]');
      if (margin) margin.value = '10';
    }, ids);
    await settle(page, 100);

    const pinned = await page.evaluate(() => {
      const card = document.querySelector('.inspector.pinned[data-subject-kind="camera"]');
      return {
        exists: Boolean(card),
        fitDisabled: card?.querySelector('[data-pinned-action="fit-keep"]')?.disabled,
        crop: card?.querySelector('[data-pinned-action="fit-crop-toggle"]')?.getAttribute('aria-pressed'),
        aim: card?.querySelector('[data-pinned-action="fit-aim-toggle"]')?.getAttribute('aria-pressed'),
        hint: card?.querySelector('[data-pinned-id="fit-hint"]')?.textContent,
      };
    });
    check('pinned camera panel remains after selecting objects',
      pinned.exists && !pinned.fitDisabled && pinned.crop === 'true' && pinned.aim === 'false',
      JSON.stringify(pinned));

    await page.select('.inspector.pinned[data-subject-kind="camera"] [data-pinned-id="camera-lens"]', 'orthographic');
    await settle(page, 100);
    let state = await measure(page);
    check('pinned camera Lens select changes the camera type',
      state.camera.lens === 'orthographic', state.camera.lens);
    await page.select('.inspector.pinned[data-subject-kind="camera"] [data-pinned-id="camera-lens"]', 'perspective');
    await settle(page, 100);

    await page.click('.inspector.pinned[data-subject-kind="camera"] [data-pinned-action="fit-keep"]');
    await settle(page, 140);
    state = await measure(page);
    check('pinned Fit works without camera selection',
      Boolean(state.cameraFitInfo) && state.cameraFitInfo.startsWith('3 fitted'),
      JSON.stringify({ info: state.cameraFitInfo, selected: state.selected }));
    const pinnedBounds = checkFits(state, state.objects.map((object) => object.bounds), 10,
      'pinned camera Fit');
    const pinnedSelectionAspect = (pinnedBounds.maxX - pinnedBounds.minX)
      / Math.max(1e-6, pinnedBounds.maxY - pinnedBounds.minY);
    check('pinned Fit crops the camera aspect',
      Math.abs(state.camera.resolution[0] / state.camera.resolution[1] - pinnedSelectionAspect) < 0.02,
      `${state.camera.resolution}`);

    const beforeAim = state.camera.matrix.slice();
    await page.click('.inspector.pinned[data-subject-kind="camera"] [data-pinned-action="fit-aim-toggle"]');
    const aimPressed = await page.evaluate(() => document.querySelector(
      '.inspector.pinned[data-subject-kind="camera"] [data-pinned-action="fit-aim-toggle"]',
    )?.getAttribute('aria-pressed'));
    check('pinned Aim toggle reflects the fit mode', aimPressed === 'true', String(aimPressed));
    await page.click('.inspector.pinned[data-subject-kind="camera"] [data-pinned-action="fit-keep"]');
    await settle(page, 140);
    state = await measure(page);
    check('pinned Aim fit works without camera selection',
      Boolean(state.cameraFitInfo) && state.cameraFitInfo.startsWith('3 fitted')
      && state.camera.matrix.some((value, index) => Math.abs(value - beforeAim[index]) > 0.01),
      JSON.stringify({ info: state.cameraFitInfo }));
    checkFits(state, state.objects.map((object) => object.bounds), 10, 'pinned camera Aim fit');
    await page.screenshot({ path: join(OUT, 'pinned-camera-fit.png'), timeout: stepMs });

    // Active Camera inspector lens selector too.
    await page.evaluate(() => {
      const card = document.querySelector('.inspector.pinned[data-subject-kind="camera"]');
      card?.querySelector('.inspector-close')?.click();
      window.__scene3d.select('camera');
    });
    await settle(page, 100);
    await page.select('#camera-lens', 'orthographic');
    await settle(page, 100);
    state = await measure(page);
    check('active Camera inspector Lens select changes the camera type',
      state.camera.lens === 'orthographic', state.camera.lens);
    await page.select('#camera-lens', 'perspective');
    await settle(page, 100);

    // The top-toolbar lens switch changes the projection only. It must not
    // silently re-frame and move the scene camera.
    await page.evaluate(() => {
      const s = window.__scene3d;
      s.setViewMode('camera');
      s.select('camera');
      s.setCamera({
        position: [-40, 90, -900], rotation: [5, 20, 0], lens: 'perspective',
        fov: 48, warp: 0.5, resolution: [1280, 960],
      });
    });
    await settle(page, 100);
    const placementBeforeLens = (await measure(page)).camera.matrix.slice();
    await page.evaluate(() => document.querySelector('#lens button[data-lens="orthographic"]').click());
    await settle(page, 100);
    let lensState = await measure(page);
    check('toolbar lens switch changes the camera type', lensState.camera.lens === 'orthographic',
      lensState.camera.lens);
    check('toolbar lens switch does not move the camera',
      lensState.camera.matrix.every((value, index) => Math.abs(value - placementBeforeLens[index]) < 1e-9),
      JSON.stringify({ before: placementBeforeLens, after: lensState.camera.matrix }));
    await page.evaluate(() => document.querySelector('#lens button[data-lens="perspective"]').click());
    await settle(page, 100);
    lensState = await measure(page);
    check('switching lens back also leaves the camera placement alone',
      lensState.camera.lens === 'perspective'
      && lensState.camera.matrix.every((value, index) => Math.abs(value - placementBeforeLens[index]) < 1e-9),
      JSON.stringify({ lens: lensState.camera.lens, after: lensState.camera.matrix }));
    await page.evaluate(() => window.__scene3d.setViewMode('orbit'));
    await settle(page, 80);
  });

  // ------------------------------------------------- camera-view navigation --
  await step('camera view navigation', async () => {
    await page.evaluate(() => {
      const s = window.__scene3d;
      s.setCamera({
        position: [-40, 90, -900], rotation: [5, 20, 0], lens: 'perspective',
        fov: 48, warp: 0.5, resolution: [1280, 960],
      });
      s.setViewMode('camera');
      s.select('camera');
    });
    await settle(page, 120);
    const center = await page.evaluate(() => {
      const rect = document.getElementById('view').getBoundingClientRect();
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    });
    const matrixOf = (state) => state.camera.matrix.slice();

    const initial = await measure(page);
    let before = matrixOf(initial);
    const viewTargetBefore = initial.view.target.slice();
    await page.mouse.move(center.x, center.y);
    await page.mouse.down();
    await page.mouse.move(center.x + 90, center.y + 35, { steps: 6 });
    await page.mouse.up();
    await settle(page, 150);
    let state = await measure(page);
    const beforePose = M4.decompose(before);
    const afterPose = M4.decompose(state.camera.matrix);
    const rotateDrift = Math.hypot(
      state.camera.matrix[12] - before[12],
      state.camera.matrix[13] - before[13],
      state.camera.matrix[14] - before[14],
    );
    check('dragging inside camera view rotates the scene camera on its origin',
      rotateDrift < 1e-4
      && state.camera.matrix.some((value, index) => (index < 12 || index > 14)
        && Math.abs(value - before[index]) > 1e-4)
      && Math.abs(afterPose.rotation[0] - beforePose.rotation[0] - 35 * 0.22) < 0.15
      && Math.abs(afterPose.rotation[1] - beforePose.rotation[1] - 90 * 0.24) < 0.15
      && Math.abs(afterPose.rotation[2] - beforePose.rotation[2]) < 1e-6
      && state.view.target.every((value, index) => Math.abs(value - viewTargetBefore[index]) < 1e-6),
      JSON.stringify({ before, after: state.camera.matrix, rotateDrift, beforePose, afterPose }));

    const beforePan = matrixOf(state);
    const viewTargetBeforePan = state.view.target.slice();
    await page.keyboard.down('Shift');
    await page.mouse.move(center.x, center.y);
    await page.mouse.down();
    await page.mouse.move(center.x + 45, center.y - 20, { steps: 5 });
    await page.mouse.up();
    await page.keyboard.up('Shift');
    await settle(page, 150);
    state = await measure(page);
    const beforePanRotation = beforePan.slice(0, 11).filter((_, index) => index % 4 !== 3);
    const afterPanRotation = state.camera.matrix.slice(0, 11).filter((_, index) => index % 4 !== 3);
    const panVector = [
      state.camera.matrix[12] - beforePan[12],
      state.camera.matrix[13] - beforePan[13],
      state.camera.matrix[14] - beforePan[14],
    ];
    const panDistance = Math.hypot(...panVector);
    const dot3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    const panRight = dot3(panVector, beforePan.slice(0, 3));
    const panUp = dot3(panVector, beforePan.slice(4, 7));
    const panForward = dot3(panVector, beforePan.slice(8, 11));
    check('shift-drag inside camera view pans the scene camera at content scale',
      panDistance > 10 && panDistance < 400
      && panRight < -1 && panUp < -0.5 && Math.abs(panForward) < 1e-4
      && afterPanRotation.every((value, index) => Math.abs(value - beforePanRotation[index]) < 1e-6)
      && state.view.target.every((value, index) => Math.abs(value - viewTargetBeforePan[index]) < 1e-6),
      JSON.stringify({ before: beforePan, after: state.camera.matrix, panDistance, panRight, panUp, panForward }));

    const beforeWheel = state.camera.matrix.slice();
    const beforeWheelFov = state.camera.fov;
    await page.keyboard.down('Shift');
    await page.mouse.move(center.x, center.y);
    await page.mouse.wheel({ deltaY: -180 });
    await page.keyboard.up('Shift');
    await settle(page, 250);
    state = await measure(page);
    const wheelForward = beforeWheel.slice(8, 11);
    const wheelTravel = [0, 1, 2].reduce((sum, axis) => (
      sum + (state.camera.matrix[12 + axis] - beforeWheel[12 + axis]) * wheelForward[axis]
    ), 0);
    check('shift-wheel moves the camera without zooming',
      state.camera.matrix.some((value, index) => Math.abs(value - beforeWheel[index]) > 1e-3)
      && Math.abs(state.camera.fov - beforeWheelFov) < 1e-6,
      JSON.stringify({ matrix: state.camera.matrix, fov: state.camera.fov, beforeFov: beforeWheelFov }));
    check('shift-wheel-up moves backwards along the camera direction', wheelTravel < -1e-3,
      `forward travel=${wheelTravel.toFixed(3)}`);

    await page.evaluate(() => window.__scene3d.setViewMode('orbit'));
    await settle(page, 100);
    const beforeOrbitDrag = await measure(page);
    await page.mouse.move(center.x, center.y);
    await page.mouse.down();
    await page.mouse.move(center.x + 60, center.y + 20, { steps: 5 });
    await page.mouse.up();
    await settle(page, 160);
    state = await measure(page);
    const angleDelta = (a, b) => {
      let delta = a - b;
      while (delta > 180) delta -= 360;
      while (delta < -180) delta += 360;
      return delta;
    };
    check('Orbit view drag still orbits around its target and leaves the scene camera untouched',
      state.camera.matrix.every((value, index) => Math.abs(value - beforeOrbitDrag.camera.matrix[index]) < 1e-9)
      && state.view.target.every((value, index) => Math.abs(value - beforeOrbitDrag.view.target[index]) < 1e-6)
      && Math.abs(angleDelta(state.view.yaw, beforeOrbitDrag.view.yaw) + 60 * 0.24) < 0.15
      && Math.abs(state.view.pitch - beforeOrbitDrag.view.pitch - 20 * 0.22) < 0.15,
      JSON.stringify({ before: beforeOrbitDrag.view, after: state.view }));
    const orbitTargetBeforeDragPan = state.view.target.slice();
    await page.keyboard.down('Shift');
    await page.mouse.move(center.x, center.y);
    await page.mouse.down();
    await page.mouse.move(center.x + 30, center.y - 15, { steps: 4 });
    await page.mouse.up();
    await page.keyboard.up('Shift');
    await settle(page, 160);
    state = await measure(page);
    check('Orbit view shift-drag pans its target and leaves the scene camera untouched',
      state.camera.matrix.every((value, index) => Math.abs(value - beforeOrbitDrag.camera.matrix[index]) < 1e-9)
      && Math.hypot(
        state.view.target[0] - orbitTargetBeforeDragPan[0],
        state.view.target[1] - orbitTargetBeforeDragPan[1],
        state.view.target[2] - orbitTargetBeforeDragPan[2],
      ) > 1
      && Math.abs(state.view.zoom - beforeOrbitDrag.view.zoom) < 1e-9,
      JSON.stringify({ before: orbitTargetBeforeDragPan, after: state.view.target }));
    const beforeOrbitWheel = await measure(page);
    await page.keyboard.down('Shift');
    await page.mouse.move(center.x, center.y);
    await page.mouse.wheel({ deltaY: -180 });
    await page.keyboard.up('Shift');
    await settle(page, 250);
    state = await measure(page);
    const orbitYaw = beforeOrbitWheel.view.yaw * Math.PI / 180;
    const orbitPitch = beforeOrbitWheel.view.pitch * Math.PI / 180;
    const orbitForward = [
      Math.sin(orbitYaw) * Math.cos(orbitPitch),
      Math.sin(orbitPitch),
      -Math.cos(orbitYaw) * Math.cos(orbitPitch),
    ];
    const orbitTravel = [0, 1, 2].reduce((sum, axis) => (
      sum + (state.view.target[axis] - beforeOrbitWheel.view.target[axis]) * orbitForward[axis]
    ), 0);
    check('shift-wheel in orbit view moves the target instead of zooming',
      state.view.target.some((value, index) => Math.abs(value - beforeOrbitWheel.view.target[index]) > 1e-3)
      && Math.abs(state.view.zoom - beforeOrbitWheel.view.zoom) < 1e-9,
      JSON.stringify({ before: beforeOrbitWheel.view, after: state.view }));
    check('shift-wheel-up moves the orbit target backwards', orbitTravel < -1e-3,
      `forward travel=${orbitTravel.toFixed(3)}`);
  });

  await step('axis gizmo visible endpoints', async () => {
    const AXIS_VECTORS = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] };
    const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

    const clickGizmo = async (key, sign) => {
      const target = await page.evaluate(({ wantedKey, wantedSign }) => {
        const s = window.__scene3d;
        const requested = s.gizmoTargets().find((entry) => entry.key === wantedKey && entry.sign === wantedSign);
        if (!requested) return null;
        // Coincident + and - balls are painted back to front; the one with the
        // larger view-space z is the one the user sees, so click that.
        const candidates = s.gizmoTargets()
          .filter((entry) => Math.hypot(entry.x - requested.x, entry.y - requested.y) < 0.5)
          .sort((a, b) => a.z - b.z);
        const top = candidates[0] || requested;
        const rect = document.getElementById('axis-gizmo-canvas').getBoundingClientRect();
        return { x: rect.left + top.x, y: rect.top + top.y, key: top.key, sign: top.sign };
      }, { wantedKey: key, wantedSign: sign });
      if (!target) throw new Error(`no gizmo target for ${key}${sign > 0 ? '+' : '-'}`);
      await page.mouse.click(target.x, target.y);
      await wait(680);
      return target;
    };

    await page.evaluate(() => window.__scene3d.setViewMode('orbit'));
    for (const key of ['x', 'y', 'z']) {
      for (const sign of [1, -1]) {
        await page.evaluate(() => window.__scene3d.setView(-24, 14, 1));
        await wait(80);
        const target = await clickGizmo(key, sign);
        const state = await measure(page);
        const yaw = state.view.yaw * Math.PI / 180;
        const pitch = state.view.pitch * Math.PI / 180;
        const eye = [Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch)];
        const axis = AXIS_VECTORS[target.key];
        const dot = eye[0] * axis[0] + eye[1] * axis[1] + eye[2] * axis[2];
        check(`orbit gizmo ${target.key}${target.sign > 0 ? '+' : '-'} lands on that view`,
          dot * target.sign > 0.999, `eye=${eye.map((value) => value.toFixed(2))}`);
      }
    }

    // Camera view: X and Y are separated at the front view; Z is exactly
    // end-on, so the test clicks the painted-on-top ball from both sides.
    await page.evaluate(() => {
      const s = window.__scene3d;
      for (const object of s.measure().objects) s.remove(object.id);
      s.addPlane();
      s.setCamera({
        position: [0, 0, -600], rotation: [0, 0, 0], lens: 'perspective',
        fov: 48, resolution: [1280, 960],
      });
      s.select('camera');
      s.setViewMode('camera');
    });
    for (const key of ['x', 'y']) {
      for (const sign of [1, -1]) {
        await page.evaluate(() => window.__scene3d.setCamera({
          position: [0, 0, -600], rotation: [0, 0, 0],
        }));
        await wait(80);
        const target = await clickGizmo(key, sign);
        const state = await measure(page);
        const eye = [state.camera.matrix[12] / 600, state.camera.matrix[13] / 600, state.camera.matrix[14] / 600];
        const axis = AXIS_VECTORS[target.key];
        const dot = eye[0] * axis[0] + eye[1] * axis[1] + eye[2] * axis[2];
        check(`camera gizmo ${target.key}${target.sign > 0 ? '+' : '-'} lands on that view`,
          dot * target.sign > 0.999, `eye=${eye.map((value) => value.toFixed(2))}`);
      }
    }
    for (const [side, cameraSpec] of [
      ['front', { position: [0, 0, -600], rotation: [0, 0, 0] }],
      ['back', { position: [0, 0, 600], rotation: [0, 180, 0] }],
    ]) {
      await page.evaluate((spec) => window.__scene3d.setCamera(spec), cameraSpec);
      await wait(100);
      const target = await clickGizmo('z', 1);
      const state = await measure(page);
      const eye = [state.camera.matrix[12] / 600, state.camera.matrix[13] / 600, state.camera.matrix[14] / 600];
      const dot = eye[2];
      check(`camera gizmo ${side} end-on ball selects its visible end`,
        target.sign > 0 ? dot > 0.999 : dot < -0.999,
        `visible=${target.sign > 0 ? '+Z' : '-Z'} eye.z=${eye[2].toFixed(2)}`);
    }

    // Near end-on: the two Z circles overlap. Click inside the visible top
    // circle but closer to the hidden ball's centre. The top ball must win.
    await page.evaluate(() => window.__scene3d.setCamera({
      position: [0, 0, -600], rotation: [0, 4, 0],
    }));
    await wait(120);
    const overlap = await page.evaluate(() => {
      const targets = window.__scene3d.gizmoTargets();
      const orderOk = targets.every((entry, index) => index === 0 || entry.z <= targets[index - 1].z + 1e-9);
      const zHits = targets.filter((entry) => entry.key === 'z').sort((a, b) => a.z - b.z);
      const top = zHits[0];
      const under = zHits[1];
      const dx = under.x - top.x;
      const dy = under.y - top.y;
      const length = Math.hypot(dx, dy) || 1;
      const rect = document.getElementById('axis-gizmo-canvas').getBoundingClientRect();
      return {
        orderOk,
        topSign: top.sign,
        clickX: rect.left + top.x + (dx / length) * top.visualRadius * 0.82,
        clickY: rect.top + top.y + (dy / length) * top.visualRadius * 0.82,
        separation: Math.hypot(dx, dy),
      };
    });
    check('gizmo paint order runs farthest to nearest',
      overlap.orderOk, `z order ${overlap.orderOk}`);
    await page.mouse.click(overlap.clickX, overlap.clickY);
    await wait(680);
    const overlapState = await measure(page);
    const overlapEye = [
      overlapState.camera.matrix[12] / 600,
      overlapState.camera.matrix[13] / 600,
      overlapState.camera.matrix[14] / 600,
    ];
    check('overlapping-ball click selects the visible top ball',
      overlapEye[2] * overlap.topSign > 0.999,
      `separation=${overlap.separation.toFixed(2)} visible=${overlap.topSign > 0 ? '+Z' : '-Z'} eye.z=${overlapEye[2].toFixed(2)}`);
    await page.evaluate(() => window.__scene3d.setViewMode('orbit'));
  });

  // ------------------------------------------------------- align/distribute --
  await step('camera in alignment and distribution', async () => {
    await page.evaluate(() => {
      const s = window.__scene3d;
      for (const object of s.measure().objects) s.remove(object.id);
      s.addPlane();
      s.addPlane();
      s.addPlane();
    });
    const ids = await page.evaluate(() => window.__scene3d.measure().objects.map((object) => object.id));

    const setupAlignScene = async (positions, cameraPosition, relative = 'selection') => {
      await page.evaluate((spec) => {
        const s = window.__scene3d;
        spec.ids.forEach((id, index) => s.setTransform(id, { position: spec.positions[index] }));
        s.setCamera({
          position: spec.camera,
          rotation: [0, 0, 0],
          lens: 'perspective',
          fov: 48,
          resolution: [1280, 960],
        });
        s.selectMany([...spec.ids, 'camera']);
        document.getElementById('align-relative').value = spec.relative;
        window.__scene3d.setViewMode('orbit');
      }, { ids, positions, camera: cameraPosition, relative });
    };

    await setupAlignScene(
      [[-300, 0, 0], [0, 200, 0], [300, -100, 0]],
      [100, 400, -500],
    );
    let state = await measure(page);
    check('camera can be part of a multi-selection', state.selected?.kind === 'camera'
      && state.selectedIds.length === 3, JSON.stringify({ selected: state.selected, ids: state.selectedIds }));

    const panel = await page.evaluate(() => ({
      count: document.getElementById('align-count').textContent,
      distributeDisabled: document.querySelector('button[data-distribute="x-center"]').disabled,
      alignDisabled: document.querySelector('button[data-align="x-center"]').disabled,
    }));
    check('align panel counts the camera', panel.count === '4 selected', `count=${panel.count}`);
    check('distribute enables with camera + 3 objects', !panel.distributeDisabled);
    check('align enables with camera + objects', !panel.alignDisabled);

    // Align centres through the actual UI button. The union is captured before
    // anything moves, so every item must land on the same pre-move centre.
    const before = state;
    const allBefore = [...before.objects.map((object) => object.bounds), cameraBounds(before)];
    const union = unionBounds(allBefore);
    await page.evaluate(() => {
      document.getElementById('align-relative').value = 'selection';
      document.querySelector('button[data-align="x-center"]').click();
    });
    state = await measure(page);
    near(cameraPosition(state)[0], union.center[0], 0.01, 'align centre X moves the camera');
    for (const object of state.objects) {
      near(object.bounds.center[0], union.center[0], 0.01, `align centre X moves ${object.name}`);
    }

    await page.evaluate(() => window.__scene3d.undo());
    state = await measure(page);
    near(cameraPosition(state)[0], before.camera.matrix[12], 0.01, 'undo restores the aligned camera');
    for (const object of before.objects) {
      const restored = state.objects.find((entry) => entry.id === object.id);
      near(restored.transform.position[0], object.transform.position[0], 0.01,
        `undo restores aligned ${object.name}`);
    }

    // Relative to: Last selected with the camera primary uses the camera as
    // the fixed anchor. This path previously dereferenced a null primary.
    await setupAlignScene(
      [[-300, 0, 0], [0, 200, 0], [300, -100, 0]],
      [100, 400, -500],
      'last',
    );
    const anchorBefore = await measure(page);
    const cameraY = anchorBefore.camera.matrix[13];
    await page.evaluate(() => {
      document.querySelector('button[data-align="y-center"]').click();
    });
    state = await measure(page);
    near(cameraPosition(state)[1], cameraY, 1e-9, 'anchor camera stays fixed during last-selected align');
    for (const object of state.objects) {
      near(object.bounds.center[1], cameraY, 0.01, `last-selected align moves ${object.name} to the camera`);
    }

    // Edge flush uses the camera point as the anchor edge.
    await page.evaluate(() => {
      document.getElementById('align-relative').value = 'last';
      document.querySelector('button[data-align-anchor="x-min-to-max"]').click();
    });
    state = await measure(page);
    const cameraX = cameraPosition(state)[0];
    for (const object of state.objects) {
      near(object.bounds.min[0], cameraX, 0.01, `anchor flush puts ${object.name} beside the camera`);
    }

    // Distribute centres must include the camera as one of the ordered items.
    await setupAlignScene(
      [[-400, 100, 0], [50, -50, 0], [500, 20, 0]],
      [-600, 400, -500],
    );
    const distBefore = await measure(page);
    const distItems = [
      ...distBefore.objects.map((object) => ({ id: object.id, bounds: object.bounds })),
      { id: 'camera', bounds: cameraBounds(distBefore) },
    ];
    distItems.sort((a, b) => a.bounds.center[0] - b.bounds.center[0]);
    const first = distItems[0].bounds.center[0];
    const last = distItems[distItems.length - 1].bounds.center[0];
    const stepX = (last - first) / (distItems.length - 1);
    const expectedCenter = new Map(distItems.map((item, index) => [item.id, first + stepX * index]));
    await page.evaluate(() => {
      document.querySelector('button[data-distribute="x-center"]').click();
    });
    state = await measure(page);
    near(cameraPosition(state)[0], expectedCenter.get('camera'), 0.01,
      'distribute centres moves the camera');
    for (const object of state.objects) {
      near(object.bounds.center[0], expectedCenter.get(object.id), 0.01,
        `distribute centres places ${object.name}`);
    }

    // Spacing distribution treats the camera as a zero-width item and keeps
    // the extreme extents fixed.
    await setupAlignScene(
      [[-400, 100, 0], [50, -50, 0], [500, 20, 0]],
      [-600, 400, -500],
    );
    const gapBefore = await measure(page);
    const gapItems = [
      ...gapBefore.objects.map((object) => ({ id: object.id, bounds: object.bounds })),
      { id: 'camera', bounds: cameraBounds(gapBefore) },
    ];
    gapItems.sort((a, b) => a.bounds.min[0] - b.bounds.min[0]);
    const firstMin = gapItems[0].bounds.min[0];
    const lastMax = gapItems[gapItems.length - 1].bounds.max[0];
    const totalWidth = gapItems.reduce((sum, item) => sum + item.bounds.size[0], 0);
    const gap = (lastMax - firstMin - totalWidth) / (gapItems.length - 1);
    let cursor = firstMin;
    const expectedGap = new Map();
    for (const item of gapItems) {
      expectedGap.set(item.id, { min: cursor, max: cursor + item.bounds.size[0] });
      cursor += item.bounds.size[0] + gap;
    }
    await page.evaluate(() => {
      document.querySelector('button[data-distribute="x-gap"]').click();
    });
    state = await measure(page);
    const cameraGap = expectedGap.get('camera');
    near(cameraPosition(state)[0], cameraGap.min, 1e-9, 'spacing distribution keeps the camera width zero');
    for (const object of state.objects) {
      const expected = expectedGap.get(object.id);
      near(object.bounds.min[0], expected.min, 0.01, `spacing distribution places ${object.name}`);
    }

    // "Move selection as group": translate every non-anchor selected item by
    // one delta, preserving their internal spacing.
    await setupAlignScene(
      [[-300, 0, 0], [0, 100, 0], [300, -50, 0]],
      [100, 400, -500],
      'last',
    );
    const groupBefore = await measure(page);
    await page.evaluate(() => window.__scene3d.setAlignAsGroup(true));
    const groupPressed = await page.evaluate(() => {
      const button = document.getElementById('align-as-group');
      return {
        pressed: button.getAttribute('aria-pressed'),
        title: button.title,
        label: button.getAttribute('aria-label'),
      };
    });
    check('align-as-group button is pressed and labelled', groupPressed.pressed === 'true'
      && /group/i.test(`${groupPressed.title} ${groupPressed.label}`), JSON.stringify(groupPressed));
    const beforePositions = groupBefore.objects.map((object) => object.transform.position[0]);
    const beforeSpacing = beforePositions.slice(1).map((value, index) => value - beforePositions[index]);
    await page.evaluate(() => {
      document.getElementById('align-relative').value = 'last';
      document.querySelector('button[data-align="x-center"]').click();
    });
    let groupedState = await measure(page);
    const movedPositions = groupedState.objects.map((object) => object.transform.position[0]);
    const movedSpacing = movedPositions.slice(1).map((value, index) => value - movedPositions[index]);
    check('group mode preserves relative X spacing',
      movedSpacing.every((value, index) => Math.abs(value - beforeSpacing[index]) < 0.01),
      `${beforeSpacing} -> ${movedSpacing}`);
    movedPositions.forEach((value, index) => {
      near(value, beforePositions[index] + 100, 0.01,
        'group mode translates every moving object by the same X delta');
    });
    near(cameraPosition(groupedState)[0], 100, 1e-9, 'group mode leaves the last-selected anchor camera fixed');

    await page.evaluate(() => {
      document.querySelector('button[data-align-anchor="x-min-to-max"]').click();
    });
    groupedState = await measure(page);
    const flushed = groupedState.objects.map((object) => object.transform.position[0]);
    const flushedSpacing = flushed.slice(1).map((value, index) => value - flushed[index]);
    check('group anchor flush preserves relative spacing',
      flushedSpacing.every((value, index) => Math.abs(value - movedSpacing[index]) < 0.01),
      `${movedSpacing} -> ${flushedSpacing}`);
    near(Math.min(...groupedState.objects.map((object) => object.bounds.min[0])), 100, 0.01,
      'group anchor flush puts the moving block edge on the camera');
    near(cameraPosition(groupedState)[0], 100, 1e-9,
      'group anchor flush leaves the camera anchor fixed');
    await page.evaluate(() => window.__scene3d.setAlignAsGroup(false));

    // Preserve group positioning: a group contributes one union box while an
    // ungrouped object beside it still aligns independently.
    await setupAlignScene(
      [[-200, 0, 0], [0, 100, 0], [300, 0, 0]],
      [100, 400, -500],
      'last',
    );
    await page.evaluate(() => {
      const s = window.__scene3d;
      const ids = s.measure().objects.map((object) => object.id);
      s.selectMany([ids[0], ids[1]]);
      s.groupSelected();
      s.selectMany([...ids, 'camera']);
      s.setAlignPreserveGroups(true);
    });
    const preserveBefore = await measure(page);
    const preserveGroupId = await page.evaluate(() => window.__scene3d.groups()[0].id);
    const preservePressed = await page.evaluate(() => ({
      pressed: document.getElementById('align-preserve-groups').getAttribute('aria-pressed'),
      title: document.getElementById('align-preserve-groups').title,
    }));
    check('preserve-groups toggle is pressed and labelled',
      preservePressed.pressed === 'true' && /group/i.test(preservePressed.title),
      JSON.stringify(preservePressed));
    const preserveStart = preserveBefore.objects.map((object) => object.transform.position[0]);
    await page.evaluate(() => {
      document.getElementById('align-relative').value = 'last';
      document.querySelector('button[data-align="x-center"]').click();
    });
    let preserveState = await measure(page);
    const preserveMoved = preserveState.objects.map((object) => object.transform.position[0]);
    const groupPair = preserveState.objects
      .filter((object) => object.groupId === preserveGroupId)
      .map((object) => object.transform.position[0]);
    const objectOnly = preserveState.objects
      .filter((object) => object.groupId !== preserveGroupId)
      .map((object) => object.transform.position[0]);
    near(groupPair[1] - groupPair[0], 200, 0.01,
      'preserve-groups keeps the internal group spacing');
    near(objectOnly[0], 100, 0.01,
      'ungrouped object still aligns to the camera anchor');
    near(cameraPosition(preserveState)[0], 100, 1e-9,
      'preserve-groups leaves the anchor camera fixed');
    check('preserve-groups moved the group and object independently',
      Math.abs((preserveStart[0] + 200) - groupPair[0]) < 0.01
      && Math.abs((preserveStart[2] - 200) - objectOnly[0]) < 0.01,
      JSON.stringify({ preserveStart, preserveMoved, groupPair, objectOnly }));

    await page.evaluate(() => {
      document.querySelector('button[data-align-anchor="x-min-to-max"]').click();
    });
    preserveState = await measure(page);
    const groupPairFlushed = preserveState.objects
      .filter((object) => object.groupId === preserveGroupId)
      .map((object) => object.transform.position[0]);
    near(groupPairFlushed[1] - groupPairFlushed[0], 200, 0.01,
      'preserve-groups anchor flush keeps group spacing');
    near(Math.min(...preserveState.objects
      .filter((object) => object.groupId === preserveGroupId)
      .map((object) => object.bounds.min[0])), 100, 0.01,
      'preserve-groups flushes the group box edge to the anchor');
    await page.evaluate(() => window.__scene3d.setAlignAsGroup(true));
    await new Promise((resolve) => setTimeout(resolve, 50));
    await page.screenshot({ path: join(OUT, 'align-mode-buttons.png'), timeout: stepMs });
    await page.evaluate(() => {
      window.__scene3d.setAlignAsGroup(false);
      window.__scene3d.setAlignPreserveGroups(false);
    });

    // Screenshot the distributed selection with the camera inspector open.
    await page.screenshot({ path: join(OUT, 'align-camera.png'), timeout: stepMs });
  });

  check('no page errors', errors.length === 0, errors.join(' | '));

  const result = {
    ok: failures.length === 0,
    checks: checks.length,
    failures,
    errors,
    outputs: OUT,
  };
  console.log(JSON.stringify(result, null, 2));
  return result.ok;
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
