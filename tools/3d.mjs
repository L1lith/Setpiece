#!/usr/bin/env node
// 3D: camera views of an SVG document, and the checks that keep them honest.
//
//   node tools/3d.mjs --self-test
//   node tools/3d.mjs [<svg>] [--out=out/3d]
//
// Inkscape has no 3D, so parity stops being the oracle the moment a camera is
// involved. Three checks replace it, in decreasing strength:
//
//   1. the identity limit — an orthographic camera looking straight at the
//      artwork must reproduce the 2D render (this is a real regression gate);
//   2. closed-form facts — a linear gradient is linear in the object-space
//      coordinate it is defined on, so its value at a projected point must
//      equal the same ramp read at that object-space coordinate;
//   3. shape of the projection — a straight edge must stay straight under
//      orthographic and must bow under a fisheye, which is the one property a
//      4x4 pipeline gets wrong by construction.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { basename, join } from 'node:path';

import { parseSvg, buildScene } from '../engine/src/document.js';
import { renderFile, renderScene, renderSource } from './render.mjs';
import * as M4 from '../engine/src/mat4.js';
import { createCamera, userSpaceOf, artworkPlacement, planeUnprojector } from '../engine/src/camera.js';
import { projectPoint } from '../engine/src/project.js';
import { pickPart } from '../engine/src/pick.js';
import { decodePNG } from '../engine/src/png-decode.js';
import { encodePNG } from '../engine/src/png.js';

const args = process.argv.slice(2);
const positional = args.filter((a) => !a.startsWith('--'));
const flag = (name, fallback) => {
  const hit = args.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : fallback;
};
const has = (name) => args.includes(`--${name}`);

const probeFile = 'corpus/3d/g1-tilted-plane.svg';
const file = positional[0] || probeFile;
const outDir = flag('out', 'out/3d');
mkdirSync(outDir, { recursive: true });

/** Front-facing orthographic camera whose scale maps the artwork to `width`. */
function orthoFront(doc, width, height) {
  const [w] = userSpaceOf(doc);
  return createCamera({
    type: 'orthographic',
    view: M4.lookAt([0, 0, -4], [0, 0, 0], [0, 1, 0]),
    width, height,
    scale: width / w,
  });
}

function perspectiveFront(doc, width, height, { yaw = 0, pitch = 0, distance = 1.28, fov = 45 } = {}) {
  const [w, h] = userSpaceOf(doc);
  const span = Math.max(w, h);
  const d = span * distance;
  // Orbit the camera so the artwork stays centred while we look from an angle.
  const eye = [Math.sin((yaw * Math.PI) / 180) * d, Math.sin((pitch * Math.PI) / 180) * d, -Math.cos((yaw * Math.PI) / 180) * d];
  return createCamera({
    type: 'perspective',
    view: M4.lookAt(eye, [0, 0, 0], [0, 1, 0]),
    width, height,
    fov,
  });
}

function fisheyeFront(doc, width, height, { fov = 150, warp = 0.5 } = {}) {
  const [w, h] = userSpaceOf(doc);
  return createCamera({
    type: 'fisheye',
    // Close in on purpose: a fisheye is only non-projective where the angle is
    // large, and a distant camera makes the artwork look almost orthographic.
    view: M4.lookAt([0, 0, -Math.max(w, h) * 0.62], [0, 0, 0], [0, 1, 0]),
    width, height,
    fov,
    warp,
  });
}

// --- self-test --------------------------------------------------------------

function selfTest() {
  let failures = 0;
  const check = (name, ok, detail) => {
    if (!ok) failures++;
    console.log(`${ok ? 'ok  ' : 'FAIL'}  ${name}${detail ? `  ${detail}` : ''}`);
  };

  // 4x4 inverse round-trip.
  const a = M4.multiply(M4.translate(3, -2, 5), M4.multiply(M4.rotateY(25), M4.scale(2, 3, 4)));
  const inv = M4.invert(a);
  const p = M4.transform(a, 1.5, -0.5, 2);
  const back = M4.transform(inv, p[0], p[1], p[2]);
  check('4x4 inverse round-trip', Math.hypot(back[0] - 1.5, back[1] + 0.5, back[2] - 2) < 1e-12);

  const persp = createCamera({ type: 'perspective', view: M4.lookAt([0, 0, -4], [0, 0, 0]), width: 800, height: 600, fov: 60 });
  const centre = persp.projectView(0, 0, 4);
  check('perspective: target projects to centre', Math.abs(centre[0] - 400) < 1e-9 && Math.abs(centre[1] - 300) < 1e-9);
  const focal = 400 / Math.tan(Math.PI / 6);
  check('perspective: one unit at z = 4', Math.abs(persp.projectView(1, 0, 4)[0] - (400 + focal / 4)) < 1e-9);

  const ortho = createCamera({ type: 'orthographic', view: M4.identity(), width: 200, height: 120, scale: 3 });
  const o = ortho.projectView(10, 20, 0);
  check('ortho: matches a 2D scale about the centre, y up', Math.abs(o[0] - 130) < 1e-12 && Math.abs(o[1] - 0) < 1e-12);

  const fe = createCamera({ type: 'fisheye', view: M4.identity(), width: 400, height: 400, fov: 180, warp: 1 });
  check('fisheye: forward axis at centre', Math.abs(fe.projectView(0, 0, 5)[0] - 200) < 1e-9);
  const q90 = fe.projectView(1, 0, 0);
  check('360 fisheye: 90 deg maps to half the radius', Math.abs((q90[0] - 200) - 100) < 1e-9);
  const q180 = fe.projectView(0, 0, -1);
  check('360 fisheye: 180 deg maps to the rim', Math.abs((q180[0] - 200) - 200) < 1e-6, (q180[0] - 200).toFixed(3));
  check('360 fisheye: geometry behind is not near-clipped', fe.nearClip === false && Number.isFinite(q180[0]));
  const fe0 = createCamera({ type: 'fisheye', view: M4.identity(), width: 400, height: 400, fov: 90, warp: 0, near: 1e-6 });
  const perspSame = createCamera({ type: 'perspective', view: M4.identity(), width: 400, height: 400, fov: 90, near: 1e-6 });
  let perspGap = 0;
  for (const deg of [5, 20, 40, 70, 85]) {
    const a = (deg * Math.PI) / 180;
    const pfe = fe0.projectView(Math.sin(a), 0, Math.cos(a));
    const pp = perspSame.projectView(Math.sin(a), 0, Math.cos(a));
    perspGap = Math.max(perspGap, Math.hypot(pfe[0] - pp[0], pfe[1] - pp[1]));
  }
  check('0% fisheye equals a perspective lens', perspGap < 1e-6, `${perspGap.toExponential(2)} px`);

  for (const [name, cam] of [['ortho', ortho], ['perspective', persp], ['fisheye', fe]]) {
    const px = cam.width * 0.3;
    const py = cam.height * 0.7;
    const ray = cam.rayFromScreen(px, py);
    const pt = ray.origin.map((o2, i) => o2 + ray.direction[i] * 3);
    const s = cam.projectView(pt[0], pt[1], pt[2]);
    check(`${name}: screen ray round-trip`, Math.hypot(s[0] - px, s[1] - py) < 1e-6);
    // The per-pixel scene compositor uses the in-place form; it must be the
    // same ray the allocating convenience returns.
    const into = { origin: [0, 0, 0], direction: [0, 0, 0] };
    cam.rayFromScreenInto(px, py, into);
    let rayGap = 0;
    for (let i = 0; i < 3; i++) {
      rayGap = Math.max(rayGap, Math.abs(into.origin[i] - ray.origin[i]));
      rayGap = Math.max(rayGap, Math.abs(into.direction[i] - ray.direction[i]));
    }
    check(`${name}: in-place ray matches`, rayGap < 1e-12, rayGap.toExponential(2));
  }

  // Fisheye strength spans perspective (0) to the full sphere (1). Check the
  // rim angle grows monotonically, and that the inverse works on both the
  // front and back hemispheres.
  const warpCams = [0, 0.25, 0.5, 0.75, 1].map((warp) => createCamera({
    type: 'fisheye', view: M4.identity(), width: 400, height: 400, fov: 180, warp, near: 1e-6,
  }));
  const rimAngles = warpCams.map((cam) => {
    let last = 0;
    for (let deg = 0; deg <= 180; deg += 0.25) {
      const a = (deg * Math.PI) / 180;
      const s = cam.projectView(Math.sin(a), 0, Math.cos(a));
      if (Number.isFinite(s[0]) && s[0] - 200 <= 200 + 1e-6) last = deg;
    }
    return last;
  });
  let rimMonotonic = true;
  for (let i = 1; i < rimAngles.length; i++) {
    if (rimAngles[i] < rimAngles[i - 1] - 1e-6) rimMonotonic = false;
  }
  check('fisheye strength grows the rim angle', rimMonotonic && rimAngles[0] < 91 && rimAngles[4] > 179,
    rimAngles.map((v) => v.toFixed(0)).join(' -> '));
  for (const [i, cam] of warpCams.entries()) {
    const rho = i === 0 ? 0.45 : 0.8;
    const px = 200 + rho * 200;
    const py = 200;
    const ray = cam.rayFromScreen(px, py);
    const pt = ray.origin.map((o2, j) => o2 + ray.direction[j] * 3);
    const s = cam.projectView(pt[0], pt[1], pt[2]);
    check(`fisheye warp ${i}: ray round-trip`, Math.hypot(s[0] - px, s[1] - py) < 1e-6,
      `${(s[0] - px).toExponential(2)} px`);
  }

  // Identity limit: orthographic, head on, must reproduce the 2D render.
  const src = readFileSync(file, 'utf8');
  const doc = parseSvg(src);
  const [uw, uh] = userSpaceOf(doc);
  const pxScale = 2;
  const width = Math.round(uw * pxScale);
  const height = Math.round(uh * pxScale);
  // Scale is relative to CSS pixels (doc.width), not user units, so derive it
  // from the target width: a millimetre document is 178 units wide and 674
  // pixels wide, and mixing the two silently compares different frame sizes.
  const flat = renderFile(file, { scale: width / doc.width, background: null });
  const ortho3d = renderFile(file, {
    camera: orthoFront(doc, width, height),
    width, height,
    background: null,
    rootPlacement: artworkPlacement(doc),
  });
  const identity = delta(flat.image, ortho3d.image);
  check('identity limit: ortho == 2D', identity.max <= 20 && identity.differ / (width * height) < 0.01,
    `max ${identity.max}, ${identity.differ} px of ${width * height}`);

  // Depth ordering. Two overlapping cards let us test both answers without a
  // z-buffer: put the blue card behind and the red card must win the overlap;
  // put it in front and blue must win. Equal z keeps document order, which is
  // why the same test needs an actual placement rather than a tilted camera.
  const depthSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80" viewBox="0 0 120 80">
    <rect id="back" x="10" y="10" width="70" height="60" fill="#c02020"/>
    <rect id="front" x="40" y="20" width="70" height="60" fill="#2040c0"/>
  </svg>`;
  const depthDoc = parseSvg(depthSvg);
  const depthPlace = artworkPlacement(depthDoc);
  const depthCamera = createCamera({
    type: 'orthographic',
    // Far enough back that ±80 stays in front of the near plane; with the eye
    // at -4 those placements would be behind the camera instead.
    view: M4.lookAt([0, 0, -400], [0, 0, 0], [0, 1, 0]),
    width: 240, height: 160, scale: 2,
  });
  const probePixel = projectPoint(60, 45, depthPlace, depthCamera);
  const pixelAt = (result) => {
    const x = Math.round(probePixel[0]);
    const y = Math.round(probePixel[1]);
    const i = (y * result.width + x) * 4;
    return [result.image.data[i], result.image.data[i + 1], result.image.data[i + 2]];
  };
  const depthRender = (places) => renderSource(depthSvg, {
    camera: depthCamera, width: 240, height: 160, background: 'white',
    rootPlacement: depthPlace, places,
  });
  const behindResult = depthRender({ front: M4.translate(0, 0, 80) });
  const inFrontResult = depthRender({ front: M4.translate(0, 0, -80) });
  const behind = pixelAt(behindResult);
  const inFront = pixelAt(inFrontResult);
  const close = (a, b) => a.every((v, i) => Math.abs(v - b[i]) <= 12);
  check('depth: placed behind is occluded', close(behind, [0xc0, 0x20, 0x20]), `rgb ${behind.join(',')}`);
  check('depth: placed in front occludes', close(inFront, [0x20, 0x40, 0xc0]), `rgb ${inFront.join(',')}`);
  const pickedBehind = pickPart(behindResult.scene, depthCamera, probePixel[0], probePixel[1]);
  const pickedFront = pickPart(inFrontResult.scene, depthCamera, probePixel[0], probePixel[1]);
  check('pick: nearest card under the cursor', pickedBehind?.key === 'back' && pickedFront?.key === 'front',
    `${pickedBehind?.key} / ${pickedFront?.key}`);

  // Gradient glued to a tilted plane. The ramp is black->white along object x,
  // so the pixel under the projection of object (u*W, H/2) must read u*255.
  // These two checks and the edge check are about the probe's own geometry, so
  // they always run on it regardless of the document given on the command line.
  const probe = probeFile;
  const probeDoc = parseSvg(readFileSync(probe, 'utf8'));
  const [pw, ph] = userSpaceOf(probeDoc);
  const pScale = 2;
  const pWidth = Math.round(pw * pScale);
  const pHeight = Math.round(ph * pScale);
  const tilt = M4.multiply(artworkPlacement(probeDoc), M4.rotateY(42));
  const cam = perspectiveFront(probeDoc, pWidth, pHeight, { yaw: 0, distance: 2.6, fov: 45 });
  const tilted = renderFile(probe, {
    camera: cam, width: pWidth, height: pHeight, background: null, rootPlacement: tilt,
  });
  const readAt = (u) => {
    const hit = projectPoint(u * pw, 60, tilt, cam);
    if (!hit) return null;
    const x = Math.round(hit[0]);
    const y = Math.round(hit[1]);
    if (x < 0 || y < 0 || x >= pWidth || y >= pHeight) return null;
    const i = (y * pWidth + x) * 4;
    return [tilted.image.data[i], tilted.image.data[i + 1], tilted.image.data[i + 2]];
  };
  const samples = [0.2, 0.35, 0.5, 0.65, 0.8].map((u) => ({ u, value: readAt(u) })).filter((s) => s.value);
  check('gradient: five samples on the tilted plane', samples.length === 5);
  if (samples.length === 5) {
    const worst = Math.max(...samples.map((s) => Math.abs(s.value[0] - s.u * 255)));
    check('gradient: value follows object-space x', worst < 6, `worst ${worst.toFixed(1)} levels`);
    const gaps = samples.slice(1).map((s, i) => (s.value[0] - samples[i].value[0]) / ((s.u - samples[i].u) * 255));
    const spread = Math.max(...gaps) - Math.min(...gaps);
    check('gradient: linear in object space (no affine skew)', spread < 0.06, `spread ${spread.toFixed(3)}`);
  }

  // Projection shape: a straight vertical edge is straight under orthographic
  // and bows under a fisheye. Measured on the projected geometry itself.
  const edgeBow = (camera, placement) => {
    const top = projectPoint(20, 20, placement, camera);
    const mid = projectPoint(20, 60, placement, camera);
    const bot = projectPoint(20, 100, placement, camera);
    if (!top || !mid || !bot) return null;
    const dx = bot[0] - top[0];
    const dy = bot[1] - top[1];
    const len = Math.hypot(dx, dy) || 1;
    return Math.abs((mid[0] - top[0]) * dy - (mid[1] - top[1]) * dx) / len;
  };
  const place = artworkPlacement(probeDoc);
  const flatBow = edgeBow(orthoFront(probeDoc, pWidth, pHeight), place);
  const wideBow = edgeBow(fisheyeFront(probeDoc, pWidth, pHeight, { fov: 170, warp: 1 }), place);
  check('orthographic keeps a straight edge straight', flatBow != null && flatBow < 1e-9, `${flatBow}`);
  check('fisheye bows a straight edge', wideBow != null && wideBow > 0.25, `${wideBow?.toFixed(2)} px`);

  console.log(failures ? `\n${failures} failure(s)` : '\nall 3D checks passed');
  return failures ? 1 : 0;
}

function delta(a, b) {
  const w = Math.min(a.width, b.width);
  const h = Math.min(a.height, b.height);
  let max = 0;
  let differ = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * a.width + x) * 4;
      const j = (y * b.width + x) * 4;
      const aa = a.data[i + 3] / 255;
      const ab = b.data[j + 3] / 255;
      for (let c = 0; c < 3; c++) {
        const va = a.data[i + c] * aa + 255 * (1 - aa);
        const vb = b.data[j + c] * ab + 255 * (1 - ab);
        const d = Math.abs(va - vb);
        if (d > max) max = Math.round(d);
        if (d > 0.5) differ++;
      }
    }
  }
  return { max, differ };
}

// --- views ------------------------------------------------------------------

function renderViews() {
  const src = readFileSync(file, 'utf8');
  const doc = parseSvg(src);
  const [uw, uh] = userSpaceOf(doc);
  const scale = Math.min(2, 900 / Math.max(uw, uh));
  const width = Math.round(uw * scale);
  const height = Math.round(uh * scale);
  const place = artworkPlacement(doc);

  const views = [
    ['ortho-head-on', orthoFront(doc, width, height), place, {}],
    ['perspective', perspectiveFront(doc, width, height, { distance: 1.28, fov: 45 }), place, {}],
    ['perspective-tilted', perspectiveFront(doc, width, height, { yaw: 12, pitch: 10, distance: 1.45, fov: 45 }),
      M4.multiply(place, M4.rotateY(26)), {}],
    ['fisheye-160', fisheyeFront(doc, width, height, { fov: 160 }), place, {}],
    ['fisheye-tilted', fisheyeFront(doc, width, height, { fov: 170 }), M4.multiply(place, M4.rotateY(20)), {}],
  ];
  const shots = [];
  for (const [name, camera, rootPlacement, places] of views) {
    const out = renderFile(file, { camera, width, height, background: 'white', rootPlacement, places });
    const path = join(outDir, `${name}.png`);
    writeFileSync(path, out.png);
    console.log(`${name.padEnd(20)} ${width}x${height}  compile ${out.timings.compile.toFixed(1)}ms  ` +
      `raster ${out.timings.raster.toFixed(1)}ms  cmds ${out.compiled.commands.length}` +
      (out.compiled.unsupported.length ? `  [${out.compiled.unsupported.map((u) => `${u.feature} x${u.count}`).join(', ')}]` : ''));
    shots.push({ image: out.image, path });
  }
  if (has('montage')) {
    const gap = 10;
    const totalW = shots.length * width + (shots.length + 1) * gap;
    const data = new Uint8ClampedArray(totalW * (height + gap * 2) * 4);
    for (let i = 0; i < data.length; i += 4) { data[i] = 24; data[i + 1] = 26; data[i + 2] = 30; data[i + 3] = 255; }
    shots.forEach((shot, k) => {
      const ox = gap + k * (width + gap);
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const s = (y * width + x) * 4;
          const d = ((gap + y) * totalW + ox + x) * 4;
          const al = shot.image.data[s + 3] / 255;
          for (let c = 0; c < 3; c++) data[d + c] = Math.round(shot.image.data[s + c] * al + data[d + c] * (1 - al));
        }
      }
    });
    const montage = join(outDir, 'montage.png');
    writeFileSync(montage, encodePNG(data, totalW, height + gap * 2));
    console.log(`montage ${montage}`);
  }
}

/**
 * Demo: hinge named parts out of the artwork's plane.
 *
 * Worth keeping as a command because the first version of this image was
 * misleading: the stripes are a *sibling* of the lock body in the document, not
 * a child of it, so lifting only the body left the stripes on the backplate and
 * the body's projected stroke covered part of them. In 3D, parts that belong
 * together have to be placed together (or nested in the source).
 */
function depthDemo() {
  const parts = flag('parts-depth', 'rect2,rect3:rect4');
  const [main, withIt] = String(parts).split(':');
  const hinge = (cx, cy, z, deg) => M4.multiply(
    M4.multiply(M4.translate(cx, cy, z), M4.rotateX(deg)),
    M4.translate(-cx, -cy, 0),
  );
  // Negative z is towards the camera (it sits on -Z looking down +Z). With
  // positive z the body is behind the backplate, and depth ordering correctly
  // hides it — the opposite of what this demo is meant to show.
  const body = hinge(89.5, 110, -55, -26);
  const places = {};
  for (const key of main.split(',')) places[key] = key === 'rect3' ? hinge(89.5, 55, -55, -18) : body;
  if (withIt) for (const key of withIt.split(',')) places[key] = body;

  const src = readFileSync(file, 'utf8');
  const doc = parseSvg(src);
  const [uw] = userSpaceOf(doc);
  const width = 480;
  const camera = createCamera({
    type: 'perspective',
    view: M4.lookAt([0, 30, -uw * 1.45], [0, 0, 30], [0, 1, 0]),
    width, height: width, fov: 42,
  });
  const out = renderFile(file, {
    camera, width, height: width, background: 'white',
    rootPlacement: artworkPlacement(doc), places,
  });
  const path = join(outDir, 'parts-depth.png');
  writeFileSync(path, out.png);
  console.log(`parts-depth ${path}  placed ${Object.keys(places).join(', ')}  ${width}x${width}`);
}

if (has('self-test')) process.exit(selfTest());
if (has('parts-depth')) depthDemo();
else renderViews();
