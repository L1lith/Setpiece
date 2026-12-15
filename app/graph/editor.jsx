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
import {
  buildGraph,
  evaluateGraphEmission,
  evaluateGraphSample,
  graphFromDocument,
  renderGraphPreview,
} from './evaluate.js';
import {
  compileGraphOutputs,
  compileGraphShader,
  compileOffsetExpression,
  createGraphRenderer,
} from './compile-glsl.js';
import { GRAPH_TEMPLATES } from './templates.js';
import { BUILTIN_COMPOSITES } from './composites.js';
import {
  MATERIAL_OUTPUT_INPUTS,
  NODE_BY_KIND,
  NODE_DEFS,
  NODE_LABELS,
  normalizeCompositeDefinition,
  normalizeGraphDoc,
} from './nodes.js';

// Screenshot/export automation renders the graph preview on demand; it must
// not keep an animation loop alive while Puppeteer is trying to capture the
// scene or evaluate a measurement.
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

function socketFor(type) {
  return sockets[type] || sockets.float;
}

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

function addInputPort(node, key, label, type, index = 0) {
  const input = new ClassicPreset.Input(socketFor(type), label);
  input.index = index;
  node.addInput(key, input);
}

function addOutputPort(node, key, label, type, index = 0) {
  const output = new ClassicPreset.Output(socketFor(type), label);
  output.index = index;
  node.addOutput(key, output);
}

function clearNodePorts(node) {
  for (const key of [...(node._inputPorts || [])]) {
    if (node.hasInput(key)) node.removeInput(key);
  }
  for (const key of [...(node._outputPorts || [])]) {
    if (node.hasOutput(key)) node.removeOutput(key);
  }
  node._inputPorts = [];
  node._outputPorts = [];
}

function port(node, side, key, label, type, index = 0) {
  if (side === 'input') addInputPort(node, key, label, type, index);
  else addOutputPort(node, key, label, type, index);
  const list = side === 'input' ? node._inputPorts : node._outputPorts;
  list.push(key);
}

function applyNodePorts(node, options = {}) {
  clearNodePorts(node);
  let definition = options.definition || node._compositeDefinition || null;
  if (node.kind === 'composite') {
    if (!definition && node.compositeId) {
      definition = options.resolveComposite?.(node.compositeId) || null;
    }
    node._compositeDefinition = definition;
    for (const [index, entry] of (definition?.inputs || []).entries()) {
      port(node, 'input', entry.key, entry.label || entry.key, entry.type || 'float', index);
    }
    for (const [index, entry] of (definition?.outputs || []).entries()) {
      port(node, 'output', entry.key, entry.label || entry.key, entry.type || 'float', index + 9);
    }
    return;
  }
  if (node.kind === 'uv') {
    if (node.modes?.output === 'vector') {
      port(node, 'output', 'vector', 'Vector', 'vector', 0);
    } else {
      port(node, 'output', 'x', 'X', 'float', 0);
      port(node, 'output', 'y', 'Y', 'float', 1);
    }
    return;
  }
  if (node.kind === 'noise') {
    port(node, 'input', 'scale', 'Scale', 'float', 4);
    port(node, 'input', 'detail', 'Detail', 'float', 5);
    const modes = node.modes || {};
    const dimensions = Math.max(1, Math.min(4, Math.round(Number(node.dimensions) || 2)));
    if (modes.input === 'vector') port(node, 'input', 'vector', 'Vector', 'vector', 0);
    else AXES.slice(0, dimensions).forEach((axis, index) => port(node, 'input', axis, axis.toUpperCase(), 'float', index));
    if (modes.output === 'vector') port(node, 'output', 'vector', 'Vector', 'vector', 9);
    else AXES.slice(0, dimensions).forEach((axis, index) => port(node, 'output', axis, axis.toUpperCase(), 'float', index));
    return;
  }
  if (node.kind === 'combine' || node.kind === 'split') {
    const modes = node.modes || {};
    if (modes.input === 'vector') port(node, 'input', 'vector', 'Vector', 'vector', 0);
    else AXES.forEach((axis, index) => port(node, 'input', axis, axis.toUpperCase(), 'float', index));
    if (modes.output === 'vector') port(node, 'output', 'vector', 'Vector', 'vector', 0);
    else AXES.forEach((axis, index) => port(node, 'output', axis, axis.toUpperCase(), 'float', index));
    return;
  }
  if (node.kind === 'vectorColor') {
    const modes = node.modes || {};
    if (modes.input === 'vector') port(node, 'input', 'vector', 'Vector', 'vector', 0);
    else ['x', 'y', 'z'].forEach((axis, index) => port(node, 'input', axis, axis.toUpperCase(), 'float', index));
    port(node, 'output', 'color', 'Color', 'color', 0);
    return;
  }
  if (node.kind === 'output') {
    MATERIAL_OUTPUT_INPUTS.forEach(([key, label, type], index) => {
      port(node, 'input', key, label, type, index);
    });
    if (node.legacyHeight) port(node, 'input', 'height', 'Height (legacy)', 'float', MATERIAL_OUTPUT_INPUTS.length);
    return;
  }
  const meta = NODE_BY_KIND[node.kind];
  if (!meta) return;
  for (const [index, entry] of (meta.inputs || []).entries()) {
    port(node, 'input', entry[0], entry[1], entry[2], index);
  }
  for (const [index, entry] of (meta.outputs || []).entries()) {
    port(node, 'output', entry[0], entry[1], entry[2], index);
  }
}

function createNode(type, options = {}) {
  const meta = NODE_BY_KIND[type];
  if (!meta) throw new Error(`unknown graph node kind: ${type}`);
  const definition = type === 'composite'
    ? (options.definition || options.resolveComposite?.(options.compositeId) || BUILTIN_COMPOSITES[options.compositeId] || null)
    : null;
  const label = options.label || (type === 'composite' ? definition?.name || 'Composite' : meta.label);
  const node = new ClassicPreset.Node(label);
  node.kind = type;
  if (type === 'composite') {
    node.compositeId = options.compositeId || definition?.id || 'composite';
    node._compositeDefinition = definition;
  }
  if (type === 'output' && options.legacyHeight) node.legacyHeight = true;
  for (const [key, control] of Object.entries(meta.controls || {})) {
    if (control.type === 'color') {
      node.addControl(key, new ColorControl(control.initial, control.label || null));
    } else if (control.type === 'choice') {
      node.addControl(key, new ChoiceControl(control.initial, control.options.slice()));
    } else {
      const input = new ClassicPreset.InputControl(control.type === 'text' ? 'text' : 'number', {
        initial: control.initial,
      });
      if (control.label) input.label = control.label;
      if (control.step != null) input.step = control.step;
      if (control.min != null) input.min = control.min;
      if (control.max != null) input.max = control.max;
      if (control.help) input.help = control.help;
      node.addControl(key, input);
    }
  }
  if (MODE_DEFAULTS[type]) {
    node.modes = { ...MODE_DEFAULTS[type], ...(options.modes || {}) };
    if (type === 'noise') node.dimensions = Number(node.controls.dimensions?.value) || 2;
  }
  applyNodePorts(node, { definition, resolveComposite: options.resolveComposite });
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

  const builtinDefs = Object.fromEntries(
    Object.entries(BUILTIN_COMPOSITES).map(([id, definition]) => [id, normalizeCompositeDefinition(definition)]),
  );
  let compositeDocs = {};
  let rootSnapshot = { nodes: [], connections: [] };
  let editingCompositeId = null;
  let compositeMeta = null;
  let compositeDirty = false;
  let compositeSeq = 0;
  let loading = false;

  const allDefinitions = () => ({ ...builtinDefs, ...compositeDocs });
  const resolveComposite = (id) => allDefinitions()[id] || null;
  const makeNode = (type, nodeOptions = {}) => createNode(type, {
    ...nodeOptions,
    resolveComposite,
  });

  const graphView = container.closest('.graph-view');
  const workbench = container.closest('.workbench');
  const head = graphView?.querySelector('.graph-head');
  const titleElement = graphView?.querySelector('#graph-title') || head?.querySelector('strong');
  const preview = document.createElement('canvas');
  preview.className = 'graph-preview';
  preview.width = 320;
  preview.height = 320;
  preview.setAttribute('aria-label', 'Material preview');
  const graphRenderer = createGraphRenderer();
  let targetResolution = 0;

  const actions = document.createElement('div');
  actions.className = 'graph-actions';
  const addButton = makeButton('+ Node');
  const deleteButton = makeButton('Delete');
  const groupButton = makeButton('Group');
  groupButton.title = 'Wrap the selected nodes into an editable composite node';
  const editCompositeButton = makeButton('Edit composite');
  editCompositeButton.title = 'Open the selected composite node';
  editCompositeButton.disabled = true;
  const backButton = makeButton('Back');
  backButton.title = 'Return to the material graph';
  backButton.hidden = true;
  const templatesButton = makeButton('Templates');
  const fullscreenButton = makeButton('Fullscreen');
  actions.append(addButton, deleteButton, groupButton, editCompositeButton, backButton, templatesButton, fullscreenButton);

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

  const populateAddMenu = () => {
    menu.replaceChildren();
    let currentGroup = null;
    const appendHeading = (group) => {
      if (group === currentGroup) return;
      currentGroup = group;
      const heading = document.createElement('div');
      heading.className = 'node-menu-group';
      heading.textContent = group;
      menu.appendChild(heading);
    };
    const appendItem = (label, onClick, title = '') => {
      const item = makeButton(label);
      if (title) item.title = title;
      item.addEventListener('click', () => {
        menu.hidden = true;
        onClick();
      });
      menu.appendChild(item);
    };
    for (const entry of NODE_DEFS) {
      if (entry.hidden) continue;
      if (entry.compositePort && !editingCompositeId) continue;
      if (entry.kind === 'output' && editingCompositeId) continue;
      appendHeading(entry.group);
      appendItem(entry.label, () => addNode(entry.kind));
    }
    if (!editingCompositeId) {
      appendHeading('Composites');
      for (const [id, definition] of Object.entries(allDefinitions())) {
        appendItem(definition.name || id, () => addCompositeNode(id), definition.description || '');
      }
      appendItem('New composite (empty)', () => createEmptyComposite(), 'Create an editable wrapper from generalized primitives');
    }
  };

  head?.appendChild(actions);
  head?.appendChild(menu);
  head?.appendChild(templateMenu);
  head?.appendChild(preview);

  let refreshFrame = 0;
  let graphTouched = false;
  function markGraphTouched() {
    graphTouched = true;
    if (editingCompositeId) compositeDirty = true;
    document.dispatchEvent(new CustomEvent('setpiece-graph-changed'));
  }
  let refresh;
  const updateActionState = () => {
    const selected = editor.getNodes().filter((node) => node.selected);
    deleteButton.disabled = selected.length === 0;
    editCompositeButton.disabled = !selected.some((node) => node.kind === 'composite');
    groupButton.disabled = Boolean(editingCompositeId) || selected.length === 0
      || selected.some((node) => node.kind === 'composite' || node.kind === 'output');
    backButton.hidden = !editingCompositeId;
    if (titleElement) {
      titleElement.textContent = editingCompositeId
        ? `Material graph / ${compositeMeta?.name || editingCompositeId}`
        : 'Material graph';
    }
    for (const [id, view] of area.nodeViews) {
      const element = view.element.querySelector('[data-testid="node"]') || view.element;
      element.dataset.selected = String(Boolean(editor.getNode(id)?.selected));
    }
  };
  const updateDeleteState = updateActionState;

  const deleteSelected = async () => {
    const selected = editor.getNodes().filter((node) => node.selected);
    const doomed = new Set(selected.map((node) => node.id));
    const connections = editor.getConnections().filter(
      (entry) => doomed.has(entry.source) || doomed.has(entry.target),
    );
    for (const entry of connections) await editor.removeConnection(entry.id);
    for (const node of selected) await editor.removeNode(node.id);
    if (selected.length) await selector.unselectAll();
    markGraphTouched();
    updateActionState();
    refresh();
  };

  const addNode = async (type, nodeOptions = {}) => {
    const node = makeNode(type, nodeOptions);
    await editor.addNode(node);
    const rect = container.getBoundingClientRect();
    const transform = area.area.transform;
    const count = editor.getNodes().length;
    const x = (rect.width * 0.5 - transform.x) / transform.k - 90 + (count % 5) * 22;
    const y = (rect.height * 0.45 - transform.y) / transform.k - 40 + (count % 4) * 18;
    await area.translate(node.id, { x, y });
    await selectable.select(node.id, false);
    decorateNode(node);
    markGraphTouched();
    updateActionState();
    refresh();
    return node;
  };

  const addCompositeNode = async (compositeId) => {
    const definition = resolveComposite(compositeId);
    if (!definition) return null;
    return addNode('composite', { compositeId, definition, label: definition.name });
  };

  const createEmptyComposite = async () => {
    const id = `composite${++compositeSeq}`;
    while (resolveComposite(id)) compositeSeq += 1;
    const definition = normalizeCompositeDefinition({
      id,
      name: `Composite ${compositeSeq}`,
      description: 'Edit this composite to build it from generalized primitives.',
      nodes: [
        { id: 'in_value', kind: 'inputFloat', label: 'Input', position: { x: 80, y: 100 }, controls: { key: { type: 'text', value: 'value' } } },
        { id: 'out_value', kind: 'outputFloat', label: 'Output', position: { x: 360, y: 100 }, controls: { key: { type: 'text', value: 'value' } } },
      ],
      connections: [{ source: 'in_value', sourceOutput: 'value', target: 'out_value', targetInput: 'value' }],
    });
    compositeDocs[id] = definition;
    return addCompositeNode(id);
  };

  const outputConnected = (graph) => {
    const output = [...graph.nodes.values()].find((node) => node.kind === 'output');
    return Boolean(output && [...graph.incoming.keys()].some((key) => key.startsWith(`${output.id}:`)));
  };

  let animationLoop = 0;
  let lastAnimationTick = 0;
  let lastFlatPreviewAt = -Infinity;
  let flatGraphRenderer = null;
  let cameraInteracting = false;
  document.addEventListener('setpiece-camera-interacting', (event) => {
    cameraInteracting = Boolean(event.detail?.active);
  });

  const definitionContainsTime = (definition, seen) => {
    if (!definition || seen.has(definition.id)) return false;
    seen.add(definition.id);
    for (const node of definition.nodes || []) {
      if (node.kind === 'time' || node.kind === 'water') return true;
      if (node.kind === 'composite') {
        if (definitionContainsTime(resolveComposite(node.compositeId), seen)) return true;
      }
    }
    return false;
  };
  const hasAnimation = () => {
    const nodes = editingCompositeId ? (rootSnapshot.nodes || []) : editor.getNodes();
    for (const node of nodes) {
      if (node.kind === 'time' || node.kind === 'water') return true;
      if (node.kind === 'composite' && definitionContainsTime(resolveComposite(node.compositeId), new Set())) return true;
    }
    return false;
  };
  const ensureAnimationLoop = () => {
    if (HEADLESS_RENDER) {
      if (animationLoop) {
        cancelAnimationFrame(animationLoop);
        animationLoop = 0;
      }
      return;
    }
    if (hasAnimation() && !animationLoop) animationLoop = requestAnimationFrame(animationTick);
    else if (!hasAnimation() && animationLoop) {
      cancelAnimationFrame(animationLoop);
      animationLoop = 0;
    }
  };

  const serializeNode = (node) => ({
    id: node.id,
    kind: node.kind,
    label: node.label,
    ...(node.kind === 'composite' ? { compositeId: node.compositeId } : {}),
    ...(node.legacyHeight ? { legacyHeight: true } : {}),
    modes: node.modes ? { ...node.modes } : undefined,
    position: { ...(area.nodeViews.get(node.id)?.position || { x: 0, y: 0 }) },
    controls: Object.fromEntries(
      Object.entries(node.controls || {})
        .map(([key, control]) => [key, serializeControl(control)])
        .filter(([, control]) => control),
    ),
  });
  const serializeConnections = () => editor.getConnections().map((entry) => ({
    source: entry.source,
    sourceOutput: entry.sourceOutput,
    target: entry.target,
    targetInput: entry.targetInput,
  }));
  const serializeEditorState = () => ({
    nodes: editor.getNodes().map(serializeNode),
    connections: serializeConnections(),
  });

  const captureCurrentComposite = () => {
    if (!editingCompositeId || !compositeDirty) return;
    const current = serializeEditorState();
    const definition = normalizeCompositeDefinition({
      id: editingCompositeId,
      name: compositeMeta?.name || editingCompositeId,
      description: compositeMeta?.description || '',
      nodes: current.nodes,
      connections: current.connections,
    });
    compositeDocs[editingCompositeId] = definition;
    compositeMeta = { ...definition };
    compositeDirty = false;
  };

  const currentGraphForRender = () => {
    if (editingCompositeId) {
      captureCurrentComposite();
      const doc = normalizeGraphDoc({
        version: 2,
        nodes: rootSnapshot.nodes || [],
        connections: rootSnapshot.connections || [],
        composites: { ...compositeDocs },
      });
      return graphFromDocument(doc, { builtins: builtinDefs });
    }
    return buildGraph(editor, { composites: compositeDocs, builtinComposites: builtinDefs });
  };

  const renderNow = () => {
    if (loading) return;
    const graph = currentGraphForRender();
    if (!graph) return;
    const resolutionNode = editor.getNodes().find((node) => (
      node.kind === 'property'
      && String(node.controls?.name?.value || '').toLowerCase() === 'foam resolution'
    ));
    const propertyResolution = Math.max(128, Math.min(4096, Math.round(Number(resolutionNode?.controls?.value?.value) || 256)));
    const resolution = Math.max(64, Math.min(4096, Math.round(targetResolution || propertyResolution)));
    if (preview.width !== resolution) {
      preview.width = resolution;
      preview.height = resolution;
      graphRenderer?.resize?.(resolution, resolution);
    }
    const active = outputConnected(graph);
    const time = performance.now() / 1000;
    const frame = typeof options.getContext === 'function' ? (options.getContext() || {}) : {};
    let rendered = false;
    let previewSurface = null;
    let flatPreview = null;
    const compiled = active ? compileGraphOutputs(graph) : null;

    if (active && graphRenderer) {
      const shader = compileGraphShader(graph, frame);
      const surface = shader && graphRenderer.render(shader, time, frame);
      if (surface) {
        const context = preview.getContext('2d');
        context.clearRect(0, 0, preview.width, preview.height);
        if (preview.offsetParent) context.drawImage(surface, 0, 0, preview.width, preview.height);
        previewSurface = surface;
        rendered = true;
      }
    }
    if (active && compiled?.hasOffset && time * 1000 - lastFlatPreviewAt >= 100) {
      lastFlatPreviewAt = time * 1000;
      const shader = compileGraphShader(graph, frame);
      if (shader) {
        if (!flatGraphRenderer) flatGraphRenderer = createGraphRenderer();
        flatGraphRenderer.resize(16, 16);
        const surface = flatGraphRenderer.render(shader, time, frame);
        if (surface) {
          flatPreview = document.createElement('canvas');
          flatPreview.width = 16;
          flatPreview.height = 16;
          flatPreview.getContext('2d').drawImage(surface, 0, 0, 16, 16);
        }
      }
    }
    if (active && !rendered) {
      renderGraphPreview(graph, preview, { time, ...frame });
    }
    if (!active) preview.getContext('2d').clearRect(0, 0, preview.width, preview.height);

    let emissionColor = [0, 0, 0];
    let centerSample = null;
    if (active) {
      const output = [...graph.nodes.values()].find((node) => node.kind === 'output');
      const hasEmission = Boolean(output && graph.incoming.has(`${output.id}:emission`));
      if (hasEmission) {
        try {
          emissionColor = evaluateGraphEmission(graph, { time, ...frame });
        } catch (error) {
          console.error('graph emission evaluation failed', error);
        }
      }
      try {
        centerSample = evaluateGraphSample(graph, 0.5, 0.5, { time, ...frame });
      } catch {
        centerSample = null;
      }
    }

    if (options.onPreview) {
      const image = previewSurface ? null : preview.getContext('2d').getImageData(0, 0, preview.width, preview.height);
      options.onPreview(
        {
          width: preview.width,
          height: preview.height,
          data: image?.data || null,
          canvas: previewSurface,
          flatData: flatPreview?.getContext('2d').getImageData(0, 0, 16, 16) || null,
          offsetExpression: compiled?.hasOffset ? compiled.offset : null,
          heightExpression: compiled?.legacyHeight || null,
          hasOffset: Boolean(compiled?.hasOffset),
          emissionColor,
          centerColor: centerSample?.color || null,
          centerAlpha: centerSample?.alpha ?? null,
          // Legacy fields retained for old saved graphs whose task nodes still
          // expect the pre-composite scene hooks.
          waveHeight: (() => {
            const node = editor.getNodes().find((entry) => entry.kind === 'property'
              && String(entry.controls?.name?.value || '').toLowerCase() === 'wave height');
            const value = Number(node?.controls?.value?.value);
            return Number.isFinite(value) ? Math.max(0, value) : 20;
          })(),
          waterOpacity: (() => {
            const node = editor.getNodes().find((entry) => entry.kind === 'property'
              && String(entry.controls?.name?.value || '').toLowerCase() === 'water opacity');
            const value = Number(node?.controls?.value?.value);
            return Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : null;
          })(),
          waterColor: (() => {
            const nodes = editingCompositeId ? rootSnapshot.nodes : editor.getNodes();
            const node = nodes.find((entry) => entry.kind === 'water');
            return node?.controls?.waterColor?.value || null;
          })(),
        },
        { initial: !graphTouched, active },
      );
    }
    ensureAnimationLoop();
  };

  const setTargetResolution = (size) => {
    const next = Math.max(0, Math.min(4096, Math.round(Number(size) || 0)));
    if (next === targetResolution) return false;
    targetResolution = next;
    renderNow();
    return true;
  };

  const animationTick = (now) => {
    if (loading) {
      animationLoop = requestAnimationFrame(animationTick);
      return;
    }
    if (!hasAnimation()) {
      animationLoop = 0;
      return;
    }
    animationLoop = requestAnimationFrame(animationTick);
    const interval = cameraInteracting ? 250 : 150;
    if (now - lastAnimationTick < interval) return;
    lastAnimationTick = now;
    renderNow();
  };
  refresh = () => {
    if (refreshFrame) return;
    refreshFrame = requestAnimationFrame(() => {
      refreshFrame = 0;
      renderNow();
    });
  };

  const loadIntoEditor = async (doc, { fit = false } = {}) => {
    loading = true;
    try {
      await editor.clear();
      const idMap = new Map();
      const legacyHeightOutputs = new Set(
        (doc.connections || [])
          .filter((entry) => entry.targetInput === 'height')
          .map((entry) => entry.target),
      );
      for (const entry of doc.nodes || []) {
        if (!NODE_BY_KIND[entry.kind]) continue;
        if (entry.kind === 'composite' && !resolveComposite(entry.compositeId)) continue;
        const node = makeNode(entry.kind, {
          compositeId: entry.compositeId,
          label: entry.label,
          legacyHeight: entry.kind === 'output' && legacyHeightOutputs.has(entry.id),
        });
        if (entry.label) node.label = entry.label;
        applyControlData(node, entry.controls);
        if (MODE_DEFAULTS[entry.kind]) {
          node.modes = { ...MODE_DEFAULTS[entry.kind], ...(entry.modes || {}) };
          if (entry.kind === 'noise') {
            node.dimensions = Math.max(1, Math.min(4, Math.round(Number(node.controls?.dimensions?.value) || 2)));
          }
          applyNodePorts(node, { definition: node._compositeDefinition });
        }
        await editor.addNode(node);
        await area.translate(node.id, entry.position || { x: 0, y: 0 });
        decorateNode(node);
        idMap.set(entry.id, node.id);
      }
      for (const entry of doc.connections || []) {
        const sourceId = idMap.get(entry.source);
        const targetId = idMap.get(entry.target);
        if (!sourceId || !targetId) continue;
        const sourceNode = editor.getNode(sourceId);
        const targetNode = editor.getNode(targetId);
        if (!sourceNode?.hasOutput(entry.sourceOutput) || !targetNode?.hasInput(entry.targetInput)) continue;
        await editor.addConnection(new ClassicPreset.Connection(
          sourceNode, entry.sourceOutput, targetNode, entry.targetInput,
        ));
      }
    } finally {
      loading = false;
    }
    if (fit) await fitGraph();
  };

  const serialize = () => {
    captureCurrentComposite();
    const current = editingCompositeId
      ? { nodes: rootSnapshot.nodes || [], connections: rootSnapshot.connections || [] }
      : serializeEditorState();
    return {
      version: 2,
      touched: graphTouched,
      nodes: current.nodes,
      connections: current.connections,
      composites: Object.fromEntries(
        Object.entries(compositeDocs).map(([id, definition]) => [id, JSON.parse(JSON.stringify(definition))]),
      ),
    };
  };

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
    const normalized = normalizeGraphDoc(doc);
    compositeDocs = { ...normalized.composites };
    rootSnapshot = { nodes: normalized.nodes, connections: normalized.connections };
    editingCompositeId = null;
    compositeMeta = null;
    compositeDirty = false;
    await loadIntoEditor(normalized, { fit });
    graphTouched = Boolean(doc.touched);
    updateActionState();
    refresh();
    document.dispatchEvent(new CustomEvent('setpiece-graph-loaded'));
  };

  const enterComposite = async (compositeId) => {
    const definition = resolveComposite(compositeId);
    if (!definition) return false;
    if (editingCompositeId) captureCurrentComposite();
    else rootSnapshot = serializeEditorState();
    editingCompositeId = compositeId;
    compositeMeta = { id: definition.id, name: definition.name, description: definition.description };
    compositeDirty = false;
    await loadIntoEditor({ nodes: definition.nodes, connections: definition.connections }, { fit: true });
    updateActionState();
    refresh();
    return true;
  };

  const exitComposite = async () => {
    if (!editingCompositeId) return false;
    captureCurrentComposite();
    editingCompositeId = null;
    compositeMeta = null;
    await loadIntoEditor(rootSnapshot || { nodes: [], connections: [] }, { fit: true });
    updateActionState();
    refresh();
    return true;
  };

  const groupSelected = async () => {
    if (editingCompositeId) return false;
    const selected = editor.getNodes().filter((node) => node.selected);
    if (!selected.length) return false;
    if (selected.some((node) => node.kind === 'composite' || node.kind === 'output')) return false;
    const selectedIds = new Set(selected.map((node) => node.id));
    const allConnections = editor.getConnections();
    const internalConnections = allConnections.filter((entry) => (
      selectedIds.has(entry.source) && selectedIds.has(entry.target)
    ));
    const incoming = allConnections.filter((entry) => (
      selectedIds.has(entry.target) && !selectedIds.has(entry.source)
    ));
    const outgoing = allConnections.filter((entry) => (
      selectedIds.has(entry.source) && !selectedIds.has(entry.target)
    ));
    const socketType = (node, side, key) => {
      const entry = side === 'input' ? node.inputs?.[key] : node.outputs?.[key];
      return entry?.socket?.name || 'float';
    };
    const id = `composite${++compositeSeq}`;
    while (resolveComposite(id)) compositeSeq += 1;
    const selectedSerialized = selected.map(serializeNode);
    const selectedBounds = selected.reduce((acc, node) => {
      const position = area.nodeViews.get(node.id)?.position || { x: 0, y: 0 };
      acc.minX = Math.min(acc.minX, position.x);
      acc.maxX = Math.max(acc.maxX, position.x);
      acc.minY = Math.min(acc.minY, position.y);
      acc.maxY = Math.max(acc.maxY, position.y);
      return acc;
    }, { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity });
    const internalNodes = selectedSerialized.map((entry) => ({ ...entry, position: { ...entry.position } }));
    const internalConnectionsSerialized = internalConnections.map((entry) => ({
      source: entry.source, sourceOutput: entry.sourceOutput,
      target: entry.target, targetInput: entry.targetInput,
    }));
    const externalInputs = [];
    const externalOutputs = [];
    let portSeq = 1;
    for (const entry of incoming) {
      const sourceNode = editor.getNode(entry.source);
      const targetNode = editor.getNode(entry.target);
      if (!sourceNode || !targetNode) continue;
      const type = socketType(sourceNode, 'output', entry.sourceOutput);
      const key = `in${portSeq++}`;
      const portNodeId = `__composite_input_${key}`;
      if (internalNodes.some((node) => node.id === portNodeId)) continue;
      internalNodes.push({
        id: portNodeId,
        kind: type === 'vector' ? 'inputVector' : type === 'color' ? 'inputColor' : 'inputFloat',
        label: `Input ${key}`,
        position: { x: selectedBounds.minX - 220, y: selectedBounds.minY + 40 * (externalInputs.length) },
        controls: { key: { type: 'text', value: key } },
      });
      internalConnectionsSerialized.push({
        source: portNodeId, sourceOutput: 'value',
        target: entry.target, targetInput: entry.targetInput,
      });
      externalInputs.push({ source: entry.source, sourceOutput: entry.sourceOutput, portKey: key, connectionId: entry.id });
    }
    for (const entry of outgoing) {
      const sourceNode = editor.getNode(entry.source);
      const targetNode = editor.getNode(entry.target);
      if (!sourceNode || !targetNode) continue;
      const type = socketType(sourceNode, 'output', entry.sourceOutput);
      const key = `out${portSeq++}`;
      const portNodeId = `__composite_output_${key}`;
      if (internalNodes.some((node) => node.id === portNodeId)) continue;
      internalNodes.push({
        id: portNodeId,
        kind: type === 'vector' ? 'outputVector' : type === 'color' ? 'outputColor' : 'outputFloat',
        label: `Output ${key}`,
        position: { x: selectedBounds.maxX + 260, y: selectedBounds.minY + 40 * (externalOutputs.length) },
        controls: { key: { type: 'text', value: key } },
      });
      internalConnectionsSerialized.push({
        source: entry.source, sourceOutput: entry.sourceOutput,
        target: portNodeId, targetInput: 'value',
      });
      externalOutputs.push({ portKey: key, target: entry.target, targetInput: entry.targetInput, connectionId: entry.id });
    }
    const definition = normalizeCompositeDefinition({
      id,
      name: `Composite ${compositeSeq}`,
      description: 'Editable composite created from the selected nodes.',
      nodes: internalNodes,
      connections: internalConnectionsSerialized,
    });
    compositeDocs[id] = definition;
    for (const entry of allConnections) {
      if (selectedIds.has(entry.source) || selectedIds.has(entry.target)) {
        await editor.removeConnection(entry.id);
      }
    }
    for (const node of selected) await editor.removeNode(node.id);
    if (selected.length) await selector.unselectAll();
    const wrapper = makeNode('composite', { compositeId: id, definition, label: definition.name });
    await editor.addNode(wrapper);
    await area.translate(wrapper.id, {
      x: (selectedBounds.minX + selectedBounds.maxX) / 2,
      y: (selectedBounds.minY + selectedBounds.maxY) / 2,
    });
    decorateNode(wrapper);
    await selectable.select(wrapper.id, false);
    wrapper.selected = true;
    for (const entry of externalInputs) {
      const sourceNode = editor.getNode(entry.source);
      if (sourceNode?.hasOutput(entry.sourceOutput) && wrapper.hasInput(entry.portKey)) {
        await editor.addConnection(new ClassicPreset.Connection(
          sourceNode, entry.sourceOutput, wrapper, entry.portKey,
        ));
      }
    }
    for (const entry of externalOutputs) {
      const targetNode = editor.getNode(entry.target);
      if (targetNode?.hasInput(entry.targetInput) && wrapper.hasOutput(entry.portKey)) {
        await editor.addConnection(new ClassicPreset.Connection(
          wrapper, entry.portKey, targetNode, entry.targetInput,
        ));
      }
    }
    markGraphTouched();
    updateActionState();
    refresh();
    return true;
  };

  const editSelectedComposite = async () => {
    const node = editor.getNodes().find((entry) => entry.selected && entry.kind === 'composite');
    if (!node) return false;
    return enterComposite(node.compositeId);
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
    const connections = editor.getConnections().filter((entry) => (
      (entry.source === node.id && removed.includes(entry.sourceOutput))
      || (entry.target === node.id && removed.includes(entry.targetInput))
    ));
    for (const entry of connections) await editor.removeConnection(entry.id);
    node.dimensions = dimensions;
    applyNodePorts(node);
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
    element.classList.toggle('composite-node', node.kind === 'composite');
    element.classList.toggle('composite-port-node', Boolean(NODE_BY_KIND[node.kind]?.compositePort));
    title.classList.add('has-modes');
    title.querySelector('.node-mode-toggles')?.remove();
    title.querySelector('.node-edit-composite')?.remove();
    let label = title.querySelector('.node-title-text');
    if (!label) {
      label = document.createElement('span');
      label.className = 'node-title-text';
      label.textContent = title.textContent.trim();
      title.textContent = '';
      title.appendChild(label);
    }
    if (node.kind === 'composite') {
      const edit = document.createElement('button');
      edit.type = 'button';
      edit.className = 'node-mode-btn node-edit-composite';
      edit.textContent = 'Edit';
      edit.title = 'Open this composite';
      edit.addEventListener('pointerdown', (event) => event.stopPropagation());
      edit.addEventListener('click', (event) => {
        event.stopPropagation();
        enterComposite(node.compositeId);
      });
      title.appendChild(edit);
    }
    const modes = node.modes || {};
    if (!modes.input && !modes.output) return;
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
        button.className = 'node-mode-btn';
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
    const connections = editor.getConnections().filter((entry) => (
      side === 'input' ? entry.target === node.id : entry.source === node.id
    ));
    for (const entry of connections) await editor.removeConnection(entry.id);
    node.modes[side] = mode;
    applyNodePorts(node);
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
      updateActionState();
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
    populateAddMenu();
    menu.hidden = !menu.hidden;
    templateMenu.hidden = true;
  });
  deleteButton.addEventListener('click', deleteSelected);
  groupButton.addEventListener('click', () => groupSelected());
  editCompositeButton.addEventListener('click', () => editSelectedComposite());
  backButton.addEventListener('click', () => exitComposite());
  container.addEventListener('input', () => {
    markGraphTouched();
    refresh();
  });
  container.addEventListener('pointerup', () => setTimeout(updateActionState, 0));
  container.addEventListener('dblclick', (event) => {
    for (const [id, view] of area.nodeViews) {
      if (!view.element.contains(event.target)) continue;
      const node = editor.getNode(id);
      if (node?.kind === 'composite') enterComposite(node.compositeId);
      break;
    }
  });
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
    if (!sourceNode.hasOutput(sourceOutput) || !targetNode.hasInput(targetInput)) return false;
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

  const getProperties = () => {
    const source = editingCompositeId
      ? (rootSnapshot.nodes || [])
      : editor.getNodes().map((node) => ({
        id: node.id,
        kind: node.kind,
        controls: Object.fromEntries(
          Object.entries(node.controls || {}).map(([key, control]) => [key, { value: control.value }]),
        ),
      }));
    return source
      .filter((node) => node.kind === 'property')
      .map((node) => ({
        id: node.id,
        name: String(node.controls?.name?.value || node.label || 'Property'),
        value: Number(node.controls?.value?.value ?? 0),
      }));
  };
  const setProperty = async (id, value) => {
    const node = editor.getNode(id);
    if (node && node.kind === 'property') {
      node.controls?.value?.setValue(Number(value));
      await area.update('node', node.id);
      markGraphTouched();
      refresh();
      return;
    }
    const snapshotNode = (rootSnapshot.nodes || []).find((entry) => entry.id === id && entry.kind === 'property');
    if (snapshotNode) {
      snapshotNode.controls = snapshotNode.controls || {};
      snapshotNode.controls.value = { ...(snapshotNode.controls.value || { type: 'number' }), value: Number(value) };
      markGraphTouched();
      refresh();
      return;
    }
    if (editingCompositeId) {
      const rootNode = editor.getNode(id);
      if (!rootNode) return;
    }
  };

  return {
    editor,
    area,
    addNode,
    addCompositeNode,
    deleteSelected,
    groupSelected,
    enterComposite,
    exitComposite,
    editSelectedComposite,
    connect,
    serialize,
    load,
    applyTemplate,
    getProperties,
    setProperty,
    setTargetResolution,
    refresh: () => renderNow(),
    editingComposite: () => editingCompositeId,
    composites: () => Object.fromEntries(Object.entries(compositeDocs)),
    exitFullscreen: () => setFullscreen(false),
  };
}
