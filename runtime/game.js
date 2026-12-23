// Fixed-step game simulation shared by editor Play and the exported Lili game.
//
// The simulation owns plain entity records with Lili's documented 3D-friendly
// names (`x/y/z`, `width/height/depth`, rotation and scale). It never parses an
// SVG, never renders, and never reads wall-clock time: the caller supplies the
// frame delta and explicit input, and the internal accumulator advances exact
// fixed steps. The same step() calls therefore produce identical transforms on
// the editor viewport and inside a Lili plugin.
import { migrateSceneDocument, normalizeOptionalSections, normalizeAttachment } from '../engine/src/scene-schema.js';
import * as M4 from '../engine/src/mat4.js';
import { createRng } from '../engine/src/random.js';
import { createPhysicsWorld } from '../engine/src/collision.js';
import {
  sampleClip,
  blendSamples,
  applyObjectTracks,
  objectPartPlaces,
  objectPartStates,
  objectOpacity as animatedOpacity,
  objectVisible as animatedVisible,
} from '../engine/src/animation.js';
import { createStateMachine, stateMachineBlendWeight } from '../engine/src/state-machine.js';
import {
  createTimelineEventTrackers,
  updateTimelineEventTracker,
} from '../engine/src/timeline-events.js';
import { sampleCameraAnimation, cameraAnimationDuration } from '../engine/src/camera-animation.js';
import {
  createCameraShotState,
  startCameraShot,
  stopCameraShot as stopCameraShotState,
  updateCameraShot,
  cameraShotSnapshot,
  cameraShotPresented,
  cameraShotLockInput,
  cameraPoseFromRecord,
} from '../engine/src/camera-shot.js';
import {
  attachmentKey,
  attachmentRefKey,
  attachmentYawFromMatrix,
  createAttachmentState,
  resolveAttachments,
} from '../engine/src/attachments.js';
import {
  resolveActionState,
  actionPressed,
  movementFromActions,
  normalizeInputSection,
  normalizeCameraTurnConfig,
} from '../engine/src/input.js';

function objectSize(object) {
  if (Array.isArray(object.size) && object.size.length >= 2) {
    return [
      Number(object.size[0]) || 100,
      Number(object.size[1]) || 100,
      Number(object.size[2]) || (object.kind === 'cube' ? 100 : 0),
    ];
  }
  if (object.kind === 'cube') return [100, 100, 100];
  if (object.kind === 'shape' && object.plane?.size) {
    return [Number(object.plane.size[0]) || 100, Number(object.plane.size[1]) || 100, 0];
  }
  return [100, 100, 0];
}

/**
 * Convert one authored scene object to the entity record used by the
 * simulation and the Lili adapter. `matrix` already places the object centre
 * at its translation (the editor's artworkPlacement maps the doc centre to the
 * origin), so x/y/z are the decomposition of that matrix.
 */
export function entityFromSceneObject(object, doc = {}) {
  const transform = M4.decompose(object.matrix || M4.identity());
  const [width, height, depth] = objectSize(object);
  const actor = (doc.play?.actors || []).find((entry) => entry.objectId === object.id);
  const isPlayer = doc.play?.playerObjectId === object.id;
  const controller = actor?.controller === 'character' || isPlayer ? 'character' : 'static';
  return {
    id: object.id,
    name: object.name || object.id,
    kind: object.kind || 'svg',
    sourceId: object.id,
    x: transform.position[0],
    y: transform.position[1],
    z: transform.position[2],
    width: actor?.width ?? width,
    height: actor?.height ?? height,
    depth: actor?.depth ?? depth,
    rotation: {
      x: transform.rotation[0],
      y: transform.rotation[1],
      z: transform.rotation[2],
    },
    scale: {
      x: transform.scale[0],
      y: transform.scale[1],
      z: transform.scale[2],
    },
    velocity: { x: 0, y: 0, z: 0 },
    grounded: false,
    visible: object.visible !== false,
    opacity: object.opacity ?? 1,
    renderPriority: Number(object.renderPriority) || 0,
    level: object.level || 'main',
    controller,
    actorId: actor?.id || (isPlayer ? 'player' : null),
    speed: actor?.speed ?? 120,
    jumpSpeed: actor?.jumpSpeed ?? 560,
    source: object,
  };
}

export function matrixFromEntity(entity) {
  return M4.composeMatrix(
    [entity.x, entity.y, entity.z],
    [entity.rotation?.x || 0, entity.rotation?.y || 0, entity.rotation?.z || 0],
    [entity.scale?.x ?? 1, entity.scale?.y ?? 1, entity.scale?.z ?? 1],
  );
}

function createEntityMap(scene) {
  const map = new Map();
  for (const object of scene.objects || []) {
    const entity = entityFromSceneObject(object, scene);
    map.set(entity.id, entity);
  }
  return map;
}

function resolveAuthoredBox(entry, objectsById) {
  const object = entry.objectId ? objectsById.get(entry.objectId) : null;
  const position = Array.isArray(entry.position) ? entry.position.slice(0, 3) : [0, 0, 0];
  let size = Array.isArray(entry.size) ? entry.size.slice(0, 3) : [1, 1, 1];
  if (object) {
    const transform = M4.decompose(object.matrix || M4.identity());
    position[0] += transform.position[0];
    position[1] += transform.position[1];
    position[2] += transform.position[2];
    // Object-backed colliders default to the object's own extent. The schema's
    // 1x1x1 default is only for a standalone collider with no object id.
    if (entry.shape !== 'capsule' && entry.shape !== 'plane'
      && Math.abs(size[0] - 1) < 1e-9 && Math.abs(size[1] - 1) < 1e-9 && Math.abs(size[2] - 1) < 1e-9) {
      const extent = objectSize(object);
      size = [
        Math.max(1, Math.abs(extent[0] * transform.scale[0])),
        Math.max(1, Math.abs(extent[1] * transform.scale[1])),
        Math.max(1, Math.abs((extent[2] || 100) * transform.scale[2])),
      ];
    }
  }
  return {
    ...entry,
    position,
    size,
    level: entry.level || object?.level || 'main',
  };
}

function sceneVoxelMap(scene, objectsById, sections) {
  const map = new Map();
  for (const object of scene.objects || []) {
    if (object.kind !== 'voxel' || !object.voxel) continue;
    map.set(object.id, {
      ...object.voxel,
      cellSize: Number(object.voxel.cellSize) || sections.voxel.cellSize || 1,
    });
  }
  // A collider may also reference a top-level voxel volume.
  for (const [id, volume] of Object.entries(sections.voxel.objects || {})) {
    if (!map.has(id)) map.set(id, volume);
  }
  return map;
}

/**
 * Create a deterministic fixed-step game for a migrated scene document.
 *
 * `step(dtSeconds)` advances the accumulator by dt and runs whole fixed steps;
 * `stepFixed()` runs exactly one fixed step (used by replay/export/tests).
 * `render()` returns the render-state snapshot (or invokes options.render).
 */
export function createGame(options = {}) {
  const scene = migrateSceneDocument(options.scene || {
    format: 'setpiece.scene',
    version: 2,
    objects: [],
  });
  const sections = normalizeOptionalSections(scene);
  const fixedStep = Math.max(1 / 240, Number(options.fixedStep) || sections.play.fixedStep || 1 / 60);
  const gravity = Array.isArray(options.gravity)
    ? options.gravity.slice(0, 3)
    : (sections.play.gravity || [0, -9.81, 0]).slice();
  const seed = options.seed ?? sections.play.seed ?? 1;
  const rng = createRng(seed);
  const entities = createEntityMap(scene);
  const objectsById = new Map((scene.objects || []).map((object) => [object.id, object]));
  const input = options.input || { keys: new Set() };
  const events = [];
  const eventListeners = new Map();
  const fixedStepHooks = [];
  let accumulator = 0;
  let clock = 0;
  let stepCount = 0;
  let jumpHeld = false;
  let activeLevel = options.level || sections.play.startLevel || 'main';
  const levelNames = new Set([activeLevel, ...(sections.play.levels || [])]);
  const cameraRecords = new Map(
    (Array.isArray(scene.cameras) && scene.cameras.length
      ? scene.cameras
      : [{ id: 'camera', name: 'Camera', ...(scene.camera || {}) }])
      .map((camera) => [camera.id, camera]),
  );
  let activeCameraId = cameraRecords.has(scene.activeCameraId)
    ? scene.activeCameraId
    : ([...cameraRecords.keys()][0] || 'camera');
  const cameraClips = new Map((sections.cameraAnimations || []).map((clip) => [clip.id, clip]));
  let cameraAnimation = null;
  let attachments = (sections.attachments || []).map((entry) => JSON.parse(JSON.stringify(entry)));
  let attachmentState = createAttachmentState();
  let attachmentResult = { matrices: new Map(), state: attachmentState, order: [], active: [] };
  const inputConfig = normalizeInputSection(sections.input);
  const cameraTurnConfig = normalizeCameraTurnConfig(sections.play.cameraTurn);
  let lastActions = {};
  let previousActions = {};
  const lockedRigs = new Map();
  const cameraShots = (sections.cameraShots || []).map((entry) => JSON.parse(JSON.stringify(entry)));
  const cameraShotState = createCameraShotState();
  const timelineEventTrackers = createTimelineEventTrackers();
  const machineTimelineState = new Map();
  let cameraAnimationSession = 0;
  const firedTimelineEvents = [];

  const on = (type, listener) => {
    if (typeof type !== 'string' || typeof listener !== 'function') return () => {};
    if (!eventListeners.has(type)) eventListeners.set(type, new Set());
    eventListeners.get(type).add(listener);
    return () => off(type, listener);
  };
  const off = (type, listener) => {
    eventListeners.get(type)?.delete(listener);
  };
  const emit = (type, payload = {}) => {
    const event = { type, time: clock, ...payload };
    events.push(event);
    for (const listener of [...(eventListeners.get(type) || [])]) {
      try {
        listener(event);
      } catch (error) {
        if (typeof options.onListenerError === 'function') options.onListenerError(error, type);
        else console.warn(`game listener ${type} failed`, error);
      }
    }
    if (typeof options.onEvent === 'function') options.onEvent(event);
    return event;
  };
  const addFixedStepHook = (hook) => {
    if (typeof hook !== 'function') return () => {};
    fixedStepHooks.push(hook);
    return () => {
      const index = fixedStepHooks.indexOf(hook);
      if (index >= 0) fixedStepHooks.splice(index, 1);
    };
  };

  const entityList = () => [...entities.values()];
  // The player survives a level load; other objects belong to one level.
  const activeEntities = () => {
    const player = playerEntity();
    return entityList().filter((entity) => entity.level === activeLevel || entity.id === player?.id);
  };
  const playerEntity = () => {
    const id = sections.play.playerObjectId;
    if (id && entities.has(id)) return entities.get(id);
    return entityList().find((entity) => entity.controller === 'character') || null;
  };
  const voxels = sceneVoxelMap(scene, objectsById, sections);
  const physics = createPhysicsWorld({
    colliders: sections.colliders.map((entry) => resolveAuthoredBox(entry, objectsById)),
    triggers: sections.triggers.map((entry) => resolveAuthoredBox(entry, objectsById)),
    voxels,
    gravity,
    groundY: Number(options.groundY ?? sections.play.groundY ?? 0),
    level: activeLevel,
  });
  const clipsById = new Map((sections.animations || []).map((clip) => [clip.id, clip]));
  const machineInstances = new Map();
  for (const machine of sections.stateMachines || []) {
    if (!machine.objectId || !entities.has(machine.objectId)) continue;
    machineInstances.set(machine.objectId, createStateMachine(machine, { clips: clipsById }));
  }

  const attachmentForChild = (kind, id) => attachments.find((entry) => {
    if (!entry || entry.enabled === false) return false;
    return entry.child?.kind === kind && entry.child?.id === id;
  }) || null;

  const attachmentBaseMatrices = () => {
    const baseMatrices = new Map();
    for (const entity of entityList()) {
      baseMatrices.set(attachmentKey('object', entity.id), matrixFromEntity(entity));
    }
    for (const [id, camera] of cameraRecords) {
      baseMatrices.set(
        attachmentKey('camera', id),
        Array.isArray(camera.matrix) && camera.matrix.length === 16 ? camera.matrix : M4.identity(),
      );
    }
    return baseMatrices;
  };

  const rebuildLockedRigs = () => {
    const baseMatrices = attachmentBaseMatrices();
    const nextKeys = new Set();
    for (const attachment of attachments) {
      if (!attachment || attachment.enabled === false) continue;
      if (attachment.follow?.rotationMode !== 'locked') continue;
      const childKey = attachmentRefKey(attachment.child);
      const parentKey = attachmentRefKey(attachment.parent);
      if (!childKey || !parentKey) continue;
      nextKeys.add(childKey);
      if (lockedRigs.has(childKey)) continue;
      const parentMatrix = baseMatrices.get(parentKey) || M4.identity();
      const baseYaw = attachmentYawFromMatrix(parentMatrix);
      lockedRigs.set(childKey, {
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
    for (const key of [...lockedRigs.keys()]) {
      if (!nextKeys.has(key)) lockedRigs.delete(key);
    }
  };

  const lockedYawMap = () => {
    const map = new Map();
    for (const [key, rig] of lockedRigs) map.set(key, rig.visualYaw);
    return map;
  };

  const updateAttachments = (dt = 0) => {
    attachmentResult = resolveAttachments({
      attachments,
      baseMatrices: attachmentBaseMatrices(),
      state: attachmentState,
      dt,
      lockedYaws: lockedYawMap(),
    });
    attachmentState = attachmentResult.state;
    return attachmentResult;
  };

  const activeLockedRig = () => lockedRigs.get(attachmentKey('camera', activeCameraId)) || null;

  const cameraTurnSnapshot = () => ({
    config: { ...cameraTurnConfig },
    active: activeLockedRig()
      ? {
        childKey: activeLockedRig().childKey,
        attachmentId: activeLockedRig().attachmentId,
        baseYaw: activeLockedRig().baseYaw,
        index: activeLockedRig().index,
        targetYaw: activeLockedRig().targetYaw,
        visualYaw: activeLockedRig().visualYaw,
        tweenTime: activeLockedRig().tweenTime,
        tweenDuration: activeLockedRig().tweenDuration,
      }
      : null,
    rigs: [...lockedRigs.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([childKey, rig]) => ({
        childKey,
        attachmentId: rig.attachmentId,
        baseYaw: rig.baseYaw,
        index: rig.index,
        targetYaw: rig.targetYaw,
        visualYaw: rig.visualYaw,
      })),
  });

  const updateCameraTurn = (actions, dt) => {
    if (cameraTurnConfig.enabled
      && actionPressed(actions, previousActions, cameraTurnConfig.action)) {
      const rig = activeLockedRig();
      if (rig) {
        const step = Math.max(1, Math.min(180, Number(cameraTurnConfig.stepDegrees) || 90));
        if (cameraTurnConfig.mode === 'cycleRight' || cameraTurnConfig.mode === 'cycleLeft') {
          const count = Math.max(1, Math.round(360 / step));
          const direction = cameraTurnConfig.mode === 'cycleLeft' ? -1 : 1;
          rig.index = ((rig.index + direction) % count + count) % count;
        } else {
          rig.index = rig.index ? 0 : 1;
        }
        // Right turn increases R_y yaw in the engine camera convention:
        // looking -Z turns toward world -X (screen right).
        rig.targetYaw = rig.baseYaw + rig.index * step * Math.PI / 180;
        rig.tweenFrom = rig.visualYaw;
        rig.tweenTo = rig.targetYaw;
        rig.tweenTime = 0;
        rig.tweenDuration = Math.max(0, Number(cameraTurnConfig.transition) || 0);
        if (rig.tweenDuration <= 0) rig.visualYaw = rig.targetYaw;
        emit('cameraTurn', {
          attachmentId: rig.attachmentId,
          index: rig.index,
          targetYaw: rig.targetYaw,
          action: cameraTurnConfig.action,
        });
      }
    }
    for (const rig of lockedRigs.values()) {
      if (rig.tweenTime < rig.tweenDuration) {
        rig.tweenTime = Math.min(rig.tweenDuration, rig.tweenTime + dt);
        const raw = rig.tweenDuration > 0 ? rig.tweenTime / rig.tweenDuration : 1;
        const eased = raw * raw * (3 - 2 * raw);
        rig.visualYaw = rig.tweenFrom + (rig.tweenTo - rig.tweenFrom) * eased;
        if (rig.tweenTime >= rig.tweenDuration) rig.visualYaw = rig.tweenTo;
      }
    }
  };

  const currentCameraMatrixForMovement = () => {
    const base = cameraRecords.get(activeCameraId)
      || cameraRecords.values().next().value
      || scene.camera
      || {};
    if (cameraAnimation) {
      const clip = cameraClips.get(cameraAnimation.clipId);
      if (clip) {
        const sampled = sampleCameraAnimation(
          cameraAnimation.loop ? clip : { ...clip, loop: false },
          base,
          cameraAnimation.time,
        );
        if (Array.isArray(sampled.camera?.matrix) && sampled.camera.matrix.length === 16) {
          return sampled.camera.matrix;
        }
      }
    }
    const solved = attachmentResult.active.find((entry) => (
      entry.childKey === attachmentKey('camera', activeCameraId)
    ));
    if (solved?.matrix) return solved.matrix;
    return Array.isArray(base.matrix) && base.matrix.length === 16 ? base.matrix : M4.identity();
  };

  const cameraForShot = (cameraId) => cameraRecords.get(cameraId) || null;
  const clipForShot = (cameraId, animationId) => {
    const clip = cameraClips.get(animationId);
    if (!clip) return null;
    return (clip.cameraId && clip.cameraId !== cameraId) ? null : clip;
  };
  const cameraShotDefaultPose = () => {
    const returnId = cameraShotState.active?.returnCameraId || activeCameraId;
    if (returnId === activeCameraId) return resolveActiveCamera().camera;
    const record = cameraRecords.get(returnId) || {};
    const solved = attachmentResult.active.find((entry) => (
      entry.childKey === attachmentKey('camera', returnId)
    ));
    return solved ? { ...record, matrix: solved.matrix.slice() } : { ...record };
  };
  const emitShotEvents = (events = []) => {
    for (const event of events) {
      if (!event?.type) continue;
      const { type, ...payload } = event;
      emit(type, payload);
    }
  };
  const playCameraShot = (shotId) => {
    const shot = cameraShots.find((entry) => entry.id === shotId);
    if (!shot) return false;
    const defaultPose = cameraShotDefaultPose();
    const currentPose = cameraShotPresented(cameraShotState) || defaultPose;
    const result = startCameraShot(cameraShotState, shot, {
      currentPose,
      defaultPose,
      defaultCameraId: activeCameraId,
      cameraFor: cameraForShot,
      clipFor: clipForShot,
    });
    if (!result) return false;
    emitShotEvents(result.events);
    emit('cameraShotState', cameraShotSnapshot(cameraShotState));
    return true;
  };
  const stopCameraShot = () => {
    if (!cameraShotState.active) return false;
    const result = stopCameraShotState(cameraShotState, {
      currentPose: cameraShotPresented(cameraShotState),
      defaultPose: cameraShotDefaultPose(),
    });
    emitShotEvents(result.events);
    return result.stopped === true;
  };

  const applyTriggerActions = (trigger) => {
    for (const action of Array.isArray(trigger?.actions) ? trigger.actions : []) {
      if (!action || typeof action !== 'object') continue;
      if (action.type === 'loadLevel' && typeof action.level === 'string') {
        setLevel(action.level, action.spawn || action.position || [0, 40, 0]);
        continue;
      }
      if (action.type === 'spawn' || action.type === 'setPosition') {
        const player = playerEntity();
        const position = action.position || action.spawn;
        if (player && Array.isArray(position)) {
          player.x = Number(position[0]) || 0;
          player.y = Number(position[1]) || 0;
          player.z = Number(position[2]) || 0;
          player.velocity = { x: 0, y: 0, z: 0 };
          player.grounded = false;
        }
        emit('spawn', { action });
        continue;
      }
      if (action.type === 'setCamera') {
        setCamera(String(action.cameraId || action.id || ''));
        continue;
      }
      if (action.type === 'playCameraAnimation') {
        playCameraAnimation(
          String(action.animationId || action.clipId || action.id || ''),
          { loop: action.loop, speed: action.speed },
        );
        continue;
      }
      if (action.type === 'stopCameraAnimation') {
        stopCameraAnimation();
        continue;
      }
      if (action.type === 'playCameraShot') {
        playCameraShot(String(action.shotId || action.id || ''));
        continue;
      }
      if (action.type === 'stopCameraShot') {
        stopCameraShot();
        continue;
      }
      if (action.type === 'setAnimationParameter' || action.type === 'setStateParameter') {
        const objectId = action.objectId || playerEntity()?.id;
        const name = action.parameter || action.name;
        if (objectId && name) machineInstances.get(objectId)?.setParameter(name, action.value);
        emit('animationParameter', { objectId, name, value: action.value, action });
        continue;
      }
      if (action.type === 'triggerAnimation') {
        const objectId = action.objectId || playerEntity()?.id;
        const name = action.name || action.trigger || action.animation;
        if (objectId && name) machineInstances.get(objectId)?.trigger(name);
        emit('animationTrigger', { objectId, name, action });
        continue;
      }
      if (action.type === 'emit') {
        emit('trigger-event', {
          event: String(action.event || 'trigger'),
          triggerId: trigger?.id || null,
          action,
        });
        continue;
      }
      emit('action', { action, triggerId: trigger?.id || null });
    }
  };

  const runTimelineFired = (fired, clip) => {
    if (!fired?.length) return;
    for (const entry of fired) {
      const payload = {
        clipId: clip?.id || null,
        eventId: entry.event?.id || null,
        name: entry.event?.name || entry.event?.id || null,
        edge: entry.edge,
        action: entry.action || null,
        time: Number((entry.time || 0).toFixed(6)),
      };
      firedTimelineEvents.push(payload);
      emit('timelineEvent', payload);
      if (entry.action && typeof entry.action === 'object') {
        applyTriggerActions({ id: entry.event?.id || null, actions: [entry.action] });
      }
    }
  };

  const runClipEvents = (events, clip, previousTime, nextTime, options = {}) => {
    if (!events?.length) return [];
    const fired = updateTimelineEventTracker(
      timelineEventTrackers,
      options.key,
      events,
      nextTime,
      {
        loop: options.loop,
        duration: options.duration,
        restart: options.restart === true,
      },
    );
    runTimelineFired(fired, clip);
    return fired;
  };

  const setCamera = (cameraId) => {
    if (!cameraRecords.has(cameraId)) return false;
    activeCameraId = cameraId;
    cameraAnimation = null;
    emit('camera', { cameraId });
    return true;
  };

  const playCameraAnimation = (clipId, opts = {}) => {
    const clip = cameraClips.get(clipId);
    if (!clip) return false;
    if (opts.cameraId && cameraRecords.has(opts.cameraId)) activeCameraId = opts.cameraId;
    else if (clip.cameraId && cameraRecords.has(clip.cameraId)) activeCameraId = clip.cameraId;
    const speed = Number(opts.speed);
    cameraAnimationSession += 1;
    cameraAnimation = {
      clipId,
      time: 0,
      playing: true,
      session: cameraAnimationSession,
      speed: Number.isFinite(speed) && Math.abs(speed) > 1e-6 ? speed : 1,
      loop: opts.loop == null ? clip.loop !== false : Boolean(opts.loop),
    };
    emit('cameraAnimation', {
      clipId,
      cameraId: activeCameraId,
      loop: cameraAnimation.loop,
      speed: cameraAnimation.speed,
    });
    return true;
  };

  const stopCameraAnimation = () => {
    if (!cameraAnimation) return false;
    const clipId = cameraAnimation.clipId;
    cameraAnimation = null;
    emit('cameraAnimationStop', { clipId });
    return true;
  };

  const setLevel = (level, spawn = null) => {
    if (typeof level === 'string' && level) {
      activeLevel = level;
      levelNames.add(level);
      physics.setLevel(level);
      emit('level', { level });
    }
    const player = playerEntity();
    if (player && spawn) {
      const position = typeof spawn === 'string'
        ? spawn.split(',').map((value) => Number(value))
        : spawn;
      if (Array.isArray(position) && position.length >= 3) {
        player.x = Number(position[0]) || 0;
        player.y = Number(position[1]) || 0;
        player.z = Number(position[2]) || 0;
        player.velocity = { x: 0, y: 0, z: 0 };
        player.grounded = false;
      }
    }
  };

  const resolveActiveCamera = (blend = 1) => {
    const baseCamera = cameraRecords.get(activeCameraId)
      || cameraRecords.values().next().value
      || scene.camera
      || {};
    let camera = {
      ...baseCamera,
      matrix: Array.isArray(baseCamera.matrix) ? baseCamera.matrix.slice() : baseCamera.matrix,
      resolution: Array.isArray(baseCamera.resolution) ? baseCamera.resolution.slice() : baseCamera.resolution,
    };
    let cameraAnimationState = null;
    let cameraAttachment = null;
    if (cameraAnimation) {
      const clip = cameraClips.get(cameraAnimation.clipId);
      if (clip) {
        let sampleTime = cameraAnimation.time;
        if (cameraAnimation.playing && blend < 1) {
          sampleTime += blend * fixedStep * cameraAnimation.speed;
        }
        const effectiveClip = cameraAnimation.loop ? clip : { ...clip, loop: false };
        const sampled = sampleCameraAnimation(effectiveClip, baseCamera, sampleTime);
        camera = sampled.camera;
        cameraAnimationState = {
          clipId: clip.id,
          time: sampled.time,
          playing: cameraAnimation.playing,
          loop: cameraAnimation.loop,
          speed: cameraAnimation.speed,
          finished: sampled.finished,
        };
      }
    } else {
      const cameraKey = attachmentKey('camera', activeCameraId);
      const solved = attachmentResult.active.find((entry) => entry.childKey === cameraKey);
      if (solved) {
        camera = {
          ...baseCamera,
          matrix: solved.matrix.slice(),
          resolution: Array.isArray(baseCamera.resolution) ? baseCamera.resolution.slice() : baseCamera.resolution,
        };
        cameraAttachment = {
          id: solved.id,
          parent: solved.parent,
          positionLag: solved.positionLag,
          rotationLag: solved.rotationLag,
          rotationMode: solved.rotationMode || 'parent',
          lockedYaw: solved.lockedYaw ?? null,
        };
      }
    }
    return { camera, cameraAnimationState, cameraAttachment };
  };

  const stepFixed = () => {
    const dt = fixedStep;
    clock += dt;
    stepCount += 1;
    const rawActions = resolveActionState(input, inputConfig);
    const inputLocked = cameraShotLockInput(cameraShotState);
    const actions = inputLocked
      ? { ...rawActions, move: { x: 0, y: 0 }, jump: false, rotateCamera: false }
      : rawActions;
    updateCameraTurn(actions, dt);
    // Remember the previous fixed pose for render interpolation. Only moving
    // entities need it, but copying every active entity keeps the render map
    // uniform and cheap (a handful of objects per scene).
    if (cameraAnimation?.playing) {
      const clip = cameraClips.get(cameraAnimation.clipId);
      if (clip) {
        const duration = cameraAnimationDuration(clip);
        cameraAnimation.time += dt * cameraAnimation.speed;
        if (cameraAnimation.time >= duration) {
          if (cameraAnimation.loop) {
            cameraAnimation.time %= duration;
          } else {
            cameraAnimation.time = duration;
            cameraAnimation.playing = false;
            emit('cameraAnimationEnd', { clipId: cameraAnimation.clipId });
          }
        }
        if (clip.events?.length) {
          runClipEvents(clip.events, clip, 0, cameraAnimation.time, {
            key: `camera:${clip.id}:${cameraAnimation.session || 0}`,
            loop: cameraAnimation.loop,
            duration,
          });
        }
      }
    }
    const shotPresented = cameraShotPresented(cameraShotState);
    const lockedRig = activeLockedRig();
    const cameraYaw = !shotPresented && lockedRig && !cameraAnimation ? lockedRig.targetYaw : null;
    const move = movementFromActions(actions, {
      frame: inputConfig.movementFrame,
      cameraYaw,
      cameraMatrix: shotPresented
        ? shotPresented.matrix
        : (cameraYaw == null ? currentCameraMatrixForMovement() : null),
      entityYawDegrees: playerEntity()?.rotation?.y || 0,
    });
    const jump = Boolean(actions.jump);
    const jumpPressed = jump && !jumpHeld;
    jumpHeld = jump;
    for (const entity of activeEntities()) {
      entity.prev = { x: entity.x, y: entity.y, z: entity.z };
      entity.inputMove = {
        x: move.x,
        z: move.z,
        jump: jumpPressed,
      };
    }
    const stepEvents = physics.step(activeEntities(), input, dt);
    for (const event of stepEvents) {
      if (event.type === 'triggerenter' || event.type === 'triggerexit') {
        emit(event.type, {
          triggerId: event.triggerId,
          entityId: event.entityId,
          name: event.trigger?.name || event.triggerId,
          actions: event.trigger?.actions || [],
        });
      } else if (event.type === 'collisionstart' || event.type === 'collisionend') {
        emit(event.type, {
          colliderId: event.colliderId,
          entityId: event.entityId,
          tag: event.tag,
        });
      }
    }
    for (const event of stepEvents) {
      if (event.type === 'triggerenter') applyTriggerActions(event.trigger);
    }
    for (const entity of activeEntities()) {
      const machine = machineInstances.get(entity.id);
      if (!machine) continue;
      const speed = Math.hypot(entity.velocity.x || 0, entity.velocity.z || 0);
      machine.update(dt, {
        speed,
        grounded: entity.grounded === true,
        moving: speed > 1,
        jumping: (entity.velocity.y || 0) > 1,
        inputJump: jumpPressed,
        jump: jumpPressed,
      });
      const mapping = machine.sample();
      const clip = mapping.clip;
      if (clip?.events?.length) {
        const previous = machineTimelineState.get(entity.id);
        const same = previous && previous.state === mapping.state && previous.clipId === clip.id;
        const epoch = same ? previous.epoch : (previous?.epoch || 0) + 1;
        machineTimelineState.set(entity.id, {
          state: mapping.state,
          clipId: clip.id,
          epoch,
          time: mapping.time,
        });
        runClipEvents(clip.events, clip, same ? previous.time : 0, mapping.time, {
          key: `machine:${entity.id}:${mapping.state}:${clip.id}:${epoch}`,
          loop: mapping.loop !== false,
          duration: Math.max(1e-4, Number(clip.duration) || 1),
        });
      }
    }
    previousActions = rawActions;
    lastActions = actions;
    updateAttachments(dt);
    if (cameraShotState.active) {
      const shotUpdate = updateCameraShot(cameraShotState, dt, {
        defaultPose: cameraShotDefaultPose(),
        cameraFor: cameraForShot,
        clipFor: clipForShot,
      });
      emitShotEvents(shotUpdate.events);
    }
    for (const hook of fixedStepHooks.slice()) hook(dt, clock, stepCount, activeLevel);
    return dt;
  };

  const step = (dtSeconds) => {
    const dt = Number(dtSeconds);
    if (!Number.isFinite(dt) || dt <= 0) return 0;
    accumulator += dt;
    let steps = 0;
    // Bound a long tab stall so a single frame cannot run thousands of fixed
    // steps; gameplay determinism for normal frames is unaffected.
    const maxSteps = 240;
    while (accumulator + 1e-12 >= fixedStep && steps < maxSteps) {
      stepFixed();
      accumulator -= fixedStep;
      steps += 1;
    }
    if (steps === maxSteps) accumulator = Math.min(accumulator, fixedStep);
    return steps;
  };

  const renderState = (alpha = 1) => {
    const blend = Math.max(0, Math.min(1, Number.isFinite(Number(alpha)) ? Number(alpha) : 1));
    const resolvedCamera = resolveActiveCamera(blend);
    let camera = resolvedCamera.camera;
    const cameraAnimationState = resolvedCamera.cameraAnimationState;
    const cameraAttachment = resolvedCamera.cameraAttachment;
    const cameraShot = cameraShotSnapshot(cameraShotState);
    const shotPose = cameraShotPresented(cameraShotState);
    if (shotPose) {
      camera = {
        ...camera,
        ...shotPose,
        matrix: shotPose.matrix.slice(),
        resolution: Array.isArray(shotPose.resolution) ? shotPose.resolution.slice() : camera.resolution,
      };
    }
    return {
      time: clock,
      fixedStep,
      stepCount,
      level: activeLevel,
      cameraId: activeCameraId,
      camera,
      cameraAttachment,
      cameraAttached: Boolean(cameraAttachment),
      cameraAnimation: cameraAnimationState,
      cameraShot,
      actions: {
        ...lastActions,
        move: lastActions.move ? { ...lastActions.move } : { x: 0, y: 0 },
      },
      movementFrame: inputConfig.movementFrame,
      cameraTurn: cameraTurnSnapshot(),
      entities: activeEntities().map((entity) => {
        const previous = entity.prev || entity;
        const x = previous.x + (entity.x - previous.x) * blend;
        const y = previous.y + (entity.y - previous.y) * blend;
        const z = previous.z + (entity.z - previous.z) * blend;
        let tracks = null;
        let parts = null;
        let opacity = entity.opacity;
        let visible = entity.visible;
        let animation = null;
        const machine = machineInstances.get(entity.id);
        if (machine) {
          const mapping = machine.sample();
          const speed = Number(mapping.speed) || 1;
          let sample = mapping.clip ? sampleClip(mapping.clip, mapping.time * speed) : null;
          if (mapping.previousClip && mapping.blend > 0 && mapping.blendRemaining > 0) {
            const previousSample = sampleClip(mapping.previousClip, mapping.previousTime * speed);
            const weight = stateMachineBlendWeight(mapping);
            sample = blendSamples(previousSample, sample, weight);
          }
          if (sample) {
            tracks = sample.objects.get(entity.id) || null;
            parts = objectPartPlaces(sample, entity.id);
            const partStates = objectPartStates(sample, entity.id);
            opacity = animatedOpacity(tracks, entity.opacity);
            visible = animatedVisible(tracks, entity.visible);
            animation = {
              clipId: mapping.clip?.id || null,
              state: mapping.state,
              time: mapping.time,
              parts,
              partStates,
              tracks,
            };
          }
        }
        const baseMatrix = matrixFromEntity({ ...entity, x, y, z });
        const entityBase = matrixFromEntity(entity);
        const attached = attachmentResult.active.find((entry) => (
          entry.childKey === attachmentKey('object', entity.id)
        ));
        const attachedBase = attached ? attached.matrix : entityBase;
        const matrix = attached
          ? attachedBase
          : (tracks ? applyObjectTracks(baseMatrix, tracks) : baseMatrix);
        const renderX = attached ? matrix[12] : x;
        const renderY = attached ? matrix[13] : y;
        const renderZ = attached ? matrix[14] : z;
        return {
          id: entity.id,
          name: entity.name,
          sourceId: entity.sourceId,
          kind: entity.kind,
          x: renderX,
          y: renderY,
          z: renderZ,
          width: entity.width,
          height: entity.height,
          depth: entity.depth,
          rotation: { ...entity.rotation },
          scale: { ...entity.scale },
          matrix,
          attachment: attached ? {
            id: attached.id,
            parent: attached.parent,
            positionLag: attached.positionLag,
            rotationLag: attached.rotationLag,
            rotationMode: attached.rotationMode || 'parent',
            lockedYaw: attached.lockedYaw ?? null,
          } : null,
          visible,
          opacity,
          renderPriority: entity.renderPriority,
          animation,
        };
      }),
    };
  };

  // Initialize follow state at the authored/parent pose so Play starts in the
  // attached camera/object pose rather than flying in from a stale state.
  rebuildLockedRigs();
  updateAttachments(0);

  const render = (alpha = 1) => {
    const state = renderState(alpha);
    if (typeof options.render === 'function') options.render(state);
    return state;
  };

  const setInput = (next = {}) => {
    if (next.keys && input.keys && typeof input.keys.add === 'function') {
      input.keys.clear();
      for (const code of next.keys) input.keys.add(code);
    }
    if (typeof next.set === 'function') next.set(input);
  };

  return {
    scene,
    fixedStep,
    gravity,
    on,
    off,
    emit,
    addFixedStepHook,
    rng,
    entities,
    events,
    input,
    physics,
    get clock() { return clock; },
    get accumulator() { return accumulator; },
    get stepCount() { return stepCount; },
    get level() { return activeLevel; },
    get player() { return playerEntity(); },
    entityList,
    activeEntities,
    playerEntity,
    setInput,
    step,
    stepFixed,
    render,
    renderState,
    setLevel,
    cameras() {
      return [...cameraRecords.values()].map((camera) => ({
        id: camera.id,
        name: camera.name || camera.id,
        active: camera.id === activeCameraId,
      }));
    },
    cameraAnimations() {
      return [...cameraClips.values()].map((clip) => ({
        id: clip.id,
        name: clip.name || clip.id,
        cameraId: clip.cameraId || null,
        duration: cameraAnimationDuration(clip),
        loop: clip.loop !== false,
      }));
    },
    setCamera,
    playCameraAnimation,
    stopCameraAnimation,
    cameraState() {
      const rendered = renderState(1);
      return {
        cameraId: rendered.cameraId,
        animation: rendered.cameraAnimation,
        attachment: rendered.cameraAttachment,
        attached: rendered.cameraAttached,
        locked: rendered.cameraAttachment?.rotationMode === 'locked',
        cameraTurn: rendered.cameraTurn,
        shot: rendered.cameraShot || { active: false },
        camera: rendered.camera,
      };
    },
    cameraShots() {
      return cameraShots.map((shot) => JSON.parse(JSON.stringify(shot)));
    },
    playCameraShot,
    stopCameraShot,
    cameraShotState() {
      return cameraShotSnapshot(cameraShotState);
    },
    inputConfig() {
      return JSON.parse(JSON.stringify(inputConfig));
    },
    actions() {
      return {
        ...lastActions,
        move: lastActions.move ? { ...lastActions.move } : { x: 0, y: 0 },
      };
    },
    cameraTurnState() {
      return cameraTurnSnapshot();
    },
    get cameraId() { return activeCameraId; },
    attachments() {
      return attachments.map((entry) => JSON.parse(JSON.stringify(entry)));
    },
    setAttachments(list = []) {
      attachments = (Array.isArray(list) ? list : [])
        .map((entry, index) => normalizeAttachment(entry, index))
        .filter(Boolean);
      attachmentState = createAttachmentState();
      lockedRigs.clear();
      rebuildLockedRigs();
      return updateAttachments(0).active.map((entry) => ({
        id: entry.id,
        child: entry.child,
        parent: entry.parent,
        matrix: entry.matrix.slice(),
      }));
    },
    attachmentState() {
      const rendered = renderState(1);
      return {
        camera: rendered.cameraAttachment,
        cameraAttached: rendered.cameraAttached,
        active: attachmentResult.active.map((entry) => ({
          id: entry.id,
          child: entry.child,
          parent: entry.parent,
          positionLag: entry.positionLag,
          rotationLag: entry.rotationLag,
          rotationMode: entry.rotationMode || 'parent',
          lockedYaw: entry.lockedYaw ?? null,
          matrix: entry.matrix.slice(),
        })),
      };
    },
    machineInstances,
    setAnimationParameter(objectId, name, value) {
      machineInstances.get(objectId)?.setParameter(name, value);
    },
    triggerAnimation(objectId, name) {
      machineInstances.get(objectId)?.trigger(name);
    },
    animationStates() {
      return [...machineInstances].map(([objectId, machine]) => ({
        objectId,
        ...machine.snapshot(),
      }));
    },
    snapshot() {
      return {
        clock,
        stepCount,
        level: activeLevel,
        cameraId: activeCameraId,
        cameraAnimation: cameraAnimation ? { ...cameraAnimation } : null,
        inputActions: {
          ...lastActions,
          move: lastActions.move ? { ...lastActions.move } : { x: 0, y: 0 },
        },
        cameraShot: cameraShotSnapshot(cameraShotState),
        timelineEvents: firedTimelineEvents.slice(-64).map((entry) => ({ ...entry })),
        movementFrame: inputConfig.movementFrame,
        cameraTurn: cameraTurnSnapshot(),
        attachments: [...attachmentState]
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([key, pose]) => ({
            key,
            attachmentId: pose.attachmentId || null,
            position: pose.position.slice(),
            quaternion: pose.quaternion.slice(),
          })),
        attachmentMatrices: Object.fromEntries(
          [...attachmentResult.matrices]
            .filter(([key]) => key.startsWith('camera:') || attachmentResult.active.some((entry) => entry.childKey === key))
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([key, matrix]) => [key, matrix.slice()]),
        ),
        rng: rng.getState(),
        physics: physics.snapshot(),
        machines: [...machineInstances].map(([objectId, machine]) => ({
          objectId,
          ...machine.snapshot(),
        })),
        entities: entityList().map((entity) => ({
          id: entity.id,
          x: entity.x,
          y: entity.y,
          z: entity.z,
          rotation: { ...entity.rotation },
          scale: { ...entity.scale },
          velocity: { ...entity.velocity },
          grounded: entity.grounded,
          visible: entity.visible,
          opacity: entity.opacity,
          renderPriority: entity.renderPriority,
        })),
      };
    },
  };
}
