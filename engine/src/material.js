// Procedural map material.
//
// One evaluator is shared by the CPU oracle and the WebGL2 shader: the pattern
// is a function of world position and normal, so changing an object's scale
// cannot change the tile size on the surface. The shader mirrors the formulas
// in runtime/backend-webgl2.js; tools/material-check measures the agreement.

function hexChannels(value) {
  const text = String(value || '').trim().toLowerCase();
  const match = /^#([0-9a-f]{6})$/.exec(text);
  if (!match) return [1, 1, 1];
  return [
    parseInt(match[1].slice(0, 2), 16) / 255,
    parseInt(match[1].slice(2, 4), 16) / 255,
    parseInt(match[1].slice(4, 6), 16) / 255,
  ];
}

function fract(value) {
  return value - Math.floor(value);
}

export function materialColors(material) {
  return {
    a: hexChannels(material?.colorA || '#5b8cff'),
    b: hexChannels(material?.colorB || '#1b2430'),
    accent: hexChannels(material?.accent || '#ffb347'),
  };
}

function rotatePlane(x, z, degrees) {
  const angle = (Number(degrees) || 0) * Math.PI / 180;
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return [x * c - z * s, x * s + z * c];
}

function projectionUV(position, normal, tileSize, rotation) {
  const nx = Math.abs(normal[0]);
  const ny = Math.abs(normal[1]);
  const nz = Math.abs(normal[2]);
  const tile = Math.max(1e-4, Number(tileSize) || 100);
  let u;
  let v;
  if (ny >= nx && ny >= nz) {
    [u, v] = rotatePlane(position[0], position[2], rotation);
  } else if (nz >= nx) {
    [u, v] = rotatePlane(position[0], position[1], rotation);
  } else {
    [u, v] = rotatePlane(position[2], position[1], rotation);
  }
  return [u / tile, v / tile];
}

function patternAt(uv, preset, colors) {
  const u = uv[0];
  const v = uv[1];
  const cell = ((Math.floor(u) + Math.floor(v)) & 1) === 0 ? colors.a : colors.b;
  if (preset === 'grid') {
    const line = fract(u) < 0.055 || fract(v) < 0.055;
    return line ? colors.accent : cell;
  }
  return cell;
}

/** Evaluate one material sample. `normal` need not be normalized. */
export function evaluateMaterial(material, position, normal, options = {}) {
  const colors = materialColors(material);
  const preset = material?.preset || material?.kind || 'checker';
  const tileSize = Number(material?.tileSize) || 100;
  const rotation = Number(material?.rotation) || 0;
  const length = Math.hypot(normal[0], normal[1], normal[2]) || 1;
  const n = [normal[0] / length, normal[1] / length, normal[2] / length];
  if (preset === 'triplanar' || material?.kind === 'triplanar') {
    const weights = [Math.pow(Math.abs(n[0]), 4), Math.pow(Math.abs(n[1]), 4), Math.pow(Math.abs(n[2]), 4)];
    const total = weights[0] + weights[1] + weights[2] || 1;
    let r = 0;
    let g = 0;
    let b = 0;
    const axes = [
      [1, 0, 0],
      [0, 1, 0],
      [0, 0, 1],
    ];
    for (let index = 0; index < 3; index++) {
      const uv = projectionUV(position, axes[index], tileSize, rotation);
      const colour = patternAt(uv, preset === 'grid' ? 'grid' : 'checker', colors);
      const weight = weights[index] / total;
      r += colour[0] * weight;
      g += colour[1] * weight;
      b += colour[2] * weight;
    }
    return [r, g, b];
  }
  const uv = projectionUV(position, n, tileSize, rotation);
  return patternAt(uv, preset, colors);
}

export function materialColorHex(material, position, normal) {
  const [r, g, b] = evaluateMaterial(material, position, normal);
  return `#${[r, g, b].map((value) => Math.round(value * 255).toString(16).padStart(2, '0')).join('')}`;
}

const BOX_FACES = [
  { normal: [0, 0, 1], corners: [[-1, -1, 1], [1, -1, 1], [1, 1, 1], [-1, 1, 1]] },
  { normal: [0, 0, -1], corners: [[1, -1, -1], [-1, -1, -1], [-1, 1, -1], [1, 1, -1]] },
  { normal: [1, 0, 0], corners: [[1, -1, 1], [1, -1, -1], [1, 1, -1], [1, 1, 1]] },
  { normal: [-1, 0, 0], corners: [[-1, -1, -1], [-1, -1, 1], [-1, 1, 1], [-1, 1, -1]] },
  { normal: [0, 1, 0], corners: [[-1, 1, 1], [1, 1, 1], [1, 1, -1], [-1, 1, -1]] },
  { normal: [0, -1, 0], corners: [[-1, -1, -1], [1, -1, -1], [1, -1, 1], [-1, -1, 1]] },
];

/** Centred box mesh with position/normal/uv attributes for the mesh path. */
export function buildBoxMesh(size) {
  const half = [
    Math.max(1e-4, Number(size?.[0]) || 100) / 2,
    Math.max(1e-4, Number(size?.[1]) || 100) / 2,
    Math.max(1e-4, Number(size?.[2]) || 100) / 2,
  ];
  const positions = [];
  const normals = [];
  const uvs = [];
  const uvsFace = [[0, 0], [1, 0], [1, 1], [0, 1]];
  // Triangle-list vertices, not indexed corners: the retained backend draws a
  // mesh with gl.drawArrays, so each face contributes its two triangles
  // explicitly. The CPU oracle walks the same triangle list.
  for (const face of BOX_FACES) {
    for (const index of [0, 1, 2, 0, 2, 3]) {
      const corner = face.corners[index];
      positions.push(corner[0] * half[0], corner[1] * half[1], corner[2] * half[2]);
      normals.push(face.normal[0], face.normal[1], face.normal[2]);
      uvs.push(uvsFace[index][0], uvsFace[index][1]);
    }
  }
  return {
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    uvs: new Float32Array(uvs),
    vertexCount: positions.length / 3,
    triangleCount: positions.length / 9,
  };
}

/** A single quad in the z=0 plane, used for a material plane if needed. */
export function buildPlaneMesh(size) {
  const hw = (Number(size?.[0]) || 100) / 2;
  const hh = (Number(size?.[1]) || 100) / 2;
  return {
    positions: new Float32Array([
      -hw, -hh, 0, hw, -hh, 0, hw, hh, 0,
      -hw, -hh, 0, hw, hh, 0, -hw, hh, 0,
    ]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
    uvs: new Float32Array([0, 1, 1, 1, 1, 0, 0, 1, 1, 0, 0, 0]),
    indices: new Uint16Array([0, 1, 2, 3, 4, 5]),
    vertexCount: 6,
    triangleCount: 2,
  };
}
