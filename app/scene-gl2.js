// Scene-editor retained WebGL2 renderer.
//
// Vector documents are CPU-baked once into textures, then drawn as one quad per
// object. Camera moves only change uniforms, so vectors stay sharp while
// dragging and do not pay per-frame path rasterisation.

import { buildScene } from '../engine/src/document.js';
import { compileScene } from '../engine/src/compile.js';
import { userSpaceOf } from '../engine/src/camera.js';
import { MAX_SOURCE_PIXELS, MAX_SOURCE_SIDE } from '../engine/src/resolution.js';
import * as M4 from '../engine/src/mat4.js';
import { createWebGL2Backend } from '../runtime/backend-webgl2.js';

const BAKE_TARGET = 1024;

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function unsupportedReason(object, style) {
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

export function unsupportedSceneObjectsGL2(objects, style = 'editor') {
  for (const object of objects || []) {
    const reason = unsupportedReason(object, style);
    if (reason) return reason;
  }
  return null;
}

export function createSceneGL2Renderer(canvas) {
  const backend = createWebGL2Backend(canvas, {
    alpha: true,
    clearColor: [0, 0, 0, 0],
  });
  const resources = new Map();
  const pending = new Map();
  const reasons = new Map();
  let prepareCount = 0;

  function supportsObjects(objects, style = 'editor') {
    const reason = unsupportedSceneObjectsGL2(objects, style);
    return reason ? { ok: false, reason } : { ok: true };
  }

  async function prepareObject(object, style = 'editor') {
    if (resources.has(object.id)) return resources.get(object.id);
    const reason = unsupportedReason(object, style);
    if (reason) {
      reasons.set(object.id, reason);
      return null;
    }
    if (pending.has(object.id)) return pending.get(object.id);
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
      resources.set(object.id, prepared);
      reasons.delete(object.id);
      prepareCount += 1;
      return prepared;
    })();
    pending.set(object.id, work);
    try {
      return await work;
    } finally {
      pending.delete(object.id);
    }
  }

  function makeGpuCamera(camera, height) {
    return {
      lens: camera.type === 'orthographic' ? 'orthographic' : 'perspective',
      fov: camera.fov,
      orthoHeight: height / Math.max(camera.scale, 1e-9),
    };
  }

  function buildObjects(entries, style) {
    const objects = [];
    for (const entry of entries) {
      const reason = unsupportedReason(entry.object, style);
      if (reason) return { ok: false, reason };
      const prepared = resources.get(entry.object.id);
      if (!prepared) return { ok: false, reason: reasons.get(entry.object.id) || 'pending' };
      const model = M4.multiply(entry.root, M4.scale(entry.object.size[0], entry.object.size[1], 1));
      objects.push({
        objectId: entry.object.id,
        model,
        opacity: clamp(Number(entry.object.opacity ?? 1), 0, 1),
        resource: prepared.resource,
        entry,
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
      flipY: true,
    });
    return { ok: true, drawCalls: result.drawCalls, frameMs: result.frameMs, objects: built.objects.length };
  }

  function pick({ entries, camera, width, height, viewport = null, style = 'editor', x, y }) {
    const built = buildObjects(entries || [], style);
    if (!built.ok) return null;
    const ray = camera.rayFromScreen(x, y);
    let best = null;
    for (const object of built.objects) {
      const resource = object.resource;
      if (!resource?.image?.data) continue;
      const model = object.model;
      const origin = M4.transformPoint(model, 0, 0, 0);
      const up = M4.transformPoint(model, 0, 0, 1);
      const normal = [up[0] - origin[0], up[1] - origin[1], up[2] - origin[2]];
      const denom = normal[0] * ray.direction[0]
        + normal[1] * ray.direction[1]
        + normal[2] * ray.direction[2];
      if (Math.abs(denom) < 1e-9) continue;
      const t = ((origin[0] - ray.origin[0]) * normal[0]
        + (origin[1] - ray.origin[1]) * normal[1]
        + (origin[2] - ray.origin[2]) * normal[2]) / denom;
      if (!(t > 0)) continue;
      const world = [
        ray.origin[0] + ray.direction[0] * t,
        ray.origin[1] + ray.direction[1] * t,
        ray.origin[2] + ray.direction[2] * t,
      ];
      const inverse = M4.invert(model);
      const local = M4.transformPoint(inverse, world[0], world[1], world[2]);
      const inUnit = local[0] >= 0 && local[0] <= 1 && local[1] >= 0 && local[1] <= 1;
      const isShape = object.entry.object.kind === 'shape';
      if (inUnit && !isShape && resource.image?.data) {
        const image = resource.image;
        const px = Math.max(0, Math.min(image.width - 1, Math.floor(local[0] * image.width)));
        const py = Math.max(0, Math.min(image.height - 1, Math.floor(local[1] * image.height)));
        const alpha = image.data[(py * image.width + px) * 4 + 3];
        if (alpha <= 8) continue;
      } else if (!inUnit) {
        // Shape primitives can have their local origin outside the projected
        // rectangle's unit mapping; use the projected quad for them.
        if (!isShape) continue;
        const corners = [[0, 0], [1, 0], [1, 1], [0, 1]];
        const points = [];
        for (const [u, v] of corners) {
          const p = M4.transformPoint(model, u, v, 0);
          const view = M4.transform(camera.view, p[0], p[1], p[2]);
          const projected = camera.projectView(view[0], view[1], view[2]);
          if (!projected) { points.length = 0; break; }
          points.push(projected);
        }
        if (points.length !== 4) continue;
        let inside = false;
        for (let i = 0, j = 3; i < 4; j = i++) {
          const a = points[i];
          const b = points[j];
          if ((a.y > y) !== (b.y > y) && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
        }
        if (!inside) continue;
      }
      const priority = Number(object.entry.priority) || 0;
      if (!best || priority > best.priority || (priority === best.priority && t < best.t)) {
        best = { objectId: object.objectId, priority, t };
      }
    }
    return best?.objectId || null;
  }

  function measure() {
    return {
      ...backend.measure(),
      resources: resources.size,
      reasons: [...new Set(reasons.values())],
      prepared: prepareCount,
    };
  }

  return {
    kind: 'webgl2-retained',
    supportsObjects,
    prepareObject,
    render,
    pick,
    flush: backend.flush,
    measure,
  };
}
