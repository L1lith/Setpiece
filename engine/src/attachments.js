// Deterministic attachment and follow-lag solver.
//
// An attachment binds one child (scene object or camera) to a parent transform
// with a parent-local offset. Rigid attachments compose the offset directly;
// follow attachments smooth translation and rotation independently with
// frame-rate-independent exponential lag, so a camera can sit behind a player
// with near-instant position tracking and a slower rotational swivel. A
// lookAt point in parent space orients the child at the parent (third-person
// camera) while preserving the same lag semantics.
//
// This module is pure and zero-dependency. The editor preview, editor Play,
// runtime/game.js and the Lili plugins all call the same functions so authored
// and exported behavior cannot drift. Smoothing state is runtime data and is
// never serialized into scene.json.
import * as M4 from './mat4.js';

export function attachmentKey(kind, id) {
  return `${kind === 'camera' ? 'camera' : 'object'}:${String(id || '')}`;
}

export function attachmentRefKey(ref) {
  if (!ref || !ref.id) return null;
  return attachmentKey(ref.kind, ref.id);
}

function isMatrix(value) {
  return Array.isArray(value) && value.length === 16 && value.every((entry) => Number.isFinite(Number(entry)));
}

function matrixLookupValue(baseMatrices, key) {
  if (!key) return null;
  if (baseMatrices instanceof Map) {
    const value = baseMatrices.get(key);
    return isMatrix(value) ? value : null;
  }
  if (baseMatrices && typeof baseMatrices === 'object' && isMatrix(baseMatrices[key])) {
    return baseMatrices[key];
  }
  return null;
}

function normalizeScale(scale) {
  if (!Array.isArray(scale) || scale.length < 3) return [1, 1, 1];
  return scale.slice(0, 3).map((value) => {
    const number = Number(value);
    return Number.isFinite(number) && Math.abs(number) > 1e-9 ? number : 1;
  });
}

function localMatrix(attachment) {
  const local = attachment?.local || {};
  const position = Array.isArray(local.position) ? local.position.slice(0, 3).map(Number) : [0, 0, 0];
  const rotation = Array.isArray(local.rotation) ? local.rotation.slice(0, 3).map(Number) : [0, 0, 0];
  const scale = normalizeScale(local.scale);
  return M4.composeMatrix(position, rotation, scale);
}

function desiredAttachmentMatrix(attachment, parentMatrix) {
  if (!isMatrix(parentMatrix)) return null;
  const local = attachment?.local || {};
  const position = Array.isArray(local.position) ? local.position.slice(0, 3).map(Number) : [0, 0, 0];
  const scale = normalizeScale(local.scale);
  const lookAt = attachment?.follow?.lookAt;
  if (lookAt) {
    const eye = M4.transformPoint(parentMatrix, position[0], position[1], position[2]);
    const point = Array.isArray(lookAt.localPoint) ? lookAt.localPoint : [0, 0, 0];
    const target = M4.transformPoint(
      parentMatrix,
      Number(point[0]) || 0,
      Number(point[1]) || 0,
      Number(point[2]) || 0,
    );
    if (Math.hypot(target[0] - eye[0], target[1] - eye[1], target[2] - eye[2]) > 1e-6) {
      const view = M4.lookAt(eye, target, [0, 1, 0]);
      const oriented = M4.invert(view);
      if (oriented) {
        const unit = scale.every((value) => Math.abs(value - 1) < 1e-9);
        return unit ? oriented : M4.multiply(oriented, M4.scale(scale[0], scale[1], scale[2]));
      }
    }
  }
  return M4.multiply(parentMatrix, localMatrix(attachment));
}

function matrixToQuaternion(matrix) {
  const sx = Math.hypot(matrix[0], matrix[1], matrix[2]) || 1;
  const sy = Math.hypot(matrix[4], matrix[5], matrix[6]) || 1;
  const sz = Math.hypot(matrix[8], matrix[9], matrix[10]) || 1;
  const m00 = matrix[0] / sx;
  const m10 = matrix[1] / sx;
  const m20 = matrix[2] / sx;
  const m01 = matrix[4] / sy;
  const m11 = matrix[5] / sy;
  const m21 = matrix[6] / sy;
  const m02 = matrix[8] / sz;
  const m12 = matrix[9] / sz;
  const m22 = matrix[10] / sz;
  const trace = m00 + m11 + m22;
  if (trace > 0) {
    const s = Math.sqrt(trace + 1) * 2;
    return [(m21 - m12) / s, (m02 - m20) / s, (m10 - m01) / s, 0.25 * s];
  }
  if (m00 > m11 && m00 > m22) {
    const s = Math.sqrt(1 + m00 - m11 - m22) * 2;
    return [0.25 * s, (m01 + m10) / s, (m02 + m20) / s, (m21 - m12) / s];
  }
  if (m11 > m22) {
    const s = Math.sqrt(1 + m11 - m00 - m22) * 2;
    return [(m01 + m10) / s, 0.25 * s, (m12 + m21) / s, (m02 - m20) / s];
  }
  const s = Math.sqrt(1 + m22 - m00 - m11) * 2;
  return [(m02 + m20) / s, (m12 + m21) / s, 0.25 * s, (m10 - m01) / s];
}

function normalizeQuaternion(q) {
  const length = Math.hypot(q[0], q[1], q[2], q[3]) || 1;
  return [q[0] / length, q[1] / length, q[2] / length, q[3] / length];
}

/** Horizontal yaw (radians, R_y convention) of a node matrix. */
export function attachmentYawFromMatrix(matrix) {
  if (!isMatrix(matrix)) return 0;
  return Math.atan2(Number(matrix[8]) || 0, Number(matrix[10]) || 0);
}

export function quaternionFromYaw(yaw) {
  const angle = Number(yaw) || 0;
  return [0, Math.sin(angle / 2), 0, Math.cos(angle / 2)];
}

function slerp(a, b, t) {
  if (t >= 1) return normalizeQuaternion(b);
  if (t <= 0) return normalizeQuaternion(a);
  let bx = b[0];
  let by = b[1];
  let bz = b[2];
  let bw = b[3];
  let dot = a[0] * bx + a[1] * by + a[2] * bz + a[3] * bw;
  if (dot < 0) {
    dot = -dot;
    bx = -bx;
    by = -by;
    bz = -bz;
    bw = -bw;
  }
  if (dot > 0.9995) {
    return normalizeQuaternion([
      a[0] + (bx - a[0]) * t,
      a[1] + (by - a[1]) * t,
      a[2] + (bz - a[2]) * t,
      a[3] + (bw - a[3]) * t,
    ]);
  }
  const theta = Math.acos(Math.max(-1, Math.min(1, dot)));
  const sinTheta = Math.sin(theta);
  const wa = Math.sin((1 - t) * theta) / sinTheta;
  const wb = Math.sin(t * theta) / sinTheta;
  return normalizeQuaternion([
    a[0] * wa + bx * wb,
    a[1] * wa + by * wb,
    a[2] * wa + bz * wb,
    a[3] * wa + bw * wb,
  ]);
}

function composePose(position, quaternion, scale) {
  const [x, y, z, w] = quaternion;
  const xx = x * x;
  const yy = y * y;
  const zz = z * z;
  const xy = x * y;
  const xz = x * z;
  const yz = y * z;
  const wx = w * x;
  const wy = w * y;
  const wz = w * z;
  const r00 = 1 - 2 * (yy + zz);
  const r10 = 2 * (xy + wz);
  const r20 = 2 * (xz - wy);
  const r01 = 2 * (xy - wz);
  const r11 = 1 - 2 * (xx + zz);
  const r21 = 2 * (yz + wx);
  const r02 = 2 * (xz + wy);
  const r12 = 2 * (yz - wx);
  const r22 = 1 - 2 * (xx + yy);
  return [
    r00 * scale[0], r10 * scale[0], r20 * scale[0], 0,
    r01 * scale[1], r11 * scale[1], r21 * scale[1], 0,
    r02 * scale[2], r12 * scale[2], r22 * scale[2], 0,
    position[0], position[1], position[2], 1,
  ];
}

function smoothFactor(dt, lag) {
  const seconds = Number(dt);
  const timeConstant = Number(lag);
  if (!(seconds > 0) || !(timeConstant > 0)) return 1;
  return 1 - Math.exp(-seconds / timeConstant);
}

function validAttachment(attachment) {
  if (!attachment || attachment.enabled === false) return null;
  const childKey = attachmentRefKey(attachment.child);
  const parentKey = attachmentRefKey(attachment.parent);
  if (!childKey || !parentKey || childKey === parentKey) return null;
  return { attachment, childKey, parentKey };
}

/**
 * Deterministic topological order of active attachments. One effective
 * attachment per child (the first in list order), and attachments involved in
 * a cycle are skipped rather than recursed into forever.
 */
export function resolveAttachmentOrder(attachments = []) {
  const entries = [];
  const byChild = new Map();
  for (const attachment of attachments) {
    const entry = validAttachment(attachment);
    if (!entry || byChild.has(entry.childKey)) continue;
    byChild.set(entry.childKey, entry);
    entries.push(entry);
  }
  const ordered = [];
  const visiting = new Set();
  const visited = new Set();
  const visit = (entry) => {
    if (visited.has(entry.childKey)) return true;
    if (visiting.has(entry.childKey)) return false;
    visiting.add(entry.childKey);
    const parentEntry = byChild.get(entry.parentKey);
    if (parentEntry && !visit(parentEntry)) {
      visiting.delete(entry.childKey);
      return false;
    }
    visiting.delete(entry.childKey);
    visited.add(entry.childKey);
    ordered.push(entry);
    return true;
  };
  for (const entry of entries) {
    if (!visited.has(entry.childKey)) visit(entry);
  }
  return ordered.map((entry) => entry.attachment);
}

/**
 * Resolve all enabled attachments against base (unattached) world matrices.
 *
 * @param {object} options
 * @param {Array} options.attachments normalized scene attachments
 * @param {Map|object} options.baseMatrices `object:<id>` / `camera:<id>` -> matrix
 * @param {Map} [options.state] previous follow state (childKey -> pose)
 * @param {number} [options.dt] fixed-step seconds; 0 snaps desired poses
 * @returns {{matrices: Map, state: Map, order: string[], active: object[]}}
 */
export function resolveAttachments({
  attachments = [],
  baseMatrices = new Map(),
  state = null,
  dt = 0,
  lockedYaws = null,
} = {}) {
  const matrices = new Map();
  if (baseMatrices instanceof Map) {
    for (const [key, matrix] of baseMatrices) {
      if (isMatrix(matrix)) matrices.set(key, matrix.slice());
    }
  } else if (baseMatrices && typeof baseMatrices === 'object') {
    for (const [key, matrix] of Object.entries(baseMatrices)) {
      if (isMatrix(matrix)) matrices.set(key, matrix.slice());
    }
  }
  const previousState = state instanceof Map ? state : new Map();
  const nextState = new Map(previousState);
  const ordered = resolveAttachmentOrder(attachments);
  const active = [];
  for (const attachment of ordered) {
    const childKey = attachmentRefKey(attachment.child);
    const parentKey = attachmentRefKey(attachment.parent);
    const parentMatrix = matrices.get(parentKey) || matrixLookupValue(baseMatrices, parentKey);
    if (!parentMatrix) continue;
    const positionLag = Math.max(0, Number(attachment.follow?.positionLag) || 0);
    const rotationLag = Math.max(0, Number(attachment.follow?.rotationLag) || 0);
    const rotationMode = attachment.follow?.rotationMode === 'locked' ? 'locked' : 'parent';
    const parentPose = M4.decompose(parentMatrix);
    const parentQuat = matrixToQuaternion(parentMatrix);
    const parentScale = normalizeScale(parentPose.scale);
    const previous = previousState.get(childKey);
    const pa = smoothFactor(dt, positionLag);
    const ra = smoothFactor(dt, rotationLag);
    let position = parentPose.position.slice(0, 3);
    let quaternion = parentQuat;
    let lockedYaw = null;
    if (previous && positionLag > 0) {
      position = [
        previous.position[0] + (position[0] - previous.position[0]) * pa,
        previous.position[1] + (position[1] - previous.position[1]) * pa,
        previous.position[2] + (position[2] - previous.position[2]) * pa,
      ];
    }
    if (rotationMode === 'locked') {
      // Locked direction: ignore the parent's rotation (a player turning to
      // face movement must not spin a fixed-angle camera). The runtime supplies
      // the visual locked yaw, including any deterministic turn tween; editor
      // preview falls back to the parent's rest yaw.
      const supplied = lockedYaws && typeof lockedYaws.get === 'function'
        ? lockedYaws.get(childKey)
        : (lockedYaws && typeof lockedYaws === 'object' && !(lockedYaws instanceof Map)
          ? lockedYaws[childKey]
          : undefined);
      lockedYaw = Number.isFinite(Number(supplied))
        ? Number(supplied)
        : attachmentYawFromMatrix(parentMatrix);
      quaternion = quaternionFromYaw(lockedYaw);
    } else if (previous && rotationLag > 0) {
      quaternion = slerp(previous.quaternion, parentQuat, ra);
    }
    // Smooth the parent's translation and (unless locked) rotation, then
    // compose the local offset/look-at against that effective parent. A camera
    // therefore tracks player movement almost immediately while its orbit yaw
    // either lags or stays locked at the chosen angle.
    const effectiveParent = (rotationMode !== 'locked' && positionLag <= 0 && rotationLag <= 0)
      ? parentMatrix
      : composePose(position, quaternion, parentScale);
    const desired = desiredAttachmentMatrix(attachment, effectiveParent);
    matrices.set(childKey, desired);
    nextState.set(childKey, {
      position: position.slice(),
      quaternion: quaternion.slice(),
      attachmentId: attachment.id || null,
    });
    active.push({
      id: attachment.id || null,
      child: attachment.child,
      parent: attachment.parent,
      childKey,
      parentKey,
      matrix: desired,
      position,
      quaternion,
      positionLag,
      rotationLag,
      rotationMode,
      lockedYaw,
    });
  }
  return {
    matrices,
    state: nextState,
    order: active.map((entry) => entry.childKey),
    active,
  };
}

/** Convert a child world matrix into the parent's local space. */
export function attachmentParentLocalMatrix(parentMatrix, childWorldMatrix) {
  const inverse = M4.invert(parentMatrix);
  if (!inverse || !isMatrix(childWorldMatrix)) return null;
  return M4.multiply(inverse, childWorldMatrix);
}

/** Rigid desired world pose of an attachment (ignores follow lag). */
export function attachmentDesiredMatrix(attachment, parentMatrix) {
  return desiredAttachmentMatrix(attachment, parentMatrix);
}

export function createAttachmentState() {
  return new Map();
}

export function cloneAttachmentState(state) {
  const out = new Map();
  if (!(state instanceof Map)) return out;
  for (const [key, pose] of state) {
    if (!pose) continue;
    out.set(key, {
      ...pose,
      position: Array.isArray(pose.position) ? pose.position.slice() : [0, 0, 0],
      quaternion: Array.isArray(pose.quaternion) ? pose.quaternion.slice() : [0, 0, 0, 1],
    });
  }
  return out;
}
