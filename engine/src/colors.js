// Colour parsing: CSS named colours, hex, rgb()/hsl(), and Inkscape's
// icc-color() extension.
//
// Colours stay in non-linear sRGB (0..1) because that is the space Cairo and
// therefore Inkscape composite in by default. Converting to linear light here
// would produce plausible-looking but non-matching alpha blends.

const NAMED = (() => {
  // name: hex, kept compact; parsed once at module load.
  const table = {};
  const data = 'aliceblue:f0f8ff,antiquewhite:faebd7,aqua:00ffff,aquamarine:7fffd4,azure:f0ffff,' +
    'beige:f5f5dc,bisque:ffe4c4,black:000000,blanchedalmond:ffebcd,blue:0000ff,' +
    'blueviolet:8a2be2,brown:a52a2a,burlywood:deb887,cadetblue:5f9ea0,chartreuse:7fff00,' +
    'chocolate:d2691e,coral:ff7f50,cornflowerblue:6495ed,cornsilk:fff8dc,crimson:dc143c,' +
    'cyan:00ffff,darkblue:00008b,darkcyan:008b8b,darkgoldenrod:b8860b,darkgray:a9a9a9,' +
    'darkgreen:006400,darkgrey:a9a9a9,darkkhaki:bdb76b,darkmagenta:8b008b,' +
    'darkolivegreen:556b2f,darkorange:ff8c00,darkorchid:9932cc,darkred:8b0000,' +
    'darksalmon:e9967a,darkseagreen:8fbc8f,darkslateblue:483d8b,darkslategray:2f4f4f,' +
    'darkslategrey:2f4f4f,darkturquoise:00ced1,darkviolet:9400d3,deeppink:ff1493,' +
    'deepskyblue:00bfff,dimgray:696969,dimgrey:696969,dodgerblue:1e90ff,firebrick:b22222,' +
    'floralwhite:fffaf0,forestgreen:228b22,fuchsia:ff00ff,gainsboro:dcdcdc,' +
    'ghostwhite:f8f8ff,gold:ffd700,goldenrod:daa520,gray:808080,green:008000,' +
    'greenyellow:adff2f,grey:808080,honeydew:f0fff0,hotpink:ff69b4,indianred:cd5c5c,' +
    'indigo:4b0082,ivory:fffff0,khaki:f0e68c,lavender:e6e6fa,lavenderblush:fff0f5,' +
    'lawngreen:7cfc00,lemonchiffon:fffacd,lightblue:add8e6,lightcoral:f08080,' +
    'lightcyan:e0ffff,lightgoldenrodyellow:fafad2,lightgray:d3d3d3,lightgreen:90ee90,' +
    'lightgrey:d3d3d3,lightpink:ffb6c1,lightsalmon:ffa07a,lightseagreen:20b2aa,' +
    'lightskyblue:87cefa,lightslategray:778899,lightslategrey:778899,' +
    'lightsteelblue:b0c4de,lightyellow:ffffe0,lime:00ff00,limegreen:32cd32,linen:faf0e6,' +
    'magenta:ff00ff,maroon:800000,mediumaquamarine:66cdaa,mediumblue:0000cd,' +
    'mediumorchid:ba55d3,mediumpurple:9370db,mediumseagreen:3cb371,' +
    'mediumslateblue:7b68ee,mediumspringgreen:00fa9a,mediumturquoise:48d1cc,' +
    'mediumvioletred:c71585,midnightblue:191970,mintcream:f5fffa,mistyrose:ffe4e1,' +
    'moccasin:ffe4b5,navajowhite:ffdead,navy:000080,oldlace:fdf5e6,olive:808000,' +
    'olivedrab:6b8e23,orange:ffa500,orangered:ff4500,orchid:da70d6,palegoldenrod:eee8aa,' +
    'palegreen:98fb98,paleturquoise:afeeee,palevioletred:db7093,papayawhip:ffefd5,' +
    'peachpuff:ffdab9,peru:cd853f,pink:ffc0cb,plum:dda0dd,powderblue:b0e0e6,' +
    'purple:800080,rebeccapurple:663399,red:ff0000,rosybrown:bc8f8f,royalblue:4169e1,' +
    'saddlebrown:8b4513,salmon:fa8072,sandybrown:f4a460,seagreen:2e8b57,seashell:fff5ee,' +
    'sienna:a0522d,silver:c0c0c0,skyblue:87ceeb,slateblue:6a5acd,slategray:708090,' +
    'slategrey:708090,snow:fffafa,springgreen:00ff7f,steelblue:4682b4,tan:d2b48c,' +
    'teal:008080,thistle:d8bfd8,tomato:ff6347,turquoise:40e0d0,violet:ee82ee,' +
    'wheat:f5deb3,white:ffffff,whitesmoke:f5f5f5,yellow:ffff00,yellowgreen:9acd32';
  for (const entry of data.split(',')) {
    const at = entry.indexOf(':');
    table[entry.slice(0, at)] = entry.slice(at + 1);
  }
  return table;
})();

export const TRANSPARENT = [0, 0, 0, 0];

function hex2(text) {
  return Number.parseInt(text, 16) / 255;
}

function hueToRgb(p, q, t) {
  let tt = t;
  if (tt < 0) tt += 1;
  if (tt > 1) tt -= 1;
  if (tt < 1 / 6) return p + (q - p) * 6 * tt;
  if (tt < 1 / 2) return q;
  if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
  return p;
}

function hslToRgb(h, s, l) {
  const hue = ((h % 360) + 360) % 360 / 360;
  if (s === 0) return [l, l, l];
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  return [hueToRgb(p, q, hue + 1 / 3), hueToRgb(p, q, hue), hueToRgb(p, q, hue - 1 / 3)];
}

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

function parseComponent(text, scale) {
  const s = String(text).trim();
  if (s.endsWith('%')) return clamp01(Number.parseFloat(s) / 100) * scale;
  return clamp01(Number.parseFloat(s) / 255) * scale;
}

function parseAlpha(text) {
  if (text == null) return 1;
  const s = String(text).trim();
  if (!s) return 1;
  if (s.endsWith('%')) return clamp01(Number.parseFloat(s) / 100);
  return clamp01(Number.parseFloat(s));
}

/**
 * CMYK to sRGB through the naive UCR/GCR-free transform. Inkscape writes
 * icc-color() with an embedded or named profile; without profile parsing this
 * is the deterministic approximation, and it is marked as such by the caller.
 */
function cmykToRgb(c, m, y, k) {
  return [
    (1 - clamp01(c)) * (1 - clamp01(k)),
    (1 - clamp01(m)) * (1 - clamp01(k)),
    (1 - clamp01(y)) * (1 - clamp01(k)),
  ];
}

/**
 * Parse a CSS colour value.
 * @param {string} value
 * @param {object} [ctx]
 * @param {number[]} [ctx.currentColor]
 * @returns {number[]|null} [r, g, b, a] in sRGB 0..1, or null if unparseable
 */
export function parseColor(value, ctx = {}) {
  if (value == null) return null;
  const s = String(value).trim().toLowerCase();
  if (!s || s === 'none') return null;
  if (s === 'transparent') return [0, 0, 0, 0];
  if (s === 'currentcolor') return ctx.currentColor ? ctx.currentColor.slice() : [0, 0, 0, 1];

  if (s[0] === '#') {
    const hex = s.slice(1);
    if (hex.length === 3 || hex.length === 4) {
      const r = hex2(hex[0] + hex[0]);
      const g = hex2(hex[1] + hex[1]);
      const b = hex2(hex[2] + hex[2]);
      const a = hex.length === 4 ? hex2(hex[3] + hex[3]) : 1;
      return [r, g, b, a];
    }
    if (hex.length === 6 || hex.length === 8) {
      const r = hex2(hex.slice(0, 2));
      const g = hex2(hex.slice(2, 4));
      const b = hex2(hex.slice(4, 6));
      const a = hex.length === 8 ? hex2(hex.slice(6, 8)) : 1;
      return [r, g, b, a];
    }
    return null;
  }

  const named = NAMED[s];
  if (named) return [hex2(named.slice(0, 2)), hex2(named.slice(2, 4)), hex2(named.slice(4, 6)), 1];

  const fn = /^([a-z-]+)\(([^)]*)\)$/.exec(s);
  if (!fn) return null;
  const name = fn[1];
  // Split on commas or CSS Color 4 whitespace, allowing an alpha after '/'.
  const raw = fn[2].trim();
  const slash = raw.indexOf('/');
  const head = slash === -1 ? raw : raw.slice(0, slash);
  const tail = slash === -1 ? null : raw.slice(slash + 1);
  const parts = head.split(/[\s,]+/).filter(Boolean);

  if (name === 'rgb' || name === 'rgba') {
    if (parts.length < 3) return null;
    const r = parseComponent(parts[0], 1);
    const g = parseComponent(parts[1], 1);
    const b = parseComponent(parts[2], 1);
    const a = tail != null ? parseAlpha(tail) : parts.length > 3 ? parseAlpha(parts[3]) : 1;
    return [r, g, b, a];
  }
  if (name === 'hsl' || name === 'hsla') {
    if (parts.length < 3) return null;
    const h = Number.parseFloat(parts[0]);
    const sat = clamp01(Number.parseFloat(parts[1]) / 100);
    const lig = clamp01(Number.parseFloat(parts[2]) / 100);
    const a = tail != null ? parseAlpha(tail) : parts.length > 3 ? parseAlpha(parts[3]) : 1;
    const [r, g, b] = hslToRgb(Number.isFinite(h) ? h : 0, sat, lig);
    return [r, g, b, a];
  }
  if (name === 'icc-color' || name === 'icc-named-color') {
    // icc-color(profile, c, m, y, k) - drop the profile name, keep channels.
    const nums = parts.map(Number.parseFloat).filter((v) => Number.isFinite(v));
    const channels = parts.slice(1).map(Number.parseFloat).filter((v) => Number.isFinite(v));
    if (name === 'icc-color' && channels.length >= 4) {
      const [r, g, b] = cmykToRgb(channels[0], channels[1], channels[2], channels[3]);
      return [r, g, b, 1];
    }
    if (channels.length >= 3) {
      // sRGB / RGB IOCA profiles store 0..1 floats already.
      return [clamp01(channels[0]), clamp01(channels[1]), clamp01(channels[2]), 1];
    }
    if (nums.length >= 3) return [clamp01(nums[0]), clamp01(nums[1]), clamp01(nums[2]), 1];
    return null;
  }
  return null;
}

/** Serialise [r,g,b,a] back to #rrggbb for diagnostics. */
export function colorToHex(color) {
  if (!color) return 'none';
  const hex = (v) => Math.round(clamp01(v) * 255).toString(16).padStart(2, '0');
  return `#${hex(color[0])}${hex(color[1])}${hex(color[2])}`;
}

/**
 * Parse a paint value into a paint reference.
 * @returns {{type:'none'}|{type:'color', color:number[]}|{type:'context-fill'}|{type:'context-stroke'}|{type:'url', id:string, fallback:number[]|null}}
 */
export function parsePaint(value, ctx = {}) {
  if (value == null) return { type: 'none' };
  const s = String(value).trim();
  if (!s || s === 'none') return { type: 'none' };
  if (s === 'context-fill') return { type: 'context-fill' };
  if (s === 'context-stroke') return { type: 'context-stroke' };

  const urlMatch = /^url\(\s*(['"]?)([^)'"]+)\1\s*\)\s*(.*)$/.exec(s);
  if (urlMatch) {
    const ref = urlMatch[2].trim();
    const hash = ref.indexOf('#');
    const id = hash === -1 ? ref : ref.slice(hash + 1);
    const fallback = urlMatch[3] ? parseColor(urlMatch[3], ctx) : null;
    return { type: 'url', id, fallback };
  }
  const color = parseColor(s, ctx);
  if (color) return { type: 'color', color };
  // Inkscape sometimes emits just a bare profile reference; treat as black.
  return { type: 'color', color: [0, 0, 0, 1] };
}
