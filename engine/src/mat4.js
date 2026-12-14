// 4x4 matrices, column-major, matching the 2x3 convention in matrix.js.
//
// matrix.js stores [a, b, c, d, e, f] meaning x' = a*x + c*y + e, i.e. columns
// (a,b), (c,d), (e,f). A 4x4 here is the same layout extended: m[0..3] is the
// first column, m[12..15] the translation. `lift` bridges the two so the
// existing 2D tree keeps working untouched.
//
// View space is +X right, +Y up, +Z forward. Cameras and projections assume
// that; it makes near-plane clipping a single comparison (z > near) instead of
// a sign convention to remember.

export function identity() {
  return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
}

export function multiply(a, b) {
  const out = new Array(16);
  for (let col = 0; col < 4; col++) {
    for (let row = 0; row < 4; row++) {
      out[col * 4 + row] =
        a[row] * b[col * 4] +
        a[4 + row] * b[col * 4 + 1] +
        a[8 + row] * b[col * 4 + 2] +
        a[12 + row] * b[col * 4 + 3];
    }
  }
  return out;
}

/** Lift a 2x3 affine transform into the z = 0 plane. */
export function lift(m) {
  return [m[0], m[1], 0, 0, m[2], m[3], 0, 0, 0, 0, 1, 0, m[4], m[5], 0, 1];
}

export function translate(x, y, z = 0) {
  return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1];
}

export function scale(x, y = x, z = 1) {
  return [x, 0, 0, 0, 0, y, 0, 0, 0, 0, z, 0, 0, 0, 0, 1];
}

export function rotateX(deg) {
  const r = (deg * Math.PI) / 180;
  const c = Math.cos(r);
  const s = Math.sin(r);
  return [1, 0, 0, 0, 0, c, s, 0, 0, -s, c, 0, 0, 0, 0, 1];
}

export function rotateY(deg) {
  const r = (deg * Math.PI) / 180;
  const c = Math.cos(r);
  const s = Math.sin(r);
  return [c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, 0, 0, 0, 1];
}

export function rotateZ(deg) {
  const r = (deg * Math.PI) / 180;
  const c = Math.cos(r);
  const s = Math.sin(r);
  return [c, s, 0, 0, -s, c, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
}

/** Transform a point (assumed w = 1) and return [x, y, z, w]. */
export function transform(m, x, y, z = 0) {
  return [
    m[0] * x + m[4] * y + m[8] * z + m[12],
    m[1] * x + m[5] * y + m[9] * z + m[13],
    m[2] * x + m[6] * y + m[10] * z + m[14],
    m[3] * x + m[7] * y + m[11] * z + m[15],
  ];
}

export function transformPoint(m, x, y, z = 0) {
  const p = transform(m, x, y, z);
  return [p[0], p[1], p[2]];
}

/** Cross product, used by lookAt. */
function cross(a, b) {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function normalize(v) {
  const len = Math.hypot(v[0], v[1], v[2]);
  return len < 1e-12 ? [0, 0, 0] : [v[0] / len, v[1] / len, v[2] / len];
}

function sub(a, b) {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function dot(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

/**
 * World -> view, looking from `eye` at `target`.
 * View space has +Z forward, so the camera's forward vector is row 3.
 */
export function lookAt(eye, target, up = [0, 1, 0]) {
  const z = normalize(sub(target, eye));
  let x = normalize(cross(up, z));
  if (x[0] === 0 && x[1] === 0 && x[2] === 0) {
    // Looking straight along `up`: pick any perpendicular.
    x = normalize(cross([0, 0, 1], z));
  }
  const y = cross(z, x);
  return [
    x[0], y[0], z[0], 0,
    x[1], y[1], z[1], 0,
    x[2], y[2], z[2], 0,
    -dot(x, eye), -dot(y, eye), -dot(z, eye), 1,
  ];
}

/** General inverse via cofactors. Returns null for a singular matrix. */
export function invert(m) {
  const a00 = m[0]; const a01 = m[1]; const a02 = m[2]; const a03 = m[3];
  const a10 = m[4]; const a11 = m[5]; const a12 = m[6]; const a13 = m[7];
  const a20 = m[8]; const a21 = m[9]; const a22 = m[10]; const a23 = m[11];
  const a30 = m[12]; const a31 = m[13]; const a32 = m[14]; const a33 = m[15];
  const b00 = a00 * a11 - a01 * a10;
  const b01 = a00 * a12 - a02 * a10;
  const b02 = a00 * a13 - a03 * a10;
  const b03 = a01 * a12 - a02 * a11;
  const b04 = a01 * a13 - a03 * a11;
  const b05 = a02 * a13 - a03 * a12;
  const b06 = a20 * a31 - a21 * a30;
  const b07 = a20 * a32 - a22 * a30;
  const b08 = a20 * a33 - a23 * a30;
  const b09 = a21 * a32 - a22 * a31;
  const b10 = a21 * a33 - a23 * a31;
  const b11 = a22 * a33 - a23 * a32;
  const det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
  if (!det) return null;
  const inv = 1 / det;
  return [
    (a11 * b11 - a12 * b10 + a13 * b09) * inv,
    (a02 * b10 - a01 * b11 - a03 * b09) * inv,
    (a31 * b05 - a32 * b04 + a33 * b03) * inv,
    (a22 * b04 - a21 * b05 - a23 * b03) * inv,
    (a12 * b08 - a10 * b11 - a13 * b07) * inv,
    (a00 * b11 - a02 * b08 + a03 * b07) * inv,
    (a32 * b02 - a30 * b05 - a33 * b01) * inv,
    (a20 * b05 - a22 * b02 + a23 * b01) * inv,
    (a10 * b10 - a11 * b08 + a13 * b06) * inv,
    (a01 * b08 - a00 * b10 - a03 * b06) * inv,
    (a30 * b04 - a31 * b02 + a33 * b00) * inv,
    (a21 * b02 - a20 * b04 - a23 * b00) * inv,
    (a11 * b07 - a10 * b09 - a12 * b06) * inv,
    (a00 * b09 - a01 * b07 + a02 * b06) * inv,
    (a31 * b01 - a30 * b03 - a32 * b00) * inv,
    (a20 * b03 - a21 * b01 + a22 * b00) * inv,
  ];
}

/**
 * Largest scale factor of the upper-left 3x3, i.e. how many pixels one object
 * unit covers at best. Used to pick flattening tolerances and tile resolution.
 */
export function maxScale(m) {
  const sx = Math.hypot(m[0], m[1], m[2]);
  const sy = Math.hypot(m[4], m[5], m[6]);
  const sz = Math.hypot(m[8], m[9], m[10]);
  return Math.max(sx, sy, sz);
}

/** The 2D affine part of a 4x4, for code that only knows about matrix.js. */
export function to2D(m) {
  return [m[0], m[1], m[4], m[5], m[12], m[13]];
}

/** Decompose T * Rz * Ry * Rx * S into position / Euler degrees / scale. */
export function decompose(matrix) {
  const clamp1 = (value) => (value < -1 ? -1 : value > 1 ? 1 : value);
  const toDeg = (value) => (value * 180) / Math.PI;
  const sx = Math.hypot(matrix[0], matrix[1], matrix[2]) || 1e-9;
  const sy = Math.hypot(matrix[4], matrix[5], matrix[6]) || 1e-9;
  const sz = Math.hypot(matrix[8], matrix[9], matrix[10]) || 1e-9;
  const r00 = matrix[0] / sx;
  const r10 = matrix[1] / sx;
  const r20 = matrix[2] / sx;
  const r11 = matrix[5] / sy;
  const r12 = matrix[9] / sz;
  const r21 = matrix[6] / sy;
  const r22 = matrix[10] / sz;
  const ry = Math.asin(clamp1(-r20));
  let rx;
  let rz;
  if (Math.abs(r20) < 0.9999) {
    rx = Math.atan2(r21, r22);
    rz = Math.atan2(r10, r00);
  } else {
    rx = Math.atan2(-r12, r11);
    rz = 0;
  }
  return {
    position: [matrix[12], matrix[13], matrix[14]],
    rotation: [toDeg(rx), toDeg(ry), toDeg(rz)],
    scale: [sx, sy, sz],
  };
}

export function composeMatrix(position, rotation, scale) {
  const r = multiply(
    rotateZ(rotation[2]),
    multiply(rotateY(rotation[1]), rotateX(rotation[0])),
  );
  return multiply(
    multiply(translate(position[0], position[1], position[2]), r),
    scale4(scale[0], scale[1], scale[2]),
  );
}

// Internal alias avoids shadowing by the exported scale argument.
function scale4(x, y, z) {
  return [x, 0, 0, 0, 0, y, 0, 0, 0, 0, z, 0, 0, 0, 0, 1];
}
