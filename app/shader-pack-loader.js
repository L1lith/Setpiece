// Browser-side shader pack importer: unzip a .zip with the vendored fflate,
// parse with the engine pack reader and decode the pack's custom textures into
// ImageBitmaps (WebGL upload needs synchronous texImage2D objects at draw
// time). The archive bytes live in a project asset like an HDRI; none of the
// decoded objects are serialized.

import { unzipSync } from './vendor/fflate.js';
import { parseShaderPack } from '../engine/src/shader-pack.js';

const TEXTURE_RE = /\.(png|jpe?g|webp|gif)$/i;

export async function parseShaderPackArchive(bytes, { name = 'shaderpack.zip' } = {}) {
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const entries = unzipSync(data);
  const pack = parseShaderPack(entries, { name });
  const textures = new Map();
  const paths = new Set();
  for (const value of Object.values(pack.customTextures || {})) {
    if (typeof value === 'string' && value) paths.add(value);
  }
  paths.add('tex/noise.png');
  paths.add('tex/milkyWay.png');
  for (const path of pack.files.keys()) {
    if (path.startsWith('tex/') && TEXTURE_RE.test(path)) paths.add(path);
  }
  for (const path of paths) {
    const raw = pack.bytes(path);
    if (!raw) continue;
    try {
      const mime = /\.jpe?g$/i.test(path) ? 'image/jpeg' : /\.webp$/i.test(path) ? 'image/webp' : /\.gif$/i.test(path) ? 'image/gif' : 'image/png';
      const blob = new Blob([raw], { type: mime });
      const bitmap = await createImageBitmap(blob);
      textures.set(path, bitmap);
    } catch {
      // A missing/undecodable custom texture falls back to the procedural
      // noise or white texture in the renderer.
    }
  }
  const programs = [...pack.files.keys()].filter((path) => /\.(vsh|fsh)$/.test(path));
  return {
    pack,
    textures,
    name: pack.name || name,
    programs: programs.length,
    worldDirs: pack.worldDirs,
    customTextures: Object.keys(pack.customTextures || {}),
  };
}
