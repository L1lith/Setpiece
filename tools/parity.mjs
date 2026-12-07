#!/usr/bin/env node
// Parity harness: render each corpus file with Inkscape and with the engine,
// then measure the difference in pixels.
//
//   node tools/parity.mjs [--dir=corpus/inkscape] [--width=760] [--out=out/parity]
//
// Ground truth is `inkscape --export-type=png` at a fixed pixel width, so both
// sides are compared at identical resolution. Metrics are computed against a
// white background because that is how these documents are viewed, and a
// transparent-vs-white alpha difference would otherwise dominate.

import { readdirSync, writeFileSync, mkdirSync, existsSync, statSync, renameSync, unlinkSync } from 'node:fs';

// Write through a temp file and verify the result landed. A silently stale
// output file invalidated a batch of measurements once; never again.
function atomicWrite(path, data) {
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, data);
  renameSync(tmp, path);
  const st = statSync(path);
  if (!st.size) throw new Error(`output ${path} is empty`);
  return st.mtimeMs;
}
import { execFileSync } from 'node:child_process';
import { join, basename } from 'node:path';
import { performance } from 'node:perf_hooks';

import { parseSvg } from '../engine/src/document.js';
import { renderFile } from './render.mjs';
import { decodePNG } from '../engine/src/png-decode.js';
import { encodePNG } from '../engine/src/png.js';
import { resolveInkscape } from './inkscape.mjs';

const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const hit = args.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : fallback;
};

const dir = flag('dir', 'corpus/inkscape');
const outDir = flag('out', 'out/parity');
const width = Number.parseInt(flag('width', '760'), 10);
const only = flag('only', null);
const timeoutMs = Number.parseInt(flag('timeout', '180000'), 10);

mkdirSync(outDir, { recursive: true });
mkdirSync(join(outDir, 'ref'), { recursive: true });
mkdirSync(join(outDir, 'ours'), { recursive: true });
mkdirSync(join(outDir, 'diff'), { recursive: true });

function overWhite(data, i) {
  const a = data[i + 3] / 255;
  return [
    data[i] * a + 255 * (1 - a),
    data[i + 1] * a + 255 * (1 - a),
    data[i + 2] * a + 255 * (1 - a),
  ];
}

function luminance(data, i) {
  const [r, g, b] = overWhite(data, i);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** Global SSIM over 8x8 windows, averaged. */
function ssim(a, b, w, h) {
  const block = 8;
  let total = 0;
  let count = 0;
  const C1 = (0.01 * 255) ** 2;
  const C2 = (0.03 * 255) ** 2;
  for (let by = 0; by + block <= h; by += block) {
    for (let bx = 0; bx + block <= w; bx += block) {
      let sa = 0;
      let sb = 0;
      let saa = 0;
      let sbb = 0;
      let sab = 0;
      for (let y = 0; y < block; y++) {
        for (let x = 0; x < block; x++) {
          const i = ((by + y) * w + (bx + x)) * 4;
          const va = luminance(a, i);
          const vb = luminance(b, i);
          sa += va; sb += vb; saa += va * va; sbb += vb * vb; sab += va * vb;
        }
      }
      const n = block * block;
      const ma = sa / n;
      const mb = sb / n;
      const va = saa / n - ma * ma;
      const vb = sbb / n - mb * mb;
      const cov = sab / n - ma * mb;
      total += ((2 * ma * mb + C1) * (2 * cov + C2)) / ((ma * ma + mb * mb + C1) * (va + vb + C2));
      count++;
    }
  }
  return count ? total / count : 0;
}

function compare(ours, ref) {
  const w = Math.min(ours.width, ref.width);
  const h = Math.min(ours.height, ref.height);
  let sumAbs = 0;
  let sumSq = 0;
  let over16 = 0;
  let over48 = 0;
  let maxDiff = 0;
  const diff = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const oi = (y * ours.width + x) * 4;
      const ri = (y * ref.width + x) * 4;
      const [or, og, ob] = overWhite(ours.data, oi);
      const [rr, rg, rb] = overWhite(ref.data, ri);
      const d0 = Math.abs(or - rr);
      const d1 = Math.abs(og - rg);
      const d2 = Math.abs(ob - rb);
      const d = Math.max(d0, d1, d2);
      sumAbs += d0 + d1 + d2;
      sumSq += d0 * d0 + d1 * d1 + d2 * d2;
      if (d > 16) over16++;
      if (d > 48) over48++;
      if (d > maxDiff) maxDiff = d;
      const o = (y * w + x) * 4;
      // Heat: grey where identical, red where different.
      const v = 255 - Math.min(255, d * 3);
      diff[o] = 255;
      diff[o + 1] = v;
      diff[o + 2] = v;
      diff[o + 3] = 255;
    }
  }
  const pixels = w * h;
  return {
    width: w,
    height: h,
    mae: sumAbs / (pixels * 3),
    rmse: Math.sqrt(sumSq / (pixels * 3)),
    pctOver16: (over16 / pixels) * 100,
    pctOver48: (over48 / pixels) * 100,
    maxDiff,
    ssim: ssim(ours.data, ref.data, w, h),
    diff,
  };
}

/** Box-filter downscale so the report stays a reasonable size. */
function thumbnail(image, maxWidth) {
  if (image.width <= maxWidth) return image;
  const scale = maxWidth / image.width;
  const w = Math.max(1, Math.round(image.width * scale));
  const h = Math.max(1, Math.round(image.height * scale));
  const data = new Uint8ClampedArray(w * h * 4);
  const fx = image.width / w;
  const fy = image.height / h;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let r = 0; let g = 0; let b = 0; let a = 0; let n = 0;
      const x0 = Math.floor(x * fx);
      const x1 = Math.min(image.width, Math.floor((x + 1) * fx));
      const y0 = Math.floor(y * fy);
      const y1 = Math.min(image.height, Math.floor((y + 1) * fy));
      for (let yy = y0; yy < y1; yy++) {
        for (let xx = x0; xx < x1; xx++) {
          const i = (yy * image.width + xx) * 4;
          r += image.data[i]; g += image.data[i + 1]; b += image.data[i + 2]; a += image.data[i + 3];
          n++;
        }
      }
      const o = (y * w + x) * 4;
      data[o] = r / n; data[o + 1] = g / n; data[o + 2] = b / n; data[o + 3] = a / n;
    }
  }
  return { width: w, height: h, data };
}

// Reference build: newest Inkscape available, never older than 1.4. See
// tools/inkscape.mjs — a silent fall back to 1.2.2 already cost one wrong
// conclusion, so the version is printed and recorded in report.json.
let reference = null;
try {
  reference = resolveInkscape();
} catch (error) {
  console.error(`parity: ${error.message}`);
}
const INKSCAPE = reference ? reference.bin : null;
const hasInkscape = Boolean(reference);
if (reference) {
  console.log(`reference: Inkscape ${reference.version}  (${reference.bin})`);
}

const files = readdirSync(dir).filter((f) => /\.svg$/i.test(f) && (!only || f.includes(only))).sort();
const rows = [];

for (const file of files) {
  const path = join(dir, file);
  const stem = basename(file, '.svg');
  const refPath = join(outDir, 'ref', `${stem}.png`);
  const ourPath = join(outDir, 'ours', `${stem}.png`);
  const row = { file, stem };

  try {
    const source = (await import('node:fs')).readFileSync(path, 'utf8');
    const doc = parseSvg(source);
    const targetWidth = Math.min(width, Math.max(1, Math.round(doc.width)));
    const scale = targetWidth / doc.width;
    row.docWidth = doc.width;
    row.docHeight = doc.height;

    const t0 = performance.now();
    const result = renderFile(path, { scale, background: 'none' });
    row.renderMs = performance.now() - t0;
    const writtenAt = atomicWrite(ourPath, result.png);
    if (!(writtenAt > t0 - 1000)) throw new Error('output not refreshed');
    row.unsupported = result.compiled.unsupported;

    if (!hasInkscape) {
      row.status = 'no-inkscape';
      rows.push(row);
      continue;
    }

    const t1 = performance.now();
    execFileSync(INKSCAPE, [
      '--export-type=png',
      `--export-filename=${refPath}`,
      `--export-width=${targetWidth}`,
      path,
    ], { stdio: 'ignore', timeout: timeoutMs });
    row.inkscapeMs = performance.now() - t1;
    if (!existsSync(refPath)) throw new Error('inkscape produced no file');

    const ref = decodePNG((await import('node:fs')).readFileSync(refPath));
    const metrics = compare(result.image, ref);
    row.metrics = {
      mae: metrics.mae,
      rmse: metrics.rmse,
      pctOver16: metrics.pctOver16,
      pctOver48: metrics.pctOver48,
      ssim: metrics.ssim,
      maxDiff: metrics.maxDiff,
    };
    row.similarity = Math.max(0, 1 - metrics.rmse / 128);
    writeFileSync(join(outDir, 'diff', `${stem}.png`), encodePNG(metrics.diff, metrics.width, metrics.height));
    row.thumbOurs = thumbnail(result.image, 240);
    row.thumbRef = thumbnail(ref, 240);
    row.thumbDiff = thumbnail({ width: metrics.width, height: metrics.height, data: metrics.diff }, 240);
    row.status = 'ok';
  } catch (error) {
    row.status = 'error';
    row.error = String(error.message || error).slice(0, 200);
  }
  rows.push(row);
  const m = row.metrics;
  console.log(
    `${row.status === 'ok' ? 'ok  ' : row.status.padEnd(4)} ${file.padEnd(34)} ` +
    (m ? `SSIM ${m.ssim.toFixed(4)}  MAE ${m.mae.toFixed(1).padStart(5)}  ` +
      `>16 ${m.pctOver16.toFixed(2).padStart(6)}%  >48 ${m.pctOver48.toFixed(2).padStart(6)}%  ` +
      `ours ${row.renderMs.toFixed(0).padStart(5)}ms  inkscape ${row.inkscapeMs.toFixed(0).padStart(5)}ms`
      : (row.error || 'no reference')),
  );
}

// --- report -----------------------------------------------------------------

const b64 = (img) => `data:image/png;base64,${encodePNG(img.data, img.width, img.height).toString('base64')}`;
const scored = rows.filter((r) => r.metrics);
const mean = (values) => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : 0);

const summary = {
  generatedAt: new Date().toISOString(),
  reference: reference ? { version: reference.version, bin: reference.bin } : null,
  files: rows.length,
  withReference: scored.length,
  meanSsim: mean(scored.map((r) => r.metrics.ssim)),
  medianMae: (() => {
    const v = scored.map((r) => r.metrics.mae).sort((a, b) => a - b);
    return v.length ? v[Math.floor(v.length / 2)] : 0;
  })(),
  meanOver48: mean(scored.map((r) => r.metrics.pctOver48)),
  rows: rows.map(({ thumbOurs, thumbRef, thumbDiff, ...rest }) => rest),
};
writeFileSync(join(outDir, 'report.json'), JSON.stringify(summary, null, 2));

const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Inkscape parity</title>
<style>
 body{font:13px/1.45 ui-sans-serif,system-ui,sans-serif;margin:0;padding:24px;background:#0f1012;color:#e8e8ea}
 h1{font-size:17px;font-weight:600;margin:0 0 4px}
 .sub{color:#9a9aa2;margin-bottom:20px}
 table{border-collapse:collapse;width:100%}
 th,td{padding:8px 10px;text-align:left;border-bottom:1px solid #24252a;vertical-align:middle}
 th{color:#9a9aa2;font-weight:500;font-size:12px;text-transform:uppercase;letter-spacing:.04em}
 .num{font-variant-numeric:tabular-nums;text-align:right}
 .imgs{display:flex;gap:6px}
 .imgs img{display:block;border-radius:3px;background:#fff;height:70px;width:auto}
 .good{color:#4ade80}.mid{color:#fbbf24}.bad{color:#f87171}
 .err{color:#f87171}
</style></head><body>
<h1>Inkscape parity</h1>
<div class="sub">${summary.withReference}/${summary.files} documents compared &middot;
 mean SSIM ${summary.meanSsim.toFixed(4)} &middot; median MAE ${summary.medianMae.toFixed(2)} &middot;
 mean pixels &gt;48 ${summary.meanOver48.toFixed(2)}%</div>
<table><thead><tr>
<th>Document</th><th>Reference</th><th>Ours</th><th>Difference</th>
<th class="num">SSIM</th><th class="num">MAE</th><th class="num">&gt;48</th><th class="num">Render</th><th>Gaps</th>
</tr></thead><tbody>
${rows.map((r) => {
  const m = r.metrics;
  const cls = m ? (m.ssim > 0.98 ? 'good' : m.ssim > 0.9 ? 'mid' : 'bad') : 'err';
  return `<tr>
  <td>${r.file}</td>
  <td><div class="imgs">${r.thumbRef ? `<img src="${b64(r.thumbRef)}" alt="">` : ''}</div></td>
  <td><div class="imgs">${r.thumbOurs ? `<img src="${b64(r.thumbOurs)}" alt="">` : ''}</div></td>
  <td><div class="imgs">${r.thumbDiff ? `<img src="${b64(r.thumbDiff)}" alt="">` : ''}</div></td>
  <td class="num ${cls}">${m ? m.ssim.toFixed(4) : '&ndash;'}</td>
  <td class="num">${m ? m.mae.toFixed(1) : '&ndash;'}</td>
  <td class="num">${m ? m.pctOver48.toFixed(2) + '%' : '&ndash;'}</td>
  <td class="num">${r.renderMs ? r.renderMs.toFixed(0) + 'ms' : '&ndash;'}</td>
  <td>${r.status === 'error' ? `<span class="err">${r.error}</span>` : (r.unsupported || []).map((u) => `${u.feature}&times;${u.count}`).join(', ')}</td>
  </tr>`;
}).join('\n')}
</tbody></table></body></html>`;
writeFileSync(join(outDir, 'index.html'), html);

console.log(`\n${summary.withReference}/${summary.files} compared  mean SSIM ${summary.meanSsim.toFixed(4)}  ` +
  `median MAE ${summary.medianMae.toFixed(2)}  mean >48 ${summary.meanOver48.toFixed(2)}%`);
console.log(`report: ${join(outDir, 'index.html')}`);
