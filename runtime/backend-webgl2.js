// WebGL2 retained textured-plane backend.
//
// This is the original runtime path, moved behind the same backend interface as
// the WebGPU renderer so the playable fallback is selected at boot instead of
// duplicated. Assets are baked once through the CPU reference and uploaded as
// textures; the frame loop only updates uniforms and issues one quad draw per
// object.

import { renderFrame } from '../engine/src/frame.js';
import { materialColors } from '../engine/src/material.js';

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
    // Depth must be affine in 1/view.z for the rasterizer's screen-space
    // interpolation: linear-in-z looked correct on small cubes but inverted
    // the 20-unit floor slab's top and bottom faces at grazing angles.
    float depth;
    if (u_ortho == 1) {
      depth = (view.z - u_near) / max(u_far - u_near, 1e-6) * 2.0 - 1.0;
    } else {
      depth = ((u_far + u_near) - (2.0 * u_far * u_near) / max(view.z, 1e-6))
        / max(u_far - u_near, 1e-6);
    }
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

// Extrusion side walls are one mesh per object: two triangles per contour edge,
// each corner carrying its own colour. The band is drawn with the depth test on
// so far walls cannot paint over near ones. The CPU path sorts the quads far to
// near per frame; a mesh cannot, because a wall's screen order changes with the
// camera and rebuilding the mesh per camera frame would defeat the retained
// path. The projection math is identical to the textured-quad program,
// including keeping the perspective divide in w.
const MESH_VERTEX_SOURCE = `#version 300 es
  layout(location = 0) in vec3 a_position;
  layout(location = 1) in vec3 a_normal;
  layout(location = 2) in vec2 a_uv;
  layout(location = 3) in vec4 a_color;
  uniform mat4 u_view;
  uniform mat4 u_model;
  uniform vec2 u_viewport;
  uniform float u_focal;
  uniform float u_ortho_scale;
  uniform int u_ortho;
  uniform float u_near;
  uniform float u_far;
  uniform float u_tile_size;
  uniform float u_rot_cos;
  uniform float u_rot_sin;
  out vec3 v_world;
  out vec3 v_normal;
  out vec2 v_uv;
  out vec2 v_matuv;
  out vec4 v_color;

  void main() {
    vec4 world = u_model * vec4(a_position, 1.0);
    vec4 view = u_view * world;
    if (view.z < u_near) {
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      return;
    }
    // Depth must be affine in 1/view.z for the rasterizer's screen-space
    // interpolation: linear-in-z looked correct on small cubes but inverted
    // the 20-unit floor slab's top and bottom faces at grazing angles.
    float depth;
    if (u_ortho == 1) {
      depth = (view.z - u_near) / max(u_far - u_near, 1e-6) * 2.0 - 1.0;
    } else {
      depth = ((u_far + u_near) - (2.0 * u_far * u_near) / max(view.z, 1e-6))
        / max(u_far - u_near, 1e-6);
    }
    if (u_ortho == 1) {
      gl_Position = vec4(
        view.x * 2.0 * u_ortho_scale / u_viewport.x,
        view.y * 2.0 * u_ortho_scale / u_viewport.y,
        depth, 1.0);
    } else {
      gl_Position = vec4(
        view.x * 2.0 * u_focal / u_viewport.x,
        view.y * 2.0 * u_focal / u_viewport.y,
        depth * view.z,
        view.z);
    }
    v_world = world.xyz;
    v_normal = mat3(u_model) * a_normal;
    v_uv = a_uv;
    v_color = a_color;
    // World-space material coordinates are linear in world position and the
    // dominant world-normal axis is constant on a flat face, so the checker/grid
    // plane projection can be done per vertex and interpolated perspective-
    // correctly. That leaves a few ALU ops per fragment instead of normalize +
    // axis switch + rotation, which matters on software GL and integrated GPUs.
    vec3 an = abs(mat3(u_model) * a_normal);
    vec2 p;
    if (an.y >= an.x && an.y >= an.z) p = vec2(world.x, world.z);
    else if (an.z >= an.x) p = vec2(world.x, world.y);
    else p = vec2(world.z, world.y);
    v_matuv = vec2(p.x * u_rot_cos - p.y * u_rot_sin,
                   p.x * u_rot_sin + p.y * u_rot_cos) / max(u_tile_size, 1e-4);
  }`;

// The material formula mirrors engine/src/material.js exactly. World position
// and normal are the inputs, so an object's scale changes how many tiles fit
// across it without changing the tile size on the surface.
function meshFragmentSource(mode) {
  const common = `#version 300 es
  precision highp float;
  uniform float u_opacity;
  uniform float u_tile_size;
  uniform float u_rot_cos;
  uniform float u_rot_sin;
  uniform vec3 u_color_a;
  uniform vec3 u_color_b;
  uniform vec3 u_color_accent;
  in vec3 v_world;
  in vec3 v_normal;
  in vec2 v_uv;
  in vec2 v_matuv;
  in vec4 v_color;
  out vec4 outColor;
`;
  if (mode === 'color') {
    return `${common}
  void main() {
    outColor = vec4(v_color.rgb, v_color.a * u_opacity);
  }`;
  }
  if (mode === 'checker') {
    return `${common}
  void main() {
    float parity = mod(floor(v_matuv.x) + floor(v_matuv.y), 2.0);
    outColor = vec4(parity < 0.5 ? u_color_a : u_color_b, u_opacity);
  }`;
  }
  if (mode === 'grid') {
    return `${common}
  void main() {
    float parity = mod(floor(v_matuv.x) + floor(v_matuv.y), 2.0);
    vec3 cell = parity < 0.5 ? u_color_a : u_color_b;
    float fu = fract(v_matuv.x);
    float fv = fract(v_matuv.y);
    if (fu < 0.055 || fv < 0.055) cell = u_color_accent;
    outColor = vec4(cell, u_opacity);
  }`;
  }
  return `${common}
  vec2 rotatePlane(vec2 p) {
    return vec2(p.x * u_rot_cos - p.y * u_rot_sin,
                p.x * u_rot_sin + p.y * u_rot_cos);
  }
  vec3 patternAt(vec2 uv) {
    float parity = mod(floor(uv.x) + floor(uv.y), 2.0);
    return parity < 0.5 ? u_color_a : u_color_b;
  }
  vec2 projectionUV(vec3 p, vec3 n) {
    float nx = abs(n.x);
    float ny = abs(n.y);
    float nz = abs(n.z);
    vec2 plane;
    if (ny >= nx && ny >= nz) plane = rotatePlane(vec2(p.x, p.z));
    else if (nz >= nx) plane = rotatePlane(vec2(p.x, p.y));
    else plane = rotatePlane(vec2(p.z, p.y));
    return plane / max(u_tile_size, 1e-4);
  }
  void main() {
    vec3 n = normalize(v_normal);
    vec3 weight = pow(abs(n), vec3(4.0));
    float total = max(weight.x + weight.y + weight.z, 1e-6);
    vec3 colour = patternAt(projectionUV(v_world, vec3(1.0, 0.0, 0.0))) * weight.x / total
      + patternAt(projectionUV(v_world, vec3(0.0, 1.0, 0.0))) * weight.y / total
      + patternAt(projectionUV(v_world, vec3(0.0, 0.0, 1.0))) * weight.z / total;
    outColor = vec4(colour, u_opacity);
  }`;
}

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
    preserveDrawingBuffer: Boolean(options.preserveDrawingBuffer),
    powerPreference: 'high-performance',
  });
  if (!gl) throw new Error('WebGL2 is required by the runtime');

  function linkProgram(vertexSource, fragmentSource) {
    const program = gl.createProgram();
    gl.attachShader(program, compile(gl, gl.VERTEX_SHADER, vertexSource));
    gl.attachShader(program, compile(gl, gl.FRAGMENT_SHADER, fragmentSource));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new Error(gl.getProgramInfoLog(program) || 'shader link failed');
    }
    return program;
  }
  function programUniforms(program) {
    return {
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
      materialMode: gl.getUniformLocation(program, 'u_material_mode'),
      materialPreset: gl.getUniformLocation(program, 'u_preset'),
      materialTileSize: gl.getUniformLocation(program, 'u_tile_size'),
      materialRotation: gl.getUniformLocation(program, 'u_rotation'),
      materialColorA: gl.getUniformLocation(program, 'u_color_a'),
      materialColorB: gl.getUniformLocation(program, 'u_color_b'),
      materialAccent: gl.getUniformLocation(program, 'u_color_accent'),
      rotCos: gl.getUniformLocation(program, 'u_rot_cos'),
      rotSin: gl.getUniformLocation(program, 'u_rot_sin'),
    };
  }

  const program = linkProgram(VERTEX_SOURCE, FRAGMENT_SOURCE);
  const uniforms = programUniforms(program);
  const meshPrograms = {};
  for (const mode of ['color', 'checker', 'grid', 'triplanar']) {
    const meshProgram = linkProgram(MESH_VERTEX_SOURCE, meshFragmentSource(mode));
    meshPrograms[mode] = { program: meshProgram, uniforms: programUniforms(meshProgram) };
  }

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

  // One VAO + VBO per extrusion band. The buffer is reused across depth-drag
  // rebuilds (bufferData replaces the contents) because a drag rebuilds the
  // band every pointer move; creating and deleting GL objects at that rate is
  // pure churn. `vertexCount` is what the render loop draws.
  function createMesh() {
    const buffer = gl.createBuffer();
    const meshVao = gl.createVertexArray();
    gl.bindVertexArray(meshVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    // Interleaved position vec3 + normal vec3 + uv vec2 + colour vec4 = 48 bytes.
    // Normals and UVs are present for the material path; extrusion colours keep
    // using the same vertex buffer instead of a second mesh layout.
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 48, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 48, 12);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 2, gl.FLOAT, false, 48, 24);
    gl.enableVertexAttribArray(3);
    gl.vertexAttribPointer(3, 4, gl.FLOAT, false, 48, 32);
    gl.bindVertexArray(null);
    return { mode: 'mesh', vao: meshVao, buffer, vertexCount: 0 };
  }

  function uploadMesh(resource, positions, normals = null, uvs = null, colors = null) {
    const count = Math.floor(positions.length / 3);
    const data = new Float32Array(count * 12);
    for (let i = 0; i < count; i++) {
      const base = i * 12;
      data[base] = positions[i * 3];
      data[base + 1] = positions[i * 3 + 1];
      data[base + 2] = positions[i * 3 + 2];
      data[base + 3] = normals ? normals[i * 3] : 0;
      data[base + 4] = normals ? normals[i * 3 + 1] : 0;
      data[base + 5] = normals ? normals[i * 3 + 2] : 1;
      data[base + 6] = uvs ? uvs[i * 2] : 0;
      data[base + 7] = uvs ? uvs[i * 2 + 1] : 0;
      data[base + 8] = colors ? colors[i * 4] : 1;
      data[base + 9] = colors ? colors[i * 4 + 1] : 1;
      data[base + 10] = colors ? colors[i * 4 + 2] : 1;
      data[base + 11] = colors ? colors[i * 4 + 3] : 1;
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, resource.buffer);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    resource.vertexCount = count;
    return resource;
  }

  function deleteMesh(resource) {
    if (!resource) return;
    gl.deleteBuffer(resource.buffer);
    gl.deleteVertexArray(resource.vao);
    resource.vertexCount = 0;
  }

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

  /** Upload a pre-rasterised image to a fresh texture (retained part layers). */
  function uploadImage(image) {
    if (!image?.data) return null;
    return uploadTexture(image);
  }

  function deleteTexture(resource) {
    if (!resource?.texture) return;
    gl.deleteTexture(resource.texture);
    resource.texture = null;
  }

  /** Replace an existing texture's pixels (animated parts keep one texture). */
  function updateTexture(resource, raster) {
    if (!resource?.texture || !raster?.data) return false;
    gl.bindTexture(gl.TEXTURE_2D, resource.texture);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(
      gl.TEXTURE_2D, 0, gl.RGBA,
      raster.texWidth ?? raster.width, raster.texHeight ?? raster.height, 0,
      gl.RGBA, gl.UNSIGNED_BYTE, raster.data,
    );
    return true;
  }

  function prepareSvg({ flat, texWidth, texHeight, width, height, transforms = null }) {
    const started = performance.now();
    const result = renderFrame(flat, {
      transforms: transforms || undefined,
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

  function render({ objects, view, camera, width, height, viewport = null, flipY = false, clearColor = null }) {
    const started = performance.now();
    if (Array.isArray(clearColor) && clearColor.length >= 4) {
      gl.clearColor(Number(clearColor[0]) || 0, Number(clearColor[1]) || 0, Number(clearColor[2]) || 0, Number(clearColor[3]) || 0);
    }
    if (viewport) {
      gl.viewport(viewport.x ?? 0, viewport.y ?? 0, viewport.width ?? viewport.w, viewport.height ?? viewport.h);
    } else {
      gl.viewport(0, 0, width, height);
    }
    // The band mesh uses the depth test, so the depth buffer must be reset with
    // the colour buffer each frame. Textured quads still paint in painter order
    // with the test off and must not be occluded by a mesh drawn earlier.
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    const focal = width / (2 * Math.tan((camera.fov * Math.PI) / 360));
    const orthoScale = height / Math.max(camera.orthoHeight, 1e-6);
    let activeKind = null;
    function useKind(kind) {
      if (activeKind === kind) return;
      activeKind = kind;
      const isMesh = kind.startsWith('mesh-');
      const meshEntry = isMesh ? meshPrograms[kind.slice(5)] : null;
      const target = isMesh ? meshEntry.program : program;
      const targetUniforms = isMesh ? meshEntry.uniforms : uniforms;
      gl.useProgram(target);
      gl.uniformMatrix4fv(targetUniforms.view, false, new Float32Array(view));
      gl.uniform2f(targetUniforms.viewport, width, height);
      gl.uniform1f(targetUniforms.focal, focal);
      gl.uniform1f(targetUniforms.orthoScale, orthoScale);
      gl.uniform1i(targetUniforms.ortho, camera.lens === 'orthographic' ? 1 : 0);
      gl.uniform1f(targetUniforms.near, 0.05);
      gl.uniform1f(targetUniforms.far, 100000);
      if (!isMesh) gl.uniform1i(targetUniforms.flipY, flipY ? 1 : 0);
      if (isMesh) {
        // Depth-test the band without writing blending state: the walls are
        // opaque samples and the near wall must win regardless of contour
        // order (the CPU path stable-sorts quads far to near every frame, which
        // a retained mesh cannot do without a per-camera rebuild).
        gl.enable(gl.DEPTH_TEST);
        gl.depthFunc(gl.LESS);
        gl.depthMask(true);
        // Color meshes do not set material uniforms; give the shared vertex
        // shader benign defaults so v_matuv stays finite and cheap.
        gl.uniform1f(targetUniforms.materialTileSize, 100);
        gl.uniform1f(targetUniforms.rotCos, 1);
        gl.uniform1f(targetUniforms.rotSin, 0);
      } else {
        gl.disable(gl.DEPTH_TEST);
        gl.depthMask(false);
      }
    }
    state.drawCalls = 0;
    for (const object of objects) {
      if (object.mesh) {
        const preset = object.material
          ? (object.material.preset === 'grid'
            ? 'grid'
            : (object.material.preset === 'triplanar' ? 'triplanar' : 'checker'))
          : 'color';
        useKind(`mesh-${preset}`);
        const meshUniforms = meshPrograms[preset].uniforms;
        // Each band is depth-sorted against itself only. `renderPriority` is
        // the whole-object compositor override, so a farther object with a
        // higher priority must still paint over a nearer one; letting the depth
        // buffer compare across objects would invert that ordering. Clearing
        // depth per band keeps the walls correct inside one solid without
        // turning priority into a depth test.
        gl.clear(gl.DEPTH_BUFFER_BIT);
        gl.bindVertexArray(object.mesh.vao);
        // Opaque meshes write alpha 1; skipping the blend unit saves a per-pixel
        // read-modify-write on large material floors (software GL measured ~1.5x
        // faster). Semi-transparent meshes keep blending.
        if ((Number(object.opacity ?? 1)) >= 0.999) gl.disable(gl.BLEND);
        else gl.enable(gl.BLEND);
        gl.uniformMatrix4fv(meshUniforms.model, false, new Float32Array(object.model));
        gl.uniform1f(meshUniforms.opacity, object.opacity);
        if (object.material) {
          const colours = materialColors(object.material);
          const angle = (Number(object.material.rotation) || 0) * Math.PI / 180;
          gl.uniform1f(meshUniforms.materialTileSize, Math.max(1e-4, Number(object.material.tileSize) || 100));
          gl.uniform1f(meshUniforms.rotCos, Math.cos(angle));
          gl.uniform1f(meshUniforms.rotSin, Math.sin(angle));
          gl.uniform3fv(meshUniforms.materialColorA, colours.a);
          gl.uniform3fv(meshUniforms.materialColorB, colours.b);
          gl.uniform3fv(meshUniforms.materialAccent, colours.accent);
        }
        gl.drawArrays(gl.TRIANGLES, 0, object.mesh.vertexCount);
      } else {
        useKind('textured');
        gl.enable(gl.BLEND);
        gl.bindVertexArray(vao);
        gl.uniformMatrix4fv(uniforms.model, false, new Float32Array(object.model));
        gl.uniform1f(uniforms.opacity, object.opacity);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, object.resource.texture);
        gl.drawArrays(gl.TRIANGLES, 0, 6);
      }
      state.drawCalls += 1;
    }
    gl.bindVertexArray(null);
    gl.disable(gl.DEPTH_TEST);
    gl.depthMask(false);
    gl.useProgram(program);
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

  function dispose() {
    try {
      const lose = gl.getExtension('WEBGL_lose_context');
      if (lose) lose.loseContext();
    } catch {
      // Context may already be gone.
    }
  }

  return {
    kind: 'webgl2',
    prepareSvg,
    prepareRaster,
    prepareSolid,
    createMesh,
    uploadMesh,
    deleteMesh,
    updateTexture,
    uploadImage,
    deleteTexture,
    createObject,
    render,
    flush,
    measure,
    dispose,
  };
}
