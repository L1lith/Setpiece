#!/usr/bin/env node
// Deterministic animation/video export checks (phase A7).
//
// The browser drives the real export path: a 3 s clip exports as a PNG
// sequence ZIP, a Play simulation export matches the editor Play frame at the
// same simulated time, and WebCodecs WebM is produced (or the external
// ffmpeg path is verified) when the platform supports it. The dialog controls
// are exercised directly and an external-encode tool smoke test unpacks the ZIP.

import puppeteer from 'puppeteer';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { readFileSync, writeFileSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { createSceneDocument } from '../engine/src/scene-schema.js';
import { decodePNG } from '../engine/src/png-decode.js';
import { unzipSync } from '../app/vendor/fflate.js';
import * as M4 from '../engine/src/mat4.js';

const failures = [];
const assert = (condition, message) => {
  if (!condition) failures.push(message);
};

function makeScene() {
  return createSceneDocument({
    name: 'Video Probe',
    camera: {
      matrix: M4.invert(M4.lookAt([260, 180, -320], [0, 20, 0], [0, 1, 0])),
      lens: 'perspective',
      fov: 45,
      resolution: [320, 180],
    },
    objects: [
      {
        id: 'actor',
        name: 'Actor',
        kind: 'shape',
        matrix: M4.translate(0, 20, 0),
        plane: { size: [24, 44], fill: '#ff9f43' },
        size: [24, 44],
        level: 'main',
        renderPriority: 1,
      },
      {
        id: 'floor',
        name: 'Floor',
        kind: 'cube',
        matrix: M4.translate(0, -10, 0),
        size: [320, 20, 320],
        materialId: 'material1',
        level: 'main',
      },
    ],
    colliders: [{
      id: 'floor-collider',
      shape: 'box',
      objectId: 'floor',
      position: [0, 0, 0],
      size: [1, 1, 1],
      static: true,
    }],
    materials: [{
      id: 'material1',
      name: 'Checker',
      kind: 'checker',
      preset: 'checker',
      tileSize: 80,
      rotation: 0,
      colorA: '#5b8cff',
      colorB: '#1b2430',
      accent: '#ffb347',
    }],
    animations: [
      {
        id: 'clipA',
        name: 'Move',
        duration: 3,
        loop: false,
        tracks: [
          {
            target: 'actor',
            property: 'position',
            keys: [{ time: 0, value: [0, 0, 0] }, { time: 3, value: [60, 0, 0] }],
          },
          {
            target: 'actor',
            property: 'opacity',
            keys: [{ time: 0, value: 1 }, { time: 3, value: 0.75 }],
          },
        ],
      },
      {
        id: 'idle',
        name: 'Idle',
        duration: 1,
        loop: true,
        tracks: [{
          target: 'actor',
          property: 'position',
          keys: [{ time: 0, value: [0, 0, 0] }, { time: 1, value: [0, 4, 0] }],
        }],
      },
      {
        id: 'walk',
        name: 'Walk',
        duration: 0.5,
        loop: true,
        tracks: [{
          target: 'actor',
          property: 'position',
          keys: [{ time: 0, value: [0, 0, 0] }, { time: 0.5, value: [0, 6, 0] }],
        }],
      },
    ],
    stateMachines: [{
      id: 'actor-states',
      objectId: 'actor',
      defaultState: 'idle',
      parameters: [{ name: 'speed', type: 'number', default: 0 }],
      states: [
        { name: 'idle', clip: 'idle', speed: 1, loop: true },
        { name: 'walk', clip: 'walk', speed: 1, loop: true },
      ],
      transitions: [
        { from: 'idle', to: 'walk', conditions: [{ parameter: 'speed', op: '>', value: 1 }], blend: 0.1 },
        { from: 'walk', to: 'idle', conditions: [{ parameter: 'speed', op: '<=', value: 1 }], blend: 0.1 },
      ],
    }],
    play: {
      playerObjectId: 'actor',
      startLevel: 'main',
      levels: ['main'],
      fixedStep: 1 / 60,
      gravity: [0, -1800, 0],
      seed: 5,
      actors: [{
        id: 'actor1',
        name: 'Actor',
        objectId: 'actor',
        controller: 'character',
        spawn: [0, 20, 0],
        width: 24,
        height: 44,
        depth: 24,
        speed: 120,
        jumpSpeed: 560,
        level: 'main',
      }],
    },
  });
}

const sceneDoc = makeScene();
const OUT = 'out/video-check';
await rm(OUT, { recursive: true, force: true });
await mkdir(OUT, { recursive: true });

const root = process.cwd();
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

function decodeDataUrl(dataUrl) {
  const comma = dataUrl.indexOf(',');
  return Buffer.from(dataUrl.slice(comma + 1), 'base64');
}

function compareImages(a, b, maskB = false) {
  const width = Math.min(a.width, b.width);
  const height = Math.min(a.height, b.height);
  let count = 0;
  let absolute = 0;
  let over48 = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const offset = (y * width + x) * 4;
      if (maskB && b.data[offset + 3] < 250) continue;
      count += 1;
      let maxDelta = 0;
      for (let channel = 0; channel < 3; channel++) {
        const delta = Math.abs(a.data[offset + channel] - b.data[offset + channel]);
        absolute += delta;
        if (delta > maxDelta) maxDelta = delta;
      }
      if (maxDelta > 48) over48 += 1;
    }
  }
  return {
    count,
    mae: count ? absolute / (count * 3) : 255,
    over48: count ? over48 / count : 1,
  };
}

const browser = await puppeteer.launch({
  headless: true,
  protocolTimeout: 90_000,
  args: [
    '--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu-sandbox',
    '--enable-unsafe-swiftshader', '--no-proxy-server', '--force-color-profile=srgb',
  ],
});
let report = {};
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 800 });
  const errors = [];
  page.on('pageerror', (error) => errors.push(String(error?.stack || error)));
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
  await page.evaluateOnNewDocument(() => { window.__SETPIECE_HEADLESS__ = true; });
  await page.setRequestInterception(true);
  page.on('request', async (request) => {
    const url = new URL(request.url());
    if (url.hostname !== 'viewer.local' && url.hostname !== 'localhost') return request.abort();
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
  await page.goto('http://localhost/app/scene.html', { waitUntil: 'load', timeout: 30_000 });
  await page.waitForFunction('window.__sceneReady === true || window.__viewerError', { timeout: 30_000 });
  await page.evaluate(async (doc) => {
    const editor = window.__scene3d;
    await editor.setRenderStyleMode('editor');
    await editor.applySceneJSON(doc);
    editor.setRendererMode('cpu');
    editor.select('actor');
    await new Promise((resolve) => setTimeout(resolve, 150));
  }, sceneDoc);

  // --- 3 s clip -> PNG sequence ZIP ----------------------------------------
  const clipExport = await page.evaluate(async () => {
    const editor = window.__scene3d;
    const started = performance.now();
    const result = await editor.exportImage({
      format: 'png-sequence',
      source: 'camera',
      style: 'editor',
      width: 160,
      height: 90,
      background: 'viewport',
      motion: 'clip:clipA',
      rangeStart: 0,
      rangeEnd: 3,
      fps: 10,
    });
    return { ...result, wallMs: performance.now() - started };
  });
  const zipBytes = decodeDataUrl(clipExport.dataUrl);
  writeFileSync(join(OUT, 'clip.zip'), zipBytes);
  const entries = unzipSync(new Uint8Array(zipBytes));
  const frameNames = Object.keys(entries).filter((name) => name.endsWith('.png')).sort();
  assert(clipExport.frames === 30, `3 s clip at 10 fps has 30 frames (${clipExport.frames})`);
  assert(frameNames.length === 30, `ZIP contains 30 PNGs (${frameNames.length})`);
  assert(frameNames[0] === 'frame-0000.png' && frameNames[29] === 'frame-0029.png',
    `frame names ${frameNames[0]} .. ${frameNames[29]}`);
  const firstFrame = decodePNG(Buffer.from(entries['frame-0000.png']));
  const midFrame = decodePNG(Buffer.from(entries['frame-0015.png']));
  const lastFrame = decodePNG(Buffer.from(entries['frame-0029.png']));
  assert(firstFrame.width === 160 && firstFrame.height === 90, 'frame size is 160x90');
  const motionDiff = compareImages(firstFrame, lastFrame);
  assert(motionDiff.mae > 0.5, `frames show animation motion (MAE ${motionDiff.mae.toFixed(2)})`);

  // Frame 0 has zero offset and full opacity, so it must equal the still export
  // compositor at the same camera/size/background.
  const still = await page.evaluate(async () => {
    const editor = window.__scene3d;
    return editor.exportImage({
      format: 'png',
      source: 'camera',
      style: 'editor',
      width: 160,
      height: 90,
      background: 'viewport',
    });
  });
  const stillImage = decodePNG(decodeDataUrl(still.dataUrl));
  const stillDiff = compareImages(stillImage, firstFrame);
  assert(stillDiff.mae < 0.2, `clip frame 0 matches still export (MAE ${stillDiff.mae.toFixed(3)})`);
  assert(midFrame.data.some((value, index) => index % 4 === 3 && value > 0), 'middle frame has pixels');

  // Determinism: the same export reproduces byte-identical frames.
  const clipAgain = await page.evaluate(async () => {
    const editor = window.__scene3d;
    const result = await editor.exportImage({
      format: 'png-sequence',
      source: 'camera',
      style: 'editor',
      width: 160,
      height: 90,
      background: 'viewport',
      motion: 'clip:clipA',
      rangeStart: 0,
      rangeEnd: 3,
      fps: 10,
    });
    return result.dataUrl;
  });
  const againEntries = unzipSync(new Uint8Array(decodeDataUrl(clipAgain)));
  assert(Buffer.compare(Buffer.from(entries['frame-0015.png']), Buffer.from(againEntries['frame-0015.png'])) === 0,
    'repeated export is byte-identical');

  // --- Play export frame matches editor Play at the same simulated time -----
  const playExport = await page.evaluate(async () => {
    const editor = window.__scene3d;
    const result = await editor.exportImage({
      format: 'png-sequence',
      source: 'camera',
      style: 'editor',
      width: 320,
      height: 180,
      background: 'transparent',
      motion: 'play',
      rangeStart: 0,
      rangeEnd: 0.5,
      fps: 10,
      input: ['KeyD'],
    });
    return result.dataUrl;
  });
  const playEntries = unzipSync(new Uint8Array(decodeDataUrl(playExport)));
  const playFrame = decodePNG(Buffer.from(playEntries['frame-0004.png']));
  writeFileSync(join(OUT, 'play-export-frame.png'), Buffer.from(playEntries['frame-0004.png']));

  const editorPlay = await page.evaluate(async () => {
    const editor = window.__scene3d;
    await editor.play();
    editor.pausePlay();
    editor.setPlayInput(['KeyD']);
    editor.playAdvance(24);
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const view = document.getElementById('view');
    const margin = 18;
    const availableW = Math.max(1, view.width - margin * 2);
    const availableH = Math.max(1, view.height - margin * 2);
    const aspect = 320 / 180;
    let width = availableW;
    let height = width / aspect;
    if (height > availableH) {
      height = availableH;
      width = height * aspect;
    }
    const region = {
      x: Math.round((view.width - width) / 2),
      y: Math.round((view.height - height) / 2),
      w: Math.max(1, Math.round(width)),
      h: Math.max(1, Math.round(height)),
    };
    const shot = document.createElement('canvas');
    shot.width = 320;
    shot.height = 180;
    shot.getContext('2d').drawImage(view, region.x, region.y, region.w, region.h, 0, 0, 320, 180);
    const state = editor.playState();
    editor.stopPlay();
    return { dataUrl: shot.toDataURL('image/png'), player: state.player };
  });
  const editorPlayImage = decodePNG(decodeDataUrl(editorPlay.dataUrl));
  writeFileSync(join(OUT, 'editor-play-frame.png'), decodeDataUrl(editorPlay.dataUrl));
  const playDiff = compareImages(editorPlayImage, playFrame, true);
  assert(playDiff.count > 1000, `Play export has opaque artwork (${playDiff.count} px)`);
  assert(playDiff.mae < 18, `Play export vs editor Play MAE ${playDiff.mae.toFixed(2)}`);
  assert(playDiff.over48 < 0.2, `Play export vs editor Play over-48 ${(playDiff.over48 * 100).toFixed(1)}%`);

  // --- WebCodecs WebM -------------------------------------------------------
  const videoSupport = await page.evaluate(() => window.__scene3d.videoSupport());
  let webm = null;
  if (videoSupport) {
    const encoded = await page.evaluate(async () => {
      const editor = window.__scene3d;
      const started = performance.now();
      const result = await editor.exportImage({
        format: 'webm',
        source: 'camera',
        style: 'editor',
        width: 128,
        height: 72,
        background: 'black',
        motion: 'clip:clipA',
        rangeStart: 0,
        rangeEnd: 3,
        fps: 10,
      });
      return { ...result, wallMs: performance.now() - started };
    });
    const bytes = decodeDataUrl(encoded.dataUrl);
    writeFileSync(join(OUT, 'clip.webm'), bytes);
    assert(bytes.length > 1000, `WebM has bytes (${bytes.length})`);
    assert(bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3,
      'WebM starts with EBML magic');
    assert(/vp0?[89]/i.test(encoded.codec || ''), `WebM codec ${encoded.codec}`);
    const metadata = await page.evaluate(async (base64) => {
      const binary = atob(base64);
      const buffer = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) buffer[i] = binary.charCodeAt(i);
      const blob = new Blob([buffer], { type: 'video/webm' });
      const url = URL.createObjectURL(blob);
      const video = document.createElement('video');
      video.muted = true;
      video.src = url;
      try {
        await new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('metadata timeout')), 5000);
          video.addEventListener('loadedmetadata', () => { clearTimeout(timer); resolve(); }, { once: true });
          video.addEventListener('error', () => { clearTimeout(timer); reject(new Error('video decode error')); }, { once: true });
        });
        return {
          width: video.videoWidth,
          height: video.videoHeight,
          duration: Number.isFinite(video.duration) ? video.duration : null,
        };
      } catch (error) {
        return { error: error.message };
      } finally {
        URL.revokeObjectURL(url);
      }
    }, encoded.dataUrl.split(',')[1]);
    assert(metadata.width === 128 && metadata.height === 72,
      `WebM decodes as 128x72 (${JSON.stringify(metadata)})`);
    assert(metadata.duration == null || (metadata.duration > 2.5 && metadata.duration < 3.5),
      `WebM duration ~3 s (${metadata.duration})`);
    webm = {
      codec: encoded.codec,
      bytes: bytes.length,
      frames: encoded.frames,
      wallMs: encoded.wallMs,
      metadata,
    };
  } else {
    const external = await page.evaluate(async () => {
      try {
        await window.__scene3d.exportImage({
          format: 'webm', source: 'camera', style: 'editor', width: 128, height: 72,
          motion: 'clip:clipA', rangeStart: 0, rangeEnd: 1, fps: 10,
        });
        return { threw: false, message: '' };
      } catch (error) {
        return { threw: true, message: String(error.message || error) };
      }
    });
    assert(external.threw && /tools\/video-encode\.mjs/.test(external.message),
      `unsupported WebM points to external encoder (${external.message})`);
    webm = { supported: false, message: external.message };
  }

  // --- exporter dialog controls --------------------------------------------
  const dialog = await page.evaluate(async () => {
    document.getElementById('export-open').click();
    const format = document.getElementById('export-format');
    format.value = 'png-sequence';
    format.dispatchEvent(new Event('change', { bubbles: true }));
    const motion = document.getElementById('export-motion');
    const options = [...motion.options].map((option) => option.value);
    motion.value = 'clip:clipA';
    motion.dispatchEvent(new Event('change', { bubbles: true }));
    const fps = document.getElementById('export-fps');
    fps.value = '8';
    fps.dispatchEvent(new Event('input', { bubbles: true }));
    const start = document.getElementById('export-range-start');
    start.value = '0.5';
    start.dispatchEvent(new Event('input', { bubbles: true }));
    const end = document.getElementById('export-range-end');
    end.value = '2.5';
    end.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise((resolve) => requestAnimationFrame(resolve));
    return {
      motionRow: !document.getElementById('export-motion-row').hidden,
      rangeRow: !document.getElementById('export-range-row').hidden,
      fpsRow: !document.getElementById('export-fps-row').hidden,
      qualityHidden: document.getElementById('export-quality-row').hidden,
      options,
      motionValue: motion.value,
      defaultEnd: end.value,
      meta: document.getElementById('export-meta').textContent,
    };
  });
  assert(dialog.motionRow && dialog.rangeRow && dialog.fpsRow, 'animated format shows motion/range/FPS rows');
  assert(dialog.qualityHidden, 'animated format hides the still quality control');
  assert(dialog.options.includes('play') && dialog.options.includes('clip:clipA'),
    `motion options ${dialog.options.join(',')}`);
  assert(/16 frames/.test(dialog.meta) && /8 fps/.test(dialog.meta),
    `dialog frame estimate ${dialog.meta}`);
  await page.screenshot({ path: join(OUT, 'export-dialog.png'), timeout: 20_000 });

  // --- external encode tool smoke test -------------------------------------
  const encodeRun = execFileSync(process.execPath, [
    join(root, 'tools', 'video-encode.mjs'),
    join(OUT, 'clip.zip'),
    join(OUT, 'external.webm'),
    '--fps=10',
  ], { cwd: root, encoding: 'utf8' });
  const encodeJson = JSON.parse(encodeRun.slice(encodeRun.indexOf('{')));
  assert(encodeJson.frames === 30, `external encoder unpacked 30 frames (${encodeJson.frames})`);
  const unpacked = (await readFile(join(root, 'out', 'video-encode', 'frames', 'frame-0000.png')))
    .length;
  assert(unpacked > 100, 'external encoder wrote frame files');
  if (!encodeJson.ok) {
    assert(/ffmpeg/.test(encodeJson.reason) && Array.isArray(encodeJson.command),
      'external encoder documents ffmpeg command when unavailable');
  }

  report = {
    clip: {
      frames: clipExport.frames,
      zipBytes: zipBytes.length,
      wallMs: Math.round(clipExport.wallMs),
      motionMae: Number(motionDiff.mae.toFixed(3)),
      stillMae: Number(stillDiff.mae.toFixed(4)),
    },
    play: {
      editorPlayer: editorPlay.player,
      frames: 5,
      mae: Number(playDiff.mae.toFixed(3)),
      over48: Number((playDiff.over48 * 100).toFixed(2)),
    },
    webm,
    external: encodeJson,
    dialog,
  };
  if (errors.length) failures.push(...errors.map((error) => `page error: ${error}`));
} finally {
  await browser.close();
}

if (failures.length) {
  console.error('video-check failed:');
  for (const failure of failures) console.error(`  - ${failure}`);
  console.error(JSON.stringify(report, null, 2));
  process.exit(1);
}
console.log(JSON.stringify({ ok: true, ...report }, null, 2));
