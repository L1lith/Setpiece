// Browser-side decoding for <image href="..."> inside an SVG.
//
// The engine core is synchronous and deliberately has no image decoder: the
// Node tools supply a PNG-only hook, while browsers can decode PNG, JPEG, WebP,
// GIF and SVG through createImageBitmap/HTMLImageElement. This module scans a
// parsed document, decodes every referenced raster up front, and returns the
// synchronous `decodeImage(href)` hook that buildScene expects.
//
// This is what makes ordinary exported SVGs work: many "SVG" files from icon
// and tracing tools are a baseProfile="tiny" wrapper around one embedded data
// URI, with the real artwork in the image. Without this hook the browser built
// an empty scene even though the same file rendered correctly through
// tools/render.mjs.

import { boundedScale, MAX_SOURCE_PIXELS, MAX_SOURCE_SIDE } from '../engine/src/resolution.js';

function collectImageHrefs(root) {
  const hrefs = new Set();
  const walk = (node) => {
    for (const child of node.children || []) {
      if (child.kind !== 'element') continue;
      if (child.local === 'image') {
        const href = child.attrs.href || child.attrs['xlink:href'];
        if (href) hrefs.add(href);
      }
      walk(child);
    }
  };
  walk(root);
  return [...hrefs];
}

function dataUriToBlob(href) {
  const match = /^data:([^;,]*)(;base64)?,([\s\S]*)$/i.exec(href);
  if (!match) return null;
  const mime = match[1] || 'application/octet-stream';
  const payload = match[3];
  if (match[2]) {
    // The baseProfile="tiny" exporter wraps base64 in XML newlines. atob
    // tolerates them only after they are stripped, and fetch(data:) is less
    // predictable about whitespace, so decode the bytes explicitly.
    const binary = atob(payload.replace(/\s+/g, ''));
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return new Blob([bytes], { type: mime });
  }
  try {
    return new Blob([decodeURIComponent(payload)], { type: mime });
  } catch {
    return null;
  }
}

function rasterFromSource(source, width, height) {
  if (!(width > 0) || !(height > 0)) return null;
  const scale = boundedScale(width, height, {
    maxSide: MAX_SOURCE_SIDE,
    maxPixels: MAX_SOURCE_PIXELS,
  });
  const w = Math.max(1, Math.round(width * scale));
  const h = Math.max(1, Math.round(height * scale));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  ctx.imageSmoothingEnabled = scale < 1;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, 0, 0, w, h);
  const image = ctx.getImageData(0, 0, w, h);
  return { width: w, height: h, data: image.data };
}

function loadImage(url) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('image decode failed'));
    image.src = url;
  });
}

async function decodeBlob(blob) {
  if (!blob) return null;
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(blob);
      const raster = rasterFromSource(bitmap, bitmap.width, bitmap.height);
      bitmap.close?.();
      if (raster) return raster;
    } catch {
      // Fall through: SVG-in-image and a few codecs are not accepted by every
      // createImageBitmap implementation, but HTMLImageElement handles them.
    }
  }
  const url = URL.createObjectURL(blob);
  try {
    const image = await loadImage(url);
    return rasterFromSource(image, image.naturalWidth, image.naturalHeight);
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function decodeHref(href, baseUrl) {
  if (typeof href !== 'string' || !href) return null;
  if (href.startsWith('data:')) return decodeBlob(dataUriToBlob(href));
  if (!baseUrl) return null;
  let url;
  try {
    url = new URL(href, baseUrl);
  } catch {
    return null;
  }
  if (!/^(https?|blob):$/.test(url.protocol)) return null;
  const response = await fetch(url);
  if (!response.ok) return null;
  return decodeBlob(await response.blob());
}

/**
 * Predecode every <image> referenced by a parsed SVG.
 *
 * `baseUrl` resolves relative/external hrefs for corpus documents and scenes
 * loaded over HTTP. Data URIs work without it, which covers the common
 * traced-image SVGs.
 */
export async function createImageDecoder(doc, { baseUrl = null } = {}) {
  if (typeof document === 'undefined' || typeof Image === 'undefined') return () => null;
  const hrefs = collectImageHrefs(doc.root);
  const cache = new Map();
  await Promise.all(hrefs.map(async (href) => {
    try {
      cache.set(href, await decodeHref(href, baseUrl));
    } catch {
      cache.set(href, null);
    }
  }));
  return (href) => cache.get(href) || null;
}
