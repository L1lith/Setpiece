#!/usr/bin/env node
// Scene-editor depth occlusion check.
//
// Proves that renderPriority 0 makes real geometry depth decide visibility:
// a player behind the voxel railing is occluded, a player in front covers it,
// and a camera below the floor sees only the floor. Runs both the CPU
// compositor and the retained WebGL2 path, and checks the X-ray outline
// setting. Also asserts the slice demo authors every object at priority 0.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { decodePNG } from '../engine/src/png-decode.js';
import { startWorkspaceServer, launchWebGLBrowser } from './gpu-harness.mjs';

const OUT = 'out/depth-check';
mkdirSync(OUT, { recursive: true });
const failures = [];
const errors = [];
const metrics = {};
const check = (condition, message) => { if (!condition) failures.push(message); };

const demo = JSON.parse(readFileSync('demos/slice/scene.json', 'utf8'));
const nonZero = demo.objects.filter((object) => (Number(object.renderPriority) || 0) !== 0);
check(nonZero.length === 0, `slice demo priorities are all 0 (${nonZero.map((o) => `${o.id}:${o.renderPriority}`).join(',')})`);

function countPixels(image, predicate) {
  let count = 0;
  for (let i = 0; i < image.data.length; i += 4) {
    if (predicate(image.data[i], image.data[i + 1], image.data[i + 2], image.data[i + 3])) count++;
  }
  return count;
}
const isActorOrange = (r, g, b, a) => a > 200 && r > 205 && g > 105 && g < 190 && b < 105;
const isRailingBrown = (r, g, b, a) => a > 200 && r > 105 && r < 195 && g > 50 && g < 120 && b < 85;
const isActorLegBlue = (r, g, b, a) => a > 200 && r > 35 && r < 82 && g > 68 && g < 118 && b > 112 && b < 176;

const server = await startWorkspaceServer();
const browser = await launchWebGLBrowser();
try {
  for (const mode of ['cpu', 'webgl2']) {
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 800 });
    page.on('dialog', (dialog) => dialog.accept());
    page.on('pageerror', (error) => errors.push(`${mode}: ${String(error?.stack || error)}`));
    page.on('console', (message) => { if (message.type() === 'error') errors.push(`${mode}: ${message.text()}`); });
    await page.evaluateOnNewDocument(() => {
      Object.defineProperty(navigator, 'webdriver', { get: () => false });
      window.__SETPIECE_HEADLESS__ = true;
    });
    await page.goto(`${server.url}/app/scene.html?demo=slice`, { waitUntil: 'load', timeout: 30_000 });
    await page.waitForFunction('window.__demoSceneReady === true || window.__demoSceneError', { timeout: 30_000 });
    const sceneError = await page.evaluate(() => window.__demoSceneError || null);
    check(!sceneError, `${mode}: scene loaded (${sceneError})`);
    await page.evaluate(async (mode) => {
      const ed = window.__scene3d;
      ed.setRendererMode(mode);
      await new Promise((resolve) => setTimeout(resolve, 350));
      ed.setRenderStyleMode('rendered');
      await new Promise((resolve) => setTimeout(resolve, 150));
    }, mode);
    const viewRect = await page.evaluate(() => {
      const rect = document.getElementById('view').getBoundingClientRect();
      return { x: Math.round(rect.x) + 8, y: Math.round(rect.y) + 8, width: Math.round(rect.width) - 16, height: Math.round(rect.height) - 16 };
    });
    async function capture(name, setup) {
      await page.evaluate(async (setup) => {
        const ed = window.__scene3d;
        if (setup.kind === 'behind') {
          ed.setTransform('actor', { position: [56, 22, -30] });
          ed.setViewMode('camera');
        } else if (setup.kind === 'front') {
          ed.setTransform('actor', { position: [56, 22, 30] });
          ed.setViewMode('camera');
        } else if (setup.kind === 'below') {
          ed.setTransform('actor', { position: [0, 22, 0] });
          ed.setViewMode('orbit');
          ed.setTarget(0, 10, 0);
          ed.setView(-16, -38, 0.65);
        }
        await new Promise((resolve) => setTimeout(resolve, 300));
      }, setup);
      const path = join(OUT, `${mode}-${name}.png`);
      await page.screenshot({ path, clip: viewRect, timeout: 20_000 });
      return decodePNG(readFileSync(path));
    }
    const front = await capture('front', { kind: 'front' });
    const behind = await capture('behind', { kind: 'behind' });
    const below = await capture('below', { kind: 'below' });
    const counts = {
      frontOrange: countPixels(front, isActorOrange),
      behindOrange: countPixels(behind, isActorOrange),
      frontBrown: countPixels(front, isRailingBrown),
      behindBrown: countPixels(behind, isRailingBrown),
      frontLegs: countPixels(front, isActorLegBlue),
      behindLegs: countPixels(behind, isActorLegBlue),
      belowOrange: countPixels(below, isActorOrange),
      belowBrown: countPixels(below, isRailingBrown),
      belowLegs: countPixels(below, isActorLegBlue),
    };
    metrics[mode] = counts;
    const state = await page.evaluate(() => {
      const m = window.__scene3d.measure();
      return { effective: m.renderer.effective, retained: Boolean(m.render?.retained), fallback: m.render?.fallback || null };
    });
    if (mode === 'webgl2') {
      check(state.effective === 'webgl2' && state.retained && !state.fallback,
        `${mode}: retained WebGL2 draws the depth scene (${JSON.stringify(state)})`);
    }
    check(counts.frontOrange > 1500, `${mode}: player in front is visible (orange ${counts.frontOrange})`);
    check(counts.frontLegs > 300, `${mode}: player legs are visible in front of the railing (blue ${counts.frontLegs})`);
    check(counts.behindLegs < counts.frontLegs * 0.35,
      `${mode}: railing occludes the player's legs when they stand behind (front ${counts.frontLegs}, behind ${counts.behindLegs})`);
    check(counts.behindBrown > counts.frontBrown * 2,
      `${mode}: railing covers more of the player when in front of them (front ${counts.frontBrown}, behind ${counts.behindBrown})`);
    check(counts.belowOrange < 80 && counts.belowBrown < 200 && counts.belowLegs < 150,
      `${mode}: floor hides player and railing from below (orange ${counts.belowOrange}, brown ${counts.belowBrown}, legs ${counts.belowLegs})`);
    if (mode === 'webgl2') {
      const xray = await page.evaluate(async () => {
        const ed = window.__scene3d;
        ed.setRenderStyleMode('editor');
        ed.setViewMode('orbit');
        ed.setTarget(0, 10, 0);
        ed.setView(-16, -38, 0.65);
        await new Promise((resolve) => setTimeout(resolve, 200));
        const toggle = document.getElementById('xray-outlines-toggle');
        const before = ed.measure().overlayDebug?.outlinesXray;
        toggle.checked = false;
        toggle.dispatchEvent(new Event('change', { bubbles: true }));
        await new Promise((resolve) => setTimeout(resolve, 200));
        const after = ed.measure().overlayDebug?.outlinesXray;
        return { before, after, hasToggle: Boolean(toggle) };
      });
      check(xray.hasToggle && xray.before === true && xray.after === false,
        `outline X-ray setting toggles (${JSON.stringify(xray)})`);
      metrics.xray = xray;
    }
    // Parts moving far outside the original SVG viewBox must stay whole:
    // raise the Jump head -40 user units, play the clip and inspect the head
    // pixels above the body. This also catches a stale depth buffer rejecting
    // newly exposed pixels when the object jumps and the camera follows.
    if (mode === 'webgl2') await page.evaluate(async (mode) => {
      const ed = window.__scene3d;
      const doc = await (await fetch('/demos/slice/scene.json')).json();
      const jump = doc.animations.find((clip) => clip.id === 'jump');
      const head = jump.tracks.find((track) => track.part === 'head' && track.property === 'position');
      for (const key of head.keys) if (key.value[1] < 0) key.value[1] = -40;
      const bytes = new Uint8Array(await (await fetch('/demos/slice/assets/hero.svg')).arrayBuffer());
      await ed.applySceneJSON(doc, [{ src: 'assets/hero.svg', bytes }]);
      ed.setRendererMode(mode);
      ed.setRenderStyleMode('rendered');
      await new Promise((resolve) => setTimeout(resolve, 300));
      await ed.play();
      await new Promise((resolve) => setTimeout(resolve, 250));
      ed.pausePlay();
      ed.setPlayInput([]);
      ed.playAdvance(1);
      ed.setPlayInput(['Space']);
      ed.playAdvance(1);
      ed.setPlayInput([]);
      ed.playAdvance(15);
      const py = ed.playState().player?.y ?? 22;
      ed.setViewMode('orbit');
      ed.setTarget(0, py + 30, 0);
      ed.setView(-16, 8, 0.55);
      await new Promise((resolve) => setTimeout(resolve, 350));
    }, mode);
    if (mode === 'webgl2') {
      const highPath = join(OUT, `${mode}-head-high.png`);
      await page.screenshot({ path: highPath, clip: viewRect, timeout: 20_000 });
      const highImage = decodePNG(readFileSync(highPath));
      const headSkin = countPixels(highImage, (r, g, b, a) => a > 200 && r > 235 && g > 185 && g < 228 && b > 110 && b < 170);
      metrics[mode].headSkin = headSkin;
      check(headSkin > 200, `${mode}: elevated head part is not clipped (${headSkin} skin pixels)`);
    }
    await page.close();
  }
} finally {
  await browser.close();
  await server.close();
}

writeFileSync(join(OUT, 'report.json'), JSON.stringify({ ok: failures.length === 0 && errors.length === 0, metrics, failures, errors }, null, 2));
if (errors.length) console.error(errors.join('\n'));
if (failures.length) {
  console.error(`depth-check failed:\n  - ${failures.join('\n  - ')}`);
  process.exit(1);
}
console.log(JSON.stringify({ ok: true, metrics }, null, 2));
