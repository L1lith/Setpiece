#!/usr/bin/env node
// Project-loaded raster alpha shadows and face-camera billboard clipping.
//
// Two project fixtures are generated under out/:
// 1. A transparent cutout PNG above a lit floor. Loading the project must wire
//    its image decoder (so retained WebGL2 does not fall back for
//    raster-decoder), and the cutout's shadow must follow opaque pixels instead
//    of casting its full rectangular quad. Sampling a floor point behind a
//    transparent corner catches the old rectangle shadow.
// 2. An opaque red face-camera billboard viewed through a fisheye camera at 45°.
//    Retained WebGL2 must render the textured quad (no fisheye fallback), and a
//    forced CPU Camera view must not clip the rotated corners with the old
//    unrotated entry crop rect.
// 3. After enabling face-camera on the cutout, an orbit drag must keep the
//    cached shadow lightmaps (no per-frame rebake) and perform one settled
//    rebake after pointer-up.
//
// The attached operator project is never committed; all fixtures are synthetic.

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { strToU8, zipSync } from '../app/vendor/fflate.js';
import { encodePNG } from '../engine/src/png.js';
import { decodePNG } from '../engine/src/png-decode.js';
import * as M4 from '../engine/src/mat4.js';
import { buildShadowContext } from '../engine/src/shadows.js';
import { evaluateLightingFactor, prepareLighting } from '../engine/src/lighting.js';
import { startWorkspaceServer, launchWebGLBrowser } from './gpu-harness.mjs';

const OUT = 'out/raster-shadow-check';
const CUTOUT_DIR = join(OUT, 'cutout');
const CLIP_DIR = join(OUT, 'clip');
mkdirSync(join(CUTOUT_DIR, 'assets'), { recursive: true });
mkdirSync(join(CLIP_DIR, 'assets'), { recursive: true });
const failures = [];
const errors = [];
let checks = 0;
const check = (condition, message) => {
  checks += 1;
  if (!condition) failures.push(message);
  else console.log(`  ok   ${message}`);
};
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const luma = (image, x, y) => {
  if (x < 0 || y < 0 || x >= image.width || y >= image.height) return 0;
  const index = (y * image.width + x) * 4;
  return (image.data[index] + image.data[index + 1] + image.data[index + 2]) / 3;
};
const patchLuma = (image, cx, cy, radius = 1) => {
  let total = 0;
  let count = 0;
  for (let y = cy - radius; y <= cy + radius; y++) {
    for (let x = cx - radius; x <= cx + radius; x++) {
      if (x < 0 || y < 0 || x >= image.width || y >= image.height) continue;
      total += luma(image, x, y);
      count += 1;
    }
  }
  return count ? total / count : 0;
};
const writePng = (path, width, height, pixel) => {
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const value = pixel(x, y, width, height);
      const index = (y * width + x) * 4;
      data.set(value, index);
    }
  }
  writeFileSync(path, encodePNG(data, width, height));
};
const objectBase = (id, name, kind, matrix, order, extra = {}) => ({
  id,
  name,
  kind,
  matrix,
  opacity: 1,
  renderPriority: 0,
  faceCamera: { x: false, y: false, z: false, mode: 'active' },
  visible: true,
  group: null,
  order,
  material: {
    version: 2,
    touched: false,
    nodes: [{
      id: `${id}-output`, kind: 'output', label: 'Material output',
      position: { x: 330, y: 84 }, controls: {},
    }],
    connections: [],
    composites: {},
  },
  ...extra,
});
const cameraRecord = (matrix, lens = 'perspective', fov = 48, warp = 0) => ({
  matrix, lens, fov, warp, resolution: [1280, 960],
  orthoHeight: 204, cropAspect: true, aimFit: false,
});
const sceneDoc = ({ name, assets, objects, camera, lighting, view, renderMode, editorView }) => ({
  format: 'setpiece.scene',
  version: 1,
  name,
  assets,
  groups: [],
  activeCameraId: 'camera',
  cameras: [{ id: 'camera', name: 'Camera', ...camera }],
  camera,
  objects,
  attachments: [],
  materials: [],
  animations: [],
  cameraAnimations: [],
  cameraShots: [],
  colliders: [],
  triggers: [],
  scripts: [],
  stateMachines: [],
  input: { bindings: [] },
  play: {},
  rig: {},
  voxel: null,
  world: {
    lighting,
    environment: null,
  },
  editor: {
    renderMode,
    view: editorView || view,
    sceneRadius: 220,
  },
});

// --- Shared shadow oracle alpha coverage -------------------------------
{
  const quad = {
    id: 'cutout',
    corners: [[-60, 90, -60], [60, 90, -60], [60, 90, 60], [-60, 90, 60]],
    // Keep the +X half opaque and the -X half transparent, with a 25% strip
    // between them for numeric edge coverage.
    alphaTest: (u) => (u > 0.55 ? 1 : (u > 0.45 ? 0.25 : 0)),
  };
  const lighting = prepareLighting({
    lighting: {
      enabled: true, ambientIntensity: 0.1,
      lights: [{ kind: 'point', color: '#ffffff', intensity: 2, range: 1000, position: [0, 220, 0], shadowSoftness: 0 }],
    },
  }, null, {});
  const surface = {
    normal: [0, 1, 0], viewDir: [0, 1, 0], worldPos: [0, 0, 0], lighting,
  };
  const factor = (x, shadows = buildShadowContext([quad])) => evaluateLightingFactor({
    ...surface, worldPos: [x, 0, 0], shadows, receiverId: 'floor',
  })[0];
  const opaqueHalf = factor(30);
  const transparentHalf = factor(-30);
  const edgeStrip = factor(0);
  check(opaqueHalf < 0.2 && transparentHalf > 1.5,
    `alpha cutout oracle blocks only the opaque half (opaque ${opaqueHalf.toFixed(2)}, transparent ${transparentHalf.toFixed(2)})`);
  check(edgeStrip > opaqueHalf + 0.2 && edgeStrip < transparentHalf - 0.2,
    `numeric alphaTest leaves a partial-coverage edge (${edgeStrip.toFixed(2)})`);

  const soft = prepareLighting({
    lighting: {
      enabled: true, ambientIntensity: 0.1,
      lights: [{ kind: 'point', color: '#ffffff', intensity: 2, range: 1000, position: [0, 220, 0], shadowSoftness: 0.35 }],
    },
  }, null, {});
  const cutout = buildShadowContext([{
    id: 'cutout',
    corners: quad.corners,
    alphaTest: (u) => (u > 0.5 ? 1 : 0),
  }]);
  const softEdgeGradient = [-20, -10, 0, 10].map((x) => evaluateLightingFactor({
    ...surface, worldPos: [x, 0, 0], lighting: soft, shadows: cutout, receiverId: 'floor',
  })[0]);
  check(softEdgeGradient.every((value, index) => index === 0 || value <= softEdgeGradient[index - 1] + 0.02)
    && softEdgeGradient[0] > softEdgeGradient[softEdgeGradient.length - 1] + 0.1,
  `soft shadows sample the cutout mask instead of collapsing to the quad edge (${softEdgeGradient.map((v) => v.toFixed(2)).join(', ')})`);
}

// --- Synthetic fixtures -------------------------------------------------
// Cutout PNG: 128x128, opaque only in the top-left 64x64 quadrant. The
// asymmetric mask proves the shadow samples v=0 at the document's top edge
// instead of flipping it.
writePng(join(CUTOUT_DIR, 'assets', 'cutout.png'), 128, 128, (x, y) => {
  const inside = x < 64 && y < 64;
  return inside ? [255, 255, 255, 255] : [255, 255, 255, 0];
});
const cutoutLight = {
  enabled: true,
  exposure: 1,
  ambientColor: '#ffffff',
  ambientIntensity: 0.12,
  environmentIntensity: 1,
  emitterStrength: 4,
  lights: [{
    id: 'light1', name: 'Key', kind: 'point', color: '#ffffff',
    intensity: 2.4, position: [0, 200, 100], range: 1000,
    enabled: true, shadowSoftness: 0.25,
  }],
};
const cutoutCameraMatrix = M4.invert(M4.lookAt([140, 150, 210], [0, 22, -36], [0, 1, 0]));
const cutoutCamera = cameraRecord(cutoutCameraMatrix, 'perspective', 48, 0);
const cutoutScene = sceneDoc({
  name: 'Raster cutout shadow fixture',
  assets: {
    asset1: { src: 'assets/cutout.png', type: 'image/png', name: 'cutout.png' },
  },
  objects: [
    objectBase('floor', 'Floor', 'shape', M4.rotateX(90), 0, {
      plane: { size: [300, 300], fill: '#808080' },
    }),
    objectBase('png', 'Cutout PNG', 'raster', M4.multiply(M4.translate(0, 70, 0), M4.scale(0.8, 0.8, 0.8)), 1, {
      asset: 'asset1',
      size: [128, 128],
    }),
  ],
  camera: cutoutCamera,
  lighting: cutoutLight,
  renderMode: 'rendered',
  editorView: {
    mode: 'orbit', target: [0, 0, -38], yaw: 0, pitch: 56, distance: 480,
    zoom: 1, lens: 'perspective', fov: 42, warp: 0.5, orthoHeight: 360,
  },
});
writeFileSync(join(CUTOUT_DIR, 'scene.json'), JSON.stringify(cutoutScene, null, 2));

// Clip PNG: 64x64 fully opaque red; billboard faces the camera.
writePng(join(CLIP_DIR, 'assets', 'red.png'), 64, 64, () => [255, 0, 0, 255]);
const clipCameraSpec = cameraRecord(
  M4.invert(M4.lookAt([180, 60, 180], [0, 50, 0], [0, 1, 0])),
  'fisheye', 60, 0,
);
const clipScene = sceneDoc({
  name: 'Billboard camera crop fixture',
  assets: {
    asset1: { src: 'assets/red.png', type: 'image/png', name: 'red.png' },
  },
  objects: [
    // A second entry forces the multi-image blit path where the per-entry crop
    // rect is applied (a single image returns its full canvas untouched).
    objectBase('backdrop', 'Backdrop', 'shape', M4.translate(0, 50, -220), 0, {
      plane: { size: [600, 500], fill: '#404040' },
    }),
    objectBase('png', 'Red billboard', 'raster', M4.multiply(M4.translate(0, 50, 0), M4.scale(2, 2, 2)), 1, {
      asset: 'asset1',
      size: [64, 64],
      faceCamera: { x: true, y: true, z: true, mode: 'active' },
    }),
  ],
  camera: clipCameraSpec,
  lighting: { enabled: false, exposure: 1, ambientColor: '#ffffff', ambientIntensity: 0, lights: [] },
  renderMode: 'editor',
  editorView: {
    mode: 'camera', target: [0, 50, 0], yaw: 0, pitch: 0, distance: 300,
    zoom: 1, lens: 'perspective', fov: 42, warp: 0.5, orthoHeight: 360,
  },
});
writeFileSync(join(CLIP_DIR, 'scene.json'), JSON.stringify(clipScene, null, 2));

// --- Browser checks -----------------------------------------------------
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
  await page.waitForFunction('window.__scene3d', { timeout: 30_000 });
  await wait(250);

  // 1. Cutout project: decoder wiring + cutout shadow.
  await page.evaluate(async (url) => {
    const ed = window.__scene3d;
    await ed.loadSceneFromUrl(url);
    ed.setRendererMode('webgl2');
    ed.setRenderMode('rendered');
    ed.setViewMode('orbit');
    ed.setTarget(0, 0, -38);
    ed.setView(0, 56, 1);
    await new Promise((resolve) => setTimeout(resolve, 700));
  }, `${server.url}/${CUTOUT_DIR}/scene.json`);
  const cutoutState = await page.evaluate(async () => {
    const ed = window.__scene3d;
    const measured = ed.measure();
    const object = measured.objects.find((entry) => entry.id === 'png');
    const project = (point) => {
      const projected = ed.project(point[0], point[1], point[2]);
      const rect = document.getElementById('view').getBoundingClientRect();
      if (!projected) return null;
      return [
        Math.round(rect.left + projected[0] * (rect.width / measured.render.width)),
        Math.round(rect.top + projected[1] * (rect.height / measured.render.height)),
      ];
    };
    // The raster is 128 px scaled 0.8 (102.4 world, half 51.2) centred at
    // (0,70,0). Its opaque top-left quadrant centre is at (-25.6,95.6,0); the
    // transparent bottom-right quadrant centre is at (25.6,44.4,0). Trace both
    // through the point light (0,200,100) onto the floor y=0.
    const light = [0, 200, 100];
    const traceToFloor = (point) => {
      const t = (0 - light[1]) / (point[1] - light[1]);
      return [
        light[0] + (point[0] - light[0]) * t,
        0,
        light[2] + (point[2] - light[2]) * t,
      ];
    };
    const opaqueCenter = traceToFloor([-25.6, 95.6, 0]);
    const transparentCenter = traceToFloor([25.6, 44.4, 0]);
    const shadowCenter = opaqueCenter;
    const shadow = project(opaqueCenter);
    const transparentCorner = project(transparentCenter);
    return {
      decoderReason: measured.renderer.glReason,
      glReasons: measured.renderer.gl?.reasons || [],
      fallback: measured.render?.fallback,
      shadowBakes: measured.shadowLightmaps?.bakes || 0,
      kind: object?.kind,
      shadowCenter,
      transparentCenter,
      shadow,
      transparentCorner,
    };
  });
  check(cutoutState.kind === 'raster' && cutoutState.decoderReason === null
    && !cutoutState.glReasons.includes('raster-decoder'),
  `project-loaded raster wires imageDecoder and stays on WebGL2 (${cutoutState.decoderReason}, [${cutoutState.glReasons}])`);
  const cutoutShot = decodePNG(await page.screenshot({ encoding: 'binary' }));
  const shadowLuma = patchLuma(cutoutShot, ...cutoutState.shadow, 1);
  const transparentLuma = patchLuma(cutoutShot, ...cutoutState.transparentCorner, 1);
  check(cutoutState.shadow && cutoutState.transparentCorner
    && shadowLuma < 80 && transparentLuma > 140 && transparentLuma > shadowLuma + 80,
  `asymmetric cutout casts only its opaque quadrant shadow (opaque ${shadowLuma.toFixed(1)}, transparent ${transparentLuma.toFixed(1)})`);
  await page.screenshot({ path: join(OUT, 'cutout-shadow.png'), timeout: 30_000 });

  const freeze = await page.evaluate(async () => {
    const ed = window.__scene3d;
    ed.setFaceCamera('png', { x: true, y: true, z: true, mode: 'active' });
    ed.setRenderMode('rendered');
    ed.setViewMode('orbit');
    ed.setTarget(0, 0, -38);
    ed.setView(0, 56, 1);
    await new Promise((resolve) => setTimeout(resolve, 700));
    const canvas = document.getElementById('view');
    const rect = canvas.getBoundingClientRect();
    const startX = rect.left + rect.width / 2;
    const startY = rect.top + rect.height / 2;
    const before = ed.measure();
    const bakesBefore = before.shadowLightmaps.bakes;
    canvas.dispatchEvent(new PointerEvent('pointerdown', {
      bubbles: true, button: 0, pointerId: 1, clientX: startX, clientY: startY,
    }));
    const intervals = [];
    let bakesDuring = bakesBefore;
    let last = performance.now();
    for (let index = 0; index < 14; index += 1) {
      canvas.dispatchEvent(new PointerEvent('pointermove', {
        bubbles: true, pointerId: 1,
        clientX: startX + index * 4,
        clientY: startY + Math.sin(index * 0.25) * 8,
      }));
      await new Promise((resolve) => requestAnimationFrame(resolve));
      const now = performance.now();
      intervals.push(now - last);
      last = now;
      const measured = ed.measure();
      bakesDuring = measured.shadowLightmaps.bakes;
    }
    const during = ed.measure();
    canvas.dispatchEvent(new PointerEvent('pointerup', {
      bubbles: true, button: 0, pointerId: 1, clientX: startX + 56, clientY: startY,
    }));
    await new Promise((resolve) => setTimeout(resolve, 600));
    const after = ed.measure();
    const sorted = [...intervals].sort((a, b) => a - b);
    return {
      bakesBefore,
      bakesDuring,
      bakesAfter: after.shadowLightmaps.bakes,
      retainedDuring: during.render?.retained,
      fallbackDuring: during.render?.fallback,
      retainedAfter: after.render?.retained,
      frameMsAfter: after.render?.frameMs,
      avg: intervals.reduce((sum, value) => sum + value, 0) / intervals.length,
      median: sorted[Math.floor(sorted.length / 2)],
      software: Boolean(before.renderer?.webgl?.software),
    };
  });
  const freezeBudget = freeze.software ? 44 : 24;
  check(freeze.bakesDuring === freeze.bakesBefore && freeze.retainedDuring === true
    && freeze.fallbackDuring === null && freeze.avg <= freezeBudget,
  `face-camera billboard orbit drag freezes shadow lightmaps and keeps frames responsive (${freeze.bakesBefore} bakes before/during, avg ${freeze.avg.toFixed(1)} ms, median ${freeze.median.toFixed(1)} ms${freeze.software ? ', SwiftShader' : ''})`);
  check(freeze.bakesAfter > freeze.bakesDuring && freeze.retainedAfter === true,
    `releasing the drag performs one settled shadow rebake (${freeze.bakesDuring} -> ${freeze.bakesAfter}, retained frame ${freeze.frameMsAfter?.toFixed(1)} ms)`);

  // 2. Face-camera billboard camera-view crop.
  await page.evaluate(async (url) => {
    const ed = window.__scene3d;
    await ed.loadSceneFromUrl(url);
    ed.setRendererMode('webgl2');
    ed.setRenderMode('editor');
    ed.setViewMode('camera');
    await new Promise((resolve) => setTimeout(resolve, 700));
  }, `${server.url}/${CLIP_DIR}/scene.json`);
  const clipState = await page.evaluate(() => {
    const ed = window.__scene3d;
    const measured = ed.measure();
    const object = measured.objects.find((entry) => entry.id === 'png');
    const rect = document.getElementById('view').getBoundingClientRect();
    const toPage = (projected) => projected && [
      rect.left + projected[0] * (rect.width / measured.render.width),
      rect.top + projected[1] * (rect.height / measured.render.height),
    ];
    const halfW = (object?.size?.[0] || 0) / 2;
    const halfH = (object?.size?.[1] || 0) / 2;
    const matrix = object?.displayMatrix || [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    const corners = [[-halfW, halfH], [halfW, halfH], [halfW, -halfH], [-halfW, -halfH]]
      .map(([x, y]) => {
        const world = [
          matrix[0] * x + matrix[4] * y + matrix[12],
          matrix[1] * x + matrix[5] * y + matrix[13],
          matrix[2] * x + matrix[6] * y + matrix[14],
        ];
        return toPage(ed.project(world[0], world[1], world[2]));
      });
    const area = corners.every(Boolean)
      ? Math.abs(corners.reduce((sum, point, index) => {
        const next = corners[(index + 1) % corners.length];
        return sum + point[0] * next[1] - next[0] * point[1];
      }, 0)) / 2
      : 0;
    return {
      glReason: measured.renderer.glReason,
      effective: measured.renderer.effective,
      retained: measured.render?.retained,
      fallback: measured.render?.fallback,
      frameMs: measured.render?.frameMs,
      draws: measured.render?.draws,
      software: Boolean(measured.renderer?.webgl?.software),
      viewMode: measured.view.mode,
      corners,
      area,
      rect: { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
    };
  });
  const clipShot = decodePNG(await page.screenshot({ encoding: 'binary' }));
  const [minX, maxX] = [
    Math.max(0, Math.floor(Math.min(...clipState.corners.map((point) => point[0]))) - 8),
    Math.min(clipShot.width - 1, Math.ceil(Math.max(...clipState.corners.map((point) => point[0]))) + 8),
  ];
  const [minY, maxY] = [
    Math.max(0, Math.floor(Math.min(...clipState.corners.map((point) => point[1]))) - 8),
    Math.min(clipShot.height - 1, Math.ceil(Math.max(...clipState.corners.map((point) => point[1]))) + 8),
  ];
  let redPixels = 0;
  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      const index = (y * clipShot.width + x) * 4;
      if (clipShot.data[index] > 170 && clipShot.data[index + 1] < 90 && clipShot.data[index + 2] < 90) {
        redPixels += 1;
      }
    }
  }
  const visibleRatio = clipState.area > 0 ? redPixels / clipState.area : 0;
  check(clipState.viewMode === 'camera' && clipState.glReason === null
    && clipState.retained === true && clipState.fallback === null
    && (clipState.frameMs || 0) < 25,
  `fisheye Camera view keeps textured raster quads on retained WebGL2 (${clipState.glReason}, ${clipState.draws} draws, ${clipState.frameMs?.toFixed(2)} ms)`);
  check(clipState.area > 40_000 && visibleRatio > 0.84,
    `retained WebGL2 Camera view draws the full rotated billboard (${redPixels} red / ${Math.round(clipState.area)} projected px, ratio ${visibleRatio.toFixed(3)})`);
  await page.screenshot({ path: join(OUT, 'billboard-camera.png'), timeout: 30_000 });
  const fisheyeExport = await page.evaluate(async () => {
    const result = await window.__scene3d.exportImage({
      source: 'camera', style: 'editor', width: 640, height: 480,
      format: 'png', background: 'black',
    });
    return { acceleration: result.acceleration, dataUrl: result.dataUrl };
  });
  const exportedImage = decodePNG(Buffer.from(fisheyeExport.dataUrl.split(',')[1], 'base64'));
  let exportedRed = 0;
  for (let index = 0; index < exportedImage.data.length; index += 4) {
    if (exportedImage.data[index] > 170 && exportedImage.data[index + 1] < 90
      && exportedImage.data[index + 2] < 90) exportedRed += 1;
  }
  check(fisheyeExport.acceleration === 'webgl2' && exportedRed > 10_000,
    `textured-quad fisheye Camera export uses retained WebGL2 (${fisheyeExport.acceleration}, ${exportedRed} red px)`);
  // Force the CPU legacy compositor to keep the old crop-rect regression
  // covered even though the live default path is now retained WebGL2.
  await page.evaluate(async () => {
    window.__scene3d.setRendererMode('cpu');
    await new Promise((resolve) => setTimeout(resolve, 800));
  });
  const cpuClip = await page.evaluate(() => {
    const measured = window.__scene3d.measure();
    return {
      effective: measured.renderer.effective,
      retained: measured.render?.retained,
      width: measured.render?.width,
      height: measured.render?.height,
    };
  });
  const cpuShot = decodePNG(await page.screenshot({ encoding: 'binary' }));
  let cpuRedPixels = 0;
  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      const index = (y * cpuShot.width + x) * 4;
      if (cpuShot.data[index] > 170 && cpuShot.data[index + 1] < 90 && cpuShot.data[index + 2] < 90) {
        cpuRedPixels += 1;
      }
    }
  }
  const cpuVisibleRatio = clipState.area > 0 ? cpuRedPixels / clipState.area : 0;
  check(cpuClip.effective === 'cpu' && cpuClip.retained !== true
    && cpuVisibleRatio > 0.84,
  `forced CPU Camera view still avoids the unrotated crop-rect clip (${cpuRedPixels} red / ${Math.round(clipState.area)} px, ratio ${cpuVisibleRatio.toFixed(3)})`);
  await page.screenshot({ path: join(OUT, 'billboard-camera-cpu.png'), timeout: 30_000 });
} catch (error) {
  errors.push(String(error?.stack || error));
} finally {
  await browser.close();
  await server.close();
}

// Keep a portable fixture archive for manual inspection; never commit out/.
writeFileSync(join(OUT, 'check-fixture.zip'), zipSync({
  'scene.json': strToU8(JSON.stringify(cutoutScene)),
  'assets/cutout.png': new Uint8Array(encodePNG((() => {
    const data = new Uint8Array(128 * 128 * 4);
    for (let y = 0; y < 64; y++) {
      for (let x = 0; x < 64; x++) data.set([255, 255, 255, 255], (y * 128 + x) * 4);
    }
    return data;
  })(), 128, 128)),
}));

if (errors.length) {
  console.log('errors:');
  for (const error of errors) console.log(' ', error.split('\n')[0]);
}
console.log(JSON.stringify({
  ok: failures.length === 0 && errors.length === 0,
  checks,
  failures,
  errors: errors.map((entry) => entry.split('\n')[0]),
}, null, 2));
process.exit(failures.length === 0 && errors.length === 0 ? 0 : 1);
