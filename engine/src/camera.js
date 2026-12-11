// Cameras.
//
// A camera is a pair of functions, not a matrix: `projectView` maps a view-space
// point to a pixel, and `rayFromScreen` maps a pixel back to a view-space ray.
// That is what lets a fisheye or any other non-projective lens be a first-class
// camera rather than a special case: a 4x4 can express perspective and
// orthographic, and nothing else. Everything downstream (path projection, paint
// unprojection, hit-testing) goes through these two functions, so a new lens is
// a new pair, not a new pipeline.
//
// View space is +X right, +Y up, +Z forward (see mat4.js).
import * as M4 from './mat4.js';

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

/**
 * @param {object} spec
 *   type: 'orthographic' | 'perspective' | 'fisheye'
 *   view: 4x4 world -> view (see mat4.lookAt)
 *   width, height: pixel viewport
 *   scale: pixels per world unit (orthographic only)
 *   fov: horizontal field of view in degrees (perspective and fisheye)
 *   warp: fisheye strength 0..1; 0 is rectilinear at fov, 1 is a full 360
 *         sphere. Defaults to 0.5. Ignored by other lens types.
 *   near: view-space z below which geometry is clipped
 *
 * Fisheye cameras with warp > 0 set `nearClip: false`: a lens that can see
 * behind the camera has no meaningful near plane, so projection and the scene
 * compositor must keep those objects.
 */

// Fisheye warp inverse tables are deterministic per k; cameras are rebuilt every
// frame, so caching keeps the 16k-entry table off the per-frame path.
const FISHEYE_TABLES = new Map();

export function createCamera(spec) {
  const type = spec.type || 'perspective';
  const view = spec.view || M4.identity();
  const width = spec.width || 1;
  const height = spec.height || 1;
  const near = spec.near == null ? 0.05 : spec.near;
  const cx = width / 2;
  const cy = height / 2;
  const fov = spec.fov == null ? 60 : spec.fov;
  const halfFov = (fov * Math.PI) / 360;

  if (type === 'orthographic') {
    const scale = spec.scale || 1;
    const projectView = (x, y) => [cx + x * scale, cy - y * scale, 1, 0];
    // The compositor samples a ray per pixel per frame. Returning fresh arrays
    // there would allocate millions of objects, so the ray pair has an
    // in-place form; `rayFromScreen` stays as the allocating convenience.
    const rayFromScreenInto = (px, py, out) => {
      out.origin[0] = (px - cx) / scale;
      out.origin[1] = (cy - py) / scale;
      out.origin[2] = 0;
      out.direction[0] = 0;
      out.direction[1] = 0;
      out.direction[2] = 1;
      return out;
    };
    const rayFromScreen = (px, py) => rayFromScreenInto(px, py, {
      origin: [0, 0, 0],
      direction: [0, 0, 0],
    });
    return {
      type, view, width, height, near, scale, fov,
      projectView, rayFromScreen, rayFromScreenInto,
      isAffine: true,
      // Plane -> pixel for a z = 0 plane is affine, so paint can be sampled with
      // the 2x3 path instead of a homography.
      homography: true,
    };
  }

  if (type === 'perspective') {
    // Focal length in pixels from the horizontal field of view.
    const focal = cx / Math.tan(halfFov);
    const projectView = (x, y, z) => {
      if (z <= near) return [NaN, NaN, z, z];
      return [cx + (x / z) * focal, cy - (y / z) * focal, z, z];
    };
    const rayFromScreenInto = (px, py, out) => {
      out.origin[0] = 0;
      out.origin[1] = 0;
      out.origin[2] = 0;
      out.direction[0] = (px - cx) / focal;
      out.direction[1] = -(py - cy) / focal;
      out.direction[2] = 1;
      return out;
    };
    const rayFromScreen = (px, py) => rayFromScreenInto(px, py, {
      origin: [0, 0, 0],
      direction: [0, 0, 0],
    });
    return {
      type, view, width, height, near, focal, fov,
      projectView, rayFromScreen, rayFromScreenInto,
      isAffine: false,
      homography: true,
    };
  }

  if (type === 'fisheye') {
    // Fisheye strength spans two meaningful endpoints:
    //   0.0  rectilinear perspective at `fov` (no fisheye bend)
    //   1.0  full-sphere equidistant fisheye, all 360 degrees in the disc
    //
    // The family interpolates the rim angle A -> PI and the radial curve from
    // tan to linear:
    //   A_s = A + s (PI - A),  k_s = 1 / (1 - s)
    //   r_s(theta) = tan(theta / k_s) / tan(A_s / k_s)
    // At s=0 this is tan(theta)/tan(A) exactly; at s=1 the limit is theta/PI.
    // Unlike a naive radius blend, the rim angle grows with strength instead of
    // being pinned, so intermediate settings show intermediate fields rather
    // than staying near the old FOV until the very end.
    const radius = Math.min(cx, cy);
    const warp = spec.warp == null ? 0.5 : clamp(spec.warp, 0, 1);
    const A = clamp(halfFov, 1e-4, Math.PI / 2 - 1e-4);
    const tanA = Math.tan(A);
    let mapRadius;
    let inverseTheta;
    let nearClip = false;
    if (warp < 1e-6) {
      mapRadius = (theta) => {
        const t = Math.min(theta, Math.PI / 2 - 1e-4);
        return Math.tan(t) / tanA;
      };
      inverseTheta = (rho) => Math.atan(Math.min(rho, 1e4) * tanA);
      nearClip = true;
    } else if (warp > 1 - 1e-6) {
      mapRadius = (theta) => theta / Math.PI;
      inverseTheta = (rho) => Math.min(rho * Math.PI, Math.PI);
    } else {
      const rim = A + warp * (Math.PI - A);
      const k = 1 / (1 - warp);
      const scale = Math.tan(rim / k);
      const pole = k * Math.PI / 2;
      mapRadius = (theta) => {
        const t = Math.min(theta, pole - 1e-5);
        return Math.tan(t / k) / scale;
      };
      inverseTheta = (rho) => Math.min(k * Math.atan(Math.max(0, rho) * scale), Math.PI);
    }
    const projectView = (x, y, z) => {
      const r = Math.hypot(x, y, z);
      if (r < 1e-9) return [NaN, NaN, z, z];
      if (nearClip && z <= near) return [NaN, NaN, z, z];
      const theta = Math.acos(clamp(z / r, -1, 1));
      const phi = Math.atan2(y, x);
      const rad = mapRadius(theta) * radius;
      return [cx + rad * Math.cos(phi), cy - rad * Math.sin(phi), z, z];
    };
    const rayFromScreenInto = (px, py, out) => {
      const dx = px - cx;
      const dy = cy - py;
      const rad = Math.hypot(dx, dy);
      const theta = inverseTheta(rad / radius);
      const phi = Math.atan2(dy, dx);
      const st = Math.sin(theta);
      out.origin[0] = 0;
      out.origin[1] = 0;
      out.origin[2] = 0;
      out.direction[0] = st * Math.cos(phi);
      out.direction[1] = st * Math.sin(phi);
      out.direction[2] = Math.cos(theta);
      return out;
    };
    const rayFromScreen = (px, py) => rayFromScreenInto(px, py, {
      origin: [0, 0, 0],
      direction: [0, 0, 0],
    });
    return {
      type, view, width, height, near, radius, fov, warp, nearClip,
      projectView, rayFromScreen, rayFromScreenInto,
      isAffine: false,
      homography: false,
    };
  }

  throw new Error(`unknown camera type: ${type}`);
}

/** Convenience: a camera looking down -Z, with the world's z = 0 plane in front. */
export function frontCamera(spec = {}) {
  const width = spec.width || 800;
  const height = spec.height || 800;
  const distance = spec.distance == null ? 4 : spec.distance;
  const view = M4.lookAt([0, 0, -distance], [0, 0, 0], [0, 1, 0]);
  return createCamera({ view, width, height, ...spec });
}

/**
 * Map a screen pixel back onto an object plane.
 *
 * The plane belongs to one part: `world` is that part's 4x4 (object -> world).
 * For a projective camera this is the homography the plane's paint must be
 * sampled with; for a fisheye it is a ray/plane intersection, which no
 * homography can express — the same function serves both.
 *
 * @returns {((px:number, py:number) => [number, number] | null) | null}
 */
export function planeUnprojector(camera, world) {
  const invWorld = M4.invert(world);
  if (!invWorld) return null;
  const invView = M4.invert(camera.view);
  if (!invView) return null;
  return (px, py) => {
    const { origin, direction } = camera.rayFromScreen(px, py);
    // A ray has a point and a direction, and they transform differently: the
    // direction must not pick up the translation. Mixing the two made every
    // sample land at object (x + width, y + height) — a gradient that looked
    // like it had moved, and paint on the wrong part of the plane.
    const point = (m, x, y, z) => [
      m[0] * x + m[4] * y + m[8] * z + m[12],
      m[1] * x + m[5] * y + m[9] * z + m[13],
      m[2] * x + m[6] * y + m[10] * z + m[14],
    ];
    const vector = (m, x, y, z) => [
      m[0] * x + m[4] * y + m[8] * z,
      m[1] * x + m[5] * y + m[9] * z,
      m[2] * x + m[6] * y + m[10] * z,
    ];
    const worldOrigin = point(invView, origin[0], origin[1], origin[2]);
    const worldDir = vector(invView, direction[0], direction[1], direction[2]);
    const o = point(invWorld, worldOrigin[0], worldOrigin[1], worldOrigin[2]);
    const d = vector(invWorld, worldDir[0], worldDir[1], worldDir[2]);
    // The part's own plane is z = 0 in object space.
    if (Math.abs(d[2]) < 1e-12) return null;
    const t = -o[2] / d[2];
    if (!(t > 0)) return null;
    return [o[0] + t * d[0], o[1] + t * d[1]];
  };
}

/**
 * The artwork's extent in its own user space.
 *
 * This is *not* doc.width/doc.height, which are CSS pixels: a 178 mm document
 * is 178 user units wide and 674 pixels wide. 3D works in user units, so
 * placements and camera distances are in those units.
 */
export function userSpaceOf(doc) {
  if (doc.viewBox) return [doc.viewBox[2], doc.viewBox[3]];
  return [doc.width, doc.height];
}

/**
 * Lay the artwork flat on the world plane facing the camera: centred on the
 * origin, y up. This is the canonical placement for a document, and what the
 * identity test compares against the 2D renderer.
 */
export function artworkPlacement(doc) {
  const [w, h] = userSpaceOf(doc);
  return M4.multiply(M4.translate(-w / 2, h / 2, 0), M4.scale(1, -1, 1));
}
