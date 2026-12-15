// Built-in composite node definitions. Every one is a plain subgraph of
// generalized primitives, stored in the same node/connection shape as a
// material graph, so the editor can open and edit it like any user composite.
// No hidden task-specific evaluator exists for these wrappers.

import { normalizeCompositeDefinition } from './nodes.js';

const num = (value) => ({ type: 'number', value });
const color = (value) => ({ type: 'color', value });
const text = (value) => ({ type: 'text', value });
const choice = (value, options) => ({ type: 'choice', value, options });

function node(id, kind, label, x, y, controls = {}, extra = {}) {
  return { id, kind, label, position: { x, y }, controls, ...extra };
}

function connection(source, sourceOutput, target, targetInput) {
  return { source, sourceOutput, target, targetInput };
}

function mathNode(id, label, x, y, op, { a, b } = {}) {
  const controls = { op: choice(op, [
    'add', 'subtract', 'multiply', 'divide', 'min', 'max', 'pow', 'mod',
    'sin', 'cos', 'abs', 'sqrt', 'floor', 'fract', 'clamp',
  ]) };
  if (a !== undefined) controls.a = num(a);
  if (b !== undefined) controls.b = num(b);
  return node(id, 'math', label, x, y, controls);
}

function inputNode(id, type, key, label, x, y) {
  const kind = type === 'vector' ? 'inputVector' : type === 'color' ? 'inputColor' : 'inputFloat';
  return node(id, kind, label, x, y, { key: text(key) });
}

function outputNode(id, type, key, label, x, y) {
  const kind = type === 'vector' ? 'outputVector' : type === 'color' ? 'outputColor' : 'outputFloat';
  return node(id, kind, label, x, y, { key: text(key) });
}

function surfaceWaveDefinition() {
  const nodes = [
    inputNode('inVector', 'vector', 'vector', 'UV / time', 20, 40),
    inputNode('inScale', 'float', 'scale', 'Scale', 20, 170),
    inputNode('inSpeed', 'float', 'speed', 'Speed', 20, 280),
    inputNode('inAmp', 'float', 'amplitude', 'Amplitude', 20, 390),
    node('splitVec', 'split', 'Split UV/time', 260, 40, {}, {
      modes: { input: 'vector', output: 'components' },
    }),
    mathNode('sumUV', 'U + V', 260, 260, 'add'),
    mathNode('timeSpeed', 'Time * Speed', 260, 420, 'multiply'),
    mathNode('scaledUV', '(U+V) * Scale', 480, 180, 'multiply'),
    mathNode('phase1Base', 'UV phase + time phase', 700, 260, 'add'),
    mathNode('phase1', 'Primary phase', 900, 180, 'multiply', { b: 6.2831853 }),
    mathNode('s1', 'Primary sine', 1100, 120, 'sin'),
    mathNode('p1', 'Primary weight', 1300, 120, 'multiply', { b: 0.35 }),
    mathNode('u17', 'U * 1.7', 480, 430, 'multiply', { b: 1.7 }),
    mathNode('v08', 'V * 0.8', 480, 560, 'multiply', { b: 0.8 }),
    mathNode('crossDiff', 'U*1.7 - V*0.8', 700, 480, 'subtract'),
    mathNode('crossScaled', 'Cross * Scale', 900, 480, 'multiply'),
    mathNode('crossA', 'Cross phase A', 1100, 420, 'multiply', { b: 4.2 }),
    mathNode('timeSpeed49', 'Time phase * 4.9', 700, 660, 'multiply', { b: 4.9 }),
    mathNode('phase2', 'Cross phase', 1100, 560, 'subtract'),
    mathNode('s2', 'Cross sine', 1300, 520, 'sin'),
    mathNode('p2', 'Cross weight', 1500, 520, 'multiply', { b: 0.25 }),
    mathNode('height', 'Height', 1700, 300, 'add'),
    mathNode('offsetZ', 'Offset Z', 1900, 340, 'multiply'),
    node('offsetVec', 'combine', 'Offset vector', 2120, 340, {}, {
      modes: { input: 'components', output: 'vector' },
    }),
    outputNode('outHeight', 'float', 'height', 'Height', 2340, 100),
    outputNode('outOffset', 'vector', 'offset', 'Offset', 2340, 320),
  ];
  const connections = [
    connection('inVector', 'value', 'splitVec', 'vector'),
    connection('inScale', 'value', 'scaledUV', 'b'),
    connection('inSpeed', 'value', 'timeSpeed', 'b'),
    connection('splitVec', 'x', 'sumUV', 'a'),
    connection('splitVec', 'y', 'sumUV', 'b'),
    connection('splitVec', 'z', 'timeSpeed', 'a'),
    connection('sumUV', 'value', 'scaledUV', 'a'),
    connection('scaledUV', 'value', 'phase1Base', 'a'),
    connection('timeSpeed', 'value', 'phase1Base', 'b'),
    connection('phase1Base', 'value', 'phase1', 'a'),
    connection('phase1', 'value', 's1', 'a'),
    connection('s1', 'value', 'p1', 'a'),
    connection('splitVec', 'x', 'u17', 'a'),
    connection('splitVec', 'y', 'v08', 'a'),
    connection('u17', 'value', 'crossDiff', 'a'),
    connection('v08', 'value', 'crossDiff', 'b'),
    connection('crossDiff', 'value', 'crossScaled', 'a'),
    connection('inScale', 'value', 'crossScaled', 'b'),
    connection('crossScaled', 'value', 'crossA', 'a'),
    connection('timeSpeed', 'value', 'timeSpeed49', 'a'),
    connection('crossA', 'value', 'phase2', 'a'),
    connection('timeSpeed49', 'value', 'phase2', 'b'),
    connection('phase2', 'value', 's2', 'a'),
    connection('s2', 'value', 'p2', 'a'),
    connection('p1', 'value', 'height', 'a'),
    connection('p2', 'value', 'height', 'b'),
    connection('height', 'value', 'offsetZ', 'a'),
    connection('inAmp', 'value', 'offsetZ', 'b'),
    connection('offsetZ', 'value', 'offsetVec', 'z'),
    connection('height', 'value', 'outHeight', 'value'),
    connection('offsetVec', 'vector', 'outOffset', 'value'),
  ];
  return normalizeCompositeDefinition({
    id: 'surface-wave',
    name: 'Surface Wave',
    description: 'Two crossing sine waves built from scalar math and vector primitives; outputs height and a Z offset vector.',
    nodes,
    connections,
  });
}

function waterSurfaceDefinition() {
  const nodes = [
    inputNode('inUV', 'vector', 'uv', 'UV', 20, 40),
    inputNode('inTime', 'float', 'time', 'Time', 20, 170),
    inputNode('inFlow', 'float', 'flow', 'Flow speed', 20, 280),
    inputNode('inSize', 'float', 'size', 'Size', 20, 390),
    inputNode('inFoam', 'float', 'foam', 'Foam', 20, 500),
    inputNode('inChop', 'float', 'chop', 'Choppiness', 20, 610),
    inputNode('inWater', 'color', 'water', 'Water color', 20, 720),
    inputNode('inLight', 'color', 'light', 'Light foam', 20, 830),
    inputNode('inDark', 'color', 'dark', 'Dark foam', 20, 940),
    node('splitUV', 'split', 'Split UV', 260, 40, {}, { modes: { input: 'vector', output: 'components' } }),
    mathNode('flowTime', 'Flow * time', 260, 250, 'multiply'),
    mathNode('flowX', 'Flow X', 480, 220, 'multiply', { b: 0.8 }),
    mathNode('flowY', 'Flow Y', 480, 340, 'multiply', { b: 0.3 }),
    mathNode('uPlus', 'U + flowX', 700, 160, 'add'),
    mathNode('vPlus', 'V + flowY', 700, 280, 'add'),
    node('uvA', 'combine', 'Flow UV', 920, 200, {}, { modes: { input: 'components', output: 'vector' } }),
    mathNode('flowX14', 'Flow X * 1.4', 480, 470, 'multiply', { b: 1.4 }),
    mathNode('flowY05', 'Flow Y * 0.5', 480, 590, 'multiply', { b: 0.5 }),
    mathNode('uMinus', 'U - flowX*1.4', 700, 430, 'subtract'),
    mathNode('uOffset', 'U + 11.3', 920, 430, 'add', { b: 11.3 }),
    mathNode('vMinus', 'V - flowY*0.5', 700, 590, 'subtract'),
    node('uvB', 'combine', 'Back UV', 1140, 500, {}, { modes: { input: 'components', output: 'vector' } }),
    mathNode('size3', 'Size * 3', 480, 760, 'multiply', { b: 3 }),
    mathNode('size6', 'Size * 6', 480, 880, 'multiply', { b: 6 }),
    node('noiseA', 'noise', 'Flow noise A', 1140, 120, {
      scale: num(6), detail: num(4), dimensions: num(2),
    }, { dimensions: 2, modes: { input: 'vector', output: 'components' } }),
    node('noiseB', 'noise', 'Flow noise B', 1140, 340, {
      scale: num(6), detail: num(3), dimensions: num(2),
    }, { dimensions: 2, modes: { input: 'vector', output: 'components' } }),
    mathNode('b035', 'B * 0.35', 1380, 260, 'multiply', { b: 0.35 }),
    mathNode('waveSum', 'A + B*0.35', 1580, 180, 'add'),
    mathNode('chop8', 'Chop * 8', 1140, 660, 'multiply', { b: 8 }),
    mathNode('waveMin', 'Wave threshold', 1380, 620, 'subtract', { a: 0.35 }),
    node('waveMask', 'maprange', 'Wave mask', 1800, 140, {
      inMin: num(0.27), inMax: num(0.75), outMin: num(0), outMax: num(1),
    }),
    mathNode('a035', 'A * 0.35', 1380, 440, 'multiply', { b: 0.35 }),
    mathNode('b08', 'B * 0.8', 1380, 520, 'multiply', { b: 0.8 }),
    mathNode('foamSum', 'B*0.8 + A*0.35', 1580, 440, 'add'),
    mathNode('foam03', 'Foam * 0.03', 1140, 800, 'multiply', { b: 0.03 }),
    mathNode('foamMin', 'Foam threshold', 1380, 760, 'subtract', { a: 0.6 }),
    node('foamMask', 'maprange', 'Foam mask', 1800, 400, {
      inMin: num(0.55), inMax: num(0.88), outMin: num(0), outMax: num(1),
    }),
    node('mixBody', 'mixColor', 'Dark -> water', 2020, 200, { factor: num(0.5) }),
    mathNode('foamMix', 'Foam * 0.75', 2020, 420, 'multiply', { b: 0.75 }),
    node('mixFoam', 'mixColor', 'Water -> light foam', 2240, 280, { factor: num(0.5) }),
    outputNode('outColor', 'color', 'color', 'Color', 2460, 240),
    outputNode('outFoam', 'float', 'foam', 'Foam mask', 2460, 420),
  ];
  const connections = [
    connection('inUV', 'value', 'splitUV', 'vector'),
    connection('inTime', 'value', 'flowTime', 'a'),
    connection('inFlow', 'value', 'flowTime', 'b'),
    connection('flowTime', 'value', 'flowX', 'a'),
    connection('flowTime', 'value', 'flowY', 'a'),
    connection('splitUV', 'x', 'uPlus', 'a'),
    connection('flowX', 'value', 'uPlus', 'b'),
    connection('splitUV', 'y', 'vPlus', 'a'),
    connection('flowY', 'value', 'vPlus', 'b'),
    connection('uPlus', 'value', 'uvA', 'x'),
    connection('vPlus', 'value', 'uvA', 'y'),
    connection('flowTime', 'value', 'flowX14', 'a'),
    connection('flowTime', 'value', 'flowY05', 'a'),
    connection('splitUV', 'x', 'uMinus', 'a'),
    connection('flowX14', 'value', 'uMinus', 'b'),
    connection('uMinus', 'value', 'uOffset', 'a'),
    connection('splitUV', 'y', 'vMinus', 'a'),
    connection('flowY05', 'value', 'vMinus', 'b'),
    connection('uOffset', 'value', 'uvB', 'x'),
    connection('vMinus', 'value', 'uvB', 'y'),
    connection('inSize', 'value', 'size3', 'a'),
    connection('inSize', 'value', 'size6', 'a'),
    connection('uvA', 'vector', 'noiseA', 'vector'),
    connection('size3', 'value', 'noiseA', 'scale'),
    connection('uvB', 'vector', 'noiseB', 'vector'),
    connection('size6', 'value', 'noiseB', 'scale'),
    connection('noiseB', 'x', 'b035', 'a'),
    connection('noiseA', 'x', 'waveSum', 'a'),
    connection('b035', 'value', 'waveSum', 'b'),
    connection('inChop', 'value', 'chop8', 'a'),
    connection('chop8', 'value', 'waveMin', 'b'),
    connection('waveMin', 'value', 'waveMask', 'inMin'),
    connection('waveSum', 'value', 'waveMask', 'value'),
    connection('noiseA', 'x', 'a035', 'a'),
    connection('noiseB', 'x', 'b08', 'a'),
    connection('b08', 'value', 'foamSum', 'a'),
    connection('a035', 'value', 'foamSum', 'b'),
    connection('inFoam', 'value', 'foam03', 'a'),
    connection('foam03', 'value', 'foamMin', 'b'),
    connection('foamMin', 'value', 'foamMask', 'inMin'),
    connection('foamSum', 'value', 'foamMask', 'value'),
    connection('inDark', 'value', 'mixBody', 'a'),
    connection('inWater', 'value', 'mixBody', 'b'),
    connection('waveMask', 'value', 'mixBody', 'factor'),
    connection('mixBody', 'color', 'mixFoam', 'a'),
    connection('inLight', 'value', 'mixFoam', 'b'),
    connection('foamMask', 'value', 'foamMix', 'a'),
    connection('foamMix', 'value', 'mixFoam', 'factor'),
    connection('mixFoam', 'color', 'outColor', 'value'),
    connection('foamMask', 'value', 'outFoam', 'value'),
  ];
  return normalizeCompositeDefinition({
    id: 'water-surface',
    name: 'Water Surface',
    description: 'Layered flowing noise mapped to dark/water/light-foam colours; built from noise, math and colour primitives.',
    nodes,
    connections,
  });
}

export const BUILTIN_COMPOSITES = {
  'surface-wave': surfaceWaveDefinition(),
  'water-surface': waterSurfaceDefinition(),
};

export const COMPOSITE_MENU_ORDER = ['surface-wave', 'water-surface'];
