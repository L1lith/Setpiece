#!/usr/bin/env node
// Attribute rendering error to top-level elements: render each child alone and
// compare only the pixels it covers.
import { readFileSync } from 'node:fs';
import { parseSvg, buildScene } from '../engine/src/document.js';
import { compileScene } from '../engine/src/compile.js';
import { rasterize } from '../engine/src/raster/cpu.js';
import { decodePNG } from '../engine/src/png-decode.js';

const [svgPath, refPath, widthArg] = process.argv.slice(2);
const width = Number.parseInt(widthArg || '800', 10);
const src = readFileSync(svgPath, 'utf8');
const doc = parseSvg(src);
const scale = width / doc.width;
const W = Math.round(doc.width * scale);
const H = Math.round(doc.height * scale);
const ref = decodePNG(readFileSync(refPath));

const layers = (node, out = [], depth = 0) => {
  for (const child of node.children || []) {
    if (depth === 0) out.push(child);
    else layers(child, out, depth + 1);
  }
  return out;
};
const scene = buildScene(parseSvg(src), { viewMatrix: [scale, 0, 0, scale, 0, 0] });
const children = scene.children.flatMap((c) => (c.children && c.children.length ? c.children : [c]));

const results = [];
for (const child of children) {
  const compiled = compileScene({ ...scene, children: [child] }, {});
  const out = rasterize(compiled.commands, W, H, { background: null });
  let sum = 0; let n = 0;
  for (let i = 0; i < out.data.length; i += 4) {
    const a = out.data[i + 3] / 255;
    if (a < 0.05) continue;
    const [r, g, b] = [out.data[i], out.data[i + 1], out.data[i + 2]];
    const [rr, rg, rb] = [ref.data[i], ref.data[i + 1], ref.data[i + 2]];
    sum += Math.abs(r - rr) + Math.abs(g - rg) + Math.abs(b - rb);
    n += 3;
  }
  if (n === 0) continue;
  results.push({ label: child.label || child.id || child.tag, msd: sum / n, pixels: n / 3 });
}
results.sort((a, b) => b.msd - a.msd);
for (const r of results.slice(0, 8)) {
  console.log(`${r.msd.toFixed(1).padStart(6)}  ${String(r.pixels).padStart(8)}px  ${r.label}`);
}
