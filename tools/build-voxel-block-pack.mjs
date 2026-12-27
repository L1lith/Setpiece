#!/usr/bin/env node
// Build the bundled default voxel block pack from a Java resource pack checkout.
// Usage: node tools/build-voxel-block-pack.mjs <packDir> <outDir>

import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { parseVoxelTexturePack, voxelPackTextureFiles } from '../engine/src/voxel-pack.js';
import { parseVoxelModelPack } from '../engine/src/voxel-models.js';
import { decodePNG } from '../engine/src/png-decode.js';

const source = resolve(process.argv[2] || (existsSync('out/_sources/Invictus_Textures') ? 'out/_sources/Invictus_Textures' : '/tmp/Invictus_Textures'));
const outDir = resolve(process.argv[3] || 'app/voxel-blocks/invictus');

function walk(dir, base = dir, files = []) {
  let entries = [];
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return files; }
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walk(full, base, files);
    else files.push(full);
  }
  return files;
}

const includeRoots = [
  'assets/minecraft/blockstates',
  'assets/minecraft/models/block',
  'assets/minecraft/textures/block',
  'assets/minecraft/textures/entity/chest',
  'assets/minecraft/textures/entity/bell',
  'assets/minecraft/textures/entity/shulker',
  'assets/minecraft/textures/entity/banner',
  'assets/minecraft/textures/entity/bed',
  'assets/minecraft/textures/entity/skeleton',
  'assets/minecraft/textures/entity/zombie',
  'assets/minecraft/textures/entity/creeper',
];
const entries = new Map();
for (const root of includeRoots) {
  for (const file of walk(join(source, root))) {
    entries.set(relative(source, file).replace(/\\/g, '/'), new Uint8Array(readFileSync(file)));
  }
}
const langFile = join(source, 'assets/minecraft/lang/en_us.json');
try { entries.set('assets/minecraft/lang/en_us.json', new Uint8Array(readFileSync(langFile))); } catch {}
for (const name of ['steve.png', 'alex.png']) {
  const file = join(source, 'assets/minecraft/textures/entity', name);
  try { entries.set(`assets/minecraft/textures/entity/${name}`, new Uint8Array(readFileSync(file))); } catch {}
}

const averageCache = new Map();
function averageColor(file, bytes) {
  if (averageCache.has(file)) return averageCache.get(file);
  try {
    const image = decodePNG(Buffer.from(bytes));
    let r = 0;
    let g = 0;
    let b = 0;
    let count = 0;
    for (let i = 0; i < image.data.length; i += 4) {
      if (image.data[i + 3] < 24) continue;
      r += image.data[i];
      g += image.data[i + 1];
      b += image.data[i + 2];
      count += 1;
    }
    if (!count) return '#9aa0a6';
    const hex = `#${[r / count, g / count, b / count].map((value) => (
      Math.max(0, Math.min(255, Math.round(value))).toString(16).padStart(2, '0')
    )).join('')}`;
    averageCache.set(file, hex);
    return hex;
  } catch {
    return '#9aa0a6';
  }
}

const manifest = parseVoxelTexturePack(entries, {
  id: 'invictus',
  name: 'Invictus - Vanilla',
  license: 'CC BY-NC-SA 4.0',
  credit: 'Invictus by Shoeboxam, derived from Soar49\'s public-domain Soartex textures',
  colorForTexture: averageColor,
});
manifest.source = 'https://github.com/InvictusGraphics/Invictus_Textures';
manifest.licenseUrl = 'https://creativecommons.org/licenses/by-nc-sa/4.0/';
manifest.kind = 'java';
if (!manifest.blocks.length || !entries.size) {
  throw new Error(`Invictus source has no block assets: ${source}`);
}

const files = voxelPackTextureFiles(manifest);
const modelData = parseVoxelModelPack(entries);
const blockPngs = [...entries.keys()].filter((path) => /^assets\/minecraft\/textures\/block\/.+\.png$/i.test(path));
const modelTextures = Object.values(modelData.textures || {}).filter(Boolean);
const copyFiles = [...new Set([...files, ...blockPngs, ...modelTextures])].sort();
mkdirSync(outDir, { recursive: true });
for (const rel of copyFiles) {
  const from = join(source, rel);
  const to = join(outDir, rel);
  mkdirSync(dirname(to), { recursive: true });
  cpSync(from, to);
}
writeFileSync(join(outDir, 'data.json'), JSON.stringify(modelData));
for (const extra of ['LICENSE', 'LICENSE_CC_BY_NC_SA.md', 'README.md']) {
  const from = join(source, extra);
  try {
    if (statSync(from).isFile()) cpSync(from, join(outDir, extra === 'README.md' ? 'PACK_README.md' : extra));
  } catch {}
}
mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
console.log(JSON.stringify({
  blocks: manifest.blocks.length,
  textures: copyFiles.length,
  states: Object.keys(modelData.states).length,
  models: Object.keys(modelData.models).length,
  sample: manifest.blocks.slice(0, 5),
}, null, 2));
