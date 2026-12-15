#!/usr/bin/env node
// Shared scene contract checks (phase A1).
//
// Verifies that v1 documents migrate to the v2 optional sections, that derived
// editor/render data never enters scene.json, and that the fixed-step runtime
// seam is deterministic for a given seed and input sequence.

import {
  SCENE_FORMAT,
  SCENE_VERSION,
  migrateSceneDocument,
  createSceneDocument,
  objectToDocument,
  OPTIONAL_SECTIONS,
} from '../engine/src/scene-schema.js';
import { createGame } from '../runtime/game.js';
import * as M4 from '../engine/src/mat4.js';

const failures = [];
const assert = (condition, message) => {
  if (!condition) failures.push(message);
};

const v1 = {
  format: SCENE_FORMAT,
  version: 1,
  name: 'Migration probe',
  assets: {},
  groups: [],
  camera: { fov: 48, resolution: [1280, 960] },
  objects: [
    {
      id: 'actor1',
      name: 'Test actor',
      kind: 'shape',
      matrix: M4.translate(0, 20, 0),
      plane: { size: [20, 40], fill: '#ff8844' },
      size: [20, 40],
    },
  ],
};

const migrated = migrateSceneDocument(v1);
assert(migrated.version === SCENE_VERSION, `version ${migrated.version} != ${SCENE_VERSION}`);
for (const section of OPTIONAL_SECTIONS) {
  assert(section in migrated, `migrated document missing section ${section}`);
}
assert(Array.isArray(migrated.colliders), 'colliders must be an array');
assert(migrated.play.fixedStep === 1 / 60, 'default fixed step');
assert(migrated.voxel.defaultDepth === 4, 'default voxel depth');

let rejectedNewer = false;
try {
  migrateSceneDocument({ ...v1, version: SCENE_VERSION + 1 });
} catch {
  rejectedNewer = true;
}
assert(rejectedNewer, 'a newer document version must be rejected');

// Derived data on a live editor object must not serialize.
const liveObject = {
  id: 'o1',
  name: 'live',
  kind: 'svg',
  matrix: M4.identity(),
  doc: { width: 10 },
  scene: { children: [] },
  renderScene: {},
  texture: { width: 10 },
  baked: true,
  faces: {},
  asset: { id: 'asset1' },
};
liveObject.partTransforms = { arm: [1, 0, 0, 1, 6, -2] };
liveObject.partVisibility = { legs: false };
liveObject.partOpacity = { arm: 0.4 };
const serialized = objectToDocument(liveObject);
assert(serialized.asset === 'asset1', 'asset id should serialize');
assert(JSON.stringify(serialized.partTransforms?.arm) === JSON.stringify([1, 0, 0, 1, 6, -2]),
  'part transforms serialize with the object');
assert(serialized.partVisibility?.legs === false && Math.abs(serialized.partOpacity?.arm - 0.4) < 1e-6,
  'part visibility and opacity serialize with the object');
for (const key of ['doc', 'scene', 'renderScene', 'texture', 'baked', 'faces']) {
  assert(!(key in serialized), `derived field ${key} leaked into scene.json`);
}

// Round trip: createSceneDocument -> migrateSceneDocument keeps authored data.
const withSections = createSceneDocument({
  name: 'Sections',
  objects: [{ ...migrated.objects[0], partTransforms: { arm: [0.966, -0.259, 0.259, 0.966, -2, 5] },
    partVisibility: { legs: false }, partOpacity: { arm: 0.25 } }],
  colliders: [{ id: 'ground', shape: 'box', position: [0, -1, 0], size: [200, 2, 200] }],
  triggers: [{ id: 'door', shape: 'box', actions: [{ type: 'emit', event: 'door' }] }],
  animations: [{
    id: 'clip1',
    name: 'Idle',
    duration: 1,
    tracks: [
      { target: 'actor1', property: 'opacity', keys: [{ time: 0, value: 1 }, { time: 1, value: 0.5 }] },
      { target: 'actor1', part: 'arm', property: 'rotation', pivot: [12.5, 7],
        keys: [{ time: 0, value: [0, 0, 45] }] },
    ],
  }],
  stateMachines: [{
    id: 'sm1',
    objectId: 'actor1',
    defaultState: 'idle',
    defaultBlend: 0.25,
    states: [{ name: 'idle', clip: 'clip1' }],
    transitions: [{ from: 'idle', to: 'idle' }],
  }],
  materials: [{ id: 'mat1', kind: 'triplanar', tileSize: 50 }],
  play: { playerObjectId: 'actor1', seed: 7, fixedStep: 1 / 60, levels: ['main'] },
});
const reloaded = migrateSceneDocument(JSON.parse(JSON.stringify(withSections)));
assert(reloaded.colliders[0].id === 'ground', 'collider round trip');
assert(reloaded.materials[0].tileSize === 50, 'material round trip');
assert(reloaded.play.playerObjectId === 'actor1', 'player id round trip');
assert(JSON.stringify(reloaded.objects[0].partTransforms?.arm) === JSON.stringify([0.966, -0.259, 0.259, 0.966, -2, 5]),
  'part transforms survive scene migration');
assert(reloaded.objects[0].partVisibility?.legs === false
  && Math.abs(reloaded.objects[0].partOpacity?.arm - 0.25) < 1e-6,
  'part visibility and opacity survive scene migration');
assert(JSON.stringify(reloaded.animations[0].tracks[1].pivot) === JSON.stringify([12.5, 7]),
  'part track pivot survives scene serialization');
assert(reloaded.stateMachines[0].defaultBlend === 0.25, 'state machine default blend round trip');
assert(reloaded.stateMachines[0].transitions[0].blend === 0.25,
  'transition without an explicit blend inherits the machine default');

// Determinism: same scene + seed + fixed steps + input => identical snapshot.
const sceneWithActor = { ...reloaded };
const inputA = { keys: new Set(['KeyD', 'Space']) };
const gameA = createGame({ scene: sceneWithActor, input: inputA });
const gameB = createGame({ scene: sceneWithActor, input: { keys: new Set(['KeyD', 'Space']) } });
for (let i = 0; i < 90; i++) {
  gameA.stepFixed();
  gameB.stepFixed();
}
const snapA = JSON.stringify(gameA.snapshot());
const snapB = JSON.stringify(gameB.snapshot());
assert(snapA === snapB, 'two games with the same seed/input diverged');
assert(gameA.player.x > 100, `actor did not move on KeyD: x=${gameA.player.x}`);
assert(Math.abs(gameA.clock - 1.5) < 1e-9, `clock expected 1.5, got ${gameA.clock}`);

// Accumulator: 1/30 s runs exactly two 60 Hz steps; 1/120 only accumulates.
const stepped = createGame({ scene: sceneWithActor, input: { keys: new Set() } });
assert(stepped.step(1 / 30) === 2, '1/30 s should run two fixed steps');
assert(stepped.step(1 / 120) === 0, '1/120 s should not complete a fixed step');
assert(stepped.step(1 / 120) === 1, 'the second 1/120 s should complete a step');

// Render state exposes Lili-compatible entity names.
const renderState = gameA.render();
assert(renderState.entities[0].x === gameA.player.x, 'render state x mismatch');
assert('width' in renderState.entities[0] && 'height' in renderState.entities[0], 'render state size fields');
assert('renderPriority' in renderState.entities[0], 'render state priority');

if (failures.length) {
  console.error('schema-check failed:');
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}
console.log(`schema-check ok: version ${SCENE_VERSION}, ${OPTIONAL_SECTIONS.length} optional sections, fixed-step deterministic`);
