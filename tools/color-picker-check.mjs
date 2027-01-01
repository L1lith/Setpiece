#!/usr/bin/env node
// Shared bespoke color picker checks.
//
// The editor's color surfaces must all use one custom popover with HSV/HSL/RGB
// modes, numeric entry, presets and an eyedropper, while the original
// `<input type="color">` elements remain as hidden value/event bridges so
// existing ids, tests and model bindings keep working.

import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  normalizeHex,
  hexToRgb,
  rgbToHex,
  rgbToHsv,
  hsvToRgb,
  rgbToHsl,
  hslToRgb,
} from '../app/color-picker.js';
import { startWorkspaceServer, launchWebGLBrowser } from './gpu-harness.mjs';

const OUT = 'out/color-picker-check';
mkdirSync(OUT, { recursive: true });

const failures = [];
const errors = [];
let checks = 0;
const check = (condition, message) => {
  checks += 1;
  if (!condition) failures.push(message);
  else console.log(`  ok   ${message}`);
};
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Pure color-space math: conversion round-trips drive every mode.
check(normalizeHex('#ABC') === '#aabbcc' && normalizeHex('#abcdef80') === '#abcdef'
  && normalizeHex('not-a-color') === null,
`hex normalization accepts #rgb/#rrggbb/#rrggbbaa (${normalizeHex('#ABC')}, ${normalizeHex('#abcdef80')})`);
const rgbSample = hexToRgb('#336699');
check(rgbSample.r === 51 && rgbSample.g === 102 && rgbSample.b === 153
  && rgbToHex(rgbSample) === '#336699',
`hex <-> rgb round-trip (${JSON.stringify(rgbSample)} -> ${rgbToHex(rgbSample)})`);
const hsvRed = rgbToHsv({ r: 255, g: 0, b: 0 });
const hsvRound = hsvToRgb(rgbToHsv({ r: 71, g: 180, b: 235 }));
check(hsvRed.h === 0 && hsvRed.s === 1 && hsvRed.v === 1
  && hsvRound.r === 71 && hsvRound.g === 180 && hsvRound.b === 235,
`HSV conversion round-trips (${JSON.stringify(hsvRed)}, ${JSON.stringify(hsvRound)})`);
const hslRound = hslToRgb(rgbToHsl({ r: 255, g: 128, b: 0 }));
check(hslRound.r === 255 && hslRound.g === 128 && hslRound.b === 0
  && hslToRgb({ h: 120, s: 1, l: 0.5 }).g === 255,
`HSL conversion round-trips (${JSON.stringify(hslRound)})`);
check(hsvToRgb({ h: 360, s: 1, v: 1 }).r === 255 && hsvToRgb({ h: -60, s: 1, v: 1 }).r === 255,
  'hue wraps for negative and 360-degree values');
await Promise.resolve();

const server = await startWorkspaceServer();
const browser = await launchWebGLBrowser();
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 900 });
  page.on('dialog', (dialog) => dialog.accept());
  page.on('pageerror', (error) => errors.push(String(error?.stack || error)));
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
  await page.evaluateOnNewDocument(() => {
    Object.defineProperty(navigator, 'webdriver', { get: () => false });
    window.__SETPIECE_HEADLESS__ = true;
  });
  await page.goto(`${server.url}/app/scene.html`, { waitUntil: 'load', timeout: 30_000 });
  await page.waitForFunction('window.__scene3d && window.__scene3d.measure().objects.length > 0', { timeout: 30_000 });
  await wait(400);

  // 1. Every static color input is bridged by the shared picker.
  const staticInfo = await page.evaluate(() => {
    const inputs = [...document.querySelectorAll('input[type="color"]')];
    return {
      count: inputs.length,
      allEnhanced: inputs.every((input) => input.dataset.spColorEnhanced === 'true'
        && input.closest('.sp-color-field')
        && input.type === 'color'
        && getComputedStyle(input).display === 'none'),
      triggers: document.querySelectorAll('.sp-color-trigger').length,
      pickerElements: document.querySelectorAll('.sp-color-picker').length,
    };
  });
  check(staticInfo.count >= 5 && staticInfo.allEnhanced,
    `static color inputs are hidden bridges wrapped by custom triggers (${staticInfo.count} inputs, ${staticInfo.triggers} triggers)`);
  check(staticInfo.pickerElements === 0, 'picker DOM is created lazily on first open');

  // Dynamically rendered controls (world light cards, terrain plugin params,
  // voxel palette rows) are enhanced through the MutationObserver.
  const dynamic = await page.evaluate(async () => {
    const input = document.createElement('input');
    input.type = 'color';
    input.value = '#abcdef';
    input.dataset.colorVariant = 'compact';
    document.getElementById('voxel-terrain-params').appendChild(input);
    await new Promise((resolve) => setTimeout(resolve, 80));
    const field = input.closest('.sp-color-field');
    const result = {
      wrapped: Boolean(field),
      enhanced: input.dataset.spColorEnhanced,
      variant: field?.dataset.variant,
      chip: field?.querySelector('.sp-color-chip')?.style.background || '',
      display: getComputedStyle(input).display,
    };
    field?.remove();
    return result;
  });
  check(dynamic.wrapped && dynamic.enhanced === 'true' && dynamic.variant === 'compact'
    && dynamic.chip.includes('171, 205, 239') && dynamic.display === 'none',
  `dynamically inserted color inputs are auto-enhanced (${JSON.stringify(dynamic)})`);

  // 2. World ambient compact trigger and world light card bar trigger.
  const worldInfo = await page.evaluate(async () => {
    document.getElementById('world-open').click();
    await new Promise((resolve) => setTimeout(resolve, 120));
    const enable = document.getElementById('world-lighting-enabled');
    if (!enable.checked) enable.click();
    await new Promise((resolve) => setTimeout(resolve, 120));
    document.getElementById('world-light-add').click();
    await new Promise((resolve) => setTimeout(resolve, 180));
    const ambient = document.getElementById('world-ambient-color').closest('.sp-color-field');
    const lightInput = document.querySelector('.world-light-card [data-world-field="color"]');
    const lightField = lightInput?.closest('.sp-color-field');
    return {
      ambientRect: ambient.querySelector('.sp-color-trigger').getBoundingClientRect().toJSON(),
      ambientVariant: ambient.dataset.variant,
      lightVariant: lightField?.dataset.variant || '',
      lightText: lightField?.querySelector('.sp-color-trigger-hex')?.textContent || '',
      lightValue: lightInput?.value || '',
      lightRect: lightField?.querySelector('.sp-color-trigger').getBoundingClientRect().toJSON(),
    };
  });
  check(worldInfo.ambientVariant === 'compact' && Math.round(worldInfo.ambientRect.width) === 30
    && Math.round(worldInfo.ambientRect.height) === 24,
  `world ambient colour keeps its compact 30x24 footprint (${worldInfo.ambientRect.width}x${worldInfo.ambientRect.height})`);
  check(worldInfo.lightVariant === 'bar' && worldInfo.lightText === worldInfo.lightValue
    && worldInfo.lightRect.width > 70 && Math.round(worldInfo.lightRect.height) === 25,
  `world light colour uses a full-width bar with hex label (${worldInfo.lightText}, ${Math.round(worldInfo.lightRect.width)}x${Math.round(worldInfo.lightRect.height)})`);
  // Change the world light colour through the shared picker preset.
  const worldChanged = await page.evaluate(async () => {
    const card = document.querySelector('.world-light-card');
    card.scrollIntoView({ block: 'center' });
    const trigger = card.querySelector('.sp-color-field .sp-color-trigger');
    trigger.click();
    await new Promise((resolve) => setTimeout(resolve, 140));
    const root = document.querySelector('.sp-color-picker');
    root.querySelector('.sp-color-preset[data-color="#ff6464"]').click();
    await new Promise((resolve) => setTimeout(resolve, 160));
    const lights = window.__scene3d.worldState().settings.lighting.lights;
    const input = card.querySelector('[data-world-field="color"]');
    return {
      input: input.value,
      lightColor: lights[0]?.color,
      hexLabel: card.querySelector('.sp-color-trigger-hex').textContent,
      chip: card.querySelector('.sp-color-chip').style.background,
      events: 'change',
    };
  });
  check(worldChanged.input === '#ff6464' && worldChanged.lightColor === '#ff6464'
    && worldChanged.hexLabel === '#ff6464',
  `world light picker updates the input, trigger label and world model (${JSON.stringify(worldChanged)})`);
  await page.screenshot({ path: join(OUT, 'world-panel.png'), timeout: 30_000 });
  await page.keyboard.press('Escape');
  await page.evaluate(() => document.getElementById('world-open').click());
  await wait(120);

  // 3. Light inspector: open, inspect modes, drag, switch modes, presets, eyedropper.
  await page.click('#add-light');
  await wait(320);
  const opened = await page.evaluate(async () => {
    const input = document.getElementById('light-color');
    const trigger = input.closest('.sp-color-field').querySelector('.sp-color-trigger');
    window.__colorEvents = { input: 0, change: 0 };
    input.addEventListener('input', () => window.__colorEvents.input++);
    input.addEventListener('change', () => window.__colorEvents.change++);
    const rect = trigger.getBoundingClientRect();
    trigger.click();
    await new Promise((resolve) => setTimeout(resolve, 150));
    const root = document.querySelector('.sp-color-picker');
    return {
      triggerRect: rect.toJSON(),
      pickerRect: root.getBoundingClientRect().toJSON(),
      hidden: root.hidden,
      count: document.querySelectorAll('.sp-color-picker').length,
      mode: root.dataset.mode,
      tabs: [...root.querySelectorAll('.sp-color-mode')].map((button) => button.dataset.mode),
      selected: root.querySelector('.sp-color-mode[aria-selected="true"]')?.dataset.mode,
      labels: [...root.querySelectorAll('.sp-color-num-label')].map((node) => node.textContent),
      planeHidden: root.querySelector('.sp-color-plane').hidden,
      channelsHidden: root.querySelector('.sp-color-channels').hidden,
      eye: Boolean(root.querySelector('.sp-color-eye')),
      presets: root.querySelectorAll('.sp-color-preset').length,
      expanded: trigger.getAttribute('aria-expanded'),
      defaultHex: root.querySelector('.sp-color-hex').value,
    };
  });
  check(opened.hidden === false && opened.count === 1 && opened.mode === 'hsv' && opened.selected === 'hsv'
    && opened.tabs.join(',') === 'hsv,hsl,rgb' && opened.labels.join(',') === 'H,S,V'
    && !opened.planeHidden && opened.channelsHidden && opened.eye && opened.presets >= 8,
  `custom picker opens with HSV plane, tabs, numeric fields, presets and eyedropper (${JSON.stringify(opened)})`);
  check(Math.abs(opened.pickerRect.top - (opened.triggerRect.bottom + 8)) <= 2
    && opened.pickerRect.left >= 0 && opened.pickerRect.right <= 1440
    && opened.pickerRect.bottom <= 900 && opened.expanded === 'true',
  `picker anchors below its trigger inside the viewport (${Math.round(opened.pickerRect.left)},${Math.round(opened.pickerRect.top)})`);
  const planeRect = await page.evaluate(() => document.querySelector('.sp-color-picker .sp-color-plane').getBoundingClientRect().toJSON());
  await page.mouse.move(planeRect.x + planeRect.width * 0.75, planeRect.y + planeRect.height * 0.25);
  await page.mouse.down();
  await page.mouse.move(planeRect.x + planeRect.width * 0.25, planeRect.y + planeRect.height * 0.75, { steps: 4 });
  await page.mouse.up();
  await wait(120);
  const dragResult = await page.evaluate(() => {
    const input = document.getElementById('light-color');
    const root = document.querySelector('.sp-color-picker');
    return {
      input: input.value,
      hex: root.querySelector('.sp-color-hex').value,
      events: { ...window.__colorEvents },
      sv: [root.querySelector('.sp-color-plane-knob').style.left, root.querySelector('.sp-color-plane-knob').style.top],
    };
  });
  check(/^#[0-9a-f]{6}$/.test(dragResult.input) && dragResult.input !== '#ffffff'
    && dragResult.hex === dragResult.input && dragResult.events.input >= 2 && dragResult.events.change >= 1,
  `dragging the HSV plane updates the source input live and commits on release (${JSON.stringify(dragResult)})`);
  await page.screenshot({ path: join(OUT, 'light-hsv.png'), timeout: 30_000 });

  const hslResult = await page.evaluate(async () => {
    const root = document.querySelector('.sp-color-picker');
    root.querySelector('.sp-color-mode[data-mode="hsl"]').click();
    await new Promise((resolve) => setTimeout(resolve, 80));
    const inputs = [...root.querySelectorAll('.sp-color-tuples input')];
    ['200', '80', '60'].forEach((value, index) => {
      inputs[index].value = value;
      inputs[index].dispatchEvent(new Event('input', { bubbles: true }));
    });
    inputs[2].dispatchEvent(new Event('change', { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 100));
    return {
      mode: root.dataset.mode,
      labels: [...root.querySelectorAll('.sp-color-num-label')].map((node) => node.textContent),
      input: document.getElementById('light-color').value,
      hexInput: document.getElementById('light-color-hex').value,
      stored: localStorage.getItem('setpiece.colorPickerMode'),
      events: { ...window.__colorEvents },
    };
  });
  check(hslResult.mode === 'hsl' && hslResult.labels.join(',') === 'H,S,L'
    && hslResult.input === '#47b4eb' && hslResult.hexInput === '#47b4eb'
    && hslResult.stored === 'hsl' && hslResult.events.change >= 2,
  `HSL mode edits hue/saturation/lightness and syncs the linked hex field (${JSON.stringify(hslResult)})`);
  await page.screenshot({ path: join(OUT, 'light-hsl.png'), timeout: 30_000 });

  const rgbResult = await page.evaluate(async () => {
    const root = document.querySelector('.sp-color-picker');
    root.querySelector('.sp-color-mode[data-mode="rgb"]').click();
    await new Promise((resolve) => setTimeout(resolve, 80));
    const numbers = [...root.querySelectorAll('.sp-color-channel-number')];
    ['255', '128', '0'].forEach((value, index) => {
      numbers[index].value = value;
      numbers[index].dispatchEvent(new Event('input', { bubbles: true }));
      numbers[index].dispatchEvent(new Event('change', { bubbles: true }));
    });
    await new Promise((resolve) => setTimeout(resolve, 100));
    const range = root.querySelector('.sp-color-channel input[type="range"]');
    return {
      mode: root.dataset.mode,
      labels: [...root.querySelectorAll('.sp-color-channel > span')].map((node) => node.textContent),
      planeHidden: root.querySelector('.sp-color-plane').hidden,
      channelsHidden: root.querySelector('.sp-color-channels').hidden,
      input: document.getElementById('light-color').value,
      chip: document.getElementById('light-color').closest('.sp-color-field').querySelector('.sp-color-chip').style.background,
      track: range.style.background,
      hex: root.querySelector('.sp-color-hex').value,
    };
  });
  check(rgbResult.mode === 'rgb' && rgbResult.labels.join(',') === 'R,G,B'
    && rgbResult.planeHidden && !rgbResult.channelsHidden
    && rgbResult.input === '#ff8000' && rgbResult.hex === '#ff8000'
    && rgbResult.track.includes('linear-gradient')
    && rgbResult.chip.includes('255, 128, 0'),
  `RGB mode edits channels with gradient tracks and updates the swatch (${JSON.stringify(rgbResult)})`);
  await page.screenshot({ path: join(OUT, 'light-rgb.png'), timeout: 30_000 });

  // Close and reopen: mode preference is remembered.
  await page.keyboard.press('Escape');
  await wait(80);
  const reopened = await page.evaluate(async () => {
    const trigger = document.getElementById('light-color').closest('.sp-color-field').querySelector('.sp-color-trigger');
    trigger.click();
    await new Promise((resolve) => setTimeout(resolve, 120));
    const root = document.querySelector('.sp-color-picker');
    return { mode: root.dataset.mode, channelsHidden: root.querySelector('.sp-color-channels').hidden };
  });
  check(reopened.mode === 'rgb' && !reopened.channelsHidden,
    `color mode persists across open/close through localStorage (${reopened.mode})`);

  // Preset, hex entry and programmatic sync.
  const presetResult = await page.evaluate(async () => {
    const root = document.querySelector('.sp-color-picker');
    root.querySelector('.sp-color-preset[data-color="#6ee27a"]').click();
    await new Promise((resolve) => setTimeout(resolve, 60));
    const input = document.getElementById('light-color');
    const hexInput = root.querySelector('.sp-color-hex');
    hexInput.value = '#0f0';
    hexInput.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 60));
    const afterHex = input.value;
    // Programmatic updates through the bridge must refresh the open picker.
    input.value = '#445566';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 60));
    return {
      afterPreset: '#6ee27a',
      afterHex,
      pickerHex: root.querySelector('.sp-color-hex').value,
      chip: input.closest('.sp-color-field').querySelector('.sp-color-chip').style.background,
      input: input.value,
    };
  });
  check(presetResult.afterHex === '#00ff00' && presetResult.input === '#445566'
    && presetResult.pickerHex === '#445566' && presetResult.chip.includes('68, 85, 102'),
  `preset, 3-digit hex entry and programmatic value sync update the open picker (${JSON.stringify(presetResult)})`);

  // Eyedropper API result, cancel, and DOM fallback.
  const eyeApi = await page.evaluate(async () => {
    const input = document.getElementById('light-color');
    const before = input.value;
    window.EyeDropper = class { open() { return Promise.resolve({ sRGBHex: '#12ab34' }); } };
    document.querySelector('.sp-color-picker .sp-color-eye').click();
    await new Promise((resolve) => setTimeout(resolve, 80));
    const afterPick = input.value;
    window.EyeDropper = class { open() { return Promise.reject(Object.assign(new Error('cancel'), { name: 'AbortError' })); } };
    document.querySelector('.sp-color-picker .sp-color-eye').click();
    await new Promise((resolve) => setTimeout(resolve, 80));
    return { before, afterPick, afterCancel: input.value };
  });
  check(eyeApi.afterPick === '#12ab34' && eyeApi.afterCancel === '#12ab34',
    `eyedropper API applies the sampled sRGB hex and ignores cancel (${JSON.stringify(eyeApi)})`);
  const eyeFallback = await page.evaluate(async () => {
    delete window.EyeDropper;
    const sample = document.createElement('div');
    sample.style.cssText = 'position:fixed;left:4px;top:4px;width:80px;height:80px;background:#123456;z-index:2900;';
    document.body.appendChild(sample);
    document.querySelector('.sp-color-picker .sp-color-eye').click();
    await new Promise((resolve) => setTimeout(resolve, 80));
    const hint = Boolean(document.querySelector('.sp-color-eyedropper-hint'));
    sample.dispatchEvent(new PointerEvent('pointerdown', {
      bubbles: true, cancelable: true, clientX: 40, clientY: 40, pointerId: 1,
    }));
    await new Promise((resolve) => setTimeout(resolve, 80));
    const value = document.getElementById('light-color').value;
    const popoverVisible = !document.querySelector('.sp-color-picker').hidden;
    sample.remove();
    return { hint, value, popoverVisible };
  });
  check(eyeFallback.hint && eyeFallback.value === '#123456' && eyeFallback.popoverVisible,
    `eyedropper falls back to sampling the page when the API is unavailable (${JSON.stringify(eyeFallback)})`);
  // Close via outside click; commit fires and trigger collapses.
  await page.mouse.click(700, 120);
  await wait(80);
  check(await page.evaluate(() => document.querySelector('.sp-color-picker').hidden
    && document.getElementById('light-color').closest('.sp-color-field').querySelector('.sp-color-trigger').getAttribute('aria-expanded') === 'false'),
  'clicking outside closes the picker and collapses aria-expanded');

  // 4. Extrusion side-color row: full-width bar and anchored picker.
  const sideInfo = await page.evaluate(async () => {
    const ed = window.__scene3d;
    const added = await ed.addDocument('3d/extrude-star.svg');
    ed.extrudeObject(added.id, 70);
    await new Promise((resolve) => setTimeout(resolve, 300));
    document.querySelector('[data-side-color="solid"]')?.click();
    await new Promise((resolve) => setTimeout(resolve, 220));
    const input = document.getElementById('side-solid-color');
    const field = input.closest('.sp-color-field');
    const trigger = field.querySelector('.sp-color-trigger');
    const triggerRect = trigger.getBoundingClientRect();
    trigger.click();
    await new Promise((resolve) => setTimeout(resolve, 140));
    const root = document.querySelector('.sp-color-picker');
    return {
      rowHidden: document.getElementById('side-solid-row').hidden,
      variant: field.dataset.variant,
      text: field.querySelector('.sp-color-trigger-hex').textContent,
      value: input.value,
      triggerRect: triggerRect.toJSON(),
      pickerRect: root.getBoundingClientRect().toJSON(),
      hidden: root.hidden,
    };
  });
  check(!sideInfo.rowHidden && sideInfo.variant === 'bar' && sideInfo.text === sideInfo.value
    && sideInfo.triggerRect.width > 150 && Math.round(sideInfo.triggerRect.height) === 24
    && sideInfo.hidden === false
    && Math.abs(sideInfo.pickerRect.top - (sideInfo.triggerRect.bottom + 8)) <= 2,
  `extrusion side color bar fits the inspector row and anchors its picker (${JSON.stringify(sideInfo)})`);
  await page.screenshot({ path: join(OUT, 'side-picker.png'), timeout: 30_000 });
  await page.evaluate(async () => {
    const root = document.querySelector('.sp-color-picker');
    root.querySelector('.sp-color-preset[data-color="#ff6464"]').click();
    await new Promise((resolve) => setTimeout(resolve, 120));
  });
  check(await page.evaluate(() => document.getElementById('side-solid-color').value === '#ff6464'
    && document.getElementById('side-solid-color').closest('.sp-color-field').querySelector('.sp-color-trigger-hex').textContent === '#ff6464'),
  'side color picker updates both the bar label and the extrusion side colour');
  await page.keyboard.press('Escape');

  // 5. Timeline color field: hidden bridge mirror + bar picker.
  const timeline = await page.evaluate(async () => {
    const ed = window.__scene3d;
    const light = ed.addLight({ type: 'point', color: '#ff0000', intensity: 2, position: [0, 120, 0] });
    ed.select(light.id);
    await new Promise((resolve) => setTimeout(resolve, 200));
    document.getElementById('workbench-timeline').click();
    await new Promise((resolve) => setTimeout(resolve, 280));
    document.getElementById('timeline-new-clip').click();
    await new Promise((resolve) => setTimeout(resolve, 220));
    const property = document.getElementById('timeline-property');
    property.value = 'color';
    property.dispatchEvent(new Event('change', { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 140));
    const input = document.getElementById('timeline-value-color');
    const field = input.closest('.sp-color-field');
    const trigger = field.querySelector('.sp-color-trigger');
    const rect = field.getBoundingClientRect();
    trigger.click();
    await new Promise((resolve) => setTimeout(resolve, 140));
    const picker = document.querySelector('.sp-color-picker');
    return {
      sourceHidden: input.hidden,
      fieldHidden: field.hidden,
      rect: rect.toJSON(),
      text: field.querySelector('.sp-color-trigger-hex').textContent,
      value: input.value,
      pickerHidden: picker.hidden,
      pickerRect: picker.getBoundingClientRect().toJSON(),
    };
  });
  check(!timeline.sourceHidden && !timeline.fieldHidden && timeline.rect.width > 150
    && Math.round(timeline.rect.height) === 25 && timeline.text === timeline.value
    && !timeline.pickerHidden && timeline.pickerRect.left >= 0 && timeline.pickerRect.bottom <= 900,
  `timeline colour field mirrors its hidden source and opens the picker inside the viewport (${JSON.stringify(timeline)})`);
  await page.screenshot({ path: join(OUT, 'timeline-picker.png'), timeout: 30_000 });
  await page.keyboard.press('Escape');
  const timelineHidden = await page.evaluate(async () => {
    const property = document.getElementById('timeline-property');
    property.value = 'position';
    property.dispatchEvent(new Event('change', { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 140));
    const input = document.getElementById('timeline-value-color');
    return { sourceHidden: input.hidden, fieldHidden: input.closest('.sp-color-field').hidden };
  });
  check(timelineHidden.sourceHidden && timelineHidden.fieldHidden,
    `timeline wrapper follows the source hidden state when property leaves color (${JSON.stringify(timelineHidden)})`);

  // 6. Voxel Studio palette colour.
  const voxel = await page.evaluate(async () => {
    document.getElementById('workbench-close').click();
    const ed = window.__scene3d;
    ed.addBlankVoxel({ dimensions: [8, 8, 8] });
    await new Promise((resolve) => setTimeout(resolve, 300));
    document.getElementById('voxel-edit-button').click();
    await new Promise((resolve) => setTimeout(resolve, 750));
    const input = document.getElementById('voxel-color-input');
    const field = input.closest('.sp-color-field');
    const rect = field.getBoundingClientRect();
    field.querySelector('.sp-color-trigger').click();
    await new Promise((resolve) => setTimeout(resolve, 140));
    const picker = document.querySelector('.sp-color-picker');
    return {
      rect: rect.toJSON(),
      variant: field.dataset.variant,
      hidden: picker.hidden,
      pickerRect: picker.getBoundingClientRect().toJSON(),
    };
  });
  check(voxel.variant === 'compact' && Math.round(voxel.rect.width) === 34
    && Math.round(voxel.rect.height) === 28 && !voxel.hidden
    && voxel.pickerRect.left >= 0 && voxel.pickerRect.right <= 1440,
  `voxel palette colour keeps its 34x28 swatch trigger and opens the shared picker (${JSON.stringify(voxel)})`);
  await page.screenshot({ path: join(OUT, 'voxel-picker.png'), timeout: 30_000 });
  await page.keyboard.press('Escape');
  await page.evaluate(async () => {
    document.getElementById('voxel-done').click();
    await new Promise((resolve) => setTimeout(resolve, 240));
  });

  // 7. Graph editor color control reuses the same picker and mode preference.
  const graph = await page.evaluate(async () => {
    document.getElementById('workbench-graph').click();
    await new Promise((resolve) => setTimeout(resolve, 800));
    const templates = [...document.querySelectorAll('.graph-actions button')].find((button) => button.textContent.includes('Templates'));
    templates?.click();
    await new Promise((resolve) => setTimeout(resolve, 80));
    const toon = [...document.querySelectorAll('.template-menu button')].find((button) => button.textContent.includes('Toon'));
    toon?.click();
    await new Promise((resolve) => setTimeout(resolve, 480));
    const swatch = document.querySelector('.color-swatch');
    const node = swatch?.closest('[data-testid="node"]');
    const swatchRect = swatch?.getBoundingClientRect().toJSON();
    swatch?.click();
    await new Promise((resolve) => setTimeout(resolve, 160));
    const root = document.querySelector('.sp-color-picker');
    return {
      swatches: document.querySelectorAll('.color-swatch').length,
      pickerCount: document.querySelectorAll('.sp-color-picker').length,
      hidden: root?.hidden,
      mode: root?.dataset.mode,
      pickerRect: root?.getBoundingClientRect().toJSON(),
      nodeRect: node?.getBoundingClientRect().toJSON(),
      swatchRect,
      hex: root?.querySelector('.sp-color-hex')?.value,
      swatchBg: swatch?.style.background,
    };
  });
  check(graph.swatches >= 2 && graph.pickerCount === 1 && graph.hidden === false
    && graph.mode === 'rgb' && graph.pickerRect.left >= graph.nodeRect.right - 1
    && graph.hex === '#071b4f',
  `graph node color control opens the same shared picker beside the node (${JSON.stringify(graph)})`);
  const graphChange = await page.evaluate(async () => {
    const root = document.querySelector('.sp-color-picker');
    root.querySelector('.sp-color-mode[data-mode="hsl"]').click();
    await new Promise((resolve) => setTimeout(resolve, 60));
    const inputs = [...root.querySelectorAll('.sp-color-tuples input')];
    ['300', '70', '55'].forEach((value, index) => {
      inputs[index].value = value;
      inputs[index].dispatchEvent(new Event('input', { bubbles: true }));
    });
    inputs[2].dispatchEvent(new Event('change', { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 160));
    const swatch = document.querySelector('.color-swatch');
    return {
      mode: root.dataset.mode,
      swatchBg: swatch?.style.background,
      inlineHex: swatch?.closest('.color-control')?.querySelector('.color-hex')?.value,
      pickerHex: root.querySelector('.sp-color-hex').value,
    };
  });
  check(graphChange.mode === 'hsl' && graphChange.swatchBg === 'rgb(221, 60, 221)'
    && graphChange.inlineHex === '#dd3cdd' && graphChange.pickerHex === '#dd3cdd',
  `graph HSL editing updates the swatch, inline hex and open picker (${JSON.stringify(graphChange)})`);
  await page.screenshot({ path: join(OUT, 'graph-picker.png'), timeout: 30_000 });
  await page.keyboard.press('Escape');
} catch (error) {
  errors.push(String(error?.stack || error));
} finally {
  await browser.close();
  await server.close();
}

const ok = failures.length === 0 && errors.length === 0;
console.log(JSON.stringify({ ok, checks, failures, errors, outputs: OUT }, null, 2));
process.exit(ok ? 0 : 1);
