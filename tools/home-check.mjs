#!/usr/bin/env node
// Browser check for the website root homepage and the Pages artifact.
//
// Verifies that the site root serves the real homepage (not a redirect), that
// the Pages builder copies it with its preview images, that the preview tabs
// and launcher links work, and that desktop/mobile layouts do not overflow.

import puppeteer from 'puppeteer';
import { spawn, spawnSync } from 'node:child_process';
import { mkdir, readFile, rm, stat } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join } from 'node:path';

const OUT = 'out/home-check';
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

await rm(OUT, { recursive: true, force: true });
await mkdir(OUT, { recursive: true });

// 1. The Pages builder copies the homepage root and keeps /play and /demo.
const siteDir = join(OUT, 'site');
const build = spawnSync(process.execPath, ['tools/build-pages.mjs', siteDir], {
  encoding: 'utf8',
});
check('Pages build succeeds', build.status === 0, (build.stderr || build.stdout || '').trim().split('\n').pop());
const builtHome = await readFile(join(siteDir, 'index.html'), 'utf8').catch(() => '');
const sourceHome = await readFile('index.html', 'utf8');
check('Pages root index is the project homepage',
  builtHome.includes('<h1>Setpiece</h1>') && builtHome === sourceHome);
const previewFiles = ['scene-editor.webp', 'play-demo.webp', 'part-editor.webp', '2d-viewer.webp'];
let previewBytes = 0;
for (const file of previewFiles) {
  const stats = await stat(join(siteDir, 'app/home', file)).catch(() => null);
  previewBytes += stats?.size || 0;
}
check('Pages artifact carries the preview screenshots', previewBytes > 120_000 && previewBytes < 400_000,
  `${(previewBytes / 1024).toFixed(1)} KB`);
for (const route of ['play', 'demo']) {
  const redirect = await readFile(join(siteDir, route, 'index.html'), 'utf8').catch(() => '');
  check(`Pages ${route} route still redirects`, redirect.includes('location.replace'));
}

// 2. The dev server serves the homepage at / and keeps its redirects.
const port = await freePort();
const server = spawn(process.execPath, ['tools/serve.mjs', String(port), '--no-open', '--no-kill'], {
  cwd: process.cwd(),
  stdio: ['ignore', 'pipe', 'pipe'],
});
let browser;
try {
  const log = await waitForServer(server, 'Homepage:');
  check('dev server opens the homepage', log.includes(`Homepage:     http://localhost:${port}/`));
  const rootResponse = await fetch(`http://localhost:${port}/`);
  const rootBody = await rootResponse.text();
  check('/ serves the homepage', rootResponse.status === 200 && rootBody.includes('<h1>Setpiece</h1>'));
  const appRedirect = await fetch(`http://localhost:${port}/app`, { redirect: 'manual' });
  check('/app redirects to the scene editor', appRedirect.status === 302
    && appRedirect.headers.get('location') === '/app/scene.html');

  browser = await puppeteer.launch({
    headless: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--no-proxy-server'],
  });
  const page = await browser.newPage();
  page.on('pageerror', (error) => errors.push(String(error)));
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
  const failed = [];
  page.on('response', (response) => { if (response.status() >= 400) failed.push(`${response.status()} ${response.url()}`); });

  await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 });
  await page.goto(`http://localhost:${port}/`, { waitUntil: 'networkidle0', timeout: 20_000 });
  await page.waitForFunction(() => {
    const image = document.getElementById('preview-image');
    return Boolean(image && image.complete && image.naturalWidth > 0);
  }, { timeout: 10_000 });
  await new Promise((resolve) => setTimeout(resolve, 250));
  await page.screenshot({ path: join(OUT, 'home.png'), timeout: 20_000 });

  const desktop = await page.evaluate(() => ({
    title: document.title,
    h1: document.querySelector('h1')?.textContent,
    tabs: [...document.querySelectorAll('.preview-tab')].map((tab) => tab.textContent),
    selected: document.querySelector('.preview-tab[aria-selected="true"]')?.textContent,
    cards: [...document.querySelectorAll('.tool-card')].map((card) => ({
      href: card.getAttribute('href'),
      title: card.querySelector('strong')?.textContent,
    })),
    navLinks: [...document.querySelectorAll('.nav a')].map((link) => link.getAttribute('href')),
    image: (() => {
      const image = document.getElementById('preview-image');
      return { width: image.naturalWidth, height: image.naturalHeight, src: image.getAttribute('src') };
    })(),
    overflow: document.documentElement.scrollWidth - window.innerWidth,
    columns: getComputedStyle(document.querySelector('.tool-grid')).gridTemplateColumns.split(' ').length,
    hero: document.querySelector('.hero')?.getBoundingClientRect().toJSON(),
    tools: document.querySelector('.tool-grid')?.getBoundingClientRect().toJSON(),
  }));
  check('homepage title and heading', desktop.title === 'Setpiece' && desktop.h1 === 'Setpiece');
  check('homepage exposes four preview tabs and four tool cards',
    desktop.tabs.join('|') === 'Scene Editor|Play Demo|Part Editor|2D Viewer'
    && desktop.cards.length === 4
    && desktop.cards.every((card) => card.href && card.title));
  check('homepage links to all tools and GitHub',
    ['/app/scene.html', '/play', '/app/3d.html', '/app/index.html'].every((href) => desktop.navLinks.includes(href))
    && desktop.navLinks.includes('https://github.com/L1lith/Setpiece'));
  check('initial preview image loads at full resolution',
    desktop.image.width === 1440 && desktop.image.height === 900
    && desktop.image.src.endsWith('/app/home/scene-editor.webp'));
  check('desktop hero and workspace fit without overflow',
    desktop.overflow === 0 && desktop.columns === 4 && desktop.hero.width > 1000
    && desktop.tools.bottom <= 900);

  // 3. Every preview tab switches the image and the Open target.
  const expectations = {
    play: ['/app/home/play-demo.webp', '/play'],
    part: ['/app/home/part-editor.webp', '/app/3d.html'],
    viewer: ['/app/home/2d-viewer.webp', '/app/index.html'],
    scene: ['/app/home/scene-editor.webp', '/app/scene.html'],
  };
  for (const [key, [src, href]] of Object.entries(expectations)) {
    await page.click(`[data-preview="${key}"]`);
    await page.waitForFunction(([expected, expectedHref]) =>
      document.getElementById('preview-image').getAttribute('src') === expected
      && document.getElementById('preview-image').complete
      && document.getElementById('preview-image').naturalWidth === 1440
      && document.getElementById('preview-open').getAttribute('href') === expectedHref,
    { timeout: 10_000 }, [src, href]);
    const state = await page.evaluate(() => ({
      src: document.getElementById('preview-image').getAttribute('src'),
      href: document.getElementById('preview-open').getAttribute('href'),
      selected: document.querySelector('.preview-tab[aria-selected="true"]')?.dataset.preview,
      width: document.getElementById('preview-image').naturalWidth,
    }));
    check(`preview tab ${key} swaps the image and Open link`,
      state.src === src && state.href === href && state.selected === key && state.width === 1440);
  }

  // 4. Keyboard arrows move between preview tabs.
  await page.focus('[data-preview="scene"]');
  await page.keyboard.press('ArrowRight');
  const keyboard = await page.evaluate(() => ({
    selected: document.querySelector('.preview-tab[aria-selected="true"]')?.dataset.preview,
    focused: document.activeElement?.dataset?.preview,
  }));
  check('arrow keys switch preview tabs', keyboard.selected === 'play' && keyboard.focused === 'play');

  // 5. Mobile layout has no overflow, shows all navigation, and stacks cards.
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 1 });
  await page.click('[data-preview="scene"]');
  await new Promise((resolve) => setTimeout(resolve, 300));
  await page.screenshot({ path: join(OUT, 'home-mobile.png'), fullPage: true, timeout: 20_000 });
  const mobile = await page.evaluate(() => {
    const nav = document.querySelector('.nav');
    const github = document.querySelector('.nav-github').getBoundingClientRect();
    return {
      overflow: document.documentElement.scrollWidth - window.innerWidth,
      navOverflow: nav.scrollWidth - nav.clientWidth,
      githubRight: github.right,
      viewport: window.innerWidth,
      columns: getComputedStyle(document.querySelector('.tool-grid')).gridTemplateColumns.split(' ').length,
      heroWidth: document.querySelector('.hero').getBoundingClientRect().width,
    };
  });
  check('mobile layout fits without horizontal overflow',
    mobile.overflow === 0 && mobile.navOverflow === 0 && mobile.columns === 1
    && mobile.heroWidth <= 390);
  check('mobile navigation keeps GitHub visible',
    mobile.githubRight <= mobile.viewport - 10, `${Math.round(mobile.githubRight)}px of ${mobile.viewport}px`);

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
