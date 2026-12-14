// Project asset naming and document source resolution helpers.

export function assetBaseName(path, fallback = 'asset') {
  const name = String(path || '').split(/[\\/]/).pop();
  return name || fallback;
}

export function sanitizeAssetFileName(name, fallback = 'asset') {
  const raw = assetBaseName(name, fallback);
  const dot = raw.lastIndexOf('.');
  const stem = (dot > 0 ? raw.slice(0, dot) : raw)
    .replace(/[^\w.-]+/g, '-')
    .replace(/^-+|-+$/g, '') || fallback;
  const extension = dot > 0 ? raw.slice(dot).replace(/[^\w.]+/g, '') : '';
  return `${stem}${extension}`;
}

/**
 * Read an authored asset's bytes from a bundle map, a project directory, an
 * external/data URL or a supplied base URL. Kept separate from serialization so
 * the exported Lili project and the editor resolve assets the same way.
 */
export async function readAssetBytes(meta, sources = {}, normalizePath = (path) => path) {
  if (!meta?.src) throw new Error('manifest asset has no src');
  const src = String(meta.src);
  let normalized = src;
  try {
    normalized = normalizePath(src);
  } catch {
    // External URLs and invalid paths are handled below.
  }
  if (sources.files?.has(normalized)) return sources.files.get(normalized);
  if (sources.files?.has(src)) return sources.files.get(src);
  if (/^data:/i.test(src)) {
    const response = await fetch(src);
    if (!response.ok) throw new Error('could not decode data asset');
    return new Uint8Array(await response.arrayBuffer());
  }
  if (sources.project && !/^[a-z][a-z0-9+.-]*:/i.test(src)) {
    return sources.project.readBytes(normalizePath(src));
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(src) || sources.baseUrl) {
    const url = new URL(src, sources.baseUrl || undefined);
    const response = await fetch(url);
    if (!response.ok) throw new Error(`asset ${src}: ${response.status}`);
    return new Uint8Array(await response.arrayBuffer());
  }
  throw new Error(`asset not found: ${src}`);
}
