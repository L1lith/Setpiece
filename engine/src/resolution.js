// Resolution policy shared by the browser viewers and export.
//
// Rendering is lossless only when every stage has at least as many pixels as
// the stage that samples it. Fixed constants (a 720 px image, a 256 px graph
// texture, a 1280 px bake) force a choice between blur and manual tweaking.
// These helpers derive sizes from the actual target:
//
//  - view: device pixel ratio capped at 2, and a pixel budget for CPU rasters
//  - export: the requested output size, with a higher texture/asset budget
//  - textures: the projected size of the object they cover, not a global value

export const MAX_VIEW_DPR = 2;
export const MAX_EXPORT_SIDE = 8192;
export const MAX_VIEW_RASTER_PIXELS = 16_000_000;
export const MAX_SOURCE_PIXELS = 24_000_000;
export const MAX_SOURCE_SIDE = 8192;
export const MAX_VIEW_TEXTURE_SIDE = 2048;
export const MAX_MATERIAL_TEXTURE_SIDE = 4096;
export const MAX_EXPORT_TEXTURE_SIDE = 8192;

/** CSS pixel -> backing-store pixels for the live viewport. */
export function viewPixelRatio(dpr = globalThis.devicePixelRatio || 1) {
  const value = Number(dpr);
  return Math.min(MAX_VIEW_DPR, Math.max(1, Number.isFinite(value) ? value : 1));
}

/**
 * Largest scale that keeps a width x height image inside both a longest-side
 * cap and a total-pixel budget. Never upscales the source.
 */
export function boundedScale(width, height, {
  maxSide = MAX_SOURCE_SIDE,
  maxPixels = MAX_SOURCE_PIXELS,
} = {}) {
  const w = Math.max(1, Number(width) || 1);
  const h = Math.max(1, Number(height) || 1);
  return Math.min(1, maxSide / Math.max(w, h), Math.sqrt(maxPixels / (w * h)));
}

/**
 * Raster scale for the 2D viewer. The old hard caps of 4x/6x left large zoom
 * levels permanently soft; this scales with document area instead.
 */
export function maxRasterScale(width, height, { maxPixels = MAX_VIEW_RASTER_PIXELS } = {}) {
  const w = Math.max(1, Number(width) || 1);
  const h = Math.max(1, Number(height) || 1);
  // Do not floor at 1: a very large document would otherwise allocate a
  // full-size bitmap regardless of the pixel budget.
  return Math.max(0.05, Math.min(8, Math.sqrt(maxPixels / (w * h))));
}

/** Texture side for a surface projected to `projectedPixels` on screen. */
export function textureSide(projectedPixels, {
  min = 128,
  max = MAX_VIEW_TEXTURE_SIDE,
} = {}) {
  const value = Math.round(Number(projectedPixels) || 0);
  return Math.max(min, Math.min(max, value));
}
