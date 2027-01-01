// Keyframe clips for cut-out vector characters.
//
// Clips are authored data (scene.json) and sampled by the same code in editor
// Play, the exported Lili game and the offline video renderer. Object transform
// keys are offsets from the simulated entity pose, so a character can bob or
// lean while physics keeps moving the body; part keys are transforms inserted
// in that part's parent space, exactly like parts.js.
import * as M4 from './mat4.js';
import { evaluateEasing, normalizeEasing } from './easing.js';
import { interpolateHexColor } from './light-objects.js';

export { evaluateEasing as easeValue, normalizeEasing };

export function easeValueAt(easing, t) {
  return evaluateEasing(easing, t);
}

function lerpValue(a, b, t, easing = 'linear') {
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.map((value, index) => lerpValue(value, b[index], t, easing));
  }
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const out = {};
    for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
      out[key] = lerpValue(a[key], b[key], t, easing);
    }
    return out;
  }
  if (typeof a === 'string' && typeof b === 'string'
    && /^#[0-9a-f]{6}$/i.test(a) && /^#[0-9a-f]{6}$/i.test(b)) {
    return interpolateHexColor(a, b, evaluateEasing(easing, t));
  }
  if (typeof a === 'boolean' || typeof b === 'boolean') return t < 0.5 ? a : b;
  if (typeof a === 'number' && typeof b === 'number') {
    return a + (b - a) * evaluateEasing(easing, t);
  }
  return t < 0.5 ? a : b;
}

export function sampleTrack(track, time) {
  const keys = track?.keys || [];
  if (!keys.length) return undefined;
  if (time <= keys[0].time) return keys[0].value;
  const last = keys[keys.length - 1];
  if (time >= last.time) return last.value;
  for (let index = 0; index < keys.length - 1; index++) {
    const a = keys[index];
    const b = keys[index + 1];
    if (time < a.time || time > b.time) continue;
    const span = Math.max(1e-9, b.time - a.time);
    const t = (time - a.time) / span;
    // Easing belongs to the outgoing key: a `step` key holds its value until
    // the next key, regardless of how that next key leaves.
    return lerpValue(a.value, b.value, t, a.easing || b.easing || 'linear');
  }
  return last.value;
}

const PIVOT_PROPERTIES = new Set(['rotation', 'scale', 'transform']);

function finitePivot(value) {
  if (!Array.isArray(value) || value.length < 2) return null;
  const x = Number(value[0]);
  const y = Number(value[1]);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  const z = Number(value[2]);
  return [x, y, Number.isFinite(z) ? z : 0];
}

function addTrack(map, key, track, value) {
  if (!map.has(key)) map.set(key, {});
  const entry = map.get(key);
  entry[track.property] = value;
  if (track.part && PIVOT_PROPERTIES.has(track.property)) {
    const pivot = finitePivot(track.pivot);
    if (pivot) entry.pivot = pivot;
  }
}

export function sampleClip(clip, time) {
  if (!clip) return { time: 0, objects: new Map(), parts: new Map() };
  const duration = Math.max(1e-6, Number(clip.duration) || 1);
  const sampleTime = clip.loop === false
    ? Math.min(duration, Math.max(0, time))
    : ((time % duration) + duration) % duration;
  const objects = new Map();
  const parts = new Map();
  for (const track of clip.tracks || []) {
    const value = sampleTrack(track, sampleTime);
    if (value === undefined) continue;
    if (track.part) {
      addTrack(parts, `${track.target}|${track.part}`, track, value);
    } else {
      addTrack(objects, track.target, track, value);
    }
  }
  return { time: sampleTime, objects, parts };
}

function neutralTrackValue(property, peer) {
  switch (property) {
    case 'position':
    case 'rotation':
      return [0, 0, 0];
    case 'scale':
      return [1, 1, 1];
    case 'opacity':
      return 1;
    case 'visible':
      return true;
    case 'color':
      return '#ffffff';
    case 'transform':
      return { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] };
    default:
      if (Array.isArray(peer)) return peer.map(() => 0);
      return typeof peer === 'number' ? 0 : (peer ?? 0);
  }
}

/**
 * Blend two samples so a state transition can cross-fade. Properties present
 * only in the outgoing clip fade toward the neutral transform instead of
 * sticking at their last value and snapping when the transition ends; the
 * same rule applies to the incoming clip's properties fading in from neutral.
 */
export function blendSamples(a, b, weight) {
  const t = Math.max(0, Math.min(1, weight));
  if (!a) return b;
  if (!b) return a;
  const merge = (mapA, mapB) => {
    const out = new Map();
    const keys = new Set([...mapA.keys(), ...mapB.keys()]);
    for (const key of keys) {
      const valueA = mapA.get(key) || {};
      const valueB = mapB.get(key) || {};
      const merged = {};
      const pivot = finitePivot(valueA.pivot) || finitePivot(valueB.pivot);
      if (pivot) merged.pivot = pivot;
      const properties = new Set([...Object.keys(valueA), ...Object.keys(valueB)]
        .filter((property) => property !== 'pivot'));
      for (const property of properties) {
        const peer = valueA[property] ?? valueB[property];
        const start = valueA[property] ?? neutralTrackValue(property, peer);
        const end = valueB[property] ?? neutralTrackValue(property, peer);
        merged[property] = lerpValue(start, end, t);
      }
      out.set(key, merged);
    }
    return out;
  };
  return {
    time: t < 0.5 ? a.time : b.time,
    objects: merge(a.objects, b.objects),
    parts: merge(a.parts, b.parts),
  };
}

/**
 * Apply object-level offset tracks to the simulated base matrix. Position and
 * rotation keys are offsets; scale keys multiply the base scale.
 */
export function applyObjectTracks(baseMatrix, tracks = null) {
  if (!tracks) return baseMatrix;
  const base = M4.decompose(baseMatrix);
  const position = tracks.position
    ? base.position.map((value, index) => value + (Number(tracks.position[index]) || 0))
    : base.position;
  const rotation = tracks.rotation
    ? base.rotation.map((value, index) => value + (Number(tracks.rotation[index]) || 0))
    : base.rotation;
  const scale = tracks.scale
    ? base.scale.map((value, index) => value * (Number(tracks.scale[index]) ?? 1))
    : base.scale;
  return M4.composeMatrix(position, rotation, scale);
}

/**
 * Matrix inserted in a part's parent space from its sampled tracks.
 *
 * Rotation and scale act around the part's own pivot (the sampled `tracks.pivot`
 * or the fallback supplied by the caller), then position translates that pose.
 * Rotating around the parent origin made a keyed part orbit the whole document
 * and fly off its parent instead of turning in place.
 */
export function partMatrix(tracks = {}, fallbackPivot = null) {
  const transform = tracks.transform && typeof tracks.transform === 'object' ? tracks.transform : {};
  const position = tracks.position || transform.position || [0, 0, 0];
  const rotation = tracks.rotation || transform.rotation || [0, 0, 0];
  const scale = tracks.scale || transform.scale || [1, 1, 1];
  const pivot = finitePivot(tracks.pivot) || finitePivot(fallbackPivot) || [0, 0, 0];
  const translation = M4.translate(
    Number(position[0]) || 0,
    Number(position[1]) || 0,
    Number(position[2]) || 0,
  );
  const rotateScale = M4.composeMatrix(
    [0, 0, 0],
    [Number(rotation[0]) || 0, Number(rotation[1]) || 0, Number(rotation[2]) || 0],
    [Number(scale[0]) ?? 1, Number(scale[1]) ?? 1, Number(scale[2]) ?? 1],
  );
  const aroundPivot = M4.multiply(
    M4.multiply(M4.translate(pivot[0], pivot[1], pivot[2]), rotateScale),
    M4.translate(-pivot[0], -pivot[1], -pivot[2]),
  );
  return M4.multiply(translation, aroundPivot);
}

export function objectPartPlaces(sample, objectId, pivots = null) {
  if (!sample?.parts) return null;
  let places = null;
  const pivotFor = typeof pivots === 'function'
    ? pivots
    : (pivots ? (part) => pivots[part] : null);
  for (const [key, tracks] of sample.parts) {
    const separator = key.indexOf('|');
    if (separator < 0) continue;
    const target = key.slice(0, separator);
    const part = key.slice(separator + 1);
    if (target !== objectId || !part) continue;
    places = places || {};
    places[part] = partMatrix(tracks, pivotFor ? pivotFor(part) : null);
  }
  return places;
}

/**
 * Non-transform appearance sampled for an object's parts: opacity and
 * visibility. Part tracks in a clip already sample through `sampleClip` (and
 * blend through `blendSamples`); the renderers combine them with the object's
 * authored per-part overrides when building layers and quads.
 */
export function objectPartStates(sample, objectId) {
  if (!sample?.parts) return null;
  let states = null;
  for (const [key, tracks] of sample.parts) {
    const separator = key.indexOf('|');
    if (separator < 0) continue;
    const target = key.slice(0, separator);
    const part = key.slice(separator + 1);
    if (target !== objectId || !part) continue;
    if (tracks.opacity == null && tracks.visible == null) continue;
    states = states || {};
    const state = states[part] || {};
    if (tracks.opacity != null) {
      const value = Number(tracks.opacity);
      state.opacity = Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 1;
    }
    if (tracks.visible != null) state.visible = Boolean(tracks.visible);
    states[part] = state;
  }
  return states;
}

export function objectOpacity(tracks, fallback = 1) {
  if (!tracks || tracks.opacity == null) return fallback;
  return Math.max(0, Math.min(1, Number(tracks.opacity)));
}

export function objectVisible(tracks, fallback = true) {
  if (!tracks || tracks.visible == null) return fallback;
  return Boolean(tracks.visible);
}
