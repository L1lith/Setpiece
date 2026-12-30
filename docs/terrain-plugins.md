# Terrain generation plugins

Voxel objects support whole-volume terrain generation through deterministic JavaScript plugins. The World-style generator list lives in **Voxel Studio → Terrain**; two built-in plugins ship with the editor and users can add any number of project-local `.js`/`.mjs` files.

## Built-in plugins

| Plugin id | Name | Source inspiration | What it implements here |
| --- | --- | --- | --- |
| `terrain-diffusion` | Terrain Diffusion | [xandergos/terrain-diffusion](https://github.com/xandergos/terrain-diffusion) (MIT), procedural synthetic-map stage | Five Perlin fBm fields (elevation, temperature, temperature spread, precipitation, precipitation spread), empirical quantile mapping to controlled distributions, climate presets, lapse cooling, coarse-to-fine diffusion smoothing, slope-weighted detail restoration, terraces and stratified desert bands. Learned neural checkpoints are Python/PyTorch weights and are not bundled, so this plugin runs the repository's procedural/refinement pipeline offline in the browser. |
| `realistic-terrain` | Realistic Terrain Generation | [whichonespink44/Realistic-Terrain-Generation](https://github.com/whichonespink44/Realistic-Terrain-Generation) (GPL-3.0) | Original JavaScript implementation of RTG's terrain-shaping ideas: continental land/ocean balance and coastal detail, regional climate, erosion, ridge/upland/plateau masks, jittered-cell Voronoi rivers with valley shoulders, lakes/oceans, beaches, snow lines, rock slopes, mesa terracotta strata and sparse oak tree decoration. No Java source is copied. |

Both plugins are ordinary plugin files in `app/terrain-plugins/` and use the same public context/output contract as user plugins.

## Adding a plugin in the editor

1. Open a voxel object in Voxel Studio and choose the **Terrain** tab.
2. Select **Add plugin…** and pick one or more `.js`/`.mjs` files. Each file is stored in the project at `scripts/terrain/<name>.js`.
3. Choose the plugin in the Generator dropdown, adjust its declared parameters, size (X/Y/Z, 1–512 each), and seed, then press **Generate**.
4. Generation replaces the object's volume with the generated terrain in one undo step. The previous volume is restored by **Undo**; the plugin id/name/path, seed, dimensions and parameter values are stored as `object.terrain` in `scene.json`.
5. Project saves, ZIP bundles and Lili exports include the `scripts/terrain/` files. The Files dialog can edit them too, since they are ordinary project scripts under `scripts/`.

Plugin files under `scripts/terrain/lib/` are *not* loaded as plugin entry modules; use them for helpers imported with relative specifiers from a top-level plugin file. Bad files are reported in the Terrain panel without removing valid plugins or the built-ins. Duplicate ids are rejected.

Existing voxel undo/redo snapshots include terrain metadata, and a project re-open restores the generated volume and, on re-entering Voxel Studio, the generator/seed/size/parameters recorded in `object.terrain`.

## Plugin module contract

```js
// scripts/terrain/my-terrain.js
export default {
  apiVersion: 1,
  id: 'my-terrain',              // lowercase slug, required/uniquely identified
  name: 'My Terrain',            // shown in the Generator dropdown
  description: '...',            // shown under the dropdown
  author: 'You',
  version: '1.0.0',
  parameters: [
    { key: 'layer', label: 'Layer', type: 'number', min: 1, max: 16, step: 1, default: 2 },
  ],
  generate(ctx) {
    const cells = [];
    const layers = Math.round(ctx.params.layer);
    for (let z = 0; z < ctx.depth; z += 1) {
      for (let x = 0; x < ctx.width; x += 1) {
        for (let y = 0; y < Math.min(layers, ctx.height); y += 1) {
          cells.push({ x, y, z, block: ctx.blocks.grass });
        }
      }
    }
    return { cells };
  },
};
```

Accepted exports: `export default plugin`, `export const terrainPlugin = ...`, `export const plugins = [...]`, or a default/exported factory function `({ apiVersion, path, source }) => plugin` (may return a plugin or array and may be async). A module with a top-level exported `generate` function is also accepted as a single plugin. A file may export an array to register several generators at once. Calling `generate(ctx)` may return a Promise; the editor awaits it before applying the volume.

### Parameters

Each `parameters` entry renders a control in the Terrain panel. Supported types and coercion:

| `type` | Extra fields | Default/validation |
| --- | --- | --- |
| `number` | `min`, `max`, `step` | Numeric input; coerced and clamped. |
| `range` | `min`, `max`, `step` | Slider plus numeric readout; coerced and clamped. |
| `select` | `options` (`['a', 'b']` or `{value,label}`) | Dropdown; invalid value falls back to `default`/first option. |
| `checkbox` | — | Boolean; `'false'`/`'0'`/`'off'`/`'no'` strings coerce to false. |
| `color` | — | `<input type="color">`; normalized to `#rrggbb`. |
| `text` | — | Text input; string truncated to 4000 chars. |

Common fields: `key` (required, `/^[A-Za-z_][A-Za-z0-9_-]{0,47}$/`, unique), `label`, `help`, `default`. Parameters are resolved through the plugin's own defaults before `generate` runs, so `ctx.params` is complete and deterministic.

### Generation context

`generate(ctx)` receives:

| Field | Meaning |
| --- | --- |
| `apiVersion` | `1` |
| `seed` | Unsigned 32-bit seed normalized from the panel/API. |
| `width`, `height`, `depth`, `dimensions` | Requested grid size. Coordinates are `x ∈ [0,width)`, `y ∈ [0,height)` (bottom to top), `z ∈ [0,depth)`. |
| `params` | Coerced parameter values keyed by parameter `key`. |
| `blocks` | Common built-in block ids (`grass`, `dirt`, `stone`, `sand`, `redSand`, `gravel`, `clay`, `water`, `ice`, `packedIce`, `snow`, `oakLog`, `oakLeaves`, `moss`, `terracotta`, `bedrock`, etc.). Any block id or `#rrggbb` color is accepted in output cells. |
| `noise` | Deterministic seeded helpers (below), already mixed with `ctx.seed`; pass an optional `salt` (number/string) to decorrelate fields. |
| `rng(salt?)` | Deterministic PRNG from the context seed: `next()`, `float(min,max)`, `int(min,max)`, `chance(p)`, `pick(list)`, `fork(salt)`. |
| `math` | `clamp(v,min,max)`, `lerp(a,b,t)`, `mix`, `smoothstep(e0,e1,v)`, `saturate(v)`. |
| `maxCells`, `maxDimension` | Current limits: 1,000,000 output cells, 512 cells per axis. |

Noise API:

- `ctx.noise.perlin2(x, y, salt?)` — classic gradient noise in about `[-1, 1]`.
- `ctx.noise.value2(x, y, salt?)` — smooth value noise in `[-1, 1]`.
- `ctx.noise.fbm2(x, y, { salt, frequency, octaves, lacunarity, gain })` — fractal Perlin sum in `[-1, 1]`; `frequency` scales coordinates, `lacunarity` defaults to 2, `gain` to 0.5.
- `ctx.noise.ridged2(x, y, { salt, frequency, octaves, lacunarity, gain })` — ridged multifractal in `[0, 1]`; high values are mountain crests.
- `ctx.noise.cellular2(x, y, { salt, jitter })` — jittered-grid Voronoi in cell units. Returns `{ f1, f2, edge, cellX, cellY, siteX, siteY, id }`, where `edge` is distance to the nearest cell boundary. Divide world coordinates by the desired cell spacing to place river networks; `jitter` defaults to 0.7.
- `ctx.noise.hash2(x, y, salt?)` — deterministic hash in `[0, 1)`.

Use `ctx.noise`/`ctx.rng` rather than `Math.random()` or wall-clock time so the same seed and parameters reproduce the same volume bit-for-bit. The editor yields one frame before calling generation, then awaits the returned result; very large grids still run on the main thread.

### Output contract

Return `{ cells: [...] }` or `{ dimensions, palette, cells, cellSize?, faces? }`:

- Semantic cells: `{ x, y, z, block: 'minecraft:grass_block' }` (or `color: '#rrggbb'`). The host builds the palette in first-seen order.
- Palette-indexed cells: `{ x, y, z, c: index }` with `palette: [blockOrColor, ...]`.
- Optional cell `shape`/`s`: a voxel shape code such as `'slab'`, `'slab_top'`, or `'slope:+x:2'`.
- `dimensions` defaults to the requested size; if returned it must still fit the 512-axis and 2,000,000-grid-cell limits.
- Out-of-bounds cells, missing palette indices, extra palette slots and unknown plugin signatures throw clear errors that appear in the Terrain panel.
- Optional `faces` is copied onto the volume, matching the voxel face-override format.

Manual brushes/edits after generation keep `object.terrain` as provenance of the last generated configuration; they do not rewrite it.

## Programmatic API (`window.__scene3d`)

- `terrainPlugins()` — serializable summaries of loaded plugins (parameters/defaults, builtin/path flags).
- `terrainPluginState()` — `{ plugins, errors, loading, last }`.
- `refreshTerrainPlugins({ rescan })` — reload built-ins and `scripts/terrain/` modules.
- `importTerrainPluginFile(file)` / `importTerrainPluginText(name, source)` — save a plugin under `scripts/terrain/` and reload the catalogue.
- `generateVoxelTerrain({ objectId, pluginId, seed, dimensions, params })` — async generation with one undo step; returns `{ objectId, pluginId, pluginName, seed, dimensions, cells, palette, elapsedMs, metadata, digest }`.

The pure contract lives in `engine/src/voxel-terrain.js`; the built-in modules and project-file catalogue are in `app/terrain-plugins/`. `node tools/terrain-check.mjs` covers the API, both built-ins, panel upload/generation/undo/redo, snapshots, relative helper imports and error isolation.
