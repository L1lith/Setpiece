// Project-local script host shared by editor Play and the exported Lili game.
//
// A script module exports either `createScript(api)`, `createUserPlugin(api)`
// (the existing Lili export contract) or a default factory returning a plugin
// object with optional `mount`, `tick` and `unmount` hooks. The API here mirrors
// the public Lili game API closely enough that the same script file runs in
// both environments: entities use x/y/z, rotation and scale, events use the
// same names, and time advances only through the fixed-step clock.

export const SCRIPT_API_VERSION = 1;

function parsePosition(value) {
  if (Array.isArray(value)) {
    return [Number(value[0]) || 0, Number(value[1]) || 0, Number(value[2]) || 0];
  }
  if (typeof value === 'string') {
    const values = value.split(',').map((entry) => Number(entry));
    if (values.length >= 3 && values.every((entry) => Number.isFinite(entry))) {
      return values.slice(0, 3);
    }
  }
  if (value && typeof value === 'object') {
    if ('x' in value || 'y' in value || 'z' in value) {
      return [Number(value.x) || 0, Number(value.y) || 0, Number(value.z) || 0];
    }
  }
  return null;
}

function entitySize(entity) {
  return [entity.width ?? 100, entity.height ?? 100, entity.depth ?? 0];
}

function entityRotation(entity) {
  return { x: Number(entity.rotation?.x) || 0, y: Number(entity.rotation?.y) || 0, z: Number(entity.rotation?.z) || 0 };
}

function entityScale(entity) {
  return { x: Number(entity.scale?.x ?? 1), y: Number(entity.scale?.y ?? 1), z: Number(entity.scale?.z ?? 1) };
}

/** Public script-facing API over one `createGame()` runtime instance. */
export function createRuntimeGameApi(game, options = {}) {
  const listeners = new Map();
  const bridges = new Map();
  const logs = [];
  let spawnSeq = 0;

  const list = () => {
    if (game.entities instanceof Map) return [...game.entities.values()];
    if (Array.isArray(game.entities)) return game.entities.slice();
    return typeof game.entityList === 'function' ? game.entityList() : [];
  };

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

  const dispatch = (type, payload = {}) => {
    for (const listener of [...(listeners.get(type) || [])]) {
      try {
        listener(payload);
      } catch (error) {
        options.onListenerError?.(error, type);
      }
    }
  };

  const ensureBridge = (type) => {
    if (bridges.has(type) || typeof game.on !== 'function') return;
    const bridge = (event) => {
      if (!event || typeof event !== 'object') return;
      const payload = { ...event };
      delete payload.type;
      dispatch(type, payload);
    };
    game.on(type, bridge);
    bridges.set(type, bridge);
  };

  const off = (type, listener) => {
    listeners.get(type)?.delete(listener);
  };

  const on = (type, listener) => {
    if (typeof type !== 'string' || typeof listener !== 'function') return () => {};
    if (!listeners.has(type)) listeners.set(type, new Set());
    listeners.get(type).add(listener);
    ensureBridge(type);
    return () => off(type, listener);
  };

  const playerEntity = () => {
    if (typeof game.playerEntity === 'function') return game.playerEntity();
    return game.player || null;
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

  const api = {
    scene: game.scene,
    get level() { return game.level; },
    get time() { return game.clock; },
    get fixedStep() { return game.fixedStep; },
    get stepCount() { return game.stepCount; },
    get entities() { return list(); },
    getEntity: findEntity,
    entityForObject: findEntity,
    player: playerEntity,
    position(target) {
      const entity = findEntity(target);
      return entity ? [Number(entity.x) || 0, Number(entity.y) || 0, Number(entity.z) || 0] : null;
    },
    rotation(target) {
      const entity = findEntity(target);
      return entity ? entityRotation(entity) : null;
    },
    scale(target) {
      const entity = findEntity(target);
      return entity ? entityScale(entity) : null;
    },
    size(target) {
      const entity = findEntity(target);
      return entity ? entitySize(entity) : null;
    },
    setPosition,
    move(target, position) { return setPosition(target, position); },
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
      if (!spec || typeof spec !== 'object' || !(game.entities instanceof Map)) return null;
      spawnSeq += 1;
      const id = String(spec.id || `script-spawn-${spawnSeq}`);
      if (game.entities.has(id)) return null;
      const position = parsePosition(spec.position) || [Number(spec.x) || 0, Number(spec.y) || 0, Number(spec.z) || 0];
      const size = Array.isArray(spec.size) ? spec.size : [];
      const entity = {
        id,
        name: String(spec.name || id),
        kind: String(spec.kind || 'shape'),
        sourceId: String(spec.sourceId || id),
        x: position[0],
        y: position[1],
        z: position[2],
        width: Number(spec.width ?? size[0] ?? 20) || 20,
        height: Number(spec.height ?? size[1] ?? 20) || 20,
        depth: Number(spec.depth ?? size[2] ?? 0) || 0,
        rotation: { x: 0, y: 0, z: 0, ...(spec.rotation || {}) },
        scale: { x: 1, y: 1, z: 1, ...(spec.scale || {}) },
        velocity: { x: 0, y: 0, z: 0 },
        grounded: false,
        visible: spec.visible !== false,
        opacity: spec.opacity ?? 1,
        renderPriority: Number(spec.renderPriority) || 0,
        level: spec.level || game.level || 'main',
        controller: spec.controller || 'static',
      };
      game.entities.set(id, entity);
      return entity;
    },
    despawn(target) {
      const entity = findEntity(target);
      if (!entity || !(game.entities instanceof Map)) return false;
      if (entity === playerEntity()) return false;
      return game.entities.delete(entity.id);
    },
    on,
    off,
    emit(type, payload = {}) {
      dispatch(String(type), payload && typeof payload === 'object' ? payload : {});
      return true;
    },
    setAnimationParameter(objectId, name, value) {
      game.setAnimationParameter?.(String(objectId), String(name), value);
      return true;
    },
    setStateParameter(objectId, name, value) {
      return api.setAnimationParameter(objectId, name, value);
    },
    triggerAnimation(objectId, name) {
      game.triggerAnimation?.(String(objectId), String(name));
      return true;
    },
    animationState(objectId) {
      return (game.animationStates?.() || []).find((entry) => entry.objectId === objectId) || null;
    },
    animationStates() {
      return game.animationStates?.() || [];
    },
    loadLevel(name, spawn = null) {
      if (typeof game.setLevel !== 'function' || !name) return false;
      game.setLevel(String(name), spawn);
      return true;
    },
    cameras() { return game.cameras?.() || []; },
    setCamera(cameraId) { return game.setCamera?.(String(cameraId)) === true; },
    playCameraAnimation(clipId, animationOptions = {}) {
      return game.playCameraAnimation?.(String(clipId), animationOptions) === true;
    },
    stopCameraAnimation() { return game.stopCameraAnimation?.() === true; },
    cameraState() { return game.cameraState?.() || null; },
    cameraAnimations() { return game.cameraAnimations?.() || []; },
    cameraShots() { return game.cameraShots?.() || []; },
    playCameraShot(shotId) { return game.playCameraShot?.(String(shotId)) === true; },
    stopCameraShot() { return game.stopCameraShot?.() === true; },
    cameraShotState() { return game.cameraShotState?.() || { active: false }; },
    whenIdle() { return Promise.resolve(); },
    log(...args) {
      const line = args.map((value) => {
        if (typeof value === 'string') return value;
        try { return JSON.stringify(value); } catch { return String(value); }
      }).join(' ');
      logs.push(line);
      if (logs.length > 200) logs.shift();
      options.onLog?.(line);
      return line;
    },
    logs() { return logs.slice(); },
    state() {
      const actor = playerEntity();
      return {
        level: game.level,
        time: game.clock,
        stepCount: game.stepCount,
        camera: game.cameraState?.() || null,
        player: actor ? {
          id: actor.id,
          position: [Number(actor.x) || 0, Number(actor.y) || 0, Number(actor.z) || 0],
          velocity: actor.velocity ? { ...actor.velocity } : { x: 0, y: 0, z: 0 },
          grounded: actor.grounded === true,
        } : null,
        entities: list().map((entity) => ({
          id: entity.id,
          name: entity.name,
          position: [Number(entity.x) || 0, Number(entity.y) || 0, Number(entity.z) || 0],
          visible: entity.visible !== false,
        })),
      };
    },
    dispose() {
      for (const type of listeners.keys()) {
        const bridge = bridges.get(type);
        if (bridge && typeof game.off === 'function') game.off(type, bridge);
      }
      listeners.clear();
      bridges.clear();
    },
  };
  return api;
}

export function resolveScriptFactory(module) {
  if (!module) return null;
  if (typeof module === 'function') return module;
  for (const name of ['createScript', 'createUserPlugin', 'default']) {
    const value = module[name];
    if (typeof value === 'function') return value;
    if (value && typeof value === 'object') return () => value;
  }
  if (typeof module.mount === 'function' || typeof module.tick === 'function') {
    return () => module;
  }
  return null;
}

/**
 * Instantiate and drive one script module. Errors never escape into the fixed
 * step; they are reported through onError so the editor can show them while
 * the simulation stays deterministic.
 */
export function createScriptHost({ game, api, module, entry = null, onError = null, onLog = null }) {
  const plugins = [];
  const errors = [];
  let mounted = false;
  let factory = null;

  const report = (error, phase) => {
    const message = `${phase}: ${error?.message || String(error)}`;
    errors.push(message);
    if (errors.length > 50) errors.shift();
    try { onError?.(message, error, phase); } catch { /* host status must not break simulation */ }
  };

  factory = resolveScriptFactory(module);
  if (module && !factory) report(new Error('script module has no createScript/createUserPlugin/default export'), 'load');

  const host = {
    entry,
    onError,
    async mount() {
      if (!factory) { mounted = true; return host; }
      try {
        const plugin = await factory(api);
        if (plugin) plugins.push(plugin);
      } catch (error) {
        report(error, 'factory');
      }
      for (const plugin of plugins) {
        if (typeof plugin?.mount !== 'function') continue;
        try {
          await plugin.mount(api);
        } catch (error) {
          report(error, 'mount');
        }
      }
      mounted = true;
      return host;
    },
    tick(dt, time = game.clock, step = game.stepCount) {
      if (!mounted) return;
      const clock = {
        delta: dt * 1000,
        lifespan: time * 1000,
        frameCount: step,
        startTime: 0,
        lastTick: (time - dt) * 1000,
        tickStart: (time - dt) * 1000,
      };
      for (const plugin of plugins) {
        if (typeof plugin?.tick !== 'function') continue;
        try {
          const result = plugin.tick(clock, api);
          if (result && typeof result.catch === 'function') {
            result.catch((error) => report(error, 'tick'));
          }
        } catch (error) {
          report(error, 'tick');
        }
      }
    },
    async unmount() {
      mounted = false;
      for (const plugin of plugins.splice(0).reverse()) {
        if (typeof plugin?.unmount !== 'function') continue;
        try {
          await plugin.unmount(api);
        } catch (error) {
          report(error, 'unmount');
        }
      }
      api?.dispose?.();
      return host;
    },
    errors() { return errors.slice(); },
    get errorCount() { return errors.length; },
    get plugins() { return plugins.slice(); },
  };
  return host;
}
