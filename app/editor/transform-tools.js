// Matrix, modal-transform and grab math for the scene editor.
//
// Pure functions over matrices and camera data. The editor's modal action
// builds from the stored start matrix on every pointer move
// (docs/invariants/scene-editor.md 32), so
// the calculations live here and scene3d only owns the pointer/session state.
import * as M4 from '../../engine/src/mat4.js';

export const SNAP_STEP = { grab: 1, rotate: 5, scale: 0.1 };

export const clamp = (value, min, max) => (value < min ? min : value > max ? max : value);
export const rad = (degrees) => (degrees * Math.PI) / 180;
export const deg = (value) => (value * 180) / Math.PI;

export function snapToStep(value, step) {
  const snapped = Math.round(value / step) * step;
  return Object.is(snapped, -0) ? 0 : snapped;
}

export function normalize3(vector) {
  const length = Math.hypot(vector[0], vector[1], vector[2]) || 1;
  return [vector[0] / length, vector[1] / length, vector[2] / length];
}

export function dot3(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

export function axisVector(axis) {
  return axis === 'x' ? [1, 0, 0] : axis === 'y' ? [0, 1, 0] : [0, 0, 1];
}

/** Rodrigues rotation about an arbitrary world axis, as a column-major 4x4. */
export function axisAngle(axis, degrees) {
  const [x, y, z] = normalize3(axis);
  const angle = rad(degrees);
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const t = 1 - c;
  return [
    t * x * x + c, t * x * y + s * z, t * x * z - s * y, 0,
    t * x * y - s * z, t * y * y + c, t * y * z + s * x, 0,
    t * x * z + s * y, t * y * z - s * x, t * z * z + c, 0,
    0, 0, 0, 1,
  ];
}

export function positionOf(matrix) {
  return [matrix[12], matrix[13], matrix[14]];
}

export { decompose, composeMatrix } from '../../engine/src/mat4.js';

export function cameraBasis(camera) {
  const inv = M4.invert(camera.view);
  if (!inv) return { right: [1, 0, 0], up: [0, 1, 0], forward: [0, 0, 1] };
  return {
    right: [inv[0], inv[1], inv[2]],
    up: [inv[4], inv[5], inv[6]],
    forward: [inv[8], inv[9], inv[10]],
  };
}

export function worldPerPixelAt(camera, point, region) {
  const viewZ = Math.max(
    camera.view[2] * point[0] + camera.view[6] * point[1] + camera.view[10] * point[2] + camera.view[14],
    1e-3,
  );
  if (camera.type === 'orthographic') {
    return 1 / Math.max((camera.scale * region.w) / camera.width, 1e-9);
  }
  if (camera.type === 'fisheye') {
    const radius = Math.min(region.w, region.h) / 2;
    return (viewZ * (rad(camera.fov) / 2)) / Math.max(radius, 1e-9);
  }
  return (2 * Math.tan(rad(camera.fov) / 2) * viewZ) / Math.max(region.w, 1);
}

function projectWorldPoint(point, camera) {
  const view = M4.transform(camera.view, point[0], point[1], point[2]);
  if (camera.nearClip !== false && !(view[2] > camera.near)) return null;
  const projected = camera.projectView(view[0], view[1], view[2]);
  return Number.isFinite(projected[0]) && Number.isFinite(projected[1])
    ? [projected[0], projected[1]]
    : null;
}

export function grabDelta(camera, pivot, axis, dx, dy, region) {
  if (axis) {
    const direction = axisVector(axis);
    const p0 = projectWorldPoint(pivot, camera);
    const p1 = projectWorldPoint([
      pivot[0] + direction[0],
      pivot[1] + direction[1],
      pivot[2] + direction[2],
    ], camera);
    if (p0 && p1) {
      const sx = ((p1[0] - p0[0]) * region.w) / camera.width;
      const sy = ((p1[1] - p0[1]) * region.h) / camera.height;
      const denominator = sx * sx + sy * sy;
      if (denominator > 1e-6) {
        const amount = (dx * sx + dy * sy) / denominator;
        return [direction[0] * amount, direction[1] * amount, direction[2] * amount];
      }
    }
    const amount = -dy * worldPerPixelAt(camera, pivot, region);
    return [direction[0] * amount, direction[1] * amount, direction[2] * amount];
  }
  const basis = cameraBasis(camera);
  const wpp = worldPerPixelAt(camera, pivot, region);
  return [
    basis.right[0] * dx * wpp - basis.up[0] * dy * wpp,
    basis.right[1] * dx * wpp - basis.up[1] * dy * wpp,
    basis.right[2] * dx * wpp - basis.up[2] * dy * wpp,
  ];
}

/**
 * Compute the shared world-space transform for a modal action from the stored
 * start matrix. Returns `{ groupTransform, fov }`; the caller composes it onto
 * each selected object's own start matrix.
 */
export function modalTransform({
  modal,
  dx,
  dy,
  camera,
  region,
  snapping = false,
  fovMin = 5,
  fovMax = 170,
  numericValue = null,
}) {
  if (!modal || !camera || !region) return null;
  // Typed numeric values use the exact same axis lock and pivot as pointer
  // moves, but interpret the number directly: world offset for Grab (world X
  // when no axis is locked), degrees for Rotate and scale factor for Scale.
  const hasNumeric = Number.isFinite(numericValue);
  if (modal.action === 'grab') {
    let delta;
    if (hasNumeric) {
      const axis = modal.axis ? axisVector(modal.axis) : [1, 0, 0];
      delta = [axis[0] * numericValue, axis[1] * numericValue, axis[2] * numericValue];
    } else {
      delta = grabDelta(camera, modal.grabPivot || modal.pivot, modal.axis, dx, dy, region);
      if (snapping) delta = delta.map((value) => snapToStep(value, SNAP_STEP.grab));
    }
    return { groupTransform: M4.translate(delta[0], delta[1], delta[2]), fov: null };
  }
  if (modal.action === 'rotate') {
    const axis = modal.axis ? axisVector(modal.axis) : cameraBasis(camera).forward;
    let angle;
    if (hasNumeric) {
      angle = numericValue;
    } else {
      // Tracked rotation accumulates pointer orbits around the pivot (unwrapped
      // across +/-180 and across complete turns); fall back to the legacy linear
      // drag only when no tracked angle exists.
      angle = Number.isFinite(modal.rotationAngle) ? modal.rotationAngle : -dx * 0.5;
      if (snapping && !Number.isFinite(modal.rotationAngle)) angle = snapToStep(angle, SNAP_STEP.rotate);
    }
    const groupTransform = M4.multiply(
      M4.multiply(
        M4.translate(modal.pivot[0], modal.pivot[1], modal.pivot[2]),
        axisAngle(axis, angle),
      ),
      M4.translate(-modal.pivot[0], -modal.pivot[1], -modal.pivot[2]),
    );
    return { groupTransform, fov: null };
  }
  if (modal.action === 'scale') {
    if (modal.kind === 'camera') {
      let factor = hasNumeric ? numericValue : 1 + (dx - dy) * 0.007;
      factor = Math.max(0.1, factor);
      if (!hasNumeric && snapping) factor = Math.max(SNAP_STEP.scale, snapToStep(factor, SNAP_STEP.scale));
      return { groupTransform: null, fov: clamp(modal.startFov / factor, fovMin, fovMax) };
    }
    let factor = hasNumeric ? numericValue : 1 + (dx - dy) * 0.007;
    factor = Math.max(0.02, factor);
    if (!hasNumeric && snapping) factor = Math.max(SNAP_STEP.scale, snapToStep(factor, SNAP_STEP.scale));
    const scaleMatrix = modal.axis === 'x'
      ? M4.scale(factor, 1, 1)
      : modal.axis === 'y'
        ? M4.scale(1, factor, 1)
        : modal.axis === 'z'
          ? M4.scale(1, 1, factor)
          : M4.scale(factor, factor, factor);
    const groupTransform = M4.multiply(
      M4.multiply(
        M4.translate(modal.pivot[0], modal.pivot[1], modal.pivot[2]),
        scaleMatrix,
      ),
      M4.translate(-modal.pivot[0], -modal.pivot[1], -modal.pivot[2]),
    );
    return { groupTransform, fov: null };
  }
  return null;
}
