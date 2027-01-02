// Scene-editor retained WebGL2 renderer.
//
// Vector documents are CPU-baked once into textures, then drawn as one quad per
// object. Camera moves only change uniforms, so vectors stay sharp while
// dragging and do not pay per-frame path rasterisation.
//
// An extrusion adds one mesh record per object: its end caps are still the same
// two textured quads, and its side band is one coloured triangle mesh for every
// contour edge. Nothing in that record depends on the camera, so a camera move
// only updates uniforms; the mesh is rebuilt when the depth drag replaces
// `object.faces`, which is also when its contour or side colours can change.

import { buildScene, viewBoxTransform } from '../engine/src/document.js';
import { renderFrame } from '../engine/src/frame.js';
import { compileScene } from '../engine/src/compile.js';
import { userSpaceOf, artworkPlacement } from '../engine/src/camera.js';
import { MAX_SOURCE_PIXELS, MAX_SOURCE_SIDE } from '../engine/src/resolution.js';
import * as M4 from '../engine/src/mat4.js';
import * as M2 from '../engine/src/matrix.js';
import { analyzePartLayers, buildLayerScene } from '../engine/src/part-layers.js';
import { applyPartOverrides } from '../engine/src/parts.js';
import { createWebGL2Backend } from '../runtime/backend-webgl2.js';
import { buildBoxMesh } from '../engine/src/material.js';
import {
  voxelMeshPacked,
  voxelChunkEligible,
  voxelChunkSignatures,
  voxelChunkMeshPacked,
  voxelChunkKey,
  registerVoxelMeshStats,
  voxelRequiresGroups,
  voxelMeshGroups,
  packVoxelGroupAttributes,
} from '../engine/src/voxel.js';
import { voxelVolumeEditInfo, voxelVolumeToken } from '../engine/src/voxel-edit.js';
import { voxelLightFieldKey } from '../engine/src/voxel-light.js';
import { buildVoxelRaytraceData, voxelRaytraceKey } from '../engine/src/voxel-raytrace.js';
import {
  ZERO_PADDING,
  normalizePadding,
  normalizePartTransforms,
  samePadding,
  paddingPixels,
} from '../engine/src/animation-bounds.js';

const BAKE_TARGET = 1024;
// Screen-space voxel outline stroke width in pixels (the shader threshold is
// width + 0.5 so the antialiased stroke covers about this many pixels).
const VOXEL_OUTLINE_WIDTH = 1.3;
// Same neutral as scene3d.js EXTRUSION_SIDE_FILL: an unreadable side sample
// must not turn into transparent black, which would punch a hole in the band.
const DEFAULT_SIDE = [78, 140, 170];

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function matrixTo2x3(matrix) {
  return [matrix[0], matrix[1], matrix[4], matrix[5], matrix[12], matrix[13]];
}

// A non-displaced material graph on a flat shape renders as a single baked
// texture quad. The graph preview already includes the material's lighting, so
// the retained quad itself is drawn unlit; this is what the CPU path does with
// materialScene as well. Displaced surfaces, cubes and SVG-graph tint paths
// still need the CPU compositor.
function flatMaterialRaster(object, style) {
  if (style !== 'rendered' || object?.kind !== 'shape') return null;
  if (object.materialHeightExpression || object.materialOffsetExpression) return null;
  const raster = object.materialRaster;
  if (!object.materialScene || !raster) return null;
  if (!(raster.data?.length || raster.canvas)) return null;
  const width = raster.width || raster.canvas?.width || 0;
  const height = raster.height || raster.canvas?.height || 0;
  if (!(width > 0) || !(height > 0)) return null;
  return raster;
}

function flatMaterialPixels(raster) {
  if (!raster) return null;
  const width = Math.max(1, Math.round(raster.width || raster.canvas?.width || 0));
  const height = Math.max(1, Math.round(raster.height || raster.canvas?.height || 0));
  if (raster.data?.length) return { width, height, data: raster.data };
  if (!raster.canvas) return null;
  const scratch = document.createElement('canvas');
  scratch.width = width;
  scratch.height = height;
  const context = scratch.getContext('2d', { willReadFrequently: true });
  context.drawImage(raster.canvas, 0, 0, width, height);
  return { width, height, data: context.getImageData(0, 0, width, height).data };
}

function unsupportedReason(object, style) {
  if (object?.kind === 'light') return null;
  if (object?.kind === 'voxel') return object.voxel ? null : 'voxel-empty';
  if (!object?.doc) return 'no-document';
  // An ordinary cube is six independent plane entries with no band mesh. A cube
  // with a map material is one material mesh and does render here. Extrusions
  // are caps + one band mesh.
  if (object.kind === 'cube' && !object.materialId) return 'cube';
  if (object.faces && object.kind !== 'extrusion' && !object.materialId) return 'cube';
  if (style === 'rendered' && (
    object.materialHeightExpression
    || object.materialOffsetExpression
  )) return 'material';
  if (style === 'rendered' && (
    object.materialScene
    || object.materialFlatScene
    || object.materialRaster
    || object.materialSideScene
  ) && !flatMaterialRaster(object, style)) return 'material';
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

function objectLighting(object) {
  // Graph-material previews already contain their lighting, matching the CPU
  // materialScene path, so they must not be lit a second time.
  const graphMaterial = Boolean(object?.materialScene || object?.materialFlatScene);
  return {
    enabled: object?.disableLighting !== true && !graphMaterial,
    emission: Array.isArray(object?.materialEmission) ? object.materialEmission : [0, 0, 0],
    roughness: Number.isFinite(object?.materialRoughness) ? object.materialRoughness : 0.55,
    metallic: Number.isFinite(object?.materialMetallic) ? object.materialMetallic : 0,
  };
}

/** '#rrggbb' -> [r, g, b] in 0..1, or the supplied fallback. */
function hexChannels(value, fallback = DEFAULT_SIDE) {
  const text = String(value || '').trim().toLowerCase();
  if (!/^#[0-9a-f]{6}$/.test(text)) return fallback.map((channel) => channel / 255);
  return [
    parseInt(text.slice(1, 3), 16) / 255,
    parseInt(text.slice(3, 5), 16) / 255,
    parseInt(text.slice(5, 7), 16) / 255,
  ];
}

function cross(a, b) {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function dot(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

/**
 * Band geometry in the band entry's own space.
 *
 * The band entry root is `display * frontFace.matrix * artworkPlacement(doc)`,
 * so moving each contour point through the inverse of that placement expresses
 * every wall in the same frame. Both end faces keep the document's own
 * orientation (only their outward normal flips), which is why the front face
 * matrix is the right reference for both caps and band.
 *
 * Corners are computed from the contour points, not by reading back each side
 * quad's matrix, so two adjacent walls share the exact same two vertices. One
 * draw call then tiles without antialiasing hairlines between quads.
 */
function sideMeshGeometry(object) {
  const faces = object.faces;
  const contours = object.extrusionContours;
  const front = faces?.front;
  if (!front?.matrix || !Array.isArray(contours) || !contours.length) return null;
  const sideKeys = Object.keys(faces).filter((key) => key.startsWith('side') && faces[key]?.matrix);
  if (!sideKeys.length) return null;
  const frontLocal = M4.multiply(front.matrix, artworkPlacement(front.doc));
  const toBand = M4.invert(frontLocal);
  if (!toBand) return null;

  // A side quad's matrix is [ex, -ey, normal, t] with t at the quad centre, so
  // its front-left corner is t - ex/2 + c1/2 and its back-left corner is
  // t - ex/2 - c1/2. Both caps and every wall use this same convention.
  const sample = faces[sideKeys[0]].matrix;
  const frontZ = sample[14] - sample[2] / 2 + sample[6] / 2;
  const backZ = sample[14] - sample[2] / 2 - sample[6] / 2;

  const mode = object.sideColorMode === 'smooth'
    ? 'smooth'
    : (object.sideColorMode === 'solid' ? 'solid' : 'exact');
  const positions = [];
  const normals = [];
  const uvs = [];
  const colors = [];
  const depth = Math.abs(frontZ - backZ);
  const push = (point, colour, normal, uv) => {
    positions.push(point[0], point[1], point[2]);
    colors.push(colour[0], colour[1], colour[2], 1);
    normals.push(normal[0], normal[1], normal[2]);
    uvs.push(uv[0], uv[1]);
  };
  let edge = 0;
  for (const contour of contours) {
    const count = contour.length;
    let distance = 0;
    for (let i = 0; i < count; i++) {
      const face = faces[sideKeys[edge]];
      edge += 1;
      if (!face) continue;
      const p0 = contour[i];
      const p1 = contour[(i + 1) % count];
      const dx = p1[0] - p0[0];
      const dy = p1[1] - p0[1];
      const edgeLength = Math.hypot(dx, dy) || 1;
      const normal = [dy / edgeLength, -dx / edgeLength, 0];
      const u0 = distance;
      const u1 = distance + edgeLength;
      distance = u1;
      const corners = [
        M4.transformPoint(toBand, p0[0], p0[1], frontZ),
        M4.transformPoint(toBand, p1[0], p1[1], frontZ),
        M4.transformPoint(toBand, p1[0], p1[1], backZ),
        M4.transformPoint(toBand, p0[0], p0[1], backZ),
      ];
      const cornerUVs = [[u0, 0], [u1, 0], [u1, depth], [u0, depth]];
      let first;
      let second;
      if (mode === 'smooth') {
        // Two stops per quad, sampled at its own contour vertices, so a band
        // edge fades into its neighbour instead of cutting. Exact and Solid both
        // use one flat colour (Exact's fill is the raw sample at the first
        // vertex, Solid's is the authored wall colour).
        const stops = face.smoothColors || face.vertexColors || [];
        first = hexChannels(stops[0] || face.fill);
        second = hexChannels(stops[1] ?? stops[0] ?? face.fill);
      } else {
        first = hexChannels(face.fill);
        second = first;
      }
      const cornerColours = [first, second, second, first];
      for (const [a, b, c] of [[0, 1, 2], [0, 2, 3]]) {
        push(corners[a], cornerColours[a], normal, cornerUVs[a]);
        push(corners[b], cornerColours[b], normal, cornerUVs[b]);
        push(corners[c], cornerColours[c], normal, cornerUVs[c]);
      }
    }
  }
  return positions.length ? {
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    uvs: new Float32Array(uvs),
    colors: new Float32Array(colors),
    triangles: positions.length / 9,
  } : null;
}

/**
 * Double-sided ray/triangle test in view space.
 *
 * The band is a closed wall of flat quads, so a click on the far side of the
 * solid must still hit it; rejecting back faces would make one wall per pair
 * unselectable, which is the regression the CPU picker had when its band quads
 * were culled. `t` is the parameter along the camera's view-space ray, the same
 * space and the same units as the cap plane test, so the two can be compared.
 */
function rayMeshHit(positions, modelView, ray, stride = 3) {
  const origin = ray.origin;
  const direction = ray.direction;
  const step = stride * 3;
  let best = null;
  for (let i = 0; i + stride * 2 + 2 < positions.length; i += step) {
    const a = M4.transformPoint(modelView, positions[i], positions[i + 1], positions[i + 2]);
    const b = M4.transformPoint(modelView, positions[i + stride], positions[i + stride + 1], positions[i + stride + 2]);
    const c = M4.transformPoint(modelView, positions[i + stride * 2], positions[i + stride * 2 + 1], positions[i + stride * 2 + 2]);
    const e1 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const e2 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const p = cross(direction, e2);
    const det = dot(e1, p);
    if (Math.abs(det) < 1e-12) continue;
    const inverse = 1 / det;
    const tv = [origin[0] - a[0], origin[1] - a[1], origin[2] - a[2]];
    const u = dot(tv, p) * inverse;
    if (u < -1e-6 || u > 1 + 1e-6) continue;
    const q = cross(tv, e1);
    const v = dot(direction, q) * inverse;
    if (v < -1e-6 || u + v > 1 + 1e-6) continue;
    const t = dot(e2, q) * inverse;
    if (t > 1e-6 && (best == null || t < best)) best = t;
  }
  return best;
}

export function createSceneGL2Renderer(canvas, options = {}) {
  const backend = createWebGL2Backend(canvas, {
    alpha: true,
    clearColor: [0, 0, 0, 0],
    preserveDrawingBuffer: Boolean(options.preserveDrawingBuffer),
  });
  const bakeTarget = Math.max(64, Math.min(MAX_SOURCE_SIDE, Number(options.bakeTarget) || BAKE_TARGET));
  const partBucketCap = Math.max(64, Math.min(MAX_SOURCE_SIDE, Number(options.partBucketCap) || bakeTarget));
  const partBuckets = Array.isArray(options.partBuckets) && options.partBuckets.length
    ? [...new Set(options.partBuckets.map(Number).filter((size) => Number.isFinite(size) && size >= 64 && size <= MAX_SOURCE_SIDE))].sort((a, b) => a - b)
    : [64, 80, 96, 128, 160, 192, 256, 320, 384, 512, 640, 768, 1024];
  const resources = new Map();
  const pending = new Map();
  const reasons = new Map();
  // object.id -> { faces, key, resource, record }. `faces` identity is the
  // cache key for geometry because every command that can change the band
  // (depth, contour, sideColorMode, sideSolidColor) replaces `object.faces`.
  const meshes = new Map();
  const boxMeshes = new Map();
  const voxelMeshes = new Map();
  const shadowMaps = new Map();
  const raytraceVolumeCache = new Map();
  let lastRaytracing = null;
  let prepareCount = 0;
  let voxelChunkBuilds = 0;
  let voxelMeshMs = 0;
  let voxelUploadMs = 0;
  let lastBuildMs = 0;
  let lastBackendMs = 0;
  let lastRenderMs = 0;
  let partUpdates = 0;
  let partUpdateMs = 0;
  let partPlans = 0;
  let partPlanBakes = 0;
  let partPlanMs = 0;
  let partPlanBucket = 0;
  // Live part edits re-rasterise the SVG through the CPU reference. A complex
  // artwork at 1024 px took ~130-240 ms per pointer move (~4 FPS on the logo),
  // so an active part drag starts at a bounded preview bucket and adapts to a
  // ~7 ms CPU budget; releasing the drag renders the projected full bucket.
  const PART_PREVIEW_START = 128;
  const PART_PREVIEW_BUDGET_MS = 5.5;

  function supportsObjects(objects, style = 'editor') {
    const reason = unsupportedSceneObjectsGL2(objects, style);
    return reason ? { ok: false, reason } : { ok: true };
  }

  function paddedTextureLayout(doc, scale, padding) {
    const px = paddingPixels(doc, padding);
    return {
      pad: normalizePadding(padding),
      px,
      offsetX: px.left * scale,
      offsetY: px.top * scale,
      texWidth: Math.max(1, Math.round(((Number(doc.width) || 1) + px.left + px.right) * scale)),
      texHeight: Math.max(1, Math.round(((Number(doc.height) || 1) + px.top + px.bottom) * scale)),
    };
  }

  // Padding can dwarf the document once a part is expanded many times. Keep the
  // padded texture inside the source budgets (8192 px / 24 MP) instead of asking
  // WebGL for an oversized surface or rasterising hundreds of megapixels.
  function boundedTextureScale(doc, padding, preferred) {
    const px = paddingPixels(doc, padding);
    const width = (Number(doc.width) || 1) + px.left + px.right;
    const height = (Number(doc.height) || 1) + px.top + px.bottom;
    const sideBound = MAX_SOURCE_SIDE / Math.max(width, height, 1);
    const pixelBound = Math.sqrt(MAX_SOURCE_PIXELS / Math.max(width * height, 1));
    return Math.min(preferred, sideBound, pixelBound);
  }

  function updateFlatMaterialTexture(prepared, object, force = false) {
    if (!prepared?.flatMaterial) return;
    const raster = object?.materialRaster;
    if (!raster) return;
    const width = Math.max(1, Math.round(raster.width || raster.canvas?.width || 0));
    const height = Math.max(1, Math.round(raster.height || raster.canvas?.height || 0));
    if (!(width > 0) || !(height > 0)) return;
    const version = object.materialTextureVersion || 0;
    if (!force && prepared.materialVersion === version
      && prepared.materialRasterRef === raster
      && prepared.resource?.texWidth === width
      && prepared.resource?.texHeight === height) return;
    const pixels = flatMaterialPixels(raster);
    if (!pixels) return;
    backend.updateTexture(prepared.resource, {
      width, height, texWidth: width, texHeight: height, data: pixels.data,
    });
    prepared.resource.texWidth = width;
    prepared.resource.texHeight = height;
    prepared.resource.image = pixels;
    prepared.texWidth = width;
    prepared.texHeight = height;
    prepared.baseTexWidth = width;
    prepared.baseTexHeight = height;
    prepared.materialVersion = version;
    prepared.materialRasterRef = raster;
  }

  async function prepareObject(object, style = 'editor', options = {}) {
    if (object?.kind === 'light') return null;
    const graphRaster = flatMaterialRaster(object, style);
    const existing = resources.get(object.id);
    if (existing) {
      // Object ids restart after a project load (`object1`, ...), so a cache
      // hit on id alone can reuse another project's baked texture (seen as a
      // white PNG after loading a second fixture). Identity-check the object.
      if (existing.object !== object) {
        backend.deleteTexture(existing.resource);
        resources.delete(object.id);
      } else if (graphRaster) {
        if (existing.flatMaterial) {
          updateFlatMaterialTexture(existing, object);
          return existing;
        }
        backend.deleteTexture(existing.resource);
        resources.delete(object.id);
      } else if (existing.flatMaterial) {
        backend.deleteTexture(existing.resource);
        resources.delete(object.id);
      } else {
        return existing;
      }
    }
    const reason = unsupportedReason(object, style);
    if (reason) {
      reasons.set(object.id, reason);
      return null;
    }
    if (pending.has(object.id)) return pending.get(object.id);
    const work = (async () => {
      const doc = object.doc;
      if (graphRaster) {
        const [width, height] = userSpaceOf(doc);
        const pixels = flatMaterialPixels(graphRaster);
        if (!pixels) {
          reasons.set(object.id, 'material-texture');
          return null;
        }
        const texWidth = pixels.width;
        const texHeight = pixels.height;
        const rawTexture = backend.uploadImage({ width: texWidth, height: texHeight, data: pixels.data });
        if (!rawTexture) {
          reasons.set(object.id, 'material-texture');
          return null;
        }
        const resource = {
          width, height, texWidth, texHeight, texture: rawTexture,
          image: pixels, mode: 'material-raster', bakeMs: 0, reasons: [],
        };
        const prepared = {
          object, resource, doc, decodeImage: null, padding: ZERO_PADDING,
          flat: null, renderFlat: null, renderScale: 1, width, height, scale: 1,
          texWidth, texHeight, baseTexWidth: texWidth, baseTexHeight: texHeight,
          partSignature: null, flatMaterial: true, style,
          materialVersion: object.materialTextureVersion || 0,
          materialRasterRef: graphRaster,
        };
        resources.set(object.id, prepared);
        reasons.delete(object.id);
        prepareCount += 1;
        return prepared;
      }
      const [width, height] = userSpaceOf(doc);
      const longest = Math.max(doc.width, doc.height, 1);
      const scale = Math.min(
        bakeTarget / longest,
        Math.sqrt(MAX_SOURCE_PIXELS / Math.max(1, doc.width * doc.height)),
        MAX_SOURCE_SIDE / longest,
      );
      const padding = normalizePadding(options.padding || object.animationPadding || ZERO_PADDING);
      const boundedScale = boundedTextureScale(doc, padding, scale);
      const layout = paddedTextureLayout(doc, boundedScale, padding);
      const texWidth = layout.texWidth;
      const texHeight = layout.texHeight;
      const decodeImage = object.imageDecoder || (() => null);
      const flat = buildScene(doc, {
        viewMatrix: [boundedScale, 0, 0, boundedScale, layout.offsetX, layout.offsetY],
        decodeImage,
      });
      applyPartOverrides(flat, {
        visibility: object.partVisibility || null,
        opacity: object.partOpacity || null,
      });
      const commands = compileScene(flat).commands;
      const authored = normalizePartTransforms(object.partTransforms);
      const resource = await backend.prepareSvg({
        flat,
        commands,
        transforms: Object.keys(authored).length ? authored : undefined,
        texWidth,
        texHeight,
        width,
        height,
      });
      const prepared = {
        object,
        resource,
        doc,
        decodeImage,
        padding,
        flat,
        renderFlat: flat,
        renderScale: boundedScale,
        width,
        height,
        scale: boundedScale,
        texWidth,
        texHeight,
        baseTexWidth: texWidth,
        baseTexHeight: texHeight,
        partSignature: null,
      };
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
    const lens = camera.type === 'orthographic'
      ? 'orthographic'
      : (camera.type === 'fisheye' ? 'fisheye' : 'perspective');
    return {
      lens,
      fov: camera.fov,
      warp: camera.warp == null ? 0.5 : camera.warp,
      fisheyeFar: camera.fisheyeFar || 512,
      orthoHeight: height / Math.max(camera.scale, 1e-9),
    };
  }

  /**
   * The band mesh for an extrusion, rebuilt only when the object changes.
   *
   * A camera move must not touch this record: that is the retained-path
   * contract, and rebuilding 566 quads per orbit step is exactly the CPU cost
   * the backend exists to avoid.
   */
  function sideMesh(object) {
    const key = `${object.sideColorMode || 'exact'}|${object.sideSolidColor || ''}`;
    const cached = meshes.get(object.id);
    if (cached && cached.faces === object.faces && cached.key === key) return cached;
    const geometry = sideMeshGeometry(object);
    if (!geometry) return null;
    // Reuse the buffer across depth-drag rebuilds; the vertex data is uploaded
    // again but the VAO/VBO pair is not recreated on every pointer move.
    const resource = cached?.resource || backend.createMesh();
    backend.uploadMesh(resource, geometry.positions, geometry.normals, geometry.uvs, geometry.colors);
    const record = {
      faces: object.faces,
      key,
      resource,
      positions: geometry.positions,
      normals: geometry.normals,
      uvs: geometry.uvs,
      colors: geometry.colors,
      triangles: geometry.triangles,
    };
    meshes.set(object.id, record);
    return record;
  }

  /**
   * One box mesh for a map-material cube. The mesh is in object space and the
   * entry root carries the object transform, so a camera move only changes the
   * model uniform and a scale drag changes the mesh (its vertex positions are
   * the box extents). The material samples world position, so tile size stays
   * constant in world units across that scale change.
   */
  function materialBoxMesh(object, material) {
    const size = (object.size || [100, 100, 100]).map((value) => Number(value) || 1);
    const key = `box|${material?.id || ''}|${material?.tileSize || 100}|${material?.rotation || 0}|${size.join(',')}`;
    const cached = boxMeshes.get(object.id);
    if (cached && cached.key === key) return cached;
    const geometry = buildBoxMesh(size);
    const resource = cached?.resource || backend.createMesh();
    backend.uploadMesh(resource, geometry.positions, geometry.normals, geometry.uvs);
    const record = {
      key,
      resource,
      positions: geometry.positions,
      normals: geometry.normals,
      uvs: geometry.uvs,
      triangles: geometry.triangleCount,
    };
    boxMeshes.set(object.id, record);
    return record;
  }

  // All-cube volumes are split into chunks so an edit rebuilds only the chunks
  // it touches. Small/medium volumes use smaller chunks (longest side <=16:
  // 8³; <=32: 16³; larger: 32³) so a radius-8 brush on a compact build still
  // updates a handful of small chunks instead of re-meshing the whole model.
  const VOXEL_CHUNK_SIZE = 32;
  function voxelChunkSizeForDims(dims) {
    const longest = Math.max(Number(dims?.[0]) || 1, Number(dims?.[1]) || 1, Number(dims?.[2]) || 1);
    if (longest <= 16) return 8;
    if (longest <= 32) return 16;
    return VOXEL_CHUNK_SIZE;
  }

  function uploadVoxelPacked(resource, data, vertexCount) {
    if (typeof backend.uploadPackedMesh !== 'function') {
      throw new Error('WebGL2 backend does not support packed voxel meshes');
    }
    const started = performance.now();
    backend.uploadPackedMesh(resource, data, vertexCount);
    voxelUploadMs += performance.now() - started;
  }

  function voxelRecordTotals(record) {
    let faces = 0;
    let vertices = 0;
    let triangles = 0;
    for (const chunk of record.chunks.values()) {
      faces += chunk.faces;
      vertices += chunk.vertexCount;
      triangles += chunk.triangles;
    }
    return { faces, vertices, triangles };
  }

  function disposeVoxelResources(record) {
    if (record?.mode === 'groups') {
      return (record.groups || []).map((group) => group.resource).filter(Boolean);
    }
    return record?.resource ? [record.resource] : [];
  }

  function combineVoxelChunks(chunks) {
    let vertexCount = 0;
    let faces = 0;
    let triangles = 0;
    for (const chunk of chunks.values()) {
      vertexCount += chunk.vertexCount;
      faces += chunk.faces;
      triangles += chunk.triangles;
    }
    const data = new Float32Array(vertexCount * 16);
    let offset = 0;
    for (const chunk of chunks.values()) {
      data.set(chunk.data, offset);
      offset += chunk.data.length;
    }
    return { data, vertexCount, faces, triangles };
  }

  function blockTablePrefixKey(blockTable, count) {
    if (!Array.isArray(blockTable)) return '';
    return blockTable.slice(0, Math.max(0, count)).map((entry) => {
      const tiles = entry?.tiles || {};
      return `${entry?.value}:${entry?.colorHex}:${tiles.top},${tiles.bottom},${tiles.front},${tiles.back},${tiles.left},${tiles.right}`;
    }).join('|');
  }

  // Return the union of dirty cell coordinates from a chain of incremental
  // edits that started at the volume currently cached on the GPU. During a
  // fast stroke several immutable volume versions can be created between two
  // animation frames; matching only the immediate predecessor forced a full
  // chunk rebuild every frame.
  function collectVoxelEditChain(volume, cachedToken) {
    if (!cachedToken) return null;
    let info = voxelVolumeEditInfo(volume);
    if (!info) return null;
    const cells = [];
    let hops = 0;
    while (info) {
      if (info.baseToken === cachedToken) {
        if (info.all || info.mixed || !info.cells) return null;
        for (const cell of info.cells) cells.push(cell);
        return cells;
      }
      if (info.all || info.mixed || !info.cells) return null;
      for (const cell of info.cells) cells.push(cell);
      info = info.previous || null;
      hops += 1;
      if (hops > 256) return null;
    }
    return null;
  }

  function voxelMeshResource(object, entry = null) {
    const meshStarted = performance.now();
    const result = voxelMeshResourceInner(object, entry);
    voxelMeshMs += performance.now() - meshStarted;
    return result;
  }

  function voxelMeshResourceInner(object, entry = null) {
    const volume = object.voxel;
    const dimsForChunk = volume.dimensions || [0, 0, 0];
    const chunkSize = voxelChunkSizeForDims(dimsForChunk);
    const renderKey = entry?.voxelRenderKey || '';
    const blockTable = entry?.voxelBlockTable || null;
    const lightField = entry?.voxelLightField || null;
    const lightKey = voxelLightFieldKey(lightField);
    const cacheKey = `${renderKey}|L:${lightKey}`;
    const cached = voxelMeshes.get(object.id);
    if (cached && cached.volume === volume && cached.renderKey === cacheKey && (cached.lightKey || 'none') === lightKey) return cached;
    const info = voxelVolumeEditInfo(volume);
    const textureVersion = Number(entry?.voxelTextureVersion) || 0;
    const paletteLength = Array.isArray(volume.palette) ? volume.palette.length : 0;
    const paletteKey = blockTablePrefixKey(blockTable, paletteLength);

    // Non-cube block models and translucent blocks use grouped meshes: opaque
    // geometry stays in one opaque mesh and every transparent block id gets its
    // own mesh/draw so alpha mode, blending and depth writes are per block type.
    // Full-cube model overlays (grass top variants) can stay on the chunked
    // path because the chunk mesher now emits their extra full-face quads.
    if (voxelRequiresGroups(volume, blockTable, {
      chunkOverlays: voxelChunkEligible(volume, chunkSize),
    })) {
      const recycle = disposeVoxelResources(cached);
      const meshed = voxelMeshGroups(volume, { blockTable, lightField });
      const groups = [];
      for (const group of meshed.groups) {
        if (!group.vertexCount) continue;
        const packed = packVoxelGroupAttributes(group);
        const resource = recycle.pop() || backend.createVoxelMesh();
        uploadVoxelPacked(resource, packed.data, packed.vertexCount);
        groups.push({
          key: group.key,
          renderType: group.renderType,
          blockValue: group.blockValue,
          cullBackfaces: group.cullBackfaces === true,
          resource,
          data: packed.data,
          vertexCount: packed.vertexCount,
          faces: group.faces,
          triangles: group.triangles,
          centroid: group.centroid,
          textured: group.tileIndices.some((tile) => tile >= 0),
        });
      }
      for (const extra of recycle) backend.deleteMesh(extra);
      let vertexCount = 0;
      let faces = 0;
      let triangles = 0;
      for (const group of groups) {
        vertexCount += group.vertexCount;
        faces += group.faces;
        triangles += group.triangles;
      }
      const record = {
        volume,
        renderKey: cacheKey,
        lightKey,
        paletteLength,
        paletteKey,
        textureVersion,
        textured: groups.some((group) => group.textured),
        mode: 'groups',
        groups,
        faces,
        triangles,
        vertexCount,
        token: voxelVolumeToken(volume),
      };
      registerVoxelMeshStats(volume, {
        faces,
        vertices: vertexCount,
        triangles,
        voxels: volume.cells?.length || 0,
      });
      voxelMeshes.set(object.id, record);
      return record;
    }
    // Appending a palette entry (a paint click picking a new block colour)
    // changes the whole-table signature, but untouched chunks bake only the
    // entries they already referenced. Reuse them when the cached prefix of the
    // block table, the palette length and the texture version still agree.
    const cachedPrefixLength = Number(cached?.paletteLength) || 0;
    const prefixCompatible = Boolean(cached)
      && cached.textureVersion === textureVersion
      && (cached.lightKey || 'none') === lightKey
      && paletteLength >= cachedPrefixLength
      && blockTablePrefixKey(blockTable, cachedPrefixLength) === (cached.paletteKey || '');

    // Incremental edit path: follow the immutable edit chain back to the
    // cached volume and rebuild only chunks touched by any intermediate edit.
    // A zero-shift auto-grow keeps every existing cell coordinate, so the old
    // chunks can be re-centred by their vertex-position delta instead of
    // remeshing the whole volume.
    const editChain = cached?.mode === 'chunks' && cached.chunkSize === chunkSize
      && prefixCompatible
      ? collectVoxelEditChain(volume, cached.token)
      : null;
    if (editChain !== null) {
      const chunks = new Map(cached.chunks);
      const dims = volume.dimensions || [0, 0, 0];
      const oldDims = cached.dims || dims;
      const cellSize = Math.max(1e-6, Number(volume.cellSize) || 1);
      const dimsChanged = oldDims.some((value, axis) => value !== dims[axis]);
      const offsetDelta = dimsChanged
        ? [0, 1, 2].map((axis) => ((oldDims[axis] - dims[axis]) / 2) * cellSize)
        : null;
      const cxCount = Math.max(1, Math.ceil(dims[0] / chunkSize));
      const cyCount = Math.max(1, Math.ceil(dims[1] / chunkSize));
      const czCount = Math.max(1, Math.ceil(dims[2] / chunkSize));
      const dirty = new Map();
      const addDirty = (cx, cy, cz) => {
        if (cx < 0 || cy < 0 || cz < 0 || cx >= cxCount || cy >= cyCount || cz >= czCount) return;
        const key = voxelChunkKey(cx, cy, cz);
        if (!dirty.has(key)) dirty.set(key, { key, cx, cy, cz });
      };
      for (const coord of editChain) {
        const x = coord[0];
        const y = coord[1];
        const z = coord[2];
        const cx = Math.floor(x / chunkSize);
        const cy = Math.floor(y / chunkSize);
        const cz = Math.floor(z / chunkSize);
        addDirty(cx, cy, cz);
        const lx = x - cx * chunkSize;
        const ly = y - cy * chunkSize;
        const lz = z - cz * chunkSize;
        if (lx === 0) addDirty(cx - 1, cy, cz);
        if (lx === chunkSize - 1) addDirty(cx + 1, cy, cz);
        if (ly === 0) addDirty(cx, cy - 1, cz);
        if (ly === chunkSize - 1) addDirty(cx, cy + 1, cz);
        if (lz === 0) addDirty(cx, cy, cz - 1);
        if (lz === chunkSize - 1) addDirty(cx, cy, cz + 1);
      }
      if (offsetDelta) {
        for (const [key, chunk] of chunks) {
          if (dirty.has(key)) continue;
          const data = chunk.data;
          for (let i = 0; i < data.length; i += 16) {
            data[i] += offsetDelta[0];
            data[i + 1] += offsetDelta[1];
            data[i + 2] += offsetDelta[2];
          }
        }
      }
      for (const chunk of dirty.values()) {
        voxelChunkBuilds += 1;
        const geometry = voxelChunkMeshPacked(volume, chunk, chunkSize, { blockTable, lightField });
        if (!geometry.vertexCount) {
          chunks.delete(chunk.key);
          continue;
        }
        chunks.set(chunk.key, {
          key: chunk.key, cx: chunk.cx, cy: chunk.cy, cz: chunk.cz,
          data: geometry.data,
          vertexCount: geometry.vertexCount,
          triangles: geometry.triangleCount,
          faces: geometry.faces,
          alphaMode: geometry.alphaMode || 0,
        });
      }
      let chunkAlphaMode = 0;
      for (const chunk of chunks.values()) chunkAlphaMode = Math.max(chunkAlphaMode, chunk.alphaMode || 0);
      // One combined draw call: concatenating the cached chunk arrays is a
      // 2 MB memcpy for the 67k-cell test level, far cheaper than issuing ~40
      // extra draws per frame under software GL, and unchanged chunks are not
      // rebuilt or re-merged.
      const combined = combineVoxelChunks(chunks);
      const resource = cached.resource || backend.createVoxelMesh();
      uploadVoxelPacked(resource, combined.data, combined.vertexCount);
      const record = {
        volume,
        renderKey: cacheKey,
        lightKey,
        paletteLength,
        paletteKey,
        textureVersion,
        textured: Boolean(blockTable?.some?.((item) => item?.textured)),
        voxelAlphaMode: chunkAlphaMode,
        mode: 'chunks',
        chunkSize: chunkSize,
        dims: dimsForChunk.slice(),
        chunks,
        resource,
        data: combined.data,
        faces: combined.faces,
        triangles: combined.triangles,
        vertexCount: combined.vertexCount,
        token: voxelVolumeToken(volume),
      };
      registerVoxelMeshStats(volume, {
        faces: combined.faces,
        vertices: combined.vertexCount,
        triangles: combined.triangles,
        voxels: volume.cells?.length || 0,
      });
      voxelMeshes.set(object.id, record);
      return record;
    }

    // Full rebuild path (first load, undo/redo, resize, copy/paste, palette
    // replace or mixed shapes): reuse available mesh buffers, then publish the
    // complete chunk set (or a single mesh for small/mixed volumes).
    const layout = voxelChunkSignatures(volume, chunkSize);
    if (layout.eligible && layout.chunks.size > 1) {
      const recycle = disposeVoxelResources(cached);
      const chunks = new Map();
      for (const chunk of layout.chunks.values()) {
        voxelChunkBuilds += 1;
        const geometry = voxelChunkMeshPacked(volume, chunk, chunkSize, { blockTable, lightField });
        if (!geometry.vertexCount) continue;
        chunks.set(chunk.key, {
          key: chunk.key, cx: chunk.cx, cy: chunk.cy, cz: chunk.cz,
          data: geometry.data,
          vertexCount: geometry.vertexCount,
          triangles: geometry.triangleCount,
          faces: geometry.faces,
          alphaMode: geometry.alphaMode || 0,
        });
      }
      let fullChunkAlphaMode = 0;
      for (const chunk of chunks.values()) fullChunkAlphaMode = Math.max(fullChunkAlphaMode, chunk.alphaMode || 0);
      const combined = combineVoxelChunks(chunks);
      const resource = recycle.pop() || backend.createVoxelMesh();
      for (const extra of recycle) backend.deleteMesh(extra);
      uploadVoxelPacked(resource, combined.data, combined.vertexCount);
      const record = {
        volume,
        renderKey: cacheKey,
        lightKey,
        paletteLength,
        paletteKey,
        textureVersion,
        textured: Boolean(blockTable?.some?.((item) => item?.textured)),
        voxelAlphaMode: fullChunkAlphaMode,
        mode: 'chunks',
        chunkSize: chunkSize,
        dims: dimsForChunk.slice(),
        chunks,
        resource,
        data: combined.data,
        faces: combined.faces,
        triangles: combined.triangles,
        vertexCount: combined.vertexCount,
        token: voxelVolumeToken(volume),
      };
      registerVoxelMeshStats(volume, {
        faces: combined.faces,
        vertices: combined.vertexCount,
        triangles: combined.triangles,
        voxels: volume.cells?.length || 0,
      });
      voxelMeshes.set(object.id, record);
      return record;
    }
    const geometry = voxelMeshPacked(volume, {
      blockTable,
      renderKey,
      textureVersion,
      lightField,
    });
    const recycle = disposeVoxelResources(cached);
    const resource = recycle.pop() || backend.createVoxelMesh();
    for (const extra of recycle) backend.deleteMesh(extra);
    uploadVoxelPacked(resource, geometry.data, geometry.vertexCount);
    const record = {
      volume,
      renderKey: cacheKey,
      lightKey,
      paletteLength,
      paletteKey,
      textureVersion,
      textured: Boolean(blockTable?.some?.((item) => item?.textured)),
      mode: 'single',
      resource,
      data: geometry.data,
      triangles: geometry.triangleCount,
      faces: geometry.faces,
      vertexCount: geometry.vertexCount,
      token: voxelVolumeToken(volume),
    };
    registerVoxelMeshStats(volume, {
      faces: geometry.faces,
      vertices: geometry.vertexCount,
      triangles: geometry.triangleCount,
      voxels: volume.cells?.length || 0,
    });
    voxelMeshes.set(object.id, record);
    return record;
  }

  function projectedObjectExtent(entry, camera, width, height) {
    if (!camera) return null;
    const size = entry.object.size || [100, 100];
    const model = M4.multiply(entry.root, M4.scale(size[0], size[1], 1));
    const scaleX = width / Math.max(1, camera.width || width);
    const scaleY = height / Math.max(1, camera.height || height);
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const [u, v] of [[0, 0], [1, 0], [1, 1], [0, 1]]) {
      const world = M4.transformPoint(model, u, v, 0);
      const view = M4.transform(camera.view, world[0], world[1], world[2]);
      if (camera.nearClip !== false && view[2] <= camera.near) continue;
      const projected = camera.projectView(view[0], view[1], view[2]);
      if (!Number.isFinite(projected[0]) || !Number.isFinite(projected[1])) continue;
      const x = projected[0] * scaleX;
      const y = projected[1] * scaleY;
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
    }
    if (!Number.isFinite(minX)) return null;
    return [Math.max(1, maxX - minX), Math.max(1, maxY - minY)];
  }

  function bucketForExtent(projected) {
    const targetMax = projected
      ? clamp(Math.max(projected[0], projected[1]), 64, partBucketCap)
      : 192;
    return partBuckets.find((size) => size >= targetMax) || partBucketCap;
  }

  /** Map a user-space rect of the document into a texture of texW x texH px. */
  function layerViewMatrix(doc, rect, texW, texH) {
    const base = viewBoxTransform(doc.viewBox, doc.width, doc.height, doc.preserveAspectRatio);
    const baseSx = Math.abs(base[0]) || 1;
    const baseSy = Math.abs(base[3]) || 1;
    const targetSx = texW / Math.max(1e-6, rect[2] - rect[0]);
    const targetSy = texH / Math.max(1e-6, rect[3] - rect[1]);
    const vx = targetSx / baseSx;
    const vy = targetSy / baseSy;
    return [
      vx, 0, 0, vy,
      -rect[0] * targetSx - vx * base[4],
      -rect[1] * targetSy - vy * base[5],
    ];
  }

  function disposePartPlan(plan) {
    if (!plan?.items?.length) return;
    for (const item of plan.items) backend.deleteTexture(item.resource);
    plan.items = [];
  }

  const IDENTITY_2X3 = [1, 0, 0, 1, 0, 0];

  /**
   * Bake the static paint segments and each animated part subtree once at the
   * full projected bucket. Animation frames then only update quad models; no
   * per-frame CPU rasterisation and no reduced-resolution preview bucket.
   */
  function ensurePartPlan(entry, prepared, camera, width, height) {
    const object = entry.object;
    if (!object || object.kind !== 'svg' || object.baked) return null;
    if (!entry.partVectorAnimation) return null;
    const displayParts = entry.displayParts && typeof entry.displayParts === 'object'
      ? entry.displayParts
      : {};
    const keys = [...new Set((Array.isArray(entry.partPlanKeys) && entry.partPlanKeys.length
      ? entry.partPlanKeys
      : Object.keys(displayParts)).filter(Boolean))];
    if (!keys.length) return null;
    const opacity = clamp(Number(entry.displayOpacity ?? object.opacity ?? 1), 0, 1);
    if (opacity < 0.999) return null;
    const scene = object.scene || object.renderScene;
    if (!scene) return null;
    const projected = projectedObjectExtent(entry, camera, width, height);
    const bucket = bucketForExtent(projected);
    const budgets = entry.partScaleBudget && typeof entry.partScaleBudget === 'object'
      ? entry.partScaleBudget
      : {};
    const staticVisibility = entry.partStaticVisibility && typeof entry.partStaticVisibility === 'object'
      ? entry.partStaticVisibility
      : (object.partVisibility && typeof object.partVisibility === 'object' ? object.partVisibility : {});
    const staticOpacity = entry.partStaticOpacity && typeof entry.partStaticOpacity === 'object'
      ? entry.partStaticOpacity
      : (object.partOpacity && typeof object.partOpacity === 'object' ? object.partOpacity : {});
    applyPartOverrides(scene, { visibility: staticVisibility, opacity: staticOpacity });
    const sortedKeys = keys.slice().sort();
    const budgetSig = sortedKeys.map((key) => `${key}:${(Math.max(1, Number(budgets[key]) || 1)).toFixed(2)}`).join(',');
    const visibilitySig = Object.keys(staticVisibility)
      .filter((key) => staticVisibility[key] === false || staticVisibility[key] === 0)
      .sort()
      .join(',');
    const planKey = `${bucket}|${sortedKeys.join(',')}|${budgetSig}|vis:${visibilitySig}`;
    if (prepared.partPlan && prepared.partPlan.key === planKey) {
      return prepared.partPlan.ok ? prepared.partPlan : null;
    }
    disposePartPlan(prepared.partPlan);
    const started = performance.now();
    const analysis = analyzePartLayers(scene, keys);
    if (!analysis.ok) {
      prepared.partPlan = { key: planKey, ok: false, reason: analysis.reason, items: [] };
      return null;
    }
    const doc = prepared.doc;
    const decodeImage = prepared.decodeImage || (() => null);
    const [uw, uh] = userSpaceOf(doc);
    const pxPerUser = bucket / Math.max(1, Math.max(uw, uh));
    const marginUser = 2 / Math.max(pxPerUser, 1e-6);
    const items = [];
    let failure = null;
    for (const layer of analysis.items) {
      const [x0, y0, x1, y1] = layer.bounds;
      const rect = [x0 - marginUser, y0 - marginUser, x1 + marginUser, y1 + marginUser];
      const widthUser = rect[2] - rect[0];
      const heightUser = rect[3] - rect[1];
      if (!(widthUser > 1e-6) || !(heightUser > 1e-6)) {
        failure = 'empty-layer-rect';
        break;
      }
      const budget = layer.type === 'part' ? Math.max(1, Number(budgets[layer.key]) || 1) : 1;
      const desired = pxPerUser * budget;
      const bounded = Math.min(
        desired,
        MAX_SOURCE_SIDE / widthUser,
        MAX_SOURCE_SIDE / heightUser,
        Math.sqrt(MAX_SOURCE_PIXELS / (widthUser * heightUser)),
      );
      if (!(bounded > 1e-6)) {
        failure = 'texture-budget';
        break;
      }
      const texW = Math.max(1, Math.min(MAX_SOURCE_SIDE, Math.round(widthUser * bounded)));
      const texH = Math.max(1, Math.min(MAX_SOURCE_SIDE, Math.round(heightUser * bounded)));
      let fresh;
      try {
        fresh = buildScene(doc, {
          viewMatrix: layerViewMatrix(doc, rect, texW, texH),
          decodeImage,
        });
      } catch {
        failure = 'build-layer';
        break;
      }
      const pruned = buildLayerScene(fresh, analysis, layer);
      if (!pruned) {
        failure = 'prune-layer';
        break;
      }
      // Bake hidden descendants out of every layer, and opacity-bake nested
      // overrides, but leave the layer root's own opacity/visibility to the
      // live quad: dragging the opacity slider or toggling an eye then costs
      // no texture re-bake.
      const layerVisibility = { ...staticVisibility };
      const layerOpacity = { ...staticOpacity };
      if (layer.type === 'part' && layer.key) {
        delete layerVisibility[layer.key];
        delete layerOpacity[layer.key];
      }
      applyPartOverrides(pruned, { visibility: layerVisibility, opacity: layerOpacity });
      let frame;
      try {
        frame = renderFrame(pruned, { width: texW, height: texH, background: null });
      } catch {
        failure = 'render-layer';
        break;
      }
      const texture = backend.uploadImage(frame.image);
      if (!texture) {
        failure = 'upload-layer';
        break;
      }
      const affine = [widthUser, 0, 0, heightUser, rect[0], rect[1]];
      items.push({
        type: layer.type,
        key: layer.key || null,
        affine,
        baseModel: M4.lift(affine),
        parentMatrix: layer.parentMatrix ? layer.parentMatrix.slice() : null,
        resource: {
          texture,
          image: frame.image,
          texWidth: texW,
          texHeight: texH,
          width: texW,
          height: texH,
          mode: 'baked',
          reasons: [],
        },
      });
    }
    if (failure) {
      for (const item of items) backend.deleteTexture(item.resource);
      prepared.partPlan = { key: planKey, ok: false, reason: failure, items: [] };
      return null;
    }
    const plan = { key: planKey, ok: true, items, bucket, keys };
    prepared.partPlan = plan;
    partPlans += 1;
    partPlanBakes += items.length;
    partPlanMs += performance.now() - started;
    partPlanBucket = bucket;
    return plan;
  }

  /**
   * Re-render one animated SVG document with its current part transforms.
   *
   * The texture resolution follows the object's projected size (1.25x, bounded
   * 96..1024). Re-baking the full 1024 px document every Play frame measured
   * 32.7 ms for Pip alone; matching the projected size measured 1.9-3.7 ms and
   * keeps the retained WebGL2 path above 60 FPS.
   */
  function updatePartTexture(entry, prepared, camera, width, height) {
    if (!prepared?.doc || !prepared.resource?.texture) return false;
    const parts = entry.displayParts && typeof entry.displayParts === 'object'
      ? entry.displayParts
      : {};
    const transforms = {};
    for (const [part, matrix] of Object.entries(parts)) {
      if (matrix) transforms[part] = matrixTo2x3(matrix);
    }
    const desiredPadding = normalizePadding(entry.object.animationPadding || prepared.padding);
    if (!samePadding(prepared.padding, desiredPadding)) {
      prepared.padding = desiredPadding;
      prepared.partSignature = null;
      prepared.renderScale = null;
    }
    const adaptive = Boolean(entry.partPreview || entry.partAdaptive);
    const needsUpgrade = !adaptive && prepared.previewBucket != null;
    const appearance = entry.partOverrides || {
      visibility: entry.object.partVisibility || null,
      opacity: entry.object.partOpacity || null,
    };
    const signature = JSON.stringify([
      transforms,
      appearance.visibility || null,
      appearance.opacity || null,
    ]);
    if (prepared.partSignature === signature && !needsUpgrade) return true;
    if (needsUpgrade) prepared.previewBucket = null;
    const projected = projectedObjectExtent(entry, camera, width, height);
    // 1:1 with projected backing pixels is already bilinear-sharp; 1.25x
    // pushed Pip from 256 to 320/384 buckets at DPR 2 and doubled the CPU
    // re-raster cost (5.4-6.6 ms vs 3.5 ms) without a visible gain.
    // Snap the dynamic render resolution to stable buckets so a slowly zooming
    // camera does not rebuild the scene tree every frame.
    const buckets = partBuckets;
    const targetBucket = bucketForExtent(projected);
    let bucket = targetBucket;
    if (adaptive && targetBucket > PART_PREVIEW_START) {
      const preview = prepared.previewBucket || Math.min(targetBucket, PART_PREVIEW_START);
      bucket = Math.min(targetBucket, preview);
    }
    const doc = prepared.doc;
    const longest = Math.max(doc.width || 1, doc.height || 1);
    const preferredScale = clamp(bucket / longest, 1e-3, 64);
    const scale = boundedTextureScale(doc, prepared.padding, preferredScale);
    const layout = paddedTextureLayout(doc, scale, prepared.padding);
    const texWidth = layout.texWidth;
    const texHeight = layout.texHeight;
    if (prepared.renderScale !== scale) {
      try {
        prepared.renderFlat = buildScene(doc, {
          viewMatrix: [scale, 0, 0, scale, layout.offsetX, layout.offsetY],
          decodeImage: prepared.decodeImage || (() => null),
        });
        prepared.renderScale = scale;
      } catch {
        return false;
      }
    }
    const started = performance.now();
    let frame;
    try {
      frame = renderFrame(prepared.renderFlat, {
        transforms,
        width: texWidth,
        height: texHeight,
        background: null,
        partOverrides: entry.partOverrides || {
          visibility: entry.object.partVisibility || null,
          opacity: entry.object.partOpacity || null,
        },
      });
    } catch {
      return false;
    }
    backend.updateTexture(prepared.resource, {
      ...frame.image,
      texWidth,
      texHeight,
    });
    prepared.resource.image = frame.image;
    prepared.texWidth = texWidth;
    prepared.texHeight = texHeight;
    prepared.partSignature = signature;
    const elapsed = performance.now() - started;
    partUpdates += 1;
    partUpdateMs += elapsed;
    if (adaptive) {
      const index = buckets.indexOf(bucket);
      let next = bucket;
      if (elapsed > PART_PREVIEW_BUDGET_MS && index > 0) next = buckets[index - 1];
      else if (elapsed < PART_PREVIEW_BUDGET_MS * 0.5
        && bucket < targetBucket && index < buckets.length - 1) next = buckets[index + 1];
      prepared.previewBucket = Math.min(targetBucket, next);
    } else {
      prepared.previewBucket = null;
    }
    return true;
  }

  function voxelRaytraceFor(object, entry) {
    const volume = object?.voxel;
    if (!volume) return null;
    const blockTable = entry?.voxelBlockTable || null;
    const key = voxelRaytraceKey(volume, blockTable);
    const cached = raytraceVolumeCache.get(object.id);
    if (cached && cached.volume === volume && cached.key === key) return cached;
    const built = buildVoxelRaytraceData(volume, blockTable);
    const record = { volume, key: built.key, data: built };
    raytraceVolumeCache.set(object.id, record);
    return record;
  }

  function ensureShadowMapTextures(lightmap) {
    const key = `${lightmap.receiverId || ''}`;
    let record = shadowMaps.get(key);
    if (!record) {
      record = {};
      shadowMaps.set(key, record);
    }
    const update = (slot, bytes) => {
      if (!bytes) return null;
      let current = record[slot];
      if (!current) {
        const texture = backend.uploadImage({ width: lightmap.width, height: lightmap.height, data: bytes });
        if (!texture) return null;
        current = record[slot] = {
          texture, width: lightmap.width, height: lightmap.height, key: lightmap.key,
        };
      } else if (current.key !== lightmap.key || current.width !== lightmap.width || current.height !== lightmap.height) {
        backend.updateTexture(current, {
          width: lightmap.width, height: lightmap.height,
          texWidth: lightmap.width, texHeight: lightmap.height, data: bytes,
        });
        current.width = lightmap.width;
        current.height = lightmap.height;
        current.key = lightmap.key;
      }
      return current.texture;
    };
    return {
      mapA: update('mapA', lightmap.data),
      mapB: update('mapB', lightmap.data2 || null),
    };
  }

  function buildObjects(entries, style, context = {}) {
    const objects = [];
    const wantRaytrace = Boolean(context.raytracing);
    for (const entry of entries) {
      if (entry.object.kind === 'svg') entry.object.partPlanActive = false;
      const reason = unsupportedReason(entry.object, style);
      if (reason) return { ok: false, reason };
      const hasParts = Boolean(entry.displayParts && Object.keys(entry.displayParts).length);
      if (hasParts && entry.object.kind !== 'svg') return { ok: false, reason: 'animation' };
      let activePlan = null;
      if (entry.object.kind === 'svg') {
        const prepared = resources.get(entry.object.id);
        if (prepared && (entry.displayParts !== undefined || entry.partPlanKeys)) {
          activePlan = ensurePartPlan(entry, prepared, context.camera, context.width, context.height);
          entry.object.partPlanActive = Boolean(activePlan?.items?.length);
        }
        // Pick entries omit displayParts; only render entries may update or
        // restore the animated texture. Otherwise clicking an animated object
        // while Play is paused would reset it to the base pose. A full-quality
        // vector plan replaces this per-frame texture refresh entirely.
        if (prepared && !entry.planOnly && entry.displayParts !== undefined
          && !activePlan?.items?.length
          && (hasParts || prepared.partSignature != null)) {
          if (!updatePartTexture(entry, prepared, context.camera, context.width, context.height)) {
            return { ok: false, reason: 'animation' };
          }
        }
      }
      if (entry.voxelMesh && entry.object.kind === 'voxel') {
        const mesh = voxelMeshResource(entry.object, entry);
        const volume = entry.object.voxel || {};
        const dims = volume.dimensions || [0, 0, 0];
        const cellSize = Math.max(1e-6, Number(volume.cellSize) || 1);
        const raytrace = wantRaytrace ? voxelRaytraceFor(entry.object, entry) : null;
        const shared = {
          kind: 'voxel',
          objectId: entry.object.id,
          model: entry.root,
          raytrace,
          opacity: clamp(Number(entry.displayOpacity ?? entry.object.opacity ?? 1), 0, 1),
          cull: true,
          lighting: objectLighting(entry.object),
          priority: Number(entry.priority) || 0,
          entry,
          voxelOutlineMode: entry.voxelOutline === 'blocks' ? 1
            : (entry.voxelOutline === 'edges' ? 2 : (entry.voxelOutline === 'regions' ? 3 : 0)),
          voxelOutlineWidth: VOXEL_OUTLINE_WIDTH,
          voxelCellSize: cellSize,
          voxelHalfExtent: [
            (Number(dims[0]) || 0) * 0.5 * cellSize,
            (Number(dims[1]) || 0) * 0.5 * cellSize,
            (Number(dims[2]) || 0) * 0.5 * cellSize,
          ],
          voxel: true,
          voxelTextured: mesh.textured === true,
          renderType: 'opaque',
          voxelAlphaMode: Number(mesh.voxelAlphaMode) || 0,
          depthWrite: true,
          blend: Number(entry.displayOpacity ?? entry.object.opacity ?? 1) < 0.999,
        };
        if (mesh.mode === 'groups') {
          const sortedGroups = (mesh.groups || []).slice();
          const view = context.camera ? M4.multiply(context.camera.view, entry.root) : null;
          const groupDepth = (group) => {
            if (!view || !group.centroid) return 0;
            return M4.transformPoint(view, group.centroid[0], group.centroid[1], group.centroid[2])[2];
          };
          const opaqueGroups = sortedGroups.filter((group) => group.renderType === 'opaque');
          const cutoutGroups = sortedGroups.filter((group) => group.renderType === 'cutout');
          const translucentGroups = sortedGroups.filter((group) => group.renderType === 'translucent')
            .sort((a, b) => groupDepth(b) - groupDepth(a));
          for (const group of [...opaqueGroups, ...cutoutGroups, ...translucentGroups]) {
            const renderType = group.renderType || 'opaque';
            objects.push({
              ...shared,
              mesh: group.resource,
              record: group,
              voxelTextured: group.textured === true,
              voxel: true,
              renderType,
              voxelAlphaMode: renderType === 'translucent' ? 2 : (renderType === 'cutout' ? 1 : 0),
              depthWrite: renderType !== 'translucent',
              blend: renderType === 'translucent' || Number(entry.displayOpacity ?? entry.object.opacity ?? 1) < 0.999,
              cull: renderType === 'opaque' || group.cullBackfaces === true,
            });
          }
          continue;
        }
        objects.push({ ...shared, mesh: mesh.resource, record: mesh });
        continue;
      }
      if (entry.meshMaterial && entry.object.kind === 'cube') {
        const mesh = materialBoxMesh(entry.object, entry.material);
        objects.push({
          objectId: entry.object.id,
          model: entry.root,
          opacity: clamp(Number(entry.displayOpacity ?? entry.object.opacity ?? 1), 0, 1),
          mesh: mesh.resource,
          material: entry.material || null,
          record: mesh,
          lighting: objectLighting(entry.object),
          priority: Number(entry.priority) || 0,
          entry,
        });
        continue;
      }
      if (entry.side === 'sides' && entry.object.kind === 'extrusion') {
        const mesh = sideMesh(entry.object);
        if (!mesh) return { ok: false, reason: 'mesh' };
        objects.push({
          objectId: entry.object.id,
          model: entry.root,
          opacity: clamp(Number(entry.displayOpacity ?? entry.object.opacity ?? 1), 0, 1),
          mesh: mesh.resource,
          material: entry.material || null,
          record: mesh,
          lighting: objectLighting(entry.object),
          priority: Number(entry.priority) || 0,
          entry,
        });
        continue;
      }
      const prepared = resources.get(entry.object.id);
      if (!prepared) return { ok: false, reason: reasons.get(entry.object.id) || 'pending' };
      // Editor/Rendered toggles or a graph appearing/disappearing can briefly
      // leave the old surface cached until the async prepare pass replaces it.
      if (prepared.flatMaterial && style !== 'rendered') return { ok: false, reason: 'pending' };
      if (!prepared.flatMaterial && style === 'rendered' && flatMaterialRaster(entry.object, style)) {
        return { ok: false, reason: 'pending' };
      }
      if (activePlan?.items?.length) {
        const baseOpacity = clamp(Number(entry.displayOpacity ?? entry.object.opacity ?? 1), 0, 1);
        const displayParts = entry.displayParts && typeof entry.displayParts === 'object'
          ? entry.displayParts
          : {};
        const partStates = entry.partStates && typeof entry.partStates === 'object'
          ? entry.partStates
          : {};
        for (const item of activePlan.items) {
          let model;
          let opacity = baseOpacity;
          if (item.type === 'part') {
            const state = partStates[item.key];
            if (state?.hidden) continue;
            if (state?.opacity != null) opacity *= clamp(Number(state.opacity), 0, 1);
            if (opacity <= 0.0001) continue;
            const matrix = displayParts[item.key];
            const deltaParent = matrix ? matrixTo2x3(matrix) : IDENTITY_2X3;
            const parent = item.parentMatrix;
            const inverse = parent ? M2.invert(parent) : null;
            const deltaUser = parent && inverse
              ? M2.multiply(M2.multiply(parent, deltaParent), inverse)
              : deltaParent;
            model = M4.multiply(entry.root, M4.lift(M2.multiply(deltaUser, item.affine)));
          } else {
            model = M4.multiply(entry.root, item.baseModel);
          }
          objects.push({
            objectId: entry.object.id,
            model,
            opacity,
            resource: item.resource,
            depthWrite: opacity >= 0.999,
            lighting: objectLighting(entry.object),
            priority: Number(entry.priority) || 0,
            entry,
          });
        }
        continue;
      }
      const padding = normalizePadding(prepared.padding);
      const size = entry.object.size || [100, 100];
      if (prepared.flatMaterial) updateFlatMaterialTexture(prepared, entry.object);
      // The baked texture carries margin for part geometry that animates
      // outside the viewBox; expand the quad by that same margin and shift it
      // so the original document rect stays in the same world position.
      const model = M4.multiply(
        M4.multiply(entry.root, M4.translate(-padding.left, -padding.top, 0)),
        M4.scale(size[0] + padding.left + padding.right, size[1] + padding.top + padding.bottom, 1),
      );
      const opacity = clamp(Number(entry.displayOpacity ?? entry.object.opacity ?? 1), 0, 1);
      const shadowTextures = entry.shadowLightmap ? ensureShadowMapTextures(entry.shadowLightmap) : null;
      objects.push({
        objectId: entry.object.id,
        model,
        opacity,
        resource: prepared.resource,
        depthWrite: opacity >= 0.999,
        shadowMap: shadowTextures?.mapA || null,
        shadowMap2: shadowTextures?.mapB || null,
        grid: shadowTextures?.mapA ? (entry.shadowLightmap?.grid || 32) : 0,
        lighting: objectLighting(entry.object),
        priority: Number(entry.priority) || 0,
        entry,
      });
    }
    return { ok: true, objects };
  }

  function render({ entries, camera, width, height, viewport = null, style = 'editor', clearColor = null, lighting = null, voxelTextures = null, shaderPack = null, raytracing = null, renderScale = 1, cameraEffect = null }) {
    if (camera.nearClip === false && camera.type !== 'fisheye') {
      return { ok: false, reason: 'fisheye' };
    }
    // Drop bands whose object left the scene: the mesh cache is keyed by id and
    // would otherwise keep every extrusion ever rendered until reload.
    if (meshes.size) {
      const live = new Set((entries || []).map((entry) => entry.object.id));
      for (const [id, record] of meshes) {
        if (live.has(id)) continue;
        backend.deleteMesh(record.resource);
        meshes.delete(id);
      }
    }
    if (typeof backend.setVoxelTextures === 'function' && voxelTextures) {
      backend.setVoxelTextures(voxelTextures);
    }
    const renderStarted = performance.now();
    const built = buildObjects(entries || [], style, { camera, width, height, raytracing: Boolean(raytracing?.enabled) });
    lastBuildMs = performance.now() - renderStarted;
    if (!built.ok) return built;
    const inverseView = M4.invert(camera.view);
    const cameraPos = inverseView
      ? [inverseView[12], inverseView[13], inverseView[14]]
      : [0, 0, 0];
    const result = backend.render({
      objects: built.objects,
      view: camera.view,
      camera: makeGpuCamera(camera, camera.height || height),
      width,
      height,
      viewport,
      flipY: true,
      clearColor,
      lighting,
      cameraPos,
      depthTest: true,
      shaderPack,
      voxelTextures,
      raytracing,
      renderScale,
      cameraEffect,
    });
    lastRaytracing = result.raytracing || null;
    lastBackendMs = Number(result.frameMs) || 0;
    lastRenderMs = performance.now() - renderStarted;
    const backendInfo = typeof backend.measure === 'function' ? backend.measure() : null;
    return {
      ok: true,
      drawCalls: result.drawCalls,
      frameMs: lastRenderMs,
      backendMs: lastBackendMs,
      buildMs: lastBuildMs,
      objects: built.objects.length,
      shaderPack: result.shaderPack || backendInfo?.shaderPack || null,
      shaderPackError: backendInfo?.shaderPackError || null,
      raytracing: result.raytracing || lastRaytracing,
      preview: result.preview || null,
      cameraEffectApplied: result.cameraEffect === true,
    };
  }

  function pick({ entries, camera, width, height, viewport = null, style = 'editor', x, y }) {
    const built = buildObjects(entries || [], style, { camera, width, height });
    if (!built.ok) return null;
    const ray = camera.rayFromScreen(x, y);
    // rayFromScreen returns a view-space ray; model and mesh points have to be
    // brought into the same space before their plane/triangle tests mean
    // anything. Mixing world models with a view ray made every retained pick
    // miss and let the rectangular bounds fallback answer instead.
    let best = null;
    const consider = (object, t) => {
      const priority = Number(object.entry.priority) || 0;
      if (!best || priority > best.priority || (priority === best.priority && t < best.t)) {
        best = { objectId: object.objectId, priority, t };
      }
    };
    for (const object of built.objects) {
      const modelView = M4.multiply(camera.view, object.model);
      if (object.mesh) {
        const t = object.record.data
          ? rayMeshHit(object.record.data, modelView, ray, 16)
          : rayMeshHit(object.record.positions, modelView, ray);
        if (t != null) consider(object, t);
        continue;
      }
      const resource = object.resource;
      const normal = [modelView[8], modelView[9], modelView[10]];
      const denom = normal[0] * ray.direction[0]
        + normal[1] * ray.direction[1]
        + normal[2] * ray.direction[2];
      if (Math.abs(denom) < 1e-9) continue;
      const t = ((modelView[12] - ray.origin[0]) * normal[0]
        + (modelView[13] - ray.origin[1]) * normal[1]
        + (modelView[14] - ray.origin[2]) * normal[2]) / denom;
      if (!(t > 0)) continue;
      const inverseModelView = M4.invert(modelView);
      if (!inverseModelView) continue;
      const local = M4.transformPoint(
        inverseModelView,
        ray.origin[0] + ray.direction[0] * t,
        ray.origin[1] + ray.direction[1] * t,
        ray.origin[2] + ray.direction[2] * t,
      );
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
          const view = M4.transformPoint(modelView, u, v, 0);
          const projected = camera.projectView(view[0], view[1], view[2]);
          if (!projected) { points.length = 0; break; }
          points.push(projected);
        }
        if (points.length !== 4) continue;
        let inside = false;
        for (let i = 0, j = 3; i < 4; j = i++) {
          const a = points[i];
          const b = points[j];
          if ((a[1] > y) !== (b[1] > y) && x < ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
        }
        if (!inside) continue;
      }
      consider(object, t);
    }
    return best?.objectId || null;
  }

  function dispose() {
    for (const prepared of resources.values()) {
      disposePartPlan(prepared.partPlan);
      if (prepared.resource) backend.deleteTexture(prepared.resource);
    }
    resources.clear();
    for (const record of meshes.values()) backend.deleteMesh(record.resource);
    meshes.clear();
    for (const record of boxMeshes.values()) backend.deleteMesh(record.resource);
    boxMeshes.clear();
    for (const record of voxelMeshes.values()) {
      for (const resource of disposeVoxelResources(record)) backend.deleteMesh(resource);
    }
    voxelMeshes.clear();
    for (const record of shadowMaps.values()) {
      if (record.mapA) backend.deleteTexture(record.mapA);
      if (record.mapB) backend.deleteTexture(record.mapB);
    }
    shadowMaps.clear();
    backend.dispose?.();
  }

  function measure() {
    return {
      bakeTarget,
      partBucketCap,
      partUpdates,
      partUpdateMs: Math.round(partUpdateMs * 10) / 10,
      partPlans,
      partPlanBakes,
      partPlanMs: Math.round(partPlanMs * 10) / 10,
      partPlanBucket,
      ...backend.measure(),
      resources: resources.size,
      meshes: meshes.size,
      reasons: [...new Set(reasons.values())],
      prepared: prepareCount,
      voxelChunks: [...voxelMeshes.values()].reduce((sum, record) => sum + (record.mode === 'chunks' ? record.chunks.size : 0), 0),
      voxelChunkBuilds,
      voxelMeshMs: Math.round(voxelMeshMs * 10) / 10,
      voxelUploadMs: Math.round(voxelUploadMs * 10) / 10,
      raytracing: lastRaytracing,
      lastBuildMs: Math.round(lastBuildMs * 10) / 10,
      lastBackendMs: Math.round(lastBackendMs * 10) / 10,
      lastRenderMs: Math.round(lastRenderMs * 10) / 10,
    };
  }

  return {
    kind: 'webgl2-retained',
    supportsObjects,
    prepareObject,
    render,
    pick,
    flush: backend.flush,
    dispose,
    measure,
  };
}
