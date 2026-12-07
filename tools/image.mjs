// Decode embedded rasters for the node-side renderer.
//
// The engine core never links a decompressor: `decodePNG` needs node:zlib, and
// the same modules run in the browser viewer. So the host supplies this hook
// through `buildScene(doc, { decodeImage })`.
//
// Only base64 `data:image/png` URIs are decoded. External hrefs would be a
// network/file read at render time, and JPEG needs a decoder we do not have;
// both are reported through the usual `image` diagnostic instead of being
// silently skipped.
import { decodePNG } from '../engine/src/png-decode.js';

const cache = new Map();
const CACHE_LIMIT = 8;

export function decodeImageHref(href) {
  if (typeof href !== 'string') return null;
  const hit = cache.get(href);
  if (hit !== undefined) return hit;
  const match = /^data:image\/png;base64,([\s\S]*)$/i.exec(href.trim());
  let raster = null;
  if (match) {
    try {
      const bytes = Buffer.from(match[1].replace(/\s+/g, ''), 'base64');
      raster = decodePNG(bytes);
    } catch {
      raster = null;
    }
  }
  if (cache.size >= CACHE_LIMIT) cache.clear();
  cache.set(href, raster);
  return raster;
}
