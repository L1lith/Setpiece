import { hexToRgb } from './material.js';

const NUMBER = (value) => {
  const n = Number(value);
  return Number.isFinite(n) ? n.toFixed(6) : '0.0';
};
const COLOR = (value) => {
  const [r, g, b] = hexToRgb(value);
  return `vec3(${(r / 255).toFixed(6)}, ${(g / 255).toFixed(6)}, ${(b / 255).toFixed(6)})`;
};
const clamp01 = (expression) => `clamp(${expression}, 0.0, 1.0)`;

const NOISE = `
float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}
float valueNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash21(i), hash21(i + vec2(1.0, 0.0)), f.x),
             mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), f.x), f.y);
}
float fbm2(vec2 p, float detail) {
  float value = 0.0;
  float amplitude = 0.5;
  for (int i = 0; i < 8; i++) {
    if (float(i) >= detail) break;
    value += valueNoise(p) * amplitude;
    p *= 2.03;
    amplitude *= 0.5;
  }
  return value;
}
float perlin2(vec2 p, float detail, float seed) {
  return fbm2(p + vec2(seed * 17.13, seed * 3.7), detail);
}
float voronoiEdge2(vec3 p, float phase, float warp, float speed, vec2 drift) {
  float t = p.z * speed + phase;
  vec2 warped = p.xy + (vec2(fbm2(p.xy * 3.1 + t * 0.19 + phase * 5.3, 3.0),
                             fbm2(p.xy * 2.7 - t * 0.15 + 7.1 + phase * 2.9, 3.0)) - 0.5) * warp
                           + vec2(sin(p.y * 18.0 + t * 0.9), cos(p.x * 15.0 - t * 0.75 + phase)) * 0.018
                           + p.z * drift;
  vec2 cell = floor(warped);
  float first = 10.0;
  float second = 10.0;
  for (int y = -1; y <= 1; y++) {
    for (int x = -1; x <= 1; x++) {
      vec2 neighbor = vec2(float(x), float(y));
      vec2 point = cell + neighbor + vec2(hash21(cell + neighbor), hash21(cell + neighbor + 19.0));
      float distance = length(warped - point);
      if (distance < first) { second = first; first = distance; }
      else if (distance < second) { second = distance; }
    }
  }
  float border = clamp((second - first) / 0.16, 0.0, 1.0);
  return 1.0 - border * border * (3.0 - 2.0 * border);
}
float voronoi2(vec2 p) {
  vec2 cell = floor(p);
  float nearest = 1.0;
  for (int y = -1; y <= 1; y++) {
    for (int x = -1; x <= 1; x++) {
      vec2 neighbor = vec2(float(x), float(y));
      vec2 point = cell + neighbor + vec2(hash21(cell + neighbor), hash21(cell + neighbor + 19.0));
      nearest = min(nearest, length(p - point));
    }
  }
  return clamp(nearest, 0.0, 1.0);
}
`;

function nodeInputType(node, key) {
  return node.inputs?.[key]?.socket?.name || 'float';
}

function defaultValueOfType(type) {
  if (type === 'vector' || type === 'vec2' || type === 'color') return type === 'color' ? 'vec3(0.0)' : 'vec4(0.0)';
  return '0.0';
}

function compileNode(graph, node, outputKey, stack) {
  if (!node || stack.has(node.id)) return null;
  const nextStack = new Set(stack).add(node.id);
  const input = (key) => {
    const connection = graph.incoming.get(`${node.id}:${key}`);
    if (!connection) return defaultValueOfType(nodeInputType(node, key));
    return compileNode(graph, graph.nodes.get(connection.source), connection.sourceOutput, nextStack);
  };
  const control = (key, fallback) => {
    const value = node.controls?.[key]?.value;
    return value == null ? fallback : value;
  };
  const component = (key) => ['x', 'y', 'z', 'w'].indexOf(key);

  switch (node.kind) {
    case 'uv': {
      const index = component(outputKey);
      if (index >= 0) return `uv[${index}]`;
      return 'vec2(uv.x, uv.y)';
    }
    case 'time':
      return 'u_time';
    case 'value':
      return NUMBER(control('value', 0));
    case 'color':
      return COLOR(control('color', '#ffffff'));
    case 'split': {
      const vector = input('vector');
      const index = component(outputKey);
      return index >= 0 ? `(${vector})[${index}]` : null;
    }
    case 'combine': {
      const vector = `vec4(${input('x')}, ${input('y')}, ${input('z')}, ${input('w')})`;
      const index = component(outputKey);
      return index >= 0 ? `(${vector})[${index}]` : vector;
    }
    case 'math': {
      const a = graph.incoming.has(`${node.id}:a`) ? input('a') : NUMBER(control('a', 0));
      const b = graph.incoming.has(`${node.id}:b`) ? input('b') : NUMBER(control('b', 0));
      const op = control('op', 'add');
      if (op === 'multiply') return `((${a}) * (${b}))`;
      if (op === 'subtract') return `((${a}) - (${b}))`;
      if (op === 'min') return `min(${a}, ${b})`;
      if (op === 'max') return `max(${a}, ${b})`;
      return `((${a}) + (${b}))`;
    }
    case 'noise': {
      const vector = input('vector');
      const index = component(outputKey);
      if (index < 0) return null;
      const scale = NUMBER(control('scale', 6));
      const detail = NUMBER(control('detail', 4));
      return `perlin2((${vector}).xy * ${scale}, ${detail}, ${NUMBER(index)})`;
    }
    case 'voronoi': {
      const vector = input('uv');
      return `voronoi2((${vector}).xy * ${NUMBER(control('scale', 6))})`;
    }
    case 'voronoiEdges': {
      const vector = input('uv');
      const scale = graph.incoming.has(`${node.id}:scale`)
        ? input('scale')
        : NUMBER(control('scale', 8));
      const phase = NUMBER(control('phase', 0));
      const warp = NUMBER(control('warp', 0.28));
      const speed = graph.incoming.has(`${node.id}:speed`)
        ? `(${NUMBER(control('speed', 1))} * (${input('speed')}))`
        : NUMBER(control('speed', 1));
      const driftX = NUMBER(control('driftX', 0));
      const driftY = NUMBER(control('driftY', 0));
      return `voronoiEdge2(vec3((${vector}).xy * ${scale}, (${vector}).z), ${phase}, ${warp}, ${speed}, vec2(${driftX}, ${driftY}))`;
    }
    case 'wave': {
      const vector = input('vector');
      const scale = graph.incoming.has(`${node.id}:scale`)
        ? input('scale')
        : NUMBER(control('scale', 3.5));
      const speed = graph.incoming.has(`${node.id}:speed`)
        ? input('speed')
        : NUMBER(control('speed', 0.45));
      const amplitude = NUMBER(control('amplitude', 0.8));
      return `clamp(0.5 + ${amplitude} * (sin(((${vector}).x + (${vector}).y) * ${scale} * 6.2831853 + (${vector}).z * ${speed} * 6.2831853) * 0.35 + sin(((${vector}).x * 1.7 - (${vector}).y * 0.8) * ${scale} * 4.2 - (${vector}).z * ${speed} * 4.9) * 0.25), 0.0, 1.0)`;
    }
    case 'checker': {
      const vector = input('uv');
      const scale = NUMBER(control('scale', 8));
      return `mod(floor((${vector}).x * ${scale}) + floor((${vector}).y * ${scale}), 2.0)`;
    }
    case 'gradient': {
      const vector = input('uv');
      const angle = `(${NUMBER(control('angle', 0))} * 0.0174532925)`;
      return `clamp(0.5 + ((${vector}).x - 0.5) * cos(${angle}) + ((${vector}).y - 0.5) * sin(${angle}), 0.0, 1.0)`;
    }
    case 'ramp': {
      const value = clamp01(input('value'));
      return `mix(${COLOR(control('dark', '#12233f'))}, ${COLOR(control('light', '#9fc7ff'))}, ${value})`;
    }
    case 'mixColor': {
      const factor = clamp01(graph.incoming.has(`${node.id}:factor`) ? input('factor') : NUMBER(control('factor', 0.5)));
      return `mix(${input('a')}, ${input('b')}, ${factor})`;
    }
    case 'vectorColor': {
      const vector = input('vector');
      return `vec3((${vector}).xyz)`;
    }
    case 'property':
      return NUMBER(control('value', 0));
    case 'output':
      if (outputKey === 'alpha') {
        return graph.incoming.has(`${node.id}:alpha`) ? clamp01(input('alpha')) : '1.0';
      }
      if (outputKey === 'height') {
        return graph.incoming.has(`${node.id}:height`) ? clamp01(input('height')) : '0.5';
      }
      return input('color');
    default:
      return null;
  }
}

export function compileHeightExpression(graph) {
  const output = [...graph.nodes.values()].find((node) => node.kind === 'output');
  if (!output || !graph.incoming.has(`${output.id}:height`)) return null;
  return compileNode(graph, output, 'height', new Set());
}

export function compileGraphShader(graph) {
  const output = [...graph.nodes.values()].find((node) => node.kind === 'output');
  if (!output) return null;
  const color = compileNode(graph, output, 'color', new Set());
  const alpha = compileNode(graph, output, 'alpha', new Set());
  if (!color || !alpha) return null;
  return `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 outColor;
uniform float u_time;
${NOISE}
void main() {
  vec2 uv = v_uv;
  vec3 color = ${color};
  float alpha = ${alpha};
  outColor = vec4(clamp(color, 0.0, 1.0), clamp(alpha, 0.0, 1.0));
}
`;
}

export function createGraphRenderer() {
  const canvas = document.createElement('canvas');
  canvas.width = 320;
  canvas.height = 320;
  const gl = canvas.getContext('webgl2', { preserveDrawingBuffer: true, alpha: true, premultipliedAlpha: false });
  if (!gl) return null;
  const vertexSource = `#version 300 es
    in vec2 a_position;
    out vec2 v_uv;
    void main() {
      v_uv = a_position * 0.5 + 0.5;
      gl_Position = vec4(a_position, 0.0, 1.0);
    }
  `;
  const compile = (type, source) => {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      const message = gl.getShaderInfoLog(shader);
      gl.deleteShader(shader);
      throw new Error(message);
    }
    return shader;
  };
  const buffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  let cachedSource = '';
  let program = null;
  let position = null;
  let timeLocation = null;
  return {
    resize(width, height) {
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
      }
    },
    render(source, time) {
      try {
        if (source !== cachedSource) {
          if (program) gl.deleteProgram(program);
          program = gl.createProgram();
          gl.attachShader(program, compile(gl.VERTEX_SHADER, vertexSource));
          gl.attachShader(program, compile(gl.FRAGMENT_SHADER, source));
          gl.linkProgram(program);
          if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
            throw new Error(gl.getProgramInfoLog(program));
          }
          position = gl.getAttribLocation(program, 'a_position');
          timeLocation = gl.getUniformLocation(program, 'u_time');
          cachedSource = source;
        }
        gl.viewport(0, 0, canvas.width, canvas.height);
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);
        gl.useProgram(program);
        gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
        gl.enableVertexAttribArray(position);
        gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);
        if (timeLocation) gl.uniform1f(timeLocation, time);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        return canvas;
      } catch (error) {
        console.error('graph shader failed', error);
        cachedSource = '';
        program = null;
        return null;
      }
    },
  };
}
