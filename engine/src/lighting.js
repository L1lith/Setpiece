// Scene lighting model shared by the edited WebGL2 shaders, the material graph
// compiler and the CPU reference.
//
// Lighting is opt-in through world.lighting.enabled so the default Rendered
// style keeps source vectors unlit. The model is deliberately small and
// deterministic: ambient + spherical-harmonic HDRI irradiance + up to eight
// directional/point/spot lights (including material-emitter point lights),
// Lambert diffuse and a Blinn-Phong highlight driven by roughness/metallic.
// The CPU oracle accepts optional direct-light shadow visibility from
// `shadows.js`; the retained GLSL lighting block stays vertex-lit/unshadowed.

import { evaluateIrradianceSH } from './hdr.js';
import {
  DEFAULT_SHADOW_QUALITY,
  DEFAULT_SHADOW_SOFTNESS,
  lightVisibility,
  normalizeShadowQuality,
  normalizeShadowQualityOverride,
  resolveShadowQuality,
} from './shadows.js';

export const MAX_LIGHTS = 8;
export const DEFAULT_LIGHT_DIRECTION = [0.45, 0.82, 0.36];
export const DEFAULT_LIGHT_POSITION = [80, 120, 80];
export const DEFAULT_LIGHT_TARGET = [0, 0, 0];
export const SUN_PATH_ROTATION = -40;

const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const finite = (value, fallback) => {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
};
const clamp01 = (value) => clamp(Number(value) || 0, 0, 1);

/**
 * Day/night sun path shared by the shader-pack renderer and the standard lit
 * path (fisheye camera bypass, exports). Iris exposes sunAngle = ticks / 24000;
 * BSL and Solas smooth it and assume their -40 degree sun path rotation.
 * `timeAngle`/`timeBrightness` may be overridden by pack custom uniforms.
 */
export function dayNightSunState(timeTicks = 6000, {
  timeAngle: angleOverride = null,
  timeBrightness: brightnessOverride = null,
} = {}) {
  const ticks = ((Number(timeTicks) || 0) % 24000 + 24000) % 24000;
  const sunAngle = ticks / 24000;
  const timeAngle = Number.isFinite(angleOverride) ? Number(angleOverride) : sunAngle;
  const timeBrightness = clamp01(Number.isFinite(brightnessOverride)
    ? Number(brightnessOverride)
    : Math.max(0, Math.sin(sunAngle * Math.PI * 2)));
  let ang = timeAngle - 0.25;
  ang -= Math.floor(ang);
  ang = (ang + (Math.cos(ang * Math.PI) * -0.5 + 0.5 - ang) / 3) * Math.PI * 2;
  const path = (SUN_PATH_ROTATION * Math.PI) / 180;
  const rawSun = [-Math.sin(ang), Math.cos(ang) * Math.cos(path), Math.cos(ang) * -Math.sin(path)];
  const sunLength = Math.hypot(rawSun[0], rawSun[1], rawSun[2]) || 1;
  const sunDir = rawSun.map((value) => value / sunLength);
  const sunUp = timeAngle < 0.5325 || timeAngle > 0.9675;
  const lightDir = sunUp ? sunDir : sunDir.map((value) => -value);
  return {
    ticks,
    sunAngle,
    timeAngle,
    timeBrightness,
    sunDir,
    lightDir,
    sunUp,
  };
}

export function hexToLinearRgb(value, fallback = [1, 1, 1]) {
  const text = String(value || '').trim().toLowerCase();
  const match = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/.exec(text);
  if (!match) return fallback.slice();
  let digits = match[1];
  if (digits.length === 3) digits = digits.split('').map((part) => part + part).join('');
  const channels = [0, 2, 4].map((offset) => parseInt(digits.slice(offset, offset + 2), 16) / 255);
  return channels.map((channel) => (
    channel <= 0.04045 ? channel / 12.92 : Math.pow((channel + 0.055) / 1.055, 2.4)
  ));
}

export function linearRgbToHex(rgb) {
  return `#${rgb.slice(0, 3).map((value) => {
    const c = clamp(Number(value) || 0, 0, 1);
    const srgb = c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
    return Math.round(clamp(srgb, 0, 1) * 255).toString(16).padStart(2, '0');
  }).join('')}`;
}

export function normalize3(vector, fallback = [0, 0, 1]) {
  const x = finite(vector?.[0], fallback[0]);
  const y = finite(vector?.[1], fallback[1]);
  const z = finite(vector?.[2], fallback[2]);
  const length = Math.hypot(x, y, z);
  if (length < 1e-8) return fallback.slice();
  return [x / length, y / length, z / length];
}

export function normalizeWorldLight(light = {}, index = 0) {
  const kind = light.kind === 'point' || light.kind === 'spot' ? light.kind : 'directional';
  const direction = normalize3(light.direction || DEFAULT_LIGHT_DIRECTION, DEFAULT_LIGHT_DIRECTION);
  const position = [
    finite(light.position?.[0], DEFAULT_LIGHT_POSITION[0]),
    finite(light.position?.[1], DEFAULT_LIGHT_POSITION[1]),
    finite(light.position?.[2], DEFAULT_LIGHT_POSITION[2]),
  ];
  const target = [
    finite(light.target?.[0], DEFAULT_LIGHT_TARGET[0]),
    finite(light.target?.[1], DEFAULT_LIGHT_TARGET[1]),
    finite(light.target?.[2], DEFAULT_LIGHT_TARGET[2]),
  ];
  const coneAngle = clamp(finite(light.coneAngle, 35), 1, 89);
  const penumbra = clamp(finite(light.penumbra, 0.45), 0, 1);
  return {
    id: String(light.id || `light${index + 1}`),
    name: String(light.name || `Light ${index + 1}`),
    enabled: light.enabled !== false,
    kind,
    color: String(light.color || '#ffffff'),
    intensity: Math.max(0, finite(light.intensity, 1)),
    direction,
    position,
    target,
    range: Math.max(1, finite(light.range, 500)),
    coneAngle,
    penumbra,
    shadowSoftness: clamp(finite(light.shadowSoftness, DEFAULT_SHADOW_SOFTNESS), 0, 1),
    // Shadow-only lights keep their authored geometry, colour, intensity and
    // softness for the shadow oracle but contribute no light; instead their
    // blocked would-be direct contribution darkens existing lighting.
    shadowOnly: light.shadowOnly === true,
    opacity: clamp(finite(light.opacity, 1), 0, 1),
    shadowQuality: normalizeShadowQualityOverride(light.shadowQuality, 'inherit'),
  };
}

/**
 * Build render-ready lighting data. `emitters` is an optional list of
 * material-driven object lights `{ color:[r,g,b] (linear), intensity, position,
 * range }` appended after the authored world lights.
 */
export function prepareLighting(world = {}, environment = null, options = {}) {
  const lighting = world?.lighting || {};
  const hdri = world?.hdri || {};
  const enabled = Boolean(lighting.enabled);
  const exposure = Math.max(0, finite(lighting.exposure, 1));
  const ambient = hexToLinearRgb(lighting.ambientColor || '#ffffff').map(
    (channel) => channel * Math.max(0, finite(lighting.ambientIntensity, 0.15)),
  );
  const hdriLightingIntensity = Math.max(0, finite(hdri.lightingIntensity ?? hdri.intensity, 1));
  const envStrength = hdri.lighting === false
    ? 0
    : hdriLightingIntensity * Math.max(0, finite(lighting.environmentIntensity, 1));
  const envSH = environment && envStrength > 0 && options.envSH
    ? options.envSH.map((entry) => entry.map((channel) => channel * envStrength))
    : environment && envStrength > 0
      ? prepareEnvironmentSH(environment, hdri.rotation)
      : null;
  const shadowQuality = normalizeShadowQuality(lighting.shadowQuality, DEFAULT_SHADOW_QUALITY);
  const lights = [];
  for (const raw of Array.isArray(lighting.lights) ? lighting.lights : []) {
    const light = normalizeWorldLight(raw, lights.length);
    if (!light.enabled) continue;
    lights.push(prepareLight(light, shadowQuality));
  }
  // Caller-supplied lights (e.g. the day/night sun when a shader pack is
  // bypassed under a fisheye camera) come after authored world lights.
  for (const raw of Array.isArray(options.extraLights) ? options.extraLights : []) {
    if (lights.length >= MAX_LIGHTS) break;
    const light = normalizeWorldLight(raw, lights.length);
    if (!light.enabled) continue;
    lights.push(prepareLight(light, shadowQuality));
  }
  const emitterBoost = Math.max(0, finite(lighting.emitterStrength, 4));
  for (const emitter of options.emitters || []) {
    if (!emitter || lights.length >= MAX_LIGHTS) break;
    const intensity = Math.max(0, finite(emitter.intensity, 1)) * emitterBoost;
    if (intensity <= 0) continue;
    const color = (emitter.color || [1, 1, 1]).map((value) => Math.max(0, Number(value) || 0) * intensity);
    const position = emitter.position || [0, 0, 0];
    lights.push({
      kind: 'point',
      type: 1,
      color,
      position: [finite(position[0], 0), finite(position[1], 0), finite(position[2], 0)],
      direction: [0, 0, 1],
      range: Math.max(1, finite(emitter.range, 500)),
      cosOuter: -1,
      cosInner: -1,
      shadowSoftness: DEFAULT_SHADOW_SOFTNESS,
      shadowOnly: false,
      opacity: 1,
      shadowQuality,
      source: emitter.source || 'emitter',
    });
  }
  return {
    enabled,
    exposure,
    ambient: enabled ? ambient : [1, 1, 1],
    envSH: enabled && envSH ? envSH : null,
    envStrength: enabled ? envStrength : 0,
    lights: enabled ? lights.slice(0, MAX_LIGHTS) : [],
    emitterStrength: emitterBoost,
    shadowQuality: enabled ? shadowQuality : DEFAULT_SHADOW_QUALITY,
  };
}

function prepareEnvironmentSH(environment, rotation) {
  // Imported lazily avoided; environmentIrradianceSH is tiny and deterministic.
  return environment ? environmentIrradianceSH(environment, rotation) : null;
}

import { environmentIrradianceSH } from './hdr.js';

function prepareLight(light, worldShadowQuality = DEFAULT_SHADOW_QUALITY) {
  const opacity = clamp(finite(light.opacity, 1), 0, 1);
  const color = hexToLinearRgb(light.color, [1, 1, 1]).map(
    (channel) => channel * light.intensity * opacity,
  );
  const shadowSoftness = clamp(finite(light.shadowSoftness, DEFAULT_SHADOW_SOFTNESS), 0, 1);
  const shadowOnly = light.shadowOnly === true;
  const shadowQuality = resolveShadowQuality(light.shadowQuality, worldShadowQuality);
  if (light.kind === 'directional') {
    return {
      kind: 'directional', type: 0, color,
      position: [0, 0, 0],
      direction: light.direction,
      range: 0, cosOuter: -1, cosInner: -1,
      shadowSoftness,
      shadowOnly,
      opacity,
      shadowQuality,
      source: 'world',
    };
  }
  const toTarget = [
    light.target[0] - light.position[0],
    light.target[1] - light.position[1],
    light.target[2] - light.position[2],
  ];
  const direction = light.kind === 'spot'
    ? normalize3(light.direction || toTarget, [0, -1, 0])
    : [0, 0, 1];
  const outer = light.coneAngle * Math.PI / 180;
  const inner = outer * (1 - light.penumbra);
  return {
    kind: light.kind,
    type: light.kind === 'spot' ? 2 : 1,
    color,
    position: light.position,
    direction,
    range: light.range,
    cosOuter: Math.cos(outer),
    cosInner: Math.cos(inner),
    shadowSoftness,
    shadowOnly,
    opacity,
    shadowQuality,
    source: 'world',
  };
}

/** Uniform arrays consumed by runtime/backend-webgl2.js and the graph shader. */
export function lightingUniforms(lighting) {
  const active = lighting?.enabled ? lighting : null;
  const lights = active?.lights || [];
  const pos = new Float32Array(MAX_LIGHTS * 3);
  const dir = new Float32Array(MAX_LIGHTS * 3);
  const color = new Float32Array(MAX_LIGHTS * 3);
  const params = new Float32Array(MAX_LIGHTS * 4);
  const shadowOnly = new Float32Array(MAX_LIGHTS);
  lights.forEach((light, index) => {
    pos.set(light.position, index * 3);
    dir.set(light.direction, index * 3);
    color.set(light.color, index * 3);
    params.set([light.type, light.range, light.cosOuter, light.cosInner], index * 4);
    shadowOnly[index] = light.shadowOnly ? 1 : 0;
  });
  const env = new Float32Array(9 * 3);
  if (active?.envSH) {
    active.envSH.forEach((coeff, index) => env.set(coeff, index * 3));
  }
  const voxelStart = lights.findIndex((light) => light.source === 'voxel');
  return {
    enabled: active ? 1 : 0,
    envEnabled: active?.envSH ? 1 : 0,
    exposure: Number(active?.exposure ?? 1),
    ambient: active?.ambient || [1, 1, 1],
    env,
    lightCount: lights.length,
    baseLightCount: voxelStart >= 0 ? voxelStart : lights.length,
    voxelLightCount: voxelStart >= 0 ? lights.length - voxelStart : 0,
    pos, dir, color, params, shadowOnly,
  };
}

export function evaluateEnvironmentIrradiance(lighting, normal) {
  if (!lighting?.enabled || !lighting.envSH) return [0, 0, 0];
  return evaluateIrradianceSH(lighting.envSH, normal);
}

/**
 * CPU reference for the shader lighting equation. Inputs/outputs are linear
 * RGB; callers convert to/from sRGB. This is the oracle for tools and the
 * non-GL graph preview.
 */
export function evaluateLightingFactor({
  normal,
  worldPos = [0, 0, 0],
  viewDir = [0, 0, 1],
  roughness = 0.6,
  metallic = 0,
  specularLevel = 0.5,
  lighting,
  shadows = null,
  receiverId = null,
}) {
  if (!lighting?.enabled) return [1, 1, 1];
  const rawN = normalize3(normal, [0, 0, 1]);
  const v = normalize3(viewDir, [0, 0, 1]);
  // Artwork planes are two-sided (SVG/raster/shape have no back-face culling
  // and a plane rotated to face the camera can present either side). Shade the
  // side the viewer actually sees: without this, a planar object with local +Z
  // pointing away from the camera was lit as if facing away (only ambient or
  // lit through the sheet from behind), so walls/bed tops went dark while
  // back-lit planes popped bright. Front-facing closed surfaces already have
  // dot(N, V) > 0, so this is a no-op for them.
  const facing = rawN[0] * v[0] + rawN[1] * v[1] + rawN[2] * v[2];
  const n = facing < 0 ? [-rawN[0], -rawN[1], -rawN[2]] : rawN;
  const rough = clamp(Number(roughness) || 0, 0, 1);
  const metal = clamp(Number(metallic) || 0, 0, 1);
  const specularScale = clamp((Number.isFinite(Number(specularLevel)) ? Number(specularLevel) : 0.5) * 2, 0, 2);
  const env = evaluateEnvironmentIrradiance(lighting, n);
  const light = [
    lighting.ambient[0] + env[0],
    lighting.ambient[1] + env[1],
    lighting.ambient[2] + env[2],
  ];
  const specular = [0, 0, 0];
  // Shadow-only lights contribute no direct radiance. Inside their shadow
  // they subtract the direct diffuse/specular they would have added, so the
  // shadow silhouette appears relative to whatever ambient/environment/other
  // lights already lit the surface; unblocked or out-of-cone surfaces are
  // unchanged. This matches the retained shadow shader's per-light mode.
  const blocked = [0, 0, 0];
  const base = 1 - metal * 0.35;
  for (const entry of lighting.lights) {
    let L;
    let attenuation = 1;
    if (entry.kind === 'directional') {
      L = entry.direction;
    } else {
      const dx = entry.position[0] - worldPos[0];
      const dy = entry.position[1] - worldPos[1];
      const dz = entry.position[2] - worldPos[2];
      const distance = Math.hypot(dx, dy, dz);
      if (distance < 1e-5) continue;
      L = [dx / distance, dy / distance, dz / distance];
      const ratio = distance / Math.max(1e-4, entry.range);
      attenuation = 1 / (1 + ratio * ratio);
      if (entry.kind === 'spot') {
        const cosAngle = -(L[0] * entry.direction[0] + L[1] * entry.direction[1] + L[2] * entry.direction[2]);
        const cone = clamp((cosAngle - entry.cosOuter) / Math.max(1e-5, entry.cosInner - entry.cosOuter), 0, 1);
        attenuation *= cone * cone;
      }
    }
    if (attenuation <= 0) continue;
    const ndotl = Math.max(0, n[0] * L[0] + n[1] * L[1] + n[2] * L[2]);
    if (ndotl <= 0) continue;
    const visibility = shadows
      ? lightVisibility({ shadows, worldPos, light: entry, receiverId })
      : 1;
    if (entry.shadowOnly) {
      if (!shadows || visibility >= 1) continue;
      const h = normalize3([L[0] + v[0], L[1] + v[1], L[2] + v[2]], [0, 0, 1]);
      const ndoth = Math.max(0, n[0] * h[0] + n[1] * h[1] + n[2] * h[2]);
      const shininess = 4 + (1 - rough) * (1 - rough) * 180;
      const missing = 1 - visibility;
      const lostSpec = Math.pow(ndoth, shininess) * (0.08 + (1 - rough) * 0.42)
        * ndotl * attenuation * specularScale * missing;
      const lostDiffuse = attenuation * ndotl * missing;
      blocked[0] += entry.color[0] * (base * lostDiffuse + lostSpec);
      blocked[1] += entry.color[1] * (base * lostDiffuse + lostSpec);
      blocked[2] += entry.color[2] * (base * lostDiffuse + lostSpec);
      continue;
    }
    if (visibility <= 0) continue;
    light[0] += entry.color[0] * attenuation * ndotl * visibility;
    light[1] += entry.color[1] * attenuation * ndotl * visibility;
    light[2] += entry.color[2] * attenuation * ndotl * visibility;
    const h = normalize3([L[0] + v[0], L[1] + v[1], L[2] + v[2]], [0, 0, 1]);
    const ndoth = Math.max(0, n[0] * h[0] + n[1] * h[1] + n[2] * h[2]);
    const shininess = 4 + (1 - rough) * (1 - rough) * 180;
    const spec = Math.pow(ndoth, shininess) * (0.08 + (1 - rough) * 0.42) * ndotl * attenuation * visibility * specularScale;
    specular[0] += entry.color[0] * spec;
    specular[1] += entry.color[1] * spec;
    specular[2] += entry.color[2] * spec;
  }
  const exposure = Math.max(0, Number(lighting.exposure) || 1);
  return [0, 1, 2].map((channel) => Math.max(0,
    (base * light[channel] + specular[channel] - blocked[channel]) * exposure,
  ));
}

/**
 * CPU reference for the shader lighting equation. Inputs/outputs are linear
 * RGB; callers convert to/from sRGB. This is the oracle for tools and the
 * non-GL graph preview. The lighting factor is not clamped before multiplying
 * the albedo, so bright HDRI/lights do not wash dark artwork to white.
 */
export function shadeSurface({
  baseColor,
  normal,
  worldPos = [0, 0, 0],
  viewDir = [0, 0, 1],
  roughness = 0.6,
  metallic = 0,
  specularLevel = 0.5,
  emission = [0, 0, 0],
  lighting,
  shadows = null,
  receiverId = null,
}) {
  const base = baseColor || [0, 0, 0];
  if (!lighting?.enabled) return base.slice(0, 3);
  const factor = evaluateLightingFactor({
    normal, worldPos, viewDir, roughness, metallic, specularLevel, lighting, shadows, receiverId,
  });
  const exposure = Math.max(0, Number(lighting.exposure) || 1);
  return [0, 1, 2].map((channel) => clamp(
    base[channel] * factor[channel] + (emission?.[channel] || 0) * exposure,
    0, 1,
  ));
}

export function srgbChannelToLinear(value) {
  // Gamma-2 approximation: matches the lit shaders and avoids expensive pow()
  // per channel on software GPUs (the lit WebGL2 frame measured 26 FPS with
  // pow-based sRGB, 60 FPS with this approximation). Unlit rendering never
  // touches this path, so source-vector pixels stay exact.
  const c = Number(value) || 0;
  return c * c;
}

export function linearChannelToSrgb(value) {
  const c = clamp(Number(value) || 0, 0, 1);
  return Math.sqrt(c);
}

// Shared GLSL lighting block. The shader supplies the uniforms and calls
// surfaceLighting() in linear RGB, then encodes back to sRGB.
export const LIGHTING_UNIFORMS_GLSL = `
uniform int u_lighting_enabled;
uniform float u_exposure;
uniform vec3 u_ambient;
uniform vec3 u_env_sh[9];
uniform int u_light_count;
uniform int u_env_enabled;
uniform vec3 u_light_pos[8];
uniform vec3 u_light_dir[8];
uniform vec3 u_light_color[8];
uniform vec4 u_light_params[8];
uniform float u_light_shadow_only[8];
`;

export const LIGHTING_FUNCTIONS_GLSL = `
vec3 envIrradiance(vec3 n) {
  if (u_lighting_enabled == 0) return vec3(1.0);
  if (u_env_enabled == 0) return vec3(0.0);
  float b0 = 0.282095;
  float b1 = 0.488603 * n.y;
  float b2 = 0.488603 * n.z;
  float b3 = 0.488603 * n.x;
  float b4 = 1.092548 * n.x * n.y;
  float b5 = 1.092548 * n.y * n.z;
  float b6 = 0.315392 * (3.0 * n.z * n.z - 1.0);
  float b7 = 1.092548 * n.x * n.z;
  float b8 = 0.546274 * (n.x * n.x - n.y * n.y);
  return u_env_sh[0] * b0 + u_env_sh[1] * b1 + u_env_sh[2] * b2
    + u_env_sh[3] * b3 + u_env_sh[4] * b4 + u_env_sh[5] * b5
    + u_env_sh[6] * b6 + u_env_sh[7] * b7 + u_env_sh[8] * b8;
}
vec3 linearToOutput(vec3 c) {
  return sqrt(clamp(c, 0.0, 1.0));
}
vec3 lightingFactorSpec(vec3 worldPos, vec3 normal, vec3 viewDir, float roughness, float metallic, float specularLevel) {
  if (u_lighting_enabled == 0) return vec3(1.0);
  vec3 N = normalize(normal);
  vec3 V = normalize(viewDir);
  // Two-sided artwork: shade the face toward the viewer.
  if (dot(N, V) < 0.0) N = -N;
  float rough = clamp(roughness, 0.0, 1.0);
  float metal = clamp(metallic, 0.0, 1.0);
  float specScale = clamp(specularLevel * 2.0, 0.0, 2.0);
  vec3 light = u_ambient + envIrradiance(N);
  vec3 specular = vec3(0.0);
  for (int i = 0; i < u_light_count; i++) {
    if (u_light_shadow_only[i] > 0.5) continue;
    vec4 params = u_light_params[i];
    vec3 L;
    float attenuation = 1.0;
    if (params.x < 0.5) {
      L = normalize(u_light_dir[i]);
    } else {
      vec3 delta = u_light_pos[i] - worldPos;
      float distance = length(delta);
      if (distance < 1e-5) continue;
      L = delta / distance;
      float ratio = distance / max(params.y, 1e-4);
      attenuation = 1.0 / (1.0 + ratio * ratio);
      if (params.x > 1.5) {
        float cosAngle = -dot(L, normalize(u_light_dir[i]));
        float cone = clamp((cosAngle - params.z) / max(params.w - params.z, 1e-5), 0.0, 1.0);
        attenuation *= cone * cone;
      }
    }
    float ndotl = max(dot(N, L), 0.0);
    if (ndotl <= 0.0) continue;
    vec3 radiance = u_light_color[i] * attenuation;
    light += radiance * ndotl;
    vec3 H = normalize(L + V);
    float ndoth = max(dot(N, H), 0.0);
    float shininess = 4.0 + (1.0 - rough) * (1.0 - rough) * 180.0;
    float spec = pow(ndoth, shininess) * (0.08 + (1.0 - rough) * 0.42) * ndotl * attenuation * specScale;
    specular += u_light_color[i] * spec;
  }
  return ((1.0 - metal * 0.35) * light + specular) * u_exposure;
}
vec3 lightingFactor(vec3 worldPos, vec3 normal, vec3 viewDir, float roughness, float metallic) {
  return lightingFactorSpec(worldPos, normal, viewDir, roughness, metallic, 0.5);
}
vec3 surfaceLightingSpec(vec3 albedo, vec3 worldPos, vec3 normal, vec3 viewDir,
    float roughness, float metallic, vec3 emission, float specularLevel) {
  if (u_lighting_enabled == 0) return albedo;
  vec3 factor = lightingFactorSpec(worldPos, normal, viewDir, roughness, metallic, specularLevel);
  return clamp(albedo * factor + emission * u_exposure, 0.0, 1.0);
}
vec3 surfaceLighting(vec3 albedo, vec3 worldPos, vec3 normal, vec3 viewDir,
    float roughness, float metallic, vec3 emission) {
  return surfaceLightingSpec(albedo, worldPos, normal, viewDir, roughness, metallic, emission, 0.5);
}
`;
