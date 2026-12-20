#!/usr/bin/env node
// Minimal voxel import checks (phase A8).
//
// Node checks the image -> palette volume conversion, face-culled mesh, grid
// raycast and voxel-grid collision (runtime game and the Lili physics plugin).
// The browser drives the real editor Voxel import button path, round-trips the
// scene JSON, compares CPU and retained WebGL2 rendering, clicks the voxel in
// both modes, and lands a test actor on the voxel collider in Play.

import puppeteer from 'puppeteer';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import {
  createGameCore,
  createEntityList,
  createLevelLoader,
} from 'lilis-engine';
import {
  voxelFromImageData,
  voxelMesh,
  voxelRaycast,
  volumeSize,
} from '../engine/src/voxel.js';
import { createSceneDocument } from '../engine/src/scene-schema.js';
import { createGame } from '../runtime/game.js';
import {
  createSetpieceLevels,
  createSetpiecePhysicsPlugin,
} from '../integrations/lilis/index.js';
import { encodePNG } from '../engine/src/png.js';
import { decodePNG } from '../engine/src/png-decode.js';
import * as M4 from '../engine/src/mat4.js';

const failures = [];
const assert = (condition, message) => {
  if (!condition) failures.push(message);
};
const near = (a, b, tolerance = 0.05) => Math.abs(a - b) <= tolerance;

const OUT = 'out/voxel-check';
await mkdir(OUT, { recursive: true });

// Pixel-art railing fixture: 16 x 12, wood posts and rails with transparent
// cut-outs, plus a solid centre post so the viewport centre picks it.
const WIDTH = 16;
const HEIGHT = 12;
const WOOD = [176, 106, 59, 255];
const DARK = [107, 61, 34, 255];
const pixels = new Uint8ClampedArray(WIDTH * HEIGHT * 4);
let opaquePixels = 0;
for (let py = 0; py < HEIGHT; py++) {
  for (let px = 0; px < WIDTH; px++) {
    const topRail = py <= 2;
    const bottomRail = py >= 10;
    const post = px <= 1 || px >= 14;
    const centrePost = px >= 6 && px <= 9;
    if (!(topRail || bottomRail || post || centrePost)) continue;
    const colour = bottomRail && !post && !centrePost ? DARK : WOOD;
    const offset = (py * WIDTH + px) * 4;
    pixels.set(colour, offset);
    opaquePixels += 1;
  }
}
const pngBytes = encodePNG(pixels, WIDTH, HEIGHT);
await writeFile(join(OUT, 'railing.png'), pngBytes);

// --- Node: import, mesh face culling, raycast ------------------------------
const volume = voxelFromImageData({
  width: WIDTH, height: HEIGHT, data: pixels,
}, { depth: 3, cellSize: 1, alphaThreshold: 128, faces: { bottom: '#222222' } });
assert(volume.dimensions[0] === WIDTH && volume.dimensions[1] === HEIGHT && volume.dimensions[2] === 3,
  `volume dimensions ${volume.dimensions.join('x')}`);
assert(volume.cells.length === opaquePixels * 3,
  `cells extruded through depth (${volume.cells.length} vs ${opaquePixels * 3})`);
assert(volume.palette.length === 2, `palette has two colours (${volume.palette.length})`);
assert(volume.faces?.bottom === '#222222', 'per-face override stored');

const mesh = voxelMesh(volume);
assert(mesh.faces > 0, 'voxel mesh has faces');
assert(mesh.faces < volume.cells.length * 6,
  `face culling removed interior faces (${mesh.faces} vs ${volume.cells.length * 6})`);
assert(mesh.vertexCount === mesh.faces * 6, `two triangles per face (${mesh.vertexCount})`);
assert(mesh.triangleCount === mesh.faces * 2, `triangle count ${mesh.triangleCount}`);
for (let index = 0; index < mesh.normals.length; index += 3) {
  if (mesh.normals[index + 1] === -1) {
    const vertex = index / 3;
    const colour = [mesh.colors[vertex * 4], mesh.colors[vertex * 4 + 1], mesh.colors[vertex * 4 + 2]];
    if (Math.abs(colour[0] - 0x22 / 255) > 1e-3 || Math.abs(colour[1] - 0x22 / 255) > 1e-3) {
      failures.push('bottom face override colour');
      break;
    }
  }
}

const hitFront = voxelRaycast(volume, [0, 0, 100], [0, 0, -1]);
assert(hitFront?.hit === true, 'ray from front hits the voxel grid');
assert(hitFront?.cell[2] === 2, `front hit is in the front layer (${hitFront?.cell?.[2]})`);
assert(hitFront?.normal[2] === 1, `front hit normal +Z (${hitFront?.normal})`);
assert(near(hitFront?.distance, 100 - 1.5, 1e-3), `front hit distance ${hitFront?.distance}`);
const hitTop = voxelRaycast(volume, [0, 100, 0], [0, -1, 0]);
assert(hitTop?.hit === true && hitTop.normal[1] === 1, 'ray from above returns top normal');
const gapHit = voxelRaycast(volume, [-3.5, -0.5, 100], [0, 0, -1]);
assert(gapHit === null, 'ray through a transparent gap misses');

// --- Node: voxel-grid collision in runtime game and Lili physics -----------
const sceneDoc = createSceneDocument({
  name: 'Voxel collision probe',
  objects: [
    {
      id: 'railing',
      name: 'Railing',
      kind: 'voxel',
      matrix: M4.translate(0, 6, 0),
      voxel: volume,
      size: volumeSize(volume),
      level: 'main',
    },
    {
      id: 'actor',
      name: 'Actor',
      kind: 'shape',
      matrix: M4.translate(0, 30, 0),
      plane: { size: [8, 8], fill: '#ff9f43' },
      size: [8, 8],
      level: 'main',
    },
  ],
  colliders: [{
    id: 'railing-collider',
    name: 'Railing grid',
    shape: 'voxel-grid',
    objectId: 'railing',
    voxelObjectId: 'railing',
    position: [0, 0, 0],
    size: [1, 1, 1],
    static: true,
    level: 'main',
  }],
  play: {
    playerObjectId: 'actor',
    startLevel: 'main',
    levels: ['main'],
    fixedStep: 1 / 60,
    gravity: [0, -1800, 0],
    seed: 4,
    actors: [{
      id: 'actor1',
      name: 'Actor',
      objectId: 'actor',
      controller: 'character',
      spawn: [0, 30, 0],
      width: 8,
      height: 8,
      depth: 8,
      speed: 0,
      jumpSpeed: 400,
      level: 'main',
    }],
  },
});
const game = createGame({ scene: sceneDoc });
for (let index = 0; index < 180; index++) game.stepFixed();
assert(near(game.player.y, 16, 0.1), `runtime game lands on voxel top (y=${game.player.y})`);
assert(game.player.grounded === true, 'runtime game sets grounded on voxel top');

const levels = createSetpieceLevels(sceneDoc);
const entities = createEntityList();
entities.addChild(levels.player);
const loader = createLevelLoader(entities, levels.levels, {
  defaultLevel: levels.startLevel,
  player: levels.player,
});
const core = createGameCore({ plugins: [] });
const physics = createSetpiecePhysicsPlugin(entities, {
  gravity: sceneDoc.play.gravity,
  groundY: 0,
  fixedStep: sceneDoc.play.fixedStep,
});
core.addPlugin(loader);
core.addPlugin(physics);
await core.mount();
for (let index = 0; index < 180; index++) {
  physics.tick({ delta: 1000 / 60 });
}
assert(near(levels.player.y, 16, 0.1), `Lili physics lands on voxel top (y=${levels.player.y})`);
assert(levels.player.grounded === true, 'Lili physics sets grounded on voxel top');
await core.unmount();

// --- Browser: Voxel button import, round trip, render, pick, collide -------
const root = process.cwd();
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};
function ssimMae(a, b) {
  const width = Math.min(a.width, b.width);
  const height = Math.min(a.height, b.height);
  let absolute = 0;
  let total = 0;
  let ssimSum = 0;
  let blocks = 0;
  const block = 16;
  const luma = (image, x, y) => {
    const offset = (y * image.width + x) * 4;
    return 0.2126 * image.data[offset] + 0.7152 * image.data[offset + 1] + 0.0722 * image.data[offset + 2];
  };
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const offsetA = (y * a.width + x) * 4;
      const offsetB = (y * b.width + x) * 4;
      for (let channel = 0; channel < 4; channel++) {
        absolute += Math.abs(a.data[offsetA + channel] - b.data[offsetB + channel]);
        total += 1;
      }
    }
  }
  const c1 = (0.01 * 255) ** 2;
  const c2 = (0.03 * 255) ** 2;
  for (let by = 0; by + block <= height; by += block) {
    for (let bx = 0; bx + block <= width; bx += block) {
      let ma = 0;
      let mb = 0;
      const va = [];
      const vb = [];
      for (let y = by; y < by + block; y++) {
        for (let x = bx; x < bx + block; x++) {
          const la = luma(a, x, y);
          const lb = luma(b, x, y);
          va.push(la);
          vb.push(lb);
          ma += la;
          mb += lb;
        }
      }
      const count = block * block;
      ma /= count;
      mb /= count;
      let sa = 0;
      let sb = 0;
      let cov = 0;
      for (let index = 0; index < count; index++) {
        const da = va[index] - ma;
        const db = vb[index] - mb;
        sa += da * da;
        sb += db * db;
        cov += da * db;
      }
      sa /= count;
      sb /= count;
      cov /= count;
      ssimSum += ((2 * ma * mb + c1) * (2 * cov + c2))
        / ((ma * ma + mb * mb + c1) * (sa + sb + c2));
      blocks += 1;
    }
  }
  return { ssim: blocks ? ssimSum / blocks : 0, mae: absolute / total };
}

const browser = await puppeteer.launch({
  headless: true,
  protocolTimeout: 60_000,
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
    if (url.hostname !== 'viewer.local') return request.abort();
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
  await page.goto('http://viewer.local/app/scene.html', { waitUntil: 'load', timeout: 30_000 });
  await page.waitForFunction('window.__sceneReady === true || window.__viewerError', { timeout: 30_000 });
  await page.evaluate(async () => {
    const editor = window.__scene3d;
    await editor.setRenderStyleMode('editor');
    for (const object of editor.measure().objects) editor.remove(object.id);
    editor.setRendererMode('cpu');
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  const addOptions = await page.$$eval('#source option', (options) => options.map((option) => option.value));
  assert(addOptions.includes('image:file') && addOptions.includes('voxel:file') && addOptions.includes('voxel:blank'),
    `sidebar add dropdown exposes image and voxel options (${addOptions.join(',')})`);
  assert(await page.$('#add-image') === null && await page.$('#add-voxel') === null,
    'sidebar has no redundant image/voxel buttons');
  const input = await page.$('#voxel-file');
  await input.uploadFile(join(root, OUT, 'railing.png'));
  await page.waitForFunction(
    'window.__scene3d.measure().objects.some((object) => object.kind === "voxel")',
    { timeout: 10_000 },
  );
  const imported = await page.evaluate(async () => {
    const editor = window.__scene3d;
    const measured = editor.measure();
    const object = measured.objects.find((entry) => entry.kind === 'voxel');
    const doc = await editor.sceneJSON({ allAssets: true });
    editor.select(null);
    return { object, doc };
  });
  const voxelObject = imported.object;
  assert(voxelObject.voxel.dimensions.join('x') === `${WIDTH}x${HEIGHT}x4`,
    `imported voxel dimensions ${voxelObject.voxel.dimensions.join('x')}`);
  assert(voxelObject.voxel.cells === opaquePixels * 4, 'imported voxel cell count');
  assert(voxelObject.voxel.faces < voxelObject.voxel.cells * 6, 'imported voxel mesh is face-culled');
  assert(voxelObject.voxel.vertices === voxelObject.voxel.faces * 6, 'voxel mesh is triangle list');
  const saved = imported.doc.objects.find((entry) => entry.kind === 'voxel');
  assert(Boolean(saved?.voxel?.cells?.length), 'voxel volume serializes in scene.json');
  assert(!('mesh' in saved) && !('voxelMesh' in saved), 'derived mesh is not serialized');

  const roundTrip = await page.evaluate(async (doc) => {
    const editor = window.__scene3d;
    await editor.applySceneJSON(doc);
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const object = editor.measure().objects.find((entry) => entry.kind === 'voxel');
    return object;
  }, imported.doc);
  assert(roundTrip?.voxel?.cells === opaquePixels * 4, 'voxel survives save/load round trip');
  assert(roundTrip?.voxel?.faces === voxelObject.voxel.faces, 'voxel mesh rebuilds identically');

  // Capture CPU and retained WebGL2 frames from the canvases inside one frame.
  const clip = await page.evaluate(() => {
    const view = document.getElementById('view');
    return { width: view.width, height: view.height, id: 'x' };
  });
  const capture = async (name, mode) => {
    const dataUrl = await page.evaluate(async (expectedMode) => {
      const editor = window.__scene3d;
      const object = editor.measure().objects.find((entry) => entry.kind === 'voxel');
      editor.setTransform(object.id, {
        position: object.transform.position,
        rotation: object.transform.rotation,
        scale: object.transform.scale,
      });
      return new Promise((resolve) => requestAnimationFrame(() => {
        const view = document.getElementById('view');
        const shot = document.createElement('canvas');
        shot.width = view.width;
        shot.height = view.height;
        const context = shot.getContext('2d');
        context.drawImage(view, 0, 0);
        if (expectedMode === 'webgl2') {
          context.drawImage(document.getElementById('gl-view'), 0, 0);
          const overlay = document.getElementById('overlay-view');
          if (overlay && !overlay.hidden) context.drawImage(overlay, 0, 0);
        }
        resolve(shot.toDataURL('image/png'));
      }));
    }, mode);
    const bytes = Buffer.from(dataUrl.split(',')[1], 'base64');
    await writeFile(join(OUT, name), bytes);
    return decodePNG(bytes);
  };
  const waitMode = async (mode) => {
    await page.evaluate((next) => window.__scene3d.setRendererMode(next), mode);
    await page.waitForFunction((expected) => {
      const measured = window.__scene3d.measure();
      if (measured.renderer?.effective !== expected) return false;
      return expected === 'cpu' || measured.render?.retained === true;
    }, { timeout: 20_000 }, mode);
    await new Promise((resolve) => setTimeout(resolve, 100));
  };
  await waitMode('cpu');
  const cpuImage = await capture('voxel-cpu.png', 'cpu');
  await waitMode('webgl2');
  const glImage = await capture('voxel-webgl2.png', 'webgl2');
  const parity = ssimMae(cpuImage, glImage);
  assert(parity.ssim > 0.95, `CPU/WebGL2 voxel SSIM ${parity.ssim.toFixed(4)}`);
  assert(parity.mae < 8, `CPU/WebGL2 voxel MAE ${parity.mae.toFixed(2)}`);

  // Grid raycast API and actual click picking in both backends.
  const rays = await page.evaluate((id) => {
    const editor = window.__scene3d;
    const object = editor.measure().objects.find((entry) => entry.id === id);
    const position = object.transform.position;
    const hit = editor.raycastVoxel(
      id,
      [position[0], position[1], position[2] + 100],
      [0, 0, -1],
    );
    const miss = editor.raycastVoxel(
      id,
      [position[0] - 3.5, position[1] - 0.5, position[2] + 100],
      [0, 0, -1],
    );
    return { hit, miss, position };
  }, voxelObject.id);
  assert(rays.hit?.hit === true && rays.hit.cell[2] === 3 && rays.hit.normal[2] === 1,
    'editor grid raycast hits the front voxel layer');
  assert(rays.miss === null, 'editor grid raycast misses a transparent gap');

  const pickAtCenter = async () => page.evaluate(async () => {
    const editor = window.__scene3d;
    editor.select(null);
    const rect = document.getElementById('view').getBoundingClientRect();
    await editor.pickTest(rect.left + rect.width / 2 + 100, rect.top + rect.height / 2 - 100);
    await new Promise((resolve) => requestAnimationFrame(resolve));
    return editor.measure().selected;
  });
  const glPick = await pickAtCenter();
  assert(glPick?.kind === 'object' && glPick.id === voxelObject.id,
    `retained WebGL2 pick selected the voxel (${JSON.stringify(glPick)})`);
  await waitMode('cpu');
  const cpuPick = await pickAtCenter();
  assert(cpuPick?.kind === 'object' && cpuPick.id === voxelObject.id,
    `CPU pixel pick selected the voxel (${JSON.stringify(cpuPick)})`);

  // Play collision through the real editor Play path.
  const collision = await page.evaluate(async (id) => {
    const editor = window.__scene3d;
    const voxel = editor.measure().objects.find((entry) => entry.id === id);
    editor.setCollider(id, { shape: 'voxel-grid' });
    const collider = editor.colliders().colliders.find((entry) => entry.objectId === id);
    const actor = editor.addTestActor();
    editor.setTransform(actor.id, {
      position: [voxel.transform.position[0], 40, voxel.transform.position[2]],
    });
    editor.select(id);
    await new Promise((resolve) => requestAnimationFrame(resolve));
    await editor.play();
    editor.pausePlay();
    editor.playAdvance(120);
    const state = editor.playState();
    editor.stopPlay();
    return { collider, player: state.player };
  }, voxelObject.id);
  assert(collision.collider?.shape === 'voxel-grid' && collision.collider.voxelObjectId === voxelObject.id,
    `voxel-grid collider links its volume (${JSON.stringify(collision.collider)})`);
  assert(near(collision.player.y, 34, 0.2),
    `editor Play actor landed on voxel top (y=${collision.player.y})`);

  await page.evaluate(async (id) => {
    window.__scene3d.select(id);
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  }, voxelObject.id);
  await page.screenshot({ path: join(OUT, 'voxel.png'), timeout: 20_000 });

  report = {
    mesh: {
      dimensions: volume.dimensions,
      palette: volume.palette.length,
      cells: volume.cells.length,
      faces: mesh.faces,
      triangles: mesh.triangleCount,
    },
    collision: { runtimeY: game.player.y, liliY: levels.player.y, editorY: collision.player.y },
    parity: { ssim: Number(parity.ssim.toFixed(4)), mae: Number(parity.mae.toFixed(3)) },
    rays: { hit: rays.hit?.cell || null, miss: rays.miss },
    picks: { gl: glPick, cpu: cpuPick },
    canvas: clip,
  };
  if (errors.length) failures.push(...errors.map((error) => `page error: ${error}`));
} finally {
  await browser.close();
}

if (failures.length) {
  console.error('voxel-check failed:');
  for (const failure of failures) console.error(`  - ${failure}`);
  console.error(JSON.stringify(report, null, 2));
  process.exit(1);
}
console.log(JSON.stringify({ ok: true, ...report }, null, 2));
