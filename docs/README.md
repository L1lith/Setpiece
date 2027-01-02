# Setpiece documentation

`AGENTS.md` is the short orientation and rules file. Load only the docs that match the task in front of you; the historical measurements and detailed behaviors are kept here so they do not consume context on unrelated work.

## Topic docs

| Document | Load it when |
| --- | --- |
| [`docs/architecture.md`](architecture.md) | Repository layout, display-list data flow, coordinate spaces and 3D placement, resolution policy. |
| [`docs/commands.md`](commands.md) | Every render/parity/browser-check/screenshot command and server recipe. |
| [`docs/runtime.md`](runtime.md) | Retained WebGL2/WebGPU runtime, scene-editor renderer and style modes, Play and Lili playback. |
| [`docs/scene-editor.md`](scene-editor.md) | Mouse modes/extrusion, selection, alignment, outliner, sidebar, camera controls, timeline/camera animation, image export, face camera, snapping, undo, gizmo. |
| [`docs/lighting-materials.md`](lighting-materials.md) | HDRI sky, shared lighting model, material graph v2 and composites. |
| [`docs/voxel.md`](voxel.md) | Voxel Studio, voxel data/meshing, light fields, OptiFine/Iris shader packs, day/night, ray tracing. |
| [`docs/terrain-plugins.md`](terrain-plugins.md) | Terrain generation plugin API, infinite world preview and origin selection, built-in Terrain Diffusion and Realistic Terrain plugins, project plugin uploads, output/context/preview contracts. |
| [`docs/projects.md`](projects.md) | Scene document schema, asset storage, bundle export/import and HTTP project loading. |
| [`docs/testing.md`](testing.md) | Testing protocol, corpus/probes, per-subsystem checks, reference Inkscape and browser/GPU environment. |
| [`docs/roadmap.md`](roadmap.md) | Renderer roadmap, game-authoring milestones, ordering rationale, known gaps. |

## Numbered invariant logs

The old `AGENTS.md` non-negotiables list (invariants 1–286) is split by subsystem below. Original numbers are preserved; code comments and rules refer to them by number. Search a single file instead of loading them all:

```sh
rg '^103\.' docs/invariants
```

| File | Scope | Invariant numbers |
| --- | --- | --- |
| [`docs/invariants/svg-raster.md`](invariants/svg-raster.md) | SVG, display list and CPU rasterizer invariants | 1–21, 25 |
| [`docs/invariants/rendering.md`](invariants/rendering.md) | Renderer, backends, resolution and materials invariants | 22–24, 26–28, 35, 37–39, 49, 74, 77–78, 103–110, 120, 138, 146, 148, 180–184, 186, 195, 200, 234, 259, 262–264, 268–269, 272–273, 280, 284–286 |
| [`docs/invariants/camera-grid.md`](invariants/camera-grid.md) | Camera, grid, gizmo and face-camera invariants | 30, 33–34, 36, 40–42, 56, 61–73, 79–82, 87, 92–93, 99–101, 150, 154, 187, 189–191, 260 |
| [`docs/invariants/scene-editor.md`](invariants/scene-editor.md) | Scene editor, outliner, tools and export invariants | 29, 32, 43–48, 50–55, 57–60, 75–76, 83–86, 88–91, 94, 125–129, 131–132, 151–153, 156–157, 160–163, 165–177, 179, 192, 203, 205–208, 212, 214–215, 258, 261, 265–267, 270–271, 274–277, 281–282 |
| [`docs/invariants/performance.md`](invariants/performance.md) | Preview, drag, retained rendering and performance invariants | 31, 95–98, 111–119, 121–124, 130, 149, 155, 164, 178, 278–279, 283 |
| [`docs/invariants/runtime-game.md`](invariants/runtime-game.md) | Runtime, Play, Lili, animation and game invariants | 102, 133–137, 139–140, 147, 158–159, 185, 188, 193–194, 196–199 |
| [`docs/invariants/voxel.md`](invariants/voxel.md) | Voxel, terrain plugin, block model, light, shader pack and ray-tracing invariants | 141–145, 201–202, 204, 209–211, 213, 216–257 |

## Dependency order

- Renderer/SVG work: `architecture.md`, `invariants/svg-raster.md`, then `invariants/rendering.md`.
- Scene-editor UI/camera work: `scene-editor.md`, `invariants/scene-editor.md`, and `invariants/camera-grid.md` or `invariants/performance.md` as needed.
- Runtime/Play/Lili/video work: `runtime.md`, `invariants/runtime-game.md`, then `testing.md` for the matching checks.
- Voxel/terrain-plugin/shader-pack/ray-tracing work: `voxel.md`, `terrain-plugins.md` and `invariants/voxel.md`.
- Project/schema/storage work: `projects.md` and the relevant `scene-editor` invariants.
- Planning or triage: `roadmap.md`.
