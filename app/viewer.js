// Minimal viewer: pick a document, rasterize it with the shared core, then
// pan and zoom the resulting bitmap.
//
// Rasterization runs on the CPU backend here. The zoom transform is applied to
// the finished bitmap so panning stays instant; a zoom change re-rasterizes at
// the new scale after a short delay.

import { parseSvg, buildScene } from '../engine/src/document.js';
import { compileScene } from '../engine/src/compile.js';
import { rasterize } from '../engine/src/raster/cpu.js';
import { createImageDecoder } from './svg-images.js';
import { maxRasterScale, viewPixelRatio } from '../engine/src/resolution.js';

// Paths are relative to /corpus.
const DOCUMENTS = [
  'user/1796371618831-Skultulaartwork.svg',
  'inkscape/tiger.svg',
  'inkscape/gradient.svg',
  'inkscape/markers.svg',
  'inkscape/stars.svg',
  'inkscape/blend_modes.svg',
  'inkscape/flowsample.svg',
  'inkscape/text-on-path.svg',
  'inkscape/glass.svg',
  'inkscape/gradient-mesh-experimental.svg',
  'inkscape/no_layers.svg',
];

const canvas = document.getElementById('view');
const ctx2d = canvas.getContext('2d', { alpha: false });
const fileList = document.getElementById('files');
const statsEl = document.getElementById('stats');
const badgeEl = document.getElementById('badge');
const docMeta = document.getElementById('doc-meta');

const state = {
  name: null,
  scene: null,
  compiled: null,
  decodeImage: null,
  bitmap: null,
  scale: 1,
  offsetX: 0,
  offsetY: 0,
  docWidth: 0,
  docHeight: 0,
  maxRasterScale: 4,
  renderMs: 0,
  rasterScale: 1,
  pending: null,
};

const dpr = () => viewPixelRatio();

function resize() {
  const rect = canvas.getBoundingClientRect();
  canvas.width = Math.max(1, Math.round(rect.width * dpr()));
  canvas.height = Math.max(1, Math.round(rect.height * dpr()));
  draw();
}

function draw() {
  ctx2d.setTransform(1, 0, 0, 1, 0, 0);
  ctx2d.fillStyle = '#0d0e10';
  ctx2d.fillRect(0, 0, canvas.width, canvas.height);
  if (!state.bitmap) return;
  const k = dpr();
  const w = state.docWidth * state.scale * k;
  const h = state.docHeight * state.scale * k;
  const x = state.offsetX * k;
  const y = state.offsetY * k;
  // SVG pages are white by convention; compositing onto the dark canvas would
  // turn every document into white ink on black.
  ctx2d.save();
  ctx2d.shadowColor = 'rgba(0,0,0,0.55)';
  ctx2d.shadowBlur = 22 * k;
  ctx2d.shadowOffsetY = 6 * k;
  ctx2d.fillStyle = '#ffffff';
  ctx2d.fillRect(x, y, w, h);
  ctx2d.restore();
  ctx2d.imageSmoothingEnabled = state.scale < 2;
  ctx2d.imageSmoothingQuality = 'high';
  ctx2d.drawImage(state.bitmap, x, y, w, h);
}

function fit() {
  const rect = canvas.getBoundingClientRect();
  const pad = 32;
  const scale = Math.min(
    (rect.width - pad) / state.docWidth,
    (rect.height - pad) / state.docHeight,
  );
  state.scale = clamp(scale, 0.05, 8);
  center();
  updateStats();
}

function center() {
  const rect = canvas.getBoundingClientRect();
  state.offsetX = rect.width / 2 - (state.docWidth * state.scale) / 2;
  state.offsetY = rect.height / 2 - (state.docHeight * state.scale) / 2;
  draw();
}

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

function rasterizeAt(scale) {
  const width = Math.max(1, Math.round(state.docWidth * scale));
  const height = Math.max(1, Math.round(state.docHeight * scale));
  const viewMatrix = [scale, 0, 0, scale, 0, 0];
  const t0 = performance.now();
  const scene = buildScene(parseSvgCached(state.source), { viewMatrix, decodeImage: state.decodeImage });
  const compiled = compileScene(scene, {});
  const out = rasterize(compiled.commands, width, height, {
    background: null,
    compilePattern: compiled.compilePattern,
  });
  state.renderMs = performance.now() - t0;
  state.scene = scene;
  state.compiled = compiled;

  const off = document.createElement('canvas');
  off.width = width;
  off.height = height;
  const offCtx = off.getContext('2d');
  offCtx.putImageData(new ImageData(out.data, width, height), 0, 0);
  state.bitmap = off;
  state.rasterScale = scale;
  updateStats();
}

let parseCache = null;
function parseSvgCached(source) {
  if (parseCache && parseCache.source === source) return parseCache.doc;
  const doc = parseSvg(source);
  parseCache = { source, doc };
  return doc;
}

function updateStats() {
  const c = state.compiled;
  const fills = c ? c.commands.filter((x) => x.op === 'fill').length : 0;
  const layers = c ? c.commands.filter((x) => x.op === 'layer').length : 0;
  const gaps = c && c.unsupported.length ? c.unsupported.map((u) => `${u.feature} ×${u.count}`).join(', ') : 'none';
  statsEl.innerHTML = `
    <dt>Document</dt><dd>${Math.round(state.docWidth)} × ${Math.round(state.docHeight)}</dd>
    <dt>Draws</dt><dd>${fills}</dd>
    <dt>Layers</dt><dd>${layers}</dd>
    <dt>Scale</dt><dd>${state.scale.toFixed(2)}×</dd>
    <dt>Raster</dt><dd>${state.renderMs.toFixed(0)} ms</dd>
    <dt>Raster size</dt><dd>${state.bitmap ? state.bitmap.width + ' × ' + state.bitmap.height : '–'}</dd>
    <dt>Gaps</dt><dd>${gaps}</dd>`;
  badgeEl.innerHTML = `CPU rasterizer &middot; <b>${state.renderMs.toFixed(0)} ms</b> for ${state.rasterScale.toFixed(2)}× &middot; view ${state.scale.toFixed(2)}×`;
}

async function load(name) {
  state.name = name;
  [...fileList.children].forEach((b) => b.setAttribute('aria-current', String(b.dataset.name === name)));
  docMeta.textContent = name;
  const response = await fetch(`/corpus/${name}`);
  const text = await response.text();
  state.source = text;
  parseCache = null;
  const doc = parseSvg(text);
  // Ordinary SVGs can carry their artwork as an embedded data URI. Decode the
  // images once per document; zoom re-rasterisation reuses this hook.
  state.decodeImage = await createImageDecoder(doc, {
    baseUrl: new URL(`/corpus/${name}`, window.location.href),
  });
  state.docWidth = doc.width;
  state.docHeight = doc.height;
  state.maxRasterScale = maxRasterScale(doc.width, doc.height);
  parseCache = { source: text, doc };
  fit();
  // Rasterize at the size actually shown, not at 1:1 then scaled down: the
  // document is only re-rendered when the zoom leaves this band. The ceiling
  // follows the document area rather than a fixed 4x/6x.
  rasterizeAt(clamp(state.scale * dpr(), 0.1, state.maxRasterScale));
  draw();
}

for (const name of DOCUMENTS) {
  const button = document.createElement('button');
  button.textContent = name.split('/').pop().replace(/\.svg$/, '');
  button.dataset.name = name;
  button.addEventListener('click', () => load(name));
  fileList.appendChild(button);
}

// --- interaction ------------------------------------------------------------

let dragging = null;
canvas.addEventListener('pointerdown', (e) => {
  dragging = { x: e.clientX, y: e.clientY, ox: state.offsetX, oy: state.offsetY };
  canvas.setPointerCapture(e.pointerId);
  canvas.classList.add('dragging');
});
canvas.addEventListener('pointermove', (e) => {
  if (!dragging) return;
  state.offsetX = dragging.ox + (e.clientX - dragging.x);
  state.offsetY = dragging.oy + (e.clientY - dragging.y);
  draw();
});
canvas.addEventListener('pointerup', () => {
  dragging = null;
  canvas.classList.remove('dragging');
});
canvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  const rect = canvas.getBoundingClientRect();
  const mx = e.clientX - rect.left;
  const my = e.clientY - rect.top;
  const factor = Math.exp(-e.deltaY * 0.0016);
  const next = clamp(state.scale * factor, 0.05, 12);
  const ratio = next / state.scale;
  state.offsetX = mx - (mx - state.offsetX) * ratio;
  state.offsetY = my - (my - state.offsetY) * ratio;
  state.scale = next;
  draw();
  scheduleReraster();
}, { passive: false });

function scheduleReraster() {
  clearTimeout(state.pending);
  state.pending = setTimeout(() => {
    const target = clamp(
      Math.round(state.scale * dpr() * 4) / 4,
      0.1,
      state.maxRasterScale || maxRasterScale(state.docWidth, state.docHeight),
    );
    if (!state.bitmap || Math.abs(target - state.rasterScale) / state.rasterScale > 0.15) {
      rasterizeAt(target);
      draw();
    }
  }, 220);
}

document.getElementById('zoom-in').addEventListener('click', () => { state.scale = clamp(state.scale * 1.25, 0.05, 12); center(); scheduleReraster(); });
document.getElementById('zoom-out').addEventListener('click', () => { state.scale = clamp(state.scale / 1.25, 0.05, 12); center(); scheduleReraster(); });
document.getElementById('fit').addEventListener('click', () => { fit(); });
document.getElementById('actual').addEventListener('click', () => { state.scale = 1; center(); scheduleReraster(); });
window.addEventListener('resize', resize);

// Small programmatic hook used by screenshots and acceptance tests.
window.__viewer = { load, state };

// Keep one placeholder so the canvas has a defined size before the first load.
resize();
load(DOCUMENTS[0])
  .then(() => { window.__viewerReady = true; })
  .catch((error) => {
    badgeEl.textContent = `load failed: ${error.message}`;
    window.__viewerError = error.message;
    window.__viewerReady = true;
  });
