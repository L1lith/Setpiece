// Minecraft OptiFine/Iris shader-pack WebGL2 renderer.
//
// Runs a translated pack as a small deferred renderer:
//   1. a simple distorted shadow map from the pack's sun direction (matching
//      the ToShadow/DistortShadow convention both BSL and Solas use),
//   2. pack gbuffers_terrain / gbuffers_water geometry into colortex targets,
//   3. the pack's deferred/composite/final fullscreen passes with per-colortex
//      ping-pong buffers so a pass can sample the same buffer it writes.
//
// The pack translator (engine/src/shader-pack.js) owns the GLSL 1.20 -> ES 3.00
// conversion and the geometry input prologues; this module only supplies the
// Iris uniforms, textures and pass schedule.

import * as M4 from '../engine/src/mat4.js';
import { dayNightSunState, SUN_PATH_ROTATION } from '../engine/src/lighting.js';
import {
  translateShaderPackProgram,
  shaderPackProgramPath,
  listShaderPackPrograms,
  evaluatePackCustomUniforms,
} from '../engine/src/shader-pack.js';

const IDENTITY = M4.identity();
const SHADOW_SIZE = 1024;

const SKY_VERTEX = `#version 300 es
precision highp float;
layout(location = 0) in vec2 a_pos;
out vec2 v_ndc;
void main() {
  v_ndc = a_pos;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}`;

const SKY_FRAGMENT = `#version 300 es
precision highp float;
in vec2 v_ndc;
uniform mat4 u_inv_view_rot;
uniform mat4 u_inv_projection;
uniform vec3 u_sun_dir;
uniform float u_time_brightness;
out vec4 outColor;
void main() {
  vec4 clip = vec4(v_ndc, 1.0, 1.0);
  vec4 view = u_inv_projection * clip;
  view.xyz /= max(abs(view.w), 1e-6);
  vec3 dir = normalize((u_inv_view_rot * vec4(normalize(view.xyz), 0.0)).xyz);
  float h = clamp(dir.y, -1.0, 1.0);
  float day = clamp(u_time_brightness, 0.0, 1.0);
  vec3 sunDir = normalize(u_sun_dir);
  vec3 zenith = mix(vec3(0.012, 0.02, 0.055), vec3(0.10, 0.24, 0.58), sqrt(day));
  vec3 horizon = mix(vec3(0.035, 0.05, 0.09), vec3(0.58, 0.71, 0.90), sqrt(day));
  float twilight = clamp(1.0 - abs(sunDir.y) * 3.0, 0.0, 1.0) * smoothstep(-0.25, 0.15, sunDir.y);
  horizon = mix(horizon, vec3(0.92, 0.48, 0.24), twilight * 0.65);
  vec3 ground = mix(vec3(0.008, 0.011, 0.018), vec3(0.06, 0.075, 0.085), sqrt(day));
  vec3 sky = h >= 0.0
    ? mix(horizon, zenith, pow(clamp(h, 0.0, 1.0), 0.55))
    : mix(horizon * 0.55, ground, clamp(-h * 4.0, 0.0, 1.0));
  float sunDot = max(dot(dir, sunDir), 0.0);
  float sunVis = smoothstep(-0.08, 0.08, sunDir.y);
  sky += vec3(1.0, 0.78, 0.46) * pow(sunDot, 900.0) * 18.0 * sunVis * (0.25 + day * 0.75);
  sky += vec3(1.0, 0.72, 0.42) * pow(sunDot, 18.0) * 0.28 * sunVis;
  vec3 moonDir = -sunDir;
  float moonDot = max(dot(dir, moonDir), 0.0);
  sky += vec3(0.55, 0.68, 0.95) * pow(moonDot, 1400.0) * 4.5 * (1.0 - day);
  sky += vec3(0.20, 0.30, 0.55) * pow(moonDot, 18.0) * 0.12 * (1.0 - day);
  outColor = vec4(sky, 1.0);
}`;

function clamp01(value) {
  return Math.max(0, Math.min(1, Number(value) || 0));
}

// Iris exposes sunAngle as the day fraction and packs derive timeAngle,
// timeBrightness and shadowFade in shaders.properties. BSL and Solas both
// smooth the sun path this way and assume their own sunPathRotation option
// (-40 degrees default); the shadow map must use the same world-space light
// direction or shadows point elsewhere as the scrubber moves through the day.
function packTimeState(pack, timeTicks, { timeSeconds = 0, frame = 0 } = {}) {
  const ticks = ((Number(timeTicks) || 0) % 24000 + 24000) % 24000;
  const sunAngle = ticks / 24000;
  const evaluated = evaluatePackCustomUniforms(pack?.customUniforms || {}, {
    sunAngle,
    worldTime: Math.floor(ticks),
    worldDay: 3,
    moonPhase: 0,
    frameTimeCounter: timeSeconds,
    frameCounter: frame,
    timeSeconds,
    blindness: 0,
    blindFactor: 0,
    rainStrength: 0,
    wetness: 0,
  });
  const custom = evaluated.uniforms || {};
  const sun = dayNightSunState(ticks, {
    timeAngle: Number.isFinite(custom.timeAngle) ? custom.timeAngle : null,
    timeBrightness: Number.isFinite(custom.timeBrightness) ? custom.timeBrightness : null,
  });
  const shadowFade = clamp01(Number.isFinite(custom.shadowFade) ? custom.shadowFade : 1);
  return {
    ticks,
    worldTime: Math.floor(ticks),
    worldDay: 3,
    moonPhase: 0,
    sunAngle: sun.sunAngle,
    timeAngle: sun.timeAngle,
    timeBrightness: sun.timeBrightness,
    shadowFade,
    sunDir: sun.sunDir,
    lightDir: sun.lightDir,
    uniforms: custom,
  };
}

const SHADOW_VERTEX = `#version 300 es
precision highp float;
layout(location = 0) in vec3 st_pos;
uniform mat4 u_shadow_mvp;
uniform float u_shadow_map_bias;
void main() {
  vec4 pos = u_shadow_mvp * vec4(st_pos, 1.0);
  float dist = length(pos.xy);
  float distort = dist * u_shadow_map_bias + (1.0 - u_shadow_map_bias);
  pos.xy /= distort;
  pos.z *= 0.2;
  gl_Position = pos;
}`;

const SHADOW_FRAGMENT = `#version 300 es
precision highp float;
void main() {}`;

const FULLSCREEN_VERTEX = `#version 300 es
precision highp float;
layout(location = 0) in vec2 a_pos;
out vec2 v_uv;
void main() {
  v_uv = a_pos * 0.5 + 0.5;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}`;

function identityMat4() {
  return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
}

function normalMatrixFromMat4(m) {
  // Inverse transpose of the upper-left 3x3, returned column-major.
  const a00 = m[0], a01 = m[1], a02 = m[2];
  const a10 = m[4], a11 = m[5], a12 = m[6];
  const a20 = m[8], a21 = m[9], a22 = m[10];
  const b01 = a22 * a11 - a12 * a21;
  const b11 = -a22 * a10 + a12 * a20;
  const b21 = a21 * a10 - a11 * a20;
  let det = a00 * b01 + a01 * b11 + a02 * b21;
  if (Math.abs(det) < 1e-12) return [1, 0, 0, 0, 1, 0, 0, 0, 1];
  det = 1 / det;
  // Inverse transpose = cofactor matrix / det. Column-major output.
  return [
    b01 * det,
    b11 * det,
    b21 * det,
    (-a22 * a01 + a02 * a21) * det,
    (a22 * a00 - a02 * a20) * det,
    (-a21 * a00 + a01 * a20) * det,
    (a12 * a01 - a02 * a11) * det,
    (-a12 * a00 + a02 * a10) * det,
    (a11 * a00 - a01 * a10) * det,
  ];
}

function rotationOnly(m) {
  return [
    m[0], m[1], m[2], 0,
    m[4], m[5], m[6], 0,
    m[8], m[9], m[10], 0,
    0, 0, 0, 1,
  ];
}

function projectionFor(camera, width, height) {
  const near = 0.05;
  const far = 512;
  const w = Math.max(1, width);
  const h = Math.max(1, height);
  // Packs are written for OpenGL's standard view space (-Z forward), unlike
  // this engine's internal +Z convention, so the pack renderer flips the view
  // Z axis and uses standard perspective/orthographic matrices. Shaders like
  // Solas' SSAO rely on front-facing viewPos.z being negative.
  if (camera?.lens === 'orthographic') {
    const orthoHeight = Math.max(1e-6, Number(camera.orthoHeight) || h);
    const scale = h / orthoHeight;
    const sx = (2 * scale) / w;
    const sy = (2 * scale) / h;
    const sz = -2 / (far - near);
    const tz = -(far + near) / (far - near);
    return [
      sx, 0, 0, 0,
      0, sy, 0, 0,
      0, 0, sz, 0,
      0, 0, tz, 1,
    ];
  }
  const fov = Math.max(1, Math.min(179, Number(camera?.fov) || 60));
  const tan = Math.tan((fov * Math.PI) / 360);
  const aspect = w / h;
  // This engine's camera fov is horizontal (engine/src/camera.js):
  //   focal = (width / 2) / tan(fov / 2)
  // so NDC x = view.x / (tan * z), NDC y = aspect * view.y / (tan * z).
  // Using the textbook vertical-FOV factors here rendered packs at 1/aspect
  // scale about the screen centre, so a clicked block landed somewhere else.
  const sx = 1 / tan;
  const sy = aspect / tan;
  const sz = -(far + near) / (far - near);
  const tz = (-2 * far * near) / (far - near);
  return [
    sx, 0, 0, 0,
    0, sy, 0, 0,
    0, 0, sz, -1,
    0, 0, tz, 0,
  ];
}

function evaluateBooleanExpression(expr, macros) {
  const text = String(expr || '').trim();
  if (!text) return true;
  if (text === 'true') return true;
  if (text === 'false') return false;
  const tokens = [];
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (/\s/.test(ch)) { i += 1; continue; }
    if (ch === '&' && text[i + 1] === '&') { tokens.push('&&'); i += 2; continue; }
    if (ch === '|' && text[i + 1] === '|') { tokens.push('||'); i += 2; continue; }
    if (ch === '!' && text[i + 1] === '=') { tokens.push('!='); i += 2; continue; }
    if ('!()=<>'.includes(ch)) { tokens.push(ch); i += 1; continue; }
    if (/[0-9]/.test(ch)) {
      let j = i;
      while (j < text.length && /[0-9.]/.test(text[j])) j += 1;
      tokens.push(text.slice(i, j));
      i = j;
      continue;
    }
    if (/[A-Za-z_]/.test(ch)) {
      let j = i;
      while (j < text.length && /[A-Za-z0-9_]/.test(text[j])) j += 1;
      tokens.push(text.slice(i, j));
      i = j;
      continue;
    }
    i += 1;
  }
  let pos = 0;
  const peek = () => tokens[pos];
  const eat = (value) => { if (tokens[pos] === value) { pos += 1; return true; } return false; };
  const valueOf = (token) => {
    if (token == null) return 0;
    if (token === 'true') return 1;
    if (token === 'false') return 0;
    if (/^[0-9.]+$/.test(token)) return Number(token) || 0;
    if (macros && Object.prototype.hasOwnProperty.call(macros, token)) {
      const body = macros[token];
      if (/^-?\d+(?:\.\d+)?$/.test(String(body))) return Number(body);
      return body === undefined || body === null ? 1 : 1;
    }
    return 0;
  };
  const parseOr = () => {
    let left = parseAnd();
    while (eat('||')) {
      const right = parseAnd();
      left = left || right ? 1 : 0;
    }
    return left;
  };
  const parseAnd = () => {
    let left = parseNot();
    while (eat('&&')) {
      const right = parseNot();
      left = left && right ? 1 : 0;
    }
    return left;
  };
  const parseNot = () => {
    if (eat('!')) return parseNot() ? 0 : 1;
    return parseCompare();
  };
  const parseCompare = () => {
    let left = parsePrimary();
    while (true) {
      if (eat('==')) left = left === parsePrimary() ? 1 : 0;
      else if (eat('!=')) left = left !== parsePrimary() ? 1 : 0;
      else if (eat('>=')) left = left >= parsePrimary() ? 1 : 0;
      else if (eat('<=')) left = left <= parsePrimary() ? 1 : 0;
      else if (eat('>')) left = left > parsePrimary() ? 1 : 0;
      else if (eat('<')) left = left < parsePrimary() ? 1 : 0;
      else break;
    }
    return left;
  };
  const parsePrimary = () => {
    if (eat('(')) {
      const value = parseOr();
      eat(')');
      return value;
    }
    const token = tokens[pos++];
    if (token === 'defined') {
      const wrapped = eat('(');
      const name = tokens[pos++];
      if (wrapped) eat(')');
      return macros && Object.prototype.hasOwnProperty.call(macros, name || '') ? 1 : 0;
    }
    return valueOf(token);
  };
  try {
    return Boolean(parseOr());
  } catch {
    return true;
  }
}

function extractShadowDistance(pack) {
  const texts = [];
  for (const [path, bytes] of pack.files.entries()) {
    if (!/\.(glsl|properties|txt)$/i.test(path)) continue;
    if (bytes.length > 120000) continue;
    const text = pack.readText(path);
    if (text && text.includes('shadowDistance')) texts.push(text);
  }
  for (const text of texts) {
    const match = /(?:const\s+float\s+shadowDistance\s*=\s*|shadowDistance\s*=\s*)([0-9.]+)/.exec(text);
    if (match) {
      const value = Number(match[1]);
      if (Number.isFinite(value) && value > 4) return Math.min(1024, value);
    }
  }
  return 192;
}

function createGlResources(gl) {
  const quadBuffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, quadBuffer);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([
    0, 0, 0, 1,
    1, 0, 1, 1,
    1, 1, 1, 0,
    0, 0, 0, 1,
    1, 1, 1, 0,
    0, 1, 0, 0,
  ]), gl.STATIC_DRAW);
  const quadVao = gl.createVertexArray();
  gl.bindVertexArray(quadVao);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 16, 0);
  gl.enableVertexAttribArray(1);
  gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 16, 8);

  const fsBuffer = gl.createBuffer();
  const data = [];
  const corners = [[-1, -1, 0, 0], [1, -1, 1, 0], [1, 1, 1, 1], [-1, -1, 0, 0], [1, 1, 1, 1], [-1, 1, 0, 1]];
  for (const [x, y, u, v] of corners) {
    data.push(x, y, 0, 1); // loc0 vertex vec4
    data.push(0, 0, 1); // loc1 normal vec3
    data.push(u, v, 0, 0); // loc2 uv0
    data.push(0.96875, 0.96875, 0, 0); // loc3 uv1
    data.push(1, 1, 1, 1); // loc4 color
    data.push(0, 0, 0, 0); // loc5 entity
    data.push(u, v, 0, 0); // loc6 miduv
    data.push(1, 0, 0, 1); // loc7 tangent
  }
  gl.bindBuffer(gl.ARRAY_BUFFER, fsBuffer);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(data), gl.STATIC_DRAW);
  const fullscreenVao = gl.createVertexArray();
  gl.bindVertexArray(fullscreenVao);
  const sizes = [4, 3, 4, 4, 4, 4, 4, 4];
  const stride = sizes.reduce((sum, size) => sum + size, 0) * 4;
  let offset = 0;
  for (let location = 0; location < sizes.length; location++) {
    gl.enableVertexAttribArray(location);
    gl.vertexAttribPointer(location, sizes[location], gl.FLOAT, false, stride, offset);
    offset += sizes[location] * 4;
  }
  gl.bindVertexArray(null);

  // Minimal fullscreen shader for the sky background (location 0 vec2, not
  // canonical 8 attributes).
  const skyBuffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, skyBuffer);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([
    -1, -1, 1, -1, 1, 1, -1, -1, 1, 1, -1, 1,
  ]), gl.STATIC_DRAW);
  const skyVao = gl.createVertexArray();
  gl.bindVertexArray(skyVao);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 8, 0);
  gl.bindVertexArray(null);

  // Simple fullscreen quad with v_uv for internal blit helpers.
  const uvBuffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, uvBuffer);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([
    -1, -1, 0, 0, 1, -1, 1, 0, 1, 1, 1, 1, -1, -1, 0, 0, 1, 1, 1, 1, -1, 1, 0, 1,
  ]), gl.STATIC_DRAW);
  const uvVao = gl.createVertexArray();
  gl.bindVertexArray(uvVao);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 16, 0);
  gl.enableVertexAttribArray(1);
  gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 16, 8);
  gl.bindVertexArray(null);
  return { quadVao, fullscreenVao, skyVao, uvVao };
}

export function createShaderPackRenderer(gl) {
  const res = createGlResources(gl);
  const floatLinear = Boolean(gl.getExtension('OES_texture_float_linear'));
  const colorFloat = Boolean(gl.getExtension('EXT_color_buffer_float'));
  const colorFormat = colorFloat ? gl.RGBA16F : gl.RGBA8;
  const colorType = colorFloat ? gl.HALF_FLOAT : gl.UNSIGNED_BYTE;
  let packContext = null;
  let programCache = new Map();
  let translationCache = new Map();
  let textures = new Map();
  let geometryFbos = new Map();
  let passFbos = new Map();
  let width = 1;
  let height = 1;
  let colortex = new Map(); // index -> { front, back }
  // Per-face history sets for fisheye: each cube face gets its own colortex
  // slot so temporal buffers (BSL TAA colortex2, reflection image colortex5,
  // exposure history) never mix between faces.
  const colortexSets = new Map();
  colortexSets.set(0, colortex);
  function selectColortexSet(slot = 0) {
    const key = Math.max(0, Math.trunc(Number(slot) || 0));
    let set = colortexSets.get(key);
    if (!set) {
      set = new Map();
      colortexSets.set(key, set);
    }
    colortex = set;
  }
  function disposeColortexSets() {
    for (const set of colortexSets.values()) {
      for (const entry of set.values()) {
        gl.deleteTexture(entry.front);
        gl.deleteTexture(entry.back);
      }
    }
    colortexSets.clear();
    colortex = new Map();
    colortexSets.set(0, colortex);
  }
  let depthTexture = null;
  let depthCopyTexture = null;
  let depthCopyFbo = null;
  let shadow = null;
  let whiteTexture = null;
  let blackTexture = null;
  let noiseTexture = null;
  let skyProgram = null;
  let shadowProgram = null;
  let frame = 0;
  let startTime = 0;
  let lastInfo = null;
  let disposed = false;
  let currentPack = null;
  let definitions = null;
  let shadowDistance = 192;
  let shadowMapBias = 0.86;

  function compileShader(type, source, context) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(shader) || 'shader compile failed';
      gl.deleteShader(shader);
      throw new Error(`${context}: ${log}`);
    }
    return shader;
  }

  function linkProgram(vertexSource, fragmentSource, context) {
    const vs = compileShader(gl.VERTEX_SHADER, vertexSource, `${context} vertex`);
    const fs = compileShader(gl.FRAGMENT_SHADER, fragmentSource, `${context} fragment`);
    const program = gl.createProgram();
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      const log = gl.getProgramInfoLog(program) || 'program link failed';
      gl.deleteProgram(program);
      throw new Error(`${context} link: ${log}`);
    }
    const uniforms = new Map();
    const count = gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS) || 0;
    for (let i = 0; i < count; i++) {
      const info = gl.getActiveUniform(program, i);
      if (!info) continue;
      const name = info.name.replace(/\[0\]$/, '');
      uniforms.set(name, {
        loc: gl.getUniformLocation(program, info.name),
        type: info.type,
        size: info.size,
      });
    }
    return { program, uniforms, samplers: [...uniforms.entries()].filter(([, u]) => (
      u.type === gl.SAMPLER_2D || u.type === gl.SAMPLER_2D_SHADOW
      || u.type === gl.SAMPLER_2D_ARRAY || u.type === gl.SAMPLER_3D || u.type === gl.SAMPLER_CUBE
    )).map(([name]) => name) };
  }

  function resetPack(pack) {
    currentPack = pack;
    translationCache = new Map();
    programCache = new Map();
    passFbos = new Map();
    geometryFbos = new Map();
    definitions = null;
    shadowDistance = extractShadowDistance(pack);
    shadowMapBias = 1 - 25.6 / shadowDistance;
    disposeColortexSets();
    if (depthTexture) gl.deleteTexture(depthTexture);
    depthTexture = null;
    if (depthCopyTexture) gl.deleteTexture(depthCopyTexture);
    depthCopyTexture = null;
    if (depthCopyFbo) gl.deleteFramebuffer(depthCopyFbo);
    depthCopyFbo = null;
    textures = new Map();
    if (shadow) {
      gl.deleteTexture(shadow.depth);
      gl.deleteFramebuffer(shadow.fbo);
      shadow = null;
    }
    if (noiseTexture) { gl.deleteTexture(noiseTexture); noiseTexture = null; }
    if (!whiteTexture) {
      whiteTexture = createSolidTexture([255, 255, 255, 255]);
      blackTexture = createSolidTexture([0, 0, 0, 255]);
    }
    if (skyProgram) { gl.deleteProgram(skyProgram.program); skyProgram = null; }
    if (shadowProgram) { gl.deleteProgram(shadowProgram.program); shadowProgram = null; }
  }

  // Texture creation/binding inside a sampler loop must not disturb the unit
  // that was just bound for an earlier sampler. Keep a dedicated scratch unit
  // for one-time uploads (noisetex/custom textures/atlas) so binding one
  // sampler cannot overwrite unit 0.
  let scratchUnit = -1;
  function scratchActive() {
    if (scratchUnit < 0) {
      const maxUnits = gl.getParameter(gl.MAX_COMBINED_TEXTURE_IMAGE_UNITS) || 16;
      scratchUnit = Math.max(0, maxUnits - 1);
    }
    gl.activeTexture(gl.TEXTURE0 + scratchUnit);
  }

  function createSolidTexture(rgba) {
    const texture = gl.createTexture();
    scratchActive();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(rgba));
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return texture;
  }

  function createProceduralNoise() {
    const size = 64;
    const data = new Uint8Array(size * size * 4);
    let state = 0x9e3779b9;
    for (let i = 0; i < data.length; i++) {
      state ^= state << 13; state ^= state >>> 17; state ^= state << 5;
      data[i] = state & 255;
    }
    const texture = gl.createTexture();
    scratchActive();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, size, size, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
    return texture;
  }

  function uploadBitmapTexture(bitmap) {
    if (!bitmap) return null;
    const texture = gl.createTexture();
    scratchActive();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, bitmap);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
    return texture;
  }

  function packTextureKeyForSampler(sampler) {
    const custom = currentPack?.customTextures || {};
    if (sampler === 'noisetex' && custom.noise) return custom.noise;
    if (custom[sampler]) return custom[sampler];
    for (const key of Object.keys(custom)) {
      if (key.endsWith(`.${sampler}`)) return custom[key];
    }
    if (sampler === 'milkyWayTex') return 'tex/milkyWay.png';
    if (sampler === 'noisetex') return 'tex/noise.png';
    return null;
  }

  function ensurePackTexture(sampler, texturesMap) {
    const key = packTextureKeyForSampler(sampler);
    if (!key) return null;
    if (textures.has(key)) return textures.get(key);
    const bitmap = texturesMap?.get?.(key) || texturesMap?.[key] || null;
    let texture;
    if (bitmap) {
      texture = uploadBitmapTexture(bitmap);
    } else if (sampler === 'noisetex') {
      if (!noiseTexture) noiseTexture = createProceduralNoise();
      texture = noiseTexture;
    } else {
      texture = null;
    }
    if (texture) textures.set(key, texture);
    return texture;
  }

  function customSamplerOverride(passName, sampler, texturesMap) {
    const custom = currentPack?.customTextures || {};
    const base = String(passName || '').replace(/\d+$/, '');
    let key = custom[`${passName}.${sampler}`] || custom[`${base}.${sampler}`] || null;
    if (!key) return null;
    return ensurePackTextureByPath(key, texturesMap);
  }

  function ensurePackTextureByPath(key, texturesMap) {
    if (!key) return null;
    if (textures.has(key)) return textures.get(key);
    const bitmap = texturesMap?.get?.(key) || texturesMap?.[key] || null;
    if (!bitmap) return null;
    const texture = uploadBitmapTexture(bitmap);
    textures.set(key, texture);
    return texture;
  }

  function translate(name, inputMode = 'fullscreen') {
    const key = `${name}|${inputMode}`;
    if (translationCache.has(key)) return translationCache.get(key);
    const result = translateShaderPackProgram(currentPack, name, {
      dimension: 'overworld',
      inputMode,
    });
    if (!result.ok) throw new Error(`shader pack program ${name} (${inputMode}): ${result.error}`);
    translationCache.set(key, result);
    return result;
  }

  function getProgram(name, inputMode = 'fullscreen') {
    const key = `${name}|${inputMode}`;
    if (programCache.has(key)) return programCache.get(key);
    const translated = translate(name, inputMode);
    const linked = linkProgram(translated.vertex, translated.fragment, `shader pack ${name} [${inputMode}]`);
    const entry = {
      ...linked,
      name,
      inputMode,
      fragIndices: translated.fragIndices,
      drawBuffers: translated.drawBuffers,
      macros: translated.macros || {},
    };
    programCache.set(key, entry);
    return entry;
  }

  function ensureTargetsSize(w, h, texturesMap) {
    if (depthTexture && width === w && height === h) return;
    width = w;
    height = h;
    disposeColortexSets();
    for (const fbo of geometryFbos.values()) gl.deleteFramebuffer(fbo);
    geometryFbos = new Map();
    for (const fbo of passFbos.values()) gl.deleteFramebuffer(fbo);
    passFbos = new Map();
    if (depthTexture) gl.deleteTexture(depthTexture);
    if (depthCopyTexture) gl.deleteTexture(depthCopyTexture);
    if (depthCopyFbo) gl.deleteFramebuffer(depthCopyFbo);
    depthTexture = gl.createTexture();
    scratchActive();
    gl.bindTexture(gl.TEXTURE_2D, depthTexture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.DEPTH_COMPONENT24, w, h, 0, gl.DEPTH_COMPONENT, gl.UNSIGNED_INT, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.NONE);
    // Samplers such as depthtex1 are read by gbuffers_water while the same
    // geometry pass tests against depthTexture. WebGL forbids sampling a
    // texture attached to the active framebuffer (feedback: the draw is
    // silently dropped, making every translucent block invisible). Keep a
    // sample-only copy of opaque depth and point depthtex0/1 at it.
    depthCopyTexture = gl.createTexture();
    scratchActive();
    gl.bindTexture(gl.TEXTURE_2D, depthCopyTexture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.DEPTH_COMPONENT24, w, h, 0, gl.DEPTH_COMPONENT, gl.UNSIGNED_INT, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.NONE);
    depthCopyFbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, depthCopyFbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, depthCopyTexture, 0);
    gl.drawBuffers([gl.NONE]);
    gl.readBuffer(gl.NONE);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (!shadow) {
      const depth = gl.createTexture();
      scratchActive();
      gl.bindTexture(gl.TEXTURE_2D, depth);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.DEPTH_COMPONENT24, SHADOW_SIZE, SHADOW_SIZE, 0, gl.DEPTH_COMPONENT, gl.UNSIGNED_INT, null);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL);
      const fbo = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, depth, 0);
      gl.drawBuffers([gl.NONE]);
      gl.readBuffer(gl.NONE);
      shadow = { depth, fbo };
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }
  }

  function createColorTexture() {
    const texture = gl.createTexture();
    scratchActive();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, colorFormat, width, height, 0, gl.RGBA, colorType, null);
    const filter = colorFloat && !floatLinear ? gl.NEAREST : gl.LINEAR;
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return texture;
  }

  function ensureColortex(index) {
    let entry = colortex.get(index);
    if (entry) return entry;
    entry = { front: createColorTexture(), back: createColorTexture() };
    colortex.set(index, entry);
    return entry;
  }

  function clearTexture(texture, rgba = [0, 0, 0, 0]) {
    const fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
    gl.drawBuffers([gl.COLOR_ATTACHMENT0]);
    gl.viewport(0, 0, width, height);
    gl.disable(gl.SCISSOR_TEST);
    gl.clearColor(rgba[0], rgba[1], rgba[2], rgba[3]);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.deleteFramebuffer(fbo);
  }

  function ensureGeometryFbo(targets) {
    const key = targets.join(',');
    if (geometryFbos.has(key)) return geometryFbos.get(key);
    const fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    targets.forEach((target, index) => {
      const entry = ensureColortex(target);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + index, gl.TEXTURE_2D, entry.front, 0);
    });
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, depthTexture, 0);
    gl.drawBuffers(targets.map((_, index) => gl.COLOR_ATTACHMENT0 + index));
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
      throw new Error('shader pack geometry framebuffer incomplete');
    }
    geometryFbos.set(key, fbo);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return fbo;
  }

  function ensurePassFbo(targets, keyPrefix = '') {
    const key = `${keyPrefix}${targets.join(',')}`;
    if (passFbos.has(key)) return passFbos.get(key);
    const fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    targets.forEach((target, index) => {
      const entry = ensureColortex(target);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + index, gl.TEXTURE_2D, entry.back, 0);
    });
    gl.drawBuffers(targets.map((_, index) => gl.COLOR_ATTACHMENT0 + index));
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
      throw new Error('shader pack pass framebuffer incomplete');
    }
    passFbos.set(key, fbo);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return fbo;
  }

  function buildVoxelAtlas(voxelTextures) {
    const layers = voxelTextures?.layers;
    if (!Array.isArray(layers) || !layers.length) return { texture: whiteTexture, cols: 1, rows: 1, version: -1 };
    const size = layers[0]?.size || 0;
    if (!(size > 0)) return { texture: whiteTexture, cols: 1, rows: 1, version: -1 };
    const frameStamp = layers.map((layer) => layer?.currentFrame ?? 0).join(',');
    const version = `${voxelTextures.version || 0}:${layers.length}:${size}:${frameStamp}`;
    if (buildVoxelAtlas.cache && buildVoxelAtlas.cache.version === version && buildVoxelAtlas.cache.texture) {
      return buildVoxelAtlas.cache;
    }
    let cols = Math.max(1, Math.ceil(Math.sqrt(layers.length)));
    let rows = Math.ceil(layers.length / cols);
    const maxSize = Math.min(4096, gl.getParameter(gl.MAX_TEXTURE_SIZE) || 4096);
    while (cols * size > maxSize || rows * size > maxSize) {
      if (cols * size > maxSize) cols = Math.max(1, Math.floor(maxSize / size));
      if (rows * size > maxSize) rows = Math.max(1, Math.floor(maxSize / size));
      break;
    }
    const atlasWidth = cols * size;
    const atlasHeight = rows * size;
    const data = new Uint8Array(atlasWidth * atlasHeight * 4);
    for (let layerIndex = 0; layerIndex < layers.length; layerIndex++) {
      const layer = layers[layerIndex];
      if (!layer?.data || layer.data.length < size * size * 4) continue;
      const col = layerIndex % cols;
      const row = Math.floor(layerIndex / cols);
      for (let y = 0; y < size; y++) {
        const src = y * size * 4;
        const dst = ((row * size + y) * atlasWidth + col * size) * 4;
        data.set(layer.data.subarray(src, src + size * 4), dst);
      }
    }
    const texture = gl.createTexture();
    scratchActive();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, atlasWidth, atlasHeight, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    if (buildVoxelAtlas.cache?.texture && buildVoxelAtlas.cache.texture !== whiteTexture) {
      gl.deleteTexture(buildVoxelAtlas.cache.texture);
    }
    buildVoxelAtlas.cache = { texture, cols, rows, version };
    return buildVoxelAtlas.cache;
  }

  function ensureSkyProgram() {
    if (!skyProgram) {
      const linked = linkProgram(SKY_VERTEX, SKY_FRAGMENT, 'shader pack sky');
      skyProgram = {
        program: linked.program,
        invViewRot: gl.getUniformLocation(linked.program, 'u_inv_view_rot'),
        invProjection: gl.getUniformLocation(linked.program, 'u_inv_projection'),
        sunDir: gl.getUniformLocation(linked.program, 'u_sun_dir'),
        timeBrightness: gl.getUniformLocation(linked.program, 'u_time_brightness'),
      };
    }
    return skyProgram;
  }

  function ensureShadowProgram() {
    if (!shadowProgram) {
      const linked = linkProgram(SHADOW_VERTEX, SHADOW_FRAGMENT, 'shader pack shadow');
      shadowProgram = {
        program: linked.program,
        mvp: gl.getUniformLocation(linked.program, 'u_shadow_mvp'),
        bias: gl.getUniformLocation(linked.program, 'u_shadow_map_bias'),
      };
    }
    return shadowProgram;
  }

  function setUniformValue(prog, name, value) {
    const entry = prog.uniforms.get(name);
    if (!entry || entry.loc == null) return false;
    const type = entry.type;
    if (type === gl.FLOAT) {
      if (Array.isArray(value) || ArrayBuffer.isView(value)) gl.uniform1fv(entry.loc, value);
      else gl.uniform1f(entry.loc, Number(value) || 0);
    } else if (type === gl.INT || type === gl.BOOL) {
      if (Array.isArray(value) || ArrayBuffer.isView(value)) gl.uniform1iv(entry.loc, value);
      else gl.uniform1i(entry.loc, Number(value) || 0);
    } else if (type === gl.FLOAT_VEC2) {
      const v = Array.isArray(value) || ArrayBuffer.isView(value) ? value : [value, value];
      gl.uniform2fv(entry.loc, v);
    } else if (type === gl.FLOAT_VEC3) gl.uniform3fv(entry.loc, value);
    else if (type === gl.FLOAT_VEC4) gl.uniform4fv(entry.loc, value);
    else if (type === gl.INT_VEC2) gl.uniform2iv(entry.loc, value);
    else if (type === gl.INT_VEC3) gl.uniform3iv(entry.loc, value);
    else if (type === gl.INT_VEC4) gl.uniform4iv(entry.loc, value);
    else if (type === gl.FLOAT_MAT3) gl.uniformMatrix3fv(entry.loc, false, new Float32Array(value));
    else if (type === gl.FLOAT_MAT4) {
      if (name === 'st_TextureMatrix' || name.endsWith('TextureMatrix')) {
        const matrices = new Float32Array(3 * 16);
        for (let i = 0; i < 3; i++) matrices.set(IDENTITY, i * 16);
        gl.uniformMatrix4fv(entry.loc, false, matrices);
      } else {
        gl.uniformMatrix4fv(entry.loc, false, new Float32Array(value));
      }
    }
    return true;
  }

  function bindCommonUniforms(prog, ctx, matrixState) {
    const { eye, view, projection, invProjection, rotView, rotViewInverse, shadowModelView,
      shadowModelViewInverse, shadowProjection, shadowProjectionInverse, sunDir, width: w, height: h } = ctx;
    const frameInt = frame;
    const timeSeconds = ctx.timeSeconds;
    const timeState = ctx.timeState || {};
    const uniforms = {
      gbufferModelView: rotView,
      gbufferModelViewInverse: rotViewInverse,
      gbufferProjection: projection,
      gbufferProjectionInverse: invProjection,
      gbufferPreviousModelView: rotView,
      gbufferPreviousProjection: projection,
      shadowModelView,
      shadowModelViewInverse,
      shadowProjection,
      shadowProjectionInverse,
      viewWidth: w,
      viewHeight: h,
      aspectRatio: w / Math.max(1, h),
      near: 0.05,
      far: 512,
      frameCounter: frameInt,
      frameTimeCounter: timeSeconds,
      frameTime: timeSeconds,
      framemod2: frameInt % 2,
      framemod8: frameInt % 8,
      worldTime: timeState.worldTime ?? 6000,
      worldDay: timeState.worldDay ?? 3,
      moonPhase: timeState.moonPhase ?? 0,
      timeAngle: timeState.timeAngle ?? 0.25,
      timeBrightness: timeState.timeBrightness ?? 1,
      sunAngle: timeState.sunAngle ?? 0.25,
      shadowFade: timeState.shadowFade ?? 1,
      shadowDistance,
      rainStrength: 0,
      wetness: 0,
      isEyeInWater: 0,
      nightVision: 0,
      blindFactor: 0,
      darknessFactor: 0,
      darknessLightFactor: 0,
      isPaleGarden: 0,
      isSnowy: 0,
      heavyFog: 0,
      eyeBrightnessSmooth: [240, 240],
      eyeBrightness: [240, 240],
      bedrockLevel: 0,
      screenBrightness: 0.5,
      cloudHeight: 192,
      endFlashIntensity: 0,
      eyeAltitude: eye[1] + 64,
      cameraPosition: eye,
      relativeEyePosition: [0, 0, 0],
      previousCameraPosition: eye,
      sunPosition: [sunDir[0] * 100, sunDir[1] * 100, sunDir[2] * 100],
      endFlashPosition: [0, 0, 0],
      fogColor: [0.68, 0.78, 0.92],
      skyColor: [0.25, 0.42, 0.8],
      lightningBoltPosition: [0, 0, 0, 0],
      atlasSize: [1024, 1024],
      heldItemId: 0,
      heldItemId2: 0,
      heldBlockLightValue: 0,
      heldBlockLightValue2: 0,
      st_FogColor: [0.68, 0.78, 0.92, 1],
      st_FogStart: 0,
      st_FogEnd: 512,
      st_FogDensity: 0,
      st_FogScale: 1,
      st_ModelViewMatrix: matrixState?.modelView || IDENTITY,
      st_ProjectionMatrix: matrixState?.projection || IDENTITY,
      st_ModelViewProjectionMatrix: matrixState?.modelViewProjection || IDENTITY,
      st_NormalMatrix: matrixState?.normalMatrix || [1, 0, 0, 0, 1, 0, 0, 0, 1],
      st_TextureMatrix: IDENTITY,
    };
    if (ctx.atlasGrid) uniforms.u_pack_atlas_grid = ctx.atlasGrid;
    // Pack-shader timeBrightness/timeAngle/shadowFade and other properties
    // expressions override the defaults above.
    for (const [key, value] of Object.entries(timeState.uniforms || {})) {
      if (Number.isFinite(value)) uniforms[key] = value;
    }
    for (const [key, value] of Object.entries(uniforms)) {
      if (!prog.uniforms.has(key)) continue;
      setUniformValue(prog, key, value);
    }
    // Leave unknown scalar uniforms at their GL default (zero); packs that
    // need additional options expose them through customUniforms, which are
    // parsed but not yet driven by a settings UI.
  }

  function bindSamplers(prog, ctx, object, passName) {
    let unit = 0;
    const bind = (texture, target = gl.TEXTURE_2D) => {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(target, texture);
      unit += 1;
      return unit - 1;
    };
    for (const sampler of prog.samplers) {
      let texture = null;
      let compare = false;
      if (sampler === 'st_texture' || sampler === 'texture' || sampler === 'gtexture') {
        if (object?.kind === 'quad') texture = object.texture || whiteTexture;
        else if (object?.kind === 'voxel') texture = object.voxelTextured ? ctx.atlas.texture : whiteTexture;
        else texture = whiteTexture;
      } else if (/^colortex(\d+)$/.test(sampler)) {
        const index = Number(/^colortex(\d+)$/.exec(sampler)[1]);
        const override = passName ? customSamplerOverride(passName, sampler, ctx.texturesMap) : null;
        texture = override || ensureColortex(index).front;
      } else if (/^depthtex\d+$/.test(sampler)) {
        texture = ctx.depthSampler || depthTexture;
      } else if (sampler === 'shadowtex0' || sampler === 'shadowtex1') {
        texture = shadow?.depth || whiteTexture;
        const info = prog.uniforms.get(sampler);
        compare = info?.type === gl.SAMPLER_2D_SHADOW;
      } else if (sampler === 'shadowcolor0' || sampler === 'shadowcolor1') {
        texture = whiteTexture;
      } else if (sampler === 'noisetex') {
        texture = ensurePackTexture('noisetex', ctx.texturesMap) || noiseTexture || (noiseTexture = createProceduralNoise());
      } else if (sampler === 'milkyWayTex') {
        texture = ensurePackTexture('milkyWayTex', ctx.texturesMap) || blackTexture;
      } else if (sampler === 'gaux2') {
        // Iris/OptiFine gaux2 aliases colortex5: the previous frame's deferred1
        // reflection image that gbuffers_water samples for SSR water
        // reflections. Binding whiteTexture turned every reflection hit pure
        // white, so water glare was huge and ignored the day/night exposure.
        const override = passName
          ? (customSamplerOverride(passName, sampler, ctx.texturesMap)
            || customSamplerOverride(passName, 'colortex5', ctx.texturesMap))
          : null;
        texture = override || ensureColortex(5).front;
      } else if (/^gaux([134])$/.test(sampler)) {
        texture = whiteTexture;
      } else {
        texture = ensurePackTexture(sampler, ctx.texturesMap) || whiteTexture;
      }
      if (!texture) texture = whiteTexture;
      const unitIndex = bind(texture);
      if (sampler === 'shadowtex0' || sampler === 'shadowtex1') {
        // bind() leaves the new unit active and the texture bound; changing
        // texParameteri before switching units would clobber the previous
        // sampler's texture on unit 0.
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, compare ? gl.COMPARE_REF_TO_TEXTURE : gl.NONE);
      }
      const entry = prog.uniforms.get(sampler);
      if (entry?.loc != null) gl.uniform1i(entry.loc, unitIndex);
    }
  }

  function applyObjectUniforms(prog, ctx, object) {
    if (object) {
      const scale = ctx.worldScale || 1;
      const modelPack = scale === 1 ? object.model : M4.multiply(M4.scale(scale, scale, scale), object.model);
      const modelView = M4.multiply(ctx.view, modelPack);
      const mvp = M4.multiply(ctx.projection, modelView);
      setUniformValue(prog, 'st_ModelViewMatrix', modelView);
      setUniformValue(prog, 'st_ModelViewProjectionMatrix', mvp);
      setUniformValue(prog, 'st_ProjectionMatrix', ctx.projection);
      setUniformValue(prog, 'st_NormalMatrix', normalMatrixFromMat4(modelView));
    } else {
      setUniformValue(prog, 'st_ModelViewMatrix', IDENTITY);
      setUniformValue(prog, 'st_ModelViewProjectionMatrix', IDENTITY);
      setUniformValue(prog, 'st_ProjectionMatrix', IDENTITY);
      setUniformValue(prog, 'st_NormalMatrix', [1, 0, 0, 0, 1, 0, 0, 0, 1]);
    }
  }

  function packPassEnabled(name) {
    const entries = currentPack?.programToggleEntries || [];
    const worldKeys = new Set([`program.world0/${name}.enabled`, `program.${name}.enabled`]);
    let enabled = true;
    let found = false;
    for (const entry of entries) {
      if (!worldKeys.has(entry.key)) continue;
      if (entry.condition && !evaluateBooleanExpression(entry.condition, definitions)) continue;
      found = true;
      enabled = evaluateBooleanExpression(entry.value, definitions);
    }
    if (!found) {
      const toggles = currentPack?.programToggles || {};
      for (const key of worldKeys) {
        if (Object.prototype.hasOwnProperty.call(toggles, key)) {
          return evaluateBooleanExpression(toggles[key], definitions);
        }
      }
    }
    return enabled;
  }

  function collectPasses() {
    const existing = new Set(listShaderPackPrograms(currentPack, 'overworld'));
    if (!definitions) {
      // Any translated program carries the pack's active settings defines.
      const seedName = ['gbuffers_terrain', 'composite', 'final'].find((name) => existing.has(name));
      if (seedName) {
        try { definitions = translate(seedName).macros || {}; } catch { definitions = {}; }
      } else definitions = {};
    }
    const names = [];
    const add = (name) => {
      if (!existing.has(name)) return;
      if (!shaderPackProgramPath(currentPack, name, 'fragment', 'overworld')) return;
      if (!packPassEnabled(name)) return;
      names.push(name);
    };
    add('deferred');
    add('deferred1');
    for (let i = 0; i <= 15; i++) add(i === 0 ? 'composite' : `composite${i}`);
    add('final');
    return names;
  }

  function buildMatrices(camera, view, widthValue, heightValue, worldScale = 1, lightDir = null) {
    const scale = Math.max(1e-4, Number(worldScale) || 1);
    const projection = projectionFor(camera, widthValue, heightValue);
    const invProjection = M4.invert(projection) || IDENTITY;
    // Engine camera.view looks down +Z. Convert to OpenGL's -Z forward by
    // flipping the Z basis column, then translate to the scaled eye.
    const rotOurs = rotationOnly(view);
    const flipZ = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, -1, 0, 0, 0, 0, 1];
    const rotView = M4.multiply(flipZ, rotOurs);
    const rotViewInverse = M4.invert(rotView) || IDENTITY;
    const eyeRaw = M4.invert(view);
    const eyeBase = eyeRaw ? [eyeRaw[12], eyeRaw[13], eyeRaw[14]] : [0, 0, 0];
    const eye = scale === 1 ? eyeBase : eyeBase.map((value) => value * scale);
    const worldView = M4.translate(-eye[0], -eye[1], -eye[2]);
    const scaledView = M4.multiply(rotView, worldView);
    const angle = 0;
    const sunRot = (SUN_PATH_ROTATION * Math.PI) / 180;
    const fallbackSunDir = [
      -Math.sin(angle),
      Math.cos(angle) * Math.cos(sunRot),
      Math.cos(angle) * -Math.sin(sunRot),
    ];
    const sunDir = lightDir || fallbackSunDir;
    const lightView = M4.lookAt(
      [sunDir[0] * 200, sunDir[1] * 200, sunDir[2] * 200],
      [0, 0, 0],
      [0, 1, 0],
    );
    const shadowModelView = rotationOnly(lightView);
    const shadowModelViewInverse = M4.invert(shadowModelView) || IDENTITY;
    const s = 1 / Math.max(1, shadowDistance);
    const shadowProjection = [
      s, 0, 0, 0,
      0, s, 0, 0,
      0, 0, s, 0,
      0, 0, 0, 1,
    ];
    const shadowProjectionInverse = [
      shadowDistance, 0, 0, 0,
      0, shadowDistance, 0, 0,
      0, 0, shadowDistance, 0,
      0, 0, 0, 1,
    ];
    return {
      eye, view: scaledView, worldView, projection, invProjection, rotView, rotViewInverse,
      shadowModelView, shadowModelViewInverse, shadowProjection, shadowProjectionInverse,
      sunDir, width: widthValue, height: heightValue, worldScale: scale,
    };
  }

  function drawShadowMap(objects, ctx) {
    ensureShadowProgram();
    gl.bindFramebuffer(gl.FRAMEBUFFER, shadow.fbo);
    gl.viewport(0, 0, SHADOW_SIZE, SHADOW_SIZE);
    gl.disable(gl.BLEND);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LESS);
    gl.depthMask(true);
    gl.colorMask(false, false, false, false);
    gl.clearDepth(1);
    gl.clear(gl.DEPTH_BUFFER_BIT);
    gl.useProgram(shadowProgram.program);
    gl.uniform1f(shadowProgram.bias, shadowMapBias);
    for (const object of objects) {
      if (object.kind === 'voxel' && object.translucent) continue;
      const scale = ctx.worldScale || 1;
      const modelPack = scale === 1 ? object.model : M4.multiply(M4.scale(scale, scale, scale), object.model);
      // ToShadow receives camera-relative world coordinates (not camera view
      // space), so the shadow pass uses the translation-only world view.
      const worldModel = M4.multiply(ctx.worldView, modelPack);
      const shadowModel = M4.multiply(ctx.shadowProjection, M4.multiply(ctx.shadowModelView, worldModel));
      const mvp = M4.multiply(shadowModel, IDENTITY);
      gl.uniformMatrix4fv(shadowProgram.mvp, false, new Float32Array(mvp));
      if (object.kind === 'quad') {
        gl.bindVertexArray(res.quadVao);
        gl.drawArrays(gl.TRIANGLES, 0, 6);
      } else if (object.mesh) {
        gl.bindVertexArray(object.mesh.vao);
        gl.drawArrays(gl.TRIANGLES, 0, object.mesh.vertexCount);
      }
      lastInfo.shadowDraws += 1;
    }
    gl.colorMask(true, true, true, true);
    gl.bindVertexArray(null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  function drawSky(ctx) {
    const prog = ensureSkyProgram();
    const fbo = ensureGeometryFbo([0]);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.viewport(0, 0, width, height);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    gl.disable(gl.CULL_FACE);
    gl.depthMask(false);
    gl.useProgram(prog.program);
    gl.uniformMatrix4fv(prog.invViewRot, false, new Float32Array(ctx.rotViewInverse));
    gl.uniformMatrix4fv(prog.invProjection, false, new Float32Array(ctx.invProjection));
    gl.uniform3fv(prog.sunDir, ctx.sunDir);
    gl.uniform1f(prog.timeBrightness, ctx.timeState?.timeBrightness ?? 1);
    gl.bindVertexArray(res.skyVao);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    gl.bindVertexArray(null);
    lastInfo.drawCalls += 1;
  }

  function drawGeometry(prog, ctx, object) {
    gl.useProgram(prog.program);
    bindCommonUniforms(prog, ctx, null);
    applyObjectUniforms(prog, ctx, object);
    bindSamplers(prog, ctx, object, null);
    if (prog.uniforms.has('u_pack_atlas_grid')) {
      setUniformValue(prog, 'u_pack_atlas_grid', [ctx.atlas.cols, ctx.atlas.rows]);
    }
    if (object.kind === 'voxel') {
      if (object.cull) {
        gl.enable(gl.CULL_FACE);
        gl.cullFace(gl.BACK);
        // Fisheye cube faces use a reflected view basis; the retained path
        // inverts its front-face rule per face and the pack path must do the
        // same (params.frontFaceCW === false) or opaque voxels get culled.
        gl.frontFace(ctx.frontFaceCW === false ? gl.CCW : gl.CW);
      } else {
        gl.disable(gl.CULL_FACE);
      }
      gl.bindVertexArray(object.mesh.vao);
      gl.drawArrays(gl.TRIANGLES, 0, object.mesh.vertexCount);
    } else if (object.kind === 'quad') {
      gl.disable(gl.CULL_FACE);
      gl.bindVertexArray(res.quadVao);
      gl.drawArrays(gl.TRIANGLES, 0, 6);
    } else if (object.mesh) {
      gl.disable(gl.CULL_FACE);
      gl.bindVertexArray(object.mesh.vao);
      gl.drawArrays(gl.TRIANGLES, 0, object.mesh.vertexCount);
    }
    gl.bindVertexArray(null);
    lastInfo.drawCalls += 1;
  }

  function drawFullscreen(prog, ctx, passName, texturesMap) {
    gl.useProgram(prog.program);
    bindCommonUniforms(prog, ctx, null);
    applyObjectUniforms(prog, ctx, null);
    bindSamplers(prog, ctx, null, passName);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    gl.disable(gl.CULL_FACE);
    gl.depthMask(false);
    gl.bindVertexArray(res.fullscreenVao);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    gl.bindVertexArray(null);
    lastInfo.drawCalls += 1;
  }

  function postPassTargets(prog, name) {
    const outputs = prog.fragIndices || [0];
    if (name === 'final') return { targets: outputs.map((index) => index), screen: true };
    const mapping = prog.drawBuffers && prog.drawBuffers.length
      ? prog.drawBuffers
      : outputs;
    const targets = outputs.map((_, index) => mapping[index] ?? index);
    return { targets, screen: false };
  }

  function copyDepthForSampling(sourceFbo) {
    if (!depthCopyFbo || !sourceFbo) return;
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, sourceFbo);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, depthCopyFbo);
    gl.blitFramebuffer(0, 0, width, height, 0, 0, width, height, gl.DEPTH_BUFFER_BIT, gl.NEAREST);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  function render(params) {
    if (disposed) return { ok: false, error: 'disposed' };
    const packRequest = params.shaderPack;
    if (!packRequest?.pack) return { ok: false, error: 'missing shader pack' };
    if (currentPack !== packRequest.pack) {
      resetPack(packRequest.pack);
      buildVoxelAtlas.cache = null;
    }
    currentPack = packRequest.pack;
    const texturesMap = packRequest.textures || null;
    const frameStarted = performance.now();
    frame += 1;
    if (!startTime) startTime = performance.now();
    const outputWidth = Math.max(1, Math.round(params.width || 1));
    const outputHeight = Math.max(1, Math.round(params.height || 1));
    const renderScale = Math.max(0.2, Math.min(1, Number(params.renderScale) || 1));
    const widthValue = Math.max(1, Math.round(outputWidth * renderScale));
    const heightValue = Math.max(1, Math.round(outputHeight * renderScale));
    ensureTargetsSize(widthValue, heightValue, texturesMap);
    // Fisheye passes supply face-indexed history slots so each cube face keeps
    // its own temporal/reflection buffers across frames.
    selectColortexSet(params.historySlot ?? 0);
    if (!noiseTexture) noiseTexture = createProceduralNoise();
    const view = params.view || IDENTITY;
    const camera = params.camera || { lens: 'perspective', fov: 60 };
    // Export supplies an explicit frame clock (frame0 = 0, step = 1/fps) so
    // animated pack shaders render deterministically instead of chasing wall
    // time; the viewport keeps using elapsed time since the pack loaded.
    const explicitSeconds = params.shaderPack?.timeSeconds;
    const timeSeconds = explicitSeconds != null && Number.isFinite(Number(explicitSeconds))
      ? Math.max(0, Number(explicitSeconds))
      : Math.max(0, (performance.now() - startTime) / 1000);
    const timeState = packTimeState(currentPack, params.time ?? params.shaderPack?.time ?? 6000, { timeSeconds, frame });
    const ctx = buildMatrices(camera, view, widthValue, heightValue, packRequest.worldScale || 1, timeState.lightDir);
    ctx.texturesMap = texturesMap;
    ctx.timeSeconds = timeSeconds;
    ctx.timeState = timeState;
    ctx.packUniforms = timeState.uniforms;
    ctx.sunDir = timeState.sunDir;
    ctx.lightDir = timeState.lightDir;
    ctx.atlas = buildVoxelAtlas(params.voxelTextures || null);
    ctx.frontFaceCW = params.frontFaceCW !== false;
    lastInfo = {
      pack: currentPack.name,
      passes: [],
      programs: [],
      drawCalls: 0,
      shadowDraws: 0,
      shadowSize: SHADOW_SIZE,
      width: outputWidth,
      height: outputHeight,
      renderWidth: widthValue,
      renderHeight: heightValue,
      renderScale,
      worldScale: ctx.worldScale,
      atlas: { cols: ctx.atlas.cols, rows: ctx.atlas.rows },
      timeTicks: timeState.ticks,
      sunAngle: timeState.sunAngle,
      timeAngle: timeState.timeAngle,
      timeBrightness: timeState.timeBrightness,
      shadowFade: timeState.shadowFade,
      sunDir: timeState.sunDir.slice(),
      lightDir: timeState.lightDir.slice(),
    };

    // Separate the incoming display objects into renderer-friendly records.
    const objects = [];
    for (const object of params.objects || []) {
      if (object.mesh) {
        objects.push({
          kind: object.voxel ? 'voxel' : 'mesh',
          mesh: object.mesh,
          model: object.model,
          voxelTextured: object.voxelTextured === true,
          translucent: object.voxel && (object.renderType === 'translucent' || object.blend === true && object.depthWrite === false),
          renderType: object.renderType || 'opaque',
          cull: object.cull === true,
        });
      } else if (object.resource?.texture) {
        objects.push({
          kind: 'quad',
          texture: object.resource.texture,
          model: object.model,
        });
      }
    }
    const opaque = objects.filter((object) => !object.translucent);
    const translucent = objects.filter((object) => object.translucent);

    // Shadow map. Fisheye face 0 renders it; the other five faces share the
    // same eye and sun direction, so reusing it halves the geometry work.
    if (params.skipShadow !== true) drawShadowMap(opaque, ctx);

    // Initial color buffers: clear every used colortex/front to black, then
    // draw the sky into colortex0 before geometry overwrites its pixels.
    clearTexture(ensureColortex(0).front, [0, 0, 0, 0]);
    drawSky(ctx);

    // Geometry programs.
    const terrain = getProgram('gbuffers_terrain', 'voxel');
    const terrainQuad = getProgram('gbuffers_terrain', 'quad');
    const terrainMesh = getProgram('gbuffers_terrain', 'mesh');
    const hasWater = Boolean(shaderPackProgramPath(currentPack, 'gbuffers_water', 'fragment', 'overworld'));
    const water = hasWater ? getProgram('gbuffers_water', 'voxel') : null;

    const geometryBatch = (progForObject, list, blend) => {
      if (!list.length) return;
      for (const object of list) {
        const prog = progForObject(object);
        if (!prog) continue;
        const targets = prog.drawBuffers && prog.drawBuffers.length ? prog.drawBuffers : [0];
        const fbo = ensureGeometryFbo(targets);
        gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
        gl.viewport(0, 0, widthValue, heightValue);
        gl.enable(gl.DEPTH_TEST);
        gl.depthFunc(gl.LESS);
        gl.depthMask(!blend);
        if (blend) {
          gl.enable(gl.BLEND);
          gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        } else {
          gl.disable(gl.BLEND);
        }
        drawGeometry(prog, ctx, object);
        lastInfo.programs.push(prog.name);
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    };

    // Clear depth once through the first geometry framebuffer; all geometry
    // FBOs share the same depth texture.
    const firstFbo = ensureGeometryFbo([0]);
    ctx.depthSampler = depthCopyTexture;
    gl.bindFramebuffer(gl.FRAMEBUFFER, firstFbo);
    gl.viewport(0, 0, widthValue, heightValue);
    gl.depthMask(true);
    gl.clearDepth(1);
    gl.clear(gl.DEPTH_BUFFER_BIT);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    copyDepthForSampling(firstFbo);

    geometryBatch((object) => (
      object.kind === 'voxel' ? terrain
        : (object.kind === 'quad' ? terrainQuad : terrainMesh)
    ), opaque, false);
    copyDepthForSampling(firstFbo);
    geometryBatch(() => (water || terrain), translucent, true);

    // Fullscreen post chain.
    const passes = collectPasses();
    for (const passName of passes) {
      let prog;
      try {
        prog = getProgram(passName, 'fullscreen');
      } catch (error) {
        lastInfo.errors = [...(lastInfo.errors || []), String(error.message || error)];
        continue;
      }
      const routing = postPassTargets(prog, passName);
      if (routing.screen) {
        // Cube-map fisheye passes render each final face into the cube face
        // FBO instead of the canvas.
        gl.bindFramebuffer(gl.FRAMEBUFFER, params.outputFramebuffer || null);
        const viewport = params.viewport;
        const vx = viewport ? (viewport.x ?? 0) : 0;
        const vy = viewport ? (viewport.y ?? 0) : 0;
        const vw = viewport ? (viewport.width ?? viewport.w) : widthValue;
        const vh = viewport ? (viewport.height ?? viewport.h) : heightValue;
        // Packs like Solas' final only write .rgb; the editor canvas has an
        // alpha channel, so an undefined zero alpha would hide the whole frame
        // over the underlay. Clear the region to alpha 1 and mask alpha while
        // the final quad runs.
        gl.viewport(vx, vy, vw, vh);
        gl.enable(gl.SCISSOR_TEST);
        gl.scissor(vx, vy, vw, vh);
        gl.colorMask(true, true, true, true);
        gl.clearColor(0, 0, 0, 1);
        gl.clear(gl.COLOR_BUFFER_BIT);
        gl.disable(gl.SCISSOR_TEST);
        gl.colorMask(true, true, true, false);
        drawFullscreen(prog, ctx, passName, texturesMap);
        gl.colorMask(true, true, true, true);
        lastInfo.passes.push(passName);
        lastInfo.programs.push(`${passName}[final]`);
        continue;
      }
      // Attach destination back buffers for each output target.
      const targets = routing.targets;
      const keyPrefix = `${passName}|`;
      const fbo = ensurePassFbo(targets, keyPrefix);
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.viewport(0, 0, widthValue, heightValue);
      drawFullscreen(prog, ctx, passName, texturesMap);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      // Swap fronts for the targets written by this pass.
      for (const target of targets) {
        const entry = ensureColortex(target);
        const temp = entry.front;
        entry.front = entry.back;
        entry.back = temp;
      }
      lastInfo.passes.push(passName);
      lastInfo.programs.push(passName);
    }
    // FBOs cache texture attachments; ping-pong swaps invalidate them, so
    // rebuild them once per frame rather than deleting/recreating after every
    // pass.
    for (const [k, value] of geometryFbos) {
      gl.deleteFramebuffer(value);
      geometryFbos.delete(k);
    }
    for (const [k, value] of passFbos) {
      gl.deleteFramebuffer(value);
      passFbos.delete(k);
    }
    gl.bindVertexArray(null);
    gl.disable(gl.DEPTH_TEST);
    gl.depthMask(false);
    gl.useProgram(null);

    lastInfo.frameMs = performance.now() - frameStarted;
    return { ok: true, drawCalls: lastInfo.drawCalls, frameMs: lastInfo.frameMs, info: lastInfo };
  }

  function info() {
    return lastInfo;
  }

  function dispose() {
    disposed = true;
    try {
      if (whiteTexture) gl.deleteTexture(whiteTexture);
      if (blackTexture) gl.deleteTexture(blackTexture);
      if (noiseTexture) gl.deleteTexture(noiseTexture);
      if (depthTexture) gl.deleteTexture(depthTexture);
      if (depthCopyTexture) gl.deleteTexture(depthCopyTexture);
      if (depthCopyFbo) gl.deleteFramebuffer(depthCopyFbo);
      if (shadow) { gl.deleteTexture(shadow.depth); gl.deleteFramebuffer(shadow.fbo); }
      disposeColortexSets();
      for (const fbo of geometryFbos.values()) gl.deleteFramebuffer(fbo);
      for (const fbo of passFbos.values()) gl.deleteFramebuffer(fbo);
      for (const texture of textures.values()) gl.deleteTexture(texture);
      if (buildVoxelAtlas.cache?.texture && buildVoxelAtlas.cache.texture !== whiteTexture) gl.deleteTexture(buildVoxelAtlas.cache.texture);
      for (const entry of programCache.values()) gl.deleteProgram(entry.program);
      if (skyProgram) gl.deleteProgram(skyProgram.program);
      if (shadowProgram) gl.deleteProgram(shadowProgram.program);
    } catch { /* context may be gone */ }
  }

  return { render, info, dispose };
}
