#!/usr/bin/env node
// Light object checks: pure light-object normalization, camera-style direction,
// color/brightness animation interpolation and schema round-trips, plus a
// browser pass that places lights, edits type/color/brightness/direction,
// verifies rendered lighting pixels, timeline keys, inspector key editing,
// animated export, persistence and viewport picking.

import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { migrateSceneDocument, objectToDocument } from '../engine/src/scene-schema.js';
import {
  LIGHT_OBJECT_TYPES,
  defaultLightObjectLight,
  normalizeLightObjectLight,
  resolveLightObjectSettings,
  lightObjectSpec,
  lightAimMatrix,
  sceneLightSpecs,
  lightObjectForward,
  hexColorChannels,
  rgbChannelsToHex,
  interpolateHexColor,
} from '../engine/src/light-objects.js';
import { sampleClip, sampleTrack } from '../engine/src/animation.js';
import { prepareLighting, hexToLinearRgb } from '../engine/src/lighting.js';
import { decodePNG } from '../engine/src/png-decode.js';
import { unzipSync } from '../app/vendor/fflate.js';
import { startWorkspaceServer, launchWebGLBrowser } from './gpu-harness.mjs';

const OUT = 'out/light-object-check';
rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });

const failures = [];
const errors = [];
let checks = 0;
const check = (condition, message) => {
  checks += 1;
  if (!condition) failures.push(message);
  else console.log(`  ok   ${message}`);
};
const near = (a, b, epsilon = 1e-4) => Math.abs(Number(a) - Number(b)) <= epsilon;
const nearVec = (a, b, epsilon = 1e-3) => Array.isArray(a) && Array.isArray(b)
  && a.length === b.length && a.every((value, index) => near(value, b[index], epsilon));
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// --- Pure engine checks ----------------------------------------------------
const defaults = normalizeLightObjectLight({});
check(LIGHT_OBJECT_TYPES.join('|') === 'point|spot|directional'
  && defaults.type === 'spot' && defaults.color === '#ffffff'
  && defaults.intensity === 2 && defaults.range === 600
  && defaults.coneAngle === 35 && defaults.penumbra === 0.45
  && defaults.shadowSoftness === 0.35 && defaults.enabled === true,
  `light defaults normalize to Spot / white / brightness 2 / range 600 / softness 0.35 (${JSON.stringify(defaults)})`);
const clamped = normalizeLightObjectLight({
  type: 'spot', color: '#f80', intensity: -3, range: 0, coneAngle: 120, penumbra: -2,
  shadowSoftness: 2, enabled: false,
});
check(clamped.color === '#ff8800' && clamped.intensity === 0 && clamped.range === 1
  && clamped.coneAngle === 89 && clamped.penumbra === 0 && clamped.shadowSoftness === 1
  && clamped.enabled === false,
  `light settings clamp range/cone/brightness/softness and expand shorthand hex (${JSON.stringify(clamped)})`);
check(normalizeLightObjectLight({ type: 'weird' }).type === 'spot'
  && normalizeLightObjectLight({ kind: 'point' }).type === 'point'
  && normalizeLightObjectLight({ brightness: 3.5 }).intensity === 3.5
  && normalizeLightObjectLight({ shadowSoftness: -4 }).shadowSoftness === 0
  && normalizeLightObjectLight({ shadowSoftness: 0.85 }).shadowSoftness === 0.85,
  'light type falls back to Spot and accepts kind/brightness/softness aliases');

const aimMatrix = lightAimMatrix([100, 40, 20], [0, 0, 0]);
const aimForward = lightObjectForward(aimMatrix);
const aimLength = Math.hypot(100, 40, 20);
const aimExpected = [-100 / aimLength, -40 / aimLength, -20 / aimLength];
check(nearVec(aimForward, aimExpected)
  && near(aimMatrix[12], 100) && near(aimMatrix[13], 40) && near(aimMatrix[14], 20),
  `lightAimMatrix places the light and aims local +Z like a camera (${JSON.stringify(aimForward)})`);
const lightRecord = {
  id: 'lamp', name: 'Lamp', kind: 'light', matrix: aimMatrix,
  light: {
    type: 'spot', color: '#ff8800', intensity: 3, range: 800,
    coneAngle: 40, penumbra: 0.3, shadowSoftness: 0.6,
  },
};
const spotSpec = lightObjectSpec(lightRecord, aimMatrix);
check(spotSpec.kind === 'spot' && nearVec(spotSpec.direction, aimForward)
  && nearVec(spotSpec.position, [100, 40, 20]) && spotSpec.range === 800
  && spotSpec.coneAngle === 40 && spotSpec.penumbra === 0.3 && spotSpec.intensity === 3
  && spotSpec.shadowSoftness === 0.6,
  `spot light spec uses forward direction and authored range/cone/brightness/softness (${JSON.stringify(spotSpec)})`);
const directionalSpec = lightObjectSpec({
  ...lightRecord, light: { ...lightRecord.light, type: 'directional' },
}, aimMatrix);
check(directionalSpec.kind === 'directional' && nearVec(directionalSpec.direction, aimForward.map((v) => -v)),
  `directional light spec flips forward into the surface-to-light direction (${JSON.stringify(directionalSpec.direction)})`);
const pointSpec = lightObjectSpec({
  ...lightRecord, light: { ...lightRecord.light, type: 'point' },
}, aimMatrix);
check(pointSpec.kind === 'point' && pointSpec.id === 'lamp', 'point light spec preserves position and id');
check(lightObjectSpec({ ...lightRecord, light: { ...lightRecord.light, enabled: false } }, aimMatrix) === null,
  'disabled light objects produce no lighting spec');
const animatedSpec = lightObjectSpec(lightRecord, aimMatrix, { color: '#00ff00', intensity: 5 });
check(animatedSpec.color === '#00ff00' && animatedSpec.intensity === 5
  && resolveLightObjectSettings(lightRecord, { color: 'bad', intensity: 0 }).color === '#ff8800'
  && resolveLightObjectSettings(lightRecord, { color: 'bad', intensity: 0 }).intensity === 0,
  'sampled color/intensity tracks override authored light settings and reject bad colors');
const sceneSpecs = sceneLightSpecs([
  { id: 'a', kind: 'light', matrix: aimMatrix, light: { type: 'point' } },
  { id: 'b', kind: 'cube', matrix: aimMatrix },
  { id: 'c', kind: 'light', matrix: aimMatrix, light: { type: 'spot' }, visible: false },
], { visible: (entry) => entry.visible !== false });
check(sceneSpecs.length === 1 && sceneSpecs[0].id === 'a' && sceneSpecs[0].kind === 'point',
  'sceneLightSpecs collects visible light objects and skips other kinds/hidden lights');

const clip = {
  id: 'lightclip', duration: 2, loop: false, tracks: [
    { target: 'lamp', part: null, property: 'color', keys: [
      { time: 0, value: '#ff0000', easing: 'linear' },
      { time: 2, value: '#0000ff', easing: 'linear' },
    ] },
    { target: 'lamp', part: null, property: 'intensity', keys: [
      { time: 0, value: 4, easing: 'linear' },
      { time: 2, value: 0, easing: 'linear' },
    ] },
  ],
};
const sampledMid = sampleClip(clip, 1).objects.get('lamp');
check(sampledMid.color === '#800080' && near(sampledMid.intensity, 2),
  `color and brightness tracks interpolate at mid-clip (${JSON.stringify(sampledMid)})`);
check(interpolateHexColor('#000000', '#ffffff', 0.5) === '#808080'
  && rgbChannelsToHex(hexColorChannels('#336699')) === '#336699'
  && sampleTrack({ keys: [{ time: 0, value: '#ff0000', easing: 'step' }, { time: 1, value: '#00ff00' }] }, 0.75) === '#ff0000',
  'hex color interpolation handles midpoints, channels and step easing');

const prepared = prepareLighting({ lighting: { enabled: true, lights: [] } }, null, {
  extraLights: [lightObjectSpec({
    ...lightRecord, light: {
      type: 'spot', color: '#ff0000', intensity: 2, range: 500,
      coneAngle: 45, penumbra: 0.5, shadowSoftness: 0.65,
    },
  }, aimMatrix)],
});
const preparedLight = prepared.lights[0];
check(prepared.enabled && prepared.lights.length === 1 && preparedLight.kind === 'spot'
  && preparedLight.type === 2 && nearVec(preparedLight.color, [2, 0, 0], 1e-4)
  && near(preparedLight.cosOuter, Math.cos(Math.PI / 4), 1e-5)
  && near(preparedLight.cosInner, Math.cos(Math.PI / 8), 1e-5)
  && near(preparedLight.shadowSoftness, 0.65)
  && nearVec(preparedLight.direction, aimForward),
  `prepareLighting consumes scene light specs (${JSON.stringify(preparedLight)})`);

const migrated = migrateSceneDocument({
  format: 'setpiece.scene', version: 2,
  objects: [{
    id: 'lamp', name: 'Lamp', kind: 'light', matrix: aimMatrix,
    light: {
      type: 'spot', color: '#ff8800', intensity: 3, range: 800,
      coneAngle: 40, penumbra: 0.3, shadowSoftness: 0.6,
    },
  }],
});
const roundtrip = migrateSceneDocument(JSON.parse(JSON.stringify({
  format: 'setpiece.scene', version: 2, objects: [objectToDocument({ ...migrated.objects[0], groupId: null })],
}))).objects[0];
check(migrated.objects[0].kind === 'light' && nearVec(migrated.objects[0].matrix, aimMatrix, 1e-6)
  && roundtrip.kind === 'light' && roundtrip.light.type === 'spot'
  && roundtrip.light.color === '#ff8800' && roundtrip.light.intensity === 3
  && roundtrip.light.range === 800 && roundtrip.light.coneAngle === 40
  && roundtrip.light.penumbra === 0.3 && roundtrip.light.shadowSoftness === 0.6,
  'light objects normalize, serialize and round-trip through scene.json');
const autoNameDoc = migrateSceneDocument({
  format: 'setpiece.scene', version: 2,
  objects: [{
    id: 'spot1', name: 'Spot Light', kind: 'light', lightAutoName: true, matrix: aimMatrix,
    light: { type: 'spot' },
  }],
});
const autoNameRoundtrip = migrateSceneDocument({
  format: 'setpiece.scene', version: 2,
  objects: [objectToDocument({ ...autoNameDoc.objects[0], groupId: null })],
}).objects[0];
const customNameDoc = migrateSceneDocument({
  format: 'setpiece.scene', version: 2,
  objects: [{
    id: 'spot2', name: 'Spot Light', kind: 'light', lightAutoName: false, matrix: aimMatrix,
    light: { type: 'spot' },
  }],
});
const customNameRoundtrip = migrateSceneDocument({
  format: 'setpiece.scene', version: 2,
  objects: [objectToDocument({ ...customNameDoc.objects[0], groupId: null })],
}).objects[0];
const legacyNameDoc = migrateSceneDocument({
  format: 'setpiece.scene', version: 2,
  objects: [{ id: 'spot3', name: 'Spot Light', kind: 'light', matrix: aimMatrix, light: { type: 'spot' } }],
});
check(autoNameDoc.objects[0].lightAutoName === true && autoNameRoundtrip.lightAutoName === true
  && customNameDoc.objects[0].lightAutoName === false && customNameRoundtrip.lightAutoName === false
  && legacyNameDoc.objects[0].lightAutoName === undefined,
`lightAutoName (auto vs custom) survives scene.json round-trips while legacy lights omit it (${JSON.stringify({
  auto: autoNameRoundtrip.lightAutoName, custom: customNameRoundtrip.lightAutoName, legacy: legacyNameDoc.objects[0].lightAutoName,
})})`);

// --- Browser checks --------------------------------------------------------
const server = await startWorkspaceServer();
const browser = await launchWebGLBrowser();
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1380, height: 860 });
  page.on('dialog', (dialog) => dialog.accept());
  page.on('pageerror', (error) => errors.push(String(error?.stack || error)));
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
  await page.evaluateOnNewDocument(() => {
    Object.defineProperty(navigator, 'webdriver', { get: () => false });
    window.__SETPIECE_HEADLESS__ = true;
  });
  await page.goto(`${server.url}/app/scene.html?demo=slice`, { waitUntil: 'load', timeout: 30_000 });
  await page.waitForFunction('window.__demoSceneReady === true || window.__demoSceneError', { timeout: 30_000 });
  await page.evaluate(async () => {
    const ed = window.__scene3d;
    ed.setRendererMode('webgl2');
    await new Promise((resolve) => setTimeout(resolve, 500));
    ed.setRenderMode('editor');
  });
  await wait(350);

  const sliceState = await page.evaluate(() => ({
    objects: window.__scene3d.measure().objects,
    lighting: window.__scene3d.worldState().settings.lighting.enabled,
  }));
  await page.click('#add-light');
  await wait(450);

  const added = await page.evaluate(() => {
    const ed = window.__scene3d;
    const light = ed.lightObjects()[0];
    const frame = ed.lightingFrame();
    const measure = ed.measure();
    return {
      light,
      frame,
      lightingActive: ed.worldState().lightingActive,
      worldLighting: ed.worldState().settings.lighting.enabled,
      selected: measure.selected,
      inspectorHidden: document.getElementById('inspector').hidden,
      lightRowsHidden: document.getElementById('light-properties').hidden,
      kindValue: document.getElementById('light-kind').value,
      colorValue: document.getElementById('light-color').value,
      intensityValue: document.getElementById('light-intensity').value,
      opacityHidden: document.getElementById('opacity-row').hidden,
      scaleHidden: document.getElementById('scale-row').hidden,
      priorityHidden: document.getElementById('priority-row').hidden,
      faceHidden: document.getElementById('face-camera-row').hidden,
      rows: [...document.querySelectorAll('#objects .object')]
        .map((row) => row.textContent.trim())
        .filter((text) => text.includes('Light')),
      lightDebug: measure.lightDebug || [],
      overlay: measure.overlayDebug || null,
    };
  });
  const lightId = added.light?.id;
  check(Boolean(lightId)
    && added.light.type === 'spot' && added.light.color === '#ffffff'
    && added.light.intensity === 2 && added.light.range === 600
    && added.light.coneAngle === 35 && added.light.enabled === true
    && added.light.position.every(Number.isFinite)
    && near(Math.hypot(...added.light.direction), 1, 1e-4),
  `+ Light places a selected Spot light object with default settings (${JSON.stringify(added.light)})`);
  check(nearVec(added.light.direction, [
    added.light.matrix[8], added.light.matrix[9], added.light.matrix[10],
  ], 1e-4)
    && added.light.rotation.some((value) => Math.abs(value) > 1e-3),
  `new light aims its local +Z at the scene like a camera (${JSON.stringify(added.light.direction)})`);
  check(added.worldLighting === true
    && added.frame.enabled === true && added.frame.lights.length === 1
    && added.frame.lights[0].kind === 'spot' && nearVec(added.frame.lights[0].color, [2, 2, 2]),
  `placing a light enables lighting and feeds the prepared lighting frame (${JSON.stringify(added.frame)})`);
  check(added.inspectorHidden === false && added.lightRowsHidden === false
    && added.kindValue === 'spot' && added.colorValue === '#ffffff'
    && added.intensityValue === '2' && added.opacityHidden && added.scaleHidden
    && added.priorityHidden && added.faceHidden,
  `light inspector shows type/color/brightness/range/cone and hides irrelevant object rows (${JSON.stringify({
    kind: added.kindValue, color: added.colorValue, intensity: added.intensityValue,
  })})`);
  check(added.rows.length === 1 && added.rows[0].includes('Spot Light') && added.rows[0].includes('LIGHT'),
    `light appears in the outliner with a LIGHT badge (${JSON.stringify(added.rows)})`);
  check(added.light.name === 'Spot Light',
    `new light gets the default Spot Light name (${added.light.name})`);
  const timelineProps = await page.evaluate(() => ({
    values: [...document.querySelectorAll('#timeline-property option')].map((option) => option.value),
    labels: [...document.querySelectorAll('#timeline-property option')].map((option) => option.textContent.trim()),
  }));
  check(timelineProps.values.join('|') === 'position|rotation|color|intensity'
    && timelineProps.labels.includes('Brightness'),
  `light object exposes Position/Rotation/Color/Brightness timeline properties (${JSON.stringify(timelineProps)})`);
  check(added.overlay?.lightObjects === true && added.lightDebug.length === 1
    && added.lightDebug[0].selected === true && added.lightDebug[0].type === 'spot'
    && Array.isArray(added.lightDebug[0].screen) && added.lightDebug[0].screen.every(Number.isFinite),
  `editor overlay draws the selected light gizmo/cone at a projected screen point (${JSON.stringify(added.lightDebug)})`);

  await page.screenshot({ path: join(OUT, 'light-editor.png'), timeout: 30_000 });

  // Clicking the light gizmo selects it (after selecting another object).
  const lightScreen = await page.evaluate((id) => {
    const ed = window.__scene3d;
    const rect = document.getElementById('view').getBoundingClientRect();
    const measure = ed.measure();
    const light = ed.lightObjects().find((entry) => entry.id === id);
    const projected = ed.project(...light.position);
    return {
      x: rect.left + projected[0] * rect.width / measure.render.width,
      y: rect.top + projected[1] * rect.height / measure.render.height,
    };
  }, lightId);
  const otherId = await page.evaluate(() => {
    const ed = window.__scene3d;
    const other = ed.measure().objects.find((object) => object.kind !== 'light');
    if (other) ed.select(other.id);
    return other?.id || null;
  });
  await wait(180);
  await page.mouse.click(lightScreen.x, lightScreen.y);
  await wait(260);
  const picked = await page.evaluate(() => window.__scene3d.measure().selected);
  check(Boolean(otherId) && picked?.kind === 'object' && picked.id === lightId,
    `clicking the light gizmo selects the light object (${JSON.stringify({ from: otherId, picked })})`);

  // Inspector edits: type, color, brightness, range, cone, enabled, rotation, position.
  const setInput = async (selector, value) => {
    await page.$eval(selector, (element, next) => {
      if (element.type === 'checkbox') element.checked = Boolean(next);
      else element.value = String(next);
      element.dispatchEvent(new Event('input', { bubbles: true }));
      element.dispatchEvent(new Event('change', { bubbles: true }));
    }, value);
    await wait(180);
  };
  const lightInfo = () => page.evaluate(() => window.__scene3d.lightObjects()[0]);
  const lightFrame = () => page.evaluate(() => window.__scene3d.lightingFrame());

  await setInput('#light-kind', 'point');
  const pointInfo = await lightInfo();
  const pointFrame = await lightFrame();
  const pointRows = await page.evaluate(() => ({
    range: document.getElementById('light-range-row').hidden,
    cone: document.getElementById('light-cone-row').hidden,
    softness: document.getElementById('light-softness-row').hidden,
    debug: window.__scene3d.measure().lightDebug?.[0] || null,
  }));
  check(pointInfo.type === 'point' && pointFrame.lights[0]?.kind === 'point'
    && pointRows.range === false && pointRows.cone === true && pointRows.softness === false
    && pointRows.debug?.type === 'point',
  `Point type hides the spot cone while keeping range and updates lighting (${JSON.stringify(pointInfo)})`);
  check(pointInfo.name === 'Point Light',
    `changing a Spot light to Point renames it Point Light (${pointInfo.name})`);

  await setInput('#light-kind', 'directional');
  const directionalInfo = await lightInfo();
  const directionalFrame = await lightFrame();
  const directionalHidden = await page.evaluate(() => ({
    range: document.getElementById('light-range-row').hidden,
    cone: document.getElementById('light-cone-row').hidden,
    softness: document.getElementById('light-softness-row').hidden,
  }));
  check(directionalInfo.type === 'directional'
    && directionalFrame.lights[0]?.kind === 'directional'
    && nearVec(directionalFrame.lights[0].direction, directionalInfo.direction.map((v) => -v), 1e-3)
    && directionalHidden.range && directionalHidden.cone && directionalHidden.softness === false,
  `Directional type aims along the light rotation and hides range/cone (${JSON.stringify(directionalFrame.lights[0])})`);
  check(directionalInfo.name === 'Sun Light',
    `changing to Directional renames the auto-named light Sun Light (${directionalInfo.name})`);

  await setInput('#light-kind', 'spot');
  await setInput('#light-color-hex', '#ff8000');
  await setInput('#light-intensity', '4');
  await setInput('#light-range', '800');
  await setInput('#light-cone', '50');
  await setInput('#light-penumbra', '0.25');
  await setInput('#light-softness-range', '20');
  const sliderSoftness = await page.evaluate(() => ({
    number: document.getElementById('light-softness').value,
    authored: window.__scene3d.lightObjects()[0].shadowSoftness,
  }));
  check(near(sliderSoftness.authored, 0.2) && sliderSoftness.number === '20',
    `softness slider mirrors the number input and updates the light (${JSON.stringify(sliderSoftness)})`);
  await setInput('#light-softness', '70');
  const tuned = await lightInfo();
  const tunedFrame = await lightFrame();
  const expectedTunedColor = hexToLinearRgb('#ff8000').map((channel) => channel * 4);
  const tunedLight = tunedFrame.lights[0];
  check(tuned.color === '#ff8000' && near(tuned.intensity, 4) && near(tuned.range, 800)
    && near(tuned.coneAngle, 50) && near(tuned.penumbra, 0.25)
    && near(tuned.shadowSoftness, 0.7),
  `inspector edits color, brightness, range, cone, penumbra and shadow softness (${JSON.stringify(tuned)})`);
  check(tuned.name === 'Spot Light',
    `changing back to Spot restores the Spot Light name (${tuned.name})`);
  check(nearVec(tunedLight.color, expectedTunedColor, 1e-3)
    && near(tunedLight.range, 800)
    && near(tunedLight.cosOuter, Math.cos((50 * Math.PI) / 180), 1e-5)
    && near(tunedLight.cosInner, Math.cos((37.5 * Math.PI) / 180), 1e-5)
    && near(tunedLight.shadowSoftness, 0.7),
  `prepared lighting reflects the tuned light color (linear), cone falloff and softness (${JSON.stringify(tunedLight)})`);

  await setInput('#light-enabled', false);
  const disabled = await lightInfo();
  const disabledFrame = await lightFrame();
  check(disabled.enabled === false && disabledFrame.lights.length === 0,
    `disabling a light removes it from the lighting frame (${JSON.stringify(disabledFrame)})`);
  await setInput('#light-enabled', true);

  const rotationBefore = (await lightInfo()).rotation.slice();
  await setInput('#rot-y', '90');
  const rotated = await lightInfo();
  const rotatedFrame = await lightFrame();
  check(near(rotated.rotation[1], 90) && !nearVec(rotated.direction, rotationBefore, 1e-3)
    && nearVec(rotatedFrame.lights[0].direction, rotated.direction, 1e-3),
  `editing Rotation turns the light direction like the camera (${JSON.stringify({ rotation: rotated.rotation, direction: rotated.direction })})`);
  await page.click('#undo');
  await wait(220);
  const undone = await lightInfo();
  check(nearVec(undone.rotation, rotationBefore, 1e-3),
    `undo restores the previous light direction (${JSON.stringify(undone.rotation)})`);

  await setInput('#pos-x', '-20');
  await setInput('#pos-y', '140');
  await setInput('#pos-z', '-100');
  const moved = await lightInfo();
  check(nearVec(moved.position, [-20, 140, -100], 1e-4),
    `inspector Position fields place the light (${JSON.stringify(moved.position)})`);

  // A custom name overrides automatic type naming in both directions.
  await page.evaluate((id) => window.__scene3d.renameObject(id, 'Key Lamp'), lightId);
  await wait(180);
  await setInput('#light-kind', 'point');
  const customPoint = await lightInfo();
  await setInput('#light-kind', 'spot');
  const customSpot = await lightInfo();
  check(customPoint.name === 'Key Lamp' && customPoint.type === 'point'
    && customSpot.name === 'Key Lamp' && customSpot.type === 'spot',
  `custom name overrides automatic type renaming (${JSON.stringify({
    point: customPoint.name, spot: customSpot.name,
  })})`);

  // API add/update/remove and target aiming.
  const second = await page.evaluate(() => {
    const ed = window.__scene3d;
    return ed.addLight({ type: 'point', color: '#00ff00', intensity: 3, position: [10, 150, 20] });
  });
  const twoLights = await page.evaluate(() => window.__scene3d.lightObjects().length);
  check(second.name === 'Point Light',
    `addLight({ type: 'point' }) defaults its name to Point Light (${second.name})`);
  const thirdPointName = await page.evaluate(() => {
    const ed = window.__scene3d;
    const third = ed.addLight({ type: 'point' });
    const name = third.name;
    ed.removeLight(third.id);
    return name;
  });
  check(thirdPointName === 'Point Light 2',
    `a second default-named point light is numbered Point Light 2 (${thirdPointName})`);
  const updatedSecond = await page.evaluate((id) => {
    const ed = window.__scene3d;
    const next = ed.updateLight(id, { color: '#0000ff', intensity: 5, position: [30, 160, 40], target: [0, 0, 0] });
    return { next, frame: ed.lightingFrame() };
  }, second.id);
  const aimDelta = [0 - 30, 0 - 160, 0 - 40];
  const aimLength = Math.hypot(...aimDelta);
  check(twoLights === 2 && second.type === 'point' && second.color === '#00ff00'
    && updatedSecond.next.color === '#0000ff' && near(updatedSecond.next.intensity, 5)
    && nearVec(updatedSecond.next.position, [30, 160, 40])
    && nearVec(updatedSecond.next.direction, aimDelta.map((value) => value / aimLength), 1e-3)
    && updatedSecond.frame.lights.some((light) => light.kind === 'point' && nearVec(light.color, [0, 0, 5], 1e-3)),
  `API addLight/updateLight positions and aims lights and updates the lighting frame (${JSON.stringify(updatedSecond.next)})`);
  const apiNames = await page.evaluate((id) => {
    const ed = window.__scene3d;
    const autoDirectional = ed.updateLight(id, { type: 'directional' });
    const autoPoint = ed.updateLight(id, { type: 'point' });
    const customRename = ed.updateLight(id, { name: 'Fill Lamp' });
    const customRetype = ed.updateLight(id, { type: 'spot' });
    return {
      autoDirectional: autoDirectional.name,
      autoPoint: autoPoint.name,
      customRename: customRename.name,
      customRetype: customRetype.name,
      type: customRetype.type,
    };
  }, second.id);
  check(apiNames.autoDirectional === 'Sun Light' && apiNames.autoPoint === 'Point Light'
    && apiNames.customRename === 'Fill Lamp' && apiNames.customRetype === 'Fill Lamp'
    && apiNames.type === 'spot',
  `updateLight renames auto-named lights by type and keeps API custom names (${JSON.stringify(apiNames)})`);
  const removedSecond = await page.evaluate((id) => {
    const ed = window.__scene3d;
    return { removed: ed.removeLight(id), left: ed.lightObjects().length };
  }, second.id);
  check(removedSecond.removed && removedSecond.left === 1,
    `removeLight deletes only the requested light (${JSON.stringify(removedSecond)})`);
  await page.evaluate((id) => window.__scene3d.select(id), lightId);
  await wait(220);

  // Rendered lighting pixels: red vs off vs blue.
  const renderSet = await page.evaluate(async (id) => {
    const ed = window.__scene3d;
    ed.setRenderMode('rendered');
    ed.updateLight(id, {
      type: 'spot', color: '#ff0000', intensity: 6, range: 1200, coneAngle: 50, penumbra: 0.45,
      position: [0, 180, -160], target: [0, 40, 0], enabled: true,
    });
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 450))));
    const red = await ed.exportImage({ source: 'orbit', style: 'rendered', width: 320, height: 240, format: 'png', background: 'black' });
    ed.updateLight(id, { enabled: false });
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 200))));
    const dark = await ed.exportImage({ source: 'orbit', style: 'rendered', width: 320, height: 240, format: 'png', background: 'black' });
    ed.updateLight(id, { enabled: true, color: '#0000ff' });
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 200))));
    const blue = await ed.exportImage({ source: 'orbit', style: 'rendered', width: 320, height: 240, format: 'png', background: 'black' });
    return { red: red.dataUrl, dark: dark.dataUrl, blue: blue.dataUrl, acceleration: red.acceleration };
  }, lightId);
  const redImage = decodePNG(Buffer.from(renderSet.red.split(',')[1], 'base64'));
  const darkImage = decodePNG(Buffer.from(renderSet.dark.split(',')[1], 'base64'));
  const blueImage = decodePNG(Buffer.from(renderSet.blue.split(',')[1], 'base64'));
  writeFileSync(join(OUT, 'light-rendered-red.png'), Buffer.from(renderSet.red.split(',')[1], 'base64'));
  writeFileSync(join(OUT, 'light-rendered-dark.png'), Buffer.from(renderSet.dark.split(',')[1], 'base64'));
  const changedPixels = (a, b) => {
    let changed = 0;
    let redDelta = 0;
    let blueDelta = 0;
    for (let index = 0; index < a.data.length; index += 4) {
      const delta = Math.max(
        Math.abs(a.data[index] - b.data[index]),
        Math.abs(a.data[index + 1] - b.data[index + 1]),
        Math.abs(a.data[index + 2] - b.data[index + 2]),
      );
      if (delta <= 6) continue;
      changed += 1;
      redDelta += a.data[index] - b.data[index];
      blueDelta += a.data[index + 2] - b.data[index + 2];
    }
    return { changed, redDelta: redDelta / Math.max(1, changed), blueDelta: blueDelta / Math.max(1, changed) };
  };
  const redVsDark = changedPixels(redImage, darkImage);
  const redVsBlue = changedPixels(redImage, blueImage);
  check(redVsDark.changed > 500 && redVsDark.redDelta > 5,
    `Rendered mode lights the scene red compared with light off (${JSON.stringify(redVsDark)})`);
  check(redVsBlue.changed > 500 && redVsBlue.redDelta > 3 && redVsBlue.blueDelta < -3,
    `Light color changes the rendered pixels from red to blue (${JSON.stringify(redVsBlue)})`);

  // Timeline animation: authored keys via UI, preview samples, inspector key edits, export.
  await page.evaluate(() => window.__scene3d.setRenderMode('editor'));
  await page.click('#workbench-timeline');
  await wait(320);
  await page.click('#timeline-new-clip');
  await wait(280);
  const clipId = await page.evaluate(() => window.__scene3d.timelineState().clipId);
  await setInput('#timeline-duration', 2);
  await setInput('#timeline-property', 'color');
  await setInput('#timeline-value-color', '#ff0000');
  await page.click('#timeline-add-key');
  await wait(220);
  await setInput('#timeline-property', 'intensity');
  await setInput('#timeline-value-x', '4');
  await page.click('#timeline-add-key');
  await wait(220);
  await setInput('#timeline-scrub', '1');
  await setInput('#timeline-property', 'color');
  await setInput('#timeline-value-color', '#0000ff');
  await page.click('#timeline-add-key');
  await wait(220);
  await setInput('#timeline-property', 'intensity');
  await setInput('#timeline-value-x', '0');
  await page.click('#timeline-add-key');
  await wait(220);
  await setInput('#timeline-scrub', '0');
  await setInput('#timeline-property', 'position');
  await page.click('#timeline-add-key');
  await wait(220);
  await setInput('#timeline-scrub', '1');
  await setInput('#timeline-property', 'position');
  await setInput('#timeline-value-x', '60');
  await page.click('#timeline-add-key');
  await wait(260);

  const tracks = await page.evaluate(async (id) => {
    const doc = (await window.__scene3d.serializeScene()).doc;
    const clip = (doc.animations || []).find((entry) => entry.id === id);
    return clip?.tracks?.filter((track) => track.target === 'object1' || track.target)
      .map((track) => ({ target: track.target, property: track.property, keys: track.keys }));
  }, clipId);
  const lightTracks = (tracks || []).filter((track) => track.target === added.light.id);
  const colorTrack = lightTracks.find((track) => track.property === 'color');
  const intensityTrack = lightTracks.find((track) => track.property === 'intensity');
  const positionTrack = lightTracks.find((track) => track.property === 'position');
  check(colorTrack?.keys.length === 2 && colorTrack.keys[0].value === '#ff0000' && colorTrack.keys[1].value === '#0000ff',
    `timeline UI adds color keys at 0s and 1s (${JSON.stringify(colorTrack)})`);
  check(intensityTrack?.keys.length === 2 && near(intensityTrack.keys[0].value, 4) && near(intensityTrack.keys[1].value, 0),
    `timeline UI adds brightness keys at 0s and 1s (${JSON.stringify(intensityTrack)})`);
  check(positionTrack?.keys.length === 2 && nearVec(positionTrack.keys[0].value, [0, 0, 0])
    && nearVec(positionTrack.keys[1].value, [60, 0, 0]),
  `timeline UI adds position offset keys at 0s and 1s (${JSON.stringify(positionTrack)})`);

  const sampled = await page.evaluate((id) => {
    const ed = window.__scene3d;
    const basePosition = ed.lightObjects()[0].position.slice();
    return [0, 0.5, 1].map((time) => {
      ed.previewAnimation(id, time);
      const light = ed.lightObjects()[0];
      const frame = ed.lightingFrame();
      return {
        time,
        color: light.color,
        intensity: light.intensity,
        position: light.position,
        frameColor: frame.lights[0]?.color || null,
        framePosition: frame.lights[0]?.position || null,
      };
    });
  }, clipId);
  const baseX = sampled[0].position[0];
  check(sampled[0].color === '#ff0000' && sampled[1].color === '#800080' && sampled[2].color === '#0000ff'
    && near(sampled[0].intensity, 4) && near(sampled[1].intensity, 2) && near(sampled[2].intensity, 0),
  `previewing the light clip interpolates color and brightness (${JSON.stringify(sampled.map(({ time, color, intensity }) => ({ time, color, intensity })))})`);
  check(near(sampled[0].position[0], baseX) && near(sampled[1].position[0], baseX + 30)
    && near(sampled[2].position[0], baseX + 60)
    && nearVec(sampled[0].framePosition, sampled[0].position, 1e-3)
    && nearVec(sampled[2].framePosition, sampled[2].position, 1e-3),
  `previewing the light clip moves the light position and feeds sampled position into lighting (${JSON.stringify(sampled.map(({ time, position }) => ({ time, position })))})`);
  check(nearVec(sampled[0].frameColor, [4, 0, 0], 1e-3)
    && nearVec(sampled[1].frameColor, [0.4313725, 0, 0.4313725], 1e-2)
    && nearVec(sampled[2].frameColor, [0, 0, 0], 1e-3),
  `lighting frame color follows the interpolated color/brightness tracks (${JSON.stringify(sampled.map(({ time, frameColor }) => ({ time, frameColor })))})`);

  await page.evaluate((id) => window.__scene3d.previewAnimation(id, 0.5), clipId);
  await wait(220);
  await setInput('#light-intensity', '8');
  await setInput('#light-color-hex', '#00ff00');
  await setInput('#pos-x', '45');
  await setInput('#rot-y', '15');
  await wait(220);
  const keyEdited = await page.evaluate(async (id) => {
    const ed = window.__scene3d;
    const doc = (await ed.serializeScene()).doc;
    const clip = (doc.animations || []).find((entry) => entry.id === id);
    const tracks = clip?.tracks || [];
    return {
      color: tracks.find((track) => track.property === 'color')?.keys || [],
      intensity: tracks.find((track) => track.property === 'intensity')?.keys || [],
      position: tracks.find((track) => track.property === 'position')?.keys || [],
      rotation: tracks.find((track) => track.property === 'rotation')?.keys || [],
      light: ed.lightObjects()[0],
    };
  }, clipId);
  const rgbEdited = keyEdited.light;
  check(keyEdited.intensity.some((key) => near(key.time, 0.5) && near(key.value, 8))
    && keyEdited.color.some((key) => near(key.time, 0.5) && key.value === '#00ff00')
    && keyEdited.position.some((key) => near(key.time, 0.5) && nearVec(key.value, [45, 0, 0]))
    && keyEdited.rotation.some((key) => near(key.time, 0.5)
      && near(key.value[0], 0, 0.02) && near(key.value[1], 15, 1e-3) && near(key.value[2], 0, 0.02))
    && near(rgbEdited.intensity, 8) && rgbEdited.color === '#00ff00'
    && near(rgbEdited.position[0], 45) && near(rgbEdited.rotation[1], 15),
  `inspector edits while previewing write color/brightness/position/direction keys at the playhead (${JSON.stringify({
    intensity: keyEdited.intensity, color: keyEdited.color,
    position: keyEdited.position, rotation: keyEdited.rotation,
  })})`);
  await page.evaluate((id) => window.__scene3d.previewAnimation(id, 0.5), clipId);
  await wait(180);
  await page.screenshot({ path: join(OUT, 'light-timeline.png'), timeout: 30_000 });

  // Animated clip export samples the light color/intensity per frame.
  const exported = await page.evaluate(async (id) => {
    const ed = window.__scene3d;
    ed.clearAnimationPreview();
    ed.setRenderMode('rendered');
    const result = await ed.exportImage({
      source: 'orbit', style: 'rendered', width: 180, height: 135, format: 'png-sequence',
      background: 'black', motion: `clip:${id}`, rangeStart: 0, rangeEnd: 1, fps: 2,
    });
    return { frames: result.frames, acceleration: result.acceleration, dataUrl: result.dataUrl };
  }, clipId);
  const zipEntries = unzipSync(new Uint8Array(Buffer.from(exported.dataUrl.split(',')[1], 'base64')));
  const frameNames = Object.keys(zipEntries).filter((name) => name.endsWith('.png')).sort();
  const exportA = frameNames[0] ? decodePNG(Buffer.from(zipEntries[frameNames[0]])) : null;
  const exportB = frameNames[1] ? decodePNG(Buffer.from(zipEntries[frameNames[1]])) : null;
  const exportDiff = exportA && exportB ? changedPixels(exportA, exportB) : { changed: 0 };
  check(exported.frames === 2 && frameNames.length === 2 && exportDiff.changed > 50,
    `animated png-sequence export renders the light clip and changes frames (${JSON.stringify({
      frames: exported.frames, acceleration: exported.acceleration, names: frameNames, diff: exportDiff.changed,
    })})`);

  // Persist and reload the light object and its clip.
  const persisted = await page.evaluate(async (id) => {
    const ed = window.__scene3d;
    ed.clearAnimationPreview();
    ed.setRenderMode('editor');
    const doc = (await ed.serializeScene()).doc;
    const saved = doc.objects.find((object) => object.id === id);
    const dataUrl = await ed.exportProjectDataUrl();
    const bytes = Uint8Array.from(atob(dataUrl.split(',')[1]), (char) => char.charCodeAt(0));
    await ed.importProjectBytes(bytes, 'light-roundtrip.setpiece.zip', { force: true });
    await new Promise((resolve) => setTimeout(resolve, 900));
    const clip = (doc.animations || []).find((entry) => entry.id === doc.animations?.[doc.animations.length - 1]?.id);
    const savedTracks = (clip?.tracks || []).filter((track) => track.target === id)
      .map((track) => ({ property: track.property, keys: track.keys.length }));
    const loadedBeforeRetype = ed.lightObjects()[0] || null;
    const loadedAfterRetype = loadedBeforeRetype
      ? ed.updateLight(loadedBeforeRetype.id, { type: 'point' })
      : null;
    return {
      saved: saved
        ? { kind: saved.kind, name: saved.name, lightAutoName: saved.lightAutoName, light: saved.light, matrix: saved.matrix }
        : null,
      savedTracks,
      animations: doc.animations?.length || 0,
      loaded: loadedBeforeRetype,
      loadedAfterRetype,
      errors: document.body.textContent.includes('failed to load'),
    };
  }, lightId);
  check(persisted.saved?.kind === 'light' && persisted.saved.light?.type === 'spot'
    && persisted.saved.name === 'Key Lamp' && persisted.saved.lightAutoName === false
    && persisted.saved.light.color === '#0000ff' && near(persisted.saved.light.intensity, 6)
    && persisted.savedTracks.length === 4
    && ['color', 'intensity', 'position'].every((property) => (
      persisted.savedTracks.find((track) => track.property === property)?.keys === 3
    ))
    && persisted.savedTracks.find((track) => track.property === 'rotation')?.keys === 1
    && persisted.loaded?.id === lightId && persisted.loaded?.color === '#0000ff'
    && persisted.loaded?.name === 'Key Lamp'
    && persisted.loadedAfterRetype?.name === 'Key Lamp'
    && persisted.loadedAfterRetype?.type === 'point'
    && near(persisted.loaded?.intensity, 6),
  `light objects, custom-name flag and color/brightness/position tracks survive a project bundle round-trip (${JSON.stringify({
    saved: persisted.saved, tracks: persisted.savedTracks, loaded: persisted.loaded,
    loadedAfterRetypeName: persisted.loadedAfterRetype?.name,
  })})`);

  check(errors.length === 0, `no page or console errors (${JSON.stringify(errors)})`);
} catch (error) {
  errors.push(String(error?.stack || error));
  check(false, `browser pass threw: ${error?.stack || error}`);
} finally {
  await browser.close();
  await server.close();
}

const report = { ok: failures.length === 0, checks, failures, errors };
console.log(JSON.stringify(report, null, 2));
if (failures.length || errors.length) process.exit(1);
