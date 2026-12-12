#!/usr/bin/env node
// WebGPU raster parity and bake-time check.
//
// Probes first: every probe contains only solid fills, so the GPU vector path
// is expected to draw the whole document. Each result is compared against the
// CPU reference at the same resolution. A Node preflight also verifies that the
// display list produced geometry instead of silently falling back.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, extname, join } from 'node:path';
import { parseSvg, buildScene } from '../engine/src/document.js';
import { compileScene } from '../engine/src/compile.js';
import { decodePNG } from '../engine/src/png-decode.js';
import { buildObjectGeometry } from '../backends/webgpu/geometry.js';
import {
  startWorkspaceServer,
  launchGpuBrowser,
  compareRGBA,
  dataUrlToBuffer,
} from './gpu-harness.mjs';

const OUT = 'out/gpu-raster';
mkdirSync(OUT, { recursive: true });

const PROBES = [
  { file: 'corpus/gpu/flat-rect.svg', width: 256, samples: 4 },
  { file: 'corpus/gpu/flat-rect.svg', width: 512, samples: 8 },
  { file: 'corpus/gpu/flat-circle.svg', width: 512, samples: 4 },
  { file: 'corpus/gpu/flat-donut.svg', width: 512, samples: 4 },
  { file: 'corpus/gpu/flat-multi.svg', width: 640, samples: 4 },
  { file: 'corpus/gpu/flat-transform.svg', width: 512, samples: 4 },
  { file: 'corpus/probe/s1-stroke-closed-edge.svg', width: 512, samples: 4 },
];

const THRESHOLDS = {
  mae: 2.5,
  rmse: 12,
  pctOver48: 0.25,
  ssim: 0.99,
  alphaMae: 1.5,
};

const failures = [];
const preflight = [];

for (const probe of PROBES) {
  const source = readFileSync(probe.file, 'utf8');
  const doc = parseSvg(source);
  const scale = probe.width / Math.max(1, doc.width);
  const height = Math.max(1, Math.round(doc.height * scale));
  const flat = buildScene(doc, {
    viewMatrix: [scale, 0, 0, scale, 0, 0],
    decodeImage: () => null,
  });
  const compiled = compileScene(flat);
  const geometry = buildObjectGeometry(compiled.commands, probe.width, height, {
    samples: probe.samples,
  });
  const entry = {
    file: probe.file,
    width: probe.width,
    height,
    supported: geometry.supported,
    reasons: geometry.reasons,
    fills: geometry.fills.length,
    bands: geometry.fills.reduce((sum, fill) => sum + fill.bandCount, 0),
    segments: geometry.fills.reduce((sum, fill) => sum + fill.segmentCount, 0),
  };
  preflight.push(entry);
  if (!geometry.supported) failures.push(`${probe.file}: geometry unsupported: ${geometry.reasons.join(',')}`);
  if (geometry.fills.length === 0) failures.push(`${probe.file}: geometry produced no fills`);
  if (entry.segments === 0) failures.push(`${probe.file}: geometry produced no segments`);
}

const server = await startWorkspaceServer();
const browser = await launchGpuBrowser();
const page = await browser.newPage();
await page.setViewport({ width: 900, height: 700 });
const pageErrors = [];
page.on('pageerror', (error) => pageErrors.push(String(error)));
page.on('console', (message) => {
  if (message.type() === 'error') pageErrors.push(message.text());
});

await page.goto(`${server.url}/runtime/gpu-probe.html`, {
  waitUntil: 'load',
  timeout: 20_000,
});
await page.waitForFunction('window.__gpuProbeReady === true', { timeout: 20_000 });

const results = [];
let adapter = null;
for (const probe of PROBES) {
  const stem = `${basename(probe.file, extname(probe.file))}-${probe.width}-${probe.samples}`;
  const result = await page.evaluate((args) => window.__gpuProbe.run(args), {
    url: `${server.url}/${probe.file}`,
    width: probe.width,
    samples: probe.samples,
  });
  if (!result.supported) {
    failures.push(`${probe.file}@${probe.width}: ${result.reasons.join(',')}`);
    results.push({ name: stem, supported: false, reasons: result.reasons });
    continue;
  }
  if (result.pipelineError) failures.push(`${stem}: ${result.pipelineError}`);
  if (result.validationError) failures.push(`${stem}: ${result.validationError}`);
  adapter = adapter || result.adapter;

  const cpuPath = join(OUT, `${stem}-cpu.png`);
  const gpuPath = join(OUT, `${stem}-gpu.png`);
  writeFileSync(cpuPath, dataUrlToBuffer(result.cpuPng));
  writeFileSync(gpuPath, dataUrlToBuffer(result.gpuPng));

  const cpu = decodePNG(readFileSync(cpuPath));
  const gpu = decodePNG(readFileSync(gpuPath));
  const width = Math.min(cpu.width, gpu.width);
  const height = Math.min(cpu.height, gpu.height);
  const metrics = compareRGBA(cpu.data, gpu.data, width, height);

  const entry = {
    name: stem,
    file: probe.file,
    width,
    height,
    samples: probe.samples,
    fills: result.fills,
    bands: result.bands,
    segments: result.segments,
    cpuMs: +result.cpuMs.toFixed(2),
    gpuMs: +result.gpuMs.toFixed(2),
    metrics,
    cpuPng: cpuPath,
    gpuPng: gpuPath,
  };
  results.push(entry);

  for (const [key, limit] of Object.entries(THRESHOLDS)) {
    const bad = key === 'ssim' ? metrics[key] < limit : metrics[key] > limit;
    if (bad) failures.push(`${stem}: ${key} ${metrics[key]} misses ${limit}`);
  }
}

if (pageErrors.length) failures.push(...pageErrors);

const report = {
  ok: failures.length === 0,
  adapter,
  thresholds: THRESHOLDS,
  preflight,
  results,
  failures,
};
writeFileSync(join(OUT, 'report.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));

await browser.close();
await server.close();
if (!report.ok) process.exit(1);
