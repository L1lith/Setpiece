#!/usr/bin/env node
// Render one element of a document in isolation, keeping its ancestor chain so
// inherited transforms survive. Every top-level <defs>/<style> is carried over
// whole rather than chasing url(#id) references, because a half-resolved def
// tree silently produces a blank document that scores a perfect zero.
//
//   node tools/isolate.mjs <src.svg> <id> <out.svg>
import { readFileSync, writeFileSync } from 'node:fs';
import { parseSvg } from '../engine/src/document.js';

const [src, id, out] = process.argv.slice(2);
const doc = parseSvg(readFileSync(src, 'utf8'));

const parent = new Map();
const index = (n, p) => {
  for (const c of n.children || []) {
    if (c.kind !== 'element') continue;
    parent.set(c, n);
    index(c, n);
  }
};
index(doc.root, doc.root);

const target = doc.idMap.get(id);
if (!target) {
  console.error('no such id', id);
  process.exit(1);
}

const chain = [];
for (let el = target; el && el !== doc.root; el = parent.get(el)) chain.unshift(el);
if (!chain.length) {
  console.error('target is not inside the tree', id);
  process.exit(1);
}

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
const attrsOf = (el) => Object.entries(el.attrs || {}).map(([k, v]) => ` ${k}="${esc(v)}"`).join('');
const kids = (el) => (el.children || []).filter((c) => c.kind === 'element');
const serialize = (el) => {
  const inner = kids(el).map(serialize).join('');
  const text = (el.children || []).filter((c) => c.kind === 'text').map((c) => c.value).join('');
  if (!inner && !text) return `<${el.name}${attrsOf(el)}/>`;
  return `<${el.name}${attrsOf(el)}>${inner}${esc(text)}</${el.name}>`;
};

// Ancestor spine: each link keeps its own attributes but only the child that
// leads to the target, so sibling artwork does not leak into the test.
const spine = (i) => {
  const el = chain[i];
  if (i === chain.length - 1) return serialize(el);
  return `<${el.name}${attrsOf(el)}>${spine(i + 1)}</${el.name}>`;
};

const defs = kids(doc.root).filter((c) => ['defs', 'style'].includes(c.local));
const ns = Object.entries(doc.root.attrs || {})
  .filter(([k]) => k.startsWith('xmlns'))
  .map(([k, v]) => ` ${k}="${esc(v)}"`)
  .join('');
const vb = doc.viewBox ? ` viewBox="${doc.viewBox.join(' ')}"` : '';
const body = `${defs.map(serialize).join('\n')}`
  + `<rect width="${doc.width}" height="${doc.height}" fill="#ffffff"/>`
  + spine(0);

const svg = `<svg${ns} width="${doc.width}" height="${doc.height}"${vb}>${body}</svg>`;
writeFileSync(out, svg);
console.log(out, 'chain', chain.map((e) => e.attrs?.id || e.local).join(' > '), 'bytes', svg.length);
