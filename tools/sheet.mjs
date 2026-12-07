// Compose a reference / ours / difference contact sheet from a parity run.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { decodePNG } from '../engine/src/png-decode.js';
import { encodePNG } from '../engine/src/png.js';

const [outDir, outFile, ...names] = process.argv.slice(2);
const cellW = 300;
const pad = 10;
const labelH = 0;

const fit = (img) => {
  const scale = cellW / img.width;
  const w = cellW;
  const h = Math.max(1, Math.round(img.height * scale));
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const sx = Math.min(img.width - 1, Math.floor(x / scale));
      const sy = Math.min(img.height - 1, Math.floor(y / scale));
      const si = (sy * img.width + sx) * 4;
      const di = (y * w + x) * 4;
      const a = img.data[si + 3] / 255;
      data[di] = img.data[si] * a + 255 * (1 - a);
      data[di + 1] = img.data[si + 1] * a + 255 * (1 - a);
      data[di + 2] = img.data[si + 2] * a + 255 * (1 - a);
      data[di + 3] = 255;
    }
  }
  return { width: w, height: h, data };
};

const rows = names.map((name) => ({
  ref: fit(decodePNG(readFileSync(join(outDir, 'ref', `${name}.png`)))),
  ours: fit(decodePNG(readFileSync(join(outDir, 'ours', `${name}.png`)))),
  diff: existsSync(join(outDir, 'diff', `${name}.png`)) ? fit(decodePNG(readFileSync(join(outDir, 'diff', `${name}.png`)))) : null,
}));

const rowH = Math.max(...rows.map((r) => r.ref.height)) + pad;
const width = cellW * 3 + pad * 4;
const height = rowH * rows.length + pad;
const sheet = { width, height, data: new Uint8ClampedArray(width * height * 4).fill(255) };

const blit = (img, ox, oy) => {
  for (let y = 0; y < img.height; y++) {
    for (let x = 0; x < img.width; x++) {
      const si = (y * img.width + x) * 4;
      const di = ((oy + y) * width + (ox + x)) * 4;
      sheet.data[di] = img.data[si];
      sheet.data[di + 1] = img.data[si + 1];
      sheet.data[di + 2] = img.data[si + 2];
      sheet.data[di + 3] = 255;
    }
  }
};

rows.forEach((row, i) => {
  const y = pad + i * rowH;
  blit(row.ref, pad, y);
  blit(row.ours, pad * 2 + cellW, y);
  if (row.diff) blit(row.diff, pad * 3 + cellW * 2, y);
});

writeFileSync(outFile, encodePNG(sheet.data, sheet.width, sheet.height));
console.log(outFile, `${sheet.width}x${sheet.height}`);
