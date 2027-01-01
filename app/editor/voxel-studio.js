// Voxel Studio: focused voxel editing mode inside the scene editor.
//
// The scene-editor shell supplies host callbacks for state, camera rays,
// history and retained rendering; this module owns the toolbox UI, pointer
// gestures, live previews and pure edit commands. Volumes are edited
// immutably through engine/src/voxel-edit.js so undo and mesh caches stay
// identity-driven.

import {
  TERRAIN_DEFAULT_DIMENSIONS,
  TERRAIN_MAX_DIMENSION,
  TERRAIN_MAX_ORIGIN,
  coerceTerrainParameterValue,
  normalizeTerrainOrigin,
  normalizeTerrainSeed,
} from '../../engine/src/voxel-terrain.js';
import {
  MAX_EDIT_DIMENSION,
  addVoxelPaletteColor,
  boxShapeCells,
  brushCells,
  clipVoxelCellsToBounds,
  copyVoxelSelection,
  cylinderBoundsCells,
  eraseVoxelCells,
  filterVoxelCellsByMask,
  interpolateStrokeCells,
  lineCells,
  normalizeVoxelBlockMask,
  normalizeVoxelHex,
  normalizeVoxelMaskBlock,
  paintVoxelCells,
  VOXEL_MASK_AIR,
  voxelMaskIsActive,
  pasteVoxelClipboard,
  placeVoxelCells,
  replaceVoxelColor,
  resizeVoxelVolume,
  selectionBounds,
  selectionFillCells,
  smoothVoxelCells,
  sphereBoundsCells,
  stackVoxelClipboard,
  transformVoxelClipboard,
  trimVoxelVolume,
  wandSelectionCells,
} from '../../engine/src/voxel-edit.js';
import {
  normalizeVoxelShape,
} from '../../engine/src/voxel-shapes.js';
import {
  isVoxelColorValue,
  normalizeVoxelPaletteValue,
} from '../../engine/src/voxel-blocks.js';
import {
  normalizeVoxelMinecraftRules,
  VOXEL_MINECRAFT_RULE_KEYS,
} from '../../engine/src/voxel-minecraft.js';
import {
  normalizeVoxelAutoGrow,
  normalizeVoxelBoundaryMode,
  normalizeVoxelBoundaryWallsFirst,
  normalizeVoxelBoundsAnchors,
  normalizeVoxelInfiniteWalls,
  normalizeVoxelMinDimensions,
} from '../../engine/src/scene-schema.js';

function byId(id) {
  return document.getElementById(id);
}

function cellKey(cell) {
  return `${cell.x ?? cell[0]},${cell.y ?? cell[1]},${cell.z ?? cell[2]}`;
}

function asCell(cell) {
  if (Array.isArray(cell)) return { x: cell[0], y: cell[1], z: cell[2] };
  return { x: cell.x, y: cell.y, z: cell.z };
}

// Speed only controls how fast Automatic keeps stamping while the mouse is
// held still. 100% remains twelve stamps per second; below it the curve is
// quadratic (speed/100)^2 so the 5% slider floor is one stamp every ~33 s
// instead of the old linear 0.6/s, while 25% = 0.75/s, 50% = 3/s, 100% = 12/s
// and 200% = 48/s. The numeric input still accepts 0.1..10000% and the very
// high end caps at 1200 stamps/s to keep the per-frame budget bounded.
export const BASE_STROKE_CELLS_PER_SECOND = 12;
export const MAX_AUTO_STROKE_CELLS_PER_SECOND = 1200;
const MAX_STROKE_SPEED = 10000;
// Brush modes in the panel's option order; plain 1-5 select directly and B
// cycles through them without leaving the pointer over the panel.
const BRUSH_MODE_ORDER = ['place', 'erase', 'paint', 'reshape', 'smooth'];
// Multi-cell Place stamps (sphere/cube radius > 0) record newly created cells
// and hide them from target raycasts for a configurable window (default
// 350 ms; 0 disables). The brush panel exposes this as "Ignore (ms)" and the
// value persists in localStorage across sessions.
const DEFAULT_SELF_IGNORE_MS = 350;
const MAX_SELF_IGNORE_MS = 10000;
const SELF_IGNORE_STORAGE_KEY = 'setpiece-voxel-self-ignore-ms';
function clampSelfIgnoreMs(value) {
  const number = Math.round(Number(value));
  if (!Number.isFinite(number)) return DEFAULT_SELF_IGNORE_MS;
  return Math.max(0, Math.min(MAX_SELF_IGNORE_MS, number));
}
function loadSelfIgnoreMs() {
  try {
    if (typeof localStorage === 'undefined') return DEFAULT_SELF_IGNORE_MS;
    const stored = localStorage.getItem(SELF_IGNORE_STORAGE_KEY);
    if (stored != null && stored !== '') return clampSelfIgnoreMs(Number(stored));
  } catch {}
  return DEFAULT_SELF_IGNORE_MS;
}
function saveSelfIgnoreMs(value) {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(SELF_IGNORE_STORAGE_KEY, String(clampSelfIgnoreMs(value)));
    }
  } catch {}
}
const HOTBAR_STORAGE_KEY = 'setpiece-voxel-hotbar-v1';
const MAX_HOTBAR_SLOTS = 12;
function loadStoredHotbar() {
  try {
    if (typeof localStorage === 'undefined') return [];
    const parsed = JSON.parse(localStorage.getItem(HOTBAR_STORAGE_KEY) || '[]');
    return Array.isArray(parsed) ? parsed.slice(0, MAX_HOTBAR_SLOTS) : [];
  } catch {
    return [];
  }
}
function saveStoredHotbar(list) {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(
        HOTBAR_STORAGE_KEY,
        JSON.stringify((Array.isArray(list) ? list : []).slice(0, MAX_HOTBAR_SLOTS)),
      );
    }
  } catch {}
}
export function strokeCellsPerSecond(speed) {
  const value = Number(speed);
  if (!Number.isFinite(value) || value <= 0) return 0;
  const clamped = Math.max(0.1, Math.min(MAX_STROKE_SPEED, value));
  return Math.min(
    MAX_AUTO_STROKE_CELLS_PER_SECOND,
    BASE_STROKE_CELLS_PER_SECOND * Math.pow(clamped / 100, 2),
  );
}

function uniqueCells(cells) {
  const seen = new Set();
  const out = [];
  for (const cell of cells) {
    const normalized = asCell(cell);
    // Coordinates are bounded by the 4096-cell edit limit plus a 32-cell brush
    // reach; a single exact integer key avoids thousands of string allocations
    // when deduplicating a large sphere footprint.
    const key = ((normalized.x + 32768) * 65536 + (normalized.y + 32768)) * 65536
      + (normalized.z + 32768);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(normalized);
  }
  return out;
}

function normalOffset(normal) {
  if (!Array.isArray(normal)) return [0, 1, 0];
  let axis = 0;
  if (Math.abs(normal[1]) > Math.abs(normal[axis])) axis = 1;
  if (Math.abs(normal[2]) > Math.abs(normal[axis])) axis = 2;
  const sign = (Number(normal[axis]) || 0) >= 0 ? 1 : -1;
  const offset = [0, 0, 0];
  offset[axis] = sign;
  return offset;
}

function faceNameFromNormal(normal) {
  if (!Array.isArray(normal)) return 'top';
  let axis = 0;
  if (Math.abs(normal[1]) > Math.abs(normal[axis])) axis = 1;
  if (Math.abs(normal[2]) > Math.abs(normal[axis])) axis = 2;
  const sign = (Number(normal[axis]) || 0) >= 0;
  if (axis === 0) return sign ? 'right' : 'left';
  if (axis === 1) return sign ? 'top' : 'bottom';
  return sign ? 'front' : 'back';
}

export function createVoxelStudio(host) {
  const dom = {
    root: byId('voxel-studio'),
    done: byId('voxel-done'),
    title: byId('voxel-title'),
    stats: byId('voxel-stats'),
    toolButtons: [...document.querySelectorAll('[data-voxel-tool]')],
    panels: [...document.querySelectorAll('[data-voxel-panel]')],
    mirrorButtons: [...document.querySelectorAll('[data-voxel-mirror]')],
    boundaryButtons: [...document.querySelectorAll('[data-voxel-boundary]')],
    boundaryWallsFirst: byId('voxel-boundary-walls-first'),
    infiniteWallsToggle: byId('voxel-infinite-walls'),
    outlineMode: byId('voxel-outline-mode'),
    outlinesRendered: byId('voxel-outlines-rendered'),
    viewSettings: byId('voxel-view-settings'),
    viewPopover: byId('voxel-view-popover'),
    viewClose: byId('voxel-view-close'),
    rulesSettings: byId('voxel-rules-settings'),
    rulesPopover: byId('voxel-rules-popover'),
    rulesClose: byId('voxel-rules-close'),
    ruleInputs: {
      flowingWater: byId('voxel-rule-flowing-water'),
      flowingLava: byId('voxel-rule-flowing-lava'),
      infiniteWater: byId('voxel-rule-infinite-water'),
      grassToDirt: byId('voxel-rule-grass-dirt'),
      blockConnections: byId('voxel-rule-connections'),
      animations: byId('voxel-rule-animations'),
    },
    renderButtons: [...document.querySelectorAll('[data-voxel-render]')],
    cameraButtons: [...document.querySelectorAll('[data-voxel-camera]')],
    animPlay: byId('voxel-anim-play'),
    animPause: byId('voxel-anim-pause'),
    animStop: byId('voxel-anim-stop'),
    boundsSettings: byId('voxel-bounds-settings'),
    boundsPopover: byId('voxel-bounds-popover'),
    boundsClose: byId('voxel-bounds-close'),
    boundsCancel: byId('voxel-bounds-cancel'),
    boundsApply: byId('voxel-bounds-apply'),
    boundsWidth: byId('voxel-bounds-width'),
    boundsHeight: byId('voxel-bounds-height'),
    boundsDepth: byId('voxel-bounds-depth'),
    boundsMinX: byId('voxel-bounds-min-x'),
    boundsMinY: byId('voxel-bounds-min-y'),
    boundsMinZ: byId('voxel-bounds-min-z'),
    boundsAutoGrow: byId('voxel-bounds-auto-grow'),
    boundsInfiniteWalls: byId('voxel-bounds-infinite-walls'),
    boundsAnchors: [...document.querySelectorAll('[data-bounds-anchor-axis]')],
    boundsHint: byId('voxel-bounds-hint'),
    trim: byId('voxel-trim'),
    undo: byId('voxel-undo'),
    redo: byId('voxel-redo'),
    blockKind: byId('voxel-block-kind'),
    slopeRow: byId('voxel-slope-row'),
    slopeHeight: byId('voxel-slope-height'),
    slopeDir: byId('voxel-slope-dir'),
    brushMode: byId('voxel-brush-mode'),
    brushShape: byId('voxel-brush-shape'),
    brushSize: byId('voxel-brush-size'),
    brushSizeInput: byId('voxel-brush-size-input'),
    brushPlacement: byId('voxel-brush-placement'),
    brushSpeed: byId('voxel-brush-speed'),
    brushSpeedInput: byId('voxel-brush-speed-input'),
    selfIgnoreMs: byId('voxel-self-ignore'),
    selfIgnoreMsInput: byId('voxel-self-ignore-input'),
    brushAxis: byId('voxel-brush-axis'),
    brushAxisRow: byId('voxel-brush-axis-row'),
    shapeKind: byId('voxel-shape-kind'),
    shapeOrigin: byId('voxel-shape-origin'),
    shapeBoxMode: byId('voxel-box-mode'),
    shapeBoxModeRow: byId('voxel-box-mode-row'),
    shapeAxis: byId('voxel-shape-axis'),
    shapeAxisRow: byId('voxel-shape-axis-row'),
    selectBox: byId('voxel-select-box'),
    selectCorners: byId('voxel-select-corners'),
    selectWand: byId('voxel-select-wand'),
    selectAll: byId('voxel-select-all'),
    selectClear: byId('voxel-select-clear'),
    fillMode: byId('voxel-fill-mode'),
    fillWallRow: byId('voxel-fill-wall-row'),
    fillWallButtons: [...document.querySelectorAll('[data-voxel-wall]')],
    fill: byId('voxel-fill'),
    replace: byId('voxel-replace'),
    deleteSel: byId('voxel-delete'),
    copy: byId('voxel-copy'),
    cut: byId('voxel-cut'),
    paste: byId('voxel-paste'),
    stackAxis: byId('voxel-stack-axis'),
    stackCount: byId('voxel-stack-count'),
    stack: byId('voxel-stack'),
    rotate: byId('voxel-rotate'),
    flipX: byId('voxel-flip-x'),
    flipZ: byId('voxel-flip-z'),
    selectionInfo: byId('voxel-selection-info'),
    paintMode: byId('voxel-paint-mode'),
    paintSize: byId('voxel-paint-size'),
    paintSizeInput: byId('voxel-paint-size-input'),
    paintSizeRow: byId('voxel-paint-size-row'),
    palette: byId('voxel-palette'),
    colorInput: byId('voxel-color-input'),
    colorAdd: byId('voxel-color-add'),
    colorRecolor: byId('voxel-color-recolor'),
    paletteLabel: byId('voxel-palette-label'),
    packImport: byId('voxel-pack-import'),
    packFile: byId('voxel-pack-file'),
    blockSearch: byId('voxel-block-search'),
    blockPackFilter: byId('voxel-block-pack-filter'),
    blockLibrary: byId('voxel-block-library'),
    libraryCount: byId('voxel-library-count'),
    packLicense: byId('voxel-pack-license'),
    hud: byId('voxel-hud'),
    terrainPlugin: byId('voxel-terrain-plugin'),
    terrainPreview: byId('voxel-terrain-preview'),
    terrainZoomIn: byId('voxel-terrain-zoom-in'),
    terrainZoomOut: byId('voxel-terrain-zoom-out'),
    terrainCenter: byId('voxel-terrain-center'),
    terrainOriginX: byId('voxel-terrain-origin-x'),
    terrainOriginY: byId('voxel-terrain-origin-y'),
    terrainOriginZ: byId('voxel-terrain-origin-z'),
    terrainUseSize: byId('voxel-terrain-use-size'),
    terrainWidth: byId('voxel-terrain-width'),
    terrainHeight: byId('voxel-terrain-height'),
    terrainDepth: byId('voxel-terrain-depth'),
    terrainSeed: byId('voxel-terrain-seed'),
    terrainRandom: byId('voxel-terrain-random'),
    terrainParams: byId('voxel-terrain-params'),
    terrainGenerate: byId('voxel-terrain-generate'),
    terrainAddPlugin: byId('voxel-terrain-add-plugin'),
    terrainPluginFile: byId('voxel-terrain-plugin-file'),
    terrainStatus: byId('voxel-terrain-status'),
    terrainPanel: document.querySelector('[data-voxel-panel="terrain"]'),
    maskSection: byId('voxel-mask-section'),
    maskMode: byId('voxel-mask-mode'),
    maskBlocks: byId('voxel-mask-blocks'),
    maskAddActive: byId('voxel-mask-add-active'),
    maskClear: byId('voxel-mask-clear'),
    maskInfo: byId('voxel-mask-info'),
    hotbar: byId('voxel-hotbar'),
    hotbarSlots: byId('voxel-hotbar-slots'),
    hotbarSave: byId('voxel-hotbar-save'),
  };

  const state = {
    active: false,
    objectId: null,
    cameraMode: 'orbit',
    tool: 'brush',
    blockKind: 'cube',
    slopeHeight: 2,
    slopeDir: '+x',
    brushMode: 'place',
    brushShape: 'cube',
    brushRadius: 0,
    brushPlacement: 'auto',
    brushSpeed: 100,
    selfIgnoreMs: loadSelfIgnoreMs(),
    brushAxis: 'y',
    shapeKind: 'box',
    shapeOrigin: 'corner',
    shapeBoxMode: 'fill',
    shapeAxis: 'y',
    paintMode: 'paint',
    paintRadius: 1,
    colorHex: '#ffffff',
    blockValue: null,
    swatchIndex: 0,
    selectedSwatch: 0,
    libraryEntries: [],
    libraryQuery: '',
    libraryPack: 'all',
    libraryLimit: 60,
    mirror: { x: false, y: false, z: false },
    boundaryMode: 'inside',
    boundaryWallsFirst: false,
    autoGrow: true,
    minDimensions: [1, 1, 1],
    boundsAnchors: ['center', 'center', 'center'],
    infiniteWalls: true,
    boundsOpen: false,
    viewOpen: false,
    rulesOpen: false,
    hover: null,
    previewCells: [],
    previewShape: null,
    previewKind: 'brush',
    anchor: null,
    shapeDrag: null,
    selectDrag: null,
    selectCorner: null,
    lastShapeError: null,
    selection: null, // { kind: 'box'|'cells'|'multi', regions: [...] }
    clipboard: null,
    clipboardOrigin: null,
    pastePending: false,
    stroke: null,
    selectionMode: 'box', // 'box' drag, 'corners' two separate clicks, 'wand'
    fillMode: 'solid',
    fillWalls: { '-x': true, '+x': true, '-y': true, '+y': true, '-z': true, '+z': true },
    paletteSignature: '',
    blockMask: normalizeVoxelBlockMask(null),
    maskBlocksSignature: '',
    hotbar: [],
    hotbarSeq: 0,
    terrainPlugins: [],
    terrainErrors: [],
    terrainPluginId: '',
    terrainParamValues: {},
    terrainSeed: 1337,
    terrainSize: TERRAIN_DEFAULT_DIMENSIONS.slice(),
    terrainOrigin: [0, 0, 0],
    terrainBusy: false,
    terrainMessage: '',
    terrainLiveBusy: false,
    terrainLivePending: false,
    terrainLiveTimer: 0,
    terrainLiveMessage: '',
    terrainLiveError: '',
    terrainPreview: {
      center: [0, 0],
      zoom: 1.15,
      lod: 2,
      tiles: new Map(),
      queue: [],
      inFlight: new Set(),
      generation: 0,
      draining: false,
      ready: false,
      busy: false,
      fallback: false,
      lastError: '',
      lastDrawMs: 0,
      lastTileMs: 0,
      missing: 0,
      visible: 0,
      cssWidth: 220,
      cssHeight: 148,
      dpr: 1,
      drag: null,
      hoverHandle: null,
      raf: 0,
      paramTimer: 0,
      signature: '',
      initialized: false,
    },
  };

  let bound = false;

  function object() {
    return state.objectId ? host.getObject(state.objectId) : null;
  }

  function volume() {
    return object()?.voxel || null;
  }

  function dims() {
    return volume()?.dimensions || [0, 0, 0];
  }

  function restrictCells(cells) {
    if (state.autoGrow !== false) return cells;
    return clipVoxelCellsToBounds(cells, dims());
  }

  function blockShapeCode() {
    if (state.blockKind === 'slab') return 'slab';
    if (state.blockKind === 'slab_top') return 'slab_top';
    if (state.blockKind === 'slope') {
      return `slope:${state.slopeDir}:${state.slopeHeight}`;
    }
    return 'cube';
  }

  function colorHex() {
    return normalizeVoxelHex(state.colorHex || '#ffffff');
  }

  function blockValue() {
    return normalizeVoxelPaletteValue(state.blockValue || colorHex(), colorHex());
  }

  function setActiveBlock(value) {
    const normalized = normalizeVoxelPaletteValue(value, colorHex());
    state.blockValue = normalized;
    if (isVoxelColorValue(normalized)) {
      state.colorHex = normalizeVoxelHex(normalized);
    } else {
      const info = host.getVoxelBlockInfo?.(normalized);
      if (info?.color) state.colorHex = normalizeVoxelHex(info.color, state.colorHex);
    }
    if (dom.colorInput) dom.colorInput.value = colorHex();
    syncPaletteSelection();
    renderPalette();
    syncLibrarySelection();
    refreshPreview();
  }

  function libraryEntries() {
    if (typeof host.getVoxelBlockLibrary !== 'function') return state.libraryEntries || [];
    return host.getVoxelBlockLibrary() || [];
  }

  function blockThumbElement(value, knownEntry = null) {
    const info = knownEntry || (isVoxelColorValue(value) ? null : host.getVoxelBlockInfo?.(value));
    const thumb = document.createElement('span');
    thumb.className = 'voxel-block-thumb';
    if (info?.thumbnail) {
      const image = document.createElement('img');
      image.src = info.thumbnail;
      image.alt = '';
      image.loading = 'lazy';
      image.decoding = 'async';
      image.draggable = false;
      thumb.appendChild(image);
    } else {
      const fallback = document.createElement('span');
      fallback.className = 'voxel-block-fallback';
      fallback.style.background = isVoxelColorValue(value)
        ? normalizeVoxelHex(value)
        : (info?.color || '#9aa0a6');
      thumb.appendChild(fallback);
    }
    return thumb;
  }

  function blockSwatchContent(button, value, knownEntry = null) {
    button.appendChild(blockThumbElement(value, knownEntry));
  }

  function blockDisplayColor(value) {
    if (value === VOXEL_MASK_AIR) return '#5b6470';
    if (isVoxelColorValue(value)) return normalizeVoxelHex(value, '#9aa0a6');
    const info = host.getVoxelBlockInfo?.(value);
    return normalizeVoxelHex(info?.color || '#9aa0a6', '#9aa0a6');
  }

  function blockDisplayName(value, { short = false } = {}) {
    if (value === VOXEL_MASK_AIR) return 'Air';
    const info = isVoxelColorValue(value) ? null : host.getVoxelBlockInfo?.(value);
    const name = info?.name || value;
    if (!short) return name;
    return String(name).replace(/^minecraft:/i, '');
  }

  function blockMaskValue(value) {
    return value === VOXEL_MASK_AIR ? VOXEL_MASK_AIR : normalizeVoxelMaskBlock(value);
  }

  function activeMask() {
    return normalizeVoxelBlockMask(state.blockMask);
  }

  function editMask() {
    const mask = activeMask();
    return voxelMaskIsActive(mask) ? mask : null;
  }

  function maskDescription(mask = state.blockMask) {
    const normalized = normalizeVoxelBlockMask(mask);
    if (normalized.mode === 'off') return 'Mask off';
    const names = normalized.blocks.map((block) => blockDisplayName(block));
    const verb = normalized.mode === 'only' ? 'Only replace' : 'Do not replace';
    return `${verb}: ${names.length ? names.join(', ') : 'no blocks'}`;
  }

  function maskShortDescription(mask = state.blockMask) {
    const normalized = normalizeVoxelBlockMask(mask);
    if (!voxelMaskIsActive(normalized)) return '';
    const verb = normalized.mode === 'only' ? 'only' : 'except';
    const names = normalized.blocks.slice(0, 3).map((block) => blockDisplayName(block, { short: true }));
    const more = normalized.blocks.length > 3 ? ` +${normalized.blocks.length - 3}` : '';
    return `mask ${verb} ${names.join('/')}${more}`;
  }

  function maskBlockCandidates() {
    const list = [VOXEL_MASK_AIR];
    const seen = new Set(list);
    const add = (value) => {
      const block = blockMaskValue(value);
      if (!block || seen.has(block)) return;
      seen.add(block);
      list.push(block);
    };
    for (const value of volume()?.palette || []) add(value);
    add(blockValue());
    for (const block of state.blockMask?.blocks || []) add(block);
    return list;
  }

  function renderMaskBlocks() {
    if (!dom.maskBlocks) return;
    const candidates = maskBlockCandidates();
    const mask = activeMask();
    const selected = new Set(mask.blocks);
    const signature = `${candidates.join('|')}#${[...selected].join('|')}`;
    if (signature === state.maskBlocksSignature) return;
    state.maskBlocksSignature = signature;
    dom.maskBlocks.replaceChildren();
    for (const block of candidates) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'voxel-mask-block';
      button.dataset.maskBlock = block;
      const on = selected.has(block);
      button.setAttribute('aria-pressed', String(on));
      const thumb = document.createElement('span');
      thumb.className = 'voxel-mask-thumb';
      if (block === VOXEL_MASK_AIR) {
        const airIcon = document.createElement('span');
        airIcon.className = 'voxel-mask-air-icon';
        thumb.appendChild(airIcon);
      } else {
        thumb.appendChild(blockThumbElement(block));
      }
      button.appendChild(thumb);
      const label = document.createElement('span');
      label.className = 'mask-name';
      label.textContent = blockDisplayName(block, { short: true });
      button.appendChild(label);
      const name = blockDisplayName(block);
      button.title = `${name}${on ? ' · in mask' : ' · add to mask'}`;
      button.addEventListener('click', () => toggleMaskBlock(block));
      dom.maskBlocks.appendChild(button);
    }
  }

  function syncMaskUI() {
    const mask = activeMask();
    if (dom.maskSection) dom.maskSection.hidden = state.tool === 'terrain';
    if (dom.maskMode) dom.maskMode.value = mask.mode;
    renderMaskBlocks();
    if (dom.maskBlocks) {
      for (const button of dom.maskBlocks.querySelectorAll('.voxel-mask-block')) {
        const on = mask.blocks.includes(button.dataset.maskBlock);
        button.setAttribute('aria-pressed', String(on));
      }
    }
    if (dom.maskInfo) {
      dom.maskInfo.textContent = maskDescription(mask);
      dom.maskInfo.title = maskDescription(mask);
    }
    if (dom.maskClear) dom.maskClear.disabled = mask.blocks.length === 0;
    if (dom.maskAddActive) {
      const activeBlock = blockMaskValue(blockValue());
      const on = mask.blocks.includes(activeBlock);
      dom.maskAddActive.setAttribute('aria-pressed', String(on));
      dom.maskAddActive.textContent = on ? '− Active block' : '+ Active block';
    }
  }

  function setBlockMask(mask) {
    state.blockMask = normalizeVoxelBlockMask(mask);
    syncMaskUI();
    syncHotbarActive();
    refreshPreview();
    host.requestRender(1);
    return { ...state.blockMask, blocks: state.blockMask.blocks.slice() };
  }

  function toggleMaskBlock(block) {
    const normalized = blockMaskValue(block);
    if (!normalized) return;
    const current = activeMask();
    const has = current.blocks.includes(normalized);
    const blocks = has
      ? current.blocks.filter((entry) => entry !== normalized)
      : [...current.blocks, normalized];
    // Picking a block while Mask is Off turns on "Only replace" so the choice
    // takes effect immediately; selecting the mode first still works because a
    // mode with zero blocks is a no-op mask.
    const mode = current.mode === 'off' ? (blocks.length ? 'only' : 'off') : current.mode;
    setBlockMask({ mode, blocks });
  }

  function normalizeHotbarPreset(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const tool = raw.tool === 'shape' ? 'shape' : (raw.tool === 'brush' ? 'brush' : '');
    if (!tool) return null;
    return {
      id: raw.id == null ? '' : String(raw.id),
      tool,
      blockValue: normalizeVoxelPaletteValue(raw.blockValue, '#ffffff'),
      blockKind: ['cube', 'slab', 'slab_top', 'slope'].includes(raw.blockKind) ? raw.blockKind : 'cube',
      slopeHeight: Math.max(1, Math.min(4, Math.trunc(Number(raw.slopeHeight) || 2))),
      slopeDir: ['+x', '-x', '+z', '-z'].includes(raw.slopeDir) ? raw.slopeDir : '+x',
      brushMode: ['place', 'erase', 'paint', 'reshape', 'smooth'].includes(raw.brushMode) ? raw.brushMode : 'place',
      brushShape: ['cube', 'sphere', 'cylinder', 'diamond'].includes(raw.brushShape) ? raw.brushShape : 'cube',
      brushRadius: Math.max(0, Math.min(32, Math.trunc(Number(raw.brushRadius) || 0))),
      brushAxis: ['x', 'y', 'z'].includes(raw.brushAxis) ? raw.brushAxis : 'y',
      brushPlacement: ['auto', 'moving', 'single'].includes(raw.brushPlacement) ? raw.brushPlacement : 'auto',
      brushSpeed: Math.max(0.1, Math.min(MAX_STROKE_SPEED, Math.round((Number(raw.brushSpeed) || 100) * 10) / 10)),
      shapeKind: ['box', 'sphere', 'cylinder', 'line'].includes(raw.shapeKind) ? raw.shapeKind : 'box',
      shapeOrigin: raw.shapeOrigin === 'center' ? 'center' : 'corner',
      shapeBoxMode: ['fill', 'hollow', 'walls'].includes(raw.shapeBoxMode) ? raw.shapeBoxMode : 'fill',
      shapeAxis: ['x', 'y', 'z'].includes(raw.shapeAxis) ? raw.shapeAxis : 'y',
      mask: normalizeVoxelBlockMask(raw.mask),
    };
  }

  function hotbarSignature(preset) {
    const p = normalizeHotbarPreset(preset);
    if (!p) return '';
    const common = [
      p.tool, p.blockValue, p.blockKind, p.slopeHeight, p.slopeDir,
      p.mask.mode, p.mask.blocks.slice().sort().join(','),
    ];
    if (p.tool === 'brush') {
      return JSON.stringify([
        ...common, p.brushMode, p.brushShape, p.brushRadius,
        p.brushAxis, p.brushPlacement, p.brushSpeed,
      ]);
    }
    return JSON.stringify([...common, p.shapeKind, p.shapeOrigin, p.shapeBoxMode, p.shapeAxis]);
  }

  function currentPresetSnapshot() {
    if (state.tool !== 'brush' && state.tool !== 'shape') return null;
    return normalizeHotbarPreset({
      id: '',
      tool: state.tool,
      blockValue: blockValue(),
      blockKind: state.blockKind,
      slopeHeight: state.slopeHeight,
      slopeDir: state.slopeDir,
      brushMode: state.brushMode,
      brushShape: state.brushShape,
      brushRadius: state.brushRadius,
      brushAxis: state.brushAxis,
      brushPlacement: state.brushPlacement,
      brushSpeed: state.brushSpeed,
      shapeKind: state.shapeKind,
      shapeOrigin: state.shapeOrigin,
      shapeBoxMode: state.shapeBoxMode,
      shapeAxis: state.shapeAxis,
      mask: state.blockMask,
    });
  }

  function currentHotbarSignature() {
    const snapshot = currentPresetSnapshot();
    return snapshot ? hotbarSignature(snapshot) : null;
  }

  function nextHotbarId() {
    let id = '';
    do {
      state.hotbarSeq += 1;
      id = `setup${state.hotbarSeq}`;
    } while (state.hotbar.some((preset) => preset.id === id));
    return id;
  }

  function persistHotbar() {
    saveStoredHotbar(state.hotbar);
  }

  function describeHotbarPreset(preset) {
    const p = normalizeHotbarPreset(preset);
    if (!p) return '';
    const shape = p.tool === 'brush' ? p.brushShape : p.shapeKind;
    const size = p.tool === 'brush' ? `r${p.brushRadius}` : p.shapeOrigin;
    const mode = p.tool === 'brush' ? p.brushMode : 'shape';
    const block = blockDisplayName(p.blockValue, { short: true });
    const blockShape = p.blockKind === 'cube'
      ? ''
      : ` ${p.blockKind === 'slope' ? `slope ${p.slopeDir}:${p.slopeHeight}` : p.blockKind}`;
    return `${p.tool === 'brush' ? 'Brush' : 'Shape'} · ${shape} ${size} · ${mode} · ${block}${blockShape} · ${maskDescription(p.mask)}`;
  }

  function hotbarModeAbbreviation(mode) {
    if (mode === 'erase') return 'ERASE';
    if (mode === 'paint') return 'PAINT';
    if (mode === 'reshape') return 'APPLY';
    if (mode === 'smooth') return 'SMTH';
    return 'PLACE';
  }

  function hotbarShapeSvg(shape, color) {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 26 26');
    svg.setAttribute('class', 'hotbar-shape');
    svg.setAttribute('aria-hidden', 'true');
    const safeColor = normalizeVoxelHex(color, '#9aa0a6');
    const add = (tag, attrs) => {
      const node = document.createElementNS(ns, tag);
      for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
      svg.appendChild(node);
      return node;
    };
    const outline = 'rgba(0,0,0,.72)';
    if (shape === 'sphere') {
      add('circle', { cx: 13, cy: 13, r: 10.5, fill: safeColor, stroke: outline, 'stroke-width': 1.2 });
      add('ellipse', { cx: 10, cy: 9.2, rx: 4.2, ry: 2.8, fill: '#ffffff', opacity: 0.28 });
    } else if (shape === 'cylinder') {
      add('path', {
        d: 'M4.5 7 L4.5 19 A8.5 4 0 0 0 21.5 19 L21.5 7 Z',
        fill: safeColor, stroke: outline, 'stroke-width': 1.2,
      });
      add('ellipse', { cx: 13, cy: 7, rx: 8.5, ry: 4, fill: safeColor, stroke: outline, 'stroke-width': 1.2 });
      add('ellipse', { cx: 13, cy: 7, rx: 6.3, ry: 2.5, fill: '#ffffff', opacity: 0.18 });
    } else if (shape === 'diamond') {
      add('polygon', { points: '13,2 24,13 13,24 2,13', fill: safeColor, stroke: outline, 'stroke-width': 1.2 });
      add('polygon', { points: '13,2 13,24 2,13', fill: '#000000', opacity: 0.2 });
    } else if (shape === 'line') {
      add('line', {
        x1: 5, y1: 21, x2: 21, y2: 5, stroke: outline,
        'stroke-width': 6.5, 'stroke-linecap': 'round', opacity: 0.35,
      });
      add('line', {
        x1: 5, y1: 21, x2: 21, y2: 5, stroke: safeColor,
        'stroke-width': 4.5, 'stroke-linecap': 'round',
      });
    } else {
      add('polygon', { points: '13,2 24,8 13,14 2,8', fill: safeColor, stroke: outline, 'stroke-width': 1.2 });
      add('polygon', { points: '2,8 13,14 13,25 2,19', fill: safeColor, stroke: outline, 'stroke-width': 1.2 });
      add('polygon', { points: '24,8 13,14 13,25 24,19', fill: safeColor, stroke: outline, 'stroke-width': 1.2 });
      add('polygon', { points: '2,8 13,14 13,25 2,19', fill: '#000000', opacity: 0.26 });
      add('polygon', { points: '24,8 13,14 13,25 24,19', fill: '#000000', opacity: 0.42 });
    }
    return svg;
  }

  function renderHotbar() {
    if (!dom.hotbarSlots) return;
    dom.hotbarSlots.replaceChildren();
    for (let index = 0; index < state.hotbar.length; index += 1) {
      const preset = state.hotbar[index];
      const wrap = document.createElement('div');
      wrap.className = 'voxel-hotbar-slot-wrap';
      const slot = document.createElement('button');
      slot.type = 'button';
      slot.className = 'voxel-hotbar-slot';
      slot.dataset.hotbarId = preset.id;
      slot.dataset.hotbarIndex = String(index + 1);
      slot.setAttribute('aria-pressed', 'false');
      const title = `Alt+${index + 1}. ${describeHotbarPreset(preset)}`;
      slot.title = title;
      slot.setAttribute('aria-label', title);
      slot.addEventListener('click', () => applyHotbarPreset(preset));

      const icon = document.createElement('span');
      icon.className = 'hotbar-icon';
      const shapeName = preset.tool === 'brush' ? preset.brushShape : preset.shapeKind;
      icon.appendChild(hotbarShapeSvg(shapeName, blockDisplayColor(preset.blockValue)));
      const mode = document.createElement('span');
      mode.className = 'hotbar-mode';
      mode.textContent = preset.tool === 'brush' ? hotbarModeAbbreviation(preset.brushMode) : 'SHAPE';
      icon.appendChild(mode);
      const size = document.createElement('span');
      size.className = 'hotbar-size';
      size.textContent = preset.tool === 'brush'
        ? `r${preset.brushRadius}`
        : (preset.shapeKind === 'sphere' ? 'sph' : preset.shapeKind === 'cylinder' ? 'cyl' : preset.shapeKind === 'line' ? 'line' : 'box');
      icon.appendChild(size);
      const blockChip = document.createElement('span');
      blockChip.className = 'hotbar-block';
      blockChip.appendChild(blockThumbElement(preset.blockValue));
      icon.appendChild(blockChip);
      const mask = normalizeVoxelBlockMask(preset.mask);
      if (voxelMaskIsActive(mask)) {
        const badge = document.createElement('span');
        badge.className = `hotbar-mask ${mask.mode === 'except' ? 'mode-except' : 'mode-only'}`;
        badge.title = maskDescription(mask);
        for (const block of mask.blocks.slice(0, 2)) {
          const chip = document.createElement('span');
          chip.className = 'hotbar-mask-chip';
          if (block === VOXEL_MASK_AIR) {
            const airIcon = document.createElement('span');
            airIcon.className = 'voxel-mask-air-icon';
            chip.appendChild(airIcon);
          } else {
            chip.appendChild(blockThumbElement(block));
          }
          badge.appendChild(chip);
        }
        icon.appendChild(badge);
      }
      slot.appendChild(icon);
      wrap.appendChild(slot);

      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'voxel-hotbar-remove';
      remove.textContent = '×';
      remove.title = 'Remove setup from hotbar';
      remove.setAttribute('aria-label', `Remove ${describeHotbarPreset(preset)}`);
      remove.addEventListener('click', (event) => {
        event.stopPropagation();
        removeHotbarPreset(preset.id);
      });
      wrap.appendChild(remove);
      dom.hotbarSlots.appendChild(wrap);
    }
    syncHotbarActive();
  }

  function syncHotbarActive() {
    if (dom.hotbarSave) {
      const canSave = state.tool === 'brush' || state.tool === 'shape';
      dom.hotbarSave.disabled = !canSave;
      dom.hotbarSave.title = canSave
        ? 'Save the current brush or shape setup, block and mask to the hotbar'
        : 'Switch to Brush or Shapes to save a setup';
    }
    if (!dom.hotbarSlots) return;
    const signature = currentHotbarSignature();
    for (const wrap of dom.hotbarSlots.children) {
      const slot = wrap.querySelector?.('.voxel-hotbar-slot');
      if (!slot) continue;
      const preset = state.hotbar.find((entry) => entry.id === slot.dataset.hotbarId);
      slot.setAttribute('aria-pressed', String(Boolean(preset && signature && hotbarSignature(preset) === signature)));
    }
  }

  function saveCurrentToHotbar() {
    const snapshot = currentPresetSnapshot();
    if (!snapshot) {
      host.notify?.('Switch to Brush or Shapes to save a setup');
      return null;
    }
    const signature = hotbarSignature(snapshot);
    const existing = state.hotbar.find((preset) => hotbarSignature(preset) === signature);
    if (existing) {
      syncHotbarActive();
      return existing;
    }
    if (state.hotbar.length >= MAX_HOTBAR_SLOTS) {
      host.notify?.(`Hotbar is full (${MAX_HOTBAR_SLOTS} setups)`);
      return null;
    }
    const preset = { ...snapshot, id: nextHotbarId() };
    state.hotbar.push(preset);
    persistHotbar();
    renderHotbar();
    host.requestRender(1);
    return preset;
  }

  function applyHotbarPreset(preset) {
    const normalized = normalizeHotbarPreset(preset);
    if (!normalized) return false;
    setTool(normalized.tool);
    state.blockKind = normalized.blockKind;
    state.slopeHeight = normalized.slopeHeight;
    state.slopeDir = normalized.slopeDir;
    if (normalized.tool === 'brush') {
      state.brushMode = normalized.brushMode;
      state.brushShape = normalized.brushShape;
      state.brushRadius = normalized.brushRadius;
      state.brushAxis = normalized.brushAxis;
      state.brushPlacement = normalized.brushPlacement;
      state.brushSpeed = normalized.brushSpeed;
    } else {
      state.shapeKind = normalized.shapeKind;
      state.shapeOrigin = normalized.shapeOrigin;
      state.shapeBoxMode = normalized.shapeBoxMode;
      state.shapeAxis = normalized.shapeAxis;
    }
    state.blockMask = normalizeVoxelBlockMask(normalized.mask);
    state.shapeDrag = null;
    state.selectDrag = null;
    state.anchor = null;
    state.pastePending = false;
    setActiveBlock(normalized.blockValue);
    syncControls();
    refreshPreview();
    host.requestRender(1);
    return true;
  }

  function removeHotbarPreset(id) {
    const index = state.hotbar.findIndex((preset) => preset.id === id);
    if (index < 0) return false;
    state.hotbar.splice(index, 1);
    persistHotbar();
    renderHotbar();
    return true;
  }

  function initializeHotbar() {
    const loaded = loadStoredHotbar()
      .map((raw) => normalizeHotbarPreset(raw))
      .filter(Boolean);
    for (const preset of loaded) {
      if (!preset.id) continue;
      const match = /^setup(\d+)$/.exec(preset.id);
      if (match) state.hotbarSeq = Math.max(state.hotbarSeq, Number(match[1]));
    }
    const used = new Set();
    for (const preset of loaded) {
      let id = preset.id;
      if (!id || used.has(id)) {
        state.hotbarSeq += 1;
        id = `setup${state.hotbarSeq}`;
        while (used.has(id)) {
          state.hotbarSeq += 1;
          id = `setup${state.hotbarSeq}`;
        }
        preset.id = id;
      }
      used.add(id);
      state.hotbar.push(preset);
    }
    saveStoredHotbar(state.hotbar);
  }

  initializeHotbar();

  function syncLibrarySelection() {
    if (!dom.blockLibrary) return;
    const active = blockValue();
    for (const button of dom.blockLibrary.querySelectorAll('.voxel-block-swatch')) {
      button.classList.toggle('selected', button.dataset.blockId === active);
    }
  }

  function updateLibraryPackFilter(entries) {
    if (!dom.blockPackFilter) return;
    const packs = new Map();
    for (const entry of entries) {
      const id = entry.packId || 'project';
      if (!packs.has(id)) {
        packs.set(id, {
          id,
          name: entry.packName || (id === 'project' ? 'Project blocks' : id),
          license: entry.packLicense || entry.license || null,
          builtin: entry.builtin === true,
          count: 0,
        });
      }
      packs.get(id).count += 1;
    }
    const current = state.libraryPack || 'all';
    const dropdown = dom.blockPackFilter;
    dropdown.replaceChildren();
    const all = document.createElement('option');
    all.value = 'all';
    all.textContent = `All (${entries.length})`;
    dropdown.appendChild(all);
    for (const pack of packs.values()) {
      const option = document.createElement('option');
      option.value = pack.id;
      option.textContent = `${pack.name} (${pack.count})`;
      dropdown.appendChild(option);
    }
    dropdown.value = packs.has(current) ? current : 'all';
    state.libraryPack = dropdown.value;
    if (dom.packLicense) {
      const pack = packs.get(state.libraryPack);
      if (pack) {
        dom.packLicense.textContent = pack.license
          ? `${pack.name} · ${pack.license}`
          : `${pack.name} · ${pack.count} blocks`;
      } else {
        const bundled = entries.find((entry) => entry.builtin && entry.packLicense);
        if (bundled) {
          dom.packLicense.textContent = `Bundled: ${bundled.packName || 'texture pack'} · ${bundled.packLicense}`;
        } else {
          dom.packLicense.textContent = entries.length ? `${entries.length} blocks` : '';
        }
      }
    }
  }

  function renderBlockLibrary({ resetScroll = false } = {}) {
    if (!dom.blockLibrary) return;
    const entries = state.libraryEntries || [];
    const query = String(state.libraryQuery || '').trim().toLowerCase();
    const packId = state.libraryPack || 'all';
    const filtered = entries.filter((entry) => {
      if (packId !== 'all' && (entry.packId || 'project') !== packId) return false;
      if (!query) return true;
      return String(entry.name || '').toLowerCase().includes(query)
        || String(entry.id || '').toLowerCase().includes(query);
    });
    const active = blockValue();
    const previousScroll = resetScroll ? 0 : dom.blockLibrary.scrollTop;
    dom.blockLibrary.replaceChildren();
    if (!filtered.length) {
      const empty = document.createElement('div');
      empty.className = 'voxel-library-empty';
      empty.textContent = entries.length ? 'No matching blocks' : 'Loading blocks…';
      dom.blockLibrary.appendChild(empty);
    }
    for (const entry of filtered) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'voxel-block-swatch';
      button.title = `${entry.name || entry.id} · ${entry.id}`;
      button.dataset.blockId = entry.id;
      if (entry.id === active) button.classList.add('selected');
      blockSwatchContent(button, entry.id, entry);
      button.addEventListener('click', () => pickLibraryBlock(entry));
      dom.blockLibrary.appendChild(button);
    }
    if (dom.libraryCount) {
      if (!filtered.length) dom.libraryCount.textContent = '';
      else if (filtered.length !== entries.length) {
        dom.libraryCount.textContent = `${filtered.length} of ${entries.length} blocks`;
      } else {
        dom.libraryCount.textContent = `${entries.length} block${entries.length === 1 ? '' : 's'}`;
      }
    }
    dom.blockLibrary.scrollTop = previousScroll;
  }


  function pickLibraryBlock(entry) {
    if (!entry?.id) return;
    const result = host.useVoxelBlock?.(entry) || entry;
    const id = result?.id || entry.id;
    state.blockValue = id;
    const info = host.getVoxelBlockInfo?.(id);
    if (info?.color) state.colorHex = normalizeVoxelHex(info.color, state.colorHex);
    if (dom.colorInput) dom.colorInput.value = colorHex();
    const v = volume();
    if (v) state.paletteSignature = (v.palette || []).join('|');
    syncPaletteSelection();
    renderPalette();
    syncLibrarySelection();
    updateStats();
    refreshPreview();
    host.requestRender(1);
  }

  function refreshLibrary() {
    state.libraryEntries = libraryEntries();
    updateLibraryPackFilter(state.libraryEntries);
    if (!state.libraryQuery && dom.blockSearch) state.libraryQuery = '';
    renderBlockLibrary();
    renderPalette();
  }

  function currentCells() {
    const v = volume();
    return v?.cells || [];
  }

  function boxRegion(min, max) {
    return { kind: 'box', min: min.slice(), max: max.slice() };
  }

  function cellsRegion(cells) {
    return { kind: 'cells', cells: uniqueCells(cells) };
  }

  function selectionRegions(sel = state.selection) {
    if (!sel) return [];
    if (Array.isArray(sel.regions) && sel.regions.length) return sel.regions;
    if (sel.kind === 'box' && sel.min && sel.max) return [boxRegion(sel.min, sel.max)];
    if (sel.kind === 'cells' && sel.cells?.length) return [cellsRegion(sel.cells)];
    return [];
  }

  function selectionFromRegions(regions) {
    const clean = [];
    for (const region of regions || []) {
      if (!region) continue;
      if (region.kind === 'box' && region.min && region.max) {
        clean.push(boxRegion(region.min, region.max));
      } else if (region.kind === 'cells' && region.cells?.length) {
        const cells = uniqueCells(region.cells);
        if (cells.length) clean.push({ kind: 'cells', cells });
      }
    }
    if (!clean.length) return null;
    if (clean.length === 1) {
      const [region] = clean;
      if (region.kind === 'box') return { kind: 'box', min: region.min, max: region.max, regions: clean };
      return { kind: 'cells', cells: region.cells, regions: clean };
    }
    return { kind: 'multi', regions: clean };
  }

  function regionBounds(region) {
    if (!region) return null;
    if (region.kind === 'box') return { min: region.min, max: region.max };
    return selectionBounds(region.cells || []);
  }

  function selectionBoundsFor(sel = state.selection) {
    let min = null;
    let max = null;
    for (const region of selectionRegions(sel)) {
      const bounds = regionBounds(region);
      if (!bounds) continue;
      if (!min) {
        min = bounds.min.slice();
        max = bounds.max.slice();
      } else {
        for (let axis = 0; axis < 3; axis++) {
          min[axis] = Math.min(min[axis], bounds.min[axis]);
          max[axis] = Math.max(max[axis], bounds.max[axis]);
        }
      }
    }
    return min ? { min, max } : null;
  }

  function cellInRegion(cell, region) {
    if (!region) return false;
    if (region.kind === 'box') {
      return cell.x >= region.min[0] && cell.x <= region.max[0]
        && cell.y >= region.min[1] && cell.y <= region.max[1]
        && cell.z >= region.min[2] && cell.z <= region.max[2];
    }
    return false;
  }

  function selectedCells() {
    const sel = state.selection;
    const v = volume();
    if (!sel || !v) return [];
    const regions = selectionRegions(sel);
    const boxes = regions.filter((region) => region.kind === 'box');
    const explicit = new Set();
    for (const region of regions) {
      if (region.kind !== 'cells') continue;
      for (const cell of region.cells || []) explicit.add(cellKey(asCell(cell)));
    }
    return (v.cells || []).filter((cell) => (
      explicit.has(cellKey(cell)) || boxes.some((box) => cellInRegion(cell, box))
    ));
  }

  function selectionModifierMode(event) {
    if (event?.altKey) return 'subtract';
    if (event?.shiftKey || event?.ctrlKey || event?.metaKey) return 'add';
    return 'replace';
  }

  function applySelectionRegion(region, mode = 'replace') {
    if (!region) return;
    if (mode === 'replace') {
      state.selection = selectionFromRegions([region]);
      if (state.autoGrow === false) clampSelectionToVolume();
      return;
    }
    if (mode === 'add') {
      state.selection = selectionFromRegions([...selectionRegions(), region]);
      if (state.autoGrow === false) clampSelectionToVolume();
      return;
    }
    // Subtract removes the intersecting occupied cells from the current
    // selection. Boxes collapse to explicit cells after a subtraction so the
    // remaining set stays exact.
    const before = selectedCells();
    if (!before.length) return;
    const remove = new Set();
    if (region.kind === 'box') {
      for (const cell of before) if (cellInRegion(cell, region)) remove.add(cellKey(cell));
    } else {
      for (const cell of region.cells || []) remove.add(cellKey(asCell(cell)));
    }
    if (!remove.size) return;
    const remaining = before.filter((cell) => !remove.has(cellKey(cell)));
    state.selection = remaining.length ? selectionFromRegions([cellsRegion(remaining)]) : null;
    if (state.autoGrow === false) clampSelectionToVolume();
  }

  function clampSelectionToVolume() {
    if (!state.selection) return;
    const d = volume()?.dimensions || [0, 0, 0];
    const regions = [];
    for (const region of selectionRegions()) {
      if (region.kind === 'box') {
        const min = [0, 1, 2].map((axis) => Math.max(0, Math.min(d[axis] - 1, region.min[axis])));
        const max = [0, 1, 2].map((axis) => Math.max(0, Math.min(d[axis] - 1, region.max[axis])));
        if (min.some((value, axis) => value > max[axis])) continue;
        regions.push(boxRegion(min, max));
      } else {
        const cells = (region.cells || []).filter((cell) => (
          cell.x >= 0 && cell.x < d[0] && cell.y >= 0 && cell.y < d[1] && cell.z >= 0 && cell.z < d[2]
        ));
        if (cells.length) regions.push(cellsRegion(cells));
      }
    }
    state.selection = selectionFromRegions(regions);
  }

  function mirrorCells(cells, { unique = true } = {}) {
    const v = volume();
    if (!v || (!state.mirror.x && !state.mirror.y && !state.mirror.z)) {
      return unique ? uniqueCells(cells) : cells;
    }
    const d = v.dimensions || [0, 0, 0];
    const cx = d[0] - 1;
    const cy = d[1] - 1;
    const cz = d[2] - 1;
    const out = [];
    for (const cell of cells) {
      const base = asCell(cell);
      const xs = state.mirror.x ? [base.x, cx - base.x] : [base.x];
      const ys = state.mirror.y ? [base.y, cy - base.y] : [base.y];
      const zs = state.mirror.z ? [base.z, cz - base.z] : [base.z];
      for (const x of xs) for (const y of ys) for (const z of zs) out.push({ x, y, z });
    }
    return unique ? uniqueCells(out) : out;
  }

  function placementCell(hit) {
    if (!hit?.cell) return null;
    if (hit.empty) return [hit.cell[0], hit.cell[1], hit.cell[2]];
    const offset = normalOffset(hit.normal);
    return [hit.cell[0] + offset[0], hit.cell[1] + offset[1], hit.cell[2] + offset[2]];
  }

  function cellBrush(center, { shape, radius, axis }) {
    const raw = brushCells(center, { shape, radius, axis });
    const mirroring = state.mirror.x || state.mirror.y || state.mirror.z;
    return restrictCells(mirroring ? mirrorCells(raw) : raw);
  }

  function syncPaletteSelection() {
    const v = volume();
    const palette = v?.palette || [];
    const value = blockValue();
    const index = palette.findIndex((entry) => (
      String(entry) === value
      || (value.startsWith('#') && String(entry).toLowerCase() === value)
    ));
    state.swatchIndex = index;
    if (index >= 0) state.selectedSwatch = index;
    if (dom.colorInput) dom.colorInput.value = colorHex();
    if (dom.paletteLabel) {
      const info = isVoxelColorValue(value) ? null : host.getVoxelBlockInfo?.(value);
      const name = info?.name && info.name !== value ? `${info.name} (${value})` : value;
      dom.paletteLabel.textContent = `${name}${index >= 0 ? ` · slot ${index + 1}` : ' · not in palette'}`;
    }
  }

  function renderPalette() {
    if (!dom.palette) return;
    const v = volume();
    const palette = v?.palette || [];
    const active = blockValue();
    dom.palette.replaceChildren();
    if (!palette.length) {
      const empty = document.createElement('div');
      empty.className = 'voxel-palette-empty';
      empty.textContent = 'No blocks yet';
      dom.palette.appendChild(empty);
    }
    palette.forEach((value, index) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'voxel-swatch';
      button.title = `${value} · slot ${index + 1}`;
      button.dataset.color = value;
      button.dataset.index = String(index);
      blockSwatchContent(button, value);
      const selected = String(value) === active
        || (active.startsWith('#') && String(value).toLowerCase() === active);
      if (selected) button.classList.add('selected');
      button.addEventListener('click', () => {
        state.selectedSwatch = index;
        setActiveBlock(value);
        refreshPreview();
        host.requestRender(1);
      });
      dom.palette.appendChild(button);
    });
    syncPaletteSelection();
    syncMaskUI();
  }

  function updateStats() {
    const v = volume();
    if (!v) return;
    const stats = host.voxelStats?.(object()) || {};
    const dimensions = (v.dimensions || [0, 0, 0]).join('×');
    const parts = [`${dimensions}`, `${v.cells?.length || 0} cells`];
    if (stats.faces != null) parts.push(`${stats.faces} faces`);
    if (dom.stats) dom.stats.textContent = parts.join(' · ');
    if (dom.title) dom.title.textContent = object()?.name || 'Voxel';
  }

  function updateSelectionInfo() {
    if (!dom.selectionInfo) return;
    const sel = state.selection;
    if (!sel) {
      dom.selectionInfo.textContent = 'No selection';
      return;
    }
    const bounds = selectionBoundsFor(sel);
    if (!bounds) {
      dom.selectionInfo.textContent = 'No selection';
      return;
    }
    const count = selectedCells().length;
    const regions = selectionRegions(sel).length;
    dom.selectionInfo.textContent = `Selection ${bounds.min.join(',')} → ${bounds.max.join(',')} · ${count} cells${regions > 1 ? ` · ${regions} regions` : ''}`;
  }

  // --- terrain generation panel --------------------------------------------

  function terrainPlugin() {
    if (!state.terrainPlugins.length) return null;
    return state.terrainPlugins.find((plugin) => plugin.id === state.terrainPluginId)
      || state.terrainPlugins[0];
  }

  function terrainParamStore(plugin) {
    if (!plugin) return {};
    if (!state.terrainParamValues[plugin.id] || typeof state.terrainParamValues[plugin.id] !== 'object') {
      state.terrainParamValues[plugin.id] = { ...(plugin.defaults || {}) };
    }
    const store = state.terrainParamValues[plugin.id];
    for (const def of plugin.parameters || []) {
      if (!(def.key in store)) store[def.key] = def.default;
      else store[def.key] = coerceTerrainParameterValue(def, store[def.key]);
    }
    return store;
  }

  const TERRAIN_PREVIEW_SAMPLES = 48;

  function terrainPreviewSignature() {
    const plugin = terrainPlugin();
    if (!plugin) return '';
    const params = terrainParamStore(plugin);
    return [
      plugin.id,
      normalizeTerrainSeed(state.terrainSeed),
      state.terrainSize[1],
      state.terrainOrigin[1],
      JSON.stringify(params),
    ].join('|');
  }

  function terrainPreviewLodForZoom(zoom) {
    if (zoom >= 1.9) return 1;
    if (zoom >= 0.72) return 2;
    if (zoom >= 0.32) return 4;
    return 8;
  }

  function terrainPreviewJob(tx, tz, lod, signature) {
    const tileWorld = TERRAIN_PREVIEW_SAMPLES * lod;
    return {
      tx,
      tz,
      lod,
      tileWorld,
      worldX: tx * tileWorld,
      worldZ: tz * tileWorld,
      centerX: tx * tileWorld + Math.floor(tileWorld / 2),
      centerZ: tz * tileWorld + Math.floor(tileWorld / 2),
      key: `${signature}|${lod}|${tx}|${tz}`,
    };
  }

  function terrainPreviewVisibleJobs(signature) {
    const p = state.terrainPreview;
    const lod = p.lod;
    const tileWorld = TERRAIN_PREVIEW_SAMPLES * lod;
    const halfW = p.cssWidth / (2 * p.zoom);
    const halfH = p.cssHeight / (2 * p.zoom);
    const left = p.center[0] - halfW;
    const right = p.center[0] + halfW;
    const top = p.center[1] - halfH;
    const bottom = p.center[1] + halfH;
    const tx0 = Math.floor(left / tileWorld);
    const tx1 = Math.floor((right - 1e-6) / tileWorld);
    const tz0 = Math.floor(top / tileWorld);
    const tz1 = Math.floor((bottom - 1e-6) / tileWorld);
    const jobs = [];
    for (let tz = tz0; tz <= tz1; tz += 1) {
      for (let tx = tx0; tx <= tx1; tx += 1) {
        jobs.push(terrainPreviewJob(tx, tz, lod, signature));
      }
    }
    return jobs;
  }

  function terrainPreviewResizeCanvas() {
    const canvas = dom.terrainPreview;
    if (!canvas) return false;
    const rect = canvas.getBoundingClientRect();
    let cssWidth = Math.round(rect.width);
    let cssHeight = Math.round(rect.height);
    if (cssWidth < 32 || cssHeight < 32) {
      cssWidth = 220;
      cssHeight = 148;
    }
    const dpr = Math.max(1, Math.min(2, Number(globalThis.devicePixelRatio) || 1));
    const backingWidth = Math.max(1, Math.round(cssWidth * dpr));
    const backingHeight = Math.max(1, Math.round(cssHeight * dpr));
    if (canvas.width !== backingWidth) canvas.width = backingWidth;
    if (canvas.height !== backingHeight) canvas.height = backingHeight;
    const p = state.terrainPreview;
    p.cssWidth = cssWidth;
    p.cssHeight = cssHeight;
    p.dpr = dpr;
    return true;
  }

  function terrainPreviewScheduleDraw() {
    const p = state.terrainPreview;
    if (p.raf) return;
    if (!state.active || state.tool !== 'terrain') return;
    const raf = globalThis.requestAnimationFrame;
    if (typeof raf === 'function') {
      p.raf = raf(() => {
        p.raf = 0;
        drawTerrainPreview();
      });
    } else {
      p.raf = setTimeout(() => {
        p.raf = 0;
        drawTerrainPreview();
      }, 0);
    }
  }

  function terrainPreviewParamEdited() {
    const p = state.terrainPreview;
    if (p.paramTimer) clearTimeout(p.paramTimer);
    p.paramTimer = setTimeout(() => {
      p.paramTimer = 0;
      terrainPreviewScheduleDraw();
    }, 90);
    scheduleTerrainLiveUpdate();
  }

  // Debounced, single-flight live update of the voxel volume in the world
  // view. Any input, selection move/resize or map pan schedules it; the
  // Generate button only commits the live session in one undo step.
  function cancelTerrainLiveUpdate() {
    if (state.terrainLiveTimer) {
      clearTimeout(state.terrainLiveTimer);
      state.terrainLiveTimer = 0;
    }
    state.terrainLivePending = false;
  }

  function scheduleTerrainLiveUpdate({ immediate = false, delay = 120 } = {}) {
    if (!state.active || state.tool !== 'terrain' || state.terrainBusy || state.terrainLiveBusy) {
      if (state.terrainLiveBusy) state.terrainLivePending = true;
      return;
    }
    if (typeof host.previewTerrainInWorld !== 'function' || !terrainPlugin()) return;
    if (state.terrainLiveTimer) {
      clearTimeout(state.terrainLiveTimer);
      state.terrainLiveTimer = 0;
    }
    if (immediate) {
      void runTerrainLiveUpdate();
      return;
    }
    state.terrainLiveTimer = setTimeout(() => {
      state.terrainLiveTimer = 0;
      void runTerrainLiveUpdate();
    }, delay);
  }

  async function runTerrainLiveUpdate() {
    if (!state.active || state.tool !== 'terrain' || state.terrainBusy || state.terrainLiveBusy) {
      if (state.terrainLiveBusy) state.terrainLivePending = true;
      return;
    }
    const plugin = terrainPlugin();
    if (!plugin || typeof host.previewTerrainInWorld !== 'function') return;
    state.terrainLiveBusy = true;
    state.terrainMessage = '';
    state.terrainLiveError = '';
    renderTerrainStatus();
    try {
      const result = await host.previewTerrainInWorld({
        objectId: state.objectId,
        pluginId: plugin.id,
        seed: state.terrainSeed,
        origin: state.terrainOrigin.slice(),
        dimensions: state.terrainSize.slice(),
        params: { ...terrainParamStore(plugin) },
      });
      if (result) {
        state.terrainLiveError = '';
        state.terrainLiveMessage = `Live ${result.dimensions.join('×')} @ ${result.origin.join(',')} · ${Number(result.cells).toLocaleString()} cells · ${Math.round(Number(result.elapsedMs) || 0)} ms`;
        // The host resized the volume; keep the selection inputs authoritative
        // (live pan/resize already updated them) and refresh the stats HUD.
        updateStats();
      }
    } catch (error) {
      state.terrainLiveError = error?.message || String(error);
      state.terrainLiveMessage = '';
    } finally {
      state.terrainLiveBusy = false;
      renderTerrainStatus();
      if (state.terrainLivePending) {
        state.terrainLivePending = false;
        scheduleTerrainLiveUpdate({ immediate: true });
      }
      host.requestRender?.(1);
    }
  }

  function terrainPreviewScreenToWorld(x, y) {
    const p = state.terrainPreview;
    return [
      p.center[0] + (x - p.cssWidth / 2) / p.zoom,
      p.center[1] + (y - p.cssHeight / 2) / p.zoom,
    ];
  }

  function terrainPreviewWorldToScreen(wx, wz) {
    const p = state.terrainPreview;
    return [
      (wx - p.center[0]) * p.zoom + p.cssWidth / 2,
      (wz - p.center[1]) * p.zoom + p.cssHeight / 2,
    ];
  }

  function terrainSelectionWorldRect() {
    const [width, height, depth] = state.terrainSize;
    const [ox, oy, oz] = state.terrainOrigin;
    return {
      x: ox - Math.floor(width / 2),
      z: oz - Math.floor(depth / 2),
      width,
      height,
      depth,
      centerX: ox,
      centerY: oy,
      centerZ: oz,
    };
  }

  const TERRAIN_RESIZE_HANDLE_PX = 9;

  function terrainSelectionScreenRect() {
    const selection = terrainSelectionWorldRect();
    const p = state.terrainPreview;
    const [sx, sy] = terrainPreviewWorldToScreen(selection.x, selection.z);
    return {
      x: sx,
      y: sy,
      width: selection.width * p.zoom,
      height: selection.depth * p.zoom,
    };
  }

  function terrainSelectionHandleAt(x, y) {
    const rect = terrainSelectionScreenRect();
    const nearLeft = Math.abs(x - rect.x) <= TERRAIN_RESIZE_HANDLE_PX;
    const nearRight = Math.abs(x - (rect.x + rect.width)) <= TERRAIN_RESIZE_HANDLE_PX;
    const nearTop = Math.abs(y - rect.y) <= TERRAIN_RESIZE_HANDLE_PX;
    const nearBottom = Math.abs(y - (rect.y + rect.height)) <= TERRAIN_RESIZE_HANDLE_PX;
    if (nearLeft && nearTop) return 'nw';
    if (nearRight && nearTop) return 'ne';
    if (nearLeft && nearBottom) return 'sw';
    if (nearRight && nearBottom) return 'se';
    return null;
  }

  function terrainHandleCursor(handle) {
    if (handle === 'nw' || handle === 'se') return 'nwse-resize';
    if (handle === 'ne' || handle === 'sw') return 'nesw-resize';
    return null;
  }

  function applyTerrainPreviewHover(x, y) {
    const canvas = dom.terrainPreview;
    const p = state.terrainPreview;
    const handle = terrainSelectionHandleAt(x, y);
    const inside = terrainPreviewPointInSelection(x, y);
    p.hoverHandle = handle;
    if (canvas) {
      const cursor = terrainHandleCursor(handle);
      canvas.style.cursor = cursor || (inside ? 'move' : '');
      canvas.classList.toggle('selection-hover', !handle && inside);
    }
    return { handle, inside };
  }

  function terrainPreviewSetZoom(zoom, anchor = null) {
    const p = state.terrainPreview;
    const nextZoom = Math.max(0.15, Math.min(8, Number(zoom) || p.zoom));
    if (anchor) {
      const before = terrainPreviewScreenToWorld(anchor[0], anchor[1]);
      p.zoom = nextZoom;
      p.center = [
        before[0] - (anchor[0] - p.cssWidth / 2) / p.zoom,
        before[1] - (anchor[1] - p.cssHeight / 2) / p.zoom,
      ];
    } else {
      p.zoom = nextZoom;
    }
    const lod = terrainPreviewLodForZoom(p.zoom);
    if (lod !== p.lod) {
      p.lod = lod;
      p.generation += 1;
      p.tiles.clear();
      p.queue.length = 0;
      p.inFlight.clear();
      p.ready = false;
      p.fallback = false;
    }
    terrainPreviewScheduleDraw();
  }

  function terrainPreviewCenterOnSelection() {
    state.terrainPreview.center = [state.terrainOrigin[0], state.terrainOrigin[2]];
    terrainPreviewScheduleDraw();
  }

  function terrainPreviewDeactivate() {
    const p = state.terrainPreview;
    p.generation += 1;
    p.queue.length = 0;
    p.inFlight.clear();
    p.drag = null;
    p.hoverHandle = null;
    p.ready = false;
    p.busy = false;
    cancelTerrainLiveUpdate();
    if (p.paramTimer) {
      clearTimeout(p.paramTimer);
      p.paramTimer = 0;
    }
    if (p.raf) {
      if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(p.raf);
      clearTimeout(p.raf);
      p.raf = 0;
    }
    if (dom.terrainPreview) {
      dom.terrainPreview.classList.remove('dragging', 'selection-hover');
      dom.terrainPreview.style.cursor = '';
    }
  }

  async function pumpTerrainPreviewQueue() {
    const p = state.terrainPreview;
    if (p.draining) return;
    p.draining = true;
    try {
      while (state.active && state.tool === 'terrain' && p.queue.length) {
        const job = p.queue.shift();
        if (job.generation !== p.generation || p.tiles.has(job.key)) continue;
        const plugin = terrainPlugin();
        if (!plugin || typeof host.previewTerrain !== 'function') {
          p.lastError = plugin ? 'terrain preview host unavailable' : '';
          p.queue.length = 0;
          break;
        }
        p.inFlight.add(job.key);
        p.busy = true;
        try {
          const result = await host.previewTerrain({
            pluginId: plugin.id,
            seed: state.terrainSeed,
            dimensions: state.terrainSize.slice(),
            origin: [job.centerX, state.terrainOrigin[1], job.centerZ],
            worldWidth: job.tileWorld,
            worldDepth: job.tileWorld,
            width: TERRAIN_PREVIEW_SAMPLES,
            depth: TERRAIN_PREVIEW_SAMPLES,
            params: { ...terrainParamStore(plugin) },
          });
          if (job.generation === p.generation && result?.colors && result.width > 0 && result.depth > 0) {
            const tileCanvas = document.createElement('canvas');
            tileCanvas.width = result.width;
            tileCanvas.height = result.depth;
            const tileCtx = tileCanvas.getContext('2d');
            if (tileCtx) {
              const pixels = result.colors instanceof Uint8ClampedArray
                ? result.colors
                : new Uint8ClampedArray(result.colors);
              tileCtx.putImageData(new ImageData(pixels, result.width, result.depth), 0, 0);
              p.tiles.set(job.key, {
                ...job,
                canvas: tileCanvas,
                width: result.width,
                depth: result.depth,
                fallback: result.fallback === true,
              });
              if (p.tiles.size > 96) {
                const firstKey = p.tiles.keys().next().value;
                p.tiles.delete(firstKey);
              }
              p.fallback = p.fallback || result.fallback === true;
              p.lastTileMs = Math.round(Number(result.elapsedMs) || 0);
              p.lastError = '';
            }
          }
        } catch (error) {
          if (job.generation === p.generation) p.lastError = error?.message || String(error);
        } finally {
          p.inFlight.delete(job.key);
          p.busy = p.queue.length > 0 || p.inFlight.size > 0;
        }
        terrainPreviewScheduleDraw();
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
    } finally {
      p.draining = false;
      p.busy = p.queue.length > 0 || p.inFlight.size > 0;
      terrainPreviewScheduleDraw();
    }
  }

  function drawTerrainPreview() {
    if (!state.active || state.tool !== 'terrain') return;
    const canvas = dom.terrainPreview;
    if (!canvas || !terrainPreviewResizeCanvas()) return;
    const p = state.terrainPreview;
    const started = performance.now();
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const width = p.cssWidth;
    const height = p.cssHeight;
    const plugin = terrainPlugin();
    const signature = terrainPreviewSignature();
    if (signature !== p.signature) {
      p.signature = signature;
      p.generation += 1;
      p.tiles.clear();
      p.queue.length = 0;
      p.inFlight.clear();
      p.ready = false;
      p.busy = false;
      p.fallback = false;
      p.lastError = '';
      p.lod = terrainPreviewLodForZoom(p.zoom);
    }
    const jobs = signature ? terrainPreviewVisibleJobs(signature) : [];
    if (signature) {
      const needed = new Set(jobs.map((job) => job.key));
      p.queue = p.queue.filter((job) => job.generation === p.generation && needed.has(job.key));
      for (const job of jobs) {
        if (p.tiles.has(job.key) || p.inFlight.has(job.key) || p.queue.some((entry) => entry.key === job.key)) continue;
        p.queue.push({ ...job, generation: p.generation });
      }
      if (p.queue.length) void pumpTerrainPreviewQueue();
    } else {
      p.queue.length = 0;
    }
    p.visible = jobs.length;
    p.missing = jobs.reduce((count, job) => count + (p.tiles.has(job.key) ? 0 : 1), 0);
    p.ready = Boolean(signature) && jobs.length > 0 && p.missing === 0 && p.inFlight.size === 0 && p.queue.length === 0;
    p.busy = p.queue.length > 0 || p.inFlight.size > 0;

    ctx.setTransform(p.dpr, 0, 0, p.dpr, 0, 0);
    ctx.imageSmoothingEnabled = false;
    ctx.fillStyle = '#111317';
    ctx.fillRect(0, 0, width, height);
    for (const job of jobs) {
      const tile = p.tiles.get(job.key);
      const sx = (job.worldX - p.center[0]) * p.zoom + width / 2;
      const sy = (job.worldZ - p.center[1]) * p.zoom + height / 2;
      const size = job.tileWorld * p.zoom;
      if (tile) {
        ctx.drawImage(tile.canvas, sx, sy, size, size);
      } else {
        ctx.fillStyle = ((job.tx + job.tz) & 1) ? '#151920' : '#12151a';
        ctx.fillRect(sx, sy, size, size);
      }
    }
    if (!plugin) {
      ctx.fillStyle = '#727b8a';
      ctx.font = '11px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('No terrain generator', width / 2, height / 2);
    }
    const selection = terrainSelectionWorldRect();
    const sx0 = (selection.x - p.center[0]) * p.zoom + width / 2;
    const sy0 = (selection.z - p.center[1]) * p.zoom + height / 2;
    const sw = selection.width * p.zoom;
    const sh = selection.depth * p.zoom;
    ctx.save();
    const rx = Math.round(sx0) + 0.5;
    const ry = Math.round(sy0) + 0.5;
    const rw = Math.max(1, Math.round(sw));
    const rh = Math.max(1, Math.round(sh));
    ctx.fillStyle = 'rgba(104, 158, 255, 0.14)';
    ctx.fillRect(sx0, sy0, sw, sh);
    ctx.strokeStyle = 'rgba(6, 9, 15, 0.72)';
    ctx.lineWidth = 3;
    ctx.strokeRect(rx, ry, rw, rh);
    ctx.strokeStyle = 'rgba(198, 222, 255, 1)';
    ctx.lineWidth = 1.25;
    ctx.strokeRect(rx, ry, rw, rh);
    const handle = 4;
    for (const [hx, hy] of [[sx0, sy0], [sx0 + sw, sy0], [sx0, sy0 + sh], [sx0 + sw, sy0 + sh]]) {
      ctx.fillStyle = 'rgba(6, 9, 15, 0.72)';
      ctx.fillRect(Math.round(hx - handle / 2) - 1, Math.round(hy - handle / 2) - 1, handle + 2, handle + 2);
      ctx.fillStyle = '#e6efff';
      ctx.fillRect(Math.round(hx - handle / 2), Math.round(hy - handle / 2), handle, handle);
    }
    const cx = Math.round(sx0 + sw / 2);
    const cy = Math.round(sy0 + sh / 2);
    ctx.strokeStyle = 'rgba(235, 243, 255, 0.9)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(cx - 4, cy);
    ctx.lineTo(cx + 4, cy);
    ctx.moveTo(cx, cy - 4);
    ctx.lineTo(cx, cy + 4);
    ctx.stroke();
    ctx.restore();
    p.lastDrawMs = Math.round((performance.now() - started) * 100) / 100;
    canvas.title = [
      'Drag to pan · Shift/right-drag pans anywhere · drag the selection to move it · drag a corner to resize · wheel to zoom · double-click to place the selection',
      `Origin ${selection.centerX}, ${selection.centerY}, ${selection.centerZ} · Size ${selection.width}×${selection.height}×${selection.depth}`,
    ].join('\n');
  }

  function terrainPreviewPointerPosition(event) {
    const canvas = dom.terrainPreview;
    if (!canvas) return [0, 0];
    const rect = canvas.getBoundingClientRect();
    return [event.clientX - rect.left, event.clientY - rect.top];
  }

  function terrainPreviewPointInSelection(x, y) {
    const world = terrainPreviewScreenToWorld(x, y);
    const selection = terrainSelectionWorldRect();
    return world[0] >= selection.x && world[0] < selection.x + selection.width
      && world[1] >= selection.z && world[1] < selection.z + selection.depth;
  }

  function terrainPreviewPointerDown(event) {
    if (!state.active || state.tool !== 'terrain') return;
    if (event.button !== 0 && event.button !== 1 && event.button !== 2) return;
    const canvas = dom.terrainPreview;
    if (!canvas) return;
    event.preventDefault();
    event.stopPropagation();
    const p = state.terrainPreview;
    const pos = terrainPreviewPointerPosition(event);
    const forcePan = event.button !== 0 || event.shiftKey;
    const handle = forcePan ? null : terrainSelectionHandleAt(pos[0], pos[1]);
    const inside = !forcePan && !handle && terrainPreviewPointInSelection(pos[0], pos[1]);
    if (handle) {
      p.drag = {
        kind: 'resize',
        handle,
        pointerId: event.pointerId,
        startX: pos[0],
        startY: pos[1],
        startOrigin: state.terrainOrigin.slice(),
        startSize: state.terrainSize.slice(),
        moved: false,
      };
    } else if (inside) {
      p.drag = {
        kind: 'selection',
        pointerId: event.pointerId,
        startX: pos[0],
        startY: pos[1],
        startOrigin: state.terrainOrigin.slice(),
        moved: false,
      };
    } else {
      p.drag = {
        kind: 'pan',
        pointerId: event.pointerId,
        startX: pos[0],
        startY: pos[1],
        startCenter: p.center.slice(),
        startOrigin: state.terrainOrigin.slice(),
        moved: false,
      };
    }
    p.hoverHandle = handle;
    try { canvas.setPointerCapture(event.pointerId); } catch { /* optional */ }
    canvas.classList.add('dragging');
    canvas.classList.remove('selection-hover');
    canvas.style.cursor = 'grabbing';
  }

  function terrainPreviewPointerMove(event) {
    const p = state.terrainPreview;
    const canvas = dom.terrainPreview;
    if (!canvas) return;
    if (!p.drag || p.drag.pointerId !== event.pointerId) {
      if (event.buttons === 0) {
        const pos = terrainPreviewPointerPosition(event);
        applyTerrainPreviewHover(pos[0], pos[1]);
      }
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    const drag = p.drag;
    const pos = terrainPreviewPointerPosition(event);
    const dx = pos[0] - drag.startX;
    const dy = pos[1] - drag.startY;
    if (drag.kind === 'pan') {
      const nextCenter = [
        Math.max(-TERRAIN_MAX_ORIGIN, Math.min(TERRAIN_MAX_ORIGIN, drag.startCenter[0] - dx / p.zoom)),
        Math.max(-TERRAIN_MAX_ORIGIN, Math.min(TERRAIN_MAX_ORIGIN, drag.startCenter[1] - dy / p.zoom)),
      ];
      // Panning slides the map under the selection: the selection keeps its
      // screen position while its world origin follows the view, so the live
      // world-view preview tracks the map as you pan.
      const nextX = Math.max(-TERRAIN_MAX_ORIGIN, Math.min(TERRAIN_MAX_ORIGIN,
        drag.startOrigin[0] + Math.round(nextCenter[0] - drag.startCenter[0])));
      const nextZ = Math.max(-TERRAIN_MAX_ORIGIN, Math.min(TERRAIN_MAX_ORIGIN,
        drag.startOrigin[2] + Math.round(nextCenter[1] - drag.startCenter[1])));
      p.center = nextCenter;
      if (nextX !== state.terrainOrigin[0] || nextZ !== state.terrainOrigin[2]) {
        state.terrainOrigin = [nextX, state.terrainOrigin[1], nextZ];
        syncTerrainOriginInputs();
        drag.moved = true;
        scheduleTerrainLiveUpdate();
      }
      terrainPreviewScheduleDraw();
    } else if (drag.kind === 'resize') {
      const [w0, , d0] = drag.startSize;
      const [ox0, , oz0] = drag.startOrigin;
      const x0 = ox0 - Math.floor(w0 / 2);
      const z0 = oz0 - Math.floor(d0 / 2);
      const x1 = x0 + w0;
      const z1 = z0 + d0;
      const dxw = Math.round(dx / p.zoom);
      const dzw = Math.round(dy / p.zoom);
      let nx0 = x0;
      let nx1 = x1;
      let nz0 = z0;
      let nz1 = z1;
      if (drag.handle.includes('w')) nx0 = Math.max(x1 - TERRAIN_MAX_DIMENSION, Math.min(x1 - 1, x0 + dxw));
      if (drag.handle.includes('e')) nx1 = Math.min(x0 + TERRAIN_MAX_DIMENSION, Math.max(x0 + 1, x1 + dxw));
      if (drag.handle.includes('n')) nz0 = Math.max(z1 - TERRAIN_MAX_DIMENSION, Math.min(z1 - 1, z0 + dzw));
      if (drag.handle.includes('s')) nz1 = Math.min(z0 + TERRAIN_MAX_DIMENSION, Math.max(z0 + 1, z1 + dzw));
      const nextWidth = nx1 - nx0;
      const nextDepth = nz1 - nz0;
      const nextOriginX = nx0 + Math.floor(nextWidth / 2);
      const nextOriginZ = nz0 + Math.floor(nextDepth / 2);
      if (nextWidth !== state.terrainSize[0] || nextDepth !== state.terrainSize[2]
        || nextOriginX !== state.terrainOrigin[0] || nextOriginZ !== state.terrainOrigin[2]) {
        state.terrainSize = [nextWidth, state.terrainSize[1], nextDepth];
        state.terrainOrigin = [nextOriginX, state.terrainOrigin[1], nextOriginZ];
        syncTerrainInputs();
        drag.moved = true;
        terrainPreviewScheduleDraw();
        scheduleTerrainLiveUpdate();
      }
    } else {
      const nextX = Math.max(-TERRAIN_MAX_ORIGIN, Math.min(TERRAIN_MAX_ORIGIN, drag.startOrigin[0] + Math.round(dx / p.zoom)));
      const nextZ = Math.max(-TERRAIN_MAX_ORIGIN, Math.min(TERRAIN_MAX_ORIGIN, drag.startOrigin[2] + Math.round(dy / p.zoom)));
      if (nextX !== state.terrainOrigin[0] || nextZ !== state.terrainOrigin[2]) {
        state.terrainOrigin = [nextX, state.terrainOrigin[1], nextZ];
        syncTerrainOriginInputs();
        drag.moved = true;
        terrainPreviewScheduleDraw();
        scheduleTerrainLiveUpdate();
      }
    }
  }

  function terrainPreviewPointerUp(event) {
    const p = state.terrainPreview;
    const canvas = dom.terrainPreview;
    if (!p.drag || p.drag.pointerId !== event.pointerId) return;
    const drag = p.drag;
    p.drag = null;
    if (!canvas) return;
    try { canvas.releasePointerCapture(event.pointerId); } catch { /* optional */ }
    canvas.classList.remove('dragging');
    const pos = terrainPreviewPointerPosition(event);
    applyTerrainPreviewHover(pos[0], pos[1]);
    if (drag?.moved) scheduleTerrainLiveUpdate({ immediate: true });
    terrainPreviewScheduleDraw();
  }

  function terrainPreviewDoubleClick(event) {
    if (!state.active || state.tool !== 'terrain') return;
    event.preventDefault();
    event.stopPropagation();
    const pos = terrainPreviewPointerPosition(event);
    const world = terrainPreviewScreenToWorld(pos[0], pos[1]);
    setTerrainOrigin([
      Math.floor(world[0]),
      state.terrainOrigin[1],
      Math.floor(world[1]),
    ], { recenter: false });
  }

  function terrainPreviewWheel(event) {
    if (!state.active || state.tool !== 'terrain') return;
    event.preventDefault();
    event.stopPropagation();
    const p = state.terrainPreview;
    const pos = terrainPreviewPointerPosition(event);
    const factor = Math.exp(-event.deltaY * 0.0015);
    terrainPreviewSetZoom(p.zoom * factor, pos);
  }

  function syncTerrainOriginInputs() {
    const [x, y, z] = state.terrainOrigin;
    if (dom.terrainOriginX) dom.terrainOriginX.value = String(x);
    if (dom.terrainOriginY) dom.terrainOriginY.value = String(y);
    if (dom.terrainOriginZ) dom.terrainOriginZ.value = String(z);
  }

  function readTerrainOriginInputs({ recenter = true, live = true } = {}) {
    const before = state.terrainOrigin.join(',');
    state.terrainOrigin = normalizeTerrainOrigin([
      dom.terrainOriginX?.value ?? state.terrainOrigin[0],
      dom.terrainOriginY?.value ?? state.terrainOrigin[1],
      dom.terrainOriginZ?.value ?? state.terrainOrigin[2],
    ]);
    syncTerrainOriginInputs();
    if (recenter) state.terrainPreview.center = [state.terrainOrigin[0], state.terrainOrigin[2]];
    terrainPreviewScheduleDraw();
    if (live && state.terrainOrigin.join(',') !== before) scheduleTerrainLiveUpdate();
  }

  function setTerrainOrigin(origin, { recenter = true, live = true } = {}) {
    const next = normalizeTerrainOrigin(Array.isArray(origin) ? origin : [origin?.x, origin?.y, origin?.z]);
    const changed = next.join(',') !== state.terrainOrigin.join(',');
    state.terrainOrigin = next;
    syncTerrainOriginInputs();
    if (recenter) state.terrainPreview.center = [state.terrainOrigin[0], state.terrainOrigin[2]];
    terrainPreviewScheduleDraw();
    if (live && changed) scheduleTerrainLiveUpdate();
  }

  function initialTerrainSize(v) {
    const dims = Array.isArray(v?.dimensions) ? v.dimensions : [];
    if ((v?.cells?.length || 0) > 0 && dims.length === 3) {
      return dims.map((value) => Math.max(1, Math.min(TERRAIN_MAX_DIMENSION, Math.trunc(Number(value)) || 1)));
    }
    return TERRAIN_DEFAULT_DIMENSIONS.slice();
  }

  function renderTerrainSelect() {
    if (!dom.terrainPlugin) return;
    const select = dom.terrainPlugin;
    select.replaceChildren();
    const groups = [
      ['Built-in', state.terrainPlugins.filter((plugin) => plugin.builtin)],
      ['Project plugins', state.terrainPlugins.filter((plugin) => !plugin.builtin)],
    ];
    for (const [label, plugins] of groups) {
      if (!plugins.length) continue;
      const group = document.createElement('optgroup');
      group.label = label;
      for (const plugin of plugins) {
        const option = document.createElement('option');
        option.value = plugin.id;
        option.textContent = plugin.name || plugin.id;
        group.appendChild(option);
      }
      select.appendChild(group);
    }
    const active = terrainPlugin();
    if (!active) {
      const option = document.createElement('option');
      option.value = '';
      option.textContent = state.terrainPlugins.length ? 'No generator' : 'Loading terrain plugins…';
      select.appendChild(option);
      select.disabled = true;
      select.value = '';
    } else {
      state.terrainPluginId = active.id;
      select.value = active.id;
    }
  }

  function renderTerrainParams() {
    if (!dom.terrainParams) return;
    dom.terrainParams.replaceChildren();
    const plugin = terrainPlugin();
    if (!plugin) return;
    const store = terrainParamStore(plugin);
    const paramTitle = (def) => def.help || def.label || def.key;
    const markEdited = () => terrainPreviewParamEdited();
    for (const def of plugin.parameters || []) {
      const row = document.createElement('div');
      row.className = 'voxel-terrain-param';
      row.title = paramTitle(def);
      const field = document.createElement('div');
      field.className = 'voxel-field';
      field.title = paramTitle(def);
      const label = document.createElement('span');
      label.textContent = def.label || def.key;
      label.title = paramTitle(def);
      field.appendChild(label);
      let control;
      if (def.type === 'range') {
        const pair = document.createElement('div');
        pair.className = 'voxel-slider-pair';
        const range = document.createElement('input');
        range.type = 'range';
        range.min = String(def.min ?? 0);
        range.max = String(def.max ?? 100);
        range.step = String(def.step ?? 'any');
        range.value = String(store[def.key]);
        range.dataset.terrainParam = def.key;
        range.setAttribute('aria-label', def.label || def.key);
        range.title = paramTitle(def);
        const number = document.createElement('input');
        number.type = 'number';
        if (def.min != null) number.min = String(def.min);
        if (def.max != null) number.max = String(def.max);
        if (def.step != null) number.step = String(def.step);
        number.value = String(store[def.key]);
        number.dataset.terrainNumber = def.key;
        number.setAttribute('aria-label', `${def.label || def.key} value`);
        number.title = paramTitle(def);
        const apply = (raw) => {
          const next = coerceTerrainParameterValue(def, raw);
          store[def.key] = next;
          range.value = String(next);
          number.value = String(next);
          markEdited();
        };
        range.addEventListener('input', () => apply(range.value));
        number.addEventListener('input', () => {
          if (number.value.trim() === '') return;
          apply(number.value);
        });
        pair.append(range, number);
        control = pair;
      } else if (def.type === 'select') {
        const select = document.createElement('select');
        select.dataset.terrainParam = def.key;
        select.setAttribute('aria-label', def.label || def.key);
        select.title = paramTitle(def);
        for (const option of def.options || []) {
          const node = document.createElement('option');
          node.value = option.value;
          node.textContent = option.label;
          select.appendChild(node);
        }
        select.value = store[def.key];
        select.addEventListener('change', () => { store[def.key] = select.value; markEdited(); });
        control = select;
      } else if (def.type === 'checkbox') {
        const input = document.createElement('input');
        input.type = 'checkbox';
        input.checked = Boolean(store[def.key]);
        input.dataset.terrainParam = def.key;
        input.setAttribute('aria-label', def.label || def.key);
        input.title = paramTitle(def);
        input.addEventListener('change', () => { store[def.key] = Boolean(input.checked); markEdited(); });
        control = input;
      } else if (def.type === 'color') {
        const input = document.createElement('input');
        input.type = 'color';
        input.dataset.colorVariant = 'compact';
        input.value = store[def.key];
        input.dataset.terrainParam = def.key;
        input.setAttribute('aria-label', def.label || def.key);
        input.title = paramTitle(def);
        input.addEventListener('input', () => { store[def.key] = input.value; markEdited(); });
        control = input;
      } else if (def.type === 'number') {
        const input = document.createElement('input');
        input.type = 'number';
        if (def.min != null) input.min = String(def.min);
        if (def.max != null) input.max = String(def.max);
        if (def.step != null) input.step = String(def.step);
        input.value = String(store[def.key]);
        input.dataset.terrainParam = def.key;
        input.setAttribute('aria-label', def.label || def.key);
        input.title = paramTitle(def);
        const apply = () => {
          if (input.value.trim() === '') return;
          const next = coerceTerrainParameterValue(def, input.value);
          store[def.key] = next;
          input.value = String(next);
          markEdited();
        };
        input.addEventListener('change', apply);
        control = input;
      } else {
        const input = document.createElement('input');
        input.type = 'text';
        input.value = String(store[def.key] ?? '');
        input.dataset.terrainParam = def.key;
        input.setAttribute('aria-label', def.label || def.key);
        input.title = paramTitle(def);
        input.addEventListener('input', () => { store[def.key] = input.value; markEdited(); });
        control = input;
      }
      field.appendChild(control);
      row.appendChild(field);
      dom.terrainParams.appendChild(row);
    }
  }

  function updateTerrainDescription() {
    const plugin = terrainPlugin();
    const text = plugin
      ? `${plugin.description || `${plugin.name} terrain generator`} (${plugin.builtin ? 'Built-in' : (plugin.path || 'Project plugin')})`
      : 'No terrain plugin loaded. Use Add plugin… to load a .js or .mjs plugin file.';
    if (dom.terrainPlugin) dom.terrainPlugin.title = text;
    if (dom.terrainPanel) dom.terrainPanel.title = text;
  }

  function syncTerrainInputs() {
    const [width, height, depth] = state.terrainSize;
    if (dom.terrainWidth) dom.terrainWidth.value = String(width);
    if (dom.terrainHeight) dom.terrainHeight.value = String(height);
    if (dom.terrainDepth) dom.terrainDepth.value = String(depth);
    if (dom.terrainSeed) dom.terrainSeed.value = String(state.terrainSeed);
    syncTerrainOriginInputs();
  }

  function readTerrainInputs({ live = true } = {}) {
    const readDimension = (input, fallback) => {
      const value = Math.trunc(Number(input?.value));
      if (!Number.isFinite(value)) return fallback;
      return Math.max(1, Math.min(TERRAIN_MAX_DIMENSION, value));
    };
    const before = `${state.terrainSize.join(',')}|${state.terrainSeed}`;
    state.terrainSize = [
      readDimension(dom.terrainWidth, state.terrainSize[0]),
      readDimension(dom.terrainHeight, state.terrainSize[1]),
      readDimension(dom.terrainDepth, state.terrainSize[2]),
    ];
    state.terrainSeed = normalizeTerrainSeed(dom.terrainSeed?.value ?? state.terrainSeed);
    syncTerrainInputs();
    const changed = `${state.terrainSize.join(',')}|${state.terrainSeed}` !== before;
    if (changed) {
      terrainPreviewScheduleDraw();
      if (live) scheduleTerrainLiveUpdate();
    }
  }

  function syncTerrainBusy() {
    const plugin = terrainPlugin();
    const busy = state.terrainBusy === true;
    if (dom.terrainGenerate) dom.terrainGenerate.disabled = busy || !plugin;
    if (dom.terrainPlugin) dom.terrainPlugin.disabled = busy || !state.terrainPlugins.length;
    if (dom.terrainAddPlugin) dom.terrainAddPlugin.disabled = busy;
    if (dom.terrainRandom) dom.terrainRandom.disabled = busy;
    if (dom.terrainUseSize) dom.terrainUseSize.disabled = busy;
    for (const input of [
      dom.terrainWidth,
      dom.terrainHeight,
      dom.terrainDepth,
      dom.terrainSeed,
      dom.terrainOriginX,
      dom.terrainOriginY,
      dom.terrainOriginZ,
    ]) {
      if (input) input.disabled = busy;
    }
    for (const control of dom.terrainParams?.querySelectorAll('input, select') || []) {
      control.disabled = busy;
    }
  }

  function renderTerrainStatus() {
    if (!dom.terrainStatus) return;
    const lines = [];
    if (state.terrainBusy) {
      lines.push(state.terrainMessage || 'Generating terrain…');
    } else if (state.terrainLiveBusy) {
      lines.push(state.terrainLiveMessage ? `Updating live preview… ${state.terrainLiveMessage}` : 'Updating live preview…');
    } else if (state.terrainLiveError) {
      lines.push(`Live preview error: ${state.terrainLiveError}`);
    } else if (state.terrainMessage) {
      lines.push(state.terrainMessage);
    } else if (state.terrainLiveMessage) {
      lines.push(state.terrainLiveMessage);
    } else {
      const last = host.getTerrainLastGeneration?.();
      if (last) {
        const origin = Array.isArray(last.origin) ? last.origin.join(',') : null;
        lines.push(`Last ${last.dimensions.join('×')}${origin ? ` @ ${origin}` : ''} · ${Number(last.cells).toLocaleString()} cells · ${Math.round(Number(last.elapsedMs) || 0)} ms`);
      }
    }
    for (const error of state.terrainErrors || []) {
      lines.push(`Plugin error (${error.path || 'unknown'}): ${error.message}`);
    }
    dom.terrainStatus.textContent = lines.join('\n');
  }

  function refreshTerrainPanel() {
    if (typeof host.getTerrainPlugins === 'function') {
      state.terrainPlugins = host.getTerrainPlugins() || [];
    }
    if (typeof host.getTerrainPluginErrors === 'function') {
      state.terrainErrors = host.getTerrainPluginErrors() || [];
    }
    if (!state.terrainPlugins.some((plugin) => plugin.id === state.terrainPluginId)) {
      state.terrainPluginId = state.terrainPlugins[0]?.id || '';
    }
    if (state.terrainPluginId) terrainParamStore(terrainPlugin());
    renderTerrainSelect();
    renderTerrainParams();
    updateTerrainDescription();
    syncTerrainInputs();
    syncTerrainBusy();
    renderTerrainStatus();
    if (state.active && state.tool === 'terrain') {
      terrainPreviewResizeCanvas();
      terrainPreviewScheduleDraw();
    }
  }

  function setTerrainPluginId(id) {
    if (!state.terrainPlugins.some((plugin) => plugin.id === id)) return false;
    state.terrainPluginId = id;
    terrainParamStore(terrainPlugin());
    state.terrainMessage = '';
    state.terrainLiveMessage = '';
    state.terrainLiveError = '';
    renderTerrainSelect();
    renderTerrainParams();
    updateTerrainDescription();
    syncTerrainBusy();
    renderTerrainStatus();
    terrainPreviewScheduleDraw();
    scheduleTerrainLiveUpdate();
    return true;
  }

  async function generateTerrainFromPanel() {
    if (state.terrainBusy || !state.active) return false;
    const plugin = terrainPlugin();
    if (!plugin) {
      state.terrainMessage = 'Add a terrain plugin before generating';
      renderTerrainStatus();
      return false;
    }
    readTerrainInputs({ live: false });
    cancelTerrainLiveUpdate();
    state.terrainLiveMessage = '';
    state.terrainLiveError = '';
    state.terrainBusy = true;
    state.terrainMessage = `Generating ${plugin.name}…`;
    syncTerrainBusy();
    renderTerrainStatus();
    try {
      await new Promise((resolve) => setTimeout(resolve, 0));
      const params = { ...terrainParamStore(plugin) };
      const result = await host.generateTerrain?.({
        objectId: state.objectId,
        pluginId: plugin.id,
        seed: state.terrainSeed,
        origin: state.terrainOrigin.slice(),
        dimensions: state.terrainSize.slice(),
        params,
      });
      if (!result) throw new Error('terrain generation returned no result');
      state.terrainSize = result.dimensions.slice();
      state.terrainSeed = result.seed;
      if (Array.isArray(result.origin)) state.terrainOrigin = normalizeTerrainOrigin(result.origin);
      state.selection = null;
      state.clipboard = null;
      state.pastePending = false;
      state.stroke = null;
      refreshFromHistory();
      syncTerrainInputs();
      state.terrainMessage = `Generated ${result.dimensions.join('×')} @ ${state.terrainOrigin.join(',')} · ${Number(result.cells).toLocaleString()} cells · ${Math.round(Number(result.elapsedMs) || 0)} ms`;
      return true;
    } catch (error) {
      state.terrainMessage = `Error: ${error?.message || error}`;
      host.notify?.(`terrain: ${error?.message || error}`);
      return false;
    } finally {
      state.terrainBusy = false;
      syncTerrainBusy();
      syncControls();
      renderTerrainStatus();
      terrainPreviewScheduleDraw();
      host.requestRender?.(1);
    }
  }

  async function importTerrainPluginsFromPanel(files) {
    const list = [...(files || [])];
    if (!list.length) return false;
    const beforeIds = new Set(state.terrainPlugins.map((plugin) => plugin.id));
    state.terrainBusy = true;
    state.terrainMessage = `Loading ${list.length === 1 ? 'plugin' : `${list.length} plugins`}…`;
    syncTerrainBusy();
    renderTerrainStatus();
    try {
      const result = await host.importTerrainPluginFiles?.(list);
      state.terrainPlugins = host.getTerrainPlugins?.() || [];
      state.terrainErrors = host.getTerrainPluginErrors?.() || [];
      const added = (result?.plugins || []).filter((plugin) => !beforeIds.has(plugin.id));
      if (added.length) state.terrainPluginId = added[0].id;
      else if (!state.terrainPlugins.some((plugin) => plugin.id === state.terrainPluginId)) {
        state.terrainPluginId = state.terrainPlugins[0]?.id || '';
      }
      if (state.terrainPluginId) terrainParamStore(terrainPlugin());
      renderTerrainSelect();
      renderTerrainParams();
      updateTerrainDescription();
      syncTerrainInputs();
      const errorCount = result?.errors?.length || 0;
      state.terrainMessage = added.length
        ? `Added ${added.map((plugin) => plugin.name).join(', ')}${errorCount ? ` · ${errorCount} plugin error${errorCount === 1 ? '' : 's'}` : ''}`
        : (errorCount ? `Plugin did not load · see errors below` : 'No new terrain plugins found');
      if (result?.imported?.length) host.notify?.(`terrain plugin: ${result.imported.join(', ')}`);
      terrainPreviewScheduleDraw();
      return added.length > 0;
    } catch (error) {
      state.terrainMessage = `Error: ${error?.message || error}`;
      host.notify?.(`terrain plugin: ${error?.message || error}`);
      return false;
    } finally {
      state.terrainBusy = false;
      syncTerrainBusy();
      renderTerrainStatus();
    }
  }

  function randomTerrainSeed() {
    let value = null;
    try {
      if (globalThis.crypto?.getRandomValues) {
        const buffer = new Uint32Array(1);
        globalThis.crypto.getRandomValues(buffer);
        value = buffer[0];
      }
    } catch { /* fall back to Math.random */ }
    if (value == null) value = Math.floor(Math.random() * 0x100000000) >>> 0;
    state.terrainSeed = normalizeTerrainSeed(value);
    if (dom.terrainSeed) dom.terrainSeed.value = String(state.terrainSeed);
    terrainPreviewScheduleDraw();
    scheduleTerrainLiveUpdate();
  }

  function useCurrentTerrainSize() {
    const dims = dims();
    if (dims.length !== 3) return;
    state.terrainSize = dims.map((value) => Math.max(1, Math.min(TERRAIN_MAX_DIMENSION, Math.trunc(Number(value)) || 1)));
    syncTerrainInputs();
    terrainPreviewScheduleDraw();
    scheduleTerrainLiveUpdate();
  }

  function toolHintFor() {
    if (state.pastePending) return 'Click a surface to place the clipboard · Esc cancels';
    if (state.tool === 'brush') {
      const speed = `${Math.round(state.brushSpeed * 10) / 10}%`;
      if (state.brushPlacement === 'single') {
        if (state.brushMode === 'erase') return 'Click to erase one stamp · Shift places · RMB orbit';
        if (state.brushMode === 'paint') return 'Click to paint one stamp · RMB orbit';
        if (state.brushMode === 'reshape') return 'Click to apply the block to one stamp · RMB orbit';
        if (state.brushMode === 'smooth') return 'Click to smooth the terrain once · RMB orbit';
        return 'Click to place one stamp · Shift erases · RMB orbit';
      }
      if (state.brushPlacement === 'moving') {
        if (state.brushMode === 'erase') return 'Erase brush only while moving · Shift places · RMB orbit';
        if (state.brushMode === 'paint') return 'Paint brush only while moving · RMB orbit';
        if (state.brushMode === 'reshape') return 'Apply block only while moving · RMB orbit';
        if (state.brushMode === 'smooth') return 'Smooth brush only while moving · RMB orbit';
        return 'Place brush only while moving · Shift erases · RMB orbit';
      }
      if (state.brushMode === 'erase') return `Hold to erase continuously at ${speed} · Shift places · RMB orbit`;
      if (state.brushMode === 'paint') return `Hold to paint continuously at ${speed} · RMB orbit`;
      if (state.brushMode === 'reshape') return `Hold to apply block continuously at ${speed} · RMB orbit`;
      if (state.brushMode === 'smooth') return `Hold to smooth continuously at ${speed} · RMB orbit`;
      return `Hold to place continuously at ${speed} · Shift erases · RMB orbit`;
    }
    if (state.tool === 'shape') {
      if (state.shapeDrag) return `Release to place ${state.shapeKind} · Esc or right-click cancels`;
      return state.shapeOrigin === 'center'
        ? `Drag from the center to size ${state.shapeKind} · release places · RMB orbit`
        : `Drag corner to corner to size ${state.shapeKind} · release places · RMB orbit`;
    }
    if (state.tool === 'select') {
      if (state.selectionMode === 'wand') return 'Click a voxel for magic wand · Shift adds · Alt removes';
      if (state.selectionMode === 'corners') {
        if (state.selectCorner) return 'Click the opposite corner to finish · Esc cancels · Shift adds · Alt removes';
        return 'Click two corners separately to select a box · Shift adds · Alt removes';
      }
      if (state.selectDrag) return 'Release to select · Shift adds · Alt removes';
      return 'Drag a box to select · Shift adds · Alt removes';
    }
    if (state.tool === 'paint') {
      if (state.paintMode === 'face') return 'Click a face to paint that face only';
      if (state.paintMode === 'eyedropper') return 'Click a voxel to pick its colour';
      return 'Left-drag to paint voxels · RMB orbit';
    }
    if (state.tool === 'terrain') return 'Drag map to pan · drag selection to move · drag corners to resize · live preview · Generate commits · RMB orbit';
    return 'RMB orbit · Middle-drag pan · Wheel zoom';
  }

  function hintFor() {
    const hint = toolHintFor().replace(/RMB orbit/g, 'RMB look · WASD move · Space up · Shift down · C fast');
    const mode = host.getVoxelCameraMode?.() || state.cameraMode;
    if (mode === 'flight') return hint;
    return toolHintFor();
  }

  function updateHud() {
    if (!dom.hud) return;
    const hit = state.hover;
    const coords = hit?.cell ? `cell ${hit.cell[0]},${hit.cell[1]},${hit.cell[2]}` : 'no hit';
    const placementLabel = state.brushPlacement === 'single'
      ? 'single'
      : (state.brushPlacement === 'moving'
        ? 'moving'
        : `auto ${Math.round(state.brushSpeed * 10) / 10}%`);
    const mode = state.tool === 'brush'
      ? `${state.brushShape} ${state.brushRadius} · ${state.brushMode} · ${placementLabel}`
      : (state.tool === 'shape'
        ? `${state.shapeKind} · ${state.shapeOrigin}`
        : (state.tool === 'paint'
          ? state.paintMode
          : (state.tool === 'terrain' ? `terrain · ${terrainPlugin()?.name || 'none'}` : state.tool)));
    const shape = blockShapeCode() === 'cube' ? 'cube' : blockShapeCode();
    const boundsInfo = `${dims().join('×')}${state.autoGrow === false ? ' fixed' : ''}`;
    const maskInfo = maskShortDescription();
    dom.hud.textContent = `${hintFor()}  ·  ${mode}  ·  ${shape}  ·  ${maskInfo ? `${maskInfo}  ·  ` : ''}boundary ${state.boundaryMode}${state.boundaryWallsFirst ? ' (walls first)' : ''}  ·  ${boundsInfo}  ·  ${coords}`;
  }

  function syncControls() {
    if (dom.outlineMode) dom.outlineMode.value = host.getVoxelOutlineMode?.() || 'edges';
    if (dom.outlinesRendered) dom.outlinesRendered.checked = host.getVoxelOutlinesInRendered?.() === true;
    dom.viewSettings?.setAttribute('aria-expanded', String(state.viewOpen === true));
    dom.boundsSettings?.setAttribute('aria-expanded', String(state.boundsOpen === true));
    dom.rulesSettings?.setAttribute('aria-expanded', String(state.rulesOpen === true));
    if (state.rulesOpen) syncRulesPopover();
    syncRenderModeControls();
    syncAnimationControls();
    const cameraMode = host.getVoxelCameraMode?.() || state.cameraMode;
    state.cameraMode = cameraMode === 'flight' ? 'flight' : 'orbit';
    for (const button of dom.cameraButtons || []) {
      button.setAttribute('aria-pressed', String(button.dataset.voxelCamera === state.cameraMode));
    }
    if (dom.blockKind) dom.blockKind.value = state.blockKind;
    if (dom.slopeHeight) dom.slopeHeight.value = String(state.slopeHeight);
    if (dom.slopeDir) dom.slopeDir.value = state.slopeDir;
    if (dom.slopeRow) dom.slopeRow.hidden = state.blockKind !== 'slope';
    if (dom.brushMode) dom.brushMode.value = state.brushMode;
    if (dom.brushShape) dom.brushShape.value = state.brushShape;
    if (dom.brushSize) dom.brushSize.value = String(Math.min(16, state.brushRadius));
    if (dom.brushSizeInput) dom.brushSizeInput.value = String(state.brushRadius);
    if (dom.brushPlacement) dom.brushPlacement.value = state.brushPlacement;
    if (dom.brushSpeed) dom.brushSpeed.value = String(Math.max(5, Math.min(200, state.brushSpeed)));
    if (dom.brushSpeedInput) dom.brushSpeedInput.value = String(state.brushSpeed);
    if (dom.selfIgnoreMs) dom.selfIgnoreMs.value = String(Math.min(1000, state.selfIgnoreMs));
    if (dom.selfIgnoreMsInput) dom.selfIgnoreMsInput.value = String(state.selfIgnoreMs);
    const speedApplies = state.tool === 'brush' && state.brushPlacement === 'auto';
    if (dom.brushSpeed) dom.brushSpeed.disabled = !speedApplies;
    if (dom.brushSpeedInput) dom.brushSpeedInput.disabled = !speedApplies;
    if (dom.brushAxis) dom.brushAxis.value = state.brushAxis;
    if (dom.brushAxisRow) dom.brushAxisRow.hidden = state.brushShape !== 'cylinder';
    if (dom.shapeKind) dom.shapeKind.value = state.shapeKind;
    if (dom.shapeOrigin) dom.shapeOrigin.value = state.shapeOrigin;
    if (dom.shapeBoxMode) dom.shapeBoxMode.value = state.shapeBoxMode;
    if (dom.shapeBoxModeRow) dom.shapeBoxModeRow.hidden = state.shapeKind !== 'box';
    if (dom.shapeAxis) dom.shapeAxis.value = state.shapeAxis;
    if (dom.shapeAxisRow) dom.shapeAxisRow.hidden = state.shapeKind !== 'cylinder';
    if (dom.paintMode) dom.paintMode.value = state.paintMode;
    if (dom.paintSize) dom.paintSize.value = String(Math.min(16, state.paintRadius));
    if (dom.paintSizeInput) dom.paintSizeInput.value = String(state.paintRadius);
    if (dom.paintSizeRow) dom.paintSizeRow.hidden = state.paintMode !== 'paint';
    for (const button of dom.toolButtons) {
      button.setAttribute('aria-pressed', String(button.dataset.voxelTool === state.tool));
    }
    for (const panel of dom.panels) {
      panel.hidden = panel.dataset.voxelPanel !== state.tool;
    }
    for (const button of dom.mirrorButtons) {
      const axis = button.dataset.voxelMirror;
      button.setAttribute('aria-pressed', String(Boolean(state.mirror[axis])));
    }
    for (const button of dom.boundaryButtons) {
      button.setAttribute('aria-pressed', String(button.dataset.voxelBoundary === state.boundaryMode));
      if (button.dataset.voxelBoundary === 'outside') button.disabled = state.autoGrow === false;
    }
    if (dom.boundaryWallsFirst) {
      dom.boundaryWallsFirst.setAttribute('aria-pressed', String(state.boundaryWallsFirst === true));
    }
    if (dom.infiniteWallsToggle) {
      dom.infiniteWallsToggle.setAttribute('aria-pressed', String(state.infiniteWalls !== false));
    }
    if (dom.trim) {
      dom.trim.disabled = state.autoGrow === false;
      dom.trim.title = state.autoGrow === false
        ? 'Bounds are fixed; change them in Bounds settings'
        : 'Trim empty border cells';
    }
    dom.boundsSettings?.setAttribute('aria-expanded', String(state.boundsOpen === true));
    if (dom.selectBox) dom.selectBox.classList.toggle('active', state.selectionMode === 'box');
    if (dom.selectCorners) dom.selectCorners.classList.toggle('active', state.selectionMode === 'corners');
    if (dom.selectWand) dom.selectWand.classList.toggle('active', state.selectionMode === 'wand');
    if (dom.fillMode) dom.fillMode.value = state.fillMode;
    if (dom.fillWallRow) dom.fillWallRow.hidden = state.fillMode !== 'custom';
    for (const button of dom.fillWallButtons) {
      const active = Boolean(state.fillWalls[button.dataset.voxelWall]);
      button.classList.toggle('active', active);
      button.setAttribute('aria-pressed', String(active));
    }
    if (dom.paste) dom.paste.disabled = !state.clipboard;
    if (dom.stack) dom.stack.disabled = !state.clipboard;
    syncTerrainBusy();
    updateSelectionInfo();
    syncMaskUI();
    syncHotbarActive();
    updateHud();
  }

  function setTool(tool) {
    if (!['brush', 'shape', 'select', 'paint', 'terrain'].includes(tool)) return;
    const previous = state.tool;
    if (previous === 'terrain' && tool !== 'terrain') {
      cancelTerrainLiveUpdate();
      // Leaving the Terrain tool keeps the live-previewed terrain and commits
      // it in one undo step instead of discarding the operator's edits.
      host.commitTerrainLivePreview?.();
      terrainPreviewDeactivate();
    }
    state.tool = tool;
    state.stroke = null;
    state.shapeDrag = null;
    state.selectDrag = null;
    clearPreviewTransient();
    if (tool === 'terrain') {
      refreshTerrainPanel();
      terrainPreviewResizeCanvas();
      terrainPreviewScheduleDraw();
      const startInitialPreview = () => {
        if (!state.active || state.tool !== 'terrain') return;
        const current = object();
        // A fresh or blank voxel has no generated volume yet; show the panel's
        // current settings in the world view immediately instead of waiting
        // for the operator to edit a value first.
        if (!current?.terrain) scheduleTerrainLiveUpdate({ immediate: true });
      };
      const pending = host.refreshTerrainPlugins?.({ rescan: true });
      if (pending && typeof pending.then === 'function') {
        pending.then(() => {
          if (!state.active || state.tool !== 'terrain') return;
          refreshTerrainPanel();
          startInitialPreview();
        }).catch(() => {});
      } else {
        startInitialPreview();
      }
    }
    syncControls();
    refreshPreview();
    host.requestRender(1);
  }

  function setBoundaryMode(mode) {
    if (!state.active || !state.objectId) return false;
    const next = normalizeVoxelBoundaryMode(mode);
    if (next === state.boundaryMode) {
      syncControls();
      return false;
    }
    state.boundaryMode = next;
    state.hover = null;
    state.previewCells = [];
    state.previewShape = null;
    host.setBoundaryMode?.(state.objectId, next);
    syncControls();
    refreshPreview();
    host.requestRender(1);
    return true;
  }

  function setInfiniteWalls(flag) {
    const next = normalizeVoxelInfiniteWalls(flag);
    if (next === (state.infiniteWalls !== false)) return false;
    state.infiniteWalls = next;
    host.setBoundsSettings?.(state.objectId, { infiniteWalls: next });
    const currentObject = object();
    if (currentObject) state.infiniteWalls = normalizeVoxelInfiniteWalls(currentObject.infiniteWalls);
    if (state.boundsOpen) syncBoundsPopover();
    syncControls();
    refreshPreview();
    host.requestRender(1);
    return true;
  }

  function setBoundaryWallsFirst(flag) {
    if (!state.active || !state.objectId) return false;
    const next = normalizeVoxelBoundaryWallsFirst(flag);
    if (next === (state.boundaryWallsFirst === true)) {
      syncControls();
      return false;
    }
    state.boundaryWallsFirst = next;
    state.hover = null;
    state.previewCells = [];
    state.previewShape = null;
    host.setBoundaryWallsFirst?.(state.objectId, next);
    syncControls();
    refreshPreview();
    host.requestRender(1);
    return true;
  }

  function readBoundsValue(input, fallback) {
    const value = Number(input?.value);
    return Number.isFinite(value) ? Math.max(1, Math.min(MAX_EDIT_DIMENSION, Math.trunc(value))) : fallback;
  }

  function anchorsFromBoundsUi() {
    const anchors = ['center', 'center', 'center'];
    for (const button of dom.boundsAnchors || []) {
      if (button.getAttribute('aria-pressed') !== 'true') continue;
      const axis = 'xyz'.indexOf(button.dataset.boundsAnchorAxis);
      if (axis >= 0) anchors[axis] = button.dataset.boundsAnchor;
    }
    return normalizeVoxelBoundsAnchors(anchors);
  }

  function describeAnchors(anchors) {
    const normalized = normalizeVoxelBoundsAnchors(anchors);
    return normalized.map((mode, axis) => {
      const glyph = 'xyz'[axis];
      if (mode === 'min') return `-${glyph}`;
      if (mode === 'max') return `+${glyph}`;
      return `${glyph}:center`;
    }).join(' ');
  }

  function updateBoundsHint() {
    if (!dom.boundsHint) return;
    const autoGrow = dom.boundsAutoGrow ? Boolean(dom.boundsAutoGrow.checked) : true;
    const infiniteWalls = dom.boundsInfiniteWalls ? Boolean(dom.boundsInfiniteWalls.checked) : state.infiniteWalls !== false;
    const anchors = dom.boundsAnchors?.length ? anchorsFromBoundsUi() : state.boundsAnchors;
    const wallText = infiniteWalls
      ? ' Infinite walls continues strokes on the boundary wall they started on, past the bounds and other walls.'
      : ' Infinite walls off: strokes stop at the finite walls.';
    const anchorText = ` Size anchors: ${describeAnchors(anchors)}.`;
    dom.boundsHint.textContent = (autoGrow
      ? 'Auto-grow expands the bounds when placing outside. Minimum stops manual resizing and Trim from going smaller.'
      : 'Fixed size: edits outside are clipped and cannot grow the volume. Minimum stops manual resizing going smaller.')
      + wallText + anchorText;
  }

  function syncBoundsPopover() {
    const d = dims();
    const minDims = normalizeVoxelMinDimensions(state.minDimensions);
    const anchors = normalizeVoxelBoundsAnchors(state.boundsAnchors);
    if (dom.boundsWidth) dom.boundsWidth.value = String(d[0] || 1);
    if (dom.boundsHeight) dom.boundsHeight.value = String(d[1] || 1);
    if (dom.boundsDepth) dom.boundsDepth.value = String(d[2] || 1);
    if (dom.boundsMinX) dom.boundsMinX.value = String(minDims[0]);
    if (dom.boundsMinY) dom.boundsMinY.value = String(minDims[1]);
    if (dom.boundsMinZ) dom.boundsMinZ.value = String(minDims[2]);
    if (dom.boundsAutoGrow) dom.boundsAutoGrow.checked = state.autoGrow !== false;
    if (dom.boundsInfiniteWalls) dom.boundsInfiniteWalls.checked = state.infiniteWalls !== false;
    for (const button of dom.boundsAnchors || []) {
      const axis = 'xyz'.indexOf(button.dataset.boundsAnchorAxis);
      button.setAttribute('aria-pressed', String(axis >= 0 && anchors[axis] === button.dataset.boundsAnchor));
    }
    updateBoundsHint();
  }

  function currentVoxelRules() {
    return normalizeVoxelMinecraftRules(host.getVoxelRules?.(state.objectId) || {});
  }

  function syncRulesPopover() {
    const rules = currentVoxelRules();
    for (const key of VOXEL_MINECRAFT_RULE_KEYS) {
      const input = dom.ruleInputs?.[key];
      if (input) input.checked = rules[key] !== false;
    }
  }

  function closeRulesPopover() {
    state.rulesOpen = false;
    if (dom.rulesPopover) dom.rulesPopover.hidden = true;
    dom.rulesSettings?.setAttribute('aria-expanded', 'false');
  }

  function openRulesPopover() {
    if (!state.active) return false;
    if (state.viewOpen) closeViewPopover();
    if (state.boundsOpen) closeBoundsPopover();
    state.rulesOpen = true;
    syncRulesPopover();
    if (dom.rulesPopover) dom.rulesPopover.hidden = false;
    dom.rulesSettings?.setAttribute('aria-expanded', 'true');
    return true;
  }

  function toggleRulesPopover() {
    if (state.rulesOpen) {
      closeRulesPopover();
      return false;
    }
    return openRulesPopover();
  }

  function syncRenderModeControls() {
    const mode = host.getRenderMode?.() === 'rendered' ? 'rendered' : 'editor';
    for (const button of dom.renderButtons || []) {
      button.setAttribute('aria-pressed', String(button.dataset.voxelRender === mode));
    }
  }

  function syncAnimationControls() {
    const animation = host.getVoxelAnimationState?.() || { playing: true, paused: false };
    const rules = currentVoxelRules();
    const disabled = rules.animations === false;
    for (const button of [dom.animPlay, dom.animPause, dom.animStop]) {
      if (button) button.disabled = disabled;
    }
    dom.animPlay?.setAttribute('aria-pressed', String(animation.playing === true && !disabled));
    dom.animPause?.setAttribute('aria-pressed', String(animation.paused === true || disabled));
  }

  function refreshRules() {
    syncRulesPopover();
    syncRenderModeControls();
    syncAnimationControls();
  }

  function openViewPopover() {
    if (!state.active) return false;
    if (state.boundsOpen) closeBoundsPopover();
    if (state.rulesOpen) closeRulesPopover();
    state.viewOpen = true;
    if (dom.viewPopover) dom.viewPopover.hidden = false;
    dom.viewSettings?.setAttribute('aria-expanded', 'true');
    syncControls();
    return true;
  }

  function closeViewPopover() {
    state.viewOpen = false;
    if (dom.viewPopover) dom.viewPopover.hidden = true;
    dom.viewSettings?.setAttribute('aria-expanded', 'false');
  }

  function toggleViewPopover() {
    return state.viewOpen ? (closeViewPopover(), false) : openViewPopover();
  }

  function openBoundsPopover() {
    if (!state.active) return false;
    if (state.viewOpen) closeViewPopover();
    if (state.rulesOpen) closeRulesPopover();
    state.boundsOpen = true;
    syncBoundsPopover();
    if (dom.boundsPopover) dom.boundsPopover.hidden = false;
    dom.boundsSettings?.setAttribute('aria-expanded', 'true');
    return true;
  }

  function closeBoundsPopover() {
    state.boundsOpen = false;
    state.viewOpen = false;
    if (dom.boundsPopover) dom.boundsPopover.hidden = true;
    if (dom.viewPopover) dom.viewPopover.hidden = true;
    dom.boundsSettings?.setAttribute('aria-expanded', 'false');
    dom.viewSettings?.setAttribute('aria-expanded', 'false');
  }

  function toggleBoundsPopover() {
    if (state.boundsOpen) {
      closeBoundsPopover();
      return false;
    }
    return openBoundsPopover();
  }

  function applyBoundsSettings(settings = {}) {
    if (!state.active) return false;
    const v = volume();
    if (!v) return false;
    const current = (v.dimensions || [1, 1, 1]).slice();
    const requested = Array.isArray(settings.dimensions) ? settings.dimensions : current;
    const minDims = normalizeVoxelMinDimensions(settings.minDimensions ?? state.minDimensions);
    const anchors = normalizeVoxelBoundsAnchors(settings.anchors ?? state.boundsAnchors);
    const autoGrow = settings.autoGrow == null
      ? state.autoGrow !== false
      : normalizeVoxelAutoGrow(settings.autoGrow);
    const infiniteWalls = settings.infiniteWalls == null
      ? state.infiniteWalls !== false
      : normalizeVoxelInfiniteWalls(settings.infiniteWalls);
    const target = [0, 1, 2].map((axis) => {
      const value = Number(requested[axis]);
      const size = Number.isFinite(value) ? Math.max(1, Math.min(MAX_EDIT_DIMENSION, Math.trunc(value))) : current[axis];
      return Math.max(size, minDims[axis]);
    });
    let result;
    try {
      result = resizeVoxelVolume(v, target, { minDimensions: minDims, anchors });
    } catch (error) {
      host.notify?.(error?.message || String(error));
      return false;
    }
    const volumeResult = result?.changed ? { ...result, resizeBounds: true } : null;
    host.setBoundsSettings?.(state.objectId, {
      volumeResult,
      autoGrow,
      minDimensions: minDims,
      boundsAnchors: anchors,
      infiniteWalls,
    });
    if (result?.changed) shiftSelectionForResult(result);
    const currentObject = object();
    if (currentObject) {
      state.autoGrow = normalizeVoxelAutoGrow(currentObject.autoGrow);
      state.minDimensions = normalizeVoxelMinDimensions(currentObject.minDimensions);
      state.boundsAnchors = normalizeVoxelBoundsAnchors(currentObject.boundsAnchors);
      state.infiniteWalls = normalizeVoxelInfiniteWalls(currentObject.infiniteWalls);
      state.boundaryMode = normalizeVoxelBoundaryMode(currentObject.boundaryMode);
      state.boundaryWallsFirst = normalizeVoxelBoundaryWallsFirst(currentObject.boundaryWallsFirst);
    } else {
      state.autoGrow = autoGrow;
      state.minDimensions = minDims;
      state.boundsAnchors = anchors;
      state.infiniteWalls = infiniteWalls;
    }
    clampSelectionToVolume();
    state.shapeDrag = null;
    state.selectDrag = null;
    state.anchor = null;
    updateStats();
    syncControls();
    refreshPreview();
    host.requestRender(1);
    return true;
  }

  function applyBoundsPopover() {
    const current = dims();
    const ok = applyBoundsSettings({
      dimensions: [
        readBoundsValue(dom.boundsWidth, current[0]),
        readBoundsValue(dom.boundsHeight, current[1]),
        readBoundsValue(dom.boundsDepth, current[2]),
      ],
      minDimensions: [
        readBoundsValue(dom.boundsMinX, 1),
        readBoundsValue(dom.boundsMinY, 1),
        readBoundsValue(dom.boundsMinZ, 1),
      ],
      autoGrow: dom.boundsAutoGrow ? Boolean(dom.boundsAutoGrow.checked) : true,
      infiniteWalls: dom.boundsInfiniteWalls ? Boolean(dom.boundsInfiniteWalls.checked) : true,
      anchors: anchorsFromBoundsUi(),
    });
    if (ok) closeBoundsPopover();
    return ok;
  }

  function clearPreviewTransient() {
    state.anchor = null;
    state.pastePending = false;
    state.shapeDrag = null;
    state.selectDrag = null;
    state.selectCorner = null;
  }

  function previewKindForMode() {
    if (state.pastePending) return 'paste';
    if (state.tool === 'select') return 'selection';
    if (state.tool === 'paint') return state.paintMode === 'face' ? 'face' : (state.paintMode === 'eyedropper' ? 'sample' : 'paint');
    if (state.tool === 'brush' && state.brushMode === 'erase') return 'erase';
    if (state.tool === 'brush' && state.brushMode === 'paint') return 'paint';
    if (state.tool === 'brush' && state.brushMode === 'smooth') return 'smooth';
    return 'place';
  }

  function shapeCellsBetween(start, target, settings) {
    if (!start || !target || !settings) return [];
    if (settings.kind === 'line') {
      if (settings.origin === 'center') {
        const opposite = [
          start[0] * 2 - target[0],
          start[1] * 2 - target[1],
          start[2] * 2 - target[2],
        ];
        return restrictCells(mirrorCells(lineCells(opposite, target)));
      }
      return restrictCells(mirrorCells(lineCells(start, target)));
    }
    let min;
    let max;
    if (settings.origin === 'center') {
      const half = [0, 1, 2].map((axis) => Math.abs(target[axis] - start[axis]));
      min = [start[0] - half[0], start[1] - half[1], start[2] - half[2]];
      max = [start[0] + half[0], start[1] + half[1], start[2] + half[2]];
    } else {
      min = [0, 1, 2].map((axis) => Math.min(start[axis], target[axis]));
      max = [0, 1, 2].map((axis) => Math.max(start[axis], target[axis]));
    }
    let cells;
    if (settings.kind === 'box') cells = boxShapeCells(min, max, settings.boxMode);
    else if (settings.kind === 'sphere') cells = sphereBoundsCells(min, max);
    else if (settings.kind === 'cylinder') cells = cylinderBoundsCells(min, max, settings.axis);
    else return [];
    return restrictCells(mirrorCells(cells));
  }

  const LARGE_PREVIEW_RADIUS = { sphere: 6, cube: 5, cylinder: 5, diamond: 8 };

  function brushPreviewDescriptor(hit) {
    if (!hit || state.tool !== 'brush') return null;
    if (hit.empty && state.brushMode !== 'place') return null;
    if (state.brushMode === 'smooth') return null;
    const shape = ['cube', 'sphere', 'cylinder', 'diamond'].includes(state.brushShape)
      ? state.brushShape
      : 'cube';
    const radius = Math.max(0, Math.min(32, Math.trunc(Number(state.brushRadius) || 0)));
    if (radius < (LARGE_PREVIEW_RADIUS[shape] || 6)) return null;
    const target = state.brushMode === 'place' ? placementCell(hit) : hit.cell;
    if (!target) return null;
    return { shape, radius, center: target.slice(), axis: state.brushAxis || 'y' };
  }

  function paintPreviewDescriptor(hit) {
    if (!hit || state.tool !== 'paint' || state.paintMode !== 'paint') return null;
    const radius = Math.max(0, Math.min(32, Math.trunc(Number(state.paintRadius) || 0)));
    if (radius < 6 || !hit.cell) return null;
    return { shape: 'sphere', radius, center: hit.cell.slice(), axis: 'y' };
  }

  function previewShapeForHit(hit) {
    return brushPreviewDescriptor(hit) || paintPreviewDescriptor(hit);
  }

  function setPreviewForHit(hit) {
    state.previewShape = previewShapeForHit(hit);
    state.previewCells = state.previewShape ? [] : computePreviewCells(hit);
    state.previewKind = previewKindForMode();
  }

  function maskPreviewCells(cells, v = volume()) {
    const mask = editMask();
    if (!mask || !v || !cells?.length) return cells;
    return filterVoxelCellsByMask(v, cells, mask);
  }

  function computePreviewCells(hit) {
    const v = volume();
    if (!v || !hit) return [];
    if (previewShapeForHit(hit)) return [];
    if (state.pastePending && state.clipboard) {
      const target = placementCell(hit);
      if (!target) return [];
      const cells = state.clipboard.cells.map((entry) => ({
        x: target[0] + entry.dx,
        y: target[1] + entry.dy,
        z: target[2] + entry.dz,
      }));
      return maskPreviewCells(restrictCells(cells), v);
    }
    if (hit.empty) {
      if (state.tool === 'brush' && state.brushMode !== 'place') return [];
      if (state.tool === 'paint') return [];
      if (state.tool === 'select' && state.selectionMode === 'wand') return [];
    }
    if (state.tool === 'brush' || (state.tool === 'paint' && state.paintMode === 'paint')) {
      if (state.tool === 'brush') {
        const target = state.brushMode === 'place' ? placementCell(hit) : hit.cell;
        if (!target) return [];
        if (state.brushMode === 'smooth') {
          // Preview the surface columns the heightmap smooth brush will touch
          // rather than a full 3D sphere of ghost cells, so the overlay reads
          // as a ground footprint and does not bury the terrain underneath.
          const radius = Math.max(1, Math.round(state.brushRadius));
          const reach = (radius + 0.5) * (radius + 0.5);
          const cx = target[0];
          const cz = target[2];
          const tops = new Map();
          for (const cell of v.cells || []) {
            const dx = cell.x - cx;
            const dz = cell.z - cz;
            if (Math.abs(dx) > radius || Math.abs(dz) > radius) continue;
            if (dx * dx + dz * dz > reach) continue;
            const key = `${cell.x},${cell.z}`;
            const previous = tops.get(key);
            if (!previous || cell.y > previous.y) tops.set(key, cell);
          }
          return [...tops.values()].map((cell) => ({ x: cell.x, y: cell.y, z: cell.z }));
        }
        return maskPreviewCells(
          cellBrush(target, { shape: state.brushShape, radius: state.brushRadius, axis: state.brushAxis }),
          v,
        );
      }
      if (state.paintMode !== 'paint') {
        return maskPreviewCells([{ x: hit.cell[0], y: hit.cell[1], z: hit.cell[2] }], v);
      }
      return maskPreviewCells(
        cellBrush(hit.cell, { shape: 'sphere', radius: state.paintRadius, axis: 'y' }),
        v,
      );
    }
    if (state.tool === 'shape') {
      const target = placementCell(hit);
      if (!target) return [];
      const settings = state.shapeDrag || {
        kind: state.shapeKind,
        origin: state.shapeOrigin,
        boxMode: state.shapeBoxMode,
        axis: state.shapeAxis,
      };
      const start = state.shapeDrag?.start || target;
      state.lastShapeError = null;
      try {
        return maskPreviewCells(shapeCellsBetween(start, target, settings), v);
      } catch (error) {
        state.lastShapeError = error?.message || String(error);
        return [];
      }
    }
    if (state.tool === 'select') {
      if (state.selectionMode === 'wand') return [];
      const start = state.selectDrag?.start || state.selectCorner?.start || state.anchor;
      if (!start) return [{ x: hit.cell[0], y: hit.cell[1], z: hit.cell[2] }];
      const min = [0, 1, 2].map((axis) => Math.min(start[axis], hit.cell[axis]));
      const max = [0, 1, 2].map((axis) => Math.max(start[axis], hit.cell[axis]));
      const total = (max[0] - min[0] + 1) * (max[1] - min[1] + 1) * (max[2] - min[2] + 1);
      if (total > 4096) return [];
      const cells = [];
      for (let x = min[0]; x <= max[0]; x++) {
        for (let y = min[1]; y <= max[1]; y++) {
          for (let z = min[2]; z <= max[2]; z++) cells.push({ x, y, z });
        }
      }
      return cells;
    }
    return [];
  }

  function refreshPreview(event = null) {
    if (!state.active) return;
    const obj = object();
    if (!obj) return;
    if (event) state.hover = host.voxelHitAt(event, obj);
    setPreviewForHit(state.hover);
    updateHud();
    if (!event) host.requestRender(1);
  }

  let statsFrame = 0;
  function scheduleStatsRefresh() {
    if (statsFrame) return;
    // Render runs first on the next frame and caches the packed mesh stats;
    // reading them after that avoids a second greedy analysis on every edit.
    statsFrame = requestAnimationFrame(() => {
      statsFrame = 0;
      if (state.active) updateStats();
    });
  }

  function afterMutation({ refreshPalette = true, stats = true } = {}) {
    const paletteSig = (volume()?.palette || []).join('|');
    if (refreshPalette && paletteSig !== state.paletteSignature) {
      state.paletteSignature = paletteSig;
      renderPalette();
    }
    if (stats) scheduleStatsRefresh();
    clampSelectionToVolume();
    updateSelectionInfo();
    syncMaskUI();
    syncHotbarActive();
    refreshPreview();
  }

  function shiftSelectionForResult(result) {
    const shift = result?.shift;
    if (!Array.isArray(shift) || !shift.some((value) => Math.abs(Number(value) || 0) > 1e-9)) return;
    if (state.selection) {
      const regions = selectionRegions().map((region) => {
        if (region.kind === 'box') {
          return boxRegion(
            [region.min[0] + shift[0], region.min[1] + shift[1], region.min[2] + shift[2]],
            [region.max[0] + shift[0], region.max[1] + shift[1], region.max[2] + shift[2]],
          );
        }
        return cellsRegion((region.cells || []).map((cell) => ({
          x: cell.x + shift[0], y: cell.y + shift[1], z: cell.z + shift[2],
        })));
      });
      state.selection = selectionFromRegions(regions);
    }
    if (state.anchor) state.anchor = [state.anchor[0] + shift[0], state.anchor[1] + shift[1], state.anchor[2] + shift[2]];
    if (state.clipboardOrigin) {
      state.clipboardOrigin = [
        state.clipboardOrigin[0] + shift[0],
        state.clipboardOrigin[1] + shift[1],
        state.clipboardOrigin[2] + shift[2],
      ];
    }
  }

  function commitVolumeResult(result, { before = null } = {}) {
    const out = host.applyVolumeResult(state.objectId, result, { history: false, before });
    if (out) shiftSelectionForResult(result);
    return out;
  }

  function applyResult(result, { before = null } = {}) {
    if (!result) return null;
    const historyBefore = before || host.captureHistory();
    const out = commitVolumeResult(result, { before });
    host.pushHistory(historyBefore);
    afterMutation();
    return out;
  }

  function applyVolumeCommand(nextVolume, localOffset = [0, 0, 0]) {
    return applyResult({ volume: nextVolume, localOffset, changed: true });
  }

  function editBrushAt(hit, { before, mode }) {
    const v = volume();
    if (!v || !hit) return false;
    const effectiveMode = hit.shift ? (mode === 'place' ? 'erase' : mode === 'erase' ? 'place' : mode) : mode;
    const mask = editMask();
    if (effectiveMode === 'erase') {
      const cells = cellBrush(hit.cell, { shape: state.brushShape, radius: state.brushRadius, axis: state.brushAxis });
      const result = eraseVoxelCells(v, cells, { mask });
      if (!result.changed) return false;
      return Boolean(commitVolumeResult(result, { before }));
    }
    if (effectiveMode === 'paint') {
      const cells = cellBrush(hit.cell, { shape: state.brushShape, radius: state.brushRadius, axis: state.brushAxis });
      const result = paintVoxelCells(v, cells, { color: blockValue(), mask });
      if (!result.changed) return false;
      return Boolean(commitVolumeResult(result, { before }));
    }
    if (effectiveMode === 'reshape') {
      const cells = cellBrush(hit.cell, { shape: state.brushShape, radius: state.brushRadius, axis: state.brushAxis });
      const result = paintVoxelCells(v, cells, { shape: blockShapeCode(), mask });
      if (!result.changed) return false;
      return Boolean(commitVolumeResult(result, { before }));
    }
    if (effectiveMode === 'smooth') {
      const result = smoothVoxelCells(v, hit.cell, {
        radius: state.brushRadius,
        iterations: 4,
        mask,
      });
      if (!result.changed) return false;
      return Boolean(commitVolumeResult(result, { before }));
    }
    const target = placementCell(hit);
    if (!target) return false;
    const cells = cellBrush(target, { shape: state.brushShape, radius: state.brushRadius, axis: state.brushAxis });
    const result = placeVoxelCells(v, cells, { color: blockValue(), shape: blockShapeCode(), mask });
    if (!result.changed) return false;
    return Boolean(commitVolumeResult(result, { before }));
  }

  function applyBrushCenters(centers, stroke) {
    const v = volume();
    if (!v || !centers.length) return false;
    if (stroke.mode === 'smooth') {
      // Heightmap smoothing is non-linear; cap the number of stamps per pointer
      // sample and space them by half the brush radius so a long drag stays
      // responsive while still tracing a path. Mirroring applies to the stamp
      // centres just like it applies to brush footprints in the other modes.
      const spacing = Math.max(1, Math.round((Number(stroke.radius) || 1) * 0.5));
      const spaced = [];
      let previous = null;
      for (const center of centers) {
        const x = Math.trunc(Array.isArray(center) ? center[0] : center.x);
        const y = Math.trunc(Array.isArray(center) ? center[1] : center.y);
        const z = Math.trunc(Array.isArray(center) ? center[2] : center.z);
        if (previous && Math.hypot(x - previous[0], z - previous[1]) < spacing) continue;
        spaced.push({ x, y, z });
        previous = [x, z];
      }
      if (!spaced.length) {
        const center = centers[centers.length - 1];
        spaced.push({
          x: Math.trunc(Array.isArray(center) ? center[0] : center.x),
          y: Math.trunc(Array.isArray(center) ? center[1] : center.y),
          z: Math.trunc(Array.isArray(center) ? center[2] : center.z),
        });
      }
      let stamps = uniqueCells(mirrorCells(spaced));
      if (stamps.length > 24) {
        const stride = Math.ceil(stamps.length / 24);
        stamps = stamps.filter((_, index) => index % stride === 0 || index === stamps.length - 1);
      }
      let working = v;
      let changed = false;
      try {
        for (const center of stamps) {
          const result = smoothVoxelCells(working, center, {
            radius: stroke.radius,
            iterations: 4,
            mask: stroke.mask ?? editMask(),
          });
          if (!result.changed) continue;
          working = result.volume;
          changed = true;
        }
      } catch (error) {
        host.notify?.(error?.message || String(error));
        return false;
      }
      if (!changed) return false;
      commitVolumeResult({
        volume: working,
        localOffset: [0, 0, 0],
        shift: [0, 0, 0],
        changed: true,
      }, { before: stroke.before });
      stroke.changed = true;
      return true;
    }
    let cells = [];
    for (const center of centers) {
      cells.push(...brushCells(center, { shape: stroke.shape, radius: stroke.radius, axis: stroke.axis }));
    }
    const mirroring = state.mirror.x || state.mirror.y || state.mirror.z;
    if (mirroring || centers.length > 1) cells = uniqueCells(mirrorCells(cells, { unique: false }));
    cells = restrictCells(cells);
    if (!cells.length) return false;
    let result;
    const mask = stroke.mask ?? editMask();
    try {
      if (stroke.mode === 'erase') result = eraseVoxelCells(v, cells, { mask });
      else if (stroke.mode === 'paint') result = paintVoxelCells(v, cells, { color: blockValue(), mask });
      else if (stroke.mode === 'reshape') result = paintVoxelCells(v, cells, { shape: blockShapeCode(), mask });
      else result = placeVoxelCells(v, cells, { color: blockValue(), shape: blockShapeCode(), mask });
    } catch (error) {
      host.notify?.(error?.message || String(error));
      return false;
    }
    if (!result.changed) return false;
    commitVolumeResult(result, { before: stroke.before });
    stroke.changed = true;
    if (Array.isArray(result.shift) && result.shift.some((value) => value !== 0)) {
      shiftStrokeRecentCells(stroke, result.shift);
      if (stroke.last) {
        stroke.last = [
          stroke.last[0] + result.shift[0],
          stroke.last[1] + result.shift[1],
          stroke.last[2] + result.shift[2],
        ];
      }
    }
    if (stroke.mode === 'place' && Number(stroke.radius) > 0 && state.selfIgnoreMs > 0
      && Array.isArray(result.added) && result.added.length) {
      if (!(stroke.recentCells instanceof Map)) stroke.recentCells = new Map();
      if (!(stroke.ownCells instanceof Set)) stroke.ownCells = new Set();
      const expiry = performance.now() + state.selfIgnoreMs;
      for (const cell of result.added) {
        const x = Array.isArray(cell) ? cell[0] : cell.x;
        const y = Array.isArray(cell) ? cell[1] : cell.y;
        const z = Array.isArray(cell) ? cell[2] : cell.z;
        const key = `${x},${y},${z}`;
        stroke.ownCells.add(key);
        stroke.recentCells.set(key, expiry);
      }
      // A continuous stroke keeps refreshing its own-cell timer so slow drags
      // still pass through earlier dabs; stopping for STROKE_SELF_IGNORE_MS
      // lets those cells become valid movement targets again (double back).
      for (const key of stroke.recentCells.keys()) stroke.recentCells.set(key, expiry);
    }
    return true;
  }

  function strokeBrushSettings() {
    if (state.tool === 'paint') return { shape: 'sphere', radius: state.paintRadius, axis: 'y' };
    return { shape: state.brushShape, radius: state.brushRadius, axis: state.brushAxis };
  }

  function strokeRecentOptions(stroke) {
    if (!(state.selfIgnoreMs > 0)) return null;
    const recent = stroke?.recentCells;
    if (!recent?.size && !stroke?.ownCells?.size) return null;
    const now = performance.now();
    // Continuous pointer movement keeps the whole stroke's added cells hidden,
    // even when a slow drag takes longer than the timer for an early dab.
    // Pausing for state.selfIgnoreMs lets movement target the stroke's own
    // cells again for an intentional double-back. A value of 0 disables the
    // entire self-hit delay.
    const activeMove = (now - Number(stroke?.lastMoveAt || 0)) < state.selfIgnoreMs;
    const own = activeMove ? stroke?.ownCells : null;
    if (!recent?.size && !own?.size) return null;
    let ignore = null;
    if (recent?.size) {
      for (const [key, expiry] of recent) {
        if (expiry > now) {
          if (!ignore) ignore = new Set();
          ignore.add(key);
        } else {
          recent.delete(key);
        }
      }
    }
    if (own?.size) {
      if (!ignore) ignore = new Set();
      for (const key of own) ignore.add(key);
    }
    return ignore ? { ignore } : null;
  }

  function shiftStrokeRecentCells(stroke, shift) {
    if (!Array.isArray(shift) || !shift.some((value) => value !== 0)) return;
    const moveKey = (key) => {
      const [x, y, z] = key.split(',').map(Number);
      return `${x + shift[0]},${y + shift[1]},${z + shift[2]}`;
    };
    if (stroke?.recentCells?.size) {
      const moved = new Map();
      for (const [key, expiry] of stroke.recentCells) moved.set(moveKey(key), expiry);
      stroke.recentCells = moved;
    }
    if (stroke?.ownCells?.size) {
      const moved = new Set();
      for (const key of stroke.ownCells) moved.add(moveKey(key));
      stroke.ownCells = moved;
    }
  }

  function strokeHitAt(stroke, event, obj) {
    if (stroke?.planeAnchor && host.voxelInfinitePlaneHit) {
      return host.voxelInfinitePlaneHit(event, obj, stroke.planeAnchor, stroke.mode);
    }
    return host.voxelHitAt(event, obj, strokeRecentOptions(stroke));
  }

  function resolveStrokeTarget(stroke, { lockPlane = true } = {}) {
    const obj = object();
    if (!obj || !stroke?.pointer) return null;
    const pointerEvent = {
      clientX: stroke.pointer.x,
      clientY: stroke.pointer.y,
      shiftKey: Boolean(stroke.shiftKey),
    };
    const hit = lockPlane
      ? strokeHitAt(stroke, pointerEvent, obj)
      : host.voxelHitAt(pointerEvent, obj, strokeRecentOptions(stroke));
    if (!hit) return null;
    state.hover = hit;
    const target = stroke.mode === 'place'
      ? placementCell(hit)
      : [hit.cell[0], hit.cell[1], hit.cell[2]];
    if (!target) return null;
    return { hit, target };
  }

  function beginStroke(hit, mode, event) {
    if (hit.empty && mode !== 'place') return;
    const before = host.captureHistory();
    const settings = strokeBrushSettings();
    const strokeCell = mode === 'place' ? placementCell(hit) : [hit.cell[0], hit.cell[1], hit.cell[2]];
    const placement = state.tool === 'brush' ? state.brushPlacement : 'auto';
    const speed = state.tool === 'brush' ? state.brushSpeed : MAX_STROKE_SPEED;
    const pointer = { x: Number(event?.clientX) || 0, y: Number(event?.clientY) || 0 };
    const activeObject = object();
    const planeAnchor = state.infiniteWalls !== false && activeObject && host.voxelPlaneAnchor
      ? host.voxelPlaneAnchor(hit, activeObject)
      : null;
    state.stroke = {
      pointerId: event?.pointerId ?? null,
      pointer,
      prevPointer: { ...pointer },
      shiftKey: Boolean(event?.shiftKey),
      mode,
      before,
      planeAnchor,
      last: strokeCell ? strokeCell.slice() : null,
      changed: false,
      stampStarted: false,
      tool: state.tool,
      placement,
      speed,
      speedBudget: 0,
      lastTime: performance.now(),
      shape: settings.shape,
      radius: settings.radius,
      axis: settings.axis,
      mask: editMask(),
      recentCells: new Map(),
      ownCells: new Set(),
      lastMoveAt: performance.now(),
      frame: 0,
      moveFrame: 0,
      pendingPointer: null,
    };
    // A click always stamps exactly one block at the clicked face in every
    // placement mode; Only while moving and Single simply stop there.
    if (strokeCell) {
      applyBrushCenters([strokeCell], state.stroke);
      state.stroke.stampStarted = true;
    }
    afterMutation({ refreshPalette: false, stats: false });
    if (state.stroke && state.stroke.placement === 'auto') scheduleStrokeFlush();
  }

  function cancelPendingStrokeMove(stroke) {
    if (!stroke) return null;
    if (stroke.moveFrame) {
      cancelAnimationFrame(stroke.moveFrame);
      stroke.moveFrame = 0;
    }
    const pending = stroke.pendingPointer;
    stroke.pendingPointer = null;
    return pending;
  }

  function finishStroke() {
    if (!state.stroke) return;
    cancelPendingStrokeMove(state.stroke);
    if (state.stroke.frame) {
      cancelAnimationFrame(state.stroke.frame);
      state.stroke.frame = 0;
    }
    const stroke = state.stroke;
    state.stroke = null;
    if (stroke.changed) host.pushHistory(stroke.before);
    afterMutation();
  }

  function cancelStroke() {
    if (!state.stroke) return;
    cancelPendingStrokeMove(state.stroke);
    if (state.stroke.frame) {
      cancelAnimationFrame(state.stroke.frame);
      state.stroke.frame = 0;
    }
    const stroke = state.stroke;
    state.stroke = null;
    if (stroke.changed) host.pushHistory(stroke.before);
    afterMutation();
  }

  function handlePointerDown(event) {
    if (!state.active || event.button !== 0) return false;
    const obj = object();
    if (!obj) return true;
    const hit = host.voxelHitAt(event, obj);
    state.hover = hit;
    if (!hit) {
      // Clicking empty space clears transient shape/selection drags but keeps
      // paste mode arming until Escape.
      if (!state.pastePending) {
        state.anchor = null;
        state.shapeDrag = null;
        state.selectDrag = null;
        state.selectCorner = null;
        refreshPreview();
      }
      return true;
    }
    if (state.tool === 'terrain') {
      refreshPreview();
      return true;
    }
    if (state.pastePending && state.clipboard) {
      const target = placementCell(hit);
      if (target) {
        let clipboard = state.clipboard;
        if (state.autoGrow === false) {
          const d = dims();
          const cells = clipboard.cells.filter((entry) => {
            const x = target[0] + entry.dx;
            const y = target[1] + entry.dy;
            const z = target[2] + entry.dz;
            return x >= 0 && y >= 0 && z >= 0 && x < d[0] && y < d[1] && z < d[2];
          });
          if (!cells.length) host.notify?.('clipboard falls outside the fixed bounds');
          else if (cells.length !== clipboard.cells.length) clipboard = { ...clipboard, cells };
        }
        if (clipboard?.cells?.length) {
          const result = pasteVoxelClipboard(volume(), clipboard, target, { replace: true, mask: editMask() });
          if (result.changed) applyResult(result);
        }
      }
      state.pastePending = false;
      refreshPreview();
      return true;
    }
    if (state.tool === 'brush') {
      const mode = event.shiftKey
        ? (state.brushMode === 'place' ? 'erase' : state.brushMode === 'erase' ? 'place' : state.brushMode)
        : state.brushMode;
      if (hit.empty && mode !== 'place') {
        refreshPreview();
        return true;
      }
      beginStroke(hit, mode, event);
      return true;
    }
    if (state.tool === 'shape') {
      const target = placementCell(hit);
      if (!target) return true;
      state.shapeDrag = {
        pointerId: event.pointerId ?? null,
        start: target.slice(),
        kind: state.shapeKind,
        origin: state.shapeOrigin,
        boxMode: state.shapeBoxMode,
        axis: state.shapeAxis,
      };
      state.anchor = target.slice();
      setPreviewForHit(hit);
      updateHud();
      host.requestRender(1);
      return true;
    }
    if (state.tool === 'select') {
      if (state.selectionMode === 'wand') {
        if (hit.empty) {
          refreshPreview();
          return true;
        }
        const cells = wandSelectionCells(volume(), hit.cell);
        const mode = selectionModifierMode(event);
        if (cells.length) applySelectionRegion(cellsRegion(cells), mode);
        else if (mode === 'replace') state.selection = null;
        updateSelectionInfo();
        refreshPreview();
        return true;
      }
      if (state.selectionMode === 'corners') {
        const target = hit.cell.slice();
        const pending = state.selectCorner;
        if (pending) {
          const min = [0, 1, 2].map((axis) => Math.min(pending.start[axis], target[axis]));
          const max = [0, 1, 2].map((axis) => Math.max(pending.start[axis], target[axis]));
          const eventMode = selectionModifierMode(event);
          const mode = eventMode === 'replace' ? pending.mode : eventMode;
          state.selectCorner = null;
          state.anchor = null;
          applySelectionRegion(boxRegion(min, max), mode);
        } else {
          state.selectCorner = { start: target, mode: selectionModifierMode(event) };
          state.anchor = target.slice();
        }
        setPreviewForHit(hit);
        updateSelectionInfo();
        updateHud();
        host.requestRender(1);
        return true;
      }
      const start = hit.cell.slice();
      state.selectDrag = {
        pointerId: event.pointerId ?? null,
        start,
        mode: selectionModifierMode(event),
      };
      state.anchor = start.slice();
      setPreviewForHit(hit);
      updateHud();
      host.requestRender(1);
      return true;
    }
    if (state.tool === 'paint') {
      if (hit.empty) {
        refreshPreview();
        return true;
      }
      if (state.paintMode === 'eyedropper') {
        const v = volume();
        const cell = currentCells().find((entry) => entry.x === hit.cell[0] && entry.y === hit.cell[1] && entry.z === hit.cell[2]);
        if (cell) {
          setActiveBlock(v.palette?.[cell.c] || '#ffffff');
        }
        refreshPreview();
        return true;
      }
      if (state.paintMode === 'face') {
        const face = hit.face || faceNameFromNormal(hit.normal);
        const result = paintVoxelCells(volume(), [{ x: hit.cell[0], y: hit.cell[1], z: hit.cell[2] }], {
          face,
          faceColor: blockValue(),
          mask: editMask(),
        });
        if (result.changed) applyResult(result);
        return true;
      }
      beginStroke(hit, 'paint', event);
      return true;
    }
    return true;
  }

  function applyStrokePath(stroke, target, maxCells = Infinity) {
    if (!target) return { changed: false, used: 0 };
    const last = stroke.last;
    if (!last) {
      stroke.last = target.slice();
      return { changed: false, used: 0 };
    }
    const sameCell = last[0] === target[0] && last[1] === target[1] && last[2] === target[2];
    const limit = Number.isFinite(maxCells) ? Math.max(0, Math.floor(maxCells)) : Infinity;
    if (sameCell) {
      if (stroke.stampStarted || limit < 1) return { changed: false, used: 0 };
      stroke.stampStarted = true;
      return { changed: applyBrushCenters([target], stroke), used: 1 };
    }
    const path = interpolateStrokeCells(last, target);
    const distance = path.length - 1;
    const fromIndex = stroke.stampStarted ? 1 : 0;
    const available = distance - fromIndex + 1;
    const count = Math.min(available, limit);
    if (count <= 0) return { changed: false, used: 0 };
    const centers = [];
    for (let i = fromIndex; i < fromIndex + count; i++) {
      centers.push([path[i].x, path[i].y, path[i].z]);
    }
    const end = path[fromIndex + count - 1];
    stroke.last = [end.x, end.y, end.z];
    stroke.stampStarted = true;
    const changed = applyBrushCenters(centers, stroke);
    return { changed, used: count };
  }

  // Pointer movement resamples the actual screen ray between the previous and
  // current pointer positions, so even one fast mouse move stamps a block on
  // every face the cursor crossed. Speed never throttles movement.
  function placeStrokeMovement() {
    const stroke = state.stroke;
    if (!stroke || stroke.placement === 'single') return false;
    const obj = object();
    if (!obj) return false;
    const currentPointer = stroke.pointer;
    const previousPointer = stroke.prevPointer || currentPointer;
    const dx = currentPointer.x - previousPointer.x;
    const dy = currentPointer.y - previousPointer.y;
    const pixelDistance = Math.hypot(dx, dy);
    // Ignore sub-1.5 px hand jitter around a click; wait until the accumulated
    // move crosses the threshold so a stationary click stays a single stamp.
    if (pixelDistance < 1.5) return false;
    const samples = Math.max(1, Math.min(128, Math.ceil(pixelDistance / 3)));
    const sameCell = (a, b) => Boolean(a && b
      && a[0] === b[0] && a[1] === b[1] && a[2] === b[2]);
    const targets = [];
    let lastHit = null;
    // A radius-8 sphere covers 17 cells across. Stamping every 3 px sample of
    // a drag generated dozens of nearly identical 2500-cell footprints and
    // stalled the frame; keep the same path surface at a spacing of half the
    // brush radius (radius 0/1 stay exact 1-cell steps).
    const spacing = stroke.mode === 'smooth'
      ? 1
      : Math.max(1, Math.round((Number(stroke.radius) || 0) * 0.5));
    let anchor = stroke.last;
    for (let i = 1; i <= samples; i++) {
      const t = i / samples;
      const sampleEvent = {
        clientX: previousPointer.x + dx * t,
        clientY: previousPointer.y + dy * t,
        shiftKey: Boolean(stroke.shiftKey),
      };
      const hit = strokeHitAt(stroke, sampleEvent, obj);
      if (!hit) continue;
      lastHit = hit;
      const target = stroke.mode === 'place'
        ? placementCell(hit)
        : [hit.cell[0], hit.cell[1], hit.cell[2]];
      if (!target) continue;
      if (sameCell(target, anchor)) continue;
      if (spacing > 1 && anchor) {
        const gap = Math.hypot(target[0] - anchor[0], target[1] - anchor[1], target[2] - anchor[2]);
        if (gap < spacing) continue;
      }
      targets.push(target.slice());
      anchor = target;
    }
    stroke.prevPointer = { ...currentPointer };
    stroke.lastMoveAt = performance.now();
    if (lastHit) state.hover = lastHit;
    if (!targets.length) return true;
    stroke.last = targets[targets.length - 1].slice();
    stroke.stampStarted = true;
    const changed = applyBrushCenters(targets, stroke);
    if (changed) {
      afterMutation({ refreshPalette: false, stats: false });
      host.requestRender(1);
    }
    return true;
  }

  function automaticStrokeTick(time = null) {
    const stroke = state.stroke;
    if (!stroke || stroke.placement !== 'auto') return;
    const now = Number.isFinite(time) ? time : performance.now();
    const previous = Number.isFinite(stroke.lastTime) ? stroke.lastTime : now;
    const dt = Math.max(4, Math.min(250, now - previous));
    stroke.lastTime = now;
    const speed = Math.max(0.1, Math.min(MAX_STROKE_SPEED, Number(stroke.speed) || 100));
    const cellsPerSecond = strokeCellsPerSecond(speed);
    // Movement resets the budget in handlePointerMove, so this accumulator only
    // advances while the pointer is held still.
    stroke.speedBudget = Math.min(120, (stroke.speedBudget || 0) + cellsPerSecond * (dt / 1000));
    let changedAny = false;
    while (stroke.speedBudget >= 1 && state.stroke === stroke) {
      // Stationary Automatic keeps pouring against live geometry (building
      // outward or digging deeper) rather than repeating the locked plane cell.
      // Stationary Automatic follows the same configurable ignore timer as
      // pointer movement: cells placed by this stroke stay hidden until the
      // delay expires, then become valid targets again.
      const resolved = resolveStrokeTarget(stroke, { lockPlane: false });
      if (!resolved) {
        stroke.speedBudget = 0;
        break;
      }
      const result = applyStrokePath(stroke, resolved.target, 1);
      if (result.used <= 0) {
        stroke.speedBudget = 0;
        break;
      }
      stroke.speedBudget -= result.used;
      if (result.changed) {
        changedAny = true;
      } else {
        // A stationary stamp that changes nothing (paint same colour, or a
        // placement clipped by fixed bounds) cannot make progress by repeating.
        stroke.speedBudget = 0;
        break;
      }
    }
    if (changedAny) {
      afterMutation({ refreshPalette: false, stats: false });
      host.requestRender(1);
    }
    if (state.stroke === stroke) scheduleStrokeFlush();
  }

  function scheduleStrokeFlush() {
    const stroke = state.stroke;
    if (!stroke || stroke.placement !== 'auto' || stroke.frame) return;
    const frame = requestAnimationFrame((timestamp) => {
      if (!state.stroke || state.stroke.frame !== frame) return;
      state.stroke.frame = 0;
      automaticStrokeTick(timestamp);
    });
    stroke.frame = frame;
  }

  function processStrokePointerMove(stroke, event) {
    if (!state.active || state.stroke !== stroke) return;
    const obj = object();
    if (!obj) return;
    stroke.pointer = { x: Number(event.clientX) || 0, y: Number(event.clientY) || 0 };
    stroke.shiftKey = Boolean(event.shiftKey);
    let hit = null;
    let moved = false;
    if (stroke.placement !== 'single') {
      moved = placeStrokeMovement();
      if (state.stroke === stroke && moved) {
        stroke.speedBudget = 0;
        stroke.lastTime = performance.now();
      }
      if (moved) hit = state.hover;
    }
    if (!hit) {
      hit = host.voxelHitAt(event, obj);
      if (state.stroke === stroke && (stroke.planeAnchor || stroke.recentCells?.size)) {
        const locked = strokeHitAt(stroke, event, obj);
        if (locked) hit = locked;
      }
    }
    state.hover = hit;
    setPreviewForHit(state.hover);
    updateHud();
    host.requestRender(1);
  }

  function handlePointerMove(event) {
    if (!state.active) return false;
    const obj = object();
    if (!obj) return false;
    if (state.stroke) {
      // Brushing on a large volume can take tens of milliseconds to remesh and
      // composite. Applying one pointer event per animation frame (sampling
      // the path from the previous pointer to the latest one) prevents queued
      // high-polling-rate mouse events from stacking multiple edits and renders
      // into one long task.
      const stroke = state.stroke;
      stroke.pendingPointer = {
        clientX: event.clientX,
        clientY: event.clientY,
        shiftKey: Boolean(event.shiftKey),
      };
      stroke.lastMoveAt = performance.now();
      stroke.speedBudget = 0;
      stroke.lastTime = performance.now();
      if (!stroke.moveFrame) {
        stroke.moveFrame = requestAnimationFrame(() => {
          if (state.stroke !== stroke) return;
          stroke.moveFrame = 0;
          const pending = stroke.pendingPointer;
          stroke.pendingPointer = null;
          if (pending) processStrokePointerMove(stroke, pending);
        });
      }
      return true;
    }
    const hit = host.voxelHitAt(event, obj);
    state.hover = hit;
    setPreviewForHit(state.hover);
    updateHud();
    host.requestRender(1);
    return true;
  }

  function handlePointerUp(event) {
    if (!state.active) return false;
    const obj = object();
    if (state.stroke) {
      const stroke = state.stroke;
      const pending = cancelPendingStrokeMove(stroke) || {
        clientX: event?.clientX ?? stroke.pointer.x,
        clientY: event?.clientY ?? stroke.pointer.y,
        shiftKey: Boolean(event?.shiftKey),
      };
      processStrokePointerMove(stroke, pending);
      if (state.stroke) finishStroke();
      return true;
    }
    if (obj && event) {
      const hit = host.voxelHitAt(event, obj);
      if (hit) state.hover = hit;
    }
    if (state.shapeDrag) {
      const cells = computePreviewCells(state.hover);
      state.shapeDrag = null;
      state.anchor = null;
      if (cells.length) {
        try {
          const result = placeVoxelCells(volume(), cells, {
            color: blockValue(),
            shape: blockShapeCode(),
            mask: editMask(),
          });
          if (result.changed) applyResult(result);
        } catch (error) {
          host.notify?.(error?.message || String(error));
        }
      } else if (state.lastShapeError) {
        host.notify?.(state.lastShapeError);
      } else if (state.autoGrow === false) {
        host.notify?.('shape falls outside the fixed bounds');
      }
      state.lastShapeError = null;
      refreshPreview();
      host.requestRender(1);
      return true;
    }
    if (state.selectDrag) {
      const drag = state.selectDrag;
      const goal = state.hover?.cell ? state.hover.cell.slice() : drag.start.slice();
      state.selectDrag = null;
      state.anchor = null;
      const min = [0, 1, 2].map((axis) => Math.min(drag.start[axis], goal[axis]));
      const max = [0, 1, 2].map((axis) => Math.max(drag.start[axis], goal[axis]));
      applySelectionRegion(boxRegion(min, max), drag.mode);
      updateSelectionInfo();
      refreshPreview();
      host.requestRender(1);
      return true;
    }
    return true;
  }

  function handleContextMenu(event) {
    if (!state.active) return false;
    event.preventDefault();
    if (state.stroke) cancelStroke();
    else if (state.pastePending) state.pastePending = false;
    else if (state.selectCorner) {
      // Keep the pending two-corner selection anchor while the camera orbits
      // or pans between clicks; Escape or Clear cancels it.
    } else if (state.shapeDrag || state.selectDrag || state.anchor) {
      state.shapeDrag = null;
      state.selectDrag = null;
      state.anchor = null;
    }
    syncControls();
    refreshPreview();
    host.requestRender(1);
    return true;
  }

  function selectAllVoxels() {
    const v = volume();
    if (!v) return;
    state.selection = selectionFromRegions([boxRegion(
      [0, 0, 0],
      [v.dimensions[0] - 1, v.dimensions[1] - 1, v.dimensions[2] - 1],
    )]);
    syncControls();
    refreshPreview();
  }

  function fillSelection() {
    if (!state.selection) return;
    const maxCells = 262144;
    const out = [];
    const seen = new Set();
    for (const region of selectionRegions()) {
      let cells;
      if (region.kind === 'cells' && state.fillMode === 'solid') {
        const keys = new Set((region.cells || []).map((cell) => cellKey(asCell(cell))));
        cells = (volume()?.cells || []).filter((cell) => keys.has(cellKey(cell)));
      } else {
        const bounds = regionBounds(region);
        if (!bounds) continue;
        cells = selectionFillCells(bounds.min, bounds.max, {
          mode: state.fillMode,
          walls: state.fillWalls,
          maxCells,
        });
        if (cells === null) {
          host.notify?.('selection is too large to fill');
          return;
        }
      }
      for (const cell of cells) {
        const key = cellKey(asCell(cell));
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(asCell(cell));
      }
      if (out.length > maxCells) {
        host.notify?.('selection is too large to fill');
        return;
      }
    }
    const allowed = restrictCells(out);
    if (!allowed.length) return;
    const result = placeVoxelCells(volume(), allowed, {
      color: blockValue(),
      shape: blockShapeCode(),
      replace: true,
      mask: editMask(),
    });
    if (result.changed) applyResult(result);
  }

  function replaceSelectionColor() {
    if (!state.selection) return;
    const cells = selectedCells();
    if (!cells.length) return;
    const result = replaceVoxelColor(volume(), cells, blockValue(), { mask: editMask() });
    if (result.changed) applyResult(result);
  }

  function deleteSelection() {
    if (!state.selection) return;
    const cells = selectedCells();
    if (!cells.length) return;
    const result = eraseVoxelCells(volume(), cells, { mask: editMask() });
    if (result.changed) applyResult(result);
  }

  function copySelection() {
    const cells = selectedCells();
    if (!cells.length) return;
    const clip = copyVoxelSelection(volume(), cells);
    if (!clip) return;
    state.clipboard = clip;
    const bounds = selectionBounds(cells);
    state.clipboardOrigin = bounds?.min?.slice() || null;
    syncControls();
    updateHud();
  }

  function cutSelection() {
    copySelection();
    deleteSelection();
  }

  function pasteClipboard() {
    if (!state.clipboard) return;
    state.pastePending = true;
    state.tool = 'select';
    state.anchor = null;
    syncControls();
    refreshPreview();
    host.requestRender(1);
  }

  function stackSelection() {
    if (!state.clipboard) return;
    const axis = dom.stackAxis?.value || 'x';
    const count = Math.max(2, Math.min(64, Math.trunc(Number(dom.stackCount?.value) || 2)));
    const offset = state.clipboardOrigin || [0, 0, 0];
    if (state.autoGrow === false) {
      const d = dims();
      const axisIndex = axis === 'x' ? 0 : (axis === 'y' ? 1 : 2);
      const stride = state.clipboard.size[axisIndex];
      let fits = true;
      outer: for (let index = 0; index < count; index++) {
        for (const entry of state.clipboard.cells) {
          const x = Math.trunc(offset[0]) + entry.dx + (axisIndex === 0 ? stride * index : 0);
          const y = Math.trunc(offset[1]) + entry.dy + (axisIndex === 1 ? stride * index : 0);
          const z = Math.trunc(offset[2]) + entry.dz + (axisIndex === 2 ? stride * index : 0);
          if (x < 0 || y < 0 || z < 0 || x >= d[0] || y >= d[1] || z >= d[2]) {
            fits = false;
            break outer;
          }
        }
      }
      if (!fits) {
        host.notify?.('stack would extend outside the fixed bounds');
        return;
      }
    }
    const result = stackVoxelClipboard(volume(), state.clipboard, {
      axis,
      count,
      offset,
      mask: editMask(),
    });
    if (result.changed) applyResult(result);
  }

  function transformSelection({ rotateY = 0, flipX = false, flipZ = false } = {}) {
    const cells = selectedCells();
    if (!cells.length) return;
    const v = volume();
    const clip = copyVoxelSelection(v, cells);
    const bounds = selectionBounds(cells);
    if (!clip || !bounds) return;
    const transformed = transformVoxelClipboard(clip, { rotateY, flipX, flipZ });
    if (state.autoGrow === false) {
      const d = v.dimensions || [1, 1, 1];
      const nextMax = [
        bounds.min[0] + transformed.size[0] - 1,
        bounds.min[1] + transformed.size[1] - 1,
        bounds.min[2] + transformed.size[2] - 1,
      ];
      if (bounds.min.some((value) => value < 0)
        || nextMax.some((value, axis) => value >= d[axis])) {
        host.notify?.('transform would extend outside the fixed bounds');
        return;
      }
    }
    const before = host.captureHistory();
    let working = eraseVoxelCells(v, cells);
    const pasted = pasteVoxelClipboard(working.volume, transformed, bounds.min, { replace: true });
    const localOffset = [0, 1, 2].map((axis) => working.localOffset[axis] + pasted.localOffset[axis]);
    if (!working.changed && !pasted.changed) return;
    const result = { volume: pasted.volume, localOffset, changed: true };
    applyResult(result, { before });
    const growth = pasted.shift || working.shift || [0, 0, 0];
    const newMin = [
      bounds.min[0] + growth[0],
      bounds.min[1] + growth[1],
      bounds.min[2] + growth[2],
    ];
    const newMax = [
      newMin[0] + transformed.size[0] - 1,
      newMin[1] + transformed.size[1] - 1,
      newMin[2] + transformed.size[2] - 1,
    ];
    const d = volume()?.dimensions || [1, 1, 1];
    state.selection = selectionFromRegions([boxRegion(
      [Math.max(0, newMin[0]), Math.max(0, newMin[1]), Math.max(0, newMin[2])],
      [
        Math.min(d[0] - 1, newMax[0]),
        Math.min(d[1] - 1, newMax[1]),
        Math.min(d[2] - 1, newMax[2]),
      ],
    )]);
    afterMutation();
  }

  function trimVolume() {
    if (state.autoGrow === false) {
      host.notify?.('bounds are fixed; resize them in Bounds settings');
      return;
    }
    const result = trimVoxelVolume(volume(), { minDimensions: state.minDimensions });
    if (!result.resized) {
      host.notify?.('No empty border to trim');
      return;
    }
    applyResult(result);
    state.selection = null;
    afterMutation();
  }

  function addColor() {
    const v = volume();
    if (!v) return;
    const added = addVoxelPaletteColor(v, colorHex());
    if (!added.added) {
      syncPaletteSelection();
      renderPalette();
      return;
    }
    applyResult({ volume: added.volume, localOffset: [0, 0, 0], changed: true });
    state.colorHex = colorHex();
    syncPaletteSelection();
    renderPalette();
  }

  function recolorSwatch() {
    const v = volume();
    if (!v) return;
    const selectedIndex = state.selectedSwatch;
    const value = blockValue();
    if (!Number.isInteger(selectedIndex) || selectedIndex < 0 || selectedIndex >= (v.palette || []).length) {
      host.notify?.('Select a block slot to change');
      return;
    }
    const palette = v.palette.slice();
    const same = String(palette[selectedIndex]) === value
      || (value.startsWith('#') && String(palette[selectedIndex]).toLowerCase() === value);
    if (same) return;
    palette[selectedIndex] = value;
    applyResult({ volume: { ...v, palette }, localOffset: [0, 0, 0], changed: true });
    syncPaletteSelection();
    renderPalette();
    refreshLibrary();
  }

  function bindEvents() {
    if (bound) return;
    bound = true;
    dom.done?.addEventListener('click', () => exit());
    for (const button of dom.cameraButtons || []) {
      button.addEventListener('click', () => {
        const mode = button.dataset.voxelCamera === 'flight' ? 'flight' : 'orbit';
        host.setVoxelCameraMode?.(mode);
        state.cameraMode = mode;
        syncControls();
        updateHud();
        host.requestRender(1);
      });
    }
    for (const button of dom.toolButtons) {
      button.addEventListener('click', () => setTool(button.dataset.voxelTool));
    }
    for (const button of dom.mirrorButtons) {
      button.addEventListener('click', () => {
        const axis = button.dataset.voxelMirror;
        state.mirror[axis] = !state.mirror[axis];
        syncControls();
        refreshPreview();
        host.requestRender(1);
      });
    }
    for (const button of dom.boundaryButtons) {
      button.addEventListener('click', () => setBoundaryMode(button.dataset.voxelBoundary));
    }
    dom.boundaryWallsFirst?.addEventListener('click', () => setBoundaryWallsFirst(!state.boundaryWallsFirst));
    dom.infiniteWallsToggle?.addEventListener('click', () => setInfiniteWalls(!state.infiniteWalls));
    dom.outlineMode?.addEventListener('change', () => {
      host.setVoxelOutlineMode?.(dom.outlineMode.value);
    });
    dom.viewSettings?.addEventListener('click', (event) => {
      event.stopPropagation();
      toggleViewPopover();
    });
    dom.viewClose?.addEventListener('click', closeViewPopover);
    dom.outlinesRendered?.addEventListener('change', () => {
      host.setVoxelOutlinesInRendered?.(dom.outlinesRendered.checked);
    });
    dom.rulesSettings?.addEventListener('click', (event) => {
      event.stopPropagation();
      toggleRulesPopover();
    });
    dom.rulesClose?.addEventListener('click', closeRulesPopover);
    for (const key of VOXEL_MINECRAFT_RULE_KEYS) {
      const input = dom.ruleInputs?.[key];
      input?.addEventListener('change', () => {
        const result = host.setVoxelRules?.(state.objectId, { [key]: Boolean(input.checked) });
        if (!result) return;
        afterMutation();
        if (state.rulesOpen) syncRulesPopover();
        syncAnimationControls();
        syncControls();
        host.requestRender(1);
      });
    }
    for (const button of dom.renderButtons || []) {
      button.addEventListener('click', () => {
        const mode = button.dataset.voxelRender === 'rendered' ? 'rendered' : 'editor';
        host.setRenderMode?.(mode);
        syncRenderModeControls();
        if (state.rulesOpen) syncRulesPopover();
        syncAnimationControls();
        host.requestRender(1);
      });
    }
    dom.animPlay?.addEventListener('click', () => {
      host.playVoxelAnimation?.();
      syncAnimationControls();
    });
    dom.animPause?.addEventListener('click', () => {
      host.pauseVoxelAnimation?.();
      syncAnimationControls();
    });
    dom.animStop?.addEventListener('click', () => {
      host.stopVoxelAnimation?.();
      syncAnimationControls();
    });
    dom.boundsSettings?.addEventListener('click', (event) => {
      event.stopPropagation();
      toggleBoundsPopover();
    });
    dom.boundsClose?.addEventListener('click', closeBoundsPopover);
    dom.boundsCancel?.addEventListener('click', closeBoundsPopover);
    dom.boundsApply?.addEventListener('click', applyBoundsPopover);
    dom.boundsAutoGrow?.addEventListener('change', updateBoundsHint);
    dom.boundsInfiniteWalls?.addEventListener('change', updateBoundsHint);
    for (const button of dom.boundsAnchors || []) {
      button.addEventListener('click', () => {
        const axis = button.dataset.boundsAnchorAxis;
        for (const other of dom.boundsAnchors || []) {
          if (other.dataset.boundsAnchorAxis === axis) {
            other.setAttribute('aria-pressed', String(other === button));
          }
        }
        updateBoundsHint();
      });
    }
    document.addEventListener('pointerdown', (event) => {
      if (state.active && state.boundsOpen) {
        if (!dom.boundsPopover?.contains(event.target) && !dom.boundsSettings?.contains(event.target)) {
          closeBoundsPopover();
        }
      }
      if (state.active && state.viewOpen) {
        if (!dom.viewPopover?.contains(event.target) && !dom.viewSettings?.contains(event.target)) {
          closeViewPopover();
        }
      }
      if (state.active && state.rulesOpen) {
        if (!dom.rulesPopover?.contains(event.target) && !dom.rulesSettings?.contains(event.target)) {
          closeRulesPopover();
        }
      }
    }, true);
    dom.undo?.addEventListener('click', () => { host.undo(); refreshFromHistory(); });
    dom.redo?.addEventListener('click', () => { host.redo(); refreshFromHistory(); });
    dom.trim?.addEventListener('click', trimVolume);
    dom.blockKind?.addEventListener('change', () => { state.blockKind = dom.blockKind.value; syncControls(); refreshPreview(); });
    dom.slopeHeight?.addEventListener('change', () => { state.slopeHeight = Math.max(1, Math.min(4, Number(dom.slopeHeight.value) || 2)); syncControls(); refreshPreview(); });
    dom.slopeDir?.addEventListener('change', () => { state.slopeDir = dom.slopeDir.value; refreshPreview(); });
    dom.brushMode?.addEventListener('change', () => { state.brushMode = dom.brushMode.value; syncControls(); refreshPreview(); });
    dom.brushShape?.addEventListener('change', () => { state.brushShape = dom.brushShape.value; syncControls(); refreshPreview(); });
    dom.brushSize?.addEventListener('input', () => {
      state.brushRadius = Math.max(0, Math.min(32, Math.trunc(Number(dom.brushSize.value) || 0)));
      syncControls();
      refreshPreview();
      host.requestRender(1);
    });
    dom.brushSizeInput?.addEventListener('input', () => {
      if (dom.brushSizeInput.value === '') return;
      const value = Number(dom.brushSizeInput.value);
      if (!Number.isFinite(value)) return;
      state.brushRadius = Math.max(0, Math.min(32, Math.trunc(value)));
      if (dom.brushSize) dom.brushSize.value = String(Math.min(16, state.brushRadius));
      refreshPreview();
      updateHud();
      host.requestRender(1);
    });
    dom.brushSizeInput?.addEventListener('change', () => { syncControls(); });
    dom.brushPlacement?.addEventListener('change', () => {
      state.brushPlacement = dom.brushPlacement.value === 'moving'
        ? 'moving'
        : (dom.brushPlacement.value === 'single' ? 'single' : 'auto');
      syncControls();
      refreshPreview();
      host.requestRender(1);
    });
    const applyBrushSpeedInput = (raw) => {
      if (raw === '' || raw == null) return false;
      const value = Number(raw);
      if (!Number.isFinite(value)) return false;
      state.brushSpeed = Math.max(0.1, Math.min(MAX_STROKE_SPEED, Math.round(value * 10) / 10));
      if (dom.brushSpeed) dom.brushSpeed.value = String(Math.max(5, Math.min(200, state.brushSpeed)));
      return true;
    };
    dom.brushSpeed?.addEventListener('input', () => {
      if (applyBrushSpeedInput(dom.brushSpeed.value)) {
        if (dom.brushSpeedInput) dom.brushSpeedInput.value = String(state.brushSpeed);
        updateHud();
        host.requestRender(1);
      }
    });
    dom.brushSpeedInput?.addEventListener('input', () => {
      if (applyBrushSpeedInput(dom.brushSpeedInput.value)) updateHud();
    });
    dom.brushSpeedInput?.addEventListener('change', () => { syncControls(); });
    const applySelfIgnoreInput = (raw) => {
      if (raw === '' || raw == null) return false;
      const value = Number(raw);
      if (!Number.isFinite(value)) return false;
      state.selfIgnoreMs = clampSelfIgnoreMs(value);
      if (dom.selfIgnoreMs) dom.selfIgnoreMs.value = String(Math.min(1000, state.selfIgnoreMs));
      saveSelfIgnoreMs(state.selfIgnoreMs);
      return true;
    };
    dom.selfIgnoreMs?.addEventListener('input', () => {
      if (applySelfIgnoreInput(dom.selfIgnoreMs.value)) {
        if (dom.selfIgnoreMsInput) dom.selfIgnoreMsInput.value = String(state.selfIgnoreMs);
        updateHud();
        host.requestRender(1);
      }
    });
    dom.selfIgnoreMsInput?.addEventListener('input', () => {
      if (applySelfIgnoreInput(dom.selfIgnoreMsInput.value)) updateHud();
    });
    dom.selfIgnoreMsInput?.addEventListener('change', () => { syncControls(); });
    dom.paintSizeInput?.addEventListener('input', () => {
      if (dom.paintSizeInput.value === '') return;
      const value = Number(dom.paintSizeInput.value);
      if (!Number.isFinite(value)) return;
      state.paintRadius = Math.max(0, Math.min(32, Math.trunc(value)));
      if (dom.paintSize) dom.paintSize.value = String(Math.min(16, state.paintRadius));
      refreshPreview();
      updateHud();
      host.requestRender(1);
    });
    dom.paintSizeInput?.addEventListener('change', () => { syncControls(); });
    dom.brushAxis?.addEventListener('change', () => { state.brushAxis = dom.brushAxis.value; refreshPreview(); });
    dom.shapeKind?.addEventListener('change', () => { state.shapeKind = dom.shapeKind.value; state.shapeDrag = null; state.anchor = null; syncControls(); refreshPreview(); });
    dom.shapeOrigin?.addEventListener('change', () => { state.shapeOrigin = dom.shapeOrigin.value === 'center' ? 'center' : 'corner'; refreshPreview(); });
    dom.shapeBoxMode?.addEventListener('change', () => { state.shapeBoxMode = dom.shapeBoxMode.value; refreshPreview(); });
    dom.shapeAxis?.addEventListener('change', () => { state.shapeAxis = dom.shapeAxis.value; refreshPreview(); });
    dom.paintMode?.addEventListener('change', () => { state.paintMode = dom.paintMode.value; syncControls(); refreshPreview(); });
    dom.paintSize?.addEventListener('input', () => { state.paintRadius = Math.max(0, Math.min(32, Math.trunc(Number(dom.paintSize.value) || 0))); syncControls(); refreshPreview(); host.requestRender(1); });
    dom.colorInput?.addEventListener('input', () => {
      state.blockValue = normalizeVoxelHex(dom.colorInput.value);
      state.colorHex = state.blockValue;
      syncPaletteSelection();
      renderPalette();
      syncLibrarySelection();
      refreshPreview();
    });
    dom.colorInput?.addEventListener('change', () => {
      state.blockValue = normalizeVoxelHex(dom.colorInput.value);
      state.colorHex = state.blockValue;
      syncPaletteSelection();
      renderPalette();
      syncLibrarySelection();
    });
    dom.colorAdd?.addEventListener('click', addColor);
    dom.colorRecolor?.addEventListener('click', recolorSwatch);
    dom.maskMode?.addEventListener('change', () => {
      setBlockMask({ ...activeMask(), mode: dom.maskMode.value });
    });
    dom.maskAddActive?.addEventListener('click', () => toggleMaskBlock(blockValue()));
    dom.maskClear?.addEventListener('click', () => {
      setBlockMask({ mode: activeMask().mode, blocks: [] });
    });
    dom.hotbarSave?.addEventListener('click', saveCurrentToHotbar);
    dom.packImport?.addEventListener('click', () => dom.packFile?.click());
    dom.packFile?.addEventListener('change', async () => {
      const file = dom.packFile.files?.[0];
      dom.packFile.value = '';
      if (!file) return;
      try {
        const manifest = await host.importVoxelPack?.(file);
        refreshLibrary();
        if (manifest?.id) {
          state.libraryPack = manifest.id;
          updateLibraryPackFilter(state.libraryEntries);
          renderBlockLibrary({ resetScroll: true });
        }
        const importedCount = manifest?.blockCount ?? manifest?.blocks?.length ?? 0;
        host.notify?.(`Imported ${manifest?.name || file.name} (${importedCount} blocks)`);
      } catch (error) {
        host.notify?.(error?.message || 'texture pack import failed');
      }
    });
    dom.blockSearch?.addEventListener('input', () => {
      state.libraryQuery = dom.blockSearch.value || '';
      renderBlockLibrary({ resetScroll: true });
    });
    dom.blockPackFilter?.addEventListener('change', () => {
      state.libraryPack = dom.blockPackFilter.value || 'all';
      updateLibraryPackFilter(state.libraryEntries);
      renderBlockLibrary({ resetScroll: true });
    });
    const setSelectionMode = (mode) => {
      state.selectionMode = mode;
      state.selectDrag = null;
      state.selectCorner = null;
      state.anchor = null;
      syncControls();
      refreshPreview();
      host.requestRender(1);
    };
    dom.selectBox?.addEventListener('click', () => setSelectionMode('box'));
    dom.selectCorners?.addEventListener('click', () => setSelectionMode('corners'));
    dom.selectWand?.addEventListener('click', () => setSelectionMode('wand'));
    dom.selectAll?.addEventListener('click', selectAllVoxels);
    dom.selectClear?.addEventListener('click', () => {
      state.selection = null;
      state.selectDrag = null;
      state.selectCorner = null;
      state.anchor = null;
      syncControls();
      refreshPreview();
      host.requestRender(1);
    });
    dom.fillMode?.addEventListener('change', () => {
      state.fillMode = dom.fillMode.value;
      syncControls();
      refreshPreview();
    });
    for (const button of dom.fillWallButtons) {
      button.addEventListener('click', () => {
        const wall = button.dataset.voxelWall;
        state.fillWalls[wall] = !state.fillWalls[wall];
        syncControls();
        refreshPreview();
      });
    }
    dom.fill?.addEventListener('click', fillSelection);
    dom.replace?.addEventListener('click', replaceSelectionColor);
    dom.deleteSel?.addEventListener('click', deleteSelection);
    dom.copy?.addEventListener('click', copySelection);
    dom.cut?.addEventListener('click', cutSelection);
    dom.paste?.addEventListener('click', pasteClipboard);
    dom.stack?.addEventListener('click', stackSelection);
    dom.rotate?.addEventListener('click', () => transformSelection({ rotateY: 90 }));
    dom.flipX?.addEventListener('click', () => transformSelection({ flipX: true }));
    dom.flipZ?.addEventListener('click', () => transformSelection({ flipZ: true }));
    dom.terrainPlugin?.addEventListener('change', () => setTerrainPluginId(dom.terrainPlugin.value));
    for (const input of [dom.terrainWidth, dom.terrainHeight, dom.terrainDepth, dom.terrainSeed]) {
      input?.addEventListener('change', () => readTerrainInputs());
    }
    for (const input of [dom.terrainOriginX, dom.terrainOriginY, dom.terrainOriginZ]) {
      input?.addEventListener('change', () => readTerrainOriginInputs());
    }
    dom.terrainPreview?.addEventListener('pointerdown', (event) => { event.stopPropagation(); });
    dom.terrainPreview?.addEventListener('pointerdown', terrainPreviewPointerDown);
    dom.terrainPreview?.addEventListener('pointermove', terrainPreviewPointerMove);
    dom.terrainPreview?.addEventListener('pointerup', terrainPreviewPointerUp);
    dom.terrainPreview?.addEventListener('pointercancel', terrainPreviewPointerUp);
    dom.terrainPreview?.addEventListener('dblclick', terrainPreviewDoubleClick);
    dom.terrainPreview?.addEventListener('wheel', terrainPreviewWheel, { passive: false });
    dom.terrainPreview?.addEventListener('contextmenu', (event) => event.preventDefault());
    dom.terrainZoomIn?.addEventListener('click', () => terrainPreviewSetZoom(state.terrainPreview.zoom * 1.4));
    dom.terrainZoomOut?.addEventListener('click', () => terrainPreviewSetZoom(state.terrainPreview.zoom / 1.4));
    dom.terrainCenter?.addEventListener('click', terrainPreviewCenterOnSelection);
    dom.terrainRandom?.addEventListener('click', randomTerrainSeed);
    dom.terrainUseSize?.addEventListener('click', useCurrentTerrainSize);
    dom.terrainGenerate?.addEventListener('click', () => { generateTerrainFromPanel(); });
    dom.terrainAddPlugin?.addEventListener('click', () => dom.terrainPluginFile?.click());
    dom.terrainPluginFile?.addEventListener('change', () => {
      const files = [...(dom.terrainPluginFile.files || [])];
      dom.terrainPluginFile.value = '';
      if (files.length) importTerrainPluginsFromPanel(files);
    });
  }

  function refreshFromHistory() {
    if (!state.active) return;
    const v = volume();
    if (!v) {
      exit();
      return;
    }
    state.anchor = null;
    state.shapeDrag = null;
    state.selectDrag = null;
    state.lastShapeError = null;
    state.pastePending = false;
    state.stroke = null;
    clampSelectionToVolume();
    const activeValue = blockValue();
    if (!v.palette?.some((entry) => String(entry) === activeValue
      || (activeValue.startsWith('#') && String(entry).toLowerCase() === activeValue))) {
      const first = v.palette?.[0] || '#ffffff';
      state.blockValue = normalizeVoxelPaletteValue(first, '#ffffff');
      if (isVoxelColorValue(state.blockValue)) state.colorHex = normalizeVoxelHex(state.blockValue);
      else {
        const info = host.getVoxelBlockInfo?.(state.blockValue);
        if (info?.color) state.colorHex = normalizeVoxelHex(info.color, state.colorHex);
      }
    }
    state.paletteSignature = (v.palette || []).join('|');
    const currentObject = object();
    if (currentObject) {
      state.boundaryMode = normalizeVoxelBoundaryMode(currentObject.boundaryMode);
      state.boundaryWallsFirst = normalizeVoxelBoundaryWallsFirst(currentObject.boundaryWallsFirst);
      state.autoGrow = normalizeVoxelAutoGrow(currentObject.autoGrow);
      state.minDimensions = normalizeVoxelMinDimensions(currentObject.minDimensions);
      state.boundsAnchors = normalizeVoxelBoundsAnchors(currentObject.boundsAnchors);
      state.infiniteWalls = normalizeVoxelInfiniteWalls(currentObject.infiniteWalls);
    }
    if (state.boundsOpen) syncBoundsPopover();
    else closeBoundsPopover();
    if (state.rulesOpen) syncRulesPopover();
    renderPalette();
    updateStats();
    syncControls();
    syncRenderModeControls();
    syncAnimationControls();
    refreshPreview();
  }

  function enter(objectId) {
    if (!objectId) return false;
    const obj = host.getObject(objectId);
    if (!obj || obj.kind !== 'voxel' || !obj.voxel) return false;
    bindEvents();
    state.active = true;
    state.objectId = objectId;
    state.tool = 'brush';
    state.terrainPlugins = host.getTerrainPlugins?.() || state.terrainPlugins || [];
    state.terrainErrors = host.getTerrainPluginErrors?.() || [];
    state.terrainPlugins = state.terrainPlugins.filter((plugin) => plugin && plugin.id);
    state.terrainSize = Array.isArray(obj.terrain?.dimensions) && obj.terrain.dimensions.length === 3
      ? obj.terrain.dimensions.map((value) => Math.max(1, Math.min(TERRAIN_MAX_DIMENSION, Math.trunc(Number(value)) || 1)))
      : initialTerrainSize(obj.voxel);
    state.terrainSeed = normalizeTerrainSeed(obj.terrain?.seed ?? 1337);
    state.terrainOrigin = normalizeTerrainOrigin(obj.terrain?.origin);
    state.terrainPreview.center = [state.terrainOrigin[0], state.terrainOrigin[2]];
    state.terrainPreview.zoom = 1.15;
    state.terrainPreview.lod = terrainPreviewLodForZoom(state.terrainPreview.zoom);
    state.terrainPreview.signature = '';
    state.terrainPreview.tiles.clear();
    state.terrainPreview.queue.length = 0;
    state.terrainPreview.inFlight.clear();
    state.terrainPreview.fallback = false;
    state.terrainPreview.lastError = '';
    state.terrainPluginId = obj.terrain?.pluginId && state.terrainPlugins.some((plugin) => plugin.id === obj.terrain.pluginId)
      ? obj.terrain.pluginId
      : (state.terrainPlugins.some((plugin) => plugin.id === state.terrainPluginId)
        ? state.terrainPluginId
        : (state.terrainPlugins[0]?.id || ''));
    state.terrainParamValues = {};
    if (obj.terrain?.pluginId && obj.terrain.params) {
      state.terrainParamValues[obj.terrain.pluginId] = { ...obj.terrain.params };
    }
    state.terrainBusy = false;
    state.terrainMessage = '';
    state.terrainLiveBusy = false;
    state.terrainLivePending = false;
    state.terrainLiveMessage = '';
    state.terrainLiveError = '';
    cancelTerrainLiveUpdate();
    state.terrainPreview.hoverHandle = null;
    state.hover = null;
    state.previewCells = [];
    state.previewShape = null;
    state.previewKind = 'place';
    state.anchor = null;
    state.shapeDrag = null;
    state.selectDrag = null;
    state.lastShapeError = null;
    state.selection = null;
    state.clipboard = null;
    state.clipboardOrigin = null;
    state.pastePending = false;
    state.stroke = null;
    state.mirror = { x: false, y: false, z: false };
    state.boundaryMode = normalizeVoxelBoundaryMode(obj.boundaryMode);
    state.boundaryWallsFirst = normalizeVoxelBoundaryWallsFirst(obj.boundaryWallsFirst);
    state.autoGrow = normalizeVoxelAutoGrow(obj.autoGrow);
    state.minDimensions = normalizeVoxelMinDimensions(obj.minDimensions);
    state.boundsAnchors = normalizeVoxelBoundsAnchors(obj.boundsAnchors);
    state.infiniteWalls = normalizeVoxelInfiniteWalls(obj.infiniteWalls);
    state.boundsOpen = false;
    if (dom.boundsPopover) dom.boundsPopover.hidden = true;
    dom.boundsSettings?.setAttribute('aria-expanded', 'false');
    state.rulesOpen = false;
    if (dom.rulesPopover) dom.rulesPopover.hidden = true;
    dom.rulesSettings?.setAttribute('aria-expanded', 'false');
    state.blockKind = 'cube';
    state.slopeHeight = 2;
    state.slopeDir = '+x';
    state.brushMode = 'place';
    state.brushShape = 'cube';
    state.brushRadius = 0;
    state.brushPlacement = 'auto';
    state.brushSpeed = 100;
    state.brushAxis = 'y';
    state.shapeKind = 'box';
    state.shapeOrigin = 'corner';
    state.shapeBoxMode = 'fill';
    state.shapeAxis = 'y';
    state.paintMode = 'paint';
    state.paintRadius = 1;
    state.selectionMode = 'box';
    state.selectCorner = null;
    state.fillMode = 'solid';
    state.fillWalls = { '-x': true, '+x': true, '-y': true, '+y': true, '-z': true, '+z': true };
    state.blockMask = normalizeVoxelBlockMask(null);
    state.maskBlocksSignature = '';
    const firstValue = obj.voxel.palette?.[0] || state.colorHex || '#ffffff';
    state.blockValue = normalizeVoxelPaletteValue(firstValue, '#ffffff');
    if (isVoxelColorValue(state.blockValue)) state.colorHex = normalizeVoxelHex(state.blockValue);
    else {
      const info = host.getVoxelBlockInfo?.(state.blockValue);
      state.colorHex = normalizeVoxelHex(info?.color || '#ffffff');
    }
    state.swatchIndex = 0;
    state.selectedSwatch = 0;
    state.libraryQuery = '';
    state.libraryPack = 'all';
    if (dom.blockSearch) dom.blockSearch.value = '';
    state.cameraMode = host.getVoxelCameraMode?.() === 'flight' ? 'flight' : 'orbit';
    host.onEnter?.(objectId);
    if (dom.root) dom.root.hidden = false;
    state.paletteSignature = (obj.voxel.palette || []).join('|');
    refreshLibrary();
    renderPalette();
    renderHotbar();
    refreshTerrainPanel();
    syncControls();
    updateStats();
    return true;
  }

  function exit() {
    if (!state.active) return false;
    if (statsFrame) {
      cancelAnimationFrame(statsFrame);
      statsFrame = 0;
    }
    cancelTerrainLiveUpdate();
    if (state.tool === 'terrain') host.commitTerrainLivePreview?.();
    if (state.stroke) {
      cancelPendingStrokeMove(state.stroke);
      if (state.stroke.frame) cancelAnimationFrame(state.stroke.frame);
      const stroke = state.stroke;
      state.stroke = null;
      if (stroke.changed) host.pushHistory(stroke.before);
    }
    state.active = false;
    state.objectId = null;
    state.terrainBusy = false;
    state.terrainMessage = '';
    state.terrainLiveBusy = false;
    state.terrainLivePending = false;
    state.terrainLiveMessage = '';
    state.terrainLiveError = '';
    terrainPreviewDeactivate();
    state.hover = null;
    state.previewCells = [];
    state.previewShape = null;
    state.stroke = null;
    state.shapeDrag = null;
    state.selectDrag = null;
    state.anchor = null;
    closeBoundsPopover();
    closeRulesPopover();
    if (dom.root) dom.root.hidden = true;
    host.onExit?.();
    return true;
  }

  function hotkeyDigit(event) {
    const match = /^(?:Digit|Numpad)([1-9])$/.exec(String(event.code || ''));
    if (match) return Number(match[1]);
    return /^[1-9]$/.test(String(event.key || '')) ? Number(event.key) : 0;
  }

  function setBrushMode(mode) {
    if (!BRUSH_MODE_ORDER.includes(mode)) return false;
    state.brushMode = mode;
    syncControls();
    refreshPreview();
    host.requestRender(1);
    return true;
  }

  function cycleBrushMode(delta = 1) {
    const index = Math.max(0, BRUSH_MODE_ORDER.indexOf(state.brushMode));
    const next = (index + (delta < 0 ? -1 : 1) + BRUSH_MODE_ORDER.length) % BRUSH_MODE_ORDER.length;
    return setBrushMode(BRUSH_MODE_ORDER[next]);
  }

  function handleKeyDown(event) {
    if (!state.active) return false;
    const target = event.target;
    const mod = event.ctrlKey || event.metaKey;
    // Undo/redo stay live after adjusting a select or slider in the panel.
    if (mod && event.key.toLowerCase() === 'z') {
      event.preventDefault();
      if (event.shiftKey) host.redo(); else host.undo();
      refreshFromHistory();
      return true;
    }
    if (mod && event.key.toLowerCase() === 'y') {
      event.preventDefault();
      host.redo();
      refreshFromHistory();
      return true;
    }
    if (event.key === 'Escape' && state.viewOpen) {
      event.preventDefault();
      closeViewPopover();
      return true;
    }
    if (event.key === 'Escape' && state.boundsOpen) {
      event.preventDefault();
      closeBoundsPopover();
      return true;
    }
    if (event.key === 'Escape' && state.rulesOpen) {
      event.preventDefault();
      closeRulesPopover();
      return true;
    }
    if (target && (target.tagName === 'INPUT' || target.tagName === 'SELECT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) {
      if (event.key === 'Escape') target.blur();
      return false;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      if (state.stroke) cancelStroke();
      else if (state.shapeDrag || state.selectDrag || state.selectCorner) {
        state.shapeDrag = null;
        state.selectDrag = null;
        state.selectCorner = null;
        state.anchor = null;
      } else if (state.pastePending) state.pastePending = false;
      else if (state.anchor) state.anchor = null;
      else { exit(); return true; }
      syncControls();
      refreshPreview();
      host.requestRender(1);
      return true;
    }
    if (event.key === 'Delete' || event.key === 'Backspace') {
      if (state.selection) {
        event.preventDefault();
        deleteSelection();
        return true;
      }
      return false;
    }
    if (!mod && event.altKey) {
      const digit = hotkeyDigit(event);
      const preset = digit ? state.hotbar[digit - 1] : null;
      if (preset) {
        event.preventDefault();
        applyHotbarPreset(preset);
        return true;
      }
      return false;
    }
    if (!mod && !event.altKey) {
      const digit = hotkeyDigit(event);
      if (digit && state.tool === 'brush' && digit <= BRUSH_MODE_ORDER.length) {
        event.preventDefault();
        setBrushMode(BRUSH_MODE_ORDER[digit - 1]);
        return true;
      }
      if (String(event.code || '').toLowerCase() === 'keyb'
        || String(event.key || '').toLowerCase() === 'b') {
        event.preventDefault();
        if (state.tool !== 'brush') setTool('brush');
        else cycleBrushMode(event.shiftKey ? -1 : 1);
        return true;
      }
    }
    if (event.key === '[' || event.key === ']') {
      if (state.tool === 'shape' || state.tool === 'terrain') return false;
      event.preventDefault();
      const delta = event.key === ']' ? 1 : -1;
      if (state.tool === 'paint') state.paintRadius = Math.max(0, Math.min(32, state.paintRadius + delta));
      else state.brushRadius = Math.max(0, Math.min(32, state.brushRadius + delta));
      syncControls();
      refreshPreview();
      host.requestRender(1);
      return true;
    }
    if (event.key.toLowerCase() === 'x' || event.key.toLowerCase() === 'y' || event.key.toLowerCase() === 'z') {
      if (mod) return false;
      const axis = event.key.toLowerCase();
      state.mirror[axis] = !state.mirror[axis];
      syncControls();
      refreshPreview();
      host.requestRender(1);
      return true;
    }
    return false;
  }

  // --- Overlay drawing -----------------------------------------------------

  function projectBox(ctx, camera, points, style) {
    if (!points || points.some((point) => !point)) return;
    const [a, b, c, d, e, f, g, h] = points;
    const edges = [
      [a, b], [b, c], [c, d], [d, a],
      [e, f], [f, g], [g, h], [h, e],
      [a, e], [b, f], [c, g], [d, h],
    ];
    ctx.beginPath();
    for (const [p, q] of edges) {
      ctx.moveTo(p[0], p[1]);
      ctx.lineTo(q[0], q[1]);
    }
    ctx.strokeStyle = style.stroke;
    ctx.lineWidth = style.lineWidth || 1;
    ctx.globalAlpha = style.alpha ?? 1;
    if (style.dash) ctx.setLineDash(style.dash);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.globalAlpha = 1;
  }

  function localCellPoints(object, cell) {
    const v = object.voxel;
    const d = v.dimensions || [0, 0, 0];
    const cs = Math.max(1e-6, Number(v.cellSize) || 1);
    const x0 = (cell.x - d[0] / 2) * cs;
    const y0 = (cell.y - d[1] / 2) * cs;
    const z0 = (cell.z - d[2] / 2) * cs;
    const x1 = x0 + cs;
    const y1 = y0 + cs;
    const z1 = z0 + cs;
    return [
      [x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0],
      [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1],
    ];
  }

  const GHOST_FACE_SPECS = [
    { offset: [0, 0, -1], corners: [0, 1, 2, 3] },
    { offset: [0, 0, 1], corners: [4, 5, 6, 7] },
    { offset: [0, -1, 0], corners: [0, 1, 5, 4] },
    { offset: [0, 1, 0], corners: [3, 2, 6, 7] },
    { offset: [-1, 0, 0], corners: [0, 3, 7, 4] },
    { offset: [1, 0, 0], corners: [1, 2, 6, 5] },
  ];

  function localBoxPoints(object, min, max) {
    const v = object.voxel;
    const d = v.dimensions || [0, 0, 0];
    const cs = Math.max(1e-6, Number(v.cellSize) || 1);
    const x0 = (min[0] - d[0] / 2) * cs;
    const y0 = (min[1] - d[1] / 2) * cs;
    const z0 = (min[2] - d[2] / 2) * cs;
    const x1 = (max[0] + 1 - d[0] / 2) * cs;
    const y1 = (max[1] + 1 - d[1] / 2) * cs;
    const z1 = (max[2] + 1 - d[2] / 2) * cs;
    return [
      [x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0],
      [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1],
    ];
  }

  function buildUnitSphereFaces(lonSegments = 12, latSegments = 8) {
    const faces = [];
    const point = (lat, lon) => {
      const cp = Math.cos(lat);
      return [cp * Math.cos(lon), Math.sin(lat), cp * Math.sin(lon)];
    };
    for (let iy = 0; iy < latSegments; iy++) {
      const lat0 = -Math.PI / 2 + (Math.PI * iy) / latSegments;
      const lat1 = -Math.PI / 2 + (Math.PI * (iy + 1)) / latSegments;
      for (let ix = 0; ix < lonSegments; ix++) {
        const lon0 = (Math.PI * 2 * ix) / lonSegments;
        const lon1 = (Math.PI * 2 * (ix + 1)) / lonSegments;
        if (iy === 0) {
          faces.push([point(lat0, (lon0 + lon1) / 2), point(lat1, lon1), point(lat1, lon0)]);
        } else if (iy === latSegments - 1) {
          faces.push([point(lat0, lon0), point(lat0, lon1), point(lat1, (lon0 + lon1) / 2)]);
        } else {
          faces.push([point(lat0, lon0), point(lat0, lon1), point(lat1, lon1), point(lat1, lon0)]);
        }
      }
    }
    return faces;
  }

  function buildUnitCylinderFaces(segments = 16) {
    const faces = [];
    const ring = [];
    for (let i = 0; i < segments; i++) {
      const angle = (Math.PI * 2 * i) / segments;
      ring.push([Math.cos(angle), Math.sin(angle)]);
    }
    for (let i = 0; i < segments; i++) {
      const [c0, s0] = ring[i];
      const [c1, s1] = ring[(i + 1) % segments];
      faces.push([[c0, -1, s0], [c1, -1, s1], [c1, 1, s1], [c0, 1, s0]]);
    }
    faces.push(ring.map(([c, s]) => [c, 1, s]));
    faces.push(ring.map(([c, s]) => [c, -1, s]).reverse());
    return faces;
  }

  function buildUnitDiamondFaces() {
    const faces = [];
    const top = [0, 1, 0];
    const bottom = [0, -1, 0];
    const ring = [[1, 0, 0], [0, 0, 1], [-1, 0, 0], [0, 0, -1]];
    for (let i = 0; i < 4; i++) {
      const a = ring[i];
      const b = ring[(i + 1) % 4];
      faces.push([top, a, b]);
      faces.push([bottom, b, a]);
    }
    return faces;
  }

  const LARGE_GHOST_FACES = {
    sphere: buildUnitSphereFaces(),
    cylinder: buildUnitCylinderFaces(),
    diamond: buildUnitDiamondFaces(),
  };

  function brushGhostFaces(object, descriptor) {
    const v = object.voxel;
    const d = v.dimensions || [0, 0, 0];
    const cs = Math.max(1e-6, Number(v.cellSize) || 1);
    const [cx, cy, cz] = descriptor.center;
    const center = [
      (cx + 0.5 - d[0] / 2) * cs,
      (cy + 0.5 - d[1] / 2) * cs,
      (cz + 0.5 - d[2] / 2) * cs,
    ];
    const radius = (descriptor.radius + 0.5) * cs;
    const place = (point) => {
      let x = point[0];
      let y = point[1];
      let z = point[2];
      if (descriptor.shape === 'cylinder' && descriptor.axis === 'x') [x, y, z] = [y, x, z];
      else if (descriptor.shape === 'cylinder' && descriptor.axis === 'z') [y, z] = [z, y];
      return [center[0] + x * radius, center[1] + y * radius, center[2] + z * radius];
    };
    if (descriptor.shape === 'cube') {
      const min = [cx - descriptor.radius, cy - descriptor.radius, cz - descriptor.radius];
      const max = [cx + descriptor.radius, cy + descriptor.radius, cz + descriptor.radius];
      const corners = localBoxPoints(object, min, max);
      return GHOST_FACE_SPECS.map((spec) => spec.corners.map((index) => corners[index]));
    }
    const unit = LARGE_GHOST_FACES[descriptor.shape] || LARGE_GHOST_FACES.sphere;
    return unit.map((face) => face.map(place));
  }

  function drawPreviewFaces(ctx, project, projectDepth, facePoints, color) {
    if (!facePoints.length) return;
    const flat = [];
    for (const face of facePoints) for (const point of face) flat.push(point);
    const projected = project(flat);
    const depths = typeof projectDepth === 'function' ? projectDepth(flat) : null;
    const items = [];
    let cursor = 0;
    for (let f = 0; f < facePoints.length; f++) {
      const face = facePoints[f];
      const screen = projected.slice(cursor, cursor + face.length);
      const depthStart = cursor;
      cursor += face.length;
      if (screen.length < 3 || screen.some((point) => !point)) continue;
      let depth = 0;
      if (depths) {
        for (let i = depthStart; i < depthStart + face.length; i++) depth += Number(depths[i]) || 0;
        depth /= face.length;
      } else {
        depth = -screen.reduce((sum, point) => sum + point[1], 0) / screen.length;
      }
      items.push({ screen, depth });
    }
    items.sort((a, b) => b.depth - a.depth);
    ctx.save();
    ctx.lineJoin = 'round';
    for (const item of items) {
      const screen = item.screen;
      ctx.beginPath();
      ctx.moveTo(screen[0][0], screen[0][1]);
      for (let i = 1; i < screen.length; i++) ctx.lineTo(screen[i][0], screen[i][1]);
      ctx.closePath();
      ctx.globalAlpha = 0.16;
      ctx.fillStyle = color;
      ctx.fill();
      ctx.globalAlpha = 0.68;
      ctx.strokeStyle = color;
      ctx.lineWidth = 1;
      ctx.stroke();
    }
    ctx.restore();
  }

  function drawPreviewGhost(ctx, project, projectDepth, object, cells, color) {
    const unique = uniqueCells(cells);
    if (!unique.length) return;
    let facePoints = [];
    if (unique.length <= 1024) {
      const occupied = new Set(unique.map(cellKey));
      for (const cell of unique) {
        const corners = localCellPoints(object, cell);
        for (const spec of GHOST_FACE_SPECS) {
          const neighborKey = cellKey({
            x: cell.x + spec.offset[0],
            y: cell.y + spec.offset[1],
            z: cell.z + spec.offset[2],
          });
          if (occupied.has(neighborKey)) continue;
          facePoints.push(spec.corners.map((index) => corners[index]));
        }
      }
    }
    if (!facePoints.length || facePoints.length > 2400 || unique.length > 1024) {
      const bounds = selectionBounds(unique);
      if (!bounds) return;
      const corners = localBoxPoints(object, bounds.min, bounds.max);
      facePoints = GHOST_FACE_SPECS.map((spec) => spec.corners.map((index) => corners[index]));
    }
    drawPreviewFaces(ctx, project, projectDepth, facePoints, color);
  }

  function drawOverlay(ctx, camera, region) {
    if (!state.active) return;
    syncAnimationControls();
    syncRenderModeControls();
    // Rendered mode is a clean preview matching the scene editor's Rendered
    // output: no volume bounds, hover boxes, mirror planes or ghost previews.
    if (host.getRenderMode?.() === 'rendered') return;
    const obj = object();
    const v = volume();
    if (!obj || !v) return;
    const project = (points) => host.projectLocalBatch(obj, points);
    const d = v.dimensions || [0, 0, 0];
    const cs = Math.max(1e-6, Number(v.cellSize) || 1);
    // Volume bounds.
    const boundsPoints = [
      [-d[0] / 2 * cs, -d[1] / 2 * cs, -d[2] / 2 * cs],
      [d[0] / 2 * cs, -d[1] / 2 * cs, -d[2] / 2 * cs],
      [d[0] / 2 * cs, d[1] / 2 * cs, -d[2] / 2 * cs],
      [-d[0] / 2 * cs, d[1] / 2 * cs, -d[2] / 2 * cs],
      [-d[0] / 2 * cs, -d[1] / 2 * cs, d[2] / 2 * cs],
      [d[0] / 2 * cs, -d[1] / 2 * cs, d[2] / 2 * cs],
      [d[0] / 2 * cs, d[1] / 2 * cs, d[2] / 2 * cs],
      [-d[0] / 2 * cs, d[1] / 2 * cs, d[2] / 2 * cs],
    ];
    projectBox(ctx, camera, project(boundsPoints), { stroke: 'rgba(140,156,188,0.45)', lineWidth: 1, alpha: 0.85 });
    // Empty volumes show their bottom grid so the blank build area reads as a
    // canvas rather than an invisible box. Coarse cell counts keep this cheap.
    if (!(v.cells?.length) && d[0] * d[2] <= 1024) {
      const y = -d[1] / 2 * cs;
      const hx = d[0] / 2 * cs;
      const hz = d[2] / 2 * cs;
      const segments = [];
      for (let ix = 0; ix <= d[0]; ix++) {
        const x = -hx + ix * cs;
        segments.push([[x, y, -hz], [x, y, hz]]);
      }
      for (let iz = 0; iz <= d[2]; iz++) {
        const z = -hz + iz * cs;
        segments.push([[-hx, y, z], [hx, y, z]]);
      }
      const flat = project(segments.flatMap(([a, b]) => [a, b]));
      ctx.save();
      ctx.strokeStyle = 'rgba(120,145,190,0.24)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let i = 0; i + 1 < flat.length; i += 2) {
        const a = flat[i];
        const b = flat[i + 1];
        if (!a || !b) continue;
        ctx.moveTo(a[0], a[1]);
        ctx.lineTo(b[0], b[1]);
      }
      ctx.stroke();
      ctx.restore();
    }
    // Mirror planes.
    for (const axis of ['x', 'y', 'z']) {
      if (!state.mirror[axis]) continue;
      const half = [d[0] / 2 * cs, d[1] / 2 * cs, d[2] / 2 * cs];
      const e = 0.004;
      let corners;
      if (axis === 'x') corners = [[0, -half[1], -half[2]], [0, half[1], -half[2]], [0, half[1], half[2]], [0, -half[1], half[2]]];
      else if (axis === 'y') corners = [[-half[0], 0, -half[2]], [half[0], 0, -half[2]], [half[0], 0, half[2]], [-half[0], 0, half[2]]];
      else corners = [[-half[0], -half[1], 0], [half[0], -half[1], 0], [half[0], half[1], 0], [-half[0], half[1], 0]];
      const projected = project(corners);
      if (projected.every(Boolean)) {
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(projected[0][0], projected[0][1]);
        for (let i = 1; i < projected.length; i++) ctx.lineTo(projected[i][0], projected[i][1]);
        ctx.closePath();
        ctx.fillStyle = axis === 'x' ? 'rgba(255,100,100,0.07)' : axis === 'y' ? 'rgba(110,226,122,0.07)' : 'rgba(106,168,255,0.07)';
        ctx.fill();
        ctx.strokeStyle = axis === 'x' ? 'rgba(255,100,100,0.45)' : axis === 'y' ? 'rgba(110,226,122,0.45)' : 'rgba(106,168,255,0.45)';
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.restore();
      }
    }
    // Selection regions (single box, wand or multi-region).
    if (state.selection) {
      for (const region of selectionRegions()) {
        const bounds = regionBounds(region);
        if (!bounds) continue;
        projectBox(ctx, camera, project(localBoxPoints(obj, bounds.min, bounds.max)), {
          stroke: '#ffb347',
          lineWidth: 1.4,
          alpha: 0.95,
        });
      }
    }
    // Active selection drag / two-corner box preview.
    if (state.tool === 'select' && (state.selectDrag || state.selectCorner) && state.anchor && state.hover?.cell) {
      const min = [0, 1, 2].map((axis) => Math.min(state.anchor[axis], state.hover.cell[axis]));
      const max = [0, 1, 2].map((axis) => Math.max(state.anchor[axis], state.hover.cell[axis]));
      projectBox(ctx, camera, project(localBoxPoints(obj, min, max)), {
        stroke: '#ffb347',
        lineWidth: 1.4,
        alpha: 0.95,
        dash: [5, 4],
      });
    }
    // Hovered cell.
    if (state.hover?.cell) {
      projectBox(ctx, camera, project(localCellPoints(obj, {
        x: state.hover.cell[0], y: state.hover.cell[1], z: state.hover.cell[2],
      })), { stroke: 'rgba(255,255,255,0.88)', lineWidth: 1.3, alpha: 0.95 });
    }
    // Live preview cells. Shape and brush previews draw a sorted translucent
    // ghost solid from exposed faces; selection previews keep their own box.
    if (state.previewShape || state.previewCells?.length) {
      const colors = {
        erase: '#ff6464',
        paint: '#6ee27a',
        selection: '#ffb347',
        paste: '#c084fc',
        face: '#c084fc',
        sample: '#ffffff',
        smooth: '#38bdf8',
        place: '#5b8cff',
      };
      const color = colors[state.previewKind] || '#5b8cff';
      const projectDepth = (points) => host.projectLocalBatchDepth?.(obj, points) || null;
      if (state.previewShape) {
        drawPreviewFaces(ctx, project, projectDepth, brushGhostFaces(obj, state.previewShape), color);
      } else if (state.previewKind === 'selection') {
        if (!state.selectDrag) {
          projectBox(ctx, camera, project(localCellPoints(obj, state.previewCells[0])), {
            stroke: color,
            lineWidth: 1.5,
            alpha: 0.95,
            dash: [4, 3],
          });
        }
      } else {
        drawPreviewGhost(ctx, project, projectDepth, obj, state.previewCells, color);
      }
    }
    // Drag start marker.
    if (state.anchor) {
      const point = [(state.anchor[0] + 0.5 - d[0] / 2) * cs, (state.anchor[1] + 0.5 - d[1] / 2) * cs, (state.anchor[2] + 0.5 - d[2] / 2) * cs];
      const [projected] = project([point]);
      if (projected) {
        ctx.save();
        ctx.strokeStyle = '#ffb347';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.arc(projected[0], projected[1], 5, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }
    }
  }

  return {
    active: () => state.active,
    objectId: () => state.objectId,
    enter,
    exit,
    handlePointerDown,
    handlePointerMove,
    handlePointerUp,
    handleContextMenu,
    handleKeyDown,
    drawOverlay,
    refreshFromHistory,
    refresh: refreshFromHistory,
    refreshRules,
    refreshTerrainPanel,
    generateTerrain: generateTerrainFromPanel,
    importTerrainPlugins: importTerrainPluginsFromPanel,
    setTerrainPlugin: setTerrainPluginId,
    setTerrainOrigin,
    refreshTerrainPreview() {
      terrainPreviewResizeCanvas();
      terrainPreviewScheduleDraw();
    },
    setTerrainPreviewView(centerX, centerZ, zoom = null) {
      const p = state.terrainPreview;
      if (Number.isFinite(Number(centerX))) p.center[0] = Math.max(-TERRAIN_MAX_ORIGIN, Math.min(TERRAIN_MAX_ORIGIN, Number(centerX)));
      if (Number.isFinite(Number(centerZ))) p.center[1] = Math.max(-TERRAIN_MAX_ORIGIN, Math.min(TERRAIN_MAX_ORIGIN, Number(centerZ)));
      if (zoom != null && Number.isFinite(Number(zoom)) && Number(zoom) > 0) terrainPreviewSetZoom(Number(zoom));
      else terrainPreviewScheduleDraw();
      return { center: p.center.slice(), zoom: p.zoom, lod: p.lod };
    },
    refreshCameraMode() {
      state.cameraMode = host.getVoxelCameraMode?.() === 'flight' ? 'flight' : 'orbit';
      syncControls();
      updateHud();
    },
    refreshAnimationControls: syncAnimationControls,
    refreshRenderModeControls: syncRenderModeControls,
    api() {
      return {
        active: state.active,
        objectId: state.objectId,
        tool: state.tool,
        blockShape: blockShapeCode(),
        outlineMode: host.getVoxelOutlineMode?.() || 'edges',
        outlinesInRendered: false,
        renderMode: host.getRenderMode?.() === 'rendered' ? 'rendered' : 'editor',
        cameraMode: host.getVoxelCameraMode?.() || state.cameraMode,
        rules: currentVoxelRules(),
        rulesOpen: state.rulesOpen === true,
        animation: host.getVoxelAnimationState?.() || null,
        viewOpen: state.viewOpen === true,
        brush: {
          shape: state.brushShape,
          mode: state.brushMode,
          radius: state.brushRadius,
          placement: state.brushPlacement,
          speed: state.brushSpeed,
          selfIgnoreMs: state.selfIgnoreMs,
          axis: state.brushAxis,
        },
        shape: {
          kind: state.shapeKind,
          origin: state.shapeOrigin,
          boxMode: state.shapeBoxMode,
          axis: state.shapeAxis,
          dragging: Boolean(state.shapeDrag),
        },
        paint: { mode: state.paintMode, radius: state.paintRadius },
        mirror: { ...state.mirror },
        boundaryMode: state.boundaryMode,
        boundaryWallsFirst: state.boundaryWallsFirst === true,
        bounds: {
          autoGrow: state.autoGrow !== false,
          minDimensions: normalizeVoxelMinDimensions(state.minDimensions),
          anchors: normalizeVoxelBoundsAnchors(state.boundsAnchors),
          infiniteWalls: state.infiniteWalls !== false,
          dimensions: dims().slice(),
          open: state.boundsOpen === true,
        },
        color: colorHex(),
        block: blockValue(),
        palette: (volume()?.palette || []).slice(),
        mask: (() => {
          const mask = activeMask();
          return { ...mask, blocks: mask.blocks.slice(), active: voxelMaskIsActive(mask) };
        })(),
        hotbar: state.hotbar.map((preset) => ({
          id: preset.id,
          tool: preset.tool,
          title: describeHotbarPreset(preset),
          mask: { ...preset.mask, blocks: preset.mask.blocks.slice() },
        })),
        library: {
          count: state.libraryEntries.length,
          pack: state.libraryPack,
          query: state.libraryQuery,
        },
        selection: state.selection
          ? (() => {
            const bounds = selectionBoundsFor(state.selection);
            const regions = selectionRegions();
            return {
              kind: state.selection.kind,
              min: bounds?.min?.slice() || null,
              max: bounds?.max?.slice() || null,
              cells: selectedCells().length,
              regions: regions.length,
              boxes: regions.filter((region) => region.kind === 'box').length,
            };
          })()
          : null,
        fill: { mode: state.fillMode, walls: { ...state.fillWalls } },
        clipboard: state.clipboard ? { size: state.clipboard.size.slice(), cells: state.clipboard.cells.length } : null,
        pastePending: state.pastePending,
        selectionMode: state.selectionMode,
        selectDragging: Boolean(state.selectDrag),
        selectCorner: state.selectCorner
          ? { start: state.selectCorner.start.slice(), mode: state.selectCorner.mode }
          : null,
        hover: state.hover ? { cell: state.hover.cell.slice(), normal: state.hover.normal.slice(), shape: state.hover.shape, empty: Boolean(state.hover.empty), boundaryMode: state.hover.boundaryMode || null, boundaryFace: state.hover.boundaryFace ? { ...state.hover.boundaryFace } : null } : null,
        previewCells: state.previewCells.length,
        previewShape: state.previewShape
          ? {
            shape: state.previewShape.shape,
            radius: state.previewShape.radius,
            center: state.previewShape.center.slice(),
            axis: state.previewShape.axis,
          }
          : null,
        previewKind: state.previewKind,
        terrain: {
          pluginId: terrainPlugin()?.id || '',
          pluginName: terrainPlugin()?.name || '',
          seed: state.terrainSeed,
          origin: state.terrainOrigin.slice(),
          dimensions: state.terrainSize.slice(),
          params: terrainPlugin() ? { ...terrainParamStore(terrainPlugin()) } : {},
          plugins: state.terrainPlugins.map((plugin) => ({
            id: plugin.id,
            name: plugin.name,
            builtin: plugin.builtin === true,
            path: plugin.path || '',
            hasPreview: plugin.hasPreview === true || typeof plugin.preview === 'function',
          })),
          errors: state.terrainErrors.map((entry) => ({ ...entry })),
          busy: state.terrainBusy === true,
          message: state.terrainMessage,
          liveBusy: state.terrainLiveBusy === true,
          livePending: state.terrainLivePending === true,
          liveMessage: state.terrainLiveMessage,
          liveError: state.terrainLiveError,
          live: host.getTerrainLivePreview?.() || null,
          last: host.getTerrainLastGeneration?.() || null,
          preview: {
            active: state.active && state.tool === 'terrain',
            ready: state.terrainPreview.ready === true,
            busy: state.terrainPreview.busy === true,
            hoverHandle: state.terrainPreview.hoverHandle || null,
            center: state.terrainPreview.center.slice(),
            zoom: state.terrainPreview.zoom,
            lod: state.terrainPreview.lod,
            tiles: state.terrainPreview.tiles.size,
            queued: state.terrainPreview.queue.length,
            inFlight: state.terrainPreview.inFlight.size,
            missing: state.terrainPreview.missing,
            visible: state.terrainPreview.visible,
            fallback: state.terrainPreview.fallback === true,
            lastError: state.terrainPreview.lastError,
            lastDrawMs: state.terrainPreview.lastDrawMs,
            lastTileMs: state.terrainPreview.lastTileMs,
            width: state.terrainPreview.cssWidth,
            height: state.terrainPreview.cssHeight,
            signature: state.terrainPreview.signature,
            selection: terrainSelectionWorldRect(),
          },
        },
      };
    },
    setTool,
    setBoundaryMode,
    setBoundaryWallsFirst,
    setBounds: applyBoundsSettings,
    setInfiniteWalls,
    setBlockMask(mask) {
      return setBlockMask(mask);
    },
    blockMask() {
      const mask = activeMask();
      return { ...mask, blocks: mask.blocks.slice(), active: voxelMaskIsActive(mask) };
    },
    hotbar() {
      return state.hotbar.map((preset) => ({
        ...preset,
        mask: { ...preset.mask, blocks: preset.mask.blocks.slice() },
      }));
    },
    saveHotbarSetup() {
      const preset = saveCurrentToHotbar();
      return preset
        ? { ...preset, mask: { ...preset.mask, blocks: preset.mask.blocks.slice() } }
        : null;
    },
    applyHotbarSlot(indexOrId) {
      const preset = typeof indexOrId === 'number'
        ? state.hotbar[indexOrId]
        : state.hotbar.find((entry) => entry.id === indexOrId);
      return preset ? applyHotbarPreset(preset) : false;
    },
    removeHotbarSlot(indexOrId) {
      const preset = typeof indexOrId === 'number'
        ? state.hotbar[indexOrId]
        : state.hotbar.find((entry) => entry.id === indexOrId);
      return preset ? removeHotbarPreset(preset.id) : false;
    },
    setBlockShape(shape) {
      const code = normalizeVoxelShape(shape);
      if (code === 'cube') state.blockKind = 'cube';
      else if (code === 'slab') state.blockKind = 'slab';
      else if (code === 'slab_top') state.blockKind = 'slab_top';
      else {
        state.blockKind = 'slope';
        const match = /^slope:(\+x|-x|\+z|-z):([1-4])$/.exec(code);
        if (match) { state.slopeDir = match[1]; state.slopeHeight = Number(match[2]); }
      }
      syncControls();
      refreshPreview();
      host.requestRender(1);
    },
    setColor(hex) {
      setActiveBlock(normalizeVoxelHex(hex));
      host.requestRender(1);
    },
    setBlock(value) {
      setActiveBlock(value);
      host.requestRender(1);
    },
    refreshLibrary,
    setToolOption(patch = {}) {
      if (patch.tool) {
        setTool(patch.tool);
      }
      if (patch.brushMode) {
        state.brushMode = ['place', 'erase', 'paint', 'reshape', 'smooth'].includes(patch.brushMode)
          ? patch.brushMode
          : 'place';
      }
      if (patch.brushShape) state.brushShape = patch.brushShape;
      if (patch.brushRadius != null) state.brushRadius = Math.max(0, Math.min(32, Math.trunc(patch.brushRadius)));
      if (patch.brushPlacement) {
        state.brushPlacement = patch.brushPlacement === 'moving'
          ? 'moving'
          : (patch.brushPlacement === 'single' ? 'single' : 'auto');
      }
      if (patch.brushSpeed != null) {
        if (typeof patch.brushSpeed === 'string') {
          state.brushPlacement = patch.brushSpeed === 'moving'
            ? 'moving'
            : (patch.brushSpeed === 'single' ? 'single' : 'auto');
        } else {
          const speed = Number(patch.brushSpeed);
          if (Number.isFinite(speed)) state.brushSpeed = Math.max(0.1, Math.min(MAX_STROKE_SPEED, Math.round(speed * 10) / 10));
        }
      }
      if (patch.selfIgnoreMs != null) {
        state.selfIgnoreMs = clampSelfIgnoreMs(patch.selfIgnoreMs);
        saveSelfIgnoreMs(state.selfIgnoreMs);
      }
      if (patch.brushAxis) state.brushAxis = patch.brushAxis;
      if (patch.paintMode) state.paintMode = patch.paintMode;
      if (patch.paintRadius != null) state.paintRadius = Math.max(0, Math.min(32, Math.trunc(patch.paintRadius)));
      if (patch.fillMode) state.fillMode = ['solid', 'walls', 'custom'].includes(patch.fillMode) ? patch.fillMode : 'solid';
      if (patch.fillWalls && typeof patch.fillWalls === 'object') {
        for (const wall of ['-x', '+x', '-y', '+y', '-z', '+z']) {
          if (wall in patch.fillWalls) state.fillWalls[wall] = Boolean(patch.fillWalls[wall]);
        }
      }
      if (patch.shapeKind) { state.shapeKind = patch.shapeKind; state.shapeDrag = null; state.anchor = null; }
      if (patch.shapeOrigin) { state.shapeOrigin = patch.shapeOrigin === 'center' ? 'center' : 'corner'; state.shapeDrag = null; state.anchor = null; }
      if (patch.shapeBoxMode) state.shapeBoxMode = patch.shapeBoxMode;
      if (patch.shapeAxis) state.shapeAxis = patch.shapeAxis;
      if (patch.mirror) {
        for (const axis of ['x', 'y', 'z']) if (patch.mirror[axis] != null) state.mirror[axis] = Boolean(patch.mirror[axis]);
      }
      syncControls();
      refreshPreview();
      host.requestRender(1);
    },
    setSelection(mode) {
      state.selectionMode = mode === 'wand' ? 'wand' : (mode === 'corners' ? 'corners' : 'box');
      state.selectDrag = null;
      state.selectCorner = null;
      state.anchor = null;
      syncControls();
      refreshPreview();
      host.requestRender(1);
    },
    actions: {
      selectAll: selectAllVoxels,
      clearSelection() { state.selection = null; state.selectDrag = null; state.anchor = null; syncControls(); refreshPreview(); host.requestRender(1); },
      fill: fillSelection,
      replace: replaceSelectionColor,
      deleteSelection,
      copy: copySelection,
      cut: cutSelection,
      paste: pasteClipboard,
      stack: stackSelection,
      rotate: () => transformSelection({ rotateY: 90 }),
      flipX: () => transformSelection({ flipX: true }),
      flipZ: () => transformSelection({ flipZ: true }),
      trim: trimVolume,
      setBoundaryMode,
      setBoundaryWallsFirst,
      setBounds: applyBoundsSettings,
      openBounds: openBoundsPopover,
      closeBounds: closeBoundsPopover,
      addColor,
      recolorSwatch,
    },
  };
}
