function parseHex(value, fallback) {
  const match = /^#?([0-9a-f]{6})$/i.exec(String(value || '').trim());
  if (!match) return fallback;
  const n = parseInt(match[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function hash2(x, y) {
  let h = Math.imul(x, 374761393) + Math.imul(y, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

function smooth(t) {
  return t * t * (3 - 2 * t);
}

function valueNoise(x, y) {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = smooth(x - ix);
  const fy = smooth(y - iy);
  const a = hash2(ix, iy);
  const b = hash2(ix + 1, iy);
  const c = hash2(ix, iy + 1);
  const d = hash2(ix + 1, iy + 1);
  return (a + (b - a) * fx) * (1 - fy) + (c + (d - c) * fx) * fy;
}

function fbm(x, y, detail) {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  let freq = 1;
  for (let i = 0; i < detail; i++) {
    sum += valueNoise(x * freq, y * freq) * amp;
    norm += amp;
    amp *= 0.5;
    freq *= 2;
  }
  return norm ? sum / norm : 0;
}

/**
 * CPU reference for the starter Perlin material. The editor preview and the
 * synchronous rendered-mode fallback share this so a plane never flashes flat
 * while the Rete bundle is still loading.
 */
export function createMaterialRaster(width, height, {
  scale = 6,
  detail = 4,
  dark = [18, 35, 63],
  light = [159, 199, 255],
} = {}) {
  const data = new Uint8ClampedArray(width * height * 4);
  const steps = Math.max(1, Math.min(8, Math.round(Number(detail) || 4)));
  const frequency = Math.max(1, Number(scale) || 6);
  const a = parseHex(dark, [18, 35, 63]);
  const b = parseHex(light, [159, 199, 255]);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const n = fbm((x / width) * frequency, (y / height) * frequency, steps);
      const t = Math.max(0, Math.min(1, (n - 0.3) / 0.5));
      const i = (y * width + x) * 4;
      data[i] = Math.round(a[0] + (b[0] - a[0]) * t);
      data[i + 1] = Math.round(a[1] + (b[1] - a[1]) * t);
      data[i + 2] = Math.round(a[2] + (b[2] - a[2]) * t);
      data[i + 3] = 255;
    }
  }
  return data;
}

/** Parse #rgb/#rrggbb; returns a clamped [r,g,b] triple. */
export function hexToRgb(value, fallback = [0, 0, 0]) {
  const match = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(value || '').trim());
  if (!match) return fallback.slice();
  let digits = match[1];
  if (digits.length === 3) digits = digits.split('').map((c) => c + c).join('');
  const n = parseInt(digits, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function rgbToHex(rgb) {
  return `#${rgb.slice(0, 3).map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('')}`;
}

export function mixRgb(a, b, t) {
  const amount = Math.max(0, Math.min(1, Number(t) || 0));
  return a.map((v, i) => v + (b[i] - v) * amount);
}

export function rgbToHsv(rgb) {
  const r = rgb[0] / 255;
  const g = rgb[1] / 255;
  const b = rgb[2] / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const delta = max - min;
  let h = 0;
  if (delta) {
    if (max === r) h = ((g - b) / delta) % 6;
    else if (max === g) h = (b - r) / delta + 2;
    else h = (r - g) / delta + 4;
  }
  h = (h * 60 + 360) % 360;
  return { h, s: max ? delta / max : 0, v: max };
}

export function hsvToRgb(h, s, v) {
  const hue = ((Number(h) || 0) % 360 + 360) % 360;
  const sat = Math.max(0, Math.min(1, Number(s) || 0));
  const val = Math.max(0, Math.min(1, Number(v) || 0));
  const c = val * sat;
  const x = c * (1 - Math.abs((hue / 60) % 2 - 1));
  const m = val - c;
  let rgb = [0, 0, 0];
  if (hue < 60) rgb = [c, x, 0];
  else if (hue < 120) rgb = [x, c, 0];
  else if (hue < 180) rgb = [0, c, x];
  else if (hue < 240) rgb = [0, x, c];
  else if (hue < 300) rgb = [x, 0, c];
  else rgb = [c, 0, x];
  return rgb.map((value) => Math.round((value + m) * 255));
}

export function samplePerlin(x, y, scale = 6, detail = 4) {
  return fbm(x * scale, y * scale, Math.max(1, Math.min(8, Math.round(detail))));
}

export function sampleVoronoi(x, y, scale = 6) {
  const px = x * scale;
  const py = y * scale;
  const ix = Math.floor(px);
  const iy = Math.floor(py);
  let nearest = 1;
  for (let oy = -1; oy <= 1; oy++) {
    for (let ox = -1; ox <= 1; ox++) {
      const cx = ix + ox;
      const cy = iy + oy;
      const fx = cx + hash2(cx, cy);
      const fy = cy + hash2(cx + 19, cy - 37);
      nearest = Math.min(nearest, Math.hypot(px - fx, py - fy));
    }
  }
  return Math.min(1, nearest);
}

function hashCoords(coords, seed) {
  let h = (seed | 0) ^ 0x9e3779b9;
  for (const value of coords) {
    h = Math.imul(h ^ (value | 0), 374761393);
    h = Math.imul(h ^ (h >>> 13), 1274126177);
  }
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

/** Value-noise FBM in 1-4 dimensions; coords is an array of scalars. */
export function samplePerlinN(coords, scale = 6, detail = 4, seed = 0) {
  const dimensions = Math.max(1, Math.min(4, coords.length));
  const points = coords.slice(0, dimensions).map((value) => (Number(value) || 0) * scale);
  let sum = 0;
  let amplitude = 0.5;
  let norm = 0;
  let frequency = 1;
  for (let octave = 0; octave < detail; octave++) {
    const scaled = points.map((value) => value * frequency);
    const floors = scaled.map((value) => Math.floor(value));
    const fractions = scaled.map((value, index) => smooth(value - floors[index]));
    const corners = 1 << dimensions;
    let values = [];
    for (let corner = 0; corner < corners; corner++) {
      const cell = floors.map((value, index) => value + ((corner >> index) & 1));
      values.push(hashCoords(cell, seed + octave * 131));
    }
    for (let dimension = 0; dimension < dimensions; dimension++) {
      const t = fractions[dimension];
      const next = [];
      for (let i = 0; i < values.length; i += 2) {
        next.push(values[i] * (1 - t) + values[i + 1] * t);
      }
      values = next;
    }
    sum += values[0] * amplitude;
    norm += amplitude;
    amplitude *= 0.5;
    frequency *= 2;
  }
  return norm ? sum / norm : 0;
}

export function sampleVoronoiEdge(x, y, scale = 6, time = 0, phase = 0, warp = 0.28, speed = 1, driftX = 0, driftY = 0) {
  const t = time * speed + phase;
  const warpX = (samplePerlin(x * 3.1 + t * 0.19 + phase * 5.3, y * 3.1 - t * 0.07, 3.2, 3) - 0.5) * warp
    + Math.sin(y * 18 + t * 0.9) * 0.018;
  const warpY = (samplePerlin(x * 2.7 - t * 0.15 + 7.1 + phase * 2.9, y * 2.7 + t * 0.11, 3.2, 3) - 0.5) * warp
    + Math.cos(x * 15 - t * 0.75 + phase) * 0.018;
  const px = (x + warpX + time * driftX) * scale;
  const py = (y + warpY + time * driftY) * scale;
  const ix = Math.floor(px);
  const iy = Math.floor(py);
  let first = Infinity;
  let second = Infinity;
  for (let oy = -1; oy <= 1; oy++) {
    for (let ox = -1; ox <= 1; ox++) {
      const cx = ix + ox;
      const cy = iy + oy;
      const fx = cx + hash2(cx, cy);
      const fy = cy + hash2(cx + 19, cy - 37);
      const distance = Math.hypot(px - fx, py - fy);
      if (distance < first) {
        second = first;
        first = distance;
      } else if (distance < second) {
        second = distance;
      }
    }
  }
  const border = Math.max(0, Math.min(1, (second - first) / 0.16));
  return 1 - border * border * (3 - 2 * border);
}
