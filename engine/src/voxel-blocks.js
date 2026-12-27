// Block type registry and render-table helpers for voxel textures.
//
// Palette entries stay compact strings: either a textureless colour ('#rrggbb')
// or a block type id ('minecraft:stone', 'custom:my_block'). Block type
// definitions live in the project document (`voxel.blockTypes`), and texture
// references resolve to either bundled pack paths or project-relative files.
// The mesher and the CPU/GPU renderers all consume the table built here, so
// colours and textures follow the same rules in every backend.

import { blockTintForId } from './voxel-models.js';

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
  if (entry.model && typeof entry.model === 'object') {
    try { out.model = JSON.parse(JSON.stringify(entry.model)); } catch {}
  }
  if (typeof entry.renderTypeHint === 'string' && entry.renderTypeHint) out.renderTypeHint = entry.renderTypeHint;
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
    blockIds: Array.isArray(entry.blockIds)
      ? [...new Set(entry.blockIds.filter((id) => typeof id === 'string'))]
      : blocks.map((block) => block.id),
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
  const FACE_NAMES = ['top', 'bottom', 'front', 'back', 'left', 'right'];
  const layerFor = (ref) => (ref && byKey ? byKey.get(ref) || null : null);
  const alphaRank = { opaque: 0, cutout: 1, translucent: 2 };
  const combineAlpha = (current, next) => (alphaRank[next] > alphaRank[current] ? next : current);

  const resolveValue = (value, fallbackColor = '#9aa0a6') => {
    const key = normalizeVoxelPaletteValue(value, fallbackColor);
    if (cache.has(key)) return cache.get(key);
    let colorHex = normaliseHex(key, fallbackColor);
    const tiles = { top: -1, bottom: -1, front: -1, back: -1, left: -1, right: -1 };
    const tints = { top: null, bottom: null, front: null, back: null, left: null, right: null };
    let definition = null;
    let model = null;
    let fullCube = true;
    let renderType = 'opaque';
    let quads = null;
    let faceColors = null;
    if (!isVoxelColorValue(key)) {
      definition = blockTypes?.[key] || null;
      colorHex = normaliseHex(definition?.color, '#9aa0a6');
      model = definition?.model && typeof definition.model === 'object' ? definition.model : null;
      if (model) {
        fullCube = model.fullCube === true;
        let hint = null;
        let alphaMode = 'opaque';
        let decodedAny = false;
        if (fullCube && model.cubeFaces) {
          faceColors = {};
          const fixedTint = blockTintForId(key);
          for (const face of FACE_NAMES) {
            const source = model.cubeFaces[face];
            if (!source) continue;
            const layer = layerFor(source.textureRef);
            if (layer) {
              tiles[face] = layer.index;
              decodedAny = true;
              alphaMode = combineAlpha(alphaMode, layer.alphaMode || 'opaque');
              if (definition?.color == null) colorHex = normaliseHex(layer.avg, colorHex);
            }
            if (source.tint) tints[face] = source.tint;
            else if (fixedTint && layer && (layer.chroma == null || layer.chroma < 0.13)) {
              // Water and similar fixed-tint blocks have no tintindex in the
              // model; their still textures are grayscale and the biome/environment
              // tint comes from the render layer.
              tints[face] = voxelColorChannels(fixedTint);
            }
            faceColors[face] = tints[face] || null;
          }
          const hintBlock = definition?.renderTypeHint || model.renderTypeHint || null;
          const inferred = blockRenderTypeHintFor(definition, key, hintBlock);
          if (inferred === 'translucent') renderType = 'translucent';
          else if (inferred === 'cutout' && (alphaMode !== 'opaque' || !decodedAny)) renderType = 'cutout';
          else renderType = alphaMode;
          if (definition?.renderTypeHint && /translucent/i.test(String(definition.renderTypeHint))) renderType = 'translucent';
        } else {
          fullCube = false;
          quads = [];
          const fixedTint = blockTintForId(key);
          // A model that declares tintindex already carries its face tints in
          // quad.tint. Its untinted faces must not inherit a biome tint just
          // because a muted pack texture has low average chroma: Ashen's
          // grass_block_side is green/brown at ~0.1 chroma, and applying the
          // grass tint to it turned the dirt half dark olive green. Only
          // genuinely grayscale untinted model faces may use the render-layer
          // fallback there; models with no tintindex keep the wider 0.13 gate.
          const modelHasTint = (model.quads || []).some((quad) => quad?.tint);
          const fallbackChroma = modelHasTint ? 0.05 : 0.13;
          for (const quad of model.quads || []) {
            const layer = layerFor(quad.textureRef);
            if (layer) {
              decodedAny = true;
              alphaMode = combineAlpha(alphaMode, layer.alphaMode || 'opaque');
              if (definition?.color == null) colorHex = normaliseHex(layer.avg, colorHex);
            }
            const fallbackTint = fixedTint && layer && (layer.chroma == null || layer.chroma < fallbackChroma)
              ? voxelColorChannels(fixedTint)
              : null;
            quads.push({
              positions: quad.positions,
              normal: quad.normal,
              uvs: quad.uvs,
              tile: layer ? layer.index : -1,
              tint: quad.tint || fallbackTint,
              face: quad.face,
              noOutline: quad.noOutline === true,
              outlineSuppress: Number(quad.outlineSuppress) || 0,
              edgeBounds: Array.isArray(quad.edgeBounds) ? quad.edgeBounds : null,
            });
          }
          const hint = definition?.renderTypeHint || model.renderTypeHint || null;
          const inferred = blockRenderTypeHintFor(definition, key, hint);
          if (inferred === 'translucent') renderType = 'translucent';
          else if (inferred === 'cutout' && (alphaMode !== 'opaque' || !decodedAny)) renderType = 'cutout';
          else renderType = alphaMode;
          if (definition?.renderTypeHint && /translucent/i.test(String(definition.renderTypeHint))) renderType = 'translucent';
        }
      } else {
        // Legacy face-texture definition (saved scenes and old manifest blocks):
        // build a cube entry with per-face tiles and grayscale-gated tints.
        for (const face of FACE_NAMES) {
          const ref = blockFaceTexture(definition, face);
          const layer = layerFor(ref);
          if (layer) {
            tiles[face] = layer.index;
            if (definition?.color == null) colorHex = normaliseHex(layer.avg, colorHex);
            const tintHex = definition?.tints?.[face] || definition?.tints?.all || null;
            if (tintHex && (layer.chroma == null || layer.chroma < 0.13)) {
              tints[face] = voxelColorChannels(tintHex, '#77ab2f');
            }
          }
        }
        const hint = blockRenderTypeHintFor(definition, key, null);
        renderType = hint === 'translucent' ? 'translucent' : (hint === 'cutout' ? 'cutout' : 'opaque');
        faceColors = tints;
      }
    }
    let tinted = false;
    for (const face of FACE_NAMES) if (tints[face]) tinted = true;
    if (quads) {
      for (const quad of quads) if (quad.tint) { tinted = true; break; }
    }
    const entry = {
      value: key,
      color: voxelColorChannels(colorHex, '#9aa0a6'),
      colorHex,
      tiles,
      tints,
      tinted,
      textured: FACE_NAMES.some((face) => tiles[face] >= 0) || Boolean(quads?.some((quad) => quad.tile >= 0)),
      translucent: definition?.translucent === true,
      model,
      fullCube,
      fullCubeGeometry: model?.fullCubeGeometry === true,
      renderType,
      quads,
      cubeFaces: model?.fullCube ? model.cubeFaces : null,
    };
    cache.set(key, entry);
    return entry;
  };
  const table = palette.map((value) => resolveValue(value));
  table.resolveValue = resolveValue;
  return table;
}

function blockRenderTypeHintFor(definition, blockId, compileHint) {
  const rawHint = definition?.renderTypeHint || compileHint || '';
  if (/translucent/i.test(rawHint)) return 'translucent';
  if (/cutout/i.test(rawHint)) return 'cutout';
  const bare = String(blockId || '').replace(/^[^:]+:/, '');
  if (/^(water|flowing_water|bubble_column|ice|packed_ice|frosted_ice|slime_block|honey_block|tinted_glass|nether_portal)$/.test(bare)
    || /stained_glass(_pane)?$/.test(bare) || /(^|_)portal$/.test(bare)) return 'translucent';
  if (/(^|_)glass($|_pane$)/.test(bare) || /leaves$/.test(bare) || /(^|_)(rail|powered_rail|detector_rail|activator_rail)$/.test(bare)
    || /(^|_)(door|trapdoor|torch|lantern|cobweb|vine|lily_pad|sapling)$/.test(bare)) return 'cutout';
  return null;
}

export function voxelBlockTableSignature(table, textureVersion = 0) {
  const parts = [`tv${textureVersion}`];
  for (const entry of table || []) {
    if (!entry) { parts.push('-'); continue; }
    const tiles = entry.tiles || {};
    const tints = entry.tints || {};
    const tintKey = (rgb) => (rgb ? rgb.map((value) => Math.round(value * 255)).join(',') : '');
    const quadKey = entry.quads ? `q${entry.quads.length}:${entry.quads.map((quad) => `${quad.tile}/${quad.tint ? tintKey(quad.tint) : ''}`).join(',')}` : '';
    parts.push(`${entry.value}:${entry.colorHex}:${tiles.top},${tiles.bottom},${tiles.front},${tiles.back},${tiles.left},${tiles.right}:${tintKey(tints.top)};${tintKey(tints.bottom)};${tintKey(tints.front)};${tintKey(tints.back)};${tintKey(tints.left)};${tintKey(tints.right)}:${entry.renderType}:${quadKey}`);
  }
  return parts.join('|');
}
