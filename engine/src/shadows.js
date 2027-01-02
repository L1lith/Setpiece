// Direct-light shadow occlusion shared by the CPU lighting oracle.
//
// Shadows are evaluated from the same light specs the lighting model uses, so
// point/spot/directional light objects and world lights all cast the same
// shadow. A shadow caster is a parallelogram in world space (a flat artwork
// plane, a cube face or an extrusion wall face); the ray test is exact and
// two-sided, matching the two-sided planar artwork lighting model.
//
// Each light can soften its shadow with `shadowSoftness` in 0..1: rays from a
// surface point sweep a cone whose angular radius scales up to
// MAX_SHADOW_SOFTNESS_ANGLE degrees. Instead of noisy multi-sampling, each
// occluder quad is intersected analytically with the light cone at the center
// ray's hit plane. The cone cuts that plane in an ellipse: radius
// t * tan(alpha) across the incidence plane and t * tan(alpha) / |cos
// incidence| along the in-plane projection of the light ray. The fraction of
// the ellipse inside the quad's two edge slabs (using the ellipse support
// radius along each edge normal) gives a smooth, deterministic penumbra: full
// umbra deep inside, full light outside the tangent cone, and contact-hardening
// with distance. Treating the ellipse as a circle either spikes a grazing
// occluder or collapses its penumbra to a hard stripe (invariant 269).
//
// Retained WebGL2 bakes this same visibility into cached receiver lightmaps
// (invariant 273) before sampling them per fragment; the CPU/legacy compositor
// and CPU exports call this oracle per shaded pixel.

const EPSILON = 1e-9;

export const DEFAULT_SHADOW_SOFTNESS = 0.35;
export const MAX_SHADOW_SOFTNESS_ANGLE = 25; // degrees at shadowSoftness = 1
// Retained WebGL2 shadow detail levels (invariant 273 lightmaps). Medium is
// the historical 128 px lightmap / 32-receiver-grid setting so existing
// projects keep their cost; higher levels raise the baked visibility texture
// and receiver mesh density. Per-light overrides resolve to the strongest
// level among active lights for a receiver (one packed lightmap serves all
// channels).
export const DEFAULT_SHADOW_QUALITY = 'medium';
export const SHADOW_QUALITY_LEVELS = Object.freeze(['low', 'medium', 'high', 'ultra']);
export const SHADOW_QUALITY_SIDES = Object.freeze({ low: 64, medium: 128, high: 256, ultra: 512 });
const SHADOW_QUALITY_GRID_MAX = Object.freeze({ low: 16, medium: 32, high: 48, ultra: 64 });
const DEG_TO_RAD = Math.PI / 180;

export function normalizeShadowQuality(value, fallback = DEFAULT_SHADOW_QUALITY) {
  const text = String(value || '').trim().toLowerCase();
  if (SHADOW_QUALITY_LEVELS.includes(text)) return text;
  const base = String(fallback || '').trim().toLowerCase();
  return SHADOW_QUALITY_LEVELS.includes(base) ? base : DEFAULT_SHADOW_QUALITY;
}

export function normalizeShadowQualityOverride(value, fallback = 'inherit') {
  const text = String(value || '').trim().toLowerCase();
  if (text === 'inherit' || SHADOW_QUALITY_LEVELS.includes(text)) return text;
  const base = String(fallback || '').trim().toLowerCase();
  return base === 'inherit' || SHADOW_QUALITY_LEVELS.includes(base) ? base : 'inherit';
}

export function resolveShadowQuality(override, worldQuality = DEFAULT_SHADOW_QUALITY) {
  const normalized = normalizeShadowQualityOverride(override);
  return normalized === 'inherit' ? normalizeShadowQuality(worldQuality) : normalized;
}

export function shadowQualitySide(quality) {
  return SHADOW_QUALITY_SIDES[normalizeShadowQuality(quality)];
}

export function shadowLightingQuality(lights = []) {
  let best = null;
  let bestRank = -1;
  for (const light of lights || []) {
    const quality = normalizeShadowQuality(light?.shadowQuality, DEFAULT_SHADOW_QUALITY);
    const rank = SHADOW_QUALITY_LEVELS.indexOf(quality);
    if (rank > bestRank) {
      best = quality;
      bestRank = rank;
    }
  }
  return best || DEFAULT_SHADOW_QUALITY;
}

export function shadowReceiverGrid(quality, maxEdge) {
  const maxGrid = SHADOW_QUALITY_GRID_MAX[normalizeShadowQuality(quality)];
  return Math.max(8, Math.min(maxGrid, Math.ceil(Math.max(0, Number(maxEdge) || 0) / 10)));
}

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

const cross = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];

const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

function normalize3(vector) {
  const length = Math.hypot(vector[0], vector[1], vector[2]) || 1;
  return [vector[0] / length, vector[1] / length, vector[2] / length];
}

/**
 * Fraction of a disk of `radius` on the inside side of a half-plane whose
 * boundary is `distance` from the disk centre (positive = centre inside).
 * This is the exact circular-segment CDF: 0 at or beyond `-radius`, 0.5 at
 * the edge, 1 at or beyond `+radius`, with zero slope at both tangent ends so
 * the penumbra fades smoothly instead of showing a hard band.
 */
function diskHalfPlaneFraction(distance, radius) {
  if (!(radius > 1e-6)) return distance >= 0 ? 1 : 0;
  const x = clamp(distance / radius, -1, 1);
  return 0.5 + (x * Math.sqrt(Math.max(0, 1 - x * x)) + Math.asin(x)) / Math.PI;
}

/**
 * Four world-space corners of an entry's local rectangle `[0, width] x
 * [0, height]` at z = 0. `root` already includes `artworkPlacement(doc)`, so
 * user-space corners map straight onto the oriented artwork plane.
 */
export function shadowQuadCorners(root, width, height) {
  const w = Number(width) || 0;
  const h = Number(height) || 0;
  const local = [[0, 0], [w, 0], [w, h], [0, h]];
  return local.map(([x, y]) => [
    root[0] * x + root[4] * y + root[12],
    root[1] * x + root[5] * y + root[13],
    root[2] * x + root[6] * y + root[14],
  ]);
}

/**
 * Build a render-ready shadow context from world-space quads
 * `{ id, corners, alphaTest? }`.
 *
 * `id` identifies the entry that produced the quad; a receiver skips occluders
 * with its own id so a plane never self-shadows while the other faces of a
 * closed cube/extrusion still occlude it. `alphaTest(u, v)` is optional and
 * receives normalized quad coordinates when an occluder has a coverage mask;
 * it may return a boolean (binary cutout) or a 0..1 coverage value for
 * antialiased raster edges.
 */
function alphaAt(occluder, u, v) {
  if (!occluder.alphaTest) return 1;
  const value = occluder.alphaTest(u, v);
  if (typeof value === 'number') return clamp(Number.isFinite(value) ? value : 0, 0, 1);
  return value ? 1 : 0;
}

// Five spots inside the unit disk for soft cutout coverage. Sampling the mask
// only at the cone centre produced a hard, low-resolution silhouette; a
// cross pattern approximates the cone's partial coverage at the same edge
// cost class as the binary test.
const ALPHA_SAMPLES = [[0, 0], [0.72, 0], [-0.72, 0], [0, 0.72], [0, -0.72]];
export function buildShadowContext(quads = []) {
  const occluders = [];
  for (const quad of quads || []) {
    const corners = quad?.corners;
    if (!Array.isArray(corners) || corners.length !== 4) continue;
    const [p0, p1, , p3] = corners;
    const u = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]];
    const v = [p3[0] - p0[0], p3[1] - p0[1], p3[2] - p0[2]];
    const normal = cross(u, v);
    const uu = dot(u, u);
    const vv = dot(v, v);
    if (dot(normal, normal) <= EPSILON || uu <= EPSILON || vv <= EPSILON) continue;
    const uv = dot(u, v);
    occluders.push({
      id: quad.id == null ? '' : String(quad.id),
      p0: [p0[0], p0[1], p0[2]],
      u,
      v,
      normal,
      normalLength: Math.sqrt(dot(normal, normal)),
      uu,
      vv,
      uv,
      lenU: Math.sqrt(uu),
      lenV: Math.sqrt(vv),
      alphaTest: typeof quad.alphaTest === 'function' ? quad.alphaTest : null,
    });
  }
  const key = occluders.length
    ? occluders.map((occluder) => `${occluder.id}:${occluder.p0.map((value) => value.toFixed(3)).join(',')}:${occluder.u.map((value) => value.toFixed(3)).join(',')}:${occluder.v.map((value) => value.toFixed(3)).join(',')}`).join('|')
    : '';
  return { enabled: occluders.length > 0, occluders, key };
}

/**
 * Visibility (1 = lit, 0 = fully occluded, fractional in a soft penumbra) of
 * one light at a surface point. `light` is a prepared lighting entry (direction
 * points surface -> light for directional lights; position is the source for
 * point/spot lights). `light.shadowSoftness` 0 gives crisp hard shadows; 1
 * spreads the penumbra to MAX_SHADOW_SOFTNESS_ANGLE degrees.
 */
export function lightVisibility({ shadows, worldPos, light, receiverId = null }) {
  const occluders = shadows?.occluders;
  if (!shadows?.enabled || !occluders?.length || !light) return 1;
  let direction;
  let maxDistance = Infinity;
  if (light.kind === 'directional') {
    const raw = light.direction || [0, 1, 0];
    const length = Math.hypot(raw[0], raw[1], raw[2]) || 1;
    direction = [raw[0] / length, raw[1] / length, raw[2] / length];
  } else {
    const dx = light.position[0] - worldPos[0];
    const dy = light.position[1] - worldPos[1];
    const dz = light.position[2] - worldPos[2];
    const distance = Math.hypot(dx, dy, dz);
    if (distance <= 1e-5) return 1;
    direction = [dx / distance, dy / distance, dz / distance];
    maxDistance = distance;
  }
  // Step off the receiver plane toward the light. The bias scales with the
  // ray length so a 100-unit room and a 5000-unit terrain both clear surfaces
  // without detaching contact shadows noticeably.
  const bias = Math.max(0.05, Math.min(1.5, (Number.isFinite(maxDistance) ? maxDistance : 400) * 0.001));
  const origin = [
    worldPos[0] + direction[0] * bias,
    worldPos[1] + direction[1] * bias,
    worldPos[2] + direction[2] * bias,
  ];
  const limit = Number.isFinite(maxDistance) ? maxDistance - bias : Infinity;
  const receiver = receiverId == null ? '' : String(receiverId);
  const softness = clamp(Number(light.shadowSoftness ?? 0), 0, 1);
  const soft = softness > 1e-4;
  const softAngleTan = soft
    ? Math.tan(softness * MAX_SHADOW_SOFTNESS_ANGLE * DEG_TO_RAD)
    : 0;
  let occlusion = 0;
  for (const occluder of occluders) {
    if (receiver && occluder.id === receiver) continue;
    const normal = occluder.normal;
    const denominator = dot(normal, direction);
    if (Math.abs(denominator) <= EPSILON) continue;
    const toPlane = [
      occluder.p0[0] - origin[0],
      occluder.p0[1] - origin[1],
      occluder.p0[2] - origin[2],
    ];
    const t = dot(normal, toPlane) / denominator;
    if (t <= 0 || t >= limit) continue;
    const hit = [
      origin[0] + direction[0] * t - occluder.p0[0],
      origin[1] + direction[1] * t - occluder.p0[1],
      origin[2] + direction[2] * t - occluder.p0[2],
    ];
    // Local affine coordinates in the (possibly non-orthogonal) quad basis.
    const hitU = dot(hit, occluder.u);
    const hitV = dot(hit, occluder.v);
    const det = occluder.uu * occluder.vv - occluder.uv * occluder.uv;
    if (det <= EPSILON) continue;
    const u = (hitU * occluder.vv - hitV * occluder.uv) / det;
    const v = (hitV * occluder.uu - hitU * occluder.uv) / det;
    if (!soft) {
      if (u < 0 || u > 1 || v < 0 || v > 1) continue;
      const alpha = alphaAt(occluder, u, v);
      if (alpha <= 0) continue;
      if (alpha >= 1) return 0;
      occlusion = Math.max(occlusion, alpha);
      continue;
    }
    // A soft light's cone cuts the occluder plane in an ellipse, not a circle:
    // radius t*tan(alpha) across the incidence plane and t*tan(alpha)/incidence
    // along the in-plane projection of the light ray. Treating it as a circle
    // stretched in every direction smeared a grazing bed side into a pointed
    // floor spike; making it isotropic instead left the side shadow a hard
    // black stripe. Keep the true anisotropic ellipse and measure its support
    // along each quad-edge normal.
    const normalLength = occluder.normalLength;
    const nHat = [
      occluder.normal[0] / normalLength,
      occluder.normal[1] / normalLength,
      occluder.normal[2] / normalLength,
    ];
    const cosInc = Math.abs(dot(nHat, direction));
    const minor = t * softAngleTan;
    const major = minor / Math.max(cosInc, 1e-4);
    let eMajor;
    const projLen = Math.sqrt(Math.max(0, 1 - cosInc * cosInc));
    if (projLen > 1e-5) {
      eMajor = normalize3([
        direction[0] - nHat[0] * dot(nHat, direction),
        direction[1] - nHat[1] * dot(nHat, direction),
        direction[2] - nHat[2] * dot(nHat, direction),
      ]);
    } else {
      eMajor = normalize3(occluder.u);
    }
    const eMinor = normalize3(cross(nHat, eMajor));
    const support = (n) => Math.hypot(
      major * dot(n, eMajor),
      minor * dot(n, eMinor),
    );
    const nU = normalize3(cross(nHat, occluder.v));
    if (dot(nU, occluder.u) < 0) { nU[0] = -nU[0]; nU[1] = -nU[1]; nU[2] = -nU[2]; }
    const nV = normalize3(cross(nHat, occluder.u));
    if (dot(nV, occluder.v) < 0) { nV[0] = -nV[0]; nV[1] = -nV[1]; nV[2] = -nV[2]; }
    const edgeSpanU = normalLength / Math.max(occluder.lenV, EPSILON);
    const edgeSpanV = normalLength / Math.max(occluder.lenU, EPSILON);
    const dU0 = u * edgeSpanU;
    const dU1 = (1 - u) * edgeSpanU;
    const dV0 = v * edgeSpanV;
    const dV1 = (1 - v) * edgeSpanV;
    const radiusU = support(nU);
    const radiusV = support(nV);
    // Outside the cone along one axis -> this quad cannot cover any part of
    // the light disk; skip the trig.
    if (dU0 < -radiusU || dU1 < -radiusU || dV0 < -radiusV || dV1 < -radiusV) continue;
    let alpha = 1;
    if (occluder.alphaTest) {
      const radiusInU = radiusU / Math.max(edgeSpanU, EPSILON);
      const radiusInV = radiusV / Math.max(edgeSpanV, EPSILON);
      let total = 0;
      for (const [dx, dy] of ALPHA_SAMPLES) {
        total += alphaAt(occluder, u + dx * radiusInU, v + dy * radiusInV);
      }
      alpha = total / ALPHA_SAMPLES.length;
      if (alpha <= 0) continue;
    }
    const fu = clamp(
      diskHalfPlaneFraction(dU0, radiusU) + diskHalfPlaneFraction(dU1, radiusU) - 1,
      0, 1,
    );
    if (fu <= 0) continue;
    const fv = clamp(
      diskHalfPlaneFraction(dV0, radiusV) + diskHalfPlaneFraction(dV1, radiusV) - 1,
      0, 1,
    );
    if (fv <= 0) continue;
    const coverage = clamp(fu * fv * alpha, 0, 1);
    if (coverage > occlusion) {
      occlusion = coverage;
      if (occlusion >= 0.999) return 0;
    }
  }
  return 1 - occlusion;
}
