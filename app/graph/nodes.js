// General material-graph node catalogue and graph document helpers.
//
// The original editor hard-coded one task-shaped node per feature (Surface
// wave, Water surface, a Material output with only colour/alpha/height). This
// table keeps primitives small and reusable, while task-shaped wrappers become
// editable composite definitions stored in the graph document.

export const GRAPH_VERSION = 2;

export const MATH_OPS = [
  'add', 'subtract', 'multiply', 'divide', 'min', 'max', 'pow', 'mod',
  'sin', 'cos', 'abs', 'sqrt', 'floor', 'fract', 'clamp',
];

export const VECTOR_MATH_OPS = [
  'add', 'subtract', 'multiply', 'divide', 'cross', 'dot', 'normalize', 'scale',
];

export const MATERIAL_OUTPUT_INPUTS = [
  ['color', 'Surface', 'color'],
  ['alpha', 'Alpha', 'float'],
  ['emission', 'Emission', 'color'],
  ['offset', 'Offset', 'vector'],
  ['normal', 'Normal', 'vector'],
  ['roughness', 'Roughness', 'float'],
  ['metallic', 'Metallic', 'float'],
];

export const CAMERA_OUTPUT_INPUTS = [
  ['color', 'Image', 'color'],
  ['alpha', 'Alpha', 'float'],
];

const def = (entry) => entry;

export const NODE_DEFS = [
  def({ kind: 'uv', label: 'Texture coordinates', group: 'Input', dynamic: true }),
  def({
    kind: 'position', label: 'Surface position', group: 'Input',
    outputs: [['vector', 'Position', 'vector']],
  }),
  def({
    kind: 'normal', label: 'Surface normal', group: 'Input',
    outputs: [['vector', 'Normal', 'vector']],
  }),
  def({
    kind: 'environment', label: 'Environment (HDRI)', group: 'Input',
    inputs: [['direction', 'Direction', 'vector']],
    outputs: [['color', 'Radiance', 'color'], ['irradiance', 'Irradiance', 'color']],
  }),
  def({
    kind: 'cameraImage', label: 'Camera image', group: 'Input',
    outputs: [['color', 'Color', 'color'], ['alpha', 'Alpha', 'float']],
  }),
  def({ kind: 'time', label: 'Time', group: 'Input', outputs: [['value', 'Time', 'float']] }),
  def({
    kind: 'value', label: 'Value', group: 'Input',
    outputs: [['value', 'Value', 'float']],
    controls: { value: { type: 'number', initial: 0.5 } },
  }),
  def({
    kind: 'property', label: 'Object property', group: 'Input',
    outputs: [['value', 'Value', 'float']],
    controls: {
      name: { type: 'text', initial: 'Property' },
      value: { type: 'number', initial: 0.5 },
    },
  }),
  def({
    kind: 'color', label: 'Color', group: 'Input',
    outputs: [['color', 'Color', 'color']],
    controls: { color: { type: 'color', initial: '#8fb7ff' } },
  }),
  def({
    kind: 'vector', label: 'Vector', group: 'Vector',
    outputs: [['vector', 'Vector', 'vector']],
    controls: {
      x: { type: 'number', initial: 0 },
      y: { type: 'number', initial: 0 },
      z: { type: 'number', initial: 0 },
    },
  }),
  def({
    kind: 'noise', label: 'Perlin noise', group: 'Pattern', dynamic: true,
    inputs: [['scale', 'Scale', 'float'], ['detail', 'Detail', 'float']],
    controls: {
      scale: { type: 'number', initial: 6, min: 0.01, step: 0.1, label: 'Scale' },
      detail: { type: 'number', initial: 4, min: 1, max: 8, step: 1, label: 'Detail' },
      dimensions: { type: 'number', initial: 2, min: 1, max: 4, step: 1, label: 'Dimensions' },
    },
  }),
  def({
    kind: 'voronoi', label: 'Voronoi', group: 'Pattern',
    inputs: [['uv', 'UV', 'vector']],
    outputs: [['value', 'Value', 'float']],
    controls: { scale: { type: 'number', initial: 6, min: 0.01, step: 0.1 } },
  }),
  def({
    kind: 'voronoiEdges', label: 'Voronoi edges', group: 'Pattern',
    inputs: [['uv', 'UV', 'vector'], ['scale', 'Scale', 'float'], ['speed', 'Speed', 'float']],
    outputs: [['value', 'Edge', 'float']],
    controls: {
      scale: { type: 'number', initial: 8, min: 0.01, step: 0.1 },
      warp: { type: 'number', initial: 0.28, min: 0, max: 1, step: 0.01 },
      phase: { type: 'number', initial: 0, step: 0.1 },
      speed: { type: 'number', initial: 1, step: 0.05 },
      driftX: { type: 'number', initial: 0, step: 0.001 },
      driftY: { type: 'number', initial: 0, step: 0.001 },
    },
  }),
  def({
    kind: 'checker', label: 'Checker', group: 'Pattern',
    inputs: [['uv', 'UV', 'vector']],
    outputs: [['value', 'Value', 'float']],
    controls: { scale: { type: 'number', initial: 8, min: 0.01, step: 0.1 } },
  }),
  def({
    kind: 'gradient', label: 'Linear gradient', group: 'Pattern',
    inputs: [['uv', 'UV', 'vector']],
    outputs: [['value', 'Value', 'float']],
    controls: { angle: { type: 'number', initial: 0 } },
  }),
  def({
    kind: 'math', label: 'Math', group: 'Math',
    inputs: [['a', 'A', 'float'], ['b', 'B', 'float']],
    outputs: [['value', 'Value', 'float']],
    controls: {
      op: { type: 'choice', initial: 'add', options: MATH_OPS },
      a: { type: 'number', initial: 0 },
      b: { type: 'number', initial: 0 },
    },
  }),
  def({
    kind: 'maprange', label: 'Map range', group: 'Math',
    inputs: [['value', 'Value', 'float'], ['inMin', 'In min', 'float'], ['inMax', 'In max', 'float'], ['outMin', 'Out min', 'float'], ['outMax', 'Out max', 'float']],
    outputs: [['value', 'Value', 'float']],
    controls: {
      inMin: { type: 'number', initial: 0 },
      inMax: { type: 'number', initial: 1 },
      outMin: { type: 'number', initial: 0 },
      outMax: { type: 'number', initial: 1 },
    },
  }),
  def({
    kind: 'mixFloat', label: 'Mix value', group: 'Math',
    inputs: [['a', 'A', 'float'], ['b', 'B', 'float'], ['factor', 'Factor', 'float']],
    outputs: [['value', 'Value', 'float']],
    controls: { factor: { type: 'number', initial: 0.5 } },
  }),
  def({
    kind: 'vectorMath', label: 'Vector math', group: 'Vector',
    inputs: [['a', 'A', 'vector'], ['b', 'B', 'vector'], ['scale', 'Scale', 'float']],
    outputs: [['vector', 'Vector', 'vector'], ['value', 'Value', 'float']],
    controls: {
      op: { type: 'choice', initial: 'add', options: VECTOR_MATH_OPS },
      scale: { type: 'number', initial: 1 },
    },
  }),
  def({
    kind: 'ramp', label: 'Color ramp', group: 'Color',
    inputs: [['value', 'Value', 'float']],
    outputs: [['color', 'Color', 'color']],
    controls: {
      dark: { type: 'color', initial: '#12233f', label: 'Dark' },
      light: { type: 'color', initial: '#9fc7ff', label: 'Light' },
    },
  }),
  def({
    kind: 'mixColor', label: 'Mix color', group: 'Color',
    inputs: [['a', 'A', 'color'], ['b', 'B', 'color'], ['factor', 'Factor', 'float']],
    outputs: [['color', 'Color', 'color']],
    controls: { factor: { type: 'number', initial: 0.5 } },
  }),
  def({
    kind: 'brightness', label: 'Brightness / contrast', group: 'Color',
    inputs: [['color', 'Color', 'color']],
    outputs: [['color', 'Color', 'color']],
    controls: {
      amount: { type: 'number', initial: 1 },
      contrast: { type: 'number', initial: 1 },
    },
  }),
  def({
    kind: 'hueSat', label: 'Hue / saturation', group: 'Color',
    inputs: [['color', 'Color', 'color']],
    outputs: [['color', 'Color', 'color']],
    controls: {
      hue: { type: 'number', initial: 0 },
      saturation: { type: 'number', initial: 1 },
      value: { type: 'number', initial: 1 },
    },
  }),
  def({
    kind: 'invert', label: 'Invert', group: 'Color',
    inputs: [['color', 'Color', 'color']],
    outputs: [['color', 'Color', 'color']],
  }),
  def({ kind: 'combine', label: 'Combine vector', group: 'Vector', dynamic: true }),
  def({ kind: 'split', label: 'Split vector', group: 'Vector', dynamic: true }),
  def({ kind: 'vectorColor', label: 'Vector to color', group: 'Vector', dynamic: true }),
  def({ kind: 'composite', label: 'Composite', group: 'Composites', dynamic: true, hidden: true }),
  def({
    kind: 'output', label: 'Material output', group: 'Output',
    inputs: MATERIAL_OUTPUT_INPUTS,
  }),
  def({
    kind: 'cameraOutput', label: 'Camera output', group: 'Output',
    inputs: CAMERA_OUTPUT_INPUTS,
  }),
  // Composite helpers only appear while editing a composite definition.
  def({ kind: 'inputFloat', label: 'Input (float)', group: 'Composite', compositePort: 'input', outputs: [['value', 'Value', 'float']], controls: { key: { type: 'text', initial: 'value' } } }),
  def({ kind: 'inputVector', label: 'Input (vector)', group: 'Composite', compositePort: 'input', outputs: [['value', 'Vector', 'vector']], controls: { key: { type: 'text', initial: 'vector' } } }),
  def({ kind: 'inputColor', label: 'Input (color)', group: 'Composite', compositePort: 'input', outputs: [['value', 'Color', 'color']], controls: { key: { type: 'text', initial: 'color' } } }),
  def({ kind: 'outputFloat', label: 'Output (float)', group: 'Composite', compositePort: 'output', inputs: [['value', 'Value', 'float']], controls: { key: { type: 'text', initial: 'value' } } }),
  def({ kind: 'outputVector', label: 'Output (vector)', group: 'Composite', compositePort: 'output', inputs: [['value', 'Vector', 'vector']], controls: { key: { type: 'text', initial: 'vector' } } }),
  def({ kind: 'outputColor', label: 'Output (color)', group: 'Composite', compositePort: 'output', inputs: [['value', 'Color', 'color']], controls: { key: { type: 'text', initial: 'color' } } }),
  // Legacy task-specific nodes are retained only so old saved graphs keep
  // rendering. They are hidden from the Add menu; new graphs use composites.
  def({
    kind: 'wave', label: 'Surface wave (legacy)', group: 'Legacy', hidden: true,
    inputs: [['vector', 'UV / time', 'vector'], ['scale', 'Scale', 'float'], ['speed', 'Speed', 'float']],
    outputs: [['value', 'Height', 'float']],
    controls: {
      scale: { type: 'number', initial: 3.5, min: 0.01, step: 0.1 },
      speed: { type: 'number', initial: 0.45, step: 0.05 },
      amplitude: { type: 'number', initial: 0.8, min: 0, max: 1, step: 0.01 },
    },
  }),
  def({
    kind: 'water', label: 'Water surface (legacy)', group: 'Legacy', hidden: true,
    inputs: [['uv', 'UV', 'vector'], ['time', 'Time', 'float']],
    outputs: [['color', 'Color', 'color']],
    controls: {
      waterColor: { type: 'color', initial: '#0093ff' },
      lightFoam: { type: 'color', initial: '#ffffff' },
      darkFoam: { type: 'color', initial: '#00368c' },
      foamDistance: { type: 'number', initial: 1.5, min: 0, step: 0.1, label: 'Foam' },
      flowSpeed: { type: 'number', initial: 0.01, step: 0.001, label: 'Flow speed' },
      choppiness: { type: 'number', initial: 0.01, step: 0.001, label: 'Choppiness' },
      size: { type: 'number', initial: 2, min: 0.01, step: 0.1, label: 'Size' },
    },
  }),
];

export const NODE_BY_KIND = Object.fromEntries(NODE_DEFS.map((entry) => [entry.kind, entry]));
export const NODE_LABELS = Object.fromEntries(NODE_DEFS.map((entry) => [entry.kind, entry.label]));

export const COMPOSITE_INPUT_KINDS = {
  float: 'inputFloat',
  vector: 'inputVector',
  color: 'inputColor',
};
export const COMPOSITE_OUTPUT_KINDS = {
  float: 'outputFloat',
  vector: 'outputVector',
  color: 'outputColor',
};

export function controlDefaults(defEntry) {
  const out = {};
  for (const [key, meta] of Object.entries(defEntry?.controls || {})) {
    out[key] = meta.initial;
  }
  return out;
}

export function socketTypeOfInput(defEntry, key) {
  if (defEntry?.kind === 'output' && key === 'height') return 'float';
  return defEntry?.inputs?.find((entry) => entry[0] === key)?.[2] || 'float';
}

export function socketTypeOfOutput(defEntry, key) {
  return defEntry?.outputs?.find((entry) => entry[0] === key)?.[2] || 'float';
}

export function normalizePortKey(value, fallback) {
  const text = String(value || '').trim().replace(/[^a-zA-Z0-9_]+/g, '_').replace(/^_+|_+$/g, '');
  return text || fallback;
}

export function normalizeGraphDoc(doc = {}) {
  const nodes = Array.isArray(doc.nodes)
    ? doc.nodes.filter((node) => node && typeof node === 'object').map((node) => ({
      ...node,
      controls: { ...(node.controls || {}) },
      modes: node.modes ? { ...node.modes } : node.modes,
      position: node.position ? { ...node.position } : { x: 0, y: 0 },
    }))
    : [];
  const connections = Array.isArray(doc.connections)
    ? doc.connections.filter((entry) => entry && entry.source && entry.target).map((entry) => ({
      source: String(entry.source),
      sourceOutput: String(entry.sourceOutput),
      target: String(entry.target),
      targetInput: String(entry.targetInput),
    }))
    : [];
  const composites = {};
  for (const [id, definition] of Object.entries(doc.composites || {})) {
    if (!definition || typeof definition !== 'object') continue;
    composites[id] = normalizeCompositeDefinition({ ...definition, id });
  }
  return {
    version: GRAPH_VERSION,
    touched: Boolean(doc.touched),
    nodes,
    connections,
    composites,
  };
}

export function normalizeCompositeDefinition(definition) {
  const nodes = Array.isArray(definition.nodes) ? definition.nodes.map((node) => ({
    ...node,
    controls: { ...(node.controls || {}) },
    modes: node.modes ? { ...node.modes } : node.modes,
    position: node.position ? { ...node.position } : { x: 0, y: 0 },
  })) : [];
  const connections = Array.isArray(definition.connections) ? definition.connections.map((entry) => ({
    source: String(entry.source),
    sourceOutput: String(entry.sourceOutput),
    target: String(entry.target),
    targetInput: String(entry.targetInput),
  })) : [];
  const inputs = [];
  const outputs = [];
  const seenInputs = new Set();
  const seenOutputs = new Set();
  for (const node of nodes) {
    if (node.kind === 'inputFloat' || node.kind === 'inputVector' || node.kind === 'inputColor') {
      const type = node.kind === 'inputVector' ? 'vector' : node.kind === 'inputColor' ? 'color' : 'float';
      let key = normalizePortKey(node.controls?.key?.value, type);
      while (seenInputs.has(key)) key = `${key}_2`;
      seenInputs.add(key);
      if (!node.controls) node.controls = {};
      if (!node.controls.key) node.controls.key = { type: 'text', value: key };
      inputs.push({ key, label: node.label || key, type });
    } else if (node.kind === 'outputFloat' || node.kind === 'outputVector' || node.kind === 'outputColor') {
      const type = node.kind === 'outputVector' ? 'vector' : node.kind === 'outputColor' ? 'color' : 'float';
      let key = normalizePortKey(node.controls?.key?.value, type);
      while (seenOutputs.has(key)) key = `${key}_2`;
      seenOutputs.add(key);
      if (!node.controls) node.controls = {};
      if (!node.controls.key) node.controls.key = { type: 'text', value: key };
      outputs.push({ key, label: node.label || key, type });
    }
  }
  return {
    id: String(definition.id || 'composite'),
    name: String(definition.name || definition.id || 'Composite'),
    description: String(definition.description || ''),
    inputs,
    outputs,
    nodes,
    connections,
  };
}

export function compositeDefinitionFor(graph, compositeId) {
  if (!compositeId) return null;
  return graph?.composites?.[compositeId] || graph?.builtinComposites?.[compositeId] || null;
}

/** Merge built-in definitions into a graph document for editing/rendering. */
export function withBuiltinComposites(graph, builtins = {}) {
  return {
    ...graph,
    builtinComposites: { ...builtins, ...(graph.builtinComposites || {}) },
    composites: { ...(graph.composites || {}) },
  };
}

export function compositePortNodes(definition) {
  const inputNodes = definition?.nodes?.filter((node) => node.kind?.startsWith('input')) || [];
  const outputNodes = definition?.nodes?.filter((node) => node.kind?.startsWith('output') && node.kind !== 'output') || [];
  return { inputNodes, outputNodes };
}

export function graphNodesArray(graph) {
  if (!graph) return [];
  if (graph.nodes instanceof Map) return [...graph.nodes.values()];
  return Array.isArray(graph.nodes) ? graph.nodes : [];
}

export function graphOutputKind(graph) {
  return graphNodesArray(graph).some((node) => node.kind === 'cameraOutput') ? 'camera' : 'material';
}

export function graphOutputNode(graph, preferredKind = null) {
  const nodes = graphNodesArray(graph);
  const kind = preferredKind || (nodes.some((node) => node.kind === 'cameraOutput') ? 'cameraOutput' : 'output');
  return [...nodes].reverse().find((node) => node.kind === kind) || null;
}
