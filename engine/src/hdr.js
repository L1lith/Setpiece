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

// --- OpenEXR (scanline) ------------------------------------------------------
//
// HDRI libraries increasingly ship .exr rather than Radiance .hdr. Browsers
// have no native EXR decoder, so the common scanline RGB layouts are decoded
// here: uncompressed, RLE, ZIPS and ZIP (zlib via the standard Web Streams
// DecompressionStream, available in browsers and Node 22). Tiled, deep,
// multipart and the newer lossy/PIZ codecs are rejected with a readable
// message rather than silently decoded wrong. Large EXR images are sampled
// down to the same 2048x1024 environment budget the bitmap HDRI path uses.

const EXR_MAGIC = 0x01312f76;
const EXR_HALF = 1;
const EXR_FLOAT = 2;
const EXR_UINT = 0;
const EXR_COMPRESSION_NAMES = {
  0: 'none', 1: 'RLE', 2: 'ZIPS', 3: 'ZIP', 4: 'PIZ', 5: 'PXR24',
  6: 'B44', 7: 'B44A', 8: 'DWAA', 9: 'DWAB',
};
const EXR_LINES_PER_BLOCK = { 0: 1, 1: 1, 2: 1, 3: 16, 4: 32, 5: 16, 6: 32, 7: 32, 8: 32, 9: 256 };

/** True when the bytes start with the OpenEXR magic + version field. */
export function isOpenExr(bytes) {
  if (!bytes || bytes.length < 8) return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return view.getUint32(0, true) === EXR_MAGIC && (view.getUint32(4, true) & 0xff) === 2;
}

function readCString(bytes, offset) {
  let end = offset;
  while (end < bytes.length && bytes[end] !== 0) end += 1;
  if (end >= bytes.length) throw new Error('EXR string not terminated');
  return {
    text: new TextDecoder().decode(bytes.subarray(offset, end)),
    next: end + 1,
  };
}

function exrHalfToFloat(bits) {
  const sign = (bits & 0x8000) ? -1 : 1;
  const exponent = (bits >> 10) & 0x1f;
  const fraction = bits & 0x03ff;
  if (exponent === 0) return sign * Math.pow(2, -14) * (fraction / 1024);
  if (exponent === 31) return fraction ? NaN : sign * Infinity;
  return sign * Math.pow(2, exponent - 15) * (1 + fraction / 1024);
}

function parseExrHeader(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (!isOpenExr(bytes)) throw new Error('not an OpenEXR file');
  const version = view.getUint32(4, true);
  if (version & 0x200) throw new Error('tiled EXR is not supported; use a scanline EXR or Radiance .hdr');
  if (version & 0x800) throw new Error('deep EXR is not supported');
  if (version & 0x1000) throw new Error('multipart EXR is not supported');
  let offset = 8;
  const attributes = {};
  while (offset < bytes.length) {
    const name = readCString(bytes, offset);
    offset = name.next;
    if (name.text === '') break;
    const type = readCString(bytes, offset);
    offset = type.next;
    if (offset + 4 > bytes.length) throw new Error('EXR header truncated');
    const size = view.getUint32(offset, true);
    offset += 4;
    if (offset + size > bytes.length) throw new Error('EXR attribute truncated');
    attributes[name.text] = { type: type.text, offset, size };
    offset += size;
  }
  if (offset >= bytes.length) throw new Error('EXR header missing end marker');
  if (!attributes.channels || !attributes.dataWindow || !attributes.compression) {
    throw new Error('EXR header missing channels/dataWindow/compression');
  }
  const channelData = attributes.channels;
  const channels = [];
  let co = channelData.offset;
  const channelEnd = channelData.offset + channelData.size;
  while (co < channelEnd) {
    const name = readCString(bytes, co);
    co = name.next;
    if (name.text === '') break;
    if (co + 16 > bytes.length) throw new Error('EXR channel list truncated');
    const pixelType = view.getInt32(co, true);
    if (![EXR_UINT, EXR_HALF, EXR_FLOAT].includes(pixelType)) {
      throw new Error(`EXR unsupported channel pixel type ${pixelType}`);
    }
    const xSampling = view.getInt32(co + 8, true);
    const ySampling = view.getInt32(co + 12, true);
    co += 16;
    if (xSampling !== 1 || ySampling !== 1) throw new Error('subsampled EXR channels are not supported');
    channels.push({
      name: name.text,
      pixelType,
      bytes: pixelType === EXR_HALF ? 2 : 4,
    });
  }
  if (!channels.length) throw new Error('EXR has no channels');
  const dwOffset = attributes.dataWindow.offset;
  if (attributes.dataWindow.size < 16) throw new Error('EXR invalid dataWindow');
  const xMin = view.getInt32(dwOffset, true);
  const yMin = view.getInt32(dwOffset + 4, true);
  const xMax = view.getInt32(dwOffset + 8, true);
  const yMax = view.getInt32(dwOffset + 12, true);
  const width = xMax - xMin + 1;
  const height = yMax - yMin + 1;
  if (!(width > 0 && height > 0 && width <= 32768 && height <= 32768)) {
    throw new Error(`EXR invalid dataWindow ${width}x${height}`);
  }
  const compression = bytes[attributes.compression.offset];
  if (!(compression in EXR_COMPRESSION_NAMES)) throw new Error(`EXR unknown compression ${compression}`);
  if (![0, 1, 2, 3].includes(compression)) {
    throw new Error(`EXR ${EXR_COMPRESSION_NAMES[compression]} compression is not supported; use ZIP/ZIPS/RLE/uncompressed EXR or .hdr`);
  }
  let lineOrder = 0;
  if (attributes.lineOrder) lineOrder = bytes[attributes.lineOrder.offset];
  return {
    version, offset, width, height, xMin, yMin, xMax, yMax,
    channels, compression, lineOrder,
    linesPerBlock: EXR_LINES_PER_BLOCK[compression],
  };
}

async function inflateZlib(bytes) {
  if (typeof DecompressionStream !== 'function') {
    throw new Error('EXR ZIP decoding requires DecompressionStream');
  }
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function inversePredictorReorder(data, expectedSize) {
  const n = data.length;
  if (n !== expectedSize || n < 1) return null;
  const predicted = new Uint8Array(n);
  predicted[0] = data[0];
  for (let index = 1; index < n; index++) {
    predicted[index] = (predicted[index - 1] + data[index] - 128) & 255;
  }
  const out = new Uint8Array(n);
  const first = (n + 1) >> 1;
  for (let index = 0; index < first; index++) out[index * 2] = predicted[index];
  for (let index = first; index < n; index++) out[(index - first) * 2 + 1] = predicted[index];
  return out;
}

function decodeExrRle(data) {
  const out = [];
  let offset = 0;
  while (offset < data.length) {
    const count = (data[offset] << 24) >> 24; // signed byte
    offset += 1;
    if (count < 0) {
      const literal = -count;
      if (offset + literal > data.length) throw new Error('EXR RLE literal overflows block');
      for (let index = 0; index < literal; index++) out.push(data[offset + index]);
      offset += literal;
    } else {
      if (offset >= data.length) throw new Error('EXR RLE run missing value');
      const value = data[offset++];
      const repeat = count + 1;
      for (let index = 0; index < repeat; index++) out.push(value);
    }
  }
  return new Uint8Array(out);
}

function channelFor(channels, names) {
  for (const name of names) {
    const exact = channels.find((channel) => channel.name === name);
    if (exact) return exact;
  }
  for (const name of names) {
    const suffix = channels.find((channel) => channel.name.endsWith(`.${name}`));
    if (suffix) return suffix;
  }
  return null;
}

async function decodeExrBlock(compressed, rawSize, compression, header) {
  let raw;
  if (compression === 0) raw = compressed;
  else if (compression === 1) {
    const once = decodeExrRle(compressed);
    // OpenEXR's RLE block format has varied slightly between generators; the
    // spec/RLE stream is raw, and some writers apply the ZIP predictor first.
    // Try raw first, then the predicted/reordered interpretation.
    raw = once;
    if (once.length !== rawSize) raw = null;
    if (!raw || !looksLikeExrRaw(raw, header)) {
      const alt = inversePredictorReorder(once, rawSize);
      if (alt && looksLikeExrRaw(alt, header)) raw = alt;
    }
    if (!raw) throw new Error('EXR RLE block has unexpected size');
  } else {
    if (typeof DecompressionStream !== 'function') {
      throw new Error('EXR ZIP decoding requires DecompressionStream');
    }
    // OpenEXR stores the ZIP stream without the zlib wrapper? The reference
    // writer uses zlib::compress, which includes the 2-byte zlib header.
    const inflated = await inflateZlib(compressed);
    raw = inversePredictorReorder(inflated, rawSize) || inflated;
  }
  return raw;
}

function looksLikeExrRaw(raw, header) {
  // Sampling heuristic used only to choose RLE raw vs predicted/reordered.
  const sampleChannels = header.channels.slice(0, 3);
  const total = raw.length;
  if (!total) return false;
  let penalties = 0;
  const stride = Math.max(1, Math.floor(total / 256));
  for (const channel of sampleChannels) {
    for (let offset = 0; offset < Math.min(total, stride * 64); offset += stride) {
      let value;
      if (channel.pixelType === EXR_HALF && offset + 2 <= total) {
        value = exrHalfToFloat(raw[offset] | (raw[offset + 1] << 8));
      } else if (channel.pixelType === EXR_FLOAT && offset + 4 <= total) {
        const view = new DataView(raw.buffer, raw.byteOffset + offset, 4);
        value = view.getFloat32(0, true);
      } else continue;
      if (!Number.isFinite(value)) penalties += 50;
      else if (Math.abs(value) > 1e5) penalties += 10;
      else if (Math.abs(value) > 1000) penalties += 1;
    }
  }
  return penalties < 40;
}

/**
 * Decode a scanline OpenEXR file to linear float RGB at the environment budget
 * (max 2048x1024, matching the bitmap HDRI path).
 */
export async function parseOpenExr(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const header = parseExrHeader(bytes);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const { width, height, channels, linesPerBlock, compression } = header;
  const sourceW = width;
  const sourceH = height;
  const scale = Math.min(1, 2048 / sourceW, 1024 / sourceH);
  const outW = Math.max(1, Math.round(sourceW * scale));
  const outH = Math.max(1, Math.round(sourceH * scale));
  const data = new Float32Array(outW * outH * 3);
  const rChannel = channelFor(channels, ['R', 'r']);
  const gChannel = channelFor(channels, ['G', 'g']);
  const bChannel = channelFor(channels, ['B', 'b']);
  const yChannel = channelFor(channels, ['Y', 'y']);
  if (!((rChannel && gChannel && bChannel) || yChannel)) {
    throw new Error('EXR needs R/G/B or Y channels');
  }
  const red = rChannel || yChannel;
  const green = gChannel || yChannel;
  const blue = bChannel || yChannel;
  const byteSum = channels.reduce((sum, channel) => sum + channel.bytes, 0);
  let channelOffset = 0;
  for (const channel of channels) {
    channel.offset = channelOffset;
    channelOffset += sourceW * channel.bytes;
  }
  const lineBytes = sourceW * byteSum;
  const rawBlockBytes = linesPerBlock * lineBytes;
  const blockCount = Math.ceil(sourceH / linesPerBlock);
  const tableStart = header.offset;
  if (tableStart + blockCount * 8 > bytes.length) throw new Error('EXR offset table truncated');
  const readSample = (raw, line, channel, sourceX) => {
    const base = line * lineBytes + channel.offset + sourceX * channel.bytes;
    if (base + channel.bytes > raw.length) return NaN;
    if (channel.pixelType === EXR_HALF) {
      return exrHalfToFloat(raw[base] | (raw[base + 1] << 8));
    }
    if (channel.pixelType === EXR_FLOAT) {
      return new DataView(raw.buffer, raw.byteOffset + base, 4).getFloat32(0, true);
    }
    return new DataView(raw.buffer, raw.byteOffset + base, 4).getUint32(0, true) / 4294967295;
  };
  // Map target rows back to one representative source row each.
  const targetRowSource = new Int32Array(outH);
  for (let targetY = 0; targetY < outH; targetY++) {
    targetRowSource[targetY] = Math.min(sourceH - 1, Math.floor((targetY + 0.5) * sourceH / outH));
  }
  const targetRowForSource = new Int32Array(sourceH).fill(-1);
  for (let targetY = 0; targetY < outH; targetY++) {
    const sourceRow = targetRowSource[targetY];
    if (targetRowForSource[sourceRow] < 0) targetRowForSource[sourceRow] = targetY;
  }
  for (let block = 0; block < blockCount; block++) {
    const offsetPos = tableStart + block * 8;
    const low = view.getUint32(offsetPos, true);
    const high = view.getUint32(offsetPos + 4, true);
    const blockOffset = high * 4294967296 + low;
    if (blockOffset + 8 > bytes.length) throw new Error('EXR block offset out of range');
    const blockY = view.getInt32(blockOffset, true);
    const dataSize = view.getInt32(blockOffset + 4, true);
    const start = blockOffset + 8;
    if (dataSize < 0 || start + dataSize > bytes.length) throw new Error('EXR scanline block truncated');
    const lines = Math.max(1, Math.min(linesPerBlock, header.yMax - blockY + 1));
    const compressed = bytes.subarray(start, start + dataSize);
    let raw;
    if ((compression === 2 || compression === 3) && dataSize >= rawBlockBytes) {
      // OpenEXR stores a ZIP/ZIPS block uncompressed when compression does not shrink.
      raw = compressed;
    } else {
      raw = await decodeExrBlock(compressed, lines * lineBytes, compression, {
        channels, width: sourceW,
      });
    }
    if (!raw || raw.length < lines * lineBytes) {
      throw new Error('EXR compressed block did not decode to the expected scanline size');
    }
    for (let line = 0; line < lines; line++) {
      const sourceY = blockY + line - header.yMin;
      if (sourceY < 0 || sourceY >= sourceH) continue;
      const targetY = targetRowForSource[sourceY];
      if (targetY < 0) continue;
      for (let targetX = 0; targetX < outW; targetX++) {
        const sourceX = Math.min(sourceW - 1, Math.floor((targetX + 0.5) * sourceW / outW));
        const outIndex = (targetY * outW + targetX) * 3;
        data[outIndex] = readSample(raw, line, red, sourceX);
        data[outIndex + 1] = readSample(raw, line, green, sourceX);
        data[outIndex + 2] = readSample(raw, line, blue, sourceX);
      }
    }
  }
  return { width: outW, height: outH, data };
}

/** Decode a Radiance .hdr or OpenEXR byte buffer into an environment record. */
export async function decodeHdrEnvironment(input, { name = 'HDRI' } = {}) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (isRadianceHdr(bytes)) {
    const parsed = parseRadianceHdr(bytes);
    return {
      env: createEnvironment({ ...parsed, name }),
      meta: { width: parsed.width, height: parsed.height, format: 'Radiance HDR' },
    };
  }
  if (isOpenExr(bytes)) {
    const parsed = await parseOpenExr(bytes);
    return {
      env: createEnvironment({ ...parsed, name }),
      meta: { width: parsed.width, height: parsed.height, format: 'OpenEXR' },
    };
  }
  return null;
}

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
