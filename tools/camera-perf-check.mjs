#!/usr/bin/env node
// Camera-operation performance guard for the retained WebGL2 path.
//
// Builds a jail-cell-like scene programmatically (intersecting planar walls,
// floor/bed planes, three point/spot lights, soft shadows and a flat material
// graph shape), then drags the orbit camera while measuring animation-frame
// intervals. Shadow lightmaps must be reused across camera moves (no CPU
// rebake); hardware GPUs must hold the 60 FPS budgets, while the documented
// SwiftShader software fallback (AGENTS.md) uses wider regression budgets.

import { decodePNG } from '../engine/src/png-decode.js';
import { startWorkspaceServer, launchWebGLBrowser } from './gpu-harness.mjs';

const failures = [];
const errors = [];
let checks = 0;
const check = (condition, message) => {
  checks += 1;
  if (!condition) failures.push(message);
  else console.log(`  ok   ${message}`);
};
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const server = await startWorkspaceServer();
const browser = await launchWebGLBrowser();
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 800 });
  page.on('pageerror', (error) => errors.push(String(error?.stack || error)));
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
  await page.evaluateOnNewDocument(() => {
    Object.defineProperty(navigator, 'webdriver', { get: () => false });
    window.__SETPIECE_HEADLESS__ = true;
  });
  await page.goto(`${server.url}/app/scene.html`, { waitUntil: 'load', timeout: 30_000 });
  await page.waitForFunction('window.__scene3d && window.__scene3d.measure().objects.length > 0', { timeout: 30_000 });
  await wait(350);

  const setup = await page.evaluate(async () => {
    const ed = window.__scene3d;
    for (const object of ed.measure().objects) ed.remove(object.id);
    for (const light of ed.worldState().settings.lighting.lights) ed.removeWorldLight(light.id);
    ed.setRendererMode('webgl2');
    ed.setRenderMode('rendered');
    ed.setWorldLighting(true);
    ed.updateWorldLighting?.({ exposure: 1, ambientColor: '#ffffff', ambientIntensity: 0.15 });
    ed.setViewMode('orbit');

    const plane = (name, position, rotation, scale) => {
      const object = ed.addPlane();
      ed.setTransform(object.id, { position, rotation, scale });
      return object.id;
    };
    const floor = plane('Floor', [0, -60, 0], [90, 0, 0], [1.4, 1.4, 1]);
    const wall = plane('Door wall', [0, 0, 0], [0, 0, 0], [1.4, 1.2, 1]);
    const sideWall = plane('Side wall', [69, 0, -69], [0, -90, 0], [1.4, 1.2, 1]);
    const bedTop = plane('Bed top', [-2.9, -44.3, -93.9], [90, 0, 0], [0.57, 1.07, 1]);
    const bedSide = plane('Bed side', [-25.8, -53.1, -93.9], [0, -90, 0], [1.07, 0.307, 1]);

    // A plain material graph on a shape: the retained path must draw it as a
    // flat unlit material texture instead of falling back to the CPU.
    const panel = plane('Graph panel', [0, 0, 69], [0, 0, 0], [1, 1, 1]);
    ed.select(panel);
    document.getElementById('workbench-graph').click();
    let graph = null;
    for (let attempt = 0; attempt < 40 && !graph; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      graph = ed.graph();
    }
    let templateResult = null;
    if (graph?.applyTemplate) templateResult = await graph.applyTemplate('toon-gradient');
    await new Promise((resolve) => setTimeout(resolve, 900));
    const panelGraphDoc = graph?.serialize ? graph.serialize() : null;
    document.getElementById('workbench-graph').click();
    ed.select(floor);

    // Three lights like the attached jail scene: spot + point + a far spot.
    const spot = ed.addLight({
      type: 'spot', color: '#f2f2ff', intensity: 1.6, range: 600,
      coneAngle: 42, penumbra: 0.45, position: [-5, 110, -73], target: [0, -40, -70],
      shadowSoftness: 0.35, enabled: true,
    });
    ed.addLight({
      type: 'point', color: '#ffffff', intensity: 0.9, range: 600,
      position: [-5, 53, -73], shadowSoftness: 0.35, enabled: true,
    });
    const farSpot = ed.addLight({
      type: 'spot', color: '#f2f2ff', intensity: 1.2, range: 600,
      coneAngle: 35, penumbra: 0.45, position: [12, 26, 13], target: [12, 26, 100],
      shadowSoftness: 0.35, enabled: true,
    });

    ed.setTarget(48, 18, -46);
    ed.setView(-90, 16, 1.58);
    await new Promise((resolve) => setTimeout(resolve, 700));
    const measured = ed.measure();
    return {
      ids: { floor, wall, sideWall, bedTop, bedSide, panel, spot: spot?.id || null, farSpot: farSpot?.id || null },
      templateResult, panelGraphDoc,
      debug: {
        graphExists: Boolean(graph),
        workbenchHidden: document.getElementById('workbench').hidden,
        workbenchPanel: ed.measure().workbenchPanel,
        graphTitle: document.getElementById('graph-title')?.textContent || '',
        targetId: ed.measure().graphTargetId,
        targetKind: ed.measure().graphTargetKind,
      },
      retained: measured.render?.retained,
      fallback: measured.render?.fallback,
      effective: measured.renderer?.effective,
      software: Boolean(measured.renderer?.webgl?.software),
      shadowLightmaps: measured.shadowLightmaps,
      material: measured.objects.find((object) => object.id === panel)?.material,
      panelInfo: measured.objects.find((object) => object.id === panel),
      graphInfo: ed.graph()?.serialize?.() ? { nodes: ed.graph().serialize().nodes.map((node) => node.kind) } : null,
      objects: measured.objects.length,
    };
  });
  check(setup.retained === true && setup.fallback === null && setup.effective === 'webgl2',
    `jail-like scene with material graph and intersecting planes stays on retained WebGL2 (${setup.fallback || setup.effective})`);
  check(setup.material === true || setup.panelInfo?.materialFlat === true
    || setup.panelInfo?.materialResolution > 0,
  `flat material graph shape reports a retained material surface (${JSON.stringify({ material: setup.material, flat: setup.panelInfo?.materialFlat, resolution: setup.panelInfo?.materialResolution, graph: setup.panelInfo?.graph, template: setup.templateResult, nodes: setup.panelGraphDoc?.nodes?.map((node) => node.kind), debug: setup.debug })}`);
  check(setup.shadowLightmaps.bakes >= 5 && setup.shadowLightmaps.totalMs < 400,
    `${setup.shadowLightmaps.bakes} shadow lightmaps bake once during load (${setup.shadowLightmaps.totalMs} ms)`);

  // Multi-grid receivers must remain visible in the viewport: the jail-like
  // fixture mixes grid 14 (floor/walls) with grid 11 (bed). A leaked index
  // buffer binding previously made grid 14 fail drawElements after grid 11 was
  // created, hiding the walls in Rendered mode only.
  const wallPoint = await page.evaluate(() => {
    const ed = window.__scene3d;
    const measured = ed.measure();
    const point = ed.project(0, 0, 0);
    const rect = document.getElementById('view').getBoundingClientRect();
    if (!point) return null;
    return [
      Math.round(rect.left + point[0] * (rect.width / measured.render.width)),
      Math.round(rect.top + point[1] * (rect.height / measured.render.height)),
    ];
  });
  const shot = decodePNG(await page.screenshot({ timeout: 30_000 }));
  let wallLuma = 0;
  if (wallPoint) {
    let total = 0; let count = 0;
    for (let y = wallPoint[1] - 2; y <= wallPoint[1] + 2; y++) {
      for (let x = wallPoint[0] - 2; x <= wallPoint[0] + 2; x++) {
        const i = (y * shot.width + x) * 4;
        total += (shot.data[i] + shot.data[i + 1] + shot.data[i + 2]) / 3;
        count += 1;
      }
    }
    wallLuma = count ? total / count : 0;
  }
  check(wallPoint && wallLuma > 70,
    `all receiver tessellation grids stay drawn after caching (wall luma ${wallLuma.toFixed(1)} at ${JSON.stringify(wallPoint)})`);

  const drag = await page.evaluate(async ({ ids }) => {
    const ed = window.__scene3d;
    const canvas = document.getElementById('view');
    const rect = canvas.getBoundingClientRect();
    const startX = rect.left + rect.width / 2;
    const startY = rect.top + rect.height / 2;
    const bakesBefore = ed.measure().shadowLightmaps.bakes;
    canvas.dispatchEvent(new PointerEvent('pointerdown', {
      bubbles: true, button: 0, pointerId: 1, clientX: startX, clientY: startY,
    }));
    const intervals = [];
    const backendMs = [];
    let last = performance.now();
    for (let i = 0; i < 45; i++) {
      canvas.dispatchEvent(new PointerEvent('pointermove', {
        bubbles: true, pointerId: 1,
        clientX: startX + i * 5,
        clientY: startY + Math.sin(i * 0.2) * 10,
      }));
      await new Promise((resolve) => requestAnimationFrame(resolve));
      const now = performance.now();
      intervals.push(now - last);
      last = now;
      backendMs.push(ed.measure().render?.frameMs || 0);
    }
    canvas.dispatchEvent(new PointerEvent('pointerup', {
      bubbles: true, button: 0, pointerId: 1, clientX: startX + 225, clientY: startY,
    }));
    await new Promise((resolve) => setTimeout(resolve, 350));
    const sorted = [...intervals].sort((a, b) => a - b);
    const m = ed.measure();
    const bakesAfter = m.shadowLightmaps.bakes;
    return {
      avg: intervals.reduce((sum, value) => sum + value, 0) / intervals.length,
      median: sorted[Math.floor(sorted.length / 2)],
      p95: sorted[Math.floor(sorted.length * 0.95)],
      max: sorted[sorted.length - 1],
      backendAvg: backendMs.reduce((sum, value) => sum + value, 0) / backendMs.length,
      backendMax: Math.max(...backendMs),
      bakesBefore,
      bakesAfter,
      retained: m.render?.retained,
      fallback: m.render?.fallback,
      dragQuality: m.render?.dragQuality,
      releaseFrameMs: m.render?.frameMs,
    };
  }, setup);
  check(drag.bakesAfter === drag.bakesBefore,
    `orbit drag reuses cached shadow lightmaps (${drag.bakesBefore} -> ${drag.bakesAfter})`);
  // SwiftShader software rasterisation is the CI fallback, not product
  // performance (AGENTS.md): with the walls now actually drawn, a full room
  // fill costs ~20-30 ms while the CPU submission stays <1 ms. Hardware GPUs
  // still hold the strict 60 FPS budget below; the software fallback gets a
  // wider frame budget but must keep the retained path and cheap backend.
  const dragMedianBudget = setup.software ? 26 : 20;
  const dragAvgBudget = setup.software ? 44 : 24;
  check(drag.retained === true && drag.fallback === null
    && drag.dragQuality >= 0.2 && (setup.software || drag.dragQuality === 1),
  `orbit drag stays retained and keeps the drag loop alive (${drag.retained}/${drag.fallback}/${drag.dragQuality}${setup.software ? ', SwiftShader' : ''})`);
  check(drag.median <= dragMedianBudget && drag.avg <= dragAvgBudget && drag.backendMax <= 14,
    `orbit drag holds the ${setup.software ? 'software fallback' : '60 FPS'} budget (median ${drag.median.toFixed(1)} ms, avg ${drag.avg.toFixed(1)} ms, p95 ${drag.p95.toFixed(1)} ms, backend max ${drag.backendMax.toFixed(1)} ms)`);
  check(drag.releaseFrameMs <= 8,
    `full-quality release frame stays retained and cheap (${drag.releaseFrameMs.toFixed(1)} ms)`);

  // Camera-view pan/rotate path: same retained scene, scene camera dragged.
  const cameraDrag = await page.evaluate(async () => {
    const ed = window.__scene3d;
    ed.select('camera');
    ed.setViewMode('camera');
    await new Promise((resolve) => setTimeout(resolve, 350));
    const canvas = document.getElementById('view');
    const rect = canvas.getBoundingClientRect();
    const startX = rect.left + rect.width / 2;
    const startY = rect.top + rect.height / 2;
    const bakesBefore = ed.measure().shadowLightmaps.bakes;
    canvas.dispatchEvent(new PointerEvent('pointerdown', {
      bubbles: true, button: 0, pointerId: 1, clientX: startX, clientY: startY,
    }));
    const intervals = [];
    let last = performance.now();
    for (let i = 0; i < 30; i++) {
      canvas.dispatchEvent(new PointerEvent('pointermove', {
        bubbles: true, pointerId: 1,
        clientX: startX + i * 4,
        clientY: startY + Math.cos(i * 0.25) * 8,
      }));
      await new Promise((resolve) => requestAnimationFrame(resolve));
      const now = performance.now();
      intervals.push(now - last);
      last = now;
    }
    canvas.dispatchEvent(new PointerEvent('pointerup', {
      bubbles: true, button: 0, pointerId: 1, clientX: startX + 120, clientY: startY,
    }));
    await new Promise((resolve) => setTimeout(resolve, 300));
    const sorted = [...intervals].sort((a, b) => a - b);
    const m = ed.measure();
    return {
      median: sorted[Math.floor(sorted.length / 2)],
      avg: intervals.reduce((sum, value) => sum + value, 0) / intervals.length,
      bakesBefore,
      bakesAfter: m.shadowLightmaps.bakes,
      retained: m.render?.retained,
      fallback: m.render?.fallback,
    };
  });
  const cameraDragAvgBudget = setup.software ? 85 : 30;
  check(cameraDrag.retained === true && cameraDrag.fallback === null
    && cameraDrag.bakesAfter === cameraDrag.bakesBefore
    && cameraDrag.avg <= cameraDragAvgBudget,
  `camera-view scene-camera drag stays retained and reuses lightmaps (avg ${cameraDrag.avg.toFixed(1)} ms, median ${cameraDrag.median.toFixed(1)} ms)`);

  // Camera graph effect active during a camera-view drag. The graph shader
  // runs as an FBO post-process inside the retained WebGL2 backend; it must not
  // reintroduce the canvas-to-canvas readback (previously ~700 ms/frame on
  // SwiftShader).
  const cameraGraphDrag = await page.evaluate(async () => {
    const ed = window.__scene3d;
    ed.select('camera');
    ed.setViewMode('camera');
    document.getElementById('workbench-graph').click();
    let graph = null;
    for (let attempt = 0; attempt < 40 && !graph; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      graph = ed.graph();
    }
    await graph.applyTemplate('camera-invert');
    await new Promise((resolve) => setTimeout(resolve, 500));
    document.getElementById('workbench-graph').click();
    await new Promise((resolve) => setTimeout(resolve, 450));
    const before = ed.measure();
    const canvas = document.getElementById('view');
    const rect = canvas.getBoundingClientRect();
    const startX = rect.left + rect.width / 2;
    const startY = rect.top + rect.height / 2;
    canvas.dispatchEvent(new PointerEvent('pointerdown', {
      bubbles: true, button: 0, pointerId: 1, clientX: startX, clientY: startY,
    }));
    const intervals = [];
    const backendMs = [];
    let last = performance.now();
    for (let i = 0; i < 30; i++) {
      canvas.dispatchEvent(new PointerEvent('pointermove', {
        bubbles: true, pointerId: 1,
        clientX: startX + i * 4,
        clientY: startY + Math.cos(i * 0.25) * 8,
      }));
      await new Promise((resolve) => requestAnimationFrame(resolve));
      const now = performance.now();
      intervals.push(now - last);
      last = now;
      backendMs.push(ed.measure().render?.frameMs || 0);
    }
    canvas.dispatchEvent(new PointerEvent('pointerup', {
      bubbles: true, button: 0, pointerId: 1, clientX: startX + 120, clientY: startY,
    }));
    await new Promise((resolve) => setTimeout(resolve, 300));
    const sorted = [...intervals].sort((a, b) => a - b);
    const after = ed.measure();
    return {
      active: before.cameraGraph?.active,
      backendApplied: after.cameraGraph?.backendApplied,
      previewActive: after.cameraGraph?.previewActive,
      retained: after.render?.retained,
      fallback: after.render?.fallback,
      avg: intervals.reduce((sum, value) => sum + value, 0) / intervals.length,
      median: sorted[Math.floor(sorted.length / 2)],
      backendMax: Math.max(...backendMs),
    };
  });
  check(cameraGraphDrag.active === true && cameraGraphDrag.backendApplied === true
    && cameraGraphDrag.previewActive === false && cameraGraphDrag.retained === true
    && cameraGraphDrag.fallback === null,
  `camera graph effect runs as an in-backend FBO post-process (${JSON.stringify(cameraGraphDrag)})`);
  const cameraGraphAvgBudget = setup.software ? 95 : 36;
  check(cameraGraphDrag.avg <= cameraGraphAvgBudget && cameraGraphDrag.backendMax <= 14,
    `camera-view drag stays ${setup.software ? 'responsive' : 'smooth'} with the camera effect active (avg ${cameraGraphDrag.avg.toFixed(1)} ms, median ${cameraGraphDrag.median.toFixed(1)} ms, backend max ${cameraGraphDrag.backendMax.toFixed(1)} ms)`);

  // Editing light softness changes visibility; it must invalidate and rebake
  // the lightmaps once, then stay cached again.
  const softness = await page.evaluate(async (lightId) => {
    const ed = window.__scene3d;
    const before = ed.measure().shadowLightmaps.bakes;
    ed.updateWorldLight?.(lightId, { shadowSoftness: 0.8 });
    ed.updateLight?.(lightId, { shadowSoftness: 0.8 });
    await new Promise((resolve) => setTimeout(resolve, 350));
    const after = ed.measure().shadowLightmaps;
    return { before, after: after.bakes, totalMs: after.totalMs };
  }, setup.ids.spot);
  check(softness.after > softness.before,
    `changing light softness invalidates shadow lightmaps (${softness.before} -> ${softness.after}, ${softness.totalMs} ms cumulative)`);
} catch (error) {
  errors.push(String(error?.stack || error));
} finally {
  await browser.close();
  await server.close();
}

const ok = failures.length === 0 && errors.length === 0;
console.log(JSON.stringify({ ok, checks, failures, errors }, null, 2));
process.exit(ok ? 0 : 1);
