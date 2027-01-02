#!/usr/bin/env node
// Light opacity/colour and shadow quality checks.
//
// Opacity multiplies a light's diffuse/specular contribution (including the
// shadow-only subtraction), so coloured shadow lights can tint and attenuate
// their shadow. World lighting has a Shadow quality level (low/medium/high/
// ultra -> 64/128/256/512 px retained lightmaps and 16/32/48/64 receiver
// grid caps) and every world light / light object can override it with
// shadowQuality (inherit by default); a receiver uses the strongest resolved
// level among active lights. Covers pure normalization/oracle/schema behavior
// plus browser UI, retained WebGL2 quality transitions and CPU/GPU pixels.

import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  prepareLighting,
  evaluateLightingFactor,
  normalizeWorldLight,
} from '../engine/src/lighting.js';
import {
  buildShadowContext,
  normalizeShadowQuality,
  normalizeShadowQualityOverride,
  resolveShadowQuality,
  shadowQualitySide,
  shadowLightingQuality,
  shadowReceiverGrid,
} from '../engine/src/shadows.js';
import {
  defaultLightObjectLight,
  normalizeLightObjectLight,
  lightObjectSpec,
  lightAimMatrix,
} from '../engine/src/light-objects.js';
import {
  defaultWorldLight,
  defaultWorldSection,
  migrateSceneDocument,
  objectToDocument,
} from '../engine/src/scene-schema.js';
import { decodePNG } from '../engine/src/png-decode.js';
import { startWorkspaceServer, launchWebGLBrowser } from './gpu-harness.mjs';

const OUT = 'out/light-shadow-quality-check';
mkdirSync(OUT, { recursive: true });
const failures = [];
const errors = [];
let checks = 0;
const check = (condition, message) => {
  checks += 1;
  if (condition) console.log(`  ok   ${message}`);
  else failures.push(message);
};
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const close = (a, b, epsilon = 1e-4) => Math.abs(Number(a) - Number(b)) <= epsilon;
const luma = ([r, g, b]) => (r + g + b) / 3;

// --- Pure engine checks ----------------------------------------------------
check(defaultWorldSection().lighting.shadowQuality === 'medium'
  && defaultWorldLight(0).opacity === 1
  && defaultWorldLight(0).shadowQuality === 'inherit'
  && defaultLightObjectLight('point').opacity === 1
  && defaultLightObjectLight('point').shadowQuality === 'inherit',
'light opacity defaults to 100% and shadow quality defaults to medium / per-light inherit');

check(normalizeShadowQuality('HIGH') === 'high' && normalizeShadowQuality('bogus') === 'medium'
  && normalizeShadowQualityOverride('ULTRA') === 'ultra'
  && normalizeShadowQualityOverride('bogus') === 'inherit'
  && resolveShadowQuality('inherit', 'high') === 'high'
  && resolveShadowQuality('low', 'high') === 'low'
  && ['low', 'medium', 'high', 'ultra'].map(shadowQualitySide).join(',') === '64,128,256,512'
  && shadowReceiverGrid('low', 600) === 16
  && shadowReceiverGrid('medium', 600) === 32
  && shadowReceiverGrid('high', 600) === 48
  && shadowReceiverGrid('ultra', 600) === 60
  && shadowLightingQuality([{ shadowQuality: 'low' }]) === 'low'
  && shadowLightingQuality([{ shadowQuality: 'low' }, { shadowQuality: 'high' }]) === 'high',
'quality levels normalize to 64/128/256/512 px lightmaps and stronger per-light overrides win');

const preparedHalf = prepareLighting({
  lighting: {
    enabled: true, shadowQuality: 'high',
    lights: [{
      id: 'key', kind: 'point', color: '#ffffff', intensity: 2,
      opacity: 0.5, shadowQuality: 'inherit', position: [0, 0, 100], range: 100,
    }],
  },
}, null);
const preparedZero = prepareLighting({
  lighting: {
    enabled: true,
    lights: [{
      id: 'key', kind: 'point', color: '#ffffff', intensity: 2,
      opacity: 0, position: [0, 0, 100], range: 100,
    }],
  },
}, null);
check(close(preparedHalf.lights[0].color[0], 1)
  && preparedHalf.lights[0].opacity === 0.5
  && preparedHalf.lights[0].shadowQuality === 'high'
  && preparedHalf.shadowQuality === 'high'
  && preparedZero.lights[0].color.every((value) => value === 0),
'prepareLighting premultiplies colour by opacity and resolves inherited shadow quality');

const surface = { normal: [0, 0, 1], viewDir: [0, 0, 1], worldPos: [0, 0, 0] };
const factorFor = (light) => evaluateLightingFactor({
  ...surface,
  lighting: prepareLighting({
    lighting: {
      enabled: true, ambientIntensity: 0.1, environmentIntensity: 0, lights: [light],
    },
  }, null),
})[0];
const normalOne = factorFor({ kind: 'directional', intensity: 2, direction: [0, 0, 1], opacity: 1 });
const normalHalf = factorFor({ kind: 'directional', intensity: 2, direction: [0, 0, 1], opacity: 0.5 });
const normalZero = factorFor({ kind: 'directional', intensity: 2, direction: [0, 0, 1], opacity: 0 });
check(close(normalZero, 0.1) && normalHalf > normalZero + 0.2 && normalOne > normalHalf + 0.2,
`normal light opacity scales illumination (${normalZero.toFixed(2)} / ${normalHalf.toFixed(2)} / ${normalOne.toFixed(2)})`);

const blocker = {
  id: 'blocker',
  corners: [[-60, 90, -60], [60, 90, -60], [60, 90, 60], [-60, 90, 60]],
};
const shadows = buildShadowContext([blocker]);
const shadowSurface = { ...surface, normal: [0, 1, 0], viewDir: [0, 1, 0] };
const shadowFactor = (extra = {}) => evaluateLightingFactor({
  ...shadowSurface,
  lighting: prepareLighting({
    lighting: {
      enabled: true, ambientColor: '#ffffff', ambientIntensity: 0.15,
      environmentIntensity: 0, lights: [{
        id: 'key', kind: 'point', color: '#ffffff', intensity: 0.2, range: 1000,
        position: [0, 220, 0], shadowSoftness: 0, shadowOnly: true, ...extra,
      }],
    },
  }, null),
  shadows,
  receiverId: 'floor',
});
const opaqueShadow = shadowFactor({ opacity: 1 })[0];
const halfShadow = shadowFactor({ opacity: 0.5 })[0];
const clearShadow = shadowFactor({ opacity: 0 })[0];
check(close(clearShadow, 0.15) && opaqueShadow < halfShadow && halfShadow < clearShadow - 0.01,
`shadow-only opacity scales the cast shadow (${opaqueShadow.toFixed(3)} / ${halfShadow.toFixed(3)} / ${clearShadow.toFixed(3)})`);
const redShadow = shadowFactor({ color: '#ff0000', intensity: 1, opacity: 1 });
const whiteShadow = shadowFactor({ color: '#ffffff', intensity: 1, opacity: 1 });
check(redShadow[0] < 0.02 && redShadow[1] > redShadow[0] + 0.1
  && whiteShadow[0] < 0.02 && whiteShadow[1] < 0.02,
`shadow-only colour tints the subtraction (red shadow ${redShadow.map((v) => v.toFixed(2)).join(', ')} vs white ${whiteShadow.map((v) => v.toFixed(2)).join(', ')})`);

const aim = lightAimMatrix([0, 220, 0], [0, 0, 0]);
const objectSpec = lightObjectSpec({
  id: 'lamp', kind: 'light', matrix: aim,
  light: { type: 'point', opacity: 0.35, shadowQuality: 'high' },
}, aim);
check(objectSpec.opacity === 0.35 && objectSpec.shadowQuality === 'high',
'light objects emit opacity and shadowQuality in their lighting spec');
const roundtrip = migrateSceneDocument(JSON.parse(JSON.stringify({
  format: 'setpiece.scene',
  version: 2,
  objects: [objectToDocument({
    id: 'lamp', name: 'Lamp', kind: 'light', matrix: aim, visible: true,
    light: normalizeLightObjectLight({ type: 'point', opacity: 0.35, shadowQuality: 'high' }),
  })],
  world: {
    lighting: {
      enabled: true, shadowQuality: 'ultra',
      lights: [normalizeWorldLight({ kind: 'point', opacity: 0.4, shadowQuality: 'low' })],
    },
  },
})));
check(roundtrip.objects[0].light.opacity === 0.35
  && roundtrip.objects[0].light.shadowQuality === 'high'
  && roundtrip.world.lighting.shadowQuality === 'ultra'
  && roundtrip.world.lighting.lights[0].opacity === 0.4
  && roundtrip.world.lighting.lights[0].shadowQuality === 'low',
'scene.json round-trips world quality, per-light quality and opacity');

// --- Browser checks --------------------------------------------------------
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

  const setup = await page.evaluate(async () => {
    const ed = window.__scene3d;
    for (const object of ed.measure().objects) ed.remove(object.id);
    for (const light of ed.worldState().settings.lighting.lights) ed.removeWorldLight(light.id);
    ed.setRendererMode('webgl2');
    ed.setRenderMode('rendered');
    ed.setWorldLighting(true);
    const floor = ed.addPlane();
    ed.setTransform(floor.id, { position: [0, 0, 0], rotation: [90, 0, 0], scale: [6, 6, 1] });
    const blocker = ed.addPlane();
    ed.setTransform(blocker.id, { position: [0, 90, 0], rotation: [90, 0, 0], scale: [1.2, 1.2, 1] });
    ed.setViewMode('orbit');
    ed.setTarget(0, 35, 0);
    ed.setView(0, 36, 1.15);
    const light = ed.addWorldLight('point', {
      name: 'Shadow key', position: [0, 220, 0], intensity: 2.4, range: 1000,
      color: '#ffffff', shadowSoftness: 0, shadowOnly: true, enabled: true,
    });
    await new Promise((resolve) => setTimeout(resolve, 650));
    return { lightId: light.id };
  });

  const waitShadowMaps = async (predicate, timeout = 5000) => {
    const started = Date.now();
    let maps = null;
    while (Date.now() - started < timeout) {
      maps = await page.evaluate(() => window.__scene3d.measure().shadowLightmaps);
      if (predicate(maps)) return { maps, ms: Date.now() - started };
      await wait(60);
    }
    return { maps, ms: Date.now() - started, timedOut: true };
  };
  const sample = async () => {
    const points = await page.evaluate(() => {
      const ed = window.__scene3d;
      const measured = ed.measure();
      const rect = document.getElementById('view').getBoundingClientRect();
      const project = (world) => {
        const point = ed.project(...world);
        return point && [
          Math.round(rect.left + point[0] * (rect.width / measured.render.width)),
          Math.round(rect.top + point[1] * (rect.height / measured.render.height)),
        ];
      };
      return {
        shadow: project([0, 0, 0]),
        lit: project([120, 0, 0]),
        maps: measured.shadowLightmaps,
        retained: measured.render?.retained,
        fallback: measured.render?.fallback,
      };
    });
    const image = decodePNG(await page.screenshot({ encoding: 'binary' }));
    const rgbAt = ([cx, cy], radius = 1) => {
      const total = [0, 0, 0];
      let count = 0;
      for (let y = cy - radius; y <= cy + radius; y++) {
        for (let x = cx - radius; x <= cx + radius; x++) {
          if (x < 0 || y < 0 || x >= image.width || y >= image.height) continue;
          const index = (y * image.width + x) * 4;
          total[0] += image.data[index];
          total[1] += image.data[index + 1];
          total[2] += image.data[index + 2];
          count += 1;
        }
      }
      return total.map((value) => Math.round(value / Math.max(1, count)));
    };
    return { ...points, shadowRgb: rgbAt(points.shadow), litRgb: rgbAt(points.lit), image };
  };

  const baselineSample = await sample();
  const baselineLuma = luma(baselineSample.litRgb);
  check(baselineSample.maps.side === 128 && baselineSample.maps.grid === 32
    && baselineSample.maps.quality === 'medium' && baselineSample.retained === true
    && baselineSample.fallback === null,
  `default medium quality keeps the historical 128 px lightmap and 32-grid receiver (${JSON.stringify(baselineSample.maps)})`);

  // World popover quality control: Low -> High -> Ultra -> Medium.
  const lowUi = await page.evaluate(async () => {
    document.getElementById('world-open').click();
    await new Promise((resolve) => setTimeout(resolve, 120));
    const select = document.getElementById('world-shadow-quality');
    select.value = 'low';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    return { world: window.__scene3d.worldState().settings.lighting.shadowQuality };
  });
  const lowMaps = await waitShadowMaps((maps) => maps.side === 64 && maps.quality === 'low');
  check(lowUi.world === 'low' && !lowMaps.timedOut && lowMaps.maps.grid <= 16,
  `world Shadow quality Low bakes 64 px lightmaps and ≤16 grid (${lowMaps.maps.side} px, grid ${lowMaps.maps.grid}, ${lowMaps.ms} ms)`);

  const highMaps = await page.evaluate(async () => {
    window.__scene3d.setWorldShadowQuality('high');
    return true;
  }).then(() => waitShadowMaps((maps) => maps.side === 256 && maps.quality === 'high'));
  check(!highMaps.timedOut && highMaps.maps.grid === 48,
  `world Shadow quality High bakes 256 px lightmaps and 48 grid (${highMaps.ms} ms)`);

  await page.evaluate(() => window.__scene3d.setWorldShadowQuality('ultra'));
  const ultraMaps = await waitShadowMaps((maps) => maps.side === 512 && maps.quality === 'ultra');
  const ultraSample = await sample();
  check(!ultraMaps.timedOut && ultraMaps.maps.grid >= 48 && ultraSample.retained === true
    && ultraSample.fallback === null,
  `world Shadow quality Ultra bakes 512 px lightmaps with dense receiver grid (${ultraMaps.ms} ms bake, grid ${ultraMaps.maps.grid}, retained WebGL2)`);

  // Per-light quality override from the world light card UI.
  const overrideUi = await page.evaluate(async (lightId) => {
    const select = document.querySelector('.world-light-card [data-world-field="shadowQuality"]');
    select.value = 'high';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    document.getElementById('world-open').click();
    await new Promise((resolve) => setTimeout(resolve, 120));
    return {
      found: Boolean(select),
      stored: window.__scene3d.worldState().settings.lighting.lights[0].shadowQuality,
      frame: window.__scene3d.lightingFrame().lights[0].shadowQuality,
    };
  }, setup.lightId);
  const overrideHighMaps = await waitShadowMaps((maps) => maps.side === 256 && maps.quality === 'high');
  check(overrideUi.found && overrideUi.stored === 'high' && overrideUi.frame === 'high'
    && !overrideHighMaps.timedOut,
  `world light card per-light Quality High overrides world Ultra (${overrideHighMaps.maps.side} px, grid ${overrideHighMaps.maps.grid})`);

  await page.evaluate((lightId) => {
    window.__scene3d.setWorldShadowQuality('low');
    window.__scene3d.updateWorldLight(lightId, { shadowQuality: 'inherit' });
  }, setup.lightId);
  const inheritLowMaps = await waitShadowMaps((maps) => maps.side === 64 && maps.quality === 'low');
  check(!inheritLowMaps.timedOut, 'per-light Inherit follows the world quality change');

  await page.evaluate((lightId) => {
    window.__scene3d.setWorldShadowQuality('ultra');
    window.__scene3d.updateWorldLight(lightId, { shadowQuality: 'low' });
  }, setup.lightId);
  const overrideLowMaps = await waitShadowMaps((maps) => maps.side === 64 && maps.quality === 'low');
  check(!overrideLowMaps.timedOut,
  'per-light Quality Low overrides world Ultra for a single shadow light');

  await page.evaluate((lightId) => {
    window.__scene3d.setWorldShadowQuality('medium');
    window.__scene3d.updateWorldLight(lightId, { shadowQuality: 'inherit' });
  }, setup.lightId);
  const mediumAgain = await waitShadowMaps((maps) => maps.side === 128 && maps.quality === 'medium');
  check(!mediumAgain.timedOut, 'restoring world Medium and Inherit returns to 128 px lightmaps');

  // Colour + opacity on shadow-only lights.
  const whiteShadow = await sample();
  check(luma(whiteShadow.shadowRgb) < 8 && Math.abs(luma(whiteShadow.litRgb) - baselineLuma) < 6,
  `white shadow-only light darkens shadow while leaving lit floor unchanged (${whiteShadow.shadowRgb} vs ${whiteShadow.litRgb})`);

  const redSample = await page.evaluate(async (lightId) => {
    window.__scene3d.updateWorldLight(lightId, { color: '#ff0000' });
    await new Promise((resolve) => setTimeout(resolve, 180));
    return true;
  }, setup.lightId).then(() => sample());
  check(redSample.shadowRgb[0] <= 8 && redSample.shadowRgb[1] > 25
    && redSample.shadowRgb[2] > 30
    && luma(redSample.litRgb) === baselineLuma,
  `red shadow-only light removes red from the shadow only (shadow RGB ${redSample.shadowRgb}, lit ${redSample.litRgb})`);

  await page.evaluate(async (lightId) => {
    window.__scene3d.updateWorldLight(lightId, { color: '#ffffff', intensity: 0.2, opacity: 1 });
    await new Promise((resolve) => setTimeout(resolve, 160));
  }, setup.lightId);
  const opacityOne = await sample();
  await page.evaluate(async (lightId) => {
    window.__scene3d.updateWorldLight(lightId, { opacity: 0.5 });
    await new Promise((resolve) => setTimeout(resolve, 160));
  }, setup.lightId);
  const opacityHalf = await sample();
  await page.evaluate(async (lightId) => {
    window.__scene3d.updateWorldLight(lightId, { opacity: 0 });
    await new Promise((resolve) => setTimeout(resolve, 160));
  }, setup.lightId);
  const opacityZero = await sample();
  check(Math.abs(luma(opacityZero.shadowRgb) - baselineLuma) < 6
    && luma(opacityOne.shadowRgb) < luma(opacityHalf.shadowRgb) - 8
    && luma(opacityHalf.shadowRgb) < luma(opacityZero.shadowRgb) - 8,
  `shadow-only opacity fades its shadow (${luma(opacityOne.shadowRgb).toFixed(0)} -> ${luma(opacityHalf.shadowRgb).toFixed(0)} -> ${luma(opacityZero.shadowRgb).toFixed(0)} = baseline ${baselineLuma.toFixed(0)})`);

  // World light card opacity field and normal light opacity dimming.
  const opacityUi = await page.evaluate(async (lightId) => {
    window.__scene3d.updateWorldLight(lightId, { intensity: 2.4, opacity: 1, shadowOnly: false });
    await new Promise((resolve) => setTimeout(resolve, 250));
    document.getElementById('world-open').click();
    await new Promise((resolve) => setTimeout(resolve, 120));
    const input = document.querySelector('.world-light-card [data-world-field="opacity"]');
    input.value = '50';
    input.dispatchEvent(new Event('change', { bubbles: true }));
    document.getElementById('world-open').click();
    await new Promise((resolve) => setTimeout(resolve, 200));
    return {
      stored: window.__scene3d.worldState().settings.lighting.lights[0].opacity,
      frame: window.__scene3d.lightingFrame().lights[0].opacity,
    };
  }, setup.lightId);
  const normalHalf = await sample();
  check(opacityUi.stored === 0.5 && opacityUi.frame === 0.5
    && Math.abs(luma(normalHalf.shadowRgb) - baselineLuma) < 6
    && luma(normalHalf.litRgb) > baselineLuma + 40
    && luma(normalHalf.litRgb) < 190,
  `world light card Opacity 50% scales both normal illumination and shadow path (${normalHalf.litRgb})`);

  // Light-object inspector opacity + quality controls and render.
  const lightObjectUi = await page.evaluate(async (worldLightId) => {
    const ed = window.__scene3d;
    ed.removeWorldLight(worldLightId);
    const added = ed.addLight({
      type: 'point', position: [0, 220, 0], target: [0, 0, 0],
      intensity: 2.4, range: 1000, color: '#ffffff', shadowSoftness: 0.8,
      shadowOnly: true, opacity: 1, shadowQuality: 'inherit', enabled: true,
    });
    ed.select(added.id);
    await new Promise((resolve) => setTimeout(resolve, 650));
    const opacityInput = document.getElementById('light-opacity');
    const qualitySelect = document.getElementById('light-shadow-quality');
    const before = { opacity: opacityInput?.value, quality: qualitySelect?.value };
    opacityInput.value = '50';
    opacityInput.dispatchEvent(new Event('change', { bubbles: true }));
    qualitySelect.value = 'high';
    qualitySelect.dispatchEvent(new Event('change', { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 180));
    return {
      id: added.id,
      before,
      after: {
        opacity: ed.lightObjects()[0].opacity,
        quality: ed.lightObjects()[0].shadowQuality,
      },
    };
  }, setup.lightId);
  const lightObjectHigh = await waitShadowMaps((maps) => maps.side === 256 && maps.quality === 'high');
  check(lightObjectUi.before.opacity === '100' && lightObjectUi.before.quality === 'inherit'
    && close(lightObjectUi.after.opacity, 0.5)
    && lightObjectUi.after.quality === 'high'
    && !lightObjectHigh.timedOut,
  `light inspector Opacity and Quality controls edit the light object (side ${lightObjectHigh.maps.side}, grid ${lightObjectHigh.maps.grid})`);

  // Low vs Ultra quality should actually change penumbra sampling, not just metadata.
  await page.evaluate(async (objectId) => {
    const ed = window.__scene3d;
    ed.updateLight(objectId, { opacity: 1, shadowQuality: 'low' });
    ed.setWorldShadowQuality('low');
  }, lightObjectUi.id);
  await waitShadowMaps((maps) => maps.side === 64 && maps.quality === 'low');
  const lowSoft = await sample();
  await page.evaluate((objectId) => {
    const ed = window.__scene3d;
    ed.updateLight(objectId, { shadowQuality: 'inherit' });
    ed.setWorldShadowQuality('ultra');
  }, lightObjectUi.id);
  await waitShadowMaps((maps) => maps.side === 512 && maps.quality === 'ultra');
  const ultraSoft = await sample();
  let changedPixels = 0;
  let totalDiff = 0;
  for (let index = 0; index < lowSoft.image.data.length; index += 4) {
    const diff = Math.abs(lowSoft.image.data[index] - ultraSoft.image.data[index])
      + Math.abs(lowSoft.image.data[index + 1] - ultraSoft.image.data[index + 1])
      + Math.abs(lowSoft.image.data[index + 2] - ultraSoft.image.data[index + 2]);
    if (diff > 3) changedPixels += 1;
    totalDiff += diff;
  }
  check(changedPixels > 40
    && lowSoft.retained === true && ultraSoft.retained === true,
  `Ultra vs Low quality changes rendered penumbra pixels (${changedPixels} pixels differ, total diff ${totalDiff})`);

  await page.evaluate((objectId) => {
    const ed = window.__scene3d;
    ed.updateLight(objectId, { shadowQuality: 'inherit' });
    ed.setWorldShadowQuality('medium');
  }, lightObjectUi.id);
  await waitShadowMaps((maps) => maps.side === 128 && maps.quality === 'medium');
  const finalSample = await sample();
  check(finalSample.retained === true && finalSample.fallback === null,
  'returning to Medium keeps the scene on retained WebGL2');

  await page.screenshot({ path: join(OUT, 'light-shadow-quality.png'), timeout: 30_000 });
} catch (error) {
  errors.push(String(error?.stack || error));
} finally {
  await browser.close();
  await server.close();
}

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
