#!/usr/bin/env node
// Emit cumulative prefixes of a document's top-level children so z-order
// regressions can be bisected: the first prefix whose score drops names the
// sibling responsible.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { parseSvg } from '../engine/src/document.js';

const [src, outDir, stepsArg] = process.argv.slice(2);
const doc = parseSvg(readFileSync(src, 'utf8'));
const steps = (stepsArg || '1,2,3,4,6,8,12,20,30').split(',').map(Number);
const container = process.env.CONTAINER ? (doc.idMap.get(process.env.CONTAINER) || doc.root) : doc.root;
const kids = container.children.filter((c) => c.kind === 'element');
const defs = doc.root.children.filter((c) => c.kind === 'element' && ['defs', 'style'].includes(c.local));
const drawn = kids.filter((c) => !['defs', 'style'].includes(c.local));
mkdirSync(outDir, { recursive: true });

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
const ser = (el) => {
  const attrs = Object.entries(el.attrs).map(([k, v]) => ` ${k}="${esc(v)}"`).join('');
  const inner = (el.children || []).filter((c) => c.kind === 'element').map(ser).join('');
  return inner ? `<${el.name}${attrs}>${inner}</${el.name}>` : `<${el.name}${attrs}/>`;
};
const ns = Object.entries(doc.root.attrs).filter(([k]) => k.startsWith('xmlns')).map(([k, v]) => ` ${k}="${esc(v)}"`).join('');
const vb = doc.viewBox ? ` viewBox="${doc.viewBox.join(' ')}"` : '';
for (const n of steps) {
  if (n > drawn.length) continue;
  const body = `${defs.map(ser).join('')}\n<rect width="${doc.width}" height="${doc.height}" fill="#ffffff"/>\n${drawn.slice(0, n).map(ser).join('\n')}`;
  writeFileSync(`${outDir}/z${String(n).padStart(3, '0')}.svg`,
    `<svg${ns} width="${doc.width}" height="${doc.height}"${vb}>${body}</svg>`);
}
console.log('wrote', steps.filter((n) => n <= drawn.length).length, 'prefixes of', drawn.length, 'top-level elements');
