#!/usr/bin/env node
// Direct-light shadow checks for the CPU/legacy lighting oracle and exports.
//
// World lighting used to have no occlusion term, so point/spot/directional
// lights lit surfaces through blockers. `engine/src/shadows.js` adds two-sided
// ray/quad shadow visibility shared by `evaluateLightingFactor`; the legacy
// compositor and CPU exports build casters from flat artwork quads and cube /
// extrusion faces (the jail-cell artwork uses intersecting planes, which always
// take the CPU fallback in the scene editor).

import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { evaluateLightingFactor, prepareLighting } from '../engine/src/lighting.js';
import { buildShadowContext } from '../engine/src/shadows.js';
import { decodePNG } from '../engine/src/png-decode.js';
import { startWorkspaceServer, launchWebGLBrowser } from './gpu-harness.mjs';

const OUT = 'out/shadow-check';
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
const luma = (image, x, y) => {
  const index = (y * image.width + x) * 4;
  return (image.data[index] + image.data[index + 1] + image.data[index + 2]) / 3;
};
const patchLuma = (image, cx, cy, radius = 2) => {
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

// --- Shared shadow math (runs without a browser) ---------------------------
{
  const blocker = {
    id: 'blocker',
    corners: [
      [-60, 90, -60],
      [60, 90, -60],
      [60, 90, 60],
      [-60, 90, 60],
    ],
  };
  const shadows = buildShadowContext([blocker]);
  const baseWorld = {
    lighting: {
      enabled: true,
      exposure: 1,
      ambient: [0.1, 0.1, 0.1],
      envSH: null,
      lights: [{
        kind: 'point', type: 1, color: [2, 2, 2],
        position: [0, 220, 0], direction: [0, 0, 1],
        range: 1000, cosOuter: -1, cosInner: -1,
      }],
    },
  };
  const surface = {
    normal: [0, 1, 0], viewDir: [0, 1, 0], worldPos: [0, 0, 0], lighting: baseWorld.lighting,
  };
  const unshadowed = evaluateLightingFactor(surface);
  const shadowed = evaluateLightingFactor({ ...surface, shadows, receiverId: 'floor' });
  check(unshadowed[0] > 1 && Math.abs(shadowed[0] - 0.1) < 1e-6,
    `point light is blocked under the blocker while ambient survives (${unshadowed[0].toFixed(3)} -> ${shadowed[0].toFixed(3)})`);
  const outside = evaluateLightingFactor({ ...surface, worldPos: [150, 0, 0], shadows, receiverId: 'floor' });
  check(outside[0] > 0.4, `surface outside the shadow footprint stays lit (${outside[0].toFixed(3)})`);
  const self = evaluateLightingFactor({
    ...surface, shadows: buildShadowContext([{ id: 'floor', corners: blocker.corners }]), receiverId: 'floor',
  });
  check(self[0] > 1, `a receiver skips its own shadow quad and never self-shadows (${self[0].toFixed(3)})`);

  const directional = prepareLighting({
    lighting: {
      enabled: true, ambientIntensity: 0.1,
      lights: [{ kind: 'directional', direction: [0, 0.894427, 0.447214], intensity: 2 }],
    },
  }, null, {});
  const dirLit = evaluateLightingFactor({ ...surface, lighting: directional });
  const dirShadow = evaluateLightingFactor({
    ...surface, worldPos: [0, 0, -45], lighting: directional, shadows, receiverId: 'floor',
  });
  const dirClear = evaluateLightingFactor({
    ...surface, worldPos: [0, 0, 45], lighting: directional, shadows, receiverId: 'floor',
  });
  check(dirLit[0] > 1 && dirShadow[0] < 0.2 && dirClear[0] > 1,
    `directional shadow lands at the projected offset (lit ${dirLit[0].toFixed(3)}, shadow ${dirShadow[0].toFixed(3)}, clear ${dirClear[0].toFixed(3)})`);

  const spot = prepareLighting({
    lighting: {
      enabled: true, ambientIntensity: 0.1,
      lights: [{
        kind: 'spot', color: '#ffffff', intensity: 2, range: 1000,
        position: [0, 220, 0], direction: [0, -1, 0], coneAngle: 50, penumbra: 0.15,
      }],
    },
  }, null, {});
  const spotShadow = evaluateLightingFactor({ ...surface, lighting: spot, shadows, receiverId: 'floor' });
  const spotLit = evaluateLightingFactor({ ...surface, worldPos: [150, 0, 0], lighting: spot, shadows, receiverId: 'floor' });
  const spotConeMiss = evaluateLightingFactor({ ...surface, worldPos: [300, 0, 0], lighting: spot, shadows, receiverId: 'floor' });
  check(spotShadow[0] < 0.2 && spotLit[0] > 1 && spotConeMiss[0] < 0.2,
    `spot light obeys its cone and blocker shadow (shadow ${spotShadow[0].toFixed(3)}, lit ${spotLit[0].toFixed(3)}, cone miss ${spotConeMiss[0].toFixed(3)})`);

  const flipped = buildShadowContext([{
    id: 'blocker',
    corners: [blocker.corners[3], blocker.corners[2], blocker.corners[1], blocker.corners[0]],
  }]);
  const flippedShadow = evaluateLightingFactor({ ...surface, shadows: flipped, receiverId: 'floor' });
  check(flippedShadow[0] < 0.2, `planar shadow casters block light from either face (${flippedShadow[0].toFixed(3)})`);

  const softLighting = (shadowSoftness) => prepareLighting({
    lighting: {
      enabled: true, ambientIntensity: 0.1,
      lights: [{
        kind: 'point', color: '#ffffff', intensity: 2, range: 1000,
        position: [0, 220, 0], shadowSoftness,
      }],
    },
  }, null, {});
  const factorAt = (lighting, z) => evaluateLightingFactor({
    normal: [0, 1, 0], viewDir: [0, 1, 0], worldPos: [0, 0, z],
    lighting, shadows, receiverId: 'floor',
  })[0];
  const hardLighting = softLighting(0);
  const soft = softLighting(0.8);
  const hardInside = factorAt(hardLighting, -98);
  const hardOutside = factorAt(hardLighting, -106);
  const softInside = factorAt(soft, -98);
  const softOutside = factorAt(soft, -106);
  check(hardInside < 0.2 && hardOutside > 1.5,
    `hard shadow keeps a crisp edge (inside ${hardInside.toFixed(3)}, outside ${hardOutside.toFixed(3)})`);
  check(softInside > hardInside + 0.2 && softInside < hardOutside - 0.2
    && softOutside > hardInside + 0.2 && softOutside < hardOutside - 0.05
    && softOutside > softInside,
  `soft shadow blends the same edge into a gradient (inside ${softInside.toFixed(3)}, outside ${softOutside.toFixed(3)})`);
  const ultra = softLighting(1);
  check(factorAt(ultra, -40) < factorAt(ultra, -90)
    && factorAt(ultra, -90) < factorAt(ultra, -110)
    && factorAt(softLighting(0.8), -40) < factorAt(softLighting(0.8), -106),
  'soft penumbra ramps monotonically from umbra toward the lit side');
  const defaultsPrepared = prepareLighting({
    lighting: { enabled: true, lights: [{ kind: 'point', position: [0, 50, 0] }] },
  }, null, {});
  check(Math.abs((defaultsPrepared.lights[0]?.shadowSoftness ?? -1) - 0.35) < 1e-9,
    `prepared lights default to 35% shadow softness (${defaultsPrepared.lights[0]?.shadowSoftness})`);

  // A grazing vertical planar side (the jail-cell bed side) must not inflate
  // its penumbra by 1/cos(incidence) and smear a pointed shadow past its
  // corner: this floor point is outside both the side's z edge and ray cone.
  const sideOnly = buildShadowContext([{
    id: 'side',
    corners: [[-25, 0, -60], [-25, 0, 0], [-25, 16, 0], [-25, 16, -60]],
  }]);
  const sideLighting = prepareLighting({
    lighting: {
      enabled: true, ambientIntensity: 0.1,
      lights: [{
        kind: 'point', color: '#ffffff', intensity: 2, range: 1000,
        position: [0, 60, -30], shadowSoftness: 0.35,
      }],
    },
  }, null, {});
  const cornerPoint = { normal: [0, 1, 0], viewDir: [0, 1, 0], worldPos: [-29, 0, 8], lighting: sideLighting };
  const cornerLit = evaluateLightingFactor(cornerPoint)[0];
  const cornerSide = evaluateLightingFactor({ ...cornerPoint, shadows: sideOnly, receiverId: 'floor' })[0];
  check(Math.abs(cornerLit - cornerSide) < 0.02,
    `grazing side-plane penumbra stays rounded instead of spiking past its corner (${cornerLit.toFixed(3)} vs ${cornerSide.toFixed(3)})`);
  // The same grazing side plane must still carry a broad soft penumbra across
  // the floor instead of collapsing to a hard umbra stripe: the isotropic cone
  // radius removed the spike but left one shadow hard despite 35% softness.
  const sideGradient = [-34, -33.5, -33, -32.5, -32, -31.5].map((x) => (
    evaluateLightingFactor({
      normal: [0, 1, 0], viewDir: [0, 1, 0], worldPos: [x, 0, -30],
      lighting: sideLighting, shadows: sideOnly, receiverId: 'floor',
    })[0]
  ));
  const partialSamples = sideGradient.filter((value) => value > 0.2 && value < 1.5).length;
  check(partialSamples >= 4 && sideGradient.every((value, index) => index === 0 || value <= sideGradient[index - 1] + 1e-6),
    `grazing side-plane softness stays a broad gradient instead of a hard stripe (${sideGradient.map((v) => v.toFixed(2)).join(', ')})`);
}

// --- Rendered export and live viewport checks ------------------------------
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

  const setup = await page.evaluate(async () => {
    const ed = window.__scene3d;
    for (const object of ed.measure().objects) ed.remove(object.id);
    for (const light of ed.worldState().settings.lighting.lights) ed.removeWorldLight(light.id);
    ed.setRendererMode('webgl2');
    ed.setWorldLighting(true);
    ed.setRenderMode('rendered');
    ed.updateWorldLighting?.({ exposure: 1, ambientColor: '#ffffff', ambientIntensity: 0.12 });
    const point = ed.addWorldLight('point', {
      name: 'Probe point', position: [0, 220, 0], intensity: 2.4, range: 1000, color: '#ffffff',
    });
    const floor = ed.addPlane();
    ed.setTransform(floor.id, { position: [0, 0, 0], rotation: [90, 0, 0], scale: [6, 6, 1] });
    const blocker = ed.addPlane();
    ed.setTransform(blocker.id, { position: [0, 90, 0], rotation: [90, 0, 0], scale: [1.2, 1.2, 1] });
    // Nonparallel walls intersect the floor, forcing the CPU compositor/export.
    const wall = ed.addPlane();
    ed.setTransform(wall.id, { position: [0, 100, 180], rotation: [0, 0, 0], scale: [3, 2, 1] });
    const wall2 = ed.addPlane();
    ed.setTransform(wall2.id, { position: [180, 100, 0], rotation: [0, 90, 0], scale: [3, 2, 1] });
    ed.setViewMode('orbit');
    ed.setTarget(0, 35, 0);
    ed.setView(0, 36, 1.15);
    await new Promise((resolve) => setTimeout(resolve, 450));
    const measured = ed.measure();
    return {
      floorId: floor.id,
      blockerId: blocker.id,
      wallIds: [wall.id, wall2.id],
      worldLights: ed.worldState().settings.lighting.lights.length,
      pointLightId: point?.id || null,
      view: measured.view,
      fallback: measured.render?.fallback,
    };
  });
  check(setup.worldLights === 1 && setup.fallback === null,
    `synthetic intersecting scene stays on retained WebGL2 with shadow lightmaps (${setup.fallback})`);

  const shadowCacheBefore = await page.evaluate(() => {
    const ed = window.__scene3d;
    const before = ed.measure().shadowLightmaps;
    ed.setView(18, 42, 1.04);
    return before;
  });
  await wait(220);
  const shadowCacheAfter = await page.evaluate(() => {
    const ed = window.__scene3d;
    const after = ed.measure().shadowLightmaps;
    ed.setView(0, 36, 1.15);
    return after;
  });
  await wait(220);
  check(shadowCacheBefore.bakes > 0 && shadowCacheAfter.bakes === shadowCacheBefore.bakes,
    `camera orbit reuses baked shadow lightmaps (${shadowCacheBefore.bakes} -> ${shadowCacheAfter.bakes}, ${shadowCacheBefore.totalMs} ms one-time bake)`);

  const renderExport = async () => {
    const result = await page.evaluate(async () => {
      const shot = await window.__scene3d.exportImage({
        source: 'orbit', style: 'rendered', width: 480, height: 360,
        format: 'png', background: 'black',
      });
      return { acceleration: shot.acceleration, dataUrl: shot.dataUrl };
    });
    return {
      acceleration: result.acceleration,
      image: decodePNG(Buffer.from(result.dataUrl.split(',')[1], 'base64')),
      dataUrl: result.dataUrl,
    };
  };
  const SHADOW = [240, 190];
  const LIT = [200, 190];
  const BLOCKER_TOP = [240, 165];
  const pointExport = await renderExport();
  const pointShadow = patchLuma(pointExport.image, ...SHADOW);
  const pointLit = patchLuma(pointExport.image, ...LIT);
  check(pointExport.acceleration === 'webgl2',
    `synthetic intersecting scene exports through retained WebGL2 (${pointExport.acceleration})`);
  const pointBlocker = patchLuma(pointExport.image, ...BLOCKER_TOP);
  check(pointShadow < pointLit - 80 && pointShadow > 10 && pointBlocker > pointLit,
    `world point light casts a visible shadow with ambient fill (shadow ${pointShadow.toFixed(1)}, lit ${pointLit.toFixed(1)}, blocker ${pointBlocker.toFixed(1)})`);
  await import('node:fs').then(({ writeFileSync }) =>
    writeFileSync(join(OUT, 'point-shadow.png'), Buffer.from(pointExport.dataUrl.split(',')[1], 'base64')));

  // Hiding the blocker must restore the floor at the shadow sample; this also
  // exercises the scene shadow quad bookkeeping.
  const hidden = await page.evaluate(async (blockerId) => {
    window.__scene3d.setVisible(blockerId, false);
    await new Promise((resolve) => setTimeout(resolve, 300));
    const shot = await window.__scene3d.exportImage({
      source: 'orbit', style: 'rendered', width: 480, height: 360,
      format: 'png', background: 'black',
    });
    return shot.dataUrl;
  }, setup.blockerId);
  const hiddenImage = decodePNG(Buffer.from(hidden.split(',')[1], 'base64'));
  const hiddenShadow = patchLuma(hiddenImage, ...SHADOW);
  check(hiddenShadow > pointShadow + 80 && Math.abs(hiddenShadow - pointLit) < 25,
    `hiding the blocker removes the shadow (${pointShadow.toFixed(1)} -> ${hiddenShadow.toFixed(1)}, lit ${pointLit.toFixed(1)})`);
  await import('node:fs').then(({ writeFileSync }) =>
    writeFileSync(join(OUT, 'no-blocker.png'), Buffer.from(hidden.split(',')[1], 'base64')));
  await page.evaluate(async (blockerId) => {
    window.__scene3d.setVisible(blockerId, true);
    await new Promise((resolve) => setTimeout(resolve, 250));
  }, setup.blockerId);

  // Light objects (the jail-cell scene uses spot + point light objects) cast
  // the same shadow as the world-light path.
  const lightObjectExport = await page.evaluate(async () => {
    const ed = window.__scene3d;
    for (const light of ed.worldState().settings.lighting.lights) ed.removeWorldLight(light.id);
    ed.setWorldLighting(false);
    const spot = ed.addLight({
      type: 'spot', color: '#ffffff', intensity: 2.4, range: 1000,
      coneAngle: 45, penumbra: 0.25, position: [0, 220, 0], target: [0, 0, 0], enabled: true,
    });
    await new Promise((resolve) => setTimeout(resolve, 300));
    const spotShot = await ed.exportImage({
      source: 'orbit', style: 'rendered', width: 480, height: 360,
      format: 'png', background: 'black',
    });
    ed.updateLight(spot.id, { type: 'point' });
    await new Promise((resolve) => setTimeout(resolve, 300));
    const pointShot = await ed.exportImage({
      source: 'orbit', style: 'rendered', width: 480, height: 360,
      format: 'png', background: 'black',
    });
    return {
      lightingEnabled: ed.worldState().settings.lighting.enabled,
      lights: ed.lightObjects().map((light) => light.type),
      spot: { acceleration: spotShot.acceleration, dataUrl: spotShot.dataUrl },
      point: { acceleration: pointShot.acceleration, dataUrl: pointShot.dataUrl },
    };
  });
  const spotImage = decodePNG(Buffer.from(lightObjectExport.spot.dataUrl.split(',')[1], 'base64'));
  const pointObjImage = decodePNG(Buffer.from(lightObjectExport.point.dataUrl.split(',')[1], 'base64'));
  const spotShadow = patchLuma(spotImage, ...SHADOW);
  const spotLit = patchLuma(spotImage, ...LIT);
  const pointObjShadow = patchLuma(pointObjImage, ...SHADOW);
  const pointObjLit = patchLuma(pointObjImage, ...LIT);
  check(lightObjectExport.lightingEnabled && lightObjectExport.lights[0] === 'point',
    `light object point/spot types drive rendered lighting (${JSON.stringify(lightObjectExport.lights)})`);
  check(spotShadow < spotLit - 60 && pointObjShadow < pointObjLit - 60,
    `spot and point light objects cast visible shadows (spot ${spotShadow.toFixed(1)}/${spotLit.toFixed(1)}, point ${pointObjShadow.toFixed(1)}/${pointObjLit.toFixed(1)})`);
  await import('node:fs').then(({ writeFileSync }) => {
    writeFileSync(join(OUT, 'spot-light-object.png'), Buffer.from(lightObjectExport.spot.dataUrl.split(',')[1], 'base64'));
    writeFileSync(join(OUT, 'point-light-object.png'), Buffer.from(lightObjectExport.point.dataUrl.split(',')[1], 'base64'));
  });

  // Unlit rendered mode ignores lights and shadows entirely.
  const unlit = await page.evaluate(async () => {
    const ed = window.__scene3d;
    ed.setWorldLighting(false);
    await new Promise((resolve) => setTimeout(resolve, 300));
    const shot = await ed.exportImage({
      source: 'orbit', style: 'rendered', width: 480, height: 360,
      format: 'png', background: 'black',
    });
    ed.setWorldLighting(true);
    await new Promise((resolve) => setTimeout(resolve, 250));
    return shot.dataUrl;
  });
  const unlitImage = decodePNG(Buffer.from(unlit.split(',')[1], 'base64'));
  const unlitShadow = patchLuma(unlitImage, ...SHADOW);
  const unlitLit = patchLuma(unlitImage, ...LIT);
  check(Math.abs(unlitShadow - unlitLit) < 3,
    `disabling lighting removes the shadow and returns flat artwork (${unlitShadow.toFixed(1)} vs ${unlitLit.toFixed(1)})`);

  // Live viewport cache invalidation: moving the blocker must change the floor
  // shadow on screen even though the floor's own transform and camera are
  // unchanged (the shadow signature is part of the legacy raster cache key).
  await page.evaluate(async () => {
    const ed = window.__scene3d;
    ed.setViewMode('orbit');
    ed.setTarget(0, 35, 0);
    ed.setView(0, 36, 1.15);
    await new Promise((resolve) => setTimeout(resolve, 600));
  });
  const viewportSample = async (worldPoint) => {
    const projected = await page.evaluate(async ([x, y, z]) => {
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 450))));
      const ed = window.__scene3d;
      const measured = ed.measure();
      const point = ed.project(x, y, z);
      const rect = document.getElementById('view').getBoundingClientRect();
      if (!point) return null;
      return [
        Math.round(rect.left + point[0] * (rect.width / measured.render.width)),
        Math.round(rect.top + point[1] * (rect.height / measured.render.height)),
      ];
    }, worldPoint);
    if (!projected) return null;
    // Full-page captures are stable on SwiftShader; CDP clip captures can land
    // on the previous (pre-render) surface for the first screenshot after a
    // resize.
    const image = decodePNG(await page.screenshot({ encoding: 'binary' }));
    return patchLuma(image, projected[0], projected[1], 1);
  };
  const viewportShadowBefore = await viewportSample([0, 0, 0]);
  const viewportBlockerBefore = await viewportSample([0, 90, 0]);
  await page.evaluate(async (blockerId) => {
    window.__scene3d.setVisible(blockerId, false);
    await new Promise((resolve) => setTimeout(resolve, 200));
  }, setup.blockerId);
  const viewportShadowHidden = await viewportSample([0, 0, 0]);
  await page.evaluate(async (blockerId) => {
    window.__scene3d.setVisible(blockerId, true);
    await new Promise((resolve) => setTimeout(resolve, 200));
  }, setup.blockerId);
  const viewportShadowRestored = await viewportSample([0, 0, 0]);
  await page.screenshot({ path: join(OUT, 'viewport-shadow.png'), timeout: 30_000 });
  check(viewportShadowBefore != null && viewportBlockerBefore != null
    && viewportShadowBefore < viewportBlockerBefore - 60,
  `live viewport shows the floor shadow under the blocker (floor ${viewportShadowBefore?.toFixed(1)} vs blocker ${viewportBlockerBefore?.toFixed(1)})`);
  check(viewportShadowHidden != null && viewportShadowHidden > viewportShadowBefore + 60,
    `live viewport drops the shadow when the blocker is hidden (${viewportShadowBefore?.toFixed(1)} -> ${viewportShadowHidden?.toFixed(1)})`);
  check(viewportShadowRestored != null && viewportShadowRestored < viewportShadowHidden - 60,
    `live viewport restores the cached floor shadow when the blocker returns (${viewportShadowHidden?.toFixed(1)} -> ${viewportShadowRestored?.toFixed(1)})`);
  // Receivers on different tessellation grids (floor 32, walls 30/30) must all
  // keep drawing after the grids are cached. A leaked ELEMENT_ARRAY_BUFFER
  // binding used to replace an earlier grid VAO's index buffer, so walls failed
  // drawElements with INVALID_OPERATION and vanished in Rendered mode while
  // exports still rendered them.
  const viewportWall = await viewportSample([0, 100, 180]);
  const viewportSideWall = await viewportSample([180, 100, 0]);
  check(viewportWall != null && viewportSideWall != null
    && viewportWall > 110 && viewportSideWall > 110,
  `different receiver grid sizes stay drawn in the live viewport (wall ${viewportWall?.toFixed(1)}, side wall ${viewportSideWall?.toFixed(1)})`);

  // Shadow softness controls: the selected light's inspector slider/number and
  // the World panel card both edit the authored light and change the rendered
  // penumbra gradient around the hard shadow edge.
  const setInput = async (selector, value, eventName = 'change') => {
    await page.$eval(selector, (element, next, eventType) => {
      if (element.type === 'checkbox') element.checked = Boolean(next);
      else element.value = String(next);
      element.dispatchEvent(new Event(eventType, { bubbles: true }));
    }, value, eventName);
    await wait(180);
  };
  const inspectorDefault = await page.evaluate(() => ({
    value: document.getElementById('light-softness').value,
    slider: document.getElementById('light-softness-range').value,
    hidden: document.getElementById('light-softness-row').hidden,
    label: document.querySelector('#light-softness-row span')?.textContent || '',
  }));
  check(!inspectorDefault.hidden && inspectorDefault.value === '35' && inspectorDefault.slider === '35'
    && inspectorDefault.label === 'Softness',
  `light inspector exposes the default 35% Softness control (${JSON.stringify(inspectorDefault)})`);
  await setInput('#light-softness', '0');
  const hardInsideLuma = await viewportSample([0, 0, -98]);
  const hardOutsideLuma = await viewportSample([0, 0, -106]);
  await setInput('#light-softness-range', '100', 'input');
  const sliderMirror = await page.evaluate(() => ({
    number: document.getElementById('light-softness').value,
    authored: window.__scene3d.lightObjects().find((light) => light.type === 'point')?.shadowSoftness,
  }));
  check(sliderMirror.number === '100' && Math.abs((sliderMirror.authored ?? -1) - 1) < 1e-6,
    `dragging the Softness slider mirrors the number field and writes shadowSoftness 1 (${JSON.stringify(sliderMirror)})`);
  const softInsideLuma = await viewportSample([0, 0, -98]);
  const softOutsideLuma = await viewportSample([0, 0, -106]);
  check(hardInsideLuma != null && hardOutsideLuma != null
    && hardInsideLuma < hardOutsideLuma - 60,
  `softness 0 keeps a hard shadow edge (inside ${hardInsideLuma?.toFixed(1)}, outside ${hardOutsideLuma?.toFixed(1)})`);
  check(softInsideLuma != null && softOutsideLuma != null
    && softInsideLuma > hardInsideLuma + 20 && softInsideLuma < hardOutsideLuma - 10
    && softOutsideLuma > hardInsideLuma + 20 && softOutsideLuma < hardOutsideLuma - 5
    && softOutsideLuma > softInsideLuma,
  `softness 100 turns the edge into a gradient (inside ${softInsideLuma?.toFixed(1)}, outside ${softOutsideLuma?.toFixed(1)}, hard ${hardInsideLuma?.toFixed(1)}/${hardOutsideLuma?.toFixed(1)})`);
  await page.screenshot({ path: join(OUT, 'softness-inspector.png'), timeout: 30_000 });

  const worldCard = await page.evaluate(async () => {
    const ed = window.__scene3d;
    ed.addWorldLight('directional', { name: 'Softness probe', intensity: 0.5 });
    await new Promise((resolve) => setTimeout(resolve, 220));
    const card = document.querySelector('.world-light-card');
    const input = card?.querySelector('[data-world-field="shadowSoftness"]');
    const before = input?.value ?? null;
    if (input) {
      input.value = '85';
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }
    await new Promise((resolve) => setTimeout(resolve, 220));
    const stored = ed.worldState().settings.lighting.lights.find((light) => light.name === 'Softness probe');
    const frame = ed.lightingFrame().lights.find((light) => light.kind === 'directional');
    return { before, after: input?.value, stored: stored?.shadowSoftness, frame: frame?.shadowSoftness };
  });
  await page.evaluate(() => {
    document.getElementById('world-open')?.click();
    document.querySelector('.world-light-card')?.scrollIntoView({ block: 'center' });
  });
  await wait(200);
  await page.screenshot({ path: join(OUT, 'softness-controls.png'), timeout: 30_000 });
  check(worldCard.before === '35' && worldCard.after === '85'
    && Math.abs((worldCard.stored ?? -1) - 0.85) < 1e-6
    && Math.abs((worldCard.frame ?? -1) - 0.85) < 1e-6,
  `world light card exposes Shadow % and feeds prepared lighting (${JSON.stringify(worldCard)})`);
} catch (error) {
  errors.push(String(error?.stack || error));
} finally {
  await browser.close();
  await server.close();
}

const ok = failures.length === 0 && errors.length === 0;
console.log(JSON.stringify({ ok, checks, failures, errors, outputs: OUT }, null, 2));
process.exit(ok ? 0 : 1);
