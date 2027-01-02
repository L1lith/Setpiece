// Starter material graphs. Only generalized primitives and editable composite
// wrappers appear here; the task-shaped water pieces live in composites.js as
// ordinary subgraphs rather than hidden primitive node types.

const num = (value) => ({ type: 'number', value });
const color = (value) => ({ type: 'color', value });
const text = (value) => ({ type: 'text', value });
const choice = (value, options) => ({ type: 'choice', value, options });

const node = (id, kind, label, x, y, controls = {}, extra = {}) => ({
  id, kind, label, position: { x, y }, controls, ...extra,
});

const output = (x = 820, y = 90) => node('output', 'output', 'Material output', x, y);

const cameraImage = (x = 20, y = 70) => node('cameraImage', 'cameraImage', 'Camera image', x, y);

const cameraOutput = (x = 820, y = 90) => node('output', 'cameraOutput', 'Camera output', x, y);

const uv = (x = 20, y = 50) => node('uv', 'uv', 'Texture coordinates', x, y, {}, {
  modes: { output: 'vector' },
});

const time = (x = 20, y = 180) => node('time', 'time', 'Time', x, y);

const value = (id, label, x, y, initial) => node(id, 'value', label, x, y, {
  value: num(initial),
});

const property = (id, label, x, y, initial, name = label) => node(id, 'property', label, x, y, {
  name: text(name),
  value: num(initial),
});

const math = (id, label, x, y, operation, b = 0) => node(id, 'math', label, x, y, {
  op: choice(operation, [
    'add', 'subtract', 'multiply', 'divide', 'min', 'max', 'pow', 'mod',
    'sin', 'cos', 'abs', 'sqrt', 'floor', 'fract', 'clamp',
  ]),
  a: num(0),
  b: num(b),
});

const connection = (source, sourceOutput, target, targetInput) => ({
  source, sourceOutput, target, targetInput,
});

function waterPrimitiveGraph() {
  return {
    version: 2,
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
        scale: num(8),
        warp: num(0.5),
        phase: num(0),
        speed: num(0.25),
        driftX: num(0.006),
        driftY: num(0.003),
      }),
      node('veinEdge', 'voronoiEdges', 'Dark veins', 1140, 200, {
        scale: num(4),
      }),
      node('waterColor', 'color', 'Water color', 1140, 340, {
        color: color('#0093ff'),
      }),
      node('foamColor', 'color', 'Light foam', 1140, 500, {
        color: color('#ffffff'),
      }),
      node('darkColor', 'color', 'Dark foam', 1140, 660, {
        color: color('#00368c'),
      }),
      node('mix1', 'mixColor', 'Water + dark veins', 1420, 200, {
        factor: num(0.5),
      }),
      node('mix2', 'mixColor', 'Foam on top', 1420, 500, {
        factor: num(0.5),
      }),
      output(1700, 350),
      property('foamSpeed', 'Foam speed', 1140, 1400, 1),
      property('waveHeight', 'Wave height', 1140, 1260, 20),
      property('foamResolution', 'Foam resolution', 1140, 1120, 256),
      property('waveSpeed', 'Wave speed', 860, 960, 0.18),
      property('foamScale', 'Foam scale', 1140, 980, 12),
      property('waveScale', 'Wave scale', 860, 820, 3.0),
      property('opacity', 'Water opacity', 1700, 620, 0.6),
      // Task-shaped wave motion is now an editable composite built from
      // general scalar/vector math primitives.
      node('wave', 'composite', 'Surface Wave', 860, 600, {}, {
        compositeId: 'surface-wave',
      }),
      // Wave height is authored in scene units (100-unit primitive = 1.0), so
      // scale it into the composite's normalized amplitude.
      math('waveHeightScale', 'Wave height / 100', 1140, 1320, 'multiply', 0.003),
      math('alphaBoost', 'Opacity boost', 1140, 760, 'multiply', 2),
      math('alphaFoam', 'Foam opacity', 1420, 900, 'multiply'),
      math('alphaMask', 'Foam alpha', 1420, 780, 'max'),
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
      connection('waveHeight', 'value', 'waveHeightScale', 'a'),
      connection('waveHeightScale', 'value', 'wave', 'amplitude'),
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
      connection('wave', 'offset', 'output', 'offset'),
    ],
  };
}

export const GRAPH_TEMPLATES = [
  {
    id: 'cartoon-water',
    name: 'Cartoon Water Simulator',
    description: 'Flowing Voronoi water with white foam borders, dark veins and an editable Surface Wave composite for displacement.',
    graph: waterPrimitiveGraph(),
  },
  {
    id: 'principled-surface',
    name: 'Principled Surface',
    description: 'Principled BSDF fed by mapped noise colour, bump normal, Fresnel specular and a physical surface response.',
    graph: {
      version: 2,
      touched: true,
      nodes: [
        node('tc', 'textureCoordinate', 'Texture Coordinate', 20, 60),
        node('map', 'mapping', 'Mapping', 220, 50, {
          locationX: num(0), locationY: num(0), locationZ: num(0),
          rotationX: num(0), rotationY: num(0), rotationZ: num(20),
          scaleX: num(2), scaleY: num(2), scaleZ: num(1),
        }),
        node('noise', 'noise', 'Perlin noise', 450, 40, {
          scale: num(5), detail: num(4), dimensions: num(2),
        }, { dimensions: 2, modes: { input: 'vector', output: 'x' } }),
        node('ramp', 'ramp', 'Color ramp', 680, 30, {
          dark: color('#1c2a4a'), light: color('#e8b06f'),
        }),
        node('split', 'split', 'Split vector', 450, 310, {}, {
          modes: { input: 'vector', output: 'components' },
        }),
        node('geom', 'geometry', 'Geometry', 220, 380),
        node('bump', 'bump', 'Bump', 720, 280, {
          strength: num(0.35), distance: num(1),
        }),
        node('fresnel', 'fresnel', 'Fresnel', 720, 470, { ior: num(1.5) }),
        node('p', 'principledBsdf', 'Principled BSDF', 980, 70, {
          color: color('#d8c2a8'), metallic: num(0.15), roughness: num(0.35),
          ior: num(1.5), alpha: num(1), emission: color('#000000'),
          emissionStrength: num(1), specular: num(0.5), coat: num(0.1),
          coatRoughness: num(0.03), sheen: num(0.1), sheenRoughness: num(0.5),
          sheenTint: color('#ffffff'), transmission: num(0),
        }),
        output(1290, 130),
      ],
      connections: [
        connection('tc', 'generated', 'map', 'vector'),
        connection('map', 'vector', 'noise', 'vector'),
        connection('map', 'vector', 'split', 'vector'),
        connection('noise', 'x', 'ramp', 'value'),
        connection('ramp', 'color', 'p', 'color'),
        connection('split', 'x', 'bump', 'height'),
        connection('geom', 'normal', 'bump', 'normal'),
        connection('bump', 'normal', 'p', 'normal'),
        connection('fresnel', 'factor', 'p', 'specular'),
        connection('p', 'shader', 'output', 'color'),
      ],
    },
  },
  {
    id: 'toon-gradient',
    name: 'Toon Gradient',
    description: 'Banded gradient driven by texture coordinates.',
    graph: {
      version: 2,
      touched: true,
      nodes: [
        uv(20, 70),
        node('gradient', 'gradient', 'Linear gradient', 250, 50, { angle: num(25) }),
        node('ramp', 'ramp', 'Color ramp', 480, 50, {
          dark: color('#071b4f'), light: color('#6fe7ff'),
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
      version: 2,
      touched: true,
      nodes: [
        uv(20, 50),
        node('noise', 'noise', 'Perlin noise', 250, 30, {
          scale: num(4), detail: num(5), dimensions: num(2),
        }, { dimensions: 2, modes: { input: 'vector', output: 'vector' } }),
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
    description: 'Hard-edged checker pattern pushed through a foam palette.',
    graph: {
      version: 2,
      touched: true,
      nodes: [
        uv(20, 50),
        node('checker', 'checker', 'Checker', 250, 50, { scale: num(10) }),
        node('ramp', 'ramp', 'Color ramp', 480, 50, {
          dark: color('#00368c'), light: color('#d8fbff'),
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
    description: 'Animated contour bands with a hot-to-dark palette and emissive glow.',
    graph: {
      version: 2,
      touched: true,
      nodes: [
        uv(20, 50),
        time(210, 170),
        node('noise', 'noise', 'Perlin noise', 390, 30, {
          scale: num(5), detail: num(4), dimensions: num(2),
        }, { dimensions: 2, modes: { input: 'vector', output: 'components' } }),
        node('ramp', 'ramp', 'Color ramp', 620, 40, {
          dark: color('#2a0704'), light: color('#ff8a1f'),
        }),
        output(900, 100),
      ],
      connections: [
        connection('uv', 'vector', 'noise', 'vector'),
        connection('noise', 'x', 'ramp', 'value'),
        connection('ramp', 'color', 'output', 'color'),
        connection('ramp', 'color', 'output', 'emission'),
      ],
    },
  },
  {
    id: 'env-glow',
    name: 'Environment Glow',
    description: 'Samples the world HDRI through an Environment node and turns it into an emissive surface.',
    graph: {
      version: 2,
      touched: true,
      nodes: [
        node('normal', 'normal', 'Surface normal', 20, 80),
        node('env', 'environment', 'Environment (HDRI)', 250, 60),
        node('brightness', 'brightness', 'Emission gain', 480, 180, {
          amount: num(2), contrast: num(1),
        }),
        output(780, 110),
      ],
      connections: [
        connection('normal', 'vector', 'env', 'direction'),
        connection('env', 'irradiance', 'brightness', 'color'),
        connection('brightness', 'color', 'output', 'color'),
        connection('brightness', 'color', 'output', 'emission'),
      ],
    },
  },
  {
    id: 'camera-film-grain',
    kind: 'camera',
    name: 'Film Grain',
    description: 'Overlays screen-space film grain on the camera image while preserving alpha.',
    graph: {
      version: 2,
      touched: true,
      nodes: [
        cameraImage(20, 80),
        uv(20, 250),
        node('grain', 'noise', 'Film grain', 300, 60, {
          scale: num(420), detail: num(2), dimensions: num(2),
        }, { dimensions: 2, modes: { input: 'vector', output: 'components' } }),
        node('grainTone', 'ramp', 'Grain tone', 560, 60, {
          dark: color('#000000'), light: color('#ffffff'),
        }),
        value('grainAmount', 'Grain amount', 560, 260, 0.18),
        node('mix', 'mixColor', 'Grain over image', 840, 120, {
          factor: num(0.18),
        }),
        cameraOutput(1120, 120),
      ],
      connections: [
        connection('uv', 'vector', 'grain', 'vector'),
        connection('grain', 'x', 'grainTone', 'value'),
        connection('grainAmount', 'value', 'mix', 'factor'),
        connection('cameraImage', 'color', 'mix', 'a'),
        connection('grainTone', 'color', 'mix', 'b'),
        connection('mix', 'color', 'output', 'color'),
        connection('cameraImage', 'alpha', 'output', 'alpha'),
      ],
    },
  },
  {
    id: 'camera-color-grade',
    kind: 'camera',
    name: 'Color Grade',
    description: 'Contrast, brightness and desaturation applied to the rendered camera image.',
    graph: {
      version: 2,
      touched: true,
      nodes: [
        cameraImage(20, 80),
        node('grade', 'brightness', 'Brightness / contrast', 300, 60, {
          amount: num(1.08), contrast: num(1.12),
        }),
        node('tone', 'hueSat', 'Hue / saturation', 580, 60, {
          hue: num(0), saturation: num(0.82), value: num(1),
        }),
        cameraOutput(880, 100),
      ],
      connections: [
        connection('cameraImage', 'color', 'grade', 'color'),
        connection('grade', 'color', 'tone', 'color'),
        connection('tone', 'color', 'output', 'color'),
        connection('cameraImage', 'alpha', 'output', 'alpha'),
      ],
    },
  },
  {
    id: 'camera-invert',
    kind: 'camera',
    name: 'Invert',
    description: 'Inverts the rendered camera image, leaving alpha untouched.',
    graph: {
      version: 2,
      touched: true,
      nodes: [
        cameraImage(20, 80),
        node('invert', 'invert', 'Invert', 320, 70, {}),
        cameraOutput(620, 100),
      ],
      connections: [
        connection('cameraImage', 'color', 'invert', 'color'),
        connection('invert', 'color', 'output', 'color'),
        connection('cameraImage', 'alpha', 'output', 'alpha'),
      ],
    },
  },
];

export const TEMPLATE_BY_ID = Object.fromEntries(GRAPH_TEMPLATES.map((template) => [template.id, template]));
