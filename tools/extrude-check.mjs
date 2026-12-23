// Extrusion model and interaction checks.
//
// A single vector fill must keep its exact path contour; a composite uses an
// alpha union so overlapping fills do not become internal side walls. The
// extrusion keeps the source document on both end faces and gives the side
// faces a blank neutral fill.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import puppeteer from 'puppeteer';
import { startWorkspaceServer, compareRGBA } from './gpu-harness.mjs';
import { decodePNG } from '../engine/src/png-decode.js';

const OUT = 'out/extrude-check';
mkdirSync(OUT, { recursive: true });
const failures = [];
const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok: Boolean(ok), detail });
  console.log(`  ${ok ? 'ok' : 'FAIL'}   ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures.push({ name, detail });
}

const server = await startWorkspaceServer();
const browser = await puppeteer.launch({
  headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu-sandbox',
    '--enable-unsafe-swiftshader', '--no-proxy-server', '--force-color-profile=srgb'],
});
const page = await browser.newPage();
await page.setViewport({ width: 1280, height: 800 });
const pageErrors = [];
page.on('pageerror', (error) => pageErrors.push(String(error.message || error)));
await page.goto(`${server.url}/app/scene.html`, { waitUntil: 'load', timeout: 30000 });
await page.waitForFunction('window.__sceneReady === true', { timeout: 30000 });

await check('page starts without errors', pageErrors.length === 0, pageErrors.join('; '));

// A single path uses its exact vector contour (a ten-point star), not a raster
// trace: 10 side quads plus the two end faces.
const star = await page.evaluate(async () => {
  const s = window.__scene3d;
  for (const object of s.measure().objects) s.remove(object.id);
  const added = await s.addDocument('3d/extrude-star.svg');
  s.setTransform(added.id, { position: [0, 0, 0] });
  s.extrudeObject(added.id, 70);
  s.setCamera({ position: [-280, 190, -520], rotation: [0, 0, 0], lens: 'perspective', fov: 48, resolution: [1280, 960] });
  await new Promise((resolve) => setTimeout(resolve, 400));
  return s.measure().objects[0];
});
await page.screenshot({ path: join(OUT, 'star.png') });
check('a single vector path extrudes from its exact ten-point contour',
  star.kind === 'extrusion' && star.extrusion?.contours === 1 && star.extrusion?.points === 10,
  JSON.stringify(star.extrusion));
check('front and back faces keep the vector document',
  star.extrusion?.frontDocument === true && star.extrusion?.backDocument === true,
  JSON.stringify(star.extrusion));
check('one edge-coloured side face is built per contour edge',
  star.extrusion?.sideFaces === 10 && star.extrusion?.faces === 12
  && Boolean(star.extrusion?.sideFill) && star.extrusion.sideFill !== '#7f8792',
  JSON.stringify(star.extrusion));
check('the extruded bounds include the depth', Math.abs(star.bounds.size[2] - 70) < 0.1,
  JSON.stringify(star.bounds));

// The same object round-trips through scene.json without re-tracing it.
const roundTrip = await page.evaluate(async () => {
  const s = window.__scene3d;
  const snapshot = await s.sceneSnapshot();
  await s.loadSceneSnapshot(snapshot);
  await new Promise((resolve) => setTimeout(resolve, 300));
  return s.measure().objects[0];
});
check('extrusion survives scene serialization and reload',
  roundTrip.kind === 'extrusion' && roundTrip.extrusion?.points === 10
  && Math.abs(roundTrip.extrusion?.depth - 70) < 0.1,
  JSON.stringify(roundTrip.extrusion));

// The star's side bands are visible outside its silhouette. They must remain
// pickable after batching, and a side drag scales the solid along that normal.
const starSide = await page.evaluate(() => {
  const s = window.__scene3d;
  s.setMouseMode('extrude');
  const rect = document.getElementById('view').getBoundingClientRect();
  for (let y = rect.top + 80; y < rect.bottom - 80; y += 12) {
    for (let x = rect.left + 80; x < rect.right - 80; x += 12) {
      const target = s.extrudeProbe(x, y);
      if (target?.side?.startsWith('side')) return { x, y, side: target.side };
    }
  }
  return null;
});
if (starSide) {
  const before = await page.evaluate(() => window.__scene3d.measure().objects[0].bounds.size);
  await page.mouse.move(starSide.x, starSide.y);
  await page.mouse.down();
  await page.mouse.move(starSide.x, starSide.y - 50, { steps: 8 });
  await page.mouse.up();
  await new Promise((resolve) => setTimeout(resolve, 300));
  const after = await page.evaluate(() => window.__scene3d.measure().objects[0].bounds.size);
  check('a silhouette side face remains pickable and scales the solid',
    starSide.side.startsWith('side') && Math.hypot(
      after[0] - before[0], after[1] - before[1], after[2] - before[2],
    ) > 0.1,
    JSON.stringify({ side: starSide.side, before, after }));
} else {
  check('a silhouette side face remains pickable and scales the solid', false, 'no side target found');
}

// The visible end face must print the same way up as the flat artwork. The far
// face used to be built with rotateY(180), which mirrored its artwork in x.
// The side wall is traced from the unmirrored contour, so on asymmetric
// artwork the near face poked out of its own band and the band showed through
// the document rect — the face that "did not match the extrusion mesh".
// A front-on view of a thin extrusion projects almost the flat silhouette, so
// mask overlap is the measurement: a mirrored face scores ~0.33.
const faceMirror = await page.evaluate(async () => {
  const s = window.__scene3d;
  // The mask is read from the 2D canvas, so pin the legacy compositor: a
  // retained backend draws a supported flat object into its own canvas.
  s.setRendererMode('cpu');
  const previousView = s.measure().view;
  const readMask = () => {
    const canvas = document.getElementById('view');
    const { data } = canvas.getContext('2d')
      .getImageData(0, 0, canvas.width, canvas.height);
    const mask = new Uint8Array(canvas.width * canvas.height);
    for (let i = 0; i < mask.length; i++) {
      const r = data[i * 4];
      const g = data[i * 4 + 1];
      const b = data[i * 4 + 2];
      const a = data[i * 4 + 3];
      if (a > 200 && r > 170 && g > 110 && g < 210 && b < 110) mask[i] = 1;
    }
    return mask;
  };
  const overlap = (flat, extruded) => {
    let intersection = 0;
    let union = 0;
    let flatArea = 0;
    let extrudedArea = 0;
    for (let i = 0; i < flat.length; i++) {
      if (flat[i]) flatArea += 1;
      if (extruded[i]) extrudedArea += 1;
      if (flat[i] && extruded[i]) intersection += 1;
      if (flat[i] || extruded[i]) union += 1;
    }
    return { iou: union ? intersection / union : 0, flatArea, extrudedArea };
  };
  // Both depth signs: the active face sits at depth/2, so a negative depth must
  // put the unmirrored document on the other side of the object plane.
  const measureDepth = async (depth) => {
    for (const object of s.measure().objects) s.remove(object.id);
    const added = await s.addDocument('probe/x1-extrude-asymmetric.svg');
    s.setTransform(added.id, { position: [0, 0, 0] });
    s.setView(0, 0, 1);
    s.setTarget(0, 0, 0);
    await new Promise((resolve) => setTimeout(resolve, 600));
    const flat = readMask();
    s.extrudeObject(added.id, depth);
    await new Promise((resolve) => setTimeout(resolve, 600));
    return overlap(flat, readMask());
  };
  const positive = await measureDepth(4);
  const negative = await measureDepth(-4);
  return {
    // Later checks rely on the three-quarter neighbourhood view, so restore it
    // instead of leaving the probe's head-on framing behind.
    restored: { yaw: previousView.yaw, pitch: previousView.pitch, zoom: previousView.zoom, target: previousView.target },
    positive,
    negative,
  };
});
await page.evaluate((view) => {
  window.__scene3d.setView(view.yaw, view.pitch, view.zoom);
  window.__scene3d.setTarget(...view.target);
}, faceMirror.restored);
const faceMirrorOk = (entry) => entry.iou > 0.9
  && entry.flatArea > 1000 && entry.extrudedArea > 1000;
check('the visible end face is not mirrored against the side wall',
  faceMirrorOk(faceMirror.positive) && faceMirrorOk(faceMirror.negative),
  JSON.stringify(faceMirror));

// A 360 lens sets nearClip false, which used to draw both end faces with the
// side band behind both: the far face painted its artwork over the side wall,
// and when the camera sat beside the slab the "near" cap did too, because both
// caps face away there. The solid read as a pile of see-through faces. The
// two-tone probe has a red rim and a green centre; the band samples the rim, so
// green on a wall can only be an end face bleeding through. Look down the
// extrusion: exactly one green blob (the near cap). Look from the side: none,
// because both caps are back-facing and a closed solid hides them behind its
// own walls. (The green Y axis is a 2 px line, so components must be at least
// 6 px in both directions.)
const fisheyeCaps = await page.evaluate(async () => {
  const s = window.__scene3d;
  s.setRendererMode('cpu');
  const previousView = s.measure().view;
  for (const object of s.measure().objects) s.remove(object.id);
  const added = await s.addDocument('probe/x2-extrude-two-tone.svg');
  s.setTransform(added.id, { position: [0, 0, 0] });
  document.getElementById('inspector-close')?.click();
  s.extrudeObject(added.id, 300);
  s.setLens('fisheye');
  s.setWarp(0.2);
  s.setTarget(0, 0, 0);
  const blobsAt = async (yaw, pitch, zoom) => {
    s.setView(yaw, pitch, zoom);
    await new Promise((resolve) => setTimeout(resolve, 700));
    const canvas = document.getElementById('view');
    const { data, width, height } = canvas.getContext('2d')
      .getImageData(0, 0, canvas.width, canvas.height);
    const green = new Uint8Array(width * height);
    for (let i = 0; i < green.length; i++) {
      const r = data[i * 4];
      const g = data[i * 4 + 1];
      const b = data[i * 4 + 2];
      green[i] = (g > 110 && g > r + 35 && g > b + 35) ? 1 : 0;
    }
    const seen = new Uint8Array(width * height);
    const components = [];
    for (let i = 0; i < green.length; i++) {
      if (!green[i] || seen[i]) continue;
      let area = 0;
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      const stack = [i];
      seen[i] = 1;
      while (stack.length) {
        const j = stack.pop();
        area += 1;
        const x = j % width;
        const y = (j - x) / width;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
          const k = ny * width + nx;
          if (green[k] && !seen[k]) {
            seen[k] = 1;
            stack.push(k);
          }
        }
      }
      if (area > 200 && maxX - minX >= 6 && maxY - minY >= 6) {
        components.push({ area, bbox: [minX, minY, maxX, maxY] });
      }
    }
    return components;
  };
  const downAxis = await blobsAt(-60, 25, 0.7);
  const fromSide = await blobsAt(90, 30, 1.9);
  const extrusion = s.measure().objects[0].extrusion;
  s.setLens('perspective');
  s.setView(previousView.yaw, previousView.pitch, previousView.zoom);
  s.setTarget(...previousView.target);
  await new Promise((resolve) => setTimeout(resolve, 300));
  return { downAxis, fromSide, extrusion };
});
check('a 360 lens never paints an end face over the side walls',
  fisheyeCaps.downAxis.length === 1 && fisheyeCaps.fromSide.length === 0
  && fisheyeCaps.extrusion?.sideFaces === 4,
  JSON.stringify(fisheyeCaps));

// The Inkscape-authored logo has an embedded raster reference image and
// several overlapping vector fills. Its opaque rounded-square background
// contains the rest of the artwork, so the exact outer vector contour is used
// instead of the alpha union (which previously traced a quarter-circle mask).
const logo = await page.evaluate(async () => {
  const s = window.__scene3d;
  for (const object of s.measure().objects) s.remove(object.id);
  const added = await s.addDocument('user/1796378247323-Deepsandlogo.svg');
  s.setTransform(added.id, { position: [0, 0, 0] });
  s.extrudeObject(added.id, 60);
  s.setCamera({ position: [-280, 190, -520], rotation: [0, 0, 0], lens: 'perspective', fov: 48, resolution: [1280, 960] });
  await new Promise((resolve) => setTimeout(resolve, 500));
  return s.measure().objects[0];
});
await page.screenshot({ path: join(OUT, 'logo.png') });
check('the Inkscape logo uses its exact outer vector contour',
  logo.kind === 'extrusion' && logo.extrusion?.points > 20
  && logo.extrusion?.sideFaces === logo.extrusion?.points,
  JSON.stringify(logo.extrusion));
check('the logo silhouette spans the full document, not a cropped mask',
  Math.abs(logo.bounds.size[0] - 178.468) < 0.2
  && Math.abs(logo.bounds.size[1] - 178.468) < 0.2,
  JSON.stringify(logo.bounds));
const logoDraws = await page.evaluate(() => window.__scene3d.measure().render.draws);
check('side quads add no per-edge full-canvas draw', logoDraws < 15, String(logoDraws));

// Side colours have two authoring modes. Exact keeps the sampled edge colour
// flat on each side face; Smooth interpolates the same samples across the face.
// The mode used to change only the flag: the side entry handed to
// drawExtrusionSides dropped vertexColors, so Smooth painted the flat fill.
// Compare rendered pixels, not the toggle.
const colorModes = await page.evaluate(async () => {
  const s = window.__scene3d;
  const smoothButton = document.querySelector('.side-color-mode[data-side-color="smooth"]');
  const exactButton = document.querySelector('.side-color-mode[data-side-color="exact"]');
  // Solid is the default, so pick Exact first and measure from there.
  exactButton?.click();
  await new Promise((resolve) => setTimeout(resolve, 500));
  const exact = s.measure().objects[0].extrusion?.sideColorMode;
  const row = document.getElementById('side-color-row');
  const rowVisible = row && !row.hidden;
  const readPixels = () => {
    const canvas = document.getElementById('view');
    return canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
  };
  const exactPixels = readPixels();
  smoothButton?.click();
  await new Promise((resolve) => setTimeout(resolve, 700));
  const smooth = s.measure().objects[0].extrusion?.sideColorMode;
  const smoothPressed = smoothButton?.getAttribute('aria-pressed') === 'true';
  const smoothPixels = readPixels();
  let changed = 0;
  for (let i = 0; i < exactPixels.length; i += 4) {
    if (Math.abs(exactPixels[i] - smoothPixels[i])
      + Math.abs(exactPixels[i + 1] - smoothPixels[i + 1])
      + Math.abs(exactPixels[i + 2] - smoothPixels[i + 2]) > 12) changed += 1;
  }
  const snapshot = await s.sceneSnapshot();
  const saved = snapshot.doc.objects[0].sideColorMode;
  const colours = snapshot.doc.objects[0].extrusionSideColors || [];
  exactButton?.click();
  await new Promise((resolve) => setTimeout(resolve, 500));
  return {
    exact, smooth, saved, rowVisible, smoothPressed, changed, colours,
    restored: s.measure().objects[0].extrusion?.sideColorMode,
    exactPressed: exactButton?.getAttribute('aria-pressed') === 'true',
  };
});
await page.screenshot({ path: join(OUT, 'logo-exact.png') });
check('extrusion side colours switch between exact and smooth modes',
  colorModes.exact === 'exact' && colorModes.smooth === 'smooth'
  && colorModes.saved === 'smooth' && colorModes.restored === 'exact'
  && colorModes.rowVisible && colorModes.smoothPressed && colorModes.exactPressed,
  JSON.stringify({ ...colorModes, colours: undefined }));
// The logo's rounded-square edge has a dark bevel. A fixed 8 px sample sat
// inside it on two top-left corner quads, so those walls came out near-black
// (#131722) while every other quad took the blue fill. The side colour must be
// the blue fill the extrusion extends, never the edge treatment.
const desaturated = colorModes.colours.filter((pair) => pair.some((hex) => {
  const value = String(hex || '').replace('#', '');
  const r = parseInt(value.slice(0, 2), 16);
  const g = parseInt(value.slice(2, 4), 16);
  const b = parseInt(value.slice(4, 6), 16);
  return !(b > r + 20 && b > g + 20);
}));
check('side colours come from the fill, not the artwork edge bevel',
  colorModes.colours.length > 0 && desaturated.length === 0,
  JSON.stringify({ quads: colorModes.colours.length, desaturated: desaturated.slice(0, 6) }));

// Solid is the third mode: one authored colour for every side face, with a
// colour picker beside the buttons. It must repaint the walls, survive a scene
// save, and hand the sampled colours back when Exact is chosen again.
const solidMode = await page.evaluate(async () => {
  const s = window.__scene3d;
  // This block reads pixels from the #view underlay. A retained backend draws
  // the artwork into #gl-view, so pin the CPU compositor first; the retained
  // parity checks below run in their own pages.
  s.setRendererMode('cpu');
  await new Promise((resolve) => setTimeout(resolve, 300));
  const buttons = [...document.querySelectorAll('.side-color-mode')]
    .map((button) => button.dataset.sideColor);
  const historyBefore = s.historyState().undo;
  document.querySelector('.side-color-mode[data-side-color="solid"]')?.click();
  await new Promise((resolve) => setTimeout(resolve, 500));
  const row = document.getElementById('side-solid-row');
  const input = document.getElementById('side-solid-color');
  const afterClick = {
    mode: s.measure().objects[0].extrusion?.sideColorMode,
    colour: s.measure().objects[0].extrusion?.sideSolidColor,
    rowVisible: Boolean(row) && !row.hidden,
    inputValue: input?.value,
  };
  input.value = '#ff6a00';
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
  await new Promise((resolve) => setTimeout(resolve, 500));
  const canvas = document.getElementById('view');
  const { data } = canvas.getContext('2d')
    .getImageData(0, 0, canvas.width, canvas.height);
  let orange = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i] > 200 && data[i + 1] > 60 && data[i + 1] < 150 && data[i + 2] < 60) orange += 1;
  }
  const pickedMode = s.measure().objects[0].extrusion?.sideColorMode;
  const pickedFill = s.measure().objects[0].extrusion?.sideFill;
  const historyAfter = s.historyState().undo;
  const snapshot = await s.sceneSnapshot();
  const saved = snapshot.doc.objects[0];
  document.querySelector('.side-color-mode[data-side-color="exact"]')?.click();
  await new Promise((resolve) => setTimeout(resolve, 400));
  return {
    buttons,
    afterClick,
    pickedMode,
    pickedFill,
    orange,
    undoDelta: historyAfter - historyBefore,
    savedMode: saved.sideColorMode,
    savedColour: saved.sideSolidColor,
    restored: s.measure().objects[0].extrusion?.sideColorMode,
  };
});
check('Solid side colours paint every wall with one picked colour',
  solidMode.buttons.join(',') === 'exact,smooth,solid'
  && solidMode.afterClick.mode === 'solid'
  && solidMode.afterClick.rowVisible
  && solidMode.afterClick.inputValue === solidMode.afterClick.colour
  && solidMode.pickedFill === '#ff6a00'
  && solidMode.orange > 2000,
  JSON.stringify(solidMode));
check('Solid side colour and the sampled modes round-trip through scene.json',
  solidMode.savedMode === 'solid' && solidMode.savedColour === '#ff6a00'
  && solidMode.restored === 'exact',
  JSON.stringify({ savedMode: solidMode.savedMode, savedColour: solidMode.savedColour, restored: solidMode.restored }));
check('Solid mode records one mode step and one colour step',
  solidMode.undoDelta >= 2, String(solidMode.undoDelta));

// Dragging a rounded-corner side used to scale along that corner's diagonal
// world normal with a rank-1 matrix, which sheared the solid: its local axes
// stopped being orthogonal and the artwork skewed diagonally. The drag now
// snaps to the artwork's own axis and scales in local space.
const cornerTarget = await page.evaluate(async () => {
  const s = window.__scene3d;
  s.setRendererMode('cpu');
  s.setView(-35, 28, 1.1);
  s.setTarget(0, 0, 0);
  s.setMouseMode('extrude');
  await new Promise((resolve) => setTimeout(resolve, 800));
  const snapshot = await s.sceneSnapshot();
  const contour = snapshot.doc.objects[0].extrusionContours[0];
  const diagonal = new Set();
  for (let i = 0; i < contour.length; i++) {
    const p = contour[i];
    const q = contour[(i + 1) % contour.length];
    const dx = q[0] - p[0];
    const dy = q[1] - p[1];
    const length = Math.hypot(dx, dy) || 1;
    if (Math.abs(dx) / length > 0.55 && Math.abs(dy) / length > 0.55) diagonal.add(i);
  }
  const rect = document.getElementById('view').getBoundingClientRect();
  for (let y = rect.top + 50; y < rect.bottom - 50; y += 4) {
    for (let x = rect.left + 50; x < rect.right - 300; x += 4) {
      const target = s.extrudeProbe(x, y);
      if (!target?.side?.startsWith('side')) continue;
      if (!diagonal.has(Number(target.side.slice(4)))) continue;
      return { x, y, side: target.side, normal: target.normal };
    }
  }
  return null;
});
if (cornerTarget) {
  await page.mouse.move(cornerTarget.x, cornerTarget.y);
  await page.mouse.down();
  await page.mouse.move(cornerTarget.x + 90, cornerTarget.y - 70, { steps: 10 });
  await page.mouse.up();
  await new Promise((resolve) => setTimeout(resolve, 500));
  const shear = await page.evaluate(() => {
    const m = window.__scene3d.measure().objects[0].matrix;
    const c0 = [m[0], m[1], m[2]];
    const c1 = [m[4], m[5], m[6]];
    const n0 = Math.hypot(...c0);
    const n1 = Math.hypot(...c1);
    return {
      cos: (c0[0] * c1[0] + c0[1] * c1[1] + c0[2] * c1[2]) / (n0 * n1),
      scale: [n0, n1],
    };
  });
  check('dragging a rounded-corner side scales one artwork axis without shearing',
    Math.abs(shear.cos) < 0.005
    && (Math.abs(shear.scale[0] - 1) > 0.02 || Math.abs(shear.scale[1] - 1) > 0.02),
    JSON.stringify({ target: cornerTarget, ...shear }));
} else {
  check('dragging a rounded-corner side scales one artwork axis without shearing',
    false, 'no diagonal side target');
}

// A connected organic silhouette with long curved legs must stay one closed
// contour. A broken tracer closes it with a chord across the artwork, which
// becomes a huge fan-shaped side wall.
const complex = await page.evaluate(async () => {
  const s = window.__scene3d;
  for (const object of s.measure().objects) s.remove(object.id);
  const added = await s.addDocument('inkscape/tiger.svg');
  s.setTransform(added.id, { position: [0, 0, 0] });
  s.extrudeObject(added.id, 70);
  await new Promise((resolve) => setTimeout(resolve, 600));
  const object = s.measure().objects[0];
  const snapshot = await s.sceneSnapshot();
  const entry = snapshot.doc.objects.find((item) => item.kind === 'extrusion');
  const contour = entry?.extrusionContours?.[0] || [];
  let maxEdge = 0;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < contour.length; i++) {
    minX = Math.min(minX, contour[i][0]);
    minY = Math.min(minY, contour[i][1]);
    maxX = Math.max(maxX, contour[i][0]);
    maxY = Math.max(maxY, contour[i][1]);
    if (i > 0) {
      maxEdge = Math.max(maxEdge, Math.hypot(
        contour[i][0] - contour[i - 1][0], contour[i][1] - contour[i - 1][1],
      ));
    }
  }
  const diagonal = Math.hypot(maxX - minX, maxY - minY);
  return {
    extrusion: object.extrusion,
    maxEdge,
    diagonal,
    colours: entry?.extrusionSideColors || [],
  };
});
await page.screenshot({ path: join(OUT, 'tiger-extrusion.png') });
check('organic artwork keeps one closed silhouette without cross-shape chords',
  complex.extrusion?.contours === 1 && complex.extrusion?.points > 200
  && complex.extrusion?.sideFaces === complex.extrusion?.points
  && complex.diagonal > 0 && complex.maxEdge < complex.diagonal * 0.8,
  JSON.stringify({ extrusion: complex.extrusion, maxEdge: complex.maxEdge, diagonal: complex.diagonal }));
// Tiger is orange and black; a vivid-blue side sample means the sampler left the
// wall and found an interior feature instead of the edge colour.
const vividBlue = complex.colours.flat().filter((hex) => {
  const value = String(hex || '').replace('#', '');
  const r = parseInt(value.slice(0, 2), 16);
  const g = parseInt(value.slice(2, 4), 16);
  const b = parseInt(value.slice(4, 6), 16);
  return b > 100 && b > r * 1.6 && b > g * 1.6;
});
check('side colours stay on the wall, not on an interior feature',
  complex.colours.length > 0 && vividBlue.length === 0,
  JSON.stringify({ quads: complex.colours.length, vividBlue: vividBlue.slice(0, 4) }));

// Smooth shades each wall along its depth instead of interpolating along the
// contour, because a contour ramp faded every stripe. Solid is the default, so
// start from Exact and compare the two sampled modes.
const smoothStripes = await page.evaluate(async () => {
  const s = window.__scene3d;
  s.setRendererMode('cpu');
  document.querySelector('.side-color-mode[data-side-color="exact"]')?.click();
  s.setView(-30, 18, 1);
  s.setTarget(0, 0, 0);
  await new Promise((resolve) => setTimeout(resolve, 700));
  const canvas = document.getElementById('view');
  const read = () => canvas.getContext('2d')
    .getImageData(0, 0, canvas.width, canvas.height).data;
  const exactPixels = read();
  document.querySelector('.side-color-mode[data-side-color="smooth"]')?.click();
  await new Promise((resolve) => setTimeout(resolve, 900));
  const smoothPixels = read();
  let changed = 0;
  // The two most common colours among the pixels that changed: the band colours
  // on either side of a stripe boundary.
  const counts = new Map();
  for (let i = 0; i < exactPixels.length; i += 4) {
    if (Math.abs(exactPixels[i] - smoothPixels[i])
      + Math.abs(exactPixels[i + 1] - smoothPixels[i + 1])
      + Math.abs(exactPixels[i + 2] - smoothPixels[i + 2]) > 12) {
      changed += 1;
      const key = (exactPixels[i] << 16) | (exactPixels[i + 1] << 8) | exactPixels[i + 2];
      counts.set(key, (counts.get(key) || 0) + 1);
    }
  }
  // The pair among the most common wall colours that are farthest apart: the
  // two bands a stripe boundary actually separates.
  const leaders = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([key]) => [
    (key >> 16) & 255, (key >> 8) & 255, key & 255,
  ]);
  let bands = [];
  let widest = 0;
  for (let i = 0; i < leaders.length; i++) {
    for (let j = i + 1; j < leaders.length; j++) {
      const gap = Math.hypot(
        leaders[i][0] - leaders[j][0],
        leaders[i][1] - leaders[j][1],
        leaders[i][2] - leaders[j][2],
      );
      if (gap > widest) {
        widest = gap;
        bands = [leaders[i], leaders[j]];
      }
    }
  }
  // A clean cut between two bands is one antialiased seam a pixel or two wide;
  // a blend is a ramp with dozens of intermediate colours. Count distinct
  // colours among the wall pixels that changed, restricted to the segment
  // between the two band colours so the background cannot contribute.
  const [bandA, bandB] = bands.length >= 2 ? bands : [[0, 0, 0], [0, 0, 0]];
  const axis = [bandB[0] - bandA[0], bandB[1] - bandA[1], bandB[2] - bandA[2]];
  const axisLength = axis[0] * axis[0] + axis[1] * axis[1] + axis[2] * axis[2];
  const rampColours = (pixels) => {
    const seen = new Set();
    if (!axisLength) return seen;
    for (let i = 0; i < pixels.length; i += 4) {
      if (Math.abs(exactPixels[i] - smoothPixels[i])
        + Math.abs(exactPixels[i + 1] - smoothPixels[i + 1])
        + Math.abs(exactPixels[i + 2] - smoothPixels[i + 2]) <= 12) continue;
      const r = pixels[i] - bandA[0];
      const g = pixels[i + 1] - bandA[1];
      const b = pixels[i + 2] - bandA[2];
      const t = (r * axis[0] + g * axis[1] + b * axis[2]) / axisLength;
      if (t <= 0.15 || t >= 0.85) continue;
      const dr = r - axis[0] * t;
      const dg = g - axis[1] * t;
      const db = b - axis[2] * t;
      if (Math.hypot(dr, dg, db) < 24) seen.add((pixels[i] << 16) | (pixels[i + 1] << 8) | pixels[i + 2]);
    }
    return seen.size;
  };
  const rampExact = rampColours(exactPixels);
  const rampSmooth = rampColours(smoothPixels);
  const mode = s.measure().objects[0].extrusion?.sideColorMode;
  document.querySelector('.side-color-mode[data-side-color="exact"]')?.click();
  await new Promise((resolve) => setTimeout(resolve, 500));
  return {
    changed,
    mode,
    bands,
    rampExact,
    rampSmooth,
  };
});
check('smooth side colours interpolate the sampled edge colours',
  smoothStripes.mode === 'smooth' && smoothStripes.changed > 1000,
  JSON.stringify(smoothStripes));
// The report was "the colours are all separated with clean cuts instead of
// smoothly blending into each other". Blending is a property of the emitted
// samples, so measure that directly: a wall whose two raw samples differ by a
// lot must have feathered stops that differ by much less. Pixel counting here
// only measured antialiasing and drifted with the bake resolution.
const blend = await page.evaluate(() => window.__scene3d.measure().objects[0].extrusion?.blend);
check('smooth side colours blend the bands into each other',
  Boolean(blend) && blend.graded > 0 && blend.maxSmooth < blend.maxRaw * 0.9,
  JSON.stringify(blend));

// Drag the star itself in Extrude mode: this is the user-facing conversion
// path, not just the model helper.
await page.evaluate(() => {
  const s = window.__scene3d;
  for (const object of s.measure().objects) s.remove(object.id);
  return s.addDocument('3d/extrude-star.svg').then((added) => {
    s.setTransform(added.id, { position: [0, 0, 0] });
    s.setCamera({ position: [-280, 190, -520], rotation: [0, 0, 0], lens: 'perspective', fov: 48, resolution: [1280, 960] });
    s.setMouseMode('extrude');
  });
});
await new Promise((resolve) => setTimeout(resolve, 250));
const starBox = await page.evaluate(() => {
  const rect = document.getElementById('view').getBoundingClientRect();
  return { x: rect.left, y: rect.top, w: rect.width, h: rect.height };
});
await page.mouse.move(starBox.x + starBox.w / 2, starBox.y + starBox.h / 2);
await page.mouse.down();
await page.mouse.move(starBox.x + starBox.w / 2, starBox.y + starBox.h / 2 - 80, { steps: 12 });
await page.mouse.up();
await new Promise((resolve) => setTimeout(resolve, 400));
const starDrag = await page.evaluate(() => window.__scene3d.measure().objects[0]);
check('dragging the star itself converts its exact contour to an extrusion',
  starDrag.kind === 'extrusion' && starDrag.extrusion?.points === 10
  && starDrag.extrusion?.depth > 1,
  JSON.stringify(starDrag.extrusion));

// Drag a flat plane to extrude it into a solid. The first movement converts
// the vector object; the release records one undo step.
await page.evaluate(() => {
  const s = window.__scene3d;
  for (const object of s.measure().objects) s.remove(object.id);
  s.addPlane();
  const id = s.measure().objects[0].id;
  s.setTransform(id, { position: [0, 0, 0] });
  s.setCamera({ position: [-260, 190, -500], rotation: [0, 0, 0], lens: 'perspective', fov: 48, resolution: [1280, 960] });
  s.setMouseMode('extrude');
});
await new Promise((resolve) => setTimeout(resolve, 200));
const box = await page.evaluate(() => {
  const rect = document.getElementById('view').getBoundingClientRect();
  return { x: rect.left, y: rect.top, w: rect.width, h: rect.height };
});
const centerX = box.x + box.w / 2;
const centerY = box.y + box.h / 2;
await page.mouse.move(centerX, centerY);
await page.mouse.down();
await page.mouse.move(centerX, centerY - 90, { steps: 12 });
await page.mouse.up();
await new Promise((resolve) => setTimeout(resolve, 400));
const dragged = await page.evaluate(() => ({
  object: window.__scene3d.measure().objects[0],
  history: window.__scene3d.historyState(),
}));
await page.screenshot({ path: join(OUT, 'plane-drag.png') });
check('dragging a vector shape converts it into an extrusion',
  dragged.object.kind === 'extrusion' && dragged.object.extrusion?.depth > 1,
  JSON.stringify(dragged.object.extrusion));
check('a plane extrusion keeps the plane colour on its sides',
  dragged.object.extrusion?.sideFill === dragged.object.planeFill,
  JSON.stringify({ side: dragged.object.extrusion?.sideFill, plane: dragged.object.planeFill }));
check('the drag records one undo entry', dragged.history.undo >= 2,
  JSON.stringify(dragged.history));
const undone = await page.evaluate(() => {
  window.__scene3d.undo();
  return { object: window.__scene3d.measure().objects[0], history: window.__scene3d.historyState() };
});
check('undo restores the flat shape', undone.object.kind === 'shape',
  JSON.stringify({ kind: undone.object.kind, history: undone.history }));
await page.evaluate(() => window.__scene3d.redo());

// A cube face grows or shrinks along its normal; the opposite face stays put.
await page.evaluate(() => {
  const s = window.__scene3d;
  for (const object of s.measure().objects) s.remove(object.id);
  s.addCube();
  const id = s.measure().objects[0].id;
  s.setTransform(id, { position: [0, 0, 0] });
  s.setCamera({ position: [-260, 190, -500], rotation: [0, 0, 0], lens: 'perspective', fov: 48, resolution: [1280, 960] });
  s.setMouseMode('extrude');
});
await new Promise((resolve) => setTimeout(resolve, 250));
await page.mouse.move(centerX, centerY);
await page.mouse.down();
await page.mouse.move(centerX, centerY - 80, { steps: 12 });
await page.mouse.up();
await new Promise((resolve) => setTimeout(resolve, 400));
const cube = await page.evaluate(() => ({
  object: window.__scene3d.measure().objects[0],
  history: window.__scene3d.historyState(),
}));
await page.screenshot({ path: join(OUT, 'cube-face.png') });
check('dragging a cube face changes exactly one box dimension',
  cube.object.kind === 'cube'
  && cube.object.size.some((value, index) => Math.abs(value - [100, 100, 100][index]) > 0.1)
  && cube.object.size.filter((value) => Math.abs(value - 100) > 0.1).length === 1,
  JSON.stringify({ size: cube.object.size, history: cube.history }));

// Find a visible cube side or top face and drag it. This proves a face other
// than front/back also reaches the box-resize path.
const sideTarget = await page.evaluate(() => {
  const s = window.__scene3d;
  const canvas = document.getElementById('view');
  const rect = canvas.getBoundingClientRect();
  for (let y = rect.top + 100; y < rect.bottom - 80; y += 14) {
    for (let x = rect.left + 100; x < rect.right - 80; x += 14) {
      const target = s.extrudeProbe(x, y);
      if (target && target.side && !['front', 'back'].includes(target.side)) {
        return { x, y, side: target.side };
      }
    }
  }
  return null;
});
if (sideTarget) {
  const before = await page.evaluate(() => window.__scene3d.measure().objects[0].size);
  await page.mouse.move(sideTarget.x, sideTarget.y);
  await page.mouse.down();
  await page.mouse.move(sideTarget.x, sideTarget.y - 45, { steps: 8 });
  await page.mouse.up();
  await new Promise((resolve) => setTimeout(resolve, 300));
  const after = await page.evaluate(() => window.__scene3d.measure().objects[0].size);
  const changed = after.filter((value, index) => Math.abs(value - before[index]) > 0.1).length;
  check(`dragging cube ${sideTarget.side} face resizes the box`,
    changed === 1, JSON.stringify({ side: sideTarget.side, before, after }));
} else {
  check('a non-front cube face is pickable', false, 'no side target found');
}

// Edge-on: both end faces are culled, but the side band must remain visible.
await page.evaluate(() => {
  const s = window.__scene3d;
  for (const object of s.measure().objects) s.remove(object.id);
  s.addPlane();
  const id = s.measure().objects[0].id;
  s.setTransform(id, { position: [0, 0, 0], rotation: [0, 90, 0] });
  s.extrudeObject(id, 50);
  s.setCamera({ position: [-260, 190, -500], rotation: [0, 0, 0], lens: 'perspective', fov: 48, resolution: [1280, 960] });
});
await new Promise((resolve) => setTimeout(resolve, 350));
const edgeOn = await page.evaluate(() => window.__scene3d.measure());
await page.screenshot({ path: join(OUT, 'edge-on.png') });
check('an edge-on extrusion still renders its side band',
  edgeOn.render.entries.length === 1 && edgeOn.render.draws >= 1,
  JSON.stringify({ entries: edgeOn.render.entries, draws: edgeOn.render.draws }));

// Side extrusion must hinge on the opposite side, not slide the solid.
await page.evaluate(() => {
  const s = window.__scene3d;
  for (const object of s.measure().objects) s.remove(object.id);
  s.addPlane();
  const id = s.measure().objects[0].id;
  s.setTransform(id, { position: [0, 0, 0] });
  s.extrudeObject(id, 50);
  s.setCamera({ position: [-260, 190, -500], rotation: [0, 0, 0], lens: 'perspective', fov: 48, resolution: [1280, 960] });
  s.setMouseMode('extrude');
  // Keep the inspector from covering the right-hand side face while probing.
  document.getElementById('inspector-close')?.click();
});
await new Promise((resolve) => setTimeout(resolve, 400));
const holdTarget = await page.evaluate(() => {
  const s = window.__scene3d;
  const rect = document.getElementById('view').getBoundingClientRect();
  // Probe only the left half of the viewport: the inspector column covers the
  // right edge and a pointerdown there belongs to the panel, not the canvas.
  const rightLimit = rect.left + (rect.right - rect.left) * 0.65;
  for (let y = rect.top + 80; y < rect.bottom - 80; y += 10) {
    for (let x = rect.left + 80; x < rightLimit; x += 10) {
      const target = s.extrudeProbe(x, y);
      if (target && Math.abs(target.normal[0]) > 0.8) return { x, y, normal: target.normal };
    }
  }
  return null;
});
if (holdTarget) {
  const beforeHold = await page.evaluate(() => window.__scene3d.measure().objects[0].bounds);
  const direction = holdTarget.normal[0] > 0 ? -70 : 70;
  await page.mouse.move(holdTarget.x, holdTarget.y);
  await page.mouse.down();
  await page.mouse.move(holdTarget.x + direction, holdTarget.y, { steps: 10 });
  await page.mouse.up();
  await new Promise((resolve) => setTimeout(resolve, 300));
  const afterHold = await page.evaluate(() => window.__scene3d.measure().objects[0].bounds);
  const opposite = holdTarget.normal[0] > 0 ? 'min' : 'max';
  check('extruding one side holds the opposite side still and moves the active side',
    Math.abs(afterHold[opposite][0] - beforeHold[opposite][0]) < 0.5
    && Math.abs(afterHold.size[0] - beforeHold.size[0]) > 1,
    JSON.stringify({ normal: holdTarget.normal, opposite, before: beforeHold, after: afterHold }));
} else {
  check('extruding one side holds the opposite side still', false, 'no horizontal side target');
}

// Empty space in Extrude mode keeps normal orbit navigation.
const beforeOrbit = await page.evaluate(() => window.__scene3d.measure().view);
const emptyX = box.x + 40;
const emptyY = box.y + box.h - 40;
const emptyProbe = await page.evaluate(([x, y]) => window.__scene3d.extrudeProbe(x, y), [emptyX, emptyY]);
if (!emptyProbe) {
  await page.mouse.move(emptyX, emptyY);
  await page.mouse.down();
  await page.mouse.move(emptyX + 100, emptyY - 50, { steps: 10 });
  await page.mouse.up();
  await new Promise((resolve) => setTimeout(resolve, 300));
}
const afterOrbit = await page.evaluate(() => window.__scene3d.measure().view);
check('Extrude mode orbits when the pointer is over empty space',
  !emptyProbe && (Math.abs(afterOrbit.yaw - beforeOrbit.yaw) > 1
    || Math.abs(afterOrbit.pitch - beforeOrbit.pitch) > 1),
  JSON.stringify({ emptyProbe, before: beforeOrbit, after: afterOrbit }));

// Dragging a flat plane through the fixed face must flip the signed depth and
// leave the fixed face in place while the active face crosses to the far side.
await page.evaluate(() => {
  const s = window.__scene3d;
  for (const object of s.measure().objects) s.remove(object.id);
  s.addPlane();
  const id = s.measure().objects[0].id;
  s.setTransform(id, { position: [0, 0, 0] });
  s.setCamera({ position: [-260, 190, -500], rotation: [0, 0, 0], lens: 'perspective', fov: 48, resolution: [1280, 960] });
  s.setMouseMode('extrude');
});
await new Promise((resolve) => setTimeout(resolve, 350));
await page.mouse.move(centerX, centerY);
await page.mouse.down();
await page.mouse.move(centerX, centerY + 260, { steps: 20 });
await page.mouse.up();
await new Promise((resolve) => setTimeout(resolve, 350));
let through = await page.evaluate(() => window.__scene3d.measure().objects[0]);
if (through.extrusion?.depth >= 0) {
  await page.evaluate(() => window.__scene3d.undo());
  await new Promise((resolve) => setTimeout(resolve, 250));
  await page.mouse.move(centerX, centerY);
  await page.mouse.down();
  await page.mouse.move(centerX, centerY - 260, { steps: 20 });
  await page.mouse.up();
  await new Promise((resolve) => setTimeout(resolve, 350));
  through = await page.evaluate(() => window.__scene3d.measure().objects[0]);
}
await page.screenshot({ path: join(OUT, 'through.png') });
check('a flat plane can extrude through the fixed face',
  through.kind === 'extrusion' && through.extrusion?.depth < -1
  && Math.abs(through.bounds.max[2]) < 0.1,
  JSON.stringify({ extrusion: through.extrusion, bounds: through.bounds }));

// Both main faces must be individually pickable, and dragging the back face
// must move it rather than the front face.
await page.evaluate(() => {
  const s = window.__scene3d;
  for (const object of s.measure().objects) s.remove(object.id);
  s.addPlane();
  const id = s.measure().objects[0].id;
  s.setTransform(id, { position: [0, 0, 0] });
  s.extrudeObject(id, 50);
  s.setTarget(0, 0, 0);
  s.setView(0, 15, 1);
  s.setMouseMode('extrude');
});
await new Promise((resolve) => setTimeout(resolve, 350));
const frontProbe = await page.evaluate(([x, y]) => window.__scene3d.extrudeProbe(x, y), [centerX, centerY]);
await page.evaluate(() => window.__scene3d.setView(180, 15, 1));
await new Promise((resolve) => setTimeout(resolve, 350));
const backProbe = await page.evaluate(([x, y]) => window.__scene3d.extrudeProbe(x, y), [centerX, centerY]);
check('front and back main faces are separately pickable',
  frontProbe && backProbe && ['front', 'back'].includes(frontProbe.side)
  && ['front', 'back'].includes(backProbe.side) && frontProbe.side !== backProbe.side,
  JSON.stringify({ front: frontProbe?.side, back: backProbe?.side }));

await page.evaluate(() => window.__scene3d.setView(0, 15, 1));
await new Promise((resolve) => setTimeout(resolve, 300));
const faceBefore = await page.evaluate(() => {
  const s = window.__scene3d;
  return { bounds: s.measure().objects[0].bounds, target: s.extrudeProbe(...[0, 0]) };
});
const faceTarget = await page.evaluate(([x, y]) => window.__scene3d.extrudeProbe(x, y), [centerX, centerY]);
await page.mouse.move(centerX, centerY);
await page.mouse.down();
await page.mouse.move(centerX, centerY - 80, { steps: 10 });
await page.mouse.up();
await new Promise((resolve) => setTimeout(resolve, 350));
const faceAfter = await page.evaluate(() => window.__scene3d.measure().objects[0].bounds);
const fixedAxis = faceTarget.normal[2] > 0 ? 'min' : 'max';
check('dragging one main face holds the other main face fixed',
  faceTarget && Math.abs(faceAfter[fixedAxis][2] - faceBefore.bounds[fixedAxis][2]) < 0.5,
  JSON.stringify({ target: faceTarget, before: faceBefore.bounds, after: faceAfter }));

// A retained frame must keep an extrusion sharp while the camera moves. The
// solid is baked into the same object textures as a flat vector, and its side
// band is one coloured mesh drawn in a single call, so a drag only changes
// uniforms. Each mode gets its own page so the local storage preference is
// applied at boot.
async function snapshotExtrusion(mode) {
  const shotPage = await browser.newPage();
  await shotPage.setViewport({ width: 1280, height: 800 });
  await shotPage.evaluateOnNewDocument((nextMode) => {
    try {
      localStorage.setItem('setpiece-renderer-mode', nextMode);
      localStorage.setItem('setpiece-render-style-mode', 'editor');
    } catch {}
  }, mode);
  shotPage.on('pageerror', (error) => pageErrors.push(`[${mode}] ${String(error.message || error)}`));
  await shotPage.goto(`${server.url}/app/scene.html`, { waitUntil: 'load', timeout: 30000 });
  await shotPage.waitForFunction('window.__sceneReady === true', { timeout: 30000 });
  const info = await shotPage.evaluate(async (mode) => {
    const s = window.__scene3d;
    for (const object of s.measure().objects) s.remove(object.id);
    const added = await s.addDocument('3d/extrude-star.svg');
    s.extrudeObject(added.id, 90);
    s.select(added.id);
    // An orange wall against the yellow face makes the band itself part of the
    // parity measurement; a wall coloured like the face would hide it.
    document.querySelector('.side-color-mode[data-side-color="solid"]').click();
    const input = document.getElementById('side-solid-color');
    input.value = '#ff6a00';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    s.setCamera({ position: [-420, 260, -420], rotation: [0, 0, 0], lens: 'perspective', fov: 48, resolution: [1280, 960] });
    await new Promise((resolve) => setTimeout(resolve, 1200));
    const measured = s.measure();
    // Capture the canvases, not the page. The #view underlay is a desynchronized
    // 2D canvas, and a headless page screenshot can miss its front buffer after
    // a renderer switch (the CPU image came out blank while the canvas itself
    // held the painting). Drawing #view and #gl-view inside the render frame
    // gives both modes the same deterministic composite: background, grid and
    // overlays from #view, retained artwork from #gl-view. The imperceptible FOV
    // change forces one fresh render so the queued rAF is ours.
    s.setCamera({ position: [-420, 260, -420], rotation: [0, 0, 0], lens: 'perspective', fov: 48.000001, resolution: [1280, 960] });
    const dataUrl = await new Promise((resolve) => requestAnimationFrame(() => {
      const view = document.getElementById('view');
      const glView = document.getElementById('gl-view');
      const shot = document.createElement('canvas');
      shot.width = view.width;
      shot.height = view.height;
      const context = shot.getContext('2d');
      context.drawImage(view, 0, 0);
      if (mode === 'webgl2') {
        context.drawImage(glView, 0, 0);
        // Selection, the camera icon and the origin marker live on their own
        // overlay canvas in a retained frame but on #view in CPU mode. Both
        // captures must include the same layers or the comparison measures the
        // selection outline rather than the artwork.
        context.drawImage(document.getElementById('overlay-view'), 0, 0);
      }
      resolve(shot.toDataURL('image/png'));
    }));
    return {
      dataUrl,
      render: measured.render,
      effective: measured.renderer.effective,
      extrusion: measured.objects[0]?.extrusion,
    };
  }, mode);
  const path = join(OUT, `retained-${mode}.png`);
  if (info.dataUrl) writeFileSync(path, Buffer.from(info.dataUrl.split(',')[1], 'base64'));
  let drag = null;
  if (mode === 'webgl2') {
    const middle = await shotPage.evaluate(() => {
      const box = document.getElementById('view').getBoundingClientRect();
      return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
    });
    await shotPage.mouse.move(middle.x, middle.y);
    await shotPage.mouse.down();
    await shotPage.mouse.move(middle.x + 40, middle.y + 20, { steps: 4 });
    await new Promise((resolve) => setTimeout(resolve, 450));
    drag = await shotPage.evaluate(() => window.__scene3d.measure().render);
    await shotPage.mouse.up();
  }
  await shotPage.close();
  return { ...info, path, drag };
}

const retainedFrame = await snapshotExtrusion('webgl2');
check('an extruded frame stays on the retained WebGL2 path at full quality',
  retainedFrame.effective === 'webgl2'
  && retainedFrame.render?.retained === true
  && retainedFrame.render?.quality === 1
  && retainedFrame.render?.fallback == null
  && retainedFrame.render?.draws >= 2
  && retainedFrame.extrusion?.sideFaces === 10,
  JSON.stringify({ effective: retainedFrame.effective, render: retainedFrame.render }));

check('an extrusion drag keeps retained quality instead of collapsing the preview',
  retainedFrame.drag?.retained === true && retainedFrame.drag?.quality === 1,
  JSON.stringify(retainedFrame.drag));

const cpuFrame = await snapshotExtrusion('cpu');
function shotFromDataUrl(dataUrl) {
  return decodePNG(Buffer.from(dataUrl.split(',')[1], 'base64'));
}
const retainedShot = shotFromDataUrl(retainedFrame.dataUrl);
const cpuShot = shotFromDataUrl(cpuFrame.dataUrl);
const retainedParity = compareRGBA(
  retainedShot.data,
  cpuShot.data,
  Math.min(retainedShot.width, cpuShot.width),
  Math.min(retainedShot.height, cpuShot.height),
);
check('retained WebGL2 and CPU agree on the extruded solid at rest',
  retainedParity.ssim >= 0.975
  && retainedParity.mae <= 3
  && retainedParity.pctOver48 <= 2,
  JSON.stringify({ effective: [retainedFrame.effective, cpuFrame.effective], ...retainedParity }));

await check('no page errors', pageErrors.length === 0, pageErrors.join('; '));

const report = { checks: results.length, failures, pageErrors, results, outputs: OUT };
writeFileSync(join(OUT, 'report.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify({ checks: results.length, failures, pageErrors, outputs: OUT }, null, 2));
await browser.close();
await server.close();
if (failures.length || pageErrors.length) process.exitCode = 1;
