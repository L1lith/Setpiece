#!/usr/bin/env node
// Write the hand-authored gallery demo scenes and their SVG assets.
//
// The site has no build step: the generated scene.json and SVG files are
// committed and served as static files. Running this script is only needed
// when editing a demo in the catalog. Every scene is validated through the
// same schema migration the editor and runtime use before it is written.

import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as M4 from '../engine/src/mat4.js';
import { migrateSceneDocument } from '../engine/src/scene-schema.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

/** Pretty-print JSON while keeping every primitive array (matrices, cells) on one line. */
function prettySceneJson(value) {
  const text = JSON.stringify(value, null, 2);
  return `${text.replace(
    /\[\n\s+((?:-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?(?:,\n\s+)?)+)\n\s+\]/g,
    (_match, inner) => `[${inner.replace(/,\n\s+/g, ', ')}]`,
  )}\n`;
}

async function write(relativePath, content) {
  const full = join(root, relativePath);
  await mkdir(dirname(full), { recursive: true });
  await writeFile(full, content, 'utf8');
}

function round(value, digits = 3) {
  const scale = 10 ** digits;
  return Math.round(value * scale) / scale;
}

function cameraAt(eye, target, options = {}) {
  return {
    matrix: M4.invert(M4.lookAt(eye, target, [0, 1, 0])),
    lens: options.lens || 'perspective',
    fov: options.fov ?? 42,
    warp: options.warp ?? 0.5,
    resolution: options.resolution || [1280, 720],
    orthoHeight: options.orthoHeight ?? 360,
    cropAspect: true,
    aimFit: false,
  };
}

// Orbit view equivalent of an eye/target camera, stored in `editor.view` so
// `?demo=<id>` opens framed on the artwork instead of fitting every object
// (including the floor) into the default orbit distance.
function orbitViewAt(eye, target, options = {}) {
  const dx = eye[0] - target[0];
  const dy = eye[1] - target[1];
  const dz = eye[2] - target[2];
  const distance = Math.hypot(dx, dy, dz);
  return {
    mode: 'orbit',
    target,
    yaw: round((Math.atan2(dx, -dz) * 180) / Math.PI, 3),
    pitch: round((Math.asin(dy / distance) * 180) / Math.PI, 3),
    distance: round(distance, 3),
    zoom: 1,
    lens: options.lens || 'perspective',
    fov: options.fov ?? 42,
    warp: options.warp ?? 0.5,
    orthoHeight: options.orthoHeight ?? 360,
  };
}

function billboard(faceCamera = true) {
  return faceCamera
    ? { x: true, y: true, z: true, mode: 'active' }
    : { x: false, y: false, z: false, mode: 'active' };
}

function matrixAt(position, rotation = [0, 0, 0], scale = [1, 1, 1]) {
  return M4.composeMatrix(position, rotation, scale);
}

function cube(id, name, size, position, materialId, options = {}) {
  return {
    id,
    name,
    kind: 'cube',
    matrix: matrixAt(position, options.rotation, options.scale),
    size,
    materialId,
    faces: {},
    faceCamera: billboard(Boolean(options.faceCamera)),
    visible: true,
    renderPriority: options.renderPriority ?? 0,
  };
}

function svgObject(id, name, asset, position, options = {}) {
  const entry = {
    id,
    name,
    kind: options.kind || 'svg',
    asset,
    matrix: matrixAt(position, options.rotation, options.scale),
    faceCamera: billboard(options.faceCamera !== false),
    visible: true,
    renderPriority: options.renderPriority ?? 0,
  };
  if (options.size) entry.size = options.size;
  if (options.depth != null) entry.depth = options.depth;
  if (options.sideColorMode) entry.sideColorMode = options.sideColorMode;
  if (options.sideSolidColor) entry.sideSolidColor = options.sideSolidColor;
  return entry;
}

function shapeObject(id, name, size, fill, position, options = {}) {
  return {
    id,
    name,
    kind: 'shape',
    matrix: matrixAt(position, options.rotation, options.scale),
    plane: { size, fill },
    faceCamera: billboard(Boolean(options.faceCamera)),
    visible: true,
    renderPriority: options.renderPriority ?? 0,
  };
}

function voxelObject(id, name, volume, size, position, options = {}) {
  return {
    id,
    name,
    kind: 'voxel',
    matrix: matrixAt(position, options.rotation, options.scale),
    size,
    voxel: volume,
    boundaryMode: 'inside',
    boundaryWallsFirst: false,
    autoGrow: false,
    faceCamera: billboard(false),
    visible: true,
    renderPriority: options.renderPriority ?? 0,
  };
}

function material(id, name, kind, values) {
  return {
    id,
    name,
    kind: kind === 'triplanar' ? 'triplanar' : 'checker',
    preset: kind,
    tileSize: values.tileSize,
    rotation: values.rotation ?? 0,
    offset: values.offset ?? [0, 0, 0],
    colorA: values.a,
    colorB: values.b,
    colorC: values.c ?? values.a,
    accent: values.accent,
  };
}

function track(target, property, keys, part = null) {
  const entry = { target, part, property, keys };
  return entry;
}

function key(time, value, easing = 'linear') {
  return { time, value, easing };
}

function sceneDoc({
  name,
  camera,
  assets = {},
  objects,
  materials = [],
  animations = [],
  colliders = [],
  triggers = [],
  play = null,
  input = null,
  editor = null,
}) {
  const doc = {
    format: 'setpiece.scene',
    version: 2,
    name,
    assets,
    groups: [],
    camera,
    objects,
  };
  if (editor) doc.editor = editor;
  if (materials.length) doc.materials = materials;
  if (animations.length) doc.animations = animations;
  if (play) doc.play = play;
  if (input) doc.input = input;
  if (colliders.length) doc.colliders = colliders;
  if (triggers.length) doc.triggers = triggers;
  migrateSceneDocument(doc);
  return doc;
}

// ---------------------------------------------------------------------------
// Neon Runner — playable single-level obstacle course.
// ---------------------------------------------------------------------------

const runnerInput = {
  movementFrame: 'camera',
  actions: {
    move: {
      type: 'vector2',
      keys: { up: ['KeyW', 'ArrowUp'], down: ['KeyS', 'ArrowDown'], left: ['KeyA', 'ArrowLeft'], right: ['KeyD', 'ArrowRight'] },
      controller: 'leftStick',
    },
    jump: { type: 'button', keys: ['Space'], controller: ['a'] },
    rotateCamera: { type: 'button', keys: ['KeyE'], controller: ['rb'] },
  },
};

function neonRunnerCells() {
  const dimensions = [5, 16, 20];
  const cells = [];
  for (let z = 0; z < dimensions[2]; z++) {
    for (let y = 0; y < dimensions[1]; y++) {
      for (let x = 0; x < dimensions[0]; x++) {
        const stripe = (x + y + z) % 5;
        const color = y >= 14
          ? 2
          : stripe === 0
            ? 1
            : stripe === 2
              ? 3
              : 0;
        cells.push([x, y, z, color]);
      }
    }
  }
  return {
    dimensions,
    palette: ['#3a1c71', '#8b5cf6', '#22d3ee', '#f0abfc'],
    cells,
    cellSize: 1,
  };
}

const neonRunnerEye = [20, 92, -265];
const neonRunnerTarget = [38, 25, 0];

const neonRunnerDoc = sceneDoc({
  name: 'Neon Runner',
  camera: cameraAt(neonRunnerEye, neonRunnerTarget, { fov: 42 }),
  editor: { view: orbitViewAt(neonRunnerEye, neonRunnerTarget, { fov: 42 }) },
  assets: {
    asset1: { src: 'assets/runner.svg', type: 'image/svg+xml' },
  },
  materials: [
    material('track-grid', 'Track Grid', 'grid', {
      tileSize: 32, a: '#0a1024', b: '#111a33', accent: '#1fd8ff',
    }),
    material('pillar-magenta', 'Pillar Magenta', 'checker', {
      tileSize: 22, a: '#ff4fa3', b: '#2a1036', accent: '#ffd166',
    }),
    material('pillar-cyan', 'Pillar Cyan', 'checker', {
      tileSize: 22, a: '#1fd8ff', b: '#0e2440', accent: '#f0fdff',
    }),
    material('pillar-amber', 'Pillar Amber', 'grid', {
      tileSize: 22, a: '#ffc857', b: '#3a240e', accent: '#ff7a45',
    }),
  ],
  objects: [
    cube('track', 'Neon track', [400, 20, 260], [0, -10, 0], 'track-grid'),
    svgObject('runner', 'Runner', 'asset1', [0, 27, 0], { renderPriority: 3 }),
    voxelObject('barricade', 'Voxel barricade', neonRunnerCells(), [10, 32, 40], [52, 16, 0]),
    shapeObject('portal', 'Portal field', [18, 62], '#2ef2a8', [106, 38, -2], { renderPriority: 1 }),
    cube('portal-lintel', 'Portal lintel', [28, 6, 10], [106, 74, -2], 'pillar-cyan'),
    cube('pillar-a', 'Back pillar A', [28, 120, 28], [-78, 60, 104], 'pillar-magenta'),
    cube('pillar-b', 'Back pillar B', [28, 164, 28], [24, 82, 118], 'pillar-cyan'),
    cube('pillar-c', 'Back pillar C', [40, 88, 24], [142, 44, 104], 'pillar-amber'),
    cube('pillar-d', 'Back pillar D', [22, 72, 22], [-148, 36, 112], 'pillar-cyan'),
  ],
  colliders: [
    { id: 'track-body', name: 'Track', shape: 'box', objectId: 'track', level: 'main' },
    { id: 'barricade-body', name: 'Voxel barricade', shape: 'voxel-grid', objectId: 'barricade', voxelObjectId: 'barricade', level: 'main' },
    { id: 'back-stop', name: 'Back stop', shape: 'box', position: [-112, 50, 0], size: [12, 120, 260], level: 'main' },
    { id: 'side-stop-a', name: 'Side stop', shape: 'box', position: [0, 50, 122], size: [400, 120, 12], level: 'main' },
    { id: 'side-stop-b', name: 'Side stop', shape: 'box', position: [0, 50, -122], size: [400, 120, 12], level: 'main' },
  ],
  triggers: [
    {
      id: 'portal-reset',
      name: 'Portal reset',
      shape: 'box',
      position: [106, 38, 0],
      size: [24, 90, 120],
      once: false,
      level: 'main',
      actions: [{ type: 'setPosition', position: [0, 32, 0] }],
    },
  ],
  play: {
    startLevel: 'main',
    fixedStep: 1 / 60,
    gravity: [0, -1800, 0],
    seed: 11,
    levels: ['main'],
    playerObjectId: 'runner',
    actors: [{
      id: 'runner1',
      name: 'Runner',
      objectId: 'runner',
      controller: 'character',
      spawn: [0, 32, 0],
      width: 26,
      height: 48,
      depth: 26,
      speed: 165,
      jumpSpeed: 600,
      level: 'main',
    }],
    cameraTurn: { enabled: false, action: 'rotateCamera', stepDegrees: 90, mode: 'toggle', transition: 0.16 },
  },
  input: runnerInput,
});

const runnerSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="44" height="50" viewBox="0 0 44 50">
  <g id="thruster">
    <path d="M13 42 Q22 50 31 42 L27 35 L17 35 Z" fill="#22d3ee"/>
    <path d="M18 42 Q22 46 26 42 L24 37 L20 37 Z" fill="#e0fbff"/>
  </g>
  <g id="legs">
    <path d="M15 33 L11 46 L17 46 L21 35 Z" fill="#334155"/>
    <path d="M23 35 L27 46 L33 46 L29 33 Z" fill="#334155"/>
    <rect x="10" y="45" width="8" height="3" rx="1" fill="#0ea5e9"/>
    <rect x="26" y="45" width="8" height="3" rx="1" fill="#0ea5e9"/>
  </g>
  <g id="body">
    <path d="M9 18 Q22 10 35 18 L36 34 Q22 42 8 34 Z" fill="#ffb347"/>
    <path d="M15 26 L22 20 L29 26 L22 32 Z" fill="#fff3d6"/>
    <circle cx="22" cy="26" r="4" fill="#ff5d73"/>
  </g>
  <g id="visor">
    <path d="M13 14 Q22 7 31 14 L30 21 Q22 17 14 21 Z" fill="#0f172a"/>
    <path d="M17 15 Q22 11 27 15" fill="none" stroke="#22d3ee" stroke-width="2.4" stroke-linecap="round"/>
  </g>
  <g id="antenna">
    <path d="M22 8 V2" stroke="#94a3b8" stroke-width="2" stroke-linecap="round"/>
    <circle cx="22" cy="2" r="2.3" fill="#ff5d73"/>
  </g>
</svg>
`;

// ---------------------------------------------------------------------------
// Solar Orrery — animated cut-out SVG parts.
// ---------------------------------------------------------------------------

const orreryCenter = [200, 200];
const ORRERY_DURATION = 12;

function orbitPath({ initial, center = orreryCenter, radius, rx = radius, ry = radius, turns, segments, direction = 1, startAngle = 0 }) {
  const initialAngle = startAngle;
  return Array.from({ length: segments + 1 }, (_, index) => {
    const t = index / segments;
    const angle = initialAngle + direction * Math.PI * 2 * turns * t;
    const x = center[0] + rx * Math.cos(angle);
    const y = center[1] + ry * Math.sin(angle);
    return key(round(ORRERY_DURATION * t, 3), [round(x - initial[0], 3), round(y - initial[1], 3), 0]);
  });
}

const orreryInnerInitial = [288, 200];
const orreryOuterInitial = [200, 52];
const orreryCometStart = 0.65;
const orreryCometInitial = [
  round(orreryCenter[0] + 178 * Math.cos(orreryCometStart), 3),
  round(orreryCenter[1] + 98 * Math.sin(orreryCometStart), 3),
];

const orreryTickPath = Array.from({ length: 48 }, (_, index) => {
  const angle = (index / 48) * Math.PI * 2;
  const outer = 192;
  const inner = index % 4 === 0 ? 178 : 184;
  const x1 = round(orreryCenter[0] + inner * Math.cos(angle), 2);
  const y1 = round(orreryCenter[1] + inner * Math.sin(angle), 2);
  const x2 = round(orreryCenter[0] + outer * Math.cos(angle), 2);
  const y2 = round(orreryCenter[1] + outer * Math.sin(angle), 2);
  return `M${x1} ${y1}L${x2} ${y2}`;
}).join(' ');

const orrerySunPulse = Array.from({ length: 7 }, (_, index) => {
  const time = index * 2;
  const pulse = index % 2 === 1 ? [1.07, 1.07, 1] : [1, 1, 1];
  return key(time, pulse, 'easeInOut');
});

const orreryEye = [280, 250, -1200];
const orreryTarget = [0, 200, 0];

const orreryDoc = sceneDoc({
  name: 'Solar Orrery',
  camera: cameraAt(orreryEye, orreryTarget, { fov: 38 }),
  editor: { view: orbitViewAt(orreryEye, orreryTarget, { fov: 38 }) },
  assets: {
    asset1: { src: 'assets/orrery.svg', type: 'image/svg+xml' },
  },
  materials: [
    material('floor-grid', 'Floor Grid', 'grid', {
      tileSize: 72, a: '#0a0f1e', b: '#0f1730', accent: '#8f733b',
    }),
    material('dais-gold', 'Brass Dais', 'checker', {
      tileSize: 24, a: '#c99a45', b: '#3a2b1e', accent: '#ffe4a3',
    }),
  ],
  objects: [
    cube('stage', 'Stage floor', [900, 20, 900], [0, -10, 0], 'floor-grid'),
    cube('dais', 'Brass dais', [180, 12, 90], [0, 6, 0], 'dais-gold'),
    svgObject('orrery', 'Orrery', 'asset1', [0, 212, 0], { renderPriority: 2 }),
  ],
  animations: [{
    id: 'orbits',
    name: 'Orbits',
    duration: ORRERY_DURATION,
    loop: true,
    tracks: [
      track('orrery', 'rotation', [
        key(0, [0, 0, 0]), key(ORRERY_DURATION, [0, 0, 360]),
      ], 'rings'),
      track('orrery', 'scale', orrerySunPulse, 'sun'),
      track('orrery', 'rotation', [
        key(0, [0, 0, 0]), key(ORRERY_DURATION, [0, 0, 360]),
      ], 'sun'),
      track('orrery', 'position', orbitPath({
        initial: orreryInnerInitial,
        radius: 88,
        turns: 2,
        segments: 24,
        direction: 1,
        startAngle: 0,
      }), 'planet-inner'),
      track('orrery', 'rotation', [
        key(0, [0, 0, 0]), key(ORRERY_DURATION, [0, 0, 360]),
      ], 'planet-inner'),
      track('orrery', 'position', orbitPath({
        initial: orreryOuterInitial,
        radius: 148,
        turns: 1,
        segments: 16,
        direction: 1,
        startAngle: -Math.PI / 2,
      }), 'planet-outer'),
      track('orrery', 'rotation', [
        key(0, [0, 0, 0]), key(ORRERY_DURATION, [0, 0, -360]),
      ], 'planet-outer'),
      track('orrery', 'position', orbitPath({
        initial: orreryCometInitial,
        rx: 178,
        ry: 98,
        turns: 1,
        segments: 16,
        direction: -1,
        startAngle: orreryCometStart,
      }), 'comet'),
    ],
  }],
});

const orrerySvg = `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="400" viewBox="0 0 400 400">
  <defs>
    <radialGradient id="sunGlow" cx="50%" cy="50%" r="50%">
      <stop offset="0%" stop-color="#fff7c2" stop-opacity="0.95"/>
      <stop offset="55%" stop-color="#ffb347" stop-opacity="0.45"/>
      <stop offset="100%" stop-color="#ffb347" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="sunCore" cx="42%" cy="38%" r="62%">
      <stop offset="0%" stop-color="#fffbe0"/>
      <stop offset="48%" stop-color="#ffd166"/>
      <stop offset="100%" stop-color="#f58a3c"/>
    </radialGradient>
    <linearGradient id="innerPlanet" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#9af3ff"/>
      <stop offset="55%" stop-color="#38bdf8"/>
      <stop offset="100%" stop-color="#1d4ed8"/>
    </linearGradient>
    <linearGradient id="outerPlanet" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#ffd0b0"/>
      <stop offset="55%" stop-color="#ff8a5b"/>
      <stop offset="100%" stop-color="#c2415b"/>
    </linearGradient>
  </defs>

  <g id="rings" fill="none" stroke-linecap="round">
    <circle cx="200" cy="200" r="88" stroke="#7fe8ff" stroke-width="3.2" opacity="0.82" stroke-dasharray="10 8"/>
    <circle cx="200" cy="200" r="148" stroke="#f5c76a" stroke-width="3" opacity="0.78"/>
    <ellipse cx="200" cy="200" rx="178" ry="98" stroke="#ff6bcb" stroke-width="2.4" opacity="0.62" stroke-dasharray="4 8"/>
    <path d="${orreryTickPath}" stroke="#f2d89a" stroke-width="2.2" opacity="0.85"/>
    <circle cx="200" cy="200" r="194" stroke="#f5c76a" stroke-width="4" opacity="0.9"/>
    <circle cx="200" cy="200" r="168" stroke="#f5c76a" stroke-width="1.6" opacity="0.38"/>
  </g>

  <g id="sun">
    <circle cx="200" cy="200" r="86" fill="url(#sunGlow)"/>
    <g stroke="#ffd166" stroke-width="4.5" stroke-linecap="round" opacity="0.92">
      <path d="M200 120 V102"/>
      <path d="M200 280 V298"/>
      <path d="M120 200 H102"/>
      <path d="M280 200 H298"/>
      <path d="M144 144 L131 131"/>
      <path d="M256 144 L269 131"/>
      <path d="M256 256 L269 269"/>
      <path d="M144 256 L131 269"/>
    </g>
    <circle cx="200" cy="200" r="42" fill="url(#sunCore)"/>
    <circle cx="200" cy="200" r="42" fill="none" stroke="#fff2bd" stroke-width="2.6" opacity="0.95"/>
    <circle cx="200" cy="200" r="26" fill="none" stroke="#fff7d6" stroke-width="2" opacity="0.75" stroke-dasharray="5 7"/>
  </g>

  <g id="planet-inner">
    <circle cx="${orreryInnerInitial[0]}" cy="${orreryInnerInitial[1]}" r="18" fill="url(#innerPlanet)" stroke="#bff4ff" stroke-width="2"/>
    <ellipse cx="${orreryInnerInitial[0]}" cy="${orreryInnerInitial[1]}" rx="28" ry="8" fill="none" stroke="#8fe8ff" stroke-width="2" opacity="0.62"/>
    <circle cx="${orreryInnerInitial[0] - 6}" cy="${orreryInnerInitial[1] - 6}" r="5" fill="#effcff" opacity="0.85"/>
  </g>

  <g id="planet-outer">
    <circle cx="${orreryOuterInitial[0]}" cy="${orreryOuterInitial[1]}" r="26" fill="url(#outerPlanet)" stroke="#ffd9bd" stroke-width="2.2"/>
    <path d="M176 52 Q200 61 224 52" fill="none" stroke="#ffe1c8" stroke-width="4" opacity="0.75"/>
    <circle cx="${orreryOuterInitial[0] + 18}" cy="${orreryOuterInitial[1] + 15}" r="6" fill="#ffd166" stroke="#fff2bd" stroke-width="1.5"/>
  </g>

  <g id="comet">
    <path d="M${orreryCometInitial[0] + 34} ${orreryCometInitial[1] + 13} L${orreryCometInitial[0] - 6} ${orreryCometInitial[1] - 2}" stroke="#ff6bcb" stroke-width="7" stroke-linecap="round" opacity="0.45"/>
    <path d="M${orreryCometInitial[0] + 26} ${orreryCometInitial[1] + 10} L${orreryCometInitial[0] - 8} ${orreryCometInitial[1] - 3}" stroke="#ffb3e6" stroke-width="3" stroke-linecap="round" opacity="0.8"/>
    <circle cx="${orreryCometInitial[0]}" cy="${orreryCometInitial[1]}" r="8" fill="#fff0fb" stroke="#ff6bcb" stroke-width="2"/>
  </g>
</svg>
`;

// ---------------------------------------------------------------------------
// Voxel Harbor — voxel diorama with a bobbing boat.
// ---------------------------------------------------------------------------

function voxelHash(x, z) {
  const value = Math.sin(x * 127.1 + z * 311.7) * 43758.5453;
  return value - Math.floor(value);
}

function harborVolumes() {
  const dimensions = [24, 14, 24];
  const palette = [
    '#475569', '#64748b', '#e2c799', '#4c9a4a', '#6fbe57',
    '#7c5a3a', '#1e5f9e', '#2f8fd4', '#5a3b22', '#8b5e34',
    '#1f6b3a', '#2f9b52', '#f2f2ec', '#d94a4a', '#26324d',
    '#ffd166', '#7a4b22', '#b87b3e', '#f8fafc', '#f97316',
  ];
  const cells = new Map();
  const set = (x, y, z, color) => {
    if (x < 0 || y < 0 || z < 0 || x >= dimensions[0] || y >= dimensions[1] || z >= dimensions[2]) return;
    cells.set(`${x},${y},${z}`, [x, y, z, color]);
  };
  const clear = (x, y, z) => cells.delete(`${x},${y},${z}`);
  const fill = (x, y, z, color) => set(x, y, z, color);
  const towerX = 15;
  const towerZ = 13;
  const flat = (x, z) => (Math.abs(x - 6.5) < 3.5 && Math.abs(z - 8.5) < 3.5)
    || (Math.abs(x - towerX) < 3.5 && Math.abs(z - towerZ) < 3.5)
    || (x >= 10 && x <= 12 && z <= 18);

  const terrainHeight = (x, z) => {
    if (flat(x, z)) return 5;
    const hillA = 2.3 * Math.exp(-(((x - 5.5) ** 2 + (z - 18) ** 2) / 14));
    const hillB = 1.5 * Math.exp(-(((x - 18.5) ** 2 + (z - 18.5) ** 2) / 10));
    return Math.min(8, 5 + Math.round(hillA + hillB));
  };

  for (let z = 0; z < 24; z++) {
    for (let x = 0; x < 24; x++) {
      const radius = Math.hypot(x - 11.5, z - 11.5);
      if (radius > 11.4) continue;
      if (radius > 9.4) {
        for (let y = 0; y < 5; y++) {
          const surface = y === 4;
          set(x, y, z, surface ? (voxelHash(x, z) > 0.72 ? 7 : 6) : (voxelHash(x + 9, z) > 0.55 ? 6 : 6));
        }
        continue;
      }
      if (radius > 8.6) {
        for (let y = 0; y < 5; y++) set(x, y, z, y < 2 ? 1 : (y === 4 ? 2 : 1));
        continue;
      }
      const height = terrainHeight(x, z);
      for (let y = 0; y < height; y++) {
        let color;
        if (y === 0) color = 0;
        else if (y <= Math.min(2, height - 2)) color = 1;
        else if (y === height - 1) color = voxelHash(x, z) > 0.5 ? 4 : 3;
        else if (y === height - 2 && height >= 7) color = 1;
        else color = 5;
        set(x, y, z, color);
      }
    }
  }

  // Sand path from the dock up to the lighthouse door.
  for (let z = 4; z <= 12; z++) {
    for (let x = 11; x <= 12; x++) {
      const current = terrainHeight(x, z);
      for (let y = 0; y < dimensions[1]; y++) clear(x, y, z);
      set(x, 0, z, 1);
      set(x, 1, z, 1);
      set(x, 2, z, 5);
      set(x, 3, z, 2);
      set(x, 4, z, 2);
      for (let y = 5; y < Math.max(5, current); y++) set(x, y, z, 2);
    }
  }
  // Wooden dock over the water at the near edge.
  for (let z = 0; z <= 4; z++) {
    for (let x = 10; x <= 13; x++) {
      clear(x, 4, z);
      set(x, 4, z, (x + z) % 2 === 0 ? 8 : 9);
    }
  }
  for (const [x, z] of [[10, 1], [13, 1], [10, 3], [13, 3]]) {
    set(x, 3, z, 8);
  }

  // Lighthouse: striped base, gallery, cap and a glowing lantern.
  for (let y = 5; y <= 9; y++) {
    const color = y === 5 || y === 6 || y === 9 ? 12 : 13;
    for (let z = towerZ - 2; z <= towerZ + 2; z++) {
      for (let x = towerX - 2; x <= towerX + 2; x++) set(x, y, z, color);
    }
  }
  for (let y = 10; y <= 11; y++) {
    for (let z = towerZ - 1; z <= towerZ + 1; z++) {
      for (let x = towerX - 1; x <= towerX + 1; x++) set(x, y, z, y === 10 ? 12 : 13);
    }
  }
  for (let z = towerZ - 2; z <= towerZ + 2; z++) {
    for (let x = towerX - 2; x <= towerX + 2; x++) {
      const corner = Math.abs(x - towerX) === 2 && Math.abs(z - towerZ) === 2;
      if (!corner) set(x, 12, z, 14);
    }
  }
  for (let z = towerZ - 1; z <= towerZ + 1; z++) {
    for (let x = towerX - 1; x <= towerX + 1; x++) set(x, 13, z, 14);
  }
  set(towerX, 13, towerZ, 15);
  // Door and warm window on the front face (low z).
  for (let y = 5; y <= 6; y++) set(towerX, y, towerZ - 2, 8);
  set(towerX - 2, 8, towerZ - 2, 15);
  set(towerX + 2, 7, towerZ - 2, 15);

  // Cottage with a red roof and a lit window.
  const cottageBase = 5;
  for (let y = cottageBase; y <= cottageBase + 2; y++) {
    for (let z = 7; z <= 10; z++) {
      for (let x = 5; x <= 8; x++) {
        const edge = x === 5 || x === 8 || z === 7 || z === 10;
        if (edge) set(x, y, z, (x + y) % 2 === 0 ? 9 : 8);
        else set(x, y, z, 5);
      }
    }
  }
  for (let z = 6; z <= 11; z++) {
    for (let x = 4; x <= 9; x++) {
      const corner = (x === 4 || x === 9) && (z === 6 || z === 11);
      if (!corner) set(x, cottageBase + 3, z, 13);
    }
  }
  for (let z = 7; z <= 10; z++) {
    for (let x = 5; x <= 8; x++) set(x, cottageBase + 4, z, 14);
  }
  set(6, 7, 6, 15);
  set(7, 6, 6, 15);

  // Trees: trunk plus a small leafy crown.
  const tree = (x, z, height) => {
    set(x, 5, z, 8);
    for (let y = 6; y < 5 + height; y++) set(x, y, z, 8);
    const crownY = 5 + height;
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (Math.abs(dx) + Math.abs(dz) === 2) continue;
        set(x + dx, crownY, z + dz, (dx + dz) % 2 === 0 ? 11 : 10);
      }
    }
    for (let dz = -1; dz <= 1; dz++) set(x, crownY + 1, z + dz, 10);
    set(x, crownY + 2, z, 11);
  };
  tree(4, 14, 3);
  tree(9, 19, 4);
  tree(20, 8, 3);
  tree(19, 15, 2);
  tree(7, 17, 2);

  // Shore rocks.
  for (const [x, y, z, color] of [
    [3, 5, 6, 1], [4, 5, 6, 1], [3, 6, 6, 1], [20, 5, 4, 1],
    [21, 5, 4, 0], [18, 5, 20, 1], [6, 5, 4, 1], [19, 4, 3, 0],
  ]) set(x, y, z, color);

  // Small moored boat in the near water.
  const boatDims = [6, 4, 6];
  const boatCells = new Map();
  const bset = (x, y, z, color) => {
    if (x < 0 || y < 0 || z < 0 || x >= boatDims[0] || y >= boatDims[1] || z >= boatDims[2]) return;
    boatCells.set(`${x},${y},${z}`, [x, y, z, color]);
  };
  for (let z = 1; z <= 4; z++) {
    for (let x = 2; x <= 3; x++) bset(x, 0, z, 0);
  }
  for (let x = 1; x <= 4; x++) {
    bset(x, 0, 2, 0);
    bset(x, 0, 3, 0);
  }
  for (let z = 0; z <= 5; z++) {
    bset(1, 1, z, 1);
    bset(4, 1, z, 1);
  }
  bset(2, 1, 0, 1);
  bset(3, 1, 0, 1);
  bset(2, 1, 5, 1);
  bset(3, 1, 5, 1);
  for (let y = 1; y <= 3; y++) bset(3, y, 2, 3);
  for (let y = 2; y <= 3; y++) {
    for (let z = 3; z <= 4; z++) bset(3, y, z, 2);
  }
  bset(3, 3, 2, 4);

  const sortCells = (map) => [...map.values()].sort((a, b) => (a[2] - b[2]) || (a[1] - b[1]) || (a[0] - b[0]));
  return {
    island: { dimensions, palette, cells: sortCells(cells), cellSize: 1 },
    boat: {
      dimensions: boatDims,
      palette: ['#7a4b22', '#b87b3e', '#f8fafc', '#5a3b22', '#f97316'],
      cells: sortCells(boatCells),
      cellSize: 1,
    },
  };
}

const harbor = harborVolumes();

const harborEye = [78, 66, -92];
const harborTarget = [0, 12, 0];

const harborDoc = sceneDoc({
  name: 'Voxel Harbor',
  camera: cameraAt(harborEye, harborTarget, { fov: 38 }),
  editor: { view: orbitViewAt(harborEye, harborTarget, { fov: 38 }) },
  materials: [
    material('plinth-grid', 'Plinth Grid', 'grid', {
      tileSize: 22, a: '#0d1424', b: '#141f36', accent: '#f0b45a',
    }),
  ],
  objects: [
    cube('plinth', 'Plinth', [66, 6, 66], [0, -3, 0], 'plinth-grid'),
    voxelObject('island', 'Harbor island', harbor.island, [48, 28, 48], [0, 14, 0]),
    voxelObject('boat', 'Moored boat', harbor.boat, [12, 8, 12], [14, 14, -15], {
      rotation: [0, 26, 0],
    }),
  ],
  animations: [{
    id: 'harbor',
    name: 'Harbor tide',
    duration: 4,
    loop: true,
    tracks: [
      track('boat', 'position', [
        key(0, [0, 0, 0], 'easeInOut'),
        key(1, [0, 1.8, 0], 'easeInOut'),
        key(2, [0, 0, 0], 'easeInOut'),
        key(3, [0, -0.8, 0], 'easeInOut'),
        key(4, [0, 0, 0], 'easeInOut'),
      ]),
      track('boat', 'rotation', [
        key(0, [0, 0, -3], 'easeInOut'),
        key(2, [0, 0, 3], 'easeInOut'),
        key(4, [0, 0, -3], 'easeInOut'),
      ]),
    ],
  }],
});

// ---------------------------------------------------------------------------
// Form & Material — extruded vector emblems on procedural material pedestals.
// ---------------------------------------------------------------------------

const formEye = [155, 130, -610];
const formTarget = [0, 82, 0];

const formDoc = sceneDoc({
  name: 'Form & Material',
  camera: cameraAt(formEye, formTarget, { fov: 42 }),
  editor: { view: orbitViewAt(formEye, formTarget, { fov: 42 }) },
  assets: {
    star: { src: 'assets/star.svg', type: 'image/svg+xml' },
    gem: { src: 'assets/gem.svg', type: 'image/svg+xml' },
    bolt: { src: 'assets/bolt.svg', type: 'image/svg+xml' },
  },
  materials: [
    material('floor-grid', 'Gallery Floor', 'grid', {
      tileSize: 48, a: '#0c1a20', b: '#12262f', accent: '#f0b45a',
    }),
    material('wall-checker', 'Gallery Wall', 'checker', {
      tileSize: 58, a: '#161b2c', b: '#1d2438', accent: '#3c4668',
    }),
    material('pedestal-teal', 'Teal Triplanar', 'triplanar', {
      tileSize: 32, a: '#1b8f9c', b: '#13233f', c: '#f5e6c8', accent: '#f5e6c8',
    }),
    material('pedestal-rose', 'Rose Checker', 'checker', {
      tileSize: 26, a: '#c0446a', b: '#2a1430', accent: '#ffd166',
    }),
    material('pedestal-violet', 'Violet Grid', 'grid', {
      tileSize: 28, a: '#2e2446', b: '#3c2c5a', accent: '#5eead4',
    }),
    material('trim-gold', 'Gold Trim', 'checker', {
      tileSize: 18, a: '#f0b45a', b: '#7a5a2b', accent: '#fff3d6',
    }),
  ],
  objects: [
    cube('floor', 'Gallery floor', [470, 20, 320], [0, -10, 0], 'floor-grid'),
    cube('backdrop', 'Gallery wall', [470, 220, 16], [0, 100, 94], 'wall-checker'),
    cube('pedestal-a', 'Teal pedestal', [72, 34, 72], [-122, 17, 0], 'pedestal-teal'),
    cube('cap-a', 'Cap A', [82, 6, 82], [-122, 37, 0], 'trim-gold'),
    cube('pedestal-b', 'Rose pedestal', [72, 34, 72], [0, 17, 0], 'pedestal-rose'),
    cube('cap-b', 'Cap B', [82, 6, 82], [0, 37, 0], 'trim-gold'),
    cube('pedestal-c', 'Violet pedestal', [72, 34, 72], [122, 17, 0], 'pedestal-violet'),
    cube('cap-c', 'Cap C', [82, 6, 82], [122, 37, 0], 'trim-gold'),
    svgObject('star', 'Gold star', 'star', [-122, 106, 0], {
      kind: 'extrusion',
      rotation: [0, 16, 0],
      size: [112, 112],
      depth: 18,
      sideColorMode: 'solid',
      sideSolidColor: '#a86b16',
      faceCamera: false,
      renderPriority: 2,
    }),
    svgObject('gem', 'Cyan gem', 'gem', [0, 106, 0], {
      kind: 'extrusion',
      rotation: [0, -14, 0],
      size: [112, 112],
      depth: 18,
      sideColorMode: 'solid',
      sideSolidColor: '#187f96',
      faceCamera: false,
      renderPriority: 2,
    }),
    svgObject('bolt', 'Lightning bolt', 'bolt', [122, 106, 0], {
      kind: 'extrusion',
      rotation: [0, 18, 0],
      size: [112, 112],
      depth: 18,
      sideColorMode: 'solid',
      sideSolidColor: '#d38a1e',
      faceCamera: false,
      renderPriority: 2,
    }),
    cube('accent-a', 'Accent cube', [18, 18, 18], [-196, 58, 24], 'trim-gold', { rotation: [18, 32, 12] }),
    cube('accent-b', 'Accent cube', [18, 18, 18], [196, 58, 24], 'trim-gold', { rotation: [18, 32, 12] }),
  ],
  animations: [{
    id: 'display',
    name: 'Display',
    duration: 9,
    loop: true,
    tracks: [
      track('star', 'rotation', [
        key(0, [0, 0, 0]), key(4.5, [0, 180, 0]), key(9, [0, 360, 0]),
      ]),
      track('star', 'position', [
        key(0, [0, 0, 0], 'easeInOut'),
        key(2.25, [0, 8, 0], 'easeInOut'),
        key(4.5, [0, 0, 0], 'easeInOut'),
        key(6.75, [0, 8, 0], 'easeInOut'),
        key(9, [0, 0, 0], 'easeInOut'),
      ]),
      track('gem', 'rotation', [
        key(0, [0, 0, 0]), key(4.5, [0, -180, 0]), key(9, [0, -360, 0]),
      ]),
      track('gem', 'position', [
        key(0, [0, 3, 0], 'easeInOut'),
        key(2.25, [0, -4, 0], 'easeInOut'),
        key(4.5, [0, 3, 0], 'easeInOut'),
        key(6.75, [0, -4, 0], 'easeInOut'),
        key(9, [0, 3, 0], 'easeInOut'),
      ]),
      track('bolt', 'rotation', [
        key(0, [0, 0, 0]), key(4.5, [0, 180, 0]), key(9, [0, 360, 0]),
      ]),
      track('bolt', 'position', [
        key(0, [0, 0, 0], 'easeInOut'),
        key(2.25, [0, 10, 0], 'easeInOut'),
        key(4.5, [0, 0, 0], 'easeInOut'),
        key(6.75, [0, 10, 0], 'easeInOut'),
        key(9, [0, 0, 0], 'easeInOut'),
      ]),
    ],
  }],
});

const starSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="120" height="120" viewBox="0 0 120 120">
  <defs>
    <linearGradient id="gold" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#fff4c2"/>
      <stop offset="55%" stop-color="#f5c451"/>
      <stop offset="100%" stop-color="#d9912b"/>
    </linearGradient>
  </defs>
  <path d="M60 10 L73 44 L110 47 L81 70 L90 105 L60 85 L30 105 L39 70 L10 47 L47 44 Z" fill="url(#gold)" stroke="#fff2bd" stroke-width="3" stroke-linejoin="round"/>
  <path d="M60 30 L67 51 L88 53 L72 66 L77 86 L60 74 L43 86 L48 66 L32 53 L53 51 Z" fill="none" stroke="#9b5d17" stroke-width="2.2" stroke-linejoin="round" opacity="0.55"/>
</svg>
`;

const gemSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="120" height="120" viewBox="0 0 120 120">
  <defs>
    <linearGradient id="cyan" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#c9fbff"/>
      <stop offset="50%" stop-color="#35c9e0"/>
      <stop offset="100%" stop-color="#2563eb"/>
    </linearGradient>
  </defs>
  <path d="M28 36 L44 16 L76 16 L92 36 L60 106 Z" fill="#1e3a8a" stroke="#d7fdff" stroke-width="3" stroke-linejoin="round"/>
  <path d="M28 36 L92 36 L60 106 Z" fill="url(#cyan)" stroke="#e8feff" stroke-width="2.4" stroke-linejoin="round"/>
  <path d="M44 16 L60 36 L76 16" fill="none" stroke="#d7fdff" stroke-width="2.4" stroke-linejoin="round"/>
  <path d="M28 36 L60 36 L60 106 Z" fill="#ffffff" opacity="0.18"/>
  <path d="M60 36 L92 36 L60 106 Z" fill="#0f172a" opacity="0.16"/>
</svg>
`;

const boltSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="120" height="120" viewBox="0 0 120 120">
  <defs>
    <linearGradient id="heat" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#fff6bf"/>
      <stop offset="50%" stop-color="#ffd166"/>
      <stop offset="100%" stop-color="#ff6b6b"/>
    </linearGradient>
  </defs>
  <path d="M72 8 L26 66 L54 66 L44 112 L96 50 L66 50 Z" fill="url(#heat)" stroke="#fff7d6" stroke-width="3" stroke-linejoin="round"/>
  <path d="M71 23 L43 58 L62 58 L56 88 L82 54 L61 54 Z" fill="#fffdf0" opacity="0.35"/>
</svg>
`;

// ---------------------------------------------------------------------------
// Fisheye Arcade — fisheye lens, neon material blocks, pulsing SVG core.
// ---------------------------------------------------------------------------

const arcadeRingCenter = [0, 0];
const arcadeRingRadius = 160;
const arcadeCubeSpecs = [
  { id: 'arcade-a', name: 'Arcade block A', height: 86, material: 'cyan-checker', angle: 22.5, phase: 0 },
  { id: 'arcade-b', name: 'Arcade block B', height: 132, material: 'magenta-checker', angle: 67.5, phase: 0.8 },
  { id: 'arcade-c', name: 'Arcade block C', height: 78, material: 'amber-grid', angle: 112.5, phase: 1.5 },
  { id: 'arcade-d', name: 'Arcade block D', height: 112, material: 'violet-triplanar', angle: 157.5, phase: 2.2 },
  { id: 'arcade-e', name: 'Arcade block E', height: 148, material: 'cyan-checker', angle: 202.5, phase: 2.8 },
  { id: 'arcade-h', name: 'Arcade block H', height: 104, material: 'violet-triplanar', angle: 337.5, phase: 4.8 },
];

const arcadeObjects = [
  cube('floor', 'Arcade floor', [520, 20, 520], [0, -10, 0], 'neonFloor'),
  cube('plinth', 'Core plinth', [58, 40, 58], [0, 20, 0], 'violet-triplanar'),
  svgObject('core', 'Arcade core', 'core', [0, 128, 0], { size: [176, 176], renderPriority: 4 }),
  ...arcadeCubeSpecs.map((spec) => {
    const angle = (spec.angle * Math.PI) / 180;
    return cube(
      spec.id,
      spec.name,
      [54, spec.height, 54],
      [
        round(Math.cos(angle) * arcadeRingRadius, 2),
        spec.height / 2,
        round(arcadeRingCenter[1] + Math.sin(angle) * arcadeRingRadius, 2),
      ],
      spec.material,
    );
  }),
  cube('arch-left', 'Arch left', [50, 150, 50], [-220, 75, 100], 'cyan-checker'),
  cube('arch-right', 'Arch right', [50, 150, 50], [220, 75, 100], 'magenta-checker'),
];

const arcadeTracks = [
  track('core', 'rotation', [key(0, [0, 0, 0]), key(10, [0, 0, 360])], 'spin'),
  track('core', 'scale', [
    key(0, [1, 1, 1], 'easeInOut'),
    key(2.5, [1.06, 1.06, 1.06], 'easeInOut'),
    key(5, [1, 1, 1], 'easeInOut'),
    key(7.5, [1.06, 1.06, 1.06], 'easeInOut'),
    key(10, [1, 1, 1], 'easeInOut'),
  ]),
];

for (const spec of arcadeCubeSpecs) {
  const direction = spec.phase % 1.6 < 0.8 ? 1 : -1;
  arcadeTracks.push(track(spec.id, 'rotation', [
    key(0, [0, 0, 0]),
    key(5, [0, 180 * direction, 0]),
    key(10, [0, 360 * direction, 0]),
  ]));
  const bob = 4;
  arcadeTracks.push(track(spec.id, 'position', [
    key(0, [0, 0, 0], 'easeInOut'),
    key(2.5 + (spec.phase % 2), [0, bob, 0], 'easeInOut'),
    key(5 + (spec.phase % 2), [0, 0, 0], 'easeInOut'),
    key(7.5 + (spec.phase % 2), [0, -bob * 0.7, 0], 'easeInOut'),
    key(10, [0, 0, 0], 'easeInOut'),
  ]));
}

const arcadeEye = [0, 82, -135];
const arcadeTarget = [0, 104, 0];

const arcadeDoc = sceneDoc({
  name: 'Fisheye Arcade',
  camera: cameraAt(arcadeEye, arcadeTarget, { lens: 'fisheye', fov: 58, warp: 0.34 }),
  editor: {
    view: orbitViewAt(arcadeEye, arcadeTarget, { lens: 'fisheye', fov: 58, warp: 0.34 }),
  },
  assets: {
    core: { src: 'assets/core.svg', type: 'image/svg+xml' },
  },
  materials: [
    material('neonFloor', 'Neon Floor', 'grid', {
      tileSize: 64, a: '#0a1024', b: '#111a36', accent: '#25e5ff',
    }),
    material('cyan-checker', 'Cyan Checker', 'checker', {
      tileSize: 24, a: '#22d3ee', b: '#0b2b3a', accent: '#e6fcff',
    }),
    material('magenta-checker', 'Magenta Checker', 'checker', {
      tileSize: 24, a: '#ff4fa3', b: '#34102a', accent: '#ffd166',
    }),
    material('amber-grid', 'Amber Grid', 'grid', {
      tileSize: 26, a: '#ffc857', b: '#3a250e', accent: '#ff7a45',
    }),
    material('violet-triplanar', 'Violet Triplanar', 'triplanar', {
      tileSize: 30, a: '#7c5cff', b: '#1a123a', c: '#c4b5fd', accent: '#c4b5fd',
    }),
  ],
  objects: arcadeObjects,
  animations: [{
    id: 'arcade',
    name: 'Arcade loop',
    duration: 10,
    loop: true,
    tracks: arcadeTracks,
  }],
});

const coreSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="180" height="180" viewBox="0 0 180 180">
  <defs>
    <radialGradient id="coreGlow" cx="42%" cy="38%" r="65%">
      <stop offset="0%" stop-color="#f0fdff"/>
      <stop offset="45%" stop-color="#22d3ee"/>
      <stop offset="100%" stop-color="#6d28d9"/>
    </radialGradient>
    <linearGradient id="spark" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#fff3b0"/>
      <stop offset="100%" stop-color="#ff5db1"/>
    </linearGradient>
  </defs>
  <g id="spin">
    <circle cx="90" cy="90" r="76" fill="none" stroke="#22d3ee" stroke-width="3" opacity="0.62" stroke-dasharray="10 6"/>
    <circle cx="90" cy="90" r="60" fill="none" stroke="#ff5db1" stroke-width="3" opacity="0.78" stroke-dasharray="16 8"/>
    <path d="M90 20 L104 56 L142 58 L112 82 L122 118 L90 98 L58 118 L68 82 L38 58 L76 56 Z" fill="url(#spark)" stroke="#fff 4" stroke-width="2.4" stroke-linejoin="round" opacity="0.94"/>
    <circle cx="90" cy="90" r="25" fill="url(#coreGlow)" stroke="#e9feff" stroke-width="2.4"/>
    <circle cx="83" cy="82" r="7" fill="#ffffff" opacity="0.75"/>
  </g>
</svg>
`;

// ---------------------------------------------------------------------------

const outputs = [
  ['demos/neon-runner/scene.json', prettySceneJson(neonRunnerDoc)],
  ['demos/neon-runner/assets/runner.svg', runnerSvg],
  ['demos/solar-orrery/scene.json', prettySceneJson(orreryDoc)],
  ['demos/solar-orrery/assets/orrery.svg', orrerySvg],
  ['demos/voxel-harbor/scene.json', prettySceneJson(harborDoc)],
  ['demos/form-material/scene.json', prettySceneJson(formDoc)],
  ['demos/form-material/assets/star.svg', starSvg],
  ['demos/form-material/assets/gem.svg', gemSvg],
  ['demos/form-material/assets/bolt.svg', boltSvg],
  ['demos/fisheye-arcade/scene.json', prettySceneJson(arcadeDoc)],
  ['demos/fisheye-arcade/assets/core.svg', coreSvg],
];

for (const [path, content] of outputs) await write(path, content);
console.log(JSON.stringify({
  ok: true,
  demos: outputs.filter(([path]) => path.endsWith('scene.json')).map(([path]) => path),
  files: outputs.length,
}, null, 2));
