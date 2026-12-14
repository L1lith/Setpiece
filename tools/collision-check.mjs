#!/usr/bin/env node
// Deterministic 3D collision/controller checks (phase A3).
//
// Pure Node checks over engine/src/collision.js and runtime/game.js: box and
// plane floors, gravity, a blocking wall, jump, trigger enter, a loading-zone
// trigger, and bit-for-bit determinism for the same seed and input.

import { createSceneDocument } from '../engine/src/scene-schema.js';
import { createGame } from '../runtime/game.js';
import { createSetpiecePhysicsPlugin } from '../integrations/lilis/physics-3d.js';
import * as M4 from '../engine/src/mat4.js';

const failures = [];
const assert = (condition, message) => {
  if (!condition) failures.push(message);
};
const near = (a, b, tolerance = 1e-3) => Math.abs(a - b) <= tolerance;

function actorScene(options = {}) {
  const objects = [
    {
      id: 'actor',
      name: 'Actor',
      kind: 'shape',
      matrix: M4.translate(0, options.actorY ?? 100, 0),
      plane: { size: [20, 40], fill: '#ff9f43' },
      size: [20, 40],
      level: 'main',
    },
    ...(options.extraObjects || []),
  ];
  return createSceneDocument({
    name: 'Collision probe',
    objects,
    colliders: options.colliders || [],
    triggers: options.triggers || [],
    play: {
      playerObjectId: 'actor',
      fixedStep: 1 / 60,
      seed: 7,
      gravity: [0, -1800, 0],
      levels: ['main', 'second'],
      startLevel: 'main',
    },
  });
}

// Box floor: top at y = 50, so the 40-high actor's centre settles at 70.
const floorScene = actorScene({
  actorY: 100,
  colliders: [{
    id: 'floor',
    shape: 'box',
    position: [0, 49, 0],
    size: [200, 2, 200],
    static: true,
  }],
});
const floorGame = createGame({ scene: floorScene });
for (let index = 0; index < 180; index++) floorGame.stepFixed();
assert(near(floorGame.player.y, 70, 0.02), `box floor settled at y=${floorGame.player.y}`);
assert(floorGame.player.grounded === true, 'box floor sets grounded');
assert(floorGame.player.y > 69.9, 'actor never fell through the box floor');
const floorSnapshot = floorGame.snapshot();

// Jump from the floor increases height on the next fixed step and lands again.
floorGame.setInput({ keys: new Set(['Space']) });
floorGame.stepFixed();
assert(floorGame.player.y > 70.1, `jump raised the actor (y=${floorGame.player.y})`);
floorGame.setInput({ keys: new Set() });
for (let index = 0; index < 180; index++) floorGame.stepFixed();
assert(near(floorGame.player.y, 70, 0.02), `actor landed after jump (y=${floorGame.player.y})`);

// A wall blocks horizontal movement; the actor stays on the near side.
const wallScene = actorScene({
  actorY: 70,
  colliders: [
    { id: 'floor', shape: 'box', position: [0, 49, 0], size: [200, 2, 200], static: true },
    { id: 'wall', shape: 'box', position: [40, 70, 0], size: [10, 40, 200], static: true },
  ],
});
const wallGame = createGame({ scene: wallScene, input: { keys: new Set(['KeyD']) } });
for (let index = 0; index < 180; index++) wallGame.stepFixed();
assert(wallGame.player.x < 32, `wall stopped the actor at x=${wallGame.player.x}`);
assert(wallGame.player.x > 10, `actor moved toward the wall (x=${wallGame.player.x})`);
assert(near(wallGame.player.y, 70, 0.02), `wall contact kept the actor on the floor (y=${wallGame.player.y})`);

// Plane collider: a plane at y=10 with an up normal is a floor.
const planeScene = actorScene({
  actorY: 50,
  colliders: [{
    id: 'plane',
    shape: 'plane',
    position: [0, 10, 0],
    normal: [0, 1, 0],
    size: [400, 1, 400],
  }],
});
const planeGame = createGame({ scene: planeScene });
for (let index = 0; index < 150; index++) planeGame.stepFixed();
assert(near(planeGame.player.y, 30, 0.05), `plane floor settled at y=${planeGame.player.y}`);

// Trigger: a non-blocking box emits triggerenter and leaves the player able to
// walk through it (no collision response).
const triggerScene = actorScene({
  actorY: 20,
  triggers: [{
    id: 'zone',
    name: 'Door zone',
    shape: 'box',
    position: [0, 20, 0],
    size: [80, 80, 80],
    actions: [{ type: 'emit', event: 'door' }],
  }],
});
const triggerGame = createGame({ scene: triggerScene, input: { keys: new Set(['KeyD']) } });
triggerGame.stepFixed();
const triggerSnapshot = triggerGame.physics.snapshot();
const enter = triggerGame.events.find((event) => event.type === 'triggerenter' && event.triggerId === 'zone');
assert(Boolean(enter), 'walking into a trigger emits triggerenter');
assert(triggerGame.player.x > 0, 'a trigger does not block movement');
for (let index = 0; index < 60; index++) triggerGame.stepFixed();
assert(triggerGame.player.x > 80, `actor crossed the trigger volume (x=${triggerGame.player.x})`);

// Loading zone: trigger action switches level and spawn position; the player
// entity survives the switch while level-specific objects swap.
const levelScene = actorScene({
  actorY: 20,
  extraObjects: [{
    id: 'marker2',
    name: 'Second level marker',
    kind: 'shape',
    matrix: M4.translate(100, 0, 0),
    plane: { size: [10, 10], fill: '#00ff88' },
    size: [10, 10],
    level: 'second',
  }],
  triggers: [{
    id: 'loading-zone',
    name: 'Loading zone',
    shape: 'box',
    position: [0, 20, 0],
    size: [80, 80, 80],
    once: true,
    actions: [{ type: 'loadLevel', level: 'second', spawn: [100, 40, 0] }],
  }],
});
const levelGame = createGame({ scene: levelScene });
levelGame.stepFixed();
assert(levelGame.level === 'second', `level did not switch: ${levelGame.level}`);
assert(near(levelGame.player.x, 100), `spawn x=${levelGame.player.x}`);
assert(near(levelGame.player.y, 40), `spawn y=${levelGame.player.y}`);
assert(levelGame.activeEntities().some((entity) => entity.id === 'marker2'), 'second level objects are active');
assert(!levelGame.activeEntities().some((entity) => entity.id === 'wall'), 'no stale first-level objects');
assert(levelGame.activeEntities().some((entity) => entity.id === 'actor'), 'player survives the level switch');
assert(levelGame.events.some((event) => event.type === 'level' && event.level === 'second'), 'level event emitted');

// Determinism: same scene, seed, inputs and fixed steps => identical snapshot.
const run = (keys) => {
  const game = createGame({ scene: wallScene, input: { keys: new Set(keys) } });
  for (let index = 0; index < 120; index++) game.stepFixed();
  return JSON.stringify(game.snapshot());
};
assert(run(['KeyD']) === run(['KeyD']), 'identical collision runs diverged');

// Event/trigger bookkeeping is serializable and stable.
assert(Array.isArray(triggerSnapshot.activeTriggers), 'physics snapshot has active triggers');
assert(triggerSnapshot.activeTriggers.some((pair) => pair.endsWith('|zone')), 'physics active trigger pair recorded');

// Lili adapter: the same collision core behind a Lili plugin. Tick's delta is
// milliseconds; the adapter accumulates fixed steps, writes x/y/z back to entity
// properties and queues events for a post-step flush.
const liliList = [
  {
    id: 'actor',
    name: 'Actor',
    controller: 'character',
    x: 0, y: 100, z: 0,
    width: 20, height: 40, depth: 20,
    collider: { shape: 'capsule' },
    velocity: { x: 0, y: 0, z: 0 },
  },
  {
    id: 'floor',
    name: 'Floor',
    x: 0, y: 49, z: 0,
    width: 200, height: 2, depth: 200,
    collider: { shape: 'box', size: [200, 2, 200], static: true },
  },
  {
    id: 'zone',
    name: 'Zone',
    x: 0, y: 70, z: 0,
    width: 80, height: 80, depth: 80,
    trigger: { shape: 'box', size: [80, 80, 80], actions: [{ type: 'emit', event: 'lili-zone' }] },
  },
];
const liliEntities = {
  get: () => liliList,
  addListener: () => {},
  removeListener: () => {},
};
const liliEvents = [];
const liliPlugin = createSetpiecePhysicsPlugin(liliEntities, { gravity: [0, -1800, 0] });
await liliPlugin.mount({ events: { emit: (name, event) => liliEvents.push({ name, event }) } });
// Lili's delta is wall time and the adapter caps a single tick at 100 ms to
// survive a tab stall; feed normal frame-sized ticks.
for (let index = 0; index < 8; index++) liliPlugin.tick({ delta: 100 });
assert(near(liliList[0].y, 70, 0.05), `Lili plugin actor settled at y=${liliList[0].y}`);
assert(liliList[0].grounded === true, 'Lili plugin writes grounded back to the entity');
assert(liliEvents.some(({ event }) => event.type === 'triggerenter'), 'Lili plugin flushes trigger events after the step');
assert(liliPlugin.measure().mounted === true, 'Lili plugin reports mounted');
liliPlugin.unmount();
assert(liliPlugin.measure().mounted === false, 'Lili plugin unmount is symmetric');

if (failures.length) {
  console.error('collision-check failed:');
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}
console.log(JSON.stringify({
  ok: true,
  floorY: floorSnapshot.entities.find((entity) => entity.id === 'actor').y,
  wallX: wallGame.player.x,
  planeY: planeGame.player.y,
  triggerX: triggerGame.player.x,
  level: levelGame.level,
}, null, 2));
