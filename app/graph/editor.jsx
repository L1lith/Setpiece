import { NodeEditor, ClassicPreset } from 'rete';
import { AreaPlugin, Zoom } from 'rete-area-plugin';
import { ConnectionPlugin, Presets as ConnectionPresets } from 'rete-connection-plugin';
import { ReactPlugin, Presets as ReactPresets } from 'rete-react-plugin';
import { createRoot } from 'react-dom/client';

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

function parseHex(value, fallback) {
  const match = /^#?([0-9a-f]{6})$/i.exec(String(value || '').trim());
  if (!match) return fallback;
  const n = parseInt(match[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function hash2(x, y) {
  let h = Math.imul(x, 374761393) + Math.imul(y, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

function smooth(t) {
  return t * t * (3 - 2 * t);
}

function valueNoise(x, y) {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = smooth(x - ix);
  const fy = smooth(y - iy);
  const a = hash2(ix, iy);
  const b = hash2(ix + 1, iy);
  const c = hash2(ix, iy + 1);
  const d = hash2(ix + 1, iy + 1);
  return (a + (b - a) * fx) * (1 - fy) + (c + (d - c) * fx) * fy;
}

function fbm(x, y, detail) {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  let freq = 1;
  for (let i = 0; i < detail; i++) {
    sum += valueNoise(x * freq, y * freq) * amp;
    norm += amp;
    amp *= 0.5;
    freq *= 2;
  }
  return norm ? sum / norm : 0;
}

function renderPreview(nodes, canvas) {
  const ctx = canvas.getContext('2d');
  const width = canvas.width;
  const height = canvas.height;
  const image = ctx.createImageData(width, height);
  const scale = Math.max(1, Number(nodes.noise.controls.scale.value) || 6);
  const detail = Math.max(1, Math.min(8, Math.round(Number(nodes.noise.controls.detail.value) || 4)));
  const dark = parseHex(nodes.ramp.controls.dark.value, [18, 35, 63]);
  const light = parseHex(nodes.ramp.controls.light.value, [159, 199, 255]);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const n = fbm((x / width) * scale, (y / height) * scale, detail);
      const t = Math.max(0, Math.min(1, (n - 0.3) / 0.5));
      const i = (y * width + x) * 4;
      image.data[i] = Math.round(dark[0] + (light[0] - dark[0]) * t);
      image.data[i + 1] = Math.round(dark[1] + (light[1] - dark[1]) * t);
      image.data[i + 2] = Math.round(dark[2] + (light[2] - dark[2]) * t);
      image.data[i + 3] = 255;
    }
  }
  ctx.putImageData(image, 0, 0);
}
