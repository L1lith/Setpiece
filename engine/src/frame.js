// The per-frame render loop, browser-safe.
//
// Build once, then call `renderFrame` with a new camera / placements each frame:
// part deltas are applied to the scene tree, compile bakes the recomposed
// matrices into the display list, and the CPU backend rasterises it. Imports
// here stay inside engine/ so the viewer can use the same loop as the tools —
// PNG encoding and file access stay in tools/render.mjs.
import * as M from './matrix.js';
import * as M4 from './mat4.js';
import { compileScene } from './compile.js';
import { rasterize } from './raster/cpu.js';
import { applyPartTransforms, applyWorldTransforms, applyPartOverrides } from './parts.js';

/**
 * Render an already-built scene.
 *
 * @param {object} scene from buildScene / parseSvg
 * @param {object} options
 *   camera: from camera.js, or null for the 2D path
 *   rootPlacement: 4x4 that puts the whole artwork in the world
 *   places: { [part]: 4x4 } applied in each part's parent space
 *   transforms: { [part]: 2x3 } 2D deltas (camera-free path)
 *   width, height, background
 */
export function renderFrame(scene, options = {}) {
  const t0 = now();
  let parts = null;
  if (options.transforms && Object.keys(options.transforms).length) {
    const result = applyPartTransforms(scene, options.transforms);
    if (result.missing.length) {
      throw new Error(`unknown part(s): ${result.missing.join(', ')}`);
    }
    parts = { applied: result.applied };
  }
  const camera = options.camera || null;
  if (camera) {
    // 3D placement is per part, in the part's parent space. Parts without a
    // placement stay in their parent's plane.
    scene.rootWorld = M4.multiply(
      options.rootPlacement || M4.identity(),
      M4.lift(scene.rootMatrix || M.identity()),
    );
    const placed = applyWorldTransforms(scene, options.places || {});
    if (placed.missing.length) {
      throw new Error(`unknown 3D part(s): ${placed.missing.join(', ')}`);
    }
    parts = { ...(parts || {}), placed: Object.keys(options.places || {}) };
  }
  if (options.partOverrides) applyPartOverrides(scene, options.partOverrides);
  const t1 = now();
  const compiled = compileScene(scene, { camera });
  const t2 = now();
  const width = Math.max(1, Math.round(options.width || scene.width));
  const height = Math.max(1, Math.round(options.height || scene.height));
  const out = rasterize(compiled.commands, width, height, {
    background: parseBackground(options.background),
    compilePattern: compiled.compilePattern,
  });
  const t3 = now();
  return {
    image: out,
    width: out.width,
    height: out.height,
    scene,
    compiled,
    parts,
    camera,
    timings: {
      parts: t1 - t0,
      compile: t2 - t1,
      raster: t3 - t2,
      frame: t3 - t0,
    },
  };
}

function now() {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

function parseBackground(value) {
  if (value === 'white') return [1, 1, 1, 1];
  if (value == null || value === 'none' || value === 'transparent') return null;
  if (Array.isArray(value)) return value;
  const hex = String(value).replace('#', '');
  if (hex.length !== 6 && hex.length !== 8) return [1, 1, 1, 1];
  const r = Number.parseInt(hex.slice(0, 2), 16) / 255;
  const g = Number.parseInt(hex.slice(2, 4), 16) / 255;
  const b = Number.parseInt(hex.slice(4, 6), 16) / 255;
  const a = hex.length === 8 ? Number.parseInt(hex.slice(6, 8), 16) / 255 : 1;
  return [r, g, b, a];
}
