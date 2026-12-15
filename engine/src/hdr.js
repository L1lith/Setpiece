// Radiance RGBE (.hdr) decoding and equirectangular environment helpers.
//
// HDRI support stays dependency-free: a world HDRI is an equirectangular float
// RGB image, parsed from Radiance RGBE or decoded from an LDR bitmap by the
// browser. The same environment feeds the cached rendered-mode sky, the
// spherical-harmonic ambient irradiance used by lighting, and the material
// graph's Environment node. Keeping the math here means the editor, export and
// tests all agree about direction mapping and energy.

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function readLine(bytes, offset) {
  let end = offset;
  while (end < bytes.length && bytes[end] !== 10) end += 1;
  let line = '';
  for (let index = offset; index < end; index++) {
    if (bytes[index] !== 13) line += String.fromCharCode(bytes[index]);
  }
  return { line, next: end + 1 };
}

/** True when the bytes carry a Radiance RGBE header. */
export function isRadianceHdr(bytes) {
  if (!bytes || bytes.length < 10) return false;
  const head = new TextDecoder().decode(bytes.subarray(0, Math.min(bytes.length, 128)));
  return /^#\?RADIANCE|^#\?RGBE/.test(head) && /FORMAT\s*=\s*32-bit_rle_rgbe/.test(head);
}

function rgbeToFloat(r, g, b, e, out, index) {
  if (e === 0) {
    out[index] = 0;
    out[index + 1] = 0;
    out[index + 2] = 0;
    return;
  }
  const factor = Math.pow(2, e - 128) / 256;
  out[index] = r * factor;
  out[index + 1] = g * factor;
  out[index + 2] = b * factor;
}

/**
 * Parse a Radiance RGBE file (flat or new-style scanline RLE) into linear
 * float RGB data. Throws a readable error for malformed headers/resolutions so
 * the World panel can report a bad file instead of showing a black sky.
 */
export function parseRadianceHdr(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (!isRadianceHdr(bytes)) throw new Error('not a Radiance HDR file');
  let offset = 0;
  let sawFormat = false;
  let width = 0;
  let height = 0;
  while (offset < bytes.length) {
    const { line, next } = readLine(bytes, offset);
    offset = next;
    if (/^FORMAT\s*=\s*32-bit_rle_rgbe/.test(line)) sawFormat = true;
    if (/^\s*$/.test(line)) break;
  }
  if (!sawFormat) throw new Error('HDR format line missing');
  // The resolution line follows the blank line and has the form
  // "-Y <height> +X <width>" (old-style orientations are accepted too).
  if (offset >= bytes.length) throw new Error('HDR resolution line missing');
  const resolution = readLine(bytes, offset);
  offset = resolution.next;
  const match = /^([+-])Y\s+(\d+)\s+([+-])X\s+(\d+)$/.exec(resolution.line.trim());
  if (!match) throw new Error(`unsupported HDR resolution: ${resolution.line}`);
  const flipY = match[1] === '+';
  const flipX = match[3] === '-';
  height = Number(match[2]);
  width = Number(match[4]);
  if (!(width > 0 && height > 0 && width <= 16384 && height <= 16384)) {
    throw new Error(`invalid HDR dimensions ${width}x${height}`);
  }
  const data = new Float32Array(width * height * 3);
  const rowData = new Uint8Array(width * 4);
  for (let y = 0; y < height; y++) {
    if (offset + 4 > bytes.length) throw new Error('HDR pixel data truncated');
    const b0 = bytes[offset];
    const b1 = bytes[offset + 1];
    const b2 = bytes[offset + 2];
    const b3 = bytes[offset + 3];
    const isRle = b0 === 2 && b1 === 2 && ((b2 << 8) | b3) === width
      && width >= 8 && width <= 32767;
    if (!isRle) {
      // Flat scanline: the first pixel starts at this offset. A scanline that
      // begins with 2,2 cannot be RLE when its size doesn't match the width.
      for (let x = 0; x < width; x++) {
        const p = offset + x * 4;
        if (p + 4 > bytes.length) throw new Error('HDR pixel data truncated');
        rowData[x * 4] = bytes[p];
        rowData[x * 4 + 1] = bytes[p + 1];
        rowData[x * 4 + 2] = bytes[p + 2];
        rowData[x * 4 + 3] = bytes[p + 3];
      }
      offset += width * 4;
    } else {
      offset += 4;
      for (let channel = 0; channel < 4; channel++) {
        let x = 0;
        while (x < width) {
          if (offset >= bytes.length) throw new Error('HDR RLE data truncated');
          const code = bytes[offset++];
          if (code > 128) {
            const run = code - 128;
            if (x + run > width) throw new Error('HDR RLE run overflows scanline');
            if (offset >= bytes.length) throw new Error('HDR RLE data truncated');
            const value = bytes[offset++];
            for (let index = 0; index < run; index++) {
              rowData[(x + index) * 4 + channel] = value;
            }
            x += run;
          } else {
            if (code === 0) throw new Error('HDR RLE zero-length run');
            if (x + code > width) throw new Error('HDR RLE literal overflows scanline');
            if (offset + code > bytes.length) throw new Error('HDR RLE data truncated');
            for (let index = 0; index < code; index++) {
              rowData[(x + index) * 4 + channel] = bytes[offset + index];
            }
            offset += code;
            x += code;
          }
        }
      }
    }
    const targetY = flipY ? height - 1 - y : y;
    for (let x = 0; x < width; x++) {
      const targetX = flipX ? width - 1 - x : x;
      const out = (targetY * width + targetX) * 3;
      const source = x * 4;
      rgbeToFloat(
        rowData[source], rowData[source + 1], rowData[source + 2], rowData[source + 3],
        data, out,
      );
    }
  }
  return { width, height, data };
}

/** Encode flat RGB float pixels as a Radiance .hdr file (used by checks). */
export function encodeRadianceHdr({ width, height, data }) {
  const header = `#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y ${height} +X ${width}\n`;
  const head = new TextEncoder().encode(header);
  const out = new Uint8Array(head.length + width * height * 4);
  out.set(head, 0);
  let at = head.length;
  for (let index = 0; index < width * height; index++) {
    const r = Math.max(0, Number(data[index * 3]) || 0);
    const g = Math.max(0, Number(data[index * 3 + 1]) || 0);
    const b = Math.max(0, Number(data[index * 3 + 2]) || 0);
    const max = Math.max(r, g, b);
    if (max < 1e-32) {
      out[at++] = 0; out[at++] = 0; out[at++] = 0; out[at++] = 0;
      continue;
    }
    const exponent = Math.floor(Math.log2(max)) + 1;
    const factor = 256 / Math.pow(2, exponent);
    out[at++] = Math.min(255, Math.floor(r * factor));
    out[at++] = Math.min(255, Math.floor(g * factor));
    out[at++] = Math.min(255, Math.floor(b * factor));
    out[at++] = clamp(exponent + 128, 0, 255);
  }
  return out;
}

/** Build an equirectangular environment from float RGB pixels (row 0 = up). */
export function createEnvironment({ width, height, data, name = 'HDRI' }) {
  if (!(width > 0 && height > 0) || !data || data.length < width * height * 3) {
    throw new Error('invalid environment image');
  }
  return { width, height, data: data instanceof Float32Array ? data : new Float32Array(data), name };
}

/** Convert decoded 0..255 sRGB pixels into a linear float environment. */
export function createEnvironmentFromRgba(width, height, rgba, name = 'HDRI') {
  const data = new Float32Array(width * height * 3);
  const toLinear = (value) => {
    const c = value / 255;
    return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  };
  for (let index = 0; index < width * height; index++) {
    data[index * 3] = toLinear(rgba[index * 4]);
    data[index * 3 + 1] = toLinear(rgba[index * 4 + 1]);
    data[index * 3 + 2] = toLinear(rgba[index * 4 + 2]);
  }
  return { width, height, data, name };
}

function directionToUV(direction, rotationDeg) {
  const [x, y, z] = direction;
  const length = Math.hypot(x, y, z) || 1;
  const nx = x / length;
  const ny = y / length;
  const nz = z / length;
  let u = 0.5 + Math.atan2(nx, -nz) / (Math.PI * 2) + (rotationDeg || 0) / 360;
  u -= Math.floor(u);
  const v = clamp(0.5 - Math.asin(clamp(ny, -1, 1)) / Math.PI, 0, 1);
  return [u, v];
}

/** Bilinear equirectangular radiance sample. Direction uses world Y up. */
export function sampleEnvironment(environment, direction, rotationDeg = 0) {
  if (!environment) return [0, 0, 0];
  const [u, v] = directionToUV(direction, rotationDeg);
  const { width, height, data } = environment;
  const fx = u * width - 0.5;
  const fy = clamp(v * height - 0.5, 0, height - 1);
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const x1 = Math.floor(fy) >= height - 1 ? y0 : y0 + 1;
  const y1 = Math.min(height - 1, y0 + 1);
  const tx = fx - x0;
  const ty = fy - y0;
  const wrap = (x) => ((x % width) + width) % width;
  const xa = wrap(x0);
  const xb = wrap(x0 + 1);
  const out = [0, 0, 0];
  for (let channel = 0; channel < 3; channel++) {
    const a = data[(y0 * width + xa) * 3 + channel];
    const b = data[(y0 * width + xb) * 3 + channel];
    const c = data[(y1 * width + xa) * 3 + channel];
    const d = data[(y1 * width + xb) * 3 + channel];
    out[channel] = (a + (b - a) * tx) * (1 - ty) + (c + (d - c) * tx) * ty;
  }
  return out;
}

// Real spherical harmonics basis (l = 0..2), matching the GLSL lighting
// helper. Order: 1, y, z, x, xy, yz, (3z^2-1), xz, x^2-y^2.
export function shBasis(x, y, z) {
  return [
    0.282095,
    0.488603 * y,
    0.488603 * z,
    0.488603 * x,
    1.092548 * x * y,
    1.092548 * y * z,
    0.315392 * (3 * z * z - 1),
    1.092548 * x * z,
    0.546274 * (x * x - y * y),
  ];
}

/**
 * Project the environment into 9 RGB irradiance coefficients. The returned
 * coefficients already include the Lambert convolution factors [1, 2/3, 1/4],
 * so evaluating Σ c_i Y_i(n) yields the diffuse radiance for a white surface
 * with normal n. Sampling a 64x32 grid is ~2k samples and runs only when the
 * HDRI or its rotation changes, never per frame.
 */
export function environmentSHCoefficients(environment, rotationDeg = 0, { lambert = true } = {}) {
  const coeffs = Array.from({ length: 9 }, () => [0, 0, 0]);
  if (!environment) return coeffs;
  const gridW = Math.min(96, Math.max(32, environment.width));
  const gridH = Math.min(48, Math.max(16, environment.height));
  const lumaScale = lambert ? [1, 2 / 3, 1 / 4] : [1, 1, 1];
  const levelOf = [0, 1, 1, 1, 2, 2, 2, 2, 2];
  for (let y = 0; y < gridH; y++) {
    const v = (y + 0.5) / gridH;
    const elevation = (0.5 - v) * Math.PI;
    const cosE = Math.cos(elevation);
    const sinE = Math.sin(elevation);
    // Equirect solid angle weight per cell.
    const dOmega = (Math.PI * Math.PI * 2 / (gridW * gridH)) * Math.max(1e-4, cosE);
    for (let x = 0; x < gridW; x++) {
      const u = (x + 0.5) / gridW - (rotationDeg || 0) / 360;
      const theta = (u - 0.5) * Math.PI * 2;
      const dx = cosE * Math.sin(theta);
      const dy = sinE;
      const dz = -cosE * Math.cos(theta);
      const radiance = sampleEnvironment(environment, [dx, dy, dz], 0);
      // sampleEnvironment wraps u; rotation was removed above so the world
      // direction probes the rotated panorama exactly once.
      const basis = shBasis(dx, dy, dz);
      for (let i = 0; i < 9; i++) {
        const weight = basis[i] * dOmega;
        coeffs[i][0] += radiance[0] * weight;
        coeffs[i][1] += radiance[1] * weight;
        coeffs[i][2] += radiance[2] * weight;
      }
    }
  }
  for (let i = 0; i < 9; i++) {
    const k = lumaScale[levelOf[i]];
    coeffs[i][0] *= k;
    coeffs[i][1] *= k;
    coeffs[i][2] *= k;
  }
  // A tiny 64x32 quadrature has slight latitude bias at the poles; no extra
  // normalisation is applied because the solid-angle weight already sums to
  // 4π and a uniform sky must read as its own radiance.
  return coeffs;
}

export function environmentIrradianceSH(environment, rotationDeg = 0) {
  return environmentSHCoefficients(environment, rotationDeg, { lambert: true });
}

export function environmentRadianceSH(environment, rotationDeg = 0) {
  return environmentSHCoefficients(environment, rotationDeg, { lambert: false });
}

export function evaluateIrradianceSH(coeffs, direction) {
  if (!coeffs) return [0, 0, 0];
  const length = Math.hypot(direction[0], direction[1], direction[2]) || 1;
  const basis = shBasis(direction[0] / length, direction[1] / length, direction[2] / length);
  const out = [0, 0, 0];
  for (let i = 0; i < 9; i++) {
    out[0] += (coeffs[i]?.[0] || 0) * basis[i];
    out[1] += (coeffs[i]?.[1] || 0) * basis[i];
    out[2] += (coeffs[i]?.[2] || 0) * basis[i];
  }
  return out;
}

export function tonemapChannel(value, exposure = 1) {
  const x = Math.max(0, value * exposure);
  // ACES fitted curve; bright sun values roll off instead of clipping flat.
  const mapped = (x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14);
  const clamped = clamp(mapped, 0, 1);
  return Math.round((clamped <= 0.0031308 ? clamped * 12.92 : 1.055 * Math.pow(clamped, 1 / 2.4) - 0.055) * 255);
}

/**
 * Rasterise the equirectangular HDRI to an sRGB background image. This runs
 * once per asset/rotation/intensity change and is cached by the editor, so
 * drawing the sky during camera motion is one drawImage call.
 */
export function environmentBackgroundPixels(environment, {
  width = 512,
  height = 256,
  rotation = 0,
  intensity = 1,
  exposure = 1,
} = {}) {
  const out = new Uint8ClampedArray(width * height * 4);
  if (!environment) return { width, height, data: out };
  const gain = Math.max(0, Number(intensity) || 0) * Math.max(0, Number(exposure) || 0);
  for (let y = 0; y < height; y++) {
    const v = (y + 0.5) / height;
    const elevation = (0.5 - v) * Math.PI;
    const cosE = Math.cos(elevation);
    const sinE = Math.sin(elevation);
    for (let x = 0; x < width; x++) {
      const u = (x + 0.5) / width;
      const theta = (u - 0.5) * Math.PI * 2;
      const dx = cosE * Math.sin(theta);
      const dz = -cosE * Math.cos(theta);
      const rgb = sampleEnvironment(environment, [dx, sinE, dz], rotation);
      const index = (y * width + x) * 4;
      out[index] = tonemapChannel(rgb[0], gain);
      out[index + 1] = tonemapChannel(rgb[1], gain);
      out[index + 2] = tonemapChannel(rgb[2], gain);
      out[index + 3] = 255;
    }
  }
  return { width, height, data: out };
}
