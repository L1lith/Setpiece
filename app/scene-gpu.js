// Scene-editor WebGPU renderer.
//
// The editor keeps its per-object editor data (doc, size, world matrix) and the
// runtime-style backend bakes each document once into a retained texture. A
// frame then only updates object uniforms and draws quads. Assets the vector
// backend cannot draw are baked through the CPU reference by the backend
// itself, so "WebGPU mode" still shows them; the scene3d compositor falls back
// to the existing per-pixel compositor when two planes actually intersect,
// where whole-object painter order would be wrong.

import { buildScene } from '../engine/src/document.js';
import { compileScene } from '../engine/src/compile.js';
import { applyPartOverrides } from '../engine/src/parts.js';
import { userSpaceOf } from '../engine/src/camera.js';
import { MAX_SOURCE_PIXELS, MAX_SOURCE_SIDE } from '../engine/src/resolution.js';
import * as M4 from '../engine/src/mat4.js';
import { createWebGPUBackend } from '../backends/webgpu/backend.js';

const BAKE_TARGET = 1024;

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function objectKey(object, style) {
  // Editor and Rendered use the same document texture unless Rendered adds a
  // material; unsupportedReason() rejects that case before this key is used.
  // Sharing the key avoids baking the same asset twice during auto selection.
  return object.id;
}

function unsupportedReason(object, style) {
  if (object?.kind === 'light') return null;
  if (!object?.doc) return 'no-document';
  if (object.kind === 'cube' || object.faces) return 'cube';
  if (style === 'rendered' && (
    object.materialScene
    || object.materialFlatScene
    || object.materialRaster
    || object.materialSideScene
    || object.materialHeightExpression
  )) return 'material';
  if (object.kind === 'raster' && typeof object.imageDecoder !== 'function') return 'raster-decoder';
  return null;
}

export function unsupportedSceneObjects(objects, style = 'editor') {
  for (const object of objects || []) {
    const reason = unsupportedReason(object, style);
    if (reason) return reason;
  }
  return null;
}

export async function createSceneGPURenderer(canvas, options = {}) {
  const backend = await createWebGPUBackend(canvas, {
    alphaMode: 'premultiplied',
    premultiplied: true,
    clearValue: { r: 0, g: 0, b: 0, a: 0 },
  });
  const resources = new Map();
  const reasons = new Map();
  const pending = new Map();
  const handles = new Map();
  const pickHandles = new Map();
  const pickIds = new Map();
  const pickObjects = new Map();
  let nextPickId = 1;
  let prepareCount = 0;

  function supportsObjects(objects, style = 'editor') {
    const reason = unsupportedSceneObjects(objects, style);
    return reason ? { ok: false, reason } : { ok: true };
  }

  function pickIdFor(objectId) {
    if (!pickIds.has(objectId)) {
      const id = nextPickId++;
      pickIds.set(objectId, id);
      pickObjects.set(id, objectId);
    }
    return pickIds.get(objectId);
  }

  async function prepareObject(object, style = 'editor') {
    const key = objectKey(object, style);
    if (resources.has(key)) return resources.get(key);
    const reason = unsupportedReason(object, style);
    if (reason) {
      reasons.set(key, reason);
      return null;
    }
    if (pending.has(key)) return pending.get(key);
    const work = (async () => {
      const doc = object.doc;
      const [width, height] = userSpaceOf(doc);
      const longest = Math.max(doc.width, doc.height, 1);
      const scale = Math.min(
        BAKE_TARGET / longest,
        Math.sqrt(MAX_SOURCE_PIXELS / Math.max(1, doc.width * doc.height)),
        MAX_SOURCE_SIDE / longest,
      );
      const texWidth = Math.max(1, Math.round(doc.width * scale));
      const texHeight = Math.max(1, Math.round(doc.height * scale));
      const decodeImage = object.imageDecoder || (() => null);
      const flat = buildScene(doc, {
        viewMatrix: [scale, 0, 0, scale, 0, 0],
        decodeImage,
      });
      applyPartOverrides(flat, {
        visibility: object.partVisibility || null,
        opacity: object.partOpacity || null,
      });
      const commands = compileScene(flat).commands;
      const resource = await backend.prepareSvg({
        flat,
        commands,
        texWidth,
        texHeight,
        width,
        height,
      });
      const prepared = { resource, width, height, scale };
      resources.set(key, prepared);
      reasons.delete(key);
      prepareCount += 1;
      options.onStatus?.({ type: 'prepared', object, resource: prepared });
      return prepared;
    })();
    pending.set(key, work);
    try {
      return await work;
    } finally {
      pending.delete(key);
    }
  }

  function makeGpuCamera(camera, height) {
    return {
      lens: camera.type === 'orthographic' ? 'orthographic' : 'perspective',
      fov: camera.fov,
      // The editor's ortho scale is already height / orthoHeight.
      orthoHeight: height / Math.max(camera.scale, 1e-9),
    };
  }

  function buildObjects(entries, style) {
    const objects = [];
    for (const entry of entries) {
      const object = entry.object;
      const reason = unsupportedReason(object, style);
      if (reason) return { ok: false, reason };
      const key = objectKey(object, style);
      const prepared = resources.get(key);
      if (!prepared) {
        return { ok: false, reason: reasons.get(key) || 'pending' };
      }
      const model = M4.multiply(
        entry.root,
        M4.scale(object.size[0], object.size[1], 1),
      );
      const opacity = clamp(Number(object.opacity ?? 1), 0, 1);
      let handle = handles.get(key);
      if (!handle) {
        handle = backend.createObject({ model, opacity, resource: prepared.resource });
        handles.set(key, handle);
      } else {
        backend.updateObject(handle, { model, opacity });
      }
      let pickHandle = pickHandles.get(key);
      if (!pickHandle) {
        pickHandle = backend.createPickObject(
          { model, opacity, resource: prepared.resource },
          pickIdFor(object.id),
        );
        pickHandles.set(key, pickHandle);
      } else {
        backend.updatePickObject(pickHandle, { model, opacity });
      }
      objects.push({
        objectId: object.id,
        model,
        opacity,
        resource: prepared.resource,
        priority: Number(entry.priority) || 0,
        center: M4.transformPoint(model, 0.5, 0.5, 0),
        handle,
        pickHandle,
      });
    }
    return { ok: true, objects };
  }

  function render({ entries, camera, width, height, viewport = null, style = 'editor' }) {
    if (camera.type === 'fisheye' || camera.nearClip === false) {
      return { ok: false, reason: 'fisheye' };
    }
    const built = buildObjects(entries || [], style);
    if (!built.ok) return built;
    const result = backend.render({
      objects: built.objects,
      view: camera.view,
      camera: makeGpuCamera(camera, camera.height || height),
      width,
      height,
      viewport,
      // The editor's CPU path maps user-space y-down geometry through
      // artworkPlacement; the retained quad's sampled V has the opposite
      // orientation, so flip it here. The runtime keeps its own convention.
      flipY: true,
    });
    return {
      ok: true,
      drawCalls: result.drawCalls,
      frameMs: result.frameMs,
      objects: built.objects.length,
    };
  }

  async function pick({ entries, camera, width, height, viewport = null, style = 'editor', x, y }) {
    if (camera.type === 'fisheye' || camera.nearClip === false) return null;
    const built = buildObjects(entries || [], style);
    if (!built.ok) return null;
    const id = await backend.pick({
      objects: built.objects,
      view: camera.view,
      camera: makeGpuCamera(camera, camera.height || height),
      width,
      height,
      viewport,
      flipY: true,
      x,
      y,
    });
    return id == null ? null : (pickObjects.get(id) || null);
  }

  function measure() {
    return {
      ...backend.measure(),
      resources: resources.size,
      reasons: [...new Set([...reasons.values()])],
      prepared: prepareCount,
      pickIds: pickIds.size,
    };
  }

  async function flush() {
    await backend.flush();
  }

  return {
    kind: 'webgpu',
    supportsObjects,
    prepareObject,
    render,
    pick,
    flush,
    measure,
    backend,
  };
}
