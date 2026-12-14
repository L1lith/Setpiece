// Fixed-step game simulation shared by editor Play and the exported Lili game.
//
// The simulation owns plain entity records with Lili's documented 3D-friendly
// names (`x/y/z`, `width/height/depth`, rotation and scale). It never parses an
// SVG, never renders, and never reads wall-clock time: the caller supplies the
// frame delta and explicit input, and the internal accumulator advances exact
// fixed steps. The same step() calls therefore produce identical transforms on
// the editor viewport and inside a Lili plugin.
import { migrateSceneDocument, normalizeOptionalSections } from '../engine/src/scene-schema.js';
import * as M4 from '../engine/src/mat4.js';
import { createRng } from '../engine/src/random.js';

function readKey(input, code) {
  if (!input) return false;
  if (typeof input.isDown === 'function') return Boolean(input.isDown(code));
  if (typeof input.down === 'function') return Boolean(input.down(code));
  const keys = input.keys;
  if (keys instanceof Set) return keys.has(code);
  if (Array.isArray(keys)) return keys.includes(code);
  if (keys && typeof keys === 'object') return Boolean(keys[code]);
  return false;
}

function axis(input) {
  let x = 0;
  let z = 0;
  if (readKey(input, 'KeyA') || readKey(input, 'ArrowLeft')) x -= 1;
  if (readKey(input, 'KeyD') || readKey(input, 'ArrowRight')) x += 1;
  if (readKey(input, 'KeyW') || readKey(input, 'ArrowUp')) z -= 1;
  if (readKey(input, 'KeyS') || readKey(input, 'ArrowDown')) z += 1;
  const length = Math.hypot(x, z);
  if (length > 1) {
    x /= length;
    z /= length;
  }
  return { x, z, jump: readKey(input, 'Space') };
}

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
    jumpSpeed: actor?.jumpSpeed ?? 220,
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
  const input = options.input || { keys: new Set() };
  const events = [];
  let accumulator = 0;
  let clock = 0;
  let stepCount = 0;
  let activeLevel = options.level || sections.play.startLevel || 'main';
  const levelNames = new Set([activeLevel, ...(sections.play.levels || [])]);

  const emit = (type, payload = {}) => {
    const event = { type, time: clock, ...payload };
    events.push(event);
    if (typeof options.onEvent === 'function') options.onEvent(event);
    return event;
  };

  const entityList = () => [...entities.values()];
  const activeEntities = () => entityList().filter((entity) => entity.level === activeLevel);

  const setLevel = (level, spawn = null) => {
    if (typeof level === 'string' && level) {
      activeLevel = level;
      levelNames.add(level);
      emit('level', { level });
    }
    const player = playerEntity();
    if (player && spawn) {
      if (Array.isArray(spawn)) {
        player.x = Number(spawn[0]) || 0;
        player.y = Number(spawn[1]) || 0;
        player.z = Number(spawn[2]) || 0;
      }
    }
  };

  const playerEntity = () => {
    const id = sections.play.playerObjectId;
    if (id && entities.has(id)) return entities.get(id);
    return entityList().find((entity) => entity.controller === 'character') || null;
  };

  const stepFixed = () => {
    const dt = fixedStep;
    clock += dt;
    stepCount += 1;
    const wasJumpHeld = readKey(input, 'Space');
    // Remember the previous fixed pose for render interpolation. Only moving
    // entities need it, but copying every active entity keeps the render map
    // uniform and cheap (a handful of objects per scene).
    for (const entity of activeEntities()) {
      entity.prev = { x: entity.x, y: entity.y, z: entity.z };
    }
    for (const entity of activeEntities()) {
      if (entity.controller !== 'character') continue;
      const move = axis(input);
      const speed = Number(entity.speed) || 120;
      entity.velocity.x = move.x * speed;
      entity.velocity.z = move.z * speed;
      // A minimal vertical model until the deterministic collision module
      // replaces it (phase A3): gravity pulls the capsule down and the y = 0
      // ground stops its feet.
      const halfHeight = Math.max(0, entity.height) / 2;
      entity.velocity.y += gravity[1] * dt;
      if (move.jump && entity.grounded && !wasJumpHeld) entity.velocity.y = Number(entity.jumpSpeed) || 220;
      entity.x += entity.velocity.x * dt;
      entity.y += entity.velocity.y * dt;
      entity.z += entity.velocity.z * dt;
      const floor = halfHeight;
      if (entity.y <= floor) {
        entity.y = floor;
        entity.velocity.y = 0;
        entity.grounded = true;
      } else {
        entity.grounded = false;
      }
    }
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
    return {
      time: clock,
      fixedStep,
      stepCount,
      level: activeLevel,
      camera: scene.camera,
      entities: activeEntities().map((entity) => {
        const previous = entity.prev || entity;
        const x = previous.x + (entity.x - previous.x) * blend;
        const y = previous.y + (entity.y - previous.y) * blend;
        const z = previous.z + (entity.z - previous.z) * blend;
        return {
          id: entity.id,
          name: entity.name,
          sourceId: entity.sourceId,
          kind: entity.kind,
          x,
          y,
          z,
          width: entity.width,
          height: entity.height,
          depth: entity.depth,
          rotation: { ...entity.rotation },
          scale: { ...entity.scale },
          matrix: matrixFromEntity({ ...entity, x, y, z }),
          visible: entity.visible,
          opacity: entity.opacity,
          renderPriority: entity.renderPriority,
        };
      }),
    };
  };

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
    rng,
    entities,
    events,
    input,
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
    snapshot() {
      return {
        clock,
        stepCount,
        level: activeLevel,
        rng: rng.getState(),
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
