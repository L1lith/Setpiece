// Retained textured-plane runtime.
//
// Editor rendering recompiles SVG paths and rasterizes them on the CPU. This
// runtime bakes each document once at load, uploads it as a GPU texture, and
// then draws static quads. Camera motion changes uniforms only: no SVG parse,
// CPU path raster or WebGL readback in the frame loop.

import { parseSvg, buildScene } from '../engine/src/document.js';
import { renderFrame } from '../engine/src/frame.js';
import { userSpaceOf, artworkPlacement } from '../engine/src/camera.js';
import { viewPixelRatio, MAX_SOURCE_PIXELS, MAX_SOURCE_SIDE } from '../engine/src/resolution.js';
import { createImageDecoder } from '../app/svg-images.js';
import * as M4 from '../engine/src/mat4.js';

const canvas = document.getElementById('stage');
const hud = document.getElementById('hud');
const gl = canvas.getContext('webgl2', {
  alpha: false,
  antialias: false,
  premultipliedAlpha: false,
  preserveDrawingBuffer: false,
  powerPreference: 'high-performance',
});
if (!gl) throw new Error('WebGL2 is required by the runtime');

const VERTEX_SOURCE = `#version 300 es
  layout(location = 0) in vec2 a_position;
  layout(location = 1) in vec2 a_uv;
  uniform mat4 u_view;
  uniform mat4 u_model;
  uniform vec2 u_viewport;
  uniform float u_focal;
  uniform float u_ortho_scale;
  uniform int u_ortho;
  uniform float u_near;
  uniform float u_far;
  out vec2 v_uv;

  void main() {
    vec4 view = u_view * u_model * vec4(a_position, 0.0, 1.0);
    if (view.z < u_near) {
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      return;
    }
    float depth = (view.z - u_near) / max(u_far - u_near, 1e-6) * 2.0 - 1.0;
    if (u_ortho == 1) {
      gl_Position = vec4(
        view.x * 2.0 * u_ortho_scale / u_viewport.x,
        view.y * 2.0 * u_ortho_scale / u_viewport.y,
        depth, 1.0);
    } else {
      // Keep the perspective divide in w so WebGL interpolates UVs
      // projectively. Dividing here and setting w=1 made varyings affine per
      // triangle, which bent straight texture lines at oblique angles.
      gl_Position = vec4(
        view.x * 2.0 * u_focal / u_viewport.x,
        view.y * 2.0 * u_focal / u_viewport.y,
        depth * view.z,
        view.z);
    }
    v_uv = a_uv;
  }`;

const FRAGMENT_SOURCE = `#version 300 es
  precision highp float;
  uniform sampler2D u_texture;
  uniform float u_opacity;
  in vec2 v_uv;
  out vec4 outColor;
  void main() {
    vec4 color = texture(u_texture, v_uv);
    outColor = vec4(color.rgb, color.a * u_opacity);
  }`;

function compile(type, source) {
  const shader = gl.createShader(type);
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    throw new Error(gl.getShaderInfoLog(shader) || 'shader compilation failed');
  }
  return shader;
}

const program = gl.createProgram();
gl.attachShader(program, compile(gl.VERTEX_SHADER, VERTEX_SOURCE));
gl.attachShader(program, compile(gl.FRAGMENT_SHADER, FRAGMENT_SOURCE));
gl.linkProgram(program);
if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
  throw new Error(gl.getProgramInfoLog(program) || 'shader link failed');
}
const uniforms = {
  view: gl.getUniformLocation(program, 'u_view'),
  model: gl.getUniformLocation(program, 'u_model'),
  viewport: gl.getUniformLocation(program, 'u_viewport'),
  focal: gl.getUniformLocation(program, 'u_focal'),
  orthoScale: gl.getUniformLocation(program, 'u_ortho_scale'),
  ortho: gl.getUniformLocation(program, 'u_ortho'),
  near: gl.getUniformLocation(program, 'u_near'),
  far: gl.getUniformLocation(program, 'u_far'),
  texture: gl.getUniformLocation(program, 'u_texture'),
  opacity: gl.getUniformLocation(program, 'u_opacity'),
};

const quad = gl.createBuffer();
gl.bindBuffer(gl.ARRAY_BUFFER, quad);
gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([
  0, 0, 0, 1,
  1, 0, 1, 1,
  1, 1, 1, 0,
  0, 0, 0, 1,
  1, 1, 1, 0,
  0, 1, 0, 0,
]), gl.STATIC_DRAW);
const vao = gl.createVertexArray();
gl.bindVertexArray(vao);
gl.bindBuffer(gl.ARRAY_BUFFER, quad);
gl.enableVertexAttribArray(0);
gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 16, 0);
gl.enableVertexAttribArray(1);
gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 16, 8);
gl.bindVertexArray(null);

gl.useProgram(program);
gl.uniform1i(uniforms.texture, 0);
gl.enable(gl.BLEND);
gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
gl.disable(gl.DEPTH_TEST);
gl.depthMask(false);
gl.clearColor(0.05, 0.055, 0.06, 1);

function nextFrame() {
  return new Promise((resolve) => requestAnimationFrame(resolve));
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

function bakeSvgAsset(bytes, url, target) {
  const started = performance.now();
  const text = new TextDecoder().decode(bytes);
  const doc = parseSvg(text);
  const [uw, uh] = userSpaceOf(doc);
  const longest = Math.max(doc.width, doc.height, 1);
  const scale = Math.min(
    target / longest,
    Math.sqrt(MAX_SOURCE_PIXELS / Math.max(1, doc.width * doc.height)),
    MAX_SOURCE_SIDE / longest,
  );
  const texW = Math.max(1, Math.round(doc.width * scale));
  const texH = Math.max(1, Math.round(doc.height * scale));
  const decoderPromise = createImageDecoder(doc, { baseUrl: url });
  return decoderPromise.then((decodeImage) => {
    const flat = buildScene(doc, {
      viewMatrix: [scale, 0, 0, scale, 0, 0],
      decodeImage,
    });
    const result = renderFrame(flat, { width: texW, height: texH, background: null });
    return {
      width: uw,
      height: uh,
      texWidth: texW,
      texHeight: texH,
      data: result.image.data,
      bakeMs: performance.now() - started,
    };
  });
}

function solidRaster(color) {
  const data = new Uint8ClampedArray(4 * 4);
  for (let index = 0; index < data.length; index += 4) {
    data[index] = color[0];
    data[index + 1] = color[1];
    data[index + 2] = color[2];
    data[index + 3] = 255;
  }
  return { width: 2, height: 2, texWidth: 2, texHeight: 2, data, bakeMs: 0 };
}

function parseCssColor(value, fallback = [120, 148, 184]) {
  const match = /^#([0-9a-f]{6})$/i.exec(String(value || '').trim());
  if (!match) return fallback;
  const valueInt = parseInt(match[1], 16);
  return [valueInt >> 16 & 255, valueInt >> 8 & 255, valueInt & 255];
}

function uploadTexture(raster, bitmap = null) {
  const texture = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  if (bitmap) {
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, bitmap);
  } else {
    gl.texImage2D(
      gl.TEXTURE_2D, 0, gl.RGBA,
      raster.texWidth, raster.texHeight, 0,
      gl.RGBA, gl.UNSIGNED_BYTE, raster.data,
    );
  }
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return texture;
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

async function createSceneResources(doc, baseUrl) {
  const assets = new Map();
  const objectChains = groupChains(doc.groups);
  const textures = new Map();
  const objects = [];
  let bakeMs = 0;
  let skipped = 0;

  const getTexture = async (assetId) => {
    if (textures.has(assetId)) return textures.get(assetId);
    const meta = doc.assets?.[assetId];
    if (!meta?.src) throw new Error(`missing asset ${assetId}`);
    const asset = assets.get(assetId) || await readAsset(meta, baseUrl);
    assets.set(assetId, asset);
    const isSvg = /svg/i.test(meta.type || asset.type) || /\.svg(?:$|[?#])/i.test(asset.url);
    let resource;
    if (isSvg) {
      const raster = await bakeSvgAsset(asset.bytes, asset.url, 1024);
      bakeMs += raster.bakeMs;
      resource = { ...raster, texture: uploadTexture(raster) };
    } else {
      const bitmap = await createImageBitmap(new Blob([asset.bytes], { type: meta.type || asset.type || '' }));
      resource = {
        width: bitmap.width,
        height: bitmap.height,
        texture: uploadTexture(null, bitmap),
        bitmap,
        bakeMs: 0,
      };
    }
    textures.set(assetId, resource);
    return resource;
  };

  for (const entry of doc.objects || []) {
    if (!objectVisible(entry, objectChains)) continue;
    if (entry.kind === 'cube') {
      skipped += 1;
      continue;
    }
    let resource;
    if (entry.kind === 'shape') {
      const [w, h] = entry.plane?.size || entry.size || [100, 100];
      const raster = solidRaster(parseCssColor(entry.plane?.fill));
      resource = { width: w, height: h, texture: uploadTexture(raster), bakeMs: 0 };
    } else if (entry.asset) {
      resource = await getTexture(entry.asset);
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
    objects.push({
      id: entry.id,
      name: entry.name || entry.id,
      matrix,
      model: M4.multiply(M4.multiply(matrix, placement), M4.scale(resource.width, resource.height, 1)),
      priority: Number(entry.renderPriority) || 0,
      opacity: Math.max(0, Math.min(1, Number(entry.opacity ?? 1))),
      texture: resource.texture,
      center: M4.transformPoint(
        M4.multiply(M4.multiply(matrix, placement), M4.scale(resource.width, resource.height, 1)),
        0.5, 0.5, 0,
      ),
      size: [resource.width, resource.height],
      kind: entry.kind || 'svg',
    });
  }
  return { objects, assets, textures, bakeMs, skipped };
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

function resize() {
  const dpr = viewPixelRatio();
  const rect = canvas.getBoundingClientRect();
  width = Math.max(1, Math.round(rect.width * dpr));
  height = Math.max(1, Math.round(rect.height * dpr));
  canvas.width = width;
  canvas.height = height;
  gl.viewport(0, 0, width, height);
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
  gl.clear(gl.COLOR_BUFFER_BIT);
  gl.useProgram(program);
  gl.bindVertexArray(vao);
  const view = viewMatrix();
  const focal = width / (2 * Math.tan((camera.fov * Math.PI) / 360));
  const orthoScale = height / Math.max(camera.orthoHeight, 1e-6);
  gl.uniformMatrix4fv(uniforms.view, false, new Float32Array(view));
  gl.uniform2f(uniforms.viewport, width, height);
  gl.uniform1f(uniforms.focal, focal);
  gl.uniform1f(uniforms.orthoScale, orthoScale);
  gl.uniform1i(uniforms.ortho, camera.lens === 'orthographic' ? 1 : 0);
  gl.uniform1f(uniforms.near, 0.05);
  gl.uniform1f(uniforms.far, 100000);
  drawCalls = 0;
  for (const object of orderedObjects(view)) {
    gl.uniformMatrix4fv(uniforms.model, false, new Float32Array(object.model));
    gl.uniform1f(uniforms.opacity, object.opacity);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, object.texture);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    drawCalls += 1;
  }
  gl.bindVertexArray(null);
  frameMs = performance.now() - started;
}

function resizeIfNeeded() {
  const dpr = viewPixelRatio();
  const targetWidth = Math.max(1, Math.round(canvas.clientWidth * dpr));
  const targetHeight = Math.max(1, Math.round(canvas.clientHeight * dpr));
  if (canvas.width !== targetWidth || canvas.height !== targetHeight) {
    width = targetWidth;
    height = targetHeight;
    canvas.width = width;
    canvas.height = height;
    gl.viewport(0, 0, width, height);
  }
}

function updateHud(now) {
  fpsFrames = fpsFrames.filter((time) => now - time < 1000);
  const fps = fpsFrames.length;
  hud.textContent = `${fps} FPS · ${drawCalls} draws · ${frameMs.toFixed(2)} ms`;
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
  return {
    ready: Boolean(resources),
    fps: fpsFrames.filter((time) => performance.now() - time < 1000).length,
    frameMs,
    drawCalls,
    objects: resources?.objects.length || 0,
    textures: resources?.textures.size || 0,
    skipped: resources?.skipped || 0,
    bakeMs: resources?.bakeMs || 0,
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
  const url = documentUrl();
  const response = await fetch(url);
  if (!response.ok) throw new Error(`scene ${url} failed: HTTP ${response.status}`);
  scene = await response.json();
  resources = await createSceneResources(scene, url.href);
  camera = createCameraState(scene, resources.objects);
  resize();
  running = true;
  lastFrameAt = performance.now();
  requestAnimationFrame(frameLoop);
  window.__runtime = {
    scene,
    measure,
    render,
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
