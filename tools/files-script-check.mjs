#!/usr/bin/env node
// In-editor file viewer + project-local script checks.
//
// Verifies the project file browser (SVG preview/source, text/JSON, script
// editing, entry selection), OPFS/bundle persistence of scripts, deterministic
// editor Play with relative-import script modules, and the exported Lili
// project running the same script through its generated user-plugin adapter.

import puppeteer from 'puppeteer';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { startWorkspaceServer, launchWebGLBrowser } from './gpu-harness.mjs';
import {
  createSceneDocument,
  defaultScriptsSection,
  normalizeScriptsSection,
} from '../engine/src/scene-schema.js';
import { liliProjectFiles } from '../integrations/lilis/project-files.js';
import { createGame } from '../runtime/game.js';
import { createRuntimeGameApi, createScriptHost } from '../runtime/script-host.js';

const OUT = 'out/files-script-check';
const EXPORT_DIR = join(OUT, 'lili');
await rm(OUT, { recursive: true, force: true });
await mkdir(OUT, { recursive: true });

const failures = [];
let checks = 0;
const check = (condition, message) => {
  checks += 1;
  if (!condition) failures.push(message);
};

// --- Pure schema/generator checks -------------------------------------------
check(defaultScriptsSection().entry === null && defaultScriptsSection().apiVersion === 1,
  'default scripts section has no entry and apiVersion 1');
check(normalizeScriptsSection({ entry: './scripts/main.js' }).entry === 'scripts/main.js',
  'script entry normalizes leading ./');
check(normalizeScriptsSection({ entry: '../escape.js' }).entry === null
  && normalizeScriptsSection({ entry: '/abs/main.js' }).entry === null
  && normalizeScriptsSection({ entry: 'https://example.com/main.js' }).entry === null,
  'script entry rejects parent traversal, absolute paths and URLs');
const scriptDoc = createSceneDocument({ name: 'Scripted', scripts: { entry: 'scripts/main.js' } });
check(scriptDoc.scripts.entry === 'scripts/main.js' && scriptDoc.scripts.apiVersion === 1,
  'scene document preserves the scripts section');
const defaultLili = liliProjectFiles('Demo');
const scriptLili = liliProjectFiles('Demo', { scriptEntry: 'scripts/main.js' });
check(defaultLili.userPlugin.includes('Default slice user plugin')
  && scriptLili.userPlugin.includes('./scripts/main.js')
  && scriptLili.userPlugin.includes('createScript'),
  'Lili generator emits a script-entry adapter while preserving default user-plugin output');
check(scriptLili.readme.includes('scripts/main.js'), 'Lili README documents the project script entry');

// --- Pure runtime script host: events, fixed-step hook and API parity -------
{
  const game = createGame({
    scene: {
      format: 'setpiece.scene',
      version: 2,
      name: 'Host test',
      objects: [{
        id: 'actor', name: 'Actor', kind: 'shape',
        matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 22, 0, 1],
        size: [24, 44], level: 'main',
      }],
      play: { playerObjectId: 'actor' },
    },
    input: { keys: new Set() },
  });
  const seen = [];
  let ticks = 0;
  const api = createRuntimeGameApi(game);
  const host = createScriptHost({
    game,
    api,
    entry: 'test',
    module: {
      createScript(scriptApi) {
        return {
          mount() {
            scriptApi.on('triggerenter', (event) => {
              seen.push(event.triggerId);
              scriptApi.setPosition(scriptApi.player().id, [7, 8, 9]);
            });
          },
          tick(clock) { ticks += 1; },
          unmount() {},
        };
      },
    },
  });
  await host.mount();
  game.emit('triggerenter', { triggerId: 'door', name: 'Door' });
  check(seen.length === 1 && seen[0] === 'door' && game.player?.x === 7 && game.player?.y === 8,
    `runtime script API bridges game events and entity writes (${JSON.stringify({ seen, player: game.player })})`);
  const removeHook = game.addFixedStepHook((dt, time, step) => host.tick(dt, time, step));
  game.stepFixed();
  check(ticks === 1, `script host ticks exactly once per fixed step (${ticks})`);
  removeHook();
  await host.unmount();
  game.stepFixed();
  game.emit('triggerenter', { triggerId: 'door', name: 'Door' });
  check(ticks === 1 && seen.length === 1 && host.errorCount === 0,
    `script unmount removes listeners and fixed-step ticking (${ticks}/${seen.length}/${host.errorCount})`);
}

const server = await startWorkspaceServer();
const browser = await launchWebGLBrowser();
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 800 });
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(String(error?.stack || error)));
  page.on('console', (message) => { if (message.type() === 'error') pageErrors.push(message.text()); });
  const dialogMessages = [];
  page.on('dialog', async (dialog) => {
    dialogMessages.push(dialog.message());
    await dialog.accept();
  });
  await page.evaluateOnNewDocument(() => {
    Object.defineProperty(navigator, 'webdriver', { get: () => false });
    window.__SETPIECE_HEADLESS__ = true;
  });
  await page.goto(`${server.url}/app/scene.html?demo=slice`, { waitUntil: 'load', timeout: 30_000 });
  await page.waitForFunction('window.__sceneReady === true && window.__demoSceneReady === true', { timeout: 30_000 });

  // Open Files from the Project menu and preview the demo SVG + source.
  await page.click('#project-menu-button');
  await page.click('[data-project="files"]');
  await page.waitForFunction('window.__scene3d.filesState()?.open === true && window.__scene3d.filesState().selected', { timeout: 10_000 });
  await page.waitForFunction(() => {
    const img = document.querySelector('#files-content img');
    return Boolean(img && img.complete && img.naturalWidth > 0);
  }, { timeout: 10_000 });
  const assetView = await page.evaluate(() => ({
    state: window.__scene3d.filesState(),
    image: (() => {
      const img = document.querySelector('#files-content img');
      return img ? { width: img.naturalWidth, height: img.naturalHeight } : null;
    })(),
    rows: [...document.querySelectorAll('#files-list .files-row')].map((row) => row.dataset.path),
  }));
  check(assetView.state.files.includes('assets/hero.svg') && assetView.rows.includes('assets/hero.svg'),
    `Files viewer lists the project asset (${JSON.stringify(assetView.files)})`);
  check(assetView.state.isSvg && assetView.state.isImage && assetView.image?.width > 0,
    `SVG asset renders a preview (${JSON.stringify(assetView.image)})`);
  await page.click('#files-preview-toggle');
  const svgSource = await page.evaluate(() => ({
    text: document.querySelector('#files-content .files-code')?.textContent || '',
    tags: document.querySelectorAll('#files-content .files-code .tok-tag').length,
    attrs: document.querySelectorAll('#files-content .files-code .tok-attr').length,
  }));
  check(svgSource.text.includes('<svg'), 'SVG Source toggle shows the vector source');
  check(svgSource.tags > 0 && svgSource.attrs > 0,
    `SVG source is syntax highlighted (${svgSource.tags} tags / ${svgSource.attrs} attrs)`);
  await page.click('#files-preview-toggle');
  await page.screenshot({ path: join(OUT, 'files-viewer.png'), timeout: 20_000 });

  // Create a script from the viewer, add a relative helper, edit and save.
  await page.click('#files-new-script');
  await page.waitForFunction(() => {
    const state = window.__scene3d.filesState();
    return state?.isScript && state.selected?.startsWith('scripts/') && state.dirty === false;
  }, { timeout: 10_000 });
  const created = await page.evaluate(() => window.__scene3d.filesState());
  check(created.selected === 'scripts/script.js' && created.entry === 'scripts/script.js' && created.isScript,
    `New script creates and selects a script entry (${created.selected}/${created.entry})`);

  const importLayout = await page.evaluate(() => {
    const importButton = document.getElementById('files-import');
    const newButton = document.getElementById('files-new-script');
    return {
      importText: importButton?.textContent.trim(),
      newText: newButton?.textContent.trim(),
      importRect: importButton?.getBoundingClientRect().toJSON(),
      newRect: newButton?.getBoundingClientRect().toJSON(),
    };
  });
  check(importLayout.importText === 'Import file' && importLayout.newText === 'New script'
    && importLayout.importRect.right <= importLayout.newRect.left,
  `Import file button sits to the left of New script (${JSON.stringify(importLayout)})`);

  // Right-click a script row for its context menu, then rename the entry file.
  await page.click('.files-row[data-path="scripts/script.js"]', { button: 'right' });
  await page.waitForFunction(() => !document.getElementById('files-context-menu').hidden, { timeout: 5_000 });
  const fileMenu = await page.evaluate(() => ({
    labels: [...document.querySelectorAll('#files-context-menu button > span:first-child')]
      .map((entry) => entry.textContent),
  }));
  check(['Open', 'Rename', 'Duplicate', 'Download', 'Delete'].every((label) => fileMenu.labels.includes(label)),
    `file context menu lists file actions (${fileMenu.labels.join(', ')})`);
  await page.screenshot({ path: join(OUT, 'files-context.png'), timeout: 20_000 });
  await page.evaluate(() => [...document.querySelectorAll('#files-context-menu button')]
    .find((button) => button.textContent.includes('Rename')).click());
  await page.waitForFunction(() => window.__scene3d.filesState().renaming === 'scripts/script.js', { timeout: 5_000 });
  const renameEditor = await page.evaluate(() => ({
    value: document.querySelector('.files-rename-input')?.value,
    focused: document.activeElement?.classList.contains('files-rename-input') === true,
  }));
  check(renameEditor.value === 'scripts/script.js' && renameEditor.focused,
    `Rename opens a focused inline path editor (${JSON.stringify(renameEditor)})`);
  await page.screenshot({ path: join(OUT, 'files-rename.png'), timeout: 20_000 });
  await page.evaluate(() => {
    const input = document.querySelector('.files-rename-input');
    input.value = 'scripts/main.js';
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  });
  await page.waitForFunction(() => {
    const state = window.__scene3d.filesState();
    return state?.selected === 'scripts/main.js' && !state.renaming;
  }, { timeout: 10_000 });
  const renamedScript = await page.evaluate(() => ({
    state: window.__scene3d.filesState(),
    scripts: window.__scene3d.projectScriptFiles(),
  }));
  check(renamedScript.state.files.includes('scripts/main.js') && !renamedScript.state.files.includes('scripts/script.js')
    && renamedScript.state.entry === 'scripts/main.js'
    && renamedScript.scripts.files['scripts/main.js']?.includes('createScript'),
  `renaming the entry script moves the file and updates scripts.entry (${JSON.stringify(renamedScript.scripts.entry)})`);
  await page.evaluate(() => window.__scene3d.writeProjectScript(
    'scripts/math.js',
    'export function nextX(ticks) { return ticks * 2; }\n',
  ));
  await page.click('#files-refresh');
  await page.waitForFunction(() => window.__scene3d.filesState().files.includes('scripts/math.js'), { timeout: 5_000 });

  // Import a text asset, a PNG and a script through the header file input.
  await page.evaluate(async () => {
    const png = new Uint8Array(await (await fetch('/corpus/probe/raster-fixture.png')).arrayBuffer());
    const transfer = new DataTransfer();
    transfer.items.add(new File(['project note\n'], 'notes.txt', { type: 'text/plain' }));
    transfer.items.add(new File([png], 'fixture.png', { type: 'image/png' }));
    transfer.items.add(new File(['export const imported = true;\n'], 'imported.js', { type: 'text/javascript' }));
    const input = document.getElementById('files-import-input');
    input.files = transfer.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await page.waitForFunction(() => {
    const files = window.__scene3d.filesState()?.files || [];
    return files.includes('assets/notes.txt') && files.includes('assets/fixture.png') && files.includes('scripts/imported.js');
  }, { timeout: 10_000 });
  const importedFiles = await page.evaluate(() => ({
    state: window.__scene3d.filesState(),
    status: document.getElementById('files-status')?.textContent || '',
  }));
  check(importedFiles.state.files.includes('assets/notes.txt')
    && importedFiles.state.files.includes('assets/fixture.png')
    && importedFiles.state.files.includes('scripts/imported.js')
    && importedFiles.status.startsWith('imported '),
  `Import file adds scripts to scripts/ and other files to assets/ (${importedFiles.status})`);
  await page.evaluate(() => window.__scene3d.filesSelect('assets/fixture.png'));
  await page.waitForFunction(() => {
    const image = document.querySelector('#files-content img');
    return window.__scene3d.filesState().selected === 'assets/fixture.png'
      && Boolean(image && image.complete && image.naturalWidth > 0);
  }, { timeout: 10_000 });
  check((await page.evaluate(() => window.__scene3d.filesState().isImage)) === true,
    'imported PNG renders in the image viewer');

  // Rename the imported text file through the context menu; its content stays.
  await page.click('.files-row[data-path="assets/notes.txt"]', { button: 'right' });
  await page.waitForFunction(() => !document.getElementById('files-context-menu').hidden, { timeout: 5_000 });
  await page.evaluate(() => [...document.querySelectorAll('#files-context-menu button')]
    .find((button) => button.textContent.includes('Rename')).click());
  await page.waitForFunction(() => window.__scene3d.filesState().renaming === 'assets/notes.txt', { timeout: 5_000 });
  await page.evaluate(() => {
    const input = document.querySelector('.files-rename-input');
    input.value = 'assets/readme.txt';
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  });
  await page.waitForFunction(() => {
    const state = window.__scene3d.filesState();
    return state?.selected === 'assets/readme.txt' && !state.renaming;
  }, { timeout: 10_000 });
  const renamedAsset = await page.evaluate(() => ({
    state: window.__scene3d.filesState(),
    text: document.querySelector('#files-content .files-code')?.textContent || '',
  }));
  check(renamedAsset.state.files.includes('assets/readme.txt') && !renamedAsset.state.files.includes('assets/notes.txt')
    && renamedAsset.text.includes('project note'),
  'renaming an imported asset moves the file and keeps its content');

  // Renaming a referenced asset rewrites the scene manifest; rename it back.
  const assetRename = await page.evaluate(async () => {
    const ed = window.__scene3d;
    const moved = await ed.filesRename('assets/hero.svg', 'assets/hero-temp.svg');
    const doc = await ed.sceneJSON();
    const files = await ed.listProjectFiles();
    const manifestSrc = Object.values(doc.assets || {})[0]?.src || null;
    const back = await ed.filesRename('assets/hero-temp.svg', 'assets/hero.svg');
    const docBack = await ed.sceneJSON();
    return {
      moved, files, manifestSrc, back,
      manifestSrcBack: Object.values(docBack.assets || {})[0]?.src || null,
    };
  });
  check(assetRename.moved === 'assets/hero-temp.svg'
    && assetRename.files.includes('assets/hero-temp.svg') && !assetRename.files.includes('assets/hero.svg')
    && assetRename.manifestSrc === 'assets/hero-temp.svg'
    && assetRename.back === 'assets/hero.svg' && assetRename.manifestSrcBack === 'assets/hero.svg',
  `renaming a referenced asset updates the manifest src (${assetRename.manifestSrc})`);
  const collision = await page.evaluate(async () => {
    try { await window.__scene3d.filesRename('scripts/main.js', 'scripts/math.js'); return ''; }
    catch (error) { return error.message; }
  });
  check(collision.includes('already exists'), `rename rejects an existing target path (${collision})`);
  const referencedDelete = await page.evaluate(async () => {
    try { await window.__scene3d.filesDelete('assets/hero.svg'); return ''; }
    catch (error) { return error.message; }
  });
  check(referencedDelete.includes('still used'), `deleting a referenced asset is refused (${referencedDelete})`);

  // Duplicate and delete through the context menu (confirm dialog accepted).
  await page.click('.files-row[data-path="scripts/main.js"]', { button: 'right' });
  await page.waitForFunction(() => !document.getElementById('files-context-menu').hidden, { timeout: 5_000 });
  await page.evaluate(() => [...document.querySelectorAll('#files-context-menu button')]
    .find((button) => button.textContent.includes('Duplicate')).click());
  await page.waitForFunction(() => window.__scene3d.filesState()?.selected === 'scripts/main-copy.js', { timeout: 10_000 });
  const duplicateState = await page.evaluate(() => ({
    state: window.__scene3d.filesState(),
    text: document.querySelector('.files-editor')?.value || '',
  }));
  check(duplicateState.state.files.includes('scripts/main-copy.js')
    && duplicateState.state.entry === 'scripts/main.js'
    && duplicateState.text.includes('createScript'),
  'Duplicate creates a sibling copy without changing the entry');
  await page.click('.files-row[data-path="scripts/main-copy.js"]', { button: 'right' });
  await page.waitForFunction(() => !document.getElementById('files-context-menu').hidden, { timeout: 5_000 });
  await page.evaluate(() => [...document.querySelectorAll('#files-context-menu button')]
    .find((button) => button.textContent.trim().startsWith('Delete')).click());
  await page.waitForFunction(() => !window.__scene3d.filesState().files.includes('scripts/main-copy.js'), { timeout: 10_000 });
  const afterDelete = await page.evaluate(() => window.__scene3d.filesState());
  check(afterDelete.files.includes('scripts/main.js') && afterDelete.entry === 'scripts/main.js'
    && dialogMessages.some((message) => message.includes('Delete scripts/main-copy.js')),
  'context-menu Delete removes the file after confirmation');
  await page.click('.files-row[data-path="assets/fixture.png"]', { button: 'right' });
  await page.waitForFunction(() => !document.getElementById('files-context-menu').hidden, { timeout: 5_000 });
  await page.evaluate(() => [...document.querySelectorAll('#files-context-menu button')]
    .find((button) => button.textContent.trim().startsWith('Delete')).click());
  await page.waitForFunction(() => !window.__scene3d.filesState().files.includes('assets/fixture.png'), { timeout: 10_000 });
  await page.evaluate(async () => {
    await window.__scene3d.filesDelete('scripts/imported.js');
    await window.__scene3d.filesSelect('scripts/main.js');
  });
  await page.click('#files-refresh');
  await page.waitForFunction(() => !window.__scene3d.filesState().files.includes('scripts/imported.js')
    && window.__scene3d.filesState().files.includes('assets/readme.txt'), { timeout: 10_000 });

  await page.evaluate(() => window.__scene3d.filesSelect('scripts/main.js'));
  const scriptSource = `import { nextX } from './math.js';

export function createScript(api) {
  let ticks = 0;
  return {
    mount() {
      api.log('mounted');
      api.on('triggerenter', (event) => {
        const player = api.player();
        if (player) player.scriptTrigger = event.triggerId || event.name || 'trigger';
      });
    },
    tick() {
      ticks += 1;
      const player = api.player();
      if (player) api.setPosition(player.id, [nextX(ticks), 22, 0]);
      const door = api.getEntity('exit-door');
      if (door) api.setVisible(door.id, ticks < 3);
    },
    unmount() {},
  };
}
`;
  await page.evaluate((source) => {
    const textarea = document.querySelector('.files-editor');
    textarea.value = source;
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
  }, scriptSource);
  await page.waitForFunction('window.__scene3d.filesState().dirty === true', { timeout: 5_000 });
  await page.click('#files-save');
  await page.waitForFunction('window.__scene3d.filesState().status.startsWith("saved ")', { timeout: 5_000 });
  const savedScript = await page.evaluate(async () => {
    const ed = window.__scene3d;
    const doc = await ed.sceneJSON();
    return { state: ed.filesState(), scripts: ed.projectScriptFiles(), docScripts: doc.scripts };
  });
  check(savedScript.state.dirty === false && savedScript.state.status === 'saved scripts/main.js',
    `script editor saves through the Files viewer (${savedScript.state.status})`);
  check(savedScript.docScripts?.entry === 'scripts/main.js' && savedScript.docScripts?.apiVersion === 1,
    `scene document stores the script entry (${JSON.stringify(savedScript.docScripts)})`);
  check(savedScript.scripts.files['scripts/main.js'] === scriptSource
    && savedScript.scripts.files['scripts/math.js'].includes('nextX'),
  'project script cache holds both main and relative helper modules');
  const highlight = await page.evaluate(() => ({
    state: window.__scene3d.filesState(),
    keywords: document.querySelectorAll('.files-highlight .tok-keyword').length,
    strings: document.querySelectorAll('.files-highlight .tok-string').length,
    functions: document.querySelectorAll('.files-highlight .tok-function').length,
    textareaColor: getComputedStyle(document.querySelector('.files-editor')).color,
    highlightText: document.querySelector('.files-highlight')?.textContent || '',
  }));
  check(highlight.state.highlighted && highlight.keywords >= 5 && highlight.strings >= 2
    && highlight.functions >= 1 && highlight.textareaColor === 'rgba(0, 0, 0, 0)'
    && highlight.highlightText === scriptSource,
  `script editor overlays syntax-highlighted tokens (${JSON.stringify({ keywords: highlight.keywords, strings: highlight.strings, functions: highlight.functions })})`);
  const importRewrite = await page.evaluate(async () => {
    const ed = window.__scene3d;
    const moved = await ed.filesRename('scripts/math.js', 'scripts/utils.js');
    const mainAfter = (await ed.projectScriptFiles()).files['scripts/main.js'] || '';
    const back = await ed.filesRename('scripts/utils.js', 'scripts/math.js');
    const mainBack = (await ed.projectScriptFiles()).files['scripts/main.js'] || '';
    return { moved, mainAfter, back, mainBack };
  });
  check(importRewrite.moved === 'scripts/utils.js' && importRewrite.mainAfter.includes("'./utils.js'")
    && importRewrite.back === 'scripts/math.js' && importRewrite.mainBack.includes("'./math.js'"),
  'renaming a helper script rewrites relative imports in dependent scripts');
  await page.click('#files-refresh');
  await page.waitForFunction(() => window.__scene3d.filesState().files.includes('scripts/math.js')
    && !window.__scene3d.filesState().files.includes('scripts/utils.js'), { timeout: 5_000 });
  await page.evaluate(() => {
    const filter = document.getElementById('files-filter');
    filter.value = 'scripts';
    filter.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await page.waitForFunction(() => document.querySelectorAll('#files-list .files-row').length === 2, { timeout: 5_000 });
  check(true, 'Files filter narrows the list');
  await page.evaluate(() => {
    const filter = document.getElementById('files-filter');
    filter.value = '';
    filter.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await page.screenshot({ path: join(OUT, 'files-script.png'), timeout: 20_000 });
  await page.click('#files-close');
  await page.waitForFunction('window.__scene3d.filesState().open === false', { timeout: 5_000 });

  // Editor Play runs the same module, including its relative import.
  const editorRun = await page.evaluate(async () => {
    const ed = window.__scene3d;
    await ed.play();
    ed.pausePlay();
    ed.playAdvance(5);
    const state = ed.playState();
    const door = state.snapshot?.entities?.find((entry) => entry.id === 'exit-door');
    const actorBeforeStop = ed.measure().objects.find((entry) => entry.id === 'actor')?.matrix?.[12] ?? null;
    ed.stopPlay();
    const after = ed.playState();
    const actorAuthored = ed.measure().objects.find((entry) => entry.id === 'actor')?.matrix?.[12] ?? null;
    return {
      script: state.script || null,
      player: state.player,
      stepCount: state.stepCount,
      time: state.time,
      doorVisible: door?.visible,
      actorBeforeStop,
      actorAuthored,
      activeAfterStop: after.active,
    };
  });
  check(editorRun.script?.entry === 'scripts/main.js' && editorRun.script?.errors?.length === 0,
    `editor Play loads the project script with no errors (${JSON.stringify(editorRun.script)})`);
  check(editorRun.player?.x === 10 && editorRun.player?.y === 22,
    `script tick moves the player deterministically through its relative import (${JSON.stringify(editorRun.player)})`);
  check(editorRun.doorVisible === false,
    `script entity/visibility API reaches runtime entities (${editorRun.doorVisible})`);
  check(editorRun.activeAfterStop === false && editorRun.actorAuthored === 0,
    `stopping Play restores the authored actor (${editorRun.actorAuthored})`);

  // OPFS save/open persists scene.json, scripts/ and the entry binding.
  const projectSaved = await page.evaluate(async () => {
    const ed = window.__scene3d;
    await ed.saveProject({ backend: 'opfs', name: 'files-script-check' });
    return {
      project: ed.projectState(),
      files: await ed.listProjectFiles(),
      scripts: ed.projectScriptFiles(),
      doc: await ed.sceneJSON(),
    };
  });
  check(projectSaved.project.dirty === false && projectSaved.files.includes('scene.json')
    && projectSaved.files.includes('assets/hero.svg') && projectSaved.files.includes('assets/readme.txt')
    && projectSaved.files.includes('scripts/main.js') && projectSaved.files.includes('scripts/math.js'),
  `OPFS project stores scene, assets and scripts (${JSON.stringify(projectSaved.files)})`);
  check(projectSaved.doc.scripts?.entry === 'scripts/main.js'
    && projectSaved.scripts.files['scripts/main.js']?.includes('./math.js'),
  'saved scene.json records the script entry and script files');

  // Viewer in saved-project mode shows scene.json and restored scripts.
  await page.evaluate(() => window.__scene3d.openFiles('scene.json'));
  await page.waitForFunction(() => window.__scene3d.filesState()?.selected === 'scene.json' && !window.__scene3d.filesState().isScript, { timeout: 10_000 });
  await page.waitForFunction(() => (document.querySelector('#files-content .files-code')?.textContent || '').includes('"scripts"'), { timeout: 10_000 });
  const jsonView = await page.evaluate(() => ({
    files: window.__scene3d.filesState().files,
    text: document.querySelector('#files-content .files-code')?.textContent || '',
  }));
  check(jsonView.files.includes('scene.json') && jsonView.files.includes('scripts/main.js')
    && jsonView.text.includes('"entry": "scripts/main.js"'),
  'Files viewer previews scene.json from the project folder');
  await page.evaluate(() => window.__scene3d.filesSelect('scripts/math.js'));
  await page.waitForFunction(() => window.__scene3d.filesState()?.selected === 'scripts/math.js', { timeout: 10_000 });
  check((await page.evaluate(() => window.__scene3d.filesState().text || '')).includes('nextX'),
    'Files viewer shows a saved helper script');
  await page.evaluate(() => window.__scene3d.filesSelect('assets/readme.txt'));
  await page.waitForFunction(() => (document.querySelector('#files-content .files-code')?.textContent || '').includes('project note'), { timeout: 10_000 });
  check((await page.evaluate(() => window.__scene3d.filesState().files)).includes('assets/readme.txt'),
    'imported file survives the project save and viewer reload');
  await page.evaluate(() => window.__scene3d.closeFiles());

  const reopened = await page.evaluate(async () => {
    const ed = window.__scene3d;
    ed.newProject();
    await ed.openProject({ backend: 'opfs', name: 'files-script-check', force: true });
    await new Promise((resolve) => setTimeout(resolve, 200));
    await ed.play();
    ed.pausePlay();
    ed.playAdvance(3);
    const state = ed.playState();
    ed.stopPlay();
    return {
      files: await ed.listProjectFiles(),
      scripts: ed.projectScriptFiles(),
      entry: state.script?.entry || null,
      errors: state.script?.errors || [],
      x: state.player?.x ?? null,
    };
  });
  check(reopened.files.includes('scripts/math.js') && reopened.files.includes('assets/readme.txt')
    && reopened.scripts.entry === 'scripts/main.js',
    `reopened project restores scripts and entry (${JSON.stringify(reopened.scripts.entry)})`);
  check(reopened.entry === 'scripts/main.js' && reopened.errors.length === 0 && reopened.x === 6,
    `reopened project runs the script in Play (${JSON.stringify({ entry: reopened.entry, x: reopened.x, errors: reopened.errors })})`);

  // Zip bundle round-trip carries scripts too.
  const bundled = await page.evaluate(async () => {
    const ed = window.__scene3d;
    const dataUrl = await ed.exportProjectDataUrl();
    const binary = atob(dataUrl.split(',')[1]);
    const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
    ed.newProject();
    await ed.importProjectBytes(bytes, 'files-script-check.setpiece.zip', { force: true });
    await new Promise((resolve) => setTimeout(resolve, 200));
    const files = await ed.listProjectFiles();
    const scripts = ed.projectScriptFiles();
    await ed.play();
    ed.pausePlay();
    ed.playAdvance(2);
    const state = ed.playState();
    ed.stopPlay();
    return { files, scripts, x: state.player?.x ?? null, entry: state.script?.entry || null };
  });
  check(bundled.files.includes('scripts/main.js') && bundled.files.includes('scripts/math.js')
    && bundled.files.includes('assets/readme.txt')
    && bundled.scripts.entry === 'scripts/main.js',
  `ZIP bundle round-trips scripts (${JSON.stringify(bundled.files)})`);
  check(bundled.entry === 'scripts/main.js' && bundled.x === 4,
    `imported bundle runs the project script in Play (${bundled.x})`);

  // Export Lili project: adapter imports same script, and exported game runs it.
  const exported = await page.evaluate(() => window.__scene3d.exportLiliProject());
  const fileMap = new Map(exported.files.map((file) => [file.path, Buffer.from(file.base64, 'base64')]));
  check(fileMap.has('scripts/main.js') && fileMap.has('scripts/math.js'),
    'Lili export copies project script modules');
  check(fileMap.get('user-plugin.js')?.toString('utf8').includes('./scripts/main.js')
    && fileMap.get('user-plugin.js')?.toString('utf8').includes('export function createUserPlugin(api)'),
  'Lili export keeps the user-plugin seam as an adapter for the project script');
  check(JSON.parse(fileMap.get('scene.json').toString('utf8')).scripts?.entry === 'scripts/main.js',
    'Lili exported scene.json keeps the script entry');
  await mkdir(EXPORT_DIR, { recursive: true });
  for (const [relative, bytes] of fileMap) {
    const target = normalize(join(EXPORT_DIR, relative));
    if (!target.startsWith(normalize(EXPORT_DIR))) continue;
    await mkdir(join(target, '..'), { recursive: true });
    await writeFile(target, bytes);
  }
  execFileSync(process.execPath, [join(EXPORT_DIR, 'build.mjs')], { cwd: process.cwd(), stdio: 'pipe' });

  const liliPage = await browser.newPage();
  await liliPage.setViewport({ width: 640, height: 360 });
  const liliErrors = [];
  liliPage.on('pageerror', (error) => liliErrors.push(String(error?.stack || error)));
  liliPage.on('console', (message) => { if (message.type() === 'error') liliErrors.push(message.text()); });
  await liliPage.evaluateOnNewDocument(() => {
    window.__SETPIECE_MANUAL__ = true;
    window.__SETPIECE_WIDTH__ = 640;
    window.__SETPIECE_HEIGHT__ = 360;
  });
  const TYPES = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
  };
  await liliPage.setRequestInterception(true);
  liliPage.on('request', async (request) => {
    const url = new URL(request.url());
    if (url.hostname !== 'lili.local') return request.abort();
    const relative = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname);
    const full = normalize(join(EXPORT_DIR, relative));
    if (!full.startsWith(normalize(EXPORT_DIR))) return request.abort();
    try {
      request.respond({
        status: 200,
        contentType: TYPES[extname(full)] || 'application/octet-stream',
        body: await readFile(full),
      });
    } catch {
      request.respond({ status: 404, body: 'not found' });
    }
  });
  await liliPage.goto('http://lili.local/index.html', { waitUntil: 'load', timeout: 30_000 });
  try {
    await liliPage.waitForFunction('window.__setpieceReady === true', { timeout: 20_000 });
  } catch (error) {
    console.error('exported project boot errors:', liliErrors);
    throw error;
  }
  const liliRun = await liliPage.evaluate(async () => {
    const api = window.setpiece;
    await api.step(1000 / 60, 5);
    await api.whenIdle();
    const player = api.player();
    const door = api.entityForObject('exit-door');
    return {
      x: player?.x ?? null,
      y: player?.y ?? null,
      z: player?.z ?? null,
      doorVisible: door?.visible,
      state: api.state(),
    };
  });
  check(liliRun.x === 10 && liliRun.y === 22,
    `exported Lili game runs the same project script (${JSON.stringify({ x: liliRun.x, y: liliRun.y })})`);
  check(liliRun.doorVisible === false,
    `exported Lili script entity/visibility API works (${liliRun.doorVisible})`);
  for (const error of [...pageErrors, ...liliErrors]) {
    failures.push(`browser error: ${error}`);
  }
  await liliPage.close();
  await page.close();
} finally {
  await browser.close();
  await server.close();
}

console.log(JSON.stringify({ ok: failures.length === 0 && checks > 0, checks, failures }, null, 2));
if (failures.length) process.exit(1);
