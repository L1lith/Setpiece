// Lili 3D renderer plugin.
//
// Owns a WebGL2 canvas/layer, loads the exported scene once, bakes each SVG
// asset once through the CPU reference, and draws retained textured quads or a
// material box mesh every Lili render pass. Entity properties (`x/y/z`,
// width/height/depth, rotation, scale, visible, opacity, renderPriority) are
// read directly; the plugin never imports editor code and never reparses SVG
// per frame except when a part-animation clip changes the artwork pose.
import { parseSvg, buildScene } from '../../engine/src/document.js';
import { userSpaceOf, artworkPlacement } from '../../engine/src/camera.js';
import { renderFrame } from '../../engine/src/frame.js';
import {
  normalizePadding,
  normalizePartTransforms,
  paddingPixels,
  contentPaddingForAnimations,
  matrixTo2x3 as matrixTo2x3Part,
} from '../../engine/src/animation-bounds.js';
import { MAX_SOURCE_PIXELS, MAX_SOURCE_SIDE } from '../../engine/src/resolution.js';
import { createImageDecoder } from '../../app/svg-images.js';
import { migrateSceneDocument, normalizeOptionalSections, defaultWorldSection } from '../../engine/src/scene-schema.js';
import {
  createEnvironmentFromRgba,
  decodeHdrEnvironment,
  environmentIrradianceSH,
} from '../../engine/src/hdr.js';
import { prepareLighting } from '../../engine/src/lighting.js';
import { lightObjectSpec } from '../../engine/src/light-objects.js';
import { buildBoxMesh } from '../../engine/src/material.js';
import { voxelMesh } from '../../engine/src/voxel.js';
import {
  sampleClip,
  blendSamples,
  applyObjectTracks,
  objectPartPlaces,
  objectOpacity,
  objectVisible,
} from '../../engine/src/animation.js';
import { createStateMachine, stateMachineBlendWeight } from '../../engine/src/state-machine.js';
import { sampleCameraAnimation, cameraAnimationDuration } from '../../engine/src/camera-animation.js';
import { createCameraRigState, cameraRigBaseMatricesFromScene } from '../../engine/src/camera-rig.js';
import {
  createTimelineEventTrackers,
  updateTimelineEventTracker,
} from '../../engine/src/timeline-events.js';
import {
  createCameraShotState,
  startCameraShot,
  stopCameraShot as stopCameraShotState,
  updateCameraShot,
  cameraShotSnapshot,
  cameraShotPresented,
  cameraShotLockInput,
} from '../../engine/src/camera-shot.js';
import {
  attachmentKey,
  createAttachmentState,
  resolveAttachments,
} from '../../engine/src/attachments.js';
import { createWebGL2Backend } from '../../runtime/backend-webgl2.js';
import * as M4 from '../../engine/src/mat4.js';
import * as M2 from '../../engine/src/matrix.js';
import { entityPosition, entityRotation, entityScale } from './coordinates.js';

const FALLBACK_MATERIAL = {
  id: 'setpiece-default-material',
  name: 'Default',
  kind: 'checker',
  preset: 'checker',
  tileSize: 100,
  rotation: 0,
  colorA: '#7b8ca3',
  colorB: '#7b8ca3',
  accent: '#9fb0c8',
};

function isSignalLike(value) {
  return value != null && typeof value === 'object'
    && typeof value.get === 'function' && typeof value.addListener === 'function';
}

function flattenEntities(entities) {
  if (!entities) return [];
  const direct = entities.deepFlat?.get?.();
  if (Array.isArray(direct)) return direct;
  const value = entities.get?.();
  if (!Array.isArray(value)) return [];
  const out = [];
  const walk = (item) => {
    if (item == null) return;
    if (isSignalLike(item) && item !== entities) {
      const nested = item.get();
      if (Array.isArray(nested)) nested.forEach(walk);
      return;
    }
    out.push(item);
  };
  value.forEach(walk);
  return out;
}

function parseCssColor(value, fallback = [123, 140, 163]) {
  const match = /^#([0-9a-f]{6})$/i.exec(String(value || '').trim());
  if (!match) return fallback;
  const int = parseInt(match[1], 16);
  return [int >> 16 & 255, int >> 8 & 255, int & 255];
}

function matrixTo2x3(matrix) {
  return [matrix[0], matrix[1], matrix[4], matrix[5], matrix[12], matrix[13]];
}

async function loadScene(scene, sceneUrl) {
  if (scene) return migrateSceneDocument(scene);
  if (!sceneUrl) throw new Error('setpiece renderer needs a scene or sceneUrl');
  const response = await fetch(sceneUrl);
  if (!response.ok) throw new Error(`scene load failed: ${response.status}`);
  return migrateSceneDocument(await response.json());
}

async function loadWorldEnvironment(world, manifest, sceneUrl) {
  const hdri = world?.hdri;
  if (!world?.lighting?.enabled || !hdri?.asset || hdri.lighting === false) return null;
  const meta = manifest?.[hdri.asset];
  if (!meta?.src) return null;
  const url = new URL(meta.src, sceneUrl || document.baseURI).href;
  const response = await fetch(url);
  if (!response.ok) throw new Error(`HDRI ${meta.src} failed: HTTP ${response.status}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  const hdr = await decodeHdrEnvironment(bytes, { name: meta.name || meta.src });
  if (hdr) return hdr.env;
  const bitmap = await createImageBitmap(new Blob([bytes], { type: meta.type || 'image/png' }));
  const width = Math.max(2, Math.min(2048, bitmap.width || 2));
  const height = Math.max(1, Math.round(width * (bitmap.height || 1) / Math.max(1, bitmap.width || 1)));
  const snapshot = document.createElement('canvas');
  snapshot.width = width;
  snapshot.height = height;
  const context = snapshot.getContext('2d');
  context.drawImage(bitmap, 0, 0, width, height);
  bitmap.close?.();
  const pixels = context.getImageData(0, 0, width, height);
  return createEnvironmentFromRgba(width, height, pixels.data, meta.name || meta.src);
}

export function createSetpiecePlugin(entities, options = {}) {
  let gameCore = null;
  let scene = null;
  let world = defaultWorldSection();
  let worldEnvironment = null;
  let worldEnvSH = null;
  let sceneUrl = options.sceneUrl ? new URL(options.sceneUrl, document.baseURI).href : null;
  let cameraRecords = new Map();
  let cameraClips = new Map();
  let activeCameraId = 'camera';
  let cameraAnimation = null;
  let cameraAnimationSession = 0;
  let timelineEventTrackers = createTimelineEventTrackers();
  let machineTimelineState = new Map();
  let timelineActionHandler = null;
  let attachments = [];
  let cameraShots = [];
  let cameraShotState = createCameraShotState();
  let cameraRig = options.cameraRig || null;
  let attachmentState = createAttachmentState();
  let attachmentResult = { matrices: new Map(), state: attachmentState, order: [], active: [] };
  let backend = null;
  let canvas = options.canvas || null;
  let ownsCanvas = false;
  let mounted = false;
  let ready = false;
  const records = new Map();
  const sceneLightsById = new Map();
  const materials = new Map();
  const machines = new Map();
  const materialOverrides = new Map();
  const partSignatures = new Map();
  const stats = { draws: 0, frameMs: 0, lastRender: null, errors: [] };

  const findEntity = (objectId) => flattenEntities(entities)
    .find((entity) => (entity.setpieceId || entity.sourceId || entity.id) === objectId);

  const ensureCanvas = () => {
    if (!canvas) {
      canvas = document.createElement('canvas');
      ownsCanvas = true;
      (options.container || document.body).appendChild(canvas);
      canvas.style.display = 'block';
      canvas.style.width = `${options.displayWidth || '100%'}`;
      canvas.style.height = `${options.displayHeight || '100%'}`;
    }
    const activeCamera = cameraRecords.get(activeCameraId) || scene?.camera || {};
    const resolution = activeCamera.resolution || [1280, 720];
    const defaultWidth = ownsCanvas ? resolution[0] : (canvas.width || resolution[0]);
    const defaultHeight = ownsCanvas ? resolution[1] : (canvas.height || resolution[1]);
    canvas.width = Math.max(1, Math.round(options.width || defaultWidth));
    canvas.height = Math.max(1, Math.round(options.height || defaultHeight));
    return canvas;
  };

  const prepareObject = async (object) => {
    const id = object.id;
    if (object.kind === 'light') return;
    if (object.kind === 'shape') {
      const [w, h] = object.plane?.size || object.size || [100, 100];
      const resource = await backend.prepareSolid({
        color: parseCssColor(object.plane?.fill),
        width: w,
        height: h,
      });
      records.set(id, {
        object,
        kind: 'quad',
        resource,
        width: Number(w) || 100,
        height: Number(h) || 100,
        placement: artworkPlacement({ viewBox: [0, 0, Number(w) || 100, Number(h) || 100] }),
      });
      return;
    }
    if (object.kind === 'cube') {
      const material = materials.get(object.materialId) || FALLBACK_MATERIAL;
      const geometry = buildBoxMesh(object.size || [100, 100, 100]);
      const mesh = backend.createMesh();
      backend.uploadMesh(mesh, geometry.positions, geometry.normals, geometry.uvs);
      records.set(id, {
        object,
        kind: 'mesh',
        mesh,
        material,
        width: Number(object.size?.[0]) || 100,
        height: Number(object.size?.[1]) || 100,
        depth: Number(object.size?.[2]) || 100,
      });
      return;
    }
    if (object.kind === 'voxel' && object.voxel) {
      const geometry = voxelMesh(object.voxel);
      const mesh = backend.createMesh();
      backend.uploadMesh(mesh, geometry.positions, geometry.normals, null, geometry.colors);
      records.set(id, {
        object,
        kind: 'mesh',
        mesh,
        material: null,
        width: Number(object.size?.[0]) || object.voxel.dimensions[0],
        height: Number(object.size?.[1]) || object.voxel.dimensions[1],
        depth: Number(object.size?.[2]) || object.voxel.dimensions[2],
      });
      return;
    }
    if (object.kind === 'extrusion') {
      // Extrusion caps/bands need the editor's contour + side-colour pipeline.
      // Skip cleanly here instead of drawing a wrong untextured box.
      stats.errors.push(`extrusion ${id} is not supported by the runtime renderer yet`);
      return;
    }
    if (!object.asset) return;
    const meta = scene.assets?.[object.asset];
    if (!meta?.src) throw new Error(`missing asset ${object.asset}`);
    const url = new URL(meta.src, sceneUrl || document.baseURI).href;
    const response = await fetch(url);
    if (!response.ok) throw new Error(`asset ${meta.src} failed: HTTP ${response.status}`);
    const contentType = meta.type || response.headers.get('content-type') || '';
    if (/svg/i.test(contentType) || /\.svg(?:$|[?#])/i.test(url)) {
      const text = await response.text();
      const doc = parseSvg(text);
      const [uw, uh] = userSpaceOf(doc);
      const longest = Math.max(doc.width, doc.height, 1);
      const scale = Math.min(
        (Number(options.bakeSize) || 1024) / longest,
        Math.sqrt(MAX_SOURCE_PIXELS / Math.max(1, doc.width * doc.height)),
        MAX_SOURCE_SIDE / longest,
      );
      const decodeImage = await createImageDecoder(doc, { baseUrl: url });
      const authored = normalizePartTransforms(object.partTransforms);
      const padding = normalizePadding(contentPaddingForAnimations({
        doc,
        decodeImage,
        objectId: id,
        animations: scene.animations || [],
        partTransforms: authored,
      }));
      const px = paddingPixels(doc, padding);
      const flat = buildScene(doc, {
        viewMatrix: [scale, 0, 0, scale, px.left * scale, px.top * scale],
        decodeImage,
      });
      const texWidth = Math.max(1, Math.round(((Number(doc.width) || 1) + px.left + px.right) * scale));
      const texHeight = Math.max(1, Math.round(((Number(doc.height) || 1) + px.top + px.bottom) * scale));
      const resource = await backend.prepareSvg({
        flat,
        transforms: Object.keys(authored).length ? authored : undefined,
        texWidth,
        texHeight,
        width: uw,
        height: uh,
      });
      records.set(id, {
        object,
        kind: 'quad',
        resource,
        width: uw,
        height: uh,
        placement: artworkPlacement({ viewBox: [0, 0, uw, uh] }),
        padding,
        flat,
        texWidth,
        texHeight,
      });
      return;
    }
    const bitmap = await createImageBitmap(new Blob([await response.arrayBuffer()], { type: contentType }));
    const resource = await backend.prepareRaster({ bitmap, width: bitmap.width, height: bitmap.height });
    const width = Number(object.size?.[0]) || bitmap.width;
    const height = Number(object.size?.[1]) || bitmap.height;
    resource.width = width;
    resource.height = height;
    records.set(id, {
      object,
      kind: 'quad',
      resource,
      width,
      height,
      placement: artworkPlacement({ viewBox: [0, 0, width, height] }),
    });
  };

  const updateAttachments = (dt = 0) => {
    const baseMatrices = new Map();
    for (const entity of flattenEntities(entities)) {
      const objectId = entity.setpieceId || entity.sourceId || entity.id;
      if (!objectId) continue;
      baseMatrices.set(
        attachmentKey('object', objectId),
        M4.composeMatrix(entityPosition(entity), entityRotation(entity), entityScale(entity)),
      );
    }
    for (const [id, record] of cameraRecords) {
      baseMatrices.set(
        attachmentKey('camera', id),
        Array.isArray(record.matrix) && record.matrix.length === 16 ? record.matrix : M4.identity(),
      );
    }
    attachmentResult = resolveAttachments({
      attachments,
      baseMatrices,
      state: attachmentState,
      dt,
      lockedYaws: cameraRig?.lockedYaws?.() || null,
    });
    attachmentState = attachmentResult.state;
    return attachmentResult;
  };

  const mount = async (core = null) => {
    gameCore = core;
    scene = await loadScene(options.scene, sceneUrl);
    if (!sceneUrl && options.sceneUrl) sceneUrl = new URL(options.sceneUrl, document.baseURI).href;
    const sections = normalizeOptionalSections(scene);
    world = sections.world || defaultWorldSection();
    const cameraList = Array.isArray(scene.cameras) && scene.cameras.length
      ? scene.cameras
      : [{ id: 'camera', name: 'Camera', ...(scene.camera || {}) }];
    cameraRecords = new Map(cameraList.map((camera) => [camera.id, camera]));
    activeCameraId = cameraRecords.has(scene.activeCameraId)
      ? scene.activeCameraId
      : ([...cameraRecords.keys()][0] || 'camera');
    cameraClips = new Map((sections.cameraAnimations || []).map((clip) => [clip.id, clip]));
    attachments = (sections.attachments || []).map((entry) => JSON.parse(JSON.stringify(entry)));
    cameraShots = (sections.cameraShots || []).map((entry) => JSON.parse(JSON.stringify(entry)));
    cameraShotState = createCameraShotState();
    attachmentState = createAttachmentState();
    // Seed follow state from the authored scene before the level loader has
    // populated entities, so the first Lili tick continues from the same pose
    // the editor Play runtime starts with instead of snapping after movement.
    if (attachments.length) {
      const seedMatrices = new Map();
      for (const object of scene.objects || []) {
        seedMatrices.set(
          attachmentKey('object', object.id),
          Array.isArray(object.matrix) && object.matrix.length === 16 ? object.matrix : M4.identity(),
        );
      }
      for (const [id, record] of cameraRecords) {
        seedMatrices.set(
          attachmentKey('camera', id),
          Array.isArray(record.matrix) && record.matrix.length === 16 ? record.matrix : M4.identity(),
        );
      }
      attachmentState = resolveAttachments({
        attachments,
        baseMatrices: seedMatrices,
        state: attachmentState,
        dt: 0,
      }).state;
    }
    if (!cameraRig) {
      cameraRig = createCameraRigState({
        attachments,
        cameraTurnConfig: sections.play?.cameraTurn,
        baseMatrices: cameraRigBaseMatricesFromScene(scene),
      });
    }
    cameraAnimation = null;
    worldEnvironment = await loadWorldEnvironment(world, scene.assets, sceneUrl).catch((error) => {
      stats.errors.push(`world HDRI: ${error.message || error}`);
      return null;
    });
    worldEnvSH = worldEnvironment && world?.hdri?.lighting !== false
      ? environmentIrradianceSH(worldEnvironment, world?.hdri?.rotation || 0)
      : null;
    for (const material of scene.materials || []) materials.set(material.id, material);
    const canvasElement = ensureCanvas();
    backend = createWebGL2Backend(canvasElement, {
      alpha: true,
      clearColor: options.clearColor || [0, 0, 0, 0],
    });
    const clips = new Map((scene.animations || []).map((clip) => [clip.id, clip]));
    for (const machine of scene.stateMachines || []) {
      if (!machine.objectId) continue;
      machines.set(machine.objectId, createStateMachine(machine, { clips }));
    }
    sceneLightsById.clear();
    for (const object of scene.objects || []) {
      if (object.kind === 'light') sceneLightsById.set(object.id, object);
    }
    await Promise.all((scene.objects || []).map((object) => prepareObject(object).catch((error) => {
      stats.errors.push(`${object.id}: ${error.message || error}`);
    })));
    updateAttachments(0);
    ready = true;
    mounted = true;
    return true;
  };

  const emitTimelineFired = (fired, clip) => {
    if (!fired?.length) return;
    for (const entry of fired) {
      const payload = {
        clipId: clip?.id || null,
        eventId: entry.event?.id || null,
        name: entry.event?.name || entry.event?.id || null,
        edge: entry.edge,
        action: entry.action || null,
        time: Number((entry.time || 0).toFixed(6)),
      };
      gameCore?.events?.emit?.('setpiece-timelineEvent', payload);
      try {
        timelineActionHandler?.(payload);
      } catch (error) {
        stats.errors.push(`timeline event ${payload.eventId}: ${error.message || error}`);
      }
    }
  };

  const runClipEvents = (events, clip, nextTime, options = {}) => {
    if (!events?.length) return [];
    const fired = updateTimelineEventTracker(
      timelineEventTrackers,
      options.key,
      events,
      nextTime,
      {
        loop: options.loop,
        duration: options.duration,
        restart: options.restart === true,
      },
    );
    emitTimelineFired(fired, clip);
    return fired;
  };

  const tick = (timing = {}) => {
    if (!mounted) return;
    const dt = Math.max(0, Math.min(0.1, Number(timing?.delta) / 1000 || 0));
    if (dt <= 0) return;
    if (cameraAnimation?.playing) {
      const clip = cameraClips.get(cameraAnimation.clipId);
      if (clip) {
        const duration = cameraAnimationDuration(clip);
        cameraAnimation.time += dt * cameraAnimation.speed;
        if (cameraAnimation.time >= duration) {
          if (cameraAnimation.loop) {
            cameraAnimation.time %= duration;
          } else {
            cameraAnimation.time = duration;
            cameraAnimation.playing = false;
            gameCore?.events?.emit?.('setpiece-cameraAnimationEnd', { clipId: cameraAnimation.clipId });
          }
        }
        if (clip.events?.length) {
          runClipEvents(clip.events, clip, cameraAnimation.time, {
            key: `camera:${clip.id}:${cameraAnimation.session || 0}`,
            loop: cameraAnimation.loop,
            duration,
          });
        }
      }
    }
    for (const [objectId, machine] of machines) {
      const entity = findEntity(objectId);
      if (!entity) continue;
      const previous = machine.state;
      const velocity = entity.velocity || {};
      const speed = Math.hypot(Number(velocity.x) || 0, Number(velocity.z) || 0);
      machine.update(dt, {
        speed,
        grounded: entity.grounded === true,
        moving: speed > 1,
        jumping: (Number(velocity.y) || 0) > 1,
        inputJump: false,
        jump: false,
      });
      if (machine.state !== previous) {
        const detail = {
          objectId,
          objectName: entity.name || objectId,
          from: previous,
          to: machine.state,
          clip: machine.sample().clip?.id || null,
        };
        gameCore?.events?.emit?.('setpiece-animation', detail);
      }
      const mapping = machine.sample();
      const clip = mapping.clip;
      if (clip?.events?.length) {
        const previousTracker = machineTimelineState.get(objectId);
        const same = previousTracker && previousTracker.state === mapping.state && previousTracker.clipId === clip.id;
        const epoch = same ? previousTracker.epoch : (previousTracker?.epoch || 0) + 1;
        machineTimelineState.set(objectId, {
          state: mapping.state,
          clipId: clip.id,
          epoch,
          time: mapping.time,
        });
        runClipEvents(clip.events, clip, mapping.time, {
          key: `machine:${objectId}:${mapping.state}:${clip.id}:${epoch}`,
          loop: mapping.loop !== false,
          duration: Math.max(1e-4, Number(clip.duration) || 1),
        });
      }
    }
    updateAttachments(dt);
    if (cameraShotState.active) {
      const defaultResult = baseCurrentCamera();
      const shotUpdate = updateCameraShot(cameraShotState, dt, {
        defaultPose: defaultResult.spec,
        cameraFor: (cameraId) => cameraRecords.get(cameraId) || null,
        clipFor: (cameraId, animationId) => {
          const clip = cameraClips.get(animationId);
          return clip && (!clip.cameraId || clip.cameraId === cameraId) ? clip : null;
        },
      });
      emitShotEvents(shotUpdate.events);
    }
  };

  const sampleFor = (objectId) => {
    const machine = machines.get(objectId);
    if (!machine) return null;
    const mapping = machine.sample();
    const speed = Number(mapping.speed) || 1;
    let sample = mapping.clip ? sampleClip(mapping.clip, mapping.time * speed) : null;
    if (mapping.previousClip && mapping.blend > 0 && mapping.blendRemaining > 0) {
      const previousSample = sampleClip(mapping.previousClip, mapping.previousTime * speed);
      const weight = stateMachineBlendWeight(mapping);
      sample = blendSamples(previousSample, sample, weight);
    }
    return { mapping, sample };
  };

  const updatePartTexture = (record, objectId, parts) => {
    if (!record.flat || !record.resource || parts == null) return false;
    const authored = normalizePartTransforms(record.object?.partTransforms);
    const transforms = {};
    for (const [part, matrix] of Object.entries(parts)) {
      const animated = matrixTo2x3Part(matrix);
      transforms[part] = authored[part] ? M2.multiply(animated, authored[part]) : animated;
    }
    for (const [part, matrix] of Object.entries(authored)) {
      if (!transforms[part]) transforms[part] = matrix;
    }
    const signature = JSON.stringify(transforms);
    if (partSignatures.get(objectId) === signature) return false;
    partSignatures.set(objectId, signature);
    try {
      const result = renderFrame(record.flat, {
        transforms,
        width: record.texWidth,
        height: record.texHeight,
        background: null,
      });
      backend.updateTexture(record.resource, result.image);
      return true;
    } catch (error) {
      stats.errors.push(`part animation ${objectId}: ${error.message || error}`);
      return false;
    }
  };

  const buildDrawList = (camera) => {
    const list = [];
    for (const entity of flattenEntities(entities)) {
      if (entity?.visible === false) continue;
      const objectId = entity.setpieceId || entity.sourceId || entity.id;
      const record = records.get(objectId);
      if (!record) continue;
      const position = entityPosition(entity);
      const rotation = entityRotation(entity);
      const scale = entityScale(entity);
      const baseMatrix = M4.composeMatrix(position, rotation, scale);
      const animation = sampleFor(objectId);
      const tracks = animation?.sample?.objects?.get(objectId) || null;
      const parts = animation?.sample ? objectPartPlaces(animation.sample, objectId) : null;
      const attached = attachmentResult.active.find((entry) => entry.childKey === attachmentKey('object', objectId));
      const matrix = attached ? attached.matrix : applyObjectTracks(baseMatrix, tracks);
      const opacity = Math.max(0, Math.min(1, objectOpacity(tracks, Number(entity.opacity ?? 1))));
      const visible = objectVisible(tracks, entity.visible !== false);
      if (!visible) continue;
      let draw;
      if (record.kind === 'mesh') {
        draw = {
          objectId,
          mesh: record.mesh,
          model: matrix,
          material: materialOverrides.get(objectId) || record.material,
          opacity,
          priority: Number(entity.renderPriority) || 0,
        };
      } else {
        if (parts) updatePartTexture(record, objectId, parts);
        const padding = normalizePadding(record.padding);
        const model = M4.multiply(
          M4.multiply(matrix, record.placement),
          M4.multiply(
            M4.translate(-padding.left, -padding.top, 0),
            M4.scale(
              record.width + padding.left + padding.right,
              record.height + padding.top + padding.bottom,
              1,
            ),
          ),
        );
        draw = {
          objectId,
          resource: record.resource,
          model,
          opacity,
          priority: Number(entity.renderPriority) || 0,
        };
      }
      const viewPoint = M4.transformPoint(camera.view, matrix[12], matrix[13], matrix[14]);
      if (record.kind === 'mesh') {
        // Match the editor's solid painter key: a large floor cube's centre can
        // sit nearer the camera than a prop standing on it, so mesh entries use
        // the farthest view-space AABB corner and stay behind what sits on top.
        const modelView = M4.multiply(camera.view, matrix);
        const hx = (Number(record.width) || 0) / 2;
        const hy = (Number(record.height) || 0) / 2;
        const hz = (Number(record.depth) || 0) / 2;
        let far = -Infinity;
        for (const sx of [-1, 1]) {
          for (const sy of [-1, 1]) {
            for (const sz of [-1, 1]) {
              far = Math.max(far, M4.transformPoint(modelView, sx * hx, sy * hy, sz * hz)[2]);
            }
          }
        }
        draw.depth = far;
      } else {
        draw.depth = viewPoint[2];
      }
      list.push(draw);
    }
    list.sort((a, b) => (a.priority - b.priority) || (b.depth - a.depth));
    return list;
  };

  const baseCurrentCamera = () => {
    const base = cameraRecords.get(activeCameraId) || scene?.camera || {};
    if (!cameraAnimation) {
      const solved = attachmentResult.active.find((entry) => (
        entry.childKey === attachmentKey('camera', activeCameraId)
      ));
      if (solved) {
        return {
          spec: {
            ...base,
            matrix: solved.matrix.slice(),
            resolution: Array.isArray(base.resolution) ? base.resolution.slice() : base.resolution,
          },
          animation: null,
          attachment: {
            id: solved.id,
            parent: solved.parent,
            positionLag: solved.positionLag,
            rotationLag: solved.rotationLag,
            rotationMode: solved.rotationMode || 'parent',
            lockedYaw: solved.lockedYaw ?? null,
          },
        };
      }
      return { spec: base, animation: null, attachment: null };
    }
    const clip = cameraClips.get(cameraAnimation.clipId);
    if (!clip) return { spec: base, animation: null, attachment: null };
    const effectiveClip = cameraAnimation.loop ? clip : { ...clip, loop: false };
    const sampled = sampleCameraAnimation(effectiveClip, base, cameraAnimation.time);
    return {
      spec: sampled.camera,
      animation: {
        clipId: clip.id,
        time: sampled.time,
        playing: cameraAnimation.playing,
        loop: cameraAnimation.loop,
        speed: cameraAnimation.speed,
        finished: sampled.finished,
      },
      attachment: null,
    };
  };

  const emitShotEvents = (events = []) => {
    for (const event of events) {
      if (!event?.type) continue;
      const { type, ...payload } = event;
      gameCore?.events?.emit?.(`setpiece-${type}`, payload);
    }
  };

  const cameraShotDefaultPose = () => {
    const active = cameraShotState.active;
    const returnId = active?.returnCameraId || activeCameraId;
    if (returnId === activeCameraId) return baseCurrentCamera().spec;
    const record = cameraRecords.get(returnId) || {};
    const solved = attachmentResult.active.find((entry) => (
      entry.childKey === attachmentKey('camera', returnId)
    ));
    return solved ? { ...record, matrix: solved.matrix.slice() } : { ...record };
  };

  const playCameraShot = (shotId) => {
    const shot = cameraShots.find((entry) => entry.id === shotId);
    if (!shot) return false;
    const defaultPose = cameraShotDefaultPose();
    const currentPose = cameraShotPresented(cameraShotState) || defaultPose;
    const result = startCameraShot(cameraShotState, shot, {
      currentPose,
      defaultPose,
      defaultCameraId: activeCameraId,
      cameraFor: (cameraId) => cameraRecords.get(cameraId) || null,
      clipFor: (cameraId, animationId) => {
        const clip = cameraClips.get(animationId);
        return clip && (!clip.cameraId || clip.cameraId === cameraId) ? clip : null;
      },
    });
    if (!result) return false;
    emitShotEvents(result.events);
    return true;
  };

  const stopCameraShot = () => {
    if (!cameraShotState.active) return false;
    const result = stopCameraShotState(cameraShotState, {
      currentPose: cameraShotPresented(cameraShotState),
      defaultPose: cameraShotDefaultPose(),
    });
    emitShotEvents(result.events);
    return result.stopped === true;
  };

  const currentCamera = () => {
    const base = baseCurrentCamera();
    const shotPose = cameraShotPresented(cameraShotState);
    if (!shotPose) return { ...base, shot: cameraShotSnapshot(cameraShotState) };
    return {
      ...base,
      spec: {
        ...base.spec,
        ...shotPose,
        matrix: shotPose.matrix.slice(),
        resolution: Array.isArray(shotPose.resolution) ? shotPose.resolution.slice() : base.spec.resolution,
      },
      shot: cameraShotSnapshot(cameraShotState),
    };
  };

  const render = () => {
    if (!mounted || !ready || !backend) return null;
    const { spec } = currentCamera();
    const view = M4.invert(Array.isArray(spec.matrix) && spec.matrix.length === 16
      ? spec.matrix
      : M4.identity());
    const lens = spec.lens === 'orthographic' ? 'orthographic' : 'perspective';
    const camera = {
      type: lens,
      lens,
      view,
      width: canvas.width,
      height: canvas.height,
      fov: Number(spec.fov) || 48,
      orthoHeight: Number(spec.orthoHeight) || 360,
    };
    const objects = buildDrawList(camera);
    const inverseView = M4.invert(view);
    const cameraPos = inverseView
      ? [inverseView[12], inverseView[13], inverseView[14]]
      : [0, 0, 0];
    const lightSpecs = [];
    for (const entity of flattenEntities(entities)) {
      if (entity?.visible === false) continue;
      const objectId = entity.setpieceId || entity.sourceId || entity.id;
      const lightObject = sceneLightsById.get(objectId);
      if (!lightObject) continue;
      const baseMatrix = M4.composeMatrix(
        entityPosition(entity),
        entityRotation(entity),
        entityScale(entity),
      );
      const animation = sampleFor(objectId);
      const tracks = animation?.sample?.objects?.get(objectId) || null;
      const attached = attachmentResult.active.find((entry) => (
        entry.childKey === attachmentKey('object', objectId)
      ));
      const matrix = attached ? attached.matrix : applyObjectTracks(baseMatrix, tracks);
      const spec = lightObjectSpec(lightObject, matrix, tracks);
      if (spec) lightSpecs.push(spec);
    }
    const lighting = world?.lighting?.enabled
      ? prepareLighting(world, worldEnvironment, { envSH: worldEnvSH, extraLights: lightSpecs })
      : null;
    const result = backend.render({
      objects,
      view,
      camera,
      width: canvas.width,
      height: canvas.height,
      flipY: true,
      lighting,
      cameraPos,
    });
    stats.draws = result.drawCalls;
    stats.frameMs = result.frameMs;
    stats.lastRender = { objects: objects.length, ...result };
    return stats.lastRender;
  };

  const unmount = async () => {
    mounted = false;
    ready = false;
    if (ownsCanvas && canvas?.remove) canvas.remove();
    backend = null;
    gameCore = null;
  };

  return {
    mount,
    unmount,
    tick,
    render,
    tickPriority: 200,
    renderPriority: 200,
    types: ['renderer', 'setpiece-renderer'],
    get canvas() { return canvas; },
    get scene() { return scene; },
    setAnimationParameter(objectId, name, value) {
      machines.get(objectId)?.setParameter(name, value);
    },
    triggerAnimation(objectId, name) {
      machines.get(objectId)?.trigger(name);
    },
    animationState(objectId) {
      const machine = machines.get(objectId);
      return machine ? machine.snapshot() : null;
    },
    cameras() {
      return [...cameraRecords.values()].map((camera) => ({
        id: camera.id,
        name: camera.name || camera.id,
        active: camera.id === activeCameraId,
      }));
    },
    cameraAnimations() {
      return [...cameraClips.values()].map((clip) => ({
        id: clip.id,
        name: clip.name || clip.id,
        cameraId: clip.cameraId || null,
        duration: cameraAnimationDuration(clip),
        loop: clip.loop !== false,
      }));
    },
    setCamera(cameraId) {
      if (!cameraRecords.has(cameraId)) return false;
      activeCameraId = cameraId;
      cameraAnimation = null;
      return true;
    },
    playCameraAnimation(clipId, opts = {}) {
      const clip = cameraClips.get(clipId);
      if (!clip) return false;
      if (opts.cameraId && cameraRecords.has(opts.cameraId)) activeCameraId = opts.cameraId;
      else if (clip.cameraId && cameraRecords.has(clip.cameraId)) activeCameraId = clip.cameraId;
      const speed = Number(opts.speed);
      cameraAnimationSession += 1;
      cameraAnimation = {
        clipId,
        time: 0,
        playing: true,
        session: cameraAnimationSession,
        speed: Number.isFinite(speed) && Math.abs(speed) > 1e-6 ? speed : 1,
        loop: opts.loop == null ? clip.loop !== false : Boolean(opts.loop),
      };
      return true;
    },
    stopCameraAnimation() {
      if (!cameraAnimation) return false;
      cameraAnimation = null;
      return true;
    },
    cameraRigState() {
      return cameraRig?.snapshot?.(activeCameraId) || null;
    },
    cameraShots() {
      return cameraShots.map((shot) => JSON.parse(JSON.stringify(shot)));
    },
    playCameraShot,
    stopCameraShot,
    cameraShotState() {
      return cameraShotSnapshot(cameraShotState);
    },
    inputLocked() {
      return cameraShotLockInput(cameraShotState);
    },
    setCameraRig(rig) {
      cameraRig = rig || cameraRig;
      return cameraRig;
    },
    setTimelineActionHandler(handler) {
      timelineActionHandler = typeof handler === 'function' ? handler : null;
      return timelineActionHandler;
    },
    attachmentState() {
      const { attachment } = currentCamera();
      return {
        cameraAttached: Boolean(attachment),
        cameraAttachment: attachment || null,
        active: attachmentResult.active.map((entry) => ({
          id: entry.id,
          child: entry.child,
          parent: entry.parent,
          matrix: entry.matrix.slice(),
          positionLag: entry.positionLag,
          rotationLag: entry.rotationLag,
          rotationMode: entry.rotationMode || 'parent',
          lockedYaw: entry.lockedYaw ?? null,
        })),
      };
    },
    cameraState() {
      const { spec, animation, attachment, shot } = currentCamera();
      return {
        cameraId: activeCameraId,
        animation,
        attachment: attachment || null,
        attached: Boolean(attachment),
        locked: attachment?.rotationMode === 'locked',
        cameraTurn: cameraRig?.snapshot?.(activeCameraId) || null,
        shot: shot || cameraShotSnapshot(cameraShotState),
        camera: {
          ...spec,
          matrix: Array.isArray(spec.matrix) ? spec.matrix.slice() : spec.matrix,
          resolution: Array.isArray(spec.resolution) ? spec.resolution.slice() : spec.resolution,
        },
      };
    },
    setMaterialOverride(objectId, material) {
      if (material == null) materialOverrides.delete(objectId);
      else materialOverrides.set(objectId, { ...FALLBACK_MATERIAL, ...material });
    },
    resize(width, height) {
      if (!canvas) return;
      canvas.width = Math.max(1, Math.round(width));
      canvas.height = Math.max(1, Math.round(height));
      if (!mounted) return;
      render();
    },
    measure() {
      return {
        mounted,
        ready,
        canvas: canvas ? [canvas.width, canvas.height] : null,
        objects: records.size,
        materials: materials.size,
        draws: stats.draws,
        frameMs: stats.frameMs,
        lastRender: stats.lastRender,
        world: {
          lightingActive: Boolean(world?.lighting?.enabled),
          hdriLoaded: Boolean(worldEnvironment),
          lights: world?.lighting?.lights?.length || 0,
        },
        camera: {
          activeCameraId,
          cameras: cameraRecords.size,
          animation: cameraAnimation ? { ...cameraAnimation } : null,
          attached: Boolean(currentCamera().attachment),
          attachmentId: currentCamera().attachment?.id || null,
          locked: currentCamera().attachment?.rotationMode === 'locked',
          cameraTurn: cameraRig?.snapshot?.(activeCameraId) || null,
          shot: cameraShotSnapshot(cameraShotState),
        },
        cameraRig: cameraRig ? cameraRig.snapshot(activeCameraId) : null,
        attachments: attachments.length,
        errors: stats.errors.slice(),
      };
    },
  };
}
