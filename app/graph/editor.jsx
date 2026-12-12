import { NodeEditor, ClassicPreset } from 'rete';
import { AreaPlugin, AreaExtensions, Drag, Zoom } from 'rete-area-plugin';
import { ConnectionPlugin, Presets as ConnectionPresets } from 'rete-connection-plugin';
import { ReactPlugin, Presets as ReactPresets } from 'rete-react-plugin';
import { createRoot } from 'react-dom/client';
import { createPortal } from 'react-dom';
import { useEffect, useRef, useState } from 'react';
import {
  hexToRgb,
  hsvToRgb,
  rgbToHex,
  rgbToHsv,
} from './material.js';
import { buildGraph, renderGraphPreview } from './evaluate.js';
import { createWaterRenderer, waterParamsFromControls } from './water.js';
import { compileGraphShader, compileHeightExpression, createGraphRenderer } from './compile-glsl.js';
import { GRAPH_TEMPLATES } from './templates.js';

// Screenshot/export automation renders the graph preview on demand; it must
// not keep a 20 fps water animation alive while Puppeteer is trying to capture
// the scene or evaluate a measurement.
const HEADLESS_RENDER = typeof navigator !== 'undefined'
  && (navigator.webdriver === true || window.__SETPIECE_HEADLESS__ === true);

class NoDoubleClickZoom extends Zoom {
  constructor() {
    super(0.1);
    this.dblclick = (event) => event.preventDefault();
  }
}

class ColorControl extends ClassicPreset.Control {
  constructor(value = '#ffffff', label = null) {
    super();
    this.value = value;
    this.label = label;
  }

  setValue(value) {
    this.value = value;
  }
}

class ChoiceControl extends ClassicPreset.Control {
  constructor(value, options) {
    super();
    this.value = value;
    this.options = options;
  }

  setValue(value) {
    this.value = value;
  }
}

const sockets = {
  vec2: new ClassicPreset.Socket('vec2'),
  float: new ClassicPreset.Socket('float'),
  color: new ClassicPreset.Socket('color'),
  vector: new ClassicPreset.Socket('vector'),
};

const AXES = ['x', 'y', 'z', 'w'];

const MODE_ICONS = {
  vector: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M2 8h10M9 5l3 3-3 3"/></svg>',
  components: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M3 4h10M3 8h10M3 12h10"/></svg>',
};

const MODE_DEFAULTS = {
  uv: { output: 'vector' },
  noise: { input: 'vector', output: 'vector' },
  combine: { input: 'components', output: 'vector' },
  split: { input: 'vector', output: 'components' },
  vectorColor: { input: 'vector' },
};

function axisInput(node, key, index) {
  const input = new ClassicPreset.Input(sockets.float, key.toUpperCase());
  input.index = index;
  node.addInput(key, input);
}

function axisOutput(node, key, index) {
  const output = new ClassicPreset.Output(sockets.float, key.toUpperCase());
  output.index = index;
  node.addOutput(key, output);
}

function vectorInput(node, index = 0) {
  const input = new ClassicPreset.Input(sockets.vector, 'Vector');
  input.index = index;
  node.addInput('vector', input);
}

function vectorOutput(node, index = 9) {
  const output = new ClassicPreset.Output(sockets.vector, 'Vector');
  output.index = index;
  node.addOutput('vector', output);
}

function rebuildNodeInputs(node) {
  for (const key of ['vector', ...AXES]) if (node.hasInput(key)) node.removeInput(key);
  if (node.kind === 'uv') return;
  const modes = node.modes || {};
  const dimensions = Math.max(1, Math.min(4, Math.round(Number(node.dimensions) || 2)));
  if (node.kind === 'noise') {
    if (modes.input === 'vector') vectorInput(node, 0);
    else AXES.slice(0, dimensions).forEach((axis, index) => axisInput(node, axis, index));
  } else if (node.kind === 'combine' || node.kind === 'split') {
    if (modes.input === 'vector') vectorInput(node, 0);
    else AXES.forEach((axis, index) => axisInput(node, axis, index));
  } else if (node.kind === 'vectorColor') {
    if (modes.input === 'vector') vectorInput(node, 0);
    else ['x', 'y', 'z'].forEach((axis, index) => axisInput(node, axis, index));
  }
}

function rebuildNodeOutputs(node) {
  for (const key of ['vector', ...AXES, 'color']) if (node.hasOutput(key)) node.removeOutput(key);
  const modes = node.modes || {};
  const dimensions = Math.max(1, Math.min(4, Math.round(Number(node.dimensions) || 2)));
  if (node.kind === 'uv') {
    if (modes.output === 'vector') vectorOutput(node, 0);
    else {
      axisOutput(node, 'x', 0);
      axisOutput(node, 'y', 1);
    }
  } else if (node.kind === 'noise') {
    if (modes.output === 'vector') vectorOutput(node, 9);
    else AXES.slice(0, dimensions).forEach((axis, index) => axisOutput(node, axis, index));
  } else if (node.kind === 'combine' || node.kind === 'split') {
    if (modes.output === 'vector') vectorOutput(node, 0);
    else AXES.forEach((axis, index) => axisOutput(node, axis, index));
  } else if (node.kind === 'vectorColor') {
    node.addOutput('color', new ClassicPreset.Output(sockets.color, 'Color'));
  }
}

function applyNodePorts(node) {
  rebuildNodeInputs(node);
  rebuildNodeOutputs(node);
}

const NODE_DEFS = [
  { type: 'uv', label: 'Texture coordinates', group: 'Input' },
  { type: 'time', label: 'Time', group: 'Input' },
  { type: 'value', label: 'Value', group: 'Input' },
  { type: 'property', label: 'Object property', group: 'Input' },
  { type: 'color', label: 'Color', group: 'Input' },
  { type: 'noise', label: 'Perlin noise', group: 'Pattern' },
  { type: 'voronoi', label: 'Voronoi', group: 'Pattern' },
  { type: 'voronoiEdges', label: 'Voronoi edges', group: 'Pattern' },
  { type: 'checker', label: 'Checker', group: 'Pattern' },
  { type: 'wave', label: 'Surface wave', group: 'Pattern' },
  { type: 'gradient', label: 'Linear gradient', group: 'Pattern' },
  { type: 'math', label: 'Math', group: 'Math' },
  { type: 'maprange', label: 'Map range', group: 'Math' },
  { type: 'mixFloat', label: 'Mix value', group: 'Math' },
  { type: 'ramp', label: 'Color ramp', group: 'Color' },
  { type: 'mixColor', label: 'Mix color', group: 'Color' },
  { type: 'brightness', label: 'Brightness / contrast', group: 'Color' },
  { type: 'hueSat', label: 'Hue / saturation', group: 'Color' },
  { type: 'invert', label: 'Invert', group: 'Color' },
  { type: 'combine', label: 'Combine vector', group: 'Vector' },
  { type: 'split', label: 'Split vector', group: 'Vector' },
  { type: 'vectorColor', label: 'Vector to color', group: 'Vector' },
  { type: 'water', label: 'Water surface', group: 'Water' },
  { type: 'output', label: 'Material output', group: 'Output' },
];
const NODE_LABELS = Object.fromEntries(NODE_DEFS.map((entry) => [entry.type, entry.label]));

function numberControl(node, key, initial, label = null, options = {}) {
  const control = new ClassicPreset.InputControl('number', { initial });
  if (label) control.label = label;
  if (options.step != null) control.step = options.step;
  if (options.min != null) control.min = options.min;
  if (options.max != null) control.max = options.max;
  if (options.help) control.help = options.help;
  node.addControl(key, control);
}


function createNode(type) {
  const node = new ClassicPreset.Node(NODE_LABELS[type]);
  node.kind = type;
  if (type === 'uv') {
    // Ports are generated from the requested representation.
  } else if (type === 'time') {
    node.addOutput('value', new ClassicPreset.Output(sockets.float, 'Time'));
  } else if (type === 'value') {
    numberControl(node, 'value', 0.5);
    node.addOutput('value', new ClassicPreset.Output(sockets.float, 'Value'));
  } else if (type === 'property') {
    const name = new ClassicPreset.InputControl('text', { initial: 'Water opacity' });
    name.label = 'Property';
    node.addControl('name', name);
    numberControl(node, 'value', 0.6, 'Value');
    node.addOutput('value', new ClassicPreset.Output(sockets.float, 'Value'));
  } else if (type === 'color') {
    node.addControl('color', new ColorControl('#8fb7ff', 'Color'));
    node.addOutput('color', new ClassicPreset.Output(sockets.color, 'Color'));
  } else if (type === 'noise') {
    numberControl(node, 'scale', 6, 'Scale', {
      min: 0.01, step: 0.1, help: 'Spatial frequency: higher values make smaller noise features.',
    });
    numberControl(node, 'detail', 4, 'Detail', {
      min: 1, max: 8, step: 1, help: 'Number of octaves: higher values add finer layers of detail.',
    });
    numberControl(node, 'dimensions', 2, 'Dimensions', {
      min: 1, max: 4, step: 1, help: 'Number of coordinate inputs and noise output channels (1-4).',
    });
    node.dimensions = 2;
  } else if (type === 'voronoi') {
    node.addInput('uv', new ClassicPreset.Input(sockets.vector, 'UV'));
    numberControl(node, 'scale', 6);
    node.addOutput('value', new ClassicPreset.Output(sockets.float, 'Value'));
  } else if (type === 'voronoiEdges') {
    node.addInput('uv', new ClassicPreset.Input(sockets.vector, 'UV'));
    node.addInput('scale', new ClassicPreset.Input(sockets.float, 'Scale'));
    node.addInput('speed', new ClassicPreset.Input(sockets.float, 'Speed'));
    numberControl(node, 'scale', 8, 'Scale');
    numberControl(node, 'warp', 0.28, 'Warp', { min: 0, max: 1, step: 0.01 });
    numberControl(node, 'phase', 0, 'Phase', { step: 0.1 });
    numberControl(node, 'speed', 1, 'Motion', { step: 0.05 });
    numberControl(node, 'driftX', 0, 'Drift X', { step: 0.001 });
    numberControl(node, 'driftY', 0, 'Drift Y', { step: 0.001 });
    node.addOutput('value', new ClassicPreset.Output(sockets.float, 'Edge'));
  } else if (type === 'wave') {
    node.addInput('vector', new ClassicPreset.Input(sockets.vector, 'UV / time'));
    node.addInput('scale', new ClassicPreset.Input(sockets.float, 'Scale'));
    node.addInput('speed', new ClassicPreset.Input(sockets.float, 'Speed'));
    numberControl(node, 'scale', 3.5, 'Scale', { min: 0.01, step: 0.1 });
    numberControl(node, 'speed', 0.45, 'Speed', { step: 0.05 });
    numberControl(node, 'amplitude', 0.8, 'Amplitude', { min: 0, max: 1, step: 0.01 });
    node.addOutput('value', new ClassicPreset.Output(sockets.float, 'Height'));
  } else if (type === 'checker') {
    node.addInput('uv', new ClassicPreset.Input(sockets.vector, 'UV'));
    numberControl(node, 'scale', 8);
    node.addOutput('value', new ClassicPreset.Output(sockets.float, 'Value'));
  } else if (type === 'gradient') {
    node.addInput('uv', new ClassicPreset.Input(sockets.vector, 'UV'));
    numberControl(node, 'angle', 0);
    node.addOutput('value', new ClassicPreset.Output(sockets.float, 'Value'));
  } else if (type === 'math') {
    node.addInput('a', new ClassicPreset.Input(sockets.float, 'A'));
    node.addInput('b', new ClassicPreset.Input(sockets.float, 'B'));
    numberControl(node, 'a', 0);
    numberControl(node, 'b', 0);
    node.addControl('op', new ChoiceControl('add', ['add', 'multiply', 'subtract', 'min', 'max']));
    node.addOutput('value', new ClassicPreset.Output(sockets.float, 'Value'));
  } else if (type === 'maprange') {
    node.addInput('value', new ClassicPreset.Input(sockets.float, 'Value'));
    numberControl(node, 'inMin', 0);
    numberControl(node, 'inMax', 1);
    numberControl(node, 'outMin', 0);
    numberControl(node, 'outMax', 1);
    node.addOutput('value', new ClassicPreset.Output(sockets.float, 'Value'));
  } else if (type === 'mixFloat') {
    node.addInput('a', new ClassicPreset.Input(sockets.float, 'A'));
    node.addInput('b', new ClassicPreset.Input(sockets.float, 'B'));
    node.addInput('factor', new ClassicPreset.Input(sockets.float, 'Factor'));
    numberControl(node, 'factor', 0.5);
    node.addOutput('value', new ClassicPreset.Output(sockets.float, 'Value'));
  } else if (type === 'ramp') {
    node.addInput('value', new ClassicPreset.Input(sockets.float, 'Value'));
    node.addControl('dark', new ColorControl('#12233f', 'Dark'));
    node.addControl('light', new ColorControl('#9fc7ff', 'Light'));
    node.addOutput('color', new ClassicPreset.Output(sockets.color, 'Color'));
  } else if (type === 'mixColor') {
    node.addInput('a', new ClassicPreset.Input(sockets.color, 'A'));
    node.addInput('b', new ClassicPreset.Input(sockets.color, 'B'));
    node.addInput('factor', new ClassicPreset.Input(sockets.float, 'Factor'));
    numberControl(node, 'factor', 0.5);
    node.addOutput('color', new ClassicPreset.Output(sockets.color, 'Color'));
  } else if (type === 'brightness') {
    node.addInput('color', new ClassicPreset.Input(sockets.color, 'Color'));
    numberControl(node, 'amount', 1);
    numberControl(node, 'contrast', 1);
    node.addOutput('color', new ClassicPreset.Output(sockets.color, 'Color'));
  } else if (type === 'hueSat') {
    node.addInput('color', new ClassicPreset.Input(sockets.color, 'Color'));
    numberControl(node, 'hue', 0);
    numberControl(node, 'saturation', 1);
    numberControl(node, 'value', 1);
    node.addOutput('color', new ClassicPreset.Output(sockets.color, 'Color'));
  } else if (type === 'invert') {
    node.addInput('color', new ClassicPreset.Input(sockets.color, 'Color'));
    node.addOutput('color', new ClassicPreset.Output(sockets.color, 'Color'));
  } else if (type === 'combine') {
    node.modes = { ...MODE_DEFAULTS.combine };
  } else if (type === 'split') {
    node.modes = { ...MODE_DEFAULTS.split };
  } else if (type === 'vectorColor') {
    node.modes = { ...MODE_DEFAULTS.vectorColor };
  } else if (type === 'water') {
    node.addInput('uv', new ClassicPreset.Input(sockets.vector, 'UV'));
    node.addInput('time', new ClassicPreset.Input(sockets.float, 'Time'));
    node.addControl('waterColor', new ColorControl('0093ff'));
    node.addControl('lightFoam', new ColorControl('#ffffff'));
    node.addControl('darkFoam', new ColorControl('00368c'));
    numberControl(node, 'foamDistance', 1.5, 'Foam', { min: 0, step: 0.1 });
    numberControl(node, 'flowSpeed', 0.01, 'Flow speed', { step: 0.001 });
    numberControl(node, 'choppiness', 0.01, 'Choppiness', { step: 0.001 });
    numberControl(node, 'size', 2, 'Size', { min: 0.01, step: 0.1 });
    node.addOutput('color', new ClassicPreset.Output(sockets.color, 'Color'));
  } else if (type === 'output') {
    node.addInput('color', new ClassicPreset.Input(sockets.color, 'Color'));
    node.addInput('alpha', new ClassicPreset.Input(sockets.float, 'Alpha'));
    node.addInput('height', new ClassicPreset.Input(sockets.float, 'Height'));
  }
  if (MODE_DEFAULTS[type]) {
    node.modes = { ...MODE_DEFAULTS[type], ...(node.modes || {}) };
    applyNodePorts(node);
  }
  return node;
}

function applyControlData(node, controls = {}) {
  for (const [key, data] of Object.entries(controls)) {
    const control = node.controls?.[key];
    if (!control || !data) continue;
    if (data.value != null && typeof control.setValue === 'function') control.setValue(data.value);
    if (control instanceof ChoiceControl && Array.isArray(data.options)) control.options = data.options;
  }
}

function serializeControl(control) {
  if (control instanceof ColorControl) return { type: 'color', value: control.value };
  if (control instanceof ChoiceControl) return {
    type: 'choice',
    value: control.value,
    options: control.options.slice(),
  };
  if (control?.type) return { type: control.type, value: control.value };
  return null;
}

function normalizeHex(value) {
  const match = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(value || '').trim());
  if (!match) return null;
  let digits = match[1];
  if (digits.length === 3) digits = digits.split('').map((part) => part + part).join('');
  return `#${digits.toLowerCase()}`;
}

function ColorControlView({ data }) {
  const initial = normalizeHex(data.value) || '#ffffff';
  const [value, setValue] = useState(initial);
  const [draft, setDraft] = useState(initial);
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState({ left: 0, top: 0 });
  const [hsv, setHsv] = useState(() => rgbToHsv(hexToRgb(initial)));
  const swatchRef = useRef(null);
  const popoverRef = useRef(null);

  useEffect(() => {
    const next = normalizeHex(data.value) || '#ffffff';
    setValue(next);
    setDraft(next);
    setHsv(rgbToHsv(hexToRgb(next)));
  }, [data.value]);

  useEffect(() => {
    if (!open) return undefined;
    const close = (event) => {
      if (popoverRef.current?.contains(event.target)) return;
      if (swatchRef.current?.contains(event.target)) return;
      setOpen(false);
    };
    const key = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
      }
    };
    document.addEventListener('pointerdown', close, true);
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('pointerdown', close, true);
      document.removeEventListener('keydown', key);
    };
  }, [open]);

  const publish = (hex, nextHsv) => {
    const next = normalizeHex(hex);
    if (!next) return;
    setValue(next);
    setDraft(next);
    setHsv(nextHsv || rgbToHsv(hexToRgb(next)));
    data.setValue(next);
    document.dispatchEvent(new CustomEvent('setpiece-graph-change'));
  };

  const updateFromHex = (text) => {
    setDraft(text);
    const next = normalizeHex(text);
    if (next) publish(next);
  };

  const openPicker = () => {
    const rect = swatchRef.current.getBoundingClientRect();
    const node = swatchRef.current.closest('[data-testid="node"]');
    const nodeRect = node?.getBoundingClientRect() || rect;
    const width = 204;
    const height = 210;
    const gap = 8;
    let left = nodeRect.right + gap;
    let top = nodeRect.top + (nodeRect.height - height) / 2;
    if (left + width > window.innerWidth - gap) {
      left = nodeRect.left - width - gap;
    }
    if (left < gap) {
      left = Math.max(gap, Math.min(window.innerWidth - width - gap, nodeRect.left + (nodeRect.width - width) / 2));
      top = nodeRect.bottom + gap;
      if (top + height > window.innerHeight - gap) top = nodeRect.top - height - gap;
    }
    top = Math.max(gap, Math.min(window.innerHeight - height - gap, top));
    setPosition({ left, top });
    setOpen((current) => !current);
  };

  const pickSaturationValue = (event) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const s = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
    const v = 1 - Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height));
    const next = hsvToRgb(hsv.h, s, v);
    publish(rgbToHex(next), { ...hsv, s, v });
  };

  const setHue = (event) => {
    const h = Number(event.target.value);
    const next = hsvToRgb(h, hsv.s, hsv.v);
    publish(rgbToHex(next), { ...hsv, h });
  };

  return (
    <>
      <div className="color-control">
        {data.label ? <span className="control-label">{data.label}</span> : null}
        <button
          ref={swatchRef}
          type="button"
          className="color-swatch"
          style={{ background: value }}
          aria-label="Edit color"
          onClick={openPicker}
        />
        <input
          className="color-hex"
          value={draft}
          spellCheck={false}
          aria-label="Color hex"
          onChange={(event) => updateFromHex(event.target.value)}
          onBlur={() => {
            if (!normalizeHex(draft)) setDraft(value);
            else publish(draft);
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') event.currentTarget.blur();
          }}
        />
      </div>
      {open && createPortal(
        <div
          ref={popoverRef}
          className="color-popover"
          style={{ left: position.left, top: position.top }}
          onPointerDown={(event) => event.stopPropagation()}
        >
          <div
            className="color-sv"
            style={{ '--hue': `${hsv.h}` }}
            onPointerDown={(event) => {
              event.currentTarget.setPointerCapture(event.pointerId);
              pickSaturationValue(event);
            }}
            onPointerMove={(event) => {
              if (event.currentTarget.hasPointerCapture(event.pointerId)) pickSaturationValue(event);
            }}
            onPointerUp={(event) => event.currentTarget.releasePointerCapture(event.pointerId)}
          >
            <span className="color-sv-white" />
            <span className="color-sv-black" />
            <span
              className="color-sv-knob"
              style={{ left: `${hsv.s * 100}%`, top: `${(1 - hsv.v) * 100}%` }}
            />
          </div>
          <input
            className="color-hue"
            type="range"
            min="0"
            max="360"
            value={Math.round(hsv.h)}
            aria-label="Hue"
            onChange={setHue}
          />
          <div className="color-popover-row">
            <span className="color-popover-preview" style={{ background: value }} />
            <input
              className="color-popover-hex"
              value={draft}
              spellCheck={false}
              aria-label="Hex color"
              onChange={(event) => updateFromHex(event.target.value)}
              onBlur={() => {
                if (!normalizeHex(draft)) setDraft(value);
                else publish(draft);
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') event.currentTarget.blur();
              }}
            />
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}

function NumberControlView({ data }) {
  const [text, setText] = useState(String(data.value ?? 0));
  useEffect(() => {
    setText(String(data.value ?? 0));
  }, [data.value]);
  return (
    <label className="number-control">
      <span title={data.help || undefined}>{data.label}</span>
      <input
        type="number"
        value={text}
        min={data.min}
        max={data.max}
        step={data.step ?? 1}
        onChange={(event) => {
          const next = event.target.value;
          setText(next);
          const numeric = Number(next);
          if (next.trim() !== '' && Number.isFinite(numeric)) data.setValue(numeric);
        }}
        onBlur={() => {
          if (!Number.isFinite(Number(text)) || text.trim() === '') {
            setText(String(data.value ?? 0));
          }
        }}
      />
    </label>
  );
}

function ChoiceControlView({ data }) {
  const [value, setValue] = useState(data.value);
  return (
    <select
      className="choice-control"
      value={value}
      aria-label="Operation"
      onChange={(event) => {
        const next = event.target.value;
        setValue(next);
        data.setValue(next);
        document.dispatchEvent(new CustomEvent('setpiece-graph-change'));
      }}
    >
      {data.options.map((option) => <option key={option} value={option}>{option}</option>)}
    </select>
  );
}

function buildInitialGraph() {
  return { output: createNode('output') };
}

function makeButton(label) {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = label;
  return button;
}

export async function mountGraph(container, options = {}) {
  container.innerHTML = '';
  container.classList.add('graph-area');
  container.tabIndex = 0;

  const editor = new NodeEditor();
  const area = new AreaPlugin(container);
  const connection = new ConnectionPlugin();
  const render = new ReactPlugin({ createRoot });
  const selector = AreaExtensions.selector();
  const selectable = AreaExtensions.selectableNodes(area, selector, {
    accumulating: AreaExtensions.accumulateOnCtrl(),
  });

  connection.addPreset(ConnectionPresets.classic.setup());
  render.addPreset(ReactPresets.classic.setup({
    customize: {
      control: (context) => {
        if (context.payload instanceof ColorControl) return ColorControlView;
        if (context.payload?.type === 'number' && context.payload?.label) return NumberControlView;
        if (context.payload instanceof ChoiceControl) return ChoiceControlView;
        return ReactPresets.classic.Control;
      },
    },
  }));

  editor.use(area);
  area.area.setZoomHandler(new NoDoubleClickZoom());
  area.area.setDragHandler(new Drag({
    down: (event) => event.pointerType !== 'mouse' || event.button === 0 || event.button === 2,
    move: () => true,
  }));
  container.addEventListener('contextmenu', (event) => event.preventDefault());
  area.use(connection);
  area.use(render);

  const nodes = buildInitialGraph();
  const positions = {
    output: { x: 330, y: 84 },
  };

  for (const [key, node] of Object.entries(nodes)) {
    await editor.addNode(node);
    await area.translate(node.id, positions[key]);
  }

  const graphView = container.closest('.graph-view');
  const workbench = container.closest('.workbench');
  const head = graphView?.querySelector('.graph-head');
  const preview = document.createElement('canvas');
  preview.className = 'graph-preview';
  preview.width = 320;
  preview.height = 320;
  preview.setAttribute('aria-label', 'Material preview');
  const waterRenderer = createWaterRenderer();
  const graphRenderer = createGraphRenderer();
  // The scene editor sets this from the object's projected size. It overrides
  // the graph's Resolution property so the texture is neither a fixed 256 nor
  // manually managed, and export can request a larger one than the viewport.
  let targetResolution = 0;

  const actions = document.createElement('div');
  actions.className = 'graph-actions';
  const addButton = makeButton('+ Node');
  const deleteButton = makeButton('Delete');
  deleteButton.disabled = true;
  const templatesButton = makeButton('Templates');
  const fullscreenButton = makeButton('Fullscreen');
  actions.append(addButton, deleteButton, templatesButton, fullscreenButton);

  const setFullscreen = (value) => {
    const next = Boolean(value);
    workbench?.classList.toggle('graph-fullscreen', next);
    graphView?.classList.toggle('fullscreen', next);
    fullscreenButton.textContent = next ? 'Exit fullscreen' : 'Fullscreen';
    document.dispatchEvent(new CustomEvent('setpiece-graph-fullscreen', { detail: { fullscreen: next } }));
    fullscreenButton.setAttribute('aria-pressed', String(next));
    fullscreenButton.title = next ? 'Exit fullscreen' : 'Fullscreen graph editor';
    requestAnimationFrame(() => window.dispatchEvent(new Event('resize')));
  };

  const templateMenu = document.createElement('div');
  templateMenu.className = 'node-menu template-menu';
  templateMenu.hidden = true;
  for (const template of GRAPH_TEMPLATES) {
    const item = makeButton(template.name);
    item.title = template.description;
    item.addEventListener('click', async () => {
      templateMenu.hidden = true;
      await load(template.graph, { fit: true });
      markGraphTouched();
      refresh();
    });
    templateMenu.appendChild(item);
  }

  const menu = document.createElement('div');
  menu.className = 'node-menu';
  menu.hidden = true;
  let currentGroup = null;
  for (const entry of NODE_DEFS) {
    if (entry.group !== currentGroup) {
      currentGroup = entry.group;
      const heading = document.createElement('div');
      heading.className = 'node-menu-group';
      heading.textContent = currentGroup;
      menu.appendChild(heading);
    }
    const item = makeButton(entry.label);
    item.addEventListener('click', () => {
      menu.hidden = true;
      addNode(entry.type);
    });
    menu.appendChild(item);
  }

  head?.appendChild(actions);
  head?.appendChild(menu);
  head?.appendChild(templateMenu);
  head?.appendChild(preview);

  let refreshFrame = 0;
  let graphTouched = false;
  // The editor's own dirty flag drives the preview; the scene editor also needs
  // to know when a material graph changed so it can mark the project dirty and
  // autosave. Loads do not dispatch this event.
  function markGraphTouched() {
    graphTouched = true;
    document.dispatchEvent(new CustomEvent('setpiece-graph-changed'));
  }
  let loading = false;
  let refresh;
  const updateDeleteState = () => {
    deleteButton.disabled = !editor.getNodes().some((node) => node.selected);
    for (const [id, view] of area.nodeViews) {
      const element = view.element.querySelector('[data-testid="node"]') || view.element;
      element.dataset.selected = String(Boolean(editor.getNode(id)?.selected));
    }
  };
  const deleteSelected = async () => {
    const selected = editor.getNodes().filter((node) => node.selected);
    const doomed = new Set(selected.map((node) => node.id));
    const connections = editor.getConnections().filter(
      (connection) => doomed.has(connection.source) || doomed.has(connection.target),
    );
    for (const connection of connections) await editor.removeConnection(connection.id);
    for (const node of selected) await editor.removeNode(node.id);
    if (selected.length) await selector.unselectAll();
    markGraphTouched();
    updateDeleteState();
    refresh();
  };
  const addNode = async (type) => {
    const node = createNode(type);
    await editor.addNode(node);
    const rect = container.getBoundingClientRect();
    const transform = area.area.transform;
    const count = editor.getNodes().length;
    const x = (rect.width * 0.5 - transform.x) / transform.k - 90 + (count % 5) * 22;
    const y = (rect.height * 0.45 - transform.y) / transform.k - 40 + (count % 4) * 18;
    bindNoiseNode(node);
    await area.translate(node.id, { x, y });
    await selectable.select(node.id, false);
    decorateNode(node);
    markGraphTouched();
    updateDeleteState();
    refresh();
    return node;
  };

  const outputConnected = () => {
    const output = editor.getNodes().find((node) => node.kind === 'output');
    return Boolean(output && editor.getConnections().some(
      (connection) => connection.target === output.id && connection.targetInput === 'color',
    ));
  };
  const heightConnected = () => {
    const output = editor.getNodes().find((node) => node.kind === 'output');
    return Boolean(output && editor.getConnections().some(
      (connection) => connection.target === output.id && connection.targetInput === 'height',
    ));
  };

  let waterLoop = 0;
  let lastWaterTick = 0;
  let lastFlatPreviewAt = -Infinity;
  let flatGraphRenderer = null;
  const hasWater = () => editor.getNodes().some((node) => node.kind === 'water');
  const hasAnimation = () => editor.getNodes().some((node) => node.kind === 'water' || node.kind === 'time');
  const ensureWaterLoop = () => {
    if (HEADLESS_RENDER) {
      // One preview is produced by renderNow; do not schedule the next frame.
      if (waterLoop) {
        cancelAnimationFrame(waterLoop);
        waterLoop = 0;
      }
      return;
    }
    if (hasAnimation() && !waterLoop) {
      waterLoop = requestAnimationFrame(waterTick);
    } else if (!hasAnimation() && waterLoop) {
      cancelAnimationFrame(waterLoop);
      waterLoop = 0;
    }
  };
  const renderNow = () => {
    if (loading) return;
    const resolutionNode = editor.getNodes().find((node) => (
      node.kind === 'property'
      && String(node.controls?.name?.value || '').toLowerCase() === 'foam resolution'
    ));
    const propertyResolution = Math.max(128, Math.min(4096, Math.round(Number(resolutionNode?.controls?.value?.value) || 256)));
    const resolution = Math.max(64, Math.min(4096, Math.round(targetResolution || propertyResolution)));
    const heightNode = editor.getNodes().find((node) => (
      node.kind === 'property'
      && String(node.controls?.name?.value || '').toLowerCase() === 'wave height'
    ));
    // An explicit 0 is meaningful for both: flat water and fully transparent
    // water must not be replaced by the default. Only a non-numeric value falls
    // back, so `Number(x) || default` is wrong here.
    const rawHeight = Number(heightNode?.controls?.value?.value);
    const waveHeight = Number.isFinite(rawHeight) ? Math.max(0, rawHeight) : 20;
    const opacityNode = editor.getNodes().find((node) => (
      node.kind === 'property'
      && String(node.controls?.name?.value || '').toLowerCase() === 'water opacity'
    ));
    const rawOpacity = Number(opacityNode?.controls?.value?.value);
    const waterOpacity = Number.isFinite(rawOpacity) ? Math.max(0, Math.min(1, rawOpacity)) : 0.6;
    if (preview.width !== resolution) {
      preview.width = resolution;
      preview.height = resolution;
      graphRenderer?.resize?.(resolution, resolution);
      waterRenderer?.resize?.(resolution, resolution);
    }
    const graph = buildGraph(editor);
    const active = outputConnected();
    const time = performance.now() / 1000;
    const water = editor.getNodes().find((node) => node.kind === 'water');
    let rendered = false;
    let previewSurface = null;
    let waterColor = null;
    let flatPreview = null;
    if (active && water && waterRenderer) {
      const waterParams = waterParamsFromControls(water.controls);
      waterColor = waterParams.water;
      const surface = waterRenderer.render(waterParams, time);
      if (surface) {
        const context = preview.getContext('2d');
        context.clearRect(0, 0, preview.width, preview.height);
        if (preview.offsetParent) context.drawImage(surface, 0, 0, preview.width, preview.height);
        previewSurface = surface;
        rendered = true;
      }
    }
    if (active && time * 1000 - lastFlatPreviewAt >= 100) {
      // Render the graph shader at 16x16 for the flat top fallback. The WebGL
      // readback is tiny at this size, unlike copying the 1024 px material
      // surface, and keeps the flat texture animated.
      lastFlatPreviewAt = time * 1000;
      const shader = compileGraphShader(graph);
      if (shader) {
        if (!flatGraphRenderer) flatGraphRenderer = createGraphRenderer();
        flatGraphRenderer.resize(16, 16);
        const surface = flatGraphRenderer.render(shader, time);
        if (surface) {
          flatPreview = document.createElement('canvas');
          flatPreview.width = 16;
          flatPreview.height = 16;
          flatPreview.getContext('2d').drawImage(surface, 0, 0, 16, 16);
        }
      }
    }
    if (active && !rendered && graphRenderer) {
      const shader = compileGraphShader(graph);
      const surface = shader && graphRenderer.render(shader, time);
      if (surface) {
        const context = preview.getContext('2d');
        context.clearRect(0, 0, preview.width, preview.height);
        if (preview.offsetParent) context.drawImage(surface, 0, 0, preview.width, preview.height);
        previewSurface = surface;
        rendered = true;
      }
    }
    if (active && !rendered) renderGraphPreview(graph, preview, { time });
    if (!active) preview.getContext('2d').clearRect(0, 0, preview.width, preview.height);
    if (options.onPreview) {
      const image = previewSurface ? null : preview.getContext('2d').getImageData(0, 0, preview.width, preview.height);
      const heightExpression = active && heightConnected()
        ? compileHeightExpression(graph)
        : null;
      options.onPreview(
        { width: preview.width, height: preview.height, data: image?.data || null, canvas: previewSurface, flatData: flatPreview?.getContext('2d').getImageData(0, 0, 16, 16) || null, heightExpression, waveHeight, waterOpacity, waterColor },
        { initial: !graphTouched, active },
      );
    }
    ensureWaterLoop();
  };

  const setTargetResolution = (size) => {
    const next = Math.max(0, Math.min(4096, Math.round(Number(size) || 0)));
    if (next === targetResolution) return false;
    targetResolution = next;
    renderNow();
    return true;
  };
  let cameraInteracting = false;
  document.addEventListener('setpiece-camera-interacting', (event) => {
    cameraInteracting = Boolean(event.detail?.active);
  });
  const waterTick = (now) => {
    if (loading) {
      waterLoop = requestAnimationFrame(waterTick);
      return;
    }
    if (!hasAnimation()) {
      waterLoop = 0;
      return;
    }
    waterLoop = requestAnimationFrame(waterTick);
    // Camera interaction used to stop graph evaluation entirely, so the water
    // foam froze while the displaced surface moved. Keep it live at a lower
    // cadence instead of pausing it.
    const interval = cameraInteracting ? 200 : 100;
    if (now - lastWaterTick < interval) return;
    lastWaterTick = now;
    renderNow();
  };
  refresh = () => {
    if (refreshFrame) return;
    refreshFrame = requestAnimationFrame(() => {
      refreshFrame = 0;
      renderNow();
    });
  };

  const serialize = () => ({
    version: 1,
    touched: graphTouched,
    nodes: editor.getNodes().map((node) => ({
      id: node.id,
      kind: node.kind,
      label: node.label,
      modes: node.modes ? { ...node.modes } : undefined,
      position: { ...(area.nodeViews.get(node.id)?.position || { x: 0, y: 0 }) },
      controls: Object.fromEntries(
        Object.entries(node.controls || {})
          .map(([key, control]) => [key, serializeControl(control)])
          .filter(([, control]) => control),
      ),
    })),
    connections: editor.getConnections().map((connection) => ({
      source: connection.source,
      sourceOutput: connection.sourceOutput,
      target: connection.target,
      targetInput: connection.targetInput,
    })),
  });

  const fitGraph = async () => {
    const views = [...area.nodeViews.values()];
    if (!views.length) return;
    const bounds = views.reduce((acc, view) => {
      acc.minX = Math.min(acc.minX, view.position.x);
      acc.minY = Math.min(acc.minY, view.position.y);
      acc.maxX = Math.max(acc.maxX, view.position.x + 230);
      acc.maxY = Math.max(acc.maxY, view.position.y + 230);
      return acc;
    }, { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity });
    const rect = container.getBoundingClientRect();
    const zoom = Math.max(0.25, Math.min(0.85,
      (rect.width - 40) / Math.max(1, bounds.maxX - bounds.minX),
      (rect.height - 40) / Math.max(1, bounds.maxY - bounds.minY),
    ));
    await area.area.zoom(zoom);
    await area.area.translate(20 - bounds.minX * zoom, 20 - bounds.minY * zoom);
  };

  const load = async (doc = {}, { fit = false } = {}) => {
    loading = true;
    try {
      await editor.clear();
      const idMap = new Map();
      for (const entry of doc.nodes || []) {
        if (!NODE_LABELS[entry.kind]) continue;
        const node = createNode(entry.kind);
        if (entry.label) node.label = entry.label;
        applyControlData(node, entry.controls);
        if (MODE_DEFAULTS[entry.kind]) {
          node.modes = { ...MODE_DEFAULTS[entry.kind], ...(entry.modes || {}) };
          if (node.kind === 'noise') node.dimensions = node.controls.dimensions.value;
          applyNodePorts(node);
        }
        bindNoiseNode(node);
        await editor.addNode(node);
        await area.translate(node.id, entry.position || { x: 0, y: 0 });
        decorateNode(node);
        idMap.set(entry.id, node.id);
      }
      for (const connection of doc.connections || []) {
        const source = idMap.get(connection.source);
        const target = idMap.get(connection.target);
        if (!source || !target) continue;
        await editor.addConnection(new ClassicPreset.Connection(
          editor.getNode(source), connection.sourceOutput,
          editor.getNode(target), connection.targetInput,
        ));
      }
    } finally {
      loading = false;
    }
    graphTouched = Boolean(doc.touched);
    updateDeleteState();
    refresh();
    document.dispatchEvent(new CustomEvent('setpiece-graph-loaded'));
    if (fit) await fitGraph();
  };

  const updateNoiseDimensions = async (node, value) => {
    const dimensions = Math.max(1, Math.min(4, Math.round(Number(value) || 2)));
    const control = node.controls?.dimensions;
    const current = node.dimensions || 2;
    if (control && control.value !== dimensions) control.value = dimensions;
    if (dimensions === current) {
      await area.update('node', node.id);
      return;
    }
    const removed = AXES.slice(dimensions);
    const connections = editor.getConnections().filter((connection) => (
      (connection.source === node.id && removed.includes(connection.sourceOutput))
      || (connection.target === node.id && removed.includes(connection.targetInput))
    ));
    for (const connection of connections) await editor.removeConnection(connection.id);
    syncNoiseDimensions(node, dimensions);
    await area.update('node', node.id);
    decorateNode(node);
    markGraphTouched();
    refresh();
  };

  const bindNoiseNode = (node) => {
    if (node.kind !== 'noise' || !node.controls?.dimensions) return;
    node.controls.dimensions.options = {
      ...(node.controls.dimensions.options || {}),
      change: (value) => updateNoiseDimensions(node, value),
    };
  };

  const decorateNode = (node, retry = false) => {
    const view = area.nodeViews.get(node.id);
    const element = view?.element.querySelector('[data-testid="node"]');
    if (!element) {
      if (!retry) requestAnimationFrame(() => decorateNode(node, true));
      return;
    }
    const title = element.querySelector('.title');
    if (!title) return;
    element.classList.add('has-modes');
    title.classList.add('has-modes');
    title.querySelector('.node-mode-toggles')?.remove();
    const modes = node.modes || {};
    if (!modes.input && !modes.output) return;
    let label = title.querySelector('.node-title-text');
    if (!label) {
      label = document.createElement('span');
      label.className = 'node-title-text';
      label.textContent = title.textContent.trim();
      title.textContent = '';
      title.appendChild(label);
    }
    const holder = document.createElement('div');
    holder.className = 'node-mode-toggles';
    for (const side of ['input', 'output']) {
      if (!modes[side]) continue;
      const group = document.createElement('div');
      group.className = 'node-mode-group';
      group.title = side === 'input' ? 'Input sockets' : 'Output sockets';
      for (const mode of ['vector', 'components']) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = `node-mode-btn`;
        button.classList.toggle('active', modes[side] === mode);
        button.innerHTML = MODE_ICONS[mode];
        button.title = mode === 'vector'
          ? `Use vector ${side}`
          : `Use component ${side}s`;
        button.setAttribute('aria-label', button.title);
        button.addEventListener('pointerdown', (event) => event.stopPropagation());
        button.addEventListener('click', (event) => {
          event.stopPropagation();
          changeMode(node, side, mode);
        });
        group.appendChild(button);
      }
      holder.appendChild(group);
    }
    title.appendChild(holder);
  };

  const changeMode = async (node, side, mode) => {
    if (!node.modes?.[side] || node.modes[side] === mode) return;
    const connections = editor.getConnections().filter((connection) => (
      side === 'input' ? connection.target === node.id : connection.source === node.id
    ));
    for (const connection of connections) await editor.removeConnection(connection.id);
    node.modes[side] = mode;
    if (side === 'input') rebuildNodeInputs(node);
    else rebuildNodeOutputs(node);
    await area.update('node', node.id);
    markGraphTouched();
    decorateNode(node);
    refresh();
  };

  editor.addPipe((context) => {
    if (loading) return context;
    if (
      context.type === 'connectioncreated'
      || context.type === 'connectionremoved'
      || context.type === 'nodecreated'
      || context.type === 'noderemoved'
    ) {
      markGraphTouched();
      refresh();
    }
    return context;
  });

  fullscreenButton.addEventListener('click', () => {
    setFullscreen(!workbench?.classList.contains('graph-fullscreen'));
  });
  templatesButton.addEventListener('click', (event) => {
    event.stopPropagation();
    templateMenu.hidden = !templateMenu.hidden;
    menu.hidden = true;
  });
  addButton.addEventListener('click', (event) => {
    event.stopPropagation();
    menu.hidden = !menu.hidden;
    templateMenu.hidden = true;
  });
  deleteButton.addEventListener('click', deleteSelected);
  container.addEventListener('input', () => {
    markGraphTouched();
    refresh();
  });
  container.addEventListener('pointerup', () => setTimeout(updateDeleteState, 0));
  document.addEventListener('setpiece-graph-change', () => {
    markGraphTouched();
    refresh();
  });
  document.addEventListener('pointerdown', (event) => {
    if (!menu.hidden && !menu.contains(event.target) && !addButton.contains(event.target)) {
      menu.hidden = true;
    }
    if (!templateMenu.hidden && !templateMenu.contains(event.target) && !templatesButton.contains(event.target)) {
      templateMenu.hidden = true;
    }
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && workbench?.classList.contains('graph-fullscreen')) {
      if (document.querySelector('.color-popover')) return;
      event.preventDefault();
      event.stopPropagation();
      setFullscreen(false);
      return;
    }
    if (event.key !== 'Delete' && event.key !== 'Backspace') return;
    if (!container.offsetParent) return;
    if (event.target.closest?.('input, textarea, select, .color-popover')) return;
    event.preventDefault();
    deleteSelected();
  });

  refresh();
  await area.area.zoom(0.78);
  const connect = async (source, sourceOutput, target, targetInput) => {
    const sourceNode = editor.getNode(source);
    const targetNode = editor.getNode(target);
    if (!sourceNode || !targetNode) return false;
    await editor.addConnection(new ClassicPreset.Connection(
      sourceNode, sourceOutput, targetNode, targetInput,
    ));
    return true;
  };

  const applyTemplate = async (id) => {
    const template = GRAPH_TEMPLATES.find((entry) => entry.id === id);
    if (!template) return false;
    await load(template.graph, { fit: true });
    markGraphTouched();
    refresh();
    return true;
  };

  const getProperties = () => editor.getNodes()
    .filter((node) => node.kind === 'property')
    .map((node) => ({
      id: node.id,
      name: String(node.controls?.name?.value || node.label || 'Property'),
      value: Number(node.controls?.value?.value ?? 0),
    }));
  const setProperty = async (id, value) => {
    const node = editor.getNode(id);
    if (!node || node.kind !== 'property') return;
    node.controls?.value?.setValue(Number(value));
    await area.update('node', node.id);
    markGraphTouched();
    refresh();
  };

  return {
    editor, area, addNode, deleteSelected, connect, serialize, load,
    applyTemplate, getProperties, setProperty, setTargetResolution,
    exitFullscreen: () => setFullscreen(false),
  };
}
