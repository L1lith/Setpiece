// CSS/SVG length and percentage resolution.
//
// CSS absolute units are fixed against the 96dpi reference pixel that SVG
// uses. `em`/`ex` resolve against the element's font size, and `%` against
// whatever basis the calling property defines (viewport width for horizontal
// lengths, diagonal/sqrt(2) for radial values in SVG 1.1).

export const UNITS_PER_PX = {
  '': 1,
  px: 1,
  in: 96,
  cm: 96 / 2.54,
  mm: 96 / 25.4,
  q: 96 / 101.6,
  pt: 4 / 3,
  pc: 16,
};

const NUMBER = String.raw`[+-]?(?:\d*\.\d+|\d+\.?)(?:[eE][+-]?\d+)?`;
const LENGTH_RE = new RegExp(`^\\s*(${NUMBER})\\s*([a-zA-Z%]*)\\s*$`);
const NUMBER_RE = new RegExp(`^\\s*(${NUMBER})\\s*$`);

/**
 * @typedef {object} Length
 * @property {number} value
 * @property {string} unit  '' for unitless/px, 'em', 'ex', 'rem', '%', or an absolute unit
 */

/** @returns {Length|null} */
export function parseLength(text) {
  if (text == null) return null;
  const s = String(text).trim();
  if (!s || s === 'none' || s === 'auto') return null;
  const m = LENGTH_RE.exec(s);
  if (!m) return null;
  return { value: Number.parseFloat(m[1]), unit: m[2].toLowerCase() };
}

/** Bare number, rejecting percentages and unit suffixes. */
export function parseNumber(text, fallback = 0) {
  if (text == null) return fallback;
  const m = NUMBER_RE.exec(String(text));
  return m ? Number.parseFloat(m[1]) : fallback;
}

/** Parse a whitespace/comma separated number list. */
export function parseNumberList(text) {
  if (text == null) return [];
  const out = [];
  const re = new RegExp(NUMBER, 'g');
  let m;
  const s = String(text);
  while ((m = re.exec(s)) !== null) out.push(Number.parseFloat(m[0]));
  return out;
}

/**
 * Resolve a length to user units.
 * @param {Length|null|undefined} length
 * @param {object} ctx
 * @param {number} [ctx.fontSize] resolved font-size in user units
 * @param {number} [ctx.rootFontSize]
 * @param {number} [ctx.ex] x-height estimate in user units
 * @param {number} [ctx.percentBasis] user units for 100%
 * @param {number} [fallback]
 */
export function resolveLength(length, ctx = {}, fallback = 0) {
  if (!length) return fallback;
  const { value, unit } = length;
  if (unit === '%') {
    const basis = ctx.percentBasis;
    return basis == null ? fallback : (value / 100) * basis;
  }
  if (unit === 'em' || unit === 'rem') {
    const base = unit === 'em'
      ? (ctx.fontSize ?? 16)
      : (ctx.rootFontSize ?? ctx.fontSize ?? 16);
    return value * base;
  }
  if (unit === 'ex') return value * (ctx.ex ?? (ctx.fontSize ?? 16) * 0.5);
  const factor = UNITS_PER_PX[unit];
  if (factor === undefined) return value;
  return value * factor;
}

/** Convenience: parse then resolve. */
export function lengthPx(text, ctx = {}, fallback = 0) {
  const l = parseLength(text);
  return l ? resolveLength(l, ctx, fallback) : fallback;
}

/** True when the text is a percentage length. */
export function isPercent(text) {
  const l = parseLength(text);
  return !!l && l.unit === '%';
}
