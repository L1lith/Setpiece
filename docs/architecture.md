# Architecture and coordinate spaces

Repository layout, the display-list contract, scene-tree versus device-space coordinates, 3D placement, and resolution budgets.

## Layout

```
index.html             site homepage served at the web root; previews live in app/home/
ai-disclosure/         AI Disclosure page served at /ai-disclosure/ and linked in the footer
engine/src/            shared core, plain ESM, zero dependencies
  xml.js               tolerant reader: DOCTYPE entities, prefixed names, CDATA
  css.js               declarations, selectors, specificity, cascade plan
  style.js             property model, inheritance, numeric resolution
  units.js             Length parsing, em/ex/%/mm resolution
  matrix.js            affine [a,b,c,d,e,f]
  path.js              path grammar; arcs -> cubics (Cairo-compatible)
  silhouette.js        alpha-mask contour tracing for composite extrusion
  shapes.js            rect/circle/ellipse/polyline/line geometry
  colors.js            named/hex/rgb/hsl/icc-color, paint references
  paint.js             gradients, patterns; tile-local frames for tiles
  stroke.js            flatten, dash, cap/join outlines
  document.js          SVG -> resolved render tree (viewBox, use, switch)
  parts.js             addressable parts: local transforms, deltas, verify
  mat4.js              4x4 matrices, column-major, view space +Z forward
  camera.js            ortho / perspective / fisheye as project + ray pairs
  camera-animation.js  pure camera clip sampler (pose/look-at/lens tracks)
  attachments.js       parent-space attachments + deterministic follow-lag solver
  camera-rig.js        deterministic locked-direction camera rig + 90° turn state
  camera-shot.js       deterministic reveal-shot enter/play/exit camera controller
  easing.js            shared legacy/CSS/easing presets, cubic-bezier and steps
  input.js             action snapshots, movement frames, camera-turn config
  timeline-events.js   clip event crossings, loop wrap, deterministic trackers
  resolution.js        DPR, raster and texture pixel budgets for view/export
  project.js           object -> screen: chord refinement, near clip, lines
  frame.js             browser-safe per-frame loop (parts -> compile -> raster)
  hdr.js               Radiance HDR + OpenEXR decode, equirect sampling, SH, sky raster
  lighting.js          shared lighting oracle + GLSL; lights, HDRI SH, emitters
  light-objects.js     light object settings, camera-style aim/direction, light specs
  pick.js              screen -> part picking and projected selection bounds
  compile.js           render tree -> flat display list
  raster/cpu.js        reference rasterizer (AET scanline, analytic coverage)
  raster/material.js   z-buffered CPU mesh oracle (material or vertex colors)
  scene-schema.js      setpiece.scene v2 document, migrations, optional sections
  animation.js         clip/easing/blend/part-track sampling
  part-layers.js       split a scene into static paint segments + animated parts
  state-machine.js     parameters, transitions, blend, triggers
  collision.js         deterministic box/capsule/plane/voxel-grid physics
  material.js          world-space checker/grid/triplanar + box/plane meshes
  voxel.js             palette voxels: image import, face-culled mesh, shape raycast
  voxel-shapes.js      cube/slab/slope block shapes, faces, heights and collision boxes
  voxel-edit.js        immutable voxel edits, brushes, shapes, selections, clipboard, digest
  voxel-light.js       Minecraft emission table, block/sky light BFS, packed vertex flags
  voxel-raytrace.js    packed RGBA8 voxel 3D texture layout + deterministic DDA reference
  shader-pack.js       OptiFine/Iris pack parser, preprocessor and GLSL ES 3.00 translator
  webm.js              EBML/WebM muxer for WebCodecs chunks
  mp4.js               ISO BMFF/MP4 muxer for WebCodecs H.264 chunks
  png.js / png-decode.js
backends/webgpu/       retained-geometry WebGPU backend
runtime/shader-pack-gl.js  WebGL2 deferred OptiFine/Iris shader pack renderer
  rasterizer.wgsl      banded analytic-winding coverage (ProGPU reference)
  composite.wgsl       coverage -> premultiplied float object buffer
  finalize.wgsl        float buffer -> straight rgba8unorm texture
  quad.wgsl            retained textured-quad scene pass
  geometry.js          display list -> banded PathRecord/Segment buffers
  bake.js              device, pipelines, bake dispatch, texture readback
  backend.js           prepare/render/flush/measure + CPU fallback
app/input/lux-pad-input.js  vendored Lux-Pad 0.2.0 controller adapter (actions, profiles)
app/vendor/lux-pad.js       vendored Lux-Pad 0.2.0 ESM bundle + MIT/SDL notices
app/                   2D viewer (index.html + viewer.js), part editor
                       (3d.html + viewer3d.js), scene editor
                       (scene.html + scene3d.js + scene-gpu.js + scene-gl2.js), project storage
                       (project.js), shader pack archive loader
                       (shader-pack-loader.js), browser SVG image decoding
                       (svg-images.js), vendored zip codec
                       (vendor/fflate.js), and Rete graph source
                       (graph/editor.jsx + built graph-editor.bundle.js), with the
                       generalized node catalogue (graph/nodes.js), built-in
                       composites (graph/composites.js), templates, CPU
                       evaluator and GLSL compiler; `editor/voxel-studio.js` owns
                       the scene-editor Voxel Studio toolbox and gestures;
                       `app/home/` holds the homepage preview WebPs
runtime/               retained textured-plane game runtime: shared boot,
                       camera and input in runtime.js; fixed-step shared
                       simulation in game.js; playable WebGL2 default in
                       backend-webgl2.js; WebGPU opt-in through
                       backends/webgpu/backend.js; demo scenes and
                       gpu-probe.html
integrations/lilis/    Lili's Game Engine integration: renderer, 3D physics
                       plugin, levels/entities, coordinate module, game API,
                       exported-project templates and vendor file list
corpus/                test documents, see docs/testing.md and docs/voxel.md;
                       corpus/gpu/ holds solid-fill
                       raster parity probes
demos/slice/           browser-testable Milestone A demo (scene.json + assets)
tools/                 render, batch, parity, compare, isolate, sheet, shot, serve,
                       parts (list/verify/check), 3d (camera views +
                       self-test), camera-check, clip-check, pick-check, project-check,
                       svg-image-check and resolution-check (bounded browser
                       checks), gpu-harness/gpu-raster-check/gpu-parity,
                       renderer-check, water-drag-check, editor-perf-check and
                       vector-perf-check (secure-context/retained-vector browser
                       checks), schema-check, play-check, collision-check,
                       anim-check, material-check, lilis-check, video-check,
                       video-encode (external ffmpeg fallback), voxel-check,
                       home-check (root homepage + Pages artifact),
                       world-check (HDRI/lighting/graph composites), image
                       (Node embedded-PNG decode hook), inkscape
                       (reference build selection)
vendor/ProGPU-main     read-only reference checkout
vendor/ink14           Inkscape 1.4.2 AppImage + library shim
out/                   generated images and reports
```

## Data flow

`parseSvg` → `buildScene` → `compileScene` → backend.

The display list is the shared contract between backends and the eventual .NET
port. Four commands only:

```
{ op:'layer', alpha, blend, clip, mask, filter }
{ op:'fill', segments, subpaths, rule, paint, bounds, opacity }
{ op:'image', raster, matrix, bounds, rect, opacity }
{ op:'pop' }
```

Pattern content is not a separate command: `compileScene` returns a
`compilePattern(paint, matrix)` bound to the build context, and the backend
rasterizes each tile with it. A backend that ignores the hook paints pattern
fills as nothing at all — that was the state until the DeepSand logo arrived.

Composition order inside a layer is **filter → clip → mask → alpha → blend**
(the SVG rendering model). Getting this order wrong is silent.

The WebGPU backend consumes the same display list. `backends/webgpu/geometry.js`
decides whether a document is vector-capable; solid fills become banded
`PathRecord`/`Segment` storage buffers, and the compute rasterizer produces
coverage. Anything else is baked by the same `renderFrame` CPU path and reported
in `fallbackReasons`, so the display list remains the single contract.

## Coordinate spaces

Two representations, and it matters which one you are talking about.

**The scene tree is object space.** Every node keeps its own geometry and the
factor that turns its parent's matrix into its own (`local`), so any node can be
re-transformed and the chain recomposed — that is what `parts.js` does, and what
a 3D placement will do to the same field. Measured cost of recomposing a
78-part artwork and recompiling it: 17.4 ms, against 1867 ms of CPU raster for
the same frame. That is why the frame loop is build-once → apply → compile →
raster, and why an object-space *display list* would buy nothing yet.

**The display list is device space**, produced fresh by `compile.js` every
frame. That is a deliberate split, not (any longer) an open debt:

- Re-baking per frame is affordable because it is ~1 % of the frame; when it is
  not, the next step is per-part command ranges and object-space paint so a
  backend can keep buffers between frames — a GPU backend, not the CPU one.
- 3D needs a project step *before* `transformSegments`, and a homography in the
  paint inverse (`paint.js` currently stores a 2×3), not a different display
  list. Perspective is the change; storage is not.

So: object-space work happens in the tree, device-space work in the list. Do
not move geometry into the list "for 3D" without a measurement that says the
per-frame bake is the bottleneck.

### 3D

`renderSource(src, { camera, rootPlacement, places })` builds the tree in
**user space** (`space: 'user'`: no viewBox-to-pixel mapping), turns each node's
`local` into a 4x4 world (`applyWorldTransforms`), and compiles commands whose
geometry is projected through the camera into screen-space line segments. Paint
is resolved in object space and every sampled pixel is unprojected onto its
part's plane. Strokes are expanded in object space and then projected, so width
varies along a segment the way the projection says it should.

What is implemented: orthographic, perspective and a fisheye whose strength runs
from rectilinear (`warp=0`) to a full 360 degree equidistant sphere (`warp=1`);
near-plane clipping for front-only lenses (polygons as polygons, open runs as
runs) and no near cull for 360 lenses; adaptive chord subdivision; per-part 4x4 placement (`places`) and a whole-artwork placement
(`rootPlacement`); fills, strokes, gradients, patterns and embedded images on a
part's plane; alpha and blend layers; per-plane painter ordering; screen
picking; and a browser editor (`app/3d.html`) with orbit, lenses, part
selection (shift-click for several), lift and tilt sliders.

The browser and the tools share `engine/src/frame.js`; `tools/render.mjs` adds
only PNG encoding. The editor's camera fit measures the four projected page
corners and iterates the distance, because a yawed page is not a screen-aligned
rectangle and a closed-form half-angle crops portraits (the Stars page). Pan is
excluded from the fit so dragging moves the view instead of zooming out.

`app/scene.html` / `scene3d.js` is the Blender-shaped editor: a list of SVG
objects, each with its own 4x4 world matrix, plus a camera object with its own
position, rotation, lens, FOV and resolution. `G`/`R`/`S` start modal move,
rotate and scale; `X`/`Y`/`Z` lock the action to a world axis; Enter or click
confirms and Esc or right-click cancels. `Home` frames the scene and Numpad 0
looks through the camera object, letterboxed to that object's resolution.
Objects are rendered independently with `renderFrame`, which keeps each object's
internal layer/pattern context intact, and then composited per pixel:
`compositeEntryCanvases` intersects each view ray with every entry's plane and
sorts the fragments by `(renderPriority, ray distance)` before blending. That
is what makes two intersecting planes clip along their real intersection line
instead of one whole object winning the overlap. The plane depth is exact for
a flat SVG and for one cube face; the displaced water-top mesh is composited at
its base top plane, so wave displacement does not move the waterline. Objects
that use clip, mask or filter layers are baked through the 2D pipeline at a
resolution derived from their projected size (view cap 2048, export cap 8192)
and then projected as a texture: 3D compilation still drops those layer
effects, and baking is what keeps Skulltula identical to the 2D viewer instead
of showing its unclipped construction rings.

## Resolution policy

Resolution is derived from the target pixels, not from constants chosen per
feature. `engine/src/resolution.js` holds the shared budgets:

- `viewPixelRatio()` caps the backing store at 2x device pixel ratio. The scene
  and part-editor canvases are sized in backing pixels; projection, picking,
  pan and modal drags convert CSS coordinates by `canvas.width / rect.width`.
- Static scenes render at quality 1 when idle. Drag, wheel and animation frames
  may use lower preview qualities, but every interaction ends with a full
  `requestFullRender()`. Animated water starts at 1 and backs off toward 0.4 only
  when the previous frame exceeded ~34 ms; it climbs back below ~18 ms. A stopped
  animation returns to 1.
- Material graph textures are sized from the active object's projected plane:
  `max(current, compatibility floor, projected * 1.05)`, with a 768 px viewport
  floor, a 2048 px view cap and a 4096 px material export cap (the graph
  renderer cap). Never downscale a texture during export. The water renderer and graph renderer resize with it. The old
  `Foam resolution` property is hidden from the inspector and used only as a
  compatibility floor.
- Baked clip/mask/filter artwork is re-baked from its source document at the
  projected size. Full-quality view frames may raise it to 2048 px; export
  raises every baked object to the export target (up to 8192 px) and restores
  the view bake afterwards.
- Source rasters are decoded up to 8192 px on the longest side and a 24 MP
  budget. Display layout still caps dropped images at 720 CSS px; that is a
  placement size, not a backing-resolution cap.
- The 2D viewer's raster ceiling is `min(8, sqrt(16 MP / document area))`, so it
  follows the document instead of the old fixed 4x/6x caps. Zooms beyond that
  budget are upsampled; a viewport-cropped raster is the next step.
- Export renders at the requested output size. Changing source resets the size
  fields to a lossless default: orbit uses the viewport backing size; camera
  uses the camera resolution times the capped device pixel ratio. Both fields
  stay editable. JPEG/WebP quality is the only lossy export control.
- `tools/resolution-check.mjs` asserts the policy: a DPR-2 scene canvas is
  2296x1800, the material texture is 1024+ (not 256), export keeps at least that
  texture, a 1920 export with zoom re-bakes the clip probe to 2176, the 2D
  viewer budget exceeds the old 4x cap, and the part editor canvas is DPR-sized.

Limitation: export regenerates only the active graph target's material texture;
other material-bearing objects keep their viewport texture, which is at least
768 px. A headless graph renderer would remove that caveat.
