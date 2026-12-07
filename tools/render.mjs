#!/usr/bin/env node
// Render an SVG/Inkscape document to PNG with the CPU backend.
//
//   node tools/render.mjs input.svg out.png [--scale=2] [--background=white|none] [--json]

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { parseSvg, buildScene } from '../engine/src/document.js';
import { encodePNG } from '../engine/src/png.js';
import * as M from '../engine/src/matrix.js';
import { decodeImageHref } from './image.mjs';
import { renderFrame } from '../engine/src/frame.js';

export function renderFile(path, options = {}) {
  const source = readFileSync(path, 'utf8');
  return renderSource(source, options);
}

export function renderSource(source, options = {}) {
  const scale = options.scale || 1;
  const doc = parseSvg(source, options);
  // With a camera the artwork's user units become world units, so the tree is
  // built without the viewBox-to-pixel mapping and the camera owns the screen.
  const viewMatrix = options.camera ? M.identity() : M.scale(scale);
  const t0 = performance.now();
  const scene = buildScene(doc, {
    viewMatrix,
    space: options.camera ? 'user' : 'device',
    decodeImage: options.decodeImage || decodeImageHref,
  });
  const t1 = performance.now();
  const result = renderScene(scene, {
    ...options,
    width: Math.max(1, Math.round(options.width || doc.width * scale)),
    height: Math.max(1, Math.round(options.height || doc.height * scale)),
  });
  return { ...result, doc, timings: { parseAndStyle: t1 - t0, ...result.timings, total: performance.now() - t0 } };
}

/**
 * Render an already-built scene and encode the result.
 *
 * The frame loop itself lives in `engine/src/frame.js` so the browser viewer
 * and the command-line tools run exactly the same code; only PNG encoding is
 * Node-specific and stays here.
 */
export function renderScene(scene, options = {}) {
  const result = renderFrame(scene, options);
  return {
    ...result,
    png: encodePNG(result.image.data, result.image.width, result.image.height),
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2).filter((a) => !a.startsWith('--'));
  const flags = new Map(
    process.argv.slice(2).filter((a) => a.startsWith('--')).map((a) => {
      const [k, v] = a.replace(/^--/, '').split('=');
      return [k, v ?? true];
    }),
  );
  if (args.length < 1) {
    console.error('usage: node tools/render.mjs <input.svg> [out.png] [--scale=2] [--background=white]');
    process.exit(2);
  }
  const input = args[0];
  const output = args[1] || input.replace(/\.svg$/i, '') + '.png';
  mkdirSync(dirname(output), { recursive: true });
  const result = renderFile(input, {
    scale: flags.has('scale') ? Number.parseFloat(flags.get('scale')) : 1,
    background: flags.get('background') || 'none',
  });
  writeFileSync(output, result.png);
  if (flags.has('json')) {
    console.log(JSON.stringify({
      width: result.width,
      height: result.height,
      timings: result.timings,
      unsupported: result.compiled.unsupported,
      diagnostics: result.compiled.diagnostics.slice(0, 40),
      commands: result.compiled.commands.length,
    }, null, 2));
  } else {
    console.log(`${output}  ${result.width}x${result.height}  ` +
      `style ${result.timings.parseAndStyle.toFixed(1)}ms  ` +
      `compile ${result.timings.compile.toFixed(1)}ms  ` +
      `raster ${result.timings.raster.toFixed(1)}ms`);
    if (result.compiled.unsupported.length) {
      console.log('unsupported:', result.compiled.unsupported.map((u) => `${u.feature} x${u.count}`).join(', '));
    }
  }
}
