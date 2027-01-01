#!/usr/bin/env node
// Demo gallery checks.
//
// Verifies the catalog-backed /demos/ page, the GitHub Pages artifact, the
// source viewer, and every single-click launch URL through the real scene
// editor. The playable demos are driven through their deterministic Play API
// so a broken jump or portal fails here rather than in the browser.

import puppeteer from 'puppeteer';
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { access, mkdir, readFile, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { migrateSceneDocument } from '../engine/src/scene-schema.js';
import { demos } from '../demos/catalog.js';

const OUT = 'out/demos-check';
const failures = [];
const errors = [];
let checks = 0;

function check(name, ok, detail = '') {
  checks += 1;
  if (ok) console.log(`  ok   ${name}${detail ? ` — ${detail}` : ''}`);
  else {
    console.log(`  FAIL ${name}${detail ? ` — ${detail}` : ''}`);
    failures.push(name);
  }
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

function waitForServer(child, marker, timeoutMs = 6000) {
  return new Promise((resolve, reject) => {
    let output = '';
    const timer = setTimeout(() => reject(new Error('server start timeout')), timeoutMs);
    child.stdout.on('data', (chunk) => {
      output += chunk;
      if (output.includes(marker)) {
        clearTimeout(timer);
        resolve(output);
      }
    });
    child.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`server exited ${code}`));
    });
  });
}

const near = (a, b, tolerance = 0.05) => Math.abs(a - b) <= tolerance;

await rm(OUT, { recursive: true, force: true });
await mkdir(OUT, { recursive: true });

// 1. Catalog, scene documents, assets, and thumbnails.
check('catalog contains a gallery of demo projects', demos.length >= 6, `${demos.length} demos`);
const expectedSceneNames = new Map();
const seenIds = new Set();
let sceneChecks = 0;
for (const demo of demos) {
  check(`demo id ${demo.id} is unique`, !seenIds.has(demo.id));
  seenIds.add(demo.id);
  const sceneStat = await stat(`demos/${demo.id}/scene.json`).catch(() => null);
  check(`${demo.id} has a scene.json`, Boolean(sceneStat?.isFile()));
  if (!sceneStat) continue;
  let doc;
  try {
    doc = migrateSceneDocument(JSON.parse(await readFile(`demos/${demo.id}/scene.json`, 'utf8')));
  } catch (error) {
    check(`${demo.id} scene migrates`, false, error.message);
    continue;
  }
  check(`${demo.id} scene migrates with objects`, Boolean(doc.name) && doc.objects.length > 0,
    `${doc.name} · ${doc.objects.length} objects`);
  expectedSceneNames.set(demo.id, doc.name);
  let assetsOk = true;
  for (const asset of Object.values(doc.assets || {})) {
    if (!asset?.src || /^https?:/i.test(asset.src)) continue;
    const exists = await access(`demos/${demo.id}/${asset.src}`).then(() => true).catch(() => false);
    if (!exists) assetsOk = false;
  }
  check(`${demo.id} manifest assets exist on disk`, assetsOk);
  let sourcesOk = true;
  for (const entry of demo.source) {
    const exists = await stat(join('demos', entry.path.replace(/^\.\//, ''))).then((info) => info.isFile()).catch(() => false);
    if (!exists) sourcesOk = false;
  }
  check(`${demo.id} source viewer lists real files`, sourcesOk && demo.source.length > 0);
  const thumb = await readFile(demo.thumb.replace(/^\//, '')).catch(() => null);
  const webp = thumb && thumb.subarray(0, 4).toString('ascii') === 'RIFF'
    && thumb.subarray(8, 12).toString('ascii') === 'WEBP';
  check(`${demo.id} thumbnail is WebP`, Boolean(webp), thumb ? `${(thumb.length / 1024).toFixed(1)} kB` : 'missing');
  sceneChecks += 1;
}
check('every catalog demo has a migrated scene', sceneChecks === demos.length);

const homeSource = await readFile('index.html', 'utf8');
check('homepage navigation links to the demo gallery', homeSource.includes('href="/demos/"'));

// 2. Pages artifact carries the gallery and its project assets.
const siteDir = join(OUT, 'site');
const build = spawnSync(process.execPath, ['tools/build-pages.mjs', siteDir], { encoding: 'utf8' });
check('Pages build succeeds', build.status === 0,
  (build.stderr || build.stdout || '').trim().split('\n').pop());
const builtGallery = await readFile(join(siteDir, 'demos', 'index.html'), 'utf8').catch(() => '');
const builtCatalog = await readFile(join(siteDir, 'demos', 'catalog.js'), 'utf8').catch(() => '');
check('Pages artifact carries the demo gallery page',
  builtGallery.includes('<h1 id="demos-title">Demos</h1>') && builtCatalog.includes('Solar Orrery'));
const builtThumb = await readFile(join(siteDir, 'demos', 'thumbs', 'slice.webp')).catch(() => null);
const builtScene = await readFile(join(siteDir, 'demos', 'neon-runner', 'scene.json')).catch(() => null);
check('Pages artifact carries thumbnails and demo projects', Boolean(builtThumb?.length && builtScene?.length));

// 3. Dev server routes.
const port = await freePort();
const server = spawn(process.execPath, ['tools/serve.mjs', String(port), '--no-open', '--no-kill'], {
  cwd: process.cwd(),
  stdio: ['ignore', 'pipe', 'pipe'],
});
let browser;
try {
  const log = await waitForServer(server, 'Demos:');
  check('dev server advertises the demo gallery', log.includes(`Demos:        http://localhost:${port}/demos/`));
  const galleryResponse = await fetch(`http://localhost:${port}/demos/`);
  const galleryBody = await galleryResponse.text();
  check('/demos/ serves the gallery page',
    galleryResponse.status === 200 && galleryBody.includes('<h1 id="demos-title">Demos</h1>'));
  const noSlash = await fetch(`http://localhost:${port}/demos`);
  check('/demos serves the gallery page', noSlash.status === 200);
  const thumbResponse = await fetch(`http://localhost:${port}/demos/thumbs/slice.webp`);
  check('/demos/thumbs/ serves WebP with image/webp',
    thumbResponse.status === 200 && thumbResponse.headers.get('content-type') === 'image/webp');
  const sceneResponse = await fetch(`http://localhost:${port}/demos/slice/scene.json`);
  check('/demos/<id>/scene.json serves JSON',
    sceneResponse.status === 200 && sceneResponse.headers.get('content-type') === 'application/json');

  browser = await puppeteer.launch({
    headless: true,
    protocolTimeout: 90_000,
    args: [
      '--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage',
      '--disable-gpu-sandbox', '--enable-unsafe-swiftshader',
      '--no-proxy-server', '--force-color-profile=srgb',
    ],
  });

  const failed = [];
  const page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 });
  page.on('pageerror', (error) => errors.push(String(error?.stack || error)));
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
  page.on('response', (response) => { if (response.status() >= 400) failed.push(`${response.status()} ${response.url()}`); });

  await page.goto(`http://localhost:${port}/demos/`, { waitUntil: 'networkidle0', timeout: 30_000 });
  await page.waitForSelector('.demo-card');
  await page.waitForFunction(() => {
    const image = document.querySelector('.demo-card .demo-preview img');
    return Boolean(image && image.complete && image.naturalWidth > 0);
  }, { timeout: 15_000 });
  await new Promise((resolve) => setTimeout(resolve, 250));
  await page.screenshot({ path: join(OUT, 'demos.png'), timeout: 20_000 });

  const desktop = await page.evaluate(() => ({
    title: document.title,
    h1: document.querySelector('h1')?.textContent,
    cards: [...document.querySelectorAll('.demo-card')].map((card) => ({
      id: card.dataset.id,
      title: card.querySelector('.demo-title')?.textContent,
      badge: card.querySelector('.demo-badge')?.textContent,
      launchHref: card.querySelector('.demo-launch')?.getAttribute('href'),
      launchText: card.querySelector('.demo-launch')?.textContent.trim(),
      source: Boolean(card.querySelector('.demo-source')),
      tags: [...card.querySelectorAll('.demo-tag')].map((tag) => tag.textContent),
    })),
    filters: [...document.querySelectorAll('.filter-btn')].map((button) => ({
      text: button.textContent.replace(/\s+/g, ' ').trim(),
      category: button.dataset.category,
      pressed: button.getAttribute('aria-pressed'),
    })),
    count: document.getElementById('result-count')?.textContent,
    navLinks: [...document.querySelectorAll('.site-header .nav a')].map((link) => ({
      href: link.getAttribute('href'),
      current: link.getAttribute('aria-current'),
    })),
    overflow: document.documentElement.scrollWidth - window.innerWidth,
    columns: getComputedStyle(document.querySelector('.demo-grid')).gridTemplateColumns.split(' ').length,
    cardWidth: document.querySelector('.demo-card').getBoundingClientRect().width,
  }));
  check('gallery title and heading', desktop.title === 'Demos — Setpiece' && desktop.h1 === 'Demos');
  check('gallery renders every catalog project', desktop.cards.length === demos.length
    && desktop.cards.every((card, index) => card.id === demos[index].id
      && card.title === demos[index].title
      && card.launchHref === demos[index].launch
      && card.badge === demos[index].badge
      && card.source
      && card.tags.length > 0));
  check('playable cards show Play, scene cards show Launch',
    desktop.cards.filter((card) => card.launchText === 'Play').length === 2
    && desktop.cards.filter((card) => card.launchText === 'Launch').length >= 4);
  check('gallery filter chips include counts', desktop.filters.length === 5
    && desktop.filters[0].pressed === 'true'
    && /^All\s*6$/.test(desktop.filters[0].text)
    && desktop.count === '6 projects');
  check('gallery highlights Demos in the shared navigation', desktop.navLinks.some((link) => (
    link.href === '/demos/' && link.current === 'page'
  )) && desktop.navLinks.some((link) => link.href === '/app/scene.html'));
  check('desktop gallery fits three columns without overflow',
    desktop.overflow === 0 && desktop.columns === 3 && desktop.cardWidth > 300);

  // Load the lazy thumbnails too.
  await page.evaluate(async () => {
    for (const image of document.querySelectorAll('.demo-preview img')) {
      image.loading = 'eager';
      image.scrollIntoView({ block: 'center' });
      await new Promise((resolve) => setTimeout(resolve, 80));
    }
    window.scrollTo(0, 0);
  });
  await page.waitForFunction(() => [...document.querySelectorAll('.demo-preview img')]
    .every((image) => image.complete && image.naturalWidth === 1200), { timeout: 15_000 });
  const loadedThumbs = await page.evaluate(() => [...document.querySelectorAll('.demo-preview img')]
    .map((image) => ({ width: image.naturalWidth, height: image.naturalHeight })));
  check('every card thumbnail loads at 1200x750', loadedThumbs.length === demos.length
    && loadedThumbs.every((image) => image.width === 1200 && image.height === 750));

  // Filter interaction.
  await page.click('.filter-btn[data-category="Playable"]');
  const playableFilter = await page.evaluate(() => ({
    visible: [...document.querySelectorAll('.demo-card')].filter((card) => !card.hidden).map((card) => card.dataset.id),
    count: document.getElementById('result-count').textContent,
    pressed: document.querySelector('.filter-btn[data-category="Playable"]').getAttribute('aria-pressed'),
    url: window.location.search,
  }));
  check('Playable filter shows the two playable demos',
    playableFilter.visible.join(',') === 'slice,neon-runner'
    && playableFilter.count === '2 projects' && playableFilter.pressed === 'true'
    && playableFilter.url === '?category=playable');
  await page.click('.filter-btn[data-category="Voxel"]');
  const voxelFilter = await page.evaluate(() => ({
    visible: [...document.querySelectorAll('.demo-card')].filter((card) => !card.hidden).map((card) => card.dataset.id),
    count: document.getElementById('result-count').textContent,
  }));
  check('Voxel filter includes all three voxel projects',
    voxelFilter.visible.join(',') === 'slice,neon-runner,voxel-harbor'
    && voxelFilter.count === '3 projects');
  await page.click('.filter-btn[data-category="All"]');
  check('All filter restores the full gallery', await page.evaluate(() => (
    [...document.querySelectorAll('.demo-card')].every((card) => !card.hidden)
  )));

  // Source viewer: open, switch files, escape, and deep link.
  await page.evaluate(() => document.querySelector('.demo-card[data-id="form-material"] .demo-source').click());
  await page.waitForFunction(() => !document.getElementById('source-backdrop').hidden
    && document.getElementById('source-code').textContent.includes('setpiece.scene'), { timeout: 10_000 });
  const sourceState = await page.evaluate(() => ({
    title: document.getElementById('source-title').textContent,
    subtitle: document.getElementById('source-subtitle').textContent,
    files: [...document.querySelectorAll('.source-file')].map((button) => button.textContent.trim()),
    active: document.querySelector('.source-file.active')?.dataset.label,
    path: document.getElementById('source-path').textContent,
    copyDisabled: document.getElementById('source-copy').disabled,
    raw: document.getElementById('source-raw').getAttribute('href'),
    tokens: document.querySelectorAll('#source-code .tok-key').length,
    lines: document.querySelectorAll('#source-code .code-line').length,
    editorHref: document.getElementById('source-editor').getAttribute('href'),
    launchHref: document.getElementById('source-launch').getAttribute('href'),
    bodyLocked: document.body.classList.contains('modal-open'),
  }));
  check('Source opens the project scene.json with line numbers and keys',
    sourceState.title === 'Form & Material'
    && sourceState.files.join('|') === 'scene.json|assets/star.svg|assets/gem.svg|assets/bolt.svg'
    && sourceState.active === 'scene.json'
    && sourceState.path === 'form-material/scene.json'
    && sourceState.copyDisabled === false
    && sourceState.raw.endsWith('/demos/form-material/scene.json')
    && sourceState.tokens > 0 && sourceState.lines > 0
    && sourceState.editorHref === '/app/scene.html?demo=form-material'
    && sourceState.launchHref === '/app/scene.html?demo=form-material'
    && sourceState.bodyLocked);
  await page.screenshot({ path: join(OUT, 'demos-source.png'), timeout: 20_000 });

  await page.evaluate(() => {
    const button = [...document.querySelectorAll('.source-file')].find((entry) => entry.dataset.label === 'assets/gem.svg');
    button.click();
  });
  await page.waitForFunction(() => document.getElementById('source-path').textContent.endsWith('form-material/assets/gem.svg')
    && document.getElementById('source-code').textContent.includes('<linearGradient'), { timeout: 10_000 });
  const svgSource = await page.evaluate(() => {
    const params = new URLSearchParams(window.location.search);
    return {
      tags: document.querySelectorAll('#source-code .tok-tag').length,
      attrs: document.querySelectorAll('#source-code .tok-attr').length,
      source: params.get('source'),
      file: params.get('file'),
    };
  });
  check('Source switches SVG files and highlights XML tags',
    svgSource.tags > 0 && svgSource.attrs > 0
    && svgSource.source === 'form-material' && svgSource.file === 'assets/gem.svg');

  await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.getElementById('source-backdrop').hidden, { timeout: 5_000 });
  const closedState = await page.evaluate(() => ({
    url: window.location.search,
    locked: document.body.classList.contains('modal-open'),
    focus: document.activeElement?.closest('.demo-card')?.dataset.id || null,
  }));
  check('Escape closes the source viewer and restores focus',
    !closedState.locked && !closedState.url.includes('source=') && closedState.focus === 'form-material');

  const deep = await browser.newPage();
  await deep.setViewport({ width: 1280, height: 820, deviceScaleFactor: 1 });
  deep.on('pageerror', (error) => errors.push(String(error?.stack || error)));
  await deep.goto(`http://localhost:${port}/demos/?source=slice&file=assets/hero.svg`, { waitUntil: 'networkidle0', timeout: 30_000 });
  await deep.waitForFunction(() => !document.getElementById('source-backdrop').hidden
    && document.getElementById('source-code').textContent.includes('<g id="legs">'), { timeout: 10_000 });
  const deepState = await deep.evaluate(() => ({
    title: document.getElementById('source-title').textContent,
    file: document.querySelector('.source-file.active')?.dataset.label,
    path: document.getElementById('source-path').textContent,
  }));
  check('source deep link opens the requested project file',
    deepState.title === 'Slice' && deepState.file === 'assets/hero.svg'
    && deepState.path === 'slice/assets/hero.svg');
  await deep.close();

  // Mobile layout and source dialog.
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 1 });
  await page.goto(`http://localhost:${port}/demos/`, { waitUntil: 'networkidle0', timeout: 30_000 });
  await page.waitForSelector('.demo-card');
  await page.evaluate(async () => {
    for (const image of document.querySelectorAll('.demo-preview img')) {
      image.scrollIntoView({ block: 'center' });
      await new Promise((resolve) => setTimeout(resolve, 80));
    }
    window.scrollTo(0, 0);
  });
  await page.waitForFunction(() => [...document.querySelectorAll('.demo-preview img')]
    .every((image) => image.complete && image.naturalWidth === 1200), { timeout: 15_000 });
  await new Promise((resolve) => setTimeout(resolve, 200));
  await page.screenshot({ path: join(OUT, 'demos-mobile.png'), fullPage: true, timeout: 20_000 });
  const mobile = await page.evaluate(() => ({
    overflow: document.documentElement.scrollWidth - window.innerWidth,
    columns: getComputedStyle(document.querySelector('.demo-grid')).gridTemplateColumns.split(' ').length,
    cardWidth: document.querySelector('.demo-card').getBoundingClientRect().width,
    navOverflow: (() => {
      const nav = document.querySelector('.site-header .nav');
      return nav.scrollWidth - nav.clientWidth;
    })(),
    githubRight: document.querySelector('.site-header .nav-github').getBoundingClientRect().right,
    viewport: window.innerWidth,
  }));
  check('mobile gallery stacks to one column without overflow',
    mobile.overflow === 0 && mobile.columns === 1 && mobile.cardWidth <= 360);
  check('mobile gallery navigation fits all links including GitHub',
    mobile.navOverflow === 0 && mobile.githubRight <= mobile.viewport - 8,
    `${Math.round(mobile.githubRight)}px of ${mobile.viewport}px`);

  await page.evaluate(() => document.querySelector('.demo-card[data-id="slice"] .demo-source').click());
  await page.waitForFunction(() => !document.getElementById('source-backdrop').hidden
    && document.getElementById('source-code').textContent.includes('setpiece.scene'), { timeout: 10_000 });
  const mobileDialog = await page.evaluate(() => {
    const rect = document.getElementById('source-dialog').getBoundingClientRect();
    return {
      width: rect.width,
      height: rect.height,
      viewport: [window.innerWidth, window.innerHeight],
      overflow: document.documentElement.scrollWidth - window.innerWidth,
      filesScroll: (() => {
        const files = document.getElementById('source-files');
        return getComputedStyle(files).flexDirection;
      })(),
    };
  });
  check('mobile source dialog fits the viewport',
    mobileDialog.width <= mobileDialog.viewport[0]
    && mobileDialog.height <= mobileDialog.viewport[1]
    && mobileDialog.overflow === 0 && mobileDialog.filesScroll === 'row');
  await page.screenshot({ path: join(OUT, 'demos-mobile-source.png'), timeout: 20_000 });
  await page.keyboard.press('Escape');

  // 4. Every launch URL loads through the real editor and runs its content.
  for (const demo of demos) {
    const launchPage = await browser.newPage();
    const launchErrors = [];
    await launchPage.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1 });
    launchPage.on('pageerror', (error) => launchErrors.push(String(error?.stack || error)));
    launchPage.on('console', (message) => { if (message.type() === 'error') launchErrors.push(message.text()); });
    await launchPage.goto(`http://localhost:${port}${demo.launch}`, { waitUntil: 'load', timeout: 30_000 });
    await launchPage.waitForFunction(
      demo.play
        ? 'window.__demoPlayReady === true || window.__demoPlayError || window.__demoSceneError || window.__viewerError'
        : 'window.__demoSceneReady === true || window.__demoSceneError || window.__viewerError',
      { timeout: 30_000 },
    );
    await new Promise((resolve) => setTimeout(resolve, demo.play ? 900 : 1200));
    const state = await launchPage.evaluate(() => {
      const editor = window.__scene3d;
      const measured = editor?.measure?.();
      const timeline = editor?.timelineState?.();
      const glReason = measured?.renderer?.glReason || null;
      return {
        error: window.__demoSceneError || window.__demoPlayError || window.__viewerError || null,
        sceneName: measured?.sceneName || null,
        objects: measured?.objects?.length || 0,
        renderer: measured?.renderer?.effective || null,
        glReason,
        playing: timeline?.playing === true,
        clipId: timeline?.clipId || null,
        playActive: measured?.play?.active === true,
        playPaused: measured?.play?.paused === true,
      };
    });
    check(`${demo.id} launches in the scene editor`,
      !state.error && state.sceneName === expectedSceneNames.get(demo.id) && Boolean(state.objects)
      && state.renderer === 'webgl2',
    `${state.sceneName} · ${state.objects} objects · ${state.renderer}${state.glReason ? ` · ${state.glReason}` : ''}`);
    if (!demo.play) {
      check(`${demo.id} auto-plays its loop`,
        state.playing && ['orbits', 'harbor', 'display', 'arcade'].includes(state.clipId),
        `${state.clipId}`);
    } else {
      const playResult = await launchPage.evaluate((id) => {
        const editor = window.__scene3d;
        editor.pausePlay();
        editor.setPlayInput([]);
        editor.playAdvance(30);
        const landed = { ...editor.playState().player };
        editor.setPlayInput(['KeyA']);
        editor.playAdvance(70);
        const blocked = { ...editor.playState().player };
        editor.setPlayInput(['KeyA', 'Space']);
        editor.playAdvance(1);
        editor.setPlayInput(['KeyA']);
        if (id === 'slice') {
          editor.playAdvance(45);
          return { id, landed, blocked, level: editor.playState().level };
        }
        editor.playAdvance(30);
        const afterPortal = { ...editor.playState().player };
        editor.setPlayInput([]);
        return { id, landed, blocked, afterPortal, level: editor.playState().level };
      }, demo.id);
      if (demo.id === 'slice') {
        check('Slice plays through settle, railing block, and level swap',
          near(playResult.landed.y, 22)
          && playResult.blocked.x > 25 && playResult.blocked.x < 34
          && playResult.level === 'second',
        `${JSON.stringify({ y: playResult.landed.y, blockedX: playResult.blocked.x, level: playResult.level })}`);
      } else {
        check('Neon Runner settles, blocks, clears the barricade, and reaches the portal',
          near(playResult.landed.y, 24)
          && playResult.blocked.x > 30 && playResult.blocked.x < 45
          && playResult.afterPortal.x < 20 && playResult.afterPortal.y > 10
          && playResult.level === 'main',
        `${JSON.stringify({
          y: playResult.landed.y,
          blockedX: playResult.blocked.x,
          portalX: playResult.afterPortal.x,
          portalY: playResult.afterPortal.y,
        })}`);
      }
      check(`${demo.id} enters Play mode`, state.playActive);
    }
    check(`${demo.id} launches without page errors`, launchErrors.length === 0, launchErrors.slice(0, 2).join(', '));
    await launchPage.close();
  }

  check('no failed requests', failed.length === 0, failed.slice(0, 4).join(', '));
  check('no page errors', errors.length === 0, errors.slice(0, 4).join(', '));
} finally {
  if (browser) await browser.close();
  server.kill('SIGTERM');
}

console.log(JSON.stringify({
  ok: failures.length === 0,
  checks,
  failures,
  errors,
  outputs: OUT,
}, null, 2));
if (failures.length || errors.length) process.exitCode = 1;
