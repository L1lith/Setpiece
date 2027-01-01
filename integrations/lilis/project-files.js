// Generated files for an exported Lili project.
//
// Kept as plain strings so the editor can write the project from the browser
// without a build step; the export copies the Setpiece engine/integration
// modules under vendor/setpiece and declares lilis-engine pinned in
// package.json. `npm run build` bundles game.js (including Lili and Jabr) to
// game.bundle.js, which index.html loads.

export const LILIS_ENGINE_VERSION = '1.1.6';

export const SETPIECE_VENDOR_FILES = [
  'engine/src/animation.js',
  'engine/src/animation-bounds.js',
  'engine/src/attachments.js',
  'engine/src/camera.js',
  'engine/src/camera-rig.js',
  'engine/src/camera-shot.js',
  'engine/src/collision.js',
  'engine/src/colors.js',
  'engine/src/compile.js',
  'engine/src/css.js',
  'engine/src/document.js',
  'engine/src/easing.js',
  'engine/src/input.js',
  'engine/src/frame.js',
  'engine/src/hdr.js',
  'engine/src/lighting.js',
  'engine/src/shadows.js',
  'engine/src/light-objects.js',
  'engine/src/mat4.js',
  'engine/src/material.js',
  'engine/src/matrix.js',
  'engine/src/paint.js',
  'engine/src/parts.js',
  'engine/src/path.js',
  'engine/src/pick.js',
  'engine/src/png-decode.js',
  'engine/src/png.js',
  'engine/src/project.js',
  'engine/src/random.js',
  'engine/src/raster/cpu.js',
  'engine/src/raster/material.js',
  'engine/src/resolution.js',
  'engine/src/scene-schema.js',
  'engine/src/camera-animation.js',
  'engine/src/shader-pack.js',
  'engine/src/shapes.js',
  'engine/src/silhouette.js',
  'engine/src/state-machine.js',
  'engine/src/stroke.js',
  'engine/src/timeline-events.js',
  'engine/src/style.js',
  'engine/src/units.js',
  'engine/src/xml.js',
  'engine/src/voxel-shapes.js',
  'engine/src/voxel-pack.js',
  'engine/src/voxel-models.js',
  'engine/src/voxel-blocks.js',
  'engine/src/voxel-light.js',
  'engine/src/voxel-minecraft.js',
  'engine/src/voxel-terrain.js',
  'engine/src/voxel.js',
  'runtime/backend-webgl2.js',
  'runtime/game.js',
  'runtime/shader-pack-gl.js',
  'app/svg-images.js',
  'app/input/lux-pad-input.js',
  'app/vendor/lux-pad.js',
  'app/vendor/lux-pad-LICENSE.txt',
  'app/vendor/lux-pad-THIRD_PARTY_NOTICES.md',
  'integrations/lilis/index.js',
  'integrations/lilis/coordinates.js',
  'integrations/lilis/physics-3d.js',
  'integrations/lilis/level.js',
  'integrations/lilis/renderer.js',
  'integrations/lilis/game-api.js',
  'integrations/lilis/LILIS-ENGINE-LICENSE.md',
];

/** URL of a vendored Setpiece source file relative to this module. */
export function setpieceVendorUrl(path) {
  return new URL(`../../${path}`, import.meta.url).href;
}

export function liliProjectFiles(sceneName = 'Setpiece Game', { scriptEntry = null } = {}) {
  const safeName = String(sceneName || 'Setpiece Game')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'setpiece-game';

  const gameSource = `import {
  createGameCore,
  createGameLoop,
  createEntityList,
  createLevelLoader,
} from 'lilis-engine';
import {
  createSetpiecePlugin,
  createSetpiecePhysicsPlugin,
  createSetpieceGameApi,
  createSetpieceTriggerPlugin,
  createSetpieceLevels,
} from './vendor/setpiece/integrations/lilis/index.js';
import { createUserPlugin } from './user-plugin.js';
import { createCameraRigState, cameraRigBaseMatricesFromScene } from './vendor/setpiece/engine/src/camera-rig.js';
import { createLuxPadInput } from './vendor/setpiece/app/input/lux-pad-input.js';

const sceneUrl = new URL('./scene.json', import.meta.url).href;
const response = await fetch(sceneUrl);
if (!response.ok) throw new Error(\`scene load failed: \${response.status}\`);
const scene = await response.json();
const { levels, player, startLevel } = createSetpieceLevels(scene);
const entities = createEntityList();
if (player) entities.addChild(player);
const levelLoader = createLevelLoader(entities, levels, {
  defaultLevel: startLevel,
  player,
});
const game = createGameCore({ plugins: [] });
const width = Number(globalThis.__SETPIECE_WIDTH__) || undefined;
const height = Number(globalThis.__SETPIECE_HEIGHT__) || undefined;
const shared = { padActions: {} };
const cameraRig = createCameraRigState({
  attachments: scene.attachments || [],
  cameraTurnConfig: scene.play?.cameraTurn,
  baseMatrices: cameraRigBaseMatricesFromScene(scene),
});
const renderer = createSetpiecePlugin(entities, {
  scene,
  sceneUrl,
  container: document.getElementById('game'),
  width,
  height,
  cameraRig,
});
const physics = createSetpiecePhysicsPlugin(entities, {
  scene,
  gravity: scene.play?.gravity,
  groundY: scene.play?.groundY ?? 0,
  fixedStep: scene.play?.fixedStep ?? 1 / 60,
  cameraRig,
  getPadActions: () => shared.padActions || {},
  getActiveCameraId: () => renderer.cameraState().cameraId,
  getCameraMatrix: () => renderer.cameraState().camera.matrix,
  isInputLocked: () => renderer.inputLocked?.() === true,
});
const luxInput = createLuxPadInput({ config: scene.input });
const api = createSetpieceGameApi({
  scene,
  entities,
  gameCore: game,
  renderer,
  physics,
  levelLoader,
  player,
});
const triggers = createSetpieceTriggerPlugin(api);
renderer.setTimelineActionHandler((event) => api.runTimelineAction(event));
const user = createUserPlugin(api);
const inputPlugin = {
  types: ['setpiece-input'],
  tickPriority: 20,
  tick() { shared.padActions = luxInput.readActions() || {}; },
};
const manual = globalThis.__SETPIECE_MANUAL__ === true;
const plugins = [inputPlugin, renderer, physics, triggers, levelLoader, user];
if (!manual) plugins.push(createGameLoop());
for (const plugin of plugins) game.addPlugin(plugin);
await game.mount();

const timing = (ms, index) => ({
  delta: ms,
  lifespan: ms * (index + 1),
  frameCount: index,
  startTime: 0,
  lastTick: index * ms,
  tickStart: index * ms,
});
const tickPlugins = plugins
  .filter((plugin) => typeof plugin?.tick === 'function')
  .sort((a, b) => (a.tickPriority || 0) - (b.tickPriority || 0));
async function step(ms = 1000 / 60, count = 1) {
  for (let index = 0; index < count; index++) {
    const clock = timing(ms, index);
    for (const plugin of tickPlugins) await plugin.tick(clock);
    await api.whenIdle();
    renderer.render(clock);
  }
  return api.state();
}

globalThis.setpiece = Object.assign(api, {
  game,
  renderer,
  physics,
  levelLoader,
  step,
  render: () => renderer.render(),
  input: luxInput,
  cameraRig,
  manual,
});
globalThis.__setpieceReady = true;
`;

  const scriptModulePath = scriptEntry ? `./${String(scriptEntry).replace(/^\/+/, '')}` : null;
  const userPlugin = scriptModulePath
    ? `// Generated adapter for the project's local script entry.
// Edit the script file itself or replace this adapter with custom game logic.
import * as scriptModule from ${JSON.stringify(scriptModulePath)};
const factory = scriptModule.createScript || scriptModule.createUserPlugin || scriptModule.default;
export function createUserPlugin(api) {
  if (typeof factory === 'function') {
    return factory(api) || { types: ['user'], mount() {}, tick() {}, unmount() {} };
  }
  if (factory && typeof factory === 'object') return factory;
  return { types: ['user'], mount() {}, tick() {}, unmount() {} };
}
`
    : `// Default slice user plugin: reacts to a loading-zone trigger through the
// public API. Replace this file with your own game logic.
export function createUserPlugin(api) {
  const offs = [];
  return {
    types: ['user'],
    mount() {
      offs.push(api.on('triggerenter', (event) => {
        const actor = api.player();
        if (!actor) return;
        actor.lastTrigger = event.name || event.triggerId || 'trigger';
        if (event.triggerId === 'loading-zone' || /loading/i.test(String(event.name || ''))) {
          actor.lastLoadingZone = true;
          api.triggerAnimation(api.scene?.play?.playerObjectId || actor.id, 'trigger');
        }
      }));
    },
    unmount() {
      for (const off of offs.splice(0)) {
        if (typeof off === 'function') off();
      }
    },
    tick() {},
  };
}
`;

  const indexHtml = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <link rel="icon" href="data:,">
  <title>${String(sceneName || 'Setpiece Game').replace(/[<>&]/g, '')}</title>
  <style>
    html, body { margin: 0; height: 100%; background: #0b0c0e; overflow: hidden; }
    #game { position: relative; width: 100vw; height: 100vh; }
    #game canvas { display: block; width: 100%; height: 100%; }
  </style>
</head>
<body>
  <div id="game"></div>
  <script type="module" src="./game.bundle.js"></script>
</body>
</html>
`;

  const packageJson = JSON.stringify({
    name: safeName,
    private: true,
    type: 'module',
    scripts: {
      build: 'node build.mjs',
      start: 'node serve.mjs',
    },
    dependencies: {
      'lilis-engine': LILIS_ENGINE_VERSION,
      'lux-pad': '0.2.0',
      jabr: '^0.4.7',
      'tiny-emitter': '^2.1.0',
      sandhands: '^1.8.9',
    },
    devDependencies: {
      esbuild: '^0.28.2',
    },
  }, null, 2);

  const serveSource = `import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';

const port = Number(process.argv[2] || process.env.PORT || 4180);
const root = process.cwd();
const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.css': 'text/css; charset=utf-8',
};
createServer(async (request, response) => {
  try {
    const url = new URL(request.url, \`http://\${request.headers.host}\`);
    const relative = url.pathname === '/' ? '/index.html' : decodeURIComponent(url.pathname);
    const full = normalize(join(root, relative));
    if (!full.startsWith(root)) throw new Error('forbidden');
    const bytes = await readFile(full);
    response.writeHead(200, { 'content-type': types[extname(full).toLowerCase()] || 'application/octet-stream' });
    response.end(bytes);
  } catch {
    response.writeHead(404, { 'content-type': 'text/plain' });
    response.end('not found');
  }
}).listen(port, () => console.log(\`http://localhost:\${port}\`));
`;

  const readme = `# ${sceneName}

Exported from Setpiece for Lili's Game Engine.

## Run

\`\`\`sh
npm install
npm run build
npm start
\`\`\`

Open the printed URL. \`npm run build\` bundles \`game.js\` and its imports
(including \`lilis-engine\` pinned to ${LILIS_ENGINE_VERSION}) into \`game.bundle.js\`.

## Files

- \`scene.json\` and \`assets/\`: the Setpiece scene document and its assets.
- \`game.js\`: composes \`createGameLoop\`, the Setpiece renderer plugin, the
  deterministic 3D physics plugin, the trigger/level plugin and \`user-plugin.js\`.
- \`user-plugin.js\`: replace with game logic. Use the \`api\` object passed to
  \`createUserPlugin(api)\` (\`player()\`, \`getEntity()\`, \`setPosition()\`,
  \`setVisible()\`, \`loadLevel()\`, \`triggerAnimation()\`, \`on()\`, ...).${scriptModulePath ? `\n  This export adapts the project script at \`${String(scriptEntry)}\`; edit that\n  file to change the game or replace this adapter with custom code.` : ''}
- \`vendor/setpiece/\`: engine and integration modules used by the project,
  including the vendored Lux-Pad 0.2.0 bundle and its MIT/SDL notices.

## Manual stepping

Set \`globalThis.__SETPIECE_MANUAL__ = true\` before loading \`game.bundle.js\`
to skip the rAF game loop and advance deterministically with
\`await setpiece.step(milliseconds, steps)\`. \`globalThis.setpiece\` exposes the
public API and the mounted plugins.

## License

This project depends on Lili's Game Engine (ESMIT / MESMV). Its license is
reproduced in \`THIRD_PARTY_NOTICES.md\` and \`vendor/setpiece/integrations/lilis/LILIS-ENGINE-LICENSE.md\`.
`;

  // Jabr imports node's fs/util at module load even though the browser build
  // never calls syncToJSON. Provide tiny shims so esbuild can bundle the CJS
  // dependency for the browser instead of failing on Node builtins.
  const buildSource = `import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('.', import.meta.url));
await build({
  entryPoints: [root + 'game.js'],
  bundle: true,
  format: 'esm',
  outfile: root + 'game.bundle.js',
  alias: {
    fs: root + 'vendor/shim/fs.js',
    util: root + 'vendor/shim/util.js',
  },
});
`;

  const fsShim = `export function readFileSync() {
  throw new Error('fs is not available in the browser');
}
export function writeFileSync() {}
export default { readFileSync, writeFileSync };
`;

  const utilShim = `export function inspect(value) {
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}
export default { inspect };
`;

  return {
    gameSource,
    userPlugin,
    indexHtml,
    packageJson: `${packageJson}\n`,
    buildSource,
    fsShim,
    utilShim,
    serveSource,
    readme,
  };
}
