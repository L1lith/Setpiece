// WebGL2 retained textured-plane backend.
//
// This is the original runtime path, moved behind the same backend interface as
// the WebGPU renderer so the playable fallback is selected at boot instead of
// duplicated. Assets are baked once through the CPU reference and uploaded as
// textures; the frame loop only updates uniforms and issues one quad draw per
// object.

import { renderFrame } from '../engine/src/frame.js';

const VERTEX_SOURCE = `#version 300 es
  layout(location = 0) in vec2 a_position;
  layout(location = 1) in vec2 a_uv;
  uniform mat4 u_view;
  uniform mat4 u_model;
  uniform vec2 u_viewport;
  uniform float u_focal;
  uniform float u_ortho_scale;
  uniform int u_ortho;
  uniform float u_near;
  uniform float u_far;
  uniform int u_flip_y;
  out vec2 v_uv;

  void main() {
    vec4 view = u_view * u_model * vec4(a_position, 0.0, 1.0);
    if (view.z < u_near) {
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      return;
    }
    float depth = (view.z - u_near) / max(u_far - u_near, 1e-6) * 2.0 - 1.0;
    if (u_ortho == 1) {
      gl_Position = vec4(
        view.x * 2.0 * u_ortho_scale / u_viewport.x,
        view.y * 2.0 * u_ortho_scale / u_viewport.y,
        depth, 1.0);
    } else {
      // Keep the perspective divide in w so WebGL interpolates UVs
      // projectively. Dividing here and setting w=1 made varyings affine per
      // triangle, which bent straight texture lines at oblique angles.
      gl_Position = vec4(
        view.x * 2.0 * u_focal / u_viewport.x,
        view.y * 2.0 * u_focal / u_viewport.y,
        depth * view.z,
        view.z);
    }
    v_uv = vec2(a_uv.x, u_flip_y == 1 ? 1.0 - a_uv.y : a_uv.y);
  }`;

const FRAGMENT_SOURCE = `#version 300 es
  precision highp float;
  uniform sampler2D u_texture;
  uniform float u_opacity;
  in vec2 v_uv;
  out vec4 outColor;
  void main() {
    vec4 color = texture(u_texture, v_uv);
    outColor = vec4(color.rgb, color.a * u_opacity);
  }`;

function compile(gl, type, source) {
  const shader = gl.createShader(type);
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    throw new Error(gl.getShaderInfoLog(shader) || 'shader compilation failed');
  }
  return shader;
}

export function createWebGL2Backend(canvas, options = {}) {
  const gl = canvas.getContext('webgl2', {
    alpha: options.alpha === true,
    antialias: false,
    premultipliedAlpha: false,
    preserveDrawingBuffer: false,
    powerPreference: 'high-performance',
  });
  if (!gl) throw new Error('WebGL2 is required by the runtime');

  const program = gl.createProgram();
  gl.attachShader(program, compile(gl, gl.VERTEX_SHADER, VERTEX_SOURCE));
  gl.attachShader(program, compile(gl, gl.FRAGMENT_SHADER, FRAGMENT_SOURCE));
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    throw new Error(gl.getProgramInfoLog(program) || 'shader link failed');
  }
  const uniforms = {
    view: gl.getUniformLocation(program, 'u_view'),
    model: gl.getUniformLocation(program, 'u_model'),
    viewport: gl.getUniformLocation(program, 'u_viewport'),
    focal: gl.getUniformLocation(program, 'u_focal'),
    orthoScale: gl.getUniformLocation(program, 'u_ortho_scale'),
    ortho: gl.getUniformLocation(program, 'u_ortho'),
    near: gl.getUniformLocation(program, 'u_near'),
    far: gl.getUniformLocation(program, 'u_far'),
    flipY: gl.getUniformLocation(program, 'u_flip_y'),
    texture: gl.getUniformLocation(program, 'u_texture'),
    opacity: gl.getUniformLocation(program, 'u_opacity'),
  };

  const quad = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, quad);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([
    0, 0, 0, 1,
    1, 0, 1, 1,
    1, 1, 1, 0,
    0, 0, 0, 1,
    1, 1, 1, 0,
    0, 1, 0, 0,
  ]), gl.STATIC_DRAW);
  const vao = gl.createVertexArray();
  gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, quad);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 16, 0);
  gl.enableVertexAttribArray(1);
  gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 16, 8);
  gl.bindVertexArray(null);

  gl.useProgram(program);
  gl.uniform1i(uniforms.texture, 0);
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
  gl.disable(gl.DEPTH_TEST);
  gl.depthMask(false);
  const clear = options.clearColor || [0.05, 0.055, 0.06, 1];
  gl.clearColor(clear[0], clear[1], clear[2], clear[3]);

  const state = { drawCalls: 0, frameMs: 0, bakeMs: 0 };

  function uploadTexture(raster, bitmap = null) {
    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    if (bitmap) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, bitmap);
    } else {
      gl.texImage2D(
        gl.TEXTURE_2D, 0, gl.RGBA,
        raster.texWidth ?? raster.width, raster.texHeight ?? raster.height, 0,
        gl.RGBA, gl.UNSIGNED_BYTE, raster.data,
      );
    }
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return texture;
  }

  function prepareSvg({ flat, texWidth, texHeight, width, height }) {
    const started = performance.now();
    const result = renderFrame(flat, {
      width: texWidth,
      height: texHeight,
      background: null,
    });
    const texture = uploadTexture(result.image);
    const bakeMs = performance.now() - started;
    state.bakeMs += bakeMs;
    return Promise.resolve({
      width,
      height,
      texWidth,
      texHeight,
      texture,
      image: result.image,
      mode: 'baked',
      bakeMs,
      reasons: [],
    });
  }

  function prepareRaster({ bitmap, width, height }) {
    return Promise.resolve({
      width,
      height,
      texWidth: width,
      texHeight: height,
      texture: uploadTexture(null, bitmap),
      image: bitmap ? null : null,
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
    return Promise.resolve({
      width,
      height,
      texWidth: 2,
      texHeight: 2,
      texture: uploadTexture({ texWidth: 2, texHeight: 2, data }),
      image: { width: 2, height: 2, data },
      mode: 'solid',
      bakeMs: 0,
      reasons: [],
    });
  }

  function createObject() {
    return null;
  }

  function render({ objects, view, camera, width, height, viewport = null, flipY = false }) {
    const started = performance.now();
    if (viewport) {
      gl.viewport(viewport.x ?? 0, viewport.y ?? 0, viewport.width ?? viewport.w, viewport.height ?? viewport.h);
    } else {
      gl.viewport(0, 0, width, height);
    }
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(program);
    gl.bindVertexArray(vao);
    const focal = width / (2 * Math.tan((camera.fov * Math.PI) / 360));
    const orthoScale = height / Math.max(camera.orthoHeight, 1e-6);
    gl.uniformMatrix4fv(uniforms.view, false, new Float32Array(view));
    gl.uniform2f(uniforms.viewport, width, height);
    gl.uniform1f(uniforms.focal, focal);
    gl.uniform1f(uniforms.orthoScale, orthoScale);
    gl.uniform1i(uniforms.ortho, camera.lens === 'orthographic' ? 1 : 0);
    gl.uniform1f(uniforms.near, 0.05);
    gl.uniform1f(uniforms.far, 100000);
    gl.uniform1i(uniforms.flipY, flipY ? 1 : 0);
    state.drawCalls = 0;
    for (const object of objects) {
      gl.uniformMatrix4fv(uniforms.model, false, new Float32Array(object.model));
      gl.uniform1f(uniforms.opacity, object.opacity);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, object.resource.texture);
      gl.drawArrays(gl.TRIANGLES, 0, 6);
      state.drawCalls += 1;
    }
    gl.bindVertexArray(null);
    state.frameMs = performance.now() - started;
    return { drawCalls: state.drawCalls, frameMs: state.frameMs };
  }

  function flush() {
    gl.finish();
    return Promise.resolve();
  }

  function measure() {
    return {
      drawCalls: state.drawCalls,
      frameMs: state.frameMs,
      bakeMs: state.bakeMs,
      gpuBakeMs: 0,
      cpuBakeMs: state.bakeMs,
      gpuVectorTextures: 0,
      bakedTextures: 0,
      vectorFills: 0,
      vectorSegments: 0,
      fallbackReasons: [],
      lost: false,
    };
  }

  return {
    kind: 'webgl2',
    prepareSvg,
    prepareRaster,
    prepareSolid,
    createObject,
    render,
    flush,
    measure,
  };
}
