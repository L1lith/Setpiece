// Property model, inheritance, and the cascade.
//
// Ordering follows CSS 2.1 + SVG 1.1 exactly, lowest priority first:
//   inherited value -> presentation attribute -> author rule (specificity,
//   then document order) -> inline style. `!important` inverts the style
//   attribute for the same origin, which is what the spec requires and what
//   Inkscape-written stylesheets rely on when they override the attribute.
//
// Values are kept as strings and parsed by the consumer, except for the few
// that later stages need numerically (font-size, opacity). That mirrors how
// Inkscape's own SPStyle works and keeps the cascade cheap.

import { parseDeclarations, expandShorthand, createStyleIndex, compareSpecificity } from './css.js';
import { parsePaint, parseColor } from './colors.js';
import { parseLength, resolveLength, parseNumber } from './units.js';

export const INITIAL = {
  fill: 'black',
  'fill-rule': 'nonzero',
  'fill-opacity': '1',
  stroke: 'none',
  'stroke-width': '1',
  'stroke-linecap': 'butt',
  'stroke-linejoin': 'miter',
  'stroke-miterlimit': '4',
  'stroke-dasharray': 'none',
  'stroke-dashoffset': '0',
  'stroke-opacity': '1',
  'paint-order': 'normal',
  opacity: '1',
  color: 'black',
  'clip-path': 'none',
  'clip-rule': 'nonzero',
  mask: 'none',
  filter: 'none',
  'marker-start': 'none',
  'marker-mid': 'none',
  'marker-end': 'none',
  display: 'inline',
  visibility: 'visible',
  overflow: 'hidden',
  'mix-blend-mode': 'normal',
  isolation: 'auto',
  'stop-color': 'black',
  'stop-opacity': '1',
  'flood-color': 'black',
  'flood-opacity': '1',
  'lighting-color': 'white',
  'color-interpolation': 'srgb',
  'color-interpolation-filters': 'linearrgb',
  'shape-rendering': 'auto',
  'image-rendering': 'auto',
  'text-rendering': 'auto',
  'font-family': 'sans-serif',
  'font-size': '16px',
  'font-weight': 'normal',
  'font-style': 'normal',
  'font-stretch': 'normal',
  'font-variant': 'normal',
  'text-anchor': 'start',
  'letter-spacing': 'normal',
  'word-spacing': 'normal',
  'dominant-baseline': 'auto',
  'alignment-baseline': 'auto',
  'baseline-shift': 'baseline',
  'writing-mode': 'lr-tb',
  direction: 'ltr',
  'vector-effect': 'none',
  'enable-background': 'accumulate',
  'inline-size': '0',
  'shape-inside': 'none',
};

export const INHERITED = new Set([
  'fill', 'fill-rule', 'fill-opacity',
  'stroke', 'stroke-width', 'stroke-linecap', 'stroke-linejoin',
  'stroke-miterlimit', 'stroke-dasharray', 'stroke-dashoffset', 'stroke-opacity',
  'paint-order', 'marker-start', 'marker-mid', 'marker-end',
  'color', 'clip-rule', 'visibility',
  'color-interpolation', 'color-interpolation-filters',
  'shape-rendering', 'image-rendering', 'text-rendering',
  'font-family', 'font-size', 'font-weight', 'font-style', 'font-stretch',
  'font-variant', 'text-anchor', 'letter-spacing', 'word-spacing',
  'dominant-baseline', 'alignment-baseline', 'baseline-shift',
  'writing-mode', 'direction', 'cursor',
]);

// Properties that are only meaningful as presentation attributes and must
// never be inherited silently from an unrelated ancestor.
const NON_INHERITED_OVERRIDE = new Set(['display']);

const MEDIUM = 16; // CSS `medium` font size in px

/** Presentation attributes we read off elements, by property name. */
const PRESENTATION = new Set(Object.keys(INITIAL).filter((k) => k in INITIAL));

/**
 * Build a resolver bound to a document: its stylesheets and id map.
 * @param {object} doc
 */
export function createStyleResolver(doc) {
  const styleText = doc.styleSheets.join('\n');
  const index = createStyleIndex(styleText);
  const cache = new Map();

  /**
   * @param {object} node parsed XML element
   * @param {object} ancestors array of ancestor elements (root first)
   * @param {object} parentStyle resolved parent style
   * @param {object} ctx { viewportWidth, viewportHeight, rootFontSize }
   */
  function resolve(node, ancestors, parentStyle, ctx) {
    const candidates = [];

    // 1. Presentation attributes (specificity 0, before author rules).
    for (const key in node.attrs) {
      const local = key.indexOf(':') === -1 ? key : key.slice(key.indexOf(':') + 1);
      if (!PRESENTATION.has(local)) continue;
      candidates.push({ prop: local, value: node.attrs[key], important: false, rank: 0, spec: [0, 0, 0], order: 0 });
    }

    // 2. Author stylesheet rules.
    const matched = index.match(node, ancestors);
    matched.forEach((decl, i) => {
      candidates.push({ prop: decl[0], value: decl[1], important: decl[2], rank: 1, spec: [0, 1, 0], order: i });
    });

    // 3. Inline style.
    const inline = parseDeclarations(node.attrs.style);
    inline.forEach((decl, i) => {
      candidates.push({ prop: decl[0], value: decl[1], important: decl[2], rank: 2, spec: [0, 0, 0], order: i });
    });

    // Expand shorthands, then sort by priority.
    const expanded = [];
    for (const c of candidates) {
      for (const [prop, value] of expandShorthand(c.prop, c.value)) {
        expanded.push({ ...c, prop, value });
      }
    }
    expanded.sort((a, b) => {
      const ai = a.important ? 1 : 0;
      const bi = b.important ? 1 : 0;
      if (ai !== bi) return ai - bi;
      if (a.rank !== b.rank) return a.rank - b.rank;
      const spec = compareSpecificity(a.spec, b.spec);
      if (spec !== 0) return spec;
      return a.order - b.order;
    });

    const style = Object.create(null);
    // Start from inherited or initial values.
    for (const key in INITIAL) {
      if (INHERITED.has(key) && parentStyle && parentStyle[key] !== undefined) {
        style[key] = parentStyle[key];
      } else {
        style[key] = INITIAL[key];
      }
    }
    for (const c of expanded) style[c.prop] = c.value;

    // --- numeric resolution -------------------------------------------------
    const parentFontSize = parentStyle ? parentStyle.fontSize : MEDIUM;
    const fontSizeLength = parseLength(style['font-size']);
    let fontSize = MEDIUM;
    if (fontSizeLength) {
      if (fontSizeLength.unit === '%') fontSize = (parentFontSize * fontSizeLength.value) / 100;
      else if (fontSizeLength.unit === 'em') fontSize = parentFontSize * fontSizeLength.value;
      else if (fontSizeLength.unit === 'ex') fontSize = parentFontSize * 0.5 * fontSizeLength.value;
      else fontSize = resolveLength(fontSizeLength, { fontSize: parentFontSize, percentBasis: MEDIUM });
    }
    if (!Number.isFinite(fontSize) || fontSize <= 0) fontSize = parentFontSize;
    style.fontSize = fontSize;
    style.ex = fontSize * 0.5;

    // `color` feeds currentColor, and is itself inheritable.
    const colorValue = style.color;
    const resolvedColor = parseColor(colorValue, {
      currentColor: parentStyle ? parentStyle.colorRGBA : null,
    }) || [0, 0, 0, 1];
    style.colorRGBA = resolvedColor;

    style.fillOpacity = clampUnit(parseNumber(style['fill-opacity'], 1));
    style.strokeOpacity = clampUnit(parseNumber(style['stroke-opacity'], 1));
    style.opacity = clampUnit(parseNumber(style.opacity, 1));
    style.strokeWidth = resolveLength(parseLength(style['stroke-width']), {
      fontSize,
      ex: style.ex,
      percentBasis: ctx.viewportWidth,
    }, 1);

    // Parsed paints (fill/stroke) with currentColor substituted.
    const paintCtx = { currentColor: resolvedColor };
    style.fillPaint = parsePaint(style.fill, paintCtx);
    style.strokePaint = parsePaint(style.stroke, paintCtx);
    style.stopColor = parseColor(style['stop-color'], paintCtx) || [0, 0, 0, 1];
    style.floodColor = parseColor(style['flood-color'], paintCtx) || [0, 0, 0, 1];
    style.lightingColor = parseColor(style['lighting-color'], paintCtx) || [1, 1, 1, 1];
    style.stopOpacity = clampUnit(parseNumber(style['stop-opacity'], 1));
    style.floodOpacity = clampUnit(parseNumber(style['flood-opacity'], 1));
    style.paintOrder = parsePaintOrder(style['paint-order']);
    style.dashArray = parseDashArray(style['stroke-dasharray']);
    style.dashOffset = resolveLength(parseLength(style['stroke-dashoffset']), { fontSize }, 0);
    style.letterSpacing = style['letter-spacing'] === 'normal'
      ? 0
      : resolveLength(parseLength(style['letter-spacing']), { fontSize }, 0);
    style.wordSpacing = style['word-spacing'] === 'normal'
      ? 0
      : resolveLength(parseLength(style['word-spacing']), { fontSize }, 0);
    style.fontFamilies = parseFontFamilies(style['font-family']);
    style.fontWeight = normalizeFontWeight(style['font-weight'], parentStyle);
    style.displayed = style.display !== 'none';
    style.visible = style.visibility !== 'hidden' && style.visibility !== 'collapse';
    style.shouldInherit = true;
    return style;
  }

  return { resolve, match: index.match, rules: index.rules, cache };
}

const clampUnit = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

function parsePaintOrder(text) {
  const s = String(text || 'normal').trim().toLowerCase();
  if (s === 'normal') return ['fill', 'stroke', 'markers'];
  const order = s.split(/\s+/).filter((p) => p === 'fill' || p === 'stroke' || p === 'markers');
  for (const p of ['fill', 'stroke', 'markers']) if (!order.includes(p)) order.push(p);
  return order;
}

function parseDashArray(text) {
  const s = String(text || 'none').trim();
  if (!s || s === 'none') return null;
  const parts = s.split(/[\s,]+/).map((p) => parseLength(p)).filter(Boolean);
  if (!parts.length) return null;
  const values = parts.map((p) => resolveLength(p, { percentBasis: 1 }, 0));
  if (values.some((v) => v < 0)) return null;
  if (values.every((v) => v === 0)) return null;
  // Odd-length lists repeat once, per SVG.
  return values.length % 2 === 1 ? values.concat(values) : values;
}

function parseFontFamilies(text) {
  if (!text) return ['sans-serif'];
  const out = [];
  let current = '';
  let quote = 0;
  for (const c of String(text)) {
    if (quote) {
      if (c === quote) quote = 0;
      else current += c;
      continue;
    }
    if (c === '"' || c === "'") { quote = c; continue; }
    if (c === ',') { if (current.trim()) out.push(current.trim()); current = ''; continue; }
    current += c;
  }
  if (current.trim()) out.push(current.trim());
  return out.length ? out : ['sans-serif'];
}

function normalizeFontWeight(value, parentStyle) {
  const s = String(value || 'normal').trim().toLowerCase();
  if (s === 'normal') return 400;
  if (s === 'bold') return 700;
  if (s === 'bolder') return Math.min(900, (parentStyle ? parentStyle.fontWeight : 400) + 300);
  if (s === 'lighter') return Math.max(100, (parentStyle ? parentStyle.fontWeight : 400) - 300);
  const n = Number.parseFloat(s);
  return Number.isFinite(n) ? n : 400;
}

/** Resolve `url(#id)` references against the document's id map. */
export function paintTarget(paint, idMap) {
  if (!paint || paint.type !== 'url') return null;
  return idMap.get(paint.id) || null;
}
