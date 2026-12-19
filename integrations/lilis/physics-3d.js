// Lili 3D physics plugin.
//
// Wraps engine/src/collision.js on Lili's plugin contract. Behaviour is read
// and written through entity properties (`x/y/z`, rotation, velocity,
// collider, trigger, controller), never through imports from a renderer.
// Fixed-step accumulation, seeded randomness and queued events live in the
// shared collision core; this adapter only handles entity marshalling,
// lifecycle and Lili's millisecond `delta`.
import { createPhysicsWorld } from '../../engine/src/collision.js';
import {
  entityPosition,
  entityRotation,
  entitySize,
  writePosition,
} from './coordinates.js';
import {
  resolveActionState,
  movementFromActions,
  normalizeInputSection,
} from '../../engine/src/input.js';

function isSignalLike(value) {
  return value != null && typeof value === 'object'
    && typeof value.get === 'function' && typeof value.addListener === 'function';
}

function flattenEntities(entities) {
  if (!entities) return [];
  const direct = entities.deepFlat?.get?.();
  if (Array.isArray(direct)) return direct;
  const value = entities.get?.();
  if (!Array.isArray(value)) return [];
  const out = [];
  const walk = (item) => {
    if (item == null) return;
    if (isSignalLike(item) && item !== entities) {
      const nested = item.get();
      if (Array.isArray(nested)) nested.forEach(walk);
      return;
    }
    out.push(item);
  };
  value.forEach(walk);
  return out;
}

function colliderFromEntity(entity, trigger = false) {
  const spec = trigger ? entity.trigger : entity.collider;
  if (!spec || typeof spec !== 'object') return null;
  const [width, height, depth] = entitySize(entity);
  const position = entityPosition(entity);
  const shape = ['box', 'capsule', 'plane', 'voxel-grid'].includes(spec.shape)
    ? spec.shape
    : 'box';
  return {
    id: String(spec.id || `${trigger ? 'trigger' : 'body'}:${entity.id || entity.name || 'entity'}`),
    name: String(spec.name || entity.name || entity.id || 'entity'),
    shape,
    position: [
      position[0] + (Number(spec.position?.[0]) || 0),
      position[1] + (Number(spec.position?.[1]) || 0),
      position[2] + (Number(spec.position?.[2]) || 0),
    ],
    rotation: entityRotation(entity),
    size: Array.isArray(spec.size)
      ? spec.size.slice(0, 3).map(Number)
      : [width, height, shape === 'plane' ? 0 : depth],
    radius: Math.max(1, Number(spec.radius) || Math.max(width, depth) * 0.42),
    height: Math.max(1, Number(spec.height) || height),
    normal: Array.isArray(spec.normal) ? spec.normal.slice(0, 3).map(Number) : [0, 1, 0],
    static: spec.static !== false,
    kinematic: spec.kinematic === true,
    gravity: spec.gravity === true,
    layer: Number(spec.layer) || 1,
    mask: Number.isFinite(Number(spec.mask)) ? Number(spec.mask) : 0xffffffff,
    tag: String(spec.tag || ''),
    voxelObjectId: typeof spec.voxelObjectId === 'string' ? spec.voxelObjectId : null,
    once: spec.once === true,
    actions: (Array.isArray(spec.actions) ? spec.actions : [])
      .filter((action) => action && typeof action === 'object')
      .map((action) => ({ ...action })),
    entityId: entity.id || entity.name || null,
  };
}

function toPhysicsEntity(entity) {
  const [x, y, z] = entityPosition(entity);
  const [width, height, depth] = entitySize(entity);
  const controller = entity.controller === 'character' || entity.isPlayer === true
    || entity.setpiece?.player === true ? 'character' : 'static';
  const velocity = entity.velocity && typeof entity.velocity === 'object'
    ? entity.velocity
    : { x: Number(entity.velocityX) || 0, y: Number(entity.velocityY) || 0, z: Number(entity.velocityZ) || 0 };
  return {
    id: String(entity.id || entity.name || 'entity'),
    controller,
    x, y, z, width, height, depth,
    rotation: entityRotation(entity),
    velocity: { x: Number(velocity.x) || 0, y: Number(velocity.y) || 0, z: Number(velocity.z) || 0 },
    grounded: Boolean(entity.grounded),
    speed: Number(entity.speed) || 120,
    jumpSpeed: Number(entity.jumpSpeed) || 560,
    stepHeight: Number(entity.stepHeight) || 8,
    inputMove: { x: 0, z: 0, jump: false },
    visible: entity.visible !== false,
    source: entity,
  };
}

export function createSetpiecePhysicsPlugin(entities, options = {}) {
  let gameCore = null;
  let world = null;
  let mounted = false;
  let accumulator = 0;
  let stepCount = 0;
  let jumpHeld = new Map();
  let previousActions = {};
  let isDoingPhysicsUpdate = false;
  const inputConfig = normalizeInputSection(options.inputConfig || options.scene?.input);
  const cameraRig = options.cameraRig || null;
  const eventQueue = [];
  const fixedStep = Math.max(1 / 240, Number(options.fixedStep) || 1 / 60);
  const gravity = Array.isArray(options.gravity) ? options.gravity.slice(0, 3) : [0, -1800, 0];
  const explicitColliders = Array.isArray(options.colliders) ? options.colliders : [];
  const explicitTriggers = Array.isArray(options.triggers) ? options.triggers : [];
  let entityListener = null;

  const listEntities = () => flattenEntities(entities);

  const rebuildWorld = () => {
    const colliders = explicitColliders.slice();
    const triggers = explicitTriggers.slice();
    const voxels = new Map();
    if (options.voxels instanceof Map) {
      for (const [id, volume] of options.voxels) voxels.set(String(id), volume);
    } else if (options.voxels && typeof options.voxels === 'object') {
      for (const [id, volume] of Object.entries(options.voxels)) voxels.set(String(id), volume);
    }
    for (const entity of listEntities()) {
      if (!entity.voxel) continue;
      const id = entity.setpieceId || entity.sourceId || entity.id;
      if (id) voxels.set(String(id), entity.voxel);
    }
    for (const entity of listEntities()) {
      // A character's `collider` describes its own body, not world geometry.
      // Treating it as a static collider made the actor collide with itself and
      // jump to twice its height on the first tick.
      const dynamic = entity.controller === 'character' || entity.isPlayer === true
        || entity.setpiece?.player === true;
      if (!dynamic) {
        const collider = colliderFromEntity(entity, false);
        if (collider) colliders.push(collider);
      }
      const trigger = colliderFromEntity(entity, true);
      if (trigger) triggers.push(trigger);
    }
    world = createPhysicsWorld({
      colliders,
      triggers,
      voxels,
      gravity,
      groundY: options.groundY === null ? null : Number(options.groundY ?? 0),
      level: options.level || null,
    });
    jumpHeld = new Map();
  };

  const flushEvents = () => {
    if (!eventQueue.length) return;
    const queued = eventQueue.splice(0, eventQueue.length);
    for (const { event, entity } of queued) {
      if (entity) {
        if (event.type === 'collisionstart') {
          entity.collisions = Array.isArray(entity.collisions)
            ? [...entity.collisions, event]
            : [event];
          if (typeof entity.onCollision === 'function') entity.onCollision(event);
        } else if (event.type === 'collisionend') {
          entity.collisions = (entity.collisions || []).filter((entry) => entry.colliderId !== event.colliderId);
          if (typeof entity.onCollisionEnd === 'function') entity.onCollisionEnd(event);
        } else if (event.type === 'triggerenter' && typeof entity.onTriggerEnter === 'function') {
          entity.onTriggerEnter(event);
        } else if (event.type === 'triggerexit' && typeof entity.onTriggerExit === 'function') {
          entity.onTriggerExit(event);
        }
      }
      gameCore?.events?.emit?.('setpiece-physics', event);
    }
  };

  const stepOnce = () => {
    if (!world || isDoingPhysicsUpdate) return;
    isDoingPhysicsUpdate = true;
    try {
      const source = listEntities();
      const physicsEntities = source.map(toPhysicsEntity);
      const byId = new Map(source.map((entity) => [String(entity.id || entity.name || 'entity'), entity]));
      const controlOf = (entity) => {
        if (!entity) return { keys: null, padActions: {} };
        const control = entity.input && typeof entity.input === 'object' ? entity.input : entity;
        return {
          keys: control.keys,
          padActions: control.padActions && typeof control.padActions === 'object'
            ? control.padActions
            : (control.actions && typeof control.actions === 'object'
              ? control.actions
              : (options.getPadActions?.() || {})),
        };
      };
      const playerSource = source.find((entity) => (
        entity.controller === 'character' || entity.isPlayer === true || entity.setpiece?.player === true
      )) || source[0] || null;
      const rawActions = resolveActionState(controlOf(playerSource), inputConfig);
      const actions = options.isInputLocked?.()
        ? { ...rawActions, move: { x: 0, y: 0 }, jump: false, rotateCamera: false }
        : rawActions;
      const activeCameraId = options.getActiveCameraId?.() || 'camera';
      let cameraYaw = null;
      if (cameraRig) {
        for (const event of cameraRig.update(actions, previousActions, fixedStep, activeCameraId)) {
          gameCore?.events?.emit?.('setpiece-cameraTurn', event);
        }
        cameraYaw = cameraRig.movementYaw?.(activeCameraId) ?? null;
      }
      previousActions = actions;
      const cameraMatrix = options.getCameraMatrix?.() || null;
      for (const entity of physicsEntities) {
        const sourceEntity = byId.get(entity.id) || {};
        const entityActions = sourceEntity === playerSource
          ? actions
          : resolveActionState(controlOf(sourceEntity), inputConfig);
        const move = movementFromActions(entityActions, {
          frame: inputConfig.movementFrame,
          cameraYaw,
          cameraMatrix: cameraYaw == null ? cameraMatrix : null,
          entityYawDegrees: entityRotation(sourceEntity)[1],
        });
        const jump = Boolean(entityActions.jump);
        const jumpPressed = jump && !jumpHeld.get(entity.id);
        jumpHeld.set(entity.id, jump);
        entity.inputMove = { x: move.x, z: move.z, jump: jumpPressed };
      }
      const events = world.step(physicsEntities, {}, fixedStep);
      for (const entity of physicsEntities) {
        const sourceEntity = byId.get(entity.id);
        if (!sourceEntity) continue;
        writePosition(sourceEntity, [entity.x, entity.y, entity.z]);
        const nextRotation = Array.isArray(entity.rotation) ? entity.rotation : entityRotation(entity);
        const currentRotation = entityRotation(sourceEntity);
        if (Math.abs(currentRotation[1] - nextRotation[1]) > 1e-9) {
          if (Array.isArray(sourceEntity.rotation)) {
            sourceEntity.rotation[1] = nextRotation[1];
          } else {
            sourceEntity.rotation = {
              ...(sourceEntity.rotation && typeof sourceEntity.rotation === 'object' ? sourceEntity.rotation : {}),
              x: currentRotation[0],
              y: nextRotation[1],
              z: currentRotation[2],
            };
          }
        }
        if (sourceEntity.velocity && typeof sourceEntity.velocity === 'object') {
          if (sourceEntity.velocity.x !== entity.velocity.x) sourceEntity.velocity.x = entity.velocity.x;
          if (sourceEntity.velocity.y !== entity.velocity.y) sourceEntity.velocity.y = entity.velocity.y;
          if (sourceEntity.velocity.z !== entity.velocity.z) sourceEntity.velocity.z = entity.velocity.z;
        } else {
          if (sourceEntity.velocityX !== entity.velocity.x) sourceEntity.velocityX = entity.velocity.x;
          if (sourceEntity.velocityY !== entity.velocity.y) sourceEntity.velocityY = entity.velocity.y;
          if (sourceEntity.velocityZ !== entity.velocity.z) sourceEntity.velocityZ = entity.velocity.z;
        }
        if (sourceEntity.grounded !== entity.grounded) sourceEntity.grounded = entity.grounded;
      }
      for (const event of events) {
        eventQueue.push({ event, entity: byId.get(event.entityId) || null });
      }
      stepCount += 1;
    } finally {
      isDoingPhysicsUpdate = false;
    }
  };

  const tick = (timing = {}) => {
    if (!mounted) return;
    const deltaMs = Number(timing?.delta) || 0;
    accumulator += Math.max(0, Math.min(deltaMs / 1000, 0.1));
    let steps = 0;
    while (accumulator + 1e-12 >= fixedStep && steps < 60) {
      stepOnce();
      accumulator -= fixedStep;
      steps += 1;
    }
    flushEvents();
  };

  const mount = async (core = null) => {
    gameCore = core;
    rebuildWorld();
    mounted = true;
    if (entities && typeof entities.addListener === 'function') {
      entityListener = () => rebuildWorld();
      entities.addListener(entityListener);
    }
  };

  const unmount = async () => {
    mounted = false;
    if (entities && entityListener && typeof entities.removeListener === 'function') {
      entities.removeListener(entityListener);
    } else if (entities && entityListener && typeof entities.off === 'function') {
      entities.off('change', entityListener);
    }
    entityListener = null;
    eventQueue.length = 0;
    jumpHeld.clear();
    world = null;
    gameCore = null;
  };

  return {
    mount,
    unmount,
    tick,
    tickPriority: 100,
    types: ['physics', 'setpiece-physics'],
    setLevel(level) {
      world?.setLevel(level);
      accumulator = 0;
      jumpHeld.clear();
    },
    setWorldColliders(colliders = [], triggers = []) {
      explicitColliders.length = 0;
      explicitTriggers.length = 0;
      explicitColliders.push(...colliders);
      explicitTriggers.push(...triggers);
      rebuildWorld();
    },
    measure() {
      return {
        mounted,
        stepCount,
        bodies: world?.colliders.length || 0,
        triggers: world?.triggers.length || 0,
        queuedEvents: eventQueue.length,
        fixedStep,
        accumulator,
      };
    },
  };
}
