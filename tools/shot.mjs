#!/usr/bin/env node
// Screenshot the viewer with headless Chromium.
//
// The sandbox proxy refuses plain HTTP to localhost, so requests are fulfilled
// from disk through interception against a synthetic origin instead.

import puppeteer from 'puppeteer';
import { readFile, writeFile } from 'node:fs/promises';
import { basename, extname, join, normalize } from 'node:path';

const out = process.argv[2] || 'out/viewer.png';
const doc = process.argv[3] || null;
const flags = new Map(
  process.argv.slice(2).filter((a) => a.startsWith('--')).map((a) => {
    const [k, v] = a.replace(/^--/, '').split('=');
    return [k, v ?? true];
  }),
);
const app = flags.get('app') || 'app/index.html';
const root = process.cwd();
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

const browser = await puppeteer.launch({
  headless: true,
  // A screenshot of a live water animation can starve CDP under SwiftShader.
  // Fail the step in seconds rather than leaving a hung browser behind.
  protocolTimeout: 15_000,
  args: [
    '--no-sandbox',
    '--disable-dev-shm-usage',
    '--disable-gpu-sandbox',
    '--enable-unsafe-swiftshader',
    '--no-proxy-server',
    '--force-color-profile=srgb',
    '--font-render-hinting=none',
  ],
});

try {
  const page = await browser.newPage();
  page.setDefaultTimeout(15_000);
  page.setDefaultNavigationTimeout(15_000);
  // Both scene3d.js and the graph editor read this before the first frame.
  // Screenshots want one on-demand frame, not a continuous animation loop.
  await page.evaluateOnNewDocument(() => {
    window.__SETPIECE_HEADLESS__ = true;
  });
  await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 2 });
  const errors = [];
  let captured = false;
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });

  await page.setRequestInterception(true);
  page.on('request', async (request) => {
    const url = new URL(request.url());
    if (url.hostname !== 'viewer.local') {
      request.abort();
      return;
    }
    let path = decodeURIComponent(url.pathname);
    if (path === '/') path = '/app/index.html';
    const full = normalize(join(root, path));
    if (!full.startsWith(root)) { request.abort(); return; }
    try {
      const body = await readFile(full);
      request.respond({
        status: 200,
        contentType: TYPES[extname(full)] || 'application/octet-stream',
        body,
      });
    } catch {
      request.respond({ status: 404, body: 'not found' });
    }
  });

  await page.goto(`http://viewer.local/${app}`, { waitUntil: 'load' });
  await page.waitForFunction('window.__viewerReady === true', { timeout: 30000 });
  if (doc) {
    await page.evaluate((name) => {
      const button = [...document.querySelectorAll('.files button')].find((b) => b.dataset.name === name);
      if (button) button.click();
    }, doc);
    await new Promise((r) => setTimeout(r, 1200));
  }
  if (await page.evaluate('Boolean(window.__viewer3d)')) {
    const target = flags.get('doc');
    if (target) {
      await page.evaluate((path) => window.__viewer3d.load(path), target);
      await new Promise((r) => setTimeout(r, 1600));
    }
    await page.evaluate((spec) => {
      const api = window.__viewer3d;
      if (spec.lens) api.lens(spec.lens);
      if (spec.select) {
        api.select(spec.select);
        api.transform(spec.select, {
          lift: Number(spec.depth || 0),
          tiltX: Number(spec.tiltx || 0),
          tiltY: Number(spec.tilty || 0),
        });
      }
      if (spec.yaw != null || spec.pitch != null || spec.zoom != null) {
        api.view(Number(spec.yaw || 0), Number(spec.pitch || 0), Number(spec.zoom || 1));
      }
    }, {
      select: flags.get('select'),
      depth: flags.get('depth'),
      tiltx: flags.get('tiltx'),
      tilty: flags.get('tilty'),
      lens: flags.get('lens'),
      yaw: flags.get('yaw'),
      pitch: flags.get('pitch'),
      zoom: flags.get('zoom'),
    });
    await new Promise((r) => setTimeout(r, 1500));
    const drag = flags.get('drag');
    if (drag && drag !== true) {
      const [dx, dy] = String(drag).split(',').map(Number);
      const rect = await page.evaluate(() => {
        const canvas = document.querySelector('canvas');
        const box = canvas.getBoundingClientRect();
        return { x: box.x, y: box.y, width: box.width, height: box.height };
      });
      const cx = rect.x + rect.width / 2;
      const cy = rect.y + rect.height / 2;
      await page.mouse.move(cx, cy);
      await page.mouse.down();
      for (let i = 1; i <= 12; i++) {
        await page.mouse.move(cx + (dx * i) / 12, cy + (dy * i) / 12);
        await new Promise((r) => setTimeout(r, 16));
      }
      await new Promise((r) => setTimeout(r, 500));
      await page.screenshot({ path: out });
      captured = true;
      await page.mouse.up();
      await new Promise((r) => setTimeout(r, 300));
    }
  }
  if (await page.evaluate('Boolean(window.__scene3d)')) {
    const remove = flags.get('delete');
    if (remove) {
      for (const id of String(remove).split(',').map((value) => value.trim()).filter(Boolean)) {
        await page.evaluate((target) => window.__scene3d.remove(target), id);
      }
    }
    const add = flags.get('add');
    if (add) {
      const paths = String(add).split(',').map((path) => path.trim()).filter(Boolean);
      await page.evaluate(async (list) => {
        for (const path of list) await window.__scene3d.addDocument(path);
      }, paths);
      await new Promise((r) => setTimeout(r, 1400));
    }
    const selected = flags.get('select');
    if (selected) {
      await page.evaluate((id) => window.__scene3d.select(id), selected);
      await new Promise((r) => setTimeout(r, 250));
    }
    const triple = (value) => String(value).split(',').map(Number);
    const move = flags.get('move');
    const rotate = flags.get('rot');
    const scale = flags.get('scale');
    if (move || rotate || scale) {
      const id = selected && selected !== 'camera'
        ? selected
        : await page.evaluate(() => window.__scene3d.measure().selected?.id || null);
      if (id) {
        await page.evaluate((spec) => {
          window.__scene3d.setTransform(spec.id, {
            ...(spec.move ? { position: spec.move } : {}),
            ...(spec.rotate ? { rotation: spec.rotate } : {}),
            ...(spec.scale ? { scale: spec.scale } : {}),
          });
        }, {
          id,
          move: move ? triple(move) : null,
          rotate: rotate ? triple(rotate) : null,
          scale: scale ? triple(scale) : null,
        });
      }
    }
    const cameraMove = flags.get('camera-move');
    const cameraRotate = flags.get('camera-rot');
    if (cameraMove || cameraRotate) {
      await page.evaluate((spec) => {
        window.__scene3d.setCamera({
          ...(spec.position ? { position: spec.position } : {}),
          ...(spec.rotation ? { rotation: spec.rotation } : {}),
        });
      }, {
        position: cameraMove ? triple(cameraMove) : null,
        rotation: cameraRotate ? triple(cameraRotate) : null,
      });
    }
    if (flags.has('select-camera')) {
      await page.evaluate(() => window.__scene3d.select('camera'));
    }
    if (flags.has('frame-camera')) {
      await page.evaluate(() => window.__scene3d.frameCamera());
    }
    if (flags.has('home')) {
      await page.evaluate(() => window.__scene3d.home());
    }
    const view = flags.get('view');
    if (view) {
      const [yaw, pitch, zoom] = triple(view);
      await page.evaluate((spec) => window.__scene3d.setView(spec.yaw, spec.pitch, spec.zoom), {
        yaw: Number.isFinite(yaw) ? yaw : 0,
        pitch: Number.isFinite(pitch) ? pitch : 0,
        zoom: Number.isFinite(zoom) ? zoom : 1,
      });
    }
    const target = flags.get('target');
    if (target) {
      const [x, y, z] = String(target).split(',').map(Number);
      await page.evaluate((point) => window.__scene3d.setTarget(...point), [x, y, z]);
    }
    if (flags.has('camera-view')) {
      await page.evaluate(() => window.__scene3d.setViewMode('camera'));
    }
    const sceneLens = flags.get('lens');
    if (sceneLens) {
      await page.evaluate((type) => window.__scene3d.setLens(type), sceneLens);
    }
    const sceneWarp = flags.get('warp');
    if (sceneWarp != null) {
      await page.evaluate((value) => window.__scene3d.setWarp(value), Number(sceneWarp));
    }
    const sceneFov = flags.get('camera-fov');
    if (sceneFov != null) {
      await page.evaluate((value) => window.__scene3d.setCamera({ fov: value }), Number(sceneFov));
    }
    if (flags.has('frame2')) {
      await page.evaluate(() => window.__scene3d.frameCamera());
    }
    const lateMove = flags.get('camera-move2');
    const lateRotate = flags.get('camera-rot2');
    if (lateMove || lateRotate) {
      await page.evaluate((spec) => {
        window.__scene3d.setCamera({
          ...(spec.position ? { position: spec.position } : {}),
          ...(spec.rotation ? { rotation: spec.rotation } : {}),
        });
      }, {
        position: lateMove ? lateMove.split(',').map(Number) : null,
        rotation: lateRotate ? lateRotate.split(',').map(Number) : null,
      });
    }
    const dropImage = flags.get('drop-image');
    if (dropImage) {
      for (const relative of String(dropImage).split(',')) {
        const filePath = join(root, relative);
        const bytes = await readFile(filePath);
        const extension = extname(filePath).toLowerCase();
        const mime = {
          '.png': 'image/png',
          '.jpg': 'image/jpeg',
          '.jpeg': 'image/jpeg',
          '.webp': 'image/webp',
          '.gif': 'image/gif',
          '.svg': 'image/svg+xml',
        }[extension] || 'application/octet-stream';
        await page.evaluate(async (spec) => {
          const binary = atob(spec.base64);
          const data = new Uint8Array(binary.length);
          for (let i = 0; i < binary.length; i++) data[i] = binary.charCodeAt(i);
          const file = new File([data], spec.name, { type: spec.mime });
          const transfer = new DataTransfer();
          transfer.items.add(file);
          const main = document.querySelector('main');
          for (const type of ['dragenter', 'dragover']) {
            main.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: transfer }));
          }
          if (spec.drop) {
            main.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer }));
          }
        }, { base64: bytes.toString('base64'), name: basename(filePath), mime, drop: !flags.has('drag-only') });
      }
      // Decoding and insertion are async; let them settle before any undo or
      // measurement flags that follow the drop.
      await new Promise((r) => setTimeout(r, 800));
    }
    const editPosition = flags.get('edit-position');
    if (editPosition) {
      const values = editPosition.split(',').map(Number);
      await page.evaluate((positions) => {
        ['pos-x', 'pos-y', 'pos-z'].forEach((id, index) => {
          const input = document.getElementById(id);
          input.value = String(positions[index] ?? 0);
        });
        // One change event models one inspector edit; the handler reads all
        // three fields together.
        document.getElementById('pos-x').dispatchEvent(new Event('change', { bubbles: true }));
      }, values);
    }
    if (flags.has('delete-selected')) {
      await page.evaluate(() => document.getElementById('delete-target').click());
    }
    if (flags.has('shortcut-undo')) {
      await page.evaluate(() => document.activeElement && document.activeElement.blur());
      await page.keyboard.down('Control');
      await page.keyboard.press('Z');
      await page.keyboard.up('Control');
    }
    if (flags.has('shortcut-redo')) {
      await page.evaluate(() => document.activeElement && document.activeElement.blur());
      await page.keyboard.down('Control');
      await page.keyboard.down('Shift');
      await page.keyboard.press('Z');
      await page.keyboard.up('Shift');
      await page.keyboard.up('Control');
    }
    const objectPosition = flags.get('object-position');
    if (objectPosition) {
      const specs = String(objectPosition).split(';').map((entry) => {
        const [id, values] = entry.split(':');
        return { id: id.trim(), position: values.split(',').map(Number) };
      });
      await page.evaluate((list) => {
        for (const spec of list) window.__scene3d.setTransform(spec.id, { position: spec.position });
      }, specs);
    }
    const selectMany = flags.get('select-many');
    if (selectMany) {
      await page.evaluate((ids) => window.__scene3d.selectMany(ids.split(',')), selectMany);
    }
    const objectAlign = flags.get('object-align');
    if (objectAlign) {
      const [axis, mode, relative] = String(objectAlign).split(':');
      await page.evaluate(([a, m, r]) => window.__scene3d.align(a, m, r || null), [axis, mode, relative]);
    }
    if (flags.has('select-camera-keep')) {
      await page.evaluate(() => window.__scene3d.select('camera', true));
    }
    const cameraLensFlag = flags.get('camera-lens');
    if (cameraLensFlag) {
      await page.evaluate((lens) => window.__scene3d.setCamera({ lens }), cameraLensFlag);
    }
    const fitCamera = flags.get('fit-camera');
    if (fitCamera) {
      const distance = flags.get('fit-distance');
      const margin = flags.get('fit-margin');
      await page.evaluate((spec) => window.__scene3d.fitCameraToSelection(spec), {
        aim: fitCamera === 'aim',
        distance: distance == null ? null : Number(distance),
        margin: margin == null ? null : Number(margin),
      });
      if (flags.has('camera-view-after')) {
        await page.evaluate(() => window.__scene3d.setViewMode('camera'));
      }
    }
    const objectAnchor = flags.get('object-anchor');
    if (objectAnchor) {
      const [axis, mode, relative] = String(objectAnchor).split(':');
      await page.evaluate(([a, m, r]) => window.__scene3d.alignToAnchor(a, m, r || null), [axis, mode, relative]);
    }
    const objectDistribute = flags.get('object-distribute');
    if (objectDistribute) {
      const [axis, mode] = String(objectDistribute).split(':');
      await page.evaluate(([a, m]) => window.__scene3d.distribute(a, m), [axis, mode]);
    }
    const objectRearrange = flags.get('object-rearrange');
    if (objectRearrange) {
      await page.evaluate((mode) => window.__scene3d.rearrange(mode), objectRearrange);
    }
    const overlap = flags.get('object-overlap');
    if (overlap) {
      const values = String(overlap).split(',').map(Number);
      await page.evaluate((gaps) => {
        gaps.forEach((value, index) => {
          const input = document.getElementById(['overlap-x', 'overlap-y', 'overlap-z'][index]);
          if (input) input.value = String(value);
        });
        window.__scene3d.removeOverlaps();
      }, values);
    }
    const exportOpen = flags.has('export-open');
    const exportSourceFlag = flags.get('export-source');
    const exportSize = flags.get('export-size');
    const exportFormatFlag = flags.get('export-format');
    const exportBackgroundFlag = flags.get('export-background');
    const exportQualityFlag = flags.get('export-quality');
    if (exportOpen) {
      await page.evaluate(() => document.getElementById('export-open').click());
      await page.evaluate((spec) => {
        const source = document.getElementById('export-source');
        const width = document.getElementById('export-width');
        const height = document.getElementById('export-height');
        const format = document.getElementById('export-format');
        const background = document.getElementById('export-background');
        const quality = document.getElementById('export-quality');
        if (spec.source) {
          source.value = spec.source;
          source.dispatchEvent(new Event('change', { bubbles: true }));
        }
        if (spec.size) {
          // An explicit harness size is an exact pair; unlock the default
          // aspect-ratio link so dispatching the fields cannot rewrite it.
          const aspectLock = document.getElementById('export-aspect-lock');
          if (aspectLock?.getAttribute('aria-pressed') === 'true') aspectLock.click();
          width.value = String(spec.size[0]);
          height.value = String(spec.size[1]);
          width.dispatchEvent(new Event('input', { bubbles: true }));
          height.dispatchEvent(new Event('input', { bubbles: true }));
        }
        if (spec.format) {
          format.value = spec.format;
          format.dispatchEvent(new Event('change', { bubbles: true }));
        }
        if (spec.background) {
          background.value = spec.background;
          background.dispatchEvent(new Event('change', { bubbles: true }));
        }
        if (spec.quality) {
          quality.value = String(spec.quality);
          quality.dispatchEvent(new Event('input', { bubbles: true }));
        }
      }, {
        source: exportSourceFlag || null,
        size: exportSize ? String(exportSize).split(/[x,]/).map(Number) : null,
        format: exportFormatFlag || null,
        background: exportBackgroundFlag || null,
        quality: exportQualityFlag || null,
      });
    }
    const faceFlag = flags.get('face');
    const faceModeFlag = flags.get('face-mode');
    if (faceFlag || faceModeFlag) {
      const axes = String(faceFlag || '').toLowerCase();
      await page.evaluate((spec) => {
        const selected = window.__scene3d.measure().selected;
        if (selected?.kind !== 'object') return;
        const current = spec.hasAxes ? {
          x: spec.axes.includes('x'),
          y: spec.axes.includes('y'),
          z: spec.axes.includes('z'),
        } : {};
        if (spec.mode) current.mode = spec.mode;
        window.__scene3d.setFaceCamera(selected.id, current);
      }, {
        axes,
        hasAxes: Boolean(faceFlag),
        mode: faceModeFlag === 'camera' || faceModeFlag === 'active' ? faceModeFlag : null,
      });
    }
    const faceClick = flags.get('face-click');
    if (faceClick) {
      await page.evaluate((value) => {
        for (const axis of String(value).toLowerCase()) {
          document.querySelector(`.face-buttons button[data-axis="${axis}"]`)?.click();
        }
      }, faceClick);
    }
    const faceModeClick = flags.get('face-mode-click');
    if (faceModeClick) {
      await page.evaluate((mode) => {
        document.querySelector(`.face-buttons button[data-face-mode="${mode}"]`)?.click();
      }, faceModeClick);
    }
    const dragAfter = flags.get('drag-after');
    if (dragAfter) {
      const [dx, dy] = String(dragAfter).split(',').map(Number);
      const point = await page.evaluate(() => {
        const box = document.querySelector('canvas').getBoundingClientRect();
        return { x: box.x + 80, y: box.y + 80 };
      });
      await page.mouse.move(point.x, point.y);
      await page.mouse.down();
      for (let i = 1; i <= 12; i++) {
        await page.mouse.move(point.x + (dx * i) / 12, point.y + (dy * i) / 12);
        await new Promise((r) => setTimeout(r, 16));
      }
      await page.mouse.up();
      await new Promise((r) => setTimeout(r, 300));
    }
    if (flags.has('select-camera-after')) {
      await page.evaluate(() => window.__scene3d.select('camera', true));
    }
    const cameraMoveAfter = flags.get('camera-move-after');
    const cameraRotAfter = flags.get('camera-rot-after');
    if (cameraMoveAfter || cameraRotAfter) {
      await page.evaluate((spec) => {
        window.__scene3d.setCamera({
          ...(spec.position ? { position: spec.position } : {}),
          ...(spec.rotation ? { rotation: spec.rotation } : {}),
        });
      }, {
        position: cameraMoveAfter ? triple(cameraMoveAfter) : null,
        rotation: cameraRotAfter ? triple(cameraRotAfter) : null,
      });
    }
    const viewAfter = flags.get('view-after');
    if (viewAfter) {
      const [yaw, pitch, zoom] = triple(viewAfter);
      await page.evaluate((spec) => window.__scene3d.setView(spec.yaw, spec.pitch, spec.zoom), {
        yaw: Number.isFinite(yaw) ? yaw : 0,
        pitch: Number.isFinite(pitch) ? pitch : 0,
        zoom: Number.isFinite(zoom) ? zoom : 1,
      });
    }
    const exportFile = flags.get('export-file');
    if (exportFile) {
      const [width, height] = String(exportSize || '1920x1080').split(/[x,]/).map(Number);
      const result = await page.evaluate(async (spec) => window.__scene3d.exportImage(spec), {
        source: exportSourceFlag || 'orbit',
        width,
        height,
        format: exportFormatFlag || 'png',
        background: exportBackgroundFlag || 'transparent',
        quality: exportQualityFlag ? Number(exportQualityFlag) / 100 : 0.92,
      });
      const { dataUrl, ...summary } = result;
      const bytes = Buffer.from(String(dataUrl).split(',')[1], 'base64');
      await writeFile(exportFile, bytes);
      console.log('export-file', JSON.stringify({ ...summary, path: exportFile }));
    }
    const priority = flags.get('priority');
    if (priority != null) {
      await page.evaluate((value) => {
        const input = document.getElementById('render-priority');
        input.value = String(value);
        input.dispatchEvent(new Event('change', { bubbles: true }));
      }, Number(priority));
    }
    const undoCount = Number(flags.get('undo') || 0);
    for (let i = 0; i < undoCount; i++) {
      await page.evaluate(() => window.__scene3d.undo());
    }
    const redoCount = Number(flags.get('redo') || 0);
    for (let i = 0; i < redoCount; i++) {
      await page.evaluate(() => window.__scene3d.redo());
    }
    if (flags.has('history-json')) {
      console.log('history', JSON.stringify(await page.evaluate(() => window.__scene3d.historyState())));
    }
    if (flags.has('measure-json')) {
      console.log('measure', JSON.stringify(await page.evaluate(() => window.__scene3d.measure())));
    }
    const gizmoClick = flags.get('gizmo-click');
    if (gizmoClick) {
      const axis = gizmoClick[0];
      const sign = gizmoClick.includes('-') ? -1 : 1;
      const point = await page.evaluate((spec) => {
        const hit = window.__scene3d.gizmoTargets().find(
          (entry) => entry.key === spec.axis && entry.sign === spec.sign,
        );
        if (!hit) return null;
        const rect = document.getElementById('axis-gizmo-canvas').getBoundingClientRect();
        return { x: rect.left + hit.x, y: rect.top + hit.y };
      }, { axis, sign });
      if (point) await page.mouse.click(point.x, point.y);
    }
    const alignAxis = flags.get('align');
    if (alignAxis) {
      const axis = alignAxis[0];
      const sign = alignAxis.includes('-') ? -1 : 1;
      await page.evaluate((spec) => window.__scene3d.alignAxis(spec.axis, spec.sign), { axis, sign });
    }
    const waitFlag = flags.has('wait') ? Number(flags.get('wait')) : null;
    await new Promise((r) => setTimeout(r, waitFlag == null ? 1500 : Math.max(0, waitFlag)));
    const modalAction = flags.get('modal');
    if (modalAction && modalAction !== true) {
      const rect = await page.evaluate(() => {
        const box = document.querySelector('canvas').getBoundingClientRect();
        return { x: box.x, y: box.y, width: box.width, height: box.height };
      });
      const cx = rect.x + rect.width / 2;
      const cy = rect.y + rect.height / 2;
      await page.mouse.move(cx, cy);
      await page.keyboard.press(String(modalAction)[0].toLowerCase());
      const axis = flags.get('axis');
      if (axis) await page.keyboard.press(String(axis).toLowerCase());
      const delta = String(flags.get('modal-drag') || '120,24').split(',').map(Number);
      if (flags.has('modal-ctrl')) await page.keyboard.down('Control');
      for (let i = 1; i <= 8; i++) {
        await page.mouse.move(cx + (delta[0] * i) / 8, cy + (delta[1] * i) / 8);
        await new Promise((r) => setTimeout(r, 20));
      }
      if (flags.has('modal-ctrl')) await page.keyboard.up('Control');
      await new Promise((r) => setTimeout(r, 450));
      if (flags.has('modal-confirm')) {
        await page.keyboard.press('Enter');
        await new Promise((r) => setTimeout(r, 300));
        if (flags.has('undo-after-modal')) {
          await page.evaluate(() => document.activeElement && document.activeElement.blur());
          await page.keyboard.down('Control');
          await page.keyboard.press('Z');
          await page.keyboard.up('Control');
          await new Promise((r) => setTimeout(r, 300));
        }
        await page.screenshot({ path: out });
        captured = true;
      } else {
        await page.screenshot({ path: out });
        captured = true;
        await page.keyboard.press('Escape');
        await new Promise((r) => setTimeout(r, 200));
      }
    }
  }
  if (!flags.has('wait')) await new Promise((r) => setTimeout(r, 500));
  if (flags.has('measure-final-json')) {
    console.log('measure-final', JSON.stringify(await page.evaluate(() => window.__scene3d.measure())));
  }
  const error = await page.evaluate('window.__viewerError || null');
  if (!captured) await page.screenshot({ path: out });
  console.log(`saved ${out}${error ? `  page error: ${error}` : ''}`);
  if (errors.length) console.log('console:', errors.slice(0, 5).join(' | '));
} finally {
  await browser.close();
}
