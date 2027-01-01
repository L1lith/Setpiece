// CPU material-graph evaluator (reference and non-WebGL fallback).
//
// Nodes are interpreted from the shared primitive catalogue; composite nodes
// evaluate their stored subgraph with the wrapper's input connections bound to
// the internal Input nodes. The evaluator returns authored socket values
// (floats, vectors, hex colour strings); renderGraphPreview applies the shared
// lighting model to produce the preview/material raster.

import {
  hexToRgb,
  hsvToRgb,
  mixRgb,
  rgbToHex,
  rgbToHsv,
  samplePerlinN,
  sampleVoronoi,
  sampleVoronoiEdge,
} from './material.js';
import { sampleWater, waterParamsFromControls } from './water.js';
import { BUILTIN_COMPOSITES } from './composites.js';
import {
  NODE_BY_KIND,
  graphOutputKind,
  graphOutputNode,
  normalizeCompositeDefinition,
  normalizeGraphDoc,
  withBuiltinComposites,
} from './nodes.js';
import {
  evaluateEnvironmentIrradiance,
  linearChannelToSrgb,
  linearRgbToHex,
  prepareLighting,
  shadeSurface,
  srgbChannelToLinear,
} from '../../engine/src/lighting.js';
import {
  environmentIrradianceSH,
  evaluateIrradianceSH,
  sampleEnvironment,
} from '../../engine/src/hdr.js';

let graphTime = 0;

const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const finite = (value, fallback = 0) => {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : fallback;
};
const toFloat = (value, fallback = 0) => {
  if (typeof value === 'number') return Number.isFinite(value) ? value : fallback;
  if (typeof value === 'string' && /^#/.test(value)) {
    const [r, g, b] = hexToRgb(value);
    return (r + g + b) / (3 * 255);
  }
  if (Array.isArray(value)) return finite(value[0], fallback);
  return finite(value, fallback);
};
const toVector = (value, fallback = [0, 0, 0, 0]) => {
  if (Array.isArray(value)) {
    const out = [0, 0, 0, 0];
    for (let i = 0; i < 4; i++) out[i] = finite(value[i], 0);
    return out;
  }
  if (typeof value === 'string' && /^#/.test(value)) {
    const rgb = hexToRgb(value).map((channel) => channel / 255);
    return [rgb[0], rgb[1], rgb[2], 1];
  }
  if (typeof value === 'number') return [value, 0, 0, 0];
  return fallback.slice();
};
const toColor = (value, fallback = '#000000') => {
  if (typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value)) return value;
  if (Array.isArray(value)) {
    return rgbToHex(value.slice(0, 3).map((channel) => clamp(finite(channel), 0, 1) * 255));
  }
  if (typeof value === 'number') {
    const c = clamp(value, 0, 1) * 255;
    return rgbToHex([c, c, c]);
  }
  return fallback;
};

function normalizeValue(value) {
  if (Array.isArray(value)) return value.map((entry) => finite(entry, 0));
  return value;
}

function cameraImagePixels(image) {
  if (!image) return null;
  if (image.data && Number(image.width) > 0 && Number(image.height) > 0) {
    return { width: Math.round(image.width), height: Math.round(image.height), data: image.data };
  }
  if (typeof image.getContext === 'function') {
    const width = Math.round(image.width || 0);
    const height = Math.round(image.height || 0);
    if (!(width > 0) || !(height > 0)) return null;
    const context = image.getContext('2d', { willReadFrequently: true });
    if (!context) return null;
    const data = context.getImageData(0, 0, width, height).data;
    return { width, height, data };
  }
  return null;
}

/**
 * Bilinear sample of the rendered camera image in graph UV space (x right,
 * y up; the image's top row is graph y = 1). Pixel-centre graph samples map
 * back to the exact source pixel without blur.
 */
export function sampleCameraImage(image, u, v) {
  const source = cameraImagePixels(image);
  if (!source) return [0, 0, 0, 0];
  const { width, height, data } = source;
  const px = clamp(finite(u, 0), 0, 1) * width - 0.5;
  const py = clamp(1 - finite(v, 1), 0, 1) * height - 0.5;
  const x0 = Math.floor(px);
  const y0 = Math.floor(py);
  const tx = px - x0;
  const ty = py - y0;
  const clampX = (x) => Math.max(0, Math.min(width - 1, x));
  const clampY = (y) => Math.max(0, Math.min(height - 1, y));
  const sample = (x, y) => {
    const index = (clampY(y) * width + clampX(x)) * 4;
    return [data[index], data[index + 1], data[index + 2], data[index + 3]];
  };
  const c00 = sample(x0, y0);
  const c10 = sample(x0 + 1, y0);
  const c01 = sample(x0, y0 + 1);
  const c11 = sample(x0 + 1, y0 + 1);
  return [0, 1, 2, 3].map((channel) => (
    (c00[channel] * (1 - tx) + c10[channel] * tx) * (1 - ty)
    + (c01[channel] * (1 - tx) + c11[channel] * tx) * ty
  ));
}

const innerGraphCache = new WeakMap();
const normalizedDefinitionCache = new WeakMap();

function normalizeDefinitionCached(definition) {
  if (!definition) return null;
  let normalized = normalizedDefinitionCache.get(definition);
  if (!normalized) {
    normalized = normalizeCompositeDefinition(definition);
    normalizedDefinitionCache.set(definition, normalized);
  }
  return normalized;
}

function innerGraphFor(definition) {
  let cached = innerGraphCache.get(definition);
  if (!cached) {
    const builtins = {};
    const keys = ['surface-wave', 'water-surface'];
    for (const key of keys) {
      if (definition.id === key) builtins[key] = definition;
    }
    cached = graphFromDocument({
      version: 2,
      nodes: definition.nodes || [],
      connections: definition.connections || [],
      composites: {},
    }, { builtins });
    innerGraphCache.set(definition, cached);
  }
  return cached;
}

function resolveCompositeDefinition(graph, compositeId) {
  const docDef = graph?.composites?.[compositeId];
  if (docDef) return normalizeDefinitionCached(docDef);
  const builtin = graph?.builtinComposites?.[compositeId] || BUILTIN_COMPOSITES[compositeId];
  return builtin ? normalizeDefinitionCached(builtin) : null;
}

function evaluateConnection(graph, connection, x, y, ctx, cache, stack, bindings, namespace, time) {
  if (!connection) return undefined;
  const source = graph.nodes.get(connection.source);
  return evaluateNode(
    graph, source, x, y, ctx, cache, stack, bindings, namespace, time, connection.sourceOutput,
  );
}

function inputValue(graph, node, key, x, y, ctx, cache, stack, bindings, namespace, time) {
  const connection = graph.incoming.get(`${node.id}:${key}`);
  if (!connection) return undefined;
  return evaluateConnection(graph, connection, x, y, ctx, cache, stack, bindings, namespace, time);
}

function control(node, key, fallback) {
  const value = node.controls?.[key]?.value;
  return value == null ? fallback : value;
}

function evaluateComposite(graph, node, x, y, ctx, cache, stack, bindings, namespace, time, outputKey) {
  const definition = resolveCompositeDefinition(graph, node.compositeId);
  if (!definition) return undefined;
  const inner = innerGraphFor(definition);
  const nextBindings = {};
  for (const port of definition.inputs) {
    const connection = graph.incoming.get(`${node.id}:${port.key}`);
    nextBindings[port.key] = connection
      ? evaluateConnection(graph, connection, x, y, ctx, cache, stack, bindings, namespace, time)
      : undefined;
  }
  const outputNode = (definition.nodes || []).find((entry) => (
    (entry.kind === 'outputFloat' || entry.kind === 'outputVector' || entry.kind === 'outputColor')
    && String(entry.controls?.key?.value ?? '') === outputKey
  ));
  if (!outputNode) return undefined;
  const innerNamespace = `${namespace || ''}${node.id}/`;
  const innerContext = { ...ctx, time };
  return evaluateNode(
    inner, outputNode, x, y, innerContext, cache, stack, nextBindings, innerNamespace, time, 'value',
  );
}

function evaluateNode(graph, node, x, y, ctx, cache, stack, bindings, namespace, time, outputKey) {
  if (!node) return undefined;
  const ns = namespace || '';
  const stackKey = `${ns}${node.id}`;
  if (stack.has(stackKey)) return undefined;
  const cacheKey = `${ns}${node.id}:${outputKey || ''}`;
  if (cache.has(cacheKey)) return cache.get(cacheKey);
  const nextStack = new Set(stack).add(stackKey);
  const get = (key) => inputValue(graph, node, key, x, y, ctx, cache, nextStack, bindings, ns, time);
  const hasInput = (key) => graph.incoming.has(`${node.id}:${key}`);
  let result;

  if (node.kind === 'composite') {
    result = evaluateComposite(graph, node, x, y, ctx, cache, nextStack, bindings, ns, time, outputKey);
    cache.set(cacheKey, result);
    return result;
  }
  if (node.kind === 'inputFloat' || node.kind === 'inputVector' || node.kind === 'inputColor') {
    const key = String(control(node, 'key', 'value'));
    result = bindings?.[key];
    if (result === undefined) {
      if (node.kind === 'inputVector') result = [0, 0, 0, 0];
      else if (node.kind === 'inputColor') result = '#000000';
      else result = 0;
    }
    cache.set(cacheKey, result);
    return result;
  }
  if (node.kind === 'outputFloat' || node.kind === 'outputVector' || node.kind === 'outputColor') {
    result = get('value');
    cache.set(cacheKey, result);
    return result;
  }

  switch (node.kind) {
    case 'uv':
      if (outputKey === 'x') result = x;
      else if (outputKey === 'y') result = y;
      else result = [x, y, 0, 0];
      break;
    case 'cameraImage': {
      const sample = sampleCameraImage(ctx.cameraImage, x, y);
      if (outputKey === 'alpha') result = sample[3] / 255;
      else result = rgbToHex(sample.slice(0, 3));
      break;
    }
    case 'position': {
      const position = ctx.surface?.worldPos || [x, y, 0];
      result = [position[0], position[1], position[2], 1];
      break;
    }
    case 'normal': {
      const normal = ctx.surface?.normal || [0, 0, 1];
      result = [normal[0], normal[1], normal[2], 0];
      break;
    }
    case 'environment': {
      const direction = toVector(get('direction') ?? ctx.surface?.normal ?? [0, 0, 1]);
      const env = ctx.environment || null;
      if (!env) {
        result = '#000000';
        break;
      }
      const rotation = finite(ctx.world?.hdri?.rotation, 0);
      if (outputKey === 'irradiance') {
        const strength = Math.max(0, finite(ctx.world?.hdri?.lightingIntensity ?? ctx.world?.hdri?.intensity, 1));
        const sh = ctx.envSH || environmentIrradianceSH(env, rotation);
        const irradiance = evaluateIrradianceSH(sh, direction).map((channel) => channel * strength);
        result = linearRgbToHex(irradiance);
      } else {
        const radiance = sampleEnvironment(env, direction, rotation);
        const intensity = Math.max(0, finite(ctx.world?.hdri?.lightingIntensity ?? ctx.world?.hdri?.intensity, 1));
        result = linearRgbToHex(radiance.map((channel) => channel * intensity));
      }
      break;
    }
    case 'time':
      result = time;
      break;
    case 'value':
      result = finite(control(node, 'value', 0));
      break;
    case 'property':
      result = finite(control(node, 'value', 0));
      break;
    case 'color':
      result = toColor(control(node, 'color', '#ffffff'), '#ffffff');
      break;
    case 'vector':
      result = [finite(control(node, 'x', 0)), finite(control(node, 'y', 0)), finite(control(node, 'z', 0)), 0];
      break;
    case 'noise': {
      const axes = ['x', 'y', 'z', 'w'];
      const dimensions = Math.max(1, Math.min(4, Math.round(finite(control(node, 'dimensions', 2), 2))));
      const vectorInput = node.modes?.input === 'vector' ? get('vector') : null;
      const base = vectorInput && Array.isArray(vectorInput)
        ? vectorInput.slice(0, dimensions)
        : axes.slice(0, dimensions).map((axis) => toFloat(get(axis), 0));
      while (base.length < dimensions) base.push(0);
      const scale = hasInput('scale') ? toFloat(get('scale'), 6) : finite(control(node, 'scale', 6), 6);
      const detail = hasInput('detail') ? toFloat(get('detail'), 4) : finite(control(node, 'detail', 4), 4);
      const sample = (channel) => {
        const coords = base.map((value, index) => (
          finite(value, 0) + channel * 17.13 + index * 3.7
        ));
        return samplePerlinN(coords, scale, detail, channel * 131 + 17);
      };
      if (outputKey === 'vector') {
        result = Array.from({ length: dimensions }, (_, index) => sample(index));
        break;
      }
      const channel = axes.indexOf(outputKey);
      if (channel < 0 || channel >= dimensions) {
        result = undefined;
        break;
      }
      result = sample(channel);
      break;
    }
    case 'voronoi': {
      const [u, v] = toVector(get('uv') ?? [x, y]);
      result = sampleVoronoi(u, v, finite(control(node, 'scale', 6), 6));
      break;
    }
    case 'voronoiEdges': {
      const input = get('uv') ?? [x, y];
      const [u, v] = toVector(input);
      const t = Array.isArray(input) ? finite(input[2], 0) : 0;
      const scale = hasInput('scale') ? toFloat(get('scale'), 8) : finite(control(node, 'scale', 8), 8);
      const speed = hasInput('speed') ? toFloat(get('speed'), 1) : finite(control(node, 'speed', 1), 1);
      result = sampleVoronoiEdge(
        u, v, scale, t,
        finite(control(node, 'phase', 0), 0),
        finite(control(node, 'warp', 0.28), 0.28),
        speed,
        finite(control(node, 'driftX', 0), 0),
        finite(control(node, 'driftY', 0), 0),
      );
      break;
    }
    case 'checker': {
      const [u, v] = toVector(get('uv') ?? [x, y]);
      const scale = Math.max(1, finite(control(node, 'scale', 8), 8));
      const cell = Math.floor(u * scale) + Math.floor(v * scale);
      result = ((cell % 2) + 2) % 2;
      break;
    }
    case 'gradient': {
      const [u, v] = toVector(get('uv') ?? [x, y]);
      const angle = finite(control(node, 'angle', 0)) * Math.PI / 180;
      const t = 0.5 + ((u - 0.5) * Math.cos(angle) + (v - 0.5) * Math.sin(angle));
      result = clamp(t, 0, 1);
      break;
    }
    case 'math': {
      const a = hasInput('a') ? toFloat(get('a'), 0) : finite(control(node, 'a', 0));
      const b = hasInput('b') ? toFloat(get('b'), 0) : finite(control(node, 'b', 0));
      const op = control(node, 'op', 'add');
      switch (op) {
        case 'subtract': result = a - b; break;
        case 'multiply': result = a * b; break;
        case 'divide': result = Math.abs(b) < 1e-9 ? 0 : a / b; break;
        case 'min': result = Math.min(a, b); break;
        case 'max': result = Math.max(a, b); break;
        case 'pow': result = Math.pow(Math.max(0, a), b); break;
        case 'mod': result = b === 0 ? 0 : ((a % b) + b) % b; break;
        case 'sin': result = Math.sin(a); break;
        case 'cos': result = Math.cos(a); break;
        case 'abs': result = Math.abs(a); break;
        case 'sqrt': result = Math.sqrt(Math.max(0, a)); break;
        case 'floor': result = Math.floor(a); break;
        case 'fract': result = a - Math.floor(a); break;
        case 'clamp': result = clamp(a, 0, Math.max(0, b || 1)); break;
        default: result = a + b;
      }
      break;
    }
    case 'maprange': {
      const value = hasInput('value') ? toFloat(get('value'), 0) : 0;
      const inMin = hasInput('inMin') ? toFloat(get('inMin'), 0) : finite(control(node, 'inMin', 0));
      const inMax = hasInput('inMax') ? toFloat(get('inMax'), 1) : finite(control(node, 'inMax', 1));
      const outMin = hasInput('outMin') ? toFloat(get('outMin'), 0) : finite(control(node, 'outMin', 0));
      const outMax = hasInput('outMax') ? toFloat(get('outMax'), 1) : finite(control(node, 'outMax', 1));
      const t = Math.abs(inMax - inMin) < 1e-6 ? 0 : (value - inMin) / (inMax - inMin);
      result = outMin + (outMax - outMin) * clamp(t, 0, 1);
      break;
    }
    case 'mixFloat': {
      const a = hasInput('a') ? toFloat(get('a'), 0) : 0;
      const b = hasInput('b') ? toFloat(get('b'), 0) : 0;
      const t = clamp(hasInput('factor') ? toFloat(get('factor'), 0.5) : finite(control(node, 'factor', 0.5)), 0, 1);
      result = a + (b - a) * t;
      break;
    }
    case 'vectorMath': {
      const a = toVector(get('a'));
      const b = toVector(get('b'));
      const op = control(node, 'op', 'add');
      const scale = hasInput('scale') ? toFloat(get('scale'), 1) : finite(control(node, 'scale', 1), 1);
      let vector = [0, 0, 0, 0];
      let value = 0;
      if (op === 'subtract') vector = a.map((entry, index) => entry - b[index]);
      else if (op === 'multiply') vector = a.map((entry, index) => entry * b[index]);
      else if (op === 'divide') vector = a.map((entry, index) => (Math.abs(b[index]) < 1e-9 ? 0 : entry / b[index]));
      else if (op === 'cross') {
        vector = [
          a[1] * b[2] - a[2] * b[1],
          a[2] * b[0] - a[0] * b[2],
          a[0] * b[1] - a[1] * b[0],
          0,
        ];
      } else if (op === 'dot') {
        value = a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
        vector = [value, 0, 0, 0];
      } else if (op === 'normalize') {
        const length = Math.hypot(a[0], a[1], a[2]) || 1;
        vector = [a[0] / length, a[1] / length, a[2] / length, 0];
      } else if (op === 'scale') {
        vector = [a[0] * scale, a[1] * scale, a[2] * scale, 0];
      } else {
        vector = a.map((entry, index) => entry + b[index]);
      }
      result = outputKey === 'value' ? value : vector;
      break;
    }
    case 'ramp': {
      const value = clamp(toFloat(get('value'), 0), 0, 1);
      result = rgbToHex(mixRgb(
        hexToRgb(control(node, 'dark', '#12233f')),
        hexToRgb(control(node, 'light', '#9fc7ff')),
        value,
      ));
      break;
    }
    case 'mixColor': {
      const a = toColor(get('a'), '#000000');
      const b = toColor(get('b'), '#ffffff');
      const t = clamp(hasInput('factor') ? toFloat(get('factor'), 0.5) : finite(control(node, 'factor', 0.5)), 0, 1);
      result = rgbToHex(mixRgb(hexToRgb(a), hexToRgb(b), t));
      break;
    }
    case 'brightness': {
      const rgb = hexToRgb(toColor(get('color'), '#808080'));
      const amount = finite(control(node, 'amount', 1), 1);
      const contrast = finite(control(node, 'contrast', 1), 1);
      result = rgbToHex(rgb.map((channel) => clamp((channel - 128) * contrast + 128, 0, 255) * amount));
      break;
    }
    case 'hueSat': {
      const current = rgbToHsv(hexToRgb(toColor(get('color'), '#808080')));
      result = rgbToHex(hsvToRgb(
        current.h + finite(control(node, 'hue', 0)),
        current.s * finite(control(node, 'saturation', 1), 1),
        current.v * finite(control(node, 'value', 1), 1),
      ));
      break;
    }
    case 'invert': {
      result = rgbToHex(hexToRgb(toColor(get('color'), '#808080')).map((channel) => 255 - channel));
      break;
    }
    case 'combine': {
      const inputMode = node.modes?.input || 'components';
      const outputMode = node.modes?.output || 'vector';
      const vectorInput = get('vector');
      const vector = inputMode === 'vector' && Array.isArray(vectorInput)
        ? vectorInput.slice(0, 4)
        : ['x', 'y', 'z', 'w'].map((axis) => toFloat(get(axis), 0));
      while (vector.length < 4) vector.push(0);
      if (outputMode === 'vector') result = vector;
      else {
        const index = ['x', 'y', 'z', 'w'].indexOf(outputKey);
        result = index >= 0 ? vector[index] : undefined;
      }
      break;
    }
    case 'split': {
      const inputMode = node.modes?.input || 'vector';
      const outputMode = node.modes?.output || 'components';
      const vectorInput = get('vector');
      const vector = inputMode === 'vector' && Array.isArray(vectorInput)
        ? vectorInput.slice(0, 4)
        : ['x', 'y', 'z', 'w'].map((axis) => toFloat(get(axis), 0));
      while (vector.length < 4) vector.push(0);
      if (outputMode === 'vector') result = vector;
      else {
        const index = ['x', 'y', 'z', 'w'].indexOf(outputKey);
        result = index >= 0 ? finite(vector[index], 0) : undefined;
      }
      break;
    }
    case 'vectorColor': {
      const inputMode = node.modes?.input || 'vector';
      const vectorInput = get('vector');
      const vector = inputMode === 'vector' && Array.isArray(vectorInput)
        ? vectorInput.slice(0, 3)
        : ['x', 'y', 'z'].map((axis) => toFloat(get(axis), 0));
      result = rgbToHex([0, 1, 2].map((index) => clamp(finite(vector[index], 0), 0, 1) * 255));
      break;
    }
    case 'wave': {
      // Legacy node kept for old scene documents only.
      const vector = get('vector');
      const uv = toVector(vector ?? [x, y]);
      const t = Array.isArray(vector) ? finite(vector[2], 0) : time;
      const scale = hasInput('scale') ? toFloat(get('scale'), 3.5) : finite(control(node, 'scale', 3.5), 3.5);
      const speed = hasInput('speed') ? toFloat(get('speed'), 0.45) : finite(control(node, 'speed', 0.45), 0.45);
      const amplitude = finite(control(node, 'amplitude', 0.8), 0.8);
      const primary = Math.sin((uv[0] + uv[1]) * scale * Math.PI * 2 + t * speed * Math.PI * 2);
      const cross = Math.sin((uv[0] * 1.7 - uv[1] * 0.8) * scale * 4.2 - t * speed * 4.9);
      result = clamp(0.5 + amplitude * (primary * 0.35 + cross * 0.25), 0, 1);
      break;
    }
    case 'water': {
      const [u, v] = toVector(get('uv') ?? [x, y]);
      const t = hasInput('time') ? toFloat(get('time'), time) : time;
      result = sampleWater(u, v, t, waterParamsFromControls(node.controls));
      break;
    }
    case 'cameraOutput': {
      if (outputKey === 'alpha') {
        result = clamp(hasInput('alpha') ? toFloat(get('alpha'), 1) : 1, 0, 1);
      } else {
        result = hasInput('color') ? toColor(get('color'), '#000000') : '#000000';
      }
      break;
    }
    case 'output': {
      if (outputKey === 'alpha') {
        result = clamp(hasInput('alpha') ? toFloat(get('alpha'), 1) : 1, 0, 1);
      } else if (outputKey === 'emission') {
        result = hasInput('emission') ? toColor(get('emission'), '#000000') : '#000000';
      } else if (outputKey === 'offset') {
        if (hasInput('offset')) {
          const value = get('offset');
          result = Array.isArray(value) ? toVector(value).slice(0, 3) : [0, 0, toFloat(value)];
        } else if (hasInput('height')) {
          // Legacy scalar height: centred so 0.5 means no displacement.
          result = [0, 0, (toFloat(get('height'), 0.5) - 0.5) * 2];
        } else result = [0, 0, 0];
      } else if (outputKey === 'normal') {
        result = hasInput('normal') ? toVector(get('normal')).slice(0, 3) : null;
      } else if (outputKey === 'roughness') {
        result = clamp(hasInput('roughness') ? toFloat(get('roughness'), 0.65) : 0.65, 0, 1);
      } else if (outputKey === 'metallic') {
        result = clamp(hasInput('metallic') ? toFloat(get('metallic'), 0) : 0, 0, 1);
      } else if (outputKey === 'height') {
        result = clamp(hasInput('height') ? toFloat(get('height'), 0.5) : 0.5, 0, 1);
      } else {
        result = hasInput('color') ? toColor(get('color'), '#101820') : '#101820';
      }
      break;
    }
    default:
      result = undefined;
  }

  cache.set(cacheKey, result);
  return result;
}

export function graphFromDocument(doc, { builtins = null } = {}) {
  const normalized = normalizeGraphDoc(doc || {});
  const builtinsMerged = builtins
    ? { ...BUILTIN_COMPOSITES, ...builtins }
    : { ...BUILTIN_COMPOSITES };
  const merged = withBuiltinComposites(normalized, builtinsMerged);
  const nodes = new Map(merged.nodes.map((node) => [node.id, node]));
  const incoming = new Map();
  for (const connection of merged.connections) {
    incoming.set(`${connection.target}:${connection.targetInput}`, connection);
  }
  return { ...merged, nodes, incoming };
}

export function buildGraph(editor, options = {}) {
  const nodes = new Map(editor.getNodes().map((node) => [node.id, node]));
  const incoming = new Map();
  for (const connection of editor.getConnections()) {
    incoming.set(`${connection.target}:${connection.targetInput}`, connection);
  }
  const composites = { ...(options.composites || {}) };
  const builtinComposites = { ...BUILTIN_COMPOSITES, ...(options.builtinComposites || {}) };
  return {
    version: 2,
    nodes,
    incoming,
    composites,
    builtinComposites,
  };
}

export function graphContextDefaults(options = {}) {
  return {
    time: finite(options.time, 0),
    surface: options.surface || {
      worldPos: [0, 0, 0],
      normal: [0, 0, 1],
    },
    environment: options.environment || null,
    world: options.world || null,
    envSH: options.envSH || null,
    lighting: options.lighting || null,
    cameraImage: options.cameraImage || null,
  };
}

function graphOutputs(graph, x, y, cache, stack, context, outputKeys) {
  const output = graphOutputNode(graph);
  if (!output) return null;
  const values = {};
  for (const key of outputKeys) {
    values[key] = evaluateNode(
      graph, output, x, y, context, cache, stack, null, '', context.time, key,
    );
  }
  return values;
}

function shadeGraphColor(values, context) {
  const color = toColor(values.color, '#101820');
  const alpha = clamp(toFloat(values.alpha, 1), 0, 1);
  if (!context.lighting?.enabled) {
    return { color, alpha, emission: null, roughness: 0, metallic: 0 };
  }
  const rgb = hexToRgb(color).map((channel) => srgbChannelToLinear(channel / 255));
  const emissionHex = toColor(values.emission, '#000000');
  const emission = hexToRgb(emissionHex).map((channel) => srgbChannelToLinear(channel / 255));
  const normal = Array.isArray(values.normal) && values.normal
    ? values.normal
    : (context.surface?.normal || [0, 0, 1]);
  const shaded = shadeSurface({
    baseColor: rgb,
    normal,
    worldPos: context.surface?.worldPos || [0, 0, 0],
    viewDir: context.surface?.viewDir || [0, 0, 1],
    roughness: values.roughness,
    metallic: values.metallic,
    emission,
    lighting: context.lighting,
  });
  const outRgb = shaded.map((channel) => linearChannelToSrgb(channel) * 255);
  return {
    color: rgbToHex(outRgb),
    alpha,
    emission,
    roughness: values.roughness,
    metallic: values.metallic,
  };
}

function renderGraphOutputData(graph, width, height, options = {}, collectOffset = false) {
  graphTime = finite(options.time, 0);
  const context = graphContextDefaults(options);
  if (!context.lighting && options.world) {
    context.lighting = prepareLighting(options.world, options.environment, { envSH: options.envSH });
  }
  const ctx = { ...context, time: graphTime };
  const data = new Uint8ClampedArray(width * height * 4);
  const emission = new Uint8ClampedArray(width * height * 4);
  const offset = collectOffset ? new Float32Array(width * height * 3) : null;
  const fallback = '#101820';
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const cache = new Map();
      const u = (x + 0.5) / width;
      const v = (y + 0.5) / height;
      const values = graphOutputs(
        graph, u, 1 - v, cache, new Set(), ctx,
        collectOffset
          ? ['color', 'alpha', 'emission', 'roughness', 'metallic', 'normal', 'offset']
          : ['color', 'alpha', 'emission', 'roughness', 'metallic', 'normal'],
      );
      if (!values) {
        const index = (y * width + x) * 4;
        const rgb = hexToRgb(fallback);
        data[index] = rgb[0]; data[index + 1] = rgb[1]; data[index + 2] = rgb[2]; data[index + 3] = 255;
        continue;
      }
      const shaded = shadeGraphColor(values, ctx);
      const rgb = hexToRgb(shaded.color, fallback);
      const index = (y * width + x) * 4;
      data[index] = rgb[0];
      data[index + 1] = rgb[1];
      data[index + 2] = rgb[2];
      data[index + 3] = Math.round(shaded.alpha * 255);
      if (shaded.emission) {
        const e = hexToRgb(toColor(values.emission, '#000000'));
        emission[index] = e[0]; emission[index + 1] = e[1]; emission[index + 2] = e[2]; emission[index + 3] = 255;
      }
      if (offset) {
        const value = Array.isArray(values.offset) ? values.offset : [0, 0, 0];
        offset[(y * width + x) * 3] = finite(value[0], 0);
        offset[(y * width + x) * 3 + 1] = finite(value[1], 0);
        offset[(y * width + x) * 3 + 2] = finite(value[2], 0);
      }
    }
  }
  return { color: data, emission, offset };
}

export function renderGraphPreview(graph, canvas, options = {}) {
  const context = canvas.getContext('2d');
  if (graphOutputKind(graph) === 'camera') {
    renderCameraGraphPreview(graph, canvas, options.cameraImage, options);
    return;
  }
  const { color } = renderGraphOutputData(graph, canvas.width, canvas.height, options, false);
  context.putImageData(new ImageData(color, canvas.width, canvas.height), 0, 0);
}

function fallbackCameraImage(width, height) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const u = (x + 0.5) / width;
      const v = (y + 0.5) / height;
      const glow = Math.max(0, 1 - Math.hypot(u - 0.5, v - 0.45) * 1.8);
      const index = (y * width + x) * 4;
      data[index] = Math.round(26 + 72 * glow + 28 * (1 - v));
      data[index + 1] = Math.round(34 + 92 * glow + 34 * (1 - v));
      data[index + 2] = Math.round(52 + 126 * glow + 44 * (1 - v));
      data[index + 3] = 255;
    }
  }
  return { width, height, data };
}

/**
 * Evaluate a camera graph over a rendered camera image. The graph reads the
 * frame through Camera image nodes and writes the final image through Camera
 * output; no material lighting is applied.
 */
export function renderCameraGraphData(graph, source, options = {}) {
  const built = graph?.nodes instanceof Map ? graph : graphFromDocument(graph || {});
  const output = graphOutputNode(built, 'cameraOutput');
  if (!output || !built.incoming.has(`${output.id}:color`)) return null;
  const sourceImage = cameraImagePixels(options.cameraImage) || cameraImagePixels(source);
  const width = Math.max(1, Math.round(finite(options.width, sourceImage?.width || 1)));
  const height = Math.max(1, Math.round(finite(options.height, sourceImage?.height || 1)));
  const image = sourceImage || fallbackCameraImage(width, height);
  graphTime = finite(options.time, 0);
  const context = graphContextDefaults({ ...options, cameraImage: image });
  const ctx = { ...context, time: graphTime };
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const cache = new Map();
      const u = (x + 0.5) / width;
      const v = 1 - (y + 0.5) / height;
      const values = graphOutputs(built, u, v, cache, new Set(), ctx, ['color', 'alpha']);
      const rgb = hexToRgb(toColor(values?.color, '#000000'));
      const index = (y * width + x) * 4;
      data[index] = rgb[0];
      data[index + 1] = rgb[1];
      data[index + 2] = rgb[2];
      data[index + 3] = Math.round(clamp(toFloat(values?.alpha, 1), 0, 1) * 255);
    }
  }
  return { width, height, data };
}

export function renderCameraGraphPreview(graph, canvas, source, options = {}) {
  const width = Math.max(1, Math.round(finite(options.width, canvas.width)));
  const height = Math.max(1, Math.round(finite(options.height, canvas.height)));
  const sourceImage = cameraImagePixels(source) || fallbackCameraImage(width, height);
  const rendered = renderCameraGraphData(graph, sourceImage, {
    ...options, cameraImage: sourceImage, width, height,
  });
  const context = canvas.getContext('2d');
  context.clearRect(0, 0, canvas.width, canvas.height);
  const result = rendered || sourceImage;
  if (result.width === canvas.width && result.height === canvas.height) {
    context.putImageData(new ImageData(result.data, result.width, result.height), 0, 0);
    return;
  }
  const scratch = document.createElement('canvas');
  scratch.width = result.width;
  scratch.height = result.height;
  scratch.getContext('2d').putImageData(new ImageData(result.data, result.width, result.height), 0, 0);
  context.drawImage(scratch, 0, 0, canvas.width, canvas.height);
}

export function evaluateGraphEmission(graph, options = {}) {
  const samples = Math.max(2, Math.min(16, Math.round(Number(options.samples) || 8)));
  const context = graphContextDefaults(options);
  if (!context.lighting && options.world) {
    context.lighting = prepareLighting(options.world, options.environment, { envSH: options.envSH });
  }
  const ctx = { ...context, time: graphTime };
  let r = 0;
  let g = 0;
  let b = 0;
  let count = 0;
  for (let y = 0; y < samples; y++) {
    for (let x = 0; x < samples; x++) {
      const cache = new Map();
      const values = graphOutputs(
        graph, (x + 0.5) / samples, 1 - (y + 0.5) / samples, cache, new Set(), ctx,
        ['emission'],
      );
      if (!values) continue;
      const emission = hexToRgb(toColor(values.emission, '#000000'));
      r += emission[0]; g += emission[1]; b += emission[2]; count += 1;
    }
  }
  if (!count) return [0, 0, 0];
  return [r / count / 255, g / count / 255, b / count / 255];
}

export function renderGraphOffset(graph, width, height, options = {}) {
  const { offset } = renderGraphOutputData(graph, width, height, options, true);
  return offset || new Float32Array(width * height * 3);
}

export function renderGraphHeight(graph, width, height, options = {}) {
  const offset = renderGraphOffset(graph, width, height, options);
  const values = new Float32Array(width * height);
  for (let index = 0; index < values.length; index++) {
    values[index] = Math.min(1, Math.max(0, 0.5 + offset[index * 3 + 2] * 0.5));
  }
  return values;
}

export function evaluateGraphSample(graph, u, v, options = {}) {
  graphTime = finite(options.time, 0);
  const context = graphContextDefaults(options);
  const ctx = { ...context, time: graphTime };
  return graphOutputs(
    graph, u, v, new Map(), new Set(), ctx,
    ['color', 'alpha', 'emission', 'offset', 'normal', 'roughness', 'metallic'],
  );
}

export function graphHasOffset(graph) {
  const output = [...graph.nodes.values()].find((node) => node.kind === 'output');
  return Boolean(output && (graph.incoming.has(`${output.id}:offset`) || graph.incoming.has(`${output.id}:height`)));
}
