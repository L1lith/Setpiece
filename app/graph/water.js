import {
  hexToRgb,
  mixRgb,
  rgbToHex,
  samplePerlin,
} from './material.js';

const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const smoothstep = (edge0, edge1, value) => {
  const t = clamp((value - edge0) / Math.max(1e-6, edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
};

export function waterParamsFromControls(controls = {}) {
  return {
    water: controls.waterColor?.value || '#0093ff',
    lightFoam: controls.lightFoam?.value || '#ffffff',
    darkFoam: controls.darkFoam?.value || '#00368c',
    foamDistance: Number(controls.foamDistance?.value ?? 1.5),
    flowSpeed: Number(controls.flowSpeed?.value ?? 0.01),
    choppiness: Number(controls.choppiness?.value ?? 0.01),
    size: Number(controls.size?.value ?? 2),
  };
}

export function sampleWater(u, v, time, params) {
  const flow = time * params.flowSpeed;
  const size = Math.max(0.01, params.size);
  const a = samplePerlin(u + flow * 0.8, v + flow * 0.3, size * 3, 4);
  const b = samplePerlin(u - flow * 1.4 + 11.3, v - flow * 0.5, size * 6, 3);
  const wave = smoothstep(0.35 - params.choppiness * 8, 0.75, a + b * 0.35);
  const foam = smoothstep(0.60 - params.foamDistance * 0.03, 0.88, b * 0.8 + a * 0.35);
  const water = hexToRgb(params.water);
  const light = hexToRgb(params.lightFoam);
  const dark = hexToRgb(params.darkFoam);
  let rgb = mixRgb(dark, water, wave);
  rgb = mixRgb(rgb, light, foam * 0.75);
  const highlight = smoothstep(0.82, 1, a) * 0.18;
  rgb = rgb.map((value) => value + (255 - value) * highlight);
  return rgbToHex(rgb);
}

function compile(gl, type, source) {
  const shader = gl.createShader(type);
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const message = gl.getShaderInfoLog(shader);
    gl.deleteShader(shader);
    throw new Error(message);
  }
  return shader;
}

export function createWaterRenderer() {
  const canvas = document.createElement('canvas');
  canvas.width = 160;
  canvas.height = 160;
  const gl = canvas.getContext('webgl2', { preserveDrawingBuffer: true, alpha: false });
  if (!gl) return null;
  const vertex = `#version 300 es
    in vec2 a_position;
    void main() { gl_Position = vec4(a_position, 0.0, 1.0); }
  `;
  const fragment = `#version 300 es
    precision highp float;
    uniform vec2 u_resolution;
    uniform float u_time;
    uniform vec3 u_water;
    uniform vec3 u_light;
    uniform vec3 u_dark;
    uniform float u_foam;
    uniform float u_flow;
    uniform float u_chop;
    uniform float u_size;
    out vec4 outColor;
    float hash(vec2 p) {
      p = fract(p * vec2(123.34, 456.21));
      p += dot(p, p + 45.32);
      return fract(p.x * p.y);
    }
    float noise(vec2 p) {
      vec2 i = floor(p); vec2 f = fract(p);
      f = f * f * (3.0 - 2.0 * f);
      return mix(mix(hash(i), hash(i + vec2(1,0)), f.x),
                 mix(hash(i + vec2(0,1)), hash(i + vec2(1,1)), f.x), f.y);
    }
    float fbm(vec2 p) {
      float v = 0.0; float a = 0.5;
      for (int i = 0; i < 4; i++) { v += noise(p) * a; p *= 2.03; a *= 0.5; }
      return v;
    }
    void main() {
      vec2 uv = gl_FragCoord.xy / u_resolution;
      float t = u_time;
      vec2 flow = vec2(u_flow * 0.8, u_flow * 0.3) * t;
      float a = fbm((uv + flow) * u_size * 3.0);
      float b = fbm((uv - flow * 1.4 + 11.3) * u_size * 6.0);
      float wave = smoothstep(0.35 - u_chop * 8.0, 0.75, a + b * 0.35);
      float foam = smoothstep(0.60 - u_foam * 0.03, 0.88, b * 0.8 + a * 0.35);
      vec3 color = mix(u_dark, u_water, wave);
      color = mix(color, u_light, foam * 0.75);
      color += (1.0 - color) * smoothstep(0.82, 1.0, a) * 0.18;
      outColor = vec4(color, 1.0);
    }
  `;
  try {
    const program = gl.createProgram();
    gl.attachShader(program, compile(gl, gl.VERTEX_SHADER, vertex));
    gl.attachShader(program, compile(gl, gl.FRAGMENT_SHADER, fragment));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      return null;
    }
    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const location = gl.getAttribLocation(program, 'a_position');
    gl.enableVertexAttribArray(location);
    gl.vertexAttribPointer(location, 2, gl.FLOAT, false, 0, 0);
    const uniforms = {
      resolution: gl.getUniformLocation(program, 'u_resolution'),
      time: gl.getUniformLocation(program, 'u_time'),
      water: gl.getUniformLocation(program, 'u_water'),
      light: gl.getUniformLocation(program, 'u_light'),
      dark: gl.getUniformLocation(program, 'u_dark'),
      foam: gl.getUniformLocation(program, 'u_foam'),
      flow: gl.getUniformLocation(program, 'u_flow'),
      chop: gl.getUniformLocation(program, 'u_chop'),
      size: gl.getUniformLocation(program, 'u_size'),
    };
    const toRgb = (value) => hexToRgb(value).map((channel) => channel / 255);
    return {
      canvas,
      resize(width, height) {
        const nextW = Math.max(16, Math.round(width));
        const nextH = Math.max(16, Math.round(height));
        if (canvas.width !== nextW || canvas.height !== nextH) {
          canvas.width = nextW;
          canvas.height = nextH;
        }
      },
      render(params, time) {
        gl.viewport(0, 0, canvas.width, canvas.height);
        gl.useProgram(program);
        gl.uniform2f(uniforms.resolution, canvas.width, canvas.height);
        gl.uniform1f(uniforms.time, time);
        gl.uniform3fv(uniforms.water, toRgb(params.water));
        gl.uniform3fv(uniforms.light, toRgb(params.lightFoam));
        gl.uniform3fv(uniforms.dark, toRgb(params.darkFoam));
        gl.uniform1f(uniforms.foam, params.foamDistance);
        gl.uniform1f(uniforms.flow, params.flowSpeed);
        gl.uniform1f(uniforms.chop, params.choppiness);
        gl.uniform1f(uniforms.size, params.size);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        return canvas;
      },
    };
  } catch (error) {
    console.error('water shader failed', error);
    return null;
  }
}
