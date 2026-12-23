// Project storage for the scene editor.
//
// A project is a directory containing `scene.json` plus whatever asset files
// the manifest references. The scene document never stores absolute host
// paths or asset bytes: objects reference manifest IDs, and the manifest maps
// each ID to a path relative to the project root (or an absolute https URL for
// a CDN-hosted asset). That is what lets the same `scene.json` run in the
// editor, from a local folder, and from the web game.
//
// Three backends share the same project interface:
//   - File System Access: a real folder the user picks. The handle is stored in
//     IndexedDB so the project can be re-opened in a later session.
//   - OPFS: the browser's origin-private storage, used when showDirectoryPicker
//     is unavailable. Assets are still files, just not user-visible files.
//   - IndexedDB: the last-resort backend for non-secure origins or embedded
//     frames where both folder access and OPFS are blocked. It still gives the
//     editor Save/Open/autosave, but the data lives in browser storage.
//
// A ZIP bundle is only for sharing/backup. `exportBundle` writes the same
// scene.json and asset paths into a zip; `importBundle` reverses that.

import { zipSync, unzipSync, strToU8, strFromU8 } from './vendor/fflate.js';

export const SCENE_FILE = 'scene.json';
const PROJECT_DB = 'setpiece-projects';
const PROJECT_DB_VERSION = 2;
const PROJECT_STORE = 'projects';
const FILES_STORE = 'files';
const PROJECT_KEY = 'last';

export function supportsFsa() {
  return typeof window !== 'undefined' && typeof window.showDirectoryPicker === 'function';
}

/** Normalize a project-relative path and reject anything that escapes it. */
export function normalizeProjectPath(path) {
  const raw = String(path || '').replace(/\\/g, '/');
  if (raw.startsWith('/') || /^[a-z][a-z0-9+.-]*:/i.test(raw)) {
    throw new Error(`asset path must be relative: ${path}`);
  }
  const parts = raw.replace(/^\.\//, '').split('/').filter((part) => part && part !== '.');
  if (!parts.length) throw new Error('empty asset path');
  if (parts.some((part) => part === '..')) throw new Error(`asset path escapes the project: ${path}`);
  return parts.join('/');
}

function encodeText(text) {
  return new TextEncoder().encode(String(text));
}

function decodeText(bytes) {
  return new TextDecoder().decode(bytes);
}

async function getParent(root, path, { create = false } = {}) {
  const parts = normalizeProjectPath(path).split('/');
  const name = parts.pop();
  let directory = root;
  for (const part of parts) directory = await directory.getDirectoryHandle(part, { create });
  return { directory, name };
}

/** Wrap any FileSystemDirectoryHandle as a project backend. */
export function createDirectoryProject(root, kind = 'fs', name = null) {
  const projectName = name || root.name || 'project';
  const readBytes = async (path) => {
    const { directory, name: fileName } = await getParent(root, path);
    const handle = await directory.getFileHandle(fileName);
    return new Uint8Array(await (await handle.getFile()).arrayBuffer());
  };
  const writeBytes = async (path, bytes) => {
    const { directory, name: fileName } = await getParent(root, path, { create: true });
    const handle = await directory.getFileHandle(fileName, { create: true });
    const writable = await handle.createWritable();
    await writable.write(bytes);
    await writable.close();
  };
  const listFiles = async () => {
    const out = [];
    const walk = async (directory, prefix, depth = 0) => {
      if (depth > 12) return;
      const iterator = typeof directory.values === 'function'
        ? directory.values()
        : (typeof directory.entries === 'function' ? directory.entries() : null);
      if (!iterator) return;
      try {
        for await (const entry of iterator) {
          const [entryName, handle] = Array.isArray(entry)
            ? entry
            : [entry?.name, entry];
          if (!entryName || !handle) continue;
          const relative = prefix ? `${prefix}/${entryName}` : entryName;
          if (handle.kind === 'directory') await walk(handle, relative, depth + 1);
          else if (handle.kind === 'file') out.push(relative);
        }
      } catch {
        // A directory handle can become unavailable after permission loss.
      }
    };
    await walk(root, '');
    return out.sort((a, b) => a.localeCompare(b));
  };
  return {
    kind,
    name: projectName,
    root,
    readBytes,
    readText: async (path) => decodeText(await readBytes(path)),
    writeBytes,
    writeText: async (path, text) => writeBytes(path, encodeText(text)),
    listFiles,
    async exists(path) {
      try {
        const { directory, name: fileName } = await getParent(root, path);
        await directory.getFileHandle(fileName);
        return true;
      } catch {
        return false;
      }
    },
    async remove(path) {
      try {
        const { directory, name: fileName } = await getParent(root, path);
        await directory.removeEntry(fileName);
      } catch {
        // Already absent.
      }
    },
  };
}

/** Ask for a real folder. Returns null when the user cancels. */
export async function pickDirectoryProject() {
  if (!supportsFsa()) return null;
  try {
    const handle = await window.showDirectoryPicker({ id: 'setpiece-project', mode: 'readwrite' });
    return createDirectoryProject(handle, 'fs');
  } catch (error) {
    if (error?.name === 'AbortError') return null;
    throw error;
  }
}

/** Open (or create) an OPFS project directory. */
export async function openOpfsProject(name = 'setpiece-project') {
  if (!navigator.storage?.getDirectory) {
    throw new Error('browser storage is unavailable; use a secure origin or export a bundle');
  }
  const root = await navigator.storage.getDirectory();
  if (navigator.storage?.persist) navigator.storage.persist().catch(() => {});
  const directory = await root.getDirectoryHandle(name.replace(/[\\/]/g, '-'), { create: true });
  return createDirectoryProject(directory, 'opfs', name);
}

// --- IndexedDB: project files and the last-project record -------------------

function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(PROJECT_DB, PROJECT_DB_VERSION);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(PROJECT_STORE)) {
        request.result.createObjectStore(PROJECT_STORE);
      }
      if (!request.result.objectStoreNames.contains(FILES_STORE)) {
        request.result.createObjectStore(FILES_STORE);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function idbSet(store, key, value) {
  const database = await openDatabase();
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { database.close(); } catch {}
      if (error) reject(error);
      else resolve();
    };
    const transaction = database.transaction(store, 'readwrite');
    // A stalled I/O transaction (or a non-cloneable directory handle) must not
    // block startup restore forever; rememberProject catches a rejected write.
    const timer = setTimeout(() => finish(new Error('IndexedDB write timed out')), 8000);
    transaction.oncomplete = () => finish();
    transaction.onerror = () => finish(transaction.error || new Error('IndexedDB transaction failed'));
    transaction.onabort = () => finish(transaction.error || new Error('IndexedDB transaction aborted'));
    try {
      transaction.objectStore(store).put(value, key);
    } catch (error) {
      try { transaction.abort(); } catch {}
      finish(error);
    }
  });
}

async function idbGet(store, key) {
  const database = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(store, 'readonly');
    let value = null;
    const request = transaction.objectStore(store).get(key);
    request.onsuccess = () => { value = request.result ?? null; };
    transaction.oncomplete = () => { database.close(); resolve(value); };
    transaction.onerror = () => { database.close(); reject(transaction.error); };
    transaction.onabort = () => { database.close(); reject(transaction.error || new Error('IndexedDB read aborted')); };
  });
}

async function idbDelete(store, key) {
  const database = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(store, 'readwrite');
    transaction.objectStore(store).delete(key);
    transaction.oncomplete = () => { database.close(); resolve(); };
    transaction.onerror = () => { database.close(); reject(transaction.error); };
  });
}

/** Last-resort project backend for insecure origins and restricted frames. */
export function createIndexedDbProject(name = 'setpiece-project') {
  const projectName = String(name || 'setpiece-project');
  const keyFor = (path) => `${projectName}/${normalizeProjectPath(path)}`;
  const readBytes = async (path) => {
    const value = await idbGet(FILES_STORE, keyFor(path));
    if (value == null) throw new Error(`project file not found: ${path}`);
    return value instanceof Uint8Array ? value : new Uint8Array(value);
  };
  const writeBytes = async (path, bytes) => {
    await idbSet(FILES_STORE, keyFor(path), bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));
  };
  const listFiles = async () => {
    const prefix = `${projectName}/`;
    const database = await openDatabase();
    return new Promise((resolve, reject) => {
      const transaction = database.transaction(FILES_STORE, 'readonly');
      const request = transaction.objectStore(FILES_STORE).openKeyCursor();
      const paths = [];
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) return;
        const key = String(cursor.key || '');
        if (key.startsWith(prefix)) paths.push(key.slice(prefix.length));
        cursor.continue();
      };
      transaction.oncomplete = () => {
        database.close();
        resolve(paths.sort((a, b) => a.localeCompare(b)));
      };
      transaction.onerror = () => {
        database.close();
        reject(transaction.error);
      };
      transaction.onabort = () => {
        database.close();
        reject(transaction.error || new Error('IndexedDB list aborted'));
      };
    });
  };
  return {
    kind: 'idb',
    name: projectName,
    readBytes,
    readText: async (path) => decodeText(await readBytes(path)),
    writeBytes,
    writeText: async (path, text) => writeBytes(path, encodeText(text)),
    listFiles,
    async exists(path) {
      try {
        return (await idbGet(FILES_STORE, keyFor(path))) != null;
      } catch {
        return false;
      }
    },
    async remove(path) {
      try {
        await idbDelete(FILES_STORE, keyFor(path));
      } catch {
        // Already absent.
      }
    },
  };
}

export async function openIdbProject(name = 'setpiece-project') {
  if (typeof indexedDB === 'undefined') {
    throw new Error('browser storage is unavailable; use a secure top-level tab or export a bundle');
  }
  return createIndexedDbProject(name);
}

/** Persist a project record. Handles are structured-cloneable in Chromium. */
export async function rememberProject(project) {
  const record = project.kind === 'fs'
    ? { kind: 'fs', name: project.name, handle: project.root }
    : { kind: project.kind === 'idb' ? 'idb' : 'opfs', name: project.name };
  await idbSet(PROJECT_STORE, PROJECT_KEY, record);
}

export async function forgetProject() {
  await idbSet(PROJECT_STORE, PROJECT_KEY, null);
}

/**
 * Recall the last project. A real folder may still need a permission click;
 * `permission` tells the caller whether it can open immediately.
 */
export async function recallProject() {
  let record = null;
  try {
    record = await idbGet(PROJECT_STORE, PROJECT_KEY);
  } catch {
    return null;
  }
  if (!record) return null;
  if (record.kind === 'opfs') {
    try {
      return { record, permission: 'granted', project: await openOpfsProject(record.name) };
    } catch {
      return null;
    }
  }
  if (record.kind === 'idb') {
    try {
      return { record, permission: 'granted', project: createIndexedDbProject(record.name) };
    } catch {
      return null;
    }
  }
  if (record.kind === 'fs' && record.handle) {
    let permission = 'granted';
    try {
      if (typeof record.handle.queryPermission === 'function') {
        permission = await record.handle.queryPermission({ mode: 'readwrite' });
      }
    } catch {
      permission = 'prompt';
    }
    return {
      record,
      permission,
      project: permission === 'granted'
        ? createDirectoryProject(record.handle, 'fs', record.name)
        : null,
    };
  }
  return null;
}

export async function requestProjectPermission(record) {
  if (record?.kind === 'idb' || record?.kind === 'opfs') {
    return record.kind === 'idb'
      ? createIndexedDbProject(record.name)
      : openOpfsProject(record.name);
  }
  if (!record?.handle || typeof record.handle.requestPermission !== 'function') return null;
  const permission = await record.handle.requestPermission({ mode: 'readwrite' });
  return permission === 'granted' ? createDirectoryProject(record.handle, 'fs', record.name) : null;
}

// --- scene file -------------------------------------------------------------

/**
 * Read `scene.json`. Returns null when the project has no scene yet, so a
 * freshly created folder can be saved into without an error.
 */
export async function readSceneFile(project) {
  if (!(await project.exists(SCENE_FILE))) return null;
  const text = await project.readText(SCENE_FILE);
  return { text, doc: JSON.parse(text) };
}

/** Write `scene.json` through a temp file where the platform supports move. */
export async function writeSceneFile(project, doc) {
  const bytes = encodeText(JSON.stringify(doc, null, 2));
  const temp = `${SCENE_FILE}.tmp`;
  await project.writeBytes(temp, bytes);
  if (project.root) {
    try {
      const { directory, name: fileName } = await getParent(project.root, temp);
      const handle = await directory.getFileHandle(fileName);
      if (typeof handle.move === 'function') {
        await handle.move(directory, SCENE_FILE);
        return;
      }
    } catch {
      // Fall through to a direct write; some browsers lack FileSystemFileHandle.move.
    }
  }
  await project.writeBytes(SCENE_FILE, bytes);
  await project.remove(temp);
}

// --- portable bundle --------------------------------------------------------

/** Zip a scene document and its local asset files. External URLs stay external. */
export function exportBundle(doc, files = []) {
  const entries = { [SCENE_FILE]: strToU8(JSON.stringify(doc, null, 2)) };
  for (const file of files) {
    const path = normalizeProjectPath(file.src);
    if (path === SCENE_FILE) throw new Error(`asset path collides with ${SCENE_FILE}`);
    entries[path] = file.bytes instanceof Uint8Array ? file.bytes : new Uint8Array(file.bytes);
  }
  const zipped = zipSync(entries, { level: 6 });
  return new Blob([zipped], { type: 'application/zip' });
}

/** Read a `.setpiece.zip` or a bare scene JSON. */
export async function importBundle(file) {
  const name = String(file?.name || '').toLowerCase();
  if (name.endsWith('.json')) {
    const doc = JSON.parse(await file.text());
    return { doc, files: new Map() };
  }
  const zipped = new Uint8Array(await file.arrayBuffer());
  const entries = unzipSync(zipped);
  let sceneKey = Object.keys(entries).find((key) => key === SCENE_FILE || key.endsWith(`/${SCENE_FILE}`));
  if (!sceneKey) {
    sceneKey = Object.keys(entries).find((key) => key.toLowerCase().endsWith(SCENE_FILE));
  }
  if (!sceneKey) throw new Error(`bundle has no ${SCENE_FILE}`);
  const doc = JSON.parse(strFromU8(entries[sceneKey]));
  const files = new Map();
  const prefix = sceneKey.slice(0, sceneKey.length - SCENE_FILE.length);
  for (const [key, bytes] of Object.entries(entries)) {
    if (key === sceneKey || key.endsWith('/')) continue;
    files.set(key.startsWith(prefix) ? key.slice(prefix.length) : key, bytes);
  }
  return { doc, files };
}

export function bundleFileName(name = 'scene') {
  const safe = String(name || 'scene').replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '') || 'scene';
  return `${safe}.setpiece.zip`;
}
