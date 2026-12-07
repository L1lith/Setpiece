import { NodeEditor, ClassicPreset } from 'rete';
import { AreaPlugin, Drag, Zoom } from 'rete-area-plugin';
import { ConnectionPlugin, Presets as ConnectionPresets } from 'rete-connection-plugin';
import { ReactPlugin, Presets as ReactPresets } from 'rete-react-plugin';
import { createRoot } from 'react-dom/client';
import { createMaterialRaster } from './material.js';

class NoDoubleClickZoom extends Zoom {
  constructor() {
    super(0.1);
    this.dblclick = (event) => event.preventDefault();
  }
}

const sockets = {
  vec2: new ClassicPreset.Socket('vec2'),
  float: new ClassicPreset.Socket('float'),
  color: new ClassicPreset.Socket('color'),
};

function buildInitialGraph(editor) {
  const uv = new ClassicPreset.Node('Texture coordinates');
  uv.addOutput('uv', new ClassicPreset.Output(sockets.vec2, 'UV'));

  const noise = new ClassicPreset.Node('Perlin noise');
  noise.addInput('uv', new ClassicPreset.Input(sockets.vec2, 'UV'));
  noise.addControl('scale', new ClassicPreset.InputControl('number', { initial: 6 }));
  noise.addControl('detail', new ClassicPreset.InputControl('number', { initial: 4 }));
  noise.addOutput('value', new ClassicPreset.Output(sockets.float, 'Value'));

  const ramp = new ClassicPreset.Node('Color ramp');
  ramp.addInput('value', new ClassicPreset.Input(sockets.float, 'Value'));
  ramp.addControl('dark', new ClassicPreset.InputControl('text', { initial: '#12233f' }));
  ramp.addControl('light', new ClassicPreset.InputControl('text', { initial: '#9fc7ff' }));
  ramp.addOutput('color', new ClassicPreset.Output(sockets.color, 'Color'));

  const output = new ClassicPreset.Node('Material output');
  output.addInput('color', new ClassicPreset.Input(sockets.color, 'Color'));

  return { uv, noise, ramp, output };
}

export async function mountGraph(container, options = {}) {
  container.innerHTML = '';
  container.classList.add('graph-area');

  const editor = new NodeEditor();
  const area = new AreaPlugin(container);
  const connection = new ConnectionPlugin();
  const render = new ReactPlugin({ createRoot });

  connection.addPreset(ConnectionPresets.classic.setup());
  render.addPreset(ReactPresets.classic.setup());

  editor.use(area);
  area.area.setZoomHandler(new NoDoubleClickZoom());
  area.area.setDragHandler(new Drag({
    down: (event) => event.pointerType !== "mouse" || event.button === 0 || event.button === 2,
    move: () => true,
  }));
  container.addEventListener("contextmenu", (event) => event.preventDefault());
  area.use(connection);
  area.use(render);

  const nodes = buildInitialGraph(editor);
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

  const preview = document.createElement('canvas');
  preview.className = 'graph-preview';
  preview.width = 160;
  preview.height = 160;
  preview.setAttribute('aria-label', 'Material preview');
  container.closest('.graph-view')?.querySelector('.graph-head')?.appendChild(preview);
  const refresh = () => {
    renderPreview(nodes, preview);
    if (options.onPreview) {
      const image = preview.getContext('2d').getImageData(0, 0, preview.width, preview.height);
      options.onPreview({ width: preview.width, height: preview.height, data: image.data });
    }
  };
  container.addEventListener('input', refresh);
  refresh();

  await area.area.zoom(0.78);
  void options;
  return { editor, area };
}

function renderPreview(nodes, canvas) {
  const ctx = canvas.getContext("2d");
  const width = canvas.width;
  const height = canvas.height;
  const scale = Math.max(1, Number(nodes.noise.controls.scale.value) || 6);
  const detail = Math.max(1, Math.min(8, Math.round(Number(nodes.noise.controls.detail.value) || 4)));
  const dark = nodes.ramp.controls.dark.value;
  const light = nodes.ramp.controls.light.value;
  const data = createMaterialRaster(width, height, { scale, detail, dark, light });
  ctx.putImageData(new ImageData(data, width, height), 0, 0);
}
