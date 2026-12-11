#!/usr/bin/env node
// Prove that two intersecting scene objects clip per pixel, not per object.
//
// The scene is two opaque 100x100 planes crossing along the world X axis: a
// red vertical plane (z = 0) and a blue horizontal plane (y = 0). Whole-object
// painter order can only put one of them on top across the whole overlap, so
// one side of the projected intersection line would be the wrong colour.
// Per-pixel depth must flip the top colour across that line.
//
// This uses the same bounded headless harness as tools/camera-check.mjs: the
// scene is rendered on demand, every CDP call has a deadline, and the browser
// is killed if the total budget is exceeded.
//
//   node tools/clip-check.mjs
//   timeout --kill-after=10 120 node tools/clip-check.mjs

import puppeteer from 'puppeteer';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';

import { decodePNG } from '../engine/src/png-decode.js';

const OUT = 'out/clip-check';
const lensArg = process.argv.find((arg) => arg.startsWith('--lens='));
const lens = lensArg ? lensArg.slice('--lens='.length) : 'perspective';
const root = process.cwd();
const overallMs = 90_000;
const stepMs = 15_000;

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
    await Promise.race([
      browser.close(),
      new Promise((resolve) => setTimeout(resolve, 4_000)),
    ]);
  } catch {
    // A close that fails is exactly why the kill below exists.
  }
  killBrowser();
  browser = undefined;
}

async function step(name, fn) {
  const started = Date.now();
  process.stderr.write(`[clip-check] ${name} ... `);
  try {
    const result = await fn();
    process.stderr.write(`ok (${Date.now() - started} ms)\n`);
    return result;
  } catch (error) {
    process.stderr.write(`FAIL (${Date.now() - started} ms): ${error?.message || error}\n`);
    throw error;
  }
}

function channel(data, width, x, y, offset) {
  const px = Math.round(x);
  const py = Math.round(y);
  if (px < 0 || py < 0 || px >= width) return null;
  const i = (py * width + px) * 4;
  if (i < 0 || i + 3 >= data.length) return null;
  return [data[i], data[i + 1], data[i + 2], data[i + 3]];
}

async function main() {
  hardTimer = setTimeout(() => {
    process.stderr.write(`[clip-check] HARD TIMEOUT after ${overallMs} ms\n`);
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
    await page.setViewport({ width: 1440, height: 900 });
    await page.goto('http://viewer.local/app/scene.html', { waitUntil: 'load', timeout: stepMs });
    const ready = await page
      .waitForFunction('window.__waterDemoReady === true || window.__waterDemoError', { timeout: stepMs })
      .then(() => true)
      .catch(() => false);
    if (!ready) throw new Error('the scene did not report ready or error');
  });

  const ids = await step('build two crossing planes', () => page.evaluate(async (lensName) => {
    const api = window.__scene3d;
    for (const object of api.measure().objects) api.remove(object.id);
    const red = await api.addDocument('3d/clip-red.svg', { history: false });
    const blue = await api.addDocument('3d/clip-blue.svg', { history: false });
    api.setTransform(red.id, { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] });
    api.setTransform(blue.id, { position: [0, 0, 0], rotation: [90, 0, 0], scale: [1, 1, 1] });
    api.setRenderMode('editor');
    api.home();
    api.setView(-24, 18, 1);
    api.setLens(lensName);
    if (lensName === 'fisheye') api.setWarp(1);
    return { red: red.id, blue: blue.id };
  }, lens));

  // One on-demand frame at full quality.
  await new Promise((resolve) => setTimeout(resolve, 500));

  const measure = await step('measure frame', () => page.evaluate(() => window.__scene3d.measure()));
  if (!measure.render) throw new Error('no rendered frame');
  const { width, height } = measure.render;

  // Points on the red plane and on the blue plane both lie on the world X
  // axis, which is their intersection. Projecting two of them gives the
  // intersection line in the final image's pixel space.
  const line = await step('project intersection', () => page.evaluate(() => ({
    a: window.__scene3d.project(-35, 0, 0),
    b: window.__scene3d.project(35, 0, 0),
    mid: window.__scene3d.project(0, 0, 0),
  })));
  if (!line.a || !line.b || !line.mid) throw new Error('intersection line did not project');

  const exportPng = async (name) => {
    const dataUrl = await page.evaluate(async ({ width: w, height: h }) => {
      const result = await window.__scene3d.exportImage({
        source: 'orbit',
        style: 'editor',
        width: w,
        height: h,
        background: 'white',
      });
      return result.dataUrl;
    }, { width, height });
    const comma = dataUrl.indexOf(',');
    const png = Buffer.from(dataUrl.slice(comma + 1), 'base64');
    await writeFile(join(OUT, name), png);
    return png;
  };

  const exportData = await step('export crossing planes', () => exportPng('crossing.png'));

  const dx = line.b[0] - line.a[0];
  const dy = line.b[1] - line.a[1];
  const length = Math.hypot(dx, dy);
  if (!(length > 1)) throw new Error('intersection line is degenerate');
  // Perpendicular to the projected intersection, in pixels.
  const nx = -dy / length;
  const ny = dx / length;

  const offsets = [-12, -8, -5, 5, 8, 12];
  const sampleImage = (image) => offsets.map((offset) => {
    const x = line.mid[0] + nx * offset;
    const y = line.mid[1] + ny * offset;
    return {
      offset,
      x: Math.round(x),
      y: Math.round(y),
      rgb: channel(image.data, image.width, x, y),
    };
  });
  const isRed = (rgb) => rgb && rgb[0] > 120 && rgb[0] > rgb[2] + 50;
  const isBlue = (rgb) => rgb && rgb[2] > 120 && rgb[2] > rgb[0] + 50;

  const samples = sampleImage(decodePNG(exportData));
  const redCount = samples.filter((sample) => isRed(sample.rgb)).length;
  const blueCount = samples.filter((sample) => isBlue(sample.rgb)).length;

  // Render priority is a whole-object override: raising the red plane above
  // the blue one must make red win on both sides of the intersection,
  // regardless of the per-pixel depth order.
  await step('raise red priority', () => page.evaluate(
    (id) => window.__scene3d.setRenderPriority(id, 1),
    ids.red,
  ));
  await new Promise((resolve) => setTimeout(resolve, 500));
  const priorityData = await step('export with red priority', () => exportPng('crossing-priority.png'));
  const prioritySamples = sampleImage(decodePNG(priorityData));
  const priorityRed = prioritySamples.filter((sample) => isRed(sample.rgb)).length;
  const priorityBlue = prioritySamples.filter((sample) => isBlue(sample.rgb)).length;
  await page.evaluate((id) => window.__scene3d.setRenderPriority(id, 0), ids.red);

  await writeFile(join(OUT, 'report.json'), JSON.stringify({
    ok: redCount > 0 && blueCount > 0 && priorityRed === prioritySamples.length,
    lens,
    errors,
    ids,
    size: [width, height],
    intersection: { a: line.a, b: line.b, mid: line.mid, length },
    samples,
    redCount,
    blueCount,
    prioritySamples,
    priorityRed,
    priorityBlue,
  }, null, 2));

  if (errors.length) throw new Error(`page errors: ${errors.join(' | ')}`);
  if (!redCount || !blueCount) {
    throw new Error(
      `no colour flip across the intersection (red ${redCount}, blue ${blueCount}); `
      + 'the overlap was ordered as whole objects',
    );
  }
  if (priorityRed !== prioritySamples.length) {
    throw new Error(
      `renderPriority did not override depth (red ${priorityRed}/${prioritySamples.length}, blue ${priorityBlue})`,
    );
  }

  console.log(JSON.stringify({
    ok: true,
    lens,
    size: [width, height],
    intersection: { mid: line.mid, length },
    samples: samples.map((sample) => ({ offset: sample.offset, rgb: sample.rgb })),
    redCount,
    blueCount,
    priorityRed,
    priorityBlue,
    compositeMs: measure.render.compositeMs,
    output: join(OUT, 'crossing.png'),
  }, null, 2));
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
