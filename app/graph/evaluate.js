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

let graphTime = 0;

const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const number = (value, fallback = 0) => {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : fallback;
};
const color = (value, fallback = '#101820') => (
  typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value) ? value : fallback
);
const uv = (value) => (Array.isArray(value) && value.length >= 2 ? [value[0], value[1]] : [0, 0]);

function inputFor(graph, node, key, x, y, cache, stack) {
  const connection = graph.incoming.get(`${node.id}:${key}`);
  if (!connection) return undefined;
  return evaluateNode(
    graph, graph.nodes.get(connection.source), x, y, cache, stack, connection.sourceOutput,
  );
}

function control(node, key, fallback) {
  const value = node.controls?.[key]?.value;
  return value == null ? fallback : value;
}

function evaluateNode(graph, node, x, y, cache, stack, outputKey) {
  if (!node || stack.has(node.id)) return undefined;
  const cacheKey = `${node.id}:${outputKey || ''}`;
  if (cache.has(cacheKey)) return cache.get(cacheKey);
  const nextStack = new Set(stack).add(node.id);
  const get = (key) => inputFor(graph, node, key, x, y, cache, nextStack);
  let result;

  switch (node.kind) {
    case 'uv':
      result = outputKey === 'x' ? x : outputKey === 'y' ? y : [x, y];
      break;
    case 'time':
      result = graphTime;
      break;
    case 'value':
      result = number(control(node, 'value', 0));
      break;
    case 'color':
      result = color(control(node, 'color', '#ffffff'), '#ffffff');
      break;
    case 'noise': {
      const axes = ['x', 'y', 'z', 'w'];
      const dimensions = Math.max(1, Math.min(4, Math.round(number(control(node, 'dimensions', 2), 2))));
      const vectorInput = node.modes?.input === 'vector' ? get('vector') : null;
      const base = vectorInput && Array.isArray(vectorInput)
        ? vectorInput.slice(0, dimensions)
        : axes.slice(0, dimensions).map((axis) => number(get(axis), 0));
      while (base.length < dimensions) base.push(0);
      const sample = (channel) => {
        const coords = base.map((value, index) => (
          number(value, 0) + channel * 17.13 + index * 3.7
        ));
        return samplePerlinN(
          coords,
          number(control(node, 'scale', 6), 6),
          number(control(node, 'detail', 4), 4),
          channel * 131 + 17,
        );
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
      const [u, v] = uv(get('uv') ?? [x, y]);
      result = sampleVoronoi(u, v, number(control(node, 'scale', 6), 6));
      break;
    }
    case 'voronoiEdges': {
      const input = get('uv') ?? [x, y];
      const [u, v] = uv(input);
      const time = Array.isArray(input) ? number(input[2], 0) : 0;
      result = sampleVoronoiEdge(
        u, v,
        number(get('scale'), number(control(node, 'scale', 8), 8)),
        time,
        number(control(node, 'phase', 0), 0),
        number(control(node, 'warp', 0.28), 0.28),
        number(control(node, 'speed', 1), 1) * number(get('speed'), 1),
        number(control(node, 'driftX', 0), 0),
        number(control(node, 'driftY', 0), 0),
      );
      break;
    }
    case 'checker': {
      const [u, v] = uv(get('uv') ?? [x, y]);
      const scale = Math.max(1, number(control(node, 'scale', 8), 8));
      const cell = Math.floor(u * scale) + Math.floor(v * scale);
      result = ((cell % 2) + 2) % 2;
      break;
    }
    case 'gradient': {
      const [u, v] = uv(get('uv') ?? [x, y]);
      const angle = number(control(node, 'angle', 0)) * Math.PI / 180;
      const t = 0.5 + ((u - 0.5) * Math.cos(angle) + (v - 0.5) * Math.sin(angle));
      result = clamp(t, 0, 1);
      break;
    }
    case 'math': {
      const a = number(get('a'), number(control(node, 'a', 0)));
      const b = number(get('b'), number(control(node, 'b', 0)));
      const op = control(node, 'op', 'add');
      if (op === 'multiply') result = a * b;
      else if (op === 'subtract') result = a - b;
      else if (op === 'min') result = Math.min(a, b);
      else if (op === 'max') result = Math.max(a, b);
      else result = a + b;
      break;
    }
    case 'maprange': {
      const value = number(get('value'), 0);
      const inMin = number(control(node, 'inMin', 0));
      const inMax = number(control(node, 'inMax', 1));
      const outMin = number(control(node, 'outMin', 0));
      const outMax = number(control(node, 'outMax', 1));
      const t = Math.abs(inMax - inMin) < 1e-6 ? 0 : (value - inMin) / (inMax - inMin);
      result = outMin + (outMax - outMin) * clamp(t, 0, 1);
      break;
    }
    case 'mixFloat': {
      const a = number(get('a'), 0);
      const b = number(get('b'), 0);
      const t = clamp(number(get('factor'), number(control(node, 'factor', 0.5))), 0, 1);
      result = a + (b - a) * t;
      break;
    }
    case 'ramp': {
      const value = clamp(number(get('value'), 0), 0, 1);
      result = rgbToHex(mixRgb(
        hexToRgb(control(node, 'dark', '#12233f')),
        hexToRgb(control(node, 'light', '#9fc7ff')),
        value,
      ));
      break;
    }
    case 'mixColor': {
      const a = color(get('a'), '#000000');
      const b = color(get('b'), '#ffffff');
      const t = clamp(number(get('factor'), number(control(node, 'factor', 0.5))), 0, 1);
      result = rgbToHex(mixRgb(hexToRgb(a), hexToRgb(b), t));
      break;
    }
    case 'brightness': {
      const rgb = hexToRgb(color(get('color'), '#808080'));
      const amount = number(control(node, 'amount', 1), 1);
      const contrast = number(control(node, 'contrast', 1), 1);
      result = rgbToHex(rgb.map((channel) => clamp((channel - 128) * contrast + 128, 0, 255) * amount));
      break;
    }
    case 'hueSat': {
      const current = rgbToHsv(hexToRgb(color(get('color'), '#808080')));
      result = rgbToHex(hsvToRgb(
        current.h + number(control(node, 'hue', 0)),
        current.s * number(control(node, 'saturation', 1), 1),
        current.v * number(control(node, 'value', 1), 1),
      ));
      break;
    }
    case 'invert': {
      result = rgbToHex(hexToRgb(color(get('color'), '#808080')).map((channel) => 255 - channel));
      break;
    }
    case 'water': {
      const [u, v] = uv(get('uv') ?? [x, y]);
      const time = number(get('time'), graphTime);
      result = sampleWater(u, v, time, waterParamsFromControls(node.controls));
      break;
    }
    case 'combine': {
      const inputMode = node.modes?.input || 'components';
      const outputMode = node.modes?.output || 'vector';
      const vectorInput = get('vector');
      const vector = inputMode === 'vector' && Array.isArray(vectorInput)
        ? vectorInput.slice(0, 4)
        : ['x', 'y', 'z', 'w'].map((axis) => number(get(axis), 0));
      while (vector.length < 4) vector.push(0);
      if (outputMode === 'vector') {
        result = vector;
      } else {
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
        : ['x', 'y', 'z', 'w'].map((axis) => number(get(axis), 0));
      if (outputMode === 'vector') {
        result = vector;
      } else {
        const index = ['x', 'y', 'z', 'w'].indexOf(outputKey);
        result = index >= 0 ? number(vector[index], 0) : undefined;
      }
      break;
    }
    case 'vectorColor': {
      const inputMode = node.modes?.input || 'vector';
      const vectorInput = get('vector');
      const vector = inputMode === 'vector' && Array.isArray(vectorInput)
        ? vectorInput.slice(0, 3)
        : ['x', 'y', 'z'].map((axis) => number(get(axis), 0));
      result = rgbToHex([0, 1, 2].map((index) => clamp(number(vector[index], 0), 0, 1) * 255));
      break;
    }
    case 'output':
      if (outputKey === 'alpha') {
        result = clamp(number(get('alpha'), 1), 0, 1);
      } else if (outputKey === 'height') {
        result = clamp(number(get('height'), 0.5), 0, 1);
      } else {
        result = color(get('color'), '#101820');
      }
      break;
    case 'wave': {
      const vector = get('vector');
      const [u, v] = uv(vector ?? [x, y]);
      const time = Array.isArray(vector) ? number(vector[2], 0) : graphTime;
      const scale = number(get('scale'), number(control(node, 'scale', 3.5), 3.5));
      const speed = number(get('speed'), number(control(node, 'speed', 0.45), 0.45));
      const amplitude = number(control(node, 'amplitude', 0.8), 0.8);
      const primary = Math.sin((u + v) * scale * Math.PI * 2 + time * speed * Math.PI * 2);
      const cross = Math.sin((u * 1.7 - v * 0.8) * scale * 4.2 - time * speed * 4.9);
      result = clamp(0.5 + amplitude * (primary * 0.35 + cross * 0.25), 0, 1);
      break;
    }
    case 'property':
      result = number(control(node, 'value', 0), 0);
      break;
    default:
      result = undefined;
  }

  cache.set(cacheKey, result);
  return result;
}

export function buildGraph(editor) {
  const nodes = new Map(editor.getNodes().map((node) => [node.id, node]));
  const incoming = new Map();
  for (const connection of editor.getConnections()) {
    incoming.set(`${connection.target}:${connection.targetInput}`, connection);
  }
  return { nodes, incoming };
}

export function renderGraphPreview(graph, canvas, { time = 0 } = {}) {
  graphTime = time;
  const ctx = canvas.getContext('2d');
  const width = canvas.width;
  const height = canvas.height;
  const output = [...graph.nodes.values()].find((node) => node.kind === 'output');
  const image = ctx.createImageData(width, height);
  const fallback = hexToRgb('#101820');
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const cache = new Map();
      const value = output
        ? evaluateNode(graph, output, x / width, y / height, cache, new Set())
        : undefined;
      const rgb = hexToRgb(color(value, '#101820'), fallback);
      const alpha = output
        ? evaluateNode(graph, output, x / width, y / height, cache, new Set(), 'alpha')
        : 1;
      const index = (y * width + x) * 4;
      image.data[index] = rgb[0];
      image.data[index + 1] = rgb[1];
      image.data[index + 2] = rgb[2];
      image.data[index + 3] = Math.round(clamp(number(alpha, 1), 0, 1) * 255);
    }
  }
  ctx.putImageData(image, 0, 0);
}

export function renderGraphHeight(graph, width, height, { time = 0 } = {}) {
  graphTime = time;
  const output = [...graph.nodes.values()].find((node) => node.kind === 'output');
  const values = new Float32Array(width * height);
  if (!output) return values;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const cache = new Map();
      values[y * width + x] = evaluateNode(
        graph, output, x / width, y / height, cache, new Set(), 'height',
      );
    }
  }
  return values;
}
