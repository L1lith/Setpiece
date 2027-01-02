#!/usr/bin/env node
// Principled BSDF and accompanying shader/utility graph nodes.
//
// Pure section exercises node metadata, CPU evaluation, GLSL compilation and
// template/normalization persistence. Browser section verifies the Add menu,
// shader-socket wiring into Material output Surface, live preview compilation
// and CPU/GPU preview parity for every new closure and utility node.

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  NODE_BY_KIND,
  isShaderNodeKind,
  normalizeGraphDoc,
} from '../app/graph/nodes.js';
import {
  evaluateGraphSample,
  graphFromDocument,
} from '../app/graph/evaluate.js';
import {
  compileGraphOutputs,
  compileGraphShader,
} from '../app/graph/compile-glsl.js';
import { GRAPH_TEMPLATES } from '../app/graph/templates.js';
import { prepareLighting } from '../engine/src/lighting.js';
import { startWorkspaceServer, launchWebGLBrowser } from './gpu-harness.mjs';

const OUT = 'out/shader-nodes-check';
mkdirSync(OUT, { recursive: true });
const failures = [];
const errors = [];
let checks = 0;
const check = (condition, message) => {
  checks += 1;
  if (!condition) failures.push(message);
  else console.log(`  ok   ${message}`);
};
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const close = (a, b, tolerance = 1e-6) => Math.abs(Number(a) - Number(b)) <= tolerance;
const num = (value) => ({ type: 'number', value });
const col = (value) => ({ type: 'color', value });
const node = (id, kind, controls = {}) => ({
  id, kind, label: NODE_BY_KIND[kind]?.label || kind, position: { x: 0, y: 0 }, controls,
});
const edge = (source, sourceOutput, target, targetInput) => ({ source, sourceOutput, target, targetInput });
const docOf = (nodes, connections) => ({ version: 2, nodes, connections });
const output = () => node('out', 'output', {});

// --- Catalogue -------------------------------------------------------------
const shaderKinds = [
  'principledBsdf', 'diffuseBsdf', 'glossyBsdf', 'glassBsdf', 'translucentBsdf',
  'transparentBsdf', 'emissionShader', 'mixShader', 'addShader',
];
const utilityKinds = [
  'fresnel', 'layerWeight', 'geometry', 'textureCoordinate', 'mapping',
  'bump', 'normalMap', 'blackbody',
];
const newKinds = [...shaderKinds, ...utilityKinds];
check(newKinds.every((kind) => NODE_BY_KIND[kind] && !NODE_BY_KIND[kind].hidden),
  `all ${newKinds.length} shader and accompanying node kinds are exposed in the catalogue`);
check(shaderKinds.every((kind) => isShaderNodeKind(kind)
  && NODE_BY_KIND[kind].outputs?.some((entry) => entry[2] === 'shader')),
`all ${shaderKinds.length} shader closures emit a shader socket`);
check(utilityKinds.every((kind) => NODE_BY_KIND[kind].materialOnly === true),
  'shader utility nodes are marked material-only for the camera palette');
const principled = NODE_BY_KIND.principledBsdf;
const princInputs = principled.inputs.map((entry) => entry[0]);
check(['color', 'metallic', 'roughness', 'ior', 'alpha', 'normal', 'emission',
  'emissionStrength', 'specular', 'coat', 'coatRoughness', 'sheen', 'sheenRoughness',
  'sheenTint', 'transmission'].every((key) => princInputs.includes(key)
  && (key === 'normal' ? !principled.controls[key] : Boolean(principled.controls[key]))),
`Principled BSDF exposes ${principled.inputs.length} sockets and edits all ${Object.keys(principled.controls).length} scalar/colour controls`);

// --- CPU shader closure evaluation ----------------------------------------
const lighting = prepareLighting({
  lighting: {
    enabled: true, exposure: 1, ambientColor: '#ffffff', ambientIntensity: 0.15,
    lights: [
      { kind: 'directional', color: '#ffffff', intensity: 1, direction: [0.25, 0.45, 0.86] },
      { kind: 'point', color: '#ffddaa', intensity: 1.2, position: [80, 120, 150], range: 500 },
    ],
  },
}, null, {});
const frame = {
  time: 0,
  lighting,
  surfaceMatrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
  surfaceSize: [100, 100],
  cameraPos: [50, 50, 100],
  surface: { worldPos: [50, 50, 0], normal: [0, 0, 1], viewDir: [0, 0, 1] },
};

const principledControls = {
  color: col('#cc8844'), metallic: num(0.4), roughness: num(0.4), ior: num(1.8),
  alpha: num(0.9), emission: col('#ff4400'), emissionStrength: num(2.5),
  specular: num(0.8), coat: num(0.5), coatRoughness: num(0.1),
  sheen: num(0.4), sheenRoughness: num(0.5), sheenTint: col('#80ccff'),
  transmission: num(0.2),
};
const principledGraph = graphFromDocument(docOf(
  [node('p', 'principledBsdf', principledControls), output()],
  [edge('p', 'shader', 'out', 'color')],
));
const principledSample = evaluateGraphSample(principledGraph, 0.5, 0.5, frame);
check(principledSample.color === '#cc8844' && close(principledSample.metallic, 0.4)
  && close(principledSample.roughness, 0.4 * 0.775 + 0.1 * 0.5 * 0.45)
  && close(principledSample.alpha, 0.9 * (1 - 0.2 * 0.65)),
`Principled BSDF maps base colour, metallic, coat-blended roughness and transmission alpha (${JSON.stringify({ color: principledSample.color, roughness: principledSample.roughness, alpha: principledSample.alpha })})`);
const compiledPrincipled = compileGraphOutputs(principledGraph);
const principledShader = compileGraphShader(principledGraph, {});
check(principledShader?.includes('surfaceLightingSpec')
  && principledShader.includes('specularFromIor')
  && principledShader.includes('emissionStrength')
  && compiledPrincipled.emissionStrength === 'max(2.500000, 0.0)',
`Principled BSDF compiles to the specular/emission-strength surface lighting path (${compiledPrincipled.emissionStrength})`);

const closureExpectations = {
  diffuseBsdf: { metallic: 0, roughness: 0.4, alpha: 1, color: '#cc8844' },
  glossyBsdf: { metallic: 0.35, roughness: 0.4, alpha: 1 },
  glassBsdf: { roughness: 0.4, alpha: 1 - 0.65 },
  translucentBsdf: { roughness: 1, alpha: 1 },
  transparentBsdf: { alpha: 0, roughness: 1 },
  emissionShader: { color: '#000000', alpha: 1 },
};
for (const [kind, expected] of Object.entries(closureExpectations)) {
  const graph = graphFromDocument(docOf(
    [node('root', kind, principledControls), output()],
    [edge('root', 'shader', 'out', 'color')],
  ));
  const sample = evaluateGraphSample(graph, 0.5, 0.5, frame);
  const ok = Object.entries(expected).every(([key, value]) => (
    typeof value === 'number' ? close(sample[key], value, 1e-6) : sample[key] === value
  ));
  check(ok, `${NODE_BY_KIND[kind].label} evaluates its closure mapping (${JSON.stringify(sample)})`);
}

const mixGraph = graphFromDocument(docOf([
  node('p', 'diffuseBsdf', { color: col('#cc8844'), roughness: num(0.4) }),
  node('e', 'emissionShader', { color: col('#2244ff'), strength: num(2) }),
  node('m', 'mixShader', { factor: num(0.25) }),
  output(),
], [
  edge('p', 'shader', 'm', 'shaderA'),
  edge('e', 'shader', 'm', 'shaderB'),
  edge('m', 'shader', 'out', 'color'),
]));
const mixed = evaluateGraphSample(mixGraph, 0.5, 0.5, frame);
const mixHex = (left, right, t) => `#${left.map((value, index) => (
  Math.round(value + (right[index] - value) * t).toString(16).padStart(2, '0')
)).join('')}`;
const mixedBase = mixHex([0xcc, 0x88, 0x44], [0x00, 0x00, 0x00], 0.25);
const mixedEmission = mixHex([0x00, 0x00, 0x00], [0x22, 0x44, 0xff], 0.25);
check(mixed.color === mixedBase && mixed.emission === mixedEmission
  && close(mixed.roughness, 0.4 * 0.75 + 0.5 * 0.25),
`Mix Shader blends diffuse base colour, emission and roughness by Factor (${mixed.color}, emission ${mixed.emission}, roughness ${mixed.roughness})`);

const addGraph = graphFromDocument(docOf([
  node('p', 'diffuseBsdf', { color: col('#804020'), roughness: num(0.5) }),
  node('e', 'emissionShader', { color: col('#204080'), strength: num(1) }),
  node('a', 'addShader', {}),
  output(),
], [
  edge('p', 'shader', 'a', 'shaderA'),
  edge('e', 'shader', 'a', 'shaderB'),
  edge('a', 'shader', 'out', 'color'),
]));
const added = evaluateGraphSample(addGraph, 0.5, 0.5, frame);
check(added.color === '#804020' && added.emission === '#204080' && close(added.alpha, 1),
  `Add Shader combines diffuse base colour with emission closure (${added.color}, emission ${added.emission})`);

// --- CPU accompanying utility nodes ---------------------------------------
const fresnelGraph2 = graphFromDocument(docOf([
  node('f', 'fresnel', { ior: num(1.5) }),
  node('o', 'output', {}),
], [edge('f', 'factor', 'o', 'alpha')]));
const fresnelAlphaHead = evaluateGraphSample(fresnelGraph2, 0.5, 0.5, { ...frame, cameraPos: [50, 50, 100] }).alpha;
const fresnelAlphaGraze = evaluateGraphSample(fresnelGraph2, 0.5, 0.5, { ...frame, cameraPos: [150, 50, 0] }).alpha;
check(close(fresnelAlphaHead, 0.04, 1e-4)
  && close(fresnelAlphaGraze, 1, 1e-4),
`Fresnel returns F0 head-on (${fresnelAlphaHead.toFixed(4)}) and 1 at grazing incidence (${fresnelAlphaGraze.toFixed(4)})`);

const layerGraph = graphFromDocument(docOf([
  node('l', 'layerWeight', { blend: num(0.5) }),
  node('o', 'output', {}),
], [
  edge('l', 'facing', 'o', 'alpha'),
]));
const facingHead = evaluateGraphSample(layerGraph, 0.5, 0.5, frame).alpha;
const facingGrazing = evaluateGraphSample(layerGraph, 0.5, 0.5, { ...frame, cameraPos: [150, 50, 0] }).alpha;
check(close(facingHead, 0, 1e-6) && close(facingGrazing, 1, 1e-6),
  `Layer Weight Facing runs 0 head-on to 1 grazing (${facingHead.toFixed(3)} / ${facingGrazing.toFixed(3)})`);

const geometryAlpha = (outputKey, options = frame) => evaluateGraphSample(graphFromDocument(docOf([
  node('g', 'geometry', {}), node('o', 'output', {}),
], [edge('g', outputKey, 'o', 'alpha')])), 0.25, 0.5, options).alpha;
const geometryVector = (outputKey, options = frame) => evaluateGraphSample(graphFromDocument(docOf([
  node('g', 'geometry', {}), node('o', 'output', {}),
], [edge('g', outputKey, 'o', 'offset')])), 0.25, 0.5, options).offset;
const geomPos = geometryVector('position', {
  ...frame,
  surfaceMatrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 10, 20, 0, 1],
});
const geomBack = geometryAlpha('backfacing', { ...frame, cameraPos: [50, 50, -100] });
const geomRandom = geometryAlpha('random');
check(close(geomPos[0], 35, 1e-6) && close(geomPos[1], 70, 1e-6)
  && close(geomBack, 1, 1e-6) && geomRandom >= 0 && geomRandom <= 1,
`Geometry reports transformed position (${geomPos.slice(0, 2).map((v) => v.toFixed(1)).join(', ')}), backfacing and random`);

const texObject = geometryVector('object');
check(close(texObject[0], 25, 1e-6) && close(texObject[1], 50, 1e-6),
  `Texture Coordinate Object uses surface size (${texObject.slice(0, 2).join(', ')})`);

const mappingGraph = graphFromDocument(docOf([
  node('v', 'vector', { x: num(1), y: num(2), z: num(0) }),
  node('m', 'mapping', {
    locationX: num(10), locationY: num(0), locationZ: num(0),
    rotationX: num(0), rotationY: num(0), rotationZ: num(90),
    scaleX: num(2), scaleY: num(3), scaleZ: num(1),
  }),
  node('o', 'output', {}),
], [edge('v', 'vector', 'm', 'vector'), edge('m', 'vector', 'o', 'offset')]));
const mapped = evaluateGraphSample(mappingGraph, 0.5, 0.5, frame).offset;
check(close(mapped[0], 4, 1e-5) && close(mapped[1], 2, 1e-5) && close(mapped[2], 0, 1e-5),
  `Mapping applies scale, XYZ rotation and location (${mapped.map((v) => v.toFixed(2)).join(', ')})`);

const normalMapBase = evaluateGraphSample(graphFromDocument(docOf([
  node('n', 'normalMap', { color: col('#8080ff'), strength: num(1) }),
  node('p', 'principledBsdf', {}), output(),
], [edge('n', 'normal', 'p', 'normal'), edge('p', 'shader', 'out', 'color')])), 0.5, 0.5, frame).normal;
const normalMapX = evaluateGraphSample(graphFromDocument(docOf([
  node('n', 'normalMap', { color: col('#ff8080'), strength: num(1) }),
  node('p', 'principledBsdf', {}), output(),
], [edge('n', 'normal', 'p', 'normal'), edge('p', 'shader', 'out', 'color')])), 0.5, 0.5, frame).normal;
check(close(normalMapBase[2], 1, 2e-4)
  && close(normalMapX[0], 1, 0.02) && close(normalMapX[2], 0, 0.02),
`Normal Map decodes tangent-space colours (${normalMapBase.map((v) => v.toFixed(2))} -> ${normalMapX.map((v) => v.toFixed(2))})`);

const blackbodyGraph = (temperature) => graphFromDocument(docOf([
  node('b', 'blackbody', { temperature: num(temperature) }),
  node('p', 'principledBsdf', {}), output(),
], [edge('b', 'color', 'p', 'color'), edge('p', 'shader', 'out', 'color')]));
const bbWarm = evaluateGraphSample(blackbodyGraph(2000), 0.5, 0.5, frame).color;
const bbCool = evaluateGraphSample(blackbodyGraph(9000), 0.5, 0.5, frame).color;
const bbRgb = (hex) => [1, 3, 5].map((index) => parseInt(hex.slice(index, index + 2), 16));
check(bbRgb(bbWarm)[0] > bbRgb(bbWarm)[2] + 80 && bbRgb(bbCool)[2] > bbRgb(bbCool)[0],
  `Blackbody shifts from warm 2000 K (${bbWarm}) to cool 9000 K (${bbCool})`);

const bumpGraph = graphFromDocument(docOf([
  node('uv', 'uv', {}),
  node('noise', 'noise', { scale: num(6), detail: num(3), dimensions: num(2) }),
  node('b', 'bump', { strength: num(0.5), distance: num(1) }),
  node('p', 'principledBsdf', {}), output(),
], [
  edge('uv', 'vector', 'noise', 'vector'),
  edge('noise', 'x', 'b', 'height'),
  edge('b', 'normal', 'p', 'normal'),
  edge('p', 'shader', 'out', 'color'),
]));
// dimensions/modes must match the normalized noise definition; rebuild with explicit extra.
bumpGraph.nodes.get('noise').modes = { input: 'vector', output: 'components' };
bumpGraph.nodes.get('noise').dimensions = 2;
const bumpNormal = evaluateGraphSample(bumpGraph, 0.35, 0.62, frame).normal;
const bumpLength = Math.hypot(...bumpNormal);
check(Array.isArray(bumpNormal) && bumpLength > 0.999 && bumpLength < 1.001
  && (Math.abs(bumpNormal[0]) > 1e-4 || Math.abs(bumpNormal[1]) > 1e-4),
`Bump perturbs the surface normal from a noise height field (${bumpNormal.map((v) => v.toFixed(3)).join(', ')})`);

// --- GLSL compiler ---------------------------------------------------------
const template = GRAPH_TEMPLATES.find((entry) => entry.id === 'principled-surface');
check(Boolean(template) && template.graph.nodes.some((entry) => entry.kind === 'principledBsdf')
  && template.graph.nodes.some((entry) => entry.kind === 'bump')
  && template.graph.nodes.some((entry) => entry.kind === 'fresnel'),
'Principled Surface template wires Principled BSDF with bump, Fresnel and mapping');
const templateGraph = graphFromDocument(template.graph);
const templateShader = compileGraphShader(templateGraph, {});
check(templateShader
  && templateShader.includes('surfaceLightingSpec')
  && templateShader.includes('bumpNormalFromUV')
  && templateShader.includes('mappingVector')
  && templateShader.includes('fresnelFactor'),
`Principled template compiles to a WebGL2 shader (${templateShader?.length || 0} chars)`);
const normalizedRoundTrip = normalizeGraphDoc(JSON.parse(JSON.stringify(template.graph)));
check(normalizedRoundTrip.nodes.some((entry) => entry.kind === 'principledBsdf')
  && normalizedRoundTrip.connections.some((entry) => entry.sourceOutput === 'shader'
    && entry.targetInput === 'color'),
'Principled graph survives graph-document normalization and round-trip');

// Legacy graphs keep the old default lighting parameters.
const legacyGraph = graphFromDocument(docOf([
  node('v', 'value', { value: num(0.25) }), output(),
], [edge('v', 'value', 'out', 'color')]));
const legacyCompiled = compileGraphOutputs(legacyGraph);
check(legacyCompiled.specular === '0.5' && legacyCompiled.sheen === '0.0',
  'legacy material graphs keep the default specular/sheen constants');

// --- Browser editor, palette, preview and CPU/GPU parity -------------------
const server = await startWorkspaceServer();
const browser = await launchWebGLBrowser();
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 800 });
  page.on('pageerror', (error) => errors.push(String(error?.stack || error)));
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
  await page.evaluateOnNewDocument(() => {
    Object.defineProperty(navigator, 'webdriver', { get: () => false });
    window.__SETPIECE_HEADLESS__ = true;
  });
  await page.goto(`${server.url}/app/scene.html`, { waitUntil: 'load', timeout: 30_000 });
  await page.waitForFunction('window.__scene3d && window.__scene3d.measure().objects.length > 0', { timeout: 30_000 });
  await wait(350);

  const palette = await page.evaluate(async () => {
    const ed = window.__scene3d;
    const plane = ed.addPlane();
    ed.setTransform(plane.id, { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] });
    ed.select(plane.id);
    document.getElementById('workbench-graph').click();
    let graph = null;
    for (let attempt = 0; attempt < 60 && !graph; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      graph = ed.graph();
    }
    const addButton = [...document.querySelectorAll('.graph-actions button')]
      .find((button) => button.textContent.includes('Add') || button.textContent.includes('+ Node'));
    addButton?.click();
    await new Promise((resolve) => setTimeout(resolve, 80));
    const materialMenu = [...document.querySelectorAll('.node-menu:not(.template-menu) button')]
      .map((button) => button.textContent);
    addButton?.click();
    const templateButton = [...document.querySelectorAll('.graph-actions button')]
      .find((button) => button.textContent.includes('Templates'));
    templateButton?.click();
    await new Promise((resolve) => setTimeout(resolve, 80));
    const materialTemplates = [...document.querySelectorAll('.template-menu button')]
      .map((button) => button.textContent);
    templateButton?.click();
    // Camera palette: shader/utility material-only nodes disappear.
    ed.select('camera');
    await new Promise((resolve) => setTimeout(resolve, 300));
    const cameraAdd = [...document.querySelectorAll('.graph-actions button')]
      .find((button) => button.textContent.includes('Add') || button.textContent.includes('+ Node'));
    cameraAdd?.click();
    await new Promise((resolve) => setTimeout(resolve, 80));
    const cameraMenu = [...document.querySelectorAll('.node-menu:not(.template-menu) button')]
      .map((button) => button.textContent);
    cameraAdd?.click();
    ed.select(plane.id);
    await new Promise((resolve) => setTimeout(resolve, 250));
    return { planeId: plane.id, materialMenu, materialTemplates, cameraMenu };
  });
  const expectedLabels = [
    'Principled BSDF', 'Diffuse BSDF', 'Glossy BSDF', 'Glass BSDF', 'Translucent BSDF',
    'Transparent BSDF', 'Emission', 'Mix Shader', 'Add Shader', 'Fresnel', 'Layer Weight',
    'Geometry', 'Texture Coordinate', 'Mapping', 'Bump', 'Normal Map', 'Blackbody',
  ];
  check(expectedLabels.every((label) => palette.materialMenu.includes(label)),
    `material Add menu lists all ${expectedLabels.length} new nodes`);
  check(palette.materialTemplates.includes('Principled Surface')
    && !palette.cameraMenu.includes('Principled BSDF')
    && !palette.cameraMenu.includes('Fresnel')
    && !palette.cameraMenu.includes('Mapping')
    && palette.cameraMenu.includes('Camera image')
    && palette.cameraMenu.includes('Camera output'),
  'Principled template appears in material templates and camera palette hides material-only nodes');

  const browserResult = await page.evaluate(async (planeId) => {
    const ed = window.__scene3d;
    const graph = ed.graph();
    const principledNode = await graph.addNode('principledBsdf');
    const outputNode = graph.editor.getNodes().find((entry) => entry.kind === 'output');
    const connected = await graph.connect(principledNode.id, 'shader', outputNode.id, 'color');
    await new Promise((resolve) => setTimeout(resolve, 650));
    const preview = document.querySelector('.graph-preview');
    const previewContext = preview.getContext('2d');
    const previewPixels = previewContext.getImageData(0, 0, preview.width, preview.height).data;
    let opaque = 0;
    for (let index = 0; index < previewPixels.length; index += 4) {
      if (previewPixels[index + 3] > 0) opaque += 1;
    }
    const serialized = graph.serialize();
    const connection = serialized.connections.find((entry) => entry.source === principledNode.id
      && entry.target === outputNode.id);
    // Apply the full Principled template and confirm the object material and
    // graph serialization both pick up the shader closure nodes.
    const applied = await graph.applyTemplate('principled-surface');
    await new Promise((resolve) => setTimeout(resolve, 700));
    const templateDoc = graph.serialize();
    const material = ed.measure().objects.find((entry) => entry.id === planeId)?.material;
    const previewAgain = document.querySelector('.graph-preview').getContext('2d')
      .getImageData(0, 0, preview.width, preview.height).data;
    let opaqueAgain = 0;
    for (let index = 0; index < previewAgain.length; index += 4) {
      if (previewAgain[index + 3] > 0) opaqueAgain += 1;
    }
    return {
      connected,
      sourceOutput: connection?.sourceOutput,
      targetInput: connection?.targetInput,
      opaque,
      applied,
      templateKinds: templateDoc.nodes.map((entry) => entry.kind),
      material,
      opaqueAgain,
    };
  }, palette.planeId);
  check(browserResult.connected && browserResult.sourceOutput === 'shader'
    && browserResult.targetInput === 'color' && browserResult.opaque > 1000,
  `Principled BSDF connects to Material output Surface and renders its preview (${browserResult.opaque} px)`);
  check(browserResult.applied
    && ['principledBsdf', 'bump', 'fresnel', 'mapping', 'geometry', 'textureCoordinate']
      .every((kind) => browserResult.templateKinds.includes(kind))
    && browserResult.material === true && browserResult.opaqueAgain > 1000,
  `Principled Surface template renders live on the selected object (${browserResult.opaqueAgain} px)`);
  await page.screenshot({ path: join(OUT, 'principled-graph.png'), timeout: 30_000 });

  const parity = await page.evaluate(async () => {
    const ev = await import('/app/graph/evaluate.js');
    const cg = await import('/app/graph/compile-glsl.js');
    const lt = await import('/engine/src/lighting.js');
    const lighting = lt.prepareLighting({
      lighting: {
        enabled: true, exposure: 1, ambientColor: '#ffffff', ambientIntensity: 0.15,
        lights: [
          { kind: 'directional', color: '#ffffff', intensity: 1, direction: [0.25, 0.45, 0.86] },
          { kind: 'point', color: '#ffddaa', intensity: 1.2, position: [80, 120, 150], range: 500 },
        ],
      },
    }, null, {});
    const frame = {
      time: 0, lighting,
      surfaceMatrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
      surfaceSize: [100, 100], cameraPos: [0, 0, 300],
      surface: { worldPos: [50, 50, 0], normal: [0, 0, 1], viewDir: [0, 0, 1] },
      world: null, environment: null,
    };
    const num = (value) => ({ type: 'number', value });
    const col = (value) => ({ type: 'color', value });
    const controls = {
      color: col('#cc8844'), metallic: num(0.4), roughness: num(0.2), ior: num(1.8),
      alpha: num(0.9), emission: col('#ff4400'), emissionStrength: num(2.5),
      specular: num(0.8), coat: num(0.6), coatRoughness: num(0.05),
      sheen: num(0.5), sheenRoughness: num(0.5), sheenTint: col('#80ffff'),
      transmission: num(0.2),
    };
    const out = { id: 'o', kind: 'output', label: 'Material output', position: { x: 800, y: 0 }, controls: {} };
    const docs = {
      principled: {
        version: 2,
        nodes: [
          { id: 'p', kind: 'principledBsdf', label: 'Principled BSDF', position: { x: 0, y: 0 }, controls },
          out,
        ],
        connections: [{ source: 'p', sourceOutput: 'shader', target: 'o', targetInput: 'color' }],
      },
      mix: {
        version: 2,
        nodes: [
          { id: 'p', kind: 'principledBsdf', label: 'Principled BSDF', position: { x: 0, y: 0 }, controls },
          { id: 'e', kind: 'emissionShader', label: 'Emission', position: { x: 0, y: 100 }, controls: { color: col('#22aaff'), strength: num(1.5) } },
          { id: 'm', kind: 'mixShader', label: 'Mix Shader', position: { x: 200, y: 0 }, controls: { factor: num(0.3) } },
          out,
        ],
        connections: [
          { source: 'p', sourceOutput: 'shader', target: 'm', targetInput: 'shaderA' },
          { source: 'e', sourceOutput: 'shader', target: 'm', targetInput: 'shaderB' },
          { source: 'm', sourceOutput: 'shader', target: 'o', targetInput: 'color' },
        ],
      },
      glass: {
        version: 2,
        nodes: [
          { id: 'p', kind: 'glassBsdf', label: 'Glass BSDF', position: { x: 0, y: 0 }, controls: { color: col('#ffffff'), roughness: num(0.1), ior: num(1.45) } },
          out,
        ],
        connections: [{ source: 'p', sourceOutput: 'shader', target: 'o', targetInput: 'color' }],
      },
      utility: {
        version: 2,
        nodes: [
          { id: 'tc', kind: 'textureCoordinate', label: 'Texture Coordinate', position: { x: 0, y: 0 }, controls: {} },
          { id: 'map', kind: 'mapping', label: 'Mapping', position: { x: 100, y: 0 }, controls: { locationX: num(0.1), locationY: num(0.05), locationZ: num(0), rotationX: num(15), rotationY: num(10), rotationZ: num(30), scaleX: num(2), scaleY: num(1.5), scaleZ: num(1) } },
          { id: 'split', kind: 'split', label: 'Split', position: { x: 220, y: 80 }, controls: {}, modes: { input: 'vector', output: 'components' } },
          { id: 'geom', kind: 'geometry', label: 'Geometry', position: { x: 0, y: 140 }, controls: {} },
          { id: 'lw', kind: 'layerWeight', label: 'Layer Weight', position: { x: 0, y: 260 }, controls: { blend: num(0.7) } },
          { id: 'fr', kind: 'fresnel', label: 'Fresnel', position: { x: 0, y: 380 }, controls: { ior: num(2.2) } },
          { id: 'bb', kind: 'blackbody', label: 'Blackbody', position: { x: 0, y: 500 }, controls: { temperature: num(3200) } },
          { id: 'ramp', kind: 'ramp', label: 'Color Ramp', position: { x: 220, y: 0 }, controls: { dark: col('#101040'), light: col('#ffcc88') } },
          { id: 'bump', kind: 'bump', label: 'Bump', position: { x: 360, y: 140 }, controls: { strength: num(0.5), distance: num(2) } },
          { id: 'p', kind: 'principledBsdf', label: 'Principled BSDF', position: { x: 520, y: 140 }, controls },
          out,
        ],
        connections: [
          { source: 'tc', sourceOutput: 'generated', target: 'map', targetInput: 'vector' },
          { source: 'map', sourceOutput: 'vector', target: 'split', targetInput: 'vector' },
          { source: 'split', sourceOutput: 'x', target: 'bump', targetInput: 'height' },
          { source: 'geom', sourceOutput: 'normal', target: 'bump', targetInput: 'normal' },
          { source: 'bump', sourceOutput: 'normal', target: 'p', targetInput: 'normal' },
          { source: 'lw', sourceOutput: 'facing', target: 'ramp', targetInput: 'value' },
          { source: 'ramp', sourceOutput: 'color', target: 'p', targetInput: 'color' },
          { source: 'fr', sourceOutput: 'factor', target: 'p', targetInput: 'specular' },
          { source: 'bb', sourceOutput: 'color', target: 'p', targetInput: 'emission' },
          { source: 'p', sourceOutput: 'shader', target: 'o', targetInput: 'color' },
        ],
      },
    };
    const results = {};
    for (const [name, doc] of Object.entries(docs)) {
      const graph = ev.graphFromDocument(doc);
      const width = 64;
      const height = 64;
      const cpuCanvas = document.createElement('canvas');
      cpuCanvas.width = width;
      cpuCanvas.height = height;
      ev.renderGraphPreview(graph, cpuCanvas, frame);
      const cpuPixels = cpuCanvas.getContext('2d').getImageData(0, 0, width, height).data;
      const shader = cg.compileGraphShader(graph, {});
      const renderer = cg.createGraphRenderer();
      renderer.resize(width, height);
      const surface = renderer.render(shader, 0, frame);
      const gpuCanvas = document.createElement('canvas');
      gpuCanvas.width = width;
      gpuCanvas.height = height;
      const gpuContext = gpuCanvas.getContext('2d');
      gpuContext.drawImage(surface, 0, 0);
      const gpuPixels = gpuContext.getImageData(0, 0, width, height).data;
      let total = 0;
      let max = 0;
      let count = 0;
      for (let index = 0; index < cpuPixels.length; index += 4) {
        for (let channel = 0; channel < 4; channel += 1) {
          const delta = Math.abs(cpuPixels[index + channel] - gpuPixels[index + channel]);
          total += delta;
          max = Math.max(max, delta);
          count += 1;
        }
      }
      results[name] = { shader: Boolean(shader), mae: total / count, max };
    }
    return results;
  });
  check(Object.values(parity).every((entry) => entry.shader && entry.mae <= 1.5 && entry.max <= 5),
    `CPU and GPU graph previews match for Principled, Mix Shader, Glass and all utility nodes (${JSON.stringify(parity)})`);
} catch (error) {
  errors.push(String(error?.stack || error));
} finally {
  await browser.close();
  await server.close();
}

if (errors.length) {
  console.log('errors:');
  for (const error of errors) console.log(' ', error.split('\n')[0]);
}
writeFileSync(join(OUT, 'result.json'), JSON.stringify({ checks, failures, errors }, null, 2));
console.log(JSON.stringify({ ok: failures.length === 0 && errors.length === 0, checks, failures, errors: errors.map((entry) => entry.split('\n')[0]) }, null, 2));
process.exit(failures.length === 0 && errors.length === 0 ? 0 : 1);
