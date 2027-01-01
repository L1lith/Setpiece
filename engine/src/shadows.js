// Direct-light shadow occlusion shared by the CPU lighting oracle.
//
// Shadows are evaluated from the same light specs the lighting model uses, so
// point/spot/directional light objects and world lights all cast the same
// shadow. A shadow caster is a parallelogram in world space (a flat artwork
// plane, a cube face or an extrusion wall face); the ray test is exact and
// two-sided, matching the two-sided planar artwork lighting model.
//
// The retained WebGL2 vertex-lit path has no shadow map yet (see invariant
// 181); the CPU/legacy compositor and CPU exports use this module.

const EPSILON = 1e-9;

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

const cross = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];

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
 * receives normalized quad coordinates when an occluder has a coverage mask.
 */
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
    occluders.push({
      id: quad.id == null ? '' : String(quad.id),
      p0: [p0[0], p0[1], p0[2]],
      u,
      v,
      normal,
      uu,
      vv,
      alphaTest: typeof quad.alphaTest === 'function' ? quad.alphaTest : null,
    });
  }
  const key = occluders.length
    ? occluders.map((occluder) => `${occluder.id}:${occluder.p0.map((value) => value.toFixed(3)).join(',')}:${occluder.u.map((value) => value.toFixed(3)).join(',')}:${occluder.v.map((value) => value.toFixed(3)).join(',')}`).join('|')
    : '';
  return { enabled: occluders.length > 0, occluders, key };
}

/**
 * Visibility (1 = lit, 0 = occluded) of one light at a surface point.
 * `light` is a prepared lighting entry (direction points surface -> light for
 * directional lights; position is the source for point/spot lights).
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
    const u = dot(hit, occluder.u) / occluder.uu;
    if (u < 0 || u > 1) continue;
    const v = dot(hit, occluder.v) / occluder.vv;
    if (v < 0 || v > 1) continue;
    if (occluder.alphaTest && !occluder.alphaTest(u, v)) continue;
    return 0;
  }
  return 1;
}
