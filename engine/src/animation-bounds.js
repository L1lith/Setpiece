// Content bounds for animated SVG parts.
//
// A part transform moves SVG geometry in the document's user space. Retained
// backends bake a document into a texture sized to the viewBox, and the CPU
// compositor blits only a projected object rectangle; geometry that swings
// outside [0, width] x [0, height] was clipped by that invisible texture or
// blit boundary. This module samples every key time of an object's part tracks
// against a temporary user-space scene and returns the extra margin needed on
// each side. The offsets are stable for a set of clips, so the quad mapping and
// texture layout stay fixed while the animation plays.
import { buildScene } from './document.js';
import { userSpaceOf } from './camera.js';
import { applyPartTransforms, partBounds, partRestPivot } from './parts.js';
import { partMatrix, sampleClip } from './animation.js';
import * as M2 from './matrix.js';
import * as M4 from './mat4.js';

export const ZERO_PADDING = Object.freeze({ left: 0, top: 0, right: 0, bottom: 0 });

// Reused user-space tree for padding bounds; applyPartTransforms always resets
// matrices from each node's local transform, so sharing it is safe and avoids
// rebuilding the scene on every part-drag pointer move.
const paddingSceneCache = new WeakMap();

export function normalizePadding(padding) {
  if (!padding || typeof padding !== 'object') return ZERO_PADDING;
  const read = (value) => (Number.isFinite(Number(value)) ? Math.max(0, Number(value)) : 0);
  const next = {
    left: read(padding.left),
    top: read(padding.top),
    right: read(padding.right),
    bottom: read(padding.bottom),
  };
  if (next.left === 0 && next.top === 0 && next.right === 0 && next.bottom === 0) return ZERO_PADDING;
  return next;
}

export function samePadding(a, b) {
  const na = normalizePadding(a);
  const nb = normalizePadding(b);
  return Math.abs(na.left - nb.left) < 1e-4
    && Math.abs(na.top - nb.top) < 1e-4
    && Math.abs(na.right - nb.right) < 1e-4
    && Math.abs(na.bottom - nb.bottom) < 1e-4;
}

/**
 * Authored per-part deltas: a map of part key -> 2x3 affine matrix in the
 * part's parent space (the same delta frame part animation tracks use).
 */
export function normalizePartTransforms(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const out = {};
  for (const [key, matrix] of Object.entries(value)) {
    if (!key || !Array.isArray(matrix) || matrix.length < 6) continue;
    const values = matrix.slice(0, 6).map((entry) => Number(entry));
    if (values.some((entry) => !Number.isFinite(entry))) continue;
    out[key] = values;
  }
  return out;
}

/**
 * Combine authored part deltas (2x3) with animation places (4x4). Animation is
 * applied after the authored rest pose: parent * animation * authored * local.
 */
export function combinePartPlaces4x4(authored, animationPlaces) {
  const authoredMap = normalizePartTransforms(authored);
  const animation = animationPlaces || {};
  const keys = new Set([...Object.keys(authoredMap), ...Object.keys(animation)]);
  if (!keys.size) return null;
  const out = {};
  for (const key of keys) {
    const base = authoredMap[key] ? M4.lift(authoredMap[key]) : null;
    const animated = animation[key] || null;
    if (base && animated) out[key] = M4.multiply(animated, base);
    else if (animated) out[key] = animated;
    else if (base) out[key] = base;
  }
  return out;
}

/** Convert a padding expressed in viewBox user units to document pixels. */
export function paddingPixels(doc, padding) {
  const pad = normalizePadding(padding);
  const [uw, uh] = userSpaceOf(doc || { width: 1, height: 1, viewBox: null });
  const sx = (Number(doc?.width) || uw || 1) / Math.max(1e-6, uw || 1);
  const sy = (Number(doc?.height) || uh || 1) / Math.max(1e-6, uh || 1);
  return {
    left: pad.left * sx,
    top: pad.top * sy,
    right: pad.right * sx,
    bottom: pad.bottom * sy,
  };
}

export function matrixTo2x3(matrix) {
  return [matrix[0], matrix[1], matrix[4], matrix[5], matrix[12], matrix[13]];
}

function placesFromSample(sample, objectId, pivotFor = null) {
  const places = {};
  for (const [key, tracks] of sample.parts || []) {
    const separator = key.indexOf('|');
    if (separator <= 0) continue;
    if (key.slice(0, separator) !== objectId) continue;
    const part = key.slice(separator + 1);
    if (!part) continue;
    places[part] = matrixTo2x3(partMatrix(tracks, pivotFor ? pivotFor(part) : null));
  }
  return places;
}

/**
 * Extra user-space margin required around a document so every animated part
 * stays inside the baked texture / projected blit rectangle across all clips.
 * Part rotation and scale are sampled at every key time, which bounds the
 * interpolated poses for normal animation curves.
 */
export function contentPaddingForAnimations({
  doc,
  decodeImage = null,
  objectId,
  animations = [],
  partTransforms = null,
} = {}) {
  if (!doc || !objectId) return ZERO_PADDING;
  const [uw, uh] = userSpaceOf(doc);
  const authored = normalizePartTransforms(partTransforms);
  const relevantTracks = [];
  const times = new Set([0]);
  for (const clip of animations || []) {
    for (const track of clip.tracks || []) {
      if (track.target !== objectId || !track.part) continue;
      relevantTracks.push(track);
      for (const key of track.keys || []) times.add(Math.max(0, Number(key.time) || 0));
    }
  }
  if (!relevantTracks.length && !Object.keys(authored).length) return ZERO_PADDING;

  let scene = paddingSceneCache.get(doc);
  if (!scene) {
    try {
      scene = buildScene(doc, {
        viewMatrix: [1, 0, 0, 1, 0, 0],
        space: 'user',
        decodeImage: decodeImage || (() => null),
      });
      paddingSceneCache.set(doc, scene);
    } catch {
      return ZERO_PADDING;
    }
  }

  const pivotFor = (part) => {
    const rest = partRestPivot(scene, part);
    if (!rest) return null;
    const authoredDelta = authored[part];
    return authoredDelta ? M2.apply(authoredDelta, rest[0], rest[1]) : rest;
  };
  let minX = 0;
  let minY = 0;
  let maxX = uw;
  let maxY = uh;
  const collectBounds = (places) => {
    if (!Object.keys(places).length) return;
    applyPartTransforms(scene, places);
    for (const part of Object.keys(places)) {
      const box = partBounds(scene, part, { visual: true });
      if (!box) continue;
      if (box[0] < minX) minX = box[0];
      if (box[1] < minY) minY = box[1];
      if (box[2] > maxX) maxX = box[2];
      if (box[3] > maxY) maxY = box[3];
    }
  };
  const withAuthored = (places) => {
    const combined = { ...authored };
    for (const [part, matrix] of Object.entries(places || {})) {
      combined[part] = authored[part] ? M2.multiply(matrix, authored[part]) : matrix;
    }
    return combined;
  };
  // Static authored part transforms apply even when a part has no clip track.
  collectBounds(authored);
  const sortedTimes = [...times].sort((a, b) => a - b);
  for (const time of sortedTimes) {
    // Sampling every clip at every relevant key time is cheap (a handful of
    // keys) and catches a part whose extreme comes from a different clip.
    for (const clip of animations || []) {
      let hasPartTrack = false;
      for (const track of clip.tracks || []) {
        if (track.target === objectId && track.part) {
          hasPartTrack = true;
          break;
        }
      }
      if (!hasPartTrack) continue;
      const clipDuration = Math.max(1e-6, Number(clip.duration) || 1);
      // A looping clip wraps exactly at its duration; sample the final key at
      // duration - epsilon so the extreme pose at the loop seam is included.
      const sampleTime = clip.loop === false
        ? Math.min(time, clipDuration)
        : Math.min(time, clipDuration - 1e-6);
      const sample = sampleClip(clip, sampleTime);
      const places = withAuthored(placesFromSample(sample, objectId, pivotFor));
      collectBounds(places);
    }
  }

  const safety = Math.max(1.5, Math.min(6, Math.max(uw, uh) * 0.035));
  return {
    left: Math.max(0, -minX) + safety,
    top: Math.max(0, -minY) + safety,
    right: Math.max(0, maxX - uw) + safety,
    bottom: Math.max(0, maxY - uh) + safety,
  };
}
