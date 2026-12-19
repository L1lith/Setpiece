// Deterministic locked-camera rig state shared by editor Play, runtime/game
// and the Lili plugins. A locked attachment ignores the parent's rotation:
// position still follows (with the attachment's position lag) while the world
// yaw stays at a base direction until an input action toggles or cycles it in
// fixed degree steps. Movement resolves against the logical target yaw
// immediately; the visual yaw optionally eases over transition seconds.
import { attachmentKey, attachmentRefKey, attachmentYawFromMatrix } from './attachments.js';
import { normalizeCameraTurnConfig, actionPressed } from './input.js';

export function createCameraRigState(options = {}) {
  let config = normalizeCameraTurnConfig(options.cameraTurnConfig ?? options.config);
  let attachments = Array.isArray(options.attachments) ? options.attachments : [];
  const rigs = new Map();

  const rebuild = (baseMatrices = new Map(), { reset = false } = {}) => {
    const nextKeys = new Set();
    for (const attachment of attachments) {
      if (!attachment || attachment.enabled === false) continue;
      if (attachment.follow?.rotationMode !== 'locked') continue;
      const childKey = attachmentRefKey(attachment.child);
      const parentKey = attachmentRefKey(attachment.parent);
      if (!childKey || !parentKey) continue;
      nextKeys.add(childKey);
      if (!reset && rigs.has(childKey)) continue;
      const parentMatrix = baseMatrices instanceof Map
        ? baseMatrices.get(parentKey)
        : baseMatrices?.[parentKey];
      const baseYaw = attachmentYawFromMatrix(parentMatrix);
      rigs.set(childKey, {
        attachmentId: attachment.id || null,
        childKey,
        parentKey,
        baseYaw,
        index: 0,
        targetYaw: baseYaw,
        visualYaw: baseYaw,
        tweenFrom: baseYaw,
        tweenTo: baseYaw,
        tweenTime: 0,
        tweenDuration: 0,
      });
    }
    for (const key of [...rigs.keys()]) {
      if (!nextKeys.has(key)) rigs.delete(key);
    }
    return rigs;
  };

  if (options.baseMatrices) rebuild(options.baseMatrices);

  const setAttachments = (list = [], baseMatrices = new Map()) => {
    attachments = Array.isArray(list) ? list : [];
    rebuild(baseMatrices, { reset: true });
  };

  const setConfig = (next) => {
    config = normalizeCameraTurnConfig(next);
  };

  const activeRig = (activeCameraId) => rigs.get(attachmentKey('camera', activeCameraId)) || null;

  const lockedYaws = () => {
    const map = new Map();
    for (const [key, rig] of rigs) map.set(key, rig.visualYaw);
    return map;
  };

  const update = (actions, previousActions, dt, activeCameraId) => {
    const events = [];
    if (config.enabled && actionPressed(actions, previousActions, config.action)) {
      const rig = activeRig(activeCameraId);
      if (rig) {
        const step = Math.max(1, Math.min(180, Number(config.stepDegrees) || 90));
        if (config.mode === 'cycleRight' || config.mode === 'cycleLeft') {
          const count = Math.max(1, Math.round(360 / step));
          const direction = config.mode === 'cycleLeft' ? -1 : 1;
          rig.index = ((rig.index + direction) % count + count) % count;
        } else {
          rig.index = rig.index ? 0 : 1;
        }
        // Engine camera look direction is -Z forward, screen right = worldUp x
        // forward. A visual right turn moves -Z to world -X, which is +90° in
        // this yaw convention (R_y(+90) maps local -Z to -X).
        rig.targetYaw = rig.baseYaw + rig.index * step * Math.PI / 180;
        rig.tweenFrom = rig.visualYaw;
        rig.tweenTo = rig.targetYaw;
        rig.tweenTime = 0;
        rig.tweenDuration = Math.max(0, Number(config.transition) || 0);
        if (rig.tweenDuration <= 0) rig.visualYaw = rig.targetYaw;
        events.push({
          type: 'cameraTurn',
          attachmentId: rig.attachmentId,
          index: rig.index,
          targetYaw: rig.targetYaw,
          action: config.action,
        });
      }
    }
    for (const rig of rigs.values()) {
      if (rig.tweenTime < rig.tweenDuration) {
        rig.tweenTime = Math.min(rig.tweenDuration, rig.tweenTime + dt);
        const raw = rig.tweenDuration > 0 ? rig.tweenTime / rig.tweenDuration : 1;
        const eased = raw * raw * (3 - 2 * raw);
        rig.visualYaw = rig.tweenFrom + (rig.tweenTo - rig.tweenFrom) * eased;
        if (rig.tweenTime >= rig.tweenDuration) rig.visualYaw = rig.tweenTo;
      }
    }
    return events;
  };

  const movementYaw = (activeCameraId) => {
    const rig = activeRig(activeCameraId);
    return rig ? rig.targetYaw : null;
  };

  const snapshot = (activeCameraId) => {
    const active = activeRig(activeCameraId);
    return {
      config: { ...config },
      active: active
        ? {
          childKey: active.childKey,
          attachmentId: active.attachmentId,
          baseYaw: active.baseYaw,
          index: active.index,
          targetYaw: active.targetYaw,
          visualYaw: active.visualYaw,
          tweenTime: active.tweenTime,
          tweenDuration: active.tweenDuration,
        }
        : null,
      rigs: [...rigs.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([childKey, rig]) => ({
          childKey,
          attachmentId: rig.attachmentId,
          baseYaw: rig.baseYaw,
          index: rig.index,
          targetYaw: rig.targetYaw,
          visualYaw: rig.visualYaw,
        })),
    };
  };

  return {
    rebuild,
    setAttachments,
    setConfig,
    update,
    lockedYaws,
    movementYaw,
    activeRig,
    snapshot,
    get config() { return { ...config }; },
  };
}

/** Seed base matrices from authored scene objects/cameras (pre-entity mount). */
export function cameraRigBaseMatricesFromScene(scene = {}) {
  const matrices = new Map();
  for (const object of scene.objects || []) {
    const matrix = Array.isArray(object.matrix) && object.matrix.length === 16
      ? object.matrix
      : [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    matrices.set(attachmentKey('object', object.id), matrix);
  }
  for (const camera of Array.isArray(scene.cameras) && scene.cameras.length
    ? scene.cameras
    : [{ id: 'camera', ...(scene.camera || {}) }]) {
    const matrix = Array.isArray(camera.matrix) && camera.matrix.length === 16
      ? camera.matrix
      : [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    matrices.set(attachmentKey('camera', camera.id || 'camera'), matrix);
  }
  return matrices;
}
