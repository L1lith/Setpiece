// Parse Java and Bedrock texture packs into Setpiece block definitions.
//
// The pack archive (zip/cfolder) is supplied as a map of normalized paths to
// bytes. Both the build-time default-pack generator and the browser importer
// use this parser so the shipped Invictus catalogue and a user-uploaded pack
// resolve faces the same way. No DOM or Node APIs live here.

const FACE_KEYS = ['top', 'bottom', 'front', 'back', 'left', 'right'];

function textDecoder() {
  return new TextDecoder();
}

function normPath(path) {
  return String(path || '').replace(/\\/g, '/').replace(/^\/+/, '');
}

function parseJson(bytes) {
  const text = textDecoder().decode(bytes);
  try {
    return JSON.parse(text);
  } catch {}
  const start = text.search(/[\[{]/);
  const end = Math.max(text.lastIndexOf('}'), text.lastIndexOf(']'));
  if (start >= 0 && end > start) {
    try { return JSON.parse(text.slice(start, end + 1)); } catch {}
  }
  return null;
}

export function normalizeVoxelPackEntries(entries) {
  return entryMap(entries);
}

function entryMap(entries) {
  const files = new Map();
  if (entries instanceof Map) {
    for (const [path, value] of entries) {
      const bytes = value instanceof Uint8Array ? value : new Uint8Array(value || []);
      files.set(normPath(path), bytes);
    }
  } else if (entries && typeof entries === 'object') {
    for (const [path, value] of Object.entries(entries)) {
      const bytes = value instanceof Uint8Array ? value : new Uint8Array(value || []);
      files.set(normPath(path), bytes);
    }
  }
  // mcpack archives usually wrap everything in one top-level directory.
  const first = [...files.keys()][0] || '';
  const slash = first.indexOf('/');
  if (slash > 0) {
    const prefix = first.slice(0, slash + 1);
    const top = first.slice(0, slash);
    const knownRoot = ['assets', 'textures', 'data', 'manifest.json', 'pack.mcmeta'].includes(top);
    const allWrapped = [...files.keys()].every((path) => path.startsWith(prefix));
    if (!knownRoot && allWrapped) {
      const stripped = new Map();
      for (const [path, bytes] of files) stripped.set(path.slice(prefix.length), bytes);
      return stripped;
    }
  }
  return files;
}

function findEntry(files, suffix) {
  for (const path of files.keys()) {
    if (path === suffix || path.endsWith(`/${suffix}`)) return path;
  }
  return null;
}

function resolveModelPath(model) {
  const raw = String(model || '').trim();
  if (!raw) return null;
  const colon = raw.indexOf(':');
  const namespace = colon >= 0 ? raw.slice(0, colon) : 'minecraft';
  const path = colon >= 0 ? raw.slice(colon + 1) : raw;
  return { namespace, path };
}

function loadModel(files, model, seen = new Set(), depth = 0) {
  if (depth > 10) return { textures: {}, elements: [] };
  const ref = resolveModelPath(model);
  if (!ref) return { textures: {}, elements: [] };
  const key = `${ref.namespace}:${ref.path}`;
  if (seen.has(key)) return { textures: {}, elements: [] };
  seen.add(key);
  const file = `assets/${ref.namespace}/models/${ref.path}.json`;
  const bytes = files.get(file);
  if (!bytes) return { textures: {}, elements: [] };
  const json = parseJson(bytes);
  if (!json) return { textures: {}, elements: [] };
  let base = { textures: {}, elements: [] };
  if (json.parent) base = loadModel(files, json.parent, seen, depth + 1);
  return {
    textures: { ...base.textures, ...(json.textures || {}) },
    elements: Array.isArray(json.elements) ? json.elements : base.elements,
  };
}

function textureRefToFiles(ref) {
  if (!ref || typeof ref !== 'string') return [];
  const raw = ref.trim();
  if (!raw || raw.startsWith('#')) return [];
  const colon = raw.indexOf(':');
  const namespace = colon >= 0 ? raw.slice(0, colon) : 'minecraft';
  const path = colon >= 0 ? raw.slice(colon + 1) : raw;
  const clean = path.replace(/^\/+/, '');
  const candidates = [
    `assets/${namespace}/textures/${clean}.png`,
    `assets/${namespace}/textures/blocks/${clean}.png`,
    `textures/blocks/${clean}.png`,
    `textures/${clean}.png`,
  ];
  return candidates;
}

function resolveTextureValue(files, textures, value, depth = 0) {
  if (!value || depth > 12) return null;
  const raw = typeof value === 'string' ? value : value?.path || value?.texture || null;
  if (!raw) return null;
  if (raw.startsWith('#')) return resolveTextureValue(files, textures, textures[raw.slice(1)], depth + 1);
  for (const candidate of textureRefToFiles(raw)) {
    if (files.has(candidate)) return candidate;
  }
  return null;
}

function addFace(textures, face, file) {
  if (!file) return;
  if (!textures[face]) textures[face] = file;
}

function texturesFromModel(files, model) {
  const resolved = {};
  const textures = model.textures || {};
  const exact = (key) => resolveTextureValue(files, textures, textures[key]);
  // Model elements carry the actual face -> texture mapping when present.
  const directions = {
    up: 'top',
    down: 'bottom',
    north: 'back',
    south: 'front',
    east: 'right',
    west: 'left',
  };
  for (const element of model.elements || []) {
    const faces = element?.faces;
    if (!faces || typeof faces !== 'object') continue;
    for (const [direction, face] of Object.entries(faces)) {
      const target = directions[direction];
      if (!target || resolved[target]) continue;
      const value = typeof face?.texture === 'string' ? face.texture : null;
      const file = resolveTextureValue(files, textures, value);
      addFace(resolved, target, file);
    }
  }
  const top = exact('top') || exact('end') || exact('up');
  const bottom = exact('bottom') || exact('end') || exact('down');
  const side = exact('side') || exact('north') || exact('front') || exact('south');
  addFace(resolved, 'top', top);
  addFace(resolved, 'bottom', bottom);
  addFace(resolved, 'front', exact('front') || side || exact('north'));
  addFace(resolved, 'back', exact('back') || side || exact('south'));
  addFace(resolved, 'left', exact('left') || side || exact('west'));
  addFace(resolved, 'right', exact('right') || side || exact('east'));
  const all = exact('all');
  if (all) for (const face of FACE_KEYS) addFace(resolved, face, all);
  if (!Object.keys(resolved).length) {
    for (const key of Object.keys(textures)) {
      const file = exact(key);
      if (file) {
        addFace(resolved, 'top', file);
        addFace(resolved, 'bottom', file);
        addFace(resolved, 'front', file);
        addFace(resolved, 'back', file);
        addFace(resolved, 'left', file);
        addFace(resolved, 'right', file);
        break;
      }
    }
  }
  return resolved;
}

function collectModels(node, output = []) {
  if (!node) return output;
  if (typeof node === 'string') {
    output.push(node);
    return output;
  }
  if (Array.isArray(node)) {
    for (const item of node) collectModels(item, output);
    return output;
  }
  if (typeof node === 'object') {
    if (typeof node.model === 'string') output.push(node.model);
    for (const [key, value] of Object.entries(node)) {
      if (key === 'model' || key === 'parent' || key === 'textures' || key === 'elements') continue;
      if (value && typeof value === 'object') collectModels(value, output);
    }
  }
  return output;
}

function defaultBlockTints(blockId) {
  const name = String(blockId || '').split(':').pop();
  if (name === 'grass_block' || name === 'grass_path') return { top: '#79c05a' };
  if (/(^|_)leaves$/.test(name)) return { all: '#77ab2f' };
  if (/^(vine|short_grass|tall_grass|fern|large_fern|sugar_cane|lily_pad)$/.test(name)) return { all: '#77ab2f' };
  if (name === 'water' || name === 'flowing_water') return { all: '#3f76e4' };
  return null;
}

function prettyName(id) {
  return String(id)
    .replace(/^[^:]+:/, '')
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function readJavaLang(files) {
  const names = new Map();
  for (const [path, bytes] of files) {
    if (!/assets\/[^/]+\/lang\/en_us\.json$/i.test(path)) continue;
    const json = parseJson(bytes);
    if (!json || typeof json !== 'object') continue;
    for (const [key, value] of Object.entries(json)) {
      const match = /^block\.([^.]+)\.(.+)$/.exec(key);
      if (match && typeof value === 'string') names.set(`${match[1]}:${match[2]}`, value);
    }
  }
  return names;
}

function readBedrockLang(files) {
  const names = new Map();
  for (const [path, bytes] of files) {
    if (!/(^|\/)texts\/en_US\.lang$/i.test(path)) continue;
    try {
      const text = textDecoder().decode(bytes);
      for (const line of text.split(/\r?\n/)) {
        const match = /^(?:tile|block)\.([^.=]+)\.name\s*=\s*(.+)$/i.exec(line.trim());
        if (match) names.set(match[1], match[2].trim());
      }
    } catch {}
  }
  return names;
}

function addBlock(map, block, prefer = false) {
  if (!block?.id || !block.textures || !Object.keys(block.textures).length) return;
  if (!prefer && map.has(block.id)) return;
  map.set(block.id, block);
}

export function parseVoxelTexturePack(rawEntries, {
  id = 'pack',
  name = '',
  license = '',
  credit = '',
  colorForTexture = null,
} = {}) {
  const files = entryMap(rawEntries);
  const javaTextures = [...files.keys()].filter((path) => /assets\/[^/]+\/textures\/block\/.+\.png$/i.test(path));
  const bedrockTextures = [...files.keys()].filter((path) => /^textures\/blocks\/.+\.png$/i.test(path));
  const kind = javaTextures.length ? 'java' : (bedrockTextures.length ? 'bedrock' : 'unknown');
  const blocks = new Map();
  const textureCache = new Map();
  const colorOf = (file) => {
    if (!colorForTexture) return '#9aa0a6';
    if (textureCache.has(file)) return textureCache.get(file);
    let color = '#9aa0a6';
    try {
      const value = colorForTexture(file, files.get(file));
      if (typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value)) color = value.toLowerCase();
    } catch {}
    textureCache.set(file, color);
    return color;
  };
  const makeBlock = (blockId, faceTextures, displayName = '') => {
    const textures = {};
    for (const [face, file] of Object.entries(faceTextures || {})) {
      if (file && files.has(file)) textures[face] = file;
    }
    if (!Object.keys(textures).length) return null;
    const representative = textures.top || textures.all || textures.front || Object.values(textures)[0];
    const block = {
      id: blockId,
      name: displayName || prettyName(blockId),
      color: colorOf(representative),
      textures,
    };
    const tints = defaultBlockTints(blockId);
    if (tints) block.tints = tints;
    return block;
  };

  if (kind === 'java') {
    const names = readJavaLang(files);
    const blockstateFiles = [...files.keys()].filter((path) => /assets\/[^/]+\/blockstates\/.+\.json$/i.test(path));
    for (const file of blockstateFiles) {
      const match = /^assets\/([^/]+)\/blockstates\/(.+)\.json$/i.exec(file);
      if (!match) continue;
      const [, namespace, rawId] = match;
      const blockId = `${namespace}:${rawId.replace(/\//g, '_')}`;
      const json = parseJson(files.get(file));
      const models = collectModels(json);
      let textures = {};
      for (const modelPath of models) {
        const model = loadModel(files, modelPath);
        const found = texturesFromModel(files, model);
        if (Object.keys(found).length) {
          textures = found;
          break;
        }
      }
      if (!Object.keys(textures).length) {
        const fallback = textureRefToFiles(`block/${rawId}`) || [];
        for (const candidate of fallback) {
          if (files.has(candidate)) {
            for (const face of FACE_KEYS) textures[face] = candidate;
            break;
          }
        }
      }
      const block = makeBlock(blockId, textures, names.get(blockId) || names.get(`${namespace}:${rawId}`) || '');
      addBlock(blocks, block, true);
    }
    // Also make every texture file available as a block (and fill in blocks
    // whose blockstate/model was absent from an incomplete pack).
    for (const file of javaTextures) {
      const match = /assets\/([^/]+)\/textures\/block\/(.+)\.png$/i.exec(file);
      if (!match) continue;
      const [, namespace, rawName] = match;
      const blockId = `${namespace}:${rawName.replace(/[\\/]/g, '_')}`;
      if (blocks.has(blockId)) continue;
      const textures = {};
      for (const face of FACE_KEYS) textures[face] = file;
      const block = makeBlock(blockId, textures);
      addBlock(blocks, block, false);
    }
  } else if (kind === 'bedrock') {
    const names = readBedrockLang(files);
    const terrainFile = [...files.keys()].find((path) => /(^|\/)textures\/terrain_texture\.json$/i.test(path));
    if (terrainFile) {
      const json = parseJson(files.get(terrainFile));
      const data = json?.texture_data && typeof json.texture_data === 'object' ? json.texture_data : {};
      for (const [key, value] of Object.entries(data)) {
        const list = Array.isArray(value?.textures) ? value.textures : [value?.textures ?? value];
        let file = null;
        for (const entry of list) {
          const raw = typeof entry === 'string' ? entry : entry?.path;
          if (!raw) continue;
          const clean = String(raw).replace(/^\/+/, '');
          const candidates = [
            clean.endsWith('.png') ? clean : `${clean}.png`,
            `textures/blocks/${clean.split('/').pop()}.png`,
          ];
          file = candidates.find((candidate) => files.has(candidate)) || null;
          if (file) break;
        }
        if (!file) continue;
        const blockId = `minecraft:${key}`;
        const textures = {};
        for (const face of FACE_KEYS) textures[face] = file;
        addBlock(blocks, makeBlock(blockId, textures, names.get(key) || ''), true);
      }
    }
    for (const file of bedrockTextures) {
      const match = /^textures\/blocks\/(.+)\.png$/i.exec(file);
      if (!match) continue;
      const rawName = match[1].replace(/[\\/]/g, '_');
      const blockId = `minecraft:${rawName}`;
      if (blocks.has(blockId)) continue;
      const textures = {};
      for (const face of FACE_KEYS) textures[face] = file;
      addBlock(blocks, makeBlock(blockId, textures), false);
    }
  }

  const blockList = [...blocks.values()].sort((a, b) => a.id.localeCompare(b.id));
  return {
    format: 'setpiece.voxelpack',
    version: 1,
    id,
    name: name || 'Texture pack',
    license: license || null,
    credit: credit || null,
    kind,
    blocks: blockList,
  };
}

export function voxelPackTextureFiles(manifest) {
  const files = new Set();
  for (const block of manifest?.blocks || []) {
    for (const file of Object.values(block.textures || {})) {
      if (typeof file === 'string' && file) files.add(file);
    }
  }
  return [...files].sort();
}

export const VOXEL_PACK_FACE_KEYS = FACE_KEYS;
