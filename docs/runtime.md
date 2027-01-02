# Runtime, backends and playback

Retained textured-plane runtime, WebGPU retained-geometry path, scene-editor renderer/style modes, and shared Play/Lili camera playback.

## Retained textured-plane runtime

`runtime/` is the first game-facing renderer, deliberately separate from the
editor. It loads a `scene.json`, resolves manifest-relative assets, and bakes
each SVG document once at load. `?renderer=webgl2` (the default) bakes through
the CPU reference and uploads a texture; `?renderer=webgpu` opts into the
retained-geometry path below and falls back per asset to the same CPU bake when
the display list uses a construct that path does not implement yet. Both
backends share `runtime/runtime.js` for scene loading, camera fit, orbit/pan/
zoom/WASD input, priority sorting and the HUD. The frame loop contains no SVG
parsing, CPU path rasterization, `getImageData` or GPU readback: it updates
camera uniforms and issues one draw per visible object.

`runtime/runtime.js` supports:

- SVG and raster assets, plus solid `shape` planes
- perspective and orthographic lenses
- scene-camera-derived initial placement, with a scene-bounds fit distance
- left-drag orbit, Shift/middle-drag pan, wheel dolly, Shift-wheel forward/back
- WASD/QE target movement
- renderPriority and per-object opacity
- group visibility inheritance
- one-time asset bake timing and per-frame draw/stat reporting
- perspective-correct interpolation: the vertex shader keeps the projection
  divide in `w`, so texture lines stay straight on tilted planes
- backend selection and fallback reporting: `backend`, `requestedBackend`,
  `backendFallback`, plus per-asset `gpuVectorTextures`/`bakedTextures` and
  `fallbackReasons`

The logo demo is `runtime/demo/scene.json`; it loads the DeepSand logo from the
corpus under three transforms and exercises the CPU fallback because the
artwork contains a luminosity layer, a radial gradient, a pattern and an
embedded image. `runtime/demo/flat.json` uses `corpus/gpu/flat-multi.svg`, whose
seven fills are all solid, and exercises the GPU vector path. The straight-line
texture probe is `runtime/demo/probe.json`.

`tools/runtime-check.mjs` loads the logo scene through the default backend,
verifies one shared texture and three draw calls, and measures idle plus
moving-camera FPS. A 3-object demo measures 60 FPS with a ~0.1–0.3 ms GPU frame
on the software backend; load-time CPU bake is ~250-350 ms. The probe scene
renders one straight white line on a tilted plane; runtime-check fits the line's
pixel centroid and fails above 2.5 px deviation.

### WebGPU retained-geometry path

`backends/webgpu/` is an opt-in renderer selected with `?renderer=webgpu`. It
never becomes the default on the strength of a design argument; the harness has
to show parity and performance first, and on this SwiftShader host it does not.

- `geometry.js` walks the display list. A document is vector-capable only when
  every draw is a `fill` with a solid paint and there is no `layer` or `image`.
  Solid fills are flattened once with the CPU reference's 0.12 tolerance,
  clipped to their device-space bounds, and split into 16 px horizontal bands.
  Each band owns only the segments that can cross it, so the shader's inner loop
  is bounded by local geometry.
- `rasterizer.wgsl` is the ProGPU `PathRasterizer.wgsl` approach: half-open
  analytic winding, four X samples per segment in vec4 lanes, 4x4 supersampling,
  and four coverage bytes packed into one u32. Curves are already flattened on
  the host, so the two rasterizers start from identical vertices.
- `composite.wgsl` blends each fill's coverage into a premultiplied float RGBA
  buffer in display-list order, matching `blendPixel()` in `cpu.js`; `finalize.wgsl`
  unpremultiplies, rounds and writes the straight-alpha `rgba8unorm` texture that
  the runtime samples.
- `quad.wgsl` draws the retained textured quads. Per-object model/opacity
  uniforms are created at load; the frame loop writes one frame uniform and
  issues one draw per object in `orderedObjects()` order. The perspective divide
  stays in `w` (non-negotiable 103).

Unsupported constructs fall back for the whole asset, not per fill: a gradient,
pattern, image, clip/mask/filter or blend layer cannot be mixed with the solid
path without changing paint order. The fallback is the CPU reference bake, so
the WebGPU screenshot of the logo is pixel-identical to WebGL2; `fallbackReasons`
names every construct that caused it.

Measured with `tools/gpu-raster-check.mjs` against the CPU reference on this
software backend: flat rect exact (SSIM 1.0000, MAE 0.0000), circle 0.9987 /
0.0319, even-odd donut 0.9971 / 0.0834, transformed multi-shape 0.9981 / 0.0497,
rotated stroke outline 0.9998 / 0.0710, with every error confined to edge
coverage. `tools/gpu-parity.mjs` at 1280x800 and a fixed camera measures flat
scene SSIM 0.99967 / MAE 0.0173 / 0.009 % of pixels over 48, and logo fallback
SSIM 0.99955 / MAE 0.0155 / 0.011 %.

Performance is the reason the default does not move. On SwiftShader, the
1024 px flat scene's GPU bake is ~757 ms against ~47 ms for the CPU bake, and the
WebGPU frame loop runs at ~33 FPS against WebGL2's ~58 FPS. The logo fallback
bakes in ~289 ms vs ~302 ms and runs at ~45 FPS vs ~60 FPS. The GPU path is
expected to win on real hardware because the compute work is embarrassingly
parallel and the frame loop is identical, but this harness cannot prove that.
The GPU bake also has no atlas yet; each asset owns one texture.

Limits for this milestone: gradients, patterns, embedded rasters, clips, masks,
filters and non-normal/alpha layers are CPU fallbacks; curves are host-flattened
rather than analytically wound on the GPU; there is no per-pixel depth, no
material/shader graph, and no cube support. Cubes/material graphs, fisheye,
clips, masks, filters and face-camera behaviour remain editor features. The CPU
bake is a load-time convenience; a real asset pipeline should pre-generate atlas
textures or GPU meshes offline.

### Scene editor renderer and style modes

The scene editor's app settings popover has two independent selectors:

- **Renderer: Auto | CPU | WebGL2 | WebGPU.** `app/scene-gpu.js` and
  `app/scene-gl2.js` wrap retained textured-quad backends. All-cube volumes
  use adaptive 8³/16³/32³ incremental chunks with zero-shift auto-grow vertex
  reuse and edit-chain coalescing; `measure().renderer.gl` reports
  `voxelChunks`, `voxelChunkBuilds`, `voxelMeshMs` and `voxelUploadMs`. WebGPU bakes each
  object's `doc` once and draws into `#gpu-view`; WebGL2 bakes through the CPU
  reference and draws into `#gl-view`. WebGPU keeps the existing per-pixel
  compositor for frames it cannot represent (cubes, material graphs, fisheye and
  intersecting non-parallel planes); WebGL2 renders cubes/map materials,
  textured-quad fisheye (warp 0 through an equivalent perspective pass, higher
  warps through the six-face cube map), and opaque intersecting planes, and only
  falls back for truly unsupported/baked receivers. Fallback reasons appear in
  the settings status line. CPU is the legacy Canvas2D/CPU compositor, kept as the
  compatibility mode. A vector-only Auto scene starts on WebGPU when the
  browser exposes it, otherwise on retained WebGL2; neither lowers texture
  resolution while dragging.
- **Style: Auto | Editor | Rendered.** Auto skips measurement when the scene has
  no material graph or cube, where the two styles are identical. Otherwise it
  warms both, measures median frame time and requires a 10% win; a tie stays
  Editor.

A vector-only scene starts on the retained WebGPU path when the browser exposes
WebGPU: object textures are baked once and the frame loop draws one quad per
object. Static scenes stay on-demand unless Continuous rendering is enabled;
the retained path still avoids CPU rasterisation and drag blur. Auto still
measures and may return to WebGL2/CPU if WebGPU is slower.

App settings also has **Continuous rendering**, off by default and stored in
`localStorage`. When on, a rAF loop requests a full render every frame even when
nothing changed, so the FPS meter shows the real draw rate; when off, normal
on-demand rendering stops once the scene is still.

Backend Auto warms all three modes, measures median frame time and prefers
WebGPU or CPU only when it is meaningfully faster than WebGL2 (5-10%). CPU and
WebGL2 share the same CPU raster path for flat artwork, so Auto normally keeps
WebGL2 on a tie. A short rAF sample after the choice gives the status line a
real FPS rather than the synthetic benchmark number.
`measure().renderer` exposes `mode`, `effective`, `reason`, `info`,
`styleInfo`, `liveFps` and the GPU backend's own metrics.

Layer order is three canvases: `#view` draws the background and grid,
`#gpu-view` draws the WebGPU scene, and `#overlay-view` draws selection,
camera icon, origin marker and gizmo. This preserves the legacy
background → grid → artwork → overlays order without a WebGPU readback.

GPU picking uses a click-time object-ID pass. The pick shader tests sampled
alpha at 8/255, writes the object ID, and the host reads one pixel; this keeps
click-through transparency working without retaining CPU rasters for every
object. The editor passes `flipY` to the retained quad and pick shaders because
its CPU path uses user-space y-down geometry through `artworkPlacement`; the
runtime's output convention is unchanged.

Measured with `tools/renderer-check.mjs` on SwiftShader: manual WebGPU and
WebGL2 editor screenshots agree at SSIM 0.9952, MAE 0.230, 0.21% of pixels over
48; CPU and WebGL2 agree at SSIM 0.99994; GPU picking hits the artwork and clears
on an empty pixel; the settings selects drive CPU, WebGL2, WebGPU and Auto; Auto
scores all three and shows a live ~6-12 FPS for this headless flat scene. The
flat-multi object's GPU bake is ~1.0-1.4 s; it is cached across style/backend
changes. A camera drag now runs a preview rAF loop, adapts its quality to the
render+paint budget, and renders continuously while the pointer is held still.
Startup no longer blocks on Auto: a cached/default backend/style is applied
immediately, Auto measurement is deferred, and the graph editor/water template
are only mounted for the opt-in `?water=1` demo. Vector-only Auto starts on the
retained WebGPU path when the browser exposes WebGPU, so the default logo and
additional flat vectors render from fixed-resolution textures with one quad per
object instead of CPU rasterising every camera frame. In the
`editor-perf-check` headless WebGL run, first scene readiness is ~0.9 s and the
vector default is usable immediately; Auto completes in the background.

During a drag, every `requestRender` is clamped to `dragQuality`, the loop uses
the real rAF interval as well as render+paint, the canvas backing store drops
from DPR 2 to DPR 1 after real movement and is restored on release, and the
water surface readback is capped at 384 px. `editor-perf-check` measures
1816 -> 908 -> 1816 backing pixels at a 908 px CSS viewport and confirms the
drag loop keeps rendering while the pointer is held still.

## Runtime, Play and Lili playback

- `runtime/game.js` resolves the active camera from `scene.cameras` and
  advances a camera animation on the fixed simulation clock (render
  interpolation included). Trigger actions add `setCamera`,
  `playCameraAnimation` (optional `loop`, `speed`) and
  `stopCameraAnimation`; one-shot clips hold their final pose until stopped or
  another camera is selected. Public game API methods `setCamera`,
  `playCameraAnimation`, `stopCameraAnimation`, `cameraState`, `cameras`,
  `cameraAnimations` route to the same renderer methods.
- Editor Play renders through the runtime active/animated camera when it
  differs from the authored active camera or a camera animation is active, and
  otherwise keeps using the authored `state.camera` so camera navigation
  during Play still works. Authored camera records are never mutated; Stop
  restores the saved view and leaves `scene.json` untouched. APIs:
  `playSetCamera`, `startPlayCameraAnimation`, `stopPlayCameraAnimation`,
  `playCameraState`.
- `integrations/lilis/renderer.js` owns the same camera map, active camera and
  clip playback: `setCamera`, `playCameraAnimation`, `stopCameraAnimation`,
  `cameraState`, `cameras`, `cameraAnimations`; `game-api.js` maps trigger
  actions onto them. `engine/src/camera-animation.js` is in the exported vendor
  file list. Camera animation clips and camera records survive project bundles,
  snapshots and scene reload.
- Rendering parity in `camera-animation-check`: switching active cameras
  changed 115,935 px (17.62 %) of the viewport; mid-animation frame changed
  70,763 px (10.75 %) from the start and 104,372 px (15.86 %) to the end;
  Play camera switching changed 114,514 px (17.40 %). Two editor Play runs of
  the same camera animation matched bit-for-bit.

Not yet implemented: the gameplay follow-camera foundation (look-ahead, lag,
dead zone, camera zones/volumes with blended transitions, occlusion avoidance,
camera shakes, camera-relative movement) and automatic cross-fades between
camera clips. Those build on this multi-camera + clip contract.
