const node = (id, kind, label, x, y, controls = {}, extra = {}) => ({
  id,
  kind,
  label,
  position: { x, y },
  controls,
  ...extra,
});

const output = (x = 820, y = 90) => node('output', 'output', 'Material output', x, y);

const uv = (x = 20, y = 50) => node('uv', 'uv', 'Texture coordinates', x, y, {}, {
  modes: { output: 'vector' },
});

const time = (x = 20, y = 180) => node('time', 'time', 'Time', x, y);

const math = (id, label, x, y, operation, b = 0) => node(id, 'math', label, x, y, {
  op: { type: 'choice', value: operation, options: ['add', 'multiply', 'subtract', 'min', 'max'] },
  a: { type: 'number', value: 0 },
  b: { type: 'number', value: b },
});

const connection = (source, sourceOutput, target, targetInput) => ({
  source,
  sourceOutput,
  target,
  targetInput,
});

function waterPrimitiveGraph() {
  return {
    version: 1,
    touched: true,
    nodes: [
      uv(20, 40),
      time(20, 600),
      node('split', 'split', 'Split vector', 300, 40, {}, {
        modes: { input: 'vector', output: 'components' },
      }),
      math('flowX', 'Flow X', 300, 250, 'multiply', 0),
      math('flowY', 'Flow Y', 300, 430, 'multiply', 0),
      math('addX', 'Add X', 580, 80, 'add'),
      math('addY', 'Add Y', 580, 320, 'add'),
      node('combine', 'combine', 'Combine vector', 860, 180, {}, {
        modes: { input: 'components', output: 'vector' },
      }),
      node('foamEdge', 'voronoiEdges', 'Foam edges', 1140, 20, {
        scale: { type: 'number', value: 8 },
        warp: { type: 'number', value: 0.5 },
        phase: { type: 'number', value: 0 },
        speed: { type: 'number', value: 0.25 },
        driftX: { type: 'number', value: 0.006 },
        driftY: { type: 'number', value: 0.003 },
      }),
      node('veinEdge', 'voronoiEdges', 'Dark veins', 1140, 200, {
        scale: { type: 'number', value: 4 },
      }),
      node('waterColor', 'color', 'Water color', 1140, 340, {
        color: { type: 'color', value: '#0093ff' },
      }),
      node('foamColor', 'color', 'Light foam', 1140, 500, {
        color: { type: 'color', value: '#ffffff' },
      }),
      node('darkColor', 'color', 'Dark foam', 1140, 660, {
        color: { type: 'color', value: '#00368c' },
      }),
      node('mix1', 'mixColor', 'Water + dark veins', 1420, 200, {
        factor: { type: 'number', value: 0.5 },
      }),
      node('mix2', 'mixColor', 'Foam on top', 1420, 500, {
        factor: { type: 'number', value: 0.5 },
      }),
      output(1700, 350),
      node('foamSpeed', 'property', 'Foam speed', 1140, 1400, {
        name: { type: 'text', value: 'Foam speed' },
        value: { type: 'number', value: 1 },
      }),
      node('waveHeight', 'property', 'Wave height', 1140, 1260, {
        name: { type: 'text', value: 'Wave height' },
        value: { type: 'number', value: 20 },
      }),
      node('foamResolution', 'property', 'Foam resolution', 1140, 1120, {
        name: { type: 'text', value: 'Foam resolution' },
        value: { type: 'number', value: 256 },
      }),
      node('waveSpeed', 'property', 'Wave speed', 860, 960, {
        name: { type: 'text', value: 'Wave speed' },
        value: { type: 'number', value: 0.18 },
      }),
      node('foamScale', 'property', 'Foam scale', 1140, 980, {
        name: { type: 'text', value: 'Foam scale' },
        value: { type: 'number', value: 12 },
      }),
      node('waveScale', 'property', 'Wave scale', 860, 820, {
        name: { type: 'text', value: 'Wave scale' },
        value: { type: 'number', value: 3.0 },
      }),
      node('opacity', 'property', 'Water opacity', 1700, 620, {
        name: { type: 'text', value: 'Water opacity' },
        value: { type: 'number', value: 0.6 },
      }),
      node('wave', 'wave', 'Surface waves', 860, 600, {
        scale: { type: 'number', value: 3.0 },
        speed: { type: 'number', value: 0.18 },
        amplitude: { type: 'number', value: 0.3 },
      }),
      node('alphaBoost', 'math', 'Opacity boost', 1140, 760, {
        op: { type: 'choice', value: 'multiply', options: ['add', 'multiply', 'subtract', 'min', 'max'] },
        b: { type: 'number', value: 2 },
      }),
      node('alphaFoam', 'math', 'Foam opacity', 1420, 900, {
        op: { type: 'choice', value: 'multiply', options: ['add', 'multiply', 'subtract', 'min', 'max'] },
      }),
      node('alphaMask', 'math', 'Foam alpha', 1420, 780, {
        op: { type: 'choice', value: 'max', options: ['add', 'multiply', 'subtract', 'min', 'max'] },
      }),
    ],
    connections: [
      connection('uv', 'vector', 'split', 'vector'),
      connection('time', 'value', 'flowX', 'a'),
      connection('time', 'value', 'flowY', 'a'),
      connection('split', 'x', 'addX', 'a'),
      connection('flowX', 'value', 'addX', 'b'),
      connection('split', 'y', 'addY', 'a'),
      connection('flowY', 'value', 'addY', 'b'),
      connection('addX', 'value', 'combine', 'x'),
      connection('addY', 'value', 'combine', 'y'),
      connection('time', 'value', 'combine', 'z'),
      connection('foamSpeed', 'value', 'foamEdge', 'speed'),
      connection('foamSpeed', 'value', 'veinEdge', 'speed'),
      connection('combine', 'vector', 'foamEdge', 'uv'),
      connection('combine', 'vector', 'wave', 'vector'),
      connection('waveScale', 'value', 'wave', 'scale'),
      connection('waveSpeed', 'value', 'wave', 'speed'),
      connection('foamScale', 'value', 'foamEdge', 'scale'),
      connection('foamScale', 'value', 'veinEdge', 'scale'),
      connection('combine', 'vector', 'veinEdge', 'uv'),
      connection('waterColor', 'color', 'mix1', 'a'),
      connection('darkColor', 'color', 'mix1', 'b'),
      connection('veinEdge', 'value', 'mix1', 'factor'),
      connection('mix1', 'color', 'mix2', 'a'),
      connection('foamColor', 'color', 'mix2', 'b'),
      connection('foamEdge', 'value', 'mix2', 'factor'),
      connection('mix2', 'color', 'output', 'color'),
      connection('opacity', 'value', 'alphaBoost', 'a'),
      connection('foamEdge', 'value', 'alphaFoam', 'a'),
      connection('alphaBoost', 'value', 'alphaFoam', 'b'),
      connection('opacity', 'value', 'alphaMask', 'a'),
      connection('alphaFoam', 'value', 'alphaMask', 'b'),
      connection('alphaMask', 'value', 'output', 'alpha'),
      connection('wave', 'value', 'output', 'height'),
    ],
  };
}


export const GRAPH_TEMPLATES = [
  {
    id: 'cartoon-water',
    name: 'Cartoon Water Simulator',
    description: 'Flowing Voronoi water with white foam borders and dark veins.',
    graph: waterPrimitiveGraph(),
  },
  {
    id: 'toon-gradient',
    name: 'Toon Gradient',
    description: 'Banded gradient driven by texture coordinates.',
    graph: {
      version: 1,
      touched: true,
      nodes: [
        uv(20, 70),
        node('gradient', 'gradient', 'Linear gradient', 250, 50, {
          angle: { type: 'number', value: 25 },
        }),
        node('ramp', 'ramp', 'Color ramp', 480, 50, {
          dark: { type: 'color', value: '#071b4f' },
          light: { type: 'color', value: '#6fe7ff' },
        }),
        output(760, 80),
      ],
      connections: [
        connection('uv', 'vector', 'gradient', 'uv'),
        connection('gradient', 'value', 'ramp', 'value'),
        connection('ramp', 'color', 'output', 'color'),
      ],
    },
  },
  {
    id: 'cloud-field',
    name: 'Procedural Cloud Field',
    description: 'Layered Perlin vector noise converted to a soft cloud palette.',
    graph: {
      version: 1,
      touched: true,
      nodes: [
        uv(20, 50),
        node('noise', 'noise', 'Perlin noise', 250, 30, {
          scale: { type: 'number', value: 4 },
          detail: { type: 'number', value: 5 },
          dimensions: { type: 'number', value: 2 },
        }, {
          dimensions: 2,
          modes: { input: 'vector', output: 'vector' },
        }),
        node('color', 'vectorColor', 'Vector to color', 520, 50, {}, {
          modes: { input: 'vector' },
        }),
        output(760, 80),
      ],
      connections: [
        connection('uv', 'vector', 'noise', 'vector'),
        connection('noise', 'vector', 'color', 'vector'),
        connection('color', 'color', 'output', 'color'),
      ],
    },
  },
  {
    id: 'checker-foam',
    name: 'Checker Foam',
    description: 'Hard-edged checker pattern pushed through a water-foam ramp.',
    graph: {
      version: 1,
      touched: true,
      nodes: [
        uv(20, 50),
        node('checker', 'checker', 'Checker', 250, 50, {
          scale: { type: 'number', value: 10 },
        }),
        node('ramp', 'ramp', 'Color ramp', 480, 50, {
          dark: { type: 'color', value: '#00368c' },
          light: { type: 'color', value: '#d8fbff' },
        }),
        output(760, 80),
      ],
      connections: [
        connection('uv', 'vector', 'checker', 'uv'),
        connection('checker', 'value', 'ramp', 'value'),
        connection('ramp', 'color', 'output', 'color'),
      ],
    },
  },
  {
    id: 'lava-flow',
    name: 'Lava Flow',
    description: 'Animated contour bands with a hot-to-dark palette.',
    graph: {
      version: 1,
      touched: true,
      nodes: [
        uv(20, 50),
        time(210, 170),
        node('noise', 'noise', 'Perlin noise', 390, 30, {
          scale: { type: 'number', value: 5 },
          detail: { type: 'number', value: 4 },
          dimensions: { type: 'number', value: 2 },
        }, {
          dimensions: 2,
          modes: { input: 'vector', output: 'components' },
        }),
        node('ramp', 'ramp', 'Color ramp', 620, 40, {
          dark: { type: 'color', value: '#2a0704' },
          light: { type: 'color', value: '#ff8a1f' },
        }),
        output(860, 70),
      ],
      connections: [
        connection('uv', 'vector', 'noise', 'vector'),
        connection('noise', 'x', 'ramp', 'value'),
        connection('ramp', 'color', 'output', 'color'),
      ],
    },
  },
];

export const TEMPLATE_BY_ID = Object.fromEntries(GRAPH_TEMPLATES.map((template) => [template.id, template]));
