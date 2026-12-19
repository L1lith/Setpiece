// Deterministic camera reveal shots / cutscene camera transitions.
//
// A shot references a reveal camera (an ordinary scene camera record) and an
// optional camera animation clip bound to it. It glides from the currently
// presented view to the reveal camera's starting pose, plays the reveal clip,
// then glides from the reveal ending pose back to the default camera's live
// pose. Everything is sampled on the fixed clock with the shared easing
// registry, so editor Play, the Lili renderer, snapshots and offline video
// agree without touching authored camera records.
import * as M4 from './mat4.js';
import { evaluateEasing, normalizeEasing } from './easing.js';
import { sampleCameraAnimation, cameraAnimationDuration } from './camera-animation.js';

function clonePose(pose) {
  if (!pose) return null;
  return {
    ...pose,
    matrix: Array.isArray(pose.matrix) ? pose.matrix.slice() : pose.matrix,
    resolution: Array.isArray(pose.resolution) ? pose.resolution.slice() : pose.resolution,
  };
}

export function cameraPoseFromRecord(record = {}) {
  const matrix = Array.isArray(record.matrix) && record.matrix.length === 16
    ? record.matrix.slice()
    : M4.identity();
  return {
    id: record.id || null,
    matrix,
    lens: ['perspective', 'orthographic', 'fisheye'].includes(record.lens) ? record.lens : 'perspective',
    fov: Number.isFinite(Number(record.fov)) ? Number(record.fov) : 48,
    warp: record.warp == null ? 0.5 : Math.max(0, Math.min(1, Number(record.warp) || 0)),
    orthoHeight: Number.isFinite(Number(record.orthoHeight)) ? Number(record.orthoHeight) : 360,
    resolution: Array.isArray(record.resolution) && record.resolution.length >= 2
      ? [Number(record.resolution[0]) || 1280, Number(record.resolution[1]) || 960]
      : [1280, 960],
  };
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

function slerp(a, b, t) {
  if (t <= 0) return normalizeQuaternion(a);
  if (t >= 1) return normalizeQuaternion(b);
  let [bx, by, bz, bw] = b;
  let dot = a[0] * bx + a[1] * by + a[2] * bz + a[3] * bw;
  if (dot < 0) {
    dot = -dot;
    bx = -bx; by = -by; bz = -bz; bw = -bw;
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

function poseMatrixFrom(position, quaternion, scale) {
  const [x, y, z, w] = quaternion;
  const xx = x * x; const yy = y * y; const zz = z * z;
  const xy = x * y; const xz = x * z; const yz = y * z;
  const wx = w * x; const wy = w * y; const wz = w * z;
  return [
    (1 - 2 * (yy + zz)) * scale[0], (2 * (xy + wz)) * scale[0], (2 * (xz - wy)) * scale[0], 0,
    (2 * (xy - wz)) * scale[1], (1 - 2 * (xx + zz)) * scale[1], (2 * (yz + wx)) * scale[1], 0,
    (2 * (xz + wy)) * scale[2], (2 * (yz - wx)) * scale[2], (1 - 2 * (xx + yy)) * scale[2], 0,
    position[0], position[1], position[2], 1,
  ];
}

/** Blend two camera poses. Orientation uses quaternion slerp (no Euler flips). */
export function blendCameraPoses(from, to, rawT, easing = 'linear') {
  if (!from) return clonePose(to);
  if (!to) return clonePose(from);
  const t = evaluateEasing(easing, Math.max(0, Math.min(1, Number(rawT) || 0)));
  if (t <= 0) return clonePose(from);
  if (t >= 1) return clonePose(to);
  const a = cameraPoseFromRecord(from);
  const b = cameraPoseFromRecord(to);
  const pa = M4.decompose(a.matrix);
  const pb = M4.decompose(b.matrix);
  const position = [0, 1, 2].map((i) => pa.position[i] + (pb.position[i] - pa.position[i]) * t);
  const scale = [0, 1, 2].map((i) => (pa.scale[i] ?? 1) + ((pb.scale[i] ?? 1) - (pa.scale[i] ?? 1)) * t);
  const quaternion = slerp(matrixToQuaternion(a.matrix), matrixToQuaternion(b.matrix), t);
  const matrix = poseMatrixFrom(position, quaternion, scale);
  const lens = t < 1 ? a.lens : b.lens;
  return {
    id: a.id || b.id || null,
    matrix,
    lens,
    fov: a.fov + (b.fov - a.fov) * t,
    warp: a.warp + (b.warp - a.warp) * t,
    orthoHeight: a.orthoHeight + (b.orthoHeight - a.orthoHeight) * t,
    resolution: (t < 0.5 ? a.resolution : b.resolution).slice(),
  };
}

export function createCameraShotState() {
  return {
    active: null,
    presented: null,
  };
}

export function cameraShotLockInput(state) {
  return Boolean(state?.active?.lockInput);
}

export function cameraShotPresented(state) {
  return state?.presented ? clonePose(state.presented) : null;
}

function revealPose(active, time, clip) {
  if (!clip) return clonePose(active.revealBase);
  const duration = cameraAnimationDuration(clip);
  const speed = Math.max(1e-4, Math.abs(Number(active.speed) || 1));
  const raw = Math.max(0, Number(active.playStart) || 0) + time * speed;
  const loop = active.loop === true;
  const effectiveClip = loop ? clip : { ...clip, loop: false };
  const sampled = sampleCameraAnimation(effectiveClip, active.revealBase, loop ? raw % duration : raw);
  return cameraPoseFromRecord(sampled.camera);
}

function playDurationFor(active, clip) {
  const explicit = Number(active.playDurationInput);
  if (active.loop) return Infinity;
  if (Number.isFinite(explicit) && explicit > 0) return explicit;
  if (clip) {
    const clipDuration = cameraAnimationDuration(clip);
    const speed = Math.max(1e-4, Math.abs(Number(active.speed) || 1));
    const start = Math.max(0, Number(active.playStart) || 0);
    return Math.max(0, (clipDuration - start) / speed);
  }
  return 0;
}

function beginExit(state, exitFrom) {
  const active = state.active;
  active.exitFrom = clonePose(exitFrom);
  active.phase = 'exit';
  active.phaseTime = 0;
  active.phaseDuration = Math.max(0, Number(active.exitDuration) || 0);
}

export function startCameraShot(state, shot, context = {}) {
  if (!state || !shot) return false;
  const cameraFor = context.cameraFor || (() => null);
  const clipFor = context.clipFor || (() => null);
  const revealCamera = cameraFor(shot.cameraId);
  if (!revealCamera) return false;
  const clip = shot.animationId ? clipFor(shot.cameraId, shot.animationId) : null;
  const revealBase = cameraPoseFromRecord(revealCamera);
  const startTime = Math.max(0, Number(shot.play?.start) || 0);
  const startPose = clip
    ? (() => {
      const sampled = sampleCameraAnimation(
        { ...clip, loop: false },
        revealBase,
        startTime,
      );
      return cameraPoseFromRecord(sampled.camera);
    })()
    : revealBase;
  const currentPose = clonePose(context.currentPose)
    || (state.presented ? clonePose(state.presented) : cameraPoseFromRecord(context.defaultPose));
  const defaultCameraId = context.defaultCameraId || context.defaultPose?.id || 'camera';
  const active = {
    shotId: shot.id,
    name: shot.name || shot.id,
    cameraId: shot.cameraId,
    animationId: clip ? shot.animationId : null,
    returnCameraId: shot.returnTo || defaultCameraId,
    lockInput: shot.lockInput === true,
    revealBase,
    enterFrom: currentPose,
    revealStart: startPose,
    phase: 'enter',
    phaseTime: 0,
    phaseDuration: Math.max(0, Number(shot.enter?.duration) || 0),
    enterDuration: Math.max(0, Number(shot.enter?.duration) || 0),
    enterEasing: normalizeEasing(shot.enter?.easing),
    exitDuration: Math.max(0, Number(shot.exit?.duration) || 0),
    exitEasing: normalizeEasing(shot.exit?.easing),
    exitFrom: startPose,
    playStart: startTime,
    speed: Number(shot.play?.speed) || 1,
    loop: shot.play?.loop === true,
    playDurationInput: shot.play?.duration,
    playDuration: 0,
    clipDuration: clip ? cameraAnimationDuration(clip) : 0,
  };
  state.active = active;
  state.presented = clonePose(currentPose);
  const events = [{ type: 'cameraShotStart', shotId: shot.id, cameraId: shot.cameraId }];
  // Share the same zero-duration phase progression as update.
  if (active.enterDuration <= 0) {
    active.phase = 'play';
    active.phaseTime = 0;
    active.phaseDuration = playDurationFor(active, clip);
    state.presented = revealPose(active, 0, clip);
    events.push({ type: 'cameraShotPhase', shotId: shot.id, phase: 'play' });
    if (!active.loop && active.phaseDuration <= 0 && active.exitDuration <= 0) {
      state.active = null;
      state.presented = null;
      events.push({ type: 'cameraShotEnd', shotId: shot.id });
    } else if (!active.loop && active.phaseDuration <= 0) {
      beginExit(state, state.presented);
      events.push({ type: 'cameraShotPhase', shotId: shot.id, phase: 'exit' });
    }
  }
  return { active: Boolean(state.active), events };
}

export function stopCameraShot(state, context = {}) {
  if (!state?.active) return { stopped: false, events: [] };
  const active = state.active;
  if (active.phase === 'exit') return { stopped: false, events: [] };
  const from = clonePose(context.currentPose) || clonePose(state.presented) || clonePose(active.exitFrom);
  beginExit(state, from);
  state.presented = clonePose(from);
  const events = [{ type: 'cameraShotPhase', shotId: active.shotId, phase: 'exit' }];
  if (active.exitDuration <= 0) {
    state.active = null;
    state.presented = null;
    events.push({ type: 'cameraShotEnd', shotId: active.shotId });
  }
  return { stopped: true, events };
}

export function updateCameraShot(state, dt, context = {}) {
  if (!state?.active) return { active: false, pose: null, events: [] };
  const active = state.active;
  const steps = Math.max(0, Number(dt) || 0);
  const defaultPose = context.defaultPose ? cameraPoseFromRecord(context.defaultPose) : null;
  const cameraFor = context.cameraFor || (() => null);
  const clipFor = context.clipFor || (() => null);
  const events = [];
  let ended = false;
  let pose = state.presented;
  const clip = active.animationId ? clipFor(active.cameraId, active.animationId) : null;

  if (active.phase === 'enter') {
    active.phaseTime += steps;
    const duration = Math.max(0, active.enterDuration);
    const raw = duration > 0 ? Math.min(1, active.phaseTime / duration) : 1;
    pose = blendCameraPoses(active.enterFrom, active.revealStart, raw, active.enterEasing);
    if (raw >= 1) {
      active.phase = 'play';
      active.phaseTime = 0;
      active.phaseDuration = playDurationFor(active, clip);
      events.push({ type: 'cameraShotPhase', shotId: active.shotId, phase: 'play' });
      pose = revealPose(active, 0, clip);
    }
  } else if (active.phase === 'play') {
    active.phaseTime += steps;
    pose = revealPose(active, active.phaseTime, clip);
    if (!active.loop && active.phaseTime >= active.phaseDuration - 1e-9) {
      // Freeze the exact ending pose, then glide back to the default camera.
      pose = revealPose(active, active.phaseDuration, clip);
      beginExit(state, pose);
      events.push({ type: 'cameraShotPhase', shotId: active.shotId, phase: 'exit' });
    }
  } else if (active.phase === 'exit') {
    active.phaseTime += steps;
    const duration = Math.max(0, active.exitDuration);
    const raw = duration > 0 ? Math.min(1, active.phaseTime / duration) : 1;
    const target = defaultPose || cameraPoseFromRecord(cameraFor(active.returnCameraId) || {});
    pose = blendCameraPoses(active.exitFrom, target, raw, active.exitEasing);
    if (raw >= 1) {
      ended = true;
    }
  }

  // Zero-duration transitions complete immediately.
  let guard = 0;
  while (!ended && state.active && guard++ < 6) {
    if (state.active.phase === 'play' && !state.active.loop
      && state.active.phaseDuration <= 0) {
      const exitPose = revealPose(state.active, 0, clip);
      beginExit(state, exitPose);
      events.push({ type: 'cameraShotPhase', shotId: state.active.shotId, phase: 'exit' });
      continue;
    }
    if (state.active.phase === 'exit' && state.active.exitDuration <= 0) {
      ended = true;
      break;
    }
    break;
  }

  if (ended || !state.active) {
    const shotId = active.shotId;
    state.active = null;
    state.presented = null;
    events.push({ type: 'cameraShotEnd', shotId });
    return { active: false, pose: null, events };
  }
  state.presented = clonePose(pose);
  return { active: true, pose: clonePose(pose), events };
}

export function cameraShotSnapshot(state) {
  const active = state?.active;
  if (!active) return { active: false };
  return {
    active: true,
    shotId: active.shotId,
    cameraId: active.cameraId,
    animationId: active.animationId,
    phase: active.phase,
    phaseTime: active.phaseTime,
    phaseDuration: Number.isFinite(active.phaseDuration) ? active.phaseDuration : null,
    lockInput: active.lockInput,
    returnCameraId: active.returnCameraId,
    presented: state.presented ? clonePose(state.presented) : null,
  };
}

// Alias used by logs/debug surfaces.
export { evaluateEasing as evaluateCameraShotEasing };
