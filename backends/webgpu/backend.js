// WebGPU retained-geometry backend.
//
// Assets with only solid fills are baked by the compute rasterizer and stay as
// sampled textures that share one GPU bake per asset. Assets that use paint or
// layer features the vector path does not implement yet are baked through the
// CPU reference instead, reported in `fallbackReasons`, and rendered through
// the same retained-quad pass. The frame loop never parses SVG or rasterizes a
// path on either path.

import { renderFrame } from '../../engine/src/frame.js';
import {
  createWebGPUDevice,
  loadShaders,
  createBakePipelines,
  createQuadPipeline,
  bakeVectorGeometry,
  uploadRGBA,
} from './bake.js';
import { buildObjectGeometry } from './geometry.js';

const CLEAR = { r: 0.05, g: 0.055, b: 0.06, a: 1 };

export async function createWebGPUBackend(canvas) {
  const { device, adapter } = await createWebGPUDevice();
  // Load and compile the shaders before taking the canvas's WebGPU context.
  // If a shader fails, the runtime can still fall back to WebGL2 on the same
  // canvas; once getContext('webgpu') succeeds, the canvas cannot switch APIs.
  const shaders = await loadShaders();
  const bakePipelines = createBakePipelines(device, shaders);

  const context = canvas.getContext('webgpu');
  if (!context) throw new Error('canvas has no WebGPU context');
  const format = navigator.gpu.getPreferredCanvasFormat();
  context.configure({ device, format, alphaMode: 'opaque' });
  const quad = createQuadPipeline(device, shaders, format);
  const sampler = device.createSampler({
    magFilter: 'linear',
    minFilter: 'linear',
    addressModeU: 'clamp-to-edge',
    addressModeV: 'clamp-to-edge',
  });

  const frameBuffer = device.createBuffer({
    size: 112,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });
  const frameBindGroup = device.createBindGroup({
    layout: quad.pipeline.getBindGroupLayout(0),
    entries: [{ binding: 0, resource: { buffer: frameBuffer } }],
  });
  const objectLayout = quad.pipeline.getBindGroupLayout(1);

  const state = {
    drawCalls: 0,
    frameMs: 0,
    gpuBakeMs: 0,
    cpuBakeMs: 0,
    gpuVectorTextures: 0,
    bakedTextures: 0,
    vectorFills: 0,
    vectorSegments: 0,
    fallbackReasons: new Set(),
    lost: false,
  };
  device.lost.then(() => { state.lost = true; });

  function countResource(texture) {
    return { texture, view: texture.createView() };
  }

  function prepareSvg(source) {
    const { flat, commands, texWidth, texHeight, width, height } = source;
    const geometry = buildObjectGeometry(commands, texWidth, texHeight);
    if (geometry.supported) {
      const result = bakeVectorGeometry(
        device, bakePipelines, geometry, texWidth, texHeight,
      );
      return result.then((baked) => {
        state.gpuBakeMs += baked.bakeMs;
        state.gpuVectorTextures += 1;
        state.vectorFills += baked.stats.fills;
        state.vectorSegments += baked.stats.segments;
        return {
          width,
          height,
          texWidth,
          texHeight,
          ...countResource(baked.texture),
          mode: 'vector',
          bakeMs: baked.bakeMs,
          reasons: [],
        };
      });
    }

    const started = performance.now();
    const result = renderFrame(flat, {
      width: texWidth,
      height: texHeight,
      background: null,
    });
    const texture = uploadRGBA(device, result.image.data, texWidth, texHeight);
    const bakeMs = performance.now() - started;
    state.cpuBakeMs += bakeMs;
    state.bakedTextures += 1;
    for (const reason of geometry.reasons) state.fallbackReasons.add(reason);
    return Promise.resolve({
      width,
      height,
      texWidth,
      texHeight,
      ...countResource(texture),
      mode: 'baked',
      bakeMs,
      reasons: geometry.reasons,
    });
  }

  function prepareRaster({ bitmap, width, height }) {
    const texture = device.createTexture({
      size: [width, height],
      format: 'rgba8unorm',
      usage: GPUTextureUsage.TEXTURE_BINDING
        | GPUTextureUsage.COPY_DST
        | GPUTextureUsage.RENDER_ATTACHMENT,
    });
    device.queue.copyExternalImageToTexture(
      { source: bitmap, flipY: false },
      { texture, premultipliedAlpha: false },
      [width, height],
    );
    return Promise.resolve({
      width,
      height,
      texWidth: width,
      texHeight: height,
      ...countResource(texture),
      mode: 'raster',
      bakeMs: 0,
      reasons: [],
    });
  }

  function prepareSolid({ color, width, height }) {
    const data = new Uint8ClampedArray(4 * 4);
    for (let index = 0; index < data.length; index += 4) {
      data[index] = color[0];
      data[index + 1] = color[1];
      data[index + 2] = color[2];
      data[index + 3] = 255;
    }
    const texture = uploadRGBA(device, data, 2, 2);
    return Promise.resolve({
      width,
      height,
      texWidth: 2,
      texHeight: 2,
      ...countResource(texture),
      mode: 'solid',
      bakeMs: 0,
      reasons: [],
    });
  }

  function createObject(object) {
    const data = new ArrayBuffer(80);
    const floats = new Float32Array(data);
    floats.set(object.model, 0);
    floats[16] = object.opacity;
    const uniform = device.createBuffer({
      size: 80,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(uniform, 0, data);
    const bindGroup = device.createBindGroup({
      layout: objectLayout,
      entries: [
        { binding: 0, resource: { buffer: uniform } },
        { binding: 1, resource: object.resource.view },
        { binding: 2, resource: sampler },
      ],
    });
    return { uniform, bindGroup };
  }

  function render({ objects, view, camera, width, height }) {
    const started = performance.now();
    const frameData = new ArrayBuffer(112);
    const floats = new Float32Array(frameData);
    const integers = new Uint32Array(frameData);
    floats.set(view, 0);
    floats[16] = width;
    floats[17] = height;
    floats[18] = width / (2 * Math.tan((camera.fov * Math.PI) / 360));
    floats[19] = height / Math.max(camera.orthoHeight, 1e-6);
    integers[20] = camera.lens === 'orthographic' ? 1 : 0;
    floats[21] = 0.05;
    floats[22] = 100000;
    integers[23] = 0;
    integers[24] = 0;
    device.queue.writeBuffer(frameBuffer, 0, frameData);

    const encoder = device.createCommandEncoder();
    const pass = encoder.beginRenderPass({
      colorAttachments: [{
        view: context.getCurrentTexture().createView(),
        loadOp: 'clear',
        storeOp: 'store',
        clearValue: CLEAR,
      }],
    });
    pass.setPipeline(quad.pipeline);
    pass.setBindGroup(0, frameBindGroup);
    state.drawCalls = 0;
    for (const object of objects) {
      if (!object.handle) continue;
      pass.setBindGroup(1, object.handle.bindGroup);
      pass.draw(6);
      state.drawCalls += 1;
    }
    pass.end();
    device.queue.submit([encoder.finish()]);
    state.frameMs = performance.now() - started;
    return { drawCalls: state.drawCalls, frameMs: state.frameMs };
  }

  async function flush() {
    await device.queue.onSubmittedWorkDone();
  }

  function measure() {
    return {
      drawCalls: state.drawCalls,
      frameMs: state.frameMs,
      gpuBakeMs: state.gpuBakeMs,
      cpuBakeMs: state.cpuBakeMs,
      bakeMs: state.gpuBakeMs + state.cpuBakeMs,
      gpuVectorTextures: state.gpuVectorTextures,
      bakedTextures: state.bakedTextures,
      vectorFills: state.vectorFills,
      vectorSegments: state.vectorSegments,
      fallbackReasons: [...state.fallbackReasons].sort(),
      lost: state.lost,
    };
  }

  return {
    kind: 'webgpu',
    adapterInfo: adapter.info ? {
      vendor: adapter.info.vendor || '',
      architecture: adapter.info.architecture || '',
      device: adapter.info.device || '',
      description: adapter.info.description || '',
    } : null,
    prepareSvg,
    prepareRaster,
    prepareSolid,
    createObject,
    render,
    flush,
    measure,
  };
}
