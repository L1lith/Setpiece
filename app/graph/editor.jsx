import { NodeEditor, ClassicPreset } from 'rete';
import { AreaPlugin, AreaExtensions, Drag, Zoom } from 'rete-area-plugin';
import { ConnectionPlugin, Presets as ConnectionPresets } from 'rete-connection-plugin';
import { ReactPlugin, Presets as ReactPresets } from 'rete-react-plugin';
import { createRoot } from 'react-dom/client';
import { useEffect, useState } from 'react';
import { createMaterialRaster } from './material.js';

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

const sockets = {
  vec2: new ClassicPreset.Socket('vec2'),
  float: new ClassicPreset.Socket('float'),
  color: new ClassicPreset.Socket('color'),
};

const NODE_TYPES = {
  uv: 'Texture coordinates',
  noise: 'Perlin noise',
  ramp: 'Color ramp',
  output: 'Material output',
};

function createNode(type) {
  const node = new ClassicPreset.Node(NODE_TYPES[type]);
  node.kind = type;
  if (type === 'uv') {
    node.addOutput('uv', new ClassicPreset.Output(sockets.vec2, 'UV'));
  } else if (type === 'noise') {
    node.addInput('uv', new ClassicPreset.Input(sockets.vec2, 'UV'));
    node.addControl('scale', new ClassicPreset.InputControl('number', { initial: 6 }));
    node.addControl('detail', new ClassicPreset.InputControl('number', { initial: 4 }));
    node.addOutput('value', new ClassicPreset.Output(sockets.float, 'Value'));
  } else if (type === 'ramp') {
    node.addInput('value', new ClassicPreset.Input(sockets.float, 'Value'));
    node.addControl('dark', new ColorControl('#12233f'));
    node.addControl('light', new ColorControl('#9fc7ff'));
    node.addOutput('color', new ClassicPreset.Output(sockets.color, 'Color'));
  } else if (type === 'output') {
    node.addInput('color', new ClassicPreset.Input(sockets.color, 'Color'));
  }
  return node;
}

function ColorControlView({ data }) {
  const [value, setValue] = useState(data.value || '#ffffff');
  useEffect(() => {
    setValue(data.value || '#ffffff');
  }, [data.value]);
  return (
    <div className="color-control">
      <input
        type="color"
        value={value}
        aria-label="Color"
        onChange={(event) => {
          const next = event.target.value;
          setValue(next);
          data.setValue(next);
        }}
      />
      <code>{value}</code>
    </div>
  );
}

function buildInitialGraph() {
  return {
    uv: createNode('uv'),
    noise: createNode('noise'),
    ramp: createNode('ramp'),
    output: createNode('output'),
  };
}

function renderPreview(nodes, canvas) {
  const ctx = canvas.getContext('2d');
  const width = canvas.width;
  const height = canvas.height;
  const noise = nodes.find((node) => node.kind === 'noise');
  const ramp = nodes.find((node) => node.kind === 'ramp');
  if (!noise || !ramp) {
    ctx.clearRect(0, 0, width, height);
    return;
  }
  const scale = Math.max(1, Number(noise.controls.scale.value) || 6);
  const detail = Math.max(1, Math.min(8, Math.round(Number(noise.controls.detail.value) || 4)));
  const dark = ramp.controls.dark.value;
  const light = ramp.controls.light.value;
  const data = createMaterialRaster(width, height, { scale, detail, dark, light });
  ctx.putImageData(new ImageData(data, width, height), 0, 0);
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
      control: (context) => (
        context.payload instanceof ColorControl ? ColorControlView : ReactPresets.classic.Control
      ),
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
    uv: { x: 24, y: 70 },
    noise: { x: 220, y: 46 },
    ramp: { x: 430, y: 46 },
    output: { x: 640, y: 100 },
  };

  for (const [key, node] of Object.entries(nodes)) {
    await editor.addNode(node);
    await area.translate(node.id, positions[key]);
  }

  await editor.addConnection(new ClassicPreset.Connection(nodes.uv, 'uv', nodes.noise, 'uv'));
  await editor.addConnection(new ClassicPreset.Connection(nodes.noise, 'value', nodes.ramp, 'value'));
  await editor.addConnection(new ClassicPreset.Connection(nodes.ramp, 'color', nodes.output, 'color'));

  const head = container.closest('.graph-view')?.querySelector('.graph-head');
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
  actions.append(addButton, deleteButton);

  const menu = document.createElement('div');
  menu.className = 'node-menu';
  menu.hidden = true;
  for (const [type, label] of Object.entries(NODE_TYPES)) {
    const item = makeButton(label);
    item.addEventListener('click', () => {
      menu.hidden = true;
      addNode(type);
    });
    menu.appendChild(item);
  }

  head?.appendChild(actions);
  head?.appendChild(menu);
  head?.appendChild(preview);

  let refresh;
  const updateDeleteState = () => {
    deleteButton.disabled = !editor.getNodes().some((node) => node.selected);
    for (const [id, view] of area.nodeViews) {
      const element = view.element.querySelector("[data-testid=\"node\"]") || view.element;
      element.dataset.selected = String(Boolean(editor.getNode(id)?.selected));
    }
  };
  const deleteSelected = async () => {
    const selected = editor.getNodes().filter((node) => node.selected);
    for (const node of selected) await editor.removeNode(node.id);
    if (selected.length) await selector.unselectAll();
    updateDeleteState();
    refresh();
  };
  const addNode = async (type) => {
    const node = createNode(type);
    await editor.addNode(node);
    const rect = container.getBoundingClientRect();
    const transform = area.area.transform;
    const x = (rect.width * 0.5 - transform.x) / transform.k - 90;
    const y = (rect.height * 0.45 - transform.y) / transform.k - 40;
    await area.translate(node.id, { x: x + Math.random() * 36, y: y + Math.random() * 36 });
    await selectable.select(node.id, false);
    updateDeleteState();
    refresh();
  };

  refresh = () => {
    renderPreview(editor.getNodes(), preview);
    if (options.onPreview) {
      const image = preview.getContext('2d').getImageData(0, 0, preview.width, preview.height);
      options.onPreview({ width: preview.width, height: preview.height, data: image.data });
    }
  };

  addButton.addEventListener('click', (event) => {
    event.stopPropagation();
    menu.hidden = !menu.hidden;
  });
  deleteButton.addEventListener('click', deleteSelected);
  container.addEventListener('input', refresh);
  container.addEventListener('pointerup', () => setTimeout(updateDeleteState, 0));
  document.addEventListener('pointerdown', (event) => {
    if (!menu.hidden && !menu.contains(event.target) && !addButton.contains(event.target)) {
      menu.hidden = true;
    }
  });
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Delete' && event.key !== 'Backspace') return;
    if (!container.offsetParent) return;
    if (event.target.closest?.('input, textarea, select')) return;
    event.preventDefault();
    deleteSelected();
  });

  refresh();
  await area.area.zoom(0.78);
  return { editor, area, addNode, deleteSelected };
}
