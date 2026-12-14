// Setpiece -> Lili levels.
//
// One level object per Setpiece level, built for Lili's createLevelLoader:
// `defaultEntities` is the level's EntityList, and the player entity lives on
// the root entity list instead of inside a level so a loading-zone swap does
// not delete the character. Colliders and triggers become non-rendered
// entities carrying `collider` / `trigger` properties for the physics plugin.
import { createEntity, createEntityList } from 'lilis-engine';
import * as M4 from '../../engine/src/mat4.js';
import { entityFromSceneObject } from '../../runtime/game.js';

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

function groupChainVisible(scene, object) {
  let groupId = object.group || object.groupId || null;
  const groups = new Map((scene.groups || []).map((group) => [group.id, group]));
  const seen = new Set();
  while (groupId && !seen.has(groupId)) {
    seen.add(groupId);
    const group = groups.get(groupId);
    if (!group) break;
    if (group.visible === false) return false;
    groupId = group.parentId || null;
  }
  return true;
}

function entityFromObject(object, scene) {
  const base = entityFromSceneObject(object, scene);
  const size = objectSize(object);
  return createEntity({
    id: object.id,
    name: base.name,
    setpieceId: object.id,
    sourceId: object.id,
    kind: base.kind,
    asset: object.asset || null,
    materialId: object.materialId || null,
    voxel: object.kind === 'voxel' && object.voxel ? object.voxel : null,
    x: base.x,
    y: base.y,
    z: base.z,
    width: base.width || size[0],
    height: base.height || size[1],
    depth: base.depth || size[2],
    rotation: { ...base.rotation },
    scale: { ...base.scale },
    velocity: { x: 0, y: 0, z: 0 },
    grounded: false,
    visible: base.visible !== false && groupChainVisible(scene, object),
    opacity: base.opacity ?? 1,
    renderPriority: base.renderPriority || 0,
    level: base.level || 'main',
    controller: base.controller || 'static',
    actorId: base.actorId || null,
    isPlayer: scene.play?.playerObjectId === object.id,
    speed: base.speed ?? 120,
    jumpSpeed: base.jumpSpeed ?? 560,
    stepHeight: 8,
    size: size.slice(0, 3),
  });
}

function resolveBox(entry, objectsById) {
  const object = entry.objectId ? objectsById.get(entry.objectId) : null;
  const position = Array.isArray(entry.position) ? entry.position.slice(0, 3).map(Number) : [0, 0, 0];
  let size = Array.isArray(entry.size) ? entry.size.slice(0, 3).map(Number) : [1, 1, 1];
  if (object) {
    const transform = M4.decompose(object.matrix || M4.identity());
    position[0] += transform.position[0];
    position[1] += transform.position[1];
    position[2] += transform.position[2];
    if (entry.shape !== 'capsule' && entry.shape !== 'plane'
      && Math.abs(size[0] - 1) < 1e-9
      && Math.abs(size[1] - 1) < 1e-9
      && Math.abs(size[2] - 1) < 1e-9) {
      const extent = objectSize(object);
      size = [
        Math.max(1, Math.abs(extent[0] * transform.scale[0])),
        Math.max(1, Math.abs(extent[1] * transform.scale[1])),
        Math.max(1, Math.abs((extent[2] || 100) * transform.scale[2])),
      ];
    }
  }
  return {
    position,
    size: [
      Math.max(1e-4, Number(size[0]) || 1),
      Math.max(1e-4, Number(size[1]) || 1),
      Math.max(1e-4, Number(size[2]) || 1),
    ],
    level: entry.level || object?.level || 'main',
  };
}

function volumeEntity(entry, objectsById, trigger) {
  const box = resolveBox(entry, objectsById);
  const anchor = entry.position || [0, 0, 0];
  const shape = ['box', 'capsule', 'plane', 'voxel-grid'].includes(entry.shape)
    ? entry.shape
    : 'box';
  const spec = {
    id: entry.id || `${trigger ? 'trigger' : 'collider'}1`,
    name: entry.name || entry.id || (trigger ? 'Trigger' : 'Collider'),
    shape,
    position: [0, 0, 0],
    size: box.size,
    radius: Math.max(0.001, Number(entry.radius) || 0.5),
    height: Math.max(0.001, Number(entry.height) || 1),
    normal: Array.isArray(entry.normal) ? entry.normal.slice(0, 3).map(Number) : [0, 1, 0],
    static: entry.static !== false,
    kinematic: entry.kinematic === true,
    gravity: entry.gravity === true,
    layer: Number(entry.layer) || 1,
    mask: Number.isFinite(Number(entry.mask)) ? Number(entry.mask) : 0xffffffff,
    tag: String(entry.tag || ''),
  };
  if (shape === 'voxel-grid') spec.voxelObjectId = entry.voxelObjectId || entry.objectId || '';
  if (trigger) {
    spec.once = entry.once === true;
    spec.actions = Array.isArray(entry.actions)
      ? entry.actions.filter((action) => action && typeof action === 'object').map((action) => ({ ...action }))
      : [];
  } else {
    spec.actions = [];
  }
  const entity = createEntity({
    id: `${trigger ? 'trigger' : 'collider'}:${spec.id}`,
    name: spec.name,
    kind: trigger ? 'trigger' : 'collider',
    x: box.position[0],
    y: box.position[1],
    z: box.position[2],
    width: box.size[0],
    height: box.size[1],
    depth: box.size[2],
    rotation: { x: 0, y: 0, z: 0 },
    scale: { x: 1, y: 1, z: 1 },
    visible: false,
    level: box.level,
    render: false,
    sourcePosition: anchor,
  });
  if (trigger) entity.trigger = spec;
  else entity.collider = spec;
  return entity;
}

function levelNamesFor(scene, options) {
  const names = new Set();
  const start = options.startLevel || scene.play?.startLevel || 'main';
  names.add(start);
  for (const name of scene.play?.levels || []) names.add(name);
  for (const object of scene.objects || []) names.add(object.level || 'main');
  for (const entry of scene.colliders || []) {
    if (entry.level) names.add(entry.level);
    else if (entry.objectId) {
      const object = (scene.objects || []).find((item) => item.id === entry.objectId);
      if (object) names.add(object.level || 'main');
    }
  }
  for (const entry of scene.triggers || []) {
    if (entry.level) names.add(entry.level);
    else if (entry.objectId) {
      const object = (scene.objects || []).find((item) => item.id === entry.objectId);
      if (object) names.add(object.level || 'main');
    }
  }
  return { names: [...names], start };
}

function buildLevelEntities(scene, levelName, objectsById, options) {
  const entityList = createEntityList();
  for (const object of scene.objects || []) {
    if ((object.level || 'main') !== levelName) continue;
    if (options.omitPlayer && scene.play?.playerObjectId === object.id) continue;
    entityList.addChild(entityFromObject(object, scene));
  }
  for (const entry of scene.colliders || []) {
    const entity = volumeEntity(entry, objectsById, false);
    if (entity.level === levelName) entityList.addChild(entity);
  }
  for (const entry of scene.triggers || []) {
    const entity = volumeEntity(entry, objectsById, true);
    if (entity.level === levelName) entityList.addChild(entity);
  }
  return entityList;
}

function levelObject(levelName, entityList) {
  return {
    name: levelName,
    defaultEntities: entityList,
    entityList,
    mount() {
      return {};
    },
    load() {},
    tick() {},
    unmount() {},
  };
}

/** A single Lili level. By default the player is part of its entity list. */
export function createSetpieceLevel(scene, levelName = 'main', options = {}) {
  const objectsById = new Map((scene.objects || []).map((object) => [object.id, object]));
  const entityList = buildLevelEntities(scene, levelName, objectsById, {
    omitPlayer: options.omitPlayer === true,
  });
  return levelObject(levelName, entityList);
}

/**
 * All levels plus the persistent player entity. `game.js` adds `player` to the
 * root EntityList before loading a level, so swapping levels keeps the actor.
 */
export function createSetpieceLevels(scene, options = {}) {
  const objectsById = new Map((scene.objects || []).map((object) => [object.id, object]));
  const { names, start } = levelNamesFor(scene, options);
  const levels = {};
  for (const name of names) {
    levels[name] = levelObject(name, buildLevelEntities(scene, name, objectsById, {
      omitPlayer: true,
    }));
  }
  const playerObject = objectsById.get(scene.play?.playerObjectId)
    || (scene.objects || []).find((object) => (scene.play?.actors || []).some((actor) => actor.objectId === object.id && actor.controller === 'character'));
  const player = playerObject ? entityFromObject(playerObject, scene) : null;
  return {
    levels,
    player,
    startLevel: start,
    levelNames: names,
  };
}

export function sceneObjectForEntity(scene, entity) {
  const objectId = entity?.setpieceId || entity?.sourceId || entity?.id;
  return (scene.objects || []).find((object) => object.id === objectId) || null;
}
