#!/usr/bin/env node
// Render the gallery card thumbnails from the real demo scenes.
//
// Each scene is loaded through the normal `?demo=<id>` startup path, framed by
// its authored view, switched to the clean Rendered style, and captured at
// 1200x750 (a 16:10 card crop) as WebP.

import puppeteer from 'puppeteer';
import { mkdir, readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { demos } from '../demos/catalog.js';

const root = process.cwd();
const outDir = join(root, 'demos', 'thumbs');
const only = new Set(process.argv.slice(2).filter((arg) => !arg.startsWith('--')));
const selectedDemos = only.size ? demos.filter((demo) => only.has(demo.id)) : demos;
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
};

await mkdir(outDir, { recursive: true });

const browser = await puppeteer.launch({
  headless: true,
  protocolTimeout: 90_000,
  args: [
    '--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu-sandbox',
    '--enable-unsafe-swiftshader', '--no-proxy-server', '--force-color-profile=srgb',
  ],
});

try {
  for (const demo of selectedDemos) {
    const page = await browser.newPage();
    await page.setViewport({ width: 1200, height: 750, deviceScaleFactor: 1 });
    const errors = [];
    page.on('pageerror', (error) => errors.push(String(error?.stack || error)));
    page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
    await page.setRequestInterception(true);
    page.on('request', async (request) => {
      const url = new URL(request.url());
      if (url.hostname !== 'localhost') return request.abort();
      const full = normalize(join(root, decodeURIComponent(url.pathname)));
      if (!full.startsWith(root)) return request.abort();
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

    await page.goto(`http://localhost${demo.launch}`, { waitUntil: 'load', timeout: 30_000 });
    await page.waitForFunction(
      demo.play
        ? 'window.__demoPlayReady === true || window.__demoPlayError || window.__demoSceneError || window.__viewerError'
        : 'window.__demoSceneReady === true || window.__demoSceneError || window.__viewerError',
      { timeout: 30_000 },
    );
    await new Promise((resolve) => setTimeout(resolve, demo.play ? 2200 : 2400));

    await page.addStyleTag({
      content: `
        body > :not(main) { display: none !important; }
        main > :not(.world-layers) { display: none !important; }
        main { background: #0a0c10 !important; }
        #overlay-view { display: none !important; }
      `,
    });
    const state = await page.evaluate(() => {
      const editor = window.__scene3d;
      if (editor) {
        editor.select(null);
        editor.setGridPlanes({ floor: false, backdrop: false, side: false });
        const rendered = document.querySelector('#render-mode button[data-render="rendered"]');
        if (rendered && !rendered.disabled) rendered.click();
      }
      window.dispatchEvent(new Event('resize'));
      return {
        error: window.__demoSceneError || window.__demoPlayError || window.__viewerError || null,
        playActive: Boolean(editor?.measure?.().play?.active),
        renderedMode: document.querySelector('#render-mode button[data-render="rendered"]')?.getAttribute('aria-pressed') || null,
      };
    });
    await new Promise((resolve) => setTimeout(resolve, 1400));
    await page.screenshot({
      path: join(outDir, `${demo.id}.webp`),
      type: 'webp',
      quality: 84,
      timeout: 30_000,
    });
    console.log(JSON.stringify({ id: demo.id, state, errors: errors.slice(0, 3) }));
    await page.close();
  }
} finally {
  await browser.close();
}
