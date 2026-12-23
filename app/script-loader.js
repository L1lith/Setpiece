// Browser loader for project-local ESM scripts.
//
// Project scripts live in a folder/OPFS/IndexedDB bundle rather than at a URL,
// so their relative imports cannot be resolved by the browser directly. This
// loader reads each module, recursively rewrites relative specifiers to blob
// URLs, and imports the entry. Bare package imports are intentionally rejected:
// scripts receive the game API as an argument and do not need a bundler.

function normalizePath(raw, baseDir = '') {
  const value = String(raw || '').replace(/\\/g, '/').trim();
  if (!value) throw new Error('empty script path');
  if (value.startsWith('/') || /^[a-z][a-z0-9+.-]*:/i.test(value)) {
    throw new Error(`script imports must be relative project files: ${raw}`);
  }
  const parts = [];
  for (const part of `${baseDir ? `${baseDir}/` : ''}${value}`.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (!parts.length) throw new Error(`script path escapes the project: ${raw}`);
      parts.pop();
    } else {
      parts.push(part);
    }
  }
  if (!parts.length) throw new Error(`invalid script path: ${raw}`);
  return parts.join('/');
}

function dirname(path) {
  const index = path.lastIndexOf('/');
  return index > 0 ? path.slice(0, index) : '';
}

const SPECIFIER_RE = /(\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)(['"])([^'"]+)\2(\s*\))?/g;

/**
 * Load a script entry module and its relative imports.
 * `readText(path)` resolves a project-relative path to module source.
 */
export async function loadScriptModule({ entry, readText, baseUrl = null }) {
  if (!entry) throw new Error('script entry is not configured');
  const entryPath = normalizePath(entry);
  const cache = new Map();
  const urls = [];
  const stack = new Set();

  const read = async (path) => {
    try {
      if (typeof readText === 'function') {
        const value = await readText(path);
        if (value != null) return typeof value === 'string' ? value : new TextDecoder().decode(value);
      }
      if (baseUrl) {
        const response = await fetch(new URL(path, baseUrl));
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return await response.text();
      }
      throw new Error('file was not found');
    } catch (error) {
      throw new Error(`script ${path}: ${error?.message || error}`);
    }
  };

  const load = async (path) => {
    if (cache.has(path)) return cache.get(path);
    if (stack.has(path)) throw new Error(`circular script import involving ${path}`);
    stack.add(path);
    try {
      const source = await read(path);
      const matches = [];
      SPECIFIER_RE.lastIndex = 0;
      let match;
      while ((match = SPECIFIER_RE.exec(source))) {
        matches.push({
          start: match.index,
          end: match.index + match[0].length,
          lead: match[1],
          quote: match[2],
          specifier: match[3],
          tail: match[4] || '',
        });
      }
      let out = '';
      let cursor = 0;
      for (const item of matches) {
        const specifier = item.specifier;
        if (!specifier.startsWith('./') && !specifier.startsWith('../')) {
          throw new Error(`script ${path}: unsupported import "${specifier}" (use relative project script files)`);
        }
        const target = normalizePath(specifier, dirname(path));
        const dependencyUrl = await load(target);
        out += source.slice(cursor, item.start);
        out += `${item.lead}${item.quote}${dependencyUrl}${item.quote}${item.tail}`;
        cursor = item.end;
      }
      out += source.slice(cursor);
      const blobUrl = URL.createObjectURL(new Blob([out], { type: 'text/javascript' }));
      urls.push(blobUrl);
      cache.set(path, blobUrl);
      return blobUrl;
    } finally {
      stack.delete(path);
    }
  };

  try {
    const entryUrl = await load(entryPath);
    const module = await import(entryUrl);
    let disposed = false;
    return {
      entry: entryPath,
      module,
      urls: urls.slice(),
      dispose() {
        if (disposed) return;
        disposed = true;
        for (const url of urls) {
          try { URL.revokeObjectURL(url); } catch { /* already gone */ }
        }
      },
    };
  } catch (error) {
    for (const url of urls) {
      try { URL.revokeObjectURL(url); } catch { /* ignore */ }
    }
    throw error;
  }
}
