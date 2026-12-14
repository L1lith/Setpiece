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

// Resolve a material's colours, trig and tile size once per mesh raster, not
// per pixel. The CPU oracle samples every covered pixel; hex parsing and
// Math.cos/Math.sin inside that loop spent ~3 s of the 3 s Play profile on the
// demo floor alone (the three hex regexes dominated at 7260 samples).
export function prepareMaterial(material) {
  const colours = materialColors(material);
  const preset = material?.preset || material?.kind || 'checker';
  const angle = (Number(material?.rotation) || 0) * Math.PI / 180;
  return {
    preset,
    grid: preset === 'grid',
    triplanar: preset === 'triplanar' || material?.kind === 'triplanar',
    tileSize: Math.max(1e-4, Number(material?.tileSize) || 100),
    cos: Math.cos(angle),
    sin: Math.sin(angle),
    a: colours.a,
    b: colours.b,
    accent: colours.accent,
  };
}

function patternInto(prepared, u, v, out) {
  const fu = Math.floor(u);
  const fv = Math.floor(v);
  const cell = ((fu + fv) & 1) === 0 ? prepared.a : prepared.b;
  const colour = prepared.grid && ((u - fu) < 0.055 || (v - fv) < 0.055)
    ? prepared.accent
    : cell;
  out[0] = colour[0];
  out[1] = colour[1];
  out[2] = colour[2];
}

/**
 * Fast inner-loop sampler writing [r,g,b] into `out`. No per-pixel arrays,
 * normalization allocations, regexes or trig calls.
 */
export function evaluatePreparedInto(prepared, px, py, pz, nx, ny, nz, out) {
  const length = Math.hypot(nx, ny, nz) || 1;
  const ax = Math.abs(nx / length);
  const ay = Math.abs(ny / length);
  const az = Math.abs(nz / length);
  const c = prepared.cos;
  const s = prepared.sin;
  const tile = prepared.tileSize;
  if (prepared.triplanar) {
    const wx = ax * ax * ax * ax;
    const wy = ay * ay * ay * ay;
    const wz = az * az * az * az;
    const total = wx + wy + wz || 1;
    const temp = [0, 0, 0];
    let r = 0;
    let g = 0;
    let b = 0;
    // X projects (z,y); Y projects (x,z); Z projects (x,y) — the same
    // projectionUV axis rules as the shader and evaluateMaterial.
    patternInto(prepared, (pz * c - py * s) / tile, (pz * s + py * c) / tile, temp);
    r += temp[0] * wx; g += temp[1] * wx; b += temp[2] * wx;
    patternInto(prepared, (px * c - pz * s) / tile, (px * s + pz * c) / tile, temp);
    r += temp[0] * wy; g += temp[1] * wy; b += temp[2] * wy;
    patternInto(prepared, (px * c - py * s) / tile, (px * s + py * c) / tile, temp);
    r += temp[0] * wz; g += temp[1] * wz; b += temp[2] * wz;
    out[0] = r / total;
    out[1] = g / total;
    out[2] = b / total;
    return out;
  }
  let u;
  let v;
  if (ay >= ax && ay >= az) {
    u = px * c - pz * s;
    v = px * s + pz * c;
  } else if (az >= ax) {
    u = px * c - py * s;
    v = px * s + py * c;
  } else {
    u = pz * c - py * s;
    v = pz * s + py * c;
  }
  patternInto(prepared, u / tile, v / tile, out);
  return out;
}

/** Evaluate one material sample. `normal` need not be normalized. */
export function evaluateMaterial(material, position, normal, options = {}) {
  const out = [0, 0, 0];
  evaluatePreparedInto(
    options.prepared || prepareMaterial(material),
    position[0], position[1], position[2],
    normal[0], normal[1], normal[2],
    out,
  );
  return out;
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
