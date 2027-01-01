#!/usr/bin/env node
// World / HDRI / lighting / generalized material-graph check.
//
// Node pins the HDR parser, environment SH, lighting oracle, scene schema and
// graph/composite primitives. The browser then drives the real editor: HDRI
// visibility (Rendered only), controllable world lights, automatic HDRI light,
// object emitters controlled by an Environment-node material graph, CPU and
// retained WebGL2 lighting parity, continuous-render FPS, export, project
// snapshot round-trip, composite editing/grouping, and runtime lighting.

import puppeteer from 'puppeteer';
import { mkdirSync, writeFileSync, readFileSync, copyFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { decodePNG } from '../engine/src/png-decode.js';
import { startWorkspaceServer } from './gpu-harness.mjs';
import {
  encodeRadianceHdr,
  parseRadianceHdr,
  isRadianceHdr,
  isOpenExr,
  parseOpenExr,
  decodeHdrEnvironment,
  createEnvironment,
  environmentIrradianceSH,
  environmentRadianceSH,
  evaluateIrradianceSH,
  environmentBackgroundPixels,
} from '../engine/src/hdr.js';
import {
  prepareLighting,
  evaluateLightingFactor,
  shadeSurface,
  lightingUniforms,
  srgbChannelToLinear,
  linearChannelToSrgb,
} from '../engine/src/lighting.js';
import {
  OPTIONAL_SECTIONS,
  defaultWorldSection,
  createSceneDocument,
  migrateSceneDocument,
} from '../engine/src/scene-schema.js';
import {
  MATERIAL_OUTPUT_INPUTS,
  NODE_DEFS,
  NODE_BY_KIND,
  normalizeGraphDoc,
} from '../app/graph/nodes.js';
import { BUILTIN_COMPOSITES } from '../app/graph/composites.js';
import { GRAPH_TEMPLATES } from '../app/graph/templates.js';
import {
  evaluateGraphSample,
  graphFromDocument,
} from '../app/graph/evaluate.js';
import {
  compileGraphOutputs,
  compileGraphShader,
  compileOffsetExpression,
} from '../app/graph/compile-glsl.js';

const OUT = 'out/world-check';
mkdirSync(OUT, { recursive: true });
const failures = [];
const errors = [];
const check = (condition, message) => {
  if (condition) console.log(`  ok  ${message}`);
  else {
    failures.push(message);
    console.error(` FAIL ${message}`);
  }
};
const assertions = { count: 0 };
const assert = (condition, message) => {
  assertions.count += 1;
  check(condition, message);
};
const close = (a, b, tolerance, message) => assert(Math.abs(a - b) <= tolerance,
  `${message} (${Number(a).toFixed(4)} vs ${Number(b).toFixed(4)})`);

// --- HDRI fixture -----------------------------------------------------------
function makeSkyHdr(width = 128, height = 64) {
  const data = new Float32Array(width * height * 3);
  for (let y = 0; y < height; y++) {
    const v = y / (height - 1);
    const sky = Math.pow(1 - v, 1.4);
    for (let x = 0; x < width; x++) {
      const u = x / width;
      const sun = Math.exp(-Math.pow((u - 0.72) * 10, 2) - Math.pow((v - 0.28) * 14, 2));
      const horizon = Math.exp(-Math.pow((v - 0.5) * 10, 2));
      data[(y * width + x) * 3] = 0.05 + 0.35 * sky + 2.2 * sun + 0.12 * horizon;
      data[(y * width + x) * 3 + 1] = 0.08 + 0.45 * sky + 1.8 * sun + 0.09 * horizon;
      data[(y * width + x) * 3 + 2] = 0.16 + 0.65 * sky + 1.2 * sun + 0.05 * horizon;
    }
  }
  return encodeRadianceHdr({ width, height, data });
}
const hdrBytes = makeSkyHdr();
const hdrPath = join(OUT, 'hdri-sky.hdr');
writeFileSync(hdrPath, hdrBytes);
const exrBytes = makeOpenExr(64, 32, 3);
const exrPath = join(OUT, 'hdri-sky.exr');
writeFileSync(exrPath, exrBytes);
// Minimal OpenEXR scanline writer for fixtures (float32 B/G/R, compression
// 0 none / 1 RLE / 2 ZIPS / 3 ZIP). Mirrors the OpenEXR scanline layout.
function makeOpenExr(width, height, compression = 3) {
  const cstr = (text) => new TextEncoder().encode(`${text}\0`);
  const attr = (name, type, data) => {
    const n = cstr(name);
    const t = cstr(type);
    const head = new Uint8Array(n.length + t.length + 4);
    head.set(n, 0);
    head.set(t, n.length);
    new DataView(head.buffer).setUint32(n.length + t.length, data.length, true);
    const out = new Uint8Array(head.length + data.length);
    out.set(head, 0);
    out.set(data, head.length);
    return out;
  };
  const names = ['B', 'G', 'R'];
  const chParts = names.map((name) => {
    const n = cstr(name);
    const part = new Uint8Array(n.length + 16);
    part.set(n, 0);
    const view = new DataView(part.buffer);
    let at = n.length;
    view.setInt32(at, 2, true); at += 4; // FLOAT
    view.setUint8(at, 0); at += 4; // pLinear + reserved
    view.setInt32(at, 1, true); at += 4;
    view.setInt32(at, 1, true);
    return part;
  });
  const chlistSize = chParts.reduce((sum, part) => sum + part.length, 0) + 1;
  const chlist = new Uint8Array(chlistSize);
  let cho = 0;
  for (const part of chParts) { chlist.set(part, cho); cho += part.length; }
  chlist[cho] = 0;
  const box = new Uint8Array(16);
  const bdv = new DataView(box.buffer);
  bdv.setInt32(0, 0, true); bdv.setInt32(4, 0, true);
  bdv.setInt32(8, width - 1, true); bdv.setInt32(12, height - 1, true);
  const floatOne = new Uint8Array(4);
  new DataView(floatOne.buffer).setFloat32(0, 1, true);
  const headerParts = [
    new Uint8Array([0x76, 0x2f, 0x31, 0x01, 0x02, 0, 0, 0]),
    attr('channels', 'chlist', chlist),
    attr('compression', 'compression', new Uint8Array([compression])),
    attr('dataWindow', 'box2i', box),
    attr('displayWindow', 'box2i', box.slice()),
    attr('lineOrder', 'lineOrder', new Uint8Array([0])),
    attr('pixelAspectRatio', 'float', floatOne),
    attr('screenWindowCenter', 'v2f', new Uint8Array(8)),
    attr('screenWindowWidth', 'float', floatOne),
    new Uint8Array([0]),
  ];
  const predictorReorder = (raw) => {
    const half = (raw.length + 1) >> 1;
    const tmp = new Uint8Array(raw.length);
    for (let i = 0; i < half; i++) tmp[i] = raw[i * 2];
    for (let i = 0; i < raw.length - half; i++) tmp[half + i] = raw[i * 2 + 1];
    let previous = tmp[0];
    for (let i = 1; i < tmp.length; i++) {
      const current = tmp[i];
      tmp[i] = (current - previous + 128 + 256) & 255;
      previous = current;
    }
    return tmp;
  };
  const rle = (raw) => {
    const out = [];
    let i = 0;
    while (i < raw.length) {
      let run = 1;
      while (i + run < raw.length && raw[i + run] === raw[i] && run < 127) run += 1;
      if (run >= 3) {
        out.push(run - 1, raw[i]);
        i += run;
      } else {
        const start = i;
        let len = 0;
        while (i < raw.length && len < 127) {
          if (i + 2 < raw.length && raw[i] === raw[i + 1] && raw[i + 1] === raw[i + 2]) break;
          i += 1;
          len += 1;
        }
        out.push((-len) & 255);
        for (let k = 0; k < len; k++) out.push(raw[start + k]);
      }
    }
    return new Uint8Array(out);
  };
  const linesPerBlock = compression === 3 ? 16 : 1;
  const blockCount = Math.ceil(height / linesPerBlock);
  const headerLen = headerParts.reduce((sum, part) => sum + part.length, 0);
  let payloadOffset = headerLen + blockCount * 8;
  const blocks = [];
  const offsets = [];
  for (let block = 0; block < blockCount; block++) {
    const y0 = block * linesPerBlock;
    const lines = Math.min(linesPerBlock, height - y0);
    const raw = new Uint8Array(lines * width * 3 * 4);
    const dv = new DataView(raw.buffer);
    let at = 0;
    for (let line = 0; line < lines; line++) {
      const y = y0 + line;
      for (const name of names) {
        for (let x = 0; x < width; x++) {
          const u = (x + 0.5) / width;
          const v = (y + 0.5) / height;
          const sun = Math.exp(-Math.pow((u - 0.7) * 7, 2) - Math.pow((v - 0.3) * 9, 2));
          const sky = Math.pow(1 - v, 1.3);
          let value = 0.25;
          if (name === 'R') value = 0.06 + 0.5 * sky + 2 * sun;
          else if (name === 'G') value = 0.1 + 0.65 * sky + 1.6 * sun;
          else value = 0.2 + 0.95 * sky + 1.1 * sun;
          dv.setFloat32(at, value, true);
          at += 4;
        }
      }
    }
    let data;
    if (compression === 0) data = raw;
    else if (compression === 1) data = rle(raw);
    else data = deflateSync(predictorReorder(raw));
    if ((compression === 2 || compression === 3) && data.length >= raw.length) data = raw;
    const head = new Uint8Array(8);
    new DataView(head.buffer).setInt32(0, y0, true);
    new DataView(head.buffer).setInt32(4, data.length, true);
    offsets.push(payloadOffset);
    blocks.push([head, data]);
    payloadOffset += 8 + data.length;
  }
  const out = new Uint8Array(payloadOffset);
  let at = 0;
  for (const part of headerParts) { out.set(part, at); at += part.length; }
  const table = new DataView(out.buffer);
  for (const offset of offsets) {
    table.setUint32(at, offset, true);
    table.setUint32(at + 4, 0, true);
    at += 8;
  }
  for (const [head, data] of blocks) {
    out.set(head, at); at += 8;
    out.set(data, at); at += data.length;
  }
  return out;
}


// --- Node preflight ---------------------------------------------------------
console.log('node preflight');
const parsed = parseRadianceHdr(hdrBytes);
assert(isRadianceHdr(hdrBytes), 'Radiance header detected');
assert(parsed.width === 128 && parsed.height === 64, `HDR dimensions parse (${parsed.width}x${parsed.height})`);
assert(parsed.data.length === 128 * 64 * 3 && parsed.data[0] > 0, 'HDR RGBE decodes to float RGB');
let malformedRejected = false;
try { parseRadianceHdr(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8])); } catch { malformedRejected = true; }
assert(malformedRejected, 'malformed HDR input rejected');

// RLE scanline decode: width 8, two pixels' worth of runs then literals.
{
  const head = new TextEncoder().encode('#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y 1 +X 8\n');
  const scan = [2, 2, 0, 8];
  // Channel 0: run of 4 (128) value 128, run of 4 value 64.
  scan.push(132, 128, 132, 64);
  // Channels 1 (G), 2 (B), 3 (exponent): run of 8 each.
  scan.push(136, 128, 136, 64, 136, 128);
  const bytes = new Uint8Array(head.length + scan.length);
  bytes.set(head, 0);
  bytes.set(scan, head.length);
  const rle = parseRadianceHdr(bytes);
  assert(rle.width === 8 && rle.height === 1, 'RLE HDR resolution parsed');
  close(rle.data[0], 0.5, 1e-6, 'RLE run first red value');
  close(rle.data[4 * 3], 0.25, 1e-6, 'RLE run second red value');
}

// OpenEXR decoding across all supported scanline compressions.
{
  for (const compression of [0, 1, 2, 3]) {
    const bytes = makeOpenExr(19, 23, compression);
    assert(isOpenExr(bytes), `EXR compression ${compression} magic detected`);
    const decoded = await parseOpenExr(bytes);
    assert(decoded.width === 19 && decoded.height === 23,
      `EXR compression ${compression} dimensions decode`);
    const expectedR = 0.06 + 0.5 * Math.pow(1 - (10.5 / 23), 1.3)
      + 2 * Math.exp(-Math.pow(((6.5 / 19) - 0.7) * 7, 2) - Math.pow(((10.5 / 23) - 0.3) * 9, 2));
    close(decoded.data[(10 * 19 + 6) * 3], expectedR, 1e-5,
      `EXR compression ${compression} red sample`);
  }
  let pizRejected = false;
  try { await parseOpenExr(makeOpenExr(4, 4, 4)); } catch (error) {
    pizRejected = /PIZ compression is not supported/.test(String(error.message));
  }
  assert(pizRejected, 'unsupported PIZ EXR reports a readable error');
  const exrEnv = await decodeHdrEnvironment(exrBytes, { name: 'sky.exr' });
  const hdrEnv = await decodeHdrEnvironment(hdrBytes, { name: 'sky.hdr' });
  assert(exrEnv?.meta?.format === 'OpenEXR' && exrEnv.env.width === 64 && exrEnv.env.height === 32,
    'EXR fixture decodes to an OpenEXR environment');
  assert(hdrEnv?.meta?.format === 'Radiance HDR', 'Radiance fixture still decodes through the unified helper');
}

// Uniform sky SH normalisation: diffuse radiance equals sky radiance.
{
  const w = 16;
  const h = 8;
  const data = new Float32Array(w * h * 3);
  for (let i = 0; i < w * h; i++) {
    data[i * 3] = 1; data[i * 3 + 1] = 0.5; data[i * 3 + 2] = 0.25;
  }
  const env = createEnvironment({ width: w, height: h, data });
  const sh = environmentIrradianceSH(env, 0);
  const up = evaluateIrradianceSH(sh, [0, 1, 0]);
  const down = evaluateIrradianceSH(sh, [0, 0, -1]);
  close(up[0], 1, 0.03, 'uniform sky irradiance up matches radiance');
  close(down[1], 0.5, 0.03, 'uniform sky irradiance down matches radiance');
  const rad = evaluateIrradianceSH(environmentRadianceSH(env, 0), [0, 0, 1]);
  close(rad[2], 0.25, 0.03, 'radiance SH reconstructs the sky colour');
  const bg = environmentBackgroundPixels(env, { width: 8, height: 4, intensity: 1, exposure: 1 });
  assert(bg.data.length === 8 * 4 * 4 && bg.data[3] === 255, 'HDRI background pixels generated opaque RGBA');
}

// Schema: world settings default unlit and round-trip lights/HDRI.
{
  assert(OPTIONAL_SECTIONS.includes('world'), 'world is an optional scene section');
  const migrated = migrateSceneDocument({
    format: 'setpiece.scene', version: 1, name: 'World probe', assets: {},
    camera: {}, objects: [],
  });
  assert(migrated.world.hdri.asset === null && migrated.world.hdri.background === true,
    'default world has no HDRI and background enabled');
  assert(migrated.world.hdri.lightingIntensity === 1 && migrated.world.hdri.backgroundOpacity === 1,
    'default HDRI lighting intensity and background opacity are both 100%');
  assert(migrated.world.lighting.enabled === false, 'lighting is opt-in (unlit default)');
  const withWorld = createSceneDocument({
    name: 'World roundtrip',
    world: {
      hdri: { asset: 'asset7', name: 'sky.hdr', intensity: 1.4, lightingIntensity: 1.4, backgroundOpacity: 0.5, rotation: 35, background: true, lighting: false },
      lighting: {
        enabled: true, exposure: 0.8, ambientColor: '#334455', ambientIntensity: 0.2,
        environmentIntensity: 0.7, emitterStrength: 2.5,
        lights: [{
          id: 'sun', name: 'Sun', kind: 'spot', color: '#ffeecc', intensity: 2,
          direction: [0, -1, 0], position: [10, 20, 30], target: [0, 0, 0],
          range: 700, coneAngle: 42, penumbra: 0.3,
        }],
      },
    },
  });
  const reloaded = migrateSceneDocument(JSON.parse(JSON.stringify(withWorld)));
  assert(reloaded.world.hdri.asset === 'asset7' && reloaded.world.hdri.rotation === 35
    && reloaded.world.hdri.lightingIntensity === 1.4 && reloaded.world.hdri.backgroundOpacity === 0.5,
  'HDRI reference, lighting intensity and background opacity round-trip');
  assert(reloaded.world.lighting.enabled === true && reloaded.world.lighting.exposure === 0.8,
    'lighting settings round-trip');
  assert(reloaded.world.lighting.lights[0].id === 'sun'
    && reloaded.world.lighting.lights[0].direction[1] === -1
    && reloaded.world.lighting.lights[0].coneAngle === 42,
  'world light direction/cone round-trip');
  assert(JSON.stringify(defaultWorldSection().lighting.lights) === '[]',
    'default world starts with no lights');
}

// Graph catalogue, composites, offset output and lighting oracle.
console.log('graph + lighting oracle');
{
  const outputInputs = MATERIAL_OUTPUT_INPUTS.map(([key]) => key);
  for (const key of ['color', 'alpha', 'emission', 'offset', 'normal', 'roughness', 'metallic']) {
    assert(outputInputs.includes(key), `Material output exposes ${key}`);
  }
  assert(!outputInputs.includes('height'), 'Material output no longer exposes only height');
  assert(NODE_BY_KIND.wave?.hidden === true && NODE_BY_KIND.water?.hidden === true,
    'legacy task-specific wave/water nodes are hidden from the Add menu');
  const primitiveKinds = new Set([
    'uv', 'position', 'normal', 'environment', 'time', 'value', 'property', 'color', 'vector',
    'noise', 'voronoi', 'voronoiEdges', 'checker', 'gradient', 'math', 'maprange', 'mixFloat',
    'vectorMath', 'ramp', 'mixColor', 'brightness', 'hueSat', 'invert', 'combine', 'split',
    'vectorColor', 'inputFloat', 'inputVector', 'inputColor', 'outputFloat', 'outputVector',
    'outputColor',
  ]);
  for (const [id, definition] of Object.entries(BUILTIN_COMPOSITES)) {
    assert(definition.nodes.every((node) => primitiveKinds.has(node.kind)),
      `${id} composite contains only generalized primitives/port nodes`);
    assert(definition.nodes.every((node) => node.kind !== 'wave' && node.kind !== 'water'),
      `${id} composite has no task-specific node`);
    assert(definition.inputs.length > 0 && definition.outputs.length > 0,
      `${id} exposes editable inputs and outputs`);
  }
  for (const template of GRAPH_TEMPLATES) {
    assert(template.graph.nodes.every((node) => node.kind !== 'wave' && node.kind !== 'water'),
      `${template.id} template uses no legacy task-specific node`);
  }
  const waterTemplate = GRAPH_TEMPLATES.find((entry) => entry.id === 'cartoon-water').graph;
  assert(waterTemplate.nodes.some((node) => node.kind === 'composite' && node.compositeId === 'surface-wave'),
    'Cartoon Water template wraps displacement in the Surface Wave composite');
  assert(waterTemplate.connections.some((entry) => entry.sourceOutput === 'offset' && entry.targetInput === 'offset'),
    'Cartoon Water template connects the Surface Wave offset vector to Material offset');

  // Full vector offset output is evaluated and compiled (not just height).
  const offsetGraph = graphFromDocument({
    version: 2,
    nodes: [
      { id: 'v', kind: 'vector', label: 'Offset', controls: { x: { type: 'number', value: 0.2 }, y: { type: 'number', value: -0.1 }, z: { type: 'number', value: 0.35 } } },
      { id: 'o', kind: 'output', label: 'Material output', controls: {} },
    ],
    connections: [{ source: 'v', sourceOutput: 'vector', target: 'o', targetInput: 'offset' }],
  });
  const sample = evaluateGraphSample(offsetGraph, 0.5, 0.5, { time: 0 });
  close(sample.offset[0], 0.2, 1e-6, 'vector offset X evaluated');
  close(sample.offset[1], -0.1, 1e-6, 'vector offset Y evaluated');
  close(sample.offset[2], 0.35, 1e-6, 'vector offset Z evaluated');
  const offsetExpr = compileOffsetExpression(offsetGraph);
  assert(offsetExpr?.startsWith('vec3(') && offsetExpr.includes('0.200000') && offsetExpr.includes('-0.100000'),
    'offset compiler emits a vec3 expression with X/Y/Z');

  // Surface Wave composite matches its closed-form formula (composite expansion).
  const waveGraph = graphFromDocument({
    version: 2,
    nodes: [
      { id: 'vec', kind: 'vector', label: 'UV/time', controls: { x: { type: 'number', value: 0.25 }, y: { type: 'number', value: 0.6 }, z: { type: 'number', value: 1.3 } } },
      { id: 'scale', kind: 'value', label: 'Scale', controls: { value: { type: 'number', value: 3 } } },
      { id: 'speed', kind: 'value', label: 'Speed', controls: { value: { type: 'number', value: 0.2 } } },
      { id: 'amp', kind: 'value', label: 'Amplitude', controls: { value: { type: 'number', value: 0.5 } } },
      { id: 'wave', kind: 'composite', compositeId: 'surface-wave', label: 'Surface Wave', controls: {} },
      { id: 'out', kind: 'output', label: 'Material output', controls: {} },
    ],
    connections: [
      { source: 'vec', sourceOutput: 'vector', target: 'wave', targetInput: 'vector' },
      { source: 'scale', sourceOutput: 'value', target: 'wave', targetInput: 'scale' },
      { source: 'speed', sourceOutput: 'value', target: 'wave', targetInput: 'speed' },
      { source: 'amp', sourceOutput: 'value', target: 'wave', targetInput: 'amplitude' },
      { source: 'wave', sourceOutput: 'offset', target: 'out', targetInput: 'offset' },
    ],
  });
  const u = 0.25; const v = 0.6; const t = 1.3; const scale = 3; const speed = 0.2; const amplitude = 0.5;
  const raw = 0.35 * Math.sin((u + v) * scale * Math.PI * 2 + t * speed * Math.PI * 2)
    + 0.25 * Math.sin((u * 1.7 - v * 0.8) * scale * 4.2 - t * speed * 4.9);
  const waveSample = evaluateGraphSample(waveGraph, 0.5, 0.5, { time: 1 });
  close(waveSample.offset[2], raw * amplitude, 1e-5, 'Surface Wave composite expands to the primitive formula');
  close(waveSample.offset[0], 0, 1e-9, 'Surface Wave composite offset X stays zero');

  // Environment node samples HDRI independently of automatic lighting toggle.
  const env = createEnvironment({ width: 16, height: 8, data: new Float32Array(16 * 8 * 3).fill(0.8) });
  const envGraph = graphFromDocument({
    version: 2,
    nodes: [
      { id: 'env', kind: 'environment', label: 'Environment', controls: {} },
      { id: 'o', kind: 'output', label: 'Material output', controls: {} },
    ],
    connections: [
      { source: 'env', sourceOutput: 'irradiance', target: 'o', targetInput: 'color' },
      { source: 'env', sourceOutput: 'irradiance', target: 'o', targetInput: 'emission' },
    ],
  });
  const envSample = evaluateGraphSample(envGraph, 0.5, 0.5, {
    time: 0, environment: env,
    world: { hdri: { intensity: 1, rotation: 0, lighting: false }, lighting: { enabled: false, ambientIntensity: 0 } },
  });
  assert(envSample.color !== '#000000' && envSample.emission !== '#000000',
    'Environment node still samples HDRI when automatic lighting is off');

  // Lighting oracle: disabled = unlit, enabled responds to direction, spot cone,
  // point attenuation, HDRI SH and emitter lights.
  const base = [0.2, 0.4, 0.8];
  const unlit = shadeSurface({ baseColor: base, normal: [0, 0, 1], lighting: { enabled: false } });
  assert(unlit[0] === 0.2 && unlit[1] === 0.4 && unlit[2] === 0.8, 'lighting disabled returns source colour');
  const world = {
    hdri: { intensity: 0, rotation: 0, lighting: true },
    lighting: {
      enabled: true, exposure: 1, ambientColor: '#ffffff', ambientIntensity: 0.1,
      environmentIntensity: 1, emitterStrength: 4,
      lights: [
        { id: 'key', kind: 'directional', color: '#ffffff', intensity: 1, direction: [0, 0, 1] },
        { id: 'lamp', kind: 'point', color: '#ff0000', intensity: 2, position: [0, 0, 100], range: 100 },
        { id: 'spot', kind: 'spot', color: '#00ff00', intensity: 2, direction: [0, 0, -1], position: [0, 0, 100], target: [0, 0, 0], range: 100, coneAngle: 30, penumbra: 0.2 },
      ],
    },
  };
  const prepared = prepareLighting(world, null);
  assert(prepared.enabled && prepared.lights.length === 3, 'prepareLighting builds enabled directional/point/spot lights');
  const lit = shadeSurface({ baseColor: base, normal: [0, 0, 1], worldPos: [0, 0, 0], viewDir: [0, 0, 1], lighting: prepared });
  assert(lit[0] > unlit[0] && lit[2] > unlit[2], 'directional light brightens the lit surface');
  const factorFront = evaluateLightingFactor({ normal: [0, 0, 1], lighting: prepareLighting({
    lighting: { enabled: true, ambientIntensity: 0, environmentIntensity: 0, lights: [{ kind: 'directional', intensity: 1, direction: [0, 0, 1] }] },
  }) });
  const factorBack = evaluateLightingFactor({ normal: [0, 0, 1], lighting: prepareLighting({
    lighting: { enabled: true, ambientIntensity: 0, environmentIntensity: 0, lights: [{ kind: 'directional', intensity: 1, direction: [0, 0, -1] }] },
  }) });
  assert(factorFront[0] > 1.15 && factorFront[0] < 2, `directional factor includes diffuse + highlight (${factorFront[0].toFixed(2)})`);
  close(factorBack[0], 0, 0.01, 'opposite directional light leaves the surface unlit');
  const envPrepared = prepareLighting(
    { hdri: { intensity: 1, rotation: 0, lighting: true }, lighting: { enabled: true, ambientIntensity: 0, environmentIntensity: 1, lights: [] } },
    env,
  );
  const envFactor = evaluateLightingFactor({ normal: [0, 0, 1], lighting: envPrepared });
  assert(envFactor[0] > 0.5, `HDRI auto lighting contributes environment irradiance (${envFactor[0].toFixed(2)})`);
  const emitterPrepared = prepareLighting(
    { lighting: { enabled: true, ambientIntensity: 0, emitterStrength: 4, lights: [] } },
    null,
    { emitters: [{ color: [1, 0, 0], intensity: 1, position: [0, 0, 100], range: 100 }] },
  );
  const emitterFactor = evaluateLightingFactor({ normal: [0, 0, 1], worldPos: [0, 0, 0], lighting: emitterPrepared });
  assert(emitterFactor[0] > emitterFactor[2], 'material emitter becomes a coloured point light');
  const uniforms = lightingUniforms(prepared);
  assert(uniforms.enabled === 1 && uniforms.lightCount === 3 && uniforms.params.length === 32,
    'lighting uniforms pack up to 8 lights');
  const templateGraph = graphFromDocument(GRAPH_TEMPLATES.find((entry) => entry.id === 'cartoon-water').graph);
  const compiled = compileGraphOutputs(templateGraph);
  assert(compiled.hasOffset && compiled.offset.startsWith('vec3('), 'composite offset compiles to vec3');
  assert(compileGraphShader(templateGraph)?.includes('u_hdri_sh[9]'), 'graph shader carries HDRI environment sampling uniforms');
  const glowGraph = graphFromDocument(GRAPH_TEMPLATES.find((entry) => entry.id === 'env-glow').graph);
  const glowSample = evaluateGraphSample(glowGraph, 0.5, 0.5, {
    time: 0, environment: env, envSH: environmentIrradianceSH(env, 0),
    world: { hdri: { intensity: 1, lighting: false, rotation: 0 }, lighting: { enabled: false, ambientIntensity: 0 } },
  });
  assert(glowSample.emission !== '#000000', 'env-glow template turns HDRI into emission');
}

// --- Browser checks ---------------------------------------------------------
const server = await startWorkspaceServer();
const browser = await puppeteer.launch({
  headless: true,
  args: [
    '--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu-sandbox',
    '--enable-unsafe-swiftshader', '--no-proxy-server',
    '--force-color-profile=srgb', '--disable-blink-features=AutomationControlled',
  ],
});
const reports = {};
async function newPage() {
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 800 });
  page.on('dialog', (dialog) => dialog.accept());
  page.on('pageerror', (error) => errors.push(String(error?.stack || error)));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  await page.evaluateOnNewDocument(() => {
    Object.defineProperty(navigator, 'webdriver', { get: () => false });
  });
  return page;
}
const settle = (page, ms = 400) => page.evaluate((wait) => new Promise((resolve) => {
  requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, wait)));
}), ms);
const screenshot = async (page, name) => {
  await settle(page, 420);
  await page.screenshot({ path: join(OUT, `${name}.png`), timeout: 20_000 });
  return decodePNG(readFileSync(join(OUT, `${name}.png`)));
};
const diffRegion = (a, b, region) => {
  const x0 = Math.max(0, region?.x ?? 0);
  const y0 = Math.max(0, region?.y ?? 0);
  const x1 = Math.min(a.width, region?.x1 ?? a.width);
  const y1 = Math.min(a.height, region?.y1 ?? a.height);
  let changed = 0;
  let sum = 0;
  let max = 0;
  let count = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const index = (y * a.width + x) * 4;
      const delta = Math.max(
        Math.abs(a.data[index] - b.data[index]),
        Math.abs(a.data[index + 1] - b.data[index + 1]),
        Math.abs(a.data[index + 2] - b.data[index + 2]),
      );
      if (delta > 3) changed += 1;
      if (delta > 0) {
        count += 1;
        sum += delta;
        max = Math.max(max, delta);
      }
    }
  }
  const total = (x1 - x0) * (y1 - y0);
  return {
    changed,
    pct: total ? Number((changed / total * 100).toFixed(2)) : 0,
    mean: count ? Number((sum / count).toFixed(2)) : 0,
    max,
  };
};

try {
  console.log('browser: editor world / HDRI / lighting');
  const page = await newPage();
  await page.goto(`${server.url}/app/scene.html`, { waitUntil: 'load', timeout: 30_000 });
  await page.waitForFunction(() => window.__scene3d && window.__scene3d.measure().objects.length > 0,
    { timeout: 20_000 });
  await settle(page, 500);
  const region = { x: 340, y: 64, x1: 930, y1: 700 };
  const backgroundPatch = { x: 340, y: 80, x1: 440, y1: 240 };
  const baseEditor = await screenshot(page, 'editor-base');
  const initialWorld = await page.evaluate(() => window.__scene3d.worldState());
  assert(initialWorld.settings.lighting.enabled === false && !initialWorld.hdriLoaded
    && initialWorld.backgroundVisible === false,
  'default world is unlit and has no HDRI');

  await page.evaluate(() => document.querySelector('#render-mode button[data-render="rendered"]').click());
  const baseRendered = await screenshot(page, 'rendered-base-unlit');
  const renderedVsEditor = diffRegion(baseEditor, baseRendered, region);
  // Rendered mode now deliberately removes the editor overlays (grid, axes,
  // gizmo, outlines, selection, camera frustum), so the full frame differs.
  // Compare an opaque interior patch of the artwork to prove the unlit
  // material itself is unchanged, and assert the overlay flags went away.
  const artworkPatch = { x: 640, y: 180, x1: 680, y1: 220 };
  const renderedArtwork = diffRegion(baseEditor, baseRendered, artworkPatch);
  assert(renderedArtwork.changed === 0,
    `unlit Rendered matches Editor artwork pixels (${renderedArtwork.changed} px differ)`);
  assert(renderedVsEditor.changed > 1000,
    `Rendered mode removes editor overlays (${renderedVsEditor.changed} px differ)`);
  const renderedOverlay = await page.evaluate(() => window.__scene3d.measure().overlayDebug);
  assert(renderedOverlay?.renderMode === 'rendered'
    && renderedOverlay.grid === false && renderedOverlay.axes === false
    && renderedOverlay.axisGizmo === true && renderedOverlay.pageOutlines === false
    && renderedOverlay.selectionOutlines === false && renderedOverlay.cameraObjects === false,
    `Rendered mode reports grid/scene axes/outlines hidden and navigation gizmo kept (${JSON.stringify(renderedOverlay)})`);

  // Return to Editor before loading the HDRI: it must stay hidden there.
  await page.evaluate(() => document.querySelector('#render-mode button[data-render="editor"]').click());
  await settle(page, 250);
  // Open World, load HDRI through the real file input, verify UI and panel.
  await page.evaluate(() => document.getElementById('world-open').click());
  const worldPanelShot = await screenshot(page, 'world-panel');
  assert(worldPanelShot.width === 1280, 'World panel renders');
  const fileInput = await page.$('#world-hdri-file');
  await fileInput.uploadFile(hdrPath);
  await page.waitForFunction(() => document.getElementById('world-hdri-meta')?.textContent?.includes('Radiance HDR'),
    { timeout: 10_000 });
  const loadedHdr = await page.evaluate(() => window.__scene3d.worldState());
  assert(loadedHdr.hdriLoaded && loadedHdr.hdriMeta?.width === 128 && loadedHdr.hdriMeta?.height === 64,
    'HDRI file upload loads a Radiance environment');
  assert(!loadedHdr.backgroundVisible, 'HDRI is still hidden while Editor mode is active');
  await page.evaluate(() => document.getElementById('world-open').click());
  const editorHdri = await screenshot(page, 'editor-hdri');
  const editorHdriDiff = diffRegion(baseEditor, editorHdri, region);
  assert(editorHdriDiff.changed === 0, 'HDRI does not change Editor mode pixels');

  await page.evaluate(() => document.querySelector('#render-mode button[data-render="rendered"]').click());
  const renderedHdri = await screenshot(page, 'rendered-hdri-unlit');
  const hdriBackgroundDiff = diffRegion(renderedHdri, baseRendered, backgroundPatch);
  assert(hdriBackgroundDiff.pct > 50,
    `Rendered mode shows the HDRI background (${hdriBackgroundDiff.pct}% background pixels changed)`);
  const renderedWorld = await page.evaluate(() => window.__scene3d.worldState());
  assert(renderedWorld.backgroundVisible === true, 'world reports HDRI background visible in Rendered');

  await page.evaluate(() => document.querySelector('#render-mode button[data-render="editor"]').click());
  const editorAfter = await screenshot(page, 'editor-hdri-hidden');
  assert(diffRegion(baseEditor, editorAfter, region).changed === 0,
    'switching back to Editor hides the HDRI again');
  await page.evaluate(() => document.querySelector('#render-mode button[data-render="rendered"]').click());

  // HDRI rotation changes the background without touching the lighting flags.
  await page.evaluate(() => window.__scene3d.updateHdriSettings({ rotation: 90 }));
  const rotated = await screenshot(page, 'rendered-hdri-rotated');
  const rotationDiff = diffRegion(renderedHdri, rotated, backgroundPatch);
  assert(rotationDiff.pct > 10, `HDRI rotation pans the sky (${rotationDiff.pct}% background changed)`);
  await page.evaluate(() => window.__scene3d.updateHdriSettings({ rotation: 0 }));

  // Separate HDRI lighting intensity and background opacity. Background
  // opacity 0 hides the sky while the HDRI can still light the world; 50%
  // blends over the normal viewport gradient; 200% brightens the sky.
  const patchLuma = (img, patch) => {
    let sum = 0;
    let count = 0;
    for (let y = patch.y; y < patch.y1; y++) {
      for (let x = patch.x; x < patch.x1; x++) {
        const index = (y * img.width + x) * 4;
        sum += img.data[index] * 0.2126 + img.data[index + 1] * 0.7152 + img.data[index + 2] * 0.0722;
        count += 1;
      }
    }
    return sum / Math.max(1, count);
  };
  await page.evaluate(() => window.__scene3d.updateHdriSettings({ backgroundOpacity: 0 }));
  const hiddenSky = await screenshot(page, 'rendered-hdri-bg-hidden');
  const hiddenDiff = diffRegion(baseRendered, hiddenSky, region);
  assert(hiddenDiff.changed === 0, 'background opacity 0% hides the HDRI completely in Rendered');
  assert((await page.evaluate(() => window.__scene3d.worldState().backgroundVisible)) === false,
    'world reports the background hidden at 0% opacity');
  await page.evaluate(() => window.__scene3d.updateHdriSettings({ backgroundOpacity: 0.5 }));
  const halfSky = await screenshot(page, 'rendered-hdri-bg-50');
  const halfVsBase = diffRegion(baseRendered, halfSky, backgroundPatch);
  assert(halfVsBase.pct > 30 && halfVsBase.mean < 166,
    `background opacity 50% blends the HDRI over the viewport gradient (${halfVsBase.pct}%, mean ${halfVsBase.mean})`);
  await page.evaluate(() => window.__scene3d.updateHdriSettings({ backgroundOpacity: 2 }));
  const brightSky = await screenshot(page, 'rendered-hdri-bg-200');
  const luma100 = patchLuma(renderedHdri, backgroundPatch);
  const luma200 = patchLuma(brightSky, backgroundPatch);
  assert(luma200 > luma100 * 1.05,
    `background opacity 200% brightens the sky (${luma100.toFixed(1)} -> ${luma200.toFixed(1)})`);
  await page.evaluate(() => window.__scene3d.updateHdriSettings({ backgroundOpacity: 1 }));

  // HDRI lighting intensity is independent from the background. With ambient 0
  // and no world lights, HDRI lighting lights the logo at 100% and leaves the
  // sky unchanged; 0% turns the logo black while the sky stays identical.
  await page.evaluate(() => {
    const ed = window.__scene3d;
    ed.setWorldLighting(true);
    document.getElementById('world-open').click();
    const ambient = document.getElementById('world-ambient-intensity');
    ambient.value = '0';
    ambient.dispatchEvent(new Event('change', { bubbles: true }));
    const lightingIntensity = document.getElementById('world-hdri-lighting-intensity');
    lightingIntensity.value = '100';
    lightingIntensity.dispatchEvent(new Event('change', { bubbles: true }));
    const backgroundOpacity = document.getElementById('world-hdri-background-opacity');
    backgroundOpacity.value = '100';
    backgroundOpacity.dispatchEvent(new Event('change', { bubbles: true }));
    document.getElementById('world-open').click();
  });
  const hdriLight100 = await screenshot(page, 'hdri-light-intensity-100');
  await page.evaluate(() => window.__scene3d.updateHdriSettings({ lightingIntensity: 0 }));
  const hdriLight0 = await screenshot(page, 'hdri-light-intensity-0');
  const lightIntensityBgDiff = diffRegion(hdriLight100, hdriLight0, backgroundPatch);
  const lightIntensityLogoDiff = diffRegion(hdriLight100, hdriLight0, region);
  assert(lightIntensityBgDiff.changed === 0,
    'HDRI lighting intensity does not change the background sky');
  assert(lightIntensityLogoDiff.changed > 5000,
    `HDRI lighting intensity 0% stops lighting the world (${lightIntensityLogoDiff.changed} px)`);
  await page.evaluate(() => window.__scene3d.updateHdriSettings({ lightingIntensity: 1 }));

  // Hidden background + HDRI lighting still works: auto HDRI light is visible
  // on the artwork while the backdrop stays the normal viewport gradient.
  await page.evaluate(() => window.__scene3d.updateHdriSettings({ backgroundOpacity: 0 }));
  const autoHiddenOn = await screenshot(page, 'hdri-auto-light-hidden-bg-on');
  await page.evaluate(() => window.__scene3d.updateHdriSettings({ lighting: false }));
  const autoHiddenOff = await screenshot(page, 'hdri-auto-light-hidden-bg-off');
  const hiddenLightDiff = diffRegion(autoHiddenOn, autoHiddenOff, region);
  const hiddenLightBg = diffRegion(autoHiddenOn, autoHiddenOff, backgroundPatch);
  assert(hiddenLightDiff.changed > 5000 && hiddenLightBg.changed === 0,
    'HDRI still lights the scene with a 0% background while the backdrop stays hidden');
  await page.evaluate(() => {
    window.__scene3d.updateHdriSettings({ lighting: true, backgroundOpacity: 1 });
    window.__scene3d.setWorldLighting(false);
  });

  // Real World UI: enable lighting, add a light, edit its name/direction.
  await page.evaluate(() => document.getElementById('world-open').click());
  await page.evaluate(() => {
    const enabled = document.getElementById('world-lighting-enabled');
    enabled.click();
    document.getElementById('world-light-add').click();
  });
  await page.waitForFunction(() => document.querySelectorAll('.world-light-card').length === 1,
    { timeout: 5000 });
  await page.evaluate(() => {
    const card = document.querySelector('.world-light-card');
    const set = (field, value) => {
      const input = card.querySelector(`[data-world-field="${field}"]`);
      input.value = String(value);
      input.dispatchEvent(new Event('change', { bubbles: true }));
    };
    set('name', 'Key light');
    set('intensity', 1.4);
    set('direction-x', 0.2);
    set('direction-y', 0.5);
    set('direction-z', 0.84);
  });
  const uiLight = await page.evaluate(() => window.__scene3d.worldState().settings.lighting);
  assert(uiLight.enabled && uiLight.lights.length === 1 && uiLight.lights[0].name === 'Key light'
    && Math.abs(uiLight.lights[0].direction[2] - 0.84) < 1e-6,
  'World UI enables lighting and edits light name/direction/intensity');
  const uiHdriFields = await page.evaluate(() => {
    const lightField = document.getElementById('world-hdri-lighting-intensity');
    const bgField = document.getElementById('world-hdri-background-opacity');
    const before = [lightField?.value, bgField?.value];
    lightField.value = '150';
    lightField.dispatchEvent(new Event('change', { bubbles: true }));
    bgField.value = '40';
    bgField.dispatchEvent(new Event('change', { bubbles: true }));
    const state = window.__scene3d.worldState().settings.hdri;
    lightField.value = '100';
    lightField.dispatchEvent(new Event('change', { bubbles: true }));
    bgField.value = '100';
    bgField.dispatchEvent(new Event('change', { bubbles: true }));
    return { before, lightingIntensity: state.lightingIntensity, backgroundOpacity: state.backgroundOpacity };
  });
  assert(uiHdriFields.before[0] === '100' && uiHdriFields.before[1] === '100'
    && Math.abs(uiHdriFields.lightingIntensity - 1.5) < 1e-6
    && Math.abs(uiHdriFields.backgroundOpacity - 0.4) < 1e-6,
  'World UI edits HDRI lighting intensity and background opacity as percentages');
  await page.evaluate(() => document.getElementById('world-open').click());
  const litFront = await screenshot(page, 'rendered-lit-front');
  const litVsUnlit = diffRegion(renderedHdri, litFront, region);
  assert(litVsUnlit.changed > 5000 && litVsUnlit.mean > 1,
    `lighting changes the retained WebGL2 viewport (${litVsUnlit.changed} px, mean ${litVsUnlit.mean})`);

  // Change direction through the light card: pixels must respond.
  await page.evaluate(() => document.getElementById('world-open').click());
  await page.evaluate(() => {
    const card = document.querySelector('.world-light-card');
    const set = (field, value) => {
      const input = card.querySelector(`[data-world-field="${field}"]`);
      input.value = String(value);
      input.dispatchEvent(new Event('change', { bubbles: true }));
    };
    set('direction-x', -0.2);
    set('direction-y', -0.1);
    set('direction-z', -0.95);
  });
  await page.evaluate(() => document.getElementById('world-open').click());
  const litBack = await screenshot(page, 'rendered-lit-back');
  const directionDiff = diffRegion(litFront, litBack, region);
  assert(directionDiff.changed > 5000,
    `world light direction changes lit pixels (${directionDiff.changed} px)`);

  // Disabling lighting restores unlit output exactly.
  await page.evaluate(() => window.__scene3d.setWorldLighting(false));
  const restored = await screenshot(page, 'rendered-unlit-restored');
  const restoredDiff = diffRegion(renderedHdri, restored, region);
  assert(restoredDiff.changed === 0, 'disabling lighting restores unlit Rendered pixels exactly');

  // HDRI automatic lighting: ambient 0, no world lights, toggle HDRI light.
  await page.evaluate(() => {
    const ed = window.__scene3d;
    ed.setWorldLighting(true);
    for (const light of ed.worldState().settings.lighting.lights) ed.removeWorldLight(light.id);
    document.getElementById('world-open').click();
    const ambient = document.getElementById('world-ambient-intensity');
    ambient.value = '0';
    ambient.dispatchEvent(new Event('change', { bubbles: true }));
    document.getElementById('world-open').click();
  });
  const autoOn = await screenshot(page, 'rendered-hdri-auto-on');
  await page.evaluate(() => window.__scene3d.updateHdriSettings({ lighting: false }));
  const autoOff = await screenshot(page, 'rendered-hdri-auto-off');
  const autoDiff = diffRegion(autoOn, autoOff, region);
  assert(autoDiff.changed > 5000, `HDRI auto lighting changes lit pixels (${autoDiff.changed} px)`);
  await page.evaluate(() => window.__scene3d.updateHdriSettings({ lighting: true }));

  // Restore a controlled directional setup for CPU and export checks.
  await page.evaluate(() => {
    const ed = window.__scene3d;
    document.getElementById('world-open').click();
    const ambient = document.getElementById('world-ambient-intensity');
    ambient.value = '0.15';
    ambient.dispatchEvent(new Event('change', { bubbles: true }));
    document.getElementById('world-open').click();
    ed.addWorldLight('directional', { name: 'Key', intensity: 1.4, direction: [0.2, 0.5, 0.84] });
  });
  const retainedSetup = await screenshot(page, 'rendered-lit-setup');
  const cpuReport = await page.evaluate(async () => {
    const ed = window.__scene3d;
    const select = document.getElementById('renderer-mode');
    select.value = 'cpu';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 500))));
    const state = ed.measure().renderer.effective;
    const cpuLit = { effective: state };
    return cpuLit;
  });
  const cpuLit = await screenshot(page, 'rendered-lit-cpu');
  const retainedCpuDiff = diffRegion(retainedSetup, cpuLit, region);
  assert(cpuReport.effective === 'cpu', 'CPU renderer selected');
  assert(retainedCpuDiff.mean < 18 && retainedCpuDiff.pct < 42,
    `CPU lighting agrees with retained WebGL2 (${retainedCpuDiff.mean} mean, ${retainedCpuDiff.pct}% changed)`);
  const cpuScript = await page.evaluate(async () => {
    const ed = window.__scene3d;
    ed.setWorldLighting(false);
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 450))));
    const off = await ed.exportImage({ source: 'orbit', style: 'rendered', width: 320, height: 240, format: 'png', background: 'viewport' });
    ed.setWorldLighting(true);
    const light = ed.worldState().settings.lighting.lights[0];
    ed.updateWorldLight(light.id, { direction: [-0.2, -0.1, -0.95] });
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 450))));
    const back = await ed.exportImage({ source: 'orbit', style: 'rendered', width: 320, height: 240, format: 'png', background: 'viewport' });
    return { off: off.dataUrl, back: back.dataUrl, accel: [off.acceleration, back.acceleration] };
  });
  const cpuOff = decodePNG(Buffer.from(cpuScript.off.split(',')[1], 'base64'));
  const cpuBack = decodePNG(Buffer.from(cpuScript.back.split(',')[1], 'base64'));
  const cpuExportDiff = diffRegion(cpuOff, cpuBack, { x: 60, y: 20, x1: 260, y1: 220 });
  assert(cpuExportDiff.changed > 800, `CPU export lighting responds to direction (${cpuExportDiff.changed} px)`);
  await page.evaluate(async () => {
    const select = document.getElementById('renderer-mode');
    select.value = 'webgl2';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    const ed = window.__scene3d;
    const light = ed.worldState().settings.lighting.lights[0];
    ed.updateWorldLight(light.id, { direction: [0.2, 0.5, 0.84] });
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 500))));
  });

  // Export with viewport background includes the HDRI only in Rendered style.
  const exportInfo = await page.evaluate(async () => {
    const ed = window.__scene3d;
    const rendered = await ed.exportImage({
      source: 'orbit', style: 'rendered', width: 320, height: 240,
      format: 'png', background: 'viewport',
    });
    const editor = await ed.exportImage({
      source: 'orbit', style: 'editor', width: 320, height: 240,
      format: 'png', background: 'viewport',
    });
    return {
      rendered: { dataUrl: rendered.dataUrl, acceleration: rendered.acceleration, bytes: rendered.bytes },
      editor: { dataUrl: editor.dataUrl, acceleration: editor.acceleration, bytes: editor.bytes },
    };
  });
  const renderedExport = decodePNG(Buffer.from(exportInfo.rendered.dataUrl.split(',')[1], 'base64'));
  const editorExport = decodePNG(Buffer.from(exportInfo.editor.dataUrl.split(',')[1], 'base64'));
  assert(exportInfo.rendered.acceleration === 'webgl2' && exportInfo.editor.acceleration === 'webgl2',
    'Rendered and Editor exports use retained WebGL2 acceleration');
  const exportBgDiff = diffRegion(renderedExport, editorExport, { x: 4, y: 4, x1: 60, y1: 60 });
  assert(exportBgDiff.pct > 40, `Rendered viewport export includes the HDRI background (${exportBgDiff.pct}%)`);

  // FPS: continuous rendering baseline, Rendered HDRI, and lit WebGL2.
  const fps = await page.evaluate(async () => {
    const ed = window.__scene3d;
    const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const sampleFps = async () => {
      const samples = [];
      for (let index = 0; index < 5; index++) {
        samples.push(parseFloat(document.getElementById('fps-meter').textContent) || 0);
        await wait(220);
      }
      const sorted = samples.slice().sort((a, b) => a - b);
      return { median: sorted[2] || 0, samples };
    };
    document.querySelector('#render-mode button[data-render="editor"]').click();
    ed.setWorldLighting(false);
    const toggle = document.getElementById('continuous-render-toggle');
    if (!toggle.checked) toggle.click();
    await wait(1400);
    const editor = await sampleFps();
    document.querySelector('#render-mode button[data-render="rendered"]').click();
    await wait(1400);
    const hdri = await sampleFps();
    ed.setWorldLighting(true);
    await wait(1500);
    const lit = await sampleFps();
    if (toggle.checked) toggle.click();
    return {
      editorFps: editor.median, hdriFps: hdri.median, litFps: lit.median,
      samples: { editor: editor.samples, hdri: hdri.samples, lit: lit.samples },
    };
  });
  reports.fps = fps;
  assert(fps.editorFps >= 45, `continuous Editor baseline holds speed (${fps.editorFps} FPS)`);
  assert(fps.hdriFps >= Math.max(45, Math.floor(fps.editorFps * 0.85)),
    `Rendered HDRI does not significantly reduce FPS (${fps.hdriFps} vs ${fps.editorFps})`);
  assert(fps.litFps >= 45,
    `lit retained WebGL2 stays interactive on this host (${fps.litFps} FPS)`);

  // Project snapshot: world + HDRI asset survive all-assets serialization.
  const snapshot = await page.evaluate(async () => {
    const ed = window.__scene3d;
    const snap = await ed.sceneSnapshot();
    const hdriAsset = snap.doc.world.hdri.asset;
    const manifestEntry = snap.doc.assets[hdriAsset];
    const fileEntry = snap.files.find((entry) => entry.src === manifestEntry?.src);
    ed.updateHdriSettings({ lightingIntensity: 0.25, backgroundOpacity: 0.4, rotation: 45 });
    ed.addWorldLight('point', { name: 'Temp point', position: [10, 20, 30] });
    await ed.loadSceneSnapshot(snap);
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 500))));
    return {
      hdriAsset,
      manifestEntry,
      fileBytes: fileEntry?.bytes?.length || 0,
      world: ed.worldState(),
      editor: ed.measure().renderer.effective,
    };
  });
  reports.snapshot = {
    hdriAsset: snapshot.hdriAsset,
    src: snapshot.manifestEntry?.src,
    fileBytes: snapshot.fileBytes,
    hdriLoaded: snapshot.world.hdriLoaded,
  };
  assert(snapshot.hdriAsset && snapshot.manifestEntry?.src?.endsWith('.hdr'),
    'HDRI is stored as a project asset reference in scene.json');
  assert(snapshot.fileBytes === hdrBytes.length, 'HDRI asset bytes are bundled in the snapshot files');
  assert(snapshot.world.hdriLoaded && snapshot.world.hdriMeta?.format === 'Radiance HDR',
    'loading the snapshot restores the HDRI environment');
  assert(Math.abs(snapshot.world.settings.hdri.lightingIntensity - 1) < 1e-6
    && Math.abs(snapshot.world.settings.hdri.backgroundOpacity - 1) < 1e-6
    && snapshot.world.settings.lighting.lights.length >= 1,
  'loading the snapshot restores authored world settings and lights');

  // EXR upload through the real World panel file input (ZIP-compressed EXR).
  await page.evaluate(() => document.getElementById('world-open').click());
  const exrInput = await page.$('#world-hdri-file');
  await exrInput.uploadFile(exrPath);
  await page.waitForFunction(() => document.getElementById('world-hdri-meta')?.textContent?.includes('OpenEXR'),
    { timeout: 10_000 });
  const exrWorld = await page.evaluate(() => {
    document.querySelector('#render-mode button[data-render="rendered"]').click();
    return window.__scene3d.worldState();
  });
  assert(exrWorld.hdriLoaded && exrWorld.hdriMeta?.format === 'OpenEXR'
    && exrWorld.hdriMeta?.width === 64 && exrWorld.hdriMeta?.height === 32,
  'World UI uploads and decodes ZIP OpenEXR');
  await page.evaluate(() => document.getElementById('world-open').click());
  const renderedExr = await screenshot(page, 'rendered-exr');
  const exrBgDiff = diffRegion(renderedExr, baseRendered, backgroundPatch);
  assert(exrBgDiff.pct > 50, `OpenEXR background renders in Rendered mode (${exrBgDiff.pct}%)`);
  await page.close();

  // --- Water graph: composites, editing, grouping, new composite -----------
  console.log('browser: generalized water graph + composites');
  const waterPage = await newPage();
  await waterPage.goto(`${server.url}/app/scene.html?water=1`, { waitUntil: 'load', timeout: 30_000 });
  await waterPage.waitForFunction('window.__waterDemoReady === true || window.__waterDemoError',
    { timeout: 30_000 });
  await waterPage.waitForFunction(() => window.__scene3d.measure().render?.topMesh > 0,
    { timeout: 15_000 }).catch(() => {});
  await settle(waterPage, 500);
  const waterInfo = await waterPage.evaluate(() => {
    const ed = window.__scene3d;
    const graph = ed.graph();
    const doc = graph.serialize();
    const cube = ed.measure().objects.find((object) => object.kind === 'cube');
    return {
      nodes: doc.nodes.map((node) => [node.kind, node.compositeId || null, node.label]),
      connections: doc.connections.length,
      compositeWrapper: doc.nodes.some((node) => node.kind === 'composite' && node.compositeId === 'surface-wave'),
      offsetOut: doc.connections.some((entry) => entry.sourceOutput === 'offset' && entry.targetInput === 'offset'),
      hasLegacy: doc.nodes.some((node) => node.kind === 'wave' || node.kind === 'water'),
      cube: { displacement: cube?.materialDisplacement, offset: cube?.materialOffset },
      measure: ed.measure().render,
    };
  });
  assert(waterInfo.compositeWrapper && waterInfo.offsetOut,
    'Cartoon Water graph uses the Surface Wave composite offset output');
  assert(!waterInfo.hasLegacy, 'water graph contains no legacy task-specific wave/water nodes');
  assert(waterInfo.cube.displacement && waterInfo.cube.offset,
    'water cube uses generalized offset displacement');

  await waterPage.evaluate(() => document.getElementById('workbench-graph').click());
  await settle(waterPage, 500);
  await screenshot(waterPage, 'water-graph');
  const menu = await waterPage.evaluate(async () => {
    const addButton = [...document.querySelectorAll('.graph-actions button')].find((button) => button.textContent.includes('Add') || button.textContent.includes('+ Node'));
    addButton?.click();
    await new Promise((resolve) => setTimeout(resolve, 80));
    const labels = [...document.querySelectorAll('.node-menu button')].map((button) => button.textContent);
    addButton?.click();
    return labels;
  });
  assert(menu.includes('Surface Wave') && menu.includes('Water Surface') && menu.includes('New composite (empty)'),
    `Add menu lists composite nodes (${menu.filter((label) => /Wave|Water|composite/i.test(label)).join(', ')})`);
  assert(!menu.some((label) => /\(legacy\)/.test(label)),
    'Add menu hides legacy task-specific wave/water primitives');

  // Enter the built-in composite, mutate a primitive control, and exit.
  const compositeFlow = await waterPage.evaluate(async () => {
    const graph = window.__scene3d.graph();
    if (!graph.editingComposite()) {
      await graph.enterComposite('surface-wave');
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    await new Promise((resolve) => setTimeout(resolve, 120));
    const internal = {
      editing: graph.editingComposite(),
      title: document.getElementById('graph-title')?.textContent,
      kinds: graph.editor.getNodes().map((node) => node.kind),
      nodes: graph.editor.getNodes().length,
    };
    const weight = graph.editor.getNodes().find((node) => node.label === 'Primary weight');
    if (weight?.controls?.b) weight.controls.b.setValue(0.45);
    document.dispatchEvent(new CustomEvent('setpiece-graph-change'));
    await new Promise((resolve) => setTimeout(resolve, 150));
    return { internal, weightChanged: Number(weight?.controls?.b?.value) };
  });
  await screenshot(waterPage, 'water-graph-composite');
  const compositeResult = await waterPage.evaluate(async () => {
    const graph = window.__scene3d.graph();
    await graph.exitComposite();
    await new Promise((resolve) => setTimeout(resolve, 300));
    const overrides = graph.composites();
    const doc = graph.serialize();
    const cubeObject = doc.nodes.length;
    return {
      editing: graph.editingComposite(),
      override: overrides['surface-wave']?.nodes?.find((node) => node.label === 'Primary weight')?.controls?.b?.value ?? null,
      compositeKeys: Object.keys(doc.composites),
      nodeCount: cubeObject,
      title: document.getElementById('graph-title')?.textContent,
    };
  });
  assert(compositeFlow.internal.editing === 'surface-wave'
    && /Surface Wave/.test(compositeFlow.internal.title || '')
    && compositeFlow.internal.kinds.every((kind) => !['wave', 'water'].includes(kind)),
  'built-in Surface Wave composite opens as an editable primitive graph');
  assert(compositeResult.editing === null
    && Math.abs(Number(compositeResult.override) - 0.45) < 1e-6
    && compositeResult.compositeKeys.includes('surface-wave'),
  'editing a composite stores it as an override on the graph document');

  const groupResult = await waterPage.evaluate(async () => {
    const graph = window.__scene3d.graph();
    const nodes = graph.editor.getNodes();
    for (const node of nodes) node.selected = false;
    const targets = nodes.filter((node) => node.kind === 'math').slice(0, 2);
    for (const node of targets) node.selected = true;
    const ok = await graph.groupSelected();
    await new Promise((resolve) => setTimeout(resolve, 250));
    const doc = graph.serialize();
    const wrappers = doc.nodes.filter((node) => node.kind === 'composite');
    const newId = Object.keys(graph.composites()).find((id) => id.startsWith('composite'));
    const newDef = newId ? graph.composites()[newId] : null;
    return {
      ok,
      newId,
      wrapper: Boolean(newId && wrappers.some((node) => node.compositeId === newId)),
      ports: newDef ? [newDef.inputs.length, newDef.outputs.length] : [0, 0],
      selected: wrappers.filter((node) => node.compositeId === newId).length,
      savedComposite: newId ? Boolean(doc.composites?.[newId]) : false,
      targets: targets.map((node) => node.label),
    };
  });
  assert(groupResult.ok && groupResult.newId && groupResult.wrapper && groupResult.savedComposite,
    `grouping selected nodes creates a stored composite wrapper (${groupResult.newId})`);
  assert(groupResult.ports[0] + groupResult.ports[1] > 0,
    'new composite exposes boundary input/output ports');

  const emptyComposite = await waterPage.evaluate(async () => {
    const before = Object.keys(window.__scene3d.graph().composites()).length;
    const addButton = [...document.querySelectorAll('.graph-actions button')]
      .find((button) => button.textContent.includes('+ Node'));
    addButton.click();
    await new Promise((resolve) => setTimeout(resolve, 80));
    const item = [...document.querySelectorAll('.node-menu button')]
      .find((button) => button.textContent.includes('New composite (empty)'));
    item?.click();
    await new Promise((resolve) => setTimeout(resolve, 250));
    const graph = window.__scene3d.graph();
    return { before, after: Object.keys(graph.composites()).length, created: Boolean(item) };
  });
  assert(emptyComposite.created && emptyComposite.after === emptyComposite.before + 1,
    'Add menu can create a new editable composite node');

  // Snapshot round-trip keeps the graph composites and displacement.
  const waterSnapshot = await waterPage.evaluate(async () => {
    const ed = window.__scene3d;
    await new Promise((resolve) => setTimeout(resolve, 500));
    const snap = await ed.sceneSnapshot();
    const cubeDoc = snap.doc.objects.find((entry) => entry.kind === 'cube');
    const compositionKeys = Object.keys(cubeDoc?.material?.composites || {});
    await ed.loadSceneSnapshot(snap);
    await new Promise((resolve) => setTimeout(resolve, 900));
    const cube = ed.measure().objects.find((object) => object.kind === 'cube');
    return {
      compositionKeys,
      cube: { displacement: cube?.materialDisplacement, offset: cube?.materialOffset },
    };
  });
  assert(waterSnapshot.compositionKeys.includes('surface-wave')
    && waterSnapshot.compositionKeys.some((id) => id.startsWith('composite')),
  'graph composites serialize with the scene document');
  assert(waterSnapshot.cube.displacement && waterSnapshot.cube.offset,
    'composite-driven offset displacement survives scene snapshot load');
  await waterPage.close();

  // --- Object emitters controlled by an HDRI Environment-node graph --------
  console.log('browser: HDRI environment node + object emitter');
  const emitterPage = await newPage();
  await emitterPage.goto(`${server.url}/app/scene.html`, { waitUntil: 'load', timeout: 30_000 });
  await emitterPage.waitForFunction(() => window.__scene3d && window.__scene3d.measure().objects.length > 0,
    { timeout: 20_000 });
  await settle(emitterPage, 400);
  const emitterInfo = await emitterPage.evaluate(async () => {
    const ed = window.__scene3d;
    await ed.loadWorldHdriFromUrl('/out/world-check/hdri-sky.hdr', 'hdri-sky.hdr');
    document.querySelector('#render-mode button[data-render="rendered"]').click();
    ed.setWorldLighting(true);
    ed.updateHdriSettings({ lighting: false, background: true });
    document.getElementById('world-open').click();
    const ambient = document.getElementById('world-ambient-intensity');
    ambient.value = '0';
    ambient.dispatchEvent(new Event('change', { bubbles: true }));
    document.getElementById('world-open').click();
    const plane = ed.addPlane();
    const planeId = plane?.id || ed.measure().objects.find((object) => object.kind === 'shape')?.id;
    // Two-sided lighting shades the face toward the viewer: the orbit camera is
    // on -Z, so the emitter must sit on -Z too or it only lights the logo's
    // hidden back face.
    ed.setTransform(planeId, { position: [160, 90, -160] });
    ed.select(planeId);
    document.getElementById('workbench-graph').click();
    await new Promise((resolve) => setTimeout(resolve, 800));
    const graph = ed.graph();
    await graph?.applyTemplate('env-glow');
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 900))));
    const shape = ed.measure().objects.find((object) => object.kind === 'shape');
    return {
      planeId,
      emission: shape?.materialEmission,
      emitters: ed.worldState().emitters,
      graphNodes: graph?.serialize()?.nodes?.map((node) => node.kind),
    };
  });
  assert(Array.isArray(emitterInfo.emission) && Math.max(...emitterInfo.emission) > 0.2,
    `Environment-node material produces emission (${JSON.stringify(emitterInfo.emission)})`);
  assert(emitterInfo.emitters >= 1, 'emissive material object appears in world emitters');
  assert(emitterInfo.graphNodes?.includes('environment'), 'emitter graph uses the generalized Environment node');
  await settle(emitterPage, 500);
  const emitterOn = await screenshot(emitterPage, 'emitter-strength-on');
  await emitterPage.evaluate(() => {
    document.getElementById('world-open').click();
    const strength = document.getElementById('world-emitter-strength');
    strength.value = '0';
    strength.dispatchEvent(new Event('change', { bubbles: true }));
    document.getElementById('world-open').click();
  });
  const emitterOff = await screenshot(emitterPage, 'emitter-strength-off');
  const emitterDiff = diffRegion(emitterOn, emitterOff, region);
  assert(emitterDiff.changed > 2000,
    `object emitter lights the scene through material-controlled emission (${emitterDiff.changed} px)`);
  await emitterPage.close();

  // --- Runtime retained lighting -------------------------------------------
  console.log('browser: runtime world lighting');
  const runtimeDir = join(OUT, 'runtime');
  mkdirSync(runtimeDir, { recursive: true });
  copyFileSync(hdrPath, join(runtimeDir, 'hdri-sky.hdr'));
  const runtimeBase = {
    format: 'setpiece.scene',
    version: 2,
    name: 'Runtime lighting probe',
    assets: {
      asset1: { src: '../../../corpus/gpu/flat-multi.svg', type: 'image/svg+xml' },
      asset2: { src: 'hdri-sky.hdr', type: 'image/vnd.radiance', name: 'hdri-sky.hdr' },
    },
    groups: [],
    camera: {
      matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, -500, 1],
      lens: 'perspective', fov: 48, resolution: [1280, 720],
      orthoHeight: 360, cropAspect: true, aimFit: false,
    },
    objects: [{
      id: 'object1', name: 'Flat', kind: 'svg', asset: 'asset1',
      matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
      opacity: 1, renderPriority: 0, visible: true,
    }],
  };
  const runtimeLitScene = {
    ...runtimeBase,
    world: {
      hdri: { asset: 'asset2', name: 'hdri-sky.hdr', intensity: 1, rotation: 0, background: true, lighting: true },
      lighting: {
        enabled: true, exposure: 1, ambientColor: '#ffffff', ambientIntensity: 0.1,
        environmentIntensity: 1, emitterStrength: 4,
        lights: [{
          id: 'sun', name: 'Sun', enabled: true, kind: 'directional', color: '#ffffff',
          intensity: 1.4, direction: [0.2, 0.5, 0.84], position: [80, 120, 80],
          target: [0, 0, 0], range: 500, coneAngle: 35, penumbra: 0.45,
        }],
      },
    },
  };
  writeFileSync(join(runtimeDir, 'lit.json'), JSON.stringify(runtimeLitScene, null, 2));
  writeFileSync(join(runtimeDir, 'unlit.json'), JSON.stringify(runtimeBase, null, 2));
  const runtimePage = await newPage();
  await runtimePage.goto(`${server.url}/runtime/index.html?scene=/out/world-check/runtime/lit.json`,
    { waitUntil: 'load', timeout: 30_000 });
  await runtimePage.waitForFunction('window.__runtimeReady === true || window.__runtimeError',
    { timeout: 30_000 });
  await settle(runtimePage, 500);
  const runtimeMeasure = await runtimePage.evaluate(() => ({
    ready: Boolean(window.__runtimeReady),
    error: window.__runtimeError || null,
    measure: window.__runtime?.measure?.(),
  }));
  const runtimeLit = await screenshot(runtimePage, 'runtime-lit');
  await runtimePage.close();
  const runtimeUnlitPage = await newPage();
  await runtimeUnlitPage.goto(`${server.url}/runtime/index.html?scene=/out/world-check/runtime/unlit.json`,
    { waitUntil: 'load', timeout: 30_000 });
  await runtimeUnlitPage.waitForFunction('window.__runtimeReady === true || window.__runtimeError',
    { timeout: 30_000 });
  await settle(runtimeUnlitPage, 500);
  const runtimeUnlit = await screenshot(runtimeUnlitPage, 'runtime-unlit');
  await runtimeUnlitPage.close();
  assert(runtimeMeasure.ready && !runtimeMeasure.error, 'runtime loads the world-lighting scene');
  assert(runtimeMeasure.measure?.world?.lightingActive && runtimeMeasure.measure?.world?.hdriLoaded,
    'runtime reports HDRI and lighting active');
  const runtimeDiff = diffRegion(runtimeLit, runtimeUnlit, { x: 250, y: 120, x1: 1030, y1: 700 });
  assert(runtimeDiff.changed > 5000, `runtime lit scene differs from unlit (${runtimeDiff.changed} px)`);
  reports.runtime = {
    world: runtimeMeasure.measure?.world,
    diff: runtimeDiff,
    fps: runtimeMeasure.measure?.fps,
  };

  // Filter out the known benign Rete teardown resize noise, report the rest.
  for (const error of errors) {
    if (/reading 'resize'/.test(error)) continue;
    failures.push(error);
  }
  reports.assertions = assertions.count;
  reports.diffs = {
    renderedVsEditor,
    editorHdriDiff,
    hdriBackgroundDiff,
    rotationDiff,
    hiddenDiff,
    halfVsBase,
    lightIntensityBgDiff,
    lightIntensityLogoDiff,
    hiddenLightDiff,
    exrBgDiff,
    litVsUnlit,
    directionDiff,
    restoredDiff,
    autoDiff,
    retainedCpuDiff,
    cpuExportDiff,
    exportBgDiff,
    emitterDiff,
    runtimeDiff,
  };
  reports.fps = reports.fps || fps;
  reports.snapshot = reports.snapshot || {
    hdriAsset: snapshot.hdriAsset,
    src: snapshot.manifestEntry?.src,
    fileBytes: snapshot.fileBytes,
    hdriLoaded: snapshot.world.hdriLoaded,
  };
  reports.hdriLuma = { luma100, luma200 };
  reports.menu = menu;
  reports.composites = {
    editing: compositeFlow.internal,
    override: compositeResult.override,
    grouped: groupResult,
    empty: emptyComposite,
    waterSnapshot,
  };
  reports.emitter = emitterInfo;
  writeFileSync(join(OUT, 'report.json'), JSON.stringify({
    ok: failures.length === 0, failures, errors, reports,
  }, null, 2));
  console.log(JSON.stringify({ ok: failures.length === 0, failures, reports }, null, 2));
} finally {
  await browser.close();
  await server.close();
}
if (failures.length) process.exit(1);
