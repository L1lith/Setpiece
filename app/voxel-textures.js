// Decode and pack voxel block textures into a WebGL2 texture array / CPU
// oracle layer list. Every layer is resampled to one common square size (power
// of two, capped at 256) and flipped on Y so both shader and CPU sampling can
// use v=0 as the bottom row, matching the voxel mesh's UV orientation.

let textureSetVersion = 1;

export function builtinVoxelPackUrl(packId, relativePath) {
  const clean = String(relativePath || '').replace(/^\/+/, '');
  return new URL(`./voxel-blocks/${encodeURIComponent(packId)}/${clean}`, import.meta.url).href;
}

export function nextPowerOfTwoCeil(value) {
  let size = 1;
  while (size < value) size *= 2;
  return size;
}

async function decodeWithImageBitmap(bytes, mime) {
  if (typeof createImageBitmap !== 'function') return null;
  let bitmap = null;
  try {
    bitmap = await createImageBitmap(new Blob([bytes], { type: mime || 'image/png' }));
    const width = bitmap.width;
    const height = bitmap.height;
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) return null;
    context.drawImage(bitmap, 0, 0);
    const image = context.getImageData(0, 0, width, height);
    return { width, height, data: image.data };
  } catch {
    return null;
  } finally {
    bitmap?.close?.();
  }
}

async function decodeWithImageElement(bytes, mime) {
  const url = URL.createObjectURL(new Blob([bytes], { type: mime || 'image/png' }));
  try {
    const image = await new Promise((resolve, reject) => {
      const element = new Image();
      element.onload = () => resolve(element);
      element.onerror = () => reject(new Error('voxel texture decode failed'));
      element.src = url;
    });
    const width = image.naturalWidth || image.width;
    const height = image.naturalHeight || image.height;
    if (!(width > 0) || !(height > 0)) throw new Error('empty voxel texture');
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) throw new Error('2d context unavailable');
    context.drawImage(image, 0, 0);
    const imageData = context.getImageData(0, 0, width, height);
    return { width, height, data: imageData.data };
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function decodeVoxelTextureBytes(bytes, mime = 'image/png') {
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
  return (await decodeWithImageBitmap(data, mime)) || decodeWithImageElement(data, mime);
}

function averageColour(image) {
  if (!image?.data?.length) return { avg: '#9aa0a6', chroma: 0, alphaMode: 'opaque' };
  let r = 0;
  let g = 0;
  let b = 0;
  let chroma = 0;
  let count = 0;
  let visible = 0;
  let semi = 0;
  let transparent = 0;
  for (let i = 0; i < image.data.length; i += 4) {
    const alpha = image.data[i + 3];
    if (alpha < 250) transparent += 1;
    if (alpha > 13 && alpha < 250) semi += 1;
    if (alpha < 24) continue;
    visible += 1;
    if (alpha >= 24) count += 1;
    const red = image.data[i];
    const green = image.data[i + 1];
    const blue = image.data[i + 2];
    r += red;
    g += green;
    b += blue;
    chroma += (Math.max(red, green, blue) - Math.min(red, green, blue)) / 255;
  }
  if (!count) return { avg: '#9aa0a6', chroma: 0, alphaMode: 'opaque' };
  let alphaMode = 'opaque';
  if (transparent > 0) {
    // Binary-ish alpha (leaves, rails, glass frames) is cutout; a meaningful
    // fraction of intermediate pixels (water, stained glass, ice) blends.
    alphaMode = semi > Math.max(8, visible * 0.08) ? 'translucent' : 'cutout';
  }
  return {
    avg: `#${[r / count, g / count, b / count].map((value) => (
      Math.max(0, Math.min(255, Math.round(value))).toString(16).padStart(2, '0')
    )).join('')}`,
    chroma: chroma / count,
    alphaMode,
  };
}

// Animated Java block textures (water_still, lava_still, fire_0,
// campfire_fire, portal, ...) are vertical strips of square frames. Sampling
// the whole strip into one square smears every frame together; use the first
// square frame instead, matching the model UVs which cover one 16x16 frame.
function firstTextureFrame(image) {
  const width = Math.max(1, Number(image?.width) || 0);
  const height = Math.max(1, Number(image?.height) || 0);
  if (height > width && height % width === 0) {
    return {
      width,
      height: width,
      data: image.data.subarray(0, width * width * 4),
      frames: height / width,
    };
  }
  return image;
}

function resampleFlippedY(image, size) {
  const out = new Uint8ClampedArray(size * size * 4);
  const frame = firstTextureFrame(image);
  const sw = Math.max(1, frame.width);
  const sh = Math.max(1, frame.height);
  const src = frame.data;
  for (let y = 0; y < size; y++) {
    const sy = Math.min(sh - 1, Math.floor(((size - 1 - y) * sh) / size));
    for (let x = 0; x < size; x++) {
      const sx = Math.min(sw - 1, Math.floor((x * sw) / size));
      const srcOffset = (sy * sw + sx) * 4;
      const dstOffset = (y * size + x) * 4;
      out[dstOffset] = src[srcOffset];
      out[dstOffset + 1] = src[srcOffset + 1];
      out[dstOffset + 2] = src[srcOffset + 2];
      out[dstOffset + 3] = src[srcOffset + 3];
    }
  }
  return out;
}

/**
 * Build a texture array set from an ordered list of refs.
 *
 * `pixelCache` is a Map sharing decoded ImageData by ref across reloads.
 * `loadBytes(ref)` resolves a ref to PNG/JPEG bytes.
 */
export async function buildVoxelTextureSet(refs, {
  pixelCache = new Map(),
  loadBytes,
  maxSide = 256,
} = {}) {
  const unique = [...new Set(refs.filter((ref) => typeof ref === 'string' && ref))].sort();
  for (const ref of unique) {
    if (pixelCache.has(ref)) continue;
    if (!loadBytes) continue;
    try {
      const bytes = await loadBytes(ref);
      if (!bytes) continue;
      const decoded = await decodeVoxelTextureBytes(bytes);
      const image = firstTextureFrame(decoded);
      const stats = averageColour(image);
      pixelCache.set(ref, { ...image, avg: stats.avg, chroma: stats.chroma, alphaMode: stats.alphaMode });
    } catch (error) {
      console.warn('voxel texture failed', ref, error?.message || error);
      pixelCache.set(ref, { failed: true });
    }
  }
  const available = unique.filter((ref) => pixelCache.get(ref) && !pixelCache.get(ref).failed);
  const maxDim = available.reduce((max, ref) => {
    const image = pixelCache.get(ref);
    return Math.max(max, image.width || 0, image.height || 0);
  }, 1);
  const layerSize = Math.max(1, Math.min(maxSide, nextPowerOfTwoCeil(maxDim)));
  const layers = [];
  const byKey = new Map();
  available.forEach((ref, index) => {
    const image = pixelCache.get(ref);
    const layer = {
      ref,
      index,
      size: layerSize,
      data: resampleFlippedY(image, layerSize),
      avg: image.avg,
      chroma: image.chroma,
      alphaMode: image.alphaMode || 'opaque',
    };
    layers.push(layer);
    byKey.set(ref, layer);
  });
  return {
    version: textureSetVersion++,
    layerSize,
    layers,
    byKey,
  };
}
