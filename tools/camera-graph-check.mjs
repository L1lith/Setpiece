#!/usr/bin/env node
// Camera graph checks: Camera output replaces Material output for cameras,
// Camera image feeds the rendered frame into the graph, effects apply in the
// Rendered camera viewport and camera exports, and the graph persists.

import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  graphFromDocument,
  renderCameraGraphData,
  sampleCameraImage,
} from '../app/graph/evaluate.js';
import { emptyGraphDoc, cameraGraphIsWired } from '../app/editor/graph-bridge.js';
import { graphOutputKind, normalizeGraphDoc } from '../app/graph/nodes.js';
import { GRAPH_TEMPLATES, TEMPLATE_BY_ID } from '../app/graph/templates.js';
import {
  cameraRecordToDocument,
  migrateSceneDocument,
  normalizeCameraCollection,
  normalizeCameraRecord,
} from '../engine/src/scene-schema.js';
import { decodePNG } from '../engine/src/png-decode.js';
import { startWorkspaceServer, launchWebGLBrowser } from './gpu-harness.mjs';

const OUT = 'out/camera-graph-check';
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
const near = (a, b, epsilon = 1e-4) => Math.abs(Number(a) - Number(b)) <= epsilon;
const decode = (dataUrl) => decodePNG(Buffer.from(dataUrl.split(',')[1], 'base64'));
const imageStats = (a, b, sampleEvery = 1) => {
  let sum = 0;
  let changed = 0;
  let count = 0;
  for (let i = 0; i < a.data.length; i += 4 * sampleEvery) {
    let pixelChanged = false;
    for (let c = 0; c < 3; c++) {
      const diff = Math.abs(a.data[i + c] - b.data[i + c]);
      sum += diff;
      if (diff > 1) pixelChanged = true;
    }
    if (pixelChanged) changed += 1;
    count += 1;
  }
  return { mean: count ? sum / (count * 3) : 0, changed, count };
};
const makeSource = (width, height) => {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      data[i] = 20 + x * 30;
      data[i + 1] = 40 + y * 50;
      data[i + 2] = 90 + x * 10 + y * 10;
      data[i + 3] = 140 + ((x + y) % 3) * 20;
    }
  }
  return { width, height, data };
};

// --- Pure evaluator, templates, and schema ---------------------------------
{
  const modern = emptyGraphDoc();
  const cameraEmpty = emptyGraphDoc('camera');
  check(modern.nodes[0].kind === 'output' && cameraEmpty.nodes[0].kind === 'cameraOutput'
    && cameraEmpty.nodes[0].label === 'Camera output'
    && graphOutputKind(cameraEmpty) === 'camera' && graphOutputKind(modern) === 'material',
  'empty camera graphs start with a Camera output node instead of Material output');
  check(!cameraGraphIsWired(cameraEmpty), 'an unwired camera graph is inactive');

  const source = makeSource(4, 2);
  const centerSamples = [sampleCameraImage(source, 0.125, 0.75), sampleCameraImage(source, 0.875, 0.25)];
  check(
    Math.round(centerSamples[0][0]) === source.data[0]
    && Math.round(centerSamples[0][2]) === source.data[2]
    && Math.round(centerSamples[1][0]) === source.data[(1 * 4 + 3) * 4]
    && Math.round(centerSamples[1][2]) === source.data[(1 * 4 + 3) * 4 + 2],
    `Camera image sampling maps graph UV to the rendered frame orientation (${JSON.stringify(centerSamples)})`,
  );

  const invert = TEMPLATE_BY_ID['camera-invert'];
  check(Boolean(invert) && invert.kind === 'camera' && cameraGraphIsWired(invert.graph),
    'camera Invert template wires Camera image through Invert into Camera output');
  const invertResult = renderCameraGraphData(graphFromDocument(invert.graph), source);
  let inverted = true;
  let alphaKept = true;
  for (let i = 0; i < source.data.length; i += 4) {
    for (let c = 0; c < 3; c++) {
      if (Math.abs(invertResult.data[i + c] - (255 - source.data[i + c])) > 1) inverted = false;
    }
    if (invertResult.data[i + 3] !== source.data[i + 3]) alphaKept = false;
  }
  check(inverted && alphaKept,
    'Invert camera graph inverts RGB exactly and preserves source alpha');

  const grainTemplate = TEMPLATE_BY_ID['camera-film-grain'];
  const grainResult = renderCameraGraphData(graphFromDocument(grainTemplate.graph), source);
  const grainStats = imageStats(source, grainResult);
  let grainAlpha = true;
  for (let i = 3; i < source.data.length; i += 4) {
    if (grainResult.data[i] !== source.data[i]) grainAlpha = false;
  }
  check(grainTemplate?.kind === 'camera' && grainStats.changed > 0
    && grainStats.mean < 45 && grainAlpha,
  `Film Grain template changes pixels modestly while preserving alpha (mean diff ${grainStats.mean.toFixed(2)})`);

  // Time-driven camera graphs produce different frames at different times.
  const timed = normalizeGraphDoc({
    version: 2,
    nodes: [
      { id: 'cam', kind: 'cameraImage', label: 'Camera image', position: { x: 0, y: 0 } },
      { id: 'uv', kind: 'uv', label: 'UV', position: { x: 0, y: 100 }, modes: { output: 'vector' } },
      { id: 'time', kind: 'time', label: 'Time', position: { x: 0, y: 200 } },
      {
        id: 'grain', kind: 'noise', label: 'Grain', position: { x: 100, y: 0 },
        controls: { scale: { value: 8 }, detail: { value: 2 }, dimensions: { value: 2 } },
        modes: { input: 'components', output: 'components' },
      },
      { id: 'out', kind: 'cameraOutput', label: 'Camera output', position: { x: 300, y: 0 } },
    ],
    connections: [
      { source: 'uv', sourceOutput: 'x', target: 'grain', targetInput: 'x' },
      { source: 'time', sourceOutput: 'value', target: 'grain', targetInput: 'y' },
      { source: 'grain', sourceOutput: 'x', target: 'out', targetInput: 'color' },
    ],
  });
  const t0 = renderCameraGraphData(graphFromDocument(timed), source, { time: 0 });
  const t1 = renderCameraGraphData(graphFromDocument(timed), source, { time: 1.25 });
  check(t0 && t1 && imageStats(t0, t1).changed > 0,
    'camera graphs receive Time and animate their output');
  check(GRAPH_TEMPLATES.filter((entry) => (entry.kind || 'material') === 'camera').length === 3,
    'camera templates are tagged separately from material templates');

  const graphDoc = JSON.parse(JSON.stringify(invert.graph));
  const cameraRecord = normalizeCameraRecord({
    id: 'camera2', name: 'Camera 2', matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], graph: graphDoc,
  }, 1);
  graphDoc.nodes.push({ id: 'mutated', kind: 'value', label: 'Mutated', position: { x: 0, y: 0 }, controls: {} });
  const collection = normalizeCameraCollection({
    cameras: [cameraRecord],
    activeCameraId: 'camera2',
    camera: cameraRecordToDocument(cameraRecord),
  });
  const migrated = migrateSceneDocument({
    format: 'setpiece.scene', version: 2,
    cameras: [cameraRecordToDocument(cameraRecord)],
    activeCameraId: 'camera2',
    camera: cameraRecordToDocument(cameraRecord),
  });
  check(cameraRecord.graph.nodes.length === 3 && cameraRecord.graph.nodes[0].kind === 'cameraImage'
    && collection.cameras[0].graph?.nodes?.length === 3
    && migrated.cameras[0].graph?.connections?.length === 3
    && migrated.camera.graph?.connections?.length === 3,
  'camera graphs normalize, deep-clone, and round-trip through scene.json camera records');
}

// --- Browser graph editor, viewport, exports, and persistence ---------------
const server = await startWorkspaceServer();
const browser = await launchWebGLBrowser();
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 800 });
  page.on('dialog', (dialog) => dialog.accept());
  page.on('pageerror', (error) => errors.push(String(error?.stack || error)));
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
  await page.evaluateOnNewDocument(() => {
    Object.defineProperty(navigator, 'webdriver', { get: () => false });
    window.__SETPIECE_HEADLESS__ = true;
  });
  await page.goto(`${server.url}/app/scene.html`, { waitUntil: 'load', timeout: 30_000 });
  await page.waitForFunction('window.__scene3d && window.__scene3d.measure().objects.length > 0', { timeout: 30_000 });
  await wait(450);

  const setup = await page.evaluate(async () => {
    const ed = window.__scene3d;
    ed.setRendererMode('webgl2');
    await new Promise((resolve) => setTimeout(resolve, 350));
    ed.select('camera');
    ed.setViewMode('camera');
    ed.setRenderMode('rendered');
    await new Promise((resolve) => setTimeout(resolve, 450));
    const baseCamera = await ed.exportImage({
      source: 'camera', style: 'rendered', width: 320, height: 240, format: 'png', background: 'black',
    });
    const baseEditor = await ed.exportImage({
      source: 'camera', style: 'editor', width: 320, height: 240, format: 'png', background: 'black',
    });
    const baseOrbit = await ed.exportImage({
      source: 'orbit', style: 'rendered', width: 320, height: 240, format: 'png', background: 'black',
    });
    document.getElementById('workbench-graph').click();
    await new Promise((resolve) => setTimeout(resolve, 800));
    const graph = ed.graph();
    const doc = graph?.serialize();
    const addButton = [...document.querySelectorAll('.graph-actions button')]
      .find((button) => button.textContent.includes('+ Node'));
    addButton?.click();
    await new Promise((resolve) => setTimeout(resolve, 80));
    const addMenu = [...document.querySelectorAll('.node-menu:not(.template-menu) button')]
      .map((button) => button.textContent);
    addButton?.click();
    const templatesButton = [...document.querySelectorAll('.graph-actions button')]
      .find((button) => button.textContent.includes('Templates'));
    templatesButton?.click();
    await new Promise((resolve) => setTimeout(resolve, 80));
    const templates = [...document.querySelectorAll('.template-menu button')].map((button) => button.textContent);
    templatesButton?.click();
    const objectId = ed.measure().objects[0]?.id || null;
    return {
      baseCamera: baseCamera.dataUrl,
      baseEditor: baseEditor.dataUrl,
      baseOrbit: baseOrbit.dataUrl,
      targetKind: graph?.targetKind?.(),
      measureKind: ed.measure().graphTargetKind,
      nodes: doc?.nodes?.map((node) => [node.kind, node.label]) || [],
      addMenu,
      templates,
      title: document.getElementById('graph-title')?.textContent || '',
      objectId,
    };
  });
  check(setup.targetKind === 'camera' && setup.measureKind === 'camera',
    `selecting the camera opens its graph owner (${setup.targetKind}/${setup.measureKind})`);
  check(setup.nodes.length === 1 && setup.nodes[0][0] === 'cameraOutput'
    && setup.nodes[0][1] === 'Camera output' && !setup.nodes.some(([kind]) => kind === 'output'),
  `camera graph starts with Camera output and no Material output (${JSON.stringify(setup.nodes)})`);
  check(setup.addMenu.includes('Camera image') && setup.addMenu.includes('Camera output')
    && !setup.addMenu.includes('Material output') && !setup.addMenu.includes('Surface position'),
  'camera Add menu offers Camera image/output and hides Material output/material-only inputs');
  check(setup.templates.join('|') === 'Film Grain|Color Grade|Invert',
    `camera Templates menu filters to camera effects (${JSON.stringify(setup.templates)})`);
  check(/camera/i.test(setup.title), `graph title identifies the camera graph (${setup.title})`);

  const baseCamera = decode(setup.baseCamera);
  const baseEditor = decode(setup.baseEditor);
  const baseOrbit = decode(setup.baseOrbit);

  const grain = await page.evaluate(async () => {
    const ed = window.__scene3d;
    const graph = ed.graph();
    const applied = await graph.applyTemplate('camera-film-grain');
    await new Promise((resolve) => setTimeout(resolve, 550));
    const shot = await ed.exportImage({
      source: 'camera', style: 'rendered', width: 320, height: 240, format: 'png', background: 'black',
    });
    const preview = document.querySelector('.graph-preview');
    let previewPixels = 0;
    try {
      const data = preview.getContext('2d').getImageData(0, 0, preview.width, preview.height).data;
      for (let i = 3; i < data.length; i += 4) if (data[i] > 0) previewPixels += 1;
    } catch {}
    const editorShot = await ed.exportImage({
      source: 'camera', style: 'editor', width: 320, height: 240, format: 'png', background: 'black',
    });
    return {
      applied,
      doc: graph.serialize(),
      measure: ed.measure().cameraGraph,
      previewPixels,
      shot: shot.dataUrl,
      editorShot: editorShot.dataUrl,
    };
  });
  const grainImage = decode(grain.shot);
  const grainDiff = imageStats(baseCamera, grainImage);
  check(grain.applied && grain.doc.nodes.some((node) => node.kind === 'cameraImage')
    && grain.doc.nodes.some((node) => node.kind === 'noise')
    && grain.doc.nodes.some((node) => node.kind === 'cameraOutput')
    && cameraGraphIsWired(grain.doc),
  `Film Grain template loads and wires a Camera output graph (${grain.doc.nodes.length} nodes)`);
  check(grain.measure?.active === true && grain.measure?.effectVisible === true
    && grain.measure?.previewCaptured === true,
  `Rendered camera viewport activates the camera effect and preview capture (${JSON.stringify(grain.measure)})`);
  check(grain.previewPixels > 1000, `graph preview renders the camera effect (${grain.previewPixels} opaque pixels)`);
  check(grainDiff.changed > 1000 && grainDiff.mean > 1 && grainDiff.mean < 80,
    `camera export includes film grain (mean diff ${grainDiff.mean.toFixed(2)}, ${grainDiff.changed} pixels)`);
  check(imageStats(baseEditor, decode(grain.editorShot)).changed === 0,
    'Editor-style camera export stays un-effected by the camera graph');
  await import('node:fs').then(({ writeFileSync }) =>
    writeFileSync(join(OUT, 'camera-grain.png'), Buffer.from(grain.shot.split(',')[1], 'base64')));

  const invert = await page.evaluate(async () => {
    const ed = window.__scene3d;
    const graph = ed.graph();
    const applied = await graph.applyTemplate('camera-invert');
    await new Promise((resolve) => setTimeout(resolve, 500));
    const shot = await ed.exportImage({
      source: 'camera', style: 'rendered', width: 320, height: 240, format: 'png', background: 'black',
    });
    const orbit = await ed.exportImage({
      source: 'orbit', style: 'rendered', width: 320, height: 240, format: 'png', background: 'black',
    });
    const doc = await ed.sceneJSON();
    return {
      applied,
      doc: graph.serialize(),
      shot: shot.dataUrl,
      orbit: orbit.dataUrl,
      savedGraphKinds: doc.camera?.graph?.nodes?.map((node) => node.kind) || null,
      savedCameraGraphKinds: doc.cameras?.[0]?.graph?.nodes?.map((node) => node.kind) || null,
    };
  });
  const invertImage = decode(invert.shot);
  let inverseError = 0;
  let compared = 0;
  for (let i = 0; i < baseCamera.data.length; i += 4) {
    if (baseCamera.data[i + 3] === 0 && invertImage.data[i + 3] === 0) continue;
    for (let c = 0; c < 3; c++) {
      inverseError = Math.max(inverseError, Math.abs(invertImage.data[i + c] - (255 - baseCamera.data[i + c])));
    }
    compared += 1;
  }
  check(invert.applied && cameraGraphIsWired(invert.doc) && compared > 1000 && inverseError <= 3,
    `Invert camera graph inverts the rendered camera export (max channel error ${inverseError} over ${compared} px)`);
  const orbitDiff = imageStats(baseOrbit, decode(invert.orbit));
  check(orbitDiff.changed === 0,
    `orbit export ignores the camera graph (${orbitDiff.changed} changed pixels)`);
  check(invert.savedGraphKinds?.includes('cameraOutput') && invert.savedCameraGraphKinds?.includes('cameraOutput'),
    `camera graph serializes into both camera and cameras[0] scene records (${JSON.stringify(invert.savedGraphKinds)})`);

  const switching = await page.evaluate(async (objectId) => {
    const ed = window.__scene3d;
    ed.select(objectId);
    await new Promise((resolve) => setTimeout(resolve, 520));
    const graph = ed.graph();
    const materialDoc = graph.serialize();
    const materialKind = graph.targetKind?.();
    const materialTitle = document.getElementById('graph-title')?.textContent || '';
    const addButton = [...document.querySelectorAll('.graph-actions button')]
      .find((button) => button.textContent.includes('+ Node'));
    addButton?.click();
    await new Promise((resolve) => setTimeout(resolve, 80));
    const materialAdd = [...document.querySelectorAll('.node-menu:not(.template-menu) button')]
      .map((button) => button.textContent);
    addButton?.click();
    const materialTemplatesButton = [...document.querySelectorAll('.graph-actions button')]
      .find((button) => button.textContent.includes('Templates'));
    materialTemplatesButton?.click();
    await new Promise((resolve) => setTimeout(resolve, 80));
    const materialTemplates = [...document.querySelectorAll('.template-menu button')].map((button) => button.textContent);
    materialTemplatesButton?.click();
    ed.select('camera');
    await new Promise((resolve) => setTimeout(resolve, 560));
    const cameraDoc = ed.graph().serialize();
    const shot = await ed.exportImage({
      source: 'camera', style: 'rendered', width: 320, height: 240, format: 'png', background: 'black',
    });
    return { materialKind, materialTitle, materialKinds: materialDoc.nodes.map((node) => node.kind), materialAdd, materialTemplates, cameraTitle: document.getElementById('graph-title')?.textContent || '', cameraKinds: cameraDoc.nodes.map((node) => node.kind), shot: shot.dataUrl };
  }, setup.objectId);
  check(switching.materialKind === 'material' && switching.materialKinds.includes('output')
    && !switching.materialKinds.includes('cameraOutput') && /material/i.test(switching.materialTitle),
  `selecting an object restores a Material graph (${switching.materialKinds.join(',')} / ${switching.materialTitle})`);
  check(switching.materialAdd.includes('Material output') && !switching.materialAdd.includes('Camera image')
    && switching.materialTemplates.includes('Cartoon Water Simulator')
    && !switching.materialTemplates.includes('Film Grain'),
  'material Add/Templates menus hide camera nodes and camera templates');
  check(switching.cameraKinds.includes('cameraOutput') && switching.cameraKinds.includes('invert')
    && /camera/i.test(switching.cameraTitle),
  `selecting the camera again restores its saved effect graph (${switching.cameraKinds.join(',')})`);
  check(imageStats(invertImage, decode(switching.shot)).mean < 2,
    'restored camera graph still renders the same inverted camera image');
  await page.screenshot({ path: join(OUT, 'camera-graph-editor.png'), timeout: 30_000 });

  // CPU fallback evaluator used without WebGL2 matches the same graph.
  const cpuFallback = await page.evaluate(async () => {
    const module = await import('/app/graph/camera-output.js');
    const source = document.createElement('canvas');
    source.width = 4;
    source.height = 2;
    const context = source.getContext('2d');
    const image = context.createImageData(4, 2);
    for (let i = 0; i < image.data.length; i += 4) {
      image.data[i] = 20 + (i / 4) * 15;
      image.data[i + 1] = 40 + (i / 4) * 5;
      image.data[i + 2] = 90;
      image.data[i + 3] = 255;
    }
    context.putImageData(image, 0, 0);
    const out = module.renderCameraGraphCpu(source, window.__scene3d.graph().serialize(), { time: 0 });
    const result = out.getContext('2d').getImageData(0, 0, 4, 2);
    return {
      ok: Boolean(out),
      first: [result.data[0], result.data[1], result.data[2], result.data[3]],
      expected: [255 - image.data[0], 255 - image.data[1], 255 - image.data[2], 255],
    };
  });
  check(cpuFallback.ok && cpuFallback.first.every((value, index) => Math.abs(value - cpuFallback.expected[index]) <= 1),
    `CPU camera graph fallback matches the GPU result (${JSON.stringify(cpuFallback.first)})`);

  // Project bundle round-trip keeps the active camera's graph and effect.
  const roundtrip = await page.evaluate(async () => {
    const ed = window.__scene3d;
    const dataUrl = await ed.exportProjectDataUrl();
    const bytes = Uint8Array.from(atob(dataUrl.split(',')[1]), (char) => char.charCodeAt(0));
    await ed.importProjectBytes(bytes, 'camera-graph-roundtrip.setpiece.zip', { force: true });
    await new Promise((resolve) => setTimeout(resolve, 900));
    const doc = await ed.sceneJSON();
    const shot = await ed.exportImage({
      source: 'camera', style: 'rendered', width: 320, height: 240, format: 'png', background: 'black',
    });
    const graphNodes = doc.camera?.graph?.nodes || [];
    const output = graphNodes.find((node) => node.kind === 'cameraOutput');
    const connected = Boolean(output && (doc.camera?.graph?.connections || []).some((entry) => (
      entry.target === output.id && entry.targetInput === 'color'
    )));
    return {
      kinds: graphNodes.map((node) => node.kind),
      connected,
      active: ed.measure().cameraGraph?.active === true,
      shot: shot.dataUrl,
    };
  });
  check(roundtrip.kinds?.includes('cameraOutput') && roundtrip.kinds?.includes('invert')
    && roundtrip.connected && roundtrip.active,
  `camera graph survives project bundle round-trip and stays active (${JSON.stringify(roundtrip.kinds)})`);
  check(imageStats(invertImage, decode(roundtrip.shot)).mean < 2,
    'reloaded project still renders the saved camera effect');
} catch (error) {
  errors.push(String(error?.stack || error));
} finally {
  await browser.close();
  await server.close();
}

const ok = failures.length === 0 && errors.length === 0;
console.log(JSON.stringify({ ok, checks, failures, errors, outputs: OUT }, null, 2));
process.exit(ok ? 0 : 1);
