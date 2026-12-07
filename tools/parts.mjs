#!/usr/bin/env node
// Inspect and exercise the parts of a document.
//
//   node tools/parts.mjs <svg>                       list addressable parts
//   node tools/parts.mjs <svg> --json                machine-readable listing
//   node tools/parts.mjs <svg> --verify              zero-delta recomposition is exact
//   node tools/parts.mjs <svg> --check <part> [--at X,Y] [--rotate DEG] [--scale S]
//
// `--verify` is the invariant the whole part model rests on: recomposing the
// matrix chain from stored locals must reproduce every built matrix exactly.
// A node that fails it makes animation drift frame by frame.
//
// `--check` is the oracle for part transforms. A delta applied to a part must
// render identically to the same transform authored into the SVG, which is a
// document Inkscape can render — so the transform path is checked against
// Inkscape through the 2D path instead of against itself.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import { execFileSync } from 'node:child_process';

import { parseSvg, buildScene } from '../engine/src/document.js';
import { collectParts, applyPartTransforms, verifyLocals, partBounds } from '../engine/src/parts.js';
import { renderFile } from './render.mjs';
import { decodePNG } from '../engine/src/png-decode.js';
import { inkscapeBin } from './inkscape.mjs';
import * as M from '../engine/src/matrix.js';

const args = process.argv.slice(2);
const positional = args.filter((a) => !a.startsWith('--'));
const flag = (name, fallback) => {
  const i = args.findIndex((a) => a === `--${name}` || a.startsWith(`--${name}=`));
  if (i === -1) return fallback;
  const a = args[i];
  if (a.includes('=')) return a.slice(a.indexOf('=') + 1);
  const next = args[i + 1];
  return next && !next.startsWith('--') ? next : true;
};
const has = (name) => args.some((a) => a === `--${name}` || a.startsWith(`--${name}=`));

const file = positional[0];
if (!file) {
  console.error('usage: node tools/parts.mjs <svg> [--json|--verify|--check <part>]');
  process.exit(2);
}
const source = readFileSync(file, 'utf8');
const doc = parseSvg(source);
const scene = buildScene(doc, {});
const parts = collectParts(scene);

if (has('json')) {
  console.log(JSON.stringify({
    file,
    width: doc.width,
    height: doc.height,
    parts: parts.map((part) => ({
      ...part,
      deviceBounds: partBounds(scene, part.key),
    })),
  }, null, 2));
  process.exit(0);
}

if (has('verify')) {
  const result = verifyLocals(scene);
  console.log(`${file}: ${result.checked} nodes, ${result.mismatched.length} inexact`);
  for (const bad of result.mismatched.slice(0, 20)) {
    console.log(`  ${bad.path}  (${bad.delta.toExponential(2)})`);
  }
  process.exit(result.mismatched.length ? 1 : 0);
}

const checkPart = flag('check', null);
if (checkPart) {
  const key = typeof checkPart === 'string' && checkPart !== true ? checkPart : null;
  if (!key) {
    console.error('--check needs a part key; run without it to list them');
    process.exit(2);
  }
  const at = flag('at', null);
  const rotate = Number(flag('rotate', 0)) || 0;
  const scale = has('scale') ? Number(flag('scale', 1)) : 1;
  const [px, py] = at ? String(at).split(',').map(Number) : [0, 0];
  const delta = M.multiply(
    M.multiply(M.translate(px, py), M.rotate(rotate)),
    M.scale(scale, scale),
  );

  // 1. Our render with the delta applied at the part.
  const ours = renderFile(file, { scale: 1, background: null, transforms: { [key]: delta } });

  // 2. The same transform authored into the source, rendered the same way.
  const edited = prependTransform(source, key, delta);
  const scratch = join('out', 'parts', `${basename(file, '.svg')}-${key}-authored.svg`);
  mkdirSync(join('out', 'parts'), { recursive: true });
  writeFileSync(scratch, edited);
  const authored = renderFile(scratch, { scale: 1, background: null });

  // 3. Both against Inkscape on the authored document, so the comparison is
  //    anchored to the same oracle the parity suite uses.
  const width = Math.max(1, Math.round(ours.width));
  const refPath = join('out', 'parts', `${basename(file, '.svg')}-${key}-ref.png`);
  execFileSync(inkscapeBin(), [
    '--export-type=png', `--export-filename=${refPath}`, `--export-width=${width}`, scratch,
  ], { stdio: 'ignore', timeout: 180000 });
  const ref = decodePNG(readFileSync(refPath));

  const vsAuthored = deltaStats(ours.image, authored.image);
  const vsInkscape = deltaStats(ours.image, ref);
  console.log(`part   ${key}`);
  console.log(`delta  translate ${px},${py} rotate ${rotate} scale ${scale}`);
  console.log(`ours vs authored-source   max ${vsAuthored.max}  differ ${vsAuthored.differ} px`);
  console.log(`ours vs inkscape          max ${vsInkscape.max}  differ ${vsInkscape.differ} px` +
    `  (mean |d| ${vsInkscape.mean.toFixed(3)})`);
  console.log(`timings  parts ${ours.timings.parts.toFixed(2)}ms  compile ${ours.timings.compile.toFixed(1)}ms` +
    `  raster ${ours.timings.raster.toFixed(1)}ms`);
  process.exit(vsAuthored.max === 0 ? 0 : 1);
}

// --- listing ----------------------------------------------------------------

const width = 6;
console.log(`${file}  ${Math.round(doc.width)}x${Math.round(doc.height)}  ${parts.length} parts`);
for (const part of parts) {
  const name = part.id && part.label && part.label !== part.id
    ? `${part.id} "${part.label}"`
    : part.id || `"${part.label}" (label)`;
  const box = partBounds(scene, part.key);
  const extent = box ? `[${box.map((v) => Math.round(v)).join(', ')}]` : '';
  console.log(`  ${part.kind.padEnd(width)} ${String(part.tag).padEnd(6)} ${name}` +
    `  depth ${part.depth}  ${extent}`);
}
if (!parts.length) {
  console.log('  no parts: nothing in this document carries an id or an inkscape:label');
}

// --- helpers ----------------------------------------------------------------

function prependTransform(svg, id, matrix) {
  const m = `matrix(${matrix.map((v) => Number(v.toFixed(9))).join(' ')})`;
  const tag = new RegExp(`<(g|path|rect|circle|ellipse|polygon|polyline|line|image|text|use)\\b[^>]*\\bid="${escapeRe(id)}"[^>]*>`);
  const hit = tag.exec(svg);
  if (!hit) throw new Error(`no element with id="${id}"`);
  let open = hit[0];
  if (/\btransform="/.test(open)) {
    open = open.replace(/\btransform="/, `transform="${m} `);
  } else {
    open = open.replace(/(\s*\/?>)$/, ` transform="${m}"$1`);
  }
  return svg.slice(0, hit.index) + open + svg.slice(hit.index + hit[0].length);
}

function escapeRe(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function deltaStats(a, b) {
  const w = Math.min(a.width, b.width);
  const h = Math.min(a.height, b.height);
  const over = (img, i) => {
    const al = img.data[i + 3] / 255;
    return [0, 1, 2].map((c) => img.data[i + c] * al + 255 * (1 - al));
  };
  let max = 0;
  let sum = 0;
  let differ = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * a.width + x) * 4;
      const j = (y * b.width + x) * 4;
      const A = over(a, i);
      const B = over(b, j);
      let d = 0;
      for (let c = 0; c < 3; c++) {
        const dd = Math.abs(A[c] - B[c]);
        sum += dd;
        if (dd > d) d = dd;
      }
      if (d > 0.5) differ++;
      if (d > max) max = Math.round(d);
    }
  }
  return { max, differ, mean: sum / (w * h * 3) };
}
