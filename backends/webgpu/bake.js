// WebGPU device, pipeline and bake helpers.
//
// The bake is deliberately outside the frame loop: path records and segments
// are uploaded once, coverage is produced by a compute pass, and the result is
// a normal sampled texture. Camera motion afterwards only updates uniforms.

const SHADER_NAMES = ['rasterizer.wgsl', 'composite.wgsl', 'finalize.wgsl', 'quad.wgsl', 'pick.wgsl'];
const shaderBase = new URL('./', import.meta.url);
let shaderCache = null;

export async function loadShaders() {
  if (!shaderCache) {
    shaderCache = Promise.all(SHADER_NAMES.map(async (name) => {
      const response = await fetch(new URL(name, shaderBase));
      if (!response.ok) throw new Error(`shader ${name} failed: HTTP ${response.status}`);
      return response.text();
    })).then(([rasterizer, composite, finalize, quad, pick]) => ({
      rasterizer, composite, finalize, quad, pick,
    }));
  }
  return shaderCache;
}

export function createPickPipeline(device, shaders, format) {
  const module = shaderModule(device, 'object-pick', shaders.pick);
  const pipeline = device.createRenderPipeline({
    label: 'object-pick',
    layout: 'auto',
    vertex: { module, entryPoint: 'vertexMain' },
    fragment: { module, entryPoint: 'fragmentMain', targets: [{ format }] },
    primitive: { topology: 'triangle-list' },
  });
  return { module, pipeline };
}

export async function createWebGPUDevice() {
  if (typeof navigator === 'undefined' || !navigator.gpu) {
    throw new Error('WebGPU unavailable (a secure context and navigator.gpu are required)');
  }
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) throw new Error('no WebGPU adapter');
  const device = await adapter.requestDevice();
  return { adapter, device };
}

function shaderModule(device, label, code) {
  const module = device.createShaderModule({ label, code });
  return module;
}

export function createBakePipelines(device, shaders) {
  const coverage = device.createComputePipeline({
    label: 'path-coverage',
    layout: 'auto',
    compute: {
      module: shaderModule(device, 'path-coverage', shaders.rasterizer),
      entryPoint: 'main',
    },
  });
  const composite = device.createComputePipeline({
    label: 'path-composite',
    layout: 'auto',
    compute: {
      module: shaderModule(device, 'path-composite', shaders.composite),
      entryPoint: 'main',
    },
  });
  const finalize = device.createComputePipeline({
    label: 'path-finalize',
    layout: 'auto',
    compute: {
      module: shaderModule(device, 'path-finalize', shaders.finalize),
      entryPoint: 'main',
    },
  });
  return { coverage, composite, finalize };
}

export function createQuadPipeline(device, shaders, format, options = {}) {
  const module = shaderModule(device, 'retained-quad', shaders.quad);
  const premultiplied = options.premultiplied === true;
  const blend = premultiplied
    ? {
      color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
      alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
    }
    : {
      color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' },
      alpha: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' },
    };
  const pipeline = device.createRenderPipeline({
    label: premultiplied ? 'retained-quad-premultiplied' : 'retained-quad',
    layout: 'auto',
    vertex: { module, entryPoint: 'vertexMain' },
    fragment: {
      module,
      entryPoint: premultiplied ? 'fragmentMainPremultiplied' : 'fragmentMain',
      targets: [{ format, blend }],
    },
    primitive: { topology: 'triangle-list' },
  });
  return { module, pipeline };
}

function emptyTexture(device, width, height) {
  return device.createTexture({
    size: [width, height],
    format: 'rgba8unorm',
    usage: GPUTextureUsage.STORAGE_BINDING
      | GPUTextureUsage.TEXTURE_BINDING
      | GPUTextureUsage.COPY_DST
      | GPUTextureUsage.COPY_SRC,
  });
}

function compositeUniforms(fill, textureWidth, textureHeight) {
  const data = new ArrayBuffer(48);
  const u32 = new Uint32Array(data);
  const f32 = new Float32Array(data);
  u32[0] = fill.x;
  u32[1] = fill.y;
  u32[2] = fill.width;
  u32[3] = fill.height;
  u32[4] = fill.rowWords;
  u32[5] = textureWidth;
  u32[6] = textureHeight;
  u32[7] = 0;
  f32[8] = fill.color[0];
  f32[9] = fill.color[1];
  f32[10] = fill.color[2];
  f32[11] = fill.color[3];
  return data;
}

/**
 * Bake retained fills into an rgba8unorm texture.
 *
 * Buffers are reused between fills and submissions are ordered on the queue,
 * so `writeBuffer` for fill N+1 cannot race fill N's compute passes.
 */
export async function bakeVectorGeometry(device, pipelines, geometry, width, height) {
  const texture = emptyTexture(device, width, height);
  const started = typeof performance !== 'undefined' ? performance.now() : Date.now();

  const fills = geometry.fills || [];
  if (fills.length === 0) {
    // No draws: the buffer is zero-initialized, so finalize produces a
    // transparent texture and the object still has a valid sample source.
    const targetBuffer = device.createBuffer({
      size: Math.max(16, width * height * 16),
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    const finalizeUniform = device.createBuffer({
      size: 16,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(finalizeUniform, 0, new Uint32Array([width, height, 0, 0]));
    const bindGroup = device.createBindGroup({
      layout: pipelines.finalize.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: targetBuffer } },
        { binding: 1, resource: texture.createView() },
        { binding: 2, resource: { buffer: finalizeUniform } },
      ],
    });
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginComputePass();
    pass.setPipeline(pipelines.finalize);
    pass.setBindGroup(0, bindGroup);
    pass.dispatchWorkgroups(Math.ceil(width / 8), Math.ceil(height / 8));
    pass.end();
    device.queue.submit([encoder.finish()]);
    await device.queue.onSubmittedWorkDone();
    targetBuffer.destroy();
    finalizeUniform.destroy();
    return {
      texture,
      width,
      height,
      bakeMs: (typeof performance !== 'undefined' ? performance.now() : Date.now()) - started,
      stats: { fills: 0, bands: 0, segments: 0 },
    };
  }

  let maxCoverageWords = 1;
  let maxRecordBytes = 32;
  let maxSegmentBytes = 48;
  let maxUniformBytes = 48;
  let totalBands = 0;
  let totalSegments = 0;
  for (const fill of fills) {
    maxCoverageWords = Math.max(maxCoverageWords, fill.rowWords * fill.height);
    maxRecordBytes = Math.max(maxRecordBytes, fill.records.byteLength);
    maxSegmentBytes = Math.max(maxSegmentBytes, fill.segments.byteLength);
    maxUniformBytes = Math.max(maxUniformBytes, fill.uniforms.byteLength);
    totalBands += fill.bandCount;
    totalSegments += fill.segmentCount;
  }

  const coverageBuffer = device.createBuffer({
    size: maxCoverageWords * 4,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
  });
  const recordBuffer = device.createBuffer({
    size: maxRecordBytes,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
  });
  const segmentBuffer = device.createBuffer({
    size: maxSegmentBytes,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
  });
  const uniformBuffer = device.createBuffer({
    size: maxUniformBytes,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
  });
  const compositeBuffer = device.createBuffer({
    size: 48,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });
  const finalizeBuffer = device.createBuffer({
    size: 16,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });
  const targetBuffer = device.createBuffer({
    size: Math.max(16, width * height * 16),
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
  });

  const coverageBindGroup = device.createBindGroup({
    layout: pipelines.coverage.getBindGroupLayout(0),
    entries: [
      { binding: 0, resource: { buffer: uniformBuffer } },
      { binding: 1, resource: { buffer: recordBuffer } },
      { binding: 2, resource: { buffer: segmentBuffer } },
      { binding: 3, resource: { buffer: coverageBuffer } },
    ],
  });
  const compositeBindGroup = device.createBindGroup({
    layout: pipelines.composite.getBindGroupLayout(0),
    entries: [
      { binding: 0, resource: { buffer: compositeBuffer } },
      { binding: 1, resource: { buffer: coverageBuffer } },
      { binding: 2, resource: { buffer: targetBuffer } },
    ],
  });
  const finalizeBindGroup = device.createBindGroup({
    layout: pipelines.finalize.getBindGroupLayout(0),
    entries: [
      { binding: 0, resource: { buffer: targetBuffer } },
      { binding: 1, resource: texture.createView() },
      { binding: 2, resource: { buffer: finalizeBuffer } },
    ],
  });

  for (const fill of fills) {
    device.queue.writeBuffer(uniformBuffer, 0, fill.uniforms);
    device.queue.writeBuffer(recordBuffer, 0, fill.records);
    device.queue.writeBuffer(segmentBuffer, 0, fill.segments);
    device.queue.writeBuffer(compositeBuffer, 0, compositeUniforms(fill, width, height));

    const encoder = device.createCommandEncoder();
    const coveragePass = encoder.beginComputePass();
    coveragePass.setPipeline(pipelines.coverage);
    coveragePass.setBindGroup(0, coverageBindGroup);
    coveragePass.dispatchWorkgroups(
      Math.ceil(fill.rowWords / 8),
      Math.ceil(fill.height / 8),
      fill.bandCount,
    );
    coveragePass.end();

    const compositePass = encoder.beginComputePass();
    compositePass.setPipeline(pipelines.composite);
    compositePass.setBindGroup(0, compositeBindGroup);
    compositePass.dispatchWorkgroups(
      Math.ceil(fill.width / 8),
      Math.ceil(fill.height / 8),
    );
    compositePass.end();
    device.queue.submit([encoder.finish()]);
  }

  device.queue.writeBuffer(finalizeBuffer, 0, new Uint32Array([width, height, 0, 0]));
  const finalizeEncoder = device.createCommandEncoder();
  const finalizePass = finalizeEncoder.beginComputePass();
  finalizePass.setPipeline(pipelines.finalize);
  finalizePass.setBindGroup(0, finalizeBindGroup);
  finalizePass.dispatchWorkgroups(Math.ceil(width / 8), Math.ceil(height / 8));
  finalizePass.end();
  device.queue.submit([finalizeEncoder.finish()]);

  await device.queue.onSubmittedWorkDone();

  coverageBuffer.destroy();
  recordBuffer.destroy();
  segmentBuffer.destroy();
  uniformBuffer.destroy();
  compositeBuffer.destroy();
  finalizeBuffer.destroy();
  targetBuffer.destroy();

  return {
    texture,
    width,
    height,
    bakeMs: (typeof performance !== 'undefined' ? performance.now() : Date.now()) - started,
    stats: { fills: fills.length, bands: totalBands, segments: totalSegments },
  };
}

export function uploadRGBA(device, data, width, height) {
  const texture = device.createTexture({
    size: [width, height],
    format: 'rgba8unorm',
    usage: GPUTextureUsage.TEXTURE_BINDING
      | GPUTextureUsage.COPY_DST
      | GPUTextureUsage.COPY_SRC,
  });
  device.queue.writeTexture(
    { texture },
    data,
    { bytesPerRow: width * 4, rowsPerImage: height },
    [width, height],
  );
  return texture;
}

export async function readTextureRGBA(device, texture, width, height) {
  const bytesPerRow = Math.ceil((width * 4) / 256) * 256;
  const buffer = device.createBuffer({
    size: bytesPerRow * height,
    usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
  });
  const encoder = device.createCommandEncoder();
  encoder.copyTextureToBuffer(
    { texture },
    { buffer, bytesPerRow, rowsPerImage: height },
    [width, height],
  );
  device.queue.submit([encoder.finish()]);
  await buffer.mapAsync(GPUMapMode.READ);
  const source = new Uint8Array(buffer.getMappedRange());
  const output = new Uint8Array(width * height * 4);
  const rowBytes = width * 4;
  for (let row = 0; row < height; row++) {
    output.set(source.subarray(row * bytesPerRow, row * bytesPerRow + rowBytes), row * rowBytes);
  }
  buffer.unmap();
  buffer.destroy();
  return output;
}
