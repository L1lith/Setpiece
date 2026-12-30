// Terrain plugin catalogue: two built-in generators plus user modules stored
// under scripts/terrain/ in the project. Relative imports inside user modules
// are resolved by the existing browser script loader, so a plugin can share
// helpers with sibling files without a bundler.

import { loadScriptModule } from '../script-loader.js';
import { normalizeTerrainPlugin } from '../../engine/src/voxel-terrain.js';
import terrainDiffusion from './terrain-diffusion.js';
import realisticTerrain from './realistic-terrain.js';

export const TERRAIN_PLUGIN_FOLDER = 'scripts/terrain/';

const BUILTIN_RAW_PLUGINS = [
  { raw: terrainDiffusion, path: 'builtin:terrain-diffusion' },
  { raw: realisticTerrain, path: 'builtin:realistic-terrain' },
];

let builtinCache = null;

export function builtinTerrainPlugins() {
  if (builtinCache) return builtinCache;
  const plugins = [];
  const errors = [];
  for (const entry of BUILTIN_RAW_PLUGINS) {
    try {
      plugins.push(normalizeTerrainPlugin(entry.raw, { builtin: true, path: entry.path, source: 'builtin' }));
    } catch (error) {
      errors.push({ path: entry.path, message: error?.message || String(error) });
    }
  }
  builtinCache = { plugins, errors };
  return builtinCache;
}

export function isTerrainPluginPath(path) {
  // Only top-level files in scripts/terrain/ are plugin entry modules; files
  // under scripts/terrain/lib/ are shared helpers imported by those entries.
  return /^scripts\/terrain\/[^/]+\.(?:m?js)$/i.test(String(path || ''));
}

function exportedPlugins(module) {
  const out = [];
  const seen = new Set();
  const add = (value) => {
    if (value == null) return;
    if (Array.isArray(value)) {
      for (const item of value) add(item);
      return;
    }
    if (seen.has(value)) return;
    seen.add(value);
    out.push(value);
  };
  if (module?.default != null) add(module.default);
  if (module?.terrainPlugin != null) add(module.terrainPlugin);
  if (module?.plugins != null) add(module.plugins);
  if (!out.length && typeof module?.generate === 'function') add(module);
  return out;
}

/**
 * Build a fresh plugin catalogue. Built-in plugins are always present; each
 * `entries` path under scripts/terrain/ is imported and every exported plugin
 * object/array (or factory result) is validated and added. Invalid files are
 * reported in `errors` without removing valid plugins from other files.
 */
export async function loadTerrainPluginCatalog({ entries = [], readText = null } = {}) {
  const builtin = builtinTerrainPlugins();
  const plugins = builtin.plugins.slice();
  const errors = builtin.errors.map((entry) => ({ ...entry }));
  const ids = new Set(plugins.map((plugin) => plugin.id));
  const handles = [];
  const paths = [...new Set(entries.filter(isTerrainPluginPath))].sort((a, b) => a.localeCompare(b));
  for (const path of paths) {
    let handle = null;
    try {
      handle = await loadScriptModule({
        entry: path,
        readText: (file) => {
          if (typeof readText !== 'function') throw new Error(`plugin import ${file} is not readable`);
          return readText(file);
        },
      });
      const rawExports = exportedPlugins(handle.module);
      if (!rawExports.length) {
        throw new Error('plugin module exports no terrain plugin (export default { id, name, parameters, generate })');
      }
      // Validate the whole file before committing any plugin from it, so a
      // bad second export cannot leave half of a module registered.
      const staged = [];
      const localIds = new Set();
      for (const rawExport of rawExports) {
        let expanded = rawExport;
        if (typeof expanded === 'function') {
          expanded = await expanded({ apiVersion: 1, path, source: 'project' });
        }
        const list = Array.isArray(expanded) ? expanded : [expanded];
        for (const item of list) {
          const fallbackId = path.split('/').pop()?.replace(/\.(?:m?js)$/i, '') || 'terrain-plugin';
          const plugin = normalizeTerrainPlugin(item, { path, source: 'project', fallbackId });
          if (ids.has(plugin.id) || localIds.has(plugin.id)) {
            throw new Error(`duplicate terrain plugin id "${plugin.id}"`);
          }
          localIds.add(plugin.id);
          staged.push(plugin);
        }
      }
      if (!staged.length) throw new Error('plugin module exported no valid terrain plugins');
      for (const plugin of staged) {
        ids.add(plugin.id);
        plugins.push(plugin);
      }
      handles.push(handle);
    } catch (error) {
      errors.push({ path, message: error?.message || String(error) });
      if (handle) {
        try { handle.dispose(); } catch { /* already revoked */ }
      }
    }
  }
  let disposed = false;
  return {
    plugins,
    errors,
    paths,
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const handle of handles) {
        try { handle.dispose(); } catch { /* already revoked */ }
      }
    },
  };
}
