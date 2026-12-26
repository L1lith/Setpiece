// Minimal WebM (Matroska) muxer for WebCodecs VP8/VP9 chunks.
//
// WebCodecs returns encoded frames but no container. The slice exporter only
// needs a single video track with SimpleBlocks and a Duration, so this writes
// the EBML subset Chrome, Firefox and ffmpeg all accept. Timestamps are
// microseconds in WebCodecs chunks and milliseconds in WebM.

const encoder = new TextEncoder();

function concat(parts) {
  let total = 0;
  for (const part of parts) total += part.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function sizeBytes(value, length = null) {
  let n = Math.max(0, Math.round(Number(value) || 0));
  let len = length || 1;
  while (!length && len < 8 && n >= Math.pow(2, 7 * len) - 1) len += 1;
  const bytes = new Uint8Array(len);
  for (let index = len - 1; index >= 0; index--) {
    bytes[index] = n % 256;
    n = Math.floor(n / 256);
  }
  bytes[0] |= 1 << (8 - len);
  return bytes;
}

function uintBytes(value) {
  let n = Math.max(0, Math.round(Number(value) || 0));
  const bytes = [];
  do {
    bytes.unshift(n % 256);
    n = Math.floor(n / 256);
  } while (n > 0);
  return new Uint8Array(bytes);
}

function floatBytes(value) {
  const bytes = new Uint8Array(8);
  new DataView(bytes.buffer).setFloat64(0, value, false);
  return bytes;
}

function element(id, payload) {
  return concat([new Uint8Array(id), sizeBytes(payload.length), payload]);
}

const uintElement = (id, value) => element(id, uintBytes(value));
const floatElement = (id, value) => element(id, floatBytes(value));
const stringElement = (id, value) => element(id, encoder.encode(String(value)));

function codecId(codec) {
  const text = String(codec || '').toLowerCase();
  if (text.startsWith('vp8')) return 'V_VP8';
  if (text.startsWith('vp9') || text.startsWith('vp09')) return 'V_VP9';
  return null;
}

/**
 * @param {{ chunks: Array<{data: Uint8Array, timestamp: number, duration?: number, type: string}>,
 *   width: number, height: number, fps: number, codec: string }} options
 */
export function muxWebM({ chunks, width, height, fps, codec }) {
  const id = codecId(codec);
  if (!id) throw new Error(`unsupported WebM codec: ${codec}`);
  if (!chunks?.length) throw new Error('no encoded video chunks');
  const sorted = [...chunks].sort((a, b) => a.timestamp - b.timestamp);
  const baseUs = sorted[0].timestamp || 0;
  const frameDurationUs = sorted[0].duration
    || Math.max(1, Math.round(1000000 / Math.max(1, fps)));
  const last = sorted[sorted.length - 1];
  const durationMs = ((last.timestamp + (last.duration || frameDurationUs)) - baseUs) / 1000;

  const info = element([0x15, 0x49, 0xA9, 0x66], concat([
    uintElement([0x2A, 0xD7, 0xB1], 1000000),
    stringElement([0x4D, 0x80], 'Setpiece'),
    stringElement([0x57, 0x41], 'Setpiece'),
    floatElement([0x44, 0x89], durationMs),
  ]));

  const trackEntry = element([0xAE], concat([
    uintElement([0xD7], 1),
    uintElement([0x73, 0xC5], 1),
    uintElement([0x83], 1),
    stringElement([0x86], id),
    uintElement([0x23, 0xE3, 0x83], Math.round(1000000000 / Math.max(1, fps))),
    element([0xE0], concat([
      uintElement([0xB0], width),
      uintElement([0xBA], height),
    ])),
  ]));
  const tracks = element([0x16, 0x54, 0xAE, 0x6B], trackEntry);

  const clusters = [];
  let clusterBlocks = [];
  let clusterStartMs = null;
  const flushCluster = () => {
    if (clusterStartMs === null) return;
    clusters.push(element([0x1F, 0x43, 0xB6, 0x75], concat([
      uintElement([0xE7], clusterStartMs),
      ...clusterBlocks,
    ])));
    clusterBlocks = [];
    clusterStartMs = null;
  };
  for (const chunk of sorted) {
    const timeMs = (chunk.timestamp - baseUs) / 1000;
    if (clusterStartMs === null) clusterStartMs = Math.max(0, Math.round(timeMs));
    let relative = Math.round(timeMs - clusterStartMs);
    if (relative > 32767 || relative < -32768) {
      flushCluster();
      clusterStartMs = Math.max(0, Math.round(timeMs));
      relative = 0;
    }
    const flags = (chunk.type === 'key' ? 0x80 : 0) | 0x00;
    const block = new Uint8Array(4 + chunk.data.length);
    block[0] = 0x81; // track 1 as an EBML vint
    block[1] = (relative >> 8) & 0xff;
    block[2] = relative & 0xff;
    block[3] = flags;
    block.set(chunk.data, 4);
    clusterBlocks.push(element([0xA3], block));
  }
  flushCluster();

  const ebml = element([0x1A, 0x45, 0xDF, 0xA3], concat([
    uintElement([0x42, 0x86], 1),
    uintElement([0x42, 0xF7], 1),
    uintElement([0x42, 0xF2], 4),
    uintElement([0x42, 0xF3], 8),
    stringElement([0x42, 0x82], 'webm'),
    uintElement([0x42, 0x87], 2),
    uintElement([0x42, 0x85], 2),
  ]));
  const segment = element([0x18, 0x53, 0x80, 0x67], concat([info, tracks, ...clusters]));
  return concat([ebml, segment]);
}
