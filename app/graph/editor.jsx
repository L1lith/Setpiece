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

class NoDoubleClickZoom extends Zoom {
  constructor() {
    super(0.1);
    this.dblclick = (event) => event.preventDefault();
  }
}

class ColorControl extends ClassicPreset.Control {
  constructor(value = '#ffffff') {
    super();
    this.value = value;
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

const NODE_DEFS = [
  { type: 'uv', label: 'Texture coordinates', group: 'Input' },
  { type: 'time', label: 'Time', group: 'Input' },
  { type: 'value', label: 'Value', group: 'Input' },
  { type: 'color', label: 'Color', group: 'Input' },
  { type: 'noise', label: 'Perlin noise', group: 'Pattern' },
  { type: 'voronoi', label: 'Voronoi', group: 'Pattern' },
  { type: 'checker', label: 'Checker', group: 'Pattern' },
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

function syncNoisePorts(node, count) {
  const dimensions = Math.max(1, Math.min(4, Math.round(Number(count) || 2)));
  node.dimensions = dimensions;
  for (let index = 0; index < AXES.length; index++) {
    const key = AXES[index];
    if (index < dimensions) {
      if (!node.hasInput(key)) {
        const input = new ClassicPreset.Input(sockets.float, key.toUpperCase());
        input.index = index;
        node.addInput(key, input);
      }
      if (!node.hasOutput(key)) {
        const output = new ClassicPreset.Output(sockets.float, key.toUpperCase());
        output.index = index;
        node.addOutput(key, output);
      }
    } else {
      if (node.hasInput(key)) node.removeInput(key);
      if (node.hasOutput(key)) node.removeOutput(key);
    }
  }
}

function createNode(type) {
  const node = new ClassicPreset.Node(NODE_LABELS[type]);
  node.kind = type;
  if (type === 'uv') {
    const uv = new ClassicPreset.Output(sockets.vec2, 'UV');
    uv.index = 0;
    node.addOutput('uv', uv);
    const ux = new ClassicPreset.Output(sockets.float, 'X');
    ux.index = 1;
    node.addOutput('x', ux);
    const uy = new ClassicPreset.Output(sockets.float, 'Y');
    uy.index = 2;
    node.addOutput('y', uy);
    const uvec = new ClassicPreset.Output(sockets.vector, 'Vector');
    uvec.index = 9;
    node.addOutput('vector', uvec);
  } else if (type === 'time') {
    node.addOutput('value', new ClassicPreset.Output(sockets.float, 'Time'));
  } else if (type === 'value') {
    numberControl(node, 'value', 0.5);
    node.addOutput('value', new ClassicPreset.Output(sockets.float, 'Value'));
  } else if (type === 'color') {
    node.addControl('color', new ColorControl('#8fb7ff'));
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
    const vectorOutput = new ClassicPreset.Output(sockets.vector, 'Vector');
    vectorOutput.index = 9;
    node.addOutput('vector', vectorOutput);
    syncNoisePorts(node, 2);
  } else if (type === 'voronoi') {
    node.addInput('uv', new ClassicPreset.Input(sockets.vec2, 'UV'));
    numberControl(node, 'scale', 6);
    node.addOutput('value', new ClassicPreset.Output(sockets.float, 'Value'));
  } else if (type === 'checker') {
    node.addInput('uv', new ClassicPreset.Input(sockets.vec2, 'UV'));
    numberControl(node, 'scale', 8);
    node.addOutput('value', new ClassicPreset.Output(sockets.float, 'Value'));
  } else if (type === 'gradient') {
    node.addInput('uv', new ClassicPreset.Input(sockets.vec2, 'UV'));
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
    node.addControl('dark', new ColorControl('#12233f'));
    node.addControl('light', new ColorControl('#9fc7ff'));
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
    AXES.forEach((axis, index) => {
      const input = new ClassicPreset.Input(sockets.float, axis.toUpperCase());
      input.index = index;
      node.addInput(axis, input);
    });
    node.addOutput('vector', new ClassicPreset.Output(sockets.vector, 'Vector'));
  } else if (type === 'split') {
    node.addInput('vector', new ClassicPreset.Input(sockets.vector, 'Vector'));
    AXES.forEach((axis, index) => {
      const output = new ClassicPreset.Output(sockets.float, axis.toUpperCase());
      output.index = index;
      node.addOutput(axis, output);
    });
  } else if (type === 'vectorColor') {
    node.addInput('vector', new ClassicPreset.Input(sockets.vector, 'Vector'));
    node.addOutput('color', new ClassicPreset.Output(sockets.color, 'Color'));
  } else if (type === 'output') {
    node.addInput('color', new ClassicPreset.Input(sockets.color, 'Color'));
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
  preview.width = 160;
  preview.height = 160;
  preview.setAttribute('aria-label', 'Material preview');

  const actions = document.createElement('div');
  actions.className = 'graph-actions';
  const addButton = makeButton('+ Node');
  const deleteButton = makeButton('Delete');
  deleteButton.disabled = true;
  const fullscreenButton = makeButton('Fullscreen');
  actions.append(addButton, deleteButton, fullscreenButton);

  const setFullscreen = (value) => {
    const next = Boolean(value);
    workbench?.classList.toggle('graph-fullscreen', next);
    graphView?.classList.toggle('fullscreen', next);
    fullscreenButton.textContent = next ? 'Exit fullscreen' : 'Fullscreen';
    fullscreenButton.setAttribute('aria-pressed', String(next));
    fullscreenButton.title = next ? 'Exit fullscreen' : 'Fullscreen graph editor';
    requestAnimationFrame(() => window.dispatchEvent(new Event('resize')));
  };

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
  head?.appendChild(preview);

  let refreshFrame = 0;
  let graphTouched = false;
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
    graphTouched = true;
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
    graphTouched = true;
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

  refresh = () => {
    if (refreshFrame) return;
    refreshFrame = requestAnimationFrame(() => {
      refreshFrame = 0;
      const graph = buildGraph(editor);
      const active = outputConnected();
      if (active) renderGraphPreview(graph, preview);
      else preview.getContext('2d').clearRect(0, 0, preview.width, preview.height);
      if (options.onPreview) {
        const image = preview.getContext('2d').getImageData(0, 0, preview.width, preview.height);
        options.onPreview(
          { width: preview.width, height: preview.height, data: image.data },
          { initial: !graphTouched, active },
        );
      }
    });
  };

  const serialize = () => ({
    version: 1,
    touched: graphTouched,
    nodes: editor.getNodes().map((node) => ({
      id: node.id,
      kind: node.kind,
      label: node.label,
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

  const load = async (doc = {}) => {
    loading = true;
    try {
      await editor.clear();
      const idMap = new Map();
      for (const entry of doc.nodes || []) {
        if (!NODE_LABELS[entry.kind]) continue;
        const node = createNode(entry.kind);
        applyControlData(node, entry.controls);
        if (node.kind === 'noise') syncNoisePorts(node, node.controls.dimensions.value);
        bindNoiseNode(node);
        await editor.addNode(node);
        await area.translate(node.id, entry.position || { x: 0, y: 0 });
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
    syncNoisePorts(node, dimensions);
    await area.update('node', node.id);
    graphTouched = true;
    refresh();
  };

  const bindNoiseNode = (node) => {
    if (node.kind !== 'noise' || !node.controls?.dimensions) return;
    node.controls.dimensions.options = {
      ...(node.controls.dimensions.options || {}),
      change: (value) => updateNoiseDimensions(node, value),
    };
  };

  editor.addPipe((context) => {
    if (loading) return context;
    if (
      context.type === 'connectioncreated'
      || context.type === 'connectionremoved'
      || context.type === 'nodecreated'
      || context.type === 'noderemoved'
    ) {
      graphTouched = true;
      refresh();
    }
    return context;
  });

  fullscreenButton.addEventListener('click', () => {
    setFullscreen(!workbench?.classList.contains('graph-fullscreen'));
  });
  addButton.addEventListener('click', (event) => {
    event.stopPropagation();
    menu.hidden = !menu.hidden;
  });
  deleteButton.addEventListener('click', deleteSelected);
  container.addEventListener('input', () => {
    graphTouched = true;
    refresh();
  });
  container.addEventListener('pointerup', () => setTimeout(updateDeleteState, 0));
  document.addEventListener('setpiece-graph-change', () => {
    graphTouched = true;
    refresh();
  });
  document.addEventListener('pointerdown', (event) => {
    if (!menu.hidden && !menu.contains(event.target) && !addButton.contains(event.target)) {
      menu.hidden = true;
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

  return { editor, area, addNode, deleteSelected, connect, serialize, load, exitFullscreen: () => setFullscreen(false) };
}
