#!/usr/bin/env node
// Resolution policy check.
//
// The viewport must render at device pixels, material and baked textures must
// follow the projected object size, and export may request a larger texture
// than the viewport without any manual resolution fields.

import puppeteer from 'puppeteer';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';

const OUT = 'out/resolution-check';
const root = process.cwd();
const stepMs = 120_000;
const hardMs = 260_000;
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
const errors = [];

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
    // force kill below
  }
  killBrowser();
}

async function step(name, fn) {
  const started = Date.now();
  process.stderr.write(`[resolution-check] ${name} ... `);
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
    if (url.hostname !== 'localhost') {
      request.abort();
      return;
    }
    let path = decodeURIComponent(url.pathname);
    if (path === '/favicon.ico') {
      request.respond({ status: 204 });
      return;
    }
    if (path === '/') path = '/app/scene.html';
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

async function main() {
  hardTimer = setTimeout(() => {
    process.stderr.write(`[resolution-check] HARD TIMEOUT after ${hardMs} ms\n`);
    killBrowser();
    process.exit(3);
  }, hardMs);

  browser = await puppeteer.launch({
    headless: true,
    protocolTimeout: 120_000,
    args: [
      '--no-sandbox',
      '--disable-dev-shm-usage',
      '--disable-gpu-sandbox',
      '--enable-unsafe-swiftshader',
      '--no-proxy-server',
      '--force-color-profile=srgb',
    ],
  });

  let page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 2 });
  page.setDefaultTimeout(stepMs);
  page.setDefaultNavigationTimeout(stepMs);
  await page.evaluateOnNewDocument(() => { window.__SETPIECE_HEADLESS__ = true; });
  page.on('pageerror', (error) => errors.push(String(error)));
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
  page.on('dialog', (dialog) => dialog.accept());
  await serve(page);


  const view = await step('viewport and material textures scale to device pixels', async () => {
    await page.goto('http://localhost/app/scene.html?water=1', { waitUntil: 'load', timeout: stepMs });
    await page.waitForFunction('window.__waterDemoReady === true || window.__waterDemoError', { timeout: stepMs });
    await page.waitForFunction(() => {
      const m = window.__scene3d.measure();
      const cube = m.objects.find((object) => object.kind === 'cube');
      return Boolean(cube && cube.materialResolution >= 768 && m.canvas && m.canvas[0] > 2000);
    }, { timeout: stepMs });
    await page.screenshot({ path: join(OUT, 'scene.png'), timeout: stepMs });
    const m = await page.evaluate(() => window.__scene3d.measure());
    const cube = m.objects.find((object) => object.kind === 'cube');
    if (!m.canvas || m.canvas[0] < 2000 || m.canvas[1] < 1600) {
      fail(`viewport backing canvas is not DPR 2: ${JSON.stringify(m.canvas)}`);
    }
    if (!cube || !(cube.materialResolution >= 768)) {
      fail(`graph material did not auto-resize: ${JSON.stringify(cube)}`);
    }
    return {
      canvas: m.canvas,
      render: m.render,
      materialResolution: cube.materialResolution,
    };
  });

  const exportView = await step('export keeps at least the view material texture', async () => {
    const result = await page.evaluate(async () => {
      const exported = await window.__scene3d.exportImage({
        source: 'orbit',
        width: 2560,
        height: 1440,
        format: 'png',
        background: 'transparent',
        style: 'rendered',
      });
      return {
        width: exported.width,
        height: exported.height,
        materialTarget: exported.materialTarget,
        bakeTargets: exported.bakeTargets,
        dataUrlLength: exported.dataUrl.length,
        timings: exported.timings,
      };
    });
    if (result.width !== 2560 || result.height !== 1440) fail('export size changed');
    if (!result.materialTarget || result.materialTarget < view.materialResolution) {
      fail(`export material target did not rise: ${JSON.stringify(result)}`);
    }
    return result;
  });

  const exportBaked = await step('export re-bakes clip/filter artwork at output size', async () => {
    await page.evaluate(() => window.__scene3d.addDocument('probe/c1-clip-attr-transformed.svg'));
    await page.waitForFunction(() => {
      const m = window.__scene3d.measure();
      return m.objects.some((object) => object.name.toLowerCase().includes('c1-clip'));
    }, { timeout: stepMs });
    await page.evaluate(() => window.__scene3d.setView(-24, 14, 12));
    const beforeExport = await page.evaluate(() => window.__scene3d.measure().objects.map((object) => ({
      name: object.name,
      kind: object.kind,
      baked: object.baked,
      bakeTarget: object.bakeTarget,
      texture: object.texture,
    })));
    const result = await page.evaluate(async () => {
      const exported = await window.__scene3d.exportImage({
        source: 'orbit',
        width: 1920,
        height: 1080,
        format: 'png',
        background: 'transparent',
        style: 'rendered',
      });
      return {
        width: exported.width,
        height: exported.height,
        bakeTargets: exported.bakeTargets,
        dataUrlLength: exported.dataUrl.length,
      };
    });
    const large = (result.bakeTargets || []).filter((entry) => entry.target > 1280);
    if (!large.length) fail(`no high-resolution bake was produced: ${JSON.stringify(result.bakeTargets)} / before ${JSON.stringify(beforeExport)}`);
    return result;
  });

  // The scene page holds a DPR-2 canvas, graph textures and a high-resolution
  // export bake. Release it before starting the viewer so the remaining checks
  // are not measured under that memory pressure.
  await page.close();
  page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 2 });
  page.setDefaultTimeout(stepMs);
  page.setDefaultNavigationTimeout(stepMs);
  await page.evaluateOnNewDocument(() => { window.__SETPIECE_HEADLESS__ = true; });
  page.on('pageerror', (error) => errors.push(String(error)));
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
  page.on('dialog', (dialog) => dialog.accept());
  await serve(page);

  const viewer = await step('2D viewer raster budget follows document area', async () => {
    await page.goto('http://localhost/app/index.html', { waitUntil: 'load', timeout: stepMs });
    await page.waitForFunction('window.__viewerReady === true', { timeout: stepMs });
    await page.evaluate(() => window.__viewer.load('user/1796935015205-bluemountain.svg'));
    await page.waitForFunction('window.__viewer.state.compiled && window.__viewer.state.scene', { timeout: stepMs });
    await new Promise((resolve) => setTimeout(resolve, 400));
    const result = await page.evaluate(() => ({
      maxRasterScale: window.__viewer.state.maxRasterScale,
      rasterScale: window.__viewer.state.rasterScale,
      width: window.__viewer.state.docWidth,
      height: window.__viewer.state.docHeight,
    }));
    await page.screenshot({ path: join(OUT, 'viewer.png'), timeout: stepMs });
    if (!(result.maxRasterScale > 4)) fail(`viewer raster ceiling stayed arbitrary: ${JSON.stringify(result)}`);
    return result;
  });

  const part = await step('part editor canvas uses device pixels', async () => {
    await page.goto('http://localhost/app/3d.html', { waitUntil: 'load', timeout: stepMs });
    await page.waitForFunction('window.__viewer3d && window.__viewer3d.measure && window.__viewer3d.measure()', { timeout: stepMs });
    const result = await page.evaluate(() => window.__viewer3d.measure());
    if (!result.canvas || result.canvas[0] < 2000 || result.canvas[1] < 1600) {
      fail(`part editor canvas is not device-resolution: ${JSON.stringify(result.canvas)}`);
    }
    await page.screenshot({ path: join(OUT, 'part.png'), timeout: stepMs });
    return { canvas: result.canvas, render: result.render };
  });

  if (errors.length) fail(`page errors: ${errors.join(' | ')}`);

  const report = { ok: true, view, exportView, exportBaked, viewer, part, outputs: OUT };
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
