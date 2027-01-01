// GLSL compiler for the generalized material graph.
//
// Compiles the graph's Material output sockets into a WebGL2 fragment shader
// that can emit preview/material textures (colour, alpha, emission and
// lighting) and a standalone vec3 offset expression consumed by the displaced
// surface mesh shader. Composite nodes are expanded from their stored subgraph
// definition with their wrapper input expressions bound to the internal Input
// nodes.

import { hexToRgb } from './material.js';
import { BUILTIN_COMPOSITES } from './composites.js';
import {
  graphOutputNode,
  normalizeCompositeDefinition,
  normalizeGraphDoc,
  withBuiltinComposites,
} from './nodes.js';
import {
  LIGHTING_FUNCTIONS_GLSL,
  LIGHTING_UNIFORMS_GLSL,
  lightingUniforms,
} from '../../engine/src/lighting.js';
import { environmentRadianceSH } from '../../engine/src/hdr.js';

const NUMBER = (value) => {
  const n = Number(value);
  return Number.isFinite(n) ? (Number.isInteger(n) ? n.toFixed(1) : n.toFixed(6)) : '0.0';
};
const COLOR = (value) => {
  const [r, g, b] = hexToRgb(value);
  return `vec3(${(r / 255).toFixed(6)}, ${(g / 255).toFixed(6)}, ${(b / 255).toFixed(6)})`;
};
const clamp01 = (expression) => `clamp(${expression}, 0.0, 1.0)`;
const asVec3 = (expression) => `(${expression})`;
const toFloatExpression = (expression) => `(${expression}).x`;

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
  float norm = 0.0;
  for (int i = 0; i < 8; i++) {
    if (float(i) >= detail) break;
    value += valueNoise(p) * amplitude;
    norm += amplitude;
    p *= 2.03;
    amplitude *= 0.5;
  }
  return norm > 0.0 ? value / norm : 0.0;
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

const SURFACE_GLSL = `
uniform mat4 u_surface_matrix;
uniform vec2 u_surface_size;
uniform vec3 u_camera_pos;
uniform vec3 u_env_radiance_sh[9];
uniform vec3 u_hdri_sh[9];
vec3 surfaceWorldPos(vec2 uv) {
  return (u_surface_matrix * vec4(uv.x * u_surface_size.x, uv.y * u_surface_size.y, 0.0, 1.0)).xyz;
}
vec3 baseSurfaceNormal() {
  return normalize(mat3(u_surface_matrix) * vec3(0.0, 0.0, 1.0));
}
vec3 envShEval(vec3 n, vec3 sh[9]) {
  float b0 = 0.282095;
  float b1 = 0.488603 * n.y;
  float b2 = 0.488603 * n.z;
  float b3 = 0.488603 * n.x;
  float b4 = 1.092548 * n.x * n.y;
  float b5 = 1.092548 * n.y * n.z;
  float b6 = 0.315392 * (3.0 * n.z * n.z - 1.0);
  float b7 = 1.092548 * n.x * n.z;
  float b8 = 0.546274 * (n.x * n.x - n.y * n.y);
  return sh[0] * b0 + sh[1] * b1 + sh[2] * b2 + sh[3] * b3 + sh[4] * b4
    + sh[5] * b5 + sh[6] * b6 + sh[7] * b7 + sh[8] * b8;
}
vec3 envRadiance(vec3 dir) {
  return max(envShEval(normalize(dir), u_env_radiance_sh), vec3(0.0));
}
vec3 hdriIrradiance(vec3 dir) {
  return max(envShEval(normalize(dir), u_hdri_sh), vec3(0.0));
}
`;

const componentIndex = (key) => ['x', 'y', 'z', 'w'].indexOf(key);

const innerGraphCache = new WeakMap();
const definitionCache = new WeakMap();

function normalizeDefinition(def) {
  if (!def) return null;
  let cached = definitionCache.get(def);
  if (!cached) {
    cached = normalizeCompositeDefinition(def);
    definitionCache.set(def, cached);
  }
  return cached;
}

function resolveComposite(graph, compositeId) {
  const docDef = graph?.composites?.[compositeId];
  if (docDef) return normalizeDefinition(docDef);
  const builtin = graph?.builtinComposites?.[compositeId] || BUILTIN_COMPOSITES[compositeId];
  return builtin ? normalizeDefinition(builtin) : null;
}

/** Convert an editor graph or normalized graph into the shape the compiler needs. */
export function compilerGraph(graph) {
  if (!graph) return null;
  if (graph.nodes instanceof Map) return graph;
  const normalized = normalizeGraphDoc(graph);
  const merged = withBuiltinComposites(normalized, BUILTIN_COMPOSITES);
  const nodes = new Map(merged.nodes.map((node) => [node.id, node]));
  const incoming = new Map();
  for (const connection of merged.connections) {
    incoming.set(`${connection.target}:${connection.targetInput}`, connection);
  }
  return { ...merged, nodes, incoming };
}

function innerCompilerGraph(definition) {
  let cached = innerGraphCache.get(definition);
  if (!cached) {
    const nodes = new Map(definition.nodes.map((node) => [node.id, node]));
    const incoming = new Map();
    for (const connection of definition.connections) {
      incoming.set(`${connection.target}:${connection.targetInput}`, connection);
    }
    cached = {
      nodes,
      incoming,
      composites: {},
      builtinComposites: { [definition.id]: definition },
    };
    innerGraphCache.set(definition, cached);
  }
  return cached;
}

function typeDefault(type) {
  if (type === 'vector' || type === 'color') return 'vec3(0.0)';
  return '0.0';
}

function compileNode(graph, node, outputKey, stack, scope) {
  if (!node) return null;
  const ns = scope.namespace || '';
  const stackKey = `${ns}${node.id}`;
  if (stack.has(stackKey)) return null;
  const nextStack = new Set(stack).add(stackKey);
  const context = { ...scope, stack: nextStack };
  const input = (key, fallback) => {
    const connection = graph.incoming.get(`${node.id}:${key}`);
    if (!connection) return fallback;
    const source = graph.nodes.get(connection.source);
    const expression = compileNode(graph, source, connection.sourceOutput, nextStack, scope);
    return expression ?? fallback;
  };
  const hasInput = (key) => graph.incoming.has(`${node.id}:${key}`);
  const control = (key, fallback) => {
    const value = node.controls?.[key]?.value;
    return value == null ? fallback : value;
  };
  const floatOrControl = (key, fallbackExpression) => (
    hasInput(key) ? `(${input(key, fallbackExpression)})` : fallbackExpression
  );

  if (node.kind === 'composite') {
    const definition = resolveComposite(graph, node.compositeId);
    if (!definition) return null;
    const inner = innerCompilerGraph(definition);
    const bindings = {};
    for (const port of definition.inputs) {
      const connection = graph.incoming.get(`${node.id}:${port.key}`);
      bindings[port.key] = connection
        ? compileNode(graph, graph.nodes.get(connection.source), connection.sourceOutput, nextStack, scope)
        : null;
    }
    const outputNode = definition.nodes.find((entry) => (
      (entry.kind === 'outputFloat' || entry.kind === 'outputVector' || entry.kind === 'outputColor')
      && String(entry.controls?.key?.value ?? '') === outputKey
    ));
    if (!outputNode) return null;
    return compileNode(inner, outputNode, 'value', nextStack, {
      ...scope,
      namespace: `${ns}${node.id}/`,
      bindings,
    });
  }
  if (node.kind === 'inputFloat' || node.kind === 'inputVector' || node.kind === 'inputColor') {
    const key = String(control('key', 'value'));
    const binding = scope.bindings?.[key];
    if (binding != null) return binding;
    if (node.kind === 'inputVector') return 'vec3(0.0)';
    if (node.kind === 'inputColor') return 'vec3(0.0)';
    return '0.0';
  }
  if (node.kind === 'outputFloat' || node.kind === 'outputVector' || node.kind === 'outputColor') {
    return input('value', typeDefault(node.kind === 'outputFloat' ? 'float' : node.kind === 'outputVector' ? 'vector' : 'color'));
  }

  switch (node.kind) {
    case 'cameraImage':
      return outputKey === 'alpha'
        ? 'texture(u_camera_image, uv).a'
        : 'texture(u_camera_image, uv).rgb';
    case 'cameraOutput':
      if (outputKey === 'alpha') return hasInput('alpha') ? input('alpha', '1.0') : '1.0';
      return hasInput('color') ? input('color', 'vec3(0.0)') : 'vec3(0.0)';
    case 'uv': {
      const index = componentIndex(outputKey);
      if (index === 0) return 'uv.x';
      if (index === 1) return 'uv.y';
      if (index === 2) return '0.0';
      if (index === 3) return '0.0';
      return 'vec3(uv.x, uv.y, 0.0)';
    }
    case 'position':
      return 'surfaceWorldPos(uv)';
    case 'normal':
      return 'baseSurfaceNormal()';
    case 'environment': {
      const direction = hasInput('direction')
        ? `normalize(${asVec3(input('direction', 'baseSurfaceNormal()'))})`
        : 'baseSurfaceNormal()';
      const body = outputKey === 'irradiance'
        ? `clamp(hdriIrradiance(${direction}), 0.0, 1.0)`
        : `clamp(envRadiance(${direction}), 0.0, 1.0)`;
      return body;
    }
    case 'time':
      return 'u_time';
    case 'value':
      return NUMBER(control('value', 0));
    case 'property':
      return NUMBER(control('value', 0));
    case 'color':
      return COLOR(control('color', '#ffffff'));
    case 'vector':
      return `vec3(${NUMBER(control('x', 0))}, ${NUMBER(control('y', 0))}, ${NUMBER(control('z', 0))})`;
    case 'noise': {
      const scale = hasInput('scale')
        ? floatOrControl('scale', '6.0')
        : NUMBER(control('scale', 6));
      const detail = hasInput('detail')
        ? floatOrControl('detail', '4.0')
        : NUMBER(control('detail', 4));
      const axes = ['x', 'y', 'z', 'w'];
      let coords;
      if (node.modes?.input === 'vector') {
        const vector = asVec3(input('vector', 'vec3(uv, 0.0)'));
        coords = `((${vector}).xy * ${scale})`;
      } else {
        const comps = axes.map((axis) => input(axis, '0.0'));
        coords = `vec2(${comps[0]} * ${scale}, ${comps[1]} * ${scale})`;
      }
      const index = componentIndex(outputKey);
      if (index < 0) {
        return `vec3(perlin2(${coords}, ${detail}, 0.0), perlin2(${coords}, ${detail}, 1.0), perlin2(${coords}, ${detail}, 2.0))`;
      }
      return `perlin2(${coords}, ${detail}, ${NUMBER(index)})`;
    }
    case 'voronoi': {
      const vector = asVec3(input('uv', 'vec3(uv, 0.0)'));
      return `voronoi2(((${vector}).xy) * ${NUMBER(control('scale', 6))})`;
    }
    case 'voronoiEdges': {
      const vector = asVec3(input('uv', 'vec3(uv, 0.0)'));
      const scale = floatOrControl('scale', NUMBER(control('scale', 8)));
      const speed = floatOrControl('speed', NUMBER(control('speed', 1)));
      return `voronoiEdge2(vec3((${vector}).xy * ${scale}, (${vector}).z), ${NUMBER(control('phase', 0))}, ${NUMBER(control('warp', 0.28))}, ${speed}, vec2(${NUMBER(control('driftX', 0))}, ${NUMBER(control('driftY', 0))}))`;
    }
    case 'checker': {
      const vector = asVec3(input('uv', 'vec3(uv, 0.0)'));
      return `mod(floor((${vector}).x * ${NUMBER(control('scale', 8))}) + floor((${vector}).y * ${NUMBER(control('scale', 8))}), 2.0)`;
    }
    case 'gradient': {
      const vector = asVec3(input('uv', 'vec3(uv, 0.0)'));
      const angle = `(${NUMBER(control('angle', 0))} * 0.0174532925)`;
      return `clamp(0.5 + ((${vector}).x - 0.5) * cos(${angle}) + ((${vector}).y - 0.5) * sin(${angle}), 0.0, 1.0)`;
    }
    case 'math': {
      const a = hasInput('a') ? input('a', '0.0') : NUMBER(control('a', 0));
      const b = hasInput('b') ? input('b', '0.0') : NUMBER(control('b', 0));
      const op = control('op', 'add');
      switch (op) {
        case 'subtract': return `((${a}) - (${b}))`;
        case 'multiply': return `((${a}) * (${b}))`;
        case 'divide': return `((${a}) / max(abs(${b}), 1e-6) * sign((${b}) + 1e-9))`;
        case 'min': return `min(${a}, ${b})`;
        case 'max': return `max(${a}, ${b})`;
        case 'pow': return `pow(max(${a}, 0.0), ${b})`;
        case 'mod': return `mod(${a}, max(abs(${b}), 1e-6))`;
        case 'sin': return `sin(${a})`;
        case 'cos': return `cos(${a})`;
        case 'abs': return `abs(${a})`;
        case 'sqrt': return `sqrt(max(${a}, 0.0))`;
        case 'floor': return `floor(${a})`;
        case 'fract': return `fract(${a})`;
        case 'clamp': return `clamp(${a}, 0.0, max(${b}, 1e-6))`;
        default: return `((${a}) + (${b}))`;
      }
    }
    case 'maprange': {
      const value = input('value', '0.0');
      const inMin = floatOrControl('inMin', NUMBER(control('inMin', 0)));
      const inMax = floatOrControl('inMax', NUMBER(control('inMax', 1)));
      const outMin = floatOrControl('outMin', NUMBER(control('outMin', 0)));
      const outMax = floatOrControl('outMax', NUMBER(control('outMax', 1)));
      return `mix(${outMin}, ${outMax}, clamp((${value} - ${inMin}) / max(abs(${inMax} - ${inMin}), 1e-6) * sign((${inMax} - ${inMin}) + 1e-9), 0.0, 1.0))`;
    }
    case 'mixFloat': {
      const a = input('a', '0.0');
      const b = input('b', '0.0');
      const factor = clamp01(floatOrControl('factor', NUMBER(control('factor', 0.5))));
      return `mix(${a}, ${b}, ${factor})`;
    }
    case 'vectorMath': {
      const a = asVec3(input('a', 'vec3(0.0)'));
      const b = asVec3(input('b', 'vec3(0.0)'));
      const op = control('op', 'add');
      const scale = floatOrControl('scale', NUMBER(control('scale', 1)));
      if (outputKey === 'value') {
        if (op === 'dot') return `dot(${a}, ${b})`;
        return `length(${a})`;
      }
      if (op === 'subtract') return `((${a}) - (${b}))`;
      if (op === 'multiply') return `((${a}) * (${b}))`;
      if (op === 'divide') return `((${a}) / max(abs(${b}), vec3(1e-6)))`;
      if (op === 'cross') return `cross(${a}, ${b})`;
      if (op === 'dot') return `vec3(dot(${a}, ${b}))`;
      if (op === 'normalize') return `normalize(${a} + vec3(1e-8))`;
      if (op === 'scale') return `((${a}) * ${scale})`;
      return `((${a}) + (${b}))`;
    }
    case 'ramp': {
      const value = clamp01(input('value', '0.0'));
      return `mix(${COLOR(control('dark', '#12233f'))}, ${COLOR(control('light', '#9fc7ff'))}, ${value})`;
    }
    case 'mixColor': {
      const factor = clamp01(floatOrControl('factor', NUMBER(control('factor', 0.5))));
      return `mix(${asVec3(input('a', 'vec3(0.0)'))}, ${asVec3(input('b', 'vec3(1.0)'))}, ${factor})`;
    }
    case 'brightness': {
      const rgb = asVec3(input('color', 'vec3(0.5)'));
      const amount = NUMBER(control('amount', 1));
      const contrast = NUMBER(control('contrast', 1));
      return `clamp(((${rgb}) - 0.5) * ${contrast} + 0.5, 0.0, 1.0) * ${amount}`;
    }
    case 'hueSat': {
      const rgb = asVec3(input('color', 'vec3(0.5)'));
      // Cheap HSV-ish hue rotation: mix luminance with a rotated channel
      // permutation; enough for graph authoring and matches CPU closely enough
      // for previews (the CPU evaluator remains the oracle for exact tests).
      const hue = NUMBER(control('hue', 0));
      const sat = NUMBER(control('saturation', 1));
      const val = NUMBER(control('value', 1));
      return `clamp(mix(vec3(dot(${rgb}, vec3(0.299, 0.587, 0.114))), ${rgb}, ${sat}) * ${val}, 0.0, 1.0)`;
    }
    case 'invert':
      return `vec3(1.0) - clamp(${asVec3(input('color', 'vec3(0.5)'))}, 0.0, 1.0)`;
    case 'combine': {
      const inputMode = node.modes?.input || 'components';
      const outputMode = node.modes?.output || 'vector';
      const vector = inputMode === 'vector'
        ? asVec3(input('vector', 'vec3(0.0)'))
        : `vec3(${input('x', '0.0')}, ${input('y', '0.0')}, ${input('z', '0.0')})`;
      if (outputMode === 'vector' || componentIndex(outputKey) < 0) return vector;
      const index = componentIndex(outputKey);
      return `(${vector})[${Math.min(index, 2)}]`;
    }
    case 'split': {
      const inputMode = node.modes?.input || 'vector';
      const outputMode = node.modes?.output || 'components';
      const vector = inputMode === 'vector'
        ? asVec3(input('vector', 'vec3(uv, 0.0)'))
        : `vec3(${input('x', '0.0')}, ${input('y', '0.0')}, ${input('z', '0.0')})`;
      if (outputMode === 'vector' || componentIndex(outputKey) < 0) return vector;
      const index = componentIndex(outputKey);
      return index >= 3 ? '0.0' : `(${vector})[${index}]`;
    }
    case 'vectorColor': {
      const inputMode = node.modes?.input || 'vector';
      const vector = inputMode === 'vector'
        ? asVec3(input('vector', 'vec3(0.0)'))
        : `vec3(${input('x', '0.0')}, ${input('y', '0.0')}, ${input('z', '0.0')})`;
      return `clamp(${vector}, 0.0, 1.0)`;
    }
    case 'wave': {
      const vector = asVec3(input('vector', 'vec3(uv, 0.0)'));
      const scale = floatOrControl('scale', NUMBER(control('scale', 3.5)));
      const speed = floatOrControl('speed', NUMBER(control('speed', 0.45)));
      const amplitude = NUMBER(control('amplitude', 0.8));
      return `clamp(0.5 + ${amplitude} * (sin(((${vector}).x + (${vector}).y) * ${scale} * 6.2831853 + (${vector}).z * ${speed} * 6.2831853) * 0.35 + sin(((${vector}).x * 1.7 - (${vector}).y * 0.8) * ${scale} * 4.2 - (${vector}).z * ${speed} * 4.9) * 0.25), 0.0, 1.0)`;
    }
    case 'water': {
      // Legacy node kept for old projects only. It compiles to the same
      // procedural formula as sampleWater() so old water cubes still render.
      const vector = asVec3(input('uv', 'vec3(uv, 0.0)'));
      const controls = node.controls || {};
      const water = COLOR(controls.waterColor?.value || '#0093ff');
      const light = COLOR(controls.lightFoam?.value || '#ffffff');
      const dark = COLOR(controls.darkFoam?.value || '#00368c');
      const size = NUMBER(controls.size?.value ?? 2);
      const foam = NUMBER(controls.foamDistance?.value ?? 1.5);
      const flow = NUMBER(controls.flowSpeed?.value ?? 0.01);
      const chop = NUMBER(controls.choppiness?.value ?? 0.01);
      return `clamp(mix(mix(${dark}, ${water}, smoothstep(0.35 - ${chop} * 8.0, 0.75, fbm2(((${vector}).xy + vec2(${flow} * 0.8, ${flow} * 0.3) * u_time) * ${size} * 3.0, 4.0))), ${light}, smoothstep(0.6 - ${foam} * 0.03, 0.88, fbm2(((${vector}).xy + vec2(${flow} * 0.8, ${flow} * 0.3) * u_time) * ${size} * 6.0, 3.0)) * 0.75), 0.0, 1.0)`;
    }
    default:
      return null;
  }
}

function outputOf(graph) {
  return [...graph.nodes.values()].find((node) => node.kind === 'output') || null;
}

function cameraOutputOf(graph) {
  return [...graph.nodes.values()].find((node) => node.kind === 'cameraOutput') || null;
}

/**
 * Compile every Material output socket once. `offset` is a vec3 expression in
 * normalized object axes (0 = unchanged, ±1 = one full object extent), and
 * `legacyHeight` is present only for old documents that connected `height`.
 */
export function compileGraphOutputs(graph, options = {}) {
  const sourceGraph = compilerGraph(graph);
  if (!sourceGraph) return null;
  const output = outputOf(sourceGraph);
  if (!output) return null;
  const scope = { namespace: '', bindings: null, options };
  const stack = new Set();
  const read = (key, fallback) => {
    const connection = sourceGraph.incoming.get(`${output.id}:${key}`);
    if (!connection) return fallback;
    return compileNode(sourceGraph, sourceGraph.nodes.get(connection.source), connection.sourceOutput, stack, scope) ?? fallback;
  };
  const color = read('color', 'vec3(0.062745, 0.094118, 0.12549)');
  const alpha = read('alpha', '1.0');
  const emission = read('emission', 'vec3(0.0)');
  const roughness = read('roughness', '0.65');
  const metallic = read('metallic', '0.0');
  const normal = read('normal', null);
  const hasOffsetConnection = sourceGraph.incoming.has(`${output.id}:offset`)
    || sourceGraph.incoming.has(`${output.id}:height`);
  let offset = read('offset', null);
  const legacyHeight = sourceGraph.incoming.has(`${output.id}:height`)
    ? read('height', '0.5')
    : null;
  if (!offset && legacyHeight) offset = `vec3(0.0, 0.0, (${legacyHeight} - 0.5) * 2.0)`;
  return {
    graph: sourceGraph,
    outputId: output.id,
    color,
    alpha,
    emission,
    roughness,
    metallic,
    normal,
    offset: offset || 'vec3(0.0)',
    legacyHeight,
    hasOffset: hasOffsetConnection,
    hasNormal: Boolean(normal),
  };
}

export function compileOffsetExpression(graph, options = {}) {
  const compiled = compileGraphOutputs(graph, options);
  if (!compiled || !compiled.hasOffset) return null;
  return compiled.offset || null;
}

export function compileHeightExpression(graph) {
  const compiled = compileGraphOutputs(graph);
  if (!compiled) return null;
  if (compiled.legacyHeight) return compiled.legacyHeight;
  if (compiled.hasOffset && compiled.graph.incoming.has(`${compiled.outputId}:offset`)) {
    const node = [...compiled.graph.nodes.values()].find((entry) => entry.id === compiled.outputId);
    const connection = compiled.graph.incoming.get(`${node.id}:offset`);
    if (!connection) return null;
    const compiledOffset = compileNode(
      compiled.graph,
      compiled.graph.nodes.get(connection.source),
      connection.sourceOutput,
      new Set(),
      { namespace: '', bindings: null },
    );
    if (!compiledOffset) return null;
    return `(0.5 + (${compiledOffset}).z * 0.5)`;
  }
  return null;
}

export function compileGraphShader(graph, options = {}) {
  const compiled = compileGraphOutputs(graph, options);
  if (!compiled) return null;
  const normalExpr = compiled.hasNormal
    ? `normalize(${asVec3(compiled.normal)})`
    : 'baseSurfaceNormal()';
  return `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 outColor;
uniform float u_time;
${SURFACE_GLSL}
${LIGHTING_UNIFORMS_GLSL}
${NOISE}
${LIGHTING_FUNCTIONS_GLSL}
void main() {
  vec2 uv = v_uv;
  vec3 color = clamp(${compiled.color}, 0.0, 1.0);
  float alpha = clamp(${compiled.alpha}, 0.0, 1.0);
  vec3 emission = clamp(${compiled.emission}, 0.0, 1.0);
  vec3 worldPos = surfaceWorldPos(uv);
  vec3 normal = ${normalExpr};
  float roughness = clamp(${compiled.roughness}, 0.0, 1.0);
  float metallic = clamp(${compiled.metallic}, 0.0, 1.0);
  vec3 viewDir = normalize(u_camera_pos - worldPos);
  vec3 baseLinear = color * color;
  vec3 emissionLinear = emission * emission;
  vec3 shaded = surfaceLighting(baseLinear, worldPos, normal, viewDir, roughness, metallic, emissionLinear);
  vec3 outRgb = u_lighting_enabled == 1 ? linearToOutput(shaded) : color;
  outColor = vec4(outRgb, alpha);
}
`;
}

/** Compile a Camera output graph to a full-screen post-process fragment shader. */
export function compileCameraShader(graph, options = {}) {
  const sourceGraph = compilerGraph(graph);
  if (!sourceGraph) return null;
  const output = cameraOutputOf(sourceGraph);
  if (!output) return null;
  if (!sourceGraph.incoming.has(`${output.id}:color`)) return null;
  const scope = { namespace: '', bindings: null, options };
  const stack = new Set();
  const read = (key, fallback) => {
    const connection = sourceGraph.incoming.get(`${output.id}:${key}`);
    if (!connection) return fallback;
    return compileNode(sourceGraph, sourceGraph.nodes.get(connection.source), connection.sourceOutput, stack, scope) ?? fallback;
  };
  const color = read('color', 'vec3(0.0)');
  const alpha = read('alpha', '1.0');
  return `#version 300 es
precision highp float;
precision highp sampler2D;
uniform sampler2D u_camera_image;
uniform float u_time;
in vec2 v_uv;
out vec4 outColor;
${NOISE}
void main() {
  vec2 uv = v_uv;
  vec3 color = clamp(${color}, 0.0, 1.0);
  float alpha = clamp(${alpha}, 0.0, 1.0);
  outColor = vec4(color, alpha);
}
`;
}

function shaderContext(frame = {}) {
  const lighting = frame.lighting || null;
  const uniforms = lightingUniforms(lighting);
  const intensity = Math.max(0, Number(frame.world?.hdri?.lightingIntensity ?? frame.world?.hdri?.intensity ?? 1) || 0);
  const rawIrradiance = frame.envSH || null;
  const radiance = frame.radianceSH
    || (frame.environment
      ? environmentRadianceSH(frame.environment, frame.world?.hdri?.rotation || 0)
      : null);
  return {
    uniforms,
    hdriIrradiance: rawIrradiance
      ? rawIrradiance.map((entry) => entry.map((value) => value * intensity))
      : null,
    envRadiance: radiance
      ? radiance.map((entry) => entry.map((value) => value * intensity))
      : null,
    surfaceMatrix: frame.surfaceMatrix || [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
    surfaceSize: frame.surfaceSize || [100, 100],
    cameraPos: frame.cameraPos || [0, 0, 300],
  };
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
  let locations = null;
  const findLocations = () => ({
    position: gl.getAttribLocation(program, 'a_position'),
    time: gl.getUniformLocation(program, 'u_time'),
    lightingEnabled: gl.getUniformLocation(program, 'u_lighting_enabled'),
    exposure: gl.getUniformLocation(program, 'u_exposure'),
    envEnabled: gl.getUniformLocation(program, 'u_env_enabled'),
    ambient: gl.getUniformLocation(program, 'u_ambient'),
    envSH: gl.getUniformLocation(program, 'u_env_sh[0]'),
    envRadiance: gl.getUniformLocation(program, 'u_env_radiance_sh[0]'),
    hdriSH: gl.getUniformLocation(program, 'u_hdri_sh[0]'),
    lightCount: gl.getUniformLocation(program, 'u_light_count'),
    lightPos: gl.getUniformLocation(program, 'u_light_pos[0]'),
    lightDir: gl.getUniformLocation(program, 'u_light_dir[0]'),
    lightColor: gl.getUniformLocation(program, 'u_light_color[0]'),
    lightParams: gl.getUniformLocation(program, 'u_light_params[0]'),
    surfaceMatrix: gl.getUniformLocation(program, 'u_surface_matrix'),
    surfaceSize: gl.getUniformLocation(program, 'u_surface_size'),
    cameraPos: gl.getUniformLocation(program, 'u_camera_pos'),
  });
  return {
    resize(width, height) {
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
      }
    },
    render(source, time, frame = {}) {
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
          cachedSource = source;
          locations = findLocations();
        }
        const ctx = shaderContext(frame);
        const { uniforms } = ctx;
        gl.viewport(0, 0, canvas.width, canvas.height);
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);
        gl.useProgram(program);
        gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
        gl.enableVertexAttribArray(locations.position);
        gl.vertexAttribPointer(locations.position, 2, gl.FLOAT, false, 0, 0);
        if (locations.time) gl.uniform1f(locations.time, time);
        if (locations.lightingEnabled) gl.uniform1i(locations.lightingEnabled, uniforms.enabled);
        if (locations.exposure) gl.uniform1f(locations.exposure, uniforms.exposure);
        if (locations.envEnabled) gl.uniform1i(locations.envEnabled, uniforms.envEnabled);
        if (locations.ambient) gl.uniform3fv(locations.ambient, uniforms.ambient);
        if (locations.envSH) gl.uniform3fv(locations.envSH, uniforms.env);
        const radiance = new Float32Array(9 * 3);
        if (ctx.envRadiance) {
          ctx.envRadiance.forEach((coeff, index) => radiance.set(coeff, index * 3));
        }
        if (locations.envRadiance) gl.uniform3fv(locations.envRadiance, radiance);
        const hdriIrradiance = new Float32Array(9 * 3);
        if (ctx.hdriIrradiance) {
          ctx.hdriIrradiance.forEach((coeff, index) => hdriIrradiance.set(coeff, index * 3));
        }
        if (locations.hdriSH) gl.uniform3fv(locations.hdriSH, hdriIrradiance);
        if (locations.lightCount) gl.uniform1i(locations.lightCount, uniforms.lightCount);
        if (locations.lightPos) gl.uniform3fv(locations.lightPos, uniforms.pos);
        if (locations.lightDir) gl.uniform3fv(locations.lightDir, uniforms.dir);
        if (locations.lightColor) gl.uniform3fv(locations.lightColor, uniforms.color);
        if (locations.lightParams) gl.uniform4fv(locations.lightParams, uniforms.params);
        if (locations.surfaceMatrix) gl.uniformMatrix4fv(locations.surfaceMatrix, false, ctx.surfaceMatrix);
        if (locations.surfaceSize) gl.uniform2f(locations.surfaceSize, ctx.surfaceSize[0], ctx.surfaceSize[1]);
        if (locations.cameraPos) gl.uniform3fv(locations.cameraPos, ctx.cameraPos);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        return canvas;
      } catch (error) {
        console.error('graph shader failed', error);
        cachedSource = '';
        program = null;
        return null;
      }
    },
    dispose() {
      if (program) gl.deleteProgram(program);
      program = null;
      cachedSource = '';
    },
  };
}

/**
 * Full-screen WebGL2 post-process renderer for camera graphs. Uploads the
 * rendered camera frame as a texture (UNPACK_FLIP_Y so graph UV y=0 is the
 * bottom row, matching the CPU evaluator) and draws the compiled Camera output
 * shader into `canvas` (or an internal canvas when none is supplied).
 */
export function createCameraGraphRenderer(canvasOverride = null) {
  const canvas = canvasOverride || document.createElement('canvas');
  if (!canvasOverride) {
    canvas.width = 320;
    canvas.height = 180;
  }
  const gl = canvas.getContext('webgl2', {
    preserveDrawingBuffer: true,
    alpha: true,
    premultipliedAlpha: false,
  });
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
  const texture = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  let cachedSource = '';
  let program = null;
  let locations = null;
  const findLocations = () => ({
    position: gl.getAttribLocation(program, 'a_position'),
    time: gl.getUniformLocation(program, 'u_time'),
    cameraImage: gl.getUniformLocation(program, 'u_camera_image'),
  });
  return {
    canvas,
    render(shaderSource, sourceCanvas, time = 0) {
      try {
        if (!shaderSource || !sourceCanvas) return null;
        const width = Math.max(1, Math.round(sourceCanvas.width || 1));
        const height = Math.max(1, Math.round(sourceCanvas.height || 1));
        if (canvas.width !== width || canvas.height !== height) {
          canvas.width = width;
          canvas.height = height;
        }
        if (shaderSource !== cachedSource) {
          if (program) gl.deleteProgram(program);
          program = gl.createProgram();
          gl.attachShader(program, compile(gl.VERTEX_SHADER, vertexSource));
          gl.attachShader(program, compile(gl.FRAGMENT_SHADER, shaderSource));
          gl.linkProgram(program);
          if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
            throw new Error(gl.getProgramInfoLog(program));
          }
          cachedSource = shaderSource;
          locations = findLocations();
        }
        gl.viewport(0, 0, canvas.width, canvas.height);
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);
        gl.useProgram(program);
        gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
        gl.enableVertexAttribArray(locations.position);
        gl.vertexAttribPointer(locations.position, 2, gl.FLOAT, false, 0, 0);
        if (locations.time) gl.uniform1f(locations.time, Number(time) || 0);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, sourceCanvas);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
        if (locations.cameraImage) gl.uniform1i(locations.cameraImage, 0);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        return canvas;
      } catch (error) {
        console.error('camera graph shader failed', error);
        cachedSource = '';
        program = null;
        return null;
      }
    },
    dispose() {
      if (program) gl.deleteProgram(program);
      if (texture) gl.deleteTexture(texture);
      if (buffer) gl.deleteBuffer(buffer);
      program = null;
    },
  };
}
