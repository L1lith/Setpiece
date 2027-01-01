# Terrain generation plugins

Voxel objects support whole-volume terrain generation through deterministic JavaScript plugins. The generator list lives in **Voxel Studio → Terrain**; two built-in plugins ship with the editor and users can add any number of project-local `.js`/`.mjs` files.

## Infinite preview, live world preview and origin selection

The Terrain panel shows a live top-down map of the selected generator around the requested world origin. The map is a lazy, world-space tiled preview, not a static thumbnail: panning in X and Z loads new tiles as the view moves, and there is no fixed map boundary. The preview uses level-of-detail tiles (1, 2, 4 or 8 world cells per sample) and keeps a bounded cache so panning stays responsive. Map colours use the block model's top-face texture average multiplied by its tint (grass `#79c05a`, leaves `#77ab2f`, water `#3f76e4`, …), matching the tinted voxel world view instead of raw grey texture averages or side-face colours.

- **Pan:** drag the map outside the selection box (both X and Z directions), or Shift/right-drag anywhere. The selection keeps its screen position while its world origin follows the view, and the world view live-updates as you pan. Wheel and the `−` / `+` buttons zoom; **Center** recenters the map on the selection; double-clicking places the selection at that world position.
- **Selection:** drag inside the selection box to move it, drag any of its four corner handles to resize X/Z, or edit the **Origin** X/Y/Z inputs. Origin is the world-space centre of the selected volume. **Size** X/Y/Z selects the generated box dimensions (1–512 per axis; current grid limit 16,000,000 cells, output limit 4,000,000 cells). The selection rectangle shows exactly which world region `Generate` will commit.
- **Live preview:** changing the plugin, seed, parameter, origin or size — or panning/moving/resizing the map selection — regenerates the volume in the background (debounced, single-flight) and applies it to the voxel object in the world view without touching undo history or project-dirty state. The status line reports `Live <size> @ <origin> · <cells> · <ms>`.
- **Generate:** commits the live-previewed volume (or generates it directly if no preview ran) in one undo step and stores `object.terrain` (`origin`, plugin id/seed/dimensions/params), so re-entering Voxel Studio restores the same world region. **Undo** restores the volume from before the live-preview session started; leaving the Terrain tool also commits any uncommitted live preview in one undo step. Increasing Size around the same origin expands the selection; both built-ins are world-space stable, so every world cell from the smaller volume is preserved in the larger one.
- **Descriptions:** generator and parameter descriptions are hover `title` tooltips (on the dropdown, parameter labels/rows and preview canvas) rather than permanent paragraph blocks in the panel.

## Built-in plugins

| Plugin id | Name | Source inspiration | What it implements here |
| --- | --- | --- | --- |
| `terrain-diffusion` | Terrain Diffusion | [xandergos/terrain-diffusion](https://github.com/xandergos/terrain-diffusion) (MIT), procedural synthetic-map stage | Five Perlin fBm fields (elevation, temperature, temperature spread, precipitation, precipitation spread), analytic normal-CDF quantile mapping, climate presets, lapse cooling, fixed-support diffusion smoothing, slope-weighted detail restoration, terraces and stratified desert bands. Learned neural checkpoints are Python/PyTorch weights and are not bundled, so this plugin runs the repository's procedural/refinement pipeline offline in the browser. |
| `realistic-terrain` | Realistic Terrain Generation | [whichonespink44/Realistic-Terrain-Generation](https://github.com/whichonespink44/Realistic-Terrain-Generation) (GPL-3.0) | Original JavaScript implementation of RTG's terrain-shaping ideas: continental land/ocean balance and coastal detail, regional climate, erosion, ridge/upland/plateau masks, jittered-cell Voronoi rivers with valley shoulders, lakes/oceans, beaches, snow lines, rock slopes, mesa terracotta strata and sparse oak tree decoration. All noise wavelengths are fixed in world units, so preview, origin shifts and expanded selections sample the same continuous landscape. No Java source is copied. |

Both plugins are ordinary plugin files in `app/terrain-plugins/` and use the same public context/output/preview contract as user plugins.

## Adding a plugin in the editor

1. Open a voxel object in Voxel Studio and choose the **Terrain** tab.
2. Select **Add plugin…** and pick one or more `.js`/`.mjs` files. Each file is stored in the project at `scripts/terrain/<name>.js`.
3. Choose the plugin in the Generator dropdown, adjust its declared parameters, Origin X/Y/Z, Size X/Y/Z (1–512 each), and seed. Every edit live-updates the voxel volume in the world view; press **Generate** when you are done to commit it in one undo step.
4. Commit replaces the object's volume with the generated terrain in one undo step. The previous volume is restored by **Undo**; the plugin id/name/path, seed, origin, dimensions and parameter values are stored as `object.terrain` in `scene.json`.
5. Project saves, ZIP bundles and Lili exports include the `scripts/terrain/` files. The Files dialog can edit them too, since they are ordinary project scripts under `scripts/`.

Plugin files under `scripts/terrain/lib/` are *not* loaded as plugin entry modules; use them for helpers imported with relative specifiers from a top-level plugin file. Bad files are reported in the Terrain panel without removing valid plugins or the built-ins. Duplicate ids are rejected.

Existing voxel undo/redo snapshots include terrain metadata, and a project re-open restores the generated volume and, on re-entering Voxel Studio, the generator/seed/origin/size/parameters recorded in `object.terrain`.

## Plugin module contract

```js
// scripts/terrain/my-terrain.js
export default {
  apiVersion: 1,
  id: 'my-terrain',              // lowercase slug, required/uniquely identified
  name: 'My Terrain',            // shown in the Generator dropdown
  description: '...',            // shown as a hover tooltip on the dropdown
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
        const wx = ctx.worldX(x);
        const wz = ctx.worldZ(z);
        if (ctx.noise.value2(wx * 0.1, wz * 0.1, 'mask') < 0) continue;
        for (let y = 0; y < Math.min(layers, ctx.height); y += 1) {
          cells.push({ x, y, z, block: ctx.blocks.grass });
        }
      }
    }
    return { cells };
  },
  preview(ctx) {
    // Optional synchronous map hook. Return world top Y and surface block per sample.
    const tops = new Float32Array(ctx.width * ctx.depth);
    const blocks = new Array(ctx.width * ctx.depth);
    for (let z = 0; z < ctx.depth; z += 1) {
      for (let x = 0; x < ctx.width; x += 1) {
        const index = z * ctx.width + x;
        tops[index] = 0;
        blocks[index] = ctx.blocks.grass;
      }
    }
    return { width: ctx.width, depth: ctx.depth, tops, blocks };
  },
};
```

Accepted exports: `export default plugin`, `export const terrainPlugin = ...`, `export const plugins = [...]`, or a default/exported factory function `({ apiVersion, path, source }) => plugin` (may return a plugin or array and may be async). A module with a top-level exported `generate` function is also accepted as a single plugin. A file may export an array to register several generators at once. Calling `generate(ctx)` may return a Promise; the editor awaits it before applying the volume.

### Parameters

Each `parameters` entry renders a control in the Terrain panel. `help` text becomes a hover tooltip on the parameter row, label and control instead of a visible paragraph. Supported types and coercion:

| `type` | Extra fields | Default/validation |
| --- | --- | --- |
| `number` | `min`, `max`, `step` | Numeric input; coerced and clamped. |
| `range` | `min`, `max`, `step` | Slider plus numeric readout; coerced and clamped. |
| `select` | `options` (`['a', 'b']` or `{value,label}`) | Dropdown; invalid value falls back to `default`/first option. |
| `checkbox` | — | Boolean; `'false'`/`'0'`/`'off'`/`'no'` strings coerce to false. |
| `color` | — | Shared bespoke colour picker backed by a hidden `<input type="color">`; normalized to `#rrggbb`. |
| `text` | — | Text input; string truncated to 4000 chars. |

Common fields: `key` (required, `/^[A-Za-z_][A-Za-z0-9_-]{0,47}$/`, unique), `label`, `help`, `default`. Parameters are resolved through the plugin's own defaults before `generate` runs, so `ctx.params` is complete and deterministic.

### Generation context

`generate(ctx)` receives:

| Field | Meaning |
| --- | --- |
| `apiVersion` | `1` |
| `seed` | Unsigned 32-bit seed normalized from the panel/API. |
| `origin` | World-space centre of the generated volume, normalized integer `[x, y, z]`. |
| `minOrigin` | World coordinate of local cell `(0,0,0)`: `origin - floor(dimensions / 2)` per axis. |
| `worldX(x)`, `worldY(y)`, `worldZ(z)` | Convert local cell indices to integer world coordinates. Use these instead of raw `x`/`z` so origin shifts and expanded selections stay aligned. |
| `width`, `height`, `depth`, `dimensions` | Requested grid size. Coordinates are `x ∈ [0,width)`, `y ∈ [0,height)` (bottom to top), `z ∈ [0,depth)`. |
| `params` | Coerced parameter values keyed by parameter `key`. |
| `blocks` | Common built-in block ids (`grass`, `dirt`, `stone`, `sand`, `redSand`, `gravel`, `clay`, `water`, `ice`, `packedIce`, `snow`, `oakLog`, `oakLeaves`, `moss`, `terracotta`, `bedrock`, etc.). Any block id or `#rrggbb` color is accepted in output cells. |
| `noise` | Deterministic seeded helpers (below), already mixed with `ctx.seed`; pass an optional `salt` (number/string) to decorrelate fields. |
| `rng(salt?)` | Deterministic PRNG from the context seed: `next()`, `float(min,max)`, `int(min,max)`, `chance(p)`, `pick(list)`, `fork(salt)`. |
| `math` | `clamp(v,min,max)`, `lerp(a,b,t)`, `mix`, `smoothstep(e0,e1,v)`, `saturate(v)`. |
| `maxCells`, `maxDimension` | Current limits: 4,000,000 output cells, 512 cells per axis (16,000,000 grid cells per generation). |

Noise API:

- `ctx.noise.perlin2(x, y, salt?)` — classic gradient noise in about `[-1, 1]`.
- `ctx.noise.value2(x, y, salt?)` — smooth value noise in `[-1, 1]`.
- `ctx.noise.fbm2(x, y, { salt, frequency, octaves, lacunarity, gain })` — fractal Perlin sum in `[-1, 1]`; `frequency` scales coordinates, `lacunarity` defaults to 2, `gain` to 0.5.
- `ctx.noise.ridged2(x, y, { salt, frequency, octaves, lacunarity, gain })` — ridged multifractal in `[0, 1]`; high values are mountain crests.
- `ctx.noise.cellular2(x, y, { salt, jitter })` — jittered-grid Voronoi in cell units. Returns `{ f1, f2, edge, cellX, cellY, siteX, siteY, id }`, where `edge` is distance to the nearest cell boundary. Divide world coordinates by the desired cell spacing to place river networks; `jitter` defaults to 0.7.
- `ctx.noise.hash2(x, y, salt?)` — deterministic hash in `[0, 1)`.

Use `ctx.noise`/`ctx.rng` rather than `Math.random()` or wall-clock time so the same seed, parameters and world origin reproduce the same volume bit-for-bit. For infinite previews and later expansion, derive all fields from `ctx.worldX(x)` / `ctx.worldZ(z)` with wavelengths fixed in world units rather than from `ctx.width`/`ctx.depth`.

### Preview hook (optional)

`preview(ctx)` is an optional, synchronous map hook. Without it, the panel still gives a live map by running a bounded `generate()` sample (reported as `fallback: true`), but a real `preview(ctx)` keeps panning fast and exact. Preview context adds:

| Field | Meaning |
| --- | --- |
| `width`, `depth` | Preview sample count (1–128; the panel uses 48×48 tiles). |
| `height` | Current Size Y (vertical scale) used by the generator. |
| `origin` | Tile centre `[x, y, z]`. |
| `worldWidth`, `worldDepth`, `stepX`, `stepZ` | World extent covered by the tile and the cell spacing between samples (1/2/4/8 LOD). |
| `minX`, `minZ`, `maxX`, `maxZ` | World coordinate extent of the tile. |
| `worldX(x)`, `worldZ(z)` | World coordinate of sample `(x, z)`: `minX + x * stepX`, `minZ + z * stepZ`. |

Return `{ width, depth, tops, blocks }` where `tops` is the world Y of the visible column top (water surface over oceans) and `blocks` is a block id or `#rrggbb` colour per sample. `{ width, depth, columns: [{ x, z, top, block }] }` is also accepted. Preview should be cheap and deterministic at any world coordinate; async is awaited, but synchronous is preferred for real-time panning. Built-ins implement `preview()` by sharing their world-space column profile with `generate()`, so preview blocks/tops match generated columns exactly at step 1.

### Output contract

Return `{ cells: [...] }` or `{ dimensions, palette, cells, cellSize?, faces? }`:

- Semantic cells: `{ x, y, z, block: 'minecraft:grass_block' }` (or `color: '#rrggbb'`). The host builds the palette in first-seen order.
- Palette-indexed cells: `{ x, y, z, c: index }` with `palette: [blockOrColor, ...]`.
- Optional cell `shape`/`s`: a voxel shape code such as `'slab'`, `'slab_top'`, or `'slope:+x:2'`.
- `dimensions` defaults to the requested size; if returned it must still fit the 512-axis and 16,000,000-grid-cell limits (output capped at 4,000,000 cells).
- Out-of-bounds cells, missing palette indices, extra palette slots and unknown plugin signatures throw clear errors that appear in the Terrain panel.
- Optional `faces` is copied onto the volume, matching the voxel face-override format.

Manual brushes/edits after generation keep `object.terrain` as provenance of the last generated configuration; they do not rewrite it.

## Programmatic API (`window.__scene3d`)

- `terrainPlugins()` — serializable summaries of loaded plugins (parameters/defaults, builtin/path flags and `hasPreview`).
- `terrainPluginState()` — `{ plugins, errors, loading, last }`.
- `refreshTerrainPlugins({ rescan })` — reload built-ins and `scripts/terrain/` modules.
- `importTerrainPluginFile(file)` / `importTerrainPluginText(name, source)` — save a plugin under `scripts/terrain/` and reload the catalogue.
- `generateVoxelTerrain({ objectId, pluginId, seed, origin, dimensions, params })` — async generation with one undo step; returns `{ objectId, pluginId, pluginName, seed, origin, dimensions, cells, palette, elapsedMs, metadata, digest }`.
- `previewVoxelTerrain({ pluginId, seed, origin, dimensions, worldWidth, worldDepth, width, depth, params })` — sample a preview tile and return RGBA `colors`, `tops`, `blocks`, `fallback` and timing.
- `previewVoxelTerrainInWorld({ objectId, pluginId, seed, origin, dimensions, params })` — generate and apply a live preview volume to the object without history; returns the same fields as `generateVoxelTerrain` plus `live: true`.
- `commitTerrainLivePreview({ objectId })` — commit an active live-preview session in one undo step and store `object.terrain`.
- `terrainLivePreviewState()` — `{ active, objectId, metadata, token }` for the current uncommitted live preview.

The pure contract lives in `engine/src/voxel-terrain.js`; the built-in modules and project-file catalogue are in `app/terrain-plugins/`. Opening the Terrain tool on a blank/uncommitted voxel generates a live world preview immediately (no field edit needed); subsequent edits, pans and selection drags live-update it. `node tools/terrain-check.mjs` (97 assertions) covers the API, world origin/expansion alignment, raised limits, preview parity and fallback and tinted map colours, both built-ins, automatic first preview, texture-layer readiness before Generate resolves, live world updates on input/pan/selection/corner-resize, a 264,033-cell volume whose `measure()` lighting/emitter scan stays ~0.1 ms, Generate/undo commit semantics, uploads, undo/redo, snapshots, relative helper imports and error isolation.
