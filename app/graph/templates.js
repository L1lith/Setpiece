const waterNode = {
  id: 'water',
  kind: 'water',
  label: 'Water surface',
  position: { x: 500, y: 40 },
  controls: {
    waterColor: { type: 'color', value: '#0093ff' },
    lightFoam: { type: 'color', value: '#ffffff' },
    darkFoam: { type: 'color', value: '#00368c' },
    foamDistance: { type: 'number', value: 1.5 },
    flowSpeed: { type: 'number', value: 0.01 },
    choppiness: { type: 'number', value: 0.01 },
    size: { type: 'number', value: 2 },
  },
};

const output = (x = 820, y = 90) => ({
  id: 'output',
  kind: 'output',
  label: 'Material output',
  position: { x, y },
  controls: {},
});

const uv = (x = 40, y = 50) => ({
  id: 'uv',
  kind: 'uv',
  label: 'Texture coordinates',
  position: { x, y },
  controls: {},
  modes: { output: 'vector' },
});

const time = (x = 220, y = 90) => ({
  id: 'time',
  kind: 'time',
  label: 'Time',
  position: { x, y },
  controls: {},
});

export const GRAPH_TEMPLATES = [
  {
    id: 'cartoon-water',
    name: 'Cartoon Water Simulator',
    description: 'Flowing toon water with foam bands and animated highlights.',
    graph: {
      version: 1,
      touched: true,
      nodes: [
        uv(20, 30),
        time(270, 80),
        waterNode,
        output(860, 80),
      ],
      connections: [
        { source: 'uv', sourceOutput: 'vector', target: 'water', targetInput: 'uv' },
        { source: 'time', sourceOutput: 'value', target: 'water', targetInput: 'time' },
        { source: 'water', sourceOutput: 'color', target: 'output', targetInput: 'color' },
      ],
    },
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
        {
          id: 'gradient',
          kind: 'gradient',
          label: 'Linear gradient',
          position: { x: 250, y: 50 },
          controls: { angle: { type: 'number', value: 25 } },
        },
        {
          id: 'ramp',
          kind: 'ramp',
          label: 'Color ramp',
          position: { x: 480, y: 50 },
          controls: {
            dark: { type: 'color', value: '#071b4f' },
            light: { type: 'color', value: '#6fe7ff' },
          },
        },
        output(760, 80),
      ],
      connections: [
        { source: 'uv', sourceOutput: 'vector', target: 'gradient', targetInput: 'uv' },
        { source: 'gradient', sourceOutput: 'value', target: 'ramp', targetInput: 'value' },
        { source: 'ramp', sourceOutput: 'color', target: 'output', targetInput: 'color' },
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
        {
          id: 'noise',
          kind: 'noise',
          label: 'Perlin noise',
          position: { x: 250, y: 30 },
          dimensions: 2,
          modes: { input: 'vector', output: 'vector' },
          controls: {
            scale: { type: 'number', value: 4 },
            detail: { type: 'number', value: 5 },
            dimensions: { type: 'number', value: 2 },
          },
        },
        {
          id: 'color',
          kind: 'vectorColor',
          label: 'Vector to color',
          position: { x: 520, y: 50 },
          modes: { input: 'vector' },
          controls: {},
        },
        output(760, 80),
      ],
      connections: [
        { source: 'uv', sourceOutput: 'vector', target: 'noise', targetInput: 'vector' },
        { source: 'noise', sourceOutput: 'vector', target: 'color', targetInput: 'vector' },
        { source: 'color', sourceOutput: 'color', target: 'output', targetInput: 'color' },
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
        {
          id: 'checker',
          kind: 'checker',
          label: 'Checker',
          position: { x: 250, y: 50 },
          controls: { scale: { type: 'number', value: 10 } },
        },
        {
          id: 'ramp',
          kind: 'ramp',
          label: 'Color ramp',
          position: { x: 480, y: 50 },
          controls: {
            dark: { type: 'color', value: '#00368c' },
            light: { type: 'color', value: '#d8fbff' },
          },
        },
        output(760, 80),
      ],
      connections: [
        { source: 'uv', sourceOutput: 'vector', target: 'checker', targetInput: 'uv' },
        { source: 'checker', sourceOutput: 'value', target: 'ramp', targetInput: 'value' },
        { source: 'ramp', sourceOutput: 'color', target: 'output', targetInput: 'color' },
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
        {
          id: 'noise',
          kind: 'noise',
          label: 'Perlin noise',
          position: { x: 390, y: 30 },
          dimensions: 2,
          modes: { input: 'vector', output: 'components' },
          controls: {
            scale: { type: 'number', value: 5 },
            detail: { type: 'number', value: 4 },
            dimensions: { type: 'number', value: 2 },
          },
        },
        {
          id: 'ramp',
          kind: 'ramp',
          label: 'Color ramp',
          position: { x: 620, y: 40 },
          controls: {
            dark: { type: 'color', value: '#2a0704' },
            light: { type: 'color', value: '#ff8a1f' },
          },
        },
        output(860, 70),
      ],
      connections: [
        { source: 'uv', sourceOutput: 'vector', target: 'noise', targetInput: 'vector' },
        { source: 'noise', sourceOutput: 'x', target: 'ramp', targetInput: 'value' },
        { source: 'ramp', sourceOutput: 'color', target: 'output', targetInput: 'color' },
      ],
    },
  },
];

export const TEMPLATE_BY_ID = Object.fromEntries(GRAPH_TEMPLATES.map((template) => [template.id, template]));
