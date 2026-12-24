#!/usr/bin/env node
// Assemble the static GitHub Pages artifact.
//
// The site is plain static ESM with no build step: the Rete graph bundle is
// already committed, and the dev server's root redirects exist only in
// tools/serve.mjs. This script copies the browser-served directories, writes
// the custom-domain CNAME, copies the site homepage to the root, and creates
// real index pages for the redirects.

import { cp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = resolve(process.argv[2] || join(root, '_site'));
const SITE_DIRS = ['ai-disclosure', 'app', 'backends', 'corpus', 'demos', 'engine', 'integrations', 'runtime'];
const DEFAULT_DOMAIN = 'setpiece.webslc.com';

if (outDir === root || outDir === resolve('/') || outDir === resolve('/workspace')) {
  console.error(`refusing to replace ${outDir}`);
  process.exit(2);
}

function redirectHtml(target, { preserveQuery = false } = {}) {
  const script = preserveQuery
    ? `location.replace(${JSON.stringify(target)} + location.search + location.hash);`
    : `location.replace(${JSON.stringify(target)});`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Setpiece</title>
<link rel="icon" href="data:,">
<meta http-equiv="refresh" content="0; url=${target}">
<script>${script}</script>
</head>
<body><a href="${target}">Open Setpiece</a></body>
</html>
`;
}

async function treeStats(dir) {
  let files = 0;
  let bytes = 0;
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      const nested = await treeStats(full);
      files += nested.files;
      bytes += nested.bytes;
    } else if (entry.isFile()) {
      files += 1;
      bytes += (await stat(full)).size;
    }
  }
  return { files, bytes };
}

await rm(outDir, { recursive: true, force: true });
await mkdir(outDir, { recursive: true });

for (const dir of SITE_DIRS) {
  await cp(join(root, dir), join(outDir, dir), {
    recursive: true,
    dereference: false,
    preserveTimestamps: true,
  });
}

const cname = (await readFile(join(root, 'CNAME'), 'utf8').catch(() => '')).trim() || DEFAULT_DOMAIN;
await writeFile(join(outDir, 'CNAME'), `${cname}\n`, 'utf8');
await writeFile(join(outDir, '.nojekyll'), '', 'utf8');
await cp(join(root, 'index.html'), join(outDir, 'index.html'));

for (const [route, target] of [
  ['play', '/app/scene.html?demo=slice&play=1'],
  ['demo', '/app/scene.html?demo=slice'],
]) {
  const dir = join(outDir, route);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'index.html'), redirectHtml(target), 'utf8');
}

const stats = await treeStats(outDir);
console.log(`GitHub Pages site: ${relative(root, outDir) || outDir}`);
console.log(`Domain: ${cname}`);
console.log(`Files: ${stats.files} (${(stats.bytes / 1024 / 1024).toFixed(2)} MB)`);
