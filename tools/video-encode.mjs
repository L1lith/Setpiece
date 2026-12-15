#!/usr/bin/env node
// Encode a PNG-sequence export (ZIP or directory) to video with ffmpeg.
//
// Browser exports use WebCodecs when available. When VideoEncoder is absent,
// export the PNG sequence and run this tool:
//
//   node tools/video-encode.mjs out/clip.zip out/clip.webm --fps=30
//   node tools/video-encode.mjs out/clip.zip out/clip.mp4 --fps=30
//
// It unpacks the frames to out/video-encode/frames and invokes ffmpeg if it is
// installed; otherwise it prints the exact command to run on a machine with
// ffmpeg.

import { spawnSync } from 'node:child_process';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { unzipSync } from '../app/vendor/fflate.js';

const args = process.argv.slice(2);
const positional = args.filter((value) => !value.startsWith('--'));
const option = (name, fallback) => {
  const hit = args.find((value) => value.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : fallback;
};
const input = positional[0];
const output = positional[1] || 'out/video-encode/clip.webm';
if (!input) {
  console.error('usage: node tools/video-encode.mjs <frames.zip|frames-dir> <out.webm|out.mp4> [--fps=30]');
  process.exit(1);
}
const fps = Math.max(1, Math.round(Number(option('fps', 30)) || 30));
const frameDir = resolve('out/video-encode/frames');
await mkdir(frameDir, { recursive: true });

let frames = [];
const inputPath = resolve(input);
if ((await readFile(inputPath)).subarray(0, 2).equals(Buffer.from([0x50, 0x4b]))) {
  const entries = unzipSync(new Uint8Array(await readFile(inputPath)));
  frames = Object.keys(entries)
    .filter((name) => /\.png$/i.test(name))
    .sort();
  for (const name of frames) {
    await writeFile(join(frameDir, basename(name)), entries[name]);
  }
} else {
  const names = (await readdir(inputPath)).filter((name) => /\.png$/i.test(name)).sort();
  frames = names;
  for (const name of names) {
    await writeFile(join(frameDir, name), await readFile(join(inputPath, name)));
  }
}
if (!frames.length) {
  console.error('no PNG frames found');
  process.exit(1);
}

const outPath = resolve(output);
await mkdir(join(outPath, '..'), { recursive: true });
const wantsMp4 = /\.mp4$/i.test(outPath) || option('format', '').toLowerCase() === 'mp4';
const command = wantsMp4
  ? [
    'ffmpeg', '-y',
    '-framerate', String(fps),
    '-i', join(frameDir, 'frame-%04d.png'),
    '-c:v', 'libx264',
    '-pix_fmt', 'yuv420p',
    '-crf', '20',
    '-movflags', '+faststart',
    outPath,
  ]
  : [
    'ffmpeg', '-y',
    '-framerate', String(fps),
    '-i', join(frameDir, 'frame-%04d.png'),
    '-c:v', 'libvpx-vp9',
    '-pix_fmt', 'yuva420p',
    '-b:v', '0', '-crf', '30',
    outPath,
  ];
const probe = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' });
if (probe.status !== 0) {
  console.log(JSON.stringify({
    ok: false,
    reason: 'ffmpeg is not installed',
    frames: frames.length,
    fps,
    unpacked: frameDir,
    command,
  }, null, 2));
  process.exit(0);
}
const run = spawnSync(command[0], command.slice(1), { stdio: 'inherit' });
if (run.status !== 0) process.exit(run.status || 1);
console.log(JSON.stringify({ ok: true, frames: frames.length, fps, output: outPath }, null, 2));
