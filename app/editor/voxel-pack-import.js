// Browser side of voxel texture-pack import: unzip a Java/Bedrock pack archive
// and hand its normalized entries to the shared parser.

import { unzipSync } from '../vendor/fflate.js';
import {
  normalizeVoxelPackEntries,
  parseVoxelTexturePack,
  voxelPackTextureFiles,
} from '../../engine/src/voxel-pack.js';

export async function readVoxelPackFile(file) {
  if (!file) throw new Error('no texture pack file');
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes.length < 4 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) {
    throw new Error('texture pack must be a .zip, .mcpack or .mcaddon archive');
  }
  let entries;
  try {
    entries = normalizeVoxelPackEntries(unzipSync(bytes));
  } catch (error) {
    throw new Error(`could not read texture pack archive: ${error?.message || error}`);
  }
  const baseName = String(file.name || 'texture-pack')
    .replace(/\.(zip|mcpack|mcaddon)$/i, '')
    .replace(/[^a-z0-9_-]+/gi, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48) || 'texture-pack';
  const manifest = parseVoxelTexturePack(entries, {
    id: baseName.toLowerCase(),
    name: baseName,
  });
  return {
    manifest,
    entries,
    textureFiles: voxelPackTextureFiles(manifest),
    sourceName: file.name || `${baseName}.zip`,
  };
}
