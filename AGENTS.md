# AGENTS.md

Renderer for Inkscape SVG documents, measured against Inkscape itself, working
toward realtime display and later 3D placement of the same artwork.

Basis: [ProGPU](https://github.com/wieslawsoltes/ProGPU) is the algorithmic
reference (`vendor/ProGPU-main`). It has **no SVG document renderer** — only
path-data parsing plus a GPU substrate. Its reusable part is the compute
rasterizer: `src/ProGPU.Backend/Shaders/PathRasterizer.wgsl` (analytic winding +
supersampled coverage) with `PathRecord`/`Segment` storage buffers and an atlas
sampled by integer offset. Everything above that is ours.

## Performance goal

The target is **60+ FPS at all times**: idle, orbiting, camera drags, timeline
playback, state-machine Play and part editing. The only accepted exceptions are
one-time load/bake frames, explicit full-resolution exports, the single
full-quality re-bake after finishing a part drag or animation, and the
deterministic software (SwiftShader) CI fallback, which is not product
performance. When an interaction cannot hold the budget, adapt internal work
(render resolution, texture bucket, tessellation) rather than allowing the UI
to drop to single-digit frame rates, and record the measurement in the relevant
doc.

## Documentation map

`AGENTS.md` is intentionally a short orientation file. Load only the topic docs needed for the task:

- **Architecture, layout, data flow, coordinate spaces, 3D placement, resolution:** [`docs/architecture.md`](docs/architecture.md)
- **Commands and browser-check recipes:** [`docs/commands.md`](docs/commands.md)
- **Runtime backends, Play and Lili playback:** [`docs/runtime.md`](docs/runtime.md)
- **Scene editor, outliner, cameras, timeline, export, undo, gizmo:** [`docs/scene-editor.md`](docs/scene-editor.md)
- **HDRI, world lighting, material graph:** [`docs/lighting-materials.md`](docs/lighting-materials.md)
- **Voxel Studio, voxel data/meshing, shader packs, light fields, ray tracing:** [`docs/voxel.md`](docs/voxel.md)
- **Terrain generation plugin API, infinite preview/origin selection, built-ins, uploads:** [`docs/terrain-plugins.md`](docs/terrain-plugins.md)
- **Project documents, storage, bundles:** [`docs/projects.md`](docs/projects.md)
- **Testing protocol, probes/checks, environment:** [`docs/testing.md`](docs/testing.md)
- **Renderer and game-authoring roadmap, known gaps:** [`docs/roadmap.md`](docs/roadmap.md)

Full index: [`docs/README.md`](docs/README.md).

### Numbered invariants

The former "Non-negotiables, learned the hard way" log (invariants 1–281) is split by subsystem under `docs/invariants/`. Each entry preserves its original number so code comments and cross-references still resolve. Load only the subsystem log you need, or search one by number:

```sh
rg '^103\.' docs/invariants
```

| Subsystem | File |
| --- | --- |
| SVG, display list, CPU rasterizer | `docs/invariants/svg-raster.md` |
| Renderer, backends, resolution, lighting/materials | `docs/invariants/rendering.md` |
| Cameras, lenses, grid, gizmo, face camera | `docs/invariants/camera-grid.md` |
| Scene editor, outliner, tools, export | `docs/invariants/scene-editor.md` |
| Preview, drag, retained rendering, performance | `docs/invariants/performance.md` |
| Runtime, Play, Lili, animation, game | `docs/invariants/runtime-game.md` |
| Voxel, terrain plugins, block models, light, shader packs, ray tracing | `docs/invariants/voxel.md` |

## Core contract

- Pipeline: `parseSvg` → `buildScene` → `compileScene` → backend.
- The display list is the shared contract between backends. Commands are only `layer`, `fill`, `image`, `pop`. Pattern content is rasterized through the `compilePattern(paint, matrix)` hook, not a separate command.
- Layer composition order is **filter → clip → mask → alpha → blend**.
- Scene tree nodes are **object space** (local transforms recompose); the compiled display list is **device space** and is rebuilt per frame.
- The WebGPU backend consumes the same display list; unsupported constructs fall back for the whole asset and report `fallbackReasons`.

## Conventions

- Plain ESM, no build step, no runtime dependencies. Plain JS over TypeScript.
- Functional style; state is passed, not classed.
- `engine/` and `runtime/` stay zero-dependency. Integration layers
  (`integrations/lilis/`), the graph editor's UI dependencies and exported game
  templates may depend on `lilis-engine`/Jabr/Matter; keep those imports outside
  the engine and runtime.
- Comments explain *why*, and record the measurement that justified a choice.
  Magic numbers without provenance are not acceptable here.
- Prefer a probe plus a number over a plausible fix. Two "obvious" fixes in this
  project were no-ops that looked correct in source.

## Workflow

- Read the matching topic doc and subsystem invariant log before editing a guarded area.
- Run `node --check` on modified ESM files, then the matching tool check(s) from `docs/commands.md`. Report measured numbers, not adjectives.
- Add new invariants as the next number in the matching `docs/invariants/` file and update the range table in `docs/README.md`; keep `AGENTS.md` short.
- Keep `engine/` and `runtime/` zero-dependency; browser-safe modules must not touch `process` unguarded.
