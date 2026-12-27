// Block type registry and render-table helpers for voxel textures.
//
// Palette entries stay compact strings: either a textureless colour ('#rrggbb')
// or a block type id ('minecraft:stone', 'custom:my_block'). Block type
// definitions live in the project document (`voxel.blockTypes`), and texture
// references resolve to either bundled pack paths or project-relative files.
// The mesher and the CPU/GPU renderers all consume the table built here, so
// colours and textures follow the same rules in every backend.

const FACE_NAMES = ['top', 'bottom', 'front', 'back', 'left', 'right'];

function normaliseHex(value, fallback = '#000000') {
  const text = String(value ?? '').trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(text)) return text;
  if (/^#[0-9a-f]{3}$/.test(text)) {
    return `#${text.slice(1).split('').map((digit) => digit + digit).join('')}`;
  }
  return fallback;
}

export function isVoxelColorValue(value) {
  return /^#[0-9a-f]{3}([0-9a-f]{3})?$/i.test(String(value ?? '').trim());
}

/** Palette entry normalisation: hex colours stay colours, other non-empty ids stay block ids. */
export function normalizeVoxelPaletteValue(value, fallback = '#ffffff') {
  const text = String(value ?? '').trim();
  if (!text) return fallback;
  if (text.startsWith('#')) return normaliseHex(text, fallback);
  if (text.length <= 160 && !/[\u0000-\u001f]/.test(text)) return text;
  return fallback;
}

export function voxelColorChannels(value, fallback = '#9aa0a6') {
  const hex = normaliseHex(value, fallback);
  const int = parseInt(hex.slice(1), 16);
  return [((int >> 16) & 255) / 255, ((int >> 8) & 255) / 255, (int & 255) / 255];
}

export function normalizeVoxelBlockId(value) {
  const text = String(value ?? '').trim();
  if (!text || text.startsWith('#') || text.length > 160 || /[\u0000-\u001f]/.test(text)) return null;
  return text;
}

export function normalizeVoxelBlockDefinition(id, entry) {
  const key = normalizeVoxelBlockId(id);
  if (!key || !entry || typeof entry !== 'object') return null;
  const textures = {};
  const source = entry.textures && typeof entry.textures === 'object' ? entry.textures : {};
  for (const [face, ref] of Object.entries(source)) {
    if (!['all', 'top', 'bottom', 'front', 'back', 'left', 'right', 'side'].includes(face)) continue;
    if (typeof ref === 'string' && ref.trim()) textures[face] = ref.trim();
  }
  let tints = null;
  if (entry.tints && typeof entry.tints === 'object') {
    const clean = {};
    for (const [face, colour] of Object.entries(entry.tints)) {
      if (!['top', 'bottom', 'front', 'back', 'left', 'right', 'all', 'side'].includes(face)) continue;
      if (typeof colour !== 'string') continue;
      const hex = normaliseHex(colour, '');
      if (hex) clean[face] = hex;
    }
    if (Object.keys(clean).length) tints = clean;
  }
  const out = {
    name: String(entry.name || key),
    color: entry.color == null ? undefined : normaliseHex(entry.color, '#9aa0a6'),
    textures,
  };
  if (out.color == null) delete out.color;
  if (tints) out.tints = tints;
  if (typeof entry.packId === 'string' && entry.packId) out.packId = entry.packId;
  if (typeof entry.license === 'string' && entry.license) out.license = entry.license;
  if (entry.translucent === true) out.translucent = true;
  return out;
}

export function normalizeVoxelBlockTypes(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out = {};
  for (const [id, entry] of Object.entries(raw)) {
    const definition = normalizeVoxelBlockDefinition(id, entry);
    if (definition) out[id] = definition;
  }
  return out;
}

export function normalizeVoxelPackManifest(entry, fallbackId = 'pack') {
  if (!entry || typeof entry !== 'object') return null;
  const id = String(entry.id || fallbackId).trim();
  if (!id) return null;
  const blocks = [];
  const seen = new Set();
  for (const block of Array.isArray(entry.blocks) ? entry.blocks : []) {
    const blockId = normalizeVoxelBlockId(block?.id);
    if (!blockId || seen.has(blockId)) continue;
    seen.add(blockId);
    const definition = normalizeVoxelBlockDefinition(blockId, block);
    if (definition) blocks.push({ ...definition, id: blockId });
  }
  return {
    id,
    name: String(entry.name || id),
    license: typeof entry.license === 'string' ? entry.license : null,
    credit: typeof entry.credit === 'string' ? entry.credit : null,
    source: typeof entry.source === 'string' ? entry.source : null,
    kind: entry.kind === 'bedrock' ? 'bedrock' : (entry.kind === 'java' ? 'java' : 'folders'),
    folder: typeof entry.folder === 'string' ? entry.folder : null,
    blocks,
  };
}

export function normalizeVoxelPacks(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out = {};
  for (const [id, entry] of Object.entries(raw)) {
    const manifest = normalizeVoxelPackManifest({ ...entry, id: entry?.id || id }, id);
    if (manifest) out[manifest.id] = manifest;
  }
  return out;
}

/** Resolve the texture reference for one block face (specific faces beat side/all). */
export function blockFaceTexture(block, face) {
  const textures = block?.textures && typeof block.textures === 'object' ? block.textures : null;
  if (!textures) return null;
  if (face && typeof textures[face] === 'string') return textures[face];
  if ((face === 'front' || face === 'back' || face === 'left' || face === 'right')
    && typeof textures.side === 'string') return textures.side;
  if (typeof textures.all === 'string') return textures.all;
  if (face && (face === 'top' || face === 'bottom') && typeof textures.side === 'string') return textures.side;
  for (const key of FACE_NAMES) {
    if (typeof textures[key] === 'string') return textures[key];
  }
  return null;
}

/**
 * Per-palette render table consumed by voxelMesh/voxelMeshPacked.
 *
 * `textureSet` is `{ byKey: Map<ref, { index, avg }> }`; when a texture layer
 * has not decoded yet the face keeps tile=-1 and renders its fallback colour,
 * then the mesh is rebuilt once `textureSet.version` changes.
 */
export function buildVoxelBlockTable(volume, blockTypes = {}, textureSet = null) {
  const palette = Array.isArray(volume?.palette) ? volume.palette : [];
  const byKey = textureSet?.byKey instanceof Map ? textureSet.byKey : null;
  const cache = new Map();
  const resolveValue = (value, fallbackColor = '#9aa0a6') => {
    const key = normalizeVoxelPaletteValue(value, fallbackColor);
    if (cache.has(key)) return cache.get(key);
    let colorHex = normaliseHex(key, fallbackColor);
    const tiles = {
      top: -1, bottom: -1, front: -1, back: -1, left: -1, right: -1,
    };
    const tints = {
      top: null, bottom: null, front: null, back: null, left: null, right: null,
    };
    let definition = null;
    if (!isVoxelColorValue(key)) {
      definition = blockTypes?.[key] || null;
      colorHex = normaliseHex(definition?.color, '#9aa0a6');
      for (const face of FACE_NAMES) {
        const ref = blockFaceTexture(definition, face);
        const layer = ref && byKey ? byKey.get(ref) : null;
        if (layer) {
          tiles[face] = layer.index;
          if (definition?.color == null) colorHex = normaliseHex(layer.avg, colorHex);
          const tintHex = definition?.tints?.[face] || definition?.tints?.all || null;
          // Only multiply the texture when it is itself near-grayscale: packs
          // that bake colour into the leaf/grass pixels must stay untouched.
          if (tintHex && (layer.chroma == null || layer.chroma < 0.13)) {
            tints[face] = voxelColorChannels(tintHex, '#77ab2f');
          }
        }
      }
    }
    let tinted = false;
    for (const face of FACE_NAMES) if (tints[face]) tinted = true;
    const entry = {
      value: key,
      color: voxelColorChannels(colorHex, '#9aa0a6'),
      colorHex,
      tiles,
      tints,
      tinted,
      textured: FACE_NAMES.some((face) => tiles[face] >= 0),
      translucent: definition?.translucent === true,
    };
    cache.set(key, entry);
    return entry;
  };
  const table = palette.map((value) => resolveValue(value));
  table.resolveValue = resolveValue;
  return table;
}

export function voxelBlockTableSignature(table, textureVersion = 0) {
  const parts = [`tv${textureVersion}`];
  for (const entry of table || []) {
    if (!entry) { parts.push('-'); continue; }
    const tiles = entry.tiles || {};
    const tints = entry.tints || {};
    const tintKey = (rgb) => (rgb ? rgb.map((value) => Math.round(value * 255)).join(',') : '');
    parts.push(`${entry.value}:${entry.colorHex}:${tiles.top},${tiles.bottom},${tiles.front},${tiles.back},${tiles.left},${tiles.right}:${tintKey(tints.top)};${tintKey(tints.bottom)};${tintKey(tints.front)};${tintKey(tints.back)};${tintKey(tints.left)};${tintKey(tints.right)}`);
  }
  return parts.join('|');
}
