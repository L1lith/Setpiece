// 2D affine transforms as [a, b, c, d, e, f].
//
// (x, y) -> (a*x + c*y + e, b*x + d*y + f)
// This is the SVG/Cairo argument order, so parsed `matrix(a b c d e f)` and
// every transform attribute map through unchanged.

export const IDENTITY = Object.freeze([1, 0, 0, 1, 0, 0]);

export function identity() { return [1, 0, 0, 1, 0, 0]; }

/** outer ∘ inner: the point is transformed by `inner` first, then `outer`. */
export function multiply(outer, inner) {
  const [a1, b1, c1, d1, e1, f1] = outer;
  const [a2, b2, c2, d2, e2, f2] = inner;
  return [
    a1 * a2 + c1 * b2,
    b1 * a2 + d1 * b2,
    a1 * c2 + c1 * d2,
    b1 * c2 + d1 * d2,
    a1 * e2 + c1 * f2 + e1,
    b1 * e2 + d1 * f2 + f1,
  ];
}

export const translate = (tx, ty = 0) => [1, 0, 0, 1, tx, ty];
export const scale = (sx, sy = sx) => [sx, 0, 0, sy, 0, 0];

export function rotate(degrees, cx = 0, cy = 0) {
  const rad = (degrees * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const m = [cos, sin, -sin, cos, 0, 0];
  if (cx === 0 && cy === 0) return m;
  return multiply(multiply(translate(cx, cy), m), translate(-cx, -cy));
}

export const skewX = (degrees) => [1, 0, Math.tan((degrees * Math.PI) / 180), 1, 0, 0];
export const skewY = (degrees) => [1, Math.tan((degrees * Math.PI) / 180), 0, 1, 0, 0];

export function apply(m, x, y) {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

/** Transform a direction: ignores translation. */
export function applyVector(m, x, y) {
  return [m[0] * x + m[2] * y, m[1] * x + m[3] * y];
}

export function determinant(m) {
  return m[0] * m[3] - m[1] * m[2];
}

export function invert(m) {
  const det = determinant(m);
  if (det === 0 || !Number.isFinite(det)) return null;
  const inv = 1 / det;
  return [
    m[3] * inv,
    -m[1] * inv,
    -m[2] * inv,
    m[0] * inv,
    (m[2] * m[5] - m[3] * m[4]) * inv,
    (m[1] * m[4] - m[0] * m[5]) * inv,
  ];
}

export const isIdentity = (m) =>
  m[0] === 1 && m[1] === 0 && m[2] === 0 && m[3] === 1 && m[4] === 0 && m[5] === 0;

/** Geometric mean scale, used for flattening tolerance and stroke width. */
export function averageScale(m) {
  const sx = Math.hypot(m[0], m[1]);
  const sy = Math.hypot(m[2], m[3]);
  return Math.sqrt(Math.abs(sx * sy)) || 1;
}

/** Largest singular value: the worst-case stretch applied to a unit circle. */
export function maxScale(m) {
  const [a, b, c, d] = m;
  const sum = a * a + b * b + c * c + d * d;
  const det = a * d - b * c;
  const disc = Math.max(0, sum * sum - 4 * det * det);
  return Math.sqrt((sum + Math.sqrt(disc)) / 2);
}

const TRANSFORM_RE = /([a-zA-Z]+)\s*\(([^)]*)\)/g;

/**
 * Parse an SVG `transform` list. Unknown functions are skipped, which matches
 * how renderers treat unsupported transforms (they are not fatal).
 */
export function parseTransform(text) {
  if (!text) return identity();
  let m = identity();
  const re = new RegExp(TRANSFORM_RE.source, 'g');
  let match;
  while ((match = re.exec(text)) !== null) {
    const fn = match[1];
    const args = String(match[2]).trim().split(/[\s,]+/).filter(Boolean).map(Number);
    const nums = args.filter((v) => Number.isFinite(v));
    let t = null;
    switch (fn) {
      case 'matrix':
        if (nums.length >= 6) t = nums.slice(0, 6);
        break;
      case 'translate':
        if (nums.length >= 1) t = translate(nums[0], nums[1] ?? 0);
        break;
      case 'scale':
        if (nums.length >= 1) t = scale(nums[0], nums[1] ?? nums[0]);
        break;
      case 'rotate':
        if (nums.length >= 1) t = rotate(nums[0], nums[1] ?? 0, nums[2] ?? 0);
        break;
      case 'skewX':
        if (nums.length >= 1) t = skewX(nums[0]);
        break;
      case 'skewY':
        if (nums.length >= 1) t = skewY(nums[0]);
        break;
      default:
        break;
    }
    if (t) m = multiply(m, t);
  }
  return m;
}
