// Extrusion model and interaction checks.
//
// A single vector fill must keep its exact path contour; a composite uses an
// alpha union so overlapping fills do not become internal side walls. The
// extrusion keeps the source document on both end faces and gives the side
// faces a blank neutral fill.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import puppeteer from 'puppeteer';
import { startWorkspaceServer } from './gpu-harness.mjs';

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
const colorModes = await page.evaluate(async () => {
  const s = window.__scene3d;
  const exact = s.measure().objects[0].extrusion?.sideColorMode;
  const row = document.getElementById('side-color-row');
  const smoothButton = document.querySelector('.side-color-mode[data-side-color="smooth"]');
  const exactButton = document.querySelector('.side-color-mode[data-side-color="exact"]');
  const rowVisible = row && !row.hidden;
  smoothButton?.click();
  await new Promise((resolve) => setTimeout(resolve, 250));
  const smooth = s.measure().objects[0].extrusion?.sideColorMode;
  const smoothPressed = smoothButton?.getAttribute('aria-pressed') === 'true';
  const snapshot = await s.sceneSnapshot();
  const saved = snapshot.doc.objects[0].sideColorMode;
  exactButton?.click();
  await new Promise((resolve) => setTimeout(resolve, 150));
  return {
    exact, smooth, saved, rowVisible, smoothPressed,
    restored: s.measure().objects[0].extrusion?.sideColorMode,
    exactPressed: exactButton?.getAttribute('aria-pressed') === 'true',
  };
});
await page.screenshot({ path: join(OUT, 'logo-exact.png') });
check('extrusion side colours switch between exact and smooth modes',
  colorModes.exact === 'exact' && colorModes.smooth === 'smooth'
  && colorModes.saved === 'smooth' && colorModes.restored === 'exact'
  && colorModes.rowVisible && colorModes.smoothPressed && colorModes.exactPressed,
  JSON.stringify(colorModes));

// A connected organic silhouette with long curved legs must stay one closed
// contour. A broken tracer closes it with a chord across the artwork, which
// becomes a huge fan-shaped side wall.
const complex = await page.evaluate(async () => {
  const s = window.__scene3d;
  for (const object of s.measure().objects) s.remove(object.id);
  const added = await s.addDocument('user/1796371618831-Skultulaartwork.svg');
  s.setTransform(added.id, { position: [0, 0, 0] });
  s.extrudeObject(added.id, 70);
  await new Promise((resolve) => setTimeout(resolve, 600));
  const object = s.measure().objects[0];
  const snapshot = await s.sceneSnapshot();
  const contour = snapshot.doc.objects.find((entry) => entry.kind === 'extrusion')?.extrusionContours?.[0] || [];
  let maxEdge = 0;
  for (let i = 1; i < contour.length; i++) {
    maxEdge = Math.max(maxEdge, Math.hypot(
      contour[i][0] - contour[i - 1][0], contour[i][1] - contour[i - 1][1],
    ));
  }
  return { extrusion: object.extrusion, maxEdge };
});
await page.screenshot({ path: join(OUT, 'skulltula.png') });
check('organic artwork keeps one closed silhouette without cross-shape chords',
  complex.extrusion?.contours === 1 && complex.extrusion?.points > 200
  && complex.extrusion?.sideFaces === complex.extrusion?.points
  && complex.maxEdge < 80,
  JSON.stringify({ extrusion: complex.extrusion, maxEdge: complex.maxEdge }));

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

await check('no page errors', pageErrors.length === 0, pageErrors.join('; '));

const report = { checks: results.length, failures, pageErrors, results, outputs: OUT };
writeFileSync(join(OUT, 'report.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify({ checks: results.length, failures, pageErrors, outputs: OUT }, null, 2));
await browser.close();
await server.close();
if (failures.length || pageErrors.length) process.exitCode = 1;
