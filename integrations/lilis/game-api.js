// Public game API for exported Lili projects.
//
// User code talks to named Setpiece objects through these methods rather than
// importing editor internals or the scene tree. Entities remain ordinary Lili
// entities; the API is a thin handle layer over `x/y/z`, visibility, animation
// parameters, material overrides and level loading.
import { createEntity } from 'lilis-engine';
import { entityPosition, entitySize, entityRotation, entityScale } from './coordinates.js';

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

function parsePosition(spawn) {
  if (Array.isArray(spawn)) {
    return [Number(spawn[0]) || 0, Number(spawn[1]) || 0, Number(spawn[2]) || 0];
  }
  if (typeof spawn === 'string') {
    const values = spawn.split(',').map((value) => Number(value));
    if (values.length >= 3) return values.slice(0, 3);
  }
  return null;
}

export function createSetpieceGameApi(options = {}) {
  const { scene, entities, renderer = null, physics = null, levelLoader = null } = options;
  let gameCore = options.gameCore || null;
  let player = options.player || null;
  let activeLevel = options.level || scene?.play?.startLevel || 'main';
  const listeners = new Map();
  const pending = new Set();
  const logs = [];

  const list = () => flattenEntities(entities);

  const findEntity = (target) => {
    if (target == null) return null;
    if (typeof target === 'object') return target;
    const text = String(target);
    return list().find((entity) => entity === target
      || entity.id === text
      || entity.name === text
      || entity.setpieceId === text
      || entity.sourceId === text) || null;
  };

  const playerEntity = () => {
    if (player) return findEntity(player) || player;
    const id = scene?.play?.playerObjectId;
    return (id && findEntity(id)) || list().find((entity) => entity.isPlayer === true) || null;
  };

  const emit = (type, payload = {}) => {
    for (const listener of listeners.get(type) || []) {
      try {
        listener(payload);
      } catch (error) {
        console.warn(`setpiece api listener ${type} failed`, error);
      }
    }
    const coreType = type.startsWith('setpiece-') ? type : `setpiece-${type}`;
    gameCore?.events?.emit?.(coreType, payload);
  };

  const track = (promise) => {
    if (!promise || typeof promise.then !== 'function') return promise;
    pending.add(promise);
    promise.finally(() => pending.delete(promise));
    return promise;
  };

  const setPosition = (target, position) => {
    const entity = findEntity(target);
    const next = parsePosition(position);
    if (!entity || !next) return false;
    entity.x = next[0];
    entity.y = next[1];
    entity.z = next[2];
    if (entity.velocity && typeof entity.velocity === 'object') {
      entity.velocity.x = 0;
      entity.velocity.y = 0;
      entity.velocity.z = 0;
    } else {
      entity.velocity = { x: 0, y: 0, z: 0 };
    }
    if (entity.grounded != null) entity.grounded = false;
    return true;
  };

  const loadLevel = async (name, spawn = null) => {
    if (!name) return false;
    if (levelLoader?.loadLevel) {
      await track(levelLoader.loadLevel(name));
    }
    activeLevel = name;
    physics?.setLevel?.(name);
    if (spawn) setPosition(playerEntity(), spawn);
    emit('level', { level: name, spawn: spawn || null });
    return true;
  };

  const runTriggerActions = async (event) => {
    const trigger = event?.trigger || event;
    const actions = Array.isArray(trigger?.actions) ? trigger.actions : [];
    for (const action of actions) {
      if (!action || typeof action !== 'object') continue;
      if (action.type === 'loadLevel' && typeof action.level === 'string') {
        await loadLevel(action.level, action.spawn || action.position || [0, 40, 0]);
        continue;
      }
      if (action.type === 'spawn' || action.type === 'setPosition') {
        setPosition(playerEntity(), action.position || action.spawn || [0, 0, 0]);
        emit('spawn', { action, triggerId: event?.triggerId || null });
        continue;
      }
      if (action.type === 'setCamera') {
        const cameraId = String(action.cameraId || action.id || '');
        renderer?.setCamera?.(cameraId);
        emit('camera', { cameraId, triggerId: event?.triggerId || null });
        continue;
      }
      if (action.type === 'playCameraAnimation') {
        const clipId = String(action.animationId || action.clipId || action.id || '');
        renderer?.playCameraAnimation?.(clipId, { loop: action.loop, speed: action.speed });
        emit('cameraAnimation', { clipId, triggerId: event?.triggerId || null });
        continue;
      }
      if (action.type === 'stopCameraAnimation') {
        renderer?.stopCameraAnimation?.();
        emit('cameraAnimationStop', { triggerId: event?.triggerId || null });
        continue;
      }
      if (action.type === 'playCameraShot') {
        const shotId = String(action.shotId || action.id || '');
        renderer?.playCameraShot?.(shotId);
        emit('cameraShot', { shotId, triggerId: event?.triggerId || null });
        continue;
      }
      if (action.type === 'stopCameraShot') {
        renderer?.stopCameraShot?.();
        emit('cameraShotStop', { triggerId: event?.triggerId || null });
        continue;
      }
      if (action.type === 'triggerAnimation') {
        const objectId = action.objectId || playerEntity()?.id;
        const name = action.name || action.trigger || action.animation;
        if (objectId && name) renderer?.triggerAnimation?.(objectId, name);
        emit('animationTrigger', { objectId, name, action });
        continue;
      }
      if (action.type === 'setAnimationParameter' || action.type === 'setStateParameter') {
        const objectId = action.objectId || playerEntity()?.id;
        const name = action.parameter || action.name;
        if (objectId && name) renderer?.setAnimationParameter?.(objectId, name, action.value);
        emit('animationParameter', { objectId, name, value: action.value, action });
        continue;
      }
      if (action.type === 'emit') {
        const name = String(action.event || 'trigger');
        emit('trigger-event', {
          event: name,
          triggerId: event?.triggerId || null,
          entityId: event?.entityId || null,
          action,
        });
        continue;
      }
      emit('action', { action, triggerId: event?.triggerId || null });
    }
  };

  const handlePhysicsEvent = (event) => {
    if (!event || typeof event !== 'object') return;
    if (event.type === 'triggerenter' || event.type === 'triggerexit') {
      const detail = {
        type: event.type,
        triggerId: event.triggerId,
        entityId: event.entityId,
        name: event.trigger?.name || event.triggerId,
        actions: event.trigger?.actions || [],
      };
      emit(event.type, detail);
      if (event.type === 'triggerenter' && detail.actions.length) {
        track(runTriggerActions({ ...detail, trigger: event.trigger }));
      }
      return;
    }
    if (event.type === 'collisionstart' || event.type === 'collisionend') {
      emit(event.type, {
        type: event.type,
        colliderId: event.colliderId,
        entityId: event.entityId,
        tag: event.tag,
      });
    }
  };

  const api = {
    scene,
    get level() { return activeLevel; },
    get entities() { return list(); },
    getEntity: findEntity,
    entityForObject: (objectId) => findEntity(objectId),
    player: playerEntity,
    position: (target) => {
      const entity = findEntity(target);
      return entity ? entityPosition(entity) : null;
    },
    rotation: (target) => {
      const entity = findEntity(target);
      return entity ? entityRotation(entity) : null;
    },
    scale: (target) => {
      const entity = findEntity(target);
      return entity ? entityScale(entity) : null;
    },
    size: (target) => {
      const entity = findEntity(target);
      return entity ? entitySize(entity) : null;
    },
    setPosition,
    move: (target, position) => setPosition(target, position),
    setTransform(target, transform = {}) {
      const entity = findEntity(target);
      if (!entity) return false;
      if (transform.position) setPosition(entity, transform.position);
      if (transform.rotation) {
        const values = Array.isArray(transform.rotation)
          ? transform.rotation
          : [transform.rotation.x, transform.rotation.y, transform.rotation.z];
        entity.rotation = { x: Number(values[0]) || 0, y: Number(values[1]) || 0, z: Number(values[2]) || 0 };
      }
      if (transform.scale) {
        const values = Array.isArray(transform.scale)
          ? transform.scale
          : [transform.scale.x, transform.scale.y, transform.scale.z];
        entity.scale = { x: Number(values[0]) ?? 1, y: Number(values[1]) ?? 1, z: Number(values[2]) ?? 1 };
      }
      for (const key of ['visible', 'opacity', 'renderPriority']) {
        if (transform[key] != null) entity[key] = transform[key];
      }
      return true;
    },
    setVisible(target, flag) {
      const entity = findEntity(target);
      if (!entity) return false;
      entity.visible = Boolean(flag);
      return true;
    },
    setOpacity(target, value) {
      const entity = findEntity(target);
      if (!entity) return false;
      entity.opacity = Math.max(0, Math.min(1, Number(value) || 0));
      return true;
    },
    spawn(spec = {}) {
      if (!spec || typeof spec !== 'object') return null;
      const entity = createEntity({
        visible: true,
        opacity: 1,
        renderPriority: 0,
        rotation: { x: 0, y: 0, z: 0 },
        scale: { x: 1, y: 1, z: 1 },
        ...spec,
        x: Number(spec.x ?? spec.position?.[0]) || 0,
        y: Number(spec.y ?? spec.position?.[1]) || 0,
        z: Number(spec.z ?? spec.position?.[2]) || 0,
      });
      if (entities?.addChild) entities.addChild(entity);
      return entity;
    },
    despawn(target) {
      const entity = findEntity(target);
      if (!entity) return false;
      if (player === entity) return false;
      if (entities?.removeChild) entities.removeChild(entity);
      return true;
    },
    loadLevel,
    runTriggerActions,
    handlePhysicsEvent,
    on(type, listener) {
      if (typeof listener !== 'function') return () => {};
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(listener);
      return () => listeners.get(type)?.delete(listener);
    },
    off(type, listener) {
      listeners.get(type)?.delete(listener);
    },
    emit,
    setAnimationParameter(objectId, name, value) {
      renderer?.setAnimationParameter?.(objectId, name, value);
    },
    triggerAnimation(objectId, name) {
      renderer?.triggerAnimation?.(objectId, name);
    },
    animationState(objectId) {
      return renderer?.animationState?.(objectId) || null;
    },
    setCamera(cameraId) {
      return renderer?.setCamera?.(cameraId) === true;
    },
    playCameraAnimation(clipId, options = {}) {
      return renderer?.playCameraAnimation?.(clipId, options) === true;
    },
    stopCameraAnimation() {
      return renderer?.stopCameraAnimation?.() === true;
    },
    cameraState() {
      return renderer?.cameraState?.() || null;
    },
    cameras() {
      return renderer?.cameras?.() || [];
    },
    cameraAnimations() {
      return renderer?.cameraAnimations?.() || [];
    },
    cameraShots() {
      return renderer?.cameraShots?.() || [];
    },
    playCameraShot(shotId) {
      return renderer?.playCameraShot?.(String(shotId || '')) === true;
    },
    stopCameraShot() {
      return renderer?.stopCameraShot?.() === true;
    },
    cameraShotState() {
      return renderer?.cameraShotState?.() || { active: false };
    },
    runTimelineAction(payload = {}) {
      if (!payload?.action || typeof payload.action !== 'object') return false;
      emit('timelineEvent', { ...payload });
      track(runTriggerActions({
        triggerId: payload.eventId || null,
        trigger: { id: payload.eventId || null, actions: [payload.action] },
      }));
      return true;
    },
    setMaterialOverride(objectId, material) {
      renderer?.setMaterialOverride?.(objectId, material);
    },
    whenIdle() {
      return Promise.all([...pending]).then(() => undefined);
    },
    log(...args) {
      const line = args.map((value) => {
        if (typeof value === 'string') return value;
        try { return JSON.stringify(value); } catch { return String(value); }
      }).join(' ');
      logs.push(line);
      if (logs.length > 200) logs.shift();
      console.log(`[script] ${line}`);
      return line;
    },
    logs() { return logs.slice(); },
    attachCore(core) {
      gameCore = core;
      return api;
    },
    state() {
      const actor = playerEntity();
      return {
        level: activeLevel,
        camera: renderer?.cameraState?.() || null,
        player: actor ? {
          id: actor.id,
          position: entityPosition(actor),
          velocity: actor.velocity ? { ...actor.velocity } : { x: 0, y: 0, z: 0 },
          grounded: actor.grounded === true,
        } : null,
        entities: list().map((entity) => ({
          id: entity.id,
          name: entity.name,
          position: entityPosition(entity),
          visible: entity.visible !== false,
        })),
      };
    },
  };
  return api;
}

/** Plugin that maps physics events to triggers and public API events. */
export function createSetpieceTriggerPlugin(api) {
  let gameCore = null;
  let listener = null;
  return {
    types: ['setpiece-triggers'],
    mount(core) {
      gameCore = core;
      api.attachCore?.(core);
      listener = (event) => api.handlePhysicsEvent(event);
      core?.events?.on?.('setpiece-physics', listener);
    },
    unmount() {
      if (gameCore?.events?.off && listener) gameCore.events.off('setpiece-physics', listener);
      listener = null;
      gameCore = null;
    },
    tick() {},
  };
}
