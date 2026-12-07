// PNG reader for reference images: 8/16-bit, grey/RGB/palette/alpha, filters 0-4.
//
// Only what an image exporter emits is supported; interlaced (Adam7) files are
// rejected explicitly rather than decoded into garbage.

import { inflateSync } from 'node:zlib';

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

/** @returns {{width:number,height:number,data:Uint8ClampedArray}} RGBA8 */
export function decodePNG(buffer) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  for (let i = 0; i < 8; i++) {
    if (buf[i] !== SIGNATURE[i]) throw new Error('not a PNG');
  }
  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 8;
  let colorType = 6;
  let interlace = 0;
  let palette = null;
  let transparency = null;
  const idat = [];

  while (offset < buf.length) {
    const length = buf.readUInt32BE(offset);
    const type = buf.toString('ascii', offset + 4, offset + 8);
    const dataStart = offset + 8;
    const data = buf.subarray(dataStart, dataStart + length);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      interlace = data[12];
    } else if (type === 'PLTE') {
      palette = data;
    } else if (type === 'tRNS') {
      transparency = data;
    } else if (type === 'IDAT') {
      idat.push(data);
    } else if (type === 'IEND') {
      break;
    }
    offset = dataStart + length + 4;
  }

  if (interlace !== 0) throw new Error('interlaced PNG not supported');
  if (![8, 16].includes(bitDepth)) throw new Error(`unsupported bit depth ${bitDepth}`);

  const channels = colorType === 0 ? 1 : colorType === 2 ? 3 : colorType === 3 ? 1 : colorType === 4 ? 2 : 4;
  const bytesPerSample = bitDepth / 8;
  const bpp = channels * bytesPerSample;
  const stride = width * bpp;
  const raw = inflateSync(Buffer.concat(idat));
  const pixels = Buffer.alloc(stride * height);

  let pos = 0;
  for (let y = 0; y < height; y++) {
    const filter = raw[pos++];
    const rowStart = y * stride;
    const prevStart = (y - 1) * stride;
    for (let x = 0; x < stride; x++) {
      const value = raw[pos + x];
      const a = x >= bpp ? pixels[rowStart + x - bpp] : 0;
      const b = y > 0 ? pixels[prevStart + x] : 0;
      const c = x >= bpp && y > 0 ? pixels[prevStart + x - bpp] : 0;
      let out;
      switch (filter) {
        case 0: out = value; break;
        case 1: out = value + a; break;
        case 2: out = value + b; break;
        case 3: out = value + ((a + b) >> 1); break;
        case 4: out = value + paeth(a, b, c); break;
        default: throw new Error(`bad PNG filter ${filter}`);
      }
      pixels[rowStart + x] = out & 0xff;
    }
    pos += stride;
  }

  const out = new Uint8ClampedArray(width * height * 4);
  const sample = (rowBase, index) => {
    if (bytesPerSample === 1) return pixels[rowBase + index];
    // 16-bit: take the high byte, which is what 8-bit consumers expect.
    return pixels[rowBase + index * 2];
  };

  for (let y = 0; y < height; y++) {
    const rowBase = y * stride;
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4;
      if (colorType === 0) {
        const g = sample(rowBase, x);
        out[o] = g; out[o + 1] = g; out[o + 2] = g; out[o + 3] = 255;
      } else if (colorType === 4) {
        const g = sample(rowBase, x * 2);
        out[o] = g; out[o + 1] = g; out[o + 2] = g;
        out[o + 3] = sample(rowBase, x * 2 + 1);
      } else if (colorType === 2) {
        out[o] = sample(rowBase, x * 3);
        out[o + 1] = sample(rowBase, x * 3 + 1);
        out[o + 2] = sample(rowBase, x * 3 + 2);
        out[o + 3] = 255;
      } else if (colorType === 6) {
        out[o] = sample(rowBase, x * 4);
        out[o + 1] = sample(rowBase, x * 4 + 1);
        out[o + 2] = sample(rowBase, x * 4 + 2);
        out[o + 3] = sample(rowBase, x * 4 + 3);
      } else if (colorType === 3) {
        const index = sample(rowBase, x);
        out[o] = palette[index * 3];
        out[o + 1] = palette[index * 3 + 1];
        out[o + 2] = palette[index * 3 + 2];
        out[o + 3] = transparency && index < transparency.length ? transparency[index] : 255;
      }
    }
  }
  return { width, height, data: out };
}
