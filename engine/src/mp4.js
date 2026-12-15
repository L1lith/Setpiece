// Minimal ISO BMFF (MP4) muxer for WebCodecs H.264 output.
//
// WebCodecs returns length-prefixed AVC samples plus one avcC decoder config
// (SPS/PPS). An MP4 container needs ftyp + an mdat sample payload + a moov
// track with stsd/avc1/avcC, stts, stss, stsc, stsz and stco tables. Samples are
// stored in one mdat chunk in presentation order with a fixed frame duration,
// which matches the editor's fixed-fps animation export. Pure ESM and
// dependency-free so the editor and external tooling can share it.

const encoder = new TextEncoder();

function cz(size) {
  return new Uint8Array(size);
}

function u16(value) {
  const out = new Uint8Array(2);
  new DataView(out.buffer).setUint16(0, value & 0xffff, false);
  return out;
}

function u32(value) {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, value >>> 0, false);
  return out;
}

function text(value) {
  return encoder.encode(String(value));
}

function concat(parts) {
  let length = 0;
  for (const part of parts) {
    if (part) length += part.length;
  }
  const out = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) {
    if (!part) continue;
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function box(type, ...payload) {
  if (type.length !== 4) throw new Error(`MP4 box type must be four characters: ${type}`);
  const body = payload.length === 1 && payload[0] instanceof Uint8Array
    ? payload[0]
    : concat(payload);
  const out = new Uint8Array(8 + body.length);
  new DataView(out.buffer).setUint32(0, out.length, false);
  out.set(text(type), 4);
  out.set(body, 8);
  return out;
}

function fullBox(type, version, flags, ...payload) {
  const header = new Uint8Array(4);
  header[0] = version & 0xff;
  header[1] = (flags >>> 16) & 0xff;
  header[2] = (flags >>> 8) & 0xff;
  header[3] = flags & 0xff;
  return box(type, header, ...payload);
}

function identityMatrix() {
  return concat([
    u32(0x00010000), u32(0), u32(0),
    u32(0), u32(0x00010000), u32(0),
    u32(0), u32(0), u32(0x40000000),
  ]);
}

function bytesFrom(value) {
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  return null;
}

export function muxMp4({ chunks, width, height, fps = 30, description = null } = {}) {
  if (!Array.isArray(chunks) || !chunks.length) throw new Error('MP4 muxer needs at least one encoded chunk');
  const w = Math.max(1, Math.round(Number(width) || 0));
  const h = Math.max(1, Math.round(Number(height) || 0));
  if (!w || !h) throw new Error('MP4 muxer needs a video size');
  const avcC = bytesFrom(description);
  if (!avcC || avcC.length < 7) {
    throw new Error('H.264 encoder did not provide an avcC decoder configuration');
  }
  const frameRate = Math.max(1, Number(fps) || 30);
  const mediaTimescale = 90000;
  const mediaDelta = Math.max(1, Math.round(mediaTimescale / frameRate));
  const movieTimescale = 1000;
  const movieDuration = Math.max(1, Math.round((mediaDelta * chunks.length * movieTimescale) / mediaTimescale));
  const samples = chunks.map((chunk) => {
    const data = bytesFrom(chunk?.data);
    if (!data) throw new Error('MP4 chunk has no byte payload');
    return { data, key: chunk?.type === 'key' };
  });
  const payload = concat(samples.map((sample) => sample.data));
  if (8 + payload.length > 0xffffffff) throw new Error('MP4 mdat exceeds the 32-bit box size limit');
  const ftyp = box(
    'ftyp',
    text('isom'), u32(0x200),
    text('isom'), text('iso2'), text('avc1'), text('mp41'),
  );
  const mdat = box('mdat', payload);
  const dataOffset = ftyp.length + 8;

  const mvhd = fullBox(
    'mvhd', 0, 0,
    u32(0), u32(0), u32(movieTimescale), u32(movieDuration),
    u32(0x00010000), u16(0x0100), u16(0), cz(8),
    identityMatrix(), cz(24), u32(2),
  );
  const tkhd = fullBox(
    'tkhd', 0, 0x000007,
    u32(0), u32(0), u32(1), u32(0), u32(movieDuration),
    cz(8), u16(0), u16(0), u16(0), u16(0),
    identityMatrix(), u32(Math.round(w * 65536)), u32(Math.round(h * 65536)),
  );
  const mdhd = fullBox(
    'mdhd', 0, 0,
    u32(0), u32(0), u32(mediaTimescale), u32(mediaDelta * samples.length),
    u16(0x55c4), u16(0),
  );
  const hdlr = fullBox(
    'hdlr', 0, 0,
    u32(0), text('vide'), cz(12), text('VideoHandler\0'),
  );
  const vmhd = fullBox('vmhd', 0, 1, u16(0), u16(0), u16(0), u16(0));
  const dref = fullBox('dref', 0, 0, u32(1), fullBox('url ', 0, 1));
  const dinf = box('dinf', dref);

  const compressorName = cz(32);
  const avc1 = box(
    'avc1',
    cz(6), u16(1),
    u16(0), u16(0), cz(12),
    u16(w), u16(h),
    u32(0x00480000), u32(0x00480000), u32(0),
    u16(1), compressorName,
    u16(0x0018), u16(0xffff),
    box('avcC', avcC),
  );
  const stsd = fullBox('stsd', 0, 0, u32(1), avc1);
  const stts = fullBox('stts', 0, 0, u32(1), u32(samples.length), u32(mediaDelta));
  const keySamples = samples
    .map((sample, index) => (sample.key ? index + 1 : 0))
    .filter((index) => index > 0);
  if (!keySamples.length) keySamples.push(1);
  const stss = fullBox(
    'stss', 0, 0,
    u32(keySamples.length),
    ...keySamples.map((index) => u32(index)),
  );
  const stsc = fullBox('stsc', 0, 0, u32(1), u32(1), u32(samples.length), u32(1));
  const stsz = fullBox(
    'stsz', 0, 0,
    u32(0), u32(samples.length),
    ...samples.map((sample) => u32(sample.data.length)),
  );
  const stco = fullBox('stco', 0, 0, u32(1), u32(dataOffset));
  const stbl = box('stbl', stsd, stts, stss, stsc, stsz, stco);
  const minf = box('minf', vmhd, dinf, stbl);
  const mdia = box('mdia', mdhd, hdlr, minf);
  const trak = box('trak', tkhd, mdia);
  const moov = box('moov', mvhd, trak);
  return concat([ftyp, mdat, moov]);
}
