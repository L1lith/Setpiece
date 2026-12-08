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
      time(20, 210),
      node('split', 'split', 'Split vector', 230, 40, {}, {
        modes: { input: 'vector', output: 'components' },
      }),
      math('flowX', 'Flow X', 440, 0, 'multiply', 0.05),
      math('flowY', 'Flow Y', 440, 120, 'multiply', 0.025),
      math('addX', 'Add X', 640, 30, 'add'),
      math('addY', 'Add Y', 640, 150, 'add'),
      node('combine', 'combine', 'Combine vector', 840, 90, {}, {
        modes: { input: 'components', output: 'vector' },
      }),
      node('noise', 'noise', 'Perlin noise', 1040, 20, {
        scale: { type: 'number', value: 6 },
        detail: { type: 'number', value: 4 },
        dimensions: { type: 'number', value: 2 },
      }, {
        dimensions: 2,
        modes: { input: 'vector', output: 'components' },
      }),
      node('voronoi', 'voronoi', 'Voronoi', 1040, 190, {
        scale: { type: 'number', value: 8 },
      }),
      node('waterRamp', 'ramp', 'Water ramp', 1260, 20, {
        dark: { type: 'color', value: '#00368c' },
        light: { type: 'color', value: '#0093ff' },
      }),
      node('foamRamp', 'ramp', 'Foam ramp', 1260, 190, {
        dark: { type: 'color', value: '#00368c' },
        light: { type: 'color', value: '#ffffff' },
      }),
      node('mix', 'mixColor', 'Mix water + foam', 1480, 90, {
        factor: { type: 'number', value: 0.5 },
      }),
      output(1700, 90),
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
      connection('combine', 'vector', 'noise', 'vector'),
      connection('combine', 'vector', 'voronoi', 'uv'),
      connection('noise', 'x', 'waterRamp', 'value'),
      connection('voronoi', 'value', 'foamRamp', 'value'),
      connection('waterRamp', 'color', 'mix', 'a'),
      connection('foamRamp', 'color', 'mix', 'b'),
      connection('voronoi', 'value', 'mix', 'factor'),
      connection('mix', 'color', 'output', 'color'),
    ],
  };
}

export const GRAPH_TEMPLATES = [
  {
    id: 'cartoon-water',
    name: 'Cartoon Water Simulator',
    description: 'Flowing vector water with layered Perlin and Voronoi foam bands.',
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
