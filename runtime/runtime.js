// Retained scene runtime.
//
// One boot path, two backends. Assets are baked once (CPU reference for WebGL2
// and for WebGPU assets the vector path cannot draw yet, GPU compute for
// WebGPU's solid-fill path), then the frame loop only updates uniforms and
// draws retained quads. `?renderer=webgpu` opts in; `webgl2` stays the default
// until the parity/performance harness says otherwise.

import { parseSvg, buildScene } from '../engine/src/document.js';
import { applyPartOverrides } from '../engine/src/parts.js';
import { normalizePartVisibility, normalizePartOpacity } from '../engine/src/scene-schema.js';
import { compileScene } from '../engine/src/compile.js';
import { userSpaceOf, artworkPlacement } from '../engine/src/camera.js';
import { viewPixelRatio, MAX_SOURCE_PIXELS, MAX_SOURCE_SIDE } from '../engine/src/resolution.js';
import { createImageDecoder } from '../app/svg-images.js';
import * as M4 from '../engine/src/mat4.js';
import { migrateSceneDocument } from '../engine/src/scene-schema.js';
import { createWebGL2Backend } from './backend-webgl2.js';
import {
  createEnvironmentFromRgba,
  decodeHdrEnvironment,
  environmentIrradianceSH,
} from '../engine/src/hdr.js';
import { defaultWorldSection, normalizeOptionalSections } from '../engine/src/scene-schema.js';
import { prepareLighting } from '../engine/src/lighting.js';
import { sceneLightSpecs } from '../engine/src/light-objects.js';
import { createWebGPUBackend } from '../backends/webgpu/backend.js';

const canvas = document.getElementById('stage');
const hud = document.getElementById('hud');

function requestedBackend() {
  const params = new URLSearchParams(location.search);
  return params.get('renderer') || 'webgl2';
}

async function createBackend(requested) {
  if (requested === 'webgpu') {
    return { backend: await createWebGPUBackend(canvas), fallback: null };
  }
  const fallback = requested === 'webgl2' ? null : `unknown renderer ${requested}`;
  return { backend: createWebGL2Backend(canvas), fallback };
}

async function readAsset(asset, baseUrl) {
  const url = new URL(asset.src, baseUrl);
  const response = await fetch(url);
  if (!response.ok) throw new Error(`asset ${asset.src} failed: HTTP ${response.status}`);
  return {
    url: url.href,
    type: asset.type || response.headers.get('content-type') || '',
    bytes: new Uint8Array(await response.arrayBuffer()),
  };
}

async function readWorldEnvironment(worldSection, manifest, baseUrl) {
  const hdri = worldSection?.hdri;
  if (!worldSection?.lighting?.enabled || !hdri?.asset || hdri.lighting === false) return null;
  const meta = manifest?.[hdri.asset];
  if (!meta?.src) throw new Error(`missing HDRI asset ${hdri.asset}`);
  const asset = await readAsset(meta, baseUrl);
  const hdr = await decodeHdrEnvironment(asset.bytes, { name: meta.name || meta.src });
  if (hdr) return hdr.env;
  const bitmap = await createImageBitmap(new Blob([asset.bytes], { type: meta.type || asset.type || 'image/png' }));
  const width = Math.max(2, Math.min(2048, bitmap.width || 2));
  const height = Math.max(1, Math.round(width * (bitmap.height || 1) / Math.max(1, bitmap.width || 1)));
  const snapshot = document.createElement('canvas');
  snapshot.width = width;
  snapshot.height = height;
  const context = snapshot.getContext('2d');
  context.drawImage(bitmap, 0, 0, width, height);
  bitmap.close?.();
  const pixels = context.getImageData(0, 0, width, height);
  return createEnvironmentFromRgba(width, height, pixels.data, meta.name || meta.src);
}

async function prepareSvgSource(bytes, url, target, needCommands, overrides = null) {
  const text = new TextDecoder().decode(bytes);
  const doc = parseSvg(text);
  const [uw, uh] = userSpaceOf(doc);
  const longest = Math.max(doc.width, doc.height, 1);
  const scale = Math.min(
    target / longest,
    Math.sqrt(MAX_SOURCE_PIXELS / Math.max(1, doc.width * doc.height)),
    MAX_SOURCE_SIDE / longest,
  );
  const texWidth = Math.max(1, Math.round(doc.width * scale));
  const texHeight = Math.max(1, Math.round(doc.height * scale));
  const decodeImage = await createImageDecoder(doc, { baseUrl: url });
  const flat = buildScene(doc, {
    viewMatrix: [scale, 0, 0, scale, 0, 0],
    decodeImage,
  });
  if (overrides) applyPartOverrides(flat, overrides);
  const commands = needCommands ? compileScene(flat).commands : null;
  return {
    width: uw,
    height: uh,
    texWidth,
    texHeight,
    flat,
    commands,
  };
}

function parseCssColor(value, fallback = [120, 148, 184]) {
  const match = /^#([0-9a-f]{6})$/i.exec(String(value || '').trim());
  if (!match) return fallback;
  const valueInt = parseInt(match[1], 16);
  return [valueInt >> 16 & 255, valueInt >> 8 & 255, valueInt & 255];
}

function groupChains(groups) {
  const byId = new Map((groups || []).map((group) => [group.id, group]));
  return (object) => {
    const chain = [];
    const seen = new Set();
    let group = byId.get(object.group);
    while (group && !seen.has(group.id)) {
      chain.push(group);
      seen.add(group.id);
      group = byId.get(group.parentId);
    }
    return chain;
  };
}

function objectVisible(object, chainOf) {
  return object.visible !== false && chainOf(object).every((group) => group.visible !== false);
}

function documentUrl() {
  const params = new URLSearchParams(location.search);
  return new URL(params.get('scene') || './demo/scene.json', location.href);
}

async function createSceneResources(doc, baseUrl, backend) {
  const assets = new Map();
  const objectChains = groupChains(doc.groups);
  const textures = new Map();
  const objects = [];
  let skipped = 0;

  const getTexture = async (assetId, overrides = null) => {
    const overrideKey = overrides && (Object.keys(overrides.visibility || {}).length
      || Object.keys(overrides.opacity || {}).length)
      ? JSON.stringify(overrides)
      : '';
    const cacheKey = overrideKey ? `${assetId}|${overrideKey}` : assetId;
    if (textures.has(cacheKey)) return textures.get(cacheKey);
    const meta = doc.assets?.[assetId];
    if (!meta?.src) throw new Error(`missing asset ${assetId}`);
    const asset = assets.get(assetId) || await readAsset(meta, baseUrl);
    assets.set(assetId, asset);
    const isSvg = /svg/i.test(meta.type || asset.type) || /\.svg(?:$|[?#])/i.test(asset.url);
    let resource;
    if (isSvg) {
      const source = await prepareSvgSource(
        asset.bytes, asset.url, 1024, backend.kind === 'webgpu', overrides,
      );
      resource = await backend.prepareSvg(source);
    } else {
      const bitmap = await createImageBitmap(
        new Blob([asset.bytes], { type: meta.type || asset.type || '' }),
      );
      resource = await backend.prepareRaster({
        bitmap,
        width: bitmap.width,
        height: bitmap.height,
      });
    }
    textures.set(cacheKey, resource);
    return resource;
  };

  for (const entry of doc.objects || []) {
    if (!objectVisible(entry, objectChains)) continue;
    if (entry.kind === 'light') continue;
    if (entry.kind === 'cube') {
      skipped += 1;
      continue;
    }
    let resource;
    if (entry.kind === 'shape') {
      const [w, h] = entry.plane?.size || entry.size || [100, 100];
      resource = await backend.prepareSolid({
        color: parseCssColor(entry.plane?.fill),
        width: w,
        height: h,
      });
    } else if (entry.asset) {
      const visibility = normalizePartVisibility(entry.partVisibility);
      const opacity = normalizePartOpacity(entry.partOpacity);
      const overrides = Object.keys(visibility).length || Object.keys(opacity).length
        ? { visibility, opacity }
        : null;
      resource = await getTexture(entry.asset, overrides);
      if (entry.kind === 'raster' && Array.isArray(entry.size)) {
        resource = { ...resource, width: entry.size[0], height: entry.size[1] };
      }
    } else {
      skipped += 1;
      continue;
    }
    const matrix = Array.isArray(entry.matrix) && entry.matrix.length === 16
      ? entry.matrix.slice()
      : M4.identity();
    const placement = artworkPlacement({ viewBox: [0, 0, resource.width, resource.height] });
    const model = M4.multiply(
      M4.multiply(matrix, placement),
      M4.scale(resource.width, resource.height, 1),
    );
    const object = {
      id: entry.id,
      name: entry.name || entry.id,
      matrix,
      model,
      priority: Number(entry.renderPriority) || 0,
      opacity: Math.max(0, Math.min(1, Number(entry.opacity ?? 1))),
      resource,
      center: M4.transformPoint(model, 0.5, 0.5, 0),
      size: [resource.width, resource.height],
      kind: entry.kind || 'svg',
    };
    object.handle = backend.createObject(object);
    objects.push(object);
  }
  return { objects, assets, textures, skipped };
}

function normaliseAngle(value) {
  let angle = value;
  while (angle <= -Math.PI) angle += Math.PI * 2;
  while (angle > Math.PI) angle -= Math.PI * 2;
  return angle;
}

function createCameraState(doc, objects) {
  let min = [Infinity, Infinity, Infinity];
  let max = [-Infinity, -Infinity, -Infinity];
  for (const object of objects) {
    for (const [x, y] of [[0, 0], [1, 0], [1, 1], [0, 1]]) {
      const point = M4.transformPoint(object.model, x, y, 0);
      for (let axis = 0; axis < 3; axis++) {
        min[axis] = Math.min(min[axis], point[axis]);
        max[axis] = Math.max(max[axis], point[axis]);
      }
    }
  }
  if (!Number.isFinite(min[0])) {
    min = [-100, -100, -100];
    max = [100, 100, 100];
  }
  const center = [
    (min[0] + max[0]) / 2,
    (min[1] + max[1]) / 2,
    (min[2] + max[2]) / 2,
  ];
  const radius = Math.max(1, Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]) / 2);
  const matrix = Array.isArray(doc.camera?.matrix) && doc.camera.matrix.length === 16
    ? doc.camera.matrix
    : M4.translate(0, 0, -radius * 2.8);
  const eye = [matrix[12], matrix[13], matrix[14]];
  const offset = [eye[0] - center[0], eye[1] - center[1], eye[2] - center[2]];
  let distance = Math.hypot(...offset);
  if (!(distance > 1e-3)) {
    distance = radius * 2.8;
    offset[0] = 0;
    offset[1] = 0;
    offset[2] = -distance;
  }
  const lens = doc.camera?.lens || 'perspective';
  const fov = Number(doc.camera?.fov) || 48;
  if (lens !== 'orthographic') {
    const aspect = Math.max(0.1, canvas.clientWidth / Math.max(1, canvas.clientHeight));
    const halfHorizontal = (fov * Math.PI) / 360;
    const halfVertical = Math.atan(Math.tan(halfHorizontal) / aspect);
    const fitDistance = radius / Math.max(0.05, Math.sin(Math.min(halfHorizontal, halfVertical)));
    distance = Math.max(distance, fitDistance * 1.08);
  }
  return {
    target: center,
    yaw: normaliseAngle(Math.atan2(offset[0], -offset[2])),
    pitch: Math.asin(Math.max(-1, Math.min(1, offset[1] / distance))),
    distance,
    radius,
    lens,
    fov,
    orthoHeight: Number(doc.camera?.orthoHeight) || radius * 2.2,
  };
}

let scene = null;
let resources = null;
let world = null;
let worldEnvironment = null;
let worldEnvSH = null;
let camera = null;
let width = 1;
let height = 1;
let pointer = null;
let panning = false;
let lastFrameAt = 0;
let fpsFrames = [];
let frameMs = 0;
let drawCalls = 0;
let running = false;
let startedAt = performance.now();
let backend = null;
let requested = requestedBackend();
const requestedAtBoot = requested;
let backendFallback = null;

function resizeIfNeeded() {
  const dpr = viewPixelRatio();
  const targetWidth = Math.max(1, Math.round(canvas.clientWidth * dpr));
  const targetHeight = Math.max(1, Math.round(canvas.clientHeight * dpr));
  if (canvas.width !== targetWidth || canvas.height !== targetHeight) {
    width = targetWidth;
    height = targetHeight;
    canvas.width = width;
    canvas.height = height;
  }
}

function cameraEye() {
  const cp = Math.cos(camera.pitch);
  return [
    camera.target[0] + camera.distance * Math.sin(camera.yaw) * cp,
    camera.target[1] + camera.distance * Math.sin(camera.pitch),
    camera.target[2] - camera.distance * Math.cos(camera.yaw) * cp,
  ];
}

function viewMatrix() {
  return M4.lookAt(cameraEye(), camera.target, [0, 1, 0]);
}

function cameraBasis(view) {
  return {
    right: [view[0], view[4], view[8]],
    up: [view[1], view[5], view[9]],
    forward: [view[2], view[6], view[10]],
  };
}

function orderedObjects(view) {
  return [...resources.objects].sort((a, b) => {
    if (a.priority !== b.priority) return a.priority - b.priority;
    const za = M4.transform(view, a.center[0], a.center[1], a.center[2])[2];
    const zb = M4.transform(view, b.center[0], b.center[1], b.center[2])[2];
    return zb - za;
  });
}

function render() {
  const started = performance.now();
  resizeIfNeeded();
  const view = viewMatrix();
  const chains = groupChains(scene?.groups || []);
  const extraLights = sceneLightSpecs(scene?.objects || [], {
    visible: (entry) => objectVisible(entry, chains),
  });
  const lighting = world?.lighting?.enabled
    ? prepareLighting(world, worldEnvironment, { envSH: worldEnvSH, extraLights })
    : null;
  const rendered = backend.render({
    objects: orderedObjects(view),
    view,
    camera,
    width,
    height,
    flipY: true,
    lighting,
    cameraPos: cameraEye(),
  });
  drawCalls = rendered.drawCalls;
  frameMs = performance.now() - started;
}

function updateHud(now) {
  fpsFrames = fpsFrames.filter((time) => now - time < 1000);
  const fps = fpsFrames.length;
  const label = backend.kind === 'webgpu' ? 'WebGPU' : 'WebGL2';
  hud.textContent = `${fps} FPS · ${drawCalls} draws · ${frameMs.toFixed(2)} ms · ${label}`;
}

function frameLoop(now) {
  if (!running) return;
  // Keyboard translation is applied per displayed frame, so a game camera
  // works while the pointer is not moving.
  const speed = Math.max(camera.radius, 1) * 0.9 * Math.min(0.05, (now - lastFrameAt) / 1000 || 0.016);
  if (keys.has('KeyW')) moveTarget(0, 0, speed);
  if (keys.has('KeyS')) moveTarget(0, 0, -speed);
  if (keys.has('KeyA')) moveTarget(-speed, 0, 0);
  if (keys.has('KeyD')) moveTarget(speed, 0, 0);
  if (keys.has('KeyE')) moveTarget(0, speed, 0);
  if (keys.has('KeyQ')) moveTarget(0, -speed, 0);
  lastFrameAt = now;
  render();
  fpsFrames.push(now);
  updateHud(now);
  requestAnimationFrame(frameLoop);
}

function moveTarget(x, y, z) {
  const view = viewMatrix();
  const basis = cameraBasis(view);
  for (let axis = 0; axis < 3; axis++) {
    camera.target[axis] += basis.right[axis] * x + basis.up[axis] * y + basis.forward[axis] * z;
  }
}

const keys = new Set();
window.addEventListener('keydown', (event) => {
  if (['KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyQ', 'KeyE'].includes(event.code)) {
    keys.add(event.code);
    event.preventDefault();
  }
});
window.addEventListener('keyup', (event) => keys.delete(event.code));

canvas.addEventListener('pointerdown', (event) => {
  if (event.button !== 0 && event.button !== 1) return;
  canvas.setPointerCapture(event.pointerId);
  pointer = { x: event.clientX, y: event.clientY };
  panning = event.shiftKey || event.button === 1;
  canvas.classList.add('dragging');
});
canvas.addEventListener('pointermove', (event) => {
  if (!pointer) return;
  const dx = event.clientX - pointer.x;
  const dy = event.clientY - pointer.y;
  pointer = { x: event.clientX, y: event.clientY };
  if (panning) {
    const view = viewMatrix();
    const basis = cameraBasis(view);
    const span = Math.max(camera.distance, 1);
    const scale = span / Math.max(height, 1);
    for (let axis = 0; axis < 3; axis++) {
      camera.target[axis] += -basis.right[axis] * dx * scale + basis.up[axis] * dy * scale;
    }
  } else {
    camera.yaw -= dx * 0.005;
    camera.pitch = Math.max(-1.55, Math.min(1.55, camera.pitch + dy * 0.005));
  }
});
function endPointer(event) {
  if (!pointer) return;
  pointer = null;
  panning = false;
  canvas.classList.remove('dragging');
  if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
}
canvas.addEventListener('pointerup', endPointer);
canvas.addEventListener('pointercancel', endPointer);
canvas.addEventListener('wheel', (event) => {
  event.preventDefault();
  const factor = Math.exp(event.deltaY * 0.0012);
  if (event.shiftKey) {
    const view = viewMatrix();
    const basis = cameraBasis(view);
    const span = Math.max(camera.distance, 1);
    const offset = Math.max(-span * 2, Math.min(span * 2, event.deltaY * span * 0.0009));
    for (let axis = 0; axis < 3; axis++) {
      camera.target[axis] += basis.forward[axis] * offset;
    }
  } else {
    camera.distance = Math.max(camera.radius * 0.03, Math.min(camera.radius * 40, camera.distance * factor));
  }
}, { passive: false });

function measure() {
  const eye = cameraEye();
  const stats = backend.measure();
  return {
    ready: Boolean(resources),
    backend: backend.kind,
    requestedBackend: requestedAtBoot,
    backendFallback,
    adapterInfo: backend.adapterInfo || null,
    fps: fpsFrames.filter((time) => performance.now() - time < 1000).length,
    frameMs,
    drawCalls,
    objects: resources?.objects.length || 0,
    textures: resources?.textures.size || 0,
    skipped: resources?.skipped || 0,
    bakeMs: stats.bakeMs,
    gpuBakeMs: stats.gpuBakeMs,
    cpuBakeMs: stats.cpuBakeMs,
    gpuVectorTextures: stats.gpuVectorTextures,
    bakedTextures: stats.bakedTextures,
    vectorFills: stats.vectorFills,
    vectorSegments: stats.vectorSegments,
    fallbackReasons: stats.fallbackReasons,
    lost: stats.lost,
    world: {
      lightingActive: Boolean(world?.lighting?.enabled),
      hdriLoaded: Boolean(worldEnvironment),
      lights: world?.lighting?.lights?.length || 0,
    },
    startedAt,
    camera: camera ? {
      eye,
      target: [...camera.target],
      yaw: camera.yaw,
      pitch: camera.pitch,
      distance: camera.distance,
      fov: camera.fov,
      lens: camera.lens,
    } : null,
  };
}

async function boot() {
  try {
    const created = await createBackend(requested);
    backend = created.backend;
    backendFallback = created.fallback;
  } catch (error) {
    if (requested !== 'webgl2') {
      backendFallback = String(error?.message || error);
      requested = 'webgl2';
      backend = createWebGL2Backend(canvas);
    } else {
      throw error;
    }
  }

  const url = documentUrl();
  const response = await fetch(url);
  if (!response.ok) throw new Error(`scene ${url} failed: HTTP ${response.status}`);
  scene = migrateSceneDocument(await response.json());
  world = normalizeOptionalSections(scene).world || defaultWorldSection();
  worldEnvironment = await readWorldEnvironment(world, scene.assets, url.href)
    .catch((error) => {
      console.warn('world HDRI unavailable in runtime', error);
      return null;
    });
  worldEnvSH = worldEnvironment && world?.hdri?.lighting !== false
    ? environmentIrradianceSH(worldEnvironment, world?.hdri?.rotation || 0)
    : null;
  resources = await createSceneResources(scene, url.href, backend);
  camera = createCameraState(scene, resources.objects);
  resizeIfNeeded();
  running = true;
  lastFrameAt = performance.now();
  requestAnimationFrame(frameLoop);
  window.__runtime = {
    scene,
    measure,
    render,
    flush: () => backend.flush(),
    setCamera(next = {}) {
      if (next.target) camera.target = next.target.slice();
      for (const key of ['yaw', 'pitch', 'distance', 'fov', 'orthoHeight']) {
        if (next[key] != null) camera[key] = Number(next[key]);
      }
      if (next.lens) camera.lens = next.lens;
    },
  };
  window.__runtimeReady = true;
}

boot().catch((error) => {
  window.__runtimeError = String(error?.stack || error);
  hud.textContent = `runtime error: ${error.message}`;
  console.error(error);
});
