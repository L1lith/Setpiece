#!/usr/bin/env node
// Browser check for ordinary SVGs whose visible artwork is an embedded raster.
//
// Many exported "SVG" files are a tiny SVG wrapper around a data:image/png
// <image>. The command-line renderer already decodes PNG data URIs; this check
// drives both browser pipelines (scene editor and 2D viewer) with the supplied
// bluemountain artwork and asserts that the image survives as a raster node
// instead of being dropped.

import puppeteer from 'puppeteer';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';

const OUT = 'out/svg-image-check';
const SVG = 'corpus/user/1796935015205-bluemountain.svg';
const root = process.cwd();
const stepMs = 25_000;
const hardMs = 75_000;
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.json': 'application/json; charset=utf-8',
};

await rm(OUT, { recursive: true, force: true });
await mkdir(OUT, { recursive: true });

let browser;
let hardTimer;
let errors = [];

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
  process.stderr.write(`[svg-image-check] ${name} ... `);
  try {
    const result = await fn();
    process.stderr.write(`ok (${Date.now() - started} ms)\n`);
    return result;
  } catch (error) {
    process.stderr.write(`FAIL: ${error?.message || error}\n`);
    throw error;
  }
}

function fail(message) {
  throw new Error(message);
}

async function serve(page) {
  await page.setRequestInterception(true);
  page.on('request', async (request) => {
    const url = new URL(request.url());
    if (url.hostname !== 'viewer.local' && url.hostname !== 'localhost') {
      request.abort();
      return;
    }
    let path = decodeURIComponent(url.pathname);
    if (path === '/favicon.ico') {
      request.respond({ status: 204 });
      return;
    }
    if (path === '/') path = '/app/index.html';
    const full = normalize(join(root, path));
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
}

function countImages(node) {
  if (!node) return 0;
  let count = node.kind === 'image' ? 1 : 0;
  for (const child of node.children || []) count += countImages(child);
  return count;
}

async function main() {
  hardTimer = setTimeout(() => {
    process.stderr.write(`[svg-image-check] HARD TIMEOUT after ${hardMs} ms\n`);
    killBrowser();
    process.exit(3);
  }, hardMs);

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
  await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 2 });
  page.setDefaultTimeout(stepMs);
  page.setDefaultNavigationTimeout(stepMs);
  await page.evaluateOnNewDocument(() => { window.__SETPIECE_HEADLESS__ = true; });
  page.on('pageerror', (error) => errors.push(String(error)));
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
  // Adding a file marks the scene dirty, so navigating to the second viewer
  // triggers the editor's beforeunload guard. This check is discarding that
  // in-memory scene deliberately.
  page.on('dialog', (dialog) => dialog.accept());
  await serve(page);

  const scene = await step('scene editor decodes embedded SVG image', async () => {
    await page.goto('http://localhost/app/scene.html', { waitUntil: 'load', timeout: stepMs });
    await page.waitForFunction('window.__waterDemoReady === true || window.__waterDemoError', { timeout: stepMs });
    const input = await page.$('#image-file');
    if (!input) fail('image file input missing');
    await input.uploadFile(join(root, SVG));
    await page.waitForFunction(
      'window.__scene3d.measure().objects.some((o) => o.name.toLowerCase().includes("bluemountain"))',
      { timeout: stepMs },
    );
    const measured = await page.evaluate(() => {
      const object = window.__scene3d.measure().objects.find((entry) => entry.name.toLowerCase().includes('bluemountain'));
      return { object, all: window.__scene3d.measure() };
    });
    await page.screenshot({ path: join(OUT, 'scene.png'), timeout: stepMs });
    if (!measured.object) fail('bluemountain object was not added');
    if ((measured.object.images || 0) < 1) fail('embedded image was not decoded into the scene');

    // Reopen through the project path too: objectFromDocument must decode the
    // embedded data URI again rather than relying on the in-memory scene.
    const reloaded = await page.evaluate(async (id) => {
      await window.__scene3d.saveProject({ backend: 'opfs', name: 'svg-image-check' });
      window.__scene3d.remove(id);
      await window.__scene3d.openProject({ backend: 'opfs', name: 'svg-image-check', force: true });
      return window.__scene3d.measure().objects.find((entry) => entry.name.toLowerCase().includes('bluemountain'));
    }, measured.object.id);
    await page.screenshot({ path: join(OUT, 'scene-reloaded.png'), timeout: stepMs });
    if (!reloaded || (reloaded.images || 0) < 1) fail('embedded image was lost on project reload');

    return {
      id: measured.object.id,
      name: measured.object.name,
      kind: measured.object.kind,
      images: measured.object.images,
      baked: measured.object.baked,
      matrix: measured.object.matrix,
      reloadedImages: reloaded.images,
    };
  });

  const viewer = await step('2D viewer decodes embedded SVG image', async () => {
    await page.goto('http://localhost/app/index.html', { waitUntil: 'load', timeout: stepMs });
    await page.waitForFunction('window.__viewerReady === true', { timeout: stepMs });
    await page.evaluate((path) => window.__viewer.load(path), SVG.replace(/^corpus\//, ''));
    await page.waitForFunction('window.__viewer.state.compiled && window.__viewer.state.scene', { timeout: stepMs });
    await new Promise((resolve) => setTimeout(resolve, 500));
    const state = await page.evaluate(() => ({
      images: (() => {
        let count = 0;
        const walk = (node) => {
          if (node.kind === 'image') count++;
          for (const child of node.children || []) walk(child);
        };
        walk(window.__viewer.state.scene);
        return count;
      })(),
      unsupported: window.__viewer.state.compiled.unsupported || [],
      width: window.__viewer.state.docWidth,
      height: window.__viewer.state.docHeight,
    }));
    await page.screenshot({ path: join(OUT, 'viewer.png'), timeout: stepMs });
    if (state.width !== 1024 || state.height !== 380) fail(`unexpected document size ${state.width}x${state.height}`);
    if (!state.images) fail('viewer scene has no image node');
    if (state.unsupported.some((entry) => entry.feature === 'image')) fail('viewer still reports image unsupported');
    return state;
  });

  if (errors.length) fail(`page errors: ${errors.join(' | ')}`);

  const report = { ok: true, svg: SVG, scene, viewer, outputs: OUT };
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
