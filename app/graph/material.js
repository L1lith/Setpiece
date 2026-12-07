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
