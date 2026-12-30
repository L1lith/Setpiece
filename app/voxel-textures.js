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
// campfire_fire, portal, ...) are vertical strips of square frames. Keep every
// frame and animate by swapping the layer's active frame; sampling the whole
// strip into one square smears them together.
function textureFrameInfo(image) {
  const width = Math.max(1, Number(image?.width) || 0);
  const height = Math.max(1, Number(image?.height) || 0);
  if (height > width && height % width === 0) {
    return { frameCount: height / width, frameHeight: width, frameWidth: width };
  }
  return { frameCount: 1, frameHeight: height, frameWidth: width };
}

function firstTextureFrame(image) {
  const info = textureFrameInfo(image);
  if (info.frameCount > 1) {
    return {
      width: info.frameWidth,
      height: info.frameHeight,
      data: image.data.subarray(0, info.frameWidth * info.frameHeight * 4),
      frames: info.frameCount,
    };
  }
  return image;
}

function resampleFlippedYFrame(src, sw, sh, size) {
  const out = new Uint8ClampedArray(size * size * 4);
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

function resampleFlippedY(image, size) {
  const info = textureFrameInfo(image);
  return resampleFlippedYFrame(image.data, info.frameWidth, info.frameHeight, size);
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
  // Decode the uncached refs in parallel: a terrain palette adds 5-20 textures
  // at once and sequential createImageBitmap+canvas decodes kept the blocks
  // untextured for ~2 s in the software-GL check environment. Layer order still
  // comes from the sorted `unique` list below, not completion order.
  if (loadBytes) {
    await Promise.all(unique.map(async (ref) => {
      if (pixelCache.has(ref)) return;
      try {
        const bytes = await loadBytes(ref);
        if (!bytes) return;
        const decoded = await decodeVoxelTextureBytes(bytes);
        const info = textureFrameInfo(decoded);
        const firstFrame = firstTextureFrame(decoded);
        const stats = averageColour(firstFrame);
        pixelCache.set(ref, {
          ...decoded,
          frameCount: info.frameCount,
          frameWidth: info.frameWidth,
          frameHeight: info.frameHeight,
          avg: stats.avg,
          chroma: stats.chroma,
          alphaMode: stats.alphaMode,
        });
      } catch (error) {
        console.warn('voxel texture failed', ref, error?.message || error);
        pixelCache.set(ref, { failed: true });
      }
    }));
  }
  const available = unique.filter((ref) => pixelCache.get(ref) && !pixelCache.get(ref).failed);
  const maxDim = available.reduce((max, ref) => {
    const image = pixelCache.get(ref);
    // Use the square frame size, not the full animation strip height. Water
    // flow is a 128x4096 strip; measuring the strip forced every layer to the
    // 256 px cap and uploaded 16x more pixels per frame than the 128 px frame.
    return Math.max(max, image.frameWidth || image.width || 0, image.frameHeight || image.height || 0);
  }, 1);
  const layerSize = Math.max(1, Math.min(maxSide, nextPowerOfTwoCeil(maxDim)));
  const layers = [];
  const byKey = new Map();
  available.forEach((ref, index) => {
    const image = pixelCache.get(ref);
    const info = textureFrameInfo(image);
    const frameBytes = info.frameWidth * info.frameHeight * 4;
    const frames = [];
    for (let frame = 0; frame < info.frameCount; frame++) {
      const source = info.frameCount > 1
        ? image.data.subarray(frame * frameBytes, (frame + 1) * frameBytes)
        : image.data;
      frames.push(resampleFlippedYFrame(source, info.frameWidth, info.frameHeight, layerSize));
    }
    const layer = {
      ref,
      index,
      size: layerSize,
      data: frames[0],
      frames,
      frameCount: info.frameCount,
      currentFrame: 0,
      frameMs: 80,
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

/** Advance every animated layer to the frame for `timeMs`. */
export function advanceVoxelTextureAnimation(set, timeMs) {
  const layers = set?.layers;
  if (!Array.isArray(layers) || !layers.length) return false;
  let changed = false;
  const time = Math.max(0, Number(timeMs) || 0);
  for (const layer of layers) {
    const frames = layer?.frames;
    if (!Array.isArray(frames) || frames.length < 2) continue;
    const frameMs = Math.max(10, Number(layer.frameMs) || 80);
    const frame = Math.floor(time / frameMs) % frames.length;
    if (layer.currentFrame !== frame || layer.data !== frames[frame]) {
      layer.currentFrame = frame;
      layer.data = frames[frame];
      changed = true;
    }
  }
  return changed;
}

export function hasAnimatedVoxelTextures(set) {
  return Boolean(set?.layers?.some((layer) => Array.isArray(layer.frames) && layer.frames.length > 1));
}
