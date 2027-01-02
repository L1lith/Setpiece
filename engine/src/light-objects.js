// Scene light objects: authored record normalization, camera-style direction,
// and animation-aware conversion to the shared lighting model.
//
// A light is a regular scene object with kind 'light' and `light` settings. Its
// matrix places the light and its local +Z axis (the same forward axis a camera
// object uses) points where the light shines. Colour/intensity/position tracks
// come from the object's animation clip just like transform tracks.

import {
  DEFAULT_SHADOW_SOFTNESS,
  normalizeShadowQualityOverride,
} from './shadows.js';

export const LIGHT_OBJECT_TYPES = ['point', 'spot', 'directional'];
export const LIGHT_OBJECT_DEFAULT_TYPE = 'spot';
export const LIGHT_OBJECT_DEFAULT_COLOR = '#ffffff';
export const LIGHT_OBJECT_DEFAULT_INTENSITY = 2;
export const LIGHT_OBJECT_DEFAULT_RANGE = 600;
export const LIGHT_OBJECT_DEFAULT_CONE_ANGLE = 35;
export const LIGHT_OBJECT_DEFAULT_PENUMBRA = 0.45;
export const LIGHT_OBJECT_DEFAULT_SHADOW_SOFTNESS = DEFAULT_SHADOW_SOFTNESS;

const finite = (value, fallback) => {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
};
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

export function normalizeHexColor(value, fallback = '#ffffff') {
  const text = String(value || '').trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(text)) return text;
  if (/^#[0-9a-f]{3}$/.test(text)) {
    return `#${text.slice(1).split('').map((part) => part + part).join('')}`;
  }
  return fallback;
}

export function hexColorChannels(value, fallback = [255, 255, 255]) {
  const hex = normalizeHexColor(value, '');
  if (!hex) return fallback.slice();
  return [
    parseInt(hex.slice(1, 3), 16),
    parseInt(hex.slice(3, 5), 16),
    parseInt(hex.slice(5, 7), 16),
  ];
}

export function rgbChannelsToHex(rgb, fallback = '#ffffff') {
  if (!Array.isArray(rgb) || rgb.length < 3) return fallback;
  return `#${rgb.slice(0, 3).map((channel) => (
    clamp(Math.round(Number(channel) || 0), 0, 255).toString(16).padStart(2, '0')
  )).join('')}`;
}

export function interpolateHexColor(a, b, t) {
  const from = normalizeHexColor(a, '');
  const to = normalizeHexColor(b, '');
  if (!from || !to) return t < 0.5 ? a : b;
  const ca = hexColorChannels(from);
  const cb = hexColorChannels(to);
  return rgbChannelsToHex(ca.map((channel, index) => channel + (cb[index] - channel) * t));
}

export function defaultLightObjectLight(type = LIGHT_OBJECT_DEFAULT_TYPE) {
  return {
    type: LIGHT_OBJECT_TYPES.includes(type) ? type : LIGHT_OBJECT_DEFAULT_TYPE,
    color: LIGHT_OBJECT_DEFAULT_COLOR,
    intensity: LIGHT_OBJECT_DEFAULT_INTENSITY,
    range: LIGHT_OBJECT_DEFAULT_RANGE,
    coneAngle: LIGHT_OBJECT_DEFAULT_CONE_ANGLE,
    penumbra: LIGHT_OBJECT_DEFAULT_PENUMBRA,
    shadowSoftness: LIGHT_OBJECT_DEFAULT_SHADOW_SOFTNESS,
    shadowOnly: false,
    opacity: 1,
    shadowQuality: 'inherit',
    enabled: true,
  };
}

export function normalizeLightObjectLight(source = {}, fallback = null) {
  const base = { ...defaultLightObjectLight(), ...(fallback || {}) };
  const input = source && typeof source === 'object' ? source : {};
  const type = LIGHT_OBJECT_TYPES.includes(input.type)
    ? input.type
    : (LIGHT_OBJECT_TYPES.includes(input.kind) ? input.kind : base.type);
  return {
    type: LIGHT_OBJECT_TYPES.includes(type) ? type : LIGHT_OBJECT_DEFAULT_TYPE,
    color: normalizeHexColor(input.color, base.color),
    intensity: Math.max(0, finite(input.intensity ?? input.brightness, base.intensity)),
    range: Math.max(1, finite(input.range, base.range)),
    coneAngle: clamp(finite(input.coneAngle, base.coneAngle), 1, 89),
    penumbra: clamp(finite(input.penumbra, base.penumbra), 0, 1),
    shadowSoftness: clamp(finite(input.shadowSoftness, base.shadowSoftness), 0, 1),
    shadowOnly: (input.shadowOnly ?? base.shadowOnly) === true,
    opacity: clamp(finite(input.opacity ?? base.opacity, base.opacity), 0, 1),
    shadowQuality: normalizeShadowQualityOverride(input.shadowQuality, base.shadowQuality),
    enabled: input.enabled !== false,
  };
}

const normalize3 = (vector, fallback) => {
  const x = finite(vector?.[0], fallback[0]);
  const y = finite(vector?.[1], fallback[1]);
  const z = finite(vector?.[2], fallback[2]);
  const length = Math.hypot(x, y, z);
  if (length < 1e-9) return fallback.slice();
  return [x / length, y / length, z / length];
};

/** Local +Z of a light object matrix, matching the camera object's forward. */
export function lightObjectForward(matrix) {
  if (!Array.isArray(matrix) || matrix.length < 16) return [0, 0, 1];
  return normalize3([matrix[8], matrix[9], matrix[10]], [0, 0, 1]);
}

/** Apply sampled animation tracks to the authored light settings. */
export function resolveLightObjectSettings(lightObject, tracks = null) {
  const settings = normalizeLightObjectLight(lightObject?.light || lightObject);
  if (!tracks || typeof tracks !== 'object') return settings;
  if (tracks.color != null) {
    const color = normalizeHexColor(tracks.color, '');
    if (color) settings.color = color;
  }
  if (tracks.intensity != null) {
    settings.intensity = Math.max(0, finite(tracks.intensity, settings.intensity));
  }
  if (tracks.range != null) {
    settings.range = Math.max(1, finite(tracks.range, settings.range));
  }
  if (tracks.coneAngle != null) {
    settings.coneAngle = clamp(finite(tracks.coneAngle, settings.coneAngle), 1, 89);
  }
  if (tracks.penumbra != null) {
    settings.penumbra = clamp(finite(tracks.penumbra, settings.penumbra), 0, 1);
  }
  if (tracks.visible != null) settings.enabled = Boolean(tracks.visible) && settings.enabled;
  return settings;
}

/**
 * Convert one light object to a world light spec understood by
 * prepareLighting(). `matrix` is the display/sampled world matrix (position and
 * camera-style orientation); `tracks` are sampled object tracks, if any.
 */
export function lightObjectSpec(lightObject, matrix = null, tracks = null) {
  if (!lightObject) return null;
  const settings = resolveLightObjectSettings(lightObject, tracks);
  if (!settings.enabled) return null;
  const world = Array.isArray(matrix) && matrix.length === 16
    ? matrix
    : (Array.isArray(lightObject.matrix) && lightObject.matrix.length === 16
      ? lightObject.matrix
      : [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  const position = [finite(world[12], 0), finite(world[13], 0), finite(world[14], 0)];
  const forward = lightObjectForward(world);
  const target = [
    position[0] + forward[0] * 100,
    position[1] + forward[1] * 100,
    position[2] + forward[2] * 100,
  ];
  // prepareLighting() takes directional directions as the vector from a surface
  // toward the light, while spot directions point from the light to its target.
  // A camera-style light aims along local +Z, so the directional vector is the
  // opposite of forward.
  const direction = settings.type === 'directional'
    ? [-forward[0], -forward[1], -forward[2]]
    : forward;
  return {
    id: String(lightObject.id || 'light'),
    name: String(lightObject.name || lightObject.id || 'Light'),
    enabled: true,
    kind: settings.type,
    color: settings.color,
    intensity: settings.intensity,
    position,
    direction,
    target,
    range: settings.range,
    coneAngle: settings.coneAngle,
    penumbra: settings.penumbra,
    shadowSoftness: settings.shadowSoftness,
    shadowOnly: settings.shadowOnly === true,
    opacity: settings.opacity,
    shadowQuality: settings.shadowQuality,
    forward,
    source: 'scene',
  };
}

/**
 * Collect world light specs for the light objects in a document. Callers supply
 * matrix/tracks/visibility callbacks so the editor, runtime and Lili renderer
 * all share the same camera-style direction and animation rules.
 */
export function sceneLightSpecs(objects = [], {
  matrixFor = null,
  tracksFor = null,
  visible = null,
} = {}) {
  const specs = [];
  for (const object of objects || []) {
    if (!object || object.kind !== 'light') continue;
    if (visible && !visible(object)) continue;
    const matrix = matrixFor ? matrixFor(object) : object.matrix;
    const tracks = tracksFor ? tracksFor(object) : null;
    const spec = lightObjectSpec(object, matrix, tracks);
    if (spec) specs.push(spec);
  }
  return specs;
}

/** Camera-style 4x4 pose: position plus local +Z aimed at `target`. */
export function lightAimMatrix(position, target, up = [0, 1, 0]) {
  const to = normalize3([
    finite(target?.[0], 0) - finite(position?.[0], 0),
    finite(target?.[1], 0) - finite(position?.[1], 0),
    finite(target?.[2], 0) - finite(position?.[2], 0),
  ], [0, 0, 1]);
  let referenceUp = Array.isArray(up) && up.length >= 3 ? up : [0, 1, 0];
  const dotUp = to[0] * referenceUp[0] + to[1] * referenceUp[1] + to[2] * referenceUp[2];
  if (Math.abs(dotUp) > 0.999) referenceUp = Math.abs(to[1]) > 0.999 ? [0, 0, 1] : [0, 1, 0];
  let right = [
    referenceUp[1] * to[2] - referenceUp[2] * to[1],
    referenceUp[2] * to[0] - referenceUp[0] * to[2],
    referenceUp[0] * to[1] - referenceUp[1] * to[0],
  ];
  right = normalize3(right, [1, 0, 0]);
  const trueUp = [
    to[1] * right[2] - to[2] * right[1],
    to[2] * right[0] - to[0] * right[2],
    to[0] * right[1] - to[1] * right[0],
  ];
  return [
    right[0], right[1], right[2], 0,
    trueUp[0], trueUp[1], trueUp[2], 0,
    to[0], to[1], to[2], 0,
    finite(position?.[0], 0), finite(position?.[1], 0), finite(position?.[2], 0), 1,
  ];
}
