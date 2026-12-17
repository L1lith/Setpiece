// Keyframed camera clips.
//
// A camera animation is authored data in scene.json and sampled by the same
// pure function in the editor preview, editor Play, offline export and the
// Lili renderer plugin. Position/rotation keys are absolute world-space values
// (rotation in Euler degrees, matching mat4.composeMatrix). An optional target
// track overrides rotation with a world look-at point so flythroughs can orbit
// or track a subject without hand-solving Euler angles. Sampling never mutates
// the base camera record.
import * as M4 from './mat4.js';
import { sampleTrack } from './animation.js';

export const CAMERA_ANIMATION_PROPERTIES = Object.freeze([
  'position', 'rotation', 'target', 'fov', 'warp', 'orthoHeight',
]);

export function cameraAnimationDuration(clip) {
  const value = Number(clip?.duration);
  if (!Number.isFinite(value)) return 1;
  return Math.max(1e-4, value);
}

export function cameraAnimationProperty(clip, property) {
  return (clip?.tracks || []).find((track) => track?.property === property && track.keys?.length) || null;
}

function sampleCameraValue(track, time, fallback) {
  if (!track) return fallback;
  const value = sampleTrack(track, time);
  if (value === undefined) return fallback;
  if (Array.isArray(fallback) || Array.isArray(value)) {
    return [0, 1, 2].map((index) => Number(value?.[index]) || 0);
  }
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : fallback;
}

function baseCameraPose(baseCamera) {
  const matrix = Array.isArray(baseCamera?.matrix) && baseCamera.matrix.length === 16
    ? baseCamera.matrix
    : M4.identity();
  const pose = M4.decompose(matrix);
  return {
    matrix,
    position: pose.position.slice(0, 3),
    rotation: pose.rotation.slice(0, 3),
    scale: pose.scale.slice(0, 3),
  };
}

export function cameraLookMatrix(position, target, scale = [1, 1, 1]) {
  const eye = position;
  const goal = target;
  const dx = goal[0] - eye[0];
  const dy = goal[1] - eye[1];
  const dz = goal[2] - eye[2];
  if (Math.hypot(dx, dy, dz) < 1e-6) return null;
  const view = M4.lookAt(eye, goal, [0, 1, 0]);
  const matrix = M4.invert(view);
  if (!matrix) return null;
  // Camera look-at does not author scale; preserve any base scale on the
  // basis axes by composing position only when scale is non-unit (normally 1).
  const uniform = scale.every((value) => Math.abs(value - 1) < 1e-6);
  return uniform ? matrix : M4.multiply(matrix, M4.scale(scale[0], scale[1], scale[2]));
}

/**
 * Sample one camera animation clip against a base camera record.
 * Returns a new camera record (never mutates the authored one).
 */
export function sampleCameraAnimation(clip, baseCamera, time = 0) {
  const base = baseCamera && typeof baseCamera === 'object' ? baseCamera : {};
  const duration = cameraAnimationDuration(clip);
  const rawTime = Number(time) || 0;
  const loop = clip?.loop !== false;
  let sampleTime;
  if (loop) {
    sampleTime = ((rawTime % duration) + duration) % duration;
  } else {
    sampleTime = Math.max(0, Math.min(duration, rawTime));
  }
  const positionTrack = cameraAnimationProperty(clip, 'position');
  const rotationTrack = cameraAnimationProperty(clip, 'rotation');
  const targetTrack = cameraAnimationProperty(clip, 'target');
  const fovTrack = cameraAnimationProperty(clip, 'fov');
  const warpTrack = cameraAnimationProperty(clip, 'warp');
  const orthoHeightTrack = cameraAnimationProperty(clip, 'orthoHeight');
  const pose = baseCameraPose(base);
  const hasPoseTrack = Boolean(positionTrack || rotationTrack || targetTrack);
  let matrix = pose.matrix.slice();
  let position = pose.position;
  let rotation = pose.rotation;
  if (hasPoseTrack) {
    position = sampleCameraValue(positionTrack, sampleTime, pose.position);
    rotation = sampleCameraValue(rotationTrack, sampleTime, pose.rotation);
    const target = targetTrack ? sampleCameraValue(targetTrack, sampleTime, null) : null;
    const looked = target ? cameraLookMatrix(position, target, pose.scale) : null;
    matrix = looked || M4.composeMatrix(position, rotation, pose.scale);
  }
  const resolution = Array.isArray(base.resolution) && base.resolution.length >= 2
    ? [Number(base.resolution[0]) || 1280, Number(base.resolution[1]) || 960]
    : [1280, 960];
  const camera = {
    ...base,
    matrix,
    resolution,
    fov: sampleCameraValue(fovTrack, sampleTime, Number(base.fov) || 48),
    warp: Math.max(0, Math.min(1,
      sampleCameraValue(warpTrack, sampleTime, base.warp == null ? 0.5 : Number(base.warp)))),
    orthoHeight: sampleCameraValue(
      orthoHeightTrack, sampleTime, Number(base.orthoHeight) || 360,
    ),
  };
  return {
    camera,
    time: sampleTime,
    rawTime,
    duration,
    finished: !loop && rawTime >= duration - 1e-9,
    position,
    rotation,
  };
}
