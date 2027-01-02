#!/usr/bin/env node
// Shadow-only light checks.
//
// A shadow-only light contributes no illumination with its current geometry,
// colour, intensity, cone, range and softness. Where its shadow falls it
// subtracts the would-be direct diffuse/specular contribution from existing
// lighting, so unblocked surfaces are unchanged while its shadow silhouette
// darkens the scene. Covers pure CPU/GLSL/schema behavior and a browser pass
// for world lights, light objects, inspector/world-card toggles and retained
// WebGL2 vs CPU parity.

import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  prepareLighting,
  evaluateLightingFactor,
  lightingUniforms,
  normalizeWorldLight,
  LIGHTING_FUNCTIONS_GLSL,
} from '../engine/src/lighting.js';
import { buildShadowContext } from '../engine/src/shadows.js';
import {
  defaultLightObjectLight,
  normalizeLightObjectLight,
  lightObjectSpec,
  lightAimMatrix,
} from '../engine/src/light-objects.js';
import { migrateSceneDocument, objectToDocument } from '../engine/src/scene-schema.js';
import { graphFromDocument } from '../app/graph/evaluate.js';
import { compileGraphShader } from '../app/graph/compile-glsl.js';
import { decodePNG } from '../engine/src/png-decode.js';
import { startWorkspaceServer, launchWebGLBrowser } from './gpu-harness.mjs';

const OUT = 'out/shadow-only-light-check';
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
const luma = (image, x, y) => {
  if (x < 0 || y < 0 || x >= image.width || y >= image.height) return 0;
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
const close = (a, b, epsilon = 1e-4) => Math.abs(Number(a) - Number(b)) <= epsilon;

// --- Pure CPU/shared lighting oracles -------------------------------------
const blocker = {
  id: 'blocker',
  corners: [[-60, 90, -60], [60, 90, -60], [60, 90, 60], [-60, 90, 60]],
};
const shadows = buildShadowContext([blocker]);
const surface = {
  normal: [0, 1, 0],
  viewDir: [0, 1, 0],
  worldPos: [0, 0, 0],
  roughness: 0.6,
  metallic: 0,
};
const ambientWorld = {
  lighting: {
    enabled: true, ambientColor: '#ffffff', ambientIntensity: 0.1,
    environmentIntensity: 0, exposure: 1, lights: [],
  },
};
const pointSpec = (extra = {}) => ({
  id: 'key', kind: 'point', color: '#ffffff', intensity: 2, range: 1000,
  position: [0, 220, 0], shadowSoftness: 0, ...extra,
});
const ambientPrepared = prepareLighting(ambientWorld, null);
const ambientFactor = evaluateLightingFactor({
  ...surface, lighting: ambientPrepared, shadows, receiverId: 'floor',
})[0];
const shadowOnlyPrepared = prepareLighting({
  lighting: { ...ambientWorld.lighting, lights: [pointSpec({ shadowOnly: true })] },
}, null);
const shadowOnlyNoShadows = evaluateLightingFactor({
  ...surface, lighting: shadowOnlyPrepared,
})[0];
const shadowOnlyInShadow = evaluateLightingFactor({
  ...surface, lighting: shadowOnlyPrepared, shadows, receiverId: 'floor',
})[0];
const shadowOnlyLit = evaluateLightingFactor({
  ...surface, worldPos: [150, 0, 0], lighting: shadowOnlyPrepared, shadows, receiverId: 'floor',
})[0];
check(close(shadowOnlyNoShadows, ambientFactor)
  && close(shadowOnlyLit, ambientFactor),
`shadow-only light adds no illumination when unblocked (${shadowOnlyNoShadows.toFixed(3)} / lit ${shadowOnlyLit.toFixed(3)} vs ambient ${ambientFactor.toFixed(3)})`);
check(shadowOnlyInShadow < ambientFactor - 0.05 && shadowOnlyInShadow >= 0,
`shadow-only light darkens only its blocked shadow area (${ambientFactor.toFixed(3)} -> ${shadowOnlyInShadow.toFixed(3)})`);

const normalPrepared = prepareLighting({
  lighting: { ...ambientWorld.lighting, lights: [pointSpec({ shadowOnly: false })] },
}, null);
const normalLit = evaluateLightingFactor({
  ...surface, worldPos: [150, 0, 0], lighting: normalPrepared, shadows, receiverId: 'floor',
})[0];
const normalShadow = evaluateLightingFactor({
  ...surface, lighting: normalPrepared, shadows, receiverId: 'floor',
})[0];
check(normalLit > ambientFactor + 0.5 && close(normalShadow, ambientFactor),
`normal mode still illuminates and leaves ambient in shadow (lit ${normalLit.toFixed(3)}, shadow ${normalShadow.toFixed(3)})`);

const spotOutside = prepareLighting({
  lighting: {
    ...ambientWorld.lighting,
    lights: [{
      id: 'sp', kind: 'spot', color: '#ffffff', intensity: 2, range: 1000,
      position: [0, 220, 0], direction: [1, 0, 0], coneAngle: 25, penumbra: 0,
      shadowSoftness: 0, shadowOnly: true,
    }],
  },
}, null);
const spotOutsideFactor = evaluateLightingFactor({
  ...surface, lighting: spotOutside, shadows, receiverId: 'floor',
})[0];
check(close(spotOutsideFactor, ambientFactor),
`shadow-only spot whose cone misses the surface casts no darkening (${spotOutsideFactor.toFixed(3)})`);

const softShadowOnly = prepareLighting({
  lighting: {
    ...ambientWorld.lighting,
    lights: [pointSpec({ shadowOnly: true, intensity: 0.16, shadowSoftness: 0.8 })],
  },
}, null);
const softSamples = [85, 95, 105, 115, 125].map((x) => evaluateLightingFactor({
  ...surface, worldPos: [x, 0, 0], lighting: softShadowOnly, shadows, receiverId: 'floor',
})[0]);
const partialCount = softSamples.filter((value) => value > ambientFactor * 0.15
  && value < ambientFactor * 0.85).length;
check(softSamples.every((value, index) => index === 0 || value >= softSamples[index - 1] - 1e-6)
  && Math.max(...softSamples) - Math.min(...softSamples) > 0.02,
`soft shadow-only penumbra forms a monotonic darkening gradient (${softSamples.map((v) => v.toFixed(3)).join(', ')}; ${partialCount} partial)`);

const normalizedWorld = normalizeWorldLight({ shadowOnly: true });
const normalizedOff = normalizeWorldLight({ shadowOnly: 'yes' });
const uniforms = lightingUniforms(shadowOnlyPrepared);
check(normalizedWorld.shadowOnly === true && normalizedOff.shadowOnly === false
  && shadowOnlyPrepared.lights[0].shadowOnly === true
  && Array.from(uniforms.shadowOnly).join('') === '10000000',
`normalize/prepare/uniforms carry the shadow-only flag (${Array.from(uniforms.shadowOnly).join('')})`);
check(LIGHTING_FUNCTIONS_GLSL.includes('u_light_shadow_only[i] > 0.5')
  && compileGraphShader(graphFromDocument({ version: 2, nodes: [
    { id: 'o', kind: 'output', label: 'Material output', position: { x: 0, y: 0 }, controls: {} },
  ], connections: [] }))?.includes('u_light_shadow_only'),
'GLSL lighting and graph shaders include the shadow-only light flag');

const aim = lightAimMatrix([0, 220, 0], [0, 0, 0]);
const objectDefaults = defaultLightObjectLight('point');
const objectNormalized = normalizeLightObjectLight({ shadowOnly: true });
const objectSpec = lightObjectSpec({
  id: 'lamp', kind: 'light', matrix: aim,
  light: { type: 'point', intensity: 2, shadowOnly: true, shadowSoftness: 0 },
}, aim);
check(objectDefaults.shadowOnly === false && objectNormalized.shadowOnly === true
  && objectSpec.shadowOnly === true,
'light objects normalize and emit shadowOnly in their lighting spec');
const rtObject = migrateSceneDocument(JSON.parse(JSON.stringify({
  format: 'setpiece.scene',
  version: 2,
  objects: [objectToDocument({
    id: 'lamp', name: 'Lamp', kind: 'light', matrix: aim, visible: true,
    light: { ...normalizeLightObjectLight({ type: 'point', shadowOnly: true }) },
  })],
})));
check(rtObject.objects[0].light.shadowOnly === true,
  'scene.json round-trip preserves light-object shadowOnly');

const worldRoundtrip = migrateSceneDocument({
  format: 'setpiece.scene', version: 2, objects: [],
  world: { lighting: { enabled: true, lights: [{ kind: 'point', shadowOnly: true }] } },
});
check(worldRoundtrip.world.lighting.lights[0].shadowOnly === true,
  'scene.json round-trip preserves world-light shadowOnly');

// --- Browser: rendered luma, UI toggles, retained/CPU parity --------------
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
    await new Promise((resolve) => setTimeout(resolve, 600));
    return { floorId: floor.id, blockerId: blocker.id };
  });
  const sample = async () => {
    const points = await page.evaluate(() => {
      const ed = window.__scene3d;
      const measured = ed.measure();
      const rect = document.getElementById('view').getBoundingClientRect();
      return {
        shadow: (() => {
          const p = ed.project(0, 0, 0);
          return p && [
            Math.round(rect.left + p[0] * (rect.width / measured.render.width)),
            Math.round(rect.top + p[1] * (rect.height / measured.render.height)),
          ];
        })(),
        lit: (() => {
          const p = ed.project(120, 0, 0);
          return p && [
            Math.round(rect.left + p[0] * (rect.width / measured.render.width)),
            Math.round(rect.top + p[1] * (rect.height / measured.render.height)),
          ];
        })(),
        retained: measured.render?.retained,
        fallback: measured.render?.fallback,
        effective: measured.renderer?.effective,
      };
    });
    const image = decodePNG(await page.screenshot({ encoding: 'binary' }));
    return {
      ...points,
      shadowLuma: patchLuma(image, ...points.shadow, 1),
      litLuma: patchLuma(image, ...points.lit, 1),
    };
  };
  const baseline = await sample();

  const worldState = await page.evaluate(async () => {
    const ed = window.__scene3d;
    const added = ed.addWorldLight('point', {
      name: 'Shadow key', position: [0, 220, 0], intensity: 2.4, range: 1000,
      color: '#ffffff', shadowSoftness: 0, shadowOnly: true, enabled: true,
    });
    await new Promise((resolve) => setTimeout(resolve, 650));
    return {
      id: added.id,
      stored: ed.worldState().settings.lighting.lights[0].shadowOnly,
      frame: ed.lightingFrame().lights[0].shadowOnly,
    };
  });
  const shadowOnlyGpu = await sample();
  check(worldState.stored === true && worldState.frame === true
    && shadowOnlyGpu.retained === true && shadowOnlyGpu.fallback === null
    && shadowOnlyGpu.shadowLuma < baseline.shadowLuma - 25
    && Math.abs(shadowOnlyGpu.litLuma - baseline.litLuma) < 12,
  `world shadow-only light: no lit illumination, visible shadow in retained WebGL2 (baseline ${baseline.shadowLuma.toFixed(1)}/${baseline.litLuma.toFixed(1)} -> shadow ${shadowOnlyGpu.shadowLuma.toFixed(1)}, unblocked ${shadowOnlyGpu.litLuma.toFixed(1)})`);

  const normalState = await page.evaluate(async (id) => {
    const ed = window.__scene3d;
    ed.updateWorldLight(id, { shadowOnly: false });
    await new Promise((resolve) => setTimeout(resolve, 550));
    return { stored: ed.worldState().settings.lighting.lights[0].shadowOnly };
  }, worldState.id);
  const normalGpu = await sample();
  check(normalState.stored === false && normalGpu.litLuma > baseline.litLuma + 60
    && normalGpu.shadowLuma < normalGpu.litLuma - 60,
  `world light normal mode still illuminates and shadows (unblocked ${normalGpu.litLuma.toFixed(1)}, shadowed ${normalGpu.shadowLuma.toFixed(1)})`);

  const uiState = await page.evaluate(async (id) => {
    const ed = window.__scene3d;
    ed.updateWorldLight(id, { shadowOnly: true });
    await new Promise((resolve) => setTimeout(resolve, 400));
    document.getElementById('world-open').click();
    await new Promise((resolve) => setTimeout(resolve, 120));
    const input = document.querySelector('.world-light-card [data-world-field="shadowOnly"]');
    const before = input?.checked;
    input.checked = false;
    input.dispatchEvent(new Event('change', { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 120));
    const afterUncheck = ed.worldState().settings.lighting.lights[0].shadowOnly;
    input.checked = true;
    input.dispatchEvent(new Event('change', { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 120));
    const afterCheck = ed.worldState().settings.lighting.lights[0].shadowOnly;
    document.getElementById('world-open').click();
    return { found: Boolean(input), before, afterUncheck, afterCheck };
  }, worldState.id);
  check(uiState.found && uiState.before === true && uiState.afterUncheck === false
    && uiState.afterCheck === true,
  `world light card Shadows only checkbox mirrors and edits the light (${JSON.stringify(uiState)})`);

  // CPU legacy parity with the same shadow-only world light.
  await page.evaluate(async () => {
    const ed = window.__scene3d;
    ed.setRendererMode('cpu');
    await new Promise((resolve) => setTimeout(resolve, 800));
  });
  const shadowOnlyCpu = await sample();
  check(shadowOnlyCpu.effective === 'cpu'
    && shadowOnlyCpu.shadowLuma < baseline.shadowLuma - 25
    && Math.abs(shadowOnlyCpu.litLuma - baseline.litLuma) < 12
    && Math.abs(shadowOnlyCpu.shadowLuma - shadowOnlyGpu.shadowLuma) < 10
    && Math.abs(shadowOnlyCpu.litLuma - shadowOnlyGpu.litLuma) < 10,
  `CPU shadow-only output matches retained WebGL2 (GPU ${shadowOnlyGpu.shadowLuma.toFixed(1)}/${shadowOnlyGpu.litLuma.toFixed(1)} vs CPU ${shadowOnlyCpu.shadowLuma.toFixed(1)}/${shadowOnlyCpu.litLuma.toFixed(1)})`);

  // Light objects: API, inspector checkbox, and render parity.
  const lightObject = await page.evaluate(async (worldLightId) => {
    const ed = window.__scene3d;
    ed.setRendererMode('webgl2');
    ed.removeWorldLight(worldLightId);
    const added = ed.addLight({
      type: 'point', position: [0, 220, 0], target: [0, 0, 0],
      intensity: 2.4, range: 1000, color: '#ffffff', shadowSoftness: 0,
      shadowOnly: true, enabled: true,
    });
    ed.select(added.id);
    await new Promise((resolve) => setTimeout(resolve, 650));
    const row = document.getElementById('light-shadow-only-row');
    const input = document.getElementById('light-shadow-only');
    const before = input?.checked;
    input.checked = false;
    input.dispatchEvent(new Event('change', { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 120));
    const afterUncheck = ed.lightObjects()[0].shadowOnly;
    input.checked = true;
    input.dispatchEvent(new Event('change', { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 650));
    return {
      id: added.id,
      rowVisible: row && !row.hidden,
      before,
      afterUncheck,
      afterCheck: ed.lightObjects()[0].shadowOnly,
      apiFlag: added.shadowOnly,
    };
  }, worldState.id);
  const lightObjectGpu = await sample();
  check(lightObject.apiFlag === true && lightObject.rowVisible && lightObject.before === true
    && lightObject.afterUncheck === false && lightObject.afterCheck === true,
  `light inspector Shadows only checkbox mirrors and edits the light object (${JSON.stringify(lightObject)})`);
  check(lightObjectGpu.retained === true
    && lightObjectGpu.shadowLuma < baseline.shadowLuma - 25
    && Math.abs(lightObjectGpu.litLuma - baseline.litLuma) < 12,
  `light-object shadow-only mode renders its shadow without illuminating (shadow ${lightObjectGpu.shadowLuma.toFixed(1)}, unblocked ${lightObjectGpu.litLuma.toFixed(1)})`);
  await page.screenshot({ path: join(OUT, 'shadow-only-light.png'), timeout: 30_000 });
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
