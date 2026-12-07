#!/usr/bin/env node
// Render every corpus document, reporting failures and feature gaps.
import { readdirSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, basename } from 'node:path';
import { renderFile } from './render.mjs';

const dir = process.argv[2] || 'corpus/inkscape';
const outDir = process.argv[3] || 'out/corpus';
const scale = Number.parseFloat(process.argv[4] || '1');
mkdirSync(outDir, { recursive: true });

const files = readdirSync(dir).filter((f) => /\.svg$/i.test(f)).sort();
let failed = 0;
for (const file of files) {
  const path = join(dir, file);
  try {
    const t0 = performance.now();
    const result = renderFile(path, { scale, background: 'white' });
    const out = join(outDir, basename(file));
    writeFileSync(out, result.png);
    const gap = result.compiled.unsupported.map((u) => `${u.feature}:${u.count}`).join(' ');
    console.log(
      `ok   ${file.padEnd(36)} ${String(result.width).padStart(5)}x${String(result.height).padEnd(5)}` +
      ` ${(performance.now() - t0).toFixed(0).padStart(5)}ms  cmds ${String(result.compiled.commands.length).padStart(4)}  ${gap}`,
    );
  } catch (error) {
    failed++;
    console.log(`FAIL ${file.padEnd(36)} ${error.message}`);
    if (process.env.VERBOSE) console.log(error.stack);
  }
}
console.log(`\n${files.length - failed}/${files.length} rendered`);
process.exitCode = failed ? 1 : 0;
