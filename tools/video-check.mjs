#!/usr/bin/env node
// Deterministic animation/video export checks (phase A7).
//
// The browser drives the real export path: a 3 s clip exports as a PNG
// sequence ZIP, a Play simulation export matches the editor Play frame at the
// same simulated time, and WebCodecs WebM and H.264 MP4 are produced (or the
// external ffmpeg path is verified) when the platform supports it. The dialog
// controls (including the default-on aspect ratio lock) are exercised
// directly and an external-encode tool smoke test unpacks the ZIP.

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
  assert(clipExport.acceleration === 'webgl2' && still.acceleration === 'webgl2',
    `animated and still exports use the retained WebGL2 path (${clipExport.acceleration}/${still.acceleration})`);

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
      acceleration: encoded.acceleration,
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

  // --- WebCodecs MP4 (H.264) ------------------------------------------------
  const mp4Support = await page.evaluate(() => window.__scene3d.videoSupport('mp4'));
  let mp4 = null;
  if (mp4Support) {
    const encoded = await page.evaluate(async () => {
      const editor = window.__scene3d;
      const started = performance.now();
      const result = await editor.exportImage({
        format: 'mp4',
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
    writeFileSync(join(OUT, 'clip.mp4'), bytes);
    const buffer = Buffer.from(bytes);
    assert(bytes.length > 1000, `MP4 has bytes (${bytes.length})`);
    assert(buffer.subarray(4, 8).toString('ascii') === 'ftyp', 'MP4 starts with an ftyp box');
    assert(buffer.indexOf(Buffer.from('moov')) > 0 && buffer.indexOf(Buffer.from('mdat')) > 0,
      'MP4 contains moov and mdat boxes');
    assert(encoded.format === 'mp4' && encoded.mime === 'video/mp4'
      && /\.mp4$/.test(encoded.fileName || '') && /avc1/i.test(encoded.codec || ''),
    `MP4 result metadata ${JSON.stringify({ format: encoded.format, mime: encoded.mime, codec: encoded.codec, fileName: encoded.fileName })}`);
    const metadata = await page.evaluate(async (base64) => {
      const binary = atob(base64);
      const buffer = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) buffer[i] = binary.charCodeAt(i);
      const blob = new Blob([buffer], { type: 'video/mp4' });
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
      `MP4 decodes as 128x72 (${JSON.stringify(metadata)})`);
    assert(metadata.duration == null || (metadata.duration > 2.5 && metadata.duration < 3.5),
      `MP4 duration ~3 s (${metadata.duration})`);
    const decodedFrame = await page.evaluate(async (base64) => {
      const binary = atob(base64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      const url = URL.createObjectURL(new Blob([bytes], { type: 'video/mp4' }));
      const video = document.createElement('video');
      video.muted = true;
      video.preload = 'auto';
      video.src = url;
      try {
        await new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('metadata timeout')), 5000);
          video.addEventListener('loadedmetadata', () => { clearTimeout(timer); resolve(); }, { once: true });
          video.addEventListener('error', () => { clearTimeout(timer); reject(new Error(video.error?.message || 'video decode error')); }, { once: true });
        });
        video.currentTime = 1.5;
        await new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('seek timeout')), 5000);
          video.addEventListener('seeked', () => { clearTimeout(timer); resolve(); }, { once: true });
        });
        const canvas = document.createElement('canvas');
        canvas.width = 128;
        canvas.height = 72;
        const context = canvas.getContext('2d');
        context.drawImage(video, 0, 0, 128, 72);
        const data = context.getImageData(0, 0, 128, 72).data;
        let lit = 0;
        for (let i = 0; i < data.length; i += 4) {
          if (data[i] + data[i + 1] + data[i + 2] > 20) lit += 1;
        }
        return { lit, ready: video.readyState };
      } catch (error) {
        return { error: error.message };
      } finally {
        URL.revokeObjectURL(url);
      }
    }, encoded.dataUrl.split(',')[1]);
    assert(decodedFrame.lit > 1000, `MP4 decodes a visible frame (${JSON.stringify(decodedFrame)})`);
    mp4 = {
      codec: encoded.codec,
      bytes: bytes.length,
      frames: encoded.frames,
      wallMs: encoded.wallMs,
      acceleration: encoded.acceleration,
      metadata,
      decodedLit: decodedFrame.lit,
    };
  } else {
    const external = await page.evaluate(async () => {
      try {
        await window.__scene3d.exportImage({
          format: 'mp4', source: 'camera', style: 'editor', width: 128, height: 72,
          motion: 'clip:clipA', rangeStart: 0, rangeEnd: 1, fps: 10,
        });
        return { threw: false, message: '' };
      } catch (error) {
        return { threw: true, message: String(error.message || error) };
      }
    });
    assert(external.threw && /tools\/video-encode\.mjs/.test(external.message),
      `unsupported MP4 points to external encoder (${external.message})`);
    mp4 = { supported: false, message: external.message };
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
    const width = document.getElementById('export-width');
    const height = document.getElementById('export-height');
    const lock = document.getElementById('export-aspect-lock');
    const formatOptions = [...document.getElementById('export-format').options].map((option) => option.value);
    const initial = { width: Number(width.value), height: Number(height.value), pressed: lock.getAttribute('aria-pressed') };
    const lockRect = lock.getBoundingClientRect();
    const heightRect = height.getBoundingClientRect();
    width.value = '640';
    width.dispatchEvent(new Event('input', { bubbles: true }));
    const lockedEdit = { width: Number(width.value), height: Number(height.value) };
    lock.click();
    const unlockedPressed = lock.getAttribute('aria-pressed');
    height.value = '180';
    height.dispatchEvent(new Event('input', { bubbles: true }));
    const unlockedEdit = { width: Number(width.value), height: Number(height.value) };
    lock.click();
    const relockedPressed = lock.getAttribute('aria-pressed');
    width.value = '800';
    width.dispatchEvent(new Event('input', { bubbles: true }));
    const relockedEdit = { width: Number(width.value), height: Number(height.value) };
    await new Promise((resolve) => requestAnimationFrame(resolve));
    return {
      motionRow: !document.getElementById('export-motion-row').hidden,
      rangeRow: !document.getElementById('export-range-row').hidden,
      fpsRow: !document.getElementById('export-fps-row').hidden,
      qualityHidden: document.getElementById('export-quality-row').hidden,
      options,
      formatOptions,
      motionValue: motion.value,
      defaultEnd: end.value,
      meta: document.getElementById('export-meta').textContent,
      aspect: {
        initial,
        lockedEdit,
        unlockedPressed,
        unlockedEdit,
        relockedPressed,
        relockedEdit,
        rightOfHeight: lockRect.left >= heightRect.right - 1,
      },
    };
  });
  assert(dialog.motionRow && dialog.rangeRow && dialog.fpsRow, 'animated format shows motion/range/FPS rows');
  assert(dialog.formatOptions.includes('mp4') && dialog.formatOptions.includes('webm'),
    `export format list includes MP4 (${dialog.formatOptions.join(',')})`);
  const aspect = dialog.aspect;
  assert(aspect.initial.pressed === 'true' && aspect.rightOfHeight,
    `aspect lock defaults on and sits right of the size fields (${JSON.stringify(aspect)})`);
  assert(aspect.lockedEdit.width === 640
    && Math.abs(aspect.lockedEdit.height - Math.round(640 * aspect.initial.height / aspect.initial.width)) <= 1,
  `editing width updates height while locked (${JSON.stringify(aspect.lockedEdit)})`);
  assert(aspect.unlockedPressed === 'false'
    && aspect.unlockedEdit.width === 640 && aspect.unlockedEdit.height === 180,
  `unlocking leaves the other dimension untouched (${JSON.stringify(aspect)})`);
  assert(aspect.relockedPressed === 'true'
    && Math.abs(aspect.relockedEdit.height - Math.round(800 * 180 / 640)) <= 1,
  `re-locking follows the edited pair (${JSON.stringify(aspect)})`);
  assert(dialog.qualityHidden, 'animated format hides the still quality control');
  assert(dialog.options.includes('play') && dialog.options.includes('clip:clipA'),
    `motion options ${dialog.options.join(',')}`);
  assert(/16 frames/.test(dialog.meta) && /8 fps/.test(dialog.meta),
    `dialog frame estimate ${dialog.meta}`);
  await page.screenshot({ path: join(OUT, 'export-dialog.png'), timeout: 20_000 });

  // --- camera animation inside animated exports -----------------------------
  // A camera clip is offered in the Motion select, defaults as the motion for a
  // Camera-source export, and drives the frame camera for every frame of a PNG
  // sequence and a real WebCodecs video file.
  const cameraClipSetup = await page.evaluate(async () => {
    const editor = window.__scene3d;
    document.getElementById('export-close').click();
    editor.select('camera');
    editor.setViewMode('camera');
    const clip = editor.createCameraAnimation({
      name: 'Camera Sweep', cameraId: 'camera', duration: 1, loop: false, capturePose: false,
    });
    editor.setCameraAnimationKey({ clipId: clip.id, property: 'position', time: 0, value: [260, 180, -320] });
    editor.setCameraAnimationKey({ clipId: clip.id, property: 'position', time: 1, value: [-180, 150, -250] });
    editor.setCameraAnimationKey({ clipId: clip.id, property: 'target', time: 0, value: [0, 20, 0] });
    editor.setCameraAnimationKey({ clipId: clip.id, property: 'target', time: 1, value: [0, 20, 0] });
    document.getElementById('export-open').click();
    const format = document.getElementById('export-format');
    format.value = 'png-sequence';
    format.dispatchEvent(new Event('change', { bubbles: true }));
    const motion = document.getElementById('export-motion');
    return {
      clipId: clip.id,
      source: document.getElementById('export-source').value,
      options: [...motion.options].map((option) => option.value),
      motionValue: motion.value,
      rangeEnd: document.getElementById('export-range-end').value,
    };
  });
  assert(cameraClipSetup.options.includes(`camera:${cameraClipSetup.clipId}`),
    `camera clip is listed in export motion options (${cameraClipSetup.options.join(',')})`);
  assert(cameraClipSetup.source === 'camera'
    && cameraClipSetup.motionValue === `camera:${cameraClipSetup.clipId}`
    && Number(cameraClipSetup.rangeEnd) === 1,
  `camera-mode export defaults to the camera clip and its duration (${JSON.stringify(cameraClipSetup)})`);

  const cameraExport = await page.evaluate(async (clipId) => {
    const editor = window.__scene3d;
    document.getElementById('export-close').click();
    const result = await editor.exportImage({
      format: 'png-sequence',
      source: 'camera',
      style: 'editor',
      width: 160,
      height: 90,
      background: 'viewport',
      motion: `camera:${clipId}`,
      rangeStart: 0,
      rangeEnd: 1,
      fps: 5,
    });
    return {
      dataUrl: result.dataUrl,
      frames: result.frames,
      motion: result.motion,
      cameraClipId: result.cameraClipId,
      acceleration: result.acceleration,
    };
  }, cameraClipSetup.clipId);
  const cameraEntries = unzipSync(new Uint8Array(decodeDataUrl(cameraExport.dataUrl)));
  const cameraFrameNames = Object.keys(cameraEntries).filter((name) => name.endsWith('.png')).sort();
  const cameraFrames = cameraFrameNames.map((name) => decodePNG(Buffer.from(cameraEntries[name])));
  const cameraMotionDiff = compareImages(cameraFrames[0], cameraFrames[cameraFrames.length - 1]);
  assert(cameraExport.frames === 5 && cameraFrameNames.length === 5,
    `camera clip exports 5 frames (${cameraExport.frames})`);
  assert(cameraExport.motion === `camera:${cameraClipSetup.clipId}`
    && cameraExport.cameraClipId === cameraClipSetup.clipId,
  `camera export reports its camera clip (${cameraExport.motion})`);
  assert(cameraMotionDiff.mae > 0.5,
    `camera clip moves the exported frames (MAE ${cameraMotionDiff.mae.toFixed(2)})`);
  const cameraStill = await page.evaluate(async () => {
    const editor = window.__scene3d;
    return editor.exportImage({
      format: 'png', source: 'camera', style: 'editor', width: 160, height: 90, background: 'viewport',
    });
  });
  const cameraFirstDiff = compareImages(decodePNG(decodeDataUrl(cameraStill.dataUrl)), cameraFrames[0]);
  assert(cameraFirstDiff.mae < 0.5,
    `camera clip frame 0 matches the authored camera still (MAE ${cameraFirstDiff.mae.toFixed(3)})`);

  // An object clip with a camera source also keeps the selected camera clip so
  // authored camera motion is not dropped when exporting a character clip.
  const comboExport = await page.evaluate(async () => {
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
      rangeEnd: 1,
      fps: 5,
    });
    return { cameraClipId: result.cameraClipId, motion: result.motion, frames: result.frames };
  });
  assert(comboExport.cameraClipId === cameraClipSetup.clipId && comboExport.motion === 'clip:clipA',
    `object-clip export layers the active camera clip (${JSON.stringify(comboExport)})`);

  let cameraWebm = null;
  if (videoSupport) {
    const encodedCamera = await page.evaluate(async (clipId) => {
      const editor = window.__scene3d;
      const result = await editor.exportImage({
        format: 'webm',
        source: 'camera',
        style: 'editor',
        width: 128,
        height: 72,
        background: 'black',
        motion: `camera:${clipId}`,
        rangeStart: 0,
        rangeEnd: 1,
        fps: 10,
      });
      return {
        dataUrl: result.dataUrl,
        bytes: result.bytes,
        frames: result.frames,
        motion: result.motion,
        cameraClipId: result.cameraClipId,
        codec: result.codec,
      };
    }, cameraClipSetup.clipId);
    const cameraWebmBytes = decodeDataUrl(encodedCamera.dataUrl);
    writeFileSync(join(OUT, 'camera-clip.webm'), cameraWebmBytes);
    const decodedCamera = await page.evaluate(async (base64) => {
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
          video.addEventListener('loadeddata', () => { clearTimeout(timer); resolve(); }, { once: true });
          video.addEventListener('error', () => { clearTimeout(timer); reject(new Error('video decode error')); }, { once: true });
        });
        const canvas = document.createElement('canvas');
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
        const context = canvas.getContext('2d');
        const grab = async (time) => {
          video.currentTime = time;
          await new Promise((resolve) => video.addEventListener('seeked', resolve, { once: true }));
          context.drawImage(video, 0, 0);
          return context.getImageData(0, 0, canvas.width, canvas.height).data;
        };
        const first = await grab(0);
        const last = await grab(0.8);
        let absolute = 0;
        let count = 0;
        for (let index = 0; index < first.length; index += 4) {
          absolute += Math.abs(first[index] - last[index])
            + Math.abs(first[index + 1] - last[index + 1])
            + Math.abs(first[index + 2] - last[index + 2]);
          count += 3;
        }
        return {
          width: video.videoWidth,
          height: video.videoHeight,
          duration: Number.isFinite(video.duration) ? video.duration : null,
          mae: count ? absolute / count : 0,
        };
      } catch (error) {
        return { error: error.message };
      } finally {
        URL.revokeObjectURL(url);
      }
    }, encodedCamera.dataUrl.split(',')[1]);
    assert(encodedCamera.motion === `camera:${cameraClipSetup.clipId}`
      && encodedCamera.cameraClipId === cameraClipSetup.clipId
      && cameraWebmBytes.length > 1000,
    `camera clip exports a WebM video (${encodedCamera.bytes} bytes)`);
    assert(!decodedCamera.error && decodedCamera.width === 128 && decodedCamera.height === 72
      && decodedCamera.mae > 0.5,
    `decoded WebM frames show camera motion (MAE ${Number(decodedCamera.mae || 0).toFixed(2)}, ${decodedCamera.error || 'ok'})`);
    cameraWebm = { ...encodedCamera, dataUrl: undefined, decoded: decodedCamera };
  }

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
  const encodeMp4Run = execFileSync(process.execPath, [
    join(root, 'tools', 'video-encode.mjs'),
    join(OUT, 'clip.zip'),
    join(OUT, 'external.mp4'),
    '--fps=10',
  ], { cwd: root, encoding: 'utf8' });
  const encodeMp4Json = JSON.parse(encodeMp4Run.slice(encodeMp4Run.indexOf('{')));
  assert(encodeMp4Json.frames === 30
    && (encodeMp4Json.ok || (Array.isArray(encodeMp4Json.command)
      && encodeMp4Json.command.join(' ').includes('libx264'))),
  `external MP4 encoder uses H.264 (${JSON.stringify(encodeMp4Json)})`);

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
    mp4,
    camera: {
      clipId: cameraClipSetup.clipId,
      frames: cameraExport.frames,
      motionMae: Number(cameraMotionDiff.mae.toFixed(3)),
      stillMae: Number(cameraFirstDiff.mae.toFixed(4)),
      comboClipId: comboExport.cameraClipId,
      webm: cameraWebm ? { bytes: cameraWebm.bytes, frames: cameraWebm.frames, codec: cameraWebm.codec, decoded: cameraWebm.decoded } : null,
    },
    acceleration: { clip: clipExport.acceleration, still: still.acceleration },
    external: encodeJson,
    externalMp4: encodeMp4Json,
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
