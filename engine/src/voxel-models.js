// Minecraft Java blockstate/model compiler for voxel blocks.
//
// This implements the Java model format used by resource packs: blockstate
// variants/multipart selection, model parent chains, textures with #aliases,
// box elements with per-element rotation/rescale, face UVs and UV rotation,
// model x/y/z rotation with uvlock, and tint indexes. It is a clean-room
// implementation informed by the public Minecraft model format and the
// PrismarineJS/minecraft-assets + ewanhowell5195/block-model-renderer
// references (see app/voxel-blocks/base/NOTICE.md). The output is plain arrays
// in block-local [0,1] coordinates so the mesher, CPU rasterizer and GPU
// backend share exactly one geometry definition.

import { normalizeVoxelPackEntries } from './voxel-pack.js';
import { attachVoxelModelTiles } from './voxel-blocks.js';

const DEG = Math.PI / 180;
const FACE_ORDER = ['east', 'west', 'up', 'down', 'south', 'north'];
const FACE_NAMES = {
  east: 'right', west: 'left', up: 'top', down: 'bottom', south: 'front', north: 'back',
};
const FACE_NORMALS = {
  east: [1, 0, 0], west: [-1, 0, 0], up: [0, 1, 0], down: [0, -1, 0], south: [0, 0, 1], north: [0, 0, -1],
};
// Quad-corner basis from the Java box model: u/v/w axis, u/v direction and
// the fixed w sign for each face in FACE_ORDER. Corners k=0..3 use bit 0 for u
// sign and bit 1 for v sign; UV k bits are (u=k&1, v=k&2?0:1).
const BOX_FACES = [
  { face: 'east', u: 2, v: 1, w: 0, udir: -1, vdir: -1, ds: 1 },
  { face: 'west', u: 2, v: 1, w: 0, udir: 1, vdir: -1, ds: -1 },
  { face: 'up', u: 0, v: 2, w: 1, udir: 1, vdir: 1, ds: 1 },
  { face: 'down', u: 0, v: 2, w: 1, udir: 1, vdir: -1, ds: -1 },
  { face: 'south', u: 0, v: 1, w: 2, udir: 1, vdir: -1, ds: 1 },
  { face: 'north', u: 0, v: 1, w: 2, udir: -1, vdir: -1, ds: -1 },
];
const QUAD_TRIANGLES = [0, 2, 1, 2, 3, 1];
const X_CYCLE = { north: 'up', up: 'south', south: 'down', down: 'north' };
const Y_CYCLE = { north: 'east', east: 'south', south: 'west', west: 'north' };

const PREFERRED_VALUES = {
  facing: 'north',
  half: 'bottom',
  shape: 'straight',
  type: 'bottom',
  part: 'foot',
  attachment: 'floor',
  open: 'false',
  hinge: 'left',
  face: 'floor',
  axis: 'y',
  power: '0',
  age: '0',
  stage: '0',
  level: '0',
  distance: '1',
  lit: 'false',
  conditional: 'false',
  persistent: 'false',
  drag: 'false',
  triggered: 'false',
  extended: 'false',
  eye: 'true',
  snowy: 'false',
  waterlogged: 'false',
  north: 'none',
  east: 'none',
  south: 'none',
  west: 'none',
  up: 'true',
  down: 'false',
};

const FIXED_TINTS = {
  water: '#3f76e4',
  flowing_water: '#3f76e4',
  bubble_column: '#3f76e4',
  grass_block: '#79c05a',
  grass: '#79c05a',
  short_grass: '#79c05a',
  tall_grass: '#79c05a',
  fern: '#79c05a',
  large_fern: '#79c05a',
  potted_fern: '#79c05a',
  sugar_cane: '#79c05a',
  vine: '#77ab2f',
  lily_pad: '#208030',
  birch_leaves: '#80a755',
  spruce_leaves: '#619961',
  oak_leaves: '#77ab2f',
  jungle_leaves: '#77ab2f',
  acacia_leaves: '#77ab2f',
  dark_oak_leaves: '#77ab2f',
  melon_stem: '#e0c71c',
  attached_melon_stem: '#e0c71c',
  pumpkin_stem: '#e0c71c',
  attached_pumpkin_stem: '#e0c71c',
  redstone_wire: '#ff2200',
};

const TRANSLUCENT_BLOCKS = new Set([
  'water', 'flowing_water', 'bubble_column', 'ice', 'packed_ice', 'frosted_ice',
  'slime_block', 'honey_block', 'tinted_glass', 'nether_portal',
  'white_stained_glass', 'orange_stained_glass', 'magenta_stained_glass', 'light_blue_stained_glass',
  'yellow_stained_glass', 'lime_stained_glass', 'pink_stained_glass', 'gray_stained_glass',
  'light_gray_stained_glass', 'cyan_stained_glass', 'purple_stained_glass', 'blue_stained_glass',
  'brown_stained_glass', 'green_stained_glass', 'red_stained_glass', 'black_stained_glass',
  'white_stained_glass_pane', 'orange_stained_glass_pane', 'magenta_stained_glass_pane', 'light_blue_stained_glass_pane',
  'yellow_stained_glass_pane', 'lime_stained_glass_pane', 'pink_stained_glass_pane', 'gray_stained_glass_pane',
  'light_gray_stained_glass_pane', 'cyan_stained_glass_pane', 'purple_stained_glass_pane', 'blue_stained_glass_pane',
  'brown_stained_glass_pane', 'green_stained_glass_pane', 'red_stained_glass_pane', 'black_stained_glass_pane',
]);

const CUTOUT_PATTERNS = [
  /(^|_)glass($|_pane$)/,
  /leaves$/,
  /(^|_)sapling$/,
  /(^|_)(rail|powered_rail|detector_rail|activator_rail)$/,
  /(^|_)(door|trapdoor)$/,
  /(^|_)torch$/,
  /lantern$/, /(^|_)chain$/,
  /cobweb$/, /(^|_)vine$/, /(^|_)lily_pad$/,
  /(^|_)(grass|fern|flower|mushroom|bush|plant|roots|sprouts|tulip|daisy|poppy|orchid|allium|cornflower|bluet|lily|rose|cactus_flower|crop|wheat|carrots|potatoes|beetroots|stem|kelp|seagrass|bamboo|reed|sugar_cane)$/,
  /banner$/, /(^|_)sign$/,
  /(^|_)(bed|bell|rail|candle|cake|button|lever)$/,
];

function hexChannels(hex) {
  const match = /^#?([0-9a-f]{6})$/i.exec(String(hex || ''));
  if (!match) return [1, 1, 1];
  const int = parseInt(match[1], 16);
  return [((int >> 16) & 255) / 255, ((int >> 8) & 255) / 255, (int & 255) / 255];
}

function parseNamed(raw, fallbackNs = 'minecraft') {
  const text = String(raw ?? '').trim();
  if (!text) return null;
  const colon = text.indexOf(':');
  const ns = colon >= 0 ? text.slice(0, colon) : fallbackNs;
  const path = (colon >= 0 ? text.slice(colon + 1) : text).replace(/^\/+/, '');
  if (!ns || !path) return null;
  return { ns, path };
}

export function normalizeModelRef(raw) {
  const ref = parseNamed(raw);
  if (!ref) return null;
  let path = ref.path;
  if (path.startsWith('models/')) path = path.slice(7);
  if (path.startsWith('block/')) path = path.slice(6);
  return ref.ns === 'minecraft' ? path : `${ref.ns}:${path}`;
}

export function normalizeTextureKey(raw) {
  const ref = parseNamed(raw);
  if (!ref) return null;
  let path = ref.path;
  if (path.startsWith('textures/')) path = path.slice(9);
  if (path.startsWith('texture/')) path = path.slice(8);
  if (!path.startsWith('block/') && !path.startsWith('blocks/')) path = path; // aliases keep exact path
  return `${ref.ns}:${path}`;
}

function parseJsonTolerant(text) {
  const clean = String(text || '').replace(/^\uFEFF/, '');
  try { return JSON.parse(clean); } catch {}
  // Some resource-pack repositories leave a trailing markdown fence or stray
  // character after the closing brace; Minecraft's reader ignores it. Trim to
  // the outermost JSON object/array before parsing.
  const start = clean.search(/[\[{]/);
  const end = Math.max(clean.lastIndexOf('}'), clean.lastIndexOf(']'));
  if (start >= 0 && end > start) {
    try { return JSON.parse(clean.slice(start, end + 1)); } catch {}
  }
  return null;
}

function loadJsonBytes(bytes) {
  return parseJsonTolerant(new TextDecoder().decode(bytes));
}

/** Parse raw pack files (path -> bytes) into model-layer maps. */
export function parseVoxelModelPack(entries) {
  const files = normalizeVoxelPackEntries(entries);
  const states = {};
  const models = {};
  const textures = {};
  const bedrockTextures = new Map();
  let terrainTextures = null;
  for (const [path, bytes] of files) {
    let m = /^assets\/([^/]+)\/blockstates\/(.+)\.json$/.exec(path);
    if (m) {
      const json = loadJsonBytes(bytes);
      if (json && typeof json === 'object') states[`${m[1]}:${m[2]}`] = json;
      continue;
    }
    m = /^assets\/([^/]+)\/models\/(.+)\.json$/.exec(path);
    if (m) {
      const ns = m[1];
      const rawPath = m[2];
      const json = loadJsonBytes(bytes);
      if (!json || typeof json !== 'object') continue;
      let key;
      if (ns === 'minecraft') {
        key = rawPath.startsWith('block/') ? rawPath.slice(6) : rawPath;
      } else {
        key = `${ns}:${rawPath.startsWith('block/') ? rawPath.slice(6) : rawPath}`;
      }
      models[key] = json;
      continue;
    }
    m = /^assets\/([^/]+)\/textures\/block\/(.+)\.png$/i.exec(path);
    if (m) {
      textures[`${m[1]}:block/${m[2]}`] = path;
      continue;
    }
    m = /^assets\/([^/]+)\/textures\/blocks\/(.+)\.png$/i.exec(path);
    if (m) {
      textures[`${m[1]}:block/${m[2]}`] = path;
      continue;
    }
    // Entity textures used by block-entity-like blocks (chests, bells,
    // shulkers, banners, signs, heads). Only these folders are indexed so a
    // pack's mob texture tree never bloats the block texture map.
    m = /^assets\/([^/]+)\/textures\/(entity\/(?:chest|bell|shulker|banner|signs|bed|skeleton|zombie|villager|wither|creeper)\/.+|entity\/(?:steve|alex))\.png$/i.exec(path);
    if (m) {
      textures[`${m[1]}:${m[2]}`] = path;
      continue;
    }
    m = /^textures\/blocks\/(.+)\.png$/i.exec(path);
    if (m) {
      bedrockTextures.set(m[1], path);
      continue;
    }
    if (/(^|\/)textures\/terrain_texture\.json$/i.test(path)) {
      terrainTextures = loadJsonBytes(bytes);
    }
  }
  if (bedrockTextures.size) {
    // Bedrock packs have no Java model JSON: synthesize full-cube blocks from
    // terrain_texture.json keys or the loose block PNG names.
    const addBedrockBlock = (key, file) => {
      const id = `minecraft:${key}`;
      const modelKey = `bedrock/${key}`;
      if (!states[id]) {
        states[id] = { variants: { '': { model: `minecraft:block/${modelKey}` } } };
        models[modelKey] = {
          textures: { all: `minecraft:block/${key}` },
          elements: [{
            from: [0, 0, 0], to: [16, 16, 16],
            faces: Object.fromEntries(FACE_ORDER.map((face) => [face, { texture: '#all' }])),
          }],
        };
      }
      textures[`minecraft:block/${key}`] = file;
    };
    const data = terrainTextures?.texture_data && typeof terrainTextures.texture_data === 'object'
      ? terrainTextures.texture_data : null;
    if (data) {
      for (const [key, value] of Object.entries(data)) {
        const list = Array.isArray(value?.textures) ? value.textures : [value?.textures ?? value];
        let file = null;
        for (const item of list) {
          const raw = typeof item === 'string' ? item : item?.path;
          if (!raw) continue;
          const base = String(raw).replace(/^\/+/, '').split('/').pop();
          if (bedrockTextures.has(base)) { file = bedrockTextures.get(base); break; }
        }
        if (file) addBedrockBlock(key, file);
      }
    }
    for (const [key, file] of bedrockTextures) {
      if (!states[`minecraft:${key}`]) addBedrockBlock(key.replace(/[\\/]/g, '_'), file);
    }
  }
  return { states, models, textures };
}

export function blockTintForId(blockId) {
  const bare = String(blockId || '').replace(/^[^:]+:/, '');
  if (FIXED_TINTS[bare]) return FIXED_TINTS[bare];
  if (/leaves$/.test(bare)) return '#77ab2f';
  if (/(^|_)grass($|_)/.test(bare) || /fern$/.test(bare)) return '#79c05a';
  return null;
}

export function blockRenderTypeHint(blockId, compiled = null) {
  if (compiled?.renderType === 'cutout' || compiled?.renderType === 'translucent') return compiled.renderType;
  const bare = String(blockId || '').replace(/^[^:]+:/, '');
  if (TRANSLUCENT_BLOCKS.has(bare) || /stained_glass(_pane)?$/.test(bare) || /(^|_)portal$/.test(bare)) return 'translucent';
  const modelHint = String(compiled?.renderTypeHint || '').toLowerCase();
  if (modelHint.includes('translucent')) return 'translucent';
  if (modelHint.includes('cutout')) return 'cutout';
  if (CUTOUT_PATTERNS.some((pattern) => pattern.test(bare))) return 'cutout';
  return null;
}

function findLayerValue(layers, key, field) {
  for (let i = layers.length - 1; i >= 0; i--) {
    const value = layers[i]?.[field]?.[key];
    if (value != null) return value;
  }
  return null;
}

function resolveTextureValue(textures, value, depth = 0) {
  if (!value || depth > 12) return null;
  const ref = typeof value === 'string' ? value : null;
  if (!ref) return null;
  if (ref.startsWith('#')) {
    return resolveTextureValue(textures, textures[ref.slice(1)], depth + 1);
  }
  // Some converted model data omits the '#' alias marker ("all" instead of
  // "#all"); resolve it when it names a declared texture variable.
  if (textures && Object.prototype.hasOwnProperty.call(textures, ref)) {
    const aliased = resolveTextureValue(textures, textures[ref], depth + 1);
    if (aliased) return aliased;
  }
  return ref;
}

function resolveTextureRef(layers, textures, value) {
  const ref = resolveTextureValue(textures, value);
  if (!ref) return null;
  const key = normalizeTextureKey(ref);
  if (!key) return null;
  const file = findLayerValue(layers, key, 'textures');
  if (file) return { key, file };
  // Try a couple of common namespace/path fallbacks (e.g. block/ missing).
  const [ns, path] = key.split(':');
  if (path && !path.startsWith('block/') && !path.startsWith('blocks/')) {
    const alt = `${ns}:block/${path}`;
    const altFile = findLayerValue(layers, alt, 'textures');
    if (altFile) return { key: alt, file: altFile };
  }
  return { key, file: null };
}

function propertyPreference(prop, values, blockId = '') {
  // Placed campfires start lit even though furnaces/lamps default off.
  if (prop === 'lit' && /(^|:)(soul_)?campfire$/.test(String(blockId || '')) && values.includes('true')) {
    return 'true';
  }
  const preferred = PREFERRED_VALUES[prop];
  if (preferred != null && values.includes(preferred)) return preferred;
  return values[0];
}

function parseVariantKey(key) {
  const props = {};
  for (const part of String(key || '').split(',')) {
    const [prop, value] = part.split('=').map((item) => item.trim());
    if (prop && value != null) props[prop] = value;
  }
  return props;
}

function pickFirstWeighted(value) {
  if (Array.isArray(value)) {
    let best = value[0] || null;
    let bestWeight = Number(best?.weight ?? 1);
    for (const entry of value.slice(1)) {
      const weight = Number(entry?.weight ?? 1);
      if (weight > bestWeight) { best = entry; bestWeight = weight; }
    }
    return best;
  }
  return value;
}

function scoreVariant(value, key, defaults) {
  if (key === '') return 0;
  const props = parseVariantKey(key);
  let score = 0;
  for (const [prop, val] of Object.entries(props)) {
    const pref = propertyPreference(prop, [val, defaults[prop]].filter(Boolean));
    if (defaults[prop] != null) {
      if (val === defaults[prop]) score += 10;
    } else if (val === PREFERRED_VALUES[prop]) {
      score += 10;
    }
    if (prop === 'shape' && (val === 'straight' || val === 'north_south')) score += 6;
    if (prop === 'part' && val === 'foot') score += 4;
    if (prop === 'attachment' && val === 'floor') score += 4;
    if (prop === 'open' && val === 'false') score += 3;
    if (prop === 'power' && val === '0') score += 3;
  }
  return score;
}

function evalWhen(when, values) {
  if (!when || typeof when !== 'object') return true;
  if (Array.isArray(when.OR)) return when.OR.some((item) => evalWhen(item, values));
  if (Array.isArray(when.AND)) return when.AND.every((item) => evalWhen(item, values));
  for (const [prop, test] of Object.entries(when)) {
    if (prop === 'OR' || prop === 'AND') continue;
    const allowed = String(test).split('|').map((item) => item.trim());
    const actual = values[prop] ?? PREFERRED_VALUES[prop] ?? 'false';
    if (!allowed.includes(String(actual))) return false;
  }
  return true;
}

function selectStateModels(state, blockId = '', overrides = null) {
  if (!state || typeof state !== 'object') return { models: [], properties: {} };
  const wanted = overrides && typeof overrides === 'object' ? overrides : null;
  if (state.variants && typeof state.variants === 'object') {
    const defaults = {};
    const entries = Object.entries(state.variants);
    for (const [key] of entries) {
      const props = parseVariantKey(key);
      for (const [prop, val] of Object.entries(props)) {
        if (!(prop in defaults)) defaults[prop] = propertyPreference(prop, [val]);
      }
    }
    // Refine defaults from all values seen for each property.
    const allValues = {};
    for (const [key] of entries) {
      for (const [prop, val] of Object.entries(parseVariantKey(key))) {
        (allValues[prop] ||= []).push(val);
      }
    }
    for (const [prop, vals] of Object.entries(allValues)) {
      defaults[prop] = propertyPreference(prop, [...new Set(vals)], blockId);
    }
    // Explicit neighbour-derived properties (a fence gate's facing/in_wall,
    // for example) override the generic defaults before selecting a variant.
    if (wanted) {
      for (const [prop, value] of Object.entries(wanted)) {
        if (value != null) defaults[prop] = String(value);
      }
    }
    let bestKey = '';
    let bestScore = -Infinity;
    for (const [key, value] of entries) {
      if (!pickFirstWeighted(value)) continue;
      const score = scoreVariant(value, key, defaults);
      if (score > bestScore) { bestScore = score; bestKey = key; }
    }
    const picked = pickFirstWeighted(state.variants[bestKey]);
    const props = { ...defaults, ...parseVariantKey(bestKey) };
    return { models: picked ? [picked] : [], properties: props };
  }
  if (Array.isArray(state.multipart)) {
    const props = {};
    const allowedValues = new Map();
    const collectAllowed = (when) => {
      if (!when || typeof when !== 'object') return;
      for (const key of ['OR', 'AND']) {
        if (Array.isArray(when[key])) for (const item of when[key]) collectAllowed(item);
      }
      for (const [prop, test] of Object.entries(when)) {
        if (prop === 'OR' || prop === 'AND') continue;
        const allowed = String(test).split('|').map((item) => item.trim());
        if (!allowedValues.has(prop)) allowedValues.set(prop, new Set());
        const set = allowedValues.get(prop);
        for (const value of allowed) set.add(value);
      }
    };
    for (const part of state.multipart) collectAllowed(part.when);
    for (const [prop, set] of allowedValues) {
      const allowed = [...set];
      if (['north', 'east', 'south', 'west'].includes(prop)) {
        // Fences/panes/bars use true/false; walls use none/low/tall (only
        // low/tall appear in conditions). Absent connections mean false or
        // none, never a side arm on every face.
        if (allowed.includes('true') || allowed.includes('false')) props[prop] = 'false';
        else if (allowed.includes('none')) props[prop] = 'none';
        else props[prop] = 'none';
      } else if (prop === 'up') {
        props[prop] = allowed.includes('true') ? 'true' : (allowed.includes('false') ? 'false' : allowed[0]);
      } else {
        props[prop] = PREFERRED_VALUES[prop] != null && allowed.includes(PREFERRED_VALUES[prop])
          ? PREFERRED_VALUES[prop] : allowed[0];
      }
    }
    if (wanted) {
      for (const [prop, value] of Object.entries(wanted)) {
        if (value != null) props[prop] = String(value);
      }
    }
    const models = [];
    for (const part of state.multipart) {
      if (!evalWhen(part.when, props)) continue;
      const picked = pickFirstWeighted(part.apply);
      if (picked) models.push(picked);
    }
    return { models, properties: props };
  }
  return { models: [], properties: {} };
}

function loadModelChain(layers, ref, seen = new Set(), depth = 0) {
  if (!ref || depth > 24) return null;
  const key = normalizeModelRef(ref);
  if (!key || seen.has(key)) return null;
  seen.add(key);
  const raw = findLayerValue(layers, key, 'models');
  if (!raw || typeof raw !== 'object') return null;
  let parent = null;
  if (raw.parent) parent = loadModelChain(layers, raw.parent, seen, depth + 1);
  const textures = { ...(parent?.textures || {}), ...(raw.textures || {}) };
  const elements = Array.isArray(raw.elements) ? raw.elements : (parent?.elements || null);
  return {
    key,
    textures,
    elements,
    ambientocclusion: raw.ambientocclusion ?? parent?.ambientocclusion,
    render_type: raw.render_type ?? raw.renderType ?? parent?.render_type ?? parent?.renderType ?? null,
  };
}

function rotatePointAxis(p, origin, axis, degrees) {
  if (!degrees) return p;
  const a = degrees * DEG;
  const c = Math.cos(a);
  const s = Math.sin(a);
  const x = p[0] - origin[0];
  const y = p[1] - origin[1];
  const z = p[2] - origin[2];
  if (axis === 'x') return [origin[0] + x, origin[1] + y * c - z * s, origin[2] + y * s + z * c];
  if (axis === 'y') return [origin[0] + x * c + z * s, origin[1] + y, origin[2] - x * s + z * c];
  return [origin[0] + x * c - y * s, origin[1] + x * s + y * c, origin[2] + z];
}

function rotatePointMulti(p, origin, rotation) {
  const x = rotation.x ?? 0;
  const y = rotation.y ?? 0;
  const z = rotation.z ?? 0;
  if (!x && !y && !z) return p;
  let out = p;
  if (x) out = rotatePointAxis(out, origin, 'x', x);
  if (y) out = rotatePointAxis(out, origin, 'y', y);
  if (z) out = rotatePointAxis(out, origin, 'z', z);
  return out;
}

function applyModelRotationAt(p, rotation, origin) {
  const x = rotation?.x ?? 0;
  const y = rotation?.y ?? 0;
  const z = rotation?.z ?? 0;
  if (!x && !y && !z) return p;
  let out = p;
  // Reference uses Euler(-x,-y,z,"ZYX"): Rx(-x) first, then Ry(-y), then Rz(z).
  if (x) out = rotatePointAxis(out, origin, 'x', -x);
  if (y) out = rotatePointAxis(out, origin, 'y', -y);
  if (z) out = rotatePointAxis(out, origin, 'z', z);
  return out;
}

function applyModelRotation(p, rotation) {
  return applyModelRotationAt(p, rotation, [0.5, 0.5, 0.5]);
}

function rotateNormal(p, rotation) {
  // Normals are directions: rotating around the block centre would first
  // translate them and produce non-unit normals like [0, 0, 2] on 90-degree
  // variant rotations; keep the origin at zero.
  return applyModelRotationAt(p, rotation, [0, 0, 0]);
}

function elementRescale(rotation) {
  if (!rotation?.rescale) return null;
  let axis = rotation.axis;
  let angle = rotation.angle;
  if (angle == null) {
    for (const key of ['x', 'y', 'z']) {
      if (rotation[key]) { axis = key; angle = rotation[key]; break; }
    }
  }
  if (!angle) return null;
  const abs = Math.abs(angle);
  const factor = 1 / Math.cos((abs > 45 ? 90 - abs : abs) * DEG);
  return [axis === 'x' ? 1 : factor, axis === 'y' ? 1 : factor, axis === 'z' ? 1 : factor];
}

function applyElementRotation(point, rotation) {
  if (!rotation) return point;
  const origin = rotation.origin || [8, 8, 8];
  if (rotation.axis && rotation.angle != null) return rotatePointAxis(point, origin, rotation.axis, rotation.angle);
  return rotatePointMulti(point, origin, rotation);
}

function rotateElementNormal(normal, rotation) {
  if (!rotation) return normal;
  const origin = [0, 0, 0];
  if (rotation.axis && rotation.angle != null) return rotatePointAxis(normal, origin, rotation.axis, rotation.angle);
  return rotatePointMulti(normal, origin, rotation);
}

function defaultFaceUv(faceName, from, to) {
  const [fx, fy, fz] = from;
  const [tx, ty, tz] = to;
  switch (faceName) {
    case 'up': return [fx, fz, tx, tz];
    case 'down': return [fx, 16 - tz, tx, 16 - fz];
    case 'north': return [16 - tx, 16 - ty, 16 - fx, 16 - fy];
    case 'south': return [fx, 16 - ty, tx, 16 - fy];
    case 'east': return [16 - tz, 16 - ty, 16 - fz, 16 - fy];
    case 'west': return [fz, 16 - ty, tz, 16 - fy];
    default: return [0, 0, 16, 16];
  }
}

function setUvQuad(u1, v1, u2, v2, rotation) {
  if (rotation === 90) return [[u1, v2], [u1, v1], [u2, v2], [u2, v1]];
  if (rotation === 180) return [[u2, v2], [u1, v2], [u2, v1], [u1, v1]];
  if (rotation === 270) return [[u2, v1], [u2, v2], [u1, v1], [u1, v2]];
  return [[u1, v1], [u2, v1], [u1, v2], [u2, v2]];
}

function rotateUvQuad(quad, degrees) {
  if (!degrees) return quad;
  const rad = degrees * DEG;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return quad.map(([u, v]) => {
    const x = u - 8;
    const y = v - 8;
    return [8 + x * c - y * s, 8 + x * s + y * c];
  });
}

function applyUvLock(quad, faceName, rotation) {
  if (!rotation?.uvlock) return quad;
  let out = quad;
  let dir = faceName;
  const x = ((rotation.x ?? 0) % 360 + 360) % 360;
  const yRaw = rotation.y ?? 0;
  const zRaw = rotation.z ?? 0;
  if (x) {
    if (faceName === 'east') out = rotateUvQuad(out, rotation.x);
    else if (faceName === 'west') out = rotateUvQuad(out, -rotation.x);
    else if (faceName === 'north') out = rotateUvQuad(out, 180);
    else if (faceName === 'south') out = rotateUvQuad(out, x === 180 ? 180 : 0);
    else if (faceName === 'up') out = rotateUvQuad(out, x === 90 ? 180 : 0);
    else if (faceName === 'down') out = rotateUvQuad(out, x === 270 ? 180 : 0);
    for (let n = 0; n < x / 90; n++) dir = X_CYCLE[dir] || dir;
  }
  if (yRaw) {
    const y = ((yRaw % 360) + 360) % 360;
    for (let n = 0; n < y / 90; n++) dir = Y_CYCLE[dir] || dir;
    if (dir === 'up' || dir === 'down') {
      out = rotateUvQuad(out, ((dir === 'up') !== Boolean(x % 180)) ? yRaw : -yRaw);
    }
  }
  if (zRaw) {
    out = rotateUvQuad(out, dir === 'north' ? -zRaw : zRaw);
  }
  return out;
}

function buildBoxQuad(faceDef, from, to, face, elementRotation, modelEntry, chain, layers, blockId) {
  const W = to[0] - from[0];
  const H = to[1] - from[1];
  const D = to[2] - from[2];
  const dims = [W, H, D];
  const size = [dims[faceDef.u], dims[faceDef.v], dims[faceDef.w]];
  const center = [from[0] + W / 2, from[1] + H / 2, from[2] + D / 2];
  const scale = elementRescale(elementRotation);
  const points = [];
  for (let k = 0; k < 4; k++) {
    const local = [0, 0, 0];
    local[faceDef.u] = (k & 1 ? 1 : -1) * faceDef.udir * size[0] / 2;
    local[faceDef.v] = (k & 2 ? 1 : -1) * faceDef.vdir * size[1] / 2;
    local[faceDef.w] = faceDef.ds * size[2] / 2;
    let p = [center[0] + local[0], center[1] + local[1], center[2] + local[2]];
    if (scale) {
      p = [
        center[0] + (p[0] - center[0]) * scale[0],
        center[1] + (p[1] - center[1]) * scale[1],
        center[2] + (p[2] - center[2]) * scale[2],
      ];
    }
    p = applyElementRotation(p, elementRotation);
    p = [p[0] / 16, p[1] / 16, p[2] / 16];
    p = applyModelRotation(p, modelEntry);
    points.push(p);
  }
  let normal = FACE_NORMALS[faceDef.face].slice();
  normal = rotateElementNormal(normal, elementRotation);
  normal = rotateNormal(normal, modelEntry);
  const uvSource = Array.isArray(face.uv) ? face.uv : defaultFaceUv(faceDef.face, from, to);
  let uvQuad = setUvQuad(uvSource[0], uvSource[1], uvSource[2], uvSource[3], Number(face.rotation) || 0);
  uvQuad = applyUvLock(uvQuad, faceDef.face, modelEntry);
  // Layers are stored flipped vertically (v=0 is the image bottom); Java model
  // UVs use v=0 at the image top, so flip here once for every backend.
  const uvs = uvQuad.map(([u, v]) => [u / 16, 1 - v / 16]);
  const texture = face.texture ? resolveTextureRef(layers, chain.textures, face.texture) : null;
  if (!texture?.file) return null;
  let tint = null;
  if (face.tintindex != null && Number(face.tintindex) >= 0) {
    const tintHex = blockTintForId(blockId);
    if (tintHex) tint = hexChannels(tintHex);
  }
  return {
    face: FACE_NAMES[faceDef.face],
    positions: points,
    normal,
    uvs,
    textureRef: texture.file,
    textureKey: texture.key,
    tint,
  };
}

function fallbackCubeFaces(layers, blockId, chain, tint) {
  const resolve = (names) => {
    for (const key of names) {
      if (!chain.textures[key]) continue;
      const resolved = resolveTextureRef(layers, chain.textures, chain.textures[key]);
      if (resolved?.file) return resolved;
    }
    return null;
  };
  const all = resolve(['all', 'particle']);
  const side = resolve(['side', 'front', 'north', 'south']);
  const top = resolve(['top', 'end', 'up']) || all || side;
  const bottom = resolve(['bottom', 'end', 'down']) || all || side;
  const faceRefs = {
    top: top || resolve([...Object.keys(chain.textures)]),
    bottom: bottom || top || side,
    front: resolve(['front', 'side']) || side || all || top,
    back: resolve(['back', 'side']) || side || all || top,
    left: resolve(['left', 'side']) || side || all || top,
    right: resolve(['right', 'side']) || side || all || top,
  };
  const cubeFaces = {};
  let count = 0;
  // Water's grayscale animated strip is multiplied by Minecraft's fixed water
  // tint, exactly as the Java renderer does for the water layer. Without this
  // the fallback cube painted raw gray because the model has no tintindex face.
  const bare = String(blockId || '').replace(/^[^:]+:/, '').toLowerCase();
  const waterTint = (bare === 'water' || bare === 'flowing_water' || bare === 'bubble_column')
    ? hexChannels(blockTintForId(bare) || '#3f76e4') : null;
  for (const [face, value] of Object.entries(faceRefs)) {
    if (!value) { cubeFaces[face] = null; continue; }
    cubeFaces[face] = { textureRef: value.file, textureKey: value.key, tint: waterTint };
    count += 1;
  }
  if (!count && all) {
    for (const face of ['top', 'bottom', 'front', 'back', 'left', 'right']) {
      cubeFaces[face] = { textureRef: all.file, textureKey: all.key, tint: waterTint };
    }
  }
  return cubeFaces;
}

function sameFullUv(face) {
  if (!face.uv) return true;
  const uv = Array.isArray(face.uv) ? face.uv : [face.uv[0], face.uv[1], face.uv[2], face.uv[3]];
  return uv.length === 4 && uv[0] === 0 && uv[1] === 0 && uv[2] === 16 && uv[3] === 16
    && !(face.rotation);
}


function syntheticBedElements() {
  // The standard bed is a two-block structure (foot -16..0, head 0..16). Keep
  // its full length in the model: the anchor cell holds the head half and the
  // foot extends one cell toward -Z, so the result reads as a two-block bed
  // instead of a 1:1 compressed slab.
  const face = (uv, rotation) => ({ uv, texture: '#bed', ...(rotation ? { rotation } : {}) });
  const z = (value) => value;
  return [
    {
      from: [13, 0, z(13)], to: [16, 3, z(16)],
      faces: {
        north: face([14, 2.25, 14.75, 3]),
        east: face([13.25, 2.25, 14, 3]),
        south: face([12.5, 2.25, 13.25, 3]),
        west: face([14.75, 2.25, 15.5, 3]),
        up: face([14, 2.25, 13.25, 1.5], 90),
        down: face([14.75, 1.5, 14, 2.25], 270),
      },
    },
    {
      from: [0, 0, z(13)], to: [3, 3, z(16)],
      faces: {
        north: face([14.75, 5.25, 15.5, 6]),
        east: face([14, 5.25, 14.75, 6]),
        south: face([13.25, 5.25, 14, 6]),
        west: face([12.5, 5.25, 13.25, 6]),
        up: face([14, 5.25, 13.25, 4.5], 180),
        down: face([14.75, 4.5, 14, 5.25], 180),
      },
    },
    {
      from: [0, 3, z(0)], to: [16, 9, z(16)],
      faces: {
        north: face([9.5, 0, 5.5, 1.5], 180),
        east: face([0, 1.5, 1.5, 5.5], 270),
        south: face([5.5, 1.5, 1.5, 0]),
        west: face([5.5, 1.5, 7, 5.5], 90),
        up: face([1.5, 1.5, 5.5, 5.5], 180),
        down: face([7, 1.5, 11, 5.5]),
      },
    },
    {
      from: [13, 0, z(-16)], to: [16, 3, z(-13)],
      faces: {
        north: face([13.25, 0.75, 14, 1.5]),
        east: face([12.5, 0.75, 13.25, 1.5]),
        south: face([14.75, 0.75, 15.5, 1.5]),
        west: face([14, 0.75, 14.75, 1.5]),
        up: face([14, 0.75, 13.25, 0]),
        down: face([14.75, 0, 14, 0.75]),
      },
    },
    {
      from: [0, 0, z(-16)], to: [3, 3, z(-13)],
      faces: {
        north: face([12.5, 3.75, 13.25, 4.5]),
        east: face([14.75, 3.75, 15.5, 4.5]),
        south: face([14, 3.75, 14.75, 4.5]),
        west: face([13.25, 3.75, 14, 4.5]),
        up: face([14, 3.75, 13.25, 3], 270),
        down: face([14.75, 3, 14, 3.75], 90),
      },
    },
    {
      from: [0, 3, z(-16)], to: [16, 9, z(0)],
      faces: {
        north: face([9.5, 5.5, 5.5, 7], 180),
        east: face([0, 7, 1.5, 11], 270),
        south: face([5.5, 7, 1.5, 5.5]),
        west: face([5.5, 7, 7, 11], 90),
        up: face([1.5, 7, 5.5, 11], 180),
        down: face([7, 7, 11, 11]),
      },
    },
  ];
}

function syntheticBedBlockElements() {
  const face = (uv, texture, rotation) => ({ uv, texture, ...(rotation ? { rotation } : {}) });
  const sideUv = [0, 7, 16, 16];
  return [
    {
      from: [0, 0, 8], to: [16, 9, 16],
      faces: {
        up: face([0, 0, 16, 16], '#feet_top'),
        down: face(sideUv, '#feet_side'),
        east: face(sideUv, '#feet_side'),
        west: face(sideUv, '#feet_side'),
        south: face(sideUv, '#feet_end'),
      },
    },
    {
      from: [0, 0, 0], to: [16, 9, 8],
      faces: {
        up: face([0, 0, 16, 16], '#head_top'),
        down: face(sideUv, '#head_side'),
        east: face(sideUv, '#head_side'),
        west: face(sideUv, '#head_side'),
        north: face(sideUv, '#head_end'),
      },
    },
  ];
}

const BED_COLOURS = new Set([
  'white', 'orange', 'magenta', 'light_blue', 'yellow', 'lime', 'pink', 'gray',
  'light_gray', 'cyan', 'purple', 'blue', 'brown', 'green', 'red', 'black',
]);

function bedColour(blockId) {
  const bare = String(blockId || '').replace(/^[^:]+:/, '');
  if (bare === 'bed') return 'red';
  const match = /^(.+?)_bed$/.exec(bare);
  return match && BED_COLOURS.has(match[1]) ? match[1] : 'red';
}

function isBedBlock(blockId) {
  const bare = String(blockId || '').replace(/^[^:]+:/, '');
  return bare === 'bed' || bare.endsWith('_bed');
}

function chestTextureKey(blockId) {
  const bare = String(blockId || '').replace(/^[^:]+:/, '');
  if (bare === 'trapped_chest') return 'minecraft:entity/chest/trapped';
  if (bare === 'ender_chest') return 'minecraft:entity/chest/ender';
  return 'minecraft:entity/chest/normal';
}

function isChestBlock(blockId) {
  const bare = String(blockId || '').replace(/^[^:]+:/, '');
  return bare === 'chest' || bare === 'trapped_chest' || bare === 'ender_chest';
}

/**
 * Chest geometry for the 64x64 entity chest atlas. The vanilla block model is
 * only a particle placeholder; these boxes and UV rectangles follow the
 * standard chest unwrap (body, lid and latch), with the atlas sampled through
 * the same normalised UV path as block textures. The values are geometry, not
 * copied code; see app/voxel-blocks/base/NOTICE.md for the reference notes.
 */
function syntheticChestElements() {
  const face = (uv, texture = '#chest') => ({ uv, texture });
  return [
    {
      // Body ends at the lid seam. The reference chest boxes overlap one
      // pixel (0..10 and 9..14) and the chest renderer resolves that with its
      // own part transform; a single merged mesh with coplanar faces z-fights
      // across the seam (the ender chest's dark body vs green lid made the
      // speckling obvious). Store an exact seam and drop the hidden body top.
      from: [1, 0, 1], to: [15, 9, 15],
      faces: {
        north: face([14, 10.75, 10.5, 8.25]),
        east: face([3.5, 10.75, 0, 8.25]),
        south: face([7, 10.75, 3.5, 8.25]),
        west: face([10.5, 10.75, 7, 8.25]),
        down: face([7, 8.25, 3.5, 4.75]),
      },
    },
    {
      from: [1, 9, 1], to: [15, 14, 15],
      faces: {
        north: face([14, 4.75, 10.5, 3.5]),
        east: face([3.5, 4.75, 0, 3.5]),
        south: face([7, 4.75, 3.5, 3.5]),
        west: face([10.5, 4.75, 7, 3.5]),
        up: face([10.5, 0, 7, 3.5]),
      },
    },
    {
      from: [7, 7, 0], to: [9, 11, 1],
      faces: {
        north: face([1.5, 1.25, 1, 0.25]),
        east: face([0.25, 1.25, 0, 0.25]),
        west: face([1, 1.25, 0.75, 0.25]),
        up: face([1.25, 0, 0.75, 0.25]),
        down: face([0.75, 0.25, 0.25, 0]),
      },
    },
  ];
}

function isBellBlock(blockId) {
  return String(blockId || '').replace(/^[^:]+:/, '') === 'bell';
}

// The vanilla bell block model contains only the supporting bar/posts; the
// bell itself is rendered by its block-entity model. Add a compact bell body
// between the frame posts so a voxel bell reads as a bell, not an empty frame.
function syntheticBellElements() {
  const side = [0, 0, 8, 7];
  const rim = [0, 7, 8, 9];
  return [
    {
      from: [6, 9, 6], to: [10, 13, 10],
      faces: {
        north: { uv: side, texture: '#bell_side' },
        south: { uv: side, texture: '#bell_side' },
        east: { uv: side, texture: '#bell_side' },
        west: { uv: side, texture: '#bell_side' },
        up: { uv: [0, 0, 8, 8], texture: '#bell_top' },
        down: { uv: [0, 0, 8, 8], texture: '#bell_bottom' },
      },
    },
    {
      from: [5, 5, 5], to: [11, 9, 11],
      faces: {
        north: { uv: rim, texture: '#bell_side' },
        south: { uv: rim, texture: '#bell_side' },
        east: { uv: rim, texture: '#bell_side' },
        west: { uv: rim, texture: '#bell_side' },
        up: { uv: [0, 0, 8, 8], texture: '#bell_top' },
        down: { uv: [0, 0, 8, 8], texture: '#bell_bottom' },
      },
    },
    {
      from: [7.25, 3.5, 7.25], to: [8.75, 5, 8.75],
      faces: {
        north: { uv: [0, 0, 8, 8], texture: '#bell_bottom' },
        south: { uv: [0, 0, 8, 8], texture: '#bell_bottom' },
        east: { uv: [0, 0, 8, 8], texture: '#bell_bottom' },
        west: { uv: [0, 0, 8, 8], texture: '#bell_bottom' },
        up: { uv: [0, 0, 8, 8], texture: '#bell_top' },
        down: { uv: [0, 0, 8, 8], texture: '#bell_bottom' },
      },
    },
  ];
}

function signKindAndWood(blockId) {
  const bare = String(blockId || '').replace(/^[^:]+:/, '');
  let kind = 'standing';
  let wood = bare;
  if (wood.endsWith('_wall_hanging_sign')) { kind = 'wall_hanging'; wood = wood.slice(0, -'_wall_hanging_sign'.length); }
  else if (wood.endsWith('_hanging_sign')) { kind = 'hanging'; wood = wood.slice(0, -'_hanging_sign'.length); }
  else if (wood.endsWith('_wall_sign')) { kind = 'wall'; wood = wood.slice(0, -'_wall_sign'.length); }
  else if (wood.endsWith('_sign')) { kind = 'standing'; wood = wood.slice(0, -'_sign'.length); }
  else return null;
  if (!wood) return null;
  return { kind, wood };
}

function isSignBlock(blockId) {
  return signKindAndWood(blockId) !== null;
}

/**
 * Signs are block entities with no elements in the vanilla block model. Build
 * the board/post silhouette with the matching wood planks texture so a placed
 * sign is oriented and readable as a sign instead of a solid cube.
 */
function syntheticSignElements(kind) {
  const planks = (uv = [0, 0, 16, 16]) => ({ uv, texture: '#planks' });
  const allFaces = (uv) => ({
    north: planks(uv), south: planks(uv), east: planks(uv), west: planks(uv),
    up: planks(uv), down: planks(uv),
  });
  if (kind === 'hanging' || kind === 'wall_hanging') {
    const z = kind === 'wall_hanging' ? [14, 16] : [7, 9];
    return [
      {
        from: [1, 4, z[0]], to: [15, 12, z[1]],
        faces: allFaces([0, 0, 16, 16]),
      },
      {
        from: [3, 12, z[0]], to: [4, 16, z[1]],
        faces: allFaces([0, 0, 16, 16]),
      },
      {
        from: [12, 12, z[0]], to: [13, 16, z[1]],
        faces: allFaces([0, 0, 16, 16]),
      },
    ];
  }
  if (kind === 'wall') {
    return [{
      from: [1, 4, 14], to: [15, 12, 16],
      faces: allFaces([0, 0, 16, 16]),
    }];
  }
  return [
    {
      from: [1, 6, 7], to: [15, 14, 9],
      faces: allFaces([0, 0, 16, 16]),
    },
    {
      from: [7, 0, 7], to: [9, 10, 9],
      faces: allFaces([0, 0, 16, 16]),
    },
  ];
}

const BANNER_COLOURS = new Set([
  'white', 'orange', 'magenta', 'light_blue', 'yellow', 'lime', 'pink', 'gray',
  'light_gray', 'cyan', 'purple', 'blue', 'brown', 'green', 'red', 'black',
]);

function bannerKindAndColour(blockId) {
  const bare = String(blockId || '').replace(/^[^:]+:/, '');
  const match = /^(.+?)_(wall_)?banner$/.exec(bare);
  if (!match || !BANNER_COLOURS.has(match[1])) return null;
  return { colour: match[1], wall: Boolean(match[2]) };
}

/** Standing/wall banners are block entities too; give them a cloth and pole. */
function syntheticBannerElements(wall) {
  const wool = (uv = [0, 0, 16, 16]) => ({ uv, texture: '#cloth' });
  const faces = (uv) => ({
    north: wool(uv), south: wool(uv), east: wool(uv), west: wool(uv),
    up: wool(uv), down: wool(uv),
  });
  if (wall) {
    return [
      { from: [1, 2, 14.5], to: [15, 14, 15.5], faces: faces([0, 0, 16, 16]) },
      { from: [1, 14, 14], to: [15, 15, 16], faces: faces([0, 0, 16, 16]) },
    ];
  }
  return [
    { from: [1, 2, 7.5], to: [15, 14, 8.5], faces: faces([0, 0, 16, 16]) },
    { from: [1, 14, 7], to: [15, 15.5, 9], faces: faces([0, 0, 16, 16]) },
    { from: [6, 0, 7], to: [10, 2, 9], faces: faces([0, 0, 16, 16]) },
  ];
}

function syntheticConduitElements() {
  return [{
    from: [5, 5, 5], to: [11, 11, 11],
    faces: Object.fromEntries(['north', 'south', 'east', 'west', 'up', 'down']
      .map((face) => [face, { uv: [0, 0, 16, 16], texture: '#conduit' }])),
  }];
}

const HEAD_SKINS = {
  skeleton_skull: { texture: 'minecraft:entity/skeleton/skeleton', legacy: true, fallback: 'minecraft:block/bone_block_side' },
  skeleton_wall_skull: { texture: 'minecraft:entity/skeleton/skeleton', legacy: true, fallback: 'minecraft:block/bone_block_side' },
  wither_skeleton_skull: { texture: 'minecraft:entity/skeleton/wither_skeleton', legacy: true, fallback: 'minecraft:block/coal_block' },
  wither_skeleton_wall_skull: { texture: 'minecraft:entity/skeleton/wither_skeleton', legacy: true, fallback: 'minecraft:block/coal_block' },
  zombie_head: { texture: 'minecraft:entity/zombie/zombie', legacy: false, fallback: 'minecraft:block/green_terracotta' },
  zombie_wall_head: { texture: 'minecraft:entity/zombie/zombie', legacy: false, fallback: 'minecraft:block/green_terracotta' },
  player_head: { texture: 'minecraft:entity/steve', legacy: false, fallback: 'minecraft:block/clay' },
  player_wall_head: { texture: 'minecraft:entity/steve', legacy: false, fallback: 'minecraft:block/clay' },
  creeper_head: { texture: 'minecraft:entity/creeper/creeper', legacy: true, fallback: 'minecraft:block/lime_terracotta' },
  creeper_wall_head: { texture: 'minecraft:entity/creeper/creeper', legacy: true, fallback: 'minecraft:block/lime_terracotta' },
  dragon_head: { texture: null, legacy: false, fallback: 'minecraft:block/black_terracotta' },
  dragon_wall_head: { texture: null, legacy: false, fallback: 'minecraft:block/black_terracotta' },
  piglin_head: { texture: null, legacy: false, fallback: 'minecraft:block/pink_terracotta' },
  piglin_wall_head: { texture: null, legacy: false, fallback: 'minecraft:block/pink_terracotta' },
};

function isHeadBlock(blockId) {
  return Boolean(HEAD_SKINS[String(blockId || '').replace(/^[^:]+:/, '')]);
}

// Skull/head blocks render a small 8x8x8 head through their entity skin. Use
// the standard 64x32 or 64x64 skin head faces so the face texture points at
// the viewer instead of showing a full soul-sand cube.
function syntheticHeadElements(legacy, wall) {
  const ys = legacy ? 2 : 1;
  const rect = (x0, y0, x1, y1) => [x0 / 4, y0 / 4 * ys, x1 / 4, y1 / 4 * ys];
  const face = (uv) => ({ uv, texture: '#head' });
  const faces = {
    north: face(rect(8, 8, 16, 16)),
    east: face(rect(0, 8, 8, 16)),
    south: face(rect(24, 8, 32, 16)),
    west: face(rect(16, 8, 24, 16)),
    up: face(rect(8, 0, 16, 8)),
    down: face(rect(16, 0, 24, 8)),
  };
  return [{
    from: wall ? [4, 4, 10] : [4, 0, 4],
    to: wall ? [12, 12, 16] : [12, 8, 12],
    faces,
  }];
}

function syntheticPotElements() {
  const face = (uv = [0, 0, 16, 16]) => ({ uv, texture: '#pot' });
  const faces = () => ({
    north: face(), south: face(), east: face(), west: face(), up: face(), down: face(),
  });
  return [
    { from: [2, 0, 2], to: [14, 13, 14], faces: faces() },
    { from: [5, 13, 5], to: [11, 16, 11], faces: faces() },
  ];
}

function layerHasTexture(layers, key) {
  return Boolean(findLayerValue(layers, key, 'textures'));
}

function withSyntheticBlockEntityGeometry(layers, blockId, chain) {
  const hasElements = Array.isArray(chain.elements) && chain.elements.length > 0;
  if (isBedBlock(blockId) && !hasElements) {
    const colourKey = `minecraft:entity/bed/${bedColour(blockId)}`;
    if (layerHasTexture(layers, colourKey)) {
      return {
        ...chain,
        textures: { ...chain.textures, bed: colourKey },
        elements: syntheticBedElements(),
      };
    }
    return {
      ...chain,
      textures: {
        ...chain.textures,
        head_top: 'minecraft:block/bed_head_top',
        head_side: 'minecraft:block/bed_head_side',
        head_end: 'minecraft:block/bed_head_end',
        feet_top: 'minecraft:block/bed_feet_top',
        feet_side: 'minecraft:block/bed_feet_side',
        feet_end: 'minecraft:block/bed_feet_end',
      },
      elements: syntheticBedBlockElements(),
    };
  }
  if (isChestBlock(blockId) && !hasElements) {
    const chestKey = chestTextureKey(blockId);
    if (layerHasTexture(layers, chestKey)) {
      return {
        ...chain,
        textures: { ...chain.textures, chest: chestKey },
        elements: syntheticChestElements(),
      };
    }
    return chain;
  }
  if (isBellBlock(blockId) && hasElements
    && layerHasTexture(layers, 'minecraft:block/bell_side')
    && layerHasTexture(layers, 'minecraft:block/bell_top')
    && layerHasTexture(layers, 'minecraft:block/bell_bottom')) {
    return {
      ...chain,
      textures: {
        ...chain.textures,
        bell_side: 'minecraft:block/bell_side',
        bell_top: 'minecraft:block/bell_top',
        bell_bottom: 'minecraft:block/bell_bottom',
      },
      elements: [...chain.elements, ...syntheticBellElements()],
    };
  }
  const sign = signKindAndWood(blockId);
  if (sign && !hasElements) {
    const planksKey = `minecraft:block/${sign.wood}_planks`;
    if (layerHasTexture(layers, planksKey)) {
      return {
        ...chain,
        textures: { ...chain.textures, planks: planksKey },
        elements: syntheticSignElements(sign.kind),
      };
    }
  }
  const banner = bannerKindAndColour(blockId);
  if (banner && !hasElements) {
    const clothKey = `minecraft:block/${banner.colour}_wool`;
    if (layerHasTexture(layers, clothKey)) {
      return {
        ...chain,
        textures: { ...chain.textures, cloth: clothKey },
        elements: syntheticBannerElements(banner.wall),
      };
    }
  }
  if (String(blockId || '').replace(/^[^:]+:/, '') === 'conduit' && !hasElements
    && layerHasTexture(layers, 'minecraft:block/conduit')) {
    return {
      ...chain,
      textures: { ...chain.textures, conduit: 'minecraft:block/conduit' },
      elements: syntheticConduitElements(),
    };
  }
  const bare = String(blockId || '').replace(/^[^:]+:/, '');
  if (bare === 'decorated_pot' && !hasElements && layerHasTexture(layers, 'minecraft:block/terracotta')) {
    return {
      ...chain,
      textures: { ...chain.textures, pot: 'minecraft:block/terracotta' },
      elements: syntheticPotElements(),
    };
  }
  const headSkin = HEAD_SKINS[bare];
  if (headSkin && !hasElements) {
    const textureKey = headSkin.texture && layerHasTexture(layers, headSkin.texture)
      ? headSkin.texture
      : (layerHasTexture(layers, headSkin.fallback) ? headSkin.fallback : null);
    if (textureKey) {
      return {
        ...chain,
        textures: { ...chain.textures, head: textureKey },
        elements: syntheticHeadElements(headSkin.legacy, /_wall_/.test(bare)),
      };
    }
  }
  return chain;
}


const MODEL_QUAD_OUTLINE_EDGES = [[0, 1], [0, 2], [3, 1], [2, 3]];

function modelPointKey(point) {
  return `${Math.round((point?.[0] || 0) * 2000)},${Math.round((point?.[1] || 0) * 2000)},${Math.round((point?.[2] || 0) * 2000)}`;
}

function modelEdgeKey(a, b) {
  const ka = modelPointKey(a);
  const kb = modelPointKey(b);
  return ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
}

function modelQuadIsFire(quad) {
  const file = String(quad?.textureRef || '').split('/').pop() || '';
  return /(?:^|_)(?:soul_)?fire(?:_\d+)?\.png$/i.test(file);
}

// Split coplanar model quads at one another's edge coordinates so a large
// element face (the lower stair slab side, y 0..0.5, z 0..1) shares exact
// edges with the overlapping upper step face (y 0.5..1, z 0..0.5). Without
// the split, the shared seam only covers part of the large quad's edge and the
// whole edge stays outlined as a horizontal line through the middle of the
// stair's flush side. Axis-aligned boxes keep the 2x2 corner order
// (p0, p1, p2, p3) where p1 is +U and p2 is +V, so splitting is bilinear in
// position and UV.
function splitCoplanarModelQuads(quads) {
  if (!Array.isArray(quads) || quads.length < 2) return quads;
  const groups = new Map();
  for (let i = 0; i < quads.length; i++) {
    const quad = quads[i];
    const points = quad?.positions;
    if (!quad || points?.length !== 4) continue;
    const normal = quad.normal || [0, 0, 0];
    const axis = Math.abs(normal[0]) >= Math.abs(normal[1]) && Math.abs(normal[0]) >= Math.abs(normal[2])
      ? 0 : (Math.abs(normal[1]) >= Math.abs(normal[2]) ? 1 : 2);
    if (Math.abs(normal[axis]) < 0.5) continue;
    if (!points.every((point) => Math.abs(point[axis] - points[0][axis]) < 1e-4)) continue;
    const key = `${axis}:${Math.round(points[0][axis] * 2000)}`;
    let group = groups.get(key);
    if (!group) {
      group = { axis, tangent: [0, 1, 2].filter((item) => item !== axis), quads: [] };
      groups.set(key, group);
    }
    group.quads.push(i);
  }
  let changed = false;
  const out = [];
  const handled = new Set();
  for (const group of groups.values()) {
    if (group.quads.length < 2) continue;
    const [axisA, axisB] = group.tangent;
    const cutA = new Set();
    const cutB = new Set();
    for (const index of group.quads) {
      const points = quads[index].positions;
      let minA = Infinity;
      let maxA = -Infinity;
      let minB = Infinity;
      let maxB = -Infinity;
      for (const point of points) {
        minA = Math.min(minA, point[axisA]); maxA = Math.max(maxA, point[axisA]);
        minB = Math.min(minB, point[axisB]); maxB = Math.max(maxB, point[axisB]);
      }
      cutA.add(Math.round(minA * 1e4) / 1e4);
      cutA.add(Math.round(maxA * 1e4) / 1e4);
      cutB.add(Math.round(minB * 1e4) / 1e4);
      cutB.add(Math.round(maxB * 1e4) / 1e4);
    }
    for (const index of group.quads) {
      const quad = quads[index];
      const points = quad.positions;
      const p0 = points[0];
      const p1 = points[1];
      const p2 = points[2];
      const uAxis = Math.abs(p1[axisA] - p0[axisA]) > Math.abs(p1[axisB] - p0[axisB]) ? axisA : axisB;
      const vAxis = uAxis === axisA ? axisB : axisA;
      const u0 = p0[uAxis];
      const u1 = p1[uAxis];
      const v0 = p0[vAxis];
      const v1 = p2[vAxis];
      if (Math.abs(u1 - u0) < 1e-5 || Math.abs(v1 - v0) < 1e-5) continue;
      const minU = Math.min(u0, u1);
      const maxU = Math.max(u0, u1);
      const minV = Math.min(v0, v1);
      const maxV = Math.max(v0, v1);
      const cutsU = uAxis === axisA ? cutA : cutB;
      const cutsV = vAxis === axisA ? cutA : cutB;
      const us = [minU, ...[...cutsU].filter((value) => value > minU + 1e-4 && value < maxU - 1e-4).sort((a, b) => a - b), maxU];
      const vs = [minV, ...[...cutsV].filter((value) => value > minV + 1e-4 && value < maxV - 1e-4).sort((a, b) => a - b), maxV];
      if (us.length <= 2 && vs.length <= 2) continue;
      const uvs = quad.uvs || [[0, 0], [1, 0], [0, 1], [1, 1]];
      const pointAt = (u, v) => {
        const tu = (u - u0) / (u1 - u0);
        const tv = (v - v0) / (v1 - v0);
        const point = [0, 1, 2].map((axis) => p0[axis] + (p1[axis] - p0[axis]) * tu + (p2[axis] - p0[axis]) * tv);
        const uv = [0, 1].map((component) => (
          (uvs[0][component] * (1 - tu) + uvs[1][component] * tu) * (1 - tv)
          + (uvs[2][component] * (1 - tu) + uvs[3][component] * tu) * tv
        ));
        return { point, uv };
      };
      for (let ui = 0; ui < us.length - 1; ui++) {
        for (let vi = 0; vi < vs.length - 1; vi++) {
          const corners = [
            pointAt(us[ui], vs[vi]),
            pointAt(us[ui + 1], vs[vi]),
            pointAt(us[ui], vs[vi + 1]),
            pointAt(us[ui + 1], vs[vi + 1]),
          ];
          out.push({
            ...quad,
            positions: corners.map((entry) => entry.point),
            uvs: corners.map((entry) => entry.uv),
          });
        }
      }
      changed = true;
      handled.add(index);
    }
    if (!handled.size) continue;
  }
  if (!changed) return quads;
  for (let i = 0; i < quads.length; i++) if (!handled.has(i)) out.push(quads[i]);
  return out;
}

// Compile-time outline metadata for arbitrary block models. The fragment
// shader outlines quad perimeters, which turns every box element and every
// adjacent grass/glazed cube into a rectangle grid. Store which edges are
// coplanar element seams (suppressed) and which lie on a cell boundary (so
// the mesher can test whether the neighbouring block continues the plane).
function blockModelNeedsDoubleSiding(blockId) {
  const bare = String(blockId || '').replace(/^[^:]+:/, '').toLowerCase();
  return /^(short_grass|tall_grass|fern|large_fern|dead_bush|.*_tulip|dandelion|poppy|.*_flower|.*_sapling|.*_leaves|vine|glow_lichen|hanging_roots|.*_coral|.*_coral_fan|.*_amethyst_cluster|.*_bud|small_dripleaf|big_dripleaf|.*_rail|torch|wall_torch|soul_torch|soul_wall_torch|redstone_torch|redstone_wall_torch|ladder|glass_pane|.*_stained_glass_pane|iron_bars|.*_sign|.*_hanging_sign|.*_banner|.*_door|.*_trapdoor|.*_button|lever|tripwire|.*_pressure_plate|.*_carpet|lily_pad|.*_candle|campfire|soul_campfire)$/.test(bare);
}

function modelHasOpposingCoplanarQuads(quads) {
  const byCorners = new Map();
  for (const quad of quads) {
    if (!quad?.positions || quad.positions.length !== 4) continue;
    const key = quad.positions.map(modelPointKey).sort().join('|');
    const normal = quad.normal || [0, 0, 0];
    let list = byCorners.get(key);
    if (!list) { list = []; byCorners.set(key, list); }
    for (const other of list) {
      if (normal[0] * other[0] + normal[1] * other[1] + normal[2] * other[2] < -0.9) return true;
    }
    list.push(normal);
  }
  return false;
}

function decorateModelQuads(quads) {
  if (!Array.isArray(quads) || !quads.length) return quads;
  const split = splitCoplanarModelQuads(quads);
  if (split !== quads) {
    quads.length = 0;
    quads.push(...split);
  }
  const normals = quads.map((quad) => quad?.normal || [0, 0, 0]);
  const points = quads.map((quad) => quad?.positions || []);
  const seenGeometry = new Map();
  const overlayBase = new Map();
  const active = [];
  for (let i = 0; i < quads.length; i++) {
    const quad = quads[i];
    if (!quad || points[i].length !== 4) continue;
    if (modelQuadIsFire(quad)) {
      quad.noOutline = true;
      continue;
    }
    const normalKey = normals[i].map((value) => Math.round(value * 1000)).join(',');
    const cornerKey = points[i].map(modelPointKey).sort().join('|');
    const geometryKey = `${cornerKey}|${normalKey}`;
    if (seenGeometry.has(geometryKey)) {
      // Overlay faces (grass side overlay, etc.) reuse the base cube quad's
      // exact corners and normal. They still need the same cell outline mask:
      // the overlay is drawn after the base quad, and transparent texels are
      // discarded before the outline pass, so marking it noOutline made its
      // green fringe paint over the base face's edge line. Keep the outline
      // (copying the base suppression bits) but do not let the overlay join
      // the coplanar active set, where it would suppress the base's outline.
      overlayBase.set(i, seenGeometry.get(geometryKey));
      continue;
    }
    seenGeometry.set(geometryKey, i);
    active.push(i);
  }
  const edgeMap = new Map();
  const suppress = new Map();
  for (const index of active) {
    const normal = normals[index];
    const corners = points[index];
    for (let edge = 0; edge < 4; edge++) {
      const [aIndex, bIndex] = MODEL_QUAD_OUTLINE_EDGES[edge];
      const key = modelEdgeKey(corners[aIndex], corners[bIndex]);
      const list = edgeMap.get(key) || [];
      for (const other of list) {
        const otherNormal = normals[other.index];
        const dot = normal[0] * otherNormal[0] + normal[1] * otherNormal[1] + normal[2] * otherNormal[2];
        if (Math.abs(dot) < 0.999) continue;
        const dx = corners[0][0] - points[other.index][0][0];
        const dy = corners[0][1] - points[other.index][0][1];
        const dz = corners[0][2] - points[other.index][0][2];
        if (Math.abs(normal[0] * dx + normal[1] * dy + normal[2] * dz) > 1e-4) continue;
        suppress.set(index, (suppress.get(index) || 0) | (1 << edge));
        suppress.set(other.index, (suppress.get(other.index) || 0) | (1 << other.edge));
      }
      list.push({ index, edge });
      edgeMap.set(key, list);
    }
  }
  for (let i = 0; i < quads.length; i++) {
    const quad = quads[i];
    if (!quad) continue;
    const overlayIndex = overlayBase.get(i);
    quad.outlineSuppress = overlayIndex != null
      ? (suppress.get(overlayIndex) || 0)
      : (suppress.get(i) || 0);
    if (quad.noOutline) continue;
    const normal = normals[i];
    const corners = points[i];
    const axis = Math.abs(normal[0]) >= Math.abs(normal[1]) && Math.abs(normal[0]) >= Math.abs(normal[2])
      ? 0 : (Math.abs(normal[1]) >= Math.abs(normal[2]) ? 1 : 2);
    if (Math.abs(normal[axis]) < 0.5) { quad.outlineSuppress = 15; continue; }
    let multiCell = false;
    for (const corner of corners) {
      for (const value of corner) {
        if (value < -1e-4 || value > 1 + 1e-4) { multiCell = true; break; }
      }
      if (multiCell) break;
    }
    if (multiCell) {
      quad.edgeBounds = [null, null, null, null];
      continue;
    }
    const tangentAxes = [0, 1, 2].filter((item) => item !== axis);
    const bounds = [];
    for (let edge = 0; edge < 4; edge++) {
      const [aIndex, bIndex] = MODEL_QUAD_OUTLINE_EDGES[edge];
      const a = corners[aIndex];
      const b = corners[bIndex];
      const fixedAxis = tangentAxes.find((item) => Math.abs(a[item] - b[item]) < 1e-4);
      if (fixedAxis == null) { bounds.push(null); continue; }
      const fixed = a[fixedAxis];
      if (Math.abs(fixed) < 1e-4) bounds.push([fixedAxis, -1]);
      else if (Math.abs(fixed - 1) < 1e-4) bounds.push([fixedAxis, 1]);
      else bounds.push(null);
    }
    quad.edgeBounds = bounds;
  }
  return quads;
}

function modelHasFullCubeGeometry(quads) {
  if (!Array.isArray(quads) || !quads.length) return false;
  const sides = [
    [0, 1, 1], [0, -1, 0],
    [1, 1, 1], [1, -1, 0],
    [2, 1, 1], [2, -1, 0],
  ];
  for (const [axis, sign, boundary] of sides) {
    const tangent = [0, 1, 2].filter((item) => item !== axis);
    const found = quads.some((quad) => {
      const normal = quad?.normal || [0, 0, 0];
      const other = tangent.some((item) => Math.abs(normal[item]) > 0.5);
      if (other || normal[axis] * sign < 0.5) return false;
      const corners = quad?.positions || [];
      if (corners.length !== 4) return false;
      if (!corners.every((corner) => Math.abs(corner[axis] - boundary) < 1e-4)) return false;
      const min = [Infinity, Infinity];
      const max = [-Infinity, -Infinity];
      for (const corner of corners) {
        for (let t = 0; t < 2; t++) {
          const value = corner[tangent[t]];
          if (value < min[t]) min[t] = value;
          if (value > max[t]) max[t] = value;
        }
      }
      return Math.abs(min[0]) < 1e-4 && Math.abs(max[0] - 1) < 1e-4
        && Math.abs(min[1]) < 1e-4 && Math.abs(max[1] - 1) < 1e-4;
    });
    if (!found) return false;
  }
  return true;
}

function compileSingleModel(layers, blockId, modelEntry, chain) {
  const elements = chain.elements;
  const modelRotation = {
    x: Number(modelEntry.x) || 0,
    y: Number(modelEntry.y) || 0,
    z: Number(modelEntry.z) || 0,
    uvlock: Boolean(modelEntry.uvlock),
  };
  const rotationZero = ((modelRotation.x % 360) + 360) % 360 === 0
    && ((modelRotation.y % 360) + 360) % 360 === 0
    && ((modelRotation.z % 360) + 360) % 360 === 0;
  if (!Array.isArray(elements) || !elements.length) {
    // Block-entity placeholder models (chests/signs/skulls/banners in vanilla
    // data, water/lava stills, etc.) carry only particle/still textures. Use a
    // full-cube fallback so the block still renders until a synthetic model is
    // available; beds are handled above before this point.
    const cubeFaces = fallbackCubeFaces(layers, blockId, chain);
    if (!Object.values(cubeFaces).some(Boolean)) return null;
    return {
      fullCube: rotationZero, cubeFaces, quads: [], renderTypeHint: chain.render_type, fallbackCube: true,
    };
  }
  if (rotationZero && elements.length === 1) {
    const element = elements[0];
    const from = element.from;
    const to = element.to;
    const faces = element.faces || {};
    const allSix = ['up', 'down', 'south', 'north', 'east', 'west'].every((faceName) => {
      const face = faces[faceName];
      if (!face) return false;
      if (face.rotation) return false;
      if (!sameFullUv(face)) return false;
      if (face.cullface != null && face.cullface !== '') return true;
      return true;
    });
    if (!element.rotation && allSix
      && from[0] === 0 && from[1] === 0 && from[2] === 0
      && to[0] === 16 && to[1] === 16 && to[2] === 16) {
      const cubeFaces = {};
      let valid = true;
      for (const [modelFace, outFace] of [['up', 'top'], ['down', 'bottom'], ['south', 'front'], ['north', 'back'], ['east', 'right'], ['west', 'left']]) {
        const face = faces[modelFace];
        const texture = face.texture ? resolveTextureRef(layers, chain.textures, face.texture) : null;
        if (!texture?.file) { valid = false; break; }
        let tint = null;
        if (face.tintindex != null && Number(face.tintindex) >= 0) {
          const tintHex = blockTintForId(blockId);
          if (tintHex) tint = hexChannels(tintHex);
        }
        cubeFaces[outFace] = { textureRef: texture.file, textureKey: texture.key, tint };
      }
      if (valid) {
        return { fullCube: true, cubeFaces, quads: [], renderTypeHint: chain.render_type };
      }
    }
  }
  const quads = [];
  for (const element of elements) {
    const from = element.from || [0, 0, 0];
    const to = element.to || [16, 16, 16];
    const faces = element.faces || {};
    for (const faceDef of BOX_FACES) {
      const face = faces[faceDef.face];
      if (!face) continue;
      const quad = buildBoxQuad(faceDef, from, to, face, element.rotation || null, modelEntry, chain, layers, blockId);
      if (quad) quads.push(quad);
    }
  }
  return {
    fullCube: false,
    cubeFaces: null,
    quads,
    renderTypeHint: chain.render_type,
  };
}

function isDoorBlock(blockId) {
  const bare = String(blockId || '').replace(/^[^:]+:/, '');
  return bare.endsWith('_door');
}

function variantPick(state, wanted) {
  if (!state?.variants || typeof state.variants !== 'object') return null;
  for (const [key, value] of Object.entries(state.variants)) {
    const props = parseVariantKey(key);
    if (wanted.facing && props.facing !== wanted.facing) continue;
    if (wanted.half && props.half !== wanted.half) continue;
    if (wanted.hinge && props.hinge !== wanted.hinge) continue;
    if (wanted.open && props.open !== wanted.open) continue;
    const picked = pickFirstWeighted(value);
    if (picked?.model) return picked;
  }
  return null;
}

/**
 * A door item places two blocks tall. Voxel cells carry one block type ID, so
 * render both halves from the anchor cell: the lower half in the anchor cell
 * and the upper half one cell above. Use the first layer whose door state has
 * both halves resolvable (Invictus omits some `*_door_top` models, so the
 * vanilla base layer supplies the complete pair while Invictus textures still
 * override the faces).
 */
function compileDoorModel(layers, blockId) {
  for (let i = layers.length - 1; i >= 0; i--) {
    const state = layers[i]?.states?.[blockId];
    if (!state?.variants) continue;
    const lowerEntry = variantPick(state, { facing: 'north', half: 'lower', hinge: 'left', open: 'false' });
    const upperEntry = variantPick(state, { facing: 'north', half: 'upper', hinge: 'left', open: 'false' });
    if (!lowerEntry || !upperEntry) continue;
    const lowerChain = loadModelChain(layers, lowerEntry.model);
    const upperChain = loadModelChain(layers, upperEntry.model);
    if (!Array.isArray(lowerChain?.elements) || !lowerChain.elements.length
      || !Array.isArray(upperChain?.elements) || !upperChain.elements.length) continue;
    const lower = compileSingleModel(layers, blockId, lowerEntry, lowerChain);
    const upper = compileSingleModel(layers, blockId, upperEntry, upperChain);
    if (!lower?.quads?.length || !upper?.quads?.length) continue;
    const quads = [
      ...lower.quads,
      ...upper.quads.map((quad) => ({
        ...quad,
        positions: quad.positions.map(([x, y, z]) => [x, y + 1, z]),
      })),
    ];
    decorateModelQuads(quads);
    const bounds = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
    for (const quad of quads) {
      for (const p of quad.positions) {
        for (let axis = 0; axis < 3; axis++) {
          if (p[axis] < bounds[axis]) bounds[axis] = p[axis];
          if (p[axis] > bounds[axis + 3]) bounds[axis + 3] = p[axis];
        }
      }
    }
    return {
      fullCube: false,
      fullCubeGeometry: false,
      cubeFaces: null,
      quads,
      bounds: Number.isFinite(bounds[0]) ? bounds : [0, 0, 0, 1, 2, 1],
      renderType: null,
      renderTypeHint: lowerChain.render_type || upperChain.render_type || null,
      fallbackCube: false,
      cullBackfaces: !blockModelNeedsDoubleSiding(blockId) && modelHasOpposingCoplanarQuads(quads),
      stateProperties: { facing: 'north', half: 'lower+upper', hinge: 'left', open: 'false' },
    };
  }
  return null;
}

/** Recognise fence / wall / fence-gate blockstates from their shape. */
export function connectionKindFor(blockId = '', state = null) {
  const bare = String(blockId || '').toLowerCase().replace(/^[^:]+:/, '');
  if (!state || typeof state !== 'object') return null;
  if (state.variants && typeof state.variants === 'object') {
    const keys = Object.keys(state.variants);
    const hasProp = (prop) => keys.some((key) => key === prop || key.includes(`${prop}=`));
    if (hasProp('in_wall') && hasProp('facing') && hasProp('open')) return 'fence_gate';
    if (bare.endsWith('_fence_gate')) return 'fence_gate';
    // Glass panes and iron bars are variant-keyed by their four side
    // connections. Without a resolver they compile to the isolated post model
    // (a thin 2x16x2 column), so a wall of adjacent panes disappeared edge-on.
    if (['north', 'east', 'south', 'west'].every(hasProp)
      && (/_pane$/.test(bare) || /(^|_)iron_bars$/.test(bare))) return 'pane';
  }
  if (Array.isArray(state.multipart)) {
    const properties = new Map();
    const collect = (when) => {
      if (!when || typeof when !== 'object') return;
      for (const key of ['OR', 'AND']) {
        if (Array.isArray(when[key])) when[key].forEach(collect);
      }
      for (const [prop, test] of Object.entries(when)) {
        if (prop === 'OR' || prop === 'AND') continue;
        if (!properties.has(prop)) properties.set(prop, new Set());
        for (const value of String(test).split('|')) properties.get(prop).add(value.trim());
      }
    };
    for (const part of state.multipart) collect(part.when);
    const sides = ['north', 'east', 'south', 'west'].filter((prop) => properties.has(prop));
    if (sides.length >= 4 && properties.has('up')) {
      const sideValues = [...properties.get('north') || []];
      if (sideValues.some((value) => value === 'low' || value === 'tall' || value === 'none')) return 'wall';
    }
    if (sides.length >= 4) {
      const sideValues = [...properties.get('north') || []];
      if (sideValues.includes('true') || sideValues.includes('false')) {
        if (/_pane$/.test(bare) || /(^|_)iron_bars$/.test(bare)) return 'pane';
        return 'fence';
      }
    }
  }
  if (/_fence$/.test(bare)) return 'fence';
  if (/_wall$/.test(bare) && !/(sign|banner|torch)$/.test(bare)) return 'wall';
  return null;
}

function fluidFlowTextureRef(layers, blockId) {
  const bare = String(blockId || '').toLowerCase().replace(/^[^:]+:/, '');
  if (!/(^|_)(flowing_)?(water|lava)$/.test(bare)) return null;
  const kind = bare.includes('lava') ? 'lava' : 'water';
  return findLayerValue(layers, `minecraft:block/${kind}_flow`, 'textures') || null;
}

/**
 * Compile one block ID against layered model/texture maps.
 * `layers` are ordered low -> high priority; each has `states`, `models` and
 * `textures` (texture key -> final project/URL ref).
 */
export function compileBlockModel(layers, blockId, { tint = null, properties = null } = {}) {
  if (!layers?.length || !blockId) return null;
  let id = String(blockId);
  if (!id.includes(':')) id = `minecraft:${id}`;
  const bareId = id.replace(/^[^:]+:/, '');
  if (/^(chipped_|damaged_)?anvil$/.test(bareId)) {
    // The bundled Invictus anvil is near-black (avg 30/255) with transparent
    // damaged-top edges and reads as a dark lump/wireframe in the voxel view;
    // the vanilla base template is the readable iron anvil. Uploaded packs
    // still override it because only the built-in Invictus layer is skipped.
    const withoutInvictus = layers.filter((layer) => !(layer.builtin && layer.id === 'invictus'));
    if (withoutInvictus.length) layers = withoutInvictus;
  }
  if (isDoorBlock(id)) {
    const door = compileDoorModel(layers, id);
    if (door) return door;
  }
  const state = findLayerValue(layers, id, 'states');
  if (!state) return null;
  const selection = selectStateModels(state, id, properties);
  if (!selection.models.length) return null;
  const quads = [];
  let cubeFaces = null;
  let fullCube = false;
  let renderTypeHint = null;
  let fallbackCube = false;
  const parts = [];
  for (const modelEntry of selection.models) {
    if (!modelEntry?.model) continue;
    let chain = loadModelChain(layers, modelEntry.model);
    if (!chain) continue;
    chain = withSyntheticBlockEntityGeometry(layers, id, chain);
    renderTypeHint ||= chain.render_type;
    const compiled = compileSingleModel(layers, id, modelEntry, chain);
    if (!compiled) continue;
    parts.push(compiled);
    fallbackCube = fallbackCube || compiled.fallbackCube === true;
    if (compiled.fullCube && !cubeFaces && selection.models.length === 1 && !quads.length) {
      cubeFaces = compiled.cubeFaces;
      fullCube = true;
    } else {
      fullCube = false;
      cubeFaces = null;
    }
    quads.push(...(compiled.quads || []));
  }
  if (!fullCube && !quads.length) return null;
  if (!fullCube) decorateModelQuads(quads);
  const fullCubeGeometry = !fullCube && modelHasFullCubeGeometry(quads);
  // Closed multi-element models (the cauldron is 13 touching boxes joined by
  // overlapping element faces) contain coplanar opposing quads after the
  // coplanar split. Rendering them double-sided z-fights along every internal
  // seam; normalising winding and backface-culling the mesh removes the
  // duplicates without affecting single-plane cutout models (plants, rails).
  const cullBackfaces = !fullCube && !blockModelNeedsDoubleSiding(id)
    && modelHasOpposingCoplanarQuads(quads);
  const bounds = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  for (const quad of quads) {
    for (const p of quad.positions) {
      for (let axis = 0; axis < 3; axis++) {
        if (p[axis] < bounds[axis]) bounds[axis] = p[axis];
        if (p[axis] > bounds[axis + 3]) bounds[axis + 3] = p[axis];
      }
    }
  }
  return {
    fullCube,
    fullCubeGeometry,
    cubeFaces: fullCube ? cubeFaces : null,
    quads,
    bounds: Number.isFinite(bounds[0]) ? bounds : [0, 0, 0, 1, 1, 1],
    renderType: null,
    renderTypeHint,
    fallbackCube,
    stateProperties: selection.properties || {},
    connectionKind: connectionKindFor(id, state),
    cullBackfaces,
    fluidFlowTextureRef: fluidFlowTextureRef(layers, id),
  };
}

/**
 * Lazily compile neighbour-dependent blockstate models (fence arms, wall
 * sides/posts, fence-gate orientation) and cache them per properties key.
 * Scene3d attaches this resolver to voxel block tables; the mesher asks it for
 * the model matching each cell's neighbours.
 */
export function createConnectionModelResolver(layers, { getTextureSet = null } = {}) {
  const cache = new Map();
  return (blockId, properties = {}) => {
    const props = properties && typeof properties === 'object' ? properties : {};
    const propKey = Object.keys(props).sort().map((name) => `${name}=${props[name]}`).join(',');
    const textureSet = typeof getTextureSet === 'function' ? getTextureSet() : null;
    const key = `${blockId}|${propKey}|${textureSet?.version ?? 0}`;
    if (cache.has(key)) return cache.get(key);
    const compiled = compileBlockModel(layers, blockId, { properties: props });
    const enriched = compiled ? attachVoxelModelTiles(compiled, textureSet) : compiled;
    cache.set(key, enriched);
    return enriched;
  };
}

/** Resolve a block's representative thumbnail texture without compiling elements. */
export function blockSummaryFromLayers(layers, blockId) {
  let id = String(blockId);
  if (!id.includes(':')) id = `minecraft:${id}`;
  const state = findLayerValue(layers, id, 'states');
  if (!state) return null;
  const selection = selectStateModels(state, id);
  for (const modelEntry of selection.models) {
    if (!modelEntry?.model) continue;
    const chain = loadModelChain(layers, modelEntry.model);
    if (!chain) continue;
    // Prefer front/side/all textures for the thumbnail, else the first face.
    for (const key of ['all', 'side', 'front', 'north', 'south', 'top', 'up', 'bottom', 'down']) {
      if (!chain.textures[key]) continue;
      const resolved = resolveTextureRef(layers, chain.textures, chain.textures[key]);
      if (resolved?.file) return { textureRef: resolved.file, textureKey: resolved.key, modelRef: modelEntry.model };
    }
    for (const value of Object.values(chain.textures || {})) {
      const resolved = resolveTextureRef(layers, chain.textures, value);
      if (resolved?.file) return { textureRef: resolved.file, textureKey: resolved.key, modelRef: modelEntry.model };
    }
  }
  return null;
}

export function blockIdsFromLayers(layers) {
  const ids = new Set();
  for (const layer of layers || []) {
    for (const id of Object.keys(layer.states || {})) ids.add(id);
  }
  return [...ids];
}

export function blockIdsFromLayer(layer) {
  return Object.keys(layer?.states || {});
}
