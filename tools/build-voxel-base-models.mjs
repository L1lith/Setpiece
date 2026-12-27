#!/usr/bin/env node
// Build the bundled Vanilla blockstate/model layer from PrismarineJS
// minecraft-assets data (Java 1.21.8; Invictus blockstates reference
// 1.21 door/model names that 1.16.4 lacked).
// Usage: node tools/build-voxel-base-models.mjs <minecraft-assets/data/1.21.8> <outDir>

import { copyFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { normalizeModelRef } from '../engine/src/voxel-models.js';

const source = resolve(process.argv[2] || '/tmp/prismarine-assets/data/1.21.8');
const outDir = resolve(process.argv[3] || 'app/voxel-blocks/base');
const rawStates = JSON.parse(readFileSync(join(source, 'blocks_states.json'), 'utf8'));
const rawModels = JSON.parse(readFileSync(join(source, 'blocks_models.json'), 'utf8'));

const states = {};
for (const [name, state] of Object.entries(rawStates)) {
  const id = name.includes(':') ? name : `minecraft:${name}`;
  states[id] = state;
}
const models = {};
for (const [name, model] of Object.entries(rawModels)) {
  const key = normalizeModelRef(name);
  if (!key) continue;
  const next = { ...model };
  if (typeof next.parent === 'string') {
    const parent = normalizeModelRef(next.parent);
    if (parent) next.parent = parent;
  }
  models[key] = next;
}
if (!Object.keys(states).length || !Object.keys(models).length) {
  throw new Error(`no base model data found under ${source}`);
}
const textures = {};
try {
  for (const file of readdirSync(join(source, 'blocks'))) {
    if (!/\.png$/i.test(file)) continue;
    mkdirSync(join(outDir, 'textures/block'), { recursive: true });
    copyFileSync(join(source, 'blocks', file), join(outDir, 'textures/block', file));
    textures[`minecraft:block/${file.replace(/\.png$/i, '')}`] = `textures/block/${file}`;
  }
} catch {}
mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, 'vanilla.json'), JSON.stringify({ version: '1.16.4', states, models, textures }));
console.log(JSON.stringify({
  states: Object.keys(states).length,
  models: Object.keys(models).length,
  textures: Object.keys(textures).length,
}, null, 2));
