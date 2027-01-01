// Shared bespoke color picker for every editor surface.
//
// The browser's native `<input type="color">` dialog cannot be styled, has no
// HSL mode, and offers no screen eyedropper on all platforms. Editor color
// fields stay as hidden native color inputs (so existing ids, `.value`
// contracts, tests and event listeners keep working) while a shared popover
// provides HSV / HSL / RGB modes, numeric entry, presets and an eyedropper.
//
// Plain ESM and zero-dependency like the rest of `app/`. The API is shared
// across bundled copies (the graph editor bundle imports this module too) via
// `globalThis.__setpieceColorPickerApi` so only one popover and one mode
// preference exist per page.

const MODES = ['hsv', 'hsl', 'rgb'];
const MODE_STORAGE_KEY = 'setpiece.colorPickerMode';
const PRESETS = [
  '#ffffff', '#c0c0c0', '#808080', '#000000', '#ff6464',
  '#ff9f43', '#ffd93d', '#6ee27a', '#5b8cff', '#b57bff',
];

const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const hueWrap = (hue) => ((hue % 360) + 360) % 360;

/** Normalize #rgb / #rrggbb / #rrggbbaa to lowercase #rrggbb, or fallback. */
export function normalizeHex(value, fallback = null) {
  const match = /^#?([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(String(value ?? '').trim());
  if (!match) return fallback;
  let digits = match[1];
  if (digits.length === 3) digits = digits.split('').map((part) => part + part).join('');
  else if (digits.length === 8) digits = digits.slice(0, 6);
  return `#${digits.toLowerCase()}`;
}

export function hexToRgb(value) {
  const hex = normalizeHex(value);
  if (!hex) return null;
  return {
    r: Number.parseInt(hex.slice(1, 3), 16),
    g: Number.parseInt(hex.slice(3, 5), 16),
    b: Number.parseInt(hex.slice(5, 7), 16),
  };
}

export function rgbToHex({ r, g, b } = {}) {
  const channel = (value) => clamp(Math.round(Number(value) || 0), 0, 255)
    .toString(16).padStart(2, '0');
  return `#${channel(r)}${channel(g)}${channel(b)}`;
}

export function rgbToHsv({ r = 0, g = 0, b = 0 } = {}) {
  const rn = clamp(Number(r) || 0, 0, 255) / 255;
  const gn = clamp(Number(g) || 0, 0, 255) / 255;
  const bn = clamp(Number(b) || 0, 0, 255) / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const delta = max - min;
  let h = 0;
  if (delta > 1e-9) {
    if (max === rn) h = ((gn - bn) / delta) % 6;
    else if (max === gn) h = (bn - rn) / delta + 2;
    else h = (rn - gn) / delta + 4;
    h = hueWrap(h * 60);
  }
  const s = max === 0 ? 0 : delta / max;
  return { h, s, v: max };
}

export function hsvToRgb({ h = 0, s = 0, v = 0 } = {}) {
  const hue = hueWrap(Number(h) || 0);
  const sat = clamp(Number(s) || 0, 0, 1);
  const val = clamp(Number(v) || 0, 0, 1);
  const c = val * sat;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = val - c;
  let r1 = 0;
  let g1 = 0;
  let b1 = 0;
  if (hue < 60) { r1 = c; g1 = x; }
  else if (hue < 120) { r1 = x; g1 = c; }
  else if (hue < 180) { g1 = c; b1 = x; }
  else if (hue < 240) { g1 = x; b1 = c; }
  else if (hue < 300) { r1 = x; b1 = c; }
  else { r1 = c; b1 = x; }
  return {
    r: clamp(Math.round((r1 + m) * 255), 0, 255),
    g: clamp(Math.round((g1 + m) * 255), 0, 255),
    b: clamp(Math.round((b1 + m) * 255), 0, 255),
  };
}

export function rgbToHsl({ r = 0, g = 0, b = 0 } = {}) {
  const rn = clamp(Number(r) || 0, 0, 255) / 255;
  const gn = clamp(Number(g) || 0, 0, 255) / 255;
  const bn = clamp(Number(b) || 0, 0, 255) / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const delta = max - min;
  const l = (max + min) / 2;
  let h = 0;
  let s = 0;
  if (delta > 1e-9) {
    if (max === rn) h = ((gn - bn) / delta) % 6;
    else if (max === gn) h = (bn - rn) / delta + 2;
    else h = (rn - gn) / delta + 4;
    h = hueWrap(h * 60);
    s = delta / (1 - Math.abs((2 * l) - 1));
  }
  return { h, s: clamp(s, 0, 1), l: clamp(l, 0, 1) };
}

export function hslToRgb({ h = 0, s = 0, l = 0 } = {}) {
  const hue = hueWrap(Number(h) || 0);
  const sat = clamp(Number(s) || 0, 0, 1);
  const lit = clamp(Number(l) || 0, 0, 1);
  const c = (1 - Math.abs((2 * lit) - 1)) * sat;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = lit - (c / 2);
  let r1 = 0;
  let g1 = 0;
  let b1 = 0;
  if (hue < 60) { r1 = c; g1 = x; }
  else if (hue < 120) { r1 = x; g1 = c; }
  else if (hue < 180) { g1 = c; b1 = x; }
  else if (hue < 240) { g1 = x; b1 = c; }
  else if (hue < 300) { r1 = x; b1 = c; }
  else { r1 = c; b1 = x; }
  return {
    r: clamp(Math.round((r1 + m) * 255), 0, 255),
    g: clamp(Math.round((g1 + m) * 255), 0, 255),
    b: clamp(Math.round((b1 + m) * 255), 0, 255),
  };
}

function createColorPickerApi() {
  const nativeValue = typeof HTMLInputElement !== 'undefined'
    ? Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')
    : null;
  const readInput = (element) => (nativeValue ? nativeValue.get.call(element) : String(element.value ?? ''));
  const writeInput = (element, value) => {
    if (nativeValue) nativeValue.set.call(element, value);
    else element.value = value;
  };
  const controllers = new WeakMap();
  let observer = null;
  let dom = null;
  let active = null;
  let fallbackEyedropperCleanup = null;
  let mode = (() => {
    try {
      const stored = localStorage.getItem(MODE_STORAGE_KEY);
      return MODES.includes(stored) ? stored : 'hsv';
    } catch {
      return 'hsv';
    }
  })();

  const persistMode = () => {
    try { localStorage.setItem(MODE_STORAGE_KEY, mode); } catch { /* storage unavailable */ }
  };

  function buildDom() {
    if (dom) return dom;
    const root = document.createElement('div');
    root.className = 'sp-color-picker';
    root.hidden = true;
    root.tabIndex = -1;
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-label', 'Color picker');
    root.innerHTML = `
      <div class="sp-color-picker-head">
        <span class="sp-color-preview" aria-hidden="true"></span>
        <input class="sp-color-hex" type="text" maxlength="9" spellcheck="false" autocomplete="off" aria-label="Hex color">
        <button class="sp-color-eye" type="button" title="Pick color from screen" aria-label="Eyedropper">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="m3 21 3.5-.8L18.2 8.5"/>
            <path d="m14.5 5 4.5 4.5"/>
            <path d="M17.2 2.8a2.6 2.6 0 0 1 3.7 3.7l-2.6 2.6-3.7-3.7 2.6-2.6Z"/>
          </svg>
        </button>
      </div>
      <div class="sp-color-modes" role="tablist" aria-label="Color mode">
        <button class="sp-color-mode" type="button" role="tab" data-mode="hsv">HSV</button>
        <button class="sp-color-mode" type="button" role="tab" data-mode="hsl">HSL</button>
        <button class="sp-color-mode" type="button" role="tab" data-mode="rgb">RGB</button>
      </div>
      <div class="sp-color-plane" data-space="hsv" tabindex="0" role="slider" aria-label="Saturation and value">
        <span class="sp-color-plane-knob"></span>
      </div>
      <input class="sp-color-hue" type="range" min="0" max="360" step="1" aria-label="Hue">
      <div class="sp-color-tuples"></div>
      <div class="sp-color-channels" hidden></div>
      <div class="sp-color-presets" aria-label="Color presets"></div>
    `;
    document.body.appendChild(root);

    const tuples = root.querySelector('.sp-color-tuples');
    for (const key of ['a', 'b', 'c']) {
      const label = document.createElement('label');
      label.className = 'sp-color-num';
      label.innerHTML = `
        <span class="sp-color-num-label"></span>
        <span class="sp-color-num-wrap">
          <input type="number" inputmode="decimal" aria-label="Color channel">
          <b class="sp-color-num-unit"></b>
        </span>
      `;
      label.dataset.slot = key;
      tuples.appendChild(label);
    }

    const channels = root.querySelector('.sp-color-channels');
    for (const [channel, labelText] of [['r', 'R'], ['g', 'G'], ['b', 'B']]) {
      const row = document.createElement('label');
      row.className = 'sp-color-channel';
      row.dataset.channel = channel;
      row.innerHTML = `
        <span>${labelText}</span>
        <input type="range" min="0" max="255" step="1" aria-label="${labelText} channel">
        <input class="sp-color-channel-number" type="number" min="0" max="255" step="1" aria-label="${labelText} value">
      `;
      channels.appendChild(row);
    }

    const presets = root.querySelector('.sp-color-presets');
    for (const preset of PRESETS) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'sp-color-preset';
      button.dataset.color = preset;
      button.style.background = preset;
      button.title = preset;
      button.setAttribute('aria-label', `Use ${preset}`);
      presets.appendChild(button);
    }

    dom = {
      root,
      preview: root.querySelector('.sp-color-preview'),
      hex: root.querySelector('.sp-color-hex'),
      eye: root.querySelector('.sp-color-eye'),
      modes: [...root.querySelectorAll('.sp-color-mode')],
      plane: root.querySelector('.sp-color-plane'),
      knob: root.querySelector('.sp-color-plane-knob'),
      hue: root.querySelector('.sp-color-hue'),
      tuples,
      tupleRows: [...tuples.querySelectorAll('.sp-color-num')],
      channels,
      channelRows: [...channels.querySelectorAll('.sp-color-channel')],
      presets: [...presets.querySelectorAll('.sp-color-preset')],
    };

    wireDomEvents(dom);
    return dom;
  }

  function wireDomEvents(ui) {
    ui.root.addEventListener('pointerdown', (event) => event.stopPropagation());
    ui.root.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        closeColorPicker();
        return;
      }
      event.stopPropagation();
    });

    ui.hex.addEventListener('input', () => {
      if (!active) return;
      active.draft = ui.hex.value;
      const normalized = normalizeHex(ui.hex.value);
      if (!normalized) return;
      setStateFromHex(normalized, { preserveHue: true });
      emitCurrent('input');
      renderPicker();
    });
    ui.hex.addEventListener('change', () => {
      if (!active) return;
      const normalized = normalizeHex(ui.hex.value) || active.hex;
      ui.hex.value = normalized;
      active.draft = normalized;
      if (normalized !== active.hex) {
        setStateFromHex(normalized, { preserveHue: true });
        emitCurrent('input');
      }
      emitCurrent('change');
      renderPicker();
    });
    ui.hex.addEventListener('blur', () => {
      if (!active) return;
      const normalized = normalizeHex(ui.hex.value) || active.hex;
      ui.hex.value = normalized;
      active.draft = normalized;
    });
    ui.hex.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        ui.hex.blur();
      }
    });

    ui.modes.forEach((button) => {
      button.addEventListener('click', () => {
        setMode(button.dataset.mode);
      });
    });

    ui.plane.addEventListener('pointerdown', (event) => {
      if (!active) return;
      event.preventDefault();
      ui.plane.setPointerCapture(event.pointerId);
      active.dragging = true;
      updateFromPlane(event);
    });
    ui.plane.addEventListener('pointermove', (event) => {
      if (!active || !ui.plane.hasPointerCapture(event.pointerId)) return;
      updateFromPlane(event);
    });
    const endPlaneDrag = (event) => {
      if (!active) return;
      if (ui.plane.hasPointerCapture(event.pointerId)) ui.plane.releasePointerCapture(event.pointerId);
      if (!active.dragging) return;
      active.dragging = false;
      emitCurrent('change');
    };
    ui.plane.addEventListener('pointerup', endPlaneDrag);
    ui.plane.addEventListener('pointercancel', endPlaneDrag);
    ui.plane.addEventListener('keydown', (event) => {
      if (!active) return;
      const step = event.shiftKey ? 0.1 : 0.01;
      let ds = 0;
      let dv = 0;
      if (event.key === 'ArrowLeft') ds = -step;
      else if (event.key === 'ArrowRight') ds = step;
      else if (event.key === 'ArrowUp') dv = step;
      else if (event.key === 'ArrowDown') dv = -step;
      else return;
      event.preventDefault();
      event.stopPropagation();
      if (active.mode === 'hsv') {
        active.hsv = {
          ...active.hsv,
          s: clamp(active.hsv.s + ds, 0, 1),
          v: clamp(active.hsv.v + dv, 0, 1),
        };
        updateFromHsv();
      } else if (active.mode === 'hsl') {
        active.hsl = {
          ...active.hsl,
          s: clamp(active.hsl.s + ds, 0, 1),
          l: clamp(active.hsl.l + dv, 0, 1),
        };
        updateFromHsl();
      }
      emitCurrent('input');
      emitCurrent('change');
      renderPicker();
    });

    ui.hue.addEventListener('input', () => {
      if (!active) return;
      const hue = hueWrap(Number(ui.hue.value) || 0);
      if (active.mode === 'hsl') {
        active.hsl = { ...active.hsl, h: hue };
        updateFromHsl();
      } else {
        active.hsv = { ...active.hsv, h: hue };
        updateFromHsv();
      }
      emitCurrent('input');
      renderPicker();
    });
    ui.hue.addEventListener('change', () => {
      if (active) emitCurrent('change');
    });

    for (const row of ui.tupleRows) {
      const input = row.querySelector('input');
      input.addEventListener('input', () => {
        if (!active) return;
        if (input.value.trim() === '') return;
        const value = Number(input.value);
        if (!Number.isFinite(value)) return;
        const key = row.dataset.channel;
        if (active.mode === 'hsv') {
          const next = { ...active.hsv };
          if (key === 'h') next.h = hueWrap(value);
          else if (key === 's') next.s = clamp(value / 100, 0, 1);
          else next.v = clamp(value / 100, 0, 1);
          active.hsv = next;
          updateFromHsv();
        } else {
          const next = { ...active.hsl };
          if (key === 'h') next.h = hueWrap(value);
          else if (key === 's') next.s = clamp(value / 100, 0, 1);
          else next.l = clamp(value / 100, 0, 1);
          active.hsl = next;
          updateFromHsl();
        }
        emitCurrent('input');
        renderPicker();
      });
      input.addEventListener('change', () => {
        if (!active) return;
        input.value = String(Math.round(Number(input.value) || 0));
        emitCurrent('change');
      });
    }

    for (const row of ui.channelRows) {
      const range = row.querySelector('input[type="range"]');
      const number = row.querySelector('.sp-color-channel-number');
      const apply = (raw, type) => {
        if (!active) return;
        const value = clamp(Math.round(Number(raw) || 0), 0, 255);
        active.rgb = { ...active.rgb, [row.dataset.channel]: value };
        updateFromRgb(active.rgb);
        emitCurrent(type);
        renderPicker();
      };
      range.addEventListener('input', () => apply(range.value, 'input'));
      range.addEventListener('change', () => apply(range.value, 'change'));
      number.addEventListener('input', () => {
        if (number.value.trim() === '') return;
        apply(number.value, 'input');
      });
      number.addEventListener('change', () => {
        if (number.value.trim() === '') return;
        apply(number.value, 'change');
      });
    }

    ui.presets.forEach((button) => {
      button.addEventListener('click', () => {
        if (!active) return;
        applyPickedColor(button.dataset.color);
      });
    });

    ui.eye.addEventListener('click', () => { startEyedropper(); });
  }

  function stateFromHexInternal(hex, preserveHue = false) {
    const normalized = normalizeHex(hex) || '#000000';
    const previousHue = active?.hsv?.h ?? 0;
    const rgb = hexToRgb(normalized);
    let hsv = rgbToHsv(rgb);
    let hsl = rgbToHsl(rgb);
    if (preserveHue && hsv.s < 1e-6) hsv = { ...hsv, h: previousHue };
    if (preserveHue && hsl.s < 1e-6) hsl = { ...hsl, h: previousHue };
    return {
      hex: normalized,
      rgb,
      hsv,
      hsl,
      draft: normalized,
    };
  }

  function setStateFromHex(hex, { preserveHue = false } = {}) {
    if (!active) return;
    const next = stateFromHexInternal(hex, preserveHue);
    active.hex = next.hex;
    active.rgb = next.rgb;
    active.hsv = next.hsv;
    active.hsl = next.hsl;
    active.draft = next.draft;
  }

  function updateFromHsv() {
    if (!active) return;
    const rgb = hsvToRgb(active.hsv);
    const hsl = rgbToHsl(rgb);
    const hue = active.hsv.h;
    active.rgb = rgb;
    active.hsl = { ...hsl, h: hsl.s < 1e-6 || hsl.l < 1e-6 || hsl.l > 1 - 1e-6 ? hue : hsl.h };
    active.hex = rgbToHex(rgb);
    active.draft = active.hex;
  }

  function updateFromHsl() {
    if (!active) return;
    const rgb = hslToRgb(active.hsl);
    const hsv = rgbToHsv(rgb);
    const hue = active.hsl.h;
    active.rgb = rgb;
    active.hsv = { ...hsv, h: hsv.s < 1e-6 || hsv.v < 1e-6 ? hue : hsv.h };
    active.hex = rgbToHex(rgb);
    active.draft = active.hex;
  }

  function updateFromRgb(rgb) {
    if (!active) return;
    const oldHue = active.hsv?.h ?? 0;
    const hsv = rgbToHsv(rgb);
    const hsl = rgbToHsl(rgb);
    active.rgb = rgb;
    active.hsv = { ...hsv, h: hsv.s < 1e-6 ? oldHue : hsv.h };
    active.hsl = { ...hsl, h: hsl.s < 1e-6 ? oldHue : hsl.h };
    active.hex = rgbToHex(rgb);
    active.draft = active.hex;
  }

  function updateFromPlane(event) {
    if (!active) return;
    const rect = dom.plane.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const s = clamp((event.clientX - rect.left) / rect.width, 0, 1);
    const lower = 1 - clamp((event.clientY - rect.top) / rect.height, 0, 1);
    if (active.mode === 'hsl') {
      active.hsl = { ...active.hsl, s, l: lower };
      updateFromHsl();
    } else {
      active.hsv = { ...active.hsv, s, v: lower };
      updateFromHsv();
    }
    emitCurrent('input');
    renderPicker();
  }

  function emitCurrent(type) {
    if (!active) return;
    const hex = active.hex;
    if (active.input) {
      if (readInput(active.input) !== hex) writeInput(active.input, hex);
      active.input.dispatchEvent(new Event(type, { bubbles: true }));
      active.controller?.sync();
    } else if (type === 'input') {
      active.onInput?.(hex);
    } else if (type === 'change') {
      active.onChange?.(hex);
    }
    if (type === 'change') active.dirty = false;
    else active.dirty = true;
  }

  function applyPickedColor(value) {
    if (!active) return;
    const normalized = normalizeHex(value);
    if (!normalized) return;
    setStateFromHex(normalized);
    emitCurrent('input');
    emitCurrent('change');
    renderPicker();
  }

  function setMode(nextMode) {
    if (!MODES.includes(nextMode) || nextMode === mode) return;
    mode = nextMode;
    persistMode();
    if (active) {
      active.mode = mode;
      if (mode === 'hsl' && active.hsl.s < 1e-6) active.hsl = { ...active.hsl, h: active.hsv.h };
      if (mode === 'hsv' && active.hsv.s < 1e-6) active.hsv = { ...active.hsv, h: active.hsl.h };
      renderPicker();
      positionPicker();
    }
  }

  function renderPicker() {
    if (!active || !dom) return;
    const ui = dom;
    ui.root.dataset.mode = active.mode;
    ui.preview.style.background = active.hex;
    if (document.activeElement !== ui.hex) ui.hex.value = active.hex;

    for (const button of ui.modes) {
      const selected = button.dataset.mode === active.mode;
      button.setAttribute('aria-selected', String(selected));
      button.classList.toggle('active', selected);
    }

    const colorSpace = active.mode === 'rgb' ? null : active.mode;
    const showPlane = Boolean(colorSpace);
    ui.plane.hidden = !showPlane;
    ui.hue.hidden = !showPlane;
    ui.tuples.hidden = !showPlane;
    ui.channels.hidden = showPlane;

    if (showPlane) {
      ui.plane.dataset.space = colorSpace;
      const hue = colorSpace === 'hsl' ? active.hsl.h : active.hsv.h;
      ui.plane.style.setProperty('--sp-hue', String(hue));
      const sat = colorSpace === 'hsl' ? active.hsl.s : active.hsv.s;
      const vertical = colorSpace === 'hsl' ? 1 - active.hsl.l : 1 - active.hsv.v;
      ui.knob.style.left = `${clamp(sat, 0, 1) * 100}%`;
      ui.knob.style.top = `${clamp(vertical, 0, 1) * 100}%`;
      ui.plane.setAttribute('aria-label', colorSpace === 'hsl'
        ? 'Saturation and lightness' : 'Saturation and value');
      if (document.activeElement !== ui.hue) ui.hue.value = String(Math.round(hue));

      const rows = colorSpace === 'hsl'
        ? [
          ['h', 'H', '°', 0, 360, Math.round(active.hsl.h)],
          ['s', 'S', '%', 0, 100, Math.round(active.hsl.s * 100)],
          ['l', 'L', '%', 0, 100, Math.round(active.hsl.l * 100)],
        ]
        : [
          ['h', 'H', '°', 0, 360, Math.round(active.hsv.h)],
          ['s', 'S', '%', 0, 100, Math.round(active.hsv.s * 100)],
          ['v', 'V', '%', 0, 100, Math.round(active.hsv.v * 100)],
        ];
      ui.tupleRows.forEach((row, index) => {
        const [key, label, unit, min, max, value] = rows[index];
        row.dataset.channel = key;
        row.querySelector('.sp-color-num-label').textContent = label;
        row.querySelector('.sp-color-num-unit').textContent = unit;
        const input = row.querySelector('input');
        input.min = String(min);
        input.max = String(max);
        input.setAttribute('aria-label', `${colorSpace.toUpperCase()} ${label}`);
        if (document.activeElement !== input) input.value = String(value);
      });
    } else {
      ui.channelRows.forEach((row) => {
        const channel = row.dataset.channel;
        const value = active.rgb[channel];
        const range = row.querySelector('input[type="range"]');
        const number = row.querySelector('.sp-color-channel-number');
        if (document.activeElement !== range) range.value = String(value);
        if (document.activeElement !== number) number.value = String(value);
        const start = { ...active.rgb, [channel]: 0 };
        const end = { ...active.rgb, [channel]: 255 };
        range.style.background = `linear-gradient(to right, ${rgbToHex(start)}, ${rgbToHex(end)})`;
      });
    }

    for (const button of ui.presets) {
      button.setAttribute('aria-pressed', String(button.dataset.color === active.hex));
    }
  }

  function positionPicker() {
    if (!active || !dom || dom.root.hidden) return;
    const rect = active.anchor?.getBoundingClientRect?.();
    const rootRect = dom.root.getBoundingClientRect();
    const gap = 8;
    const width = rootRect.width || 240;
    const height = rootRect.height || 300;
    const viewportWidth = window.innerWidth || document.documentElement.clientWidth || 1024;
    const viewportHeight = window.innerHeight || document.documentElement.clientHeight || 768;
    let left;
    let top;

    if (active.placement === 'side' && rect) {
      const node = active.anchor.closest?.('[data-testid="node"]');
      const nodeRect = node?.getBoundingClientRect?.() || rect;
      left = nodeRect.right + gap;
      top = nodeRect.top + ((nodeRect.height - height) / 2);
      if (left + width > viewportWidth - gap) left = nodeRect.left - width - gap;
      if (left < gap) {
        left = clamp(nodeRect.left + ((nodeRect.width - width) / 2), gap, viewportWidth - width - gap);
        top = nodeRect.bottom + gap;
        if (top + height > viewportHeight - gap) top = nodeRect.top - height - gap;
      }
    } else if (rect) {
      left = rect.left;
      top = rect.bottom + gap;
      if (left + width > viewportWidth - gap) left = rect.right - width;
      if (left < gap) left = gap;
      if (top + height > viewportHeight - gap) {
        const above = rect.top - height - gap;
        top = above >= gap ? above : Math.max(gap, viewportHeight - height - gap);
      }
    } else {
      left = (viewportWidth - width) / 2;
      top = (viewportHeight - height) / 2;
    }

    left = clamp(left, gap, Math.max(gap, viewportWidth - width - gap));
    top = clamp(top, gap, Math.max(gap, viewportHeight - height - gap));
    dom.root.style.left = `${Math.round(left)}px`;
    dom.root.style.top = `${Math.round(top)}px`;
  }

  function removeOpenListeners() {
    document.removeEventListener('pointerdown', onDocumentPointerDown, true);
    document.removeEventListener('keydown', onDocumentKeyDown);
    window.removeEventListener('resize', onViewportChange);
    window.removeEventListener('scroll', onViewportChange, true);
  }

  function onViewportChange(event) {
    if (!active) return;
    if (event?.type === 'scroll' && dom?.root.contains(event.target)) return;
    if (active.anchor && (!active.anchor.isConnected || !active.anchor.getClientRects().length)) {
      closeColorPicker();
      return;
    }
    positionPicker();
  }

  function onDocumentPointerDown(event) {
    if (!active || !dom) return;
    if (dom.root.contains(event.target)) return;
    if (active.anchor?.contains?.(event.target)) return;
    if (active.trigger?.contains?.(event.target)) return;
    closeColorPicker();
  }

  function onDocumentKeyDown(event) {
    if (!active || event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    closeColorPicker();
  }

  function openColorPicker(anchor, options = {}) {
    if (active && active.anchor === anchor && dom && !dom.root.hidden) {
      closeColorPicker();
      return null;
    }
    if (active) closeColorPicker();
    const ui = buildDom();
    const value = normalizeHex(options.value) || '#ffffff';
    const nextMode = MODES.includes(options.mode) ? options.mode : mode;
    mode = nextMode;
    active = {
      anchor,
      trigger: options.trigger || anchor,
      input: options.input || null,
      controller: options.controller || null,
      onInput: options.onInput || null,
      onChange: options.onChange || null,
      onClose: options.onClose || null,
      placement: options.placement || 'auto',
      mode,
      hex: value,
      draft: value,
      rgb: hexToRgb(value),
      hsv: rgbToHsv(hexToRgb(value)),
      hsl: rgbToHsl(hexToRgb(value)),
      dirty: false,
      dragging: false,
    };
    active.draft = value;
    ui.root.hidden = false;
    ui.root.dataset.mode = mode;
    renderPicker();
    positionPicker();
    anchor?.setAttribute?.('aria-expanded', 'true');
    document.addEventListener('pointerdown', onDocumentPointerDown, true);
    document.addEventListener('keydown', onDocumentKeyDown);
    window.addEventListener('resize', onViewportChange);
    window.addEventListener('scroll', onViewportChange, true);
    try { ui.root.focus({ preventScroll: true }); } catch { /* older browsers */ }
    return {
      close: () => closeColorPicker(),
      setValue: (hex) => syncOpenColorPicker(anchor, hex),
    };
  }

  function closeColorPicker(anchor = null) {
    if (!active) return;
    if (anchor && active.anchor !== anchor) return;
    if (fallbackEyedropperCleanup) fallbackEyedropperCleanup();
    const closing = active;
    if (closing.dirty) emitCurrent('change');
    removeOpenListeners();
    closing.anchor?.setAttribute?.('aria-expanded', 'false');
    if (dom) dom.root.hidden = true;
    active = null;
    closing.onClose?.();
  }

  function syncOpenColorPicker(anchor, value) {
    if (!active || active.anchor !== anchor) return;
    const normalized = normalizeHex(value);
    if (!normalized || normalized === active.hex) return;
    setStateFromHex(normalized, { preserveHue: false });
    renderPicker();
  }

  function isPickerOpenFor(anchor) {
    return Boolean(active && active.anchor === anchor && dom && !dom.root.hidden);
  }

  async function startEyedropper() {
    if (!active) return;
    const Ctor = typeof window !== 'undefined' ? window.EyeDropper : null;
    if (typeof Ctor === 'function') {
      try {
        const result = await new Ctor().open();
        if (result?.sRGBHex) applyPickedColor(result.sRGBHex);
        return;
      } catch (error) {
        if (error?.name === 'AbortError') return;
      }
    }
    startFallbackEyedropper();
  }

  function parseCssRgb(value) {
    const match = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,/\s]+([\d.]+%?))?\s*\)$/i
      .exec(String(value || '').trim());
    if (!match) return null;
    let alpha = 1;
    if (match[4] != null) {
      alpha = match[4].endsWith('%') ? Number(match[4].slice(0, -1)) / 100 : Number(match[4]);
    }
    return {
      r: clamp(Math.round(Number(match[1]) || 0), 0, 255),
      g: clamp(Math.round(Number(match[2]) || 0), 0, 255),
      b: clamp(Math.round(Number(match[3]) || 0), 0, 255),
      a: Number.isFinite(alpha) ? clamp(alpha, 0, 1) : 1,
    };
  }

  function sampleColorAtPoint(clientX, clientY) {
    const elements = document.elementsFromPoint?.(clientX, clientY) || [];
    for (const element of elements) {
      if (element.closest?.('.sp-color-eyedropper-hint')) continue;
      if (element instanceof HTMLCanvasElement) {
        const rect = element.getBoundingClientRect();
        if (!rect.width || !rect.height || !element.width || !element.height) continue;
        try {
          const probe = document.createElement('canvas');
          probe.width = 1;
          probe.height = 1;
          const context = probe.getContext('2d', { willReadFrequently: true });
          const sx = clamp(Math.floor(((clientX - rect.left) / rect.width) * element.width), 0, element.width - 1);
          const sy = clamp(Math.floor(((clientY - rect.top) / rect.height) * element.height), 0, element.height - 1);
          context.drawImage(element, sx, sy, 1, 1, 0, 0, 1, 1);
          const [r, g, b, a] = context.getImageData(0, 0, 1, 1).data;
          if (a > 16) return rgbToHex({ r, g, b });
        } catch { /* tainted or unreadable canvas: try DOM colours */ }
      }
      const color = parseCssRgb(getComputedStyle(element).backgroundColor);
      if (color && color.a > 0.05) return rgbToHex(color);
    }
    const bodyColor = parseCssRgb(getComputedStyle(document.body).backgroundColor);
    return bodyColor ? rgbToHex(bodyColor) : null;
  }

  function startFallbackEyedropper() {
    if (!active || !dom) return;
    if (fallbackEyedropperCleanup) fallbackEyedropperCleanup();
    dom.root.style.visibility = 'hidden';
    document.body.classList.add('sp-color-eyedropping');
    const hint = document.createElement('div');
    hint.className = 'sp-color-eyedropper-hint';
    hint.textContent = 'Click to sample a colour · Esc to cancel';
    document.body.appendChild(hint);

    const cleanup = () => {
      window.removeEventListener('pointerdown', onPick, true);
      window.removeEventListener('keydown', onCancel, true);
      document.body.classList.remove('sp-color-eyedropping');
      hint.remove();
      if (dom) dom.root.style.visibility = '';
      fallbackEyedropperCleanup = null;
    };
    const onPick = (event) => {
      event.preventDefault();
      event.stopPropagation();
      const sampled = sampleColorAtPoint(event.clientX, event.clientY);
      cleanup();
      if (!active) return;
      if (sampled) applyPickedColor(sampled);
      dom?.root.focus({ preventScroll: true });
    };
    const onCancel = (event) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      cleanup();
      dom?.root.focus({ preventScroll: true });
    };
    fallbackEyedropperCleanup = cleanup;
    window.addEventListener('pointerdown', onPick, true);
    window.addEventListener('keydown', onCancel, true);
  }

  function enhanceColorInput(input, options = {}) {
    if (!(input instanceof HTMLInputElement)) return null;
    if (controllers.has(input)) return controllers.get(input);
    if (input.dataset.spColorEnhanced === 'true') return null;
    input.dataset.spColorEnhanced = 'true';

    let variant = options.variant || input.dataset.colorVariant || '';
    if (!variant) {
      const width = input.getBoundingClientRect?.().width || 0;
      variant = width > 0 && width <= 48 ? 'compact' : 'bar';
    }
    input.dataset.colorVariant = variant;

    const field = document.createElement('span');
    field.className = 'sp-color-field';
    field.dataset.variant = variant;
    field.dataset.spColorField = '';
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'sp-color-trigger';
    button.setAttribute('aria-haspopup', 'dialog');
    button.setAttribute('aria-expanded', 'false');
    button.innerHTML = variant === 'bar'
      ? '<span class="sp-color-chip"></span><span class="sp-color-trigger-hex"></span>'
      : '<span class="sp-color-chip"></span>';
    const chip = button.querySelector('.sp-color-chip');
    const hexLabel = button.querySelector('.sp-color-trigger-hex');

    input.classList.add('sp-color-source');
    input.parentNode?.insertBefore(field, input);
    field.append(button, input);

    const sync = () => {
      const hex = normalizeHex(readInput(input)) || '#000000';
      const labelText = input.getAttribute('aria-label') || input.title || 'Choose color';
      chip.style.background = hex;
      if (hexLabel) hexLabel.textContent = hex;
      field.dataset.color = hex;
      button.setAttribute('aria-label', `${labelText} (${hex})`);
      button.title = `${input.title || labelText} (${hex})`;
      field.hidden = Boolean(input.hidden);
      button.disabled = Boolean(input.disabled);
      if (active?.input === input && !active.dragging) syncOpenColorPicker(button, hex);
    };

    const controller = {
      input,
      field,
      button,
      sync,
      open: () => {
        if (input.disabled) return;
        openColorPicker(button, {
          input,
          controller,
          value: normalizeHex(readInput(input)) || '#ffffff',
          variant,
          onClose: () => sync(),
        });
      },
      close: () => closeColorPicker(button),
      destroy: () => {
        closeColorPicker(button);
        attributeObserver.disconnect();
        field.replaceWith(input);
        input.classList.remove('sp-color-source');
        delete input.value;
        delete input.dataset.spColorEnhanced;
        controllers.delete(input);
      },
    };
    controllers.set(input, controller);

    try {
      Object.defineProperty(input, 'value', {
        configurable: true,
        enumerable: nativeValue.enumerable,
        get() { return nativeValue.get.call(this); },
        set(next) {
          nativeValue.set.call(this, next);
          sync();
        },
      });
    } catch { /* if shadowing fails, event sync below still covers UI edits */ }

    button.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (input.disabled || !button.getClientRects().length) return;
      if (isPickerOpenFor(button)) closeColorPicker(button);
      else controller.open();
    });
    input.addEventListener('input', sync);
    input.addEventListener('change', sync);
    const attributeObserver = new MutationObserver(sync);
    attributeObserver.observe(input, {
      attributes: true,
      attributeFilter: ['hidden', 'disabled', 'title', 'aria-label'],
    });
    sync();
    return controller;
  }

  function enhanceColorInputs(root = document) {
    const inputs = [];
    if (root instanceof HTMLInputElement && root.type === 'color') inputs.push(root);
    if (root?.querySelectorAll) inputs.push(...root.querySelectorAll('input[type="color"]:not([data-sp-color-enhanced="true"])'));
    for (const input of inputs) enhanceColorInput(input);
    return inputs.length;
  }

  function installColorPickers(root = document) {
    enhanceColorInputs(root);
    if (observer || typeof MutationObserver === 'undefined') return;
    observer = new MutationObserver((mutations) => {
      for (const mutation of mutations) {
        for (const node of mutation.addedNodes) {
          if (!(node instanceof Element)) continue;
          if (node.matches?.('input[type="color"]')) enhanceColorInput(node);
          enhanceColorInputs(node);
        }
      }
    });
    const target = document.body || root;
    if (target) observer.observe(target, { childList: true, subtree: true });
  }

  return {
    normalizeHex,
    hexToRgb,
    rgbToHex,
    rgbToHsv,
    hsvToRgb,
    rgbToHsl,
    hslToRgb,
    enhanceColorInput,
    enhanceColorInputs,
    installColorPickers,
    openColorPicker,
    closeColorPicker,
    syncOpenColorPicker,
    isPickerOpenFor,
    sampleColorAtPoint,
    getMode: () => mode,
    setMode,
  };
}

const localApi = createColorPickerApi();
const sharedApi = (typeof globalThis !== 'undefined' && globalThis.__setpieceColorPickerApi)
  || localApi;
if (typeof globalThis !== 'undefined') globalThis.__setpieceColorPickerApi = sharedApi;

export const {
  enhanceColorInput,
  enhanceColorInputs,
  installColorPickers,
  openColorPicker,
  closeColorPicker,
  syncOpenColorPicker,
  isPickerOpenFor,
  sampleColorAtPoint,
  getMode,
  setMode,
} = sharedApi;
