#!/usr/bin/env node
// Self-contained comparison: render, export the reference, decode, measure and
// write all three images in one pass. No shared path logic with parity.mjs.
//
//   node tools/compare.mjs <svg> [--width=800] [--out=out/compare]
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, basename } from 'node:path';
import { createHash } from 'node:crypto';

import { parseSvg } from '../engine/src/document.js';
import { renderFile } from './render.mjs';
import { decodePNG } from '../engine/src/png-decode.js';
import { encodePNG } from '../engine/src/png.js';
import { inkscapeBin } from './inkscape.mjs';

const svgPath = process.argv[2];
const arg = (n, d) => {
  const hit = process.argv.find((a) => a.startsWith(`--${n}=`));
  return hit ? hit.slice(n.length + 3) : d;
};
const width = Number.parseInt(arg('width', '800'), 10);
const outDir = arg('out', 'out/compare');
const inkscape = inkscapeBin();

mkdirSync(outDir, { recursive: true });
const stem = basename(svgPath, '.svg');
const doc = parseSvg(readFileSync(svgPath, 'utf8'));
const targetWidth = Math.min(width, Math.max(1, Math.round(doc.width)));
const scale = targetWidth / doc.width;

const result = renderFile(svgPath, { scale, background: null });
const ourPath = join(outDir, `${stem}-ours.png`);
writeFileSync(ourPath, result.png);
// Prove the file on disk is the render we are about to score.
const onDisk = readFileSync(ourPath);
const digest = (b) => createHash('sha256').update(b).digest('hex').slice(0, 12);
if (digest(onDisk) !== digest(result.png)) throw new Error('write verification failed');

const refPath = join(outDir, `${stem}-ref.png`);
execFileSync(inkscape, ['--export-type=png', `--export-filename=${refPath}`, `--export-width=${targetWidth}`, svgPath], { stdio: 'ignore', timeout: 180000 });
const ref = decodePNG(readFileSync(refPath));
const our = result.image;

const w = Math.min(ref.width, our.width);
const h = Math.min(ref.height, our.height);
const overWhite = (img, i) => {
  const a = img.data[i + 3] / 255;
  return [0, 1, 2].map((c) => img.data[i + c] * a + 255 * (1 - a));
};
let sum = 0, sq = 0, over48 = 0, n = 0;
const diff = new Uint8ClampedArray(w * h * 4);
for (let y = 0; y < h; y++) {
  for (let x = 0; x < w; x++) {
    const i = (y * ref.width + x) * 4, j = (y * our.width + x) * 4;
    const a = overWhite(ref, i), b = overWhite(our, j);
    let worst = 0;
    for (let c = 0; c < 3; c++) {
      const d = Math.abs(a[c] - b[c]);
      sum += d; sq += d * d; n++;
      if (d > worst) worst = d;
    }
    if (worst > 48) over48++;
    const o = (y * w + x) * 4;
    const v = 255 - Math.min(255, worst * 3);
    diff[o] = 255; diff[o + 1] = v; diff[o + 2] = v; diff[o + 3] = 255;
  }
}
writeFileSync(join(outDir, `${stem}-diff.png`), encodePNG(diff, w, h));
const pixels = w * h;
console.log(JSON.stringify({
  width: w, height: h,
  mae: +(sum / n).toFixed(3),
  rmse: +Math.sqrt(sq / n).toFixed(3),
  pctOver48: +((over48 / pixels) * 100).toFixed(2),
  ours: ourPath, ref: refPath, diff: join(outDir, `${stem}-diff.png`),
}, null, 2));
